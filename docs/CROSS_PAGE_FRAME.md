# CROSS_PAGE_FRAME — 다중 면 걸침 프레임 설계 (rev 3 — 구현 계약)

> **상태**: **구현 완료 (P1~P8, 2026-11-06)**. 본 문서는 구현 계약이며, 아래 규칙대로 구현·검증되었다. 각 페이즈 커밋과 검증 스크립트는 §12/§13 참조.
> **rev 3 (2026-11-06)**: v2(세그먼트/투영 모델) 구현이 롤백되고 전면 재설계되었다. rev 2 원문은 git 히스토리(커밋 `0c6cac0`)에 보존된다.
> **필수 참조**: `docs/CROSS_PAGE_FRAME_RETROSPECTIVE.md`(롤백 사유·함정) — 구현 착수 전 반드시 읽을 것.
> **참조 구현**: 이전 구현(v2+v3)이 stash에 보존되어 있다(§15 접근법). 복합 단 주입·insert 미리보기·reparent 재인코딩 등 **검증된 부품의 원본 코드**로 활용한다.
> 구현자 규칙: 각 페이즈(§12) 완료 시 검증 커맨드를 통과시키고 **페이즈 단위로 커밋**한다(회고 §8 — 대형 미커밋 적재 금지).

---

## 0. 결정 요약 (확정 — 변경 금지)

| #   | 결정                                                                                             | 근거/세션 기록                                        |
| --- | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------- |
| D-1 | **단일 모델**: 빈/텍스트/이미지/표 프레임 × 정적/절대 모두 하나의 해석기·렌더 경로                 | 회고 §1 (v2/v3 이원화가 간헐적 동작의 원인)            |
| D-2 | **소유자 = 스팬의 최좌측 면** (데이터는 소유 면 `PageData.children`에만 존재)                      | 사용자 규칙                                          |
| D-3 | 정적: **라인=소유 면 기준, 단=현재 걸친 면 기준** (복합 단). 회전 텍스트는 프레임 로컬 단(§8 예외)   | 사용자 규칙                                          |
| D-4 | 걸침은 **스프레드 한 줄 내에서만**. 행 경계 초과 → 클램프(생성 시) / 소거(데이터 무효 시)             | 사용자 규칙                                          |
| D-5 | **소유 면에서 넓게 한 번만 그린다.** 구현 형태 = **Option C: 페이지 paint containment 완화** → 프레임이 소유 면 DOM 자식으로서 페이지 경계를 넘어 페인트. 투영(projection) 요소는 **존재하지 않는다.** | 사용자 확정 (면별 z 교차 + 구현 단순화)         |
| D-6 | 데이터: 소유 면엔 descriptor(걸친 면 수 등), 각 걸친 면엔 **파생 레지스트리**(유입 프레임 목록)       | 사용자 규칙 6                                        |
| D-7 | 오버랩 회피 **양방향 + 스팬×스팬**: 걸친 면 로컬 텍스트→걸침 프레임 회피(정방향), 걸침 프레임 텍스트→타 면 프레임 회피(역방향), **서로 다른 소유 면의 걸침 프레임끼리 회피**. 규칙은 동일: "텍스트는 z가 **엄격히 높은** 교차 프레임을 피한다 — 면 소속 무관". **같은 소유 면의 형제끼리는 기존 intra-page `overlayElements`가 담당**(§7.1) | Option C 확정에 따라 포함                           |
| D-8 | 인쇄: **전 타입 통일 — 스팬 전폭 PDF 스니펫 1개 → 각 면 embed + 물리 경계 클립** (텍스트 포함, 회전 배치 포함). 비걸침 인쇄는 현행 유지(byte-identical) | 사용자 확정 (A안)                                   |
| D-9 | 좌측 리사이즈 시 **소유 면 변경**(데이터 재부모 + 새 소유 면 그리드로 재인코딩). 우측 리사이즈 = 끝 면 폭(destWidth/destWidthMm) 변경 | 사용자 규칙 10                                      |
| D-10 | **회전 프레임 걸침 지원** — 회전 프레임은 descriptor 없이 **쿼드 기하로 자동 걸침**(§8)                 | 사용자 확정                                          |
| D-11 | **스레딩 지원** — thread 엔진 변경 0, 자동 체인 가드 금지, 순서 계약(§5)만 지키면 됨                 | 사용자 확정 (스레딩 엔진이 용량 계산을 프레임 엔진에 위임하므로) |
| D-12 | z-순서: **전역 z-index** (면별 교차). **걸침 프레임의 최소 z-index를 1 이상으로 강제**(`Math.max(1, zIndex ?? 0)`)하여 후속 면의 `:host` 흰색 배경(DOM Tree Order Step 5)에 걸친 영역이 덮여 가려지는 문제 방지. 동일 z 타이 → 로컬(나중 DOM)이 위 — CSS 표준 동작을 그대로 계약화 | Option C + z-index 보정                              |
| D-13 | 스팬 영향 변경 후 반드시 **문서 레이아웃 명시 트리거**(§5 T-rules) — 회고 §2의 사살 원인 방지          | 회고 §2                                             |
| D-14 | **거터(폴드) 덮어쓰기**: 걸침 프레임의 표면(배경색/테두리/이미지 등)은 **페이지 간 거터를 덮어쓴다(관통 렌더)**. 텍스트는 복합 단의 `gaps`(=$F_i$)로 거터를 건너뛰어 컬럼 내에만 배치된다 | 사용자 확정                                          |

---

## 1. 아키텍처 원칙 (5 pillars)

1. **엔진-우선**: 모든 기하·판정은 `src/engine/` 순수 함수. Node(`verify-*.mjs`)로 검증. DOM은 결과 소비.
2. **선언형 데이터 + 파생 레지스트리**: descriptor만 저장(undo/round-trip 안전). 레지스트리는 매 문서 레이아웃마다 소거 후 재생성, 저장 안 함.
3. **소유 면 단일 렌더**: 걸침 프레임은 소유 면의 **하나의 실제 프레임 요소**다. 투영/복제/히트 라우팅/커서 미러가 없다. 편집(선택·리사이즈·타이핑)도 이 요소 하나로 동작한다.
4. **인쇄 = 화면의 구조적 동일**: 화면(1회 광폭 페인트) ↔ 인쇄(1회 스니펫 + 면별 크롭). R5 패리티가 구조적으로 보장된다.
5. **순서 계약이 백본**: 문서 레이아웃 1패스 순서(§5)가 복합 단·오버랩·스레딩·인쇄 데이터를 모두 공급한다.

---

## 2. 용어 · 좌표계

| 용어               | 정의                                                                                     |
| ------------------ | ---------------------------------------------------------------------------------------- |
| **면(page)**        | 스프레드 슬롯의 한 페이지. `pageNumber` = 슬롯 번호. 행은 `_layoutPageOrder`가 구성(행 내 직접 접합, 행 간만 `SPREAD_ROW_GAP_MM`) |
| **소유 면 A**       | 걸침 프레임 데이터가 사는 면. 축정렬 스팬에서는 항상 최좌측(정규화 보장). 회전은 §8 예외          |
| **걸친 면 D₁..Dₙ**   | 소유 면 우측으로 프레임이 걸치는 면들. `destCount = n`                                             |
| **거터 Fᵢ**         | 폴드 i의 물리적 접합부 간격: `Fᵢ = Pᵢ₋₁.paddingRight + Pᵢ.paddingLeft` (mm). 페이지들이 인접하므로 거터는 두 면의 padding으로만 구성. **걸침 프레임의 표면(배경/테두리/이미지 등)은 이 거터를 덮어쓰고(관통), 텍스트는 거터를 건너뛴다(D-14)** |
| **소유-로컬 mm**     | 소유 면 좌상단 원점 좌표계 (기존 페이지 절대 좌표와 동일)                                          |
| **오프셋 표**        | 같은 행의 면 j(≥i)에 대해 `offset(i→j) = Σ_{k=i}^{j-1} pages[k].width` (물리 폭, padding 포함). 소유-로컬 x → 면 j 로컬 x′ = x − offset. **행 내 페이지는 갭 없이 인접하므로 이 평행이동이 정확하다** |
| **렌더 사각형**      | 소유-로컬에서 프레임이 실제 페인트되는 사각형. 축정렬 = 스팬 전폭(§4.3). 회전 = 선언 사각형+회전(§8)   |

---

## 3. 데이터 모델

### 3.1 descriptor (선언형 — `FrameData.crossPage`)

