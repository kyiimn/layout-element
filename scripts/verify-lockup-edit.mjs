/**
 * lockup 편집 상호작용 검증 (브라우저).
 *
 * 선택 확장, lockup 생성/해제, 공유 z, `lockup-selected` 시각 상태, 핸들 숨김,
 * 균일 nudge/드래그, 단위 position 변환, 페이지 간 단위 reparent, 멤버 삭제
 * cascade prune을 실제 DOM/마우스 이벤트로 검증한다.
 *
 * 실행: npx tsx scripts/verify-lockup-edit.mjs
 * dev server(5174 → 5175 → 5173 탐지) 필요. 없으면 포트 5208 자체 스폰.
 *
 * @file scripts/verify-lockup-edit.mjs
 */
import { launchBrowser } from './browser-launch.mjs';
import { ensureDevServer } from './lib/dev-server.mjs';
import { createHarness, getPackageRoot } from './lib/harness.mjs';


const pkgRoot = getPackageRoot(import.meta.url);
const BASE_PORT = 5208;
const BASE_URL_CANDIDATES = [
  'http://localhost:5174',
  'http://localhost:5175',
  'http://localhost:5173',
];
const VERIFY_PAGE = '/examples/lockup-edit-verify.html';

/**
 * 후보 URL이 이 패키지의 Vite 서버인지 검증한다.
 *
 * @param {string} url - 후보 base URL
 * @returns {Promise<boolean>} 검증 페이지 서빙 여부
 * @throws 없음
 */
const { baseUrl, stop } = await ensureDevServer({ port: BASE_PORT, pkgRoot, probeOptions: { path: VERIFY_PAGE, expectedText: '<title>Lockup Edit Verify</title>' } });

