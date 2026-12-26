import * as THREE from 'three';

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeCanvas(size: number) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  return canvas;
}

export interface MaterialTextureSet {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
  roughnessMap?: THREE.CanvasTexture;
}

/**
 * Generates high-detail organic mottled lime-green skin matching the video T-Rex.
 * Vertex colors handle dorsal-olive to ventral-chartreuse macro gradient so this map
 * provides crisp fine scales, skin creases, subtle specular pores, and wet variation.
 */
export function createTrexSkinTextures(maxAnisotropy: number): MaterialTextureSet {
  const size = 512;
  const rng = mulberry32(4219);

  // Weathered cold ashen-white / pale-gray Parasitic Rex armored scale texture
  const colorCanvas = makeCanvas(size);
  const cCtx = colorCanvas.getContext('2d')!;
  cCtx.fillStyle = '#c8cacd';
  cCtx.fillRect(0, 0, size, size);

  // Subtle weathered stone/ash mottling
  for (let i = 0; i < 360; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const r = 10 + rng() * 36;
    const g = cCtx.createRadialGradient(x, y, 0, x, y, r);
    const dark = rng() > 0.44;
    g.addColorStop(0, dark ? 'rgba(66, 68, 72, 0.34)' : 'rgba(225, 227, 230, 0.32)');
    g.addColorStop(1, 'rgba(200, 202, 205, 0)');
    cCtx.fillStyle = g;
    cCtx.beginPath();
    cCtx.arc(x, y, r, 0, Math.PI * 2);
    cCtx.fill();
  }

  // Distinct rectangular/banded armored reptilian scute segments (matches Parasitic Rex video!)
  const bumpCanvas = makeCanvas(size);
  const bCtx = bumpCanvas.getContext('2d')!;
  bCtx.fillStyle = '#686868';
  bCtx.fillRect(0, 0, size, size);

  const roughCanvas = makeCanvas(size);
  const rCtx = roughCanvas.getContext('2d')!;
  rCtx.fillStyle = '#7c7c7c';
  rCtx.fillRect(0, 0, size, size);

  const cols = 16;
  const rows = 20;
  const cw = size / cols;
  const ch = size / rows;
  for (let r = 0; r < rows; r++) {
    const offX = (r % 2) * (cw * 0.5);
    for (let c = -1; c <= cols; c++) {
      const sx = c * cw + offX;
      const sy = r * ch;
      const v = 148 + Math.floor(rng() * 58);
      cCtx.fillStyle = `rgba(${v},${v},${v + 2},0.35)`;
      cCtx.fillRect(sx + 2, sy + 2, cw - 4, ch - 4);
      cCtx.strokeStyle = 'rgba(42, 44, 48, 0.48)';
      cCtx.lineWidth = 2;
      cCtx.strokeRect(sx + 1, sy + 1, cw - 2, ch - 2);

      const bv = 165 + Math.floor(rng() * 70);
      bCtx.fillStyle = `rgb(${bv},${bv},${bv})`;
      bCtx.fillRect(sx + 2, sy + 2, cw - 4, ch - 4);
      bCtx.strokeStyle = '#242424';
      bCtx.lineWidth = 2.5;
      bCtx.strokeRect(sx + 1, sy + 1, cw - 2, ch - 2);
    }
  }

  // Dark vertical armor crease seams & bloody grime flecks near lower border
  for (let i = 0; i < 140; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const len = 14 + rng() * 48;
    cCtx.strokeStyle =
      rng() > 0.84 ? 'rgba(92, 18, 28, 0.25)' : 'rgba(38, 40, 44, 0.36)';
    cCtx.lineWidth = 1.6;
    cCtx.beginPath();
    cCtx.moveTo(x, y);
    cCtx.lineTo(x + (rng() - 0.5) * 14, y + len);
    cCtx.stroke();
  }

  // Wet rain streak sheen in roughness map
  for (let i = 0; i < 180; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const h = 16 + rng() * 52;
    rCtx.strokeStyle = 'rgba(30, 30, 30, 0.38)';
    rCtx.lineWidth = 1.6;
    rCtx.beginPath();
    rCtx.moveTo(x, y);
    rCtx.lineTo(x + (rng() - 0.5) * 4, y + h);
    rCtx.stroke();
  }

  const map = new THREE.CanvasTexture(colorCanvas);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(3, 2);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = maxAnisotropy;

  const bumpMap = new THREE.CanvasTexture(bumpCanvas);
  bumpMap.wrapS = bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(3, 2);
  bumpMap.anisotropy = maxAnisotropy;

  const roughnessMap = new THREE.CanvasTexture(roughCanvas);
  roughnessMap.wrapS = roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.repeat.set(3, 2);
  roughnessMap.anisotropy = maxAnisotropy;

  return { map, bumpMap, roughnessMap };
}

/**
 * Generates the fierce pale yellow-green reptilian eye matching the video.
 */
