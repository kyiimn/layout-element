# 커서/클릭-포커스 패치 누적 감사 및 재발 방지 기록 — AI 처리 인계 문서 (2026-09-16)

> **문서 성격**: 2026-09-16 감사 세션의 완전한 인계 문서. 다른 AI 에이전트가 이 문서만
> 읽고 (1) 무엇이 조사되었는지, (2) 어떤 결론에 도달했는지, (3) 어떤 규칙이 기록되었는지,
> (4) 후속 정리 작업을 안전하게 수행하려면 무엇을 알아야 하는지를 파악할 수 있어야 한다.
>
> **기준 커밋**: `4d8ef45` (2026-09-16 15:36:24 +0900, "test: caret-parking corpus 37 items").
> 본 문서의 모든 라인 번호는 이 커밋 기준이다. 라인 참조는 파일이 수정되면 어긋나므로
> **함수 이름 + 고유한 주석 구문(grep 가능)**을 병기했다 — 라인이 어긋나면 함수명으로 재탐색하라.
>
> **작업 결과 요약**: 이 세션은 분석·브리핑·문서 기록만 수행했다. **소스 코드 수정 없음.**
> 미커밋 변경 2건: `RULES.md`(§2.9, §2.10 신설), `docs/EDITING_TEXT.md`(`_pendingTypingBoundary`
> 계약 추가) — 커밋은 사용자 명시 요청 시에만.
>
> **관련 기존 문서**:
> - `docs/notes/CANVAS_HYBRID_INTERACTION_INVESTIGATION_2026-09-16.md` — 인터랙션 레이어
>   도입 배경(감사 패치 A~D + 롤백 + 아키텍처 전환 결정)의 원본 기록
> - `docs/INTERACTION_LAYER.md` — 인터랙션 레이어 설계·계약·8단계 검증 (현행 코드와 정합 확인됨)
> - `docs/EDITING_TEXT.md` §3.3/§4/§5 — 커서 머신·클릭 규격 원본
> - `RULES.md` §2.4 — bias 소유권 계약 (e13532a cross-state 플래그 머신 삭제)
> - `AGENTS.md` "Cursor biased position" 장 — 라인 경계 소유권 아키텍처 선언

---

## 1. 배경 — 무엇이 문제였는가

사용자 보고(요지): *"최근 paragraph에 대해 커서·포커스 관련 수정이 여러 번 있었는데
덧붙이기 식(패치-온-패치)으로 되어서 소스가 지저분할 것 같다. 확인해서 브리핑하고,
커서와 클릭→포커스 관련해서 동일한 문제가 재발하지 않도록 기록해달라."*

감사 범위: 2026-09-14 ~ 2026-09-16의 커서/클릭-포커스 관련 커밋 17건 전수 + 현재 소스
(`src/edit/text-edit-controller.ts` 3,705줄, `src/edit/text-edit-coordinate-mapper.ts` 988줄,
`src/engine/paragraph-engine.ts` 5,730줄 중 커서/cc 관련 영역, `src/edit/text-navigation.ts` 407줄,
`src/components/layout/paragraph.element.ts` 1,468줄, `src/edit/layout-selection-controller.ts` 962줄).

**감사 결론(요약)**:
1. 패치-온-패치 누적은 **사실** — 특히 2개 영역: `_ccShiftFor` 재발 사슬(4회 수정),
   `_updateCursorPosition` 폴백 계단(6겹).
2. 현재 **동작은 건강** — 감사 시점 전량 검증 통과 (§7).
3. **근본 원인은 코드가 아니라 계약의 부재**: 각 패치가 경계 소유권 규칙을 명시하지 않고
   렌더링 지점에 조건문을 추가했다. 다음 수정자가 계약 없이 게이트를 다시 옮기면서 재발했다.
4. 클릭→포커스 파이프라인은 e7be4b8(인터랙션 레이어) 이후 **구조적으로 정돈**돼 있다 —
   리스크는 구조가 아니라 규율이 주석·커밋 메시지에만 존재했다는 점.

---

## 2. 커밋 타임라인 — 전체 지도 (시간순)

범위 내 커밋 전수. 태그: **[CUR]**=커서 경계/bias/주차, **[FOC]**=클릭→포커스/인터랙션,
**[CC]**=plain↔cc 오프셋 공간, **[DOC]**=문서, **[TEST]**=검증 코퍼스.

