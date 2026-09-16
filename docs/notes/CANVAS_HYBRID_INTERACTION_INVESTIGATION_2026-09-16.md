# 캔버스 하이브리드 모드 텍스트 인터랙션 패리티 — 조사·수정 이력 (2026-09-16)

> **문서 성격**: 2026-09-16 세션의 조사/실측/수정 이력 인계문서.
> **현재 상태: 본 세션의 코드 수정은 전부 롤백됨** (`git checkout` — patch 백업: `/tmp/opencode/fix-backup.patch`, 366행).
> 이 문서는 사용자 제안(투명 히트 레이어 아키텍처)이 실패했을 때 이어서 작업하기 위한 전체 기록이다.
> 롤백 이유: 결함 D(미포커스 진입 focus 경쟁)의 근본 원인이 **브라우저 네이티브 focus 이동**에 있다는
> 실측에 따라, 낱개 수정(A~C)보다 이벤트 소유권을 단일화하는 아키텍처(§7)로 가기로 함 (사용자 결정).

---

## 1. 발단 — 사용자 보고

> "canvas 하이브리드 모드가 적용되었을때 paragraph에 클릭/더블클릭 등 인터랙션 규칙이 하나도 적용 안 된 것 같다.
> 빈 공간(스페이스, 문단 마지막라인 뒷공간, 행간) 클릭 처리, 글자 클릭 시 커서 위치 조건 등
> DOM에 정의했던 모든 것이 반영되어 있지 않다. 사용자는 dom/canvas 전환을 알아서는 안 되고, UX는 동일해야 한다."

조사 전 제로 가정: CANVAS_RENDERING.md §6은 "비-포커스 canvas 문단 클릭→포커스 전환은
`getNearestOffsetFromPoint`가 이미 엔진 위임하므로 오늘 동작한다"고 주장했다.
**이 주장은 부분적으로만 사실이었다** (아래 결함 A/D 참조).

---

## 2. 이벤트 아키텍처 조사 결과 (현재 코드 기준)

텍스트 클릭 관련 이벤트 소유자는 **3계층**이다:

| # | 소유자 | 등록 위치 | 역할 |
|---|---|---|---|
| 1 | **브라우저 기본 동작** | — | mousedown 시 focusable 요소로 focus 이동 (tabindex 없으면 통상 무해하지만, 편집 세션 진입 경쟁의 씨앗 — §6 결함 D) |
| 2 | `TextEditController` | paragraph **버블** 리스너 (`click`/`mousedown`/`dblclick`, text-edit-controller.ts:149-151) | 커서 배치·드래그 선택·워드/트리플 클릭. span 파싱(`_getSourceOffsetFromEvent`) + mapper 엔진 쿼리 폴백 |
| 3 | `LayoutSelectionController` (LSC) | document **capture** 리스너 (layout-selection-controller.ts:86-89) | 미포커스 문단 단일 클릭 → 즉시 포커스(§2.2.1), 더블클릭 → 텍스트 편집 모드 진입(§2.2), box 선택/마키 |

캔버스 모드에서도 paragraph 호스트는 존재하므로 이벤트 자체는 발생한다(실측: composedPath에
`x-layout-paragraph` 포함 확인). **span이 없을 뿐**이다 — 그래서:

- `_getSourceOffsetFromEvent`는 `composedPath`에서 `span[data-offset]`을 찾으므로 **캔버스 모드에서 항상 null**
- 전 경로가 mapper `getNearestOffsetFromPoint` → `getCharOffsetFromPoint` → **canvas 분기 `_isCanvasMode()` → 엔진 `getOffsetFromPoint`** 로 폴백 (mapper:489-492, 621-624, 635-654)
- 즉 **캔버스 모드의 클릭 UX 품질은 엔진 `getOffsetFromPoint`의 완성도에 전적으로 의존**한다

### 2.1 핵심 파일/라인 (2026-09-16 기준)

