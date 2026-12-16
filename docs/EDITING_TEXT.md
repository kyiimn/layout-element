# layout-element 텍스트 편집 모드 상세 명세



> 작성 기준: `src/edit/text-edit-controller.ts`, `src/edit/text-edit-coordinate-mapper.ts`, `src/edit/edit-manager.ts`, `src/types/edit/`, `src/components/edit/cursor.element.ts`, `src/components/edit/selection.element.ts`, `src/components/layout/text-frame.element.ts`
>
> 본 문서는 `layout-element` 라이브러리의 텍스트 편집 모드 기능, 공개 API, 키보드/마우스 입력 처리, IME 조합, 렌더링 생명 주기, 글로벌 편집 관리(`EditManager`), 그리고 호스트 프로그램 연동 방법을 상세히 기술한다.

---

## 1. 개요 (Overview)

`layout-element`는 신문 레이웃을 브라우저에서 렌더링하는 엔진이다. 텍스트 편집 모드는 이 렌더링 엔진 위에서 평문 텍스트를 입력하고 수정할 수 있는 기능이다. 커서, 선택 영역, IME 조합, 키보드 입력, 마우스 상호작용, 클립보드 연동을 제공한다.

### 1.1 텍스트 편집 모드 아키텍처

`TextEditController`는 `LayoutTextFrameElement.editableText = true`로 활성화된다. 단락 수준의 직접 활성화 외에, `EditManager`의 `textEditMode`와 3단계 필터(`editableTextRoles`, `editableTextFrameIds`, `editableTextFrameIds`)를 통해 문서 전체에서 어떤 단락을 편집 가능하게 할지 중앙에서 관리할 수 있다. 실제 입력 처리(IME, 커서, 선택, 키보드)는 단락에 1:1로 소속된 `TextEditController`가 담당한다.

컨트롤러는 단락 요소의 `shadow root` 안에 다음 세 요소를 배치한다.

1. 숨겨진 `<textarea>`: 1x1 픽셀, 투명, `tabindex="-1"`, `opacity: 0`. 모든 키보드 이벤트, `input` 이벤트, IME 조합 이벤트, 붙여넣기 이벤트를 이 요소가 수신한다. 사용자에게 보이지 않지만 브라우저의 표준 입력기 동작을 그대로 활용한다.
2. `<x-layout-cursor>`: 1px 너비의 수직 커서. 실제 DOM 위치는 `TextEditCoordinateMapper`가 반환하는 문자 rect 기준으로 계산한다.
3. `<x-layout-selection>`: 선택된 텍스트 위에 반투명 사각형 오버레이를 렌더링한다.

모든 `TextEditController` 인스턴스는 생성 시 per-document `EditManager`에 등록된다. `EditManager`는 문서 전체의 편집 상태를 관리하며, 한 번에 하나의 단락만 포커스를 가지도록 보장한다. 포커스가 다른 단락으로 이동하면 이전 단락의 선택 영역이 자동으로 해제된다.

```mermaid
flowchart TD
    subgraph TextFrame["<x-layout-text-frame> shadow root"]
        TA["<textarea> (숨겨진 입력기)"]
        CUR["<x-layout-cursor>"]
        SEL["<x-layout-selection>"]
        COL["<x-layout-column> ..."]
    end

    subgraph UserInput["사용자 입력"]
        KEY[키보드]
        MOUSE[마우스]
        IME[IME 조합]
        CLIP[클립보드]
    end

    UserInput -->|이벤트| TA
    TA -->|input/composition| EC["TextEditController"]
    EC -->|model.textContent 갱신| TLE["TextFrameEngine"]
    TLE -->|columnContents| RENDER["textFrame.render()"]
    RENDER --> COL
    RENDER -->|postRender()| EC
    EC -->|rebuild()| ECM["TextEditCoordinateMapper"]
    ECM -->|오프셋/좌표| EC
    EC -->|위치/보이기 갱신| CUR
    EC -->|ranges 갱신| SEL
```

### 1.2 `TextEditCoordinateMapper`의 역할

`TextEditCoordinateMapper`는 소스 오프셋과 렌더링 오프셋 사이의 양방향 매핑을 유지한다.

- 소스 오프셋: `model.textContent` 문자열 내 0-based 인덱스. `\n`과 제거되지 않은 공백을 모두 포함한다.
- 렌더링 오프셋: 실제 DOM span의 `data-offset` 값. `\n`과 줄 앞뒤로 제거된 공백은 매핑에서 제외된다.

매퍼는 `rebuild()` 호출 시 `TextFrameEngine.columnContents`를 순회하며 두 Map(`_renderedToSource`, `_sourceToRendered`)을 재구축한다. 이 매핑은 커서/선택 위치 계산, 마우스 클릭 처리, 클립보드 복사 등 거의 모든 편집 동작의 기반이 된다.

### 1.3 렌더링 엔진과 텍스트 편집 컨트롤러의 관계

편집 동작은 다음 흐름으로 전체 화면에 반영된다.

```mermaid
flowchart LR
    A[사용자 입력] --> B["textarea 이벤트"]
    B --> C[TextEditController 핸들러]
    C -->|textContent 변경| D["TextFrameEngine.model"]
    D --> E[textFrame.render]
    E -->|needsFullRecreate| F[DOM 컬럼/span 갱신]
    E --> G["editController.postRender()"]
    G --> H[mapper.rebuild]
    H --> I["커서/선택 재배치"]
    I --> J[render-complete 이벤트 디스패치]
    J --> K[화면 갱신]
```

요약하면, 텍스트 편집 컨트롤러는 입력을 받아 모델을 바꾸고, 단락의 `render()`가 실제 DOM을 다시 그린 뒤, `postRender()`를 통해 매퍼와 커서/선택을 동기화한다. `postRender()`는 항상 `render()` 내부에서 자동 호출되므로 호스트 프로그램은 별도로 호출할 필요가 없다. `render()`의 최종 단계에서 `render-complete` 커스텀 이벤트가 디스패치되어 배치된 글자/라인 수와 오버플로우 통계를 호스트 프로그램에 전달한다. 오버플로우 발생 시에는 `render-error` 이벤트가 먼저 디스패치된다. 두 이벤트 모두 `EditManager` 이벤트 시스템과 독립적인 요소 자체의 CustomEvent이다.

### 1.4 활성화된 단락의 텍스트 편집 데이터 흐름

```mermaid
sequenceDiagram
    participant User as 사용자
    participant TA as textarea
    participant EC as TextEditController
    participant ECM as TextEditCoordinateMapper
    participant TLE as TextFrameEngine
    textFrame P as LayoutTextFrameElement
    participant DOM as x-layout-column/spans

    User->>TA: 키/마우스/IME 입력
    TA->>EC: input / compositionupdate
    EC->>TLE: model.textContent = newContent
    EC->>EC: _debouncedRender()
    EC->>P: requestAnimationFrame -> render()
    P->>TLE: layoutText()
    P->>DOM: replaceChildren() 또는 renderText()
    P->>EC: postRender(needsFullRecreate)
    EC->>ECM: rebuild()
    ECM->>ECM: _rebuildMappings()
    EC->>EC: textarea.value 동기화
    EC->>EC: _updateCursorPosition()
    EC->>EC: _updateSelection()
    EC->>DOM: cursor/selection 위치 갱신
    P->>P: dispatchEvent('render-complete', _computeRenderStats())
```

`render-complete` 이벤트는 `postRender()` 이후에 디스패치된다. 페이로드는 `RenderCompleteEventDetail` 타입이며, 배치된 글자/라인 수(`placed.chars`, `placed.lines`), 오버플로우 여부 및 통계(`overflow.hasOverflow`, `overflow.chars`, `overflow.lines`), 컬럼 수(`columnCount`), 미등록 글리프 목록(`missingGlyphs`)을 포함한다. 오버플로우 발생 시에는 `render-complete` 이전에 `render-error` 이벤트가 먼저 디스패치되고, 미등록 글리프가 하나 이상일 때는 `missing-glyph` 이벤트가 `render-complete` 이전에 디스패치된다.

### 1.5 현재 지원 범위

- 커서 이동 및 표시
- 텍스트 선택 (마우스 드래그, 키보드 확장, 더블/트리플 클릭)
- 한국어, 일본어, 중국어 IME 조합 입력
- 키보드 입력 (문자 삽입/삭제, 줄바꿈, 탐색 단축키)
- 단어 단위 커서 이동 (Ctrl+ArrowLeft/ArrowRight)
- 마우스 클릭 및 드래그
- 클립보드 복사/붙여넣기/잘라내기

### 1.6 제약 사항

- **서식 있는 텍스트 편집 지원**한다. 굵게, 기울임, 글자 크기/색상/폰트 변경은 `EditManager.applyInlineStyle()` / `toggleInlineStyle()`로 편집하며, 내부적으로 `RunMap`(`src/edit/run-map.ts`)이 평문 오프셋 ↔ 인라인 런 매핑을 관리한다. IME 조합(한글 입력)도 인라인 런 단락에서 동작한다.
- **단일 단락 편집**만 가능하다. 단락을 넘어가는 선택이나 여러 단락 동시 편집은 지원하지 않는다.
- **회전 프레임 내 문단 편집 (v2 — 1급 통합)**: 회전된 소유 프레임의 문단은 클릭→캐럿/드래그가 지원된다 — 클라이언트 좌표를 페이지 rect 기준 P mm로 환산한 뒤 문단 주입 변환(`TextFrameEngineData.absTransform` — 소유 프레임 `absTransformS` 승격 뷰)의 역으로 스켈레톤 좌표로 강등해 엔진 히트테스트에 전달한다(`_getOffsetFromPointEngine`). 편집 v2부터 회전 문단에도 **모든 편집 기능이 동일하게 적용**된다 — 스레드 교차 프레임 selection이 강등 없이 교차 구성되고(`setThreadSelection` 가드 소거), canvas 편집 모드의 조합 밑줄 overlay도 정상 표시된다. 두 오버레이 모두 문단 shadow root에 append되어 회전 프레임 호스트의 `rotate(θ)` transform을 **상속**하므로 rect를 로컬 px로 두면 회전이 공짜로 적용된다 — overlay에 별도 `rotate`를 추가하면 이중 회전이 된다(금지). 상세 계약: `EDITING_LAYOUT.md` § 9.1.

---

## 2. 텍스트 편집 모드 활성화

### 2.1 `LayoutTextFrameElement.editableText`

`x-layout-text-frame` 요소의 `editableText` 속성으로 텍스트 편집 모드를 켜고 끈다.

```ts
const textFrame = document.querySelector('x-layout-text-frame') as LayoutTextFrameElement;

// 활성화
textFrame.editableText = true;

// 비활성화
textFrame.editableText = false;
```

동작:

- `editableText = true`를 처음 설정하면 `TextEditController` 인스턴스가 생성된다.
- `editableText = false`를 설정하면 `TextEditController.destroy()`가 호출되며, 이벤트 리스너와 DOM 요소가 모두 제거된다.
- 같은 단락에서 다시 `editableText = true`를 설정하면 새 `TextEditController`가 생성된다.
- **lock 제한**: 조상 frame 중 하나라도 `lock`이 `true`이면, `EditManager.isTextFrameEditable()`은 이 단락에 대해 `false`를 반환하므로 `EditManager`를 통해 `editableText = true`로 강제할 수 없다. 단, 호스트 프로그램이 textFrame 요소에 직접 `editableText = true`를 설정하면 `TextEditController`는 생성되지만, `EditManager`의 전역 필터와 독립적으로 동작하며 이벤트/상태가 달라질 수 있으므로 권장하지 않는다.

### 2.2 더블클릭으로 텍스트 편집 모드 전환

현재 모드(읽기 모드, 레이아웃 편집 모드 등)에 상관없이 textFrame를 더블클릭하면 텍스트 편집 모드로 전환되고 해당 textFrame에 포커스가 부여된다. `LayoutSelectionController`가 문서 요소 capture phase에 `dblclick` 리스너를 등록하여 처리한다.

**동작 순서:**

1. `LayoutSelectionController._onDblClick`가 `composedPath()`에서 `LayoutImageElement`를 먼저 찾는다. 이미지가 있으면 이미지 편집 모드로 전환한다 (`EDITING_IMAGE.md` 참조).
2. `composedPath()`에서 `LayoutTextFrameElement`를 찾는다. 부모 frame가 `isFrameSelectable()`을 통과해야 한다 (lock된 frame 내부의 textFrame는 무시된다).
3. `EditManager.textEditMode = true`로 설정하여 다른 모드(레이아웃 편집 포함)를 모두 끄고 문서 전체의 textFrame 편집 가능 여부를 갱신한다. 이때 `modeChange` 이벤트가 발생한다.
4. `EditManager.focusTextFrame(textFrame)`로 해당 textFrame에 포커스를 부여한다. 이 호출은 `editableText = true` 설정과 `TextEditController` 생성을 내부적으로 수행한다.
5. `TextEditController.getOffsetFromPoint(event.clientX, event.clientY)`로 더블클릭한 위치의 소스 오프셋을 구한다.
6. `controller.setCursor({ textOffset: offset })`로 커서를 더블클릭한 위치로 이동한다.

**제약:**

- **삽입 모드**: 삽입 모드(`insertMode !== null`)에서는 더블클릭이 무시된다.
- **lock**: 조상 frame 중 하나라도 `lock`이 `true`이면 더블클릭이 무시된다.

> **더블클릭 진입 계약**: 레이아웃 편집 모드에서도 textFrame 더블클릭으로 텍스트 편집 모드 진입이 가능하다 — mousedown `preventDefault()`와 무관하게 Chromium은 click/dblclick을 정상 생성한다 (CDP 신뢰 이벤트 검증). 텍스트 편집 진입 시 `textEditMode = true`가 `layoutEditMode = false`를 자동 수행하므로 모드 상호 배타는 유지된다. `lock`이 `true`인 조상 frame 아래의 더블클릭은 무시된다.
>
> **소유 규율 (컨트롤러 존재 기준)**: 컨트롤러가 존재하는 문단의 클릭/dblclick은
> `TextEditController`가 소유한다(자체 핸들러가 focus를 수유) — LSC 진입 경로는
> `textFrame.editController` 존재 가드로 컨트롤러 부재 문단만 수행한다. 진입 경로에서
> `focusTextFrame` 재호출은 컨트롤러 destroy/재생성으로 편집 세션(IME 조합·pending
> 스타일·커서)을 파괴한다 — 금지 (RULES §2.10, `verify-interaction-parity.mjs` S7이
> 회귀 방어). 히트 레이어는 문단 rect 내부 이벤트만 흡수하므로 LSC document
> capture(미포커스 진입·이미지 dblclick·우클릭)는 무수정으로 동작한다 — 레이어 이벤트도
> composedPath에 textFrame 호스트가 포함되기 때문이다 (§5.0).

### 2.2.1 텍스트 편집 모드에서 단일 클릭으로 포커스 이동

텍스트 편집 모드(`textEditMode === true`)에서는 **미포커스 textFrame를 단일 클릭만으로** 즉시 포커스가 이동하고 클릭 위치에 커서가 설정된다 — 더블클릭 진입이 불필요하다. `LayoutSelectionController._onClick`이 처리한다.

**동작 순서:**

1. `LayoutSelectionController._onClick`이 선택 가능한 frame를 찾고, 텍스트 편집 모드이면 `composedPath()`에서 `LayoutTextFrameElement`를 찾는다 (`_findTextFrameFromEvent`).
2. `EditManager.isTextFrameEditable(textFrame)`가 참이면:
   - `manager.focusTextFrame(textFrame)`로 즉시 포커스를 이동한다 (컨트롤러 생성 + `_requestFocus` 관문 — 스레드 프레임 신선화 포함).
   - `controller.getOffsetFromPoint(event.clientX, event.clientY)`로 클릭 위치의 소스 오프셋을 구해 `controller.setCursor({ textOffset: offset })`로 커서를 설정한다.
3. 편집 불가 textFrame(lock 등)이거나 textFrame가 없는 frame 클릭이면 기존 frame 선택 경로로 진행한다.

**제약:**

- **이미 포커스된 textFrame의 클릭**: `frame.hasAttribute('text-focused')` 가드로 기존 `TextEditController._onClick/_onMouseDown` 경로가 소유한다 (커서 이동·드래그 선택·더블클릭 워드 선택).
- **레이아웃 편집 모드**: `manager.layoutEditMode && manager.isFrameEditable(frame)` 가드가 먼저 적용되어 레이아웃 편집 드래그가 우선이다.
- **검증**: `scripts/verify-text-click-focus.mjs`.

```ts
// 사용자가 textFrame를 더블클릭하면:
// 1. 텍스트 편집 모드로 자동 전환
// 2. 해당 textFrame에 포커스
// 3. 커서가 더블클릭한 위치로 이동
// 4. modeChange 이벤트 발생

manager.addEventListener('modeChange', (event) => {
  console.log('모드 전환:', event.previousMode, '→', event.mode);
  // 툴바 UI 갱신 등
});
```

### 2.3 `editController` 게터

활성화된 `TextEditController`에 접근할 때 사용한다.

```ts
const controller = textFrame.editController;
if (controller) {
  controller.focus();
}
```

### 2.4 `TextEditController` 생성 시 추가되는 DOM 요소

`TextEditController` 생성자는 단락의 `shadow root`에 다음 세 가지 요소를 추가한다. 텍스트 편집을 위한 숨겨진 입력기, 커서, 선택 영역이다.

| 요소 | 태그 | 설명 |
|------|------|------|
| 숨겨진 입력기 | `<textarea>` | 실제 키보드 이벤트와 IME 이벤트를 수신한다. 투명하고 1x1 픽셀 크기이며, `tabindex="-1"`로 설정되어 있다. |
| 커서 | `<x-layout-cursor>` | 1px 너비의 수직 커서를 렌더링한다. |
| 선택 영역 | `<x-layout-selection>` | 선택된 텍스트 위에 반투명 사각형 오버레이를 렌더링한다. |

### 2.5 생성자 초기화 과정 상세

`new TextEditController(textFrame)`는 다음 순서로 실행된다.

1. `TextEditCoordinateMapper` 생성. `textFrame.model`이 있으면 `rebuild()`가 즉시 실행되어 초기 매핑을 구축한다.
2. `_createTextarea()`로 숨겨진 `<textarea>` 생성:
   - `position: absolute`
   - `opacity: 0`
   - `width: 1px`, `height: 1px`
   - `pointerEvents: auto`
   - `border: none`, `padding: 0`, `margin: 0`
   - `resize: none`, `overflow: hidden`
   - `zIndex: 9999`
   - `tabindex="-1"`, `role="textbox"`, `aria-label="텍스트 편집 영역"`
3. `<x-layout-cursor>` 요소 생성.
4. `<x-layout-selection>` 요소 생성.
5. 세 요소를 `textFrame.shadowRoot`에 `appendChild`로 추가.
6. 이벤트 리스너 등록:
   - textFrame: `click`, `mousedown`, `dblclick`
   - document: `mouseup`
   - textarea: `focus`, `blur`, `input`, `compositionstart`, `compositionupdate`, `compositionend`, `compositioncancel`, `keydown`, `paste`
   - document: `visibilitychange`
7. `textarea.value`를 `model.textContent`로 초기화한다. 이렇게 해야 이후 `_onInput`에서 올바른 텍스트 diff를 계산할 수 있다.
8. `_updateCursorPosition()`을 초기 호출하여 커서를 첫 번째 문자 위치 또는 빈 단락의 첫 컬럼 위치로 배치한다.

```mermaid
flowchart LR
    A[editableText = true] --> B[TextEditController 생성]
    B --> C["TextEditCoordinateMapper 생성"]
    C --> D["textarea + cursor + selection 생성"]
    D --> E[shadow root에 추가]
    E --> F[이벤트 리스너 등록]
    F --> G["textarea.value 초기화"]
    G --> H["_updateCursorPosition()"]
    H --> I[편집 가능 상태]

    J[editableText = false] --> K[TextEditController.destroy() 호출]
    K --> L[이벤트 리스너 제거]
    L --> M[타이머 취소]
    M --> N[조합 상태 리셋]
    N --> O[DOM 요소 제거]
    O --> P[TextEditController = null]
```

### 2.6 `destroy()`의 정리 과정 상세

`TextEditController.destroy()`는 다음 작업을 순서대로 수행한다.

1. 단락에서 `click`, `mousedown`, `dblclick` 리스너 제거.
2. document에서 `mouseup`, `mousemove` 리스너 제거.
3. `_clickTimer`가 있으면 `clearTimeout`으로 취소하고 null로 초기화.
4. textarea에서 `focus`, `blur`, `keydown`, `input`, `compositionstart`, `compositionupdate`, `compositionend`, `compositioncancel`, `paste` 리스너 제거.
5. `_debounceTimer`가 있으면 `cancelAnimationFrame`으로 취소.
6. `_mousemoveRafId`가 있으면 `cancelAnimationFrame`으로 취소.
7. document에서 `visibilitychange` 리스너 제거.
8. `_isFocused = false`로 설정.
9. `_resetCompositionState()` 호출: `_isComposing = false`, `_compositionData = ""` 초기화.
10. `_optimisticSpan`이 있으면 DOM에서 제거하고 참조를 null로 초기화.
11. `textarea`, `<x-layout-cursor>`, `<x-layout-selection>`을 각각 `parentNode.removeChild`로 제거.

---

## 3. 공개 API 참조

### 3.1 `LayoutTextFrameElement`

| API | 타입 | 설명 |
|-----|------|------|
| `editableText` | `boolean` get/set | 텍스트 편집 모드를 활성화하거나 비활성화한다. `true` 설정 시 `TextEditController`가 생성되고, `false` 설정 시 제거된다. |
| `editController` | `TextEditController \| null` get | 현재 연결된 `TextEditController` 인스턴스를 반환한다. 텍스트 편집 모드가 꺼져 있으면 `null`이다. |
| `model` | `TextFrameEngine \| null` get | 단락에 연결된 `TextFrameEngine` 모델을 반환한다. |
| `render()` | `void` | 단락을 다시 렌더링한다. 편집 중이면 `editController.postRender()`를 자동으로 호출한다. 렌더링 완료 후 항상 `render-complete` 커스텀 이벤트를 디스패치하여 배치/오버플로우 통계를 전달한다. 오버플로우 발생 시에는 `render-error` 커스텀 이벤트도 디스패치한다. 오버플로우 시 하단 8px 빨간 inset shadow로 시각적 표시를 적용한다. |

### 3.2 `TextEditController`

| API | 타입 | 설명 |
|-----|------|------|
| `cursorOffset` | `number` get | 현재 커서 위치를 소스 텍스트 오프셋(0-based, `\n` 포함)으로 반환한다. |
| `selection` | `SelectionRange \| null` get | 현재 선택 영역을 반환한다. 선택이 없으면 `null`이다. |
| `currentStyle` | `CurrentStyle` get | 현재 커서/선택 위치에서 유효한 `TextStyle`과 `ParagraphStyle`을 반환한다. **엔진이 단일 소스** — `TextFrameEngine.getEffectiveStyleAt(offset)`(커서) 또는 `getCommonStyleInRange(start, end)`(선택)으로 조회하고 `effectiveParagraphStyle`을 문단 스타일로 사용한다. selection이 있으면 영역 내 공통 필드만 반환하며(상이한 필드는 생략), selection이 없으면 커서 위치의 최종 스타일을 반환한다. |
| `computeSelectionCommonStyle(start, end)` | `CurrentStyle` | `[start, end)` 범위 내 공통 스타일을 반환한다. 엔진의 `getCommonStyleInRange`에 위임한다. 외부에서도 직접 호출 가능하다. |
| `applyInlineStyle(style)` | `void` | 현재 선택 영역에 인라인 스타일(`Partial<TextInlineStyle>`)을 적용한다. 선택 영역이 없으면 무시. `runMap`을 갱신하고 `plainToInline`으로 `model.textContent`를 재구성한 뒤 재렌더링한다. |
| `toggleInlineStyle(field, value)` | `void` | 현재 선택 영역의 인라인 스타일 필드를 토글한다. 선택 영역 전체가 이미 해당 값이면 제거(기본 복귀), 아니면 적용한다. |
| `normalizeNow()` | `void` | 현재 런 맵을 문단 유효 텍스트 스타일 기준으로 정규화한다. 문단 기본과 모든 필드가 동일한 런은 해제하고 인접 동일 런을 병합한다. 텍스트 길이가 변하지 않으므로 커서/selection 오프셋은 불변. 포커스 획득/blur 시 자동 호출된다. |
| `focus()` | `void` | 숨겨진 `textarea`에 포커스를 주어 커서를 표시한다. |
| `blur()` | `void` | 숨겨진 `textarea`에서 포커스를 해제하여 커서를 숨긴다. |
| `setCursor(position: CursorPosition)` | `void` | 프로그래밍 방식으로 커서 위치를 설정한다. |
| `setSelection(range: SelectionRange)` | `void` | 프로그래밍 방식으로 선택 영역을 설정한다. |
| `getOffsetFromPoint(x: number, y: number)` | `number \| null` | 뷰포트 좌표(x, y)에서 가장 가까운 텍스트 위치의 소스 오프셋을 반환한다. 더블클릭 등 외부 이벤트에서 클릭 위치를 커서 오프셋으로 변환할 때 사용한다. 매핑할 수 없으면 `null`을 반환한다. |
| `postRender(fullRebuild?: boolean)` | `void` | 렌더링 이후 호출한다. 좌표 매퍼를 재구축하고 커서/선택 영역을 다시 배치한다. **호스트 프로그램은 편집 중인 단락에 영향을 주는 모든 렌더링 후에 이 메서드를 호출해야 한다.** `textFrame.render()`가 자동으로 호출한다. |
| `destroy()` | `void` | 모든 이벤트 리스너와 DOM 요소를 정리하고 컨트롤러를 제거한다. |

### 3.3 API 동작 상세

#### `postRender()`

`textFrame.render()` 내부에서 DOM 갱신 직후 호출된다. 다음 순서로 동작한다.

1. `this._mapper.rebuild()` — 오프셋 매핑을 새 DOM 기준으로 재구축.
2. `this._optimisticSpan = null` — 낙관적 span 참조 제거. 실제 렌더링된 span으로 대체된다.
3. 조합 중이 아닌 경우 `textarea.value`를 `model.textContent`로 동기화.
4. `_syncTextareaSelection()` — textarea의 선택 영역을 `_cursorModel` 상태에 맞춘다.
5. `_updateCursorPosition()` — 커서를 새 DOM 위치에 재배치. `getCursorPlacement(offset, preferLineEnd=true)`를 통해 커서 배치 정보(`sourceOffset`, `atEndOfChar`)를 얻는다. **배치 판정은 `TextFrameEngine.getCursorPlacement` 엔진 쿼리 단일 경로다** — 구 DOM 배치 맵(`_sourceToPlacement`/`_lineEndPlacements`, 매핑 구멍 채우기 패스 포함)은 엔진 쿼리 전환 완료 후 소거되었다(§3.5.1). `\n` 바로 다음 위치(새 라인 시작) 등 매핑이 없는 위치는 null을 반환해 line rect 폴백으로 처리된다. **phantom end placement**: trailing space 없이 끝나는 라인의 마지막 가시 문자 다음 offset(= 다음 라인 첫 글자 offset)은 엔진이 phantom end placement(이전 라인 마지막 가시 문자, `atEndOfChar: true`)로 반환하며, `preferLineEnd=true` 조회 시 우선 적용되어 커서가 라인 끝 문자의 오른쪽에 배치된다. bias가 `'start'`(다음 라인 시작 소속)이고 same-line 가드가 phantom placement의 이전 라인 참조를 검출하면 `preferLineEnd=false` 폴백으로 다음 라인 첫 글자의 왼쪽에 배치한다 (RULES §2.4 — bias가 소유권을 판정). `getCursorPlacement()`가 null을 반환하는 경우(빈 줄 시작, offset=0 등) line rect 또는 first column rect로 폴백한다. **height≈0 span(공백 문자) 처리**: `getCharRect(placement.sourceOffset)`의 `rect.height <= 1`이면 `useFallback=true`로 전환하여 `_resolveFallbackTop()`으로 커서 top을 결정한다. `_resolveFallbackTop`은 (1) 인접 가시 문자의 `rect.top`, (2) `getLineRect()`의 라인 div top, (3) span 자체 `rect.top`, (4) `getFirstColumnRect().top` 순서로 폴백한다. `rect.top - cursorHeight`를 사용하지 않는다 — 라인 끝 스페이스에서 위 라인으로 커서가 올라가는 버그를 방지.
6. `_updateSelection()` — 선택 영역을 새 DOM 위치에 재배치.
- 조합 중이면 `_applyCompositionUnderline()`로 조합 범위 span에 underline/breakline 장식(`_applyOptimisticDecorations` — 엔진 mm rect 규칙, 색상도 엔진과 동일 4단계 `firstNonEmpty` 체인) 적용. 조합이 종료된 직후면 `_clearCompositionUnderline()`로 임시 장식 div(`div[data-deco-key^="opt-"]`) 제거. CSS `text-decoration`은 사용하지 않는다 — 장식 div 기반이 엔진 mm rect 기하와 일치한다.
8. `_wasFocused`가 true면 `textarea.focus({ preventScroll: true })`로 포커스 복원. `preventScroll: true`로 스크롤 컨테이너의 좌상단 점프를 방지한다.

> **조합 중 인라인 스타일 유지**: 낙관적 조합 span(`_createOptimisticCompositionSpan`) 생성 시
> `genCharStyleFlat`이 치수/레이아웃 스타일만 반환하므로, 폰트·색상 계열 인라인 필드는
> `_applyOptimisticInlineOverrides()`로 별도 적용한다(런 오버라이드 → 문단 effective 순서 —
> `column.element.ts`의 `_applyInlineOverrides`와 동일 로직). 이것이 없으면 조합 중 텍스트가
> 문단 기본 스타일로 렌더링되어 **굵게/기울임/글자색/글꼴/글자 크기 인라인 주입이 조합 span에서
> 누락**된다. **underline/breakline 장식**도 조합 중에 적용된다 — `_applyOptimisticDecorations()`이
> 엔진 `_computeDecorations`와 동일 기하(mm rect)의 선 div를 span에 붙인다. 이때 장식은 반드시
> `textContent` 할당 **이후**에 적용해야 한다(할당이 자식 노드를 교체하므로). 조합이 종료되면
> flushRender가 엔진 렌더로 대체하므로 이후에는 엔진의 런 스타일/장식 rect가 그대로 표시된다.
> pending 스타일이 설정된 상태의 조합, 기존 장식 런 맨 뒤에서의 조합 모두 런 스타일 조회
> (`getStyleAtOffset`) 결과를 그대로 소비하므로 동일하게 반영된다.

> **타이핑 경계 bias 지연 확정 (`_pendingTypingBoundary` — 4aabf89)**: 라인 끝 경계(소프트 래핑
> 또는 실제 `\n`) 바로 앞에 글자를 입력하면 커서는 입력된 글자 **뒤(같은 라인)**에 그려져야
> 한다. 타이핑 커밋 시점(`_onInput`)의 매핑은 아직 이전(stale) 레이아웃이라 경계 착지 여부를
> 판정할 수 없으므로: (1) 타이핑 경로는 `_typingBoundaryBias(newOffset)`으로 **추정 bias**를
> 먼저 설정하고 `_pendingTypingBoundary = true`를 남긴다. (2) `postRender()`(신선한 레이아웃
> 확정 직후)가 플래그를 소비해 `getCursorPlacement(offset, true)`의 결과가
> `{offset−1, atEndOfChar: true}`(라인 끝 주차)이면 bias를 `'end'`로 **확정 승격**한다.
> blanket `'start'`를 쓰면 same-line 가드가 phantom placement를 폐기해 커서만 다음 라인에
> 그려지는 1프레임 플래시(키 입력당 1회)가 발생한다. 이 플래그는 bias 머신의 예외가 아니라
> **시점 계약**(stale 지오메트리로는 소유권을 결정할 수 없다)의 구현이며, postRender 이외의
> 경로에서 소비/변형해선 안 된다. RULES §2.9-6(플래그 계약 문서화 의무)의 적용례.
> 검증: `scripts/verify-caret-parking.mjs` 37항목 중 타이핑 경계 시나리오.

#### `setCursor()`

`_cursorModel.offset`을 주어진 `textOffset`로 설정하고 `_updateCursorPosition()`을 호출한다. 그러나 커서를 시각적으로 표시하려면 별도로 `focus()`를 호출해야 한다.

```ts
controller.setCursor({ textOffset: 5 });
controller.focus(); // 커서가 보임
```

#### `setSelection()`

`_cursorModel.selection`을 주어진 `SelectionRange`로 설정하고 `_updateSelection()`을 호출한다. 선택 영역을 시각적으로 표시하려면 `focus()`를 별도로 호출해야 한다.

```ts
controller.setSelection(SelectionRange.fromOffsets(0, 10));
controller.focus();
```

#### `currentStyle`

커서 위치에서 유효한 `TextStyle`과 `ParagraphStyle`을 반환한다. **엔진이 단일 소스** — 컨트롤러는 `TextFrameEngine`에 위임한다:

1. selection이 있으면 `engine.getCommonStyleInRange(start, end)`으로 영역 내 공통 필드만 조회.
2. selection이 없으면 `engine.getEffectiveStyleAt(cursorOffset)`으로 커서 위치의 effective 스타일 조회.
3. 문단 스타일은 `engine.effectiveParagraphStyle`에서 가져온다.

엔진은 `_textContent`에서 구축한 소스 런 인덱스(`_styleRuns`)로 이진 탐색 조회한다. 오프셋 공간은 `\n`을 포함한 평문 기준이며 textarea/`RunMap`과 동일하다. `layoutText()`와 무관하므로 레이아웃 전에도 동작한다.

```ts
const { textStyle, paragraphStyle } = controller.currentStyle;
// textStyle.fontSize, textStyle.fontWeight, textStyle.color, ...
// paragraphStyle.textAlign, paragraphStyle.lineGap, ...
```

모델이 없거나 텍스트 편집 모드가 비활성화된 경우 빈 객체(`{ textStyle: {}, paragraphStyle: {} }`)를 반환한다.

#### `focus()` / `blur()`

- `focus()`: `this._textarea.focus({ preventScroll: true })`를 호출한다. `preventScroll: true` 옵션으로 브라우저의 기본 스크롤-인토-뷰 동작을 억제하여, 포커스 시 스크롤 컨테이너가 textarea 위치(textFrame shadow root의 1x1 투명 요소)로 강제 스크롤되어 좌상단으로 점프하는 부작용을 방지한다. 커서/선택의 시각적 위치는 `_updateCursorPosition()`과 `_updateSelection()`이 별도로 관리하므로 포커스 자체의 스크롤은 불필요하다. 포커스를 받으면 `_onFocus()` 콜백이 실행되고, 선택 영역이 없을 때만 커서를 보이게 한다.
- `blur()`: `this._textarea.blur()`를 호출한다. 포커스를 잃으면 `_onBlur()` 콜백이 실행되고, 진행 중인 IME 조합이 있으면 완료 처리한 뒤 커서를 숨긴다.

### 3.4 `TextEditCoordinateMapper`

`TextEditController` 내부에서 사용하는 좌표 매핑 객체이다.

소스 오프셋은 `textContent` 기반 0-indexed 위치이며 `\n`과 공백을 포함한다. 렌더링에서 생략된 leading/trailing space와 `\n`은 span이 생성되지 않지만 `data-source-offset`이 연속된 가시 문자에 부여되므로 소스 오프셋 기반으로 span을 직접 찾을 수 있다.

**plainText 규약 (중요)**: 첫 텍스트 편집 후 `TextFrameEngine.textContent`는 `plainToInline` 결과인 **배열**(`(string | TextInlineData)[]`)이 된다. 따라서 오프셋 기반 문자 판정(`\n` 스킵, 라인 끝 검사, 커서 매핑 등)은 반드시 `model.plainText`를 사용해야 하며, `textContent[i] === '\n'` 같은 문자열 인덱싱은 배열에서 항상 실패한다. `plainText`는 `textContent`가 배열이면 런 content를 이어붙인 평문을 캐시하여 반환한다(`TextFrameEngine.plainText` — `textContent`/`data` setter에서 캐시 무효화). 이 규약을 위반하면 `\n` 스킵이 전부 무시되어, 단(column)을 넘어갈수록 커서/선택 영역/타이핑 주입 오프셋이 실제 소스 오프셋보다 작아지는 누적 드리프트(블록당 −1)가 발생한다.

**좌표계 메모**: textFrame의 shadow root 자식 요소(cursor/selection)의 `top`/`left`는 textFrame local coordinate(transform: scale 적용 전 픽셀)를 기대하지만 `getBoundingClientRect()`는 transform 적용 후 viewport 픽셀을 반환한다. `getCharRect`/`getTextRange`/`getFirstColumnRect`가 반환하는 top/left/width/height는 모두 `EditManager.scale`로 나누어 local coordinate로 변환한다.

| API | 타입 | 설명 |
|-----|------|------|
| `rebuild()` | `void` | 렌더링된 DOM을 기준으로 오프셋 매핑을 다시 구축한다. `postRender()`가 호출한다. |
| `getCursorPlacement(sourceOffset, preferLineEnd?)` | `CursorPlacement \| null` | 주어진 소스 오프셋에 커서를 표시할 위치를 반환한다. 가시 문자와 중간 스페이스(단어 사이)는 `{ sourceOffset, atEndOfChar: false }`로 설정되어 커서가 문자/스페이스 앞(왼쪽)에 배치된다. 라인 마지막 trailing space와 endOfBlock은 이전 가시 문자를 `atEndOfChar: true`로 참조하여 커서가 스페이스 뒤(이전 가시 문자의 오른쪽)에 배치된다. 생략된 leading space와 `\n` 다음 위치는 null을 반환하여 line rect 폴백으로 처리된다. `preferLineEnd=true`면 `_lineEndPlacements`를 우선 조회하여 라인 끝 문자의 오른쪽에 배치한다 (trailing space 없이 끝나는 라인에서 다음 라인 첫 글자 offset과 충돌할 때 사용). |
| `getCharOffsetFromPoint(x, y)` | `CursorPosition \| null` | 뷰포트 좌표(x, y) 위치의 문자에 해당하는 소스 오프셋을 반환한다. y 범위에 있는 컬럼들 중 x에 가장 가까운 컬럼을 찾고, 해당 컬럼에서 y에 가장 가까운 라인 div를 찾은 후, 그 라인의 span들 중 x에 가장 가까운 span을 선택한다. **라인 소속 판별은 DOM 조상 귀속**(span → part div → line div, `_getLineDivOfSpan`)을 사용한다 — 하단 앵커(bottom anchor) 때문에 큰 폰트 span의 top은 라인 top과 다르므로 rect 기반(top/bottom/y-중점) 매칭은 특정 크기의 span을 누락한다. 빈 라인(span이 없는 경우)이면 라인 시작 오프셋을 반환한다. |
| `getNearestOffsetFromPoint(x, y)` | `CursorPosition \| null` | `getCharOffsetFromPoint`와 동일하다. |
| `getCharRect(sourceOffset)` | `DOMRect \| null` | 주어진 소스 오프셋에 해당하는 문자 span의 위치를 단락 로컬 좌표로 반환한다. |
| `getFirstColumnRect()` | `{ top, left, fontSize } \| null` | 첫 번째 컬럼의 첫 번째 라인 div의 단락 로컬 rect와 폰트 크기를 반환한다. 빈 단락에서 커서를 배치할 때 사용한다. |
| `getLineInfoBySourceOffset(sourceOffset)` | `{ columnIndex, lineIndex } \| null` | 소스 오프셋이 속한 라인의 컬럼 인덱스와 라인 인덱스를 반환한다. 빈 줄(\\n 위치)도 해당 라인으로 반환한다. |
| `getLineStartSourceOffset(columnIndex, lineIndex)` | `number \| null` | 주어진 컬럼/라인 인덱스의 시작 source 오프셋을 반환한다. |
| `getLineRect(columnIndex, lineIndex)` | `{ top, left, width, height } \| null` | 주어진 컬럼/라인 인덱스에 해당하는 line div의 단락 로컬 rect를 반환한다. 빈 줄도 line div가 존재하므로 rect를 반환한다. |
| `totalLineCount` | `number` | 전체 라인 수(모든 컬럼 합)를 반환한다. |
| `getTextRange(start, end)` | `Rect[]` | `start`부터 `end`까지(끝 제외)의 선택 사각형 배열을 단락 로컬 좌표로 반환한다. **top 기준으로 행을 그룹핑**한다 — 같은 라인 내 크기가 다른 런은 하단 앵커로 top이 달라 분리된 rect가 되어 각 크기의 실제 영역이 하이라이트된다. 인접 라인 간 top 우연 일치는 불가능하다(라인 간격 lineHeight > 침범 깊이). |
| `getTextContent(start, end)` | `string` | `start`부터 `end`까지(끝 제외)의 소스 텍스트를 반환한다. span의 `innerText`를 읽고 블록 사이의 `\n`을 복원한다. |
| `findVisualLineBounds(sourceOffset)` | `{ start, end } \| null` | 소스 오프셋이 속한 시각적 라인의 시작/끝 오프셋을 반환한다. `Home`/`End` 키 처리에 사용한다. |
| `getSpanByOffset(sourceOffset)` | `HTMLSpanElement \| null` | 주어진 소스 오프셋에 해당하는 문자 `span` 요소를 반환한다. `[data-source-offset]` 속성으로 검색하며 임시 span은 제외한다. |

### 3.5 타입

```ts
/** 커서 배치 정보: 특정 source offset에 커서를 표시할 위치를 나타낸다. */
interface CursorPlacement {
  /** 커서가 참조할 가시 문자의 source offset */
  sourceOffset: number;
  /** true면 커서를 문자의 우측 끝에 배치, false면 좌측에 배치 */
  atEndOfChar: boolean;
}

type CursorPosition = {
  textOffset: number;  // 0-based offset in source text (including \n)
};

class SelectionRange {
  readonly anchor: CursorPosition;  // where selection started
  readonly focus: CursorPosition;   // where selection ended

  static fromOffsets(anchor: number, focus: number): SelectionRange;

  normalized(): { start: CursorPosition; end: CursorPosition };  // always start ≤ end
}

type CurrentStyle = {
  textStyle: TextStyle;        // 커서 위치의 유효한 글자 스타일
  paragraphStyle: ParagraphStyle;  // 커서 위치의 유효한 문단 스타일
};
```

### 3.5.1 엔진 쿼리 경로 전환 완료 (구 `useEngineCoordinateQueries` — 소거됨)

`TextEditCoordinateMapper`는 TEXT_ENGINE.md §28 (구 TEXT_ENGINE.md §28 (구 CANVAS_RENDERING.md 단계 0))에서 도입한 기능 플래그
`useEngineCoordinateQueries`(정적 프로퍼티)로 `getCharRect()`/`getCursorPlacement()`의
동작 경로를 전환했다(기본값 `false` → 2026-09-15 `true` 전환 → 2026-09-16 **플래그
소거**). 전환 완료 후 런타임 토글 사용례가 전수 확인상 0건이었으므로(감사 후보 C),
플래그와 DOM 레거시 배치 맵(`_sourceToPlacement`/`_lineEndPlacements`) 및 placement
walk는 제거되었다 — `getCharRect()`/`getCursorPlacement()`는
`TextFrameEngine` 엔진 쿼리 단일 경로다.

| API | 현재 경로 |
|----|---------------------------|
| `getCharRect()` | `TextFrameEngine.getCharRect()` 엔진 쿼리 기반. 엔진이 mm 단위로 직접 계산한 결과를 `ppm`으로 변환하여 반환. DOM 의존성 없음. |
| `getCursorPlacement()` | `TextFrameEngine.getCursorPlacement()` 엔진 쿼리 기반 (phantom end 계약 — §6). DOM 배치 맵은 제거됨. |
| `getOffsetFromPoint()`/`getNearestOffsetFromPoint()` | **엔진 히트테스트 단일 경로** — 인터랙션 레이어 상시 활성(2026-09-16 상시화 소거)으로 렌더 모드 무관히 엔진 `getOffsetFromPoint`를 소비한다. 구 DOM span 순회 경로는 소거됨. |
| `getTextRange()` | 엔진 `getSelectionRects` 단일 경로 (DOM span 순회 제거). |
| `getTextContent()` | `model.plainText` 슬라이스 단일 소스 (span은 배치 산출물일 뿐 텍스트 소스가 아님). |

- **제거된 것**: `useEngineCoordinateQueries` 플래그, `_sourceToPlacement`/`_lineEndPlacements`
  배치 맵, `_rebuildMappings`의 placement walk(각 라인 parts 순회 — rebuild 비용
  O(parts) → O(lines) 감소), `sourceOffsetFallback`/`_stripSpaces` 헬퍼.
- **레이어 상시화 소거(2026-09-16 후속)로 추가 제거**: 매퍼 DOM span 순회
  히트테스트/선택 rect 경로, `_getLineDivOfSpan`/`_getColumnSpans`/`_findColumnIndexByOffset`
  헬퍼, 컨트롤러 `_getSourceOffsetFromEvent` span 직독 + `retargetInteractionLayer()`,
  `interactionLayer` 토글(세터는 no-op 호환성 유지 — 레이어는 항상 활성).
- **유지된 것**: `_lineRanges`(엔진 `cursorLineRanges`의 story 절대 변환 캐시 —
  라인 소속 판정의 단일 소스), `_spanCache`+`getSpanByOffset`(optimistic span 앵커
  조회 전용 — 히트테스트 아님), `getLineRect`/`getFirstColumnRect`(커서 폴백 rect
  — dom 모드 라인 div 기준).
- **mapper의 남은 책임**: 라인 경계 캐시(`_rebuildMappings` — 엔진 ranges의
  +contentFrom 변환) + optimistic span 앵커용 span 조회. 배치 판정·히트테스트·선택
  rect는 엔진이 단일 소유한다.

- `anchor`는 선택이 시작된 위치, `focus`는 선택이 끝난 위치이다.
- 역방향 드래그(아래에서 위로)라면 `anchor.textOffset > focus.textOffset`이 될 수 있다.
- 문서 순서대로 정렬된 범위가 필요하면 `normalized()`를 사용한다.

#### `CurrentStyle` 상세

`currentStyle` 게터는 커서 위치에서 유효한 스타일을 계산한다. 계산 순서:

1. **단락 수준 스타일 + 상속 스타일 병합**: `model.textStyle`의 각 필드와 `model.inheritStyle`의 같은 필드를 `??` 연산자로 병합한다. 단락 자체 스타일이 우선하고, 없으면 상속값을 사용한다.
2. **런 스타일 찾기**: 컨트롤러가 보유한 `runMap`(`src/edit/run-map.ts`)에서 `getStyleAtOffset(runMap, cursorOffset)`으로 커서가 속한 런의 `TextInlineStyle`을 찾는다. `runMap`은 `model.textContent`(`string | (string \| TextInlineData)[]`)에서 `inlineToPlain()`으로 분해한 평문 오프셋 ↔ 런 매핑이다.
3. **런 스타일로 오버라이드**: `TextInlineStyle`의 정의된 필드(`fontFamily`, `fontSize`, `fontWeight`, `fontStyle`, `color`, `letterSpacing`, `widthRatio`, `spaceRatio`)만 기본 스타일 위에 오버라이드한다. `undefined`인 필드는 무시한다. 인라인 런은 정렬(`textAlign`)을 오버라이드하지 않는다.

```ts
// 사용 예시
const controller = textFrame.editController!;
const { textStyle, paragraphStyle } = controller.currentStyle;

console.log(textStyle.fontSize);     // 커서 위치의 글자 크기 (mm)
console.log(textStyle.fontWeight);   // 커서 위치의 폰트 굵기
console.log(textStyle.color);        // 커서 위치의 글자 색상
console.log(paragraphStyle.textAlign); // 커서 위치의 정렬 방식
```

스타일 우선순위 (높은 것부터):

```
TextInlineStyle (런 단위 오버라이드)
  ↓ undefined 필드는 무시
TextStyle / ParagraphStyle (단락 수준)
  ↓ undefined 필드는 무시
InheritStyle (부모에서 상속)
  ↓
기본값 (DEFAULT_FONT_SIZE 등)
```

---

## 3.6 `EditManager` — 문서 단위 편집 관리자

`EditManager`는 문서 전체의 편집 상태를 중앙에서 관리하는 **per-document 인스턴스**이다. `ColorRegistry`, `FontLoader`와 달리 싱글톤이 아니며, 각 `LayoutPageElement`가 자체 `EditManager`를 소유한다.

### 3.6.1 역할

- **텍스트 편집 모드 활성화 관리**: `textEditMode`와 3단계 필터(`editableTextRoles`, `editableTextFrameIds`, `editableTextFrameIds`), 그리고 `editableRootId`를 통해 문서 전체에서 어떤 단락을 편집 가능하게 할지 중앙에서 제어한다.
- **편집 잠금 상속**: 조상 frame 중 하나라도 `lock`이면 해당 frame 내부의 모든 textFrame는 텍스트 편집 불가이다.
- **포커스 관리**: 한 번에 하나의 단락만 포커스를 가진다. 포커스가 B 단락으로 이동하면 A 단락의 선택 영역이 자동으로 해제된다.
- **이벤트 시스템**: `focusChange`, `textChange`, `styleChange`, `cursorMove`, `selectionStart`, `selectionEnd` 이벤트를 외부 편집 UI에 전달한다.
- **상태 조회**: 현재 포커스된 단락, 커서 위치, 선택 영역, 스타일을 조회할 수 있다.
- **Selection 객체 조회**: DOM `Selection` API처럼 현재 `SelectionRange` 객체를 직접 조회할 수 있다.

### 3.6.2 API 참조

| API | 타입 | 설명 |
|-----|------|------|
| `getInstance()` | — | 미제공 — per-document 인스턴스는 `LayoutPageElement.editManager`로 접근 |
| `focusedTextFrame` | `LayoutTextFrameElement \| null` get | 현재 포커스된 단락 요소. 없으면 `null`. |
| `focusedController` | `TextEditController \| null` get | 현재 포커스된 편집 컨트롤러. 없으면 `null`. |
| `cursorOffset` | `number \| null` get | 현재 커서 위치. 포커스된 단락이 없으면 `null`. |
| `selection` | `SelectionRange \| null` get | 현재 선택 영역. 선택이 없거나 포커스된 단락이 없으면 `null`. DOM `Selection` API와 유사하게 현재 selection 객체를 직접 조회. |
| `currentStyle` | `CurrentStyle \| null` get | 현재 커서 위치의 유효 스타일. 포커스된 단락이 없으면 `null`. |
| `applyInlineStyle(style)` | `void` | 포커스된 단락의 현재 선택 영역에 인라인 스타일(`Partial<TextInlineStyle>`)을 적용한다. 선택 영역이 없거나 포커스된 단락이 없으면 무시. |
| `toggleInlineStyle(field, value)` | `void` | 포커스된 단락의 현재 선택 영역에서 인라인 스타일 필드를 토글한다. 선택 영역 전체가 이미 해당 값이면 제거, 아니면 적용. |
| `applyTextStyle(textPatch?, paragraphPatch?)` | `boolean` | 텍스트/문단 스타일 주입의 단일 진입점. 편집 상태에 따라 주입 대상을 판별한다: (1) 포커스 + selection → 선택 범위 인라인 주입, (2) 포커스 + 커서가 런 안 → 해당 런만 업데이트, (3) 포커스 + 커서가 런 밖 → textFrame 스타일 수정 + 명시 필드 전체 캐스케이드, (4) 포커스 없이 textFrame/textFrame-frame(selected) → 대상 textFrame 스타일 + 전체 캐스케이드. 문단 전용 필드(textAlign, lineGap, lineGapMode, verticalAlign, spaceBefore, spaceAfter, leftIndent, rightIndent, firstLineIndent, hangingPunctuation, wordWrap)는 항상 textFrame(또는 커서 블록)로 라우팅. 처리 후 런 맵 정규화 + 커서/selection 보존. |
| `controllers` | `Set<TextEditController>` get | 등록된 모든 편집 컨트롤러. |
| `focusTextFrame(target, options?)` | `boolean` | 단락 요소 또는 ID로 포커스를 설정한다. 텍스트 편집 모드가 아니면 자동 활성화. `options.cursorOffset`으로 커서 위치, `options.selection`으로 선택 영역을 지정할 수 있다. 성공 시 `true`, 실패 시 `false`. |
| `blurTextFrame(target?)` | `boolean` | 단락 요소, ID, 또는 생략으로 포커스를 해제한다. 생략하면 현재 포커스된 단락을 blur. 성공 시 `true`, 실패 시 `false`. |
| `addEventListener(type, listener)` | `void` | 이벤트 리스너를 등록한다. |
| `removeEventListener(type, listener)` | `void` | 이벤트 리스너를 제거한다. |
| `textEditMode` | `boolean` get/set | 전역 텍스트 편집 모드 토글. `false`이면 모든 단락의 편집을 비활성화하고 포커스를 해제한다. |
| `editableTextRoles` | `ReadonlySet<FrameRole> \| null` get | 부모 상자의 `role` 필터. `null`이면 역할 필터가 없다. |
| `setEditableTextRoles(roles)` | `void` | `FrameRole[] \| null`을 받아 `editableTextRoles` 필터를 설정한다. `null`이면 역할 필터를 해제한다. |
| `editableTextFrameIds` | `ReadonlySet<string> \| null` get | 부모 상자의 `id` 필터. `null`이면 상자 ID 필터가 없다. |
| `setEditableTextFrameIds(ids)` | `void` | `string[] \| null`을 받아 `editableTextFrameIds` 필터를 설정한다. `null`이면 상자 ID 필터를 해제한다. |
| `editableTextFrameIds` | `ReadonlySet<string> \| null` get | 단락 자체의 `id` 필터. `null`이면 단락 ID 필터가 없다. |
| `setEditableTextFrameIds(ids)` | `void` | `string[] \| null`을 받아 `editableTextFrameIds` 필터를 설정한다. `null`이면 단락 ID 필터를 해제한다. |
| `addEditableTextFrame(id)` | `void` | 개별 단락 ID를 `editableTextFrameIds` 필터에 추가한다. |
| `removeEditableTextFrame(id)` | `void` | 개별 단락 ID를 `editableTextFrameIds` 필터에서 제거한다. |
| `isTextFrameEditable(textFrame)` | `boolean` | 3단계 AND 필터와 lock/Root 제한을 적용해 단락이 편집 가능한지 판정한다. `textEditMode`가 `false`이면 `false`를 반환한다. 조상 frame 중 하나라도 lock이면 `false`를 반환한다. `editableRootId`가 지정된 경우 Root 외부 단락은 `false`를 반환한다. 세 필터가 모두 `null`이면 Root 내부의 모든 단락이 편집 가능하다. 그 외에는 `editableTextRoles`로 부모 상자 역할, `editableTextFrameIds`로 부모 상자 ID, `editableTextFrameIds`로 단락 ID를 각각 검사한다. |
| `deactivateAll()` | `void` | `textEditMode`를 `false`로 설정한 뒤, 모든 단락의 텍스트 편집 모드를 비활성화한다. |
| `setEditableRootId(id)` | `void` | 편집 루트 frame ID를 설정한다. `null`이면 문서 전체. 지정 시 해당 frame 내부 textFrame만 편집 가능하며, layout/text 모드 모두에 공유 적용된다. |
| `editableRootId` | `string \| null` get | 현재 편집 루트 frame ID |

### 3.6.3 이벤트 시스템

| 이벤트 | 발생 시점 | `EditManagerEvent` 필드 |
|--------|----------|------------------------|
| `focusChange` | 포커스가 다른 단락으로 이동할 때 | `textFrame`, `controller`, `previousTextFrame`, `previousController` |
| `textChange` | 텍스트 내용이 변경될 때 (입력, 삭제, 붙여넣기, 줄바꿈) | `textFrame`, `controller` |
| `styleChange` | 커서 위치/선택 영역이 변경되어 유효 스타일이 달라질 때. **`style` 페이로드에 현재 유효 스타일이 담긴다** — selection이 없으면 커서 위치의 최종 스타일, selection이 있으면 영역 내 공통 필드만 (상이한 필드는 생략) | `textFrame`, `controller`, `style` |
| `cursorMove` | 커서 위치가 변경될 때. 키보드 연속 입력 시 모든 KeyDown과 마지막 KeyUp에 발생 | `textFrame`, `controller` |
| `selectionStart` | 텍스트 선택이 생성될 때 (드래그 시작, 더블클릭, Ctrl+A, triple-click) | `textFrame`, `controller` |
| `selectionEnd` | 텍스트 선택이 확정/제거될 때 (드래그 종료, 더블클릭, Ctrl+A, triple-click, ESC 해제). 드래그 종료 시 `styleChange`도 함께 발생 | `textFrame`, `controller` |

#### `styleChange` 이벤트의 `style` 페이로드

`styleChange`는 유효 스타일이 실제로 변경되었을 때만 발생하며, 이벤트 객체의 `style` 필드로 현재 스타일을 즉시 조회할 수 있다 (호스트가 별도로 `manager.currentStyle`을 읽을 필요 없음).

```ts
manager.addEventListener('styleChange', (e) => {
  const { textStyle, paragraphStyle } = e.style;
  // 툴바 상태 갱신에 그대로 사용
});

manager.addEventListener('cursorMove', (e) => {
  // cursorMove에는 style 페이로드가 없다 — 필요하면 manager.currentStyle 조회
});
```

**스타일 계산 규칙**:

| 상태 | 반환 값 |
|------|---------|
| selection 없음 (커서만) | 커서 위치의 **최종 스타일** — 상속값 + 문단 스타일 + 커서가 속한 런의 `TextInlineStyle`을 병합 |
| selection 있음 | 영역 내 모든 오프셋의 유효 스타일을 비교해 **공통 필드만**. 영역 내에 상이한 값이 있는 필드는 생략 (`undefined` 처리와 동일) |

selection 공통값 판정은 인라인 가능 필드(`color`, `fontFamily`, `fontWeight`, `fontStyle`, `fontSize`, `letterSpacing`, `widthRatio`, `spaceRatio`)에 대해 수행된다. `paragraphStyle`은 selection이 있어도 문단 단위 속성이므로 항상 현재 문단의 유효값을 반환한다.

```ts
type EditManagerEventType =
  | 'focusChange'
  | 'textChange'
  | 'styleChange'
  | 'cursorMove'
  | 'selectionStart'
  | 'selectionEnd';

interface EditManagerEvent {
  type: EditManagerEventType;
  textFrame: LayoutTextFrameElement;
  controller: TextEditController;
  previousTextFrame?: LayoutTextFrameElement | null;
  previousController?: TextEditController | null;
  style?: CurrentStyle;  // styleChange 이벤트에서만
}

type EditManagerEventListener = (event: EditManagerEvent) => void;
```

### 3.6.4 텍스트 편집 모드 활성화 API 상세

`EditManager`는 레이아웃 편집 모드와 유사한 방식으로 텍스트 편집 활성화를 중앙에서 관리한다. 단, 실제 입력 처리(IME, 커서, 선택, 키보드)는 여전히 단락에 종속된 `TextEditController`가 담당한다.

#### `setEditableRootId(id)` / `editableRootId`

```ts
// 특정 frame 내부 단락만 텍스트 편집 가능
manager.setEditableRootId('article-1');
manager.textEditMode = true;
// → article-1 내부의 textFrame만 editableText = true
// → article-1 외부의 textFrame는 편집 불가

// 제한 해제
manager.setEditableRootId(null);
```

| 매개변수 | 타입 | 설명 |
|----------|------|------|
| `id` | `string \| null` | 편집 루트로 지정할 frame ID. `null`이면 문서 전체 |

`setEditableRootId`는 레이아웃 편집 모드와 텍스트 편집 모드 모두에 동시에 적용된다. 값이 변경되면 활성화된 모드의 frame/textFrame 상태를 갱신한다.

#### `textEditMode`

전역 텍스트 편집 모드 스위치이다.

- `true`로 설정하면 `_applyEditableTextToAllTextFrames()`가 호출되어 조건에 맞는 단락의 `editableText`가 `true`로 설정된다.
- `false`로 설정하면 포커스를 해제하고, 모든 단락의 `editableText`를 `false`로 설정한다.
- 현재 포커스된 단락이 비활성화 대상이면 `blurTextFrame()`로 포커스를 먼저 해제한다.
- **기본적으로 모든 단락이 허용된다.** `textEditMode`만 켜고 세 필터(`editableTextRoles`, `editableTextFrameIds`, `editableTextFrameIds`)를 모두 `null`로 두면, lock과 `editableRootId` 제한만 적용된 채 문서 전체(또는 Root 내부)의 단락이 편집 가능하다. 편집을 막으려면 `textEditMode`를 `false`로 설정해야 한다.

```ts
const manager = layoutDocEl.editManager;
manager.textEditMode = true;  // 조건에 맞는 단락만 편집 가능
manager.textEditMode = false; // 모든 단락 비활성화 + 포커스 해제
```

#### `setEditableTextRoles(roles)` / `editableTextRoles`

부모 상자의 `role`(`FrameRole`)로 편집 가능 단락을 제한한다. 예를 들어 본문(`'body'`)과 캡션(`'caption'`) 영역만 편집 가능하게 할 수 있다.

```ts
manager.setEditableTextRoles(['body', 'caption']);
console.log(manager.editableTextRoles); // ReadonlySet { 'body', 'caption' }

manager.setEditableTextRoles(null); // 역할 필터 해제
```

#### `setEditableTextFrameIds(ids)` / `editableTextFrameIds`

부모 상자의 `id`로 편집 가능 단락을 제한한다. 특정 기사 상자나 광고 상자 안의 단락만 편집 가능하게 할 때 사용한다.

```ts
manager.setEditableTextFrameIds(['article-1', 'article-2']);
console.log(manager.editableTextFrameIds); // ReadonlySet { 'article-1', 'article-2' }

manager.setEditableTextFrameIds(null); // 상자 ID 필터 해제
```

#### `setEditableTextFrameIds(ids)` / `editableTextFrameIds`

단락의 `id`로 직접 편집 가능 집합을 제한한다. 가장 세밀한 필터이다.

```ts
manager.setEditableTextFrameIds(['p-1', 'p-2', 'p-3']);
console.log(manager.editableTextFrameIds); // ReadonlySet { 'p-1', 'p-2', 'p-3' }

manager.setEditableTextFrameIds(null); // 단락 ID 필터 해제
```

#### `addEditableTextFrame(id)` / `removeEditableTextFrame(id)`

`editableTextFrameIds`에 개별 단락 ID를 추가하거나 제거한다. ID 기반 필터가 `null`이면 `addEditableTextFrame(id)` 호출 시 자동으로 새 집합이 생성된다.

```ts
manager.addEditableTextFrame('p-new');    // editableTextFrameIds에 추가
manager.removeEditableTextFrame('p-old'); // editableTextFrameIds에서 제거
```

#### `isTextFrameEditable(textFrame)`

세 단계 AND 필터와 lock/Root 제한을 적용해 단락이 현재 편집 가능한지 판정한다.

**반환 규칙:**

1. `textEditMode === false`이면 `false`.
2. 조상 frame 중 하나라도 `lock`이면 `false`.
3. `editableRootId`가 지정된 경우, 단락이 Root frame 내부의 자손이어야 한다. Root frame 자체는 textFrame가 아니므로 판별 대상이 아니다.
4. `editableTextRoles`, `editableTextFrameIds`, `editableTextFrameIds`가 모두 `null`이면, Root 제한과 lock 제한을 제외한 모든 단락이 편집 가능하다 (모두 허용 규칙).
5. 각 필터가 `null`이 아니면 해당 조건을 AND로 검사:
   - `editableTextRoles`: 단락의 부모 상자 `role`이 집합에 포함되어야 한다.
   - `editableTextFrameIds`: 단락의 부모 상자 `id`가 집합에 포함되어야 한다.
   - `editableTextFrameIds`: 단락의 `id`가 집합에 포함되어야 한다.

```ts
const textFrame = document.getElementById('p-1') as LayoutTextFrameElement;
if (manager.isTextFrameEditable(textFrame)) {
  manager.focusTextFrame(textFrame);
}
```

#### `_applyEditableTextToAllTextFrames()`

`textEditMode`나 필터가 변경될 때 내부적으로 호출된다. 문서의 모든 `x-layout-text-frame`를 순회하며 `isTextFrameEditable(textFrame)` 결과에 따라 `textFrame.editableText`를 갱신한다. 이 메서드는 직접 호출할 필요는 없지만, 호스트 프로그램이 동적으로 단락을 추가한 뒤에는 `textEditMode`를 다시 할당하거나 `_applyEditableTextToAllTextFrames()`를 호출해 새 단락에 필터를 적용해야 한다.

### 3.6.5 포커스 이동 메커니즘

포커스가 B 단락으로 이동할 때의 내부 처리 순서:

```
1. 사용자가 B 단락 클릭 → controllerB.focus() → textarea.focus()
2. 브라우저가 A 단락의 textarea에서 blur 발생
   → controllerA._onBlur() (시각적 상태만 업데이트, _releaseFocus 호출 안 함)
3. B 단락의 textarea에 focus 발생
   → controllerB._onFocus() → EditManager._requestFocus(controllerB)
 4. _requestFocus 내부:
    a. 범위-증명 신선화 가드: B가 스레드 프레임이고 StoryEngine이 B를
       범위-증명 스킵으로 DOM 동기를 건너뛴 상태면
       engine.ensureThreadtextFramesFresh({B.id})로 동기 + B.flushRender()
       (§포커스 진입의 단일 관문 — 아래 참조)
   b. previousController = controllerA
   c. controllerA._clearSelection() ← A 단락의 selection 해제!
   d. controllerA._blurInternal() → textarea.blur() + _releaseFocus(controllerA)
   e. _clearFrameSelectionForTextFrame(previousTextFrame) ← A 부모 frame의 selected 제거
   f. _selectFrameForTextFrame(newTextFrame) ← B 부모 frame를 단일 selected로 설정
   g. _focusedController = controllerB
   h. focusChange + layoutSelectionChange 이벤트 발생
```

`_onBlur`에서 `_releaseFocus`를 호출하지 않는 이유: `controllerB.focus()`를 호출하면 브라우저가 `controllerA`의 textarea blur를 먼저 처리하고, 그 후 `controllerB`의 textarea focus를 처리한다. 만약 `_onBlur`에서 `_releaseFocus`를 호출하면, `_requestFocus`가 호출될 때 `_focusedController`가 이미 null이 되어 `previousController`를 잡지 못한다.

#### 범위-증명 신선화 가드 — 포커스 진입의 단일 관문

StoryEngine의 범위-증명 스킵(§ TEXT_ENGINE 스레딩 — 편집 위치보다 앞쪽 slice를 갖는 프레임의 재배치 생략)은 step-1에서 clean 프레임의 참조를 `TextFrameEngine.refreshStoryReference(storyContent)`로 신선화한다 (A-6 근본 해소) — 스킵 프레임은 **현재 story 참조를 소유**하며, 구 story 참조를 보유한 채 편집 소스가 되면 writeback이 구 내용으로 `stories[].content`를 덮어쓰는 롤백 결함이 발생한다(재현 경로: 1→2→3페이지 순편집 후 2페이지 재편집 → 3페이지 편집 소실; IME 커밋·경계 backspace 스위트) — 신선화로 이 결함이 상태 자체에서 소멸한다. `refreshStoryReference`는 참조 키 없는 직접 유도 메모(`_plainTextCache`·`_styleRuns`)만 무효화하고 `_dirty`·`_layoutCache`는 불변이라 step-2 스킵 판정이 그대로 성립한다.

남는 위험은 **DOM 렌더·textarea/runMap 동기의 스킵**이다 — 배치를 스킵한 프레임은 span diff·postRender 동기도 건너뛰므로, 편집 진입 전 DOM 컨트롤러를 신 모델에 동기해야 한다. 방어는 `EditManager._requestFocus`에서 수행한다 — 포커스 진입의 모든 경로(텍스트 클릭/더블클릭/`focusTextFrame()`/테이블 키보드/커서 이관)가 `textarea focus → _onFocus → _requestFocus`로 수렴하므로 이 관문 하나로 전 경로가 방어된다. 가드는 `engine.ensureThreadtextFramesFresh({textFrame.id})`로 동기가 필요하면(`StoryEngine.hasStaleSkippedtextFrames` — 참조가 아닌 **동기 스킵** 기록) 체인 전체 재배치 + 대상 프레임 커밋 후 `textFrame.flushRender()`로 textarea/runMap을 신 모델에 동기화한다. 검증: `scripts/verify-threading-browser.mjs` [10] (역방향 편집 — 상류 재편집 후 하류 편집 보존), `scripts/verify-story-reference-refresh.mjs` (30항목 — 참조 소멸/스킵 판정 유지/writeback 롤백 방어).

#### 포커스 시 부모 frame 레이아웃 선택

텍스트 편집 포커스가 들어온 textFrame의 부모 `<x-layout-frame>`는 레이아웃 선택(`selected` 속성) 상태가 된다. 이는 시각적 하이라이트(빨간색 외곽선)를 표시함과 동시에, 실제 레이아웃 선택 상태로 관리된다.

| 동작 | 부모 frame 상태 | `_selectedLayouts` |
|------|--------------|---------------------|
| textFrame 포커스 | `selected` 설정 (기존 선택 해제, 단일 선택) | `[parentFrame]` |
| 다른 textFrame로 포커스 이동 | 이전 부모 frame `selected` 해제 → 새 부모 frame `selected` 설정 | `[newParentFrame]` |
| `blurTextFrame()` | 부모 frame `selected` 유지 (`_clearFrameSelectionForTextFrame`는 no-op) | `[parentFrame]` (유지) |
| `textEditMode = false` | 포커스 해제되지만 부모 frame `selected` 유지 (`_lastFocusedFrame`로 보존) | `[parentFrame]` (유지) |
| 비 textFrame 요소(이미지 등) 클릭 | 포커스 해제(`blurTextFrame()`) 후 클릭한 frame 선택 | `[clickedFrame]` |
| textFrame DOM에서 제거 | `destroy()` → `_unregister` → 부모 frame `selected` 해제 | `[]` |

**ctrl+클릭으로 다른 textFrame 포커스 이동 시**: `_selectFrameForTextFrame`가 기존 선택을 모두 해제하고 새 부모 frame만 단일 선택으로 설정한다. 텍스트 편집 모드에서는 멀티선택을 허용하지 않으므로, ctrl+클릭을 해도 포커스 이동 + 단일 선택만 발생한다.

**레이아웃 편집 모드로 전환 시**: 텍스트 편집으로 설정된 `selected`는 유지된다. `layoutEditMode = true`는 `clearLayoutSelection()`을 호출하지 않으므로, 사용자는 텍스트 편집 중이던 frame가 그대로 레이아웃 선택된 상태로 레이아웃 편집을 이어갈 수 있다. `editableLayout = false` 설정도 `_unregisterLayout()`을 호출하지 않으므로 선택이 유지된다.

**포커스 상실 시 선택 유지**: 포커스가 다른 단락으로 이동하지 않고 blur되는 경우(예: 툴바 클릭), `_lastFocusedFrame`를 통해 부모 frame의 선택이 유지된다. `_clearFrameSelectionForTextFrame`은 의도적으로 no-op으로 구현되어 있어, 포커스 해제만으로는 선택이 해제되지 않는다.

**비 textFrame 요소 클릭 시 포커스 해제**: 텍스트 편집 중 이미지 frame 등 비 textFrame 요소를 클릭하면, `LayoutSelectionController._onClick`이 `event.stopPropagation()`으로 textarea blur 이벤트 전파를 차단한다. 이 경우 브라우저가 textarea에서 포커스를 제거하더라도 `_onBlur` 핸들러가 동작하지 않아 `EditManager._focusedController`가 갱신되지 않는 문제가 있다. 이를 해결하기 위해 `_onClick`은 `stopPropagation()` 전에 현재 포커스된 textFrame의 부모 frame와 클릭한 frame가 다른 경우 `manager.blurTextFrame()`를 명시적으로 호출하여 `_focusedController`를 정리한다.

**레이아웃 편집 모드에서 텍스트 편집 모드로 전환 시** (`textEditMode = true`): `_reduceSelectionToSingleForTextMode()`가 호출되어 다음 규칙이 적용된다.

1. 현재 `_selectedLayouts` 중 `contentType === 'text-frame'`인 frame(직접 textFrame 자식을 가진 frame)들을 후보로 삼는다.
2. 후보들 중 중첩 관계의 하위 frame를 제외하고 가장 상위 frame 1개만 `selected`로 유지한다.
3. 유지된 frame의 첫 번째 textFrame 자식으로 텍스트 편집 포커스를 이동한다.
4. 후보가 없으면 모든 레이아웃 선택을 해제한다.

예시:
- `selectedLayouts = [frameA(textFrame), frameB(image), frameC(textFrame)]`이고 frameA, frameC가 독립적이면 → frameA(첫 번째)만 유지, frameB·frameC `selected` 해제, frameA의 textFrame로 포커스.
- `selectedLayouts = [parentFrame(group, 하위에 frameA·frameB), frameA(textFrame)]`이면 → parentFrame는 textFrame 자식이 없으므로 후보 아님, frameA만 유지.
- `selectedLayouts = [frameA(image)]`이면 → 후보 없음, 모든 선택 해제.

### 3.6.6 `focusTextFrame()` / `blurTextFrame()` 동작 상세

#### `focusTextFrame(target, options?)`

단락 요소 또는 ID로 포커스를 설정한다. `TextEditController`를 직접 다룰 필요 없이 `EditManager` 레벨에서 포커스를 제어할 수 있다.

**시그니처:**

```ts
focusTextFrame(
  target: LayoutTextFrameElement | string,
  options?: { cursorOffset?: number; selection?: SelectionRange },
): boolean
```

**매개변수:**

| 매개변수 | 타입 | 설명 |
|----------|------|------|
| `target` | `LayoutTextFrameElement \| string` | 포커스를 설정할 단락 요소 또는 단락 요소의 ID |
| `options.cursorOffset` | `number` | (선택) 포커스 후 커서를 배치할 소스 텍스트 오프셋. 생략하면 커서 위치를 변경하지 않는다 |
| `options.selection` | `SelectionRange` | (선택) 포커스 후 설정할 선택 영역. `cursorOffset`보다 우선한다 |

**반환값:** `true` — 포커스 설정 성공, `false` — 단락을 찾을 수 없거나 컨트롤러가 등록되지 않음

**동작 순서:**

1. `target`이 문자열이면 `document.getElementById()`로 요소를 찾고 `localName === 'x-layout-text-frame'`인지 확인한다.
2. `target`이 `LayoutTextFrameElement`이면 그대로 사용한다.
3. `options.selection`과 `options.cursorOffset`이 모두 생략된 경우, 대상이 스레드 내 빈 후속 프레임(`threadtextFrameCoverage === null`)이면 `resolveThreadFocusTarget`으로 체인 내 텍스트가 표시 중인 마지막 앞선 프레임의 끝(`cov.end`, 전체가 비어 있으면 스레드 head의 `0`)으로 포커스와 커서를 리다이렉트한다(숨겨진 프레임 제외). 대상 면이 가상화로 분리(parked)되어 있으면 호스트 `ensureTextFrameMounted` 계약으로 그 면을 마운트한 뒤 포커스·커서를 이동한다 — Tab 후보 필터(`_isEmptyTrailingThreadFrame`)는 무부작용 경로(`materialize: false`)를 유지한다.
4. 단락이 텍스트 편집 모드가 아니면 `editableText = true`로 설정하여 `TextEditController`를 생성한다.
5. 등록된 컨트롤러 중 해당 단락의 컨트롤러를 찾는다.
6. `controller.focus()`로 textarea에 포커스를 준다. 포커스가 `_onFocus → _requestFocus`로 전달되며, `_requestFocus`의 범위-증명 신선화 가드(§3.6.5)가 스레드 프레임을 신선화한다.
7. `options.selection`이 있으면 `controller.setSelection(selection)`을 호출한다. `setSelection`은 내부적으로 커서 위치를 `focus.textOffset`으로 이동시킨다.
8. `options.selection`이 없고 `options.cursorOffset`이 있으면 `controller.setCursor({ textOffset: cursorOffset })`을 호출한다.

**선택 영역과 커서 위치의 우선순위:**

`selection`과 `cursorOffset`을 모두 지정하면 `selection`이 우선한다. `setSelection()`이 내부적으로 `_cursorModel.offset`을 `focus.textOffset`으로 설정하므로 `cursorOffset` 값은 무시된다.

**`focusChange` 이벤트:** `controller.focus()`가 트리거하는 브라우저 포커스 변경을 통해 `EditManager._requestFocus()`가 호출되고, 이 과정에서 `focusChange` 이벤트가 발생한다.

#### `blurTextFrame(target?)`

단락 요소, ID, 또는 생략으로 포커스를 해제한다.

**시그니처:**

```ts
blurTextFrame(target?: LayoutTextFrameElement | string): boolean
```

**매개변수:**

| 매개변수 | 타입 | 설명 |
|----------|------|------|
| `target` | `LayoutTextFrameElement \| string \| undefined` | 포커스를 해제할 단락 요소, 단락 요소의 ID, 또는 생략 |

**반환값:** `true` — 포커스 해제 성공, `false` — 포커스된 단락이 없거나 지정한 단락이 현재 포커스된 단락이 아님

**동작 순서:**

- `target`을 생략하면 현재 포커스된 컨트롤러의 `_blurInternal()`을 호출한다.
- `target`을 지정하면 현재 포커스된 단락과 일치하는 경우에만 blur한다. 다른 단락이면 `false`를 반환한다.
- `_blurInternal()`은 textarea에서 포커스를 해제하고, 커서를 숨기고, `_releaseFocus()`를 호출하여 `focusChange` 이벤트를 발생시킨다.

### 3.6.7 사용 예시

```ts
import {
  EditManager,
  SelectionRange,
  LayoutTextFrameElement,
} from 'layout-element';

const manager = layoutDocEl.editManager;

// 텍스트 편집 모드 활성화 + 필터 적용
manager.setEditableTextRoles(['body', 'caption']);
manager.setEditableTextFrameIds(['article-1']);
manager.setEditableRootId('root-frame');
manager.textEditMode = true; // 위 역할/상자 ID/루트 조건을 만족하는 단락만 editableText = true

// 이벤트 리스너 등록
manager.addEventListener('focusChange', (e) => {
  console.log('포커스 이동:', e.previousTextFrame?.id, '→', e.textFrame.id);
  // 편집 UI의 스타일 패널을 새 단락의 스타일로 갱신
  updateStylePanel(manager.currentStyle);
});

manager.addEventListener('textChange', (e) => {
  console.log('텍스트 변경:', e.textFrame.id);
  // undo/redo 스택에 변경 이력 추가
  pushUndoStack(e.textFrame, e.controller.cursorOffset);
});

manager.addEventListener('selectionStart', (e) => {
  console.log('선택 시작:', e.textFrame.id);
});

manager.addEventListener('selectionEnd', (e) => {
  console.log('선택 종료:', e.textFrame.id);
});

manager.addEventListener('cursorMove', (e) => {
  console.log('커서 이동:', e.controller.cursorOffset);
  // 커서 위치 기반 UI 업데이트 (줄/열 표시, 스크롤 동기화 등)
});

// 상태 조회
const focusedP = manager.focusedTextFrame;
const cursor = manager.cursorOffset;
const selection = manager.selection;
const style = manager.currentStyle;

// 포커스 제어
manager.focusTextFrame('textFrame-1');                          // ID로 포커스
manager.focusTextFrame('textFrame-1', { cursorOffset: 5 });    // ID + 커서 위치
manager.focusTextFrame('textFrame-1', {                          // ID + 선택 영역
  selection: SelectionRange.fromOffsets(3, 8),
});

const textFrame = document.querySelector('x-layout-text-frame') as LayoutTextFrameElement;
manager.focusTextFrame(textFrame);                               // 요소로 포커스
manager.focusTextFrame(textFrame, { cursorOffset: 12 });        // 요소 + 커서 위치

// 필터 세밀 조정
manager.addEditableTextFrame('textFrame-2');
manager.removeEditableTextFrame('textFrame-1');

// 포커스 해제
manager.blurTextFrame();                // 현재 포커스된 단락 blur
manager.blurTextFrame('textFrame-1');   // 특정 단락이 포커스 상태일 때만 blur
manager.blurTextFrame(textFrame);       // 요소로 지정

// 모든 텍스트 편집 모드 비활성화
manager.deactivateAll();
```

### 3.6.8 `EditManager`와 `TextEditController`의 관계

```mermaid
flowchart TD
    subgraph EM["EditManager (per-document)"]
        FC["_focusedController"]
        CS["_controllers (Set)"]
        LST["_listeners (Map)"]
        TEM["_textEditMode"]
        FIL["editableTextRoles/FrameIds/TextFrameIds"]
    end

    subgraph P1["TextFrame A"]
        EC1["TextEditController A"]
        TA1["textarea A"]
    end

    subgraph P2["TextFrame B"]
        EC2["TextEditController B"]
        TA2["textarea B"]
    end

    TEM -->|"_applyEditableTextToAllTextFrames()"| P1
    TEM -->|"_applyEditableTextToAllTextFrames()"| P2
    FIL -->|"isTextFrameEditable()"| P1
    FIL -->|"isTextFrameEditable()"| P2

    EC1 -->|"_register / _unregister"| CS
    EC2 -->|"_register / _unregister"| CS

    EC1 -->|"_onFocus → _requestFocus"| FC
    EC2 -->|"_onFocus → _requestFocus"| FC

    FC -->|"_clearSelection + _blurInternal"| EC1
    FC -->|"_notifyTextChange etc."| LST
    LST -->|이벤트 디스패치| HOST["호스트 프로그램"]
```

- `EditManager`가 `textEditMode`와 필터를 통해 어떤 단락을 편집 가능하게 할지 결정한다.
- `TextEditController`는 실제 입력 처리(IME, 커서, 선택, 키보드)를 담당하며 단락에 1:1로 소속된다.
- `TextEditController` 생성자에서 `EditManager._register(this)` 호출.
- `TextEditController.destroy()`에서 `EditManager._unregister(this)` 호출.
- `TextEditController._onFocus()`에서 `EditManager._requestFocus(this)` 호출.
- `TextEditController`의 텍스트/선택/스타일 변경 시 `EditManager._notify*()` 호출.
- `textFrame.editableText = true/false`는 하위 호환을 위해 그대로 동작하며, `EditManager._applyEditableTextToAllTextFrames()`도 이 setter를 호출한다.
- `EditManager`는 이벤트 리스너를 통해 호스트 프로그램에 변경을 알림.

---

## 4. 키보드 단축키

`TextEditController`는 다음 키보드 단축키를 처리한다. 대부분은 `_onKeydown()` 메서드에서 처리하며, 인쇄 가능한 문자 입력은 숨겨진 `textarea`의 `input` 이벤트로 처리한다.

> **소재 파일**: 커서 이동 분기(Arrow/Home/End)의 본체는 `src/edit/text-navigation.ts` 모듈 함수(`navigateArrowLeft`/`navigateArrowRight`/`navigateVertical`/`navigateHome`/`navigateEnd`)로 추출되어 있다. `_onKeydown()`은 dispatch 라우팅만 유지하며, 컨트롤러 상태는 `NavContext` 인터페이스로 주입된다 (bias 시맨틱은 RULES §2.4 — 위치 값의 소속 소유권).

| 키 | 보조키 | 동작 |
|---|--------|------|
| `ArrowLeft` | 없음 | 커서를 왼쪽으로 한 문자 이동. 시각적 라인 시작에서는 이전 라인 끝(End 착지 offset)으로 주차(bias 'end')하고, 다음 누름에서 이전 라인 마지막 글자로 교차한다 (ArrowRight의 라인 끝 2단계와 대칭). offset 0·스레드 프레임 첫 라인 시작에서는 제자리('start' 유지 — 이전 프레임 이관은 스레드 경계가 소유) |
| `ArrowLeft` | `Shift` | 선택 영역을 왼쪽으로 한 문자 확장 |
| `ArrowLeft` | `Ctrl`/`Cmd` | 이전 단어의 시작으로 이동 |
| `ArrowLeft` | `Shift`+`Ctrl`/`Cmd` | 선택 영역을 이전 단어의 시작까지 확장 |
| `ArrowRight` | 없음 | 커서를 오른쪽으로 한 문자 이동. 시각적 라인 끝에 도달하면 2단계로 멈추고(sticking→crossed), 세 번째 누름에서 다음 라인 시작으로 이동. 오버플로된 문단에서는 엔진 경계를 넘어 숨김 라인으로 이동하지 않는다 (§오버플로 라인 커서 클램프) |
| `ArrowRight` | `Shift` | 선택 영역을 오른쪽으로 한 문자 확장 |
| `ArrowRight` | `Ctrl`/`Cmd` | 다음 단어의 시작으로 이동 |
| `ArrowRight` | `Shift`+`Ctrl`/`Cmd` | 선택 영역을 다음 단어의 시작까지 확장 |
| `ArrowUp` | 없음 | 커서를 위 시각적 라인으로 이동. 라인 시작에서는 target 라인 시작으로, 라인 끝에서는 상대 위치를 유지하며 이동. **항상 바로 위 라인으로 이동이 보장**된다 — End 주차(라인 끝 착지) 상태에서는 출발 라인을 커서가 그려진 라인 기준으로 보정 판정하여 순환 이동을 방지 |
| `ArrowUp` | `Shift` | 선택 영역을 위 시각적 라인으로 확장 |
| `ArrowDown` | 없음 | 커서를 아래 시각적 라인으로 이동. 라인 시작에서는 target 라인 시작으로, 라인 끝에서는 상대 위치를 유지하며 이동. 아래 이동도 오버플로 경계를 넘지 않는다 (§오버플로 라인 커서 클램프). **항상 바로 아래 라인으로 이동이 보장**된다 — End 주차(라인 끝 착지) offset은 내부적으로 다음 라인 시작과 같은 값이므로 출발 라인을 커서가 그려진 라인 기준으로 보정 판정하여 2 라인 아래 이동을 방지 |
| `ArrowDown` | `Shift` | 선택 영역을 아래 시각적 라인으로 확장 |
| `Home` | 없음 | 현재 시각적 라인의 시작으로 이동. 이미 라인 시작에 있거나 직전 입력이 Home이면 제자리 (커서는 라인 시작에 그려짐) |
| `Home` | `Shift` | 선택 영역을 현재 시각적 라인의 시작까지 확장 |
| `End` | 없음 | 현재 시각적 라인의 끝으로 이동. 이미 라인 끝에 있거나 직전 입력이 End이면 제자리 (커서는 라인 끝에 그려짐) |
| `End` | `Shift` | 선택 영역을 현재 시각적 라인의 끝까지 확장 |
| `Backspace` | 없음 | 커서 앞 문자를 삭제. 선택 영역이 있으면 선택 영역을 삭제 |
| `Delete` | 없음 | 커서 뒤 문자를 삭제. 선택 영역이 있으면 선택 영역을 삭제 |
| `Enter` | 없음 | 줄바꿈(`\n`) 삽입. 선택 영역이 있으면 선택 영역을 대체 |
| `Tab` | 없음 | 다음 단락으로 포커스 이동 (`EditManager.navigateByTab(false)` 호출) |
| `Tab` | `Shift` | **Right Indent Tab**(`\t`) 삽입. 탭 이후 텍스트를 같은 라인의 파트 오른쪽 끝에 우측 정렬. 선택 영역이 있으면 대체. 상세는 §4.1.5 |
| `Escape` | 없음 | 활성 선택 영역이 있으면 `_clearSelection()`으로 선택 영역을 해제하고 `selectionEnd` 이벤트 발생. 선택 영역이 없으면 `blurTextFrame()`로 포커스를 해제한다. `textEditMode`는 유지되며, `stopPropagation()`으로 외부 핸들러(`use-editor-keyboard`)로의 전파를 차단한다 |
| `a` | `Ctrl` 또는 `Cmd` | 전체 선택 |
| `b` | `Ctrl` 또는 `Cmd` | 선택 영역에 굵게(`fontWeight: 700`) 토글 적용 |
| `i` | `Ctrl` 또는 `Cmd` | 선택 영역에 기울임(`fontStyle: 'italic'`) 토글 적용 |
| `.` (물리 키 `Period`) | `Ctrl`/`Cmd`+`Shift` | 선택 영역 글자 크기 **확대** (+`shortcutSteps.fontSize`, 기본 0.1mm, per-run 상대 증감) |
| `,` (물리 키 `Comma`) | `Ctrl`/`Cmd`+`Shift` | 선택 영역 글자 크기 **축소** (−`shortcutSteps.fontSize`, 하한 0.1mm) |
| `[` (물리 키 `BracketLeft`) | `Ctrl`/`Cmd`+`Alt`+`Shift` | 선택 영역 자간 **증가** (+`shortcutSteps.letterSpacing`, 기본 0.01em, per-run 상대 증감) |
| `]` (물리 키 `BracketRight`) | `Ctrl`/`Cmd`+`Alt`+`Shift` | 선택 영역 자간 **감소** (−`shortcutSteps.letterSpacing`) |
| `[` (물리 키 `BracketLeft`) | `Ctrl`/`Cmd`+`Alt` | 선택 영역 장평 **증가** (+`shortcutSteps.widthRatio`, 기본 0.01, per-run 상대 증감) |
| `]` (물리 키 `BracketRight`) | `Ctrl`/`Cmd`+`Alt` | 선택 영역 장평 **감소** (−`shortcutSteps.widthRatio`) |
| `,` (물리 키 `Comma`) | `Ctrl`/`Cmd`+`Alt`+`Shift` | 선택 영역 공백비율 **증가** (+`shortcutSteps.spaceRatio`, 기본 0.01em, per-run 상대 증감) |
| `.` (물리 키 `Period`) | `Ctrl`/`Cmd`+`Alt`+`Shift` | 선택 영역 공백비율 **감소** (−`shortcutSteps.spaceRatio`, 하한 0) |
| `c` | `Ctrl` 또는 `Cmd` | 선택 영역을 클립보드에 복사 |
| `x` | `Ctrl` 또는 `Cmd` | 선택 영역을 잘라내기(클립보드 복사 + 삭제) |
| `v` | `Ctrl` 또는 `Cmd` | 클립보드에서 평문 붙여넣기 |
| 인쇄 가능한 모든 문자 | 없음 | `textarea`의 `input` 이벤트를 통해 문자 삽입 |
| `Escape` | IME 조합 중 | 조합을 취소 |

`Ctrl`/`Cmd` 단축키는 `event.ctrlKey || event.metaKey` 조건으로 감지한다. `_onKeydown`에서 매칭되는 모든 단축키(ESC, Ctrl+A/C/X, 스타일 단축키)는 `event.preventDefault()`와 함께 `event.stopPropagation()`도 호출하여 `window` bubble 단계의 호스트 단축키 핸들러(`useEditorKeyboard`)로의 전파를 차단한다.

### 4.1 Tab / Shift+Tab: 단락 간 포커스 이동

텍스트 편집 모드에서 `Tab`과 `Shift+Tab`은 문서 내 모든 편집 가능한 단락 사이를 순환하며 포커스를 이동한다. 이 단축키는 `LayoutPageElement._onWindowKeyDown`이 `window`의 capture 단계에서 먼저 가로채며, `EditManager.navigateByTab(shiftKey)`를 호출한다. 호스트 프로그램은 동일한 공개 API를 프로그래밍 방식으로 호출할 수 있다.

> **편집 중 키 라우팅 (중요)**: 단락의 편집 textarea는 textFrame shadow DOM 내부에 있어 `document.activeElement`가 host(`x-layout-text-frame`)로 retarget된다. 따라서 `_onWindowKeyDown`의 `document.activeElement instanceof HTMLTextAreaElement` 검사만으로는 편집 중을 감지할 수 없다 — **`event.composedPath()[0]`이 textarea/input인지 추가 검사**하여 편집 중에는 이벤트를 textarea의 bubble 핸들러(`TextEditController._onKeydown`)로 넘긴다. 편집 중: `Shift+Tab` → 탭 문자 삽입(§4.1.5), `Tab` → `navigateByTab(false)` 호출(포커스 이동 유지). 편집 중이 아닐 때는 `navigateByTab(shiftKey)`이 양방향 모두 처리한다.

| 동작 | 키 | 결과 |
|------|-----|------|
| 다음 단락으로 포커스 이동 | `Tab` | 편집 가능한 단락 목록에서 현재 단락의 다음 항목에 포커스. 마지막 단락이면 첫 단락으로 순환. |
| 이전 단락으로 포커스 이동 | `Shift+Tab` | 편집 가능한 단락 목록에서 현재 단락의 이전 항목에 포커스. 첫 단락이면 마지막 단락으로 순환. |
| 포커스 없을 때 첫 단락 포커스 | `Tab` | `candidates` 목록의 첫 번째 단락에 포커스. |
| 포커스 없을 때 마지막 단락 포커스 | `Shift+Tab` | `candidates` 목록의 마지막 단락에 포커스. |

#### 4.1.1 순회 순서

편집 가능한 단락 목록은 다음 규칙으로 평탄화된다.

1. 문서 루트에서 시작해 자식 요소를 **pre-order DFS**로 순회한다.
2. 같은 깊이의 형제 요소는 **zIndex 오름차순**으로 정렬한다. zIndex가 같으면 DOM 자식 순서를 유지한다.
3. `<x-layout-frame>` 내부에 또 다른 `<x-layout-frame>`가 있으면 재귀적으로 먼저 탐색한다.
4. `<x-layout-table>` 내부의 단락은 표 셀 좌표(`gridRow` 오름차순, 같은 행 내에서는 `gridCol` 오름차순) 순서로 삽입된다.
5. 셀 안에는 각 셀에 포함된 첫 번째 단락(`frame.items`에서 `LayoutTextFrameElement`)을 먼저 추가한 뒤, 셀 안의 자식 frame를 재귀로 탐색한다.

따라서 순서는 "좌상단 → 우상단 → 좌하단 → 우하단"의 문서 흐름이며, 표 내부에서는 셀 좌표 순서대로 단락을 방문한다.

#### 4.1.2 표와의 경계

- 표 **마지막 셀**에서 `Tab`을 누르면, 다음 평탄화 후보가 표 외부에 있다면 그 단락으로 포커스를 이동한다. 표 내부에서는 순환하지 않는다.
- 표 **내부**에서 `Tab`/`Shift+Tab` 처리는 `TableKeyboardController.handleTab`을 통해 셀 좌표 순서로 동작한다. 이는 `EditManager.navigateByTab`의 전체 문서 평탄화와 일관성을 유지한다.

#### 4.1.3 제약 조건

- **삽입 모드**(`insertMode !== null`): `navigateByTab`은 아무 동작도 하지 않고 `false`를 반환한다.
- **레이아웃 편집 모드**(`textEditMode === false`, `layoutEditMode === true`): 단락이 아닌 선택 가능한 frame 목록을 순환한다. 이 문서에서는 텍스트 편집 모드의 동작을 다룬다.
- **외부 input/textarea/button/select 포커스**: `document.activeElement`가 `HTMLInputElement`, `HTMLTextAreaElement`, `HTMLButtonElement`, 또는 `HTMLSelectElement`인 경우(예: 호스트 프로그램의 툴바 입력창, 검색어 입력 필드, 버튼, 드롭다운), `_onWindowKeyDown`은 `navigateByTab`을 호출하지 않고 즉시 반환하여 외부 입력 요소의 기본 Tab 동작을 보존한다.

#### 4.1.4 프로그래밍 방식 호출

```ts
const manager = layoutDocEl.editManager;

// Tab과 동일
const handled = manager.navigateByTab(false);

// Shift+Tab과 동일
const handledReverse = manager.navigateByTab(true);
```

`navigateByTab(shiftKey: boolean): boolean`

- `shiftKey: false` — 순방향(Tab).
- `shiftKey: true` — 역방향(Shift+Tab).
- 반환값: 포커스 이동이 실제로 처리되면 `true`, 가드 조건(삽입 모드, 후보 없음)으로 중단되면 `false`.

### 4.1.5 Shift+Tab: Right Indent Tab 삽입 (편집 중)

텍스트 편집 포커스가 있는 단락에서 `Shift+Tab`을 누르면 포커스 이동 대신 **탭 문자(`\t`)를 삽입**한다. InDesign의 Right Indent Tab(Shift+Tab)과 동일한 기능으로, 주로 바이라인(기자명)을 기사 내용과 같은 라인의 오른쪽 끝에 배치할 때 사용한다.

```
기사 내용입니다    ─ 홍길동 기자
                 ↑ \t 이후 텍스트가 파트 오른쪽 끝에 우측 정렬
```

#### 동작 상세

1. `TextEditController._onKeydown`의 `case "Tab"`이 처리한다. `event.preventDefault()` + `stopPropagation()`으로 window capture 단계의 `navigateByTab`과 브라우저 기본 포커스 이동을 모두 차단한다.
2. 활성 선택 영역이 있으면 대체하고, 없으면 커서 위치에 삽입한다 (Enter 키와 동일한 패턴: `deleteTextFromInline` → `insertTextIntoInline`).
3. 삽입 후 `this._runMap = runMapFromContent(model.textContent)`으로 런 맵을 재추출한다 (RunMap은 `\t`를 일반 평문 문자로 취급하므로 추가 처리 불필요).
4. 커서는 삽입된 탭 바로 뒤(`insertAt + 1`)로 이동한다.
5. 일반 `Tab`(Shift 없음)은 편집 중에도 `navigateByTab(false)`을 호출하여 다음 단락 포커스 이동을 유지한다.

#### 레이아웃 의미론 (`TextFrameEngine`)

- **폭 0 마커**: `\t`는 모든 폭 계산 경로에서 0으로 취급된다 (`_charWidthMm`, `getCharWidths`, `genCharStyle`, `genCharStyleFlat`, `_layoutColumnsPass`, `_computeCharOffsets`). 폰트 글리프 폭을 조회하지 않는다.
- **배치**: 탭은 현재 파트에 그리디하게 배치된다 (폭 0이므로 항상 현재 파트에 들어간다). `cumulativeWidths`를 채우지 않으므로 이후 텍스트의 줄바꿈은 일반 규칙을 따른다.
- **탭 앞 커서 주차 (결함 G, 2026-10-03)**: 탭 문자 자체의 `charOffsets[tabIdx]`는 **우측 세그먼트 시작 위치(좌표 점프 마커)** 다 — 탭 앞 커서(offset = 탭 위치)가 그 값을 참조하면 **커서가 탭 뒤(우측 정렬 세그먼트 시작)에 그려진다** (사용자 보고 "우측밀기탭 앞에 커서가 위치하면 커서는 탭뒤에 그려진다"). 수정: `_computeCharOffsets`의 탭 브랜치가 좌측(탭 이전) 세그먼트의 누적 끝을 **`part.tabLeftEdge`**에 별도 기록하고, `getCharRect`의 탭 문자 주차 분기가 이 값을 소비해 **탭 이전 텍스트의 끝**(이전 글자 잉크 우측)에 커서 rect를 산출한다 (폭 0 — 커서는 이전 글자 잉크 우측에 주차). 이 rect는 **커서 주차 전용**이다 — print(charOffsets)는 탭의 우측 세그먼트 시작 계약을 그대로 유지 (인쇄 무영향, DOM span `data-char-offset` 무영향). 검증: 실측 탭 라인(자@158.13 → 탭@163.44 → 차@163.44) — 수정 전 탭 앞 커서 = 탭 위치(163.44mm — 탭 뒤 글자와 동지), 수정 후 탭 앞 커서 = 탭 이전 끝(161.4mm×ppm=610.0px) / 탭 뒤 = 617.7px — 구분 그려짐. `verify-virtualization.mjs` K10 (3항목).
- **정렬**: `_computeCharOffsets` 후처리에서 탭을 기준으로 파트를 좌/우 세그먼트로 분할한다. 탭 이전 글자는 좌측 정렬, 탭과 이후 글자는 `partWidth - Σ(postWidths)` 위치부터 우측 정렬. 문단 `textAlign`(justify/center 포함)은 탭이 있는 파트에서 무시된다.
- **오버랩 회피와의 상호작용**: 탭은 **현재 파트(자유 영역)의 오른쪽 끝**에 정렬된다. 이미지 오버랩으로 파트가 분할된 라인에서 탭은 컬럼 끝이 아니라 자유 영역의 끝을 기준으로 한다 — 오버랩 회피가 우선한다.
- **다중 탭**: 한 파트에 탭이 여러 개면 첫 번째 탭 기준으로 collapse된다 (InDesign은 후속 탭을 다음 라인으로 밀지만, v1은 collapse로 단순화 — 의도된 편차).
- **렌더링**: 탭은 `data-source-offset` diff 키를 유지하는 **0폭 + `visibility: hidden` span**으로 렌더링된다. span이 존재하므로 커서/선택/클릭 매핑(`TextEditCoordinateMapper`)이 오프셋 산술을 그대로 유지한다.
- **탭 영역 점선 가이드 (편집 모드 전용)**: `editableText`가 활성화된 단락에서 탭 span에 얇은 **점선 배경**이 표시되어 좌/우 텍스트 사이의 탭 영역을 시각적으로 드러낸다 (`_applyTabGuideStyle`). 갭 폭은 탭 앞쪽 마지막 가시 span의 **시각 우측 끝**(`data-char-offset + data-swidth × scaleX`)부터 탭 위치(`data-char-offset` = 우측 세그먼트 시작)까지이며, `width` 확장 + `transform: translateX(-갭폭)`으로 표현한다 — `data-char-offset`/`style.left`는 건드리지 않아 diff 시스템(positionChanged 판정)과 충돌하지 않는다. `scaleX`는 기준 span의 **per-span 장평**(`data-dim-key`에서 `widthRatio` 파싱 → `× 0.88`, dimKey에 없으면 문단 effective 장평)이다 — 장평이 런 단위 오버라이드 가능해져 문단 값 고정이면 오버라이드 런 옆에서 점선이 글자를 침범한다. 렌더링 함정 2가지: (1) 점선 색을 `currentColor`로 하면 `color: transparent`(글자 숨김)에 묻혀 점선도 투명해지므로 **fixed 색(#888)**을 쓴다. (2) `scale` 개별 프로퍼티(장평 스케일)를 **1로 리셋**한다 — 탭 span은 시각 글자가 없어 장평이 무의미하고 scale은 배경 폭을 압축해 갭을 다 덮지 못한다. 높이도 명시해야 한다(높이 0이면 배경이 안 보임). 점선은 라인 수직 중앙에 배치한다 — `backgroundPosition: calc(50% - 밴드절반)`. 비편집 모드로 전환 시 잔존 인라인 스타일을 원복하여 0폭+hidden으로 복귀한다. 인쇄(printPostData)에는 영향이 없다.
- **IME 조합은 항상 엔진 렌더 경로**: `_onCompositionUpdate`는 매 음절 `model.textContent`를 갱신한 뒤 **`_debouncedRender()`(rAF 프레임당 1회 병합)로 조합 중 텍스트를 실제 엔진 렌더에 반영**한다. 조합 중에 optimistic span을 쓰지 않는 이유: span 밀어내기(`_shiftFollowingSpans`)는 라인 폭 경계를 모르는 DOM 사이드채널이라 라인 끝 근처 조합 시 span을 파트/컬럼 폭 밖으로 밀어낸다 — `overflow: hidden` 컬럼에서 가려질 뿐 데이터상 라인 밖 배치가 되고, 걸침표 ON 컬럼(`overflow: visible`)에서는 눈에 보인다. 엔진 경로는 wrap·금칙·걸침·정렬을 매 프레임 정확히 계산하므로 조합 중에도 다음 라인으로 랩된다. 프레임 비용은 영문 타이핑과 동일 수준이다 — `_debouncedRender()`가 프레임당 1회로 병합하므로 음절당 다중 렌더가 발생하지 않는다. 탭 라인/우측·중앙 정렬도 동일 엔진 경로를 쓴다.
  - **조합 중 커서 폴백**: 커서 offset이 조합 텍스트 끝을 가리키며, mapper가 rAF 커밋 직후 재구축되기 전(또는 stale) 상태에서 placement가 없으면 `_isComposing && _compositionStartOffset > 0` 분기가 커서를 배치한다 — 커서가 조합 텍스트가 표시될 지점에 머무른다. 폴백은 2단계다: (1) **조합이 시작 위치보다 성장했으면** (`offset > _compositionStartOffset`) 커버리지 끝(`contentFrom + visibleChars`, 로컬 `visibleChars`)의 phantom end 주차(마지막 visible 글자 우측, atEndOfChar)로 배치 — 라인 끝에서 연속 조합으로 조합 문자열이 프레임 visible 커버리지를 넘어 성장하는 동안 커서가 조합 시작 위치로 역주행하지 않고 텍스트 흐름 끝에 유지된다 (virtualization 데모 실측: 라인 끝 조합 28키 — 수정 전 키22부터 커서가 조합 시작 위치 504.1px로 역주행·고정, 수정 후 라인 끝 주차 642.5px 유지; 커밋 시 체인 재배치 + 프레임 이관이 커서를 넘어간 텍스트 쪽으로 정착). (2) 성장하지 않았으면(조합 시작 직후·취소 직후) 기존과 같이 조합 시작 위치의 placement(phantom end 우선)로 배치한다. 엔진 `getCursorPlacement`는 커버리지 밖 offset에 null을 반환하는 시맨틱을 유지한다 — 미배치 텍스트의 위치는 엔진의 지식 밖이며, 라인 끝 주차 폴백은 컨트롤러 폴백 레이어가 소유한다.
- **일반 타이핑 optimistic span (잔존 경로)**: 단일 글자 영문 입력은 여전히 `_optimisticSpanUpdate`로 커밋 전 1프레임 피드백을 제공한다. 탭 라인/우측·중앙 정렬에서는 생성하지 않는다 — `_shiftFollowingSpans`/`_computeTempSpanLeft`는 좌측 정렬 가정(오른쪽 밀어내기)으로 설계되어 방향이 반전되기 때문. 라인 끝 밀어남은 다음 rAF 커밋(flushRender)이 즉시 확정하므로 지연이 없다.
- **인쇄**: `buildTextFramePrintPostData`는 `\t`를 출력에서 제외한다 (좌표는 charOffsets 기반으로 그대로 유지).
- **붙여넣기**: 클립보드에서 붙여넣은 텍스트의 `\t`도 Right Indent Tab으로 동작한다 (의도된 동작).

#### 검증

- `scripts/verify-right-indent-tab.mjs` (Node, 엔진 32항목): 파트 보존, 우측 정렬 수식, justify 비분산, 다중 탭 collapse, trailing tab, 폭 0, printPostData 제외, 오버랩 파트 내 정렬, 멀티컬럼.
- `scripts/verify-right-indent-tab-browser.mjs` (브라우저 E2E 10항목): Shift+Tab 키 삽입, DOM span 0폭/hidden, 커서 위치, textarea 동기화.

### 4.1.6 텍스트 스타일 단축키 — 토글과 per-run 상대 증감

텍스트 편집 중 동작하는 스타일 단축키. `TextEditController._tryHandleTextStyleShortcut`이 처리한다. 토글 계열(B/I/U/X/O)은 **selection 있음 → 선택 범위 런 즉시 토글**, **selection 없음(커서 상태) → pending style 토글** (§ 4.1.7)로 갈린다. 증감 계열(크기/자간/장평/공백비율)도 **selection 있음 → 선택 범위 per-run 상대 증감**, **커서 상태 → pending style 증감**으로 갈린다 — InDesign의 타이핑 속성(typing attributes) 증감과 동일 개념으로, 삽입점 이후 입력될 텍스트의 값을 움직인다 (Adobe 공식 문서: "Position the insertion point in text, or select text").

| 기능 | 키 (물리 키 `event.code` 기준) | 동작 |
|------|------|------|
| 볼드 토글 | `Ctrl/⌘+B` | selection 있음: `_toggleInlineStyle("fontWeight", 700)`. 선택 영역 전체가 700이면 **문단 기본으로 복귀**(런의 `fontWeight` 필드 제거 → `normalizeRunMap`이 런 언랩/병합), 아니면 700 주입. 문단 기본이 600(타이틀)이면 600↔700로 동작. **커서 상태: pending 토글** (아래 참조) |
| 이탤릭 토글 | `Ctrl/⌘+I` | selection 있음: `_toggleInlineStyle("fontStyle", "italic")`. 볼드와 동일한 이진 토글. 해제 = `'normal'` 주입이 아니라 **필드 제거**. **커서 상태: pending 토글** |
| 밑줄 토글 | `Ctrl/⌘+U` | selection 있음: `_toggleInlineStyle("underline", true)` — 이진 토글, 선 좌표는 엔진 mm rect 단일 소스(§ 23, TEXT_ENGINE.md). **커서 상태: pending 토글** |
| 취소선 토글 | `Ctrl/⌘+Shift+X` | selection 있음: `_toggleInlineStyle("breakline", true)`. 밑줄과 동일한 이진 토글. **커서 상태: pending 토글**. 주의: 컷 단축키 분기가 `Ctrl+Shift+X`를 소비하지 않도록 `Ctrl+X`(Shift 없음)만 컷으로 라우팅한다 |
| 외곽선 토글 | `Ctrl/⌘+Shift+O` | selection 있음: `_toggleInlineStyle("outline", SHORTCUT_OUTLINE_THICKNESS)` (0.02em). 선택 영역 전체가 같은 두께면 런의 `outline` 필드 제거(문단 기본 복귀), 아니면 주입. UI 툴바의 `OUTLINE_TOGGLE_THICKNESS`와 동일 값. **커서 상태: pending 토글** |
| 글자 크기 ± | `Ctrl/⌘+Shift+.` 확대 / `Ctrl/⌘+Shift+,` 축소 | selection 있음: **per-run 상대 증감** ±`shortcutSteps.fontSize`. 하한 0.1mm (`SHORTCUT_MIN_FONT_SIZE`) — 엔진 폭 계산이 음수가 되는 것을 방지. **커서 상태: pending 증감** (`_adjustPendingMetric`) |
| 자간 ± | `Ctrl/⌘+Alt+Shift+[` 증가 / `Ctrl/⌘+Alt+Shift+]` 감소 | selection 있음: per-run 상대 증감 ±`shortcutSteps.letterSpacing`. **커서 상태: pending 증감** |
| 장평 ± | `Ctrl/⌘+Alt+[` 증가 / `Ctrl/⌘+Alt+]` 감소 | selection 있음: per-run 상대 증감 ±`shortcutSteps.widthRatio`. `scale: ${widthRatio × 0.88} 1` 렌더링에 그대로 반영. **커서 상태: pending 증감** |
| 공백비율 ± | `Ctrl/⌘+Alt+Shift+,` 증가 / `Ctrl/⌘+Alt+Shift+.` 감소 | selection 있음: per-run 상대 증감 ±`shortcutSteps.spaceRatio`. 하한 0 (`SHORTCUT_MIN_SPACE_RATIO`). **커서 상태: pending 증감** |

#### 커서 상태 pending 토글 (§ 4.1.7 연동)

selection 없는 커서 상태에서 토글 단축키(B/I/U/X/O)를 누르면 기존 런/문단은 **전혀 변경되지 않고** pending style만 토글된다 (`TextEditController._togglePendingInlineStyle`, 공개 API `EditManager.togglePendingInlineStyle`):

1. **판정 기준**: `pendingNextStyle ?? pendingBaseStyle`의 해당 필드값. pending이 없으면 커서 삽입점 유효 스타일(`currentStyle.textStyle`)을 기저로 시드한다.
2. **토글 ON**: 기저 필드값이 토글 값과 다르면 pending에 필드를 주입 (`{ ...기저, [field]: 토글값 }`).
3. **토글 OFF**: pending의 필드값이 토글 값과 동일하면 pending에서 필드를 제거한다. 남은 필드가 없으면 pending 전체 해제. **예외 — pending이 아예 없고 삽입점 유효 스타일이 이미 ON이면 pending을 만들지 않는다** ("pending 없음 = 이후 입력이 유효 스타일 따름"이 이미 OFF를 의미할 수 없으므로, 제거 대상이 없다).
4. **발화**: `styleChange` 이벤트만 발화한다 (textChange 없음 — 기존 텍스트가 변하지 않기 때문). `_dispatch`가 페이로드에 `pendingStyle`(현재 `pendingNextStyle`)을 채운다 — 호스트 툴바(`use-editor-selection-style`)는 `event.pendingStyle`이 정의된 styleChange를 **pending 표시 갱신**으로 채택한다 (일반 styleChange의 pending 유지 로직을 우회하는 예외 경로).
5. **기존 런 무변경**: 토글은 런 맵을 건드리지 않으므로 `model.textContent`가 변하지 않는다 — pending 해제 계약(커서 이동/selection 형성 시 해제)은 § 4.1.7과 동일하게 적용된다.

#### 커서 상태 pending 증감 (§ 4.1.7 연동, InDesign 타이핑 속성)

selection 없는 커서 상태에서 증감 단축키(크기/자간/장평/공백비율)를 누르면 기존 런/문단은 **전혀 변경되지 않고** pending style을 증감한다 (`TextEditController._adjustPendingMetric`, 공개 API `EditManager.adjustPendingMetric`):

1. **기저**: `pendingNextStyle ?? pendingBaseStyle`(삽입점 유효 스타일). 커서 삽입점은 값이 하나뿐이므로 상대 증감이 pending의 절대값 시드 모델과 정확히 호환된다 — pending이 이미 있으면 현재 pending 값을 이어 증감한다.
2. **계산**: `(기저 필드값 ?? 0) + delta`를 1e-9 정밀도로 반올림하고, selection 경로와 동일한 하한(`SHORTCUT_MIN_FONT_SIZE`, `SHORTCUT_MIN_SPACE_RATIO`)으로 클램프해 pending을 재설정한다. `delta`는 selection 경로와 동일하게 `EditManager.shortcutSteps`에서 온다 — 호스트(layout-ui)가 `useShortcutMetricSteps`로 UnitContext(업체 단위 설정) 기반 스텝을 주입하므로, pending 증감도 단축키 1회당 **표시 단위 1**씩 움직인다 (Q 업체 1Q, U 업체 1U).
3. **왕복은 값 보존**: 증감 왕복으로 값이 유효 스타일과 동일해져도 pending 필드를 **제거하지 않는다** (토글과 다른 규약) — 상대 증감의 연속성이 원칙이며, pending 해제는 커서 이동/명시적 `setPendingNextStyle(undefined)`만 수행한다.
4. **발화**: 토글과 동일 — `styleChange`만 발화, `pendingStyle` 페이로드로 호스트 툴바 반영.

#### 동작 상세

1. **물리 키 판별**: 브래킷·콤마·피리오드 계열은 `event.code`(`BracketLeft`/`BracketRight`/`Comma`/`Period`)로 판별한다. Shift/Alt 조합에서 `event.key`가 레이아웃 의존 문자로 변하기 때문이다 (`Shift+.` → `">"`, macOS `⌥+[` → `"‘"`). Chrome DevTools의 `Cmd+Option+[` 탭 전환과 동일한 관례. 문자 키(b/i)는 기존 a/c/x와 동일하게 `event.key`로 판별한다.
2. **per-run 상대 증감 (옵션 B)**: `adjustStyleInRange(runMap, start, end, textFrameEffectiveTextStyle, field, adjust)`가 선택 범위 안의 **각 런의 현재값**(런 오버라이드가 없으면 문단 effective 값)을 `adjust` 콜백에 전달하고, run별 결과값을 주입한다. 혼합 선택(5.0mm run과 4.0mm run이 섞인 선택)에서도 런 간 **상대 차이가 보존**된다 — `applyStyleToRange`의 균일 절대값 주입과의 차이점.
3. **부동소수점 정규화**: `adjust` 콜백이 결과값을 1e-9 정밀도로 반올림한다. 연타 시 `4.0999999...` 같은 오차가 누적되어 `normalizeRunMap`의 문단 기본값 비교(정확 비교)와 `_computeLayoutInputHash`가 어긋나는 것을 방지한다. 호스트가 비십진 스텝(1U = 0.03125em, 0.5pt)을 주입해도 왕복이 안정적이다.
4. **런 언랩 정리**: 주입 후 `normalizeRunMap`으로 문단 effective와 동일해진 필드를 제거한다 — 문단 기본 자간 −0.1에서 10회 감소 후 다시 10회 증가하면 run이 자동으로 언랩되어 인접 런과 병합된다. 데이터는 항상 최소 런 형태를 유지한다.
5. **selection 가드**: `_adjustSelectionMetric`은 selection이 없거나 빈 selection(`start >= end`)이면 즉시 반환한다 — 커서 상태는 `_adjustOrPendingMetric` 라우터가 pending 증감으로 갈라내므로 이 가드에 도달하지 않는다. `_toggleInlineStyle`도 동일한 가드를 가진다.
6. **커서/selection 보존**: 증감은 텍스트 길이를 변경하지 않으므로 오프셋은 불변이고, selection은 그대로 유지된다. 주입 후 `model.textContent = plainToInline(...)` → `flushRender()` → `styleChange`/`textChange` 이벤트가 기존 스타일 주입 경로와 동일하게 발생한다.
7. **이벤트 전파 차단**: `_tryHandleTextStyleShortcut`은 매칭 시 `event.preventDefault()`와 함께 `event.stopPropagation()`도 호출한다. 이로 인해 `window` bubble 단계의 `useEditorKeyboard` 핸들러로 키 이벤트가 전파되지 않아, 텍스트 편집 중 스타일 단축키가 LayoutEditor의 줌/Z-index 등 외부 단축키와 충돌하지 않는다. ESC 및 Ctrl+A/C/X도 동일하게 `stopPropagation()`을 호출한다.

#### 관련 constants (`src/constants/defaults.ts`)

- `SHORTCUT_BOLD_WEIGHT = 700` — 볼드 토글이 주입하는 굵기. 400~900 사이의 다른 굵기는 단축키 영역 밖(UI 패널의 `applyInlineStyle({ fontWeight })`)이다.
- `SHORTCUT_OUTLINE_THICKNESS = 0.02` (em) — 외곽선 토글이 주입하는 두께. UI 툴바(`OUTLINE_TOGGLE_THICKNESS`)와 동일 값이다.
- `SHORTCUT_FONT_SIZE_STEP = 0.1` (mm), `SHORTCUT_METRIC_STEP = 0.01` (자간/장평/공백 공용) — **기본 증감량**. 실제 증감은 `EditManager.shortcutSteps`(`ShortcutMetricSteps` 타입, 기본값 `DEFAULT_SHORTCUT_METRIC_STEPS`)를 따른다. 호스트가 업체 표시 단위에 맞춰 이 필드를 교체하면 단축키 1회가 표시값 1만큼 움직는다 — 예: layout-ui의 급(Q) 업체는 fontSize 0.25mm(=1Q), U 업체는 letterSpacing 0.03125em(=1U)를 주입한다.
- `SHORTCUT_MIN_FONT_SIZE = 0.1`, `SHORTCUT_MIN_SPACE_RATIO = 0` — 폭 계산 음수 방지 하한. `widthRatio`/`letterSpacing`의 극값은 엔진이 이미 감당하는 영역이므로 클램프하지 않는다.

### 4.1.7 pending style — 커서 상태의 스타일을 이후 입력에 적용

툴바에서 포커스 + selection 없음(커서 상태)으로 텍스트 스타일을 변경하면 즉시 적용 대신 **대기(pending) 스타일로 보관**한다. 이후 타이핑·붙여넣기·IME 확정 텍스트가 이 스타일의 런으로 삽입되며, 삽입 후에도 유지되어 연속 타이핑까지 적용된다 (워드프로세서의 pending style 관례와 동일).

#### API

| API | 설명 |
|-----|------|
| `EditManager.setPendingNextStyle(style?: Partial<TextInlineStyle>)` | 포커스된 컨트롤러에 pending 스타일 설정/해제. 기존 런·문단에는 적용하지 않는다. |
| `EditManager.pendingNextStyle` | 현재 pending 스타일 조회. 없으면 `undefined`. |
| `EditManager.togglePendingInlineStyle(field, value)` | 커서 상태 pending 토글 (스타일 단축키의 커서 경로, § 4.1.6). 판정 기준 `pendingNextStyle ?? pendingBaseStyle`. |
| `EditManager.adjustPendingMetric(field, delta)` | 커서 상태 pending 증감 (스타일 단축키의 커서 경로, § 4.1.6 — InDesign 타이핑 속성 증감). selection 있으면 per-run 상대 증감으로 위임. 왕복은 값 보존 (필드 제거 아님). |
| `TextEditController._setPendingNextStyle(style)` | 컨트롤러 레벨 설정 (EditManager가 위임). |
| `TextEditController.pendingNextStyle` | 컨트롤러 레벨 조회. |

#### 이벤트 페이로드 (`EditManagerEvent.pendingStyle`)

`styleChange` 이벤트에 `pendingStyle: Partial<TextInlineStyle> | undefined` 필드가 추가되었다 — `_dispatch`가 항상 현재 `pendingNextStyle`을 채운다. 커서 상태 pending 토글이 발화한 styleChange에서 호스트는 이 값을 표시값으로 채택한다. 정의되지 않은 일반 styleChange(타이핑 직후, 커서 이동 해제)는 기존 로직(pending 활성 중 표시 유지, 해제 시 커서 유효 스타일 복귀)을 따른다.

#### 적용 경로

`insertTextIntoInline(content, at, text, insertStyle)`의 `insertStyle` 파라미터로 전달된다 — pending이 `undefined`면 기존 타이핑 연속성(직전 런 스타일 이어받기)을 따른다. 적용 지점 4곳:

1. `_onInput` — selection 대체 분기 (선택 범위 삭제 + 삽입)
2. `_onInput` — 델타 분기 (일반 타이핑)
3. `_onPaste` — 붙여넣기
4. `_onCompositionUpdate` / `_onCompositionEnd` — IME 조합 (확정 구간만 `applyStyleToRange`)

Enter/Tab으로 삽입되는 개행·탭은 pending을 적용하지 않는다 — 런 스타일이 아닌 구조 문자이며, 개행 뒤 텍스트는 다음 `_onInput`에서 pending을 적용받는다.

#### 해제 조건

- **커서 이동** (사용자 조작): mousedown 커서 이동, 화살표 키, 외부 `setCursor` — `_releasePendingOnCursorMove()`. 단, **오프셋이 실제로 변경된 경우에만** 해제한다 (`_releasePendingIfCursorMoved`) — blur → 재포커스 사이 커서는 컨트롤러에 보존되므로, 같은 오프셋으로의 재진입(mousedown 재클릭, `setCursor` 복원·`focusTextFrame` 커서 복원)은 커서 이동이 아니며 pending은 유지된다.
- **selection 형성**: `_extendSelection` (Shift+화살표, Shift+클릭, 드래그)
- **blur**: 컨트롤러 상태 유지 규칙에 따름 (커서/selection은 보존되므로 pending도 유지 — 재포커스 시 계속 적용)
- **data setter reconcile (disconnect/reconnect)**: `LayoutTextFrameElement`는 `disconnectedCallback`에서 커서 offset·**bias**(`cursorBias`)·selection을 저장하고, `connectedCallback`에서 `setCursor` + `setCursorBias` + `setSelection`으로 복원한다 — 주차 상태(라인 경계 소속)도 복원되어 커서가 같은 라인에 그려진다. bias 저장이 없으면(구현) 주차 커서가 reconnect 후 기본 경로 렌더로 빠져 이웃 라인에 그려질 수 있다.
- **입력으로 인한 커서 이동은 제외**: 타이핑 직후의 offset 갱신은 pending을 소진하지 않는다 — 연속 타이핑까지 적용된다.
- **명시적 해제**: `setPendingNextStyle(undefined)` (툴바에서 모든 pending 필드가 제거되었을 때)

내부 옵션 `_pendingNextStyleKeepOnCursorMove`(기본 `false`)를 `true`로 설정하면 커서 이동·selection 형성과 무관하게 blur/명시 해제 시에만 해제된다. 현재 호스트(layout-ui)는 미사용.

#### selection 형성 시의 의미 전환

pending이 설정된 상태에서 selection을 형성하면 pending은 해제되고, 이후의 스타일 변경은 selection 범위에 즉시 적용된다 (기존 경로). pending은 "커서 위치에서 앞으로 입력될 텍스트"에만 의미가 있다.

#### 툴바 표시 (호스트 책임)

pending 설정 시 `styleChange` 이벤트는 발화하지 않는다 — pending은 커서 위치 유효 스타일이 아니므로 `EditManager.currentStyle`이 반영할 수 없다. 호스트(layout-ui의 `handleToolbarTextStyleChange`)가 pending 값을 직접 툴바 상태로 반영한다. pending 해제(커서 이동 등) 후에는 기존대로 `styleChange` 이벤트가 커서 위치 유효 스타일로 툴바를 복귀시킨다.

#### 인라인 가능 필드

pending 스타일은 인라인 런으로 삽입되므로 `TextInlineStyle`의 14개 필드만 유효하다. 문단 필드(textAlign, lineGap, verticalAlign, spaceBefore, spaceAfter, leftIndent, rightIndent, firstLineIndent, hangingPunctuation, wordWrap)는 pending 개념이 성립하지 않아 즉시 적용 경로를 유지한다 — 호스트(`handleToolbarTextStyleChange`)가 이 필드들은 기존 핸들러로 위임한다.

#### 구현 참고

- 저장: `TextEditController._pendingNextStyle: Partial<TextInlineStyle> | undefined`
- 삽입 직후에도 pending은 유지된다 — 연속 타이핑 모두 같은 스타일로 삽입된다. 해제는 위의 조건에서만 발생한다.
- `applyStyleToRange` 기반의 compositionend 경로는 조합 확정 구간에만 pending을 반영한다 — 기존 런에는 영향 없다.
- 검증: `scripts/verify-pending-style.mjs` (16항목 — blur 재포커스 유지·커서 이동/selection 해제·타이핑/paste 적용·pendingBaseStyle 시드). blur → 같은 오프셋 재진입은 커서 이동이 아니므로 pending이 유지된다 (`_releasePendingIfCursorMoved` 가드).

### 4.2 각 키의 내부 처리 과정

#### `ArrowLeft` / `ArrowRight`

- **보조키 없음 (bias 기반 순수 이동 머신)**: 라인 경계에서의 소속이 커서 위치 값(`CursorModel.bias`)에 인코딩된다. 히스토리 플래그(sticking/crossed)는 존재하지 않는다 — 같은 offset이 두 라인을 공유하는 좌표계 함정에서 어느 라인에 그릴지가 `bias` 값으로 결정된다.

  자동 줄바꿈 지점에서는 offset이 이전 라인의 끝이자 다음 라인의 시작이 된다. ArrowLeft/Right의 반복 입력은 이 경계에서 "라인 끝 주차 → 다음 라인 시작 → 실제로 다음 라인으로 이동"의 흐름을 bias 전환으로 제공한다.

  - **ArrowRight**:
    1. `Ctrl`/`Cmd` + ArrowRight: `_findWordEnd()` 호출 (주차 없음).
    2. `Shift` + ArrowRight: `offset + 1`로 선택 확장 (bias-blind).
     3. 보조키 없음:
        - `findVisualLineBounds(offset - 1)`로 이전 문자 기준 라인 경계 계산 (이전 문자가 속한 라인의 끝을 구함).
        - `atLineEnd = offset === lineBounds.end`
        - `atLastChar = offset === lineBounds.end - 1` (마지막 보이는 문자)
        - **`bias === 'end'` + `atLineEnd`**: 라인 끝 주차에서 다음 라인 소속으로 전환 — `offset` 유지, `bias = 'start'`. 커서가 다음 라인 시작에 그려진다 (1회 누름). 클램프 경계(오버플로 숨김 라인 진입 금지, `cursorMaxOffset`)에서는 예외 — 전환 금지, 'end' 주차 유지 (§오버플로 라인 커서 클램프).
        - **`atLastChar`**: `offset + 1`로 이동(라인 끝), `bias = 'end'` 주차. 커서는 현재 라인 끝에 그려짐.
        - **그 외**: `offset + 1`로 일반 이동, 착지가 라인 끝 경계면 `bias = 'end'`, 아니면 `'start'`.
     4. `findVisualLineBounds`가 `null`이면 `offset + 1`로 폴백.

   - **ArrowLeft**:
     1. `Ctrl`/`Cmd` + ArrowLeft: `_findWordStart()` 호출 (주차 없음).
     2. `Shift` + ArrowLeft: `offset - 1`로 선택 확장 (bias-blind).
     3. 보조키 없음:
        - `findVisualLineBounds(offset)`로 현재 문자 기준 라인 경계 계산.
        - `atLineStart = offset === lineBounds.start`
        - **`bias === 'end'` + `atLineStart`**: `offset - 1`로 이동 (이전 라인 마지막 문자) — 라인 시작 주차에서의 두 번째 누름.
        - **`atLineStart` + `offset > 0`** (bias 'start'에서 라인 시작에 도달): 이전 라인 끝 주차 — 첫 번째 누름. 주차 offset은 이전 라인의 End 착지(`getEndKeyOffset(getLogicalLineStart(offset) - 1)`)다: 소프트 래핑은 현재 라인 논리 시작(경계, offset 유지), `\n` 블록은 `\n` 위치(offset − 1). 착지는 End 키가 만드는 상태와 동일하므로 렌더링·수직 이동(`fromEndParked`)·End 가드가 기존 계약을 그대로 소비하고, 커서는 이전 라인 마지막 가시 문자의 오른쪽(phantom end placement)에 그려진다. trailing space로 끝나는 소프트 래핑 라인에서 주차 offset(경계)는 가시 끝(`lastVisible + 1`)과 달라도 정상이다 — 공백은 `_cursorLineWalk`의 가시 범위에서 제외되지만 `getEndKeyOffset`의 정규화(trailing space placement)가 경계를 착지로 산출하므로, 주차 타당성은 가시 끝과의 기하 비교가 아니라 `getEndKeyOffset` 구성이 보장한다. 스냅(변수 토큰)이 주차 목표를 옮기면(착지 ≠ 주차 목표) `bias = 'start'`로 내려간다 (ArrowRight의 착지 재판정과 대칭).
        - **제자리 유지 (주차하지 않음)**: offset 0과 스레드 프레임 첫 라인 시작(논리 시작 === `contentFrom`) — `bias = 'start'` 제자리. 스레드 프레임 첫 라인은 `transferCursorAcrossThreadBoundary('left')` 이관이 소유한다 (제자리에 'end'를 얹으면 End 가드·수직 bias-carry가 오염된다 — verify-caret-parking [26]/[26b]).
        - **그 외**: `offset - 1`로 일반 이동, `bias = 'start'` 유지.
     3. `findVisualLineBounds`가 `null`이면 `offset - 1`로 폴백.

  - **bias 상태에 따른 커서 시각적 위치** (`_updateCursorPosition()`에서 처리):
    - `bias === 'end'`: preferLineEnd 기본 조회(phantom end placement) 유지 — 라인 끝 문자의 오른쪽에 그려짐.
    - `bias === 'start'`: same-line 가드 — preferLineEnd가 반환한 placement의 라인 소속이 offset 소속 라인과 다르면 placement 폐기 → default placement(`atEndOfChar: false`) 또는 line rect 폴백으로 다음 라인 시작에 그려짐. leading space 라인 시작처럼 default placement도 이전 라인을 참조하는 케이스는 line rect 폴백(라인 시작 left)으로 배치.
    - bias가 라인 경계가 아닌 offset이면 어느 쪽이든 일반 placement가 채운다 (렌더 무차별).

  - **파트 말미 글자의 커서 우측 경계 (atEndOfChar)**: 커서 주차(`atEndOfChar: true`)가 소비하는 우측 경계는 파트 말미 글자의 잉크 폭(`getCharWidths(...).swidth`)이다 — `getCharRect`는 파트 말미 글자 폭을 part.width 잔여(컬럼 자유 여백)가 아닌 swidth로 반환한다 (strip 분기와 동일 규칙). part.width 잔여를 쓰면 짧은 마지막 라인의 End 주차 커서가 파트 여백 끝(화면 밖, 실측 1402px)까지 밀려났다. 검증: `scripts/verify-caret-parking.mjs` [18].

  - **plain↔cc 공간 보정 게이트 (`_ccShiftFor`)**: `getCharRect` 입력은 plain(커서 모델) 공간이고 파트 합산 walk는 cc 공간(endOfBlock마다 `\n` 미소비)이다. 이 라인의 `\n`은 대상 오프셋이 그 `\n` **엄격히 이후**일 때만 보정 카운트한다 (게이트 `plainOffset > range.endOffset`) — 라인 내부 오프셋(startOffset < plainOffset ≤ endOffset)은 `\n`을 아직 지나치지 않았다. startOffset 게이트면 라인 내부 전체가 +1 보정되어 엔터 라인의 첫 글자 이후 전부가 한 글자 뒤 글자의 rect를 반환했다 (커서가 D-E 사이에 있는데 D 앞에 그려짐). 마지막 라인(endOfText, `\n` 없음)은 `plain[absIdx] === '\n'` 재확인이 보정을 건너뛴다. 검증: `scripts/verify-caret-parking.mjs` [20].

  - **overflow 시 textarea 위치 클램핑**: `_updateCursorPosition()`은 textFrame visible 영역 높이(`getBoundingClientRect().height / scale`)를 구하고, `textarea.style.top`을 `0 ~ visibleHeightPx - 1`로 클램핑한다. 커서 요소(`_cursorEl`)는 overflow 영역에 그대로 표시되지만, textarea(브라우저 스크롤 유발원)만 visible 영역 내에 머물러 `focus()`/`setSelectionRange()` 시 브라우저가 상위 스크롤 컨테이너를 강제 스크롤하는 것을 방지한다.

- **`Shift`**: 스틱 동작 없이 `offset ± 1`로 선택 영역을 확장한다. `_extendSelection(targetOffset)` 호출.
- **`Ctrl`/`Cmd`**: 단어 단위 이동 (`_findWordStart` / `_findWordEnd`). 스틱 동작 없음.
- 마지막으로 `_syncTextareaSelection()`으로 textarea의 선택 영역을 동기화하고, `_updateCursorPosition()`과 `_updateSelection()`을 호출한다.

#### `ArrowUp` / `ArrowDown`

- `_computeVerticalOffset(direction)` 메서드를 호출한다. `direction`은 위쪽이 `-1`, 아래쪽이 `1`이다.
- **bias-carry (출발 주차 소속 유지)**: 착지 bias는 출발 bias를 유지한다 — `bias: 'end'`(End 주차)에서 Up/Down하면 착지도 라인 끝 근처(`'end'`), `bias: 'start'`에서는 `'start'`. 착지 렌더 소속 라인이 출발 주차 상태와 일치한다.
- **fromEndParked 보정**: `bias === 'end'`이고 커서가 라인 경계(visualBounds.start)에 있으면 출발 라인을 `offset - 1` 소속으로 보정 판정한다 (라인 끝 경계 offset은 다음 라인 소속이므로; 이중 소속 함정) — 그렇지 않으면 ArrowDown이 2 라인 아래로, ArrowUp이 같은 라인(순환)으로 이동한다. 보정 시 `isAtLineStart = false`/`isAtLineEnd = true`로 재판정해 상대 위치 유지 경로를 강제한다.
- **라인 경계 처리**:
  - 라인 시작에서 ↓/↑ → target 라인 **시작**으로 이동 (`isAtLineStart` 판정 시 `targetLineStart` 반환).
  - 라인 끝에서 ↓/↑ → 상대 위치를 유지하며 target 라인으로 이동. clamp 시 `targetVisualEnd`를 사용한다.
  - **후행 공백/`\n` 위치 처리**: `renderedOffset(offset)`이 `null`인 offset(`\n` 또는 후행 공백)은 커서가 직접 위치할 수 없으므로, 마지막 visible 문자(`offset === visualBounds.end - 1`)를 라인 끝으로 취급한다.
  - **targetVisualEnd 보정**: `findVisualLineBounds(targetLineStart)`이 폴백으로 잘못된 라인을 반환할 수 있으므로, `targetVisualBounds.start === targetLineStart`인 경우에만 `targetVisualBounds.end - 1`을 사용하고, 그렇지 않으면 `targetLineEnd`를 사용한다.

- **내부 로직 (라인 인덱스 기반)**:
  1. `findVisualLineBounds(offset)`으로 현재 offset의 시각적 라인 경계(`visualBounds`)를 구한다.
  2. `findVisualLineBounds(offset - 1)`으로 이전 문자 기준 라인 경계(`visualBoundsPrev`)를 구한다.
  3. `atVisualLineEnd = offset === visualBoundsPrev.end` (현재 offset이 이전 문자가 속한 라인의 끝인지).
  4. `atVisualLineStart = offset === visualBounds.start` (현재 offset이 현재 라인의 시작인지).
  5. `isAtLineStart = atVisualLineStart`.
  6. `isAtLineEnd = atVisualLineEnd || (visualBounds !== null && offset === visualBounds.end - 1 && renderedOffset(offset + 1) === null)`. 후행 공백이나 `\n` 위치 다음이 렌더링되지 않으면 마지막 visible 문자를 라인 끝으로 취급.
  7. `getLineInfoBySourceOffset(offset)`으로 현재 라인의 `{columnIndex, lineIndex}`를 찾는다.
  8. `_toFlatLineIndex(columnIndex, lineIndex)`으로 전체 라인 평탄화 인덱스 계산.
  9. `targetFlatIndex = flatIndex + direction`. 범위 밖이면 `null` 반환.
  10. `_fromFlatLineIndex(targetFlatIndex)`으로 target 라인의 `{columnIndex, lineIndex}` 계산.
  11. `targetLineStart = getLineStartSourceOffset(targetColumn, targetLine)`.
  12. `targetLineEnd = _getLineEndSourceOffset(targetColumn, targetLine)` (다음 라인 시작 - 1, 마지막 라인은 content.length).
  13. `targetVisualBounds = findVisualLineBounds(targetLineStart)`.
  14. `targetVisualEnd = (targetVisualBounds && targetVisualBounds.start === targetLineStart) ? targetVisualBounds.end - 1 : targetLineEnd`. 폴백으로 잘못된 라인이 반환된 경우 `targetLineEnd` 사용.
  15. **`isAtLineStart`이면**: `targetLineStart` 반환 (라인 시작에서 위/아래는 무조건 target 라인 시작).
  16. **`isAtLineEnd`이면**: `offsetInLine = offset - currentLineStart`, `Math.min(targetLineStart + offsetInLine, targetVisualEnd)` 반환.
  17. **그 외**: `offsetInLine = offset - currentLineStart`, `Math.min(targetLineStart + offsetInLine, targetVisualEnd)` 반환.

- **커서 bias (라인 경계 소속의 단일 소스)**: 커서는 `CursorModel {offset, bias}`로 표현된다. `bias: 'end'`는 라인 끝 경계 offset이 이전 라인 끝(phantom end placement, `atEndOfChar: true`) 소속임을, `bias: 'start'`는 다음 라인 시작 소속임을 **위치 값 자체**가 소유한다. 라인 경계 offset은 두 라인이 공유하므로(라인 끝 = 다음 라인 시작, 같은 값) 어느 쪽인지는 bias가 결정한다 — 경계가 아닌 offset에서는 bias가 렌더에 영향을 주지 않는다. bias는 컨트롤러 내부 전용이며 textarea `setSelectionRange`, `SelectionRange`/`CursorPosition`(공개 타입), `cursorMove` payload, `caretHint`에는 **노출되지 않는다** (plain offset 유지 — React 레이어·호스트 API 호환).
- **오버플로 클램프**: 아래 방향(ArrowDown)의 착지가 엔진 경계(`maxVisibleCursorOffset`)를 넘으면 경계로 되돌린다. 위 방향(ArrowUp)은 오버플로 영역으로 진입하지 않으므로 클램프하지 않는다 (§오버플로 라인 커서 클램프).
- **빈 줄 처리**: `columnContents`의 각 라인(빈 줄 포함)이 라인 인덱스 기반 이동에 사용되므로, 빈 줄(span 없는 라인)도 정확히 통과한다.

#### `Home` / `End`

- **보조키 없음 (bias 기반 순수 이동 머신)**: 커서 위치가 `CursorModel {offset, bias}`이므로 라인 경계 소속은 히스토리 플래그가 아닌 **위치 값 자체**가 소유한다. 커서는 항상 착지 offset의 라인에 그려진다 — 착지 bias가 그려질 라인을 결정한다 (`bias: 'end'` = 이전 라인 끝, `bias: 'start'` = 다음 라인 시작). 라인 시작/끝은 `findVisualLineBounds`가 아닌 **논리적 라인 정보**(`_getLogicalLineStart`/`_getLogicalLineEnd`)에서 가져온다. `findVisualLineBounds`는 선행/후행 공백 제거와 폴백으로 인해 잘못된 라인 경계를 반환할 수 있기 때문이다.
  - `End`:
    1. `bias === 'end'`면 제자리 (이미 라인 끝 주차).
    2. `bias === 'start'`면 `_getEndKeyOffset(offset)`으로 라인 끝 offset 계산 후 이동. `_getEndKeyOffset` 규칙(우선순위 순): `\n` 위치나 텍스트 끝이면 그대로; placement가 이미 `atEndOfChar: true`(trailing space 라인 끝)면 그대로; 매핑된 가시 문자면 +1(phantom end placement로 문자 오른쪽에 그림); 매핑 없는 위치면 역방향 탐색 +1.
    3. 착지 후 `bias = 'end'` — 이후 반복 입력은 제자리.
  - `Home`:
    1. `bias === 'end'`(End 주차)면 출발 라인 시작으로 이동 — 출발 라인은 `offset - 1`로 찾는다 (라인 끝 경계 offset은 `getLineInfoBySourceOffset` 기준 다음 라인 소속이므로; **이중 소속 함정**: 라인 끝 offset = 다음 라인 시작 offset).
    2. `bias === 'start'`면 `_getLogicalLineStart(offset)`으로 라인 시작 offset 계산 후 이동.
    3. 문서 시작 종료: 결과 offset과 현재 offset이 모두 0이면 Home을 무시하고 break.
    4. 착지 후 `bias = 'start'` — 이후 반복 입력은 제자리.
  - 커서 렌더: `_updateCursorPosition`은 배치 판정을 `_resolveBiasedPlacement(offset, bias)` 순수 리졸버로 위임한다 (RULES §2.9-4 소유권 환원). 리졸버는 preferLineEnd 기본 조회(phantom end placement, 문자 오른쪽)를 수행하고 `bias: 'end'`면 그대로 반환하며, `bias: 'start'`면 placement의 라인 소속이 offset 소속과 다를 때 placement를 폐기하고 default placement로 재판정한다 (재판정도 소속 불일치면 null → line rect 폴백). **커서가 bias 소속 라인에 그려지는 것이 보장된다** — crossed 미리보기(제자리에서 커서가 이웃 라인에 그려지는 현상)를 만들지 않는다. offset 자체가 `\n` 위치(엔터 라인 경계)면 bias 'start'여도 phantom을 유지한다 — 이 위치의 소유 라인은 `\n` 라인이며 폴백하면 "엔터 라인의 마지막" 클릭·주차 계약이 깨진다. 리졸버가 확정한 placement의 렌더링은 `_renderCursorAtPlacement`가, 리졸버 null(빈 줄 시작, offset=0 등)의 폴백 체인(IME 조합 시작 → line rect → first column)은 `_applyCursorFallbackPlacement`가 소유한다.
  - `Ctrl`/`Cmd`: 문서 전체 시작/끝으로 이동 (`_findLineStart`/`_findLineEnd`), 주차 없음.
  - `Shift`: bias-blind 선택 영역 확장 (`_getLogicalLineStart`/`_getEndKeyOffset` 사용, `bias` 불변).
  - **오버플로 클램프**: plain/Shift End는 커서가 경계 offset 위에 있을 때 논리 라인이 오버플로 라인이라 그 끝(숨김 영역)을 계산할 수 있다 — 결과가 엔진 경계를 넘으면 경계로 되돌린다. `Ctrl`/`Cmd`+End는 단일 블록 텍스트에서 문서 끝 자체가 숨김 영역이므로 경계로 클램프한다 (§오버플로 라인 커서 클램프).

**`_getLogicalLineStart(offset)`**: `getLineInfoBySourceOffset(offset)`으로 `{columnIndex, lineIndex}`를 찾고, `getLineStartSourceOffset()`으로 라인 시작 source offset을 반환한다. `findVisualLineBounds`와 달리 선행/후행 공백 제거에 영향받지 않는다.

**`_getLogicalLineEnd(offset)`**: `getLineInfoBySourceOffset(offset)`으로 `{columnIndex, lineIndex}`를 찾고, `_getLineEndSourceOffset()`으로 라인 끝 source offset(`\n` 위치 또는 텍스트 끝)을 반환한다. `findVisualLineBounds.end`는 마지막 visible 문자 다음 위치를 반환하므로, 커서가 위치할 수 있는 마지막 offset과 1 차이가 난다. `_getLogicalLineEnd`는 이를 보정한다.

**`_getEndKeyOffset(offset)`**: End 키가 이동해야 할 실제 offset을 반환한다. 우선순위 규칙: (1) `\n` 위치나 텍스트 끝이면 그대로 반환 — 텍스트 끝에는 endOfBlock phantom placement(`atEndOfChar: true`)가 이미 등록되어 있어 이 offset 자체가 "마지막 가시 문자 오른쪽"을 의미하며, +1하면 매핑 밖 offset이 되어 line rect 폴백(라인 맨앞)으로 빠진다. (2) placement가 이미 `atEndOfChar: true`이면(trailing space로 끝나는 라인 끝) 그대로 반환 — +1하면 다음 라인 첫 글자 왼쪽으로 넘어간다. (3) 매핑된 가시 문자면 +1을 반환하여 preferLineEnd 조회로 커서가 마지막 문자의 오른쪽에 표시되도록 한다. (4) 매핑되지 않은 위치면 역방향으로 가장 가까운 매핑 위치 +1을 반환한다.

#### `Ctrl`+`ArrowLeft` / `Ctrl`+`ArrowRight` (단어 이동)

- `Ctrl`+`ArrowLeft`: `_findWordStart(content, offset)`을 호출해 이전 단어의 시작 위치로 이동한다.
- `Ctrl`+`ArrowRight`: `_findWordEnd(content, offset)`을 호출해 다음 단어의 시작 위치로 이동한다.
- `Shift`+`Ctrl`+`ArrowLeft`: `_extendSelection(_findWordStart(...))`로 선택 영역을 이전 단어 시작까지 확장한다.
- `Shift`+`Ctrl`+`ArrowRight`: `_extendSelection(_findWordEnd(...))`로 선택 영역을 다음 단어 시작까지 확장한다.

단어 경계는 공백 문자(`\s`)와 비공백 문자의 전환 지점으로 정의한다.

**`_findWordStart(content, offset)` 내부 로직:**

1. `offset <= 0`이면 `0`을 반환한다.
2. 현재 위치에서 왼쪽으로 공백 문자를 모두 건너뛴다 (`/\s/` 테스트).
3. 공백이 아닌 문자를 모두 건너뛴다.
4. 도달한 위치가 이전 단어의 시작이다.

**`_findWordEnd(content, offset)` 내부 로직:**

1. `offset >= content.length`이면 `content.length`를 반환한다.
2. 현재 위치에서 오른쪽으로 비공백 문자를 모두 건너뛴다 (`!/\s/` 테스트).
3. 공백 문자를 모두 건너뛴다.
4. 도달한 위치가 다음 단어의 시작이다.

**예시:** `"hello  world"`에서 offset 7(`w` 위치)에서 `Ctrl+ArrowLeft` → offset 0, `Ctrl+ArrowRight` → offset 12.

#### 오버플로 라인 커서 클램프

textFrame가 오버플로된 경우(마지막 컬럼에 배치되지 못한 라인이 `display: none`으로 렌더 — `docs/TEXT_ENGINE.md` §오버플로 라인 DOM 노드 생략), 화살표 키·End 이동의 착지 offset이 **마지막 컬럼의 첫 오버플로 라인 직전 경계**(`TextFrameEngine.maxVisibleCursorOffset`)를 넘지 않도록 클램프한다.

**경계 값 (`maxVisibleCursorOffset`)**: `columnContents`를 `visibleChars`와 동일한 라인 높이 기준(`effectiveColumnHeight = parentHeight + (lineHeight - fontSize)`)으로 순회해, **마지막 컬럼의** 첫 overflow 라인 직전까지의 plain 공간 오프셋을 누적한다. 누적 규칙은 mapper의 source offset walk와 동일하다(파트 content 길이 = 선행 공백 + 가시 문자 + 후행 공백, endOfBlock 라인 뒤 `\n` 소비). 경계는 다음 중 하나다:

- 마지막 컬럼의 첫 overflow 라인 시작의 바로 앞 문자가 `\n`이면 그 `\n` 위치 — endOfBlock phantom placement가 존재해 커서가 마지막 visible 라인 끝에 그려진다.
- 그 외에는 직전 라인의 후행 공백을 건너뛴 첫 공백/마지막 가시 문자 다음 offset — trailing space `atEndOfChar` placement 또는 라인 끝 phantom end placement가 존재해 커서가 마지막 visible 문자 오른쪽에 그려진다.

**경계 채택이 마지막 컬럼 한정인 이유**: 비-마지막 컬럼의 overflow 라인은 콘텐츠가 다음 컬럼에서 보이는 **컬럼 전환 phantom**이지 숨김 콘텐츠가 아니다. 블록 경계(`\n`)가 컬럼 마지막 라인과 일치할 때 배치가 남기던 빈 placeholder 라인이 첫 overflow 라인으로 오판되면 경계가 블록 마지막 `\n`에 걸리고, ArrowRight 클램프가 (1) 다음 컬럼 첫 줄 진입을 차단하고 (2) 개행 이후 어느 위치에서든 커서를 그 `\n`으로 역행시켰다(사용자 보고 결함 — 배치는 전환 시 placeholder를 제거하고, walk는 마지막 컬럼의 overflow만 경계로 채택한다).

오버플로 없음·배치 전·부모 높이 미설정이면 `-1`을 반환하고 클램프는 비활성된다.

**클램프 지점 (`TextEditController._cursorMaxOffset()`)**:

| 경로 | 동작 |
| --- | --- |
| `ArrowRight` (plain/Shift/Ctrl) | 착지가 경계에 도달·초과하면 경계로 되돌린다 — 경계 밖 배치는 숨김 라인의 span placement를 참조하므로 렌더 폴백이 깨진다. 경계에서 반복 입력은 제자리(진행 차단) |
| `ArrowDown` (plain/Shift) | 착지가 경계를 넘으면 경계로 되돌린다. `ArrowUp`은 위 방향으로 오버플로 영역에 진입하지 않으므로 클램프하지 않는다 |
| `End` (plain/Shift) | 커서가 경계 offset 위에 있으면 논리 라인이 오버플로 라인이라 그 끝(숨김 영역)을 계산한다 — 결과가 경계를 넘으면 경계로 되돌린다. 경계 offset은 phantom end placement를 참조해 커서가 마지막 visible 문자 오른쪽에 그려진다 |
| `Ctrl`/`Cmd`+`End` (plain/Shift) | 단일 블록 텍스트에서 문서 끝 자체가 숨김 영역이므로 경계로 클램프한다 |

**스레드 프레임 무영향**: `_cursorMaxOffset()`는 `model.isThreadtextFrame`에서 `null`을 반환해 클램프를 스킵한다. 스레드 프레임의 커서 이동은 프레임 경계 이관(`_transferCursorAcrossThreadBoundary` → `EditManager.transferCursorToOwningThreadtextFrame`)이 소유하며, 기존 이관 흐름은 전혀 건드리지 않는다(§14 제약 사항 "스레드 프레임 경계 이동" 참조). 경계 getter도 프레임 로컬 오프셋을 반환하되, 클램프 소비처는 비-스레드 문단(contentFrom = 0, story 절대 오프셋과 동일)뿐이다.

검증: `npx tsx scripts/verify-overflow-cursor-clamp.mjs` (30항목 — 엔진 경계/placement 보장/ArrowRight 반복·수렴/Shift·Ctrl 변형/ArrowDown·Up/오버플로 해제 비활성/\n 경계/Ctrl+End/End·Shift+End/멀티컬럼 블록 경계 클램프 비활성 — 컬럼0 phantom 없음·다음 컬럼 진입·개행 역행 금지·phantom placement).

#### `Backspace` / `Delete`

1. 활성 선택 영역이 있으면 `_replaceSelection("")`을 호출해 선택 영역을 삭제한다.
2. 선택 영역이 없고 `Backspace`라면 offset이 0보다 클 때 `content.slice(0, offset - 1) + content.slice(offset)`로 모델을 갱신하고 offset을 1 감소시킨다.
3. 선택 영역이 없고 `Delete`라면 offset이 콘텐츠 길이보다 작을 때 `content.slice(0, offset) + content.slice(offset + 1)`로 모델을 갱신한다.
4. `textarea.value`를 동기화하고 `_debouncedRender()`로 지연 렌더링을 예약한다. 커서 위치는 `postRender()`에서 최신 DOM 기준으로 갱신된다 (즉시 `_updateCursorPosition()`을 호출하지 않음).

#### `Enter`

1. 활성 선택 영역이 있으면 그 시작/끝을 `replaceStart`/`replaceEnd`로 사용한다. 없으면 현재 offset을 사용한다.
2. `content.slice(0, replaceStart) + "\n" + content.slice(replaceEnd)`로 새 콘텐츠를 만든다.
3. `model.textContent`와 `textarea.value`를 동기화.
4. 커서 offset을 `replaceStart + 1`로 이동.
5. `_debouncedRender()` 호출. 커서 위치는 `postRender()`에서 최신 DOM 기준으로 갱신된다.

#### `Ctrl+A`

1. `_selectAll()` 메서드가 실행된다.
2. `SelectionRange.fromOffsets(0, content.length)`로 전체 선택 영역을 만든다.
3. `_cursorModel.offset`을 `content.length`로 설정하고, `textarea.setSelectionRange(0, content.length)`로 textarea 선택 영역을 동기화한다.
4. `_updateCursorPosition()`, `_updateSelection()` 호출.
5. `_notifySelectionStart` + `_notifySelectionEnd` 이벤트 발생 (이산 선택 액션이므로 시작과 끝을 함께 발생).

#### `Ctrl+C` / `Ctrl+X`

1. `_copySelection()` 메서드가 실행된다.
2. 선택 영역의 `normalized()` 범위로 `getTextContent(start, end)`를 호출해 텍스트를 얻는다.
3. `navigator.clipboard.writeText(text)`를 우선 시도한다. 사용 불가능하면 `_copyWithFallback(text)`로 `textarea` 값을 임시로 바꾸고 `document.execCommand("copy")`를 사용한다.
4. `Ctrl+X`일 경우 추가로 `_deleteSelection()`을 호출해 선택 영역을 삭제한다.

---

## 5. 마우스 상호작용

> **5.0 문단 히트 레이어 — 이벤트 단일 소유 계약 (2026-09-16 상시화)**
>
> 문단의 모든 마우스 인터랙션은 **shadow root의 투명 히트 레이어**가 단일 소유한다.
> 레이어는 `interactionLayer` 토글의 패리티 비교용 과도 장치 시절을 거쳐 2026-09-16
> **상시화 소거**로 확정됐다 — 레이어가 유일 경로이며 세터는 no-op 호환만 남는다.
>
> **히트 레이어 구조** (`LayoutTextFrameElement._updateInteractionLayer`, `data-interaction-layer` 속성):
>
> | 속성 | 값 | 근거 |
> |---|---|---|
> | 위치 | shadow root (light DOM이 렌더 모드 교체 대상이므로) | §3.2 구조 |
> | `inset` | `-1px` — 문단 rect 경계선 클릭(0높이 span의 y)이 document 히트를 건너뛰는 것 방어 (실측: dy=0 실패, +0.5 정상) | 3중 방어의 1 |
> | `pointer-events` | `auto` — 유일 히트 표면 | |
> | `z-index` | `Z_INDEX_TEXTAREA` (textarea와 동일 — textarea는 클릭 불요, focus는 컨트롤러 소유) | |
> | `aria-hidden` | `true` (스크린리더 배제 — 히트 전용) | |
> | mousedown 핸들러 | `event.preventDefault()` **만** — 네이티브 focus 이동 원천 차단. `stopPropagation()` 금지 — LSC capture·프레임 선택 등 소유 규율이 흘러야 한다 | |
>
> **렌더 서피스 무전력화** — `pointer-events`는 상속되지 않아 `:host`만으로 불충분하다:
> - `::slotted(x-layout-column) { pointer-events: none }` (textFrame `_applyStyle` rule) +
>   column `pointerEventsNone` 속성 → column shadow 내부 `:host, * { pointer-events: none }`
>   (line/part/span 전체 무전력화 — 실측: span 히트 잔존 사례)
> - canvas `pointerEvents = 'none'` (`:host` rule 반영)
> - 렌더 후 재보장 — diff 경로의 기존 컬럼도 `render()`마다 동기화
>
> **컨트롤러 리스너 등록 대상** — `click`/`mousedown`/`dblclick`은 히트 레이어에
> 등록된다(생성 시점 `interactionLayerElement ?? textFrame` — 렌더 교체와 무관).
> `mousemove`/`mouseup`은 document(드래그 종결 수집 — 레이어 밖 mouseup 포함).
> 구 `retargetInteractionLayer`는 토글 소거로 제거되었다.
>
> **조용한 전환(quiet swap) 계약**: dom↔canvas 전환이 제스처 시퀀스 도중 이벤트 표면을
> 건드리지 않는다 — (1) 히트 타깃 불변(레이어 상시 존재), (2) 네이티브 focus 진입 차단
> (preventDefault — focus는 컨트롤러 `focus()`만 소유), (3) 커서/selection 오버레이는
> shadow 소유라 light DOM 스왑과 무관, (4) 렌더 서피스 pointer-events는 영구 `none`.
> 결함 D(미포커스 진입 focus 소실 경쟁)의 구조적 해소. 근본 원인 재확정: blur의 근원은
> LSC 진입 경로의 `focusTextFrame` 재호출 → 컨트롤러 destroy/재생성이었다 —
> `focusTextFrame` 파괴적 재생성 금지 + LSC 소유 규율은 **컨트롤러 존재 여부** 기준
> (RULES §2.10 참조).
>
> **매핑 단일 경로**: 클릭 좌표→오프셋은 **엔진 히트테스트** 단일 구현만 존재한다 —
> `mapper.getNearestOffsetFromPoint` → 엔진 `getOffsetFromPoint(xMm, yMm)`
> (strict containment + nearest 폴백 + cc→plain 정규화). 구 span 직독 경로와
> 모드 분기(`_isCanvasMode`)는 소거되었다 — 렌더 모드 무관히 동일 코드가 실행되는
> 것이 패리티의 구조적 보장이다. 좌표 변환은 레이아웃 네이티브(장평 보정 금지 —
> b238066, RULES §2.10). **히트 레이어의 소비자 제외**: frame hover(`[hovered]`)는
> frame 자신 리스너 — 레이어가 문단 rect를 덮어도 유지된다(S13 실측). 이미지
> dblclick·마키·셀 선택은 문단 rect 밖 또는 LSC capture 소유 — 무변경.

`TextEditController`는 단락 요소에서 발생하는 마우스 이벤트를 처리한다. `_onClick`, `_onMouseDown`, `_onMouseMove`, `_onMouseUp`, `_onDoubleClick`, `_onTripleClick` 메서드가 담당한다.

| 동작 | 동작 |
|------|------|
| 문자 위치 한 번 클릭 | 글자 중심(mid-point) 기준으로 커서 배치(왼쪽/오른쪽 결정 — 엔진 strict 파트 히트) |
| 후행 공백 / 파트 우측 빈공간 한 번 클릭 | 해당 행의 마지막 문자 뒤(라인 끝) |
| 선행 공백 / 파트 좌측 빈공간 한 번 클릭 | 해당 행의 첫 번째 문자 앞(라인 시작) |
| 행간 / 문단 하단 | y에 가장 가까운 visible 라인으로 스냅(nearest 폴백) |
| 오버플로(숨김) 라인 | 매핑 금지 — visible 라인으로 클램프 |
| 빈 공간 한 번 클릭 | 가장 가까운 텍스트 위치로 커서 배치(nearest 스냅) |
| `Shift` + 클릭 | 클릭한 위치까지 선택 영역 확장 |
| 더블 클릭 | 클릭한 위치의 단어 선택 |
| 트리플 클릭 | 단락 전체 텍스트 선택 |
| 마우스 드래그 | `mousedown` 위치를 anchor로, 마우스 위치를 focus로 하는 선택 영역 생성 |
| 드래그 중 마우스 이동 | `requestAnimationFrame`과 저장된 최신 좌표를 사용해 빠른 이동에도 선택 영역이 정확히 따라간다. `_onMouseMove`는 `clientX`/`clientY`를 즉시 저장하고, 실제 계산은 `requestAnimationFrame` 콜백에서 수행한다. |
| `MouseUp` | 드래그 상태를 종료하고 문서 전체의 `mousemove` 리스너를 제거한다. `_wasDragged === true`이면 `EditManager._suppressLayoutClick()`으로 후속 `click` 이벤트를 소비하여 `LayoutSelectionController._onClick`이 텍스트 선택을 가로채지 못하도록 한다. |
| 문단 rect 밖 클릭 | 무시 (rect 내부 가드 — 레이어 밖은 LSC·프레임 선택 소유) |

**행동 규격 원칙**: 위 표는 현행 코드 = 규격이다 — 문서 서술과 코드가 어긋나면 코드를
따르고 이 표를 갱신한다. 회귀 방어는 `verify-interaction-parity.mjs`(21항목 — dom/canvas
양 모드 동일 시나리오를 CDP 신뢰 이벤트로 실행해 focused/cursor/selection을 직접 비교,
±1 허용: 장평 시각 rect 미차) + `verify-caret-parking.mjs` + `verify-ime.mjs`.

### 5.1 클릭 이벤트 흐름

`_onClick(event)`는 다음 순서로 동작한다.

1. 방금 드래그가 끝난 상태라면(`_wasDragged`) 무시하고 플래그를 해제한다.
2. 클릭 카운트를 증가시키고, 300ms 타이머 후 카운트를 초기화한다.
3. 클릭 카운트가 3 이상이면 `_onTripleClick(event)`를 호출하고 종료한다.
4. `_getSourceOffsetFromEvent(event)`를 호출해 클릭 오프셋을 얻는다 — **엔진 히트테스트
   단일 경로**(`mapper.getNearestOffsetFromPoint` → 엔진 `getOffsetFromPoint`)다.
   구 `composedPath`에서 span을 직접 파싱하는 경로는 히트 레이어 상시화 소거(§5.0)로
   제거되었다 — 렌더 서피스가 `pointer-events: none`이라 span 히트가 구조적으로
   불가능하며, span mid-point ±1 규칙은 엔진의 글자 중심 규칙과 동일 시맨틱이다.
5. 반환된 offset이 null이 아니면:
   - `Shift`가 눌려 있으면 `_extendSelection(sourceOffset)`.
   - 아니면 `_cursorModel.offset`과 `textarea` 선택 영역을 설정.
   - `_syncTextareaSelection()`, `focus()`, `_updateCursorPosition()`, `_updateSelection()` 호출.
6. null이면 단락 rect 내부 클릭인지 확인하고, `getNearestOffsetFromPoint()`로 가까운 offset을 찾아 동일한 후처리를 한다.

### 5.2 빈 공간 클릭

`_getSourceOffsetFromEvent()`가 null을 반환하면 `_onClick`은 다음을 수행한다.

1. 클릭이 단락 rect 내부인지 확인.
2. `this._mapper.getNearestOffsetFromPoint(clientX, clientY)`를 호출 — 엔진
   `getOffsetFromPoint`의 strict 히트 미스 시 nearest 폴백(라인/컬럼 스냅 + 라인 끝
   주차 매핑 `_lineEndPlainOffset`)이 동일 함수 내에서 수행된다.
3. 반환은 cc 공간 → `_ccOffsetToPlain`으로 plain 정규화 후 + `contentFrom`으로
   story 절대 변환해 반환한다. (구 DOM span 순회 폴백 — 컬럼/라인/span 탐색 — 은
   히트 레이어 상시화 소거로 제거되었다.)

### 5.3 드래그 선택

`_onMouseDown`에서 드래그 준비를 시작하고, `_onMouseMove`와 `_onMouseUp`으로 선택을 완성한다.

1. `_onMouseDown`:
   - `event.button !== 0`이면 무시.
   - `_wasDragged = false`.
   - `_getSourceOffsetFromEvent(event)`로 span 클릭 또는 빈 공간 클릭을 판단.
   - span 클릭이면 `event.preventDefault()`로 기본 선택 동작을 막는다.
   - `Shift`가 눌려 있으면 즉시 `_extendSelection()`.
   - 그렇지 않으면 `_selectionAnchor`를 설정하고 `_cursorModel` 초기화.
   - `_isMouseDown = true`, `_lastMouseX`, `_lastMouseY` 저장.
   - document에 `mousemove` 리스너를 등록.
2. `_onMouseMove`:
   - `_isMouseDown`이 false면 무시.
   - `_lastMouseX`, `_lastMouseY`를 즉시 갱신.
   - 이미 예약된 rAF가 있으면 중복 rAF를 방지.
   - `_wasDragged = true`.
   - `requestAnimationFrame` 콜백에서 `_mapper.getCharOffsetFromPoint(_lastMouseX, _lastMouseY)`로 focus offset을 얻는다.
   - `SelectionRange.fromOffsets(anchor, focusOffset)`로 선택 영역을 만들고, `_syncTextareaSelection()`, `_updateCursorPosition()`, `_updateSelection()` 호출.
3. `_onMouseUp`:
   - `_isMouseDown = false`, `_selectionAnchor = null`.
   - 예약된 rAF를 취소.
   - document에서 `mousemove` 리스너 제거.
   - `_wasDragged === true`이면 `EditManager._suppressLayoutClick()` 호출. 이 호출은 window capture phase에 일회성 `click` 리스너를 등록하여, 드래그 종료 직후에 발생하는 `click` 이벤트가 `LayoutSelectionController._onClick`에 도달하지 못하도록 소비한다. 마우스가 textFrame를 벗어나거나 오버랩된 다른 요소 위에서 `mouseup`이 발생해도, `mousedown`으로 시작된 드래그 시퀀스가 `mouseup`까지 마우스 이벤트의 소유권을 유지하여 텍스트 선택이 다른 요소 선택으로 가로채이지 않는다. `click`이 발생하지 않으면 200ms 타임아웃 후 자동 제거된다.

### 5.4 더블클릭

`_onDoubleClick(event)`는 다음을 수행한다.

1. `event.preventDefault()`.
2. `_getSourceOffsetFromEvent(event)`로 source offset 획득.
3. `_findWordBoundaries(content, offset)`로 단어 범위를 찾는다.
   - offset 위치가 공백 문자(`\s`)이면 해당 공백 런을 선택.
   - 아니면 좌우로 공백(`_isWordBoundary`)이 나올 때까지 확장.
4. `_cursorModel.selection = SelectionRange.fromOffsets(start, end)`.
5. `_cursorModel.offset = end`, textarea 선택 동기화, `focus()`, `_updateCursorPosition()`, `_updateSelection()`.

### 5.5 트리플클릭

`_onClick`에서 클릭 카운트가 3에 도달하면 `_onTripleClick(event)`를 호출한다. `_onTripleClick`은 `event.preventDefault()` 후 `_selectAll()`을 호출해 단락 전체를 선택한다. `_selectAll()` 내부에서 `selectionStart` + `selectionEnd` 이벤트가 발생한다.

### 5.6 `_onMouseDown`의 매핑 경로

`_onMouseDown`은 `_getSourceOffsetFromEvent`로 매핑 오프셋을 얻는다 — **엔진
히트테스트 단일 경로**다(§5.0, §5.1 단계 4). 구 "span 직접 클릭 vs 빈공간 폴백"의
2분기는 히트 레이어 상시화 소거로 소멸했다: 전 클릭이 `getNearestOffsetFromPoint`를
통과하고, 글자 위는 엔진 strict 파트 히트, 빈공간은 nearest 폴백이 동일 함수 내
연속으로 처리한다.

```mermaid
flowchart TD
    A[mousedown — 히트 레이어 hit] --> B["event.preventDefault() (레이어 핸들러 — 네이티브 focus 차단)"]
    B --> C["_getSourceOffsetFromEvent — 엔진 히트테스트"]
    C -->|오프셋 취득| D["_selectionAnchor = sourceOffset"]
    C -->|null — 빈공간| E["rect 내부 가드 → getNearestOffsetFromPoint"]
    E --> F["targetOffset 획득"]
    F --> G["_selectionAnchor = targetOffset"]
    D --> H["mousemove 리스너 등록"]
    G --> H
    H --> I[drag 선택 준비]
```

### 5.7 각주 밴드 포인터 라우팅 (A-4 — 포함 판정·LSC 예외·무-DOM)

각주 본문 영역(밴드)으로의 포인터 진입은 **표시 요소가 아니라 엔진 기하 좌표**로
판정한다. `canvas` 렌더 모드에서 각주용 DOM 노드를 만들지 않는다 — 각주 본문은
canvas가 그리고, DOM 모드의 블록은 `pointer-events: none` 표시 전용이다.

- **포함 판정 단일 소스**: `footnote-layout.ts`의 `getFootnoteBandInclusion(engine, mmX, mmY)`가
  밴드 사각(컬럼 x 범위 × 블록 y 범위) 포함을 판정한다. DOM 변환(`resolveTextFramePpm`·
  rect·scale)은 `utils/note-band-routing.ts`의 `resolveNoteBandFromEvent`가 단일 소스로
  소유한다 — 텍스트 프레임 요소(라우팅)와 `LayoutSelectionController`(캡처 소비 예외)가
  같은 변환·판정을 공유한다. 편집 계층은 판정용 mm를 따로 계산하지 않는다(엔진 우선).
- **포함 판정과 최근접 판정 분리**: `getFootnoteBlockHitFromAreas`(최근접)는 **커서 배치용**
  이며 라우팅에 쓰지 않는다(밴드 밖 본문 클릭을 각주로 오분류하는 B6 방지). 라우팅은
  포함 판정으로 표면을 고르고, 포함된 블록에 한해 최근접 구현을 재사용해 오프셋을
  정한다(거리 계산 복제 금지).
- **LSC 소유권 통일**: `LayoutSelectionController`의 캡처 라우팅은 각주 밴드로 판정되면
  소비를 건너뛴다. 표 스트림의 기존 예외(`data-table-footnote-area`)와 같은 규칙이다.
- **세션 입력 요소 제외**: 편집 중 각주의 입력 요소(textarea) 클릭은 표면 내부 이벤트로
  그대로 둔다(코어가 처리).
- 편집 모드: 밴드 싱글클릭 → 각주 표면 진입. 편집 모드 밖: 싱글클릭 무반응,
  더블클릭 → 편집 모드 진입(본문 텍스트프레임 더블클릭과 동일). 우클릭 →
  일반 프레임 컨텍스트 메뉴에 "본문으로 이동" 통합(`contextMenu` detail에
  `footnoteId` 추가). 계약은 `docs/EDITING_EVENTS.md` "각주 밴드 우클릭"·
  `noteFocusChange` 절과 일치한다.

---

## 6. IME 조합 (한국어, 일본어, 중국어)

IME 입력은 `compositionstart` → `compositionupdate` (여러 번) → `compositionend` 또는 `compositioncancel`의 생명 주기를 가진다.

**엔진 통합 방식**: 조합 중인 텍스트를 `model.textContent`에 즉시 반영하여 `TextFrameEngine`이 라인 넘침(overflow) 계산과 금칙어 규칙 적용에 조합 글자를 포함하도록 한다. 별도의 임시 조합 span을 사용하지 않고, `scheduleRender()`(microtask)로 엔진 재레이아웃을 즉시 트리거하여 글자 위치 변경(금칙어 규칙 등)을 지연 없이 DOM에 반영한다. 엔진이 렌더링한 결과의 조합 범위 span에 밑줄 스타일을 적용한다.

**IME 피드백 마커 계약**: 조합 중 밑줄은 **런 장식(`underline`) 설정과 무관하게 항상 표시된다** — 조합 중임을 사용자에게 알리는 마커다. 밑줄 색상은 런 `underlineColor` → 문단 `underlineColor` → 런 `color` → 문단 `color` 폴백 체인을 따르며 모두 비어 있으면 ColorRegistry 기본색(K100 검정)으로 그려진다. breakline은 기존 런 스타일 폴백 체인을 유지한다(마커 대상 아님). 조합 확정 시 마커는 제거되며, 확정 텍스트에 밑줄이 필요하면 런 장식 주입(`applyInlineStyle`)이 별도로 필요하다.

**표면 무관 단일 계약**: 이 계약은 편집 표면과 무관하게 동작한다 — canvas 편집 모드는 엔진 `getCompositionMarkerRects`의 underline 강제 활성이 소유하고(§6.8), DOM 경로(`renderMode='dom'`)는 `_applyOptimisticDecorations(span, lineMaxFontSize, style, forceUnderline=true)`의 강제 파라미터가 소유한다. 런 장식 경로(optimistic span 생성)는 기본값 `forceUnderline=false`로 런 설정을 따른다 — 같은 문서에서 표면 전환이 밑줄 표시 여부를 바꾸지 않는다. 구 DOM 레거시 경로는 강제 파라미터가 없어 런 underline OFF 시 마커가 생략되는 표면 간 의미론 불일치가 있었다 (감사 DEF-4 — 안 A 채택: 계약 준수).

```mermaid
sequenceDiagram
    participant User as 사용자
    participant TA as textarea
    participant EC as TextEditController
    participant Model as TextFrameEngine
    participant DOM as 렌더링된 span

    User->>TA: 한글 조합 시작
    TA->>EC: compositionstart
    EC->>Model: 선택 영역 삭제(있다면)
    EC->>Model: _compositionBeforeContent 캡처
    EC->>Model: scheduleRender()

    loop 조합 중
        TA->>EC: compositionupdate
        EC->>Model: textContent = before + data + after
        EC->>Model: scheduleRender() (microtask 즉시)
        EC->>DOM: renderText → 조합 글자 렌더링 (위치/금칙어 반영)
        EC->>DOM: postRender → 조합 범위 span에 밑줄 적용
    end

    alt 정상 완료
        TA->>EC: compositionend
        EC->>Model: textContent = textarea.value
        EC->>EC: _clearCompositionUnderline()
        EC->>Model: textFrame.flushRender()
    else 취소
        TA->>EC: compositioncancel
        EC->>Model: textContent = _compositionBeforeContent
        EC->>EC: _clearCompositionUnderline()
    end
```

### 6.1 `compositionstart` 내부 처리

1. `_compositionSession`을 증가시키고 `_isComposing = true`로 설정. `_compositionData = ""` 초기화.
2. 진행 중인 `_debounceTimer`가 있으면 취소하고 즉시 `textFrame.render()`를 호출.
3. 활성 선택 영역이 있으면:
   - `selection.normalized()`로 시작/끝을 구한다.
   - `_compositionStartOffset = normalized.start.textOffset`.
   - 모델에서 선택 영역을 삭제: `model.textContent = deleteTextFromInline(...)` 후 `this._runMap = runMapFromContent(model.textContent)`.
   - `textarea.value`를 갱신하고 선택 영역을 초기화.
4. 활성 선택 영역이 없으면 `_compositionStartOffset = _cursorModel.offset`.
5. `_compositionBeforeContent`를 선택 삭제 후의 `textarea.value`로 캡처.
6. `_cursorModel.selection = null`, `_updateSelection()`.
7. `textFrame.scheduleRender()` 호출 (마이크로태스크 배치).
8. `_updateCursorPosition()` 호출.

### 6.2 `compositionupdate` 내부 처리

1. `_isComposing`이 false면 무시.
2. `model.textContent`에 조합 텍스트 반영 (인라인 런 단락 포함 — string 전용 가드 없음):
   - 조합 중 텍스트는 이전 조합 범위를 `deleteTextFromInline`으로 지우고 새 조합 텍스트를 `insertTextIntoInline`으로 삽입한다. 삽입 위치가 속한 런의 스타일을 이어받는다 (`insertTextIntoInline`의 `insertStyle=undefined` 경로).
   - `model.textContent` 갱신 후 `this._runMap = runMapFromContent(model.textContent)`로 런 맵을 재추출한다.
   - `_compositionData = event.data`.
   - `_cursorModel.offset = _compositionStartOffset + event.data.length`.
3. `_debouncedRender()` 호출 — 조합 중 표시는 **항상 엔진 렌더 경로**다 (§ 4.1.5). rAF 프레임당 1회 병합으로 엔진 layoutText 전체를 재계산하고 renderText diff가 결과를 화면에 반영한다 — wrap·금칙·걸침·정렬이 매 음절 정확히 반영된다.
4. `_updateCursorPosition()`은 **model이 있는 일반 경로에서는 호출하지 않는다** — `_debouncedRender()`가 다음 rAF에서 `flushRender()` → `postRender()` → `_updateCursorPosition()`을 반드시 호출하므로, stale `_mapper`로 새 offset 좌표를 동기 재계산하지 않는다(§ 7.4.2b — 문단 끝 IME 조합 커서 점프 방지). model이 없는 예외 분기에서만 즉시 호출한다.
5. `_emitStyleChange()` 호출.

### 6.3 `compositionend` 내부 처리

1. `_isComposing = false`. `_compositionData = ""`.
2. `_debounceTimer`가 있으면 취소.
3. `composedLength = textarea.value.length - _compositionBeforeContent.length`로 조합 확정 길이 계산.
4. textarea 값과 모델 평문이 불일치하면 `model.textContent = plainToInline(textarea.value, _runMap)`으로 동기화. 이후 `this._runMap = runMapFromContent(model.textContent)`로 런 맵 재추출.
5. 커서 offset 계산: `_cursorModel.offset = _compositionStartOffset + composedLength`.
6. `textFrame.flushRender()` 호출로 전체 재래핑.
7. `_clearCompositionUnderline()` 호출로 조합 중 임시 장식 div 제거.
8. `_updateCursorPosition()` 호출.

### 6.4 `compositioncancel` 내부 처리

1. `_isComposing = false`. `_compositionData = ""`.
2. `model.textContent = plainToInline(_compositionBeforeContent, _runMap)`.
3. `textarea.value = _compositionBeforeContent`.
4. `_cursorModel.offset = _compositionStartOffset`.
5. `textarea.setSelectionRange(_compositionStartOffset, _compositionStartOffset)`.
6. `_debounceTimer`가 있으면 취소.
7. `textFrame.render()` 호출.
8. `_clearCompositionUnderline()` 호출로 조합 중 임시 장식 div 제거.
9. `_updateCursorPosition()` 호출.
10. `_manager._notifyTextChange(this)` 호출.
11. `_manager._notifyCursorMove(this)` 호출.

### 6.5 blur/visibilitychange 중 조합 처리

조합 중에 포커스를 잃거나(`blur`) 탭을 전환(`visibilitychange`, `document.hidden`)하면 조합은 **취소되지 않고 완료**로 처리된다.

- `_resetCompositionState()`로 조합 상태를 초기화 (`_isComposing = false`, `_compositionData = ""`).
- `composedLength = textarea.value.length - _compositionBeforeContent.length`로 조합 확정 길이 계산.
- textarea 값과 모델 평문이 불일치하면 `model.textContent = plainToInline(textarea.value, _runMap)`으로 동기화 후 `this._runMap = runMapFromContent(model.textContent)`.
- `composedLength`로 커서 offset 갱신.
- `_debounceTimer`가 있으면 취소.
- `textFrame.render()` 호출.
- `_updateCursorPosition()` 호출.

### 6.6 조합 중 키보드 제어

`_onKeydown`은 `_isComposing`이 true일 때 다음 키를 특별 처리한다.

- 화살표 키(`ArrowLeft`, `ArrowRight`, `ArrowUp`, `ArrowDown`, `Home`, `End`, `PageUp`, `PageDown`):
  - `event.preventDefault()`.
  - `textarea.setSelectionRange(_compositionStartOffset, _compositionStartOffset)`로 textarea 커서를 조합 시작 위치로 이동. 이는 브라우저에 조합을 시각적으로 취소하도록 신호를 보낸다.
- `Escape`:
  - `event.preventDefault()`.
  - `_isComposing = false`.
  - 이 상태에서 `compositionend`나 `compositioncancel`이 추가로 발생할 수 있다.

### 6.7 조합 중 동작 요약

- 조합 중인 텍스트를 `model.textContent`에 즉시 반영하여 엔진이 라인 넘침 계산과 금칙어 규칙 적용에 조합 글자를 포함하도록 한다.
- 조합 중 표시는 **항상 엔진 렌더 경로**다: `compositionupdate`마다 `model.textContent`를 갱신하고 `_debouncedRender()`(rAF 프레임당 1회 병합)로 엔진이 조합 텍스트를 일반 텍스트로 렌더링한다 — 글자 위치 변경(금칙어 규칙, 라인 넘침/wrap)이 즉시 반영되며, 조합 중에도 다음 라인으로 랩되어 라인 밖 밀어남이 없다. 조합 중 optimistic span은 존재하지 않는다 (라인 폭 경계를 모르는 DOM 밀어내기 사이드채널 제거 — § 4.1.5).

### 6.8 canvas 편집 모드에서의 조합 (렌더 모드 = 편집 표면 — TEXT_ENGINE.md §28.1 통합 계약)

편집 표면은 **renderMode를 따른다** — `renderMode='canvas'`(기본, `src/constants/defaults.ts` — `DEFAULT_PARAGRAPH_RENDER_MODE`)이면 포커스 문단도 canvas 렌더로 편집한다. 구 이원 상수(`DEFAULT_CANVAS_EDITING`)와 유효 편집 모드 관문(`effectiveEditMode`)은 2026-09-17 소거되었다. 조합은 다음 차이점을 제외하고 §6과 동일하다:

- **조합 본문**: 기존과 동일 — `model.textContent` 즉시 커밋 설계 덕분에 엔진 `drawList`에 조합 텍스트가 포함되어 canvas 페인트에 반영된다 (추가 작업 없음).
- **조합 밑줄**: DOM span 밑줄(`_applyCompositionUnderline` — span 쿼리·장식 div 삽입) 대신 **엔진 게터 기반 overlay**가 그린다. 엔진 `TextFrameEngine.getCompositionMarkerRects(sourceOffset, length)`가 조합 범위의 마커 rect(지면 절대 mm, `_computeDecorations`와 동일 기하·트랙 병합 규칙, underline 강제 활성)를 단일 소스로 산출하고, 컨트롤러 `_renderCompositionOverlay`는 **mm→px 변환과 shadow overlay 배치만** 수행한다(RULES §3 엔진 단일 소스 — 구 구현의 컨트롤러 조립 경로는 px top에 lineMaxFs(mm)를 단위 혼용으로 더해 글자 상단 ~30%에 선이 그려지는 결함을 만들었다(실측: decoTop 3.76px vs 하단 기대 14.88px) — 조립 경로 소거로 재발 구조적으로 방어). shadow root 소유 절대 배치 div(`<x-layout-selection>`과 동일 패턴). **underline은 IME 피드백 마커로 런 장식 미설정 조합에서도 항상 그려진다**(§6 마커 계약 — DOM 경로와 동일 게이트), breakline은 런 설정 ON일 때만 그려진다. 해제는 `_clearCompositionUnderline`의 표면 무관 단일 관문(`_removeCompositionOverlay`)이 소유한다 — compositionend/cancel/blur/destroy가 모두 이 관문으로 수렴한다. **오프셋 공간 계약**: `getCompositionMarkerRects` 입력은 **프레임-로컬 plain 오프셋**(`getCharRect`와 동일 — contentFrom 미포함)이다. 컨트롤러는 story 절대 커서 공간 오프셋(`_compositionStartOffset`)을 `start - model.contentFrom`으로 로컬 환산 후 전달한다 (`_applyCompositionUnderline`의 DOM 경로와 동일 변환). story 절대를 원 전달하면 스레드 2번째 프레임(contentFrom > 0)부터 조합 밑줄이 overset(숨김) 라인의 잘못된 위치에 그려진다 (실측: frame2 contentFrom=1112, story 오프셋 원 전달 시 deco가 빈 rect 산출 — `verify-canvas-thread-editing.mjs` CT-1b가 잠근다). **문단 스타일 교차 전파**: 교차 선택에서 `applyTextStyle({}, paragraphPatch)`의 문단 전용 필드(ParagraphStyle 소속)는 anchor와 선택이 닿는 타 프레임 모두에 반영되며 textStyle에 오주입되지 않는다 (구 textPatch→ParagraphStyle 캐스팅 합병 소거 — CT-4/CT-4b가 잠근다).
- **optimistic span**: canvas 편집 모드에서는 생성 자체를 스킵한다 — 커밋 전 시각 피드백은 `_debouncedRender`의 엔진 drawList 재생성·페인트가 담당하며(rAF 1프레임 지연 수용), 조합은 엔진 커밋 설계라 본문 갭이 없다.
- **커서/선택**: mapper가 엔진 게터(`getCharRect`/`getOffsetFromPoint`/`cursorLineRanges`) 단일 경로이므로 DOM 모드와 동일 px 좌표로 배치된다. 컬럼 부재 폴백(`getLineRect`/`getFirstColumnRect`)도 엔진 게터(`genLineStyle`/`columnContents`) 기반으로 동작한다. **좌표 공간 계약**: `genLineStyle().top`은 **문단 로컬 mm**(`alignOffsetMm + 누적 lineHeight` — `parentAbsRect.absTop` 미포함)이므로 폴백은 이 값을 그대로 `× ppm` 변환한다 (absTop 감산 금지 — 감산하면 absTop>0 문단에서 커서가 문단 rect 위 음수 top에 배치된다. `getCharRect().top`은 지면 절대 mm라 감산이 정당하다 — 두 게터의 공간이 다르다. `verify-canvas-thread-editing.mjs` CT-2/CT-3가 잠근다).
- **DOM 전환**: `renderMode='dom'`을 설정하면 DOM span 트리가 편집 표면이 된다 — optimistic span·조합 span 밑줄 등 DOM 전용 메커니즘이 활성된다. 표면은 문단 단위로 renderMode를 따른다.
- `postRender()`에서 조합 범위 `[_compositionStartOffset, start + _compositionData.length)`의 엔진 렌더링 span에 underline/breakline 장식 선 div를 적용한다 (`_applyOptimisticDecorations` — CSS `text-decoration`이 아닌 엔진 mm rect 규칙).
- 조합 종료(`compositionend`/`compositioncancel`) 시 `_clearCompositionUnderline()`로 모든 span에서 조합 중 임시 장식 div(`div[data-deco-key^="opt-"]`)를 제거한다.
- 조합 중에 화살표 키를 누르면, 조합을 시각적으로 취소하고 `textarea` 커서를 조합 시작 위치로 되돌린다.
- `Escape` 키를 누르면 조합 상태를 해제한다. `model.textContent`는 조합 전 내용으로 복원된다.

---

## 6A. RunMap — 인라인 스타일 편집 데이터 구조

`src/edit/run-map.ts`는 textarea(평문만 다룸)와 인라인 런 `model.textContent`(`(string | TextInlineData)[]`) 사이의 매핑을 담당한다. 편집기는 항상 평문을 다루고, 스타일은 별도의 런 맵으로 관리한다.

### 6A.1 데이터 구조

```ts
type RunEntry = {
  start: number;  // 런 시작 오프셋 (평문 기준, 포함)
  end: number;    // 런 종료 오프셋 (평문 기준, 미포함)
  style: TextInlineStyle | undefined;  // undefined면 문단 기본 스타일
};

type RunMap = RunEntry[];
```

### 6A.2 변환 함수

| 함수 | 설명 |
|------|------|
| `plainToInline(text, runMap)` | 평문 + 런 맵 → 엔진 content 배열. `runMap`이 덮지 않은 구간(런 갭, 맵 앞/뒤)은 기본 스타일 텍스트로 채운다. `data` setter 복원/undo-redo 등 전체 재구축 경로에서 사용. |
| `inlineToPlain(content)` | 엔진 content → `{ text, runMap }`. 컨트롤러 생성 시 초기 런 맵을 구축하고, `postRender()`에서 model과 textarea 불일치 검사에 사용한다. |
| `runMapFromContent(content)` | 엔진 content → `RunMap` (평문 문자열 생성 생략). 모든 텍스트 입력/삭제/IME 확정 후 `model.textContent` 갱신 직후 호출하여 런 맵을 content에서 재추출한다. `model.textContent`가 단일 소스이고 런 맵은 그 투영(projection)이다 — delta-sync(`shiftRunMap`)가 런 경계에서 발생시키던 불일치를 회피한다. |
| `getStyleAtOffset(runMap, offset)` | 오프셋이 속한 런의 스타일 반환. `currentStyle`이 커서 위치의 유효 스타일을 계산할 때 사용. |
| `applyStyleToRange(runMap, start, end, style)` | 범위에 스타일 적용. 기존 런 경계를 가로지르면 분할하고, 인접 동일 스타일 런은 병합. `applyInlineStyle`/`toggleInlineStyle`이 사용. |
| `adjustStyleInRange(runMap, start, end, paragraphTextStyle, field, adjust)` | 범위에 수치형 필드를 **per-run 상대 증감**. 각 런의 현재값(오버라이드 없으면 문단 effective)을 `adjust`에 전달해 run별 결과 주입 — 혼합 선택의 런 간 상대 차이 보존. 스타일 단축키(§4.1.6)의 크기/자간/장평/공백 조절이 사용. |
| `shiftRunMap(runMap, at, delta)` | `at` 위치 이후의 런 offset을 `delta`만큼 이동. 걸친 런은 `end`만 이동(삽입 시 연장, 삭제 시 단축). **더 이상 편집 핫패스에서 사용하지 않는다** — `runMapFromContent` 재추출이 동기화 단일 경로다. 런 경계(`at === entry.end`)에서 갭을 만들어 삽입 텍스트가 plain으로 처리되는 불일치가 있었다. |
| `mergeAdjacentSameStyle(runMap)` | 인접 동일 스타일 런 병합 + 빈 런 제거 (정규화). |
| `normalizeRunMap(runMap, paragraphTextStyle)` | 문단 유효 텍스트 스타일 기준 정규화. 상세는 § 6A.5. |
| `resolvePatchAgainstInherit(patch, inheritStyle)` | patch를 상속 기준으로 해석 — inherit 동등 필드와 undefined 필드를 제거한 patch 반환. 상속 회귀 규칙의 첫 단계 (§ 6A.5.1). |
| `stripRunFields(runMap, fields)` | 모든 런에서 지정 필드의 오버라이드 제거 + 빈 런 해제 + 병합. 상속 회귀 실행 (§ 6A.5.1). |

### 6A.3 편집 동기화 흐름

모든 텍스트 변경 경로는 **① `model.textContent`를 `insertTextIntoInline`/`deleteTextFromInline`으로 갱신 → ② `this._runMap = runMapFromContent(model.textContent)`로 런 맵 재추출** 순서를 유지한다. `model.textContent`가 단일 소스이고 런 맵은 그 투영이다 — delta-sync(`shiftRunMap`) 경로를 사용하지 않는다.

| 경로 | `model.textContent` 갱신 | 런 맵 동기화 |
|------|------------------------|-------------|
| `_onInput` (삽입/삭제/교체, 선택 없음) | `insertTextIntoInline(deleteTextFromInline(...), spliceAt, insertedText)` | `runMapFromContent` |
| `_onInput` (선택 영역 대체/삭제) | `insertTextIntoInline(deleteTextFromInline(...), startOffset, inserted)` | `runMapFromContent` |
| `_replaceSelection` | `insertTextIntoInline(deleteTextFromInline(...), start, replacement)` | `runMapFromContent` |
| IME 조합 (`compositionupdate`) | `insertTextIntoInline(deleteTextFromInline(...), start, data)` | `runMapFromContent` (매 자모) |
| IME 확정 (`compositionend`) | textarea 값으로 `plainToInline` 후 (불일치 시) `runMapFromContent` | `runMapFromContent` |
| 조합 취소 (`compositioncancel`) | `plainToInline(_compositionBeforeContent, _runMap)` 원본 복원 | `runMapFromContent` (복원 후) |
| `applyInlineStyle` / `toggleInlineStyle` | `plainToInline(textarea.value, applyStyleToRange(runMap, ...))` | `plainToInline` 결과에서 `runMapFromContent` |
| `applyTextStyle` (상태 기반 라우팅) | 커서 상태별 상이 — 상세는 § 6A.5.1 판별표 | `runMapFromContent` |

**불일치 안전망**: `postRender()`는 `inlineToPlain(model.textContent)` 결과가 `textarea.value`와 다르면(외부에서 `data` setter로 content를 교체한 경우 등) textarea와 런 맵을 모두 model 기준으로 재동기화한다.

### 6A.5 정규화 (normalize)

`normalizeRunMap(runMap, textFrameEffectiveTextStyle)`은 런 맵을 문단 기본 스타일 기준으로 정규화한다:

1. **런 해제**: 런에 정의된 모든 필드가 문단 유효 텍스트 스타일과 동일하면 `style: undefined`로 복귀 — 문단과 차이가 없는 런은 인라인 구조를 유지할 의미가 없다. 런의 일부 필드만 문단과 같고 다른 필드가 다르면 유지한다(전체 해제만 수행; 필드 단위 정리는 캐스케이드가 담당 — § 6A.5.1).
2. **병합**: 인접 동일 스타일 런을 병합한다.

정규화는 텍스트 길이를 바꾸지 않으므로 오프셋이 불변이며, 다음 시점에 자동 수행된다:

- 포커스 획득 시 (`_onFocus` → `normalizeNow`)
- blur 시 (`_onBlur` → `normalizeNow`)
- `applyTextStyle` 주입 후

정규화 결과에 `style: undefined` 런과 무스타일 구간이 인접하면 `mergeAdjacentSameStyle` 규칙으로 하나로 합쳐진다. 최종 content 배열은 항상 최소 런 형태를 유지한다: 런이 전혀 없으면 단일 `string`, 있으면 `(string | TextInlineData)[]`.

#### 6A.5.0 content 셸(shell) 정규화 — `normalizeInlineContent`

러 맵이 정규화된 상태여도 저장된 content 배열에는 오래된 편집 경로가 남긴 **스타일 없는 셸 객체**(`{ content: "s" }` 뿐인 `TextInlineData`)가 누적되어 있을 수 있다. 셸은 런 맵상 `style: undefined` 런과 동등하므로 `normalizeRunMap`의 맵 비교로는 감지되지 않는다(early return 경로). 이를 정리하는 두 층:

- **근원 차단** (`mergeInlineItems`, run-map.ts): 스플라이스 경로(`spliceTextIntoRuns`)가 삽입을 `{ content, textInlineStyle: undefined }` 객체로 push해도, 정규화 단계에서 셸을 일반 문자열로 환원하고 인접 문자열과 병합한다. 타이핑 경로는 더 이상 셸을 생성·누적하지 않는다.
- **기존 데이터 정리** (`normalizeInlineContent` + `normalizeNow`): `normalizeNow`는 런 맵 비교에 더해 `normalizeInlineContent(model.textContent)` 결과를 content 기준으로도 비교한다. 셸이 감지되면 content를 재구축해 저장된 데이터를 정리한다 — 포커스 획득/blur 시점에 기존 오염 데이터가 자동 병합·해제된다.

`normalizeInlineContent`는 텍스트 길이를 변경하지 않으므로 커서/selection 오프셋은 불변이다.

### 6A.5.1 `EditManager.applyTextStyle` — 스타일 주입 라우팅

호스트 프로그램은 **인라인 데이터를 직접 생성하지 않는다.** 텍스트/문단 스타일 주입은 `EditManager.applyTextStyle(textPatch?, paragraphPatch?)` 단일 진입점이 편집 상태를 판별하여 대상을 결정한다. 편집컨트롤러가 존재하는 DOM 레이어에서 스타일 주입의 책임을 가진다 (엔진은 순수 계산만 담당).

#### 엔진 우선 원칙과의 관계 (중요)

스타일 주입 파이프라인의 각 단계와 책임 계층:

| 단계 | 수행 계층 | 설명 |
|------|----------|------|
| 런 맵 갱신 (`applyStyleToRange`, `runMapFromContent`) | 편집 계층 (`run-map.ts`) | textarea 평문 ↔ 인라인 런 매핑은 편집 도메인의 데이터 구조다. 엔진은 이 맵을 모른다. 텍스트 입력/삭제 후에는 `runMapFromContent(model.textContent)`로 content에서 재추출하고, 스타일 주입 후에는 `applyStyleToRange`로 갱신한다. |
| **문단 기본중복 필드 정리** (주입 후 `effectiveTextStyle`와 동일해진 필드의 런 제거) | **편집 계층** (`TextEditController._applyTextStyle`, runMap 위에서 수행) | **의도된 편집 영역 배치다.** 이 정리는 편집 정책(사용자 주입의 해석)이며, 엔진이 받는 것은 정규화가 끝난 런 배열이다. `run-map.ts`/컨트롤러에 두는 것이 계층 규약에 부합 — `normalizeRunMap`에 흡수하지 않는다. |
| `model.textContent = plainToInline(text, runMap)` | 편집 → 엔진 경계 | 편집 계층의 유일한 엔진 반영 지점. 여기까지만 데이터를 만들고 |
| 래핑/금칙어/컬럼 배치 (`layoutText`) | **엔진** (`TextFrameEngine`) | 엔진이 단일 소스. DOM은 관여하지 않는다 |
| 렌더링 (`columnContents` 소비, span 스타일 적용) | DOM (`column.element.ts`) | 엔진 출력(`TextLineData.parts[].inlineStyles`)의 디스플레이만 |

즉 **새 인라인 영역(런)은 반드시 엔진에 반영되며**(`model.textContent` 경유 — `TextFrameEngine.textContent` setter가 `_dirty` 플래그 후 `layoutText()`가 재계산), **스타일 주입은 엔진을 경유**해 데이터가 갱신되고 **DOM은 엔진의 출력(`columnContents`)을 표시만 한다.** 편집 계층이 수행하는 런 맵 가공(위 표 2·3행)은 엔진에 도달하기 전 편집 데이터를 정형하는 단계로, `AGENTS.md`의 "엔진 우선, 단일 소스" 원칙과 충돌하지 않는다 — 엔진은 언제나 정규화 완료된 `TextInlineData[]`만 입력받는다.

> ⚠️ 유지 보수 규칙: `normalizeRunMap`(run-map.ts)은 "런 전체 해제 + 인접 병합"만 담당하고, "문단 기본과 동일해진 개별 필드의 제거"는 `TextEditController._applyTextStyle`(selection 경로와 캐스케이드 경로 2곳)이 담당한다. 이 책임 분할을 run-map.ts로 흡수하거나 엔진으로 옮기지 않는다 — 편집 정책은 편집 계층에 둔다.

#### 판별표

| 편집 상태 | 인라인 가능 필드<sup>※1</sup> | 인라인 불가 필드<sup>※2</sup> |
|-----------|------------------------------|------------------------------|
| 텍스트편집모드, 포커스 + **selection 있음** | 선택 범위에 런 주입 (`applyStyleToRange`). 이미 런이 있으면 **새 런을 만들지 않고 해당 필드만 오버라이드** | textFrame |
| 텍스트편집모드, 포커스 + selection 없음 | **textFrame 자체 스타일** 수정 + 명시 주입 필드를 **내부 모든 런에 캐스케이드** (커서 위치와 무관) | textFrame |
| 포커스 없음 + **textFrame / textFrame-frame selected (단일·복수 모두)** | **선택된 모든 대상**의 textFrame 자체 스타일 수정 + 명시 주입 필드 전체 캐스케이드. lock된 대상은 스킵. 하나라도 성공하면 `true` | textFrame |

> ※1 인라인 가능 필드: `fontFamily`, `fontSize`, `fontWeight`, `fontStyle`, `color`, `letterSpacing`, `widthRatio`, `spaceRatio` (TextInlineStyle에 존재)
> ※2 문단 전용 필드: `textAlign`, `lineGap`, `lineGapMode`, `verticalAlign`, `spaceBefore`, `spaceAfter`, `leftIndent`, `rightIndent`, `firstLineIndent`, `hangingPunctuation`, `wordWrap` (ParagraphStyle 소속) — **항상 textFrame(또는 커서 블록)에 적용** (`applyTextStyle({}, { firstLineIndent: 4 })`)

#### textFrame-frame 선택 시 대상 결정 (단일·복수)

- `content-type='text-frame'` frame는 바로 하위에 textFrame를 **하나만** 가진다.
- selected 요소가 textFrame이면 그 textFrame, content-type='text-frame' frame면 그 frame의 `contentElement`(단일 textFrame)가 주입 대상이다.
- **복수 선택이면 모든 selected 요소가 대상이다** — 마키/Shift+클릭으로 여러 textFrame-frame를 선택한 뒤 주입하면 각 frame의 textFrame에 순회 적용된다.
- lock된 frame(또는 lock 조상을 가진 textFrame)는 스킵하며, 나머지는 정상 적용된다. 부분 성공이 허용되어 **하나라도 적용되면 `true`**를 반환하고, 적용 가능한 대상이 하나도 없으면 `false`를 반환한다.
- content-type이 textFrame가 아닌 frame(이미지, 그룹 등)가 선택에 포함되면 그 요소는 무시된다.

#### 상속 회귀(inherit revert) 규칙

호스트 UI가 서브모듈에 스타일을 전달할 때 **inherit 동등성 체크를 직접 수행할 필요가 없다** — `applyTextStyle`이 다음 규칙으로 처리한다. (`layout-ui`의 `applyPopoverTextStyle`이 하던 "inherit과 같으면 delete"를 서브모듈이 흡수한다.)

| 전달 값 | 해석 | 동작 |
|---------|------|------|
| patch 값 === 대상 textFrame의 `inheritStyle` 같은 필드 | "사용자가 기본값을 골랐다" | 오버라이드를 생성하지 않고, 기존 오버라이드를 **제거** (기본으로 회귀) |
| patch 필드 값이 **`undefined`** (명시 전달) | "해당 필드의 오버라이드를 취소" | 기존 오버라이드 **제거** |
| patch 값이 inherit과 다른 정의된 값 | 일반 주입 | 기존 규칙대로 런/textFrame에 주입 |

- 제거는 `stripRunFields`로 수행: **모든 런**에서 해당 필드를 delete하고, 빈 스타일 런은 해제, 인접 동일 런 병합.
- textFrame 자체 스타일에는 "inherit과 동일한 값"을 명시로 저장하지 않는다 — `resolvedTextPatch`/`resolvedTextFramePatch`가 이미 inherit 동등 필드를 제거한 상태로 병합된다.
- 구현: `run-map.ts`의 `resolvePatchAgainstInherit()` (patch 정리) + `stripRunFields()` (런 필드 제거).

> ⚠️ **구현 시 주의 (Partial 함수 함정)**: "undefined 전달" 판별은 반드시 `Object.prototype.hasOwnProperty.call(textPatch, field)`로 **명시 전달** 여부를 먼저 확인해야 한다. `Partial` 객체의 미정의 필드도 `undefined`이므로 이 체크가 없으면 patch에 없는 모든 인라인 필드가 전체 런에서 삭제되는 재앙이 발생한다.

**selection 경로와 textFrame 선반영의 상호 배타**: selection 주입 시 인라인 가능 필드를 textFrame 자체 스타일에 먼저 반영하면 안 된다 — `effectiveTextStyle`이 런 값과 동일해져 `normalizeRunMap`이 방금 만든 런을 해제해버린다. textFrame 반영은 (a) 캐스케이드(selection 없음) 경로의 인라인 가능 필드, (b) 인라인 불가 필드에서만 수행한다.

#### 캐스케이드(cascade) 동작

selection 없이 textFrame 스타일을 수정할 때(포커스 유무 무관), **사용자가 명시적으로 주입한 필드만** textFrame 내부 **모든 인라인 런**에 일괄 적용된다:

- 예: `applyTextStyle({ fontFamily: 'Batang' })` → `textFrame.textStyle.fontFamily = 'Batang'` + 모든 런의 fontFamily가 'Batang'으로 교체. 런의 fontSize/색 등 **다른 필드는 유지**.
- 이는 textFrame 레벨 변경의 시각적 결과가 전체 텍스트에 반영되도록 하기 위함이다 — 런이 fontFamily 오버라이드를 가지면 문단 폰트 변경의 영향을 받지 않기 때문.

#### 캐스케이드 후 필드 정리

캐스케이드로 런 필드가 **주입 후의** 문단 기본값과 동일해지면 해당 필드는 런에서 **제거**된다 (문단 기본을 따르는 중복이므로). 비교는 반드시 textFrame 스타일 갱신 **이후**의 `effectiveTextStyle`로 수행한다 — 갱신 전 값으로 비교하면 캐스케이드로 기본과 같아진 필드가 런에 남는 버그가 발생한다.

> 예: 문단 기본 fontSize 4, 런 A = `{ fontSize: 7 }`. `applyTextStyle({ fontSize: 7 })`을 실행하면 문단 기본이 7이 되고 캐스케이드로 런의 fontSize도 7이 된다. 주입 후 기본(7)과 비교하므로 런의 fontSize 필드는 제거되고, 런에 다른 차이 필드가 없으면 `normalizeRunMap`이 런을 완전히 해제한다.

#### 테이블 셀 선택과의 경계 (TD 누락 아님)

셀 클릭 시 `LayoutSelectionController._findSelectableFrameFromEvent`는 **TD 자체가 아니라 TD 내부의 frame를 반환**한다 (`el.items[0]`). 따라서 `_selectedLayouts`에 들어가는 것은 frame이며, frame의 `contentType === 'text-frame'`이면 `_resolveSelectedTextFrameTargets`가 정상 처리한다 — `LayoutTableCellElement`를 별도 처리하지 않는 것은 누락이 아니라 구조상 불필요하다.

| 선택 요소                                      | 주입 처리                                                  |
| ---------------------------------------------- | ---------------------------------------------------------- |
| 셀 내부 frame (content-type='text-frame') — 셀 클릭의 기본 결과 | 정상 주입 ✓                                                |
| **빈 셀** (frame 없음 — 유일하게 TD 자체가 selected) | textFrame가 없어 텍스트 스타일 대상이 아님 → 스킵 (의도됨) |
| 셀 블록 선택 (`TableKeyboardController`, `cellSelectionChange`) | `_selectedLayouts`에 오지 않는 별도 상태. 호스트 UI도 텍스트 스타일 팝오버를 셀 블록에 적용하지 않으므로 미지원 유지 — 회귀 아님 |

> 셀 블록 선택에 텍스트 스타일 주입이 필요해지면 별도 스펙으로 추가해야 한다 (셀 집합 → 각 셀의 textFrame 수집이 필요).

#### undo/redo 스냅샷과 런 배열 — 스냅샷은 자연 반영, 복원에는 가드 우회 필요

**스냅샷 반영은 자동이다.** 런 배열(`TextInlineData[]`)은 `TextFrameEngine.extractData`가 `TextFrameData.content`에 원본 그대로 담아 반환하므로(순수 JSON 구조 — 직렬화 무손실), 호스트가 `element.data`(PageData)를 스냅샷으로 찍으면 런 구조가 별도 처리 없이 포함된다. 텍스트 입력/삭제/IME/스타일 주입 등 모든 편집 경로가 `model.textContent = plainToInline(...)`으로 끝나므로 직렬화 시점의 런 구조는 항상 최신이다.

**복원 경로(`element.data = snapshot`)에서의 런 구조 보존:**

- `textFrame.data` setter가 `_sourceContent = data.content` + `_model.textContent = data.content`로 런 배열을 반영한다.
- `TextEditController`가 재생성되면 생성자가 `inlineToPlain(model.textContent)`로 런 맵을 모델에서 재구축한다 — 스냅샷의 런 스타일 유지.
- 기존 컨트롤러 재사용 시 `postRender()`의 불일치 안전망(`modelText !== textarea.value`)이 런 맵을 model 기준으로 재동기화한다.

**⚠️ 호스트 구현 주의 — 편집 중 복원의 `isEditingThis` 가드:**

`textFrame.data` setter는 `manager.focusedTextFrame === this`이면 **편집 컨트롤러의 `applyExternalContent(content)`로 위임한다**. 이 경로는 model.textContent 갱신과 함께 편집 상태(textarea/런 맵 재구축, 커서·selection 클램핑)까지 재동기화하되, **어떤 편집 이벤트도 발행하지 않는다** — 주 용도가 undo/redo 복원이므로 주입 자체가 새 변경으로 기록되어 히스토리 스택을 오염하는 것을 방지한다. 렌더 갱신(`render-complete`)만 발생한다. 편집 중 외부 주입(pageData 재주입, undo 복원 등)은 포커스 유지 상태에서 정상 반영된다. IME 조합 중에는 조합 커밋과 충돌하지 않도록 무시된다(조합 종료 후 다음 주입부터 적용).

편집 중 주입 시 `textFrame.data` setter는 즉시 `layout()`을 수행하지 않는다(`_promoStructureChanged` + `scheduleRender()`만). 이 시점 부모 FrameEngine의 `childEngines`에 이전 트리가 남아 있어 `_layoutStructure`의 existing 교체가 방금 갱신한 model을 구 content의 엔진으로 되돌릴 수 있기 때문이다 — 상위(`page.data` setter)의 최종 `layout()`이 모든 자식 갱신 완료 후 엔진 트리를 재구축한다.

단, 컨트롤러가 없는 상태(editableText 미활성)에서 포커스만 있는 경우는 기존과 같이 `model.textContent = data.content` 직접 반영을 유지한다. 호스트가 취하는 blur→복원→재포커스 순서(권장)와 별개로 편집 중 주입은 위 위임 경로로 안전하다:

1. `manager.blurTextFrame()` — (권장) 가드 상태 명시적 정리
2. `element.data = snapshot.pageData` — 런 배열 포함 전체 복원 (`applyExternalContent` 경로)
3. `manager.focusTextFrame(focusedTextFrameId, { selection })` — 커서/selection 재복원 (스냅샷의 `cursorOffset`/`selectionOffsets` 이용)

추가 방어: 복원 후 커서 오프셋이 새 content 길이를 초과하면 컨트롤러의 오프셋 클램프(`setCursor`의 maxOffset 처리)가 방어한다. 런 배열이 바뀌어도 평문 오프셋 체계는 유지되므로, 길이가 다른 스냅샷(텍스트 편집 undo)에서만 클램프가 발동한다.

**회귀 테스트 체크리스트** (호스트 마이그레이션 시):
1. 스타일 주입 후 스냅샷 → undo → 런 스타일이 스냅샷 시점으로 복원되는지
2. 텍스트 편집 중(포커스 유지) undo → content와 런 배열이 모두 복원되는지 (가드 우회 확인)
3. 복원 후 커서 오프셋이 content 길이 내로 클램프되는지
4. 복원 후 즉시 타이핑 → `_runMap`이 복원된 런 구조와 일치하는지 (`_onInput`이 올바른 before를 계산하는지)

#### 커서/selection 보존

스타일 주입과 정규화는 텍스트 길이를 변경하지 않는다. 처리 전 `_cursorModel.offset` / `selection`을 캡처하고, 처리 후 동일 오프셋으로 복원하며 `textarea.setSelectionRange`와 커서/selection DOM을 재동기화한다.

#### 커밋 선행 불변식 (중요)

`textContent`/`textStyle`/`paragraphStyle` 등 TextFrameEngine 개별 setter는 `_dirty` 플래그만 설정하고, 커밋(`layoutText()` → `_dirty = false`)은 `textFrame.render()`에서 수행된다. dirty 상태에서 `extractData`/`printPostData`를 읽으면 `createDirtyError`가 throw된다 (`src/engine/types.ts` Dirty Guard).

따라서 **스타일 주입 경로는 이벤트 styleChange/textChange를 dispatch하기 전에 반드시 커밋을 완료해야 한다** — 이벤트 리스너는 동기적으로 `element.data` getter(→ extractData 체인)를 읽을 수 있다. 주입 후 `scheduleRender()`(microtask 지연) 대신 `flushRender()`(동기 렌더링 = 즉시 커밋)를 사용한다:

- `TextEditController._applyTextStyle` / `_applyInlineStyle` / `_toggleInlineStyle` / `normalizeNow`
- `EditManager._applyTextFrameLevelStyle` (focus 없는 selected 경로)

일반 타이핑 경로(`_onInput` 등)는 rAF 디바운스(`_debouncedRender`)를 유지하되, `textContent` 커밋 전에 리스너에 `extractData`를 노출하는 이벤트를 발행하지 않도록 유지한다. dirty 가드와 편집 계층의 책임 분할은 유지 보수 규칙에서 변경하지 않는다.

#### 내부 구성 요소

| 구성 요소 | 파일 | 역할 |
|-----------|------|------|
| `EditManager.applyTextStyle` | `src/edit/edit-manager.ts` | 진입점. 편집 상태 판별 후 컨트롤러 위임 or selected 경로 직접 처리 |
| `EditManager._resolveSelectedTextFrameTargets` | 同 | selected textFrame / textFrame-frame → 대상 textFrame 목록 수집 (복수·lock 스킴) |
| `EditManager._applyTextFrameLevelStyle` | 同 | 컨트롤러 없는 selected 경로: 부분 업데이트 + 캐스케이드 + 정규화 |
| `TextEditController._applyTextStyle` | `src/edit/text-edit-controller.ts` | 포커스 있는 2방향 라우팅(selection/캐스케이드) 실행 + 커서/selection 보존 |
| `TextEditController.normalizeNow` | 同 | 런 맵 정규화 + content 재구성 + 커서/selection 보존. 포커스/blur 시 자동 호출 |

#### React 계층

`useEditManager` 훅이 `applyTextStyle(textPatch?, paragraphPatch?)`를 노출한다. React 호스트 UI(툴바 등)는 이 메서드만 호출하면 된다.

### 6A.6 사용 예시

```ts
// EditManager API로 선택 영역에 스타일 적용
const manager = layoutDocEl.editManager;
manager.applyInlineStyle({ color: 'red', fontSize: 7 });

// 토글 (선택 전체가 이미 700이면 제거)
manager.toggleInlineStyle('fontWeight', 700);

// ─── applyTextStyle: 상태 기반 스타일 주입 ───

// 텍스트편집모드에서 selection 없으면 textFrame + 전체 캐스케이드 (커서 위치 무관)
manager.applyTextStyle({ fontFamily: 'Batang' });

// 정렬/행간 등 인라인 불가 필드는 항상 textFrame에 적용
manager.applyTextStyle({}, { textAlign: 'center', lineGap: 1.8 });

// 동시 주입: 컬러(인라인 가능) + 정렬(인라인 불가) — 커서 상태로 각각 라우팅
manager.applyTextStyle({ color: 'darkred' }, { textAlign: 'right' });

// 레이아웃 편집 모드 등 포커스 없이 frame/textFrame가 selected인 상태라면
// 동일 호출이 대상 textFrame의 자체 스타일을 수정 + 전체 캐스케이드한다
const frame = manager.selectedLayouts[0];
manager.applyTextStyle({ fontWeight: 500 });
```

---

## 7. 렌더링 생명 주기와 `TextEditController`

### 7.1 `textFrame.render()` 호출 시 흐름

`LayoutTextFrameElement.render()`는 다음 단계로 실행된다.

1. `_structureDirty` 플래그를 확인.
   - true면 `this._model.resetIncrementalState()` → `this._model.layoutStructure()` → `this._model.layoutText()` 순서로 실행. 그 후 `_structureDirty = false`.
   - false면 `this._model.layoutText()`만 실행.
2. `this._model.overflow > 0`이면 `render-error` CustomEvent를 디스패치한다.
3. 라인 수 변화를 체크. `lineCountBefore`와 `lineCountAfter`, `overflowBefore`와 `overflowAfter`를 비교.
4. `needsFullRecreate`를 결정:
   - `wasStructureDirty`가 true이거나
   - `lineCountBefore === -1`이거나
   - `lineCountBefore !== lineCountAfter`이거나
   - `overflowBefore !== overflowAfter`이면 true.
5. `needsFullRecreate`가 true면:
   - `replaceChildren()`으로 기존 컬럼 제거.
   - `columnContents` 길이만큼 새 `<x-layout-column>`을 생성해 추가.
6. false면:
   - 기존 컬럼 요소 개수가 `columnContents`와 다르면 재생성.
   - 같으면 각 컬럼의 `renderText()`만 호출.
7. `this._editController`가 있으면 `postRender(needsFullRecreate)`를 호출.

```mermaid
flowchart TD
    A[textFrame.render] --> B{구조가 dirty?}
    B -->|Yes| C[resetIncrementalState]
    B -->|Yes| D[layoutStructure]
    B -->|No| E[layoutText]
    C --> D
    D --> E
    E --> F{overflow > 0?}
    F -->|Yes| G["dispatchEvent render-error"]
    F -->|No| H{"needsFullRecreate?"}
    G --> H
    H -->|Yes| I["replaceChildren + 새 columnElements"]
    H -->|No| J["기존 columnElements.renderText"]
    I --> K{editController 존재?}
    J --> K
    K -->|Yes| L["editController.postRender"]
    L --> M[mapper.rebuild]
    M --> N[커서 재배치]
    M --> O[선택 영역 재배치]
```

### 7.2 `postRender()`의 전체 흐름

`TextEditController.postRender()`는 렌더링된 DOM을 기준으로 편집 UI를 동기화한다.

1. `this._mapper.rebuild()` — 오프셋 매핑 재구축.
2. `this._optimisticSpan = null` — 낙관적 span 참조 제거.
3. 조합 중이 아닌 경우 `textarea.value`를 `model.textContent`로 동기화.
4. `this._syncTextareaSelection()` — textarea 선택 영역 동기화.
5. `this._updateCursorPosition()` — 커서 재배치.
6. `this._updateSelection()` — 선택 영역 재배치.
7. 조합 중이면 `_compositionSpan`을 새 DOM에 재부착. `_compositionStartOffset`의 `renderedOffset`으로 위치를 찾고, 실패 시 이전 문자 또는 첫 컬럼 첫 요소에 폴백.
8. `_wasFocused`이면 `textarea.focus()`로 포커스 복원.

```mermaid
flowchart TD
    A[postRender] --> B[mapper.rebuild]
    B --> C["_optimisticSpan = null"]
    C --> D{"조합 중?"}
    D -->|No| E["textarea.value 동기화"]
    D -->|Yes| F["skip textarea.value sync"]
    E --> G["_syncTextareaSelection"]
    F --> G
    G --> H["_updateCursorPosition"]
    H --> I["_updateSelection"]
    I --> J{"조합 중?"}
    J -->|Yes| K["조합 span 재부착"]
    J -->|No| L{"_wasFocused?"}
    K --> L
    L -->|Yes| M["textarea.focus"]
    L -->|No| N[종료]
```

### 7.3 호스트 프로그램의 책임

호스트 프로그램은 외부에서 `model.textContent`를 변경한 후, 반드시 `textFrame.render()`를 호출해야 한다. `postRender()`는 `render()` 내부에서 자동으로 호출되므로 별도로 호출할 필요는 없다.

```ts
// 외부에서 텍스트 변경
textFrame.model!.textContent = "변경된 텍스트";

// 렌더링 + postRender 자동 호출
textFrame.render();
```

### 7.4 렌더링 성능 향상 전략

> **전체 성능 최적화 전략은 `docs/PERFORMANCE.md`를 참조.** 이 절에서는 텍스트 편집 모드 특화 전략만 다룬다.

텍스트 편집 모드는 빠른 입력 응답성이 중요하다. 다음 전략을 사용해 렌더링 비용을 준인다.

#### 7.4.1 요약

| 전략 | 대상 | 효과 |
|------|------|------|
| 디바운스 렌더링 | `_debouncedRender()` | rAF 프레임 병합: 연속 입력을 프레임당 단일 렌더링으로 통합. dirty 시 `flushRender()` 동기 커밋 후 `textChange`/`cursorMove`를 프레임당 1회 발행. Enter/compositionend는 `flushRender()`로 즉시 실행 |
| 낙관적 span | `_optimisticSpanUpdate()` | 단일 문자 입력 시 전체 렌더링 대기 없이 즉시 시각적 피드백 제공 |
| key 기반 증분 span 렌더링 | `renderText()` | `data-source-offset` key로 span 재사용 + `_skipSpanStyleIfUnchanged()`로 변경 없는 span 스킵 |
| 스타일 시트 증분 갱신 | `renderText()` `:host` rule | `_cachedColStyleKey` 비교 후 변경 시에만 재구축 |
| opentype.js 폰트 메트릭 + LRU 캐시 | `_charWidthMm()` | DOM 조작 없이 mm 직접 계산 + `_charWidthCache`(LRU 5000)로 캐싱 |
| 오버랩 rect 캐시 | `_overlayRectsMm` | 렌더링 사이클당 `getBoundingClientRect()` 1회로 통합 |
| mm 좌표계 직접 계산 | `_layoutTextIntoColumns()` | vcolumn DOM 제거, 강제 리플로우 0회 |

#### 7.4.2 디바운스 렌더링 커서 갱신 시점

텍스트 변경(Backspace, Delete, 붙여넣기, 문자 입력) 후에는 `_updateCursorPosition()`을 즉시 호출하지 않고 `_debouncedRender()`만 예약한다. `_debouncedRender()`는 rAF 콜백 내에서 `_commitPendingInput()`을 호출한다 — `model.hasPendingChanges`가 true면 `textFrame.flushRender()`로 동기 커밋한 뒤 같은 프레임 안에서 `textChange`/`cursorMove`를 프레임당 1회 발행하고, 아니면 `textFrame.scheduleRender()`로 `queueMicrotask` 배치에 참여한다. 연속 타이핑 시 같은 프레임의 여러 키 입력은 하나의 rAF로 병합된다. 커서 위치는 `textFrame.render()` → `postRender()` → `_updateCursorPosition()` 흐름에서 **최신 DOM 기준**으로 갱신된다. 예외: (1) `_onInput`에서 `_optimisticSpan`이 생성된 경우(단일 문자 입력)에는 즉시 `_updateCursorPosition()`을 호출하여 즉각적인 피드백을 제공한다. (2) Enter/compositionend 핸들러는 `textFrame.flushRender()`를 사용하여 대기 중인 `scheduleRender()` 배치를 취소하고 즉시 `render()`를 실행한 후 동기적으로 `_updateCursorPosition()`을 호출한다.

#### 7.4.2a dirty 계약과 스냅샷 읽기

`extractData`/`printPostData`는 **순수 읽기**다 — dirty 상태에서 조회하면 `DirtyPendingError`(`e.name === 'DirtyPendingError'`)를 throw하며 자가 치유하지 않는다. 편집 중 단락의 dirty는 이 rAF 디바운스 커밋(커밋 → 이벤트 발행 순서)이 소유하므로, 일관 스냅샷이 필요한 외부 소비자(저장/내보내기/print)는 읽기 전에 `PageEngine.ensureCommitted()`를 호출한다 — `hasPendingChanges`인 **편집 중** 단락은 커밋하지 않고 건너뛰며(편집 파이프라인의 dirty 소유 보호), 나머지 트리(테이블 셀 내부 포함)의 pending 변경을 타입별 커밋한다(Frame/Image → `layout()`, Table → `layout()` + `buildCellFrameEngines()`; 셀 하강에서도 단락은 건너뜀). 이 에러가 정상 편집 흐름에서 관찰되면 커밋 순서 버그 신호이며, 자가 치유로 흡수하지 않는다.

#### 7.4.2b stale 커서 배치 차단 (IME 조합 문단 끝 점프 방지)

> 구 `docs/IME_COMPOSITION_STALE_CURSOR_FIX_IMPLEMENTATION_PLAN.md`(원인 A — 편집기 레이어)는 구현·검증 완료 후 이 섹션으로 흡수·제거되었다. 엔진 레이어(원인 B — `consumedNewline` 스냅샷)는 `docs/TEXT_ENGINE.md` §33으로 흡수되었다.

한글 IME 조합 중 **마지막이 아닌 문단의 끝**(`'\n'` 직전)에서 입력하면 커서가 다음 문단의 2번째 칸으로 1프레임 튀는 결함의 편집기 측 원인은, `_onCompositionUpdate`가 `model.textContent`를 동기 수정한 직후 stale `_mapper`로 `_updateCursorPosition()`을 동기 호출했기 때문이다. 이 시점 `model.hasPendingChanges === true`이며 `_mapper`/엔진(`cursorLineRanges`·`_columnContents`)은 아직 직전 레이아웃 상태다.

**경계 불변식**: `model.hasPendingChanges === true`이고 `_optimisticSpan`이 없는 상태에서는 stale `_mapper`로 커서 위치를 재계산하지 않는다.

1. **`_onCompositionUpdate` 동기 커서 갱신 제거**: `if (model)` 분기에서 `_debouncedRender()` 직후의 `_updateCursorPosition()` 호출을 제거한다. `compositionstart` 시점에 이미 커서/textarea가 시작 오프셋에 있고, `_debouncedRender()`가 다음 rAF의 `flushRender()` → `postRender()` → `_updateCursorPosition()`을 보장하므로 1프레임 오배치가 사라진다. `else` 분기(model 없음)는 유지한다.
2. **`_updateCursorPosition()` 방어 가드**: DOM span 기반 `_optimisticSpan` 분기 이후, `_resolveBiasedPlacement` 호출 직전에 아래 가드를 추가한다:
   ```ts
   if (this._textFrame.model?.hasPendingChanges) {
     return;
   }
   ```
   - `postRender()`는 `flushRender()`(`layoutText()` 완료 → `hasPendingChanges === false`) 이후 호출되므로 정상 커서 갱신은 절대 차단되지 않는다.
   - `_onCompositionCancel()`·`_onCompositionEnd()`도 `flushRender()` 직후 `_updateCursorPosition()`을 호출하므로 안전하다.
   - 다른 호출부가 `model.textContent` 변경 후 `flushRender()` 없이 `_updateCursorPosition()`을 호출해도 stale `_mapper`를 통한 점프가 구조적으로 차단된다.

**엔진 계약과의 결합**: 편집기 가드(§7.4.2b)는 stale `_mapper` 조회를 차단하고, 엔진 스냅샷(`TEXT_ENGINE.md` §33 — `CursorLineRange.consumedNewline`)은 `_ccNewlinesPassedBefore`가 가변 `plainText`와 충돌하지 않도록 한다. 두 계약이 함께 문단 끝 IME 조합 커서 점프를 제거한다.

#### 7.4.3 편집 델타 경로 (run-map 스플라이스)

모든 텍스트 편집 지점(`_onInput` 일반/선택 분기, Backspace, Delete, Enter, `_onPaste`, `_replaceSelection`, `_deleteSelection`, `_onCompositionUpdate`)은 `run-map.ts`의 `insertTextIntoInline`/`deleteTextFromInline` 스플라이스 프리미티브로 `model.textContent`를 갱신한 뒤, 즉시 `this._runMap = runMapFromContent(model.textContent)`로 런 맵을 재추출한다. `model.textContent`가 단일 소스이고 런 맵은 그 투영(projection)이다 — delta-sync(`shiftRunMap`) 경로를 사용하지 않는다. 런 경계에서 갭이 생겨 삽입 텍스트가 plain으로 처리되고, `model.textContent`와 `_runMap`이 불일치하는 버그가 발생하기 때문이다.

- **`insertTextIntoInline(content, at, text, insertStyle?)`**: 인라인 콘텐츠의 평문 `at` 위치에 텍스트를 스플라이스. 런 경계에 걸치면 런을 분할하고, `insertStyle`이 `undefined`면 삽입 위치 규칙에 따라 스타일을 이어받는다 — 런 중간 삽입은 해당 런의 스타일, 런 경계 삽입은 직전 런의 스타일(타이핑 연속성).
- **`deleteTextFromInline(content, start, deleteCount)`**: 평문 범위를 삭제하고 경계가 맞닿은 동일 스타일 런을 병합한다.
- **`runMapFromContent(content)`**: `model.textContent`에서 런 맵만 추출(O(런 수)). 모든 편집 후 동기화 단일 경로.
- **`\n` 처리**: 삽입/삭제 텍스트에 `\n`이 포함되어도 엔진 `_parseContents`가 런을 `\n` 기준으로 라인 분할하므로 스플라이스가 그대로 동작한다 (Enter/붙여넣기 줄바꿈).
- **IME 조합**: `_onCompositionUpdate`는 자모당 이전 조합 범위를 `deleteTextFromInline`으로 지우고 새 조합 텍스트를 `insertTextIntoInline`으로 삽입한 뒤 `runMapFromContent`로 런 맵을 재추출한다. 조합 텍스트도 삽입 위치의 런 스타일을 상속받는다.
- **동일 글자 런 caret 삽입 귀속**: `_computeTextChange(before, after, cursorOffset)`는 prefix/suffix greedy 스캔으로 편집 델타를 분리한다. 동일 글자가 연속된 텍스트("ddddddd")에서 caret 위치 삽입은 greedy prefix가 런 전체를 삼켜 런 끝으로 귀속되는 함정이 있다 (caret 0에서 'd' 입력 → prefix 7, newOffset 8 — 정답 1). 규칙: greedy 분할 후 순수 삽입(`removed` 비어 있음)에서 prefix가 caret을 초과하면 caret으로 재분할한다 — caret은 삽입 지점의 단일 소스다. replace/delete(`removed` 존재, IME 조합·선택 영역 교체)는 greedy 분할 귀속에 의존하므로 재분할하지 않는다. 검증: `scripts/verify-caret-parking.mjs` [17][17b].
- **레이어링 규칙 준수**: 스플라이스 로직은 edit 영역(`run-map.ts`)에 존재하며, 엔진은 여전히 완성된 `(string | TextInlineData)[]`만 받는다 (엔진 우선 원칙 §Architecture).

증분 렌더 후 `postRender(fullRebuild=false)`는 `mapper.rebuildMappingsOnly()`로 엔진 기반 매핑만 재구축하고 span 캐시는 무효화만 수행한다 — 컬럼별 `querySelectorAll` 재쿼리가 타이핑 패스에서 제거된다.

### 7.5 렌더링 비용 분석

| 상황 | 비용 |
|------|------|
| 전체 재렌더링 (`needsFullRecreate = true`) | `replaceChildren()` + 모든 컬럼 재생성 + 모든 span 재생성. 가장 비싸다. |
| 증분 렌더링 (`needsFullRecreate = false`) | 기존 컬럼의 `renderText()` 호출. key 기반 diff로 변경된 span만 갱신, 나머지 재사용. 구조 변경이 없을 때 사용. |
| 디바운스 렌더링 | 최대 1회/프레임. `requestAnimationFrame`으로 다음 프레임에 실행. 연속 입력을 묶는다. |
| 낙관적 span | 렌더링 대기 시간 동안 사용자에게 즉각적인 피드백. 추가 DOM 요소 1개만 삽입. |

```mermaid
flowchart LR
    subgraph Debounce["디바운스"]
        D1[입력 1] --> D2[입력 2]
        D2 --> D3[입력 3]
        D3 --> D4["rAF: render() 1회"]
    end

    subgraph Optimistic["낙관적 span"]
        O1[키 입력] --> O2["_optimisticSpanUpdate"]
        O2 --> O3["즉시 DOM span 삽입"]
        O3 --> O4["다음 postRender에서 실제 span으로 교체"]
    end

    subgraph Incremental["증분 렌더링"]
        I1["needsFullRecreate = false"] --> I2["layoutText() + renderText()"]
        I2 --> I3["key 기반 span diff"]
        I3 --> I4["변경된 span만 갱신"]
    end
```

---

## 8. 낙관적 span 업데이트

단일 문자를 삽입할 때, 전체 렌더링을 기다리지 않고 즉시 화면에 표시하기 위해 "낙관적 span"을 사용한다.

- 낙관적 span은 `data-temporary="true"` 속성을 가진다.
- 삽입된 문자 바로 이전(또는 `\n` 위치라면 이전 문자 다음)에 생성된다.
- `TextEditController._createOptimisticSpan()`은 `TextFrameEngine.genCharStyleFlat()`으로 스타일을 적용한다.
- 다음 `postRender()` 호출 시 낙관적 span은 제거되고, 실제 렌더링된 span으로 대체된다.
- **수직 하단 앵커**: `_createOptimisticSpan()`은 삽입 위치 라인의 확정 `maxFontSize`(`_getLineMaxFontSizeAt()`, 라인 데이터 없으면 문단 기본 fontSize 폴백)를 `genCharStyleFlat`의 세 번째 인자로 전달하고, 생성 지점(`_optimisticSpanUpdate` / `_insertOptimisticSpanAtLineStart` — 일반 타이핑 경로)의 `top`을 하드코딩 `'0'` 대신 `_getOptimisticTopMm()`(엔진 `_getCharVerticalOffset` = 라인 maxFontSize − 글자 fontSize)으로 계산한다. 확정 렌더 경로(`column.element.ts _applySpanStyle` → `genCharStyleFlat(char, inlineStyle, lineMaxFontSize)`)와 동일 규칙이므로, 라인 높이보다 작은 글자 타이핑 시에도 확정 렌더까지 하단(베이스라인) 기준으로 표시되고 시각 점프가 없다. 기존에는 `top: '0'`으로 라인 상단 기준 배치되어 작은 글자가 라인 상단에 붙었다가 커밋 후 아래로 떨어지는 현상이 있었다. IME 조합은 이 경로를 쓰지 않는다 (엔진 렌더 경로 통일 — § 4.1.5).

이 메커니즘은 키 입력과 화면 갱신 사이의 지연을 줄여, 사용자가 입력 지연을 덜 느끼도록 한다.

### 8.1 `_optimisticSpanUpdate()` 내부 로직

1. 이전 낙관적 span이 있으면 DOM에서 제거하고 `_optimisticSpan = null`로 초기화.
2. `getCursorPlacement(sourceOffset)`로 커서 배치 정보를 얻는다.
3. 삽입된 글자의 런 스타일을 `getStyleAtOffset(this._runMap, sourceOffset)`으로 조회한다. 호출 시점에 `_runMap`이 삽입이 반영된 `model.textContent`에서 재추출되었으므로 `sourceOffset`이 삽입 글자 자신의 런을 가리킨다 — `letterSpacing`/`widthRatio`/`spaceRatio` 오버라이드가 임시 span 폭에 반영된다.
4. placement가 null인 경우(`\n` 바로 다음 위치 = 새 라인 시작): `_insertOptimisticSpanAtLineStart()`를 호출하여 새 라인의 line div 첫 자식으로 span 삽입 (조회한 런 스타일 전달).
5. placement가 유효한 경우: `_computeTempSpanLeft()`로 기준 span의 `data-char-offset`/`data-swidth`로부터 임시 span의 `left`(mm)를 동적 계산하여 absolute 배치. `placement.atEndOfChar`가 true면 해당 span 뒤에, false면 앞에 새 span 삽입.
6. `_computeTempSpanWidthMm(char, 런 스타일)`로 임시 span 폭을 계산하고 `_shiftFollowingSpans()`로 후속 span 밀어내기.
7. `_optimisticSpan = newSpan`으로 참조 저장.

#### `_insertOptimisticSpanAtLineStart()` 내부 로직

\n 바로 다음 위치(새 라인 시작)에 입력된 문자의 optimistic span을 삽입한다.

1. `getLineInfoBySourceOffset(sourceOffset)`로 컬럼/라인 인덱스 획득.
2. `textFrame.querySelectorAll('x-layout-column')`로 컬럼 요소 찾기 (light DOM).
3. 컬럼의 shadowRoot에서 `lineIndex`번째 자식(line div)을 찾기.
4. 임시 span에 `position: absolute; left: 0mm` 적용 (라인 시작이므로 offset 0). `top`은 `_getOptimisticTopMm()`으로 하단 앵커 계산 (§8 참조).
5. line div의 첫 자식 앞에 optimistic span 삽입 (`lineDiv.insertBefore(newSpan, lineDiv.firstChild)`).
6. `_optimisticSpan = newSpan`으로 참조 저장.

### 8.2 `_createOptimisticSpan()` 내부 로직

1. `model.genCharStyleFlat(char, inlineStyle, 라인 maxFontSize)`로 단일 span용 통합 스타일(`scale`/`transformOrigin`/`display`/하단 앵커 `top`)을 얻는다. 런 스타일이 전달되면 `letterSpacing`/`widthRatio`/`spaceRatio`/`fontSize` 오버라이드가 `width`와 `scale`에 반영된다. `lineMaxFontSize`는 `_getLineMaxFontSizeAt(sourceOffset)`으로 조회한다.
2. `Object.assign`로 span의 style에 적용.
3. `dataset.sourceOffset = String(sourceOffset)`: 소스 오프셋.
4. `dataset.temporary = "true"`: 임시 span 표시. `TextEditCoordinateMapper`는 이 속성이 있는 span을 매핑 대상에서 제외.
5. `dataset.widthRatio = String(적용된 장평)`: span에 실제 적용된 장평(런 오버라이드 → 문단 effective → 1 폴백)을 기록한다 — §8.3의 커서 폭 복원이 이 값을 소비한다.
6. `textContent = char`: 단일 span에 직접 글자 설정 (outer/inner 중첩 없음).
7. **underline/breakline 장식**: `textContent` 할당 **이후에** `_applyOptimisticDecorations()`을 호출한다 — textContent 할당은 기존 자식 노드를 모두 교체하므로 먼저 붙인 장식 div가 사라진다(이전에 textContent **이전**에 적용하는 블록이 있으면 안 된다 — textContent 할당이 기존 자식 노드를 모두 교체하므로 먼저 붙인 장식 div는 항상 폐기되는 낭비다). 적용 여부는 런 오버라이드 → 문단 effective 폴백으로 판정한다(확정 렌더 `_computeDecorations`와 동일). 기하도 엔진 규칙을 따른다: 두께 = `max(fontSize × 0.06, 0.12mm)`, 밑줄 y = `lineMaxFontSize − 두께`, 취소선 y = `lineMaxFontSize/2 − 두께/2`, 색상 = 런 장식색상 → 문단 장식색상 → 런 글자색상 → 문단 글자색상 (`firstNonEmpty` 단일 소스 — 엔진과 동일 체인, `''`도 "값 없음"으로 스킵). 조합 중에도 확정 렌더와 동일 장식이 보이고 시각 점프가 없다.
8. 호출자가 `_computeTempSpanLeft()`로 계산한 `left`값과 `_getOptimisticTopMm()`(§8 하단 앵커)으로 `position: absolute; left: ${mm}mm; top: ${mm}mm`를 추가 적용.

### 8.3 낙관적 span이 있는 경우의 커서 위치 처리

`_updateCursorPosition()`은 `_optimisticSpan`이 DOM에 있으면 기존 매핑보다 낙관적 span을 우선한다.

1. `this._optimisticSpan.getBoundingClientRect()`로 span rect 획득.
2. `cursorEl.top = spanRect.top - textFrameRect.top`.
3. `cursorEl.left = localLeft + layoutWidth` (span의 레이아웃 오른쪽 끝). span은 `scale: (widthRatio × 0.88), 1`을 가지므로 `spanRect.width`는 `레이아웃 폭 × widthRatio`이다 — `dataset.widthRatio`(§8.2에서 기록한 적용 장평)로 나누어 레이아웃 폭을 복원한다. 기록이 없으면 `textFrame.model?.widthRatio ?? 1` 폴백.
4. `cursorEl.height = spanRect.height`.
5. `textarea` 위치도 span rect 기준으로 동기화.
6. 선택 영역이 있으면 커서를 숨긴다.

---

## 9. 좌표계

### 9.1 뷰포트 좌표와 단락 로컬 좌표

- 마우스 이벤트의 `clientX`/`clientY`는 뷰포트 좌표이다.
- `TextEditCoordinateMapper`는 `textFrame.getBoundingClientRect()`를 빼서 단락 로컬 좌표로 변환한다.
- `getCharRect()`와 `getTextRange()`는 단락 로컬 좌표를 반환한다.
- `getCharOffsetFromPoint()`와 `getNearestOffsetFromPoint()`는 뷰포트 좌표를 인자로 받는다.

뷰포트 좌표 → 단락 로컬 좌표 변환 공식:

```ts
const textFrameRect = textFrame.getBoundingClientRect();
const localX = event.clientX - textFrameRect.left;
const localY = event.clientY - textFrameRect.top;
```

`getCharRect()` 내부 변환:

```ts
const spanRect = span.getBoundingClientRect();
const textFrameRect = textFrame.getBoundingClientRect();
const scale = layoutDocEl.editManager.scale;
return new DOMRect(
  (spanRect.left - textFrameRect.left) / scale,
  (spanRect.top - textFrameRect.top) / scale,
  spanRect.width / scale,
  spanRect.height / scale,
);
```

> **transform: scale 환경에서의 보정**: 부모 요소에 CSS `transform: scale(s)`가 적용되어 있으면 `getBoundingClientRect()`는 transform 적용 후의 viewport 픽셀을 반환한다. 그런데 커서/선택 DOM 요소는 textFrame의 shadow root 자식이라 textFrame local coordinate(transform 적용 전 픽셀)를 기대한다. 따라서 `getCharRect` / `getFirstColumnRect` / `getTextRange`가 반환하는 top/left/width/height는 모두 `EditManager.scale`로 나누어 local coordinate로 변환한다. 단 `fontSize`는 `getComputedStyle`에서 오므로 local coordinate와 동일하여 보정하지 않는다.
>
> EditContext API 어댑터는 사용하지 않는다 — Chromium 122+ 전용이고 Safari 미지원(deprecated, `create()` always `null`)이므로, 모든 브라우저에서 textarea 기반 경로로 동작한다. 어댑터 경로를 추가하지 말 것.

### 9.2 `getCharOffsetFromPoint()`의 binary search 전략

1. `textFrame.querySelectorAll('x-layout-column')`으로 모든 컬럼을 구한다.
2. 컬럼 범위를 기준으로 x 좌표로 binary search. 클릭한 x가 컬럼 rect 안에 들어오면 해당 컬럼을 선택.
3. 해당 컬럼의 shadow root 내 span 목록을 얻는다.
4. span 목록에서 y 좌표로 binary search. y가 span rect 안에 들어오면 x 좌표를 확인.
5. 정확히 span 위에 있으면 해당 span의 `data-offset`을 source offset로 변환해 반환.
6. span 위가 아니면 같은 행(`top` 동일)의 span 중 x 거리가 가장 가까운 span을 선형 탐색으로 찾는다.

**라인 div 탐색의 포함 판정 우선:** 라인 소속 판별의 선행 단계(라인 div 선택)는 두 단계로 동작한다 — (1) 클릭 y가 라인 div rect `[top, top+height)` 내부에 포함되는 라인을 먼저 찾고, (2) 포함 라인이 없을 때만 라인 중심 거리 폴백. 이유: Enter로 쪼개진 다음 블록의 leading space span은 height=0으로 라인 top 경계에만 걸려 rect 중심이 라인 경계와 일치한다. 중심 거리만 쓰면 이전/현재 라인이 동률(dist 동일)이 되어 **위 라인**이 반환되고, 개행 뒤 텍스트 클릭이 한 라인 앞 오프셋으로 매핑되어 커서가 실제보다 +1 어긋났다 (사용자 보고: 2번째 스레드 프레임부터 엔터 후 커서 불일치). 포함 판정 우선으로 경계상 공백 글자 클릭도 소속 라인에 귀속된다. 검증: `scripts/verify-threading-browser.mjs` [11].

### 9.3 `getNearestOffsetFromPoint()`의 전략

1. `getCharOffsetFromPoint(x, y)`를 먼저 시도. 성공하면 그대로 반환.

### 9.3-b textarea window 뷰 계약 (⑥ — 스레드 대용량 스토리 Layout 병목 제거)

> 도입: 2026-10-02 (⑤ CDP tracing 조사 — `docs/PERFORMANCE.md` §12.4 (⑤/⑥ 소거 실측)).
> 50k 스토리 스레드 체인에서 textarea가 story 전체를 value로 소유하면 매 키스트로크의
> value 갱신이 Blink 편집 컨트롤 내부 트리를 재구성해 문서 전체 Layout(dirty 5,775/5,782
> 객체)을 유발한다. 이것은 어떤 JS 최적화로도 제거되지 않는 브라우저 원시 비용이므로
> 계약을 변경해 textarea를 **프레임 window 뷰**로 강등했다.

**계약 변경 전후**:

| 항목 | 변경 전 | 변경 후 |
|---|---|---|
| textarea.value | story 전체 (절대 plain) | **이 프레임의 배치 window 슬라이스** (`[contentFrom, tail)`) |
| textarea selection | 절대 오프셋 | **window 로컬 오프셋** (컨트롤러의 절대 모델과 경계에서 변환) |
| 커서 모델(`_cursorModel.offset`/selection) | 절대 | **절대 (불변)** — 변경 없음 |
| runMap / model.textContent / mapper | 절대 | **절대 (불변)** — 변경 없음 |
| 비-스레드 문단 | textarea = 전체 plain | **항등** (contentFrom=0, window = 전체 — 기존 동작 byte-identical) |

**불변식**: `textarea.value === model.plainText.slice(windowStart, windowEnd)` — model이
단일 소스, textarea는 뷰. 래퍼 7종(`_taWindowStart/_taWindowEnd/_taSetValue/
_taGetValue/_taSetSelection/_taSetWindowText/_taSetSelectionWindow/_taReadSelection/
_taResyncAfterWindowChange`)이 textarea 접근의 전체 표면이다 — 컨트롤러 코드는 절대
좌표계를 계속 쓰고 textarea 접근만 래퍼를 경유한다.

**값 불변식이 깨지는 순간의 관리**:
- 타이핑 커밋(postRender)의 비교는 **window 슬라이스 대 window** (`modelText.slice(winStart, winEnd) !== textarea.value`)
- 조합(IME) diff는 **window 로컬 공간에서 양변을 맞춘 뒤 절대로 환산**한다 — 절대 전체
  재조립(`plainToInline(afterAbs)`)은 조합 커밋 순간 **story 일부(window 분량)를 전체
  story로 갈아치운다** (실측 결함: f1 조합 커밋이 2,328자 story를 1,114자로 축소 — grew
  -1,214). 조합 중 model은 `_onCompositionUpdate`가 이미 반영한 상태이므로 커밋의 diff는
  "model보다 textarea가 앞선 경우"의 window 차분만 반영하면 된다.
- **조합 중 window 초과 클램프 (결함 C, 2026-10-02)**: 조합 텍스트가 배치 끝(windowEnd,
  stale) 뒤에서 성장하면 조합 중 `ta.value`가 window 슬라이스 길이를 **초과**한다 (실측:
  after 1097 vs modelWin 1096 — 조합 1자 초과). 초과분은 `_onCompositionUpdate`가 이미
  model에 반영한 조합 내용이므로, 이 상태 그대로 커밋 diff(`_onCompositionEnd`)에 넣으면
  **조합 텍스트가 중복 삽입**된다 — 사용자 보고 "기존 문자열과 입력 텍스트가 뒤섞임"의
  엔진 데이터 실체 (실측: ㅎ→하 조합 → "하하"). 커밋 diff의 `after`는 window 길이로
  **클램프**한다 (`rawAfter.slice(0, winEnd - winStart)`) — 초과분을 diff에서 제외, model은
  update 경로가 진실을 소유하므로 무손실. 비대칭 계약: after가 window보다 **짧은** 방향
  (브라우저가 조합 확정을 value에 늦게 반영)은 클램프 없이 diff 반영 — 부족분이 브라우저의
  미반영분이므로.
- **조합 중 기호 키 (결함 D, 2026-10-03)**: 조합이 프레임 배치 window **밖**으로 성장한
  상태(coverage 끝에서 성장, 조합이 f2로 흐를 배치)에서 기호 키를 누르면 Chromium이
  `compositionend`(조합 확정) → `input(기호)` 동기 시퀀스를 보낸다. 이때 ta.value(⑥ 계약,
  window 내용만 소유)에 조합 문자열이 **없어** 구 계약의 `composedLength`(ta 기반 diff) =
  0이 되어 **커서가 조합 시작 위치로 역주행**하고, 역주행 커서의 ta selection에 기호가
  붙어 **기호가 조합 확정 문자열 앞에 삽입**("자차카**-**가간갈...")되며, 그 어긋난 상태의
  체인 재배치가 커서를 다음 프레임으로 이관시켰다 — 사용자 보고 "조합 중 기호키 → 커서가
  다음 스레드로 넘어감". 4점 수정:
  1. **조합 길이 이중 소스 max 병합**(`_onCompositionEnd`/`_onBlur`/visibilitychange 3경로):
     `composedEndLength = max(_compositionData.length, ta 기반 composedLength)` — update
     경로가 매 음절 기록한 `_compositionData.length`가 조합 길이의 진짜 소스(ta가 window 밖
     성장을 소유하지 못하는 결함 케이스에서는 ta 기반값이 0/축소), ta 기반값은 ta가
     model보다 앞선 케이스(브라우저가 최종 치환을 먼저 반영)에서만 크다 — max가 양방향에서
     정확한 조합 끝을 반환. `_compositionData`는 핸들러 첫 줄에서 클리어되므로 **클리어 전
     캡처** 필수 (클리어 후 참조는 항상 0 — 실측: 첫 수정 시 무효화되어 역주행 잔존).
  2. **`_onInput` window 밖 삽입 방어**: 커서(window 로컬)가 `ta.value` 길이보다 크면
     커서가 ta 소유 범위 밖 — ta 기반 diff(beforeWin→after)를 신뢰할 수 없다 — 커서 모델
     (model 진실)을 삽입점으로 해석한다. 이 방어 없이는 compositionend의 커서 수정만으로는
     기호 삽입 위치가 계속 어긋난다 (CE 직후 Chromium의 input('-')가 ta 클램프 selection
     위치에 삽입되기 때문).
  3. **삽입점 경계 시맨틱**: 커서 모델은 글자 사이 경계를 가리킨다 — 삽입점 = 커서 위치
     그대로 (`spliceAt = cursor.offset`). ta.selection 기반 관행의 `-1` 보정을 하면
     "고**-**곡"(조합 중간) 삽입됨 (실측).
  4. **조합 커밋의 이관 검사 누락** (A/B 대조 실측으로 확정된 근원): 이관 검사(`queueMicrotask`
     → `_transferCursorAcrossThreadBoundary`)는 `_commitPendingInput`(input 경로)에만
     존재했다 — `_onCompositionEnd`는 flushRender + notify 후 이관 검사를 발화하지 않아,
     조합만으로 f1이 넘쳐 커서가 다음 프레임 coverage에 들어가도 이관 없이 f1의 '밖 커서'로
     방치되고, **다음 키(기호 삽입 input)의 커밋이 이관 검사를 대신 발화** — 이관 타이밍이
     '기호 순간'으로 밀려나 사용자가 「기호를 누르는 순간 커서가 다음 스레드로 넘어감」으로
     체감했다 (실측 A/B: 조합만 확정 — 이관 무, 조합+기호 — 기호 input 커밋에서 이관).
     수정: compositionend 경로에도 `_commitPendingInput`과 동일한 이관 검사 추가.
   정상 흐름(조합이 window 안에 수용되는 문서)은 이관 타이밍만 compositionend로 이동 —
   이관 없는 정상 케이스 동작 불변. 검증: `verify-virtualization.mjs` K7 (4항목 — 커밋
   커서 = 조합 끝/커밋(기호 이전) 이관 정착/기호가 조합 뒤/조합 해제).
   **IME 변형 — 흡수형 (Linux ibus-hangul 계열, K8)**: 시스템 IME에 따라 조합 중 기호
   키가 조합을 확정하지 않고 **조합에 흡수**된다 — `compositionupdate('가') →
   ('가-') → compositionend('가-')` 시퀀스 (확정형과 달리 CE가 조합 문자열 전체를 data로
   온다). 흡수형 흐름에서도 3계약이 성립한다: (1) 커밋 커서 = 조합 끝(기호 포함 — 수정 1의
   max 병합이 update 기록 `_compositionData.length`('가-나'→3)을 소유) (2) coverage 밖
   성장 커밋의 소유(tail) 프레임 이관(수정 2) (3) story 무손상 — update 경로가 매 단계의
   prevCompositionLen 교체로 model을 이미 정합 성장시키므로 CE diff가 무력(정상 무손상).
   실측(실 데모 문서): covEnd 시작 — 흡수형 성장 '가-나' — 커서 1095→1098 단조 — CE →
   이관(f2, 커서 1098 유지) — story '카가-나타파하' 무손상. 라인 중간(잔여 충분) 시작
   시 이관 없이 동일 정합. 검증: `verify-virtualization.mjs` K8 (4항목 — 커밋 커서/
   이관 정착/story 무손상/조합 해제).
- **Tab 이관 스레드 프레임 커서 (결함 E, 2026-10-03)**: `navigateByTab`의
  `focusTextFrame(옵션 없음)`가 처음 만들어지는 스레드 프레임 컨트롤러의 기본 커서
  0으로 진입했다 — 스레드 프레임의 0은 자기 coverage `[contentFrom, ...)` 밖 체인
  시작점이다 — 그 상태 타이핑이 (a) 삽입이 첫 체인 시작 위치에 씌워지고 (b) 커밋
  흐름의 이관이 커서를 다른 체인으로 보냈다 — 사용자 보고 "탭으로 다음 textFrame에
  가서 타이핑을 쭉 하면 커서가 첫 스레드로 넘어감" (실측: vpage-0 커서 500 → Tab →
  vpage-1 커서 0 — 텍스트 편집(커서 0)이 첫 체인의 맨 앞에 씌워짐). 수정:
  `navigateByTab`의 텍스트 모드 이관은 타깃 프레임이 `isThreadtextFrame`이면
  `cursorOffset = model.contentFrom`(자기 첫 글자 앞 — coverage 시작)을 지정한다 —
  비-스레드 문단은 기존 동작(커서 지정 없음) 불변. 검증: Tab 이관 후 타이핑 5키 →
  삽입이 f2 첫 위치(1095)에 정착(커서 1096→1100 단조), 길게 타이핑(300키 × 3속도
  변형)도 체인 내 흐름 — 다른 체인 무영향. `verify-virtualization.mjs` K9 (3항목 —
  타깃 coverage 시작 커서/자기 프레임 첫 위치 삽입/정착·정합).
- 붙여넣기/선택 삭제/엔터/탭 등 구조 편집은 model을 먼저 갱신하고 `_taResyncAfterWindowChange()`로
  window 뷰를 재구성한다 — textarea 절대 조각 조립 코드는 제거됐다.
- 교차 선택(thread selection): textarea는 단일 프레임 뷰라 **window 밖 부분을 표현할 수
  없다** — window 시작 클램프로 표현된다 (절대 [0,1669) → f2 window [0,557)). 컨트롤러
  절대 모델이 단일 소스 (`verify-thread-selection-browser.mjs` [4]).

**성능 실측 (50k 12프레임 체인, 편집 프레임 #2)**:
- textarea가 50,013자 → **window(~4,565자)**
- 실사용자 경로(CDP 키) rAF 스파이크 max **367 → 83ms (4.4×)**, p95 350 → 67ms (5.2×)
- 벤치마크 경로(ta.value 대입) max 283 → 200ms, p95 267 → 167ms

검증: `verify-thread-selection-browser` [4] (교차 선택 클램프 뷰), `verify-threading-browser`
전항목 (경계 이관·조합·커밋), `verify-ime` (조합 전체), `verify-pending-style`,
`verify-caret-parking` (37항목), `verify-multicolumn` — ⑥ 착수 시 전부 재실행 완료 (2026-10-02).
2. 실패하면 가장 가까운 컬럼을 찾는다. x가 컬럼 rect 안에 없으면 좌/우 거리로 결정.
3. 해당 컬럼에서 가장 가까운 행(row)을 y 좌표 기준으로 찾는다.
4. 해당 행에서 가장 가까운 span을 x 좌표 기준으로 찾는다.
5. 후행 공백 검사: `x >= rightmostRight`이면 마지막 글자 뒤(`rightmostSource + 1`).
6. 선행 공백 검사: `x <= leftmostLeft`이면 첫 글자 앞(`leftmostSource`).
7. 일반: span 중점 기준으로 `sourceOffset` 또는 `sourceOffset + 1` 반환.

```mermaid
flowchart TD
    A[getNearestOffsetFromPoint] --> B["getCharOffsetFromPoint 시도"]
    B -->|성공| C[반환]
    B -->|실패| D["가장 가까운 컬럼 찾기"]
    D --> D2["_getLineAtPoint 시도: line div rect 기반 라인 감지"]
    D2 -->|빈 줄 적중| C2["빈 줄 offset 반환"]
    D2 -->|빈 줄 아님| E["가장 가까운 행 찾기"]
    E --> F["가장 가까운 span 찾기"]
    F --> G{후행 공백?}
    G -->|Yes| H["마지막 글자 뒤"]
    G -->|No| I{선행 공백?}
    I -->|Yes| J["첫 글자 앞"]
    I -->|No| K["중점 로직"]
```

### 9.4 빈 줄(엔터만 있는 줄) 처리

텍스트에 연속된 빈 줄이 있을 때, 빈 줄은 span을 가지지 않으므로 일반적인 span 기반 탐지로는 커서를 이동시킬 수 없다. 라인 인덱스 기반 접근으로 이를 해결한다.

#### 9.4.1 라인별 source offset 기록

`_rebuildMappings()`는 `columnContents`의 각 라인 시작 source offset을 `_lineSourceOffsets[columnIndex][lineIndex]`에 기록한다. 빈 줄도 라인으로 존재하므로 빈 줄의 시작 offset도 기록된다.

#### 9.4.2 ArrowUp / ArrowDown — 라인 인덱스 기반 이동

`_computeVerticalOffset()`는 픽셀 좌표 기반 탐지 대신 라인 인덱스를 사용한다:

1. `findVisualLineBounds(offset)`으로 현재 offset의 시각적 라인 경계를 구한다.
2. `findVisualLineBounds(offset - 1)`으로 이전 문자 기준 라인 경계를 구한다.
3. `atVisualLineEnd = offset === visualBoundsPrev.end`로 라인 끝 판정.
4. `atVisualLineStart = offset === visualBounds.start`로 라인 시작 판정.
5. `isAtLineStart = atVisualLineStart`.
6. `isAtLineEnd = atVisualLineEnd || (visualBounds !== null && offset === visualBounds.end - 1 && renderedOffset(offset + 1) === null)`. 후행 공백이나 `\n` 위치는 커서가 직접 위치할 수 없으므로, 마지막 visible 문자를 라인 끝으로 취급.
7. `getLineInfoBySourceOffset(offset)`으로 현재 라인의 `{columnIndex, lineIndex}`를 찾는다.
8. `_toFlatLineIndex()`로 전체 라인 평탄화 인덱스 계산 후 `±1`로 target 라인 찾기.
9. `isAtLineStart`이면 target 라인 시작으로 이동. 라인 첫 번째 칸에서 ↑/↓는 무조건 target 라인 시작으로 간다.
10. `isAtLineEnd`이면 상대 위치(`offsetInLine`)를 유지하며 `targetVisualEnd`로 clamp. `\n` 위치가 아닌 마지막 문자로 이동.
11. 그 외: 상대 위치를 유지하며 `targetVisualEnd`로 clamp.

**`targetVisualEnd` 보정**: `findVisualLineBounds(targetLineStart)`이 폴백으로 잘못된 라인을 반환할 수 있다(`\n`/trailing space 위치에서 sourceOffset - 1 폴백이 이전 라인을 가리키는 경우). 이를 방지하기 위해 `targetVisualBounds.start === targetLineStart`인 경우에만 `targetVisualBounds.end - 1`을 사용하고, 그렇지 않으면 `_getLineEndSourceOffset()`로 계산한 `targetLineEnd`를 사용한다.

#### 9.4.3 마우스 클릭 — line div rect 기반 라인 감지

`getNearestOffsetFromPoint()`는 컬럼을 찾은 후 `_getLineAtPoint()`로 line div rect를 직접 측정하여 클릭한 y가 어느 라인에 속하는지 찾는다. 빈 줄의 line div도 높이를 가지므로 정확히 감지된다.

#### 9.4.4 `findVisualLineBounds()` 상세

`findVisualLineBounds(sourceOffset)`는 주어진 source offset이 속한 시각적 라인(렌더링된 줄)의 시작과 끝 source offset을 반환한다. Home/End 키와 ArrowUp/Down에서 사용한다.

**내부 로직**:

1. `renderedOffset(sourceOffset)`으로 렌더링 오프셋을 찾는다.
2. `null`이면 폴백: `sourceOffset > 0`이면 `renderedOffset(sourceOffset - 1)`을 시도. `sourceOffset === 0`이면 `{start: 0, end: 0}` 반환. 여전히 null이면 `null` 반환.
   - **폴백 주의점**: `\n` 위치나 trailing space에서 폴백하면 이전 라인의 마지막 문자를 anchor로 사용하므로, 이전 라인의 bounds가 반환될 수 있다. `_computeVerticalOffset`에서 `targetVisualBounds.start === targetLineStart` 검사로 이를 보정한다.
3. anchor span을 찾고, 그 span이 속한 컬럼을 식별한다.
4. anchor span의 `getBoundingClientRect().top`을 시각적 행 기준으로 사용한다.
   - **공백 span 보정**: `height <= 1`인 공백 span은 `top`이 실제 텍스트 행과 다를 수 있으므로, 같은 컬럼 내에서 가장 가까운 `height > 1` span의 `top`으로 보정한다.
5. 같은 컬럼 내에서 같은 `top`을 가진 `height > 1` span(가시 span)들을 수집한다. `height <= 1` span(공백)은 제외.
6. 수집된 span의 첫 번째와 마지막의 `data-offset`을 source offset으로 변환.
7. `{start: startSource, end: endSource + 1}` 반환. `end`는 마지막 글자 "다음" 위치.

**다중 컬럼 주의점**: 같은 Y 좌표가 다른 컬럼에서 다른 단(줄)일 수 있으므로, anchor span이 속한 컬럼만 검색한다.

#### 9.4.5 라인 인덱스 변환 유틸리티

**`_toFlatLineIndex(columnIndex, lineIndex)`**: 컬럼/라인 인덱스를 전체 라인 평탄화 인덱스로 변환한다.
- `columnIndex` 이전 컬럼들의 라인 수를 모두 합산 후 `lineIndex`를 더한다.

**`_fromFlatLineIndex(flatIndex)`**: 평탄화 인덱스를 `{columnIndex, lineIndex}`로 변환한다.
- 각 컬럼의 라인 수를 빼가며 `flatIndex`가 속한 컬럼을 찾는다.

**`_getLineEndSourceOffset(columnIndex, lineIndex)`**: 주어진 라인의 끝 source offset을 반환한다.
- `_findNextLineStart()`로 다음 라인의 시작 offset을 구한다.
- 다음 라인이 있으면 `nextStart - 1` (`\n` 위치 = 라인의 마지막 커서 위치). 빈 줄은 `nextStart - 1 = lineStart` (시작 = 끝).
- 다음 라인이 없으면(마지막 라인) `content.length`.

**`_findNextLineStart(columnContents, columnIndex, lineIndex)`**: 다음 라인의 시작 source offset을 반환한다.
- 같은 컬럼 내 다음 라인: `getLineStartSourceOffset(columnIndex, lineIndex + 1)`.
- 다음 컬럼의 첫 라인: `getLineStartSourceOffset(columnIndex + 1, 0)`.
- 둘 다 없으면 `null`.

#### 9.4.6 커서 표시 — 3단계 폴백

`_updateCursorPosition()`는 `renderedOffset()`이 null인 offset(\\n 위치)에서 다음 순서로 커서 위치를 결정한다.

1. **이전 문자 폴백**: `renderedOffset(offset - 1)`이 존재하면 `atEndOfChar = true`로 설정하여 이전 문자 rect의 오른쪽 끝에 커서를 표시한다. 일반 라인 끝의 \\n 위치(line2 마지막 글자 다음)에서 커서가 라인 끝에 표시되는 것은 이 경로이다.
2. **다음 문자 폴백**: 이전 문자도 없으면 `renderedOffset(offset + 1)`이 존재하면 다음 문자 rect의 왼쪽에 커서를 표시한다.
3. **line rect 폴백**: 인접 문자가 모두 없는 경우(빈 줄 시작)에만 `getLineInfoBySourceOffset()` + `getLineRect()`로 line div rect를 구하여 빈 줄의 시각적 위치에 커서를 표시한다. 커서 높이는 line div 높이가 아닌 폰트 크기(`getFirstColumnRect().fontSize`)를 사용하고, `top`은 line div 내 수직 중앙 정렬(`lineRect.top + (lineRect.height - fontSize) / 2`)로 배치한다.

빈 줄 자체(\\n이 연속하는 영역)에서는 인접 문자가 없으므로 3단계 line rect 폴백이 사용된다.

---

## 10. 소스 오프셋 vs 렌더링 오프셋

`TextEditCoordinateMapper`는 두 종류의 오프셋을 관리한다.

| 종류 | 정의 | 사용 위치 |
|------|------|-----------|
| 소스 오프셋 (source offset) | 원본 입력 문자열 내 위치. `\n` 문자와 제거되지 않은 공백을 모두 포함한다. | `cursorOffset`, `selection`, `setCursor`, `setSelection`, `getTextContent` |
| 렌더링 오프셋 (rendered offset) | 실제 DOM에 렌더링된 문자 위치. `\n`과 줄 앞뒤로 제거된 공백은 제외된다. | `getCharRect`, `getSpanByOffset`, `getTextRange` 내부 계산 |

`TextEditCoordinateMapper.sourceOffset()`과 `renderedOffset()`으로 양방향 변환이 가능한다.

### 10.1 `_rebuildMappings()`의 매핑 구축 과정

`_rebuildMappings()`는 `model.columnContents`를 순회하며 source offset과 rendered offset 간의 양방향 매핑을 구축한다. 이 매핑은 `column.element.ts`의 `renderText()`가 span에 기록하는 `data-source-offset`과 정확히 일치해야 한다.

**처리 순서**:

1. `renderedOffset = 0`, `sourceOffset = 0`로 시작.
2. 각 컬럼(column)의 각 라인(line)을 순회:
   a. 라인 시작 source offset을 `_lineSourceOffsets[columnIndex][lineIndex]`에 기록. 빈 줄도 포함.
   b. 각 파트(part)를 순회:
       - **선행 공백 처리** (`p === 0`, 첫 파트): `original[k] === ' '`인 동안 `leadingSpaces++`, 매핑 루프 **전**에 `sourceOffset += leadingSpaces`. 공백은 렌더링되지 않으므로 `renderedOffset`은 증가하지 않는다. 단, `firstOfBlock`가 true이면(텍스트 블록 맨 앞) 선행 공백을 유지하므로 이 처리를 건너뛰고 공백도 매핑 루프에서 일반 문자로 처리된다.
      - **매핑**: `_stripSpaces(original, isFirst, isLast)`로 양끝 공백을 제거한 content를 문자 단위로 순회. 각 문자에 대해 `_renderedToSource.set(renderedOffset, sourceOffset)`, `_sourceToRendered.set(sourceOffset, renderedOffset)`. 양쪽 모두 `++`.
       - **후행 공백 처리** (`p === line.parts.length - 1`, 마지막 파트): 매핑 루프 **후**에 `sourceOffset += trailingSpaces`. 공백은 렌더링되지 않으므로 `renderedOffset`은 증가하지 않는다. 단, `endOfBlock`가 true이면(텍스트 블록 맨 끝) 후행 공백을 유지하므로 이 처리를 건너뛰고 공백도 매핑 루프에서 일반 문자로 처리된다.
   c. `line.endOfBlock`이면 `sourceOffset++` (`\n` 문자 반영). `renderedOffset`은 증가하지 않는다.
3. 컬럼 범위(`_columnRanges`)와 컬럼 시작 오프셋(`_columnStartOffsets`) 기록.

**`_stripSpaces(content, isFirst, isLast, firstOfBlock, endOfBlock)`**: `renderText()`의 `_stripSpaces()`와 동일한 로직.
- `isFirst`이면 content 앞쪽 공백 제거. 단, `firstOfBlock`가 true이면(텍스트 블록 맨 앞) 선행 공백을 유지.
- `isLast`이면 content 뒤쪽 공백 제거. 단, `endOfBlock`가 true이면(텍스트 블록 맨 끝) 후행 공백을 유지.

**선행/후행 공백 처리 순서가 중요한 이유**: 선행 공백은 매핑 루프 **전**에 `sourceOffset`에 반영하고, 후행 공백은 매핑 루프 **후**에 반영한다. 이 순서가 뒤바뀌면 source offset과 rendered offset이 어긋나서(`off-by-one`) 커서 이동이 깨진다.

**`renderText()`와의 일치성**: `column.element.ts`의 `renderText()`는 동일한 `_stripSpaces()` 로직으로 공백을 제거하고, 선행 공백은 매핑 전에 `curSourceOffset += leadingSpaces`, 후행 공백은 매핑 후에 `curSourceOffset += trailingSpaces`로 처리한다. `_rebuildMappings()`는 이와 정확히 동일한 순서를 따른다. `firstOfBlock`/`endOfBlock`인 경우 양쪽 모두 공백 제거 및 offset 건너뛰기를 하지 않고 일반 문자로 처리한다.

### 10.2 매핑 예시

```
소스: "Hello\nWorld"
렌더링: "Hello" (컬럼 0) + "World" (컬럼 1)

소스 오프셋 0-4 → 렌더링 오프셋 0-4 (Hello)
소스 오프셋 5 (\n) → 렌더링 오프셋 없음
소스 오프셋 6-10 → 렌더링 오프셋 0-4 (World, 컬럼 1)
```

```mermaid
flowchart LR
    subgraph Source["소스 문자열"]
        S0[H]
        S1[e]
        S2[l]
        S3[l]
        S4[o]
        S5["\\n"]
        S6[W]
        S7[o]
        S8[r]
        S9[l]
        S10[d]
    end

    subgraph Rendered["렌더링된 DOM"]
        R0[H]
        R1[e]
        R2[l]
        R3[l]
        R4[o]
        R5[" " ]
        R6[W]
        R7[o]
        R8[r]
        R9[l]
        R10[d]
    end

    S0 -.->|"renderedOffset(0)=0"| R0
    S4 -.->|"renderedOffset(4)=4"| R4
    S5 -.->|"\n은 매핑 없음"| R5
    S6 -.->|"renderedOffset(6)=6"| R6
    S10 -.->|"renderedOffset(10)=10"| R10
```

매핑 규칙:

- `\n` 문자는 렌더링되지 않으므로 소스 오프셋에만 존재한다.
- 줄의 첫 파트 선행 공백과 마지막 파트 후행 공백은 렌더링에서 제거되어 매핑에 포함되지 않는다. `renderText()`의 `_stripSpaces()`와 동일한 처리다. 단, 텍스트 블록의 맨 앞(`firstOfBlock`)이나 맨 끝(`endOfBlock`)의 공백은 사용자 의도일 수 있으므로 제거하지 않고 일반 문자로 렌더링 및 매핑한다.
- 블록 경계(`endOfBlock`)마다 소스 오프셋이 1 증가하여 `\n`을 반영한다.

---

## 11. 커서 요소 (`<x-layout-cursor>`) 및 커서 렌더링 메커니즘

`<x-layout-cursor>`는 단락 shadow root 안에 절대 위치로 배치된 1px 너비의 수직 막대이다.

- 너비는 항상 `1px`이다.
- 깜빡이지 않는다.
- `visible` 속성으로 표시 여부를 제어한다. blur 상태에서는 숨기고, focus 상태에서 선택이 없을 때만 표시한다.
- 선택 영역이 있으면(`_cursorModel.selection !== null`이고 `anchor !== focus`) 커서를 숨긴다.

### 11.1 `_updateCursorPosition()` 전체 로직

`_updateCursorPosition()`은 현재 `_cursorModel.offset`과 소속(`bias`)을 기준으로 커서의 DOM 위치를 결정한다. 다음 우선순위로 처리한다.

#### 11.1.1 낙관적 span 경로 (최우선)

`_optimisticSpan`이 DOM에 존재하면 (`_optimisticSpan.parentNode !== null`), 낙관적 span의 rect를 기준으로 커서 위치를 결정하고 종료한다.

1. `spanRect = _optimisticSpan.getBoundingClientRect()`.
2. `textFrameRect = textFrame.getBoundingClientRect()`.
3. `scale = layoutDocEl.editManager.scale`.
4. `localLeft = (spanRect.left - textFrameRect.left) / scale`.
5. `visualWidth = spanRect.width / scale`.
6. `widthRatio = span.dataset.widthRatio` (낙관적 span 생성 시점에 적용된 장평 — 런 `widthRatio` 오버라이드 포함. 기록 실패 시 `textFrame.model?.widthRatio ?? 1` 폴백).
7. `layoutWidth = widthRatio > 0 ? visualWidth / widthRatio : visualWidth`. span은 `scale: (widthRatio × 0.88), 1` 스타일을 가지므로, `getBoundingClientRect().width`는 `레이아웃 너비 × widthRatio`이다. `widthRatio < 1`(장평 축소)일 때 시각적 right가 레이아웃 right보다 작아 커서가 왼쪽으로 어긋나는 것을 방지하기 위해 레이아웃 너비를 복원한다.
8. `cursorEl.top = (spanRect.top - textFrameRect.top) / scale`.
9. `cursorEl.left = localLeft + layoutWidth` (span의 레이아웃 right).
10. `cursorEl.height = spanRect.height / scale`.
11. `textarea` 위치도 span rect 기준으로 동기화 (IME 입력기가 커서 근처에 떠 있도록).
12. 선택 영역이 있으면 커서 숨김, 아니면 `visible = _isFocused`.

#### 11.1.2 bias 기반 커서 위치 보정

낙관적 span이 없으면, `_cursorModel.bias`에 따라 phantom end placement의 소유를 판정한다. 기본 조회는 `getCursorPlacement(offset, preferLineEnd=true)` — 라인 끝 주차 offset에서 phantom end placement(이전 라인 끝 문자의 오른쪽, `atEndOfChar: true`)를 우선한다.

- **bias `'end'`** (라인 끝 소속 — End 착지 주차 등): phantom placement가 정상이므로 가드하지 않는다. 커서가 이전 라인 끝 문자의 오른쪽에 그려진다.
- **bias `'start'` same-line 가드** (라인 시작/다음 라인 소속): preferLineEnd가 반환한 phantom placement가 이전 라인을 참조하면(라인 끝 경계 offset을 이전 라인 끝으로 채우는 케이스) same-line 검사에 실패하여 `preferLineEnd=false` 기본 placement로 폴백하고, 폴백 placement도 소속 라인이 다르면 line rect 폴백으로 떨어뜨린다 — 커서가 2 라인 위 끝이나 이웃 라인 경계에 그려지는 것을 방지한다.

#### 11.1.3 `renderedOffset === null` 폴백 (3단계)

placement 조회 후에도 렌더 가능한 배치가 null이면(`\n` 위치, trailing space, 빈 줄 시작 등), 다음 3단계 폴백으로 커서 위치를 결정한다.

1. **이전 문자 폴백** (`atEndOfChar = true`): `offset > 0`이면 `renderedOffset(offset - 1)`을 시도. 존재하면 이전 문자 rect의 오른쪽 끝에 커서 표시. 일반 라인 끝의 `\n` 위치(라인 마지막 글자 다음)에서 커서가 라인 끝에 표시되는 것이 이 경로이다.
2. **다음 문자 폴백** (`atEndOfChar = false`): 이전 문자도 없으면 `offset < content.length`이면 `renderedOffset(offset + 1)`을 시도. 존재하면 다음 문자 rect의 왼쪽에 커서 표시.
3. **line rect 폴백**: 인접 문자가 모두 없는 경우(빈 줄 시작)에만 `getLineInfoBySourceOffset(offset)` + `getLineRect(columnIndex, lineIndex)`로 line div rect를 구하여 빈 줄의 시각적 위치에 커서를 표시한다.
   - 커서 높이: `getFirstColumnRect().fontSize` (line div 높이가 아님).
   - 커서 top: `lineRect.top + (lineRect.height - fontSize) / 2` (line div 내 수직 중앙 정렬).
   - 커서 left: `textAlign`에 따라 `left`/`center`/`right` 정렬.
   - 종료 후 return.

#### 11.1.4 `offset === 0` 빈 단락

`renderedOffset === null`이고 `offset === 0`이면 `getFirstColumnRect()`로 커서 위치를 결정한다.
- `cursorEl.top = firstCol.top`, `left = firstCol.left`, `height = firstCol.fontSize`.
- 종료 후 return.

#### 11.1.5 일반 문자 위치

`renderedOffset !== null`이면 `getCharRect(renderedOffset)`로 문자 rect를 획득한다.

- `rect.height <= 1`이면(공백 문자 등):
  - `cursorHeight = getFirstColumnRect().fontSize`.
  - `cursorTop = _resolveFallbackTop(renderedOffset, cursorHeight)`.
- 그 외: `cursorHeight = rect.height`, `cursorTop = rect.top`.
- `atEndOfChar`이면 `left = rect.left + rect.width` (문자의 오른쪽).
- 아니면 `left = rect.left` (문자의 왼쪽).
- `textarea` 위치도 커서 위치로 동기화.
- 선택 영역이 있으면 커서 숨김, 아니면 `visible = _isFocused`.

```mermaid
flowchart TD
    A["updateCursorPosition"] --> B{"_optimisticSpan in DOM?"}
    B -->|Yes| C["낙관적 span rect 기준 위치, 종료"]
    B -->|No| D["스틱 상태별 renderedOffset/atEndOfChar 보정"]
    D --> E{"renderedOffset === null?"}
    E -->|Yes| F1["이전 문자 폴백 atEndOfChar=true"]
    F1 -->|실패| F2["다음 문자 폴백 atEndOfChar=false"]
    F2 -->|실패| F3["line rect 폴백: 빈 줄, 종료"]
    F1 -->|성공| G["getCharRect"]
    F2 -->|성공| G
    E -->|No| G
    G --> H{"rect.height <= 1?"}
    H -->|Yes| I["fontSize 높이 폴백 + _resolveFallbackTop"]
    H -->|No| J["rect.height 사용"]
    I --> K{"atEndOfChar?"}
    J --> K
    K -->|Yes| L["left = rect.left + rect.width"]
    K -->|No| M["left = rect.left"]
    L --> N["textarea 위치 동기화"]
    M --> N
    N --> O{"선택 영역?"}
    O -->|Yes| P["커서 숨김"]
    O -->|No| Q["visible = _isFocused"]
```

### 11.2 `_resolveFallbackTop()` 로직

공백 등 `height <= 1`인 span에서 커서의 `top`을 결정한다. 공백 span은 `top`이 실제 텍스트 행과 다를 수 있으므로, 인접한 일반 문자의 `top`을 우선 사용한다.

1. 후보: `[renderedOffset - 1, renderedOffset + 1]` (이전/다음 문자).
2. 각 후보의 `getCharRect()`를 확인.
3. `height > 1`인 첫 번째 인접 문자의 `top`을 반환.
4. 둘 다 실패하면 `rect.top - cursorHeight` 반환 (공백이 첫 행에 있는 경우 등).

### 11.3 커서 좌표계

커서 요소의 `top`/`left`/`height`는 모두 **textFrame local coordinate**(transform: scale 적용 전 픽셀)를 기대한다. `getBoundingClientRect()`는 transform 적용 후의 viewport 픽셀을 반환하므로, 모든 좌표를 `EditManager.scale`로 나누어 local coordinate로 변환한다. 단 `fontSize`는 `getComputedStyle`에서 오므로 local coordinate와 동일하여 보정하지 않는다.

---

## 12. 선택 영역 요소 (`<x-layout-selection>`)

`<x-layout-selection>`은 선택된 텍스트 위에 반투명 사각형 오버레이를 렌더링한다.

- 기본 색상은 `rgba(0, 100, 200, 0.3)`이다.
- `setRanges(rects: Rect[])`로 시각적 선택 영역을 갱신한다.
- `rects`는 `TextEditCoordinateMapper.getTextRange()`에서 반환된 단락 로컬 좌표이다.
- 선택 영역이 있을 때는 커서를 숨긴다.

### 12.1 `_updateSelection()` 로직

1. `_cursorModel.selection`이 null이면 `this._selectionEl.setRanges([])`로 선택 영역을 제거.
2. 선택이 있으면 `normalized()`로 시작/끝을 정렬.
3. `getTextRange(start.textOffset, end.textOffset)`로 선택 사각형 배열을 획득.
4. `setRanges(ranges)`로 시각적 선택 영역을 갱신.
5. `this._cursorEl.visible = false`로 커서를 숨긴다.

### 12.2 `getTextRange()` 로직

1. 모든 컬럼을 순회하며, `startOffset < columnEndOffset`이고 `endOffset > columnStartOffset`인 컬럼만 처리.
2. 해당 컬럼의 span 중 source offset이 범위 안에 드는 rect를 단락 로컬 좌표로 수집.
3. rect를 `top`, `left` 순서로 정렬.
4. 같은 행의 연속된 rect를 간격에 관계없이 병합. 오른쪽 끝까지 확장해 글자 사이 빈 공간도 선택 영역으로 덮는다.
5. 행별로 하나의 rect를 결과 배열에 추가.

```mermaid
flowchart TD
    A[getTextRange] --> B[모든 컬럼 순회]
    B --> C[범위 내 span rect 수집]
    C --> D["top/left로 정렬"]
    D --> E{"같은 행?"}
    E -->|Yes| F["병합: rightmost 확장"]
    E -->|No| G[결과에 현재 rect 추가]
    F --> H[다음 rect]
    G --> H
    H --> I[최종 Rect[] 반환]
```

---

## 13. 호스트 프로그램 연동 가이드

아래 예시는 신문 레이아웃 편집 프로그램에서 `layout-element`의 텍스트 편집 모드를 사용하는 전형적인 패턴이다.

```ts
import {
  LayoutTextFrameElement,
  SelectionRange,
  ColorRegistry,
  FontLoader,
} from 'layout-element';

// 1. 레이아웃 문서 초기화
async function initDocument() {
  await ColorRegistry.getInstance().init();
  await FontLoader.getInstance().init();

  const doc = document.createElement('x-layout-page');
  document.body.appendChild(doc);
  doc.data = pageData; // PageData
}

// 2. 텍스트 편집 모드 활성화
const textFrame = doc.querySelector('x-layout-text-frame') as LayoutTextFrameElement;
textFrame.editableText = true;

// 3. 상태 읽기
const controller = textFrame.editController!;
console.log(controller.cursorOffset);       // 현재 커서 오프셋
console.log(controller.selection);          // 현재 선택 영역

// 4. 커서 설정 및 포커스
controller.setCursor({ textOffset: 5 });
controller.focus();

// 5. 선택 영역 설정
controller.setSelection(SelectionRange.fromOffsets(0, 10));

// 6. 텍스트 변경 이벤트 감시
textFrame.addEventListener('render-error', (e) => {
  const detail = (e as CustomEvent).detail;
  if (detail.type === 'text-overflow') {
    console.warn(`Text overflow: ${detail.overflow} lines`);
  }
});

// 7. 텍스트 편집 모드 비활성화
textFrame.editableText = false;
```

### 13.1 초기화 순서 상세

1. `ColorRegistry.getInstance().init()` — `color.json`을 fetch하여 CSS 변수 `--colorman-{name}`을 주입.
2. `FontLoader.getInstance().init()` — `fonts.json`을 fetch하여 `FontFace`를 등록.
3. `<x-layout-page>`를 생성하고 `data` 속성에 `PageData`를 설정.
4. `document.render()`를 호출. `connectedCallback`에서 자동으로 `layout()`은 실행되지만, 첫 렌더링을 보장하려면 수동 호출이 필요할 수 있다.
5. 편집할 `<x-layout-text-frame>` 요소를 찾는다.
6. `textFrame.editableText = true`로 텍스트 편집 모드를 활성화.

### 13.2 외부 텍스트 변경 패턴

호스트 프로그램이 단락의 텍스트를 코드로 변경할 때는 반드시 `textFrame.render()`를 호출해야 한다.

```ts
textFrame.model!.textContent = "새 텍스트";
textFrame.render(); // postRender() 자동 호출
```

`render()`가 실행되면 내부에서 `postRender()`를 호출하므로, 호스트는 별도로 `postRender()`를 호출할 필요가 없다.

### 13.3 편집된 텍스트 읽기

`textFrame.data`의 `content` 필드는 렌더링된 실제 텍스트를 반환한다.
편집 모드에서 텍스트가 수정된 경우, `model.textContent`의 값이 반영되며,
모델이 아직 없는 초기 상태에서는 setter로 전달된 원본 콘텐츠를 반환한다.

```ts
const currentText = textFrame.data.content; // 편집 반영된 실제 텍스트
```

편집 중인 텍스트를 읽을 때 `textFrame._content`가 아닌 `textFrame.data.content`를 사용해야
최신 렌더링 상태를 가져올 수 있다.

### 13.4 커서/선택 프로그래밍 방식 제어

```ts
controller.setCursor({ textOffset: 5 });
controller.setSelection(SelectionRange.fromOffsets(0, 10));
controller.focus(); // 커서/선택 표시
```

`setCursor`와 `setSelection`은 `_cursorModel`만 갱신하고 시각적 업데이트를 수행한다. 실제로 보이게 하려면 `focus()`를 호출해 textarea에 포커스를 줘야 한다.

### 13.5 오버플로우 처리

```ts
textFrame.addEventListener('render-error', (e) => {
  const detail = (e as CustomEvent).detail;
  if (detail.type === 'text-overflow') {
    console.warn(`오버플로우: ${detail.overflow}줄`);
  }
});
```

`render-error` 이벤트는 `textFrame.render()` 내부에서 overflow가 0보다 클 때 `bubbles: true`, `composed: true`로 디스패치된다. 호스트는 이 이벤트를 받아 사용자에게 경고하거나 단락 높이를 조정할 수 있다.

### 13.6 undo/redo 구현 가이드

- 호스트 프로그램이 `model.textContent` 변경 이력을 스택으로 관리한다.
- undo: 이전 `textContent`를 복원한 후 `textFrame.render()` 호출.
- redo: 다음 `textContent`를 복원한 후 `textFrame.render()` 호출.
- 커서 위치도 함께 저장/복원해야 사용자 경험이 자연스럽다.

```ts
const history: { content: string; cursor: number }[] = [];
let historyIndex = -1;

function pushState(content: string, cursor: number) {
  historyIndex++;
  history.length = historyIndex;
  history.push({ content, cursor });
}

function undo() {
  if (historyIndex <= 0) return;
  historyIndex--;
  const state = history[historyIndex];
  textFrame.model!.textContent = state.content;
  textFrame.render();
  textFrame.editController?.setCursor({ textOffset: state.cursor });
  textFrame.editController?.focus();
}

function redo() {
  if (historyIndex >= history.length - 1) return;
  historyIndex++;
  const state = history[historyIndex];
  textFrame.model!.textContent = state.content;
  textFrame.render();
  textFrame.editController?.setCursor({ textOffset: state.cursor });
  textFrame.editController?.focus();
}
```

호스트 프로그램은 다음 사항을 유의해야 한다.

- `ColorRegistry`와 `FontLoader`를 먼저 초기화해야 한다.
- 외부에서 텍스트를 변경하면 `textFrame.render()`를 호출해야 한다.
- `render-error` 이벤트로 텍스트 오버플로우를 감지할 수 있다.
- undo/redo 스택은 호스트 프로그램이 직접 구현해야 한다.

---

## 14. 알려진 제약 사항

| 제약 | 설명 | 이유 및 향후 개선 방향 |
|------|------|------------------------|
| 인라인 스타일 편집 (구현됨) | 굵게, 기울임, 글자 색상/크기/폰트 편집은 `EditManager.applyInlineStyle()` / `toggleInlineStyle()`로 지원한다. | 내부적으로 `RunMap`(`src/edit/run-map.ts`)이 textarea 평문 오프셋 ↔ 인라인 런 매핑을 관리한다. 텍스트 입력/삭제/IME 조합 후 `model.textContent`를 `insertTextIntoInline`/`deleteTextFromInline`으로 갱신하고 `runMapFromContent`로 런 맵을 재추출하여 항상 일관성을 유지한다. 스타일 적용은 `applyStyleToRange`로 런 맵을 갱신 후 `plainToInline`으로 엔진에 반영한다. 커서 위치의 런 경계(시작/끝)에서 입력 시 직전 런의 스타일을 상속받아 타이핑 연속성을 보장한다. |
| 상태 기반 스타일 주입 (구현됨) | 텍스트/문단 스타일 주입은 `EditManager.applyTextStyle()` 단일 진입점이 담당한다. | 판별표와 캐스케이드 동작은 § 6A.5.1 참조. 호스트는 인라인 데이터를 직접 생성하지 않는다. 정규화(`normalizeRunMap`)가 문단 기본과 동일한 런을 자동 해제하므로 content 배열은 항상 최소 런 형태를 유지한다. 정규화는 포커스/blur/주입 시 자동 수행된다. |
| 스레드 프레임 경계 이동 (구현됨) | 스레드 프레임의 편집 커서는 **story 절대 좌표계**를 쓴다 — `TextEditCoordinateMapper`가 placement/라인 맵을 `contentFrom` 기준으로 구축해 프레임 로컬(렌더 span·엔진 쿼리)과 절대(story) 공간을 변환한다. 화살표/Backspace/타이핑으로 커서가 프레임 coverage를 벗어나면 `EditManager.transferCursorToOwningThreadtextFrame`이 소유 프레임으로 포커스를 이관한다. 가상화로 분리된 면의 이관 대상은 마운트 후 이관된다(`_materializeTextFrame`). 경계점은 **start와 end 양쪽**이 있다 — tail 오프셋은 이전 프레임의 visible 끝(end)이자 다음 프레임의 배치 시작(start)이므로 양쪽 coverage가 동시에 주장하며, 이동 방향이 소유를 결정한다: 좌측 이동(ArrowLeft/ArrowUp)은 start 경계점에서 이전 프레임으로, 우측/하측 이동(ArrowRight/ArrowDown)은 end 경계점에서 다음 프레임으로 편입한다. 단, 인접 프레임의 `coverage === null`(빈 후속/선행 프레임)이면 커서·선택(`transferSelectionToOwningThreadtextFrame`) 모두 이관하지 않는다. 또한 빈 후속 스레드 프레임으로 포커스 진입(`focusTextFrame`·마우스 클릭/더블클릭/트리플클릭) 시 `resolveThreadFocusTarget`을 통해 텍스트가 존재하는 마지막 앞선 프레임의 끝(전체가 비어 있으면 head `0`)으로 리다이렉트하며, `navigateByTab`은 빈 후속 스레드 프레임을 건너뛴다. (결함 이력: end 경계점의 right 편입 분기 부재로 ArrowDown@tail이 "소유" 판정으로 early return해 다음 프레임 이관이 안 됐다 — verify-threading-browser [7] 7e/7f/7g가 잠근다.) IME 조합 중에는 이관하지 않는다(compositionend 후). 검증: `verify-threading-browser.mjs` [7], `src/edit/thread-empty-frame-focus.test.ts`. | 비-스레딩 문단은 `contentFrom = 0`이라 변환이 항등이다 (스냅샷 byte-identical 방어). **story 절대 인덱싱 계약**: 스레드 프레임은 story 전체를 `textContent`/`plainText`로 소유하므로, 라인 walk(`TextFrameEngine._cursorLineWalk`)이나 렌더 span walk(`LayoutColumnElement.renderText`/_computePerfSourceOffsets/_computeSkippedLineOffsets)가 plain을 인덱싱하는 모든 지점(`\n` 소비 판정, 오버플로 경계의 공백/`\n` 조사)은 `plain[this._contentFrom + 로컬 offset]`처럼 **절대 인덱스로 읽어야 한다** — 워크의 누적 offset은 로컬(0 = contentFrom 글자)이고 plain은 story 절대 공간이므로. 로컬 오프셋을 그대로 인덱싱하면 2번째 프레임(contentFrom > 0)부터 `\n` 소비가 실패해 이후 라인 레인지·span key가 -1 시프트되고, 시프트가 렌더/엔진 양측에 자기일관적이라 **커서가 지정 offset보다 한 글자 오른쪽(+1)에 렌더**된다 (사용자 보고 "2번째 스레드부터 엔터 후 커서 +1" — 체인 배치 contentFrom은 파트 합산 기반이라 무영향이라 "배치는 맞는데 커서만 +1"). 검증: `verify-threading.mjs` [19] (엔진 레인지), `verify-threading-browser.mjs` [13] (절대 위치 기준 — span key 상대 비교는 시프트를 못 잡으므로 story 문자에서 기대값을 직접 산출). |
| 스레드 교차 선택 (드래그·API·키보드 지원) | 한 스레드의 프레임 경계를 넘는 텍스트 선택을 지원한다 — 마우스 드래그(체인 프레임 위로 확장), `EditManager.setThreadSelection()` 프로그래밍 API, Shift+Arrow 키보드 확장(anchor 보존 이관). 선택은 story 절대 좌표계로 관리되며 각 프레임에 mask 하이라이트가 표시되고, 교차 범위에 인라인 스타일/문단 스타일/타이핑 치환이 체인 전체에 반영된다. 상세는 § 14.1(스레드 교차 선택) 참조. | 단일 소스는 포커스 컨트롤러의 `SelectionRange`(story 절대 오프셋)이며 manager는 파생 상태(스레드 id + 타 프레임 mask)만 소유한다. 수직 이동의 x-carry는 미지원 (경계 오프셋 착지). 서로 다른 스레드를 가로지르는 선택은 미지원 (한 번에 한 스레드). |
| undo/redo 없음 | 실행 취소/다시 실행 스택은 호스트 프로그램이 직접 구현해야 한다. | 텍스트 변경 이력을 보관하면 메모리/복잡도 증가. 라이브러리는 최소한의 상태만 유지하고, 호스트가 정책을 결정하도록 설계되었다. |
| 드래그 앤 드롭 없음 | 텍스트를 마우스로 끌어 이동하는 기능은 지원하지 않는다. | 선택 핸들과 drop target 계산이 추가로 필요. 클립보드 기반 잘라내기/붙여넣기로 대체 가능하다. |
| 모바일 키보드 제한 | `_computeTextChange`가 모든 모바일 입력 패턴을 처리하지 못할 수 있다. | 모바일 IME는 composition 없이도 `beforeinput`/`input` 데이터를 변형. 더 많은 입력 이벤트를 수집하고 테스트해야 한다. |
| 폰트 패밀리 고정 | `FontLoader.getFontFamily()`는 현재 `'Myoungjo'`를 하드코딩으로 반환한다. 폰트 패밀리 매핑은 구현되어 있지 않다. | font name → family 매핑 테이블이 아직 없다. `fonts.json`에 family 필드를 추가하고 매핑 로직을 구현해야 한다. |
| 단어 경계 단순화 | `_isWordBoundary()`는 공백 문자(`\s`)만 검사한다. 따라서 CJK 단어 선택이 예상대로 동작하지 않을 수 있다. | CJK 문장 부호, 음절 경계, 언어별 단어 분할을 추가해야 한다. |

### 14.1 스레드 교차 선택 (v1 — 드래그 + 프로그래밍 API)

한 스레드(story)가 여러 프레임 문단에 걸쳐 흐를 때, 프레임 경계를 넘는
텍스트 선택을 지원한다. 마우스 드래그(체인 프레임 위로 확장)와
`EditManager.setThreadSelection()` 프로그래밍 API 두 경로가 있다.

**좌표계**: 선택의 단일 소스는 포커스 컨트롤러의 `SelectionRange`(story 절대
평문 오프셋)다. 스레드 프레임의 편집 좌표계가 이미 story 절대 공간이므로(§
스레드 프레임 경계 이동), 교차 선택은 표현 자체가 자연 성립한다 —
`SelectionRange.fromOffsets(50, 200)`이 프레임을 넘어도 오프셋은 유효하다.
`EditManager`는 파생 상태(스레드 id + 타 프레임 mask)만 소유한다(이중 상태
금지 — `threadSelection` getter는 컨트롤러 selection의 파생 뷰).

**API**:

- `setThreadSelection(threadId, anchor, focus): boolean` — 스레드 미발견이면
  `false`. focus 오프셋 소유 프레임을 판정해(경계는 다음 프레임 우선,
  coverage 밖은 최근접 프레임 가장자리 클램프) 포커스 컨트롤러가 체인 소속이면
  `setSelection`하고 아니면 `focusTextFrame(프레임요소, { selection })`한다.
- `clearThreadSelection()` — 전 프레임 mask 제거 + 컨트롤러 selection 해제.
- `threadSelection` getter — `{ threadId, anchor, focus }` 또는 null.
- `mapPointToThreadOffset(threadId, clientX, clientY)` — 체인 프레임
  히트테스트 위임 (드래그 폴백 소비).

**mask 소유 계약**: 선택 소유 프레임(focus 오프셋 소유, 컨트롤러 보유)의
하이라이트는 컨트롤러의 `<x-layout-selection>`이 단일 소유하고, manager
mask(`<x-layout-selection data-thread-selection>`)는 **타 프레임에만**
생성된다 — 포커스 프레임에 manager mask가 생기면 이중 하이라이트가 된다.
비포커스 프레임에 `TextEditController`를 생성하지 않는다(편집 세션·textarea·
포커스 부작용 회피) — mask는 컨트롤러 없이 manager가 직접 문단 shadow에
부착한다.

**클립 계약**: mask rect는 각 프레임이 자기 화면 구간만 잘라 그린다 —
`threadtextFrameCoverage`(edit-manager-introspect.ts, 커버리지 단일 소스)와의
반개구간 `[cov.start, cov.end)` 교차로 클립되며, 프레임 경계 공유 오프셋은
항상 이후 프레임 소속(이중 하이라이트 금지). overset(체인 어느 프레임도
커버하지 않는 구간)으로의 확장은 클램프된다. mask rect 산출은 엔진
`getSelectionRects` 단일 경로이며(§4.4), DOM span 직독은 금지다 — mm→px
변환 공식은 mapper `_getTextRangeFromEngine`과 동일(`(r.left - absLeft) × ppm`,
scale 나눗셈 불필요). 재동기는 rAF 1회 병합(`_scheduleThreadMaskSync`)이며,
실행 시점에 컨트롤러 selection을 다시 읽으므로 편집 → 체인 재배치 flush가
완료된 이후의 신선한 엔진 상태로 재클립된다(E-2 microtask 계약 이후 시점).

**드래그 교차 확장**: 드래그가 자기 문단 밖 좌표로 나가면(엔진 히트테스트의
nearest 폴백이 문단 밖에서도 non-null을 반환하므로 rect 게이트로 판별) 같은
체인의 다른 프레임을 히트테스트(`mapPointToThreadtextFrames` — textFrame rect
게이트 + `engine.getOffsetFromPoint` + `+contentFrom` + coverage 클램프)해
focus를 story 오프셋으로 확장한다. 체인 밖 좌표는 이전 focus를 유지한다.
IME 조합 중에는 폴백하지 않는다(조합 상태 훼손 방지 — 이관 금지 선례 준용).

**편집 연산**: 교차 선택에 `applyInlineStyle`/`toggleInlineStyle`을 적용하면
writeback → 체인 재배치가 자동 수렴하고 전 프레임에 반영된다 — 인라인 스타일
변이(`applyStyleToRange`)가 이미 story-절대라 기존 경로 그대로 동작한다.
타이핑 치환·삭제·cut/copy·paste도 교차 범위에서 동작한다(textarea가 story
전체를 가지므로). 편집 후 mask는 rAF 재동기로 신선한 커버리지에 재클립된다.

**검증**: `scripts/verify-thread-selection-browser.mjs` (21항목 — v1: 프로그래밍
설정/교차 mask/클립 기하 패리티/포커스 일관/clear/드래그 생성·리버스·클램프/
인라인 스타일 교차/타이핑 치환/비스레드 무영향/포커스 스위치 정리 + v2:
Shift+ArrowRight/Left/Up 경계 확장·키보드 확장 후 편집·문단 스타일 교차·
더블클릭 워드·가상화 park 강등·v1 API 불변).

### 14.1.1 스레드 교차 선택 v2 — 키보드 확장·문단 스타일·가상화

**Shift+Arrow 경계 확장**: 네비게이션 모듈(`text-navigation.ts`)의 Shift 분기에
`extendSelectionAcrossThreadBoundary` 훅이 추가되었다 — 확장 목표(±1, 라인
경계)가 현재 프레임 coverage 밖이면 `EditManager.transferSelectionToOwningThreadtextFrame`
으로 소유 프레임에 포커스를 이관하고 selection을 `SelectionRange.fromOffsets(anchor,
target)`으로 재구성한다. anchor는 story 절대 좌표라 프레임이 바뀌어도 유효하다.
수직 이동(ArrowUp/Down)은 `computeVerticalOffset`가 null(프레임 첫/마지막
라인)일 때 `threadBoundaryUp/Down` 경계 오프셋을 목표로 확장한다. **구현
계약**: focusTextFrame의 `selection` 옵션은 `CursorModel.offset`을 갱신하지
않으므로, 이관은 `cursorOffset` 이후 `setSelection`을 이중 수행한다 — 생략하면
offset이 이전 프레임의 옛값으로 남아 되돌아가는 이관 루프가 생긴다 (실측
결함). 훅 진입 시 selection이 null(커서 상태)이면 anchor는 현재 cursorOffset
에서 취득한다. overset 목표는 `clampOffsetToThreadChain`(체인 합집합 클램프)으로
가장자리에 클램프된다. **비-Shift 커서 이동은 무변경** — 모든 확장 로직은
`isThreadtextFrame && Shift` 분기 뒤에 있으며 `verify-caret-parking.mjs` 37항목이
잠근다.

**키 hold shiftKey 재평가 방어**: 브라우저 키 hold(자동 반복) 중 경계 이관이
일어나면 이후 repeat keydown의 `event.shiftKey`가 `false`로 재평가되어 확장
중인 선택이 해제될 수 있다 (사용자 실측: hold 중 경계 이관 후 선택 소실).
`EditManager.recordTransferKeyContext(key, shift)`가 마지막 경계 이관의 키
컨텍스트를 기록(200ms 창)하고, 컨트롤러는 repeat keydown에서
`_heldKeyIsShiftExtending(event.key)`으로 교정 값을 우선 판정한다 — 재평가가
아니라 이관 시점의 원값이 진실이다. 소유 규율: 이 방어는 **확장 이관 시에만**
기록되며, 기록된 컨텍스트는 해당 키의 hold가 끝나면 무효다. 검증:
`scripts/verify-thread-selection-browser.mjs` 항목 22.

**transferSelectionToOwningThreadtextFrame(storyOffset, direction)**: 커서 이관
(`transferCursorToOwningThreadtextFrame`)과 경계점 방향 소유 판정을 공유하지만
selection을 유지·확장한다. 목표가 현재 프레임 coverage 내부면 false (컨트롤러
내부 `extendSelection` 소유), 체인 밖이면 가장자리 클램프.

**문단 스타일 교차 적용**: `applyTextStyle(textPatch, paragraphPatch)`에서
selection이 스레드 체인을 가로지르면 paragraphPatch(문단 전용 필드)가
**선택이 닿는 타 프레임**에도 전파된다 (`_applyThreadParagraphStyleToSiblings`).
anchor 프레임(포커스)은 `_applyTextStyle`이 이미 처리하므로 이중 적용
금지다. 문단 전용 필드는 모두 ParagraphStyle 소속으로
paragraphPatch에 직접 전달되며 (구 textPatch→ParagraphStyle 캐스팅 합병은
type 이동으로 소거 — DEF-3 오주입 재발 방지), 인라인 가능
필드는 selection 경로의 의미("그 영역에만 적용")를 유지하기 위해 전파하지
않는다. 인라인 patch 자체는 story-절대 런 적용이라 전파가 불필요하다
(v1 검증 [9]).

**가상화 park 강등**: 체인 프레임이 park되면(detach → 컨트롤러 destroy →
포커스 해제 — verify-virtualization E 계약) 교차 선택도 함께 해제된다 —
선택의 단일 소스(포커스 컨트롤러 SelectionRange)가 사라졌으므로 파생
스냅샷(`_threadSelection`)도 `_unregister`에서 소멸시킨다 (getter의 컨트롤러
없음 폴백 경로가 해제된 선택을 살아있는 것처럼 반환하는 누수 방지).
unpark 후에는 v1 API로 재설정이 가능하다 — mask는 포커스가 살아있을 때만
재부착된다.

**React 호스트**: `useThreadSelection(manager)` 훅으로 교차 선택 상태 구독
(`threadSelection`)·설정(`setThreadSelection`)·해제(`clearThreadSelection`)이
가능하다 — `focusChange`/`textChange`/`selectionStart`/`selectionEnd` 이벤트에
파생 뷰가 재동기된다.

### 14.13 오인 방지 — 조사/수정 중 확정한 정상 항목 (2026-09-17 감사 스레드)

좌표 공간·오프셋 공간을 다루는 수정에서 반복되는 의심 패턴을 확정 기록한다 —
후속 조사자가 같은 의심을 다시 파지 않도록 한다:

- **엔진 지면-절대 게터의 absTop/absLeft 합산은 정확하다** — `getCharRect`·
  `getSelectionRects`·`getCompositionMarkerRects`는 모두 **지면-절대 mm**
  (parentAbsRect 포함)을 반환한다. "absTop이 더해져 있다"는 결함이 아니라 계약이다 —
  감산이 필요한 것은 **소비처**(컨트롤러 overlay `(rect.x - absLeft) × ppm`,
  mapper `_getTextRangeFromEngine`)다. 폴백 커서가 음수 top에 배치되는 결함(DEF-1)은
  엔진 게터가 아니라 **소비처가 문단-로컬 게터(`genLineStyle().top`)에서 절대 원점을
  감산한 것**이 원인이었다 — 두 종류 게터의 공간을 혼동하지 말 것.
- **`getCharRect`의 `_ccShiftFor` 보정은 계약이다** — plain(커서 모델) 공간 입력을
  cc(파트 합산) 공간으로 정규화하는 `\n` 경과 보정(§3.3 `plain↔cc 공간 보정 게이트`).
  보정 누락으로 오독하지 말 것 — 조합 overlay 수정(DEF-2) 후 deco 좌표가
  `getCharRect(조합 시작).left`와 ±1.5px 일치함을 CT-1b 실측으로 재확인.
- **엔진 쿼리의 오프셋 공간은 게터마다 다르다** — `getCharRect`·`getSelectionRects`·
  `getCompositionMarkerRects`는 **프레임-로컬 plain 오프셋을 입력**으로 받고
  (`contentFrom` 미포함), `getCursorPlacement`는 **story 절대 오프셋을 입력**으로
  받아 참조 오프셋을 프레임 로컬로 반환한다. 공간을 추측하지 말고 각 게터의 JSDoc을
  먼저 읽을 것 — 소비처(mapper/컨트롤러)가 변환을 소유하므로 엔진 반환값의 공간은
  JSDoc 계약이 단일 진실이다.
- **`forceUnderline`은 underline 트랙에만 적용한다** — 조합 밑줄 강제(§6.2 표면 무관
  계약)를 `_applyOptimisticDecorations`의 breakline 트랙에 확장하지 않는다. breakline은
  조합 마커 대상이 아니며 런 설정 폴백이 정확한 의미론이다.
- **`_applyThreadParagraphStyleToSiblings`의 `_textPatch` 미사용 파라미터는 의도다** —
  문단 필드가 ParagraphStyle 소속이 된 후 sibling 전파는 paragraphPatch만 전달한다.
  "textPatch 라우팅 누락"이 아니며, textPatch→ParagraphStyle 캐스팅 합병을 재도입하면
  sibling `paragraphStyle`에 쓰레기 키 오주입이 재발한다 (§14.1 참조).
- **`getCommonStyleInRange`의 TextStyle 반환에 문단 필드가 없는 것은 정상이다** —
  문단 전용 필드(`ParagraphStyle` 소속)는 이 게터의 범위 밖이며 `effectiveParagraphStyle`에서 조회한다.
- **`verify-progressive-layout.mjs`의 "G. flush: 커서 좌표계 보장" FAIL은 선존재다** —
  baseline(d675f61)에서도 실패(stash 재현 ×3)하는 기존 실패이며, 편집 레이어 수정의
  회귀 판정 근거로 쓰지 않는다.
- **문단 블록(`\n`) · 문자 스타일 편집 계약 (`applyStyleName` · `applyCharacterStyleName` · `spliceParagraphBlocks`)**:
  - 포커스 편집 중 `applyStyleName(name)`은 커서 또는 선택 범위가 걸친 문단 블록(`paragraphs[b].styleName`)에만 기록한다(단일 블록 프레임은 기존 프레임 `styleName` 유지).
  - `applyCharacterStyleName(name)`은 선택 범위의 인라인 런(`RunEntry.characterStyleName`)에 문자 스타일(`type === 'character'`) 참조를 기록/해제하며, `characterStyleName`이 있는 런은 `style`이 비어도 `normalizeRunMap`에서 언랩되지 않는다.
  - Enter/Backspace/IME 등 `\n` 증감 편집 시 `_syncParagraphsOnSplice`가 `spliceParagraphBlocks`로 `paragraphs[]`를 분할(앞 블록 스타일 복제) 또는 병합(앞 블록 스타일 유지)한다.
  - 런 인라인 기저 계산(`resolveRunBaseStyleForOffset`)은 블록 스타일(4·5층)과 `characterStyleName`(6층)을 모두 반영해 `normalizeNow()`, `_adjustSelectionMetric()`, `_toggleInlineStyle()`, `_applyTextFrameLevelStyle()`에서 일관되게 동작한다.

---

## 15. 목록 편집 및 다음 스타일(`nextStyle`) 전환

> 구 `docs/BULLETS_AND_NUMBERING_DESIGN.md`(§7)와 `docs/INDESIGN_LISTS_AND_NEXT_STYLE_DESIGN.md`(§5)는 구현·검증 완료 후 이 섹션(편집 계약)으로 흡수·제거되었다. 엔진 계약은 `TEXT_ENGINE.md` §31·§32, 명명 스타일 계약은 `NAMED_STYLE.md`를 참조.

### 15.1 히트 테스트 및 커서 스냅

- 마커는 `content`에 존재하지 않으므로, 마커 영역(`x < p0.left`)을 클릭하면 `getOffsetFromPoint`가 기존 클램프 로직으로 해당 줄(블록)의 첫 글자(offset 0)로 자연 매핑된다(단위 테스트로 명시 검증).

### 15.2 키보드 편집 규칙 (`text-edit-controller.ts`)

1. **Enter — 목록 승계/탈출**:
   - 커서 블록에 `listStyle`이 있고 **블록 텍스트가 비어 있으면**(`block.start === block.end`, 단일 커서): 새 `\n` 삽입 없이 현재 블록의 `listStyle`만 제거해 목록 탈출(InDesign/Google Docs "빈 줄 Enter 시 즉시 목록 해제" 기본 동작).
   - 블록에 텍스트가 있으면 `run-map.ts` `spliceParagraphBlocks`가 현재 블록 `listStyle`을 새 블록으로 자동 복제하되, **원본에 `startAt`이 있으면 복제본에서 `startAt` 제거**(다음 줄이 계속 `startAt`으로 고정되는 버그 방지).
2. **Backspace — 목록 해제**:
   - 커서가 블록 맨 앞(`cursorOffset === block.start`) + 빈 선택 + 현재 블록에 `listStyle`이면, 앞 문단과 `\n` 병합 전에 현재 블록 `listStyle` 제거(`level > 0`이면 `level - 1`).
3. **들여쓰기 레벨 증감(`EditManager.indentList(delta: 1 | -1): boolean`)**:
   - `Tab`은 단락 간 포커스 이동, `Shift+Tab`은 Right Indent Tab(`\t`)에 이미 바인딩 — 덮어쓰지 않는다. `indentList`는 선택 블록들의 `listStyle.level`을 `0..MAX_LIST_LEVEL` 범위 내 증감(`Ctrl/Cmd+]`·`Ctrl/Cmd+[` 또는 리본/패널 버튼).

### 15.3 객체 동등 비교·스타일 회귀 감지·Undo/Redo 정합성

`listStyle`은 중첩 객체이므로 아래 4개 지점에서 참조 비교(`===`) 함정을 제거해야 한다.

1. **상속 회귀 감지(`edit-manager.ts`·`style-resolver.ts` `resolvePatchAgainstInherit`)**: `paragraphPatch[field] === inheritStyle?.[field]` 참조 비교 대신 `areParagraphFieldValuesEqual(field, a, b)`(listStyle·hangingPunctuation은 정규화 후 깊은 동등 비교 `areListStylesEqual`). 아니면 명명/상위 스타일과 동일한 `listStyle` 재적용 시 불필요한 로컬 오버라이드(`+`)가 영구 잔류.
2. **블록 오버라이드 제거(`text-edit-controller.ts` `_applyTextStyle`)**: 프레임/명명 스타일(`basePs`)과 동일한 `listStyle`을 블록에 적용 시 `basePs.listStyle`과 깊은 비교로 동일하면 `arr[b].paragraphStyle.listStyle`을 `delete`해 `normalizeParagraphBlocks()`가 불필요한 `{}` 엔트리를 남기지 않게 한다.
3. **Enter 복제 시 `startAt` 소거(`run-map.ts` `spliceParagraphBlocks`)**: `template = cleanParagraphBlockStyle(arr[startBlock])` 복제 시 `template.paragraphStyle?.listStyle?.startAt !== undefined`면 복제본에서 `startAt`만 제거. `startAt`은 블록 오버라이드(`ParagraphBlockStyle.paragraphStyle.listStyle.startAt`)에서 주로 사용되며 프레임 기본/명명 스타일에는 두지 않는다.
4. **Undo/Redo 트랜잭션 경계**: 빈 줄 Enter 탈출, offset 0 Backspace 해제, `indentList()`는 `textContent`/`paragraphs` 변이 전후로 기존 히스토리 스냅샷(`paragraphs` 포함)과 함께 **단일 Undo 스텝**으로 기록. `paragraphs`만 변이하고 히스토리 푸시를 누락하면 `Ctrl+Z` 시 텍스트는 복원되나 목록 서식만 남는 불일치 발생.

### 15.4 다음 스타일(`nextStyle`) Enter 전환

InDesign *Next Style* 대응 — `NamedStyleDefinition.nextStyle`이 지정된 단락의 **끝에서** Enter 시 새 단락에 `nextStyle`을 자동 적용한다.

1. **Enter 3분기(`case "Enter"`)**:
   - **분기 1 — 빈 목록 줄 탈출(기존 유지)**: `!activeSelection && curBlockRange.start === curBlockRange.end && curBlockLs !== undefined` → `_clearBlockListStyle(curBlockIdx)`(목록 해제, `nextStyle` 미적용).
   - **분기 2 — 단락 끝 Enter(`nextStyle` 전환)**: 선택 없음(또는 선택 끝이 블록 끝) + 블록에 텍스트 1자 이상(또는 목록 아닌 빈 단락) + 현재 블록 유효 `styleName` 존재 + 해당 `NamedStyleDefinition.nextStyle` 정의 + `nextStyle !== currentStyleName` + `nextStyle`이 `type !== 'character'`인 유효 문단 스타일로 존재 → `spliceParagraphBlocks(..., { nextStyleName })` 호출. 새 블록(`startBlock + 1`)은 `{ styleName: nextStyleName }`(이전 블록 로컬 `paragraphStyle`/`textStyle` 오버라이드 미복제 — 새 스타일 깨끗 적용). **프레임 수준 `styleName` 승격 주의**: `model.paragraphs`가 `undefined`였던 상태에서 Enter 시 `arr[0]`은 `{}`(또는 `styleName` 유지)로 두고 `arr[1]`에만 `{ styleName: nextStyleName }`를 명시해 1번 블록은 원 스타일 유지, 2번 블록만 전환.
   - **분기 3 — 단락 시작/중간 Enter(`replaceEnd < curBlockRange.end`)**: 단락 분할이므로 `nextStyleName` 미전달, 기존 `cleanParagraphBlockStyle(arr[startBlock])` 복제(`startAt` 소거 포함) 유지.
2. **`spliceParagraphBlocks` 확장**: 시그니처에 `options?: { nextStyleName?: string }` 추가. `insertedNewlines > 0 && nextStyleName`이면 첫 번째 새 블록을 `{ styleName: nextStyleName }`로 생성, `undefined`면 기존 로직과 100% 동일.
3. **인라인 대기 스타일 및 Undo/Redo**: 전환 직후 `_emitStyleChange()` 호출(리본/패널 표시 즉시 갱신). `model.textContent` 변경과 `_syncParagraphsOnSplice`가 같은 Enter 핸들러 안에서 실행되므로 단일 Undo 스텝으로 묶여 `Ctrl+Z` 시 줄바꿈과 `styleName` 전환이 동시 원복.

### 15.5 다중 블록 일괄 체인 적용(`Apply Style then Next Style`)

- `EditManager.applyStyleNameThenNext(name: string): boolean`: 텍스트 편집 중이면 선택 범위(`startBlock..endBlock`, 단일 커서면 해당 블록)에, 프레임 선택 모드면 선택 프레임 전체 블록(`0..totalBlocks-1`)에 적용.
- **체인 전이**: `currName = name`으로 시작해 블록마다 `{ styleName: currName }` 기록(로컬 오버라이드 정리), `currName = findParagraphStyle(currName)?.nextStyle ?? currName`로 전이(상호 순환·말단 유지 자동 처리).

---

## 16. 찾기/바꾸기 (Find & Replace)

> 작성 기준: `src/edit/find-replace.ts`(순수·DOM-free), `src/edit/thread-coverage.ts`, `src/utils/mm-rect-transform.ts`, `src/types/edit/text-highlight.type.ts`, `src/components/layout/page.element.ts`
>
> 이 섹션은 문서 전체 문자열 검색·치환의 **엔진 프리미티브**, 오프셋 공간, 검색 제외 규칙, 스레드 귀속, 치환 합성, 휘발성 하이라이트 오버레이 계약을 기술한다. 호스트 오케스트레이션(세션·훅·다이얼로그·단축키)은 `@publix/layout-editor`(`hooks/use-find-replace.ts`, `components/dialog/find-replace-dialog.tsx`, `docs/FEATURES.md`)가 소유한다.

### 16.1 오프셋 공간 (Offset Space)

검색·치환·하이라이트는 모두 **`TextFrameEngine.textContent`의 평문(plain) 오프셋 공간**에서 동작한다. 이 공간은 변수 런이 **표시값으로 해석된** 상태이며, 스레드 교차 선택 커버리지(`threadFrameCoverage`)·`getSelectionRects`·`plainText`가 공유하는 것과 **동일한 공간**이다. 좌표·오프셋 계산은 새 공간을 정의하지 않고 이 단일 공간을 그대로 소비한다.

- 단일 프레임: `textContent` 평문 인덱스가 곧 모델 plain 오프셋이다(`contentFrom === 0`).
- 스레드 프레임: 매치 오프셋은 **스토리 절대 오프셋**(head 프레임 `textContent` = 전 스토리 plain)이며, 각 프레임의 `contentFrom`이 프레임-로컬 시작 오프셋이다.
- `\n`(문단 블록 구분자)과 제거되지 않은 공백을 포함한다. `textContent`가 배열(`(string | TextInlineData)[]`)이면 `plainText`로 평문을 얻고(`run-map.ts` `inlineToPlain`), 문자열 인덱싱(`textContent[i] === '\n'`)은 사용하지 않는다(§3.4 plainText 규약).
- 매치는 반개구간 `[start, end)`로 표현한다(`end - start === query.length`).

### 16.2 엔진 프리미티브 (`src/edit/find-replace.ts`)

| 함수 | 역할 |
|------|------|
| `findTextMatchesInContent(content, options)` | content 1건(문자열 또는 인라인 배열)에 대해 검색 조건을 적용해 `ContentTextMatch[]`를 반환한다. |
| `replaceTextInRange(content, paragraphs, plainBefore, start, end, replacement)` | `[start, end)` 범위를 순수 치환한 `{ content, paragraphs }`를 반환한다(원본 불변). |
| `collectDocumentTextMatches(documentEngine, options)` | 문서 전체를 결정적 순서로 검색해 `DocumentTextMatch[]`를 반환한다(스레드 스토리는 1회 검색 후 커버리지 귀속). |
| `buildTextHighlightItems(documentEngine, matches, { activeIndex? })` | 매치를 `TextHighlightItem[]`로 변환한다(`getSelectionRects`로 rect 산출, 빈 rect 매치 제외). |

### 16.3 검색 옵션 (`FindTextOptions`)

```ts
type FindTextOptions = {
  query: string;        // 빈 문자열이면 결과 없음
  matchCase?: boolean;  // 기본 false (InDesign 기본 동일)
  wholeWord?: boolean;  // 기본 false
};
```

- **대소문자 구분**: `matchCase`가 `false`면 양쪽을 소문자로 정규화해 비교한다.
- **전체 단어**: `wholeWord`가 `true`면 매치 양단 인접 글자가 워드 글자(영문·숫자·조인터, `isWordChar` 재사용)이거나 CJK 음절(한글·한자·가나)이면 단어 경계가 아니므로 제외한다(InDesign 유사 동작). 새 경계 정의를 만들지 않고 `src/constants/line-break.ts`의 분류를 재사용한다.
- **범위 밖**: 정규식(GREP)·서식 검색은 지원하지 않는다.

### 16.4 매치 수집과 순서

`findTextMatchesInContent`는 비중복 전진 스캔으로 매치를 모은다(`indexOf` 결과로 전진, 겹치지 않음). 문자열 content는 변수 고려 없이, 배열 content는 런 맵(`inlineToPlain().runMap`)으로 변수 런 교차 여부를 판정한다.

`collectDocumentTextMatches`의 결과 순서는 **페이지(`DocumentEngine.pageEngines`) 순서 → 페이지 내 `collectVisibleTextFrameEngines` 순서 → 오프셋 오름차순**으로 결정적이다. 각 `DocumentTextMatch`는 `pageId`, `frameId`(매치를 표시하는 커버링 프레임 엔진 id), `storyId`(스레드 소속 시), `start`/`end`(프레임 model plain 공간 — 스레드는 스토리 절대), `text`(표시용 원문)를 담는다.

### 16.5 검색 제외 규칙

아래 매치는 검색 결과에서 제외한다(스레드·단일 공통):

- **변수 런 교차**: 매치가 변수(`variable`) 런과 반개구간으로 교차하면 제외한다(`start < entry.end && end > entry.start`). 경계에만 접촉(`end === variableStart` 또는 `start === variableEnd`)은 교차가 아니므로 포함한다.
- **숨김 프레임**: `visible === false`인 프레임(자신 또는 조상)은 제외한다 — 단일 프레임은 수집 단계에서, 스레드는 귀속 시점에 제외한다.
- **미오버라이드 투영 마스터 프레임**: `isMasterProjected`인 프레임(자신 또는 조상)은 제외한다(`MASTER_PAGE.md` 3단계 생명주기).
- **잠김 프레임**: `lock === true`인 프레임(자신 또는 조상)은 제외한다.
- **스레드 중복 검색 방지**: 스레드에 속한 프레임 id는 단일(비스레드) 순회에서 건너뛴다 — 스토리는 체인당 1회만 검색한다.

### 16.6 스레드 커버리지 귀속 (`threadtextFrameCoverageFromEngine`)

`threadtextFrameCoverageFromEngine(pe)`는 프레임 문단 엔진의 story 절대 커버리지 `{ start, end } | null`을 반환하는 **저수준 단일 소스**다. 커버리지 공식(`contentFrom` ~ `overflowContentFrom`/`totalChars`)의 유일한 정의이며, `edit-manager-introspect.ts`에서 추출되어 DOM-free를 유지한다(`threadtextFrameCoverage`(id 기반)와 `thread-selection.ts`의 엔진-보유 경로도 이 함수로 위임).

- `start = pe.contentFrom`, `end = pe.overflowContentFrom >= 0 ? pe.overflowContentFrom : pe.totalChars`.
- `end > start`가 아니면(비스레드/빈 구간) `null`.
- `find-replace.ts`는 엔진을 이미 손에 들고 있으므로 id 역직렬화(`querySelector` + `findEngineById`) 없이 이 오버로드를 직접 소비한다.

스레드 스토리는 head 프레임의 `textContent`를 1회 읽어 검색하고, 각 매치를 **커버리지와 교차하는 프레임**에 귀속한다(`m.start < cov.end && m.end > cov.start`). 커버리지를 모두 벗어난 오버셋 매치는 **마지막 커버 프레임**에 귀속한다. 귀속 프레임이 투영/잠김이면 그 매치는 제외된다.

### 16.7 치환 합성 (`replaceTextInRange`)

치환은 순수하게 **삭제 선행 → 삽입 → 문단 블록 동기화** 순서로 합성한다. 순서가 오프셋 안전을 보장한다.

1. `deleteTextFromInline(content, start, end - start)`
2. `insertTextIntoInline(afterDelete, start, replacement)`
3. `spliceParagraphBlocks(paragraphs, plainBefore, start, end - start, replacement)`

- **삽입 스타일**: 미지정(경계 런 스타일 상속 — 타이핑과 동일 의미론).
- **문단 경계**: 매치가 `\n`을 포함하면 병합, 치환어가 `\n`을 포함하면 분할을 `spliceParagraphBlocks`가 반영한다.
- **변수 플래그 보존**: 런 조작을 거쳐도 `TextInlineData.variable` 플래그는 보존되며, 직렬화(`extractData`) 단계에서 placeholder가 재정규화(re-canonicalize)된다.
- 원본 `content`/`paragraphs`는 변경하지 않고 새 값을 반환한다.

### 16.8 하이라이트 오버레이 (`buildTextHighlightItems` / `LayoutPageElement.textHighlights`)

`buildTextHighlightItems`는 각 매치의 `frameId`를 `findEngineById`로 해석해 `TextFrameEngine`이 아니면 건너뛴다. rect는 `engine.getSelectionRects(match.start - engine.contentFrom, match.end - engine.contentFrom)`로 산출하며, 두 오프셋 공간(단일=0, 스레드=스토리 절대)을 프레임-로컬로 정규화한다. rect가 비면(오버셋 등) 그 매치의 아이템을 만들지 않는다. `activeIndex`의 매치는 `kind: 'find-active'`, 나머지는 `'find'`다.

```ts
type TextHighlightItem = {
  frameId: string;
  kind: 'find' | 'find-active' | 'spell';  // 'spell'은 철자교정 후속 확장 슬롯
  rects: MmRect[];                          // getSelectionRects 출력 (S 공간 skeleton mm)
  absTransform?: AbsTransform;              // 소유 회전 컨텍스트 (undefined면 축정렬)
};
```

`LayoutPageElement.textHighlights` setter는 **휘발성** 페이지-로컬 SVG 오버레이(`[data-text-highlights]`)를 갱신한다.

- **휘발성 불변식**: 오버레이는 `extractData`/`DocumentData`/직렬화/`data` 경로에 **절대 진입하지 않는다**. 페이지 오버레이 소비 전용 상태다.
- **z-index**: `Z_INDEX_TEXT_HIGHLIGHT = 99985`(페이지-로컬 예약 밴드, `RULES.md#z-index`), `pointer-events: none`이라 히트테스트를 가로채지 않는다.
- **좌표**: mm `viewBox`(스마트 가이드와 동일 규약). 항목별 rect는 소유 회전 컨텍스트로 코너 변환해 **축정렬이면 `<rect>`, 회전이면 `<polygon>`**으로 그린다(§16.9).
- **항목 단위 스타일**: `kind`에 따라 `find`/`find-active` 채움색을 달리한다.
- **확장 슬롯**: `kind: 'spell'`은 철자교정(spell-check) 후속 기능을 위한 예약 슬롯이다. 타입·채움 스타일만 정의되어 있으며, 후속 기능이 동일 오버레이 파이프라인을 재사용한다.

### 16.9 좌표 변환 (`transformMmRectCorners`)

`getSelectionRects`는 지면 절대 **S 공간(skeleton mm, 회전 미적용)**을 반환하므로, 페이지 레벨 오버레이는 소유 회전 컨텍스트(`absTransform`)로 **P(페이지) 공간**으로 변환해야 한다. `transformMmRectCorners(rect, transform)`는 그 코너 변환의 단일 소스이며 철자교정 등 후속 기능이 동일하게 소비한다.

- 4코너를 `[좌상, 우상, 우하, 좌하]` 순서로 반환한다(`rectCornersTransform` 쿼드 규약과 동일).
- `transform`이 `undefined`이거나 항등(`{a:1,b:0,c:0,d:1,e:0,f:0}`)이면 축정렬 fast-path로 원본 코너를 그대로 반환한다. 순수 병진(`e`/`f` ≠ 0)은 fast-path가 아니며, 180° 회전(선형부 `-I`)은 항등으로 오판되지 않는다.
- 변환 수학은 `applyTransform`(`@/engine/affine-transform`)을 재사용한다(S→P 점 변환의 기존 단일 소스).

### 16.10 호스트 통합 요약

엔진 프리미티브는 순수·DOM-free이므로 호스트가 오케스트레이션을 소유한다. `@publix/layout-editor`의 `find-replace-session.ts`는 **콘텐츠 타깃 단위 그룹핑**(스레드=storyId, 단일=frameId)과 **역방향 오프셋 순수 연쇄 합성**으로 그룹당 1회 커밋·1 Undo 스텝을 실현하고, 커밋 후 **항상 재검색**해 스테일 오프셋을 폐기한다. 세부 계약은 `docs/FEATURES.md`와 `hooks/use-find-replace.ts`가 소유한다.

---

## 17. 연관 문서

- `docs/TEXT_ENGINE.md` — `TextFrameEngine`의 렌더링 파이프라인과 텍스트 래핑 상세 설명
- `AGENTS.md` — 프로젝트 전체 아키텍처 개요
- `RULES.md` — 코드 수정 규칙과 의도된 설계 결정

---

## 18. 공유 편집 코어와 표면 어댑터

본문(일반 텍스트 프레임)과 각주 본문은 **같은 편집 메커니즘**을 쓴다. 이 섹션은
`RULES.md` §2.13(S-MECH)의 규율 대상이다. 코어를 추출해 쓰면 버그도 함께 전달되므로,
어느 한쪽이 수정되면 **양쪽을 함께 수정·검증**해야 한다.

### 18.1 표면 인터페이스 (`EditableTextSurface`)

`src/edit/core/editable-text-surface.ts`의 `EditableTextSurface`는 코어가 논리 텍스트를
바라보는 유일한 추상이다. 코어는 표면 고유 타입(`LayoutTextFrameElement`·`StoryEngine`·
`footnoteId`·커버리지)을 참조하지 않는다(§9.4 정적 검사 단언). 기하는 전부 어댑터가
엔진 mm를 px로 환산해 공급한다 — 코어는 mm를 계산하지 않는다.

| 인터페이스 | 본문 표면 어댑터 | 각주 표면 어댑터 |
| --- | --- | --- |
| 진실의 위치 | `TextFrameEngine.textContent`(프레임 모델) | `DocumentEngine._data.footnotes`(문서 레지스트리) |
| `id`/`length` | story id / 평문 길이 | footnote id / 본문 평문 길이 |
| `replaceRange` | 모델 `textContent` 치환(토큰·문단 규칙 현행) | `spliceNoteContent` → `updateFootnoteBody`(A-1) |
| `commit` | 체인 재배치 + `textChange` | 소유 체인 재배치(A-1) + `textChange` |
| `getParagraphStyle`/`applyParagraphStyle`/`applyParagraphStyleName` | 텍스트 프레임 `paragraphs` | 각주 `paragraphs`(같은 `ParagraphBlockStyle` 타입) → A-1 기록 |

### 18.2 코어 모듈 책임

`src/edit/core/` 각 모듈은 **표면 고유 단어가 없는 순수 로직**이다. 어댑터(컨트롤러)가
DOM 이벤트를 받아 코어 순수 함수를 호출하고, 엔진 기하를 px로 환산해 오버레이를 그린다.

`src/edit/core/`는 **두 표면 이상이 실제로 소비하는 순수 로직**만 둔다. 단일 표면 전용
모듈은 그 표면 옆에 둔다 — "공유 코어"라는 이름 아래 단일 소비자를 숨기지 않는다.
각주 표면(`NoteTextController`)은 이벤트·세션 수명·오버레이 배치만 소유하고,
표면 조회(`note-text-surface`)·내비게이션(`note-navigation`)·포인터(`note-pointer`)·
IME(`note-composition`)·pending(`note-pending-style`)은 `src/edit/note/` 모듈이 소유한다.

- `cursor-model.ts` — `CursorModel { offset, bias }` · 라인 경계 소속(bias) 의미론
- `editable-text-surface.ts` — 코어가 논리 텍스트를 바라보는 유일한 추상
- `keyboard-navigation.ts` — 공백 단어 경계(`findWordBoundaries`) 단일 소스
- `clipboard.ts` — 평문 클립보드 단일 소스(`copySelection`·`cutSelection`·`pastePlainText` + CRLF 정규화 `normalizePastedText`). 본문·각주가 같은 경로를 쓴다(D6)
- `ime-composition.ts` — 조합 상태 기계(`begin/update/end/cancelComposition`) — 본문·각주가 같은 상태를 쓴다(§18.6)
- `text-input-session.ts` — `TextInputSession` — 조합 상태 + textarea 소유권/보류 sync 정책의 단일 소스(§18.6)
- `key-policy.ts` — 조합 중 키 판정(`consumeCompositionKey`)·input 조합 가드(`guardCompositionInput`)·blur/visibility 수명 훅(`finalizeOnBlur`/`finalizeOnVisibilityHidden`)(§18.7)
- `key-router.ts` — 표면 keydown 라우터(`routeEditableKeyDown`)·키 의미 매핑(`EditableNavigationKey`/`EditableClipboardAction`/`EditableDeleteKey`)·keyup 커서 키 판정(`isCursorNavigationKey`)(§18.7)
- `pending-style.ts` — `PendingStyleState` — pending 보관·해제·커서 이동 시 해제 규칙
- `style-shortcuts.ts` — 서식 단축키 파싱(`parseStyleShortcut`)·수치 증감(`adjustMetricValue`)
- `paragraph-style.ts` — 문단 블록 오버레이(`applyParagraphBlockOverlay`) 순수 변환
- `host-span-mapper.ts` — 논리 오프셋 → 호스트 소유 판정(`findOwningHost`). 매니저·각주 표면이 함께 쓴다
- `mouse-selection.ts` — 클릭 카운터(`createClickCounter`)

표면 전용 모듈:

- `src/edit/note/note-text-surface.ts` — 각주 `EditableTextSurface` 어댑터(평문·커서·히트·선택·줄·스타일 조회)
- `src/edit/note/note-navigation.ts` — 각주 커서 내비게이션(본문 코어 NavContext 소비)
- `src/edit/note/note-pointer.ts` — 드래그·다중 클릭 선택
- `src/edit/note/note-composition.ts` — IME 조합 수명·조합 밑줄(조합 **상태**는 코어 세션 위임 — §18.6)
- `src/edit/note/note-pending-style.ts` — 각주 pending 스타일(`PendingStyleTarget` 구현)
- `src/edit/note/overlay-painter.ts` — 커서 오버레이 배치(`paintCursor`)
- `src/edit/note/composition-underline.ts` — 조합 밑줄 rect/DOM 페인터
- `src/edit/commit-scheduler.ts` — 확정 타이밍 스케줄러(`createCommitScheduler`) — 본문 표면

### 18.3 세션 수명 불변식 ND-1

세션 DOM(textarea·캐럿·선택)의 수명은 **포커스가 결정**한다. 생성은 표면 진입에서 1회,
해체는 포커스 상실(또는 노트 삭제)에서 1회다. 재배치 중간에 커버리지를 일시적으로 구할
수 없는 상태는 **갱신 생략**(DOM을 유지하고 다음 동기화에서 다시 그림)으로 처리하고,
해체하지 않는다.

### 18.4 확정(commit) 타이밍

같은 프레임의 입력 이벤트는 1회로 병합하고, `compositionend`·포커스 상실·세션 종료는
예약을 취소하고 즉시 확정한다. 두 표면이 같은 규칙을 쓴다(본문 `commit-scheduler.ts`, 각주는 A-2 동기 완결).

### 18.5 각주 표면의 커스텀 편집 환경 (네이티브 textarea 의존 제거)

의뢰 조건("각주는 textarea로 하면 안 된다 — 텍스트프레임과 같은 편집 환경")에 따라,
각주 표면(`NoteTextController`)은 **네이티브 textarea의 선택·내비게이션·마우스에
의존하지 않는다.** textarea는 본문과 동일하게 **IME/입력 캡처 전용**이다.

- **textarea 계약**: `pointerEvents: none`·`opacity: 0`·1px·`tabindex: -1` — 본문
  `TextEditController._createTextarea`와 동일. 커서·선택은 `<x-layout-cursor>`/
  `<x-layout-selection>` + `focusedNote` 상태가 단일 소스로 그린다.
- **textarea 캐럿 앵커 (네이티브 캐럿 스크롤 추적 — 본문과 같은 계약)**: 캐럿이
  바뀔 때마다 `_paintCaret`이 커밋 textarea를 **커서 rect(엔진 기하 — `getCursorRect`
  단일 소스)에 배치**한다(`paintCursor` 산출 rect 재사용). textarea를 프레임
  좌상단 정적 위치에 두면 타이핑마다 브라우저가 포커스 캐럿(=textarea, 프레임
  최상단)을 화면에 들여 **각주 캐럿이 화면 안이어도 뷰가 프레임 최상단으로
  점프**한다 — 본문이 textarea를 캐럿으로 이동해 네이티브 캐럿 스크롤이 캐럿을
  추적하는 것과 같은 메커니즘이다. rect가 없는 일시 상태는 기존 위치를
  유지한다(ND-1 갱신 생략). 검증: `scripts/verify-note-entry-browser.mjs`
  (프레임 최상단이 화면 밖인 상태에서 신뢰 키 이벤트 타이핑 — 스크롤 불변·캐럿
  가시·textarea 앵커) + `note-text-controller.test.ts`(캐럿 이동 후 배치 갱신).
- **커스텀 마우스**: 밴드 라우팅(`text-frame.element.ts` 캡처, A-4/§5.7)이
  `focusNote` 후 세션의 `beginNoteDrag`(드래그 앵커·Shift 확장·문서 mousemove/mouseup
  부착)와 `handleNoteClick`(클릭 카운트 → 단어/문단 선택)로 위임한다. 네이티브
  `selectionchange` 추적은 제거되었다.
- **커스텀 내비게이션(bias 기반)**: ArrowLeft/Right(±1, Ctrl+단어)·Home/End(시각 라인
  경계)·ArrowUp/Down(상하 라인)을 본문과 같은 `text-navigation.ts`로 처리한다.
  `NavigationGeometry`(최소 기하 인터페이스 `findVisualLineBounds`)로 본문·각주가
  공유하고, 각주 커서 상태(`FocusedNoteState`)에 `bias`('start'|'end')를 두어 라인
  경계 주차(이전 라인 끝 주차)를 지원한다. 논리 라인 경계는 glyph 그룹
  (`getLineAt` — 래핑 라인 경계)이 주고, 빈 블록(엔터 전용 라인은 glyph이 없다)은
  블록 경계(`paragraphRangeAt`)로 클램프해 본문의 라인 walk와 동일 의미를 유지한다.
  Ctrl+Home/End의 문단 경계는 `getBlockRangesFromPlain` 단일 소스다.
- **내비게이션 후 textarea 동기(IME 조합 앵커 계약)**: 화살표·수직·Home/End 이동은
  논리 캐럿 갱신 뒤 **textarea 네이티브 선택을 반드시 동기화**한다 — 공유 코어
  `text-navigation.ts`의 단일 헬퍼 `finishNavigation`이 6개 내비게이션 함수 전 경로
  (Shift 선택 확장·Ctrl 이동 포함)에서 `syncTextareaSelection`·커서/선택 배치·통지를
  수행한다. 누락 시 논리 캐럿만 이동하고 textarea 선택이 이전 위치에 남아, 그 상태로
  시작된 IME 조합이 이전 캐럿 위치에 앵커되어 **확정 시 입력이 "다른 위치에
  쓰인다"**(사용자 보고 — 각주 ArrowUp/Home/End 이동 후 타이핑 실측 재현). 클릭·드래그·
  타이핑 경로는 각각 `mountIn` 동일 호스트 동기·드래그 동기로 이미 계약을 만족한다
  (§18.6 흐름과 상호 보완).
- **표시↔note 오프셋 1:1 (개행 노트)**: 각주 표시 공간은 `prefix + plain`과
  1:1이다 — 각주 본문의 `\n`은 렌더되지 않지만 표시 슬롯으로 계수된다
  (`collectFootnoteGlyphAreasCore`의 블록 경계 `\n` 슬롯 — `ENGINE.md` § 29). 개행
  노트의 캐럿·클릭·라인·선택 환산이 모두 이 단일 공간에서 note 논리 오프셋과
  정확히 일치한다.
- **각주 수직 이동(ArrowUp/Down)의 라인 밴드 단일 소스**: `_computeVerticalNoteOffset`은
  엔진 라인 밴드 목록(`enumerateFootnoteNoteLines`/`enumerateTableFootnoteNoteLines` —
  `ENGINE.md` §29)의 **인접 인덱스 이동**이다. 목록은 glyph baseline 키 그룹과 빈 라인
  0폭 밴드를 병합해 표시 공간(`prefix + plain` 1:1)을 연속 분할하므로 빈 라인·개행 경계를
  건너뛰는 2줄 점프가 구조적으로 없다. 이월 체인 커버리지의 라인도 하나의 논리 목록으로
  잇고(첫 라인의 prefix glyph 병합은 본문 공간 0 클램프), carry 공식은 본문과 동일하다
  (`target.start + min(offset − lineStart, targetPastLast − targetStart)`).
  `getLineAt`의 glyph 갭 스냅은 이동용이 아니라 Home/End(`_noteVisualLineBounds`)용으로만
  유지된다. 검증: `note-text-controller.test.ts`(3줄 위/아래 왕복·빈 라인 경유·엔터 커서).
- **각주 개행 슬롯 커서 주차(본문 개행 경계 예외)**: 커서의 표시 오프셋이 렌더 라인이
  소유한 개행 `\n` 슬롯이면(라인 끝 클릭 주차·`\n` 직전 상태 — `ENGINE.md` §29
  `newlineSlots`) 캐럿은 **bias와 무관하게 그 라인 마지막 glyph 우측**에 그려진다.
  bias 'start'가 개행 뒤 다음 보이는 glyph(빈 라인을 건너면 두 줄 아래)로 빠지는
  본문과의 시각 불일치를 금지한다. 빈 라인의 슬롯은 `emptyLines` 단일 소유(캐럿 = 빈
  라인 시작, §29 빈 라인 기하). 검증: `footnote-layout.test.ts`(개행 슬롯 bias 무관
  주차 — 무효화 시 FAIL) + `note-text-controller.test.ts`(라인 끝 주차 캐럿 렌더).
- **각주 커서 행 소유권(타이핑 경계 bias — 본문 `_typingBoundaryBias` 각주판)**: 커밋·클릭·드래그 종료·조합·붙여넣기 직후(Enter 개행은 제외 — 아래 Enter 계약이 'start'를 소유) 엔진 `resolveFootnoteTypingBias`(컨트롤러 `_typingBoundaryBias`가 위임)가 커서 위치의 **이중 시각**(이전 행 끝 배치 ≠ 다음 행 앞 배치 — 소프트랩·재래핑 경계)을 판정하고 이전 행 끝 주차(bias `end`)를 채택한다 — 캐럿이 방금 입력한 글자의 잉크 행을 따른다(사용자 보고 "라인 앞/끝 타이핑 후 커서 점프" 결함 해소; 실측 — 클릭 후 캐럿 행1 → 타이핑 직후 잉크는 행1, 캐럿만 행2로 점프). 본문과의 차이: 각주 커밋은 동기 완결이라 판정이 1회로 본문 `postRender` 재확정과 동등하다. 개행 `\n` 슬롯·빈 줄·past-end 주차는 bias와 무관한 배치라 무영향(무독성). textarea는 **파생 상태**(논리→DOM 단방향 — 본문 `_taSetSelection` 동일 방향)가 되어 `_syncTextareaFromNote`의 무조건 커서 덮어쓰기(구 `moveNoteCaret(caret, null)` — 내비게이션 bias 소실·selection 소가)를 소거하고, 드래그 이동도 네이티브 선택을 논리 상태에 동기화한다(구 `textarea.selectionStart` 잔존 → 구 위치 삽입 결함). 검증: `note-text-controller.test.ts`(경계 bias·재클릭 보존·드래그 동기·무독성) + `scripts/verify-note-caret-boundary-browser.mjs`(수정 전 3·4b·5a·5b 검출력 FAIL).
- **각주 문장 끝 빈 줄(endOfText 라인) 기록 — 마지막 라인 끝 엔터 커서**: 마지막 라인
  끝 엔터가 만든 문장 끝 빈 줄은 밴드에 실제 라인 높이로 조판되지만 파트·`\n` 슬롯이
  없다(endOfBlock=false) — `collectFootnoteGlyphAreasCore`는 표시 공간을 소모하지
  않는 이 라인을 `emptyLines`에 기록해(표시 공간 `prefix + plain` 1:1 불변) 문단
  길이 커서가 **그 빈 줄 시작에 주차**된다. 기록이 없으면 past-end 폴백(마지막 glyph
  우측)이 커서를 엔터 이전 위치에 머물게 하고, 그 상태의 타이핑은 논리 위치(빈 줄
  앞)에 삽입되어 캐럿과 화면이 어긋난다(사용자 보고 두 결함 — `ENGINE.md` §29의
  2026-12-12 항목). 공백 전용 마지막 라인(표시 슬롯을 소모하는 라인)은 기록하지
  않는다 — 그때 past-end 주차(마지막 glyph 우측)가 정확하다. 검증:
  `footnote-layout.test.ts`(빈 줄 기록·past-end 캐럿·클릭·라인 목록 — 기록 제거 시
  FAIL) + `note-text-controller.test.ts`(엔터 커밋·캐럿 주차·빈 줄 앞 타이핑·빈 줄
  클릭).
- **각주 포커스 전이(재포커스 지연)**: `NoteTextController._handleBlur`의 재포커스는
  **다음 매크로태스크(`setTimeout(0)`)**로 미룬다 — 같은 이벤트 루프에서 다른 텍스트
  프레임 클릭(`focusTextFrame` → `blurNote` → 세션 `destroy`)이 먼저 소멸 권한을 쓰면
  `_destroyed`가 참이 되어 재포커스를 건너뛴다(포커스 전이 허용). 렌더 재부착처럼
  blur만 되고 노트가 여전히 포커스면 재포커스해 편집을 유지한다. 동기 재포커스는
  클릭 경로의 `blurNote`보다 먼저 발화해 포커스 전이를 무력화한다(기존 결함). 검증:
  `scripts/verify-note-entry-browser.mjs`(다른 프레임 클릭 → note blur + 본문 포커스).
- **각주 IME 조합 표시(조합 텍스트의 노트 반영)**: 각주 표면은 `compositionupdate`에서
  조합 텍스트를 `replaceTextInRange` → `updateFootnoteContent(notify=false)`로 **노트
  본문에 즉시 반영**해 각주 밴드에 표시한다(본문 표면이 `model.textContent`에 조합
  텍스트를 반영해 그리는 것과 같은 계약). 조합 확정(`compositionend`)에서 `textChange`
  1회 발행, 조합 취소(`compositioncancel`)에서 조합 시작 스냅샷(`_compositionBeforeContent`)
  으로 원상 복원한다. `notify=false`는 조합 중 `textChange`/undo 스냅샷을 방지한다.
  검증: `surface-parity.test.ts`(조합 중 반영·후속 교체·취소 복원).
- **호스트 키보드 단축키 가드(focusedNote)**: 편집기 호스트(`layout-editor`)의 키보드
  단축키 가드(`use-editor-keyboard`·`use-page-focus`)는 `focusedTextFrame`과 함께
  **`manager.focusedNote`를 텍스트 편집 상태로 취급**해야 한다(각주 본문 편집도
  텍스트 편집이다). 누락 시 각주 편집 중 Delete/Backspace(삭제 확인 다이얼로그)·
  도구 단축키(V/M/T/B 등)·Ctrl+C/X/V·Ctrl+[/]·Ctrl+G·PageUp/PageDown이 잘못
  발동한다(각주 textarea의 네이티브 입력·클립보드·내비게이션과 충돌).
- **각주 Enter 계약 — nextStyle 체인·목록 탈출·새 라인 소유권 (`_handleEnter`)**: 각주
  Enter는 keydown에서 가로채(네이티브 개행 차단) 본문 `_onKeydown` Enter case
  (`text-edit-controller.ts:1273-1317`) 계약을 이식한다. (1) selection이 있으면 삭제 후
  커서를 시작 위치로, (2) 캐럿이 **빈 블록**이고 그 블록에 `listStyle`이 있으면 목록
  스타일을 해제하고 종료(개행 없음 — 목록 탈출), (3) 커서가 **블록 끝**이면
  `DocumentData.styles`의 `nextStyle` 체인을 해석해(`_noteDocumentStyles` →
  `resolveNextParagraphStyleName`) 새 블록의 스타일 이름으로 전달
  (`setNoteBodyText(…, { nextStyleName })` → `spliceNoteContent` →
  `spliceParagraphBlocks`), (4) 캐럿은 개행 뒤 **새 라인 소속('start')**이다. IME 조합
  확정 Enter(`isComposing`/조합 중)는 가로채지 않는다(조합 머신 소유). 네이티브 개행이
  input으로 도달하는 경로(Shift+Enter 등)는 `_handleInput`의 **개행 수 비교 안전망**이
  boundary bias resolver를 우회하고 'start'를 유지한다 — 타이핑 전용 resolver를 개행
  삽입에 적용하지 않는다. 검증: `note-text-controller.test.ts`(nextStyle 이동·블록 중간
  복제·목록 탈출·새 행 앞 캐럿·안전망) + `note-content-splice.test.ts`(nextStyleName).
- **각주 조합 밑줄 오버레이 (선택 밴드와 구분되는 IME 피드백 마커)**: 조합 중
  `compositionupdate`는 조합 범위의 **라인별 글자 하단**(`yMm + fontSizeMm`)에 1px
  밑줄(`<div data-footnote-composition>`, `Z_INDEX_NOTE_UNDERLINE`)을 그린다 — 선택
  밴드(`x-layout-selection`)와 같은 도형을 쓰던 구 간이 구현을 폐기해 "선택"과 "조합"의
  시각 혼동을 제거했다. 커버리지 오프셋 환산(prefix·chainBase·표 스트림 원점·ppm)은
  선택 밴드와 **같은 슬라이스 헬퍼**(`_coveredGlyphSlices`)를 공유하고, 라인 그룹핑만
  baseline 키 → 글자 하단으로 다르다. `compositionend`/`compositioncancel`/`destroy`가
  전부 해제하며 DOM 오버레이 전용이라 인쇄(`printPostData`)에 영향이 없다. 검증:
  `note-text-controller.test.ts`(멀티라인 조합 → 라인별 1px 밑줄·해제).
- **각주 표면 이벤트 payload — `footnoteId`·`cursorMove`**: 노트 `textChange`는
  `EditManagerEvent.footnoteId`를 포함한다(`controller`는 `null` — 본문은 기존대로
  `controller`/`textFrame`으로 식별). 노트 커서 이동(입력 커밋·클릭·드래그 종료·화살표/
  Home/End·조합 update/cancel·Enter·붙여넣기)은 `_notifyNoteCursorMove(footnoteId)`로
  `cursorMove`를 발행한다 — 수직·Home/End는 코어가 이동만 수행하므로 표면이 발화하고,
  좌우 화살표는 코어(`notifyCursorMove`)가 발화한다(본문 `_onKeydown` case 계약과 동일).
  호스트 `cursorMove` 소비자(`layout-editor` 페이지 포커스·선택 스타일)는 `null`
  controller에서 안전하다. 검증: `note-text-controller.test.ts`(textChange
  `footnoteId`·내비게이션/타이핑/클릭 `cursorMove`).
- **각주 한계(명시)**: 완전한 문단 파이프라인(각주 내 들여쓰기·여백 등 비목록 문단
  속성의 시각 전 경로)이 요구되면 §8.2("각주 밴드의 텍스트 프레임 승격")를 재평가한다.
  목록 탈출·nextStyle 체인은 위 Enter 계약이 담당한다.
### 18.6 textarea 소유권·조합 세션 (본문·각주 공통 — 공유 입력 세션)

본문·각주 두 표면은 **같은 `TextInputSession`**(`src/edit/core/text-input-session.ts`)을
소비한다. 조합 **상태**(조합 중·시작 오프셋·조합 데이터)와 **textarea 소유권·타이밍
정책**(언제 textarea를 써도 되는가)과 **보류 큐**(조합 중 외부 sync/재호스트의 최신 1개
보류)의 유일한 소유자다. 코어는 DOM 요소·기하 단위·표면 고유 타입을 모른다 — 콜백만
받는다(`core-purity.test.ts` DOM 전역 검사).

```ts
const session = createTextInputSession();
session.isComposing;              // 조합 중 여부
session.compositionStartOffset;   // 조합 시작 논리 오프셋
session.compositionData;          // 현재 조합 데이터
session.canWriteTextarea;         // !isComposing — 외부 value/selection 쓰기 허용
session.canApplyExternalContent;  // !isComposing — 사용자 주입 허용(본문 applyExternalContent)

session.beginComposition(startOffset); // 보류 큐가 남으면 먼저 flush("manual")
session.updateComposition(data);
session.endComposition();   // 상태만 해제 — flush는 어댑터가 명시 호출
session.cancelComposition(); // 상태만 해제 — flush는 어댑터가 명시 호출
session.syncTextarea(task);  // 조합 중이면 최신 task 보류, 아니면 즉시 실행 → "deferred"|"ran"
session.moveHost(task);      // 재호스트도 같은 정책(최신 1개 보류)
session.flush(reason);       // host → sync 순서 고정, 실행 전 큐 비움(재진입 방지)
```

| 상황 | textarea value/selection | host 이동 | 코어 API |
| --- | --- | --- | --- |
| 조합 중 (`isComposing=true`) | **쓰지 않는다**(네이티브 IME 소유) | 보류 | `syncTextarea`/`moveHost` → "deferred" |
| 조합 종료/취소 직후 | 어댑터가 엔진/모델을 확정한 뒤 1회 | 보류분 1회 | `endComposition`/`cancelComposition` → `flush` |
| 외부 사용자 주입(undo·`data` setter) | 조합 중이면 거부(본문) 또는 보류(각주 resync) | — | `canApplyExternalContent` / `syncTextarea` |
| 일반 입력·붙여넣기·삭제(조합 아님) | 어댑터가 직접 쓴다(owner) | 즉시 | 직접(또는 `syncTextarea`) |
| blur·visibilitychange | 조합을 종료 처리한 뒤 1회 sync | — | `cancelComposition`/`endComposition` → `flush` |

**어댑터 계약 순서(정확성 요구)**:

- 본문 `compositionend`는 **window diff가 textarea를 읽은 뒤** `flush("composition-end")`
  를 호출한다 — diff보다 flush가 먼저면 diff가 모델 값으로 덮인 textarea를 읽어 조합
  텍스트를 중복 삽입한다(구 결함 재발). `postRender`의 window sync는 `syncTextarea`
  로 보류되고 그 flush로 1회 실행된다.
- 각주 `cancel`은 **엔진 원상 복원 이후** `flush("composition-cancel")`을 호출한다 —
  복원 전 flush면 취소 전 텍스트가 textarea에 남는다.
- 조합 시작 스냅샷은 **선택 삭제 이전** 내용이어야 한다 — 취소(`compositioncancel`)가
  조합 텍스트뿐 아니라 선택 구간까지 복원하게 한다. 삭제-후 스냅샷은 취소가 선택을
  영구 삭제한다(각주·본문 공통 — §14.11). 스냅샷 데이터(본문 `textContent`/각주
  `content`)와 삭제·커밋 메커니즘(본문 `deleteTextFromInline`+window diff / 각주
  `replaceTextInRange`+`updateFootnoteContent`)은 표면 고유라 코어로 승격하지 않고,
  "스냅샷은 삭제 이전"이라는 정책 계약만 공유한다(S-MECH).
- `NoteCompositionController.finalize`(blur/visibility)는 조합을 끝내기 위해 textarea
  value를 **의도적으로** 쓰는 예외다 — flush는 `end()`가 마친다.
- 조합 중 키 정책은 공유 코어가 판정한다 — §18.7의 `consumeCompositionKey`(Escape 취소·
  커서 키 selection 조합 시작 주차·나머지 키 네이티브 위임)와 `COMPOSITION_CURSOR_KEYS`
  상수를 표면별 사본 없이 쓴다(클립보드·서식·삭제·내비게이션 누수 금지).
- 커밋 타이밍은 통합하지 않는다 — 본문 rAF 병합(`commit-scheduler.ts`)·각주 동기
  완결(A-2)은 표면 고유 계약이며, windowed textarea·window diff·전체-value 등
  데이터 구조 차이도 표면 고유다(§18.4).

**배경 결함(이 설계의 목적)**: 각주 표면이 조합 중에도 `resync()`(`_mountInOwnedFrame`
+ `_syncTextareaFromNote`)을 무조건 실행해 textarea의 value/selection을 덮어썼다 —
한국어 IME로 빠르게 타이핑하면 조합 글자가 중복되고 재래핑·커서 점프가 뒤따랐다
(`verify-note-ime-browser.mjs` 수정 전 — 조합 중 sync 6회·"하나다다나하" 중복 재현).
본문의 `_isComposing` 정책이 각 표면이 각자 구현하면 같은 누락이 반복되므로, 정책을
코어 세션으로 올리고 양쪽이 소비한다(S-MECH — RULES.md §2.13).

검증: `text-input-session.test.ts`(단위 계약) · `text-input-ownership.test.ts`(정적
소유권 — 외부 sync 진입점 우회 금지·raw 상태 필드 0건) · `surface-parity.test.ts`
(IME 소유권·수명 행 — 두 표면) · `verify-note-ime-browser.mjs`(CDP 실사 IME — 중복
없음·개행 불변·캐럿 정착) + `verify-ime.mjs`(본문 25항목).

### 18.7 공유 keydown 라우터·조합 키 정책·수명 훅 (본문 구현 승격 — Phase K)

키 입력의 **판정·순서**는 코어 두 모듈이 단일 소유한다. 본문(`TextEditController`)과
각주(`NoteTextController`)는 표면별 keydown 스위치를 두지 않고 같은 라우터를 소비하며,
표면 고유 기록·기하 이동만 훅으로 공급한다(계획 §14 — 본문 구현을 표준으로 승격).

- `src/edit/core/key-policy.ts`
  - `consumeCompositionKey(session, event)` — 조합 중 판정 표:

    | 입력 | 판정 |
    | --- | --- |
    | 조합 아님(세션·이벤트 모두 false) | 미소비 — 라우터 계속 |
    | `Escape` | 소비 + 취소(`cancel`) |
    | `COMPOSITION_CURSOR_KEYS`(화살표·Home/End·PageUp/Down) | 소비 + 주차(`parkOffset = compositionStartOffset`) |
    | 그 외(Enter·문자·삭제·Tab) | 소비(삼킴) — 네이티브 조합 위임 |

  - `guardCompositionInput(session, event)` — input 핸들러 가드(세션 조합 또는
    `event.isComposing` → 무시).
  - `finalizeOnBlur(session, hooks)` / `finalizeOnVisibilityHidden(session, hooks)` —
    수명 접착 순서 고정: **조합 종료 처리(`onCompositionPending`) → 커밋(`onCommit`) →
    (미확정 조합) `textChange` 통지(`onNotifyTextChange`) → 보류 flush**. 표면 고유
    조합 종료(본문 오프셋 보정·각주 `finalize`)·커밋(본문 rAF 스케줄러·각주 A-2)은 훅.
- `src/edit/core/key-router.ts`
  - `routeEditableKeyDown(routing, event)` — 순서 계약:
    **조합 머리 → 클립보드 → 서식 단축키 → Escape → 내비게이션 → 삭제 → Enter → Tab**.
    키 리터럴 판정은 이 모듈에만 있다(컨트롤러 `_onKeydown`/`_handleKeydown`은 라우터
    1줄 + 훅 조립).
  - 의미 키: `EditableNavigationKey`(left/right/up/down/home/end/pageUp/pageDown),
    `EditableClipboardAction`(selectAll/copy/cut), `EditableDeleteKey`(backspace/delete).
  - `CURSOR_NAVIGATION_KEYS`/`isCursorNavigationKey` — keyup `cursorMove` 발화 판정.

**표면 훅 계약**(판정·순서는 코어, 실행은 표면):

| 훅 | 본문 | 각주 |
| --- | --- | --- |
| `onEscape` | 선택 해제 또는 `blurTextFrame` | `blurNote` |
| `onCompositionCancel` / `parkCompositionSelection` | 조합 취소 / window 로컬 selection 주차 | 조합 취소 / textarea selection 주차 |
| `clipboard` | 전체선택·복사·잘라내기(본문 선택) | 노트 선택·클립보드 폴백 |
| `styleShortcut` | 본문 서식 단축키·목록 들여쓰기 | 코어 파서 → 노트 서식 대상 |
| `navigate` | `text-navigation` 기하 이동 | `note-navigation` 기하 이동 |
| `deleteKey`/`enter`/`tab` | 본문 토큰·문단 기록 / 개행·nextStyle / Right Indent Tab | 노트 엔진 기록(A-1) / 개행·nextStyle / (없음 — 네이티브 Tab) |

**금지**: 표면 컨트롤러에 `event.key === "..."` 분기·`case "Arrow..."`·직접
`isComposing` 판정을 두지 않는다. 조합 중 textarea 소유권은 §18.6 세션 단일 소스다.

검증: `key-policy.test.ts`(판정 표·수명 순서) · `key-router.test.ts`(순서·의미 매핑) ·
`text-input-ownership.test.ts`(표면 key 리터럴 0건·수명 훅 소비·코어 표면 의미론 0건) ·
`surface-parity.test.ts`(두 표면 IME 소유권·수명) + `verify-ime.mjs`(본문 25) ·
`verify-note-navigation-anchor.mjs`(수직·Home/End 이동 × textarea 동기 — 2표면 52항목,
동기 제거 시 FAIL) · `verify-note-ime-browser.mjs`(각주 25).
