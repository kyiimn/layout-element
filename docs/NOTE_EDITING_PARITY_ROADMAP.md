# NOTE_EDITING_PARITY_ROADMAP — 각주 편집 표면 남은 계약 차이 구현 설계

> **구현 현행(2026-12-12 이후):** 아래 원문은 설계 이력이다. 실제 구현은 `NoteTextController`를
> `src/edit/note/note-text-surface.ts`(표면 조회)·`note-navigation.ts`·`note-pointer.ts`·
> `note-composition.ts`·`note-pending-style.ts` 위의 얇은 이벤트/세션 어댑터로 재구성했고,
> `resolveNoteLineBoundaryBias`는 엔진 `resolveFootnoteTypingBias`로 대체·삭제했다.
> 코어 단일 소비자 모듈도 표면별 `src/edit/note/`·`commit-scheduler.ts`로 재배치했다.

> **대상**: 그린필드 에이전트 (즉시 착수 가능하도록 구체적 구현 지시 포함)
> **범위**: 배치 1~3(14건 결함 + 인접 갭 9건)에서 해소되지 않은 남은 계약 차이 + 잔여 증상
> **참조**: `EDITING_TEXT.md § 18` 공유 편집 코어·표면 어댑터, `RULES.md § 2.13` S-MECH

---

## 1. 전략 방향 — 기존 코드 폐기 권장, 본문 편집 루틴 재사용

> **추천(사용자 명시)**: "왠만하면 기존 코드는 폐기하고 텍스트프레임의 편집 루틴을
> 가져다 쓰는것을 추천합니다."

### 1.1 배경 — 기존 아키텍처의 근본 결함

`NoteTextController`는 `TextEditController`와 **독립 병렬로 작성**된 편집 컨트롤러다.
`EditableTextSurface` 인터페이스와 공유 코어(`core/`)를 통해 "공유 메커니즘"이
되지만, 실제로는 **본문과 중복 구현**이 난무한다. 이 병렬 구현이 근본 원인이다:

| 원인 | 본문 (정답) | 각주 (버그투성이 병렬 구현) |
|---|---|---|
| 캐럿 bias | `cursorModel.bias` 단일 소유, `getCursorPlacement`가 공유 | 별도 `resolveNoteLineBoundaryBias`가 `getCursorRect(end/start)`를 이중 호출 — bias가 소실·오작동하는 다중 지점 |
| 입력 경로 | `_onInput`+`_commitPendingInput`+`_debouncedRender`+`_typingBoundaryBias` 체계 완결 | `_handleInput`이 독립 구현 — bias resolver 오적용, Enter/canellation 이벤트 0회 |
| 클립보드 | `_handleClipboardKeys` + `copyPlainText(onFail=execCommand)` | `_handleClipboardKey` — onFail 없었음(배치 3에서 추가), X selection guard 없었음 |
| Backspace/Delete | `_onKeydown`에서 preventDefault + 목록·원자 토큰·bias 체계 | 네이티브 delegate → bias resolver 오적용 |
| 조합 | compositionstart/update/end/cancel + `_commitScheduler` + `_taSetValue` 체계 | 독립 구현 — end는 diff null 시 0회, cancel는 caret 미복원, Esc는 blur |

왜냐하면 본문의 `TextEditController`는 문서 전체 배치에서 수많은 결함이
수정되어 온 "검증 완료 프로필"이고, 각주는 본문 코드를 참조하지 않고
**동일한 로직을 독립적으로 다시 작성**했기 때문이다. 공유 코어(`core/`)에
정의된 인터페이스를 구현하면서도 **각 메서드의 본문 구현을 복제하지 않고
간단히 위임하는 방식**이 누락되었다.

### 1.2 전략 방향 — NoteTextController를 TextEditController 루틴 위의 얇은 어댑터로 재구성

**재구성 원칙**: `NoteTextController`의 `src/edit/core/` 공유 코어 소비는 유지.
각주 고유 기하·데이터 접근을 **EditableTextSurface 어댑터 메서드**로 담당하되,
**편집 이벤트 처리(keydown·clipboard·composition·navigation)를 본문의
검증된 모듈 함수(`text-navigation`, `core/clipboard`, `core/ime-composition`,
`core/pending-style`, `core/text-input` 등)를 재사용하도록 교체**한다.

**구현 방식**:

`NoteTextController`가 `TextEditController`의 NavContext/코어 이벤트 핸들러를
**직접 재사용**하는 방식에서 각주 고유 로직은 오직 어댑터 메서드에만 있다.
본문 컨트롤러의 내부 상태/동작을 재사용하는 방식을 구체적으로 정의:

1. **NavContext 재사용** — `_navigate`의 NavContext에서 각주의 hook이 본문의
   동일 로직(`navigateArrowLeft/Right/Vertical/Home/End`)을 소비하되,
   bias resolver(`resolveNoteLineBoundaryBias`)를 제거하고 본문의
   `getCursorPlacement(offset, preferLineEnd=true)` 기반 bias 방식으로 교체.
2. **Enter/Backspace/Delete handler** — 본문의 `_onKeydown` case에서
   Enter/Backspace/Delete 경로를 참조하는 구조로 재구성: 본문에서
   개행·목록·nextStyle·토큰 확장을 처리하는 로직을 표면 어댑터가 소비.
3. **IME lifecycle** — 본문의 `_onCompositionStart/Update/End/Cancel`을
   표면 어댑터가 소비(각주는 `core/ime-composition.ts`와 `core/text-input.ts`를 공유).
4. **Clipboard** — 본문의 `copyPlainText(onFail)/pastePlainText`를 표면 어댑터가
   소비(이미 배치 3에서 적용됨).
5. **Commit Scheduler** — 본문의 `createCommitScheduler`를 각주에도 도입해
   동기 커밋을 rAF 병합으로 교체(키 입력당 1 dispatch).
6. **Overlay Painter** — `core/overlay-painter.ts`의 `paintCursor`를 재사용.
   본문의 `_applyCompositionUnderline`/`_clearCompositionUnderline`은 DOM span 기반이지만,
   각주 밴드는 glyph 기반이므로 `paintCursor` 유형의 밑줄 rect를 산출하는
   새 헬퍼를 추가하거나 각주용 경로를 구현.

### 1.3 구현 전략 — 본문 루틴 재사용이 왜 낫은가