| 위치 | 내용 |
|---|---|
| `src/engine/paragraph-engine.ts:3968` | `getOffsetFromPoint(xMm, yMm)` — **strict containment만 존재, nearest 폴백 없음** (결함 A). 컬럼/라인/파트 밴드 밖 → null |
| `src/engine/paragraph-engine.ts:4403` | `_ccShiftFor(plainOffset)` — plain→cc 보정 (getCharRect가 소비, :3830) |
| `src/edit/text-edit-coordinate-mapper.ts:489` | `getCharOffsetFromPoint` — `_isCanvasMode()` 분기 (:621) → `_getOffsetFromPointEngine` (:635) |
| `src/edit/text-edit-coordinate-mapper.ts:693` | `getTextRange` — canvas 분기 → 엔진 `getSelectionRects` |
| `src/edit/text-edit-controller.ts:601` | `_getSourceOffsetFromEvent` — span 파싱 (캔버스에서 항상 null) |
| `src/edit/text-edit-controller.ts:638` | `_onMouseDown` — null이면 paragraph rect 내부 확인 후 `getNearestOffsetFromPoint` 폴백 |
| `src/edit/text-edit-controller.ts:767` | `_onDoubleClick` — 워드 선택 로직 (`_findWordBoundaries` :791) |
| `src/edit/layout-selection-controller.ts:830` | `_onDblClick` — 문서 capture. **포커스 문단이어도 무조건 `stopPropagation()`** (결함 C) |
| `src/edit/layout-selection-controller.ts:722` | `_onClick` — §2.2.1 미포커스 단일 클릭 포커스 이동 |
| `src/components/layout/paragraph.element.ts:485` | `render()` — `effectiveMode = isFocused ? 'dom' : renderMode` 하이브리드 게이트 |
| `src/components/layout/paragraph.element.ts:497` | DOM 모드 렌더 시 `querySelector('x-layout-canvas')?.remove()` |
| `src/edit/text-edit-controller.ts:813` | `_onFocus` — canvas 문단 포커스 진입 시 `markStructureChangedAndRender()` (DOM 복귀 예약 — 경쟁 요소, §6-D) |
| `src/edit/text-edit-controller.ts:834` | `_onBlur` — blur 시 `flushRender()`로 canvas 복귀 |

---

## 3. 실측 방법론

- 하네스: `examples/bench.html` (`window.bench` API) + Playwright CDP 신뢰 이벤트(`page.mouse.*`) — 합성 dispatchEvent는 span 히트를 재현하지 못하므로 CDP 필수
- 문서: `bench-body-para`에 짧은 텍스트(예: '가나다라… 거너더러…', 31자) + `column=1`, `paraBox.height=30` (1~2 라인 — 빈공간 시나리오를 만들기 위해 높이 제한)
- 좌표 산출: **엔진 기반** (`engine.getCharRect(offset)` + `parentAbsRect` + ppm×scale → 뷰포트 px) — DOM span rect는 장평 scale로 시각 rect라 어긋남(§8-belowLast 참조)
- 패리티 판정: 동일 시나리오를 `renderMode='dom'` / `'canvas'` 양쪽에서 실행 → `focused/cursor/selection` 상태 비교
- **주의(재현 시 함정)**: ① 문단이 bench 레이아웃에서 뷰포트 왼쪽 가장자리(x≈-1.1)에 걸쳐 offset 0 글자가 화면 밖 → plain 0 클릭 시나리오는 불가; ② 컨트롤러의 `_onClick` 클릭 카운터(300ms, :528-535)는 시나리오 간 400ms 이상 대기 필요; ③ LSC 스파이는 인스턴스 프로퍼티 교체로는 **리스너에 반영되지 않는다** — `attach()` 시점 클로저로 등록되므로 별도 관찰자 리스너로만 관찰 가능

---

## 4. 확정된 결함 (실측 증거 포함)

### 결함 A — 캔버스 모드 nearest 폴백 부재 (엔진) ⛔ 롤백됨(수정본 백업 완료)

