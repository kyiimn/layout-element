# 크로스페이지 드래그 중 오버랩 문맥 재스코프 (CROSS_PAGE_DRAG_OVERLAY)

> 상태: **설계 확정 (구현 대기)**
> 범위: `packages/layout-element` (엔진 + 드래그 컨트롤러 + 검증 스크립트 + 문서)
> 승인: `layout-element` 수정은 사용자 승인 필요 (AGENTS.md)

---

## 1. 문제 정의

A/B 스프레드에서 A면에 **이미지(높은 z)** 와 **텍스트 프레임**이 있고, 이미지가 텍스트를 오버랩(텍스트가 이미지를 회피)하고 있다.

텍스트 프레임을 **A면 → B면으로 드래그**하는 도중, B면에는 아무것도 없는데도 드래그 텍스트 프레임의 텍스트가 A면 이미지 자리를 계속 비우는(phantom 오버랩) 증상이 나타난다. **드롭하면 정상화**된다.

- B면에 다른 오버랩 대상이 있으면 증상이 나타나지 않음.
- B면이 비어 있으면 증상 발생.

핵심: **드래그 텍스트 프레임의 `overlayEngines`에 A면 이미지가 잔류하고, 크로스페이지 드래그 중 초기화/재스코프되지 않는다.**

---

## 2. 근본 원인

### 2.1 엔진 좌표계의 성질

각 `PageEngine`의 `absRect`는 **자기 페이지 로컬 좌표(원점 0,0)** 이다. 페이지 간 오프셋은 프레임의 `absRect`에 없고, foreign 오버레이 페어링 단계(`DocumentEngine._buildForeignOverlays`의 `leftMm`/`cumByPage`)에서만 합산된다.

따라서 `checkTextWrapMm(a.absRect, b.absRect)`는 **두 프레임이 같은 페이지일 때만 유효**하다.

### 2.2 크로스페이지 드래그 중 프레임의 상태

- `layout-edit-controller.ts:1096-1097` — 크로스페이지 드래그(`cross.active`)는 `_applyReparentDragMove`로 라우팅.
- `layout-edit-controller.ts:4705-4741` — 부모(A면) 밖(`isInside === false`)이면 `frame.left/top`은 **A면 경계로 클램프**(4721-4722)되고, 실제 이동은 CSS `transform`으로만 처리(4741).
- 결과: 드래그 텍스트 프레임의 **엔진 `absRect`는 A면에 머물고**, 시각적 이동만 `transform`으로 일어난다. 프레임은 A면의 `childFrameEngines`에 **그대로 남아 있다**.

### 2.3 오버랩 판정 경로 (페이지 소속 없음)

`frame-engine.ts:1061-1116` `overlayElements` getter:

```ts
const isSpanReverse = this._crossPageSpan !== null && this._spanForeignOverlays.length > 0;
const rawSiblingFramees = isSpanReverse ? [] : this._parent.childFrameEngines;   // A면 형제 = 이미지 포함
const foreignFramees = isSpanReverse ? this._spanForeignOverlays : (this._parent.foreignOverlays ?? []);
const draggedIds = this._parent.draggedFrameIds;
const siblingFramees = draggedIds && draggedIds.size > 0
  ? rawSiblingFramees.filter(f => !(f.data.id && draggedIds.has(f.data.id)))
  : rawSiblingFramees;
...
const candidates = [...siblingFramees, ...foreignFramees].filter(e => e !== this);
list.push(...filterOverlayCandidates(this, candidates));   // 1107
```

`draggedFrameIds`는 **"드래그 중인 형제"를 후보에서 제외**할 뿐, 소비자(드래그 텍스트 프레임 자신)의 후보에서 **A면 이미지를 제외하지 않는다** (이미지는 드래그 대상이 아님).

`overlay-filter.ts:208-223` `filterOverlayCandidates` → `checkTextWrapMm`(`overlap-engine.ts:35-41`)는 **순수 사각 교차**이며 페이지/pageIndex/spread 소속 판정이 전혀 없다.

### 2.4 결과: A면 이미지가 `overlayEngines`에 잔류

`page-engine.ts:1292-1298` `computeOverlayForTextFrame`:

