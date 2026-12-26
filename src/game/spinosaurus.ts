import * as THREE from 'three';
import { buildCurvedCone, buildOrganicLoft } from './geometryUtils';
import {
  addRectAvoidForceXZ,
  getRotatedHalfExtents,
  PLAYER_HITBOX,
  rectsOverlapXZ,
  SPINO_HITBOX,
} from './hitbox';
import { HouseInstance, resolveMonsterHouseHitbox } from './houses';
import {
  CircleObstacle,
  groundHeightAt,
  LAKE_CENTER_X,
  LAKE_CENTER_Z,
  waterDepthAt,
} from './terrain';
import { MaterialTextureSet } from './textures';
import { GAME_CONFIG, HouseFloorZone, TrexAIState } from './types';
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

// Exact reference colors from user screenshot & videos (dark olive armor + vivid turquoise/cyan + lime-cream + exposed ribs)
const SPINO_DARK = new THREE.Color('#191d17');
const SPINO_OLIVE = new THREE.Color('#303628');
const SPINO_TEAL = new THREE.Color('#139e96');
const SPINO_CYAN = new THREE.Color('#35e3d1');
const SPINO_LIME = new THREE.Color('#c8d483');
const SPINO_GOLD = new THREE.Color('#8e9e4c');
const SPINO_FLESH = new THREE.Color('#420911');
const SPINO_TONGUE = new THREE.Color('#c96873');

export interface SpinoUpdateContext {
  dt: number;
  elapsed: number;
  playerPos: THREE.Vector3;
  playerCrouching: boolean;
  playerNoise: number;
  playerHouseFloor: HouseFloorZone;
  obstacles: CircleObstacle[];
  houses: readonly HouseInstance[];
  trexPos: THREE.Vector3;
  trexHp: number;
  trexKnockedOut: boolean;
  onRoar: (dist: number) => void;
  onSlash?: (dist: number) => void;
  onBreachSplash?: (dist: number) => void;
  onFootstep: (dist: number) => void;
  onDamagePlayer: (dmg: number) => void;
  onClashTrex: (
    dmgToTrex: number,
    shoveX: number,
    shoveZ: number,
    didDodge: boolean,
    attackerPos: THREE.Vector3,
    heavyBlow: boolean,
  ) => void;
  onBloodBurst?: (x: number, y: number, z: number, count: number, size: number) => void;
}

type AmbushState = 'none' | 'coil' | 'breach';

function createSpinoMosaicTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#242921';
  ctx.fillRect(0, 0, 256, 256);

  const cell = 16;
  for (let y = 0; y < 256; y += cell) {
    for (let x = 0; x < 256; x += cell) {
      const h = Math.sin(x * 0.17 + y * 0.31) * 43758.5453;
      const r = h - Math.floor(h);
      if (r > 0.78) ctx.fillStyle = '#38dcd0';
      else if (r > 0.62) ctx.fillStyle = '#158f88';
      else if (r > 0.48) ctx.fillStyle = '#b9c97b';
      else if (r > 0.24) ctx.fillStyle = '#3c4234';
      else ctx.fillStyle = '#171b15';
      ctx.fillRect(x + 1, y + 1, cell - 2, cell - 2);
      ctx.strokeStyle = '#0e110d';
      ctx.lineWidth = 2;
      ctx.strokeRect(x, y, cell, cell);
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2.5, 2.0);
  tex.needsUpdate = true;
  return tex;
}

function createSpinoSailTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  const grad = ctx.createLinearGradient(0, 256, 0, 0);
  grad.addColorStop(0.0, '#11221e');
  grad.addColorStop(0.26, '#148f88');
  grad.addColorStop(0.56, '#36dfd0');
  grad.addColorStop(0.84, '#b8cf7a');
  grad.addColorStop(1.0, '#2a3829');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 256);

  for (let x = 0; x < 256; x += 8) {
    ctx.fillStyle = x % 16 === 0 ? 'rgba(15, 25, 20, 0.35)' : 'rgba(220, 255, 210, 0.14)';
    ctx.fillRect(x, 0, 3, 256);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export class SpinosaurusEntity {
  public readonly root = new THREE.Group();
  public hp: number = GAME_CONFIG.SPINO_MAX_HP;
  public readonly maxHp: number = GAME_CONFIG.SPINO_MAX_HP;
  public knockoutTimer = 0;
  public fightingTrex = false;
  public heading = 0;
  public aiState: TrexAIState = 'patrol';
  public awareness = 0;
  public readonly hitbox = SPINO_HITBOX;
  public readonly wounds: DinoWoundState = createDefaultWoundState();

  private readonly _ext = { hx: SPINO_HITBOX.halfW, hz: SPINO_HITBOX.halfD };
  private memoryTimer = 0;
  private stateTimer = 0;
  private readonly lastKnownPlayerPos = new THREE.Vector3();
  private readonly investigateTarget = new THREE.Vector3();

  // Highly articulated multi-joint skeleton for fluid organic turning & huge motions
  private readonly bodyPivot = new THREE.Group();
  private readonly torsoGroup = new THREE.Group(); // pelvis / rear trunk
  private readonly midSpinePivot = new THREE.Group(); // mid torso articulation
  private readonly frontSpinePivot = new THREE.Group(); // chest / shoulder trunk
  private readonly neckSeg1 = new THREE.Group();
  private readonly neckSeg2 = new THREE.Group();
  private readonly neckSeg3 = new THREE.Group();
  private readonly headPivot = new THREE.Group();
  private readonly jawPivot = new THREE.Group();
  private readonly tonguePivot = new THREE.Group();
  private readonly tongueTipPivot = new THREE.Group();
  private readonly tailPivots: THREE.Group[] = []; // 6-segment tail!

  // 4-joint arms: shoulder -> forearm -> hand -> finger/talon knuckles
  private readonly leftArm = new THREE.Group();
  private readonly leftForearm = new THREE.Group();
  private readonly leftHand = new THREE.Group();
  private readonly leftFingers: THREE.Group[] = [];
  private readonly rightArm = new THREE.Group();
  private readonly rightForearm = new THREE.Group();
  private readonly rightHand = new THREE.Group();
  private readonly rightFingers: THREE.Group[] = [];

  private readonly legL = {
    hip: new THREE.Group(),
    knee: new THREE.Group(),
    ankle: new THREE.Group(),
    foot: new THREE.Group(),
  };
  private readonly legR = {
    hip: new THREE.Group(),
    knee: new THREE.Group(),
    ankle: new THREE.Group(),
    foot: new THREE.Group(),
  };

  // Wound & sever visual anchors
  private leftArmWound!: THREE.Group;
  private rightArmWound!: THREE.Group;
  private leftArmStump!: THREE.Group;
  private rightArmStump!: THREE.Group;
  private leftLegWound!: THREE.Group;
  private rightLegWound!: THREE.Group;
  private leftLegStump!: THREE.Group;
  private rightLegStump!: THREE.Group;
  private backWound!: THREE.Group;
  private backSeveredSailPiece!: THREE.Group;
  private backSevereWound!: THREE.Group;
  private tailWound!: THREE.Group;
  private tailStump!: THREE.Group;
  private jawWound!: THREE.Group;
  private jawStump!: THREE.Group;

  // Combat, roaring, land slashing & water ambush state
  private walkPhase = 0;
  private lastStepHalf = 0;
  private targetX = LAKE_CENTER_X;
  private targetZ = LAKE_CENTER_Z;
  private wanderTimer = 4;
  private attackCooldown = 0;
  private biteTimer = 0;
  private swipeTimer = 0;
  private swipeSide: -1 | 1 = 1; // strictly single-arm attacks (-1 left, 1 right)!
  private roarTimer = 0;
  private roarCooldown = 0;
  private dodgeTimer = 0;
  private dodgeDir = 1;
  private knockVelX = 0;
  private knockVelZ = 0;
  private headLookYaw = 0;
  private smoothTurnRate = 0;

  // Duel choreography state
  private duelCircleDir: 1 | -1 = 1;
  private duelRoarTimer = 0;
  private recoilTimer = 0;
  private recoilSide: 1 | -1 = 1;
  private smoothDuelTwist = 0;
  private smoothDuelRear = 0;
  private smoothTailWhip = 0;

  // Explosive water ambush breach leap
  private ambushState: AmbushState = 'none';
  private ambushTimer = 0;
  private ambushCooldown = 4.5;
  private ambushStartX = 0;
  private ambushStartZ = 0;
  private ambushStartY = 0;
  private ambushEndX = 0;
  private ambushEndZ = 0;
  private ambushEndY = 0;
  private ambushDidHit = false;
  private breachPitch = 0;

  // Persistent silky-smooth damped joint state
  private sBodyY = 2.48;
  private sTorsoX = 0;
  private sTorsoY = 0;
  private sTorsoZ = 0;
  private sMidY = 0;
  private sMidX = 0;
  private sMidZ = 0;
  private sFrontY = 0;
  private sFrontX = 0;
  private sFrontZ = 0;
  private sNeck1X = 0;
  private sNeck1Y = 0;
  private sNeck1Z = 0;
  private sNeck2X = 0;
  private sNeck2Y = 0;
  private sNeck3X = 0;
  private sNeck3Y = 0;
  private sHeadX = 0;
  private sHeadY = 0;
  private sHeadZ = 0;
  private sJawX = 0.08;
  private sTongueX = 0.04;
  private sTongueY = 0;
  private sLArmX = 0.34;
  private sLArmY = 0;
  private sLArmZ = 0.16;
  private sRArmX = 0.34;
  private sRArmY = 0;
  private sRArmZ = -0.16;
  private sLForeX = -0.36;
  private sLForeY = 0;
  private sLForeZ = 0;
  private sRForeX = -0.36;
  private sRForeY = 0;
  private sRForeZ = 0;
  private sLHandX = 0.08;
  private sLHandY = 0;
  private sRHandX = 0.08;
  private sRHandY = 0;
  private sLHip = 0;
  private sLKnee = 0;
  private sLAnkle = 0;
  private sRHip = 0;
  private sRKnee = 0;
  private sRAnkle = 0;
  private sRoarSweepPhase = 0;
  private readonly featherPlumes: THREE.Object3D[] = [];

  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpWoundPos = new THREE.Vector3();
  private readonly disposables: Array<{ dispose: () => void }> = [];

  constructor(skinTextures: MaterialTextureSet) {
    const mosaicMap = createSpinoMosaicTexture();
    const sailMap = createSpinoSailTexture();
    this.disposables.push(mosaicMap, sailMap);

    const skinMat = new THREE.MeshPhysicalMaterial({
      vertexColors: true,
      map: mosaicMap,
      bumpMap: skinTextures.bumpMap,
      bumpScale: 0.085,
      roughness: 0.34,
      clearcoat: 0.72,
      clearcoatRoughness: 0.22,
    });
    const ribBoneMat = new THREE.MeshPhysicalMaterial({
      color: '#ddd5ad',
      roughness: 0.34,
      clearcoat: 0.25,
    });
    const spineTipMat = new THREE.MeshPhysicalMaterial({
      color: '#171f1b',
      roughness: 0.38,
      clearcoat: 0.55,
    });
    const rawFleshMat = new THREE.MeshPhysicalMaterial({
      color: '#4a0912',
      emissive: new THREE.Color('#1a0205'),
      emissiveIntensity: 0.32,
      roughness: 0.25,
      clearcoat: 0.88,
    });
    const tongueMat = new THREE.MeshPhysicalMaterial({
      color: SPINO_TONGUE,
      emissive: new THREE.Color('#421218'),
      emissiveIntensity: 0.25,
      roughness: 0.24,
      clearcoat: 0.82,
    });
    const sailMat = new THREE.MeshPhysicalMaterial({
      map: sailMap,
      vertexColors: true,
      roughness: 0.28,
      clearcoat: 0.65,
      side: THREE.DoubleSide,
    });
    const eyeMat = new THREE.MeshStandardMaterial({
      color: '#a2fff0',
      emissive: new THREE.Color('#1f9686'),
      emissiveIntensity: 0.95,
    });
    const talonMat = new THREE.MeshPhysicalMaterial({
      color: '#e6dec5',
      roughness: 0.22,
      metalness: 0.08,
      clearcoat: 0.85,
      clearcoatRoughness: 0.14,
    });
    const featherMat = new THREE.MeshPhysicalMaterial({
      color: '#22a69c',
      emissive: new THREE.Color('#092826'),
      emissiveIntensity: 0.18,
      roughness: 0.52,
      clearcoat: 0.2,
      side: THREE.DoubleSide,
    });
    const featherTipMat = new THREE.MeshPhysicalMaterial({
      color: '#b9cc78',
      roughness: 0.56,
      side: THREE.DoubleSide,
    });
    this.disposables.push(
      skinMat,
      ribBoneMat,
      spineTipMat,
      rawFleshMat,
      tongueMat,
      sailMat,
      eyeMat,
      talonMat,
      featherMat,
      featherTipMat,
    );

    const woundMats = createWoundMaterials(this.disposables);

    this.bodyPivot.position.set(0, 2.48, 0);
    this.root.add(this.bodyPivot);
    this.bodyPivot.add(this.torsoGroup);

    // 3-segment spine hierarchy: torsoGroup (pelvis) -> midSpinePivot -> frontSpinePivot (ribcage/shoulders)
    this.midSpinePivot.position.set(0, 0.04, -0.58);
    this.torsoGroup.add(this.midSpinePivot);
    this.frontSpinePivot.position.set(0, 0.02, 1.24);
    this.midSpinePivot.add(this.frontSpinePivot);

    this.buildArticulatedSpineAndSail(skinMat, ribBoneMat, spineTipMat, rawFleshMat, sailMat, woundMats);
    this.buildArticulatedNeckAndHead(
      skinMat,
      ribBoneMat,
      rawFleshMat,
      tongueMat,
      sailMat,
      eyeMat,
      featherMat,
      featherTipMat,
      woundMats,
    );
    this.buildSixSegmentSwimTail(skinMat, spineTipMat, sailMat, woundMats);
    this.buildFourJointForelimbs(skinMat, talonMat, sailMat, featherMat, featherTipMat, woundMats);
    this.buildLeg(this.legL, 1, skinMat, talonMat, woundMats);
    this.buildLeg(this.legR, -1, skinMat, talonMat, woundMats);

    const seenGeo = new Set<THREE.BufferGeometry>();
    this.root.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const m = obj as THREE.Mesh;
        m.castShadow = true;
        m.receiveShadow = true;
        if (m.geometry && !seenGeo.has(m.geometry)) {
          seenGeo.add(m.geometry);
          this.disposables.push(m.geometry);
        }
      }
    });
  }

  private buildArticulatedSpineAndSail(
    skinMat: THREE.Material,
    ribBoneMat: THREE.Material,
    spineTipMat: THREE.Material,
    rawFleshMat: THREE.Material,
    sailMat: THREE.Material,
    woundMats: ReturnType<typeof createWoundMaterials>,
  ) {
    // 1. Pelvis / Rear Trunk
    const pelvisGeo = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0.08, -2.18), rx: 0.68, ryTop: 0.78, ryBot: 0.56 },
        { center: new THREE.Vector3(0, 0.2, -0.52), rx: 0.92, ryTop: 1.0, ryBot: 0.82 },
      ],
      radialSegments: 16,
      curveSubdivisions: 10,
      defaultDorsal: SPINO_DARK,
      defaultLateral: SPINO_OLIVE,
      defaultVentral: SPINO_LIME,
      bellyHeight: -0.25,
      colorMod: (u, theta, color) => {
        const mosaic = Math.sin(u * 18 + Math.cos(theta * 5) * 1.4) * Math.cos(theta * 4);
        if (mosaic > 0.36) color.lerp(SPINO_CYAN, 0.74);
        else if (mosaic > 0.1) color.lerp(SPINO_TEAL, 0.65);
        else if (Math.sin(theta) < -0.45) color.lerp(SPINO_LIME, 0.75);
      },
    });
    this.torsoGroup.add(new THREE.Mesh(pelvisGeo, skinMat));

    // 2. Mid-Spine Section (carved exposed ribcage + inner crimson muscle core)
    const midTrunkGeo = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0.16, -0.24), rx: 0.9, ryTop: 0.98, ryBot: 0.82 },
        { center: new THREE.Vector3(0, 0.18, 1.38), rx: 0.92, ryTop: 0.98, ryBot: 0.8 },
      ],
      radialSegments: 16,
      curveSubdivisions: 12,
      defaultDorsal: SPINO_DARK,
      defaultLateral: SPINO_OLIVE,
      defaultVentral: SPINO_LIME,
      bellyHeight: -0.25,
      vertexMod: (u, theta, p, nrm) => {
        const side = Math.abs(Math.cos(theta));
        if (u > 0.1 && u < 0.92 && side > 0.48 && Math.sin(theta) < 0.35 && Math.sin(theta) > -0.6) {
          const ribFade = Math.sin(((u - 0.1) / 0.82) * Math.PI);
          p.addScaledVector(nrm, -0.24 * ribFade);
        }
      },
      colorMod: (u, theta, color) => {
        const side = Math.abs(Math.cos(theta));
        if (u > 0.1 && u < 0.92 && side > 0.48 && Math.sin(theta) < 0.35 && Math.sin(theta) > -0.6) {
          color.lerp(SPINO_FLESH, 0.9);
        } else if (Math.sin(u * 20 + theta * 3) > 0.35) {
          color.lerp(SPINO_CYAN, 0.72);
        }
      },
    });
    this.midSpinePivot.add(new THREE.Mesh(midTrunkGeo, skinMat));

    const coreGeo = new THREE.BoxGeometry(1.16, 1.08, 1.48);
    const core = new THREE.Mesh(coreGeo, rawFleshMat);
    core.position.set(0, 0.12, 0.56);
    this.midSpinePivot.add(core);

    const ribArcGeo = new THREE.TorusGeometry(0.84, 0.058, 6, 12, Math.PI * 0.78);
    this.disposables.push(ribArcGeo);
    for (let i = 0; i < 6; i++) {
      const t = i / 5;
      const rz = -0.05 + t * 1.24;
      const sc = 0.86 + Math.sin(t * Math.PI) * 0.24;
      [1, -1].forEach((side) => {
        const rib = new THREE.Mesh(ribArcGeo, ribBoneMat);
        rib.position.set(side * 0.05, 0.14, rz);
        rib.scale.set(sc, sc * 1.04, 1);
        rib.rotation.y = side > 0 ? Math.PI * 0.5 : -Math.PI * 0.5;
        rib.rotation.x = side > 0 ? -Math.PI * 0.35 : Math.PI * 0.35;
        rib.rotation.z = 0.16;
        this.midSpinePivot.add(rib);
      });
    }

    // 3. Front-Spine Section (Shoulders + Chest Sternum + Front Ribs)
    const frontTrunkGeo = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0.14, -0.22), rx: 0.9, ryTop: 0.94, ryBot: 0.78 },
        { center: new THREE.Vector3(0, 0.1, 1.32), rx: 0.66, ryTop: 0.72, ryBot: 0.58 },
      ],
      radialSegments: 16,
      curveSubdivisions: 10,
      defaultDorsal: SPINO_DARK,
      defaultLateral: SPINO_OLIVE,
      defaultVentral: SPINO_LIME,
      bellyHeight: -0.25,
      colorMod: (u, theta, color) => {
        const mosaic = Math.sin(u * 20 + theta * 4);
        if (mosaic > 0.34) color.lerp(SPINO_CYAN, 0.75);
        else if (Math.sin(theta) < -0.42) color.lerp(SPINO_LIME, 0.78);
      },
    });
    this.frontSpinePivot.add(new THREE.Mesh(frontTrunkGeo, skinMat));

    const keelGeo = new THREE.BoxGeometry(0.92, 0.4, 1.38);
    const keel = new THREE.Mesh(keelGeo, skinMat);
    keel.position.set(0, -0.52, 0.42);
    this.fillSolidCol(keel.geometry, SPINO_LIME);
    this.frontSpinePivot.add(keel);

    for (let i = 0; i < 3; i++) {
      const rz = -0.1 + i * 0.32;
      [1, -1].forEach((side) => {
        const rib = new THREE.Mesh(ribArcGeo, ribBoneMat);
        rib.position.set(side * 0.05, 0.1, rz);
        rib.scale.set(0.84 - i * 0.06, 0.88 - i * 0.06, 1);
        rib.rotation.y = side > 0 ? Math.PI * 0.5 : -Math.PI * 0.5;
        rib.rotation.x = side > 0 ? -Math.PI * 0.35 : Math.PI * 0.35;
        rib.rotation.z = 0.16;
        this.frontSpinePivot.add(rib);
      });
    }

    // Segmented Tall Jagged Spiky Sail distributed across Pelvis, Mid-Spine, and Front-Spine so it bends cleanly on turns!
    const spikeGeo = buildCurvedCone(0.055, 1.0, -0.34, 6, 5);
    this.disposables.push(spikeGeo);

    const buildSailSegment = (
      parent: THREE.Group,
      zStart: number,
      zEnd: number,
      heights: number[],
      baseYStart: number,
      baseYEnd: number,
    ) => {
      const count = heights.length;
      const verts: number[] = [];
      const uvs: number[] = [];
      const cols: number[] = [];
      const idx: number[] = [];
      for (let i = 0; i < count; i++) {
        const t = i / (count - 1);
        const z = THREE.MathUtils.lerp(zStart, zEnd, t);
        const baseY = THREE.MathUtils.lerp(baseYStart, baseYEnd, t);
        const fullH = heights[i] * 1.15;
        const webH = heights[i] * 0.72;

        const spike = new THREE.Mesh(spikeGeo, spineTipMat);
        spike.position.set(0, baseY - 0.1, z);
        spike.scale.set(1.05, fullH, 1.18);
        spike.rotation.x = -0.16 - (1 - t) * 0.1;
        parent.add(spike);

        verts.push(0, baseY, z, 0, baseY + webH, z - 0.16);
        uvs.push(t, 0, t, 1);
        const cBase = new THREE.Color().lerpColors(SPINO_DARK, SPINO_TEAL, 0.85);
        const cTip = new THREE.Color().lerpColors(SPINO_CYAN, SPINO_LIME, i % 2 === 0 ? 0.18 : 0.65);
        cols.push(cBase.r, cBase.g, cBase.b, cTip.r, cTip.g, cTip.b);
        if (i < count - 1) {
          const a = i * 2;
          idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
        }
      }
      const sailGeo = new THREE.BufferGeometry();
      sailGeo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
      sailGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
      sailGeo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
      sailGeo.setIndex(idx);
      sailGeo.computeVertexNormals();
      parent.add(new THREE.Mesh(sailGeo, sailMat));
    };

    buildSailSegment(this.torsoGroup, -2.18, -0.58, [0.92, 1.42, 1.9, 2.34, 2.66], 0.88, 1.04);

    // Mid-sail upper crown placed in removable group so heavy back attacks can snap/shatter part of the sail!
    this.backSeveredSailPiece = new THREE.Group();
    this.midSpinePivot.add(this.backSeveredSailPiece);
    buildSailSegment(this.backSeveredSailPiece, -0.1, 1.24, [2.86, 2.94, 2.9, 2.75, 2.5, 2.24], 1.04, 1.02);

    buildSailSegment(this.frontSpinePivot, -0.05, 1.18, [1.94, 1.62, 1.32, 1.02, 0.74], 0.96, 0.78);

    // Back slash wound + broken sail stump
    this.backWound = createSlashWoundMesh(woundMats, 0.9, 1.65, this.disposables);
    this.backWound.position.set(0.35, 0.88, 0.56);
    this.backWound.rotation.z = -0.55;
    this.midSpinePivot.add(this.backWound);

    this.backSevereWound = createSeveredStumpMesh(woundMats, 0.42, 'y', this.disposables);
    this.backSevereWound.rotation.x = Math.PI;
    this.backSevereWound.position.set(0, 1.05, 0.55);
    this.midSpinePivot.add(this.backSevereWound);
  }

  private buildArticulatedNeckAndHead(
    skinMat: THREE.Material,
    toothMat: THREE.Material,
    fleshMat: THREE.Material,
    tongueMat: THREE.Material,
    sailMat: THREE.Material,
    eyeMat: THREE.Material,
    featherMat: THREE.Material,
    featherTipMat: THREE.Material,
    woundMats: ReturnType<typeof createWoundMaterials>,
  ) {
    // 3-Segment S-curved articulated neck: frontSpinePivot -> neckSeg1 -> neckSeg2 -> neckSeg3 -> headPivot
    this.neckSeg1.position.set(0, 0.16, 1.2);
    this.frontSpinePivot.add(this.neckSeg1);

    this.neckSeg2.position.set(0, 0.42, 0.46);
    this.neckSeg1.add(this.neckSeg2);

    this.neckSeg3.position.set(0, 0.58, 0.44);
    this.neckSeg2.add(this.neckSeg3);

    const buildNeckSeg = (lenY: number, lenZ: number, r0: number, r1: number) =>
      buildOrganicLoft({
        sections: [
          { center: new THREE.Vector3(0, -0.04, -0.08), rx: r0, ryTop: r0 * 1.06, ryBot: r0 * 0.96 },
          { center: new THREE.Vector3(0, lenY, lenZ), rx: r1, ryTop: r1 * 1.06, ryBot: r1 * 0.94 },
        ],
        radialSegments: 12,
        curveSubdivisions: 8,
        defaultDorsal: SPINO_DARK,
        defaultLateral: SPINO_TEAL,
        defaultVentral: SPINO_LIME,
        colorMod: (u, theta, c) => {
          if (Math.sin(theta) < -0.15) c.lerp(SPINO_LIME, 0.8);
          else if (Math.sin(theta) > 0.35 && Math.cos(u * 14) > 0) c.lerp(SPINO_CYAN, 0.72);
        },
      });

    this.neckSeg1.add(new THREE.Mesh(buildNeckSeg(0.45, 0.48, 0.52, 0.4), skinMat));
    this.neckSeg2.add(new THREE.Mesh(buildNeckSeg(0.6, 0.46, 0.4, 0.35), skinMat));
    this.neckSeg3.add(new THREE.Mesh(buildNeckSeg(0.24, 0.48, 0.35, 0.36), skinMat));

    // Layered neck feather crest distributed smoothly across all 3 neck segments
    const plumeGeo = buildCurvedCone(0.036, 0.56, -0.22, 6, 5);
    plumeGeo.scale(0.32, 1.0, 1.45);
    this.disposables.push(plumeGeo);
    const neckParents = [this.neckSeg1, this.neckSeg1, this.neckSeg2, this.neckSeg2, this.neckSeg3, this.neckSeg3];
    for (let i = 0; i < 6; i++) {
      const mat = i % 2 === 0 ? featherMat : featherTipMat;
      const pl = new THREE.Mesh(plumeGeo, mat);
      const localStep = i % 2;
      pl.position.set(0, 0.28 + localStep * 0.22, 0.14 + localStep * 0.22);
      pl.rotation.x = -0.82 - (5 - i) * 0.04;
      pl.scale.setScalar(0.85 + Math.sin((i / 5) * Math.PI) * 0.35);
      neckParents[i].add(pl);
      this.featherPlumes.push(pl);
    }

    // Prominent stepped cyan -> lime throat dewlap fin under S-neck
    const dewlapVerts = new Float32Array([
      0, -0.35, -0.05,
      0, 0.28, 0.38,
      0, 0.72, 0.75,
      0, -0.82, 0.32,
      0, -0.1, 0.58,
      0, 0.35, 0.85,
    ]);
    const dewlapUvs = new Float32Array([0, 0, 0.5, 0, 1, 0, 0, 1, 0.5, 1, 1, 1]);
    const dewlapCols = new Float32Array([
      SPINO_TEAL.r, SPINO_TEAL.g, SPINO_TEAL.b,
      SPINO_CYAN.r, SPINO_CYAN.g, SPINO_CYAN.b,
      SPINO_LIME.r, SPINO_LIME.g, SPINO_LIME.b,
      SPINO_LIME.r, SPINO_LIME.g, SPINO_LIME.b,
      SPINO_TEAL.r, SPINO_TEAL.g, SPINO_TEAL.b,
      SPINO_CYAN.r, SPINO_CYAN.g, SPINO_CYAN.b,
    ]);
    const dewlapGeo = new THREE.BufferGeometry();
    dewlapGeo.setAttribute('position', new THREE.BufferAttribute(dewlapVerts, 3));
    dewlapGeo.setAttribute('uv', new THREE.BufferAttribute(dewlapUvs, 2));
    dewlapGeo.setAttribute('color', new THREE.BufferAttribute(dewlapCols, 3));
    dewlapGeo.setIndex([0, 3, 1, 1, 3, 4, 1, 4, 2, 2, 4, 5]);
    dewlapGeo.computeVertexNormals();
    this.neckSeg2.add(new THREE.Mesh(dewlapGeo, sailMat));

    this.headPivot.position.set(0, 0.2, 0.44);
    this.neckSeg3.add(this.headPivot);

    // Ultra-long razor-narrow flat-topped crocodilian snout
    const snoutGeo = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0.14, -0.22), rx: 0.42, ryTop: 0.36, ryBot: 0.12 },
        { center: new THREE.Vector3(0, 0.11, 0.95), rx: 0.22, ryTop: 0.24, ryBot: 0.08 },
        { center: new THREE.Vector3(0, 0.08, 2.35), rx: 0.14, ryTop: 0.18, ryBot: 0.07 },
        { center: new THREE.Vector3(0, 0.08, 3.25), rx: 0.19, ryTop: 0.2, ryBot: 0.07 },
      ],
      radialSegments: 12,
      curveSubdivisions: 12,
      defaultDorsal: SPINO_DARK,
      defaultLateral: SPINO_OLIVE,
      defaultVentral: SPINO_FLESH,
      colorMod: (u, theta, c) => {
        if (Math.sin(theta) > 0.5 && u > 0.12 && u < 0.85) c.lerp(SPINO_CYAN, 0.55);
      },
    });
    this.headPivot.add(new THREE.Mesh(snoutGeo, skinMat));

    const nosMat = new THREE.MeshStandardMaterial({ color: '#090b08', roughness: 0.9 });
    this.disposables.push(nosMat);
    [1, -1].forEach((side) => {
      const nos = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.055, 0.14), nosMat);
      nos.position.set(side * 0.13, 0.16, 3.0);
      this.headPivot.add(nos);
    });

    const crestGeo = buildCurvedCone(0.06, 0.42, -0.08, 5, 4);
    [0.58, 1.48].forEach((cz, idx) => {
      const cr = new THREE.Mesh(crestGeo, skinMat);
      cr.position.set(0, 0.24, cz);
      cr.rotation.x = 0.28;
      cr.scale.set(0.85, idx === 0 ? 1.25 : 0.78, 2.35);
      this.fillSolidCol(cr.geometry, SPINO_CYAN);
      this.headPivot.add(cr);
    });

    // Articulated lower jaw
    this.jawPivot.position.set(0, -0.02, 0.05);
    this.headPivot.add(this.jawPivot);
    const jawGeo = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, -0.06, -0.1), rx: 0.34, ryTop: 0.1, ryBot: 0.18 },
        { center: new THREE.Vector3(0, -0.04, 1.85), rx: 0.13, ryTop: 0.07, ryBot: 0.12 },
        { center: new THREE.Vector3(0, -0.04, 3.08), rx: 0.16, ryTop: 0.07, ryBot: 0.11 },
      ],
      radialSegments: 10,
      curveSubdivisions: 10,
      defaultDorsal: SPINO_FLESH,
      defaultLateral: SPINO_LIME,
      defaultVentral: SPINO_GOLD,
    });
    this.jawPivot.add(new THREE.Mesh(jawGeo, skinMat));

    // 2-Segment articulated fleshy pink-salmon tongue
    this.tonguePivot.position.set(0, 0.02, 0.25);
    this.jawPivot.add(this.tonguePivot);
    const tongueGeo1 = new THREE.BoxGeometry(0.24, 0.075, 1.38);
    tongueGeo1.translate(0, 0, 0.68);
    this.tonguePivot.add(new THREE.Mesh(tongueGeo1, tongueMat));

    this.tongueTipPivot.position.set(0, 0, 1.35);
    this.tonguePivot.add(this.tongueTipPivot);
    const tongueGeo2 = new THREE.BoxGeometry(0.18, 0.06, 1.32);
    tongueGeo2.translate(0, 0, 0.65);
    this.tongueTipPivot.add(new THREE.Mesh(tongueGeo2, tongueMat));

    const fangGeo = buildCurvedCone(0.024, 0.22, 0.015, 5, 4);
    for (let i = 0; i < 14; i++) {
      const fz = 0.16 + i * 0.21;
      const fx = i > 11 ? 0.16 : 0.3 - i * 0.015;
      [1, -1].forEach((side) => {
        const up = new THREE.Mesh(fangGeo, toothMat);
        up.position.set(side * fx, 0.01, fz);
        up.rotation.x = Math.PI;
        this.headPivot.add(up);

        const lo = new THREE.Mesh(fangGeo, toothMat);
        lo.position.set(side * (fx * 0.85), -0.01, fz + 0.06);
        this.jawPivot.add(lo);
      });
    }

    const throat = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.16, 0.72), fleshMat);
    throat.position.set(0, -0.02, 0.15);
    this.jawPivot.add(throat);

    [1, -1].forEach((side) => {
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.072, 8, 8), eyeMat);
      eye.position.set(side * 0.29, 0.28, 0.22);
      this.headPivot.add(eye);
    });

    // Jaw slash wound + severed jaw stump on headPivot
    this.jawWound = createSlashWoundMesh(woundMats, 0.34, 1.15, this.disposables);
    this.jawWound.position.set(0.18, -0.06, 1.15);
    this.jawPivot.add(this.jawWound);

    this.jawStump = createSeveredStumpMesh(woundMats, 0.28, 'z', this.disposables);
    this.jawStump.rotation.y = Math.PI;
    this.jawStump.position.set(0, -0.06, 0.28);
    this.headPivot.add(this.jawStump);
  }

  private buildSixSegmentSwimTail(
    skinMat: THREE.Material,
    spineTipMat: THREE.Material,
    sailMat: THREE.Material,
    woundMats: ReturnType<typeof createWoundMaterials>,
  ) {
    // 6-Segment highly articulated swimming/whipping tail!
    const rootTail = new THREE.Group();
    rootTail.position.set(0, 0.16, -2.08);
    this.torsoGroup.add(rootTail);
    this.tailPivots.push(rootTail);

    const segs = [
      { len: 1.32, rx0: 0.54, ry0: 0.66, rx1: 0.44, ry1: 0.62 },
      { len: 1.28, rx0: 0.44, ry0: 0.62, rx1: 0.35, ry1: 0.58 },
      { len: 1.24, rx0: 0.35, ry0: 0.58, rx1: 0.26, ry1: 0.54 },
      { len: 1.2, rx0: 0.26, ry0: 0.54, rx1: 0.18, ry1: 0.48 },
      { len: 1.14, rx0: 0.18, ry0: 0.48, rx1: 0.11, ry1: 0.4 },
      { len: 1.08, rx0: 0.11, ry0: 0.4, rx1: 0.05, ry1: 0.28 },
    ];
    const tSpikeGeo = buildCurvedCone(0.036, 0.62, -0.22, 5, 4);
    this.disposables.push(tSpikeGeo);

    let parent = rootTail;
    segs.forEach((s, idx) => {
      const geo = buildOrganicLoft({
        sections: [
          { center: new THREE.Vector3(0, 0, 0.1), rx: s.rx0, ryTop: s.ry0, ryBot: s.ry0 * 0.85 },
          { center: new THREE.Vector3(0, 0, -s.len), rx: s.rx1, ryTop: s.ry1, ryBot: s.ry1 * 0.82 },
        ],
        radialSegments: 10,
        curveSubdivisions: 6,
        defaultDorsal: SPINO_DARK,
        defaultLateral: SPINO_TEAL,
        defaultVentral: SPINO_LIME,
        colorMod: (u, theta, c) => {
          if (Math.sin(theta) > 0.18 && Math.sin(u * 14) > 0.2) c.lerp(SPINO_CYAN, 0.78);
        },
        closeEnd: idx === segs.length - 1,
      });
      parent.add(new THREE.Mesh(geo, skinMat));

      const finGeo = new THREE.BoxGeometry(0.052, 0.58 - idx * 0.06, s.len);
      const fin = new THREE.Mesh(finGeo, sailMat);
      fin.position.set(0, s.ry0 * 0.76, -s.len * 0.5);
      this.fillSolidCol(fin.geometry, idx % 2 === 0 ? SPINO_CYAN : SPINO_LIME);
      parent.add(fin);

      for (let k = 0; k < 2; k++) {
        const sp = new THREE.Mesh(tSpikeGeo, spineTipMat);
        sp.position.set(0, s.ry0 * 0.72, -0.24 - k * (s.len / 2));
        sp.scale.set(1, 1.12 - idx * 0.12, 1);
        sp.rotation.x = -0.28;
        parent.add(sp);
      }

      if (idx === 1) {
        this.tailWound = createSlashWoundMesh(woundMats, 0.45, 0.95, this.disposables);
        this.tailWound.position.set(0.24, 0.12, -s.len * 0.55);
        parent.add(this.tailWound);

        this.tailStump = createSeveredStumpMesh(woundMats, 0.34, 'z', this.disposables);
        this.tailStump.position.set(0, 0, -s.len * 0.92);
        parent.add(this.tailStump);
      }

      if (idx < segs.length - 1) {
        const np = new THREE.Group();
        np.position.set(0, 0, -s.len * 0.94);
        parent.add(np);
        this.tailPivots.push(np);
        parent = np;
      }
    });
  }

  private buildFourJointForelimbs(
    skinMat: THREE.Material,
    clawMat: THREE.Material,
    sailMat: THREE.Material,
    featherMat: THREE.Material,
    featherTipMat: THREE.Material,
    woundMats: ReturnType<typeof createWoundMaterials>,
  ) {
    // 4-Joint Arms: shoulder -> forearm -> hand -> fingers + articulated claws
    const phalanxGeo = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0, 0), rx: 0.068, ryTop: 0.072, ryBot: 0.065 },
        { center: new THREE.Vector3(0, -0.22, 0.16), rx: 0.052, ryTop: 0.056, ryBot: 0.05 },
        { center: new THREE.Vector3(0, -0.44, 0.3), rx: 0.04, ryTop: 0.042, ryBot: 0.038 },
      ],
      radialSegments: 8,
      curveSubdivisions: 6,
      defaultDorsal: SPINO_DARK,
      defaultLateral: SPINO_OLIVE,
      defaultVentral: SPINO_TEAL,
    });
    const talonGeo = buildCurvedCone(0.046, 0.86, 0.26, 8, 7);
    const knuckleGeo = new THREE.SphereGeometry(0.056, 7, 7);
    const armPlumeGeo = buildCurvedCone(0.032, 0.62, -0.18, 6, 5);
    armPlumeGeo.scale(0.28, 1.0, 1.35);
    this.disposables.push(phalanxGeo, talonGeo, knuckleGeo, armPlumeGeo);

    [1, -1].forEach((side) => {
      const shoulder = side > 0 ? this.leftArm : this.rightArm;
      const forearm = side > 0 ? this.leftForearm : this.rightForearm;
      const hand = side > 0 ? this.leftHand : this.rightHand;
      const fingerArr = side > 0 ? this.leftFingers : this.rightFingers;

      // Attached to articulated frontSpinePivot!
      shoulder.position.set(side * 0.78, -0.14, 0.36);
      this.frontSpinePivot.add(shoulder);

      const upperArmGeo = buildOrganicLoft({
        sections: [
          { center: new THREE.Vector3(0, 0, 0), rx: 0.25, ryTop: 0.27, ryBot: 0.25 },
          { center: new THREE.Vector3(side * 0.14, -0.96, 0.14), rx: 0.18, ryTop: 0.2, ryBot: 0.18 },
        ],
        radialSegments: 10,
        curveSubdivisions: 8,
        defaultDorsal: SPINO_DARK,
        defaultLateral: SPINO_OLIVE,
        defaultVentral: SPINO_TEAL,
      });
      shoulder.add(new THREE.Mesh(upperArmGeo, skinMat));

      for (let i = 0; i < 4; i++) {
        const tuft = new THREE.Mesh(armPlumeGeo, i % 2 === 0 ? featherMat : featherTipMat);
        tuft.position.set(side * (0.14 + i * 0.035), -0.18 - i * 0.2, -0.08);
        tuft.rotation.set(-0.92 - i * 0.08, 0, side * 0.22);
        tuft.scale.setScalar(0.85 + (i % 2) * 0.18);
        shoulder.add(tuft);
        this.featherPlumes.push(tuft);
      }

      const armWound = createSlashWoundMesh(woundMats, 0.32, 0.72, this.disposables);
      armWound.position.set(side * 0.16, -0.48, 0.14);
      armWound.rotation.z = side * 0.4;
      shoulder.add(armWound);

      const armStump = createSeveredStumpMesh(woundMats, 0.2, 'y', this.disposables);
      armStump.position.set(side * 0.14, -0.92, 0.14);
      shoulder.add(armStump);

      if (side > 0) {
        this.leftArmWound = armWound;
        this.leftArmStump = armStump;
      } else {
        this.rightArmWound = armWound;
        this.rightArmStump = armStump;
      }

      forearm.position.set(side * 0.14, -0.94, 0.14);
      shoulder.add(forearm);

      const lowerArmGeo = buildOrganicLoft({
        sections: [
          { center: new THREE.Vector3(0, 0, 0), rx: 0.19, ryTop: 0.19, ryBot: 0.17 },
          { center: new THREE.Vector3(side * 0.06, -0.96, 0.52), rx: 0.15, ryTop: 0.16, ryBot: 0.14 },
        ],
        radialSegments: 10,
        curveSubdivisions: 8,
        defaultDorsal: SPINO_DARK,
        defaultLateral: SPINO_CYAN,
        defaultVentral: SPINO_LIME,
      });
      forearm.add(new THREE.Mesh(lowerArmGeo, skinMat));

      const finVerts = new Float32Array([
        0, 0.04, 0.0,
        side * 0.06, -0.88, 0.48,
        side * 0.08, -0.34, -0.58,
        side * 0.05, -0.96, 0.02,
      ]);
      const finUvs = new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]);
      const finCols = new Float32Array([
        SPINO_CYAN.r, SPINO_CYAN.g, SPINO_CYAN.b,
        SPINO_TEAL.r, SPINO_TEAL.g, SPINO_TEAL.b,
        SPINO_LIME.r, SPINO_LIME.g, SPINO_LIME.b,
        SPINO_LIME.r, SPINO_LIME.g, SPINO_LIME.b,
      ]);
      const finGeo = new THREE.BufferGeometry();
      finGeo.setAttribute('position', new THREE.BufferAttribute(finVerts, 3));
      finGeo.setAttribute('uv', new THREE.BufferAttribute(finUvs, 2));
      finGeo.setAttribute('color', new THREE.BufferAttribute(finCols, 3));
      finGeo.setIndex([0, 2, 1, 1, 2, 3]);
      finGeo.computeVertexNormals();
      forearm.add(new THREE.Mesh(finGeo, sailMat));

      for (let i = 0; i < 5; i++) {
        const t = i / 4;
        const fz = 0.08 + t * 0.36;
        const fy = -0.14 - t * 0.68;
        const pl = new THREE.Mesh(armPlumeGeo, i % 2 === 0 ? featherMat : featherTipMat);
        pl.position.set(side * (0.1 + t * 0.02), fy, fz - 0.16);
        pl.rotation.set(-1.12 - t * 0.12, 0, side * 0.16);
        pl.scale.set(0.72, 0.72 + Math.sin(t * Math.PI) * 0.36, 0.9);
        forearm.add(pl);
        this.featherPlumes.push(pl);
      }

      // Wrist/Hand Joint (Joint #3)
      hand.position.set(side * 0.06, -0.95, 0.5);
      forearm.add(hand);

      const palm = new THREE.Mesh(new THREE.SphereGeometry(0.14, 8, 8), skinMat);
      palm.scale.set(1.15, 0.85, 1.3);
      hand.add(palm);

      const spreads = [-0.14, 0, 0.14];
      const clawScales = [0.92, 1.2, 0.94];
      spreads.forEach((off, cIdx) => {
        const fingerGroup = new THREE.Group();
        fingerGroup.position.set(off * 0.72, -0.02, 0.05);
        fingerGroup.rotation.set(0.14, off * 1.4, -off * 0.8);
        hand.add(fingerGroup);
        fingerArr.push(fingerGroup);

        fingerGroup.add(new THREE.Mesh(phalanxGeo, skinMat));

        const knuckle = new THREE.Mesh(knuckleGeo, skinMat);
        knuckle.position.set(0, -0.43, 0.3);
        fingerGroup.add(knuckle);

        const claw = new THREE.Mesh(talonGeo, clawMat);
        claw.position.set(0, -0.44, 0.31);
        claw.scale.setScalar(clawScales[cIdx]);
        claw.rotation.set(Math.PI * 0.78, 0, side * -0.06);
        fingerGroup.add(claw);
      });
    });
  }

  private buildLeg(
    rig: { hip: THREE.Group; knee: THREE.Group; ankle: THREE.Group; foot: THREE.Group },
    side: 1 | -1,
    skinMat: THREE.Material,
    clawMat: THREE.Material,
    woundMats: ReturnType<typeof createWoundMaterials>,
  ) {
    rig.hip.position.set(side * 0.8, 0.05, -0.78);
    this.torsoGroup.add(rig.hip);

    const thigh = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(side * 0.08, 0.25, 0), rx: 0.48, ryTop: 0.56, ryBot: 0.48 },
        { center: new THREE.Vector3(side * 0.16, -0.92, 0.4), rx: 0.3, ryTop: 0.32, ryBot: 0.3 },
      ],
      radialSegments: 12,
      curveSubdivisions: 8,
      defaultDorsal: SPINO_DARK,
      defaultLateral: SPINO_OLIVE,
      defaultVentral: SPINO_TEAL,
      colorMod: (u, theta, c) => {
        if (Math.sin(u * 26 + theta * 2) > 0.35) c.lerp(SPINO_CYAN, 0.76);
      },
    });
    rig.hip.add(new THREE.Mesh(thigh, skinMat));

    const legWound = createSlashWoundMesh(woundMats, 0.42, 0.92, this.disposables);
    legWound.position.set(side * 0.32, -0.32, 0.18);
    legWound.rotation.z = side * 0.4;
    rig.hip.add(legWound);

    const legStump = createSeveredStumpMesh(woundMats, 0.3, 'y', this.disposables);
    legStump.position.set(side * 0.16, -0.9, 0.38);
    rig.hip.add(legStump);

    if (side > 0) {
      this.leftLegWound = legWound;
      this.leftLegStump = legStump;
    } else {
      this.rightLegWound = legWound;
      this.rightLegStump = legStump;
    }

    rig.knee.position.set(side * 0.16, -0.9, 0.38);
    rig.hip.add(rig.knee);
    const shin = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0.05, 0), rx: 0.26, ryTop: 0.28, ryBot: 0.25 },
        { center: new THREE.Vector3(0, -0.92, -0.48), rx: 0.18, ryTop: 0.18, ryBot: 0.18 },
      ],
      radialSegments: 10,
      curveSubdivisions: 8,
      defaultDorsal: SPINO_DARK,
      defaultLateral: SPINO_TEAL,
      defaultVentral: SPINO_LIME,
    });
    rig.knee.add(new THREE.Mesh(shin, skinMat));

    rig.ankle.position.set(0, -0.9, -0.46);
    rig.knee.add(rig.ankle);
    const foot = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0.04, 0), rx: 0.18, ryTop: 0.18, ryBot: 0.16 },
        { center: new THREE.Vector3(0, -0.64, 0.28), rx: 0.28, ryTop: 0.16, ryBot: 0.14 },
      ],
      radialSegments: 10,
      curveSubdivisions: 8,
      defaultDorsal: SPINO_OLIVE,
      defaultLateral: SPINO_TEAL,
      defaultVentral: SPINO_LIME,
    });
    rig.ankle.add(new THREE.Mesh(foot, skinMat));

    rig.foot.position.set(0, -0.64, 0.28);
    rig.ankle.add(rig.foot);
    const toeClaw = buildCurvedCone(0.065, 0.44, 0.14, 6, 4);
    [-0.24, 0, 0.24].forEach((tx) => {
      const cl = new THREE.Mesh(toeClaw, clawMat);
      cl.position.set(tx, 0.04, 0.34);
      cl.rotation.x = Math.PI * 0.52;
      rig.foot.add(cl);
    });
  }

  private fillSolidCol(geo: THREE.BufferGeometry, col: THREE.Color) {
    const count = geo.attributes.position.count;
    const arr = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      arr[i * 3] = col.r;
      arr[i * 3 + 1] = col.g;
      arr[i * 3 + 2] = col.b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  }

  public clearWounds() {
    this.wounds.leftArmStage = 0;
    this.wounds.rightArmStage = 0;
    this.wounds.leftLegStage = 0;
    this.wounds.rightLegStage = 0;
    this.wounds.backStage = 0;
    this.wounds.tailStage = 0;
    this.wounds.jawStage = 0;

    this.leftArmWound.visible = false;
    this.rightArmWound.visible = false;
    this.leftArmStump.visible = false;
    this.rightArmStump.visible = false;
    this.leftForearm.visible = true;
    this.rightForearm.visible = true;

    this.leftLegWound.visible = false;
    this.rightLegWound.visible = false;
    this.leftLegStump.visible = false;
    this.rightLegStump.visible = false;
    this.legL.knee.visible = true;
    this.legR.knee.visible = true;

    this.backWound.visible = false;
    this.backSevereWound.visible = false;
    this.backSeveredSailPiece.visible = true;

    this.tailWound.visible = false;
    this.tailStump.visible = false;
    if (this.tailPivots[2]) this.tailPivots[2].visible = true;

    this.jawWound.visible = false;
    this.jawStump.visible = false;
    this.jawPivot.visible = true;
  }

  public applyCombatWound(
    zone: HitZone,
    side: BodySide,
    heavyBlow: boolean,
    outWorldPos?: THREE.Vector3,
  ): { severed: boolean } {
    let severed = false;
    const anchorPos = outWorldPos ?? this.tmpWoundPos;

    if (zone === 'arm') {
      const stage = side === 'left' ? this.wounds.leftArmStage : this.wounds.rightArmStage;
      const next = stage === 0 ? (heavyBlow && Math.random() < 0.4 ? 2 : 1) : 2;
      if (side === 'left') {
        this.wounds.leftArmStage = next;
        this.leftArmWound.visible = true;
        if (next >= 2) {
          this.leftForearm.visible = false;
          this.leftArmStump.visible = true;
          severed = stage < 2;
        }
        this.leftArmStump.getWorldPosition(anchorPos);
      } else {
        this.wounds.rightArmStage = next;
        this.rightArmWound.visible = true;
        if (next >= 2) {
          this.rightForearm.visible = false;
          this.rightArmStump.visible = true;
          severed = stage < 2;
        }
        this.rightArmStump.getWorldPosition(anchorPos);
      }
    } else if (zone === 'leg') {
      const stage = side === 'left' ? this.wounds.leftLegStage : this.wounds.rightLegStage;
      const next = stage === 0 ? (heavyBlow && Math.random() < 0.35 ? 2 : 1) : 2;
      if (side === 'left') {
        this.wounds.leftLegStage = next;
        this.leftLegWound.visible = true;
        if (next >= 2) {
          this.legL.knee.visible = false;
          this.leftLegStump.visible = true;
          severed = stage < 2;
        }
        this.leftLegStump.getWorldPosition(anchorPos);
      } else {
        this.wounds.rightLegStage = next;
        this.rightLegWound.visible = true;
        if (next >= 2) {
          this.legR.knee.visible = false;
          this.rightLegStump.visible = true;
          severed = stage < 2;
        }
        this.rightLegStump.getWorldPosition(anchorPos);
      }
    } else if (zone === 'back') {
      const prev = this.wounds.backStage;
      this.wounds.backStage = prev === 0 ? (heavyBlow && Math.random() < 0.45 ? 2 : 1) : 2;
      this.backWound.visible = true;
      if (this.wounds.backStage >= 2) {
        this.backSeveredSailPiece.visible = false;
        this.backSevereWound.visible = true;
        severed = prev < 2;
      }
      this.backWound.getWorldPosition(anchorPos);
    } else if (zone === 'tail') {
      const prev = this.wounds.tailStage;
      this.wounds.tailStage = prev === 0 ? (heavyBlow && Math.random() < 0.55 ? 2 : 1) : 2;
      this.tailWound.visible = true;
      if (this.wounds.tailStage >= 2 && this.tailPivots[2]) {
        this.tailPivots[2].visible = false;
        this.tailStump.visible = true;
        severed = prev < 2;
      }
      this.tailStump.getWorldPosition(anchorPos);
    } else {
      const prev = this.wounds.jawStage;
      this.wounds.jawStage = prev === 0 ? (heavyBlow && Math.random() < 0.4 ? 2 : 1) : 2;
      this.jawWound.visible = true;
      if (this.wounds.jawStage >= 2) {
        this.jawPivot.visible = false;
        this.jawStump.visible = true;
        severed = prev < 2;
      }
      this.jawStump.getWorldPosition(anchorPos);
    }

    return { severed };
  }

  public reset(x: number, z: number) {
    this.hp = this.maxHp;
    this.knockoutTimer = 0;
    this.fightingTrex = false;
    this.aiState = 'patrol';
    this.awareness = 0;
    this.memoryTimer = 0;
    this.stateTimer = 0;
    this.attackCooldown = 0;
    this.biteTimer = 0;
    this.swipeTimer = 0;
    this.roarTimer = 0;
    this.roarCooldown = 0;
    this.dodgeTimer = 0;
    this.knockVelX = 0;
    this.knockVelZ = 0;
    this.ambushState = 'none';
    this.ambushTimer = 0;
    this.ambushCooldown = 4.5;
    this.breachPitch = 0;
    this.duelRoarTimer = 0;
    this.recoilTimer = 0;
    this.smoothDuelTwist = 0;
    this.smoothDuelRear = 0;
    this.smoothTailWhip = 0;
    this.smoothTurnRate = 0;
    this.sBodyY = 2.48;
    this.sTorsoX = 0;
    this.sTorsoY = 0;
    this.sTorsoZ = 0;
    this.sMidY = 0;
    this.sMidX = 0;
    this.sMidZ = 0;
    this.sFrontY = 0;
    this.sFrontX = 0;
    this.sFrontZ = 0;
    this.sNeck1X = 0;
    this.sNeck1Y = 0;
    this.sNeck1Z = 0;
    this.sNeck2X = 0;
    this.sNeck2Y = 0;
    this.sNeck3X = 0;
    this.sNeck3Y = 0;
    this.sHeadX = 0;
    this.sHeadY = 0;
    this.sHeadZ = 0;
    this.sJawX = 0.08;
    this.sTongueX = 0.04;
    this.sTongueY = 0;
    this.sLArmX = 0.34;
    this.sLArmY = 0;
    this.sLArmZ = 0.16;
    this.sRArmX = 0.34;
    this.sRArmY = 0;
    this.sRArmZ = -0.16;
    this.sLForeX = -0.36;
    this.sLForeY = 0;
    this.sLForeZ = 0;
    this.sRForeX = -0.36;
    this.sRForeY = 0;
    this.sRForeZ = 0;
    this.sLHandX = 0.08;
    this.sLHandY = 0;
    this.sRHandX = 0.08;
    this.sRHandY = 0;
    this.sLHip = 0;
    this.sLKnee = 0;
    this.sLAnkle = 0;
    this.sRHip = 0;
    this.sRKnee = 0;
    this.sRAnkle = 0;
    this.sRoarSweepPhase = 0;
    this.clearWounds();
    this.root.rotation.z = 0;
    const y = Math.max(groundHeightAt(x, z), GAME_CONFIG.WATER_LEVEL - 2.4);
    this.root.position.set(x, y, z);
    this.targetX = LAKE_CENTER_X;
    this.targetZ = LAKE_CENTER_Z;
  }

  public applyHitFromTrex(
    dmg: number,
    shoveX: number,
    shoveZ: number,
    attackerPos?: THREE.Vector3,
    heavyBlow = false,
  ): { woundPos: THREE.Vector3; severed: boolean } {
    if (this.knockoutTimer > 0) {
      this.tmpWoundPos.copy(this.root.position);
      this.tmpWoundPos.y += 2.2;
      return { woundPos: this.tmpWoundPos, severed: false };
    }
    this.hp = Math.max(0, this.hp - dmg);
    this.knockVelX += shoveX;
    this.knockVelZ += shoveZ;
    const hitRight = shoveX * Math.cos(this.heading) - shoveZ * Math.sin(this.heading) >= 0;
    this.recoilSide = hitRight ? 1 : -1;

    const src = attackerPos ?? this.tmpDir.set(
      this.root.position.x - shoveX,
      this.root.position.y,
      this.root.position.z - shoveZ,
    );
    const { zone, side } = chooseHitZoneAndSide(this.root.position, this.heading, src, true);
    const { severed } = this.applyCombatWound(zone, side, heavyBlow, this.tmpWoundPos);

    if (Math.random() < 0.42 && this.dodgeTimer <= 0) {
      this.dodgeTimer = 0.56;
      this.dodgeDir = Math.random() < 0.5 ? 1 : -1;
    } else {
      this.recoilTimer = 0.54;
    }
    if (this.hp <= 0) {
      this.knockoutTimer = 26;
      this.fightingTrex = false;
      this.ambushState = 'none';
    }
    return { woundPos: this.tmpWoundPos, severed };
  }

  public update(ctx: SpinoUpdateContext) {
    const { dt, elapsed, playerPos, obstacles, houses } = ctx;
    if (this.attackCooldown > 0) this.attackCooldown -= dt;
    if (this.biteTimer > 0) this.biteTimer -= dt;
    if (this.swipeTimer > 0) this.swipeTimer -= dt;
    if (this.roarTimer > 0) this.roarTimer -= dt;
    if (this.roarCooldown > 0) this.roarCooldown -= dt;
    if (this.dodgeTimer > 0) this.dodgeTimer -= dt;
    if (this.ambushCooldown > 0) this.ambushCooldown -= dt;
    if (this.duelRoarTimer > 0) this.duelRoarTimer -= dt;
    if (this.recoilTimer > 0) this.recoilTimer -= dt;

    if (Math.abs(this.knockVelX) > 0.05 || Math.abs(this.knockVelZ) > 0.05) {
      this.root.position.x += this.knockVelX * dt;
      this.root.position.z += this.knockVelZ * dt;
      this.knockVelX *= Math.exp(-5.5 * dt);
      this.knockVelZ *= Math.exp(-5.5 * dt);
    }

    if (this.knockoutTimer > 0) {
      this.knockoutTimer -= dt;
      this.root.rotation.z = THREE.MathUtils.damp(this.root.rotation.z, Math.PI * 0.45, 5, dt);
      if (this.knockoutTimer <= 0) {
        this.reset(LAKE_CENTER_X - 18, LAKE_CENTER_Z + 12);
      }
      return;
    }
    this.root.rotation.z = THREE.MathUtils.damp(this.root.rotation.z, 0, 7, dt);

    const waterDepth = waterDepthAt(this.root.position.x, this.root.position.z);
    const inWater = waterDepth > 0.28;
    const toPlayerX = playerPos.x - this.root.position.x;
    const toPlayerZ = playerPos.z - this.root.position.z;
    const distToPlayer = Math.hypot(toPlayerX, toPlayerZ);
    const distToTrex = Math.hypot(
      ctx.trexPos.x - this.root.position.x,
      ctx.trexPos.z - this.root.position.z,
    );
    const safe1F = ctx.playerHouseFloor === '1f';
    const hasLiveTrex = !ctx.trexKnockedOut && ctx.trexHp > 0;
    const spinoEncounterRange = this.fightingTrex ? 52 : 42;
    const shouldFightTrex = hasLiveTrex && distToTrex < spinoEncounterRange;
    const ignorePlayer = safe1F || shouldFightTrex;
    getRotatedHalfExtents(this.hitbox, this.heading, this._ext);

    if (ignorePlayer) {
      this.awareness = 0;
      this.memoryTimer = 0;
      this.aiState = 'patrol';
      if (shouldFightTrex && this.ambushState === 'coil') {
        this.ambushState = 'none';
        this.breachPitch = 0;
      }
    }

    const verticalDelta = Math.abs(playerPos.y - this.root.position.y);
    const angleToPlayer = Math.atan2(toPlayerX, toPlayerZ);
    let relAngleToPlayer = angleToPlayer - this.heading;
    while (relAngleToPlayer > Math.PI) relAngleToPlayer -= Math.PI * 2;
    while (relAngleToPlayer < -Math.PI) relAngleToPlayer += Math.PI * 2;

    const visionRange = ctx.playerCrouching
      ? GAME_CONFIG.SPINO_CROUCH_VISION_RANGE
      : GAME_CONFIG.SPINO_VISION_RANGE;
    const seesPlayer =
      !ignorePlayer &&
      distToPlayer <= visionRange &&
      Math.abs(relAngleToPlayer) <= GAME_CONFIG.SPINO_VISION_HALF_ANGLE;
    const closeSense =
      !ignorePlayer &&
      distToPlayer <= GAME_CONFIG.SPINO_CLOSE_SENSE_RADIUS &&
      verticalDelta < 4.5;
    const hearRadius = ctx.playerNoise * GAME_CONFIG.SPINO_MAX_HEARING_RADIUS;
    const hearsPlayer =
      !ignorePlayer && ctx.playerNoise > 0.14 && distToPlayer <= hearRadius;
    const detectedPlayer = seesPlayer || closeSense || hearsPlayer;
    const safeCrouchEscape =
      !ignorePlayer &&
      ctx.playerCrouching &&
      distToPlayer >= GAME_CONFIG.SPINO_AGGRO_BREAK_DISTANCE &&
      ctx.playerNoise < 0.22;

    if (detectedPlayer) {
      this.investigateTarget.copy(playerPos);
      this.lastKnownPlayerPos.copy(playerPos);
      this.memoryTimer = Math.max(this.memoryTimer, 5.5);
      if (closeSense) {
        this.awareness = 1;
      } else {
        const visionBoost = seesPlayer ? 1.0 - distToPlayer / Math.max(1, visionRange) : 0;
        const hearBoost = hearsPlayer
          ? ctx.playerNoise * (1.15 - distToPlayer / Math.max(1, hearRadius))
          : 0;
        const rate = Math.max(0.28, visionBoost * 1.65 + hearBoost * 1.25);
        this.awareness = Math.min(1, this.awareness + dt * rate);
      }
    } else if (safeCrouchEscape) {
      this.awareness = Math.max(0, this.awareness - dt * 0.65);
      this.memoryTimer = Math.max(0, this.memoryTimer - dt * 2.5);
    } else {
      this.awareness = Math.max(0, this.awareness - dt * 0.18);
      if (this.memoryTimer > 0) this.memoryTimer -= dt;
    }

    // ==================== WATER AMBUSH VERTICAL BREACH ====================
    if (this.ambushState === 'coil') {
      this.ambushTimer += dt;
      this.root.position.y = THREE.MathUtils.damp(
        this.root.position.y,
        Math.max(groundHeightAt(this.root.position.x, this.root.position.z) + 0.8, GAME_CONFIG.WATER_LEVEL - 3.6),
        4.5,
        dt,
      );
      const desiredCoilH = Math.atan2(
        playerPos.x - this.root.position.x,
        playerPos.z - this.root.position.z,
      );
      let cDiff = desiredCoilH - this.heading;
      while (cDiff > Math.PI) cDiff -= Math.PI * 2;
      while (cDiff < -Math.PI) cDiff += Math.PI * 2;
      this.heading += cDiff * (1 - Math.exp(-5 * dt));
      this.root.rotation.y = this.heading;

      this.applySmoothedPose(dt, 4.8, {
        bodyY: 2.25,
        torsoX: -0.58,
        torsoY: 0,
        torsoZ: 0,
        midX: -0.18,
        midY: 0,
        midZ: 0,
        frontX: -0.16,
        frontY: 0,
        frontZ: 0,
        neck1X: -0.16,
        neck1Y: 0,
        neck1Z: 0,
        neck2X: -0.12,
        neck2Y: 0,
        neck3X: -0.1,
        neck3Y: 0,
        headX: -0.08,
        headY: 0,
        headZ: 0,
        jawX: 0.36,
        tongueX: 0.1,
        tongueY: 0,
        lArmX: 0.72,
        lArmY: 0.12,
        lArmZ: 0.28,
        rArmX: 0.72,
        rArmY: -0.12,
        rArmZ: -0.28,
        lForeX: -0.28,
        lForeY: 0,
        lForeZ: 0,
        rForeX: -0.28,
        rForeY: 0,
        rForeZ: 0,
        lHandX: 0.1,
        lHandY: 0,
        rHandX: 0.1,
        rHandY: 0,
        lHip: 1.15,
        lKnee: -0.22,
        lAnkle: 0.25,
        rHip: 1.15,
        rKnee: -0.22,
        rAnkle: 0.25,
      });

      if (this.ambushTimer >= 0.78) {
        this.ambushState = 'breach';
        this.ambushTimer = 0;
        this.ambushStartX = this.root.position.x;
        this.ambushStartZ = this.root.position.z;
        this.ambushStartY = this.root.position.y;
        const toPx = playerPos.x - this.root.position.x;
        const toPz = playerPos.z - this.root.position.z;
        const len = Math.max(0.1, Math.hypot(toPx, toPz));
        const landDist = Math.max(0, len - 3.1);
        this.ambushEndX = this.root.position.x + (toPx / len) * landDist;
        this.ambushEndZ = this.root.position.z + (toPz / len) * landDist;
        this.ambushEndY = Math.max(
          groundHeightAt(this.ambushEndX, this.ambushEndZ),
          GAME_CONFIG.WATER_LEVEL - 1.55,
        );
        this.ambushDidHit = false;
        this.roarTimer = 2.05;
        this.triggerSingleArmSwipe(distToPlayer, ctx.onSlash);
        ctx.onBreachSplash?.(distToPlayer);
        ctx.onRoar(distToPlayer);
      }
      this.walkPhase += dt * 4.5;
      this.animateTail(0.75, true, 0);
      return;
    }

    if (this.ambushState === 'breach') {
      this.ambushTimer += dt;
      const dur = 1.95;
      const p = Math.min(1, this.ambushTimer / dur);
      const horizEase = 1 - Math.pow(1 - p, 1.35);
      const nx = THREE.MathUtils.lerp(this.ambushStartX, this.ambushEndX, horizEase);
      const nz = THREE.MathUtils.lerp(this.ambushStartZ, this.ambushEndZ, horizEase);
      const baseLineY = THREE.MathUtils.lerp(this.ambushStartY, this.ambushEndY, p);
      // Huge 8.4m vertical breach arc!
      const arcHeight = Math.pow(Math.sin(p * Math.PI), 0.78) * 8.4;
      this.root.position.set(nx, baseLineY + arcHeight, nz);
      resolveMonsterHouseHitbox(houses, this.root.position, this.heading, 4.3, 2.2, 1.15);

      const newDist = Math.hypot(
        playerPos.x - this.root.position.x,
        playerPos.z - this.root.position.z,
      );
      if (
        !this.ambushDidHit &&
        !safe1F &&
        p > 0.58 &&
        newDist < GAME_CONFIG.SPINO_BREACH_REACH &&
        Math.abs(playerPos.y - this.root.position.y) < 5.6
      ) {
        this.ambushDidHit = true;
        ctx.onDamagePlayer(GAME_CONFIG.SPINO_DAMAGE);
        ctx.onBloodBurst?.(playerPos.x, playerPos.y + 1.2, playerPos.z, 12, 0.75);
        ctx.onSlash?.(newDist);
      }

      const rise = THREE.MathUtils.smoothstep(p, 0.0, 0.45);
      const swoop = THREE.MathUtils.smoothstep(p, 0.55, 0.95);
      const spreadEnv = Math.sin(p * Math.PI);
      this.breachPitch = THREE.MathUtils.lerp(-1.08, 0.56, swoop * 0.88 + rise * 0.12);
      const sSign = this.swipeSide;
      const singleSweep = Math.sin(p * Math.PI) * 0.95 * sSign;

      this.applySmoothedPose(dt, 5.5, {
        bodyY: 2.52,
        torsoX: this.breachPitch,
        torsoY: -singleSweep * 0.25,
        torsoZ: sSign * 0.16 * spreadEnv,
        midX: swoop * 0.22 - rise * 0.18,
        midY: -singleSweep * 0.18,
        midZ: sSign * 0.1 * spreadEnv,
        frontX: swoop * 0.2 - rise * 0.16,
        frontY: -singleSweep * 0.2,
        frontZ: 0,
        neck1X: -0.26 + swoop * 0.36,
        neck1Y: singleSweep * 0.14,
        neck1Z: 0,
        neck2X: -0.18 + swoop * 0.24,
        neck2Y: singleSweep * 0.12,
        neck3X: -0.12 + swoop * 0.18,
        neck3Y: singleSweep * 0.1,
        headX: -0.14 + swoop * 0.28,
        headY: 0,
        headZ: 0,
        jawX: 0.88 * spreadEnv + 0.14,
        tongueX: 0.36 * spreadEnv + Math.sin(elapsed * 18) * 0.1,
        tongueY: Math.sin(elapsed * 12) * 0.08,
        // Keep arms DOWNWARD/FORWARD during breach — never pointing straight up!
        lArmX: sSign === -1 ? 0.18 - swoop * 0.38 : 0.42,
        lArmY: sSign === -1 ? -0.95 * spreadEnv : 0.06,
        lArmZ: 0.28 + spreadEnv * 0.22,
        rArmX: sSign === 1 ? 0.18 - swoop * 0.38 : 0.42,
        rArmY: sSign === 1 ? 0.95 * spreadEnv : -0.06,
        rArmZ: -0.28 - spreadEnv * 0.22,
        lForeX: -0.35 - spreadEnv * 0.15,
        lForeY: sSign === -1 ? -0.45 * spreadEnv : 0,
        lForeZ: 0,
        rForeX: -0.35 - spreadEnv * 0.15,
        rForeY: sSign === 1 ? 0.45 * spreadEnv : 0,
        rForeZ: 0,
        lHandX: 0.18,
        lHandY: sSign === -1 ? -0.35 : 0,
        rHandX: 0.18,
        rHandY: sSign === 1 ? 0.35 : 0,
        lHip: 1.15 - swoop * 0.72,
        lKnee: -0.12 + swoop * 0.34,
        lAnkle: 0.2 - swoop * 0.26,
        rHip: 1.04 - swoop * 0.64,
        rKnee: -0.12 + swoop * 0.32,
        rAnkle: 0.2 - swoop * 0.24,
      });
      this.walkPhase += dt * 4.4;
      this.animateTail(0.85, true, 0);

      if (p >= 1) {
        this.ambushState = 'none';
        this.ambushCooldown = 7.8;
        this.attackCooldown = 1.95;
        this.breachPitch = 0;
        if (waterDepthAt(this.root.position.x, this.root.position.z) > 0.25) {
          ctx.onBreachSplash?.(newDist);
        }
      }
      return;
    }

    const playerWaterD = waterDepthAt(playerPos.x, playerPos.z);
    if (
      inWater &&
      !ignorePlayer &&
      (this.aiState === 'chase' || detectedPlayer) &&
      this.ambushCooldown <= 0 &&
      distToPlayer < 24 &&
      distToPlayer > 7.5 &&
      (playerWaterD > 0.2 || Math.abs(playerPos.y - GAME_CONFIG.WATER_LEVEL) < 3.8)
    ) {
      this.ambushState = 'coil';
      this.ambushTimer = 0;
      this.aiState = 'chase';
      this.awareness = 1;
      return;
    }

    // ==================== SPINO VS TREX & FAST LAND CHASE/SLASH ====================
    const wasFightingTrex = this.fightingTrex;
    this.fightingTrex = shouldFightTrex;
    if (this.fightingTrex && !wasFightingTrex) {
      this.awareness = 0;
      this.duelRoarTimer = 1.35;
      this.roarTimer = 1.35;
      this.roarCooldown = 5.5;
      this.duelCircleDir = Math.random() < 0.5 ? 1 : -1;
      this.attackCooldown = Math.max(this.attackCooldown, 0.85);
      ctx.onRoar(distToPlayer);
    }

    let speed = inWater ? GAME_CONFIG.SPINO_WATER_SPEED * 0.72 : 4.8;
    let chasing = false;

    if (this.fightingTrex) {
      chasing = true;
      const toTx = ctx.trexPos.x - this.root.position.x;
      const toTz = ctx.trexPos.z - this.root.position.z;
      const safeD = Math.max(0.1, distToTrex);
      const tDirX = toTx / safeD;
      const tDirZ = toTz / safeD;

      if (this.duelRoarTimer > 0) {
        this.targetX = ctx.trexPos.x;
        this.targetZ = ctx.trexPos.z;
        speed = distToTrex > 11 ? 3.5 : 0.4;
      } else if (distToTrex > 12.2) {
        this.targetX = ctx.trexPos.x;
        this.targetZ = ctx.trexPos.z;
        speed = inWater ? GAME_CONFIG.SPINO_WATER_SPEED * 1.05 : GAME_CONFIG.SPINO_LAND_SPEED * 1.08;
        if (this.roarCooldown <= 0) {
          this.roarTimer = 1.25;
          this.roarCooldown = 7.2;
          ctx.onRoar(distToPlayer);
        }
      } else if (distToTrex > 7.4) {
        const tanX = -tDirZ * this.duelCircleDir;
        const tanZ = tDirX * this.duelCircleDir;
        this.targetX = ctx.trexPos.x + tanX * 5.0;
        this.targetZ = ctx.trexPos.z + tanZ * 5.0;
        speed =
          this.attackCooldown <= 0.25
            ? inWater
              ? GAME_CONFIG.SPINO_WATER_SPEED
              : GAME_CONFIG.SPINO_LAND_SPEED
            : inWater
              ? 8.2
              : 5.8;
      } else {
        this.targetX = ctx.trexPos.x;
        this.targetZ = ctx.trexPos.z;
        speed = 1.8;
        if (distToTrex < 5.4) {
          const push = (5.4 - distToTrex) * 3.8 * dt;
          this.root.position.x -= tDirX * push;
          this.root.position.z -= tDirZ * push;
        }
      }

      if (distToTrex < 11.5 && this.attackCooldown <= 0 && this.duelRoarTimer <= 0.15) {
        if (Math.random() < 0.35) this.duelCircleDir = (this.duelCircleDir * -1) as 1 | -1;
        const isHeavySlash = Math.random() < 0.38;
        this.triggerSingleArmSwipe(distToPlayer, ctx.onSlash);
        this.attackCooldown = isHeavySlash ? 1.38 : 1.05;
        this.biteTimer = isHeavySlash ? 0.65 : 0.48;
        this.knockVelX += tDirX * (isHeavySlash ? 6.2 : 4.5);
        this.knockVelZ += tDirZ * (isHeavySlash ? 6.2 : 4.5);

        const shoveForce = isHeavySlash ? 13.5 : 9.6;
        const dmg = isHeavySlash ? 42 + Math.random() * 14 : 30 + Math.random() * 12;
        ctx.onClashTrex(
          dmg,
          tDirX * shoveForce,
          tDirZ * shoveForce,
          Math.random() < 0.32,
          this.root.position,
          isHeavySlash,
        );
        if (isHeavySlash) ctx.onRoar(distToPlayer);
        if (Math.random() < 0.38) {
          this.dodgeTimer = 0.5;
          this.dodgeDir = (this.duelCircleDir * -1) as 1 | -1;
        }
      }
    } else if (!ignorePlayer) {
      switch (this.aiState) {
        case 'patrol': {
          this.wanderTimer -= dt;
          const dWp = Math.hypot(
            this.targetX - this.root.position.x,
            this.targetZ - this.root.position.z,
          );
          if (this.wanderTimer <= 0 || dWp < 7) {
            this.wanderTimer = 7 + Math.random() * 7;
            if (Math.random() < 0.52) {
              const a = Math.random() * Math.PI * 2;
              this.targetX = LAKE_CENTER_X + Math.cos(a) * 30;
              this.targetZ = LAKE_CENTER_Z + Math.sin(a) * 26;
            } else {
              const a = Math.random() * Math.PI * 2;
              const r = 30 + Math.random() * (GAME_CONFIG.WORLD_RADIUS - 55);
              this.targetX = Math.cos(a) * r;
              this.targetZ = Math.sin(a) * r;
            }
          }
          if (this.awareness >= 0.72 || closeSense) {
            this.aiState = this.roarCooldown <= 0 ? 'roar' : 'chase';
            if (this.aiState === 'roar') {
              this.roarTimer = 2.1;
              this.roarCooldown = 9.8;
              ctx.onRoar(distToPlayer);
            }
          } else if (detectedPlayer) {
            this.aiState = hearsPlayer && ctx.playerNoise > 0.42 ? 'investigate' : 'suspicious';
            this.stateTimer = 2.8;
          }
          break;
        }
        case 'suspicious': {
          this.targetX = this.investigateTarget.x;
          this.targetZ = this.investigateTarget.z;
          speed = inWater ? 3.8 : 2.6;
          this.stateTimer -= dt;
          if (this.awareness >= 0.72 || closeSense) {
            this.aiState = this.roarCooldown <= 0 ? 'roar' : 'chase';
            if (this.aiState === 'roar') {
              this.roarTimer = 2.1;
              this.roarCooldown = 9.8;
              ctx.onRoar(distToPlayer);
            }
          } else if (detectedPlayer && (seesPlayer || ctx.playerNoise > 0.36)) {
            this.aiState = 'investigate';
          } else if (this.stateTimer <= 0 || safeCrouchEscape) {
            this.aiState = 'patrol';
          }
          break;
        }
        case 'investigate': {
          this.targetX = this.investigateTarget.x;
          this.targetZ = this.investigateTarget.z;
          speed = inWater ? GAME_CONFIG.SPINO_WATER_SPEED * 0.85 : GAME_CONFIG.SPINO_LAND_SPEED * 0.78;
          const dInv = Math.hypot(
            this.targetX - this.root.position.x,
            this.targetZ - this.root.position.z,
          );
          if (this.awareness >= 0.72 || closeSense) {
            this.aiState = this.roarCooldown <= 0 ? 'roar' : 'chase';
            if (this.aiState === 'roar') {
              this.roarTimer = 2.1;
              this.roarCooldown = 9.8;
              ctx.onRoar(distToPlayer);
            }
          } else if (safeCrouchEscape && this.awareness < 0.25) {
            this.aiState = 'patrol';
          } else if (dInv < 6.5) {
            this.aiState = 'search';
            this.stateTimer = 5.2;
          }
          break;
        }
        case 'roar': {
          chasing = true;
          this.targetX = this.lastKnownPlayerPos.x;
          this.targetZ = this.lastKnownPlayerPos.z;
          speed = inWater ? 2.4 : 1.0;
          if (this.roarTimer <= 0.15) {
            this.aiState = 'chase';
          }
          break;
        }
        case 'chase': {
          chasing = true;
          this.targetX = this.lastKnownPlayerPos.x;
          this.targetZ = this.lastKnownPlayerPos.z;
          speed = inWater ? GAME_CONFIG.SPINO_WATER_SPEED : GAME_CONFIG.SPINO_LAND_SPEED;
          if (this.roarCooldown <= 0 && distToPlayer < 34 && distToPlayer > 11) {
            this.roarTimer = 2.1;
            this.roarCooldown = 9.8;
            ctx.onRoar(distToPlayer);
          }
          if (safeCrouchEscape && this.memoryTimer <= 0.1) {
            this.awareness = 0;
            this.aiState = 'patrol';
          } else if (!detectedPlayer) {
            const dLast = Math.hypot(
              this.lastKnownPlayerPos.x - this.root.position.x,
              this.lastKnownPlayerPos.z - this.root.position.z,
            );
            if (dLast < 5.5 || this.memoryTimer <= 0) {
              this.aiState = 'search';
              this.stateTimer = 5.5;
            }
          }
          break;
        }
        case 'search': {
          this.stateTimer -= dt;
          const orb = elapsed * 0.5;
          this.targetX = this.lastKnownPlayerPos.x + Math.cos(orb) * 9.5;
          this.targetZ = this.lastKnownPlayerPos.z + Math.sin(orb) * 9.5;
          speed = inWater ? 4.8 : 3.5;
          if (this.awareness >= 0.72 || closeSense) {
            this.aiState = 'chase';
          } else if (detectedPlayer) {
            this.aiState = 'investigate';
          } else if (this.stateTimer <= 0 || safeCrouchEscape) {
            this.aiState = 'patrol';
          }
          break;
        }
      }

      const inLongReach =
        distToPlayer < GAME_CONFIG.SPINO_ATTACK_REACH ||
        rectsOverlapXZ(
          this.root.position.x,
          this.root.position.z,
          this._ext.hx + 3.2,
          this._ext.hz + 3.2,
          playerPos.x,
          playerPos.z,
          PLAYER_HITBOX.halfW,
          PLAYER_HITBOX.halfD,
        );
      if (
        (this.aiState === 'chase' || this.aiState === 'roar' || closeSense) &&
        inLongReach &&
        verticalDelta < 3.8 &&
        this.attackCooldown <= 0
      ) {
        this.attackCooldown = 1.95; // 4-hit cadence at EXACTLY 30 damage each
        this.biteTimer = 0.56;
        this.triggerSingleArmSwipe(distToPlayer, ctx.onSlash);
        ctx.onDamagePlayer(GAME_CONFIG.SPINO_DAMAGE);
        ctx.onBloodBurst?.(playerPos.x, playerPos.y + 1.2, playerPos.z, 10, 0.7);
      }
    } else {
      this.wanderTimer -= dt;
      const dWp = Math.hypot(this.targetX - this.root.position.x, this.targetZ - this.root.position.z);
      if (this.wanderTimer <= 0 || dWp < 7) {
        this.wanderTimer = 7 + Math.random() * 7;
        const a = Math.random() * Math.PI * 2;
        this.targetX = LAKE_CENTER_X + Math.cos(a) * 32;
        this.targetZ = LAKE_CENTER_Z + Math.sin(a) * 28;
      }
    }

    // Leg injury slows land speed!
    if (!inWater) {
      if (this.wounds.leftLegStage >= 2 || this.wounds.rightLegStage >= 2) speed *= 0.64;
      else if (this.wounds.leftLegStage > 0 || this.wounds.rightLegStage > 0) speed *= 0.84;
    }

    this.tmpDir.set(this.targetX - this.root.position.x, 0, this.targetZ - this.root.position.z);
    if (this.tmpDir.lengthSq() > 0.01) this.tmpDir.normalize();

    if (this.dodgeTimer > 0) {
      const sideX = -this.tmpDir.z * this.dodgeDir;
      const sideZ = this.tmpDir.x * this.dodgeDir;
      this.tmpDir.x += sideX * 1.9;
      this.tmpDir.z += sideZ * 1.9;
      speed = Math.max(speed, 7.6);
    }

    for (let i = 0; i < obstacles.length; i++) {
      const o = obstacles[i];
      if (o.jumpable && (o.height ?? 2) < 1.2) continue;
      const pad = o.radius + 0.55;
      addRectAvoidForceXZ(
        this.root.position.x,
        this.root.position.z,
        this._ext.hx + 0.45,
        this._ext.hz + 0.45,
        o.x,
        o.z,
        pad,
        pad,
        1.5,
        this.tmpDir,
      );
    }

    for (let i = 0; i < houses.length; i++) {
      const h = houses[i];
      addRectAvoidForceXZ(
        this.root.position.x,
        this.root.position.z,
        this._ext.hx + 1.3,
        this._ext.hz + 1.3,
        h.spec.x,
        h.spec.z,
        7.0,
        7.0,
        1.85,
        this.tmpDir,
      );
    }

    const desiredHeading = Math.atan2(this.tmpDir.x, this.tmpDir.z);
    let diff = desiredHeading - this.heading;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    const prevHeading = this.heading;
    this.heading += diff * (1 - Math.exp(-(chasing ? 4.5 : 3.2) * dt));
    let headingDelta = this.heading - prevHeading;
    while (headingDelta > Math.PI) headingDelta -= Math.PI * 2;
    while (headingDelta < -Math.PI) headingDelta += Math.PI * 2;
    const instTurn = THREE.MathUtils.clamp(headingDelta / Math.max(0.005, dt), -4.5, 4.5);
    this.smoothTurnRate = THREE.MathUtils.damp(this.smoothTurnRate, instTurn, 8.5, dt);

    this.root.position.x += Math.sin(this.heading) * speed * dt;
    this.root.position.z += Math.cos(this.heading) * speed * dt;

    resolveMonsterHouseHitbox(houses, this.root.position, this.heading, 4.5, 2.2, 1.15);

    const rad = Math.hypot(this.root.position.x, this.root.position.z);
    if (rad > GAME_CONFIG.WORLD_RADIUS - 12) {
      const s = (GAME_CONFIG.WORLD_RADIUS - 12) / rad;
      this.root.position.x *= s;
      this.root.position.z *= s;
    }

    const gY = groundHeightAt(this.root.position.x, this.root.position.z);
    const swimCruiseY = GAME_CONFIG.WATER_LEVEL - (waterDepth > 6 ? 3.8 : 2.1);
    const targetY = inWater ? Math.max(gY, swimCruiseY) : gY;
    this.root.position.y = THREE.MathUtils.damp(this.root.position.y, targetY, 8, dt);
    this.root.rotation.y = this.heading;

    // ==================== HUGE FLUID MULTI-SEGMENT ANIMATION & NATURAL DOWNWARD ARMS ====================
    const gaitRate = inWater ? 3.8 + speed * 0.34 : 2.1 + speed * 0.85;
    this.walkPhase += dt * gaitRate;
    const amp = THREE.MathUtils.clamp(speed / 6.2, 0.32, 1.42);

    if (!inWater && speed > 1.5) {
      const half = Math.floor(this.walkPhase / Math.PI);
      if (half !== this.lastStepHalf) {
        this.lastStepHalf = half;
        ctx.onFootstep(distToPlayer);
      }
    }

    const sL = Math.sin(this.walkPhase);
    const cL = Math.cos(this.walkPhase);
    const sR = Math.sin(this.walkPhase + Math.PI);
    const cR = Math.cos(this.walkPhase + Math.PI);

    // Big dramatic leg strides & visible limp when leg wounded/severed
    const lLegMult = this.wounds.leftLegStage > 0 ? 0.55 : 1.0;
    const rLegMult = this.wounds.rightLegStage > 0 ? 0.55 : 1.0;
    const limpDip =
      (this.wounds.leftLegStage > 0 ? Math.max(0, -sL) * 0.24 : 0) +
      (this.wounds.rightLegStage > 0 ? Math.max(0, -sR) * 0.24 : 0);

    let lHip: number;
    let lKnee: number;
    let lAnkle: number;
    let rHip: number;
    let rKnee: number;
    let rAnkle: number;
    if (inWater) {
      lHip = 1.24 + sL * 0.28;
      rHip = 1.24 + sR * 0.28;
      lKnee = -0.18 + cL * 0.14;
      rKnee = -0.18 + cR * 0.14;
      lAnkle = 0.36 + sL * 0.18;
      rAnkle = 0.36 + sR * 0.18;
    } else {
      lHip = -sL * 0.78 * amp * lLegMult;
      lKnee = Math.max(0, cL) * 0.86 * amp * lLegMult;
      lAnkle = -Math.max(0, cL) * 0.54 * amp * lLegMult;
      rHip = -sR * 0.78 * amp * rLegMult;
      rKnee = Math.max(0, cR) * 0.86 * amp * rLegMult;
      rAnkle = -Math.max(0, cR) * 0.54 * amp * rLegMult;
    }

    let targetDuelRear = 0;
    let targetDuelTwist = 0;
    let targetTailWhip = 0;
    if (this.duelRoarTimer > 0) {
      const rp = Math.sin(Math.min(1, this.duelRoarTimer / 1.35) * Math.PI);
      targetDuelRear = rp * 0.65;
    }
    if (this.swipeTimer > 0) {
      const sp = 1 - this.swipeTimer / 0.72;
      // Huge single-arm windup & cross-body cleave twist!
      const wind = THREE.MathUtils.smoothstep(sp, 0, 0.32) * (1 - THREE.MathUtils.smoothstep(sp, 0.32, 0.54));
      const cleave = THREE.MathUtils.smoothstep(sp, 0.32, 0.68) * (1 - THREE.MathUtils.smoothstep(sp, 0.74, 1));
      targetDuelTwist = (wind * 0.52 - cleave * 0.78) * this.swipeSide;
      targetDuelRear = wind * 0.38 - cleave * 0.28;
      targetTailWhip = -targetDuelTwist * 0.85;
    }

    let recoilPitch = 0;
    let recoilRoll = 0;
    if (this.recoilTimer > 0) {
      const rec = Math.sin(Math.min(1, this.recoilTimer / 0.54) * Math.PI);
      recoilPitch = -rec * 0.42;
      recoilRoll = rec * 0.38 * this.recoilSide;
      targetDuelTwist += rec * 0.44 * this.recoilSide;
    }

    this.smoothDuelRear = THREE.MathUtils.damp(this.smoothDuelRear, targetDuelRear, 7.2, dt);
    this.smoothDuelTwist = THREE.MathUtils.damp(this.smoothDuelTwist, targetDuelTwist, 8.2, dt);
    this.smoothTailWhip = THREE.MathUtils.damp(this.smoothTailWhip, targetTailWhip, 7.8, dt);

    const isThreatRoar = this.roarTimer > 0 || this.duelRoarTimer > 0;
    const dodgeBank = this.dodgeTimer > 0 ? this.dodgeDir * 0.46 : 0;
    const biteDip = this.biteTimer > 0 ? Math.sin(Math.min(1, this.biteTimer / 0.56) * Math.PI) * 0.42 : 0;
    const runLean = !inWater && chasing ? 0.28 : inWater ? 0.06 : 0.12;

    if (isThreatRoar) {
      this.sRoarSweepPhase += dt * 1.45;
    } else {
      this.sRoarSweepPhase = 0;
    }
    const roarSweep = isThreatRoar ? Math.sin(this.sRoarSweepPhase) : 0;
    const roarPitch = isThreatRoar ? -0.32 : 0;

    // Big sinuous lateral S-wave during swimming + smooth spine cascade during EVERY turn!
    const swimWave = inWater ? Math.sin(this.walkPhase) * 0.28 : sL * 0.08 * amp;
    const swimRoll = inWater ? Math.cos(this.walkPhase) * 0.085 : sL * 0.075 * amp;
    const turnWave = this.smoothTurnRate * 0.26;

    this.headLookYaw = THREE.MathUtils.damp(
      this.headLookYaw,
      THREE.MathUtils.clamp(diff, -0.78, 0.78) - this.smoothDuelTwist * 0.35,
      5.0,
      dt,
    );

    const tBodyY =
      (inWater ? 2.12 + Math.sin(elapsed * 2.0) * 0.14 : 2.48) +
      (!inWater && chasing ? Math.abs(sL) * 0.42 : !inWater ? Math.abs(sL) * 0.18 : 0) -
      biteDip * 0.2 -
      limpDip +
      this.smoothDuelRear * 0.76;

    const tTorsoX = runLean + biteDip * 0.32 + roarPitch * 0.35 - this.smoothDuelRear * 0.48 + recoilPitch * 0.6;
    const tTorsoY = this.smoothDuelTwist * 0.34 + swimWave * 0.45 + roarSweep * 0.18 + turnWave * 0.22;
    const tTorsoZ = dodgeBank + recoilRoll + swimRoll + this.smoothDuelTwist * 0.22 - this.smoothTurnRate * 0.06;

    const tMidX = biteDip * 0.18 + roarPitch * 0.25 - this.smoothDuelRear * 0.2 + recoilPitch * 0.3;
    const tMidY = this.smoothDuelTwist * 0.32 - swimWave * 0.42 + roarSweep * 0.22 + turnWave * 0.32;
    const tMidZ = swimRoll * 0.6 + recoilRoll * 0.3;

    const tFrontX = biteDip * 0.22 + roarPitch * 0.22 - this.smoothDuelRear * 0.16;
    const tFrontY = this.smoothDuelTwist * 0.34 + swimWave * 0.48 + roarSweep * 0.26 + turnWave * 0.36;
    const tFrontZ = swimRoll * 0.5 + this.smoothDuelTwist * 0.15;

    // 3-Segment S-curved Neck cascade + Head
    const totalHeadYaw = this.headLookYaw - swimWave * 0.55 + roarSweep * 0.68 + turnWave * 0.48;
    const totalHeadPitch = roarPitch * 0.78 + biteDip * 0.36 - (chasing && !inWater ? 0.14 : 0);

    const tNeck1X = totalHeadPitch * 0.36;
    const tNeck1Y = totalHeadYaw * 0.3;
    const tNeck1Z = roarSweep * 0.08 + turnWave * 0.14;
    const tNeck2X = totalHeadPitch * 0.34;
    const tNeck2Y = totalHeadYaw * 0.32;
    const tNeck3X = totalHeadPitch * 0.3;
    const tNeck3Y = totalHeadYaw * 0.26;
    const tHeadX = totalHeadPitch * 0.28 + biteDip * 0.28;
    const tHeadY = totalHeadYaw * 0.28;
    const tHeadZ = recoilRoll * 0.38 + roarSweep * 0.14;

    const tJawX =
      this.biteTimer > 0
        ? Math.sin(Math.min(1, this.biteTimer / 0.56) * Math.PI) * 0.92
        : isThreatRoar
          ? 0.86 + Math.sin(elapsed * 14) * 0.08
          : 0.08;
    const tTongueX = isThreatRoar ? 0.42 + Math.sin(elapsed * 16) * 0.1 : 0.04;
    const tTongueY = isThreatRoar ? Math.sin(elapsed * 11) * 0.1 : 0;

    // ARMS — FIXED SO ARMS NEVER POINT UPWARD!
    // upperArmGeo drops downward along -Y:
    //   armX > 0 rotates downward arm slightly BACKWARD along chest/ribs (natural relaxed posture!)
    //   armX slightly negative (-0.28) reaches straight FORWARD at chest level — NEVER raised overhead!
    let lArmX: number;
    let lArmY: number;
    let lArmZ: number;
    let rArmX: number;
    let rArmY: number;
    let rArmZ: number;
    let lForeX: number;
    let lForeY = 0;
    let lForeZ = 0;
    let rForeX: number;
    let rForeY = 0;
    let rForeZ = 0;
    let lHandX = 0.08;
    let lHandY = 0;
    let rHandX = 0.08;
    let rHandY = 0;
    let dampRate = 5.6;

    if (this.swipeTimer > 0) {
      // STRICTLY SINGLE-ARM WIDE HORIZONTAL/DOWNWARD SLASH!
      const sp = 1 - this.swipeTimer / 0.72;
      const wind = THREE.MathUtils.smoothstep(sp, 0, 0.32) * (1 - THREE.MathUtils.smoothstep(sp, 0.32, 0.54));
      const cleave = THREE.MathUtils.smoothstep(sp, 0.32, 0.7) * (1 - THREE.MathUtils.smoothstep(sp, 0.74, 1));
      dampRate = 9.5;

      if (this.swipeSide === 1) {
        // Right arm sweeps HUGE across body while left arm stays tucked downward
        rArmX = 0.36 - cleave * 0.62 + wind * 0.22; // bounded [-0.26, +0.58] — stays chest-level!
        rArmY = -wind * 0.75 + cleave * 1.18;
        rArmZ = -0.28 - wind * 0.22;
        rForeX = -0.42 - cleave * 0.36 + wind * 0.14;
        rForeY = cleave * 0.52;
        rHandX = 0.28 * cleave;
        rHandY = cleave * 0.42;

        lArmX = 0.34 + sR * 0.18 * amp;
        lArmY = -0.08;
        lArmZ = 0.16;
        lForeX = -0.36;
      } else {
        // Left arm sweeps HUGE across body while right arm stays tucked downward
        lArmX = 0.36 - cleave * 0.62 + wind * 0.22;
        lArmY = wind * 0.75 - cleave * 1.18;
        lArmZ = 0.28 + wind * 0.22;
        lForeX = -0.42 - cleave * 0.36 + wind * 0.14;
        lForeY = -cleave * 0.52;
        lHandX = 0.28 * cleave;
        lHandY = -cleave * 0.42;

        rArmX = 0.34 + sL * 0.18 * amp;
        rArmY = 0.08;
        rArmZ = -0.16;
        rForeX = -0.36;
      }
    } else if (isThreatRoar) {
      // Wide low chest-level threatening spread ("사--악") — armX stays +0.16 downward, Z ≤ 0.46 so arms NEVER go up!
      dampRate = 3.5;
      const spreadPulse = 0.44 + Math.sin(this.sRoarSweepPhase * 0.8) * 0.06;
      lArmX = 0.16;
      lArmY = 0.38 + roarSweep * 0.22;
      lArmZ = spreadPulse;
      rArmX = 0.16;
      rArmY = -0.38 + roarSweep * 0.22;
      rArmZ = -spreadPulse;
      lForeX = -0.42;
      rForeX = -0.42;
      lForeZ = -0.12;
      rForeZ = 0.12;
      lHandX = 0.24;
      rHandX = 0.24;
    } else if (inWater) {
      // Sleek streamlined pectoral tuck in water
      dampRate = 4.6;
      lArmX = 0.92 + sR * 0.12;
      rArmX = 0.92 + sL * 0.12;
      lArmY = 0.1;
      rArmY = -0.1;
      lArmZ = 0.34 + swimWave * 0.12;
      rArmZ = -0.34 + swimWave * 0.12;
      lForeX = -0.22;
      rForeX = -0.22;
    } else {
      // Natural heavy downward-hanging arms swinging rhythmically beside chest/ribs
      dampRate = 5.8;
      const armBase = chasing ? 0.38 : 0.28;
      lArmX = armBase + sR * 0.28 * amp;
      rArmX = armBase + sL * 0.28 * amp;
      lArmY = 0.06;
      rArmY = -0.06;
      lArmZ = 0.16;
      rArmZ = -0.16;
      lForeX = -0.36 - Math.max(0, sL) * 0.18 * amp;
      rForeX = -0.36 - Math.max(0, sR) * 0.18 * amp;
    }

    this.applySmoothedPose(dt, dampRate, {
      bodyY: tBodyY,
      torsoX: tTorsoX,
      torsoY: tTorsoY,
      torsoZ: tTorsoZ,
      midX: tMidX,
      midY: tMidY,
      midZ: tMidZ,
      frontX: tFrontX,
      frontY: tFrontY,
      frontZ: tFrontZ,
      neck1X: tNeck1X,
      neck1Y: tNeck1Y,
      neck1Z: tNeck1Z,
      neck2X: tNeck2X,
      neck2Y: tNeck2Y,
      neck3X: tNeck3X,
      neck3Y: tNeck3Y,
      headX: tHeadX,
      headY: tHeadY,
      headZ: tHeadZ,
      jawX: tJawX,
      tongueX: tTongueX,
      tongueY: tTongueY,
      lArmX,
      lArmY,
      lArmZ,
      rArmX,
      rArmY,
      rArmZ,
      lForeX,
      lForeY,
      lForeZ,
      rForeX,
      rForeY,
      rForeZ,
      lHandX,
      lHandY,
      rHandX,
      rHandY,
      lHip,
      lKnee,
      lAnkle,
      rHip,
      rKnee,
      rAnkle,
    });

    // Subtle secondary articulation on 2nd tongue segment & fingers
    this.tongueTipPivot.rotation.x = isThreatRoar ? Math.sin(elapsed * 22) * 0.24 : 0.04;
    const fingerCurl = this.swipeTimer > 0 ? -0.38 : isThreatRoar ? -0.22 : 0.14;
    for (let i = 0; i < 3; i++) {
      if (this.leftFingers[i]) {
        this.leftFingers[i].rotation.x = THREE.MathUtils.damp(
          this.leftFingers[i].rotation.x,
          0.14 + (this.swipeSide === -1 ? fingerCurl : 0),
          9,
          dt,
        );
      }
      if (this.rightFingers[i]) {
        this.rightFingers[i].rotation.x = THREE.MathUtils.damp(
          this.rightFingers[i].rotation.x,
          0.14 + (this.swipeSide === 1 ? fingerCurl : 0),
          9,
          dt,
        );
      }
    }

    const plumeRate = inWater ? 4.8 : 2.8 + amp * 1.6;
    const plumeAmp = inWater ? 0.1 : 0.055 + (isThreatRoar ? 0.045 : 0);
    for (let i = 0; i < this.featherPlumes.length; i++) {
      this.featherPlumes[i].rotation.z = Math.sin(elapsed * plumeRate + i * 0.7) * plumeAmp;
    }

    this.animateTail(amp, inWater, turnWave);
  }

  private applySmoothedPose(
    dt: number,
    rate: number,
    t: {
      bodyY: number;
      torsoX: number;
      torsoY: number;
      torsoZ: number;
      midX: number;
      midY: number;
      midZ: number;
      frontX: number;
      frontY: number;
      frontZ: number;
      neck1X: number;
      neck1Y: number;
      neck1Z: number;
      neck2X: number;
      neck2Y: number;
      neck3X: number;
      neck3Y: number;
      headX: number;
      headY: number;
      headZ: number;
      jawX: number;
      tongueX: number;
      tongueY: number;
      lArmX: number;
      lArmY: number;
      lArmZ: number;
      rArmX: number;
      rArmY: number;
      rArmZ: number;
      lForeX: number;
      lForeY: number;
      lForeZ: number;
      rForeX: number;
      rForeY: number;
      rForeZ: number;
      lHandX: number;
      lHandY: number;
      rHandX: number;
      rHandY: number;
      lHip: number;
      lKnee: number;
      lAnkle: number;
      rHip: number;
      rKnee: number;
      rAnkle: number;
    },
  ) {
    const d = THREE.MathUtils.damp;
    const soft = Math.min(rate, 5.2);
    this.sBodyY = d(this.sBodyY, t.bodyY, rate, dt);
    this.sTorsoX = d(this.sTorsoX, t.torsoX, rate, dt);
    this.sTorsoY = d(this.sTorsoY, t.torsoY, rate, dt);
    this.sTorsoZ = d(this.sTorsoZ, t.torsoZ, rate, dt);
    this.sMidX = d(this.sMidX, t.midX, rate, dt);
    this.sMidY = d(this.sMidY, t.midY, rate, dt);
    this.sMidZ = d(this.sMidZ, t.midZ, rate, dt);
    this.sFrontX = d(this.sFrontX, t.frontX, rate, dt);
    this.sFrontY = d(this.sFrontY, t.frontY, rate, dt);
    this.sFrontZ = d(this.sFrontZ, t.frontZ, rate, dt);

    this.sNeck1X = d(this.sNeck1X, t.neck1X, soft, dt);
    this.sNeck1Y = d(this.sNeck1Y, t.neck1Y, soft, dt);
    this.sNeck1Z = d(this.sNeck1Z, t.neck1Z, soft, dt);
    this.sNeck2X = d(this.sNeck2X, t.neck2X, soft, dt);
    this.sNeck2Y = d(this.sNeck2Y, t.neck2Y, soft, dt);
    this.sNeck3X = d(this.sNeck3X, t.neck3X, soft, dt);
    this.sNeck3Y = d(this.sNeck3Y, t.neck3Y, soft, dt);
    this.sHeadX = d(this.sHeadX, t.headX, soft, dt);
    this.sHeadY = d(this.sHeadY, t.headY, soft, dt);
    this.sHeadZ = d(this.sHeadZ, t.headZ, soft, dt);
    this.sJawX = d(this.sJawX, t.jawX, Math.max(rate, 6.5), dt);
    this.sTongueX = d(this.sTongueX, t.tongueX, 5.5, dt);
    this.sTongueY = d(this.sTongueY, t.tongueY, 5.5, dt);

    this.sLArmX = d(this.sLArmX, t.lArmX, rate, dt);
    this.sLArmY = d(this.sLArmY, t.lArmY, rate, dt);
    this.sLArmZ = d(this.sLArmZ, t.lArmZ, rate, dt);
    this.sRArmX = d(this.sRArmX, t.rArmX, rate, dt);
    this.sRArmY = d(this.sRArmY, t.rArmY, rate, dt);
    this.sRArmZ = d(this.sRArmZ, t.rArmZ, rate, dt);
    this.sLForeX = d(this.sLForeX, t.lForeX, rate, dt);
    this.sLForeY = d(this.sLForeY, t.lForeY, rate, dt);
    this.sLForeZ = d(this.sLForeZ, t.lForeZ, rate, dt);
    this.sRForeX = d(this.sRForeX, t.rForeX, rate, dt);
    this.sRForeY = d(this.sRForeY, t.rForeY, rate, dt);
    this.sRForeZ = d(this.sRForeZ, t.rForeZ, rate, dt);
    this.sLHandX = d(this.sLHandX, t.lHandX, rate, dt);
    this.sLHandY = d(this.sLHandY, t.lHandY, rate, dt);
    this.sRHandX = d(this.sRHandX, t.rHandX, rate, dt);
    this.sRHandY = d(this.sRHandY, t.rHandY, rate, dt);

    this.sLHip = d(this.sLHip, t.lHip, rate + 1.5, dt);
    this.sLKnee = d(this.sLKnee, t.lKnee, rate + 1.5, dt);
    this.sLAnkle = d(this.sLAnkle, t.lAnkle, rate + 1.5, dt);
    this.sRHip = d(this.sRHip, t.rHip, rate + 1.5, dt);
    this.sRKnee = d(this.sRKnee, t.rKnee, rate + 1.5, dt);
    this.sRAnkle = d(this.sRAnkle, t.rAnkle, rate + 1.5, dt);

    this.bodyPivot.position.y = this.sBodyY;
    this.torsoGroup.rotation.set(this.sTorsoX, this.sTorsoY, this.sTorsoZ);
    this.midSpinePivot.rotation.set(this.sMidX, this.sMidY, this.sMidZ);
    this.frontSpinePivot.rotation.set(this.sFrontX, this.sFrontY, this.sFrontZ);
    this.neckSeg1.rotation.set(this.sNeck1X, this.sNeck1Y, this.sNeck1Z);
    this.neckSeg2.rotation.set(this.sNeck2X, this.sNeck2Y, 0);
    this.neckSeg3.rotation.set(this.sNeck3X, this.sNeck3Y, 0);
    this.headPivot.rotation.set(this.sHeadX, this.sHeadY, this.sHeadZ);
    this.jawPivot.rotation.x = this.sJawX;
    this.tonguePivot.rotation.set(this.sTongueX, this.sTongueY, 0);

    this.leftArm.rotation.set(this.sLArmX, this.sLArmY, this.sLArmZ);
    this.rightArm.rotation.set(this.sRArmX, this.sRArmY, this.sRArmZ);
    this.leftForearm.rotation.set(this.sLForeX, this.sLForeY, this.sLForeZ);
    this.rightForearm.rotation.set(this.sRForeX, this.sRForeY, this.sRForeZ);
    this.leftHand.rotation.set(this.sLHandX, this.sLHandY, 0);
    this.rightHand.rotation.set(this.sRHandX, this.sRHandY, 0);

    this.legL.hip.rotation.x = this.sLHip;
    this.legL.knee.rotation.x = this.sLKnee;
    this.legL.ankle.rotation.x = this.sLAnkle;
    this.legR.hip.rotation.x = this.sRHip;
    this.legR.knee.rotation.x = this.sRKnee;
    this.legR.ankle.rotation.x = this.sRAnkle;
  }

  public getHeadWorldPosition(out: THREE.Vector3): THREE.Vector3 {
    this.headPivot.getWorldPosition(out);
    return out;
  }

  public getMouthWorldPosition(out: THREE.Vector3): THREE.Vector3 {
    out.set(0, 0.06, 1.85);
    this.headPivot.localToWorld(out);
    return out;
  }

  /**
   * Preserves the exact FNaF-style face-only roaring devour jumpscare matching File__0__1798275817_f4819b6f.mp4!
   */
  public updateJumpscare(p: number, elapsed: number) {
    this.root.rotation.z = 0;
    this.jawPivot.visible = true;
    this.jawStump.visible = false;

    this.legL.hip.rotation.x = -0.32;
    this.legL.knee.rotation.x = 0.25;
    this.legL.ankle.rotation.x = -0.14;
    this.legR.hip.rotation.x = 0.14;
    this.legR.knee.rotation.x = 0.18;
    this.legR.ankle.rotation.x = -0.08;

    const lungeIn = THREE.MathUtils.smoothstep(p, 0.0, 0.3);
    const closeHold =
      THREE.MathUtils.smoothstep(p, 0.24, 0.42) * (1 - THREE.MathUtils.smoothstep(p, 0.72, 0.86));
    const swallowDrive = THREE.MathUtils.smoothstep(p, 0.7, 0.94);
    const jawSnapShut = THREE.MathUtils.smoothstep(p, 0.82, 0.95);

    // Tuck BOTH arms completely down & back out of frame so only the roaring face appears
    this.leftArm.rotation.set(1.42, 0.15, 0.22);
    this.rightArm.rotation.set(1.42, -0.15, -0.22);
    this.leftForearm.rotation.set(0.5, 0, 0);
    this.rightForearm.rotation.set(0.5, 0, 0);
    this.leftHand.rotation.set(0, 0, 0);
    this.rightHand.rotation.set(0, 0, 0);

    this.bodyPivot.position.y = 2.68 + lungeIn * 0.18 - swallowDrive * 0.28;
    this.torsoGroup.rotation.set(
      0.12 + lungeIn * 0.1 + swallowDrive * 0.24,
      Math.sin(elapsed * 42) * 0.025 * closeHold,
      Math.cos(elapsed * 48) * 0.02 * closeHold,
    );
    this.midSpinePivot.rotation.set(0, 0, 0);
    this.frontSpinePivot.rotation.set(0, 0, 0);

    const jitter = closeHold * (1 - jawSnapShut * 0.9);
    const jYaw = Math.sin(elapsed * 56) * 0.055 * jitter;
    const jPitch = Math.cos(elapsed * 64) * 0.042 * jitter;
    const jRoll = Math.sin(elapsed * 46) * 0.06 * jitter;

    const neckPitch = -0.34 + lungeIn * 0.08 + swallowDrive * 0.26;
    this.neckSeg1.rotation.set(neckPitch * 0.4, jYaw * 0.18, 0.02 * closeHold + jRoll * 0.12);
    this.neckSeg2.rotation.set(neckPitch * 0.35, jYaw * 0.14, 0.02 * closeHold + jRoll * 0.1);
    this.neckSeg3.rotation.set(neckPitch * 0.25, jYaw * 0.12, 0.02 * closeHold + jRoll * 0.08);
    this.headPivot.rotation.set(
      -0.24 + jPitch + swallowDrive * 0.34,
      -0.12 * closeHold + jYaw * 0.5,
      0.16 * closeHold + jRoll * 0.55,
    );

    const openAngle = (1.12 + Math.sin(elapsed * 34) * 0.065 * jitter) * (1 - jawSnapShut * 0.97);
    this.jawPivot.rotation.x = Math.max(0.02, openAngle);
    this.tonguePivot.rotation.x = (0.38 + Math.sin(elapsed * 36) * 0.1) * (1 - jawSnapShut);
    this.tonguePivot.rotation.y = Math.sin(elapsed * 26) * 0.08 * (1 - jawSnapShut);
    this.tongueTipPivot.rotation.x = Math.sin(elapsed * 34) * 0.16 * (1 - jawSnapShut);

    this.tailPivots.forEach((tp, idx) => {
      tp.rotation.y = Math.sin(elapsed * 7 - idx * 0.4) * 0.08;
    });
  }

  private triggerSingleArmSwipe(distToPlayer: number, onSlash?: (d: number) => void) {
    this.swipeTimer = 0.72;
    const leftIntact = this.wounds.leftArmStage < 2;
    const rightIntact = this.wounds.rightArmStage < 2;
    if (leftIntact && !rightIntact) {
      this.swipeSide = -1;
    } else if (rightIntact && !leftIntact) {
      this.swipeSide = 1;
    } else {
      this.swipeSide = this.swipeSide === 1 ? -1 : 1;
    }
    onSlash?.(distToPlayer);
  }

  private animateTail(amp: number, inWater: boolean, turnWave: number) {
    const swimMult = inWater ? 1.85 : 1.1;
    for (let idx = 0; idx < this.tailPivots.length; idx++) {
      this.tailPivots[idx].rotation.y =
        Math.sin(this.walkPhase - idx * 0.52) * (0.14 + idx * 0.075) * Math.max(0.65, amp) * swimMult +
        this.smoothTailWhip * (0.2 + idx * 0.11) -
        turnWave * (0.14 + idx * 0.07);
    }
  }

  public dispose() {
    this.disposables.forEach((d) => d.dispose());
  }
}
