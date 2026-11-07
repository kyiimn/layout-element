# CROSS_PAGE_FRAME — 스프레드 내 다중 면 걸침 프레임 설계

> **상태**: 설계 완료 (Phase 0, rev 2) · 구현 미착수.
> rev 2 (2026-11-05): **N면 걸침으로 일반화** — 스프레드 구성 면 수는 가변이므로 걸침 프레임은 원본 면 포함 2면 이상(3면, 4면, …)을 지원한다. 초안의 "인접 1면(destCount=1) 한정"은 철회. 모델 A의 세그먼트 구조(복합 단 배열·면별 fragment·면당 투영)가 2→N 일반화 비용을 흡수한다.
> 조사(2026-11-05): 스프레드 렌더링(`_layoutPageOrder`)·페이지 소유 모델·인쇄 파이프라인(`extractPostData`) 실소스 확인 완료.
> Oracle 아키텍처 리뷰 반영 — 모델 A(원본 면 소유 + 건넌 면 투영) 타당 판정, 리스크 R1~R9 중
> **R1(폴드 갭 공식 정정)**·R2(인쇄 분할 임계값)·R4(투영 소유권)·R6(auto-thread-splitter 가드)를 본 설계에 직접 반영.
> Oracle의 "v1 2면 한정" 권고는 사용자 요구(스프레드 면 수 가변)로 철회 — §0 R8.
> 구현 시 이 문서의 규칙이 계약이다. 위반은 화면↔인쇄 패리티 붕괴로 돌아온다.

---

## 0. 요구사항 (고정)

| # | 요구 | 출처 |
|---|---|---|
| R1 | 걸침 프레임은 **시작 위치 (x, y)가 속한 면(원본 면)** 이 소유한다 — 프레임 데이터는 원본 면 `PageData.children`에 남는다 | 사용자 규칙 |
| R2 | 건넌 면으로 넘어간 부분의 **단은 그 면(넘어간 쪽)의 그리드를 따른다** — 면마다 각자의 `GridCalculatorEngine.columnCoords` (단 경계·폭 = 해당 면 그리드) | 사용자 규칙 |
| R3 | **라인(행 grid — lineHeight)은 프레임 전체에 걸쳐 원본 면을 따른다** — 모든 건넌 면의 단에도 원본 면의 lineHeight가 균일 적용된다 | 사용자 규칙 |
| R4 | `crossPage` 미사용 문서·프레임은 기존 동작과 **byte-identical** (전 verify 스크립트의 회귀 계약) | 프로젝트 불변식 |
| R5 | **화면 = 인쇄 패리티**: 각 면의 PDF에 정확히 그 면의 부분이 인쇄된다 (모든 거터 무점유) | 하드 불변식 |
| R6 | **엔진-우선**: 기하·단·분할 계산은 전부 `src/engine/` (Node 검증 가능). DOM·투영은 엔진 출력을 소비만 한다 | 아키텍처 원칙 |
| R7 | v1 스코프: `position:'static'` · 페이지 최상위 · 단일 text-frame 콘텐츠 · 원본 면 우측으로 슬롯 연속 `'next'` 단방향 | Phase 결정 |
| R8 | 스프레드 구성 면 수는 가변(`spreadPages ≥ 2` 임의) — 걸침은 **N면** (원본 + 건넌 면 1..n). **중간 면은 그 면의 그리드 전체 폭을 관통**하고, **끝 면에서만 부분 폭**으로 끝난다 | 사용자 규칙 (rev 2 보정) |

### 모델 선택 (거부된 대안)

- **Model B — 스프레드 레벨 컨테이너 소유**: 기각. 페이지-자식-소유 불변식(엔진 트리, 면별 `printPostData`, park, 페이지 스코프 편집) 전면 붕괴. 스태킹이 여러 면 전체를 통째로 덮어 면별 z-order가 깨진다.
- **Model C — 면마다 실제 프레임으로 자동 분할**: 기각. 이중 소유 + 라인 연속성 동기화 비용은 그대로인데 단일 소스 혜택이 없다. N면이 되면 동기화 대상도 N배.
- **Model A (채택)**: 데이터는 원본 면 소유(R1), 각 건넌 면은 **투영(projection) — 파생·표시 전용 미러** 만 렌더한다. `transientOverlays`(크로스페이지 드래그 임시 오버레이 — `verify-cross-page-overlap.mjs`)의 지속·파생 버전이며, 절대 제2의 진실 소스가 아니다.

---

## 1. 용어 · 좌표 공간 정의

### 1.1 면 역할 (N면 일반)

| 용어 | 정의 |
|---|---|
| **면(page)** | 스프레드 슬롯의 한 페이지. `pageNumber` = 슬롯 번호. `spreadPages` = 행 구성 면 수 (2, 3, 4, … 가변) |
| **원본 면 A** (S₀) | 걸침 프레임의 시작 위치가 속한 면. 프레임 데이터의 소유자 (R1) |
| **건넌 면 D₁…Dₙ** (S₁…Sₙ) | 원본 면 우측으로 프레임이 계속 걸치는 면들 (`pageNumber = A.pageNumber + i`, 슬롯 연속) |
| — **중간 면(transit)** D₁…Dₙ₋₁ | 프레임이 **그 면의 그리드 전체 폭을 관통**하는 면 — 전체 단이 곧 R2의 단 구조 |
| — **끝 면(terminal)** Dₙ | 프레임이 끝나는 면 — `destWidth` 단만큼만 차지 (부분 폭) |
| **폴드(fold)** | 인접 면의 접합 에지. 같은 행 내 페이지는 직접 접합된다(`_layoutPageOrder` — 행 내 갭 없음, `SPREAD_ROW_GAP_MM`는 행 사이만). N면 걸침에는 폴드가 n개 있다 (A\|D₁, D₁\|D₂, …, Dₙ₋₁\|Dₙ) |
| **거터 F_i** (fold gap) | 폴드 i의 죽은 구역: `F_i = Sᵢ₋₁.paddingRight + Sᵢ.paddingLeft` — 접합부 안쪽 마진의 합. **텍스트·보더·배경이 절대 그리지 않는다** (Oracle R1 정정: 폴드는 갭 0이 아니다 — 인쇄물이 별지 n+1장이므로 각자의 마진 안쪽까지만 인쇄된다) |
| **A-로컬 / 면 로컬** | 각 면 좌상단 원점 좌표계 (기존 페이지 좌표계 그대로) |

