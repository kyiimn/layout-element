# 자동 목차(TOC — Table of Contents) 스펙

> **작성일:** 2026-12-16 (Asia/Seoul)
> **문서 성격:** 자동 목차 기능의 **단일 소스 스펙**.
> **대상 패키지:** `packages/layout-element`(엔진·타입·편집 명령), `packages/layout-editor`(UI·프리플라이트), `packages/dto`(에이전트 op), `apps/pdf-gen`(PDF 북마크/하이퍼링크)
> **최우선 원칙:** 모든 동작·옵션·예외·경계 사례는 **Adobe InDesign 표준**을 최우선 기준으로 따른다.
> **관련 문서:** `ENGINE.md` § 29.x · `API.md` "Long Document API" · `EDITING_PLACE_GUN.md`

---

## 목차

1. [개요](#1-개요)
2. [InDesign 기준 동작](#2-indesign-기준-동작)
3. [데이터 모델](#3-데이터-모델)
4. [엔진 API](#4-엔진-api)
5. [구분자 특수문자](#5-구분자-특수문자)
6. [편집 명령(EditManager)](#6-편집-명령editmanager)
7. [Place Gun 배치](#7-place-gun-배치)
8. [PDF 통합](#8-pdf-통합)
9. [편집기 UI](#9-편집기-ui)
10. [프리플라이트](#10-프리플라이트)
11. [에이전트 op(DTO)](#11-에이전트-opdto)
12. [검증 전략](#12-검증-전략)
13. [후속(범위 밖) 및 제약](#13-후속범위-밖-및-제약)

---

## 1. 개요

자동 목차는 문서의 **문단 스타일 매핑**을 정의하고(`TocStyleDefinition`), 그 스타일을 사용하는
본문 제목 문단을 읽기 순서로 수집해 **파생 스토리(`StoryData.role: "toc"`)** 로 만든다. 생성된
목차 스토리는 일반 텍스트 스토리와 동일하게 조판·스레딩·오버랩 회피 규칙을 따르며, PDF 내보내기
시 북마크(`/Outlines`)와 하이퍼링크(`/Link /GoTo`)의 단일 소스가 된다.

**핵심 설계 원칙:**

1. **파생 표면(Derived Surface)**: 목차 스토리는 각주/미주 번호·상호참조 대상에서 제외된다
   (`buildStoryByFrameId(doc, ["toc", "index", "endnote"])`). 목차가 만든 텍스트 앵커만 상호참조의
   목적지로 흐른다.
2. **스냅샷 단일 소스**: 생성·갱신 시점의 `TocInstanceData.generatedEntries`가 "항목 텍스트·레벨·
   대상 페이지·텍스트 구간"을 소유하고, PDF 북마크·하이퍼링크·갱신 판정이 이 스냅샷을 읽는다.
3. **엔진-우선 & DOM-free**: 목차 수집·조립·링크 rect는 전부 `src/engine/`(DOM-free)에서 계산한다.
   `verify-engine-node.mjs`·`verify-engine-dom-free.mjs`를 통과해야 한다.
4. **1 커밋 = 1 Undo**: 복합 작업(스타일 저장+생성, 갱신, 배치)은 `EditManager._commitDocumentMutation`
   한 번으로 원자 실행된다.
5. **Byte-Identity**: 신규 필드는 `omit-when-default`/`omit-when-empty`로 직렬화해 목차 미사용
   문서의 JSON·렌더·PDF 출력이 1바이트도 변하지 않는다.

**파일 인벤토리:**

| 계층 | 파일 | 역할 |
|---|---|---|
| 타입 | `src/types/layout/toc.type.ts` | `TocEntryMapping`·`TocStyleDefinition`·`TocInstanceData`·해석 함수 |
| 상수 | `src/constants/defaults.ts` | `TOC_SEPARATOR_PRESETS`·공백 상수·`NORMAL_TAB_CHAR` |
| 엔진 | `src/engine/toc-engine.ts` | 수집·조립·생성·갱신·링크 rect·배치 헬퍼 |
| 엔진 | `src/engine/cross-ref-engine.ts` | 공용 `collectRangeHits`·`collectHitRectGroups` |
| 편집 | `src/edit/edit-manager.ts` | `generateToc`·`saveTocStyleAndGenerateToc`·`updateToc` 등 |
| 편집 | `src/edit/place-gun-controller.ts` | `story` 항목 plan/place |
| 편집 | `src/types/edit/place-gun.type.ts` | `StoryPlaceContent`·Place Gun story 타입 |
| UI | `packages/layout-editor/.../dialog/toc-style-form.tsx` | 공용 폼 |
| UI | `packages/layout-editor/.../dialog/toc-dialog.tsx` | 생성 대화상자 |
| UI | `packages/layout-editor/.../dialog/toc-style-manager-dialog.tsx` | 스타일 관리 |
| PDF | `apps/pdf-gen/.../extract-post-data.ts` | 아웃라인·링크 어노테이션 추출 |

---

## 2. InDesign 기준 동작

출처: Adobe Help(2024/2026)·Adobe Community(ACP/Expert)·CreativePro·CS3 Bible에서 교차 확인.

### 2.1 Layout > Table of Contents… 대화상자

| 컨트롤 | 의미 | 우리 구현 |
|---|---|---|
| TOC Style | 저장된 설정 세트 | `TocStyleDefinition` 레지스트리 |
| Title + Style | 제목 텍스트 + 문단 스타일 | `title` + `titleStyleName` |
| Include ↔ Other Styles | 이중 목록 | `TocStyleForm` 이중 목록 |
| Entry Style | `[Same Style]` 포함 | `TocEntryStyle`(`sameAsSource`/`named`) |
| Level | 1..9. 기본 = 직전 항목 + 1 | `level`(1..9) |
| Page Number | After/Before/No + 문자 스타일 | `pageNumberPosition` + `pageNumberStyleName` |
| Between Entry And Number | `^t`/`^y`/`^m`/`^n`/`^s` 등 | `betweenEntryAndNumber` + `TOC_SEPARATOR_PRESETS` |
| Sort Alphabetical | 포함 스타일 단위 | `sortAlphabetically` |
| Create PDF Bookmarks | 기본 켜짐 | `createPdfBookmarks`(기본 true) |
| Run-in | 한 문단 이어쓰기, `; ` 구분 | `runIn` |
| Replace Existing | 기존 목차 교체 | `replaceExisting`(기본 true) |
| Include Text On Hidden Layers | 숨긴 프레임 포함 | `includeHidden` |
| Include Book Documents | 북 문서(미개방 시 비활성) | `includeBookDocuments` |
| Numbered Paragraphs | 전체/번호만/제외 3분기 | `numberedParagraphs` |
| Make text anchor | 원본 문단 앵커(`_idTOCAnchor-n`) | `createTextAnchors`(`ta-toc-*`) |
| OK | loaded text cursor(Place Gun) | Place Gun `story` 배치 |

### 2.2 하이퍼링크·북마크

- `Create PDF Bookmarks`가 켜져 있으면 **항목 하이퍼링크가 자동 생성**된다(대상 = 원본 문단 페이지).
  `makeAnchor`는 명명 텍스트 목적지(`_idTOCAnchor-n`, EPUB용)를 추가한다. TOC가 만든 하이퍼링크는 `visible: false`.
- **북마크 계층은 TOC Level로 중첩**된다.
- 갱신하면 TOC가 만든 북마크가 재정렬된다(우리 제품은 수동 북마크 레지스트리가 없어 해당 없음).

### 2.3 TOC Styles 관리 (Layout > Table of Contents Styles…)

- 버튼: **New / Edit / Delete / Load**(다른 문서에서 불러오기). Duplicate·Options·패널·drag-to-apply는 없다.
- Load는 후속(호스트 문서 선택 API 필요).

### 2.4 갱신 (Layout > Update Table of Contents)

- **목차 텍스트 프레임을 선택(커서 배치)한 상태**에서 실행. 여러 목차면 각각 선택해 갱신.
- **저장된 TOC 스타일의 현재 설정**을 사용. 수동 편집은 덮어쓴다.
- 전용 "out-of-date" 지시자는 Adobe Help에 없다. 우리 제품은 `toc-out-of-date` 프리플라이트로 갱신 필요를 감지한다.

---

## 3. 데이터 모델

파일: `src/types/layout/toc.type.ts`. 전체 타입은 `@/types`(→ `layout-element/react`)로 재수출된다.

### 3.1 기본 타입

```ts
export type TocPageNumberPosition = "after" | "before" | "none";

/** 생성 목차 항목의 문단 스타일 참조 (InDesign Entry Style). 생략 = 미지정(프레임 기본). */
export type TocEntryStyle =
  | { type: "sameAsSource" }
  | { type: "named"; styleName: string };

/** 번호 문단 처리 3분기. 생략 = "includeFullParagraph". */
export type TocNumberedParagraphs =
  | "includeFullParagraph"
  | "includeNumbersOnly"
  | "excludeNumbers";
```

### 3.2 `TocEntryMapping`

```ts
export type TocEntryMapping = {
  sourceStyleName: string;          // 수집 대상 문단 스타일 이름
  level: number;                    // 1..9
  entryStyle?: TocEntryStyle;       // omit-when-undefined
  pageNumberPosition?: TocPageNumberPosition; // 기본 "after"
  pageNumberStyleName?: string;
  betweenEntryAndNumber?: string;   // 기본 NORMAL_TAB_CHAR
  betweenStyleName?: string;
  sortAlphabetically?: boolean;
  /** @deprecated 레거시. 쓰기 금지 — 읽기는 resolveTocEntryStyle만. */
  entryStyleName?: string;
};
```

### 3.3 `TocStyleDefinition`

```ts
export type TocStyleDefinition = {
  id: string;
  name: string;
  title: string;
  titleStyleName?: string;
  entries: TocEntryMapping[];
  replaceExisting?: boolean;        // 기본 true (omit-when-default)
  includeHidden?: boolean;          // 기본 false (omit-when-default)
  numberedParagraphs?: TocNumberedParagraphs; // 기본 "includeFullParagraph"
  /** @deprecated 레거시 boolean. 쓰기 금지 — 읽기는 resolveTocNumberedParagraphs만. */
  includeListNumbering?: boolean;
  createTextAnchors?: boolean;       // 기본 false (omit-when-default)
  createPdfBookmarks?: boolean;      // 기본 true (omit-when-default; false만 기록)
  runIn?: boolean;                   // 기본 false (omit-when-default)
  includeBookDocuments?: boolean;    // omit-when-false
};
```

### 3.4 스냅샷·인스턴스

```ts
/** 생성 시점 항목 스냅샷 — PDF 북마크·하이퍼링크·갱신 판정의 단일 소스. */
export type TocGeneratedEntry = {
  text: string;
  level: number;
  pageIndex: number;                // 원본 문단 배치 페이지(0-based)
  textRange: { start: number; end: number }; // 목차 스토리 content 평문 기준
};

export type TocInstanceData = {
  id: string;
  tocStyleId: string;
  storyId: string;
  sourceHash: string;
  generatedEntries?: TocGeneratedEntry[]; // omit-when-empty
  bookmarks?: boolean;                    // omit-when-default(true); false만 기록
};

export type TocGenerateOptions = { placement?: "auto" | "place-gun" };
```

### 3.5 해석 함수 (단일 소스 — 레거시 필드 읽기는 여기만)

```ts
export const resolveTocEntryStyle = (
  entry: Pick<TocEntryMapping, "entryStyle" | "entryStyleName">,
): TocEntryStyle | undefined =>
  entry.entryStyle ??
  (entry.entryStyleName !== undefined
    ? { type: "named", styleName: entry.entryStyleName }
    : undefined);

export const resolveTocNumberedParagraphs = (
  style: Pick<TocStyleDefinition, "numberedParagraphs" | "includeListNumbering">,
): TocNumberedParagraphs => {
  if (style.numberedParagraphs !== undefined) return style.numberedParagraphs;
  return style.includeListNumbering === false ? "excludeNumbers" : "includeFullParagraph";
};

export const isTocPdfInteractive = (
  doc: Pick<DocumentData, "tocStyles">,
  instance: Pick<TocInstanceData, "tocStyleId" | "generatedEntries" | "bookmarks">,
): boolean => {
  if ((instance.generatedEntries?.length ?? 0) > 0) return instance.bookmarks !== false;
  return doc.tocStyles?.find((s) => s.id === instance.tocStyleId)?.createPdfBookmarks === true;
};
```

`isTocPdfInteractive`의 규칙:
- 스냅샷(`generatedEntries`)이 있으면 `bookmarks`(기본 true)를 따른다 — 스타일 삭제 후에도 생성 의도가 유지된다.
- 레거시(스냅샷 없음)는 스타일의 `createPdfBookmarks === true`에만 의존한다(기존 동작 보존).

---

## 4. 엔진 API

파일: `src/engine/toc-engine.ts`(DOM-free).

### 4.1 소스 범위(scope)

```ts
export type TocSourceDocument = { doc: DocumentData; documentEngine?: DocumentEngine };
export type TocSourceScope = readonly TocSourceDocument[];
export const toTocSourceScope = (doc, documentEngine?): TocSourceScope => [...];
```

단일 문서 목차는 배열 1건을 담는다. `documentIndex`(배열 순번)는 북 확장에서 문서 식별에 사용된다.

### 4.2 수집 `collectTocEntries(scope, tocStyle)`

```
- 빈 scope/entries → []
- 스타일 이름 → TocEntryMapping 맵 구축
- scope 문서별(documentIndex) 순회:
  - 유효 페이지 번호(resolvePageEffectiveNumbers)
  - buildStoryByFrameId(doc, ["toc", "index", "endnote"]) — 미주 스토리 제외
  - 페이지 → 프레임 읽기 순서(collectTextFramesInReadingOrder, includeHidden, includeTables)
  - 스토리: head 방문 시 1회 순회. 문단 실제 배치 페이지는 resolveParagraphLocationInDocument
  - 독립 프레임: 페이지 인덱스 직접
  - 문단 유효 styleName = paragraphs[i].styleName ?? frame.styleName ?? page.styleName ?? doc.styleName
  - 텍스트 = resolveTocEntryText(plain, listMarker, numberedParagraphs)
- sortTocEntriesHierarchically(레벨 트리 + 같은 레벨 sortAlphabetically 연속 블록 정렬)
```

`resolveTocEntryText`(내부):
```ts
includeNumbersOnly → 번호 있으면 번호만, 없으면 전체 텍스트
excludeNumbers     → 전체 텍스트(번호 제외)
그 외             → 번호 있으면 `${paraNum} ${plain}`, 없으면 plain
```

정렬 로캘은 `DEFAULT_TOC_SORT_LANGUAGE = "ko-KR"` 단일 소스(문서 언어 속성 도입 시 이 상수 소비 지점만 변경).

### 4.3 조립 `buildTocStoryPayload(scope, tocStyle)`

```ts
export type CollectedTocEntry = {
  text; pageNumber; pageIndex; documentIndex; level; mapping;
  frameId?; storyId?; paragraphIndex; targetAnchorId?;
};

export type BuiltTocPayload = {
  entries: CollectedTocEntry[];
  content: (string | TextInlineData)[];
  paragraphs: ParagraphBlockStyle[];
  entryTextRanges: ReadonlyArray<{ start; end }>; // entries[i]와 1:1 (목차 content 평문 기준)
  sourceHash: string;
};
```

- 제목 문단(`title` + `titleStyleName`)을 먼저 push.
- 항목 조립(`emitEntry`): `pageNumberPosition`에 따라
  - `after`: 항목 텍스트 → 구분자 → 번호
  - `before`: 번호 → 구분자 → 항목 텍스트
  - `none`: 항목 텍스트만
  - 구분자·번호는 `betweenStyleName`/`pageNumberStyleName` 지정 시 `TextInlineData`(characterStyleName)로.
- `entryTextRanges[i]`는 항목 텍스트만 가리킨다(번호·구분자 제외) — 하이퍼링크 rect 단일 소스.
- `runIn === true`: 제목 뒤 `\n` 1개 + 모든 항목을 `; ` 구분자로 한 문단에. 문단 스타일은 첫 항목의 Entry Style,
  페이지 번호 표기는 각 항목의 `pageNumberPosition` 설정을 그대로 따른다.
- 항목 문단 스타일: `resolveTocEntryStyle` → `named`는 styleName, `sameAsSource`는 sourceStyleName, `undefined`는 미지정.
- `sourceHash`: 결정론적 시드(`fnv1aHex`) — **레거시 키·값을 유지**하고 비기본값 신규 필드만 추가 키로 기록
  (`includeNumbersOnly`/`runIn`/`sameStyle`). 업그레이드 후에도 기존 인스턴스 해시가 변하지 않는다.

### 4.4 생성·갱신

```ts
export const generateOrUpdateToc = (doc, tocStyleId, targetStoryOrFrameId?, documentEngine?)
  : { doc; tocInstance; createdStory? } | null;

export const refreshTocInstances = (doc, instanceIds, documentEngine?)
  : { doc; refreshedCount } | null;
```

- `generateOrUpdateToc`: 스타일 없음 → null. `replaceExisting !== false`이고 동일 `tocStyleId` 인스턴스가
  있으면 `regenerateTocInstance`로 **제자리 갱신**. 없으면 새 `role: "toc"` 스토리 생성
  (`textFrameIds: [targetStoryOrFrameId?]`), `story-toc-*`/`toc-*` id 결정.
- `regenerateTocInstance`(내부): 스타일 없음 → null(갱신 불가). 현재 문서 상태로 payload 재조립 후
  인스턴스 스냅샷 재기록. 스토리 소실 시 같은 `storyId`로 재생성(`createdStory`).
- `refreshTocInstances`: 인스턴스 목록을 `regenerateTocInstance`로 순차 재생성(스타일 `replaceExisting`과 무관).
- `createTocInstance`(내부): `payload.entries` + `entryTextRanges`로 `generatedEntries` 1:1 생성,
  `createPdfBookmarks !== false` → `bookmarks` 미기록(true), false → `bookmarks: false` 기록.

### 4.5 갱신 판정 `isTocOutOfDate(doc, tocInstance, documentEngine?)`

스타일 없음 → `false`(영원히 최신 취급 방지 차원 — 스타일 삭제는 `toc-style-missing` 프리플라이트가 담당).
현재 `buildTocStoryPayload(...).sourceHash`와 `tocInstance.sourceHash`가 다르면 `true`.

### 4.6 텍스트 앵커 `attachTextAnchorsForToc(doc, entries, documentIndex = 0)`

- `createTextAnchors`일 때 원본 문단에 `ta-toc-{fnv1aHex(storyId|frameId:paragraphIndex:text)}` 앵커를 삽입.
- 앵커는 `doc.textAnchors`에 등록하고 원본 스토리/프레임 content 문단 앞에 `\uFFFC`+`textAnchorId`를 prepend.
- 결정론적 id라 중복 push만 방지하며 **제거하지 않는다**(InDesign `makeAnchor` 목적지 미제거 패리티 —
  상호참조가 같은 레지스트리를 읽으므로 무단 제거 금지).
- `documentIndex`가 일치하는 항목만 처리 — 단일 문서는 항상 0(북 확장 심).

### 4.7 PDF 노드·링크 rect

```ts
export const resolveTocOutlineNodes = (doc, instance, documentEngine?)
  : { title; level; pageIndex }[];

export type TocEntryLinkRect = {
  sourcePageIndex: number;
  rects: CrossRefLinkRect["rects"];
  targetPageIndex: number;
};

export const collectTocEntryLinkRects = (doc, documentEngine): TocEntryLinkRect[];
```

- `resolveTocOutlineNodes`: `isTocPdfInteractive` 게이트 → 스냅샷 `generatedEntries` 우선, 레거시는 재수집 폴백.
- `collectTocEntryLinkRects`: 스냅샷 `textRange` → `collectRangeHits` → `collectHitRectGroups`(cross-ref-engine
  공용)로 항목 rect 산출. **드리프트 가드**: `textRange`가 현재 목차 스토리 content 평문과 불일치하면
  (갱신 없이 수동 편집) 잘못된 위치 링크 대신 해당 항목을 내보내지 않는다.

### 4.8 배치·조회·정규화 헬퍼

```ts
export const needsTocPlacement = (doc, tocStyleId): boolean;
// 스타일 없음 → false; replaceExisting === false → true; 인스턴스 없음 → true; 있음 → false

export const findTocInstanceForFrame = (doc, textFrameId): TocInstanceData | undefined;
// 목차 스토리의 textFrameIds에 속한 프레임이면 해당 인스턴스 반환

export const upsertTocStylePure = (existing, style): TocStyleDefinition[];

export const canonicalizeTocStyle = (style): TocStyleDefinition;
// 레거시 필드(entryStyleName·includeListNumbering) 제거 + 기본값 omit(byte-identity)
```

`canonicalizeTocStyle`의 omit 규칙:
- `replaceExisting`(true 생략), `includeHidden`(false 생략), `numberedParagraphs`(`"includeFullParagraph"` 생략),
  `createTextAnchors`(false 생략), `createPdfBookmarks`(true 생략 — false만 기록), `runIn`(false 생략),
  `includeBookDocuments`(false 생략), `sortAlphabetically`(false 생략), `entryStyle`(undefined 생략).

---

## 5. 구분자 특수문자

파일: `src/constants/defaults.ts`.

```ts
export const EM_SPACE_CHAR = "\u2003";
export const EN_SPACE_CHAR = "\u2002";
export const NON_BREAKING_SPACE_CHAR = "\u00A0";

export const TOC_SEPARATOR_PRESETS: readonly {
  id: "tab" | "rightIndentTab" | "emSpace" | "enSpace" | "nonBreakingSpace";
  char: string;
  inDesignCode: string;
}[] = [
  { id: "tab",            char: NORMAL_TAB_CHAR,        inDesignCode: "^t" },
  { id: "rightIndentTab", char: RIGHT_INDENT_TAB_CHAR,  inDesignCode: "^y" },
  { id: "emSpace",        char: EM_SPACE_CHAR,          inDesignCode: "^m" },
  { id: "enSpace",        char: EN_SPACE_CHAR,          inDesignCode: "^n" },
  { id: "nonBreakingSpace", char: NON_BREAKING_SPACE_CHAR, inDesignCode: "^s" },
];
```

- `NORMAL_TAB_CHAR`(`\uE000`): 고정폭 구분자(공백 폭). 기본 `betweenEntryAndNumber`.
- `RIGHT_INDENT_TAB_CHAR`(`\t`): 폭 0 + 후속 텍스트 우측 정렬(`_computeCharOffsets`). 우측 정렬 페이지 번호에 사용.
- 탭 리더(점선 목차)는 **후속**(텍스트 엔진 탭 정지점 모델 필요) — 이번 범위는 우측 들여쓰기 탭으로 우측 정렬만 지원.

---

## 6. 편집 명령(EditManager)

파일: `src/edit/edit-manager.ts`. 전부 `_commitDocumentMutation` = 1 Undo 스냅샷.

### 6.1 명령 표

```ts
generateToc(tocStyleId, targetFrameId?, options?: TocGenerateOptions): TocInstanceData | null
saveTocStyleAndGenerateToc(tocStyle, targetFrameId?, options?): TocInstanceData | null
updateToc(tocStyleId?): boolean
upsertTocStyle(tocStyle): boolean   // canonicalizeTocStyle 경유
deleteTocStyle(tocStyleId): boolean // 인스턴스·스토리·북마크 스냅샷은 유지
```

### 6.2 `generateToc`

- `placement: "place-gun"` + 대상 프레임 미지정 + 문서 호스트 존재:
  - `needsTocPlacement(current, tocStyleId)`이고 동일 스타일 story 항목이 Place Gun에 없으면
    `loadPlaceGun([{ contentType: "story", subType: "toc", ... }])` 후 `null` 반환(생성 보류).
  - 아니면 커밋 경로(제자리 갱신 또는 지정 프레임 배치).
- 기본 커밋 경로: `generateOrUpdateToc` → `_ensureStoryHasTextFrame`(스토리에 프레임이 없으면 첫 페이지 자동 프레임).

### 6.3 `saveTocStyleAndGenerateToc`

- `canonicalizeTocStyle` → `upsertTocStylePure`로 스타일 저장.
- `placement: "place-gun"` + 대상 프레임 미지정 → 스타일만 저장(1 커밋) + Place Gun 장전 + `null` 반환.
- 아니면 스타일 저장 + `generateOrUpdateToc`를 **1 커밋**으로 원자 수행.

### 6.4 `updateToc(tocStyleId?)`

- 인스턴스 단위. `tocStyleId` 지정 → 그 스타일의 모든 인스턴스, 미지정 → 모든 인스턴스.
- `refreshTocInstances`로 제자리 재생성(`replaceExisting`과 무관). 프레임 없는 스토리는 `_ensureStoryHasTextFrame`.

### 6.5 Place Gun 스토리 배치

```ts
private _resolveTocStoryRect(page, pointMm?): { left; top; width; height }
// 클릭 점 → left/top 클램프(0..페이지-최소크기), width/height = max(MIN, 페이지 - 여백)

_placeTocStory(plan, content): string[]  // 생성 프레임 id 배열
// story-bind → 기존 빈 textFrame에 바인딩
// story → 클릭 점에 새 프레임 생성 + generateOrUpdateToc (1 커밋)
```

`AUTO_STORY_FRAME_MIN_SIZE_MM`(40)·`AUTO_STORY_FRAME_FALLBACK_PADDING_MM`(15)는 모듈 상수. 프레임 생성은
모듈 레벨 `buildAutoStoryFrame(page, tfId, frameId)`(전체 여백 rect)로 `_ensureStoryHasTextFrame`과 단일 소스화.

---

## 7. Place Gun 배치

파일: `src/types/edit/place-gun.type.ts` · `src/edit/place-gun-controller.ts`.

### 7.1 타입 확장

```ts
export type PlaceGunContentType = 'text' | 'image' | 'element' | 'style' | 'story';
export type PlaceGunSubType = 'article' | 'image' | 'ad' | 'element' | 'style' | 'toc' | 'index';

export type StoryPlaceContent =
  | { role: "toc"; tocStyleId: string }
  | { role: "index"; options: IndexGenerateOptions };
```

`PlaceGunPlaceMode`에 `"story" | "story-bind"`, `PlaceGunContentPlan`에 story 2형(`container` / `frame`+`textFrame`),
`PlaceGunPlaceResult.kind`에 `"story"` 추가.

### 7.2 plan/place

- `_validateContent`: `story` → `content.role === "toc" && typeof content.tocStyleId === "string" && length > 0`.
- `_planStory`: 페이지 → `story`(새 프레임), 프레임 → 비어 있고(`content` 평문화 trim 빈) 스토리 미할당 textFrame이면 `story-bind`, 아니면 `unsupported-target`.
- `placeItem(options?: { pointMm? })`: `story` 분기에서 `_placeTocStory` 호출, `createdFrameIds` 반환.
- `handleDocumentMouseDown`: `story` 항목 → 클릭 점 좌표(`_screenToContainerMm`)로 `placeItem(doc, item, { pointMm })`.
- `handleFrameMouseDown`: 잠금 가드에서 `story`를 `element`와 동일 취급(마스터 프레임 바인딩 금지).

---

## 8. PDF 통합

파일: `apps/pdf-gen/src/document-pdf/extract-post-data.ts` · `render-pdf.ts`.

### 8.1 단일 매퍼

```ts
const linkRectsToAnnotations = (groups): PdfLinkAnnotationSpec[];
// sourcePageIndex/rects/targetPageIndex → { sourcePageIndex, rectMm, targetPageIndex }
```

`extractCrossRefLinkAnnotations`·`extractTocLinkAnnotations`가 같은 매퍼를 쓴다.

### 8.2 아웃라인·링크 추출

```ts
const extractTocPdfOutlines = (doc, docEngine): PdfOutlineNodeSpec[];
// resolveTocOutlineNodes(스냅샷 우선) → 레벨 스택으로 /Outlines 트리

const extractTocLinkAnnotations = (doc, docEngine): PdfLinkAnnotationSpec[];
// linkRectsToAnnotations(collectTocEntryLinkRects(doc, docEngine))
```

`extractPostData` 본문에서 `linkAnnotations = [...crossRef, ...toc]`로 합치고, `outlines`는 그대로.

### 8.3 렌더

- `applyPdfOutlines`(render-pdf.ts): 레벨 트리를 `/Outlines` 계층(`First`/`Last`/`Parent`/`Count`/`Dest`)으로.
- `applyPdfLinkAnnotations`: rect mm → pt 변환 + `/Link /GoTo` 어노테이션.

---

## 9. 편집기 UI

패키지: `packages/layout-editor`. UI 프리미티브는 전부 `@publix/ui`에서 import.

### 9.1 특수문자 코덱 (`lib/separator-encoding.ts`)

```ts
export const encodeTocSeparator = (s) => s.replace(/[\uE000\t\u2003\u2002\u00A0]/g, ch => CODE_BY_CHAR.get(ch) ?? ch);
export const decodeTocSeparator = (s) => s.replace(/\^[tymns]/g, code => CHAR_BY_CODE.get(code) ?? code);
```

InDesign 메타문자(`^t`/`^y`/`^m`/`^n`/`^s`) ↔ 실제 문자 코덱. 미지원 `^x`는 리터럴 유지.
기존 `encodeSep`/`decodeSep`(각주/미주용 `\\t`)은 동작 불변.

### 9.2 공용 폼 (`dialog/toc-style-form.tsx`)

```ts
export type TocStyleDraft = Omit<TocStyleDefinition, "id">;
export const toTocStyleDraft(style): TocStyleDraft;   // 레거시 필드 정규화(resolveTocEntryStyle/NumberedParagraphs)
export const defaultTocStyleDraft(): TocStyleDraft;

export type TocStyleFormProps = {
  value: TocStyleDraft;
  onChange: (next: TocStyleDraft) => void;
  pageData?: DocumentData;
  showName?: boolean;
  disabledIncludeBookDocumentsReason?: string;
};
```

섹션:
1. (showName) 목차 스타일 이름 Input.
2. 제목 Input + 제목 단락 스타일 Select([없음]+문단 스타일).
3. 이중 목록(포함된/다른 스타일) — `추가 >>`/`<< 제거`, 우측 더블클릭 = 추가.
   **추가 시 수준 = 직전 포함 항목의 수준 + 1**(첫 항목 1, 최대 9).
4. "옵션 더 보기/간단히 보기" 토글: 선택 항목의 항목 문단 스타일([같은 스타일]/[기본]/문단 스타일),
   수준(1..9), 페이지 번호(3종), 페이지 번호 문자 스타일, 항목과 번호 사이(`encodeTocSeparator`),
   특수문자 Select(프리셋 선택 시 필드 전체 교체), 구분자 문자 스타일, 가나다순 정렬.
5. 옵션: PDF 책갈피(기본 on), 기존 목차 바꾸기(기본 on), 텍스트 앵커, Run-in, 숨긴 프레임 포함,
   북 문서 포함(disabled), 번호 문단 Select(3분기).

스타일 목록은 `getDocumentStyleItems`/`NONE_STYLE_VALUE`/`toOptionalStyleName`(`index-style-options.ts`) 재사용.
`SelectValue`는 `items` prop으로 라벨 표시. 밀도 규칙(`text-xs`, `size="sm"`, `DialogContent sm:max-w-[640px]`).

### 9.3 다이얼로그

| 컴포넌트 | 역할 | 저장 경로 |
|---|---|---|
| `TocStyleDialog` | 단일 스타일 편집(showName=true) | `upsertTocStyle({ id, ...draft })` |
| `TocStyleManagerDialog` | New/Edit/Delete 관리 | `deleteTocStyle`(즉시, 인스턴스·스토리 유지) |
| `TocDialog` | 생성(스타일 선택 + 폼 + 확인) | `saveTocStyleAndGenerateToc` |

`TocDialog` 확인 로직:
```ts
const target = resolvePlacedTargetFrameId(pageData, editManager?.focusedTextFrame?.id);
editManager?.saveTocStyleAndGenerateToc({ id: selectedStyleId, ...draft }, target,
  { placement: target !== undefined ? "auto" : "place-gun" });
```
- `resolvePlacedTargetFrameId`: 포커스 프레임이 **비어 있고 스토리 미할당**일 때만 배치 대상 — 본문 프레임이
  목차 스토리에 흡수되지 않게 하는 게이트. 그 외엔 `undefined`(Place Gun 배치).
- "확인"은 스타일 저장 + 생성을 1회 커밋으로 수행한다.

### 9.4 리본·배선

- `LongDocRibbonGroup` 목차 드롭다운: `목차 생성…` / `목차 업데이트` / separator / `목차 스타일…`(`onOpenTocStyles`).
- `layout-editor.tsx` `onUpdateToc`: 포커스된 목차 프레임의 스타일만 갱신
  (`findTocInstanceForFrame(pageData, manager.focusedTextFrame?.id)?.tocStyleId` → `updateToc(styleId)`).
- `PlaceGunPanel`: `contentType === "story"` 항목은 `ListTreeIcon`으로 표시(제목 그대로).

---

## 10. 프리플라이트

패키지: `packages/layout-editor/src/lib/preflight/rules/`. 카테고리 `document-reference`.

| 규칙 id | 심각도 | 프로파일 | 설명 |
|---|---|---|---|
| `toc-out-of-date` | warning | dtp·web | `sourceHash` 불일치 — 목차가 최신 문서 내용과 다름 |
| `toc-style-missing` | warning | dtp·web | `tocInstances[].tocStyleId`가 `tocStyles`에 없음(자동 갱신 불가) |

두 규칙 모두 목차 스토리의 첫 프레임 위치(`findTextFrameLocationInContext`)를 issue에 기록한다.
총 규칙 수는 35종(`PreflightRuleId` 유니언·`DEFAULT_PREFLIGHT_RULES`·`PREFLIGHT_RULES_BY_ID`).

---

## 11. 에이전트 op(DTO)

패키지: `packages/dto`. 파일: `src/agent/layout-op.schema.ts` · `tool-catalog.ts`.

### 11.1 스키마

```ts
export const TocEntryStyleSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("sameAsSource") }),
  z.object({ type: z.literal("named"), styleName: z.string().min(1) }),
]);

export const TocNumberedParagraphsSchema = z.enum([
  "includeFullParagraph", "includeNumbersOnly", "excludeNumbers",
]);

export const TocGenerateOpSchema = z.object({ op: z.literal("toc.generate"), tocStyleId: z.string().min(1), targetFrameId: z.string().min(1).optional() });
export const TocUpdateOpSchema = z.object({ op: z.literal("toc.update"), tocStyleId: z.string().min(1).optional() });
export const TocSetStyleOpSchema = z.object({
  op: z.literal("toc.setStyle"),
  id: z.string().min(1), name: z.string().min(1), title: z.string(), titleStyleName: z.string().optional(),
  entries: z.array(z.object({
    sourceStyleName: z.string().min(1),
    level: z.number().int().min(1).max(9),
    entryStyle: TocEntryStyleSchema.optional(),
    pageNumberPosition: z.enum(["after", "before", "none"]).optional(),
    pageNumberStyleName: z.string().optional(),
    betweenEntryAndNumber: z.string().optional(),
    betweenStyleName: z.string().optional(),
    sortAlphabetically: z.boolean().optional(),
  })).min(1),
  replaceExisting: z.boolean().optional(), includeHidden: z.boolean().optional(),
  numberedParagraphs: TocNumberedParagraphsSchema.optional(),
  createTextAnchors: z.boolean().optional(), createPdfBookmarks: z.boolean().optional(),
  runIn: z.boolean().optional(), includeBookDocuments: z.boolean().optional(),
});
export const TocDeleteStyleOpSchema = z.object({ op: z.literal("toc.deleteStyle"), tocStyleId: z.string().min(1) });
```

### 11.2 툴 카탈로그

| tool name | op | featureGate |
|---|---|---|
| `layout.toc.generate` | `toc.generate` | `toc` |
| `layout.toc.update` | `toc.update` | `toc` |
| `layout.toc.setStyle` | `toc.setStyle` | `toc` |
| `layout.toc.deleteStyle` | `toc.deleteStyle` | `toc` |

- `toc.deleteStyle`는 `DESTRUCTIVE_OPS`에 포함(콘텐츠 파괴 = D-8 인간 승인).
- `layoutOpTargetIds`: 전부 `[]`(대상 프레임 없음).

### 11.3 역연산(editor-commands)

`toc.setStyle`의 역연산은 적용 직전 정의를 캡처한다:
- 이전 정의 존재 → `inverseOps.unshift({ op: "toc.setStyle", ...canonicalizeTocStyle(prev) })`.
- 신규(이전 부재) → `inverseOps.unshift({ op: "toc.deleteStyle", tocStyleId })`.
- `toc.generate`/`toc.update`는 다중 엔티티(스토리+인스턴스+자동 프레임)라 역연산 **미표현** — 클라이언트
  히스토리 롤백 경고 유지(`pushSnapshotRollbackWarning`).

---

## 12. 검증 전략

### 12.1 패키지별 명령

| 패키지 | 명령 |
|---|---|
| layout-element | `pnpm tsc --noEmit` · `pnpm vitest run` · `pnpm verify:engine` · `pnpm verify:engine-dom-free` |
| layout-editor | `pnpm tsc --noEmit` · `pnpm vitest run` |
| dto | `pnpm tsc --noEmit` · `pnpm vitest run` |
| pdf-gen | `pnpm tsc --noEmit` · `pnpm vitest run` |
| cts/layout | `pnpm tsc --noEmit` |

### 12.2 테스트 표

| 파일 | 검증 내용 |
|---|---|
| `src/types/layout/toc.type.test.ts` | 해석 함수(`resolveTocEntryStyle`/`resolveTocNumberedParagraphs`/`isTocPdfInteractive`), 프리셋 5종 서로 다름 |
| `src/engine/toc-engine.test.ts` | 스레드 페이지 번호 정확도·정렬, before/after/none, 텍스트 앵커, outOfDate, 스토리 재생성, 2-문서 scope, endnote 제외, 번호 3분기, [Same Style], 해시 안정, run-in, entryTextRanges, 스냅샷 1:1, refreshTocInstances, 스타일 삭제 보존, 링크 rect, needsTocPlacement/findTocInstanceForFrame/resolveTocOutlineNodes |
| `src/engine/cross-ref-engine.test.ts` | 공용 `collectHitRectGroups` 회귀 |
| `src/edit/long-doc-edit-commands.test.ts` | 1 Undo 원자성, replaceExisting=false 제자리 갱신, 스타일 삭제 보존, place-gun 보류 |
| `apps/pdf-gen/src/document-pdf/toc-pdf.test.ts` | 아웃라인 계층·`/Link /GoTo` end-to-end, 레거시 폴백, `bookmarks: false` 억제 |
| `apps/pdf-gen/src/document-pdf/long-doc-byte-identity.test.ts` | 피처 미사용 문서 byte-identity |
| `packages/layout-editor/.../toc-style-form.test.tsx` | 수준 기본값, [같은 스타일], 특수문자, 북 문서 disabled |
| `packages/layout-editor/.../toc-dialog.test.tsx` | 생성 대화상자 배선 |
| `packages/layout-editor/.../toc-style-manager-dialog.test.tsx` | 관리 대화상자 |
| `packages/layout-editor/.../layout-editor-toc-undo.integration.test.tsx` | 자동 배치·Place Gun·업데이트/삭제 Undo/Redo |

### 12.3 불변식

1. **Byte-Identity**: `normalizeDocumentData`/`extractPostData`가 목차 미사용 문서에서 1바이트도 변하지 않음.
2. **DOM-free**: 목차 엔진에 `window`/`document`/`HTMLElement` 참조 0건.
3. **1 커밋 = 1 Undo**: 복합 목차 작업이 단일 스냅샷으로 원자 복원.

---

## 13. 후속(범위 밖) 및 제약

### 13.1 후속(범위 밖 — 선행 기능 필요)

| 후속 | 선행 기능 |
|---|---|
| 문단 스타일 탭 정지점·리더(점선 목차) | 텍스트 엔진 탭 정지점 모델 |
| Remove Forced Line Break | 엔진 강제 줄바꿈(Shift+Enter) |
| 섹션 번호/접두사 페이지 번호 | 페이지 섹션 번호 스타일 |
| 정렬 = 문서 기본 언어 | `TextStyle.language`(문자 언어 속성) |
| Load(다른 문서에서 스타일) | 호스트 문서 선택 API |
| Bookmarks/Hyperlinks 패널(수동 북마크) | 수동 북마크 레지스트리 |

### 13.2 제약(금지 사항)

- 목차 구간 rect를 "프레임 전체 rect"로 근사 금지 — `collectRangeHits` + `getSelectionRects` 단일 경로.
- `includeListNumbering`/`entryStyleName` 신규 쓰기 금지(읽기는 `resolveToc*` 경유).
- `toc.generate`/`toc.update`의 억지 역연산 op화 금지(클라이언트 히스토리 롤백 유지).
- Place Gun 우회 좌표 로직 신설 금지.
- `SelectValue` raw 값 표출 금지.
- `packages/ui`에 목차 전용 컴포넌트 추가 금지(복합 UI는 `layout-editor` dialog).
- 점선 리더를 "구분자 문자열 반복"으로 근사 금지.
- `ta-toc-*` 앵커를 `createTextAnchors` OFF 시 제거하는 정리 로직 추가 금지(InDesign `makeAnchor` 미제거 패리티).
- 각주/미주 번호·상호참조 제외 목록에서 `toc`를 빼지 않는다.
