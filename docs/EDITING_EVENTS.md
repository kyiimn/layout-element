# layout-element EditManager 이벤트 상세 명세

> 작성 기준: `src/edit/edit-manager.ts`, `src/edit/insert-controller.ts`, `src/edit/layout-edit-controller.ts`, `src/edit/text-edit-controller.ts`
>
> 본 문서는 `EditManager`에서 발생하는 모든 이벤트 타입, payload 필드, 발생 트리거, 리스너 등록/해제 방법, 재진입 보호, 클릭 억제 플래그 등을 상세히 기술한다.

---

## 1. 개요 (Overview)

`EditManager`는 `layout-element`의 **문서 단위 인스턴스**(per-document, 싱글톤 아님)로, 텍스트 편집, 레이아웃 선택, 드래그 이동, 리사이즈, 요소 삽입, Frame 속성 변경, 이미지 편집, 셀 블록 선택 등의 상태 변화를 외부 UI에 알리기 위해 23가지 이벤트 타입을 제공한다. 외부 편집 UI는 `addEventListener`로 이벤트를 수신하여 상태 동기화, undo/redo 스택, 스타일 패널 갱신 등을 수행한다.

> **참고: 요소 자체 CustomEvent와의 관계**
>
> `EditManager` 이벤트 시스템과 별개로, 레이아웃 요소 자체가 DOM `CustomEvent`를 디스패치한다. 이 이벤트들은 `EditManager.addEventListener`가 아닌 **요소의 `addEventListener`**로 수신한다.
>
> | 이벤트 | 발생 주체 | 발생 조건 | 페이로드 |
> |--------|----------|----------|----------|
> | `render-error` | `LayoutTextFrameElement` | 텍스트 오버플로우 발생 시 | `{ id, type: 'text-overflow', overflow: number }` |
> | `render-complete` | `LayoutTextFrameElement` | `render()` 완료 후 항상 | `RenderCompleteEventDetail` (`{ type, id, placed: { chars, lines }, overflow: { hasOverflow, chars, lines }, columnCount }`) |
>
> 두 이벤트는 동일한 `render()` 호출 내에서 순차적으로 발생한다. `render-error`는 오버플로우 시에만, `render-complete`는 항상 디스패치된다. `EditManager`의 `_dispatching` 재진입 가드와 무관하게 동작하며, 기존 `EditManager` 이벤트에 영향을 주지 않는다.

### 1.1 이벤트 시스템 아키텍처

```
┌─────────────────────────────────────────────────────────────────────┐
│  EditManager (per-document instance)                                             │
│                                                                      │
│  ├── _listeners: Map<EditManagerEventType, Set<EditManagerEventListener>>│
│  ├── _dispatching: boolean (재진입 보호)                              │
│  ├── _clickConsumeHandler: ((e: MouseEvent) => void) | null         │
│  │   (드래그/리사이즈 후 window capture 클릭 소비 리스너)            │
│  ├── _clickConsumeTimer: ReturnType<setTimeout> | null              │
│  │   (click 소비 리스너 자동 제거 타이머, 350ms)                     │
│                                                                      │
│  공개 API:                                                            │
│  ├── addEventListener(type, listener)                                │
│  └── removeEventListener(type, listener)                             │
│                                                                      │
  │  내부 디스패처:                                                       │
  │  ├── _dispatch(type, controller, previousTextFrame?, previousController?)│
  │  ├── _dispatchLayoutSelection(previousLayouts)                       │
  │  ├── _dispatchLayoutMove(element, prevLeft, prevTop, left, top, canceled)│
  │  ├── _dispatchLayoutResize(element, prevL, prevT, prevW, prevH, l, t, w, h, canceled)│
  │  ├── _dispatchInsert(detail: InsertEventDetail)                      │
  │  ├── _dispatchInsertCancel()                                         │
  │  ├── _dispatchLayoutAdd(detail: LayoutAddEventDetail)                │
  │  ├── _dispatchLayoutRemove(detail: LayoutRemoveEventDetail)           │
  │  ├── _dispatchFramePropertyChange(detail: FramePropertyChangeEventDetail) │
  │  ├── _dispatchImageMove(detail: ImageMoveResizeEventDetail)           │
  │  ├── _dispatchImageResize(detail: ImageMoveResizeEventDetail)         │
  │  ├── _dispatchImagePropertyChange(detail: ImagePropertyChangeEventDetail)│
  │  └── _dispatchModeChange(previousMode)                               │
└─────────────────────────────────────────────────────────────────────┘
```

---

## 2. 공개 API

### 2.1 `addEventListener(type, listener)`

```typescript
manager.addEventListener('focusChange', (event) => {
  console.log('포커스 이동:', event.previousTextFrame?.id, '→', event.textFrame.id);
});
```

| 매개변수 | 타입 | 설명 |
|----------|------|------|
| `type` | `EditManagerEventType` | 이벤트 타입 |
| `listener` | `EditManagerEventListener` | `(event: EditManagerEvent) => void` |

동일한 `type`에 여러 리스너를 등록할 수 있으며, 등록 순서대로 호출된다. 동일한 리스너 참조는 `Set`에 의해 중복 등록되지 않는다.

### 2.2 `removeEventListener(type, listener)`

```typescript
const handler = (event) => { /* ... */ };
manager.addEventListener('focusChange', handler);
// ...
manager.removeEventListener('focusChange', handler);
```

| 매개변수 | 타입 | 설명 |
|----------|------|------|
| `type` | `EditManagerEventType` | 이벤트 타입 |
| `listener` | `EditManagerEventListener` | 제거할 리스너 |

등록되지 않은 리스너를 제거하려 해도 에러가 발생하지 않는다.

### 2.3 React 훅: `useEditManager`

```tsx
import { useEditManager } from 'layout-element/react';

function MyComponent() {
  const { focusedTextFrame, currentStyle, onTextChange } = useEditManager({
    onFocusChange: (event) => { /* ... */ },
    onTextChange: (event) => { /* ... */ },
    onLayoutSelectionChange: (event) => { /* ... */ },
    onLayoutMove: (event) => { /* ... */ },
    onInsert: (event) => { /* ... */ },
  });
  // ...
}
```

`useEditManager` 훅은 마운트 시 `addEventListener`로 리스너를 등록하고 언마운트 시 `removeEventListener`로 해제한다. 자세한 훅 API는 `EDITING_LAYOUT.md`와 `EDITING_TEXT.md`를 참조한다.

### 2.4 `reset()` — 편집 상태 전체 초기화 (unmount용)

`EditManager`는 per-document 인스턴스이므로 컴포넌트 전환(React unmount/remount 등) 시에도 인스턴스가
유지된다. 이전 문서의 편집 상태(선택, 포커스, 모드, 컨트롤러, 필터)가 새 문서로
누출되어 요소 그리기 등의 동작을 방해하지 않도록, `LayoutEditor` 컴포넌트가
unmount될 때 `reset()`을 호출한다.

```typescript
// React 예시
React.useEffect(() => {
  return () => { layoutDocEl.editManager.reset(); };
}, []);
```

`reset()`이 초기화하는 항목:

| 항목 | 초기화 동작 |
|---|---|
| 선택된 레이아웃 요소 DOM | `selected`, `text-focused` 속성 제거 |
| `_selectedLayouts` | `[]` |
| 포커스된 컨트롤러 | `_blurFocusedTextFrame()` + `_focusedController = null` + `_lastFocusedFrame = null` |
| 드래그/리사이즈 상태 | `_isLayoutDragging = false`, `_isLayoutResizing = false`, `_dragTargets = []`, `_dragStartPositions.clear()` |
| 편집 모드 | `textEditMode = false`, `layoutEditMode = false`, `insertMode = null` (setter 호출, `_modeChangeSuppressed`로 중간 이벤트 억제) |
| 필터 | `_editableRoles`/`_editableFrameIds`/`_editableTextRoles`/`_editableTextFrameIds`/`_editableTextFrameIds`/`_selectableRoles`/`_selectableFrameIds`/`_selectableRootId`/`_editableRootId` = `null` |
| 하위 컨트롤러 | `_layoutEditController.destroy()` 후 `null`, `_insertController = null`, `_placeGunController = null` |
| 클릭 소비 | `_removeClickConsumeHandler()` |
| Place Gun 상태 | `_placeGunItems = []`, `_placeGunPaused = false` |
| 멀티셀렉트 | `_multiSelect = false` |
| scale | `1` |
| 스냅/스페이스 | `_snapEnabled = true`, `_spacePressed = false` |
| 선택 컨트롤러 | `_selectionController.detach()` — 재등록은 `reattachControllers()`로 수행 |
| 이벤트 리스너 | 제거하지 않음 (React `useEffect` cleanup이 담당) |

`reset()` 종료 시 `modeChange` 이벤트가 발생한다. 단 `previousMode`는 **reset 전 모드가 아니라 하드코딩된 전체 비활성 스냅샷**(`{ textEditMode: false, layoutEditMode: false, layoutEditType: 'move', imageEditMode: false, insertMode: null }`)이고, `mode`도 동일한 전체 비활성 상태다 — 리스너는 `previousMode`로 "reset 직전 모드"를 복원할 수 없다.

---

## 3. 타입 정의

### 3.1 `EditManagerEventType`

```typescript
export type EditManagerEventType =
  | 'focusChange'
  | 'textChange'
  | 'styleChange'
  | 'selectionStart'
  | 'selectionEnd'
  | 'cursorMove'
  | 'layoutSelectionChange'
  | 'layoutMove'
  | 'layoutResize'
  | 'layoutAdd'
  | 'layoutRemove'
  | 'insert'
  | 'insertCancel'
  | 'insertPreview'
  | 'modeChange'
  | 'framePropertyChange'
  | 'contextMenu'
  | 'placeGunChange'
  | 'placeGunBefore'
  | 'placeGunAfter'
  | 'cellSelectionChange'
  | 'imageMove'
  | 'imageResize'
  | 'imagePropertyChange'
  | 'threadChange';
```

### 3.2 `EditManagerEvent`

```typescript
export interface EditManagerEvent {
  type: EditManagerEventType;
  textFrame: LayoutTextFrameElement;
  controller: TextEditController | null;
  previousTextFrame?: LayoutTextFrameElement | null;
  previousController?: TextEditController | null;
  /** 커서/선택 위치의 유효 스타일 (styleChange 이벤트에서만) */
  style?: CurrentStyle;
  /** 현재 pending style (pending 토글이 발화한 styleChange에서만) */
  pendingStyle?: Partial<TextInlineStyle>;
  selectedLayouts?: LayoutElement[];
  previousLayouts?: LayoutElement[];
  layoutElement?: LayoutElement;
  element?: HTMLElement;
  container?: HTMLElement;
  /** reparent 모드에서 이동 후 부모 컨테이너 (layoutMove 이벤트에서만) */
  newContainer?: HTMLElement;
  /** reparent 모드에서 이동 전 부모 컨테이너 (layoutMove 이벤트에서만) */
  previousContainer?: HTMLElement;
  previousLeft?: number;
  previousTop?: number;
  left?: number;
  top?: number;
  canceled?: boolean;
  previousWidth?: number;
  previousHeight?: number;
  width?: number;
  height?: number;
  position?: InsertPosition;
  zIndex?: number;
  /** 레이아웃 요소 추가 상세 정보 (layoutAdd 이벤트에서만) */
  layoutAddDetail?: LayoutAddEventDetail;
  /** 레이아웃 요소 제거 상세 정보 (layoutRemove 이벤트에서만) */
  layoutRemoveDetail?: LayoutRemoveEventDetail;
  /** 모드 전환 전 상태 (modeChange 이벤트에서만) */
  previousMode?: EditModeState;
  /** 모드 전환 후 상태 (modeChange 이벤트에서만) */
  mode?: EditModeState;
  /** Frame 속성 변경 상세 정보 (framePropertyChange 이벤트에서만) */
  framePropertyDetail?: FramePropertyChangeEventDetail;
  /** 컨텍스트 메뉴 상세 정보 (contextMenu 이벤트에서만) */
  contextMenuDetail?: ContextMenuEventDetail;
  /** Place Gun 상태 변경 상세 정보 (placeGunChange 이벤트에서만) */
  placeGunDetail?: PlaceGunChangeEventDetail;
  /** Place Gun 발사 전 상세 정보 (placeGunBefore 이벤트에서만) */
  placeGunBeforeDetail?: PlaceGunBeforeEventDetail;
  /** Place Gun 발사 후 상세 정보 (placeGunAfter 이벤트에서만) */
  placeGunAfterDetail?: PlaceGunAfterEventDetail;
  /** 셀 블록 선택 변경 상세 정보 (cellSelectionChange 이벤트에서만) */
  cellSelectionDetail?: TableCellSelectionChangeDetail;
  /** 이미지 이동/크기 조절 상세 정보 (imageMove/imageResize 이벤트에서만) */
  imageDetail?: ImageMoveResizeEventDetail;
  /** 이미지 속성 변경 상세 정보 (imagePropertyChange 이벤트에서만) */
  imagePropertyDetail?: ImagePropertyChangeEventDetail;
  /** 스레드 변경 상세 정보 (threadChange 이벤트에서만) */
  threadChangeDetail?: ThreadChangeEventDetail;
  /** 삽입 드래그 중 실시간 크기 (insertPreview 이벤트에서만, null이면 프리뷰 종료) */
  insertPreviewDetail?: InsertPreviewDetail | null;
}
```

**`InsertPreviewDetail`** (`insertPreview` 이벤트 payload):

```typescript
export type InsertPreviewDetail =
  | {
      kind: 'rect';
      type: Exclude<InsertType, 'line'>;
      position: InsertPosition;
      widthMm: number;    // 너비 (mm)
      heightMm: number;   // 높이 (mm)
      grid?: { columns: number; lines: number };  // 정적 배치의 그리드 크기 (absolute면 없음)
    }
  | {
      kind: 'line';
      lengthMm: number;   // 직선 길이 (mm)
      angleDeg: number;   // 각도 (도, 시계 방향)
    };
```

**`ImageMoveResizeEventDetail`** (`imageMove`/`imageResize` 공용):

```typescript
export interface ImageMoveResizeEventDetail {
  image: LayoutImageElement;
  previousX?: number;  previousY?: number;   // 변경 전 위치 (mm)
  previousWidth?: number; previousHeight?: number;  // 변경 전 크기 (mm)
  x?: number;  y?: number;                    // 변경 후 위치 (mm)
  width?: number; height?: number;            // 변경 후 크기 (mm)
  canceled?: boolean;                          // ESC 취소 여부
}
```

### 3.3 `EditManagerEventListener`

```typescript
export type EditManagerEventListener = (event: EditManagerEvent) => void;
```

---

## 4. 이벤트 카테고리

`EditManagerEventType`은 다섯 가지 카테고리로 분류된다:

