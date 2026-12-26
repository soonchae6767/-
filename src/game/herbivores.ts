import * as THREE from 'three';
import { buildCurvedCone, buildOrganicLoft } from './geometryUtils';
import {
  addRectAvoidForceXZ,
  DINO_HITBOXES,
  getRotatedHalfExtents,
  PLAYER_HITBOX,
  RectBox,
  rectsOverlapXZ,
} from './hitbox';
import { HouseInstance, resolveMonsterHouseCollision } from './houses';
import { CircleObstacle, groundHeightAt, waterDepthAt } from './terrain';
import { MaterialTextureSet } from './textures';
import { DinoSpecies, GAME_CONFIG, HOUSE_SPECS } from './types';
import {
  BodySide,
  chooseHitZoneAndSide,
  createDefaultWoundState,
  createSeveredStumpMesh,
  createSlashWoundMesh,
  createWoundMaterials,
  DinoWoundState,
  HitZone,
} from './wounds';

export interface DinoWoundRig {
  leftArmWound: THREE.Group;
  rightArmWound: THREE.Group;
  leftArmStump: THREE.Group;
  rightArmStump: THREE.Group;
  leftLegWound: THREE.Group;
  rightLegWound: THREE.Group;
  leftLegStump: THREE.Group;
  rightLegStump: THREE.Group;
  backWound: THREE.Group;
  backSevereWound: THREE.Group;
  tailWound: THREE.Group;
  tailStump: THREE.Group;
  jawWound: THREE.Group;
  jawStump: THREE.Group;
  leftArmDistal: THREE.Group;
  rightArmDistal: THREE.Group;
  leftLegDistal: THREE.Group;
  rightLegDistal: THREE.Group;
}

export interface HerbivoreInstance {
  id: number;
  species: DinoSpecies;
  labelKo: string;
  isSampleTarget: boolean;
  isCarnivore: boolean;
  root: THREE.Group;
  collected: boolean;
  beingSampled: boolean;
  startledTimer: number;
  position: THREE.Vector3;
  interactRadius: number;
  beaconLight: THREE.PointLight | null;
  markerRing: THREE.Mesh | null;
  neckPivot: THREE.Group;
  headPivot: THREE.Group;
  jawPivot: THREE.Group;
  tailPivot: THREE.Group;
  tailTipPivot: THREE.Group;
  bodyPivot: THREE.Group;
  legPivots: THREE.Group[]; // [0..1] front or L/R hind; quadrupeds have 4, bipeds have 2
  legKneePivots: THREE.Group[];
  armPivots: THREE.Group[];
  wounds: DinoWoundState;
  woundRig: DinoWoundRig;
  phase: number;
  // Autonomous roaming & dinosaur combat state
  heading: number;
  walkPhase: number;
  wanderTarget: THREE.Vector3;
  wanderTimer: number;
  hp: number;
  maxHp: number;
  attackPower: number;
  combatCooldown: number;
  knockoutTimer: number;
  lungeTimer: number;
  biteTimer: number;
  dodgeTimer: number;
  dodgeDir: number;
  recoilTimer: number;
  recoilSide: number;
  fightStyle: number;
  knockVelX: number;
  knockVelZ: number;
  hitbox: RectBox;
}

const SPECIES_LABELS: Record<DinoSpecies, string> = {
  brachiosaurus: '브라키오사우루스',
  triceratops: '트리케라톱스',
  parasaurolophus: '파라사우롤로푸스',
  therizinosaurus: '테리지노사우루스',
  pachycephalosaurus: '파키케팔로사우루스',
  stegosaurus: '스테고사우루스',
  ankylosaurus: '안킬로사우루스',
  allosaurus: '알로사우루스',
  raptor: '벨로시랩터',
  carnotaurus: '카르노타우루스',
  giganotosaurus: '기가노토사우루스',
  dilophosaurus: '딜로포사우루스',
  baryonyx: '바리오닉스',
};

const CARNIVORE_SPECIES = new Set<DinoSpecies>([
  'allosaurus',
  'raptor',
  'carnotaurus',
  'giganotosaurus',
  'dilophosaurus',
  'baryonyx',
]);

export interface DinoEcosystemContext {
  dt: number;
  elapsed: number;
  obstacles: CircleObstacle[];
  houses?: readonly HouseInstance[];
  trexPos: THREE.Vector3;
  trexChasingPlayer: boolean;
  playerPos: THREE.Vector3;
  playerSafe1F?: boolean;
  onTrexFightStrike: (targetX: number, targetZ: number, heavyRecoil: boolean) => void;
  onFightHit: (distanceToPlayer: number, isHeavy: boolean) => void;
  onWildCarnivoreBitePlayer?: (damage: number, speciesLabel: string) => void;
  onBloodBurst?: (x: number, y: number, z: number, count: number, size: number) => void;
  onBloodPuddle?: (x: number, z: number, radius: number) => void;
}

interface SpeciesBuildAnchors {
  headOffset: THREE.Vector3;
  eyeX: number;
  eyeY: number;
  eyeZ: number;
  snoutLen: number;
  snoutWid: number;
  backY: number;
  backZ: number;
  backWidth: number;
  tailBreakZ: number;
  tailRadius: number;
  isQuadruped: boolean;
}

const _tmpWoundPos = new THREE.Vector3();
const _hExt = { hx: 1.0, hz: 1.8 };
const _oExt = { hx: 1.0, hz: 1.8 };
const _tmpAvoidDir = new THREE.Vector3();

function fillVertexCol(geo: THREE.BufferGeometry, col: THREE.Color) {
  const count = geo.attributes.position.count;
  const arr = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    arr[i * 3] = col.r;
    arr[i * 3 + 1] = col.g;
    arr[i * 3 + 2] = col.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
}

function createBeveledStegoPlateGeo(): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(-0.2, 0);
  shape.lineTo(-0.34, 0.36);
  shape.lineTo(-0.04, 0.88);
  shape.lineTo(0.3, 0.42);
  shape.lineTo(0.18, 0);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.06,
    bevelEnabled: true,
    bevelThickness: 0.025,
    bevelSize: 0.025,
    bevelSegments: 2,
  });
  geo.center();
  geo.rotateY(Math.PI / 2);
  return geo;
}

function buildSegmentedLeg(
  parent: THREE.Group,
  x: number,
  topY: number,
  z: number,
  totalDrop: number,
  upperRx: number,
  midRx: number,
  footRx: number,
  kneeForwardZ: number,
  dorsal: THREE.Color,
  lateral: THREE.Color,
  ventral: THREE.Color,
  skinMat: THREE.Material,
  hornMat: THREE.Material,
  isPredator: boolean,
  hasSickleClaw = false,
): { hip: THREE.Group; knee: THREE.Group } {
  const hip = new THREE.Group();
  hip.position.set(x, topY, z);
  parent.add(hip);

  const upperDrop = totalDrop * 0.5;
  const lowerDrop = totalDrop - upperDrop;

  const thighGeo = buildOrganicLoft({
    sections: [
      { center: new THREE.Vector3(0, 0.08, 0), rx: upperRx, ryTop: upperRx * 1.15, ryBot: upperRx * 0.95 },
      { center: new THREE.Vector3(0, -upperDrop * 0.5, kneeForwardZ * 0.45), rx: upperRx * 0.86, ryTop: upperRx * 0.9, ryBot: upperRx * 0.82 },
      { center: new THREE.Vector3(0, -upperDrop, kneeForwardZ), rx: midRx, ryTop: midRx * 1.05, ryBot: midRx * 0.95 },
    ],
    radialSegments: 14,
    curveSubdivisions: 10,
    defaultDorsal: dorsal,
    defaultLateral: lateral,
    defaultVentral: ventral,
  });
  hip.add(new THREE.Mesh(thighGeo, skinMat));

  const knee = new THREE.Group();
  knee.position.set(0, -upperDrop, kneeForwardZ);
  hip.add(knee);

  const ankleBackZ = isPredator ? -kneeForwardZ * 1.25 : -kneeForwardZ * 0.35;
  const shinGeo = buildOrganicLoft({
    sections: [
      { center: new THREE.Vector3(0, 0.04, 0), rx: midRx * 0.95, ryTop: midRx, ryBot: midRx * 0.9 },
      { center: new THREE.Vector3(0, -lowerDrop * 0.58, ankleBackZ), rx: midRx * 0.68, ryTop: midRx * 0.7, ryBot: midRx * 0.66 },
      { center: new THREE.Vector3(0, -lowerDrop + 0.06, 0.06), rx: footRx, ryTop: footRx * 0.65, ryBot: footRx * 0.55 },
    ],
    radialSegments: 12,
    curveSubdivisions: 10,
    defaultDorsal: lateral,
    defaultLateral: lateral,
    defaultVentral: ventral,
  });
  knee.add(new THREE.Mesh(shinGeo, skinMat));

  // Detailed splayed 3-toed foot or heavy hoof pad with keratin talons
  const toeGeo = buildCurvedCone(footRx * 0.24, footRx * 1.2, 0.06, 6, 4);
  const spread = isPredator ? [-0.28, 0, 0.28] : [-0.22, 0, 0.22];
  spread.forEach((ang, idx) => {
    const claw = new THREE.Mesh(toeGeo, hornMat);
    claw.position.set(Math.sin(ang) * footRx * 0.78, -lowerDrop + 0.09, footRx * 0.75);
    claw.rotation.set(Math.PI * 0.52, ang * 0.8, 0);
    if (hasSickleClaw && idx === 0) {
      claw.scale.set(1.25, 1.5, 1.25);
      claw.rotation.x = Math.PI * 0.26; // raised raptor sickle claw!
      claw.position.y += 0.1;
    }
    knee.add(claw);
  });

  return { hip, knee };
}

function buildArticulatedBipedArm(
  parent: THREE.Group,
  side: 1 | -1,
  shoulderX: number,
  shoulderY: number,
  shoulderZ: number,
  upperLen: number,
  lowerLen: number,
  thickness: number,
  clawLen: number,
  dorsal: THREE.Color,
  lateral: THREE.Color,
  ventral: THREE.Color,
  skinMat: THREE.Material,
  hornMat: THREE.Material,
  featherPlumeMat?: THREE.Material,
): { shoulder: THREE.Group; distal: THREE.Group } {
  const shoulder = new THREE.Group();
  shoulder.position.set(side * shoulderX, shoulderY, shoulderZ);
  parent.add(shoulder);

  const upperGeo = buildOrganicLoft({
    sections: [
      { center: new THREE.Vector3(0, 0, 0), rx: thickness, ryTop: thickness * 1.08, ryBot: thickness },
      { center: new THREE.Vector3(side * thickness * 0.3, -upperLen, -upperLen * 0.18), rx: thickness * 0.76, ryTop: thickness * 0.78, ryBot: thickness * 0.74 },
    ],
    radialSegments: 10,
    curveSubdivisions: 6,
    defaultDorsal: dorsal,
    defaultLateral: lateral,
    defaultVentral: ventral,
  });
  shoulder.add(new THREE.Mesh(upperGeo, skinMat));

  const distal = new THREE.Group();
  distal.position.set(side * thickness * 0.3, -upperLen, -upperLen * 0.18);
  shoulder.add(distal);

  const lowerGeo = buildOrganicLoft({
    sections: [
      { center: new THREE.Vector3(0, 0, 0), rx: thickness * 0.76, ryTop: thickness * 0.76, ryBot: thickness * 0.72 },
      { center: new THREE.Vector3(0, -lowerLen, lowerLen * 0.75), rx: thickness * 0.56, ryTop: thickness * 0.56, ryBot: thickness * 0.52 },
    ],
    radialSegments: 10,
    curveSubdivisions: 6,
    defaultDorsal: lateral,
    defaultLateral: lateral,
    defaultVentral: ventral,
  });
  distal.add(new THREE.Mesh(lowerGeo, skinMat));

  if (featherPlumeMat) {
    const wingGeo = new THREE.BoxGeometry(thickness * 0.35, lowerLen * 0.9, lowerLen * 0.65);
    const wing = new THREE.Mesh(wingGeo, featherPlumeMat);
    wing.position.set(side * thickness * 0.15, -lowerLen * 0.45, lowerLen * 0.1);
    wing.rotation.x = 0.65;
    distal.add(wing);
  }

  const clawGeo = buildCurvedCone(thickness * 0.24, clawLen, clawLen * 0.22, 6, 5);
  [-thickness * 0.42, 0, thickness * 0.42].forEach((cx, idx) => {
    const cl = new THREE.Mesh(clawGeo, hornMat);
    cl.position.set(cx, -lowerLen + 0.02, lowerLen * 0.75);
    cl.rotation.x = Math.PI * 0.74;
    if (idx === 1) cl.scale.setScalar(1.2);
    distal.add(cl);
  });

  return { shoulder, distal };
}

