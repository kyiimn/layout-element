# TextFrameEngine 상세 명세


> 작성 기준: `src/engine/text-frame-engine.ts` 및 관련 타입, 컴포넌트, 유틸리티 소스 코드
>
> 본 문서는 `TextFrameEngine`의 렌더링 파이프라인, 텍스트 측정, 오버랩 회피, 데이터 구조, DOM 계층, 스타일 생성, 공개 API를 상세히 기술한다.

---

## 1. 개요 (Overview)

`TextFrameEngine`은 신문 레이아웃 엔진의 핵심 텍스트 래핑 모델이다.
입력된 텍스트를 다중 컬럼 구조에 맞게 줄바꿈하고, 이미지 등 다른 요소와의 겹침을 회피하며,
글자 단위로 DOM에 배치할 수 있는 `TextLineData[][]`를 생성한다.

인스턴스는 `TextFrameEngine.create(data)` 팩토리 메서드로만 생성할 수 있다. 직접 `new` 사용은 금지되며,
생성자가 `private`이기 때문이다.

```ts
const model = TextFrameEngine.create({
  content: "...",
  column: 2,
  gap: 3,
  paragraphStyle: { textAlign: 'justify', lineGap: 1.2 },
  textStyle: { widthRatio: 0.95 },
  inheritStyle: { ... },
  overlayEngines: [...],
  parentAbsRect: { left: 0, top: 0, width: 180, height: 260 },
  resources: { ppm: 3.78, parsedFonts: ... },
});
```

핵심 특징:

- 모든 레이아웃 크기는 **mm**(밀리미터) 단위이다.
- `ppm`(pixels-per-mm)을 통해 화면 픽셀로 변환한다.
- 텍스트 래핑은 **폰트 메트릭(`glyph.advanceWidth`)** 기반으로 수행한다. DOM `scrollWidth > clientWidth` 방식은 사용하지 않는다.
- 오버랩 회피는 요소의 mm 좌표(`absLeft`/`absTop`/`absWidth`/`absHeight`)를 기준으로 계산한다. `getBoundingClientRect()`를 사용하지 않는다.
- 한 렌더링 사이클 내에서 오버랩 요소의 mm rect를 캐싱하여 반복 측정을 줄인다.

---

## 2. 3단계 렌더링 파이프라인

`TextFrameEngine`은 다음 3단계 파이프라인으로 동작한다.

```mermaid
flowchart TD
    A[입력 콘텐츠] -->|_parseContents| B[TextInlineData[][]<br/>라인 × 런]
    B -->|_layoutTextIntoColumns| C[TextLineData[][]<br/>줄, 파트, 글자 배치 완료]
    C -->|columnContents| D[LayoutColumnElement.renderText]
```

### 2.1 Phase 1: 파싱 (`_parseContents`)

입력 콘텐츠를 하나의 연속 텍스트 흐름으로 취급하며, `\n` 단위로 라인을 분리하여 `TextInlineData[][]`(라인 × 런)로 변환한다.

- 단순 문자열: `{ content: "..." }`로 래핑 후 분리
- 배열: 각 원소가 `string`이면 `{ content: "..." }`로 변환, `TextInlineData`이면 그대로 사용 후 분리
- 배열 원소(런)는 독립적인 블록이 아니라 하나의 텍스트 흐름 안에서 스타일이 적용된 구간이다. 런은 여러 라인에 걸쳐 흐를 수 있고, 한 라인 안에 여러 런이 포함될 수 있다.
- `\n`은 라인 경계를 만든다. `\n` 다음 라인의 시작에 문단 indent가 적용된다.

결과는 `this._contents`에 저장된다.

### 2.2 Phase 2: 구조 측정 (`layoutStructure` / `_initStructureAndMeasureColumns`)

`_initStructureAndMeasureColumns()`에서 컬럼 폭, 간격, 줄 높이를 계산하고, `PageEngine.ppm`을 직접 사용한다.

- `_columnWidths`, `_gaps`, `_lineHeight` 초기화
- `PageEngine.ppm`으로 mm→px 변환 비율 확보 (DOM 측정 불필요)

### 2.3 Phase 3: 텍스트 배치 (`layoutText` / `_layoutTextIntoColumns`)

`_layoutTextIntoColumns()`가 전체 래핑을 담당한다. 이 메서드 안에서 다음 작업이 한 번에 이루어진다.

1. Skeleton 입력 해시(`_computeLayoutInputHash`) 히트 검사 → 히트 시 캐시된 결과 반환
2. `_parseContents()`로 최신 텍스트 반영
3. 컬럼별 가상 컬럼 생성
4. 라인 단위로 `_createLineWithParts()` 호출 (오버랩 감지 + 자유 영역 분할 + 파트 생성)
5. 글자를 `partWidths`와 소비 폭(`_charConsumedWidthMm` = raw 폭 × per-run widthRatio + per-run letterSpacing)으로 비교해 배치
6. 라인 경계(`\n`), 오버플로우, COVER 라인, 무한 루프 방지 처리
7. 후처리 패스: `_applyHangingPunctuation()` → `_applyLineBreakRules()` → `_computeCharOffsets()` → `_computePerLineHeights()` → `_computeDecorations()`
8. 결과를 `_columnContents`에 저장 (drawList/printPostData의 단일 소스)

---

## 3. `layoutText()` 흐름

`layoutText()`는 전체 텍스트 래핑을 수행하는 공개 메서드이다.

```mermaid
flowchart TD
    Start([layoutText]) --> Reset[_overlayRectsMm = null<br/>_columnContents = []<br/>_overflow = 0]
    Reset --> Parse[_parseContents]
    Parse --> Count{columnCount >= 1?}
    Count -->|No| End1[return]
    Count -->|Yes| Loop{각 컬럼}
    Loop --> InitState[partWidths, cumulativeWidths<br/>currentPartIdx 초기화]
    InitState --> RunLoop{라인 × 런 순회<br/>연속 텍스트 흐름}
    RunLoop --> NeedLine{새 라인 필요?}
    NeedLine -->|Yes| CreateLine[_createLineWithParts]
    CreateLine --> Cover{cover?}
    Cover -->|Yes| PushCover[columnContent.push<br/>빈 파트 라인]
    PushCover --> Overflow1{isOverflow?}
    Overflow1 -->|Yes| ColumnBreak1[break]
    Overflow1 -->|No| NeedLine
    Cover -->|No| PushLine[columnContent.push<br/>lineEl, partEls, partWidths]
    PushLine --> CharLoop{각 문자}
    CharLoop --> Width[_charConsumedWidthMm<br/>raw × wr + ls, 탭 0]
    Width --> TryPart[현재 파트에 적용]
    TryPart --> Fits{cumulative + charWidth <= partWidth?}
    Fits -->|Yes| PlaceChar[content.push char]
    Fits -->|No| NextPart[다음 파트 시도]
    NextPart --> Fits2{맞는 파트?}
    Fits2 -->|Yes| PlaceChar2[content.push char]
    Fits2 -->|No| NewLine[_createLineWithParts]
    NewLine --> Fits3{맞는 파트?}
    Fits3 -->|Yes| PlaceChar3[content.push char]
    Fits3 -->|No| InfiniteGuard{charWidth > maxPartWidth?}
    InfiniteGuard -->|Yes| ForcePlace[첫 번째 파트에 강제 배치]
    InfiniteGuard -->|No| RemoveEmpty[빈 마지막 줄 제거<br/>재시도]
    ForcePlace --> CharLoop
    RemoveEmpty --> NewLine
    PlaceChar --> CharLoop
    PlaceChar2 --> CharLoop
    PlaceChar3 --> CharLoop
    CharLoop -->|완료| BlockLoop
    BlockLoop -->|완료| EndOfText[endOfText 플래그 설정]
    EndOfText --> RemoveVC[가상 컬럼 제거]
    RemoveVC --> Cache[_columnContents.push]
    Cache --> Loop
    Loop -->|완료| End2([end])
    ColumnBreak1 --> EndOfText
```

각 컬럼 처리 상세:

1. `_layoutTextIntoColumns()`가 라인 생성, 오버랩 감지, 글자 배치를 수행
2. `endOfText` 조건이면 마지막 라인에 `endOfText = true` 설정
3. `_columnContents.push(columnContent)`

---

## 4. 증분 상태와 재생성

`TextFrameEngine`은 Skeleton 입력 해시 캐시(`_layoutCache`)로 배치 재계산을 생략하되, DOM 렌더 입장에서 라인 수 변화 전체 재생성 여부는 `_previousLineCount`/`_previousOverflow` 센티넬로 판단한다. 텍스트 내용이 바뀌면 해시 미스로 `layoutText()`가 전체(또는 prefix 캐시 시 캐럿 이후만) 재래핑한다.

### 4.1 상태 초기화 (`resetIncrementalState`)

구조 변경 후 전체 재생성을 보장하기 위해 `_previousLineCount`와 `_previousOverflow`를 `-1`로 되돌리고, 배치 파생 캐시를 전부 무효화한다.

```ts
public resetIncrementalState(): void {
  if (this._renderShapePreserved) {
    // preserveRenderShapeAcrossReset() 예약이 있으면 라인 수/오버플로우
    // 센티널만 보존하고 캐시는 무효화한다 (1회성 소비).
    const { lineCount, overflow } = this._renderShapePreserved;
    this._previousLineCount = lineCount;
    this._previousOverflow = overflow;
    this._renderShapePreserved = null;
  } else {
    this._previousLineCount = -1;
    this._previousOverflow = -1;
  }
  this._layoutCache = null;
  this._overlayRectsMm = null;
  this._cursorLineWalkCache = null;
  this._drawListCache = null;
}
```

무효화되는 캐시 4종 — Skeleton(`_layoutCache`), 오버랩 rect(`_overlayRectsMm`), 라인 경계 walk(`_cursorLineWalkCache`), canvas 드로잉 명령(`_drawListCache`)은 동일 무효화 지점을 공유한다.

### 4.2 `textContent` 변경 흐름

```mermaid
flowchart TD
    Start([textContent = value]) --> SetValue[_textContent 갱신]
    SetValue --> Caller[호출자가 layoutStructure + layoutText 호출]
    Caller --> InitStruct[_initStructureAndMeasureColumns<br/>컬럼/ppm 재측정]
    InitStruct --> LayoutText[_layoutTextIntoColumns<br/>전체 재래핑]
    LayoutText --> Render[LayoutColumnElement.renderText]
```

`textContent` 세터는 값만 갱신하고, 실제 래핑은 호출자가 `layoutStructure()`와 `layoutText()`를 명시적으로 호출할 때 수행된다.

---

## 5. 오버랩 회피 메커니즘

### 5.1 개념

이미지 등 다른 요소가 텍스트 영역과 겹칠 때, `TextFrameEngine`은 두 가지 상황을 구분한다.

- **COVER**: 라인 전체가 덮여 글자를 배치할 수 없음
- **PART**: 라인 일부가 덮임

### 5.2 `_detectTextWrapWithCache()`

`overlayEngines`(부모 프레임의 오버랩 요소 + 더 높은 zIndex를 가진 형제 프레임)를 순회하며 겹침을 계산한다.

**위/아래 목록은 `filterOverlayCandidates` 단일 소스가 결정한다**(`src/engine/overlay-filter.ts`). z-게이트는 2-키 비교다 — `renderZIndex`가 다르면 strict `>`, 동률이면 **같은 lockup 멤버 쌍에 한해** `memberIds`(형제 배열) 순서로 tie-break한다. 비lockup 동률 z와 서로 다른 lockup 간 동률은 기존 무회피를 유지한다(스코프 F3). lockup 내부 순서·캐시 무효화(I7′)의 전체 계약은 `docs/ENGINE.md § 15.6.8` / § 15.3 I7′ 참조. 검증: `scripts/verify-lockup-overlap.mjs`.

```ts
private _detectTextWrapWithCache(lineRectMm: MmRect): { cover: boolean; textWrapParts: TextWrapParts[] }
```

엔진은 DOM-free 원칙에 따라 라인 요소가 아닌 **mm rect**를 받는다. 본체는 `src/engine/paragraph-overlap.ts`의 `detectTextWrapWithCache` 모듈 함수에 위임하며, `_overlayRectsMm` 캐시만 클래스에 유지된다.

동작:

1. `_overlayRectsMm`가 null이면 모든 오버랩 요소의 mm rect(`absLeft`/`absTop`/`absWidth`/`absHeight`)를 `Map`에 저장
2. 각 오버랩 요소에 대해 `computeTextWrapSizeMm(lineRectMm, el)` 호출
3. `COVERS`가 하나라도 있으면 `cover = true`
4. `PART`면 `textWrapParts`에 병합
5. COVER 시의 시각적 처리(라인 폭 0)는 DOM 소비처(`LayoutColumnElement.renderText`의 COVER 라인 자식 제거)가 담당한다 — 엔진은 `parts: []` 라인 데이터만 반환한다

이미지 픽셀 탐색이 먼저 수행된다. `computeTextWrapSizeMm`가 `COVERS`를 반환해야 기하학적 COVER 판정으로 이어진다. 투명 영역만 겹치면 COVER로 처리되지 않는다.

### 5.2.1 오버랩 요소 변경 시 단락 재렌더링 트리거

`overlayElements` 게터는 호출 시점에 평가되므로, 오버랩 요소(형제 프레임/이미지)가 추가·제거·zIndex 변경되면 기존 단락들이 새 오버랩 관계를 반영하도록 재렌더링되어야 한다.

`LayoutFrameElement`는 `requestRerenderAffectedTextFrames()` 메커니즘을 통해 이를 처리한다. 다음 경로에서 호출된다:

| 경로 | 메서드 | 호출 시점 |
|------|--------|----------|
| 프레임 zIndex 변경 | `LayoutFrameElement.zIndex` setter | `layout()` 후 |
| 프레임/단락/이미지 추가 (public API) | `LayoutFrameElement.appendChildData()` | `appendChild()` 후 |
| 프레임 `data` setter (자식 일괄 구축) | `LayoutFrameElement.data` setter | `render()` 후 |
| 이미지 zIndex 변경 | `LayoutImageElement.zIndex` setter | `render()` 후 |
| 이미지 textWrapOffset 변경 | `LayoutImageElement.textWrapOffset` setter | `render()` 후 |
| 이미지 textWrapMode 변경 | `LayoutImageElement.textWrapMode` setter | `render()` 후 |

`requestRerenderAffectedTextFrames()` → `scheduleRerenderAffectedTextFrames()` → `_collectAffectedTextFrames()` → `_renderAffectedTextFrames()` 흐름으로 동작한다:

1. **`_collectAffectedTextFrames()`**: 자식 프레임를 재귀 탐색하여 모든 단락 수집 + 형제 프레임의 자식 단락도 수집 (오버랩 영향 반영)
2. **`_renderAffectedTextFrames()`**: 수집된 단락의 `markStructureChangedAndRender()` 호출 → `_perfStructureChanged = true` + `render()` → `TextFrameEngine`이 새 `overlayElements`로 재평가

> **주의**: `appendChildData()`는 각 자식 추가마다 `requestRerenderAffectedTextFrames()`를 호출한다. `data` setter는 자식을 일괄 추가한 후 마지막에 한 번만 호출하여 중복 렌더링을 방지한다. `_appendChildData()` (private)는 `data` setter에서만 호출되므로 별도로 호출하지 않는다.

### 5.3 `_computeFreeRegions()`

오버랩 영역의 여집합으로부터 텍스트가 배치될 수 있는 자유 영역을 계산한다.

```ts
private _computeFreeRegions(lineWidth: number, textWrapParts: TextWrapParts[]): FreeRegion[]
```

```ts
type FreeRegion = { start: number; end: number }; // pixels
```

알고리즘:

1. 오버랩이 없으면 `[{ start: 0, end: lineWidth }]` 반환
2. 정렬된 textWrapParts를 순회하며 `prevEnd`부터 `textWrap.x1` 사이 구간을 자유 영역으로 추가
3. `prevEnd`를 `max(prevEnd, textWrap.x2)`로 갱신
4. 마지막 오버랩 이후 남은 공간도 자유 영역으로 추가

### 5.4 `_createLineWithParts()`

라인 하나를 생성하고 오버랩을 감지해 파트를 구성한다.

```ts
private _createLineWithParts(
  columnIndex: number,
  isFirstInColumn: boolean,
  isFirstOfBlock: boolean,
  alignOffsetMm: number,
  cumulativeTopMm: number,
  pendingMaxFontSizeMm: number,
): {
  cover: boolean;
  overflow: boolean;
  partWidths: number[];
  lineData: TextLineData;
}
```

주요 작업:

1. 라인 rect 구성 — top은 **per-line 누적 높이**(`cumulativeTopMm`), 높이는 **pending max fontSize × lineGap**(`pendingMaxFontSizeMm`)
2. `_detectTextWrapWithCache()`으로 오버랩 감지
3. COVER면 빈 `TextLineData` 반환
4. overflow 판정: `cumulativeTopMm + pendingHeight > effectiveColumnHeight` (per-line 누적 — DOM `renderText`의 visible 판정과 동일 공식)
5. `_computeFreeRegions()`로 자유 영역 계산 (mm 단위)
6. **문단 들여쓰기**: `leftIndent`/`rightIndent`/`firstLineIndent`(mm, `ParagraphStyle` 소속)에 따라 가용 수평 영역을 조정한다. `isFirstOfBlock`이 `true`이면 첫 줄 좌측 인셋은 `Math.max(0, leftIndent + firstLineIndent)`이고, 후속 줄은 `leftIndent`가 적용된다.
7. **좁은 자유 영역 필터링**: 글자 하나가 들어갈 수 없는 좁은 자유 영역은 제외한다. 기준은 전각 문자 폭 상한(`widthRatio × fontSize + letterSpacing × fontSize`)이며, 세 값 모두 **라인 시작 런의 인라인 오버라이드 값**(미정의 시 문단 effective)을 사용한다 — 배치 패스가 런 단위 폭을 사용하므로 필터 기준치도 같은 폴백 체인을 따라야 한다. 런 글자 폭보다 좁은 영역은 제외되어 라인이 COVER 처리되고 글자는 다음 라인으로 흐른다(문단 기본 폰트 크기 기준이면 큰 글자 런이 좁은 영역에 강제 배치되어 오버랩 요소 위로 넘친다). 이 필터링이 없으면 무한 루프 가드가 좁은 틈에 글자를 강제 배치하여 파트 폭을 넘어 렌더링되는 현상이 발생한다. 필터링 후 남은 자유 영역이 없으면 COVER로 처리된다.
8. 자유 영역별 `TextPartData`, `partWidths` 생성 (모두 mm 단위)

#### 5.4.1 per-line 라인 rect — 오버랩 판정과 렌더링 위치의 일치

라인 rect의 top/높이는 두 파라미터로 산출되며, 실제 렌더링 위치(`genLineStyle` → `_getCumulativeLineTop`, `getCharRect`, `buildTextFramePrintPostData`)와 동일한 규칙을 사용한다:

| 파라미터 | 의미 | 균일 경로 |
|---|---|---|
| `cumulativeTopMm` | 이전 라인들의 **확정 높이 합** (`line.lineHeight` = per-line maxFontSize × lineGap) | `lineIndex × lineHeight` (모든 라인 높이가 base 균일) |
| `pendingMaxFontSizeMm` | 이번 라인에 배치될 글자들의 max fontSize **근사** (커서부터 컬럼 폭만큼 폭 누적 스캔) | 문단 기본 fontSize |

- **왜 필요한가**: 인라인으로 큰 글자(예: 2단 인라인 영역 6mm > 문단 기본 4mm)가 섞인 컬럼에서 렌더링 라인 위치는 per-line 높이 누적으로 내려가지만, `lineIndex × baseLineHeight` 균일 가정 판정 rect는 실제 위치와 어긋난다. 균일 가정을 쓰면 오버랩 회피가 실제 위치가 아닌 엉뚱한 라인에서 발생해 텍스트가 오버랩 요소 위로 덮인다 — per-line 높이 판정이 필요한 이유다.
- **확정 vs 근사**: 라인의 실제 높이는 글자가 배치된 후에야 알 수 있으므로, 라인 생성 시점(rect 계산)에는 pending 근사를 쓰고 **다음 라인 생성 직전에** `_confirmLineHeight()`가 `inlineStyles` 기반 실제 max fontSize로 `line.maxFontSize`/`line.lineHeight`를 확정한다. 확정값이 누적 top(`cumulativeTopMm`)에 반영되므로 이후 라인들의 rect는 렌더링 위치와 정확히 일치한다.
- **pending 근사의 안전 방향**: 폭 누적 스캔 범위(컬럼 폭) ≥ 실제 배치 폭(오버랩 파트가 좁히면)이므로 pending ≥ actual이다. 오차 방향이 과도 회피(텍스트가 요소를 더 피함)이지 그 반대(덮임)가 아니다.
- **성능 이원화**: `_layoutColumnsPass`가 `_contents`에 base를 초과하는 인라인 fontSize 오버라이드가 있는지 먼저 검사한다. 오버라이드가 없으면 모든 라인 높이가 균일하므로 기존 균일 공식(`lineIndex × lineHeight`)을 그대로 사용 — pending 스캔/확정 비용 없이 기존 성능과 결과를 byte 단위로 보존한다. 오버라이드가 있는 문단에서만 `_computePendingMaxFontSize()` 스캔(라인당 컬럼 폭만큼, `_charWidthByFontCache` 공유)이 실행된다.
- **`_removeTrailingEmptyLine` 불변식**: 제거되는 라인은 항상 마지막(아직 확정 전) 라인이므로, 확정된 라인이 제거되어 누적 top이 어긋나는 경우는 없다.
- **`getCharRect` multi-part 파트 누적**: multi-part 라인(오버랩 파트 분할)에서 이후 파트의 x 좌표는 `partStartMm`(첫 파트 start + 이후 파트들의 갭/폭 누적) 기반으로 계산한다 — `buildTextFramePrintPostData`의 `partStartMm` 규칙과 동일하다. `part.left`(첫 파트=절대 start, 이후 파트=이전 파트 끝에서의 갭)는 갭이므로 누적 없이 더하면 이후 파트 좌표가 오버랩 쪽으로 어긋난다.

검증: `npx tsx scripts/verify-textWrap-inline-fontsize.mjs` (22항목 — 균일 경로 보존/버그 재현/overflow per-line화/혼합 누적 top/COVER).

### 5.5 COVER vs PART 시각적 예시

```text
CASE A: COVER (라인 전체 덮임)

    ┌─────────────────────────────────────┐
    │           TEXT LINE                 │  ← 이미지가 라인 전체를 덮음
    └─────────────────────────────────────┘
              ↓
    lineEl.style.width = '0'
    parts: []
    lineEl: null

CASE B: PART (라인 일부 덮임)

    ┌─────┬───────────┬───────────────────┐
    │FREE │  OVERLAP  │       FREE        │
    │     │  (IMAGE)  │                   │
    └─────┴───────────┴───────────────────┘
      ↑        ↑            ↑
    Part0   covered      Part1
    left=0              left=textWrap_end
    width=100           width=200

CASE C: FREE (오버랩 없음)

    ┌─────────────────────────────────────┐
    │           FREE SPACE                │
    └─────────────────────────────────────┘
              ↓
    parts: [{ left: 0, width: lineWidth }]
```

### 5.6 자유 영역 계산 예시

```text
lineWidth = 300px
textWrapParts = [{ x1: 80, x2: 120 }, { x1: 200, x2: 240 }]

    0        80   120       200   240     300
    ├────────┤────┤─────────┤────┤───────┤
    │ FREE 1 │OL1 │  FREE 2 │OL2 │ FREE 3│
    └────────┘────┘─────────┘────┘───────┘

freeRegions = [
  { start: 0,   end: 80  },
  { start: 120, end: 200 },
  { start: 240, end: 300 }
]
```

---

## 6. 글자 폭 측정 (`_charWidthMm()`)

### 6.1 개요

`_charWidthMm()`는 폰트 메트릭 테이블(`hmtx`)을 직접 파싱하여 문자의 advance width를 mm 단위로 반환한다. opentype.js로 파싱된 폰트 객체에서 `glyph.advanceWidth / unitsPerEm * fontSize`로 계산한다. 같은 TTF 파일을 사용하는 한 환경(브라우저 엔진/OS/DPI)에 무관하게 동일한 값을 반환하므로, 모니터 작업 결과가 서버 재렌더링/후처리 시스템과 동일하게 보장된다.

```ts
private _charWidthMm(char: string, inlineStyle?: TextInlineStyle): number {
  const fontSize = inlineStyle?.fontSize ?? this._textStyle?.fontSize ?? this._inheritStyle?.fontSize ?? DEFAULT_FONT_SIZE;
  const minWidthMm = this.spaceRatio * fontSize;

  if (char === ' ') {
    return minWidthMm;
  }

  const fontName = inlineStyle?.fontFamily ?? '';
  const cacheKey = `${char}|${fontName}|${fontSize}`;
  const cached = this._charWidthCache.get(cacheKey);
  if (cached !== undefined) {
    return cached;
  }

  const fontWidth = this._charWidthMmFromFont(char, inlineStyle, fontSize);
  if (fontWidth !== null) {
    this._charWidthCache.set(cacheKey, fontWidth);
    return fontWidth;
  }

  return minWidthMm;
}

private _charWidthMmFromFont(char: string, inlineStyle: TextInlineStyle | undefined, fontSize: number): number | null {
  const fontLoader = FontLoader.getInstance();
  const fontName = inlineStyle?.fontFamily;
  const parsedFont = fontLoader.getParsedFont(fontName);
  if (!parsedFont) return null;

  const glyph = parsedFont.charToGlyph(char);
  if (!glyph || glyph.advanceWidth === undefined || glyph.advanceWidth === null) {
    return null;
  }

  const width = (glyph.advanceWidth / parsedFont.unitsPerEm) * fontSize;
  // 미등록(.notdef) 글리프의 advance가 0/비정상인 경우에만 폴백 — 일반 글리프의 0 advance(결합 문자)는 유효하다.
  if (width <= 0 && this.isMissingGlyph(char, inlineStyle)) {
    return null;
  }
  return width;
}
```

### 6.2 핵심 포인트

- `glyph.advanceWidth / unitsPerEm * fontSize`로 mm 폭을 직접 계산한다. ppm 변환을 거치지 않으므로 환경(브라우저 엔진/OS/DPI)에 완전히 무관하며, 같은 TTF 파일을 사용하는 한 클라이언트 ↔ 서버 간 동일한 결과를 보장한다.
- **장평(`widthRatio`) 처리**: `_charWidthMm`은 **원본 폭(장평 미적용)**을 반환. 장평 곱셈은 호출자(`_layoutTextIntoColumns` 줄바꿈 계산, `genCharStyle` DOM `width`)에서 각각 적용한다. DOM은 외부 span에 `width`로 정확히 고정하고 내부 span에 `scale`로 glyph 축소를 적용하여 측정값과 렌더링을 결정론적으로 일치시킨다 — 마지막 글자가 틀을 넘어가는 현상을 방지한다.
- **`Math.round()`를 사용하지 않는다.** 부동소수점 정밀도를 보존하여 서로 다른 scale에서 동일한 줄바꿈 결과를 보장한다.
- **실측 글리프 폭 무보정**: 폰트에서 측정된 `advanceWidth`는 하한 클램프 없이 그대로 사용한다 — `i`/`l`/`.`/`,`/좁은 숫자·기호의 실제 advance가 보존된다. `spaceRatio × fontSize`(`minWidthMm`)는 공백 폭과 폰트/글리프 메트릭 조회 실패 시의 폴백에만 사용한다.
- **공백 처리**: 공백은 폰트 메트릭 조회 없이 `spaceRatio * fontSize`로 고정한다.
- **LRU 폭 캐시**: `_charWidthMm()`은 `_charWidthCache`(`LRU<string, number>`, 용량 5000)로 폰트 메트릭 결과를 캐싱한다. 키는 `${char}|${fontName}|${fontSize}`. 장평(`widthRatio`)은 키에 포함되지 않는다 (장평 곱셈은 호출자에서 적용하므로 동일 문자/폰트/크기는 장평이 바뀌어도 캐시 적중). 자세한 내용은 `docs/PERFORMANCE.md` 참조.

### 6.3 폰트 파싱 실패 시 폴백

- 폰트 파싱에 실패했거나 특정 글리프를 찾을 수 없는 경우 `_charWidthMmFromFont`가 `null`을 반환하고 `_charWidthMm`은 `minWidthMm`(=`spaceRatio × fontSize`)을 폴백값으로 사용한다.
- `FontLoader._parsed === false`이면 이후 모든 폰트 조회 시도가 즉시 `null`을 반환하여 불필요한 오버헤드를 방지한다.
- **`base64Data`가 없는 폰트**: `ttfFilename` 경로의 폰트는 별도 fetch가 필요하므로 파싱 캐시에서 누락될 수 있다. `base64Data`가 우선되므로 대부분의 케이스가 커버된다.

### 6.4 미등록 글리프 처리 (폴백 폰트 없음)

완성형 위주 한글 폰트는 현대 한글 11,172자(U+AC00~U+D7A3) 중 일부(`핳` 등)를
cmap에 등록하지 않는다. opentype.js `charToGlyph()`는 cmap에 없는 문자에 `.notdef`
(gid 0) 글리프를 반환한다. **폴백 폰트를 사용하지 않으므로**, 미등록 문자는 대표
글자(구 `'가'` 폴백)로 치환하지 않고 다음 규칙을 따른다:

- **폭**: `charToGlyph(char)`의 `.notdef` `advanceWidth / unitsPerEm * fontSize`를
  그대로 사용한다 — 줄바꿈·charOffsets·printPostData가 결정론적으로 `.notdef` 폭
  기준으로 계산된다. `.notdef` advance가 0/비정상인 경우에만 `minWidthMm` 폴백
  (일반 글리프의 0 advance(결합 문자)는 유지).
- **판정 단일 소스**: `isMissingGlyph(char, inlineStyle)` = `charToGlyphIndex(char) === 0`.
  공백/탭/마커 sentinel, 비가시 문자(제어 Cc·서식 Cf(ZWJ/ZWNJ)·이형 선택자), 폰트 자체
  미등록(`getParsedFont === null`)은 미등록 글리프로 취급하지 않는다. 폰트 조회는 요청
  family 그대로(미지정이면 FontLoader 첫 폰트) 수행하며, 판정은 `${char}|${fontName}`
  캐시로 페인트 비용을 억제한다 — 폰트 미로드 상태의 결과는 캐시하지 않고, 배치
  (`layoutText`)·`resetIncrementalState` 시 캐시를 비운다. `missingGlyphs`의
  `fontFamily`는 미지정 시 로더 기본 폰트로 해석된다.
- **렌더**: DOM/fillText는 원본 문자를 렌더링해 브라우저 시스템 폴백 글리프를
  표시하되(폭은 `.notdef`), canvas glyph 모드는 `.notdef` 경로를 그린다. 두 경로 모두
  미등록 글자에 분홍 배경(`MISSING_GLYPH_HIGHLIGHT_COLOR`)을 그린다.
- **목록/이벤트**: `TextFrameEngine.missingGlyphs`(본문·목록 마커·각주 발생 목록)와
  `missing-glyph` 커스텀 이벤트(`render-complete` payload에도 `missingGlyphs` 포함)로
  노출한다. Preflight가 이 단일 소스를 소비한다.

**검증**: `npx tsx scripts/verify-missing-glyph.mjs` (38항목 — 실제 폰트 기반 폭 측정/판정/목록/하이라이트/인쇄 패리티)
+ vitest(`engine/missing-glyph.test.ts`, `components/layout/missing-glyph-element.test.ts`,
`apps/pdf-gen/.../missing-glyph.test.ts`).

---

## 7. `_layoutTextIntoColumns()` 글자 배치 알고리즘

### 7.1 흐름

`_layoutTextIntoColumns()`는 다음 순서로 동작한다.

1. `_parseContents()`로 최신 `_contents` 생성
2. `_columnContents`, `_overflow`, `_overlayRectsMm` 초기화
3. 각 컬럼마다 가상 컬럼 생성
4. 각 블록의 각 문자에 대해
   - 현재 파트에 배치 가능하면 배치
   - 안 되면 다음 파트 시도
   - 전 파트가 안 되면 새 라인 생성 후 재시도
   - 새 라인에서도 안 되면 무한 루프 방지 처리
5. 컬럼이 꽉 차면 다음 컬럼으로 이동. 마지막 컬럼이면 `_overflow` 증가
6. 마지막 컬럼 처리 후 `endOfText` 플래그 설정
7. **`_applyHangingPunctuation()` 후처리** — 걸침표(행말/행두) 교정. 금칙 패스 직전에
   실행되며 교정한 라인 쌍 키 집합을 반환한다 (§23 참조). 걸침 OFF 시 no-op.
8. **`_applyLineBreakRules()` 후처리** — 한글 조판 금칙문자 규칙 적용 (§22 참조).
   걸침 패스가 교정한 페어는 스킵한다 (`skipPairs` 파라미터).