- **증상**: 캔버스 모드에서 마지막 라인 파트 우측 빈공간/문단 하단 클릭 → 엔진이 null 반환 →
  `_onMouseDown` 폴백 `targetOffset = nearest ? nearest.textOffset : 0` (controller:656) → **커서가 0으로 폭주**
- **실측** (DOM vs canvas, 단일블록 31자): `mapper_emptyRight` dom=31 / canvas=31 (우연 히트), `mapper_belowLast` dom=31 / **canvas=null → 클릭 시 cursor=0** (DOM은 31)
- **원인**: DOM 경로는 `getCharOffsetFromPoint`가 "라인 밴드 포함 판정 → 중심 거리 스냅" 폴백을 갖지만, 엔진 `getOffsetFromPoint`는 strict containment만 있다. 캔버스 모드는 엔진이 유일 경로라 폴백 부재가 즉시 UX 결함이 됨

### 결함 B — 히트테스트 반환 오프셋 공간 불일치 (cc↔plain, 엔진) ⛔ 롤백됨(수정본 백업)

- **증상**: 캔버스 모드에서 `\n` 포함 멀티블록 문단의 블록 2 이후 글자 클릭이 **블록 수만큼 +1 어긋남**
- **실측** ('첫째줄입니다 여기는요.\n둘째줄이에요 여기도요.\n셋째줄마지막이죠.'): DOM 모드 plain 13/26 클릭 → cursor 13/26 OK. **canvas 모드 plain 13 클릭 → cursor 12** (26은 우연 일치 — 2블록 뒤는 shift 1로 같은 26이 나오는 지오메트리)
- **원인**: `getOffsetFromPoint`의 반환은 파트 합산 **cc 공간**(`\n` 미소비)인데, 커서 모델·`getCharRect` 입력은 **plain 공간**. `getCharRect`는 `_ccShiftFor`로 입력을 cc로 보정하지만(단계 3 수정, paragraph-engine.ts:3830), 히트테스트 반환에는 역보정이 없었다. mapper 캔버스 분기는 `result.textOffset + this._contentFrom`만 더함(스레드 contentFrom은 있어도 cc→plain 없음)
- **비고**: 스레딩 브라우저 검증 [13]이 걸었던 "엔터 후 커서 +1"과 같은 cc↔plain 라인이지만, 이건 **스레드 contentFrom이 아니라 문단 내부 `\n`**이 만드는 shift다 (비-스레드 문단에서도 발생)

### 결함 C — 더블클릭 워드 선택 전역 사멸 (LSC capture 차단) ⛔ 롤백됨(수정본 백업)

- **증상**: **DOM 모드에서도** 더블클릭이 워드 선택을 하지 않고 커서 이동으로만 동작 (사용자가 캔버스 모드에서 보고했으나 실은 전역 회귀)
- **실측**: 포커스 안정 상태에서 `page.mouse.dblclick('세' 글자)` → `selection=null`, cursor만 이동. 문서 capture(`dbl-doc-cap`) 관찰 후 paragraph 버블 dblclick 미도달 → LSC `_onDblClick`(capture)이 `stopPropagation()`으로 컨트롤러 `_onDoubleClick`(워드 선택, §5.4)을 영구 차단
- **원인**: `_onDblClick`은 "미포커스 문단 진입" 용도로 작성됐으나 포커스 문단을 거르는 가드가 없었다. `verify-text-click-focus.mjs`는 합성 dispatch로 span 히트를 재현하지 않아 이 차단을 잡지 못했다
- **주의**: 이 결함은 **canvas 무관**하다. 커밋 이력 어디서 들어왔는지는 미확인(bisect 후보)

### 결함 D — 미포커스 문단 진입 시 focus 소실 경쟁 ⛔ 미해결 (사용자 제안 아키텍처의 주요 동기)

