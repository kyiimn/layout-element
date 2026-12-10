// verify-page-reorder-permutation.mjs — reconcile 순서 무결성 회귀 검증
// data setter reconcile이 임의 페이지/프레임 순열에서 DOM 순서를 데이터 순서와
// 일치시키는지 검증한다.
// 결함 재현(수정 전): appendChild(끝 이동) + 고정 스냅숏(`existingPages[i]`) skip은
//   [A,B,C] → [B,A,C] 주입 시 DOM이 [C,B,A]로 수집됐다(자식이 밀렸는데 skip 오탐).
// 수정: 앵커 기반 insertBefore 재배치 — 임의 순열에서 구조적으로 올바른 순서.
import { launchBrowser } from './browser-launch.mjs';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const PORT = 5213;

function spawnDevServer() {
  const child = spawn('npx', ['vite', '--port', String(PORT), '--strictPort'], {
    stdio: 'pipe',
    detached: true,
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('dev server timeout')), 30000);
    child.stdout.on('data', (d) => {
      const s = d.toString();
      // Vite 버전별 출력 차이를 허용: "ready in"/"Local:"/"localhost" 모두 감지.
      if (s.includes('ready in') || s.includes('Local:') || s.includes('localhost')) {
        clearTimeout(timer);
        resolve(child);
      }
    });
  });
}

let server;
let failures = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
};