### 1.2 O 공간 (origin strip) — 걸침 프레임 전용 1차원 수평 좌표

걸침 프레임의 수평 extent를 하나의 연속 스트립으로 취급한다 (n = 건넌 면 수):

```
O-x: 0 ─── S₀ extent ──F₁── S₁ extent(전체) ──F₂── … ──Fₙ── Sₙ extent(destWidth)
     [A측 단들]     (거터)  [D₁측 단들 — D₁ 그리드 전체]     (거터)      [Dₙ측 단들]

segment j의 O 구간: [oStart_j, oStart_j + w_j)  /  거터: [oStart_j + w_j, oStart_{j+1})
oStart_{j+1} = oStart_j + w_j + F_{j+1}
```

- **O 좌표는 `buildTextFramePrintPostData`의 colLeftMm 누산(`colLeftMm += columnWidths[i] + gaps[i]`)이 그대로 만든다** — 엔진 산수는 전혀 바꾸지 않는다 (Model G: 각 거터는 갭 **항목**이다).
- **소비자 매핑 (세그먼트 조회 — 단일 규칙, 전 소비자 공용)**: O-x가 속한 세그먼트 j를 찾아 `면 로컬 x = extent_j.x0 + (O-x − oStart_j)`. 거터 구간은 점유 금지. (n ≤ spread−1이므로 선형 조회로 충분)
- A-로컬 절대 좌표 환산: 인쇄 char x는 이미 A-로컬(`colLeftMm = absLeftMm + Σ`)이므로 `O-x = charXMm − x0A`. **인쇄 분할은 세그먼트 경계(각 면의 콘텐츠 우측 에지 `T_j = x0A + oStart_j + w_j`)에서 일어난다** — 지면 폭이 아니다 (Oracle R2).

---

## 2. 현재 아키텍처 제약과 선례 (조사 결론)

| 사실 | 근거 | 설계 함의 |
|---|---|---|
| 프레임은 항상 한 면의 자식이며 면 상대 좌표 | `PageData.children: FrameData[]`, `frame.type.ts` | R1은 기존 소유 모델 유지로 만족 |
| 페이지 루트가 `contain: layout paint style`로 페인트 클립 | `page.element.ts` `_applyStyle`(≈L567) | 원본 요소는 건넌 면을 그릴 수 없다 → 면당 투영 필수 |
| 스프레드 행 내 페이지 직접 접합, 슬롯 = pageNumber, 행 구성 면 수 가변(`spreadPages`) | `document.element.ts` `_layoutPageOrder`(≈L507-639) | 'next' 면 = slot+1, 행 내 연속 N면 판정 가능 |
| TextFrameEngine이 명시적 컬럼 폭 배열을 **있는 그대로** 사용 | `text-frame-engine.ts` `_applyColumnGapFromData`(L5204-5225) — `Array.isArray(column) → return column` | N면 복합 단 주입도 **엔진 플로우 로직 무변경** (Model G의 실증적 근거) |
| 인쇄 char는 per-char 절대 mm rect | `paragraph-print.ts` `buildTextFramePrintPostData`(L59, charXMm 산출 L137) | 면별 분할의 자연 단위 = 글자 |
| 인쇄는 면별 스트리밍 (면당 1 PDF 페이지) | `apps/pdf-gen/src/document-pdf/extract-post-data.ts` `createPageStream`(L84-99), `render-pdf.ts`(L421-439) | 분할은 엔진이 하고 pdf-gen은 무변경 |
| 크로스페이지 드래그 + 임시 오버레이 선례 | `PageEngine.transientOverlays`, `scripts/verify-cross-page-overlap.mjs`, `verify-transient-image-overlay.mjs` | 투영 패턴의 가동 선례 |
| 스레딩 자동 체인 감지 | `src/engine/auto-thread-splitter.ts` (`collectAutoThreadChains`), `DocumentEngine._ensureAutoThreads` | 배제 가드는 splitter에도 필요 (Oracle R6) |
| 라인 래핑 내 파트(오버랩 홀) 기계 | `_layoutColumnsPass` 파트 구조, `TextPartData.left/width` | Case B(제목 라인 스팬)가 홀 처리를 재사용한다 — 거터마다 홀 1개 |

---

## 3. 데이터 모델

### 3.1 타입 (FrameData 확장 — 부가 선택 필드)

```ts
/**
 * 스프레드 내 원본 면 우측으로 N면에 걸치는 프레임의 선언부 (v1).
 *
 * 세그먼트 구성 규칙 (R8):
 * - 원본 면 A: 기존 left/top/width/height 그대로 (width는 원본 면 끝까지의 단 span).
 * - 중간 면 D₁..Dₙ₋₁: 선언 불필요 — 프레임이 그 면의 **그리드 전체 폭을 관통**한다
 *   (연속 스트립의 물리적 강제. 각 면의 그리드가 무엇이든 그 그리드 전체가 곧 R2의 단).
 * - 끝 면 Dₙ: destWidth 단만큼만 차지 (부분 폭).
 */
export type CrossPageDescriptor = {
  /** 대상 방향. v1 고정 'next' (원본 면 슬롯+1 방향). 'prev'는 v2 예약. */
  direction: 'next';
  /** 건너갈 면의 수 n (1 = 2면 걸침, 2 = 3면 걸침 A→D₁→D₂, …). */
  destCount: number;
  /** 끝 면 Dₙ의 그리드에서 차지할 단 수. 모든 건넌 면은 그 면의 그리드 첫 단(콘텐츠 좌측 에지)에서 시작하므로 시작 인덱스는 존재하지 않는다. */
  destWidth: number;
};

export type FrameData = {
  // … 기존 필드 그대로 …
  /** 생략 시 일반 프레임 (omit-when-unused — R4 byte-identity 계약). */
  crossPage?: CrossPageDescriptor;
};
```