9. **`_computeCharOffsets()` 후처리** — 각 파트의 글자별 x 오프셋을 `textAlign`에 따라 산출.
   걸침 패스/`_applyLineBreakRules()`가 글자를 이동시킨 후 최종 배치를 기준으로 정렬 위치를 계산한다.
   결과는 `TextPartData.charOffsets`에 저장되며, flexbox `justify-content`에 의존하지 않고
   렌더링 시 글자 위치를 결정론적으로 결정한다 (§9.3, §11.5, §23.4 참조).

### 7.2 라인 × 런 흐름 처리

콘텐츠 배열은 독립 블록의 집합이 아니라 **하나의 연속 텍스트 흐름**이다. 런(`TextInlineData`)은 흐름 안에서 스타일이 적용된 구간일 뿐이며, 래핑은 런 경계를 넘어 연속적으로 진행된다.

- 한 라인 안에 여러 런이 포함될 수 있다 (스타일이 다른 구간이 한 줄에 섞임).
- 한 런이 여러 라인에 걸쳐 흐를 수 있다 (런 중간에서 줄바꿈 발생).
- `\n`은 라인 경계를 만든다. `\n`을 만나면 새 라인을 생성하고, 그 라인의 시작에 문단 첫 줄 들여쓰기(`firstLineIndent`)와 문단 앞 간격(`spaceBefore`)이 적용된다.

```ts
if (idxLine !== beforeIdxLine) idxContentOfLine = 0;
```

라인이 바뀌면 `idxContentOfLine`를 0으로 재설정한다. 라인의 마지막 문자가 배치되면 `endOfBlock = true`를 설정한다. `firstOfBlock`/`endOfBlock` 플래그는 `\n`으로 구분되는 문단 블록의 첫 줄/끝 줄을 표시하며, 문단 들여쓰기·여백 트리거로 사용된다.

### 7.3 letterSpacing / widthRatio / spaceRatio 처리 (인라인 오버라이드)

```ts
// 런 단위 폴백 체인 — _layoutColumnsPass / _computeCharOffsets 등 배치 폭 루프 공통
const wr = inlineStyle?.widthRatio ?? this.widthRatio;                       // 문단 effective 폴백
const letterSpacingEm = inlineStyle?.letterSpacing ?? this.effectiveTextStyle.letterSpacing!;
const spaceRatio = inlineStyle?.spaceRatio ?? this.spaceRatio;
const letterSpacingMm = letterSpacingEm * runFontSize;
// swidth = rawWidth × widthRatio + letterSpacing × fontSize
```

`letterSpacing`은 em 단위로 지정되며, 실제 mm 폭은 `letterSpacing * fontSize`로 계산된다 (mm 단위).
각 문자 폭에 `letterSpacingMm`를 더해 파트 가용 폭(mm)과 비교한다. `widthRatio`는 문자 원본 폭에
곱하고, `spaceRatio`는 공백 폭(`spaceRatio × fontSize`)과 폰트 메트릭 조회 실패 시 폴백 폭으로 쓰인다.

세 필드는 모두 `TextInlineStyle`로 **런 단위 오버라이드 가능**하다. 미정의 시 문단 effective
값(`TextStyle` → `InheritStyle` → 기본값)을 따른다. 배치(`_layoutColumnsPass`,
`_computeCharOffsets`, `_computePendingMaxFontSize`), 렌더링(`genCharStyle`,
`genCharStyleFlat`, `genCharInnerStyle`, `getCharWidths`), `getCharRect`,
`buildTextFramePrintPostData`가 모두 동일한 per-run 폴백 체인을 사용한다 — 화면/인쇄 좌표
일치는 엔진 단일 소스로 보장된다. 레이아웃 캐시 해시(`_computeLayoutInputHash`,
`_computePrefixHash`)도 런의 세 필드를 포함하므로 오버라이드 변경 시 stale 캐시 없이 재래핑된다.

### 7.3.1 좌우 밀기 탭 (`\t`) 처리

텍스트의 `\t` 문자는 **좌우 밀기 탭** 마커로 취급된다 (InDesign Shift+Tab 대응). 편집 단축키와 레이아웃 의미론은 `docs/EDITING_TEXT.md` § 4.1.5를 참조.

**폭 0 규칙 (모든 폭 경로에 적용)**:

| 경로 | 처리 |
|------|------|
| `_layoutColumnsPass` 인라인 폭 루프 | `charWidth = 0` |
| `_computeCharOffsets` 인라인 폭 루프 | `swidth = 0` (letterSpacing 미부가) |
| `_charWidthMm(char)` | `return 0` (폰트 글리프 조회 스킵) |
| `getCharWidths(char)` | `{ rawWidth: 0, swidth: 0 }` |
| `genCharStyle` / `genCharStyleFlat` | `width: 0mm`, `minWidth: 0mm` (+ flat은 `visibility: hidden`) |
| `buildTextFramePrintPostData` | 출력에서 제외 (iteration은 유지 — offset 산술 보존) |

**배치**: 탭은 폭 0이므로 일반 배치 비교(`cumulative + 0 <= partWidth`)를 통과해 항상 현재 파트에 배치된다. `cumulativeWidths`를 조작하지 않으므로 이후 텍스트의 줄바꿈은 일반 규칙을 따른다.

**정렬 (`_computeCharOffsets` 후처리)**: 파트 content에 탭이 있으면(스트리핑된 범위 내 첫 번째 탭 기준):

```text
파트 (width W)
├─ 탭 이전 글자들: 좌측 정렬 — offsets[i] = Σwidths[0..i-1]
├─ 탭: offsets[tabIdx] = W - Σ(postWidths)   ← 우측 세그먼트 시작
└─ 탭 이후 글자들: 우측 정렬 — offsets[i] = (W - ΣpostWidths) + Σwidths[firstAfter..i-1]
```

- 문단 `textAlign`(`justify`/`center` 포함)은 탭이 있는 파트에서 **무시**된다.
- **오버랩 파트**: 탭은 현재 파트(자유 영역)의 오른쪽 끝에 정렬된다. 컬럼 끝이 아니라 자유 영역 끝이 기준 — 오버랩 회피가 우선한다.
- **다중 탭**: 첫 탭 기준 collapse (두 번째 이후 탭은 0폭 무의미 마커).
- **trailing tab**: 우측 세그먼트가 비면 탭 offset = `partWidth`.
- 배치 단계가 이미 세그먼트를 파트 내에 제한했으므로 `postStart >= leftEnd` (세그먼트 비-겹침)가 항상 성립한다.

**렌더링**: 탭은 0폭 + `visibility: hidden` 단일 span으로 렌더링된다 (`genCharStyleFlat`의 탭 분기). `textContent = '\t'`를 유지하므로 `data-source-offset` diff 키와 `_skipSpanStyleIfUnchanged`의 textContent 비교가 정상 동작한다.

### 7.4 오버플로우 처리

- 마지막 컬럼이 아닌 경우: 비어 있지 않은 마지막 줄은 유지하고, 빈 줄은 제거한 뒤 다음 컬럼으로 이동
- 마지막 컬럼인 경우: `_overflow++`

```ts
if (vColumnEl.isOverflow) {
  if (curColumn < this._columnWidths.length - 1) {
    if (!isLastCharInBlock) {
      columnContent = this._removeTrailingEmptyLine(columnContent);
    }
    break;
  } else {
    this._overflow++;
  }
}
```

### 7.5 무한 루프 방지

문자가 모든 파트 폭보다 넓으면, 해당 문자를 새 라인의 첫 번째 파트에 강제로 배치하고 재시도 루프를 빠져나간다.

```ts
if (currentPartIdx >= partWidths.length) {
  const maxPartWidth = partWidths.length > 0 ? Math.max(...partWidths) : 0;
  if (charWidth > maxPartWidth + 1e-6) {
    columnContent[columnContent.length - 1].parts[0].content.push(char);
    break;
  }
  // ... 기존 재시도 로직
}
```

이 guard는 컬럼 폭보다 넓은 문자(드문 경우)가 있을 때 무한 루프를 방지한다.

### 7.6 빈 마지막 줄 제거

`_removeTrailingEmptyLine()`은 마지막 줄의 모든 파트가 비어 있으면 해당 줄을 제거한다.

```ts
private _removeTrailingEmptyLine(columnContent: TextLineData[]): TextLineData[] {
  if (columnContent.length > 0 && columnContent[columnContent.length - 1].parts.every(p => p.content.length === 0)) {
    return columnContent.slice(0, columnContent.length - 1);
  }
  return columnContent;
}
```

---

## 8. 오버랩 rect 캐시 (`_overlayRectsMm`)

### 8.1 목적

한 번의 렌더링 사이클 내에서 동일한 오버랩 요소의 mm rect를 반복 계산하지 않도록 캐싱한다. `getBoundingClientRect()`를 사용하지 않고 모델 기반 mm 좌표(`absLeft`/`absTop`/`absWidth`/`absHeight`)를 사용한다.

### 8.2 생명 주기

```mermaid
flowchart LR
    A[_initStructureAndMeasureColumns] -->|_overlayRectsMm = null| B[_layoutTextIntoColumns]
    B -->|_overlayRectsMm = null| C[_detectTextWrapWithCache 첫 호출]
    C -->|Map 생성| D[이후 _detectTextWrapWithCache 호출]
    D -->|Map.get(el)| E[재사용]
    E -->|다음 렌더링 사이클| A
```

### 8.3 동작

```ts
private _overlayRectsMm: Map<LayoutFrameElement, MmRect> | null = null;
```

```ts
if (this._overlayRectsMm === null) {
  this._overlayRectsMm = new Map();
  for (const el of textWrapEls) {
    this._overlayRectsMm.set(el, {
      left: el.absLeft,
      right: el.absLeft + el.absWidth,
      top: el.absTop,
      bottom: el.absTop + el.absHeight,
      width: el.absWidth,
      height: el.absHeight,
    });
  }
}
```

`_detectTextWrapWithCache()`가 처음 호출될 때 모든 오버랩 요소의 mm rect를 계산해 `Map`에 저장한다. 이후 호출에서는 `this._overlayRectsMm.get(el)`로 재사용한다.

---

## 9. 데이터 구조

### 9.1 `TextFrameEngineData`

```ts
type TextFrameEngineData = {
  content: string | (string | TextInlineData)[];
  column: number | number[];
  gap: number | number[];
  paragraphStyle: ParagraphStyle;
  textStyle: TextStyle;
  inheritStyle: InheritStyle;
  overlayEngines: ImageEngine[];
  parentAbsRect: AbsRect;
  resources: EngineResources;
};
```

### 9.2 `TextLineData`

```ts
export type TextLineData = {
  firstOfBlock?: boolean;
  firstOfText?: boolean;
  endOfBlock?: boolean;
  endOfText?: boolean;
  parts: TextPartData[];
  maxFontSize?: number;   // 이 줄의 최대 폰트 크기 (mm) — 인라인 fontSize 오버라이드 포함 최대값
  lineHeight?: number;    // 이 줄의 높이 (mm) — computeLineHeightMm(lineGap, lineGapMode, maxFontSize)
};
```

`firstOfBlock`/`endOfBlock`은 독립 블록이 아니라 `\n`으로 구분되는 라인의 시작/끝을 표시하는 플래그이다. `firstOfBlock` 라인의 시작에 문단 indent가 적용된다.

`maxFontSize`/`lineHeight`는 레이아웃 후 `_computePerLineHeights()`가 채운다 — `lineGapMode`(`'ratio'`/`'fixed'`/`'fixed-min'`)에 따라 라인별 높이가 달라진다 (§15.x). 배치 중(레이아웃 과정)에는 아직 채워지지 않는다.

플래그 조합:

| firstOfBlock | endOfBlock | firstOfText | endOfText | 의미 |
| :---: | :---: | :---: | :---: | ------ |
| ✓ | ✓ | ✓ | ✓ | 전체 텍스트가 한 줄 |
| ✓ | | ✓ | | 첫 라인 (`\n` 이전 구간의 시작) |
| | ✓ | | | `\n` 앞 라인의 끝 |
| ✓ | | | | `\n` 다음 라인의 시작 (문단 첫 줄 들여쓰기·앞 여백 적용) |
| | | | ✓ | 전체 텍스트의 마지막 줄 |

### 9.3 `TextPartData`

```ts
export type TextPartData = {
  content: string[];     // 글자 배열
  left: number;          // mm 단위 좌측 여백
  width: number;         // mm 단위 폭
  charOffsets?: number[]; // 각 글자의 파트 내 x 오프셋 (mm, 정렬 반영)
  inlineStyles?: (TextInlineStyle | undefined)[]; // 글자별 인라인 스타일 (content와 평행한 배열)
  hangs?: ('start' | 'end' | undefined)[]; // 걸침 글자 마킹 (content와 평행한 raw 인덱스 배열 — §23.4)
  decorationRects?: TextDecorationRect[];  // 밑줄/취소선 rect (파트 로컬 mm — §25.2)
};
```

`inlineStyles`는 `content` 배열과 평행한 글자별 인라인 스타일 배열이다. 런(`TextInlineData`)이 라인을 가로지르며 흐르기 때문에 한 파트 안의 글자마다 서로 다른 런의 스타일이 적용될 수 있다. `undefined` 요소는 해당 글자에 인라인 스타일이 없음(문단 기본 스타일 사용)을 의미한다.

`charOffsets`는 `_layoutTextIntoColumns()` 이후 `_computeCharOffsets()` 후처리 패스가 산출한다.
`content[i]`의 좌측 끝 x 좌표(파트 기준)가 `charOffsets[i]`에 저장된다.
이 값은 `textAlign`(`left`/`right`/`center`/`justify`)에 따른 정렬 후 위치로,
flexbox `justify-content`에 의존하지 않고 렌더링 시 글자 위치를 결정론적으로 결정한다.

공식 (여기서 `Σ charWidth[0..i-1]`는 `_stripSpaces`로 선행/후행 공백이 제거된
스트리핑된 글자들의 누적 폭):

- `left`:    `offset[i] = Σ charWidth[0..i-1]`
- `right`:   `offset[i] = (partWidth - Σ charWidth) + Σ charWidth[0..i-1]`
- `center`:  `offset[i] = (partWidth - Σ charWidth) / 2 + Σ charWidth[0..i-1]`
- `justify`: 첫 글자는 0, 마지막 글자는 `partWidth - lastCharWidth`,
  중간 간격 `(partWidth - Σ charWidth) / (n - 1)` 균등 분배.
  마지막 줄(`endOfBlock`) 또는 글자 1개 → `left`와 동일.

글자 폭은 `getCharWidths(char, inlineStyle).swidth`를 사용하며, 여기에는 장평(`widthRatio`)과
`letterSpacing`이 이미 포함되어 있다 (모두 per-run 오버라이드 값 — 미정의 시 문단 effective).
따라서 `charOffsets` 산출 시 이들을 별도로 더하지 않는다.

`undefined`인 경우 레거시 호환 — `LayoutColumnElement.renderText()`는
기존 flexbox `justify-content` 경로로 폴백한다.

**스트리핑 동기화**: `LayoutColumnElement.renderText()`가 `_stripSpaces()`로
렌더링하지 않는 선행/후행 공백을 제거한다. `charOffsets`는 이 스트리핑과
동일한 범위만 산출한다(스트리핑된 공백은 offset 배열에서 제외).
그렇지 않으면 `right`/`center`/`justify`의 `partWidth - totalWidth` 계산이
브라우저 flexbox(스트리핑된 flex item만 배치)와 불일치한다.

### 9.4 `TextWrapParts`

```ts
export type TextWrapParts = { x1: number; x2: number; };
```

픽셀 단위의 겹침 구간이다.

### 9.5 `FreeRegion`

```ts
type FreeRegion = { start: number; end: number };
```

`_computeFreeRegions()`의 반환 타입. 픽셀 단위이다.

---

## 10. DOM 구조 계층

### 10.1 전체 트리

문단 렌더는 **canvas가 기본**이며, 편집 표면도 renderMode를 따른다 — canvas 문단은 포커스(편집) 상태에서도 canvas로 유지된다 (§28.1 렌더 모드 = 편집 표면 통합 계약). 히트 레이어는 렌더 모드와 무관하게 shadow root에 **상시 존재**한다 (EDITING_TEXT.md §5.0).

```text
<x-layout-page>
  └── <x-layout-frame>
        └── <x-layout-text-frame>
              ├── #shadow-root
              │     ├── <style>
              │     ├── <div data-interaction-layer>   ← 히트 레이어 (상시, pointer-events: auto, inset: -1px)
              │     └── (light DOM 표면은 아래 렌더 모드별로 스왑)
              ├── <x-layout-canvas>                    ← canvas 모드 (기본, 비-포커스)
              │     └── (drawList → canvas 1장 + a11y 히든 텍스트)
              └── <x-layout-column>                    ← DOM 모드 (포커스 문단 or renderMode='dom')
                    ├── #shadow-root
                    │     └── <style>
                    └── <div>           (line)
                          └── <div>     (part)
                                └── <span>  (char)
```

### 10.2 ASCII 다이어그램

```text
┌─────────────────────────────────────────┐
│      <x-layout-text-frame>               │
│  ┌─────────────────────────────────┐    │
│  │  #shadow-root                   │    │
│  │  [data-interaction-layer]       │    │  ← 히트 레이어 (편집 히트 단일 소유)
│  │                                 │    │
│  │  ┌─────────────────────────┐    │    │
│  │  │ <x-layout-column>       │    │    │
│  │  │  (실제 렌더링)           │    │    │
│  │  │  ┌─────┐ ┌─────┐ ┌────┐ │    │    │
│  │  │  │line │ │line │ │line│ │    │    │
│  │  │  │ ┌─┐ │ │ ┌─┐ │ │ ┌┐ │ │    │    │
│  │  │  │ │p│ │ │ │p│ │ │ │p│ │ │    │    │
│  │  │  │ │┌┐│ │ │ │┌┐│ │ │ └┘ │ │    │    │
│  │  │  │ ││c││ │ │ ││c││ │ │    │ │    │    │
│  │  │  │ │└┘│ │ │ │└┘│ │ │    │ │    │    │
│  │  │  └─────┘ └─────┘ └────┘ │    │    │
│  │  └─────────────────────────┘    │    │
│  └─────────────────────────────────┘    │
└─────────────────────────────────────────┘

legend:
  line = <div>  (flex row)
  p    = <div>  (part, inline-flex)
  c    = <span> (char, inline-block)
```

canvas 모드에서는 `<x-layout-column>` 트리 전체가 `<x-layout-canvas>` 1개로 교체된다 — line/part/span 노드가 존재하지 않고, 드로잉 명령(`drawList`)이 canvas에 페인트된다. 커서·선택·textarea·히트 레이어는 shadow root 소유라 렌더 모드 스왑과 무관하다.

---

## 11. 스타일 생성

### 11.1 `genColumnStyle(idx)`

컬럼의 absolute positioning 스타일을 생성한다.

```ts
public genColumnStyle(idx: number): Partial<CSSStyleDeclaration>
```

주요 계산:

- `left`: 이전 컬럼들의 너비 + 간격 합
- `width`, `minWidth`, `maxWidth`: `columnWidths[idx]`
- `height`, `minHeight`, `maxHeight`: `inheritStyle.parentHeight`
- `display: 'block'`, `overflow: 'hidden'`: 라인 절대 위치 기반 컨테이너 (flexbox 정렬 미사용)

> **엔진 우선 원칙 — verticalAlign은 엔진 좌표 기반**: 라인의 수직 정렬은 브라우저 flexbox에 위임하지 않는다. 엔진이 각 라인의 절대 y 좌표(`alignOffsetMm + lineIndex × lineHeight`)를 산출하고, `genLineStyle()`이 `position: absolute` + `top`으로 DOM에 전달한다. `buildTextFramePrintPostData`, `getCharRect`, `getOffsetFromPoint` 모두 동일한 `_computeAlignOffsetMm()` 헬퍼를 사용한다.

### 11.2 `genLineStyle(columnIndex?, lineIndex?)`

줄(line) 요소의 스타일을 생성한다.

```ts
public genLineStyle(columnIndex?: number, lineIndex?: number): Partial<CSSStyleDeclaration>
```

- `display: 'flex'`, `flexDirection: 'row'`, `flexWrap: 'nowrap'`, `flexShrink: '0'`
- `height`: `_lineHeight` mm (문단 기본 `textStyle.fontSize` × lineGap으로 고정)
- `columnIndex` + `lineIndex`가 전달되면 `position: 'absolute'` + `top: ${alignOffsetMm + lineIndex × lineHeight}mm` 적용. 엔진이 라인의 절대 y 좌표를 산출하고 DOM은 좌표에 라인을 배치한다. `buildTextFramePrintPostData`의 `lineTopMm` 계산과 동일하다.

> **좌표 공간 계약 (반환값)**: `genLineStyle().top`은 **문단 로컬 mm**다 (`alignOffsetMm + 누적 lineHeight` — `parentAbsRect.absTop` 미포함). DOM에 그대로 배치하는 게터이므로 원점 차감이 필요 없다. 반면 `getCharRect().top`은 **지면 절대 mm**다 (`absTop` 포함 — 인쇄/오버랩 좌표계). 두 게터의 공간이 다르므로 소비처는 공간을 구분해야 한다 — 커서 폴백(mapper `_getLineRectFromEngine`)이 `genLineStyle().top`에서 absTop을 감산하면 absTop>0 문단에서 커서가 문단 rect 위 음수 top에 배치된다 (결함 이력: 폴백이 `(styleTop − absTop) × ppm`으로 소비 — absTop=10mm에서 −37.8px. `verify-canvas-thread-editing.mjs` CT-2/CT-3가 잠근다). absTop 감산이 정당한 것은 지면 절대 게터(`getCharRect`/`getSelectionRects`/`getCompositionMarkerRects`)뿐이다.

### 11.3 `genPartStyle()`

파트(part) 요소의 스타일을 생성한다.

```ts
public genPartStyle(): Partial<CSSStyleDeclaration>
```

- `display: 'inline-flex'`, `flexDirection: 'row'`, `alignItems: 'baseline'`
- `textAlign` → `justify-content` 매핑
  - `'left'` → `flex-start`
  - `'right'` → `flex-end`
  - `'center'` → `center`
  - `'justify'` → `space-between`

인라인 런 스타일(fontFamily, fontSize, fontWeight, fontStyle, color, letterSpacing, widthRatio, spaceRatio)은 파트 수준이 아니라 글자 span 수준에서 적용된다 (`LayoutColumnElement._applyInlineOverrides()`와 `genCharStyle`/`genCharStyleFlat` 참조). `letterSpacing`/`widthRatio`/`spaceRatio`는 span의 `width`/`scale` 계산에 per-run 값으로 반영된다.

> **`charOffsets` 오버라이드**: `LayoutColumnElement._applyPartStyle()`는
> `part.charOffsets`가 정의되어 있으면 이 매핑을 무시하고 `justify-content: flex-start` +
> `position: relative; height: 100%`로 설정한다. 각 span은 `position: absolute; left`로
> 절대 좌표에 직접 배치된다 (§11.5 참조). `genPartStyle()` 자체는 레거시 호환을 위해
> 기존 매핑을 그대로 반환한다.

### 11.4 `genCharStyle(char, inlineStyle?)`

글자(char) 요소의 외부 span 스타일을 생성한다. 이중 span 구조에서 외부 span을 담당한다.

```ts
public genCharStyle = (char: string, inlineStyle?: TextInlineStyle, lineMaxFontSize?: number): Partial<CSSStyleDeclaration>
```

`inlineStyle`이 제공되면 `letterSpacing`/`widthRatio`/`spaceRatio`/`fontSize`의 런 오버라이드가 `width` 계산에 반영되고, 캐시 키도 per-run 값으로 구분된다.

외부 span과 내부 span의 이중 구조를 사용한다:

```html
<span data-source-offset="N" style="width: 3.2mm; overflow: hidden; display: inline-block;">
  <span data-char-inner style="scale: 1 1; display: inline-block;">
    한
  </span>
</span>
```

**외부 span** (`genCharStyle` 반환):
- `display: 'inline-block'`
- `width`: `${rawWidth × widthRatio + letterSpacing × fontSize}mm` (정확한 폭 고정 — widthRatio/letterSpacing 모두 per-run 오버라이드 반영)
- `overflow: 'hidden'` (glyph 넘침 방지)
- `textAlign`: `'center'`

> **`charOffsets` 경로 추가 속성**: `LayoutColumnElement._applySpanStyle()`가
> `charOffsetMm` 인자로 호출되면 **단일 span**에 `position: absolute; left: ${charOffsetMm}mm; top: 0`와
> `scale`/`transformOrigin`을 직접 적용하여 부모 파트 기준 절대 좌표로 배치한다 (§11.5 참조).
> outer/inner 중첩 span 대신 단일 span을 사용하여 DOM 노드 수를 절반으로 감소.
> 편집 모드에서도 charOffsets가 활성화되며, 임시 span(optimistic/IME 조합)은
> `_computeTempSpanLeft()`로 `left`를 동적 계산하여 absolute 배치한다.
> `charOffsetMm === undefined`이면 레거시 flexbox 경로(outer/inner 중첩 span)를 유지한다.

**내부 span** (`genCharInnerStyle` 반환):
- `display: 'inline-block'`
- `scale`: `${widthRatio * 0.88} 1` (glyph 모양 수평 축소 — 장평. 런 `widthRatio` 오버라이드가 있으면 per-run 값)
- `transformOrigin`: `'0 center'`

> **보정 계수 `0.88`**: opentype.js의 `advanceWidth`(레이아웃 폭, side bearing 포함)와 브라우저 실제 렌더링 glyph 너비(hinting/subpixel 등으로 약간 좁음) 간의 미세한 차이를 보정하는 경험적 값. 이 보정이 없으면 외부 span의 `width`보다 내부 glyph가 약간 넓게 렌더링되어 글자가 오버플로우하거나 인접 글자와 살짝 겹치는 현상이 발생한다. **절대 변경하거나 제거해서는 안 된다.** 제거 시 시각적 정렬이 깨진다.

### 11.5 `charOffsets` 기반 명시적 위치 지정 (`_computeCharOffsets`)

`_computeCharOffsets()`는 `_layoutTextIntoColumns()`와 `_applyLineBreakRules()` 이후에
실행되는 후처리 패스로, 각 파트의 글자별 x 오프셋(mm)을 `textAlign`에 따라 산출하여
`TextPartData.charOffsets`에 저장한다. 이를 통해 flexbox `justify-content`에 의존하지
않고 렌더링 시 글자 위치를 결정론적으로 결정한다.

#### 산출 공식

`_stripSpaces()`로 선행/후행 공백이 제거된 스트리핑된 글자들에 대해
`getCharWidths(char, inlineStyle).swidth`를 사용하여 각 글자의 폭을 구한다
(장평 `widthRatio`와 `letterSpacing`이 이미 포함된 값 — 런 오버라이드 포함).

여기서 `totalWidth = Σ charWidth[i]`, `remaining = max(0, partWidth - totalWidth)`일 때:

| 정렬 | 첫 글자 offset | i번째 글자 offset | 비고 |
|------|----------------|-------------------|------|
| `left`    | 0                          | `Σ charWidth[0..i-1]`                        | 기본 |
| `right`   | `remaining`                | `remaining + Σ charWidth[0..i-1]`            | 우측 정렬 |
| `center`  | `remaining / 2`            | `remaining / 2 + Σ charWidth[0..i-1]`        | 중앙 정렬 |
| `justify` | 0                          | `Σ charWidth[0..i-1] + gap * i`              | `gap = remaining / (n - 1)`, 양끝 정렬 |

`justify`의 경우 마지막 줄(`endOfBlock`)이거나 글자가 1개이면 `left`와 동일하게 처리한다
(CSS `space-between`의 마지막 줄 동작과 일치).

정렬은 문단 수준 `textAlign`만 사용한다. 인라인 런은 정렬을 오버라이드하지 않는다.

#### 렌더링 적용 (`LayoutColumnElement.renderText`)

`renderText()`는 각 span에 대해 계산된 절대 오프셋 `charOffsets[j]`를
`_applySpanStyle()`에 직접 전달한다. flexbox 자연 위치 연산을 거치지 않고
브라우저가 span을 지정 좌표에 직접 배치한다.

```
charOffsetMm = charOffsets[j]  // 절대 좌표 (delta 아님)
```

`_applySpanStyle()`은 `charOffsetMm !== undefined`이면 **단일 span**에 다음 스타일을 적용한다:

```css
display: inline-block;
scale: ${widthRatio * 0.88} 1;
transform-origin: 0 center;
position: absolute;
left: ${charOffsetMm}mm;
top: 0;
```

> **단일 span 구조**: charOffsets 경로에서는 outer/inner 중첩 span 대신 단일 span을
> 사용한다. absolute 배치이므로 outer의 `width`/`textAlign`이 의미 없고, 정렬은
> charOffsets가 직접 산출한다. inner의 `scale`/`transformOrigin`을 단일 span에 직접
> 적용(`genCharStyleFlat()`)하여 DOM 노드 수를 절반으로 감소시키고 querySelector/inner
> span 갱신 비용을 제거한다.

부모 part div는 `position: relative; height: 100%`로 설정되어 absolute 자식의
기준점이 되고, absolute 자식이 플로우에서 벗어나 part div가 높이를 잃지 않도록 보장한다.
`top: 0`은 수직 정렬을 부모 top 기준으로 고정한다 — 폰트 메트릭 기반 렌더링에서
span 높이는 `lineHeight`와 일치하므로 top=0이면 시각적으로 올바르다.

`data-char-offset` 데이터 속성에 절대 offset 값을 저장하여 diff 렌더링 시 변경 감지에 사용한다.

#### 레거시 호환

`charOffsets === undefined`이면(예: 외부에서 임의로 `TextPartData`를 생성한 경우)
`renderText()`는 기존 flexbox `justify-content` 경로로 폴백한다.
이 경로에서는 outer/inner 중첩 span 구조를 유지한다 — outer의 `width`/`textAlign`이
flexbox 정렬에 사용되고 inner의 `scale`이 glyph 축소를 담당한다.
`genPartStyle()`/`genCharStyle()` 자체는 기존 동작을 그대로 반환하므로,
`charOffsets` 경로를 사용하지 않는 기존 코드는 영향을 받지 않는다.

#### 편집 모드에서의 charOffsets

편집 모드(`editableText=true`)에서도 charOffsets가 활성화되어 단일 span + absolute 배치를 사용한다.
임시 span(optimistic, IME 조합)은 `columnContents`에 포함되지 않으므로, 삽입 시 기준 span의
`data-char-offset`과 `data-swidth`로부터 임시 span의 `left`를 동적 계산한다(`_computeTempSpanLeft()`).

| 삽입 케이스 | `left` 계산 |
|---|---|
| 기존 span 이전 (`atEndOfChar=false`) | 기존 span의 `data-char-offset` |
| 기존 span 이후 (`atEndOfChar=true`) | 기존 span의 `data-char-offset` + `data-swidth` |
| 파트 끝 (placement 없음) | 파트의 마지막 span `data-char-offset` + `data-swidth`, 또는 `0` |
| 라인 시작 (`\n` 다음) | `0` |

임시 span은 `data-temporary="true"` 속성으로 표시되며, 다음 `renderText()` 시작 시 모두 제거된 후
실제 `columnContents` 기반 span으로 교체된다.

#### headless 렌더링과의 일치성

이 경로의 핵심 가치는 **편집 화면 렌더링과 PDF 생성 시 계산이 동일하다는 보장**이다.
`charOffsets`가 산출한 mm 단위 오프셋은 ppm을 곱해 픽셀로 변환하면
브라우저 DOM 측정값(`getBoundingClientRect()`)과 정확히 일치한다 —
`position: absolute; left`를 사용하므로 flexbox float 연산 오차가 원천 제거된다.
따라서 후처리 시스템이 동일한 `PrintPostDataChar.rect`를 산출할 수 있다.

`PrintPostDataChar`는 다음 필드를 포함한다:
- `rect`: 글자별 위치·크기 (mm). 높이는 항상 `lineHeight`(고정)
- `fontFamily`: `inlineStyle → textStyle → inheritStyle` 폴백 체인으로 해결 (글자별)
- `fontSize`, `fontWeight`, `fontStyle`: `inlineStyle → textStyle → inheritStyle → default` 폴백 (글자별)
- `widthRatio`: `inlineStyle → textStyle → inheritStyle → DEFAULT_WIDTH_RATIO` (글자별 — 런 오버라이드 가능)
- `letterSpacing`: `inlineStyle → textStyle → inheritStyle → DEFAULT_LETTER_SPACING` (em 단위, 글자별 — 런 오버라이드 가능)
- `spaceRatio`: `inlineStyle → textStyle → inheritStyle → DEFAULT_SPACE_RATIO` (em 단위, 글자별 — 런 오버라이드 가능)
- `color`: `inlineStyle → textStyle → inheritStyle` 폴백 후 CMYK 변환 (글자별). 모두 undefined면 K100 검정 `{ c:0, m:0, y:0, k:255 }`

