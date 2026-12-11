#!/usr/bin/env node
// Prepare private, source-bound interactive derivatives. Never edits a registry,
// publishes a model, replaces an original, or grants visual-review approval.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { cloneDocument, draco, getBounds, listTextureSlots, textureCompress } from '@gltf-transform/functions';
import draco3d from 'draco3dgltf';
import { MeshoptDecoder } from 'meshoptimizer';
import sharp from 'sharp';
import { INTERACTIVE_PREVIEW_LIMIT } from '../src/lib/viewer-preview.mjs';

export const INTERACTIVE_LIMIT = INTERACTIVE_PREVIEW_LIMIT;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHA = /^[a-f0-9]{64}$/;
const SLUG = /^[a-z0-9]+(?:[/-][a-z0-9]+)*$/;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const readJSON = async name => JSON.parse(await fs.readFile(name, 'utf8'));
const profiles = [
  { id: 'draco-textures-2048-lossless', textureSize: 2048, colorQuality: null, method: 'edgebreaker' },
  { id: 'draco-textures-2048-color90', textureSize: 2048, colorQuality: 90, method: 'edgebreaker' },
  { id: 'draco-textures-1536-color90', textureSize: 1536, colorQuality: 90, method: 'edgebreaker' },
];
const geometryEncoding = { encodeSpeed: 5, decodeSpeed: 5, quantizePosition: 20,
  quantizeNormal: 12, quantizeTexcoord: 14, quantizeColor: 12, quantizeGeneric: 16 };

export function validateLicense(record) {
  const url = new URL(record.license_url);
  assert.equal(url.origin, 'https://creativecommons.org');
  const allowed = /^\/publicdomain\/(zero\/1\.0|mark\/1\.0)\/$/.test(url.pathname)
    || /^\/licenses\/(by|by-sa|by-nc|by-nc-sa)\/(2\.0|2\.5|3\.0|4\.0)\/$/.test(url.pathname);
  assert(allowed && !url.search && !url.hash, 'License must explicitly allow adaptations; ND and unknown terms are held');
  assert(typeof record.license === 'string' && record.license.length > 0);
  const attribution = record.attribution || record.scan_author || '';
  assert(!url.pathname.startsWith('/licenses/') || attribution.trim(), 'Attribution-required source has no recorded attribution');
  return { name: record.license, url: url.href, attribution,
    sourceUrl: record.source_url || record.source_record_url || null,
    conditions: /\/by-nc/.test(url.pathname) ? 'Noncommercial; retain attribution and the source licence conditions.' : 'Retain attribution and the source licence conditions.' };
}

/** Build a review candidate, not an activated or visually approved registry row. */
export function buildInteractiveBinding(work, after, bytes, sha256, removedDegenerateTriangles = 0) {
  assert(SLUG.test(work.slug) && SHA.test(sha256));
  assert(Number.isSafeInteger(bytes) && bytes >= 12 && bytes <= INTERACTIVE_LIMIT);
  assert(Number.isSafeInteger(after.triangles) && after.triangles > 0);
  assert(Array.isArray(after.textures));
  for (const texture of after.textures) for (const edge of [texture.width, texture.height]) {
    assert(Number.isSafeInteger(edge) && edge > 0 && edge <= 2048, 'Derivative texture exceeds the registry limit');
  }
  const largestTexture = after.textures.length ? {
    width: Math.max(...after.textures.map(texture => texture.width)),
    height: Math.max(...after.textures.map(texture => texture.height)),
  } : null;
  assert(Number.isSafeInteger(removedDegenerateTriangles) && removedDegenerateTriangles >= 0);
  assert(work.license?.name && work.license?.url);
  const changes = 'Atrium compressed the geometry'
    + (after.textures.length ? ' and resized/re-encoded the existing texture maps' : '; no texture maps were added')
    + ' for this interactive preview; no triangle simplification or invented surface detail.'
    + (removedDegenerateTriangles ? ` The encoder omitted ${removedDegenerateTriangles} degenerate faces.` : '');
  return {
    original: { ...work.original },
    firstView: { url: `https://models.atrium.earth/models/first-views/${work.slug}/first-${sha256.slice(0, 12)}.glb`,
      bytes, sha256, triangles: after.triangles, largestTexture },
    interactiveOnly: true,
    license: work.license.name, licenseUrl: work.license.url, sourceUrl: work.license.sourceUrl || null,
    attribution: [work.license.attribution, changes, `Derivative supplied under ${work.license.name}: ${work.license.url}`].filter(Boolean).join(' '),
    changes,
  };
}