| 해시 | 일시 (KST) | 태그 | 요약 | 소스 파일 (lines changed) |
|---|---|---|---|---|
| f2bbe8b | 09-14 18:56 | CUR/FOC/CC | 스레드 편집 2건 — 역방향 편집 롤백 방지 + 엔터 후 클릭 매핑 +1 불일치 | edit-manager.ts, text-edit-coordinate-mapper.ts (+docs/verify) |
| 127700f | 09-14 21:20 | CUR | **커서 정확성 5건** — endOffset 계약·walk 캐시·라인 경계 단일 소스 통합 (감사 4단계). 이 커밋이 현재 아키텍처(엔진 라인 경계 단일 소스 + bias 머신)의 뼈대를 만들었다 | 다수 (감사 4단계) |
| e40f7a9 | 09-15 07:50 | CUR/CC | 스레드 프레임 엔터 후 커서 +1 — 라인 레인지 \n 소비 **절대 인덱싱(contentFrom)** | paragraph-engine.ts, column.element.ts |
| 9fb9753 | 09-15 18:43 | — | canvas 렌더 전환 구현 완료 (단계 0~5, 하이브리드). [FOC]의 전제 배경 | 대량 |
| c8928dc | 09-15 19:08 | CC | **"_ccShiftFor contentFrom offset correction — thread frame cursor misalignment (3rd recurrence)"** — 커밋 제목에 재발 3차 명시. contentFrom 절대 인덱싱 누락 수정 | paragraph-engine.ts (+verify-threading 88줄) |
| 6510297 | 09-15 19:20 | FOC | **feat: single-click focus transition** — 텍스트 편집 모드에서 미포커스 문단 단일 클릭 → 즉시 포커스+커서 (더블클릭 불필요) | layout-selection-controller.ts (+EDITING_TEXT §2.2.1, verify-text-click-focus 신설) |
| 96745b3 | 09-16 01:53 | FOC | feat: blur 즉시 canvas 복귀 + canvas 클릭 커서 배치 계약 | text-edit-controller.ts (+verify-canvas-parity) |
| b238066 | 09-16 06:03 | FOC | fix: canvas 클릭 컬럼 매핑 — **장평(widthRatio) 보정 금지** (배치 좌표는 레이아웃 네이티브) | text-edit-coordinate-mapper.ts (+verify-canvas-parity) |
| e7be4b8 | 09-16 09:57 | FOC | **feat: paragraph interaction layer** — dom/canvas 통일 마우스 이벤트 서피스. 문제의 3계층 소유를 히트 레이어로 단일화 (±2,265줄, paragraph-engine +318) | 18개 파일 (INTERACTION_LAYER.md 신설) |
| ee2881b | 09-16 12:51 | CUR/CC | fix: 선택 mask cc-space 변환 + 스레드 프레임 개행 클릭 매핑 (**"3-layer defense"**) — `_ccNewlinesBefore`(선택용 엄격 게이트) + `_ccOffsetToPlain`(히트테스트 plain 정규화) 추가 | paragraph-engine.ts +102, text-edit-controller.ts, paragraph.element.ts |
| f0b2b6e | 09-16 14:03:02 | CUR | fix: 타이핑 귀속 + part 말미 caret 경계 + ArrowRight 라인 끝 주차 소속 전환 (3결함 동시) | text-edit-controller.ts, text-navigation.ts, paragraph-engine.ts |
| cf7543a | 09-16 14:03:14 | CC | fix: **c8928dc의 게이트를 다시 수정** — `plainOffset > startOffset` → `> endOffset`. 엔터 라인의 라인 내부 전체가 +1 보정되어 getCharRect가 한 글자 뒤 rect 반환(커서 1글자 뒤 그림) | paragraph-engine.ts (5줄) |
| 21e903d | 09-16 14:03:20 | TEST | caret-parking 코퍼스 34항목 (타이핑 귀속/터미널 경계/주차 전환/엔터 라인 rect 패리티) | verify-caret-parking.mjs |
| 17958a5 | 09-16 14:03:27 | DOC | 커서 머신 계약 문서화 — §7.4.3 동일 글자 귀속, part 말미 atEndOfChar = swidth 규칙, `_ccShiftFor` 게이트 계약(엄격히 \n 이후), ArrowRight 소속 전환 | EDITING_TEXT.md, scripts/README.md |
| c6fcc99 | 09-16 15:36:08 | CUR/CC | fix: 엔진 히트테스트 라인 끝 경계 — terminal ink cells + 엔터 라인 주차 매핑. `_lineEndPlainOffset` 신설 | paragraph-engine.ts (+65/−19) |
| 4aabf89 | 09-16 15:36:16 | CUR | fix: 타이핑 경계 bias — 커서가 입력 글자 뒤(같은 라인)에 유지. **`_pendingTypingBoundary` 플래그 + `_typingBoundaryBias()` 신설** | text-edit-controller.ts (+70/−9) |
| 4d8ef45 | 09-16 15:36:24 | TEST | caret-parking 코퍼스 37항목 (엔터 라인 히트테스트 경계 + 타이핑 경계 bias) | verify-caret-parking.mjs |

**패턴 독해**: 09-16 14:03에 f0b2b6e→cf7543a→21e903d→17958a5 4커밋이 **12초~25초 간격**으로
연달아 찍혔다 — f0b2b6e가 게이트를 잘못 잡아 cf7543a가 즉시 수정한 후 테스트·문서를
뒤따라 붙인 흔적. 이는 "코드 먼저, 계약 나중" 작업 순서가 패치 누적의 직접 원인임을 보여주는
증거다.

---

## 3. 핫스팟 상세 — 어디에 패치가 쌓였는가

### 3.1 `_ccShiftFor` 재발 사슬 (paragraph-engine.ts)

