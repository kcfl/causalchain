import * as THREE from 'three';

export interface PaxTextureSet {
  cardboardColor: THREE.CanvasTexture;
  cardboardBump: THREE.CanvasTexture;
  tapeColor: THREE.CanvasTexture;
  shippingLabel: THREE.CanvasTexture;
  sideStencil: THREE.CanvasTexture;
  contactShadow: THREE.CanvasTexture;
  dispose: () => void;
}

function makeCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

// Deterministic pseudo-random helper so textures look identical across loads.
function seededRand(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 0xffffffff;
  };
}

function buildCardboardColorTexture(): THREE.CanvasTexture {
  const canvas = makeCanvas(512, 512);
  const ctx = canvas.getContext('2d')!;
  const rand = seededRand(4217);

  ctx.fillStyle = '#D96016';
  ctx.fillRect(0, 0, 512, 512);

  // Subtle horizontal corrugated flute shading
  for (let y = 0; y < 512; y += 8) {
    const shade = (y / 8) % 2 === 0 ? 'rgba(255, 210, 170, 0.045)' : 'rgba(92, 32, 4, 0.05)';
    ctx.fillStyle = shade;
    ctx.fillRect(0, y, 512, 4);
  }

  // Fine kraft paper fiber flecks
  for (let i = 0; i < 2400; i++) {
    const x = rand() * 512;
    const y = rand() * 512;
    const len = 1.5 + rand() * 5.5;
    const angle = (rand() - 0.5) * 0.4;
    ctx.strokeStyle =
      rand() > 0.45 ? 'rgba(112, 39, 7, 0.09)' : 'rgba(255, 224, 190, 0.08)';
    ctx.lineWidth = 0.8 + rand() * 0.7;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + Math.cos(angle) * len, y + Math.sin(angle) * len);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  return tex;
}

function buildCardboardBumpTexture(): THREE.CanvasTexture {
  const canvas = makeCanvas(256, 256);
  const ctx = canvas.getContext('2d')!;
  const rand = seededRand(8123);

  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, 256, 256);

  for (let y = 0; y < 256; y += 6) {
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    ctx.fillRect(0, y, 256, 2);
    ctx.fillStyle = 'rgba(0,0,0,0.08)';
    ctx.fillRect(0, y + 3, 256, 2);
  }

  for (let i = 0; i < 900; i++) {
    const x = rand() * 256;
    const y = rand() * 256;
    ctx.fillStyle = rand() > 0.5 ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.08)';
    ctx.fillRect(x, y, 1.5, 1.5);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