`width`와 `scale`은 분리되어 작동한다:
- 외부 span의 `width`는 `_charWidthMm(char, inlineStyle)`으로 측정한 원본 폭에 장평을 곱해 정확히 고정한다. 측정값과 DOM 렌더링이 결정론적으로 일치하며, 마지막 글자가 틀을 넘어가는 현상을 방지한다.
- 내부 span의 `scale`은 glyph 모양을 수평으로 `wr × 0.88`배 축소한다. 시각적 장평 효과. `wr`은 런 `widthRatio` 오버라이드가 있으면 per-run 값이다.
- 공백은 `fontSize × spaceRatio`로 고정한다 (폰트 메트릭 무시, per-run spaceRatio 오버라이드 반영).
- 문자별 LRU 캐시(`_charOuterStyleCache`, 키 `${char}|${widthRatio}|${letterSpacing}|${spaceRatio}|${fontSize}|${lineMaxFontSize}|${fontName}` — per-run 오버라이드 값 기준, 용량 5000)로 재계산을 생략한다. LRU eviction 정책을 사용한다 — 용량 초과 시 전체 clear()가 아니라 최소 사용 항목부터 제거되어 대형 문서에서 성능 급감(cliff)이 발생하지 않는다. 자세한 내용은 `docs/PERFORMANCE.md` 참조.

---

## 12. 측정 단위

### 12.1 mm와 px의 관계

- 모든 레이아웃 크기는 **mm** 단위이다.
- DOM 요소의 `getBoundingClientRect()`는 **px** 단위이므로, ppm으로 나누어 mm로 변환한다.
- `ppm`(pixels-per-mm) = px / mm

### 12.2 ppm 측정

```ts
const ppm = vColumnEl.getBoundingClientRect().width / this._columnWidths[curColumn];
```

가상 컬럼의 실제 렌더링 너비(px)를 컬럼 너비(mm)로 나누어 구한다.

### 12.3 단위 변환 예시

| mm 값 | ppm | px 값 |
| ------- | ----- | ------- |
| 50 mm | 3.78 | 189 px |
| 30 mm | 3.78 | 113.4 px |
| 100 mm | 3.78 | 378 px |

### 12.4 데이터 단위

- `TextPartData.left`, `TextPartData.width`: **mm**
- `FreeRegion.start`, `FreeRegion.end`: **mm**
- `TextWrapParts.x1`, `TextWrapParts.x2`: **mm** (`computeTextWrapSizeMm()` 반환값. 라인 좌측 기준 상대 좌표)
- DOM 파트 요소의 `width`, `marginLeft`: **mm** (CSS `Nmm` 형식)
- `_charWidthMm()` 반환값: **mm**
- `_layoutTextIntoColumns()` 내 `partWidths`, `cumulativeWidths`, `charWidth`, `letterSpacingMm`: **mm**

### 12.5 scale 무관성

텍스트 래핑 계산의 모든 산술은 mm 단위로 수행된다. mm는 CSS `transform: scale(s)`의 영향을 받지 않는 절대 단위이므로, scale이 변경되어도 줄바꿈 결과(줄당 문자 수, 컬럼당 줄 수)가 동일하게 보장된다. 폰트 메트릭 기반 문자 폭 측정(`glyph.advanceWidth / unitsPerEm * fontSize`)은 ppm 변환을 거치지 않으므로 환경에 완전히 무관하며, DOM에서 px로 측정한 값은 ppm으로 나누어 mm로 변환한다. 따라서 scale에 무관한 결과를 보장한다.

#### 12.5.1 `getBoundingClientRect()` 정규화

CSS `transform: scale(s)`가 적용된 환경에서 `getBoundingClientRect()`는 scale이 곱해진 viewport 픽셀을 반환한다. 서브픽셀 렌더링 정밀도는 scale에 비례하므로(예: scale=0.5면 반픽셀 단위, scale=2면 2배 정밀도), scale마다 측정값이 미세하게 달라져 텍스트 배치가 어긋나는 원인이 된다.

이를 방지하기 위해 모든 `getBoundingClientRect()` 결과는 `EditManager.scale`로 나누어 **scale=1 기준 픽셀 좌표**로 정규화한 뒤 사용한다. 정규화는 다음 경로에 적용된다:

1. **ppm 측정** (`_initStructureAndMeasureColumns`): 가상 컬럼의 렌더링 폭을 scale로 나누어 ppm을 계산한다. 폰트 메트릭 기반 `_charWidthMm()`은 ppm에 무관하게 동일한 mm 값을 반환하므로, 오버랩이 없는 라인의 글자 배치도 일관된다.
2. **오버랩 rect 캐시** (`_detectTextWrapWithCache`): 오버랩 요소의 mm rect(`absLeft`/`absTop`/`absWidth`/`absHeight`)를 사용한다. 이 값들은 모델 기반 mm 좌표이므로 `getBoundingClientRect()`를 호출하지 않으며, scale에 무관하게 동일한 겹침 판정 결과를 보장한다. `computeTextWrapSizeMm()`도 mm 좌표계에서 직접 동작하므로 canvas 픽셀 매핑만 `PageEngine.ppm`을 통해 수행된다.

`TextFrameEngine.scale` 프로퍼티를 통해 scale 값을 받으며, `LayoutTextFrameElement.render()`가 `layoutDocEl.editManager.scale`을 읽어 `model.scale`에 설정한 후 `layoutStructure()`/`layoutText()`를 호출한다. `EditManager.setScale()`은 모든 textFrame의 `markStructureChangedAndRender()`를 호출하므로, scale 변경 시 자동으로 재렌더링되어 새 scale이 반영된다.

---

## 13. 공개 API 참조

### 13.1 정적 메서드

| 메서드 | 설명 |
|--------|------|
| `TextFrameEngine.create(...)` | 팩토리 메서드. `new` 대신 사용 |

### 13.2 공개 메서드

| 메서드 | 반환 타입 | 설명 |
| -------- | ----------- | ------ |
| `layoutText()` | `void` | 전체 텍스트 래핑 수행. `_columnContents` 생성 |
| `layoutStructure()` | `void` | 컬럼 폭, 간격, ppm 등 구조 데이터 측정 및 캐싱 |
| `resetIncrementalState()` | `void` | 증분 렌더링 상태 초기화. 센티넬 리셋 + 4종 캐시 무효화 (§4.1) |
| `preserveRenderShapeAcrossReset()` | `void` | 다음 `resetIncrementalState()`가 라인 수/오버플로우 센티넬을 보존하도록 예약 (textAlign-only 변경 등 래핑 무영향 스타일 변경의 diff 렌더링 유지 — PERFORMANCE.md §3.16) |
| `genColumnStyle(idx)` | `Partial<CSSStyleDeclaration>` | 컬럼 absolute positioning 스타일 |
| `genLineStyle(...)` | `Partial<CSSStyleDeclaration>` | 줄(line) 스타일 |
| `genPartStyle(...)` | `Partial<CSSStyleDeclaration>` | 파트(part) 스타일 |
| `genCharStyle(char, inlineStyle?, lineMaxFontSize?)` | `Partial<CSSStyleDeclaration>` | 글자(char) 외부 span 스타일 |
| `genCharInnerStyle(inlineStyle?)` | `Partial<CSSStyleDeclaration>` | 글자 내부 span 스타일 (`scale: ${widthRatio * 0.88} 1`) |
| `genCharStyleFlat(char, inlineStyle?, lineMaxFontSize?)` | `Partial<CSSStyleDeclaration>` | charOffsets 경로 단일 span용 통합 스타일 (outer+inner 병합) |
| `genCharStyleFlatCss(char, inlineStyle?, lineMaxFontSize?)` | `string` | `genCharStyleFlat`의 CSS 문자열 직렬화 (직렬화 캐시 `_genCharStyleFlatCssCache` LRU 5000) |
| `getCachedCharFlatStyleTop(...)` | `string` | `genCharStyleFlatCss`와 동일 키로 직렬화 시점의 `top` 값 반환 (캐시 공유 — 먼저 `genCharStyleFlatCss` 호출 필수) |
| `getCharWidths(char, inlineStyle?)` | `{ rawWidth, swidth, widthRatio }` | 글자 폭 3종 (raw = 원본 메트릭, swidth = 배치 소비 폭) |
| `getCharRect(sourceOffset)` | `MmRect \| null` | 오프셋의 글자 rect (mm — §13.5 쿼리 API) |
| `getOffsetFromPoint(xMm, yMm)` | `CursorPosition \| null` | mm 좌표 히트테스트 |
| `getSelectionRects(start, end)` | `MmRect[]` | 선택 영역 rect 배열 (mm) |
| `getCursorPlacement(sourceOffset, preferLineEnd?)` | `CursorPlacement \| null` | 커서 배치 정보 (bias 소유 리졸버 연계) |
| `updateOverlayContext(overlayEngines, parentAbsRect, inheritStyle)` | `void` | 오버랩 문맥만 경량 갱신 — `_layoutCache` 보존 (PERFORMANCE.md §3.12) |
| `updateThreadContext(ctx)` | `void` | 스레드 프레임 문맥 주입 (`contentFrom`/`isThreadtextFrame`/`threadTail`) |
| `refreshStoryReference(value)` | `void` | 스토리 참조 신선화 (스레딩 전용 — dirty/캐시 불변) |

### 13.3 세터

| 세터 | 타입 | 설명 |
| ------ | ------ | ------ |
| `data` | `TextFrameEngineData` | 모델 전체 데이터 설정. 컬럼, 스타일, 콘텐츠 갱신. `_initLayoutMetrics()` 호출 |
| `inheritStyle` | `InheritStyle` | 상속 스타일 설정. `_initLayoutMetrics()` 호출 |
| `textContent` | `string \| (string \| TextInlineData)[]` | 텍스트 콘텐츠 갱신. 래핑은 호출자가 직접 실행 |

### 13.4 게터/세터 (scale)

| 멤버 | 타입 | 설명 |
| ------ | ----------- | ------ |
| `scale` (get) | `number` | 현재 화면 배율. `getBoundingClientRect()` 결과를 scale=1 기준으로 정규화하는 데 사용 |
| `scale` (set) | `number` | 화면 배율 설정. `layoutStructure()`/`layoutText()` 호출 전에 설정해야 scale 무관한 래핑이 보장됨. 0 이하이면 1로 취급 |

### 13.5 게터

| 게터 | 반환 타입 | 설명 |
| ------ | ----------- | ------ |
| `contents` | `TextInlineData[][]` | 라인 × 런 배열 (`\n`으로 분리된 라인별 런 시퀀스) |
| `plainText` | `string` | 전체 평문 (런 구조 평탄화 — 참조 단위 캐시 `_PLAIN_TEXT_BY_REF`) |
| `inheritStyle` | `InheritStyle` | 상속 스타일 |
| `textStyle` | `TextStyle` | 단락 수준 텍스트 스타일 |
| `paragraphStyle` | `ParagraphStyle` | 단락 레이아웃 스타일 |
| `columnCount` | `number` | 컬럼 수 |
| `columnContents` | `TextLineData[][]` | 컬럼별 줄 데이터. 컬럼 요소가 렌더링에 사용 |
| `gaps` | `number[]` | 컬럼 간 간격(mm) 배열 |
| `baseLineHeight` | `number` | 기본 라인 높이(mm) — `_lineHeight`의 공개 게터 (문단 기본 fontSize × lineGap) |
| `fontSize` | `number` | 폰트 크기(mm). `textStyle.fontSize` → `inheritStyle.fontSize` → `DEFAULT_FONT_SIZE` 순서. 마지막 라인 높이 규칙에서 사용 |
| `overflow` | `number` | 오버플로우된 문자 수 (마지막 컬럼에서만 집계) |
| `hasOverflow` | `boolean` | 오버플로우 발생 여부 (`overflow > 0`) |
| `totalChars` | `number` | 입력된 텍스트의 총 문자 수 (`\n` 제외) |
| `visibleChars` | `number` | 컬럼 영역 내 visible 문자 수. 오버플로우 라인의 문자 제외. visible 판정은 `effectiveColumnHeight = parentHeight + (lineHeight - fontSize)` 기준. **`_cursorLineWalk()` 단일 walk의 `visibleCount`를 반환** — `maxVisibleCursorOffset`/`cursorLineRanges`와 동일 순회 (구조적 분기 불가) |
| `maxVisibleCursorOffset` | `number` | 커서가 위치할 수 있는 마지막 source 오프셋 — **마지막 컬럼의** 첫 오버플로 라인 직전 경계. 비-마지막 컬럼의 overflow 라인은 콘텐츠가 다음 컬럼에서 보이는 컬럼 전환 phantom이므로 경계 채택에서 제외한다 (블록 경계가 컬럼 마지막 라인과 일치할 때 남던 빈 placeholder가 경계로 오판되면 ArrowRight가 다음 컬럼 진입을 차단·개행 위치로 역행 — `_layoutColumnsPass`는 전환 시 placeholder를 제거한다). `_cursorLineWalk()` 단일 walk가 산출 (mapper offset walk와 동일 누적: 파트 content 길이, endOfBlock 뒤 `\n`). 오버플로 없음/배치 전/부모 높이 미설정이면 `-1`. 편집 커서 화살표·End 이동의 클램프 경계로 소비 (`docs/EDITING_TEXT.md` §오버플로 라인 커서 클램프). 스레드 프레임은 프레임 경계 이관이 커서 이동을 소유하므로 소비하지 않는다 |
| `cursorLineRanges` | `CursorLineRange[][]` | 라인별 source offset 경계 — **라인 경계의 단일 소스** (`docs/ENGINE.md` §2.5 참조). `[columnIndex][lineIndex]` = `{ startOffset, endOffset, firstVisible, lastVisible, endOfBlock, consumedNewline? }`. `consumedNewline`은 레이아웃 확정 시점에 이 라인이 실제 `\n` 문자를 소비했는지 여부(§33 — stale `plainText` 의존 제거). `TextEditCoordinateMapper`가 라인 소속 판정·커서 내비게이션에 소비 |
| `cursorLineCount` | `number` | 전체 라인 수 — `cursorLineRanges` walk에서 산출 |
| `widthRatio` | `number` | 장평 비율 |
| `spaceRatio` | `number` | 공백 너비 비율 (em 단위). 기본값: 0.5 |
| `columnWidths` | `number[]` | 컬럼별 너비(mm) 배열 |
| `textContent` | `string \| (string \| TextInlineData)[]` | 현재 입력 콘텐츠 |
| `previousLineCount` | `number` | 이전 렌더링 사이클의 총 줄 수 |
| `previousOverflow` | `number` | 이전 렌더링 사이클의 오버플로우 문자 수 |
| `hasLayoutCache` | `boolean` | Skeleton 캐시 생존 여부 — StoryEngine 스킵 판정의 배치 입력 불변 증명 (§26.8) |
| `hasPendingChanges` | `boolean` | dirty 여부 (`_dirty`) — 텍스트 갱신 후 `layoutText()` 미호출 상태 |
| `drawList` | `TextFrameDrawList` | canvas 드로잉 명령 목록 (mm 단위 단일 소스 — §28.2). 해시 게이트 캐시 |
| `overflowContentFrom` | `number` | tail 시작 story plain 오프셋 (tail 없으면 -1) |
| `overflowContent` | `(string \| TextInlineData)[]` | tail 콘텐츠 (런 경계 보존) |
| `isThreadtextFrame` / `isThreadTail` | `boolean` | 스레드 프레임/tail 여부 |
| `contentFrom` | `number` | 배치 시작 plain 오프셋 (0 = 전체 배치) |
| `caretHint` | `number \| undefined` | prefix 캐시 힌트 (§3.14 — PERFORMANCE.md) |

---

## 14. 비공개 메서드 참조

| 메서드 | 설명 |
| -------- | ------ |
| `_initLayoutMetrics()` | 레이아웃 상태 초기화. `_lineHeight` 계산, `_columnContents`/`_overflow` 리셋 |
| `_initStructureAndMeasureColumns()` | 구조 측정 진입점 (컬럼 폭/간격은 `data` setter가 `_columnWidths`/`_gaps`로 설정) |
| `_parseContents()` | 입력 콘텐츠를 `\n` 단위로 분리하여 `_contents` 생성. R-T3 정적 공유 캐시(`_PARSED_CONTENTS_BY_REF`)로 체인 프레임 간 파싱 공유 |
| `_layoutTextIntoColumns()` | 메인 래핑 메서드. 라인 생성, 오버랩 적용, 글자 배치를 한 번에 수행. 종료 시 `_applyHangingPunctuation()` → `_applyLineBreakRules()` → `_computeCharOffsets()` 순서로 후처리 호출 |
| `_layoutColumnsPass()` | 컬럼 배치 본체 (charLoop + 워드 래핑 eager lookahead + 밀어내기) |
| `_createLineWithParts(...)` | 라인 rect(mm) 구성 + 오버랩 감지 + 파트/데이터 생성 (DOM-free — 라인 요소는 `LayoutColumnElement`가 생성) |
| `_computeFreeRegions(lineWidth, textWrapParts)` | 오버랩 영역의 여집합으로 자유 영역 계산 (`paragraph-overlap.ts` 위임) |
| `_detectTextWrapWithCache(lineRectMm)` | 오버랩 요소와의 겹침 계산. COVER/PART 판정. `_overlayRectsMm` 캐시 사용 |
| `_charWidthMm(char, inlineStyle?)` | 폰트 메트릭(`glyph.advanceWidth / unitsPerEm * fontSize`)으로 문자 폭을 mm로 직접 계산. 실측 폭 무보정(하한 클램프 없음), 폰트 조회 실패 시에만 `minWidthMm` 폴백. `Math.round()` 없음 |
| `_charWidthMmFromFont(char, inlineStyle?, fontSize)` | `FontLoader.getParsedFont()`로 폰트 객체 조회 후 글리프 advance width 계산. 폰트/글리프 누락 시 `null`. cmap 미등록 문자는 `.notdef` advance 폭, 0/비정상 시에만 `null` 폴백 (§6.4) |
| `_charConsumedWidthMm(char, inlineStyle?)` | 배치 소비 폭 (raw × per-run widthRatio + per-run letterSpacing, 탭 0) — 게이트 판정과 배치의 부동소수점 일치 보장 |
| `_removeTrailingEmptyLine(columnContent)` | 빈 파트만 있는 마지막 줄 제거 |
| `_applyHangingPunctuation()` | 걸침표(행말/행두) 후처리. 금칙 패스 직전에 실행되며, 교정한 페어 키 집합을 반환한다 (§23 참조). 본체는 `src/engine/paragraph-hanging.ts`의 `applyHangingPass` 모듈 함수 |
| `_applyLineBreakRules()` | 한글 조판 금칙문자(행두/행말 금지) 후처리. 인접 줄 경계의 금칙 위반 교정. 걸침 패스가 교정한 페어는 `skipPairs`로 스킵한다 (§22 참조) |
| `_computeCharOffsets()` | 각 파트의 글자별 x 오프셋(mm)을 `textAlign`에 따라 산출. `_applyLineBreakRules()` 이후에 호출되어 `TextPartData.charOffsets`를 채움. flexbox `justify-content`에 의존하지 않고 렌더링 시 글자 위치를 결정론적으로 결정 (§9.3 참조) |
| `_computePerLineHeights()` | 라인별 `maxFontSize`/`lineHeight` 산출 (`lineGapMode` 반영) |
| `_computeDecorations()` | 밑줄/취소선 rect 산출 후처리 패스 (§25.2) |
| `_cursorLineWalk()` | 라인 경계 단일 walk — `cursorLineRanges`/`visibleChars`/`maxVisibleCursorOffset`의 공통 근원 (`_cursorLineWalkCache` 1회성) |
| `_computeLayoutInputHash()` | Skeleton/drawList 공용 입력 해시 (PERFORMANCE.md §3.12) |
| `_computePrefixHash()` | prefix 캐시 해시 (`computePrefixHashKey` — `paragraph-hash.ts` 단일 소스) |

---

## 15. 상수 및 기본값

`src/constants/defaults.ts`에서 정의된 상수:

| 상수 | 값 | 설명 |
| ------ | ----- | ------ |
| `DEFAULT_FONT_SIZE` | `4` | 기본 글자 크기 (mm) |
| `DEFAULT_LINE_GAP` | `1.25` | 기본 행간 배율 (ratio 모드) |
| `DEFAULT_LINE_GAP_MODE` | `'ratio'` | 기본 행간 모드 (기존 동작과 byte-identical) |
| `DEFAULT_FONT_STYLE` | `'normal'` | 기본 폰트 스타일 |
| `DEFAULT_FONT_WEIGHT` | `400` | 기본 폰트 굵기 |
| `DEFAULT_PPM` | `96 / 25.4` | 기본 pixels-per-mm |
| `DEFAULT_IMAGE_DPI` | `72` | 기본 이미지 DPI |
| `DEFAULT_SPACE_RATIO` | `0.5` | 기본 공백 너비 비율 (em) |

`_lineHeight` 계산 — `computeLineHeightMm()`(`src/engine/line-height.ts`) 단일 소스:

```ts
const fontSize = this.textStyle?.fontSize || this.inheritStyle?.fontSize || DEFAULT_FONT_SIZE;
const lineGap = this.paragraphStyle?.lineGap || this.inheritStyle?.lineGap || DEFAULT_LINE_GAP;
const lineGapMode = this.paragraphStyle?.lineGapMode ?? this.inheritStyle?.lineGapMode ?? DEFAULT_LINE_GAP_MODE;
this._lineHeight = computeLineHeightMm(lineGap, lineGapMode, fontSize);
```

### 15.x 행간 고정값 모드 (`ParagraphStyle.lineGapMode`)

`lineGapMode`는 `lineGap`의 해석을 제어하는 문단 스타일(비인라인 필드)이다:

| mode | lineGap 해석 | lineHeight 공식 | 용도 |
|------|------------|----------------|------|
| `'ratio'` (기본) | fontSize 배율 | `maxFontSize × lineGap` | 기존 동작 (byte-identical) |
| `'fixed'` | 고정 mm | `lineGap` (fontSize 무시) | InDesign 고정 행간 |
| `'fixed-min'` | 최소 보장 mm | `max(lineGap, maxFontSize)` | 최소 행간 + 인라인 큰 글자 스케일업 |

- **스케일업 규칙**(`'fixed-min'`): 라인의 `maxFontSize`가 고정값보다 크면 그 값(maxFontSize 자체)으로 라인이 커진다. 배율을 재적용하지 않는다.
- **`'fixed'` + `lineGap < fontSize`**: 글자의 행 간 겹침을 허용한다 (InDesign 패리티). 이때 오버랩 회피 rect도 고정 높이를 사용하므로, 고정값을 초과하는 큰 글리프의 시각적 돌출부는 회피 계산에 반영되지 않는다.
- **`'fixed'` 균일 경로**: 인라인 fontSize 오버라이드가 있어도 모든 라인 높이가 균일(lineGap)하므로 `_layoutColumnsPass`가 항상 균일 경로로 배치한다 (fast-path).
- **캐시 해시**: `_computeLayoutInputHash`/`_computePrefixHash`에 원시 `lg:`(lineGap)·`lgm:`(mode) 키를 포함한다 — fixed/fixed-min에서 base lineHeight가 결정적이지 않으므로 모드·값 변경 시 stale 캐시 히트를 방어한다. 검증: `scripts/verify-line-gap-mode.mjs` (69항목).
- **두 층위 소스**: static frame 그리드(`GridCalculatorEngine.lineHeight` — `absHeight`, containment, insert 스냅, 가이드 컬럼)는 **문서 수준** `PageData.paragraphStyle`의 모드를 따르고, 문단 텍스트 라인 높이는 문단 effective 스타일의 모드를 따른다 (기존 `lineGap`과 동일 구조).
- **모드별 lineGap 기본값**: `resolveLineGap()`(`src/engine/line-height.ts`)이 effective 병합 후 기본값을 채운다 — `'ratio'` 생략 시 `DEFAULT_LINE_GAP`(1.25 배율), `'fixed'`/`'fixed-min'` 생략 시 `DEFAULT_LINE_GAP_FIXED`(6mm). 주입/상속값이 있으면 항상 그 값이 모드로 해석된다 (카스케이드 우선). `effectiveParagraphStyle`은 `DEFAULT_PARAGRAPH_STYLE_NO_LINE_GAP` 스키마로 병합(기본값이 먼저 채워지면 생략 판정 불가) 후 보정한다. 검증: `scripts/verify-line-gap-mode.mjs` (69항목).
- **개별 setter 계약**: `TextFrameEngine.textStyle`/`paragraphStyle` 개별 setter는 `_initLayoutMetrics()`를 호출해 `_lineHeight`를 즉시 재계산한다 (Node.js 엔진 직접 경로에서 stale `_lineHeight` + stale 캐시 히트 방어).

---

## 16. 코드 예시

### 16.1 기본 사용

```ts
const model = TextFrameEngine.create({
  content: "신문 본문 텍스트입니다.\n두 번째 단락입니다.",
  column: 2,
  gap: 3,
  paragraphStyle: { textAlign: 'justify', lineGap: 1.2 },
  textStyle: { widthRatio: 0.95 },
  inheritStyle: {
    parentWidth: 180,
    parentHeight: 260,
    fontSize: 4,
    fontFamily: 'Myoungjo',
  },
  overlayEngines: [],
  parentAbsRect: { left: 0, top: 0, width: 180, height: 260 },
  resources: { ppm: 3.78, parsedFonts: ... },
});

model.layoutStructure();
model.layoutText();
console.log(model.columnContents);
console.log(model.overflow);
```

### 16.2 텍스트 갱신

```ts
model.textContent = "새로운 텍스트입니다.";
model.layoutStructure();
model.layoutText();
```

---

## 17. 오버랩 회피 상세 다이어그램

### 17.1 이미지와 라인의 수직/수평 관계

```text
컬럼 (가상 컬럼)
┌────────────────────────────────────────┐
│ line 0  ┌────────────────────────┐     │
│         │                        │     │
│ line 1  │      IMAGE BOX         │     │
│         │      (zIndex 높음)     │     │
│ line 2  │                        │     │
│         └────────────────────────┘     │
│ line 3                               │
│ line 4                               │
└────────────────────────────────────────┘

line 0: FREE → parts = [{ left:0, width:colWidth }]
line 1: COVER → parts = [], width=0
line 2: COVER → parts = [], width=0
line 3: PART  → parts = [{left:0, width:x1}, {left:x2, width:colWidth-x2}]
line 4: FREE  → parts = [{ left:0, width:colWidth }]
```

### 17.2 mm 단위 겹침 탐지 (`computeTextWrapSizeMm`)

이미지 요소인 경우 캔버스 픽셀 데이터를 사용하여 불투명 픽셀이 있는 열을 탐지한다. 모든 좌표는 mm 단위로 처리된다.

```text
lineRectMm (라인, mm)       overlayElement (이미지 프레임, mm)
┌─────────────────┐       ┌─────────────────────┐
│                 │       │                     │
│    ┌────────────┼───────┼────┐                │
│    │            │       │    │                │
│    │  겹치는 영역│       │    │                │
│    │            │       │    │                │
│    └────────────┼───────┼────┘                │
│                 │       │                     │
└─────────────────┘       └─────────────────────┘
        ↑
   intersectionStart, intersectionEnd (mm)
        ↑
   relStart = intersectionStart - r1.left
   relEnd   = intersectionEnd - r1.left
```

불투명 픽셀이 있는 열을 연속 구간으로 그룹화하여 `TextWrapParts[]`를 생성한다.

### 17.3 textWrapOffset: 타원 기반 패딩 감지

`ImageData.textWrapOffset`이 설정된 경우, `computeTextWrapSizeMm()`는 단순 사각형 교차 대신 **타원 기반 패딩 감지**를 사용한다.

#### 타입

```ts
textWrapOffset?: number | { top?: number; right?: number; bottom?: number; left?: number }
```

값은 mm 단위이며, `PageEngine.ppm`을 통해 화면 픽셀로 변환된다. `number`이면 상하좌우 동일하게 적용된다.

#### 알고리즘

1. **수직 샘플링 범위**: 텍스트 줄의 위아래로 `padBottom`/`padTop`만큼 확장하여 캔버스 픽셀을 샘플링한다.
2. **타원 거리 검사**: 각 불투명 픽셀에 대해 텍스트 줄까지의 정규화 거리를 계산한다:
   - `ndx = dx / horizPad` (픽셀이 줄 왼쪽이면 `horizPad = padRight`, 오른쪽이면 `padLeft`)
   - `ndy = dy / vertPad` (픽셀이 줄 위쪽이면 `vertPad = padBottom`, 아래쪽이면 `padTop`)
   - `ndx² + ndy² ≤ 1`이면 해당 픽셀의 열을 차단 열로 표시
3. **수평 패딩 확장**: 각 차단 열의 범위를 `padLeft`만큼 왼쪽으로, `padRight`만큼 오른쪽으로 확장한다.
4. **병합**: `mergeTextWrapParts()`로 겹치는 범위를 병합한다.

#### 특징

- **투명 영역 제외**: 알파가 0인 픽셀은 차단 영역에서 제외된다. 정사각형이 아닌 이미지에서 투명 영역 주변으로 텍스트가 자연스럽게 흐른다.
- **비대칭 패딩**: `{ top: 2, right: 5, bottom: 2, left: 5 }` 형태로 각 방향마다 다른 패딩 값을 설정할 수 있다.
- **캔버스 없는 경우 폴백**: 캔버스를 사용할 수 없으면 기하학적 확장 사각형(`expandedR2`)으로 폴백한다.

#### 방향 의미

| 패딩 값 | 의미 |
|----------|------|
| `padTop` | 이미지 상단에서 아래로 뻗어나가는 패딩 (아래쪽 텍스트 줄을 차단) |
| `padBottom` | 이미지 하단에서 위로 뻗어나가는 패딩 (위쪽 텍스트 줄을 차단) |
| `padLeft` | 이미지 왼쪽에서 오른쪽으로 뻗어나가는 패딩 (오른쪽 텍스트 줄을 차단) |
| `padRight` | 이미지 오른쪽에서 왼쪽으로 뻗어나가는 패딩 (왼쪽 텍스트 줄을 차단) |

### 17.4 textWrapMode: 오버랩 처리 모드

`ImageData.textWrapMode`는 단락보다 앞쪽에 떠 있는(z-index가 큰) 이미지가 텍스트와 겹칠 때, 텍스트가 이미지를 어떻게 회피할지 결정한다.

#### 타입

```ts
type TextWrapMode = 'contour' | 'frame' | 'none';
textWrapMode?: TextWrapMode; // 기본값 'contour'
```

#### 모드별 동작

| 모드 | 동작 | `textWrapOffset` 적용 | 투명 영역 |
|------|------|----------------------|-----------|
| `'contour'` (기본값) | 캔버스 불투명 픽셀 윤곽을 따라 텍스트가 흐름 | 타원 기반 패딩 적용 | 통과 (텍스트가 흐름) |
| `'frame'` | 프레임 rect 기준으로 텍스트가 회피 | 기하학적 rect에 padding 적용 | 차단 (텍스트가 흐르지 않음) |
| `'none'` | 오버랩 회피 없음 | 미적용 | 텍스트가 이미지 아래에 그대로 쓰여지고 이미지가 덮음 |

#### 구현

- **`'contour'`**: `computeTextWrapSizeMm()`에서 캔버스 픽셀 단위 검사 수행 (기존 동작과 동일).
- **`'frame'`**: 캔버스 픽셀 검사를 skip하고 기하학적 rect + `textWrapOffset`만 적용. `computeTextWrapSizeMm()`의 이미지 픽셀 검사 블록이 `textWrapMode === 'contour'`일 때만 진입하도록 분기.
- **`'none'`**: `overlayElements` 게터에서 `textWrapMode === 'none'`인 이미지 프레임를 제외. `TextFrameEngine`이 이 이미지를 오버랩 요소로 취급하지 않으므로 텍스트가 이미지 아래에 그대로 배치되고 이미지가 시각적으로 덮음.

#### `overlayElements` 필터링

`LayoutFrameElement.overlayElements`와 `LayoutTextFrameElement.overlayElements` 게터는 `textWrapMode === 'none'`인 이미지 프레임를 제외한다:

```ts
overlay = overlay.filter(i => {
  if (i.contentType === 'image') {
    const imgEl = i.contentElement as LayoutImageElement | null;
    if (imgEl && imgEl.textWrapMode === 'none') return false;
  }
  return true;
});
```

#### 변경 시 재렌더링

`LayoutImageElement.textWrapMode` setter는 `requestRerenderAffectedTextFrames()`를 호출하여 영향받는 단락을 재렌더링한다. `'none'` ↔ `'contour'`/`'frame'` 전환 시 `overlayElements`에서 추가/제외되므로 단락의 텍스트 배치가 즉시 갱신된다.

---

## 18. 연관 컴포넌트와의 관계

### 18.1 `LayoutTextFrameElement`