export function validateRequest(request, catalog, previews) {
  assert.equal(request.schema, 'atrium-interactive-preview-request/1');
  assert(Array.isArray(request.works) && request.works.length > 0 && request.works.length <= 60);
  assert(Number.isSafeInteger(request.maxSourceBytes) && request.maxSourceBytes > 0 && request.maxSourceBytes <= 1_600_000_000);
  const records = new Map(catalog.map(row => [row.slug, row]));
  const seen = new Set();
  let total = 0;
  const works = request.works.map(row => {
    assert(SLUG.test(row.slug) && !seen.has(row.slug), 'Unsafe or duplicate work'); seen.add(row.slug);
    const record = records.get(row.slug), preview = previews[row.slug];
    assert(record && !record.hidden && preview, 'Work must have an existing published preview');
    assert.deepEqual(row.original, { url: preview.url, bytes: preview.bytes, sha256: preview.sha256 }, 'Request differs from the original registry binding');
    assert(SHA.test(row.original.sha256) && Number.isSafeInteger(row.original.bytes) && row.original.bytes > INTERACTIVE_LIMIT && row.original.bytes <= 250_000_000);
    const url = new URL(row.original.url);
    assert.equal(url.origin, 'https://models.atrium.earth');
    assert.equal(url.pathname, `/models/previews/${row.slug}/preview-${row.original.sha256.slice(0, 12)}.glb`);
    assert(!url.username && !url.password && !url.search && !url.hash);
    total += row.original.bytes;
    return { ...row, title: record.title, license: validateLicense(record) };
  });
  assert(total <= request.maxSourceBytes, 'Exact source cohort exceeds its acquisition budget');
  return works;
}

function glbJSON(bytes) {
  assert(bytes.length >= 20 && bytes.toString('ascii', 0, 4) === 'glTF');
  assert.equal(bytes.readUInt32LE(4), 2); assert.equal(bytes.readUInt32LE(8), bytes.length);
  assert.equal(bytes.toString('ascii', 16, 20), 'JSON');
  const length = bytes.readUInt32LE(12); assert(length > 0 && length + 20 <= bytes.length);
  const json = JSON.parse(bytes.toString('utf8', 20, 20 + length));
  for (const item of [...json.buffers || [], ...json.images || []]) assert(!item.uri || item.uri.startsWith('data:'), 'External GLB dependencies are held');
  const known = new Set(ALL_EXTENSIONS.map(extension => extension.EXTENSION_NAME));
  for (const extension of json.extensionsUsed || []) assert(known.has(extension), `Unsupported extension ${extension}`);
  assert(!json.extensionsUsed?.includes('KHR_materials_pbrSpecularGlossiness'), 'Legacy specular/glossiness conversion needs separate material review');
  return json;
}

function sceneSignature(document) {
  const root = document.getRoot(), nodes = root.listNodes(), meshes = root.listMeshes();
  return { scenes: root.listScenes().map(scene => scene.listChildren().map(node => nodes.indexOf(node))),
    nodes: nodes.map(node => ({ name: node.getName(), translation: node.getTranslation(), rotation: node.getRotation(), scale: node.getScale(),
      mesh: meshes.indexOf(node.getMesh()), children: node.listChildren().map(child => nodes.indexOf(child)) })),
    skins: root.listSkins().length, animations: root.listAnimations().length };
}

async function materialSignature(io, document) {
  const { json } = await io.writeJSON(document);
  return { materials: json.materials || [], primitiveMaterials: (json.meshes || []).map(mesh => mesh.primitives.map(p => p.material ?? null)) };
}