```ts
export type CrossPageDescriptor = {
  /** 항상 'next'. 소유 면은 스팬의 최좌측으로 정규화되므로 반대 방향은 없다. */
  direction: 'next';
  /** 걸친 면 수 n ≥ 1 (소유 면 제외). */
  destCount: number;
  /** [정적 전용] 끝 면 Dₙ에서 차지할 단 수. */
  destWidth?: number;
  /** [절대 전용] 끝 면 Dₙ의 content 좌측에서 차지할 mm 폭. */
  destWidthMm?: number;
};
```

- **적용 대상**: `rotation`이 `undefined`(omit-when-zero 계약 유지)인 **면 직속 프레임만**. 중첩 프레임은 소거(D5).
- **회전 프레임은 descriptor를 갖지 않는다**(§8 — 쿼드 자동 걸침). 회전이 설정되는 순간 기존 descriptor는 소거(D3).
- position별 필드: `static` → `destWidth`, `absolute` → `destWidthMm`. 반대쪽 필드가 있으면 무시+warn.

### 3.2 round-trip 계약 (변경 금지)

- `FrameEngine.extractData`의 `...this._data` spread가 descriptor를 보존한다 — descriptor는 **반드시 `_data`에 선언형으로만 존재**한다(파생 상태 저장 금지).
- 복합 단(§4.4)은 파생값이므로 extractData가 **절대 반환하지 않는다**: 정적 텍스트의 `column`은 선언값(undefined 또는 선언 수)을 반환한다.
- undo/redo: descriptor 선언형 → 스냅숏이 자연 캡처. 레지스트리는 파생이라 스냅숏에 없다.
- `apps/layout-ui`의 `normalizeDocumentData`/`ensureIdsDeep`는 spread 기반 — descriptor 보존 확인됨(회고 §6).

### 3.3 레지스트리 (파생 — 저장 금지)

해석기(§4)가 매 문서 레이아웃마다 생성한다. 소거 후 재생성(declarative 재파생 — 잔재 방지).

```ts
/** 각 면(PageEngine)의 유입 목록 — 걸침 프레임이 이 면에 그려지는/겹치는 것들. */
export type CrossPageInboundEntry = {
  frameId: string;                 // 걸침 프레임 id
  ownerPageNumber: number;         // 소유 면 슬롯 번호
  zIndex: number;                  // 걸침 프레임 z-index (오버랩 비교·인쇄 드로우 순서용. 항상 ≥ 1 강제 — D-12)
  rotationDeg?: number;            // 회전 각 (회전 자동 걸침, §8)
  contentType: 'text-frame' | 'image' | 'table' | null;
  /** 오버랩 소스 자격 — 'none'이면 §7.2 주입에서 제외. 원본: contentElement의 데이터(ImageData/TextFrameData.textWrapMode). 실타입 `TextWrapMode`('contour' | 'bounding-box' | 'none') — 텍스트 소스의 `TextFrameWrapMode`('bounding-box' | 'none')는 이 타입의 부분집합이다(어휘 'frame'은 코드에 존재하지 않는다). */
  textWrapMode: TextWrapMode;
  /** **이 면(P) 로컬 mm**로 환산된 렌더 사각형 — 오버랩 쌍 판정의 기준. 음수 x 허용(스팬이 좌측 면에서 시작). 빌더 공식: left = renderRectOwner.left − offset(owner→P), top = renderRectOwner.top(A7). */
  renderRectLocal: { left: number; top: number; width: number; height: number };
  /** 소유-로컬 원본 렌더 사각형(=§4.1 renderRect) — 인쇄 배치·좌측 재인코딩 기준. */
  renderRectOwner: { left: number; top: number; width: number; height: number };
  /** 오버랩 주입·인쇄용 실제 프레임 엔진 참조 (contentElement = 이미지 contour/rgba·textWrapOffset 경유 접근). */
  sourceFrameEngine: FrameEngine;
};

/** PageEngine.crossPageInbound: CrossPageInboundEntry[] (파생 getter/setter — v2 선례 동일 이름) */
```

소비자: 정방향 오버랩(§7), 인쇄 스니펫 배치(§9), 소유 면 변경 판정(§10). 레지스트리에 **포션 다각형은 없다** — 소유-로컬 렌더 사각형+오프셋 표로 전부 계산된다(회고: v2가 죽은 "면별 세그먼트" 개념의 부활 금지).

---

## 4. 해석기 (resolver) — `src/engine/cross-page-span.ts` (신규, 순수 함수)

> 참조 구현: stash의 동일 이름 파일(§15). 재작성하되 계약(입출력/공식)은 본 문서 우선.

### 4.1 입력 · 출력

```ts
resolveCrossPage(docData, ownerPageData, frameData): CrossPageResolution | null
```

무효면 `null` + warn(데이터 거부 아님 — 소거 폴백, §4.6). 유효하면:

```ts
type CrossPageResolution = {
  pageNumbers: number[];              // [소유, D₁, …, Dₙ] — 행 내 슬롯 연속
  offsets: number[];                  // [0, offset(0→1), …] (mm)
  renderRect: MmRect;                 // 소유-로컬 렌더 사각형 (§4.3/§8)
  composite?: { widths: number[]; gaps: number[] }; // 정적 텍스트 전용 (§4.4)
  spanWidthMm: number;                // renderRect.width 와 동일
};
```

### 4.2 슬롯/행 검증

1. `destCount ≥ 1`
2. 슬롯 연속: `pageNumber+1 … +destCount` 면이 모두 문서에 존재
3. **행 범위**: 소유 면의 행 내 위치 `pos`에 대해 `pos + destCount ≤ spread − 1` (행 계산: `lead = docData.pageStart==='left' ? 0 : spread−1`, `pos = (lead + n₀ − 1) % spread` — v2/v3 동일 공식)
4. 부모가 면(면 직속) — 중첩 소거
5. `rotation === undefined` (회전이면 §8 경로, descriptor 경로 아님)

### 4.3 축정렬 기하 (descriptor 기반)

**정적** (단 = mm 환산은 소유/각 면의 `GridCalculatorEngine`으로 — `gridOf` 헬퍼: stash 참조):

- 검증: `frameData.left + frameData.width === ownerGrid.columnCount` (소유측은 소유 면 end에서 끝남)
- 검증: `destWidth ∈ [1, terminalGrid.columnCount]` (초과 시 **소거** — §4.6 D2. 클램프는 생성·편집 시점 §10.2의 책임)
- 렌더 사각형:
  - `left = ownerGrid.columnCoords[left].x1`
  - `top = ownerGrid.columnCoords[left].y1 + frameData.top × lineHeight`
  - `height = min(frameData.height × lineHeight − (lineHeight − fontSize), ownerGrid.contentHeight − frameData.top × lineHeight)` ← 마지막 라인 gap 제외 공식(RULES §1.8, 변경 금지)
  - `width(=spanWidthMm) = 소유측폭 + ΣFᵢ + Σ(중간 면 editableWidth) + 끝측폭`
    - 소유측폭 = `columnCoords[left+width−1].x2 − columnCoords[left].x1`
    - 끝측폭 = `terminalGrid.columnCoords[destWidth−1].x2 − terminalGrid.columnCoords[0].x1`

**절대**:

- 검증: `frameData.left + frameData.width === ownerGrid.editableWidth` (content 우측 에지에서 끝남), `destWidthMm ∈ (0, terminalGrid.editableWidth]`
- 렌더 사각형: `left = paddingLeft + frameData.left`, `top = paddingTop + frameData.top`, `width = width + ΣFᵢ + Σ(중간 editableWidth) + destWidthMm`, `height = frameData.height`
- 절대 `left`는 content 기준임(`FrameEngine.relLeft = paddingLeft + left` — frame-engine.ts L544 검증됨).

### 4.4 복합 단 (정적·절대 텍스트) 및 거터 덮어쓰기

소유 면에서 **1회** 텍스트 레이아웃하기 위해 TextFrameEngine에 전폭 단 배열을 주입한다. **거터는 gap 항목**(텍스트는 거터 무점유 — Model A 계승; **프레임 표면(배경색/테두리/이미지/빈 프레임/표)은 거터를 관통하여 덮어쓴다(D-14)** — 렌더 사각형이 거터 영역을 포함하므로 프레임 표면이 연속적으로 칠해진다).

**정적 (단 = 페이지 그리드)**:

```
widths = [소유 col left..end 폭들] + [D₁ 전체 폭들] + … + [Dₙ col 0..destWidth 폭들]
gaps   = 컬럼 사이 내부 gap들; 세그먼트 경계 위치에는 내부 gap 대신 Fᵢ(거터)를 넣는다
인덱스 규약: gaps[i]는 column i **뒤**의 gap — `colLeftMm += columnWidths[i] + gaps[i]` (paragraph-print.ts 검증됨)
```

**절대 (단 = 선언 텍스트 모델, 페이지 그리드 없음)**:

```
세그먼트 폭 = [소유 width, 중간 면 editableWidth…, 끝 destWidthMm]
각 세그먼트에 선언 column/gap을 스케일 적용해 그 폭을 정확히 채운다:
  column 배열  → 배열 비율 유지, Σwidths = 세그먼트폭 − Σ내부gap
  column 수 N  → 단폭 = (세그먼트폭 − (N−1)G) / N
  선언 없음    → 세그먼트당 1단
gaps = 세그먼트 내부 gap들; 세그먼트 경계에는 거터 Fᵢ
```

> 정적은 페이지 그리드가 단을 공급하고, 절대는 선언 텍스트 모델이 단을 공급한다 — 두 경우 모두 **동일한 복합 단 소비 경로**(3경로 주입·해시·extractData 선언값)를 탄다.

**주입 경로 3곳 (단일 소스 동기화 — stash v2가 검증한 계약)**:
1. 해석 패스: 소유 FrameEngine → `TextFrameEngine.setCrossPageColumns(widths, gaps)` (기존 문단 증분 주입)
2. 재구축 경로: `FrameEngine._buildTextFrameEngine`의 `TextFrameEngineData`에 composite 전달
3. DOM 편집 재레이아웃: `text-frame.element._layoutStructure`에서 composite 재주입 (편집 모드에서 홀 유지)
- `extractData`는 **선언값만** 반환(§3.2 — 선언 column/gap이 number면 그 값을, 그리드 유도 배열이면 `undefined`). 레이아웃 해시에 `widths/gaps` 포함(타이핑 prefix 캐시 정합).

### 4.5 회전 쿼드 · OBB (§8에서 사용)

- 쿼드: 렌더 사각형(=선언 사각형, 회전 프레임은 폭 오버라이드 없음)을 중심 기준 `θ` 회전(FRAME_ROTATION §2.1: `T = T_parent ∘ Translate(relLeft, relTop) ∘ RotateAboutCenter(θ, W/2, H/2)`) 후 소유-로컬 좌표로 평행이동한 4점.
- 면 교차 판정: OBB(쿼드) vs AABB(면 물리 사각형) — **SAT**(4축: 면 x/y + 쿼드 로컬 x/y). 표준 알고리즘으로 신규 작성.
- 행 판정: 쿼드 AABB의 top/bottom이 행 경계 내(초과 시 클램프는 편집 계층의 책임, 해석기는 무효/소거만).

### 4.6 소거 규칙 (degrade → 일반 프레임 + `console.warn`)

| #   | 조건                                                                  | 조치                                  |
| --- | --------------------------------------------------------------------- | ------------------------------------- |
| D1  | §4.2 검증 1~5 위반 (행 초과/슬롯 비연속/destCount<1/중첩)                  | descriptor 소거 + warn                |
| D2  | 정적 `left+width ≠ columnCount` / `destWidth` 범위 외                     | descriptor 소거 + warn (clamp 후 재검증 아니고 소거) |
| D3  | descriptor 보유 프레임에 `rotation` 설정됨                              | descriptor 소거 + warn (§8 자동 걸침으로 전환) |
| D4  | 소유/대상 면 삭제·재배치로 해석 불가                                    | descriptor 소거 + warn                |
| D5  | 부모가 면이 아님(중첩) — descriptor 경로에서는 소거, 회전 중첩은 레지스트리 미등록 | descriptor 소거 / 무시                |

소거된 프레임은 일반 프레임으로 렌더·인쇄된다(레거시 문서 안전 — 데이터 거부 아님).

---

## 5. 문서 레이아웃 순서 계약 (백본 — 위반 시 전 기능 붕괴)

### 5.1 1패스 순서

`DocumentEngine.layout()` (순수 엔진 계층):

```
① 전 페이지 빌드/기하 확정 (page.layout — 기존)
② 걸침 해석 _resolveCrossPage() (신규, ① 다음·스레드 이전):
   a. descriptor 검증 (§4.2/4.3) + 회전 쿼드 스캔 (§8)
   b. zIndex 검증/보정: 걸침 프레임의 zIndex < 1이면 최소 1로 강제 보정(D-12)
   c. 레지스트리 소거 후 재생성 (모든 면 crossPageInbound)
   d. 소유 FrameEngine에 렌더 사각형/폭 오버라이드 설정 (§6.3)
   e. 복합 단 주입 (§4.4, 3경로 중 해석 패스分)
   f. 외래 오버랩 쌍 열거(§7.2) → foreignOverlaysByConsumerFrameId 생성 (실제 엔진 주입은 각 면의 기존 오버랩 refresh가 소비, §7.4)
③ 스레딩 배분 + 텍스트 레이아웃 (기존 — ②의 composite/overlay 소스 소비)
```

이어서 DOM 계층 (`LayoutDocumentElement.layout()`):
```
④ 엔진 layout 완료 후 DOM 스타일/가상화 동기화:
   a. containment 토글 (§6.1 — 엔진의 관여 면 목록을 소비하여 pageEl.setSpanActive(true))
   b. 가상화 핀 연동 (§6.5 — 마운트된 대상 면의 소유 면을 PageMountManager.pin 등록)
   * 투영 동기화(_syncCrossPageProjections 등)는 존재하지 않는다(구현 금지).
```

**이 순서는 D-7(양방향 오버랩)·D-11(스레딩)·§4.4(복합 단)이 공유하는 단일 계약이다.** ②가 ③보다 먼저인 것만 지키면 세 소비자가 모두 만족한다.

### 5.2 트리거 규칙 (T-rules — 회고 §2 사살 원인 방지)

**증분 경로는 문서 레이아웃을 돌리지 않는다**(`appendChildData`는 `DocumentEngine.layout()`을 호출하지 않고, 앱의 `readPageDataFlushed`는 `ensureCommitted()`만 호출 — 회고 §2). 그러므로 다음 변경 직후 **반드시 `documentElement.layout()`을 동기 호출**한다:

| #   | 트리거                                                    |
| --- | --------------------------------------------------------- |
| T1  | insert로 걸침 프레임 생성 완료 직후                         |
| T2  | 걸침 프레임 move/reparent 및 **소유 면 변경** 직후            |
| T3  | 걸침 프레임 좌/우 리사이즈 완료 직후                         |
| T4  | `rotation` 설정/변경 직후 (§8 자동 걸침 레지스트리 갱신)      |
| T5  | `destCount`/`destWidth`/`destWidthMm` 속성 변경 직후         |
| T6  | 면 추가/삭제/재배치 직후                                    |
| T7  | 걸침 행 내 임의 프레임의 `zIndex`/`role` 변경 직후 (오버랩 비교 갱신) |

비걸침 문서는 이 계약으로 변화가 없어야 한다(R4 byte-identical — 트리거는 걸침 존재 시에만 실제 재배치를 유발).

---

## 6. 렌더링 — Option C (containment 완화)

### 6.1 containment 완화 스펙

**현행** (`page.element.ts` `_applyStyle`, ≈L567): `this._root.style.contain = 'layout paint style'` — 성능 감사 L-3 결정사항(paint 클립).

> **Shadow DOM 구조 메모**: 현재 `page.element.ts`에서 자식 프레임은 `<slot>`을 통해 렌더되므로 `this._root`의 형제다. `this._root.style.contain` 완화는 가이드 컬럼/레이아웃 격리 유지 목적이며, 실제 프레임 돌출은 `<x-layout-page>` 호스트에 `overflow: hidden`이나 스태킹 컨텍스트가 없음에 의해 성립한다.

**신규**: 관여 면만 완화. `LayoutPageElement`에 상태 추가:

```ts
setSpanActive(active: boolean): void {
  this._root.style.contain = active ? 'style' : 'layout paint style';
}
```

- `active` 대상: 축정렬 스팬의 (소유 면 + 모든 걸친 면) ∪ 회전 쿼드가 접하는 모든 면(§8). ④-a에서 토글, 비관여 면은 현행 유지(성능 보존).
- `contain: style`만 남기면: paint 클립 소거(광폭 페인트 허용) + 스태킹 컨텍스트 소거(`contain: layout`/`paint` 둘 다 컨텍스트 강제 — 제거됨) → **전역 z-index 교차 성립**.

### 6.2 감사 체크리스트 (P3 완료 조건 — 하나라도 실패하면 구현 중단하고 보고)