| 카테고리 | 이벤트 타입 | 발생 주체 |
|----------|------------|----------|
| **텍스트 편집** | `focusChange`, `textChange`, `styleChange`, `selectionStart`, `selectionEnd`, `cursorMove` | `TextEditController` |
| **레이아웃 편집** | `layoutSelectionChange`, `layoutMove`, `layoutResize`, `layoutAdd`, `layoutRemove` | `LayoutEditController`, `LayoutSelectionController`, `InsertController`, `EditManager.selectLayout` |
| **삽입 모드** | `insert`, `insertCancel`, `insertPreview` | `InsertController` |
| **이미지 편집** | `imageMove`, `imageResize`, `imagePropertyChange` | `ImageEditController` (`EditManager._dispatchImageMove`/`_dispatchImageResize`/`_dispatchImagePropertyChange`) |
| **모드 전환** | `modeChange` | `EditManager` (textEditMode/layoutEditMode/imageEditMode/insertMode setter) |
| **Frame 속성 변경** | `framePropertyChange` | `LayoutFrameElement` (role/contentUid/groupMember/priority/zIndex/lock/visible setter) |
| **스레드 편집** | `threadChange` | `EditManager` (`linkTextFrames`/`unlinkTextFrame`/`splitThread` — `_dispatchThreadChange`) |
| **Place Gun** | `placeGunChange`, `placeGunBefore`, `placeGunAfter` | `EditManager` (load/unload/remove/reorder/pause), `PlaceGunController` (click-to-place) |
| **셀 블록 선택** | `cellSelectionChange` | `TableKeyboardController._updateSelection` (F5/F7/F8/화살표/M/S/ESC, `selectCell` API) |

---

## 5. 텍스트 편집 이벤트

텍스트 편집 이벤트는 `TextEditController`가 `EditManager._dispatch(type, controller, ...)`를 통해 발생시킨다. 모두 `textFrame`와 `controller` 필드를 가지며, `focusChange`는 추가로 `previousTextFrame`와 `previousController`를 가진다.

레이아웃/삽입 이벤트에서는 `textFrame`와 `controller`가 `null`로 설정된다 (이벤트 payload에 불필요). `focusChange`의 blur/unregister 경로에서도 `controller`는 `null`이다 (M3 수정).

### 5.1 `focusChange`

포커스가 다른 단락으로 이동할 때 발생한다.

```typescript
manager.addEventListener('focusChange', (event) => {
  console.log(event.type);              // 'focusChange'
  console.log(event.textFrame);         // 새로 포커스된 LayoutTextFrameElement
  console.log(event.controller);        // 새 TextEditController
  console.log(event.previousTextFrame); // 이전 LayoutTextFrameElement | null
  console.log(event.previousController);// 이전 TextEditController | null
});
```

| 필드 | 타입 | 설명 |
|------|------|------|
| `type` | `'focusChange'` | 이벤트 타입 |
| `textFrame` | `LayoutTextFrameElement` | 새로 포커스된 단락 |
| `controller` | `TextEditController` | 새 편집 컨트롤러 |
| `previousTextFrame` | `LayoutTextFrameElement \| null` | 이전 포커스 단락. 처음 포커스 시 `null` |
| `previousController` | `TextEditController \| null` | 이전 편집 컨트롤러. 처음 포커스 시 `null` |

**발생 트리거**:

| 트리거 | 호출 경로 | `previousTextFrame` |
|--------|----------|---------------------|
| 다른 단락 클릭/포커스 | `TextEditController._onFocus()` → `_requestFocus()` → `_dispatch('focusChange', controller, previousTextFrame, previousController)` | 이전 포커스 단락 |
| 포커스 해제 | `TextEditController._onBlur()` → `_releaseFocus()` → `_dispatch('focusChange', controller, previousTextFrame, controller)` | 해제된 단락 |
| 컨트롤러 파괴 | `_unregister(controller)` (포커스 중인 경우) → 부모 프레임가 `_selectedLayouts`에 있으면 `selected` 제거 + `_dispatchLayoutSelection(previousLayouts)` → `_dispatch('focusChange', controller, previousTextFrame, controller)` | 해제된 단락 |
| `EditManager.focusTextFrame(target, options?)` | 내부적으로 `_requestFocus()` 호출 | 이전 포커스 단락 |

**주의**: `_releaseFocus`와 `_unregister`에서는 `controller`가 `null`로 전달되어 `event.controller`는 `null`이다. `event.previousController`가 해제된 컨트롤러를, `event.textFrame`가 해제된 단락을 가리킨다. 외부 UI는 `manager.focusedController === null`을 확인하여 포커스가 해제되었음을 감지할 수 있다.

**blur 시 pending textChange 플러시**: `_releaseFocus`는 focusChange 발화 직후 컨트롤러에 미커밋 텍스트 변경(pending)이 있으면 `_consumePendingTextChange()`로 커밋하고 `textChange`를 **한 번 더 발화**한다 (pending style 라이프사이클 — blur 시점에 대기 중 입력이 유실되지 않도록 함). 이후 textChange의 `controller`는 컨트롤러 인스턴스다.

### 5.2 `textChange`

텍스트 내용이 변경될 때 발생한다 (입력, 삭제, 붙여넣기, 줄바꿈).

```typescript
manager.addEventListener('textChange', (event) => {
  console.log(event.textFrame);  // 변경된 단락
  console.log(event.controller); // 편집 컨트롤러
});
```

| 필드 | 타입 | 설명 |
|------|------|------|
| `type` | `'textChange'` | 이벤트 타입 |
| `textFrame` | `LayoutTextFrameElement` | 텍스트가 변경된 단락 |
| `controller` | `TextEditController \| null` | 편집 컨트롤러. `TextEditController` 경로에서는 인스턴스, `notifyTextChange(textFrame)` public API 경로(PlaceGun 주입, AI fit 등)와 **각주 본문 편집**에서는 `null` |
| `footnoteId` | `string \| undefined` | 각주 본문 편집(textChange)에서 대상 노트 id. 본문 이벤트에는 없다 |

**발생 트리거**:
- `TextEditController`에서 텍스트가 변경될 때 `EditManager._notifyTextChange(controller)` → `_dispatch('textChange', controller)`.
- `TextEditController`를 거치지 않는 텍스트 변경 경로(PlaceGun 주입, AI fit 등)에서 `EditManager.notifyTextChange(textFrame)` 호출 시. 외부 코드가 텍스트를 직접 주입한 후 이 메서드를 호출해 `textChange` 구독자가 React state 등 외부 상태를 `element.data`와 동기화하도록 한다.
- 각주 본문 편집(`NoteTextController` 커밋 → `updateFootnoteContent`) 시 `_dispatch('textChange', null, …, { footnoteId })` — `controller`는 `null`, `footnoteId`로 대상을 식별한다.

### 5.3 `styleChange`

커서 위치가 변경되어 유효 스타일이 달라질 때 발생한다. pending 토글(`togglePendingInlineStyle`/`adjustPendingMetric`)이 발화한 styleChange에는 `pendingStyle` 필드가 추가로 담긴다.

```typescript
manager.addEventListener('styleChange', (event) => {
  console.log(event.textFrame);
  console.log(event.controller);
  // 편집 UI의 스타일 패널을 새 스타일로 갱신
  updateStylePanel(manager.currentStyle);
  // pending 스타일이 있으면 툴바 pending 상태 표시
  if (event.pendingStyle !== undefined) {
    showPendingIndicator(event.pendingStyle);
  }
});
```

| 필드 | 타입 | 설명 |
|------|------|------|
| `type` | `'styleChange'` | 이벤트 타입 |
| `textFrame` | `LayoutTextFrameElement` | 단락 |
| `controller` | `TextEditController` | 편집 컨트롤러 |
| `style?` | `CurrentStyle` | 커서/선택 위치의 유효 스타일 — selection이 없으면 커서 위치 최종 스타일, 있으면 영역 내 공통 필드만 (상이 필드 생략) |
| `pendingStyle?` | `Partial<TextInlineStyle>` | pending 토글이 발화한 styleChange에서만 제공 — 호스트 툴바는 `style` 대신 이 값을 표시 |

**발생 트리거**: `TextEditController`에서 스타일이 변경될 때 `EditManager._notifyStyleChange(controller)` → `_dispatch('styleChange', controller)`. pending 토글 경로는 `pendingStyle` 페이로드를 포함한다.

### 5.4 `selectionStart`

텍스트 선택이 생성될 때 발생한다. 마우스 드래그 선택 시작, 더블클릭 단어 선택, Ctrl+A 전체 선택, triple-click 전체 선택 시 발생한다.

```typescript
manager.addEventListener('selectionStart', (event) => {
  console.log('선택 시작:', event.textFrame.id);
});
```

| 필드 | 타입 | 설명 |
|------|------|------|
| `type` | `'selectionStart'` | 이벤트 타입 |
| `textFrame` | `LayoutTextFrameElement` | 단락 |
| `controller` | `TextEditController` | 편집 컨트롤러 |

**발생 트리거**:

| 트리거 | 호출 경로 |
|--------|----------|
| 마우스 드래그 선택 시작 | `TextEditController._onMouseMove()` → `EditManager._notifySelectionStart(controller)` |
| 더블클릭 단어 선택 | `TextEditController._onDoubleClick()` → `_selectAll()` → `_notifySelectionStart` + `_notifySelectionEnd` |
| Ctrl+A 전체 선택 / triple-click 전체 선택 | `TextEditController._selectAll()` → `_notifySelectionStart` + `_notifySelectionEnd` |

### 5.5 `selectionEnd`

텍스트 선택이 확정되거나 제거될 때 발생한다. 마우스 드래그 선택 종료, 더블클릭 단어 선택, Ctrl+A 전체 선택, triple-click 전체 선택, ESC 선택 해제 시 발생한다.

```typescript
manager.addEventListener('selectionEnd', (event) => {
  console.log('선택 종료:', event.textFrame.id);
});
```

| 필드 | 타입 | 설명 |
|------|------|------|
| `type` | `'selectionEnd'` | 이벤트 타입 |
| `textFrame` | `LayoutTextFrameElement` | 단락 |
| `controller` | `TextEditController` | 편집 컨트롤러 |

**발생 트리거**:

| 트리거 | 호출 경로 |
|--------|----------|
| 마우스 드래그 선택 종료 | `TextEditController._onMouseUp()` → `EditManager._notifySelectionEnd(controller)` (선택이 존재할 때만) |
| 더블클릭 단어 선택 | `TextEditController._onDoubleClick()` → `_selectAll()` → `_notifySelectionStart` + `_notifySelectionEnd` |
| Ctrl+A 전체 선택 / triple-click 전체 선택 | `TextEditController._selectAll()` → `_notifySelectionStart` + `_notifySelectionEnd` |
| ESC 선택 해제 | `TextEditController._clearSelection()` → `_notifySelectionEnd(controller)` (선택이 있었을 때만) |

### 5.6 `cursorMove`

커서 위치가 변경될 때 발생한다. 키보드 입력, 마우스 클릭, 외부 API 등 커서 위치가 변경될 때마다 발생한다. **키보드 연속 입력 시 모든 KeyDown과 마지막 KeyUp에 발생**한다.

```typescript
manager.addEventListener('cursorMove', (event) => {
  if (event.controller === null) return; // 각주 본문 커서(footnoteId 참조)
  console.log('커서 이동:', event.controller.cursorOffset);
  // 커서 위치 기반 UI 업데이트 (줄/열 표시, 스크롤 동기화 등)
});
```

| 필드 | 타입 | 설명 |
|------|------|------|
| `type` | `'cursorMove'` | 이벤트 타입 |
| `textFrame` | `LayoutTextFrameElement` | 단락 |
| `controller` | `TextEditController \| null` | 편집 컨트롤러. 각주 본문 커서 이동에서는 `null` |
| `footnoteId` | `string \| undefined` | 각주 본문 커서 이동에서 대상 노트 id |

**발생 트리거**: `TextEditController`에서 커서 위치가 변경될 때 `EditManager._notifyCursorMove(controller)` → `_dispatch('cursorMove', controller)`. 각주 본문은 `EditManager._notifyNoteCursorMove(footnoteId)` → `_dispatch('cursorMove', null, …, { footnoteId })` — 입력 커밋·클릭·드래그 종료·화살표/Home/End·조합 update/cancel·Enter·붙여넣기에서 발생한다.

**발생 패턴**: 키보드 연속 입력(예: 화살표 키 길게 누름) 중에는 매 KeyDown마다 `cursorMove`가 발생하며, 키를 놓을 때 마지막 KeyUp에서도 발생한다. 외부 UI 커서 위치 표시기가 화살표 키 연속 입력 중에도 갱신된다.

---

## 6. 레이아웃 편집 이벤트

레이아웃 편집 이벤트는 `EditManager`의 전용 디스패처(`_dispatchLayoutSelection`, `_dispatchLayoutMove`, `_dispatchLayoutResize`)를 통해 발생한다. `textFrame`와 `controller`는 항상 `null as unknown as ...`이다.

### 6.1 `layoutSelectionChange`

레이아웃 선택이 변경될 때 발생한다.

```typescript
manager.addEventListener('layoutSelectionChange', (event) => {
  console.log(event.selectedLayouts);   // LayoutElement[]
  console.log(event.previousLayouts);   // LayoutElement[]
});
```

| 필드 | 타입 | 설명 |
|------|------|------|
| `type` | `'layoutSelectionChange'` | 이벤트 타입 |
| `textFrame` | `null` | 레이아웃 이벤트에서는 항상 `null` |
| `controller` | `null` | 레이아웃 이벤트에서는 항상 `null` |
| `selectedLayouts` | `LayoutElement[]` | 현재 선택된 레이아웃 요소들 (복사본) |
| `previousLayouts` | `LayoutElement[]` | 이전에 선택되어 있던 요소들 |

**발생 트리거**:

| 트리거 | 호출 경로 |
|--------|----------|
| `EditManager.selectLayout(target, multi?)` | `_selectLayoutInternal()` → `_dispatchLayoutSelection(previousLayouts)`. 이전 선택에서 `text-focused` 속성을 제거할 때 포커스된 textFrame의 부모 frame는 보존한다 |
| `EditManager.selectLayoutExclusive(target)` | `multiSelect` 상태와 무관하게 기존 선택을 모두 제거하고 대상만 단일 선택 → `_dispatchLayoutSelection(previousLayouts)` 1회 발생. 컨텍스트 메뉴 우클릭에서 clear+select를 원자적으로 수행 |
| `EditManager.clearLayoutSelection(preserveFocusedFrame?)` | `_dispatchLayoutSelection(previousLayouts)`. `preserveFocusedFrame=false` 시 `_lastFocusedFrame`도 초기화 |
| 요소가 DOM에서 제거됨 | `_unregisterLayout(element)` → `_dispatchLayoutSelection(previousLayouts)` |
| 텍스트 편집 컨트롤러 파괴 (포커스 중) | `_unregister(controller)` → 부모 프레임가 `_selectedLayouts`에 있으면 `selected` 제거 + `_dispatchLayoutSelection(previousLayouts)` |
| 텍스트 편집 포커스로 인한 자동 선택 | `_selectFrameForTextFrame()` → `_dispatchLayoutSelection(previousLayouts)` |
| 텍스트 편집 포커스 해제 | `_clearFrameSelectionForTextFrame()` (현재 no-op) |