- **증상**: 미포커스 상태에서 **빠른 더블클릭**(CDP `mouse.dblclick`) 첫 진입 시 최종 `focused=null` → 진입 자체가 실패하거나 워드 선택 소실. 단일 클릭 포커스(§2.2.1)도 동일 경쟁으로 간헐 실패(S1 실측 focused=null 다수)
- **실측 타임라인** (미포커스 dblclick, CDP):
  1. 첫 mousedown — canvas hit (path: `canvas>SR>x-layout-canvas>slot`), 컨트롤러 부재
  2. focus 이벤트 발생 (retarget target=`x-layout-paragraph`) — `focused=null` 아직
  3. LSC `_onClick` → `focusParagraph` → 컨트롤러 생성 + textarea.focus() 성공 → `_onFocus` → canvas 문단이므로 **`markStructureChangedAndRender()` 예약(microtask DOM 복귀 렌더)**
  4. **두 번째 mousedown이 microtask 렌더보다 먼저 도착** — 이때부터 hit이 span으로 바뀜 (DOM 복귀 완료)
  5. dblclick capture 직후 **blur 이벤트** (retarget target=`x-layout-paragraph`, 이후 activeElement=body) → `_releaseFocus` → 최종 focused=null
- **핵심 실측 사실**:
  - `HTMLElement.prototype.blur` 스파이로 **`textarea.blur()` 호출 0회** — blur는 **브라우저 네이티브 focus 이동**의 결과
  - 이진탐색: 수동 md→up→click→md2→up2→dblclick 순서로 **120ms 대기**를 두고 하나씩 넣으면 **전 스텝 focused 유지** — 순수 경쟁(race)
  - 프로그래매틱 `focusParagraph` 단독은 100% 성공/유지 (focused, isFocused, textarea 연결 모두 정상)
- **미해결 근본 원인 가설** (실측으로 좁힌 것): 캔버스↔DOM 스왑 렌더와 두 번째 mousedown의 경쟁 중, **브라우저 기본 focus 동작이 textarea focus를 회수**한다. 정확한 근원은 미포획 — 오버레이 아키텍처(§7)가 이 경쟁 원천을 구조적으로 제거한다(§7-R1)
- **디버깅 함정 기록** (재현 시 시간 낭비 방지):
  - LSC 핸들러 인스턴스 래핑(`LSC._onClick = ...`)은 **무효** — `attach()`에서 클로저로 등록됨
  - `em.focusParagraph = ...` 인스턴스 래핑도 관찰 로그에 안 잡힘 — 호출처가 프로토타입 참조일 가능성 (미확정)
  - 관찰 리스너는 항상 **별도 addEventListener**로 심을 것. t값 로깅만으로는 이벤트 간 순서가 등록 순서로 뒤섞인다 — blur가 dblclick 앞인지 뒤인지는 아직 미확정

### 부차 관찰 (결함 아님, 검증기 작성 시 주의)

- **span 시각 rect vs 엔진 배치 rect**: DOM 모드의 belowLast 클릭 매핑은 span의 `getBoundingClientRect`(장평 0.88 scale 반영) 기준이라 31, 캔버스(엔진 배치 rect) 기준은 라인 끝 30에 클램프될 수 있다 — **±1 오차 허용 판정** 필요
- **문단 rect 밖 클릭**: `_onMouseDown`/`_onClick` 폴백은 paragraph rect 내부만 처리한다 (rect 밖 → 무시, DOM/canvas 동일)
- 오버플로 라인(숨김)은 캔버스 드로잉도 생략하므로 매핑 대상 아님 — nearest 폴백 구현 시 visible 라인으로 클램프해야 DOM `display:none`과 정합

---

## 5. 본 세션에서 구현했다가 롤백한 수정 3건 (patch: `/tmp/opencode/fix-backup.patch`)

### 5-A. 엔진 nearest 폴백 (paragraph-engine.ts, +약 190행)

