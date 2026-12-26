import * as THREE from 'three';
import { groundHeightAt } from './terrain';
import { HouseFloorZone, HOUSE_SPECS, HouseSpec } from './types';

interface LocalBoxCollider {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  minY: number;
  maxY: number;
}

export interface HouseInstance {
  spec: HouseSpec;
  groundY: number;
  cosYaw: number;
  sinYaw: number;
  colliders: LocalBoxCollider[];
  lanternLights: THREE.PointLight[];
}

export interface HousesBuildResult {
  group: THREE.Group;
  houses: HouseInstance[];
  dispose: () => void;
}

const HOUSE_HALF_W = 4.9;
const HOUSE_HALF_D = 4.9;
const FLOOR_1_TOP_Y = 0.16;
const FLOOR_2_TOP_Y = 3.72;
const STAIR_MIN_X = -4.62;
const STAIR_MAX_X = -2.14;
const STAIR_START_Z = 2.0; // bottom on 1F
const STAIR_END_Z = -3.4; // top landing on 2F

export function buildForestHouses(): HousesBuildResult {
  const group = new THREE.Group();
  const houses: HouseInstance[] = [];
  const disposables: Array<{ dispose: () => void }> = [];

  // Shared tactile cabin materials (weathered dark pine timber, stone foundation, slate roof, warm lantern glass)
  const woodWallMat = new THREE.MeshStandardMaterial({
    color: '#4a3628',
    roughness: 0.84,
    metalness: 0.04,
  });
  const woodDarkMat = new THREE.MeshStandardMaterial({
    color: '#2c1f17',
    roughness: 0.88,
    metalness: 0.05,
  });
  const floorPlankMat = new THREE.MeshStandardMaterial({
    color: '#5c4330',
    roughness: 0.72,
    metalness: 0.04,
  });
  const stoneMat = new THREE.MeshStandardMaterial({
    color: '#34383b',
    roughness: 0.9,
    metalness: 0.08,
  });
  const roofMat = new THREE.MeshStandardMaterial({
    color: '#1e2529',
    roughness: 0.65,
    metalness: 0.18,
  });
  const glassPaneMat = new THREE.MeshPhysicalMaterial({
    color: '#7da0b5',
    transparent: true,
    opacity: 0.24,
    roughness: 0.15,
    clearcoat: 0.9,
    depthWrite: false,
  });
  const lanternGlowMat = new THREE.MeshBasicMaterial({ color: 0xffcf78 });

  disposables.push(
    woodWallMat,
    woodDarkMat,
    floorPlankMat,
    stoneMat,
    roofMat,
    glassPaneMat,
    lanternGlowMat,
  );

  for (const spec of HOUSE_SPECS) {
    const groundY = groundHeightAt(spec.x, spec.z);
    const root = new THREE.Group();
    root.position.set(spec.x, groundY, spec.z);
    root.rotation.y = spec.yaw;
    group.add(root);

    const colliders: LocalBoxCollider[] = [];
    const lanternLights: THREE.PointLight[] = [];

    const addBox = (
      w: number,
      h: number,
      d: number,
      x: number,
      yCenter: number,
      z: number,
      mat: THREE.Material,
      solid = true,
      castShadow = true,
    ) => {
      const geo = new THREE.BoxGeometry(w, h, d);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(x, yCenter, z);
      mesh.castShadow = castShadow;
      mesh.receiveShadow = true;
      root.add(mesh);
      disposables.push(geo);

      if (solid) {
        colliders.push({
          minX: x - w * 0.5,
          maxX: x + w * 0.5,
          minZ: z - d * 0.5,
          maxZ: z + d * 0.5,
          minY: yCenter - h * 0.5,
          maxY: yCenter + h * 0.5,
        });
      }
      return mesh;
    };

    // 1. Stone Foundation & 1F Wooden Deck
    addBox(10.4, 0.5, 10.4, 0, -0.09, 0, stoneMat, false, false);
    addBox(9.9, 0.14, 9.9, 0, 0.09, 0, floorPlankMat, false, false);

    // Front Porch Deck + Gentle Entry Ramp Steps (facing +Z)
    addBox(3.8, 0.24, 1.55, 0, 0.04, 5.65, woodDarkMat, false, true);
    for (let s = 0; s < 3; s++) {
      addBox(3.4, 0.08, 0.36, 0, 0.02 + (2 - s) * 0.04, 6.22 + s * 0.32, woodDarkMat, false, false);
    }

    // 2. 1st-Floor Outer Timber Walls (Height 0.16 .. 3.65, Doorway on +Z: x in [-1.45..1.45])
    // Back wall (-Z) with two framed side windows
    addBox(10.1, 1.05, 0.36, 0, 0.68, -4.82, woodWallMat, true); // lower back wall
    addBox(10.1, 1.05, 0.36, 0, 3.12, -4.82, woodWallMat, true); // upper back wall
    addBox(2.4, 1.45, 0.36, -3.85, 1.92, -4.82, woodWallMat, true); // back left pier
    addBox(2.8, 1.45, 0.36, 0, 1.92, -4.82, woodWallMat, true); // back center pier
    addBox(2.4, 1.45, 0.36, 3.85, 1.92, -4.82, woodWallMat, true); // back right pier
    addBox(1.3, 1.4, 0.06, -2.02, 1.92, -4.82, glassPaneMat, true, false);
    addBox(1.3, 1.4, 0.06, 2.02, 1.92, -4.82, glassPaneMat, true, false);

    // Left wall (-X) with two framed windows
    addBox(0.36, 1.05, 9.4, -4.82, 0.68, 0, woodWallMat, true);
    addBox(0.36, 1.05, 9.4, -4.82, 3.12, 0, woodWallMat, true);
    addBox(0.36, 1.45, 2.4, -4.82, 1.92, -3.6, woodWallMat, true);
    addBox(0.36, 1.45, 2.4, -4.82, 1.92, 0, woodWallMat, true);
    addBox(0.36, 1.45, 2.4, -4.82, 1.92, 3.6, woodWallMat, true);
    addBox(0.06, 1.4, 1.3, -4.82, 1.92, -1.8, glassPaneMat, true, false);
    addBox(0.06, 1.4, 1.3, -4.82, 1.92, 1.8, glassPaneMat, true, false);

    // Right wall (+X) with two framed windows
    addBox(0.36, 1.05, 9.4, 4.82, 0.68, 0, woodWallMat, true);
    addBox(0.36, 1.05, 9.4, 4.82, 3.12, 0, woodWallMat, true);
    addBox(0.36, 1.45, 2.4, 4.82, 1.92, -3.6, woodWallMat, true);
    addBox(0.36, 1.45, 2.4, 4.82, 1.92, 0, woodWallMat, true);
    addBox(0.36, 1.45, 2.4, 4.82, 1.92, 3.6, woodWallMat, true);
    addBox(0.06, 1.4, 1.3, 4.82, 1.92, -1.8, glassPaneMat, true, false);
    addBox(0.06, 1.4, 1.3, 4.82, 1.92, 1.8, glassPaneMat, true, false);

    // Front wall (+Z) leaving wide 2.9m doorway centered at x = 0!
    addBox(3.55, 3.5, 0.36, -3.22, 1.9, 4.82, woodWallMat, true);
    addBox(3.55, 3.5, 0.36, 3.22, 1.9, 4.82, woodWallMat, true);
    addBox(2.9, 0.62, 0.42, 0, 3.34, 4.82, woodDarkMat, false); // doorway lintel beam
    // Doorframe side trim posts
    addBox(0.18, 2.9, 0.44, -1.42, 1.6, 4.82, woodDarkMat, false);
    addBox(0.18, 2.9, 0.44, 1.42, 1.6, 4.82, woodDarkMat, false);

    // Corner timber pilasters for silhouette depth
    [
      [-4.92, -4.92],
      [4.92, -4.92],
      [-4.92, 4.92],
      [4.92, 4.92],
    ].forEach(([cx, cz]) => {
      addBox(0.34, spec.floors === 2 ? 7.1 : 3.7, 0.34, cx, spec.floors === 2 ? 3.55 : 1.9, cz, woodDarkMat, false);
    });

    // Warm 1F Shelter Lantern + Porch Lantern (beacon visible through foggy trees!)
    const interiorLantern = new THREE.Mesh(new THREE.SphereGeometry(0.16, 10, 8), lanternGlowMat);
    interiorLantern.position.set(1.8, 3.18, 0.6);
    root.add(interiorLantern);
    disposables.push(interiorLantern.geometry);

    const interiorLight = new THREE.PointLight(0xffb55a, 6.5, 16, 1.45);
    interiorLight.position.set(1.8, 3.0, 0.6);
    root.add(interiorLight);
    lanternLights.push(interiorLight);

    const porchLantern = new THREE.Mesh(new THREE.SphereGeometry(0.13, 10, 8), lanternGlowMat);
    porchLantern.position.set(1.68, 2.72, 5.18);
    root.add(porchLantern);
    disposables.push(porchLantern.geometry);

    const porchLight = new THREE.PointLight(0xffaa48, 4.4, 18, 1.5);
    porchLight.position.set(1.68, 2.65, 5.45);
    root.add(porchLight);
    lanternLights.push(porchLight);

    // Cozy 1F Interior Props (placed cleanly along right/back corners away from doorway & stair path)
    addBox(1.5, 0.78, 0.9, 3.4, 0.55, -2.6, woodDarkMat, true); // wooden table
    addBox(1.1, 0.65, 0.95, 3.6, 0.48, 2.5, woodDarkMat, true); // supply crate

    if (spec.floors === 1) {
      // ==================== 1-STORY SAFE CABIN ====================
      // Solid ceiling + pitched cabin gable roof + porch awning
      addBox(10.2, 0.24, 10.2, 0, 3.68, 0, woodDarkMat, false);
      buildPitchedRoof(root, 3.74, 11.4, 11.2, 2.25, roofMat, woodDarkMat, disposables);
      // Porch awning & support posts
      addBox(4.3, 0.16, 2.1, 0, 3.18, 5.75, roofMat, false);
      addBox(0.2, 3.05, 0.2, -1.8, 1.65, 6.28, woodDarkMat, true);
      addBox(0.2, 3.05, 0.2, 1.8, 1.65, 6.28, woodDarkMat, true);
    } else {
      // ==================== 2-STORY LOOKOUT CABIN ====================
      // 2F Wooden Deck split cleanly around Stairwell Cutout (x: -4.64..-2.06, z: -3.4..2.0)
      // Right main deck
      addBox(7.05, 0.22, 10.0, 1.48, 3.61, 0, floorPlankMat, false);
      // Rear stair landing
      addBox(2.9, 0.22, 1.6, -3.5, 3.61, -4.2, floorPlankMat, false);
      // Front landing ahead of stair bottom
      addBox(2.9, 0.22, 3.0, -3.5, 3.61, 3.5, floorPlankMat, false);

      // Front overhanging 2F Lookout Balcony (extends z = 4.9 .. 6.85 so player can look straight down!)
      addBox(10.0, 0.22, 1.98, 0, 3.61, 5.9, floorPlankMat, false);
      // Supporting porch/balcony timber columns down to 1F ground
      [-4.6, -1.8, 1.8, 4.6].forEach((px) => {
        addBox(0.24, 3.6, 0.24, px, 1.8, 6.6, woodDarkMat, true);
      });

      // Wooden Staircase (14 solid steps rising from z = +2.0 to z = -3.4)
      const steps = 14;
      for (let i = 0; i < steps; i++) {
        const f = (i + 0.5) / steps;
        const sz = THREE.MathUtils.lerp(STAIR_START_Z, STAIR_END_Z, f);
        const sy = THREE.MathUtils.lerp(FLOOR_1_TOP_Y, FLOOR_2_TOP_Y, f);
        addBox(2.38, 0.16, 0.44, -3.38, sy - 0.08, sz, floorPlankMat, false);
      }
      // 1F Stair divider wall (cleanly separates stairs from 1F room & supports 2F stairwell guardrail)
      addBox(0.22, 4.78, 5.55, -2.04, 2.45, -0.7, woodWallMat, false);
      // Collider along stair divider on both floors (leaves rear top landing z < -3.4 and bottom entry z > 2.0 wide open!)
      colliders.push({
        minX: -2.2,
        maxX: -1.88,
        minZ: -3.38,
        maxZ: 2.08,
        minY: 0,
        maxY: 5.05,
      });

      // 2nd Floor Waist-High Panoramic Lookout Railings (top y = 4.75 -> eye at 5.44 sees completely over!)
      const railH = 1.04;
      const railY = FLOOR_2_TOP_Y + railH * 0.5;
      // Left 2F railing (-X)
      addBox(0.24, 0.18, 11.75, -4.84, FLOOR_2_TOP_Y + 0.96, 0.95, woodDarkMat, false);
      addBox(0.28, railH, 11.75, -4.84, railY, 0.95, woodWallMat, true, false);
      // Right 2F railing (+X)
      addBox(0.24, 0.18, 11.75, 4.84, FLOOR_2_TOP_Y + 0.96, 0.95, woodDarkMat, false);
      addBox(0.28, railH, 11.75, 4.84, railY, 0.95, woodWallMat, true, false);
      // Back 2F railing (-Z)
      addBox(9.9, 0.18, 0.24, 0, FLOOR_2_TOP_Y + 0.96, -4.84, woodDarkMat, false);
      addBox(9.9, railH, 0.28, 0, railY, -4.84, woodWallMat, true, false);
      // Front 2F Balcony Lookout Railing (+Z at z = 6.76 -> look directly down at porch & forest!)
      addBox(9.9, 0.18, 0.26, 0, FLOOR_2_TOP_Y + 0.96, 6.76, woodDarkMat, false);
      // Open slatted wooden balustrade look on the front railing
      for (let bx = -4.4; bx <= 4.41; bx += 0.88) {
        addBox(0.14, 0.94, 0.14, bx, FLOOR_2_TOP_Y + 0.48, 6.76, woodWallMat, false);
      }
      colliders.push({
        minX: -5.0,
        maxX: 5.0,
        minZ: 6.58,
        maxZ: 6.95,
        minY: FLOOR_2_TOP_Y,
        maxY: FLOOR_2_TOP_Y + 1.35,
      });

      // Roof support posts around 2F perimeter so panoramic views stay wide open!
      [
        [-4.82, 6.72],
        [4.82, 6.72],
        [-4.82, 1.0],
        [4.82, 1.0],
      ].forEach(([px, pz]) => {
        addBox(0.28, 3.35, 0.28, px, FLOOR_2_TOP_Y + 1.68, pz, woodDarkMat, true);
      });

      // Invisible upper safety barrier above 2F railings so jumping doesn't vault off the balcony
      colliders.push(
        { minX: -5.0, maxX: -4.68, minZ: -5.0, maxZ: 6.95, minY: FLOOR_2_TOP_Y, maxY: FLOOR_2_TOP_Y + 3.2 },
        { minX: 4.68, maxX: 5.0, minZ: -5.0, maxZ: 6.95, minY: FLOOR_2_TOP_Y, maxY: FLOOR_2_TOP_Y + 3.2 },
        { minX: -5.0, maxX: 5.0, minZ: -5.0, maxZ: -4.68, minY: FLOOR_2_TOP_Y, maxY: FLOOR_2_TOP_Y + 3.2 },
        { minX: -5.0, maxX: 5.0, minZ: 6.58, maxZ: 6.95, minY: FLOOR_2_TOP_Y, maxY: FLOOR_2_TOP_Y + 3.2 },
      );

      // Upper 2F Pitched Cabin Roof covering both cabin & front balcony
      buildPitchedRoof(root, 7.05, 11.4, 13.0, 2.35, roofMat, woodDarkMat, disposables, 0.9);

      // Dim 2F lookout lantern hanging from roof beam
      const upLantern = new THREE.Mesh(new THREE.SphereGeometry(0.14, 10, 8), lanternGlowMat);
      upLantern.position.set(1.6, 6.35, 2.6);
      root.add(upLantern);
      disposables.push(upLantern.geometry);
    }

    houses.push({
      spec,
      groundY,
      cosYaw: Math.cos(spec.yaw),
      sinYaw: Math.sin(spec.yaw),
      colliders,
      lanternLights,
    });
  }

  return {
    group,
    houses,
    dispose: () => disposables.forEach((d) => d.dispose()),
  };
}

