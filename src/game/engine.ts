import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  AquaticDino,
  createAquaticDinosaurs,
  randomizeAquaticSpawns,
  updateAquaticDinosaurs,
} from './aquatic';
import { HorrorAudioEngine } from './audio';
import { BloodSplatterSystem } from './bloodFx';
import { detectDeviceProfile } from './deviceProfile';
import { buildForestWorld, ForestWorld } from './forest';
import {
  createHerbivores,
  HerbivoreInstance,
  randomizeHerbivoreSpawns,
  updateHerbivores,
} from './herbivores';
import { PLAYER_HITBOX, resolveRectPushXZ } from './hitbox';
import {
  getPlayerHouseFloorZone,
  getWalkableGroundHeight,
  resolvePlayerHouseWalls,
} from './houses';
import { SpinosaurusEntity } from './spinosaurus';
import { groundHeightAt, waterDepthAt } from './terrain';
import { createTrexEyeTexture, createTrexSkinTextures } from './textures';
import { TrexEntity } from './trex';
import {
  DeathCause,
  GAME_CONFIG,
  GamePhase,
  HouseFloorZone,
  HudSnapshot,
  InteractionKind,
  MissionStage,
  PostureState,
} from './types';

function detectSoftwareGl(): boolean {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

export class HorrorGameEngine {
  private readonly container: HTMLElement;
  private readonly onHudUpdate: (snap: HudSnapshot) => void;
  private readonly isSoftwareGl = detectSoftwareGl();
  private readonly deviceProfile = detectDeviceProfile();

  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;
  private readonly clock = new THREE.Clock();
  private readonly audio = new HorrorAudioEngine();

  private readonly forest: ForestWorld;
  private readonly trex: TrexEntity;
  private readonly spinosaurus: SpinosaurusEntity;
  private readonly aquatics: AquaticDino[];
  private readonly disposeAquatics: () => void;
  private readonly herbivores: HerbivoreInstance[];
  private readonly disposeHerbivores: () => void;
  private readonly bloodFx = new BloodSplatterSystem();
  private readonly disposables: Array<{ dispose: () => void }> = [];

  // Lighting
  private readonly moonLight: THREE.DirectionalLight;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly showcaseLightA: THREE.SpotLight;
  private readonly showcaseLightB: THREE.PointLight;
  private readonly flashlight: THREE.SpotLight;
  private readonly flashlightFill: THREE.PointLight;
  private readonly flashlightConeMesh: THREE.Mesh;

  // First-person viewmodels
  private readonly flashlightRig = new THREE.Group();
  private readonly syringeRig = new THREE.Group();
  private readonly syringeBloodMesh: THREE.Mesh;
  private readonly syringePlunger: THREE.Group;

  // Game & player state
  private phase: GamePhase = 'title';
  private pointerLocked = false;
  private mobileMode = false;
  private missionStage: MissionStage = 'collect';
  private samplesCollected = 0;
  private heliTimer = 0;
  private heliProgress = 0;

  private readonly playerPos = new THREE.Vector3(0, 0, 0);
  private playerVelY = 0;
  private playerOnGround = true;
  private playerYaw = Math.PI; // looking slightly into forest toward -Z
  private playerPitch = 0;
  private eyeHeight: number = GAME_CONFIG.PLAYER_EYE_STAND;
  private stamina = 1.0;
  private exhausted = false;
  private exhaustTimer = 0;
  private pantAccum = 0;
  private sprintToggle = false;
  private flashlightOn = true;
  private bobPhase = 0;
  private stepAccum = 0;
  private coyoteTimer = 0;
  private jumpBufferTimer = 0;
  private screenShake = 0;
  private syringeProgress = 0;
  private syringeTickAccum = 0;
  private syringeRaise = 0;
  private activeHerbivore: HerbivoreInstance | null = null;
  private playerNoise = 0;
  private readonly lastNoiseOrigin = new THREE.Vector3();
  private houseFloorZone: HouseFloorZone = 'outside';
  private playerHp: number = GAME_CONFIG.PLAYER_MAX_HP;
  private damageInvulnTimer = 0;
  private damageFlash = 0;
  private deathCause: DeathCause = 'none';
  private inWater = false;
  private waterSplashAccum = 0;
  private jumpscareTimer = 0;
  private jumpscareHeading = 0;
  private jumpscareMonster: 'trex' | 'spino' = 'trex';
  private spinoRipStage = 0;
  private jumpscareRedOpacity = 0;
  private jumpscareBlackOpacity = 0;

  // Atmospheric lightning
  private lightningTimer = 9;
  private lightningFlash = 0;

  // Input flags (keyboard + mobile virtual controls)
  private readonly keys = new Set<string>();
  private readonly virtualMove = { up: false, down: false, left: false, right: false };
  private virtualCrouch = false;
  private virtualInteract = false;
  private activeLookTouchId: number | null = null;
  private lastLookTouchX = 0;
  private lastLookTouchY = 0;
  private hudEmitAccum = 0;
  private corpsePuddleAccum = 0;
  private elapsed = 0;
  private frameId = 0;
  private disposed = false;

  // Pre-allocated math helpers (zero GC inside animation loop)
  private readonly _fwd = new THREE.Vector3();
  private readonly _right = new THREE.Vector3();
  private readonly _move = new THREE.Vector3();
  private readonly _tmpHead = new THREE.Vector3();
  private readonly _tmpVec = new THREE.Vector3();
  private readonly _euler = new THREE.Euler(0, 0, 0, 'YXZ');

  constructor(container: HTMLElement, onHudUpdate: (snap: HudSnapshot) => void) {
    this.container = container;
    this.onHudUpdate = onHudUpdate;
    this.mobileMode = this.deviceProfile.defaultMobileMode;

    // Renderer configured cleanly with software-WebGL guard + automatic device tier optimization
    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl && this.deviceProfile.antialias,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.04;
    this.renderer.setPixelRatio(
      this.isSoftwareGl
        ? 1
        : Math.min(window.devicePixelRatio || 1, this.deviceProfile.pixelRatioCap),
    );
    const shadowsAllowed =
      !this.isSoftwareGl &&
      (this.deviceProfile.enableMoonShadows || this.deviceProfile.enableFlashlightShadows);
    this.renderer.shadowMap.enabled = shadowsAllowed;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.setSize(container.clientWidth || window.innerWidth, container.clientHeight || window.innerHeight);
    container.appendChild(this.renderer.domElement);

    // Camera
    this.camera = new THREE.PerspectiveCamera(
      72,
      (container.clientWidth || window.innerWidth) / Math.max(1, container.clientHeight || window.innerHeight),
      0.08,
      260,
    );
    this.scene.add(this.camera);

    // Atmosphere: deeper rainy night slate-black horizon + dense exponential fog
    const fogColor = new THREE.Color('#020407');
    this.scene.background = fogColor;
    this.scene.fog = new THREE.FogExp2(fogColor.getHex(), 0.0365);

    // Studio RoomEnvironment PMREM so wet skin, claws, teeth, metal & glass reflect naturally
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(
      new RoomEnvironment(),
      this.deviceProfile.envResolutionFactor,
    ).texture;
    pmrem.dispose();

    // Lighting rig: darker moody stormy moonlight so bright flashlight cuts through deeper darkness
    this.hemiLight = new THREE.HemisphereLight(0x1c2b3b, 0x070b08, 0.34);
    this.scene.add(this.hemiLight);

    this.moonLight = new THREE.DirectionalLight(0x5b7da6, 0.52);
    this.moonLight.position.set(42, 68, 36);
    if (!this.isSoftwareGl && this.deviceProfile.enableMoonShadows) {
      this.moonLight.castShadow = true;
      this.moonLight.shadow.mapSize.set(
        this.deviceProfile.shadowMapSize,
        this.deviceProfile.shadowMapSize,
      );
      this.moonLight.shadow.camera.near = 10;
      this.moonLight.shadow.camera.far = 180;
      this.moonLight.shadow.camera.left = -65;
      this.moonLight.shadow.camera.right = 65;
      this.moonLight.shadow.camera.top = 65;
      this.moonLight.shadow.camera.bottom = -65;
      this.moonLight.shadow.bias = -0.0005;
      this.moonLight.shadow.normalBias = 0.02;
    }
    this.scene.add(this.moonLight);

    // Dramatic analog-horror showcase lighting framing the pale stony-white Parasitic Rex
    this.showcaseLightA = new THREE.SpotLight(0xeef2f7, 118, 54, Math.PI * 0.32, 0.52, 1.1);
    this.showcaseLightA.position.set(10.5, 11.0, -3.5);
    this.showcaseLightA.target.position.set(-0.6, 2.4, -14.8);
    this.scene.add(this.showcaseLightA, this.showcaseLightA.target);

    this.showcaseLightB = new THREE.PointLight(0xb02836, 26, 28, 1.35);
    this.showcaseLightB.position.set(2.4, 2.2, -9.8);
    this.scene.add(this.showcaseLightB);

    // Ultra-bright player tactical flashlight mounted directly to camera!
    this.flashlight = new THREE.SpotLight(0xfff9ea, 210, 86, Math.PI * 0.25, 0.42, 1.18);
    this.flashlight.position.set(0.24, -0.18, -0.15);
    this.flashlight.target.position.set(0, -0.05, -24);
    if (!this.isSoftwareGl && this.deviceProfile.enableFlashlightShadows) {
      this.flashlight.castShadow = true;
      this.flashlight.shadow.mapSize.set(
        this.deviceProfile.shadowMapSize,
        this.deviceProfile.shadowMapSize,
      );
      this.flashlight.shadow.camera.near = 0.3;
      this.flashlight.shadow.camera.far = 72;
      this.flashlight.shadow.bias = -0.0004;
    }
    this.camera.add(this.flashlight, this.flashlight.target);

    // Soft local bounce fill around player so close objects and forest floor gleam nicely
    this.flashlightFill = new THREE.PointLight(0xf7efe0, 5.2, 16, 1.8);
    this.flashlightFill.position.set(0.15, -0.1, -0.4);
    this.camera.add(this.flashlightFill);

    // Faint volumetric mist beam cone slicing through rain
    const coneGeo = new THREE.ConeGeometry(4.6, 22, 24, 1, true);
    coneGeo.rotateX(Math.PI / 2);
    coneGeo.translate(0, 0, -11.3);
    const coneMat = new THREE.MeshBasicMaterial({
      color: 0xdff2ff,
      transparent: true,
      opacity: 0.045,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.flashlightConeMesh = new THREE.Mesh(coneGeo, coneMat);
    this.flashlightConeMesh.position.set(0.22, -0.18, -0.2);
    this.camera.add(this.flashlightConeMesh);
    this.disposables.push(coneGeo, coneMat);

    // First-person flashlight & syringe viewmodels
    this.buildFlashlightViewmodel();
    const syringeParts = this.buildSyringeViewmodel();
    this.syringeBloodMesh = syringeParts.bloodMesh;
    this.syringePlunger = syringeParts.plungerGroup;
    this.camera.add(this.flashlightRig, this.syringeRig);

    // Procedural textures
    const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
    const trexSkin = createTrexSkinTextures(maxAniso);
    const trexEye = createTrexEyeTexture(maxAniso);
    this.disposables.push(
      trexSkin.map,
      trexSkin.bumpMap,
      trexSkin.roughnessMap!,
      trexEye,
    );

    // Build vast rainy forest world tuned to device profile
    this.forest = buildForestWorld(maxAniso, {
      rainDensityScale: this.deviceProfile.rainDensityScale,
      mistDensityScale: this.deviceProfile.mistDensityScale,
    });
    this.scene.add(this.forest.group);

    // Build the Parasitic Rex matching the user's video
    this.trex = new TrexEntity(trexSkin, trexEye);
    this.scene.add(this.trex.root);

    // Build colorful Spinosaurus with exposed ribcage near the lake/forest
    this.spinosaurus = new SpinosaurusEntity(trexSkin);
    this.scene.add(this.spinosaurus.root);

    // Build river & lake underwater dinosaurs (peaceful Plesiosaurus + aggressive Mosasaurus & Liopleurodon)
    const aquaticResult = createAquaticDinosaurs(trexSkin);
    this.aquatics = aquaticResult.list;
    this.disposeAquatics = aquaticResult.dispose;
    this.aquatics.forEach((a) => this.scene.add(a.root));

    // Build herbivores & wild extra dinosaurs
    const herbResult = createHerbivores(trexSkin);
    this.herbivores = herbResult.list;
    this.disposeHerbivores = herbResult.dispose;
    this.herbivores.forEach((h) => this.scene.add(h.root));

    // Blood splatter instanced droplet & persistent ground puddle pools
    this.scene.add(this.bloodFx.mesh, this.bloodFx.puddleMesh);

    // Showcase the rescue helicopter on the title/lobby screen
    this.setupTitleShowcase();

    // Pre-compile shaders on hardware GPUs
    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }

    this.bindEvents();
    this.emitHud();
    this.tick();
  }

  private buildFlashlightViewmodel() {
    const metal = new THREE.MeshStandardMaterial({
      color: '#1e242a',
      roughness: 0.35,
      metalness: 0.85,
    });
    const lensMat = new THREE.MeshBasicMaterial({ color: 0xfff8dc });
    this.disposables.push(metal, lensMat);

    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.032, 0.28, 16), metal);
    body.rotation.x = Math.PI / 2;
    const head = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.038, 0.09, 16), metal);
    head.rotation.x = Math.PI / 2;
    head.position.z = -0.15;
    const lens = new THREE.Mesh(new THREE.CircleGeometry(0.044, 16), lensMat);
    lens.position.z = -0.196;
    lens.rotation.y = Math.PI;
    this.flashlightRig.add(body, head, lens);
    this.flashlightRig.position.set(0.32, -0.26, -0.42);
    this.flashlightRig.rotation.set(0.04, 0.08, 0);
  }

  private buildSyringeViewmodel() {
    const glassMat = new THREE.MeshPhysicalMaterial({
      color: '#d8ebf2',
      transparent: true,
      opacity: 0.42,
      roughness: 0.1,
      clearcoat: 1.0,
      depthWrite: false,
    });
    const steelMat = new THREE.MeshStandardMaterial({
      color: '#bcc5cc',
      roughness: 0.2,
      metalness: 0.92,
    });
    const rubberMat = new THREE.MeshStandardMaterial({
      color: '#1d2226',
      roughness: 0.72,
    });
    const bloodMat = new THREE.MeshPhysicalMaterial({
      color: '#b81022',
      emissive: '#40040a',
      emissiveIntensity: 0.45,
      roughness: 0.18,
      clearcoat: 0.9,
    });
    this.disposables.push(glassMat, steelMat, rubberMat, bloodMat);

    // Barrel oriented along -Z forward
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, 0.22, 16), glassMat);
    barrel.rotation.x = Math.PI / 2;
    this.syringeRig.add(barrel);

    // Steel needle tip
    const needle = new THREE.Mesh(new THREE.CylinderGeometry(0.002, 0.005, 0.12, 8), steelMat);
    needle.rotation.x = Math.PI / 2;
    needle.position.z = -0.17;
    this.syringeRig.add(needle);

    // Flange collar
    const flange = new THREE.Mesh(new THREE.BoxGeometry(0.095, 0.014, 0.014), steelMat);
    flange.position.z = 0.105;
    this.syringeRig.add(flange);

    // Blood fill column growing inside barrel as E is held
    const bloodGeo = new THREE.CylinderGeometry(0.021, 0.021, 0.18, 14);
    bloodGeo.rotateX(Math.PI / 2);
    bloodGeo.translate(0, 0, -0.09); // pivot at needle end
    const bloodMesh = new THREE.Mesh(bloodGeo, bloodMat);
    bloodMesh.position.z = -0.1;
    bloodMesh.scale.z = 0.01;
    this.syringeRig.add(bloodMesh);

    // Plunger sliding back with fill
    const plungerGroup = new THREE.Group();
    const piston = new THREE.Mesh(new THREE.CylinderGeometry(0.023, 0.023, 0.022, 14), rubberMat);
    piston.rotation.x = Math.PI / 2;
    const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.18, 10), steelMat);
    rod.rotation.x = Math.PI / 2;
    rod.position.z = 0.1;
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.028, 0.012, 14), steelMat);
    cap.rotation.x = Math.PI / 2;
    cap.position.z = 0.19;
    plungerGroup.add(piston, rod, cap);
    plungerGroup.position.z = -0.07;
    this.syringeRig.add(plungerGroup);

    this.syringeRig.position.set(-0.26, -0.62, -0.44);
    this.syringeRig.rotation.set(0.28, -0.25, -0.12);
    return { bloodMesh, plungerGroup };
  }

  private setupTitleShowcase() {
    this.phase = 'title';
    this.flashlightRig.visible = false;
    this.syringeRig.visible = false;
    this.flashlight.visible = false;
    this.flashlightFill.visible = false;
    this.flashlightConeMesh.visible = false;
    this.showcaseLightA.visible = true;
    this.showcaseLightB.visible = true;
    const hp = this.forest.helipadPos;
    this.showcaseLightA.color.setHex(0xfff4df);
    this.showcaseLightA.intensity = 220;
    this.showcaseLightA.position.set(hp.x + 16, hp.y + 18, hp.z + 14);
    this.showcaseLightA.target.position.set(hp.x, hp.y + 3.0, hp.z);
    this.showcaseLightB.color.setHex(0x55d8c8);
    this.showcaseLightB.intensity = 42;
    this.showcaseLightB.position.set(hp.x - 10, hp.y + 4.5, hp.z - 8);
    // Lighter fog during showcase so the rescue helicopter, rotors & helipad beacon read crisply
    (this.scene.fog as THREE.FogExp2).density = 0.0145;
    this.trex.root.visible = false;
    this.spinosaurus.root.visible = false;
    this.trex.reset(-26, -120, 0.3);
    this.forest.helicopter.visible = true;
    this.forest.helicopter.position.set(hp.x, hp.y + 2.4, hp.z);
    this.forest.heliSearchlight.intensity = 195;
    this.forest.heliBeamMesh.visible = true;
  }

  public startGame() {
    (document.activeElement as HTMLElement | null)?.blur?.();
    this.audio.unlock();
    this.phase = 'playing';
    this.missionStage = 'collect';
    this.samplesCollected = 0;
    this.heliTimer = 0;
    this.heliProgress = 0;
    this.stamina = 1.0;
    this.exhausted = false;
    this.exhaustTimer = 0;
    this.pantAccum = 0;
    this.sprintToggle = false;
    this.virtualCrouch = false;
    this.virtualInteract = false;
    this.virtualMove.up = false;
    this.virtualMove.down = false;
    this.virtualMove.left = false;
    this.virtualMove.right = false;
    this.activeLookTouchId = null;
    this.coyoteTimer = 0;
    this.jumpBufferTimer = 0;
    this.flashlightOn = true;
    this.syringeProgress = 0;
    this.syringeRaise = 0;
    this.activeHerbivore = null;
    this.playerNoise = 0;
    this.houseFloorZone = 'outside';
    this.playerHp = GAME_CONFIG.PLAYER_MAX_HP;
    this.damageInvulnTimer = 0;
    this.damageFlash = 0;
    this.corpsePuddleAccum = 0;
    this.bloodFx.clear();
    this.deathCause = 'none';
    this.inWater = false;
    this.waterSplashAccum = 0;
    this.screenShake = 0;
    this.jumpscareTimer = 0;
    this.jumpscareRedOpacity = 0;
    this.jumpscareBlackOpacity = 0;

    // Reset player at clearing facing toward the dark misty forest
    this.playerPos.set(
      GAME_CONFIG.PLAYER_START_X,
      groundHeightAt(GAME_CONFIG.PLAYER_START_X, GAME_CONFIG.PLAYER_START_Z),
      GAME_CONFIG.PLAYER_START_Z,
    );
    this.playerYaw = 0; // looking toward -Z toward forest clearing
    this.playerPitch = -0.03;
    this.playerVelY = 0;
    this.playerOnGround = true;
    this.eyeHeight = GAME_CONFIG.PLAYER_EYE_STAND;

    // Reset all sample herbivores & wild dinosaurs
    for (const h of this.herbivores) {
      h.collected = false;
      h.beingSampled = false;
      h.startledTimer = 0;
      h.knockoutTimer = 0;
      h.biteTimer = 0;
      h.dodgeTimer = 0;
      h.recoilTimer = 0;
      h.knockVelX = 0;
      h.knockVelZ = 0;
      h.hp = h.maxHp;
      h.root.rotation.z = 0;
    }

    for (const a of this.aquatics) {
      a.attackCooldown = 0;
      a.biteAnimTimer = 0;
    }

    // Randomize every land and aquatic dinosaur position on each game start
    randomizeHerbivoreSpawns(this.herbivores);
    randomizeAquaticSpawns(this.aquatics);

    const trexSpawn = this.pickRandomPredatorSpawn(
      GAME_CONFIG.PLAYER_START_X,
      GAME_CONFIG.PLAYER_START_Z,
      72,
      142,
      null,
      0,
      false,
    );
    const spinoSpawn = this.pickRandomPredatorSpawn(
      GAME_CONFIG.PLAYER_START_X,
      GAME_CONFIG.PLAYER_START_Z,
      65,
      140,
      trexSpawn,
      46,
      true,
    );

    this.trex.root.visible = true;
    this.spinosaurus.root.visible = true;
    this.forest.helicopter.visible = false;
    this.trex.reset(trexSpawn.x, trexSpawn.z, Math.random() * Math.PI * 2);
    this.spinosaurus.reset(spinoSpawn.x, spinoSpawn.z);

    // Enable first-person horror atmosphere & bright flashlight
    this.renderer.shadowMap.autoUpdate = this.renderer.shadowMap.enabled;
    this.showcaseLightA.visible = false;
    this.showcaseLightB.visible = false;
    this.flashlightRig.visible = true;
    this.syringeRig.visible = true;
    this.flashlight.visible = this.flashlightOn;
    this.flashlightFill.visible = this.flashlightOn;
    this.flashlightConeMesh.visible = this.flashlightOn;
    (this.scene.background as THREE.Color).setHex(0x020407);
    (this.scene.fog as THREE.FogExp2).color.setHex(0x020407);
    (this.scene.fog as THREE.FogExp2).density = 0.0365;

    this.audio.setHelicopterIntensity(0);
    this.requestLock();
    this.emitHud();
  }

  private pickRandomPredatorSpawn(
    playerX: number,
    playerZ: number,
    minPlayerDist: number,
    maxPlayerDist: number,
    avoidPos: { x: number; z: number } | null,
    minAvoidDist: number,
    allowWater: boolean,
  ): { x: number; z: number } {
    const maxWorldR = GAME_CONFIG.WORLD_RADIUS - 22;
    const hp = this.forest.helipadPos;

    for (let attempt = 0; attempt < 90; attempt++) {
      const ang = Math.random() * Math.PI * 2;
      const dist = minPlayerDist + Math.random() * (maxPlayerDist - minPlayerDist);
      const x = playerX + Math.sin(ang) * dist;
      const z = playerZ + Math.cos(ang) * dist;
      if (x * x + z * z > maxWorldR * maxWorldR) continue;
      if (Math.hypot(x - hp.x, z - hp.z) < 28) continue;
      if (!allowWater && waterDepthAt(x, z) > 0.25) continue;
      if (allowWater && waterDepthAt(x, z) > 2.8) continue;
      if (avoidPos && Math.hypot(x - avoidPos.x, z - avoidPos.z) < minAvoidDist) continue;

      let nearHouse = false;
      for (const h of this.forest.houses) {
        if (Math.hypot(x - h.spec.x, z - h.spec.z) < 22) {
          nearHouse = true;
          break;
        }
      }
      if (nearHouse) continue;

      return { x, z };
    }

    return allowWater ? { x: 92, z: -62 } : { x: -26, z: -98 };
  }

  public resumeGame() {
    if (this.phase === 'paused') {
      (document.activeElement as HTMLElement | null)?.blur?.();
      this.audio.unlock();
      this.phase = 'playing';
      this.requestLock();
      this.emitHud();
    }
  }

  public pauseGame() {
    if (this.phase === 'playing') {
      this.phase = 'paused';
      this.clearAllInputs();
      document.exitPointerLock?.();
      this.emitHud();
    }
  }

  private clearAllInputs() {
    this.keys.clear();
    this.virtualMove.up = false;
    this.virtualMove.down = false;
    this.virtualMove.left = false;
    this.virtualMove.right = false;
    this.virtualInteract = false;
    this.activeLookTouchId = null;
  }

  public requestLock() {
    if (this.mobileMode) return;
    try {
      this.renderer.domElement.requestPointerLock?.();
    } catch {
      // Some sandboxed iframes restrict pointer lock; mouse-drag fallback still works!
    }
  }

  public setMobileMode(enabled: boolean) {
    this.mobileMode = enabled;
    if (enabled && document.pointerLockElement === this.renderer.domElement) {
      document.exitPointerLock?.();
    }
    if (!enabled) {
      this.virtualMove.up = false;
      this.virtualMove.down = false;
      this.virtualMove.left = false;
      this.virtualMove.right = false;
      this.virtualCrouch = false;
      this.virtualInteract = false;
      this.activeLookTouchId = null;
    }
    this.emitHud();
  }

  public toggleMobileMode() {
    this.setMobileMode(!this.mobileMode);
  }

  public setVirtualMove(dir: 'up' | 'down' | 'left' | 'right', active: boolean) {
    this.virtualMove[dir] = active;
  }

  public toggleVirtualCrouch() {
    this.virtualCrouch = !this.virtualCrouch;
    if (this.virtualCrouch) {
      this.sprintToggle = false;
    }
    this.emitHud();
  }

  public toggleSprint() {
    if (this.exhausted || this.exhaustTimer > 0) {
      this.sprintToggle = false;
      this.emitHud();
      return;
    }
    this.sprintToggle = !this.sprintToggle;
    if (this.sprintToggle) {
      this.virtualCrouch = false;
    }
    this.emitHud();
  }

  public triggerJump() {
    if (this.phase === 'playing') {
      this.jumpBufferTimer = 0.16;
    }
  }

  public toggleFlashlight() {
    if (this.phase !== 'playing') return;
    this.flashlightOn = !this.flashlightOn;
    this.flashlight.visible = this.flashlightOn;
    this.flashlightFill.visible = this.flashlightOn;
    this.flashlightConeMesh.visible = this.flashlightOn;
    this.audio.playFlashlightClick();
    this.emitHud();
  }

  public setVirtualInteract(active: boolean) {
    this.virtualInteract = active;
    if (active && this.phase === 'playing') {
      this.tryInstantInteract();
    }
  }

  public async toggleMicrophone(): Promise<boolean> {
    const ok = await this.audio.toggleMicrophone();
    this.emitHud();
    return ok;
  }

  public setMicSensitivity(val: number) {
    this.audio.micSensitivity = Math.max(0.5, Math.min(4.0, val));
    this.emitHud();
  }

  private readonly handleWindowBlur = () => {
    this.clearAllInputs();
  };

  private bindEvents() {
    window.addEventListener('resize', this.handleResize);
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('blur', this.handleWindowBlur);
    document.addEventListener('pointerlockchange', this.handlePointerLockChange);
    document.addEventListener('mousemove', this.handleMouseMove);
    this.renderer.domElement.addEventListener('click', this.handleCanvasClick);
    this.renderer.domElement.addEventListener('touchstart', this.handleTouchStart, { passive: false });
    this.renderer.domElement.addEventListener('touchmove', this.handleTouchMove, { passive: false });
    this.renderer.domElement.addEventListener('touchend', this.handleTouchEnd);
    this.renderer.domElement.addEventListener('touchcancel', this.handleTouchEnd);
    this.renderer.domElement.addEventListener('webglcontextlost', this.handleContextLost);
  }

  private readonly handleContextLost = (e: Event) => {
    e.preventDefault();
  };

  private readonly handleResize = () => {
    const w = this.container.clientWidth || window.innerWidth;
    const h = Math.max(1, this.container.clientHeight || window.innerHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  };

  private readonly handleCanvasClick = () => {
    if (this.phase === 'playing' && !this.pointerLocked && !this.mobileMode) {
      this.audio.unlock();
      this.requestLock();
    }
  };

  private readonly handlePointerLockChange = () => {
    const locked = document.pointerLockElement === this.renderer.domElement;
    this.pointerLocked = locked;
    if (!locked && !this.mobileMode && this.phase === 'playing') {
      this.phase = 'paused';
      this.clearAllInputs();
    }
    this.emitHud();
  };

  private readonly handleMouseMove = (e: MouseEvent) => {
    if (this.phase !== 'playing') return;
    if (!this.pointerLocked && !(e.buttons & 1)) return;
    const sens = 0.0022;
    this.playerYaw -= e.movementX * sens;
    this.playerPitch = THREE.MathUtils.clamp(
      this.playerPitch - e.movementY * sens,
      -Math.PI * 0.45,
      Math.PI * 0.45,
    );
  };

  private readonly handleTouchStart = (e: TouchEvent) => {
    if (this.phase !== 'playing') return;
    this.audio.unlock();
    if (this.activeLookTouchId === null && e.changedTouches.length > 0) {
      const t = e.changedTouches[0];
      this.activeLookTouchId = t.identifier;
      this.lastLookTouchX = t.clientX;
      this.lastLookTouchY = t.clientY;
    }
    e.preventDefault();
  };

  private readonly handleTouchMove = (e: TouchEvent) => {
    if (this.phase !== 'playing' || this.activeLookTouchId === null) return;
    for (let i = 0; i < e.changedTouches.length; i++) {
      const t = e.changedTouches[i];
      if (t.identifier === this.activeLookTouchId) {
        const dx = t.clientX - this.lastLookTouchX;
        const dy = t.clientY - this.lastLookTouchY;
        this.lastLookTouchX = t.clientX;
        this.lastLookTouchY = t.clientY;
        const touchSens = 0.0046;
        this.playerYaw -= dx * touchSens;
        this.playerPitch = THREE.MathUtils.clamp(
          this.playerPitch - dy * touchSens,
          -Math.PI * 0.45,
          Math.PI * 0.45,
        );
        e.preventDefault();
        break;
      }
    }
  };

  private readonly handleTouchEnd = (e: TouchEvent) => {
    if (this.activeLookTouchId === null) return;
    for (let i = 0; i < e.changedTouches.length; i++) {
      if (e.changedTouches[i].identifier === this.activeLookTouchId) {
        this.activeLookTouchId = null;
        break;
      }
    }
  };

  private readonly handleKeyDown = (e: KeyboardEvent) => {
    const code = e.code;
    // Prevent browser scrolling/tab shortcuts while playing
    if (
      this.phase === 'playing' &&
      (code === 'Space' || code === 'CapsLock' || code === 'KeyW' || code === 'KeyE')
    ) {
      e.preventDefault();
    }

    if (!this.keys.has(code)) {
      if (code === 'Space' && this.phase === 'playing') {
        this.jumpBufferTimer = 0.16;
      }
      // CapsLock toggles sprint cleanly across all OS keyboard behaviors (Windows/macOS/Linux)
      if (code === 'CapsLock' && this.phase === 'playing') {
        this.toggleSprint();
      }
      // Pressing Shift (crouch) immediately cancels sprint toggle
      if ((code === 'ShiftLeft' || code === 'ShiftRight') && this.phase === 'playing') {
        this.sprintToggle = false;
      }
      if (code === 'KeyF' && this.phase === 'playing') {
        this.toggleFlashlight();
      }
      if (code === 'KeyM') {
        void this.toggleMicrophone();
      }
      if (code === 'KeyE' && this.phase === 'playing') {
        this.tryInstantInteract();
      }
    }
    this.keys.add(code);
  };

  private readonly handleKeyUp = (e: KeyboardEvent) => {
    this.keys.delete(e.code);
  };

  private tryInstantInteract() {
    // Radio Distress Tower activation
    if (this.missionStage === 'signal') {
      const d = Math.hypot(
        this.playerPos.x - this.forest.radioTerminalPos.x,
        this.playerPos.z - this.forest.radioTerminalPos.z,
      );
      if (d < 4.5) {
        this.missionStage = 'wait_heli';
        this.heliTimer = GAME_CONFIG.HELI_ARRIVAL_TIME;
        this.audio.playDistressSignal();
        // Loud distress beacon draws the T-Rex straight toward the helipad!
        this.trex.notifyNoise(this.forest.radioTerminalPos, 1.35);
        this.emitHud();
        return;
      }
    }

    // Board landed helicopter to win!
    if (this.missionStage === 'board_heli') {
      const d = Math.hypot(
        this.playerPos.x - this.forest.helipadPos.x,
        this.playerPos.z - this.forest.helipadPos.z,
      );
      if (d < 7.2) {
        this.phase = 'escaped';
        this.clearAllInputs();
        document.exitPointerLock?.();
        this.audio.playSampleComplete();
        this.emitHud();
      }
    }
  }

  private afterDraw(cb: () => void) {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (this.disposed) {
        if (sync) gl.deleteSync(sync);
        return;
      }
      const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (state === gl.UNSIGNALED) {
        this.frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        this.frameId = window.setTimeout(cb, 80);
      }
    };
    this.frameId = window.setTimeout(poll, 5);
  }

  private readonly tick = () => {
    if (this.disposed) return;
    const dt = Math.min(this.clock.getDelta(), 0.05);
    this.elapsed += dt;

    this.updateLightning(dt);

    if (this.phase === 'title') {
      this.updateTitleShowcase(dt);
    } else if (this.phase === 'playing') {
      this.updateGameplay(dt);
      this.bloodFx.update(dt);
    } else if (this.phase === 'jumpscare') {
      this.updateJumpscare(dt);
      this.bloodFx.update(dt);
    } else if (this.phase === 'caught') {
      if (this.deathCause === 'spino') {
        this.camera.lookAt(
          this.spinosaurus.root.position.x,
          this.spinosaurus.root.position.y + 2.4,
          this.spinosaurus.root.position.z,
        );
      } else if (this.deathCause === 'aquatic') {
        this.camera.lookAt(this.playerPos.x, GAME_CONFIG.WATER_LEVEL - 0.6, this.playerPos.z - 2);
      } else if (this.deathCause === 'carnivore') {
        this.camera.lookAt(
          this.playerPos.x - Math.sin(this.playerYaw) * 4,
          this.playerPos.y + 0.6,
          this.playerPos.z - Math.cos(this.playerYaw) * 4,
        );
      } else {
        this.trex.getMouthWorldPosition(this._tmpHead);
        this.camera.lookAt(this._tmpHead);
      }
      this.bloodFx.update(dt);
      this.forest.updateAtmosphere(
        dt * 0.25,
        this.elapsed,
        this.camera.position,
        false,
        this.heliProgress,
      );
    } else {
      // Paused or escaped: keep rain drifting gently
      this.forest.updateAtmosphere(
        dt * 0.35,
        this.elapsed,
        this.camera.position,
        this.missionStage === 'wait_heli' || this.missionStage === 'board_heli',
        this.heliProgress,
      );
    }

    this.renderer.render(this.scene, this.camera);

    if (this.phase !== 'jumpscare') {
      this.hudEmitAccum += dt;
      if (this.hudEmitAccum >= 0.065) {
        this.hudEmitAccum = 0;
        this.emitHud();
      }
    }

    if (this.isSoftwareGl) this.afterDraw(this.tick);
    else this.frameId = requestAnimationFrame(this.tick);
  };

  private updateLightning(dt: number) {
    this.lightningTimer -= dt;
    if (this.lightningTimer <= 0) {
      this.lightningFlash = 1.0;
      this.lightningTimer = 11 + Math.random() * 14;
      if (this.phase === 'playing') {
        this.audio.playThunder();
      }
    } else if (this.lightningFlash > 0) {
      this.lightningFlash = Math.max(0, this.lightningFlash - dt * 2.8);
    }
    this.moonLight.intensity = 0.52 + this.lightningFlash * 4.2;
    this.hemiLight.intensity = 0.34 + this.lightningFlash * 0.85;
  }

  private updateTitleShowcase(dt: number) {
    // Cinematic orbit around the hovering rescue helicopter on the rainy forest helipad
    const hp = this.forest.helipadPos;
    const angle = this.elapsed * 0.2 + 0.85;
    const radius = 16.5;
    const cx = hp.x + Math.sin(angle) * radius;
    const cz = hp.z + Math.cos(angle) * radius;
    const cy = hp.y + 5.2 + Math.sin(this.elapsed * 0.45) * 0.7;
    this.camera.position.set(cx, cy, cz);
    this.camera.lookAt(hp.x, hp.y + 2.9, hp.z);

    this.forest.updateAtmosphere(dt, this.elapsed, this.camera.position, true, 1.0);

    // Gentle hover bob, pitch & spinning rotors above the illuminated helipad
    this.forest.helicopter.visible = true;
    this.forest.helicopter.position.set(
      hp.x,
      hp.y + 2.35 + Math.sin(this.elapsed * 1.35) * 0.22,
      hp.z,
    );
    this.forest.helicopter.rotation.y = 0.55 + Math.sin(this.elapsed * 0.24) * 0.14;
    this.forest.helicopter.rotation.x = 0.055 + Math.sin(this.elapsed * 1.1) * 0.025;
    this.forest.helicopter.rotation.z = Math.cos(this.elapsed * 0.9) * 0.03;
    this.forest.heliSearchlight.intensity = 195 + Math.sin(this.elapsed * 4.2) * 14;
    this.forest.heliBeamMesh.visible = true;
  }

  private damagePlayer(amount: number, cause: Exclude<DeathCause, 'none'>) {
    if (this.phase !== 'playing' || this.houseFloorZone === '1f' || this.damageInvulnTimer > 0) {
      return;
    }
    this.damageInvulnTimer = 0.95;
    this.playerHp = Math.max(0, this.playerHp - amount);
    this.damageFlash = 1.0;
    this.screenShake = Math.max(this.screenShake, amount >= 30 ? 0.72 : 0.42);
    this.audio.playPlayerHurt(amount >= 30);

    // Small crimson splatter slightly ahead of player view
    const bx = this.playerPos.x - Math.sin(this.playerYaw) * 0.9;
    const bz = this.playerPos.z - Math.cos(this.playerYaw) * 0.9;
    this.bloodFx.spawnBurst(bx, this.playerPos.y + this.eyeHeight - 0.35, bz, 12, 5.2, 0.72);

    if (this.playerHp <= 0) {
      this.playerHp = 0;
      this.deathCause = cause;
      if (cause === 'trex') {
        this.beginJumpscare();
      } else if (cause === 'spino') {
        this.beginSpinoJumpscare();
      } else {
        this.phase = 'caught';
        this.clearAllInputs();
        document.exitPointerLock?.();
        this.emitHud();
      }
    } else {
      this.emitHud();
    }
  }

  private updateGameplay(dt: number) {
    // 1. Posture, Stamina & Movement (Shift/mobile toggle = Crouch, CapsLock/mobile toggle = Sprint)
    const crouching =
      this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') || this.virtualCrouch;

    let fInput = 0;
    let rInput = 0;
    if (this.keys.has('KeyW') || this.virtualMove.up) fInput += 1;
    if (this.keys.has('KeyS') || this.virtualMove.down) fInput -= 1;
    if (this.keys.has('KeyD') || this.virtualMove.right) rInput += 1;
    if (this.keys.has('KeyA') || this.virtualMove.left) rInput -= 1;
    const moving = fInput !== 0 || rInput !== 0;

    // Sprint eligibility with 3-second breathless exhaustion lockout at 0% + 50% recovery gate
    const canSprint =
      moving &&
      this.sprintToggle &&
      !crouching &&
      !this.exhausted &&
      this.exhaustTimer <= 0 &&
      this.stamina > 0;

    if (this.exhaustTimer > 0) {
      this.exhaustTimer = Math.max(0, this.exhaustTimer - dt);
      this.stamina = 0; // Stamina stays completely empty during 3s panting lockout!
      this.sprintToggle = false;
      this.pantAccum += dt;
      if (this.pantAccum >= 0.68) {
        this.pantAccum -= 0.68;
        this.audio.playExhaustedPant();
      }
    } else if (canSprint) {
      this.stamina = Math.max(0, this.stamina - GAME_CONFIG.STAMINA_DRAIN * dt);
      if (this.stamina <= 0) {
        this.stamina = 0;
        this.exhausted = true;
        this.exhaustTimer = GAME_CONFIG.STAMINA_EXHAUST_LOCKOUT;
        this.pantAccum = 0.52;
        this.sprintToggle = false;
        this.audio.playExhaustedPant();
        this.emitHud();
      }
    } else {
      const rec = crouching ? GAME_CONFIG.STAMINA_RECOVER * 1.25 : GAME_CONFIG.STAMINA_RECOVER;
      this.stamina = Math.min(1, this.stamina + rec * dt);
      if (this.exhausted) {
        this.sprintToggle = false;
        if (this.stamina >= GAME_CONFIG.STAMINA_EXHAUST_RECOVERY) {
          this.exhausted = false;
        }
      }
    }

    if (this.damageInvulnTimer > 0) {
      this.damageInvulnTimer = Math.max(0, this.damageInvulnTimer - dt);
    }
    if (this.damageFlash > 0) {
      this.damageFlash = Math.max(0, this.damageFlash - dt * 1.9);
    }

    const preWaterD = waterDepthAt(this.playerPos.x, this.playerPos.z);
    const waterSpeedMult = preWaterD > 0.75 ? 0.7 : preWaterD > 0.25 ? 0.84 : 1.0;

    const posture: PostureState = canSprint ? 'sprint' : crouching ? 'crouch' : 'stand';
    const moveSpeed =
      (canSprint
        ? GAME_CONFIG.SPRINT_SPEED
        : crouching
          ? GAME_CONFIG.CROUCH_SPEED
          : GAME_CONFIG.WALK_SPEED) * waterSpeedMult;

    this._fwd.set(-Math.sin(this.playerYaw), 0, -Math.cos(this.playerYaw));
    this._right.set(Math.cos(this.playerYaw), 0, -Math.sin(this.playerYaw));
    this._move.set(0, 0, 0);
    if (fInput !== 0) this._move.addScaledVector(this._fwd, fInput);
    if (rInput !== 0) this._move.addScaledVector(this._right, rInput);
    if (this._move.lengthSq() > 0) {
      this._move.normalize().multiplyScalar(moveSpeed);
      this.playerPos.x += this._move.x * dt;
      this.playerPos.z += this._move.z * dt;
    }

    // Fast rectangular AABB obstacle collision resolution (rocks & fences remain jumpable!)
    for (let i = 0; i < this.forest.obstacles.length; i++) {
      const o = this.forest.obstacles[i];
      if (
        o.jumpable &&
        o.baseY !== undefined &&
        o.height !== undefined &&
        this.playerPos.y >= o.baseY + o.height - 0.16
      ) {
        continue;
      }
      resolveRectPushXZ(
        this.playerPos,
        PLAYER_HITBOX.halfW,
        PLAYER_HITBOX.halfD,
        o.x,
        o.z,
        o.radius,
        o.radius,
      );
    }

    // Resolve solid house walls, doorways & 2nd-floor lookout railings (dinosaurs no longer push player body)
    resolvePlayerHouseWalls(this.forest.houses, this.playerPos, GAME_CONFIG.PLAYER_RADIUS);

    // Natural forest valley perimeter clamp
    const rad = Math.hypot(this.playerPos.x, this.playerPos.z);
    if (rad > GAME_CONFIG.WORLD_RADIUS - 8) {
      const s = (GAME_CONFIG.WORLD_RADIUS - 8) / rad;
      this.playerPos.x *= s;
      this.playerPos.z *= s;
    }

    const postWaterD = waterDepthAt(this.playerPos.x, this.playerPos.z);
    this.inWater = postWaterD > 0.25;
    if (this.inWater && moving) {
      this.waterSplashAccum += dt;
      if (this.waterSplashAccum >= 0.48) {
        this.waterSplashAccum = 0;
        this.audio.playWaterSplash();
        this.playerNoise = Math.max(this.playerNoise, 0.56);
        this.lastNoiseOrigin.copy(this.playerPos);
      }
    }

    // Reliable slope/stair/deck/rock/fence grounding + coyote time + jump input buffer
    let gY = getWalkableGroundHeight(
      this.forest.houses,
      this.playerPos.x,
      this.playerPos.y,
      this.playerPos.z,
    );
    for (let i = 0; i < this.forest.obstacles.length; i++) {
      const o = this.forest.obstacles[i];
      if (!o.jumpable || o.baseY === undefined || o.height === undefined) continue;
      const dSq = (this.playerPos.x - o.x) ** 2 + (this.playerPos.z - o.z) ** 2;
      const r = o.radius + GAME_CONFIG.PLAYER_RADIUS * 0.7;
      if (dSq <= r * r && this.playerPos.y >= o.baseY + o.height - 0.35) {
        gY = Math.max(gY, o.baseY + o.height);
      }
    }
    // Keep camera above surface while swimming in deepest river/lake spots
    if (postWaterD > 1.0) {
      gY = Math.max(gY, GAME_CONFIG.WATER_LEVEL - 0.95);
    }

    if (this.playerOnGround && this.playerVelY <= 0 && this.playerPos.y <= gY + 0.34) {
      this.playerPos.y = gY;
      this.playerVelY = 0;
      this.coyoteTimer = 0.13;
    } else if (this.playerOnGround) {
      this.playerOnGround = false;
    }

    if (!this.playerOnGround && this.coyoteTimer > 0) {
      this.coyoteTimer = Math.max(0, this.coyoteTimer - dt);
    }
    if (this.jumpBufferTimer > 0) {
      this.jumpBufferTimer = Math.max(0, this.jumpBufferTimer - dt);
      if (this.playerOnGround || this.coyoteTimer > 0) {
        this.playerVelY = GAME_CONFIG.JUMP_VELOCITY;
        this.playerOnGround = false;
        this.coyoteTimer = 0;
        this.jumpBufferTimer = 0;
        this.audio.playJumpLand(false);
        this.playerNoise = Math.max(this.playerNoise, 0.58);
        this.lastNoiseOrigin.copy(this.playerPos);
      }
    }

    if (!this.playerOnGround) {
      this.playerVelY -= GAME_CONFIG.GRAVITY * dt;
      this.playerPos.y += this.playerVelY * dt;
      if (this.playerPos.y <= gY) {
        if (this.playerVelY < -4.5) {
          this.audio.playJumpLand(true);
          this.playerNoise = Math.max(this.playerNoise, 0.72);
          this.lastNoiseOrigin.copy(this.playerPos);
          this.screenShake = Math.max(this.screenShake, 0.08);
        }
        this.playerPos.y = gY;
        this.playerVelY = 0;
        this.playerOnGround = true;
        this.coyoteTimer = 0.13;
      }
    }

    // Smooth crouch eye transition + head bob + footstep audio
    const targetEye = crouching ? GAME_CONFIG.PLAYER_EYE_CROUCH : GAME_CONFIG.PLAYER_EYE_STAND;
    this.eyeHeight = THREE.MathUtils.damp(this.eyeHeight, targetEye, 11, dt);

    let bobY = 0;
    let bobX = 0;
    if (moving && this.playerOnGround) {
      const rate = canSprint ? 13.5 : crouching ? 6.2 : 9.2;
      const amp = canSprint ? 0.095 : crouching ? 0.032 : 0.058;
      this.bobPhase += dt * rate;
      bobY = Math.sin(this.bobPhase) * amp;
      bobX = Math.cos(this.bobPhase * 0.5) * amp * 0.55;

      this.stepAccum += dt * (canSprint ? 3.2 : crouching ? 1.1 : 1.9);
      if (this.stepAccum >= 1) {
        this.stepAccum -= 1;
        this.audio.playPlayerFootstep(posture === 'stand' ? 'walk' : posture);
      }
    }

    // Combine posture presence (standing upright is detectable!), movement noise & boosted mic level
    let baseNoise = crouching ? 0.02 : 0.24;
    if (moving && this.playerOnGround) {
      baseNoise = canSprint ? 0.88 : crouching ? 0.08 : 0.44;
    }
    const micNoise = this.audio.micEnabled ? Math.min(1.0, this.audio.micLevel * 1.35) : 0;
    const targetNoise = Math.max(baseNoise, micNoise);
    this.playerNoise = THREE.MathUtils.damp(this.playerNoise, targetNoise, 6.5, dt);
    if (targetNoise > 0.2) {
      this.lastNoiseOrigin.copy(this.playerPos);
    }

    // Screen shake decay (T-Rex footsteps & roars)
    this.screenShake = Math.max(0, this.screenShake - dt * 2.2);
    const sx = (Math.random() - 0.5) * this.screenShake * 0.16;
    const sy = (Math.random() - 0.5) * this.screenShake * 0.16;

    // Apply camera transform
    this.camera.position.set(
      this.playerPos.x + bobX + sx,
      this.playerPos.y + this.eyeHeight + bobY + sy,
      this.playerPos.z,
    );
    this._euler.set(this.playerPitch, this.playerYaw, 0, 'YXZ');
    this.camera.quaternion.setFromEuler(this._euler);

    // Subtle flashlight viewmodel sway
    this.flashlightRig.position.x = 0.32 + Math.cos(this.bobPhase * 0.5) * 0.012;
    this.flashlightRig.position.y = -0.26 + Math.sin(this.bobPhase) * 0.014;

    // Subtle sprint FOV widen
    const targetFov = canSprint ? 79 : 72;
    if (Math.abs(this.camera.fov - targetFov) > 0.1) {
      this.camera.fov = THREE.MathUtils.damp(this.camera.fov, targetFov, 7, dt);
      this.camera.updateProjectionMatrix();
    }

    // 2. Herbivore Blood Extraction Interaction (hold E!)
    this.updateBloodExtraction(dt);

    // 3. Rescue Helicopter Countdown
    if (this.missionStage === 'wait_heli') {
      this.heliTimer = Math.max(0, this.heliTimer - dt);
      this.heliProgress = 1 - this.heliTimer / GAME_CONFIG.HELI_ARRIVAL_TIME;
      this.audio.setHelicopterIntensity(0.15 + this.heliProgress * 0.85);
      if (this.heliTimer <= 0) {
        this.missionStage = 'board_heli';
        this.heliProgress = 1;
        this.audio.playSampleComplete();
      }
    } else if (this.missionStage === 'board_heli') {
      this.heliProgress = 1;
      this.audio.setHelicopterIntensity(0.9);
    }

    // 4. Determine 1F Safe Shelter vs 2F Lookout Zone & Update T-Rex AI
    const houseZoneInfo = getPlayerHouseFloorZone(
      this.forest.houses,
      this.playerPos.x,
      this.playerPos.y,
      this.playerPos.z,
    );
    this.houseFloorZone = houseZoneInfo.zone;

    this.camera.getWorldDirection(this._tmpVec);
    this.trex.update({
      dt,
      elapsed: this.elapsed,
      playerPos: this.playerPos,
      playerCrouching: crouching,
      playerFlashlightOn: this.flashlightOn,
      playerLookDir: this._tmpVec,
      playerNoise: this.playerNoise,
      playerNoiseOrigin: this.lastNoiseOrigin,
      obstacles: this.forest.obstacles,
      houses: this.forest.houses,
      playerHouseFloor: this.houseFloorZone,
      spinoPos: this.spinosaurus.root.position,
      spinoHp: this.spinosaurus.hp,
      spinoKnockedOut: this.spinosaurus.knockoutTimer > 0,
      onFootstep: (dist) => {
        this.audio.playTrexFootstep(dist);
        const shake = Math.max(0, 1 - dist / 68);
        this.screenShake = Math.max(this.screenShake, shake * shake * 1.15);
      },
      onRoar: (dist) => {
        this.audio.playTrexRoar(dist);
        this.screenShake = Math.max(this.screenShake, 0.72);
      },
      onDamagePlayer: (dmg) => {
        this.damagePlayer(dmg, 'trex');
      },
      onHitSpino: (dmg, sx, sz, attackerPos, heavyBlow) => {
        const wasAlive = this.spinosaurus.hp > 0;
        const res = this.spinosaurus.applyHitFromTrex(dmg, sx, sz, attackerPos, heavyBlow);
        const killed = wasAlive && this.spinosaurus.hp <= 0;
        this.bloodFx.spawnBurst(
          res.woundPos.x,
          res.woundPos.y,
          res.woundPos.z,
          killed || res.severed ? 50 : 24,
          killed ? 10.5 : 8.5,
          killed || res.severed ? 1.45 : 1.15,
        );
        if (killed || res.severed) {
          this.bloodFx.spawnPuddle(
            this.spinosaurus.root.position.x,
            this.spinosaurus.root.position.z,
            killed ? 2.85 : 1.45,
          );
        }
      },
      onCatchPlayer: () => {
        this.deathCause = 'trex';
        this.playerHp = 0;
        this.beginJumpscare();
      },
    });

    // Update colorful exposed-rib Spinosaurus (fast in water, clashes violently with T-Rex)
    this.spinosaurus.update({
      dt,
      elapsed: this.elapsed,
      playerPos: this.playerPos,
      playerCrouching: crouching,
      playerNoise: this.playerNoise,
      playerHouseFloor: this.houseFloorZone,
      obstacles: this.forest.obstacles,
      houses: this.forest.houses,
      trexPos: this.trex.root.position,
      trexHp: this.trex.hp,
      trexKnockedOut: this.trex.knockoutTimer > 0,
      onRoar: (dist) => {
        this.audio.playSpinoRoar(dist);
        if (dist < 40) {
          this.screenShake = Math.max(this.screenShake, (1 - dist / 40) * 0.55);
        }
      },
      onFootstep: (dist) => {
        this.audio.playTrexFootstep(Math.max(12, dist * 1.15));
      },
      onDamagePlayer: (dmg) => {
        this.damagePlayer(dmg, 'spino');
      },
      onSlash: (dist) => {
        this.audio.playSpinoSlash(dist);
      },
      onBreachSplash: (dist) => {
        this.audio.playSpinoBreachSplash(dist);
        if (dist < 42) {
          this.screenShake = Math.max(this.screenShake, (1 - dist / 42) * 0.85);
        }
      },
      onClashTrex: (dmgToTrex, sx, sz, didDodge, attackerPos, heavyBlow) => {
        const wasAlive = this.trex.hp > 0;
        const res = this.trex.applyHitFromSpino(dmgToTrex, sx, sz, didDodge, attackerPos, heavyBlow);
        const killed = wasAlive && this.trex.hp <= 0;
        this.bloodFx.spawnBurst(
          res.woundPos.x,
          res.woundPos.y,
          res.woundPos.z,
          killed || res.severed ? 44 : 20,
          killed ? 10.2 : 8.4,
          killed || res.severed ? 1.4 : 1.05,
        );
        if (killed || res.severed) {
          this.bloodFx.spawnPuddle(
            this.trex.root.position.x,
            this.trex.root.position.z,
            killed ? 2.85 : 1.45,
          );
        }
        const dist = Math.hypot(
          this.spinosaurus.root.position.x - this.playerPos.x,
          this.spinosaurus.root.position.z - this.playerPos.z,
        );
        this.audio.playDinoFightHit(dist, true);
        if (dist < 48) {
          this.screenShake = Math.max(this.screenShake, (1 - dist / 48) * 0.65);
        }
      },
      onBloodBurst: (x, y, z, count, size) => {
        this.bloodFx.spawnBurst(x, y, z, count, 8.6, size);
      },
    });

    // Update lake & river underwater dinosaurs
    updateAquaticDinosaurs(this.aquatics, {
      dt,
      elapsed: this.elapsed,
      playerPos: this.playerPos,
      playerInWater: postWaterD > 0.35,
      onBitePlayer: (dmg) => {
        this.damagePlayer(dmg, 'aquatic');
      },
    });

    // 5. Update moving herbivores, wild dinosaurs, dinosaur-vs-dinosaur fights & atmosphere
    updateHerbivores(this.herbivores, dt, this.elapsed, {
      dt,
      elapsed: this.elapsed,
      obstacles: this.forest.obstacles,
      houses: this.forest.houses,
      trexPos: this.trex.root.position,
      trexChasingPlayer:
        this.trex.aiState === 'chase' ||
        this.trex.aiState === 'roar' ||
        this.trex.aiState === 'attack',
      playerPos: this.playerPos,
      playerSafe1F: this.houseFloorZone === '1f',
      onWildCarnivoreBitePlayer: (dmg) => {
        this.damagePlayer(dmg, 'carnivore');
      },
      onTrexFightStrike: (tx, tz, recoil) => {
        const res = this.trex.triggerDinoFightStrike(tx, tz, recoil);
        if (recoil) {
          this.bloodFx.spawnBurst(
            res.woundPos.x,
            res.woundPos.y,
            res.woundPos.z,
            res.severed ? 28 : 14,
            7.5,
            res.severed ? 1.2 : 0.9,
          );
        }
      },
      onFightHit: (distToPlayer, isHeavy) => {
        this.audio.playDinoFightHit(distToPlayer, isHeavy);
        if (isHeavy && distToPlayer < 45) {
          this.screenShake = Math.max(this.screenShake, (1 - distToPlayer / 45) * 0.45);
        }
      },
      onBloodBurst: (x, y, z, count, size) => {
        this.bloodFx.spawnBurst(x, y, z, count, 7.8, size);
      },
      onBloodPuddle: (x, z, radius) => {
        this.bloodFx.spawnPuddle(x, z, radius);
      },
    });

    // Grow blood puddles directly underneath downed dinosaur corpses
    this.corpsePuddleAccum += dt;
    if (this.corpsePuddleAccum >= 1.0) {
      this.corpsePuddleAccum = 0;
      for (let i = 0; i < this.herbivores.length; i++) {
        const h = this.herbivores[i];
        if (h.knockoutTimer > 0) {
          this.bloodFx.spawnPuddle(h.root.position.x, h.root.position.z, 2.0);
        }
      }
      if (this.trex.knockoutTimer > 0) {
        this.bloodFx.spawnPuddle(this.trex.root.position.x, this.trex.root.position.z, 2.95);
      }
      if (this.spinosaurus.knockoutTimer > 0) {
        this.bloodFx.spawnPuddle(this.spinosaurus.root.position.x, this.spinosaurus.root.position.z, 2.95);
      }
    }
    this.forest.updateAtmosphere(
      dt,
      this.elapsed,
      this.playerPos,
      this.missionStage === 'wait_heli' || this.missionStage === 'board_heli',
      this.heliProgress,
    );

    const trexDist = Math.hypot(
      this.trex.root.position.x - this.playerPos.x,
      this.trex.root.position.z - this.playerPos.z,
    );
    const spinoDist = Math.hypot(
      this.spinosaurus.root.position.x - this.playerPos.x,
      this.spinosaurus.root.position.z - this.playerPos.z,
    );
    const trexDanger =
      this.trex.aiState === 'chase' || this.trex.aiState === 'roar'
        ? 1.0
        : this.trex.awareness * 0.65;
    const spinoDanger =
      this.spinosaurus.aiState === 'chase' || this.spinosaurus.aiState === 'roar'
        ? 1.0
        : this.spinosaurus.awareness * 0.65;
    this.audio.update(dt, this.elapsed, Math.min(trexDist, spinoDist), Math.max(trexDanger, spinoDanger));
  }

  private beginJumpscare() {
    this.phase = 'jumpscare';
    this.jumpscareMonster = 'trex';
    this.jumpscareTimer = 0;
    this.jumpscareRedOpacity = 0.08;
    this.jumpscareBlackOpacity = 0;
    this.clearAllInputs();
    document.exitPointerLock?.();

    // Snap monster cleanly toward player for dramatic close-up jumpscare
    const dx = this.playerPos.x - this.trex.root.position.x;
    const dz = this.playerPos.z - this.trex.root.position.z;
    this.jumpscareHeading = Math.hypot(dx, dz) > 0.05 ? Math.atan2(dx, dz) : this.trex.heading;
    this.trex.heading = this.jumpscareHeading;
    this.trex.root.rotation.y = this.jumpscareHeading;

    // Eliminate GPU shadow-map rebuilds & projection churn for smooth 60fps jumpscare playback
    this.renderer.shadowMap.autoUpdate = false;
    this.flashlightRig.visible = false;
    this.syringeRig.visible = false;
    this.flashlight.visible = false;
    this.flashlightConeMesh.visible = false;
    this.flashlightFill.visible = true;
    this.flashlightFill.intensity = 5.6;
    this.showcaseLightA.visible = true;
    this.showcaseLightA.color.setHex(0xeef2f7);
    this.showcaseLightA.intensity = 118;
    this.showcaseLightB.visible = true;
    this.showcaseLightB.color.set('#b8182a');
    this.showcaseLightB.intensity = 38;
    this.camera.fov = 75;
    this.camera.updateProjectionMatrix();

    this.audio.playJumpscareSequence();
    this.emitHud();
  }

  private beginSpinoJumpscare() {
    this.phase = 'jumpscare';
    this.jumpscareMonster = 'spino';
    this.jumpscareTimer = 0;
    this.spinoRipStage = 0;
    this.jumpscareRedOpacity = 0;
    this.jumpscareBlackOpacity = 0;
    this.clearAllInputs();
    document.exitPointerLock?.();

    // Turn Spinosaurus straight toward the player
    const dx = this.playerPos.x - this.spinosaurus.root.position.x;
    const dz = this.playerPos.z - this.spinosaurus.root.position.z;
    this.jumpscareHeading =
      Math.hypot(dx, dz) > 0.05 ? Math.atan2(dx, dz) : this.spinosaurus.heading;
    this.spinosaurus.heading = this.jumpscareHeading;
    this.spinosaurus.root.rotation.y = this.jumpscareHeading;
    this.spinosaurus.root.rotation.z = 0;

    // Smooth 60fps dramatic green-lime snout key + deep purple-indigo fog matching File__0__1798275817_f4819b6f.mp4!
    this.renderer.shadowMap.autoUpdate = false;
    this.flashlightRig.visible = false;
    this.syringeRig.visible = false;
    this.flashlight.visible = false;
    this.flashlightConeMesh.visible = false;
    this.flashlightFill.visible = true;
    this.flashlightFill.intensity = 6.4;
    this.showcaseLightA.visible = true;
    this.showcaseLightA.color.setHex(0xc8ff8a);
    this.showcaseLightA.intensity = 230;
    this.showcaseLightB.visible = true;
    this.showcaseLightB.color.setHex(0x634499);
    this.showcaseLightB.intensity = 62;
    (this.scene.background as THREE.Color).setHex(0x1b152c);
    (this.scene.fog as THREE.FogExp2).color.setHex(0x1b152c);
    (this.scene.fog as THREE.FogExp2).density = 0.048;
    this.camera.fov = 76;
    this.camera.updateProjectionMatrix();

    this.audio.playSpinoJumpscareSequence();
    this.emitHud();
  }

  private updateSpinoJumpscare(dt: number) {
    const duration = 4.1;
    this.jumpscareTimer += Math.min(dt, 0.034);
    const p = Math.min(1, this.jumpscareTimer / duration);

    this.spinosaurus.updateJumpscare(p, this.elapsed);
    this.spinosaurus.getHeadWorldPosition(this._tmpHead);
    this.spinosaurus.getMouthWorldPosition(this._tmpVec);

    const dirX = Math.sin(this.jumpscareHeading);
    const dirZ = Math.cos(this.jumpscareHeading);
    const rightX = -dirZ;
    const rightZ = dirX;

    // Exact 3-stage pacing from File__0__1798275817_f4819b6f.mp4:
    // 1) 0.00 -> 0.34: Rushes up fast from dark purple mist with roaring wide mouth
    // 2) 0.34 -> 0.72: Low-angle close-up UNDER the upturned green-lit snout (nostrils top, tooth arc, tongue bottom, eye upper-left!)
    // 3) 0.72 -> 1.00: Lunges straight over the camera swallowing whole into darkness
    const rushIn = THREE.MathUtils.smoothstep(p, 0.0, 0.34);
    const closeHold =
      THREE.MathUtils.smoothstep(p, 0.28, 0.44) * (1 - THREE.MathUtils.smoothstep(p, 0.72, 0.88));
    const swallowDrive = THREE.MathUtils.smoothstep(p, 0.7, 0.94);

    // Measured from headPivot so snout tip (z≈3.25) never clips camera during the close-up!
    const distFromHead = THREE.MathUtils.lerp(
      THREE.MathUtils.lerp(7.6, 4.15, rushIn),
      1.15,
      swallowDrive,
    );
    // Offset slightly viewer-right & low so upturned snout fills top-center and left yellow eye peeks upper-left!
    const sideShift = closeHold * 0.42 * (1 - swallowDrive);
    const camYOffset = THREE.MathUtils.lerp(-0.95, -0.58, rushIn) + swallowDrive * 0.52;

    const camX = this._tmpHead.x + dirX * distFromHead + rightX * sideShift;
    const camZ = this._tmpHead.z + dirZ * distFromHead + rightZ * sideShift;
    const camY = this._tmpHead.y + camYOffset;

    if (this.spinoRipStage === 0 && p >= 0.8) {
      this.spinoRipStage = 1;
      this.showcaseLightB.color.setHex(0x7c0814);
      this.showcaseLightB.intensity = 30;
      this.bloodFx.spawnBurst(
        this._tmpVec.x + dirX * 0.5,
        this._tmpVec.y,
        this._tmpVec.z + dirZ * 0.5,
        20,
        6.2,
        0.9,
      );
    }

    const targetFov = 70 + rushIn * 8 + swallowDrive * 28;
    if (Math.abs(this.camera.fov - targetFov) > 0.25) {
      this.camera.fov = targetFov;
      this.camera.updateProjectionMatrix();
    }

    // Subtle rushing blur-shake -> rapid roaring tremble -> dark swallow
    const shakeAmp =
      (0.11 * (1 - rushIn * 0.35) + 0.095 * closeHold + 0.08 * swallowDrive) *
      (1 - THREE.MathUtils.smoothstep(p, 0.88, 1.0));
    const sx = Math.sin(this.elapsed * 58) * shakeAmp;
    const sy = Math.cos(this.elapsed * 66) * shakeAmp;
    this.camera.position.set(camX + sx, camY + sy, camZ);

    // Look slightly UP at the open mouth & underside of snout (exact video framing!)
    this._move.lerpVectors(this._tmpVec, this._tmpHead, 0.22 + swallowDrive * 0.65);
    this._move.y += 0.22 * closeHold;
    this.camera.lookAt(this._move);
    this.camera.rotateZ(-0.14 * closeHold + Math.sin(this.elapsed * 49) * 0.045 * closeHold);

    // Lime-green key directly above the upper snout ridge & nostrils (matching video 00:02–00:03!)
    const flicker = 0.9 + Math.sin(this.elapsed * 44) * 0.1;
    this.showcaseLightA.position.set(
      this._tmpVec.x + dirX * 1.45 + rightX * 0.25,
      this._tmpVec.y + 1.15,
      this._tmpVec.z + dirZ * 1.45 + rightZ * 0.25,
    );
    this.showcaseLightA.target.position.copy(this._tmpVec);
    this.showcaseLightA.intensity = 230 * flicker * (1 - swallowDrive * 0.8);
    // Soft indigo-purple mist backlight
    this.showcaseLightB.position.set(
      this._tmpHead.x - rightX * 2.2,
      this._tmpHead.y + 0.6,
      this._tmpHead.z - rightZ * 2.2,
    );

    this.forest.updateAtmosphere(
      dt * 0.2,
      this.elapsed,
      this.camera.position,
      false,
      this.heliProgress,
    );

    if (p >= 1) {
      this.phase = 'caught';
      this.showcaseLightA.visible = false;
      this.showcaseLightB.visible = false;
      this.flashlightFill.intensity = 5.2;
      (this.scene.background as THREE.Color).setHex(0x020407);
      (this.scene.fog as THREE.FogExp2).color.setHex(0x020407);
      (this.scene.fog as THREE.FogExp2).density = 0.0365;
      this.camera.fov = 72;
      this.camera.updateProjectionMatrix();
      this.emitHud();
    }
  }

  private updateJumpscare(dt: number) {
    if (this.jumpscareMonster === 'spino') {
      this.updateSpinoJumpscare(dt);
      return;
    }

    const duration = 3.85;
    this.jumpscareTimer += Math.min(dt, 0.034);
    const p = Math.min(1, this.jumpscareTimer / duration);

    // Animate monster through Niloticus-style rear-up & forward tendril devour
    this.trex.update({
      dt,
      elapsed: this.elapsed,
      playerPos: this.playerPos,
      playerCrouching: false,
      playerFlashlightOn: true,
      playerLookDir: this._fwd,
      playerNoise: 1,
      playerNoiseOrigin: this.playerPos,
      obstacles: this.forest.obstacles,
      jumpscareProgress: p,
      onFootstep: () => {},
      onRoar: () => {},
      onDamagePlayer: () => {},
      onCatchPlayer: () => {},
    });

    this.trex.getHeadWorldPosition(this._tmpHead);
    this.trex.getMouthWorldPosition(this._tmpVec);

    // Frame monster cleanly in front of lens (~6.25m -> ~4.2m) so 24 tendrils whip forward cleanly
    // without clipping into skull geometry or spiking fragment overdraw!
    const dirX = Math.sin(this.jumpscareHeading);
    const dirZ = Math.cos(this.jumpscareHeading);
    const rearPhase = THREE.MathUtils.smoothstep(p, 0.16, 0.45) * (1 - THREE.MathUtils.smoothstep(p, 0.46, 0.62));
    const lungePhase = THREE.MathUtils.smoothstep(p, 0.46, 0.78);

    const camDist = 6.2 + rearPhase * 0.45 - lungePhase * 2.0;
    const camX = this.trex.root.position.x + dirX * camDist;
    const camZ = this.trex.root.position.z + dirZ * camDist;
    const groundY = groundHeightAt(camX, camZ);
    const targetCamY = THREE.MathUtils.lerp(
      this.trex.root.position.y + 2.65 + rearPhase * 0.42,
      this._tmpVec.y - 0.05,
      lungePhase,
    );
    const camY = Math.max(groundY + 0.65, targetCamY);

    // Smooth deterministic high-frequency tremor (zero frame stutter)
    const shakeStrength =
      (p < 0.2 ? 0.11 : p < 0.46 ? 0.04 : 0.16) * (1 - THREE.MathUtils.smoothstep(p, 0.84, 1.0));
    const sx = Math.sin(this.elapsed * 47) * shakeStrength;
    const sy = Math.cos(this.elapsed * 53) * shakeStrength;
    this.camera.position.set(camX + sx, camY + sy, camZ);

    this._move.lerpVectors(this._tmpHead, this._tmpVec, lungePhase * 0.82);
    this.camera.lookAt(this._move);

    this.showcaseLightA.position.set(camX + dirZ * 2.4, camY + 2.2, camZ - dirX * 2.4);
    this.showcaseLightA.target.position.copy(this._tmpHead);
    this.showcaseLightB.position.set(camX + dirX * 0.5, camY - 0.15, camZ + dirZ * 0.5);

    this.forest.updateAtmosphere(
      dt * 0.3,
      this.elapsed,
      this.camera.position,
      false,
      this.heliProgress,
    );

    if (p >= 1) {
      this.phase = 'caught';
      this.showcaseLightA.visible = false;
      this.showcaseLightB.visible = false;
      this.flashlightFill.intensity = 5.2;
      this.camera.fov = 72;
      this.camera.updateProjectionMatrix();
      this.emitHud();
    }
  }

  private updateBloodExtraction(dt: number) {
    // Find nearest uncollected sample herbivore inside generous interaction radius (+1.5m leash while extracting)
    let nearest: HerbivoreInstance | null = null;
    let bestD = Infinity;
    for (const h of this.herbivores) {
      h.beingSampled = false;
      if (!h.isSampleTarget || h.collected) continue;
      const d = Math.hypot(h.position.x - this.playerPos.x, h.position.z - this.playerPos.z);
      const effectiveR =
        this.activeHerbivore === h && this.syringeProgress > 0
          ? h.interactRadius + 1.6
          : h.interactRadius;
      if (d <= effectiveR && d < bestD) {
        bestD = d;
        nearest = h;
      }
    }
    this.activeHerbivore = nearest;

    const holdingE = this.keys.has('KeyE') || this.virtualInteract;
    if (nearest && holdingE) {
      nearest.beingSampled = true;
      this.syringeProgress = Math.min(1, this.syringeProgress + dt / GAME_CONFIG.EXTRACT_DURATION);
      this.syringeTickAccum += dt;
      if (this.syringeTickAccum >= 0.28) {
        this.syringeTickAccum = 0;
        this.audio.playSyringeTick(this.syringeProgress);
        // Gentle needle noise can alert nearby T-Rex!
        this.playerNoise = Math.max(this.playerNoise, 0.34);
        this.lastNoiseOrigin.copy(this.playerPos);
      }

      if (this.syringeProgress >= 1) {
        nearest.collected = true;
        nearest.beingSampled = false;
        nearest.startledTimer = 4.5;
        this.samplesCollected += 1;
        this.syringeProgress = 0;
        this.audio.playSampleComplete();
        this.trex.notifyNoise(this.playerPos, 0.62);
        if (this.samplesCollected >= GAME_CONFIG.REQUIRED_SAMPLES && this.missionStage === 'collect') {
          this.missionStage = 'signal';
        }
      }
    } else {
      this.syringeProgress = Math.max(0, this.syringeProgress - dt * 1.4);
    }

    // Smoothly slide syringe viewmodel up into view when near herbivore or extracting
    const wantRaise = nearest ? 1 : 0;
    this.syringeRaise = THREE.MathUtils.damp(this.syringeRaise, wantRaise, 8.5, dt);
    const pushIn = this.syringeProgress * 0.08;
    this.syringeRig.position.set(
      -0.24 + this.syringeRaise * 0.06,
      THREE.MathUtils.lerp(-0.66, -0.24, this.syringeRaise),
      -0.46 - pushIn,
    );
    // Blood column fills visually from needle tip toward plunger!
    const fill = Math.max(0.02, this.syringeProgress);
    this.syringeBloodMesh.scale.z = fill;
    this.syringePlunger.position.z = -0.07 + fill * 0.16;
  }

  private getRelativeAngle(targetX: number, targetZ: number): number {
    const dx = targetX - this.playerPos.x;
    const dz = targetZ - this.playerPos.z;
    const worldAngle = Math.atan2(dx, dz);
    // Player forward is (-sin(yaw), -cos(yaw)) -> atan2 = yaw + PI
    const lookAngle = this.playerYaw + Math.PI;
    let rel = lookAngle - worldAngle;
    while (rel > Math.PI) rel -= Math.PI * 2;
    while (rel < -Math.PI) rel += Math.PI * 2;
    return rel;
  }

  private emitHud() {
    const trexDist = Math.hypot(
      this.trex.root.position.x - this.playerPos.x,
      this.trex.root.position.z - this.playerPos.z,
    );
    const trexDirAngle = this.getRelativeAngle(this.trex.root.position.x, this.trex.root.position.z);
    const spinoDist = Math.hypot(
      this.spinosaurus.root.position.x - this.playerPos.x,
      this.spinosaurus.root.position.z - this.playerPos.z,
    );

    // Interaction prompt priority
    let interactionKind: InteractionKind = 'none';
    let interactionLabel = '';
    let interactionProgress = 0;

    if (this.activeHerbivore) {
      interactionKind = 'blood';
      interactionLabel = `[E] 꾹 눌러 ${this.activeHerbivore.labelKo} 혈액 채취`;
      interactionProgress = this.syringeProgress;
    } else if (this.missionStage === 'signal') {
      const d = Math.hypot(
        this.playerPos.x - this.forest.radioTerminalPos.x,
        this.playerPos.z - this.forest.radioTerminalPos.z,
      );
      if (d < 4.5) {
        interactionKind = 'signal';
        interactionLabel = '[E] 구조 신호 발신';
      }
    } else if (this.missionStage === 'board_heli') {
      const d = Math.hypot(
        this.playerPos.x - this.forest.helipadPos.x,
        this.playerPos.z - this.forest.helipadPos.z,
      );
      if (d < 7.2) {
        interactionKind = 'helicopter';
        interactionLabel = '[E] 구조 헬기 탑승';
      }
    }

    // Compass target guidance
    let targetX = this.forest.radioTerminalPos.x;
    let targetZ = this.forest.radioTerminalPos.z;
    let targetLabel = '무선 송신탑';
    if (this.missionStage === 'collect') {
      let best = Infinity;
      for (const h of this.herbivores) {
        if (!h.isSampleTarget || h.collected) continue;
        const d = Math.hypot(h.position.x - this.playerPos.x, h.position.z - this.playerPos.z);
        if (d < best) {
          best = d;
          targetX = h.position.x;
          targetZ = h.position.z;
          targetLabel = `${h.labelKo} 신호`;
        }
      }
    } else if (this.missionStage === 'wait_heli' || this.missionStage === 'board_heli') {
      targetX = this.forest.helipadPos.x;
      targetZ = this.forest.helipadPos.z;
      targetLabel = this.missionStage === 'board_heli' ? '착륙한 헬기' : '헬기 착륙장';
    }

    const crouching =
      this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') || this.virtualCrouch;
    const moving =
      this.keys.has('KeyW') ||
      this.keys.has('KeyA') ||
      this.keys.has('KeyS') ||
      this.keys.has('KeyD') ||
      this.virtualMove.up ||
      this.virtualMove.down ||
      this.virtualMove.left ||
      this.virtualMove.right;
    const sprinting = moving && this.sprintToggle && !crouching && !this.exhausted && this.exhaustTimer <= 0;

    this.onHudUpdate({
      phase: this.phase,
      pointerLocked: this.pointerLocked,
      mobileMode: this.mobileMode,
      deviceClass: this.deviceProfile.deviceClass,
      deviceLabel: this.deviceProfile.labelKo,
      missionStage: this.missionStage,
      samplesCollected: this.samplesCollected,
      samplesRequired: GAME_CONFIG.REQUIRED_SAMPLES,
      heliEta: this.heliTimer,
      stamina: this.stamina,
      exhausted: this.exhausted,
      exhaustTimer: this.exhaustTimer,
      playerHp: this.playerHp,
      playerMaxHp: GAME_CONFIG.PLAYER_MAX_HP,
      damageFlash: this.damageFlash,
      deathCause: this.deathCause,
      inWater: this.inWater,
      posture: sprinting ? 'sprint' : crouching ? 'crouch' : 'stand',
      flashlightOn: this.flashlightOn,
      playerNoise: this.playerNoise,
      micEnabled: this.audio.micEnabled,
      micSupported: this.audio.micSupported,
      micError: this.audio.micError,
      micLevel: this.audio.micLevel,
      micSensitivity: this.audio.micSensitivity,
      trexState: this.trex.aiState,
      trexAwareness: this.trex.awareness,
      trexDistance: trexDist,
      trexDirectionAngle: trexDirAngle,
      trexInSight: this.trex.inSight,
      spinoState: this.spinosaurus.aiState,
      spinoAwareness: this.spinosaurus.awareness,
      spinoDistance: spinoDist,
      interactionKind,
      interactionLabel,
      interactionProgress,
      targetDistance: Math.hypot(targetX - this.playerPos.x, targetZ - this.playerPos.z),
      targetAngle: this.getRelativeAngle(targetX, targetZ),
      targetLabel,
      lightningFlash: this.lightningFlash,
      roarBannerTimer: 0,
      jumpscareRedOpacity: this.jumpscareRedOpacity,
      jumpscareBlackOpacity: this.jumpscareBlackOpacity,
      houseFloorZone: this.houseFloorZone,
    });
  }

  public dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.frameId);
    window.clearTimeout(this.frameId);
    window.removeEventListener('resize', this.handleResize);
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('blur', this.handleWindowBlur);
    document.removeEventListener('pointerlockchange', this.handlePointerLockChange);
    document.removeEventListener('mousemove', this.handleMouseMove);
    this.renderer.domElement.removeEventListener('click', this.handleCanvasClick);
    this.renderer.domElement.removeEventListener('touchstart', this.handleTouchStart);
    this.renderer.domElement.removeEventListener('touchmove', this.handleTouchMove);
    this.renderer.domElement.removeEventListener('touchend', this.handleTouchEnd);
    this.renderer.domElement.removeEventListener('touchcancel', this.handleTouchEnd);
    this.renderer.domElement.removeEventListener('webglcontextlost', this.handleContextLost);

    this.audio.dispose();
    this.trex.dispose();
    this.spinosaurus.dispose();
    this.disposeAquatics();
    this.forest.dispose();
    this.disposeHerbivores();
    this.bloodFx.dispose();
    this.disposables.forEach((d) => d.dispose());
    this.renderer.dispose();
    if (this.renderer.domElement.parentNode === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
