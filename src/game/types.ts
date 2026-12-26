import type { DeviceClass } from './deviceProfile';

export type GamePhase =
  | 'title'
  | 'playing'
  | 'paused'
  | 'jumpscare'
  | 'caught'
  | 'escaped';

export type TrexAIState =
  | 'patrol'
  | 'suspicious'
  | 'investigate'
  | 'roar'
  | 'chase'
  | 'search'
  | 'attack';

export type PostureState = 'stand' | 'crouch' | 'sprint';

export type MissionStage = 'collect' | 'signal' | 'wait_heli' | 'board_heli';

export type InteractionKind = 'none' | 'blood' | 'signal' | 'helicopter';

export type HouseFloorZone = 'outside' | '1f' | '2f';

export type DeathCause = 'none' | 'trex' | 'spino' | 'aquatic' | 'carnivore';

export interface HouseSpec {
  id: number;
  labelKo: string;
  x: number;
  z: number;
  yaw: number;
  floors: 1 | 2;
}

export type HerbivoreSpecies =
  | 'brachiosaurus'
  | 'triceratops'
  | 'parasaurolophus'
  | 'therizinosaurus'
  | 'pachycephalosaurus';
export type WildDinoSpecies =
  | 'stegosaurus'
  | 'ankylosaurus'
  | 'allosaurus'
  | 'raptor'
  | 'carnotaurus'
  | 'giganotosaurus'
  | 'dilophosaurus'
  | 'baryonyx';
export type DinoSpecies = HerbivoreSpecies | WildDinoSpecies;

export interface HudSnapshot {
  phase: GamePhase;
  pointerLocked: boolean;
  mobileMode: boolean;
  deviceClass: DeviceClass;
  deviceLabel: string;
  missionStage: MissionStage;
  samplesCollected: number;
  samplesRequired: number;
  heliEta: number; // seconds until helicopter lands
  stamina: number; // 0..1
  exhausted: boolean;
  exhaustTimer: number; // seconds remaining before stamina begins recovering
  posture: PostureState;
  flashlightOn: boolean;
  // Stealth & audio
  playerNoise: number; // 0..1 combined game noise
  micEnabled: boolean;
  micSupported: boolean;
  micError: string | null;
  micLevel: number; // 0..1 raw mic level
  micSensitivity: number; // 0.5..4.0
  // T-Rex awareness & proximity
  trexState: TrexAIState;
  trexAwareness: number; // 0..1
  trexDistance: number;
  trexDirectionAngle: number; // radians relative to player look forward (0 = ahead, + = right)
  trexInSight: boolean;
  // Spinosaurus awareness & proximity
  spinoState: TrexAIState;
  spinoAwareness: number; // 0..1
  spinoDistance: number;
  // Interaction prompt
  interactionKind: InteractionKind;
  interactionLabel: string;
  interactionProgress: number; // 0..1
  // Compass target direction
  targetDistance: number;
  targetAngle: number; // radians relative to player forward
  targetLabel: string;
  // Atmospheric feedback
  lightningFlash: number; // 0..1
  roarBannerTimer: number;
  jumpscareRedOpacity: number; // 0..1 crimson blood flood
  jumpscareBlackOpacity: number; // 0..1 final blackout
  houseFloorZone: HouseFloorZone;
  // Health & Monster ecosystem HUD
  playerHp: number;
  playerMaxHp: number;
  damageFlash: number; // 0..1 red hit flash
  deathCause: DeathCause;
  inWater: boolean;
}

export const HOUSE_SPECS: readonly HouseSpec[] = [
  { id: 1, labelKo: '북서쪽 2층 주택', x: -44, z: -24, yaw: 0.65, floors: 2 },
  { id: 2, labelKo: '남동쪽 2층 주택', x: 68, z: 34, yaw: -2.25, floors: 2 },
  { id: 3, labelKo: '남쪽 1층 안전 주택', x: -18, z: 68, yaw: 2.75, floors: 1 },
] as const;

export const GAME_CONFIG = {
  WORLD_RADIUS: 245,
  TERRAIN_RADIUS: 335,
  WATER_LEVEL: -1.4,
  HELIPAD_X: 22,
  HELIPAD_Z: -26,
  PLAYER_START_X: 0,
  PLAYER_START_Z: 0,
  PLAYER_EYE_STAND: 1.72,
  PLAYER_EYE_CROUCH: 1.02,
  PLAYER_RADIUS: 0.48,
  PLAYER_MAX_HP: 100,
  WALK_SPEED: 4.8,
  CROUCH_SPEED: 2.35,
  SPRINT_SPEED: 9.0,
  JUMP_VELOCITY: 8.3,
  GRAVITY: 19.5,
  STAMINA_DRAIN: 0.075, // ~13.3 seconds continuous sprint
  STAMINA_RECOVER: 0.11, // gradual recovery (~4.5s to 50%, ~9s to 100%)
  STAMINA_EXHAUST_LOCKOUT: 3.0, // 3 full seconds of panting walk with zero stamina regen!
  STAMINA_EXHAUST_RECOVERY: 0.5, // can sprint again once stamina reaches 50%
  REQUIRED_SAMPLES: 4,
  EXTRACT_DURATION: 2.5, // seconds holding E
  HELI_ARRIVAL_TIME: 38, // seconds after distress signal
  // Blind T-Rex stats & perception (600 HP, 40 dmg, slow in water!)
  TREX_MAX_HP: 600,
  TREX_DAMAGE: 40,
  TREX_BASE_VISION_RANGE: 0,
  TREX_FLASHLIGHT_VISION_BONUS: 0,
  TREX_CROUCH_VISION_MULT: 0,
  TREX_VISION_HALF_ANGLE: 0,
  TREX_CLOSE_SENSE_RADIUS: 8.5, // unconditionally detects anything nearby even if crouching!
  TREX_AGGRO_BREAK_DISTANCE: 34, // escape far away & crouch quietly to drop aggro
  TREX_MAX_HEARING_RADIUS: 90,
  TREX_PATROL_SPEED: 4.8,
  TREX_INVESTIGATE_SPEED: 6.3,
  TREX_CHASE_SPEED: 8.3,
  TREX_CATCH_DISTANCE: 3.6,
  // Colorful Exposed-Rib Spinosaurus stats (500 HP, 30 dmg, long reach & detection cone!)
  SPINO_MAX_HP: 500,
  SPINO_DAMAGE: 30,
  SPINO_LAND_SPEED: 8.1,
  SPINO_WATER_SPEED: 10.6,
  SPINO_ATTACK_REACH: 7.4,
  SPINO_BREACH_REACH: 7.8,
  SPINO_VISION_RANGE: 36,
  SPINO_CROUCH_VISION_RANGE: 16,
  SPINO_VISION_HALF_ANGLE: 0.95,
  SPINO_CLOSE_SENSE_RADIUS: 10.5,
  SPINO_MAX_HEARING_RADIUS: 62,
  SPINO_AGGRO_BREAK_DISTANCE: 42,
  AQUATIC_DAMAGE: 18,
} as const;