export function createHerbivores(
  skinTextures: MaterialTextureSet,
): { list: HerbivoreInstance[]; dispose: () => void } {
  const disposables: Array<{ dispose: () => void }> = [];
  const list: HerbivoreInstance[] = [];

  const placements: Array<{
    x: number;
    z: number;
    yaw: number;
    species: DinoSpecies;
    isSampleTarget: boolean;
  }> = [
    { x: -52, z: -48, yaw: 0.9, species: 'triceratops', isSampleTarget: true },
    { x: 64, z: 54, yaw: -2.4, species: 'brachiosaurus', isSampleTarget: true },
    { x: -78, z: 52, yaw: 2.1, species: 'parasaurolophus', isSampleTarget: true },
    { x: 148, z: 24, yaw: -0.7, species: 'triceratops', isSampleTarget: true },
    { x: -145, z: -28, yaw: 0.4, species: 'brachiosaurus', isSampleTarget: true },
    { x: 18, z: 142, yaw: 2.7, species: 'parasaurolophus', isSampleTarget: true },
    { x: -102, z: -125, yaw: 0.5, species: 'allosaurus', isSampleTarget: false },
    { x: 175, z: -118, yaw: -1.8, species: 'stegosaurus', isSampleTarget: false },
    { x: 132, z: 136, yaw: 2.2, species: 'ankylosaurus', isSampleTarget: false },
    { x: -142, z: 118, yaw: -0.6, species: 'raptor', isSampleTarget: false },
    { x: -48, z: -172, yaw: 0.8, species: 'carnotaurus', isSampleTarget: false },
    { x: -178, z: -86, yaw: 1.1, species: 'giganotosaurus', isSampleTarget: false },
    { x: 74, z: -158, yaw: 2.4, species: 'dilophosaurus', isSampleTarget: false },
    { x: -18, z: -116, yaw: -0.4, species: 'baryonyx', isSampleTarget: false },
    { x: -168, z: 42, yaw: 0.7, species: 'therizinosaurus', isSampleTarget: false },
    { x: 162, z: 86, yaw: -1.6, species: 'pachycephalosaurus', isSampleTarget: false },
    { x: 182, z: -36, yaw: 1.2, species: 'carnotaurus', isSampleTarget: false },
    { x: -82, z: 168, yaw: -2.1, species: 'therizinosaurus', isSampleTarget: false },
    { x: 78, z: 182, yaw: 0.2, species: 'giganotosaurus', isSampleTarget: false },
  ];

  const makeSkinMat = (roughness = 0.54) => {
    const m = new THREE.MeshPhysicalMaterial({
      vertexColors: true,
      map: skinTextures.map,
      bumpMap: skinTextures.bumpMap,
      bumpScale: 0.068,
      roughness,
      clearcoat: 0.38,
      clearcoatRoughness: 0.32,
    });
    disposables.push(m);
    return m;
  };

  const hornMat = new THREE.MeshPhysicalMaterial({
    color: '#dfd4b8',
    roughness: 0.28,
    clearcoat: 0.45,
  });
  const eyeMat = new THREE.MeshPhysicalMaterial({
    color: '#121516',
    roughness: 0.08,
    clearcoat: 1.0,
  });
  const predEyeMat = new THREE.MeshPhysicalMaterial({
    color: '#e59d24',
    emissive: new THREE.Color('#5c2504'),
    emissiveIntensity: 0.55,
    roughness: 0.14,
    clearcoat: 1.0,
  });
  const featherMat = new THREE.MeshPhysicalMaterial({
    color: '#344144',
    roughness: 0.62,
    side: THREE.DoubleSide,
  });
  const markerGeo = new THREE.RingGeometry(2.7, 2.98, 36);
  markerGeo.rotateX(-Math.PI / 2);
  const woundMats = createWoundMaterials(disposables);
  disposables.push(hornMat, eyeMat, predEyeMat, featherMat, markerGeo);

  const seenGeo = new Set<THREE.BufferGeometry>();

  placements.forEach((p, idx) => {
    const root = new THREE.Group();
    const y = groundHeightAt(p.x, p.z);
    root.position.set(p.x, y, p.z);
    root.rotation.y = p.yaw;

    const skinMat = makeSkinMat(0.54);
    const bodyPivot = new THREE.Group();
    const neckPivot = new THREE.Group();
    const headPivot = new THREE.Group();
    const tailPivot = new THREE.Group();
    const tailTipPivot = new THREE.Group();
    const legPivots: THREE.Group[] = [];
    const legKneePivots: THREE.Group[] = [];
    const armPivots: THREE.Group[] = [];
    const armDistals: THREE.Group[] = [];
    root.add(bodyPivot);

    const anchors = buildDetailedSpecies(
      p.species,
      bodyPivot,
      neckPivot,
      headPivot,
      tailPivot,
      tailTipPivot,
      legPivots,
      legKneePivots,
      armPivots,
      armDistals,
      skinMat,
      hornMat,
      p.species === 'allosaurus' ||
        p.species === 'raptor' ||
        p.species === 'carnotaurus' ||
        p.species === 'giganotosaurus' ||
        p.species === 'dilophosaurus' ||
        p.species === 'baryonyx'
        ? predEyeMat
        : eyeMat,
      featherMat,
      disposables,
    );

    const jawPivot = attachDetailedHeadFeatures(p.species, headPivot, anchors, hornMat, disposables);

    // Attach anatomical wounds & severable stumps to exact arms/front-legs, hind-legs, back, tail & jaw!
    const woundRig = attachWoundsToDino(
      bodyPivot,
      headPivot,
      jawPivot,
      tailPivot,
      tailTipPivot,
      legPivots,
      legKneePivots,
      armPivots,
      armDistals,
      anchors,
      woundMats,
      disposables,
    );

    root.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        if (mesh.geometry && !seenGeo.has(mesh.geometry)) {
          seenGeo.add(mesh.geometry);
          disposables.push(mesh.geometry);
        }
      }
    });

    let beaconLight: THREE.PointLight | null = null;
    let markerRing: THREE.Mesh | null = null;
    if (p.isSampleTarget) {
      beaconLight = new THREE.PointLight(0x52e0d2, 2.2, 18, 1.8);
      beaconLight.position.set(0, p.species === 'brachiosaurus' ? 3.8 : 2.1, 0);
      root.add(beaconLight);

      const markerMat = new THREE.MeshBasicMaterial({
        color: 0x42e0cf,
        transparent: true,
        opacity: 0.42,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      disposables.push(markerMat);
      markerRing = new THREE.Mesh(markerGeo, markerMat);
      markerRing.position.y = 0.08;
      root.add(markerRing);
    }

    const stats = getDinoStats(p.species);
    list.push({
      id: idx,
      species: p.species,
      labelKo: SPECIES_LABELS[p.species],
      isSampleTarget: p.isSampleTarget,
      isCarnivore: CARNIVORE_SPECIES.has(p.species),
      root,
      collected: false,
      beingSampled: false,
      startledTimer: 0,
      position: root.position,
      interactRadius: p.species === 'brachiosaurus' ? 6.8 : 5.8,
      beaconLight,
      markerRing,
      neckPivot,
      headPivot,
      jawPivot,
      tailPivot,
      tailTipPivot,
      bodyPivot,
      legPivots,
      legKneePivots,
      armPivots,
      wounds: createDefaultWoundState(),
      woundRig,
      phase: idx * 1.4,
      heading: p.yaw,
      walkPhase: idx * 0.9,
      wanderTarget: pickWanderPoint(p.x, p.z),
      wanderTimer: 2 + (idx % 4) * 1.5,
      hp: stats.hp,
      maxHp: stats.hp,
      attackPower: stats.atk,
      combatCooldown: 1 + (idx % 3) * 0.6,
      knockoutTimer: 0,
      lungeTimer: 0,
      biteTimer: 0,
      dodgeTimer: 0,
      dodgeDir: 1,
      recoilTimer: 0,
      recoilSide: 1,
      fightStyle: idx % 3,
      knockVelX: 0,
      knockVelZ: 0,
      hitbox: DINO_HITBOXES[p.species],
    });
  });

  return {
    list,
    dispose: () => {
      disposables.forEach((d) => d.dispose());
    },
  };
}

function attachWoundsToDino(
  bodyPivot: THREE.Group,
  headPivot: THREE.Group,
  jawPivot: THREE.Group,
  tailPivot: THREE.Group,
  tailTipPivot: THREE.Group,
  legPivots: THREE.Group[],
  legKneePivots: THREE.Group[],
  armPivots: THREE.Group[],
  armDistals: THREE.Group[],
  anchors: SpeciesBuildAnchors,
  woundMats: ReturnType<typeof createWoundMaterials>,
  disposables: Array<{ dispose: () => void }>,
): DinoWoundRig {
  const sScale = Math.max(0.45, anchors.backWidth * 0.55);

  const backWound = createSlashWoundMesh(woundMats, 0.58 * sScale, 1.3 * sScale, disposables);
  backWound.position.set(0.28 * sScale, anchors.backY, anchors.backZ);
  backWound.rotation.z = -0.5;
  bodyPivot.add(backWound);

  const backSevereWound = createSlashWoundMesh(woundMats, 0.85 * sScale, 1.75 * sScale, disposables);
  backSevereWound.position.set(-0.24 * sScale, anchors.backY + 0.08, anchors.backZ - 0.35);
  backSevereWound.rotation.z = 0.52;
  bodyPivot.add(backSevereWound);

  const tailWound = createSlashWoundMesh(woundMats, 0.34 * sScale, 0.72 * sScale, disposables);
  tailWound.position.set(0.16 * sScale, 0.06, anchors.tailBreakZ * 0.55);
  tailPivot.add(tailWound);

  const tailStump = createSeveredStumpMesh(woundMats, anchors.tailRadius, 'z', disposables);
  tailStump.position.copy(tailTipPivot.position);
  tailPivot.add(tailStump);

  const jawWound = createSlashWoundMesh(woundMats, anchors.snoutWid * 0.65, anchors.snoutLen * 0.5, disposables);
  jawWound.position.set(anchors.snoutWid * 0.35, -0.02, anchors.snoutLen * 0.38);
  jawPivot.add(jawWound);

  const jawStump = createSeveredStumpMesh(woundMats, Math.max(0.14, anchors.snoutWid * 0.52), 'z', disposables);
  jawStump.rotation.y = Math.PI;
  jawStump.position.copy(jawPivot.position);
  jawStump.position.z += anchors.snoutLen * 0.14;
  headPivot.add(jawStump);

  // Arms (for bipeds use armPivots/armDistals; for quadrupeds use front legs legPivots[0], legPivots[1])
  const leftArmParent = anchors.isQuadruped ? legPivots[1] : armPivots[0];
  const rightArmParent = anchors.isQuadruped ? legPivots[0] : armPivots[1];
  const leftArmDistal = anchors.isQuadruped ? legKneePivots[1] : armDistals[0];
  const rightArmDistal = anchors.isQuadruped ? legKneePivots[0] : armDistals[1];

  const armR = anchors.isQuadruped ? 0.24 * sScale : 0.14 * sScale;
  const leftArmWound = createSlashWoundMesh(woundMats, armR * 1.4, armR * 2.8, disposables);
  leftArmWound.position.set(0.08, -0.22 * sScale, 0);
  leftArmParent.add(leftArmWound);
  const leftArmStump = createSeveredStumpMesh(woundMats, armR, 'y', disposables);
  leftArmStump.position.copy(leftArmDistal.position);
  leftArmParent.add(leftArmStump);

  const rightArmWound = createSlashWoundMesh(woundMats, armR * 1.4, armR * 2.8, disposables);
  rightArmWound.position.set(-0.08, -0.22 * sScale, 0);
  rightArmParent.add(rightArmWound);
  const rightArmStump = createSeveredStumpMesh(woundMats, armR, 'y', disposables);
  rightArmStump.position.copy(rightArmDistal.position);
  rightArmParent.add(rightArmStump);

  // Hind legs: quadruped indices [3 (left), 2 (right)], biped indices [0 (left), 1 (right)]
  const lLegIdx = anchors.isQuadruped ? 3 : 0;
  const rLegIdx = anchors.isQuadruped ? 2 : 1;
  const leftLegParent = legPivots[lLegIdx];
  const rightLegParent = legPivots[rLegIdx];
  const leftLegDistal = legKneePivots[lLegIdx];
  const rightLegDistal = legKneePivots[rLegIdx];

  const legR = 0.24 * sScale;
  const leftLegWound = createSlashWoundMesh(woundMats, legR * 1.5, legR * 3.0, disposables);
  leftLegWound.position.set(0.16 * sScale, -0.32 * sScale, 0.08);
  leftLegParent.add(leftLegWound);
  const leftLegStump = createSeveredStumpMesh(woundMats, legR, 'y', disposables);
  leftLegStump.position.copy(leftLegDistal.position);
  leftLegParent.add(leftLegStump);

  const rightLegWound = createSlashWoundMesh(woundMats, legR * 1.5, legR * 3.0, disposables);
  rightLegWound.position.set(-0.16 * sScale, -0.32 * sScale, 0.08);
  rightLegParent.add(rightLegWound);
  const rightLegStump = createSeveredStumpMesh(woundMats, legR, 'y', disposables);
  rightLegStump.position.copy(rightLegDistal.position);
  rightLegParent.add(rightLegStump);

  return {
    leftArmWound,
    rightArmWound,
    leftArmStump,
    rightArmStump,
    leftLegWound,
    rightLegWound,
    leftLegStump,
    rightLegStump,
    backWound,
    backSevereWound,
    tailWound,
    tailStump,
    jawWound,
    jawStump,
    leftArmDistal,
    rightArmDistal,
    leftLegDistal,
    rightLegDistal,
  };
}

export function clearHerbivoreWounds(h: HerbivoreInstance) {
  h.wounds.leftArmStage = 0;
  h.wounds.rightArmStage = 0;
  h.wounds.leftLegStage = 0;
  h.wounds.rightLegStage = 0;
  h.wounds.backStage = 0;
  h.wounds.tailStage = 0;
  h.wounds.jawStage = 0;

  const r = h.woundRig;
  r.leftArmWound.visible = false;
  r.rightArmWound.visible = false;
  r.leftArmStump.visible = false;
  r.rightArmStump.visible = false;
  r.leftArmDistal.visible = true;
  r.rightArmDistal.visible = true;

  r.leftLegWound.visible = false;
  r.rightLegWound.visible = false;
  r.leftLegStump.visible = false;
  r.rightLegStump.visible = false;
  r.leftLegDistal.visible = true;
  r.rightLegDistal.visible = true;

  r.backWound.visible = false;
  r.backSevereWound.visible = false;

  r.tailWound.visible = false;
  r.tailStump.visible = false;
  h.tailTipPivot.visible = true;

  r.jawWound.visible = false;
  r.jawStump.visible = false;
  h.jawPivot.visible = true;
}

export function applyHerbivoreWound(
  h: HerbivoreInstance,
  zone: HitZone,
  side: BodySide,
  heavyBlow: boolean,
  outWorldPos?: THREE.Vector3,
): { severed: boolean } {
  let severed = false;
  const r = h.woundRig;
  const anchorPos = outWorldPos ?? _tmpWoundPos;

  if (zone === 'arm') {
    const stage = side === 'left' ? h.wounds.leftArmStage : h.wounds.rightArmStage;
    const next = stage === 0 ? (heavyBlow && Math.random() < 0.45 ? 2 : 1) : 2;
    if (side === 'left') {
      h.wounds.leftArmStage = next;
      r.leftArmWound.visible = true;
      if (next >= 2) {
        r.leftArmDistal.visible = false;
        r.leftArmStump.visible = true;
        severed = stage < 2;
      }
      r.leftArmStump.getWorldPosition(anchorPos);
    } else {
      h.wounds.rightArmStage = next;
      r.rightArmWound.visible = true;
      if (next >= 2) {
        r.rightArmDistal.visible = false;
        r.rightArmStump.visible = true;
        severed = stage < 2;
      }
      r.rightArmStump.getWorldPosition(anchorPos);
    }
  } else if (zone === 'leg') {
    const stage = side === 'left' ? h.wounds.leftLegStage : h.wounds.rightLegStage;
    const next = stage === 0 ? (heavyBlow && Math.random() < 0.42 ? 2 : 1) : 2;
    if (side === 'left') {
      h.wounds.leftLegStage = next;
      r.leftLegWound.visible = true;
      if (next >= 2) {
        r.leftLegDistal.visible = false;
        r.leftLegStump.visible = true;
        severed = stage < 2;
      }
      r.leftLegStump.getWorldPosition(anchorPos);
    } else {
      h.wounds.rightLegStage = next;
      r.rightLegWound.visible = true;
      if (next >= 2) {
        r.rightLegDistal.visible = false;
        r.rightLegStump.visible = true;
        severed = stage < 2;
      }
      r.rightLegStump.getWorldPosition(anchorPos);
    }
  } else if (zone === 'back') {
    const prev = h.wounds.backStage;
    h.wounds.backStage = prev === 0 ? (heavyBlow && Math.random() < 0.45 ? 2 : 1) : 2;
    r.backWound.visible = true;
    if (h.wounds.backStage >= 2) {
      r.backSevereWound.visible = true;
      severed = prev < 2;
    }
    r.backWound.getWorldPosition(anchorPos);
  } else if (zone === 'tail') {
    const prev = h.wounds.tailStage;
    h.wounds.tailStage = prev === 0 ? (heavyBlow && Math.random() < 0.55 ? 2 : 1) : 2;
    r.tailWound.visible = true;
    if (h.wounds.tailStage >= 2) {
      h.tailTipPivot.visible = false;
      r.tailStump.visible = true;
      severed = prev < 2;
    }
    r.tailStump.getWorldPosition(anchorPos);
  } else {
    const prev = h.wounds.jawStage;
    h.wounds.jawStage = prev === 0 ? (heavyBlow && Math.random() < 0.45 ? 2 : 1) : 2;
    r.jawWound.visible = true;
    if (h.wounds.jawStage >= 2) {
      h.jawPivot.visible = false;
      r.jawStump.visible = true;
      severed = prev < 2;
    }
    r.jawStump.getWorldPosition(anchorPos);
  }

  return { severed };
}

function getDinoStats(species: DinoSpecies): { hp: number; atk: number; speed: number; playerDmg: number } {
  switch (species) {
    case 'brachiosaurus':
      return { hp: 310, atk: 32, speed: 1.45, playerDmg: 0 };
    case 'triceratops':
      return { hp: 220, atk: 42, speed: 1.95, playerDmg: 0 };
    case 'parasaurolophus':
      return { hp: 145, atk: 18, speed: 2.35, playerDmg: 0 };
    case 'therizinosaurus':
      return { hp: 265, atk: 54, speed: 2.35, playerDmg: 0 };
    case 'pachycephalosaurus':
      return { hp: 150, atk: 34, speed: 3.15, playerDmg: 0 };
    case 'stegosaurus':
      return { hp: 200, atk: 38, speed: 1.75, playerDmg: 0 };
    case 'ankylosaurus':
      return { hp: 240, atk: 44, speed: 1.55, playerDmg: 0 };
    case 'allosaurus':
      return { hp: 165, atk: 36, speed: 3.45, playerDmg: 16 };
    case 'carnotaurus':
      return { hp: 185, atk: 44, speed: 4.55, playerDmg: 18 };
    case 'giganotosaurus':
      return { hp: 340, atk: 62, speed: 3.95, playerDmg: 24 };
    case 'dilophosaurus':
      return { hp: 120, atk: 28, speed: 3.8, playerDmg: 14 };
    case 'baryonyx':
      return { hp: 195, atk: 40, speed: 3.65, playerDmg: 16 };
    case 'raptor':
      return { hp: 105, atk: 24, speed: 4.35, playerDmg: 12 };
  }
}