**현재 코드** (grep: `private _ccShiftFor`): 라인 경계 walk(`_cursorLineWalk().ranges`)을
순회하며 plain 오프셋이 지나친 endOfBlock 라인의 `\n` 수를 센다. **포함 게이트**:
`if (range.endOfBlock && plainOffset > range.endOffset)` — 대상 오프셋이 이 라인의
`\n`(위치 = `range.endOffset`, 프레임 로컬) **엄격히 이후**일 때만 `shift++`.

**재발 이력** (커밋 순서):

1. **f2bbe8b / e40f7a9 (09-14~15)**: 스레드 프레임에서 `plain[absIdx]` 절대 인덱싱에
   `this._contentFrom`(프레임의 story 시작 오프셋) 누락 → 비-스레드(contentFrom=0)만
   맞고 스레드 프레임에서 어긋남. 수정: `const absIdx = this._contentFrom + range.endOffset`.
2. **c8928dc (09-15, "3rd recurrence")**: 위와 동종의 contentFrom 누락이 `_ccShiftFor` 내부에
   재발 (다른 함수가 같은 실수를 반복한 것 — §3.3의 "같은 판정 2곳 복제" 문제의 직접 결과).
3. **cf7543a (09-16)**: c8928dc가 게이트를 `plainOffset > range.startOffset`(라인 시작
   이후 = 라인 내부 전부)로 잡아, **엔터 라인의 모든 내부 글자가 +1 보정** → `getCharRect`가
   한 글자 뒤 문자의 rect를 반환 → 커서가 실제 위치보다 1글자 앞에 그려짐. 수정: 게이트를
   `> range.endOffset`(엄격히 \n 이후)로. **커밋 메시지가 toggle proof를 남김**:
   `"ABCDEFG\nXYZ"`에서 `getCharRect(1)` = B의 rect, `getCharRect(4)` = E의 rect.
4. **c6fcc99 (09-16)**: 히트테스트 쪽 라인 끝 경계가 다시 어긋남 — **같은 문제의 4번째 접근**.
   `_lineEndPlainOffset(columnIdx, lineIdx)` 헬퍼 신설로 strict/nearest 양쪽 히트테스트에
   라인 끝 주차 매핑을 추가.

**근본 원인 진단**: 매 패치의 결함은 "어느 오프셋이 이 라인의 `\n`을 **지나쳤는가**"라는
같은 질문에 대한 답이 함수마다 달랐다는 것. 게이트 의미(포함/엄격)가 계약으로 기록되지
않아, 다음 수정이 조건식을 반대로 해석할 여지가 항상 남았다.

### 3.2 `_updateCursorPosition` 폴백 계단 (text-edit-controller.ts, ~165 LOC)

grep: `private _updateCursorPosition`. 현재 구조는 6겹의 sequential 폴백이며, **각 겹은
서로 다른 커밋에서 온 결함 설명 주석**을 달고 있다:

| 겹 | 내용 | 주석에 남은 패치 흔적 |
|---|---|---|
| 1 | optimistic span 경로 (2651–2670) | 렌 widthRatio 복원 로직 — optimistic 스팬 시대의 것 |
| 2 | `getCursorPlacement(offset, true)` preferLineEnd 기본 (2673–2675) | phantom end placement 규칙 |
| 3 | **bias 'start' same-line 가드** (2676–2697) | 주석 4단락: "커서가 2 라인 위 끝에 그려진다" + "verify-canvas-parity 발견 — DOM 경로는 _sourceToPlacement 맵이 중간 offset을 그대로 유지했었다" 등 상이한 결함 흔적 3개 혼재. `enterBoundary` 예외(2696: `plainText[offset] === '\n'`면 폴백 금지)는 ee2881b/f0b2b6e 계열에서 가드 위에 얹힌 예외 |
| 4 | default placement 재가드 (2698–2708) | "default placement도 구멍 채우기 패스에서 이전 라인 끝을 참조하는 케이스(leading space 라인 시작)가 있다" |
| 5 | IME 조합 시작 위치 폴백 (2721–2738) | "_isComposing && _compositionStartOffset > 0 분기 — stale mapper 상태" |
| 6 | line rect → textAlign 분기 → first column rect (2740–2775) | RULES §2.3(공백 zero-height), §2.2(빈 공간 클릭) 시절의 규칙들 |

**진단**: 겹 3의 same-line 가드가 계약(bias 소유권)의 **소비자**로서는 정당하지만, 가드 안에
예외(`enterBoundary`)가 다시, 그 폴백 안에 재가드가 다시 얹히는 구조는 §2.9-4가 금지하는
"게이트 옮기기" 패치의 표본. 컨트롤러·엔진이 같은 판정(`getLineInfoBySourceOffset` 호출
13곳)을 반복 조회하는 것도 이 폭포의 한복이다.

### 3.3 cc 변환 함수 4종 중복 (paragraph-engine.ts)

같은 "\n을 지나쳤는가" 판정을 4개 함수가 **서로 다른 게이트**로 구현 (서로 주석 참조로만 연결):