| #   | 항목                                                                 | 방법                                                                          |
| --- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| A1  | 페이지 **호스트**(`x-layout-page` 요소)가 스태킹 컨텍스트를 만들지 않는지 | `_layoutPageOrder`의 호스트 스타일 확인: `z-index`(auto 제외)/`transform`/`opacity`/`filter`/`will-change` 부재 확인. `position:absolute` + `z-index:auto`는 컨텍스트가 **아니므로** OK |
| A2  | **줌/스케일 transform 적용 위치** — 문서 레벨(공유 컨텍스트)이면 OK, **페이지 개별 transform이면 Option C 불가** → 즉시 보고 | `manager.scale` 소비 지점 추적 (`screenPpm = pageEl.ppm × scale`)           |
| A3  | `_root` 내 `position: fixed` 자손 부재 (contain:layout/paint가 현재 containing block 역할) | grep `position: fixed`                                                          |
| A4  | `contain: layout` 제거의 포맷팅 컨텍스트 영향 — `_root` 자식이 전부 absolute면 무해 | frame/guide 요소 position 확인                                                 |
| A5  | **페인트 성능 게이트**: 관여 면 완화 상태에서 `npx tsx scripts/benchmark-browser.mjs` 전후 비교, 체감/수치 판정 (감사 L-3이 "실사용자 판정 과제"로 남긴 항목) | 벤치마크 5 시나리오                                                          |
| A6  | **의도치 않은 넘침 회귀**: 걸침 외 콘텐츠가 면 경계 밖으로 그려지지 않는지 | 브라우저 검증 스크립트(비걸침 문서 + 걸침 문서 렌더 rect 비교)                  |
| A7  | 행 내 페이지 **상단 정렬** 확인(오버랩 주입의 top 평행이동 0 가정) — 정렬 안 되면 offsets에 y오프셋 추가 | `_layoutPageOrder` 배치 좌표 확인                                              |
| A8  | **후속 면 배경 가림 방지(z-index ≥ 1)**: 걸침 프레임의 z-index가 1 이상인지 확인 (CSS 명세상 z:0은 DOM 순서대로 렌더링되어 후속 면 `:host` 배경 `#ffffff`에 덮임) | `crossPage` 보유/회전 걸침 프레임의 `zIndex >= 1` 강제 확인 |

### 6.3 렌더 폭 오버라이드 (축정렬)

- FrameEngine에 해석 결과 저장(참조: stash `cross-page-span.ts`의 `CrossPageSpan` + `setCrossPageSpan`).
- `absWidth`/`absHeight`/`absRect`/`contentAbsRect`가 해석 결과를 반환(선언 기하 대신). DOM `_applyStyle`은 엔진 absRect를 소비하므로 **프레임이 자동으로 전폭 렌더**된다.
- `extractData`는 **선언 기하**를 반환(§3.2 — 오버라이드는 파생).
- 회전 프레임은 오버라이드 없음(선언 사각형 + CSS 회전 변환이 넘침을 만든다).

### 6.4 overflow 표시 교정 (필수)

현행 텍스트 오버플로 표시가 `:host { box-shadow: inset 0 -8px 0 0 #ff0000 }` — 클립 제거 시 면 우측 에지의 프레임에서 **빨강 8px가 면 밖으로 새어 나온다.** `inset` 방향을 경계 안쪽으로만 나타나도록 교체하고(예: 내부 우측 스트립을 절대배치 div로), A6 브라우저 검증에 "빨강 새어나옴 없음"을 포함한다.

### 6.5 Option C가 **자동으로 해결**하는 항목 및 가상화 연동 규칙

- 빈 프레임 점선 placeholder(`show-placeholder-borders`)가 스팬 전체에 그대로 나타남(프레임이 진짜 요소라서 — 회고 §3 소거).
- 히트/선택/리사이즈 핸들/커서/IME — 전부 소유 면의 실제 요소에서 그대로 동작(투영 히트 라우팅/미러 **구현 금지** — v2 최대 복잡도였음).
- **가상화(PageMountManager) 연동 (필수 규칙)**:
  - 걸침 프레임은 소유 면의 실제 DOM 자식이므로, 소유 면이 언마운트(park)되면 걸친 면의 화면에서도 프레임이 통째로 증발한다.
  - 따라서 **걸침 프레임의 대상 면(D₁..Dₙ) 중 어느 하나라도 뷰포트에 의해 마운트되면, 그 프레임의 소유 면(A)도 함께 강제로 `PageMountManager.pin(ownerPageId)`하여 마운트 상태를 유지한다.**
- **z 교차 계약 (D-12)**:
  - 걸침 프레임의 z-index가 1 이상(`zIndex = Math.max(1, zIndex ?? 0)`)으로 보정되므로, CSS Stacking Context 명세(Step 6)에 따라 항상 모든 면의 배경(Step 5) 위에 정상 페인트된다.
  - A1~A8이 충족되면 별도의 복제/투영 z 코드 없이 **CSS 표준 동작으로** 면별 z-index 교차가 자연스럽게 성립한다.

---

## 7. 오버랩 — 통합 쌍(pair) 처리 (정방향 · 역방향 · 스팬×스팬)

> 규칙(전역 단일): **"모든 텍스트 프레임은, z가 자신보다 엄격히 높은 교차 프레임을 피해 흐른다 — 면 소속 무관."**
> Option C의 전역 paint 순서가 이 규칙과 정확히 일치하므로 별도의 z 특수규칙/강제 회피가 필요 없다(D-7, D-12).

### 7.1 쌍 커버리지 — 4가지 조합과 담당 기계

| 소비자(텍스트)               | 소스(회피 대상)                        | 담당 기계                                                                                                  |
| ----------------------------- | --------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| P의 로컬 텍스트               | P에 유입하는 걸침 프레임                  | **외래 주입**(§7.2) — P의 점유 목록                                                                            |
| 걸침 프레임 S의 텍스트          | 걸친 면의 로컬 프레임                      | **외래 주입**(§7.2) — 역방향                                                                                  |
| 걸침 프레임 S₁의 텍스트        | 같은 면에 유입하는 **다른 걸침 프레임 S₂**  | **외래 주입**(§7.2) — 스팬×스팬 (초기 설계 누락분 — 서로 다른 소유 면의 걸침 프레임끼리 교차 시 필수)             |
| O의 텍스트(로커/걸침 모두)     | O의 형제 프레임(스팬 포함, 같은 면 소유 전부) | **기존 intra-page `overlayElements` — 변경 금지.** §6.3 폭 오버라이드 덕에 **교차 판정이 스팬 전체 rect로 자동 동작** |

**배제 규칙(이중 주입 방지의 핵심)**: `owner(T) === owner(U)` 인 쌍은 **기존 형제 기계에 위임**한다(외래 주입에서 skip). 같은 소유 면의 두 프레임 — 로컬×로컬, 로컬×스팬, 스팬×스팬 전부 — 는 한 좌표계(소유-로컬)에 있으므로 기존 형제 기계가 스팬 rect로 정확히 처리한다. §6.3 폭 오버라이드 설정 시 `_generation++`로 형제 `overlayElements` 캐시를 무효화해야 한다(stash `setCrossPageSpan` 참조).

### 7.2 외래 주입 알고리즘 (②-e, 순수 계산)

**입력**: 각 면의 점유 목록(§3.3 레지스트리 + 각 면의 로컬 프레임 엔진). **출력**: `foreignOverlaysByConsumerFrameId: Map<frameId, ForeignOverlapSource[]>` — 문서 단위 1회, **파생·미저장**.

```
seen = Set<(T.frameId, U.frameId)>
for each 면 P (문서 순서):
  // 점유 목록 — 이 면에 실제로 그려지는 모든 최상위 프레임
  entities(P) = P의 로컬 프레임 엔진들        // rect = 엔진 absRect(이미 P-로컬), z = engine.zIndex,
                                          // textWrapMode = contentElement 데이터에서 읽음
             + P.crossPageInbound            // rect = entry.renderRectLocal(§3.3), z = entry.zIndex,
                                          // textWrapMode = entry.textWrapMode, 엔진 = entry.sourceFrameEngine
  for each T in entities(P) 중 "contentElement가 TextFrameEngine인 것"(텍스트 소비자):
    for each U in entities(P), U ≠ T:
      if owner(T) === owner(U): continue      // §7.1 배제 — 형제 기계가 처리
      if U.zIndex <= T.zIndex: continue        // 엄격히 높음만
      if U.textWrapMode === 'none': continue  // 소스 자격 없음
      if rects(P-로컬) 기하 교차 없음: continue
      if (T.frameId, U.frameId) ∈ seen: continue  // 여러 면을 공유해도 쌍당 1회
      seen += (T.frameId, U.frameId)
      // 소스 rect를 **소비자 소유-로컬**로 평행이동:
      //   T가 P 로컬 → P-로컬 그대로
      //   T가 inbound(소유 O_T) → x += offset(O_T→P), y 동일(A7)
      source = buildForeignSource(U.rect→소비자-로컬, U.rotationDeg, U.contentType, U.contentElement)
      foreignOverlaysByConsumerFrameId[T.frameId].push(source)
```