- 원본측 기하는 **기존 `left/top/width/height` 그대로** (static: left = 단 인덱스, width = 단 span, top = 라인 인덱스, height = 라인 수).
- **왜 면별 시작 단 인덱스가 없는가**: 각 세그먼트는 물리적으로 그 면의 폴드(콘텐츠 좌측 에지 = 그 면 그리드 첫 단 시작점, `GridCalculatorEngine`은 `paddingLeft`에서 열을 시작 — `grid-calculator-engine.ts` L108/L135)에서 시작해야 한다. 중간 면은 전체 관통, 끝 면은 `[0, destWidth)` — 시작이 항상 첫 단이다.
- **destWidth는 span-count 의미론** (그리드 인덱스가 아님) — 끝 면 그리드 편집(단 수 축소)에 대해 `destWidth > columnCount`가 되면 `columnCount`로 clamp + warn (Oracle R8: 그리드 참조 신선도).
- **destCount는 문서 구조에 대한 참조** — 페이지 삭제/재배치로 대상 면이 사라지면 정규화가 전체 descriptor를 소거한다 (§3.2 조건 7·8).

### 3.2 검증 · 정규화 (`resolveCrossPage` — 순수 함수)

신규 `src/engine/cross-page.ts`. 입력: `DocumentData`(pageStart/spreadPages/pageNumber 포함) + 원본 `PageData` + `FrameData`. 출력: §4의 `CrossPageGeometry` 또는 **`null`(무효)**.

**무효 조건 — descriptor 소거 + `warn` 로그 (데이터 거부 아님 — 레거시 문서 안전):**

1. `position !== 'static'` (v1 절대좌표 미지원)
2. 부모가 면이 아님 (중첩 프레임 안의 프레임 미지원)
3. 콘텐츠가 단일 `text-frame`이 아님 (image/table/중첩/빈 프레임 미지원)
4. `rotation !== undefined` (회전과 상호배타)
5. 프레임 4면 padding 중 하나라도 ≠ 0 (복합 단은 그리드 좌표 직접 파생 — padding 오프셋 미지원)
6. `destCount < 1`
7. **스프레드 행 범위 초과**: 원본 면의 행 내 위치 `pos`에 대해 `pos + destCount > spread − 1` (원본 포함 n+1개 면이 같은 행에 들어가지 않음 — 다음 행으로의 걸침은 불가)
8. **슬롯 비연속**: `pageNumber + 1 … + destCount` 면이 **모두** 문서에 존재하지 않음 (번호 구멍을 건너뛴 걸침 불가)
9. `left + width !== 원본 면 columnCount` (원본측은 원본 면의 **단 경계**에서 끝나야 한다 — R7 그리드 정렬 전제)
10. `destWidth < 1` 또는 `destWidth > 끝 면 columnCount`
11. 텍스트 프레임의 `column`이 `undefined`(그리드 유도)·`1`(스팬) 외의 값

소거된 프레임은 일반 프레임으로 렌더·인쇄된다 (원본 면 부분만 표시 — 사용자에게 warn으로 원인 고지).

### 3.3 라운드트립 계약 (R4/R8)

- `crossPage` 없는 `FrameData`: 기존과 byte-identical (부가 선택 필드).
- `FrameEngine.extractData`의 `...this._data` spread가 선언 필드를 자동 보존한다 — **crossPage는 반드시 `_data`에 선언형으로만 존재**해야 한다 (엔진 파생 상태에 두면 왕복 드리프트).
- 텍스트 프레임의 복합 컬럼(§5)은 **파생값이므로 extractData가 절대 반환하지 않는다** — `TextFrameData.column`은 사용자 선언값을 그대로 반환한다. (기존 규약 "extractData는 adjusted `_columnWidths`를 반환"의 **crossPage 예외** — AGENTS.md의 해당 문구에 본 예외를 명시한다.)
- undo/redo: `crossPage`가 선언형이므로 `extractData` 스냅숏이 자연 캡처한다. 투영은 파생·비저장이라 스냅숏에 없다.
- 중간 면이 선언에 없는 것이 특징이다 — **면 구조 변경(단 수·그리드 편집·삭제)은 전파 비용 0으로 다음 해석에서 자동 반영**된다 (declarative가 아니면 불가능한 성질).

### 3.4 저장 · API 호환

- 페이지 레이아웃 저장은 JSON blob이므로 부가 선택 필드로 마이그레이션 불필요 (`packages/dto` pagePattern `z.record(z.string(), z.unknown())` 호환).
- React 레이어 변경 없음 (`DocumentData`가 그대로 흐른다).

### 3.5 데이터 예시