function pickWanderPoint(cx = 0, cz = 0): THREE.Vector3 {
  const maxR = GAME_CONFIG.WORLD_RADIUS - 24;
  for (let attempt = 0; attempt < 10; attempt++) {
    const angle = Math.random() * Math.PI * 2;
    const dist = 28 + Math.random() * 58;
    let tx = cx + Math.cos(angle) * dist;
    let tz = cz + Math.sin(angle) * dist;
    const rad = Math.hypot(tx, tz);
    if (rad > maxR) {
      tx = (tx / rad) * maxR;
      tz = (tz / rad) * maxR;
    }
    if (waterDepthAt(tx, tz) < 0.25) {
      return new THREE.Vector3(tx, 0, tz);
    }
  }
  return new THREE.Vector3(-40, 0, 40);
}

export function randomizeHerbivoreSpawns(list: HerbivoreInstance[]) {
  const placed: Array<{ x: number; z: number }> = [];
  const maxR = GAME_CONFIG.WORLD_RADIUS - 24;

  for (let i = 0; i < list.length; i++) {
    const h = list[i];
    clearHerbivoreWounds(h);
    const minPlayerDist = h.isCarnivore ? 52 : 36;
    const minSep = h.isSampleTarget ? 38 : 30;
    let sx = h.root.position.x;
    let sz = h.root.position.z;

    for (let attempt = 0; attempt < 55; attempt++) {
      const angle = Math.random() * Math.PI * 2;
      const dist = minPlayerDist + Math.random() * (maxR - minPlayerDist);
      const cx = Math.cos(angle) * dist;
      const cz = Math.sin(angle) * dist;

      if (waterDepthAt(cx, cz) > 0.2) continue;
      if (Math.abs(cx - GAME_CONFIG.HELIPAD_X) < 20 && Math.abs(cz - GAME_CONFIG.HELIPAD_Z) < 20) {
        continue;
      }

      let nearHouse = false;
      for (let hi = 0; hi < HOUSE_SPECS.length; hi++) {
        if (Math.abs(cx - HOUSE_SPECS[hi].x) < 18 && Math.abs(cz - HOUSE_SPECS[hi].z) < 18) {
          nearHouse = true;
          break;
        }
      }
      if (nearHouse) continue;

      let tooClose = false;
      for (let p = 0; p < placed.length; p++) {
        if (Math.abs(cx - placed[p].x) < minSep && Math.abs(cz - placed[p].z) < minSep) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) continue;

      sx = cx;
      sz = cz;
      break;
    }

    placed.push({ x: sx, z: sz });
    h.root.position.set(sx, groundHeightAt(sx, sz), sz);
    h.heading = Math.random() * Math.PI * 2;
    h.root.rotation.y = h.heading;
    h.root.rotation.z = 0;
    h.wanderTarget.copy(pickWanderPoint(sx, sz));
    h.wanderTimer = 2 + Math.random() * 5;
    h.combatCooldown = 1.5 + Math.random() * 1.5;
    h.lungeTimer = 0;
  }
}