- **좌표 정합성**: 같은 (T,U) 쌍이 여러 면을 공유해도 오프셋 표 정합(§2) 때문에 어떤 면에서 계산하든 절대 위치가 동일 — 첫 공유 면에서 1회 주입.
- **음수 좌표는 정상**: P-로컬의 걸침 rect는 좌측 면에서 시작해 음수 x를 가질 수 있다. 소비자의 라인은 자기 면 안에만 있으므로 기존 기하 회피 엔진이 면 내 부분만 자동 회피한다.
- **비걸침 문서(모든 crossPageInbound 비어 있음)는 이 알고리즘을 skip한다 — 0비용**(R4 byte-identity).
- 소비자 T가 inbound 엔티티인 경우(역방향/스팬×스팬)에도 `entry.sourceFrameEngine`로 텍스트 엔진에 도달한다 — 별도 역방향 조회 기계가 없다(정·역방향이 **하나의 알고리즘**).

### 7.3 합성 오버랩 소스 (`ForeignOverlapSource`) — FrameEngine duck-type

기존 오버랩 엔진이 소비하는 최소 인터페이스만 구현한다(**v2 `CrossPageFoldOverlay`/`transientOverlays`와 동일 패턴 — stash 참조, 신규 패턴 금지**):

```ts
interface ForeignOverlapSource {
  absRect: AbsRect;            // 소비자 소유-로컬 mm
  absTransformS: AbsTransform; // 비회전: identityTransform() (rect가 이미 배치됨)
                              // 회전: Translate(rect.left, rect.top) ∘ RotateAboutCenter(θ, w/2, h/2)
  contentType: FrameContentType;
  contentElement: ImageEngine | TextFrameEngine | TableEngine | null; // 이미지 contour(rgba·textWrapOffset) 경유
  rotatedAabbOf(): AbsRect;   // 회전 쿼드 AABB
}
```

- `textWrapOffset`·rgba 등 세부 소스 속성은 합성 소스가 **복제하지 않고 `contentElement`를 경유해 기존 엔진이 그대로 읽는다.**
- **이미지 contour 좌표계 보정 (필수)**: `contentElement`가 `ImageEngine`이고 `textWrapMode === 'contour'`인 경우, 원본의 `displayRect`는 원본 소유 면 기준이므로, 소비자 소유-로컬 좌표계로 병진(translate)된 래퍼(`transient-overlay.ts`의 `TransientImageOverlay` 패턴)를 `contentElement`로 감싸서 주입한다 (라인 rect와 displayRect 좌표계 일치 보장).
- 빌더: `buildForeignSource(rect, rotationDeg, contentType, contentElement): ForeignOverlapSource`.
- contour/frame 판정, 회전 인식(`computeOverlap`·`rotatedAabbOf`) 등 나머지 판정은 **기존 오버랩 엔진이 그대로 수행**한다.

### 7.4 주입 경로 · 캐시 계약

- 주입은 기존 **`TextFrameEngine.updateOverlayContext(overlayEngines, …)` 경로를 태운다(신규 엔진 배관 금지).** ②-e의 `foreignOverlaysByConsumerFrameId`를 각 면의 기존 오버랩 refresh(`_refreshTextFrameOverlays`류)가 소비자 엔진에 전달할 때 **기존 형제 목록에 append** 한다.
- **캐시 무효화는 자동**: `_computeLayoutInputHash`가 오버랩 위치를 포함하므로, 스팬 변경(삽입·이동·리사이즈·zIndex 변경)이 외래 소스 위치를 바꾸면 텍스트 캐시가 저절로 무효화된다 — 별도 무효화 코드를 만들지 않는다.
- **z 필터와 textWrapMode 필터는 주입(§7.2)의 책임**이다 — 기존 `overlayElements` 빌더는 형제만 보므로, 필터를 한 곳(§7.2)에서 담당해 이중 필터/누락을 구조적으로 배제한다.

### 7.5 동일 z 타이

회피 없음(엄격히 높음만), paint는 DOM 순서 → 로컬(나중)이 위. 계약 D-12로 문서화.

---


### 7.6 구현 노트 (P5 — 2026-11-06)

- **합성 소스 = `TransientOverlay` 재사용** (신규 클래스 없음): 레지스트리의 `sourceFrameEngine` + 소비자 소유-로컬 rect로 생성한다. 회전은 `TransientOverlay.absTransformS`가 rect 중심으로 재앵커한다.
- **이미지 contour 좌표 보정**: `TransientOverlay.contentElement`가 `TransientImageOverlay`로 `displayRect`를 소비자 좌표로 병진한다 (기존 드래그 오버레이 패턴 재사용).
- **주입 경로**: `PageEngine.setForeignOverlays(map)` + `PageEngine.refreshOverlays()` — 기존 `updateOverlayContext`·캐시 해시 경로를 그대로 탄다 (신규 배관 없음).
- **게이팅은 P-로컬, 주입 rect는 소비자 소유-로컬**: 교차 판정은 같은 면 좌표에서, 주입은 `offset(소유→P)` 병진 후 수행한다. (구현 중 게이팅에 주입 rect를 사용해 역방향/스팬×스팬이 누락되는 결함을 발견·수정.)
- **회전 소스**: 레지스트리에 회전 전 **선언 rect**(`declaredRect`)를 보존해 쿼드를 재구성한다 (AABB를 다시 회전하지 않는다).
- **0비용**: 걸침 해석 결과가 없으면 외래 맵을 만들지 않고 `_refreshTextFrameOverlays`의 배열 참조도 그대로 유지한다 (R4).

---

## 8. 회전 — 자동 걸침 (descriptor 없음)

| 규칙          | 내용                                                                                                       |
| ------------- | ---------------------------------------------------------------------------------------------------------- |
| R-1 자동 걸침  | `rotation !== undefined`인 면 직속 프레임은 **descriptor 없이** 쿼드(§4.5)가 2개 이상 면과 교차하면 자동으로 레지스트리에 등록. containment 완화 대상에 포함 |
| R-2 소유 면    | **선언 부모 면**(데이터 이동 없음). "최좌측 소유" 규칙의 예외 — 회전은 시각 변환이므로 매 회전 tick마다 데이터 재부모하면 데이터 요동. 레지스트리가 렌더/오버랩/인쇄를 모두 처리하므로 소유 선택은 렌더 중립적 |
| R-3 단 예외    | 정적 회전 텍스트는 **프레임 로컬 선언 단**(D-3 예외). 복합 단 주입 대상 아님(§4.4는 축정렬 전용). 라인 높이는 소유 면 기준(엔진 문맥이 소유 면 그리드) |
| R-4 폭 오버라이드 | 없음 — 선언 사각형 + CSS 회전이 넘침을 만든다(§6.3)                                                            |
| R-5 D3 소거    | descriptor 보유 프레임에 회전 설정 → descriptor 소거 + warn, R-1로 전환                                          |
| R-6 인쇄      | 스니펫(로컬 선언 크기) + 회전 배치 + 면 클립(§9.4) — `overlay-image.ts`의 기존 회전 경로(`rotateDegrees`, FRAME_ROTATION §3.1 앵커 계약) 확장 |
| R-7 편집      | 리사이즈는 기존 회전 AABB 기계(`rotatedAabbOf`, 커밋 b4b9a7b) 재사용. **소유 면 변경은 move(이동) 시에만**(§10.4) |

---

### 8.1 구현 노트 (P7 — 2026-11-06)

- **D3 소거**: descriptor 보유 프레임에 `rotation`이 설정되면 **DOM·엔진 양쪽에서 descriptor를 데이터에서 제거**하고 경고한다 (`frame.element` rotation setter / `FrameEngine.rotation`·`data` setter). 회전 자동 걸침(R-1)으로 전환된다.
- **쿼드 스캔·레지스트리**: P1의 `resolveRotatedCrossPage`(SAT) + P3의 z 하한/containment를 그대로 사용한다. 회전 스팬은 **폭 오버라이드가 없다**(R-4) — 선언 rect + CSS 회전이 넘침을 만든다.
- **인쇄 회전 배치**: 스니펫은 회전 전 로컬로 그린다(postData 원점 평행이동 + `rotation` 필드 제거). 배치 시 중심 회전과 등가가 되도록 **회전 후 좌하단 앵커**를 계산해 `drawPage({ rotate: -θ })`로 그린다(스니펫 자체 회전 + 페이지 경계 클립).
- **편집 R-7**: 회전 프레임 리사이즈는 FRAME_ROTATION §6.2의 v1 가드(핸들 숨김/비활성)를 유지한다 — P7은 회전 스팬의 이동·표시·인쇄를 검증하며, 회전 리사이즈 활성화는 별도 과제다. 소유 면 변경은 move에만 적용된다.

---

## 9. 인쇄 — 통일 스니펫 + 면별 크롭 (D-8)

