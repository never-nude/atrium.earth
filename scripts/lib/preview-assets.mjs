import { createReadStream } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { firstViewFor } from '../../src/lib/first-view-models.mjs';
import { artworkPreviewPath, previewVersion } from '../../src/lib/artwork-preview.mjs';
import { prepareArtworkPreview } from './prepare-artwork-preview.mjs';

const modelPrefix = '/__atrium-model/';
export const firstViewPrefix = '/__atrium-first-view/';
const firstViewAssetPrefix = '/models/first-views/';
const allowedOrigins = new Set(['https://models.atrium.earth', 'https://atrium.earth']);
const contentTypes = { '.webp': 'image/webp', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.js': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm', '.html': 'text/html', '.css': 'text/css' };
const isInside = (root, file) => {
  const relative = path.relative(root, file);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
};

async function existingFile(root, pathname) {
  if (!root) return null;
  try {
    const resolvedRoot = await realpath(root);
    const file = await realpath(path.resolve(resolvedRoot, `.${pathname}`));
    if (!isInside(resolvedRoot, file)) return null;
    const info = await stat(file);
    return info.isFile() ? { file, info } : null;
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes(error.code)) return null;
    throw error;
  }
}

function validHeader(header, bytes) {
  return header.length >= 12 && header.toString('ascii', 0, 4) === 'glTF'
    && header.readUInt32LE(4) === 2 && header.readUInt32LE(8) === bytes;
}