| 측면 | 기존(각주 독립 구현) | 신재구성(본문 루틴 위 어댑터) |
|---|---|---|
| 코드량 | ~1,250줄 (note-text-controller) | ~600줄 예상 (어댑터만 — 편집 로직은 공유 코어) |
| 결함 병렬 재발 | 각주에서 본문에 없는 새 결함이 계속 발생 | 본문 코드에서 해소된 결함이 자동 이관(S-MECH 양방향) |
| Enter/cursor | 본문 계약과 무관한 새 resolver가 반복 결함 발생 | 본문의 검증된 bias 머신 사용 |
| IME | 본문의 composition lifecycle과 차이 — 이탈 발생 | 본문과 동일 lifecycle — 본문 회귀 테스트에 자동 포함 |
| 검중 복잡도 | 각주 전용 검증 코퍼스 별도 유지 | 본문 검증 코퍼스가 각주도 커버 |
| 진행 리스크 | 각 주의 결함을 개별 조기 발견·수정 — 계속 불안정 | 각주 고유 계약만 검증 — 나머지는 본문이 검증 |

### 1.4 마이그레이션 전략

**단계 1 — 어댑터 메서드 정리**: 현재 `NoteTextController`를 검토해
각주 고유 로직(아래 "각주 고유")과 본문과 겹치는 로직("공유")을 분류.

**각주 고유(어댑터 메서드로 유지)**:
- `EditableTextSurface` 전부 (length·getPlainText·replaceRange·getCursorRect·
  hitTest·getLineAt·getSelectionRects·wordRangeAt·paragraphRangeAt 등)
- `_mountInOwnedFrame`/`mountIn`/`resync`/`destroy` (커버리지 세션 수명)
- `_paintCaret`/`_paintSelection`/`_paintCompositionOverlay` (기하 오버레이)
- `getNoteBlockCoverages` 소비 (커버리지·이월)

**공유(본문 루틴으로 교체)**:
- `_handleInput` → 본문 `_onInput` 패턴으로 (diff → engine → runMap → cursor bias)
- `_handleKeydown`의 clipboard/IME/Backspace/Delete/Enter → 본문 `_onKeydown` case 구조
- `_handleCompositionStart/Update/End/Cancel` → 본문 패턴으로 (core/ime-composition + commit scheduler)
- `_navigate` → NavContext 수정 — resolver 제거, body bias 머신 이식
- `_resolveNoteLineBoundaryBias` → **삭제** (본문 `getCursorPlacement`+`_typingBoundaryBias` 기반으로 교체)
- `_commit` → 본문 `_commitPendingInput` 패턴 (schedule → flush)

**단계 2 — 위임 계약**: `EditableTextSurface` 인터페이스가 이미 본문과 각주가
동일하게 구현하기로 약속한 면을 검토 — 각각의 구현이 어떤 면에서 본문의
동치 구현인지 명시. 누락분이 있으면 추가.

**단계 3 — 재호스팅**: 기존 `note-text-controller.ts`를 삭제하고, 신규
`note-text-adapter.ts`를 작성해 `EditableTextSurface` 어댑터 계약을 유지하되
본문의 이벤트 핸들러를 재사용하도록 구축.

**검증 전략**: 마이그레이션 전에 `verify-note-edit.mjs`(21항목) +
`verify-note-caret-boundary-browser.mjs`(10항목)를 기준선으로 수집.
마이그레이션 후 모두 PASS해야 한다.

---

## 2. 작업 단위(WU) 분해

| WU | 이름 | 우선순위 | 본문 계약 위치 |
|---|---|---|---|
| WU-1 | 조합 밑줄 오버레이 정식 구현 | P1 | `text-edit-controller.ts:2586-2768` |
| WU-2 | Enter nextStyle/목록 탈출 | P1 | `text-edit-controller.ts:1273-1317` |
| WU-3 | textChange payload controller 필드 | P2 | `edit-manager.ts:1163-1173` |
| WU-4 | cursorMove 이벤트 발행 | P2 | `edit-manager.ts:1260-1267` |

의존 관계: WU-1과 WU-2는 독립적이며 즉시 구현 가능. WU-3와 WU-4는
EditManager 이벤트 페이로드 타입 변경이 수반되어 페이로드 계약 정의부터
수정해야 한다.

---

## 3. WU-1 — 조합 밑줄 오버레이 정식 구현

### 3.1 본문 계약

본문은 조합 중 시각 피드백을 **DOM 경로**와 **canvas 경로**로 이중 구현한다.

**DOM 경로** — `text-edit-controller.ts:2586-2626` `_applyCompositionUnderline`:
- 조합 범위 `[start, start+len)`의 엔진 렌더링 span에 밑줄 스타일을 적용.
- `span[data-source-offset]` 요소를 순회해 `sourceOffset`가 조합 범위 내에 있으면
  `_applyOptimisticDecorations(span, lineMaxFs, style, forceUnderline=true)`을 호출.
- `forceUnderline=true`는 런 underline이 OFF여도 반드시 밑줄을 그린다(IME 피드백 마커 계약).
- 밑줄은 런 장식(`.underline`)으로 그려진다: `span` 내부에 `<div data-deco-key="opt-underline-...">` 자식 요소가 생성된다.

**canvas 경로** — `text-edit-controller.ts:2658-2728` `_renderCompositionOverlay`:
- canvas 편집 모드에서 `<x-layout-selection>`과 동일한 shadow 절대 배치 패턴으로
  조합 밑줄 overlay를 shadow root에 생성.
- 엔진 rect(`mapper.getCharRect` — mm→px 변환 완료)를 읽기 전용으로 소비.
- `getCompositionMarkerRects`가 조합 범위 내 rect를 산출한다.

해제: `text-edit-controller.ts:2639-2656` `_clearCompositionUnderline` — DOM span 밑줄 제거 + canvas overlay 제거. `:2640`에서 `!this._domEditing`이면 canvas overlay만 제거(간단 반환).

**호출 지점**: `:580` `_applyCompositionUnderline()`(update), `:585` `_renderCompositionOverlay()`(canvas), `:588` `_clearCompositionUnderline()`, `:2558`(compositionend), `compositioncancel`, `destroy`, `postRender`.

### 3.2 각주 현재 상태

`note-text-controller.ts` — 간이 오버레이로 임시 대체(WU-1 사전 구현):
- `_paintCompositionOverlay()` — 조합 범위에 반투명(`opacity: 0.35`) `x-layout-selection` 밴드를 그린다.
- 생명주기 훅: compositionupdate→paint, end/cancel→clear, teardown→clear. 이미 구현됨.
- **차이**: 본문과 같은 밑줄스타일(text-decoration)이 아니라 *선택 영역과 유사한* 반투명 밴드. 사용자 입장에서 "선택"과 "조합"이 동일한 시각이라 착각 가능.

