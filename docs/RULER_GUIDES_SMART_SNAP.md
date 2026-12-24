# 눈금자 · 사용자 가이드선 · 스마트 가이드 스펙

> **문서 성격:** `packages/layout-element`의 `PageGuide` 데이터 모델·정규화, 통합 절대 스냅 엔진(`snap-engine.ts` / `snap-context.ts`), 회전 프레임 정밀 리사이즈 스냅(`snapRotatedAbsoluteResize`), Shadow DOM SVG 오버레이, `EditManager` API, 그리고 호스트(`@publix/layout-editor`) 눈금자·가이드선 UI 계약의 **단일 진실 공급원(SSOT)** 스펙 문서다.
> *(구 설계·구현 계획서 `docs/RULER_GUIDES_SMART_SNAP_SPEC.md`는 구현·검증 완료 후 본 스펙으로 통합·제거됨 — 2026-11-26)*

---

## 목차

1. [핵심 설계 원칙 및 기존 계약](#1-핵심-설계-원칙-및-기존-계약)
2. [데이터 모델 및 직렬화 (`src/types/layout/`, `src/engine/`)](#2-데이터-모델-및-직렬화-srctypeslayout-srcengine)
3. [통합 스냅 엔진 및 스마트 가이드 (`src/edit/snap-engine.ts`, `src/edit/snap-context.ts`)](#3-통합-스냅-엔진-및-스마트-가이드-srceditsnap-enginets-srceditsnap-contextts)
4. [컨트롤러 연동 (`LayoutEditController` · `InsertController`)](#4-컨트롤러-연동-layouteditcontroller--insertcontroller)
5. [오버레이 렌더링 & Z-Index 규약 (`LayoutPageElement` · `defaults.ts`)](#5-오버레이-렌더링--z-index-규약-layoutpageelement--defaultsts)
6. [`EditManager` 공개 API 및 이벤트 계약 (`src/edit/edit-manager.ts`)](#6-editmanager-공개-api-및-이벤트-계약-srceditedit-managerts)
7. [호스트(`@publix/layout-editor`) 눈금자·가이드선 소비 계약](#7-호스트publixlayout-editor-눈금자가이드선-소비-계약)
8. [DO NOT 및 검증 스위트](#8-do-not-및-검증-스위트)

---

## 1. 핵심 설계 원칙 및 기존 계약

| 항목 | 계약 사항 |
| :--- | :--- |
| **적용 모드** | **절대(`absolute`) 모드 전용** (절대 그리기, 이동, 8방향 리사이즈). 정적(`static`) 모드의 단/라인 그리드 스냅(`_snapPreviewToGrid`, `snapMmToGrid`)은 변경하지 않는다. |
| **1:1 좌표 정합** | 고정 DPI(`96dpi`) 근사나 임의 px 오프셋을 금지한다. 눈금자 틱·가이드선·스마트 가이드 스냅은 실제 `LayoutPageElement.getBoundingClientRect()`, `ppm`, `previewScale`, 엔진 `mm` 좌표계와 1:1 일치한다. |
| **단일 소스 스냅** | 이동·8방향 리사이즈·절대 그리기·사용자 가이드선 드래그 스냅은 모두 [`src/edit/snap-engine.ts`](../src/edit/snap-engine.ts)와 [`src/edit/snap-context.ts`](../src/edit/snap-context.ts)를 공유한다. |
| **스냅 전역 토글** | `EditManager.snapEnabled`가 `false`이면 모든 스냅을 비활성화한다. `EditManager.smartGuidesEnabled`가 `false`이면(예: `NEWSPAPER_PROFILE`) 부모 `grid` 스냅만 남기고 `guide`/`sibling`/`page-center`/`margin-center` 및 오버레이를 억제한다. |
| **Byte-Identity (`omit-when-empty`)** | `guides`를 사용하지 않는 기존 CTS 문서는 `normalizeDocumentData()` 및 `PageEngine.extractData` 왕복 시 `guides` 키를 방출하지 않는다. |
| **인쇄 비출력** | `apps/pdf-gen` 및 `printPostData`는 `PageData.guides`를 소비하지 않으며, 브라우저 `@media print`에서도 `[data-user-guides]`, `[data-smart-guides]`를 `display: none !important`로 비출력한다. |

---

## 2. 데이터 모델 및 직렬화 (`src/types/layout/`, `src/engine/`)

### 2.1 `PageGuide` & `PageData.guides` ([`page.type.ts`](../src/types/layout/page.type.ts))

```ts
export type PageGuide = {
  /** 가이드선 고유 식별자 (편집·삭제·Undo 추적용) */
  id: string;
  /** 'x' = 세로 가이드선 (X 좌표 고정), 'y' = 가로 가이드선 (Y 좌표 고정) */
  axis: 'x' | 'y';
  /** 페이지 trim 좌상단 (0, 0) 기준 위치 (mm). 음수/초과값(도련·여백 영역) 허용 */
  offsetMm: number;
  /** 잠금 여부. true일 때만 방출 (omit-when-falsy) */
  locked?: boolean;
};
```

- `PageData.guides?: PageGuide[]`: 비어 있거나 미사용 시 생략(`omit-when-empty`).
- **좌표 원점**: 항상 페이지 trim 좌상단 `(0, 0)` 기준 `mm` 단위다. 페이지 `padding`이나 `bleed`를 가감하지 않으며, 도련 영역 위 가이드선은 음수 또는 `> width`/`height`가 될 수 있다.
- **소수점 정밀도**: `Math.round(offsetMm * 100) / 100` (0.01mm 단위)으로 정규화한다.

### 2.2 정규화 & 추출 ([`document.type.ts`](../src/types/layout/document.type.ts) · [`page-engine.ts`](../src/engine/page-engine.ts))

1. **`normalizePageGuides(raw: unknown): PageGuide[] | undefined`**:
   - 배열이 아니거나 유효 엔트리가 0개이면 `undefined`를 반환한다.
   - `axis === 'x' || axis === 'y'` 및 `Number.isFinite(offsetMm)`를 검증한다.
   - `id`가 비문자열/빈 문자열이거나 페이지 내 중복 `id`이면 결정적 유일 `id`(`guide-${index}-${axis}`)를 보정한다.
   - `locked === true`일 때만 `locked: true`를 포함한다(`false`/`undefined`이면 키 생략).
   - `normalizeDocumentData()`의 일반 페이지(`pages[]`)와 마스터 슬롯(`masters[].pages[]`) 모두 동일 헬퍼를 사용하며, 결과가 `undefined`이면 `delete page.guides`로 키를 제거한다.
2. **`PageEngine.extractData` & `set data`**:
   - `guides` 변경이 불필요한 `geomChanged`를 유발하지 않도록 유지한다.
   - `extractData`는 `guides && guides.length > 0`일 때만 `{ guides }`를 방출한다.

---

## 3. 통합 스냅 엔진 및 스마트 가이드 (`src/edit/snap-engine.ts`, `src/edit/snap-context.ts`)

### 3.1 후보 수집 (`collectAbsoluteSnapCandidates` · `collectContainerSnapCandidates`)

- **좌표계 브리지 (`snap-context.ts`)**:
  - `LayoutPageElement` 직계 자식이면 `parentOffsetInPage = { left: 0, top: 0, rotated: false }`.
  - `LayoutFrameElement` 내부 자식이면 `parentOffsetInPage = { left: (engine.absLeft ?? 0) + (paddingLeft ?? 0), top: (engine.absTop ?? 0) + (paddingTop ?? 0), rotated: !isTranslationOnly(engine.absTransform) }`.
  - 회전된 부모(`rotated: true`) 또는 테이블 셀(`LayoutTableCellElement`) 내부에서는 페이지 축 정렬 가이드선/페이지 중앙선 스냅을 제외한다.
- **후보 종류 및 동거리 tie-break 우선순위**:
  1. **사용자 가이드선 (`source: 'guide'`, `priority: 3` = `SNAP_PRIORITY_GUIDE`)**: `guidesVisible && smartGuidesEnabled`일 때 편입.
  2. **스마트 가이드 (`smartGuidesEnabled === true`일 때 편입, `priority: 2` = `SNAP_PRIORITY_SMART`)**:
     - **형제 프레임 (`sibling`)**: 동일 부모 아래 `visible !== false`인 모든 프레임(`static`·`absolute`·마스터 투영 프레임 포함). 드래그/리사이즈 중인 자기 자신·다중 선택 동반 멤버·lockup 멤버(`excludeIds`)는 제외한다. 회전 형제는 `engine.rotatedAabbOf()` AABB 3선(`min/center/max`)을 사용한다.
     - **페이지 중앙 (`page-center`)**: `(page.width / 2, page.height / 2)`.
     - **여백 박스 중앙 (`margin-center`)**: `(paddingLeft + editableWidth / 2, paddingTop + editableHeight / 2)` (페이지 중앙과 동일하면 중복 제거).
  3. **부모 그리드 (`source: 'grid'`, `priority: 1` = `SNAP_PRIORITY_GRID`)**: `parentModel.columnCoords`의 `x1`/`x2`, 라인 경계 및 `contentHeight` (`smartGuidesEnabled === false`일 때도 유지).
- **스냅 임계값**: `SNAP_THRESHOLD_PX = 10`, `EditManager.screenPxToMm(SNAP_THRESHOLD_PX)`로 현재 줌 배율 기준 `mm`로 환산한다.

### 3.2 스냅 연산 4종

1. **`snapAbsoluteMove(rectMm, candidates, thresholdMm, parentOffsetInPage)`**:
   - 대상 3선(`left/center/right`, `top/center/bottom`)을 후보와 비교해 크기는 유지한 채 `left`/`top`만 보정하고, 맞물린 모든 스마트/가이드 선분을 `activeGuides`로 반환한다(`SNAP_MATCH_EPSILON_MM = 1e-4`).
   - 회전 프레임(`rotation !== 0`) 이동 시 `rotatedAabbOf()` 기준 AABB로 스냅한 뒤 델타 `(snappedAabbLeft - aabbLeft, snappedAabbTop - aabbTop)`를 스켈레톤 `left`/`top`에 가산한다.
2. **`snapAbsoluteResize(handle, startRectMm, currentRectMm, candidates, thresholdMm, options)`**:
   - 비회전 8방향 핸들(`left/right/top/bottom/nw/ne/sw/se`)을 모두 지원한다.
   - 코너 핸들의 자유 비율은 X/Y 각각 독립 스냅하며, `aspectRatio > 0`(`Shift` 비율 유지)일 때는 X/Y 중 더 가까운 1개 축만 스냅하고 다른 축을 `aspectRatio`로 재산출한 뒤 클램핑한다.
   - `activeGuides`는 조작 중인 축/엣지에 실제로 맞물린 선분만 필터링한다.
3. **`snapRotatedAbsoluteResize(handle, rotationDeg, startRectMm, currentRectMm, candidates, thresholdMm, options)`**:
   - `anchorDelta` 고정점 불변식 $P(p) = Q_{\text{fix}} + R(\theta)(p - q_1)$ 을 이용해 회전 AABB 4변(`minX, maxX, minY, maxY`)의 정확한 선형 감도 $(\partial \text{edge}/\partial W, \partial \text{edge}/\partial H)$를 계산한다.
   - 감도 임계치 `MIN_ROTATED_SNAP_SENSITIVITY = 0.25` 미만인(거의 직교해 폭·높이가 과증폭되는) 엣지는 제외하고, 1축 핸들 · 코너 `Shift` 비례 유지 · 코너 자유 비율(2×2 연립 `|det| >= 0.05` = `MIN_ROTATED_SOLVE_DET` 또는 1축 최소 노름 투영)에 대해 스켈레톤 `(width, height)`와 앵커링된 `(left, top)`을 정확히 역산한다.
4. **`snapAbsoluteInsertStart` · `snapAbsoluteInsertDrag` · `snapPageGuideOffsetMm`**:
   - 절대 그리기 시작점/드래그 끝점 스냅 및 사용자 가이드선 드래그 스냅(`Shift` 누르면 `1mm` 정수 단위 반올림)을 동일 후보 파이프라인으로 처리한다.

---

## 4. 컨트롤러 연동 (`LayoutEditController` · `InsertController`)

- **다중 선택 / Lockup union 스냅 (`_computeMultiSelectUnionSnapDelta`)**: 동반 이동하는 `absolute` 멤버들의 union 바운딩 박스(회전 멤버는 `rotatedAabbOf()` 포함) 기준으로 스냅 델타 1회를 계산해 모든 멤버에 동일 델타를 적용하고, 전체 이동 멤버 ID를 `excludeIds`에 포함한다.
- **회전 리사이즈 (`_snapAbsoluteResizeForFrame` → `_finalizeAbsoluteResize`)**: `rotation !== 0`이면 `snapRotatedAbsoluteResize`를 호출해 정확한 스켈레톤 크기와 앵커 보정 위치를 산출한다.
- **절대 그리기 (`InsertController`)**: 프리뷰 좌표와 `mouseup` 커밋 좌표가 동일 `snapAbsoluteInsertStart`/`snapAbsoluteInsertDrag` 결과를 사용해 **프리뷰 ≡ 커밋**을 보장한다.
- **걸침 드래그 면 추적 (`dragPageSpanChange`)**: `LayoutEditController`와 `InsertController`가 드래그/리사이즈/그리기 중 관여 중인 페이지 ID 목록을 추적해 변경 시 `EditManager._dispatchDragPageSpanChange(pageIds)`를 발화하고, 종료/취소 시 `[]`로 복귀시킨다.

---

## 5. 오버레이 렌더링 & Z-Index 규약 (`LayoutPageElement` · `defaults.ts`)

- **Z-Index 상수 ([`defaults.ts`](../src/constants/defaults.ts))**:
  - `Z_INDEX_USER_GUIDE = 99986`
  - `Z_INDEX_SMART_GUIDE = 99987`
- **Shadow DOM SVG 레이어 ([`page.element.ts`](../src/components/layout/page.element.ts))**:
  - **사용자 가이드선 레이어 (`svg[data-user-guides]`)**: `pointer-events: none`, `overflow: visible`, `vector-effect: non-scaling-stroke`. `visibleGuide === true && guides.length > 0`이고 `smartGuidesEnabled !== false`일 때만 렌더링하며, `bleed` 영역까지 연장하고 `locked` / 강조(`setHighlightedGuideId`) 스타일을 구분한다.
  - **스마트 가이드 레이어 (`svg[data-smart-guides]`)**: `pointer-events: none`, `overflow: visible`, `vector-effect: non-scaling-stroke`. `setSmartGuides(guides)`로 즉시 갱신·제거하며 `page-center`/`margin-center`는 점선(`stroke-dasharray: 4 3`), `sibling`은 대상과 형제의 union 구간 선분 + 끝단 틱을 그린다.
  - **인쇄 비출력**: `_applyStyle()`의 `@media print` 규칙에 `[data-user-guides], [data-smart-guides]`를 포함해 브라우저 인쇄에서 완전히 숨긴다.

---

## 6. `EditManager` 공개 API 및 이벤트 계약 (`src/edit/edit-manager.ts`)

- **`smartGuidesEnabled: boolean` (getter/setter, 기본값 `true`)**: `false` 설정 시 진행 중 스마트 가이드를 즉시 비우고 사용자 가이드선/스마트 스냅 후보를 억제한다.
- **`updatePageGuides(pageId: string, guides: PageGuide[]): void`**: `normalizePageGuides`로 정규화한 뒤 대상 `LayoutPageElement`와 엔진 데이터를 단일 소스로 동기화하고 `pageGuidesChange` 이벤트를 발행한다(마스터 편집 투영 페이지 포함).
- **`clearSmartGuides(): void`**: 마운트된 모든 `LayoutPageElement.setSmartGuides([])`를 일괄 호출한다(`mouseup`, `ESC`, 모드 전환, `reset()` 시 호출).
- **확장 이벤트 (`EditManagerEventType`)**:
  - `'dragPageSpanChange'`: `{ pageIds: string[] }`
  - `'pageGuidesChange'`: `{ pageId: string; guides: PageGuide[] }`

---

## 7. 호스트(`@publix/layout-editor`) 눈금자·가이드선 소비 계약

1. **피처 게이팅 (`features.ts`)**: `rulersAndGuides?: boolean` (`NEWSPAPER_PROFILE: false`, `DTP_PROFILE: true`, `DEFAULT_FEATURES: true`). 비활성 시 눈금자 토글 버튼·`CanvasRuler`·가이드 오버레이를 조건부 렌더링으로 제외하고 `editManager.smartGuidesEnabled = false`를 동기화한다.
2. **툴바 & 단축키**: `EditorMetadata.showRulers` 및 좌측 툴바 `showRulers`("눈금자 표시") 토글 + `Ctrl/Cmd + Alt + R` 단축키를 지원한다. 사용자 가이드선 가시성은 기존 `showPlaceholderBorders`("안내선 표시") 토글과 연동한다.
3. **2×2 Grid & 좌표 투영 (`ruler-geometry.ts` · `canvas-ruler.tsx`)**:
   - 평상시 `effectiveActivePageId`, 걸침 드래그 중 `dragSpanPageIds` 전체를 표시한다.
   - `computeRulerSegments`는 `originPx = pageRect.left/top - rulerRect.left/top`, `pxPerMm = page.ppm * previewScale`로 1:1 투영하고, 수직 눈금자에서 동일 Y행 펼침면을 1개 세그먼트로 병합할 때도 `RulerSegment.guideEntries: ReadonlyArray<RulerGuideEntry>`로 마커별 출처 `pageId`를 보존한다.
   - `CanvasRuler`는 `window.devicePixelRatio` 스케일링과 `selectRulerStepMm(pxPerMm)` 적응형 눈금을 사용한다. 색상은 그리는 시점에 테마 토큰(`--background`/`--popover`/`--input`/`--muted-foreground`/`--foreground`/`--primary`)의 계산값을 읽으며, 가이드 마커만 고정색이다.
4. **가이드선 2중 조작 & 오버레이 (`use-guide-interaction.ts` · `guide-overlays.tsx`)**:
   - **경로 A**: 상단/좌측 눈금자 바에서 드래그 생성 및 마커(`±5px`) 직접 드래그·우클릭(병합 세그먼트에서도 `guideEntries`의 소속 `pageId` 타깃팅).
   - **경로 B**: 캔버스 빈 영역(프레임·핸들·스레드 포트 위 제외)에서 `±4px` 직접 호버·드래그·우클릭(`mousedown` 차단으로 마퀴 선택 충돌 방지).
   - **오버레이 Z-Index (`RULES.md#ui`)**: `GuideDragPreviewOverlay`와 `GuideContextMenuPopover`는 반드시 `z-100000` 이상을 사용해 리사이즈 핸들(`Z_INDEX_RESIZE_HANDLE = 99999`) 위에 렌더링한다.
5. **프레임 시작·끝점 표시 (`ruler-frame-extents.ts` · `use-ruler-frame-extents.ts`)**: X·Y 눈금자에 대상 프레임의 시작·끝선(`--primary`, 2px)과 그 사이 구간 띠(alpha 0.25)를 그린다.
   - **대상 (`resolveRulerExtentTargets`)**: 모드는 `EditManager` 상태로 판정한다.
     - `textEditMode`: 포커스된 텍스트 프레임(각주 편집 중에는 `noteEditSession.hostFrame`)의 컨테이너 프레임만. 텍스트/표 스레드에 속하면 `resolveThreadConnectorChain`으로 체인 전체를 표시한다. 포커스가 없으면 표시하지 않는다.
     - `imageEditMode`: `focusedImage`의 컨테이너 프레임만.
     - 그 외(선택·레이아웃 편집·삽입): `selectedLayouts` 전체. 스레드로 확장하지 않는다.
   - **좌표 (`computeRulerFrameExtents`)**: 요소의 `getBoundingClientRect()`를 눈금자 로컬 px로 투영한다. 회전 프레임은 화면 AABB의 양 끝을 쓴다. 숨김 프레임(크기 0)과 트랙 밖 구간은 제외하고 같은 구간은 합친다. 마운트되지 않은(parked) 면의 프레임은 DOM이 없어 표시되지 않는다.
   - **프레임 기준 눈금 (`computeRulerExtentRegions`)**: 프레임 구간 안에서는 면 좌표 대신 프레임 시작점을 `0mm`로 하는 눈금·숫자를 그리고, 구간 밖은 면 좌표를 유지한다. 구간이 겹치면 더 나중에 시작한 프레임의 좌표를 쓰고, 그 프레임이 끝나면 바깥 프레임의 좌표로 돌아간다. 가이드선 마커는 프레임 눈금 위에 그리며, 가이드선 위치·조작은 계속 면 좌표 기준이다.
   - **갱신 (`useRulerFrameExtents`)**: 선택·포커스·모드·기하 이벤트(`layoutPreview` 포함), 스크롤, 크기 변경, `previewScale`·문서 데이터 변경을 rAF당 1회로 합쳐 재계산한다.

---

## 8. DO NOT 및 검증 스위트

### DO NOT
- **DON'T** `static` 모드 스냅(`snapMmToGrid`)에 스마트 가이드나 사용자 가이드를 섞지 말 것.
- **DON'T** `PageData.guides`가 비어 있을 때 `{ guides: [] }` 키를 직렬화에 남기지 말 것(`omit-when-empty` 위반).
- **DON'T** `[data-user-guides]` / `[data-smart-guides]` SVG 레이어에 `pointer-events: auto`를 주지 말 것(프레임 핸들·클릭 차단).
- **DON'T** 눈금자/가이드 오버레이에 `z-50` 이하 z-index를 사용하지 말 것(`z-100000` 필수).
- **DON'T** 회전 리사이즈 스냅에서 AABB 델타를 스켈레톤 크기에 1:1 직가산하거나 `anchorDelta`를 우회하지 말 것.

### 검증 스위트
- **단위 테스트 (`packages/layout-element`)**: [`src/edit/snap-engine.test.ts`](../src/edit/snap-engine.test.ts) — `PageGuide` 정규화/`omit-when-empty`/byte-identity, 후보 수집·tie-break, `snapAbsoluteMove`(회전 포함), `snapAbsoluteResize`(8방향 + `Shift`), `snapRotatedAbsoluteResize`(1축/자유 코너/`Shift`/근직교 가드 + AABB·고정 코너 불변), `snapAbsoluteInsert*`, `static` 회귀.
- **DOM·컨트롤러 통합 테스트 (`packages/layout-element`)**: [`src/edit/guides-integration.test.ts`](../src/edit/guides-integration.test.ts) — `[data-user-guides]`/`visibleGuide`/`smartGuidesEnabled`/`@media print`, `EditManager.updatePageGuides`, `InsertController` 프리뷰≡커밋, `dragPageSpanChange`, `LayoutEditController` 다중선택 union·회전 리사이즈 스냅 정합·실제 마우스 드래그.
- **눈금자·UI 테스트 (`packages/layout-editor`)**: [`ruler-geometry.test.ts`](../../layout-editor/src/components/ruler/ruler-geometry.test.ts), [`ruler-integration.test.tsx`](../../layout-editor/src/components/ruler/ruler-integration.test.tsx) — `computeRulerSegments`(걸침·병합 `guideEntries`·`previewScale`·bleed), `NEWSPAPER_PROFILE` 게이팅, 눈금자/경로 B 생성·이동·잠금·삭제·Undo/Redo, 병합 수직 눈금자 타깃 `pageId` 격리, `z-100000`, `CanvasRuler` DPR 드로잉·테마 토큰 색상. [`ruler-frame-extents.test.tsx`](../../layout-editor/src/components/ruler/ruler-frame-extents.test.tsx) — 모드별 대상 해석, 좌표 투영, 겹침 구간 분할, 이벤트 갱신, 시작·끝선·프레임 기준 눈금 드로잉.