```ts
const baseOverlay = frameEngine.overlayElements;   // A면 형제 = [이미지]
const relevantTransient = filterOverlayCandidates(frameEngine, this._transientOverlays); // A면 transient = 비어있음
return relevantTransient.length === 0 ? baseOverlay : [...baseOverlay, ...relevantTransient];
```

A면의 `_transientOverlays`는 비어 있으므로(드래그 프레임은 B면에 주입됨) `[이미지]`가 그대로 반환된다.

`page-engine.ts:1315-1347` `refreshTextFrameOverlay`의 **참조 동일성 스킵**(1324-1328)으로, 드래그 내내 `newOverlay`가 `[이미지]`(동일 참조)로 계산되어 `overlayEngines`가 **초기화되지 않는다**.

### 2.5 "B면에 다른 항목 있으면 정상"의 이유

`document-engine.ts:679-796` `_buildForeignOverlays`는 **토폴로지 시그니처(`topologyKey`)가 바뀔 때만** 재열거하고, 그때 `draggedFrameIds`를 각 면에 전파(697) + 영향 면 재렌더를 수행한다. B면에 교차 쌍이 생기면 토폴로지가 바뀌어 재열거 → stale 문맥이 갱신된다. B면이 비면 토폴로지 불변 → 재열거 스킵 → stale `overlayEngines` 잔류.

---

## 3. 설계 결정

**옵션 2 채택: 드래그 프레임 자신의 소비자(consumer) 오버랩 문맥을 타깃 페이지(B) 기준으로 재스코프.**

옵션 1(페이지 게이트를 `filterOverlayCandidates`/`checkTextWrapMm`에 추가)은 기각. 이유:

- 순수 함수의 책임을 오염시킴 (호출부들이 이미 좌표계를 맞춰 전달하므로 정상 경로에서는 중복 검사).
- 증상(phantom)만 가리고, 드래그 프레임이 B면 실제 콘텐츠를 회피하지 못하는 2차 결함이 남음.

옵션 2는 상태 불일치(물리 부모 A vs 논리 타깃 B)를 직접 해소하고, 기존 기계장치(`_applyCrossPageOverlays`가 B면 문단 ← 드래그 프레임 회피를 처리)와 **대칭**이다. 기존 `isSpanReverse`/`_spanForeignOverlays` 패턴을 그대로 미러링한다.

### 3.1 핵심 아이디어

드래그 텍스트 프레임의 `overlayElements`가, 크로스페이지 드래그 중에는 **물리 부모(A)의 형제/foreign 대신 "타깃 페이지(B)의 형제 + B의 foreign overlay"를 (A 로컬 좌표로 병진한) 뷰**를 소비하도록 한다.

- A면 이미지는 후보에서 빠진다 → **phantom 제거** (보고된 버그).
- B면 콘텐츠가 후보에 들어온다 → **드래그 중 미리보기 회피** (대칭적 정확성; §8 제한사항 참조).

### 3.2 재사용 프리미티브: `TransientOverlay`

`transient-overlay.ts:132-262`의 `TransientOverlay`는 이미 **"실제 `FrameEngine`의 콘텐츠 의미론(`contentType`/`contentElement`/`visible`/`renderZIndex`/`generation`/`childEngines`/`absTransformS`/`rotatedAabbOf`/`data`)을 유지하면서 `absRect`만 대상 페이지 로컬 좌표로 재배치한 뷰"**를 제공한다. 이미지면 `contentElement`가 `TransientImageOverlay`(`transient-overlay.ts:42-118`, `displayRect`/`contentAbsRect`/`computeTextWrap`를 델타 병진)를 반환해 픽셀(contour) 판정도 좌표계가 맞는다.

**따라서 B면 형제/foreign을 A면 로컬로 병진해 드래그 프레임의 소비자 문맥에 주입할 때 `TransientOverlay`를 그대로 재사용한다.**

---

## 4. 좌표계 분석 (병진 공식)

드래그 텍스트 프레임의 텍스트 레이아웃은 물리 부모(A)의 `absRect`(A면 클램프 위치)를 원점으로, 오버레이 `absRect`(A 로컬)와 비교한다. 따라서 B면 후보를 A 로컬로 병진해야 한다.