```ts
// (a) 2면 걸침 — 6단 좌측 면의 5·6번 단(인덱스 4,5)에서 시작해 4단 우측 면의 첫 2단으로
{
  type: 'frame', position: 'static',
  left: 4, top: 0, width: 2, height: 20,          // left+width === 6 (원본 면 끝까지)
  crossPage: { direction: 'next', destCount: 1, destWidth: 2 },
  children: { type: 'text-frame', content: '…' }, // column 생략 → 각 면 그리드 유도
}

// (b) 3면 걸침 (rev 2) — 4면 스프레드에서 2면(원본)의 4·5단 → 3면(중간) 5단 전체 관통 → 4면(끝) 첫 3단
{
  type: 'frame', position: 'static',
  left: 3, top: 0, width: 2, height: 20,          // 원본 면 columnCount === 5
  crossPage: { direction: 'next', destCount: 2, destWidth: 3 },
  children: { type: 'text-frame', content: '…' },
}
```

---

## 4. 기하 해석 (엔진 출력 계약)

`resolveCrossPage`가 산출하는 순수 데이터 (Node 검증 대상 — `src/engine/cross-page.ts`):

```ts
/**
 * 세그먼트 — 한 면 위의 프레임 구간.
 * segments[0] = 원본 면 A, segments[1..n] = 건넌 면 D₁..Dₙ (n = destCount).
 */
export type CrossPageSegment = {
  /** 면 식별 */
  pageId: string | undefined;
  pageNumber: number;
  /** 세그먼트 역할 — 보더 분할(§7)·투영(§7)·인쇄(§8)의 공용 판별자 */
  role: 'origin' | 'transit' | 'terminal';
  /** O 공간에서 이 세그먼트의 시작 좌표 (oStart_0 = 0) */
  oStart: number;
  /** 면 로컬 extent (그리드 열 경계, mm) */
  extent: { x0: number; w: number };
  /** 면 로컬 보더 박스 (§7 렌더 · §8 인쇄 공용) */
  box: { x: number; y: number; w: number; h: number };
  /** 이 면에서 차지하는 단 수 (원본: width, 중간: columnCount, 끝: destWidth) */
  columnSpan: number;
  /** 복합 단 배열에서 이 면 첫 단의 인덱스 */
  firstColumnIndex: number;
  /** 다음 세그먼트와의 거터 F (마지막 세그먼트 = 0) */
  gutterAfter: number;
};

export type CrossPageGeometry = {
  /** 세그먼트 목록 — 길이 = destCount + 1 */
  segments: CrossPageSegment[];
  /** Case A 전용 — 복합 단 구조 (§5.2) */
  composite: { widths: number[]; gaps: number[] };
};
```

- `box_j`: 프레임의 top/height(원본 면 lineHeight 기준 mm 환산)을 면 j 로컬로 투영한 사각형. 보더·배경·인쇄 rect의 단일 소스.
- **문서 좌표계는 불필요하다** — 화면 투영은 각 건넌 면의 DOM 안에 면 로컬로 배치되고, 인쇄는 면별 로컬 좌표다. `_layoutPageOrder`의 pitch/행 계산과 결합하지 않는다 (면 폭·그리드가 면마다 달라도 성립).

---

## 5. 단 구조 — 복합 컬럼 (Model G)

### 5.1 주입 경로 (엔진 계약)

`TextFrameEngineData`에 파생 전용 필드를 추가한다:

```ts
export interface TextFrameEngineData {
  // … 기존 …
  /** 걸침 프레임의 복합 단(파생 — resolveCrossPage 산출). 존재 시 column/gap 우선. */
  crossPageColumns?: { widths: number[]; gaps: number[] };
}
```

- `_applyColumnGapFromData`: `crossPageColumns`가 있으면 `widths`/`gaps`를 그대로 `_columnWidths`/`_gaps`로 쓴다 (L5204의 명시 배열 경로와 동일 취급).
- `TextFrameData.column`(선언값)은 치환되지 않고 보존 — `extractData`는 선언값을 반환한다 (§3.3).
- `_dataInputEquivalent`·`_computeLayoutInputHash`·`_computePrefixHash`의 레이아웃 입력 비교에 `crossPageColumns` 포함 (캐시 정합성 — 어느 한쪽 면 그리드가 바뀌면 복합 배열이 달라져 재계산된다).

### 5.2 Case A — 그리드 유도 단 (기본 · v1)

`TextFrameData.column === undefined`일 때. **단 = 각 면의 그리드 열 그대로** (R2의 직접 구현 — N면 일반):

```
composite.widths = colWidths_A[left..last] ++ colWidths_D₁[0..last] ++ … ++ colWidths_Dₙ[0..destWidth−1]
composite.gaps   = [ gaps_A(내부)…, F₁, …gaps_D₁(내부)…, F₂, …, Fₙ, …gaps_Dₙ(내부)… ]
segments[j].firstColumnIndex = Σ_{k<j} columnSpan_k
```

- **모든 폴드는 단 경계 + 갭 항목** → `_layoutColumnsPass`(L2610)의 플로우 로직이 복합 배열을 아는 그대로 소비한다. 라인은 단 안에서만 래핑되므로 **어떤 라인도 폴드를 가로지르지 않는다** — 인쇄 분할이 세그먼트(단) 단위로 떨어진다 (§8.2).
- 텍스트 흐름: A측 마지막 단 → (거터 점프) → D₁ 첫 단 → … → Dₙ 마지막 단. 거터에 텍스트가 놓이는 일은 갭 항목이 구조적으로 차단한다 (R5).
- 각 건넌 면의 단은 **그 면의 그리드 폭·간격 그대로**다 (R2) — 면마다 단 수·폭이 달라도 무관.
- lineHeight·세로 정렬·overflow 판정: 전부 원본 프레임 컨텍스트 그대로 — 엔진 코드 0줄 변경으로 R3 성립 (§6).

### 5.3 Case B — 단일 스팬 단 (제목 라인 폴드 가로지름 · v2)

`TextFrameData.column === 1`일 때. 한 라인이 폴드들을 **가로질러** 연속되어야 하는 제목용(라인이 O 전체에 걸침 — R3의 "라인" 독법 2 지원).

