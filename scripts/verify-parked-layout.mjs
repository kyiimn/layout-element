// verify-parked-layout.mjs — 문서 레벨 페이지 park × data 재주입 회귀
// 결함 재현 (수정 전): 문서(다중 x-layout-page)에서 가상화가 페이지를 park한 뒤
// data setter(스프레드 변경·undo·저장)가 layout()을 유발하면, `adoptPageEngines`가
// `this.items`(마운트 페이지만)를 편입해 `_pageEngines`(= extractData.pages)가
// 마운트 페이지로 축소 → 이후 data 재주입 시 park된 페이지가 데이터에서 소실된다.
// (사용자 보고: 지면편집 사이드바 동기화 이탈 + 스프레드 변경 시 페이지 소실)
// 수정: adoptPageEngines가 마운트 + park 페이지 엔진을 pageNumber 순서로 편입.
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const PORT = 5213;

function spawnDevServer() {
  const child = spawn('npx', ['vite', '--port', String(PORT), '--strictPort'], {
    stdio: 'pipe',
    detached: true,
  });
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('dev server timeout')), 30000);
    child.stdout.on('data', (d) => {
      if (d.toString().includes('Local:')) { clearTimeout(t); resolve(child); }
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

  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.goto(`http://localhost:${PORT}/examples/virtualization.html`);
  await sleep(800);

  const r = await page.evaluate(async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const doc = document.createElement('x-layout-document');
    document.body.appendChild(doc);
    const mk = (id, n) => ({
      id, pageNumber: n, width: 190, height: 300, columns: 1, gap: 0,
      paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4 },
      children: [{ type: 'frame', id: `${id}-f`, position: 'absolute', left: 10, top: 5, width: 170, height: 90,
        children: { type: 'text-frame', content: `${id}페이지내용입니다가나다라`, paragraphStyle: {}, textStyle: {} } }],
    });
    doc.data = {
      id: 'parked-layout-doc', width: 190, height: 300, columns: 1, gap: 0,
      paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4 },
      pages: [mk('p1', 1), mk('p2', 2), mk('p3', 3), mk('p4', 4), mk('p5', 5), mk('p6', 6)],
    };
    await doc.render();
    await sleep(400);
    const engBefore = doc.engine.pageEngines.length;

    // 가상화: 3페이지 park (layout 미실행 — engine 불변)
    doc.parkPage('p2');
    doc.parkPage('p4');
    doc.parkPage('p6');
    await sleep(100);
    const itemsAfterPark = doc.items.map((p) => p.id).join(',');
    const engAfterPark = doc.engine.pageEngines.length;

    // 스프레드 변경 시뮬레이션 (handleSpreadPagesChange 경로): data 재주입 → layout()
    doc.engine.ensureCommitted();
    const current = doc.data;
    doc.data = { ...current, spreadPages: 2 };
    await sleep(400);
    const engAfterSpread = doc.engine.pageEngines.length;

    doc.engine.ensureCommitted();
    const pagesAfterSpread = doc.data.pages.map((p) => p.id).join(',');

    // (신규) 분리 중 페이지에 자식 데이터 주입 — 새 프레임이 document.data에 보존되는가
    const parkedEntry = doc['_parkedPages'].get('p2');
    const parkedEl = parkedEntry ? parkedEntry.element : null;
    let injectedPreserved = false;
    let injectedCount = -1;
    let sameIdPreserved = false;
    let sameIdLeft = -1;
    if (parkedEl) {
      const base = parkedEl._rawData();
      const children = parkedEl.items.map((e) => e._rawData());
      parkedEl.data = {
        ...base,
        children: [
          ...children,
          { id: 'p2-extra', position: 'absolute', left: 5, top: 5, width: 20, height: 10, children: [] },
        ],
      };
      await sleep(50);
      // 실제 소비 경로: 문서 layout() → _collectPagesData() → parked extractData
      doc.layout();
      doc.engine.ensureCommitted();
      const p2 = doc.data.pages.find((p) => p.id === 'p2');
      injectedCount = p2 ? (p2.children ?? []).length : -1;
      injectedPreserved = p2 ? (p2.children ?? []).some((c) => c.id === 'p2-extra') : false;

      // (신규) 같은 ID 자식의 기하 변경 — 프레임 data setter가 엔진에 반영하는가
      const base2 = parkedEl._rawData();
      const children2 = parkedEl.items.map((e) => e._rawData());
      if (children2.length > 0) {
        children2[0] = { ...children2[0], left: 42 };
        parkedEl.data = { ...base2, children: children2 };
        await sleep(50);
        doc.layout();
        doc.engine.ensureCommitted();
        const p2b = doc.data.pages.find((p) => p.id === 'p2');
        const first = p2b ? (p2b.children ?? [])[0] : null;
        sameIdLeft = first ? first.left : -1;
        sameIdPreserved = sameIdLeft === 42;
      }
    }

    // unpark 후 원복 정합 (park된 페이지 엔진이 여전히 유효)
    for (const id of ['p2', 'p4', 'p6']) doc.unparkPage(id);
    await sleep(300);
    const restoredItems = doc.items.map((p) => p.id).join(',');
    doc.engine.ensureCommitted();
    const restoredPages = doc.data.pages.map((p) => p.id).join(',');

    // 재마운트 위치 — 분리 중 스프레드 변경 시 placeholder 좌표를 복사하지 않으면
    // 분리 요소가 이전 spread 좌표로 복귀한다 (회귀 방어).
    const posOf = (id) => {
      const el = doc.querySelector(`x-layout-page#${id}`);
      return el ? `${el.style.left},${el.style.top}` : '?';
    };
    const restoredPos = { p2: posOf('p2'), p4: posOf('p4'), p6: posOf('p6') };

    // (신규) 페이지 삭제 후 추가 — pageNumber 충돌(개수+1) 방지
    doc.removeChildData('p3');
    const nextPage = mk('p7', 1);
    delete nextPage.pageNumber;
    const added = doc.appendChildData(nextPage);
    await sleep(50);
    const pageNumbers = doc.items.map((p) => p.pageNumber);
    const addedPageNumber = added.pageNumber;
    const pageNumbersUnique = new Set(pageNumbers).size === pageNumbers.length;
    const pageNumbersText = pageNumbers.join(',');

    return {
      engBefore, itemsAfterPark, engAfterPark, engAfterSpread,
      pagesAfterSpread, restoredItems, restoredPages, restoredPos,
      injectedPreserved, injectedCount, sameIdPreserved, sameIdLeft,
      addedPageNumber, pageNumbersUnique, pageNumbers: pageNumbersText,
    };
  });

  check('주입 직후 pageEngines = 6', r.engBefore === 6, String(r.engBefore));
  check('park 후 items = 마운트만 (p1,p3,p5)', r.itemsAfterPark === 'p1,p3,p5', r.itemsAfterPark);
  check('park 직후 pageEngines 6 유지 (layout 미실행)', r.engAfterPark === 6, String(r.engAfterPark));
  check('스프레드 변경(data 재주입) 후 pageEngines = 6', r.engAfterSpread === 6, String(r.engAfterSpread));
  check('스프레드 변경 후 data.pages 6면 보존', r.pagesAfterSpread === 'p1,p2,p3,p4,p5,p6', r.pagesAfterSpread);
  check('분리 중 자식 주입 — document.data에 새 프레임 보존', r.injectedPreserved === true, `children=${r.injectedCount}`);
  check('분리 중 같은 ID 자식 기하 변경 — 엔진 동기화 유지', r.sameIdPreserved === true, `left=${r.sameIdLeft}`);
  check('unpark 후 DOM 순서 보존', r.restoredItems === 'p1,p2,p3,p4,p5,p6', r.restoredItems);
  check('unpark 후 data.pages 6면 보존', r.restoredPages === 'p1,p2,p3,p4,p5,p6', r.restoredPages);
  check('unpark 후 위치 보존 (p2 — spread 2: row1 col0)', r.restoredPos.p2 === '0mm,330mm', r.restoredPos.p2);
  check('unpark 후 위치 보존 (p4 — spread 2: row2 col0)', r.restoredPos.p4 === '0mm,660mm', r.restoredPos.p4);
  check('unpark 후 위치 보존 (p6 — spread 2: row3 col0)', r.restoredPos.p6 === '0mm,990mm', r.restoredPos.p6);
  check('페이지 삭제 후 추가 — pageNumber 최대+1', r.addedPageNumber === 7, `added=${r.addedPageNumber}`);
  check('페이지 삭제 후 추가 — pageNumber 유일', r.pageNumbersUnique === true, r.pageNumbers);

  await browser.close();
} finally {
  if (server) process.kill(-server.pid);
}

console.log(failures === 0 ? 'ALL PASS' : `FAILED: ${failures}`);
process.exit(failures === 0 ? 0 : 1);