- 소스 페이지(A) = `frame.closest('x-layout-page')`, 타깃 페이지(B) = `crossTargetPage`.
- `targetRect = crossTargetPage.getBoundingClientRect()`, `ownerRect = sourcePage.getBoundingClientRect()`.
- 병진 델타(mm):
  - `dxMm = manager.screenPxToMm(targetRect.left - ownerRect.left)`
  - `dyMm = manager.screenPxToMm(targetRect.top - ownerRect.top)`
- 후보 `c`(B 로컬 `absRect`)의 병진 rect:
  - `{ absLeft: c.absRect.absLeft + dxMm, absTop: c.absRect.absTop + dyMm, absWidth: c.absRect.absWidth, absHeight: c.absRect.absHeight }`

> `manager.screenPxToMm`은 `LayoutEditController._aabbCenterToOriginMm`(3585-3595)이 이미 사용하는 매니저 헬퍼다.

---

## 5. 구현 명세

### 5.1 `frame-engine.ts` — 새 소비자 채널

**필드 추가** (기존 메모이제이션 필드 164-169 근처):

```ts
/**
 * 크로스페이지 드래그 중 이 프레임이 소비자(consumer)일 때 사용할 오버랩 후보 뷰.
 *
 * 드래그 프레임 자신의 오버랩 판정은 물리 부모(A) 형제를 소비하면 안 되고,
 * 타깃 페이지(B)의 형제/foreign을 A 로컬로 병진한 뷰를 소비해야 한다.
 * null이면 정상 소비(물리 부모 형제/foreign), non-null이면 이 목록만 소비.
 * `TransientOverlay`(A 로컬 rect)를 `FrameEngine`으로 캐스팅해 보관한다.
 */
private _transientConsumerOverlays: FrameEngine[] | null = null;
```

**메서드 추가**:

```ts
/**
 * 크로스페이지 드래그 중 소비자 오버랩 후보 뷰를 설정한다.
 * `_generation++`로 `overlayElements` 캐시(자기 generation 키)를 무효화한다.
 * @param overlays - 타깃 페이지 후보의 `TransientOverlay`(소스 페이지 로컬 rect)
 */
setTransientConsumerOverlays(overlays: FrameEngine[]): void {
  this._transientConsumerOverlays = overlays;
  this._generation++;
}

/**
 * 소비자 오버랩 후보 뷰를 해제한다 (드래그 종료/취소/드롭).
 * @returns 실제로 해제되었는지 여부
 */
clearTransientConsumerOverlays(): boolean {
  if (this._transientConsumerOverlays === null) return false;
  this._transientConsumerOverlays = null;
  this._generation++;
  return true;
}
```

**`overlayElements` getter 수정** (1061-1116):

```ts
const isSpanReverse = this._crossPageSpan !== null && this._spanForeignOverlays.length > 0;
const isTransientConsumer = this._transientConsumerOverlays !== null;
const rawSiblingFramees = (isSpanReverse || isTransientConsumer) ? [] : this._parent.childFrameEngines;
const foreignFramees = isSpanReverse
  ? this._spanForeignOverlays
  : isTransientConsumer
    ? this._transientConsumerOverlays!
    : (this._parent.foreignOverlays ?? []);
```

- 나머지(`draggedIds` 필터, `parentOverlay` 병합, `filterOverlayCandidates`)는 그대로 둔다.
- `isTransientConsumer`일 때 `siblingFramees = []`가 되어 물리 부모(A) 형제(이미지)가 후보에서 제외된다.
- 메모이제이션 캐시 키는 `setTransientConsumerOverlays`의 `_generation++`로 무효화되므로 **추가 캐시 키 필드는 불필요**하다.

> 참고: `this._parent.overlayElements`(1085)는 페이지 단위 부모 전파이며, 최상위 프레임의 부모 `PageEngine.overlayElements`(page-engine.ts:497)는 빈 목록이므로 `isTransientConsumer` 경로에서도 기존 동작을 유지하면 된다. 구현 시 이 값이 빈 목록임을 확인할 것.

### 5.2 `layout-edit-controller.ts` — 컨트롤러 배선

**`_applyCrossPageOverlays` 확장** (5058-5094). 기존 로직(드래그 프레임을 B면 `_transientOverlays`에 주입)에 더해, 각 드래그 프레임 자신의 소비자 문맥을 설정한다.