- 복합 단 1개: `widths = [Σ_j extent_j.w]` (**모든 거터 제외** — 라인이 거터를 점프), `gaps = []`.
- **가상 폴드 오버레이 n개**: 각 거터 구간 O `[oStart_j + w_j, oStart_j + w_j + F_{j+1})`에 항상 존재하는 합성 오버레이를 주입한다. 기존 오버랩 회피의 **파트 홀 기계가 그대로 재사용**된다 — 라인이 면마다 파트로 나뉘고, 파트 배치가 글자가 어느 홀에도 걸치지 않음을 보장한다(파트 폭 초과 글자는 다음 파트로 이동 — 기존 `_layoutColumnsPass` 파트 이동 경로).
- 장점: 신규 래핑 개념 없음, 폴드 수만큼 홀이 늘어날 뿐. 단, 오버랩 회피 컨텍스트와 겹치는 주입 지점 설계 필요(Phase 4 상세화).
- **v1은 데이터 검증에서 `column === 1`도 소거한다**(§3.2 조건 11) — 구현·검증 순서상 Case A가 안정화된 뒤 개방한다.

### 5.4 미지원

`column: N (N>1)` / `number[]` — 걸침 프레임에서는 미지원 (균등 분할이 면 그리드와 어긋나 R2 위반). 검증에서 소거.

---

## 6. 라인 규칙 (R3 — 구현 비용 0의 근거)

- lineHeight는 `GridCalculatorEngine.lineHeight = f(fontSize, lineGap)`이며 스타일은 **원본 면 → 프레임 → text-frame 상속 체인**으로만 주입된다. 걸침 프레임의 소유 면은 원본 면이므로(R1), 복합 단 전체(모든 건넌 면 포함)에 원본 면의 lineHeight가 균일 적용된다 — **상속 구조가 이미 R3을 만족한다.**
- 건넌 면 단의 높이(수용 가능 라인 수) 계산에도 원본 lineHeight를 쓴다 — `FrameEngine.absHeight` 공식(static: `(N−1)×lineHeight + fontSize`)이 원본 면 GC를 참조하는 기존 경로 그대로.
- **건넌 면의 lineHeight가 달라도 보정하지 않는다** — 그 면의 행 grid와 걸침 프레임의 행이 어긋나 보일 수 있으나 이것이 R3의 명세다 (신문 관례: 걸침 요소의 행 리듬은 소속 면을 따른다).
- 건넌 면의 가이드 컬럼(`x-layout-guide-column`)은 v1 표시하지 않는다 (§10). v2: 걸침 영역에 한해 원본 lineHeight로 오버레이.

---

## 7. 화면 렌더링 — 투영 (Projection)

### 7.1 소유권 · 수명주기 (Oracle R4)

- **투영 요소는 각 건넌 면 Dᵢ의 DOM 서브트리 내부**에 존재한다 — 걸침 프레임당 투영이 **n개**(면당 1개). park(가상화)가 해당 면을 분리할 때 투영이 함께 분리되고, unpark의 `connectedCallback → layout()` 경로로 자연 복귀한다.
- **동기화 패스는 문서 요소가 소유**: 문서 `layout()`/`render()` 계열 및 `data` setter reconcile 종점에서 (a) 유효한 crossPage 프레임마다 **전체 세그먼트 목록**에 대해 각 건넌 면에 투영을 생성/갱신 (b) descriptor 소거·프레임 삭제·**대상 면 수 감소** 시 남는 투영 제거 (c) 원본 면 엔진이 dirty면 전체 투영 재렌더. 문서 `data` reconcile이 parked 페이지를 id로 추적하듯, 투영도 동일 시점에 원본 프레임 id × 세그먼트 키로 추적한다.
- 투영은 **전부 파생·비저장** — 엔진 상태에서 재구성 가능해야 하고 어디에도 캐시 지속이 없다 (undo 안전성 §3.3).

### 7.2 원본측 렌더 (A = segments[0])

원본 프레임 요소는 기존 렌더 그대로 + 다음 변경:

1. **우측 보더 생략**: `crossPage` 유효 시 origin 요소의 오른쪽 보더를 그리지 않는다 (프레임이 폴드 너머로 계속된다는 시각 신호). 좌측·상·하는 기존대로.
2. 배경·테두리는 `segments[0].box` 범위로 그린다 (기존 선언 width = 원본측 extent이므로 실질 변경 없음 — `contain: paint`가 A 면 경계로 클립하므로 문제없다).

### 7.3 투영 렌더 (D₁…Dₙ — 신규 요소)

투영 요소(`x-layout-cross-projection`, shadow DOM)는 **엔진 출력만 소비**한다:

- 사각형: `segments[j].box`에 배경색/불투명도. **보더는 세그먼트 역할별 분할** (§7.4 계약과 동일 소스):
  - 중간 면(`role: 'transit'`): 상·하만 (좌·우 모두 생략 — 프레임이 양쪽 폴드로 관통)
  - 끝 면(`role: 'terminal'`): 우측 + 상·하 (좌측 생략)
- 텍스트: 엔진 `columnContents` + 복합 `widths/gaps`에서 **그 면의 단만**(`firstColumnIndex`부터 `columnSpan`개) 골라 §1.2 매핑 공식으로 면 로컬 x를 내려 렌더한다. `renderMode`(dom/canvas)는 원본 프레임 설정을 따른다. **투영은 fold 좌표를 스스로 계산하지 않는다** — `CrossPageGeometry`를 소비만 한다 (엔진-우선 — 패리티 이중 경로 방지, Oracle R5).
- `pointer-events: none` (v1 — §9).
- z-index: 원본 프레임 `zIndex`로 **각 면의** 스택 컨텍스트에 참여 (안정 정렬로 면 로컬 콘텐츠와 병합). 페이지 간 z 비교는 무의미 — 문서화된 한계(§10).
- 원본 프레임 선택 시 n개 투영 전부에 연결 윤곽(선택 시각)을 표시한다 (EditManager 선택 상태 구독 — 표시 전용).