export function createTrexEyeTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const size = 256;
  const c = makeCanvas(size);
  const ctx = c.getContext('2d')!;
  const cx = size / 2;
  const cy = size / 2;

  // Blind cloudy milky-white analog-horror eye with faint crimson veins
  ctx.fillStyle = '#d4d6d2';
  ctx.fillRect(0, 0, size, size);

  const rim = ctx.createRadialGradient(cx, cy, size * 0.08, cx, cy, size * 0.48);
  rim.addColorStop(0, '#f2f3ef');
  rim.addColorStop(0.55, '#c8ccc8');
  rim.addColorStop(0.84, '#6e6a6a');
  rim.addColorStop(1, '#1a1214');
  ctx.fillStyle = rim;
  ctx.beginPath();
  ctx.arc(cx, cy, size * 0.48, 0, Math.PI * 2);
  ctx.fill();

  // Faint bloodshot cataract veins radiating inward
  const rng = mulberry32(9001);
  for (let i = 0; i < 64; i++) {
    const a = (i / 64) * Math.PI * 2;
    ctx.strokeStyle = rng() > 0.42 ? 'rgba(130, 32, 36, 0.28)' : 'rgba(248, 248, 245, 0.35)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * size * 0.14, cy + Math.sin(a) * size * 0.14);
    ctx.lineTo(cx + Math.cos(a) * size * 0.42, cy + Math.sin(a) * size * 0.42);
    ctx.stroke();
  }

  // Hollow sunken cataract haze (no sharp sighted pupil)
  const cataract = ctx.createRadialGradient(cx, cy, 4, cx, cy, size * 0.19);
  cataract.addColorStop(0, 'rgba(30, 30, 34, 0.62)');
  cataract.addColorStop(0.45, 'rgba(195, 200, 202, 0.72)');
  cataract.addColorStop(1, 'rgba(215, 218, 215, 0)');
  ctx.fillStyle = cataract;
  ctx.beginPath();
  ctx.arc(cx, cy, size * 0.19, 0, Math.PI * 2);
  ctx.fill();

  // Glossy wet highlight
  ctx.fillStyle = 'rgba(255, 255, 255, 0.78)';
  ctx.beginPath();
  ctx.ellipse(cx - 22, cy - 28, 13, 8, -0.5, 0, Math.PI * 2);
  ctx.fill();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

/**
 * Wet mossy forest floor texture with mud, pine needles, and dark puddle patches.
 */
export function createGroundTextures(maxAnisotropy: number): MaterialTextureSet {
  const size = 512;
  const rng = mulberry32(1337);

  const colorCanvas = makeCanvas(size);
  const cCtx = colorCanvas.getContext('2d')!;
  cCtx.fillStyle = '#1f261c';
  cCtx.fillRect(0, 0, size, size);

  const bumpCanvas = makeCanvas(size);
  const bCtx = bumpCanvas.getContext('2d')!;
  bCtx.fillStyle = '#707070';
  bCtx.fillRect(0, 0, size, size);

  const roughCanvas = makeCanvas(size);
  const rCtx = roughCanvas.getContext('2d')!;
  // Damp soil base
  rCtx.fillStyle = '#999999';
  rCtx.fillRect(0, 0, size, size);

  // Moss and dark mud blotches
  for (let i = 0; i < 600; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const r = 10 + rng() * 44;
    const isMoss = rng() > 0.56;
    const isPuddle = !isMoss && rng() > 0.72;
    const g = cCtx.createRadialGradient(x, y, 0, x, y, r);
    if (isPuddle) {
      g.addColorStop(0, 'rgba(16, 20, 22, 0.7)');
      g.addColorStop(1, 'rgba(16, 20, 22, 0)');
      rCtx.fillStyle = 'rgba(22, 22, 22, 0.65)';
      rCtx.beginPath();
      rCtx.arc(x, y, r * 0.72, 0, Math.PI * 2);
      rCtx.fill();
    } else if (isMoss) {
      g.addColorStop(0, 'rgba(38, 56, 29, 0.52)');
      g.addColorStop(1, 'rgba(38, 56, 29, 0)');
    } else {
      g.addColorStop(0, 'rgba(42, 34, 24, 0.55)');
      g.addColorStop(1, 'rgba(42, 34, 24, 0)');
    }
    cCtx.fillStyle = g;
    cCtx.beginPath();
    cCtx.arc(x, y, r, 0, Math.PI * 2);
    cCtx.fill();
  }

  // Scattered pine needles and pebbles
  for (let i = 0; i < 3600; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const angle = rng() * Math.PI * 2;
    const len = 3 + rng() * 8;
    const shade = 90 + Math.floor(rng() * 110);
    bCtx.strokeStyle = `rgb(${shade},${shade},${shade})`;
    bCtx.lineWidth = 1.1;
    bCtx.beginPath();
    bCtx.moveTo(x, y);
    bCtx.lineTo(x + Math.cos(angle) * len, y + Math.sin(angle) * len);
    bCtx.stroke();

    if (i % 2 === 0) {
      cCtx.strokeStyle = rng() > 0.5 ? 'rgba(66, 52, 32, 0.55)' : 'rgba(32, 54, 28, 0.5)';
      cCtx.lineWidth = 1;
      cCtx.beginPath();
      cCtx.moveTo(x, y);
      cCtx.lineTo(x + Math.cos(angle) * len, y + Math.sin(angle) * len);
      cCtx.stroke();
    }
  }

  const repeat = 26;
  const map = new THREE.CanvasTexture(colorCanvas);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(repeat, repeat);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = maxAnisotropy;

  const bumpMap = new THREE.CanvasTexture(bumpCanvas);
  bumpMap.wrapS = bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(repeat, repeat);
  bumpMap.anisotropy = maxAnisotropy;

  const roughnessMap = new THREE.CanvasTexture(roughCanvas);
  roughnessMap.wrapS = roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.repeat.set(repeat, repeat);
  roughnessMap.anisotropy = maxAnisotropy;

  return { map, bumpMap, roughnessMap };
}