- `layout()`에서 `TextFrameEngine.create()` 또는 `model.data = ...` 호출
- `render()`에서 `model.layoutStructure()`와 `model.layoutText()` 호출
- `render()`에서 `columnContents` 길이만큼 `<x-layout-column>` 생성
- `overlayElements` 게터가 `_detectTextWrapWithCache()`에 사용될 오버랩 요소 제공

**textFrame 위치와 `paddingTop`**: `_applyStyle()`에서 textFrame의 CSS `top`은 부모 frame의 `inheritStyle.paddingTop`을 그대로 사용한다 (`top: ${paddingTop}mm`). 라인 그리드(=`lineHeight` 단위)로의 강제 스냅은 수행하지 않는다 — 사용자가 `paddingTop`을 명시적으로 설정한 것은 의도적으로 라인 그리드에서 벗어난 여백을 원한다는 뜻으로 해석하기 때문이다. `paddingTop = 0`(기본값)이면 `top: 0mm`가 되어 자연스럽게 라인 그리드에 정렬된다. `relTop` 게터도 동일하게 `paddingTop`을 그대로 반환한다. `LayoutImageElement`도 같은 방식으로 동작한다.

#### Public API (셋터/게터)

| 프로퍼티 | 타입 | 셋터 동작 | 설명 |
|---|---|---|---|
| `column` | `number \| number[] \| undefined` | 값 변경 시 `layout()` + `_perfStructureChanged = true` + `render()` | 하위 컬럼 그리드 정의. `undefined`면 부모 컬럼 상속 |
| `gap` | `number \| number[] \| undefined` | 값 변경 시 `layout()` + `_perfStructureChanged = true` + `render()` | 하위 컬럼 간격. `undefined`면 부모 간격 상속 |
| `textStyle` | `TextStyle` | 값 변경 시 `layout()` + `_perfStructureChanged = true` + `render()` | 글자 스타일 |
| `paragraphStyle` | `ParagraphStyle` | 값 변경 시 `layout()` + `_perfStructureChanged = true` + `render()` | 문단 스타일 |
| `inheritStyle` | `InheritStyle \| undefined` | 값 변경 시 `layout()` | 상속 스타일 |
| `editableText` | `boolean` | `true` → `TextEditController` 생성, `false` → 제거 | 편집 모드 활성화 |

`column`과 `gap` 셋터는 `TextFrameData`의 `column`/`gap` 필드와 동일한 타입을 사용한다. 각 프로퍼티는 독립적으로 부모 상속 여부를 판단한다: `_column !== undefined`면 자체 컬럼 값을 사용하고, `_gap !== undefined`면 자체 간격 값을 사용한다. 어느 하나가 `undefined`이면 해당 값만 부모에서 상속받는다.

### 18.2 `LayoutColumnElement`

- `connectedCallback()`에서 `renderText()` 호출
- `renderText()`에서 `model.columnContents[index]`로 줄 데이터 획득
- `genColumnStyle()`, `genLineStyle()`, `genPartStyle()`, `genCharStyle()` 사용
- 마지막 파트 + `endOfBlock`이면 `justify-content: flex-start`로 조정
- 양 끝 공백 제거 (단, 텍스트 블록(`\n`으로 분리된 각 블록)의 맨 앞/맨 끝 공백은 유지 — `firstOfBlock`/`endOfBlock` 플래그로 제어)
- **오버플로우 라인 DOM 노드 생략 처리**:
  - `renderText()`에서 각 라인의 누적 높이(mm)를 계산하여 컬럼의 유효 높이를 초과하는 라인을 감지한다
  - 유효 컬럼 높이는 `parentHeight + (lineHeight - fontSize)`이다. 이는 엔진(`_createLineWithParts`)의 overflow 판정 기준과 동일하며, 마지막 라인이 `lineHeight`가 아닌 `fontSize`만큼만 높이를 차지한다는 규칙을 반영한다. `renderText`가 이 기준을 사용하지 않으면 엔진이 visible로 판정한 라인이 overflow로 잘못 숨겨지거나, 반대로 overflow 이후의 라인이 다시 visible로 잘못 판정되어 빈 라인이 표시되는 버그가 발생한다.
  - 라인 높이는 `_getLineHeightMm()` 헬퍼로 `lineEl.style.height`에서 추출 (폴백: `model.lineHeight`)
  - 초과한 라인에는 `lineEl.style.display = 'none'`을 적용하여 시각적으로 숨긴다
  - 한 번 overflow가 발생하면 이후 모든 라인도 overflow로 처리한다(`hasOverflowed` 플래그). 마지막 라인 높이 규칙으로 인해 `accumulatedHeightMm`가 유효 컬럼 높이에 근접한 상태에서 이후 라인이 다시 visible로 잘못 판정되는 것을 방지한다.
  - 오버플로우 라인은 part/span DOM 노드 생성을 완전히 생략한다. `lineEl`의 기존 자식이 있으면 모두 제거하고, 새 partEl/spanEl을 생성하지 않는다. `lineEl` 자체는 diff 렌더링의 인덱스 매칭을 위해 보존한다.
  - 이후 라인의 `data-source-offset` diff 키 정합성을 위해, `_computeSkippedLineOffsets()`로 오버플로우 라인의 part content 길이만큼 `renderedOffset`/`sourceOffset`을 advance시킨다. 정상 렌더링 경로와 동일한 `_stripSpaces`/선행·후행 공백/`endOfBlock`의 `\n` 처리를 미러링한다.
  - 유효 컬럼 높이가 0 이하이면(부모 높이 미설정) 오버플로우 판정을 생략한다
  - mm 기반 계산이므로 scale에 무관하게 동작한다
   - **마지막 라인 높이 규칙**: 컬럼의 마지막 라인(`i === lines.length - 1`)은 `lineHeight`가 아닌 `fontSize`만큼만 높이를 차지한다. 이는 `FrameEngine.absHeight`의 `lineHeight * height - (lineHeight - fontSize)` 공식과 일치하며, N 라인 Frame의 실제 높이는 `(N-1) * lineHeight + fontSize`이다. `renderText()`는 마지막 라인의 `lineEl.style.height`를 `fontSize` mm로 덮어쓰고, `_getLineHeightMm()`이 그 값을 반환하므로 누적 높이 계산에 반영된다.
- **key 기반 증분 렌더링** (commit cec32e4):
  - `data-source-offset` 속성을 key로 사용하여 기존 span 재사용
  - `data-offset` (rendered offset)은 `EditCoordinateMapper` 호환성을 위해 유지
  - 기존 span이 있으면 `innerText`, 스타일, `data-offset` 갱신 + DOM 순서 조정
  - 기존 span이 없으면 새 span 생성
  - 사용되지 않은 span 제거
  - `data-temporary` span(낙관적 span)은 diff 시작 전 제거
  - `<style>` 요소는 재사용, CSS 룰만 갱신
  - COVER 라인(`parts: []`)은 라인 div의 자식을 모두 제거
  - 헬퍼 메서드: `computePerfSourceOffsets()`, `_stripSpaces()`,
    `_createLineElement()`, `_applyLineStyle()`, `_getLineHeightMm()`,
    `_createPartElement()`, `_applyPartStyle()`,
    `_createSpanElement()`, `_applySpanStyle()`
  - `innerHTML = ''`는 더 이상 발생하지 않음

### 18.3 `LayoutColumnElement`

텍스트 래핑은 `_layoutTextIntoColumns()`에서 mm 좌표로 직접 수행하며, `isOverflow` 판정은 마지막 라인 높이 규칙을 반영하여 `(lineIndexInColumn + 1) * lineHeight > parentHeight + (lineHeight - fontSize) + 1e-6`로 계산한다.

### 18.4 편집기와의 런 데이터 연계 (RunMap)

텍스트 편집기(`TextEditController`)는 인라인 런 단락(`textContent`가 `(string | TextInlineData)[]`)을 편집할 때 내부 `RunMap`(`src/edit/run-map.ts`)으로 평문 오프셋 ↔ 런 매핑을 관리한다. 모든 텍스트 변경(입력/삭제/조합/스타일 적용)은 런 맵 갱신 후 `plainToInline(textarea.value, runMap)`으로 `textContent`를 재구성하며, 결과적으로 엔진은 항상 런 구조가 보존된 `TextInlineData[]`를 입력받는다. 편집 데이터 구조의 상세는 `EDITING_TEXT.md` § 6A 참조.

---

## 19. 주의사항 및 제약

- `TextFrameEngine`은 `create()`로만 인스턴스화해야 한다.
- `layoutText()`는 `layoutStructure()`가 먼저 호출되어 `_columnWidths`, `_gaps`, `_lineHeight`가 준비된 상태에서 실행해야 한다.
- 이미지 오버랩 탐지는 `LayoutImageElement.canvas`가 존재할 때만 픽셀 수준으로 수행한다.
- `textWrapOffset`이 설정된 이미지는 타원 기반 감지를 사용한다. 캔버스가 없으면 기하학적 확장 사각형으로 폴백하며, 이 경우 투명 영역 구분이 불가능하다.
- `textWrapMode`가 `'frame'`인 이미지는 캔버스 픽셀 검사를 수행하지 않고 기하학적 rect 기준으로 오버랩을 판정한다. `textWrapOffset`은 적용되지만 투명 영역도 텍스트를 차단한다. `'none'`인 이미지는 `overlayElements`에서 제외되어 오버랩 회피가 전혀 수행되지 않는다.
- 텍스트 오버플로우는 마지막 컬럼에서 `_overflow`로 집계되며 `render-error` 이벤트로 통지된다. 오버플로우된 라인은 `renderText()`에서 `display: none` 처리되며 part/span DOM 노드 생성을 생략하여 시각적으로 숨김과 동시에 DOM 노드 수를 줄인다. `_createLineWithParts()`가 overflow를 반환한 경우에도 라인 데이터를 `columnContent`에 포함시켜, `_computeRenderStats()`가 라인 기반 오버플로우를 감지할 수 있도록 한다. 이는 텍스트 끝의 `\n`으로 인해 발생하는 빈 라인 오버플로우도 감지하기 위함이다.
- 오버플로우 발생 시 `LayoutTextFrameElement`의 `:host`에 하단 8px 빨간 inset shadow(`inset 0 -8px 0 0 #ff0000`)가 자동 적용되어 사용자에게 오버플로우를 시각적으로 알린다. 오버플로우가 해제되면 shadow도 자동 제거된다.
- 폰트 메트릭 테이블에서 직접 읽은 advance width를 사용하므로 브라우저 렌더링 파이프라인 차이에서 오는 불일치가 발생하지 않는다. 폰트 파싱에 실패하면 `minWidthMm` 폴백값을 사용한다.
- `LayoutTextFrameElement.render()` 완료 후 항상 `render-complete` 커스텀 이벤트가 디스패치된다. 오버플로우 발생 여부와 무관하게 렌더링 결과를 통지하며, 페이로드는 `RenderCompleteEventDetail` 타입을 따른다. 배치된 글자/라인 수(`placed.chars`, `placed.lines`), 오버플로우 여부 및 통계(`overflow.hasOverflow`, `overflow.chars`, `overflow.lines`), 컬럼 수(`columnCount`)를 포함한다. `render-error`와 독립적으로 동작하며 기존 이벤트에 영향을 주지 않는다.

---

## 20. 텍스트 정렬별 오버랩 회피 유효성

오버랩 회피와 텍스트 래핑은 `textAlign` 값(정렬 방식)과 무관하게 동일하게 동작한다.
이 섹션에서는 왜 모든 정렬(`left`, `right`, `center`, `justify`)에서 이미지 회피와 오버플로우 감지가 올바르게 작동하는지 설명한다.

### 20.1 오버랩 회피는 정렬과 무관하다

`_detectTextWrapWithCache()`과 `_computeFreeRegions()`는 모두 **물리적 픽셀 좌표**를 기준으로 계산된다.

```ts
private _detectTextWrapWithCache(lineRectMm: MmRect): { cover: boolean; textWrapParts: TextWrapParts[] }
private _computeFreeRegions(lineWidth: number, textWrapParts: TextWrapParts[]): FreeRegion[]
```

- `_detectTextWrapWithCache()`은 `computeTextWrapSizeMm()`을 통해 mm 좌표계에서 라인과 오버랩 요소의 겹침을 판정한다. `getBoundingClientRect()`를 호출하지 않으며, `_overlayRectsMm` 캐시를 사용한다.
- `_computeFreeRegions()`은 겹침 구간의 여집합을 기하학적으로 계산한다.
- 두 메서드 모두 `textAlign`, `justifyContent`와 같은 정렬 속성을 읽지 않는다.

따라서 동일한 이미지와 동일한 텍스트 내용이라면, `textAlign`이 `left`이든 `right`이든, `center`이든 `justify`이든 생성되는 `TextPartData`의 `left`과 `width` 값은 동일하다.

### 20.2 Canvas 기반 오버플로우 감지도 정렬과 무관하다

`_layoutTextIntoColumns()`에서 글자 하나를 추가하기 전, 다음 조건으로 초과 여부를 판단한다.

```ts
if (cumulativeWidths[currentPartIdx] + charWidth <= partWidths[currentPartIdx] + 1e-6) {
  // 현재 파트에 배치
}
```

`charWidth`는 폰트 메트릭으로 계산한 고정값이다. `partWidths`는 `_createLineWithParts()`에서 자유 영역 픽셀 폭으로 결정된다. 둘 다 정렬에 영향을 받지 않는다.

즉, `space-between`이든 `center`이든 `flex-end`이든 같은 글자들이 들어 있으면 총 너비는 같고, 파트 폭도 같다. 따라서 래핑 결과는 모든 정렬에서 동일하다.

또한 글자 배치 순서는 항상 **왼쪽에서 오른쪽**이다. 정렬은 배치가 끝난 뒤 CSS로 시각적으로만 이동시키므로 래핑 결과에 영향을 주지 않는다.

### 20.3 정렬은 어디에서 적용되는가

정렬은 모델이 아니라 렌더링 단계에서 `genPartStyle()`과 `LayoutColumnElement.renderText()`가 생성하는 CSS에 반영된다.

#### `genPartStyle()`의 매핑

| textAlign | justifyContent |
| :-------- | :------------- |
| `left`    | `flex-start`   |
| `right`   | `flex-end`     |
| `center`  | `center`       |
| `justify` | `space-between` |

정렬은 문단 수준 `textAlign`만 사용한다. 인라인 런은 정렬을 오버라이드하지 않는다.

#### `LayoutColumnElement.renderText()`의 마지막 줄 처리

블록의 마지막 줄(`endOfBlock`)이면 일부 정렬에 대해 시각적 조정이 추가된다.

```ts
let partJustify = curPartStyle.justifyContent;
if (p === line.parts.length - 1 && endOfBlock && partJustify === 'space-between') {
  partJustify = 'flex-start';  // justify: 마지막 줄은 왼쪽 정렬
}
switch (paragraphStyle.textAlign) {
  case 'center': partJustify = 'center'; break;  // center: 그대로 유지
  case 'right': partJustify = 'flex-end'; break; // right: 그대로 유지
  default: break;
}
```

| textAlign | 마지막 줄 처리 | 시각적 결과 |
| :-------- | :------------- | :---------- |
| `left`    | 재정의 없음 (`flex-start`) | 마지막 줄 왼쪽 정렬 |
| `right`   | `flex-end`로 명시 유지 | 마지막 줄 오른쪽 정렬 |
| `center`  | `center`로 명시 유지 | 마지막 줄 가운데 정렬 |
| `justify` | `space-between` → `flex-start` | 마지막 줄 왼쪽 정렬 |

이 조정은 모두 래핑이 완료된 뒤 **CSS 시각 정렬**만 바꾸는 것이다. `TextPartData.content`에 들어 있는 글자 배열과 파트의 `width` 값은 변하지 않는다.

### 20.4 정렬별 오버랩 예시

아래 예시는 동일한 이미지와 동일한 텍스트를 두고, 정렬만 바꿨을 때 렌더링이 어떻게 달라지는지 보여준다.
파트 경계(자유 영역)는 모두 동일하고, 글자 배치도 동일하다. 달라지는 것은 파트 내부에서 글자가 정렬되는 위치뿐이다.

```text
textAlign = 'left' (flex-start)

컬럼
┌────────────────────────────────────────┐
│ line 0  ┌──────────┐                   │
│         │  IMAGE   │ 텍스트 텍스트     │
│ line 1  │          │                   │
│ line 2  └──────────┘ 텍스트            │
│ line 3                               │
└────────────────────────────────────────┘

텍스트는 항상 자유 영역 안에서 왼쪽부터 배치된다.
```

```text
textAlign = 'right' (flex-end)

컬럼
┌────────────────────────────────────────┐
│ line 0  ┌──────────┐           텍스트 │
│         │  IMAGE   │ 텍스트           │
│ line 1  │          │                  │
│ line 2  └──────────┘      텍스트      │
│ line 3                               │
└────────────────────────────────────────┘

같은 자유 영역 안에서 글자가 오른쪽으로 밀린다.
```

```text
textAlign = 'center'

컬럼
┌────────────────────────────────────────┐
│ line 0  ┌──────────┐     텍스트       │
│         │  IMAGE   │   텍스트 텍스트  │
│ line 1  │          │                  │
│ line 2  └──────────┘    텍스트       │
│ line 3                               │
└────────────────────────────────────────┘

같은 자유 영역 안에서 글자가 가운데로 배치된다.
```

```text
textAlign = 'justify' (space-between)

컬럼
┌────────────────────────────────────────┐
│ line 0  ┌──────────┐ 텍스트    텍스트│
│         │  IMAGE   │                  │
│ line 1  │          │ 텍스트           │
│ line 2  └──────────┘ 텍스트    텍스트 │
│ line 3                               │
└────────────────────────────────────────┘

자유 영역의 양끝에 글자가 붙고, 중간 공백이 늘어진다.
```

모든 경우에 이미지와 겹치는 영역(COVER/PART)은 완전히 동일하게 계산되며, 텍스트는 그 영역을 피해서만 배치된다.

### 20.5 정렬 영향 요약

| 관심사 | 정렬에 영향받는가 | 이유 |
| :----- | :--------------- | :--- |
| 오버랩 영역 계산 | 아니오 | `_detectTextWrapWithCache()`이 `_overlayRectsMm`의 mm rect로 물리 좌표만 사용 |
| 자유 영역 분할 | 아니오 | `_computeFreeRegions()`이 기하 여집합만 계산 |
| 글자 래핑 | 아니오 | `_charWidthMm()`와 `partWidths`는 정렬과 무관 |
| 글자 배치 순서 | 아니오 | 항상 왼쪽에서 오른쪽으로 추가 |
| 파트의 `left` / `width` | 아니오 | `_createLineWithParts()`의 geometry는 정렬과 무관 |
| 시각적 정렬 위치 | 예 | `genPartStyle()`의 `justifyContent` 매핑과 `renderText()`의 오버라이드 |
| 마지막 줄 처리 | 예 | `justify`일 때만 `flex-start`로 강제 |

결론적으로, TextFrameEngine의 핵심 기능인 오버랩 회피와 텍스트 래핑은 어떤 `textAlign` 값이 오든 정확하게 동작한다. 정렬은 최종 렌더링 단계에서 시각적 위치만 바꾼다.

---

## 21. 렌더링 성능 최적화 전략

> **전체 성능 최적화 전략의 상세 내용은 `docs/PERFORMANCE.md`를 참조.** 이 절에서는 `TextFrameEngine` 관련 최적화의 요약만 제공한다.

`TextFrameEngine`과 연관 컴포넌트들은 렌더링 성능을 향상하기 위해 다음 최적화 전략을 사용한다.

### 21.1 요약

| 전략 | 대상 | 효과 |
|------|------|------|
| 폰트 메트릭 측정 + LRU 폭 캐시 | `_charWidthMm()` | `glyph.advanceWidth / unitsPerEm * fontSize`로 mm 직접 계산 + `_charWidthCache`(LRU 5000)로 캐싱 + 2단 캐시(`_charWidthByFontCache` — 폰트/크기 조합 키를 런당 1회 생성, 글자 조회는 단일 문자 키). DOM 조작 없이 순수 계산, 환경 무관, 재레이아웃 시 폰트 호출 비용 제거 |
| LRU 스타일 캐시 | `genCharStyle()` | `_charOuterStyleCache`를 `Map`에서 `LRU`(5000)로 교체. 안정적 적중률, 성능 cliff 제거 |
| drawList 해시 게이트 캐시 | `drawList` 게터 | `_computeLayoutInputHash` 히트 시 O(1) — canvas 렌더 모드(기본)에서 매 프레임 드로잉 명령 재구축 생략 (§28.2) |
| 오버랩 rect 캐시 | `_detectTextWrapWithCache()` | `Map`에 오버랩 요소 mm rect 캐싱. 리플로우 0회 (mm 직접 계산) |
| mm 좌표계 직접 계산 | `_initStructureAndMeasureColumns()` / `_layoutTextIntoColumns()` | mm 좌표로 직접 계산, `PageEngine.ppm` 사용. 강제 리플로우 0회 |
| key 기반 증분 렌더링 + span 스킵 | `renderText()` | `data-source-offset` key로 span 재사용 + `_skipSpanStyleIfUnchanged()`로 변경 없는 span 스타일 적용 스킵 |
| 스타일 시트 증분 갱신 | `renderText()` `:host` rule | `_cachedColStyleKey`로 `JSON.stringify` 비교 후 변경 시에만 재구축 |
| queueMicrotask 배치 렌더링 | `LayoutTextFrameElement.render()` | `scheduleRender()` + `queueMicrotask`로 다중 `render()` 호출 통합 |
| 렌더 모드 게이트 | `render()` renderMode 분기 | canvas 문단은 span diff 루프 소멸 — 타이핑 핫패스 비용 정산 (§28.1) |
| Mapper 캐싱 | `EditCoordinateMapper` | `_lineRanges`(엔진 cursorLineRanges 캐시) + `_columnSpansCache`. 라인 소속 판정은 엔진 단일 소스 — 히트테스트는 엔진 위임 |

### 21.2 캐시 생명 주기

```mermaid
flowchart TD
    subgraph TextFrameEngine["TextFrameEngine 캐시"]
        T1["_initStructureAndMeasureColumns()"] -->|"_overlayRectsMm = null"| T2["_layoutTextIntoColumns()"]
        T2 -->|"_overlayRectsMm = null"| T3["_detectTextWrapWithCache() 첫 호출"]
        T3 -->|"Map 생성 + mm rect 구성"| T4["이후 _detectTextWrapWithCache() 호출"]
        T4 -->|"Map.get(el) 재사용"| T5["다음 렌더링 사이클"]
        T5 --> T1
    end

    subgraph WidthCache["글자 폭 LRU 캐시"]
        W1["_charWidthMm(char) 호출"] -->|"key `${char}|${fontName}|${fontSize}`"| W2{"_charWidthCache.get()"}
        W2 -->|"히트"| W3["cached 그대로 반환"]
        W2 -->|"미스"| W4["_charWidthMmFromFont() → opentype.js"]
        W4 -->|"_charWidthCache.set()"| W5["다음 호출 시 캐시 히트"]
        W5 --> W2
    end

    subgraph StyleCache["스타일 LRU 캐시"]
        F1["genCharStyle(char) 첫 호출"] -->|"key `${char}|${wr}` 미스"| F2["style 생성"]
        F2 -->|"_charOuterStyleCache.set() (LRU 5000)"| F3["이후 genCharStyle() 호출"]
        F3 -->|"cache hit"| F4["_charOuterStyleCache.get() 반환"]
    end

    subgraph ColumnElement["LayoutColumnElement 캐시"]
        C1["renderText() 호출"] -->|"data-temporary span 제거"| C2["기존 span Map 구축"]
        C2 -->|"data-source-offset key"| C3{"span diff"}
        C3 -->|"재사용 + 동일 내용"| C3a["_skipSpanStyleIfUnchanged() → 스킵"]
        C3 -->|"재사용 + 변경"| C3b["_applySpanStyle() 호출"]
        C3 -->|"신규"| C3c["_createSpanElement()"]
        C3a --> C4["colStyle 변경 확인"]
        C3b --> C4
        C3c --> C4
        C4 -->|"_cachedColStyleKey 비교"| C4a{"JSON.stringify(colStyle) 변경?"}
        C4a -->|"변경"| C4b["styleEl.sheet rule 재구축"]
        C4a -->|"미변경"| C4c["스타일 시트 스킵"]
        C4b --> C5["다음 renderText() 호출"]
        C4c --> C5
        C5 --> C1
    end

    subgraph BatchRender["queueMicrotask 배치"]
        B1["textStyle/column/gap setter"] -->|"scheduleRender()"| B2{"_renderScheduled?"}
        B2 -->|"true"| B3["스킵 (이미 예약됨)"]
        B2 -->|"false"| B4["_renderScheduled = true"]
        B4 -->|"queueMicrotask"| B5["render() 1회 실행"]
        B5 -->|"_renderScheduled = false"| B6["다음 scheduleRender()"]
        B6 --> B1
    end

    subgraph EditMapper["EditCoordinateMapper 캐시"]
        E1["postRender() → rebuild()"] -->|"_columnSpansCache.clear()"| E2["_getColumnSpans() 첫 호출"]
        E2 -->|"querySelectorAll + 캐싱"| E3["이후 _getColumnSpans() 호출"]
        E3 -->|"캐시된 배열 반환"| E4["getNearestOffsetFromPoint()"]
        E4 -->|"spanRects 로컬 Map 구축"| E5["단일 패스로 모든 rect 측정"]
        E5 -->|"메서드 종료 시 폐기"| E6["다음 postRender()"]
        E6 --> E1
    end
```

### 21.3 최적화되지 않은 영역

| 영역 | 메서드 | 문제 |
|------|--------|------|
| `_getAllColumns()` | `EditCoordinateMapper` | 호출마다 `querySelectorAll('x-layout-column')` 수행 (4개 호출 지점 — 히트테스트 경로는 엔진 단일 소스로 소거됨) |
| `getLineRect()` | `EditCoordinateMapper` | 라인 div GBCR 2회 — 저빈도 경로라 잔존 허용 |
| 라인 rect 측정 | `_detectTextWrapWithCache()` | `_overlayRectsMm`는 오버랩 요소만 캐싱, 라인 자체의 rect는 라인마다 계산 |
| `getImageData` 캐싱 | `computeTextWrapSizeMm()` | 동일 이미지에 대해 라인마다 `getImageData()` 재호출 |
| `overlayElements` 게터 | `LayoutFrameElement` | 호출마다 오버랩 요소 목록 재계산 |

> 구 `getCharRect`/`getTextRange`/`findVisualLineBounds`의 span마다 GBCR 문제는 2026-09-16 인터랙션 레이어 상시화 리팩터링에서 엔진 쿼리 단일 경로로 소거되었다 (PERFORMANCE.md §9).

---

## 22. 한글 조판 금칙문자 줄바꿈 규칙

한글과 CJK 조판에는 서양의 hyphenation 개념 대신 **금칙(禁則)** 규칙이 있다. 줄의 시작(행두)이나 끝(행말)에 특정 문자가 오는 것을 금지하는 규칙이다. `TextFrameEngine`은 `_layoutTextIntoColumns()`가 폭 기준으로 글자를 배치한 뒤, **후처리 패스** `_applyLineBreakRules()`로 이 규칙을 적용한다.

### 22.1 금칙문자 테이블

상수 테이블은 `src/constants/line-break.ts`에 정의되어 있으며 `@/constants`에서 재export된다.

```ts
export const LINE_START_FORBIDDEN: ReadonlySet<string>;  // 행두 금지
export const LINE_END_FORBIDDEN: ReadonlySet<string>;     // 행말 금지
export function isLineStartForbidden(char: string): boolean;
export function isLineEndForbidden(char: string): boolean;
```

| 분류 | 문자 |
|------|------|
| **행두 금지** (줄 시작 X) | `. , ) ] } ） ］ ｝ 〕 』 」 】 》 ’ ” ' "` |
| **행말 금지** (줄 끝 X) | `( [ { （ ［ ｛ 〔 『 「 【 《 ‘ “ ' "` |

> 따옴표(`'` `"`)는 곡선(`’ ” ‘ “`)과 직선(`' "`) 모두 양쪽에 포함된다.

### 22.2 후처리 알고리즘 (`_applyLineBreakRules`)

`_layoutTextIntoColumns()` 종료 직전, `_previousLineCount`/`_previousOverflow` 계산 전에 호출된다.

```mermaid
flowchart TD
    Start([_applyLineBreakRules]) --> ColLoop{각 컬럼}
    ColLoop --> LineLoop{각 인접 줄 쌍<br/>curLine, nextLine}
    LineLoop --> SkipCheck{COVER 또는 빈 라인?}
    SkipCheck -->|Yes| LineLoop
    SkipCheck -->|No| GetChars[curLastChar<br/>nextFirstChar]
    GetChars --> StartCheck{nextFirstChar<br/>행두 금지?}
    StartCheck -->|Yes| Conflict1{curLastChar<br/>행말 금지?}
    Conflict1 -->|Yes, 충돌| LineLoop
    Conflict1 -->|No, 안전| MoveDown[위 줄 마지막 →<br/>아래 줄 앞으로]
    MoveDown --> LineLoop
    StartCheck -->|No| EndCheck{curLastChar<br/>행말 금지?}
    EndCheck -->|Yes| Conflict2{nextFirstChar<br/>행두 금지?}
    Conflict2 -->|Yes, 충돌| LineLoop
    Conflict2 -->|No, 안전| MoveUp[아래 줄 첫 글자 →<br/>위 줄 뒤로]
    MoveUp --> LineLoop
    EndCheck -->|No| LineLoop
    LineLoop -->|완료| ColLoop
    ColLoop -->|완료| End([end])
```

#### 교정 규칙

1. **행두 금지 위반** (아래 줄의 첫 글자가 행두 금지):
   - 위 줄의 마지막 글자를 아래 줄 앞으로 이동
   - 단, 위 줄 마지막 글자 자체가 행말 금지면 **이동하지 않음** (두 금칙 충돌 시 안전 쪽 택함)
   - 단, 위 줄 마지막 파트에 글자가 2개 이상 있어야 함 (1개면 이동 후 빈 줄 방지)
   - **폭 게이트** (배치 단계 밀어내기 통합 후 잔여 위반 폴백): 아래 줄 첫 글자를 위 줄에 합쳤을 때 파트 폭을 초과하면 합치지 않는다. 대신 위 줄의 마지막 글자를 아래 줄로 내보내 금칙 글자와 함께 배치한다(후술 밀어내기). 위 줄 파트에 잔여 1자뿐이면 내보낼 수 없으므로 기존 pull-up(넘침 허용)으로 폴백한다. **게이트 폭 공식은 배치 패스와 동일하다**: `_partContentWidthMm`/`nextCharWidth`는 `_charConsumedWidthMm`(raw 폭 × per-run widthRatio + per-run letterSpacing, 탭 0 — charLoop 소비 폭 공식의 헬퍼)로 누산한다. raw 폭만 누산하면 기본 자간(-0.1em)에서 게이트가 과소평가되어(들어맞는 pull-up 누락) 장평 확대 시 파트 폭 초과가 된다 — 소비 폭 공식과 동일 누산이 필수다.

2. **행말 금지 위반** (위 줄의 마지막 글자가 행말 금지):
   - 아래 줄의 첫 글자를 위 줄 뒤로 이동
   - 단, 아래 줄 첫 글자 자체가 행두 금지면 **이동하지 않음** (충돌 회피)

3. **스킵 조건**:
   - COVER 라인 (`parts: []`)
   - 빈 라인 (모든 파트의 `content`가 빈 배열)
   - 마지막 파트 또는 첫 파트가 빈 배열

4. **단일 패스**: 한 번의 순회로 처리. 이동으로 인해 새로 발생하는 위반은 추가 패스 없이 허용한다. 시각적으로 1글자 어긋남이 전체 깨짐보다 낫기 때문이다.

### 22.2.1 배치 단계 행두금칙 밀어내기

행두 금지 위반의 **1차 해소는 배치 단계에서 이루어진다** — `_layoutColumnsPass`가 새 라인을 생성할 때 적재할 글자가 행두 금지 부호이면, 직전 라인의 마지막 글자들을 그 글자와 함께 새 라인 앞으로 내보낸다 (전통 밀어내기).

- **가드**: 컬럼 경계 제외, 직전 파트 잔여 2자 이상, 직전 마지막 글자가 행말금칙이면 후처리 위임, 연쇄 pop은 최대 2자(`.”` 같은 연속 부호; 잔여 위반은 후처리 금칙 패스가 폴백). **블록 첫 라인**은 걸침 lineEnd 패스가 이 위반을 실제로 처리할 수 있을 때만(걸침 lineEnd ON + 라인 우측 끝 엣지 게이트 통과 + 블록 경계 아님) 후처리에 위임한다 — 걸침 OFF이거나 엣지 게이트를 통과하지 못하면 배치 단계에서 밀어내기 처리한다. 후처리 금칙 push-down은 대상 줄의 잔여 폭을 검사하지 않으므로, 가득 찬 다음 줄에 글자를 밀어넣으면 그 줄의 마지막 글자가 라인 밖으로 나가기 때문이다.
- **효과**: 배치 시점에 해소되므로 후속 글자들이 자연 재배치된다. 후처리 지역 교정(이후 줄에 초과 전이)이 원천 차단되고, **라인 폭 위반이 발생하지 않는다** — "라인을 넘어간다면 다음 라인으로" 불변식.
- **후처리 금칙 패스의 역할 변화**: 배치 단계 밀어내기 가드가 스킵한 잔여 위반(블록 경계, 잔여 1자 등)만 후처리에서 교정하며, 폭 게이트(위 규칙 1)로 라인 폭 위반을 만들지 않는다.

