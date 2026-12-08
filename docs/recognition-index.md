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
