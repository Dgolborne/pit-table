# Recognition index: build, evaluate, deploy, roll back

## What the index is

The recognition index lives under `public/index`. This directory is gitignored and exists only on the deploy machine. Each entry in the index corresponds to one printing (17,702 total) and holds two 768-number vectors: one for the card art crop and one for the full card image. It also stores a perceptual hash (two uint32 words) and a pitch byte (int8). The cache file per printing is 6153 bytes: two Float32 sections of 768 numbers, two uint32 hash words, and one int8 pitch byte. Vectors are stored as int8 with a per-row scale.

The embedding model is Xenova/dinov2-small, quantised to q8, run in the browser. The browser matches a camera crop against the index by computing cosine similarity between the crop's embedding and each stored vector.

Camera crops in real games are small and soft (often 70-130 px wide cards). An index built only from clean card scans scored worse on real reports than one built from degraded (low-resolution) views. A blend of 30 % clean and 70 % low-res vectors per printing scored best on real reports while keeping the synthetic scores. This is why the production index is a blend rather than a pure clean or pure low-res build.

## Where things run

| Machine | Role | Paths |
|---------|------|-------|
| Gaming PC (Windows, 16 cores) | Build and evaluation workbench | Repo: `C:\Users\dgolb\pit-table`. Gitignored working data: `cache/img` (card images, 17,702), `cache/emb` (clean embeddings), `cache/emb-lr4` (low-res embeddings, 4 views), `cache/emb-lr4w30` (blend), `cache/index-lr4w30` (assembled index). Test data: `test-cases/feedback` (54 reports from games, 40 labelled). |
| PD2 (Linux) | Test and deploy machine | Repo: `/mnt/storage/projects/pit-table`. Live index in `public/index`. Previous index kept in `cache/index-clean-2026-11-18`. |

On the gaming PC every script must be started as `node --import sharp scripts/<name>.mjs ...` because the model library bundles an older sharp build; whichever loads first wins and the other fails with ERR_DLOPEN_FAILED.

## Build

All commands run on the gaming PC from the repo root.

1. Generate clean embeddings from card scans:

```sh
node --import sharp scripts/build-index.mjs --emb-cache cache/emb --out cache/index-clean
```

This embeds each printing's art and full-card images at native resolution. `--emb-cache` sets the directory where embedding `.bin` files are read or written. `--out` sets the output index directory.

2. Generate low-res embeddings with degraded views:

```sh
node --import sharp scripts/build-index.mjs --aug 4 --aug-mode lowres --aug-weight 0 --emb-cache cache/emb-lr4 --out cache/index-lr4
```

This produces 4 degraded (low-resolution) views per printing. `--aug` sets the number of augmented views to generate. `--aug-mode` selects the augmentation type; `lowres` downscales and re-encodes. `--aug-weight` controls how much the clean view contributes in the blend during embedding; setting it to 0 means only degraded views are stored. Full run took 78 minutes.

3. Blend clean and low-res embeddings:

```sh
node --import sharp scripts/blend-emb.mjs --a cache/emb --b cache/emb-lr4 --out cache/emb-lr4w30 --wa 0.3
```

This merges two embedding caches file-by-file. `--a` is the first (clean) cache directory. `--b` is the second (low-res) cache directory. `--out` is where blended files are written. `--wa` is the weight of `--a`; here 0.3 means 30 % clean and 70 % low-res. The hash and pitch fields are taken from `--b`.

4. Assemble the final index without re-embedding:

```sh
node --import sharp scripts/build-index.mjs --assemble-only --emb-cache cache/emb-lr4w30 --out cache/index-lr4w30
```

This reads pre-computed embeddings and writes the quantised index files. `--assemble-only` skips the embedding step entirely and goes straight to quantisation and output.

Additional flags available on `build-index.mjs`: `--limit` (process only N entries), `--seed` (random seed, default 1), `--concurrency` (parallel workers, default 3), `--only-list` (restrict to a specific list file).

## Evaluate before shipping

Run these commands on the gaming PC:

```sh
node --import sharp scripts/eval-feedback.mjs --index cache/index-lr4w30
```

