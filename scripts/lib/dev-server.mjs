/**
 * Playwright 검증 스크립트 공용 Vite dev 서버 라이프사이클 헬퍼.
 *
 * @file scripts/lib/dev-server.mjs
 */
import { spawn } from 'node:child_process';

export const DEFAULT_BASE_URL_CANDIDATES = ['http://localhost:5175', 'http://localhost:5173'];

/**
 * 지정 URL에서 dev 서버가 응답하는지 확인한다.
 *
 * @param {string} url
 * @param {{ path?: string, expectedText?: string, timeoutMs?: number }} [options]
 * @returns {Promise<boolean>}
 */
export async function probeServer(url, options = {}) {
  const path = options.path ?? '/examples/bench.html';
  const expectedText = options.expectedText ?? '<title>Layout Element Benchmark</title>';
  const timeoutMs = options.timeoutMs ?? 2000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${url}${path}`, { signal: controller.signal });
    if (!res.ok) return false;
    if (!expectedText) return true;
    const text = await res.text();
    return text.includes(expectedText);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 서버가 응답할 때까지 폴링한다.
 *
 * @param {string} url
 * @param {{ maxAttempts?: number, intervalMs?: number, path?: string, expectedText?: string, timeoutMs?: number }} [options]
 * @returns {Promise<boolean>}
 */
export async function waitForServer(url, options = {}) {
  const maxAttempts = options.maxAttempts ?? 60;
  const intervalMs = options.intervalMs ?? 500;
  for (let i = 0; i < maxAttempts; i++) {
    if (await probeServer(url, options)) return true;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return false;
}

/**
 * 기존 dev 서버를 재사용하거나 지정 포트로 Vite dev 서버를 스폰한다.
 *
 * @param {{
 *   port?: number,
 *   pkgRoot?: string,
 *   reuseCandidates?: string[],
 *   probeOptions?: { path?: string, expectedText?: string, timeoutMs?: number },
 *   waitOptions?: { maxAttempts?: number, intervalMs?: number },
 *   mode?: 'http' | 'stdout',
 *   stdoutTimeoutMs?: number,
 * }} [options]
 * @returns {Promise<{ baseUrl: string, server: import('node:child_process').ChildProcess | null, stop: () => Promise<void> }>}
 */
export async function ensureDevServer(options = {}) {
  const {
    port = 5175,
    pkgRoot,
    reuseCandidates = DEFAULT_BASE_URL_CANDIDATES,
    probeOptions = {},
    waitOptions = {},
    mode = 'http',
    stdoutTimeoutMs = 15000,
  } = options;

  for (const candidate of reuseCandidates) {
    if (await probeServer(candidate, probeOptions)) {
      return { baseUrl: candidate, server: null, stop: async () => {} };
    }
  }

  const detached = process.platform !== 'win32';
  const server = spawn(
    'npx',
    ['vite', 'dev', '--port', String(port), '--strictPort'],
    {
      cwd: pkgRoot,
      stdio: mode === 'stdout' ? ['ignore', 'pipe', 'pipe'] : 'ignore',
      detached,
    },
  );

  let stopped = false;
  const stopProcess = async () => {
    if (stopped) return;
    stopped = true;
    try {
      if (detached && server.pid) {
        process.kill(-server.pid, 'SIGTERM');
      } else {
        server.kill('SIGTERM');
      }
    } catch (err) {
      if (err?.code !== 'ESRCH') {
        try { server.kill('SIGTERM'); } catch {}
      }
    }
  };

  const onSigInt = () => {
    void stopProcess();
    process.exit(130);
  };
  const onSigTerm = () => {
    void stopProcess();
    process.exit(143);
  };
  process.once('SIGINT', onSigInt);
  process.once('SIGTERM', onSigTerm);

  const cleanupSignalHandlers = () => {
    process.off('SIGINT', onSigInt);
    process.off('SIGTERM', onSigTerm);
  };

  const wrappedStop = async () => {
    cleanupSignalHandlers();
    await stopProcess();
  };

  const baseUrl = `http://localhost:${port}`;

  if (mode === 'stdout') {
    const resolvedUrl = await new Promise((resolve, reject) => {
      let output = '';
      let timer;
      const cleanupListeners = () => {
        if (timer) clearTimeout(timer);
        server.stdout?.off('data', onData);
        server.stderr?.off('data', onData);
        server.off('exit', onExit);
      };
      const onData = (chunk) => {
        output += chunk.toString();
        const match = output.match(/Local:\s+(https?:\/\/[^\s]+)/);
        if (match) {
          cleanupListeners();
          resolve(match[1].replace(/\/$/, ''));
        }
      };
      const onExit = (code) => {
        cleanupListeners();
        reject(new Error(`Vite dev server exited early (code=${code}): ${output}`));
      };
      timer = setTimeout(() => {
        cleanupListeners();
        reject(new Error(`Vite dev server timeout after ${stdoutTimeoutMs}ms: ${output}`));
      }, stdoutTimeoutMs);
      server.stdout?.on('data', onData);
      server.stderr?.on('data', onData);
      server.once('exit', onExit);
    }).catch(async (err) => {
      await wrappedStop();
      throw err;
    });
    return { baseUrl: resolvedUrl, server, stop: wrappedStop };
  }

  const ready = await waitForServer(baseUrl, { ...probeOptions, ...waitOptions });
  if (!ready) {
    await wrappedStop();
    throw new Error(`Vite dev server failed to respond at ${baseUrl}`);
  }
  return { baseUrl, server, stop: wrappedStop };
}

/**
 * dev 서버를 확보하고 콜백 실행 후 항상 정리한다.
 */
export async function withDevServer(options, fn) {
  const ctx = await ensureDevServer(options);
  try {
    return await fn(ctx);
  } finally {
    await ctx.stop();
  }
}