### 3.3 구현 설계

간이 밴드(`<x-layout-selection>` + opacity)를 밑줄 전용 오버레이로 교체한다.
각주 밴드의 glyph 기하(`enumerateFootnoteGlyphs`)를 소비해 조합 범위 내 각 라인의
하단에 얇은 밑줄 rect를 그리는 전용 요소를 만든다.

**설계 — `_paintCompositionOverlay` 교체(재구현)**

```ts
/** 조합 중 밑줄 오버레이 — glyph 기하에서 밑줄 rect를 산출한다. */
private _paintCompositionUnderline(): void {
  for (const el of this._compositionEls) el.remove();
  this._compositionEls = [];
  if (this._hostFrame === null || !this._composition.composing) return;
  if (this._composition.data.length === 0) return;
  const focused = this._manager.focusedNote;
  if (focused === null || focused.footnoteId !== this._footnoteId) return;
  const start = this._composition.startOffset;
  const end = start + this._composition.data.length;
  const ppm = resolveTextFramePpm(this._hostFrame);

  // glyph 기하에서 조합 범위에 속하는 라인별 밑줄 rect를 산출한다.
  // 각 라인의 glyph 목록에서 x 범위(xMin, xMax)를 수집하고
  // baseline bottom(행의 하단)에 1px 높이 밑줄을 그린다.
  const coverages = this._manager.getNoteBlockCoverages(this._footnoteId);
  if (coverages.length === 0) return;
  const prefix = coverages[0]?.prefix;
  if (prefix === undefined) return;
  const prefixLen = footnotePrefixLength(prefix.noteNumberText, prefix.separator);

  for (const coverage of coverages) {
    const glyphs = coverage.channel === "stream"
      ? (coverage.tableEngine === undefined ? [] : enumerateTableFootnoteGlyphs(coverage.tableEngine, this._footnoteId))
      : (coverage.textEngine === undefined ? [] : enumerateFootnoteGlyphs(coverage.textEngine, this._footnoteId));
    // 조합 범위 내 glyph 필터 — display offset 공간
    const startDisplay = start + prefixLen - coverage.chainBase;
    const endDisplay = end + prefixLen - coverage.chainBase;
    const inRange = glyphs.filter(
      (g) => g.sourceOffset >= startDisplay && g.sourceOffset < endDisplay,
    );
    if (inRange.length === 0) continue;

    // baseline 키로 그룹핑해 라인별 하단 밑줄 rect를 산출
    const lineGroups = new Map<string, { yBottom: number; xMin: number; xMax: number; maxFs: number }>();
    for (const g of inRange) {
      const key = (g.yMm + g.fontSizeMm + (g.baselineShiftMm ?? 0)).toFixed(4);
      const prev = lineGroups.get(key);
      if (prev) {
        prev.xMin = Math.min(prev.xMin, g.xMm);
        prev.xMax = Math.max(prev.xMax, g.xMm + g.widthMm);
        prev.yBottom = Math.max(prev.yBottom, g.yMm + g.fontSizeMm);
      } else {
        lineGroups.set(key, {
          yBottom: g.yMm + g.fontSizeMm,
          xMin: g.xMm, xMax: g.xMm + g.widthMm, maxFs: g.lineMaxFontSizeMm,
        });
      }
    }

    // 라인별 밑줄 rect → DOM 오버레이
    for (const [, line] of lineGroups) {
      const el = document.createElement("div");
      el.style.position = "absolute";
      el.style.zIndex = String(Z_INDEX_NOTE_UNDERLINE);
      el.dataset.footnoteComposition = this._footnoteId;
      el.style.left = `${line.xMin * ppm}px`;
      el.style.top = `${(line.yBottom + 0.15) * ppm}px`; // baseline 아래 0.15mm 간격
      el.style.width = `${(line.xMax - line.xMin) * ppm}px`;
      el.style.height = "1px";
      el.style.borderBottom = "1px solid currentColor";
      el.style.opacity = "0.7";
      this._hostFrame.shadowRoot?.appendChild(el);
      this._compositionEls.push(el as unknown as LayoutSelectionElement);
    }
  }
}
```

**새 상수** — `src/constants/defaults.ts`에 추가:
```ts
export const Z_INDEX_NOTE_UNDERLINE = 9995; // Z_INDEX_NOTE_CURSOR(9996) 아래, selection 아래
```

**호출부 교체** — `_handleCompositionUpdate`에서 `_paintCompositionOverlay()` → `_paintCompositionUnderline()` 교체.
`_handleCompositionEnd`/`_handleCompositionCancel`에서 `_clearCompositionOverlay()`를
`_clearCompositionUnderline()`으로 교체(메서드명만 달라져도 동작 동일 — 배열 클리어).
`_teardownDom`의 `_clearCompositionOverlay()`도 교체.

**기존 간이 밴드 삭제**: `_paintCompositionOverlay`, `_clearCompositionOverlay` 메서드 및
`_compositionEls`의 타입을 `HTMLElement[]`로 변경(밑줄은 `<div>` — `x-layout-selection`이 아님).

### 3.4 수용 조건

1. **시각**: 조합 중 해당 텍스트 하단에 1px 얇은 밑줄이 그려진다(선택 밴드가 아님).
2. **멀티라인 조합**: 조합이 두 라인에 걸치면 각 라인에 밑줄이 그려진다.
3. **해제**: compositionend·cancel·destroy 후 밑줄이 남지 않는다.
4. **인쇄 무영향**: 밑줄은 DOM 오버레이 전용이라 print(`printPostData`)에 영향 없다.
5. **테스트**: `note-text-controller.test.ts`에 "밑줄 오버레이가 조합 범위의 라인별로 그려진다" 추가.

---

## 4. WU-2 — Enter nextStyle/목록 탈출

### 4.1 본문 계약

본문은 `text-edit-controller.ts:1273-1317`에서 Enter keydown을 **인셉션**한다
(native insert를 preventDefault로 차단하고 본문이 직접 개행+문단 속성을 처리한다):

1. **빈 블록 목록 탈출** (`:1282-1287`): 커서가 **빈 블록**(blockRange.start === end) 위에
   있고 그 블록에 list style이 있으면 → `_clearBlockListStyle(curBlockIdx)`를 호출해
   목록 스타일을 해제한다(목록 탈출). 개행 삽입 없이 블록의 목록을 해제하고 종료.
2. **nextStyle 해석** (`:1294`): `_resolveNextStyleForEnter(model, plainBefore, replaceStart, replaceEnd)`
   — 문단 스타일 체인의 현재 블록이 `styleName`을 가지면서 해당 스타일에 `nextStyleName`
   참조가 있고 replaceEnd === 블록 끝이면 → 다음 블록의 스타일 이름을 반환한다.