/**
 * Wet conifer tree bark with deep vertical furrows and moss streaks.
 */
export function createBarkTextures(maxAnisotropy: number): MaterialTextureSet {
  const size = 256;
  const rng = mulberry32(7331);
  const c = makeCanvas(size);
  const cCtx = c.getContext('2d')!;
  cCtx.fillStyle = '#2d231c';
  cCtx.fillRect(0, 0, size, size);

  const b = makeCanvas(size);
  const bCtx = b.getContext('2d')!;
  bCtx.fillStyle = '#707070';
  bCtx.fillRect(0, 0, size, size);

  for (let i = 0; i < 220; i++) {
    const x = rng() * size;
    const w = 2 + rng() * 6;
    const dark = rng() > 0.45;
    cCtx.fillStyle = dark ? 'rgba(20, 15, 11, 0.7)' : 'rgba(66, 52, 40, 0.55)';
    cCtx.fillRect(x, 0, w, size);

    const shade = dark ? 40 : 185;
    bCtx.fillStyle = `rgb(${shade},${shade},${shade})`;
    bCtx.fillRect(x, 0, w * 0.8, size);
  }

  // Moss patches near wet bark crevices
  for (let i = 0; i < 55; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const r = 6 + rng() * 18;
    const g = cCtx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, 'rgba(34, 58, 28, 0.45)');
    g.addColorStop(1, 'rgba(34, 58, 28, 0)');
    cCtx.fillStyle = g;
    cCtx.beginPath();
    cCtx.arc(x, y, r, 0, Math.PI * 2);
    cCtx.fill();
  }

  const map = new THREE.CanvasTexture(c);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(2, 4);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = maxAnisotropy;

  const bumpMap = new THREE.CanvasTexture(b);
  bumpMap.wrapS = bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(2, 4);
  bumpMap.anisotropy = maxAnisotropy;

  return { map, bumpMap };
}

/**
 * Weathered concrete helipad texture with crisp painted 'H' and hazard ring.
 */
export function createHelipadTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const size = 512;
  const rng = mulberry32(555);
  const c = makeCanvas(size);
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#333a40';
  ctx.fillRect(0, 0, size, size);

  // Grime & puddles
  for (let i = 0; i < 320; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const r = 8 + rng() * 34;
    ctx.fillStyle = rng() > 0.5 ? 'rgba(18,22,25,0.28)' : 'rgba(80,88,92,0.16)';
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  const cx = size / 2;
  const cy = size / 2;

  // Outer dashed hazard border ring
  ctx.strokeStyle = '#d9a426';
  ctx.lineWidth = 18;
  ctx.beginPath();
  ctx.arc(cx, cy, size * 0.42, 0, Math.PI * 2);
  ctx.stroke();

  // Inner subtle dark ring
  ctx.strokeStyle = '#c8ced4';
  ctx.lineWidth = 10;
  ctx.beginPath();
  ctx.arc(cx, cy, size * 0.34, 0, Math.PI * 2);
  ctx.stroke();

  // Bold H marking
  ctx.fillStyle = '#dde2e8';
  const hW = 28;
  const hH = 190;
  const span = 128;
  ctx.fillRect(cx - span / 2 - hW / 2, cy - hH / 2, hW, hH);
  ctx.fillRect(cx + span / 2 - hW / 2, cy - hH / 2, hW, hH);
  ctx.fillRect(cx - span / 2, cy - hW / 2, span, hW);

  // Slight rain wear speckles over markings
  for (let i = 0; i < 900; i++) {
    ctx.fillStyle = 'rgba(30, 35, 38, 0.28)';
    ctx.fillRect(rng() * size, rng() * size, 3 + rng() * 5, 3 + rng() * 5);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

/**
 * Soft circular mist puff sprite texture for drifting forest ground fog.
 */
export function createMistTexture(): THREE.CanvasTexture {
  const size = 256;
  const c = makeCanvas(size);
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(size / 2, size / 2, 10, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(130, 158, 172, 0.35)');
  g.addColorStop(0.45, 'rgba(92, 118, 134, 0.16)');
  g.addColorStop(1, 'rgba(55, 76, 88, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
