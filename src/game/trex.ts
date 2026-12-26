import * as THREE from 'three';
import { buildCurvedCone, buildOrganicLoft } from './geometryUtils';
import {
  addRectAvoidForceXZ,
  getRotatedHalfExtents,
  PLAYER_HITBOX,
  rectsOverlapXZ,
  TREX_HITBOX,
} from './hitbox';
import { HouseInstance, resolveMonsterHouseHitbox } from './houses';
import { CircleObstacle, groundHeightAt, waterDepthAt } from './terrain';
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

// Exact cold ashen-white / stony-gray Parasitic Rex palette from the user's video
const COL_DORSAL = new THREE.Color('#8c8f94');
const COL_LATERAL = new THREE.Color('#babdc0');
const COL_VENTRAL = new THREE.Color('#cecfd1');
const COL_CREASE = new THREE.Color('#4a4c50');
const COL_FLESH_DARK = new THREE.Color('#4f0a16');
const COL_FLESH_MID = new THREE.Color('#7a1628');
const COL_FLESH_TIP = new THREE.Color('#9e2538');

export interface TrexUpdateContext {
  dt: number;
  elapsed: number;
  playerPos: THREE.Vector3;
  playerCrouching: boolean;
  playerFlashlightOn: boolean;
  playerLookDir: THREE.Vector3;
  playerNoise: number; // 0..1
  playerNoiseOrigin: THREE.Vector3 | null;
  obstacles: CircleObstacle[];
  houses?: readonly HouseInstance[];
  playerHouseFloor?: HouseFloorZone;
  spinoPos?: THREE.Vector3;
  spinoHp?: number;
  spinoKnockedOut?: boolean;
  isShowcase?: boolean;
  jumpscareProgress?: number; // 0..1 during jumpscare sequence
  onFootstep: (distance: number) => void;
  onRoar: (distance: number) => void;
  onDamagePlayer: (damage: number) => void;
  onHitSpino?: (
    dmg: number,
    shoveX: number,
    shoveZ: number,
    attackerPos: THREE.Vector3,
    heavyBlow: boolean,
  ) => void;
  onCatchPlayer: () => void;
}

interface TendrilRig {
  root: THREE.Group;
  mid: THREE.Group;
  tip: THREE.Group;
  phase: number;
  speed: number;
  baseRx: number;
  baseRz: number;
}

/**
 * Exact procedural reconstruction of the "Parasitic Rex" from the user's video:
 * - Low, horizontal, hunchbacked armored silhouette with massive raised hip hump
 * - Dense row of thin jagged bone spines running along neck, back, and long heavy tail
 * - Elongated flat-topped wedge upper skull, pitch-black hollow blind eye sockets
 * - Completely jawless raw crimson shredded cavity with irregular hanging bone-yellow needle teeth
 * - 11 long drooping knotted burgundy-crimson parasitic tendrils whipping wildly when sprinting
 * - Spindly drooping 3-clawed forelimbs with long curved scythe talons
 * - Blind sound-only AI with crouch aggro-break
 */
export class TrexEntity {
  public readonly root = new THREE.Group();
  public aiState: TrexAIState = 'patrol';
  public awareness = 0; // 0..1
  public inSight = false;
  public lastRoarBanner = 0;
  public heading = 0; // radians, 0 = +Z
  public hp: number = GAME_CONFIG.TREX_MAX_HP;
  public readonly maxHp: number = GAME_CONFIG.TREX_MAX_HP;
  public knockoutTimer = 0;
  public fightingSpino = false;
  public readonly hitbox = TREX_HITBOX;
  public readonly wounds: DinoWoundState = createDefaultWoundState();
  private readonly _ext = { hx: TREX_HITBOX.halfW, hz: TREX_HITBOX.halfD };

  // Internal anatomical rig pivots
  private readonly bodyPivot = new THREE.Group();
  private readonly torsoGroup = new THREE.Group();
  private readonly chestBreathGroup = new THREE.Group();
  private readonly neckPivot = new THREE.Group();
  private readonly headPivot = new THREE.Group();
  private readonly tendrils: TendrilRig[] = [];
  private readonly tailPivots: THREE.Group[] = [];
  private readonly leftArmPivot = new THREE.Group();
  private readonly rightArmPivot = new THREE.Group();
  private readonly leftArmDistal = new THREE.Group();
  private readonly rightArmDistal = new THREE.Group();

  private leftArmWound!: THREE.Group;
  private rightArmWound!: THREE.Group;
  private leftArmStump!: THREE.Group;
  private rightArmStump!: THREE.Group;
  private leftLegWound!: THREE.Group;
  private rightLegWound!: THREE.Group;
  private leftLegStump!: THREE.Group;
  private rightLegStump!: THREE.Group;
  private backWound!: THREE.Group;
  private backSevereWound!: THREE.Group;
  private tailWound!: THREE.Group;
  private tailStump!: THREE.Group;
  private jawWound!: THREE.Group;
  private jawSevereStump!: THREE.Group;
  private readonly tmpWoundPos = new THREE.Vector3();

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

  // Animation & combat motion state
  private walkPhase = 0;
  private lastStepHalf = 0;
  private roarTimer = 0;
  private roarAnimAmount = 0;
  private headLookYaw = 0;
  private headLookPitch = 0;
  private headTwitch = 0;
  private chargeBounce = 0;
  private smoothTorsoX = 0.04;
  private smoothTorsoZ = 0;
  private smoothTurnRate = 0;
  private stateTimer = 0;
  private attackTimer = 0;
  private playerBiteCooldown = 0;
  private spinoFightCooldown = 0;
  private biteTimer = 0;
  private dodgeTimer = 0;
  private dodgeDir = 1;
  private knockVelX = 0;
  private knockVelZ = 0;
  private fightStrikeTimer = 0;
  private stunTimer = 0;
  private duelMoveType: 0 | 1 | 2 = 0; // 0: lunging snap bite, 1: skull whip slam, 2: rising maul
  private duelMoveDuration = 0.72;
  private duelSide: 1 | -1 = 1;
  private duelCircleDir: 1 | -1 = 1;
  private duelRoarTimer = 0;
  private recoilTimer = 0;
  private recoilSide: 1 | -1 = 1;
  private smoothDuelPitch = 0;
  private smoothDuelYaw = 0;
  private smoothDuelRear = 0;

  // Navigation / AI state
  private patrolTarget = new THREE.Vector3(45, 0, -45);
  private investigateTarget = new THREE.Vector3();
  private lastKnownPlayerPos = new THREE.Vector3();
  private memoryTimer = 0;
  private roarCooldown = 0;
  private readonly tmpVec = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();

  private readonly disposables: Array<{ dispose: () => void }> = [];