function buildPitchedRoof(
  root: THREE.Group,
  baseY: number,
  widthX: number,
  lengthZ: number,
  peakHeight: number,
  roofMat: THREE.Material,
  trimMat: THREE.Material,
  disposables: Array<{ dispose: () => void }>,
  centerZ = 0,
) {
  const halfW = widthX * 0.5;
  const halfL = lengthZ * 0.5;
  const slopeLen = Math.hypot(halfW, peakHeight) + 0.3;
  const slopeAngle = Math.atan2(peakHeight, halfW);

  [-1, 1].forEach((side) => {
    const panelGeo = new THREE.BoxGeometry(slopeLen, 0.2, lengthZ);
    const panel = new THREE.Mesh(panelGeo, roofMat);
    panel.position.set(side * halfW * 0.5, baseY + peakHeight * 0.5, centerZ);
    panel.rotation.z = -side * slopeAngle;
    panel.castShadow = true;
    panel.receiveShadow = true;
    root.add(panel);
    disposables.push(panelGeo);
  });

  // Ridge beam
  const ridgeGeo = new THREE.BoxGeometry(0.28, 0.28, lengthZ + 0.15);
  const ridge = new THREE.Mesh(ridgeGeo, trimMat);
  ridge.position.set(0, baseY + peakHeight + 0.04, centerZ);
  root.add(ridge);
  disposables.push(ridgeGeo);

  // Gable triangle timber fills front & back
  const gableShape = new THREE.Shape();
  gableShape.moveTo(-halfW + 0.4, 0);
  gableShape.lineTo(halfW - 0.4, 0);
  gableShape.lineTo(0, peakHeight - 0.12);
  gableShape.closePath();
  const gableGeo = new THREE.ExtrudeGeometry(gableShape, { depth: 0.22, bevelEnabled: false });
  [-1, 1].forEach((end) => {
    const g = new THREE.Mesh(gableGeo, trimMat);
    g.position.set(0, baseY, centerZ + end * (halfL - 0.55) - 0.11);
    root.add(g);
  });
  disposables.push(gableGeo);
}

