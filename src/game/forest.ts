import * as THREE from 'three';
import { buildForestHouses, HouseInstance } from './houses';
import { CircleObstacle, groundHeightAt, isWaterAt } from './terrain';
import {
  createBarkTextures,
  createGroundTextures,
  createHelipadTexture,
  createMistTexture,
} from './textures';
import { GAME_CONFIG, HOUSE_SPECS } from './types';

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

export interface ForestWorld {
  group: THREE.Group;
  obstacles: CircleObstacle[];
  houses: HouseInstance[];
  // Rain & ground fog
  rainLines: THREE.LineSegments;
  rainPositions: Float32Array;
  mistSprites: Array<{ sprite: THREE.Sprite; baseX: number; baseZ: number; speed: number; phase: number }>;
  // Helipad beacon & terminal
  radioTerminalPos: THREE.Vector3;
  helipadPos: THREE.Vector3;
  beaconLight: THREE.PointLight;
  beaconMesh: THREE.Mesh;
  // Rescue helicopter
  helicopter: THREE.Group;
  mainRotor: THREE.Group;
  tailRotor: THREE.Group;
  heliSearchlight: THREE.SpotLight;
  heliBeamMesh: THREE.Mesh;
  updateAtmosphere: (
    dt: number,
    elapsed: number,
    playerPos: THREE.Vector3,
    signalActive: boolean,
    heliProgress: number, // 0 = away, 1 = landed
  ) => void;
  dispose: () => void;
}

export interface ForestDetailOptions {
  rainDensityScale?: number;
  mistDensityScale?: number;
}

