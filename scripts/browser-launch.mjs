// 브라우저 코퍼스 공용 런처 (scripts/README.md — 실행 환경 표준화).
//
// 모든 verify-* 및 benchmark-* 코퍼스가 시스템 Chromium에서 동일하게 실행되도록
// 단일 소스를 둔다. 코퍼스마다 launch를 제각각 두지 않는다.
//
// 실행 파일 해석 순서:
// 1. `CHROMIUM_PATH` 환경변수 (명시 지정)
// 2. `/usr/bin/chromium` 폴백 (존재할 때만)
// 3. 둘 다 없으면 playwright 번들 브라우저 기본값 (undefined 전달)
//
// 사용법: `import { launchBrowser } from './browser-launch.mjs';` 후
// `const browser = await launchBrowser();`
import { existsSync } from 'node:fs';
import { chromium } from '@playwright/test';

const FALLBACK_CHROMIUM = '/usr/bin/chromium';

/**
 * 코퍼스 실행에 쓸 Chromium 실행 파일 경로.
 * playwright `chromium.launch({ executablePath })` 계약 — undefined면
 * playwright 번들 브라우저를 사용한다.
 */
export const CHROMIUM_EXECUTABLE = (() => {
  const fromEnv = process.env.CHROMIUM_PATH;
  if (fromEnv) return fromEnv;
  if (existsSync(FALLBACK_CHROMIUM)) return FALLBACK_CHROMIUM;
  return undefined;
})();

/**
 * 모든 브라우저 코퍼스가 공유하는 단일 launch 진입점.
 * @param {import('@playwright/test').LaunchOptions} [options] 추가 launch 옵션
 * @returns {Promise<import('@playwright/test').Browser>}
 */
export const launchBrowser = (options = {}) =>
  chromium.launch({ executablePath: CHROMIUM_EXECUTABLE, ...options });