### 22.3 설계 결정: 후처리 방식 + 배치 단계 밀어내기 통합

`_layoutTextIntoColumns()`는 매우 복잡한 문자 배치 로직을 가진다:

- 3곳에서 줄바꿈 발생 (첫 라인, 다음 파트 시도, 새 라인 생성)
- 무한 루프 방지 가드 (charWidth > maxPartWidth 시 강제 배치)
- COVER/PART/오버플로우 분기 처리
- `endOfBlock`/`endOfText` 플래그 설정

행두 금지 위반은 **새 라인 생성 지점에서만 발생**하므로 배치에 밀어내기를 통합해도 분기가 늘지 않는다 (새 라인 생성 직후 1곳). 나머지 위반(행말 금지, 배치 가드가 스킵한 잔여 위반)은 기존 후처리 `_applyLineBreakRules()`가 그대로 담당한다:

- 배치: 행두금칙 1차 해소 (폭 위반 없음 보장)
- 후처리: 행말 금지 + 잔여 행두금칙 (폭 게이트 + 밀어내기 폴백)
- 금칙 검사 로직 독립 유지 (테스트/수정 용이), 단일 패스 성능 영향 미미 (O(라인 수))

### 22.4 한계

- **컬럼 경계 미처리**: 마지막 컬럼의 마지막 줄과 첫 컬럼의 첫 줄은 다른 컬럼이므로 검사하지 않는다. (컬럼 간 텍스트 흐름은 없으므로 올바름)
- **블록 경계**: 배치 단계 밀어내기는 블록 첫 라인의 밀어내기를 걸침 lineEnd가 실제 교정할 수 있을 때만 후처리에 위임한다(읽기 순서 보존 + 폭 위반 방지). 걸침이 처리하지 못하는 경우(걸침 OFF·엣지 게이트 실패)는 배치 단계에서 밀어내기 처리한다. 후처리 금칙은 블록 경계 쌍에서도 이동한다 — 기존 동작.
- **폴백 넘침**: 후처리 폴백(잔여 1자 파트의 pull-up)에서만 시각적 1글자 넘침이 남을 수 있다. 배치 단계 밀어내기 경로는 라인 폭 위반을 만들지 않는다. 회귀: `scripts/verify-hanging-punctuation.mjs` Test 17(블록 첫 줄 + 가득 찬 다음 줄, 걸침 OFF).
- **동일 문자 양쪽 포함**: 따옴표(`'` `"`)는 행두·행말 양쪽에 포함된다. 이 경우 충돌 회피 규칙이 적용되어 이동하지 않는다.

---

## 23. 걸침표 (Hanging Punctuation) 줄바꿈 규칙

걸침표는 금칙(§22) 교정에 우선하는 라인 경계 후처리다. 금칙 패스가 위반 부호를 **같은 이동**으로 교정하되 in-flow(파트 폭 내부)에 배치하는 것과 달리, 걸침은 부호를 **틀 밖**에 배치해 visible 글자가 파트 전체 폭을 활용하도록 한다. 한국 신문 조판의 걸침표 관례(문장부호가 단 끝/시작 밖으로 나감)를 따른다.

### 23.1 스타일 설정

`ParagraphStyle.hangingPunctuation` (비인라인 문단 필드):

```ts
type HangingPunctuationConfig = {
  lineEnd?: boolean | 'always'; // 행말 걸침: 닫기 부호를 줄 우측 밖으로
  lineStart?: boolean;          // 행두 걸침: 열기 부호를 다음 줄 시작 왼쪽 밖으로
};
hangingPunctuation?: boolean | HangingPunctuationConfig;
```

| 값 | 의미 |
|---|---|
| `undefined` / `false` | OFF — 기존 배치와 byte 단위로 동일 (기본값) |
| `true` | 행말 + 행두 모두 ON |
| `{ lineEnd: true }` 등 | 방향별 설정 (생략 필드 = OFF) |
| `{ lineEnd: 'always' }` | **행말 강제 걸침** — 표준 걸침 동작을 포함하되, 컬럼 폭 안에 들어맞은 닫기 부호도 우측 밖으로 내보낸다 |

`lineEnd: 'always'`는 InDesign 걸침 '강제'/ CSS `hanging-punctuation: force-end`에 대응하고, `true`는 InDesign '표준'/ CSS `allow-end`(전통 걸침 — 오버플로우 시에만 걸침)에 대응한다. `'always'`는 행말 방향 전용 확장이며 `lineStart`에는 없다.

effective 체인(주입값 → 상속값 → 기본값 `false`)을 따르며, 문단 스타일이므로 InheritStyle 캐스케이드로 전파된다. 캐시 해시(`_computeLayoutInputHash`, `_computePrefixHash`)에 `hp:` 키로 포함되어 토글 시 stale 캐시 없이 재래핑된다.

### 23.2 걸침 대상 문자 테이블

`src/constants/line-break.ts`의 별칭 세트 — 기존 금칙 테이블과 미러 관계다:

| 세트 | 정의 | 대상 | 문자 |
|---|---|---|---|
| `HANG_LINE_END` | `= LINE_START_FORBIDDEN` | 닫기 문장부호 (행말 걸침) | `. , ) ] } ） ］ ｝ 〕 』 」 】 》 ’ ”` |
| `HANG_LINE_START` | `= LINE_END_FORBIDDEN` | 열기 문장부호 (행두 걸침) | `( [ { （ ［ ｛ 〔 『 「 【 《 ‘ “` |

닫기 부호가 다음 줄 행두에 놓이는 위반이 행말 걸침의 대상이므로 두 세트는 행두/행말 금지 테이블과 각각 동일하다. 직선 따옴표(`'` `"`)는 금칙 테이블에서 제외되어 있으므로 걸침 대상에도 없다 (곡선 `’ “ ‘ ”`만 해당).

### 23.3 후처리 알고리즘 (`_applyHangingPunctuation`)

> **소재 파일**: 걸침 패스 본체는 `src/engine/paragraph-hanging.ts` 모듈 함수(`applyHangingPass`/`hangingConfig`/`computeHangExtents`)로 추출되어 있다. `TextFrameEngine._applyHangingPunctuation()`은 위임자로 남아 호출부 시그니처를 유지하며, 클래스 상태는 `HangPassContext` 인자로 주입된다.

`_layoutTextIntoColumns()`에서 vertical-align 반복 뒤, `_applyLineBreakRules()` 직전에 실행된다 (prefix 캐시 경로 `_applyPrefixCache`에도 동일 배선). 교정을 적용한 페어(인접 두 줄) 키(`${col}:${lineIdx}`)의 `ReadonlySet<string>`을 반환하고, 금칙 패스는 이 집합을 `skipPairs` 파라미터로 받아 **같은 페어를 재교정하지 않는다** — 걸침 마킹을 금칙 이동이 훼손하는 것을 원천 차단한다.

페어별 결정 순서 (한 페어에 최대 1회 교정):

```mermaid
flowchart TD
    Pair([인접 줄 쌍 cur, next]) --> Guard{COVER/빈 파트/블록 경계/탭?}
    Guard -->|Yes| Kinjang[금칙 패스에 위임]
    Guard -->|No| S1{1) cur 끝이 열기 부호 + lineStart ON}
    S1 -->|Yes| PushDown[열기 부호 → next 앞 + hangs='start']
    S1 -->|No| S2{2) next 시작이 닫기 부호 + lineEnd ON}
    S2 -->|Yes| PullUp[선행 닫기 run 전체 → cur 끝 + hangs='end']
    S2 -->|No| Kinjang
```

1. **행두 걸침** (cur 마지막 글자가 열기 부호): 부호를 cur에서 pop해 next 첫 파트 앞에 unshift하고 `hangs[0] = 'start'`로 마킹. 두 위반(cur 행말 금지 + next 행두가 닫기 부호인 충돌 케이스)을 동시에 해소한다. 가드: `curLastPart.content.length >= 2` (내보낸 뒤 빈 파트 프레임로 인한 파트 갭 방지), next 첫 파트가 컬럼 좌측 끝에서 시작 (`part.left === 0` — indent가 적용된 줄은 게이트 실패).
2. **행말 걸침** (next 첫 글자가 닫기 부호): next 첫 파트의 선행 닫기 부호 run **전체**를 cur 마지막 파트 끝으로 이동하고 각 글자에 `hangs = 'end'`로 마킹. 가드: `run < nextFirstPart.content.length` (next 첫 파트에 최소 1자 잔존 — 전체를 당기면 빈 줄), cur 마지막 파트의 절대 우측 끝이 컬럼 폭과 일치 (`Σ(모든 파트 left) + Σ(모든 파트 width) === columnWidth` — 오버랩 파트 옆 틈으로는 걸치지 않는다. `part.left`는 이후 파트에서 갭 상대값이므로 누적 공식 필수).
3. **금칙 폴백**: 어느 걸침도 적용 안 되면 금칙 패스가 기존대로 교정한다.

`lineEnd: 'always'`(강제 걸침)에서는 페어 패스 후 **per-line 패스**가 추가 실행된다:

4. **행말 강제 걸침**: 블록의 마지막 줄이 아닌 줄(`endOfBlock`/`endOfText` 없음)의 마지막 파트가 컬럼 우측 끝에 닿고 닫기 부호 run으로 끝나면, 그 run 전체에 `hangs = 'end'`를 마킹한다. **글자 이동은 없다** — 줄 구성/글자 배치는 표준 걸침과 동일하고 마킹만 추가된다. `_computeCharOffsets`(§23.4)가 마킹된 부호를 정렬에서 제외하고 visible 글자로 첫 부호의 안쪽 절반을 제외한 폭까지 다시 채우므로, 텍스트 가장자리(부호 직전 글자)가 부호의 왼쪽 끝에 맞닿고 부호는 폭의 50%만 컬럼 밖으로 나간다. 뒤에서 앞으로 스캔하며 기존 `hangs` 슬롯(케이스 2가 채운 것) 위에서 멈추므로 두 패스의 마킹이 자연 병합된다. 가드: 탭 파트 제외, `runStart > 0`(최소 1자 visible 잔존), 블록 마지막 줄 제외(좌측 정렬 줄은 우측 끝을 채우지 않아 강제 걸침하면 가장자리가 어긋남).

`lineStart` ON에서는 케이스 4와 함께 **per-line 패스**가 하나 더 실행된다:

5. **라인 첫 글자 열기 부호 행두 걸침**: 라인 시작 파트의 첫 글자가 열기 부호면 `hangs[0] = 'start'`로 마킹해 파트 좌측 밖(`-swidth`)으로 내보낸다 (CSS `hanging-punctuation: first`의 전 라인 확장 — 신문 조판 관례상 블록/컬럼 첫 라인 포함). **글자 이동은 없다.** 열기 부호는 행두가 **허용**되므로(행두금칙 아님) 배치·금칙으로는 움직이지 않고, 케이스 1(위 줄 끝 열기 부호를 내보내는 이동형)과 달리 이미 라인 첫 글자로 내려온 부호를 다룬다. 가드: 첫 파트 `left === 0` (컬럼 좌측 끝 엣지 게이트), 탭 파트 제외, 첫 파트 잔여 2자 이상(마킹 시 visible 글자 잔존), 케이스 1이 이미 마킹한 슬롯은 스킵(중복 방지).

**엣지 게이트의 의미**: 걸침 방향이 실제로 컬럼 경계를 벗어나야 한다. 마지막 파트가 이미지 옆 좁은 자유 영역(컬럼 중간)으로 끝나는 라인에서 걸치면 부호가 이미지 위로 덮이므로, 이 경우 걸침을 스킵해 금칙 폴백(in-flow)으로 안전하게 처리한다.

**가드 (전체)**:
- COVER 라인 / 빈 경계 파트 — 금칙 패스와 동일한 스킵 조건
- 블록 경계 쌍 (`curLine.endOfBlock || nextLine.firstOfBlock`) — `\n`으로 끊기는 흐름에서는 걸침 마킹만 스킵한다. 글자 이동 자체는 기존 금칙 동작이 경계 쌍에서도 수행하므로, 이 쌍은 OFF와 deep equal로 유지된다
- 탭(`\t`) 포함 파트 — 좌우 밀기 탭 정렬(§7.3.1)과 충돌하므로 걸침하지 않는다
- 걸침 OFF — 스캔 없이 빈 집합 반환 (no-op)

### 23.4 걸침 글자의 charOffsets 산출

`TextPartData.hangs?: ('start' | 'end' | undefined)[]`는 `content`/`inlineStyles`와 평행한 raw 인덱스 배열로 걸침 글자를 마킹한다. `_computeCharOffsets()`는 이를 소비한다:

- **정렬 산출**: 걸침 글자를 폭 합계(`totalWidth`)와 justify 분모에서 **제외**하고, visible 글자만으로 정렬(left/right/center/justify)을 계산한다. justify의 균등 간격은 `remaining / (visibleCount - 1)` — 걸침 글자가 없을 때와 공식이 연속된다. 행말 걸침 시 visible이 채우는 기준 폭은 첫 부호의 안쪽 절반만큼 줄어든다(아래).
- **행말 걸침 배치 (반각 돌출, InDesign 걸침 반각 돌출 방식)**: 첫 걸침 글자는 `charOffsets[k] = partWidth - 0.5 × w₀` — 부호 폭의 **50%만** 파트 우측 밖으로 나가고 나머지 절반은 파트 안쪽에 걸친다. run이면 이후 글자는 전체 폭만큼 스택형으로 밀린다 (`+ w` 누적). visible 글자의 정렬 기준 폭도 첫 부호의 안쪽 절반만큼 줄어든다(`partWidth - 0.5 × w₀`) — visible 텍스트 가장자리와 부호의 왼쪽 끝이 맞닿는다.
- **행두 걸침 배치**: `charOffsets[0] = -swidth` — 부호의 오른쪽 끝이 파트 좌측 경계(0)에 붙고, 이후 글자는 0부터 시작한다 (걸침 글자가 파트 내 자리를 차지하지 않는다).

걸침 글자는 문장부호이므로 공백이 아니며, 항상 strip 범위(`_computeStripRange`) 안에 있다.

### 23.5 소비처와 클리핑

걸침 좌표는 기존 단일 소스 파이프라인을 그대로 흐른다:

| 소비처 | 걸침 반영 |
|---|---|
| DOM 렌더링 (`renderText`) | `charOffsets[j]`를 `left`로 절대 배치하므로 자동 — 파트 밖 좌표도 그대로 페인트된다. `data-char-offset`에 음수/초과값이 기록된다 |
| `getCharRect` | 걸침 글자(`hangs[rawIdx]` 정의)의 폭을 offset 차분이 아닌 `getCharWidths().swidth`로 계산 — `part.width - offset`이 음수가 되는 것을 방어 |
| `buildTextFramePrintPostData` | 이미 `charOffsets[k]` + `getCharWidths().swidth`를 소비하므로 **변경 없이** print 패리티 성립 |
| `getOffsetFromPoint` | 컬럼 탐색 게이트를 컬럼별 걸침 돌출 폭(`_computeHangExtents`: 좌측 = 행두 걸침 최대 폭, 우측 = 행말 걸침 run 폭 합 − 첫 부호 폭의 50%)만큼 확장하고, 파트 히트 범위도 확장한다. 걸침 글자의 클릭 중점은 `offset + swidth` 기준 |
| `genColumnStyle` | 걸침 ON 시 `overflow: 'visible'` (OFF 시 기존 `'hidden'` 유지) |

**클리핑 해제**: 걸침 글자는 컬럼/문단 호스트 밖으로 렌더링되므로, 걸침 ON 시 `genColumnStyle`의 컬럼 `overflow`와 `LayoutTextFrameElement._applyStyle`의 `:host` `overflow`가 모두 `'visible'`로 전환된다. OFF 시 기존 `'hidden'` 방어 동작이 byte 동일하게 유지된다. 걸침 글자는 기본적으로 컬럼 간 갭/문서 여백으로 나가며, 갭이 걸침 폭보다 좁으면 인접 컬럼 텍스트와 시각적으로 겹칠 수 있다 (신문 조판 관례상 갭 ≥ 전각 1자이므로 드물다 — 알려진 동작, 클램프 없음).

### 23.6 한계

- **라인 수 불변**: 걸침 교정은 글자를 줄 사이로 이동만 하므로 총 라인 수는 ON/OFF와 무관하다. overflow 카운트도 변하지 않는다.
- **컬럼 경계**: 마지막 컬럼의 마지막 줄 다음 줄은 없으므로 페어가 형성되지 않는다 (금칙과 동일).
- **파트 경계 run 제한**: 행말 걸침의 당김 run은 next 첫 파트 내로 한정된다. run이 파트를 가로질러 이어지는 경우 첫 파트 분만 당겨진다.
- **단일 패스**: 한 번의 순회로 처리한다. 걸침 이동으로 새로 발생하는 위반은 추가 패스 없이 허용한다 (금칙 §22.2 규칙 4와 동일 철학).
- **인라인 스타일 이동**: 걸침 이동은 `inlineStyles` 평행 배열을 함께 이동하므로 런 오버라이드가 유지된다 (금칙 이동과 동일 패턴).

검증: `npx tsx scripts/verify-hanging-punctuation.mjs` (85항목 — OFF 기준선/행말·행두/trailing run/justify/getCharRect/print 패리티/히트테스트/엣지 게이트/블록 경계/prefix 캐시/API/강제 걸침), `npx tsx scripts/verify-hanging-punctuation-browser.mjs` (11항목 — 실제 화면 페인트: 파트 밖 span rect, overflow 해제, shadowRoot 히트테스트, 원상 복구).

## 24. 워드 래핑 (Word Wrap, `ParagraphStyle.wordWrap`)

영문 대소문자·숫자 토큰을 줄 끝에서 분리하지 않는 줄바꿈 규칙이다. 기본값 `false`(OFF) — OFF일 때는 기존 글자 단위 배치와 **byte 단위로 동일**하다. 한글은 워드 글자가 아니므로 ON 상태에서도 기존 글자 단위 줄바꿈이 유지된다.

### 24.1 워드 글자 집합

- 워드 글자: `[0-9A-Za-z]` (항상 워드 소속)
- 조인터: `.` `,` — **앞/뒤가 모두 alnum일 때만** 워드 소속. 소수("3.14")와 천단위 구분("1,000")이 분리되지 않는다.
- 문장 끝 부호("word."의 `.`)는 조인터가 아니므로 워드에 속하지 않고 기존 금칙·걸침 교정 대상으로 남는다.
- 한글·공백·부호·탭(`\t`)은 워드 글자가 아니다 — 탭은 워드를 종결한다.
- 단일 소스: `src/constants/line-break.ts`의 `isWordChar(prev, char, next)`.

### 24.2 배치 알고리즘 (eager lookahead)

`_layoutColumnsPass`의 charLoop에서 워드 시작(현재 글자가 워드 글자 && 직전 글자가 비-워드, plain-text 흐름 판정, run 경계 관통)을 감지하면 워드 전체 폭을 미리 측정한다:

- **측정 일치 보장**: lookahead 측정은 charLoop와 동일 공식(`_charWidthMm` raw 폭 × widthRatio + letterSpacing), 동일 캐시(`_charWidthCache`), 동일 epsilon(1e-6)을 쓴다 → 통째 배치 후 mid-word 넘침이 구조적으로 발생하지 않는다. 되돌리기(un-place)는 존재하지 않는다.
- **run 경계 관통**: 워드 중간에 인라인 스타일 변경("3"(기본)+".14"(굵게))이 있어도 한 워드로 취급하며, 각 글자는 소속 run의 스타일로 측정·배치된다.
- **block(`\n`) 경계**: 워드는 블록을 넘지 않는다 — 스캔이 블록 끝에서 반드시 종료된다.

분기:

| 조건 | 동작 |
|---|---|
| (a) 현재 파트 잔여 폭 ≥ 워드 전체 폭 | 기존 char-by-char 경로 그대로 |
| (b) 잔여 폭 부족 && 라인 내 이후 파트가 워드 전체를 품음 | 워드를 그 파트 시작점에 배치 (건너뛴 파트 구간 — 이미지 위 — 은 비워 둠) |
| (c) 어느 파트에도 통째로 못 들어감 | **강제 분할** — 현재 파트 잔여에 들어가는 만큼 배치(최소 1자, 기존 wider-than-part 가드 보장), 나머지는 기존 넘침 경로가 다음 파트/라인/컬럼에서 이어받음 |

강제 분할은 `overflow-wrap: break-word` 방식이다. "라인 시작에서 워드가 파트 폭보다 크지만 라인 전체 폭 이하"인 경우도 (c)로 처리한다(빈 라인 적층 방지 — 라인 전체 폭 기준 판정은 하지 않는다).

컬럼 경계: 워드가 컬럼 마지막 라인에 들어가지 못하면 기존 컬럼 넘침 경로로 다음 컬럼 첫 라인에서 재평가된다 — 워드는 컬럼을 가로질러 분리되지 않는다(강제 분할 제외).

### 24.3 교정 패스와의 우선순위

**워드 무결성 > 금칙·걸침 교정** — 워드 글자를 이동시켜야 하는 교정은 모두 건너뛴다(행두 금칙 위반이 남을 수 있다. 의도된 동작).

| 교정 통로 | 가드 |
|---|---|
| 배치 단계 밀어내기 (`_layoutColumnsPass` 내) | pop 후보(`from`)가 워드 글자면 pop 중단 — pop 1·pop 2 모두 매 이터레이션 검사 |
| 금칙 pull-up (`_applyLineBreakRules`) | 이동 대상 `nextFirstChar`가 워드 글자(조인터 포함)면 skip |
| 금칙 밀어내기 폴백 | 내보낼 `outChar`가 워드 글자면 교정 포기 (후처리에는 폭 재검증이 없다) |
| 금칙 push-down | 무가드 — 이동 글자가 열기 부호(워드 글자 아님) |
| 걸침 행말 pull-up (`_applyHangingPunctuation` 케이스 2) | 당겨올 런의 첫 글자가 워드 글자면 skip |
| 걸침 행말 강제 마킹 (케이스 4, `lineEnd: 'always'`) | 마킹 대상 라인 마지막 글자가 워드 글자면 skip |
| 걸침 행두 (케이스 5) | 무가드 — 열기 부호는 워드 글자가 아님 |

주요 발동 시나리오는 강제 분할(24.2)이다 — 분할 지점이 `.`/`,` 바로 뒤면 잔여가 금칙·걸침 대상 글자로 시작하지만, 모든 교정이 워드 보호를 우선해 그대로 둔다.

### 24.4 정렬·소비처

- **trailing 공백**: 워드를 내리고 앞 공백이 구 라인 끝에 남는 것은 기존 글자 단위 배치와 동일한 관례다 — justify 잔여 분산은 `_computeCharOffsets` 기존 루틴(§ strip 범위)이 그대로 처리한다. 워드가 파트를 건너뛴 구간은 빈 파트와 동일 취급된다.
- **데이터 구조 불변**: `_columnContents` 모양이 그대로이므로 `_computeCharOffsets`, `getCharRect`, `buildTextFramePrintPostData`, `getOffsetFromPoint`, 편집 좌표 매핑은 변경 없이 소비한다.
- **캐시**: `_computeLayoutInputHash`·`_computePrefixHash`에 `ww:` 키가 포함된다(양쪽 동일). 토글 시 전체 재래핑된다. prefix 캐시 재개 지점이 강제 분할 잔여 중간이어도 fragment 시작이 greedy 배치와 동치라 정합한다.
- **overflow**: wordWrap ON은 같은 컨텐츠에서 라인 수·`render-error` overflow 카운트를 증가시킬 수 있다(워드가 통째로 내려가므로) — 의도된 동작이다.

### 24.5 한계

- 하이픈(`-`)·아포스트로피(`'`)는 조인터가 아니다 — "e-mail"은 `-` 앞뒤로 분리될 수 있고, "don't"는 `'` 앞뒤로 분리될 수 있다. 조인터 확장은 추후 과제다.
- 다국어(한자·가나 등)는 워드 글자가 아니다 — alnum+`.`/`,`만 묶인다.
- 강제 분할 지점의 행두 위반은 남을 수 있다 (24.3).

검증: `npx tsx scripts/verify-word-wrap.mjs`.

## 25. 텍스트 장식 (`TextStyle.underline` / `breakline` / `outline`)

### 25.1 개요

`TextStyle`과 `TextInlineStyle`(런 오버라이드)에 텍스트 장식 필드 3종이 추가되었다.

| 필드 | 타입 | 기본값 | 의미 |
|---|---|---|---|
| `underline` | `boolean` | `false` | 밑줄 — **CSS `text-decoration`이 아닌 실제 선(rect)** |
| `breakline` | `boolean` | `false` | 취소선(중앙선) — 실제 선(rect) |
| `outline` | `number` (em) | `0` | 글자 외곽선 두께 — 화면은 `-webkit-text-stroke`, 인쇄는 mm |
| `underlineColor` | `string` | 미지정 시 글자 `color` | 밑줄 색상 (ColorRegistry CMYK 이름) |
| `breaklineColor` | `string` | 미지정 시 글자 `color` | 취소선 색상 |
| `outlineColor` | `string` | 미지정 시 글자 `color` | 외곽선 색상 |

**엔진-우선 원칙 준수**: 밑줄/취소선의 좌표는 엔진이 mm로 산출하는 단일 소스다.
DOM(`LayoutColumnElement`)은 엔진 rect를 표시만 하고, 인쇄(`buildTextFramePrintPostData`)
도 동일한 엔진 rect를 절대 mm로 export한다 — 화면과 출력이 항상 일치한다.

### 25.2 엔진 — `_computeDecorations()` 후처리 패스

`_computeCharOffsets()` → `_computePerLineHeights()` 이후에 실행되는 후처리 패스다.
세 경로(전체 재래핑, `_refreshInlineStylesOnly` 캐시 히트, `_applyPrefixCache`)에서 모두 호출되어
`TextPartData.decorationRects: TextDecorationRect[]`를 채운다.

**얼리-익시트 (2026-10-02, 성능)**: 문단 전체에 활성 장식이 하나도 없으면
O(runs) 활성 검사(`_decorationActive()` — 문단 effective 플래그 + 파싱된 런 스캔)에서
판정되어 O(placed) 폭 조회를 전부 건너뛰고 `_clearAllDecorationRects()`로 모든 파트의
`decorationRects`를 `undefined`로 만들고 즉시 반환한다. 장식 없는 문단의 결과는 전체
순회와 byte-identical하다 (검증: `snapshot-layout.mjs` byte 동일). 클리어 워크가 필요한
이유 — `_applyPrefixCache`/`_refreshInlineStylesOnly` 경로는 이전 배치의 파트 객체를
재사용하므로 stale rect 잔류를 막으려면 순회 클리어가 필수다. 스레딩 대용량 편집에서
본 패스가 키당 52%(17.14ms)였고 얼리-익시트로 0.13ms로 절감(전체 32.70→15.37ms/키,
2.13×) — 상세: `docs/PERFORMANCE.md` §12.1/§12.2.

**`TextDecorationRect`** (파트 로컬 mm 좌표):

```ts
{
  kind: 'underline' | 'breakline',
  x: number,        // 파트 기준 좌측 x (charOffsets 기반)
  y: number,        // 라인 top 기준 y
  width: number,    // 구간 폭 (Σ swidth)
  height: number,   // 선 두께
  color: string,    // CSS hex (''이면 글자 색상 상속 — DOM currentColor)
  colorName: string, // 원본 CMYK 색상 이름 (print export용)
}
```

**구간 병합 규칙**:

- 밑줄/취소선은 **독립 트랙**으로 추적한다 — 한 글자에 둘 다 활성이면 두 rect가 모두 산출된다.
- 같은 kind + 같은 색상의 인접 글자는 하나의 구간으로 묶인다 (런 경계 관통).
- OFF 글자, 색상이 다른 글자, 탭(`\t`), 걸침 글자(`hangs` 마킹)는 구간을 끊는다.
- 걸침 글자는 폭 기여가 0이다 (`_charSwidthAt`이 0 반환) — 컬럼 밖 돌출 부호에 선이 따라가지 않는다.

**수직 좌표 공식** (mm, 라인 top 기준):

- 밑줄 y = 라인 하단 - 두께 (마지막 라인은 line gap 제외 규칙: `maxFontSize - 두께`)
- 취소선 y = em frame 중앙 - 두께/2 (`line.maxFontSize / 2 기준`)
- 두께 = `max(fontSize × DECORATION_THICKNESS_RATIO(0.06), DECORATION_MIN_THICKNESS_MM(0.12))`

**색상 폴백 체인**: 런 장식색상 → 문단 장식색상 → 런 글자색상 → 문단 글자색상.
`DEFAULT_TEXT_STYLE`이 `''`이므로 `??` 대신 `firstNonEmpty()`(빈 문자열 스킵)를 사용한다.

### 25.3 DOM 렌더링 — 실제 선 div

`LayoutColumnElement.renderText()`의 파트 루프 말미에서 `_renderDecorationRects(partEl, part)`가
호출된다. 엔진 rect를 그대로 소비해 파트 내부에 `position: absolute` 선 div를 배치한다:

- `left: ${rect.x}mm`, `top: ${rect.y}mm`, `width: ${rect.width}mm`, `height: ${rect.height}mm`
- `background-color: ${rect.color}` — 빈 값이면 미지정(부모 `color`가 currentColor로 상속)
- `pointer-events: none` — 히트테스트 방해 없음
- `data-deco-key` (kind|x|y|w|h|color 직렬화)로 기존 요소 재사용 (diff 렌더링)
- rect가 없어지면 제거

레거시 flexbox 경로(charOffsets undefined)에서도 파트가 `position: relative`를 갖도록
`_applyPartStyle`이 `decorationRects` 존재 시 relative를 강제한다.

**outline**은 `genCharStyle`/`genCharStyleFlat`이 `-webkit-text-stroke: ${outline × fontSize}mm ${color}`를
span에 적용한다. 캐시 키(`_charOuterStyleCache`)에 outline 값이 포함된다.

### 25.4 인쇄 — printPostData

- **`PrintPostData.decorations: PrintPostDecoration[]`** (textFrame만): 엔진 rect를
  문서 절대 mm로 변환 — `x = colLeft + part.left + rect.x`, `y = absTop + alignOffset + 라인 누적 top + rect.y`.
  색상은 `rect.colorName`으로 `colorRegistry.get()` 재조회 (hex 역변환 없이 원본 CMYK 정합).
- **`PrintPostDataChar.outline: number`** (mm): `outline(em) × fontSize`로 정규화.
  `outlineColor: CMYK` 동반. 미지정 시 `0` + 글자 색상.

### 25.5 편집 레이어

- 런 맵(`run-map.ts`): `inlineStyleEqual`/`inlineStyleMatchesTextFrame`가 6개 신규 필드 비교.
- 주입(`TextEditController._applyTextStyle` / `EditManager._applyTextFrameLevelStyle`):
  `INLINE_FIELDS` 화이트리스트에 6개 필드 추가 — selection/커서/캐스케이드 라우팅과
  상속 회귀(inherit revert) 규칙이 기존 인라인 필드와 동일하게 적용된다.
- 스타일 조회: `getEffectiveStyleAt`/`getCommonStyleInRange`가 런 값을 반영하며,
  혼합 범위에서 상이 필드는 제외된다.

### 25.6 주의사항

- **캐시**: `underline`/`breakline` 토글은 `inlineStyleEqual`이 다르므로 `_parseContents`의
  런 병합이 달라져 자연 재래핑된다. `outline`은 배치에 무영향이므로 해시에서 제외된다
  (`_refreshInlineStylesOnly` 경량 패스로 rect는 최신화된다).
- ** 걸침 상호작용**: 걸침 글자는 선 구간에서 제외된다 — 행말 걸침된 닫기 괄호에 밑줄이
  컬럼 밖까지 그려지지 않는다.
- **CJK 글리프 하단**: 밑줄 y는 라인 하단 기준(베이스라인이 아님)이다 — 한글 폰트의
  descender 영역을 피하는 신문 조판 관례값이다.

검증: `npx tsx scripts/verify-text-decoration.mjs` (55항목).

## 26. 텍스트 스레딩 (`PageData.stories`)

여러 문단 프레임이 하나의 연속 텍스트 흐름(story)을 공유하는 InDesign 텍스트 스레딩 모델이다.
thread가 story 콘텐츠의 단일 소스이며, 프레임 문단은 표시 범위(window)만 소유한다.

