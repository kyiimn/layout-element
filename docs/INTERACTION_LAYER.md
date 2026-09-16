# INTERACTION_LAYER.md — 문단 텍스트 인터랙션 단일 이벤트 레이어 설계

> **문서 성격**: 설계·구현 기록 문서. 2026-09-16 사용자 제안("렌더 서피스에 pointer-events: none,
> 투명 레이어가 이벤트 단일 소유")을 구체화한 것이다.
> **구현 상태: 단계 0~5 전부 완료 (2026-09-16)** — `DEFAULT_PARAGRAPH_INTERACTION_LAYER = true`
> 기본값화 완료(레이어 ON이 기본). 호스트가 명시적으로 `paragraph.interactionLayer = false`를
> 설정하면 기존 동작으로 되돌린다. 검증: `verify-interaction-parity.mjs` 18항목 ALL PASS +
> 레이어 ON 전수 회귀(§6 단계 5 기록) 통과.
>
> **배경**: 캔버스 하이브리드 모드의 인터랙션 패리티 감사(2026-09-16)에서 결함 4건이
> 실측 확정됐다 — A(nearest 폴백 부재 → 빈공간 클릭 커서 0 폭주), B(cc↔plain 오프셋
> 공간 불일치 → `\n` 뒤 클릭 +1 어긋남), C(더블클릭 워드 선택 전역 사멸 — LSC capture
> 차단), D(미포커스 진입 focus 소실 경쟁 — 브라우저 네이티브 focus 이동).
> 상세: `docs/notes/CANVAS_HYBRID_INTERACTION_INVESTIGATION_2026-09-16.md` (§4).
>
> **관련 문서**: `docs/EDITING_TEXT.md` §2.2/§2.2.1/§5 (행동 규격 원본),
> `docs/CANVAS_RENDERING.md` §6 (하이브리드 아키텍처 — 본 설계가 §6의 인터랙션
> 계약을 대체·보강한다), `docs/PERFORMANCE.md` §11 (가상화 — 레이어 생명주기 참조).

---

## 0. 요약 (TL;DR)

문단(paragraph)의 텍스트 인터랙션 — 클릭·더블클릭·트리플클릭·드래그·Shift+클릭·
커서 배치·포커스 진입 — 을 **모드(dom/canvas) 무관한 단일 이벤트 표면**으로 통합한다.

- **행동 규격 = 현재 DOM 모드 구현체** (문서와 어긋나면 코드가 진실 — 감사에서
  EDITING_TEXT.md §5.2 서술과 현행 코드 불일치 확인)
- 렌더 서피스(span 트리 / canvas)는 `pointer-events: none`으로 표시 전용이 되고,
  문단 rect를 덮는 **투명 히트 레이어(div)** 가 모든 마우스 이벤트를 소유한다
- **dom↔canvas 전환은 조용히(quiet)** — 제스처 시퀀스 도중 스왑이 이벤트 소실·
  포커스 소실·깜빡임 없이 통과한다 (결함 D의 구조적 해소)
- 매핑(클릭 좌표→오프셋)은 전 경로에서 **엔진 히트테스트**로 단일화한다.
  감사에서 구현·검증한 엔진 nearest 폴백 + cc→plain 정규화
  (`docs/notes/CANVAS_HYBRID_INTERACTION_FIXES_2026-09-16.patch`)가 이 레이어의
  매핑 엔진이다

---

## 1. 목표와 비목표

### 목표

1. **UX 동일성** — 사용자는 dom/canvas 전환을 지각하지 않는다. 모든 인터랙션이
   양 모드에서 동일한 결과(커서 offset, selection 범위, focus 상태)를 낸다.
2. **이벤트 소유 단일화** — 마우스 이벤트의 히트 타깃이 렌더 모드와 무관하게
   항상 히트 레이어다. span 파싱 경로(`_getSourceOffsetFromEvent`)와 엔진 쿼리
   경로의 **모드 분기 소멸**.
3. **조용한 전환** — 포커스 전환·렌더 모드 전환 시 이벤트 시퀀스 도중 경쟁이
   발생하지 않는다. 네이티브 focus 이동이 편집 세션을 침범하는 경로 제거.
4. **회귀 안전망** — 기존 검증망(caret-parking·canvas-parity J·threading-browser
   등 CDP 클릭 계열) 전부 유지 통과. 신규 패리티 검증은 양 모드 동일 시나리오를
   실행해 상태를 직접 비교한다.

### 비목표

- 이미지·테이블·박스 선택 인터랙션 무변경 — 히트 레이어는 **문단 rect 내부만**
  덮는다. 이미지 dblclick(LSC `_findImageFromEvent`), 마키, 셀 선택은 기존 경로.
- 텍스트 편집 로직 자체(커서 모델·RunMap·IME) 무변경 — 이 설계는 **이벤트 수집과
  매핑의 표면**만 교체한다. 편집 상태 머신은 그대로.
- 워커·오프스크린 캔버스 재시도 금지 계약 유지 (PERFORMANCE §11.1).

---

## 2. 현재 구조 (교체 대상) — 2026-09-16 코드 기준

### 2.1 이벤트 소유 3계층 (문제의 원천)

| 계층 | 소유자 | 위치 | 문제 |
|---|---|---|---|
| 1 | 브라우저 기본 동작 | — | mousedown의 네이티브 focus 이동이 편집 세션과 경쟁 (결함 D) |
| 2 | `TextEditController` | paragraph **버블** (controller:149-151) | `_getSourceOffsetFromEvent`가 span만 파싱 → 캔버스에서 항상 null |
| 3 | `LayoutSelectionController` | document **capture** (LSC:86-89) | `_onDblClick`이 포커스 문단도 `stopPropagation` (결함 C) |

### 2.2 매핑 경로의 모드 분기

```
클릭 → _getSourceOffsetFromEvent (span 파싱) ── span 있음 → mid-point ±1
                                              └─ null (canvas/빈공간)
                                                 → mapper.getNearestOffsetFromPoint
                                                    ├─ DOM:    span/line div 순회 (라인 밴드 포함 → 중심 거리 폴백)
                                                    └─ canvas: engine.getOffsetFromPoint (strict only → 결함 A/B)
```

DOM 경로와 canvas 경로가 **서로 다른 폴백 시맨틱**을 갖는 것이 패리티 결함의 근본이다.

### 2.3 확보된 코드 사실 (설계 입력)

| 사실 | 위치 | 설계 함의 |
|---|---|---|
| paragraph `:host` = `position: absolute; overflow: hidden`(걸침 ON 시 `visible`) | paragraph.element.ts `_applyStyle` :347-355, :375 | 히트 레이어는 **호스트 rect 내부**에 절대 배치한다. 걸침 ON 문단의 밖 돌출 부분은 §5 규칙 참조 |
| canvas 요소는 `pointer-events` 미설정(기본 auto) | canvas.element.ts constructor | `none` 설정 필요 |
| `_onMouseUp` 본체 — 드래그 소유권(`_suppressLayoutClick`), selectionEnd 통지 | controller:741-765 | document mouseup 리스너는 유지 (레이어 밖 mouseup 수집용) |
| 엔진 `getSelectionRects(start, end)` 이미 존재 (단계 3 산출) | paragraph-engine.ts:4227 | selection rect의 캔버스 경로는 이미 엔진 소유 — 레이어가 이를 그대로 소비 |
| 컨트롤러 클릭 카운터(300ms triple-click 감지) | controller:528-535 | 레이어에서도 그대로 동작해야 한다 — 이벤트 타깃만 바뀌고 핸들러 로직은 무수정 |
| 문단 light DOM = `x-layout-column[]` 또는 `x-layout-canvas` (slot 투영) | paragraph render() :497-527 / _renderCanvas :545-563 | 히트 레이어는 **shadow root에** 둔다 — light DOM은 렌더 모드가 교체된다 |

---

## 3. 목표 아키텍처

### 3.1 문단 shadow DOM 구성 (z-index 낮→높음)

```
x-layout-paragraph (호스트, position:absolute, rect = 문단 박스)
└─ shadow root
   ├─ <style>                                    (호스트 rule)
   ├─ <slot>                                    ← light DOM 투영 (column들 / canvas)
   ├─ div.hit-layer  (신설)                     ← pointer-events: auto — 유일 이벤트 소스
   ├─ x-layout-cursor                           (pointer-events: none, 기존)
   ├─ x-layout-selection                        (pointer-events: none, 기존)
   └─ textarea (1px 투명, tabindex=-1)          (기존 — 편집 입력, 레이어 밑)
```

- **히트 레이어**: `position: absolute; inset: 0; pointer-events: auto;`
  `background: transparent; z-index: Z_INDEX_TEXTAREA - 1` (cursor/selection은 그대로 위).
  렌더 서피스와 무관하게 **상시 존재**한다 — dom/canvas 전환과 생명주기가 완전히 분리된다.
- **렌더 서피스 무전력화**: `x-layout-column` (호스트 rule에 `::slotted` 선택자로
  `pointer-events: none`) + `x-layout-canvas` (`:host { pointer-events: none }` rule
  추가) — 어느 모드든 span/canvas가 히트를 가로채지 않는다.
- **textarea는 z-index를 히트 레이어 위로 유지** — 레이어가 mousedown에서
  `preventDefault()` 후 `textarea.focus()`를 소유 호출하므로 textarea 자체는
  여전히 클릭 대상이 될 필요가 없지만, IME 조합·키보드 입력의 focus 안정성을
  위해 기존 배치를 유지한다.

### 3.2 이벤트 소유권 매핑 (교체 전 → 후)

| 이벤트 | 현재 | 이후 |
|---|---|---|
| mousedown/click/dblclick (커서·드래그·워드/트리플) | paragraph 버블 (span/canvas hit) | **히트 레이어** (레이어 핸들러 → 컨트롤러 기존 로직) |
| mousemove/mouseup (드래그 종결) | document (레지스트리) | **유지** — 레이어 밖 mouseup도 수집해야 하므로 |
| 미포커스 문단 클릭 → 포커스 (§2.2.1) | LSC document capture `_onClick` | **유지** — LSC는 composedPath에 paragraph가 있는 한 그대로 동작 (레이어는 shadow 내부라 버블링이 호스트로 합류) |
| 더블클릭 편집 모드 진입 (§2.2) | LSC capture `_onDblClick` | **유지 + 가드 복원** — 감사 patch 5-C(포커스 문단 skip)가 필요하다: 레이어가 진입 시퀀스를 소유해도 LSC capture는 존재하므로, 포커스 문단의 dblclick은 워드 선택(컨트롤러)에 위임하는 소유 규율이 여전히 요구된다 |
| 우클릭 컨텍스트 | LSC `_onContextMenu` | 유지 |
| 이미지 dblclick | LSC `_findImageFromEvent` | 유지 — 히트 레이어는 문단 rect 안에만 있으므로 이미지 hit과 무관 |

### 3.3 이벤트 흐름 (이후)

```
mousedown (히트 레이어 hit)
  1. event.preventDefault()          ← 네이티브 focus 이동 원천 차단 (결함 D 해소)
  2. 컨트롤러 기존 _onMouseDown 로직  ← 매핑은 §4 엔진 히트테스트로 단일화
  3. focus() (textarea)               ← 편집 세션 진입/유지는 컨트롤러 소유
mousedown capture (LSC 문서)          ← 미포커스 → 포커스 전환(§2.2.1)은 그대로 수행
```

LSC document capture 리스너는 히트 레이어 이벤트도 composedPath에 paragraph
호스트를 포함하므로 **무수정**으로 동작한다 (shadow 내부 이벤트는 host로 retarget,
capture는 문서에서 먼저 실행 — 순서: LSC capture → 히트 레이어 target phase →
호스트 버블 → 문서 버블).

---

## 4. 매핑 엔진 — 엔진 히트테스트 단일화

### 4.1 단일 경로

클릭 좌표 → 오프셋 매핑은 **한 가지 구현**만 존재한다:

```
hit-layer 이벤트 (clientX, clientY)
  → mapper.getNearestOffsetFromPoint (기존 공개 API — 시그니처 무변경)
    → (모드 무관) 엔진 getOffsetFromPoint(xMm, yMm)
       ├─ strict containment (파트/걸침 히트)     ← 기존
       ├─ nearest 폴백 (라인/컬럼 스냅)            ← 감사 patch 5-A
       └─ 반환 정규화 cc→plain                    ← 감사 patch 5-B
```

- 컨트롤러의 `_getSourceOffsetFromEvent`(span 파싱)은 레이어 경로에서 **더 이상
  히트를 판별하지 않는다** — 대신 전 클릭이 `getNearestOffsetFromPoint`를
  통과한다. span mid-point ±1 규칙은 엔진의 글자 중심 규칙(strict 파트 히트)과
  동일 시맨틱이므로 행동이 유지된다 (§7 검증 코퍼스가 ±1 허용 판정).
- DOM 모드도 동일 경로를 탄다 — **양 모드가 같은 코드를 실행**하는 것이 패리티의
  구조적 보장이다. `useEngineCoordinateQueries = true`(단계 0) 덕분에 DOM 모드에서도
  엔진 좌표 경로가 이미 검증돼 있다.
- 감사 patch(5-A nearest 폴백 + 5-B plain 정규화)는 이 절의 요구사항 그 자체다 —
  **착수 시 첫 커밋으로 재적용**한다 (`docs/notes/CANVAS_HYBRID_INTERACTION_FIXES_2026-09-16.patch`).

### 4.2 매핑 행동 계약 (현행 DOM 구현체 기준 — 검증 규격)

| 클릭 지점 | 기대 동작 (DOM 현행 = 규격) |
|---|---|
| 글자 span 위 | 글자 중심(mid-point) 기준 좌/우 → offset / offset+1 |
| 후행 공백 / 파트 우측 빈공간 | 해당 라인의 마지막 글자 뒤 (라인 끝) |
| 선행 공백 / 파트 좌측 빠이공간 | 해당 라인의 첫 글자 앞 (라인 시작) |
| 라인 사이 행간 | y에 가장 가까운 visible 라인으로 스냅 후 위 규칙 |
| 문단 하단(마지막 라인 아래) | 마지막 visible 라인으로 스냅 |
| 오버플로(숨김) 라인 | 매핑 금지 — visible 라인으로 클램프 (DOM `display:none`과 정합) |
| 빈 라인 | 라인 시작 offset |
| 문단 rect 밖 | 무시 (컨트롤러 `_onClick`/`_onMouseDown` rect 내부 가드 유지) |
| 컨텐츠 없는 문단 | null (매핑 없음) |

주: **±1 허용 판정** — DOM span의 `getBoundingClientRect`는 장평 scale(0.88)이
반영된 시각 rect라 엔진 배치 rect와 미세 차이가 있다 (감아 §4 부차 관찰). 패리티
검증은 ±1로 판정한다.

### 4.3 문단 로컬 mm 변환 (레이어→엔진)

`_getOffsetFromPointEngine`(mapper:635)의 기존 공식을 그대로 소비한다 —
클라이언트 px → 문단 로컬 mm(호스트 rect 원점 차감 + ppm×scale) + `parentAbsRect`
원점 가산 = 지면 절대 mm. 신규 좌표 공식 금지 (RULES §10 — 엔진 게터 소비 원칙).

---

## 5. 조용한 전환 (quiet swap) 계약

### 5.1 문제의 재인용 (결함 D)

미포커스 캔버스 문단 진입 시퀀스: mousedown(canvas hit) → LSC click capture →
`focusParagraph` → 컨트롤러 생성 + textarea.focus → `_onFocus` →
`markStructureChangedAndRender()` (DOM 복귀 렌더 **microtask 예약**) →
**두 번째 mousedown이 렌더보다 먼저 도착** → hit 대상이 canvas→span으로 바뀌는
도중 blur 이벤트(네이티브 focus 이동) → focused 소실.

### 5.2 구조적 해소 원칙

1. **히트 타깃 불변** — 렌더 모드가 교체돼도 mousedown/dblclick의 타깃은 항상
   히트 레이어다. 스왑 도중 "같은 클릭 시퀀스의 hit이 바뀌는" 일이 구조적으로
   없다 (레이어는 스왑과 무관하게 상시 존재).
2. **네이티브 focus 진입 차단** — 레이어 mousedown 핸들러의 첫 동작이
   `event.preventDefault()`다. mousedown의 기본 동작(focus 이동·텍스트 선택
   시작)이 발생하지 않으므로, 브라우저가 편집 세션의 focus를 침범할 경로가
   원천 차단된다. focus는 오직 컨트롤러의 `focus()`(textarea)만이 소유한다.
3. **스왑 타이밍** — `_onFocus`의 `markStructureChangedAndRender()`(DOM 복귀)는
   유지하되, 히트 레이어가 상시 존재하므로 스왑이 이벤트 표면을 건드리지 않는다.
   커서/selection 오버레이는 shadow root에 있어 스왑과 무관하다 (paragraph
   render가 light DOM만 교체하므로 — 코드 사실 §2.3).
4. **렌더 서피스 pointer-events는 한 번 설정** — 모드 전환마다 토글하지 않는다.
   column(`::slotted` rule)과 canvas(`:host` rule) 모두 영구 `none`이다.

### 5.3 전환 시나리오 명세

| 시나리오 | 순서 보장 |
|---|---|
| 캔버스 문단 클릭 진입 | md(레이어) → preventDefault → LSC capture click → focusParagraph → 컨트롤러 focus → `_onFocus` → DOM 복귀 렌더 예약 → (렌더가 microtask에서 실행돼도 클릭 시퀀스의 후속 이벤트는 레이어에 계속 도착) → md2/up2/click2/dblclick 전부 레이어 hit → 워드 선택 정상 |
| 포커스 유지 중 문단 재클릭 | 레이어 hit → 컨트롤러 `_onMouseDown` → 매핑·커서 이동 — 렌더 모드 무관 |
| blur → 캔버스 복귀 | `_onBlur`의 `flushRender()`(canvas 복귀) — 레이어는 무동작 (존재 유지) |
| 가상화 detach/attach | 레이어는 shadow 소유이라 컨트롤러와 함께 재생성된다 — `verify-remount-canvas` 시나리오가 그대로 통과해야 함 |

---

## 6. 구현 계획 (단계별 — 각 단계 독립 커밋·검증)

### 단계 0 — 감사 patch 재적용 (매핑 엔진) — ✅ 완료 (2026-09-16)

`docs/notes/CANVAS_HYBRID_INTERACTION_FIXES_2026-09-16.patch` 재적용 완료:
엔진 nearest 폴백(5-A) + cc→plain 정규화(5-B) + LSC dblclick 포커스 가드(5-C).
재적용 후 핵심 회귀 재확인 — hanging 82P·canvas-parity 31P·caret-parking 28P ALL PASS.

> 5-C는 오버레이에서도 여전히 필요하다 — LSC document capture는 레이어 아래에서도
> 존재하므로, "포커스 문단의 dblclick은 컨트롤러에 위임"하는 소유 규율은 이벤트
> 표면과 독립적인 규칙이다.

### 단계 1 — 히트 레이어 요소 — ✅ 완료 (2026-09-16)

구현 내역:
- `DEFAULT_PARAGRAPH_INTERACTION_LAYER = false` 상수(constants/defaults.ts)
- `LayoutParagraphElement.interactionLayer` 속성 + `_updateInteractionLayer()`
  (레이어 div 생성/제거 — shadow root, `inset:0; pointer-events:auto; z-index: Z_INDEX_TEXTAREA`,
  `aria-hidden="true"`, `data-interaction-layer`)
- **레이어 mousedown `preventDefault()`** — 네이티브 focus 이동 차단(조용한 전환 §5.2-2),
  `stopPropagation` 미호출(LSC 소유 규율 보존)
- 렌더 서피스 무전력화 — paragraph `::slotted(x-layout-column) { pointer-events: none }` rule
  (flag ON 시에만 insert/delete — flag OFF byte-identical) + `x-layout-canvas.pointerEvents`
  속성('none' 시 `:host` rule에 반영, 캐시 키에 상태 포함)
- 컨트롤러 `_interactionTarget` 스냅샷(생성 시점 히트 표면) + `retargetInteractionLayer()`
  (토글 시 재동기화 — 토글 이전 생성 컨트롤러의 리스너 불일치 해소)
- `_getSourceOffsetFromEvent`: 레이어 경로에서 span 파싱 스킵 → 전 클릭 엔진 매핑
- `_onDoubleClick`: span 부재/빈공간 시 `getNearestOffsetFromPoint` 폴백 — 워드 선택 성립

### 단계 2 — 결함 D 소멸 실측 (채택 판정 관문) — ✅ ALL PASS (2026-09-16)

첫 판정에서 **결함 D의 근원이 재확정**됐다: blur의 근원은 브라우저 네이티브 focus 이동이 아니라
**LSC 클릭/dblclick 진입 경로의 `focusParagraph` → controller-not-found 판정 → destroy/재생성**
이었다 (실측: `_controllers` Set 비어있음 + `paragraph.editableText=false→true` 스택 포획).
레이어의 preventDefault만으로는 소멸하지 않아 다음을 함께 수정했다:

- **`focusParagraph` 재생성 분기 완화** — 인덱스(Set) 미발견 시에도
  `paragraph.editController`(신설 공개 게터)로 실제 연결 컨트롤러를 소유한다.
  destroy/재생성은 최후 수단(연결 컨트롤러 부재)에만. 파괴적 재생성이 편집 세션
  (IME 조합·pending 스타일·커서)을 파괴하고 네이티브 blur를 유발하는 경로 제거.
- **LSC 소유 규율 전환** — `_onDblClick`·`_onClick` 텍스트 편집 진입 분기의 소유
  기준을 "포커스 여부"에서 **"컨트롤러 존재 여부"**로 전환: 컨트롤러가 있는 문단은
  컨트롤러가 이벤트를 소유(자체 핸들러가 focus를 수유), LSC 진입은 컨트롤러 부재
  문단만 수행한다. (실측: 미포커스 dblclick에서 워드 선택 미발화 — LSC capture가
  target phase에 도달 전 중단하는 것을 composedPath 관찰로 확정)

**최종 판정**: flag ON 캔버스 모드 미포커스 빠른 dblclick → focused 유지 + 워드 선택
0..14, 빈공간 nearest 31, 포커스 상태 워드 선택 — 전부 소멸 실측 ✓ (채택 확정).

### 단계 3 — 매핑 단일화 완결 — ✅ 완료 (2026-09-16)

- mapper `_isCanvasMode()`를 **엔진 쿼리 판정**으로 확장 — `renderMode === 'canvas'`
  또는 `interactionLayer === true`면 엔진 쿼리 경로(레이어 문단은 렌더 모드와 무관하게
  span 히트가 없으므로). dom/canvas 양 모드가 동일 매핑 코드를 실행한다.
- 회귀: caret-parking 28P·text-click-focus 4P·threading-browser 49P·canvas-parity
  31P·remount-canvas 9P·ime 25P ALL PASS.

### 단계 4 — 패리티 검증 정식화 + 전수 회귀 — ✅ 완료 (2026-09-16)

- `verify-interaction-parity.mjs` 신설 — **18항목 ALL PASS** (S1~S11 시나리오:
  미포커스 클릭 진입/빈공간 nearest/빠른 dblclick 포커스 유지+워드 선택/드래그/
  트리플/Shift+클릭/멀티블록 plain 매핑/레이어 pointer-events 구조).
  감사 결함 A·B·C·D의 재현 시나리오가 회귀 방어로 포함됨.
- scripts/README.md 등재 완료.
- flag OFF 전수 회귀: hanging 82P+11P·dom-diff·multicolumn·word-wrap 32P·
  inline-metrics 47P·pending-style 31P·style-revert 42P·threading 115P·
  threading-browser 49P·overflow-clamp 24P·ime 25P·engine-node 25P·
  virtualization 47P·text-decoration 60P·image-edit 64P·progressive 21P·
  page-reorder 4P·chain-split 33P·hangul-glyph 25P·story-refresh 30P·
  text-click-focus 4P·obfuscated — **ALL PASS**.
- `verify-visual-render` 4 FAIL은 HEAD 동일 기존 상태(canvas 기본 예제 ×
  span 전제 판정 스크립트 불일치 — 본 작업과 무관, stash 검증으로 확정).
- flag ON 표적 회귀: End 주차(bias end)·타이핑 커밋·Backspace·IME 커밋 — ALL PASS.

### 단계 5 — 기본값화 (레이어 ON) — ✅ 완료 (2026-09-16)

`DEFAULT_PARAGRAPH_INTERACTION_LAYER = true` 전환 — 레이어 ON이 기본. 기존 동작은
`paragraph.interactionLayer = false`로 참조 구현 보존.

**기본값화 중 발견·수정한 결함 2건**:
1. **`::slotted` rule의 무전력화 불충분** — `pointer-events`는 상속되지 않는 CSS
   속성이라 column 요소에 `none`을 줘도 column shadow 내부의 line/part/span이
   자체 기본값(auto)으로 히트됐다 (실측: text-click-focus CDP 클릭의 composedPath[0]
   이 span). 수정: `x-layout-column`에 `pointerEventsNone` 속성 신설 — column
   shadow 스타일에 `:host, * { pointer-events: none }` rule을 삽입해 shadow 내부
   전체를 무전력화. paragraph의 `_updateInteractionLayer`(토글/연결)와 render()
   (렌더 후 재보장 — diff 경로의 기존 컬럼도 커버)에서 설정한다.
2. **`verify-text-click-focus` 입력 수단 갱신** — 합성 dispatchEvent(span 직접
   타깃)는 레이어 계약 밖의 입력이므로 CDP 신뢰 이벤트(page.mouse) 기반으로
   갱신하고, bench의 스케일/다중 페이지 적층 레이아웃에서 엔진 절대 mm → 뷰포트
   환산이 transform과 결합해 이중 보정되는 문제를 회피하기 위해 클릭 지점을
   **문단 rect의 뷰포트 교차 영역 상단 중앙**(히트 사전 검증 포함)으로 산출한다.
   정밀 ±1 mid-point 매핑은 `verify-interaction-parity.mjs`(통제된 단일 문단
   환경, 엔진 getCharRect 좌표)가 담당한다.
3. **`verify-hanging-punctuation-browser` B10 판정 수단 교체** — 걸친 span의
   실제 페인트를 히트 테스트로 확인하던 판정은 레이어 계약 하 무효(span 히트가
   레이어로 수렴). shadow 연결 + rect가 컬럼 밖 돌출 위치 + 컬럼 overflow
   visible의 **페인트 조건 판정**으로 대체.

**레이어 ON 전수 회귀 결과**: caret-parking 28P·text-click-focus 4P(갱신 후)·
ime 25P·multicolumn 15P·canvas-parity 31P·hanging 82P+11P(B10 판정 수단 교체)·
threading 115P·threading-browser 49P·overflow-clamp 24P·dom-diff·word-wrap 32P·
inline-metrics 47P·pending-style 31P·style-revert 42P·image-edit 64P·
engine-node 25P·virtualization 47P·progressive 21P·page-reorder 4P·
remount-canvas 9P·text-decoration 60P·image-displayrect 4P·overlap-none 7P·
right-indent-tab 32P+browser+composition+single-source·line-gap 69P·
chain-split 33P·hangul-glyph 25P·story-refresh 30P·introspect 22P·
overlap-inline-fontsize 18P·print-image-overlap 18P·interaction-parity 18P —
**전부 ALL PASS**. `verify-visual-render` 4 FAIL은 HEAD 동일 기존 상태
(span 전제 판정 × canvas 기본 예제 — stash 검증으로 본 작업과 무관 확정).

### 각 단계 공통 금지

- 좌표 공식 재유도 금지 — §4.3 변환은 mapper 기존 공식 소비 (RULES §10).
- flag OFF 경로 byte-identical 원칙 (기존 검증망은 항상 참조 구현).
- `verify-canvas-parity` FAIL 상태에서 다음 단계 진행 금지 (CANVAS_RENDERING §5 계약 승계).

---

## 7. 행동 계약표 (이벤트 레이어가 보장해야 하는 것 — §4.2 매핑 포함 전체)

| 동작 | 규격 (현행 DOM 구현체) | 검증 |
|---|---|---|
| 단일 클릭(미포커스) | 즉시 포커스 + 클릭 위치 커서(§2.2.1) | 코퍼스 S1 |
| 단일 클릭(포커스) | 커서 이동(±1 mid-point) | S2 |
| 빈공간/행간/하단 | nearest 스냅 (§4.2 표) | S3~S5 |
| Shift+클릭 | 선택 확장 | S6 |
| 더블클릭(미포커스) | 편집 진입 + 워드 선택 | S7 |
| 더블클릭(포커스) | 워드 선택 (`_findWordBoundaries` — 공백 런 선택 포함) | S8 |
| 트리플 클릭 | 문단 전체 선택 | S9 |
| 드래그 | anchor→focus selection, rAF 추적, mouseup에서 selectionEnd + layout click suppress | S10 |
| 문단 rect 밖 | 무시 | S11 |
| IME/키보드 | 무변경 (textarea focus — 레이어 preventDefault가 IME 경로 침범 금지) | 기존 verify-ime |

**주의**: 더블클릭 워드 선택 규격(`_findWordBoundaries`)은 공백 문자를 워드
구분자로만 쓴다(`_isWordBoundary = /\s/`) — 한글·영문 혼합 무차별 선택은 의도된
현행 동작이다. 개선 요구 시 별도 과제.

---

## 8. 검증 계획 — `verify-interaction-parity.mjs` (신규 정식)

**방법론**(조사문서 §3 승계): bench.html + CDP 신뢰 이벤트, 좌표는 엔진
`getCharRect` 기반 산출, **동일 시나리오를 dom/canvas 양 모드에서 실행해
상태(focused/cursor/selection)를 직접 비교**. 함정 승계: 300ms 클릭 카운터
(시나리오 간 400ms 대기), 문단 가장자리 offset 0 시나리오 회피(뷰포트 밖),
±1 허용 판정(장평 시각 rect).

| 시나리오 | 판정 |
|---|---|
| S1 미포커스 클릭 | 양 모드 focused=true + cursor 동일 |
| S2 포커스 글자 클릭 | cursor ±1 |
| S3 파트 우측 빈공간 | nearest = 라인 끝 (양 모드 동일) |
| S4 행간 | nearest 라인 스냅 동일 |
| S5 문단 하단 | 마지막 라인 스냅 동일 |
| S6 Shift+클릭 | selection 동일 |
| S7 미포커스 dblclick | 진입 + 워드 선택 동일 (**결함 D 재현 시나리오**) |
| S8 포커스 dblclick | 워드 선택 동일 (**결함 C 재현**) |
| S9 트리플 | 전체 선택 동일 |
| S10 드래그 | selection 범위 동일 |
| S11 멀티블록 `\n` 뒤 클릭 | plain offset 정합 (**결함 B 재현**) — 양 모드 cursor === plain |
| S12 개행 누적 드래그 | mask가 첫 글자 시작 (**결함 E 재현** — `getSelectionRects` plain→cc 변환 누락, 엔진 수정 2026-09-16) — 양 모드 mask 좌측 === 선택 첫 글자 |

종료 기준: 12 시나리오 전부 양 모드 동일 + 기존 전수 회귀 ALL PASS.

---

## 9. 리스크 레지스터

| 리스크 | 방어 |
|---|---|
| pointer-events 전환이 신뢰 이벤트 히트를 바꿔 기존 검증이 깨짐 | flag OFF byte-identical 원칙 + ON/OFF 양쪽 전수 회귀. image-edit 사고(wheel 가로채기) 전례 — 가이드/오버레이 요소의 pointer-events는 건드리지 않는다 |
| 레이어가 걸침(행두 돌출)·selection 드래그 영역을 가림 | 레이어 z-index는 cursor/selection **아래**, textarea 위-아래는 §3.1 배치. 걸침 돌출부는 문단 rect 밖이라 레이어 미커버 — 걸침 글자 클릭은 §4.2 "rect 밖 무시"와 동일 시맨틱(DOM도 마찬가지) |
| 히트 레이어가 LSC 마키/박스 선택을 가로챔 | 마키는 문단 rect 밖 빈영역에서 시작 — 레이어는 문단 rect 내부만. 박스 선택 클릭은 LSC `_findSelectableBoxFromEvent`가 composedPath에서 box를 찾는데 레이어 이벤트도 호스트 경로에 box 포함 → 무효화 없음. flag ON 코퍼스가 박스 선택 시나리오를 포함해 방어 |
| IME 조합 중 레이어 preventDefault가 조합 방해 | preventDefault는 mousedown에만 — composition 이벤트 무관. verify-ime 전수 회귀로 방어 |
| textarea가 레이어 아래에서 클릭 불가로 focus 안정화 | 레이어 핸들러가 `focus()`를 소유 호출하므로 문제없음 — verify-pending-style(포커스 복원 시나리오)가 방어 |
| 결함 D가 레이어로도 소멸 안 함 | 단계 2가 첫 관문 — FAIL 시 대체 가설 재조사 (조사문서 §4-D 함정 기록 승계) |
| a11y(스크린리더) | 레이어는 `aria-hidden="true"` — 히트 전용. 텍스트 a11y는 기존 경로(span 텍스트/canvas a11y 레이어) 유지 |
| **문단 rect 경계선 클릭의 히트·폴백 누수 (결함 E 방어 계열, 2026-09-16 보강)** | 개행 뒤 0높이 leading-space span의 중심은 문단 rect 경계에 정확히 걸린다 — 이 좌표의 클릭은 (1) Chromium document 히트가 layer를 건너뛸 수 있고 (2) 컨트롤러 폴백 rect 게이트가 floor 스냅 오차(≤1px)로 배제될 수 있다. 방어: 레이어 `inset: -1px` 확장(히트 표면 보장) + 컨트롤러 폴백 rect 게이트 1px 허용(`HALF_PX_CLICK_TOLERANCE`) + 엔진 라인 귀속의 경계 클릭 다음 라인 편입(TEXT_ENGINE.md §26.7 3중 방어 기록 참조). 레이어 밖(문단 rect + 1px 밖) 클릭은 기존 소유 규율(LSC·박스 선택) 유지 |

---

## 10. 이 문서를 소비하는 에이전트 지침

1. 착수 전 필수 로드: 이 문서 → 조사문서(`docs/notes/CANVAS_HYBRID_INTERACTION_INVESTIGATION_2026-09-16.md` §4/§5/§6) → `docs/EDITING_TEXT.md` §2.2/§2.2.1/§5 → `docs/CANVAS_RENDERING.md` §6.
2. **행동 규격은 현행 DOM 구현체** — 문서 서술과 코드가 어긋나면 코드를 따르고 이 문서의 계약표(§4.2/§7)를 갱신한다.
3. 단계 0의 patch 재적용이 첫 커밋이다 (이미 전수 회귀 통과 코드).
4. 단계 2(결함 D 소멸 실측)가 오버레이 채택 판정 관문이다 — FAIL 시 조사문서 §4-D의 함정 기록을 먼저 읽고 재조사한다.
5. 모든 좌표 산출은 엔진 게터(`getCharRect`/`getOffsetFromPoint`) 소비 — 신규 공식 금지.