### 9.1 파이프라인

```
걸침 프레임(레지스트리 기준, 전 타입·회전 포함)
  → [1] 스니펫 생성: 스팬/로컬 크기의 서브-PDF 1개에 프레임 전체(배경·테두리·콘텐츠)를 그린다
  → [2] 각 관여 면 P의 PDF: 스니펫을 embed 하고 P의 물리 경계로 클립해 그린다 (회전 시 기존 회전 배치 계약 적용)
비걸침 프레임: 현행 파이프라인 그대로 (R4 byte-identical — 절대 손대지 않는다)
```

### 9.2 레이아웃-엔진 측 (소유 책임)

- `PageEngine.printPostData`: **레지스트리에 등록된 걸침 프레임의 직접 emit을 제외**한다(소유 면 포함 — 스니펫이 소유 몫까지 덮는다). 스니펫 생성용 원본 데이터는 프레임 엔진의 `printPostData`/`buildPrintPostData`를 문서 단위 수집 단계(9.3-a)에서 호출해 얻는다.
- `extract-post-data.ts`(apps/pdf-gen): 문서를 1회 순회하며 `spanSnippets: Map<frameId, {snippetPdfBytes: Uint8Array, placements: per-page {x,y,w,h,rotation?,clipRect}}>`를 생성 — 페이지 스트림(`createPageStream`)보다 **먼저**(모든 면의 스트림이 같은 스니펫을 참조).
- **청크(`chunkPages`) 경계 안전**: `render-pdf.ts`의 청크 분할로 `PDFDocument`가 청크마다 새로 생성되므로, 스니펫은 `Uint8Array` 바이트로 보존하고 청크 문서마다 `pdfDoc.embedPdf(...)`를 1회 호출해 청크 로컬 `embeddedPage`를 획득한다(청크 간 pdf-lib 객체 공유 불가 문제 해결).
- 좌표: 스니펫 로컬(0,0)=렌더 사각형 좌상단. 면 P 배치: 소유-로컬 렌더 사각형 좌상단을 P-로컬로 평행이동(`left − offset(소유→P)`), 클립 rect = `[0, P.width] × [0, P.height]` (물리). `MM_TO_PT = 72/25.4`(overlay-image.ts 기존 상수). 걸친 면 배치는 레지스트리의 `renderRectLocal`(§3.3)을 그대로 써도 된다(동일 값, 미리 환산됨).
- **드로우 순서 = 전역 z-index**: 면 PDF의 로컬 항목과 스니펫 embed는 **z-index 오름차순으로 병합해 그린다**(D-12 인쇄 패리티 — 레지스트리의 `zIndex` 필드가 이 병합을 지탱). 걸침 프레임의 직접 emit 제외(위)와 함께, 면의 printPostData 조립 시 로컬 항목과 스니펫 placement를 하나의 z-정렬 목록으로 합친다.

### 9.3 pdf-gen 신규 작업 (가장 큰 신규 투입)

1. **콘텐츠 렌더러 일반화**: `render-pdf.ts`의 "printPostData를 PDFPage에 그리는" 루틴을 `drawPostDataItems(pdfDoc, targetPage, items, originMm)` 형태로 추출 — 텍스트(char 벡터+폰트 임베딩, load-fonts 경로 유지)·표·배경/테두리가 **임의의 PDFPage + 원점**에 그려지게 한다. 이것이 "텍스트 스니펫 렌더러"의 전부다(새로 쓰지 말고 **추출**).
2. **스니펫 조립**: 9.3-1로 전폭 서브-PDF 생성 + 캐싱(프레임당 1회).
3. **embed+클립 배치**: 페이지 스트림에서 `pushGraphicsState() → clip(면 rect) → endPath → drawPage(embedded, {x,y,w,h}) (+ rotateDegrees(−θ) 회전 프레임) → popGraphicsState()` — `clip`/`endPath`는 pdf-lib에서 **이미 import되어 사용 중**(image-to-pdf-snippet.ts). 회전 앵커는 overlay-image.ts의 FRAME_ROTATION §3.1 주석 그대로.
4. 텍스트가 Form XObject로 들어가는 것(최상위 벡터 아님)은 **확정된 결정**(D-8, 프레스 워크플로 요구 확인 완료).

### 9.4 타입별 스니펫 내용

| 타입     | 스니펫 내용                                                                 |
| -------- | ---------------------------------------------------------------------------- |
| 텍스트   | `buildTextFramePrintPostData` **전체 범위 호출**(비스코프 — 스코프/absXRange 계열은 부활 금지) → chars·장식·배경/테두리 |
| 이미지   | 기존 `imageToPdfSnippet` 일반화 — 스니펫 페이지=스팬 크기, 이미지는 displayRect 위치에 그림 (clip-path/mask 추출 유지) |
| 표       | 표 엔트리를 9.3-1 렌더러로 스니펫에 렌더                                          |
| 빈 프레임 | 배경/테두리만                                                                 |

---


### 9.5 구현 노트 (P6 — 2026-11-06)

- **엔진 소유 경계**: `PageEngine.printPostData`가 걸침 활성 프레임(`isCrossPageSpanActive`)을 직접 emit에서 제외하고, `DocumentEngine.crossPagePrintSpans`가 스팬별 `frameEngine.printPostData` + `rectOwner`/`pageNumbers`/`offsets`/`zIndex`를 노출한다.
- **수집 시점**: `extractPostData`가 페이지 스트림 생성 **전에** 스팬 데이터를 수집한다(스트림은 엔진을 순차 해제하므로). `pageNumbers`를 스트림과 병렬 배열로 반환해 `PagePostData` 형태는 불변 — 비걸침 문서의 기존 테스트 **byte-identical**(pdf-gen 38 tests).
- **스니펫 조립**: 스팬 `printPostData`를 `rectOwner` 원점만큼 평행이동해 스팬 크기 PDF 1장에 그린다(`drawPageContent` 재사용 — 신규 렌더러 없음). 텍스트·이미지·표·빈 프레임 전부 동일 경로.
- **embed + 클립**: 스니펫은 `Uint8Array`로 캐시하고 **청크 문서마다** `pdfDoc.embedPdf()`로 1회 임베드한다(청크 간 pdf-lib 객체 공유 불가 문제 해결). 면 경계 클립은 `moveTo/lineTo/closePath → clip → endPath` 그래픽 상태 안에서 수행한다.
- **z 병합**: 로컬 항목을 스팬 z 기준 버킷(`z < span.z` → 스니펫 → 나머지)으로 나눠 그린다. 같은 z는 로컬이 나중에 그려져 위로 온다(D-12).
- **회전 스팬**: P7에서 스니펫 회전 배치를 구현했다(비회전과 동일한 `embedPdf` + 페이지 클립, 배치만 `rotate: -θ`).

---

## 10. 편집

### 10.1 insert — 미리보기 (참조 구현: stash `insert-controller.ts`)

- 미리보기 클램프: **행 결합 경계**로 확장(`_getRowBounds`: 드래그 면과 세로로 겹치는 같은 행 면들의 rect 합집합) — 페이지 클램프 유지 시 "페이지를 못 넘는" 회고 §4 함정.
- 정적 크로스 미리보기 스냅: **좌=소유(좌측) 그리드 단 경계, 우=끝 면 그리드 단 경계, 상/하=소유 면 라인 스냅**(`_snapCrossPreview`).
- **높이 스냅 필수**: 가로 드래그는 height=0 → `_finishInsert`의 `height ≤ 1` 조기 종료 함정(회고 §4-3). 크로스 분기에서 높이를 최소 1라인으로 스냅.
- **걸침 감지**: "좌표를 포함하는 페이지"(`x ≥ r.left && x ≤ r.right`) + 세로 겹침 — 엄격한 top-차/경계 겹침 필터는 실기하에서 놓친다(회고 §4-4). `pageContaining(leftX)`/`pageContaining(rightX)`로 소유/끝 면 결정, 동일 면이면 일반 insert.

### 10.2 insert — 완료

- 정적: `left = clamp(snapMmToGrid(소유, …).column, 0, columnCount−1)`, `width = columnCount − left`, `top = snap line`, `height = max(1, round(heightMm/lineHeight))`, `destWidth = clamp(mmToColumns(끝면, rightMm − 끝면ContentLeft), 1, 끝면columnCount)`.
- 절대: `left = clamp(leftMm − 소유ContentLeft, 0, editableWidth)`, `width = editableWidth − left`, `destWidthMm = clamp(rightMm − 끝면ContentLeft, 1, 끝면editableWidth)`.
- **z-index 최소 1 강제(D-12)**: `frameData.zIndex = Math.max(1, frameData.zIndex ?? 0)`.
- 소유 면에 `appendChildData` 후 **T1 트리거(§5.2) — 이 줄을 빼먹으면 스팬이 절대 해석되지 않는다(회고 §2, 세션 실측).**