function worldToLocal(
  house: HouseInstance,
  wx: number,
  wz: number,
): { lx: number; lz: number } {
  const dx = wx - house.spec.x;
  const dz = wz - house.spec.z;
  // Inverse rotation by yaw: local = R(-yaw) * (world - pos)
  return {
    lx: dx * house.cosYaw - dz * house.sinYaw,
    lz: dx * house.sinYaw + dz * house.cosYaw,
  };
}

function localToWorld(
  house: HouseInstance,
  lx: number,
  lz: number,
): { wx: number; wz: number } {
  return {
    wx: house.spec.x + lx * house.cosYaw + lz * house.sinYaw,
    wz: house.spec.z - lx * house.sinYaw + lz * house.cosYaw,
  };
}

/**
 * Returns the exact walkable floor height (world Y) considering forest terrain,
 * cabin 1F deck, porch entry ramp, wooden staircase, and 2F lookout balcony.
 */
export function getWalkableGroundHeight(
  houses: readonly HouseInstance[],
  wx: number,
  wy: number,
  wz: number,
): number {
  let surfaceY = groundHeightAt(wx, wz);

  for (let i = 0; i < houses.length; i++) {
    const h = houses[i];
    if (Math.abs(wx - h.spec.x) > 10 || Math.abs(wz - h.spec.z) > 10) continue;

    const { lx, lz } = worldToLocal(h, wx, wz);
    const ly = wy - h.groundY;

    // Front porch ramp (z: 4.85 .. 6.65, x: -1.9 .. 1.9)
    if (Math.abs(lx) <= 1.85 && lz >= 4.8 && lz <= 6.75 && ly < 2.2) {
      const t = THREE.MathUtils.clamp((6.65 - lz) / (6.65 - 4.95), 0, 1);
      const porchY = h.groundY + t * FLOOR_1_TOP_Y;
      surfaceY = Math.max(surfaceY, porchY);
    }

    // 1F Cabin Floor
    if (Math.abs(lx) <= HOUSE_HALF_W && Math.abs(lz) <= HOUSE_HALF_D) {
      const f1Y = h.groundY + FLOOR_1_TOP_Y;
      surfaceY = Math.max(surfaceY, f1Y);
    }

    if (h.spec.floors === 2) {
      const inStairShaft =
        lx >= STAIR_MIN_X - 0.1 &&
        lx <= STAIR_MAX_X + 0.1 &&
        lz >= STAIR_END_Z - 0.1 &&
        lz <= STAIR_START_Z + 0.15;

      if (inStairShaft) {
        const t = THREE.MathUtils.clamp(
          (STAIR_START_Z - lz) / (STAIR_START_Z - STAIR_END_Z),
          0,
          1,
        );
        const stairRelY = THREE.MathUtils.lerp(FLOOR_1_TOP_Y, FLOOR_2_TOP_Y, t);
        if (ly >= stairRelY - 1.15) {
          surfaceY = Math.max(surfaceY, h.groundY + stairRelY);
        }
      } else if (
        ly >= 2.45 &&
        Math.abs(lx) <= HOUSE_HALF_W &&
        lz >= -HOUSE_HALF_D &&
        lz <= 6.8
      ) {
        // 2F Deck + Front Lookout Balcony
        surfaceY = Math.max(surfaceY, h.groundY + FLOOR_2_TOP_Y);
      }
    }
  }

  return surfaceY;
}