### 7.4 보더 박스 분할 계약 (렌더·인쇄 공용)

프레임의 보더 박스는 세그먼트마다 독립 사각형이며, 보더 데이터의 실현 위치는 다음과 같다:

| 보더 필드 | 실현 위치 |
|---|---|
| `borderLeftWidth` | 원본 면 A 좌측에서만 |
| `borderRightWidth` | 끝 면 Dₙ 우측에서만 |
| `borderTopWidth` / `borderBottomWidth` | **모든 세그먼트**에서 (폴드에서 끊기고 폴드 라인 자체에는 그리지 않는다) |
| 배경색 | 모든 세그먼트 box |

---

## 8. 인쇄 계약 (R5 — 화면과 동일 진실)

### 8.1 분할 주체 · 주입 경로

- 분할은 **엔진**이 수행한다: 문서 레벨 배치(`DocumentEngine.layout()` — 스레드 패스 후) 시점에 원본 면 트리의 crossPage 프레임에서 **세그먼트별 fragment**를 산출해 **각 건넌 면의 `PageEngine`에 주입**한다(`PageEngine.crossPageInbound: PrintPostData[]` — 신규 파생 필드, 저장 없음). 면 j의 fragment는 그 면의 단/파트/글자만 담는다.
- 각 건넌 면 `printPostData`는 자기 콘텐츠 + `crossPageInbound`를 zIndex 오름차순(안정 정렬 — 기존 z-order 계약 유지)으로 병합 수출한다.
- 원본 면 `printPostData`는 crossPage 프레임을 **`segments[0].box` 범위로 clip**해 수출한다 (기존 트리 워크에 면 경계 필터 추가).
- **pdf-gen 무변경** — `extract-post-data.ts`의 면별 스트리밍(`createPageStream`)이 그대로 소비한다.

### 8.2 분할 규칙 (Case A)

- **세그먼트(단) 단위 분할**: 원본 면 fragment = `firstColumnIndex` 미만 단의 chars·장식, 건넌 면 j fragment = `firstColumnIndex_j .. firstColumnIndex_j + columnSpan_j − 1` 단의 chars(면 로컬 재매핑). 라인 중간 분할은 발생하지 않는다(§5.2 — 라인은 단 안에만 존재). 폴드 수와 무관하게 동일 규칙이 n번 적용될 뿐이다.
- 프레임 엔트리(rect/배경/보더): 각 세그먼트마다 `segments[j].box` rect + §7.4 보더 면 분할.
- 장식(`PrintPostDecoration`): 단위가 단 안에 있으므로 소속 단의 면으로 배정. (Case A에서 경계 교차 불가.)

### 8.3 분할 규칙 (Case B — v2)

- 파트/글자 단위 분할: 파트 기계가 모든 홀 걸침을 보장하므로(§5.3) per-char **세그먼트 경계 임계값(`T_j`, §1.2)** 분할이 정합하다 — char가 속한 세그먼트 j의 fragment로.
- **걸침표 정책**: 행두 걸침 글자가 거터 방향으로 돌출되더라도 **소속 파트의 면이 우선**한다 (D_i-파트 첫 글자의 행두 걸침 → D_i 면에, 그 면의 마진 방향으로 돌출 인쇄 — 파트가 서로 다른 지면임이 명세상 원천 차단).
- 장식은 세그먼트 경계와 교차 시 **두 세그먼트로 분할**한다 (클립 금지 — 밑줄 끊김 방지).
- 경계에 걸친 단일 글리프: Case B에서는 파트 배치가 원천 방지하므로 정책 불필요 (기존 파트 이동 규칙이 다음 파트로 밀어낸다).

### 8.4 회전 상호배타

`crossPage × rotation` 동시 지정은 §3.2에서 소거된다 — 회전 변환 체인(FRAME_ROTATION.md)과 폴드 분할의 합성은 v2 과제.

---

## 9. 편집 스코프

| 단계 | 지원 | 미지원 |
|---|---|---|
| **v1 (Phase 3)** | 선택·수직 드래그(top)·속성 패널에서 `destCount`/`destWidth` 입력(앱). 텍스트 편집은 **원본측(A) 클릭 진입** — 커서의 건넌 면 단 이동(방향키)은 가능하되 커서 표시는 A측 화면에만 유효 | 투영 히트(클릭 무시), 수평 드래그, 건넌 면 리사이즈 핸들, 건넌 면 커서·선택 렌더 |
| **v2 (Phase 4)** | 투영 히트 → 원본 프레임 이벤트 라우팅, 건넌 면 커서/선택 렌더(`TextEditCoordinateMapper`가 복합 좌표 소비 — 선형 오프셋은 프레임 로컬이라 엔진 복합 좌표만으로 성립), 양측 리사이즈 핸들, 수평 드래그(시작 면 전환 시 reparent + descriptor 재인코딩), `direction: 'prev'` | |
| **공통 가드** | containment clamp(`clampStaticToContainer` 등)는 crossPage 프레임의 **좌측/상단만** 클램프한다 (우측은 원본 면 경계 밖이 합법). reparent·insert·place gun은 crossPage 프레임을 **일반 프레임으로 강등**하거나 거부한다(이동 대상이 면을 바꾸면 descriptor 재검증) | |

---

## 10. 제외 목록 · 한계 (v1 — 문서화된 계약)