| 함수 | 용도 | 게이트 | 신설 커밋 |
|---|---|---|---|
| `_ccShiftFor` (grep: `private _ccShiftFor`) | 커서 주차용 plain→cc 보정 (getCharRect 내부) | **포함** — `plainOffset > range.endOffset` (자기 라인의 \n 포함 선행 카운트) | 원존 + e40f7a9/c8928dc/cf7543a 3회 수정 |
| `_ccNewlinesBefore` (grep: `private _ccNewlinesBefore`) | 선택 rect 경계 [start,end)의 plain→cc 변환 | **엄격** — `plainOffset > range.endOffset` + `plainOffset <= range.startOffset` 조기 종료. 선택은 경계 미만만 소속이므로 자기 라인 \n 미포함 | ee2881b ("3-layer defense") |
| `_ccOffsetToPlain` (grep: `private _ccOffsetToPlain`) | 히트테스트 반환값(cc) → plain 정규화 (`_ccShiftFor`의 역함수) | 라인별 cc 누적 vs ccEnd 비교 | ee2881b |
| `_endOfBlockNewlinePlainIdx` (grep: `private _endOfBlockNewlinePlainIdx`) | endOfBlock 라인의 \n plain 인덱스 복원 (contentFrom 절대 인덱싱) | `accLine + lineLen + shift` 후 plain 재확인 | ee2881b (c8928dc 3차 재발의 재발 방어) |

`_ccNewlinesBefore`의 JSDoc `@example`(`model._ccNewlinesBefore(3); // 0 (자기 라인의
\n@3은 미포함 — 엄격)`)은 §2.9-2가 요구하는 "게이트 차이가 구조에 남는" 좋은 예다.
문제는 이 표기법이 이 함수에만 국지적으로 적용됐다는 것.

### 3.4 타이핑 경계 bias — 4aabf89 (올바른 방향, 문서화 누락)

**현재 코드** (text-edit-controller.ts):
- 필드 `_pendingTypingBoundary: boolean = false` (grep: `private _pendingTypingBoundary`)
- `_onInput`의 두 커밋 경로: `_pendingTypingBoundary = true; bias = _typingBoundaryBias(newOffset)`
- `_typingBoundaryBias(newOffset)`: `getCursorPlacement(newOffset, true)`의 결과가
  `{sourceOffset: newOffset−1, atEndOfChar: true}`면 `'end'`, 아니면 `'start'` (stale 매핑 기준 **추정치**)
- `postRender()` 머리부: 플래그 소비 → 신선한 매핑으로 재조회 → 주차 조건이면 bias `'end'`로 **확정 승격**

**의미**: 라인 끝 경계에 글자를 입력하면 커서는 입력 글자 **뒤, 같은 라인**에 그려져야
한다. blanket `'start'`로 두면 same-line 가드(§3.2 겹3)가 phantom placement를 폐기 →
글자는 원래 라인, 커서만 다음 라인에 그려지는 **키 입력당 1프레임 플래시**가 발생했다.

**감사 평가**: 이 수정은 §2.9-4가 정례로 든 올바른 방향(소유권 모델로 환원)이다.
`_pendingTypingBoundary`는 bias 머신의 예외가 아니라 **시점 계약** — 타이핑 커밋 시점의
매핑은 stale 레이아웃이라 소유권 판정이 불가능하고, 신선한 레이아웃이 확정되는
postRender에서만 판정할 수 있다. 단, **이 계약이 커밋 당시 문서에 전혀 기록되지 않았다**
(EDITING_TEXT.md 어디에도 없음 — 감사 시점 grep 확인). 본 세션이 §5.2에서 문서화했다.

**주의**: postRender의 소비 블록은 `_scheduleCursorSelectionUpdate`/직접 갱신 분기보다
**먼저** 실행된다 (grep: `if (this._pendingTypingBoundary)`). 순서를 바꾸면 rAF 지연 경로에서
플래그가 소진되기 전에 커서가 그려져 플래시가 재발한다.

### 3.5 문서화 누락 플래그 인벤토리 (감사 시점)

| 플래그 | 소유 | 동작 영향 | 문서화 상태 (감사 시점) |
|---|---|---|---|
| `_pendingTypingBoundary` | TextEditController | 타이핑 경계 bias 확정 시점 | **누락** → 본 세션이 EDITING_TEXT.md §3.3 postRender 항목에 추가 |
| `TextEditCoordinateMapper.useEngineCoordinateQueries` (static, 기본 `true`) | 매퍼 클래스 | `getCursorPlacement`/`getCharRect`만 가드. DOM 레거시 맵(`_sourceToPlacement`, `_lineEndPlacements` — grep: `private _sourceToPlacement`)이 거의 죽은 경로로 잔존 | EDITING_TEXT.md §3.5.1에 언급 존재 (신뢰성 재검증 필요 — 후보 C) |
| `DEFAULT_PARAGRAPH_INTERACTION_LAYER = true` (constants/defaults.ts:148) | 상수 | 히트 레이어 기본 ON | INTERACTION_LAYER.md에 기록됨 (정합 확인) |
| `useEngineCoordinateQueries`의 영향: `_isCanvasMode()` | 매퍼 | `renderMode === 'canvas' || interactionLayer === true` → 히트테스트 엔진 경로 (mapper grep: `private _isCanvasMode`) | INTERACTION_LAYER.md §4와 정합 |