3. **개행 삽입 + 문단 속성 전달** (`:1295-1307`): `insertTextIntoInline`으로 `\n`을 삽입.
   `_syncParagraphsOnSplice`에 `nextStyleName`을 전달해 새 블록의 `styleName`을 체인의
   다음 스타일로 설정한다.
4. **캐럿** (`:1309`): `replaceStart + 1` (개행 뒤).
5. **styleChange** (`:1312-1314`): nextStyle가 있으면 발행.

**`spliceParagraphBlocks`의 nextStyle 지원** (`run-map.ts:1138-1195`):
- `options?.nextStyleName`을 받는다(`:1144`).
- 개행 삽입(개행 수 증가) 시 새 블록 인덱스(k === 0 삽입 위치의 첫 새 블록)에
  `clones.push({ styleName: nextStyleName })`로 설정하고(`:1177-1178`),
  나머지 새 블록은 복제(앞 블록 스타일 이어받기).

**`_resolveNextStyleForEnter`** (`:3963-3978`):
- `_manager._resolveDocumentStyles(model)`에서 문서의 스타일 목록을 얻는다.
- `resolveNextParagraphStyleName(styles, currentStyleName)`(`:3977`)이 체인 해석을 담당.
- 조건: replaceEnd === endBlockRange.end(커서가 블록 끝) →만 반환, 그렇지 않으면 undefined.

**`_clearBlockListStyle`**: 블록의 문단 스타일에서 `listStyle`을 제거.

### 4.2 각주 현재 상태

Enter는 native textarea에 위임 — `keydown`에서 분기 없음. `input`(`\n` 삽입)마다
`_handleInput` → `setNoteBodyText` → `spliceNoteContent` → `spliceParagraphBlocks`가
호출되지만 nextStyleName은 전달되지 않는다. 목록 탈출도 없다.

**결과**: 문단 스타일 체인(styleName + nextStyleName)이 있는 각주 본문에서 Enter 키 입력 시
다음 블록의 styleName이 현재 블록과 동일하게 복제된다. 본문은 nextStyleName으로
다른 스타일로 이동한다. 또한 빈 목록 블록 Enter 시 목록이 유지되고(취소되지 않고)
블록이 병합되는 잘못된 동작이 발생할 수 있다(본문은 목록을 해제).

### 4.3 구현 설계

**절차**: `_handleKeydown`에 `"Enter"` case를 추가한다.

**파일**: `note-text-controller.ts` `_handleKeydown` 내 (Escape case 다음).

**구현 스케치**:

```ts
// _handleKeydown의 조합 중 Escape 분기 다음에 추가:
if (ev.key === "Enter" && !ev.shiftKey) {
  ev.preventDefault();
  ev.stopPropagation();
  this._handleEnter();
  return;
}
```

```ts
/** Enter 개행 — 본문(1273-1317) 계약: 목록 탈출 + nextStyle 체인 해석 + 문단 정렬. */
private _handleEnter(): void {
  const focused = this._manager.focusedNote;
  if (focused === null || focused.footnoteId !== this._footnoteId) return;
  if (this._composition.composing) return;
  const note = this._manager.readFootnote(this._footnoteId);
  if (note === undefined) return;
  const plain = this._notePlainText();
  const offset = focused.noteOffset;

  // selection이 있으면 삭제 후 커서를 start로
  let effectiveOffset = offset;
  if (focused.selection !== null && focused.selection !== undefined) {
    const result = replaceTextInRange(note.content, note.paragraphs, plain,
      focused.selection.start, focused.selection.end, "");
    this._manager.updateFootnoteContent(this._footnoteId, result.content, result.paragraphs, false);
    effectiveOffset = focused.selection.start;
    this._manager.moveNoteCaret(effectiveOffset, null);
    this._syncTextareaFromNote();
  }

  // 빈 블록 목록 탈출 — 본문 :1282-1287 계약:
  // 캐럿이 빈 블록(start === end) 위에 있고 list style이 있으면 목록을 해제하고
  // 개행을 삽입하지 않는다(종료).
  const plainNow = this._notePlainText();
  const blockRanges = getBlockRangesFromPlain(plainNow);
  const blockIdx = getBlockIndexAtPlainOffset(plainNow, effectiveOffset);
  const blockRange = blockRanges[blockIdx];
  const noteNow = this._manager.readFootnote(this._footnoteId);
  if (blockRange && blockRange.start === blockRange.end && noteNow?.paragraphs) {
    const block = noteNow.paragraphs[blockIdx];
    if (block?.paragraphStyle?.listStyle !== undefined) {
      this._manager.applyNoteParagraphStyle(
        { listStyle: undefined },
        { start: blockRange.start, end: blockRange.start },
      );
      this._updateOverlays();
      return;
    }
  }

  // nextStyle 해석 — 본문 :1294 계약:
  // 각주의 문단 스타일 체인에서 현재 블록의 styleName의 다음 스타일 이름을 얻는다.
  // 본문 `_resolveNextStyleForEnter`과 유사하나 `_manager._resolveDocumentStyles`가
  // 각주 엔진 컨텍스트에서 작동하는지 확인 필요(엔진 메서드 의존).
  // 조건: 커서가 블록 끝이어야 nextStyle가 유효한다.
  // TODO: `_resolveNextStyleForEnter`의 note 대응 메서드를 EditManager에 추가하거나,
  // 직접 구현(체인 해석 로직은 문서 스타일 목록에 의존 — `_resolveDocumentStyles`가
  // DocumentEngine 컨텍스트를 요구하므로 각주에서는 note.paragraph의 styleName을
  // 체인 테이블(DocumentData.styles)에서 직접 해석한다).
  const nextStyleName: string | undefined = ...; // resolve via styles lookup
  // const prevParagraphs = noteNow?.paragraphs;

  // 개행 삽입 + 문단 속성 전달 — spliceNoteContent를 개행 전용 경로로 호출
  const nextText = plainNow.slice(0, effectiveOffset) + "\n" + plainNow.slice(effectiveOffset);
  const prevLen = plainNow.length;
  void prevLen; // spliceNoteContent 내부에서 계산됨
  const contentAtStart = effectiveOffset;

  // nextStyle 전달 — spliceNoteContent에 options?.nextStyleName을 전달하는 오버로드 필요
  // 기존 spliceNoteContent는 NoteContentSpliceOptions.insertStyle만 있으므로 nextStyleName은
  // spliceParagraphBlocks의 options로 전달해야 한다. spliceNoteContent에 nextStyleName 옵션 추가.
  const spliceOpts = { ...options, nextStyleName };
  void spliceOpts; // TODO: spliceNoteContent에 nextStyleName 전달 구현

  this._commit(nextText, effectiveOffset + 1);
  this._mountInOwnedFrame();
  this._updateOverlays();
}
```

