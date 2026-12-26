import { GAME_CONFIG, HOUSE_SPECS } from './types';

export interface CircleObstacle {
  x: number;
  z: number;
  radius: number;
  baseY?: number;
  height?: number;
  jumpable?: boolean;
}

export const LAKE_CENTER_X = 102;
export const LAKE_CENTER_Z = -74;
export const LAKE_RADIUS = 36;

export function riverCenterZAtX(x: number): number {
  return -76 + Math.sin(x * 0.025) * 16 + Math.cos(x * 0.012) * 8;
}

function waterCarveFactor(x: number, z: number): number {
  // Keep spawn, helipad & all 3 houses well protected on dry land
  if (Math.hypot(x - GAME_CONFIG.PLAYER_START_X, z - GAME_CONFIG.PLAYER_START_Z) < 28) return 0;
  if (Math.hypot(x - GAME_CONFIG.HELIPAD_X, z - GAME_CONFIG.HELIPAD_Z) < 26) return 0;
  for (let i = 0; i < HOUSE_SPECS.length; i++) {
    if (Math.hypot(x - HOUSE_SPECS[i].x, z - HOUSE_SPECS[i].z) < 24) return 0;
  }

  // Big lake basin around (102, -74)
  const lakeD = Math.hypot(x - LAKE_CENTER_X, z - LAKE_CENTER_Z);
  let lakeFactor = 0;
  if (lakeD < LAKE_RADIUS + 12) {
    const t = Math.max(0, Math.min(1, 1 - (lakeD - (LAKE_RADIUS - 12)) / 24));
    lakeFactor = t * t * (3 - 2 * t);
  }

  // Winding river feeding into the lake across the northern forest
  let riverFactor = 0;
  if (Math.abs(x) < GAME_CONFIG.WORLD_RADIUS + 35) {
    const rz = riverCenterZAtX(x);
    const dRiver = Math.abs(z - rz);
    const riverHalfW = 10.5 + Math.sin(x * 0.04) * 2.2;
    if (dRiver < riverHalfW + 9) {
      const t = Math.max(0, Math.min(1, 1 - (dRiver - riverHalfW) / 9));
      riverFactor = t * t * (3 - 2 * t);
    }
  }

  return Math.max(lakeFactor, riverFactor * 0.85);
}

function rawTerrainWave(x: number, z: number): number {
  const wave =
    Math.sin(x * 0.024) * Math.cos(z * 0.026) * 2.2 +
    Math.sin(x * 0.055 + 1.2) * Math.sin(z * 0.048 - 0.6) * 0.9 +
    Math.cos(x * 0.011 - z * 0.013) * 1.35 +
    Math.sin((x + z) * 0.085) * 0.2 +
    1.65;
  return Math.max(-0.4, wave);
}

const HOUSE_BASE_HEIGHTS = HOUSE_SPECS.map((house) => ({
  x: house.x,
  z: house.z,
  y: Math.max(0.25, Math.round(rawTerrainWave(house.x, house.z) * 10) / 10),
}));

/**
 * Deterministic rolling rainy forest terrain heightfield with carved river & lake basin.
 */
export function groundHeightAt(x: number, z: number): number {
  let h = rawTerrainWave(x, z);

  // Flatten player spawn gently
  const ds = Math.hypot(x - GAME_CONFIG.PLAYER_START_X, z - GAME_CONFIG.PLAYER_START_Z);
  if (ds < 20) {
    const t = Math.max(0, Math.min(1, (ds - 7) / 13));
    const st = t * t * (3 - 2 * t);
    h = h * st + 0.2 * (1 - st);
  }

  // Flatten helipad clearing cleanly so concrete pad & helicopter sit flush
  const dh = Math.hypot(x - GAME_CONFIG.HELIPAD_X, z - GAME_CONFIG.HELIPAD_Z);
  if (dh < 26) {
    const t = Math.max(0, Math.min(1, (dh - 11) / 15));
    const st = t * t * (3 - 2 * t);
    h = h * st + 0.2 * (1 - st);
  }

  // Flatten each of the 3 forest houses cleanly
  for (let i = 0; i < HOUSE_BASE_HEIGHTS.length; i++) {
    const hb = HOUSE_BASE_HEIGHTS[i];
    const d = Math.hypot(x - hb.x, z - hb.z);
    if (d < 22) {
      const t = Math.max(0, Math.min(1, (d - 9.5) / 12.5));
      const st = t * t * (3 - 2 * t);
      h = h * st + hb.y * (1 - st);
    }
  }

  // Carve smooth riverbed & very deep abyssal lake trench below WATER_LEVEL (-1.4m)
  const wFactor = waterCarveFactor(x, z);
  if (wFactor > 0.001) {
    const lakeD = Math.hypot(x - LAKE_CENTER_X, z - LAKE_CENTER_Z);
    // Deepest abyss drops sharply to -18m below water surface near the lake center!
    const abyssT = Math.max(0, Math.min(1, 1 - lakeD / 25));
    const abyssSmooth = abyssT * abyssT * (3 - 2 * abyssT);
    const targetBedY = GAME_CONFIG.WATER_LEVEL - 4.2 - abyssSmooth * 13.8;
    h = h * (1 - wFactor) + targetBedY * wFactor;
  }

  // Natural encircling ridge/hills beyond playable radius
  const dist = Math.hypot(x, z);
  if (dist > GAME_CONFIG.WORLD_RADIUS - 14) {
    const edge = (dist - (GAME_CONFIG.WORLD_RADIUS - 14)) / 42;
    h += Math.pow(Math.max(0, edge), 1.65) * 22;
  }

  return h;
}

export function waterDepthAt(x: number, z: number): number {
  return Math.max(0, GAME_CONFIG.WATER_LEVEL - groundHeightAt(x, z));
}

export function isWaterAt(x: number, z: number, minDepth = 0.22): boolean {
  return waterDepthAt(x, z) >= minDepth;
}
