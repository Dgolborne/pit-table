import * as T from '@huggingface/transformers';
import sharp from 'sharp';
import { loadModel, featurize, canonFromRGBA } from '../public/js/featurize.js';
const t0=Date.now(); const m = await loadModel(T); console.log('load ms', Date.now()-t0);
const sp=process.argv[2]||'cache/img/';
const f={};
for (const id of ['WTR001','ARC159','MST131']) { const {data,info}=await sharp(sp+id+'.webp').ensureAlpha().raw().toBuffer({resolveWithObject:true});
 const t=Date.now(); f[id]=await featurize(canonFromRGBA(data,info.width,info.height), m); console.log(id,'ms',Date.now()-t,'pitch',f[id].pitch, f[id].art.length); }
const dot=(a,b)=>a.reduce((s,v,i)=>s+v*b[i],0);
console.log('art WTR-ARC',dot(f.WTR001.art,f.ARC159.art).toFixed(3),'full', dot(f.WTR001.full,f.ARC159.full).toFixed(3));