**spliceNoteContent nextStyleName 옵션 추가**:
```ts
export type NoteContentSpliceOptions = {
  insertStyle?: TextInlineStyle;
  /** Enter 개행에 적용할 다음 문단 스타일 이름 (spliceParagraphBlocks로 전달) */
  nextStyleName?: string;
};
```

`spliceNoteContent` 내부에서 `spliceParagraphBlocks` 호출부에 전달:
```ts
const nextParagraphs = note.paragraphs
  ? spliceParagraphBlocks(note.paragraphs, prevPlain, adjDelStart, adjDelLen, insertText, options)
  : note.paragraphs;
```

**체인 해석 구현** — 각주는 DocumentEngine 컨텍스트 없이
`DocumentData.styles`의 `NamedStyleDefinition`에서 직접 해석:
- 관련 헬퍼: `src/utils/` 또는 `engine/`의 `resolveNextParagraphStyleName`
- 검색: `resolveNextParagraphStyleName` 함수가 존재하는지 확인. 본문이 사용하므로
  이미 엔진 레이어에 존재할 가능성이 높음. `grep -rn "resolveNextParagraphStyleName" src/engine/` 확인.
- 존재하면 각주에서도 사용 가능(엔진 레이어는 DOM-free).

이 로직이 존재하지 않으면 새 헬퍼를 `src/engine/paragraph-chain.ts`에 추가:
```ts
const chainMap = new Map(styles.filter(s => s.basedOn).map(s => [s.name, s]));
function isChainDescendant(s: NamedStyleDefinition, ancestorName: string): boolean { … }
export const resolveNextParagraphStyleName = (styles: [], currentStyle: string): string | undefined => { … };
```
→ 본문의 `:3977`에서 사용하는 동명 함수가 실제로 존재하면 재사용.

### 4.4 수용 조건

1. **nextStyle 체인**: 문단 스타일 체인(A → B)에서 Enter at 블록 끝 → 새 블록의 styleName이 B로 설정됨.
2. **nextStyle 없는 블록**: 일반 블록(체인 없음)에서 Enter → 이전 블록 스타일 복제(현행 동작 유지).
3. **빈 목록 블록 Enter**: list-styled 빈 블록에서 Enter → listStyle 해제, 개행 없음.
4. **목록 아님 빈 블록**: list 아닌 빈 블록에서 Enter → 블록 병합(현행 동작).
5. **selection 있음**: selection이 있으면 삭제 후 커서를 시작 위치로 → 개행 삽입.

---

## 5. WU-3 — textChange payload controller 필드

### 5.1 본문 계약

본문은 `edit-manager.ts:1163-1173` `_notifyTextChange(controller: TextEditController)`로
**controller 참조를 payload에 포함**한다:

```ts
_notifyTextChange(controller: TextEditController): void {
  ...
  this._dispatch('textChange', controller);  // ← controller 참조 포함
  ...
}
```

각주는 `edit-manager.ts:7398`에서 `_dispatch('textChange', null)`로 **controller가 null**.
호스트는 payload를 무시하므로(`layout-editor.tsx:2651-2667` handleTextChange) 무영향이나
공개 이벤트 계약이 다르다. `event.textFrame`은 본문에서 `controller['_textFrame']`이고
각주에서 undefined다.

### 5.2 구현 설계

**방식**: `EditManager`에 note 전용 notify 메서드를 추가하는 것보다,
`updateFootnoteContent`의 dispatch를 컨트롤러 참조로 교체한다.

**도전**: `_dispatch`의 payload 타입은 `TextEditController | null`이 아니라
이벤트 타입별 구조체인 가능성이 높다. 실제 `EditManagerEvent` 타입을 확인해야 한다.

**현실 접근**: `textChange` payload의 `controller` 필드는 `TextEditController | null`이며
호스트가 무시하므로, 컨트롤러 대신 `null`을 유지하되 **footnoteId를 별도 필드로 추가**하는
것이 실용적이다:

- `EditManagerEvent['textChange']`에 `footnoteId?: string` 필드 추가.
- `updateFootnoteContent`에서 `_dispatch('textChange', null, { footnoteId })` — 또는
  dispatch가 옵션을 받도록 확장.
- 호스트가 note의 textChange를 식별할 수 있게 됨(무시하더라도 공개 계약 완결).

**구현**:

1. `edit-manager.ts` `EditManagerEventListener` 타입에서 `textChange` 이벤트의
   `event.footnoteId: string | undefined` 필드를 정의한다(있으면).
2. `updateFootnoteContent`(`edit-manager.ts:7398`)의 `_dispatch('textChange', null)`을
   `_dispatch('textChange', null, { footnoteId })`로 교체. `_dispatch` 시그니처에 옵션 3번째 인자 추가.
3. `_notifyTextChange`(본문 :1163-1173)와 동일 서명 유지(호출부 영향 없음).

**주의**: `EditManagerEventType['textChange']`의 페이로드 타입 정의를 먼저 확인.
해당 타입이 `TextEditEvent` 같은 구조체면 거기에 `footnoteId`를 추가한다.

### 5.3 수용 조건

1. 본문 컨트롤러의 textChange 이벤트 페이로드는 변경 없음 (`controller` 필드 유지).
2. 각주의 textChange 이벤트 페이로드에 `footnoteId` 필드가 포함되어 호스트가 노트
   textChange를 식별할 수 있게 된다.
3. 기존 이벤트 소비자에 대한 하위 호환 유지(`footnoteId` 추가는 신규 필드 — 소비자 무영향).

---

## 6. WU-4 — cursorMove 이벤트 발행

### 6.1 본문 계약

본문은 `text-edit-controller.ts:3339`(_commitPendingInput), `:2563`(compositionend),
`:2472`(compositioncancel)에서 `_manager._notifyCursorMove(this)`를 호출해 `cursorMove`
이벤트를 발행한다. 호스트는 `cursorMove`를 구독해:
- 커서 위치에 따른 스크롤 추적
- 패널(리본)의 스타일 상태 동기화
- 선택 영역 시각화

### 6.2 각주 현재 상태

`note-text-controller.ts:517` — NavContext의 `notifyCursorMove: () => {}`가 no-op.
`_handleInput`의 caret move 후에도 발행 없음. 각주 커서 이동이 호스트의 커서
표시기/스크롤 추적에 전달되지 않는다.

