# Ingest: how new works enter Atrium

The repo's `src/data/catalog.json` is the **master catalog**. Do not run the legacy
import (`import:catalog:legacy`) — it regenerates the catalog from the retired
`assets/catalog.json` flow and will clobber everything ingested since. It now
refuses to run if it detects ingested entries.

## The flow

1. **Codex harvests** per `CODEX-BRIEF.md` in `never-nude/atrium-vault`:
   raw files → vault GitHub Releases, one manifest per piece → `manifests/<collection>/<slug>.json`.
2. **Ingest** (this repo, with the vault cloned as a sibling):

   ```bash
   npm run ingest -- --dry-run          # validate + preview what would land
   GITHUB_TOKEN=$(gh auth token) npm run ingest
   ```

   This appends catalog entries, downloads release assets into the local source
   archive (`SOURCE_ATRIUM_DIR`, default `../atrium`), verifies sha256, recomputes
   index/total. Tier-3 (NC) manifests are reported and skipped. Duplicates are skipped.

3. **Generate assets** for the new pieces:

   ```bash
   SOURCE_ATRIUM_DIR=../atrium npm run models:preview   # GLB previews (trimesh venv)
   npm run images:posters                                # SVG posters
   npm run images:renders                                # WebP thumbs (Chrome; CHROME_BIN to override)
   npm run verify:assets                                 # catches anything missing
   ```

