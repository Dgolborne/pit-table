// Copy browser runtime assets into public/ (self-hosted so the browser uses the exact model bits the index was built with).
import { cp, mkdir, access } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const nm = (...p) => path.join(ROOT, 'node_modules', ...p);
const pub = (...p) => path.join(ROOT, 'public', ...p);
const HF_CACHE = nm('@huggingface/transformers/.cache/Xenova/dinov2-small');
const HF_URL = 'https://huggingface.co/Xenova/dinov2-small/resolve/main';

const copies = [
  [nm('@techstark/opencv-js/dist/opencv.js'), pub('vendor/opencv.js')],
  [nm('@huggingface/transformers/dist/transformers.min.js'), pub('vendor/transformers/transformers.min.js')],
  [nm('@huggingface/transformers/dist/ort-wasm-simd-threaded.jsep.mjs'), pub('vendor/transformers/ort-wasm-simd-threaded.jsep.mjs')],
  [nm('@huggingface/transformers/dist/ort-wasm-simd-threaded.jsep.wasm'), pub('vendor/transformers/ort-wasm-simd-threaded.jsep.wasm')],
];
for (const [src, dst] of copies) {
  await mkdir(path.dirname(dst), { recursive: true });
  await cp(src, dst);
  console.log('copied', path.relative(ROOT, dst));
}

// Model files: from the Node cache (same q8 ONNX used by scripts/build-index.mjs), else download.
for (const f of ['config.json', 'preprocessor_config.json', 'onnx/model_quantized.onnx']) {
  const dst = pub('models/Xenova/dinov2-small', f);
  await mkdir(path.dirname(dst), { recursive: true });
  const src = path.join(HF_CACHE, f);
  try {
    await access(src);
    await cp(src, dst);
  } catch {
    const res = await fetch(`${HF_URL}/${f}`);
    if (!res.ok) throw new Error(`download ${f}: HTTP ${res.status}`);
    const { writeFile } = await import('node:fs/promises');
    await writeFile(dst, Buffer.from(await res.arrayBuffer()));
  }
  console.log('model', f);
}