### 6.3 구현 설계

**방식**: `EditManager`에 `notifyNoteCursorMove`를 추가하고 각주 세션의 커서 이동
지점에서 호출한다.

**EditManager에 추가**:
```ts
_notifyNoteCursorMove(footnoteId: string): void {
  this._dispatch('cursorMove', null);
  // TODO: cursorMove payload에 footnoteId를 전달할 수 있으면 전달
  // (본문 controller와 같은 구조체인지 확인 필요)
}
```

**각주 커서 이동 발행 지점** (호출 추가):
1. `_handleInput`의 caret move 후 (`note-text-controller.ts:99-105`): `moveNoteCaret` 호출 뒤.
2. `handleNoteClick`의 bias 확정 후 (`around :415-420`).
3. `_handleDragUp`의 boundary bias 확정 후 (`around :145-150`).
4. NavContext의 navigation 종료 후(`_navigate`의 마지막 syncCursor 후, around :496).
5. composition update의 caret update 후(`around :234-235`).

**호출 방식**: `_manager.notifyNoteCursorMove?.()` — 선택적 호출(존재하면) 또는 직접 메서드라 직접호출.

**주의**: `cursorMove`의 payload가 본문에서 `controller: TextEditController`이므로, 호스트가
`cursorMove` 이벤트에서 `controller['_textFrame']` 등을 접근할 가능성이 있다. 각주에서
controller가 null이면 host가 TypeError를 내면 안 된다. Host의 cursorMove 구독자가
null-safe인지 확인해야 한다. Null-unsafe면 `cursorMove`에 note 전용 payload 타입을
정의하거나 note에서는 cursorMove를 발행하지 않는 선택도 유효하다.

**선택지 A(무영향 우선)**: `cursorMove`에 null payload → 호스트가 무시해도 문제 없음.
**선택지 B(payload 추가)**: `cursorMove` payload에 footnoteId 추가 → 호스트가
note 커서를 식별할 수 있게 됨.

호스트의 cursorMove 구독자를 먼저 확인 — `null`이 무해하면 선택지 A로 구현.

### 6.4 수용 조건

1. 각주 커서 이동(키보드·클릭·드래그) 시 `cursorMove` 이벤트가 발행된다.
2. 조합 중(excluding input) caret 변동 시 cursorMove가 발행된다.
3. 호스트 구독자에서 TypeError가 발생하지 않는다.
4. 본문 cursorMove 이벤트 소비자에 대한 하위 호환 유지.

---

## 7. 파일 맵

| 파일 | 변경 유형 | WU |
|---|---|---|
| `src/edit/note-text-controller.ts` | 수정(밑줄 오버레이 교체·Enter 핸들러·cursorMove 발행 지점) | WU-1·2·4 |
| `src/edit/note-content-splice.ts` | 수정(nextStyleName 옵션 추가) | WU-2 |
| `src/edit/edit-manager.ts` | 수정(_dispatch 옵션·notifyNoteCursorMove·textChange payload) | WU-3·4 |
| `src/components/layout/text-frame.element.ts` | 수정(주석 갱신 — 필요 시) | WU-1·3 |
| `src/constants/defaults.ts` | 수정(Z_INDEX_NOTE_UNDERLINE 추가) | WU-1 |
| `src/edit/note-text-controller.test.ts` | 수정(밑줄·Enter·cursorMove 테스트 추가) | WU-1·2·4 |
| `src/edit/note-content-splice.test.ts` | 수정(nextStyleName 테스트 추가) | WU-2 |
| `docs/EDITING_TEXT.md` | 수정(§18.5 갱신 — 남은 한계 제거·신규 계약 기록) | 전체 |

---

## 8. 구현 순서 및 검증

1. **WU-5** — Enter bias 분리 + `_handleEnter` (P0). 잔여 증상의 근본 해결.
2. **WU-1** — 밑줄 오버레이 구현 + 테스트. 이전 구현(`_paintCompositionOverlay`)을 교체.
3. **WU-2** — (`_handleEnter` 구현 — WU-5와 결합) + spliceNoteContent nextStyle 옵션 + 테스트.
4. **WU-3** — EditManager dispatch payload 확장 + footnoteId 추가. 테스트 없음(기존 소비자 이동).
5. **WU-4** — EditManager cursorMove dispatch + 각주 발행 지점. 호스트 무해성 확인 후 구현.

각 WU 완료 후 `pnpm tsc --noEmit` + `pnpm vitest run <대상 테스트>`로 검증을 보장한다.
전체 WU 완료 후:
- `npx tsx scripts/verify-note-edit.mjs` — 21항목 ALL PASS
- `npx tsx scripts/verify-note-caret-boundary-browser.mjs` — 10항목 ALL PASS
- `pnpm vitest run` 전체 — 기존 테스트 회귀 없는지 확인

---

## 9. WU-5 — 라인 끝 Enter 커서 미표시 + 다중 라인 타이핑 커서 이탈 (잔여 증상, P0)

> **사용자 보고(배치 1~3 완료 후에도 재현)**:
> 1. "라인 끝에서 엔터를 쳤을 때 새로운 라인에 커서가 그려지지 않거나 엉뚱한 위치로 이동해 감"
> 2. "여러 라인이 있을 때 라인 끝에서 타이핑을 하다 보면 다른 위치로 이동해 가는현상이 나타남"

### 9.1 증상 A — 라인 끝 Enter → 커서가 새 라인이 아니라 이전 라인 끝에 잔류

**재현 절차(CDP 신뢰 이벤트)**:
1. 각주 "첫째줄\n둘째줄\n셋째줄" 140mm → 3행
2. 라인 1의 마지막 글자(offset 2) 뒤, 개행 슬롯(offset 3) 주차
3. `page.keyboard.press('Enter')`
4. **기대**: 커서가 빈 행(오프셋 4 — 다음 라인 앞)에 표시
5. **관찰**: 커서가 라인 1 끝 주차(개행 슬롯 parking)에 잔류하거나 다른 위치로 이동

**근본 원인** — `_handleInput`(:91-107)이 **모든 input 경로**에
`resolveNoteLineBoundaryBias`를 적용하기 때문:

```
_handleInput → _commit → setNoteBodyText → _focusedNote = {noteOffset, bias:'start'}
           → back in _handleInput → moveNoteCaret(
               focused.noteOffset,    // = textarea.selectionStart = 개행 뒤
               focused.selection,     // = null
               resolveNoteLineBoundaryBias(focused.noteOffset)  // ← Enter에도 적용!
             )
```

