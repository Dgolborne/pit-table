import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..', '..');

function mulberry32(a) {
  return function () {
    let t = (a += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function parseArgs() {
  const args = process.argv.slice(2);
  let seed = 9;
  let secs = 20;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--seed') {
      seed = parseInt(args[i + 1], 10);
      i++;
    } else if (args[i] === '--secs') {
      secs = parseInt(args[i + 1], 10);
      i++;
    }
  }
  return { seed, secs };
}

const { seed, secs } = parseArgs();
const rng = mulberry32(seed);

// Paths
const playmatPath = path.join(repoRoot, 'test-results', 'playmat.jpg');
const metaPath = path.join(repoRoot, 'public', 'index', 'meta.json');
const cardsPath = path.join(repoRoot, 'public', 'data', 'cards.json');
const imgDir = path.join(repoRoot, 'cache', 'img');
const outDir = path.join(repoRoot, 'test-results', 'matseq');

mkdirSync(outDir, { recursive: true });

// Load data
const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
const cards = JSON.parse(readFileSync(cardsPath, 'utf8'));

function hasImg(image) {
  return existsSync(path.join(imgDir, `${image}.webp`));
}

// Filter entries with existing images
const allEntries = meta.entries.filter(([image]) => hasImg(image));

// A and B: pitch in {1,2,3}, not hero
const abPool = allEntries.filter(([image, cardIndex]) => {
  const card = cards[cardIndex];
  if (!card) return false;
  return (card.pitch === 1 || card.pitch === 2 || card.pitch === 3) && card.hero !== true;
});

// C and D: not hero, cost is a number 0..3
const cdPool = allEntries.filter(([image, cardIndex]) => {
  const card = cards[cardIndex];
  if (!card) return false;
  return card.hero !== true && typeof card.cost === 'number' && card.cost >= 0 && card.cost <= 3;
});

if (abPool.length < 2 || cdPool.length < 2) {
  console.error('Not enough valid entries');
  process.exit(1);
}

// Pick A and B with different pitch
function pickAB() {
  const shuffled = [...abPool].sort(() => rng() - 0.5);
  for (let i = 0; i < shuffled.length; i++) {
    for (let j = 0; j < shuffled.length; j++) {
      if (i === j) continue;
      const cardA = cards[shuffled[i][1]];
      const cardB = cards[shuffled[j][1]];
      if (cardA.pitch !== cardB.pitch) {
        return [shuffled[i], shuffled[j]];
      }
    }
  }
  return null;
}

const abPair = pickAB();
if (!abPair) {
  console.error('Could not find A and B with different pitch');
  process.exit(1);
}

const [entryA, entryB] = abPair;
const cardA = cards[entryA[1]];
const cardB = cards[entryB[1]];

// Pick C and D: different cost, all names distinct from each other and A/B
function pickCD() {
  const usedNames = new Set([cardA.name, cardB.name]);
  const shuffled = [...cdPool].sort(() => rng() - 0.5);
  for (let i = 0; i < shuffled.length; i++) {
    for (let j = 0; j < shuffled.length; j++) {
      if (i === j) continue;
      const cardC = cards[shuffled[i][1]];
      const cardD = cards[shuffled[j][1]];
      if (cardC.cost === cardD.cost) continue;
      if (usedNames.has(cardC.name) || usedNames.has(cardD.name)) continue;
      if (cardC.name === cardD.name) continue;
      return [shuffled[i], shuffled[j]];
    }
  }
  return null;
}

const cdPair = pickCD();
if (!cdPair) {
  console.error('Could not find C and D with different cost and distinct names');
  process.exit(1);
}

const [entryC, entryD] = cdPair;
const cardC = cards[entryC[1]];
const cardD = cards[entryD[1]];

// Step 1: Crop mat and place on background
const matLeft = 15;
const matTop = 215;
const matWidth = 970;
const matHeight = 570;

const frameW = 1600;
const frameH = 900;
const bgColor = { r: 0x22, g: 0x25, b: 0x2b };

// Crop and resize mat
const matResized = await sharp(playmatPath)
  .extract({ left: matLeft, top: matTop, width: matWidth, height: matHeight })
  .resize(1375, 808, { fit: 'fill' })
  .png()
  .toBuffer();

// Create background frame
const bgFrame = await sharp({
  create: { width: frameW, height: frameH, channels: 3, background: bgColor }
})
  .png()
  .toBuffer();

// Composite mat onto background at (112, 46)
const matTLx = 112;
const matTLy = 46;
const matBRx = matTLx + 1375;
const matBRY = matTLy + 808;

const frameWithMat = await sharp(bgFrame)
  .composite([{ input: matResized, left: matTLx, top: matTLy }])
  .png()
  .toBuffer();

// Normalized coords
const matTL = [matTLx / frameW, matTLy / frameH];
const matBR = [matBRx / frameW, matBRY / frameH];

// Step 2: PITCH zone in mat-normalized coords
const zoneNx1 = 0.749;
const zoneNy1 = 0.423;
const zoneNx2 = 0.861;
const zoneNy2 = 0.681;

// Convert to pixel rect in frame
const matPxW = matBRx - matTLx; // 1375
const matPxH = matBRY - matTLy; // 808

const zonePxX1 = matTLx + zoneNx1 * matPxW;
const zonePxY1 = matTLy + zoneNy1 * matPxH;
const zonePxX2 = matTLx + zoneNx2 * matPxW;
const zonePxY2 = matTLy + zoneNy2 * matPxH;

const zoneW = zonePxX2 - zonePxX1;
const zoneH = zonePxY2 - zonePxY1;

const cardW = 0.95 * zoneW;
const cardH = cardW * (88 / 63);

// Zone center in frame pixels
const zoneCx = (zonePxX1 + zonePxX2) / 2;
const zoneCy = (zonePxY1 + zonePxY2) / 2;

// Helper: load, resize, rotate card and return buffer + dimensions
async function prepareCard(image, angle) {
  const cardImgPath = path.join(imgDir, `${image}.webp`);
  if (!existsSync(cardImgPath)) {
    console.error(`Card image not found: ${cardImgPath}`);
    process.exit(1);
  }

  const cardResized = await sharp(cardImgPath)
    .resize(Math.round(cardW), Math.round(cardH), { fit: 'fill' })
    .png()
    .toBuffer();

  const cardRotated = await sharp(cardResized)
    .rotate(angle, { background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png()
    .toBuffer();

  const meta2 = await sharp(cardRotated).metadata();
  return { buffer: cardRotated, width: meta2.width, height: meta2.height };
}

// Helper: composite a prepared card centered at (cx, cy) onto a frame
async function placeCard(frame, cardPrep, cx, cy) {
  const compLeft = Math.round(cx - cardPrep.width / 2);
  const compTop = Math.round(cy - cardPrep.height / 2);
  return sharp(frame).composite([{ input: cardPrep.buffer, left: compLeft, top: compTop }]).png().toBuffer();
}

// Prepare cards
const prepA = await prepareCard(entryA[0], 1);
const prepB = await prepareCard(entryB[0], -1);
const prepC = await prepareCard(entryC[0], 2);
const prepD = await prepareCard(entryD[0], -2);

// s0: empty mat
const s0 = frameWithMat;

// s1: A centered in PITCH zone, rotated 1°
const s1 = await placeCard(s0, prepA, zoneCx, zoneCy);

// s2: A as in s1, then B on top shifted down by 6% of card height and right by 2% of card width, rotated -1°
const bShiftX = 0.02 * cardW;
const bShiftY = 0.06 * cardH;
const s2 = await placeCard(s1, prepB, zoneCx + bShiftX, zoneCy + bShiftY);

// COMBAT area center at mat-normalized (0.40, 0.21)
const combatCx = matTLx + 0.40 * matPxW;
const combatCy = matTLy + 0.21 * matPxH;

// s3: s2 + C placed in COMBAT area centered at (0.40, 0.21), rotated 2°
const s3 = await placeCard(s2, prepC, combatCx, combatCy);

// s4: s2 + D at the same spot as C (C removed), rotated -2°
const s4 = await placeCard(s2, prepD, combatCx, combatCy);

// Write PNGs
writeFileSync(path.join(outDir, 's0.png'), s0);
writeFileSync(path.join(outDir, 's1.png'), s1);
writeFileSync(path.join(outDir, 's2.png'), s2);
writeFileSync(path.join(outDir, 's3.png'), s3);
writeFileSync(path.join(outDir, 's4.png'), s4);

// Build concat list file
const scenes = ['s0', 's1', 's2', 's3', 's4'];
let concatLines = '';
for (const s of scenes) {
  concatLines += `file '${s}.png'\nduration ${secs}\n`;
}
// Repeat the last file once at the end as ffmpeg requires
concatLines += `file 's4.png'\n`;

writeFileSync(path.join(outDir, 'list.txt'), concatLines);

// Build video with ffmpeg
execFileSync('ffmpeg', [
  '-y', '-loglevel', 'error',
  '-f', 'concat', '-safe', '0',
  '-i', 'list.txt',
  '-vf', 'fps=1,format=yuv420p',
  '-pix_fmt', 'yuv420p',
  'seq.y4m'
], { cwd: outDir });

// Write manifest.json
const pA = cardA.pitch;
const pB = cardB.pitch;
const cC = cardC.cost;
const cD = cardD.cost;

const manifest = {
  y4m: path.join(outDir, 'seq.y4m'),
  secs,
  matTL,
  matBR,
  A: { name: cardA.name, pitch: pA, cardIndex: entryA[1] },
  B: { name: cardB.name, pitch: pB, cardIndex: entryB[1] },
  C: { name: cardC.name, cost: cC, cardIndex: entryC[1] },
  D: { name: cardD.name, cost: cD, cardIndex: entryD[1] },
  expected: [
    { gen: pA, used: 0 },
    { gen: pA + pB, used: 0 },
    { gen: pA + pB, used: cC },
    { gen: pA + pB, used: cD }
  ]
};

const manifestPath = path.join(outDir, 'manifest.json');
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

console.log(JSON.stringify(manifest, null, 2));