4. **Renders are mandatory before push** — new works must ship with real thumbnails, never poster fallbacks (owner's rule, 2026-06-10). In the Claude sandbox: install Playwright's ARM64 chromium (npx playwright install chromium), then run with CHROME_BIN=<headless_shell path> CHROME_EXTRA_ARGS="--no-sandbox --enable-unsafe-swiftshader --use-angle=swiftshader" ONLY=<slugs>. Then append the new slugs to src/data/renders.json (nothing writes it automatically).

5. **Build, eyeball, push.** `npm run build`, check a few new work pages, push to main —
   the Pages workflow deploys.

## Automated open-scan pipeline

The weekly scheduled path in `.github/workflows/ingest.yml` discovers CC0/Public
Domain/CC BY sculpture scans from whitelisted sources, stages downloads under
`.atrium-ingest/`, generates Atrium previews and WebP thumbnails, and opens a draft
PR. It never merges or publishes by itself.

Local dry run:

```bash
npm run ingest:discover -- --limit=3
npm run ingest:fetch -- --limit=3
SOURCE_ATRIUM_DIR=.atrium-ingest/source-archive npm run ingest:assemble
npx playwright install chromium
SLUGS="$(paste -sd, .atrium-ingest/new-slugs.txt)"
CHROME_BIN="$(node -e 'console.log(require("playwright").chromium.executablePath())')" \
  CHROME_EXTRA_ARGS="--no-sandbox --enable-unsafe-swiftshader --use-angle=swiftshader" \
  ONLY="$SLUGS" npm run images:renders
npm run images:mark-renders -- --input=.atrium-ingest/new-slugs.txt
npm run verify:assets
```

Sketchfab downloads require `SKETCHFAB_TOKEN`; without it, Sketchfab candidates are
reported but skipped at fetch time. The generated PR body lives at
`.atrium-ingest/last-report.md` and lists provenance, license, integrity, and
orientation decisions for every accepted or rejected candidate.

## Cloudflare R2 previews

Preview GLBs are served from the Atrium R2 bucket at `https://models.atrium.earth`
under immutable, content-hashed names (`models/previews/<slug>/preview-<sha256:12>.glb`).
`npm run models:upload-r2` uploads local previews through R2's S3-compatible API,
downloads each public copy back and checks its SHA-256, and only then points
`src/data/previews.json` at the public URL. Reruns skip previews that already point
at their current hash. Failed uploads leave the local URL in place and exit non-zero.

```bash
R2_ACCOUNT_ID=… R2_ACCESS_KEY_ID=… R2_SECRET_ACCESS_KEY=… R2_BUCKET=… \
  npm run models:upload-r2 -- --input=.atrium-ingest/new-slugs.txt
npm run models:upload-r2 -- --slugs=africa/example --dry-run   # show keys, no upload
```

`npm run models:mirror-r2 -- --slugs=…` downloads R2 previews back to
`public/models/previews/<slug>/preview.glb` (checking the hashed filename), so
thumbnails can be re-rendered on a checkout that only has the R2 URLs.

Upload previews before writing dimension or spatial-eligibility entries, because those
bind to the preview URL. `npm run build` already excludes local mirrors of R2 models
from the Pages artifact, so R2 keeps large batches out of the Pages size limit.

Preserve each unmodified provider download in an approved permanent private archive,
with its source URL, license and SHA-256 manifest. The acquisition workflow's
sources-only Actions artifact lasts 90 days and is a temporary backup. R2 serves
optimized public previews, which do not replace the incoming source files. Read back
archive membership, byte sizes and sharing state after transfer; metadata checks
alone do not verify cloud content hashes or authorize deleting existing local
originals. Record the checks actually performed and keep private archive identifiers
and personal metadata in ignored local ledgers. The October 15 contemporary batch's
24 provider GLBs have permanent private copies; this does not imply migration or
cleanup of older local source collections.

### Backup before local removal

Use the [source archive workflow](docs/storage-archive-workflow.md) for every batch.
Inventory the exact source files, external textures and license/provenance records;
reuse a matching existing private Drive object before uploading another copy. Keep
full provider sources distinct from optimized serving previews. Archive a portable
restore map as well as the bytes themselves.

`npm run storage:verify` streams complete Drive readbacks through SHA-256 and writes
private signed receipts. `npm run storage -- plan` is read-only; cleanup defaults
to a dry run. Actual removal requires a manifest-bound whitelist, verified source
dependencies and restore map, fresh full-content live-delivery checks and a final
unchanged-file check. Interrupted transfers or missing originals block removal.
Tracked files and models still required by a Pages build remain protected.

Post-deploy cleanup is part of completing each acquisition batch. After these
checks pass, remove eligible batch-local source downloads, private render
intermediates and transfer staging copies through the same exact-file workflow.
Archive required review evidence first. Keep tracked/build assets and unresolved
holds; report the exact removed file count and logical bytes, with any retained
blockers.
Archive and clear large completed verification-report caches in one bounded final
pass; retain compact recovery maps, keys and removal journals. Distinguish logical
file bytes removed from observed filesystem space changes and shared hardlinks.

Keep credentials, signed download URLs, Drive identities and absolute local paths
only in ignored private state, never in public manifests or Git. Temporary Actions
artifacts, filename matches, reported sizes and hash prefixes are not sufficient
backup verification. Do not delete source folders wholesale.

Both `ingest.yml` (weekly) and `acquire-leads.yml` (saved candidate files, such as
`docs/ingest/african-art-20261002-leads.json`) upload automatically when these
repository secrets exist: `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`
and `R2_BUCKET`. Create the key pair in Cloudflare under R2 → Manage API tokens with
Object Read & Write on the models bucket only. `acquire-leads.yml` also needs
`SKETCHFAB_TOKEN`, and it pushes its result to a `claude/atrium-africa-review-<run>`
branch for curation; it never publishes to `main`. `npm run test:r2-upload` checks the
signer against AWS reference signatures and runs a mock end-to-end upload.

## Acquisition priorities (owner direction, September 2026)

Future batches should broaden the collection across regions, cultures, periods,
artists, and materials, with substantial contemporary representation. Prefer
artists associated with Dia Beacon when suitable openly licensed models are
available; their works may come from other collections. This is a preference,
not a reason to relax source, license, duplicate, or visual-quality checks.

The owner clarified on October 19 that fine art and anthropological objects lead
acquisitions. Furniture and everyday objects qualify when their artistic or
cultural significance is exceptional, with an Eames chair as the stated benchmark;
ordinary household utility alone is insufficient. State the specific significance
when selecting a design object.

The owner's October 21 direction for the following acquisition round is artist-led: build meaningful groups around notable makers from antiquity to the present, with Canova, Bernini and John Chamberlain as explicit examples. The current sixty-work crowd-pleaser batch prioritizes recognizable works and visual appeal; this future direction does not schedule another acquisition or relax model, identity, licensing or quality checks.

The owner clarified on October 22 that crowd-pleaser acquisitions should move promptly past problematic scans. Skip incomplete or damaged captures rather than spending a batch repairing or investigating them. An authentic historical fragment can still qualify when its identity, surviving form and capture limits are clear; do not reconstruct missing surfaces to meet a count.

The owner's artist-led direction, reaffirmed October 22, is to focus each round on two or three important makers beyond Rodin and Michelangelo. Keep searches bounded, choose ready strong works, and publish a small accepted set without padding a quota or extending the round into repair waves.

Sketchfab public search `archives.glb.size` can describe a different delivery representation from the authenticated download endpoint. Freeze selected source bytes from authenticated download metadata or a completely verified original download, and preserve full SHA-256 pins once measured; public listing sizes alone are not exact source-package proof.

Assign every addition through the existing wing rules using the work's origin,
not the location of the holding museum. Review the curated exhibitions and add
works only where the theme fits, with a caption explaining that connection.
Distinguish scans, reconstructions, details, and virtual impressions in the record.
Do not use a scan's publication or collection date as the artwork's creation date.

The digitized object governs the record's identity and appearance. Name the exact
original, cast, replica, reconstruction, or fragment that was scanned; do not label
a cast or copy as the original. Preserve authored textures, material colors, and PBR
maps when the source provides them. For an untextured mesh, use only a restrained,
documented material treatment—never invent patina, veining, paint, or wear. Before
replacing a model, verify that the new file depicts the same object or update its
title, holding collection, dimensions, credit, and explanatory note accordingly.
Recalibrate physical dimensions and AR eligibility against the final derivative.

Keep `scan_source` as visitor-facing capture and limitation prose. Its display sanitizer filters clauses containing internal archive or preservation terminology, so keep backup bookkeeping in ingest reports. Verify that the complete capture description appears in the compiled work HTML before publication. Keep attribution readable and use the dedicated `license_url` link rather than repeating a long bare license URL in the credit. Check new object records at a 390 px viewport for overflow.

The owner clarified on October 23 that “find more works” means find, fetch and deploy through the existing verification and private-backup workflow. For artist batches, finish and verify the live release before proceeding to the next artist. This does not relax source identity, licensing, capture quality or release checks.

On October 26 the owner relaxed the earlier three-work minimum: include strong one- or two-work artist groups when those are the good models available. Do not prolong discovery or add weak captures to reach three. Continue the same source, review, private-backup and live-verification checks.

For new source candidates, inspect a quick native front/above/reverse preflight before spending a full serving-review cycle on them. Tall museum photogrammetry can have excellent fronts but missing crowns or rear head surfaces. Reject major capture loss promptly; do not repair or relabel a missing part as an authentic fragment. A relief or mounted installation may have an unrecorded support back, but its sculpted face and visible extent must be sound and its limited capture scope explicit. Accepted sources still require the full eight-direction source/serving comparison and final thumbnail/live checks.

## Newest Additions batches

Both `npm run ingest` and `npm run ingest:assemble` automatically give every
newly accepted work the same `ingest_batch` ID and full UTC `ingested_at` timestamp
for that run. The existing `ingested` field remains the corresponding UTC date.
Generated IDs include the timestamp and a unique suffix, so separate imports on
the same day remain separate additions. Duplicate or rejected works are not
restamped; dry runs and runs with no accepted additions do not change the catalog.

To name a batch or deliberately continue it across several imports, pass the
same ID to each command:

```bash
npm run ingest -- --batch=geometric-sculpture-2026-09-19
npm run ingest:assemble -- --batch=geometric-sculpture-2026-09-19
```

`ATRIUM_INGEST_BATCH` is the environment equivalent; `--batch` takes precedence.
IDs must contain 1–120 lowercase letters or digits, with single hyphens between
words. They must not begin or end with a hyphen. Reuse an ID only when adding to
that same batch; a new import should normally receive a new ID. Each continuation
keeps the original works' timestamps and stamps only the newly accepted works.

For a large logical batch, keep each catalog-writing acquisition chunk to roughly
45–60 works and give every chunk the same `batch` input. Do not queue all chunks
from the same base commit: after each `acquire-leads.yml` run succeeds, dispatch
the next run with `base_ref` set to the preceding run's review branch. The final
review branch then contains the complete logical batch and can be published once.
The workflow's repository-wide concurrency lock serializes writes, while
`base_ref` carries the prior chunk's catalog and manifests forward.

Large runs should leave `inline_orientation` disabled. After the final chunk,
put the complete set of works needing visual review in a file under
`docs/ingest/` and dispatch `orientation-sheets.yml` with the logical batch ID,
that `slugs_file`, and the final cumulative review branch as the workflow ref.
The sharded orientation and thumbnail workflows reject duplicate slugs and
publish output only when every requested artifact was produced.

The Newest Additions page displays the most recently imported public works across
batches, ordered by each work's `ingested_at` timestamp, with `ingested` as the
date fallback. Rule (owner, revised 2026-10-30): the page shows exactly every public
work in the latest logical import, without a minimum or maximum count and without
filling a smaller import with older works. The homepage previews up to the first
four of those same pieces.
Neither page displays import titles, themes, or summaries. Older works leave this
rolling selection as new works arrive but remain in the catalog. Continuing a
batch keeps the original timestamps but returns the entire continued batch to the
rolling selection so that the latest acquisition is never split across pages.
Former batch URLs redirect to `/newest/`.

One release exception (2026-12-13). Use `figure-turns-20261213` as the logical
batch for the 24 cleared works, including those from the reserve request.
When it follows `museum-4000-20261213`, Newest presents both sets together
in a single stable shuffle (24 + 150). The homepage previews the same order.
Keep the original batch IDs and timestamps in the catalog. Verify the combined
order against `buildNewestWorks` at release. The next import replaces the set.

Optional metadata in `src/data/additions.json` and historical batch identities
remain internal records, not public acquisition pages. Historical records without
an ID use day-based fallback groups. Existing `docs/ingest/` reports retain their
provenance role and are not required for future additions to appear.

Manual imports must use the same fields: assign one stable `ingest_batch` ID to
the accepted batch, one ISO UTC `ingested_at` value to its new records, and the
matching `YYYY-MM-DD` value in `ingested`. Include these fields in the catalog
commit alongside the new records. Do not change existing import identities when
repairing metadata, rerendering thumbnails, or replacing a model derivative.

## Field semantics

- `tier` = curatorial prominence (1 featured … 3 default). Ingest always sets 3; promote by hand.
- `license_tier` = licensing class from the manifest (1 CC0/PD, 2 BY/BY-SA). Automated imports skip noncommercial sources. The individually reviewed British Museum *Ain Sakhri Lovers* display uses tier 3 and retains its CC BY-NC-SA 4.0 license.
- `model.sourcePath` is relative to `SOURCE_ATRIUM_DIR`. Raw sources never ship in this repo.

## Env

| Var | Default | Use |
|---|---|---|
| `ATRIUM_VAULT_DIR` | `../atrium-vault` | manifest source |
| `SOURCE_ATRIUM_DIR` | `../atrium` | raw model archive (also read by models:preview) |
| `ATRIUM_VAULT_REPO` | `never-nude/atrium-vault` | release asset downloads |
| `GITHUB_TOKEN` | — | required for private vault downloads |
| `ATRIUM_INGEST_BATCH` | generated unique ID | intentionally name or continue an import batch; overridden by `--batch` |
| `CHROME_BIN` | macOS Chrome path | renderer for images:renders |
| `R2_ACCOUNT_ID` / `R2_BUCKET` | — | Cloudflare account and models bucket for `models:upload-r2` |
| `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` | — | R2 API token (Object Read & Write, models bucket only) |
| `R2_PUBLIC_BASE` | `https://models.atrium.earth` | public origin used for preview URLs and verification |

## Standing featured collection

The homepage opening viewer rotates through the 500 entries in
`src/data/homepage-heroes.json` in file order. Each work appears for two
New York calendar days starting December 15, 2026. A cycle lasts 1,000 days. To change one
future slot, replace its entry in place and record a visual reason. Review
silhouette, surface, motion, attribution and breadth across the public catalog.
Each entry needs a distinct delivered model, a rendered thumbnail and an
interactive preview of at most 10,000,000 bytes. The existing 3,000,000-byte
auto-start limit and full work-page models remain unchanged.

The homepage comparison changes on Sundays in New York, independently of
the three-day UTC exhibition rotation. Each daily production build publishes
the current selection and its archive at `/side-by-side/`. Keep previous
entries and their permanent slugs in `src/data/side-by-side.json`. Append
new entries to the end of the queue. The scheduler reserves every hero for
the coming week and defers clashing pairs. Review future changes against
published pairings so no past comparison moves. Use `ATRIUM_PROGRAMME_DATE`
with a calendar date to test both clocks.

The 365 works in `src/data/featured-works.json` still govern wing highlights,
exhibitions, homepage pairings and other editorial placements. The opening
viewer may draw from outside this list. Honor promotion exclusions, explicit
homepage refusals and catalog holds in both reviews. Imports enter neither
list automatically. Keep the full catalog, exhibition contents and Newest
independent. Run `npm run test:featured` and `npm run test:programme` after
changing either review or an editorial selector.


### Reviewed native-model upload exception

The release-preview staging tool keeps its default100 MB per-model limit. An explicitly reviewed manifest may set `max_model_bytes` up to250,000,000 and an explicit `max_total_bytes` up to2,000,000,000. Every model above100 MB must declare `nativeAndPairedReviewApproved: true` and `unfeatured: true`; the normal native, eight-direction, final-preview, archive and delivery gates still apply. Use an exact aggregate budget for the selected batch. Validate the complete request before any downloads. This exception preserves reviewed source detail; it does not grant homepage or physical-scale approval. Existing manifests retain their default limits.