try {
  server = await spawnDevServer();
  await sleep(1200);

  const browser = await launchBrowser();
  const page = await browser.newPage();
  await page.goto(`http://localhost:${PORT}/examples/virtualization.html`);
  await sleep(800);

  // ── 페이지 순열 검증 ──────────────────────────────────────────────────
  const pageResult = await page.evaluate(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const mkPage = (id, n) => ({
      id, pageNumber: n, width: 190, height: 300, columns: 1, gap: 0,
      paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4 },
      children: [{ type: 'frame', id: `${id}-f`, position: 'absolute', left: 10, top: 5, width: 170, height: 90,
        children: { type: 'text-frame', id: `${id}-t`, content: `${id}내용`, paragraphStyle: {}, textStyle: {} } }],
    });
    const base = { id: 'perm-doc', width: 190, height: 300, columns: 1, gap: 0,
      paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4 } };
    const permute = (n) => {
      const arr = Array.from({ length: n }, (_, i) => i);
      const out = [];
      const rec = (k) => {
        if (k === n) { out.push([...arr]); return; }
        for (let i = k; i < n; i++) { [arr[k], arr[i]] = [arr[i], arr[k]]; rec(k + 1); [arr[k], arr[i]] = [arr[i], arr[k]]; }
      };
      rec(0);
      return out;
    };

    const ids3 = ['pA', 'pB', 'pC'];
    const ids4 = ['pA', 'pB', 'pC', 'pD'];

    const runSet = async (ids) => {
      const doc = document.createElement('x-layout-document');
      document.body.appendChild(doc);
      doc.data = { ...base, id: 'perm-set', pages: ids.map((id, i) => mkPage(id, i + 1)) };
      await sleep(120);
      const failures = [];
      const perms = permute(ids.length);
      for (const p of perms) {
        const orderedIds = p.map((idx) => ids[idx]);
        doc.data = { ...base, id: 'perm-set', pages: orderedIds.map((id, i) => mkPage(id, i + 1)) };
        await sleep(0);
        const domOrder = doc.items.map((el) => el.id);
        const collectOrder = (doc._rawData().pages ?? []).map((pg) => pg.id);
        if (domOrder.join(',') !== orderedIds.join(',')) {
          failures.push({ perm: orderedIds.join(','), dom: domOrder.join(','), collect: collectOrder.join(',') });
        }
      }
      doc.remove();
      return failures;
    };

    const f3 = await runSet(ids3);
    const f4 = await runSet(ids4);
    return { f3, f4 };
  });

  check('순열(3페이지): 모든 6순열에서 DOM 순서 == 데이터 순서', pageResult.f3.length === 0,
    pageResult.f3.length > 0 ? pageResult.f3[0].perm + '→' + pageResult.f3[0].dom : '');
  check('순열(4페이지): 모든 24순열에서 DOM 순서 == 데이터 순서', pageResult.f4.length === 0,
    pageResult.f4.length > 0 ? pageResult.f4[0].perm + '→' + pageResult.f4[0].dom : '');

  // ── parked + 순열 검증 ────────────────────────────────────────────────
  const parkedResult = await page.evaluate(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const mkPage = (id, n) => ({
      id, pageNumber: n, width: 190, height: 300, columns: 1, gap: 0,
      paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4 },
      children: [{ type: 'frame', id: `${id}-f`, position: 'absolute', left: 10, top: 5, width: 170, height: 90,
        children: { type: 'text-frame', id: `${id}-t`, content: `${id}내용`, paragraphStyle: {}, textStyle: {} } }],
    });
    const base = { id: 'parked-perm', width: 190, height: 300, columns: 1, gap: 0,
      paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4 } };
    const doc = document.createElement('x-layout-document');
    document.body.appendChild(doc);
    doc.data = { ...base, pages: [mkPage('pA', 1), mkPage('pB', 2), mkPage('pC', 3)] };
    await sleep(120);
    doc.parkPage('pA');
    // A가 parked인 상태에서 [C, A, B] 주입 — A placeholder가 순서를 따라가야 한다.
    doc.data = { ...base, pages: [mkPage('pC', 1), mkPage('pA', 2), mkPage('pB', 3)] };
    await sleep(120);
    const collectOrder = (doc._rawData().pages ?? []).map((pg) => pg.id).join(',');
    const domOrder = Array.from(doc.childNodes)
      .map((n) => (n.getAttribute && n.getAttribute('data-parked-page')) ? n.getAttribute('data-parked-page') : n.id)
      .filter(Boolean).join(',');
    doc.remove();
    return { collectOrder, domOrder };
  });

  check('parked + 순열: 엔진 수집 순서 == 데이터 순서([C,A,B])', parkedResult.collectOrder === 'pC,pA,pB', `collect=${parkedResult.collectOrder}`);
  check('parked + 순열: DOM(placeholder 포함) 순서 == 데이터 순서', parkedResult.domOrder === 'pC,pA,pB', `dom=${parkedResult.domOrder}`);

  // ── 프레임 자식 순열 검증 ──────────────────────────────────────────────
  const frameResult = await page.evaluate(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const mkFrame = (id, n) => ({ type: 'frame', id, position: 'absolute', left: n * 10, top: 5, width: 20, height: 10,
      children: { type: 'text-frame', id: `${id}-t`, content: `${id}`, paragraphStyle: {}, textStyle: {} } });
    const doc = document.createElement('x-layout-document');
    document.body.appendChild(doc);
    doc.data = {
      id: 'frame-perm', width: 190, height: 300, columns: 1, gap: 0,
      paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4 },
      pages: [{ id: 'pg', width: 190, height: 300, columns: 1, gap: 0,
        paragraphStyle: {}, textStyle: {},
        children: [
          { type: 'frame', id: 'root', position: 'absolute', left: 0, top: 0, width: 180, height: 280,
            children: [mkFrame('fA', 1), mkFrame('fB', 2), mkFrame('fC', 3)] },
        ] }],
    };
    await sleep(150);
    const root = doc.items[0].items[0]; // pg → root frame
    // 자식 순서 [fB, fA, fC] 재주입 — 이전 버그는 [fC,fB,fA]로 깨졌다.
    root.data = { type: 'frame', id: 'root', position: 'absolute', left: 0, top: 0, width: 180, height: 280,
      children: [mkFrame('fB', 1), mkFrame('fA', 2), mkFrame('fC', 3)] };
    await sleep(0);
    const order = root.items.map((el) => el.id).join(',');
    doc.remove();
    return { order };
  });

  check('프레임 자식 순열: [fA,fB,fC]→[fB,fA,fC] 순서 보존', frameResult.order === 'fB,fA,fC', `order=${frameResult.order}`);

  await browser.close();
} finally {
  if (server) { try { process.kill(-server.pid); } catch { /* 이미 종료 */ } }
}

console.log(failures === 0 ? 'ALL PASS' : `FAILED: ${failures}`);
process.exit(failures === 0 ? 0 : 1);