// The separately built gallery embeds the CDN address in both the scene and
// its AR binding. Keep those copies identical and use the same preview relay as
// individual works. The CDN only accepts the published site's browser origin.
async function galleryPreview(file, previews, base) {
  const source = await readFile(file, 'utf8');
  const binding = /("modelUrl"\s*:\s*")(https:\/\/(?:models\.)?atrium\.earth\/models\/previews\/([a-z0-9_/-]+)\/preview(?:-[a-f0-9]+)?\.glb)"/g;
  const models = source.replace(binding, (match, key, url, slug) => {
    if (previews[slug]?.url !== url) return match;
    return key + base + modelPrefix + encodeURIComponent(slug) + '"';
  });
  // The room drawer embeds absolute production thumbnails. Keep those on
  // this preview too so it shows the same cutouts as the rest of the site.
  const thumbnail = /("thumbnail"\s*:\s*")https:\/\/atrium\.earth\/previews\/renders\/([a-z0-9_/-]+)\/thumb\.webp"/g;
  const body = models.replace(thumbnail, (match, key, slug) =>
    Object.hasOwn(previews, slug) ? key + base + artworkPreviewPath(slug) + '"' : match);
  return { body: Buffer.from(body) };
}

async function validLocalModel(candidate, record, hashPrefix) {
  if (!candidate || candidate.info.size !== record.bytes) return false;
  let header = Buffer.alloc(0);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(candidate.file)) {
    if (header.length < 12) header = Buffer.concat([header, chunk.subarray(0, 12 - header.length)]);
    hash.update(chunk);
  }
  return validHeader(header, record.bytes) && (!hashPrefix || hash.digest('hex').startsWith(hashPrefix));
}

// Registered only by Vite's development server. No serving copy or model cache
// is written; every remote URL must come from this checkout's fixed preview map.
export function previewAssets({ firstViewPublicDir } = {}) {
  return {
    name: 'atrium-read-only-preview-assets',
    apply: 'serve',
    config(config) {
      return { cacheDir: path.resolve(config.root || process.cwd(), '.astro/vite-cache') };
    },
    async configureServer(server) {
      const modelData = await Promise.all(['previews.json', 'first-view-models.json']
        .map(name => readFile(path.join(server.config.root, 'src/data', name), 'utf8')));
      const [previews, bindings] = modelData.map(source => JSON.parse(source));
      const firstViews = new Map(Object.entries(bindings).flatMap(([slug, binding]) => {
        const record = firstViewFor(slug, previews[slug], binding, { interactive: true });
        return record ? [[slug, record]] : [];
      }));
      const localFirstViews = new Map([...firstViews.values()]
        .filter(record => record.url.startsWith('/')).map(record => [record.url, record]));
      const externalPublic = process.env.ATRIUM_PREVIEW_PUBLIC_DIR;
      const artworkPreviews = process.env.ATRIUM_PREVIEW_ARTWORK_DIR;
      const roots = [...new Set([externalPublic, path.join(server.config.root, 'public')].filter(Boolean))];
      const viewerStillsDirectory = path.join(server.config.root, 'public/images/viewer-stills');
      const firstViewRoots = firstViewPublicDir ? [firstViewPublicDir] : roots;
      const base = server.config.base.replace(/\/$/, '');
      server.middlewares.use(async (req, res, next) => {
        const controller = new AbortController();
        try {
          const requestUrl = new URL(req.url || '/', 'http://localhost');
          let pathname = requestUrl.pathname;
          if (base && pathname.startsWith(`${base}/`)) pathname = pathname.slice(base.length);
          const assetPath = path.posix.normalize(decodeURIComponent(pathname));
          const firstViewRelay = pathname.startsWith(firstViewPrefix);
          const firstViewFile = assetPath.startsWith(firstViewAssetPrefix);
          const firstView = firstViewRelay || firstViewFile;
          const model = firstView || pathname.startsWith(modelPrefix);
          const staticAsset = /^\/(?:previews|spatial-museum|vendor|images)\//.test(assetPath)
            || ['/model-render-utils.js', '/favicon.svg'].includes(assetPath);
          if (!model && !staticAsset) return next();
          if (!['GET', 'HEAD'].includes(req.method || 'GET')) { res.statusCode = 405; res.end(); return; }
          res.once('close', () => controller.abort());

          if (!model) {
            const rendered = /^\/previews\/renders\/(.+)\/thumb\.webp$/.exec(assetPath);
            const wantsTransparent = rendered && ['alpha1', previewVersion].includes(requestUrl.searchParams.get('preview'));
            const imageRoots = artworkPreviews && rendered
              ? [artworkPreviews, ...roots] : roots;
            for (const root of imageRoots) {
              const candidate = await existingFile(root, assetPath);
              if (!candidate) continue;
              // The raw files under public/ still have their studio backdrop.
              // Match the build when serving the on-page version from source.
              let prepared;
              if (wantsTransparent && root !== artworkPreviews) {
                prepared = await prepareArtworkPreview(candidate.file, rendered[1], viewerStillsDirectory);
              } else if (/^\/spatial-museum\/assets\/index-[\w-]+\.js$/.test(assetPath)) {
                prepared = await galleryPreview(candidate.file, previews, base);
              }
              res.setHeader('Content-Type', contentTypes[path.extname(candidate.file)] || 'application/octet-stream');
              res.setHeader('Content-Length', prepared?.body?.length ?? candidate.info.size);
              res.setHeader('Cache-Control', 'private, max-age=300');
              if (req.method === 'HEAD') res.end();
              else if (prepared?.body) res.end(prepared.body);
              else await pipeline(createReadStream(candidate.file), res);
              return;
            }
            return next();
          }

          const slug = firstViewFile ? '' : decodeURIComponent(pathname.slice((firstViewRelay ? firstViewPrefix : modelPrefix).length));
          const record = firstViewFile ? localFirstViews.get(assetPath)
            : firstViewRelay ? firstViews.get(slug)
            : Object.hasOwn(previews, slug) ? previews[slug] : null;
          if (!record) { res.statusCode = 404; res.end('Unknown preview model'); return; }
          const url = new URL(record.url, 'https://atrium.earth');
          if (!firstView && (!allowedOrigins.has(url.origin) || url.username || url.password || url.search || url.hash
            || !url.pathname.startsWith(`/models/previews/${slug}/`) || !url.pathname.endsWith('.glb')
            || !Number.isSafeInteger(record.bytes) || record.bytes < 12)) throw new Error('Invalid preview binding');
          const hashPrefix = firstView ? record.sha256 : /\/preview-([a-f0-9]{12,64})\.glb$/.exec(url.pathname)?.[1];
          // A cloud URL without a content hash cannot prove that an old local
          // mirror is the current revision. Request that version from its host.
          if (hashPrefix || record.url.startsWith('/')) {
            const modelPaths = firstView ? [url.pathname] : [...new Set([url.pathname, `/models/previews/${slug}/preview.glb`])];
            for (const root of firstView ? firstViewRoots : roots) for (const modelPath of modelPaths) {
              const candidate = await existingFile(root, modelPath);
              if (!await validLocalModel(candidate, record, hashPrefix)) continue;
              res.setHeader('Content-Type', 'model/gltf-binary');
              res.setHeader('Content-Length', record.bytes);
              res.setHeader('Cache-Control', 'private, max-age=300');
              if (req.method === 'HEAD') res.end();
              else await pipeline(createReadStream(candidate.file), res);
              return;
            }
          }
          if (firstView && record.url.startsWith('/')) throw new Error('The local first view does not match its reviewed file');

          // Deliberately omit Range: an ordinary full GLB response is supported
          // by the viewer and avoids forwarding partial compressed representations.
          const upstream = await fetch(url, {
            method: req.method, redirect: 'error', signal: controller.signal,
            headers: {
              Origin: 'https://atrium.earth',
              'User-Agent': 'AtriumLocalPreview/1.0',
              ...(firstView ? { 'Accept-Encoding': 'identity' } : {}),
            },
          });
          if (!upstream.ok) { res.statusCode = upstream.status; res.end('Preview model unavailable'); return; }
          const length = Number(upstream.headers.get('content-length'));
          const encoded = upstream.headers.has('content-encoding');
          if (firstView) {
            if (!encoded && length !== record.bytes) throw new Error('First view has a different recorded size');
            let body;
            if (req.method !== 'HEAD') {
              // First views are capped at 3 MB. Verify the complete response before sending it to the viewer.
              let bytes = 0;
              const chunks = [];
              for await (const chunk of upstream.body) {
                bytes += chunk.length;
                if (bytes > record.bytes) throw new Error('First view exceeds its recorded size');
                chunks.push(chunk);
              }
              body = Buffer.concat(chunks, bytes);
              if (bytes !== record.bytes || !validHeader(body, bytes) || createHash('sha256').update(body).digest('hex') !== record.sha256) {
                throw new Error('First view bytes do not match the configured model');
              }
            }
            res.setHeader('Content-Type', 'model/gltf-binary');
            res.setHeader('Content-Length', record.bytes);
            res.setHeader('Cache-Control', 'private, max-age=300');
            res.end(body);
            return;
          }
          if (!encoded && length > record.bytes) throw new Error('Preview exceeds its recorded size');
          res.setHeader('Content-Type', 'model/gltf-binary');
          // Node fetch decodes gzip/br but retains their compressed length header.
          if (!encoded && length === record.bytes) res.setHeader('Content-Length', length);
          res.setHeader('Cache-Control', 'private, max-age=300');
          if (req.method === 'HEAD' || !upstream.body) { res.end(); return; }
          let bytes = 0;
          let header = Buffer.alloc(0);
          const hash = createHash('sha256');
          const verify = new Transform({
            transform(chunk, encoding, done) {
              bytes += chunk.length;
              if (bytes > record.bytes) { done(new Error('Preview exceeds its recorded size')); return; }
              if (header.length < 12) header = Buffer.concat([header, chunk.subarray(0, 12 - header.length)]);
              hash.update(chunk);
              done(null, chunk);
            },
            flush(done) {
              const valid = bytes === record.bytes && validHeader(header, record.bytes)
                && (!hashPrefix || hash.digest('hex').startsWith(hashPrefix));
              done(valid ? null : new Error('Preview bytes do not match the configured model'));
            },
          });
          await pipeline(Readable.fromWeb(upstream.body), verify, res);
        } catch (error) {
          if (controller.signal.aborted || res.writableEnded || res.destroyed) return;
          if (!res.headersSent) { res.statusCode = 502; res.setHeader('Content-Type', 'text/plain'); res.removeHeader('Content-Length'); }
          res.end('This preview asset is unavailable.');
        }
      });
    },
  };
}