export function buildForestWorld(
  maxAnisotropy: number,
  detailOpts: ForestDetailOptions = {},
): ForestWorld {
  const group = new THREE.Group();
  const obstacles: CircleObstacle[] = [];
  const disposables: Array<{ dispose: () => void }> = [];
  const rng = mulberry32(20261225);

  const groundTex = createGroundTextures(maxAnisotropy);
  const barkTex = createBarkTextures(maxAnisotropy);
  const helipadTex = createHelipadTexture(maxAnisotropy);
  const mistTex = createMistTexture();
  disposables.push(
    groundTex.map,
    groundTex.bumpMap,
    groundTex.roughnessMap!,
    barkTex.map,
    barkTex.bumpMap,
    helipadTex,
    mistTex,
  );

  // 1. Massive rolling wet forest terrain extending well into horizon fog
  const terrainSize = GAME_CONFIG.TERRAIN_RADIUS * 2;
  const terrainGeo = new THREE.PlaneGeometry(terrainSize, terrainSize, 118, 118);
  terrainGeo.rotateX(-Math.PI / 2);
  const tPos = terrainGeo.attributes.position;
  for (let i = 0; i < tPos.count; i++) {
    const x = tPos.getX(i);
    const z = tPos.getZ(i);
    tPos.setY(i, groundHeightAt(x, z));
  }
  terrainGeo.computeVertexNormals();

  const terrainMat = new THREE.MeshStandardMaterial({
    map: groundTex.map,
    bumpMap: groundTex.bumpMap,
    bumpScale: 0.22,
    roughnessMap: groundTex.roughnessMap,
    roughness: 0.72,
    metalness: 0.08, // damp dark reflections from flashlight & lightning
  });
  const terrain = new THREE.Mesh(terrainGeo, terrainMat);
  terrain.receiveShadow = true;
  group.add(terrain);
  disposables.push(terrainGeo, terrainMat);

  // 2. Very dense sprawling forest of 1550 multi-part conifer/pine trees across the expanded map
  const treeCount = 1550;
  const trunkGeo = new THREE.CylinderGeometry(0.28, 0.56, 10.5, 10, 4);
  trunkGeo.translate(0, 5.1, 0);
  // Subtle organic taper & root flare
  const tkPos = trunkGeo.attributes.position;
  for (let i = 0; i < tkPos.count; i++) {
    const y = tkPos.getY(i);
    if (y < 1.2) {
      const flare = 1 + (1.2 - y) * 0.32;
      tkPos.setX(i, tkPos.getX(i) * flare);
      tkPos.setZ(i, tkPos.getZ(i) * flare);
    }
  }
  trunkGeo.computeVertexNormals();

  const trunkMat = new THREE.MeshStandardMaterial({
    map: barkTex.map,
    bumpMap: barkTex.bumpMap,
    bumpScale: 0.16,
    roughness: 0.78,
  });

  // Layered pine canopy tiers (3 stacked ruffled cones per tree -> rich silhouette!)
  const tier1Geo = new THREE.ConeGeometry(3.4, 5.6, 11, 2);
  tier1Geo.translate(0, 7.6, 0);
  const tier2Geo = new THREE.ConeGeometry(2.65, 5.0, 11, 2);
  tier2Geo.translate(0, 10.6, 0);
  const tier3Geo = new THREE.ConeGeometry(1.75, 4.4, 10, 2);
  tier3Geo.translate(0, 13.3, 0);

  const canopyMat = new THREE.MeshStandardMaterial({
    color: '#1b3022',
    roughness: 0.65,
    metalness: 0.04,
  });

  const trunkIM = new THREE.InstancedMesh(trunkGeo, trunkMat, treeCount);
  const tier1IM = new THREE.InstancedMesh(tier1Geo, canopyMat, treeCount);
  const tier2IM = new THREE.InstancedMesh(tier2Geo, canopyMat, treeCount);
  const tier3IM = new THREE.InstancedMesh(tier3Geo, canopyMat, treeCount);
  trunkIM.castShadow = true;
  trunkIM.receiveShadow = true;
  tier1IM.castShadow = true;
  tier2IM.castShadow = false;
  disposables.push(trunkGeo, tier1Geo, tier2Geo, tier3Geo, trunkMat, canopyMat);

  const dummy = new THREE.Object3D();
  const col = new THREE.Color();
  let placedTrees = 0;
  let attempts = 0;

  while (placedTrees < treeCount && attempts < 18000) {
    attempts++;
    const r = Math.sqrt(rng()) * (GAME_CONFIG.WORLD_RADIUS - 4);
    const angle = rng() * Math.PI * 2;
    const x = Math.cos(angle) * r;
    const z = Math.sin(angle) * r;

    // Keep player spawn clearing & helipad clearing open
    if (Math.hypot(x - GAME_CONFIG.PLAYER_START_X, z - GAME_CONFIG.PLAYER_START_Z) < 10) continue;
    if (Math.hypot(x - GAME_CONFIG.HELIPAD_X, z - GAME_CONFIG.HELIPAD_Z) < 16) continue;

    // Keep T-Rex initial spawn clear too
    if (Math.hypot(x - 0, z - -56) < 7) continue;

    // Keep clearings open around all 3 forest shelter houses
    let nearHouse = false;
    for (let h = 0; h < HOUSE_SPECS.length; h++) {
      if (Math.hypot(x - HOUSE_SPECS[h].x, z - HOUSE_SPECS[h].z) < 13.5) {
        nearHouse = true;
        break;
      }
    }
    if (nearHouse) continue;

    // Keep river & lake completely clear of trees
    if (isWaterAt(x, z, 0.02)) continue;

    // Tighter packing for a very dense dark forest
    let tooClose = false;
    for (let i = 0; i < obstacles.length; i++) {
      const o = obstacles[i];
      if (Math.hypot(x - o.x, z - o.z) < 3.05) {
        tooClose = true;
        break;
      }
    }
    if (tooClose) continue;

    const y = groundHeightAt(x, z);
    const sH = 0.85 + rng() * 0.72;
    const sW = 0.82 + rng() * 0.56;
    dummy.position.set(x, y - 0.15, z);
    dummy.rotation.set((rng() - 0.5) * 0.05, rng() * Math.PI * 2, (rng() - 0.5) * 0.05);
    dummy.scale.set(sW, sH, sW);
    dummy.updateMatrix();

    trunkIM.setMatrixAt(placedTrees, dummy.matrix);
    tier1IM.setMatrixAt(placedTrees, dummy.matrix);
    tier2IM.setMatrixAt(placedTrees, dummy.matrix);
    tier3IM.setMatrixAt(placedTrees, dummy.matrix);

    // Subtle organic foliage tint variation
    col.setHSL(0.36 + (rng() - 0.5) * 0.06, 0.28 + rng() * 0.12, 0.14 + rng() * 0.08);
    tier1IM.setColorAt(placedTrees, col);
    col.offsetHSL(0, 0, 0.02);
    tier2IM.setColorAt(placedTrees, col);
    col.offsetHSL(0, 0, 0.025);
    tier3IM.setColorAt(placedTrees, col);

    obstacles.push({ x, z, radius: 0.65 * sW });
    placedTrees++;
  }
  trunkIM.count = tier1IM.count = tier2IM.count = tier3IM.count = placedTrees;
  trunkIM.instanceMatrix.needsUpdate = true;
  tier1IM.instanceMatrix.needsUpdate = true;
  tier2IM.instanceMatrix.needsUpdate = true;
  tier3IM.instanceMatrix.needsUpdate = true;
  if (tier1IM.instanceColor) tier1IM.instanceColor.needsUpdate = true;
  if (tier2IM.instanceColor) tier2IM.instanceColor.needsUpdate = true;
  if (tier3IM.instanceColor) tier3IM.instanceColor.needsUpdate = true;
  trunkIM.computeBoundingSphere();
  tier1IM.computeBoundingSphere();
  tier2IM.computeBoundingSphere();
  tier3IM.computeBoundingSphere();
  group.add(trunkIM, tier1IM, tier2IM, tier3IM);

  // 3. Wet mossy boulders (InstancedMesh)
  const rockCount = 185;
  const rockGeo = new THREE.DodecahedronGeometry(1.3, 1);
  const rockMat = new THREE.MeshStandardMaterial({
    color: '#2d3336',
    roughness: 0.55,
    metalness: 0.1,
  });
  const rockIM = new THREE.InstancedMesh(rockGeo, rockMat, rockCount);
  rockIM.castShadow = true;
  rockIM.receiveShadow = true;
  disposables.push(rockGeo, rockMat);

  let placedRocks = 0;
  for (let i = 0; i < 950 && placedRocks < rockCount; i++) {
    const r = 14 + Math.sqrt(rng()) * (GAME_CONFIG.WORLD_RADIUS - 18);
    const a = rng() * Math.PI * 2;
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    if (Math.hypot(x - GAME_CONFIG.HELIPAD_X, z - GAME_CONFIG.HELIPAD_Z) < 15) continue;
    let nearHouse = false;
    for (let h = 0; h < HOUSE_SPECS.length; h++) {
      if (Math.hypot(x - HOUSE_SPECS[h].x, z - HOUSE_SPECS[h].z) < 12) {
        nearHouse = true;
        break;
      }
    }
    if (nearHouse) continue;
    if (isWaterAt(x, z, 0.04)) continue;
    const y = groundHeightAt(x, z);
    const sx = 0.7 + rng() * 1.9;
    const sy = 0.5 + rng() * 1.05;
    const sz = 0.7 + rng() * 1.9;
    dummy.position.set(x, y + sy * 0.18, z);
    dummy.rotation.set(rng() * 0.4, rng() * Math.PI * 2, rng() * 0.4);
    dummy.scale.set(sx, sy, sz);
    dummy.updateMatrix();
    rockIM.setMatrixAt(placedRocks, dummy.matrix);
    col.setScalar(0.75 + rng() * 0.4);
    rockIM.setColorAt(placedRocks, col);
    if (Math.max(sx, sz) > 1.15) {
      obstacles.push({
        x,
        z,
        radius: Math.max(sx, sz) * 0.85,
        baseY: y,
        height: sy * 1.12,
        jumpable: true,
      });
    }
    placedRocks++;
  }
  rockIM.count = placedRocks;
  rockIM.instanceMatrix.needsUpdate = true;
  if (rockIM.instanceColor) rockIM.instanceColor.needsUpdate = true;
  rockIM.computeBoundingSphere();
  group.add(rockIM);

  // 4. Undergrowth ferns & grass clumps for lush forest floor depth
  const fernCount = 720;
  const fernGeo = new THREE.ConeGeometry(0.95, 1.05, 5, 1, true);
  fernGeo.rotateX(Math.PI); // flared inverted cup of fronds
  fernGeo.translate(0, 0.35, 0);
  const fernMat = new THREE.MeshStandardMaterial({
    color: '#254224',
    roughness: 0.52,
    side: THREE.DoubleSide,
  });
  const fernIM = new THREE.InstancedMesh(fernGeo, fernMat, fernCount);
  disposables.push(fernGeo, fernMat);
  let placedFerns = 0;
  for (let i = 0; i < fernCount * 2 && placedFerns < fernCount; i++) {
    const r = 6 + Math.sqrt(rng()) * (GAME_CONFIG.WORLD_RADIUS - 10);
    const a = rng() * Math.PI * 2;
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    if (Math.hypot(x - GAME_CONFIG.HELIPAD_X, z - GAME_CONFIG.HELIPAD_Z) < 11) continue;
    if (isWaterAt(x, z, 0.04)) continue;
    let nearHouse = false;
    for (let h = 0; h < HOUSE_SPECS.length; h++) {
      if (Math.hypot(x - HOUSE_SPECS[h].x, z - HOUSE_SPECS[h].z) < 9) {
        nearHouse = true;
        break;
      }
    }
    if (nearHouse) continue;
    const s = 0.65 + rng() * 1.1;
    dummy.position.set(x, groundHeightAt(x, z), z);
    dummy.rotation.set(0, rng() * Math.PI * 2, 0);
    dummy.scale.set(s, s * (0.7 + rng() * 0.5), s);
    dummy.updateMatrix();
    fernIM.setMatrixAt(placedFerns, dummy.matrix);
    col.setHSL(0.32 + (rng() - 0.5) * 0.05, 0.36, 0.16 + rng() * 0.1);
    fernIM.setColorAt(placedFerns, col);
    placedFerns++;
  }
  fernIM.count = placedFerns;
  fernIM.instanceMatrix.needsUpdate = true;
  if (fernIM.instanceColor) fernIM.instanceColor.needsUpdate = true;
  fernIM.computeBoundingSphere();
  group.add(fernIM);

  // 4b. Jumpable Rustic Wooden Fences around clearings, riverside trails & house yards
  const fenceCount = 68;
  const fencePostGeo = new THREE.BoxGeometry(0.18, 1.08, 0.18);
  fencePostGeo.translate(0, 0.54, 0);
  const fenceRailGeo = new THREE.BoxGeometry(3.2, 0.14, 0.1);
  const fenceMat = new THREE.MeshStandardMaterial({
    color: '#463222',
    roughness: 0.85,
    metalness: 0.04,
  });
  const fencePostIM = new THREE.InstancedMesh(fencePostGeo, fenceMat, fenceCount * 2);
  const fenceTopRailIM = new THREE.InstancedMesh(fenceRailGeo, fenceMat, fenceCount);
  const fenceBotRailIM = new THREE.InstancedMesh(fenceRailGeo, fenceMat, fenceCount);
  disposables.push(fencePostGeo, fenceRailGeo, fenceMat);

  let placedFences = 0;
  for (let i = 0; i < 320 && placedFences < fenceCount; i++) {
    const r = 16 + rng() * (GAME_CONFIG.WORLD_RADIUS - 32);
    const a = rng() * Math.PI * 2;
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    if (isWaterAt(x, z, 0.05)) continue;
    if (Math.hypot(x - GAME_CONFIG.HELIPAD_X, z - GAME_CONFIG.HELIPAD_Z) < 16) continue;
    let skipFence = false;
    for (let h = 0; h < HOUSE_SPECS.length; h++) {
      const dh = Math.hypot(x - HOUSE_SPECS[h].x, z - HOUSE_SPECS[h].z);
      if (dh < 10.2) {
        skipFence = true;
        break;
      }
    }
    if (skipFence) continue;

    const yaw = rng() * Math.PI;
    const gy = groundHeightAt(x, z);
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);

    // Two posts + 2 horizontal rails per 3.2m jumpable fence segment (height = 1.05m)
    [-1.45, 1.45].forEach((off, pIdx) => {
      const px = x + off * cosY;
      const pz = z - off * sinY;
      dummy.position.set(px, groundHeightAt(px, pz) - 0.06, pz);
      dummy.rotation.set(0, yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      fencePostIM.setMatrixAt(placedFences * 2 + pIdx, dummy.matrix);
    });

    dummy.position.set(x, gy + 0.88, z);
    dummy.rotation.set(0, yaw, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    fenceTopRailIM.setMatrixAt(placedFences, dummy.matrix);

    dummy.position.set(x, gy + 0.45, z);
    dummy.updateMatrix();
    fenceBotRailIM.setMatrixAt(placedFences, dummy.matrix);

    // Register 3 overlapping jumpable circles along the 3.2m fence span
    [-1.05, 0, 1.05].forEach((off) => {
      const cx = x + off * cosY;
      const cz = z - off * sinY;
      obstacles.push({
        x: cx,
        z: cz,
        radius: 0.45,
        baseY: groundHeightAt(cx, cz),
        height: 1.04,
        jumpable: true,
      });
    });
    placedFences++;
  }
  fencePostIM.count = placedFences * 2;
  fenceTopRailIM.count = placedFences;
  fenceBotRailIM.count = placedFences;
  fencePostIM.instanceMatrix.needsUpdate = true;
  fenceTopRailIM.instanceMatrix.needsUpdate = true;
  fenceBotRailIM.instanceMatrix.needsUpdate = true;
  fencePostIM.computeBoundingSphere();
  fenceTopRailIM.computeBoundingSphere();
  fenceBotRailIM.computeBoundingSphere();
  group.add(fencePostIM, fenceTopRailIM, fenceBotRailIM);

  // 4c. Dark Reflective River & Lake Water Surface Plane
  const waterGeo = new THREE.PlaneGeometry(540, 210, 48, 24);
  waterGeo.rotateX(-Math.PI / 2);
  const waterMat = new THREE.MeshPhysicalMaterial({
    color: '#0c2930',
    roughness: 0.14,
    metalness: 0.12,
    clearcoat: 0.92,
    clearcoatRoughness: 0.1,
    transparent: true,
    opacity: 0.78,
  });
  const waterMesh = new THREE.Mesh(waterGeo, waterMat);
  waterMesh.position.set(0, GAME_CONFIG.WATER_LEVEL, -75);
  waterMesh.receiveShadow = true;
  group.add(waterMesh);
  disposables.push(waterGeo, waterMat);

  // 5. Helipad clearing, painted concrete pad, radio beacon tower & extraction terminal
  const helipadPos = new THREE.Vector3(
    GAME_CONFIG.HELIPAD_X,
    groundHeightAt(GAME_CONFIG.HELIPAD_X, GAME_CONFIG.HELIPAD_Z),
    GAME_CONFIG.HELIPAD_Z,
  );
  const padGeo = new THREE.CylinderGeometry(8.5, 8.8, 0.24, 36);
  const padMat = new THREE.MeshStandardMaterial({
    map: helipadTex,
    roughness: 0.42, // wet concrete gleam!
    metalness: 0.15,
  });
  const padMesh = new THREE.Mesh(padGeo, padMat);
  padMesh.position.set(helipadPos.x, helipadPos.y + 0.05, helipadPos.z);
  padMesh.receiveShadow = true;
  group.add(padMesh);
  disposables.push(padGeo, padMat);

  // Corner amber aviation marker lights around helipad
  const cornerGeo = new THREE.SphereGeometry(0.18, 12, 10);
  const cornerMat = new THREE.MeshBasicMaterial({ color: 0xffaa33 });
  disposables.push(cornerGeo, cornerMat);
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const cm = new THREE.Mesh(cornerGeo, cornerMat);
    cm.position.set(
      helipadPos.x + Math.cos(a) * 8.1,
      helipadPos.y + 0.32,
      helipadPos.z + Math.sin(a) * 8.1,
    );
    group.add(cm);
  }

  // Radio Distress Tower next to helipad
  const radioTerminalPos = new THREE.Vector3(helipadPos.x - 9.8, helipadPos.y, helipadPos.z + 3.2);
  const towerGroup = new THREE.Group();
  towerGroup.position.copy(radioTerminalPos);
  group.add(towerGroup);

  const metalDark = new THREE.MeshStandardMaterial({
    color: '#2e353d',
    roughness: 0.4,
    metalness: 0.8,
  });
  const crateMat = new THREE.MeshStandardMaterial({
    color: '#3f4c3a',
    roughness: 0.65,
    metalness: 0.15,
  });
  const screenMat = new THREE.MeshBasicMaterial({ color: 0x39e5b6 });
  disposables.push(metalDark, crateMat, screenMat);

  // Terminal desk & illuminated radio panel
  const consoleBase = new THREE.Mesh(new THREE.BoxGeometry(1.4, 1.15, 0.85), metalDark);
  consoleBase.position.y = 0.57;
  consoleBase.castShadow = true;
  towerGroup.add(consoleBase);

  const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.76, 0.38), screenMat);
  screen.position.set(0, 1.24, 0.34);
  screen.rotation.x = -0.45;
  towerGroup.add(screen);

  const crate = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.8, 0.9), crateMat);
  crate.position.set(-1.35, 0.4, -0.35);
  crate.castShadow = true;
  towerGroup.add(crate);

  // Tall steel mast + blinking red aviation beacon
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.24, 12.5, 10), metalDark);
  mast.position.set(0.0, 6.25, -0.6);
  mast.castShadow = true;
  towerGroup.add(mast);

  const dish = new THREE.Mesh(new THREE.ConeGeometry(0.8, 0.4, 16, 1, true), metalDark);
  dish.position.set(0, 9.8, -0.2);
  dish.rotation.x = Math.PI * 0.42;
  towerGroup.add(dish);

  const beaconMesh = new THREE.Mesh(
    new THREE.SphereGeometry(0.28, 16, 12),
    new THREE.MeshBasicMaterial({ color: 0xff3b3b }),
  );
  beaconMesh.position.set(0, 12.6, -0.6);
  towerGroup.add(beaconMesh);
  disposables.push(beaconMesh.material as THREE.Material);

  const beaconLight = new THREE.PointLight(0xff4433, 4.5, 34, 1.6);
  beaconLight.position.set(0, 12.6, -0.6);
  towerGroup.add(beaconLight);

  // Gentle warm work light on the radio console so it's readable in the rainy dark
  const consoleLight = new THREE.PointLight(0x66e6c8, 1.8, 12, 1.8);
  consoleLight.position.set(0, 1.75, 0.7);
  towerGroup.add(consoleLight);

  obstacles.push({ x: radioTerminalPos.x, z: radioTerminalPos.z, radius: 1.15 });

  // 6. Drifting low ground mist sprites around the forest for thick horror atmosphere
  const mistSprites: Array<{
    sprite: THREE.Sprite;
    baseX: number;
    baseZ: number;
    speed: number;
    phase: number;
  }> = [];
  const totalMist = Math.max(14, Math.round(48 * (detailOpts.mistDensityScale ?? 1)));
  for (let i = 0; i < totalMist; i++) {
    const smat = new THREE.SpriteMaterial({
      map: mistTex,
      transparent: true,
      opacity: 0.19 + rng() * 0.14,
      depthWrite: false,
      color: 0x7c97a8,
    });
    disposables.push(smat);
    const sp = new THREE.Sprite(smat);
    const a = rng() * Math.PI * 2;
    const r = 10 + Math.sqrt(rng()) * 115;
    const bx = Math.cos(a) * r;
    const bz = Math.sin(a) * r;
    const sc = 18 + rng() * 20;
    sp.scale.set(sc, sc * 0.42, 1);
    sp.position.set(bx, groundHeightAt(bx, bz) + 2.4 + rng() * 2.2, bz);
    group.add(sp);
    mistSprites.push({
      sprite: sp,
      baseX: bx,
      baseZ: bz,
      speed: 0.18 + rng() * 0.25,
      phase: rng() * Math.PI * 2,
    });
  }

  // 7. Heavy rain streak particle system following the player camera smoothly!
  const rainCount = Math.max(900, Math.round(3200 * (detailOpts.rainDensityScale ?? 1)));
  const rainPositions = new Float32Array(rainCount * 6); // 2 verts per streak
  for (let i = 0; i < rainCount; i++) {
    const rx = (Math.random() - 0.5) * 64;
    const ry = Math.random() * 28;
    const rz = (Math.random() - 0.5) * 64;
    const len = 0.72 + Math.random() * 0.55;
    rainPositions[i * 6] = rx;
    rainPositions[i * 6 + 1] = ry;
    rainPositions[i * 6 + 2] = rz;
    rainPositions[i * 6 + 3] = rx - 0.08;
    rainPositions[i * 6 + 4] = ry - len;
    rainPositions[i * 6 + 5] = rz - 0.05;
  }
  const rainGeo = new THREE.BufferGeometry();
  rainGeo.setAttribute('position', new THREE.BufferAttribute(rainPositions, 3));
  const rainMat = new THREE.LineBasicMaterial({
    color: 0xa6c4d8,
    transparent: true,
    opacity: 0.44,
    depthWrite: false,
  });
  const rainLines = new THREE.LineSegments(rainGeo, rainMat);
  rainLines.frustumCulled = false;
  group.add(rainLines);
  disposables.push(rainGeo, rainMat);

  // 8. Detailed multi-part Rescue Helicopter
  const heli = buildRescueHelicopter(disposables);
  heli.group.visible = false;
  group.add(heli.group);

  // 9. Three Forest Houses (two 2-story lookout cabins + one 1-story safe shelter)
  const builtHouses = buildForestHouses();
  group.add(builtHouses.group);

  return {
    group,
    obstacles,
    houses: builtHouses.houses,
    rainLines,
    rainPositions,
    mistSprites,
    radioTerminalPos,
    helipadPos,
    beaconLight,
    beaconMesh,
    helicopter: heli.group,
    mainRotor: heli.mainRotor,
    tailRotor: heli.tailRotor,
    heliSearchlight: heli.searchlight,
    heliBeamMesh: heli.beamMesh,
    updateAtmosphere(dt, elapsed, playerPos, signalActive, heliProgress) {
      // Shift rain volume centered on player
      const arr = rainPositions;
      const fallSpeed = 30 * dt;
      for (let i = 0; i < rainCount; i++) {
        const idx = i * 6;
        let x = arr[idx];
        let y = arr[idx + 1] - fallSpeed;
        let z = arr[idx + 2];
        if (y < -2) {
          y = 26 + Math.random() * 4;
          x = (Math.random() - 0.5) * 64;
          z = (Math.random() - 0.5) * 64;
        }
        const len = 0.85;
        arr[idx] = x;
        arr[idx + 1] = y;
        arr[idx + 2] = z;
        arr[idx + 3] = x - 0.1;
        arr[idx + 4] = y - len;
        arr[idx + 5] = z - 0.06;
      }
      rainLines.position.set(playerPos.x, playerPos.y, playerPos.z);
      rainGeo.attributes.position.needsUpdate = true;

      // Drifting low forest mist
      for (const m of mistSprites) {
        m.sprite.position.x = m.baseX + Math.sin(elapsed * m.speed + m.phase) * 5.2;
        m.sprite.position.z = m.baseZ + Math.cos(elapsed * m.speed * 0.8 + m.phase) * 4.5;
      }

      // Flashing red/amber beacon atop radio tower (faster urgent blink once signal sent!)
      const blinkRate = signalActive ? 7.5 : 2.2;
      const blinkOn = Math.sin(elapsed * blinkRate) > 0;
      beaconLight.intensity = blinkOn ? (signalActive ? 9.5 : 4.5) : 0.6;
      (beaconMesh.material as THREE.MeshBasicMaterial).color.setHex(
        signalActive ? (blinkOn ? 0x52ffaa : 0x19553a) : blinkOn ? 0xff3b3b : 0x551212,
      );

      // Rescue Helicopter inbound descent choreography
      if (heliProgress > 0.001) {
        heli.group.visible = true;
        heli.mainRotor.rotation.y += dt * 26;
        heli.tailRotor.rotation.x += dt * 34;

        // Smooth curved descent from distant ridge onto helipad
        const p = Math.min(1, heliProgress);
        const eased = 1 - Math.pow(1 - p, 2.4);
        const startX = helipadPos.x + 110;
        const startZ = helipadPos.z - 120;
        const startY = helipadPos.y + 62;
        heli.group.position.set(
          THREE.MathUtils.lerp(startX, helipadPos.x, eased),
          THREE.MathUtils.lerp(startY, helipadPos.y + 1.15, eased),
          THREE.MathUtils.lerp(startZ, helipadPos.z, eased),
        );
        // Hover pitch settles smoothly to level on touchdown
        heli.group.rotation.y = Math.atan2(helipadPos.x - startX, helipadPos.z - startZ) + 0.35;
        heli.group.rotation.x = (1 - eased) * 0.14;
        heli.group.rotation.z = Math.sin(elapsed * 1.4) * 0.04 * (1 - eased);
        heli.searchlight.intensity = 180;
        heli.beamMesh.visible = true;
      } else {
        heli.group.visible = false;
      }
    },
    dispose() {
      builtHouses.dispose();
      disposables.forEach((d) => d.dispose());
    },
  };
}

