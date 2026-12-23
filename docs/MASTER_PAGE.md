# 마스터 페이지(Parent Page) · 동적 변수 · 스프레드 대칭 여백/도련 스펙

> **문서 성격:** `packages/layout-element`의 마스터 페이지(Parent Page), 동적 텍스트 변수 토큰, 마스터 프레임 3단계 생명주기(Projected → Overridden → Detached), Place Gun 자동 Override / Primary Flow, 그리고 Adobe InDesign 표준 `안쪽/바깥쪽` 여백·도련 및 스프레드 대칭 동기화의 **단일 진실 공급원(SSOT)** 스펙 문서다.
> *(구 설계 문서 `docs/DTP_MASTER_PAGE_DESIGN.md` 및 `docs/DTP_INDESIGN_MARGIN_BLEED_DESIGN.md`는 구현 완료 후 본 스펙으로 통합·제거됨 — 2026-11-26)*

---

## 목차

1. [개요 및 핵심 아키텍처 불변식](#1-개요-및-핵심-아키텍처-불변식)
2. [데이터 모델 및 정규화 (`src/types/layout/`)](#2-데이터-모델-및-정규화-srctypeslayout)
3. [순수 엔진: 마스터 투영 · 동적 변수 조판 (`src/engine/`)](#3-순수-엔진-마스터-투영--동적-변수-조판-srcengine)
4. [순수 엔진: 마스터 편집 연산 (`src/engine/master-ops.ts`)](#4-순수-엔진-마스터-편집-연산-srcenginemaster-opsts)
5. [순수 엔진: 인디자인 표준 `안쪽/바깥쪽` 여백·도련 및 스프레드 대칭 동기화 (`src/engine/spread-facing.ts`)](#5-순수-엔진-인디자인-표준-안쪽바깥쪽-여백도련-및-스프레드-대칭-동기화-srcenginespread-facingts)
6. [웹 컴포넌트 DOM · 편집 컨트롤러 계약 (`src/components/`, `src/edit/`)](#6-웹-컴포넌트-dom--편집-컨트롤러-계약-srccomponents-srcedit)
7. [호스트(`@publix/layout-editor`) 및 `apps/pdf-gen` 소비 계약](#7-호스트publixlayout-editor-및-appspdf-gen-소비-계약)
8. [DO NOT 및 검증 스위트](#8-do-not-및-검증-스위트)

---

## 1. 개요 및 핵심 아키텍처 불변식

### 1.1 런타임 투영 프레임(`_masterProjected`) 아키텍처

마스터 프레임을 위해 별도의 렌더러·인쇄기·오버랩 엔진을 중복 구현하지 않는다. `DocumentEngine._resolveMasterPages()`가 매 레이아웃 패스마다 각 페이지의 슬롯(`slotPos`)에 맞는 마스터 프레임을 `_masterProjected: true` 플래그와 함께 페이지 엔진 트리에 **런타임 투영**한다:

1. **코드 중복 0줄**: 텍스트·이미지(`contour` 알파 회피 포함)·표·중첩 프레임·회전 프레임이 기존 `FrameEngine`/`LayoutFrameElement`/`printPostData`를 그대로 공유한다.
2. **자동 편집 잠금**: 투영된 프레임은 항상 `lock: true`로 생성되어 일반 선택·드래그·리사이즈·텍스트 포커스가 자동 차단된다.
3. **저장 JSON 격리**: `PageEngine.extractData`, `LayoutPageElement._collectChildrenData()`, `normalizeDocumentData()`에서 `_masterProjected === true`(또는 DOM `data-master-projected`) 프레임을 필터링하므로 저장 데이터에 절대 잔류하지 않는다.

### 1.2 마스터 프레임 3단계 생명주기

```mermaid
stateDiagram-v2
  [*] --> Projected: 마스터 적용 (applyMasterToPages)

  state "1. Projected (런타임 투영 상태)" as Projected
  state "2. Overridden (잠금 해제 · 마스터 연결 유지)" as Overridden
  state "3. Detached (마스터 완전 분리 · 독립 프레임)" as Detached

  Projected --> Overridden: Override (Ctrl+Shift+Click / 우클릭 / Override All / Place Gun / Primary 클릭)\n[조건: allowMasterOverride !== false]
  Projected --> Detached: 즉시 분리 (우클릭 Detach)\n[조건: allowMasterOverride !== false]

  Overridden --> Overridden: 내용 유지한 채 마스터 레이아웃 재적용 (reapplyMasterPreservingContent)
  Overridden --> Projected: 마스터 로컬 수정 초기화 (removeMasterLocalOverrides)
  Overridden --> Detached: 마스터에서 분리 (detachMasterFrameOnPage)

  Detached --> Detached: 로컬 수정 초기화 / 레이아웃 재적용 무관 (독립 보존, 재투영 억제 유지)
```

### 1.3 직렬화 Byte-Identity (`omit-when-*`) & Z-Index 불변식

- 마스터 페이지·섹션·동적 변수·로컬 여백 오버라이드를 사용하지 않은 기존 문서는 `normalizeDocumentData(doc)` 및 `extractData` 통과 시 **신규 키가 단 하나도 방출되지 않는다**:
  - `DocumentData.masters`: `[]` → 생략 (`undefined`)
  - `DocumentData.defaultMasterId`: 유효하지 않거나 미지정 → 생략
  - `PageData.masterId`, `sectionName`: 미지정/공백 → 생략
  - `PageData.overriddenMasterFrameIds`, `detachedMasterFrameIds`: `[]` → 생략
  - `PageData.marginOverridden`: `false`·`undefined`·`masterId` 부재 시 생략 (`omit-when-falsy`)
  - `FrameData.masterLayer`: `'underlay'`(기본값) → 생략 (`'overlay'`일 때만 방출)
  - `FrameData.allowMasterOverride`: `true`(기본값) → 생략 (`false`일 때만 방출)
  - `FrameData.primaryFlow`: 미지정 → 생략 (`'text'` | `'image'`일 때만 방출)
  - `FrameData._masterProjected`: **절대 직렬화 금지** (추출·정규화 시 제거)
- **Z-Index 규약**: 저장 `FrameData.zIndex`는 항상 `0` ~ `90000`(`Z_INDEX_MAX_LAYOUT`) 범위만 허용한다. 마스터 전/후면 레이어 구분은 `FrameData.masterLayer: 'underlay' | 'overlay'`로 저장하고, 런타임 `FrameEngine.renderZIndex`에서 `'overlay'` 투영 프레임에 `Z_INDEX_MASTER_OVERLAY_BASE`~`Z_INDEX_MASTER_OVERLAY_MAX`(`90500`~`90999`)를 매핑한다.

### 1.4 물리 저장 하위 호환 + 순수 대칭 해석 레이어

- `PageData`의 `paddingTop/Right/Bottom/Left` 및 `bleedTop/Right/Bottom/Left`는 기존처럼 **물리적 mm 좌표**를 저장한다. `GridCalculatorEngine`, `PageEngine`, `cross-page-geometry.ts`, `apps/pdf-gen`은 물리 필드만 읽으므로 렌더/인쇄 경로 변경 없이 100% 패리티를 유지한다.
- 대칭 여백·도련 변환(`좌/우` ↔ `안쪽/바깥쪽`)은 순수 엔진 모듈 [`src/engine/spread-facing.ts`](../src/engine/spread-facing.ts)가 담당한다.

---

## 2. 데이터 모델 및 정규화 (`src/types/layout/`)

### 2.1 `master-page.type.ts`

- **`TextVariableKind`**: `'pageNumber' | 'pageCount' | 'sectionName' | 'dataField'`
- **`PrimaryFlowKind`**: `'text' | 'image'`
- **`PageVariableContext`**: `{ pageNumber: string; pageCount: string; sectionName: string; dataRecord?: DataRecord }` — `dataRecord`는 데이터 병합(Data Merge) 활성 레코드(런타임 전용, `omit-when-undefined`, 직렬화 금지)
- **`MasterPageData`**:
  - `id: string`, `prefix: string`, `name: string`
  - `basedOnMasterId?: string` (다단계 마스터 상속 체인, `omit-when-undefined`)
  - `pages: PageData[]` (최소 1개. 단면 `1`, 양면 `2`, 3면·4면 이상 임의 양의 정수 슬롯 지원)
  - `lockups?: LockupData[]` (`omit-when-empty`)

### 2.2 `text/text-inline.type.ts`

- `TextInlineData.variable?: TextVariableKind` — 지정 시 엔진이 `PageVariableContext` 값으로 치환하여 조판한다 (`omit-when-undefined`).
- `TextInlineData.dataFieldName?: string` — `variable === 'dataField'`일 때의 필드명(열 이름). `extractData`가 `content`를 캐노니컬라이즈로 덮어써도 필드 정체성을 보존한다 (`omit-when-undefined`).

### 2.3 `frame.type.ts`

- `masterLayer?: 'underlay' | 'overlay'` (`omit-when-underlay`)
- `masterOriginId?: string` — Override 실체화 프레임 또는 투영 프레임이 참조하는 원본 마스터 프레임 ID (`omit-when-undefined`)
- `_masterProjected?: boolean` — 런타임 투영 전용 플래그 (직렬화 금지)
- `allowMasterOverride?: boolean` — `false`면 모든 경로(수동/일괄/Detach/Place Gun/에이전트)에서 잠금 해제 차단 (`omit-when-true`)
- `primaryFlow?: PrimaryFlowKind` — 슬롯당 종류(`'text'`/`'image'`)별 최대 1개. 지정된 프레임은 `allowMasterOverride`가 항상 허용으로 강제됨 (`omit-when-undefined`)

### 2.4 `page.type.ts`

- `masterId?: string` — 적용된 마스터 ID (`omit-when-undefined`)
- `overriddenMasterFrameIds?: string[]` — Override 또는 로컬 삭제로 투영에서 제외할 마스터 프레임 ID (`omit-when-empty`)
- `detachedMasterFrameIds?: string[]` — Detach로 마스터와 연결이 영구 분리되어 `removeMasterLocalOverrides` 시에도 재투영되지 않는 마스터 프레임 ID (`omit-when-empty`, `applyMasterToPages(..., { clearOverrides !== false })` 시에만 초기화)
- `sectionName?: string` — 해당 페이지에서 시작하는 섹션 이름(후속 페이지에 전방 상속, `omit-when-empty`)
- `marginOverridden?: boolean` — 마스터 연결 페이지에서 사용자가 개별 규격을 수정했음을 표시 (`omit-when-falsy`)

### 2.5 `document.type.ts` & `normalizeDocumentData` 규칙

- `DocumentData.masters?: MasterPageData[]` (`omit-when-empty`)
- `DocumentData.defaultMasterId?: string` (`omit-when-undefined`)
- `normalizeDocumentData` 정규화 불변식:
  1. `_masterProjected === true` 프레임 제거.
  2. `FrameData.allowMasterOverride !== false` 삭제; `primaryFlow` 유효성 검사(`'text' | 'image'` 외 삭제) 및 **`primaryFlow`와 `allowMasterOverride: false` 상충 시 `allowMasterOverride` 소거**.
  3. 마스터 슬롯 내 프레임 트리를 깊이 우선 순회하며 동일 `primaryFlow` 종류가 중복 등장하면 후속 프레임에서 소거하고 `console.warn`.
  4. `MasterPageData.basedOnMasterId`가 미존재/자기 자신/사이클을 형성하면 `delete` + `console.warn`.
  5. `PageData.masterId`가 유효하지 않으면 `masterId`, `overriddenMasterFrameIds`, `detachedMasterFrameIds`, `marginOverridden` 일괄 제거.
  6. `PageData.marginOverridden !== true`이면 키 삭제; `sectionName.trim().length === 0`이면 키 삭제.

---

## 3. 순수 엔진: 마스터 투영 · 동적 변수 조판 (`src/engine/`)

### 3.1 유효 섹션 해석 (`src/engine/page-order.ts`)

- `resolvePageEffectiveSections(pages)`: 문서 배열 순서대로 순회하며 비어 있지 않은 `sectionName`을 만나면 갱신하고, 미지정 후속 페이지는 직전 섹션명을 전방 상속한다(미지정 구간은 `''`).

### 3.2 마스터 체인 & 투영 (`src/engine/master-resolver.ts`)

- `resolveMasterChain(masters, masterId)`: 사이클 방어(`visited`) 후 `[루트 조상, ..., 자기 자신]` 순서 반환.
- `pickMasterSlotPage(master, slotPos)`: `pages.length === 1`이면 `pages[0]`, `>= 2`이면 `pages[clamp(slotPos, 0, pages.length - 1)]` 반환.
- `collectEffectiveMasterFramesForSlot(masters, masterId, slotPos)`: 상속 체인을 따라 내려오며 각 단계 마스터 슬롯의 `overriddenMasterFrameIds`로 부모 프레임을 제외한 최종 원본 프레임 목록 산출(투영·Override·Reapply의 단일 소스).
- `projectMasterFramesForPage({ pageId, masterId, overriddenMasterFrameIds, detachedMasterFrameIds, slotPos, masters })`:
  - 페이지의 `overriddenMasterFrameIds`와 `detachedMasterFrameIds`를 모두 제외한 뒤, 결정론적 ID(`masterproj:${pageId}:${originId}`)와 `lock: true`, `_masterProjected: true`, `masterOriginId`를 부여해 깊은 복제한다.
  - 조상이 `allowMasterOverride === false`이면 자식 프레임에도 전파한다.
- `resolveContentVariables(content, ctx)` / `canonicalizeVariablePlaceholder(kind, fieldName?)`:
  - `variable` 런이 하나도 없으면 **원본 배열 참조를 그대로 반환**(`WeakMap` 캐시 100% 보존).
  - 저장/추출 시에는 `'pageNumber' → '#'`, `'pageCount' → '##'`, `'sectionName' → '§'`, `'dataField' → '«필드명»'` 플레이스홀더로 정규화한다.
  - `variable === 'dataField'` 런은 `ctx.dataRecord[dataFieldName]`으로 치환한다. 활성 레코드가 없으면(`ctx.dataRecord === undefined`) 자리표시자를 유지하고, 레코드에 필드가 없으면 빈 문자열로 치환한다.
- `collectDescendantMasterIds(masters, rootMasterId)` / `resolvePageSlotPosMap(doc)` / `resolvePageSlotPos(doc, pageId)`:
  - `buildRowTable` 기반으로 각 일반 페이지의 스프레드 슬롯 인덱스(`pos`)를 계산한다.

### 3.3 엔진 통합 (`frame-engine.ts`, `overlay-filter.ts`, `text-frame-engine.ts`, `page-engine.ts`, `document-engine.ts`)

1. **`FrameEngine`**:
   - 게터: `isMasterProjected`, `masterLayer`, `allowMasterOverride`, `primaryFlow`.
   - `renderZIndex`: 투영된 `'overlay'` 프레임은 `min(90999, 90500 + max(0, zIndex ?? 0))`; `'underlay'`는 `0`.
   - `extractData`: `_masterProjected` 무조건 제거, `masterLayer === 'overlay'`만 방출, `!isMasterProjected`일 때만 `masterOriginId`/`allowMasterOverride: false`/`primaryFlow` 방출.
2. **`overlay-filter.ts` (`isOverlayAbove`)**:
   - **단방향 회피 규칙**: 투영 마스터 프레임(`consumer.isMasterProjected === true`)은 일반 페이지 프레임을 회피하지 않으며, 일반 페이지 프레임은 투영 마스터 프레임(underlay/overlay 무관)을 항상 회피한다.
3. **`TextFrameEngine`**:
   - `updateVariableContext(ctx)`: 문맥 값이 변경되었고 `_rawTextContent`에 실제 `variable` 런이 존재할 때만 `_textContent` 갱신 및 캐시 무효화(`variable` 미사용 문단은 캐시 무효화 0회).

### 3.4 데이터 병합 엔진 (`src/engine/data-merge.ts`, `src/engine/overset-report.ts`)

- **타입 (`src/types/layout/data-merge.type.ts`)**: `DataRecord = Record<string, string>`, `DataMergeOptions` (`recordsPerPage?: 'single' | number`, `tileColumns?`, `tileSpacing?`, `removeBlankLines?`).
- **라이브 미리보기 (`DocumentEngine.dataRecordContext`)**: `_resolveMasterPages()`가 마스터 편집 뷰(`_masterVariableContext` 설정)가 아닐 때 `varCtx.dataRecord`를 주입하여 `resolveContentVariables`로 치환한다.
- **빈 값 · 원본 정규화**: 치환 결과가 빈 문자열인 변수 토큰(빈 데이터 필드, 빈 섹션명)은 0폭 센티넬(`INLINE_MARKER_SENTINEL`)로 방출된다 — 화면·PDF에는 아무것도 그리지 않으면서 편집 파이프라인(`run-map`)에서 일반 원자 토큰처럼 보존된다(빈 문자열 런은 다음 입력·삭제·정규화에서 소실된다). `TextFrameEngine`은 `textContent` setter와 `data` setter에서 변수 토큰의 원본 `content`를 `canonicalizeVariableRuns`로 정규 플레이스홀더(`#`·`##`·`§`·`«필드명»`)로 정규화한다. 편집 레이어가 미리보기 값이 섞인 콘텐츠를 기록해도 원본은 항상 복원 가능하며, 미리보기 해제 시 자리표시자로 표시된다.
- **일괄 병합 (`mergeDocumentData(template, records, options)`)**:
  - `recordsPerPage: 'single'`(기본): 레코드당 템플릿 전체 페이지를 복제하고 `cloneFrameDataWithNewIds(frame, remap)`으로 모든 ID를 재발급·리매핑한다.
  - `recordsPerPage: number`: 단일 페이지 템플릿을 `tileColumns × tileRows` 그리드 래퍼 프레임으로 배치한 타일 페이지를 생성한다.
  - **마스터 베이킹**: `collectEffectiveMasterFramesForSlot` + `resolvePageSlotPosMap`으로 유효 마스터 프레임을 산출(`overriddenMasterFrameIds`/`detachedMasterFrameIds` 억제)하여 `dataField` 구체화·마스터 마커 재귀 제거 후 페이지 `children`(`underlay` → `own` → `overlay`)에 베이킹하고 `masterId`/오버라이드/디태치/페이지번호/가이드/스토리 메타를 정리(`stripPageMergeMeta`)한다.
  - **빈 줄 제거 · 문단 스타일 정합**: `removeBlankLines`는 원본에서 `dataField`를 포함했으나 치환 후 비어 있는 블록만 제거하며(원래 빈 줄·다중 줄 필드 값 보존), `remapParagraphBlocks`가 `TextFrameData.paragraphs`·`StoryData.paragraphs` 인덱스를 재정렬한다.
  - **스레드 병합 (`cloneStoriesForRecord`)**: 레코드별 `StoryData.id` 재발급, `textFrameIds` 리매핑, `story.content` 구체화를 수행한다.
- **오버셋 리포트 (`detectOversetText(doc, fontLoader, colorRegistry, ppm?)`)**: 실제 조판 후 `TextFrameEngine.overflow > 0`인 가시 프레임을 집계해 `{ total, frames }`를 반환한다(`visible === false` 프레임 제외).
4. **`PageEngine`**:
   - `setMasterContext(projectedFrames, variableContext)`: 투영 데이터 및 변수 문맥을 갱신하고 `_buildTree([..._masterProjectedData, ...childrenData])`로 단일 트리를 구성한다.
   - `extractData`: `!e.isMasterProjected`인 프레임만 방출.
   - `printPostData`: `underlay` 마스터 → 일반 프레임 → `overlay` 마스터 순서로 정렬 방출하여 인쇄 레이어 패리티 보장.
5. **`DocumentEngine.layout()`**:
   - `_ensureAutoThreads()` 직전에 `_resolveMasterPages()`를 실행해 각 페이지에 `slotPos` 기반 투영 프레임과 `{ pageNumber, pageCount, sectionName }` 변수 문맥을 주입한다.

---

## 4. 순수 엔진: 마스터 편집 연산 (`src/engine/master-ops.ts`)

모든 함수는 DOM 비의존 순수 데이터 변환 함수이며 `layout-element` 및 `layout-element/react`에서 재수출된다.

| 함수 | 핵심 동작 및 불변식 |
| --- | --- |
| `suggestNextMasterPrefix(masters)` | `'A'`~`'Z'`, 초과 시 `'A1'`, `'A2'`... 순으로 미사용 접두사 제안. |
| `createMasterPage(doc, spec)` | 임의의 양의 정수 `pageCount` 슬롯 생성. **`pageCount >= 2`일 때 `spec`을 인디자인 논리 `(Inside/Outside)` 기준으로 해석해 각 슬롯의 `resolveFacingSide(count, idx)`에 맞게 좌/우 여백·도련 자동 미러링** (`slot 0` 왼면: `L=outside, R=inside`). |
| `updateMasterPage(doc, masterId, patch)` | 메타·슬롯 기하·스타일 갱신, `basedOnMasterId` 순환 참조 방지, `pageCount` 증감(2↔3면 이상 포함), `syncConnectedPages !== false` 시 하위 상속 마스터를 포함해 연결 페이지 기하 일괄 동기화. |
| `duplicateMasterPage` / `deleteMasterPage` | 슬롯/프레임/lockup ID 전부 재발급 복제; 삭제 시 자식 마스터 `basedOnMasterId` 승격/해제 및 일반 페이지 fallback 정리. |
| `applyMasterToPages(doc, pageIds, masterId, opts)` | 마스터 적용/해제(`null`). `clearOverrides !== false`면 `overriddenMasterFrameIds`, `detachedMasterFrameIds`, `marginOverridden`, `masterOriginId` 로컬 프레임 정리. `syncGeometry !== false`면 `resolveMasterSlotMarginsForTarget`으로 1면 마스터의 양면 미러링까지 포함해 기하 동기화. |
| `overrideMasterFrameOnPage` / `overrideAllMasterFramesOnPage` | `allowMasterOverride === false` 차단. 중첩 자식 프레임까지 `masterOriginId` 보존(`originToCreatedIdMap` 반환). `overrideAll`은 허용된 항목만 일괄 실체화. |
| `detachMasterFrameOnPage` / `detachAllMasterFramesOnPage` | `allowMasterOverride === false` 차단. 투영 상태면 Override 후 즉시 `masterOriginId`/`primaryFlow`를 재귀 소거하고 `detachedMasterFrameIds`에 등록. |
| `reapplyMasterPreservingContent(doc, pageIds, opts)` | 로컬 텍스트·이미지(비어 있지 않은 `url`)·표·스레드(`StoryData.textFrameIds`용 `textFrame.id`)·`contentUid`·`groupMember`를 **100% 보존**하고 마스터 기하·스타일만 병합(`mergeFrameLayoutFromMaster`). 중첩 그룹 자식 1:1 매칭 지원. `syncPageGeometry !== false` 시 **`marginOverridden`을 소거**하고 마스터 슬롯 기하 재동기화. |
| `setMasterFramePrimaryFlow` / `connectPrimaryTextFlow` | 슬롯 내 `'text'`/`'image'` Primary 단일성 강제 + `allowMasterOverride: false` 해제; 연속 페이지 Primary Text Frame 자동 Override 후 단일 `StoryData` 연결(옵션으로 자동 페이지 증설). |
| `removeMasterLocalOverrides` / `setPageSectionName` | `removeMasterLocalOverrides`는 `overriddenMasterFrameIds`와 `masterOriginId` 프레임만 제거(`detachedMasterFrameIds` 및 독립 프레임 보존). |
| `buildMasterEditViewData` / `mergeMasterCanvasData` | 마스터 편집 캔버스 투영 뷰 조립(**문서의 `pageStart`와 무관하게 항상 `pageStart: 'left'`, `spreadPages: max(1, master.pages.length)`, `outputMode` 유지**) 및 편집 결과 역병합(원본 `pages`/`lockups` 보존). |

---

## 5. 순수 엔진: 인디자인 표준 `안쪽/바깥쪽` 여백·도련 및 스프레드 대칭 동기화 (`src/engine/spread-facing.ts`)

### 5.1 인디자인 표준 정합 규칙

1. **선택적 전환 (`spreadPages` 기준)**:
   - `spreadPages === 1` (단면): `EdgeMode = 'physical'` (`좌측 / 우측` 여백 및 도련)
   - `spreadPages >= 2` (양면 이상): `EdgeMode = 'facing'` (`안쪽(Inside) / 바깥쪽(Outside)` 여백 및 도련)
   - 펼침 전환 시 값은 **무손실 1:1 매핑**: `좌측 ↔ 안쪽`, `우측 ↔ 바깥쪽` (1면이 오른면 기준인 인디자인 `MarginPreference`와 동일).
2. **제본선(Spine) 기준 면 방향 판정 (`resolveFacingSide`)**:
   - `spread <= 1` → `'single'`
   - `spread === 2` → `slotPos === 0 ? 'left' : 'right'`
   - `spread >= 3` → `slotPos < Math.floor(spread / 2) ? 'left' : 'right'` (예: 3면 → `0` 왼면, `1·2` 오른면; 4면 → `0·1` 왼면, `2·3` 오른면). 중간 면이라도 양쪽 모두 `안쪽`을 갖지 않으며, 특수 접지는 해당 면/슬롯만 개별 오버라이드한다.
3. **물리 좌/우 매핑 진리표**:
   - `'single'` / `'right'`(오른면): `paddingLeft = 안쪽/좌측`, `paddingRight = 바깥쪽/우측` (도련 동일)
   - `'left'`(왼면): `paddingLeft = 바깥쪽`, `paddingRight = 안쪽` (도련 동일)

### 5.2 주요 API (`src/engine/spread-facing.ts`)

| 심볼 | 역할 |
| --- | --- |
| `resolveEdgeMode(spreadPages)` | `'physical'` vs `'facing'` 판정 |
| `resolveFacingSide(spreadPages, slotPos)` | `'single' \| 'left' \| 'right'` 판정 |
| `toLogicalMarginsAndBleed` / `toPhysicalMarginsAndBleed` / `resolveDefaultSlotMargins` | 물리 여백·도련(`padding*`, `bleed*`) ↔ 논리(`insideOrLeft`, `outsideOrRight`) 변환 |
| `mirrorGeometryForFacingSide` / `applyFacingSideConversion` | `left ↔ right/single` 전환 시 좌/우 여백·도련(`omit-when-zero` 유지) 대칭 스왑 |
| `resolveMasterSlotMarginsForTarget(master, targetSlotPos, targetSpreadPages)` | 다면 마스터→단면 문서 적용 시 `single` 정규화, **1면 마스터→양면 문서 적용 시 대상 면 방향에 맞춰 자동 미러링** |
| `resolveInsertedPageSlotPos({ pages, spreadPages, activePageId, requestedPageNumber, position })` | 새 페이지 삽입 시 착지할 예상 `effectivePageNumber`, `slotPos`, `facingSide` 계산 (`PageAddDialog` 슬롯 매칭용). `position`(`'after-active' \| 'before-active' \| 'start' \| 'end'`, 기본 `'after-active'`)은 auto 삽입의 착지 인덱스를 결정하며 explicit(`requestedPageNumber`) 지정 시 무시된다. 앵커 폴백: `after-active` → 끝, `before-active` → 처음(앵커 null·무효 시) |
| `syncDocumentSpreadMargins(prevDoc, nextDoc, options?)` | 페이지 삽입·삭제·재정렬·면번호 변경 및 문서 `spreadPages`/`pageStart` 전환 후 모든 페이지 여백·도련 자동 동기화:<br>• `masterId` 있고 `marginOverridden !== true`: 슬롯 위치/방향/문서 설정 변동 시 새 슬롯의 마스터 기하(`resolveMasterSlotMarginsForTarget`) 상속<br>• `marginOverridden === true` 또는 `masterId` 없음: `prevSide !== nextSide`이면 자신의 `(안쪽, 바깥쪽)` 대칭 스왑 |
| `applyPageSpecToPages` / `applyPageSpecToMaster` | 다중 페이지 및 마스터 슬롯(`applyToAll` 포함) 규격 적용 시 각 면의 `facingSide`에 맞춰 대칭 기록 (`applyPageSpecToPages`는 마스터 연결 페이지에 `marginOverridden: true` 부여, `applyPageSpecToMaster`는 하위 마스터 포함 미오버라이드 페이지 연쇄 동기화) |
| `resolvePageSpecTargetContext` / `resolveMasterSpecTargetContext` | 규격 다이얼로그 열기용 `edgeMode`, `previewFacingSide`, 논리 변환된 `initialGeometry` 산출 |

---

## 6. 웹 컴포넌트 DOM · 편집 컨트롤러 계약 (`src/components/`, `src/edit/`)

### 6.1 DOM 엘리먼트 (`frame.element.ts`, `page.element.ts`, `document.element.ts`)

1. **`LayoutFrameElement`**:
   - 속성/접근자: `masterLayer`, `allowMasterOverride`, `primaryFlow` (`FramePropertyName` 이벤트 포함).
   - DOM 어트리뷰트:
     - `data-master-projected="true"`, `data-master-origin-id="..."` (가이드 ON 시 `1px dashed #6366f1` 점선 외곽선).
     - `data-master-allow-override="false"` (`_masterProjected && _allowMasterOverride === false`).
     - `data-master-primary="text" | "image"` (가이드 ON 시 좌상단 `P·T` / `P·I` 인디고·시안 배지).
   - `_buildEngineFrameData` / `_syncEngineFrameData` / `_rawData`: `_masterProjected`일 때는 `allowMasterOverride`/`primaryFlow`를 저장 데이터로 역류시키지 않으며, 마스터/로컬 프레임에서는 `omit-when-*` 규칙으로 직렬화한다.
2. **`LayoutPageElement`**:
   - `_masterId`, `_overriddenMasterFrameIds`, `_detachedMasterFrameIds`, `_sectionName`, `_marginOverridden` 필드를 `set data`, `_layoutStructure()`, `_rawData()`에서 모두 보존(`omit-when-*`).
   - `_collectChildrenData()`: `data-master-projected` 속성이 있는 DOM 자식은 **무조건 스킵**.
   - `_syncMasterProjectedDom()`: `PageEngine.masterProjectedEngines`와 DOM `x-layout-frame[data-master-projected="true"]`를 ID 기준으로 reconcile.
    - **여백 점선 가이드(`_renderMarginGuide`)**: `paddingTop/Right/Bottom/Left` 안쪽 경계에 `[data-margin-guide]`(`MARGIN_GUIDE_BORDER = '1px dashed #d946ef'`)를 렌더링하고 `visibleGuide === false` 또는 4면 여백 0이면 제거한다. Shadow DOM `@media print`에서 `[data-margin-guide]`, `[data-bleed-trim]`, `[data-bleed-box]`를 모두 `display: none !important` 처리한다.
3. **`LayoutDocumentElement`**:
    - 접근자 `dataRecordContext: DataRecord | undefined`: 데이터 병합 미리보기용 활성 레코드(트랜지언트 — 문서 데이터에 저장되지 않는다). 설정 시 `DocumentEngine.dataRecordContext`에 전달하고 재조판·재렌더하며, `undefined`면 자리표시자로 복원한다. 이전 값과 같으면(`dataRecordsEqual`) 재조판하지 않는다.

### 6.2 텍스트 변수 토큰 원자 편집 (`run-map.ts`, `text-edit-controller.ts`, `text-navigation.ts`)

- `RunEntry.variable?: TextVariableKind`를 보존한다.
- **`mergeAdjacentSameStyle` / `normalizeRunMap` 불변식**: `variable !== undefined`인 런은 인접 런과 스타일이 같아도 **절대 병합하지 않으며**, `plainToInline`에서 단순 문자열로 강등하지 않고 반드시 `{ content, variable, ... }` 객체로 방출한다.
- **원자 커서/편집 동작**:
  - `ArrowLeft`/`ArrowRight` 이동 및 클릭 시 변수 토큰 내부 오프셋은 경계로 스냅(`snapVariableOffset`).
  - `Backspace`/`Delete`가 변수 토큰 경계에 닿으면 토큰 전체(`[entry.start, entry.end]`)를 원자 삭제한다.
  - 변수 토큰 경계에서 일반 텍스트 입력 시 새 문자는 `variable: undefined` 일반 런으로 삽입된다(토큰 오염 방지).
- `EditManager.insertTextVariable(kind: TextVariableKind): boolean` — 현재 포커스된 `TextEditController`에 변수 토큰을 삽입한다.
- `EditManager.insertDataField(fieldName: string): boolean` — 데이터 병합 필드 토큰(`variable: 'dataField'` + `dataFieldName`)을 삽입한다. 표시 문자열은 `resolveVariableTokenDisplay`(엔진 `master-resolver.ts` — 화면 치환과 동일 규칙: 레코드 값 / 빈 값 → 0폭 센티넬 / 레코드 없음 → `«필드명»`)의 단일 소스를 따르므로 삽입 직후 커서 오프셋이 화면 텍스트와 일치한다. 각주 편집 중이거나 포커스된 본문이 없으면 `false`.

### 6.3 잠금 해제 · Place Gun 자동 Override · Primary Flow (`edit-manager.ts`, `layout-selection-controller.ts`, `place-gun-controller.ts`)

1. **`EditManager` API 및 이벤트**:
    - `insertTextVariable(kind)`
    - `setDataRecordContext(record: DataRecord | undefined)`: 문서 호스트의 `dataRecordContext`에 미리보기 레코드를 주입(`undefined`면 해제)한다. 독립 페이지 구성(문서 호스트 없음)에서는 아무 작업도 하지 않는다.
   - `setMasterAutoOverrideHandler(handler | null)`: 호스트가 동기적으로 `overrideMasterFrameOnPage` + `element.data` 갱신을 수행해 실체화된 `LayoutFrameElement`를 반환하는 콜백(미등록 시 내부 `DocumentHost` 폴백 지원).
   - 이벤트 `masterOverrideRequest`: `masterOverrideDetail: { pageId, masterOriginId }` (`Ctrl/Cmd + Shift + Click` 시 발화, `allowMasterOverride === false` 경로면 차단).
   - 이벤트 `masterPrimaryActivateRequest`: `masterPrimaryActivateDetail: { pageId, rootMasterOriginId, targetMasterOriginId, kind: 'text' | 'image', clientX, clientY }` (텍스트 모드 클릭 또는 선택 모드 더블클릭 시 발화).
   - `contextmenu`: 투영 프레임 우클릭 시 `ContextMenuEventDetail`에 `masterOriginId`, `rootMasterOriginId`, `allowMasterOverride`, `pageId`를 실어 보낸다.
2. **`PlaceGunController`**:
   - **투영 프레임 직접 배치**: `frame.lock === true`여도 `_isProjectedOverrideAllowed(frame)`(자신과 조상 투영 경로 모두 `data-master-allow-override !== 'false'`)이고 `planItem(frame, item, { ignoreProjectedLock: true }).ok`가 참일 때만 `manager._requestMasterAutoOverride`를 호출해 최상위 마스터 프레임을 실체화한 뒤 콘텐츠를 주입한다(비호환 아이템 클릭 시 불필요한 잠금 해제 방지).
   - **빈 페이지 영역 클릭 시 Primary 수용**: `handleDocumentMouseDown`에서 `text`/`image` Place Gun이 장전된 상태로 빈 여백을 클릭하면 ① 이미 Override된 빈 `[data-master-primary]` 프레임 → ② 허용된 투영 `[data-master-primary]` 프레임 순서로 탐색해 자동 Override + 주입을 수행한다.

---

## 7. 호스트(`@publix/layout-editor`) 및 `apps/pdf-gen` 소비 계약

1. **호스트 에디터(`@publix/layout-editor`)**:
   - 피처 플래그: `LayoutEditorFeatures.masterPages` (`DTP_PROFILE`/`DEFAULT_FEATURES` `true`, `NEWSPAPER_PROFILE` `false`).
   - 다이얼로그:
     - `PageSpecForm`: `edgeMode` prop에 따라 `'좌측/우측 여백·도련'` ↔ `'안쪽/바깥쪽 여백·도련'` 라벨 전환(입력 키는 canonical 유지로 1:1 무손실 매핑).
     - `DocumentSpecDialog`: `spreadPages >= 2`일 때 `시작 면`(`pageStart: 'right' | 'left'`) 노출, 확정 시 `syncDocumentSpreadMargins(current, nextDoc, { syncDocumentToggleToPages: true })` 실행.
     - `PageSpecDialog`: `resolvePageSpecTargetContext`/`resolveMasterSpecTargetContext`로 제본선 미리보기(`previewFacingSide`)와 다중 페이지/마스터 일괄 대칭 적용(`applyPageSpecToPages`/`applyPageSpecToMaster`) 수행.
     - `PageAddDialog`: `resolveInsertedPageSlotPos`로 착지 슬롯을 계산해 해당 슬롯의 마스터 여백·도련·스타일 승계.
   - 구조 연산 & 에이전트: `commitPages` 및 `applyLayoutOps`(`editor-commands.ts`)의 페이지 추가·삭제·재정렬·번호·`spreadPages`/`pageStart` 변경 후 `syncDocumentSpreadMargins`를 실행해 대칭 정합 유지.
2. **`apps/pdf-gen`**:
   - `extract-post-data.ts`: `DocumentEngine.layout()` 이후 `releaseImagePixels()` 호출 전 마스터 투영 프레임이 `underlay → normal → overlay` 순으로 `printPostData`에 포함된다.
   - `inline-images.ts`: 마스터 슬롯 내 프레임 이미지도 `DocumentData.masters[].pages[].children` 순회로 로컬 파일/URI 인라인화 대상에 포함한다.

---

## 8. DO NOT 및 검증 스위트

### DO NOT

1. `_masterProjected` 프레임을 `PageEngine.extractData`, `LayoutPageElement._rawData()`, 저장 JSON에 포함 금지.
2. `FrameData.zIndex`에 `90001` 이상(`90500`~`90999` 등) 저장 금지 (`masterLayer: 'overlay'`만 저장하고 런타임 `renderZIndex`에서 해석).
3. `variable` 런을 인접 일반 텍스트 런과 병합하거나 `plainToInline`에서 단순 문자열로 강등 금지.
4. `allowMasterOverride === false`인 프레임(또는 그 조상이 `false`인 하위 프레임)에 대해 Override/Detach/Place Gun 자동 해제를 허용 금지.
5. `marginOverridden !== true` 또는 `masterId` 부재 페이지에 `marginOverridden` 키 방출 금지 (Byte-Identity 위반).
6. 인쇄/렌더 계층(`GridCalculatorEngine`, `PageEngine`, `pdf-gen`)에 논리 `inside/outside` 분기 추가 금지 (물리 `paddingLeft/Right`, `bleedLeft/Right` 단일 소비 계약 유지).

### 검증 스위트

- `packages/layout-element`:
  - `src/engine/__tests__/master-page.test.ts` — 다단계 상속, `resolvePageEffectiveSections`, 동적 변수 조판, `WeakMap` 캐시 무변경, `printPostData` 3그룹 정렬, Wave 2 `allowMasterOverride`/`primaryFlow`/`detachedMasterFrameIds` 정규화, 마스터 편집 뷰(`pageStart: 'left'`)
  - `src/engine/__tests__/spread-facing.test.ts` — `resolveFacingSide`(단면/2면/3면/4면), 1↔2+ 무손실 왕복, `syncDocumentSpreadMargins`(삽입/삭제/재정렬/면번호/1면 마스터/로컬 `marginOverridden`), `applyPageSpecToPages`/`applyPageSpecToMaster`, `resolveInsertedPageSlotPos`, Byte-Identity
  - `src/edit/master-edit.test.ts` — 변수 토큰 원자 삭제/커서 스냅, `PlaceGunController` 자동 Override & Primary 빈 영역 배치, `allowMasterOverride: false` 거부
  - `src/types/layout/data-merge.type.test.ts` · `src/engine/master-resolver.test.ts` · `src/engine/document-engine.test.ts` · `src/engine/data-merge.test.ts` — 데이터 병합 토큰·라이브 미리보기·빈 줄 제거·`paragraphs` 재정렬·다중 페이지/타일링/마스터 베이킹/스레드 리매핑·오버셋 리포트·Byte-Identity
- `packages/layout-editor`:
  - `src/components/page/master-edit-ops.test.ts`, `place-gun-master.test.ts`, `src/components/dialog/page-add-dialog.test.tsx`, `master-page-dialog.test.tsx`, `src/lib/editor-commands.test.ts`
- `apps/pdf-gen`:
  - `src/document-pdf/extract-post-data.master.test.ts`