### 26.1 데이터 모델

```ts
type StoryData = {
  id?: string;
  content?: string | (string | TextInlineData)[];  // story 전체 콘텐츠 (단일 소스)
  textFrameIds?: string[];                          // 흐름 순서대의 프레임 문단 id
};
```

- `PageData.stories?: StoryData[]` — 스레딩 정의 (옵셔널, 생략 시 기존 동작 byte-identical).
- **head 프레임**(textFrameIds[0])이 `content` 전체를 `textContent`로 소유한다.
- 후속 프레임은 `TextFrameData.content`를 소유하지 않는다 — `extractData`가
  `content: undefined`를 반환하여 직렬화 round-trip에서 중복 소유를 방지한다
  (restore 시 story가 head로 수렴).

### 26.2 순차 feed-forward 배치

`PageEngine.layout()` 종료 시 `_layoutThreads()`가 실행되어,
`StoryEngine.layoutThreads()`가 프레임을 순서대로 배치한다:

1. head 프레임 `textContent` = story 전체 (pull-back의 단일 근거 — story 축소 시
   이후 프레임이 자연히 비워진다)
2. `layoutText()` 실행 → `overflowContentFrom`(tail 시작 plain 오프셋) 산출
3. 다음 프레임에 `updateThreadContext({ contentFrom })` 주입 — **전 프레임이
   story 전체를 `textContent`로 소유**하므로 tail 슬라이싱 주입은 하지
   않는다 (슬라이스 주입 + contentFrom 스킵을 함께 쓰면 이중으로 건너뛴다)
4. 마지막 프레임의 tail은 thread 자체 overset (수용 불가)

프레임 소속은 **first-claim-wins**로 확정된다: `layoutThreads`가
`StoryEngine.validate`와 동일한 소속 판정으로 각 프레임을 첫 유효
thread에 귀속시킨다. 한 프레임이 여러 thread에 중복 소속되면 둘째
thread의 story가 head `textContent` 배치 시점에 첫 thread story로
덮어써지는 소실이 발생하므로 (writeback 방어와 짝을 이루는 소유권
단일 소스), 소속 확정 없이 배치하지 않는다.

### 26.2.1 plain 오프셋 → 배치 재개 위치 (엔터 라인 소유권)

`contentFrom`(이전 프레임이 소비한 글자 수 — `\n` 포함 plain 오프셋)은
`_plainOffsetToContentsPos()`가 `(blockIdx, runIdx, charIdx)`로 환산한다.
`_layoutColumnsPass`(프레임 시작)와 `_buildPrefixCache`(재배치 재개점)가 이
매핑을 공유하며, 매핑 계약은 **"그 오프셋부터 배치를 재개할 첫 라인"** 이다.
라인/구분자 소유권은 다음과 같다:

- **내용이 있는 라인**: 글자 구간 `[S, S+L)`. 구분자 `\n`은 그 라인의 끝에
  속하므로 `contentFrom === S+L`이면 다음 라인 시작(`charIdx 0`)에서 재개한다.
- **엔터만 있는 라인(길이 0)**: 구분자 위치가 곧 라인 시작(`S`)이므로 그 위치는
  **그 빈 라인 자신**이 소유한다. 이 위치를 건너뛰면 뒷 프레임의 선행 엔터
  라인들이 통째로 소실되고 다음 블록을 음수 `charIdx`로 가리켜
  `content[-1]`(undefined)을 읽는다 — 프레임 간 엔터 라인 무시/글자 폭 조회
  예외의 원인이다.
- **story 끝 이후**(마지막 라인의 구분자 포함) → `null`(배치 없음).

반환 `charIdx`는 항상 `>= 0`이다. 검증: `scripts/verify-thread-blank-lines.mjs`
(tail 연쇄/선행·후행 엔터 라인/구분자 재개/전 오프셋 안전성).

### 26.3 tail 산식 — 라인 높이 기준

`_captureThreadTail()`은 **표시 영역에 들어가는 마지막 라인까지의 누적 글자 수**
(`visibleChars`와 동일 산식, `endOfBlock` 라인 뒤 `\n` 1자 포함)를 tail 시작점으로
기록한다. 배치 패스는 전체 텍스트를 컬럼에 배치하고 `overflow`는 라인 높이 초과
라인의 글자 수이므로, 배치 커서가 아니라 `columnContents` 라인 높이 순회가
정확한 단일 소스다. tail 오프셋은 `contentFrom`을 더한 **story plain 공간 절대값**이다.
엔터만 있는 visible 라인도 `endOfBlock` 1자로 집계되므로 tail은 항상 **다음
라인 시작**에 놓인다 — 그 위치가 빈 라인이면 §26.2.1의 소유권 규칙으로 그 빈
라인부터 재개한다.

### 26.4 캐시 무효화

- `updateThreadContext()`는 `contentFrom`/`isThreadtextFrame` 변경 시 `_layoutCache`와
  `_prefixCache`를 무효화한다.
- `_computeLayoutInputHash`/`_computePrefixHash`에 `tf:` 키가 포함된다 — 단,
  `contentFrom > 0`일 때만 조건부로 포함되어 **비-스레딩 문단의 해시는 기존과
  byte 동일**하다.
- `_layoutCache`에 `overflowContentFrom`이 저장되어 캐시 히트 경로에서도 tail이
  정확히 복원된다.
- **참조 단위 공유 캐시 (R-T1/T3)**: 해시의 텍스트 직렬화(`_textContentDigest`),
  `plainText` 플래트닝, `_parseContents` 결과는 **정적 WeakMap에 소스 참조 단위로
  캐시**된다. 스레드 체인의 전 프레임이 동일 스토리 참조를 소유하므로 체인당
  1회만 O(N) 작업을 수행하고 나머지 프레임은 O(1) 조회다 — 기존 인스턴스 캐시는
  `textContent` setter마다 무효화되어 체인에서 F×O(N)으로 증폭됐다. 전제는
  **주입 배열의 in-place 변이 금지**(내용 변경은 항상 새 참조 주입) — 이 전제는
  `_parsedContentsCache`/`_plainTextCache`가 이미 사용하던 참조 동등성 전제와
  동일하다. 검증: 스냅샷 byte 동일.

---

## 27. 스레드 체인 재배치(flush) 라이프사이클

타이핑 → 체인 재배치 → DOM 동기의 파이프라인 계약. 스레딩의 기본 메커니즘(story 단일 소스,
범위-증명 스킵, 프레임 경계 교정)은 `RULES.md §1.10`과 이 문서의 스레딩 장(§26)을
참조하고, 이 장은 **재배치 요청 → flush 실행의 스케줄링 계약**을 소유한다.

### 27.1 flush 파이프라인 개요

```
편집(타이핑/붙여넣기/IME 커밋)  → controller가 engine PE 갱신 (textContent setter, dirty)
프레임 용량 변경(리사이즈·패딩)  → 프레임 setter가 _requestThreadRelayoutOnCapacityChange()로 force 예약
  → LayoutDocumentElement.requestThreadRelayout(sourcetextFrameId, force?)   [또는 page.element의 독립 루트 폴백]
  → (microtask 통합 — 틱 내 다중 소스를 1개 Set으로 병합, force는 OR로 이월)
  → _flushThreadRelayout(sources, force)
      → flushThreadRelayout(coordinator)                          [src/utils/thread-relayout-coordinator.ts]
          1. writeback: engine.relayoutThreads(sources, pinned, force)
             - _writebackThreadStory: 소스 frame textContent → stories[].content (first-claim-wins)
             - StoryEngine._layoutOneThread: step-1 참조 신선화(A-6) → 변경 감지 스킵
               → step-2 feed-forward + 범위-증명 스킵 + 경계 금칙 교정(tailClampFrom)
          2. syncThreadtextFramesToDom: DOM model ← 엔진 트리 PE 이관
          3. 영향 프레임 재렌더 (소스 프레임은 편집 파이프라인이 렌더 — 제외)
      → (debug 게이트 THREAD_RELAYOUT_ASSERT에서만) dirty 소진 assert
```

### 27.2 flush 재진입 계약 — "flush 중 파생 relayout은 다음 microtask로 이월된다" (E-2)

**flush 실행 중 파생되는 `requestThreadRelayout`은 이번 flush에 재진입하지 않고
다음 microtask로 이월된다.** 소유자는 **요소별 인스턴스 상태**
(`_threadRelayoutFlushing` — `LayoutDocumentElement`/`LayoutPageElement` 각각 보유)
이며, 공용 coordinator(`flushThreadRelayout`)가 아니다. coordinator는 상태를
소유하지 않는다 — document와 page(독립 루트 폴백)가 동시에 존재할 수 있고,
flush는 항상 **소유 요소의 컨텍스트**로 실행되기 때문이다.

왜 요소가 소유하는가:

- `requestThreadRelayout`은 요소 메서드다 — 예약 큐(`_threadRelayoutSources`)와
  재진입 게이트가 같은 요소 인스턴스에 있어야 소스 수집과 차단이 원자적으로 묶인다.
- coordinator(`flushThreadRelayout`)는 주입 컨텍스트(`StoryRelayoutContext`)만
  소비하는 순수 함수다 — 플래그를 넣으면 요소별 재진입 상태가 coordinator로
  누수되어 "요소는 엔진 소스와 EditManager만 주입" 계약(C-1)이 깨진다.
- flush 종료 시 dirty 잔존 검사(`THREAD_RELAYOUT_ASSERT`, dev 옵트인)가
  "플래그로 차단된 파생 relayout이 유실되지 않았는지"를 검증한다 — 차단은
  유실이 아니라 **이월**임을 이 assert가 증명한다 (체인 dirty 전부 소진 계약).

이월 시맨틱:

```
microtask A: _flushThreadRelayout(sources={p0})  ← _threadRelayoutFlushing = true
                flush 중 재렌더 → requestThreadRelayout('p1') 호출
                → 기존 Set에 add는 되지만(같은 microtask 예약은 이미 소비 중)
                  flush 재진입은 _threadRelayoutFlushing으로 차단
microtask B: 다음 편집/렌더가 requestThreadRelayout('p2') → 새 예약 → flush B가 소진
```

**force(지오메트리 변경)도 같은 예약 큐에 이월된다.** `requestThreadRelayout(id, force)`는
`_threadRelayoutForce`를 예약과 함께 보관하고, flush가 소비할 때 sources와 함께 전달한다.
동일 microtask에 일반 편집과 force 요청이 섞이면 force는 OR로 승격되어 **한 번의 전체
재배치**로 소진된다 — 리사이즈 중 연속 setter가 재배치를 프레임당 1회로 묶는다.

flush 중 파생 relayout이 유실될 수 있는 경로는 없다 — (a) 파생 요청이 이미
실행 중인 microtask 예약(`_threadRelayoutSources`)에 병합되면 **다음 예약 flush**가
소비하고, (b) 예약이 이미 소비된 뒤 도착한 요청은 자체 microtask를 새로 예약한다.
무한 재귀가 없는 이유는 재유발 요청이 (i) 즉시 실행되지 않고 (ii) 다음 flush에서
소진된다는 2단 구조이며, verify-threading-browser [5]가 스트레스 시나리오로
"flush 후 체인 dirty 전부 소진"을 실측한다.

### 27.3 관련 규칙

- `RULES.md §1.10` — story 단일 소스, first-claim-wins, 범위-증명 스킵,
  참조 신선화(A-6), clamp 단방향 수렴(A-10).
- `src/utils/thread-relayout-coordinator.ts` — flush 본체 단일 소스 (C-1).
- 요소 측 소유물: `_threadRelayoutSources`(예약 큐) + `_threadRelayoutFlushing`(재진입 게이트).
- **지오메트리 변경은 force로 스킵을 우회한다**: `width`/`height`/`padding*` setter는
  `_requestThreadRelayoutOnCapacityChange()`로 `force=true`를 예약한다. 리사이즈는 story
  참조·contentFrom 연쇄를 바꾸지 않아 참조 동등성 스킵과 `hasLayoutCache`(재래핑이 새
  캐시를 세움)가 모두 "입력 불변"으로 오판하므로, force 없이는 tail·후속 `contentFrom`이
  갱신되지 않는다. force는 `_committedByThread` 재사용과 `_lastInputByThread` 스킵을 모두
  우회한다. `storyPlainLen`도 `head.totalChars`(개행 제외)가 아니라 `head.plainText.length`
  (개행 포함 plain 오프셋)를 써야 체인 중복 배치가 없다. 검증: `verify-threading.mjs`
  (기하 행렬/리사이즈 시나리오).
- **캐시 히트 경로 same-ref 게이트 (R-T2)**: `_layoutCache`가 `textContentRef`와
  effective 스타일 참조(`effTextStyleRef`/`effParagraphStyleRef`)를 저장하고, 히트
  시 전부 동일 참조면 `_refreshInlineStylesOnly`(O(placed) 스트림 재매핑 + 장식
  재계산)를 생략한다. 해시 일치만으로는 불충분하다 — `tf:` 키가 `contentFrom`
  조건부라 비-헤드 프레임은 해시가 동일해도 참조가 다를 수 있고(구간 직렬화
  결과 동일), 굵기·색상 같은 해시 무영향 스타일 변경은 effective 참조만 바뀐다.
  참조 미저장 캐시는 `undefined !== value`로 안전 폴백(재매핑)한다.
- **다중 면 걸침 × 스레딩**: thread 엔진/자동 체인 스플리터는 걸침에 대해 **변경 0** —
  걸침 텍스트 프레임은 "연속 균등 단이 주입된 넓은 텍스트 프레임"일 뿐이다(용량 계산을
  프레임 엔진에 위임하는 구조가 그대로 동작). 요구사항은 문서 레이아웃 순서 하나(스팬
  적용 → 스레드 배분 — `ENGINE.md` § 14.5·§ 14.10). 시나리오 5종(노말↔걸침 체인 전환·
  자동 체인 걸침 포함·타이핑 prefix 캐시·print 패리티)은 `verify-cross-page-threading.mjs`가
  방어한다.

### 26.5 DOM 레이어

- `LayoutPageElement`의 `data` setter가 `stories`를 `_threads`에 저장하여
  엔진 `docData`에 전달한다 (`_rawData()`도 포함 — round-trip 보존).
- 스레드 프레임(`isThreadtextFrame`)의 `LayoutTextFrameElement.content` setter는
  외부 주입을 무시한다 — story 단일 소스 계약을 유지한다.
- `LayoutPageElement.layout()`/`render()`이 스레드 체인을 완성한다
  (`relayoutThreads` + `_syncThreadtextFramesToDom`): 초기 reconcile에서 textFrame
  model이 frame 엔진에 push되는 시점이 제각각이라 엔진 `layout()` 시점의
  `_layoutThreads`가 일부 프레임만 찾을 수 있기 때문이다.

### 26.6 타이핑 전파와 오버플로우 표시 (threadTail)

- **타이핑 전파**: 편집(rAF 커밋)이 스레드 프레임의 `model.textContent`를
  갱신하면 `LayoutTextFrameElement.render()` 진입 시 `hasPendingChanges`로
  이를 포착해 `LayoutPageElement.requestThreadRelayout(sourcetextFrameId)`을
  호출한다. 문서는 마이크로태스크로 통합한 뒤 `PageEngine.relayoutThreads(sourcetextFrameIds)`
  에 위임한다: (1) `_writebackThreadStory` — 소스 프레임의 `textContent`를
  소속 thread의 `content`(story)에 기록, (2) 체인 재배치, (3) 문서가 소스를
  제외한 프레임 DOM을 재렌더한다. **story writeback은 엔진이 소유한다**
  (엔진-우선 원칙 — DOM 계층은 stories 데이터를 mutate하지 않는다).
  `StoryEngine.validate`는 중복 제거가 필요한 스레드만 복사본을 만들어
  원본 객체 identity를 보존한다 — writeback이 `engine.data.stories`
  원본에 기록되도록.
- **오버플로우 표시 분기 (`isThreadTail`)**: 중간 프레임의 overflow는 다음
  프레임으로 흘러 소비되므로 오류가 아니다. `TextFrameEngine.isThreadTail`
  (기본 `true`, 비-스레드 프레임 보존)이 `false`면 빨간 테두리(`_hasOverflow`)
  와 `render-error`가 발동하지 않는다. tail은 체인의 마지막 프레임 또는
  story 소진 지점 프레임이다. `threadTail`은 표시 전용 시맨틱이므로
  `updateThreadContext`가 캐시를 무효화하지 않는다.

### 26.7 한계 (Phase 2 MVP → P1/P2/Phase 3 해소)

- **프레임 경계를 넘는 편집 (해소)**: 스레드 프레임의 편집 커서는
  **story 절대 좌표계**를 쓴다 — `TextEditCoordinateMapper`가 placement·라인
  맵을 `contentFrom` 기준으로 구축하고, 렌더 span(`data-source-offset`
  프레임 로컬)과 엔진 쿼리(`getCharRect`/`getOffsetFromPoint`)를 절대
  공간과 변환한다. 화살표(좌우/상하)/Backspace/타이핑이 프레임 coverage를
  벗어나면 `EditManager.transferCursorToOwningThreadtextFrame`이 소유 프레임으로
  포커스를 이관한다. 경계점(이전 tail === 다음 contentFrom)은 이동 방향이
  소유를 결정한다 (ArrowLeft/ArrowUp → 이전 프레임 끝). Backspace@프레임
  시작은 story 절대공간에서 자동 성립(`offset > 0`)해 이전 프레임 tail의
  글자를 지우고 체인 재배치가 자동 수렴한다. 타이핑 흐름 넘김은
  커밋 후 마이크로태스크에서 재확인한다 (스레드 재배치 flush 이후).
  IME 조합 중에는 이관하지 않는다. 검증: `verify-threading-browser.mjs` [7].
  **잔여 (해소 — v2)**: 프레임을 넘는 selection 확장은 Shift+Arrow로도
  지원된다 (EDITING_TEXT.md § 14.1.1 — `extendSelectionAcrossThreadBoundary`
  훅 + `transferSelectionToOwningThreadtextFrame` anchor 보존 이관. 드래그·
  `setThreadSelection` API는 v1부터 지원. mask는 각 프레임이
  `getSelectionRects`의 visible 교차만 클립해 그리고, 포커스 프레임은
  컨트롤러 mask 단일 소유). 잔여는 수직 이동의 x-carry뿐이다.
- **프레임 내 개행 후 클릭 매핑 정합 (3중 방어, 2026-09-16)**: 개행(엔터)으로
  라인이 쪼개진 스레드 프레임에서 클릭→커서가 어긋나는 3종 결함의 수정 기록.
  (a) **`_endOfBlockNewlinePlainIdx` 절대 인덱싱**: cc→plain 역변환(`_ccOffsetToPlain`)
  의 `\n` 위치 판정이 프레임 로컬 인덱스를 story 절대 plain에 그대로 인덱싱해
  contentFrom > 0 프레임에서 개행 보정 누락 — 개행 뒤 라인1 첫 글자 클릭이
  이전 라인 개행 위치(plain -1)로 매핑된다. `_ccShiftFor`/`_cursorLineWalk`와
  동일한 `+contentFrom` 절대 인덱싱으로 수정 (결과값은 프레임 로컬 유지 —
  getOffsetFromPoint 계약). (b) **라인 경계 클릭의 다음 라인 편입**:
  `_getOffsetFromPointStrict`의 라인 밴드 판정(`relY ∈ [yStart, yEnd)`)은 개행
  뒤 라인의 0높이 leading-space span 중심(=라인 경계) 클릭을 이전 라인으로
  귀속한다 — 경계(±0.15mm ≈ 0.5px 변환 오차) 클릭을 다음 라인으로 편입하고
  편입 라인의 yStart도 동일 폭으로 느슨히 수신(relaxedStart)한다. 편입 없이는
  경계값이 어느 밴드에도 속하지 않아 null → nearest 폴백이 이전 라인 개행
  위치를 반환하는 연쇄가 재발한다. (c) **컨트롤러 폴백 rect 게이트 스냅 허용**:
  Chromium 클릭 좌표는 정수 **floor** 스냅(실측: 클릭 y=525.875 → clientY 525,
  오차 ≤1px)이고 문단 rect 경계가 소수면 폴백 판정(`clientY >= rect.top`)이
  배제돼 컨트롤러 진입 자체가 실패한다 — `HALF_PX_CLICK_TOLERANCE = 1px`로
  rect 게이트를 확장한다(레이어 히트 표면이 수신한 클릭만 도달하므로 문단 밖
  흡수 없음). 레이어는 `inset: -1px`로 확장돼 경계 클릭의 히트 표면을
  보장한다. 검증: `verify-threading-browser.mjs` [8]/[9]/[11]/[13] +
  브라우저 실측 (thread1-frame2 엔터 후 클릭 1117 → 1118, thread2-frame2
  라인1 첫 span 클릭 1677 → 1680).
- **테이블 셀 프레임**: `findEngineById`가 셀 내부도 순회하므로 배치는
  동작하고, **행 삭제(라벨 시프트) 후 체인·identity 유지는
  `verify-threading.mjs` [18]이 검증한다** (prevCellFrameEnginesById 재사용).
- **금칙 경계**: `StoryEngine._boundaryCorrection`이 프레임 경계에 라인 경계와 동일한
  밀어내기 시맨틱을 적용한다. 교정은 배치 입력 인코딩(`tailClampFrom` 재배치)이며,
  이동량은 고정 자수가 아니라 **새 경계가 금칙이 아니게 되는 최소량**이다 — 행말금지는
  prev 가시 끝의 열기 부호 run 전체, 행두금지는 prev 가시 끝의 닫기 부호 run 전체 +
  그 앞 일반 글자 1자다. prev 마지막 글자 자체가 닫기 부호여도(`.` + `」` 경계) run
  계산에 포함해 이동하고, 렌더 비가시 글자(trailing space·블록 구분자 `\n`)도 raw
  clamp 공간이므로 함께 민다. clamp는 단방향 감소·cap 2회(A-10). **교정 결과는
  committed 상태다** — 배치 캐시 키는 clamp를 제외한 base 입력이고 pending clamp는
  캐시를 우회하므로, 교정 직후 `text-frame.render()`가 호출하는 `layoutText()`가
  교정을 되돌리지 않는다(키에 clamp를 넣으면 캐시 미스 → 앞 프레임이 밀어낸 글자를
  되가져와 경계 글자가 양쪽 프레임에 중복 — 사용자 보고).
  **clamp로 끊긴 줄은 블록/텍스트의 마지막 줄이 아니다** — clamp 이후 다음 블록의
  라인 생성이 직전 라인을 `endOfBlock`으로 마킹하면 justify가 좌측 정렬로 빠져
  밀어낸 글자가 남긴 뒷 공백이 분산되지 않는다. 마킹은 `!clampHit`로 금지하고,
  clamp 줄에 `clampTruncated` 마커를 달아 걸침 패스가 인위적 경계에서 컬럼 밖으로
  돌출하지 않게 한다.
  검증: `verify-threading.mjs` [17] (A/B + 경계 코퍼스 + 개행/공백 + seam +
  render-path 재배치 안정성 + clamp 줄 justify), `verify-threading-browser.mjs` [14]
  (화면 span 중복 없음 + 다중 문단 clamp 줄 justify).
  경계 걸침(행말 닫기 부호 반각 돌출)은
  여전히 미구현 — 프레임 경계는 컬럼 경계와 달리 컬럼 밖이 프레임 밖이라
  걸침의 지오메트리가 성립하지 않는다.

### 26.8 성능 — 스레드 단위 변경 감지 (P1) + 참조 단위 캐시 공유 (P1-캐시)

`relayoutThreads`가 DOM `layout()`·`render()`에서 재실행되는 구조에서
입력 불변 시의 비용을 제거한다:

- **스킵 판정은 참조 동등성**: StoryEngine이 스레드당 시그니처
  (story 참조 + contentFrom 연쇄)를 기록하고, 재호출 시 (a) 전 프레임
  `textContent`가 동일 참조 (b) `contentFrom` 연쇄 일치 (c) 전 프레임
  `hasLayoutCache` — 세 조건이 성립하면 `updateThreadContext`+`layoutText`
  를 통째로 스킵한다. `layoutText()`의 내부 캐시 히트조차 해시 구성 비용
  (story 전체 직렬화, 프레임당)을 지불하므로 스킵은 `layoutText` 호출
  자체를 건너뛴다.
- **`hasLayoutCache`가 배치 입력 불변의 증명**: 배치 입력을 바꾸는 경로는
  모두 data setter의 `resetIncrementalState()`로 캐시를 지운다 — 캐시가
  살아있으면 아무도 입력을 바꾸지 않았다.
- **타이핑 경로의 비용 구조 (실측)**: 타이핑은 story 참조를 바꾸므로
  스킵이 발동하지 않고, 체인 전 프레임이 재배치된다. 이때 비용은
  (a) 프레임당 O(N) 해시 직렬화 — **정적 참조 캐시(R-T1)로 제거** (체인의
  모든 프레임이 동일 참조를 소유하므로 head 직렬화 1회, 나머지 O(1)),
  (b) F×O(N) 파싱/플래트닝 — **정적 공유 캐시(R-T3)로 체인당 1회로 수렴**,
  (c) 캐시 히트 프레임의 O(placed) inlineStyles 재매핑(DOM flush가 비-소스
  프레임 render()로 재진입할 때) — **same-ref 게이트(R-T2)로 생략**.
  실측 (Node, 배열 소스): 캐시 히트 재매핑 Σ 6.12ms → **0.02ms** (F=4 N=4000,
  체인 flush 경로), 현실적 3프레임 체인 키스트로크 완전수용 0.97 → **0.42ms**,
  2배 과잉 3.59 → **0.98ms**.
- **overset 소비 상한 (P2)**: 스토리가 체인 용량을 크게 초과하면(overset)
  각 중간 프레임의 배치 패스가 잔여를 전부 방문해 `overflow++`로 카운트한다 —
  체인에서 F×O(N) 소비. 중간 프레임(`threadTail === false`, clamp 재배치 아님)은
  첫 overflow 라인 생성 시점에서 배치를 종료하고(컷 게이트 4사이트),
  `_captureThreadTail`이 cut 이후의 non-newline 잔여를 해석적으로 산출한다.
  overflow 라인의 글자는 어디에도 소비되지 않으므로(중간 프레임 overflow는 다음
  프레임이 재배치, DOM은 overflow 라인 span 미생성, print는 overflow 게이팅)
  배치 결과는 동일하고 잔여 방문만 제거된다. **tail 프레임과 비-스레드 문단은
  기존 경로 그대로다**(단일 프레임 기준선 byte-identical 보존 — 레거시 카운트는
  `\n` 미집계·+1 아티팩트가 있는 근사). 실측: 3프레임 체인 10배 과잉 타이핑
  5.18 → **2.02ms**(frameH=20), 12.98 → **4.40ms**(frameH=40).
- **프레임 단위 소비 구간 digest 스킵은 불건전 (거부된 접근)**: "프레임의
  소비 구간 `[contentFrom, nextFrom)` digest가 불변이면 그 프레임 재배치를
  스킵"하는 접근은 워드랩 eager lookahead와 금칙 밀어내기가 **구간 밖
  콘텐츠**(프레임 경계 너머)에 의존할 수 있어 기각했다 — 구간 내부만
  비교하면 스킵 판정이 sound하지 않다. 프레임 단위 스킵의 실질 효과는
  R-T2 게이트(입력 불변 프레임의 캐시 히트를 O(1)화)가 대신 수행한다.
- **스레드 프레임 배치 조회 (`findEnginesByIds`, P2-2)**: 체인 배치·DOM
  동기화·flush가 프레임마다 `findEngineById`(재귀 검색)를 호출하면 조회 수 ×
  트리 크기로 증폭된다 — `PageEngine.findEnginesByIds(ids)`가 트리를
  1회만 순회해 전 프레임 엔진을 수집한다(순회 순서·첫 일치 우선 시맨틱 동일).
  캐시가 아니므로 reparent/제거의 직접 splice(generation 미증가 변이 경로)에도
  무효화 문제가 없다 — generation 기반 id→engine 맵 캐시는 무효화 누수 위험으로
  기각했다.
- **overset 소비 상한 (P2 — 중간 프레임 한정)**: 스토리가 체인 용량을 크게
  초과하면(overset) 각 중간 프레임의 배치 패스가 잔여를 전부 방문해
  `overflow++`로 카운트했다 — 프레임당 O(N) 소비가 체인에서 F×O(N)으로
  증폭됐다. 중간 프레임(`threadTail === false`, clamp 재배치 아님)은 첫 overflow
  라인 생성 시점(컷 게이트: 라인 생성 루프·배치 루프 4사이트)에서 배치를
  종료하고, `_captureThreadTail`이 cut 위치 이후의 non-newline 잔여를 해석적으로
  산출한다 — overflow 라인의 글자는 어디에도 소비되지 않는다(중간 프레임
  overflow는 다음 프레임이 재배치하고, DOM은 overflow 라인 span을 생성하지
  않으며, print는 overflow 게이팅으로 제외된다). `overflow` 소비처는 `> 0`
  판정(테두리 게이트는 별도 라인 순회)이므로 중간 프레임의 정확 잔여 산출로의
  전환이 계약을 유지한다. **tail 프레임과 비-스레드 문단은 기존 경로 그대로다**
  (레거시 카운트 유지 — 실측상 `\n` 미집계·마지막 라인 +1 아티팩트가 있는
  근사이므로 스레드 중간 프레임만 정확 산출로 전환). 실측: 3프레임 체인
  10배 과잉 타이핑 5.18 → **2.02ms**(frameH=20), 12.98 → **4.40ms**(frameH=40).
- **flush 재진입 차단**: `_flushThreadRelayout`은 `_threadRelayoutFlushing`
  플래그로 재진입을 차단하고 종료 시 영향 프레임의 dirty 소진을
  assert한다. `render()` 진입의 스레드 재배치는 제거했다 — 초기 로드의
  model 시간차는 렌더 후 unsynced 판정(`_hasUnsyncedThreadtextFrames`)이
  방어한다.
- 검증: `verify-threading.mjs` [15]/[16] (layoutText 0회 실측),
  `verify-threading-browser.mjs` [5] (연속 10키 스트레스 dirty 소진).

