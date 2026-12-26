/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Compass,
  Flashlight,
  FlashlightOff,
  Heart,
  Mic,
  MicOff,
  Pause,
  Play,
  Radio,
  RotateCcw,
  Smartphone,
  Syringe,
  Volume2,
} from 'lucide-react';
import { HorrorGameEngine } from './game/engine';
import { GAME_CONFIG, HudSnapshot, TrexAIState } from './game/types';

const INITIAL_HUD: HudSnapshot = {
  phase: 'title',
  pointerLocked: false,
  mobileMode: false,
  deviceClass: 'desktop',
  deviceLabel: '데스크톱 컴퓨터',
  missionStage: 'collect',
  samplesCollected: 0,
  samplesRequired: GAME_CONFIG.REQUIRED_SAMPLES,
  heliEta: 0,
  stamina: 1,
  exhausted: false,
  exhaustTimer: 0,
  playerHp: GAME_CONFIG.PLAYER_MAX_HP,
  playerMaxHp: GAME_CONFIG.PLAYER_MAX_HP,
  damageFlash: 0,
  deathCause: 'none',
  inWater: false,
  posture: 'stand',
  flashlightOn: true,
  playerNoise: 0,
  micEnabled: false,
  micSupported: true,
  micError: null,
  micLevel: 0,
  micSensitivity: 2.1,
  trexState: 'patrol',
  trexAwareness: 0,
  trexDistance: 70,
  trexDirectionAngle: 0,
  trexInSight: false,
  spinoState: 'patrol',
  spinoAwareness: 0,
  spinoDistance: 90,
  interactionKind: 'none',
  interactionLabel: '',
  interactionProgress: 0,
  targetDistance: 40,
  targetAngle: 0,
  targetLabel: '초식공룡 신호',
  lightningFlash: 0,
  roarBannerTimer: 0,
  jumpscareRedOpacity: 0,
  jumpscareBlackOpacity: 0,
  houseFloorZone: 'outside',
};

function getAlertMeta(state: TrexAIState) {
  switch (state) {
    case 'chase':
    case 'attack':
      return { label: '추적 중!', color: 'text-red-400', bar: 'bg-red-500' };
    case 'roar':
      return { label: '발각!', color: 'text-red-400', bar: 'bg-red-500' };
    case 'investigate':
    case 'search':
      return { label: '수색 중', color: 'text-amber-300', bar: 'bg-amber-400' };
    case 'suspicious':
      return { label: '경계', color: 'text-yellow-300', bar: 'bg-yellow-400' };
    default:
      return { label: '안전', color: 'text-lime-300', bar: 'bg-lime-400' };
  }
}