function validateScene(before, after) {
  // glTF round trips may omit almost-unit scales. This permits only float
  // normalization, never a changed axis, baked rotation, hierarchy or scale.
  const clean = value => ({ ...value, nodes: value.nodes.map(({ translation, rotation, scale, ...node }) => node) });
  assert.deepEqual(clean(after), clean(before), 'Node hierarchy or scene membership changed');
  for (let i = 0; i < before.nodes.length; i++) for (const field of ['translation', 'rotation', 'scale']) {
    before.nodes[i][field].forEach((value, axis) => assert(
      Math.abs(value - after.nodes[i][field][axis]) <= 1e-7 * Math.max(1, Math.abs(value)),
      `Authored node ${field} changed beyond float round-trip tolerance`,
    ));
  }
}

async function inspect(document) {
  const root = document.getRoot(); let triangles = 0, vertices = 0, primitives = 0, degenerateTriangles = 0, surfaceArea = 0;
  for (const mesh of root.listMeshes()) for (const primitive of mesh.listPrimitives()) {
    assert.equal(primitive.getMode(), 4, 'Only triangle meshes are supported');
    assert.equal(primitive.listTargets().length, 0, 'Morph targets require a separate review pipeline');
    const positions = primitive.getAttribute('POSITION'); assert(positions);
    vertices += positions.getCount(); triangles += (primitive.getIndices()?.getCount() ?? positions.getCount()) / 3; primitives++;
    const xyz = positions.getArray(), indices = primitive.getIndices()?.getArray(), count = indices?.length ?? positions.getCount();
    for (let t = 0; t < count; t += 3) {
      const a = (indices?.[t] ?? t) * 3, b = (indices?.[t + 1] ?? t + 1) * 3, c = (indices?.[t + 2] ?? t + 2) * 3;
      const ux = xyz[b] - xyz[a], uy = xyz[b + 1] - xyz[a + 1], uz = xyz[b + 2] - xyz[a + 2];
      const vx = xyz[c] - xyz[a], vy = xyz[c + 1] - xyz[a + 1], vz = xyz[c + 2] - xyz[a + 2];
      const cross = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
      if (cross.every(value => value === 0)) degenerateTriangles++;
      surfaceArea += Math.hypot(...cross) / 2;
    }
  }
  assert(Number.isSafeInteger(triangles) && triangles > 0);
  const textures = [];
  for (const texture of root.listTextures()) {
    const image = texture.getImage(); assert(image?.length);
    const metadata = await sharp(Buffer.from(image)).metadata();
    textures.push({ name: texture.getName(), mimeType: texture.getMimeType(), bytes: image.length, width: metadata.width, height: metadata.height,
      channels: metadata.channels, alpha: metadata.hasAlpha, slots: listTextureSlots(texture).sort(), sha256: hash(image) });
  }
  return { triangles, degenerateTriangles, surfaceArea, vertices, primitives, meshes: root.listMeshes().length, materials: root.listMaterials().length,
    bounds: root.listScenes().map(scene => getBounds(scene)), textures };
}

function validateGeometry(before, after) {
  // Draco removes zero-area faces and coordinate quantization can change the
  // exact-zero classification. No simplifier runs: bound face loss by the
  // source's measured degenerates, and separately preserve surface area.
  const removed = before.triangles - after.triangles;
  assert(removed >= 0 && removed <= before.degenerateTriangles, 'Triangle loss exceeds the source’s degenerate-face count');
  assert(Math.abs(after.surfaceArea - before.surfaceArea) <= Math.max(1e-12, before.surfaceArea * 0.0001), 'Surface area changed beyond 0.01%');
  for (const field of ['primitives', 'meshes', 'materials']) assert.equal(after[field], before[field], `Changed ${field}`);
  assert.equal(after.textures.length, before.textures.length, 'Lost texture bindings');
  for (let i = 0; i < before.textures.length; i++) {
    assert.deepEqual(after.textures[i].slots, before.textures[i].slots, 'Changed authored texture slots');
    assert.equal(after.textures[i].alpha, before.textures[i].alpha, 'Changed texture alpha presence');
  }
  for (let i = 0; i < before.bounds.length; i++) {
    const a = before.bounds[i], b = after.bounds[i];
    const extent = Math.max(...a.max.map((x, axis) => x - a.min[axis]));
    for (const side of ['min', 'max']) for (let axis = 0; axis < 3; axis++) {
      assert(Math.abs(a[side][axis] - b[side][axis]) <= Math.max(1e-7, extent * 0.0002), 'Compression changed model bounds beyond its quantization tolerance');
    }
  }
}

