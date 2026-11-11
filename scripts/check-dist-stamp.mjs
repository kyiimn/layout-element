/**
 * layout-element dist 스탬프 검사 (scripts/README.md — dist 스큐 방지).
 *
 * layout-ui는 layout-element의 `dist`를 소비한다. 소스만 바꾸고 재빌드하지
 * 않으면 실앱은 구 빌드를 계속 보여준다(2차 구현 실패의 프로세스 원인).
 * 빌드 시점의 `src/**` 해시를 `dist/.build-stamp`에 기록하고, 소비 측이
 * 같은 해시를 재계산해 불일치를 경고한다.
 *
 * @example
 * ```bash
 * node scripts/check-dist-stamp.mjs --write   # 빌드 체인의 마지막 단계
 * node scripts/check-dist-stamp.mjs           # 검사 (불일치 = exit 1)
 * ```
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = resolve(SCRIPT_DIR, '..');

export const STAMP_DIR = 'dist';
export const STAMP_FILENAME = '.build-stamp';

function listSourceFiles(root) {
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const abs = join(dir, name);
      if (statSync(abs).isDirectory()) walk(abs);
      else files.push(abs);
    }
  };
  walk(join(root, 'src'));
  return files;
}

/** 현재 `src/**` 전체의 sha256. 경로·내용을 파일 순서대로 누적한다. */
export function computeSourceHash(root = DEFAULT_ROOT) {
  const hash = createHash('sha256');
  const files = listSourceFiles(root);
  for (const abs of files) {
    hash.update(relative(root, abs).split(sep).join('/'));
    hash.update('\0');
    hash.update(readFileSync(abs));
    hash.update('\0');
  }
  return { hash: hash.digest('hex'), fileCount: files.length };
}

export function stampPath(root = DEFAULT_ROOT) {
  return join(root, STAMP_DIR, STAMP_FILENAME);
}

export function writeDistStamp(root = DEFAULT_ROOT) {
  const distDir = join(root, STAMP_DIR);
  if (!existsSync(distDir)) {
    throw new Error(`[layout-element] ${distDir} not found — build before writing the dist stamp`);
  }
  const { hash, fileCount } = computeSourceHash(root);
  const stamp = { hash, fileCount, builtAt: new Date().toISOString() };
  writeFileSync(stampPath(root), `${JSON.stringify(stamp, null, 2)}\n`);
  return stamp;
}

/**
 * dist 스탬프와 현재 소스 해시를 비교한다.
 *
 * @returns `ok`가 false면 `reason`이 `'missing'`(빌드 이력 없음) 또는
 *          `'mismatch'`(소스 변경 후 미재빌드)다.
 */
export function checkDistStamp(root = DEFAULT_ROOT) {
  const { hash, fileCount } = computeSourceHash(root);
  const file = stampPath(root);
  if (!existsSync(file)) {
    return { ok: false, reason: 'missing', sourceHash: hash, stampHash: null, fileCount };
  }
  let stampHash = null;
  try {
    stampHash = JSON.parse(readFileSync(file, 'utf8')).hash ?? null;
  } catch {
    return { ok: false, reason: 'corrupt', sourceHash: hash, stampHash: null, fileCount };
  }
  return { ok: stampHash === hash, reason: stampHash === hash ? 'ok' : 'mismatch', sourceHash: hash, stampHash, fileCount };
}

/** 불일치 경고문 (소비 측 dev 서버에서 그대로 출력 가능). */
export function formatStaleWarning(result) {
  const bar = '############################################################################';
  return [
    bar,
    '## WARNING: LAYOUT-ELEMENT DIST IS STALE',
    `## reason:      ${result.reason}`,
    `## src hash:    ${result.sourceHash}`,
    `## stamp hash:  ${result.stampHash ?? '(none)'}`,
    '## The app imports the built dist — rebuild before trusting what you see:',
    '##   pnpm --filter layout-element build',
    bar,
  ].join('\n');
}

const invokedDirectly = process.argv[1] !== undefined
  && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  if (process.argv.includes('--write')) {
    const stamp = writeDistStamp();
    console.log(`[layout-element] dist stamp written: ${stamp.hash.slice(0, 12)}… (${stamp.fileCount} files)`);
    process.exit(0);
  }
  const result = checkDistStamp();
  if (result.ok) {
    console.log(`[layout-element] dist stamp OK: ${result.sourceHash.slice(0, 12)}… (${result.fileCount} files)`);
    process.exit(0);
  }
  console.error(formatStaleWarning(result));
  process.exit(1);
}
