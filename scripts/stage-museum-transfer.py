#!/usr/bin/env python3
"""Stage one bounded, byte-for-byte shard of Atrium's reviewed 50 Museum collections GLBs."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import struct
import subprocess
import tempfile
import zipfile


REPOSITORY = "never-nude/atrium.earth"
BATCH = "intake20261216b"
MANIFEST = Path(f"docs/ingest/{BATCH}-draft-transfer.json")
REVIEWED = Path(f"docs/ingest/{BATCH}-reviewed.json")
PREVIEWS = Path("src/data/previews.json")
DESTINATION = Path(".atrium-ingest/reviewed-preview-upload")
SCHEMA = "atrium-reviewed-museum-draft-transfer/1"
DEFAULT_MODEL_LIMIT = 100_000_000
MODEL_LIMIT = 250_000_000
SHARD_LIMIT = 500_000_000
SLUG = re.compile(r"[a-z0-9][a-z0-9-]*(?:/[a-z0-9][a-z0-9-]*)+")
SHA256 = re.compile(r"[0-9a-f]{64}")
CHUNK = 1024 * 1024
DIRECTIONS = {"FRONT", "RIGHT", "REVERSE", "LEFT", "ABOVE", "UNDERSIDE", "FRONT-3Q", "REVERSE-3Q"}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def int_in(value, minimum, maximum):
    return type(value) is int and minimum <= value <= maximum


def unique_fields(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, f"Repeated JSON field: {key}")
        result[key] = value
    return result


def read_json(data):
    return json.loads(data, object_pairs_hook=unique_fields)


def validate_inventory(manifest, reviewed, previews):
    require(isinstance(manifest, dict) and set(manifest) == {"schema", "releaseId", "max_model_bytes", "largeModels", "shards"}, "Invalid transfer manifest fields")
    require(manifest["schema"] == SCHEMA, "Invalid transfer schema")
    require(int_in(manifest["releaseId"], 1, 2**53 - 1), "Invalid release ID")
    shards = manifest["shards"]
    require(isinstance(shards, list) and len(shards) == 6, "Expected exactly 6 transfer shards")

    require(reviewed["batch"] == BATCH and len(reviewed["works"]) == 50, "Incorrect reviewed batch")
    require(manifest["max_model_bytes"] == MODEL_LIMIT, "Invalid approved large-model cap")
    large = manifest["largeModels"]
    require(isinstance(large, dict) and len(large) == 0, "Expected the reviewed large-model approvals")
    inventory = {}
    for model in reviewed["works"]:
        slug = model["slug"]
        require(isinstance(slug, str) and SLUG.fullmatch(slug) and slug not in inventory, "Invalid or duplicate reviewed slug")
        sha256 = model["previewSha256"]
        size = model["previewSize"]
        require(isinstance(sha256, str) and SHA256.fullmatch(sha256), f"Invalid model hash: {slug}")
        require(int_in(size, 20, MODEL_LIMIT), f"Invalid model byte count: {slug}")
        require(model["sourceSha256"] == sha256 and model["sourceSize"] == size and model["materialConversion"] is False,
                f"Model differs from unchanged reviewed source: {slug}")
        require(len(model["reviewedDirections"]) == len(DIRECTIONS) and set(model["reviewedDirections"]) == DIRECTIONS,
                f"Incomplete 3D review: {slug}")
        if size > DEFAULT_MODEL_LIMIT:
            require(large.get(slug) == {"sha256": sha256, "bytes": size, "nativeAndPairedReviewApproved": True,
                    "unfeatured": True}, f"Missing reviewed large-model approval: {slug}")
        else:
            require(slug not in large, f"Unexpected large-model approval: {slug}")
        require(bool(model.get("visualReview")), f"Missing visual review decision: {slug}")
        url = f"https://models.atrium.earth/models/previews/{slug}/preview-{sha256[:12]}.glb"
        entry = previews.get(slug, {})
        require(model["proposedPreviewUrl"] == url and entry.get("url") == url and entry.get("bytes") == size
                and entry.get("sha256") == sha256, f"Committed preview binding mismatch: {slug}")
        inventory[slug] = {"slug": slug, "sha256": sha256, "bytes": size, "url": url}

    seen_slugs = set()
    seen_assets = set()
    for index, shard in enumerate(shards, 1):
        require(isinstance(shard, dict) and set(shard) == {"index", "assetId", "bytes", "sha256", "sourceBytes", "slugs"},
                f"Invalid manifest fields in shard {index}")
        require(int_in(shard["index"], index, index), "Shards must be ordered consecutively from 1 through 6")
        require(int_in(shard["assetId"], 1, 2**53 - 1) and shard["assetId"] not in seen_assets,
                f"Invalid or repeated release asset in shard {index}")
        require(int_in(shard["bytes"], 1, SHARD_LIMIT - 1), f"Invalid archive byte count for shard {index}")
        require(isinstance(shard["sha256"], str) and SHA256.fullmatch(shard["sha256"]), f"Invalid archive hash for shard {index}")
        require(isinstance(shard["slugs"], list) and shard["slugs"], f"Empty shard {index}")
        seen_assets.add(shard["assetId"])
        source_bytes = 0
        for slug in shard["slugs"]:
            require(isinstance(slug, str) and slug in inventory and slug not in seen_slugs, "Unknown or repeated transfer slug")
            source_bytes += inventory[slug]["bytes"]
            seen_slugs.add(slug)
        require(source_bytes == shard["sourceBytes"] and source_bytes < shard["bytes"], f"Unexpected ZIP_STORED extent for shard {index}")
    require(seen_slugs == inventory.keys(), "Transfer manifest lacks reviewed models")
    return inventory


def api_arguments(endpoint, accept):
    return ["gh", "api", "--method", "GET", "-H", f"Accept: {accept}",
            "-H", "X-GitHub-Api-Version: 2022-11-28", f"repos/{REPOSITORY}/{endpoint}"]


def validate_release(manifest):
    require(os.environ.get("GH_TOKEN"), "GitHub Actions GH_TOKEN is required")
    arguments = api_arguments(f"releases/{manifest['releaseId']}", "application/vnd.github+json")
    response = subprocess.run(arguments, check=True, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=60)
    release = read_json(response.stdout)
    require(release.get("draft") is True and release.get("id") == manifest["releaseId"], "Expected the exact draft release")
    require(release.get("target_commitish")=="9c8394d0f7317d5794293f296ca6f8125d5306b2" and release.get("tag_name")=="atrium-models-intake20261216b-20261216T101903Z-4a50d5477f25-eeb51a7a6b530eaa", "Draft target or tag changed")
    assets = {asset["id"]: asset for asset in release["assets"]}
    require(set(assets) == {shard["assetId"] for shard in manifest["shards"]}, "Draft asset inventory changed")
    for shard in manifest["shards"]:
        asset = assets[shard["assetId"]]
        require(asset.get("size") == shard["bytes"] and asset.get("state") == "uploaded", "Draft asset size or state changed")
        require(asset.get("name") == f"atrium-models-4427-part-{shard['index']}.zip", "Unexpected ZIP name")
        digest = asset.get("digest")
        require(not digest or digest == "sha256:" + shard["sha256"], "Draft asset digest differs from manifest")


def copy_verified(source, destination, expected_bytes, expected_hash):
    digest = hashlib.sha256()
    byte_count = 0
    with destination.open("xb") as output:
        while chunk := source.read(CHUNK):
            byte_count += len(chunk)
            require(byte_count <= expected_bytes, "Transfer exceeds its pinned byte count")
            digest.update(chunk)
            output.write(chunk)
    require(byte_count == expected_bytes and digest.hexdigest() == expected_hash, "Complete SHA-256 or byte count mismatch")


def fetch_archive(shard, destination, local_archive):
    if local_archive is not None:
        with local_archive.open("rb") as source:
            copy_verified(source, destination, shard["bytes"], shard["sha256"])
        return
    arguments = api_arguments(f"releases/assets/{shard['assetId']}", "application/octet-stream")
    with subprocess.Popen(arguments, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as request:
        try:
            copy_verified(request.stdout, destination, shard["bytes"], shard["sha256"])
            require(request.wait(timeout=30) == 0, "GitHub draft asset download failed")
        finally:
            if request.poll() is None:
                request.kill()


def stage_archive(archive, destination, models):
    expected = {f"{model['slug']}/preview.glb": model for model in models}
    with zipfile.ZipFile(archive) as zipped:
        members = zipped.infolist()
        require(len(members) == len(expected) and {member.filename for member in members} == expected.keys(),
                "Unexpected, missing or duplicate ZIP member")
        for member in members:
            model = expected[member.filename]
            mode = member.external_attr >> 16
            require(member.compress_type == zipfile.ZIP_STORED and not member.flag_bits & 1
                    and not member.is_dir() and stat.S_IFMT(mode) in (0, stat.S_IFREG)
                    and member.file_size == model["bytes"] and member.compress_size == model["bytes"],
                    f"Invalid stored model member: {member.filename}")
            filename = destination / "models" / member.filename
            filename.parent.mkdir(parents=True)
            with zipped.open(member) as source:
                copy_verified(source, filename, model["bytes"], model["sha256"])
            with filename.open("rb") as source:
                require(struct.unpack("<4sII", source.read(12)) == (b"glTF", 2, model["bytes"]),
                        f"Invalid reviewed GLB header: {member.filename}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--local-archive", type=Path, help="Use this archive for offline validation")
    args = parser.parse_args()
    require(os.environ.get("MANIFEST") == MANIFEST.as_posix(), "Unexpected transfer manifest path")
    shard_number = os.environ.get("SHARD", "")
    require(re.fullmatch(r"[1-6]", shard_number), "SHARD must be a single integer 1 through 6")

    manifest_data = MANIFEST.read_bytes()
    manifest = read_json(manifest_data)
    review_bytes=REVIEWED.read_bytes()
    require(hashlib.sha256(review_bytes).hexdigest()=="4a50d5477f253b36e7400bfe3353def3b1526d54ed173c89867de6abea9936c0", "Mismatched committed review")
    inventory = validate_inventory(manifest, read_json(review_bytes), read_json(PREVIEWS.read_bytes()))
    shard = manifest["shards"][int(shard_number) - 1]
    models = [inventory[slug] for slug in shard["slugs"]]
    require(not os.path.lexists(DESTINATION), "Transfer staging destination already exists")
    if args.local_archive is None:
        validate_release(manifest)

    DESTINATION.parent.mkdir(parents=True, exist_ok=True)
    require(not DESTINATION.parent.is_symlink(), "Unsafe transfer staging parent")
    work = Path(tempfile.mkdtemp(prefix=".draft-transfer-", dir=DESTINATION.parent))
    archive = work / "shard.zip"
    fetch_archive(shard, archive, args.local_archive)
    staged = work / "staged"
    stage_archive(archive, staged, models)
    (staged / "slugs.txt").write_text("\n".join(shard["slugs"]) + "\n")
    (staged / "previews.json").write_text("{}\n")
    proof = {
        "schema": SCHEMA,
        "status": "pass",
        "manifestSha256": hashlib.sha256(manifest_data).hexdigest(),
        "releaseId": manifest["releaseId"],
        "shard": shard["index"],
        "assetId": shard["assetId"],
        "archiveBytes": shard["bytes"],
        "archiveSha256": shard["sha256"],
        "completeArchiveHashVerified": True,
        "sourceMode": "draft-release" if args.local_archive is None else "offline-test",
        "models": models,
    }
    (staged / "source-proof.json").write_text(json.dumps(proof, indent=2) + "\n")
    require(not os.path.lexists(DESTINATION), "Transfer staging destination appeared during validation")
    staged.rename(DESTINATION)
    print(f"Staged shard {shard_number}: {len(models)} reviewed models, {shard['bytes']} archive bytes.")


if __name__ == "__main__":
    main()
