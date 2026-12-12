#!/usr/bin/env python3
"""Verify and stage one approved shard for Atrium PR 149's model transfer."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import struct
import subprocess
from tempfile import TemporaryDirectory
import zipfile


REPO = "never-nude/atrium.earth"
REGISTRY = Path("src/data/first-view-models.json")
REGISTRY_SHA256 = "fd2baa972bf27edf1ddef1a8dfee681232c088550634cb89161b4459b33eb333"
MANIFEST = Path("docs/ingest/2026-12-11-first-view-draft-transfer.json")
STAGING = Path(".atrium-ingest/first-view-transfer")
SCHEMA = "atrium-first-view-draft-transfer/1"
HOST = "https://models.atrium.earth/"
CHUNK = 1024 * 1024
MAX_MODEL = 10_000_000
MAX_ARCHIVE = 250_000_000
SLUG = re.compile(r"[a-z0-9][a-z0-9-]*(?:/[a-z0-9][a-z0-9-]*)*")
SHA256 = re.compile(r"[a-f0-9]{64}")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def valid_number(value, minimum, maximum):
    return type(value) is int and minimum <= value <= maximum


def read_json(data):
    def reject_duplicate_fields(pairs):
        result = {}
        for field, value in pairs:
            require(field not in result, f"Repeated JSON field: {field}")
            result[field] = value
        return result
    return json.loads(data, object_pairs_hook=reject_duplicate_fields)


def release_inventory(manifest, registry):
    require(set(manifest) == {"schema", "releaseId", "shards"} and manifest["schema"] == SCHEMA,
            "Unexpected manifest fields or schema")
    require(valid_number(manifest["releaseId"], 1, 2**53 - 1), "Invalid draft release ID")
    models = {}
    for slug, binding in registry.items():
        first_view = binding["firstView"]
        if binding.get("interactiveOnly") is not True or not first_view["url"].startswith(HOST):
            continue
        digest = first_view["sha256"]
        size = first_view["bytes"]
        require(SLUG.fullmatch(slug) and SHA256.fullmatch(digest) and valid_number(size, 20, MAX_MODEL),
                f"Invalid reviewed preview: {slug}")
        key = f"models/first-views/{slug}/first-{digest[:12]}.glb"
        require(first_view["url"] == HOST + key, f"Unexpected destination: {slug}")
        models[slug] = {"slug": slug, "key": key, "url": HOST + key, "bytes": size, "sha256": digest}
    require(len(models) == 106, "Expected all 106 CDN derivatives reviewed in PR 149")
    require(isinstance(manifest["shards"], list) and len(manifest["shards"]) == 3,
            "Expected exactly three transfer shards")
    seen_assets = set()
    seen_models = set()
    for number, shard in enumerate(manifest["shards"], 1):
        require(set(shard) == {"index", "assetId", "bytes", "sha256", "slugs"}, "Unexpected shard fields")
        require(valid_number(shard["index"], number, number), "Invalid shard number")
        asset = shard["assetId"]
        require(valid_number(asset, 1, 2**53 - 1) and asset not in seen_assets, "Invalid or duplicate draft asset")
        require(valid_number(shard["bytes"], 1, MAX_ARCHIVE) and SHA256.fullmatch(shard["sha256"]),
                "Invalid archive size or hash")
        slugs = shard["slugs"]
        require(isinstance(slugs, list) and 0 < len(slugs) <= 40, "Invalid shard model count")
        for slug in slugs:
            require(slug in models and slug not in seen_models, "Unexpected or duplicate transfer slug")
            seen_models.add(slug)
        require(sum(models[slug]["bytes"] for slug in slugs) < shard["bytes"],
                "Archive must hold complete uncompressed GLBs")
        seen_assets.add(asset)
    require(seen_models == models.keys(), "Draft manifest does not cover every reviewed CDN model")
    return models


def gh_api(endpoint, mime):
    return ["gh", "api", "--method", "GET", "-H", f"Accept: {mime}",
            "-H", "X-GitHub-Api-Version: 2022-11-28", f"repos/{REPO}/{endpoint}"]


def validate_draft(manifest):
    require(os.environ.get("GH_TOKEN"), "Missing GitHub Actions token")
    response = subprocess.check_output(gh_api(f"releases/{manifest['releaseId']}", "application/vnd.github+json"),
                                       timeout=60)
    draft = read_json(response)
    require(draft["draft"] is True and draft["id"] == manifest["releaseId"], "Unexpected or public release")
    assets = {asset["id"]: asset for asset in draft["assets"]}
    require(assets.keys() == {shard["assetId"] for shard in manifest["shards"]}, "Draft asset inventory changed")
    for shard in manifest["shards"]:
        asset = assets[shard["assetId"]]
        require(asset["state"] == "uploaded" and asset["size"] == shard["bytes"], "Draft asset state or size changed")
        require(not asset.get("digest") or asset["digest"] == "sha256:" + shard["sha256"], "Draft asset digest changed")


def copy_verified(source, destination, model):
    digest = hashlib.sha256()
    size = 0
    with destination.open("xb") as output:
        while chunk := source.read(CHUNK):
            size += len(chunk)
            require(size <= model["bytes"], "Input grew beyond its pinned length")
            digest.update(chunk)
            output.write(chunk)
    require(size == model["bytes"] and digest.hexdigest() == model["sha256"], "Input byte count or SHA-256 changed")


def fetch_archive(shard, destination, local_file):
    if local_file is not None:
        with local_file.open("rb") as source:
            copy_verified(source, destination, shard)
        return
    command = gh_api(f"releases/assets/{shard['assetId']}", "application/octet-stream")
    with subprocess.Popen(command, stdout=subprocess.PIPE) as process:
        try:
            copy_verified(process.stdout, destination, shard)
            require(process.wait(timeout=30) == 0, "Failed to download the exact pinned draft asset")
        finally:
            if process.poll() is None:
                process.kill()


def extract_models(archive, target, models):
    expected = {model["key"]: model for model in models}
    with zipfile.ZipFile(archive) as bundle:
        members = bundle.infolist()
        require(len(members) == len(expected) and {entry.filename for entry in members} == expected.keys(),
                "Unexpected, missing, or duplicated archive path")
        for entry in members:
            model = expected[entry.filename]
            require(entry.compress_type == zipfile.ZIP_STORED and not entry.flag_bits & 1
                    and not entry.is_dir() and stat.S_IFMT(entry.external_attr >> 16) in (0, stat.S_IFREG)
                    and entry.file_size == entry.compress_size == model["bytes"],
                    f"Invalid archive member: {entry.filename}")
            output = target / entry.filename
            output.parent.mkdir(parents=True, exist_ok=True)
            with bundle.open(entry) as source:
                copy_verified(source, output, model)
            with output.open("rb") as source:
                require(source.read(12) == struct.pack("<4sII", b"glTF", 2, model["bytes"]),
                        f"Invalid GLB2 header: {entry.filename}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--local-archive", type=Path, help="Verify a pinned archive without GitHub access")
    args = parser.parse_args()
    registry = REGISTRY.read_bytes()
    require(sha(registry) == REGISTRY_SHA256, "Reviewed PR 149 registry changed")
    manifest_bytes = MANIFEST.read_bytes()
    manifest = read_json(manifest_bytes)
    inventory = release_inventory(manifest, read_json(registry))
    shard_number = os.environ.get("SHARD", "")
    require(shard_number in ("1", "2", "3"), "Set SHARD to the matrix index")
    shard = manifest["shards"][int(shard_number) - 1]
    models = [inventory[slug] for slug in shard["slugs"]]
    if args.local_archive is None:
        validate_draft(manifest)
    STAGING.parent.mkdir(exist_ok=True)
    require(not STAGING.parent.is_symlink() and not os.path.lexists(STAGING), "Unsafe or existing staging directory")
    with TemporaryDirectory(prefix=".first-view-transfer-", dir=STAGING.parent) as temporary:
        archive = Path(temporary) / "shard.zip"
        staged = Path(temporary) / "staged"
        fetch_archive(shard, archive, args.local_archive)
        extract_models(archive, staged, models)
        proof = {
            "source": "draft-release" if args.local_archive is None else "offline-test",
            "manifestSha256": sha(manifest_bytes),
            "registrySha256": sha(registry),
            "releaseId": manifest["releaseId"],
            "assetId": shard["assetId"],
            "archiveSha256": shard["sha256"],
            "shard": int(shard_number),
            "models": models,
        }
        (staged / "source-proof.json").write_text(json.dumps(proof, indent=2) + "\n")
        staged.rename(STAGING)
    print(f"Verified exact archive and staged {len(models)} first-view GLBs for shard {shard_number}")


if __name__ == "__main__":
    main()