**`selectedLayouts`는 복사본**: `[...this._selectedLayouts]`로 새 배열을 만들어 전달하므로, 리스너에서 배열을 직접 수정해도 `EditManager` 내부 상태에 영향을 주지 않는다.

### 6.2 `layoutMove`

드래그 이동이 완료되거나 ESC로 취소될 때 발생한다. 부모가 변경된 경우(reparent 모드, 또는 일반 `move` 모드의 cross-page 드롭 — 둘 다 `_tryReparent`를 경유) `newContainer`/`previousContainer` 필드가 추가로 전달된다. reparent 실패로 원 위치에 롤백 복원된 경우 `canceled: true`로 통지된다.

```typescript
manager.addEventListener('layoutMove', (event) => {
  console.log(event.layoutElement);  // 이동된 LayoutFrameElement
  console.log(event.previousLeft);   // 이동 전 left 값
  console.log(event.previousTop);    // 이동 전 top 값
  console.log(event.left);           // 이동 후 left 값 (ESC 취소 시 previousLeft와 동일)
  console.log(event.top);            // 이동 후 top 값 (ESC 취소 시 previousTop와 동일)
  console.log(event.canceled);       // ESC 취소 또는 롤백 복원 여부
  // 부모 변경 시에만 (reparent 모드 또는 move 모드 cross-page 드롭):
  console.log(event.newContainer);      // 새 부모 컨테이너 (부모 변경 시에만)
  console.log(event.previousContainer); // 이전 부모 컨테이너 (부모 변경 시에만)
});
```

| 필드 | 타입 | 설명 |
|------|------|------|
| `type` | `'layoutMove'` | 이벤트 타입 |
| `textFrame` | `null` | 항상 `null` |
| `controller` | `null` | 항상 `null` |
| `layoutElement` | `LayoutElement` | 이동된 레이아웃 요소 |
| `previousLeft` | `number` | 이동 전 `left` 값 (드래그 시작 위치) |
| `previousTop` | `number` | 이동 전 `top` 값 (드래그 시작 위치) |
| `left` | `number` | 이동 후 `left` 값. ESC 취소 시 `previousLeft`와 동일 |
| `top` | `number` | 이동 후 `top` 값. ESC 취소 시 `previousTop`와 동일 |
| `canceled` | `boolean` | ESC 키로 드래그가 취소되었거나, reparent 실패로 원 위치에 롤백 복원되었으면 `true`, 정상 완료되었으면 `false` |
| `newContainer?` | `HTMLElement \| undefined` | 부모가 변경된 경우(reparent 모드 또는 move 모드 cross-page 드롭) 새 부모 컨테이너. 부모 변경이 없으면 `undefined` |
| `previousContainer?` | `HTMLElement \| undefined` | 부모가 변경된 경우 이전 부모 컨테이너. `newContainer`가 있을 때만 설정됨 |

**발생 시점**:

| 시점 | `canceled` | `left`/`top` | `newContainer`/`previousContainer` |
|------|-----------|--------------|-----------------------------------|
| **mouseup (드래그 완료, move 모드 — 같은 페이지)** | `false` | 스냅/클램핑 적용 최종 위치 | `undefined` |
| **mouseup (드래그 완료, move 모드 — cross-page)** | `false` | 새 컨테이너 기준 좌표 | 새 부모/이전 부모 |
| **mouseup (드래그 완료, reparent 모드, 부모 변경)** | `false` | 새 컨테이너 기준 좌표 | 새 부모/이전 부모 |
| **mouseup (reparent 실패 → 롤백 복원)** | `true` | 드래그 시작 위치(원위치) | `undefined` (부모 변경 없음) |
| **ESC (드래그 취소)** | `true` | `previousLeft`/`previousTop`와 동일 | `undefined` (reparent는 mouseup 시에만 발생) |

**발생 트리거**: `LayoutEditController`의 `_onMouseUp` 또는 `_onKeyDown(ESC)`에서 `EditManager._dispatchLayoutMove(element, previousLeft, previousTop, left, top, canceled, newContainer?, previousContainer?)`를 호출한다.

**다중 선택 드래그**: 다중 선택 상태에서 드래그하면 선택된 각 최상위 요소마다 별도의 `layoutMove` 이벤트가 발생한다. reparent 모드에서는 각 frame가 mouseup 위치의 컨테이너로 독립적으로 reparenting된다.

**발생 조건**: `FrameDragState.dragMoved === true`일 때만 발생한다. 3px 이하의 이동(클릭으로 간주)에서는 `layoutMove` 이벤트가 발생하지 않는다.

**부모 변경 감지**: `event.newContainer !== undefined`이면 reparent(또는 move 모드 cross-page 이동)가 발생했음을 나타낸다. `event.previousContainer`는 항상 `newContainer`와 함께 설정된다. 롤백 복원은 `canceled: true`이면서 `newContainer`가 `undefined`인 것으로 구분된다.

### 6.3 `layoutResize`

리사이즈가 완료되거나 ESC로 취소될 때 발생한다.

```typescript
manager.addEventListener('layoutResize', (event) => {
  console.log(event.layoutElement);   // 리사이즈된 LayoutFrameElement
  console.log(event.previousLeft);    // 리사이즈 전 left
  console.log(event.previousTop);     // 리사이즈 전 top
  console.log(event.previousWidth);   // 리사이즈 전 width
  console.log(event.previousHeight);  // 리사이즈 전 height
  console.log(event.left);            // 리사이즈 후 left
  console.log(event.top);             // 리사이즈 후 top
  console.log(event.width);           // 리사이즈 후 width
  console.log(event.height);          // 리사이즈 후 height
  console.log(event.canceled);        // ESC 취소 여부
});
```

| 필드 | 타입 | 설명 |
|------|------|------|
| `type` | `'layoutResize'` | 이벤트 타입 |
| `textFrame` | `null` | 항상 `null` |
| `controller` | `null` | 항상 `null` |
| `layoutElement` | `LayoutElement` | 리사이즈된 레이아웃 요소 |
| `previousLeft` | `number` | 리사이즈 전 `left` 값 |
| `previousTop` | `number` | 리사이즈 전 `top` 값 |
| `previousWidth` | `number` | 리사이즈 전 `width` 값 |
| `previousHeight` | `number` | 리사이즈 전 `height` 값 |
| `left` | `number` | 리사이즈 후 `left` 값. ESC 취소 시 `previousLeft`와 동일 |
| `top` | `number` | 리사이즈 후 `top` 값. ESC 취소 시 `previousTop`와 동일 |
| `width` | `number` | 리사이즈 후 `width` 값. ESC 취소 시 `previousWidth`와 동일 |
| `height` | `number` | 리사이즈 후 `height` 값. ESC 취소 시 `previousHeight`와 동일 |
| `canceled` | `boolean` | ESC 키로 리사이즈가 취소되었으면 `true`, 정상 완료되었으면 `false` |

**발생 시점**:

| 시점 | `canceled` | `left`/`top`/`width`/`height` |
|------|-----------|-------------------------------|
| **mouseup (리사이즈 완료)** | `false` | 스냅/클램핑이 적용된 최종 값 |
| **ESC (리사이즈 취소)** | `true` | `previousLeft`/`previousTop`/`previousWidth`/`previousHeight`와 동일 (시작 상태로 복원됨) |

**발생 트리거**: `LayoutEditController`의 `_onResizeMouseUp` 또는 `_onResizeKeyDown(ESC)`에서 `EditManager._dispatchLayoutResize(element, prevL, prevT, prevW, prevH, l, t, w, h, canceled)`를 호출한다.

**단일 요소**: 리사이즈는 항상 단일 요소에만 적용된다. 다중 선택 상태에서도 리사이즈 핸들을 드래그하면 해당 요소만 크기가 변경되므로, 이벤트도 1개만 발생한다.

**발생 조건**: `FrameResizeState.moved === true`일 때만 발생한다. 3px 이하의 이동(클릭으로 간주)에서는 `layoutResize` 이벤트가 발생하지 않는다.

---

## 7. 삽입 모드 이벤트

삽입 모드 이벤트는 `InsertController`가 `EditManager._dispatchInsert(detail)` / `_dispatchInsertCancel()`을 통해 발생시킨다. `textFrame`와 `controller`는 항상 `null as unknown as ...`이다.

### 7.1 `insert`

새 요소가 성공적으로 삽입되었을 때 발생한다.

```typescript
manager.addEventListener('insert', (event) => {
  console.log(event.type);        // 'insert'
  console.log(event.position);    // 'absolute' | 'static'
  console.log(event.element);     // 생성된 <x-layout-frame> 요소
  console.log(event.container);   // 부모 컨테이너
  console.log(event.left);        // left 좌표
  console.log(event.top);         // top 좌표
  console.log(event.width);       // 너비
  console.log(event.height);      // 높이
  console.log(event.zIndex);      // z-index
  console.log(event.canceled);    // false
});
```

| 필드 | 타입 | 설명 |
|------|------|------|
| `type` | `'insert'` | 이벤트 타입 |
| `textFrame` | `null` | 항상 `null` |
| `controller` | `null` | 항상 `null` |
| `position` | `'absolute' \| 'static'` | 요소의 배치 모드 |
| `element` | `HTMLElement` | 생성된 최상위 요소. 항상 `<x-layout-frame>`이다 |
| `container` | `HTMLElement` | 요소가 삽입된 부모 컨테이너 |
| `left` | `number` | static 모드면 컬럼 인덱스, absolute 모드면 mm |
| `top` | `number` | static 모드면 라인 인덱스, absolute 모드면 mm |
| `width` | `number` | static 모드면 컬럼 개수, absolute 모드면 mm |
| `height` | `number` | static 모드면 라인 수, absolute 모드면 mm |
| `zIndex` | `number` | 컨테이너 내 기존 자식 z-index의 최대값 + 1, 자식이 없으면 1 |
| `canceled` | `boolean` | 정상 삽입 시 `false` |

**발생 트리거**: `InsertController._finishInsert()`에서 `EditManager._dispatchInsert(detail)`를 호출한다. 드래그 거리가 3px 미만이거나, width/height가 1 미만이면 `_cleanup()` 후 return하여 이벤트가 발생하지 않는다.

**`layoutAdd` 이벤트 동시 발생**: `_dispatchInsert` 호출 직후 `_dispatchLayoutAdd`도 함께 발생한다. `insert` 이벤트의 리스너에서 `layoutAdd` 이벤트도 함께 처리해야 하는 경우, 별도 리스너로 `layoutAdd`를 구독하면 된다.