/**
 * Resolves solid wall, column, and 2F balcony railing collisions in house-local space.
 */
export function resolvePlayerHouseWalls(
  houses: readonly HouseInstance[],
  pos: THREE.Vector3,
  playerRadius: number,
) {
  for (let i = 0; i < houses.length; i++) {
    const h = houses[i];
    if (Math.abs(pos.x - h.spec.x) > 10.5 || Math.abs(pos.z - h.spec.z) > 10.5) continue;

    let { lx, lz } = worldToLocal(h, pos.x, pos.z);
    const ly = pos.y - h.groundY;
    const pMinY = ly + 0.25;
    const pMaxY = ly + 1.55;
    let moved = false;

    for (let c = 0; c < h.colliders.length; c++) {
      const box = h.colliders[c];
      if (pMaxY <= box.minY || pMinY >= box.maxY) continue;

      const minX = box.minX - playerRadius;
      const maxX = box.maxX + playerRadius;
      const minZ = box.minZ - playerRadius;
      const maxZ = box.maxZ + playerRadius;

      if (lx > minX && lx < maxX && lz > minZ && lz < maxZ) {
        moved = true;
        const toLeft = lx - minX;
        const toRight = maxX - lx;
        const toBack = lz - minZ;
        const toFront = maxZ - lz;
        if (toLeft <= toRight && toLeft <= toBack && toLeft <= toFront) lx = minX;
        else if (toRight <= toBack && toRight <= toFront) lx = maxX;
        else if (toBack <= toFront) lz = minZ;
        else lz = maxZ;
      }
    }

    if (moved) {
      const world = localToWorld(h, lx, lz);
      pos.x = world.wx;
      pos.z = world.wz;
    }
  }
}