---

## 4. 클릭→포커스 파이프라인 — 현행 소유권 지도

### 4.1 진입 경로 3종 + 소유 규율

```
[브라우저 네이티브 focus 이동] ← 히트 레이어 mousedown preventDefault로 원천 차단
        │
        ▼
paragraph 클릭 (호스트에 합류한 버블)
        │
        ├─ 컨트롤러 부재 문단 ──→ LSC._onClick (document capture, textEditMode)
        │     ├─ _findParagraphFromEvent → isParagraphEditable →
        │     │     ├─ paragraph.editController 존재 → return (컨트롤러 소유권 양보 가드)
        │     │     ├─ stopPropagation() + manager.focusParagraph(paragraph)
        │     │     └─ controller.getOffsetFromPoint(x,y) → setCursor
        │     └─ 편집 불가/paragraph 없음 → 기존 box 선택 경로
        │
        ├─ 컨트롤러 존재 문단 ──→ TextEditController._onMouseDown/_onClick
        │     ├─ _getSourceOffsetFromEvent (엔진 매핑 단일화로 span 경로는 사실상 죽음)
        │     ├─ 글자 클릭 → 커서 배치 (+shift 선택 확장)
        │     └─ null → getNearestOffsetFromPoint(빈 공간) → clamp/line-rect 폴백
        │
        └─ 더블클릭 ──→ LSC._onDblClick (편집 모드 진입) /
                       컨트롤러 존재 문단은 _onDoubleClick(워드 선택)에 위임
```

**구조적 방어 (현행, 정상)**:
1. **히트 레이어** (paragraph.element.ts, grep: `data-interaction-layer`): shadow root 내
   `inset: -1px`(경계 좌표 0.5px 미스 방어 — 실측 주석), `pointer-events: auto`,
   `z-index: Z_INDEX_TEXTAREA`, `aria-hidden`, `cursor: inherit`. mousedown에
   `preventDefault()`만 하고 `stopPropagation()`은 **하지 않는다** — LSC capture·박스
   선택 소유 규율이 흘러야 한다 (조용한 전환 계약, INTERACTION_LAYER.md §5.2-2).
2. **렌더 서피스 무전력화**: `::slotted(x-layout-column) { pointer-events: none; }` +
   canvas `pointerEvents='none'` + column `pointerEventsNone` — span 직접 히트가 구조적으로
   불가능하므로 매핑은 엔진 히트테스트로 수렴한다.
3. **컨트롤러 소유권 양보 가드**: LSC 진입 경로의 `if (paragraph.editController) return;`
   (layout-selection-controller.ts, grep: `미포커스 문단 빠른 dblclick`). 이 가드가 없으면
   컨트롤러 인덱스 불일치 시 destroy/재생성으로 편집 세션 focus가 파괴된다 (실측 사례 보유).
4. **retarget 동기화**: `paragraph.interactionLayer` setter 토글 시 기존 컨트롤러의 리스너
   등록 대상을 새 히트 표면으로 재동기화 (`retargetInteractionLayer`, grep:
   `retargetInteractionLayer`) — 토글 이전 생성 컨트롤러가 구 표면 리스너로 히트를 놓치는 결함 방어.

### 4.2 매핑 단일 경로 (엔진 히트테스트)

- **조회**: `mapper.getCharOffsetFromPoint / getNearestOffsetFromPoint` (동일 로직,
  nearest는 위임) → `_isCanvasMode()` 참 → `_getOffsetFromPointEngine`:
  클라이언트 px → (paraRect 차감 / scale/ppm + parentAbsRect 원점) = 지면 절대 mm →
  `engine.getOffsetFromPoint(xMm, yMm)`.
- **엔진 내부** (paragraph-engine.ts): `getOffsetFromPoint` = `_getOffsetFromPointStrict`
  → `?? _getOffsetFromPointNearest` 폴백, 라인 끝 경계는 `_lineEndPlainOffset`로 주차
  매핑, 반환 직전 `_ccOffsetToPlain`으로 plain 정규화 (엔진 반환은 프레임 로컬 →
  매퍼가 `+ this._contentFrom`으로 story 절대 변환).
- **장평 보정 금지** (b238066 계약, mapper 주석에 실측 보유): paint가
  `translate(charOffset)` 후 `scale(wr×0.88)`로 **폭만** 축소하므로 글자 시작 위치는
  배치 좌표 그대로 — 클릭 x를 배치 좌표로 직접 해석한다. 보정(`x/0.88`)을 적용하면
  클릭 글자보다 최대 4글자 우측 어긋남 (실측 스캔 frac 0.26~0.30, diff −3~−4).
- **DOM 레거시 경로**: `_isCanvasMode()` 거짓일 때만 span 순회 매핑이 살아 있다.
  인터랙션 레이어 기본 ON + canvas 기본 → **사실상 죽은 경로**이나 코드는 잔존 (후보 C).

### 4.3 파이프라인 감사 평가