- `getOffsetFromPoint`를 2단계로: `_getOffsetFromPointStrict`(기존 로직 분리, byte-identical) → miss 시 `_getOffsetFromPointNearest`
- nearest 규칙 (DOM `getCharOffsetFromPoint` 시맨틱 재현): x 컬럼 스냅(걸침 돌출 포함, gap은 오른쪽 우선) → y **visible 라인** 중심 거리 스냅(오버플로 제외 — `effectiveColumnHeight + 1e-6` 산식은 column.element.ts:735-774와 동일) → 라인 내 파트 히트면 글자 중심 매핑(`_offsetInPartFromX` 헬퍼 — strict와 동일 규칙), 밖이면 라인 시작/끝(stripEnd) 클램프, 빈 라인은 라인 시작 offset
- 컨텐츠 없는 문단은 null 유지 (DOM도 span 부재로 null)

### 5-B. cc→plain 반환 정규화 (paragraph-engine.ts, +약 60행)

- `_ccOffsetToPlain(ccOffset)` 신설 — `_ccShiftFor`의 역함수. endOfBlock 라인의 cc 누적 끝과 비교해 지나친 `\n` 수만큼 +1
- `getOffsetFromPoint` 반환을 plain 공간으로 정규화: strict/nearest 양쪽에 적용
- **실측 결과**: canvas 멀티블록 plain 13 클릭 → 13 (이전 12) ✓, 단일블록 회귀 무영향 ✓

### 5-C. LSC `_onDblClick` 포커스 문단 가드 (layout-selection-controller.ts, +7행)

```ts
// 롤백된 가드 — 복원 시 이 위치에 (paragraph 발견 직후, stopPropagation 직전)
if (manager.focusedParagraph === paragraph) return;
```

이미 포커스된 문단은 capture 진입을 skip → 컨트롤러 버블 dblclick(워드 선택)이 소유.
**실측 결과**: 포커스 안정 상태 dblclick → 워드 선택 부활 (DOM+canvas 양 모드)
**한계**: 미포커스 첫 진입은 결함 D의 경쟁이 그대로라, 빠른 dblclick 시 focused가 먼저 죽어 이 가드로도 워드 선택이 실패하는 경로가 남는다

### 5-D. 롤백 전 검증 상태 (전부 ALL PASS — patch는 이 검증을 통과한 상태)

caret-parking 28P / canvas-parity 31P(클릭 J1-J3 포함) / threading 115P / threading-browser 49P / ime 25P / multicolumn 15P / overflow-clamp 24P / word-wrap 32P / dom-diff 16P / visual-render / inline-metrics 47P / pending-style 31P / style-revert 42P / hanging 82P+11P / engine-node 25P / virtualization 47P / text-decoration 60P / progressive 21P / page-reorder / remount-canvas 9P / image-edit 64P / text-click-focus 4P / hangul-glyph 25P / dom-diff 재실행 ALL PASS (1회 4-FAIL은 서버 경합 일시 오류, 재실행으로 소멸 확인)

---

## 6. 사용자 제안 — 투명 히트 레이어 오버레이 아키텍처 (차기 방향)

> "DOM과 CANVAS 모두에게 pointer-events: none을 주고, 아래에 가상의 투명 레이어(div 등)을 깔고
> div에서 이벤트를 처리하게 하여 dom/canvas가 공유하는 방식" — 2026-09-16 사용자 제안

### 6.1 제안 구조 (paragraph shadow DOM 내 z-index 순)

```
1. 렌더 서피스: x-layout-column(span 트리) / x-layout-canvas   — pointer-events: none (표시 전용)
2. 히트 �이어: 투명 div (문단 rect 전체 덮음)                  — pointer-events: auto — 유일 이벤트 소스
3. x-layout-cursor / x-layout-selection / 조합 밑줄             — pointer-events: none (기존 유지)
4. textarea (1px 투명)                                        — 기존 유지
```

### 6.2 평가 (본 세션 브리핑 완료, 사용자 결정: 롤백 후 이 방향으로 재착수)