function pushLocalPointFromBox(
  lx: number,
  lz: number,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
  margin: number,
): { nx: number; nz: number; hit: boolean } {
  const eMinX = minX - margin;
  const eMaxX = maxX + margin;
  const eMinZ = minZ - margin;
  const eMaxZ = maxZ + margin;
  if (lx <= eMinX || lx >= eMaxX || lz <= eMinZ || lz >= eMaxZ) {
    return { nx: lx, nz: lz, hit: false };
  }
  const toLeft = lx - eMinX;
  const toRight = eMaxX - lx;
  const toBack = lz - eMinZ;
  const toFront = eMaxZ - lz;
  if (toLeft <= toRight && toLeft <= toBack && toLeft <= toFront) {
    return { nx: eMinX, nz: lz, hit: true };
  }
  if (toRight <= toBack && toRight <= toFront) {
    return { nx: eMaxX, nz: lz, hit: true };
  }
  if (toBack <= toFront) {
    return { nx: lx, nz: eMinZ, hit: true };
  }
  return { nx: lx, nz: eMaxZ, hit: true };
}

/**
 * Enforces solid rectangular wall hitboxes on monster body, neck, AND extending head/snout
 * so T-Rex and Spinosaurus heads never clip through any house wall!
 */
export function resolveMonsterHouseHitbox(
  houses: readonly HouseInstance[],
  rootPos: THREE.Vector3,
  heading: number,
  headForwardDist: number,
  bodyMargin: number,
  headRadius = 1.35,
) {
  const fwdX = Math.sin(heading);
  const fwdZ = Math.cos(heading);
  const minX = -5.08;
  const maxX = 5.08;
  const minZ = -5.08;
  const maxZ = 5.95;

  for (let i = 0; i < houses.length; i++) {
    const h = houses[i];
    if (Math.abs(rootPos.x - h.spec.x) > 15 || Math.abs(rootPos.z - h.spec.z) > 15) continue;

    // 1. Torso / hip rectangular hitbox
    const bLoc = worldToLocal(h, rootPos.x, rootPos.z);
    const bPush = pushLocalPointFromBox(bLoc.lx, bLoc.lz, minX, maxX, minZ, maxZ, bodyMargin);
    if (bPush.hit) {
      const bw = localToWorld(h, bPush.nx, bPush.nz);
      rootPos.x = bw.wx;
      rootPos.z = bw.wz;
    }

    // 2. Mid-neck & Head/Snout rectangular checks extending forward
    const midDist = headForwardDist * 0.52;
    const midX = rootPos.x + fwdX * midDist;
    const midZ = rootPos.z + fwdZ * midDist;
    const mLoc = worldToLocal(h, midX, midZ);
    const mPush = pushLocalPointFromBox(mLoc.lx, mLoc.lz, minX, maxX, minZ, maxZ, headRadius * 1.05);
    if (mPush.hit) {
      const mw = localToWorld(h, mPush.nx, mPush.nz);
      rootPos.x += mw.wx - midX;
      rootPos.z += mw.wz - midZ;
    }

    const hx = rootPos.x + fwdX * headForwardDist;
    const hz = rootPos.z + fwdZ * headForwardDist;
    const hLoc = worldToLocal(h, hx, hz);
    const hPush = pushLocalPointFromBox(hLoc.lx, hLoc.lz, minX, maxX, minZ, maxZ, headRadius);
    if (hPush.hit) {
      const hw = localToWorld(h, hPush.nx, hPush.nz);
      rootPos.x += hw.wx - hx;
      rootPos.z += hw.wz - hz;
    }
  }
}