검증: `npx tsx scripts/verify-threading.mjs` (165항목 — 비-스레드 회귀/단일 프레임
기준선/feed-forward/콘텐츠 무결성/런 슬라이싱/pull-back/extractData round-trip/
overset/thread 검증/슬라이싱 엣지/threadTail 마킹/**지오메트리 행렬 81조합**
(seam·단조성·커버·tail 유일성 일괄 + 이중 스킵 검출력 증명)/**childrenData
삼분 계약**(undefined 보존/`[]` 소거/제외 재주입)/**writeback 방어**(중복 소속
first-claim-wins)/**프레임 경계 금칙 코퍼스**(양쪽 행두금지·부호 run·trailing
space·블록 개행 — 새 경계 상태 판정)/**printPostData 패리티**(seam print 판·contentAbsRect 범위·
스토리 문자 동일성·getCharRect 좌표 일치·R8 로컬 오프셋=story[contentFrom]) 및
`npx tsx scripts/verify-threading-browser.mjs` (56항목 — 초기 로드 3계층 일치/
타이핑 전파 seam/테두리 tail 분기/round-trip 체인 동등/경계 clamp 화면 중복 없음,
브라우저 실측).

---

## 28. 문단 canvas 렌더 (기본 사양 — 2026-09-15 구현 완료, 문서 흡수 통합)

> 문단 렌더는 **canvas가 기본**이다. 구 `CANVAS_RENDERING.md`의 설계·구현·리스크
> 계약을 이 섹션으로 흡수 통합했다(문서 제거 — 2026-09-16 기본 사양 흡수).

### 28.1 렌더 모드와 편집 표면 (통합 계약 — 2026-09-17)

- `LayoutTextFrameElement.renderMode`(`'dom' | 'canvas'`) — 기본 `'canvas'`
  (`DEFAULT_PARAGRAPH_RENDER_MODE`, constants/defaults.ts). 호스트가 명시적
  `'dom'` 설정 시 DOM span 트리를 유지한다.
- **렌더 모드 = 편집 표면 (통합 계약)**: 편집 표면(DOM span 트리 ↔ canvas
  drawList)은 **renderMode를 그대로 따른다** — 별도의 유효 편집 모드 관문은
  존재하지 않는다. `'canvas'`면 포커스(편집) 문단도 canvas로
  편집하고, `'dom'`이면 DOM span 트리로 편집한다 (optimistic span·조합 span
  밑줄 등 DOM 전용 메커니즘 활성). 구 이원 상수(`DEFAULT_CANVAS_EDITING`)와
  하이브리드 게이트(`isFocused ? 'dom' : renderMode`)는 2026-09-17 상수 통합으로
  소거되었다 — 편집 표면은 런타임 토글이 아니라 렌더 모드에 따라간다.
  컨트롤러가 `'canvas'`에서 DOM 전용 메커니즘을 건너뛴다: (i)
  optimistic span 생성 스킵 — 커밋 전 시각 피드백은 `_debouncedRender`(rAF)의 엔진
  drawList 재생성이 담당(1프레임 지연 수용, 조합은 엔진 커밋 설계라 본문 갭 없음),
  (ii) 조합 밑줄은 엔진 rect 기반 overlay(`_renderCompositionOverlay` — shadow 소유
  div, mapper `getCharRect` mm→px 소비 — decoRects 조작 아님; **스레드 프레임의
  contentFrom 변환 계약**: `getCompositionMarkerRects` 입력은 프레임-로컬 plain
  오프셋이므로 컨트롤러가 story 절대 조합 오프셋을 `start - model.contentFrom`으로
  환산해 전달한다 — story 절대 원 전달은 2번째 프레임부터 조합 밑줄이 overset
  라인 잘못 위치에 그려진다. `verify-canvas-thread-editing.mjs` CT-1b), (iii) mapper의 컬럼
  폴백(`getLineRect`/`getFirstColumnRect`)이 엔진 게터(`genLineStyle`/
  `columnContents`) 기반으로 동작(§11.2 좌표 공간 계약 — `genLineStyle().top`은
  문단 로컬 mm, absTop 감산 금지). 검증: `verify-remount-canvas.mjs` + `verify-canvas-thread-editing.mjs`
  (canvas 편집 × 스레드 2번째 프레임 교차 — CT-1/2/3) + 전 편집 코퍼스
  (caret-parking·ime·parity·multicolumn은 canvas 모드에서 직접 통과).
- `render()`의 light DOM 교체는 `x-layout-column[] ↔ x-layout-canvas` 스왑이다 —
  히트 레이어·커서·selection 오버레이·textarea는 shadow root 소유라 스왑과 무관
  (EDITING_TEXT.md §5.0 조용한 전환 계약).

### 28.2 드로잉 명령 모델 (`src/engine/paragraph-canvas.ts`)

- `DrawCommand`(char/deco 유니온, mm 단위) + `buildTextFrameDrawList` 순수 함수
  (Node 검증 가능) + `TextFrameEngine.drawList` 해시 게이트 캐시 게터
  (`_computeLayoutInputHash` 히트 → O(1), `resetIncrementalState`에서 무효화).
- **runStyleRef 설계(§28 캐시 stale 방어)**: DrawCommand는 굵기·색상을 **내장하지
  않는다** — live `inlineStyle` + 문단 폴백 참조만 보유하고 페인트 시점에 해석한다.
  굵기/색상 주입은 레이아웃 해시 무영향이라 drawList 캐시가 stale 히트해도 페인트가
  최신 스타일을 해석한다 — stale 페인트가 구조적으로 불가능.
- 공백·탭 드로잉 생략, 오버플로 게이팅(print와 동일).
- **drawMode**(`'fillText' | 'glyph'`, 기본 `'glyph'`): §28.3의 메트릭 불일치
  리스크의 B안 — opentype 글리프 Path2D로 배치와 동일 소스 페인트. `drawMode`
  스위칭으로 A/B 병행, 폴백 폰트(글리프 없음)는 fillText로 자동 폴백.

### 28.3 리스크 레지스터 (영구 계약)

| 리스크 | 방어 |
| --- | --- |
| **드로잉 캐시 stale (굵기/색상)** | runStyleRef + 페인트 시점 해석 — 구조적으로 stale 불가 |
| fillText 메트릭 ≠ opentype advanceWidth → 배치 어긋남 | glyph path 경로(§28.2 B안) + `_charWidthMmFromFont`가 opentype 소유라 드로잉도 동일 소스 |
| 폰트 로드 전 그리기 (폴백 폰트 페인트) | 폰트별 `FontFace.loaded` 게이트 — `document.fonts.ready`는 1회 해석이라 후행 폰트를 커버하지 못한다 |
| **canvas 메모리·DPR** | (a) 총 해상도 배율 = 호스트 scale × devicePixelRatio, 총 캡 ≤4 (200% × 레티나 2 커버 — `MAX_DEVICE_PIXEL_RATIO`, canvas.element.ts), (b) backing store는 로컬 px + 호스트 scale은 CSS transform(DOM 경로와 동일 컴포지팅) — paint가 `_findHostScale()`로 EditManager.scale을 덕 타이핑 해석, scale≠1 호스트에서도 배치 등가 해상도 담보(150~200% 확대 흐림 방지), scale 미발견 시 1(기존 동작), (c) `matchMedia('(resolution)')` 변경 시만 재페인트 + `EditManager.setScale()`의 전 문단 `markStructureChangedAndRender()` 경로가 scale 변경 재페인트를 소유, (d) parkPage 언마운트 시 canvas 해제 |
| **걸침 클립** | 걸침 ON 문단의 canvas 경계를 행두 돌출량(`-swidth`)만큼 확장 (bleed) |
| **뷰포트 밖 fill 생략 후 재노출 미복구** | 문단 단위 `IntersectionObserver`(`canvas.element.ts _watchViewport`) — `isIntersecting` 전환 시 `paint()` 재호출. 스크롤·호스트 `transform: scale` 줌은 `paint()`를 재호출하지 않으므로(페이지 가상화 `PageMountManager`의 IO는 페이지 단위만 감시), IO 없이는 화면 밖 fill 생략 후 재노출 문단이 빈 캔버스로 남는다 (결함 — 2026-10-09 실측). 재페인트 여부는 `paint()` 내부 스킵 게이트(`offscreen:` 키)가 소유한다. 2px 히스테리시스 밴드(PageMountManager와 동일 — fractional px flapping 방지) |
| 조합(IME) 중 재그리기 지연 | 조합은 엔진 즉시 커밋 설계 — canvas 편집 모드에서도 조합 밑줄은 엔진 rect overlay 경로 |
| DPR·transform: scale 흐림 | canvas 해상도 = mm×ppm×devicePixelRatio, `EditManager.scale` 계약 적용 |
| **이벤트 계약 소실** | canvas 모드에서도 `render-complete`/`render-error` 동일 발화 + `:host` inset 오버플로 표시 유지 |
| 접근성(스크린리더·검색) | canvas 문단 a11y 히든 텍스트 레이어 병기(`div[aria-hidden="false"]`) + DOM 모드 폴백 |
| 워커·오프스크린 유혹 | **Web Worker 재시도 금지** (PERFORMANCE §11.1) — paint는 메인 스레드 |

### 28.4 Oracle 리뷰 금지 6건 (영구)

1. DrawCommand에 굵기/색상 내장 + 레이아웃 해시만 캐시 무효화 — §28.2 runStyleRef
   위반 (stale 페인트 재발).
2. baseline을 DOM rect bottom에서 역산 — 엔진 게터(`getCharBaselineMm`/명령 내장
   baseline)만 소비 (단일 소스 위반 — RULES §3).
3. 커밋 전 텍스트(IME 조합·optimistic)를 decoRects/columnContents로 시각화 —
   불가능. **canvas 편집 모드(기본, `renderMode='canvas'`)에서도 유효**:
   조합 텍스트는 `model.textContent` 즉시 커밋 설계(EDITING_TEXT.md §6.2)라 엔진이
   배치한다 — decoRects 시각화 아님. optimistic span은 canvas 편집 모드에서 생성
   자체를 스킵한다(rAF 엔진 커밋으로 대체 — 1프레임 지연 수용). 조합 밑줄은 엔진
   rect **읽기 전용 소비** overlay(`_renderCompositionOverlay`)로 그린다 —
   decoRects 조작·새 좌표 공식 아님.
4. 좌표 공식 분기 — canvas 드로잉은 엔진 게터(printPostData/charOffsets/decoRects)
   만 소비한다. 새 좌표 계산 추가 = 단일 소스 붕괴.
5. DOM span 트리 제거 — DOM은 상시 참조 구현(`verify-canvas-parity`의 비교 기준) +
   편집 표면 + 접근성 폴백. 철거는 시기상조이자 구조적 비목표.
6. `verify-canvas-parity` FAIL 상태에서의 다음 작업 진행.

### 28.5 검증망

| 스크립트 | 소유 |
| --- | --- |
| `verify-canvas-drawlist.mjs` (31항목, Node DOM-free) | drawList 순수 함수·캐시 게이트·runStyleRef |
| `verify-canvas-parity.mjs` (31항목) | DOM↔canvas 렌더·클릭 매핑·선택 rect 패리티 (DOM = 상시 참조 구현) |
| `verify-remount-canvas.mjs` (19항목) | 가상화 재부착 × 렌더 모드 = 편집 표면 (canvas 편집) |
| `verify-visual-render.mjs` (F 시나리오) | canvas 뷰포트 재노출 재페인트 — 화면 밖 문단 fill 생략 후 스크롤 재노출 시 backing store 잉크(alpha) 복구 (문단 IO `_watchViewport` 회귀 방어) |
| `benchmark-browser.mjs` 8f | canvas 모드 성능 실측 (타이핑 p95 0.5ms — DOM과 동등 이하) |

### 28.6 체인 분할 (스레드 성능의 구조 레버 — 구현 완료)

문단 canvas 전환의 성능 근거였던 페이지 구조 감사의 마지막 구조 레버. **옵션 B
(자동 감지 분할) 구현 완료(2026-09-15)**: `src/engine/auto-thread-splitter.ts`
(`collectAutoThreadChains` — group-article 감지 → body 프레임을 `contentUid`(기사
UID) 우선·프레임 id 폴백 그룹핑키로 기사별 체인 조립, 순수 함수 DOM-free) +
`DocumentEngine._ensureAutoThreads()`(`layout()` 진입 시 **증분 materialize** —
기존 stories의 프레임 전체를 claimed로 제외하고 **미클레임 기사 체인만 append**한다.
동일 id의 기존 체인은 재생성하지 않는다). 수동 스레드 편집(§28.7)과 공존하며,
수동 연산이 파생한 스토리는 `story-*` id를 받으므로(§28.7 id 규칙) 재수집이
사용자 편집을 되돌릴 수 없다. **stories 없음/빈 문서는 기존과 byte-identical**
(전량 수집). 감지 근거는 Place Gun이
기사 주입 시 기록하는 `role === 'group-article'` + `contentUid` — UI 워크플로에서
주입된 기사가 자동으로 스레딩된다. story 무발명(`content: undefined` → head
`textContent` 폴백), materialize-once identity(writeback 대상 객체 재사용), 보수
게이트 5종(≥2프레임/기존 stories 제외/id 없는 문단 제외/빈 기사 제외/독립 콘텐츠
보호). 검증: `verify-chain-split.mjs`(33항목) + threading/virtualization/dom-diff
전수 PASS. 스레드 체인 데이터 계약은 §26/§27 참조.

### 28.7 스레드 편집 API (수동 스레딩 — P0)

편집 화면에서 사용자가 프레임 간 스레드를 생성·해제·분할할 수 있는 데이터
경로. **순수 변환은 `src/engine/thread-edit.ts`가 단일 소스**이며(원본 배열·
스토리 객체 불변, 변경 스토리만 새 객체), 커밋은 `LayoutDocumentElement.stories`
setter(독립 페이지는 `LayoutPageElement.stories` setter)가 담당한다. 편집
파사드는 `EditManager`의 `linkTextFrames`/`unlinkTextFrame`/`splitThread`/
`getThreadState`다.

**연산 의미론 (InDesign 패리티 + 본 엔진 계약)**

| 연산 | 의미론 |
| --- | --- |
| `linkTextFrames(source, target, {position})` | 대상 프레임을 소스 스토리에 `after`(out-port) / `before`(in-port prepend) 삽입. 소스 무소속이면 신규 2프레임 스토리. **대상은 자기 콘텐츠가 비어 있어야 한다**(텍스트 소실 금지) — 아니면 `target-has-content` 거절. 대상이 타 스토리 소속이면 `target-threaded` 거절(P6 병합). 1프레임 대상 스토리는 용해 후 편입. |
| `unlinkTextFrame(target)` | 단일 프레임 excise. 잔여 체인의 `content` 불변(텍스트 재류, tail 오버셋 가능). 결과 체인이 1프레임이면 **스토리 유지**(자동 분할 재클레임 방지 — `StoryEngine.validate` ≥1). 0프레임이면 스토리 제거. |
| `splitThread(target, at)` | 경계 분할. **상류 content 불변**(오버셋 보존), **하류는 신규 스토리 `content: ''`** — `content: undefined`면 step-1 폴백(`thread.content ?? head.textContent`)이 분할 전 텍스트를 되살리므로 반드시 명시적 빈 문자열이다. 경계 무효(체인 끝)는 `invalid` 거절. |

**id 규칙**: 연산으로 파생된 스토리 id가 없거나 `auto-thread-*`이면
`story-{uuid}`로 교체한다. 근거: (a) id 없는 스토리는 재정렬 시
`threadKeyOf`/`originOf` 매칭이 깨져 writeback이 소실되고, (b) `auto-thread-*`는
"수정되지 않은 자동 체인" 전용으로 예약되어야 자동 수집(§28.6)이 사용자 편집을
되돌리지 않는다.

**커밋 경로 (freeze 세만틱)**: 연산은 `engine.data.stories`(명시 + materialize된
자동 체인 전체)를 읽어 수정하고 **결과 전체를 `_threads`에 커밋**한다. 스토리
배열에서 사라진 체인의 프레임 엔진은 feed-forward가 주입한 story 전체
`textContent`를 보유하므로, 전체 커밋 + 방출 프레임 초기화(`release-thread-frames.ts`
— `updateThreadContext({contentFrom:0, isThreadtextFrame:false})` + `textContent=''`
+ `layoutText`)가 **중복 렌더를 구조적으로 차단**한다. 첫 수동 연산 시점의 자동
체인은 `_threads`로 freeze(명시화)되어 writeback이 영속된다.

**공통 절차 (모든 연산)**

1. 대상 해석 — `LayoutTextFrameElement` 직접 / `LayoutFrameElement`는 첫
   `TextFrameEngine` / 단락 id. 포트 표시는 `contentType === 'text-frame'`(직계 자식
   단일 단락) 프레임으로 한정한다 — 중첩 `frame>frame>text`는 포트 미표시, API는 동작.
2. `confirmThreadChain()` — 대기 중 flush를 소진해 최신 체인 배치를 보장한다.
3. 교차 스레드 선택 정리 — 활성 thread selection의 스토리가 변경 대상이면
   `clearThreadSelection()` (stale mask 방지, §1.10 v2 강등 계약).
4. `engine.data.stories ?? []` 읽기 (명시 + materialize된 자동 전체).
5. 변경 스토리만 새 객체(무변형 스토리는 동일 참조 유지 — writeback identity 보존).
6. `documentElement.stories = newArray` 전체 커밋.
7. `threadChange` 디스패치 후 `true` 반환.

**v1 범위 / 비목표**

- **포함**: link/unlink/split 데이터 연산, in/out 포트, 포트 드래그·STICKY·더블클릭
  분할, 선택 스코프 연결선(크로스페이지 엣지 스텁 포함), 호스트 메뉴/리본/오버셋 칩/
  단축키/프리퍼런스, undo 통합(`threadChange` → `handleMutation`).
- **비목표(v1)**: 스토리 에디터, autoflow(오버셋 시 면 자동 추가), 걸침 프레임의 신규
  생성 경로(기존 걸침 프레임은 스레딩 대상), 마스터 페이지 자동 연결.
- **P6 후속**: 스토리 병합(merge), 동일 스토리 재정렬, 호버 스토리 하이라이트,
  "모든 스레드 표시" 토글, STICKY 빈 캔버스 클릭 생성, 걸침 오버레이 면 뱃지.

**엣지 케이스**

| # | 상황 | 동작 |
|---|---|---|
| 1 | link `source === target` | reject `self` |
| 2 | target이 소속(동일/타 스토리) | v1 reject `target-threaded` (P6 merge/reorder) |
| 3 | source·target 모두 무소속 | 신규 2프레임 스토리 |
| 4 | in-port 드래그(prepend) | source **앞에** splice |
| 5 | unlink head | head 방출(빈), 잔여 체인이 content 재류 시작 |
| 6 | unlink tail | 방출 + 새 tail 오버셋 가능(빨간 + 자동) |
| 7 | unlink 결과 1프레임 | **스토리 유지**(클레임 보호, 시각적 무소속) |
| 8 | split 경계 무효(tail 뒤/head 앞) | reject `invalid` |
| 9 | split 후 양쪽 ≥1 | 상류 content 불변(오버셋 보존), 하류 빈 신규 스토리 |
| 10 | stale id(삭제된 프레임) | 연산 대상 스토리에서만 이번 기회 정리(`findEnginesByIds` 해석 실패분) |
| 11 | lock 프레임 | 선택 불가 → 포트 미표시; API 직접 호출 시 reject `locked` |
| 12 | parked 면의 프레임 | UI 경로(드래그/포트) 비대상; API는 엔진 트리로 정상 동작(writeback도 parked head에 기록) |
| 13 | 걸침 프레임 | wide 단일 요소 — 포트=걸침 rect 코너, 용량=전체 폭 |
| 14 | 회전 프레임 | 포트는 shadow 상속으로 공짜 회전, 연결선 끝점은 `absTransform` 코너 |
| 15 | 텍스트 편집 세션 중 링크 | 편집 상태 불개입; 교차 thread selection만 정리 |
| 16 | 활성 배치(place gun) | 포트 비활성(표시·컨트롤러 무시) |
| 17 | insert 모드 중 포트 mousedown | LEC 가드가 insert 위임보다 **앞서** 차단 |
| 18 | undo/redo | `element.data` 재주입 경로 — stories 포함 snapshot round-trip(`pageDataEqual` JSON 비교) |
| 19 | 타 기사(contentUid) 프레임 간 수동 링크 | 허용. 각 기사 잔여 프레임은 자동분할이 **별도 체인으로 재수집** |
| 20 | 사전 수동 스레딩된 프레임에 place-gun 주입 | 기존 content setter 가드로 무시 — **"배치 먼저, 스레딩 나중"** |
| 21 | 1프레임 스토리 링크 | 해당 스토리에 append(신규 스토리 아님) |
| 22 | link 직후 자동분할 재클레임 | 수정 스토리 id가 `story-*`로 교체되어 claimed → 재클레임 불가 |
| 23 | 첫 수동 연산 시점의 타 기사 자동 체인 | freeze — 전체 커밋으로 `_threads`에 편입, id `auto-thread-*` 유지 → 이후 writeback 영속 |

**구현·검증 이력**

| 단계/커밋 | 내용 | 검증 |
|---|---|---|
| P0 | 엔진 데이터 API(stories setter, link/unlink/split, getThreadState) + `_ensureAutoThreads` 증분 게이트 + `threadChange` + 앱 undo 리스너 | `verify-thread-link` **52** + browser **19** |
| P1 | 포트 DOM/상태/CSS + LSC·LEC·dblclick 가드 | `verify-thread-port` **13** |
| P2 | `ThreadLinkController`(드래그/STICKY/더블클릭 분할/프리뷰/억제) | `verify-thread-link-drag` **26** |
| P3 | 연결선 오버레이(선택 스코프·크로스페이지 스텁) | `verify-thread-connector` **13** |
| P4 | 빈 캔버스 드롭 → 새 프레임 생성 후 즉시 연결 | drag 6-1~6-6 |
| P5 (`7fd4b86`) | 호스트 UI(컨텍스트 메뉴·리본·오버셋 칩·단축키·메타데이터) | 앱 vitest **169/169** |
| P5.1 (`6c5e44c`) | 리사이즈/패딩 지오메트리 전파 — `force` 재배치·`storyPlainLen` 개행 포함 | `verify-threading` **165** |
| P5.1 (`bca497c`) | 경계 금칙 최소 이동량(`_visibleTail`) | `verify-threading` 141(경계 코퍼스 23) |
| P5.1 (`f9f3aa7`) | 엔터만 있는 라인 소유권(`_plainOffsetToContentsPos`) | `verify-thread-blank-lines` **24** |
| P5.1 (`f670233`) | clamp 캐시 키/중복·`clampTruncated`·clamp 줄 justify | `verify-threading` 165 + browser **56** |
| P5.1 (`0efde65`) | 스레딩 × 가상화 상태 보존/오버셋 재계산 | `verify-threading-virtualization` **16** |
| 인접 (`f881daf`) | Alt+드래그 복제 전 자손 id 재발급(`cloneFrameDataWithNewIds`) | `verify-alt-drag-clone` **35** |

**구현 위치**: `src/engine/thread-edit.ts`(순수 변환) · `src/engine/{document,thread,text-frame,paragraph-hanging,paragraph-canvas}-engine.ts`(증분 게이트·force·경계 교정/clamp) · `src/components/layout/{document,page,frame}.element.ts`(setter·포트·force 예약) · `src/edit/{edit-manager,thread-link-controller,layout-selection-controller,layout-edit-controller}.ts` · `src/utils/{release-thread-frames,thread-connector,thread-relayout-coordinator,clone-layout-data}.ts` · `src/types/edit/thread-change.type.ts`. 호스트 UI 배선은 `apps/cts/layout/ARCHITECTURE.md` "Thread Editing UI".

**알려진 제한**: 포트가 코너 리사이즈 핸들을 덮는다(엣지 핸들 6개로 리사이즈 — InDesign 동일). STICKY(클릭) 빈 캔버스는 프레임을 생성하지 않는다(v1, 드래그만 생성). STICKY 커서 썸네일은 생략(라인+하이라이트만). v1 링크 대상 = 무소속/1프레임 스토리만(병합·동일 스토리 재정렬 미지원). 크로스페이지 연결선은 엣지 스텁(면 번호 뱃지 없음). 사전 수동 스레딩된 프레임은 place-gun 주입이 기존 content setter 가드로 무시된다. 시각 토큰(`#4a90d9`/10px)은 디자인 시스템 확정 시 교체 가능.

**이벤트**: `threadChange` (`kind: link|unlink|split|reject`) — 호스트 undo
히스토리(`pageData`에 stories 포함)와 포트/연결선 UI 갱신의 단일 신호.
검증: `verify-thread-link.mjs`(52항목 — 연산 의미론/불변성/엔진 재배치/공존) +
`verify-threading.mjs`/`verify-chain-split.mjs`/threading-browser 계열 전수 PASS.

#### 표시/숨김 프레임 (visibility — 숨김은 텍스트를 소비하지 않는다)

엔진 계약 요약은 `ENGINE.md` §16.6, 편집 표면은 `EDITING_LAYOUT.md` §15가
소유한다. 스레딩 관점의 핵심만 여기 기록한다.

- **스킵 집합**: `StoryLayoutOptions.skiptextFrameIds` — `DocumentEngine._layoutThreads`가
  `PageEngine.collectHiddenTextFrameIds()`(자신/조상 숨김 서브트리)를 합산해 전달한다.
- **0자 배치**: 숨김 프레임은 `contentFrom` 유지 + `tailClampFrom = contentFrom`으로
  배치를 끊는다(소비 0, tail=시작점). `textContent`를 비우지 않아 head가 story
  소스인 경로에서도 story가 소실되지 않는다.
- **시그니처**: 스킵 집합은 `_skipSigByThread`로 배치 입력에 포함한다 — 토글이
  `_threadInputUnchanged`에 감지되지 않는 것을 막는다.
- **경계 금칙 교정**: 숨김 프레임을 건너뛰고 직전 **가시** 프레임과 교정하며,
  이동한 시작점을 사이 숨김 프레임들에 재적용한다(`contentFromChain` 동기).
- **재렌더**: `requestThreadRelayout(id, force=true, renderSources=true)` —
  `renderSources`가 "소스는 편집 파이프라인이 렌더했다"는 스킵을 우회해 숨김 해제
  프레임 자신도 DOM 렌더한다. 컨테이너에 여러 스토리 문단이 있으면 전부 예약한다.
- **무변경**: `stories[].content`·소속·`memberIds`·lockup 레지스트리. 용량 감소는
  가시 tail의 overset으로만 나타난다.
- **연결선**: 페이지/문서 레벨 세그먼트 모두 자신·조상 숨김이면 생략한다.

---

#### 문단 블록(`\n`) 스타일 · 문단 5필드 · 문자 스타일 (`characterStyleName`)

- **7층 유효 스타일 해석** (`src/engine/style-resolver.ts`):
  1. `inheritStyle` (문서/페이지 상속) → 2. 프레임 `styleName` (`'paragraph'`) → 3. 프레임 로컬 `textStyle`/`paragraphStyle` → 4. 블록 `paragraphs[b].styleName` (`'paragraph'`) → 5. 블록 `paragraphs[b].paragraphStyle`/`textStyle` → 6. 런 `characterStyleName` (`'character'`, `textStyle`만 병합) → 7. 런 인라인 `textInlineStyle`.
- **블록별 기하 & 후처리**:
  - `ParagraphStyle`의 `spaceBefore`, `spaceAfter`, `leftIndent`, `rightIndent`, `firstLineIndent`(음수=내어쓰기)는 모두 mm 단위(기본값 `0`, 직렬화 `omit-when-undefined`)로 블록 단위 해석되며, `lineSpaceAfterMm`으로 DOM/Canvas/Print Y 좌표를 일관 누적한다(컬럼 첫 줄 `spaceBefore` 생략). 레거시 비율 `indent` 및 `DEFAULT_INDENT`는 영구 제거되었다.
  - `wordWrap`, `hangingPunctuation`, 블록 기저 `fontSize` 역시 `line.blockIndex` 기준으로 `_applyLineBreakRules`, `paragraph-hanging.ts`, `_computeLineMaxFontSize`에 반영된다.
- **캐시·스레딩**:
  - `computePrefixHashKey`, `_paragraphBlockHashSegs`, `set paragraphs`가 `styles`, `paragraphs`, 5개 기하 필드를 포함하고 `_prefixCache`를 무효화한다.
  - `StoryData.paragraphs`는 스레드 체인 내 프레임 간 블록 스타일을 손실 없이 feed-forward 한다.

---

## 29. 다단 구분선 (Column Rule — `TextFrameData.columnRule`)

> 구 `docs/DTP_PREVIEW_OPACITY_COLUMN_RULE_IMPLEMENTATION_PLAN.md`(Track C 일부)는 구현·검증 완료 후 이 섹션으로 흡수·제거되었다.

다단 텍스트 프레임의 단(column) 사이에 세로 구분선을 그리는 기능. `TextFrameData`에는 `column`/`gap`만 있고 단 사이 세로 구분선 모델/렌더러/PDF 출력이 없었으므로 이를 추가한다. 프레임 내 텍스트 인셋(`paddingTop/Right/Bottom/Left`)은 기구현이므로 구분선·수직 균등 배치가 `contentAbsRect`(`absHeight - paddingTop - paddingBottom`) 기준으로 정확히 계산되는지 확인하는 스코프다.

### 29.1 데이터 모델 (`omit-when-undefined` / `omit-when-empty`)

```typescript
export type TextFrameColumnRule = {
  /** 구분선 두께 (mm). 0 이하이면 비표시 */
  width: number;
  /** 구분선 색상 (`ColorRegistry` CMYK 키 이름) */
  color: string;
  /** 선 스타일. 기본값 `'solid'` */
  style?: FrameBorderStyle; // 'solid' | 'dotted' | 'dashed'
  /** 상단 인셋 오프셋 (mm, 양수면 위에서 안쪽으로 축소). 기본값 0 */
  insetTop?: number;
  /** 하단 인셋 오프셋 (mm, 양수면 아래에서 안쪽으로 축소). 기본값 0 */
  insetBottom?: number;
};
```

- `TextFrameData.columnRule?: TextFrameColumnRule` — `undefined` 또는 `width <= 0`이면 직렬화·`PrintPostData`에서 키 생략(**omit-when-undefined**).
- `PrintPostData.columnRules?: PrintPostColumnRule[]` (**omit-when-empty**):
  ```typescript
  export type PrintPostColumnRule = {
    x: number;       // 시작 X (mm, 회전 시 변환 원점 기준 로컬 또는 절대 좌표)
    y1: number;      // 상단 Y (mm)
    y2: number;      // 하단 Y (mm)
    width: number;   // 두께 (mm)
    color: CMYKColor;
    style: FrameBorderStyle;
  };
  ```

### 29.2 엔진 기하 계산 (`TextFrameEngine.computeColumnRuleSegments()`)

- `rule = this._data.columnRule`; `!rule || rule.width <= 0 || this._columnWidths.length < 2`면 `[]`.
- `parentH = this._inheritStyle?.parentHeight ?? 0`; `y1 = Math.max(0, rule.insetTop ?? 0)`; `y2 = Math.max(y1, parentH - Math.max(0, rule.insetBottom ?? 0))`; `y2 <= y1`이면 `[]`.
- 각 단 경계 $i \in [0, K-2]$: `x = columnLeftOffset(i) + _columnWidths[i] + _gaps[i] / 2` → `{ x, y1, y2, width, color, style }` 방출.
- **`paragraph-print.ts` (`buildTextFramePrintPostData`)**:
  - 무회전: `x = absLeftMm + seg.x`, `y1 = absTopMm + seg.y1`, `y2 = absTopMm + seg.y2`.
  - 회전: `PrintPostData<TextFrameData>`의 `rect`/`rotation` 규약과 동일하게 변환 원점 `entryOrigin` 기준 상대 좌표(`absTransform` — 기존 `decorations` 좌표 변환 패턴과 100% 동일).
  - `columnRules.length > 0`일 때만 `PrintPostData`에 `columnRules` 키 포함(omit-when-empty).

### 29.3 DOM 렌더링 (`text-frame.element.ts`)

- `TextFrameElement`에 `columnRule` getter/setter 및 `_model.data` 비교(`structureUnchanged` 또는 별도 스타일 갱신) 반영.
- Shadow DOM 내부에 `<div data-column-rules>`(또는 `<svg data-column-rules>`) 컨테이너로 `computeColumnRuleSegments()` 결과를 렌더(`pointer-events: none`, `zIndex: 0`).
- 각 구분선: `left: ${seg.x}mm; top: ${seg.y1}mm; height: ${seg.y2 - seg.y1}mm; width: 0; border-left: ${seg.width}mm ${seg.style} ${cssColor}; transform: translateX(-50%);`(또는 SVG `<line>`으로 `solid`/`dashed`/`dotted` 정밀 패리티).

### 29.4 PDF 렌더링 (`apps/pdf-gen` `render-pdf.ts`)

- `drawBorderTextItems` 내 `type === 'text-frame'` 분기에서 `columnRules` 존재 시 각 rule을 `drawLine`(`@publix/imaging`)으로 그린다(`rect: { x: rule.x, y: rule.y1, width: 0, height: rule.y2 - rule.y1 }` 또는 수직선 좌표, `strokeWidth: rule.width`, `strokeStyle: rule.style`, `color: rule.color`, `rotation`, `opacity`).

### 29.5 DO NOT

1. 1단 프레임에 `columnRule` 설정 시 세그먼트 0개(렌더/인쇄 미방출)를 보장해야 한다.
2. `columnRule` 미설정 문서의 `extractData`/`printPostData`에 `columnRule`/`columnRules` 키를 방출 금지(byte-identity).
3. 회전·걸침 프레임에서 구분선 좌표를 `decorations`와 다른 변환 규약으로 처리 금지(단일 변환 경로).

검증: `packages/layout-element/src/engine/column-rule.test.ts` · `apps/pdf-gen/src/document-pdf/column-rule.test.ts`.

---

## 30. 수직 균등 배치 (`verticalAlign: 'justify'`)

> 구 `docs/DTP_PREVIEW_OPACITY_COLUMN_RULE_IMPLEMENTATION_PLAN.md`(Track C 일부)는 구현·검증 완료 후 이 섹션으로 흡수·제거되었다.

`VerticalAlign`은 기존 `'top' | 'center' | 'bottom'`뿐이었다. `'justify'`를 추가해 컬럼 내 가시 라인들을 컬럼 높이에 **균등 분배**(라인 간 간격 균일 확장)한다.

### 30.1 데이터 모델

- `paragraph-style.type.ts`: `export type VerticalAlign = 'top' | 'center' | 'bottom' | 'justify';` — 기존 기본값 `'top'`/`undefined` 동작 불변, `'justify'`일 때만 신규 분기.

### 30.2 엔진 수직 배치 공식 (`TextFrameEngine`)

- 기존 `_computeAlignOffsetMm(column, effectiveColumnHeightMm, baseFontSizeMm, columnHeightMm)`는 단일 `alignOffsetMm`만 반환하므로, 신규 메서드로 확장한다:
  ```typescript
  public _computeColumnVerticalLayoutMm(
    column: TextLineData[],
    effectiveColumnHeightMm: number,
    baseFontSizeMm: number,
    columnHeightMm: number,
  ): { alignOffsetMm: number; lineExtraGapMm: number }
  ```
- 계산 규칙($N$ = `visibleLineCount`, `contentHeightMm` = 기존과 동일):
  - `'center'`: `{ (columnHeightMm > contentHeightMm ? (columnHeightMm - contentHeightMm) / 2 : 0), 0 }`
  - `'bottom'`: `{ (columnHeightMm > contentHeightMm ? columnHeightMm - contentHeightMm : 0), 0 }`
  - `'justify'`: `visibleLineCount >= 2 && columnHeightMm > contentHeightMm`이면 `lineExtraGapMm = (columnHeightMm - contentHeightMm) / (visibleLineCount - 1)`, `alignOffsetMm = 0`; 그 외($N \le 1$ 또는 넘침/꽉 참) `{ 0, 0 }`(상단 정렬과 동일).
  - `'top'`(기본): `{ 0, 0 }`.
- **모든 라인 Y 좌표 소비처 일괄 업데이트**(반드시 빠짐없이 통합):
  1. `genLineStyle(columnIndex, lineIndex)`: `top = ${alignOffsetMm + cumulativeTop + lineIndex * lineExtraGapMm}mm`
  2. `getCharRect(sourceOffset)`
  3. `getSelectionRects(start, end)`
  4. hit-test(`_hitTestColumn` 등 `_computeAlignOffsetMm` 호출부)
  5. `paragraph-print.ts` (`buildTextFramePrintPostData` — 1차/2차 패스 모두)
  6. `paragraph-canvas.ts` (라인 top 계산부)

### 30.3 오버랩(텍스트 회피)·걸침 상태 필수 연동 계약

- **Prefix Cache 우회 가드**: 기존 `verticalAlign !== 'center' && verticalAlign !== 'bottom'` 조건(캐시 조회·빌드)을 `... && verticalAlign !== 'justify'`로 확장한다(`justify`는 라인 추가/높이 변화 시 전체 라인 Y 위치와 오버랩 회피 영역이 재계산되므로 prefix cache 우회 필요).
- **2패스 재조판 확장** `_layoutColumnsPass(alignOffsetsMm, lineExtraGapsMm?)`: 컬럼 `lineIndex`번째 라인 Y 추정 시 `alignOffsetsMm[curColumn] + lineIndex * (lineExtraGapsMm?.[curColumn] ?? 0)`를 반영해 `_detectTextWrapWithCache`에 전달되는 `lineRectMm.top`이 정확히 갱신 → 오버랩 객체 충돌 회피 영역이 새 Y 좌표 기준으로 재계산된다. 재조판 루프(최대 3회) 조건을 `verticalAlign === 'center' | 'bottom' | 'justify'`로 확장하고 `prevLineCounts`뿐 아니라 `lineExtraGapsMm` 수렴 여부도 확인한다.
- **타원(`shape: 'ellipse'`)·둥근 모서리(`borderRadius`)**: 갱신된 `lineRectMm.top`으로 코너/타원 현(chord) 좌우 인셋을 계산하므로 `justify`로 내려간 줄도 경계를 벗어나지 않는다.
- **걸침 프레임(Cross-Page Span)**: 걸침 `TextFrameEngine`은 소유 면·건넌 면의 모든 `overlayEngines`와 스프레드 기준 `parentAbsRect`를 주입받아 조판하므로, 위 `_layoutColumnsPass` 갱신만으로 건넌 면 오버랩 객체도 동일 회피한다. 인쇄 시 `buildTextFramePrintPostData`가 `chars`/`decorations`/`columnRules`를 산출하며 걸침 스니펫(`crossPageSnippets`)은 `PrintPostData<TextFrameData>` 단위를 면 경계로 평행이동·클립해 그리므로 수직 균등 배치·다단 구분선 모두 DOM과 100% 패리티를 유지한다.

### 30.4 UI · DTO

- `@publix/layout-editor`: `text-style-ribbon-group.tsx`/`text-style-panel.tsx`/`text-style.ts`/`text-style-briefing.tsx`/`text-style-dialog.tsx`/`page-setting-dialog.tsx`의 `VERTICAL_ALIGN_OPTIONS`·라벨 맵에 `{ value: 'justify', label: '균등 배치', icon: <AlignVerticalSpaceAround /> }` 추가.
- `packages/dto/src/agent/layout-op.schema.ts`: `ParagraphStyleSchema.verticalAlign` enum에 `'justify'` 추가.

### 30.5 DO NOT

1. `verticalAlign: 'justify'`가 `_computeAlignOffsetMm` 단일 소스를 우회해 별도 Y 계산을 만들지 않는다(단일 소스).
2. prefix cache 우회 조건에서 `justify` 누락 금지(캐시 stale 배치 유발).
3. 1줄($N=1$) 또는 넘침($contentHeightMm >= columnHeightMm$)일 때 `lineExtraGapMm === 0`(상단 정렬과 동일)을 보장.

검증: `packages/layout-element/src/engine/vertical-justify.test.ts`.

---

## 31. 글머리 기호 및 번호 매기기 (Bullets & Numbering)

> 구 `docs/BULLETS_AND_NUMBERING_DESIGN.md`는 구현·검증 완료 후 이 섹션(엔진 계약)과 `EDITING_TEXT.md`(편집), `FEATURES.md`·`STYLE_AND_COLOR_EDITING.md`(UI)로 흡수·제거되었다.

### 31.1 확정된 제품 결정

1. **가상 파생 마커(Virtual Marker)**: 마커 문자열(`• `, `1. `)을 `content`에 삽입하지 않는다. `content`는 순수 본문 텍스트만 유지하고, `ParagraphStyle.listStyle`을 기반으로 `TextFrameEngine`이 레이아웃 시점에 마커 문자열·스타일·좌표를 파생(`TextLineData.listMarker`)한다.
2. **계층형 다단계 번호**: 단일 레벨뿐 아니라 상위 레벨 카운터를 `.`으로 결합하는 계층형 번호(`1.`, `1.1.`, `1.1.1.`)를 포함한다.
3. **정렬별 마커 배치(InDesign 개선 모델)**: `left`/`justify`는 좌측 내어쓰기 슬롯(`indentMm`)에 본문 시작선을 수직 정렬하고 마커는 `markerAlign`에 따라 정렬. `center`/`right`는 좌측 슬롯 고정을 해제하고 첫 줄의 `[마커 + gapMm + 첫 줄 본문]` 전체를 하나의 정렬 폭으로 계산한다.
4. **Byte-Identity**: `listStyle` 미지정 문서는 직렬화·해시·레이아웃·렌더·PDF가 기존과 1바이트도 다르지 않다(`omit-when-undefined`).

### 31.2 데이터 모델 (`ListStyleConfig`)

```typescript
export type ListMarkerType =
  | 'bullet' | 'decimal' | 'lower-alpha' | 'upper-alpha' | 'lower-roman' | 'upper-roman';
