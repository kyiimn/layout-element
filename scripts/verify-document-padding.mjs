// verify-document-padding.mjs — 문서 레벨 padding(새 페이지 기본값) 보존 회귀
//
// 결함 재현 (수정 전): `_layoutStructure()`가 DocumentEngine에 넣을 docData를
// 화이트리스트로 재조립할 때 padding 4면을 빠뜨린다. layout() 1회만 돌아도
// `element.data`(= engine.extractData)에서 문서 레벨 padding이 사라지고,
// 그대로 저장되면 지면 파일의 documentData에서 padding이 유실된다. 이후
// 페이지 추가 다이얼로그의 기본값(`doc.paddingTop ?? 0`)이 0이 되어 새 페이지의
// 여백이 0으로 만들어진다. 페이지(pages[0])의 padding은 영향이 없어 육안으로는
// 드러나지 않는다(사용자 보고: "지면추가 할 때 documentData에 padding 누락").
//
// 검증: 문서 레벨 padding 10/10/10/10을 주입 → layout() → data 읽기 →
// 저장/재로드(JSON round-trip) → data 재주입 → layout() → 다시 읽기.
// 두 시점 모두 문서 레벨 padding이 유지되고, 페이지 padding도 그대로여야 한다.

import { launchBrowser } from './browser-launch.mjs';
import { ensureDevServer } from './lib/dev-server.mjs';
import { createHarness, getPackageRoot } from './lib/harness.mjs';

const pkgRoot = getPackageRoot(import.meta.url);
const PORT = 5227;

let stop;
let browser;
const harness = createHarness();
const { check } = harness;

try {
  const srv = await ensureDevServer({ port: PORT, pkgRoot, reuseCandidates: [], mode: 'stdout', stdoutTimeoutMs: 30000 });
  stop = srv.stop;

  browser = await launchBrowser();
  const page = await browser.newPage();
  await page.goto(`${srv.baseUrl}/examples/virtualization.html`);
  // 요소 정의가 등록될 때까지 결정적으로 대기한다(고정 sleep 금지).
  await page.waitForFunction(() => customElements.get('x-layout-document') !== undefined);

  const r = await page.evaluate(async () => {
    /** @param {Record<string, unknown>} o */
    const pick = (o) => ({
      pt: o.paddingTop,
      pr: o.paddingRight,
      pb: o.paddingBottom,
      pl: o.paddingLeft,
    });

    /**
     * @typedef {{ id: string, width: number, height: number,
     *   paddingTop: number, paddingRight: number, paddingBottom: number, paddingLeft: number,
     *   columns: number[], gap: number, paragraphStyle: object, textStyle: object,
     *   children: unknown[] }} PageLike
     */

    /** @returns {PageLike} */
    const makePage = (id) => ({
      id,
      width: 391,
      height: 545,
      paddingTop: 10,
      paddingRight: 10,
      paddingBottom: 10,
      paddingLeft: 10,
      columns: [381],
      gap: 5,
      paragraphStyle: { lineGap: 1.2 },
      textStyle: { fontSize: 4 },
      children: [],
    });

    const doc = document.createElement('x-layout-document');
    document.body.appendChild(doc);

    /** 지면 생성 경로(InitialLayoutBuilder)와 같은 문서 레벨 기본값을 가진 입력. */
    doc.data = {
      id: 'doc-padding-regression',
      width: 391,
      height: 545,
      paddingTop: 10,
      paddingRight: 10,
      paddingBottom: 10,
      paddingLeft: 10,
      columns: [381],
      gap: 5,
      paragraphStyle: { lineGap: 1.2 },
      textStyle: { fontSize: 4 },
      pages: [makePage('p1')],
    };

    // 편집기 마운트/레이아웃 사이클과 동일: layout()이 문서 데이터를 재조립한다.
    doc.layout();
    doc.engine.ensureCommitted();
    const afterLayout = doc.data;

    // 저장 → 재로드 시뮬레이션 (storage JSON round-trip).
    const reloaded = JSON.parse(JSON.stringify(afterLayout));
    doc.data = reloaded;
    doc.layout();
    doc.engine.ensureCommitted();
    const afterReload = doc.data;

    return {
      afterLayout: pick(afterLayout),
      afterReload: pick(afterReload),
      pageAfterReload: pick(afterReload.pages[0]),
      pageCount: afterReload.pages.length,
      // 편집기 buildPageAddDefaults()의 실제 식 — 새 페이지 여백 기본값.
      addPageDefaults: {
        pt: afterReload.paddingTop ?? 0,
        pr: afterReload.paddingRight ?? 0,
        pb: afterReload.paddingBottom ?? 0,
        pl: afterReload.paddingLeft ?? 0,
      },
    };
  });

  const allTen = (p) => p.pt === 10 && p.pr === 10 && p.pb === 10 && p.pl === 10;
  const fmt = (p) => `${p.pt}/${p.pr}/${p.pb}/${p.pl}`;

  check('layout() 후 문서 레벨 padding 유지', allTen(r.afterLayout), fmt(r.afterLayout));
  check('저장→재로드 후 문서 레벨 padding 유지', allTen(r.afterReload), fmt(r.afterReload));
  check('페이지(pages[0]) padding 보존', allTen(r.pageAfterReload), fmt(r.pageAfterReload));
  check('페이지 수 보존', r.pageCount === 1, String(r.pageCount));
  check('페이지 추가 기본값 = 문서 padding (0 아님)', allTen(r.addPageDefaults), fmt(r.addPageDefaults));

  await browser.close();
  browser = undefined;
} finally {
  if (browser) await browser.close().catch(() => {});
  if (stop) await stop();
}

console.log(harness.failCount === 0 ? 'ALL PASS' : `FAILED: ${harness.failCount}`);
harness.exit();