async function privateOutput(directory) {
  const output = path.resolve(directory), parent = path.dirname(output);
  assert(output.startsWith(path.join(ROOT, '.atrium-ingest') + path.sep), 'Output must be in this checkout’s ignored intake directory');
  await fs.mkdir(parent, { recursive: true, mode: 0o700 });
  assert.equal(await fs.realpath(parent), parent, 'Output parent must not be an alias');
  execFileSync('git', ['check-ignore', '-q', '--', path.relative(ROOT, output)], { cwd: ROOT });
  await fs.mkdir(output, { mode: 0o700 });
  return output;
}

async function acquire(work, destination) {
  if (work.sourceLocalPath) {
    const source = path.resolve(ROOT, work.sourceLocalPath);
    assert(source.startsWith(path.join(ROOT, '.atrium-ingest') + path.sep) && await fs.realpath(source) === source, 'Local source must be an unaliased private intake file');
    const before = await fs.stat(source, { bigint: true }); assert(before.isFile());
    const bytes = await fs.readFile(source), after = await fs.stat(source, { bigint: true });
    assert.deepEqual([before.dev, before.ino, before.size, before.mtimeNs, before.ctimeNs], [after.dev, after.ino, after.size, after.mtimeNs, after.ctimeNs]);
    assert.equal(bytes.length, work.original.bytes); assert.equal(hash(bytes), work.original.sha256); glbJSON(bytes);
    await fs.writeFile(destination, bytes, { flag: 'wx', mode: 0o600 });
    return bytes;
  }
  const response = await fetch(work.original.url, { redirect: 'error', signal: AbortSignal.timeout(180_000), headers: { 'Accept-Encoding': 'identity' } });
  assert.equal(response.status, 200, 'Exact original fetch did not succeed');
  const length = response.headers.get('content-length'); if (length !== null) assert.equal(Number(length), work.original.bytes);
  const chunks = []; let total = 0;
  for await (const chunk of response.body) { total += chunk.length; assert(total <= work.original.bytes, 'Source exceeded its exact byte budget'); chunks.push(chunk); }
  const bytes = Buffer.concat(chunks); assert.equal(bytes.length, work.original.bytes); assert.equal(hash(bytes), work.original.sha256);
  glbJSON(bytes);
  await fs.writeFile(destination, bytes, { flag: 'wx', mode: 0o600 });
  return bytes;
}

async function toolsVersions() {
  const result = {};
  for (const name of ['@gltf-transform/core', '@gltf-transform/extensions', '@gltf-transform/functions', 'draco3dgltf', 'meshoptimizer', 'sharp']) {
    result[name] = (await readJSON(path.join(ROOT, 'node_modules', name, 'package.json'))).version;
  }
  for (const name of ['@gltf-transform/core', '@gltf-transform/extensions', '@gltf-transform/functions']) assert.equal(result[name], '4.4.2', 'Use the repository-pinned glTF tools');
  return result;
}

