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
import { ALL_EXTENSIONS, EXTMeshoptCompression } from '@gltf-transform/extensions';
import { cloneDocument, draco, getBounds, listTextureSlots, textureCompress } from '@gltf-transform/functions';
import draco3d from 'draco3dgltf';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';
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
  { id: 'draco-textures-1024-color90', textureSize: 1024, colorQuality: 90, method: 'edgebreaker' },
];
const geometryEncoding = { encodeSpeed: 5, decodeSpeed: 5, quantizePosition: 20,
  quantizeNormal: 12, quantizeTexcoord: 14, quantizeColor: 12, quantizeGeneric: 16 };
const MAX_IMAGE_PIXELS = 16_384 * 16_384;

export function validateLicense(record) {
  const url = new URL(record.license_url);
  if (url.protocol === 'http:' && url.hostname === 'creativecommons.org' && !url.port) url.protocol = 'https:';
  assert.equal(url.origin, 'https://creativecommons.org');
  const allowed = /^\/publicdomain\/(zero\/1\.0|mark\/1\.0)\/$/.test(url.pathname)
    || /^\/licenses\/(by|by-sa|by-nc|by-nc-sa)\/(2\.0|2\.5|3\.0|4\.0)\/$/.test(url.pathname);
  assert(allowed && !url.username && !url.password && !url.search && !url.hash, 'License must explicitly allow adaptations; ND and unknown terms are held');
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
    assert(row.geometryStrategy === undefined || ['auto', 'meshopt', 'draco'].includes(row.geometryStrategy));
    assert(row.positionBits === undefined || [16, 20].includes(row.positionBits), 'Only bounded 16/20-bit position encoding is supported');
    if (request.localOnly) assert(typeof row.sourceLocalPath === 'string', 'Local-only requests require every original path');
    const record = records.get(row.slug), preview = previews[row.slug];
    assert(record && !record.hidden && preview, 'Work must have an existing published preview');
    assert.equal(row.original.url, preview.url, 'Request differs from the original registry URL');
    assert.equal(row.original.bytes, preview.bytes, 'Request differs from the original registry length');
    assert(Number.isSafeInteger(row.original.bytes) && row.original.bytes > INTERACTIVE_LIMIT && row.original.bytes <= 250_000_000);
    const url = new URL(row.original.url);
    assert.equal(url.origin, 'https://models.atrium.earth');
    const prefix = url.pathname.match(/\/preview-([a-f0-9]{12,64})\.glb$/)?.[1];
    assert((prefix && url.pathname === `/models/previews/${row.slug}/preview-${prefix}.glb`)
      || (url.pathname === `/models/previews/${row.slug}/preview.glb` && SHA.test(preview.sha256 || '')),
    'Mutable legacy originals require a trusted full registry digest');
    if (preview.sha256) { assert(SHA.test(preview.sha256)); assert.equal(row.original.sha256, preview.sha256); }
    else assert(prefix, 'Missing both a full registry digest and an immutable URL prefix');
    if (row.original.sha256 !== undefined) assert(SHA.test(row.original.sha256) && (!prefix || row.original.sha256.startsWith(prefix)));
    assert(!url.username && !url.password && !url.search && !url.hash);
    total += row.original.bytes;
    return { ...row, original: { ...row.original }, immutableHashPrefix: prefix || null,
      sourcePinning: preview.sha256 ? 'registry-full-sha256' : 'immutable-url-prefix-plus-measured-full-sha256',
      title: record.title, license: validateLicense(record) };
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

function accessorSignature(accessor) {
  if (!accessor) return null;
  const array = accessor.getArray();
  return { type: accessor.getType(), componentType: accessor.getComponentType(), normalized: accessor.getNormalized(),
    count: accessor.getCount(), sha256: hash(Buffer.from(array.buffer, array.byteOffset, array.byteLength)) };
}

function indexSignature(accessor) {
  if (!accessor) return null;
  assert.equal(accessor.getType(), 'SCALAR'); assert.equal(accessor.getNormalized(), false);
  assert([5121, 5123, 5125].includes(accessor.getComponentType()));
  // Writers may store the same small unsigned indices in 16 rather than 32 bits.
  // Compare their exact values in a common representation, never just the count.
  const array = accessor.getArray(), normalized = Buffer.alloc(array.length * 4);
  array.forEach((value, index) => normalized.writeUInt32LE(value, index * 4));
  return { count: array.length, sha256: hash(normalized) };
}

function animationSignature(document) {
  const root = document.getRoot(), nodes = root.listNodes();
  return root.listAnimations().map(animation => ({ name: animation.getName(), channels: animation.listChannels().map(channel => {
    const sampler = channel.getSampler();
    return { targetNode: nodes.indexOf(channel.getTargetNode()), targetPath: channel.getTargetPath(),
      interpolation: sampler.getInterpolation(), input: accessorSignature(sampler.getInput()), output: accessorSignature(sampler.getOutput()) };
  }) }));
}

// Writer decomposition can normalize an authored matrix. Restore only the original
// transform fields, leaving all generated buffer offsets and compression untouched.
export function restoreAuthoredTransforms(bytes, originalJSON) {
  const json = glbJSON(bytes);
  assert.equal(json.nodes?.length || 0, originalJSON.nodes?.length || 0, 'Writer changed the node count');
  for (let i = 0; i < (json.nodes || []).length; i++) {
    const node = json.nodes[i], original = originalJSON.nodes[i];
    assert.equal(node.name || '', original.name || '', 'Writer changed node ordering');
    assert.deepEqual(node.children || [], original.children || [], 'Writer changed the hierarchy');
    for (const field of ['matrix', 'translation', 'rotation', 'scale']) {
      delete node[field];
      if (original[field] !== undefined) node[field] = original[field];
    }
  }
  const encoded = Buffer.from(JSON.stringify(json)), padded = Buffer.alloc(Math.ceil(encoded.length / 4) * 4, 0x20);
  encoded.copy(padded);
  const tail = bytes.subarray(20 + bytes.readUInt32LE(12)), result = Buffer.alloc(20 + padded.length + tail.length);
  bytes.copy(result, 0, 0, 20); result.writeUInt32LE(result.length, 8); result.writeUInt32LE(padded.length, 12);
  padded.copy(result, 20); tail.copy(result, 20 + padded.length);
  return result;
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
  const nonTrianglePrimitives = [];
  for (const mesh of root.listMeshes()) for (const primitive of mesh.listPrimitives()) {
    assert.equal(primitive.listTargets().length, 0, 'Morph targets require a separate review pipeline');
    const positions = primitive.getAttribute('POSITION'); assert(positions);
    vertices += positions.getCount(); primitives++;
    if (primitive.getMode() !== 4) {
      assert([0, 1, 2, 3].includes(primitive.getMode()), 'Unsupported non-triangle primitive mode');
      nonTrianglePrimitives.push({ mode: primitive.getMode(), indices: indexSignature(primitive.getIndices()),
        attributes: primitive.listSemantics().map(name => [name, accessorSignature(primitive.getAttribute(name))]) });
      continue;
    }
    triangles += (primitive.getIndices()?.getCount() ?? positions.getCount()) / 3;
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
    const metadata = await sharp(Buffer.from(image), { limitInputPixels: MAX_IMAGE_PIXELS }).metadata();
    textures.push({ name: texture.getName(), mimeType: texture.getMimeType(), bytes: image.length, width: metadata.width, height: metadata.height,
      channels: metadata.channels, alpha: metadata.hasAlpha, slots: listTextureSlots(texture).sort(), sha256: hash(image) });
  }
  return { triangles, degenerateTriangles, surfaceArea, vertices, primitives, nonTrianglePrimitives, meshes: root.listMeshes().length, materials: root.listMaterials().length,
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
  assert.deepEqual(after.nonTrianglePrimitives, before.nonTrianglePrimitives, 'Authored line or point geometry changed');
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
  const verify = bytes => {
    assert.equal(bytes.length, work.original.bytes);
    const sha256 = hash(bytes);
    if (work.original.sha256) assert.equal(sha256, work.original.sha256);
    else assert(work.immutableHashPrefix && sha256.startsWith(work.immutableHashPrefix), 'Fetched original does not match its immutable URL digest');
    work.original.sha256 = sha256;
    glbJSON(bytes);
  };
  if (work.sourceLocalPath) {
    const source = path.resolve(ROOT, work.sourceLocalPath);
    assert(source.startsWith(path.join(ROOT, '.atrium-ingest') + path.sep) && await fs.realpath(source) === source, 'Local source must be an unaliased private intake file');
    const before = await fs.stat(source, { bigint: true }); assert(before.isFile());
    const bytes = await fs.readFile(source), after = await fs.stat(source, { bigint: true });
    assert.deepEqual([before.dev, before.ino, before.size, before.mtimeNs, before.ctimeNs], [after.dev, after.ino, after.size, after.mtimeNs, after.ctimeNs]);
    verify(bytes);
    return { bytes, originalPath: source, reusedLocalSource: true };
  }
  const response = await fetch(work.original.url, { redirect: 'error', signal: AbortSignal.timeout(180_000), headers: { 'Accept-Encoding': 'identity' } });
  assert.equal(response.status, 200, 'Exact original fetch did not succeed');
  const length = response.headers.get('content-length'); if (length !== null) assert.equal(Number(length), work.original.bytes);
  const chunks = []; let total = 0;
  for await (const chunk of response.body) { total += chunk.length; assert(total <= work.original.bytes, 'Source exceeded its exact byte budget'); chunks.push(chunk); }
  const bytes = Buffer.concat(chunks); verify(bytes);
  await fs.writeFile(destination, bytes, { flag: 'wx', mode: 0o600 });
  return { bytes, originalPath: destination, reusedLocalSource: false };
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
  const save = async () => {
    const temporary = path.join(output, 'report.private.json.tmp');
    await fs.writeFile(temporary, JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    await fs.rename(temporary, path.join(output, 'report.private.json'));
  };
  await save();
  await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready]);
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({
    'draco3d.decoder': await draco3d.createDecoderModule(), 'draco3d.encoder': await draco3d.createEncoderModule(),
    'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder,
  });
  for (const work of works) {
    const folder = path.join(output, work.slug); await fs.mkdir(folder, { recursive: true, mode: 0o700 });
    const row = { slug: work.slug, title: work.title, license: work.license, original: work.original,
      sourcePinning: work.sourcePinning, status: 'preparing', attempts: [] };
    report.works.push(row); await save();
    try {
      const { bytes, originalPath, reusedLocalSource } = await acquire(work, path.join(folder, 'original.glb'));
      row.originalPath = originalPath; row.reusedLocalSource = reusedLocalSource;
      const originalJSON = glbJSON(bytes);
      const source = await io.readBinary(bytes), sourceScene = sceneSignature(source);
      assert(!sourceScene.skins, 'Skinned models require a separate review');
      const sourceAnimations = animationSignature(source);
      const sourceMaterials = await materialSignature(io, source); row.before = await inspect(source);
      const methods = work.geometryStrategy && work.geometryStrategy !== 'auto' ? [work.geometryStrategy]
        : sourceScene.animations || row.before.nonTrianglePrimitives.length ? ['meshopt', 'draco'] : ['draco', 'meshopt'];
      const textureProfiles = profiles.filter(profile => profile.textureSize === 2048
        || row.before.textures.some(texture => Math.max(texture.width, texture.height) > profile.textureSize));
      profileLoop: for (const textureProfile of textureProfiles) {
        // Reuse one set of encoded maps across transport candidates. Derive every
        // map from the original rather than recompressing an earlier candidate.
        const textured = cloneDocument(source);
        const options = { encoder: sharp, targetFormat: 'webp', resize: [textureProfile.textureSize, textureProfile.textureSize],
          limitInputPixels: MAX_IMAGE_PIXELS, effort: 60 };
        if (textureProfile.colorQuality) {
          await textured.transform(textureCompress({ ...options, slots: /^(?!baseColorTexture$|emissiveTexture$)/, lossless: true }));
          await textured.transform(textureCompress({ ...options, slots: /^(baseColorTexture|emissiveTexture)$/, quality: textureProfile.colorQuality, lossless: false }));
        } else await textured.transform(textureCompress({ ...options, lossless: true }));
        for (const method of methods) {
          const profile = { ...textureProfile, method, id: textureProfile.id.replace(/^draco/, method) };
          const attempt = { profile }; row.attempts.push(attempt);
          try {
            const doc = cloneDocument(textured);
            for (const extension of doc.getRoot().listExtensionsUsed()) {
              if (['KHR_draco_mesh_compression', 'EXT_meshopt_compression'].includes(extension.extensionName)) extension.dispose();
            }
            if (method === 'meshopt') doc.createExtension(EXTMeshoptCompression).setRequired(true)
              .setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });
            else await doc.transform(draco({ method: 'edgebreaker', ...geometryEncoding, quantizePosition: work.positionBits || geometryEncoding.quantizePosition }));
            const generated = restoreAuthoredTransforms(Buffer.from(await io.writeBinary(doc)), originalJSON);
            const generatedJSON = glbJSON(generated), sha256 = hash(generated);
            Object.assign(attempt, { bytes: generated.length, sha256 });
            // An oversized candidate cannot be activated: do not spend a second
            // full geometry/texture decode on it or mislabel it verified.
            if (generated.length > INTERACTIVE_LIMIT) { attempt.status = 'over-byte-cap-unreviewed'; continue; }
            const afterDoc = await io.readBinary(generated), after = await inspect(afterDoc);
            validateScene(sourceScene, sceneSignature(afterDoc));
            assert.deepEqual(animationSignature(afterDoc), sourceAnimations, 'Authored animation channels or samples changed');
            assert.deepEqual({ materials: generatedJSON.materials || [],
              primitiveMaterials: (generatedJSON.meshes || []).map(mesh => mesh.primitives.map(p => p.material ?? null)) },
            sourceMaterials, 'Authored material parameters or bindings changed');
            validateGeometry(row.before, after);
            const modelPath = path.join(folder, `first-${sha256.slice(0, 12)}.glb`);
            await fs.writeFile(modelPath, generated, { flag: 'wx', mode: 0o600 });
            const persisted = await fs.readFile(modelPath); assert.equal(persisted.length, generated.length); assert.equal(hash(persisted), sha256);
            attempt.status = 'integrity-passed'; attempt.triangles = after.triangles;
            row.after = after; row.modelPath = modelPath; row.status = 'prepared-needs-visual-review';
            row.binding = buildInteractiveBinding(work, after, generated.length, sha256, row.before.triangles - after.triangles);
            row.process = { profile, triangleSimplification: false, removedDegenerateTriangles: row.before.triangles - after.triangles,
              geometryEncoding: method === 'meshopt' ? { method: 'lossless-transport' } : { ...geometryEncoding, quantizePosition: work.positionBits || geometryEncoding.quantizePosition },
              authoredMaterials: 'unchanged', authoredAxesAndNodeTransforms: 'exact original JSON transforms retained',
              authoredAnimation: 'channel targets, interpolation and sample digests unchanged',
              geometryTransport: method === 'meshopt' ? 'Meshopt without quantization, reordering or filtering' : 'Draco with bounded quantization',
              textureChange: 'Resized and re-encoded existing maps; no invented surface detail.' };
            break profileLoop;
          } catch (error) { attempt.status = 'held'; attempt.error = error.message; }
          await save();
        }
      }
      if (row.status === 'preparing') row.status = row.attempts.every(attempt => attempt.status === 'over-byte-cap-unreviewed')
        ? 'held-over-byte-cap' : 'held-candidate-integrity';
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