**`_suppressLayoutClick` 호출**: `_dispatchInsert`는 `_suppressLayoutClick()`을 호출하여, 삽입 직후 발생하는 클릭 이벤트를 window capture phase에서 소비(`stopPropagation()` + `preventDefault()`)하여 `LayoutSelectionController._onClick`에 도달하지 않도록 한다. click이 발생하지 않으면 350ms 타임아웃으로 자동 제거된다. 자세한 내용은 [9. 클릭 억제](#11-클릭-억제-_suppresslayoutclick)를 참조한다.

### 7.2 `insertCancel`

삽입 모드에서 드래그가 ESC 키로 취소되었을 때 발생한다.

```typescript
manager.addEventListener('insertCancel', (event) => {
  console.log('Insert canceled');
});
```

| 필드 | 타입 | 설명 |
|------|------|------|
| `type` | `'insertCancel'` | 이벤트 타입 |
| `textFrame` | `null` | 항상 `null` |
| `controller` | `null` | 항상 `null` |

**발생 트리거**: `InsertController._cancel()` → `EditManager._dispatchInsertCancel()`.

**`_suppressLayoutClick` 호출**: `_dispatchInsertCancel`도 `_suppressLayoutClick()`을 호출한다. 취소 직후 발생하는 클릭이 레이아웃 선택을 해제하지 않도록 window capture phase에서 차단한다.

### 7.3 `insertPreview`

삽입 드래그 중 지금 마우스를 놓으면 만들어질 요소의 크기를 실시간으로 알린다.

```typescript
manager.addEventListener('insertPreview', (event) => {
  if (event.insertPreviewDetail === null) {
    // 프리뷰 종료
    return;
  }
  console.log(event.insertPreviewDetail.kind); // 'rect' | 'line'
});
```

| 필드 | 타입 | 설명 |
|------|------|------|
| `type` | `'insertPreview'` | 이벤트 타입 |
| `textFrame` | `null` | 항상 `null` |
| `controller` | `null` | 항상 `null` |
| `insertPreviewDetail` | `InsertPreviewDetail \| null` | 드래그 중 크기. `null`이면 프리뷰 종료 |

`insertPreviewDetail` 필드:

| `kind` | 필드 | 타입 | 설명 |
|--------|------|------|------|
| `'rect'` | `type` | `Exclude<InsertType, 'line'>` | 삽입될 요소 타입 |
| `'rect'` | `position` | `InsertPosition` | 배치 모드 |
| `'rect'` | `widthMm` | `number` | 너비 (mm) |
| `'rect'` | `heightMm` | `number` | 높이 (mm) |
| `'rect'` | `grid?` | `{ columns: number; lines: number }` | 정적 배치의 그리드 크기 (absolute면 없음) |
| `'line'` | `lengthMm` | `number` | 직선 길이 (mm) |
| `'line'` | `angleDeg` | `number` | 각도 (도, 시계 방향 — Shift 제약 반영) |

**발생 시점**:
- `mousemove` — 삽입 드래그 중 매 이동마다. 드래그 거리가 3px 미만이거나 만들어지지 않을 상태(임계값 미만·배치 불가)면 `null`.
- 직선 삽입에서 `Shift` 키를 누르거나 뗄 때 — 각도 제약이 적용된 크기를 다시 계산해 발행한다.

**`null` 종료 규칙**: 크기를 알린 드래그마다 한 번만 보낸다. `_cleanup()`에서 `insertPreviewDetail: null`을 한 번 발송하며, 알릴 크기가 없는 상태가 이어지면 중복 발행하지 않는다.

**재진입 가드 미적용**: `_dispatchLayoutPreview`처럼 `_dispatching` 플래그로 막지 않는다. 드래그 중 반복되는 표시용 이벤트이기 때문이다.

**구독자 없음 → 계산 생략**: `InsertController._emitInsertPreview`는 크기를 지연 계산하며, `insertPreview` 구독자가 없으면(정보 패널이 닫혀 있는 등) 이동마다의 컨테이너 해석(`_resolveInsertGeometry`) 비용을 지불하지 않는다(`EditManager._hasListeners` 선행 검사). 구독자가 생기면 다음 이동부터 계산·발행을 재개한다.

**커밋과 동일 계산**: 크기는 커밋(`_finishInsert`)과 같은 `_resolveInsertGeometry` 경로로 계산한다. 표시한 크기와 만들어지는 프레임의 `absWidth`/`absHeight`가 어긋나지 않는다(`EDITING_INSERT.md` §8.7).

---

## 8. 레이아웃 추가/제거 이벤트

레이아웃 요소(frame, textFrame, image)가 DOM에 추가되거나 제거될 때 발생하는 이벤트이다. 삽입 모드, reparent, 프로그래밍 방식(`appendChildData`) 모두 포함한다.

### 8.1 `layoutAdd`

레이아웃 요소가 DOM에 추가될 때 발생한다.

```typescript
manager.addEventListener('layoutAdd', (event) => {
  console.log(event.type);               // 'layoutAdd'
  console.log(event.layoutAddDetail?.element);    // 추가된 요소
  console.log(event.layoutAddDetail?.container);  // 부모 컨테이너
  console.log(event.layoutAddDetail?.source);     // 'insert' | 'reparent' | 'programmatic'
});
```

| 필드 | 타입 | 설명 |
|------|------|------|
| `type` | `'layoutAdd'` | 이벤트 타입 |
| `textFrame` | `null` | 항상 `null` |
| `controller` | `null` | 항상 `null` |
| `layoutAddDetail.element` | `HTMLElement` | 추가된 요소 (`LayoutFrameElement` \| `LayoutTextFrameElement` \| `LayoutImageElement`) |
| `layoutAddDetail.container` | `HTMLElement` | 부모 컨테이너 (`LayoutPageElement` \| `LayoutFrameElement`) |
| `layoutAddDetail.source` | `'insert' \| 'reparent' \| 'programmatic'` | 추가 방식 |

**발생 트리거**:

| source | 트리거 | 호출 경로 |
|--------|--------|----------|
| `'insert'` | 삽입 모드로 새 요소 생성, Alt+드래그 프레임 복제 | `InsertController._finishInsert()` 또는 `LayoutEditController._cloneFrameForAltDrag()` → `EditManager._dispatchLayoutAdd({ source: 'insert' })` |
| `'reparent'` | reparent 모드에서 frame 이동 | `LayoutEditController._tryReparent()` → `EditManager._dispatchLayoutAdd({ source: 'reparent' })` |

**재진입 보호**: 다른 이벤트 디스패치 중에는 `layoutAdd` 이벤트가 발생하지 않는다 (`_dispatching` 플래그).

### 8.2 `layoutRemove`

레이아웃 요소가 DOM에서 제거될 때 발생한다.

```typescript
manager.addEventListener('layoutRemove', (event) => {
  console.log(event.type);                    // 'layoutRemove'
  console.log(event.layoutRemoveDetail?.element);          // 제거된 요소
  console.log(event.layoutRemoveDetail?.previousContainer);// 이전 부모 컨테이너
  console.log(event.layoutRemoveDetail?.source);           // 'reparent' | 'programmatic'
});
```

| 필드 | 타입 | 설명 |
|------|------|------|
| `type` | `'layoutRemove'` | 이벤트 타입 |
| `textFrame` | `null` | 항상 `null` |
| `controller` | `null` | 항상 `null` |
| `layoutRemoveDetail.element` | `HTMLElement` | 제거된 요소 (`LayoutFrameElement` \| `LayoutTextFrameElement` \| `LayoutImageElement`) |
| `layoutRemoveDetail.previousContainer` | `HTMLElement` | 제거되기 전 부모 컨테이너 (`LayoutPageElement` \| `LayoutFrameElement`) |
| `layoutRemoveDetail.source` | `'reparent' \| 'programmatic'` | 제거 방식 |

**발생 트리거**:

| source | 트리거 | 호출 경로 |
|--------|--------|----------|
| `'reparent'` | reparent 모드에서 이전 컨테이너로부터 frame 제거 | `LayoutEditController._tryReparent()` → `EditManager._dispatchLayoutRemove({ source: 'reparent' })` → `frame.remove()` (이벤트가 DOM 제거 **이전**에 발생하여 리스너가 분리 전 컨텍스트에 접근 가능) |

**재진입 보호**: 다른 이벤트 디스패치 중에는 `layoutRemove` 이벤트가 발생하지 않는다 (`_dispatching` 플래그).

### 8.3 `LayoutAddEventDetail` 타입

```typescript
interface LayoutAddEventDetail {
  element: HTMLElement;        // 추가된 요소
  container: HTMLElement;      // 부모 컨테이너
  source: 'insert' | 'reparent' | 'programmatic';  // 추가 방식
}
```

### 8.4 `LayoutRemoveEventDetail` 타입

```typescript
interface LayoutRemoveEventDetail {
  element: HTMLElement;        // 제거된 요소
  previousContainer: HTMLElement;  // 이전 부모 컨테이너
  source: 'reparent' | 'programmatic';  // 제거 방식
}
```

### 8.5 렌더링 보장

`layoutAdd` 이벤트는 요소가 DOM에 추가되고 전체 초기화 파이프라인(`_layoutStructure` → `_applyStyle` → `_renderBorder` → `_propagateInheritStyle` → `render`)이 완료된 **후**에 발생한다. 이벤트 리스너에서 요소의 위치, 크기, 자식 상태에 접근할 수 있다.

`layoutRemove` 이벤트는 요소가 DOM에서 제거되기 **직전**에 발생한다. 이벤트 리스너에서 제거될 요소의 `data` 속성 등에 여전히 접근할 수 있다.

### 8.6 프로그래매틱 `data` 세터 중간 상태 보호

`LayoutPageElement`와 `LayoutFrameElement` 모두 `data` 세터에서 기존 자식을 `remove()`한 후 새 자식을 `appendChild()`하는 방식으로 자식을 재구축한다. 이 과정에서 중간 상태(자식이 모두 제거된 상태)에서 `element.data` getter가 `children: []`를 반환하는 것을 방지하기 위해 두 가지 메커니즘이 적용된다.

**`_rebuildingChildren` 플래그 + `_pendingData` 캐시**: `data` 세터 실행 전 `_rebuildingChildren = true`와 `_pendingData = data`를 설정하고, `try/finally` 블록에서 항상 둘을 복원한다(`_rebuildingChildren = false`, `_pendingData = null`). 이 플래그가 `true`인 동안:

1. 자식의 data 세터가 자체 `layout()`/`render()`를 실행하지 않는다 (부모 reconcile 후 상위 최종 `layout()` 1회에 수렴).
2. `data` getter가 `_pendingData` 캐시를 반환한다. `this.items.map(e => e.data)`가 중간 상태(`children: []`)를 반환하는 것을 방지하여, 외부(React 래퍼, EditManager 이벤트 핸들러)에서 `element.data`를 읽더라도 항상 올바른 전체 데이터를 얻을 수 있다.

---

## 9. Frame 속성 변경 이벤트

Frame의 의미적 속성(`role`, `contentUid`, `groupMember`, `priority`)이 프로그래밍 방식으로 변경될 때 발생한다. `LayoutFrameElement`의 setter에서 값이 실제로 변경된 경우에만 `EditManager._dispatchFramePropertyChange`를 통해 이벤트가 발생한다.

### 9.1 `framePropertyChange`

```typescript
manager.addEventListener('framePropertyChange', (event) => {
  const { frame, property, oldValue, newValue } = event.framePropertyDetail!;
  console.log(`Frame ${frame.id}: ${property} changed from`, oldValue, '→', newValue);
});
```

| 필드 | 타입 | 설명 |
|------|------|------|
| `type` | `'framePropertyChange'` | 이벤트 타입 |
| `textFrame` | `null` | 항상 `null` |
| `controller` | `null` | 항상 `null` |
| `framePropertyDetail` | `FramePropertyChangeEventDetail` | 변경 상세 정보 |

**`FramePropertyChangeEventDetail` 타입:**

```typescript
type FramePropertyName = 'role' | 'contentUid' | 'groupMember' | 'priority' | 'zIndex' | 'visible' | 'lock' | 'styleName';

interface FramePropertyChangeEventDetail {
  frame: HTMLElement;                                       // 속성이 변경된 LayoutFrameElement
  property: FramePropertyName;                              // 변경된 속성명
  oldValue: FrameRole | string[] | number | string | boolean | undefined;  // 변경 전 값
  newValue: FrameRole | string[] | number | string | boolean | undefined;  // 변경 후 값
}
```

**발생 트리거:**

| 속성 | 트리거 | oldValue / newValue 타입 |
|------|--------|--------------------------|
| `role` | `frame.role = 'title'` | `FrameRole` (기본값 `'none'`) |
| `contentUid` | `frame.contentUid = 'article-42'` | `string \| undefined` (기본값 `undefined`) |
| `groupMember` | `frame.groupMember = ['a', 'b']` | `string[]` (기본값 `[]`) |
| `priority` | `frame.priority = 5` | `number` (기본값 `0`) |
| `zIndex` | `frame.zIndex = 5` | `number` (기본값 `0`). `role`이 `'ad'`/`'header'`이면 setter가 무시되어 이벤트도 발생하지 않는다. |
| `visible` | `frame.visible = false` / `EditManager.setFrameVisibility(ids, visible)` | `boolean` (기본값 `true`). 값이 동일하면 미발생. attribute 경로 미발생 (`EDITING_LAYOUT.md` §15). |
| `lock` | `frame.lock = true` / `EditManager.setFrameLock(ids, locked)` | `boolean` (기본값 `false`). 값이 동일하면 미발생. `data` setter 주입 경로 미발생 (`EDITING_LAYOUT.md` §2.4.2). |
| `styleName` | `EditManager.applyStyleName(name)` | `string \| undefined` (기본값 `undefined`). 명명 스타일 참조 기록/소거(`[스타일없음]`) 시 발화. `frame`은 `LayoutTextFrameElement`다. 호스트 undo 스냅샷이 이 이벤트를 구독해 참조 변경 전 상태로 복원한다 (NAMED_STYLE.md §5.2·S7). |

**값이 동일한 경우 이벤트 미발생**: `role`과 `priority` setter는 값이 변경되지 않으면 이벤트를 발생시키지 않는다. `contentUid` setter는 값이 동일하면 이벤트를 발생시키지 않는다. `groupMember` setter는 배열 요소가 동일하면 이벤트를 발생시키지 않는다. `attributeChangedCallback`을 통한 DOM 속성 변경에서는 이벤트가 발생하지 않는다 (setter를 통해서만 발생).

**`contentUid`는 단순 메타정보**: 렌더링/레이아웃에 영향을 주지 않는다. `role`과 동일한 처리 파이프라인(개인 필드, `content-uid` DOM 속성 동기화, `data` setter/getter, `framePropertyChange` 디스패치)을 따르지만 선택 라벨(`_updateLabelText`)에는 표시되지 않는다.

**재진입 보호**: 다른 이벤트 디스패치 중에는 `framePropertyChange` 이벤트가 발생하지 않는다 (`_dispatching` 플래그).

---

### 9.2 `placeGunChange`

Place Gun의 장전 항목 리스트나 일시정지 상태가 변경될 때 발생한다. `loadPlaceGun`, `unloadPlaceGun`, `removePlaceGunItem`, `reorderPlaceGunItems`, `setPlaceGunPaused`, 항목 소비(`_consumePlaceGunItem`) 시 `EditManager._dispatchPlaceGunChange`를 통해 발생한다.

```typescript
manager.addEventListener('placeGunChange', (event) => {
  const { items, paused } = event.placeGunDetail!;
  console.log(`장전된 항목: ${items.length}개, 일시정지: ${paused}`);
});
```

| 필드 | 타입 | 설명 |
|------|------|------|
| `type` | `'placeGunChange'` | 이벤트 타입 |
| `textFrame` | `null` | 항상 `null` |
| `controller` | `null` | 항상 `null` |
| `placeGunDetail` | `PlaceGunChangeEventDetail` | 변경 상세 정보 |

**`PlaceGunChangeEventDetail` 타입:**

```typescript
interface PlaceGunChangeEventDetail {
  items: PlaceGunItem[];   // 변경 후 장전된 항목 리스트 (얕은 복사)
  paused: boolean;         // 변경 후 일시정지 여부
}
```

**발생 트리거:**

| 메서드 | 트리거 |
|--------|--------|
| `loadPlaceGun(items)` | 항목 장전 (기존 항목 교체) |
| `unloadPlaceGun()` | 모든 항목 비우기 |
| `removePlaceGunItem(index)` | 개별 항목 삭제 |
| `reorderPlaceGunItems(from, to)` | 항목 순서 변경 |
| `setPlaceGunPaused(paused)` | 일시정지 토글 |
| `_consumePlaceGunItem()` | 클릭 배치로 맨 위 항목 소비 |

**재진입 보호**: 다른 이벤트 디스패치 중에는 `placeGunChange` 이벤트가 발생하지 않는다 (`_dispatching` 플래그).

---

### 9.3 `contextMenu`

`contextmenu` DOM 이벤트(우클릭)가 document 내부에서 발생하면 `LayoutSelectionController._onContextMenu`가 처리하여 `contextMenu` 이벤트를 디스패치한다. 이벤트 디스패치 전에 선택 룰이 적용된다.

```typescript
manager.addEventListener('contextMenu', (event) => {
  const detail = event.contextMenuDetail!;
  console.log('우클릭한 요소:', detail.element);
  console.log('마우스 위치:', detail.mouseX, detail.mouseY);
  console.log('현재 선택된 요소들:', detail.selectedLayouts);
});
```

| 필드 | 타입 | 설명 |
|------|------|------|
| `type` | `'contextMenu'` | 이벤트 타입 |
| `contextMenuDetail.element` | `LayoutFrameElement \| LayoutPageElement \| LayoutTableCellElement \| null` | 우클릭한 요소 (frame, document, 테이블 셀, 또는 빈 공간 `null`) |
| `contextMenuDetail.mouseX` | `number` | 뷰포트 기준 마우스 X 좌표 (clientX) |
| `contextMenuDetail.mouseY` | `number` | 뷰포트 기준 마우스 Y 좌표 (clientY) |
| `contextMenuDetail.selectedLayouts` | `(LayoutFrameElement \| LayoutTableCellElement)[]` | 이벤트 발생 시 선택된 레이아웃 요소들 (선택 갱신 후) |

### 선택 룰

1. **이미 선택된 frame에서 우클릭** → 기존 selection 유지 (멀티 선택 포함)
2. **선택되지 않은 frame 우클릭** → `selectLayoutExclusive(frame)`로 기존 selection 해제 후 해당 frame만 단일 선택 (`layoutSelectionChange` 1회 발생)
3. **빈 공간 우클릭** (document 내부, frame 외부) → selection 해제, `element`는 `LayoutPageElement`
4. **document 외부 우클릭** → 이벤트 디스패치하지 않음

**재진입 보호**: 다른 이벤트 디스패치 중에는 `contextMenu` 이벤트가 발생하지 않는다 (`_dispatching` 플래그).

---

### 9.4 `cellSelectionChange`

셀 블록(F5/F7/F8) 선택 상태가 변경될 때 발생한다. `layoutSelectionChange`와는 독립적으로 동작하며, 셀 블록 메타데이터(mode/anchor/focus/selectMode)와 실제 선택된 TD 요소 배열을 함께 전달한다.

**발생 트리거**: `TableKeyboardController._updateSelection()` — F5(모드 전환), F7(열 선택), F8(행 선택), 화살표 이동, M(병합/해제), S(열 분할), ESC(해제), `selectCell(td)` (프로그래밍 API).

**페이로드**: `TableCellSelectionChangeDetail`

```typescript
editManager.addEventListener('cellSelectionChange', (event) => {
  const detail = event.cellSelectionDetail!;
  if (detail.selection) {
    console.log('모드:', detail.selection.mode);       // 'single' | 'range' | 'all'
    console.log('앵커:', detail.selection.anchor);     // { row, col }
    console.log('포커스:', detail.selection.focus);    // { row, col }
    console.log('선택 모드:', detail.selection.selectMode); // 'cell' | 'row' | 'col'
  }
  console.log('선택된 TD:', detail.selectedCells);     // LayoutTableCellElement[]
  console.log('원인:', detail.source);                 // 'keyboard' | 'programmatic'
});
```

| 필드 | 타입 | 설명 |
|------|------|------|
| `type` | `'cellSelectionChange'` | 이벤트 타입 |
| `cellSelectionDetail.selection` | `TableCellSelection \| null` | 현재 셀 블록 선택 상태. 해제 시 `null` |
| `cellSelectionDetail.selectedCells` | `LayoutTableCellElement[]` | 선택된 TD 요소 배열. `selection`이 `null`이면 빈 배열 |
| `cellSelectionDetail.source` | `'keyboard' \| 'programmatic'` | 변경 원인. 키보드 조작(F5/F7/F8/화살표/M/S/ESC) 또는 `selectCell()` API |

### `TableCellSelection` 타입

```typescript
type TableCellSelection = {
  mode: 'single' | 'range' | 'all';  // 셀 블록 모드 (F5 입력 횟수)
  anchor: { row: number; col: number };  // 선택 시작 좌표
  focus: { row: number; col: number };   // 선택 끝 좌표
  selectMode?: 'cell' | 'row' | 'col';    // 선택 단위 (F7=row, F8=col)
};
```

### `layoutSelectionChange`와의 관계

`_updateSelection`은 셀 블록 변경 후 `cellSelectionChange`를 먼저 디스패치하고, 이어서 선택된 frame들을 `editManager.selectLayout()`으로 넘겨 `layoutSelectionChange`도 발생시킨다. 두 이벤트는 독립적이므로 리스너는 각각 구독할 수 있다.

**재진입 보호**: 다른 이벤트 디스패치 중에는 `cellSelectionChange` 이벤트가 발생하지 않는다 (`_dispatching` 플래그).

---

### 9.5 이미지 편집 이벤트

이미지 편집 모드(`imageEditMode`)에서 `ImageEditController`가 발생시키는 이벤트 3종이다. `textFrame`와 `controller`는 항상 `null`이며, 상세 정보는 `imageDetail`/`imagePropertyDetail`에 담긴다.

### `imageMove`

포커스된 이미지의 드래그 이동이 완료되거나 ESC로 취소될 때 발생한다 (클릭 수준 이동은 발생하지 않는다).

```typescript
manager.addEventListener('imageMove', (event) => {
  const d = event.imageDetail!;
  console.log(d.image.id, d.previousX, d.previousY, '→', d.x, d.y);
  if (d.canceled) console.log('이동 취소 (ESC)');
});
```

| 필드 | 타입 | 설명 |
|------|------|------|
| `imageDetail.image` | `LayoutImageElement` | 이동된 이미지 |
| `imageDetail.previousX/previousY` | `number` (mm) | 이동 전 위치 |
| `imageDetail.x/y` | `number` (mm) | 이동 후 위치. ESC 취소 시 원위치 |
| `imageDetail.canceled` | `boolean` | ESC 취소 여부 |

### `imageResize`

포커스된 이미지의 휠 크기 조절이 발생할 때마다 발생한다.

```typescript
manager.addEventListener('imageResize', (event) => {
  const d = event.imageDetail!;
  console.log(d.image.id, d.previousWidth, d.previousHeight, '→', d.width, d.height);
});
```

| 필드 | 타입 | 설명 |
|------|------|------|
| `imageDetail.image` | `LayoutImageElement` | 크기가 조절된 이미지 |
| `imageDetail.previousWidth/previousHeight` | `number` (mm) | 변경 전 크기 |
| `imageDetail.width/height` | `number` (mm) | 변경 후 크기 |

### `imagePropertyChange`

이미지의 개별 속성(x/y/width/height/objectFit)이 프로그래밍 방식 setter로 변경될 때 발생한다.

```typescript
manager.addEventListener('imagePropertyChange', (event) => {
  const d = event.imagePropertyDetail!;
  console.log(`${d.image.id}: ${d.property} ${d.oldValue} → ${d.newValue} (via ${d.source})`);
});
```

| 필드 | 타입 | 설명 |
|------|------|------|
| `imagePropertyDetail.image` | `LayoutImageElement` | 속성이 변경된 이미지 |
| `imagePropertyDetail.property` | `'x' \| 'y' \| 'width' \| 'height' \| 'objectFit'` | 변경된 속성명 |
| `imagePropertyDetail.oldValue` / `newValue` | `number \| ImageObjectFit \| undefined` | 변경 전/후 값 |
| `imagePropertyDetail.source` | 변경 원인 식별자 | setter 호출 경로 식별자 |

**진입 경로**: `EditManager.focusImage(target, options?)`이 이미지 편집 모드(`imageEditMode = true`)로 진입시키고, `blurImage()`/ESC가 해제한다. 모드 진입/해제는 `modeChange` 이벤트를 발화한다 (`EditModeState.imageEditMode` 참조). 드래그/휠 조작 자체는 `ImageEditController`가 소유하며 커밋 시점에 위 이벤트를 디스패치한다.

**재진입 보호**: 다른 이벤트 디스패치 중에는 이미지 편집 이벤트가 발생하지 않는다 (`_dispatching` 플래그).

---

## 10. 모드 전환 이벤트

모드 전환 이벤트는 `EditManager`의 `textEditMode`/`layoutEditMode`/`imageEditMode`/`insertMode` setter에서 모드가 실제로 변경된 후 `_dispatchModeChange()`를 통해 발생한다. `textFrame`와 `controller`는 항상 `null as unknown as ...`이다.

### 10.1 `modeChange`

편집 모드가 전환될 때 발생한다. `textEditMode`, `layoutEditMode`, `imageEditMode`, `insertMode` 중 하나가 변경되면 발생한다.

```typescript
manager.addEventListener('modeChange', (event) => {
  console.log(event.previousMode); // 전환 전 모드 상태
  console.log(event.mode);         // 전환 후 모드 상태
});
```

| 필드 | 타입 | 설명 |
|------|------|------|
| `type` | `'modeChange'` | 이벤트 타입 |
| `textFrame` | `null` | 항상 `null` |
| `controller` | `null` | 항상 `null` |
| `previousMode` | `EditModeState` | 전환 전 모드 상태 스냅샷 |
| `mode` | `EditModeState` | 전환 후 모드 상태 스냅샷 |

**`EditModeState` 타입:**

```typescript
interface EditModeState {
  textEditMode: boolean;
  layoutEditMode: boolean;
  layoutEditType: LayoutEditType; // 'move' | 'reparent'
  imageEditMode: boolean;
  insertMode: InsertMode | null;
}
```

네 모드(text/layout/image/insert)는 동시에 하나만 활성화될 수 있으며, 나머지는 항상 비활성화 상태이다.

**발생 트리거:**

| 트리거 | 호출 경로 |
|--------|----------|
| `textEditMode = true/false` | setter → `_dispatchModeChange(prevMode)` |
| `layoutEditMode = true/false/{ type }` | setter → `_dispatchModeChange(prevMode)` |
| `imageEditMode = true/false` | setter → 내부적으로 text/layout/insert 비활성화 후 `_dispatchModeChange(prevMode)` |
| `insertMode = mode/null` | setter → `_dispatchModeChange(prevMode)` |
| `deactivateAll()` | `textEditMode = false` → setter → `_dispatchModeChange(prevMode)` |
| `focusImage()` | 이미지 편집 모드 미활성 상태에서 진입 시 `imageEditMode = true` 경유 |
| textFrame 더블클릭 | `LayoutSelectionController._onDblClick` → `textEditMode = true` → setter → `_dispatchModeChange(prevMode)` |
| 이미지 더블클릭 | `focusImage()` 경유 → `imageEditMode = true` |

**중간 상태 이벤트 억제**: 모드 setter가 내부적으로 다른 모드 setter를 호출할 때(예: `textEditMode = true`가 `layoutEditMode = false`와 `insertMode = null`을 호출), `_modeChangeSuppressed` 플래그로 중간 상태의 이벤트를 억제한다. 최종적으로 모드가 확정된 후 한 번만 `modeChange` 이벤트가 발생한다.

**교차 비활성화 불변 조건**: 세 모드 setter 중 하나를 활성화하면 나머지 두 모드는 반드시 비활성화된다. `insertMode` setter는 `InsertController.isDragging === true` 중에 non-null 값으로 설정될 때(예: static ↔ absolute 전환) 드래그를 이어가기 위해 커서 변경과 `clearLayoutSelection`을 건너뛰지만, `layoutEditMode = false`와 `textEditMode = false` 비활성화는 드래그 중에도 항상 실행된다. 자세한 내용은 `EDITING_INSERT.md` [2.1 insertMode getter/setter](#21-editmanagerinsertmode-getter--setter)를 참조한다.

**동일 상태 no-op**: setter가 현재 값과 동일한 값을 받으면 `_dispatchModeChange`를 호출하지 않는다. 예: `textEditMode`가 이미 `true`일 때 `textEditMode = true`를 호출하면 이벤트가 발생하지 않는다.

---

## 11. 클릭 억제 (`_suppressLayoutClick`)

### 11.1 개요

브라우저는 `mouseup` 이후 자동으로 `click` 이벤트를 발생시킨다. 편집 액션(삽입 완료/취소, 레이아웃 드래그/리사이즈 완료, Place Gun 배치, 텍스트 드래그 선택 완료) 직후 이 click이 `LayoutSelectionController._onClick`에 의해 레이아웃 선택을 해제하거나 다른 frame를 선택하는 것을 방지하기 위해, `EditManager`는 `_suppressLayoutClick()` 메서드를 사용한다.

### 11.2 메커니즘

`_suppressLayoutClick()`은 **window capture phase 일회성 click 리스너**를 등록한다. 이 리스너는 `LayoutSelectionController._onClick`(document capture phase)보다 먼저 실행되어 click을 소비(`stopPropagation()` + `preventDefault()`)한다. click이 발생하지 않으면 350ms 타임아웃으로 리스너가 자동 제거된다.

삽입 완료/취소 후 클릭 억제는 `_suppressLayoutClick()` 일회성 메커니즘으로 통합되어 있다 — 불린 플래그(`_suppressNextClick`) 방식은 mousedown의 `preventDefault()`로 브라우저가 click을 발생시키지 않을 때 플래그가 소비되지 않고 남아 다음 정상 클릭을 잘못 무시하므로 사용하지 않는다.

### 11.3 호출 시점

`_suppressLayoutClick()`이 호출되는 상황:

1. **삽입 완료 직후** (`_dispatchInsert`): 삽입 완료 직후의 클릭이 레이아웃 선택을 해제하지 않도록 방지.
2. **삽입 취소 직후** (`_dispatchInsertCancel`): ESC 취소 직후의 클릭이 레이아웃 선택을 해제하지 않도록 방지.
3. **드래그 이동 완료 직후** (`LayoutEditController._onMouseUp`): `dragMoved === true`일 때 호출.
4. **리사이즈 완료 직후** (`LayoutEditController._onResizeMouseUp`): `moved === true`일 때 호출.
5. **Place Gun 배치 직후** (`PlaceGunController`): 배치 후 click이 선택을 해제하지 않도록 방지.
6. **텍스트 드래그 선택 완료 직후** (`TextEditController._onMouseUp`): `_wasDragged === true`일 때 호출. 마우스가 textFrame를 벗어나거나 오버랩된 다른 요소 위에서 `mouseup`이 발생해도, 후속 click이 `LayoutSelectionController._onClick`에 도달하여 텍스트 선택을 가로채고 다른 frame를 선택하는 것을 방지한다.

### 11.4 동작 흐름

```
편집 액션 완료 (삽입/취소/드래그/리사이즈/Place Gun)
    │
    ▼
EditManager._suppressLayoutClick() 호출
    ├── 기존 click 소비 리스너가 있으면 제거 (_removeClickConsumeHandler)
    ├── window capture phase에 일회성 click 리스너 등록
    └── 350ms 타임아웃 설정 (자동 제거용)
    │
    ▼
(브라우저가 click 이벤트 발생)
    │
    ▼
window capture 리스너가 click 소비
    ├── stopPropagation() + preventDefault()
    └── 리스너 자동 제거 (_removeClickConsumeHandler)
    │
    ▼
LayoutSelectionController._onClick는 호출되지 않음 (stopPropagation으로 차단)

(또는 click이 발생하지 않은 경우)
    │
    ▼
350ms 타임아웃 → _removeClickConsumeHandler() → 리스너 제거
```

### 11.5 API

```typescript
/**
 * 편집 액션(삽입/취소/드래그/리사이즈/Place Gun) 완료 직후 발생하는
 * 클릭 이벤트를 억제한다. window capture phase에 일회성 click 리스너를
 * 등록하여 LayoutSelectionController._onClick보다 먼저 click을 소비한다.
 * click이 발생하지 않으면 350ms 타임아웃으로 자동 제거된다.
 * @internal
 */
_suppressLayoutClick(): void
```

이 메서드는 `@internal`이므로 외부에서 직접 호출하지 않는다. `EditManager`의 `_dispatchInsert`/`_dispatchInsertCancel`, `LayoutEditController`, `PlaceGunController`가 내부적으로 사용한다.

### 11.6 일회성 소비

`_suppressLayoutClick()`의 window capture 리스너는 click 소비 후 즉시 제거되며, click이 발생하지 않으면 350ms 후 자동 제거된다. 이후의 클릭 이벤트는 정상적으로 처리된다.

---

## 12. 재진입 보호

### 12.1 `_dispatching` 플래그

`EditManager`는 `_dispatching` 플래그로 이벤트 디스패치 중 재진입을 방지한다. 리스너가 이벤트 핸들러 내에서 다시 `EditManager` 상태를 변경하여 또 다른 이벤트를 발생시키려 해도, `_dispatching === true`이면 디스패치가 무시된다.

### 12.2 적용 범위

모든 디스패처(`_dispatch`, `_dispatchLayoutSelection`, `_dispatchLayoutMove`, `_dispatchLayoutResize`, `_dispatchInsert`, `_dispatchInsertCancel`, `_dispatchImageMove`, `_dispatchImageResize`, `_dispatchImagePropertyChange`)가 `if (this._dispatching) return;` 가드로 시작한다.

```typescript
_dispatchInsert(detail: InsertEventDetail): void {
  if (this._dispatching) return;
  // ...
  this._dispatching = true;
  try {
    for (const listener of listeners) {
      try { listener({ ... }); }
      catch (e) { console.error(e); }
    }
  } finally {
    this._dispatching = false;
  }
}
```

### 12.3 리스너 예외 격리

각 리스너 호출은 개별 `try/catch`로 감싸져 있어, 하나의 리스너에서 예외가 발생해도 다른 리스너와 `EditManager` 상태에 영향을 주지 않는다. 예외는 `console.error(e)`로 출력된다.

### 12.4 리스너 없는 경우

등록된 리스너가 없거나 `Set`이 비어 있으면 디스패처는 즉시 return한다 (`if (!listeners || listeners.size === 0) return;`). 이 경우 `_dispatching`은 `true`로 설정되지 않는다.

---

## 13. 전체 이벤트 발생 흐름

### 13.1 텍스트 편집

```
사용자가 단락 클릭
    │
    ▼
TextEditController._onFocus()
    │
    ▼
EditManager._requestFocus(controller)
    ├── 이전 컨트롤러 blur 처리
    ├── _selectFrameForTextFrame(newTextFrame)
    ├── _focusedController = controller
    └── _dispatch('focusChange', controller, previousTextFrame, previousController)
        ├── _dispatching = true
        ├── focusChange 리스너 호출
        │   └── 외부 UI: 스타일 패널 갱신, 커서 표시
        └── _dispatching = false

(텍스트 입력)
    │
    ▼
TextEditController (입력 처리)
    │
    ▼
EditManager._notifyTextChange(controller)
    └── _dispatch('textChange', controller)
        └── textChange 리스너 호출
            └── 외부 UI: undo 스택 갱신
```

### 13.2 레이아웃 선택

```
사용자가 frame 클릭
    │
    ▼
LayoutSelectionController._onClick(event) 또는
LayoutEditController._onMouseDown(event)
    │
    ▼
EditManager.selectLayout(frame)
    ├── 기존 선택 해제 (단일 모드) 또는 토글 (다중 모드)
    ├── selected 속성 설정/해제
    └── _dispatchLayoutSelection(previousLayouts)
        ├── _dispatching = true
        ├── layoutSelectionChange 리스너 호출
        │   └── 외부 UI: 선택 정보 표시
        └── _dispatching = false
```

### 13.3 레이아웃 드래그 이동

```
(드래그 완료 - mouseup)
    │
    ▼
LayoutEditController._onMouseUp
    ├── dragMoved === true?
    │   └── EditManager._suppressLayoutClick() 호출
    │       (window capture phase에 일회성 click 리스너 등록)
    ├── 최종 위치 계산
    ├── frame.left/top 설정
    └── EditManager._dispatchLayoutMove(frame, startLeft, startTop, frame.left, frame.top, false)
        ├── _dispatching = true
        ├── layoutMove 리스너 호출
        │   └── 외부 UI: undo 스택, 좌표 표시
        └── _dispatching = false

(또는 ESC 취소)
    │
    ▼
LayoutEditController._onKeyDown(ESC)
    ├── 원래 위치로 복원
    └── EditManager._dispatchLayoutMove(frame, originalLeft, originalTop, originalLeft, originalTop, true)
        └── layoutMove 리스너 호출 (canceled = true)
```

### 13.4 요소 삽입

```
(드래그 삽입 완료 - mouseup)
    │
    ▼
InsertController._onMouseUp
    └── _finishInsert(endX, endY)
        ├── _findTargetContainer(startX, startY, endX, endY)
        ├── 좌표 변환
        ├── _createElement(...)
        ├── _cleanup()
        └── EditManager._dispatchInsert(detail)
            ├── _suppressLayoutClick() 호출 (window capture click 리스너 등록)
            ├── _dispatching = true
            ├── insert 리스너 호출
            │   └── 외부 UI: 새 요소 정보 표시, undo 스택
            └── _dispatching = false

(이후 브라우저가 click 이벤트 발생)
    │
    ▼
window capture 리스너가 click 소비 (stopPropagation + preventDefault)
    └── LayoutSelectionController._onClick는 호출되지 않음 (선택 해제 방지)
```

---

## 14. 이벤트 요약 표

| 이벤트 | 카테고리 | payload 핵심 필드 | 발생 조건 |
|--------|---------|-------------------|-----------|
| `focusChange` | 텍스트 | `textFrame`, `controller`, `previousTextFrame?`, `previousController?` | 단락 포커스 이동 |
| `textChange` | 텍스트 | `textFrame`, `controller`, `footnoteId?`(각주) | 텍스트 내용 변경 |
| `styleChange` | 텍스트 | `textFrame`, `controller` | 유효 스타일 변경 |
| `selectionStart` | 텍스트 | `textFrame`, `controller` | 텍스트 선택 생성 (드래그 시작, 더블클릭, Ctrl+A, triple-click) |
| `selectionEnd` | 텍스트 | `textFrame`, `controller` | 텍스트 선택 확정/제거 (드래그 종료, 더블클릭, Ctrl+A, triple-click, ESC 해제) |
| `cursorMove` | 텍스트 | `textFrame`, `controller`, `footnoteId?`(각주) | 커서 위치 변경 (모든 KeyDown + 마지막 KeyUp) |
| `layoutSelectionChange` | 레이아웃 | `selectedLayouts`, `previousLayouts` | frame 선택 변경 |
| `layoutMove` | 레이아웃 | `layoutElement`, `previousLeft/Top`, `left/top`, `canceled`, `newContainer?`, `previousContainer?` | 드래그 이동 완료/취소 (reparent 모드 시 부모 정보 포함) |
| `layoutResize` | 레이아웃 | `layoutElement`, `previous*`, `left/top/width/height`, `canceled` | 리사이즈 완료/취소 |
| `layoutAdd` | 레이아웃 | `layoutAddDetail.element`, `layoutAddDetail.container`, `layoutAddDetail.source` | 레이아웃 요소 DOM 추가 (삽입/reparent) |
| `layoutRemove` | 레이아웃 | `layoutRemoveDetail.element`, `layoutRemoveDetail.previousContainer`, `layoutRemoveDetail.source` | 레이아웃 요소 DOM 제거 (reparent) |
| `insert` | 삽입 | `position`, `element`, `container`, `left/top/width/height`, `zIndex`, `canceled` | 요소 삽입 완료 |
| `insertCancel` | 삽입 | (없음) | 삽입 드래그 ESC 취소 |
| `insertPreview` | 삽입 | `insertPreviewDetail` (`InsertPreviewDetail \| null`) | 삽입 드래그 중 크기 변경 / 종료 |
| `modeChange` | 모드 전환 | `previousMode`, `mode` | textEditMode/layoutEditMode/insertMode 변경 |
| `framePropertyChange` | Frame 속성 | `framePropertyDetail.frame`, `framePropertyDetail.property`, `framePropertyDetail.oldValue`, `framePropertyDetail.newValue` | frame의 role/contentUid/groupMember/priority/zIndex/visible/lock 변경 |
| `contextMenu` | 컨텍스트 메뉴 | `contextMenuDetail.element`, `contextMenuDetail.mouseX`, `contextMenuDetail.mouseY`, `contextMenuDetail.selectedLayouts` | frame/document 우클릭 (선택 룰 적용 후) |
| `placeGunChange` | Place Gun | `placeGunDetail.items`, `placeGunDetail.paused` | Place Gun 장전/비우기/삭제/재정렬/일시정지/소비 |
| `placeGunBefore` | Place Gun | `placeGunBeforeDetail.item`, `placeGunBeforeDetail.frame` | Place Gun 항목 주입 직전 (클릭 배치 시작) |
| `placeGunAfter` | Place Gun | `placeGunAfterDetail.item`, `placeGunAfterDetail.frame`, `placeGunAfterDetail.success` | Place Gun 항목 주입 완료 직후 |
| `cellSelectionChange` | 셀 블록 | `cellSelectionDetail.selection`, `cellSelectionDetail.selectedCells`, `cellSelectionDetail.source` | 셀 블록(F5/F7/F8) 선택 변경 |
| `imageMove` | 이미지 편집 | `imageDetail.image`, `imageDetail.previousX/Y`, `imageDetail.x/y`, `imageDetail.canceled` | 이미지 드래그 완료/ESC 취소 |
| `imageResize` | 이미지 편집 | `imageDetail.image`, `imageDetail.previousWidth/Height`, `imageDetail.width/height` | 이미지 휠 크기 조절 |
| `imagePropertyChange` | 이미지 편집 | `imagePropertyDetail.image`, `imagePropertyDetail.property`, `imagePropertyDetail.oldValue`, `imagePropertyDetail.newValue`, `imagePropertyDetail.source` | 이미지 x/y/width/height/objectFit 개별 변경 |
| `threadChange` | 스레드 편집 | `threadChangeDetail.kind`, `threadChangeDetail.storyId`, `threadChangeDetail.textFrameIds`, `threadChangeDetail.sourceId`, `threadChangeDetail.targetId`, `threadChangeDetail.reason` | 스레드 link/unlink/split 완료 또는 reject |

---

## 15. 핵심 파일

| 파일 | 역할 |
|------|------|
| `src/edit/edit-manager.ts` | `EditManager`: 이벤트 시스템, `addEventListener`/`removeEventListener`, `_dispatch*` 디스패처, `_dispatching` 재진입 보호, `_suppressLayoutClick` 편집 액션(삽입/취소/드래그/리사이즈/Place Gun) 후 window capture 클릭 소비, `_clickConsumeHandler`/`_clickConsumeTimer`, `modeChange` 이벤트 발생 (`_dispatchModeChange` 호출), `_modeChangeSuppressed` 중간 상태 이벤트 억제. 스레드 편집 연산(`linkTextFrames`/`unlinkTextFrame`/`splitThread`/`getThreadState`)과 `threadChange` 이벤트 발생(`_dispatchThreadChange`) |
| `src/edit/text-edit-controller.ts` | `TextEditController`: 텍스트 편집 이벤트 발생 (`_notifyTextChange`, `_notifyStyleChange`, `_notifySelectionStart`, `_notifySelectionEnd`, `_notifyCursorMove`, `_requestFocus`, `_releaseFocus`), `getOffsetFromPoint` 좌표→오프셋 변환 |
| `src/edit/layout-edit-controller.ts` | `LayoutEditController`: `layoutMove`, `layoutResize` 이벤트 발생 (`_dispatchLayoutMove`, `_dispatchLayoutResize` 호출), `layoutAdd`/`layoutRemove` 이벤트 발생 (reparent 시 `_dispatchLayoutAdd`/`_dispatchLayoutRemove` 호출, Alt+드래그 복제 시 `_dispatchLayoutAdd({ source: 'insert' })` 호출), `_suppressLayoutClick` 호출 (드래그/리사이즈 완료 후 클릭 억제) |
| `src/edit/layout-selection-controller.ts` | `LayoutSelectionController`: `layoutSelectionChange` 간접 발생 (`selectLayout`/`selectLayoutExclusive` 호출). 컨텍스트 메뉴 우클릭 시 `selectLayoutExclusive`로 원자적 단일 선택. 편집 액션(삽입/취소/드래그/리사이즈/Place Gun) 후 click은 `_suppressLayoutClick`의 window capture 리스너가 먼저 소비하여 `_onClick`이 호출되지 않음. 더블클릭 시 텍스트 편집 모드 전환 + 포커스 부여 (`_onDblClick`) |
| `src/edit/insert-controller.ts` | `InsertController`: `insert`, `insertCancel` 이벤트 발생 (`_dispatchInsert`, `_dispatchInsertCancel` 호출), `layoutAdd` 이벤트 발생 (`_dispatchLayoutAdd` 호출) |
| `src/edit/image-edit-controller.ts` | `ImageEditController`: 이미지 드래그 이동·휠 리사이즈·속성 변경 처리 — `imageMove`/`imageResize` 커밋 이벤트와 `imagePropertyChange` 이벤트 발생 (`EditManager._dispatchImageMove`/`_dispatchImageResize`/`_dispatchImagePropertyChange` 경유) |
| `src/edit/place-gun-controller.ts` | `PlaceGunController`: Place Gun 클릭 배치 처리, `_consumePlaceGunItem` 호출로 항목 소비 → `placeGunChange` 간접 발생. 새 요소를 생성하지 않고 기존 textFrame/image에 데이터 주입하므로 `layoutAdd` 이벤트는 발생하지 않음 |
| `src/types/edit/insert.type.ts` | `InsertEventDetail`, `InsertPreviewDetail` 타입 정의 (`insert`/`insertPreview` 이벤트 payload) |
| `src/types/edit/layout.type.ts` | `LayoutEditModeConfig`, `LayoutAddEventDetail`, `LayoutRemoveEventDetail`, `EditModeState`, `FramePropertyChangeEventDetail`, `ContextMenuEventDetail`, `ImagePropertyChangeEventDetail` 타입 정의 |
| `src/types/edit/place-gun.type.ts` | `PlaceGunItem`, `PlaceGunChangeEventDetail`, `PlaceGunBeforeEventDetail`, `PlaceGunAfterEventDetail` 타입 정의 (`placeGunChange`/`placeGunBefore`/`placeGunAfter` 이벤트 payload) |
| `src/edit/edit-manager.ts` (타입) | `ImageMoveResizeEventDetail` (`imageMove`/`imageResize` payload) 타입 정의 |
| `src/components/layout/frame.element.ts` | `LayoutFrameElement`: `role`, `contentUid`, `groupMember`, `priority`, `zIndex`, `visible`, `lock` setter에서 `framePropertyChange` 이벤트 발생 |
| `src/edit/layout-selection-controller.ts` | `LayoutSelectionController`: `contextmenu` 이벤트 리스너 등록 (capture phase), 선택 룰 적용 후 `_dispatchContextMenu` 호출 → `contextMenu` 이벤트 발생 |
| `src/components/layout/text-frame.element.ts` | `LayoutTextFrameElement`: `render()` 완료 후 `render-complete` CustomEvent 디스패치 (항상), 오버플로우 시 `render-error` CustomEvent 디스패치. `EditManager` 이벤트 시스템과 독립적 |
| `src/types/layout/render-complete-event.type.ts` | `RenderCompleteEventDetail` 타입 정의 (`render-complete` 이벤트 payload) |

---

## 16. 주의사항

- **재진입 금지**: 리스너 내에서 `EditManager` 상태를 변경하여 동일한 이벤트를 다시 발생시키려 하면 무시된다 (`_dispatching` 가드). 다른 타입의 이벤트도 동일 플래그를 공유하므로, 리스너 내에서 다른 이벤트를 발생시키는 것도 차단된다.
- **예외 격리**: 리스너에서 예외가 발생해도 `console.error`로만 출력되고 다른 리스너나 `EditManager` 상태에는 영향을 주지 않는다.
- **`textFrame`/`controller`의 `null` 처리**: 레이아웃/삽입 이벤트에서 `textFrame`와 `controller`는 `null`이다. `focusChange`의 blur/unregister 경로에서도 `controller`는 `null`이다. 외부 UI는 `event.type`과 `event.controller === null`을 확인하여 필드 접근 여부를 결정해야 한다.
- **`selectedLayouts`는 복사본**: `layoutSelectionChange`의 `selectedLayouts`는 `[...this._selectedLayouts]`로 새 배열이므로, 리스너에서 직접 수정해도 내부 상태에 영향을 주지 않는다.
- **`cursorMove` 발생 패턴**: 키보드 연속 입력 중에는 모든 KeyDown마다 `cursorMove`가 발생하며, 마지막 KeyUp에서도 발생한다. 외부 UI 커서 위치 표시기가 화살표 키 연속 입력 중에도 갱신된다.
- **`layoutMove`/`layoutResize` 발생 조건**: 3px 이하의 이동(클릭으로 간주)에서는 발생하지 않는다. `FrameDragState.dragMoved`/`FrameResizeState.moved`가 `true`일 때만 발생한다.
- **`insert` 발생 조건**: 드래그 거리 3px 이상, width/height 1 이상일 때만 발생한다. 임계값 미만이면 `_cleanup()` 후 return하여 이벤트가 발생하지 않는다.
- **`_suppressLayoutClick` 일회성**: 편집 액션(삽입/취소/드래그/리사이즈/Place Gun) 직후의 첫 번째 클릭만 억제된다. window capture 리스너가 click 소비 후 즉시 제거되며, click이 발생하지 않으면 350ms 타임아웃으로 자동 제거된다. 이후 클릭은 정상적으로 처리된다.
- **리스너 등록 순서**: 동일 `type`에 여러 리스너를 등록하면 등록 순서대로 호출된다 (`Set`의 삽입 순서 보장).
- **리스너 제거 시점**: 리스너를 제거하면 현재 디스패치 중인 `Set`에서도 즉시 제외되지만, 이미 실행 중인 리스너는 완료된다.
- **`modeChange` 중간 상태 억제**: 모드 setter가 내부적으로 다른 모드 setter를 호출할 때 `_modeChangeSuppressed` 플래그로 중간 상태의 이벤트가 억제된다. 최종적으로 모드가 확정된 후 한 번만 `modeChange` 이벤트가 발생한다. 예: `textEditMode = true` 호출 시 내부적으로 `layoutEditMode = false`와 `insertMode = null`이 호출되지만, `modeChange` 이벤트는 최종적으로 `textEditMode = true`가 확정된 후 한 번만 발생한다.
- **`modeChange` 동일 상태 no-op**: setter가 현재 값과 동일한 값을 받으면 `_dispatchModeChange`를 호출하지 않아 `modeChange` 이벤트가 발생하지 않는다.
- **`framePropertyChange` 값 동일 시 미발생**: `role`, `contentUid`, `priority`, `zIndex`, `visible`, `lock` setter는 값이 동일하면 이벤트를 발생시키지 않는다. `groupMember` setter는 배열 내용이 동일하면 이벤트를 발생시키지 않는다. `zIndex` setter는 `role`이 `'ad'`/`'header'`이면 setter 자체가 무시되어 이벤트도 발생하지 않는다. `attributeChangedCallback`을 통한 DOM 속성 변경에서는 이벤트가 발생하지 않는다 (setter를 통해서만 발생).
- **요소 자체 CustomEvent와의 독립성**: `LayoutTextFrameElement`가 디스패치하는 `render-error`/`render-complete` CustomEvent는 `EditManager` 이벤트 시스템과 독립적이다. 이 이벤트들은 `EditManager.addEventListener`가 아닌 요소의 `addEventListener`로 수신해야 하며, `EditManager`의 `_dispatching` 재진입 가드의 적용을 받지 않는다. `render-complete`는 `render()` 완료 후 항상 디스패치되므로, 리스너 내에서 `EditManager` 이벤트를 발생시켜도 정상적으로 처리된다.

---

## 17. 사용 예시

### 17.1 텍스트 편집 UI 연동

```typescript
const manager = layoutDocEl.editManager;

// 포커스 이동 → 스타일 패널 갱신
manager.addEventListener('focusChange', (event) => {
  if (event.previousTextFrame) {
    console.log('포커스 이동:', event.previousTextFrame.id, '→', event.textFrame.id);
  } else {
    console.log('최초 포커스:', event.textFrame.id);
  }
  updateStylePanel(manager.currentStyle);
  updateCursorInfo(manager.cursorOffset);
});

// 텍스트 변경 → undo 스택
manager.addEventListener('textChange', (event) => {
  pushUndoStack(event.textFrame, event.controller.cursorOffset);
});

// 커서 이동 → 줄/열 표시
manager.addEventListener('cursorMove', (event) => {
  updateCursorInfo(event.controller.cursorOffset);
});
```

### 17.2 레이아웃 편집 UI 연동

```typescript
// 드래그 이동 완료 → undo 스택
manager.addEventListener('layoutMove', (event) => {
  if (event.canceled) {
    console.log('이동 취소, 복원 위치:', event.left, event.top);
  } else {
    pushUndoStack({
      type: 'move',
      element: event.layoutElement,
      from: { left: event.previousLeft, top: event.previousTop },
      to: { left: event.left, top: event.top },
    });
  }
});

// 리사이즈 완료 → undo 스택
manager.addEventListener('layoutResize', (event) => {
  if (!event.canceled) {
    pushUndoStack({
      type: 'resize',
      element: event.layoutElement,
      from: { left: event.previousLeft, top: event.previousTop, width: event.previousWidth, height: event.previousHeight },
      to: { left: event.left, top: event.top, width: event.width, height: event.height },
    });
  }
});
```

### 17.3 삽입 모드 UI 연동

```typescript
// 삽입 완료 → 새 요소 정보 표시 + undo 스택
manager.addEventListener('insert', (event) => {
  console.log('삽입:', event.type, event.position, event.element, event.container);
  pushUndoStack({
    type: 'insert',
    element: event.element,
    container: event.container,
    left: event.left,
    top: event.top,
    width: event.width,
    height: event.height,
  });
});

// 삽입 취소 → 상태 표시
manager.addEventListener('insertCancel', () => {
  console.log('삽입 취소');
  resetInsertToolState();
});
```

### 17.4 React 통합

```tsx
import { useEditManager } from 'layout-element/react';

function EditorPanel() {
  const { focusedTextFrame, currentStyle, selectedLayouts } = useEditManager({
    onFocusChange: (event) => {
      // focusChange 처리
    },
    onTextChange: (event) => {
      // textChange 처리
    },
    onLayoutSelectionChange: (event) => {
      // layoutSelectionChange 처리
    },
    onLayoutMove: (event) => {
      // layoutMove 처리
    },
    onInsert: (event) => {
      // insert 처리
    },
  });

  return (
    // ...
  );
}
```

`useEditManager` 훅은 마운트 시 리스너를 등록하고 언마운트 시 해제한다. 자세한 훅 API는 `EDITING_TEXT.md`와 `EDITING_LAYOUT.md`를 참조한다.

### 17.5 모드 전환 UI 연동

```typescript
const manager = layoutDocEl.editManager;

manager.addEventListener('modeChange', (event) => {
  const { previousMode, mode } = event;
  console.log('모드 전환:');
  console.log('  이전:', previousMode);
  console.log('  이후:', mode);

  // 툴바 버튼 활성 상태 갱신
  updateToolbar({
    textEditMode: mode.textEditMode,
    layoutEditMode: mode.layoutEditMode,
    layoutEditType: mode.layoutEditType,
    insertMode: mode.insertMode,
  });

  // 모드별 UI 패널 표시/숨김
  if (mode.textEditMode) {
    showTextEditingPanel();
  } else if (mode.layoutEditMode) {
    showLayoutEditingPanel();
  } else if (mode.insertMode) {
    showInsertPanel();
  } else {
    showReadOnlyPanel();
  }
});
```

### 17.6 Frame 속성 변경 UI 연동

```typescript
const manager = layoutDocEl.editManager;

manager.addEventListener('framePropertyChange', (event) => {
  const { frame, property, oldValue, newValue } = event.framePropertyDetail!;

  switch (property) {
    case 'role':
      console.log(`Frame ${frame.id} role: ${oldValue} → ${newValue}`);
      updateFrameRolePanel(frame, newValue as FrameRole);
      break;
    case 'groupMember':
      console.log(`Frame ${frame.id} groupMember: [${(oldValue as string[]).join(', ')}] → [${(newValue as string[]).join(', ')}]`);
      updateGroupMemberPanel(frame, newValue as string[]);
      break;
    case 'priority':
      console.log(`Frame ${frame.id} priority: ${oldValue} → ${newValue}`);
      updatePriorityPanel(frame, newValue as number);
      break;
  }
});
```
---

## 18. 스레드 변경 이벤트 (`threadChange`)

스레드 편집 연산(`EditManager.linkTextFrames`/`unlinkTextFrame`/`splitThread`)이
완료되거나 거절될 때 발생한다. 호스트는 이 이벤트 하나로 undo 스냅샷(스냅샷
`pageData`에 `stories` 포함)을 갱신하고 포트·연결선·오버셋 표시를 재계산한다.

### 18.1 `threadChange`

```typescript
manager.addEventListener('threadChange', (event) => {
  const detail = event.threadChangeDetail!;
  if (detail.kind === 'reject') {
    showToast(`스레드 연결 불가: ${detail.reason}`);
    return;
  }
  // kind: 'link' | 'unlink' | 'split'
  console.log(detail.storyId, detail.textFrameIds);
});
```

| 필드 | 타입 | 설명 |
|------|------|------|
| `type` | `'threadChange'` | 이벤트 타입 |
| `threadChangeDetail.kind` | `'link' \| 'unlink' \| 'split' \| 'reject'` | 변경 종류 |
| `threadChangeDetail.storyId` | `string \| undefined` | 변경/생성된 스토리 id. `reject`면 undefined |
| `threadChangeDetail.textFrameIds` | `string[] \| undefined` | 변경 후 체인 (link/unlink: 주 스토리, split: **하류** 스토리) |
| `threadChangeDetail.sourceId` | `string \| undefined` | 연산 출발 프레임 문단 id |
| `threadChangeDetail.targetId` | `string \| undefined` | 연산 대상 프레임 문단 id |
| `threadChangeDetail.reason` | `string \| undefined` | 거절 사유 (`self`/`target-threaded`/`same-story`/`target-has-content`/`locked`/`invalid`/`not-found`) |

**거절(`reject`)은 데이터 변경이 없다** — 텍스트/스토리 배열 불변. 호스트 undo
리스너는 `kind === 'reject'`를 무시해야 한다 (불필요한 스냅샷 방지).

**재진입 보호**: 다른 이벤트 디스패치 중에는 `threadChange`가 발생하지 않는다
(`_dispatching` 플래그). **연산은 동기**이며, 성공 시 데이터 커밋(`stories`
setter) → 체인 재배치 → DOM 동기화 → 방출 프레임 초기화 → 이벤트 순으로 완료된다
(`TEXT_ENGINE.md` §28.7).

**관련 타입**: `ThreadChangeEventDetail`, `ThreadChangeKind`, `ThreadRejectReason`,
`ThreadTarget`, `ThreadFrameState` (`src/types/edit/thread-change.type.ts`).

---

## 19. lockupChange

lockup 구조 변경(생성/해제/reparent/position)이 **문서 데이터 1회 커밋**을 마친 뒤
1회 발생한다. 재진입 가드(`_dispatching`)를 준수하며, 검증 실패/무변경 명령은
이벤트를 발생시키지 않는다.

| 필드 | 타입 | 설명 |
|---|---|---|
| `operation` | `'create' \| 'update' \| 'delete'` | 변경 종류 |
| `uid` | `string` | lockup id |
| `parentId` | `string` | 변경 후 부모 id |
| `memberIds` | `string[]` | 변경 후 멤버 (부모 children 순서) |
| `previousMemberIds?` | `string[]` | 변경 전 멤버 (update/delete) |
| `previousParentId?` | `string` | 변경 전 부모 (update) |

### 19.1 발생 규칙

- `createLockup` → `operation:'create'`, `previous*` 없음.
- `disbandLockup` → `operation:'delete'`, `parentId`/`memberIds`는 해제 직전 값.
- `reparentLockup`/`convertLockupPosition` → `operation:'update'`.
  `previousParentId`/`previousMemberIds`로 이전 상태를 전달한다.
- 이벤트는 문서 커밋(`host.data = next`) **이후** 1회. 커밋 전 이벤트나
  멤버별 이벤트(N회)는 금지(I5).
- `operation:'update'`는 reparent와 position 변환을 모두 포함한다 — 호스트는
  `previous*`로 차이를 판별한다.

### 19.2 호스트 undo 계약

호스트는 `layoutMove`/`layoutAdd`/`layoutRemove`와 동일한 rAF 병합·JSON dedupe
경로로 1 undo 스텝을 만든다. payload는 `event.lockupDetail`에 담긴다.
`memberIds`의 정규 순서(부모 `children` 순서)가 dedupe 안정성의 전제다.
`lockupChange`/`zOrderChange` 리스너가 스냅샷을 push하므로 명령 핸들러에서
이중 push하지 않는다.

```jsonc
// create
{ "operation": "create", "uid": "lockup-…", "parentId": "page-1",
  "memberIds": ["frame-a", "frame-b"] }

// reparent (update)
{ "operation": "update", "uid": "lockup-…", "parentId": "page-2",
  "memberIds": ["frame-a", "frame-b"],
  "previousParentId": "page-1", "previousMemberIds": ["frame-a", "frame-b"] }
```

---

## 20. zOrderChange

프레임 겹침 순서(z-order) 변경이 **문서 데이터 1회 커밋**을 마친 뒤 1회 발생한다.
발행 주체는 `EditManager.reorderSelectedLayouts`(사용자 방향 명령),
`EditManager.reorderLayoutsToPosition`(같은 부모 z 재정렬, 트리 DnD),
`applyCrossPageSpan`(걸침 descriptor 전환 + z 정합) 그리고 저수준
`normalizeSpanZ`(커밋된 descriptor의 z만 정합)이며, 검증 no-op/대상 없음은
이벤트를 발생시키지 않는다.

| 필드 | 타입 | 설명 |
|---|---|---|
| `order` | `ZIndexOrder` | `'bring-to-front' \| 'bring-forward' \| 'send-backward' \| 'send-to-back' \| 'reposition' \| 'normalize'` |
| `trigger` | `'command' \| 'span-transition'` | 사용자 reorder 명령 / 걸침 생성·확장 정합 |
| `changes` | `ZOrderChangeGroup[]` | 부모(또는 걸침 스코프)별 변경 그룹 |
| `unchanged` | `boolean` | 검증 결과 변경 없음 (현재 발행 경로에서는 항상 `false`) |

`ZOrderChangeGroup`:

| 필드 | 타입 | 설명 |
|---|---|---|
| `parentId` | `string` | 대상의 부모 컨테이너 id (페이지 또는 프레임) |
| `memberIds` | `string[]` | z가 변경된 프레임 id (이동 대상 + 스왑된 형제) |
| `involvedPageNumbers` | `number[]` | 관여 면 번호 — 걸침 프레임이 포함된 그룹만 채움 |
| `zBefore` | `Record<string, number>` | memberId → 변경 전 declared zIndex |
| `zAfter` | `Record<string, number>` | memberId → 변경 후 declared zIndex |

### 20.1 발생 규칙

- `reorderSelectedLayouts` → `trigger:'command'`, 커밋 이후 1회.
- `reorderLayoutsToPosition(frameIds, parentId, anchor)` → `trigger:'command'`,
  `order:'reposition'` — 같은 부모 z 재정렬(트리 DnD). `changes`는 `parentId` 1개
  그룹이며, `memberIds`는 z가 변경된 프레임 전체(이동 대상 + shift된 형제)다.
  **no-op**(현재 위치와 동일 삽입 — 빌더가 빈 `zBefore`/`zAfter` 반환)·검증 실패는
  문서·이벤트 모두 무변경이며 메서드가 `false`를 반환한다.
- `normalizeZOrder(parentId?)` → `trigger:'command'`, `order:'normalize'` —
  z 단편화 정리(명시 유지보수 커맨드). `changes`는 컨테이너별 그룹이며
  `memberIds`는 z가 다시 쓰인 프레임 전체다. lock/role 예약/예약 z 프레임은
  고정 앵커로 z가 바뀌지 않는다. 변경이 없으면 무커밋·무이벤트(`false`).
- `applyCrossPageSpan(frameIds, partial, options)` → `trigger:'span-transition'`,
  `order:'bring-to-front'` — descriptor 조립과 z 배치를 1회 커밋·1회 발행으로
  흡수한다(걸침 생성/확장). `placement:'preserve'`면 z 배치 없이 descriptor만
  커밋한다.
- `normalizeSpanZ(frameId | frameIds)` — descriptor가 이미 커밋된 상태에서 z만
  정합하는 저수준 진입점. 축소/해제·문서 로드·undo 복원 경로에서는 호출하지 않는다.
- 프레임별 setter 루프(N 이벤트/N 레이아웃)는 금지(I5). 정책 계산·클램프·제외
  필터는 `buildZOrderDocument`(`src/engine/z-order.ts`)가 단일 소유한다.

### 20.2 호스트 undo 계약

호스트는 `layoutMove`/`layoutAdd`/`layoutRemove`/`lockupChange`와 동일한 rAF
병합·JSON dedupe 경로로 1 undo 스텝을 만든다. payload는 `event.zOrderDetail`에
담긴다. `zOrderChange` 리스너가 스냅샷을 push하므로 명령 핸들러에서 이중
push하지 않는다 — 걸침 descriptor 변경과 z 배치가 같은 스냅샷에 포함된다.

```jsonc
{
  "order": "bring-forward",
  "trigger": "command",
  "changes": [{
    "parentId": "page-1",
    "memberIds": ["frame-a", "frame-b"],
    "involvedPageNumbers": [],
    "zBefore": { "frame-a": 3, "frame-b": 5 },
    "zAfter": { "frame-a": 5, "frame-b": 3 }
  }],
  "unchanged": false
}
```

---

## 21. alignChange · alignKeyObjectChange

객체 정렬·분배 완료 후 문서 반영(1회 커밋 또는 Fast Live 적용)을 마친 뒤 1회 발생한다.
발행 주체는 `EditManager._executeAlign`(→ `_dispatchAlignChange`)이며, no-op/거부는 이벤트를
발생시키지 않는다.

### 21.1 `alignChange`

payload는 `event.alignDetail: AlignChangeEventDetail`에 담긴다.

| 필드 | 타입 | 설명 |
|---|---|---|
| `operation` | `'align' \| 'distribute'` | 실행 연산 |
| `kind` | `AlignKind \| DistributeKind` | 맞춤/분배 종류 |
| `reference` | `AlignReference` | 실효 기준 |
| `keyObjectId` | `string \| undefined` | Key Object 유닛 id |
| `spacingMm` | `number \| undefined` | 고정 간격(mm) |
| `changes` | `AlignFrameChangeItem[]` | 변경 프레임 목록 |
| `unchanged` | `boolean` | 변경 없음(현재 발행 경로에서는 항상 `false`) |

`AlignFrameChangeItem`:

| 필드 | 타입 | 설명 |
|---|---|---|
| `frameId` | `string` | 변경 프레임 id |
| `parentId` | `string` | 변경 후 부모 컨테이너 id |
| `previousPageId` | `string \| undefined` | 재부모 시 이전 면 id |
| `pageId` | `string \| undefined` | 변경 후 면 id |
| `previousLeft`/`previousTop` | `number` | 변경 전 좌표 (mm 또는 컬럼/라인) |
| `left`/`top` | `number` | 변경 후 좌표 |

### 21.2 발생 규칙

- Fast Live Path / Full Commit Path 모두 **정확히 1회** 발행(1-Undo 스텝). 프레임별 setter 루프로
  N 이벤트를 만들지 않는다(`layoutMove` N발화 방지와 동일 원칙).
- no-op(델타 ≤ 1e-4, 재부모·재인코딩 없음)·가드 거부·대상 없음은 이벤트 미발행 + 메서드 `false` 반환.
- 호스트는 `zOrderChange`/`lockupChange`와 동일한 rAF 병합·JSON dedupe 경로로 1 undo 스텝을 만든다.
  `LayoutEditor`는 `alignChange` 수신 시 `handleMutation`(1회) + `recomputeSelectionFrameStyle` +
  `setAlignRevision`으로 리본 수치·capability를 동기화한다.

### 21.3 `alignKeyObjectChange`

Key Object 지정/해제 시 발생한다. payload는 `event.alignKeyObjectId: string | null`.
`LayoutEditor`는 이 이벤트로 `setAlignRevision`을 올려 리본 기준 콤보·주요 오브젝트 상태를 즉시 갱신한다.

## documentMutation (문서 전역 커밋 — 장문 기능)

`EditManager._commitDocumentMutation`(각주·미주·목차·색인·상호 참조·앵커 명령)이
`host.data` 재주입으로 전체 문서를 1회 커밋(1 Undo 스냅샷)할 때 발행한다.
페이로드는 `{ type: 'documentMutation' }`이고 취소 불가(`canceled` 개념 없음).
호스트는 `textChange` debounce가 대기 중이면 먼저 flush한 뒤 이 이벤트로
동기화한다(`layout-editor.tsx` handleMutation).

## 각주/미주 영역 우클릭 (본문으로 이동 컨텍스트 메뉴)

`<x-layout-text-frame>`·`<x-layout-table>`의 각주 밴드와 **미주 스토리** 우클릭은
일반 프레임 컨텍스트 메뉴를 그대로 열고, `contextMenu` 이벤트 detail에 `footnoteId`를
추가한다(미주 id도 같은 필드에 담긴다). `LayoutSelectionController._onContextMenu`가
노트 id를 해석한다: 텍스트프레임 각주 밴드는 `pointer-events: none`(표시 전용)이므로
**엔진 기하 포함 판정(`resolveNoteBandFromEvent`)**, 미주 스토리는 **클릭 지점
히트테스트(`resolveEndnoteIdAtPoint` → `resolveEndnoteIdAtStoryOffset`)**,
표 각주 밴드는 composed path의 `data-table-footnote-area`로 판정한다.
호스트(`use-editor-context-menu`)는 `footnoteId`가 있으면 메뉴 상단에
**"본문으로 이동"** 항목을 추가하고, 선택 시 `EditManager.focusNoteReferenceInBody(noteId)`로
본문의 해당 각주/미주 마커로 포커스를 옮긴다. 대상이 화면 밖이면 `scrollIntoView`
(`block: 'nearest'`)로 함께 스크롤해 노출한다.

## 각주 밴드 포인터 진입 (싱글클릭·더블클릭)

`textEditMode`에서 각주 밴드 싱글클릭은 **인컨텍스트 편집**으로 진입한다:
`EditManager.focusNote(footnoteId, noteOffset, hostElement)`이 note 세션(`NoteTextController` —
투명 textarea+커서 오버레이)을 열어 본문을 직접 편집한다. `focusNote`는 비-텍스트편집 모드에서도
`textEditMode = true`를 자동 활성화한다(`focusTextFrame` 계약 미러 — 호스트 툴바가
`modeChange`를 따라 텍스트 편집 모드로 동기화된다).

비-`textEditMode`에서는 **싱글클릭은 무반응**(이벤트 발행 없음)이고,
**더블클릭이 본문 텍스트프레임 비편집 더블클릭과 동일하게 편집 모드로 진입**한다
(`focusNote` + 클릭 지점 캐럿 — 단어 선택 없음). 편집 모드의 더블클릭은 기존대로
단어 선택을 수행한다. 커밋 DOM의 커서 오버레이 색상은 **삽입점 유효 스타일의 색을
따른다**(본문 커서 `currentColor` 규약의 note 경로 — 커밋 DOM이 프레임 shadow root
직속이라 CSS 상속이 노트 런의 색을 반영하지 못해 `resolveCssColorName`으로 명시 적용;
캐럿 이동·커밋마다 재판정).

## noteFocusChange (각주 본문 편집 포커스)

`EditManager.focusNote`/`blurNote`가 발행한다. payload는
`event.noteFocusDetail: { footnoteId: string | null }` — `null`이면 블러.
각주 본문 인컨텍스트 편집 표면(`NoteTextController` — 투명 textarea+커서
오버레이)의 수명과 동기화된다. 본문 텍스트 편집 포커스(`_requestFocus` →
`focusChange`)와 **상호 배타**다 — 포커스 진입 쪽이 상대를 먼저 해제한다.

**상태** — `EditManager.focusedNote = { footnoteId, noteOffset, selection }`.
`noteOffset`은 note 본문 논리 오프셋 단일 축이고 `selection`은 textarea 선택
(논리, 접히면 `null`)이다. 표시 오프셋과의 환산은 2층으로: 엔진 체인 로컬
(`getFootnotePrefix` + `footnoteDisplayOffsetToNoteOffset` + 블록
`sourceOffsetBase` — 프레임 내 이월), 프레임 간 누적 정렬은 체인 베이스
(`getFootnoteChainDisplayBase`). 커밋 경로는
`setNoteBodyText`(spliceNoteContent + updateFootnoteContent, 1 Undo) 단일 경로
이고, 서식 적용은 `applyTextStyle`/`applyCharacterStyleName`의 note 분기
(`_applyNoteInlineStyle`/`applyNoteCharacterStyleName`)로 라우팅된다.

**pending style (커서 상태의 이후 입력 서식)** — note 표면은 body 경로와 동일한
pending 기계정비를 노트 분기로 라우팅한다: `setPendingNextStyle`/`pendingNextStyle`/
`pendingBaseStyle`/`adjustPendingMetric`/`togglePendingInlineStyle`과
`applyTextStyle`의 커서 상태 적용(선택 없음 → pending 시드·이후 입력에 적용) 및
노트 textarea 단축키(B/I/U/X/O 토글·크기/자간/장평/공백비율 증감 — body 키 계약
동일). pending은 커밋(`setNoteBodyText`) 삽입 런에 그대로 적용되며 연속 타이핑에
유지된다. 해제 계약도 body와 동일: 사용자 커서 이동·selection 형성 시 해제
(커밋 직후의 selectionchange 에코는 타이핑으로, 마운트·재호스트 동기화가 textarea에
쓴 caret의 selectionchange 에코는 네비게이션으로 판정해 유지 — 재호스트로도
연속 타이핑 pending은 소실되지 않는다), 포커스 종료 시 해제.
표면(리본) 반영은 `styleChange` — `_dispatch`가 note 커밋 DOM 컨트롤러 없이도
`event.style`(노트 삽입점 유효 스타일 + 런 오버라이드)·`event.pendingStyle`을
채운다(호스트는 body와 동일 채택 계약 — `use-editor-selection-style`).

**체인 순서·머터리얼라이즈** — 노트 커버리지 나열(`_resolveNoteChainEntries`)은
DOM 문서 순서가 아니라 **노트 토큰 스토리의 `textFrameIds` 순서**(표시 흐름)를 따른다.
thread 체인은 임의 순서로 연결 가능하므로 문서 순서 가정은 이월 노트의 구간 해석을
뒤집는다. 커버리지(호스팅 대상)는 마운트 프레임만이다 — 커서의 소유 구간이
parked(미마운트) 프레임이면 매니저가 호스트 `ensureTextFrameMounted` 계약
(`_materializeTextFrame`)으로 그 프레임을 마운트하고 세션이 재판정에서 해당
프레임으로 재호스트한다. parked 프레임의 엔진은 유지되므로(park 엔진 보존 계약) 체인
문자 수 집계는 parked 프레임을 포함한다 — 표시 오프셋 산출의 참이다. 오버셋 꼬리
(전체 표시 컨텐츠 밖 커서)는 소유 프레임이 없어 정의된 커버리지 상실 동작을 유지한다.

**세션 소유권** — 편집 세션(커밋 DOM)은 매니저 단일 소유
(`noteEditSession`): 블록 클릭 경로가 `focusNote(footnoteId, noteOffset,
hostElement)`로 세션을 열면 컨트롤러가 커서의 소유 커버리지(분할 이월 블록)
변경 시 textarea/커서를 다른 프레임 shadow root로 **재호스트**한다 — 재호스트는
textarea 값·선택을 보존한다(selection 시작이 다른 커버리지로 넘어가는 역방향
교차 확장 선택도 경계에서 소실되지 않는다). 요소는
렌더 파이프라인에서 `noteEditSession.hostFrame === this`일 때만 세션 기하
동기(resync)를 위임한다. `focusNote`(hostElement 없음)는 상태만 갱신한다.
