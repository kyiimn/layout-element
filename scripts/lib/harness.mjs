/**
 * 검증 스크립트 공용 하네스 (`check` / `assert` 스타일 및 패키지 루트 해석).
 *
 * @file scripts/lib/harness.mjs
 */
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * `scripts/<file>.mjs`의 `import.meta.url`로부터 패키지 루트 경로를 반환한다.
 *
 * @param {string} importMetaUrl
 * @returns {string}
 */
export function getPackageRoot(importMetaUrl) {
  return resolve(dirname(fileURLToPath(importMetaUrl)), '..');
}

/**
 * 검증 스크립트 결과 집계 하네스를 생성한다.
 *
 * @param {{ style?: 'check' | 'assert' }} [options]
 */
export function createHarness(options = {}) {
  const style = options.style ?? 'check';
  let passCount = 0;
  let failCount = 0;
  const failures = [];

  const check = (name, ok, detail = '') => {
    if (ok) {
      passCount++;
      if (style === 'assert') {
        console.log(`  ✓ ${name}`);
      } else {
        console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
      }
    } else {
      failCount++;
      failures.push(detail ? `${name}: ${detail}` : name);
      if (style === 'assert') {
        console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
      } else {
        console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
      }
    }
    return Boolean(ok);
  };

  const assert = (ok, message) => check(message, ok);

  const summary = (header) => {
    if (header) console.log(`\n${header}`);
    console.log(`\nResults: ${passCount} passed, ${failCount} failed`);
    if (failures.length > 0) {
      console.log('Failures:');
      for (const f of failures) console.log(`  - ${f}`);
    }
  };

  const exit = () => {
    process.exit(failCount > 0 ? 1 : 0);
  };

  return {
    check,
    assert,
    get passCount() {
      return passCount;
    },
    get failCount() {
      return failCount;
    },
    get failures() {
      return failures;
    },
    summary,
    exit,
  };
}