export default function App() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<HorrorGameEngine | null>(null);
  const lastCenterTapRef = useRef<number>(0);
  const [hud, setHud] = useState<HudSnapshot>(INITIAL_HUD);
  const [activeDir, setActiveDir] = useState<Record<'up' | 'down' | 'left' | 'right', boolean>>({
    up: false,
    down: false,
    left: false,
    right: false,
  });

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;
    const engine = new HorrorGameEngine(container, (snap) => {
      setHud(snap);
    });
    engineRef.current = engine;
    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  const alertMeta = getAlertMeta(hud.trexState);
  const spinoAlertMeta = getAlertMeta(hud.spinoState);
  const isTrexDanger =
    hud.trexState === 'chase' || hud.trexState === 'roar' || hud.trexState === 'attack';
  const isSpinoDanger =
    hud.spinoState === 'chase' || hud.spinoState === 'roar' || hud.spinoState === 'attack';
  const isDanger = isTrexDanger || isSpinoDanger;
  const closestThreat = Math.min(hud.trexDistance, hud.spinoDistance);
  const dangerOpacity =
    hud.phase === 'playing'
      ? Math.min(0.95, isDanger ? 0.85 : Math.max(0, (1 - closestThreat / 34) * 0.55))
      : 0;

  const postureText =
    hud.posture === 'sprint' ? '질주' : hud.posture === 'crouch' ? '웅크림 (은신)' : '서 있음';

  const resetActiveDirs = () =>
    setActiveDir({ up: false, down: false, left: false, right: false });

  const handleStart = () => {
    resetActiveDirs();
    engineRef.current?.startGame();
  };
  const handleResume = () => engineRef.current?.resumeGame();
  const handlePause = () => {
    resetActiveDirs();
    engineRef.current?.pauseGame();
  };
  const handleToggleMic = () => void engineRef.current?.toggleMicrophone();
  const handleToggleMobile = () => {
    resetActiveDirs();
    engineRef.current?.toggleMobileMode();
  };
  const handleSensitivity = (val: number) => engineRef.current?.setMicSensitivity(val);

  const bindDirHandlers = (dir: 'up' | 'down' | 'left' | 'right') => ({
    onPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => {
      e.preventDefault();
      e.stopPropagation();
      e.currentTarget.setPointerCapture?.(e.pointerId);
      setActiveDir((prev) => ({ ...prev, [dir]: true }));
      engineRef.current?.setVirtualMove(dir, true);
    },
    onPointerUp: (e: React.PointerEvent<HTMLButtonElement>) => {
      e.preventDefault();
      setActiveDir((prev) => ({ ...prev, [dir]: false }));
      engineRef.current?.setVirtualMove(dir, false);
    },
    onPointerCancel: () => {
      setActiveDir((prev) => ({ ...prev, [dir]: false }));
      engineRef.current?.setVirtualMove(dir, false);
    },
    onLostPointerCapture: () => {
      setActiveDir((prev) => ({ ...prev, [dir]: false }));
      engineRef.current?.setVirtualMove(dir, false);
    },
    onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
  });

  // Circular SVG ring math for blood extraction progress
  const ringR = 26;
  const ringC = 2 * Math.PI * ringR;
  const ringOffset = ringC * (1 - hud.interactionProgress);

  return (
    <div className="relative w-full h-screen overflow-hidden bg-[#040709]">
      {/* Dedicated isolated WebGL canvas container */}
      <div ref={mountRef} className="absolute inset-0 w-full h-full touch-none" />

      {/* Subtle lightning flash & horror vignettes (compositor-only, no backdrop-filter) */}
      <div
        className="pointer-events-none absolute inset-0 bg-sky-100 transition-opacity duration-75"
        style={{ opacity: hud.lightningFlash * 0.22 }}
      />
      <div className="pointer-events-none absolute inset-0 analog-scanlines opacity-55" />
      <div className="pointer-events-none absolute inset-0 horror-vignette" />
      <div
        className="pointer-events-none absolute inset-0 danger-vignette transition-opacity duration-200"
        style={{ opacity: dangerOpacity }}
      />
      <div
        className="pointer-events-none absolute inset-0 bg-red-700 transition-opacity duration-75"
        style={{ opacity: hud.phase === 'playing' ? hud.damageFlash * 0.55 : 0 }}
      />

      {/* ==================== JUMPSCARE BLOOD FLOOD & BLACKOUT ==================== */}
      {hud.phase === 'jumpscare' && (
        <>
          <div
            className={`pointer-events-none absolute inset-0 z-10 bg-[#5e0408] ${
              hud.deathCause === 'spino'
                ? 'spino-jumpscare-blood-overlay'
                : 'jumpscare-blood-overlay'
            }`}
          />
          <div
            className={`pointer-events-none absolute inset-0 z-20 bg-black ${
              hud.deathCause === 'spino'
                ? 'spino-jumpscare-black-overlay'
                : 'jumpscare-black-overlay'
            }`}
          />
        </>
      )}

      {/* ==================== TITLE SCREEN (Live T-Rex Showcase!) ==================== */}
      {hud.phase === 'title' && (
        <div className="relative z-10 flex h-full w-full flex-col justify-between p-6 sm:p-8 md:p-12 pointer-events-none">
          {/* Bottom-weighted gradient scrim leaves center T-Rex 100% unobstructed */}
          <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/85 via-black/15 to-black/35" />

          <div className="relative z-10 max-w-xl">
            <p className="text-xs tracking-wider text-lime-300/90 font-medium mb-2">
              1인칭 공포 생존 · 자동 최적화 ({hud.deviceLabel})
            </p>
            <h1 className="font-display text-4xl sm:text-5xl md:text-6xl font-bold tracking-tight text-white leading-none">
              parasite dionosaur
            </h1>
          </div>

          <div className="relative z-10 flex flex-col gap-4 sm:gap-5 max-w-2xl pointer-events-auto">
            <p className="text-sm md:text-base text-slate-200/90 leading-relaxed max-w-xl">
              어두운 폭우 속, 초식공룡 4마리의 혈액을 주사기로 채취해 무전탑으로 구조 신호를 보내세요.
              강과 호수의 수중 공룡과 스피노사우루스, 눈이 먼 하얀 괴물을 피해 울타리와 바위를 뛰어넘고
              숲속 주택이나 웅크리기로 살아남으세요.
            </p>

            <div className="flex flex-wrap items-center gap-3">
              <button
                onClick={handleStart}
                className="flex items-center gap-2.5 bg-[#8bc330] hover:bg-[#9ed63c] text-[#091003] font-bold text-sm md:text-base px-7 py-3 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <Play className="w-4 h-4 fill-current" />
                게임 시작
              </button>

              <button
                onClick={handleToggleMic}
                className={`flex items-center gap-2 px-5 py-3 rounded-lg text-sm font-semibold border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  hud.micEnabled
                    ? 'bg-emerald-950/90 border-emerald-400/60 text-emerald-200 hover:bg-emerald-900/90'
                    : 'bg-black/75 border-white/20 text-slate-200 hover:bg-black/90'
                }`}
              >
                {hud.micEnabled ? <Mic className="w-4 h-4" /> : <MicOff className="w-4 h-4" />}
                {hud.micEnabled ? '마이크 켜짐' : '마이크 켜기'}
              </button>

              <button
                onClick={handleToggleMobile}
                className={`flex items-center gap-2 px-5 py-3 rounded-lg text-sm font-semibold border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  hud.mobileMode
                    ? 'bg-sky-950/90 border-sky-400/60 text-sky-200 hover:bg-sky-900/90'
                    : 'bg-black/75 border-white/20 text-slate-200 hover:bg-black/90'
                }`}
              >
                <Smartphone className="w-4 h-4" />
                {hud.mobileMode ? '모바일 켜짐' : '모바일 기능'}
              </button>
            </div>

            {hud.micError && (
              <p className="text-xs text-amber-300">{hud.micError}</p>
            )}

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-300/85 pt-2 border-t border-white/15">
              <span>{hud.mobileMode ? '십자가 패드 이동 (중앙 더블클릭 웅크리기)' : 'WASD 이동'}</span>
              <span aria-hidden="true">·</span>
              <span>Caps Lock 달리기</span>
              <span aria-hidden="true">·</span>
              <span>Shift 웅크리기</span>
              <span aria-hidden="true">·</span>
              <span>Space 점프</span>
              <span aria-hidden="true">·</span>
              <span>E 채취 / 신호 / 탑승</span>
              <span aria-hidden="true">·</span>
              <span>F 손전등</span>
              <span aria-hidden="true">·</span>
              <span>M 마이크</span>
            </div>
          </div>
        </div>
      )}

      {/* ==================== ACTIVE IN-GAME HUD ==================== */}
      {hud.phase === 'playing' && (
        <div className="pointer-events-none relative z-10 h-full w-full">
          {/* Top-Left: Objective & Compass Direction */}
          <div className="absolute top-4 left-4 sm:top-5 sm:left-5 flex flex-col gap-2 bg-black/65 border border-white/12 rounded-lg px-3.5 py-2.5 sm:px-4 sm:py-3 min-w-[205px] sm:min-w-[230px]">
            <div className="flex items-center justify-between gap-4">
              <span className="flex items-center gap-1.5 text-xs text-slate-300">
                {hud.missionStage === 'collect' ? (
                  <Syringe className="w-3.5 h-3.5 text-teal-300" />
                ) : (
                  <Radio className="w-3.5 h-3.5 text-amber-300" />
                )}
                {hud.missionStage === 'collect'
                  ? '혈액 샘플 채취'
                  : hud.missionStage === 'signal'
                    ? '무선 송신탑으로 이동'
                    : hud.missionStage === 'wait_heli'
                      ? '헬기 도착 대기'
                      : '헬기에 탑승하세요!'}
              </span>
              <span className="font-mono-tech text-sm font-semibold text-white">
                {hud.missionStage === 'wait_heli'
                  ? `${Math.ceil(hud.heliEta)}초`
                  : `${hud.samplesCollected}/${hud.samplesRequired}`}
              </span>
            </div>

            <div className="flex items-center gap-2 text-xs text-slate-200 border-t border-white/10 pt-2">
              <Compass
                className="w-4 h-4 text-teal-300 shrink-0"
                style={{ transform: `rotate(${(-hud.targetAngle * 180) / Math.PI}deg)` }}
              />
              <span className="truncate">{hud.targetLabel}</span>
              <span className="ml-auto font-mono-tech text-slate-300">
                {Math.round(hud.targetDistance)}m
              </span>
            </div>
          </div>

          {/* Mobile Pause Button at Top-Center */}
          {hud.mobileMode && (
            <button
              onClick={handlePause}
              aria-label="일시 정지"
              className="pointer-events-auto absolute top-4 left-1/2 -translate-x-1/2 flex items-center gap-1.5 bg-black/75 border border-white/20 hover:bg-black/90 text-slate-100 text-xs font-semibold px-3.5 py-2.5 rounded-lg cursor-pointer whitespace-nowrap min-h-[44px]"
            >
              <Pause className="w-3.5 h-3.5" />
              메뉴
            </button>
          )}

          {/* Top-Right: T-Rex & Spinosaurus Detection / Awareness Meter */}
          <div className="absolute top-4 right-4 sm:top-5 sm:right-5 flex flex-col gap-2 bg-black/65 border border-white/12 rounded-lg px-3.5 py-2.5 sm:px-4 sm:py-3 min-w-[168px] sm:min-w-[205px]">
            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-300">티라노 감지</span>
                <span className={`font-semibold ${alertMeta.color}`}>{alertMeta.label}</span>
              </div>
              <div className="h-2 w-full rounded bg-white/12 overflow-hidden">
                <div
                  className={`h-full transition-all duration-100 ${alertMeta.bar}`}
                  style={{ width: `${Math.round(hud.trexAwareness * 100)}%` }}
                />
              </div>
              <div className="flex items-center justify-between text-[11px] text-slate-400 font-mono-tech">
                <span>거리</span>
                <span>{hud.trexDistance < 55 ? `${Math.round(hud.trexDistance)}m` : '멀리 있음'}</span>
              </div>
            </div>

            <div className="flex flex-col gap-1 border-t border-white/10 pt-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-300">스피노 감지</span>
                <span className={`font-semibold ${spinoAlertMeta.color}`}>{spinoAlertMeta.label}</span>
              </div>
              <div className="h-2 w-full rounded bg-white/12 overflow-hidden">
                <div
                  className={`h-full transition-all duration-100 ${spinoAlertMeta.bar}`}
                  style={{ width: `${Math.round(hud.spinoAwareness * 100)}%` }}
                />
              </div>
              <div className="flex items-center justify-between text-[11px] text-slate-400 font-mono-tech">
                <span>거리</span>
                <span>{hud.spinoDistance < 65 ? `${Math.round(hud.spinoDistance)}m` : '멀리 있음'}</span>
              </div>
            </div>
          </div>

          {/* Pointer-lock reminder (only when Mobile Mode is OFF) */}
          {!hud.pointerLocked && !hud.mobileMode && (
            <div className="absolute top-16 left-1/2 -translate-x-1/2 bg-black/80 border border-white/20 rounded-md px-4 py-1.5 text-xs text-slate-200 whitespace-nowrap">
              화면을 클릭해 시점 잠금 (마우스 드래그도 가능)
            </div>
          )}

          {/* Center Reticle + Blood Extraction Progress Ring */}
          <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 flex flex-col items-center">
            {hud.interactionKind === 'blood' && hud.interactionProgress > 0 ? (
              <svg width="64" height="64" className="-rotate-90">
                <circle
                  cx="32"
                  cy="32"
                  r={ringR}
                  fill="none"
                  stroke="rgba(255,255,255,0.22)"
                  strokeWidth="4"
                />
                <circle
                  cx="32"
                  cy="32"
                  r={ringR}
                  fill="none"
                  stroke="#ef4444"
                  strokeWidth="4"
                  strokeDasharray={ringC}
                  strokeDashoffset={ringOffset}
                  strokeLinecap="round"
                />
              </svg>
            ) : (
              <div className="w-1.5 h-1.5 rounded-full bg-white/80" />
            )}

            {hud.interactionKind !== 'none' && (
              <div className="mt-4 bg-black/80 border border-white/20 rounded-md px-4 py-2 text-sm font-semibold text-white whitespace-nowrap">
                {hud.interactionLabel}
              </div>
            )}
          </div>

          {/* HP, Stamina, Posture & Noise / Mic Meter */}
          <div
            className={`absolute flex flex-col gap-2 bg-black/65 border border-white/12 rounded-lg px-3.5 py-2.5 sm:px-4 sm:py-3 ${
              hud.mobileMode
                ? 'top-[104px] left-4 w-[215px] md:top-auto md:bottom-5 md:left-1/2 md:-translate-x-1/2 md:w-[240px]'
                : 'bottom-5 left-5 w-[265px]'
            }`}
          >
            {/* Player HP */}
            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between text-xs">
                <span className="flex items-center gap-1.5 text-slate-200 font-semibold">
                  <Heart className="w-3.5 h-3.5 text-rose-400 fill-rose-500/80" />
                  체력
                </span>
                <span
                  className={`font-mono-tech font-semibold ${
                    hud.playerHp <= 40 ? 'text-rose-400' : 'text-white'
                  }`}
                >
                  {Math.ceil(hud.playerHp)} / {hud.playerMaxHp}
                </span>
              </div>
              <div className="h-2.5 w-full rounded bg-white/12 overflow-hidden">
                <div
                  className={`h-full transition-all duration-100 ${
                    hud.playerHp <= 40
                      ? 'bg-rose-500'
                      : hud.playerHp <= 70
                        ? 'bg-amber-400'
                        : 'bg-emerald-400'
                  }`}
                  style={{ width: `${Math.round((hud.playerHp / hud.playerMaxHp) * 100)}%` }}
                />
              </div>
            </div>

            {/* Stamina */}
            <div className="flex flex-col gap-1 border-t border-white/10 pt-2">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-300">
                  스태미나 · <span className="text-white">{postureText}</span>
                </span>
                <span
                  className={`font-mono-tech ${
                    hud.exhaustTimer > 0
                      ? 'text-red-400 font-semibold'
                      : hud.exhausted
                        ? 'text-amber-300 font-semibold'
                        : 'text-slate-300'
                  }`}
                >
                  {hud.exhaustTimer > 0
                    ? `탈진 ${hud.exhaustTimer.toFixed(1)}초`
                    : hud.exhausted
                      ? `회복 ${Math.round(hud.stamina * 100)}% (50%↑)`
                      : `${Math.round(hud.stamina * 100)}%`}
                </span>
              </div>
              <div className="relative h-2 w-full rounded bg-white/12 overflow-hidden">
                <div
                  className={`h-full transition-all duration-75 ${
                    hud.exhaustTimer > 0
                      ? 'bg-red-500'
                      : hud.exhausted
                        ? 'bg-amber-400'
                        : 'bg-[#a3d943]'
                  }`}
                  style={{ width: `${Math.round(hud.stamina * 100)}%` }}
                />
                {hud.exhausted && (
                  <div
                    className="absolute top-0 bottom-0 left-1/2 w-0.5 bg-white/75"
                    aria-hidden="true"
                  />
                )}
              </div>
            </div>

            {/* Combined Noise + Microphone Bar */}
            <div className="flex flex-col gap-1 border-t border-white/10 pt-2">
              <div className="flex items-center justify-between text-xs">
                <span className="flex items-center gap-1.5 text-slate-300">
                  <Volume2 className="w-3.5 h-3.5" />
                  소음 수준
                </span>
                <span
                  className={`flex items-center gap-1 text-[11px] ${
                    hud.micEnabled ? 'text-emerald-300' : 'text-slate-400'
                  }`}
                >
                  {hud.micEnabled ? <Mic className="w-3 h-3" /> : <MicOff className="w-3 h-3" />}
                  {hud.micEnabled ? '마이크 켜짐' : '마이크 꺼짐'}
                </span>
              </div>
              <div className="h-1.5 w-full rounded bg-white/12 overflow-hidden">
                <div
                  className={`h-full transition-all duration-75 ${
                    hud.playerNoise > 0.65
                      ? 'bg-red-400'
                      : hud.playerNoise > 0.3
                        ? 'bg-amber-300'
                        : 'bg-teal-300'
                  }`}
                  style={{ width: `${Math.round(hud.playerNoise * 100)}%` }}
                />
              </div>
            </div>
          </div>

          {/* Desktop Flashlight Status Badge (hidden when mobile action pad already provides the toggle) */}
          {!hud.mobileMode && (
            <div className="absolute bottom-5 right-5 flex items-center gap-2 bg-black/65 border border-white/12 rounded-lg px-4 py-2.5 text-xs text-slate-200">
              {hud.flashlightOn ? (
                <Flashlight className="w-4 h-4 text-amber-200" />
              ) : (
                <FlashlightOff className="w-4 h-4 text-slate-500" />
              )}
              <span>{hud.flashlightOn ? '손전등 켜짐 [F]' : '손전등 꺼짐 [F]'}</span>
            </div>
          )}

          {/* ==================== MOBILE MINECRAFT-STYLE CROSS D-PAD & ACTION PAD ==================== */}
          {hud.mobileMode && (
            <>
              {/* Bottom-Left: Enlarged Contiguous Plus/Cross (+) Directional Pad (Double-tap center = Crouch!) */}
              <div
                className="pointer-events-auto absolute bottom-4 left-3 sm:bottom-6 sm:left-6 grid grid-cols-3 grid-rows-3 gap-0 touch-none select-none"
                onContextMenu={(e) => e.preventDefault()}
              >
                <div />
                <button
                  type="button"
                  aria-label="앞으로 이동"
                  {...bindDirHandlers('up')}
                  className={`w-16 h-16 sm:w-20 sm:h-20 rounded-t-xl border-2 border-b-0 flex items-center justify-center transition-colors cursor-pointer touch-none select-none ${
                    activeDir.up
                      ? 'bg-[#8bc330] border-[#b7e863] text-[#091003]'
                      : 'bg-black/75 border-white/30 text-white hover:bg-black/85'
                  }`}
                >
                  <ArrowUp className="w-8 h-8 sm:w-9 sm:h-9 stroke-[2.6]" />
                </button>
                <div />

                <button
                  type="button"
                  aria-label="왼쪽 이동"
                  {...bindDirHandlers('left')}
                  className={`w-16 h-16 sm:w-20 sm:h-20 rounded-l-xl border-2 border-r-0 flex items-center justify-center transition-colors cursor-pointer touch-none select-none ${
                    activeDir.left
                      ? 'bg-[#8bc330] border-[#b7e863] text-[#091003]'
                      : 'bg-black/75 border-white/30 text-white hover:bg-black/85'
                  }`}
                >
                  <ArrowLeft className="w-8 h-8 sm:w-9 sm:h-9 stroke-[2.6]" />
                </button>

                {/* Cross Center: Double-click / Double-tap to toggle Crouch (Minecraft mobile style) */}
                <button
                  type="button"
                  aria-label="더블 클릭 웅크리기"
                  onPointerDown={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    const now = performance.now();
                    if (now - lastCenterTapRef.current <= 340) {
                      lastCenterTapRef.current = 0;
                      engineRef.current?.toggleVirtualCrouch();
                    } else {
                      lastCenterTapRef.current = now;
                    }
                  }}
                  onContextMenu={(e) => e.preventDefault()}
                  className={`w-16 h-16 sm:w-20 sm:h-20 border-2 flex flex-col items-center justify-center transition-colors cursor-pointer touch-none select-none ${
                    hud.posture === 'crouch'
                      ? 'bg-teal-900/95 border-teal-300 text-teal-100'
                      : 'bg-black/80 border-white/30 text-slate-300 hover:bg-black/90'
                  }`}
                >
                  <div
                    className={`w-4 h-4 rotate-45 border-2 ${
                      hud.posture === 'crouch'
                        ? 'bg-teal-300 border-teal-100'
                        : 'border-white/60'
                    }`}
                  />
                  <span className="text-[10px] font-semibold leading-none mt-1.5">
                    {hud.posture === 'crouch' ? '앉음' : '더블클릭'}
                  </span>
                </button>

                <button
                  type="button"
                  aria-label="오른쪽 이동"
                  {...bindDirHandlers('right')}
                  className={`w-16 h-16 sm:w-20 sm:h-20 rounded-r-xl border-2 border-l-0 flex items-center justify-center transition-colors cursor-pointer touch-none select-none ${
                    activeDir.right
                      ? 'bg-[#8bc330] border-[#b7e863] text-[#091003]'
                      : 'bg-black/75 border-white/30 text-white hover:bg-black/85'
                  }`}
                >
                  <ArrowRight className="w-8 h-8 sm:w-9 sm:h-9 stroke-[2.6]" />
                </button>

                <div />
                <button
                  type="button"
                  aria-label="뒤로 이동"
                  {...bindDirHandlers('down')}
                  className={`w-16 h-16 sm:w-20 sm:h-20 rounded-b-xl border-2 border-t-0 flex items-center justify-center transition-colors cursor-pointer touch-none select-none ${
                    activeDir.down
                      ? 'bg-[#8bc330] border-[#b7e863] text-[#091003]'
                      : 'bg-black/75 border-white/30 text-white hover:bg-black/85'
                  }`}
                >
                  <ArrowDown className="w-8 h-8 sm:w-9 sm:h-9 stroke-[2.6]" />
                </button>
                <div />
              </div>

              {/* Bottom-Right: Enlarged Thumb-Ergonomic Action Controls */}
              <div
                className="pointer-events-auto absolute bottom-4 right-3 sm:bottom-6 sm:right-6 flex flex-col items-end gap-2.5 touch-none select-none"
                onContextMenu={(e) => e.preventDefault()}
              >
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => engineRef.current?.toggleFlashlight()}
                    className={`h-14 sm:h-15 px-4 rounded-xl border-2 text-sm font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap touch-none ${
                      hud.flashlightOn
                        ? 'bg-amber-950/85 border-amber-300/60 text-amber-200'
                        : 'bg-black/75 border-white/25 text-slate-300'
                    }`}
                  >
                    {hud.flashlightOn ? (
                      <Flashlight className="w-4 h-4" />
                    ) : (
                      <FlashlightOff className="w-4 h-4" />
                    )}
                    손전등
                  </button>

                  <button
                    type="button"
                    onClick={() => engineRef.current?.toggleVirtualCrouch()}
                    className={`h-14 sm:h-15 px-4 rounded-xl border-2 text-sm font-semibold cursor-pointer whitespace-nowrap touch-none ${
                      hud.posture === 'crouch'
                        ? 'bg-teal-950/90 border-teal-400/70 text-teal-200'
                        : 'bg-black/75 border-white/25 text-slate-200'
                    }`}
                  >
                    웅크리기
                  </button>

                  <button
                    type="button"
                    disabled={hud.exhausted || hud.exhaustTimer > 0}
                    onClick={() => engineRef.current?.toggleSprint()}
                    className={`h-14 sm:h-15 px-4 rounded-xl border-2 text-sm font-semibold cursor-pointer whitespace-nowrap touch-none ${
                      hud.exhausted || hud.exhaustTimer > 0
                        ? 'bg-red-950/60 border-red-400/35 text-red-300/70 cursor-not-allowed'
                        : hud.posture === 'sprint'
                          ? 'bg-[#8bc330] border-[#b7e863] text-[#091003]'
                          : 'bg-black/75 border-white/25 text-slate-200'
                    }`}
                  >
                    달리기
                  </button>
                </div>

                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onPointerDown={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      engineRef.current?.triggerJump();
                    }}
                    className="h-16 sm:h-20 px-6 rounded-xl border-2 border-white/30 bg-black/75 active:bg-white/25 text-white text-base font-bold cursor-pointer whitespace-nowrap touch-none"
                  >
                    점프
                  </button>

                  <button
                    type="button"
                    onPointerDown={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      engineRef.current?.setVirtualInteract(true);
                    }}
                    onPointerUp={(e) => {
                      e.preventDefault();
                      engineRef.current?.setVirtualInteract(false);
                    }}
                    onPointerCancel={() => engineRef.current?.setVirtualInteract(false)}
                    onPointerLeave={() => engineRef.current?.setVirtualInteract(false)}
                    className={`h-16 sm:h-20 min-w-[136px] px-6 rounded-xl border-2 text-base font-bold cursor-pointer whitespace-nowrap touch-none transition-colors ${
                      hud.interactionKind !== 'none'
                        ? 'bg-red-700/90 border-red-300 text-white'
                        : 'bg-black/80 border-white/30 text-slate-200'
                    }`}
                  >
                    {hud.interactionKind === 'blood'
                      ? '꾹 눌러 채취'
                      : hud.interactionKind === 'signal'
                        ? '신호 발신'
                        : hud.interactionKind === 'helicopter'
                          ? '헬기 탑승'
                          : '상호작용 [E]'}
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* ==================== PAUSE OVERLAY (ESC) ==================== */}
      {hud.phase === 'paused' && (
        <div className="relative z-20 flex h-full w-full items-center justify-center bg-black/65 p-6">
          <div className="w-full max-w-md bg-[#0b1116] border border-white/15 rounded-xl p-7 flex flex-col gap-5">
            <div>
              <h2 className="font-display text-3xl font-bold text-white">일시 정지</h2>
              <p className="text-xs text-slate-400 mt-1">
                샘플 {hud.samplesCollected} / {hud.samplesRequired} · 자동 최적화 ({hud.deviceLabel})
              </p>
            </div>

            <div className="flex flex-col gap-3 border-y border-white/10 py-4">
              <div className="flex items-center justify-between gap-4">
                <span className="text-sm text-slate-200 flex items-center gap-2">
                  {hud.micEnabled ? (
                    <Mic className="w-4 h-4 text-emerald-300" />
                  ) : (
                    <MicOff className="w-4 h-4 text-slate-400" />
                  )}
                  마이크 소리 감지
                </span>
                <button
                  onClick={handleToggleMic}
                  className={`px-3.5 py-1.5 rounded-md text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0 ${
                    hud.micEnabled
                      ? 'bg-emerald-900 text-emerald-200 hover:bg-emerald-800'
                      : 'bg-white/10 text-slate-200 hover:bg-white/20'
                  }`}
                >
                  {hud.micEnabled ? '끄기' : '켜기'}
                </button>
              </div>

              <div className="flex items-center justify-between gap-4">
                <span className="text-sm text-slate-200 flex items-center gap-2">
                  <Smartphone className={`w-4 h-4 ${hud.mobileMode ? 'text-sky-300' : 'text-slate-400'}`} />
                  모바일 화살표 조작
                </span>
                <button
                  onClick={handleToggleMobile}
                  className={`px-3.5 py-1.5 rounded-md text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0 ${
                    hud.mobileMode
                      ? 'bg-sky-900 text-sky-200 hover:bg-sky-800'
                      : 'bg-white/10 text-slate-200 hover:bg-white/20'
                  }`}
                >
                  {hud.mobileMode ? '끄기' : '켜기'}
                </button>
              </div>

              {hud.micEnabled && (
                <div className="flex flex-col gap-1.5 pt-1">
                  <div className="flex items-center justify-between text-xs text-slate-400">
                    <span>마이크 감도</span>
                    <span className="font-mono-tech">{hud.micSensitivity.toFixed(1)}x</span>
                  </div>
                  <input
                    type="range"
                    min={0.5}
                    max={4.0}
                    step={0.1}
                    value={hud.micSensitivity}
                    onChange={(e) => handleSensitivity(parseFloat(e.target.value))}
                    className="hud-slider w-full"
                  />
                </div>
              )}
              {hud.micError && <p className="text-xs text-amber-300">{hud.micError}</p>}
            </div>

            <div className="flex items-center gap-3">
              <button
                onClick={handleResume}
                className="flex-1 flex items-center justify-center gap-2 bg-[#8bc330] hover:bg-[#9ed63c] text-[#091003] font-bold py-2.5 px-4 rounded-lg text-sm cursor-pointer whitespace-nowrap"
              >
                <Play className="w-4 h-4 fill-current" />
                계속하기
              </button>
              <button
                onClick={handleStart}
                className="flex items-center justify-center gap-2 bg-white/10 hover:bg-white/20 text-white font-semibold py-2.5 px-4 rounded-lg text-sm cursor-pointer whitespace-nowrap"
              >
                <RotateCcw className="w-4 h-4" />
                다시 시작
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================== CAUGHT (GAME OVER) ==================== */}
      {hud.phase === 'caught' && (
        <div className="relative z-20 flex h-full w-full items-center justify-center bg-red-950/65 p-6">
          <div className="w-full max-w-md bg-[#120608] border border-red-500/40 rounded-xl p-8 text-center flex flex-col gap-4">
            <h2 className="font-display text-5xl font-bold text-red-400">사망</h2>
            <p className="text-sm text-slate-200">
              {hud.deathCause === 'spino'
                ? '스피노사우루스에게 통째로 삼켜졌습니다.'
                : hud.deathCause === 'aquatic'
                  ? '강과 호수의 수중 공룡에게 습격당했습니다.'
                  : hud.deathCause === 'carnivore'
                    ? '야생 육식공룡에게 습격당했습니다.'
                    : '티라노에게 붙잡혔습니다.'}{' '}
              채취한 혈액 샘플 {hud.samplesCollected} / {hud.samplesRequired}개.
            </p>
            <button
              onClick={handleStart}
              className="mt-2 flex items-center justify-center gap-2 bg-red-500 hover:bg-red-400 text-white font-bold py-3 px-6 rounded-lg text-sm cursor-pointer mx-auto"
            >
              <RotateCcw className="w-4 h-4" />
              다시 도전하기
            </button>
          </div>
        </div>
      )}

      {/* ==================== ESCAPED (VICTORY) ==================== */}
      {hud.phase === 'escaped' && (
        <div className="relative z-20 flex h-full w-full items-center justify-center bg-[#061614]/80 p-6">
          <div className="w-full max-w-md bg-[#081512] border border-emerald-400/40 rounded-xl p-8 text-center flex flex-col gap-4">
            <h2 className="font-display text-5xl font-bold text-emerald-300">탈출 성공</h2>
            <p className="text-sm text-slate-200">
              공룡 혈액 샘플 {hud.samplesRequired}개를 모두 확보하고 구조 헬기에 탑승했습니다.
            </p>
            <button
              onClick={handleStart}
              className="mt-2 flex items-center justify-center gap-2 bg-[#8bc330] hover:bg-[#9ed63c] text-[#091003] font-bold py-3 px-6 rounded-lg text-sm cursor-pointer mx-auto"
            >
              <RotateCcw className="w-4 h-4" />
              다시 플레이
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