function buildDetailedSpecies(
  species: DinoSpecies,
  bodyPivot: THREE.Group,
  neckPivot: THREE.Group,
  headPivot: THREE.Group,
  tailPivot: THREE.Group,
  tailTipPivot: THREE.Group,
  legPivots: THREE.Group[],
  legKneePivots: THREE.Group[],
  armPivots: THREE.Group[],
  armDistals: THREE.Group[],
  skinMat: THREE.Material,
  hornMat: THREE.Material,
  eyeMat: THREE.Material,
  featherMat: THREE.Material,
  disposables: Array<{ dispose: () => void }>,
): SpeciesBuildAnchors {
  if (species === 'triceratops') {
    const dorsal = new THREE.Color('#4d5b46');
    const lateral = new THREE.Color('#6f7e62');
    const ventral = new THREE.Color('#b0b398');
    const frillAccent = new THREE.Color('#7a4b38');
    bodyPivot.position.set(0, 1.72, 0);

    const torso = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0.02, -2.15), rx: 0.72, ryTop: 0.76, ryBot: 0.56 },
        { center: new THREE.Vector3(0, 0.28, -0.82), rx: 1.18, ryTop: 1.12, ryBot: 0.88 },
        { center: new THREE.Vector3(0, 0.22, 0.58), rx: 1.2, ryTop: 1.06, ryBot: 0.94 },
        { center: new THREE.Vector3(0, 0.1, 1.68), rx: 0.88, ryTop: 0.86, ryBot: 0.74 },
      ],
      radialSegments: 22,
      curveSubdivisions: 18,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
      vertexMod: (u, theta, p, nrm) => {
        const ridge = Math.pow(Math.max(0, Math.sin(theta)), 6) * 0.08;
        const ribs = Math.sin(u * Math.PI * 10) * Math.pow(Math.abs(Math.cos(theta)), 2) * 0.04;
        p.addScaledVector(nrm, ridge + ribs);
      },
      colorMod: (u, theta, c) => {
        if (Math.sin(theta) > 0.35 && Math.sin(u * 24) > 0.45) c.lerp(frillAccent, 0.38);
      },
    });
    bodyPivot.add(new THREE.Mesh(torso, skinMat));

    const legCoords = [
      [-0.82, -0.08, 1.18, 1.64, 0.18],
      [0.82, -0.08, 1.18, 1.64, 0.18],
      [-0.86, 0.0, -1.18, 1.72, 0.22],
      [0.86, 0.0, -1.18, 1.72, 0.22],
    ];
    legCoords.forEach(([lx, ly, lz, drop, kf]) => {
      const l = buildSegmentedLeg(
        bodyPivot,
        lx,
        ly,
        lz,
        drop,
        0.38,
        0.28,
        0.3,
        kf,
        dorsal,
        lateral,
        ventral,
        skinMat,
        hornMat,
        false,
      );
      legPivots.push(l.hip);
      legKneePivots.push(l.knee);
    });

    neckPivot.position.set(0, 0.14, 1.5);
    bodyPivot.add(neckPivot);
    const neckGeo = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, -0.1), rx: 0.72, ryTop: 0.68, ryBot: 0.56 },
        { center: new THREE.Vector3(0, -0.04, 0.45), rx: 0.64, ryTop: 0.6, ryBot: 0.48 },
      ],
      radialSegments: 16,
      curveSubdivisions: 8,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
    });
    neckPivot.add(new THREE.Mesh(neckGeo, skinMat));

    headPivot.position.set(0, -0.04, 0.42);
    neckPivot.add(headPivot);
    const skull = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, -0.08), rx: 0.64, ryTop: 0.6, ryBot: 0.44 },
        { center: new THREE.Vector3(0, -0.12, 0.68), rx: 0.48, ryTop: 0.48, ryBot: 0.28 },
        { center: new THREE.Vector3(0, -0.24, 1.25), rx: 0.22, ryTop: 0.28, ryBot: 0.14 },
      ],
      radialSegments: 20,
      curveSubdivisions: 14,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
    });
    headPivot.add(new THREE.Mesh(skull, skinMat));

    // Broad sculpted ceratopsian frill with 11 triangular rim osteoderms!
    const frillGeo = new THREE.CylinderGeometry(1.24, 0.96, 0.22, 22, 1);
    frillGeo.rotateX(Math.PI * 0.36);
    frillGeo.scale(1.14, 1.04, 0.92);
    const frill = new THREE.Mesh(frillGeo, skinMat);
    frill.position.set(0, 0.62, -0.12);
    fillVertexCol(frill.geometry, frillAccent);
    headPivot.add(frill);

    const epGeo = new THREE.ConeGeometry(0.11, 0.24, 5);
    disposables.push(epGeo);
    for (let i = 0; i < 11; i++) {
      const ang = -Math.PI * 0.44 + (i / 10) * Math.PI * 0.88;
      const ep = new THREE.Mesh(epGeo, hornMat);
      ep.position.set(Math.sin(ang) * 1.38, 0.72 + Math.cos(ang) * 0.92, -0.15 - Math.cos(ang) * 0.36);
      ep.rotation.z = -ang;
      ep.rotation.x = -0.35;
      headPivot.add(ep);
    }

    const browHornGeo = buildCurvedCone(0.11, 1.55, -0.28, 10, 8);
    [1, -1].forEach((side) => {
      const h = new THREE.Mesh(browHornGeo, hornMat);
      h.position.set(side * 0.42, 0.38, 0.32);
      h.rotation.x = Math.PI * 0.34;
      h.rotation.z = -side * 0.2;
      headPivot.add(h);

      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.085, 10, 8), eyeMat);
      eye.position.set(side * 0.48, 0.06, 0.46);
      headPivot.add(eye);
    });
    const noseHorn = new THREE.Mesh(buildCurvedCone(0.085, 0.56, -0.06, 8, 6), hornMat);
    noseHorn.position.set(0, 0.02, 1.08);
    noseHorn.rotation.x = Math.PI * 0.14;
    headPivot.add(noseHorn);

    tailPivot.position.set(0, 0.06, -2.0);
    bodyPivot.add(tailPivot);
    const tail1 = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, 0.2), rx: 0.56, ryTop: 0.54, ryBot: 0.44 },
        { center: new THREE.Vector3(0, -0.18, -1.35), rx: 0.32, ryTop: 0.3, ryBot: 0.26 },
      ],
      radialSegments: 14,
      curveSubdivisions: 10,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
    });
    tailPivot.add(new THREE.Mesh(tail1, skinMat));

    tailTipPivot.position.set(0, -0.18, -1.3);
    tailPivot.add(tailTipPivot);
    const tail2 = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, 0.05), rx: 0.32, ryTop: 0.3, ryBot: 0.26 },
        { center: new THREE.Vector3(0, -0.28, -1.6), rx: 0.06, ryTop: 0.06, ryBot: 0.05 },
      ],
      radialSegments: 12,
      curveSubdivisions: 10,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
      closeEnd: true,
    });
    tailTipPivot.add(new THREE.Mesh(tail2, skinMat));

    return {
      headOffset: new THREE.Vector3(0, 0, 0),
      eyeX: 0.48,
      eyeY: 0.06,
      eyeZ: 0.46,
      snoutLen: 0.85,
      snoutWid: 0.34,
      backY: 1.12,
      backZ: -0.35,
      backWidth: 1.65,
      tailBreakZ: -1.3,
      tailRadius: 0.28,
      isQuadruped: true,
    };
  }

  if (species === 'brachiosaurus') {
    const dorsal = new THREE.Color('#3b565e');
    const lateral = new THREE.Color('#5a797e');
    const ventral = new THREE.Color('#a8bbb6');
    bodyPivot.position.set(0, 3.6, 0);

    const torso = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, -0.35, -2.6), rx: 1.05, ryTop: 1.02, ryBot: 0.88 },
        { center: new THREE.Vector3(0, 0.14, -0.8), rx: 1.48, ryTop: 1.42, ryBot: 1.24 },
        { center: new THREE.Vector3(0, 0.68, 1.2), rx: 1.56, ryTop: 1.48, ryBot: 1.24 },
        { center: new THREE.Vector3(0, 1.08, 2.45), rx: 1.12, ryTop: 1.1, ryBot: 0.96 },
      ],
      radialSegments: 22,
      curveSubdivisions: 18,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
      colorMod: (u, theta, c) => {
        if (Math.sin(theta) > 0.2 && Math.sin(u * 30 + Math.cos(theta * 5)) > 0.4) {
          c.lerp(new THREE.Color('#273b40'), 0.42);
        }
      },
    });
    bodyPivot.add(new THREE.Mesh(torso, skinMat));

    const legs = [
      { x: -1.05, z: 1.55, topY: 0.55 },
      { x: 1.05, z: 1.55, topY: 0.55 },
      { x: -0.95, z: -1.65, topY: -0.35 },
      { x: 0.95, z: -1.65, topY: -0.35 },
    ];
    legs.forEach((l) => {
      const seg = buildSegmentedLeg(
        bodyPivot,
        l.x,
        l.topY,
        l.z,
        3.6 + l.topY,
        0.5,
        0.38,
        0.44,
        0.1,
        dorsal,
        lateral,
        ventral,
        skinMat,
        hornMat,
        false,
      );
      legPivots.push(seg.hip);
      legKneePivots.push(seg.knee);
    });

    neckPivot.position.set(0, 1.08, 2.18);
    bodyPivot.add(neckPivot);
    const neckGeo = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, -0.18, -0.18), rx: 0.94, ryTop: 0.92, ryBot: 0.84 },
        { center: new THREE.Vector3(0, 2.1, 1.12), rx: 0.6, ryTop: 0.64, ryBot: 0.54 },
        { center: new THREE.Vector3(0, 4.75, 2.25), rx: 0.44, ryTop: 0.46, ryBot: 0.38 },
        { center: new THREE.Vector3(0, 5.9, 2.75), rx: 0.38, ryTop: 0.42, ryBot: 0.34 },
      ],
      radialSegments: 18,
      curveSubdivisions: 20,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
    });
    neckPivot.add(new THREE.Mesh(neckGeo, skinMat));

    headPivot.position.set(0, 5.92, 2.78);
    neckPivot.add(headPivot);
    const headGeo = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, -0.12), rx: 0.44, ryTop: 0.54, ryBot: 0.32 },
        { center: new THREE.Vector3(0, 0.08, 0.42), rx: 0.42, ryTop: 0.58, ryBot: 0.28 },
        { center: new THREE.Vector3(0, -0.08, 0.98), rx: 0.28, ryTop: 0.26, ryBot: 0.16 },
      ],
      radialSegments: 16,
      curveSubdivisions: 12,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
    });
    headPivot.add(new THREE.Mesh(headGeo, skinMat));
    [1, -1].forEach((side) => {
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.095, 10, 8), eyeMat);
      eye.position.set(side * 0.38, 0.22, 0.36);
      headPivot.add(eye);
    });

    tailPivot.position.set(0, -0.3, -2.4);
    bodyPivot.add(tailPivot);
    const t1 = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, 0.2), rx: 0.82, ryTop: 0.78, ryBot: 0.68 },
        { center: new THREE.Vector3(0, -0.52, -2.2), rx: 0.44, ryTop: 0.42, ryBot: 0.38 },
      ],
      radialSegments: 14,
      curveSubdivisions: 12,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
    });
    tailPivot.add(new THREE.Mesh(t1, skinMat));
    tailTipPivot.position.set(0, -0.52, -2.15);
    tailPivot.add(tailTipPivot);
    const t2 = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, 0.08), rx: 0.44, ryTop: 0.42, ryBot: 0.38 },
        { center: new THREE.Vector3(0, -0.72, -2.75), rx: 0.08, ryTop: 0.08, ryBot: 0.07 },
      ],
      radialSegments: 12,
      curveSubdivisions: 12,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
      closeEnd: true,
    });
    tailTipPivot.add(new THREE.Mesh(t2, skinMat));

    return {
      headOffset: new THREE.Vector3(0, 5.92, 2.78),
      eyeX: 0.38,
      eyeY: 0.22,
      eyeZ: 0.36,
      snoutLen: 0.74,
      snoutWid: 0.32,
      backY: 1.45,
      backZ: 0.2,
      backWidth: 2.1,
      tailBreakZ: -2.15,
      tailRadius: 0.38,
      isQuadruped: true,
    };
  }

  if (species === 'parasaurolophus') {
    const dorsal = new THREE.Color('#5a4b35');
    const lateral = new THREE.Color('#8a7654');
    const ventral = new THREE.Color('#c7ba99');
    const crestColor = new THREE.Color('#a6452b');
    bodyPivot.position.set(0, 2.08, 0);

    const torso = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0.05, -1.78), rx: 0.68, ryTop: 0.76, ryBot: 0.62 },
        { center: new THREE.Vector3(0, 0.2, -0.35), rx: 0.98, ryTop: 0.98, ryBot: 0.88 },
        { center: new THREE.Vector3(0, 0.34, 1.05), rx: 0.84, ryTop: 0.84, ryBot: 0.72 },
        { center: new THREE.Vector3(0, 0.5, 1.75), rx: 0.58, ryTop: 0.6, ryBot: 0.48 },
      ],
      radialSegments: 20,
      curveSubdivisions: 16,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
      colorMod: (u, theta, c) => {
        if (Math.sin(theta) > 0.3 && Math.cos(u * 26) > 0.35) c.lerp(crestColor, 0.35);
      },
    });
    bodyPivot.add(new THREE.Mesh(torso, skinMat));

    [1, -1].forEach((side) => {
      const l = buildSegmentedLeg(
        bodyPivot,
        side * 0.68,
        0.08,
        -0.45,
        2.16,
        0.44,
        0.28,
        0.3,
        0.42,
        dorsal,
        lateral,
        ventral,
        skinMat,
        hornMat,
        false,
      );
      legPivots.push(l.hip);
      legKneePivots.push(l.knee);

      const arm = buildArticulatedBipedArm(
        bodyPivot,
        side as 1 | -1,
        0.64,
        0.1,
        1.18,
        0.58,
        0.62,
        0.16,
        0.24,
        dorsal,
        lateral,
        ventral,
        skinMat,
        hornMat,
      );
      armPivots.push(arm.shoulder);
      armDistals.push(arm.distal);
    });

    neckPivot.position.set(0, 0.46, 1.56);
    bodyPivot.add(neckPivot);
    const neckGeo = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, -0.08, -0.15), rx: 0.52, ryTop: 0.5, ryBot: 0.44 },
        { center: new THREE.Vector3(0, 0.78, 0.52), rx: 0.36, ryTop: 0.38, ryBot: 0.32 },
      ],
      radialSegments: 16,
      curveSubdivisions: 12,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
    });
    neckPivot.add(new THREE.Mesh(neckGeo, skinMat));

    headPivot.position.set(0, 0.78, 0.52);
    neckPivot.add(headPivot);
    const headGeo = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, -0.1), rx: 0.36, ryTop: 0.38, ryBot: 0.28 },
        { center: new THREE.Vector3(0, 0.28, 0.52), rx: 0.34, ryTop: 0.34, ryBot: 0.24 },
        { center: new THREE.Vector3(0, 0.08, 1.32), rx: 0.26, ryTop: 0.2, ryBot: 0.14 },
      ],
      radialSegments: 16,
      curveSubdivisions: 14,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
    });
    headPivot.add(new THREE.Mesh(headGeo, skinMat));

    const crestGeo = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0.42, 0.52), rx: 0.18, ryTop: 0.22, ryBot: 0.16 },
        { center: new THREE.Vector3(0, 0.84, -0.24), rx: 0.12, ryTop: 0.16, ryBot: 0.12 },
        { center: new THREE.Vector3(0, 0.96, -0.98), rx: 0.06, ryTop: 0.08, ryBot: 0.06 },
      ],
      radialSegments: 12,
      curveSubdivisions: 12,
      defaultDorsal: crestColor,
      defaultLateral: new THREE.Color('#7a3522'),
      defaultVentral: dorsal,
    });
    headPivot.add(new THREE.Mesh(crestGeo, skinMat));

    [1, -1].forEach((side) => {
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.08, 10, 8), eyeMat);
      eye.position.set(side * 0.32, 0.36, 0.58);
      headPivot.add(eye);
    });

    tailPivot.position.set(0, 0.14, -1.62);
    bodyPivot.add(tailPivot);
    const t1 = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, 0.18), rx: 0.56, ryTop: 0.56, ryBot: 0.46 },
        { center: new THREE.Vector3(0, 0.08, -1.9), rx: 0.3, ryTop: 0.34, ryBot: 0.26 },
      ],
      radialSegments: 14,
      curveSubdivisions: 10,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
    });
    tailPivot.add(new THREE.Mesh(t1, skinMat));
    tailTipPivot.position.set(0, 0.08, -1.85);
    tailPivot.add(tailTipPivot);
    const t2 = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, 0.05), rx: 0.3, ryTop: 0.34, ryBot: 0.26 },
        { center: new THREE.Vector3(0, -0.14, -2.0), rx: 0.05, ryTop: 0.06, ryBot: 0.05 },
      ],
      radialSegments: 12,
      curveSubdivisions: 10,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
      closeEnd: true,
    });
    tailTipPivot.add(new THREE.Mesh(t2, skinMat));

    return {
      headOffset: new THREE.Vector3(0, 0.78, 0.52),
      eyeX: 0.32,
      eyeY: 0.36,
      eyeZ: 0.58,
      snoutLen: 0.84,
      snoutWid: 0.32,
      backY: 1.08,
      backZ: -0.2,
      backWidth: 1.5,
      tailBreakZ: -1.85,
      tailRadius: 0.26,
      isQuadruped: false,
    };
  }

  if (species === 'stegosaurus') {
    const dorsal = new THREE.Color('#354d38');
    const lateral = new THREE.Color('#5a7052');
    const ventral = new THREE.Color('#a4aa8b');
    const plateColor = new THREE.Color('#964a30');
    bodyPivot.position.set(0, 1.76, 0);

    const torso = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0.0, -1.95), rx: 0.68, ryTop: 0.88, ryBot: 0.58 },
        { center: new THREE.Vector3(0, 0.38, -0.4), rx: 1.06, ryTop: 1.32, ryBot: 0.86 },
        { center: new THREE.Vector3(0, 0.14, 1.25), rx: 0.78, ryTop: 0.88, ryBot: 0.66 },
      ],
      radialSegments: 20,
      curveSubdivisions: 16,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
    });
    bodyPivot.add(new THREE.Mesh(torso, skinMat));

    // Sculpted beveled diamond dorsal plates!
    const plateGeo = createBeveledStegoPlateGeo();
    disposables.push(plateGeo);
    for (let i = 0; i < 8; i++) {
      const z = -1.75 + i * 0.45;
      const hScale = 1.48 - Math.abs(i - 3.5) * 0.22;
      const plate = new THREE.Mesh(plateGeo, skinMat);
      plate.position.set(i % 2 === 0 ? -0.18 : 0.18, 1.18 + hScale * 0.38, z);
      plate.scale.set(1.0, hScale * 1.15, hScale);
      plate.rotation.z = i % 2 === 0 ? 0.12 : -0.12;
      fillVertexCol(plate.geometry, plateColor);
      bodyPivot.add(plate);
    }

    const legPos = [
      [-0.72, -0.12, 1.05, 1.64, 0.14],
      [0.72, -0.12, 1.05, 1.64, 0.14],
      [-0.78, 0.04, -1.15, 1.8, 0.18],
      [0.78, 0.04, -1.15, 1.8, 0.18],
    ];
    legPos.forEach(([lx, ly, lz, drop, kf]) => {
      const l = buildSegmentedLeg(
        bodyPivot,
        lx,
        ly,
        lz,
        drop,
        0.35,
        0.26,
        0.28,
        kf,
        dorsal,
        lateral,
        ventral,
        skinMat,
        hornMat,
        false,
      );
      legPivots.push(l.hip);
      legKneePivots.push(l.knee);
    });

    neckPivot.position.set(0, -0.02, 1.2);
    bodyPivot.add(neckPivot);
    const neckGeo = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, 0), rx: 0.44, ryTop: 0.44, ryBot: 0.38 },
        { center: new THREE.Vector3(0, -0.12, 0.72), rx: 0.28, ryTop: 0.28, ryBot: 0.24 },
      ],
      radialSegments: 14,
      curveSubdivisions: 8,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
    });
    neckPivot.add(new THREE.Mesh(neckGeo, skinMat));

    headPivot.position.set(0, -0.12, 0.72);
    neckPivot.add(headPivot);
    const headGeo = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, -0.08), rx: 0.26, ryTop: 0.26, ryBot: 0.2 },
        { center: new THREE.Vector3(0, -0.08, 0.62), rx: 0.14, ryTop: 0.15, ryBot: 0.11 },
      ],
      radialSegments: 14,
      curveSubdivisions: 8,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
    });
    headPivot.add(new THREE.Mesh(headGeo, skinMat));
    [1, -1].forEach((s) => {
      const e = new THREE.Mesh(new THREE.SphereGeometry(0.065, 8, 8), eyeMat);
      e.position.set(s * 0.22, 0.04, 0.26);
      headPivot.add(e);
    });

    tailPivot.position.set(0, 0.12, -1.85);
    bodyPivot.add(tailPivot);
    const t1 = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, 0.2), rx: 0.52, ryTop: 0.52, ryBot: 0.42 },
        { center: new THREE.Vector3(0, -0.1, -1.6), rx: 0.28, ryTop: 0.28, ryBot: 0.22 },
      ],
      radialSegments: 14,
      curveSubdivisions: 10,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
    });
    tailPivot.add(new THREE.Mesh(t1, skinMat));

    tailTipPivot.position.set(0, -0.1, -1.55);
    tailPivot.add(tailTipPivot);
    const t2 = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, 0.05), rx: 0.28, ryTop: 0.28, ryBot: 0.22 },
        { center: new THREE.Vector3(0, -0.12, -1.68), rx: 0.08, ryTop: 0.08, ryBot: 0.07 },
      ],
      radialSegments: 12,
      curveSubdivisions: 10,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
      closeEnd: true,
    });
    tailTipPivot.add(new THREE.Mesh(t2, skinMat));

    const spikeGeo = buildCurvedCone(0.075, 0.92, -0.05, 8, 6);
    [-0.95, -1.42].forEach((tz) => {
      [1, -1].forEach((side) => {
        const sp = new THREE.Mesh(spikeGeo, hornMat);
        sp.position.set(side * 0.14, 0.02, tz);
        sp.rotation.z = -side * Math.PI * 0.34;
        sp.rotation.x = -0.35;
        tailTipPivot.add(sp);
      });
    });

    return {
      headOffset: new THREE.Vector3(0, -0.12, 0.72),
      eyeX: 0.22,
      eyeY: 0.04,
      eyeZ: 0.26,
      snoutLen: 0.52,
      snoutWid: 0.2,
      backY: 1.4,
      backZ: -0.35,
      backWidth: 1.55,
      tailBreakZ: -1.55,
      tailRadius: 0.24,
      isQuadruped: true,
    };
  }

  if (species === 'ankylosaurus') {
    const dorsal = new THREE.Color('#473f39');
    const lateral = new THREE.Color('#6b6157');
    const ventral = new THREE.Color('#958a7c');
    bodyPivot.position.set(0, 1.15, 0);

    const torso = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0.0, -1.7), rx: 0.92, ryTop: 0.7, ryBot: 0.42 },
        { center: new THREE.Vector3(0, 0.14, 0.0), rx: 1.48, ryTop: 0.9, ryBot: 0.5 },
        { center: new THREE.Vector3(0, 0.06, 1.5), rx: 1.0, ryTop: 0.72, ryBot: 0.45 },
      ],
      radialSegments: 20,
      curveSubdivisions: 16,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
    });
    bodyPivot.add(new THREE.Mesh(torso, skinMat));

    // Hexagonal armor osteoderm dome rows & flank spikes!
    const scuteGeo = new THREE.CylinderGeometry(0.18, 0.24, 0.14, 6);
    disposables.push(scuteGeo);
    for (let r = 0; r < 5; r++) {
      const rz = -1.15 + r * 0.58;
      [-0.78, -0.36, 0, 0.36, 0.78].forEach((rx) => {
        const sc = new THREE.Mesh(scuteGeo, hornMat);
        sc.position.set(rx, 0.76 - Math.abs(rx) * 0.22, rz);
        sc.rotation.z = -rx * 0.35;
        bodyPivot.add(sc);
      });
    }

    const spikeGeo = buildCurvedCone(0.14, 0.48, -0.06, 6, 4);
    for (let i = 0; i < 4; i++) {
      const z = -1.1 + i * 0.72;
      [1, -1].forEach((side) => {
        const s = new THREE.Mesh(spikeGeo, hornMat);
        s.position.set(side * 1.32, 0.15, z);
        s.rotation.z = -side * Math.PI * 0.46;
        bodyPivot.add(s);
      });
    }

    const legPos = [
      [-0.92, -0.06, 1.05, 1.09],
      [0.92, -0.06, 1.05, 1.09],
      [-0.95, -0.06, -1.05, 1.09],
      [0.95, -0.06, -1.05, 1.09],
    ];
    legPos.forEach(([lx, ly, lz, drop]) => {
      const l = buildSegmentedLeg(
        bodyPivot,
        lx,
        ly,
        lz,
        drop,
        0.3,
        0.24,
        0.26,
        0.1,
        dorsal,
        lateral,
        ventral,
        skinMat,
        hornMat,
        false,
      );
      legPivots.push(l.hip);
      legKneePivots.push(l.knee);
    });

    neckPivot.position.set(0, 0.06, 1.44);
    bodyPivot.add(neckPivot);
    const neckGeo = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, -0.08), rx: 0.74, ryTop: 0.56, ryBot: 0.42 },
        { center: new THREE.Vector3(0, -0.02, 0.35), rx: 0.65, ryTop: 0.5, ryBot: 0.38 },
      ],
      radialSegments: 14,
      curveSubdivisions: 8,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
    });
    neckPivot.add(new THREE.Mesh(neckGeo, skinMat));

    headPivot.position.set(0, -0.02, 0.35);
    neckPivot.add(headPivot);
    const headGeo = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, -0.05), rx: 0.64, ryTop: 0.5, ryBot: 0.36 },
        { center: new THREE.Vector3(0, -0.06, 0.72), rx: 0.42, ryTop: 0.36, ryBot: 0.24 },
      ],
      radialSegments: 16,
      curveSubdivisions: 10,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
    });
    headPivot.add(new THREE.Mesh(headGeo, skinMat));
    [1, -1].forEach((side) => {
      const h = new THREE.Mesh(spikeGeo, hornMat);
      h.position.set(side * 0.56, 0.16, 0.08);
      h.rotation.z = -side * Math.PI * 0.4;
      h.rotation.x = -0.35;
      headPivot.add(h);
      const e = new THREE.Mesh(new THREE.SphereGeometry(0.065, 8, 8), eyeMat);
      e.position.set(side * 0.46, 0.05, 0.38);
      headPivot.add(e);
    });

    tailPivot.position.set(0, 0.02, -1.65);
    bodyPivot.add(tailPivot);
    const t1 = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, 0.1), rx: 0.46, ryTop: 0.42, ryBot: 0.34 },
        { center: new THREE.Vector3(0, -0.06, -1.3), rx: 0.24, ryTop: 0.22, ryBot: 0.2 },
      ],
      radialSegments: 12,
      curveSubdivisions: 8,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
    });
    tailPivot.add(new THREE.Mesh(t1, skinMat));
    tailTipPivot.position.set(0, -0.06, -1.25);
    tailPivot.add(tailTipPivot);
    const t2 = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, 0.05), rx: 0.22, ryTop: 0.2, ryBot: 0.18 },
        { center: new THREE.Vector3(0, -0.04, -1.35), rx: 0.16, ryTop: 0.15, ryBot: 0.14 },
      ],
      radialSegments: 10,
      curveSubdivisions: 8,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
    });
    tailTipPivot.add(new THREE.Mesh(t2, skinMat));
    const club = new THREE.Mesh(new THREE.SphereGeometry(0.48, 12, 10), hornMat);
    club.scale.set(1.42, 0.72, 1.2);
    club.position.set(0, -0.04, -1.52);
    tailTipPivot.add(club);

    return {
      headOffset: new THREE.Vector3(0, -0.02, 0.35),
      eyeX: 0.46,
      eyeY: 0.05,
      eyeZ: 0.38,
      snoutLen: 0.62,
      snoutWid: 0.36,
      backY: 0.96,
      backZ: 0.0,
      backWidth: 1.75,
      tailBreakZ: -1.25,
      tailRadius: 0.22,
      isQuadruped: true,
    };
  }

  if (species === 'therizinosaurus') {
    const dorsal = new THREE.Color('#282320');
    const lateral = new THREE.Color('#5a4836');
    const ventral = new THREE.Color('#b4a586');
    const plumeCol = new THREE.Color('#302a24');
    bodyPivot.position.set(0, 2.52, 0);

    const torso = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, -0.1, -1.5), rx: 0.88, ryTop: 0.98, ryBot: 0.82 },
        { center: new THREE.Vector3(0, 0.38, -0.1), rx: 1.15, ryTop: 1.28, ryBot: 1.02 },
        { center: new THREE.Vector3(0, 0.74, 1.15), rx: 0.82, ryTop: 0.88, ryBot: 0.74 },
      ],
      radialSegments: 18,
      curveSubdivisions: 14,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
    });
    bodyPivot.add(new THREE.Mesh(torso, skinMat));

    // Shoulder/back plumage tufts
    const tuftGeo = buildCurvedCone(0.08, 0.65, -0.22, 6, 4);
    disposables.push(tuftGeo);
    for (let i = 0; i < 6; i++) {
      const t = new THREE.Mesh(tuftGeo, featherMat);
      t.position.set((i % 2 === 0 ? -1 : 1) * 0.24, 1.18 - i * 0.08, 0.9 - i * 0.42);
      t.rotation.x = -0.85;
      bodyPivot.add(t);
    }

    [1, -1].forEach((side) => {
      const l = buildSegmentedLeg(
        bodyPivot,
        side * 0.78,
        -0.08,
        -0.45,
        2.44,
        0.4,
        0.28,
        0.3,
        0.36,
        dorsal,
        lateral,
        ventral,
        skinMat,
        hornMat,
        false,
      );
      legPivots.push(l.hip);
      legKneePivots.push(l.knee);

      // Iconic feathered arms with 1.35m giant curved keratin claws!
      const arm = buildArticulatedBipedArm(
        bodyPivot,
        side as 1 | -1,
        0.86,
        0.52,
        1.05,
        0.68,
        0.72,
        0.2,
        1.32,
        plumeCol,
        lateral,
        ventral,
        skinMat,
        hornMat,
        featherMat,
      );
      armPivots.push(arm.shoulder);
      armDistals.push(arm.distal);
    });

    neckPivot.position.set(0, 0.82, 1.1);
    bodyPivot.add(neckPivot);
    const neckGeo = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, 0), rx: 0.48, ryTop: 0.5, ryBot: 0.44 },
        { center: new THREE.Vector3(0, 1.5, 0.52), rx: 0.34, ryTop: 0.36, ryBot: 0.3 },
        { center: new THREE.Vector3(0, 2.25, 0.98), rx: 0.28, ryTop: 0.3, ryBot: 0.24 },
      ],
      radialSegments: 14,
      curveSubdivisions: 12,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
    });
    neckPivot.add(new THREE.Mesh(neckGeo, skinMat));

    headPivot.position.set(0, 2.25, 0.98);
    neckPivot.add(headPivot);
    const headGeo = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, -0.06), rx: 0.28, ryTop: 0.32, ryBot: 0.22 },
        { center: new THREE.Vector3(0, -0.06, 0.65), rx: 0.18, ryTop: 0.18, ryBot: 0.14 },
      ],
      radialSegments: 14,
      curveSubdivisions: 10,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
    });
    headPivot.add(new THREE.Mesh(headGeo, skinMat));
    [1, -1].forEach((side) => {
      const e = new THREE.Mesh(new THREE.SphereGeometry(0.065, 8, 8), eyeMat);
      e.position.set(side * 0.22, 0.12, 0.22);
      headPivot.add(e);
    });

    tailPivot.position.set(0, -0.08, -1.45);
    bodyPivot.add(tailPivot);
    const t1 = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, 0.15), rx: 0.56, ryTop: 0.56, ryBot: 0.48 },
        { center: new THREE.Vector3(0, -0.08, -1.2), rx: 0.28, ryTop: 0.28, ryBot: 0.24 },
      ],
      radialSegments: 12,
      curveSubdivisions: 8,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
    });
    tailPivot.add(new THREE.Mesh(t1, skinMat));
    tailTipPivot.position.set(0, -0.08, -1.18);
    tailPivot.add(tailTipPivot);
    const t2 = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, 0.05), rx: 0.26, ryTop: 0.26, ryBot: 0.22 },
        { center: new THREE.Vector3(0, -0.08, -1.15), rx: 0.08, ryTop: 0.1, ryBot: 0.08 },
      ],
      radialSegments: 10,
      curveSubdivisions: 8,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
      closeEnd: true,
    });
    tailTipPivot.add(new THREE.Mesh(t2, skinMat));
    const tailFan = new THREE.Mesh(new THREE.CylinderGeometry(0.52, 0.18, 0.08, 10), featherMat);
    tailFan.position.set(0, -0.06, -1.15);
    tailTipPivot.add(tailFan);

    return {
      headOffset: new THREE.Vector3(0, 2.25, 0.98),
      eyeX: 0.22,
      eyeY: 0.12,
      eyeZ: 0.22,
      snoutLen: 0.62,
      snoutWid: 0.22,
      backY: 1.25,
      backZ: 0.1,
      backWidth: 1.65,
      tailBreakZ: -1.18,
      tailRadius: 0.25,
      isQuadruped: false,
    };
  }

  if (species === 'pachycephalosaurus') {
    const dorsal = new THREE.Color('#4a4332');
    const lateral = new THREE.Color('#70664d');
    const ventral = new THREE.Color('#b6ae96');
    bodyPivot.position.set(0, 1.48, 0);

    const torso = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0.0, -1.1), rx: 0.44, ryTop: 0.48, ryBot: 0.38 },
        { center: new THREE.Vector3(0, 0.1, 0.0), rx: 0.58, ryTop: 0.64, ryBot: 0.5 },
        { center: new THREE.Vector3(0, 0.16, 0.95), rx: 0.44, ryTop: 0.46, ryBot: 0.38 },
      ],
      radialSegments: 16,
      curveSubdivisions: 10,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
    });
    bodyPivot.add(new THREE.Mesh(torso, skinMat));

    [1, -1].forEach((side) => {
      const l = buildSegmentedLeg(
        bodyPivot,
        side * 0.44,
        0.02,
        -0.18,
        1.5,
        0.26,
        0.16,
        0.18,
        0.26,
        dorsal,
        lateral,
        ventral,
        skinMat,
        hornMat,
        false,
      );
      legPivots.push(l.hip);
      legKneePivots.push(l.knee);

      const arm = buildArticulatedBipedArm(
        bodyPivot,
        side as 1 | -1,
        0.4,
        -0.02,
        0.72,
        0.34,
        0.34,
        0.1,
        0.18,
        dorsal,
        lateral,
        ventral,
        skinMat,
        hornMat,
      );
      armPivots.push(arm.shoulder);
      armDistals.push(arm.distal);
    });

    neckPivot.position.set(0, 0.18, 0.92);
    bodyPivot.add(neckPivot);
    const neckGeo = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, 0), rx: 0.28, ryTop: 0.3, ryBot: 0.26 },
        { center: new THREE.Vector3(0, 0.24, 0.42), rx: 0.26, ryTop: 0.26, ryBot: 0.22 },
      ],
      radialSegments: 12,
      curveSubdivisions: 8,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
    });
    neckPivot.add(new THREE.Mesh(neckGeo, skinMat));

    headPivot.position.set(0, 0.24, 0.42);
    neckPivot.add(headPivot);
    const headGeo = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, -0.05), rx: 0.28, ryTop: 0.28, ryBot: 0.22 },
        { center: new THREE.Vector3(0, -0.06, 0.56), rx: 0.16, ryTop: 0.16, ryBot: 0.12 },
      ],
      radialSegments: 14,
      curveSubdivisions: 8,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
    });
    headPivot.add(new THREE.Mesh(headGeo, skinMat));
    const dome = new THREE.Mesh(new THREE.SphereGeometry(0.32, 14, 10), hornMat);
    dome.scale.set(0.88, 0.72, 1.15);
    dome.position.set(0, 0.22, 0.14);
    headPivot.add(dome);
    [1, -1].forEach((side) => {
      const e = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 8), eyeMat);
      e.position.set(side * 0.24, 0.06, 0.24);
      headPivot.add(e);
    });

    tailPivot.position.set(0, 0.06, -1.04);
    bodyPivot.add(tailPivot);
    const t1 = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, 0.1), rx: 0.32, ryTop: 0.32, ryBot: 0.26 },
        { center: new THREE.Vector3(0, 0.02, -1.1), rx: 0.18, ryTop: 0.18, ryBot: 0.14 },
      ],
      radialSegments: 10,
      curveSubdivisions: 6,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
    });
    tailPivot.add(new THREE.Mesh(t1, skinMat));
    tailTipPivot.position.set(0, 0.02, -1.06);
    tailPivot.add(tailTipPivot);
    const t2 = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, 0.05), rx: 0.18, ryTop: 0.18, ryBot: 0.14 },
        { center: new THREE.Vector3(0, 0, -1.18), rx: 0.05, ryTop: 0.06, ryBot: 0.05 },
      ],
      radialSegments: 10,
      curveSubdivisions: 6,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
      closeEnd: true,
    });
    tailTipPivot.add(new THREE.Mesh(t2, skinMat));

    return {
      headOffset: new THREE.Vector3(0, 0.24, 0.42),
      eyeX: 0.24,
      eyeY: 0.06,
      eyeZ: 0.24,
      snoutLen: 0.56,
      snoutWid: 0.2,
      backY: 0.7,
      backZ: 0,
      backWidth: 1.0,
      tailBreakZ: -1.06,
      tailRadius: 0.16,
      isQuadruped: false,
    };
  }

  // ==================== DETAILED PREDATORS ====================
  if (species === 'allosaurus') {
    const dorsal = new THREE.Color('#3b2824');
    const lateral = new THREE.Color('#704437');
    const ventral = new THREE.Color('#a68572');
    bodyPivot.position.set(0, 2.18, 0);

    const torso = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0.06, -1.75), rx: 0.64, ryTop: 0.74, ryBot: 0.58 },
        { center: new THREE.Vector3(0, 0.16, -0.2), rx: 0.86, ryTop: 0.94, ryBot: 0.76 },
        { center: new THREE.Vector3(0, 0.28, 1.35), rx: 0.66, ryTop: 0.74, ryBot: 0.58 },
      ],
      radialSegments: 20,
      curveSubdivisions: 16,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
    });
    bodyPivot.add(new THREE.Mesh(torso, skinMat));

    const ridgeGeo = buildCurvedCone(0.045, 0.36, -0.1, 5, 4);
    disposables.push(ridgeGeo);
    for (let i = 0; i < 8; i++) {
      const sp = new THREE.Mesh(ridgeGeo, hornMat);
      sp.position.set(0, 0.95 - Math.abs(i - 3) * 0.04, -1.4 + i * 0.38);
      sp.rotation.x = -0.35;
      bodyPivot.add(sp);
    }

    [1, -1].forEach((side) => {
      const l = buildSegmentedLeg(
        bodyPivot,
        side * 0.64,
        0.05,
        -0.35,
        2.23,
        0.38,
        0.24,
        0.24,
        0.38,
        dorsal,
        lateral,
        ventral,
        skinMat,
        hornMat,
        true,
      );
      legPivots.push(l.hip);
      legKneePivots.push(l.knee);

      const arm = buildArticulatedBipedArm(
        bodyPivot,
        side as 1 | -1,
        0.58,
        -0.02,
        1.1,
        0.5,
        0.56,
        0.15,
        0.38,
        dorsal,
        lateral,
        ventral,
        skinMat,
        hornMat,
      );
      armPivots.push(arm.shoulder);
      armDistals.push(arm.distal);
    });

    neckPivot.position.set(0, 0.35, 1.25);
    bodyPivot.add(neckPivot);
    const neckGeo = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, 0), rx: 0.48, ryTop: 0.5, ryBot: 0.42 },
        { center: new THREE.Vector3(0, 0.36, 0.66), rx: 0.42, ryTop: 0.46, ryBot: 0.36 },
      ],
      radialSegments: 16,
      curveSubdivisions: 10,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
    });
    neckPivot.add(new THREE.Mesh(neckGeo, skinMat));

    headPivot.position.set(0, 0.36, 0.66);
    neckPivot.add(headPivot);
    const headGeo = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, -0.08), rx: 0.44, ryTop: 0.48, ryBot: 0.28 },
        { center: new THREE.Vector3(0, -0.04, 0.98), rx: 0.26, ryTop: 0.34, ryBot: 0.16 },
      ],
      radialSegments: 18,
      curveSubdivisions: 12,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
    });
    headPivot.add(new THREE.Mesh(headGeo, skinMat));

    const browGeo = buildCurvedCone(0.09, 0.36, -0.1, 6, 4);
    [1, -1].forEach((side) => {
      const cr = new THREE.Mesh(browGeo, hornMat);
      cr.position.set(side * 0.25, 0.34, 0.28);
      cr.rotation.x = 0.28;
      headPivot.add(cr);
      const e = new THREE.Mesh(new THREE.SphereGeometry(0.07, 8, 8), eyeMat);
      e.position.set(side * 0.34, 0.12, 0.3);
      headPivot.add(e);
    });

    tailPivot.position.set(0, 0.08, -1.65);
    bodyPivot.add(tailPivot);
    const t1 = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, 0.15), rx: 0.48, ryTop: 0.5, ryBot: 0.4 },
        { center: new THREE.Vector3(0, 0.04, -2.0), rx: 0.24, ryTop: 0.26, ryBot: 0.2 },
      ],
      radialSegments: 14,
      curveSubdivisions: 10,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
    });
    tailPivot.add(new THREE.Mesh(t1, skinMat));
    tailTipPivot.position.set(0, 0.04, -1.96);
    tailPivot.add(tailTipPivot);
    const t2 = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, 0.06), rx: 0.24, ryTop: 0.26, ryBot: 0.2 },
        { center: new THREE.Vector3(0, -0.04, -2.1), rx: 0.05, ryTop: 0.06, ryBot: 0.05 },
      ],
      radialSegments: 12,
      curveSubdivisions: 10,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
      closeEnd: true,
    });
    tailTipPivot.add(new THREE.Mesh(t2, skinMat));

    return {
      headOffset: new THREE.Vector3(0, 0.36, 0.66),
      eyeX: 0.34,
      eyeY: 0.12,
      eyeZ: 0.3,
      snoutLen: 0.92,
      snoutWid: 0.28,
      backY: 0.96,
      backZ: -0.2,
      backWidth: 1.4,
      tailBreakZ: -1.96,
      tailRadius: 0.22,
      isQuadruped: false,
    };
  }

  if (species === 'raptor') {
    const dorsal = new THREE.Color('#23343b');
    const lateral = new THREE.Color('#3b555f');
    const ventral = new THREE.Color('#86999d');
    const stripeCol = new THREE.Color('#142024');
    bodyPivot.position.set(0, 1.34, 0);

    const torso = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0.0, -0.95), rx: 0.34, ryTop: 0.4, ryBot: 0.3 },
        { center: new THREE.Vector3(0, 0.08, 0.0), rx: 0.44, ryTop: 0.5, ryBot: 0.38 },
        { center: new THREE.Vector3(0, 0.14, 0.85), rx: 0.34, ryTop: 0.38, ryBot: 0.3 },
      ],
      radialSegments: 16,
      curveSubdivisions: 12,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
      colorMod: (u, theta, c) => {
        if (Math.sin(u * 28) > 0.35 && Math.sin(theta) > -0.1) c.lerp(stripeCol, 0.65);
      },
    });
    bodyPivot.add(new THREE.Mesh(torso, skinMat));

    [1, -1].forEach((side) => {
      const l = buildSegmentedLeg(
        bodyPivot,
        side * 0.34,
        0.02,
        -0.15,
        1.36,
        0.2,
        0.13,
        0.14,
        0.25,
        dorsal,
        lateral,
        ventral,
        skinMat,
        hornMat,
        true,
        true, // raised sickle claw!
      );
      legPivots.push(l.hip);
      legKneePivots.push(l.knee);

      const arm = buildArticulatedBipedArm(
        bodyPivot,
        side as 1 | -1,
        0.34,
        -0.02,
        0.65,
        0.34,
        0.4,
        0.09,
        0.26,
        dorsal,
        lateral,
        ventral,
        skinMat,
        hornMat,
        featherMat,
      );
      armPivots.push(arm.shoulder);
      armDistals.push(arm.distal);
    });

    neckPivot.position.set(0, 0.18, 0.78);
    bodyPivot.add(neckPivot);
    const neckGeo = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, 0), rx: 0.24, ryTop: 0.26, ryBot: 0.22 },
        { center: new THREE.Vector3(0, 0.32, 0.38), rx: 0.2, ryTop: 0.22, ryBot: 0.18 },
      ],
      radialSegments: 12,
      curveSubdivisions: 8,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
    });
    neckPivot.add(new THREE.Mesh(neckGeo, skinMat));

    headPivot.position.set(0, 0.32, 0.38);
    neckPivot.add(headPivot);
    const headGeo = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, -0.05), rx: 0.22, ryTop: 0.24, ryBot: 0.16 },
        { center: new THREE.Vector3(0, -0.04, 0.62), rx: 0.12, ryTop: 0.15, ryBot: 0.1 },
      ],
      radialSegments: 14,
      curveSubdivisions: 10,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
    });
    headPivot.add(new THREE.Mesh(headGeo, skinMat));
    // Feather head crest!
    const crestGeo = buildCurvedCone(0.045, 0.34, -0.15, 5, 4);
    for (let i = 0; i < 4; i++) {
      const f = new THREE.Mesh(crestGeo, featherMat);
      f.position.set(0, 0.2, -0.02 + i * 0.08);
      f.rotation.x = -0.95;
      headPivot.add(f);
    }
    [1, -1].forEach((side) => {
      const e = new THREE.Mesh(new THREE.SphereGeometry(0.048, 8, 8), eyeMat);
      e.position.set(side * 0.18, 0.08, 0.16);
      headPivot.add(e);
    });

    tailPivot.position.set(0, 0.04, -0.9);
    bodyPivot.add(tailPivot);
    const t1 = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, 0.1), rx: 0.26, ryTop: 0.26, ryBot: 0.22 },
        { center: new THREE.Vector3(0, 0.04, -1.35), rx: 0.12, ryTop: 0.12, ryBot: 0.1 },
      ],
      radialSegments: 12,
      curveSubdivisions: 8,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
    });
    tailPivot.add(new THREE.Mesh(t1, skinMat));
    tailTipPivot.position.set(0, 0.04, -1.32);
    tailPivot.add(tailTipPivot);
    const t2 = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, 0.04), rx: 0.12, ryTop: 0.12, ryBot: 0.1 },
        { center: new THREE.Vector3(0, 0.0, -1.28), rx: 0.04, ryTop: 0.04, ryBot: 0.04 },
      ],
      radialSegments: 10,
      curveSubdivisions: 8,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
      closeEnd: true,
    });
    tailTipPivot.add(new THREE.Mesh(t2, skinMat));
    const tailFan = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.12, 0.06, 8), featherMat);
    tailFan.position.set(0, 0.0, -1.2);
    tailTipPivot.add(tailFan);

    return {
      headOffset: new THREE.Vector3(0, 0.32, 0.38),
      eyeX: 0.18,
      eyeY: 0.08,
      eyeZ: 0.16,
      snoutLen: 0.6,
      snoutWid: 0.15,
      backY: 0.54,
      backZ: 0,
      backWidth: 0.85,
      tailBreakZ: -1.32,
      tailRadius: 0.12,
      isQuadruped: false,
    };
  }

  if (species === 'carnotaurus') {
    const dorsal = new THREE.Color('#571b19');
    const lateral = new THREE.Color('#963129');
    const ventral = new THREE.Color('#c29175');
    bodyPivot.position.set(0, 2.32, 0);

    const torso = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0.08, -1.85), rx: 0.64, ryTop: 0.74, ryBot: 0.56 },
        { center: new THREE.Vector3(0, 0.18, -0.2), rx: 0.84, ryTop: 0.94, ryBot: 0.76 },
        { center: new THREE.Vector3(0, 0.26, 1.3), rx: 0.66, ryTop: 0.74, ryBot: 0.58 },
      ],
      radialSegments: 18,
      curveSubdivisions: 14,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
    });
    bodyPivot.add(new THREE.Mesh(torso, skinMat));

    [1, -1].forEach((side) => {
      const l = buildSegmentedLeg(
        bodyPivot,
        side * 0.62,
        0.05,
        -0.35,
        2.37,
        0.36,
        0.22,
        0.22,
        0.4,
        dorsal,
        lateral,
        ventral,
        skinMat,
        hornMat,
        true,
      );
      legPivots.push(l.hip);
      legKneePivots.push(l.knee);

      // Stubby signature Carnotaurus arms!
      const arm = buildArticulatedBipedArm(
        bodyPivot,
        side as 1 | -1,
        0.58,
        -0.06,
        1.14,
        0.24,
        0.2,
        0.09,
        0.1,
        dorsal,
        lateral,
        ventral,
        skinMat,
        hornMat,
      );
      armPivots.push(arm.shoulder);
      armDistals.push(arm.distal);
    });

    neckPivot.position.set(0, 0.32, 1.25);
    bodyPivot.add(neckPivot);
    const neckGeo = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, 0), rx: 0.46, ryTop: 0.5, ryBot: 0.42 },
        { center: new THREE.Vector3(0, 0.42, 0.62), rx: 0.42, ryTop: 0.48, ryBot: 0.38 },
      ],
      radialSegments: 14,
      curveSubdivisions: 10,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
    });
    neckPivot.add(new THREE.Mesh(neckGeo, skinMat));

    headPivot.position.set(0, 0.42, 0.62);
    neckPivot.add(headPivot);
    const headGeo = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, -0.06), rx: 0.44, ryTop: 0.52, ryBot: 0.32 },
        { center: new THREE.Vector3(0, -0.06, 0.72), rx: 0.28, ryTop: 0.38, ryBot: 0.22 },
      ],
      radialSegments: 16,
      curveSubdivisions: 10,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
    });
    headPivot.add(new THREE.Mesh(headGeo, skinMat));

    const bullHornGeo = buildCurvedCone(0.11, 0.66, 0.14, 8, 6);
    [1, -1].forEach((side) => {
      const h = new THREE.Mesh(bullHornGeo, hornMat);
      h.position.set(side * 0.34, 0.42, 0.1);
      h.rotation.z = -side * 0.72;
      h.rotation.x = 0.25;
      headPivot.add(h);
      const e = new THREE.Mesh(new THREE.SphereGeometry(0.065, 8, 8), eyeMat);
      e.position.set(side * 0.36, 0.16, 0.28);
      headPivot.add(e);
    });

    tailPivot.position.set(0, 0.1, -1.75);
    bodyPivot.add(tailPivot);
    const t1 = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, 0.15), rx: 0.5, ryTop: 0.5, ryBot: 0.42 },
        { center: new THREE.Vector3(0, 0.04, -2.0), rx: 0.22, ryTop: 0.24, ryBot: 0.18 },
      ],
      radialSegments: 12,
      curveSubdivisions: 8,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
    });
    tailPivot.add(new THREE.Mesh(t1, skinMat));
    tailTipPivot.position.set(0, 0.04, -1.96);
    tailPivot.add(tailTipPivot);
    const t2 = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, 0.06), rx: 0.22, ryTop: 0.24, ryBot: 0.18 },
        { center: new THREE.Vector3(0, -0.04, -2.1), rx: 0.05, ryTop: 0.06, ryBot: 0.05 },
      ],
      radialSegments: 10,
      curveSubdivisions: 8,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
      closeEnd: true,
    });
    tailTipPivot.add(new THREE.Mesh(t2, skinMat));

    return {
      headOffset: new THREE.Vector3(0, 0.42, 0.62),
      eyeX: 0.36,
      eyeY: 0.16,
      eyeZ: 0.28,
      snoutLen: 0.72,
      snoutWid: 0.28,
      backY: 0.98,
      backZ: -0.2,
      backWidth: 1.4,
      tailBreakZ: -1.96,
      tailRadius: 0.21,
      isQuadruped: false,
    };
  }

  if (species === 'giganotosaurus') {
    const dorsal = new THREE.Color('#1d2724');
    const lateral = new THREE.Color('#3b4f44');
    const ventral = new THREE.Color('#7f8e80');
    bodyPivot.position.set(0, 2.86, 0);

    const torso = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0.1, -2.35), rx: 0.85, ryTop: 0.98, ryBot: 0.78 },
        { center: new THREE.Vector3(0, 0.24, -0.25), rx: 1.15, ryTop: 1.26, ryBot: 1.02 },
        { center: new THREE.Vector3(0, 0.34, 1.75), rx: 0.92, ryTop: 1.02, ryBot: 0.82 },
      ],
      radialSegments: 20,
      curveSubdivisions: 16,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
    });
    bodyPivot.add(new THREE.Mesh(torso, skinMat));

    const ridgeGeo = buildCurvedCone(0.085, 0.46, -0.14, 5, 4);
    for (let i = 0; i < 8; i++) {
      const r = new THREE.Mesh(ridgeGeo, hornMat);
      r.position.set(0, 1.28 - Math.abs(i - 3) * 0.04, -1.95 + i * 0.54);
      r.rotation.x = -0.25;
      bodyPivot.add(r);
    }

    [1, -1].forEach((side) => {
      const l = buildSegmentedLeg(
        bodyPivot,
        side * 0.86,
        0.08,
        -0.45,
        2.94,
        0.48,
        0.3,
        0.3,
        0.44,
        dorsal,
        lateral,
        ventral,
        skinMat,
        hornMat,
        true,
      );
      legPivots.push(l.hip);
      legKneePivots.push(l.knee);

      const arm = buildArticulatedBipedArm(
        bodyPivot,
        side as 1 | -1,
        0.8,
        -0.02,
        1.48,
        0.6,
        0.65,
        0.18,
        0.42,
        dorsal,
        lateral,
        ventral,
        skinMat,
        hornMat,
      );
      armPivots.push(arm.shoulder);
      armDistals.push(arm.distal);
    });

    neckPivot.position.set(0, 0.42, 1.65);
    bodyPivot.add(neckPivot);
    const neckGeo = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, 0), rx: 0.62, ryTop: 0.66, ryBot: 0.54 },
        { center: new THREE.Vector3(0, 0.5, 0.9), rx: 0.54, ryTop: 0.58, ryBot: 0.46 },
      ],
      radialSegments: 16,
      curveSubdivisions: 10,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
    });
    neckPivot.add(new THREE.Mesh(neckGeo, skinMat));

    headPivot.position.set(0, 0.5, 0.9);
    neckPivot.add(headPivot);
    const headGeo = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, -0.08), rx: 0.56, ryTop: 0.62, ryBot: 0.36 },
        { center: new THREE.Vector3(0, -0.08, 1.32), rx: 0.34, ryTop: 0.44, ryBot: 0.2 },
      ],
      radialSegments: 18,
      curveSubdivisions: 12,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
    });
    headPivot.add(new THREE.Mesh(headGeo, skinMat));
    [1, -1].forEach((side) => {
      const e = new THREE.Mesh(new THREE.SphereGeometry(0.085, 8, 8), eyeMat);
      e.position.set(side * 0.46, 0.16, 0.28);
      headPivot.add(e);
    });

    tailPivot.position.set(0, 0.14, -2.2);
    bodyPivot.add(tailPivot);
    const t1 = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, 0.2), rx: 0.66, ryTop: 0.68, ryBot: 0.56 },
        { center: new THREE.Vector3(0, 0.05, -2.6), rx: 0.32, ryTop: 0.34, ryBot: 0.28 },
      ],
      radialSegments: 14,
      curveSubdivisions: 10,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
    });
    tailPivot.add(new THREE.Mesh(t1, skinMat));
    tailTipPivot.position.set(0, 0.05, -2.55);
    tailPivot.add(tailTipPivot);
    const t2 = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, 0.08), rx: 0.32, ryTop: 0.34, ryBot: 0.28 },
        { center: new THREE.Vector3(0, -0.06, -2.75), rx: 0.07, ryTop: 0.08, ryBot: 0.07 },
      ],
      radialSegments: 12,
      curveSubdivisions: 10,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
      closeEnd: true,
    });
    tailTipPivot.add(new THREE.Mesh(t2, skinMat));

    return {
      headOffset: new THREE.Vector3(0, 0.5, 0.9),
      eyeX: 0.46,
      eyeY: 0.16,
      eyeZ: 0.28,
      snoutLen: 1.24,
      snoutWid: 0.38,
      backY: 1.32,
      backZ: -0.2,
      backWidth: 1.9,
      tailBreakZ: -2.55,
      tailRadius: 0.3,
      isQuadruped: false,
    };
  }

  if (species === 'dilophosaurus') {
    const dorsal = new THREE.Color('#274738');
    const lateral = new THREE.Color('#477859');
    const ventral = new THREE.Color('#c8c688');
    const frillCol = new THREE.Color('#e05b28');
    bodyPivot.position.set(0, 1.62, 0);

    const torso = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0.0, -1.15), rx: 0.4, ryTop: 0.44, ryBot: 0.34 },
        { center: new THREE.Vector3(0, 0.08, 0.0), rx: 0.52, ryTop: 0.56, ryBot: 0.44 },
        { center: new THREE.Vector3(0, 0.16, 1.05), rx: 0.4, ryTop: 0.44, ryBot: 0.34 },
      ],
      radialSegments: 14,
      curveSubdivisions: 10,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
    });
    bodyPivot.add(new THREE.Mesh(torso, skinMat));

    [1, -1].forEach((side) => {
      const l = buildSegmentedLeg(
        bodyPivot,
        side * 0.42,
        0.02,
        -0.2,
        1.64,
        0.24,
        0.16,
        0.16,
        0.28,
        dorsal,
        lateral,
        ventral,
        skinMat,
        hornMat,
        true,
      );
      legPivots.push(l.hip);
      legKneePivots.push(l.knee);

      const arm = buildArticulatedBipedArm(
        bodyPivot,
        side as 1 | -1,
        0.4,
        0.0,
        0.82,
        0.38,
        0.42,
        0.1,
        0.24,
        dorsal,
        lateral,
        ventral,
        skinMat,
        hornMat,
      );
      armPivots.push(arm.shoulder);
      armDistals.push(arm.distal);
    });

    neckPivot.position.set(0, 0.22, 0.98);
    bodyPivot.add(neckPivot);
    const neckGeo = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, 0), rx: 0.28, ryTop: 0.3, ryBot: 0.24 },
        { center: new THREE.Vector3(0, 0.45, 0.48), rx: 0.25, ryTop: 0.26, ryBot: 0.2 },
      ],
      radialSegments: 12,
      curveSubdivisions: 8,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
    });
    neckPivot.add(new THREE.Mesh(neckGeo, skinMat));

    headPivot.position.set(0, 0.45, 0.48);
    neckPivot.add(headPivot);
    const headGeo = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, -0.05), rx: 0.25, ryTop: 0.28, ryBot: 0.18 },
        { center: new THREE.Vector3(0, -0.05, 0.78), rx: 0.15, ryTop: 0.2, ryBot: 0.12 },
      ],
      radialSegments: 14,
      curveSubdivisions: 10,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
    });
    headPivot.add(new THREE.Mesh(headGeo, skinMat));

    const frill = new THREE.Mesh(new THREE.CylinderGeometry(0.72, 0.45, 0.08, 18), skinMat);
    frill.rotation.x = Math.PI * 0.44;
    frill.position.set(0, 0.0, -0.06);
    fillVertexCol(frill.geometry, frillCol);
    headPivot.add(frill);

    const crestGeo = new THREE.BoxGeometry(0.05, 0.28, 0.62);
    [1, -1].forEach((side) => {
      const cr = new THREE.Mesh(crestGeo, skinMat);
      cr.position.set(side * 0.12, 0.28, 0.3);
      fillVertexCol(cr.geometry, frillCol);
      headPivot.add(cr);
      const e = new THREE.Mesh(new THREE.SphereGeometry(0.052, 8, 8), eyeMat);
      e.position.set(side * 0.2, 0.08, 0.18);
      headPivot.add(e);
    });

    tailPivot.position.set(0, 0.05, -1.08);
    bodyPivot.add(tailPivot);
    const t1 = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, 0.1), rx: 0.3, ryTop: 0.32, ryBot: 0.26 },
        { center: new THREE.Vector3(0, 0.04, -1.55), rx: 0.15, ryTop: 0.16, ryBot: 0.13 },
      ],
      radialSegments: 12,
      curveSubdivisions: 8,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
    });
    tailPivot.add(new THREE.Mesh(t1, skinMat));
    tailTipPivot.position.set(0, 0.04, -1.52);
    tailPivot.add(tailTipPivot);
    const t2 = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, 0.05), rx: 0.15, ryTop: 0.16, ryBot: 0.13 },
        { center: new THREE.Vector3(0, -0.02, -1.55), rx: 0.04, ryTop: 0.05, ryBot: 0.04 },
      ],
      radialSegments: 10,
      curveSubdivisions: 8,
      defaultDorsal: dorsal,
      defaultLateral: lateral,
      defaultVentral: ventral,
      closeEnd: true,
    });
    tailTipPivot.add(new THREE.Mesh(t2, skinMat));

    return {
      headOffset: new THREE.Vector3(0, 0.45, 0.48),
      eyeX: 0.2,
      eyeY: 0.08,
      eyeZ: 0.18,
      snoutLen: 0.74,
      snoutWid: 0.18,
      backY: 0.62,
      backZ: 0,
      backWidth: 0.9,
      tailBreakZ: -1.52,
      tailRadius: 0.15,
      isQuadruped: false,
    };
  }

  // Default: 'baryonyx' (elongated croc snout + big thumb claws!)
  const dorsal = new THREE.Color('#1f393e');
  const lateral = new THREE.Color('#3b7271');
  const ventral = new THREE.Color('#9fb1a2');
  bodyPivot.position.set(0, 2.08, 0);

  const torso = buildOrganicLoft({
    sections: [
      { center: new THREE.Vector3(0, 0.04, -1.8), rx: 0.56, ryTop: 0.64, ryBot: 0.5 },
      { center: new THREE.Vector3(0, 0.12, -0.2), rx: 0.74, ryTop: 0.8, ryBot: 0.64 },
      { center: new THREE.Vector3(0, 0.18, 1.35), rx: 0.58, ryTop: 0.64, ryBot: 0.52 },
    ],
    radialSegments: 16,
    curveSubdivisions: 14,
    defaultDorsal: dorsal,
    defaultLateral: lateral,
    defaultVentral: ventral,
  });
  bodyPivot.add(new THREE.Mesh(torso, skinMat));

  [1, -1].forEach((side) => {
    const l = buildSegmentedLeg(
      bodyPivot,
      side * 0.58,
      0.02,
      -0.35,
      2.1,
      0.34,
      0.22,
      0.22,
      0.34,
      dorsal,
      lateral,
      ventral,
      skinMat,
      hornMat,
      true,
    );
    legPivots.push(l.hip);
    legKneePivots.push(l.knee);

    const arm = buildArticulatedBipedArm(
      bodyPivot,
      side as 1 | -1,
      0.56,
      0.0,
      1.18,
      0.52,
      0.58,
      0.16,
      0.48,
      dorsal,
      lateral,
      ventral,
      skinMat,
      hornMat,
    );
    armPivots.push(arm.shoulder);
    armDistals.push(arm.distal);
  });

  neckPivot.position.set(0, 0.26, 1.28);
  bodyPivot.add(neckPivot);
  const neckGeo = buildOrganicLoft({
    sections: [
      { center: new THREE.Vector3(0, 0, 0), rx: 0.4, ryTop: 0.44, ryBot: 0.36 },
      { center: new THREE.Vector3(0, 0.34, 0.78), rx: 0.3, ryTop: 0.34, ryBot: 0.26 },
    ],
    radialSegments: 14,
    curveSubdivisions: 10,
    defaultDorsal: dorsal,
    defaultLateral: lateral,
    defaultVentral: ventral,
  });
  neckPivot.add(new THREE.Mesh(neckGeo, skinMat));

  headPivot.position.set(0, 0.34, 0.78);
  neckPivot.add(headPivot);
  const headGeo = buildOrganicLoft({
    sections: [
      { center: new THREE.Vector3(0, 0, -0.05), rx: 0.3, ryTop: 0.34, ryBot: 0.2 },
      { center: new THREE.Vector3(0, -0.04, 1.28), rx: 0.17, ryTop: 0.18, ryBot: 0.12 },
    ],
    radialSegments: 16,
    curveSubdivisions: 12,
    defaultDorsal: dorsal,
    defaultLateral: lateral,
    defaultVentral: ventral,
  });
  headPivot.add(new THREE.Mesh(headGeo, skinMat));
  [1, -1].forEach((side) => {
    const e = new THREE.Mesh(new THREE.SphereGeometry(0.062, 8, 8), eyeMat);
    e.position.set(side * 0.26, 0.12, 0.18);
    headPivot.add(e);
  });

  tailPivot.position.set(0, 0.08, -1.72);
  bodyPivot.add(tailPivot);
  const t1 = buildOrganicLoft({
    sections: [
      { center: new THREE.Vector3(0, 0, 0.15), rx: 0.44, ryTop: 0.48, ryBot: 0.38 },
      { center: new THREE.Vector3(0, 0.04, -2.1), rx: 0.22, ryTop: 0.26, ryBot: 0.2 },
    ],
    radialSegments: 12,
    curveSubdivisions: 10,
    defaultDorsal: dorsal,
    defaultLateral: lateral,
    defaultVentral: ventral,
  });
  tailPivot.add(new THREE.Mesh(t1, skinMat));
  tailTipPivot.position.set(0, 0.04, -2.06);
  tailPivot.add(tailTipPivot);
  const t2 = buildOrganicLoft({
    sections: [
      { center: new THREE.Vector3(0, 0, 0.06), rx: 0.22, ryTop: 0.26, ryBot: 0.2 },
      { center: new THREE.Vector3(0, -0.04, -2.15), rx: 0.05, ryTop: 0.08, ryBot: 0.05 },
    ],
    radialSegments: 10,
    curveSubdivisions: 10,
    defaultDorsal: dorsal,
    defaultLateral: lateral,
    defaultVentral: ventral,
    closeEnd: true,
  });
  tailTipPivot.add(new THREE.Mesh(t2, skinMat));

  return {
    headOffset: new THREE.Vector3(0, 0.34, 0.78),
    eyeX: 0.26,
    eyeY: 0.12,
    eyeZ: 0.18,
    snoutLen: 1.24,
    snoutWid: 0.22,
    backY: 0.84,
    backZ: -0.2,
    backWidth: 1.3,
    tailBreakZ: -2.06,
    tailRadius: 0.21,
    isQuadruped: false,
  };
}