function buildRescueHelicopter(disposables: Array<{ dispose: () => void }>) {
  const group = new THREE.Group();

  const bodyMat = new THREE.MeshPhysicalMaterial({
    color: '#c94a28', // high-visibility rescue orange-red
    roughness: 0.34,
    metalness: 0.25,
    clearcoat: 0.65,
  });
  const darkMetal = new THREE.MeshStandardMaterial({
    color: '#1b2026',
    roughness: 0.42,
    metalness: 0.85,
  });
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: '#7da5b8',
    roughness: 0.12,
    metalness: 0.15,
    transparent: true,
    opacity: 0.72,
    clearcoat: 1.0,
  });
  disposables.push(bodyMat, darkMetal, glassMat);

  // Main fuselage
  const fuselageGeo = new THREE.SphereGeometry(1.65, 22, 16);
  fuselageGeo.scale(0.95, 0.85, 2.1);
  const fuselage = new THREE.Mesh(fuselageGeo, bodyMat);
  fuselage.position.y = 1.5;
  fuselage.castShadow = true;
  group.add(fuselage);

  // Nose cockpit glass canopy
  const cockpitGeo = new THREE.SphereGeometry(1.25, 18, 14);
  cockpitGeo.scale(0.95, 0.78, 1.0);
  const cockpit = new THREE.Mesh(cockpitGeo, glassMat);
  cockpit.position.set(0, 1.58, 1.85);
  group.add(cockpit);

  // Tail boom & stabilizer fin
  const boomGeo = new THREE.CylinderGeometry(0.24, 0.48, 5.2, 14);
  boomGeo.rotateX(Math.PI / 2);
  const boom = new THREE.Mesh(boomGeo, bodyMat);
  boom.position.set(0, 1.75, -3.8);
  group.add(boom);

  const fin = new THREE.Mesh(new THREE.BoxGeometry(0.18, 1.8, 0.9), bodyMat);
  fin.position.set(0, 2.45, -6.2);
  fin.rotation.x = -0.25;
  group.add(fin);

  // Landing skids
  [-1.25, 1.25].forEach((sx) => {
    const skid = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 4.4, 10), darkMetal);
    skid.rotation.x = Math.PI / 2;
    skid.position.set(sx, 0.12, 0.2);
    group.add(skid);

    [-0.9, 1.2].forEach((sz) => {
      const strut = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 1.35, 8), darkMetal);
      strut.position.set(sx * 0.85, 0.72, sz);
      strut.rotation.z = sx > 0 ? 0.3 : -0.3;
      group.add(strut);
    });
  });

  // Main spinning 4-blade rotor
  const mainRotor = new THREE.Group();
  mainRotor.position.set(0, 3.18, 0.25);
  group.add(mainRotor);
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.22, 0.65, 12), darkMetal);
  mast.position.y = -0.3;
  mainRotor.add(mast);
  for (let i = 0; i < 4; i++) {
    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.04, 5.4), darkMetal);
    blade.rotation.y = (i * Math.PI) / 2;
    blade.position.set(Math.sin((i * Math.PI) / 2) * 2.5, 0, Math.cos((i * Math.PI) / 2) * 2.5);
    mainRotor.add(blade);
  }

  // Tail rotor
  const tailRotor = new THREE.Group();
  tailRotor.position.set(0.28, 2.75, -6.25);
  group.add(tailRotor);
  for (let i = 0; i < 2; i++) {
    const tb = new THREE.Mesh(new THREE.BoxGeometry(0.04, 1.45, 0.14), darkMetal);
    tb.rotation.x = (i * Math.PI) / 2;
    tailRotor.add(tb);
  }

  // Bright sweeping downward searchlight + misty cone beam
  const searchlight = new THREE.SpotLight(0xfff4d6, 0, 95, Math.PI * 0.2, 0.5, 1.3);
  searchlight.position.set(0, 0.6, 2.2);
  searchlight.target.position.set(0, -24, 6);
  group.add(searchlight, searchlight.target);

  const beamGeo = new THREE.ConeGeometry(8.5, 28, 24, 1, true);
  beamGeo.translate(0, -14, 0);
  const beamMat = new THREE.MeshBasicMaterial({
    color: 0xdff2ff,
    transparent: true,
    opacity: 0.12,
    side: THREE.DoubleSide,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const beamMesh = new THREE.Mesh(beamGeo, beamMat);
  beamMesh.position.set(0, 0.6, 2.2);
  beamMesh.rotation.x = 0.22;
  beamMesh.visible = false;
  group.add(beamMesh);

  disposables.push(fuselageGeo, cockpitGeo, boomGeo, beamGeo, beamMat);

  return { group, mainRotor, tailRotor, searchlight, beamMesh };
}