const harness = createHarness();
const { check, failures } = harness;
const pageErrors = [];
let browser;
try {
  browser = await launchBrowser();
  const page = await browser.newPage({ viewport: { width: 1700, height: 1500 } });
  page.on('pageerror', error => pageErrors.push(error.message));


  /**
   * 검증 항목을 기록한다.
   *
   * @param {string} name - 항목명
   * @param {boolean} ok - 통과 여부
   * @param {string} [detail] - 부가 정보
   * @returns {void}
   * @throws 없음
   */

  /**
   * 검증 페이지를 새로 로드해 초기 상태로 되돌린다.
   *
   * @returns {Promise<void>}
   * @throws 없음
   */
  async function reset() {
    await page.goto(`${baseUrl}${VERIFY_PAGE}`, { waitUntil: 'networkidle' });
    await page.waitForFunction(
      () => document.getElementById('ready-flag')?.textContent === 'LOCKUP_VERIFY_READY',
      { timeout: 30_000 },
    );
    await page.waitForTimeout(300);
    await page.evaluate(() => {
      const doc = document.getElementById('doc');
      doc.editManager.layoutEditMode = { type: 'move' };
      doc.layout();
    });
  }

  /**
   * lockup 생성 후 공통 상태를 조회한다.
   *
   * @param {string} uid - lockup id
   * @returns {Promise<object>} lockup/프레임 상태
   * @throws 없음
   */
  const readLockup = (uid) => page.evaluate((lockupUid) => {
    const doc = document.getElementById('doc');
    doc.layout();
    const data = doc.data;
    const lockup = (data.lockups ?? []).find(entry => entry.uid === lockupUid) ?? null;
    const frame = (id) => {
      const el = document.getElementById(id);
      return el ? {
        left: el.left,
        top: el.top,
        zIndex: el.zIndex,
        position: el.position,
        lockupId: el.lockupId,
        selected: el.hasAttribute('selected'),
        lockupSelected: el.hasAttribute('lockup-selected'),
        pageId: el.closest('x-layout-page')?.id ?? null,
        handleDisplay: (() => {
          const handle = el.shadowRoot?.querySelector('.resize-handle');
          return handle ? getComputedStyle(handle).display : 'missing';
        })(),
      } : null;
    };
    return {
      lockup,
      lockups: data.lockups ?? [],
      a: frame('frame-a'),
      b: frame('frame-b'),
      c: frame('frame-c'),
      d: frame('frame-d'),
    };
  }, uid);

  /**
   * 신뢰 마우스 드래그를 수행한다.
   *
   * @param {{x:number,y:number,w:number,h:number}} from - 시작 rect
   * @param {{x:number,y:number,w:number,h:number}} to - 끝 rect
   * @returns {Promise<void>}
   * @throws 없음
   */
  async function drag(from, to) {
    await page.mouse.move(from.x + from.w / 2, from.y + from.h / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + to.w / 2, to.y + to.h / 2, { steps: 8 });
    await page.waitForTimeout(120);
    await page.mouse.up();
    await page.waitForTimeout(250);
  }

  /**
   * 요소 화면 rect를 조회한다.
   *
   * @param {string} id - 요소 id
   * @returns {Promise<{x:number,y:number,w:number,h:number}>} rect
   * @throws 없음
   */
  const rectOf = (id) => page.evaluate((elementId) => {
    const rect = document.getElementById(elementId).getBoundingClientRect();
    return { x: rect.x, y: rect.y, w: rect.width, h: rect.height };
  }, id);

  console.log('\n=== lockup edit verification ===\n');

  console.log('1. lockup 생성/공유 z/선택 시각 상태');
  await reset();
  {
    const uid = await page.evaluate(() => document.getElementById('doc').editManager.createLockup(['frame-b', 'frame-a']));
    check('createLockup이 uid를 반환한다', typeof uid === 'string' && uid.length > 0);
    await page.evaluate((lockupUid) => document.getElementById('doc').editManager.selectLockup(lockupUid, false), uid);
    const state = await readLockup(uid);
    check('레지스트리 1건', state.lockups.length === 1);
    check('memberIds가 부모 순서로 정렬된다', JSON.stringify(state.lockup?.memberIds) === JSON.stringify(['frame-a', 'frame-b']));
    check('멤버 전원 lockupId 보유', state.a?.lockupId === uid && state.b?.lockupId === uid);
    check('공유 z = max(멤버 z) = 3', state.a?.zIndex === 3 && state.b?.zIndex === 3);
    check('멤버 전원 선택됨', state.a?.selected === true && state.b?.selected === true);
    check('lockup-selected 속성 부여', state.a?.lockupSelected === true && state.b?.lockupSelected === true);
    check('리사이즈 핸들 숨김', state.a?.handleDisplay === 'none' && state.b?.handleDisplay === 'none');
  }

  console.log('\n2. 클릭 선택 확장 / Ctrl 토글');
  await reset();
  {
    await page.evaluate(() => document.getElementById('doc').editManager.createLockup(['frame-a', 'frame-b']));
    await page.evaluate(() => {
      const manager = document.getElementById('doc').editManager;
      manager.clearLayoutSelection(false);
      manager.selectLayout('frame-a');
    });
    const before = await page.evaluate(() => {
      const el = document.getElementById('frame-a');
      return { selected: el.hasAttribute('selected'), lockup: el.hasAttribute('lockup-selected') };
    });
    check('단일 멤버 선택은 lockup 선택이 아니다', before.selected === true && before.lockup === false);

    const rectA = await rectOf('frame-a');
    await page.mouse.click(rectA.x + rectA.w / 2, rectA.y + rectA.h / 2);
    await page.waitForTimeout(120);
    const clicked = await page.evaluate(() => {
      const a = document.getElementById('frame-a');
      const b = document.getElementById('frame-b');
      return { a: a.hasAttribute('selected'), b: b.hasAttribute('selected') };
    });
    check('멤버 클릭 → lockup 전체 선택', clicked.a === true && clicked.b === true);

    await page.keyboard.down('Control');
    await page.mouse.click(rectA.x + rectA.w / 2, rectA.y + rectA.h / 2);
    await page.keyboard.up('Control');
    await page.waitForTimeout(120);
    const toggledOff = await page.evaluate(() => ({
      a: document.getElementById('frame-a').hasAttribute('selected'),
      b: document.getElementById('frame-b').hasAttribute('selected'),
    }));
    check('Ctrl+클릭 → lockup 전체 해제', toggledOff.a === false && toggledOff.b === false);

    await page.keyboard.down('Control');
    await page.mouse.click(rectA.x + rectA.w / 2, rectA.y + rectA.h / 2);
    await page.keyboard.up('Control');
    await page.waitForTimeout(120);
    const toggledOn = await page.evaluate(() => ({
      a: document.getElementById('frame-a').hasAttribute('selected'),
      b: document.getElementById('frame-b').hasAttribute('selected'),
    }));
    check('Ctrl+클릭 재토글 → lockup 전체 선택', toggledOn.a === true && toggledOn.b === true);
  }

  console.log('\n3. nudge 균일 델타');
  await reset();
  {
    const uid = await page.evaluate(() => document.getElementById('doc').editManager.createLockup(['frame-a', 'frame-b']));
    await page.evaluate((lockupUid) => document.getElementById('doc').editManager.selectLockup(lockupUid, false), uid);
    const before = await readLockup(uid);
    await page.evaluate(() => document.getElementById('doc').editManager.nudgeSelectedLayouts(0, 1, 1, 10, false));
    const after = await readLockup(uid);
    const da = after.a.top - before.a.top;
    const db = after.b.top - before.b.top;
    check('두 멤버가 동일 행 델타로 이동', da === 1 && db === 1, `da=${da}, db=${db}`);
    check('상대 간격 보존', (after.b.top - after.a.top) === (before.b.top - before.a.top));
  }

  console.log('\n4. 단위 position 변환');
  await reset();
  {
    const uid = await page.evaluate(() => document.getElementById('doc').editManager.createLockup(['frame-a', 'frame-b']));
    const before = await readLockup(uid);
    await page.evaluate((lockupUid) => document.getElementById('doc').editManager.convertLockupPosition(lockupUid, 'absolute'), uid);
    const absolute = await readLockup(uid);
    check('static → absolute: 전 멤버 모드 일치', absolute.a?.position === 'absolute' && absolute.b?.position === 'absolute');
    check('z 불변', absolute.a?.zIndex === before.a.zIndex && absolute.b?.zIndex === before.b.zIndex);

    await page.evaluate((lockupUid) => document.getElementById('doc').editManager.convertLockupPosition(lockupUid, 'static'), uid);
    const staticState = await readLockup(uid);
    check('absolute → static: 전 멤버 모드 일치', staticState.a?.position === 'static' && staticState.b?.position === 'static');
    check('왕복 후 상대 열 간격 보존', (staticState.b.left - staticState.a.left) === (before.b.left - before.a.left));
  }

  console.log('\n5. disband 연속 z 재할당');
  await reset();
  {
    const uid = await page.evaluate(() => document.getElementById('doc').editManager.createLockup(['frame-a', 'frame-b']));
    const ok = await page.evaluate((lockupUid) => document.getElementById('doc').editManager.disbandLockup(lockupUid), uid);
    const after = await readLockup(uid);
    check('disbandLockup 성공', ok === true);
    check('레지스트리 제거', after.lockups.length === 0);
    check('멤버 lockupId 제거', after.a?.lockupId === undefined && after.b?.lockupId === undefined);
    // frame-a(z=1), frame-b(z=3) → shared=3 → disband: a=2, b=3 (연속, 상대 순서 유지)
    check('연속 z 재할당', after.a?.zIndex === 2 && after.b?.zIndex === 3,
      `a=${after.a?.zIndex}, b=${after.b?.zIndex}`);
    check('lockup-selected 제거', after.a?.lockupSelected === false && after.b?.lockupSelected === false);
  }

  console.log('\n6. lockup 단위 드래그 (동일 델타)');
  await reset();
  {
    const uid = await page.evaluate(() => document.getElementById('doc').editManager.createLockup(['frame-a', 'frame-b']));
    await page.evaluate((lockupUid) => document.getElementById('doc').editManager.selectLockup(lockupUid, false), uid);
    const before = await readLockup(uid);
    const from = await rectOf('frame-a');
    await drag(from, { x: from.x, y: from.y + 80, w: from.w, h: from.h });
    const after = await readLockup(uid);
    const da = after.a.top - before.a.top;
    const db = after.b.top - before.b.top;
    check('드래그 후 두 멤버 행 델타 동일', da === db && da !== 0, `da=${da}, db=${db}`);
    check('드래그 후 상대 행 간격 보존', (after.b.top - after.a.top) === (before.b.top - before.a.top));
    check('드래그 후 공유 z 유지', after.a.zIndex === after.b.zIndex);
  }

  console.log('\n7. 페이지 간 단위 reparent');
  await reset();
  {
    const uid = await page.evaluate(() => document.getElementById('doc').editManager.createLockup(['frame-a', 'frame-b']));
    const from = await rectOf('frame-a');
    const p2 = await rectOf('doc-p2');
    await drag(from, { x: p2.x + p2.w * 0.3, y: p2.y + p2.h * 0.3, w: 1, h: 1 });
    const state = await readLockup(uid);
    check('reparent: 두 멤버 모두 p2 소속', state.a?.pageId === 'doc-p2' && state.b?.pageId === 'doc-p2',
      `a=${state.a?.pageId}, b=${state.b?.pageId}`);
    check('reparent: 레지스트리 parentId 갱신', state.lockup?.parentId === 'doc-p2', `parentId=${state.lockup?.parentId}`);
    check('reparent: 공유 z 유지', state.a?.zIndex === state.b?.zIndex && state.a?.lockupId === uid);
    check('reparent: 상대 간격 보존 (단위 이동)', (state.b?.left ?? 0) - (state.a?.left ?? 0) === 2,
      `a=${state.a?.left}, b=${state.b?.left}`);
    const reparentContent = await page.evaluate(() => {
      const textA = document.getElementById('text-a');
      return {
        textA: !!textA,
        nestedB: !!document.getElementById('nested-b'),
        content: textA?.data?.content ?? null,
      };
    });
    check('reparent 후 자식 콘텐츠 보존', reparentContent.textA && reparentContent.nestedB && reparentContent.content === '보존 텍스트 A');
  }

  console.log('\n8. 멤버 삭제 cascade prune');
  await reset();
  {
    const uid = await page.evaluate(() => document.getElementById('doc').editManager.createLockup(['frame-a', 'frame-b']));
    await page.evaluate(() => {
      document.getElementById('frame-b').remove();
      const manager = document.getElementById('doc').editManager;
      manager.pruneLockups();
      document.getElementById('doc').layout();
    });
    const state = await readLockup(uid);
    check('멤버 1개 → lockup 제거', state.lockups.length === 0);
    check('남은 멤버 lockupId 제거', state.a?.lockupId === undefined);
  }

  console.log('\n9. 자식 콘텐츠 보존 (P0)');
  await reset();
  {
    const uid = await page.evaluate(() => document.getElementById('doc').editManager.createLockup(['frame-a', 'frame-b']));
    await page.evaluate((lockupUid) => document.getElementById('doc').editManager.selectLockup(lockupUid, false), uid);
    const afterCreate = await page.evaluate(() => {
      const doc = document.getElementById('doc');
      doc.layout();
      const data = doc.data;
      const frameA = data.pages[0].children.find(child => child.id === 'frame-a');
      const frameB = data.pages[0].children.find(child => child.id === 'frame-b');
      const childId = (frame) => {
        const children = frame?.children;
        if (!children) return null;
        return Array.isArray(children) ? (children[0]?.id ?? null) : (children.id ?? null);
      };
      const textA = document.getElementById('text-a');
      return {
        textAExists: !!textA,
        textAContent: textA?.data?.content ?? null,
        nestedBExists: !!document.getElementById('nested-b'),
        dataChildA: childId(frameA),
        dataChildB: childId(frameB),
        lockups: (data.lockups ?? []).length,
      };
    });
    check('createLockup 후 텍스트 자식 보존', afterCreate.textAExists && afterCreate.textAContent === '보존 텍스트 A');
    check('createLockup 후 중첩 프레임 자식 보존', afterCreate.nestedBExists);
    check('createLockup 후 엔진 children 보존', afterCreate.dataChildA === 'text-a' && afterCreate.dataChildB === 'nested-b');
    check('lockup 유지', afterCreate.lockups === 1);

    await page.evaluate((lockupUid) => document.getElementById('doc').editManager.convertLockupPosition(lockupUid, 'absolute'), uid);
    await page.evaluate((lockupUid) => document.getElementById('doc').editManager.convertLockupPosition(lockupUid, 'static'), uid);
    const afterPosition = await page.evaluate(() => {
      const textA = document.getElementById('text-a');
      return {
        textA: !!textA,
        nestedB: !!document.getElementById('nested-b'),
        content: textA?.data?.content ?? null,
      };
    });
    check('position 왕복 후 자식 보존', afterPosition.textA && afterPosition.nestedB && afterPosition.content === '보존 텍스트 A');

    await page.evaluate((lockupUid) => document.getElementById('doc').editManager.disbandLockup(lockupUid), uid);
    const afterDisband = await page.evaluate(() => {
      const textA = document.getElementById('text-a');
      return {
        textA: !!textA,
        nestedB: !!document.getElementById('nested-b'),
        content: textA?.data?.content ?? null,
      };
    });
    check('disband 후 자식 보존', afterDisband.textA && afterDisband.nestedB && afterDisband.content === '보존 텍스트 A');
  }

  console.log('\n10. 컨테이너 내부 lockup (전체 트리 스냅샷)');
  await reset();
  {
    const uid = await page.evaluate(() => document.getElementById('doc').editManager.createLockup(['nested-a', 'nested-a2']));
    check('컨테이너 내부 lockup 생성', typeof uid === 'string' && uid.length > 0);
    const state = await page.evaluate((lockupUid) => {
      const doc = document.getElementById('doc');
      doc.layout();
      const data = doc.data;
      const lockup = (data.lockups ?? []).find(entry => entry.uid === lockupUid);
      return {
        lockups: (data.lockups ?? []).length,
        parentId: lockup?.parentId ?? null,
        memberIds: lockup?.memberIds ?? null,
      };
    }, uid);
    check('컨테이너 lockup이 layout 후에도 유지', state.lockups === 1 && state.parentId === 'frame-container');
    check('memberIds 부모 순서 정렬', JSON.stringify(state.memberIds) === JSON.stringify(['nested-a', 'nested-a2']));
  }

  console.log('\n11. absolute lockup reparent — 상대 간격 보존');
  await reset();
  {
    const uid = await page.evaluate(() => document.getElementById('doc').editManager.createLockup(['frame-c', 'frame-d']));
    const before = await readLockup(uid);
    const from = await rectOf('frame-c');
    const p2 = await rectOf('doc-p2');
    await drag(from, { x: p2.x + 8, y: p2.y + 40, w: 1, h: 1 });
    const after = await readLockup(uid);
    check('absolute reparent: 두 멤버 p2 소속', after.c?.pageId === 'doc-p2' && after.d?.pageId === 'doc-p2');
    check('absolute reparent: 상대 간격 보존', Math.abs((after.d.left - after.c.left) - (before.d.left - before.c.left)) < 0.01,
      `gap=${after.d.left - after.c.left}, before=${before.d.left - before.c.left}`);
    check('absolute reparent: lockup parentId 갱신', after.lockup?.parentId === 'doc-p2');
  }

  console.log('\n12. 우클릭 확장 / 부분 선택 nudge 차단');
  await reset();
  {
    const uid = await page.evaluate(() => document.getElementById('doc').editManager.createLockup(['frame-a', 'frame-b']));
    await page.evaluate(() => document.getElementById('doc').editManager.clearLayoutSelection(false));
    const rectA = await rectOf('frame-a');
    await page.mouse.click(rectA.x + rectA.w / 2, rectA.y + rectA.h / 2, { button: 'right' });
    await page.waitForTimeout(120);
    const selected = await page.evaluate(() => ({
      a: document.getElementById('frame-a').hasAttribute('selected'),
      b: document.getElementById('frame-b').hasAttribute('selected'),
    }));
    check('우클릭 → lockup 전체 선택', selected.a === true && selected.b === true);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(80);

    await page.evaluate(() => {
      const manager = document.getElementById('doc').editManager;
      manager.clearLayoutSelection(false);
      manager.selectLayout('frame-a');
    });
    const before = await readLockup(uid);
    await page.evaluate(() => document.getElementById('doc').editManager.nudgeSelectedLayouts(0, 1, 1, 10, false));
    const after = await readLockup(uid);
    check('부분 선택 nudge는 lockup 멤버를 이동하지 않는다', after.a.top === before.a.top,
      `before=${before.a.top}, after=${after.a.top}`);
  }

  console.log('\n13. Ctrl+드래그 후 Escape — 전 멤버 복원');
  await reset();
  {
    const uid = await page.evaluate(() => document.getElementById('doc').editManager.createLockup(['frame-a', 'frame-b']));
    await page.evaluate(() => document.getElementById('doc').editManager.clearLayoutSelection(false));
    const before = await readLockup(uid);
    const from = await rectOf('frame-a');
    await page.keyboard.down('Control');
    await page.mouse.move(from.x + from.w / 2, from.y + from.h / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + from.w / 2, from.y + from.h / 2 + 100, { steps: 6 });
    await page.waitForTimeout(100);
    await page.keyboard.press('Escape');
    await page.keyboard.up('Control');
    await page.mouse.up();
    await page.waitForTimeout(200);
    const after = await readLockup(uid);
    check('Escape 후 두 멤버 모두 원위치', after.a.top === before.a.top && after.b.top === before.b.top,
      `a=${after.a.top}/${before.a.top}, b=${after.b.top}/${before.b.top}`);
  }

  console.log('\n14. 페이지 삭제 prune / 새 페이지 lockup 재주입');
  await reset();
  {
    const uid = await page.evaluate(() => document.getElementById('doc').editManager.createLockup(['frame-a', 'frame-b']));
    const snapshot = await page.evaluate(() => structuredClone(document.getElementById('doc').data));
    await page.evaluate(() => document.getElementById('doc').removeChildData('doc-p1'));
    const afterDelete = await readLockup(uid);
    check('페이지 삭제 후 고아 lockup 제거', afterDelete.lockups.length === 0);

    await page.evaluate((data) => {
      const doc = document.getElementById('doc');
      doc.data = data;
      doc.layout();
    }, snapshot);
    const afterInject = await readLockup(uid);
    check('삭제 페이지 재주입 시 lockup 유지', afterInject.lockups.length === 1, `lockups=${afterInject.lockups.length}`);
    check('재주입 멤버 lockupId 유지', afterInject.a?.lockupId === uid && afterInject.b?.lockupId === uid);
    check('재주입 멤버 선택/공유 z 유지', afterInject.a?.zIndex === afterInject.b?.zIndex);
  }

  console.log('\n15. 미선택 lockup Ctrl+드래그 — 전체 유닛 reparent');
  await reset();
  {
    const uid = await page.evaluate(() => document.getElementById('doc').editManager.createLockup(['frame-a', 'frame-b']));
    await page.evaluate(() => document.getElementById('doc').editManager.clearLayoutSelection(false));
    const before = await readLockup(uid);
    await page.evaluate(() => {
      document.getElementById('doc').editManager.layoutEditMode = { type: 'reparent' };
    });
    const from = await rectOf('frame-a');
    const p2 = await rectOf('doc-p2');
    await page.keyboard.down('Control');
    await drag(from, { x: p2.x + 4, y: p2.y + p2.h * 0.5, w: 1, h: 1 });
    await page.keyboard.up('Control');
    const after = await readLockup(uid);
    check('Ctrl+드래그: 두 멤버 p2 소속', after.a?.pageId === 'doc-p2' && after.b?.pageId === 'doc-p2',
      `a=${after.a?.pageId}, b=${after.b?.pageId}`);
    check('Ctrl+드래그: 상대 간격 보존', Math.abs((after.b.left - after.a.left) - (before.b.left - before.a.left)) < 0.01,
      `gap=${after.b.left - after.a.left}, before=${before.b.left - before.a.left}`);
    check('Ctrl+드래그: 멤버 전원 선택', after.a?.selected === true && after.b?.selected === true);
  }

  console.log('\n16. 비앵커 멤버 Shift+드래그 — 축 고정');
  await reset();
  {
    const uid = await page.evaluate(() => document.getElementById('doc').editManager.createLockup(['frame-c', 'frame-d']));
    await page.evaluate(() => document.getElementById('doc').editManager.clearLayoutSelection(false));
    const before = await readLockup(uid);
    await page.evaluate(() => { document.getElementById('doc').editManager.snapEnabled = false; });
    const from = await rectOf('frame-d');
    await page.keyboard.down('Shift');
    await page.mouse.move(from.x + from.w / 2, from.y + from.h / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + from.w / 2 + 80, from.y + from.h / 2 + 8, { steps: 8 });
    await page.waitForTimeout(100);
    await page.mouse.up();
    await page.keyboard.up('Shift');
    await page.waitForTimeout(200);
    const after = await readLockup(uid);
    check('Shift: 두 멤버 top 불변', after.c.top === before.c.top && after.d.top === before.d.top,
      `c=${after.c.top}/${before.c.top}, d=${after.d.top}/${before.d.top}`);
    check('Shift: 두 멤버 left 델타 동일', Math.abs((after.c.left - before.c.left) - (after.d.left - before.d.left)) < 0.01,
      `dc=${after.c.left - before.c.left}, dd=${after.d.left - before.d.left}`);
    check('Shift: 실제 수평 이동 발생', after.c.left !== before.c.left);
  }

  console.log('\n17. 컨테이너 Alt+드래그 — 자손 lockupId 제거');
  await reset();
  {
    const uid = await page.evaluate(() => document.getElementById('doc').editManager.createLockup(['nested-a', 'nested-a2']));
    const from = await rectOf('frame-container');
    await page.keyboard.down('Alt');
    await page.mouse.move(from.x + from.w / 2, from.y + from.h / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + from.w / 2, from.y + from.h / 2 + 80, { steps: 8 });
    await page.waitForTimeout(100);
    await page.mouse.up();
    await page.keyboard.up('Alt');
    await page.waitForTimeout(250);
    const result = await page.evaluate((lockupUid) => {
      const data = document.getElementById('doc').data;
      let count = 0;
      const walk = (frame) => {
        if (!frame || typeof frame !== 'object') return;
        if (frame.lockupId) count++;
        if (Array.isArray(frame.children)) frame.children.forEach(walk);
      };
      for (const page of data.pages ?? []) (page.children ?? []).forEach(walk);
      const lockup = (data.lockups ?? []).find(entry => entry.uid === lockupUid);
      return { count, lockups: (data.lockups ?? []).length, uidPresent: !!lockup };
    }, uid);
    check('Alt+드래그 후 원본 lockup만 유지', result.lockups === 1 && result.uidPresent);
    check('복제 자손에 lockupId가 남지 않는다', result.count === 2, `lockupId count=${result.count}`);
  }

  console.log('\n18. 유니온 비수용 reparent 거부 — 부분 이동 없음');
  await reset();
  {
    const uid = await page.evaluate(() => document.getElementById('doc').editManager.createLockup(['frame-a', 'frame-b']));
    await page.evaluate(() => document.getElementById('doc').editManager.clearLayoutSelection(false));
    const before = await readLockup(uid);
    await page.evaluate(() => {
      document.getElementById('doc').editManager.layoutEditMode = { type: 'reparent' };
    });
    const from = await rectOf('frame-a');
    const p2 = await rectOf('doc-p2');
    await drag(from, { x: p2.x + p2.w * 0.5, y: p2.y + p2.h * 0.5, w: 1, h: 1 });
    const after = await readLockup(uid);
    check('유니온 비수용 드롭은 p1에 유지', after.a?.pageId === 'doc-p1' && after.b?.pageId === 'doc-p1',
      `a=${after.a?.pageId}, b=${after.b?.pageId}`);
    check('유니온 비수용 드롭은 위치/간격 불변',
      after.a?.left === before.a.left && after.b?.left === before.b.left
      && after.a?.top === before.a.top && after.b?.top === before.b.top,
      `a=${after.a?.left},${after.a?.top} b=${after.b?.left},${after.b?.top}`);
    check('유니온 비수용 드롭 후 lockup 유지', after.lockups.length === 1 && after.a?.lockupId === uid);
  }

  console.log('\n19. Tab/Shift+Tab — lockup 유닛 순회');
  await reset();
  {
    const uid = await page.evaluate(() => document.getElementById('doc').editManager.createLockup(['frame-a', 'frame-b']));
    const order = await page.evaluate(() => {
      const manager = document.getElementById('doc').editManager;
      const candidates = [];
      manager._flattenFramees(document.getElementById('doc'), candidates);
      return candidates.map(candidate => candidate.id || '').filter(Boolean);
    });
    const memberIds = await page.evaluate((lockupUid) => {
      const data = document.getElementById('doc').data;
      return (data.lockups ?? []).find(entry => entry.uid === lockupUid)?.memberIds ?? [];
    }, uid);
    const memberSet = new Set(memberIds);
    const memberIndices = order
      .map((id, index) => (memberSet.has(id) ? index : -1))
      .filter(index => index >= 0);
    const after = order.slice(Math.max(...memberIndices) + 1).find(id => !memberSet.has(id))
      ?? order.find(id => !memberSet.has(id));
    const before = order.slice(0, Math.min(...memberIndices)).reverse().find(id => !memberSet.has(id))
      ?? [...order].reverse().find(id => !memberSet.has(id));

    await page.evaluate((lockupUid) => document.getElementById('doc').editManager.selectLockup(lockupUid, false), uid);
    const forward = await page.evaluate(() => {
      const manager = document.getElementById('doc').editManager;
      const ok = manager.navigateByTab(false);
      return { ok, selected: manager.selectedLayouts.map(layout => layout.id).filter(Boolean) };
    });
    check('Tab이 lockup 다음 유닛으로 이동', forward.ok === true && forward.selected.length === 1 && forward.selected[0] === after,
      `selected=${forward.selected.join(',')}, expected=${after}`);

    await page.evaluate((lockupUid) => document.getElementById('doc').editManager.selectLockup(lockupUid, false), uid);
    const backward = await page.evaluate(() => {
      const manager = document.getElementById('doc').editManager;
      const ok = manager.navigateByTab(true);
      return { ok, selected: manager.selectedLayouts.map(layout => layout.id).filter(Boolean) };
    });
    check('Shift+Tab이 lockup 이전 유닛으로 이동', backward.ok === true && backward.selected.length === 1 && backward.selected[0] === before,
      `selected=${backward.selected.join(',')}, expected=${before}`);
  }

  console.log('\n20. lockup 선택 중 비멤버 클릭 — 선택 교체·드래그 유지');
  await reset();
  {
    const uid = await page.evaluate(() => document.getElementById('doc').editManager.createLockup(['frame-a', 'frame-b']));
    await page.evaluate((lockupUid) => document.getElementById('doc').editManager.selectLockup(lockupUid, false), uid);
    const seeded = await page.evaluate(() => ({
      a: document.getElementById('frame-a').hasAttribute('selected'),
      b: document.getElementById('frame-b').hasAttribute('selected'),
    }));
    check('사전 조건: lockup 전체 선택', seeded.a === true && seeded.b === true);

    const rectC = await rectOf('frame-c');
    await page.mouse.click(rectC.x + rectC.w / 2, rectC.y + rectC.h / 2);
    await page.waitForTimeout(150);
    const clickedC = await page.evaluate(() => ({
      a: document.getElementById('frame-a').hasAttribute('selected'),
      b: document.getElementById('frame-b').hasAttribute('selected'),
      c: document.getElementById('frame-c').hasAttribute('selected'),
      aLockup: document.getElementById('frame-a').hasAttribute('lockup-selected'),
      bLockup: document.getElementById('frame-b').hasAttribute('lockup-selected'),
    }));
    check('비멤버 클릭 → 그 프레임만 선택', clickedC.c === true && clickedC.a === false && clickedC.b === false,
      `a=${clickedC.a}, b=${clickedC.b}, c=${clickedC.c}`);
    check('lockup-selected 해제', clickedC.aLockup === false && clickedC.bLockup === false);

    const beforeC = await page.evaluate(() => {
      const c = document.getElementById('frame-c');
      const a = document.getElementById('frame-a');
      return { cLeft: c.left, aTop: a.top, bTop: document.getElementById('frame-b').top };
    });
    await drag(rectC, { ...rectC, x: rectC.x + 20 });
    const afterC = await page.evaluate(() => {
      const c = document.getElementById('frame-c');
      return {
        cLeft: c.left,
        aTop: document.getElementById('frame-a').top,
        bTop: document.getElementById('frame-b').top,
        aSelected: document.getElementById('frame-a').hasAttribute('selected'),
      };
    });
    check('이어진 드래그로 해당 프레임만 이동', afterC.cLeft > beforeC.cLeft
      && afterC.aTop === beforeC.aTop && afterC.bTop === beforeC.bTop,
      `c.left ${beforeC.cLeft}→${afterC.cLeft}, aTop=${afterC.aTop}, bTop=${afterC.bTop}`);
    check('이동 후에도 lockup 멤버 미선택 유지', afterC.aSelected === false);

    await page.evaluate((lockupUid) => document.getElementById('doc').editManager.selectLockup(lockupUid, false), uid);
    const rectC2 = await rectOf('frame-c');
    await page.keyboard.down('Control');
    await page.mouse.click(rectC2.x + rectC2.w / 2, rectC2.y + rectC2.h / 2);
    await page.keyboard.up('Control');
    await page.waitForTimeout(150);
    const mixed = await page.evaluate(() => ({
      a: document.getElementById('frame-a').hasAttribute('selected'),
      b: document.getElementById('frame-b').hasAttribute('selected'),
      c: document.getElementById('frame-c').hasAttribute('selected'),
    }));
    check('Ctrl+클릭 → 혼합 선택(lockup + 비멤버)', mixed.a === true && mixed.b === true && mixed.c === true,
      `a=${mixed.a}, b=${mixed.b}, c=${mixed.c}`);
  }

  console.log('\n21. 혼합 선택 이동 — lockup 유닛 + 비멤버');
  await reset();
  {
    const uid = await page.evaluate(() => document.getElementById('doc').editManager.createLockup(['frame-a', 'frame-b']));
    const selectMixed = (lockupUid) => page.evaluate((id) => {
      const manager = document.getElementById('doc').editManager;
      manager.selectLockup(id, false);
      manager._setMultiSelect(true);
      manager.selectLayout('frame-c');
      manager._setMultiSelect(false);
    }, lockupUid);
    const readMixed = () => page.evaluate(() => {
      const frame = (id) => document.getElementById(id);
      return {
        aTop: frame('frame-a').top,
        bTop: frame('frame-b').top,
        cTop: frame('frame-c').top,
        cLeft: frame('frame-c').left,
        aSel: frame('frame-a').hasAttribute('selected'),
        bSel: frame('frame-b').hasAttribute('selected'),
        cSel: frame('frame-c').hasAttribute('selected'),
        aLockup: frame('frame-a').hasAttribute('lockup-selected'),
      };
    });

    await selectMixed(uid);
    const mixed = await readMixed();
    check('사전 조건: lockup + 비멤버 혼합 선택', mixed.aSel && mixed.bSel && mixed.cSel);
    check('혼합 선택은 lockup 선택이 아니다', mixed.aLockup === false);

    const rectC = await rectOf('frame-c');
    const beforeC = await readMixed();
    await drag(rectC, { ...rectC, y: rectC.y + 180 });
    const afterC = await readMixed();
    check('비멤버 앵커 드래그: 비멤버 이동', afterC.cTop > beforeC.cTop,
      `c.top ${beforeC.cTop}→${afterC.cTop}`);
    check('비멤버 앵커 드래그: lockup 유닛 동반 이동',
      afterC.aTop > beforeC.aTop && afterC.bTop > beforeC.bTop,
      `a.top ${beforeC.aTop}→${afterC.aTop}, b.top ${beforeC.bTop}→${afterC.bTop}`);
    check('비멤버 앵커 드래그: 유닛 상대 간격 보존',
      (afterC.bTop - afterC.aTop) === (beforeC.bTop - beforeC.aTop));
    check('드래그 후 혼합 선택 유지', afterC.aSel && afterC.bSel && afterC.cSel);

    await reset();
    const uidA = await page.evaluate(() => document.getElementById('doc').editManager.createLockup(['frame-a', 'frame-b']));
    await selectMixed(uidA);
    const rectA = await rectOf('frame-a');
    const beforeA = await readMixed();
    await drag(rectA, { ...rectA, y: rectA.y + 180 });
    const afterA = await readMixed();
    check('멤버 앵커 드래그: lockup 유닛 이동', afterA.aTop > beforeA.aTop && afterA.bTop > beforeA.bTop,
      `a.top ${beforeA.aTop}→${afterA.aTop}, b.top ${beforeA.bTop}→${afterA.bTop}`);
    check('멤버 앵커 드래그: 비멤버 동반 이동', afterA.cTop > beforeA.cTop,
      `c.top ${beforeA.cTop}→${afterA.cTop}`);
    check('멤버 앵커 드래그: 유닛 상대 간격 보존',
      (afterA.bTop - afterA.aTop) === (beforeA.bTop - beforeA.aTop));

    await reset();
    const uidNudge = await page.evaluate(() => document.getElementById('doc').editManager.createLockup(['frame-a', 'frame-b']));
    await selectMixed(uidNudge);
    const beforeNudge = await readMixed();
    await page.evaluate(() => document.getElementById('doc').editManager.nudgeSelectedLayouts(0, 1, 1, 10, false));
    const afterNudge = await readMixed();
    check('혼합 선택 nudge: lockup 유닛 균일 이동',
      afterNudge.aTop === beforeNudge.aTop + 1 && afterNudge.bTop === beforeNudge.bTop + 1,
      `a ${beforeNudge.aTop}→${afterNudge.aTop}, b ${beforeNudge.bTop}→${afterNudge.bTop}`);
    check('혼합 선택 nudge: 비멤버 개별 이동', afterNudge.cTop > beforeNudge.cTop,
      `c.top ${beforeNudge.cTop}→${afterNudge.cTop}`);
    check('혼합 선택 nudge: 유닛 상대 간격 보존',
      (afterNudge.bTop - afterNudge.aTop) === (beforeNudge.bTop - beforeNudge.aTop));

    await reset();
    const uidEsc = await page.evaluate(() => document.getElementById('doc').editManager.createLockup(['frame-a', 'frame-b']));
    await selectMixed(uidEsc);
    const beforeEsc = await readMixed();
    const escFrom = await rectOf('frame-a');
    await page.mouse.move(escFrom.x + escFrom.w / 2, escFrom.y + escFrom.h / 2);
    await page.mouse.down();
    await page.mouse.move(escFrom.x + escFrom.w / 2, escFrom.y + escFrom.h / 2 + 100, { steps: 8 });
    await page.waitForTimeout(120);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await page.waitForTimeout(200);
    const afterEsc = await readMixed();
    check('혼합 선택 ESC: lockup 멤버 전원 원복',
      afterEsc.aTop === beforeEsc.aTop && afterEsc.bTop === beforeEsc.bTop,
      `a ${beforeEsc.aTop}→${afterEsc.aTop}, b ${beforeEsc.bTop}→${afterEsc.bTop}`);
    check('혼합 선택 ESC: 비멤버 원복',
      afterEsc.cTop === beforeEsc.cTop && afterEsc.cLeft === beforeEsc.cLeft,
      `c ${beforeEsc.cLeft}/${beforeEsc.cTop}→${afterEsc.cLeft}/${afterEsc.cTop}`);

    await reset();
    await page.evaluate(() => {
      const manager = document.getElementById('doc').editManager;
      manager.createLockup(['frame-a', 'frame-b']);
      manager.createLockup(['frame-c', 'frame-d']);
      manager.selectLayout(['frame-a', 'frame-b', 'frame-c', 'frame-d']);
    });
    const readUnitTops = () => page.evaluate(() => {
      const top = (id) => document.getElementById(id).top;
      return { a: top('frame-a'), b: top('frame-b'), c: top('frame-c'), d: top('frame-d') };
    });
    const beforeUnitEsc = await readUnitTops();
    const unitEscFrom = await rectOf('frame-a');
    await page.mouse.move(unitEscFrom.x + unitEscFrom.w / 2, unitEscFrom.y + unitEscFrom.h / 2);
    await page.mouse.down();
    await page.mouse.move(unitEscFrom.x + unitEscFrom.w / 2, unitEscFrom.y + unitEscFrom.h / 2 + 100, { steps: 8 });
    await page.waitForTimeout(120);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await page.waitForTimeout(200);
    const afterUnitEsc = await readUnitTops();
    check('혼합 선택 ESC: 동반 lockup 유닛 원복',
      afterUnitEsc.c === beforeUnitEsc.c && afterUnitEsc.d === beforeUnitEsc.d,
      `c ${beforeUnitEsc.c}→${afterUnitEsc.c}, d ${beforeUnitEsc.d}→${afterUnitEsc.d}`);

    await reset();
    const uidCross = await page.evaluate(() => document.getElementById('doc').editManager.createLockup(['frame-a', 'frame-b']));
    await selectMixed(uidCross);
    const beforeCross = await readMixed();
    const p2 = await rectOf('doc-p2');
    const crossFrom = await rectOf('frame-a');
    await drag(crossFrom, { x: p2.x + p2.w * 0.3, y: p2.y + p2.h * 0.3, w: 1, h: 1 });
    const afterCross = await page.evaluate(() => {
      const c = document.getElementById('frame-c');
      return {
        aPage: document.getElementById('frame-a').closest('x-layout-page')?.id ?? null,
        bPage: document.getElementById('frame-b').closest('x-layout-page')?.id ?? null,
        cLeft: c.left,
        cTop: c.top,
        cInlineLeft: c.style.left,
        cInlineTop: c.style.top,
        cTransform: getComputedStyle(c).transform,
      };
    });
    check('혼합 크로스페이지: 앵커 유닛 p2 착지',
      afterCross.aPage === 'doc-p2' && afterCross.bPage === 'doc-p2',
      `a=${afterCross.aPage}, b=${afterCross.bPage}`);
    check('혼합 크로스페이지: 비멤버 좌표 불변',
      afterCross.cLeft === beforeCross.cLeft && afterCross.cTop === beforeCross.cTop,
      `c ${beforeCross.cLeft}/${beforeCross.cTop}→${afterCross.cLeft}/${afterCross.cTop}`);
    check('혼합 크로스페이지: 비멤버 프리뷰 잔류 없음',
      afterCross.cInlineLeft === '' && afterCross.cInlineTop === '' && afterCross.cTransform === 'none',
      `inline=${afterCross.cInlineLeft}/${afterCross.cInlineTop}, transform=${afterCross.cTransform}`);
  }

  console.log('\n22. lockup 유닛 잠금 — 부분 잠금 이동 차단');
  await reset();
  {
    const uid = await page.evaluate(() => {
      const manager = document.getElementById('doc').editManager;
      const lockupUid = manager.createLockup(['frame-a', 'frame-b']);
      manager.setFrameLock(['frame-a'], true);
      return lockupUid;
    });
    const lockState = await page.evaluate((id) => {
      const manager = document.getElementById('doc').editManager;
      manager.clearLayoutSelection(false);
      manager.selectLockup(id, false);
      return {
        unitLocked: manager.isLockupLocked(id),
        aSel: document.getElementById('frame-a').hasAttribute('selected'),
        bSel: document.getElementById('frame-b').hasAttribute('selected'),
      };
    }, uid);
    check('멤버 하나 잠금 → 유닛 잠금', lockState.unitLocked === true);
    check('잠긴 유닛은 선택되지 않는다(부분 선택 금지)', lockState.aSel === false && lockState.bSel === false);

    const readPersistedLock = () => page.evaluate(() => {
      const doc = document.getElementById('doc');
      doc.layout();
      const findFrame = (frames) => {
        for (const frame of frames ?? []) {
          if (frame.id === 'frame-a') return frame;
          if (Array.isArray(frame.children)) {
            const nested = findFrame(frame.children);
            if (nested) return nested;
          }
        }
        return null;
      };
      const frame = findFrame(doc.data.pages?.[0]?.children);
      return { lock: frame?.lock, hasKey: frame !== null && 'lock' in frame };
    });
    const persistedLocked = await readPersistedLock();
    check('잠금 저장: data에 lock:true 방출', persistedLocked.lock === true && persistedLocked.hasKey === true,
      `lock=${persistedLocked.lock}, hasKey=${persistedLocked.hasKey}`);

    const beforeLockDrag = await page.evaluate(() => ({
      a: document.getElementById('frame-a').top,
      b: document.getElementById('frame-b').top,
    }));
    const lockedFrom = await rectOf('frame-b');
    await drag(lockedFrom, { ...lockedFrom, y: lockedFrom.y + 80 });
    const afterLockDrag = await page.evaluate(() => ({
      a: document.getElementById('frame-a').top,
      b: document.getElementById('frame-b').top,
    }));
    check('잠긴 유닛 드래그는 무이동(잠긴 멤버 포함)',
      afterLockDrag.a === beforeLockDrag.a && afterLockDrag.b === beforeLockDrag.b,
      `a ${beforeLockDrag.a}→${afterLockDrag.a}, b ${beforeLockDrag.b}→${afterLockDrag.b}`);

    const unlocked = await page.evaluate((id) => {
      const manager = document.getElementById('doc').editManager;
      manager.setFrameLock(['frame-a', 'frame-b'], false);
      manager.selectLockup(id, false);
      return {
        unitLocked: manager.isLockupLocked(id),
        aSel: document.getElementById('frame-a').hasAttribute('selected'),
        bSel: document.getElementById('frame-b').hasAttribute('selected'),
      };
    }, uid);
    check('유닛 잠금 해제 후 선택 복구', unlocked.unitLocked === false && unlocked.aSel && unlocked.bSel);
    const persistedUnlocked = await readPersistedLock();
    check('해제 저장: lock 키 미방출(omit-when-false)', persistedUnlocked.hasKey === false,
      `lock=${persistedUnlocked.lock}, hasKey=${persistedUnlocked.hasKey}`);

    await page.evaluate(() => document.getElementById('doc').editManager.setFrameLock(['frame-a'], true));
    const pruned = await page.evaluate(() => ({
      a: document.getElementById('frame-a').hasAttribute('selected'),
      b: document.getElementById('frame-b').hasAttribute('selected'),
    }));
    check('API 단일 멤버 잠금 → 유닛 전체 선택 프룬', pruned.a === false && pruned.b === false,
      `aSel=${pruned.a}, bSel=${pruned.b}`);
  }

  console.log('\n23. 조상 잠금 lockup — 유닛 잠금 판정');
  await reset();
  {
    const uid = await page.evaluate(() => {
      const manager = document.getElementById('doc').editManager;
      const lockupUid = manager.createLockup(['nested-a', 'nested-a2']);
      manager.setFrameLock(['frame-container'], true);
      manager.clearLayoutSelection(false);
      manager.selectLockup(lockupUid, false);
      return lockupUid;
    });
    const state = await page.evaluate((id) => {
      const manager = document.getElementById('doc').editManager;
      return {
        unitLocked: manager.isLockupLocked(id),
        containerLocked: document.getElementById('frame-container').lock,
        aSel: document.getElementById('nested-a').hasAttribute('selected'),
        bSel: document.getElementById('nested-a2').hasAttribute('selected'),
      };
    }, uid);
    check('조상 잠금 → 유닛 잠금 판정', state.containerLocked === true && state.unitLocked === true,
      `container=${state.containerLocked}, unit=${state.unitLocked}`);
    check('조상 잠긴 유닛은 선택되지 않는다', state.aSel === false && state.bSel === false,
      `aSel=${state.aSel}, bSel=${state.bSel}`);
  }

  console.log('\n24. 스프레드 lockup 페이지 왕복 드래그 — 멤버·박스 동기 추종 (드랍 전)');
  await reset();
  {
    // 가로 스프레드(좌/우 페이지 나란히 배치)로 재구성해 비앵커 멤버가 먼저 면 경계를 넘는 상황 재현
    const uid = await page.evaluate(() => {
      const doc = document.getElementById('doc');
      const prev = doc.data;
      doc.data = {
        ...prev,
        slotMode: 'positional',
        spreadPages: 2,
        pages: prev.pages.map((p, idx) => idx === 0
          ? {
              ...p,
              children: [
                { type: 'frame', id: 'frame-a', left: 0, top: 2, width: 1, height: 6, position: 'static', zIndex: 1 },
                { type: 'frame', id: 'frame-b', left: 2, top: 2, width: 1, height: 6, position: 'static', zIndex: 2 },
                { type: 'frame', id: 'frame-c', left: 15, top: 80, width: 30, height: 20, position: 'absolute', zIndex: 3 },
                { type: 'frame', id: 'frame-d', left: 60, top: 80, width: 30, height: 20, position: 'absolute', zIndex: 4 },
              ],
            }
          : { ...p, children: [] }),
      };
      doc.layout();
      const manager = doc.editManager;
      manager.layoutEditMode = { type: 'move' };
      const lockupUid = manager.createLockup(['frame-a', 'frame-b']);
      manager.selectLockup(lockupUid, false);
      return lockupUid;
    });

    const inspectVisual = (ids) => page.evaluate((memberIds) => {
      const p1 = document.getElementById('doc-p1').getBoundingClientRect();
      const p2 = document.getElementById('doc-p2').getBoundingClientRect();
      const rects = memberIds.map((id) => {
        const el = document.getElementById(id);
        const r = el.getBoundingClientRect();
        return { id, left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
      });
      const union = {
        left: Math.min(...rects.map(r => r.left)),
        top: Math.min(...rects.map(r => r.top)),
        right: Math.max(...rects.map(r => r.right)),
        bottom: Math.max(...rects.map(r => r.bottom)),
      };
      let box = null;
      for (const pageEl of [document.getElementById('doc-p1'), document.getElementById('doc-p2')]) {
        const boxEl = pageEl.shadowRoot?.querySelector('[data-lockup-box]');
        if (boxEl) {
          const br = boxEl.getBoundingClientRect();
          box = { pageId: pageEl.id, left: br.left, top: br.top, right: br.right, bottom: br.bottom };
          break;
        }
      }
      return { p1, p2, rects, union, box };
    }, ids);

    const boxMatchesUnion = (v, tol = 6) => {
      if (!v.box) return false;
      return Math.abs(v.box.left - v.union.left) <= tol
        && Math.abs(v.box.right - v.union.right) <= tol
        && Math.abs(v.box.top - v.union.top) <= tol
        && Math.abs(v.box.bottom - v.union.bottom) <= tol;
    };

    const p1Rect = await rectOf('doc-p1');
    const p2Rect = await rectOf('doc-p2');
    const fromA = await rectOf('frame-a');
    const startVisual = await inspectVisual(['frame-a', 'frame-b']);
    const initialGapPx = startVisual.rects[1].left - startVisual.rects[0].left;

    const startX = fromA.x + fromA.w / 2;
    const startY = fromA.y + fromA.h / 2;
    await page.mouse.move(startX, startY);
    await page.mouse.down();

    // 1) 경계 걸침 구간(거터/접힘 부근): 비앵커 frame-b가 먼저 p2에 닿아도 두 멤버와 박스가 함께 이동
    await page.mouse.move(p2Rect.x - 10, startY, { steps: 8 });
    await page.waitForTimeout(80);
    const midFold = await inspectVisual(['frame-a', 'frame-b']);
    const foldGapPx = midFold.rects[1].left - midFold.rects[0].left;
    check('경계 구간: 두 멤버 간격 유지(분리 없음)', Math.abs(foldGapPx - initialGapPx) <= 4,
      `gap ${initialGapPx.toFixed(1)}→${foldGapPx.toFixed(1)}`);
    check('경계 구간: lockup 박스가 멤버 union을 추종', boxMatchesUnion(midFold),
      `box=${JSON.stringify(midFold.box)} union=${JSON.stringify(midFold.union)}`);

    // 2) p2 내부로 이동 (static 스냅 프리뷰 상태): 두 멤버와 lockup 박스가 모두 p2로 이동
    await page.mouse.move(p2Rect.x + p2Rect.w * 0.3, startY, { steps: 8 });
    await page.waitForTimeout(80);
    const onP2 = await inspectVisual(['frame-a', 'frame-b']);
    check('p2 이동 중: 두 멤버 모두 p2 영역 안',
      onP2.rects[0].left >= p2Rect.x - 2 && onP2.rects[1].right <= p2Rect.x + p2Rect.w + 2,
      `a.left=${onP2.rects[0].left.toFixed(1)}, b.right=${onP2.rects[1].right.toFixed(1)}, p2=[${p2Rect.x.toFixed(1)},${(p2Rect.x + p2Rect.w).toFixed(1)}]`);
    check('p2 이동 중: lockup 박스가 p1에 남지 않고 union 추종', boxMatchesUnion(onP2),
      `box=${JSON.stringify(onP2.box)} union=${JSON.stringify(onP2.union)}`);

    // 3) 다시 p1로 복귀 (드랍 없이 왕복): 두 멤버와 lockup 박스가 모두 p1로 복귀
    await page.mouse.move(startX + 10, startY, { steps: 10 });
    await page.waitForTimeout(80);
    const backOnP1 = await inspectVisual(['frame-a', 'frame-b']);
    check('p1 복귀 중: 두 멤버 모두 p1 영역 안(잔류 없음)',
      backOnP1.rects[0].left >= p1Rect.x - 2 && backOnP1.rects[1].right <= p1Rect.x + p1Rect.w + 2,
      `a.left=${backOnP1.rects[0].left.toFixed(1)}, b.right=${backOnP1.rects[1].right.toFixed(1)}, p1=[${p1Rect.x.toFixed(1)},${(p1Rect.x + p1Rect.w).toFixed(1)}]`);
    check('p1 복귀 중: lockup 박스가 union 추종', boxMatchesUnion(backOnP1),
      `box=${JSON.stringify(backOnP1.box)} union=${JSON.stringify(backOnP1.union)}`);

    // 4) 다시 p2로 넘겨서 드랍
    await page.mouse.move(p2Rect.x + p2Rect.w * 0.3, startY, { steps: 10 });
    await page.waitForTimeout(80);
    await page.mouse.up();
    await page.waitForTimeout(250);
    const dropped = await readLockup(uid);
    check('static 왕복 후 p2 드랍: 두 멤버 모두 p2 소속',
      dropped.a?.pageId === 'doc-p2' && dropped.b?.pageId === 'doc-p2',
      `a=${dropped.a?.pageId}, b=${dropped.b?.pageId}`);
    check('static 왕복 후 p2 드랍: 상대 열 간격 보존',
      (dropped.b?.left ?? 0) - (dropped.a?.left ?? 0) === 2,
      `a=${dropped.a?.left}, b=${dropped.b?.left}`);

    // 5) absolute lockup도 동일 스프레드에서 p1→p2→p1 왕복 검증
    const absUid = await page.evaluate(() => {
      const manager = document.getElementById('doc').editManager;
      const id = manager.createLockup(['frame-c', 'frame-d']);
      manager.selectLockup(id, false);
      return id;
    });
    const fromC = await rectOf('frame-c');
    const absStartX = fromC.x + fromC.w / 2;
    const absStartY = fromC.y + fromC.h / 2;
    await page.mouse.move(absStartX, absStartY);
    await page.mouse.down();
    await page.mouse.move(p2Rect.x + p2Rect.w * 0.25, absStartY, { steps: 10 });
    await page.waitForTimeout(80);
    const absOnP2 = await inspectVisual(['frame-c', 'frame-d']);
    check('absolute p2 이동 중: 두 멤버 모두 p2 영역 안',
      absOnP2.rects[0].left >= p2Rect.x - 2 && absOnP2.rects[1].left >= p2Rect.x - 2,
      `c.left=${absOnP2.rects[0].left.toFixed(1)}, d.left=${absOnP2.rects[1].left.toFixed(1)}, p2.x=${p2Rect.x.toFixed(1)}`);
    check('absolute p2 이동 중: lockup 박스가 union 추종', boxMatchesUnion(absOnP2),
      `box=${JSON.stringify(absOnP2.box)} union=${JSON.stringify(absOnP2.union)}`);

    await page.mouse.move(absStartX + 10, absStartY, { steps: 10 });
    await page.waitForTimeout(80);
    const absBackP1 = await inspectVisual(['frame-c', 'frame-d']);
    check('absolute p1 복귀 중: 두 멤버 모두 p1 영역 안',
      absBackP1.rects[0].left >= p1Rect.x - 2 && absBackP1.rects[1].right <= p1Rect.x + p1Rect.w + 2,
      `c.left=${absBackP1.rects[0].left.toFixed(1)}, d.right=${absBackP1.rects[1].right.toFixed(1)}, p1=[${p1Rect.x.toFixed(1)},${(p1Rect.x + p1Rect.w).toFixed(1)}]`);
    check('absolute p1 복귀 중: lockup 박스가 union 추종', boxMatchesUnion(absBackP1),
      `box=${JSON.stringify(absBackP1.box)} union=${JSON.stringify(absBackP1.union)}`);
    await page.mouse.up();
    await page.waitForTimeout(200);
    const absDropped = await readLockup(absUid);
    check('absolute p1 복귀 드랍: 두 멤버 p1 유지',
      absDropped.c?.pageId === 'doc-p1' && absDropped.d?.pageId === 'doc-p1',
      `c=${absDropped.c?.pageId}, d=${absDropped.d?.pageId}`);
  }

  await page.evaluate(() => { document.getElementById('doc').editManager.clearLayoutSelection(false); });
  check('페이지 런타임 에러 없음', pageErrors.length === 0, pageErrors.join(' | '));

  console.log(`\n결과: ${harness.passCount} passed, ${harness.failCount} failed\n`);
  if (harness.failCount > 0) {
    console.log('실패 항목:', failures.join(', '));
    process.exitCode = 1;
  }


} finally {
  if (browser) await browser.close().catch(() => {});
  await stop();
}