- 구조는 단일화되어 **건강**하다. `verify-interaction-parity.mjs`(20항목 — README에는
  18항목 기재, 실측 20항목 통과)가 결함 A~D 재현 시나리오를 회귀 방어로 소유한다.
- 리스크: 소유 규율이 **주석·커밋 메시지·notes 문서에 분산**돼 있어, 이를 읽지 않은
  수정자가 가드를 삭제하거나 새 진입 경로를 만들면 경합이 재발한다. → §5.1 RULES
  §2.10으로 규율을 규칙화했다.

---

## 5. 이번 세션에서 기록한 것 (규칙·문서 변경 상세)

### 5.1 `RULES.md` §2.9 — 커서 경계 수정 덮붙이기 패치 방지 (신설, 미커밋)

6개 항목. 원문은 RULES.md를 직접 참조하되, 각 항목의 요지와 **인용한 반례**:

1. **경계 의미를 먼저 계약으로 적는다** — 코드 수정 전에 소유 규칙(bias 계약)을 문서화.
   반례: cf7543a가 c8928dc를 재오픈 (게이트 `>startOffset` → `>endOffset`, 의미가 문서에 없었다).
2. **게이트 조건은 조건식 자체에 의미를 남긴다** — `>`/`>=`의 "엄격히 이후/포함" 차이는
   헬퍼 이름이나 `@example`로 구조에 남긴다. 좋은 예: `_ccNewlinesBefore`의
   `@example` 주석. 같은 파일에 게이트 2종 존재 시 상호 주석 참조 필수.
3. **같은 판정을 2곳에 쓰지 않는다** — 라인 내부/`\n` 경과 판정은 `_cursorLineWalk()` 파생
   단일 소스. 반례: contentFrom 절대 인덱싱 누락이 다른 함수에서 재발 (c8928dc 3차 재발).
4. **수정은 게이트 옮기기가 아니라 소유권으로 환원** — 반례: `_updateCursorPosition` 6겹
   폴백 계단. 정례: 4aabf89의 bias 환원. 단, 시점 계약이 있는 플래그(예: `_pendingTypingBoundary`)는
   계약이 문서화되는 한 예외로 존재 가능.
5. **커서 수정 커밋은 `verify-caret-parking.mjs`를 먼저 돌린다** — 행동 동일성 증명 후
   신규 시나리오를 코퍼스에 추가, 커밋 메시지에 실행 결과(예: "37P ALL PASS")를 남긴다.
   클릭→포커스 파이프라인 수정 시 `verify-text-click-focus.mjs` + `verify-interaction-parity.mjs`도.
6. **동작 플래그를 추가한 커밋은 동시에 문서를 갱신한다** — 반례: `_pendingTypingBoundary`,
   `useEngineCoordinateQueries`가 소스에만 존재.

### 5.2 `RULES.md` §2.10 — 클릭→포커스 진입 경로 단일 소유 규율 (신설, 미커밋)

§4.1의 소유권 표(3경로) + 위반 금지 5항: 진입 경로 `focusParagraph` 재호출 금지 /
새 진입 경로 생성 금지 / 조용한 전환 계약(preventDefault O, stopPropagation X) /
매핑 엔진 단일 경로(레거시 span 직독 부활 금지) / 배치 좌표 레이아웃 네이티브(장평 보정 금지).

### 5.3 `docs/EDITING_TEXT.md` §3.3 `postRender()` — 타이핑 경계 bias 계약 (추가, 미커밋)

`_pendingTypingBoundary`의 시점 계약(stale 지오메트리 → postRender 확정 승격), 플래시
결함의 원인(blanket 'start' → same-line 가드 폐기), postRender 외 경로 소비 금지, 규칙
상호 참조(RULES §2.9-6 적용례)를 postRender 문서 블록 인용노트로 추가.

### 5.4 의도적으로 하지 않은 것

- 소스 코드 리팩터링(§6 후보) — 사용자 승인 전. 브리핑에서 "승인 시 수행" 명시.
- 커밋 — 사용자 명시 요청 없음 (AGENTS.md 제약).
- RULES §2.9-5 위반 시나리오의 코퍼스 추가(타이핑 경계 bias는 4d8ef45에서 이미 37항목에
  포함되어 있어 불필요 — 확인 완료).

---

## 6. 후보 작업 목록 — 정리(리팩터링) 승인 시 실행할 것

> **실행 순서 주의**: 아래는 난이도 오름차순 정렬. 각 작업은 RULES §2.9-5에 따라
> `verify-caret-parking.mjs` **먼저** 실행(37항목 기준선 고정) → 수정 → 재실행(동일성 증명)
> → 필요 시 코퍼스 신규 시나리오 추가 → 문서 갱신, 순서로 진행한다. `npm run build`와
> snapshot-layout byte-identical도 리팩터링 작업의 기본 게이트다.

### 후보 A — `_updateCursorPosition` 배치 리졸버 재구성 (난이도: 높음, 가치: 최대) — **완료 (2026-09-16 후속 세션)**