| 항목 | v1 정책 | 근거/비고 |
|---|---|---|
| `position: 'absolute'` | 미지원 | 폴드가 단 중간에 놓여 부분 폭 필요 (§5.4와 동일 난제) — v2 |
| `rotation` | 상호배타(소거) | §8.4 |
| 콘텐츠 image/table/중첩 frame | 미지원 — 단일 text-frame만 | 이미지는 분할 불가(복제 의미론 필요), 테이블은 열 분할 의미론 별도 |
| 중첩(면 최상위가 아님) | 미지원 | 자식 배치 그리드가 이중 복합이 됨 |
| 스레딩(stories) | **배제** — `StoryEngine` textFrameIds 검증 + **`auto-thread-splitter`(`collectAutoThreadChains`) 스킵 가드 필수** | 자동 체인이 걸침 프레임을 집어올리면 조용히 파손 (Oracle R6) |
| 오버랩 회피 | 걸침 text-frame은 회피하지 않고(overlayEngines 무시), 건넌 면에서 회피당하지도 않음(투영은 실제 frame 아님). **A측 형제 회피는 기존 동작 유지** | 건넌 면 엔진 트리에 원본이 없어 오버레이 주입 불가 — v2: 외래 오버레이 주입 |
| `direction: 'prev'` | 미지원 | 원본 뒤집기(시작 면 전환) 시 reparent+재인코딩 비용 2배 — v2 |
| **비연속 슬롯 걸침** | 미지원 — 건넌 면은 `pageNumber +1 … +destCount`로 **슬롯 연속**이어야 함 (번호 구멍 건너뜀 불가) | §3.2 조건 8 |
| **스프레드 행 경계 초과** | 미지원 — 원본+건넌 면 전부 **같은 행** 안 (`pos + destCount ≤ spread − 1`) | §3.2 조건 7 — 다음 행으로의 걸침은 인쇄 불가(별지) |
| 걸침 면 수 상한 | 인위적 상한 없음 — 스프레드 행 폭이 자연 상한 (`spread − 1`) | rev 2: "3면 이상 미지원" 철회 |
| 건넌 면 가이드 컬럼 | 표시 안 함 | §6 — v2: 원본 lineHeight 오버레이 |
| 페이지 간 z-order | 없음(각 면 로컬 스택) | 원본 z=5 걸침 프레임이 건넌 면의 z=3 프레임 아래에 그려질 수 있음 — **문서화된 한계**, 버그 아님 |
| 프레임 padding 4면 | 0 요구(위반 시 소거) | §3.2 조건 5 |

---

## 11. 검증 계획 (신규 스크립트 — scripts/ 관례)

### 11.1 `scripts/verify-cross-page-frame.mjs` (Node — 엔진 전 파이프라인)

1. **해석기 기하**: 세그먼트 목록(oStart 누산, role 분류) / 각 거터 `F_i = Sᵢ₋₁.paddingRight + Sᵢ.paddingLeft` / extent·box / `firstColumnIndex` 정합 — **2면·3면·4면 걸침 + 면마다 다른 그리드/다른 padding 케이스**
2. **복합 단 플로우**: 텍스트가 A측 단 → D₁ 전체 단 → … → Dₙ 단으로 연속 흐름, **모든 거터 무점유**(char x가 어느 거터 구간에도 없음)
3. **라인 균일성(R3)**: 모든 건넌 면 단의 lineHeight === 원본 면 lineHeight (건넌 면 lineGap이 달라도)
4. **인쇄 면별 분할**: 각 면 fragment는 자기 extent 범위만(`x ∈ [extent_j.x0, extent_j.x0 + w_j]`); 보더 §7.4 분할; 장식 배정; **3면 이상에서 면 개수만큼 fragment 산출**
5. **라운드트립**: crossPage 있는 문서의 `extractData` 왕복 byte-identity(선언값 보존) / 없는 문서는 기존 스냅숏과 byte-identical (R4)
6. **정규화 소거 코퍼스**: §3.2 무효 조건 11건 각각 descriptor 소거 + 일반 프레임 폴백 (행 범위 초과·슬롯 구멍 포함)
7. **destWidth clamp**: 끝 면 단 수 축소 시 clamp + warn
8. **면 구조 변경 전파**: 중간 면의 columns/gap 편집 → 다음 해석에서 복합 단·투영이 선언 변경 없이 자동 갱신 (§3.3 declarative 성질)

### 11.2 `scripts/verify-cross-page-frame-browser.mjs` (브라우저 — 투영 렌더)

1. **면당 투영** 생성/갱신/제거 — 3면 걸침에서 투영 2개, destCount 축소 시 남는 투영 제거 (reconcile 경로 — data setter 전체 복원)
2. 보더 박스 분할 시각(원본 우측 생략 + 중간 면 좌우 생략 + 끝 면 좌측 생략 + 폴드 라인 무보더)·배경·건넌 면 텍스트
3. park/unpark 왕복 — 투영이 소속 면과 함께 분리·복귀 (중간 면만 park하는 케이스 포함)
4. renderMode dom/canvas 양측
5. `contain: paint` 하원본측 클립 확인(원본 면 경계 밖 렌더 부재)

### 11.3 기존 회귀

무걸침 경로는 전 기존 verify 스크립트가 그대로 회귀 방어한다 (R4 — 복합 주입이 `crossPageColumns` 부재 시 기존 경로 분기하지 않음을 전제로 한다).

---

## 12. 구현 단계 (Phase 0 = 본 문서)