### 10.3 리사이즈

- **우측(끝 면 에지)**:
  - 확장/조정: `destWidth`(정적)/`destWidthMm`(절대) 재인코딩, 행 경계 클램프. 완료 후 T3.
  - **축소로 스팬 해제**: 끝 면 폭을 줄여 소유 면 내로 완전히 들어오면(`destCount === 0`), `crossPage` descriptor를 삭제(소거)하여 일반 프레임으로 환원. 완료 후 T3.
- **좌측(소유 면 에지)**:
  - **확장(왼쪽으로 드래그)**: 새 좌단이 소유 면보다 왼쪽 면 L에 진입하면 **소유 면 변경(L로 이관)**.
  - **축소(오른쪽으로 드래그)**: 새 좌단이 기존 소유 면을 완전히 벗어나 오른쪽 면 R에 진입하면 **소유 면 변경(R로 이관)**.
  - 소유 면 변경 절차: ① 기하에서 새 소유 면 결정(`pageContaining(새좌단)`) ② frameData를 새 소유 면에 재부모(`removeChildData → appendChildData`) ③ 새 소유 면 그리드로 재인코딩 — 정적: `left'=clamp(snap col, …)`, `width' = 새소유.columnCount − left'`, `destCount' = 끝면Index − 새소유Index`, `destWidth` 불변, `top' = 새소유 그리드 라인 스냅`; 절대: `left' = 좌단 − 새소유ContentLeft`, `width' = 새소유.editableWidth − left'`, `destWidthMm` 불변 ④ T2. (재부모·롤백 기계: stash `_tryReparent`의 `reencodeCrossPage` + HEAD의 회전 reparent b4b9a7b 선례.)
- **상/하**: 높이만. T3.
- **회전 프레임**: 기존 회전 리사이즈(AABB) + 레지스트리는 T4/T3 트리거의 재해석으로 갱신. 소유 변경 없음(R-7).

### 10.4 이동(move)

기존 cross-page 드래그(`crossPageDrag` → `_tryReparent`)에 걸침 확장: 드롭 후 소유 면(=최좌측 교차 면)이 현재 부모와 다르면 §10.3-좌측과 동일한 재부모+재인코딩. T2.

### 10.5 앱(layout-ui) 속성 UI

stash의 `frame-style-dialog.tsx`(destCount/destWidth 입력) + `layout-editor-utils.ts`(추출/적용)을 복원하되, **stale-dist 브리지(`CrossPageCarrier`/`crossPageOf`/`withCrossPage`)는 제거** — P1 이후 dist 타입에 `crossPage`가 있으므로 직접 접근. 변경 후 T5. (layout-ui는 dist 사용 — **layout-element 변경 시 dist 재빌드 + 서버 재시작 필수**, 회고 §6.)

---


### 10.6 P4 보완·알려진 제한 (2026-11-06)

| 항목 | 상태 |
| --- | --- |
| **리사이즈 라이브 프리뷰** | **해결** — rAF에서 `_applyCrossPageResize(..., commit=false)`로 `destWidth`/`destWidthMm`·프레임 폭을 실시간 재인코딩하고 문서 레이아웃을 트리거한다. 브라우저 검증: 드래그 중 destWidth 증가 + DOM 우단 이동. |
| **move 소유 면 변경** | **해결** — 드롭 rect가 페이지 테두리와 1~2px만 접촉하는 경우 `CROSS_PAGE_EDGE_TOLERANCE_PX = 4`로 제외한다 (테두리 픽셀 때문에 이전 면이 "걸침"으로 오판되던 결함). 완전 이동 시 descriptor 소거 + 소유 면 변경을 브라우저에서 검증. |
| **layout-ui 속성 UI 런타임** | 타입체크 + dist 재빌드 완료. 실제 앱 런타임 입력 검증은 P9 예제/수동 검증에 포함. |
| 남은 제한 | 좌측 리사이즈의 **소유 면 변경**은 mouseup 커밋 시점에 적용된다(드래그 중에는 소유 면 내 클램프). 다중 선택 리사이즈는 단일 프레임 걸침 재인코딩만 수행한다. |

> 공통 원칙: 모든 편집 경로(insert/reparent/resize/속성 변경)는 데이터 변경 직후 `documentElement.layout()`을 명시 호출한다 (T1~T5).

---

## 11. 스레딩 (D-11 — 변경 0 + 순서 + 테스트)

- **thread 엔진/자동 체인 스플리터 변경 금지.** 스레딩 엔진은 용량 계산이 전무하고 `updateThreadContext → engine.layoutText() → overflowContentFrom` 연쇄로 프레임 엔진에 전부 위임(thread-engine.ts L543-548 실측) — 걸침 프레임은 복합 단이 주입된 넓은 텍스트 프레임일 뿐이라 자동으로 동작.
- 자동 체인에 crossPage 제외 가드 **부활 금지**(v2 R6 가드는 투영 모델의 유물).
- 요구사항은 §5.1 순서(② 복합 단 → ③ 배분) 하나뿐.
- 필수 테스트(§13-T): 노말→걸침 체인 / 걸침→노말(tail이 마지막 건넌 면 단에서 넘침) / 자동 체인에 걸침 본문 포함 / 걸침 프레임 타이핑(prefix 캐시) / 걸침 스레드 print 패리티.

---

## 12. 구현 페이즈 (각 페이즈 = 독립 커밋 + 검증 통과)

| 페이즈 | 범위                                                                                                     | 주 파일                                          | 검증                                                     |
| ------ | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------ | -------------------------------------------------------- |
| **P1** | descriptor 타입 + 해석기(§4: 오프셋/축정렬/쿼드 OBB/소거) + 레지스트리 + DocumentEngine 해석 단계(§5.1-②) + T-rule 트리거 지점 확보 | `src/engine/cross-page-span.ts`(신규), `frame-engine.ts`(span 상태·absWidth 오버라이드), `document-engine.ts`, `types/layout/frame.type.ts` | Node: 해석기 단위 스크립트(기하·소거·round-trip), 전 기존 회귀 green |
| **P2** | 복합 단 3경로 주입 + extractData 선언값 계약 + 레이아웃 해시                                             | `text-frame-engine.ts`, `frame-engine.ts`, `text-frame.element.ts` | Node: 복합 단 흐름·타이핑(참조: stash `verify-cross-page-frame.mjs` [1][2][3][5]) |
| **P3** | **Option C**: `setSpanActive` + ④-a 토글 + 감사 A1~A8(z≥1 포함) + 가상화 pin 연동 + overflow 표시 교정 + 벤치마크 게이트 | `page.element.ts`, `document.element.ts`(해석 배선), `page-mount-manager.ts` | 브라우저: 광폭 페인트·z 교차(후속면 배경 위 정상 노출)·가상화 pin 유지·의도치 않은 넘침 없음·성능 전후 |
| **P4** | 편집: insert 미리보기/완료(§10.1-2, z≥1 강제) · 리사이즈 L(축소/확장 소유이관)/R(축소 소거)/U/D(§10.3) · 이동(§10.4) · 앱 속성 UI 복원(§10.5) | `insert-controller.ts`, `layout-edit-controller.ts`, layout-ui 2파일 | 브라우저: 드래그 넘김+스냅+생성(참조: stash 브라우저 스크립트)·좌측 소유 변경·우측 축소 소거·속성 변경 |
| **P5** | 오버랩 정+역방향 주입(§7) — 합성 소스 재사용 + 이미지 contour 래퍼 좌표 보정                                | `document-engine.ts`(②-f), 오버랩 소스 유틸            | Node: 합성 소스 오버랩 단위 테스트 + 브라우저: 로컬 텍스트 회피/걸침 텍스트 회피 |
| **P6** | 인쇄 통일 스니펫(§9) — 9.3-1 렌더러 추출(텍스트·표) → 스니펫 조립(바이트 캐시) → embed+클립(+회전, 청크 안전) → 비걸침 회귀 | `apps/pdf-gen/*`, `page-engine.ts`(직접 emit 제외) | pdf-gen 테스트 확장: 전 타입·회전 스니펫 크롭, **비걸침 산출 byte-identical** |
| **P7** | 회전 자동 걸침(§8: 쿼드 스캔→레지스트리, D3 소거, 인쇄 회전 배치, 편집 R-7)                                      | 해석기·인쇄 배치·편집 컨트롤러                      | 브라우저+print: 회전 쿼드 2면 걸침·z 교차·스니펫 회전 크롭            |
| **P8** | 스레딩 순서 배선 확인 + §11 테스트 5건                                                                     | `document-engine.ts`(순서 확인)                    | Node: 체인 5 시나리오                                             |
| **P9** | 전체 회귀 + AGENTS.md 갱신(문서 표에 본 문서 반영) + 예제 페이지                                          | `AGENTS.md`, `examples/`                          | 전 스크립트 green + 문서 표 갱신                                  |

