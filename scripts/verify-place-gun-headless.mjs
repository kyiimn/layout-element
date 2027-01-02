/**
 * 헤드리스 Place Gun API 정합성 검증 (브라우저) — docs/EDITING_PLACE_GUN.md.
 *
 * 새로 구현된 headless 배치 표면을 검증한다:
 * - `PlaceGunController.planItem`/`placeItem` (요소 직접 전달 — frame/page/td)
 * - `EditManager.planPlaceGunItem`/`placeGunItem` (id 기반 — frame/page id 해석)
 *
 * 핵심 계약 (headless 경로가 하지 않는 것):
 * - 큐 미소비 (`placeGunItems` 불변)
 * - 커서 미변경 (`pageEl.style.cursor` 불변)
 * - `placeGunBefore`/`placeGunAfter`/`layoutAdd` 미발행 (클릭 경로 소유)
 * - element 항목 큐 원본 불변 (클릭 경로가 복제본에 위치를 패치)
 *
 * 픽스처는 `x-layout-document` > `x-layout-page#page` 구조 — id 기반 타깃 해석이
 * manager.pageEl(문서 요소) 하위 트리에서 `#id`를 조회하므로 페이지 id('page')
 * 해석은 문서가 페이지를 자식으로 소유해야 성립한다.
 *
 * @example
 * ```bash
 * npx tsx scripts/verify-place-gun-headless.mjs   # ALL PASS (서버 없으면 자동 기동)
 * ```
 *
 * @file scripts/verify-place-gun-headless.mjs
 */
import { launchBrowser } from './browser-launch.mjs';
import { ensureDevServer } from './lib/dev-server.mjs';
import { createHarness, getPackageRoot } from './lib/harness.mjs';

const pkgRoot = getPackageRoot(import.meta.url);
const BASE_PORT = 5231;

const { baseUrl, stop } = await ensureDevServer({
  port: BASE_PORT,
  pkgRoot,
  probeOptions: { path: '/examples/place-gun-headless.html', expectedText: '<title>Place Gun Headless Verify</title>' },
});