export type ListMarkerAlign = 'left' | 'center' | 'right';

export type ListStyleConfig = {
  type: ListMarkerType;
  bulletChar?: string;        // type==='bullet' 전용. 기본 '•' (U+2022)
  level?: number;             // 0..8 정수. 기본 0
  hierarchical?: boolean;     // type!=='bullet'. true면 0레벨부터 현재 레벨까지 '.' 결합(1.1., 1.a.)
  format?: string;            // '{n}' 플레이스홀더 치환. 기본 '{n}.'
  startAt?: number;           // 1 이상. 현재 레벨 카운터 리셋 + 하위 레벨 초기화
  indentMm?: number;          // 레벨당 기본 들여쓰기·마커 슬롯 기준 폭. 기본 DEFAULT_LIST_INDENT_MM(5)
  gapMm?: number;             // 마커 우측 끝~본문 첫 글자 간격. 기본 DEFAULT_LIST_GAP_MM(2)
  markerAlign?: ListMarkerAlign; // left/justify 문단의 슬롯 내 마커 정렬. 기본 'left'
  markerStyle?: Partial<TextStyle>; // 마커 전용 스타일 오버라이드(미지정 속성은 블록 첫 글자 스타일 상속)
};
```

- `ParagraphStyle.listStyle?: ListStyleConfig` (**omit-when-undefined**).
- 파생 출력 타입(`types/layout/text/text-line.type.ts`) — 직렬화 대상 아님:
  ```typescript
  export type TextListMarkerData = {
    text: string;          // 최종 마커 문자열 ('•', '1.', '1.2.')
    x: number;             // 컬럼 좌측 끝 기준 마커 시작 x (mm)
    width: number;         // 마커 총 폭 (mm)
    charWidths: number[];  // 글자별 폭 (DOM/Canvas/PDF 글자 배치용)
    style: TextInlineStyle;
  };
  // TextLineData.listMarker?: TextListMarkerData (firstOfBlock === true인 줄)
  ```

### 31.3 상수 및 정규화

- `constants/defaults.ts`: `DEFAULT_LIST_BULLET_CHAR = '•'`, `DEFAULT_LIST_FORMAT = '{n}.'`, `DEFAULT_LIST_INDENT_MM = 5`, `DEFAULT_LIST_GAP_MM = 2`, `DEFAULT_LIST_MARKER_ALIGN = 'left'`, `MAX_LIST_LEVEL = 8`. `PARAGRAPH_STYLE_FIELDS`와 `BLOCK_PARAGRAPH_STYLE_FIELDS` 모두에 `"listStyle"` 추가.
- `engine/style-resolver.ts` `cleanListStyle(ls)`: `markerStyle`에 `definedFields()` 적용 후 빈 객체 제거; `level` 0..8 클램프; `undefined` 키만 `definedFields` 제거. `cleanParagraphBlockStyle()`에서 `paragraphStyle.listStyle` 정규화.
- **객체 비교 주의**: `listStyle`은 중첩 객체이므로 `===` 대신 `areParagraphFieldValuesEqual`/`areListStylesEqual`(정규화 후 깊은 비교) 사용 — 객체 참조 차이로 인한 로컬 오버라이드 잔류/해시 미스 방지.

### 31.4 순수 번호 엔진 (`engine/list-numbering.ts`)

- **숫자 포매터** `formatListNumber(n, type)`:
  - `'decimal'`: `String(n)`; `'lower-alpha'`/`'upper-alpha'`: Bijective base-26(`1→a`, `26→z`, `27→aa`); `'lower-roman'`/`'upper-roman'`: `1..3999` 표준 로마 숫자(범위 밖 `String(n)` 폴백).
- **블록 순회·카운터** `computeBlockListMarkers(blockCount, getBlockListStyle)` → `(ResolvedBlockListMarker | undefined)[]`:
  - `ResolvedBlockListMarker = { text, config: ListStyleConfig, level: number }`.
  - 일반 문단(`ls === undefined`) → 카운터 리셋(`counters.length = 0`), 결과 `undefined`.
  - `bullet` → 번호 시퀀스 유지하지 않고 `counters.length = 0`, `text = bulletChar ?? DEFAULT_LIST_BULLET_CHAR`.
  - 번호(`type !== 'bullet'`) → `lv = clamp(floor(level ?? 0), 0, MAX_LIST_LEVEL)`; `startAt >= 1`이면 `counters[lv] = floor(startAt)`, `counters.length = lv+1`, 상위 미정의 레벨 `1` 보충; 그 외 연속 증가/레벨 전이(상승 시 하위 1 초기화, 하강 시 하위 리셋); `hierarchical`이면 `0..lv`를 `levelTypes[k] ?? ls.type`으로 포매팅해 `.` 조인, 아니면 `formatListNumber(counters[lv], ls.type)`; 최종 `(format ?? DEFAULT_LIST_FORMAT).replace('{n}', core)`.

### 31.5 마커 스타일 해석 및 폭 측정 (`TextFrameEngine`)

- `_resolveListMarkerStyle(blockIndex)`: 기준 = 블록 첫 글자 인라인 스타일(`fontFamily`/`fontSize`/`fontWeight`/`fontStyle`/`color`/`widthRatio`/`letterSpacing`/`spaceRatio` — `underline`/`breakline`은 상속 안 함), 첫 글자 없거나 빈 문단이면 `_getBlockTextStyle(blockIndex)`; 그 위에 `ls.markerStyle`의 정의된 필드 병합.
- `_measureListMarker(text, style)`: 기존 `_charWidthMmFromFont` + `widthRatio` + `letterSpacing` + `spaceRatio` 동일 적용. `charWidths[i]`와 `markerWidthMm = Σ charWidths[i]` 산출.

### 31.6 기하 레이아웃·정렬 수학

#### 모드 A: `textAlign === 'left' | 'justify'` (내어쓰기 슬롯 고정)

- `indentUnitMm = max(0, indentMm ?? 5)`, `gapMm = max(0, gapMm ?? 2)`, `slotWidthMm = max(indentUnitMm, markerWidthMm + gapMm)`(번호 자릿수가 커져도 본문과 겹치지 않게 자동 확장, 블록 내 모든 줄이 같은 `slotWidthMm` 사용).
- `listBaseIndentMm = level * indentUnitMm + slotWidthMm`; 블록의 첫 줄·후속 줄 모두 `effectiveLeftIndentMm = leftIndentMm + listBaseIndentMm`. 목록 블록에서는 `firstLineIndent` 대신 `slotWidthMm` 내어쓰기를 사용한다.
- `adjustedFreeRegions`는 `cornerLeftInsetMm + effectiveLeftIndentMm`부터 시작. 첫 줄 첫 파트 `p0`의 `anchorX = p0.left`(빈 줄이면 `cornerLeftInsetMm + effectiveLeftIndentMm`).
  - `markerX`: `'left'` → `anchorX - slotWidthMm`; `'right'` → `anchorX - gapMm - markerWidthMm`; `'center'` → `anchorX - slotWidthMm + (slotWidthMm - gapMm - markerWidthMm) / 2`.
  - **오버랩 회피 대응**: 이미지가 좌측을 덮어 `p0.left`가 밀려도 `anchorX = p0.left` 기준이라 마커가 이미지와 겹치지 않는다.

#### 모드 B: `textAlign === 'center' | 'right'` (본문 동반 이동)

- `listBaseIndentMm = 0`(명시 `leftIndent`/`rightIndent`만 적용).
- **줄바꿈 가용 폭 예약**: 첫 줄(`isFirstOfBlock`)의 첫 번째 `usableRegions[0]` 가용 폭에서 `markerReserveMm = markerWidthMm + gapMm`이 마커 몫. `usableRegions` 필터(`r.end - r.start >= minCharWidthMm`)에서도 첫 리전(`i === 0`)은 `r.end - r.start >= markerReserveMm + minCharWidthMm`으로 판정(이미지 옆 좁은 틈에 본문 1글자만 배치되는 겹침 방지). 첫 파트(`partIdx === 0`) 줄바꿈 시 최대 배치 폭을 `regionWidth - markerReserveMm`로 제한.
- **정렬 오프셋(`_computeCharOffsets`)**: `firstOfBlock && listMarker !== undefined`이고 `center`/`right`일 때, `p0`(일반 정렬): `totalContentWidth = Σ charWidths`, `combinedWidth = totalContentWidth + markerReserve`, `remaining = max(0, p0.width - combinedWidth)`.
  - `right`: `blockStart = remaining`, `marker.x = p0.left + blockStart`, 본문 시작 `cursor = blockStart + markerReserve`(본문 마지막 글자 끝이 `p0.left + p0.width`에 정확히 일치).
  - `center`: `blockStart = remaining / 2`, `marker.x = p0.left + blockStart`, `cursor = blockStart + markerReserve`.
  - 걸침표(`hangs`) 결합: `visibleRemaining = max(0, visiblePartWidth - (visibleWidth + markerReserve))` 기준 동일 공식.
  - 다중 파트(`parts.length > 1`): 마커는 `p0`에만 소속 — `p0` 안에서만 공식 적용, `parts[1..]`은 기존 정렬 유지.

#### 빈 문단(Empty Block) 엣지케이스

`"\n"` 직후 빈 문단(`parts: []`)에도 `listStyle`이 있으면 `firstOfBlock = true` + `listMarker` 부착해 Enter 직후 새 마커가 즉시 보이게 한다. `parts` 비어 있을 때 `marker.x`(가용 구간 `[rStart, rEnd]`):
- `left`/`justify`: `anchorX = rStart` → 모드 A 공식.
- `center`: `rStart + max(0, (rEnd - rStart) - markerWidthMm) / 2`.
- `right`: `max(rStart, rEnd - markerWidthMm)`.

### 31.7 캐시·해시·스레딩 무결성 (실수 최다 구간)

목록 번호는 **앞 문단 수정 → 뒤 문단(또는 다음 스레드 프레임)의 파생 번호 변경**이라는 비지역 의존성을 가진다.

1. **`_paragraphBlockHashSegs()` 빈 블록 조기 반환 함정**: `if (isParagraphBlockStyleEmpty(blk)) return \`pb:${bi}:\`;`로 조기 반환하면, 프레임 기본 `listStyle`이 켜져 있거나 앞 문단 편집으로 뒤 문단 파생 번호가 바뀌어도 해시가 불변하는 버그가 난다. **해결**: `resolvedListMarkers[bi]`가 존재하는 블록에 한해 `lm:${bi}:${resolvedListMarkers[bi].text}` 세그먼트 추가. `listStyle` 미사용 문서는 전부 `undefined`라 세그먼트 0개(byte-identity).
2. **`_computeLayoutInputHash()`·`_computePrefixHash()` 양쪽 동기화**: 프레임 수준 `effectiveParagraphStyle.listStyle` 존재 시 `ls:${JSON.stringify(...)}`를 두 함수 모두에 동일 키 포맷으로 추가(한쪽 누락 시 prefix/전체 캐시 어긋남).
3. **prefix cache와 번호 변경 경계**: 캐럿 이전 문단 번호는 불변, 이후는 +1 증가 — 캐럿 이후 구간 재레이아웃 시 최신 `resolvedListMarkers`를 참조하므로 안전. 단 현재 문단 `listStyle`(`startAt`/`type`/`level`) 변경 시 캐럿 이전 라인 마커/기하까지 바뀔 수 있으므로 `lm:` 해시로 자동 cache miss.
4. **스레딩 스킵 게이트(`ThreadEngine._istextFrameClean`)**: 앞 프레임에서 Enter/Backspace로 문단 수가 변하거나 `listStyle`이 변경되면 뒤 프레임이 재계산되도록 `relayoutThread`/`layoutThreads`에서 `paragraphs`/`styles` 변경 시 `pinned`에 해당 스레드 프레임 포함 또는 `editPs = 0` 전달 보장. `lm:` 해시로 `hasLayoutCache`도 정확히 무효화.
5. **Canvas `LineSpan` 동등 판정(`paragraph-canvas.ts`)**: `line.listMarker?.text/x/width`가 다르면 라인을 불변으로 판정하지 않고 명령 재구성(번호 `2.` → `3.` 갱신).

### 31.8 3대 출력 파이프라인

- **DOM(`column.element.ts` `renderText`)**: `firstOfBlock && listMarker` 존재 시 마커 `<span data-list-marker="true">`를 `position: absolute; left: ${marker.x * ppm}px; pointer-events: none; user-select: none;`으로 렌더. 소스 오프셋 계산은 `line.parts[].content`만 순회하므로 마커 span이 `data-source-offset`에 영향 없음.
- **Canvas(`paragraph-canvas.ts`)**: `marker.text` 각 글자 `i`에 `kind: 'char'` `DrawCommand` 생성(`charOffsetMm = marker.x - part0Left` 또는 `lineLeftMm + marker.x + Σ marker.charWidths[0..i-1]`), `runStyle = marker.style`. `LineSpan` 동등 판정에 `listMarker?.text/x` 포함.
- **PDF(`paragraph-print.ts`)**: `marker.text` 각 글자에 `charXMm = colLeftMm + marker.x + Σ charWidths[0..i-1]`, 기존 글자와 동일하게 회전 변환·색상·폰트 적용해 `PrintPostDataChar`를 `chars[]`에 push. `render-pdf.ts`는 `PrintPostDataChar[]`를 그대로 그려 추가 수정 없이 100% CMYK 패리티.

### 31.9 DO NOT

1. 마커 문자열을 `content`에 삽입 금지(가상 파생 마커 전략).
2. `listStyle` 미지정 문서의 직렬화·해시에 `lm:`/`ls:` 세그먼트 유입 금지(byte-identity).
3. `listStyle` 객체를 `===` 참조 비교로 판정 금지(깊은 동등 비교 사용).
4. `_computeLayoutInputHash`/`_computePrefixHash` 한쪽에만 `ls:` 키 추가 금지.

검증: `list-numbering.test.ts` · `text-frame-list.test.ts` · `paragraph-print-list.test.ts` · `apps/pdf-gen` `list-style.test.ts` · `text-edit-list.test.ts` · `@publix/layout-editor` `text-style-list.test.tsx`.

---

## 32. 명명 목록 시퀀스 (Define Lists — `listName`)

> 구 `docs/INDESIGN_LISTS_AND_NEXT_STYLE_DESIGN.md`(listName 파트)는 구현·검증 완료 후 이 섹션으로 흡수·제거되었다. `nextStyle` 파트는 `NAMED_STYLE.md`·`EDITING_TEXT.md`로 흡수되었다.

InDesign *Define Lists* 대응 — `ListStyleConfig.listName`을 지정하면 일반 문단·글머리 기호·다른 목록이 사이에 끼어도 번호가 리셋되지 않고, **문서 전체(페이지 경계·스레드되지 않은 별도 텍스트 프레임 포함)에서 동일 `listName`의 번호 시퀀스가 연속**된다.

### 32.1 데이터 모델

- `ListStyleConfig.listName?: string` — 생략 시 지역 익명 목록(일반 문단·bullet 개입 시 리셋, 현재 프레임/스토리 범위 내 번호); 지정 시 동일 `listName`끼리 독립 카운터 유지, 문서 전체에서 번호 연속.
- `DocumentData.lists?: ListDefinition[]` (**omit-when-empty**):
  ```typescript
  export type ListDefinition = {
    name: string;                       // 문서 내 유일 키(공백 트림)
    continueAcrossStories?: boolean;   // 기본 true(문서 전체 연속). false면 각 스토리/프레임마다 1부터
    continueAcrossPages?: boolean;     // 기본 true. false면 새 페이지 진입 시 카운터 리셋
  };
  ```
- **미등록 `listName` 폴백**: `lists`에 없는 `listName`이어도 기본 옵션(`continueAcrossStories: true`, `continueAcrossPages: true`)으로 정상 번호를 매긴다. `lists`는 옵션·편집기 UI 드롭다운의 단일 소스.
- **정규화**: `cleanListStyle`에서 `listName` trim 후 빈 문자열 제거(`areListStylesEqual`은 `listName: ""`과 `undefined` 동등). `normalizeListDefinitions(raw)`: 빈 `name` 제거, 중복 `name` 첫 등장 유지, 빈 배열이면 `undefined`.

### 32.2 순수 상태 모델 (`list-numbering.ts`)

- `computeBlockListMarkers`는 하위호환 유지, 내부에 상태 입출력 순수 함수 추가:
  ```typescript
  export type ListCounterState = {
    counters: number[];
    levelTypes: Exclude<ListMarkerType, 'bullet' | 'none'>[];
    prevLevel: number;
  };
  export type ComputeBlockListMarkersResult = {
    markers: (ResolvedBlockListMarker | undefined)[];
    finalNamedStates: Map<string, ListCounterState>; // 종료 시점 명명 목록별 최종 카운터(깊은 복사)
  };
  ```
- `computeBlockListMarkersWithState(blockCount, getBlockListStyle, initialNamedStates?)`:
  - 내부 `anonState`(익명 번호 목록) + `namedStates`(initialNamedStates 깊은 복사).
  - 일반 문단/`bullet` → `anonState = null`(익명만 리셋), **`namedStates`는 절대 건드리지 않음**.
  - 번호 목록 → `listKey = listName?.trim() || undefined`; `undefined`면 `anonState`, 아니면 `namedStates.get(listKey)`(없으면 생성). 카운터 전이는 `advanceListCounterState(state, ls, lv)` 공용 헬퍼로 익명/명명 완전 동일 로직.
  - 명명 목록 처리 시 `anonState = null`(익명 목록 사이에 명명 목록이 끼면 익명 목록 끊김).

### 32.3 `TextFrameEngine` 시드 주입·해시 무결성

- 신규 필드/메서드:
  - `_externalListSeeds: ReadonlyMap<string, ListCounterState> | null`, `_finalNamedListStates: Map<string, ListCounterState>`.
  - `setExternalListSeeds(seeds): boolean` — 프레임이 실제 사용하는 `listName` 집합(`_getUsedListNames()`) 기준 관련 시드만 정규화 비교, 동일하면 `false`(재레이아웃 불필요), 다르면 갱신 + `_invalidateListMarkerCaches()` + `_dirty = true` → `true`.
  - `getFinalNamedListStates(): ReadonlyMap<string, ListCounterState>`, `getUsedListNames(): ReadonlySet<string>`(빈 Set O(1) 빠른 경로).
- **해시 무결성(byte-identity)**: `_computeLayoutInputHash()`·`_computePrefixHash()`에 `_externalListSeeds`가 존재하고 `usedListNames.size > 0`일 때만, 사용 중 `listName` 시드만 직렬화해 `lseed:${JSON.stringify(...)}` 세그먼트를 **두 함수 모두에** 추가. `listName` 미사용 프레임은 0바이트 추가.
- **스레드 관계**: 스레드 체인 내 모든 `TextFrameEngine`은 전체 `StoryData`를 공유하므로, 스레드 헤드(`ei === 0`)의 시드만 전체 스레드에 동일 전달하면 모든 스레드 프레임의 `blockIndex` 계산이 100% 일치한다.

### 32.4 `DocumentEngine` 문서 전역 전파 (`_resolveDocumentListCounters`)

- **호출 지점**: `DocumentEngine.layout()` 마지막(`_layoutThreads()` 직후) 및 `relayoutThreads()` 완료 후(편집 중 1페이지 스레드 프레임 번호 변경 시 2페이지 비스레드 프레임 즉시 갱신).
- **순회 순서(결정론적 읽기 순서)**: 페이지 인덱스 `pi` 순, 각 페이지 내 프레임 트리 깊이 우선으로 `TextFrameEngine` 수집(숨김 `frame.visible === false` 제외 — FRAME_VISIBLE 정책 일관).
- **스레드 중복 방지**: 스레드 소속 프레임은 `storyId` 미처리 시(=헤드 등장 시점)만: `continueAcrossStories !== false`인 `listName` 시드만 추려 스레드 내 모든 프레임에 `setExternalListSeeds(storySeed)`, 시드 변경 시 `relayoutThreads`, 스레드 테일의 `getFinalNamedListStates()`로 `accumulatedStates` 갱신. 후속 프레임 건너뜀.
- **비스레드 단독 프레임**: 사용 `listName` 중 `continueAcrossStories !== false` 시드만 추려 `setExternalListSeeds(frameSeed)`, `true` 반환 시 해당 `TextFrameEngine.layout()`(또는 소속 `PageEngine` 부분 갱신), `getFinalNamedListStates()` 병합.
- **페이지 경계(`continueAcrossPages === false`)**: `pi` 변경 시 해당 `listName`을 `accumulatedStates.delete(name)`.
- **빠른 경로**: 문서 내 어떤 프레임/스토리/스타일에도 `listName`이 없으면(`!this._documentHasAnyNamedList()`) 즉시 반환(기존 문서 성능 0ms 영향).
- **단일 프레임 편집 전파**: `EditManager._notifyTextChange()` 또는 `LayoutDocumentElement`의 `text-change`/`style-change` 커밋 훅에서 `DocumentEngine.resolveDocumentListCounters()`(public) 호출 — 비스레드 프레임에서 `listName` 목록 편집 시 다른 페이지/프레임 번호 즉시 갱신.

### 32.5 DO NOT

1. `listName` 미사용 문서의 직렬화·해시·레이아웃에 `lists`/`lseed:` 세그먼트 유입 금지(byte-identity).
2. `namedStates`를 일반 문단·bullet 처리에서 리셋 금지(명명 시퀀스는 일반 문단 개입에도 유지).
3. `_resolveDocumentListCounters`가 `listName`이 전혀 없는 문서에서 순회 금지(빠른 경로 필수).

검증: `packages/layout-element/src/engine/list-define-lists.test.ts` · `apps/pdf-gen/src/document-pdf/list-define-lists.test.ts`.

---

## 33. 커서 라인 레인지 `\n` 소비 스냅샷 (`consumedNewline`)

> 구 `docs/IME_COMPOSITION_STALE_CURSOR_FIX_IMPLEMENTATION_PLAN.md`(원인 B — 엔진 레이어)는 구현·검증 완료 후 이 섹션으로 흡수·제거되었다. 편집기 레이어(원인 A — stale `_mapper` 차단)는 `docs/EDITING_TEXT.md` §7.4.2b로 흡수되었다.

한글 IME 조합 중 **마지막이 아닌 문단의 끝**(`'\n'` 직전)에서 입력하면 커서가 다음 문단의 2번째 칸으로 1프레임 튀었다 제자리로 돌아오는 결함의 엔진 측 근본 원인은, `_ccNewlinesPassedBefore`가 **레이아웃 확정 시점의 stale `cursorLineRanges`** 와 **이미 변형된 `this.plainText`** 를 함께 읽는 TOCTOU였다. `CursorLineRange`가 레이아웃 시점의 `\n` 소비 여부를 스냅샷으로 소유하도록 하여, `textContent`가 변경된 직후 `layoutText()` 전 구간에서도 가변 `plainText`와 충돌하지 않게 한다.

### 33.1 데이터 모델

- **`CursorLineRange.consumedNewline?: boolean`** (`src/engine/types.ts`) — 선택적 불리언. `true`면 레이아웃 시점에 이 라인이 실제 `\n` 문자를 소비했다(라인 끝 문자가 개행). 기존 외부 mock/생성 코드 호환성을 위해 선택적으로 유지(생략 가능).

### 33.2 `_cursorLineWalk()` 스냅샷 기록

- 기존 `if (line.endOfBlock && offset < plain.length && plain[this._contentFrom + offset] === '\n') { offset++; }` 분기를 `consumedNewline` 변수로 추출해 `columnRanges.push({ ... })`에 `consumedNewline`으로 기록한다.
- `endOffset` 산식은 **기존 그대로 유지**한다(소비 시 `offset - 1`, 미소비 시 `offset`). trailing `\n`(문자열 맨 끝 개행) 케이스의 분기가 의도적일 수 있으므로 `consumedNewline`은 별도 필드로만 기록하고 `endOffset` 의미를 바꾸지 않는다.

### 33.3 레이아웃 확정 시점 walk 캐시 고정

- `layoutText()`가 `_columnContents`를 재작성하고 `this._cursorLineWalkCache = null`을 설정한 직후(`this._dirty = false` 직전), **`this.plainText`가 레이아웃과 100% 일치하는 시점**에 `this._cursorLineWalk()`를 호출해 캐시를 미리 채운다.
- `layoutText()`를 생략하고 확정 상태를 유지하는 경로(예: `_cursorLineWalkCache`를 무효화하지 않는 증분 경로)에서도 동일하게 `_cursorLineWalk()`를 호출해 walk 캐시를 즉시 고정한다.
- 이후 `textContent` setter로 `plainText`가 먼저 바뀌더라도, 다음 `layoutText()` 전까지 `_cursorLineWalkCache`는 레이아웃 당시의 `ranges`와 `consumedNewline` 스냅샷을 안전하게 보존한다. `postRender()`의 `_mapper.rebuild()`가 이미 `cursorLineRanges`를 통해 walk를 호출하므로 캐시 히트로 추가 비용은 사실상 0이다.

### 33.4 `_ccNewlinesPassedBefore()`의 `this.plainText` 의존 제거

- 기존 `const plain = this.plainText`와 `plain[absIdx] === '\n'`(`absIdx = _contentFrom + range.endOffset`) 조회를 제거하고 `range.consumedNewline`으로 대체한다:
  ```ts
  if (range.endOfBlock && range.consumedNewline && plainOffset > range.endOffset) {
    shift++;
  }
  ```
- **정상 상태(`hasPendingChanges === false`)**: 기존과 100% 동일한 `shift`를 반환한다(레이아웃 시점 `\n` 소비 판정이 `plainText`와 일치).
- **stale 상태(`hasPendingChanges === true`)**: 방금 입력된 글자가 `\n` 위치를 밀어 `plain[absIdx] === '\n'`이 false가 되던 1칸 오프셋 왜곡이 발생하지 않는다 — `consumedNewline`은 레이아웃 시점 값이므로 `plainText` 변형과 무관하다.

### 33.5 DO NOT

1. `consumedNewline`을 `endOffset` 산식에 재도입해 의미를 바꾸지 말 것 — `endOffset`은 기존 규칙(소비 시 `offset - 1`)을 그대로 유지하고, 스냅샷은 별도 필드로만 기록한다.
2. `_ccNewlinesPassedBefore`에 `this.plainText` 인덱싱을 재도입 금지 — `\n` 소비 판정의 단일 소스는 `range.consumedNewline`이다.
3. `layoutText()` 외 캐시 무효화 지점에서 walk 캐시 고정을 누락 금지 — 무효화 직후 `plainText`가 레이아웃과 일치하는 시점에 `_cursorLineWalk()`를 호출해야 stale 스냅샷이 안전하다.

검증: `src/engine/text-frame-engine-stale-cursor.test.ts` · `src/edit/text-edit-composition-cursor.test.ts`.