/**
 * Keeps wandering dinosaurs cleanly outside cabin walls.
 */
export function resolveMonsterHouseCollision(
  houses: readonly HouseInstance[],
  pos: THREE.Vector3,
  margin: number,
) {
  for (let i = 0; i < houses.length; i++) {
    const h = houses[i];
    if (Math.abs(pos.x - h.spec.x) > 12 || Math.abs(pos.z - h.spec.z) > 12) continue;
    const loc = worldToLocal(h, pos.x, pos.z);
    const push = pushLocalPointFromBox(loc.lx, loc.lz, -5.05, 5.05, -5.05, 5.85, margin);
    if (push.hit) {
      const world = localToWorld(h, push.nx, push.nz);
      pos.x = world.wx;
      pos.z = world.wz;
    }
  }
}

/**
 * Determines whether player is on 1F (full aggro clear!), 2F (aggro preserved, lookout), or outside.
 */
export function getPlayerHouseFloorZone(
  houses: readonly HouseInstance[],
  wx: number,
  wy: number,
  wz: number,
): { zone: HouseFloorZone; houseLabel: string | null } {
  for (let i = 0; i < houses.length; i++) {
    const h = houses[i];
    if (Math.abs(wx - h.spec.x) > 10 || Math.abs(wz - h.spec.z) > 10) continue;

    const { lx, lz } = worldToLocal(h, wx, wz);
    const ly = wy - h.groundY;

    // 2F Deck or Front Balcony Lookout -> aggro stays active!
    if (
      h.spec.floors === 2 &&
      ly >= 2.55 &&
      Math.abs(lx) <= 4.95 &&
      lz >= -4.95 &&
      lz <= 6.85
    ) {
      return { zone: '2f', houseLabel: h.spec.labelKo };
    }

    // 1F Interior Shelter -> drops ALL monster aggro!
    if (Math.abs(lx) <= 4.72 && lz >= -4.72 && lz <= 4.72 && ly < 2.55) {
      return { zone: '1f', houseLabel: h.spec.labelKo };
    }
  }
  return { zone: 'outside', houseLabel: null };
}