  constructor(skinTextures: MaterialTextureSet, _eyeTexture: THREE.CanvasTexture) {
    // Weathered stony-white armored reptilian skin matching Parasitic Rex
    const skinMat = new THREE.MeshPhysicalMaterial({
      vertexColors: true,
      map: skinTextures.map,
      bumpMap: skinTextures.bumpMap,
      bumpScale: 0.085,
      roughnessMap: skinTextures.roughnessMap,
      roughness: 0.62,
      metalness: 0.04,
      clearcoat: 0.28, // wet rain sheen over armored scales
      clearcoatRoughness: 0.36,
    });

    const fleshMat = new THREE.MeshPhysicalMaterial({
      color: '#731526',
      roughness: 0.26,
      metalness: 0.02,
      clearcoat: 0.9,
      clearcoatRoughness: 0.16,
      emissive: new THREE.Color('#210308'),
      emissiveIntensity: 0.28,
    });

    const fleshDarkMat = new THREE.MeshPhysicalMaterial({
      color: '#3f0711',
      roughness: 0.22,
      clearcoat: 0.95,
      clearcoatRoughness: 0.12,
    });

    const tendrilMat = new THREE.MeshPhysicalMaterial({
      vertexColors: true,
      roughness: 0.24,
      metalness: 0.02,
      clearcoat: 0.85,
      clearcoatRoughness: 0.18,
      emissive: new THREE.Color('#28040b'),
      emissiveIntensity: 0.26,
    });

    const boneToothMat = new THREE.MeshPhysicalMaterial({
      color: '#c9bc9a', // weathered yellow-ivory fangs & scythe claws
      roughness: 0.34,
      metalness: 0.03,
      clearcoat: 0.38,
      clearcoatRoughness: 0.28,
    });

    const spineMat = new THREE.MeshStandardMaterial({
      color: '#756d5e', // dark weathered needle bone spines
      roughness: 0.62,
      metalness: 0.05,
    });

    const socketVoidMat = new THREE.MeshStandardMaterial({
      color: '#070607', // hollow blind pitch-black eye sockets
      roughness: 0.95,
    });

    const clawBloodMat = new THREE.MeshPhysicalMaterial({
      color: '#b8aa88',
      roughness: 0.28,
      clearcoat: 0.52,
    });

    this.disposables.push(
      skinMat,
      fleshMat,
      fleshDarkMat,
      tendrilMat,
      boneToothMat,
      spineMat,
      socketVoidMat,
      clawBloodMat,
    );

    const woundMats = createWoundMaterials(this.disposables);

    // Lower, horizontal battering-ram stance (~2.75m hip height, matches video proportions!)
    this.bodyPivot.position.set(0, 2.75, 0);
    this.root.add(this.bodyPivot);
    this.bodyPivot.add(this.torsoGroup);
    this.torsoGroup.add(this.chestBreathGroup);

    this.buildTorsoAndHump(skinMat, spineMat, fleshDarkMat, woundMats);
    this.buildNeckAndParasiticHead(
      skinMat,
      fleshMat,
      fleshDarkMat,
      tendrilMat,
      boneToothMat,
      spineMat,
      socketVoidMat,
      woundMats,
    );
    this.buildLongHorizontalTail(skinMat, spineMat, woundMats);
    this.buildSpindlyForelimbs(skinMat, boneToothMat, fleshDarkMat, woundMats);
    this.buildHindLeg(this.legL, 1, skinMat, clawBloodMat, fleshDarkMat, woundMats);
    this.buildHindLeg(this.legR, -1, skinMat, clawBloodMat, fleshDarkMat, woundMats);

    const seenGeo = new Set<THREE.BufferGeometry>();
    this.root.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        if (mesh.geometry && !seenGeo.has(mesh.geometry)) {
          seenGeo.add(mesh.geometry);
          this.disposables.push(mesh.geometry);
        }
      }
    });
  }

  private buildTorsoAndHump(
    skinMat: THREE.Material,
    spineMat: THREE.Material,
    fleshDarkMat: THREE.Material,
    woundMats: ReturnType<typeof createWoundMaterials>,
  ) {
    // Low horizontal body with huge heavy hunched hip/shoulder ridge matching 00:02 & 00:07!
    const torsoGeo = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0.16, -2.1), rx: 0.78, ryTop: 0.85, ryBot: 0.62 },
        { center: new THREE.Vector3(0, 0.42, -1.05), rx: 1.08, ryTop: 1.24, ryBot: 0.92 }, // huge hump peak
        { center: new THREE.Vector3(0, 0.28, 0.05), rx: 1.02, ryTop: 1.15, ryBot: 0.96 },
        { center: new THREE.Vector3(0, 0.18, 1.15), rx: 0.88, ryTop: 0.92, ryBot: 0.82 },
        { center: new THREE.Vector3(0, 0.12, 2.08), rx: 0.68, ryTop: 0.72, ryBot: 0.56 },
      ],
      radialSegments: 28,
      curveSubdivisions: 28,
      defaultDorsal: COL_DORSAL,
      defaultLateral: COL_LATERAL,
      defaultVentral: COL_VENTRAL,
      bellyHeight: -0.22,
      uvRepeatU: 2.5,
      uvRepeatV: 2.0,
      vertexMod: (u, theta, p, nrm) => {
        // Prominent faceted dorsal armor ridge / hunched shoulder spine
        const top = Math.max(0, Math.sin(theta));
        const ridge = Math.pow(top, 8) * 0.18;
        // Ribbed flanks visible in 00:08
        const ribs = Math.sin(u * Math.PI * 12) * Math.pow(Math.abs(Math.cos(theta)), 2) * 0.045;
        p.addScaledVector(nrm, ridge + ribs);
      },
      colorMod: (u, theta, color) => {
        const side = Math.abs(Math.cos(theta));
        // Darken hunched lower flanks & rib crevices
        if (Math.sin(theta) < -0.25 && u > 0.35 && u < 0.85) {
          color.lerp(COL_CREASE, 0.42);
        }
        // Subtle bloody stain trailing under chest from jawless mouth!
        if (u > 0.65 && Math.sin(theta) < -0.55) {
          color.lerp(COL_FLESH_DARK, 0.55);
        }
        // Armor plate seam shadow behind shoulder hump
        const humpCrease = Math.exp(-Math.pow((u - 0.52) / 0.1, 2)) * side * 0.25;
        color.lerp(COL_CREASE, humpCrease);
      },
    });
    this.chestBreathGroup.add(new THREE.Mesh(torsoGeo, skinMat));

    // Massive angled armored hip/shoulder plates (distinct boxy-organic hump in 00:02 & 00:15!)
    const humpGeo = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0.1, -1.65), rx: 0.92, ryTop: 0.55, ryBot: 0.35 },
        { center: new THREE.Vector3(0, 0.92, -0.78), rx: 0.96, ryTop: 0.68, ryBot: 0.48 },
        { center: new THREE.Vector3(0, 0.62, 0.42), rx: 0.82, ryTop: 0.48, ryBot: 0.38 },
        { center: new THREE.Vector3(0, 0.22, 1.35), rx: 0.58, ryTop: 0.32, ryBot: 0.28 },
      ],
      radialSegments: 16,
      curveSubdivisions: 14,
      defaultDorsal: COL_DORSAL,
      defaultLateral: COL_LATERAL,
      defaultVentral: COL_CREASE,
    });
    this.chestBreathGroup.add(new THREE.Mesh(humpGeo, skinMat));

    // Thin bloody torn chest flap / parasitic gill strips beneath ribcage
    const gillGeo = buildCurvedCone(0.04, 0.58, 0.14, 8, 6);
    this.disposables.push(gillGeo);
    for (let i = 0; i < 8; i++) {
      const side = i % 2 === 0 ? 1 : -1;
      const g = new THREE.Mesh(gillGeo, fleshDarkMat);
      g.position.set(side * (0.28 + (i % 4) * 0.08), -0.45, 0.95 + Math.floor(i / 2) * 0.26);
      g.rotation.x = Math.PI + 0.15;
      g.rotation.z = side * 0.18;
      this.chestBreathGroup.add(g);
    }

    // Continuous jagged needle-like dorsal bone spines along the entire hunched back!
    const spineGeo = buildCurvedCone(0.036, 0.72, 0.22, 7, 7);
    this.disposables.push(spineGeo);
    for (let i = 0; i < 16; i++) {
      const t = i / 15;
      const z = -1.95 + t * 3.9;
      const y = 1.05 + Math.sin(t * Math.PI) * 0.58;
      const s = 0.75 + Math.sin(t * Math.PI) * 0.55 + (i % 3 === 0 ? 0.22 : 0);
      const sp = new THREE.Mesh(spineGeo, spineMat);
      sp.position.set((i % 2 === 0 ? 1 : -1) * 0.06, y, z);
      sp.scale.set(0.85, s, 0.85);
      sp.rotation.x = -0.34 - (1 - t) * 0.15;
      this.chestBreathGroup.add(sp);
    }

    this.backWound = createSlashWoundMesh(woundMats, 0.95, 1.8, this.disposables);
    this.backWound.position.set(0.42, 1.05, -0.35);
    this.backWound.rotation.z = -0.5;
    this.chestBreathGroup.add(this.backWound);

    this.backSevereWound = createSlashWoundMesh(woundMats, 1.25, 2.2, this.disposables);
    this.backSevereWound.position.set(-0.35, 1.15, -0.75);
    this.backSevereWound.rotation.z = 0.55;
    this.chestBreathGroup.add(this.backSevereWound);
  }

  private buildNeckAndParasiticHead(
    skinMat: THREE.Material,
    fleshMat: THREE.Material,
    fleshDarkMat: THREE.Material,
    tendrilMat: THREE.Material,
    boneToothMat: THREE.Material,
    spineMat: THREE.Material,
    socketVoidMat: THREE.Material,
    woundMats: ReturnType<typeof createWoundMaterials>,
  ) {
    // Low horizontal forward-thrusting neck straight out of the hunched shoulders
    this.neckPivot.position.set(0, 0.34, 1.95);
    this.chestBreathGroup.add(this.neckPivot);

    const neckGeo = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0.02, -0.25), rx: 0.72, ryTop: 0.68, ryBot: 0.58 },
        { center: new THREE.Vector3(0, 0.18, 0.55), rx: 0.64, ryTop: 0.64, ryBot: 0.44 },
        { center: new THREE.Vector3(0, 0.22, 1.25), rx: 0.62, ryTop: 0.6, ryBot: 0.34 },
      ],
      radialSegments: 22,
      curveSubdivisions: 14,
      defaultDorsal: COL_DORSAL,
      defaultLateral: COL_LATERAL,
      defaultVentral: COL_FLESH_DARK,
      bellyHeight: -0.32,
      colorMod: (_u, theta, color) => {
        if (Math.sin(theta) < -0.42) color.lerp(COL_FLESH_MID, 0.78);
      },
    });
    this.neckPivot.add(new THREE.Mesh(neckGeo, skinMat));

    // Neck spines
    const nSpineGeo = buildCurvedCone(0.032, 0.52, 0.18, 7, 6);
    this.disposables.push(nSpineGeo);
    for (let i = 0; i < 6; i++) {
      const sp = new THREE.Mesh(nSpineGeo, spineMat);
      sp.position.set((i % 2 === 0 ? 1 : -1) * 0.05, 0.74, -0.05 + i * 0.24);
      sp.rotation.x = -0.38;
      this.neckPivot.add(sp);
    }

    // Elongated flat-topped WEDGE upper skull — COMPLETELY JAWLESS underneath!
    this.headPivot.position.set(0, 0.24, 1.2);
    this.neckPivot.add(this.headPivot);

    const skullGeo = buildOrganicLoft({
      sections: [
        // Wide rear braincase sloping down into torn throat
        { center: new THREE.Vector3(0, 0.18, -0.35), rx: 0.64, ryTop: 0.56, ryBot: 0.24 },
        // Sunken eye socket region
        { center: new THREE.Vector3(0, 0.22, 0.45), rx: 0.56, ryTop: 0.52, ryBot: 0.14 },
        // Long flat-topped wedge snout
        { center: new THREE.Vector3(0, 0.2, 1.55), rx: 0.46, ryTop: 0.44, ryBot: 0.1 },
        // Forward snout slightly upturned squared ridge (matches 00:08 & 00:17!)
        { center: new THREE.Vector3(0, 0.22, 2.55), rx: 0.4, ryTop: 0.4, ryBot: 0.09 },
        { center: new THREE.Vector3(0, 0.28, 3.05), rx: 0.34, ryTop: 0.34, ryBot: 0.08 },
      ],
      radialSegments: 24,
      curveSubdivisions: 24,
      defaultDorsal: COL_DORSAL,
      defaultLateral: COL_LATERAL,
      defaultVentral: COL_FLESH_MID,
      bellyHeight: -0.58,
      uvRepeatU: 2.0,
      uvRepeatV: 1.5,
      vertexMod: (u, theta, p, nrm) => {
        const sinT = Math.sin(theta);
        const cosT = Math.abs(Math.cos(theta));
        // Flat boxy analog-horror top crest of the snout
        if (sinT > 0.68) {
          p.y = Math.min(p.y, 0.66 + u * 0.08);
        }
        // Deep hollowed blind eye sockets carved inward on sides!
        const socket = Math.exp(-Math.pow((u - 0.28) / 0.09, 2));
        if (cosT > 0.62 && sinT > 0.05 && sinT < 0.68) {
          p.addScaledVector(nrm, -socket * 0.19);
        }
        // Subtle ragged lip edge along entire severed jawless bottom
        if (sinT < -0.5) {
          p.y += Math.sin(u * 26 + theta * 3) * 0.035;
        }
      },
      colorMod: (u, theta, color) => {
        const sinT = Math.sin(theta);
        const cosT = Math.abs(Math.cos(theta));
        // Deep black hollow stain around blind eye sockets dripping downward
        const socket = Math.exp(-Math.pow((u - 0.28) / 0.085, 2));
        if (cosT > 0.58 && sinT > -0.15 && sinT < 0.62) {
          color.lerp(new THREE.Color('#0c0b0c'), socket * 0.92);
        }
        // Dark nostril tip stain
        const nostril = Math.exp(-Math.pow((u - 0.92) / 0.06, 2));
        if (sinT > 0.15 && sinT < 0.65 && cosT > 0.35) {
          color.lerp(new THREE.Color('#141112'), nostril * 0.85);
        }
        // Raw shredded crimson stain along the entire lower edge of the upper jaw
        if (sinT < -0.22) {
          color.lerp(COL_FLESH_DARK, Math.min(1, (-sinT - 0.22) * 1.8));
        }
      },
    });
    this.headPivot.add(new THREE.Mesh(skullGeo, skinMat));

    this.jawWound = createSlashWoundMesh(woundMats, 0.42, 1.25, this.disposables);
    this.jawWound.position.set(0.32, 0.2, 1.55);
    this.jawWound.rotation.z = -0.45;
    this.headPivot.add(this.jawWound);

    this.jawSevereStump = createSeveredStumpMesh(woundMats, 0.34, 'z', this.disposables);
    this.jawSevereStump.position.set(-0.24, 0.16, 2.15);
    this.headPivot.add(this.jawSevereStump);

    // Pitch-black sunken hollow blind eye sockets nestled tightly inside the carved skull hollows
    const socketGeo = new THREE.SphereGeometry(0.16, 16, 12);
    socketGeo.scale(0.62, 1.15, 1.25);
    const dripGeo = buildCurvedCone(0.055, 0.36, 0.02, 8, 6);
    this.disposables.push(socketGeo, dripGeo);
    [1, -1].forEach((side) => {
      const s = new THREE.Mesh(socketGeo, socketVoidMat);
      s.position.set(side * 0.38, 0.46, 0.62);
      this.headPivot.add(s);

      // Dark hollow weeping streak beneath eye socket
      const d = new THREE.Mesh(dripGeo, socketVoidMat);
      d.position.set(side * 0.43, 0.36, 0.62);
      d.rotation.x = Math.PI;
      this.headPivot.add(d);
    });

    // Dark nostril cavities at squared nose tip
    const nosGeo = new THREE.SphereGeometry(0.095, 12, 10);
    nosGeo.scale(0.55, 0.72, 1.15);
    [1, -1].forEach((side) => {
      const n = new THREE.Mesh(nosGeo, socketVoidMat);
      n.position.set(side * 0.28, 0.45, 2.86);
      this.headPivot.add(n);
    });

    // Raw shredded dark-crimson upper jaw roof / fleshy palate filling the ENTIRE severed skull underside
    const roofGeo = new THREE.BoxGeometry(0.88, 0.22, 3.22, 8, 2, 14);
    const rPos = roofGeo.attributes.position;
    for (let i = 0; i < rPos.count; i++) {
      const z = rPos.getZ(i);
      const t = (z + 1.61) / 3.22;
      const taper = THREE.MathUtils.clamp(1.06 - t * 0.38, 0.62, 1.12);
      rPos.setX(i, rPos.getX(i) * taper);
    }
    roofGeo.computeVertexNormals();
    const roofMesh = new THREE.Mesh(roofGeo, fleshMat);
    roofMesh.position.set(0, 0.14, 1.38);
    this.headPivot.add(roofMesh);

    // Gaping dark throat cavity sealing the rear severed skull into the neck
    const throat = new THREE.Mesh(new THREE.SphereGeometry(0.56, 16, 14), fleshDarkMat);
    throat.scale.set(1.05, 0.92, 1.42);
    throat.position.set(0, 0.04, -0.08);
    this.headPivot.add(throat);

    // Dense jagged irregular HANGING bone-yellow NEEDLE TEETH rooted inside the fleshy palate
    const needleToothGeo = buildCurvedCone(0.032, 0.42, 0.03, 8, 6);
    this.disposables.push(needleToothGeo);

    [1, -1].forEach((side) => {
      for (let i = 0; i < 18; i++) {
        const t = i / 17;
        const z = 0.05 + t * 2.88;
        const x = side * (0.48 - t * 0.19);
        const lenScale =
          (i > 14 ? 1.38 : 0.62 + ((i * 37) % 11) * 0.07) +
          (i % 4 === 0 ? 0.25 : 0);
        const tooth = new THREE.Mesh(needleToothGeo, boneToothMat);
        tooth.position.set(x, 0.08, z);
        tooth.scale.set(0.75 + (i % 3) * 0.18, lenScale, 0.78);
        tooth.rotation.x = Math.PI + ((i * 13) % 7 - 3) * 0.05;
        tooth.rotation.z = side * (((i * 19) % 5 - 2) * 0.04);
        this.headPivot.add(tooth);
      }
    });

    // Long jagged hanging front tusks right at the tip of the snout
    for (let i = 0; i < 8; i++) {
      const f = (i / 7) * 2 - 1;
      const tooth = new THREE.Mesh(needleToothGeo, boneToothMat);
      tooth.position.set(f * 0.27, 0.1, 2.9 + (1 - f * f) * 0.08);
      tooth.scale.set(0.82, 0.95 + (i % 2 === 0 ? 0.52 : 0.12), 0.85);
      tooth.rotation.x = Math.PI + 0.06;
      this.headPivot.add(tooth);
    }

    // 24 LONG, KNOTTED, DROOPING BURGUNDY-CRIMSON PARASITIC TENDRILS pouring from the entire palate & throat!
    const tendrilSpecs = [
      // Front snout palate cluster
      { x: -0.2, z: 2.74, l1: 0.62, l2: 0.6, l3: 0.52, r: 0.044, rx: 0.08, rz: -0.1 },
      { x: 0.02, z: 2.66, l1: 0.74, l2: 0.72, l3: 0.62, r: 0.05, rx: 0.14, rz: 0.02 },
      { x: 0.2, z: 2.72, l1: 0.64, l2: 0.62, l3: 0.54, r: 0.046, rx: 0.1, rz: 0.12 },
      { x: -0.24, z: 2.42, l1: 0.82, l2: 0.78, l3: 0.66, r: 0.056, rx: 0.12, rz: -0.14 },
      { x: 0.22, z: 2.38, l1: 0.78, l2: 0.74, l3: 0.64, r: 0.054, rx: 0.18, rz: 0.15 },
      // Mid-snout dense hanging curtain
      { x: -0.34, z: 2.08, l1: 0.94, l2: 0.9, l3: 0.78, r: 0.066, rx: -0.05, rz: -0.2 },
      { x: -0.11, z: 2.02, l1: 1.02, l2: 0.96, l3: 0.82, r: 0.068, rx: 0.1, rz: -0.05 },
      { x: 0.12, z: 1.98, l1: 0.98, l2: 0.95, l3: 0.8, r: 0.064, rx: 0.06, rz: 0.07 },
      { x: 0.33, z: 1.94, l1: 0.88, l2: 0.94, l3: 0.82, r: 0.064, rx: 0.04, rz: 0.18 },
      { x: -0.26, z: 1.72, l1: 1.08, l2: 1.02, l3: 0.86, r: 0.07, rx: 0.12, rz: -0.12 },
      { x: 0.0, z: 1.66, l1: 1.16, l2: 1.08, l3: 0.92, r: 0.076, rx: 0.09, rz: 0.0 },
      { x: 0.26, z: 1.6, l1: 1.04, l2: 0.98, l3: 0.84, r: 0.068, rx: -0.04, rz: 0.14 },
      // Deep palate & cheek wall tendrils
      { x: -0.4, z: 1.36, l1: 1.04, l2: 0.98, l3: 0.82, r: 0.074, rx: 0.14, rz: -0.22 },
      { x: -0.15, z: 1.28, l1: 1.14, l2: 1.08, l3: 0.9, r: 0.072, rx: 0.06, rz: -0.08 },
      { x: 0.16, z: 1.24, l1: 1.12, l2: 1.04, l3: 0.88, r: 0.072, rx: 0.1, rz: 0.09 },
      { x: 0.39, z: 1.2, l1: 1.0, l2: 0.94, l3: 0.78, r: 0.07, rx: 0.08, rz: 0.22 },
      // Rear palate & severed throat curtain
      { x: -0.32, z: 0.94, l1: 1.06, l2: 1.0, l3: 0.84, r: 0.072, rx: 0.16, rz: -0.16 },
      { x: 0.0, z: 0.9, l1: 1.18, l2: 1.12, l3: 0.94, r: 0.08, rx: 0.15, rz: 0.0 },
      { x: 0.31, z: 0.88, l1: 1.02, l2: 0.96, l3: 0.8, r: 0.07, rx: 0.14, rz: 0.17 },
      { x: -0.36, z: 0.56, l1: 0.92, l2: 0.88, l3: 0.72, r: 0.062, rx: 0.22, rz: -0.18 },
      { x: -0.12, z: 0.52, l1: 0.98, l2: 0.92, l3: 0.76, r: 0.066, rx: 0.2, rz: -0.06 },
      { x: 0.14, z: 0.5, l1: 0.96, l2: 0.9, l3: 0.74, r: 0.064, rx: 0.18, rz: 0.08 },
      { x: 0.34, z: 0.48, l1: 0.88, l2: 0.86, l3: 0.7, r: 0.062, rx: 0.2, rz: 0.18 },
      { x: 0.0, z: 0.26, l1: 0.84, l2: 0.82, l3: 0.66, r: 0.068, rx: 0.24, rz: 0.0 },
    ];

    tendrilSpecs.forEach((t, idx) => {
      const root = new THREE.Group();
      root.position.set(t.x, 0.06, t.z);
      root.rotation.x = t.rx;
      root.rotation.z = t.rz;
      this.headPivot.add(root);

      const seg1 = buildOrganicLoft({
        sections: [
          { center: new THREE.Vector3(0, 0.06, 0), rx: t.r * 1.45, ryTop: t.r * 1.45, ryBot: t.r * 1.45 },
          { center: new THREE.Vector3(0.03, -t.l1 * 0.5, 0.02), rx: t.r * 1.05, ryTop: t.r * 1.05, ryBot: t.r * 1.05 },
          { center: new THREE.Vector3(-0.02, -t.l1, 0), rx: t.r * 0.82, ryTop: t.r * 0.82, ryBot: t.r * 0.82 },
        ],
        radialSegments: 8,
        curveSubdivisions: 8,
        defaultDorsal: COL_FLESH_DARK,
        defaultLateral: COL_FLESH_MID,
        defaultVentral: COL_FLESH_TIP,
        vertexMod: (u, theta, p, nrm) => {
          // Knotted bulbous fleshy ridges along tendrils
          p.addScaledVector(nrm, Math.sin(u * Math.PI * 5 + theta) * t.r * 0.28);
        },
      });
      root.add(new THREE.Mesh(seg1, tendrilMat));

      const mid = new THREE.Group();
      mid.position.set(-0.02, -t.l1, 0);
      root.add(mid);

      const seg2 = buildOrganicLoft({
        sections: [
          { center: new THREE.Vector3(0, 0.03, 0), rx: t.r * 0.85, ryTop: t.r * 0.85, ryBot: t.r * 0.85 },
          { center: new THREE.Vector3(-0.04, -t.l2 * 0.5, 0.05), rx: t.r * 0.62, ryTop: t.r * 0.62, ryBot: t.r * 0.62 },
          { center: new THREE.Vector3(0.03, -t.l2, -0.02), rx: t.r * 0.42, ryTop: t.r * 0.42, ryBot: t.r * 0.42 },
        ],
        radialSegments: 8,
        curveSubdivisions: 8,
        defaultDorsal: COL_FLESH_MID,
        defaultLateral: COL_FLESH_TIP,
        defaultVentral: COL_FLESH_DARK,
      });
      mid.add(new THREE.Mesh(seg2, tendrilMat));

      const tip = new THREE.Group();
      tip.position.set(0.03, -t.l2, -0.02);
      mid.add(tip);

      const seg3 = buildOrganicLoft({
        sections: [
          { center: new THREE.Vector3(0, 0.02, 0), rx: t.r * 0.46, ryTop: t.r * 0.46, ryBot: t.r * 0.46 },
          { center: new THREE.Vector3(0.04, -t.l3 * 0.5, 0.04), rx: t.r * 0.28, ryTop: t.r * 0.28, ryBot: t.r * 0.28 },
          { center: new THREE.Vector3(0, -t.l3, -0.02), rx: t.r * 0.08, ryTop: t.r * 0.08, ryBot: t.r * 0.08 },
        ],
        radialSegments: 7,
        curveSubdivisions: 8,
        defaultDorsal: COL_FLESH_TIP,
        defaultLateral: COL_FLESH_MID,
        defaultVentral: COL_FLESH_DARK,
      });
      tip.add(new THREE.Mesh(seg3, tendrilMat));

      this.tendrils.push({
        root,
        mid,
        tip,
        phase: idx * 0.88,
        speed: 2.3 + (idx % 4) * 0.48,
        baseRx: t.rx,
        baseRz: t.rz,
      });
    });
  }

  private buildLongHorizontalTail(
    skinMat: THREE.Material,
    spineMat: THREE.Material,
    woundMats: ReturnType<typeof createWoundMaterials>,
  ) {
    // Very long heavy straight-ish segmented tail extending horizontally behind the hump (00:04, 00:26!)
    const rootTail = new THREE.Group();
    rootTail.position.set(0, 0.42, -1.95);
    this.torsoGroup.add(rootTail);
    this.tailPivots.push(rootTail);

    const segments = [
      { len: 2.4, rx0: 0.68, ry0: 0.72, rx1: 0.52, ry1: 0.54, dy: 0.02, spines: 5 },
      { len: 2.3, rx0: 0.52, ry0: 0.54, rx1: 0.4, ry1: 0.42, dy: 0.0, spines: 5 },
      { len: 2.2, rx0: 0.4, ry0: 0.42, rx1: 0.28, ry1: 0.3, dy: -0.02, spines: 4 },
      { len: 2.0, rx0: 0.28, ry0: 0.3, rx1: 0.14, ry1: 0.16, dy: -0.04, spines: 3 },
    ];

    const tailSpineGeo = buildCurvedCone(0.03, 0.54, 0.18, 6, 6);
    this.disposables.push(tailSpineGeo);

    let parent = rootTail;
    segments.forEach((seg, idx) => {
      const geo = buildOrganicLoft({
        sections: [
          { center: new THREE.Vector3(0, 0, 0.16), rx: seg.rx0, ryTop: seg.ry0 * 1.05, ryBot: seg.ry0 * 0.9 },
          { center: new THREE.Vector3(0, seg.dy * 0.5, -seg.len * 0.5), rx: (seg.rx0 + seg.rx1) * 0.5, ryTop: (seg.ry0 + seg.ry1) * 0.52, ryBot: (seg.ry0 + seg.ry1) * 0.46 },
          { center: new THREE.Vector3(0, seg.dy, -seg.len), rx: seg.rx1, ryTop: seg.ry1 * 1.02, ryBot: seg.ry1 * 0.88 },
        ],
        radialSegments: 16,
        curveSubdivisions: 12,
        defaultDorsal: COL_DORSAL,
        defaultLateral: COL_LATERAL,
        defaultVentral: COL_VENTRAL,
        bellyHeight: -0.25,
        closeEnd: idx === segments.length - 1,
      });
      parent.add(new THREE.Mesh(geo, skinMat));

      for (let s = 0; s < seg.spines; s++) {
        const f = (s + 0.4) / seg.spines;
        const sp = new THREE.Mesh(tailSpineGeo, spineMat);
        sp.position.set(
          (s % 2 === 0 ? 1 : -1) * 0.04,
          THREE.MathUtils.lerp(seg.ry0, seg.ry1, f) * 0.95,
          -f * seg.len,
        );
        sp.scale.setScalar(1 - idx * 0.18);
        sp.rotation.x = -0.35;
        parent.add(sp);
      }

      if (idx === 1) {
        this.tailWound = createSlashWoundMesh(woundMats, 0.52, 1.15, this.disposables);
        this.tailWound.position.set(0.32, 0.12, -seg.len * 0.55);
        parent.add(this.tailWound);

        this.tailStump = createSeveredStumpMesh(woundMats, 0.36, 'z', this.disposables);
        this.tailStump.position.set(0, seg.dy, -seg.len * 0.92);
        parent.add(this.tailStump);
      }

      if (idx < segments.length - 1) {
        const nextPivot = new THREE.Group();
        nextPivot.position.set(0, seg.dy, -seg.len * 0.95);
        parent.add(nextPivot);
        this.tailPivots.push(nextPivot);
        parent = nextPivot;
      }
    });
  }

  private buildSpindlyForelimbs(
    skinMat: THREE.Material,
    boneToothMat: THREE.Material,
    fleshDarkMat: THREE.Material,
    woundMats: ReturnType<typeof createWoundMaterials>,
  ) {
    // Eerily thin drooping Parasitic Rex arms with LONG curved scythe-like claws (00:08, 00:09, 00:19!)
    const scytheGeo = buildCurvedCone(0.046, 0.72, 0.24, 9, 8);
    this.disposables.push(scytheGeo);

    [1, -1].forEach((side) => {
      const pivot = side > 0 ? this.leftArmPivot : this.rightArmPivot;
      const distal = side > 0 ? this.leftArmDistal : this.rightArmDistal;
      pivot.position.set(side * 0.68, -0.35, 1.48);
      this.chestBreathGroup.add(pivot);

      const upperGeo = buildOrganicLoft({
        sections: [
          { center: new THREE.Vector3(0, 0, 0), rx: 0.14, ryTop: 0.15, ryBot: 0.14 },
          { center: new THREE.Vector3(side * 0.05, -0.58, -0.14), rx: 0.11, ryTop: 0.11, ryBot: 0.11 },
        ],
        radialSegments: 10,
        curveSubdivisions: 8,
        defaultDorsal: COL_LATERAL,
        defaultLateral: COL_LATERAL,
        defaultVentral: COL_FLESH_DARK,
      });
      pivot.add(new THREE.Mesh(upperGeo, skinMat));

      const armWound = createSlashWoundMesh(woundMats, 0.22, 0.5, this.disposables);
      armWound.position.set(side * 0.06, -0.32, -0.05);
      pivot.add(armWound);

      const armStump = createSeveredStumpMesh(woundMats, 0.13, 'y', this.disposables);
      armStump.position.set(side * 0.05, -0.56, -0.14);
      pivot.add(armStump);

      if (side > 0) {
        this.leftArmWound = armWound;
        this.leftArmStump = armStump;
      } else {
        this.rightArmWound = armWound;
        this.rightArmStump = armStump;
      }

      distal.position.set(side * 0.05, -0.58, -0.14);
      pivot.add(distal);

      const lowerGeo = buildOrganicLoft({
        sections: [
          { center: new THREE.Vector3(0, 0, 0), rx: 0.11, ryTop: 0.11, ryBot: 0.11 },
          { center: new THREE.Vector3(-side * 0.01, -0.58, 0.42), rx: 0.095, ryTop: 0.09, ryBot: 0.09 },
          { center: new THREE.Vector3(-side * 0.03, -0.78, 0.7), rx: 0.09, ryTop: 0.08, ryBot: 0.08 },
        ],
        radialSegments: 12,
        curveSubdivisions: 10,
        defaultDorsal: COL_LATERAL,
        defaultLateral: COL_LATERAL,
        defaultVentral: COL_FLESH_DARK,
      });
      distal.add(new THREE.Mesh(lowerGeo, skinMat));

      const cuff = new THREE.Mesh(new THREE.SphereGeometry(0.135, 10, 8), fleshDarkMat);
      cuff.position.set(-side * 0.03, -0.77, 0.69);
      distal.add(cuff);

      [-0.06, 0.0, 0.06].forEach((fx, i) => {
        const claw = new THREE.Mesh(scytheGeo, boneToothMat);
        claw.position.set(fx - side * 0.03, -0.76, 0.71);
        claw.scale.set(0.85, i === 1 ? 1.15 : 0.92, 0.85);
        claw.rotation.x = Math.PI * 0.78;
        claw.rotation.z = -fx * 4;
        distal.add(claw);
      });
    });
  }

  private buildHindLeg(
    rig: { hip: THREE.Group; knee: THREE.Group; ankle: THREE.Group; foot: THREE.Group },
    side: 1 | -1,
    skinMat: THREE.Material,
    clawMat: THREE.Material,
    fleshDarkMat: THREE.Material,
    woundMats: ReturnType<typeof createWoundMaterials>,
  ) {
    rig.hip.position.set(side * 0.88, 0.08, -0.78);
    this.torsoGroup.add(rig.hip);

    // Compact muscular stony-gray thighs
    const thighGeo = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(side * 0.08, 0.36, 0.02), rx: 0.64, ryTop: 0.68, ryBot: 0.62 },
        { center: new THREE.Vector3(side * 0.22, -0.35, 0.22), rx: 0.54, ryTop: 0.56, ryBot: 0.52 },
        { center: new THREE.Vector3(side * 0.2, -1.08, 0.52), rx: 0.38, ryTop: 0.38, ryBot: 0.38 },
      ],
      radialSegments: 22,
      curveSubdivisions: 18,
      defaultDorsal: COL_DORSAL,
      defaultLateral: COL_LATERAL,
      defaultVentral: COL_CREASE,
    });
    rig.hip.add(new THREE.Mesh(thighGeo, skinMat));

    const legWound = createSlashWoundMesh(woundMats, 0.48, 1.05, this.disposables);
    legWound.position.set(side * 0.44, -0.35, 0.2);
    legWound.rotation.z = side * 0.36;
    rig.hip.add(legWound);

    const legStump = createSeveredStumpMesh(woundMats, 0.34, 'y', this.disposables);
    legStump.position.set(side * 0.2, -1.04, 0.48);
    rig.hip.add(legStump);

    if (side > 0) {
      this.leftLegWound = legWound;
      this.leftLegStump = legStump;
    } else {
      this.rightLegWound = legWound;
      this.rightLegStump = legStump;
    }

    rig.knee.position.set(side * 0.2, -1.05, 0.5);
    rig.hip.add(rig.knee);

    const shinGeo = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0.06, 0), rx: 0.34, ryTop: 0.36, ryBot: 0.32 },
        { center: new THREE.Vector3(0, -0.48, -0.24), rx: 0.3, ryTop: 0.32, ryBot: 0.28 },
        { center: new THREE.Vector3(0, -1.02, -0.62), rx: 0.22, ryTop: 0.22, ryBot: 0.22 },
      ],
      radialSegments: 18,
      curveSubdivisions: 14,
      defaultDorsal: COL_DORSAL,
      defaultLateral: COL_LATERAL,
      defaultVentral: COL_CREASE,
    });
    rig.knee.add(new THREE.Mesh(shinGeo, skinMat));

    rig.ankle.position.set(0, -1.0, -0.6);
    rig.knee.add(rig.ankle);

    const metaGeo = buildOrganicLoft({
      sections: [
        { center: new THREE.Vector3(0, 0.05, 0), rx: 0.22, ryTop: 0.22, ryBot: 0.2 },
        { center: new THREE.Vector3(0, -0.35, 0.16), rx: 0.2, ryTop: 0.2, ryBot: 0.18 },
        { center: new THREE.Vector3(0, -0.7, 0.34), rx: 0.26, ryTop: 0.18, ryBot: 0.16 },
      ],
      radialSegments: 16,
      curveSubdivisions: 12,
      defaultDorsal: COL_LATERAL,
      defaultLateral: COL_LATERAL,
      defaultVentral: COL_CREASE,
    });
    rig.ankle.add(new THREE.Mesh(metaGeo, skinMat));

    // Foot flush at y = 0 (2.75 - 1.05 - 1.0 - 0.70 = 0.0!)
    rig.foot.position.set(0, -0.7, 0.34);
    rig.ankle.add(rig.foot);

    const pad = new THREE.Mesh(new THREE.SphereGeometry(0.32, 14, 12), skinMat);
    pad.scale.set(1.22, 0.48, 1.32);
    pad.position.set(0, 0.1, -0.02);
    this.fillSolidVertexColor(pad.geometry, COL_LATERAL);
    rig.foot.add(pad);

    // 3 heavy splayed toes with blood-stained ivory talons (00:08 & 00:15!)
    const toeAngles = [-0.46, 0, 0.46];
    const toeLengths = [0.74, 0.94, 0.74];
    const talonGeo = buildCurvedCone(0.11, 0.56, 0.16, 12, 8);
    this.disposables.push(talonGeo);

    toeAngles.forEach((angle, i) => {
      const toeGroup = new THREE.Group();
      toeGroup.rotation.y = angle;
      rig.foot.add(toeGroup);

      const len = toeLengths[i];
      const toeGeo = buildOrganicLoft({
        sections: [
          { center: new THREE.Vector3(0, 0.14, 0.04), rx: 0.17, ryTop: 0.16, ryBot: 0.12 },
          { center: new THREE.Vector3(0, 0.13, len * 0.55), rx: 0.155, ryTop: 0.15, ryBot: 0.11 },
          { center: new THREE.Vector3(0, 0.11, len), rx: 0.12, ryTop: 0.11, ryBot: 0.09 },
        ],
        radialSegments: 14,
        curveSubdivisions: 10,
        defaultDorsal: COL_LATERAL,
        defaultLateral: COL_LATERAL,
        defaultVentral: COL_CREASE,
      });
      toeGroup.add(new THREE.Mesh(toeGeo, skinMat));

      const bloodBase = new THREE.Mesh(new THREE.SphereGeometry(0.115, 10, 8), fleshDarkMat);
      bloodBase.position.set(0, 0.12, len - 0.04);
      toeGroup.add(bloodBase);

      const talon = new THREE.Mesh(talonGeo, clawMat);
      talon.position.set(0, 0.14, len - 0.04);
      talon.rotation.x = Math.PI * 0.54;
      toeGroup.add(talon);
    });
  }

  private fillSolidVertexColor(geo: THREE.BufferGeometry, col: THREE.Color) {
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
    this.leftArmDistal.visible = true;
    this.rightArmDistal.visible = true;

    this.leftLegWound.visible = false;
    this.rightLegWound.visible = false;
    this.leftLegStump.visible = false;
    this.rightLegStump.visible = false;
    this.legL.knee.visible = true;
    this.legR.knee.visible = true;

    this.backWound.visible = false;
    this.backSevereWound.visible = false;

    this.tailWound.visible = false;
    this.tailStump.visible = false;
    if (this.tailPivots[2]) this.tailPivots[2].visible = true;

    this.jawWound.visible = false;
    this.jawSevereStump.visible = false;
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
          this.leftArmDistal.visible = false;
          this.leftArmStump.visible = true;
          severed = stage < 2;
        }
        this.leftArmStump.getWorldPosition(anchorPos);
      } else {
        this.wounds.rightArmStage = next;
        this.rightArmWound.visible = true;
        if (next >= 2) {
          this.rightArmDistal.visible = false;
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
        this.jawSevereStump.visible = true;
        severed = prev < 2;
      }
      this.jawSevereStump.getWorldPosition(anchorPos);
    }

    return { severed };
  }

  public reset(x: number, z: number, heading = 0) {
    const y = groundHeightAt(x, z);
    this.root.position.set(x, y, z);
    this.root.rotation.z = 0;
    this.heading = heading;
    this.root.rotation.y = heading;
    this.aiState = 'patrol';
    this.awareness = 0;
    this.inSight = false;
    this.hp = this.maxHp;
    this.knockoutTimer = 0;
    this.memoryTimer = 0;
    this.roarTimer = 0;
    this.roarCooldown = 0;
    this.lastRoarBanner = 0;
    this.attackTimer = 0;
    this.playerBiteCooldown = 0;
    this.spinoFightCooldown = 0;
    this.biteTimer = 0;
    this.dodgeTimer = 0;
    this.fightingSpino = false;
    this.duelRoarTimer = 0;
    this.recoilTimer = 0;
    this.fightStrikeTimer = 0;
    this.stunTimer = 0;
    this.knockVelX = 0;
    this.knockVelZ = 0;
    this.clearWounds();
    this.pickNewPatrolPoint();
  }

  private pickNewPatrolPoint() {
    const angle = Math.random() * Math.PI * 2;
    const radius = 38 + Math.random() * (GAME_CONFIG.WORLD_RADIUS - 65);
    this.patrolTarget.set(Math.cos(angle) * radius, 0, Math.sin(angle) * radius);
  }

  public triggerDinoFightStrike(targetX: number, targetZ: number, recoilStun = false): {
    woundPos: THREE.Vector3;
    severed: boolean;
  } {
    const angle = Math.atan2(targetX - this.root.position.x, targetZ - this.root.position.z);
    this.heading = angle;
    this.fightStrikeTimer = 0.55;
    this.biteTimer = 0.48;
    let severed = false;
    if (recoilStun) {
      this.stunTimer = 1.1;
      const dx = this.root.position.x - targetX;
      const dz = this.root.position.z - targetZ;
      const d = Math.hypot(dx, dz) || 1;
      this.knockVelX += (dx / d) * 6.5;
      this.knockVelZ += (dz / d) * 6.5;
      this.tmpVec.set(targetX, this.root.position.y, targetZ);
      const hit = chooseHitZoneAndSide(this.root.position, this.heading, this.tmpVec, false);
      const res = this.applyCombatWound(hit.zone, hit.side, false, this.tmpWoundPos);
      severed = res.severed;
    } else if (Math.random() < 0.35) {
      this.dodgeTimer = 0.42;
      this.dodgeDir = Math.random() < 0.5 ? 1 : -1;
    }
    return { woundPos: this.tmpWoundPos, severed };
  }

  public applyHitFromSpino(
    dmg: number,
    shoveX: number,
    shoveZ: number,
    didDodge: boolean,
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

    if (didDodge || Math.random() < 0.36) {
      this.dodgeTimer = 0.52;
      this.dodgeDir = Math.random() < 0.5 ? 1 : -1;
    } else {
      this.recoilTimer = 0.52;
    }
    if (this.hp <= 0) {
      this.knockoutTimer = 26;
      this.fightingSpino = false;
      this.aiState = 'patrol';
      this.awareness = 0;
    }
    return { woundPos: this.tmpWoundPos, severed };
  }

  public notifyNoise(origin: THREE.Vector3, strength: number) {
    if (this.fightingSpino || this.knockoutTimer > 0) return;
    const dist = this.root.position.distanceTo(origin);
    const maxHear = GAME_CONFIG.TREX_MAX_HEARING_RADIUS * Math.max(0.25, strength);
    if (dist <= maxHear && this.aiState !== 'chase' && this.aiState !== 'attack') {
      this.investigateTarget.copy(origin);
      this.awareness = Math.min(1, this.awareness + strength * 0.65);
      if (this.aiState === 'patrol' || this.aiState === 'search') {
        this.aiState = strength > 0.55 ? 'investigate' : 'suspicious';
        this.stateTimer = 3.2;
      } else {
        this.aiState = 'investigate';
      }
    }
  }

  public update(ctx: TrexUpdateContext) {
    const { dt, elapsed, playerPos, obstacles } = ctx;
    if (this.roarCooldown > 0) this.roarCooldown -= dt;
    if (this.lastRoarBanner > 0) this.lastRoarBanner -= dt;
    if (this.fightStrikeTimer > 0) this.fightStrikeTimer -= dt;
    if (this.stunTimer > 0) this.stunTimer -= dt;
    if (this.playerBiteCooldown > 0) this.playerBiteCooldown -= dt;
    if (this.spinoFightCooldown > 0) this.spinoFightCooldown -= dt;
    if (this.biteTimer > 0) this.biteTimer -= dt;
    if (this.dodgeTimer > 0) this.dodgeTimer -= dt;
    if (this.duelRoarTimer > 0) this.duelRoarTimer -= dt;
    if (this.recoilTimer > 0) this.recoilTimer -= dt;

    // Knockback shove velocity decay
    if (Math.abs(this.knockVelX) > 0.05 || Math.abs(this.knockVelZ) > 0.05) {
      this.root.position.x += this.knockVelX * dt;
      this.root.position.z += this.knockVelZ * dt;
      this.knockVelX *= Math.exp(-5.5 * dt);
      this.knockVelZ *= Math.exp(-5.5 * dt);
    }

    if (this.knockoutTimer > 0) {
      this.knockoutTimer -= dt;
      this.root.rotation.z = THREE.MathUtils.damp(this.root.rotation.z, Math.PI * 0.44, 5, dt);
      if (this.knockoutTimer <= 0) {
        const a = Math.random() * Math.PI * 2;
        const r = 65 + Math.random() * 90;
        this.reset(Math.cos(a) * r, Math.sin(a) * r, a);
      }
      return;
    }
    this.root.rotation.z = THREE.MathUtils.damp(this.root.rotation.z, 0, 7, dt);

    // Dramatic title screen showcase matching the Parasitic Rex menacing stance & roar pose!
    if (ctx.isShowcase) {
      const breath = Math.sin(elapsed * 2.0);
      this.chestBreathGroup.scale.set(1 + breath * 0.025, 1 + breath * 0.02, 1);
      this.bodyPivot.position.y = 2.75 + breath * 0.04;
      this.torsoGroup.rotation.x = 0.06;
      this.neckPivot.rotation.x = -0.14 + Math.sin(elapsed * 0.9) * 0.07;
      this.neckPivot.rotation.y = Math.sin(elapsed * 0.65) * 0.14;
      this.headPivot.rotation.y = Math.sin(elapsed * 0.85 + 0.5) * 0.14;
      this.headPivot.rotation.x = -0.06 + Math.sin(elapsed * 1.1) * 0.08;
      const twitch = Math.sin(elapsed * 17.3) > 0.96 ? 0.14 : 0;
      this.headPivot.rotation.z = Math.sin(elapsed * 0.7) * 0.05 + twitch;
      // Drooping writhing tendrils hanging cleanly down under the jawless snout
      this.animateTendrils(elapsed, 0.85, 0.0);
      this.tailPivots.forEach((p, idx) => {
        p.rotation.y = Math.sin(elapsed * 1.35 - idx * 0.55) * (0.1 + idx * 0.05);
        p.rotation.x = 0.02 + Math.cos(elapsed * 0.9 - idx * 0.4) * 0.025;
      });
      this.legL.hip.rotation.x = -0.14;
      this.legL.knee.rotation.x = 0.22;
      this.legL.ankle.rotation.x = -0.08;
      this.legR.hip.rotation.x = 0.12;
      this.legR.knee.rotation.x = -0.04;
      this.legR.ankle.rotation.x = -0.08;
      return;
    }

    // Niloticus-inspired multi-stage Jumpscare Pose & Tendril Devour choreography!
    if (ctx.jumpscareProgress !== undefined) {
      this.applyJumpscarePose(elapsed, ctx.jumpscareProgress);
      return;
    }

    const toPlayerX = playerPos.x - this.root.position.x;
    const toPlayerZ = playerPos.z - this.root.position.z;
    const distToPlayer = Math.hypot(toPlayerX, toPlayerZ);
    const verticalDelta = Math.abs(playerPos.y - this.root.position.y);
    const canPhysicallyReach = verticalDelta < 2.6;
    const angleToPlayer = Math.atan2(toPlayerX, toPlayerZ);
    let relAngle = angleToPlayer - this.heading;
    while (relAngle > Math.PI) relAngle -= Math.PI * 2;
    while (relAngle < -Math.PI) relAngle += Math.PI * 2;

    // Check Spinosaurus encounter FIRST — immediately drop ALL player aggro & duel!
    const hasLiveSpino = Boolean(ctx.spinoPos && !ctx.spinoKnockedOut && (ctx.spinoHp ?? 0) > 0);
    const distToSpino = hasLiveSpino && ctx.spinoPos
      ? Math.hypot(
          ctx.spinoPos.x - this.root.position.x,
          ctx.spinoPos.z - this.root.position.z,
        )
      : Infinity;
    const encounterRange = this.fightingSpino ? 52 : 42;
    const wasFightingSpino = this.fightingSpino;
    this.fightingSpino = hasLiveSpino && distToSpino < encounterRange;

    if (this.fightingSpino && ctx.spinoPos) {
      // Immediately release ALL player aggro the instant T-Rex spots Spinosaurus!
      this.awareness = 0;
      this.memoryTimer = 0;
      this.attackTimer = 0;
      if (this.aiState !== 'patrol') {
        this.aiState = 'patrol';
      }
      if (!wasFightingSpino) {
        this.duelRoarTimer = 1.25;
        this.roarTimer = 1.25;
        this.roarCooldown = 5.5;
        this.duelCircleDir = Math.random() < 0.5 ? 1 : -1;
        this.playerBiteCooldown = 2.0;
        ctx.onRoar(distToPlayer);
      }
    }

    const inSafeFirstFloor = ctx.playerHouseFloor === '1f';
    const ignorePlayer = inSafeFirstFloor || this.fightingSpino;

    // Entering the 1st floor of any house immediately drops ALL aggro!
    if (ignorePlayer) {
      this.awareness = 0;
      this.memoryTimer = 0;
      this.roarTimer = this.fightingSpino ? this.roarTimer : 0;
      this.attackTimer = 0;
      if (this.aiState !== 'patrol') {
        this.aiState = 'patrol';
        this.pickNewPatrolPoint();
      }
    }

    // COMPLETELY BLIND: Detects SOUND, STANDING UPRIGHT posture (< 34m), or direct bump (< 8.5m on same level)
    // Note: On 2F, aggro is NOT cleared so the monster keeps hunting/roaring below you!
    const physicalBump =
      !ignorePlayer && canPhysicallyReach && distToPlayer <= GAME_CONFIG.TREX_CLOSE_SENSE_RADIUS;
    const standingDetected = !ignorePlayer && !ctx.playerCrouching && distToPlayer <= 34;
    this.inSight = false;

    const hearRadius = ctx.playerNoise * GAME_CONFIG.TREX_MAX_HEARING_RADIUS;
    const heardPlayer =
      !ignorePlayer &&
      ((ctx.playerNoise > 0.11 && distToPlayer <= hearRadius) || standingDetected || physicalBump);
    if (heardPlayer && ctx.playerNoiseOrigin && !standingDetected) {
      this.investigateTarget.copy(ctx.playerNoiseOrigin);
    } else if (heardPlayer) {
      this.investigateTarget.copy(playerPos);
    }

    // Escaping far away AND crouching quietly breaks aggro rapidly!
    const safeCrouchEscape =
      !ignorePlayer &&
      ctx.playerCrouching &&
      distToPlayer >= GAME_CONFIG.TREX_AGGRO_BREAK_DISTANCE &&
      ctx.playerNoise < 0.2;

    if (ignorePlayer) {
      this.awareness = 0;
      this.memoryTimer = 0;
    } else if (physicalBump) {
      this.awareness = 1;
      this.lastKnownPlayerPos.copy(playerPos);
      this.memoryTimer = 5.5;
    } else if (heardPlayer) {
      const effectiveRadius = Math.max(12, standingDetected ? Math.max(34, hearRadius) : hearRadius);
      const effectiveStrength = Math.max(ctx.playerNoise, standingDetected ? 0.56 : 0);
      const loudFactor = effectiveStrength * (1.45 - Math.min(1, distToPlayer / effectiveRadius));
      this.awareness = Math.min(1, this.awareness + dt * Math.max(0.32, loudFactor * 1.32));
      this.lastKnownPlayerPos.copy(this.investigateTarget);
      this.memoryTimer = Math.max(this.memoryTimer, 5.2);
    } else if (safeCrouchEscape) {
      this.awareness = Math.max(0, this.awareness - dt * 0.62);
      this.memoryTimer = Math.max(0, this.memoryTimer - dt * 2.8);
    } else {
      this.awareness = Math.max(0, this.awareness - dt * 0.18);
      if (this.memoryTimer > 0) this.memoryTimer -= dt;
    }

    let moveSpeed = 0;
    const targetPos = this.tmpVec;

    if (this.aiState === 'attack' && !this.fightingSpino) {
      this.attackTimer -= dt;
      this.heading = this.dampAngle(this.heading, angleToPlayer, 12, dt);
      this.roarAnimAmount = THREE.MathUtils.damp(this.roarAnimAmount, 1, 12, dt);
      if (this.attackTimer <= 0) {
        ctx.onCatchPlayer();
      }
      this.applyAnimation(dt, elapsed, 0, distToPlayer, angleToPlayer, ctx.onFootstep);
      return;
    }

    // 40-dmg Bite Attack on cooldown (fast rectangular body hitbox, disabled while dueling Spinosaurus!)
    getRotatedHalfExtents(this.hitbox, this.heading, this._ext);
    if (
      !ignorePlayer &&
      canPhysicallyReach &&
      this.playerBiteCooldown <= 0 &&
      (this.aiState === 'chase' || this.aiState === 'roar' || physicalBump) &&
      rectsOverlapXZ(
        this.root.position.x,
        this.root.position.z,
        this._ext.hx + 1.15,
        this._ext.hz + 1.15,
        playerPos.x,
        playerPos.z,
        PLAYER_HITBOX.halfW,
        PLAYER_HITBOX.halfD,
      )
    ) {
      this.playerBiteCooldown = 1.42;
      this.biteTimer = 0.52;
      ctx.onDamagePlayer(GAME_CONFIG.TREX_DAMAGE);
    }

    const fightingSpino = this.fightingSpino;
    let lookRelAngle = relAngle;

    if (fightingSpino && ctx.spinoPos) {
      const toSpinoX = ctx.spinoPos.x - this.root.position.x;
      const toSpinoZ = ctx.spinoPos.z - this.root.position.z;
      const angleToSpino = Math.atan2(toSpinoX, toSpinoZ);
      lookRelAngle = angleToSpino - this.heading;
      while (lookRelAngle > Math.PI) lookRelAngle -= Math.PI * 2;
      while (lookRelAngle < -Math.PI) lookRelAngle += Math.PI * 2;

      const spinoSafeD = Math.max(0.1, distToSpino);
      const dirX = toSpinoX / spinoSafeD;
      const dirZ = toSpinoZ / spinoSafeD;

      if (this.duelRoarTimer > 0) {
        // Dramatic opening standoff roar bracing wide toward Spinosaurus
        targetPos.copy(ctx.spinoPos);
        moveSpeed = distToSpino > 11 ? 3.2 : 0.4;
      } else if (distToSpino > 12.5) {
        // Thunderous charge straight into the clash!
        targetPos.copy(ctx.spinoPos);
        moveSpeed = GAME_CONFIG.TREX_CHASE_SPEED * 1.08;
        if (this.roarCooldown <= 0) {
          this.roarTimer = 1.15;
          this.roarCooldown = 7.2;
          ctx.onRoar(distToPlayer);
        }
      } else if (distToSpino > 7.6) {
        // Apex predator circling/strafing footwork while closing for strike!
        const tangentX = -dirZ * this.duelCircleDir;
        const tangentZ = dirX * this.duelCircleDir;
        targetPos.set(
          ctx.spinoPos.x + tangentX * 5.2,
          0,
          ctx.spinoPos.z + tangentZ * 5.2,
        );
        moveSpeed = this.spinoFightCooldown <= 0.25 ? GAME_CONFIG.TREX_CHASE_SPEED * 0.95 : 5.4;
      } else {
        // Inside close combat pocket: hold aggressive stance and trade blows!
        targetPos.copy(ctx.spinoPos);
        moveSpeed = 1.6;
        // Soft separation so massive models don't collapse inside each other
        if (distToSpino < 5.4) {
          const push = (5.4 - distToSpino) * 3.8 * dt;
          this.root.position.x -= dirX * push;
          this.root.position.z -= dirZ * push;
        }
      }

      if (distToSpino < 9.2 && this.spinoFightCooldown <= 0 && this.duelRoarTimer <= 0.15) {
        this.duelMoveType = ((this.duelMoveType + 1) % 3) as 0 | 1 | 2;
        if (Math.random() < 0.35) this.duelCircleDir = (this.duelCircleDir * -1) as 1 | -1;
        this.duelSide = Math.random() < 0.5 ? 1 : -1;
        this.duelMoveDuration = this.duelMoveType === 2 ? 0.88 : this.duelMoveType === 1 ? 0.76 : 0.64;
        this.fightStrikeTimer = this.duelMoveDuration;
        this.biteTimer = this.duelMoveDuration * 0.88;
        this.spinoFightCooldown = this.duelMoveType === 2 ? 1.55 : 1.18;

        // Forward combat lunge impulse toward rival!
        const lungePower = this.duelMoveType === 2 ? 9.5 : 11.5;
        this.knockVelX += dirX * lungePower * 0.42;
        this.knockVelZ += dirZ * lungePower * 0.42;

        const dmg =
          this.duelMoveType === 2
            ? 44 + Math.random() * 14
            : this.duelMoveType === 1
              ? 38 + Math.random() * 12
              : 32 + Math.random() * 12;
        const shove = this.duelMoveType === 1 ? 13.5 : this.duelMoveType === 2 ? 11.5 : 9.0;
        ctx.onHitSpino?.(dmg, dirX * shove, dirZ * shove, this.root.position, this.duelMoveType !== 0);

        if (this.duelMoveType === 2) {
          ctx.onRoar(distToPlayer);
        }
        if (Math.random() < 0.32) {
          this.dodgeTimer = 0.46;
          this.dodgeDir = (this.duelCircleDir * -1) as 1 | -1;
        }
      }
    } else switch (this.aiState) {
      case 'patrol': {
        moveSpeed = GAME_CONFIG.TREX_PATROL_SPEED;
        targetPos.copy(this.patrolTarget);
        if (Math.hypot(targetPos.x - this.root.position.x, targetPos.z - this.root.position.z) < 9) {
          this.pickNewPatrolPoint();
        }
        if (this.awareness >= 0.72 || physicalBump) {
          this.triggerRoarAndChase(distToPlayer, ctx.onRoar);
        } else if (heardPlayer) {
          this.aiState = ctx.playerNoise > 0.45 ? 'investigate' : 'suspicious';
          this.stateTimer = 2.6;
        }
        break;
      }
      case 'suspicious': {
        moveSpeed = 1.8;
        targetPos.copy(this.investigateTarget);
        this.stateTimer -= dt;
        if (this.awareness >= 0.72 || physicalBump) {
          this.triggerRoarAndChase(distToPlayer, ctx.onRoar);
        } else if (heardPlayer && ctx.playerNoise > 0.36) {
          this.aiState = 'investigate';
        } else if (this.stateTimer <= 0 || safeCrouchEscape) {
          this.aiState = 'patrol';
        }
        break;
      }
      case 'investigate': {
        moveSpeed = GAME_CONFIG.TREX_INVESTIGATE_SPEED;
        targetPos.copy(this.investigateTarget);
        const distToNoise = Math.hypot(
          targetPos.x - this.root.position.x,
          targetPos.z - this.root.position.z,
        );
        if (this.awareness >= 0.72 || physicalBump) {
          this.triggerRoarAndChase(distToPlayer, ctx.onRoar);
        } else if (safeCrouchEscape && this.awareness < 0.25) {
          this.aiState = 'patrol';
          this.pickNewPatrolPoint();
        } else if (distToNoise < 6.5) {
          this.aiState = 'search';
          this.stateTimer = 5.5;
        }
        break;
      }
      case 'roar': {
        moveSpeed = 0.8; // wide-braced roaring recoil pose matching 00:16-00:19!
        targetPos.copy(this.lastKnownPlayerPos);
        this.roarTimer -= dt;
        if (this.roarTimer <= 0) {
          this.aiState = 'chase';
        }
        break;
      }
      case 'chase': {
        moveSpeed = GAME_CONFIG.TREX_CHASE_SPEED;
        targetPos.copy(this.lastKnownPlayerPos);
        if (heardPlayer && this.roarCooldown <= 0 && distToPlayer > 14 && distToPlayer < 36) {
          ctx.onRoar(distToPlayer);
          this.lastRoarBanner = 2.4;
          this.roarCooldown = 14.5;
        }
        if (safeCrouchEscape && this.memoryTimer <= 0.1) {
          this.awareness = 0;
          this.aiState = 'patrol';
          this.pickNewPatrolPoint();
        } else if (!heardPlayer) {
          const dLast = Math.hypot(
            this.lastKnownPlayerPos.x - this.root.position.x,
            this.lastKnownPlayerPos.z - this.root.position.z,
          );
          if (dLast < 5.5 || this.memoryTimer <= 0) {
            this.aiState = 'search';
            this.stateTimer = 6.0;
          }
        }
        break;
      }
      case 'search': {
        moveSpeed = 3.2;
        this.stateTimer -= dt;
        const orbitA = elapsed * 0.45;
        targetPos.set(
          this.lastKnownPlayerPos.x + Math.cos(orbitA) * 10,
          0,
          this.lastKnownPlayerPos.z + Math.sin(orbitA) * 10,
        );
        if (this.awareness >= 0.72 || physicalBump) {
          this.triggerRoarAndChase(distToPlayer, ctx.onRoar);
        } else if (heardPlayer) {
          this.aiState = 'investigate';
        } else if (this.stateTimer <= 0 || safeCrouchEscape) {
          this.aiState = 'patrol';
          this.pickNewPatrolPoint();
        }
        break;
      }
    }

    // Steering with smooth obstacle avoidance + lateral combat dodge
    this.tmpDir.set(targetPos.x - this.root.position.x, 0, targetPos.z - this.root.position.z);
    if (this.tmpDir.lengthSq() > 0.01) {
      this.tmpDir.normalize();
    }

    if (this.dodgeTimer > 0) {
      const sideX = -this.tmpDir.z * this.dodgeDir;
      const sideZ = this.tmpDir.x * this.dodgeDir;
      this.tmpDir.x += sideX * 1.9;
      this.tmpDir.z += sideZ * 1.9;
      moveSpeed = Math.max(moveSpeed, 7.6);
    }

    for (let i = 0; i < obstacles.length; i++) {
      const o = obstacles[i];
      if (o.jumpable && (o.height ?? 2) < 1.2) continue;
      const pad = o.radius + 0.65;
      addRectAvoidForceXZ(
        this.root.position.x,
        this.root.position.z,
        this._ext.hx + 0.5,
        this._ext.hz + 0.5,
        o.x,
        o.z,
        pad,
        pad,
        1.6,
        this.tmpDir,
      );
    }

    // Steer cleanly around the 3 forest houses using rectangular box bounds
    if (ctx.houses) {
      for (let i = 0; i < ctx.houses.length; i++) {
        const h = ctx.houses[i];
        addRectAvoidForceXZ(
          this.root.position.x,
          this.root.position.z,
          this._ext.hx + 1.4,
          this._ext.hz + 1.4,
          h.spec.x,
          h.spec.z,
          7.4,
          7.4,
          1.95,
          this.tmpDir,
        );
      }
    }

    const desiredHeading = Math.atan2(this.tmpDir.x, this.tmpDir.z);
    const turnRate = fightingSpino || this.aiState === 'chase' ? 4.4 : 2.3;
    const prevHeading = this.heading;
    this.heading = this.dampAngle(this.heading, desiredHeading, turnRate, dt);
    let headingDelta = this.heading - prevHeading;
    while (headingDelta > Math.PI) headingDelta -= Math.PI * 2;
    while (headingDelta < -Math.PI) headingDelta += Math.PI * 2;
    const instTurnRate = THREE.MathUtils.clamp(headingDelta / Math.max(0.005, dt), -4.5, 4.5);
    this.smoothTurnRate = THREE.MathUtils.damp(this.smoothTurnRate, instTurnRate, 9, dt);

    // T-Rex is bulky and noticeably slower when wading through deep river or lake water or wounded in legs
    if (waterDepthAt(this.root.position.x, this.root.position.z) > 0.28) {
      moveSpeed *= 0.52;
    }
    if (this.wounds.leftLegStage >= 2 || this.wounds.rightLegStage >= 2) moveSpeed *= 0.68;
    else if (this.wounds.leftLegStage > 0 || this.wounds.rightLegStage > 0) moveSpeed *= 0.86;

    this.root.position.x += Math.sin(this.heading) * moveSpeed * dt;
    this.root.position.z += Math.cos(this.heading) * moveSpeed * dt;

    if (ctx.houses) {
      resolveMonsterHouseHitbox(ctx.houses, this.root.position, this.heading, 4.85, 2.35, 1.25);
    }

    const rad = Math.hypot(this.root.position.x, this.root.position.z);
    const maxR = GAME_CONFIG.WORLD_RADIUS - 10;
    if (rad > maxR) {
      this.root.position.x = (this.root.position.x / rad) * maxR;
      this.root.position.z = (this.root.position.z / rad) * maxR;
    }

    const gY = groundHeightAt(this.root.position.x, this.root.position.z);
    this.root.position.y = THREE.MathUtils.damp(this.root.position.y, gY, 10, dt);
    this.root.rotation.y = this.heading;

    this.applyAnimation(dt, elapsed, moveSpeed, distToPlayer, lookRelAngle, ctx.onFootstep);
  }

  private triggerRoarAndChase(distToPlayer: number, onRoar: (d: number) => void) {
    this.awareness = 1;
    if (this.roarCooldown <= 0) {
      this.aiState = 'roar';
      this.roarTimer = 1.65;
      this.roarCooldown = 11.5;
      this.lastRoarBanner = 2.8;
      onRoar(distToPlayer);
    } else {
      this.aiState = 'chase';
    }
  }

  private applyAnimation(
    dt: number,
    elapsed: number,
    moveSpeed: number,
    distToPlayer: number,
    relPlayerAngle: number,
    onFootstep: (dist: number) => void,
  ) {
    const isRoaring =
      this.aiState === 'roar' ||
      this.aiState === 'attack' ||
      this.roarTimer > 0 ||
      this.duelRoarTimer > 0 ||
      this.stunTimer > 0;
    const isChasing = this.aiState === 'chase' || (this.fightingSpino && moveSpeed > 5.0);
    this.roarAnimAmount = THREE.MathUtils.damp(this.roarAnimAmount, isRoaring ? 1 : 0, 6.5, dt);

    // Compute dramatic duel strike & recoil choreography!
    let targetDuelPitch = 0;
    let targetDuelYaw = 0;
    let targetDuelRear = 0;
    let duelStrikeRoll = 0;
    let duelArmFlare = 0;
    let duelTendrilWhip = 0;

    if (this.duelRoarTimer > 0) {
      const rp = Math.sin(Math.min(1, this.duelRoarTimer / 1.25) * Math.PI);
      targetDuelRear = rp * 0.58;
      targetDuelPitch = -rp * 0.44;
      duelArmFlare = rp * 0.72;
      duelTendrilWhip = rp * 0.65;
    } else if (this.fightStrikeTimer > 0 && this.fightingSpino) {
      const sp = 1 - this.fightStrikeTimer / Math.max(0.25, this.duelMoveDuration);
      if (this.duelMoveType === 0) {
        // Lunging Snap Bite: wind back briefly, then rocket jawless skull forward & thrash
        const coil = THREE.MathUtils.smoothstep(sp, 0, 0.25) * (1 - THREE.MathUtils.smoothstep(sp, 0.25, 0.52));
        const lunge = THREE.MathUtils.smoothstep(sp, 0.26, 0.54) * (1 - THREE.MathUtils.smoothstep(sp, 0.62, 1));
        targetDuelPitch = -coil * 0.3 + lunge * 0.56;
        targetDuelYaw = Math.sin(sp * Math.PI * 3) * lunge * 0.34 * this.duelSide;
        duelStrikeRoll = -targetDuelYaw * 0.25;
        duelTendrilWhip = lunge * 1.15;
      } else if (this.duelMoveType === 1) {
        // Heavy Skull Whip Slam: coil deep sideways, then whip entire upper body across!
        const wind = THREE.MathUtils.smoothstep(sp, 0, 0.34) * (1 - THREE.MathUtils.smoothstep(sp, 0.34, 0.55));
        const whip = THREE.MathUtils.smoothstep(sp, 0.34, 0.62) * (1 - THREE.MathUtils.smoothstep(sp, 0.72, 1));
        targetDuelYaw = (wind * -0.78 + whip * 0.92) * this.duelSide;
        targetDuelPitch = whip * 0.28;
        duelStrikeRoll = (wind * -0.22 + whip * 0.28) * this.duelSide;
        duelArmFlare = whip * 0.6;
        duelTendrilWhip = whip * 1.25;
      } else {
        // Rising Terror-Maul: rear high on hind legs, flare talons, then slam skull straight down!
        const rear = THREE.MathUtils.smoothstep(sp, 0, 0.42) * (1 - THREE.MathUtils.smoothstep(sp, 0.44, 0.68));
        const slam = THREE.MathUtils.smoothstep(sp, 0.44, 0.72) * (1 - THREE.MathUtils.smoothstep(sp, 0.8, 1));
        targetDuelRear = rear * 0.85 - slam * 0.36;
        targetDuelPitch = -rear * 0.55 + slam * 0.72;
        duelArmFlare = rear * 0.95 + slam * 0.75;
        duelTendrilWhip = slam * 1.45;
      }
    }

    if (this.recoilTimer > 0) {
      const rec = Math.sin(Math.min(1, this.recoilTimer / 0.52) * Math.PI);
      targetDuelRear -= rec * 0.22;
      targetDuelPitch -= rec * 0.38;
      targetDuelYaw += rec * 0.52 * this.recoilSide;
      duelStrikeRoll += rec * 0.32 * this.recoilSide;
    }

    this.smoothDuelPitch = THREE.MathUtils.damp(this.smoothDuelPitch, targetDuelPitch, 14, dt);
    this.smoothDuelYaw = THREE.MathUtils.damp(this.smoothDuelYaw, targetDuelYaw, 14, dt);
    this.smoothDuelRear = THREE.MathUtils.damp(this.smoothDuelRear, targetDuelRear, 11, dt);

    // Smooth organic stride cadence matching walk/chase speed
    const gaitFreq = moveSpeed > 0.2 ? 1.8 + moveSpeed * 0.82 : 0;
    this.walkPhase += dt * gaitFreq;
    const strideAmp = THREE.MathUtils.clamp(moveSpeed / 7.5, 0, 1.0);

    if (moveSpeed > 1.2) {
      const currentHalf = Math.floor(this.walkPhase / Math.PI);
      if (currentHalf !== this.lastStepHalf) {
        this.lastStepHalf = currentHalf;
        onFootstep(distToPlayer);
      }
    }

    const sinL = Math.sin(this.walkPhase);
    const cosL = Math.cos(this.walkPhase);
    const sinR = Math.sin(this.walkPhase + Math.PI);
    const cosR = Math.cos(this.walkPhase + Math.PI);

    const lLegMult = this.wounds.leftLegStage > 0 ? 0.52 : 1.0;
    const rLegMult = this.wounds.rightLegStage > 0 ? 0.52 : 1.0;
    this.poseLeg(this.legL, sinL, cosL, strideAmp * (isChasing ? 1.18 : 1.0) * lLegMult);
    this.poseLeg(this.legR, sinR, cosR, strideAmp * (isChasing ? 1.18 : 1.0) * rLegMult);

    // Smooth damped body bounce, bite dip, dodge lean, limp dip & natural turn banking!
    const limpDip =
      (this.wounds.leftLegStage > 0 ? Math.max(0, -sinL) * 0.24 : 0) +
      (this.wounds.rightLegStage > 0 ? Math.max(0, -sinR) * 0.24 : 0);
    const biteLunge =
      !this.fightingSpino && this.biteTimer > 0
        ? Math.sin((this.biteTimer / 0.52) * Math.PI)
        : 0;
    const dodgeLean = this.dodgeTimer > 0 ? this.dodgeDir * 0.38 : 0;
    const targetBounce = isChasing ? Math.abs(Math.sin(this.walkPhase)) * 0.48 : 0;
    this.chargeBounce = THREE.MathUtils.damp(this.chargeBounce, targetBounce, 10, dt);
    const breath = Math.sin(elapsed * (isChasing || this.fightingSpino ? 4.4 : 2.0));
    this.bodyPivot.position.y =
      2.75 + this.chargeBounce + breath * 0.035 - biteLunge * 0.22 - limpDip + this.smoothDuelRear * 0.62;

    const targetTorsoX =
      (isChasing ? 0.24 : 0.04) * strideAmp -
      this.roarAnimAmount * 0.14 +
      biteLunge * 0.34 -
      this.smoothDuelRear * 0.46 +
      this.smoothDuelPitch * 0.35;
    const targetTorsoZ =
      Math.sin(this.walkPhase) * 0.065 * strideAmp +
      dodgeLean +
      duelStrikeRoll +
      this.smoothTurnRate * 0.065;
    this.smoothTorsoX = THREE.MathUtils.damp(this.smoothTorsoX, targetTorsoX, 11, dt);
    this.smoothTorsoZ = THREE.MathUtils.damp(this.smoothTorsoZ, targetTorsoZ, 12, dt);

    this.torsoGroup.rotation.x = this.smoothTorsoX;
    this.torsoGroup.rotation.z = this.smoothTorsoZ;
    this.torsoGroup.rotation.y = Math.cos(this.walkPhase) * 0.06 * strideAmp + this.smoothDuelYaw * 0.42;

    this.chestBreathGroup.scale.set(
      1 + breath * 0.024 + Math.max(0, this.smoothDuelRear) * 0.07,
      1 + breath * 0.018 + Math.max(0, this.smoothDuelRear) * 0.05,
      1 + breath * 0.014,
    );

    // Fluid head/neck S-curve inertia locking directly onto rival Spinosaurus during duels!
    const targetYaw =
      isChasing || isRoaring || this.fightingSpino
        ? THREE.MathUtils.clamp(relPlayerAngle, -0.78, 0.78) + this.smoothDuelYaw * 0.65
        : Math.sin(elapsed * (this.aiState === 'search' ? 1.5 : 0.55)) * 0.44 +
          this.smoothTurnRate * 0.18;
    const targetPitch = isRoaring
      ? -0.22 + Math.sin(elapsed * 14) * 0.04 + this.smoothDuelPitch * 0.6
      : isChasing
        ? 0.08 + biteLunge * 0.24 + this.smoothDuelPitch
        : Math.sin(elapsed * 0.7) * 0.04 + biteLunge * 0.24 + this.smoothDuelPitch;

    this.headLookYaw = THREE.MathUtils.damp(this.headLookYaw, targetYaw, 8.2, dt);
    this.headLookPitch = THREE.MathUtils.damp(this.headLookPitch, targetPitch, 8.0, dt);

    this.neckPivot.rotation.y = this.headLookYaw * 0.52;
    this.neckPivot.rotation.x = this.headLookPitch * 0.48;

    const twitchPulse = isRoaring
      ? Math.sin(elapsed * 26) * 0.07
      : Math.sin(elapsed * 3.1) * Math.sin(elapsed * 7.7) * 0.04;
    this.headTwitch = THREE.MathUtils.damp(this.headTwitch, twitchPulse, 10, dt);
    this.headPivot.rotation.y = this.headLookYaw * 0.48;
    this.headPivot.rotation.x = this.headLookPitch * 0.52;
    this.headPivot.rotation.z =
      this.headTwitch + (this.aiState === 'suspicious' ? 0.15 : 0) + duelStrikeRoll * 0.5;

    // Tendrils stream backward when sprinting and WHIP violently forward on duel strikes!
    const dragBack = isChasing ? 1.0 : moveSpeed > 1.5 ? 0.4 : 0.0;
    const agitation = this.fightingSpino ? 2.15 : isRoaring ? 1.95 : isChasing ? 1.55 : 0.85;
    this.animateTendrils(elapsed, agitation, dragBack - duelTendrilWhip * 1.35);

    const armReach = isRoaring ? -0.45 : isChasing ? -0.28 : 0.06;
    this.leftArmPivot.rotation.x = armReach - biteLunge * 0.45 - duelArmFlare * 0.9 + sinR * 0.2 * strideAmp;
    this.leftArmPivot.rotation.z = 0.1 + duelArmFlare * 0.45;
    this.rightArmPivot.rotation.x = armReach - biteLunge * 0.45 - duelArmFlare * 0.9 + sinL * 0.2 * strideAmp;
    this.rightArmPivot.rotation.z = -0.1 - duelArmFlare * 0.45;

    // Long heavy counterbalancing tail whips dynamically during duel twists & charges
    this.tailPivots.forEach((p, idx) => {
      const whipFreq = isChasing || this.fightingSpino ? 1.4 : 1.0;
      const wave =
        Math.sin(this.walkPhase * whipFreq - idx * 0.65) * (0.11 + idx * 0.085) * Math.max(0.45, strideAmp) +
        Math.sin(elapsed * 1.2 - idx * 0.6) * 0.035;
      p.rotation.y =
        wave -
        this.headLookYaw * 0.11 -
        this.smoothDuelYaw * (0.14 + idx * 0.04) -
        this.smoothTurnRate * (0.04 + idx * 0.02);
      p.rotation.x =
        (isChasing ? 0.13 + idx * 0.04 : -0.02) -
        this.smoothDuelRear * 0.12 +
        Math.cos(this.walkPhase * 2 - idx * 0.5) * 0.035 * strideAmp;
    });
  }

  private animateTendrils(elapsed: number, agitation: number, dragBack: number) {
    for (const t of this.tendrils) {
      const s1 = Math.sin(elapsed * t.speed * agitation + t.phase);
      const c1 = Math.cos(elapsed * t.speed * 0.85 * agitation + t.phase * 1.2);
      // Positive X rotation sweeps drooping (-Y) tendrils cleanly straight BACKWARD (-Z) under snout/neck
      t.root.rotation.x = t.baseRx + dragBack * 0.88 + s1 * 0.24 * agitation;
      t.root.rotation.z = t.baseRz + c1 * 0.26 * agitation;
      t.mid.rotation.x =
        dragBack * 0.42 + Math.sin(elapsed * t.speed * 1.4 * agitation + t.phase + 1.0) * 0.34 * agitation;
      t.mid.rotation.z = Math.cos(elapsed * t.speed * 1.15 * agitation + t.phase + 0.8) * 0.3 * agitation;
      t.tip.rotation.x =
        dragBack * 0.25 + Math.cos(elapsed * t.speed * 1.7 * agitation + t.phase + 2.0) * 0.42 * agitation;
    }
  }

  /**
   * Replicates Niloticus Jumpscare motion from user's reference video:
   * - Stage 1 (0.00..0.24): Snap-twist torso/neck side-on, arms spread, trembling roar glare
   * - Stage 2 (0.24..0.50): Rear torso, neck & jawless head steeply UPWARD & BACK to coil up
   * - Stage 3 (0.50..1.00): Slam head forward/down into camera while all 24 tendrils whip FORWARD (-rx)
   *   and curl INWARD over the lens to grab & devour the player!
   */
  private applyJumpscarePose(elapsed: number, p: number) {
    const tremor = Math.sin(elapsed * 52) * 0.045;
    const smooth = (a: number, b: number) => THREE.MathUtils.smoothstep(p, a, b);

    const twistIn = smooth(0.0, 0.14);
    const rearUp = smooth(0.18, 0.46) * (1 - smooth(0.47, 0.64));
    const lungeDown = smooth(0.46, 0.72);
    const tendrilWrap = smooth(0.44, 0.78);

    // Legs braced wide & tense
    this.legL.hip.rotation.x = -0.22 - rearUp * 0.12 + lungeDown * 0.24;
    this.legL.knee.rotation.x = 0.36;
    this.legL.ankle.rotation.x = -0.14;
    this.legR.hip.rotation.x = 0.14 + lungeDown * 0.16;
    this.legR.knee.rotation.x = 0.18;
    this.legR.ankle.rotation.x = -0.22;

    this.bodyPivot.position.y = 2.75 + rearUp * 0.28 - lungeDown * 0.24 + Math.sin(elapsed * 34) * 0.03;

    // Torso: twists menacingly side-on -> rears backward/up -> lunges straight toward camera
    this.torsoGroup.rotation.y =
      THREE.MathUtils.lerp(0.38, -0.18, rearUp) * twistIn * (1 - lungeDown * 0.85);
    this.torsoGroup.rotation.x = -rearUp * 0.26 + lungeDown * 0.44;
    this.torsoGroup.rotation.z = tremor * 0.7;

    // Neck & Head: rears sharply upward/back (00:01-00:02) -> slams down into camera face (00:02-00:03)
    this.neckPivot.rotation.x = -rearUp * 0.56 + lungeDown * 0.34;
    this.neckPivot.rotation.y = -this.torsoGroup.rotation.y * 0.45 + Math.sin(elapsed * 26) * 0.05;
    this.headPivot.rotation.x = -rearUp * 0.44 + lungeDown * 0.28 + tremor;
    this.headPivot.rotation.y = -this.torsoGroup.rotation.y * 0.4 + Math.cos(elapsed * 31) * 0.06;
    this.headPivot.rotation.z = Math.sin(elapsed * 44) * 0.09;

    // Chest heave
    this.chestBreathGroup.scale.set(1 + rearUp * 0.09, 1 + rearUp * 0.07, 1 + lungeDown * 0.05);

    // Spindly clawed arms flare wide during rear-up, then swipe forward to clutch the player
    this.leftArmPivot.rotation.x = -0.25 - rearUp * 0.38 - lungeDown * 0.95;
    this.leftArmPivot.rotation.z = 0.24 + rearUp * 0.22 - lungeDown * 0.38;
    this.rightArmPivot.rotation.x = -0.25 - rearUp * 0.38 - lungeDown * 0.95;
    this.rightArmPivot.rotation.z = -0.24 - rearUp * 0.22 + lungeDown * 0.38;

    // Tail whips dramatically behind for balance
    this.tailPivots.forEach((tp, idx) => {
      tp.rotation.y = Math.sin(elapsed * 9 - idx * 0.6) * (0.14 + idx * 0.05);
      tp.rotation.x = -rearUp * 0.08 + lungeDown * 0.14;
    });

    // Tendrils: flare slightly while rearing up, then whip VIOLENTLY FORWARD (-rx!) & curl INWARD to devour camera!
    for (const t of this.tendrils) {
      const whip = Math.sin(elapsed * t.speed * 2.8 + t.phase);
      const flare = rearUp * 0.35;
      // Negative X swings hanging (-Y) tendrils straight FORWARD (+Z) right into the camera lens!
      t.root.rotation.x = t.baseRx + flare - tendrilWrap * 1.48 + whip * 0.22;
      // Pull Z inward toward center during devouring wrap
      t.root.rotation.z = t.baseRz * (1 - tendrilWrap * 0.65) + Math.cos(elapsed * 14 + t.phase) * 0.18;
      t.mid.rotation.x = -tendrilWrap * 0.62 + whip * 0.26;
      t.mid.rotation.z = -t.baseRz * tendrilWrap * 0.35 + Math.sin(elapsed * 17 + t.phase) * 0.22;
      t.tip.rotation.x = -tendrilWrap * 0.55 + Math.cos(elapsed * 21 + t.phase) * 0.32;
    }
  }

  private poseLeg(
    rig: { hip: THREE.Group; knee: THREE.Group; ankle: THREE.Group; foot: THREE.Group },
    sinP: number,
    cosP: number,
    amp: number,
  ) {
    const lift = Math.max(0, cosP);
    rig.hip.rotation.x = (-sinP * 0.58 - lift * 0.16) * amp;
    rig.knee.rotation.x = (lift * 0.62 + Math.max(0, sinP) * 0.18) * amp;
    rig.ankle.rotation.x = (-lift * 0.46 + sinP * 0.26) * amp;
    rig.foot.rotation.x = (lift * 0.32 - sinP * 0.1) * amp;
  }

  private dampAngle(current: number, target: number, lambda: number, dt: number): number {
    let diff = target - current;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    return current + diff * (1 - Math.exp(-lambda * dt));
  }

  public getHeadWorldPosition(out: THREE.Vector3): THREE.Vector3 {
    return this.headPivot.getWorldPosition(out);
  }

  public getMouthWorldPosition(out: THREE.Vector3): THREE.Vector3 {
    out.set(0, 0.05, 1.35);
    return this.headPivot.localToWorld(out);
  }

  public dispose() {
    this.disposables.forEach((d) => d.dispose());
  }
}