```ts
private _applyCrossPageOverlays(frames, crossTargetPage) {
  if (this._transientOverlayPage && this._transientOverlayPage !== crossTargetPage) {
    this._transientOverlayPage.setTransientDragOverlays([]);
    this._transientOverlayPage = null;
    this._clearTransientConsumerOverlays();          // (신규)
  }
  if (!crossTargetPage) { this._clearTransientConsumerOverlays(); return; }  // (신규)

  const targetRect = crossTargetPage.getBoundingClientRect();

  // (기존) 드래그 프레임들을 B면 transient overlay로 주입
  const overlays: FrameEngine[] = [];
  for (const frame of frames) { /* 기존 TransientOverlay 생성 */ }
  this._transientOverlayPage = crossTargetPage;
  crossTargetPage.setTransientDragOverlays(overlays);

  // (신규) 각 드래그 프레임의 소비자 문맥 = B면 형제 + B면 foreign (A 로컬 병진)
  const draggedIds = new Set(frames.map(f => f.id).filter(Boolean) as string[]);
  const targetEngine = crossTargetPage.engine;
  for (const frame of frames) {
    const engine = frame.engine;
    const sourcePage = frame.closest('x-layout-page') as LayoutPageElement | null;
    if (!engine || !sourcePage || !targetEngine) continue;
    const ownerRect = sourcePage.getBoundingClientRect();
    const dxMm = manager.screenPxToMm(targetRect.left - ownerRect.left);
    const dyMm = manager.screenPxToMm(targetRect.top - ownerRect.top);
    const consumer: FrameEngine[] = [];
    const push = (c: FrameEngine) => {
      if (c.data?.id && draggedIds.has(c.data.id)) return;   // 드래그 프레임 자신/동반 제외
      const a = c.absRect;
      consumer.push(new TransientOverlay(c, {
        absLeft: a.absLeft + dxMm, absTop: a.absTop + dyMm,
        absWidth: a.absWidth, absHeight: a.absHeight,
      }) as unknown as FrameEngine);
    };
    for (const s of targetEngine.childFrameEngines) push(s);
    for (const f of targetEngine.foreignOverlays as FrameEngine[]) push(f);
    engine.setTransientConsumerOverlays(consumer);
  }

  // (신규) 드래그 프레임 자신의 문단 재렌더
  for (const frame of frames) {
    for (const tf of frame.querySelectorAll<LayoutTextFrameElement>('x-layout-text-frame')) {
      tf.renderForDrag();
    }
  }
}
```

- `B.childFrameEngines`는 B면의 **커밋 형제**(B 로컬 `absRect`).
- `B.foreignOverlays`는 이미 B 로컬로 병진된 `TransientOverlay` 뷰(다른 면에서 넘어온 고-z). `push`가 `c.absRect`를 읽고 다시 병진하므로 균일하게 처리된다.
- B면 `_transientOverlays`는 이 시점 드래그 프레임들 자신이므로 소비자 후보에 포함하지 않는다.

**`_clearTransientOverlay` 확장** (5097-5104): 드래그 프레임들의 `clearTransientConsumerOverlays()` 호출 + 해당 문단 재렌더.

```ts
private _clearTransientConsumerOverlays(): void {
  // 드래그 중이던 프레임들에 대해 engine.clearTransientConsumerOverlays() 후
  // 각 프레임 문단 renderForDrag()로 원상 복귀.
}
```

드래그 대상 프레임 집합은 `this._manager._getDragTargets()` 또는 별도 보관 필드로 추적한다(아래 §5.3).

### 5.3 드래그 라이프사이클 통합

기존 `_applyCrossPageOverlays` 호출 지점(rAF 루프 `layout-edit-controller.ts:1056-1060`)은 유지하되, `crossPageDrag === false` 분기(`_clearTransientOverlay`)와 ESC 취소(`_onKeyDown`, 2232), 드롭 커밋 경로 모두에서 **소비자 채널도 함께 해제**되도록 `_clearTransientOverlay`에 통합한다.