- **대상**: text-edit-controller.ts `_updateCursorPosition` (§3.2의 6겹 계단).
- **방향**: 겹3~4(same-line 가드 + default 재가드)를 **bias 소유권 판정**으로 환원 —
  입력은 `(offset, bias, placement)`이고 출력은 "소속 라인의 배치"뿐인 순수 리졸버 함수로
  추출 (예: `_resolveBiasedPlacement(offset, bias): placement | null`). 폴백 체인(IME,
  line rect, first column)은 렌더링 정책으로 분리된 별도 함수로.
- **리스크**: 37항목 코퍼스가 모든 겹을 커버하지는 않음 — 특히 IME 폴백과 optimistic
  경로는 코퍼스 밖 시나리오. 리팩터링 전 `verify-ime.mjs`도 기준선에 포함할 것.
- **완료 판정**: 코퍼스 전항목 동일 결과(px 좌표 상등) + tsc 클린 + 기존 주석의 결함
  서술은 계약 서술(RULES §2.9-1)으로 대체.
- **실행 기록 (후속 세션)**: 겹3~4 → `_resolveBiasedPlacement(offset, bias)` 순수
  리졸버 환원 + 겹5~6 → `_applyCursorFallbackPlacement` 렌더링 정책 분리 + 확정 배치
  렌더 → `_renderCursorAtPlacement`. 겹1(optimistic span)은 렌더 정책으로 유지.
  검증: caret-parking **37항목 ALL PASS**(px 상등) + verify-ime ALL PASS + snapshot
  **byte-identical** + `npx tsc --noEmit` 클린. EDITING_TEXT.md §4(커서 렌더 항목)가
  리졸버 계약으로 갱신됨.

### 후보 B — cc 변환 4함수 통합 (난이도: 중간) — **완료 (2026-09-16 후속 세션)**

- **대상**: `_ccShiftFor` / `_ccNewlinesBefore` / `_ccOffsetToPlain` /
  `_endOfBlockNewlinePlainIdx` (§3.3).
- **방향**: "\n 경과 판정" 코어(엄격/포함 게이트를 명시적 파라미터로)를 단일 순수 함수로
  추출, 4함수는 그 소비자로 재작성. `@example` toggle proof는 코어로 이동.
- **리스크**: 게이트 방향 혼동이 재발의 역사적 원인 — 통합 시 파라미터 이름
  (`gate: 'strict' | 'inclusive'`)이 계약을 대신 서술해야 한다 (RULES §2.9-2).
- **완료 판정**: verify-caret-parking + verify-threading(115항목 — `_ccShiftFor` 계약
  시나리오 다수 포함) 동일 통과 + snapshot byte-identical.
- **실행 기록 (후속 세션)**: `\n` 경과 판정 코어 `_ccNewlinesPassedBefore(plainOffset,
  gate: 'inclusive' | 'strict')` 신설 — 조기 종료 게이트만 파라미터로 분기, `\n` 경과
  판정(`endOfBlock && offset > endOffset` + `plain[contentFrom+endOffset] === '\n'`)
  은 단일 소스. `_ccShiftFor` = inclusive, `_ccNewlinesBefore` = strict 소비자로
  재작성 (toggle proof `@example`은 코어로 이동, 2함수 JSDoc은 게이트 계약 포인터
  유지). `_ccOffsetToPlain`/`_endOfBlockNewlinePlainIdx`는 cc 누적/역방향 복원으로
  walk 순회 구조가 달라 **통합 배제** — 대신 JSDoc에 코어 상호 참조 + 게이트 방향
  계약 명시. 검증: caret-parking 37 + threading 115 + snapshot byte-identical + tsc
  클린.

### 후보 C — 매퍼 죽은 경로 실헄재거 (난이도: 낮음, 판단 필요) — **완료 (2026-09-16 후속 세션)**

- **대상**: `useEngineCoordinateQueries`(기본 true)에 의해 죽은 DOM 레거시:
  `_sourceToPlacement`/`_lineEndPlacements` 맵 + `_rebuildMappings`의 맵 구축 비용 +
  `getCharOffsetFromPoint`의 DOM span 순회 경로(`_isCanvasMode()` 거짓 분기).
- **판단 필요**: 플래그를 완전 제거(엔진 경로만 남김)할지, 레거시 경로를 디버그 폴백으로
  유지할지. 제거 시 EDITING_TEXT.md §3.5.1 문서도 함께 정리. **호스트가 플래그를
  runtime 토글하는 사용례가 있는지 먼저 전수 확인** (grep: `useEngineCoordinateQueries` —
  감사 시점 src 내 매핑 파일 자신 외 사용처 없음, verify 스크립트 코멘트 1건).