| Phase | 범위 | 주요 파일 | 검증 | 추정 |
|---|---|---|---|---|
| **0** | 본 설계 문서 + AGENTS.md 로딩 표 등록 | `docs/CROSS_PAGE_FRAME.md` | — | 완료 |
| **1 — 엔진 기하·단** | `cross-page.ts` 세그먼트 해석기(`resolveCrossPage` — N면) / `TextFrameEngineData.crossPageColumns` 주입 + `_applyColumnGapFromData` 우선경로 / `_dataInputEquivalent`·입력 해시 포함 / extractData 선언값 반환 예외 / FrameData 타입·검증 | `src/engine/cross-page.ts`(신규), `src/engine/text-frame-engine.ts`, `src/engine/frame-engine.ts`, `src/types/layout/frame.type.ts` | 11.1의 1·2·3·5·6·7·8항 + 기존 전체 회귀 | 3~5일 |
| **2 — 인쇄 분할** | 세그먼트별 fragment 산출기(`paragraph-print` 계층 순수 함수) / 각 건넌 면 `PageEngine.crossPageInbound` 주입·병합 수출 / 원본 면 segments[0].box clip / 문서 배치 후 패스 | `src/engine/paragraph-print.ts`, `src/engine/page-engine.ts`, `src/engine/document-engine.ts` | 11.1의 4항(인쇄 패리티 스냅숏) + pdf-gen 무변경 확인(`apps/pdf-gen` 회귀) | 2~4일 |
| **3 — 화면 투영** | 투영 요소(면당 1개) + 문서 동기화 패스 + §7.4 보더 분할 + reconcile/park 수명주기 + 선택 시각 | `src/components/layout/document.element.ts`, `src/components/layout/page.element.ts`, 투영 요소(신규) | 11.2 전체 + 11.1 회귀 | 3~6일 |
| **4 — 편집 (v2)** | 투영 히트 라우팅 / 건넌 면 커서·선택 렌더(mapper 복합 좌표) / 양측 리사이즈 / 수평 드래그 + reparent 재인코딩 / Case B 개방(가상 폴드 오버레이 n개) | `src/edit/*`, `src/engine/text-frame-engine.ts`(파트 홀) | 편집 시나리오 확장(11.2 + 커서 코퍼스) | 4~6일 |
| **5 — 통합 경화** | auto-thread-splitter 스킵 가드 / place gun·insert·reparent 강등 가드 / destCount·destWidth 속성 UI(`apps/layout-ui`) / 문서 갱신(API.md·TEXT_ENGINE.md·PERFORMANCE.md·AGENTS.md 문구) | `src/engine/auto-thread-splitter.ts`, `apps/layout-ui/*`, docs | 전 verify + 브라우저 실기 체감 | 1~2일 |

- 각 Phase는 독립 병합 가능하되 **1 → 2 → 3 순서 고정**(R5: 인쇄 분할이 화면 투영보다 먼저 — DOM 없이 순수 엔진으로 패리티 검증 가능한 지점이 여기).
- Phase 1 착수 전 `packages/layout-element/` 수정 승인이 필요하다 (AGENTS.md — 본 문서 작성은 승인됨, 구현은 별도 승인).

---

## 13. 리스크 레지스터 — Oracle 리뷰 반영 매핑

| Oracle 리뷰 | 본 설계 반영 위치 |
|---|---|
| R1 폴드 갭 ≠ 0 (`prev.paddingRight + next.paddingLeft`) | §1.1 거터 F_i (면 쌍마다), §5.2 갭 항목 |
| R2 인쇄 임계값 = 콘텐츠 에지(지면 폭 아님) · 걸침표·장식 정책 | §1.2 T_j 공식, §8.2/§8.3 |
| R3 보더 박스 분할 · `contain: paint` 클립 | §7.2~§7.4 |
| R4 투영 소유권 · park 상호작용 | §7.1 (면당 1개 — 소속 면 서브트리) |
| R5 화면-인쇄 이중 경로(투영 = 소비만) | §7.3, R6 원칙 |
| R6 auto-thread-splitter 가드 | §10, Phase 5 |
| R7 스코프 컷(static + 텍스트, Case B 별도) | §0 R7, §5.3 — **단, "2면 한정" 권고는 사용자 요구(R8, 스프레드 면 수 가변)로 철회하고 N면 일반화. 세그먼트 구조가 일반화 비용을 흡수** |
| R8 destLeft 드리프트 | §3.1 destWidth span-count 의미론 + §3.2 clamp — 면별 시작 인덱스는 폴드 물리 강제로 애초에 존재하지 않음 (rev 2: destCount 참조 무효화는 §3.2 조건 7·8로 전체 소거) |
| R9 z-index 페이지 로컬 | §10 문서화 |

---

## 14. 참조 (실소스 기준 — 2026-11-05)

- `src/components/layout/document.element.ts` — `_layoutPageOrder`(L507): 스프레드 슬롯 배치(spread 가변) · `data` setter(L936): reconcile/parked 추적 · `parkPage`(L886)
- `src/components/layout/page.element.ts` — `_applyStyle`(L515-568): `contain: layout paint style` · `_collectChildrenData`(L416)
- `src/engine/grid-calculator-engine.ts` — `_calcColumnGridCoords`(L87): 열은 `paddingLeft`에서 시작 · `lineHeight`(L88)
- `src/engine/text-frame-engine.ts` — `_applyColumnGapFromData`(L5204): 명시 배열 그대로 사용 · `_layoutColumnsPass`(L2610): 단 플로우·파트 · `data` setter(L5132)·`_dataInputEquivalent`
- `src/engine/paragraph-print.ts` — `buildTextFramePrintPostData`(L59): per-char 절대 rect(L137)·장식(L216)
- `src/engine/document-engine.ts` — `adoptPageEngines`(L143)·`layout`(L162)
- `apps/pdf-gen/src/document-pdf/extract-post-data.ts` — `createPageStream`(L84)·`extractPostData`(L157)
- `packages/layout-element/src/types/layout/document.type.ts` — `normalizeDocumentData`(L157)·`DocumentData` 스프레드 필드(`pageStart`/`spreadPages` 가변)
- 선례 검증: `scripts/verify-cross-page-overlap.mjs`, `scripts/verify-transient-image-overlay.mjs`, `scripts/verify-document-edit.mjs`