function attachDetailedHeadFeatures(
  species: DinoSpecies,
  headPivot: THREE.Group,
  anchors: SpeciesBuildAnchors,
  hornMat: THREE.Material,
  disposables: Array<{ dispose: () => void }>,
): THREE.Group {
  const carn = CARNIVORE_SPECIES.has(species);
  const sp = {
    x: anchors.eyeX,
    y: anchors.eyeY,
    z: anchors.eyeZ,
    len: anchors.snoutLen,
    wid: anchors.snoutWid,
  };

  const darkNostrilMat = new THREE.MeshStandardMaterial({ color: '#090a09', roughness: 0.9 });
  const mouthCavityMat = new THREE.MeshPhysicalMaterial({
    color: '#520c16',
    roughness: 0.26,
    clearcoat: 0.8,
  });
  const tongueMat = new THREE.MeshPhysicalMaterial({
    color: '#bd4d58',
    roughness: 0.3,
    clearcoat: 0.72,
  });
  const beakMat = new THREE.MeshPhysicalMaterial({
    color: '#2b2822',
    roughness: 0.45,
    clearcoat: 0.3,
  });
  const ridgeMat = new THREE.MeshStandardMaterial({ color: '#262924', roughness: 0.7 });
  disposables.push(darkNostrilMat, mouthCavityMat, tongueMat, beakMat, ridgeMat);

  const nosGeo = new THREE.BoxGeometry(sp.wid * 0.24, sp.wid * 0.22, sp.len * 0.18);
  disposables.push(nosGeo);
  [1, -1].forEach((side) => {
    const n = new THREE.Mesh(nosGeo, darkNostrilMat);
    n.position.set(side * sp.wid * 0.48, sp.y + sp.wid * 0.08, sp.z + sp.len * 0.74);
    headPivot.add(n);

    const brow = new THREE.Mesh(
      new THREE.BoxGeometry(sp.wid * 0.34, sp.wid * 0.18, sp.len * 0.28),
      ridgeMat,
    );
    brow.position.set(side * (sp.x - 0.03), sp.y + sp.wid * 0.42, sp.z + 0.04);
    brow.rotation.z = side * -0.2;
    headPivot.add(brow);
  });

  const jawPivot = new THREE.Group();
  jawPivot.position.set(0, sp.y - sp.wid * 0.52, sp.z + sp.len * 0.04);
  headPivot.add(jawPivot);

  if (carn) {
    const palate = new THREE.Mesh(
      new THREE.BoxGeometry(sp.wid * 1.45, sp.wid * 0.22, sp.len * 0.85),
      mouthCavityMat,
    );
    palate.position.set(0, sp.y - sp.wid * 0.34, sp.z + sp.len * 0.46);
    headPivot.add(palate);

    const lowJaw = new THREE.Mesh(
      new THREE.BoxGeometry(sp.wid * 1.32, sp.wid * 0.34, sp.len * 0.86),
      mouthCavityMat,
    );
    lowJaw.position.set(0, -sp.wid * 0.16, sp.len * 0.42);
    jawPivot.add(lowJaw);

    const tongue = new THREE.Mesh(
      new THREE.BoxGeometry(sp.wid * 0.78, sp.wid * 0.18, sp.len * 0.72),
      tongueMat,
    );
    tongue.position.set(0, sp.wid * 0.06, sp.len * 0.4);
    jawPivot.add(tongue);

    const toothCount = Math.min(7, Math.max(4, Math.round(sp.len * 5.2)));
    const fangGeo = buildCurvedCone(sp.wid * 0.085, sp.wid * 0.42, 0.01, 4, 3);
    disposables.push(fangGeo);
    for (let k = 0; k < toothCount; k++) {
      const fz = sp.len * 0.14 + (k / Math.max(1, toothCount - 1)) * (sp.len * 0.68);
      const fx = sp.wid * (0.66 - (k / toothCount) * 0.26);
      [1, -1].forEach((side) => {
        const up = new THREE.Mesh(fangGeo, hornMat);
        up.position.set(side * fx, sp.y - sp.wid * 0.44, sp.z + fz);
        up.rotation.x = Math.PI;
        headPivot.add(up);

        const lo = new THREE.Mesh(fangGeo, hornMat);
        lo.position.set(side * fx * 0.86, sp.wid * 0.08, fz + 0.04);
        jawPivot.add(lo);
      });
    }
  } else {
    const beakGeo = buildCurvedCone(sp.wid * 0.62, sp.len * 0.42, -0.06, 6, 4);
    const upperBeak = new THREE.Mesh(beakGeo, beakMat);
    upperBeak.position.set(0, sp.y - sp.wid * 0.2, sp.z + sp.len * 0.82);
    upperBeak.rotation.x = Math.PI * 0.56;
    upperBeak.scale.set(1.05, 1.0, 0.65);
    headPivot.add(upperBeak);

    const chinBeak = new THREE.Mesh(
      new THREE.BoxGeometry(sp.wid * 0.96, sp.wid * 0.34, sp.len * 0.58),
      beakMat,
    );
    chinBeak.position.set(0, -sp.wid * 0.14, sp.len * 0.46);
    jawPivot.add(chinBeak);

    const mouthLine = new THREE.Mesh(
      new THREE.BoxGeometry(sp.wid * 1.38, sp.wid * 0.12, sp.len * 0.62),
      darkNostrilMat,
    );
    mouthLine.position.set(0, sp.y - sp.wid * 0.38, sp.z + sp.len * 0.44);
    headPivot.add(mouthLine);

    if (species === 'brachiosaurus') {
      const nasalDome = new THREE.Mesh(new THREE.SphereGeometry(0.28, 10, 8), ridgeMat);
      nasalDome.scale.set(0.85, 1.15, 1.2);
      nasalDome.position.set(0, sp.y + 0.24, sp.z + 0.22);
      headPivot.add(nasalDome);
    } else if (species === 'pachycephalosaurus') {
      const bumpGeo = new THREE.ConeGeometry(0.06, 0.16, 5);
      for (let b = 0; b < 6; b++) {
        const ang = (b / 6) * Math.PI * 2;
        const bm = new THREE.Mesh(bumpGeo, hornMat);
        bm.position.set(Math.cos(ang) * 0.24, sp.y + 0.16, sp.z - 0.12 + Math.sin(ang) * 0.18);
        bm.rotation.x = Math.sin(ang) * 0.7;
        bm.rotation.z = -Math.cos(ang) * 0.7;
        headPivot.add(bm);
      }
    }
  }

  return jawPivot;
}