export async function prepare(requestFile, outDirectory) {
  const requestBytes = await fs.readFile(requestFile), request = JSON.parse(requestBytes);
  const works = validateRequest(request, await readJSON(path.join(ROOT, 'src/data/catalog.json')), await readJSON(path.join(ROOT, 'src/data/previews.json')));
  const versions = await toolsVersions(), output = await privateOutput(outDirectory);
  const report = { schema: 'atrium-interactive-preview-preparation/1', requestSha256: hash(requestBytes), maxBytes: INTERACTIVE_LIMIT,
    createdAt: new Date().toISOString(), toolVersions: versions, geometryEncoding, visualReviewRequired: true, works: [] };
  const save = () => fs.writeFile(path.join(output, 'report.private.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
  await save();
  await MeshoptDecoder.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({
    'draco3d.decoder': await draco3d.createDecoderModule(), 'draco3d.encoder': await draco3d.createEncoderModule(), 'meshopt.decoder': MeshoptDecoder,
  });
  for (const work of works) {
    const folder = path.join(output, work.slug); await fs.mkdir(folder, { recursive: true, mode: 0o700 });
    const row = { slug: work.slug, title: work.title, license: work.license, original: work.original, status: 'preparing', attempts: [] };
    report.works.push(row); await save();
    try {
      const originalPath = path.join(folder, 'original.glb'), bytes = await acquire(work, originalPath);
      row.originalPath = originalPath;
      const source = await io.readBinary(bytes), sourceScene = sceneSignature(source);
      assert(!sourceScene.skins && !sourceScene.animations, 'Animated or skinned models require a separate review');
      const sourceMaterials = await materialSignature(io, source); row.before = await inspect(source);
      for (const profile of profiles) {
        const doc = cloneDocument(source);
        await doc.transform(textureCompress({ encoder: sharp, targetFormat: 'webp', resize: [profile.textureSize, profile.textureSize], lossless: true, effort: 60 }));
        if (profile.colorQuality) await doc.transform(textureCompress({ encoder: sharp, targetFormat: 'webp', slots: /^(baseColorTexture|emissiveTexture)$/, quality: profile.colorQuality, effort: 60 }));
        await doc.transform(draco({ method: profile.method, ...geometryEncoding }));
        const generated = Buffer.from(await io.writeBinary(doc)); glbJSON(generated);
        const afterDoc = await io.readBinary(generated), after = await inspect(afterDoc);
        validateScene(sourceScene, sceneSignature(afterDoc));
        assert.deepEqual(await materialSignature(io, afterDoc), sourceMaterials, 'Authored material parameters or bindings changed');
        validateGeometry(row.before, after);
        const sha256 = hash(generated), attempt = { profile, bytes: generated.length, sha256, triangles: after.triangles };
        row.attempts.push(attempt);
        if (generated.length > INTERACTIVE_LIMIT) continue;
        const modelPath = path.join(folder, `first-${sha256.slice(0, 12)}.glb`);
        await fs.writeFile(modelPath, generated, { flag: 'wx', mode: 0o600 });
        const persisted = await fs.readFile(modelPath); assert.equal(persisted.length, generated.length); assert.equal(hash(persisted), sha256);
        row.after = after; row.modelPath = modelPath; row.status = 'prepared-needs-visual-review';
        row.binding = buildInteractiveBinding(work, after, generated.length, sha256, row.before.triangles - after.triangles);
        row.process = { profile, triangleSimplification: false, removedDegenerateTriangles: row.before.triangles - after.triangles,
          authoredMaterials: 'unchanged', authoredAxesAndNodeTransforms: 'preserved within 1e-7 float round-trip tolerance', textureChange: 'Resized and re-encoded existing maps; no invented surface detail.' };
        break;
      }
      if (row.status === 'preparing') row.status = 'held-over-byte-cap';
    } catch (error) { row.status = 'held'; row.error = error.message; }
    await save();
    console.log(JSON.stringify({ slug: row.slug, status: row.status, sourceBytes: row.original.bytes, bytes: row.binding?.firstView.bytes, error: row.error }));
  }
  report.completedAt = new Date().toISOString(); await save();
  return report;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const { values } = parseArgs({ options: { request: { type: 'string' }, out: { type: 'string' }, 'validate-only': { type: 'boolean' } } });
  assert(values.request, '--request is required');
  if (values['validate-only']) {
    const works = validateRequest(await readJSON(values.request), await readJSON(path.join(ROOT, 'src/data/catalog.json')), await readJSON(path.join(ROOT, 'src/data/previews.json')));
    console.log(JSON.stringify({ valid: true, works: works.length, sourceBytes: works.reduce((n, row) => n + row.original.bytes, 0), maxInteractiveBytes: INTERACTIVE_LIMIT }));
  } else {
    assert(values.out, '--out is required');
    const report = await prepare(values.request, values.out);
    if (report.works.some(row => row.status !== 'prepared-needs-visual-review')) process.exitCode = 1;
  }
}
