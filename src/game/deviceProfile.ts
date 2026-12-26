export type DeviceClass = 'desktop' | 'laptop' | 'ipad' | 'mobile';

export interface DeviceOptimizationProfile {
  deviceClass: DeviceClass;
  labelKo: string;
  defaultMobileMode: boolean;
  pixelRatioCap: number;
  antialias: boolean;
  enableMoonShadows: boolean;
  enableFlashlightShadows: boolean;
  shadowMapSize: number;
  rainDensityScale: number; // 0..1 fraction of max rain streaks
  mistDensityScale: number; // 0..1 fraction of mist sprites
  envResolutionFactor: number;
}

/**
 * Automatically detects iPad/Tablet, iBook/MacBook/Laptop, Smartphone, or Desktop PC
 * and computes balanced GPU/battery optimization settings.
 */
export function detectDeviceProfile(): DeviceOptimizationProfile {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  const platform = typeof navigator !== 'undefined' ? navigator.platform || '' : '';
  const touchPoints = typeof navigator !== 'undefined' ? navigator.maxTouchPoints || 0 : 0;
  const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4;
  const mem =
    typeof navigator !== 'undefined'
      ? ((navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8)
      : 8;

  const screenMin =
    typeof window !== 'undefined' ? Math.min(window.screen.width, window.screen.height) : 1080;
  const screenMax =
    typeof window !== 'undefined' ? Math.max(window.screen.width, window.screen.height) : 1920;
  const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
  const coarsePointer =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(pointer: coarse)').matches === true;

  // 1. iPad (classic UA or iPadOS 13+ reporting MacIntel with multi-touch) & Android tablets
  const isIpad =
    /iPad/i.test(ua) ||
    (/Macintosh|MacIntel/i.test(ua + ' ' + platform) && touchPoints > 1) ||
    (/Android/i.test(ua) && !/Mobile/i.test(ua)) ||
    (coarsePointer && screenMin >= 640);

  if (isIpad) {
    return {
      deviceClass: 'ipad',
      labelKo: '아이패드 / 태블릿',
      defaultMobileMode: true,
      pixelRatioCap: 1.25,
      antialias: false,
      enableMoonShadows: true,
      enableFlashlightShadows: false, // saves an extra full shadow pass every frame
      shadowMapSize: 512,
      rainDensityScale: 0.55,
      mistDensityScale: 0.6,
      envResolutionFactor: 0.05,
    };
  }

  // 2. Smartphone
  const isPhone =
    /iPhone|iPod|Android.*Mobile|Windows Phone/i.test(ua) ||
    (coarsePointer && screenMin < 640);

  if (isPhone) {
    return {
      deviceClass: 'mobile',
      labelKo: '모바일',
      defaultMobileMode: true,
      pixelRatioCap: 1.1,
      antialias: false,
      enableMoonShadows: false,
      enableFlashlightShadows: false,
      shadowMapSize: 512,
      rainDensityScale: 0.38,
      mistDensityScale: 0.42,
      envResolutionFactor: 0.06,
    };
  }

  // 3. iBook / PowerBook / MacBook / Chromebook / Laptop
  const isApplePortableOrMac = /iBook|PowerBook|MacBook|Macintosh|MacIntel|PPC/i.test(
    ua + ' ' + platform,
  );
  const hasBatteryApi = typeof navigator !== 'undefined' && 'getBattery' in navigator;
  const looksLikeLaptopScreen =
    screenMax <= 1800 && (dpr >= 1.25 || hasBatteryApi || /CrOS/i.test(ua));
  const lowPowerCpu = cores <= 4 || mem <= 4;

  if (isApplePortableOrMac || looksLikeLaptopScreen || lowPowerCpu) {
    return {
      deviceClass: 'laptop',
      labelKo: /iBook|PowerBook|Mac/i.test(ua + ' ' + platform) ? 'Mac / 아이북' : '노트북',
      defaultMobileMode: false,
      pixelRatioCap: lowPowerCpu ? 1.25 : 1.5,
      antialias: true,
      enableMoonShadows: true,
      enableFlashlightShadows: !lowPowerCpu,
      shadowMapSize: lowPowerCpu ? 512 : 768,
      rainDensityScale: lowPowerCpu ? 0.65 : 0.78,
      mistDensityScale: 0.75,
      envResolutionFactor: 0.04,
    };
  }

  // 4. Desktop Computer
  return {
    deviceClass: 'desktop',
    labelKo: '데스크톱 컴퓨터',
    defaultMobileMode: false,
    pixelRatioCap: 2.0,
    antialias: true,
    enableMoonShadows: true,
    enableFlashlightShadows: true,
    shadowMapSize: 1024,
    rainDensityScale: 1.0,
    mistDensityScale: 1.0,
    envResolutionFactor: 0.04,
  };
}