export function updateHerbivores(
  list: HerbivoreInstance[],
  dt: number,
  elapsed: number,
  eco?: DinoEcosystemContext,
) {
  const maxR = GAME_CONFIG.WORLD_RADIUS - 16;

  for (let i = 0; i < list.length; i++) {
    const h = list[i];
    if (h.startledTimer > 0) h.startledTimer -= dt;
    if (h.combatCooldown > 0) h.combatCooldown -= dt;
    if (h.lungeTimer > 0) h.lungeTimer -= dt;
    if (h.biteTimer > 0) h.biteTimer -= dt;
    if (h.dodgeTimer > 0) h.dodgeTimer -= dt;
    if (h.recoilTimer > 0) h.recoilTimer -= dt;

    if (Math.abs(h.knockVelX) > 0.05 || Math.abs(h.knockVelZ) > 0.05) {
      h.root.position.x += h.knockVelX * dt;
      h.root.position.z += h.knockVelZ * dt;
      h.knockVelX *= Math.exp(-6.0 * dt);
      h.knockVelZ *= Math.exp(-6.0 * dt);
    }

    if (h.knockoutTimer > 0) {
      h.knockoutTimer -= dt;
      h.root.rotation.z = THREE.MathUtils.damp(h.root.rotation.z, Math.PI * 0.44, 6, dt);
      h.neckPivot.rotation.x = 0.25;
      if (h.knockoutTimer <= 0) {
        const respawn = pickWanderPoint(0, 0);
        h.root.position.set(respawn.x, groundHeightAt(respawn.x, respawn.z), respawn.z);
        h.root.rotation.z = 0;
        h.hp = h.maxHp;
        h.knockVelX = 0;
        h.knockVelZ = 0;
        clearHerbivoreWounds(h);
        h.wanderTarget.copy(pickWanderPoint(respawn.x, respawn.z));
      }
      continue;
    }

    h.root.rotation.z = THREE.MathUtils.damp(
      h.root.rotation.z,
      h.dodgeTimer > 0 ? h.dodgeDir * 0.22 : 0,
      7,
      dt,
    );
    const t = elapsed + h.phase;
    const breath = Math.sin(t * 1.45);
    h.bodyPivot.scale.set(1 + breath * 0.015, 1 + breath * 0.012, 1);

    if (h.beaconLight && h.markerRing) {
      if (h.collected) {
        h.beaconLight.intensity = THREE.MathUtils.damp(h.beaconLight.intensity, 0.25, 4, dt);
        (h.markerRing.material as THREE.MeshBasicMaterial).opacity = THREE.MathUtils.damp(
          (h.markerRing.material as THREE.MeshBasicMaterial).opacity,
          0.04,
          4,
          dt,
        );
      } else {
        const shimmer = 0.28 + Math.sin(t * 2.2) * 0.14;
        (h.markerRing.material as THREE.MeshBasicMaterial).opacity = shimmer;
        h.beaconLight.intensity = 1.9 + Math.sin(t * 2.2) * 0.45;
      }
    }

    if (!eco) {
      h.neckPivot.rotation.x = Math.sin(t * 0.6) * 0.15;
      h.neckPivot.rotation.y = Math.sin(t * 0.4) * 0.22;
      h.tailPivot.rotation.y = Math.sin(t * 0.7) * 0.14;
      continue;
    }

    // White Parasitic Rex vs Dinosaur fights — inflicts real zone wounds & dismemberment!
    const distToTrex = Math.hypot(
      eco.trexPos.x - h.root.position.x,
      eco.trexPos.z - h.root.position.z,
    );
    if (
      !eco.trexChasingPlayer &&
      distToTrex < 11.5 &&
      h.combatCooldown <= 0 &&
      !h.beingSampled
    ) {
      const canFightRex = !h.isSampleTarget || Math.random() < 0.38;
      if (canFightRex) {
        h.combatCooldown = 1.05;
        h.lungeTimer = 0.45;
        h.biteTimer = 0.45;
        const dmgToDino = 105 + Math.random() * 45;
        h.hp -= dmgToDino;
        h.recoilTimer = 0.55;
        h.recoilSide = Math.random() < 0.5 ? 1 : -1;
        const shoveD = Math.max(0.1, distToTrex);
        h.knockVelX += ((h.root.position.x - eco.trexPos.x) / shoveD) * 7.8;
        h.knockVelZ += ((h.root.position.z - eco.trexPos.z) / shoveD) * 7.8;
        if (Math.random() < 0.45) {
          h.dodgeTimer = 0.42;
          h.dodgeDir = Math.random() < 0.5 ? 1 : -1;
        }

        const hitInfo = chooseHitZoneAndSide(h.root.position, h.heading, eco.trexPos, true);
        const woundRes = applyHerbivoreWound(h, hitInfo.zone, hitInfo.side, true, _tmpWoundPos);

        const rareArmoredCounter =
          (h.species === 'triceratops' || h.species === 'ankylosaurus') && Math.random() < 0.1;
        eco.onTrexFightStrike(h.root.position.x, h.root.position.z, rareArmoredCounter);
        const distPlayer = Math.hypot(
          eco.playerPos.x - h.root.position.x,
          eco.playerPos.z - h.root.position.z,
        );
        eco.onFightHit(distPlayer, true);
        eco.onBloodBurst?.(
          _tmpWoundPos.x,
          _tmpWoundPos.y,
          _tmpWoundPos.z,
          h.hp <= 0 || woundRes.severed ? 36 : 20,
          h.hp <= 0 || woundRes.severed ? 1.38 : 1.0,
        );

        if (h.hp <= 0) {
          h.knockoutTimer = 22;
          eco.onBloodPuddle?.(h.root.position.x, h.root.position.z, 2.2);
          continue;
        }
        h.startledTimer = 3.5;
      }
    }

    // Dinosaur-vs-Dinosaur skirmishes with zone-specific wounds & severing!
    let fightingRival: HerbivoreInstance | null = null;
    if (!h.beingSampled && h.combatCooldown <= 0) {
      for (let j = i + 1; j < list.length; j++) {
        const other = list[j];
        if (other.knockoutTimer > 0 || other.beingSampled) continue;
        const canClash =
          h.isCarnivore ||
          other.isCarnivore ||
          (!h.isSampleTarget && !other.isSampleTarget);
        if (!canClash) continue;
        const d = Math.hypot(
          other.root.position.x - h.root.position.x,
          other.root.position.z - h.root.position.z,
        );
        if (d < 8.8) {
          fightingRival = other;
          h.combatCooldown = 1.25;
          other.combatCooldown = 1.25;
          h.lungeTimer = 0.56;
          other.lungeTimer = 0.56;
          h.biteTimer = 0.54;
          other.biteTimer = 0.54;
          h.recoilTimer = 0.44;
          other.recoilTimer = 0.44;
          h.recoilSide = Math.random() < 0.5 ? 1 : -1;
          other.recoilSide = -h.recoilSide;
          h.fightStyle = (h.fightStyle + 1) % 3;
          other.fightStyle = (other.fightStyle + 1) % 3;
          const nx = (other.root.position.x - h.root.position.x) / Math.max(0.1, d);
          const nz = (other.root.position.z - h.root.position.z) / Math.max(0.1, d);
          other.knockVelX += nx * 6.5;
          other.knockVelZ += nz * 6.5;
          h.knockVelX -= nx * 5.2;
          h.knockVelZ -= nz * 5.2;
          if (Math.random() < 0.45) {
            other.dodgeTimer = 0.44;
            other.dodgeDir = Math.random() < 0.5 ? 1 : -1;
          }
          if (Math.random() < 0.45) {
            h.dodgeTimer = 0.44;
            h.dodgeDir = Math.random() < 0.5 ? 1 : -1;
          }

          other.hp -= h.attackPower * (0.85 + Math.random() * 0.4);
          h.hp -= other.attackPower * (0.85 + Math.random() * 0.4);

          const hitOther = chooseHitZoneAndSide(
            other.root.position,
            other.heading,
            h.root.position,
            h.attackPower >= 40,
          );
          const resOther = applyHerbivoreWound(
            other,
            hitOther.zone,
            hitOther.side,
            h.attackPower >= 40,
            _tmpWoundPos,
          );
          eco.onBloodBurst?.(
            _tmpWoundPos.x,
            _tmpWoundPos.y,
            _tmpWoundPos.z,
            other.hp <= 0 || resOther.severed ? 26 : 12,
            other.hp <= 0 || resOther.severed ? 1.2 : 0.85,
          );

          const hitSelf = chooseHitZoneAndSide(
            h.root.position,
            h.heading,
            other.root.position,
            other.attackPower >= 40,
          );
          const resSelf = applyHerbivoreWound(
            h,
            hitSelf.zone,
            hitSelf.side,
            other.attackPower >= 40,
            _tmpWoundPos,
          );
          eco.onBloodBurst?.(
            _tmpWoundPos.x,
            _tmpWoundPos.y,
            _tmpWoundPos.z,
            h.hp <= 0 || resSelf.severed ? 26 : 12,
            h.hp <= 0 || resSelf.severed ? 1.2 : 0.85,
          );

          const distPlayer = Math.hypot(
            eco.playerPos.x - h.root.position.x,
            eco.playerPos.z - h.root.position.z,
          );
          eco.onFightHit(distPlayer, false);

          if (other.hp <= 0) {
            other.knockoutTimer = 20;
            eco.onBloodPuddle?.(other.root.position.x, other.root.position.z, 1.9);
          }
          if (h.hp <= 0) {
            h.knockoutTimer = 20;
            eco.onBloodPuddle?.(h.root.position.x, h.root.position.z, 1.9);
          }
          break;
        }
      }
    }

    const baseStats = getDinoStats(h.species);
    let moveSpeed = 0;
    getRotatedHalfExtents(h.hitbox, h.heading, _hExt);
    const dxPlayer = eco.playerPos.x - h.root.position.x;
    const dzPlayer = eco.playerPos.z - h.root.position.z;
    const nearPlayer = Math.abs(dxPlayer) < 26 && Math.abs(dzPlayer) < 26;

    const huntingPlayer =
      h.isCarnivore &&
      !eco.playerSafe1F &&
      nearPlayer &&
      Math.abs(eco.playerPos.y - h.root.position.y) < 3.2;

    if (
      huntingPlayer &&
      h.combatCooldown <= 0 &&
      rectsOverlapXZ(
        h.root.position.x,
        h.root.position.z,
        _hExt.hx + 1.05,
        _hExt.hz + 1.05,
        eco.playerPos.x,
        eco.playerPos.z,
        PLAYER_HITBOX.halfW,
        PLAYER_HITBOX.halfD,
      )
    ) {
      h.combatCooldown = 1.75;
      h.lungeTimer = 0.52;
      h.biteTimer = 0.52;
      eco.onWildCarnivoreBitePlayer?.(baseStats.playerDmg, h.labelKo);
      eco.onBloodBurst?.(eco.playerPos.x, eco.playerPos.y + 1.2, eco.playerPos.z, 8, 0.65);
    }

    if (h.beingSampled) {
      moveSpeed = 0;
    } else if (fightingRival) {
      h.wanderTarget.copy(fightingRival.root.position);
      moveSpeed = baseStats.speed * 0.6;
    } else if (huntingPlayer) {
      h.wanderTarget.copy(eco.playerPos);
      moveSpeed = baseStats.speed * 1.45;
    } else {
      h.wanderTimer -= dt;
      const distTarget = Math.hypot(
        h.wanderTarget.x - h.root.position.x,
        h.wanderTarget.z - h.root.position.z,
      );
      if (h.wanderTimer <= 0 || distTarget < 5) {
        h.wanderTarget.copy(pickWanderPoint(h.root.position.x, h.root.position.z));
        h.wanderTimer = 7 + Math.random() * 8;
      }

      if (h.isCarnivore) {
        let prey: HerbivoreInstance | null = null;
        let bestPreyD = 38;
        for (let j = 0; j < list.length; j++) {
          if (j === i) continue;
          const other = list[j];
          if (other.knockoutTimer > 0) continue;
          const d = Math.hypot(
            other.root.position.x - h.root.position.x,
            other.root.position.z - h.root.position.z,
          );
          if (d < bestPreyD) {
            bestPreyD = d;
            prey = other;
          }
        }
        if (prey) {
          h.wanderTarget.copy(prey.root.position);
        }
      }

      moveSpeed = h.startledTimer > 0 ? baseStats.speed * 1.9 : baseStats.speed;
    }

    // Leg wounds/severing noticeably slow the dinosaur!
    if (h.wounds.leftLegStage >= 2 || h.wounds.rightLegStage >= 2) moveSpeed *= 0.62;
    else if (h.wounds.leftLegStage > 0 || h.wounds.rightLegStage > 0) moveSpeed *= 0.84;

    if (moveSpeed > 0.05) {
      let dirX = h.wanderTarget.x - h.root.position.x;
      let dirZ = h.wanderTarget.z - h.root.position.z;
      const len = Math.hypot(dirX, dirZ) || 1;
      dirX /= len;
      dirZ /= len;

      if (h.dodgeTimer > 0) {
        const sideX = -dirZ * h.dodgeDir;
        const sideZ = dirX * h.dodgeDir;
        dirX += sideX * 1.65;
        dirZ += sideZ * 1.65;
        moveSpeed *= 1.35;
      }

      const aheadX = h.root.position.x + Math.sin(h.heading) * 6.0;
      const aheadZ = h.root.position.z + Math.cos(h.heading) * 6.0;
      if (waterDepthAt(aheadX, aheadZ) > 0.32 || waterDepthAt(h.root.position.x, h.root.position.z) > 0.45) {
        h.wanderTarget.copy(pickWanderPoint(h.root.position.x, h.root.position.z));
        dirX += -dirZ * 0.8 - Math.sin(h.heading) * 1.4;
        dirZ += dirX * 0.8 - Math.cos(h.heading) * 1.4;
      }

      _tmpAvoidDir.set(dirX, 0, dirZ);
      for (let k = 0; k < eco.obstacles.length; k++) {
        const o = eco.obstacles[k];
        const boxPad = o.radius + 0.5;
        addRectAvoidForceXZ(
          h.root.position.x,
          h.root.position.z,
          _hExt.hx + 0.4,
          _hExt.hz + 0.4,
          o.x,
          o.z,
          boxPad,
          boxPad,
          1.7,
          _tmpAvoidDir,
        );
      }

      if (!fightingRival) {
        for (let m = 0; m < list.length; m++) {
          if (m === i) continue;
          const other = list[m];
          if (other.knockoutTimer > 0) continue;
          getRotatedHalfExtents(other.hitbox, other.heading, _oExt);
          addRectAvoidForceXZ(
            h.root.position.x,
            h.root.position.z,
            _hExt.hx + 9.5,
            _hExt.hz + 9.5,
            other.root.position.x,
            other.root.position.z,
            _oExt.hx,
            _oExt.hz,
            2.2,
            _tmpAvoidDir,
          );
        }
      }

      if (eco.houses) {
        for (let k = 0; k < eco.houses.length; k++) {
          const hs = eco.houses[k];
          addRectAvoidForceXZ(
            h.root.position.x,
            h.root.position.z,
            _hExt.hx + 1.2,
            _hExt.hz + 1.2,
            hs.spec.x,
            hs.spec.z,
            6.8,
            6.8,
            2.0,
            _tmpAvoidDir,
          );
        }
      }
      dirX = _tmpAvoidDir.x;
      dirZ = _tmpAvoidDir.z;

      const desiredHeading = Math.atan2(dirX, dirZ);
      let diff = desiredHeading - h.heading;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      h.heading += diff * Math.min(1, dt * 2.6);

      h.root.position.x += Math.sin(h.heading) * moveSpeed * dt;
      h.root.position.z += Math.cos(h.heading) * moveSpeed * dt;

      if (eco.houses) {
        resolveMonsterHouseCollision(eco.houses, h.root.position, 2.0);
      }

      const rad = Math.hypot(h.root.position.x, h.root.position.z);
      if (rad > maxR) {
        h.root.position.x = (h.root.position.x / rad) * maxR;
        h.root.position.z = (h.root.position.z / rad) * maxR;
        h.wanderTarget.set(0, 0, 0);
      }

      const gY = groundHeightAt(h.root.position.x, h.root.position.z);
      h.root.position.y = THREE.MathUtils.damp(h.root.position.y, gY, 8, dt);
      h.root.rotation.y = h.heading;
    }

    // Segmented leg + knee stride + arm swing + limp when leg wounded/severed!
    const isFightingPose = h.lungeTimer > 0 || h.biteTimer > 0;
    h.walkPhase += dt * (moveSpeed > 0.2 ? 2.4 + moveSpeed * 1.3 : isFightingPose ? 7.8 : 0);
    const stride = moveSpeed > 0.2 ? 0.44 : isFightingPose ? 0.34 : 0;
    for (let lpIdx = 0; lpIdx < h.legPivots.length; lpIdx++) {
      const lp = h.legPivots[lpIdx];
      const kp = h.legKneePivots[lpIdx];
      const phaseOffset = lpIdx % 2 === 0 ? 0 : Math.PI;
      const diagonalOffset = lpIdx >= 2 ? Math.PI * 0.5 : 0;
      const ang = h.walkPhase + phaseOffset + diagonalOffset;
      const legInjured =
        (lpIdx % 2 === 0 && h.wounds.leftLegStage > 0) ||
        (lpIdx % 2 === 1 && h.wounds.rightLegStage > 0);
      const sMult = legInjured ? 0.45 : 1.0;
      lp.rotation.x = Math.sin(ang) * stride * sMult;
      if (kp) {
        kp.rotation.x = Math.max(0, Math.cos(ang)) * stride * 0.85 * sMult;
      }
    }

    const lungeNorm = h.lungeTimer > 0 ? Math.sin(Math.min(1, h.lungeTimer / 0.56) * Math.PI) : 0;
    const biteNorm = h.biteTimer > 0 ? Math.sin(Math.min(1, h.biteTimer / 0.54) * Math.PI) : 0;
    const recoilNorm = h.recoilTimer > 0 ? Math.sin(Math.min(1, h.recoilTimer / 0.44) * Math.PI) : 0;

    for (let aIdx = 0; aIdx < h.armPivots.length; aIdx++) {
      const ap = h.armPivots[aIdx];
      ap.rotation.x = 0.22 + Math.sin(h.walkPhase + aIdx * Math.PI) * 0.16 - lungeNorm * 0.48;
    }

    const rearPitch =
      h.fightStyle === 2
        ? -lungeNorm * 0.36 + biteNorm * 0.3
        : lungeNorm * 0.3 - recoilNorm * 0.28;
    const twistYaw =
      h.fightStyle === 1
        ? (lungeNorm * 0.48 - recoilNorm * 0.36) * h.recoilSide
        : -recoilNorm * 0.28 * h.recoilSide;
    h.bodyPivot.rotation.x = THREE.MathUtils.damp(h.bodyPivot.rotation.x, rearPitch, 11, dt);
    h.bodyPivot.rotation.y = THREE.MathUtils.damp(h.bodyPivot.rotation.y, twistYaw, 11, dt);
    h.bodyPivot.rotation.z = THREE.MathUtils.damp(
      h.bodyPivot.rotation.z,
      recoilNorm * 0.28 * h.recoilSide,
      11,
      dt,
    );

    const targetJaw =
      biteNorm > 0.05
        ? biteNorm * (h.isCarnivore ? 0.72 : 0.38)
        : huntingPlayer
          ? 0.28 + Math.sin(t * 9) * 0.1
          : 0.04;
    h.jawPivot.rotation.x = THREE.MathUtils.damp(h.jawPivot.rotation.x, targetJaw, 15, dt);

    const animSpeed = h.startledTimer > 0 ? 2.8 : moveSpeed > 0.2 ? 1.45 : 0.72;
    const lungePitch = lungeNorm * 0.54 - recoilNorm * 0.34;
    h.neckPivot.rotation.x =
      Math.sin(t * animSpeed * 0.8) * 0.12 + (h.collected ? -0.06 : 0.06) + lungePitch * 0.55;
    h.neckPivot.rotation.y =
      Math.sin(t * animSpeed * 0.55) * 0.18 + lungeNorm * 0.24 * h.recoilSide;
    h.headPivot.rotation.x = lungePitch * 0.45;
    h.headPivot.rotation.y = lungeNorm * 0.18 * h.recoilSide;
    h.tailPivot.rotation.y =
      Math.sin(t * animSpeed * 0.9) * 0.2 + (lungeNorm * 0.55 - recoilNorm * 0.4) * -h.recoilSide;
    h.tailTipPivot.rotation.y = Math.sin(t * animSpeed * 0.9 - 0.8) * 0.24;
  }
}