- **완료 판정**: 전체 verify 스크립트 전량 통과 + 번들 크기 감소 확인.
- **실행 기록 (후속 세션)**: 런타임 토글 사용례 전수 확인 — src/examples/scripts에서
  **0건** (정의+가드+문서만 존재) → **플래그 완전 제거** 판정. 제거 대상:
  `useEngineCoordinateQueries` 플래그 + `_sourceToPlacement`/`_lineEndPlacements`
  배치 맵 + `_rebuildMappings`의 placement walk(구멍 채우기 패스 포함) +
  `sourceOffsetFallback`/`_stripSpaces` 헬퍼. 유지 판단: `_lineRanges`/`_contentFrom`
  (엔진 경로 소비), DOM span 순회 경로(`getCharOffsetFromPoint`/`getTextRange`의
  `_isCanvasMode()` 거짓 분기 — `interactionLayer = false` 공개 API 계약("기존 동작
  복원")의 서비스 대상으로 구조적으로 죽지 않음). `_rebuildMappings`는 라인 경계
  캐시(+contentFrom 변환)만 소유로 축소. 검증: caret-parking 37 + threading 115 +
  interaction-parity 20 + ime + click-focus + overflow-clamp 24 + pending-style 31 +
  canvas-parity 31 + dom-diff + multicolumn + threading-browser + virtualization +
  progressive + remount-canvas + page-reorder-parked + style-revert + engine-node 25
  + snapshot byte-identical + tsc 클린 + obfuscated 통과. 번들: IIFE 770,232→768,149
  (−2,083B), React 661,498→658,700 (−2,798B). 문서: EDITING_TEXT §3.5.1 전환
  (플래그 문서 → 소거 기록), §3.3 단계 5 계약 갱신, API.md 엔진 쿼리 API 단일 경로
  명시, PERFORMANCE.md §9 표 갱신.

### 후보 D — 문서 갱신 자동화는 하지 않는다

플래그·계약 추가 시 문서 갱신은 RULES §2.9-6 규율(같은 커밋 또는 즉시 후속)로 충분하다.
lint/CI 강제는 이 저장소의 검증 방식(수동 verify 스크립트)과 어긋나므로 의도적으로 배제.

---

## 7. 감사 시점 검증 결과 (2026-09-16, HEAD = 4d8ef45)

| 검증 | 결과 |
|---|---|
| `npx tsc --noEmit` | 클린 (rc=0) |
| `verify-caret-parking.mjs` | **ALL PASS (37 checks)** — End/Home/Arrow 이동×px 좌표+bias, 타이핑 귀속 [17/17b], End 주차 swidth [18], ArrowRight 소속 전환 [19/19b], 엔터 라인 getCharRect [20], 빈공간 클릭 주차 매핑 [21/21b], 말미 연속 타이핑 라인 이탈 금지 [22], scale 0.5/1.5 무관 [16] |
| `verify-interaction-parity.mjs` | **ALL PASS (20 passed, 0 failed)** — README 기재 18항목은 후속 세션에서 갱신 완료 |
| `verify-text-click-focus.mjs` | ALL PASS (단일 문단 환경 — 2문단 시나리오 SKIP) |
| `verify-overflow-cursor-clamp.mjs` | ALL PASS (24 checks) |
| `verify-threading.mjs` | ALL PASS (115 passed) |

**주의(해소됨)**: scripts/README.md의 caret-parking 행(34→37항목)과
interaction-parity 행(18→20항목, S11/S12 서술 추가)은 2026-09-16 후속 세션에서
실측 재확인(양 스크립트 ALL PASS) 후 갱신 완료.

---

## 8. 이 문서를 읽는 다음 에이전트를 위한 실행 지침

1. **먼저 읽을 것**: `AGENTS.md`의 "Cursor biased position" 장 + `RULES.md` §2.4, §2.9,
   §2.10 + `docs/INTERACTION_LAYER.md` 전문. 이 순서가 소유권 모델(bias) → 금지 규칙
   (패치 방지) → 파이프라인 계약 순이다.
2. **작업 착수 전 의무**: RULES §2.9-5 — 커서/내비게이션/배치 코드를 만지기 **전에**
   `verify-caret-parking.mjs`를 돌려 37항목 기준선을 확보한다. 클릭→포커스를 만지면
   `verify-text-click-focus.mjs` + `verify-interaction-parity.mjs`도 기준선에 추가.
3. **커서 어긋남 결함을 만나면**: 증상(1글자/1라인/1프레임 어긋남)을 이 문서 §3.1의
   재발 사슬에 대조하라 — 대부분 "게이트 방향" 또는 "소유권(bias) 누락" 문제로 환원된다.
   렌더링 지점에 조건문을 추가하기 전에 RULES §2.9-4(소유권 환원)를 먼저 시도한다.
4. **절대 금지**: bias를 머신 밖으로 노출(textarea setSelectionRange/공개 API는 plain
   offset — AGENTS.md 계약), 히트 레이어 mousedown의 stopPropagation 추가, LSC 진입
   경로의 `editController` 존재 가드 제거, 배치 좌표에 장평 보정 적용, 경계 판정의
   2곳 복제.
5. **문서 갱신 의무**: 동작을 결정하는 플래그·게이트·계약을 추가/변경하는 커밋은 같은
   커밋에서 AGENTS.md 문서 표의 해당 섹션을 갱신한다 (§2.9-6).
6. **미커밋 상태**: RULES.md와 docs/EDITING_TEXT.md의 변경(§5)이 커밋되지 않은 채
   남아 있다 — 인계받는 에이전트는 `git status`로 확인하고, 사용자가 커밋을 요청하면
   이 두 파일만 스테이징한다 (repo 스타일: `docs: ...`).