- **드래그 시작**: 특별 작업 없음 (소비자 채널은 `_applyCrossPageOverlays`가 크로스페이지 진입 시 최초 설정).
- **rAF 이동**: `_applyCrossPageOverlays(dragTargets, cross.target)`가 매 프레임 소비자 채널을 재설정 (`setTransientConsumerOverlays`의 `_generation++` → 캐시 무효화 → 재계산).
- **드롭**: `_clearTransientOverlay`가 소비자 채널 해제 → 이후 reparent/`document.layout()`이 B면 트리로 재구성되어 정상화.
- **ESC 취소**: `_clearTransientOverlay`가 소비자 채널 해제 → 프레임 원위치 + 원래 A면 오버랩 복원.
- **B면 재진입/다른 면 전환**: `_transientOverlayPage !== crossTargetPage` 분기(5062-5065)에서 이전 페이지 해제 + 새 페이지 재설정.

### 5.4 필요한 import

`layout-edit-controller.ts`는 이미 `TransientOverlay`를 import한다(11행). `LayoutTextFrameElement` 타입은 기존 사용 여부 확인 후 필요 시 import.

---

## 6. 엣지 케이스

1. **다중 선택 드래그**: `frames`(dragTargets) 전체에 대해 각각 소비자 채널을 설정. `draggedIds`로 자기/동반 프레임을 후보에서 제외.
2. **lockup 드래그**: 멤버는 dragTargets에 포함되므로 동일 경로. lockup은 걸침 금지(ENGINE.md §15 R13)이므로 `_applyCrossPageOverlays`는 개별 멤버 단위로 호출된다.
3. **회전 프레임**: `TransientOverlay.absTransformS`(169-181)가 소스 유효 회전(Σθ) 선형부를 유지하고 대상 중심으로 재앵커하므로 회전 후보/소비자도 정합. 단, 크로스페이지 드래그 중 회전 소비자(드래그 프레임 자신)의 재앵커는 `rotatedAabbOf`(259-261)가 소비하므로 안전.
4. **걸침(span) 프레임**: `isSpanReverse` 분기가 우선하므로, 걸침 프레임은 기존 `_spanForeignOverlays` 경로를 유지한다. `isTransientConsumer`는 비걸침 드래그에만 적용된다. 구현 시 두 플래그가 동시에 참이 되는 입력이 없음을 단언하거나, `isSpanReverse` 우선으로 정렬할 것.
5. **static vs absolute**: 병진은 `absRect` 기준이므로 위치(position) 타입과 무관하게 동일하다. static 프레임의 `_snapCrossPageStaticPreview`(4733-4739)는 inline 스타일만 바꾸므로 엔진 `absRect`에 영향 없음.
6. **crossPageSpan 플래그 OFF**: 본 버그는 소스 면 형제 오버랩에서 발생하므로 플래그와 무관. `_applyCrossPageOverlays`는 플래그와 무관하게 호출되므로 수정은 플래그 OFF에서도 동작해야 한다 (회귀 확인 항목 §7).
7. **B면이 비어 있는 경우**: `childFrameEngines`/`foreignOverlays`가 모두 빈 배열 → 소비자 채널 = `[]` → `overlayElements` = `[]` → phantom 제거 (핵심 시나리오).

---

## 7. 검증 계획

`scripts/` 규약(AGENTS.md)에 따라 Node 엔진 검증 스크립트를 추가한다.

### 7.1 신규 스크립트: `scripts/verify-cross-page-drag-consumer.mjs`

**목적**: 크로스페이지 드래그 중 드래그 텍스트 프레임의 소비자 오버랩 문맥이 타깃 페이지로 재스코프되는지 단언.

**케이스**:
1. A(이미지 z 높음 + 텍스트 프레임) + B(빈 면). 텍스트 프레임을 B로 드래그 → 드래그 중 `overlayEngines`에 A 이미지가 **없음** (phantom 제거).
2. B에 이미지가 있는 경우 → 드래그 텍스트 프레임의 `overlayEngines`에 **B 이미지의 병진 뷰**가 포함됨 (대칭 회피).
3. `clearTransientConsumerOverlays()` 후 → 원래 A면 오버랩 복원.
4. 다중 선택 → 각 드래그 프레임 소비자 문맥에서 동반 드래그 프레임 제외.
5. 커밋(drop) 후 → reparent로 B면 트리 재구성, `overlayEngines`가 B면 실제 형제 기준으로 정합.