This replays the labelled game reports against the index. `--index` points to the assembled index directory to test. Takes about 40 s on the gaming PC, about 6 minutes on PD2.

```sh
node --import sharp scripts/eval-feedback.mjs --index cache/index-lr4w30 --loo
```

Adds learned examples leave-one-out evaluation. `--loo` enables this mode.

```sh
node --import sharp scripts/eval-synthetic.mjs
```

Runs the synthetic normal and hard test sets.

### Measured results

| Index variant | Correct / 40 (no learning) | Correct / 40 (with learning) | Last game's 27 reports | Synthetic normal | Synthetic hard |
|---------------|---------------------------|------------------------------|------------------------|-----------------|----------------|
| Clean index | 14 | 19 | 16 | 0.987 | 0.793 |
| Low-res only | 17 | 19 | 16 | 0.993 | 0.933 |
| 30 % clean + 70 % low-res (production since 2026-12-08) | 18 | 21 | 18 | 0.993 | 0.927 |

Ship rule: ship only if the feedback replay and both synthetic scores are not worse than the current index.

## Deploy

Steps on PD2:

1. Back up the current live index by copying `public/index` to `cache/index-<name>-<date>`.
2. Copy the assembled index folder into `public/index`.
3. Run browser tests that touch recognition:

```sh
scripts/dev/test-all.sh --only recog
scripts/dev/test-all.sh --only learn
scripts/dev/test-all.sh --only feedback
```

4. Deploy to production:

```sh
deploy/deploy.sh --prod
```

Before deploying, `deploy.sh` checks that the git working tree is clean (no uncommitted changes in `api`, `lib`, `public`, `vercel.json`, `middleware.js`). It verifies that `public/index/meta.json`, `public/vendor/opencv.js`, and the quantised model file exist. It stages a lean copy (no ML/devDeps) via rsync into `/mnt/storage/projects/pit-table-deploy`, writes a minimal `package.json` with only the `@upstash/redis` dependency, then runs `vercel deploy --yes`.

## Roll back

On PD2:

1. Copy `cache/index-clean-2026-11-18` back into `public/index`.
2. Run `deploy/deploy.sh --prod`.

## Learned examples and the index version

Players' confirmations and corrections are stored per index version under the key `pit:learn:v:<version>`. The version string is built from the index meta (model, dim, n). An index with the same model, dimension, and number of rows keeps its learned examples. A different count starts a new empty set. At most 4 versions are kept. A learned example is used when its similarity to the crop is at least 0.80.

## Known limits

- The outline detection of small cards is the main cause of misses.
- Well-framed but blurred crops still miss.
- One fake-camera test card (Phantasmify) is now reported as "Not sure" instead of matched.
- A hero-legality boost was not built because reports carry no hero, so it could not be measured.
- Next step is fine-tuning the embedding for small, soft crops.

> Commands are the ones recorded for the 2026-12-08 build. Steps 1 and 4 were written down from memory of that run: check the flags against the option parser at the top of `scripts/build-index.mjs` before a rebuild.

## Rectangle fit: measured behaviour (2026-12-08)

Measured with `node scripts/dev/fit-probe.mjs` on synthetic scenes (card 90 x 126 px, 3 px dark border):

- Clicks inside the card (5 % to 95 % of its width) land within 4 px. Clicks outside the card return a wrong box.
- The size estimate may be off by a factor of 0.8 to 1.1; at 1.2 the box drifts 9 px, beyond that it fails.
- Contrast is not the limit: a card 8 grey levels brighter than the table is still found exactly.
- With a bordered card the fit often locks onto the inner edge of the border (box about 10 % too small).
- A neighbour covering 30 to 40 px of the card moves the box 29 to 35 px (todo test in `tests/detect-fit-hard.test.mjs`).

Tried and rejected: letting the matcher also try a 5 % enlarged crop for fitted boxes (`FIT_INSETS = [0, 0.045, -0.05]`, set with `scripts/dev/set-fit-insets.py`). Replay of the 40 labelled reports with `--cardw`: 18 correct without learning and 21 with learning, identical to the baseline, so it was not shipped.