const harness = createHarness();
const { check, failures } = harness;
const pageErrors = [];
let browser;
try {
  browser = await launchBrowser();
  const page = await browser.newPage();
  await page.setViewportSize({ width: 1600, height: 1000 });
  page.on('pageerror', err => { pageErrors.push(err.message); console.error('[pageerror]', err.message); });

  const approx = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

  // ── 픽스처/항목 팩토리 (Node 측 — evaluate 직렬화 대상) ──────────────────────
  const IMG_1PX = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

  const textChild = (id, content) => ({
    id, type: 'text-frame', content, column: 1, gap: 0, paragraphStyle: {}, textStyle: {},
  });
  const imageChild = (id) => ({ id, type: 'image' });
  const abs = (id, left, top, width, height, extra = {}) => ({
    type: 'frame', id, position: 'absolute', left, top, width, height, zIndex: 1, ...extra,
  });

  function basePageData() {
    return {
      id: 'page',
      width: 190, height: 260, columns: 6, gap: 3,
      paddingTop: 10, paddingBottom: 10, paddingLeft: 10, paddingRight: 10,
      paragraphStyle: { lineGap: 1.2 },
      textStyle: { fontSize: 4, fontFamily: 'Myoungjo' },
      children: [
        abs('pg-f1', 15, 15, 50, 30, { children: textChild('pg-f1-txt', '폴백 문단') }),
        abs('ga', 15, 55, 120, 50, {
          role: 'group-article',
          children: [
            abs('ga-title', 0, 0, 60, 20, { role: 'title', children: textChild('ga-title-txt', '구 제목') }),
            abs('ga-body', 0, 22, 60, 26, { role: 'body', children: textChild('ga-body-txt', '구 본문') }),
          ],
        }),
        abs('ga2', 15, 110, 60, 28, {
          role: 'group-article',
          children: [
            abs('ga2-title', 0, 0, 58, 20, { role: 'title', children: textChild('ga2-title-txt', '구 제목2') }),
          ],
        }),
        abs('r-title', 80, 15, 60, 18, { role: 'title', children: textChild('r-title-txt', '구 제목') }),
        abs('r-body', 80, 40, 60, 18, { role: 'body', children: textChild('r-body-txt', '구 본문') }),
        abs('f-empty', 145, 15, 30, 18),
        abs('gi', 15, 150, 90, 40, {
          role: 'group-image',
          children: [
            abs('gi-img', 0, 0, 40, 25, { role: 'image', children: imageChild('gi-img-el') }),
            abs('gi-cap', 0, 27, 40, 12, { role: 'caption', children: textChild('gi-cap-txt', '구 캡션') }),
          ],
        }),
        abs('r-image', 110, 150, 30, 18, { role: 'image', children: imageChild('r-image-el') }),
        abs('r-caption', 145, 150, 30, 18, { role: 'caption', children: textChild('r-caption-txt', '구 캡션') }),
        abs('f-img', 110, 172, 30, 18, { children: imageChild('f-img-el') }),
        abs('f-cap', 145, 172, 30, 18, { children: textChild('f-cap-txt', '구 캡션') }),
        abs('ga-locked', 145, 60, 30, 30, {
          role: 'group-article', lock: true,
          children: [
            abs('ga-locked-title', 0, 0, 28, 12, { role: 'title', children: textChild('ga-locked-title-txt', '잠금 제목') }),
            abs('ga-locked-body', 0, 14, 28, 14, { role: 'body', children: textChild('ga-locked-body-txt', '잠금 본문') }),
          ],
        }),
        abs('ga3', 145, 100, 30, 30, {
          role: 'group-article',
          children: [
            abs('ga3-title', 0, 0, 28, 12, { role: 'title', lock: true, children: textChild('ga3-title-txt', '잠금 제목') }),
            abs('ga3-body', 0, 14, 28, 14, { role: 'body', children: textChild('ga3-body-txt', '본문') }),
          ],
        }),
        abs('anc-locked', 175, 15, 12, 40, {
          lock: true,
          children: [
            abs('anc-locked-child', 0, 0, 10, 18, { children: textChild('anc-locked-txt', '조상 잠금') }),
            abs('anc-locked-empty', 0, 20, 10, 18),
          ],
        }),
        abs('anc-hidden', 175, 60, 12, 40, {
          visible: false,
          children: abs('anc-hidden-child', 0, 0, 10, 18, { children: textChild('anc-hidden-txt', '조상 숨김') }),
        }),
        abs('nested-outer', 145, 135, 30, 25, {
          children: abs('nested-inner', 0, 0, 28, 22, { children: textChild('nested-txt', '중첩 문단') }),
        }),
        abs('elem-container', 15, 200, 60, 40),
        {
          type: 'frame', id: 'elem-static-container', position: 'static',
          left: 0, top: 20, width: 3, height: 8, zIndex: 1,
        },
        abs('elem-locked', 90, 200, 30, 30, { lock: true }),
        abs('elem-hidden', 135, 200, 30, 30, { visible: false }),
        abs('pg-table-empty', 75, 235, 30, 25, {
          children: {
            id: 'pg-tbl2', type: 'table', colWidths: [30],
            children: [{
              id: 'pg-tr2', type: 'tr', height: 25,
              children: [{ type: 'td', children: [] }],
            }],
          },
        }),
        abs('pg-table-frame', 90, 235, 50, 25, {
          children: {
            id: 'pg-tbl', type: 'table', colWidths: [25, 25],
            children: [
              {
                id: 'pg-tr', type: 'tr', height: 25,
                children: [
                  { type: 'td', children: [{ type: 'frame', id: 'pg-cell-a', position: 'static', left: 0, top: 0, width: 1, height: 1, zIndex: 1 }] },
                  { type: 'td', children: [{ type: 'frame', id: 'pg-cell-b', position: 'static', left: 0, top: 0, width: 1, height: 1, zIndex: 1 }] },
                ],
              },
            ],
          },
        }),
      ],
    };
  }

  const artItem = (uid, { title = '새 제목', body = '새 본문', byline = '' } = {}) => ({
    contentType: 'text', subType: 'article', title: `기사 ${uid}`, sourceId: uid,
    content: { uid, title, body, byline },
  });
  const imgItem = (uid, { caption = '새 캡션', url = IMG_1PX, width = 100, height = 50, dpi = 72, ad = false } = {}) => ({
    contentType: 'image', subType: ad ? 'ad' : 'image', title: `이미지 ${uid}`, sourceId: uid,
    content: { uid, caption, url, width, height, dpi },
  });
  const elemItem = (uid, { position = 'absolute', left = 2, top = 2, width = 20, height = 10 } = {}) => ({
    contentType: 'element', subType: 'element', title: `요소 ${uid}`, sourceId: uid,
    content: { uid, position, frameData: { type: 'frame', position, left, top, width, height } },
  });
  const styleItem = (uid, textStyle = { fontSize: 9 }) => ({
    contentType: 'style', subType: 'style', title: `스타일 ${uid}`, sourceId: uid,
    content: { uid, textStyle, paragraphStyle: {} },
  });

  // ── 페이지 로드 + 픽스처/헬퍼 주입 ────────────────────────────────────────────
  await page.goto(`${baseUrl}/examples/place-gun-headless.html`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => window.pgHeadlessReady === true, { timeout: 30_000 });

  await page.evaluate((data) => {
    document.getElementById('page').data = data;
  }, basePageData());
  await page.waitForTimeout(150);

  await page.evaluate(() => {
    const pageEl = document.getElementById('page');
    const manager = window.__pgHeadless.getManager();
    const controller = new window.__pgHeadless.PlaceGunController(manager);
    window.__pg = { pageEl, manager, controller };
    window.__pgCounters = { before: 0, after: 0, layoutAdd: 0 };
    manager.addEventListener('placeGunBefore', () => { window.__pgCounters.before += 1; });
    manager.addEventListener('placeGunAfter', (event) => {
      window.__pgCounters.after += 1;
      window.__pgCounters.lastAfterSuccess = event.placeGunAfterDetail?.success ?? null;
    });
    manager.addEventListener('layoutAdd', () => { window.__pgCounters.layoutAdd += 1; });
  });

  // ═══ 1. 기사 group-article (title+body) ═══
  console.log('\n[1] 기사 group-article (title+body)');
  {
    const item = artItem('a1', { title: '제목1', body: '본문1' });
    const r = await page.evaluate((item) => {
      const { controller } = window.__pg;
      const target = document.getElementById('ga-body');
      const plan = controller.planItem(target, item);
      const place = controller.placeItem(target, item);
      const group = document.getElementById('ga');
      return {
        planOk: plan.ok, planKind: plan.ok ? plan.kind : null,
        planMode: plan.ok ? plan.mode : null, planReason: plan.ok ? null : plan.reason,
        targetsLen: plan.ok && plan.kind === 'text' ? plan.targets.length : -1,
        groupFrameSame: plan.ok && plan.kind === 'text' ? plan.groupFrame === group : false,
        missingRoles: plan.ok ? plan.missingRoles : null,
        placed: place.placed,
        titleUid: document.getElementById('ga-title').contentUid,
        bodyUid: document.getElementById('ga-body').contentUid,
        memberIncludes: Array.isArray(group.groupMember) && group.groupMember.includes(item.sourceId),
        affectedLen: place.affectedFrameIds.length,
      };
    }, item);
    check('1a. plan ok + kind text + mode article-group',
      r.planOk === true && r.planKind === 'text' && r.planMode === 'article-group',
      `ok=${r.planOk} kind=${r.planKind} mode=${r.planMode} reason=${r.planReason}`);
    check('1b. targets.length 2 + groupFrame 일치',
      r.targetsLen === 2 && r.groupFrameSame === true, `targets=${r.targetsLen} group=${r.groupFrameSame}`);
    check('1c. missingRoles 빈 배열',
      Array.isArray(r.missingRoles) && r.missingRoles.length === 0, JSON.stringify(r.missingRoles));
    check('1d. place placed true', r.placed === true);
    check('1e. title/body frame contentUid === uid',
      r.titleUid === item.sourceId && r.bodyUid === item.sourceId, `title=${r.titleUid} body=${r.bodyUid}`);
    check('1f. groupMember에 uid 포함', r.memberIncludes === true);
    check('1g. affectedFrameIds.length 2', r.affectedLen === 2, `len=${r.affectedLen}`);
  }

  // ═══ 2. 기사 group-article (title만) ═══
  console.log('\n[2] 기사 group-article (title만 — body 누락)');
  {
    const item = artItem('a2', { title: '제목2' });
    const r = await page.evaluate((item) => {
      const { controller } = window.__pg;
      const target = document.getElementById('ga2-title');
      const plan = controller.planItem(target, item);
      const place = controller.placeItem(target, item);
      const group = document.getElementById('ga2');
      return {
        planOk: plan.ok, planMode: plan.ok ? plan.mode : null,
        missingRoles: plan.ok ? plan.missingRoles : null,
        targetsLen: plan.ok && plan.kind === 'text' ? plan.targets.length : -1,
        placed: place.placed,
        affectedLen: place.affectedFrameIds.length,
        titleUid: document.getElementById('ga2-title').contentUid,
        memberIncludes: Array.isArray(group.groupMember) && group.groupMember.includes(item.sourceId),
      };
    }, item);
    check('2a. plan ok + mode article-group', r.planOk === true && r.planMode === 'article-group',
      `ok=${r.planOk} mode=${r.planMode}`);
    check('2b. missingRoles === [body]',
      Array.isArray(r.missingRoles) && r.missingRoles.length === 1 && r.missingRoles[0] === 'body',
      JSON.stringify(r.missingRoles));
    check('2c. place placed true (부분 주입 허용)', r.placed === true);
    check('2d. affectedFrameIds.length 1', r.affectedLen === 1, `len=${r.affectedLen}`);
    check('2e. title contentUid 기록 + groupMember 포함',
      r.titleUid === item.sourceId && r.memberIncludes === true, `title=${r.titleUid} member=${r.memberIncludes}`);
  }

  // ═══ 3. 기사 role title ═══
  console.log('\n[3] 기사 role title');
  {
    const item = artItem('a3', { title: '제목3', body: '본문3' });
    const r = await page.evaluate((item) => {
      const { controller } = window.__pg;
      const target = document.getElementById('r-title');
      const plan = controller.planItem(target, item);
      const place = controller.placeItem(target, item);
      return {
        planOk: plan.ok, planMode: plan.ok ? plan.mode : null,
        placed: place.placed,
        text: document.querySelector('#r-title x-layout-text-frame').content,
      };
    }, item);
    check('3a. plan mode article-role', r.planOk === true && r.planMode === 'article-role',
      `ok=${r.planOk} mode=${r.planMode}`);
    check('3b. place → 제목 텍스트 주입', r.placed === true && r.text === item.content.title,
      `placed=${r.placed} text=${JSON.stringify(r.text)}`);
  }

  // ═══ 4. 기사 role body (byline 결합) ═══
  console.log('\n[4] 기사 role body (byline `\\t{byline}` 결합)');
  {
    const item = artItem('a4', { title: '제목4', body: '본문4', byline: '홍길동 기자' });
    const r = await page.evaluate((item) => {
      const { controller } = window.__pg;
      const target = document.getElementById('r-body');
      const plan = controller.planItem(target, item);
      const place = controller.placeItem(target, item);
      const text = document.querySelector('#r-body x-layout-text-frame').content;
      return {
        planMode: plan.ok ? plan.mode : null,
        placed: place.placed,
        text,
        endsWithByline: typeof text === 'string' && text.endsWith('\t' + item.content.byline),
      };
    }, item);
    check('4a. plan mode article-role', r.planMode === 'article-role', `mode=${r.planMode}`);
    check('4b. place → 본문 + `\\t{byline}` 결합 주입',
      r.placed === true && r.endsWithByline === true,
      `placed=${r.placed} text=${JSON.stringify(r.text)}`);
  }

  // ═══ 5. 기사 fallback (role none + text frame) ═══
  console.log('\n[5] 기사 fallback (role none + text frame)');
  {
    const item = artItem('a5', { title: '제목5', body: '본문5' });
    const r = await page.evaluate((item) => {
      const { controller } = window.__pg;
      const target = document.getElementById('pg-f1');
      const plan = controller.planItem(target, item);
      const place = controller.placeItem(target, item);
      return {
        planOk: plan.ok, planMode: plan.ok ? plan.mode : null,
        placed: place.placed,
        text: document.querySelector('#pg-f1 x-layout-text-frame').content,
      };
    }, item);
    check('5a. plan mode article-fallback', r.planOk === true && r.planMode === 'article-fallback',
      `ok=${r.planOk} mode=${r.planMode}`);
    check('5b. place → 본문 주입', r.placed === true && r.text === item.content.body,
      `placed=${r.placed} text=${JSON.stringify(r.text)}`);
  }

  // ═══ 6. 기사 no-content-element ═══
  console.log('\n[6] 기사 text frame 없음 → no-content-element');
  {
    const item = artItem('a6');
    const r = await page.evaluate((item) => {
      const { controller } = window.__pg;
      const target = document.getElementById('f-empty');
      const plan = controller.planItem(target, item);
      const place = controller.placeItem(target, item);
      return { planOk: plan.ok, reason: plan.ok ? null : plan.reason, placed: place.placed };
    }, item);
    check('6a. plan ok false + reason no-content-element',
      r.planOk === false && r.reason === 'no-content-element', `ok=${r.planOk} reason=${r.reason}`);
    check('6b. place placed false (throw 없음)', r.placed === false, `placed=${r.placed}`);
  }

  // ═══ 7. 이미지 group-image (image+caption) ═══
  console.log('\n[7] 이미지 group-image (image+caption)');
  {
    const item = imgItem('i7', { caption: '캡션7', width: 100, height: 50, dpi: 72 });
    const r = await page.evaluate((item) => {
      const { controller } = window.__pg;
      const target = document.getElementById('gi-img');
      const plan = controller.planItem(target, item);
      const place = controller.placeItem(target, item);
      const group = document.getElementById('gi');
      const imgEl = document.querySelector('#gi-img x-layout-image');
      return {
        planOk: plan.ok, planKind: plan.ok ? plan.kind : null,
        planMode: plan.ok ? plan.mode : null,
        targetsLen: plan.ok && plan.kind === 'image' ? plan.targets.length : -1,
        missingRoles: plan.ok ? plan.missingRoles : null,
        placed: place.placed,
        url: imgEl ? imgEl.data.url : null,
        caption: document.querySelector('#gi-cap x-layout-text-frame').content,
        imgUid: document.getElementById('gi-img').contentUid,
        capUid: document.getElementById('gi-cap').contentUid,
        memberIncludes: Array.isArray(group.groupMember) && group.groupMember.includes(item.sourceId),
        originalWidth: imgEl ? imgEl.data.originalWidth : null,
        expectedWidth: (item.content.width / item.content.dpi) * 25.4,
      };
    }, item);
    check('7a. plan ok + kind image + mode image-group',
      r.planOk === true && r.planKind === 'image' && r.planMode === 'image-group',
      `ok=${r.planOk} kind=${r.planKind} mode=${r.planMode}`);
    check('7b. targets.length 2 + missingRoles []',
      r.targetsLen === 2 && Array.isArray(r.missingRoles) && r.missingRoles.length === 0,
      `targets=${r.targetsLen} missing=${JSON.stringify(r.missingRoles)}`);
    check('7c. place placed true', r.placed === true);
    check('7d. image 요소 url 주입', r.placed === true && r.url === item.content.url, `url=${r.url}`);
    check('7e. 캡션 텍스트 주입', r.caption === item.content.caption, `caption=${JSON.stringify(r.caption)}`);
    check('7f. image/caption frame contentUid 기록',
      r.imgUid === item.sourceId && r.capUid === item.sourceId, `img=${r.imgUid} cap=${r.capUid}`);
    check('7g. groupMember에 uid 포함', r.memberIncludes === true);
    check('7h. originalWidth === width/dpi*25.4',
      r.originalWidth !== null && approx(r.originalWidth, r.expectedWidth),
      `ow=${r.originalWidth} expect=${r.expectedWidth}`);
  }

  // ═══ 8. 이미지 role image / role caption ═══
  console.log('\n[8] 이미지 role image / role caption');
  {
    const r8a = await page.evaluate((item) => {
      const { controller } = window.__pg;
      const target = document.getElementById('r-image');
      const plan = controller.planItem(target, item);
      const place = controller.placeItem(target, item);
      const imgEl = document.querySelector('#r-image x-layout-image');
      return {
        planMode: plan.ok ? plan.mode : null,
        placed: place.placed,
        url: imgEl ? imgEl.data.url : null,
      };
    }, imgItem('i8a', { caption: '캡션8a' }));
    check('8a-1. role image plan mode image-role', r8a.planMode === 'image-role', `mode=${r8a.planMode}`);
    check('8a-2. role image place → url 주입',
      r8a.placed === true && r8a.url === IMG_1PX, `placed=${r8a.placed} url=${r8a.url}`);

    const r8b = await page.evaluate((item) => {
      const { controller } = window.__pg;
      const target = document.getElementById('r-caption');
      const plan = controller.planItem(target, item);
      const place = controller.placeItem(target, item);
      return {
        planMode: plan.ok ? plan.mode : null,
        placed: place.placed,
        caption: document.querySelector('#r-caption x-layout-text-frame').content,
      };
    }, imgItem('i8b', { caption: '캡션8b' }));
    check('8b-1. role caption plan mode image-role', r8b.planMode === 'image-role', `mode=${r8b.planMode}`);
    check('8b-2. role caption place → 캡션 주입',
      r8b.placed === true && r8b.caption === '캡션8b', `placed=${r8b.placed} caption=${JSON.stringify(r8b.caption)}`);
  }

  // ═══ 9. 이미지 fallback (image 요소 / text frame) ═══
  console.log('\n[9] 이미지 fallback (image 요소 우선 / text frame 캡션)');
  {
    const r9a = await page.evaluate((item) => {
      const { controller } = window.__pg;
      const target = document.getElementById('f-img');
      const plan = controller.planItem(target, item);
      const place = controller.placeItem(target, item);
      const imgEl = document.querySelector('#f-img x-layout-image');
      return {
        planOk: plan.ok, planMode: plan.ok ? plan.mode : null,
        contentKind: plan.ok && plan.kind === 'image' ? plan.targets[0].contentKind : null,
        placed: place.placed,
        url: imgEl ? imgEl.data.url : null,
      };
    }, imgItem('i9a', { caption: '캡션9a' }));
    check('9a-1. image 요소 fallback plan mode image-fallback',
      r9a.planOk === true && r9a.planMode === 'image-fallback', `ok=${r9a.planOk} mode=${r9a.planMode}`);
    check('9a-2. image 요소 fallback place → url 주입',
      r9a.placed === true && r9a.url === IMG_1PX, `placed=${r9a.placed} url=${r9a.url}`);

    const r9b = await page.evaluate((item) => {
      const { controller } = window.__pg;
      const target = document.getElementById('f-cap');
      const plan = controller.planItem(target, item);
      const place = controller.placeItem(target, item);
      return {
        planOk: plan.ok, planMode: plan.ok ? plan.mode : null,
        contentKind: plan.ok && plan.kind === 'image' ? plan.targets[0].contentKind : null,
        placed: place.placed,
        caption: document.querySelector('#f-cap x-layout-text-frame').content,
      };
    }, imgItem('i9b', { caption: '캡션9b' }));
    check('9b-1. text frame fallback plan mode image-fallback',
      r9b.planOk === true && r9b.planMode === 'image-fallback' && r9b.contentKind === 'fallback',
      `ok=${r9b.planOk} mode=${r9b.planMode} kind=${r9b.contentKind}`);
    check('9b-2. text frame fallback place → 캡션 주입',
      r9b.placed === true && r9b.caption === '캡션9b', `placed=${r9b.placed} caption=${JSON.stringify(r9b.caption)}`);
  }

  // ═══ 10. 이미지 subType ad ═══
  console.log('\n[10] 이미지 subType ad (mode ad-* 치환)');
  {
    const item = imgItem('i10', { caption: '광고10', ad: true });
    const r = await page.evaluate((item) => {
      const { controller } = window.__pg;
      const target = document.getElementById('f-img');
      const plan = controller.planItem(target, item);
      const place = controller.placeItem(target, item);
      return { planOk: plan.ok, planMode: plan.ok ? plan.mode : null, placed: place.placed };
    }, item);
    check('10a. plan mode가 ad-로 시작',
      r.planOk === true && typeof r.planMode === 'string' && r.planMode.startsWith('ad-'),
      `ok=${r.planOk} mode=${r.planMode}`);
    check('10b. place placed true (image와 동일 경로)', r.placed === true, `placed=${r.placed}`);
    const modes = await page.evaluate(({ groupItem, roleItem }) => {
      const { controller } = window.__pg;
      const groupPlan = controller.planItem(document.getElementById('gi-cap'), groupItem);
      const rolePlan = controller.planItem(document.getElementById('r-image'), roleItem);
      return {
        group: groupPlan.ok && groupPlan.kind === 'image' ? groupPlan.mode : null,
        role: rolePlan.ok && rolePlan.kind === 'image' ? rolePlan.mode : null,
      };
    }, { groupItem: imgItem('i10g', { ad: true }), roleItem: imgItem('i10r', { ad: true }) });
    check('10c. ad-group mode 치환', modes.group === 'ad-group', `mode=${modes.group}`);
    check('10d. ad-role mode 치환', modes.role === 'ad-role', `mode=${modes.role}`);
  }

  // ═══ 11. element frame-id 컨테이너 ═══
  console.log('\n[11] element frame-id 컨테이너 (manager id 경로)');
  {
    const item = elemItem('e11', { left: 2, top: 2, width: 20, height: 10 });
    const r = await page.evaluate((item) => {
      const { manager } = window.__pg;
      const plan = manager.planPlaceGunItem('elem-container', item);
      const place = manager.placeGunItem('elem-container', item);
      return {
        planOk: plan.ok, planKind: plan.ok ? plan.kind : null, planReason: plan.ok ? null : plan.reason,
        rectFinite: plan.ok && plan.kind === 'element'
          ? [plan.rect.left, plan.rect.top, plan.rect.width, plan.rect.height].every(Number.isFinite)
          : false,
        placed: place.placed,
        createdLen: place.createdFrameIds.length,
        affectedLen: place.affectedFrameIds.length,
      };
    }, item);
    check('11a. plan ok + kind element + rect 존재',
      r.planOk === true && r.planKind === 'element' && r.rectFinite === true,
      `ok=${r.planOk} kind=${r.planKind} reason=${r.planReason} rectFinite=${r.rectFinite}`);
    check('11b. place placed true + createdFrameIds.length 1 + affectedFrameIds []',
      r.placed === true && r.createdLen === 1 && r.affectedLen === 0,
      `placed=${r.placed} created=${r.createdLen} affected=${r.affectedLen}`);
  }

  // ═══ 12. element page-id 컨테이너 ═══
  console.log('\n[12] element page-id 컨테이너 (manager id 경로)');
  {
    const item = elemItem('e12', { left: 2, top: 2, width: 20, height: 10 });
    const r = await page.evaluate((item) => {
      const { manager } = window.__pg;
      const plan = manager.planPlaceGunItem('page', item);
      const place = manager.placeGunItem('page', item);
      return {
        planOk: plan.ok, planKind: plan.ok ? plan.kind : null, planReason: plan.ok ? null : plan.reason,
        rectFinite: plan.ok && plan.kind === 'element'
          ? [plan.rect.left, plan.rect.top, plan.rect.width, plan.rect.height].every(Number.isFinite)
          : false,
        placed: place.placed,
        createdLen: place.createdFrameIds.length,
        affectedLen: place.affectedFrameIds.length,
      };
    }, item);
    check('12a. plan ok + kind element + rect 존재',
      r.planOk === true && r.planKind === 'element' && r.rectFinite === true,
      `ok=${r.planOk} kind=${r.planKind} reason=${r.planReason} rectFinite=${r.rectFinite}`);
    check('12b. place placed true + createdFrameIds.length 1 + affectedFrameIds []',
      r.placed === true && r.createdLen === 1 && r.affectedLen === 0,
      `placed=${r.placed} created=${r.createdLen} affected=${r.affectedLen}`);
  }

  // ═══ 13. element out-of-bounds 클램프 ═══
  console.log('\n[13] element out-of-bounds 클램프');
  {
    const rAbs = await page.evaluate((item) => {
      const { controller } = window.__pg;
      const target = document.getElementById('elem-container');
      const plan = controller.planItem(target, item);
      const model = target.model;
      const ew = model ? model.editableWidth : NaN;
      const eh = model ? model.editableHeight : NaN;
      if (!plan.ok || plan.kind !== 'element') {
        return { ok: false, reason: plan.ok ? null : plan.reason };
      }
      const { left, top, width, height } = plan.rect;
      return {
        ok: true, left, top, width, height,
        within: left >= 0 && top >= 0 && left + width <= ew + 1e-6 && top + height <= eh + 1e-6,
        ew, eh,
      };
    }, elemItem('e13a', { left: 500, top: 400, width: 100, height: 50 }));
    check('13a. absolute 클램프 — rect가 컨테이너 경계 내',
      rAbs.ok === true && rAbs.within === true,
      `rect=(${rAbs.left},${rAbs.top},${rAbs.width},${rAbs.height}) editable=(${rAbs.ew},${rAbs.eh})`);

    const rStatic = await page.evaluate((item) => {
      const { controller } = window.__pg;
      const target = document.getElementById('elem-static-container');
      const plan = controller.planItem(target, item);
      const model = target.model;
      const columnCount = model ? model.columnCount : NaN;
      const lineCount = model && model.lineHeight > 0
        ? Math.floor(Math.round(((model.editableTextHeight - model.fontSize) / model.lineHeight) * 1e6) / 1e6) + 1
        : NaN;
      if (!plan.ok || plan.kind !== 'element') {
        return { ok: false, reason: plan.ok ? null : plan.reason };
      }
      const { left, top, width, height } = plan.rect;
      return {
        ok: true, left, top, width, height, columnCount, lineCount,
        integer: Number.isInteger(left) && Number.isInteger(top) && Number.isInteger(width) && Number.isInteger(height),
        within: left >= 0 && top >= 0 && left + width <= columnCount + 1e-6 && top + height <= lineCount + 1e-6,
      };
    }, elemItem('e13b', { position: 'static', left: 999, top: 999, width: 999, height: 999 }));
    check('13b. static 클램프 — 정수 그리드 좌표가 컬럼/라인 경계 내',
      rStatic.ok === true && rStatic.integer === true && rStatic.within === true,
      `rect=(${rStatic.left},${rStatic.top},${rStatic.width},${rStatic.height}) grid=(${rStatic.columnCount}cols,${rStatic.lineCount}lines)`);
  }

  // ═══ 14. element absolute/static 배치 ═══
  console.log('\n[14] element absolute/static 배치');
  {
    const rAbs = await page.evaluate((item) => {
      const { controller } = window.__pg;
      const target = document.getElementById('elem-container');
      const place = controller.placeItem(target, item);
      return { placed: place.placed, createdLen: place.createdFrameIds.length };
    }, elemItem('e14a', { left: 2, top: 2, width: 20, height: 10 }));
    check('14a. absolute place placed true', rAbs.placed === true && rAbs.createdLen === 1,
      `placed=${rAbs.placed} created=${rAbs.createdLen}`);

    const rStatic = await page.evaluate((item) => {
      const { controller } = window.__pg;
      const target = document.getElementById('elem-static-container');
      const place = controller.placeItem(target, item);
      return { placed: place.placed, createdLen: place.createdFrameIds.length };
    }, elemItem('e14b', { position: 'static', left: 0, top: 0, width: 1, height: 1 }));
    check('14b. static place placed true', rStatic.placed === true && rStatic.createdLen === 1,
      `placed=${rStatic.placed} created=${rStatic.createdLen}`);
  }

  // ═══ 15. element 테이블 셀 컨테이너 (컨트롤러 직접) ═══
  console.log('\n[15] element 테이블 셀 컨테이너 (static 1×1 / absolute 보존 / 가드)');
  {
    const r = await page.evaluate(({ staticItem, absoluteItem }) => {
      const { controller } = window.__pg;
      const emptyCell = document.querySelector('#pg-table-empty x-layout-td');
      const filledCell = document.querySelector('#pg-table-frame x-layout-td');
      const reasonOf = (plan) => (plan.ok ? null : plan.reason);

      const staticEmptyPlan = controller.planItem(emptyCell, staticItem);
      const staticFilledPlan = controller.planItem(filledCell, staticItem);
      const absolutePlan = controller.planItem(filledCell, absoluteItem);
      const staticPlace = controller.placeItem(emptyCell, staticItem);
      const absolutePlace = controller.placeItem(filledCell, absoluteItem);

      const model = filledCell.model;
      const width = Math.max(1, Math.min(10, model.editableWidth));
      const height = Math.max(1, Math.min(8, model.editableHeight));
      const expected = {
        width,
        height,
        left: Math.max(0, Math.min(5, Math.max(0, model.editableWidth - width))),
        top: Math.max(0, Math.min(5, Math.max(0, model.editableHeight - height))),
      };

      return {
        staticRect: staticEmptyPlan.ok && staticEmptyPlan.kind === 'element' ? staticEmptyPlan.rect : null,
        staticFilledReason: reasonOf(staticFilledPlan),
        absoluteRect: absolutePlan.ok && absolutePlan.kind === 'element' ? absolutePlan.rect : null,
        expected,
        staticPlaced: staticPlace.placed,
        absolutePlaced: absolutePlace.placed,
      };
    }, {
      staticItem: elemItem('e15s', { position: 'static', left: 5, top: 5, width: 10, height: 8 }),
      absoluteItem: elemItem('e15a', { position: 'absolute', left: 5, top: 5, width: 10, height: 8 }),
    });
    check('15a. static(빈 셀) → rect {0,0,1,1}',
      r.staticRect !== null
        && r.staticRect.left === 0 && r.staticRect.top === 0
        && r.staticRect.width === 1 && r.staticRect.height === 1,
      `rect=${JSON.stringify(r.staticRect)}`);
    check('15b. static(내용 있는 셀) → unsupported-target',
      r.staticFilledReason === 'unsupported-target', `reason=${r.staticFilledReason}`);
    check('15c. absolute(셀) → 저장 mm 크기 보존 (1×1 아님)',
      r.absoluteRect !== null
        && r.absoluteRect.left === r.expected.left && r.absoluteRect.top === r.expected.top
        && r.absoluteRect.width === r.expected.width && r.absoluteRect.height === r.expected.height
        && r.absoluteRect.width > 1 && r.absoluteRect.height > 1,
      `rect=${JSON.stringify(r.absoluteRect)} expected=${JSON.stringify(r.expected)}`);
    check('15d. place: static(true) / absolute(true)',
      r.staticPlaced === true && r.absolutePlaced === true,
      `static=${r.staticPlaced} absolute=${r.absolutePlaced}`);
  }

  console.log('\n[16] element lock/hidden 컨테이너');
  {
    const item = elemItem('e16');
    const r = await page.evaluate((item) => {
      const { controller } = window.__pg;
      const planLocked = controller.planItem(document.getElementById('elem-locked'), item);
      const planHidden = controller.planItem(document.getElementById('elem-hidden'), item);
      return {
        lockedReason: planLocked.ok ? null : planLocked.reason,
        hiddenReason: planHidden.ok ? null : planHidden.reason,
      };
    }, item);
    check('16a. lock 컨테이너 → reason locked', r.lockedReason === 'locked', `reason=${r.lockedReason}`);
    check('16b. visible:false 컨테이너 → reason hidden', r.hiddenReason === 'hidden', `reason=${r.hiddenReason}`);
  }

  // ═══ 17. 스타일 (text frame 보유 frame) ═══
  console.log('\n[17] 스타일 (text frame 보유 frame)');
  {
    const item = styleItem('s17', { fontSize: 9 });
    const r = await page.evaluate((item) => {
      const { controller } = window.__pg;
      const target = document.getElementById('pg-f1');
      const plan = controller.planItem(target, item);
      const place = controller.placeItem(target, item);
      const textFrame = document.querySelector('#pg-f1 x-layout-text-frame');
      return {
        planOk: plan.ok, planKind: plan.ok ? plan.kind : null, planMode: plan.ok ? plan.mode : null,
        placed: place.placed,
        affected: place.affectedFrameIds,
        fontSize: textFrame ? textFrame.textStyle.fontSize : null,
      };
    }, item);
    check('17a. plan ok + kind style', r.planOk === true && r.planKind === 'style' && r.planMode === 'style',
      `ok=${r.planOk} kind=${r.planKind} mode=${r.planMode}`);
    check('17b. place placed true + affectedFrameIds [frameId]',
      r.placed === true && Array.isArray(r.affected) && r.affected.length === 1 && r.affected[0] === 'pg-f1',
      `placed=${r.placed} affected=${JSON.stringify(r.affected)}`);
    check('17c. textFrame.textStyle.fontSize === 9', r.fontSize === 9, `fontSize=${r.fontSize}`);
  }

  // ═══ 18. 스타일 no-content-element ═══
  console.log('\n[18] 스타일 text frame 없음 → no-content-element');
  {
    const item = styleItem('s18');
    const r = await page.evaluate((item) => {
      const { controller } = window.__pg;
      const plan = controller.planItem(document.getElementById('f-empty'), item);
      return { planOk: plan.ok, reason: plan.ok ? null : plan.reason };
    }, item);
    check('18a. plan ok false + reason no-content-element',
      r.planOk === false && r.reason === 'no-content-element', `ok=${r.planOk} reason=${r.reason}`);
  }

  // ═══ 19. EditManager id 경로 ↔ 컨트롤러 경로 패리티 ═══
  console.log('\n[19] EditManager id 경로 ↔ 컨트롤러 경로 패리티');
  {
    const item = artItem('a19', { title: '제목19', body: '본문19' });
    const r = await page.evaluate((item) => {
      const { manager, controller } = window.__pg;
      const frameEl = document.getElementById('r-body');
      const managerPlan = manager.planPlaceGunItem('r-body', item);
      const ctrlPlan = controller.planItem(frameEl, item);
      const managerPlace = manager.placeGunItem('r-body', item);
      const ctrlPlace = controller.placeItem(frameEl, item);
      return {
        managerMode: managerPlan.ok ? managerPlan.mode : null,
        ctrlMode: ctrlPlan.ok ? ctrlPlan.mode : null,
        managerPlaced: managerPlace.placed,
        ctrlPlaced: ctrlPlace.placed,
      };
    }, item);
    check('19a. plan 모드 일치 (manager === controller)',
      r.managerMode !== null && r.managerMode === r.ctrlMode,
      `manager=${r.managerMode} ctrl=${r.ctrlMode}`);
    check('19b. place 결과 일치 (둘 다 placed true)',
      r.managerPlaced === true && r.ctrlPlaced === true,
      `manager=${r.managerPlaced} ctrl=${r.ctrlPlaced}`);
  }

  // ═══ 20. unknown targetId ═══
  console.log('\n[20] unknown targetId');
  {
    const item = artItem('a20');
    const r = await page.evaluate((item) => {
      const { manager } = window.__pg;
      const plan = manager.planPlaceGunItem('no-such-id', item);
      const place = manager.placeGunItem('no-such-id', item);
      return {
        planOk: plan.ok, reason: plan.ok ? null : plan.reason,
        placed: place.placed, kind: place.kind,
      };
    }, item);
    check('20a. plan {ok:false, reason:unknown-target}',
      r.planOk === false && r.reason === 'unknown-target', `ok=${r.planOk} reason=${r.reason}`);
    check('20b. place placed false + kind text',
      r.placed === false && r.kind === 'text', `placed=${r.placed} kind=${r.kind}`);
  }

  // ═══ 21. page id + 기사 → unsupported-target ═══
  console.log('\n[21] page id + 기사 → unsupported-target');
  {
    const item = artItem('a21');
    const r = await page.evaluate((item) => {
      const { manager } = window.__pg;
      const plan = manager.planPlaceGunItem('page', item);
      return { planOk: plan.ok, reason: plan.ok ? null : plan.reason };
    }, item);
    check('21a. plan ok false + reason unsupported-target',
      r.planOk === false && r.reason === 'unsupported-target', `ok=${r.planOk} reason=${r.reason}`);
  }

  // ═══ 22. lock/hidden × 기사/이미지/스타일 ═══
  console.log('\n[22] lock/hidden 프레임 → locked/hidden (기사/이미지/스타일)');
  {
    const r = await page.evaluate(({ art, img, sty }) => {
      const { controller } = window.__pg;
      const locked = document.getElementById('elem-locked');
      const hidden = document.getElementById('elem-hidden');
      const reasonOf = (plan) => (plan.ok ? null : plan.reason);
      return {
        artLocked: reasonOf(controller.planItem(locked, art)),
        artHidden: reasonOf(controller.planItem(hidden, art)),
        imgLocked: reasonOf(controller.planItem(locked, img)),
        imgHidden: reasonOf(controller.planItem(hidden, img)),
        styLocked: reasonOf(controller.planItem(locked, sty)),
        styHidden: reasonOf(controller.planItem(hidden, sty)),
      };
    }, { art: artItem('a22'), img: imgItem('i22'), sty: styleItem('s22') });
    check('22a. 기사: lock → locked / hidden → hidden',
      r.artLocked === 'locked' && r.artHidden === 'hidden', `locked=${r.artLocked} hidden=${r.artHidden}`);
    check('22b. 이미지: lock → locked / hidden → hidden',
      r.imgLocked === 'locked' && r.imgHidden === 'hidden', `locked=${r.imgLocked} hidden=${r.imgHidden}`);
    check('22c. 스타일: lock → locked / hidden → hidden',
      r.styLocked === 'locked' && r.styHidden === 'hidden', `locked=${r.styLocked} hidden=${r.styHidden}`);
  }

  // ═══ 23. headless 배치가 큐를 소비하지 않음 ═══
  console.log('\n[25] headless 배치가 커서를 변경하지 않음');
  {
    const r = await page.evaluate(() => {
      const { manager, pageEl } = window.__pg;
      const before = pageEl.style.cursor;
      // headless가 지연 생성한 컨트롤러를 reattachControllers가 attach하면
      // 커서가 copy로 바뀌고 mousemove 리스너가 남는다 (회귀 방어).
      manager.reattachControllers();
      return {
        before,
        after: pageEl.style.cursor,
        active: manager.placeGunActive,
        managerCursor: manager.pageEl.style.cursor,
      };
    });
    check('25a. headless 배치 후 pageEl.style.cursor === \'\'' ,
      r.before === '' && r.after === '' && r.managerCursor === '',
      `before='${r.before}' after='${r.after}' manager='${r.managerCursor}'`);
    check('25b. reattachControllers가 비활성 컨트롤러를 attach하지 않음 (cursor copy 아님)',
      r.active === false && r.after !== 'copy',
      `active=${r.active} cursor='${r.after}'`);
  }

  console.log('\n[23] headless 배치가 큐를 소비하지 않음');
  {
    const item = artItem('a23');
    const r = await page.evaluate((item) => {
      const { manager } = window.__pg;
      manager.loadPlaceGun([item]);
      const before = manager.placeGunItems.length;
      const place = manager.placeGunItem('r-body', item);
      const after = manager.placeGunItems.length;
      manager.unloadPlaceGun();
      return { before, after, placed: place.placed };
    }, item);
    check('23a. placeGunItem 후 placeGunItems.length 유지 (1)',
      r.before === 1 && r.after === 1 && r.placed === true,
      `before=${r.before} after=${r.after} placed=${r.placed}`);
  }

  // ═══ 25. headless 배치가 커서를 변경하지 않음 ═══
  console.log('\n[26] headless 배치가 placeGunBefore/placeGunAfter를 발행하지 않음');
  {
    const r = await page.evaluate(() => ({
      before: window.__pgCounters.before,
      after: window.__pgCounters.after,
    }));
    check('26a. placeGunBefore 리스너 호출 0', r.before === 0, `count=${r.before}`);
    check('26b. placeGunAfter 리스너 호출 0', r.after === 0, `count=${r.after}`);
  }

  // ═══ 27. headless placeItem(element)이 layoutAdd를 발행하지 않음 ═══
  console.log('\n[27] headless placeItem(element)이 layoutAdd를 발행하지 않음');
  {
    const r = await page.evaluate(() => window.__pgCounters.layoutAdd);
    check('27a. layoutAdd 리스너 호출 0', r === 0, `count=${r}`);
  }

  // ═══ 24. 클릭 경로가 큐 원본 element 항목을 변경하지 않음 ═══
  // (실제 클릭은 복제본에 위치를 패치 — 원본 참조의 frameData.left 불변)
  // ═══ 28. 독립 페이지 호스트 자기 id resolve ═══
  console.log('\n[28] 독립 페이지 호스트 자기 id resolve');
  {
    const r = await page.evaluate((item) => {
      const solo = window.__pgHeadless.getSolo();
      solo.data = {
        id: 'solo', width: 100, height: 100, columns: 2, gap: 2,
        paddingTop: 5, paddingBottom: 5, paddingLeft: 5, paddingRight: 5,
        paragraphStyle: {}, textStyle: { fontSize: 4, fontFamily: 'Myoungjo' },
        children: [{
          type: 'frame', id: 'solo-empty', position: 'absolute',
          left: 5, top: 5, width: 40, height: 30, zIndex: 1,
        }],
      };
      const manager = solo.editManager;
      const plan = manager.planPlaceGunItem('solo', item);
      const place = manager.placeGunItem('solo', item);
      return {
        pageElIsSelf: manager.pageEl === solo,
        ok: plan.ok,
        kind: plan.ok ? plan.kind : null,
        reason: plan.ok ? null : plan.reason,
        placed: place.placed,
        created: place.createdFrameIds.length,
      };
    }, elemItem('e28', { left: 1, top: 1, width: 10, height: 10 }));
    check('28a. 독립 페이지가 자기 id를 resolve (unknown-target 아님)',
      r.pageElIsSelf === true && r.ok === true && r.kind === 'element',
      `self=${r.pageElIsSelf} ok=${r.ok} kind=${r.kind} reason=${r.reason}`);
    check('28b. 독립 페이지 자기 id로 element 생성', r.placed === true && r.created === 1,
      `placed=${r.placed} created=${r.created}`);
  }

  // ═══ 29. element 컨테이너 안전 가드 (비-frame 자식 / 테이블) ═══
  console.log('\n[29] element 컨테이너 안전 가드');
  {
    const r = await page.evaluate((item) => {
      const { controller } = window.__pg;
      const reasonOf = (plan) => (plan.ok ? null : plan.reason);
      const textFramePlan = controller.planItem(document.getElementById('pg-f1'), item);
      const tableFramePlan = controller.planItem(document.getElementById('pg-table-frame'), item);
      const textFramePlace = controller.placeItem(document.getElementById('pg-f1'), item);
      return {
        textFrame: reasonOf(textFramePlan),
        tableFrame: reasonOf(tableFramePlan),
        placed: textFramePlace.placed,
      };
    }, elemItem('e29', { left: 1, top: 1, width: 10, height: 10 }));
    check('29a. 비-frame 자식 프레임 → unsupported-target',
      r.textFrame === 'unsupported-target' && r.placed === false,
      `reason=${r.textFrame} placed=${r.placed}`);
    check('29b. 테이블 콘텐츠 프레임 → unsupported-target',
      r.tableFrame === 'unsupported-target', `reason=${r.tableFrame}`);
  }

  // ═══ 30. group 자기 타깃 / 그룹·자손 잠금 가드 ═══
  console.log('\n[30] group 자기 타깃 / 그룹·자손 잠금 가드');
  {
    const r = await page.evaluate((art) => {
      const { controller } = window.__pg;
      const reasonOf = (plan) => (plan.ok ? null : plan.reason);
      const selfPlan = controller.planItem(document.getElementById('ga'), art);
      const lockedGroupPlan = controller.planItem(document.getElementById('ga-locked'), art);
      const lockedChildPlan = controller.planItem(document.getElementById('ga3'), art);
      return {
        selfMode: selfPlan.ok && selfPlan.kind === 'text' ? selfPlan.mode : null,
        selfTargets: selfPlan.ok && selfPlan.kind === 'text' ? selfPlan.targets.length : -1,
        lockedGroup: reasonOf(lockedGroupPlan),
        childMode: lockedChildPlan.ok && lockedChildPlan.kind === 'text' ? lockedChildPlan.mode : null,
        childTargets: lockedChildPlan.ok && lockedChildPlan.kind === 'text' ? lockedChildPlan.targets.map((t) => t.contentKind) : [],
        childMissing: lockedChildPlan.ok && lockedChildPlan.kind === 'text' ? lockedChildPlan.missingRoles : [],
      };
    }, artItem('a30'));
    check('30a. group-article 프레임 id 직접 타깃 → article-group',
      r.selfMode === 'article-group' && r.selfTargets === 2,
      `mode=${r.selfMode} targets=${r.selfTargets}`);
    check('30b. 잠긴 그룹 → locked', r.lockedGroup === 'locked', `reason=${r.lockedGroup}`);
    check('30c. 잠긴 자손(title)은 주입 대상 제외 + missingRoles 보고',
      r.childMode === 'article-group' && r.childTargets.length === 1
        && r.childTargets[0] === 'body' && r.childMissing.includes('title'),
      `mode=${r.childMode} targets=${JSON.stringify(r.childTargets)} missing=${JSON.stringify(r.childMissing)}`);
  }

  // ═══ 31. 중첩 프레임 경유 textFrame 탐색 ═══
  console.log('\n[31] 중첩 프레임 경유 textFrame 탐색');
  {
    const r = await page.evaluate((art) => {
      const { controller } = window.__pg;
      const plan = controller.planItem(document.getElementById('nested-outer'), art);
      const place = controller.placeItem(document.getElementById('nested-outer'), art);
      return {
        mode: plan.ok && plan.kind === 'text' ? plan.mode : null,
        reason: plan.ok ? null : plan.reason,
        placed: place.placed,
        content: document.getElementById('nested-txt').content,
      };
    }, artItem('a31', { body: '중첩 본문', byline: '' }));
    check('31a. 중첩 frame(A→B→text-frame) fallback 계획 성립',
      r.mode === 'article-fallback' && r.reason === null,
      `mode=${r.mode} reason=${r.reason}`);
    check('31b. 중첩 textFrame에 실제 주입', r.placed === true && r.content === '중첩 본문',
      `placed=${r.placed} content=${JSON.stringify(r.content)}`);
  }

  // ═══ 32. 잘못된 content 형태 방어 ═══
  console.log('\n[32] 잘못된 content 형태 방어');
  {
    const r = await page.evaluate(() => {
      const { controller } = window.__pg;
      const target = document.getElementById('elem-container');
      const planOf = (item) => controller.planItem(target, item);
      const placeOf = (item) => controller.placeItem(target, item);
      const malformed = [
        { contentType: 'element', subType: 'element', title: 'm1', sourceId: 'm1', content: { uid: 'm1', position: 'static' } },
        { contentType: 'text', subType: 'article', title: 'm2', sourceId: 'm2', content: { uid: 'm2' } },
        { contentType: 'bogus', subType: 'article', title: 'm3', sourceId: 'm3', content: {} },
      ];
      return {
        reasons: malformed.map((item) => { const plan = planOf(item); return plan.ok ? null : plan.reason; }),
        placed: malformed.map((item) => placeOf(item).placed),
      };
    });
    check('32a. frameData/필수 필드 누락 → unsupported-content',
      r.reasons[0] === 'unsupported-content' && r.reasons[1] === 'unsupported-content',
      `reasons=${JSON.stringify(r.reasons)}`);
    check('32b. 알 수 없는 contentType → unsupported-content + placed false',
      r.reasons[2] === 'unsupported-content' && r.placed.every((v) => v === false),
      `reason=${r.reasons[2]} placed=${JSON.stringify(r.placed)}`);
  }

  // ═══ 33. sourceId ≠ uid 에서도 affectedFrameIds 산출 ═══
  console.log('\n[33] sourceId ≠ uid affectedFrameIds');
  {
    const r = await page.evaluate((item) => {
      const { controller } = window.__pg;
      const target = document.getElementById('f-cap');
      const place = controller.placeItem(target, item);
      return {
        placed: place.placed,
        affected: place.affectedFrameIds,
        contentUid: target.contentUid,
      };
    }, { ...artItem('unused'), sourceId: 'src-33', content: { uid: 'uid-33', title: '제목33', body: '본문33', byline: '' } });
    check('33a. uid 기준 주입 + affectedFrameIds에 대상 포함',
      r.placed === true && r.contentUid === 'uid-33' && r.affected.includes('f-cap'),
      `placed=${r.placed} uid=${r.contentUid} affected=${JSON.stringify(r.affected)}`);
  }

  // ═══ 34. document 클릭 실패 시 큐 보존 ═══
  // ═══ 33b. id 없는 프레임 대상 시 affectedFrameIds 빈 문자열 제외 ═══
  console.log('\n[33b] id 없는 프레임 대상 affectedFrameIds');
  {
    const r = await page.evaluate((item) => {
      const { controller } = window.__pg;
      const frame = document.getElementById('pg-f1');
      frame.removeAttribute('id');
      const place = controller.placeItem(frame, item);
      const affected = place.affectedFrameIds;
      frame.id = 'pg-f1';
      return {
        placed: place.placed,
        affected,
        restored: document.getElementById('pg-f1') === frame,
      };
    }, artItem('a33b', { body: '무id 본문' }));
    check('33b. affectedFrameIds에 빈 문자열 미포함',
      r.placed === true && r.affected.length === 0 && r.restored === true,
      `placed=${r.placed} affected=${JSON.stringify(r.affected)} restored=${r.restored}`);
  }

  // ═══ 33c. style 분기도 id 없는 프레임 affectedFrameIds 제외 ═══
  console.log('\n[33c] style id 없는 프레임 affectedFrameIds');
  {
    const r = await page.evaluate((item) => {
      const { controller } = window.__pg;
      const frame = document.getElementById('pg-f1');
      frame.removeAttribute('id');
      const place = controller.placeItem(frame, item);
      const affected = place.affectedFrameIds;
      frame.id = 'pg-f1';
      return {
        placed: place.placed,
        affected,
        restored: document.getElementById('pg-f1') === frame,
      };
    }, { contentType: 'style', subType: 'style', title: 's33c', sourceId: 's33c', content: { uid: 's33c', textStyle: { fontSize: 7 }, paragraphStyle: { lineGap: 1.1 } } });
    check('33c. style affectedFrameIds에 빈 문자열 미포함',
      r.placed === true && r.affected.length === 0 && r.restored === true,
      `placed=${r.placed} affected=${JSON.stringify(r.affected)} restored=${r.restored}`);
  }

  console.log('\n[34] document 클릭 실패 시 큐 보존');
  {
    const r = await page.evaluate((item) => {
      const { manager, controller, pageEl } = window.__pg;
      manager.loadPlaceGun([item]);
      const beforeQueue = manager.placeGunItems.length;
      const beforeAfter = window.__pgCounters.after;
      const event = new MouseEvent('mousedown', {
        bubbles: true, cancelable: true, button: 0, clientX: 0, clientY: 0,
      });
      const handled = controller.handleDocumentMouseDown(pageEl, event);
      const afterQueue = manager.placeGunItems.length;
      const success = window.__pgCounters.lastAfterSuccess;
      manager.unloadPlaceGun();
      return {
        handled,
        beforeQueue,
        afterQueue,
        afterDelta: window.__pgCounters.after - beforeAfter,
        success,
      };
    }, elemItem('e34'));
    check('34a. 컨테이너 미발견 → false + 큐 유지',
      r.handled === false && r.beforeQueue === 1 && r.afterQueue === 1,
      `handled=${r.handled} queue ${r.beforeQueue}→${r.afterQueue}`);
    check('34b. 실패 이벤트 success=false 1회',
      r.afterDelta === 1 && r.success === false,
      `delta=${r.afterDelta} success=${r.success}`);
  }

  // ═══ 35. 클릭 경로 텍스트/이미지/광고/스타일 주입 (회귀) ═══
  console.log('\n[35] 클릭 경로 주입 회귀 (article/image/ad/style)');
  {
    const r = await page.evaluate(({ artGroup, artTitle, artBody, artFallback, imgGroup, imgRole, imgCaption, imgFallback, adGroup, stylePattern }) => {
      const { manager } = window.__pg;
      const clickFrame = (id, item) => {
        manager.loadPlaceGun([item]);
        const frame = document.getElementById(id);
        const rect = frame.getBoundingClientRect();
        frame.dispatchEvent(new MouseEvent('mousedown', {
          bubbles: true, cancelable: true, button: 0,
          clientX: rect.left + rect.width / 2,
          clientY: rect.top + rect.height / 2,
        }));
        return manager.placeGunItems.length;
      };
      const textOf = (id) => document.getElementById(id).content;
      const imageEl = (frameId) => document.querySelector(`#${frameId} x-layout-image`);

      const q1 = clickFrame('ga-title', artGroup);
      const q2 = clickFrame('r-title', artTitle);
      const q3 = clickFrame('r-body', artBody);
      const q4 = clickFrame('pg-f1', artFallback);
      const q5 = clickFrame('gi-cap', imgGroup);
      const groupImage = {
        uidImage: document.getElementById('gi-img').contentUid,
        member: document.getElementById('gi').groupMember.includes('c5'),
        url: imageEl('gi-img')?.url ?? null,
        caption: textOf('gi-cap-txt'),
      };
      const q6 = clickFrame('r-image', imgRole);
      const q7 = clickFrame('r-caption', imgCaption);
      const q8 = clickFrame('f-img', imgFallback);
      const q9 = clickFrame('gi-cap', adGroup);
      const q10 = clickFrame('pg-f1', stylePattern);

      return {
        queues: [q1, q2, q3, q4, q5, q6, q7, q8, q9, q10],
        groupArticle: {
          uidTitle: document.getElementById('ga-title').contentUid,
          uidBody: document.getElementById('ga-body').contentUid,
          member: document.getElementById('ga').groupMember.includes('c1'),
          text: textOf('ga-title-txt'),
        },
        roleTitle: { uid: document.getElementById('r-title').contentUid, text: textOf('r-title-txt') },
        roleBody: { uid: document.getElementById('r-body').contentUid, text: textOf('r-body-txt') },
        fallbackArticle: { uid: document.getElementById('pg-f1').contentUid, text: textOf('pg-f1-txt') },
        groupImage,
        roleImage: { uid: document.getElementById('r-image').contentUid, url: imageEl('r-image')?.url ?? null },
        roleCaption: { text: textOf('r-caption-txt') },
        fallbackImage: { url: imageEl('f-img')?.url ?? null },
        adGroup: { url: imageEl('gi-img')?.url ?? null, caption: textOf('gi-cap-txt') },
        style: {
          fontSize: document.getElementById('pg-f1-txt').textStyle.fontSize,
          lineGap: document.getElementById('pg-f1-txt').paragraphStyle.lineGap,
        },
      };
    }, {
      artGroup: artItem('c1', { title: 'C제목', body: 'C본문', byline: 'C기자' }),
      artTitle: artItem('c2', { title: '역제목' }),
      artBody: artItem('c3', { body: '본문3', byline: '기자3' }),
      artFallback: artItem('c4', { body: '폴백4' }),
      imgGroup: imgItem('c5', { caption: '캡션5' }),
      imgRole: imgItem('c6'),
      imgCaption: imgItem('c7', { caption: '캡7' }),
      imgFallback: imgItem('c8'),
      adGroup: imgItem('c9', { ad: true, caption: '광고9' }),
      stylePattern: { contentType: 'style', subType: 'style', title: 's10', sourceId: 's10', content: { uid: 's10', textStyle: { fontSize: 9 }, paragraphStyle: { lineGap: 1.5 } } },
    });

    check('35a. 클릭이 매 항목을 소비 (큐 0)', r.queues.every((q) => q === 0), `queues=${JSON.stringify(r.queues)}`);
    check('35b. 기사 group 클릭 — title/body uid + groupMember',
      r.groupArticle.uidTitle === 'c1' && r.groupArticle.uidBody === 'c1' && r.groupArticle.member === true,
      `title=${r.groupArticle.uidTitle} body=${r.groupArticle.uidBody} member=${r.groupArticle.member}`);
    check('35c. 기사 role title 클릭', r.roleTitle.uid === 'c2' && r.roleTitle.text === '역제목',
      `uid=${r.roleTitle.uid} text=${JSON.stringify(r.roleTitle.text)}`);
    check('35d. 기사 role body 클릭 — byline \t 결합',
      r.roleBody.uid === 'c3' && r.roleBody.text === '본문3\t기자3',
      `uid=${r.roleBody.uid} text=${JSON.stringify(r.roleBody.text)}`);
    check('35e. 기사 fallback 클릭', r.fallbackArticle.uid === 'c4' && r.fallbackArticle.text === '폴백4',
      `uid=${r.fallbackArticle.uid} text=${JSON.stringify(r.fallbackArticle.text)}`);
    check('35f. 이미지 group 클릭 — url/caption/uid/groupMember',
      r.groupImage.uidImage === 'c5' && r.groupImage.member === true
        && typeof r.groupImage.url === 'string' && r.groupImage.url.length > 0
        && r.groupImage.caption === '캡션5',
      `uid=${r.groupImage.uidImage} member=${r.groupImage.member} caption=${JSON.stringify(r.groupImage.caption)}`);
    check('35g. 이미지 role image 클릭 — url 주입',
      r.roleImage.uid === 'c6' && typeof r.roleImage.url === 'string' && r.roleImage.url.length > 0,
      `uid=${r.roleImage.uid} url=${String(r.roleImage.url).slice(0, 24)}`);
    check('35h. 이미지 role caption 클릭', r.roleCaption.text === '캡7',
      `text=${JSON.stringify(r.roleCaption.text)}`);
    check('35i. 이미지 fallback 클릭 — image url',
      typeof r.fallbackImage.url === 'string' && r.fallbackImage.url.length > 0,
      `url=${String(r.fallbackImage.url).slice(0, 24)}`);
    check('35j. 광고(ad) group 클릭 — image와 동일 효과',
      r.adGroup.caption === '광고9' && typeof r.adGroup.url === 'string' && r.adGroup.url.length > 0,
      `caption=${JSON.stringify(r.adGroup.caption)}`);
    check('35k. 스타일 클릭 — textStyle + paragraphStyle 병합',
      r.style.fontSize === 9 && r.style.lineGap === 1.5,
      `fontSize=${r.style.fontSize} lineGap=${r.style.lineGap}`);
  }

  // ═══ 36. 조상 프레임 lock/visible 전파 ═══
  console.log('\n[36] 조상 프레임 lock/visible 전파');
  {
    const r = await page.evaluate(({ art, elem }) => {
      const { controller } = window.__pg;
      const reasonOf = (plan) => (plan.ok ? null : plan.reason);
      const lockedChild = document.getElementById('anc-locked-child');
      const hiddenChild = document.getElementById('anc-hidden-child');
      const emptyChild = document.getElementById('anc-locked-empty');
      return {
        childUnlocked: lockedChild.lock === false && hiddenChild.lock === false,
        articleLocked: reasonOf(controller.planItem(lockedChild, art)),
        articleHidden: reasonOf(controller.planItem(hiddenChild, art)),
        elementLocked: reasonOf(controller.planItem(emptyChild, elem)),
      };
    }, { art: artItem('a36'), elem: elemItem('e36') });
    check('36a. 자식은 unlocked지만 조상 lock → locked',
      r.childUnlocked === true && r.articleLocked === 'locked',
      `childUnlocked=${r.childUnlocked} reason=${r.articleLocked}`);
    check('36b. 조상 visible:false → hidden', r.articleHidden === 'hidden', `reason=${r.articleHidden}`);
    check('36c. element 컨테이너도 조상 lock 차단',
      r.elementLocked === 'locked', `reason=${r.elementLocked}`);
  }

  console.log('\n[24] 클릭 경로가 큐 원본 element 항목을 변경하지 않음');
  {
    const item = elemItem('e24', { left: 0, top: 0, width: 20, height: 10 });
    const prep = await page.evaluate((item) => {
      const { manager, pageEl } = window.__pg;
      manager.loadPlaceGun([item]);
      window.__pgRefItem = item; // 큐 원본 참조 보존 (loadPlaceGun은 얕은 복사 — 항목 객체 동일)
      const rect = pageEl.getBoundingClientRect();
      window.__pgClick = {
        x: rect.left + 160 * pageEl.ppm,
        y: rect.top + 235 * pageEl.ppm,
      };
      return {
        x: window.__pgClick.x,
        y: window.__pgClick.y,
        pageItemsBefore: pageEl.items.length,
        queueBefore: manager.placeGunItems.length,
      };
    }, item);
    // 페이지 빈 영역(160mm, 235mm) 실제 클릭 — 문서 요소의 place gun mousedown 경로
    await page.mouse.click(prep.x, prep.y);
    await page.waitForTimeout(300);
    const after = await page.evaluate(() => {
      const { manager, pageEl } = window.__pg;
      const created = pageEl.items[pageEl.items.length - 1];
      const createdData = created.data;
      // static은 grid int 단언이 가능하나, 이 항목은 absolute — 클릭 mm - padding(10) 이 기대 rect.
      const ppm = pageEl.ppm;
      const rect = pageEl.getBoundingClientRect();
      // 페이지 컨테이너는 padding 0으로 계산된다(`_screenToContainerMm`은 frame만 padding 차감).
      const clickMm = {
        left: (window.__pgClick.x - rect.left) / ppm,
        top: (window.__pgClick.y - rect.top) / ppm,
      };
      const model = pageEl.model;
      const expected = {
        left: Math.max(0, Math.min(clickMm.left, Math.max(0, model.editableWidth - 20))),
        top: Math.max(0, Math.min(clickMm.top, Math.max(0, model.editableHeight - 10))),
      };
      return {
        refLeft: window.__pgRefItem.content.frameData.left,
        refTop: window.__pgRefItem.content.frameData.top,
        queueAfter: manager.placeGunItems.length,
        pageItemsAfter: pageEl.items.length,
        created: {
          left: createdData.left, top: createdData.top,
          width: createdData.width, height: createdData.height,
          position: createdData.position,
        },
        clickMm,
        expected,
      };
    });
    check('24a. 원본 item의 frameData.left 불변 (0 유지)',
      after.refLeft === 0 && after.refTop === 0, `left=${after.refLeft} top=${after.refTop}`);
    check('24b. 클릭 경로가 큐를 소비 (배치 증거 — placeGunItems 0)',
      prep.queueBefore === 1 && after.queueAfter === 0 && after.pageItemsAfter === prep.pageItemsBefore + 1,
      `queue ${prep.queueBefore}→${after.queueAfter} items ${prep.pageItemsBefore}→${after.pageItemsAfter}`);
    // 리팩터링(패치 복제본 → plan clamp) 후에도 클릭 mm이 그대로 생성 rect가 되는지 — 좌표 회귀 방어.
    // 패치가 생략되면 rect.left가 0이 되어 즉시 FAIL (검출력).
    const near = (a, b, eps = 0.5) => Math.abs(a - b) <= eps;
    check('24c. 클릭 위치 → 생성 rect 좌표 일치 (clampAbsoluteToContainer 계약)',
      after.created.position === 'absolute'
        && near(after.created.left, after.expected.left)
        && near(after.created.top, after.expected.top)
        && near(after.created.width, 20)
        && near(after.created.height, 10),
      `created=(${after.created.left},${after.created.top},${after.created.width},${after.created.height}) expected=(${after.expected.left.toFixed(2)},${after.expected.top.toFixed(2)}) clickMm=(${after.clickMm.left.toFixed(2)},${after.clickMm.top.toFixed(2)})`);
  }

  // ═══ 28. 페이지 에러 없음 ═══
  check('28z. 페이지 에러 없음', pageErrors.length === 0, pageErrors.join('; ').slice(0, 200));

  const passed = totalChecks - failures.length;
  console.log(`\n=== Results: ${passed}/${totalChecks} passed ===`);
  if (failures.length > 0) {
    console.error('FAILED items:');
    for (const f of failures) console.error(`  - ${f}`);
    process.exitCode = 1;
  } else {
    console.log('ALL PASS');
  }

} finally {
  if (browser) await browser.close().catch(() => {});
  await stop();
}
harness.exit();