`resolveNoteLineBoundaryBias`는 이중 시각 경계에서 **이전 행 끝 주차('end')**를
반환한다. Enter 직후 커서 위치(개행 뒤)는 정확히 이 조건에 때린다 — Enter가 `\n`을
삽입하고 커서가 `\n` 직후(다음 라인 시작)이기 때문. 'end'로 수렴하면 Enter가
만든 빈 라인이 아니라 이전 라인의 끝에 커럿이 주차된다.

**본문 대조** — 본문은 Enter에서 `cursorModel.bias = 'start'`를 직접 설정하고
boundary bias resolver를 호출하지 않는다(`text-edit-controller.ts:1309-1311`). 이유:
Enter의 커서는 새 라인의 시작 소속이어야 한다. boundary bias는 타이핑 전용 계약이다.

**수정 설계 — 즉시 구현(코드)**:

파일: `note-text-controller.ts` `_handleInput`(:91-107)

수정: `_commit`을 호출하기 **직전**에 본문을 캡처하고, 커밋 후 개행 수 증가를 확인해
Enter 바인딩을 판정한다. Enter 바인딩이면 boundary bias resolver를 호출하지 않는다.

```ts
// 수정 전:
this._commit(textarea.value, textarea.selectionStart);
const focused = this._manager.focusedNote;
if (focused !== null && focused.footnoteId === this._footnoteId) {
  this._manager.moveNoteCaret(
    focused.noteOffset, focused.selection,
    this.resolveNoteLineBoundaryBias(focused.noteOffset),
  );
}

// 수정 후:
const prevPlain = this._notePlainText();
const __ = this._commit(textarea.value, textarea.selectionStart);
void __;
const focused = this._manager.focusedNote;
if (focused !== null && focused.footnoteId === this._footnoteId) {
  // Enter(개행 삽입) — 본문 :1309 대응: 커렷을 다음 라인 시작 소속('start')으로
  // boundary bias resolver는 타이핑 전용이므로 개행 삽입에는 적용하지 않는다.
  const committedPlain = this._notePlainText();
  const prevNl = (prevPlain.match(/\n/g) ?? []).length;
  const newNl = (committedPlain.match(/\n/g) ?? []).length;
  const isEnterCommit = newNl > prevNl;
  if (isEnterCommit) {
    this._manager.moveNoteCaret(focused.noteOffset, focused.selection, 'start');
  } else {
    this._manager.moveNoteCaret(
      focused.noteOffset, focused.selection,
      this.resolveNoteLineBoundaryBias(focused.noteOffset),
    );
  }
}
```

**또는 WU-2의 `_handleEnter` 인터셉트로 근본 해결**: Enter를 keydown에서 preventDefault →
직접 `\n` 삽입 + bias 'start' 설정. native input 이벤트 없음 → bias resolver 미호출.
이것이 근본 해결이고, 위 스위치 방식은 안전망이다.

### 9.2 증상 B — 여러 라인에서 라인 끝 타이핑 시 커서 이탈

**근본 원인 후보**:

a) **`resolveNoteLineBoundaryBias`의 다중 라인 판정 오류** —
   getLineAt의 baseline키 그룹화(배치 3)가 커버리지 경계에서 chainBase+prefixLen
   환산이 어긋나는 경우. 커버리지(이월) 체인의 블록이 라인 경계에 걸칠 때
   `getCursorRect(offset,'end')`와 `getCursorRect(offset,'start')`가 같은 행을
   반환해야 하지만 서로 다른 행을 반환하면(= 커버리지 경계에서 부정확) bias가
   잘못된 쪽으로 수렴한다.

b) **text re-wrapping 후 개행 슬롯·빈 라인의 인덱스 불일치** — Enter로 빈 라인을
   만든 다음 타이핑하면, 엔진의 재래핑이 개행 슬롯 위치를 재계산하며
   `newlineSlots` 배열과 `emptyLines` 배열의 인덱스가 바뀐다. 이전 인덱스의
   커서 rect을 참조하면 다른 행을 가리킨다.

c) **IME 조합 중 textarea.selectionStart와 논리 오프셋이 어긋남** —
   compositionupdate가 caret = start+data.length로 설정하지만, compositionend
   이후 input 이벤트의 textarea.selectionStart가 조합 중의 네이티브 캐럿 위치로
   업데이트된다. compositionend의 `_handleInput`이 textarea.selectionStart를 소비해
   논리 캐럿을 overwrite할 수 있다.

d) **`resync`의 textarea 클램프가 캐럿을 잘못 밀어내는 경우** —
   `resync()`가 `_syncTextareaFromNote`를 호출하여 textarea의 값을 엔진에서
   재설정하면 `textarea.selectionStart`가 0으로 리셋되면서 `_handleInput`의
   `textarea.selectionStart`도 0이 된다. 이 0을 소비하면 커런 오프셋이 0으로
   밀어내진다. **이것은 매우 위험한 시나리오다** — resync가 textarea selection을
   리셋하는지 확인 필요. `textarea.value = plain` 할당 시 브라우저가 자동으로
   selection을 0으로 초기화한다. 뒤이어 setSelectionRange(caret, caret)를
   호출하므로 최종 selection은 caret이 되지만, 그 caret은 focused?.noteOffset
   클램프 값이 아니라 engine plain의 길이 클램프 값이다.

**진단 스크립트** — 4행 이상 fixture로 행별 타이핑 위치 실측:

```ts
// verify-note-caret-boundary-browser.mjs에 추가:
// 7. 4행 fixture("첫째줄\n둘째줄\n셋째줄\n넷째줄")
// 라인 1/2/3 끝에서 각각 타이핑 → 커럿이 각 행에 머무는지 확인
// Enter at 라인 1/2/3 끝 → 커럿이 다음 행 앞에 그려지는지 확인
```

### 9.3 구현 설계

#### 9.3.1 Enter/Backspace bias 분리 — `_handleInput` 수정(즉시)

파일: `note-text-controller.ts` `_handleInput`

개행 수 비교로 Enter 바인딩을 판정하고, Enter이면 boundary bias resolver를
삭제하고 bias 'start'를 유지:

```ts
// 수정: _handleInput
private readonly _handleInput = (): void => {
  const textarea = this._textarea;
  if (textarea === null) return;
  // Enter 감지 — 커밋 직전 본문 캡처
  const prevPlain = this._notePlainText();
  this._commit(textarea.value, textarea.selectionStart);
  const focused = this._manager.focusedNote;
  if (focused !== null && focused.footnoteId === this._footnoteId) {
    const committedPlain = this._notePlainText();
    const isEnter = (committedPlain.match(/\n/g) ?? []).length
      > (prevPlain.match(/\n/g) ?? []).length;
    if (isEnter) {
      // Enter — 캐럿은 다음 라인 앞 소유('start') 본문 :1309 대응
      this._manager.moveNoteCaret(focused.noteOffset, focused.selection, 'start');
    } else {
      // 타이핑 — boundary bias 적용(입력 글자의 행을 따름)
      this._manager.moveNoteCaret(
        focused.noteOffset, focused.selection,
        this.resolveNoteLineBoundaryBias(focused.noteOffset),
      );
    }
  }
  this._mountInOwnedFrame();
  this._updateOverlays();
};
```

#### 9.3.2 WU-2 `_handleEnter`와 결합 — Enter 인터셉트(근본)

`_handleKeydown`에 Enter case 추가:
```ts
if (ev.key === "Enter" && !ev.shiftKey) {
  ev.preventDefault();
  this._handleEnter();
  return;
}
```

`_handleEnter`에서 bias 'start'를 직접 설정하고 `_handleInput` 경로를
우회하므로 boundary bias resolver가 호출되지 않는다. 이것이 근본 해결입니다.
`_handleInput`의 개행 감지 스위치는 위험 완화용 안전망으로 유지합니다.

#### 9.3.3 다중 라인 커서 이탈 — 원인별 수정

원인 (a): `resolveNoteLineBoundaryBias`가 커버리지 경계에서 잘못된 판정 —
`getCursorRect`가 커버리지 경계에서 동일한 coverage를 반환하도록
`_coverageForOffset`의 `find_owning_host`를 재검토.

원인 (d): `resync`의 textarea 클램프 — `_syncTextareaFromNote`의
`textarea.value = plain` 할당이 네이티브 selection을 리셋할 수 있음:
`textarea.value` 할당이 네이티브 selection을 클러어하지 않음(동일 값이면 무작동).
하지만 값이 다르면(외부 변경) 값이 교체되면서 selection이 0으로 리셋된다.
이후 setSelectionRange(caret, caret)가 caret을 복원하나, 그 caret은
focusedNote.noteOffset 클램프 값(논리 커서 권위)이다. 문제는
noteOffset 자체가 stale할 수 있다는 것. resync가 호출될 때 focusedNote의
noteOffset도 함께 재동기가 필요하다.

**수정** — `_syncTextareaFromNote`에서 논리 캐럿을 engine의 plain 길이로
클램프한 후 manager에 반영하는 로직은 이미 배치 1에 있음(confirm —
`:1110`의 `moveNoteCaret(caret, focused.selection ?? null, focused.bias)`).
그러나 caret이 개행 경계에 걸친 경우 클램프된 caret이 잘못된 라인 소유권을
만들 수 있습니다. 이 케이스의 클램프는 `resolveNoteLineBoundaryBias(caret)`를
적용하면 엔진 기하가 소유 행을 판정해줍니다. 하지만 resync 중 composition이
활성이면 boundary bias를 적용하지 않아야 합니다(조합 파괴 방지).

**수정**:
```ts
if (focused !== null && caret !== noteOffset) {
  const bias = (caret !== noteOffset && !this._composition.composing)
    ? this.resolveNoteLineBoundaryBias(caret)
    : (focused.bias ?? 'start');
  this._manager.moveNoteCaret(caret, focused.selection ?? null, bias);
}
```
→ 기존 코드가 이미 bias 보존(`focused.bias`)을 하고 있으므로, 여기에
boundary bias resolver를 추가하는 것은 불필요한 복잡화입니다. 기존 동작(bias 보존)
으로 유지하고, caret이 개행 경계에 걸칠 때는 Enter가 만든 위치이므로
bias 'start'가 이미 올바른 값입니다. 수정 불필요(bias 보존이 올바름).

### 9.4 수용 조건

1. **Enter at 라인 N 끝** — 커럿이 라인 N+1의 앞에 그려짐
2. **Enter at 라인 N 끝 + 개행 이후 빈 행** — 커럿이 빈 행 앞에 그려짐
3. **라인 2/3/4 끝 타이핑** — 커럿이 입력 글자의 행을 따름(잉크-커넥션)
4. **커버리지(이월) 경계 타이핑** — 커럿이 올바른 커버리지의 행을 따름
5. 브라우저 테스트에 4행 시나리오 추가 후 ALL PASS

### 9.5 주의

1. **bias 'start'를 Enter에서 강제할 때, composition 중 Enter(IME 확정)와
   구분하지 마십시오** — IME 조합 중 Esc 취소는 Enter가 아니고,
   Enter는 조합이 아닌 상태에서만 발생합니다.
2. **개행 수 비교 시 `\r\n`이 존재할 수 있습니다** — textarea.value가
   `\r\n`을 포함할 수 있으므로(브라우저에 따라) 개행 수 비교 전
   `normalizePastedText(textarea.value)`를 적용하거나, `/[\n\r]/g`를 사용합니다.
3. **`_handleEnter` 구현 시 preventDefault 후 textarea에 직접 값을 쓰지 마십시오** —
   textarea.value 수동 할당은 native selection을 0으로 리셋할 수 있습니다.
   `replaceTextRange`를 통한 engine 커밋 후 `_syncTextareaFromNote`로 textarea를
   재동기하는 것이 안전합니다.

---

## 10. 주의: 구현 시 금지 사항

1. `notifyNoteTextChange`를 본문의 `_notifyTextChange`로 대체하지 마십시오 —
   본문은 controller를 필수 인자로 받습니다.
2. WU-2의 목록 탈출 구현 시 본문의 `_resolveNextStyleForEnter`가
   `_manager._resolveDocumentStyles(model)`를 소비하는데, 이 메서드가 각주
   엔진 컨텍스트에서 동작하는지 실험 없이 가정하지 마십시오 — 각주 sub-engine은
   독립 `TextFrameEngine.create()` 인스턴스로 본문 컨텍스트와 다릅니다.
3. WU-3의 `_dispatch` 옵션 인자 추가 시 기존 이벤트 발행부(`textChange` 외 모든
   이벤트)에 대한 하위 호환 파괴가 없는지 확인하십시오.
4. WU-4의 `cursorMove` 발행 전 호스트 구독자가 null payload에서 TypeError를
   내지 않는지 확인하십시오.
5. 각주의 `Z_INDEX_NOTE_CURSOR` 값을 변경해서는 안됩니다 — 밑줄 요소의 z-index는
   별도 상수로 추가합니다.