- **강점**: 결함 D의 경쟁 원천(브라우저 네이티브 focus 이동)을 구조적으로 제거 — 히트 레이어가 mousedown을
  preventDefault + 단일 경로로 소유. 모드 분기(span 파싱 ↔ 엔진 쿼리) 소멸 — **전 클릭이 엔진 매핑 단일 경로**가 됨.
  이미 구현·검증한 5-A/5-B(nearest 폴백 + plain 정규화)가 오버레이의 매핑 엔진이 된다.
  전면 canvas 전환(단계 5)에도 이벤트 아키텍처 불변 — CANVAS_RENDERING §6 방향과 정합.
- **코스트**: 핵심 재배선은 반나절~1일, **검증 재보정이 지배적** (CDP 클릭 스크립트들이 span 히트를 전제한 좌표 산출 → 엔진 좌표 기반으로 이미 재작성된 것들이라 대부분 통과 예상)
- **리스크**: pointer-events 전환은 신뢰 이벤트 히트를 바꾼다 — image-edit 검증 때 가이드 컬럼이 wheel을 가로챈 사고 전례(README). 문단 rect 밖(컬럼 gap·여백)은 의도대로 무시되는지 확인 필요. 결함 D가 확실히 죽는지는 **착수 첫 관문에서 실측 판정** 필요
- **주의**: 이미지/테이블은 문단 rect 밖이므로 무관 — 이미지 z-index가 높으면 이미지가 히트, 이미지 dblclick(LSC `_findImageFromEvent`)은 그대로 동작해야 한다

### 6.3 착수 첫 관문 (판정 게이트)

1. 히트 레이어 프로토타입(문단 1개, feature flag) — 렌더 서피스 pointer-events: none + 히트 div
2. **결함 D 재현 스크립트가 통과하는지** (미포커스 빠른 dblclick → focused 유지 + 워드 선택) — 이것이 오버레이 채택 판정
3. 기존 전수 회귀 실행 — caret-parking/canvas-parity J/threading-browser 등 CDP 클릭 계열 전부

---

## 7. 롤백 조치 상태

- `git checkout -- src/edit/layout-selection-controller.ts src/engine/paragraph-engine.ts` — **완료, 작업공간 클린**
- 수정 3건 전체 diff: `/tmp/opencode/fix-backup.patch` (366행) — `git apply`로 복원 가능
- tsc clean 확인 완료 (롤백 후 재검증)
- 임시 프로브 스크립트(probe-tmp.mjs)는 전부 실행 후 삭제 완료

## 8. 이 문서를 소비하는 에이전트 지침

1. 오버레이 착수 전 이 문서 전체 + `docs/CANVAS_RENDERING.md` §6 + `docs/EDITING_TEXT.md` §2.2/§2.2.1/§5를 읽을 것
2. patch 복원이 필요하면 5-A/5-B는 오버레이의 매핑 엔진으로 **즉시 재사용** 가능 (5-C는 오버레이에서도 여전히 유효한 가드 — LSC와 컨트롤러의 이벤트 소유 규율이 오버레이 아래에서도 필요하다)
3. 결함 D 디버깅 시 §6의 "디버깅 함정 기록"을 먼저 읽을 것 — LSC 핸들러 래핑 무효, 관찰 리스너는 addEventListener로
 4. 검증 시나리오 추가 위치(오버레이/patch 재적용 어느 쪽이든): `verify-canvas-parity.mjs` J계열 확장 또는 신규 스크립트 — §3 실측 방법론과 §4 부차 관찰(±1 오차 허용)을 판정 기준으로 사용

---

## 9. 후속 (2026-09-16 추가)

- 히트 레이어 오버레이의 **설계 확정본**이 신설되었다: `docs/INTERACTION_LAYER.md`
  (구조 §3 / 매핑 단일화 §4 / 조용한 전환 계약 §5 / 단계별 구현 계획 §6 — 단계 0이
  본 문서의 patch 재적용, 단계 2가 결함 D 소멸 판정 관문 / 행동 계약표 §7 /
  검증 시나리오 S1~S11 §8 / 리스크 §9).
- 본 문서는 조사 이력 원본으로 유지되고, 이후 진행은 설계 문서가 소유한다.