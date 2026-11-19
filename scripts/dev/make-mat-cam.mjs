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
  let seed = 5;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--seed') {
      seed = parseInt(args[i + 1], 10);
      i++;
    }
  }
  return { seed };
}

const { seed } = parseArgs();
const rng = mulberry32(seed);

// Paths
const playmatPath = path.join(repoRoot, 'test-results', 'playmat.jpg');
const metaPath = path.join(repoRoot, 'public', 'index', 'meta.json');
const cardsPath = path.join(repoRoot, 'public', 'data', 'cards.json');
const imgDir = path.join(repoRoot, 'cache', 'img');
const outDir = path.join(repoRoot, 'test-results', 'matcam');

mkdirSync(outDir, { recursive: true });

// Load data
const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
const cards = JSON.parse(readFileSync(cardsPath, 'utf8'));

// Step 2: Pick a random entry with pitch in {1,2,3} and hero !== true
const validEntries = meta.entries.filter(([image, cardIndex]) => {
  const card = cards[cardIndex];
  if (!card) return false;
  return (card.pitch === 1 || card.pitch === 2 || card.pitch === 3) && card.hero !== true;
});

if (validEntries.length === 0) {
  console.error('No valid entries found');
  process.exit(1);
}

const chosenIdx = Math.floor(rng() * validEntries.length);
const [chosenImage, chosenCardIndex] = validEntries[chosenIdx];
const chosenCard = cards[chosenCardIndex];

// Step 1: Crop mat and place on background
const matLeft = 15;
const matTop = 215;
const matWidth = 970;
const matHeight = 570;

const frameW = 1920;
const frameH = 1080;
const bgColor = { r: 0x22, g: 0x25, b: 0x2b };

// Crop and resize mat
const matResized = await sharp(playmatPath)
  .extract({ left: matLeft, top: matTop, width: matWidth, height: matHeight })
  .resize(1650, 970, { fit: 'fill' })
  .png()
  .toBuffer();

// Create background frame
const bgFrame = await sharp({
  create: { width: frameW, height: frameH, channels: 3, background: bgColor }
})
  .png()
  .toBuffer();

// Composite mat onto background at (135, 55)
const matTLx = 135;
const matTLy = 55;
const matBRx = 1785;
const matBRY = 1025;

const frameWithMat = await sharp(bgFrame)
  .composite([{ input: matResized, left: matTLx, top: matTLy }])
  .png()
  .toBuffer();

// Normalized coords
const matTL = [matTLx / frameW, matTLy / frameH];
const matBR = [matBRx / frameW, matBRY / frameH];

// Step 3: PITCH zone in mat-normalized coords
const zoneNx1 = 0.749;
const zoneNy1 = 0.423;
const zoneNx2 = 0.861;
const zoneNy2 = 0.681;

// Convert to pixel rect in frame
const matPxW = matBRx - matTLx; // 1650
const matPxH = matBRY - matTLy; // 970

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

// Card top-left before rotation
const cardLeft = Math.round(zoneCx - cardW / 2);
const cardTop = Math.round(zoneCy - cardH / 2);

// Load card image
const cardImgPath = path.join(imgDir, `${chosenImage}.webp`);
if (!existsSync(cardImgPath)) {
  console.error(`Card image not found: ${cardImgPath}`);
  process.exit(1);
}

// Resize card to target dimensions
const cardResized = await sharp(cardImgPath)
  .resize(Math.round(cardW), Math.round(cardH), { fit: 'fill' })
  .png()
  .toBuffer();

// Rotate by 2 degrees with transparent background
const cardRotated = await sharp(cardResized)
  .rotate(2, { background: { r: 0, g: 0, b: 0, alpha: 0 } })
  .png()
  .toBuffer();

// Get dimensions of rotated image to center it properly
const cardRotMeta = await sharp(cardRotated).metadata();
const rotW = cardRotMeta.width;
const rotH = cardRotMeta.height;

// Center the rotated card on zone center
const compLeft = Math.round(zoneCx - rotW / 2);
const compTop = Math.round(zoneCy - rotH / 2);

// Composite card onto frame
const frameWithCard = await sharp(frameWithMat)
  .composite([{ input: cardRotated, left: compLeft, top: compTop }])
  .png()
  .toBuffer();

// Step 4: Write PNGs and generate Y4M files
const matcamPngPath = path.join(outDir, 'matcam.png');
const emptyPngPath = path.join(outDir, 'empty.png');

writeFileSync(matcamPngPath, frameWithCard);
writeFileSync(emptyPngPath, frameWithMat);

// Generate Y4M files using ffmpeg
execFileSync('ffmpeg', [
  '-y', '-loglevel', 'error',
  '-loop', '1',
  '-i', 'matcam.png',
  '-t', '2', '-r', '10',
  '-pix_fmt', 'yuv420p',
  'matcam.y4m'
], { cwd: outDir });

execFileSync('ffmpeg', [
  '-y', '-loglevel', 'error',
  '-loop', '1',
  '-i', 'empty.png',
  '-t', '2', '-r', '10',
  '-pix_fmt', 'yuv420p',
  'empty.y4m'
], { cwd: outDir });

// Step 5: Write manifest.json
const pitchCenter = [zoneCx / frameW, zoneCy / frameH]; // normalized frame coords

const manifest = {
  y4m: path.join(outDir, 'matcam.y4m'),
  emptyY4m: path.join(outDir, 'empty.y4m'),
  matTL,
  matBR,
  card: {
    image: chosenImage,
    cardIndex: chosenCardIndex,
    name: chosenCard.name,
    pitch: chosenCard.pitch
  },
  pitchCenter
};

const manifestPath = path.join(outDir, 'manifest.json');
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

console.log(JSON.stringify(manifest, null, 2));