function buildTapeTexture(): THREE.CanvasTexture {
  const canvas = makeCanvas(256, 256);
  const ctx = canvas.getContext('2d')!;
  const rand = seededRand(1933);

  ctx.fillStyle = '#E3CFA9';
  ctx.fillRect(0, 0, 256, 256);

  // Subtle woven reinforced tape stripes
  for (let y = 0; y < 256; y += 16) {
    ctx.fillStyle = 'rgba(176, 146, 98, 0.16)';
    ctx.fillRect(0, y, 256, 2);
  }
  for (let i = 0; i < 360; i++) {
    ctx.fillStyle = rand() > 0.5 ? 'rgba(255,250,238,0.16)' : 'rgba(148,118,74,0.12)';
    ctx.fillRect(rand() * 256, rand() * 256, 1 + rand() * 8, 1);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function buildShippingLabelTexture(): THREE.CanvasTexture {
  const canvas = makeCanvas(512, 320);
  const ctx = canvas.getContext('2d')!;
  const rand = seededRand(2026);

  // Warm off-white thermal label stock
  ctx.fillStyle = '#F6F3EC';
  ctx.fillRect(0, 0, 512, 320);

  // Outer hairline frame
  ctx.strokeStyle = '#18241F';
  ctx.lineWidth = 4;
  drawRoundedRect(ctx, 14, 14, 484, 292, 16);
  ctx.stroke();

  // Header band
  ctx.fillStyle = '#10241C';
  drawRoundedRect(ctx, 28, 28, 456, 52, 8);
  ctx.fill();

  // Original trail mark inside label header
  ctx.strokeStyle = '#B8F2D6';
  ctx.lineWidth = 4;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(50, 64);
  ctx.lineTo(66, 48);
  ctx.lineTo(78, 42);
  ctx.stroke();
  ctx.fillStyle = '#B8F2D6';
  ctx.beginPath();
  ctx.arc(50, 64, 4.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(78, 42, 4.5, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#F6F3EC';
  ctx.font = '700 24px sans-serif';
  ctx.textBaseline = 'middle';
  ctx.fillText('CAUSALCHAIN', 96, 55);

  ctx.fillStyle = '#B8F2D6';
  ctx.font = '700 18px monospace';
  ctx.textAlign = 'right';
  ctx.fillText('PAX-01', 466, 55);
  ctx.textAlign = 'left';

  // Routing & metadata block
  ctx.fillStyle = '#10241C';
  ctx.font = '700 44px sans-serif';
  ctx.fillText('MAA · CC', 32, 126);

  ctx.font = '600 16px monospace';
  ctx.fillStyle = '#2F433A';
  ctx.fillText('DEMO PARCEL / NO LIVE PII', 32, 162);

  // Horizontal divider
  ctx.strokeStyle = '#18241F';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(28, 184);
  ctx.lineTo(484, 184);
  ctx.stroke();

  // Small box-priority badge on right
  ctx.fillStyle = '#D96016';
  drawRoundedRect(ctx, 376, 98, 108, 68, 10);
  ctx.fill();
  ctx.fillStyle = '#FFFFFF';
  ctx.font = '700 22px monospace';
  ctx.textAlign = 'center';
  ctx.fillText('TRACE', 430, 125);
  ctx.font = '600 13px monospace';
  ctx.fillText('READ ONLY', 430, 148);
  ctx.textAlign = 'left';

  // Procedural deterministic barcode
  let bx = 38;
  const maxBx = 474;
  ctx.fillStyle = '#121A17';
  while (bx < maxBx) {
    const barW = Math.floor(rand() * 4) * 2 + 2;
    const gapW = Math.floor(rand() * 3) * 2 + 2;
    if (bx + barW > maxBx) break;
    ctx.fillRect(bx, 200, barW, 74);
    bx += barW + gapW;
  }

  ctx.fillStyle = '#18241F';
  ctx.font = '600 17px monospace';
  ctx.textAlign = 'center';
  ctx.fillText('0042  8194  CC01  7306', 256, 293);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function buildSideStencilTexture(): THREE.CanvasTexture {
  const canvas = makeCanvas(256, 256);
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 256, 256);

  ctx.strokeStyle = 'rgba(72, 27, 6, 0.65)';
  ctx.fillStyle = 'rgba(72, 27, 6, 0.65)';
  ctx.lineWidth = 6;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Dual "This side up" arrows (original geometric linework)
  for (const ax of [52, 92]) {
    ctx.beginPath();
    ctx.moveTo(ax, 132);
    ctx.lineTo(ax, 84);
    ctx.moveTo(ax - 12, 98);
    ctx.lineTo(ax, 84);
    ctx.lineTo(ax + 12, 98);
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.moveTo(36, 148);
  ctx.lineTo(108, 148);
  ctx.stroke();

  // Inspection ring mark
  ctx.beginPath();
  ctx.arc(178, 110, 26, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(197, 129);
  ctx.lineTo(216, 148);
  ctx.stroke();

  ctx.font = '700 18px monospace';
  ctx.fillText('LOGIC UNIT', 36, 186);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function buildContactShadowTexture(): THREE.CanvasTexture {
  const canvas = makeCanvas(256, 256);
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(128, 128, 18, 128, 128, 118);
  grad.addColorStop(0, 'rgba(9, 44, 30, 0.50)');
  grad.addColorStop(0.55, 'rgba(9, 44, 30, 0.22)');
  grad.addColorStop(1, 'rgba(9, 44, 30, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 256);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createPaxTextureSet(): PaxTextureSet {
  const cardboardColor = buildCardboardColorTexture();
  const cardboardBump = buildCardboardBumpTexture();
  const tapeColor = buildTapeTexture();
  const shippingLabel = buildShippingLabelTexture();
  const sideStencil = buildSideStencilTexture();
  const contactShadow = buildContactShadowTexture();

  return {
    cardboardColor,
    cardboardBump,
    tapeColor,
    shippingLabel,
    sideStencil,
    contactShadow,
    dispose: () => {
      cardboardColor.dispose();
      cardboardBump.dispose();
      tapeColor.dispose();
      shippingLabel.dispose();
      sideStencil.dispose();
      contactShadow.dispose();
    },
  };
}
