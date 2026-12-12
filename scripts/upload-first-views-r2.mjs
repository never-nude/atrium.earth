// Upload exact reviewed first-view files to immutable, content-bound R2 keys.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { sha256Hex, signRequest } from './r2-sigv4.mjs';

const stage = '.atrium-ingest/first-view-transfer';
const publicBase = 'https://models.atrium.earth';
const origin = 'https://atrium.earth';
const mime = 'model/gltf-binary';
const {
  R2_ACCOUNT_ID: account,
  R2_BUCKET: bucket,
  R2_ACCESS_KEY_ID: accessKeyId,
  R2_SECRET_ACCESS_KEY: secretAccessKey,
} = process.env;
assert(/^[a-f0-9]{32}$/.test(account) && /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)
  && accessKeyId && secretAccessKey, 'Required R2 credentials are unavailable');
const endpoint = `https://${account}.r2.cloudflarestorage.com/${bucket}`;
const proof = JSON.parse(await readFile(join(stage, 'source-proof.json'), 'utf8'));
assert.equal(proof.source, 'draft-release', 'Expected authenticated draft staging');
assert.equal(proof.registrySha256, sha256Hex(await readFile('src/data/first-view-models.json')));
assert.equal(proof.manifestSha256, sha256Hex(await readFile('docs/ingest/2026-12-11-first-view-draft-transfer.json')));
assert(Array.isArray(proof.models) && proof.models.length > 0 && proof.models.length <= 40);

function assertGlbHeader(header, bytes) {
  assert(header.length >= 12 && header.toString('ascii', 0, 4) === 'glTF'
    && header.readUInt32LE(4) === 2 && header.readUInt32LE(8) === bytes, 'Invalid GLB2 header');
}

async function retry(operation) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof assert.AssertionError || error.retryable === false || attempt >= 3) throw error;
      await setTimeout(1000 * 2 ** attempt);
    }
  }
}

async function createImmutable(model, body) {
  const url = `${endpoint}/${model.key}`;
  const { headers } = signRequest({
    method: 'PUT', url, accessKeyId, secretAccessKey, payloadHash: model.sha256,
    headers: {
      'content-type': mime,
      'cache-control': 'public, max-age=31536000, immutable',
      'if-none-match': '*',
    },
  });
  const response = await fetch(url, { method: 'PUT', headers, body, redirect: 'error',
    signal: AbortSignal.timeout(90_000) });
  await response.body?.cancel().catch(() => {});
  if (response.status === 412) return 'existing';
  if (response.ok) return 'created';
  throw Object.assign(new Error(`Immutable R2 PUT returned HTTP ${response.status}`), {
    retryable: response.status >= 500 || [409, 429].includes(response.status),
  });
}

async function verifyDelivery(model) {
  const response = await fetch(model.url, {
    redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(90_000),
    headers: { origin, 'accept-encoding': 'identity' },
  });
  const contentType = response.headers.get('content-type')?.split(';', 1)[0].trim();
  const cors = response.headers.get('access-control-allow-origin');
  const length = response.headers.get('content-length');
  if (response.status !== 200 || contentType !== mime || ![origin, '*'].includes(cors)
    || (length !== null && Number(length) !== model.bytes) || !response.body) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`Public response failed HTTP, length, GLB MIME, or production CORS (${response.status})`);
  }
  const hash = createHash('sha256');
  const header = Buffer.alloc(12);
  let bytes = 0;
  for await (const chunk of response.body) {
    if (bytes < header.length) Buffer.from(chunk).copy(header, bytes, 0, header.length - bytes);
    bytes += chunk.byteLength;
    assert(bytes <= model.bytes, 'Public data exceeds the pinned byte count');
    hash.update(chunk);
  }
  assert(bytes === model.bytes && hash.digest('hex') === model.sha256, 'Public bytes or SHA-256 changed');
  assertGlbHeader(header, bytes);
  return { status: 200, contentType, accessControlAllowOrigin: cors, glb2: true, verifiedAt: new Date().toISOString() };
}

async function transfer(model) {
  assert(/^[a-z0-9][a-z0-9-]*(?:\/[a-z0-9][a-z0-9-]*)*$/.test(model.slug) && /^[a-f0-9]{64}$/.test(model.sha256)
    && Number.isSafeInteger(model.bytes) && model.bytes >= 20 && model.bytes <= 10_000_000, 'Invalid model metadata');
  assert.equal(model.key, `models/first-views/${model.slug}/first-${model.sha256.slice(0, 12)}.glb`);
  assert.equal(model.url, `${publicBase}/${model.key}`);
  const body = await readFile(join(stage, model.key));
  assert(body.length === model.bytes && sha256Hex(body) === model.sha256, 'Staged model bytes changed');
  assertGlbHeader(body, body.length);
  const put = await retry(() => createImmutable(model, body));
  const publicReceipt = await retry(() => verifyDelivery(model));
  console.log(`${put} and verified ${model.slug} (${model.bytes} bytes)`);
  return { ...model, put, public: publicReceipt };
}

const report = {
  schema: 'atrium-first-view-r2-delivery/1',
  sourceProof: proof.manifestSha256,
  shard: proof.shard,
  verified: [],
  failed: [],
};
const pending = proof.models[Symbol.iterator]();
await Promise.all(Array.from({ length: 5 }, async () => {
  for (const model of pending) {
    try {
      report.verified.push(await transfer(model));
    } catch (error) {
      report.failed.push({ slug: model.slug, reason: error.message });
      console.error(`Transfer failed for ${model.slug}: ${error.message}`);
    }
  }
}));
await writeFile(join(stage, 'report.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
console.log(JSON.stringify({ shard: report.shard, verified: report.verified.length, failed: report.failed.length }));
if (report.verified.length !== proof.models.length) process.exitCode = 1;