**검증 방식**: 기존 `verify-cross-page-overlap-node.mjs` 패턴을 따른다 — `DocumentEngine`/`PageEngine`/`FrameEngine`을 직접 조립하고, `setTransientConsumerOverlays`를 호출해 `findEngineById(...).data.overlayEngines`를 단언. DOM/브라우저 없이 순수 엔진 경로 검증.

### 7.2 회귀 검증 (변경 전 반드시 통과해야 할 기존 스크립트)

```bash
npx tsx scripts/verify-cross-page-overlap.mjs          # 오버랩 양방향 대칭/타이/foreign
npx tsx scripts/verify-cross-page-nested-overlap-node.mjs
npx tsx scripts/verify-transient-image-overlay.mjs     # 이미지 contour 임시 오버레이 병진
npx tsx scripts/verify-document-edit.mjs               # 문서 편집 (크로스페이지 move·reparent)
npx tsx scripts/verify-frame-visibility.mjs            # visible 게이트 (V-4)
npx tsx scripts/verify-rotation-edit-v2.mjs            # 회전 정합
```

`npx tsc --noEmit`(패키지 디렉터리)도 통과해야 한다.

---

## 8. 문서 갱신 요구사항

구현 완료 후 다음 문서를 갱신한다 (AGENTS.md "Required Documentation Loading" 규약):

1. `docs/ENGINE.md` §14 (걸침/크로스페이지): 소비자 오버랩 재스코프 계약 + `setTransientConsumerOverlays`/`clearTransientConsumerOverlays` API.
2. `docs/EDITING_LAYOUT.md` §13 (4경로 편집·프리뷰): 드래그 중 드래그 프레임 자신의 오버랩 재스코프 설명.
3. `docs/FRAME_HISTORY.md`: 결함 카드 추가 (B-44 계열 번호 부여, 원인·수정·검증 링크).

---

## 9. DO NOT (금지사항)

- **`filterOverlayCandidates`/`checkTextWrapMm`에 페이지 소속 게이트를 추가하지 말 것.** 옵션 1은 기각됨. 후보는 호출부에서 좌표계를 맞춰 전달하는 것이 원칙.
- **드래그 프레임의 엔진 `left`/`top`(커밋 기하)을 B면 좌표로 갱신하지 말 것.** 커밋 기하는 드롭(reparent) 전까지 stale로 유지하고, 시각 이동은 `transform`으로만 하는 기존 C-3 계약을 지킬 것.
- **`_transientOverlays`(B면 문단 ← 드래그 프레임) 채널을 소비자 채널과 혼용하지 말 것.** 두 방향은 별개 채널이다.
- **소비자 후보에 B면 `_transientOverlays`(드래그 프레임 자신들)를 포함하지 말 것.** 자기/동반 프레임은 `draggedIds`로 제외.
- **소비자 채널 설정 시 `document.layout()`을 호출하지 말 것.** 제스처 중 layout 0회(C-3) 계약 준수 — `_generation++` + `renderForDrag()`만으로 재계산/재렌더.
- **`_transientConsumerOverlays`를 `extractData`/직렬화에 유출하지 말 것.** 드래그 임시 상태이며 저장 데이터에 포함되지 않아야 한다(`_transientOverlays`와 동일한 파생 상태 계약).

---

## 10. 제한사항 / 오픈 이슈

- **드래그 중 B면 콘텐츠에 대한 시각적 회피의 정확도**: 드래그 텍스트 프레임의 텍스트 레이아웃은 물리 부모(A)의 클램프 `absRect`를 원점으로 하므로, B면 콘텐츠가 A 로컬로 병진되어도 "A.width + x" 위치에 놓여 드래그 프레임의 실제 시각 위치와는 오프셋이 있을 수 있다. 본 수정의 **주 목표는 phantom 제거**이며, B면 콘텐츠 미리보기 회피의 완전한 시각 정합은 별도 후속(드래그 프레임의 transient `absRect` 재앵커)으로 추적한다. 이는 드롭 커밋 후에는 reparent로 정상화되므로 사용자-가시 결함이 아니다.