각 페이즈 시작 전 `docs/CROSS_PAGE_FRAME_RETROSPECTIVE.md` §9 체크리스트 해당 항목 재확인. layout-element 변경이 layout-ui에 필요한 페이즈(P1, P4)는 **dist 재빌드(`pnpm build`) 포함**.

---

## 13. 검증 매트릭스 (최소 통과 기준)

스크립트 관례: Node `npx tsx scripts/verify-cross-page-*.mjs`, 브라우저는 Playwright+vite 자체 스폰(stash `verify-cross-page-frame-browser.mjs` 패턴). 테스트 문서는 2면·3면·4면 스프레드 + 서로 다른 column/padding 조합 + (P7~) 회전 30°/45°/90°.

- **T-타입**: 빈 / 텍스트 / 이미지 / 표 × 정적 / 절대 — 각 조합에 대해: ① 해석 성공·기하 수치 ② 광폭 페인트(원소 면 요소 하나) ③ 투영 요소 부재(**음성 검증 — DOM에 `x-layout-cross-projection` 없음**) ④ 스니펫 크롭 산출.
- **T-편집**: insert 넘김(미리보기 rect가 면 경계 초과 + 스냅), 좌측 리사이즈 소유 변경(데이터 부모 이동 + 좌표 재인코딩 + undo), 우측 리사이즈 destWidth, 이동 소유 변경.
- **T-오버랩**(§7.1 4종 전부): 로컬 텍스트→걸침 회피, 걸침 텍스트→고z 로컬 회피(역방향), **스팬×스팬 회피(서로 다른 소유 면의 걸침 프레임 교차)**, 같은 소유 면 형제는 기존 `overlayElements`로 스팬 rect 교차 판정(회귀 — §6.3 오버라이드가 형제 판정에도 적용되는지), 동일 z 무회피. 각 케이스 "회피 전후 텍스트 rect"로 검증.
- **T-회전**: 쿼드 2면 자동 등록, D3 소거, 스니펫 회전 배치 산출.
- **T-스레딩**: §11 5건.
- **T-회귀**: 걸침 없는 문서에서 `snapshot-layout` byte-identical, 전 기존 verify green(119/53/33/36/25/5/6 기준선).
- **T-앱**: layout-ui에서 insert→걸침 생성(콘솔 무에러, destCount 확인) — **dist 재빌드 후**.

---

## 14. 코드 지식 (재조사 비용 절감 — 실측 기준)

| 항목                        | 사실                                                                                                    |
| --------------------------- | ------------------------------------------------------------------------------------------------------- |
| 페이지 클립                  | `page.element.ts` ≈L567 `contain: layout paint style` (L-3 감사 결정; layout/paint 둘 다 스태킹 컨텍스트 강제) |
| 행 배치                      | `document.element.ts` `_layoutPageOrder` — 행 내 직접 접합(갭 0), `SPREAD_ROW_GAP_MM`는 행 간만. 행 좌표계 절대배치 레이어 선례: `div[SPREAD_BACKDROP_ATTR]` ≈L656 |
| 증분 추가는 문서 레이아웃 안 돌림 | `appendChildData` — T-rule(§5.2)이 없으면 스팬 미해석(세션 실측)                                          |
| 스레딩 위임                  | `thread-engine.ts` L543-548: 용량 계산 0건, `layoutText`+`overflowContentFrom` 연쇄                        |
| 오버랩 규칙                  | 형제 중 z **엄격히 높고** 교차하는 프레임 회피; 합성 소스 선례 `CrossPageFoldOverlay`/`transientOverlays`; 회전 인식 `rotatedAabbOf` |
| 오버랩 주입·캐시              | 주입은 `TextFrameEngine.updateOverlayContext` 경로(신규 배관 금지); `_computeLayoutInputHash`가 오버랩 위치를 포함 → 외래 소스 위치 변경 시 텍스트 캐시 **자동** 무효화 — 별도 무효화 코드 금지 |
| 거터 덮어쓰기              | D-14: 프레임 표면(배경/테두리/이미지/빈/표)은 거터 관통 덮어쓰기, 텍스트는 composite `gaps[i]=Fᵢ`로 거터 건너뜀 |
| z-index 하한                | D-12: 걸침 프레임은 후속 면 `:host` 배경(`#ffffff`) 가림 방지를 위해 `zIndex = Math.max(1, zIndex ?? 0)` 강제 |
| 가상화 연동                  | §6.5: 걸친 대상 면(D) 마운트 시 소유 면(A)도 `PageMountManager.pin`으로 강제 마운트 유지 (DOM 증발 방지) |
| 고정 z                      | `Z_INDEX_ROLE_AD=91000`, `Z_INDEX_ROLE_HEADER=91001`, 일반 상한 `Z_INDEX_MAX_LAYOUT=90000` — 광고/헤더는 항상 걸침 위 |
| 회전 계약                    | FRAME_ROTATION §2.1 변환 체인, §3.1 인쇄 rect/rotation 필드; 회전 스니펫 배치는 `overlay-image.ts` `rotateDegrees` 경로 |
| pdf-lib 클립                 | `clip`,`endPath`,`pushGraphicsState`,`popGraphicsState` 이미 import·사용 중(image-to-pdf-snippet.ts)          |
| 텍스트 인쇄                  | 현행 char 벡터 직접 드로우 → P6에서 9.3-1로 "임의 PDFPage" 일반화                                          |
| 복합 단 인덱스 규약           | `gaps[i]`=column i **뒤** gap; `colLeftMm += columnWidths[i] + gaps[i]`(paragraph-print.ts)                |
| 스냅 유틸                    | `snapMmToGrid(model,leftMm,topMm)→{column,line}`(반올림, 클램프 없음), `mmToColumns(model,mm)`(반올림) — utils/static-grid-containment.ts |
| 절대 좌표 기준                | `relLeft = paddingLeft + left`(frame-engine.ts L544) — content 기준                                       |
| 빈 프레임 placeholder        | `frame.element.ts` ≈L450 `:host([show-placeholder-borders])` 점선 outline — Option C로 자동 스팬 전체 표시  |
| 텍스트 오버플로 표시          | `:host` box-shadow `inset 0 -8px 0 0` — §6.4 교정 필요                                                      |
| 마지막 라인 gap 제외          | 높이 공식 `min(H×lineHeight − (lineHeight−fontSize), contentHeight − top×lineHeight)` (RULES §1.8)         |
| 앱 통합                      | layout-ui는 `layout-element` **dist** import(변경 시 재빌드+재시작), `<LayoutDocument ref>` uncontrolled, `ensureIdsDeep`/`normalizeDocumentData` spread라 descriptor 보존 |
| 저장소 구조                  | `packages/layout-element` = submodule(자체 git), root repo가 포인터 관리                                    |

---

## 15. 참조 구현 접근 (stash)

롤백된 구현이 두 stash로 보존되어 있다(실패한 설계이므로 **통째로 복구 금지 — 부품 참조용으로만**):

```bash
# layout-element (v2 복합 단/v3 해석기·insert·reparent·검증 스크립트)
git -C packages/layout-element stash list
git -C packages/layout-element stash show -p stash@{0} > /tmp/opencode/span-ref.patch   # 워킹트리 오염 없이 열람

# root (layout-ui destCount/destWidth UI)
git stash show -p stash@{0} > /tmp/opencode/layout-ui-span-ref.patch
```

부품별 매핑: §4 해석기·§6.3 폭 오버라이드 = `cross-page-span.ts` / §4.4 복합 단 3경로+해시 = `text-frame-engine.ts`의 `crossPageColumns` 계열 / §10.1 insert 미리보기·감지 = `insert-controller.ts`의 `_getRowBounds`·`_snapCrossPreview`·`_resolveCrossPageInsert` / §10.3 재인코딩 = `layout-edit-controller.ts`의 `_resolveCrossPageDrop`·`_tryReparent` 통합 / 검증 스크립트 5종(해석기 45항·통합 33항·브라우저 20항 포함) = `scripts/verify-cross-page-*.mjs`.

**주의 — stash와 본 문서가 다른 점(본 문서 우선)**: stash의 v3은 투영(projection)+스팬 레이어 기반이다. 본 설계는 **투영/스팬 레이어/`_syncCrossPageProjections` 전부 폐기**하고 Option C(§6)로 렌더한다. stash에서 geometry·편집·검증 로직만 가져오고, 렌더 경로는 본 문서대로 새로 작성한다.
