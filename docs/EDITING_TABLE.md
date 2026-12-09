# layout-element 표(table) 편집 상세 명세



> 작성 기준: `src/components/layout/table.element.ts`, `src/components/layout/tr.element.ts`, `src/components/layout/td.element.ts`, `src/edit/table-keyboard-controller.ts`, `src/edit/table-structure-editor.ts`, `src/edit/layout-selection-controller.ts`, `src/edit/layout-edit-controller.ts`, `src/components/layout/frame.element.ts`, `src/components/layout/page.element.ts`, `src/engine/table-grid-resolver.ts`, `src/engine/border-store.ts`, `src/types/layout/table.type.ts`, `src/types/edit/table-selection.type.ts`, `src/constants/defaults.ts`
>
> 본 문서는 `layout-element` 라이브러리의 표(table) 요소 렌더링, 셀 블록 선택, 마우스 리사이즈, 키보드 단축키, 구조 편집(병합/삽입/삭제), 이벤트 충돌 처리, 구현 제약사항을 상세히 기술한다.
>
> **관련 문서**:
> - **`EDITING_LAYOUT.md`**: 레이아웃 편집 모드(`LayoutEditController`, `LayoutSelectionController`) 상세 명세
> - **`EDITING_EVENTS.md`**: `EditManager` 이벤트 상세 명세
> - **`EDITING_TEXT.md`**: 텍스트 편집 모드 상세 명세

---

## 1. 개요 (Overview)

표(table)는 신문 레이아웃에서 데이터를 행렬 형태로 배치하는 요소이다. CSS grid로는 처리할 수 없는 mm 단위 정밀 좌표, colspan/rowspan 병합, 테이블 면(face) 기반 보더 관리, 후처리(post-processing) 데이터 export를 지원한다.

표는 독립된 레이아웃 요소가 아니라 `<x-layout-frame>`의 content type이다. frame가 표의 위치/크기/배경/외곽 테두리를 정의하고, `<x-layout-table>`은 frame 내부 영역을 행×열 그리드로 분할하여 셀을 배치한다.

### 1.1 요소 계층

```
<x-layout-frame contentType="table">
    <x-layout-table>               ← 그리드 컨테이너, border 면 렌더링, resize handle, selection overlay
    <x-layout-tr>                ← 행. height(mm)
      <x-layout-td>              ← 셀. colspan/rowspan, padding, 배경색, 대각선 (border는 부모 테이블이 관리)
        <x-layout-frame>           ← 셀 내용 컨테이너 (static frame, cell 크기에 자동 맞춤)
          <x-layout-text-frame>   ← 단락 (텍스트)
          <x-layout-image>       ← 이미지
          <x-layout-table>       ← 중첩 표 (재귀 가능)
```

### 1.2 렌더링 파이프라인

```
frame.layout() → table.layout() → _layoutStructure() (GridResolution 갱신)
                             → _applyStyle() (:host CSS)
                             → _renderBorder() (테이블 면 기반 보더 레이어)
                             → _renderResizeHandles() (편집 모드에서만)
                             → _renderSelectionOverlay() (selection 있을 때)
                             → _propagateInheritStyle() → tr.layout() → td.layout() → frame.layout()
frame.render() → table.render() → tr.render() → td.render() → frame.render()
```

`table.layout()`은 자식 TR의 `layout()`을 순차 호출하고, 각 TR은 TD의 `layout()`을, 각 TD는 내부 frame의 `layout()`을 호출한다. `layout()` 완료 후 `render()`가 비동기로 실행된다.

**스타일 상속**: 부모 frame의 `_propagateInheritStyle()`은 `items` getter를 순회하며 자식에게 `inheritStyle`을 전달한다. `items` getter는 `x-layout-table`을 포함하므로, table → tr → td → 셀 내부 frame로 상속 체인이 완전히 연결된다. `LayoutTableElement`는 `zIndex` getter(0 반환)를 가지며, frame의 `render()` 정렬에서 `NaN`이 발생하지 않는다.

---

## 2. 데이터 모델

### 2.1 TableData

```typescript
type TableData = {
  type: 'table';
  id?: string;
  colWidths?: number | number[];  // mm. number=균등, number[]=개별. 생략 시 자동 분할
  children: TableRowData[];
};
```

### 2.2 TableRowData

```typescript
type TableRowData = {
  type: 'tr';
  id?: string;
  height: number;          // mm
  children: TableCellData[];
};
```

### 2.3 TableData / TableBorders / BorderFace / TableCellData

테이블 보더는 셀이 아닌 **테이블이 면(face) 단위로 관리**한다. `TableCellData`는 보더 필드를 가지지 않는다.

#### BorderFace

단일 보더 면의 값. 기본값은 `{ width: 0, color: 'black', style: 'solid' }` (그리지 않음).

```typescript
type BorderFace = {
  width: number;        // mm. 0 = 그리지 않음
  color: string;       // ColorRegistry CMYK 색상 이름
  style: FrameBorderStyle; // 'solid' | 'dotted' | 'dashed'
};
```

#### TableBorders

테이블 전체 보더 면 집합. 그리드 위에 존재하는 독립적인 면들이다.

```typescript
type TableBorders = {
  h: BorderFace[][];  // 수평 면. hFaces[line][col]. line: 0~rowCount, col: 0~colCount-1
                       // 배열 크기: (rowCount + 1) × colCount
  v: BorderFace[][];  // 수직 면. vFaces[row][line]. row: 0~rowCount-1, line: 0~colCount
                       // 배열 크기: rowCount × (colCount + 1)
};
```

3×3 테이블 예시:
```
     col0      col1      col2
   ┌─────────┬─────────┬─────────┐
h0 │ h[0][0] │ h[0][1] │ h[0][2] │  ← 최상단 (3개)
   ├─────────┼─────────┼─────────┤
h1 │ h[1][0] │ h[1][1] │ h[1][2] │  ← 1-2행 사이
   ├─────────┼─────────┼─────────┤
h2 │ h[2][0] │ h[2][1] │ h[2][2] │  ← 2-3행 사이
   ├─────────┼─────────┼─────────┤
h3 │ h[3][0] │ h[3][1] │ h[3][2] │  ← 최하단
   └─────────┴─────────┴─────────┘
   v[0][0]   v[0][1]   v[0][2]   v[0][3]  ← 1행 (4개)
   v[1][0]   v[1][1]   v[1][2]   v[1][3]  ← 2행
   v[2][0]   v[2][1]   v[2][2]   v[2][3]  ← 3행
```

#### TableData

```typescript
type TableData = {
  type: 'table';
  id?: string;
  colWidths?: number | number[];  // mm
  borders?: TableBorders;        // 테이블 전체 보더 면. 생략 시 모든 면이 기본값(그리지 않음)
  children: TableRowData[];
};
```

#### TableCellData

셀 자체는 보더를 보유하지 않는다. 셀의 border getter/setter는 부모 테이블의 면 저장소에 대한 프록시 역할만 한다.

```typescript
type TableCellData = {
  type: 'td';
  id?: string;
  colspan?: number;        // 기본 1
  rowspan?: number;        // 기본 1
  backgroundColor?: string;     // ColorRegistry CMYK 색상 이름
  backgroundOpacity?: number;   // 0~1, 기본 1
  diagonals?: Array<'tl-br' | 'tr-bl'>;
  diagonalWidth?: number;       // mm, 기본 0.1
  diagonalColor?: string;       // 기본 'black'
  paddingTop?: number;          // mm
  paddingRight?: number;        // mm
  paddingBottom?: number;        // mm
  paddingLeft?: number;         // mm
  children: FrameData[];          // 반드시 frame로 감싸야 함
};
```

### 2.4 셀 보더 → 면 매핑 규칙

셀 `(gridRow=r, gridCol=c, spanCols=w, spanRows=h)`의 보더는 테이블 면에 매핑된다:

| 셀 보더     | 매핑되는 면                           | 세그먼트 수 |
| ----------- | -------------------------------------- | ---------- |
| borderTop   | `hFaces[r][c..c+w-1]`                   | w개        |
| borderBottom | `hFaces[r+h][c..c+w-1]`                 | w개        |
| borderLeft  | `vFaces[c][r..r+h-1]`                   | h개        |
| borderRight | `vFaces[c+w][r..r+h-1]`                 | h개        |

**Last-write-wins**: `layout()` 시 셀 데이터를 순회하며 면에 기록. 나중에 기록된 셀의 값이 우선.

**병합 셀 getter**: 여러 세그먼트를 조회할 때, 모두 같으면 그 값, 하나라도 다르면 `undefined`를 반환.

**구멍(hole)**: 명시적으로 `width: 0`을 설정하면 구멍이 된다. `undefined`(미설정) 상태에서는 다른 셀의 설정이 유지되지만, 명시적 `0`은 last-write-wins로 다른 값을 덮어쓴다.

---

## 3. 그리드 계산 (GridResolution)

### 3.1 resolveTableGrid

`src/engine/table-grid-resolver.ts`의 `resolveTableGrid()`는 TableData에서 논리 그리드를 계산한다.

**입력**: `colWidths`, `rows`(TableRowData[]), `containerWidth`(mm), `containerHeight`(mm)

**출력** (`GridResolution`):
- `rowCount`, `colCount`: 논리 행/열 수
- `colWidths`: 정규화된 열 너비 배열 (mm). 합 = containerWidth
- `rowHeights`: 정규화된 행 높이 배열 (mm). 합 = containerHeight
- `placements`: 각 셀의 배치 정보 (`gridRow`, `gridCol`, `spanRows`, `spanCols`, `x`, `y`, `width`, `height`, `cell`)

### 3.1.1 rowHeights/colWidths write-back

`LayoutTableElement._layoutStructure()`는 `resolveTableGrid()` 호출 후 산출된 `rowHeights`/`colWidths`를 원본 데이터에 write-back한다:
- `trEl.height = resolvedRowHeights[r]` — 이후 `layout()` 호출 시 리사이즈된 행 높이를 입력으로 사용
- `this._colWidths = [...resolvedColWidths]` — `undefined`/`number` 단일값일 때만 산출된 배열로 확정. `number[]`는 사용자 지정값이므로 보존

이로 인해 삽입 시점의 임시값(`tr.height = 5`, `colWidths = undefined`)이 첫 layout에서 실제 mm값으로 고정되며, 부모 frame 리사이즈 시 재정규화만 일어나고 값이 틀어지지 않는다. **리사이즈 핸들 드래그 중에는 write-back하지 않는다**(`_resizeState` 활성 시 skip) — 핸들러가 직접 `_colWidths`/`trEl.height`를 관리하므로.

### 3.2 normalizeWidths

`normalizeWidths(values, targetSize, minSize)`는 배열의 합을 `targetSize`로 맞추되, 각 값이 `minSize` 이하로 내려가지 않도록 보장한다.

- 합이 targetSize와 같으면: 각 값을 minSize로 clamp. clamp 후 합이 targetSize보다 커지면(deficit) **가장 큰 값부터 초과분을 차감**. 모든 값이 minSize이고 합이 여전히 targetSize를 초과하면 **비례 축소** (최소 크기를 보장할 수 없는 경우)
- 합이 targetSize보다 작으면: **비례 분배** — 남은 공간을 각 셀의 원래 비율에 따라 분배. 모든 입력이 동일하면 자동 균등 분할되고, 사용자 지정 비율(예: `[10, 20]`)은 1:2 비율로 유지됨
- 합이 targetSize보다 크면: 비례 축소, 단 minSize 미만 값은 minSize로 고정하고 남은 여분을 다른 값에서 차감
- minSize 보장: `MIN_TABLE_COL_WIDTH = 5mm`, `MIN_TABLE_ROW_HEIGHT = 5mm`

### 3.3 colspan/rowspan 처리

`resolveTableGrid`는 각 TD의 `colspan`/`rowspan`을 읽어 논리 그리드에 배치한다. 병합된 셀은 하나의 placement로 표현되며, `spanRows`/`spanCols`에 병합 범위가 기록된다. 병합된 영역의 논리 좌표는 모두 같은 placement에 매핑된다.

### 3.4 셀 라벨 (Cell Labels)

각 TD는 `cellLabel` 속성과 `cellLabels` 배열을 가진다.

- `cellLabel`: 대표 라벨 (예: `"A1"`). 행은 A, B, C... (알파벳), 열은 1, 2, 3... (숫자)
- `cellLabels`: colspan/rowspan으로 커버하는 모든 논리 좌표의 라벨 배열 (예: `["A1", "A2", "B1", "B2"]` for 2×2 merge)

라벨 규칙:
- 행: 0→A, 1→B, 2→C, ..., 25→Z, 26→AA, 27→AB, ... (26진법 변환)
- 열: 0→1, 1→2, 2→3, ...
- 라벨 형식: `{행 라벨}{열 번호}` (예: `A1`, `B3`, `AA12`)

`_coordToLabel(coord)`와 `_labelToCoord(label)`는 `TableKeyboardController`에서 좌표↔라벨 양방향 변환을 담당한다.

---

## 4. 셀 블록 선택 (Cell Block Selection)

### 4.1 선택 모델

```typescript
type TableCellSelection = {
  mode: 'single' | 'range' | 'all';
  anchor: CellCoord;      // 선택 시작 좌표
  focus: CellCoord;       // 현재 커서 위치 (range 모드에서 영역 확장)
  selectMode?: 'cell' | 'row' | 'col';  // F7/F8로 선택된 행/열 모드
};

type CellCoord = { row: number; col: number };
```

### 4.2 F5 — 셀 블록 모드 토글

F5 키는 다음 순서로 모드를 전환한다:

| 현재 상태        | F5 결과  | 설명                                    |
| ---------------- | -------- | --------------------------------------- |
| 선택 없음        | `single` | 현재 셀 단일 선택, textFrame blur       |
| `single`         | `range`  | range 모드 진입 (anchor = focus = 현재) |
| `range`          | `all`    | 전체 셀 선택                            |
| `all`            | `single` | 다시 현재 셀 단일 선택                  |

**현재 셀 결정** (`_getCurrentCellCoord`):
1. 이미 selection이 있으면 `selection.focus` 반환
2. `EditManager.focusedTextFrame`가 TD 내부 단락이면 해당 셀 좌표 반환
3. `EditManager.selectedLayouts`에서 TD 내부 frame를 찾으면 해당 셀 좌표 반환
4. 위 모두 실패 시 `{row: 0, col: 0}` 반환

**중첩 표에서의 기준 표**: 2, 3단계에서 TD의 owning table(`td.closest('x-layout-table')`)이 `this._tableEl`인지 `_ownsTd()`로 검증한다. 중첩 표에서 부모 표의 컨트롤러가 자식 표의 TD cellLabel을 부모 표 좌표로 잘못 변환하는 것을 차단하여, 항상 현재 포커스/선택된 셀이 속한 **가장 안쪽 표**를 기준으로 셀 블록이 작동한다.

**진입 시**: `handleF5`는 `EditManager.focusedTextFrame`가 있으면 `blurTextFrame()`를 호출하여 텍스트 편집 포커스를 해제한다. 이는 셀 블록 모드가 텍스트 편집과 충돌하지 않도록 보장한다.

### 4.3 F7 — 열 선택

`handleF7(currentCell)`: 현재 셀의 열 전체를 range 모드로 선택. `selectMode: 'col'`.

```
anchor: { row: 0, col: currentCell.col }
focus:  { row: maxRow, col: currentCell.col }
```

### 4.4 F8 — 행 선택

`handleF8(currentCell)`: 현재 셀의 행 전체를 range 모드로 선택. `selectMode: 'row'`.

```
anchor: { row: currentCell.row, col: 0 }
focus:  { row: currentCell.row, col: maxCol }
```

### 4.5 방향키 — 셀 이동

`handleArrowKey(direction)`: `single` 또는 `range` 모드에서 focus 셀을 이동.

- `single` 모드: anchor와 focus 모두 이동 (셀 단일 선택 이동)
- `range` 모드: focus만 이동 (선택 영역 확장/축소)
- `all` 모드: 동작 안 함
- `selectMode: 'row'`일 때 좌/우 방향키는 동작 안 함 (행 모드에서 열 이동 무의미)
- `selectMode: 'col'`일 때 상/하 방향키는 동작 안 함
- **colspan/rowspan 고려**: 이동하려는 논리 좌표가 병합된 셀 내부이면 같은 셀로 판정하여 건너뛰고, 도달한 셀의 좌상단 좌표로 정규화
- 경계 클램핑: `row >= 0`, `col >= 0`, `row <= rowCount - 1`, `col <= colCount - 1`

### 4.6 ESC — 셀 블록 종료

`handleEscape()`:
1. `selection.focus` 셀의 TD를 찾는다
2. `_updateSelection(null)`로 셀 블록 해제
3. TD 내부 첫 번째 frame를 `selectLayout(frame)`로 선택. **빈 TD (frame 없음)는 TD 자체를 `selectLayout(cell)`로 선택.**
4. `editManager.textEditMode`가 true일 때만 frame 내부 첫 번째 textFrame를 `focusTextFrame(para)`로 포커스

`textEditMode`가 false이면 textFrame 포커스를 설정하지 않는다 — 셀 블록 종료 후 레이아웃 편집 모드에서는 frame 선택만 유지한다.

### 4.7 셀 클릭 — 셀 블록 미설정 (frame 있는 TD) / 셀 블록 설정 (빈 TD)

**모든 모드에서 동작** (레이아웃 편집 모드, 읽기 모드, 텍스트 편집 모드 포함; 삽입 모드, Place Gun, spacePressed 제외). 셀을 단순 클릭(드래그 없음)하면:
- `LayoutSelectionController._onMouseDown`에서 클릭된 TD의 `cellLabel`을 좌표로 변환
- 같은 문서(`EditManager.docEl` 하위) 내 모든 테이블의 기존 셀 블록을 해제(`kc.selection = null` + overlay 클리어). EditManager는 per-document 인스턴스이므로 다른 문서의 테이블은 간섭하지 않는다.
- **frame가 있는 TD**: 첫 번째 frame를 `selectLayout(frame)`로 선택. **셀 블록은 설정하지 않음** — 단일 클릭으로는 셀 블록이 활성화되지 않는다.
- **빈 TD (자식 frame 없음)**: TD 자체를 `selectLayout(tdEl)`로 선택 + `single` 모드 셀 블록 설정(`anchor = focus = 클릭한 좌표`). 빈 TD는 frame가 없으므로 셀 블록 overlay가 유일한 시각적 피드백이며, TD 자체 선택으로 테두리 등 속성 주입 대상이 된다.
- `event.preventDefault()` + `event.stopImmediatePropagation()`으로 다른 핸들러 실행 차단

비편집 모드에서도 셀 드래그가 동작한다 — 모든 모드(읽기, 레이아웃 편집, 텍스트 편집)에서 셀 드래그로 range 선택이 가능하다. 삽입 모드, Place Gun 활성, spacePressed 상태는 상위에서 차단된다.

**제약**: Playwright의 `mouse.click()`은 shadow DOM 내부에서 `mousedown` 이벤트를 발생시키지 않을 수 있어, 자동화 테스트에서는 `pointerdown`을 직접 dispatch해야 정상 동작한다.

### 4.8 셀 드래그 — range 모드 셀 블록 선택

**모든 모드에서 동작** (레이아웃 편집 모드, 읽기 모드, 텍스트 편집 모드 포함; 삽입 모드, Place Gun, spacePressed 제외). table 내부 TD에서 마우스 드래그를 시작하면:
- 같은 문서(`EditManager.docEl` 하위) 내 모든 테이블의 기존 셀 블록을 해제(자신 포함). EditManager는 per-document 인스턴스이므로 다른 문서의 테이블은 간섭하지 않는다.
- 클릭된 TD의 첫 번째 frame를 `selectLayout(frame)`로 선택 (빈 TD면 TD 자체를 `selectLayout(tdEl)`로 선택)
- `_cellDrag` 상태 시작 (tableEl, anchor, startX/Y, moved=false)
- **mousedown에서는 셀 블록을 설정하지 않음** — 깜빡임 방지 (빈 TD는 예외: single 셀 블록 설정)
- `pointermove` 리스너 등록
- 드래그 중(3px 이상 이동): `elementsFromPoint`로 마우스 아래 TD를 찾아 focus 좌표 갱신
  - **anchor 셀과 동일한 셀 위에서는 셀 블록을 표시하지 않음** — 마우스가 다른 셀로 넘어간 순간부터 `range` 셀 블록 설정
  - 다시 anchor 셀로 돌아가면 셀 블록 해제
  - range 영역 확장 + overlay 갱신
  - 선택된 모든 셀의 frame를 `selectLayout(layouts)` 배열로 EditManager selection에 동기화. 빈 TD는 TD 자체를 배열에 포함한다 (`c.items[0] ?? c`).
- 드래그 없음(단일 클릭): frame 있는 TD는 셀 블록 설정 안 함 (4.7 참조). 빈 TD는 single 셀 블록 설정.
- `pointerup` 시 리스너 제거 + `_cellDrag` 해제

### 4.9 테이블 외부 클릭 — 셀 블록 해제

`LayoutSelectionController._onMouseDown`에서:
- `composedPath()`에 `LayoutTableElement`가 있고, `kc.selection`이 활성이지만 TD를 찾지 못한 경우 → `kc.selection = null` + overlay 클리어
- `composedPath()`에 `LayoutTableElement`가 없고, 같은 문서(`EditManager.docEl` 하위) 내 다른 table에 `kc.selection`이 있는 경우 → 같은 문서 내 모든 table의 `kc.selection` 클리어. EditManager는 per-document 인스턴스이므로 다른 문서의 테이블은 간섭하지 않는다.
- table 영역 클릭이지만 selectable frame를 찾지 못한 경우 → marquee 시작 안 함

### 4.10 range 모드와 EditManager selection 동기화

`_updateSelection`과 `_onCellDragMove`에서 range/all 모드일 때:
- `_getSelectedCells()`로 선택된 모든 셀의 TD를 수집
- 각 TD의 첫 번째 frame를 배열로 수집. **빈 TD (frame 없음)는 TD 자체를 배열에 포함** (`c.items[0] ?? c`).
- `selectLayout(layouts)` 배열 호출로 모든 요소를 EditManager selection에 반영
- single 모드는 focus 셀의 frame만 `selectLayout(frame)`로 선택. 빈 TD는 TD 자체를 `selectLayout(cell)`로 선택.

---

## 5. 마우스 리사이즈

### 5.1 리사이즈 핸들

`_renderResizeHandles()`는 `layoutEditMode`가 true일 때만 실행된다. table의 shadow DOM에 두 종류의 핸들을 생성한다:

**열(수직) 핸들** — `data-handle="v-{col}"`:
- 위치: 각 열 경계의 x 좌표 (누적 colWidths)
- 크기: `HIT_WIDTH(8px)` 너비, 테이블 전체 높이
- 커서: `ew-resize`
- z-index: `Z_INDEX_TABLE_RESIZE = 99992`

**행(수평) 핸들** — `data-handle="h-{row}"`:
- 위치: 각 행 경계의 y 좌표 (누적 rowHeights)
- 크기: 테이블 전체 너비, `HIT_WIDTH(8px)` 높이
- 커서: `ns-resize`

### 5.2 리사이즈 동작

`_startTableResize` (pointerdown 리스너):
1. `editManager.layoutEditMode`가 true인지 확인
2. `composedPath()`에서 `.table-resize-handle`을 찾음
3. handle이 `this._resizeHandleEls`에 포함되는지 검증 (중첩 표에서 부모 표가 자식 표의 handle을 가로채지 않도록 차단)
4. `event.stopPropagation()`으로 부모 표로의 전파 차단
5. `data-handle` 속성에서 방향(v/h)과 인덱스 추출
6. `_resizeState` 저장 (시작 마우스 좌표, 시작 colWidths/rowHeights)
7. document에 `pointermove`, `pointerup`, `keydown` 리스너 추가

`_onTableResizeMouseMove`:
- 3px 이상 이동 시 `moved = true`
- `requestAnimationFrame`으로 리사이즈 적용 (60fps 제한)
- `event.preventDefault()`로 text selection 방지

`_applyColumnResize(col, deltaMm)`:
- `col-1`과 `col`의 너비를 deltaMm만큼 조정 (총합 유지)
- `MIN_TABLE_COL_WIDTH(5mm)` 보장
- `this.colWidths` 갱신 → `layout()` + `render()`. 드래그 중에는 `notifyTablePropertyChange()`를 호출하지 않는다 (프레임마다 이벤트가 발생해 undo 스냅샷이 홍수되는 것을 방지).

`_applyRowResize(row, deltaMm)`:
- `row-1`과 `row`의 높이를 deltaMm만큼 조정 (총합 유지)
- `MIN_TABLE_ROW_HEIGHT(5mm)` 보장
- `trEl[row-1].height`와 `trEl[row].height` 갱신 → `layout()` + `render()`. 드래그 중에는 `notifyTablePropertyChange()`를 호출하지 않는다.

`_onTableResizeMouseUp`:
- 리스너 제거
- `_resizeState = null`
- 선택 overlay가 있으면 `_renderSelectionOverlay` 재호출 (좌표 갱신)
- 리사이즈가 실제로 발생했으면(`moved === true`) `notifyTablePropertyChange()`를 **1회** 발행한다 — undo 스냅샷의 경계가 된다. ESC 취소 시에는 발행하지 않는다.

### 5.3 ESC 취소

`_onTableResizeKeyDown`:
- ESC 키 시: `preventDefault()` + `stopPropagation()` 호출 후 시작 시점의 colWidths/rowHeights로 복원 → `layout()` + `render()` → 리스너 제거. `stopPropagation`으로 외부 핸들러(`use-editor-keyboard`)로의 전파를 차단하여 모드 전환 부작용을 방지한다.

### 5.4 colspan/rowspan과 리사이즈

colspan/rowspan이 있는 행/열도 리사이즈 가능하다. colspan된 셀의 열 너비를 변경하면 `normalizeWidths`가 전체 합을 유지하므로 정상 동작한다.

### 5.5 text selection 방지

리사이즈 핸들과 레이어에 `user-select: none`을 적용하고, `_startTableResize`와 `_onTableResizeMouseMove`에서 `event.preventDefault()`를 호출하여 드래그 중 텍스트 선택을 방지한다.

---

## 6. 키보드 단축키 전체 목록

### 6.1 모든 모드에서 동작 (셀 블록 비활성 포함)

| 키    | 조건                           | 동작                     |
| ----- | ------------------------------ | ------------------------ |
| F5    | table 내부 또는 TD 내부 frame/빈 셀(TD 자체) 선택 | 셀 블록 모드 진입/토글  |
| F7    | table 내부 또는 TD 내부 frame/빈 셀(TD 자체) 선택 | 현재 열 전체 선택        |
| F8    | table 내부 또는 TD 내부 frame/빈 셀(TD 자체) 선택 | 현재 행 전체 선택        |
| ESC   | 셀 블록 활성                   | 셀 블록 종료 + textFrame 포커스 |

F5/F7/F8은 `_getCurrentCellCoord()`로 현재 셀을 결정한 후 처리한다. 셀 블록이 없어도 TD 내부 frame가 선택되어 있으면 현재 셀을 찾을 수 있다. **빈 셀**은 `items[0]` frame가 없어 TD 자체가 `selectedLayouts`에 들어가므로(`LayoutSelectionController._onMouseDown`이 `selectLayout(td)` 호출), `table.element.ts _onTableKeyDown`의 게이트(`hasSelectedLayoutInTd`)는 TD 자체 선택도 소유 표 판정에 포함한다. `_getCurrentCellCoord()`의 3단계 검색(`closest('x-layout-td')`는 TD 자신도 매칭)이 TD 선택에서 셀 좌표를 해석하므로, 빈 셀에서도 F5/F7/F8이 동작한다.

### 6.1a 텍스트 편집 모드에서 동작 (셀 블록 비활성)

| 키       | 조건                                       | 동작                                   |
| -------- | ------------------------------------------ | -------------------------------------- |
| Tab      | textEditMode + focusedTextFrame이 표 내부  | 다음 셀 단락으로 포커스 이동 (마지막 셀 이후 표 밖으로) |
| Shift+Tab | textEditMode + focusedTextFrame이 표 내부  | 이전 셀 단락으로 포커스 이동 (첫 셀 이전 표 밖으로) |

Tab/Shift+Tab은 `EditManager.navigateByTab(shiftKey)`가 먼저 처리한다. `page.element.ts`의 window capture `_onWindowKeyDown`에서 Tab 키를 선점하며, 이벤트 전파를 `stopPropagation()`으로 차단한다. 따라서 실제로 `table.element.ts`의 document capture `_onTableKeyDown`이나 `TableKeyboardController.handleTab(shiftKey)`에는 도달하지 않는다.

표 내부 이동 규칙은 기존과 동일하게 동작한다. `gridResolution.placements`를 `(gridRow, gridCol)` 오름차순 정렬하고 현재 셀의 placement 인덱스를 찾아 ±1로 이동한다. 머지된 셀은 하나의 placement로 취급되어 자연스럽게 건너뛴다. 포커스는 `editManager.focusTextFrame(target)`로 이동한다.

경계 동작은 `navigateByTab`에 추가되었다.

- **Tab**: 마지막 셀에서 Tab을 누르면 더 이상 첫 셀로 순환하지 않고, 표 밖으로 포커스를 빠져나간다.
- **Shift+Tab**: 첫 셀에서 Shift+Tab을 누르면 표 이전 영역(표 밖)으로 포커스를 이동한다.
- 표 밖으로 빠져나갈 때는 브라우저 기본 포커스 이동 흐름을 따른다.

`TableKeyboardController.handleTab(shiftKey)` 메서드는 `navigateByTab`이 직접 호출하므로 유지된다. `handleKeyDown` 내부에 Tab 분기를 두지 않는다 — window capture에서 Tab이 선점되어 도달 불가능하기 때문이다.

### 6.2 셀 블록 활성 시 동작 (모든 모드)

| 키              | 모드             | 동작                           |
| --------------- | ---------------- | ------------------------------ |
| ←↑↓→            | single, range    | focus 셀 이동 (병합 셀 건너뛰기) |
| Alt+←→          | single, range    | 열 너비 리사이즈 (1mm 단위)    |
| Alt+↑↓           | single, range    | 행 높이 리사이즈 (1mm 단위)    |
| Ctrl+Alt+↑      | single, range    | 위쪽에 행 추가                  |
| Ctrl+Alt+↓      | single, range    | 아래쪽에 행 추가                |
| Ctrl+Alt+←      | single, range    | 왼쪽에 열 추가                  |
| Ctrl+Alt+→      | single, range    | 오른쪽에 열 추가                |
| M               | single, range    | 셀 병합/해제 토글              |
| W               | range            | 선택 영역 열 너비 균등 분할    |
| H               | range            | 선택 영역 행 높이 균등 분할    |

모든 단축키는 `editManager.layoutEditMode`와 무관하게 동작한다. 행/열 삽입·삭제(`insertRowBelow`/`insertRowAbove`/`insertColRight`/`insertColLeft`/`deleteRow`/`deleteCol`)는 `TableKeyboardController`에서 `selection`이 null이면 동작하지 않는다 — 셀 블록 모드에서만 사용 가능. `TableStructureEditor`의 동일 메서드는 가드 없이 직접 호출 가능.

### 6.3 Alt+arrow 리사이즈 상세

`handleAltArrowKey(direction)`: 병합된 셀의 placement를 찾아 `spanCols`/`spanRows`를 확인한 후, 끝열/끝행(`rightEdge`/`bottomEdge`)과 좌상단 열/행(`leftEdge`/`topEdge`)을 기준으로 동작.

**열 리사이즈**:

| 방향         | 기본 동작 (오른쪽 이웃 있음)             | 반전 동작 (오른쪽 이웃 없음)            |
| ------------ | ---------------------------------------- | --------------------------------------- |
| Alt+→        | 끝열 너비 +1, 오른쪽 -1 (현재 늘림)       | 끝열 너비 -1, 왼쪽 +1 (현재 줄임)        |
| Alt+←        | 끝열 너비 -1, 오른쪽 +1 (현재 줄임)       | 좌상단 열 너비 +1, 왼쪽 -1 (현재 늘림)  |

**행 리사이즈**:

| 방향         | 기본 동작 (아래 이웃 있음)               | 반전 동작 (아래 이웃 없음)              |
| ------------ | --------------------------------------- | --------------------------------------- |
| Alt+↓        | 끝행 높이 +1, 아래 -1 (현재 늘림)        | 끝행 높이 -1, 위 +1 (현재 줄임)          |
| Alt+↑        | 끝행 높이 -1, 아래 +1 (현재 줄임)        | 좌상단 행 높이 +1, 위 -1 (현재 늘림)     |

`TABLE_KEYBOARD_RESIZE_STEP = 1` (mm 단위). 리사이즈 후 `_refreshOverlay()`로 selection overlay를 갱신한다.

**제약**: 단일 열/행 테이블에서는 리사이즈 불가.

---

## 7. 구조 편집 (TableStructureEditor)

### 7.1 셀 병합/해제 토글 (handleMerge)

`M` 키는 현재 셀의 병합 상태에 따라 토글 동작:

- **병합된 셀** (colspan > 1 또는 rowspan > 1): `unmergeCell()` 호출 → 1×1 셀로 분할
- **병합되지 않은 셀** (colspan=1, rowspan=1) + `range` 모드: `mergeCells()` 호출 → 병합
- **병합되지 않은 셀** + `single` 모드: 동작 안 함

#### mergeCells(selection)

- `mode === 'single'`이면 동작 안 함 (2셀 이상 필요)
- 선택 영역의 `minRow~maxRow`, `minCol~maxCol` 범위 계산
- 좌상단 셀을 병합 셀로 설정: `colspan = maxCol - minCol + 1`, `rowspan = maxRow - minRow + 1`
- **좌상단 셀의 자식 frame만 유지**, 나머지 셀의 자식은 삭제 (이동하지 않음)
- 병합된 셀(좌상단 제외) 제거
- `_applyNewData()`로 전체 데이터 갱신 (기존 TR 모두 제거 후 재생성)
- 병합 후 selection을 병합 셀의 좌상단 좌표로 single 모드 이동

#### unmergeCell(cellCoord)

- 병합된 셀을 `spanRows × spanCols` 개의 1×1 셀로 분할
- 첫 번째 셀(좌상단)만 원본 자식 frame 유지, 나머지는 빈 frame 생성
- `_applyNewData()`로 전체 데이터 갱신

### 7.2 행 삽입

#### insertRowBelow() / insertRowAbove()

현재 셀 기준으로 아래/위에 행을 삽입. 외부에서도 호출 가능.

**셀 블록 가드**: `TableKeyboardController.insertRowBelow()`/`insertRowAbove()`은 `selection`이 null이면 즉시 return. `TableStructureEditor`의 메서드는 가드 없이 직접 호출 가능.

**삽입 규칙**:
- 새 행의 높이: 현재 행의 높이를 1/2로 분할 — 기존 행은 절반, 새 행은 절반
- 새 행의 셀: 현재 행의 셀 구조(배경색, padding, colspan)를 복제. 보더는 테이블 면에서 관리되므로 셀 복제에 포함되지 않음
- `rowspanCovered` 맵을 사용하여 각 셀의 논리 위치 추적
- **최소 높이 보장**: 분할 후 절반이 `MIN_TABLE_ROW_HEIGHT`(5mm) 미만이면 `normalizeWidths`가 다른 행에서 균등하게 차감하여 보장. 테이블 전체 크기로 최소 높이를 보장할 수 없으면 비례 축소
- **병합된 셀 처리**:
  - 삽입 위치 이전 행에서 rowspan이 삽입 위치를 가로지르면 rowspan +1
  - 새 행에서 `insertOccupied` 위치(rowspan으로 덮인 위치)에는 셀을 생성하지 않음
  - `sourceOccupied` 위치(원본 행에서 rowspan으로 덮인 위치)에는 빈 셀을 채움

**외부 호출**:
```typescript
tableEl.keyboardController.insertRowBelow();
tableEl.keyboardController.insertRowAbove();
tableEl.structureEditor.insertRowBelow();
tableEl.structureEditor.insertRowAbove();
```

### 7.3 열 삽입

#### insertColRight() / insertColLeft()

현재 셀 기준으로 오른쪽/왼쪽에 열을 삽입. 외부에서도 호출 가능.

**셀 블록 가드**: `TableKeyboardController.insertColRight()`/`insertColLeft()`은 `selection`이 null이면 즉시 return. `TableStructureEditor`의 메서드는 가드 없이 직접 호출 가능.

**삽입 규칙**:
- 새 열의 너비: 현재 열의 너비를 1/2로 분할 — 기존 열은 절반, 새 열은 절반
- 새 열의 셀: 현재 열의 셀 구조(배경색, padding)를 복제. 보더는 테이블 면에서 관리
- `colspanCovered` 맵을 사용하여 각 셀의 논리 위치 추적
- **최소 너비 보장**: 분할 후 절반이 `MIN_TABLE_COL_WIDTH`(5mm) 미만이면 `normalizeWidths`가 다른 열에서 균등하게 차감하여 보장. 테이블 전체 크기로 최소 너비를 보장할 수 없으면 비례 축소
- **병합된 셀 처리**:
  - `isRight`일 때: focusCol이 병합 셀의 끝점이면 새 셀 추가, 중간이면 colspan +1
  - `!isRight`일 때: focusCol이 병합 셀의 시작점이면 새 셀 추가, 중간이면 colspan +1

**외부 호출**:
```typescript
tableEl.keyboardController.insertColRight();
tableEl.keyboardController.insertColLeft();
tableEl.structureEditor.insertColRight();
tableEl.structureEditor.insertColLeft();
```

### 7.4 행/열 삭제

#### deleteRow() / deleteCol()

현재 셀 기준으로 행/열을 삭제. 외부에서도 호출 가능. 단축키는 없음.

**셀 블록 가드**: `TableKeyboardController.deleteRow()`/`deleteCol()`은 `selection`이 null이면 즉시 return. 셀 블록 모드가 아닐 때는 동작하지 않는다. `TableStructureEditor.deleteRow()`/`deleteCol()`은 가드 없이 직접 호출 가능.

**행 삭제 규칙**:
- rowspan > 1인 셀이 삭제되면 다음 행으로 이동 (rowspan - 1)
- 이전 행의 rowspan이 삭제 행을 가로지르면 rowspan - 1
- 행 높이 정규화 (`normalizeWidths`)

**열 삭제 규칙**:
- colspan > 1인 셀의 중간 열을 삭제하면 colspan - 1
- `colWidths`에서 해당 열 제거

**외부 호출**:
```typescript
tableEl.keyboardController.deleteRow();
tableEl.keyboardController.deleteCol();
tableEl.structureEditor.deleteRow();
tableEl.structureEditor.deleteCol();
```

### 7.5 너비/높이 균등 분할

#### equalizeWidth(selection)

- 선택 영역의 열 너비 합을 열 수로 나누어 균등 분할
- `colWidths` 갱신 → `notifyTablePropertyChange()`
- 구조 편집(스마트 연산)은 즉시 스냅샷 발행 — 드래그 리사이즈와 달리 프레임 배치가 없다

#### equalizeHeight(selection)

- 선택 영역의 행 높이 합을 행 수로 나누어 균등 분할
- `this._tableEl.rows[r].height`(데이터)와 `this._tableEl.items[r].height`(DOM 요소) 모두 갱신
- `layout()` + `render()` → `notifyTablePropertyChange()`

### 7.6 빈 셀 / 빈 프레임 생성

`_createEmptyCell()`: 기본 빈 `TableCellData`를 생성 (자식 없음).

`_createEmptyFrame()`: 빈 frame(빈 textFrame 포함) 생성.

```typescript
// _createEmptyFrame()
{
  type: 'frame',
  left: 0, top: 0, width: 1, height: 1,
  position: 'static', zIndex: 1,
  children: { type: 'text-frame', content: '' }
}
```

### 7.7 데이터 갱신 (_applyNewData)

`_applyNewData(newData)`: 기존 TR을 모두 제거한 후 `table.data = newData`를 설정한 뒤 `notifyTablePropertyChange()`를 발행한다. 이 방식은 ID 기반 reconciliation으로 인한 frame shadow DOM 손상을 방지한다. 구조 편집(병합/분할/행·열 삽입·삭제)은 어떤 EditManager 이벤트도 자동 발생시키지 않으므로, `notifyTablePropertyChange()`(→ 부모 frame `framePropertyChange`) 발행이 undo 스냅샷 경계가 된다. 이 발행이 없으면 키보드 단축키(M, Ctrl+Alt+화살표)로 실행한 구조 편집이 undo 스택에 수집되지 않는다.

`data` setter → `_layoutStructure()` → `TableEngine.layout()` 흐름에서 `layout()`은 `_rowEngines`와 `TableCellEngine`을 재구축하지만, **셀 내부 프레임 엔진(`TableCellEngine.frameEngine`)은 재구축하지 않는다.** 셀 프레임 엔진은 부모 `FrameEngine._buildTableEngine()`에서만 생성되기 때문이다.

구조 편집(merge/split/insert/delete) 후 `syncPageDataFromElement()`가 `page.data` getter를 통해 `extractData`를 호출하면, `TableCellEngine.extractData`가 `this._frameEngine ? [this._frameEngine.extractData] : []`를 반환하므로, `frameEngine`이 null인 셀은 `children`이 빈 배열이 되어 셀 내용 데이터가 손실된다.

이를 방지하기 위해 `TableElement._layoutStructure()`에서 `engine.layout()` 호출 직후 `engine.buildCellFrameEngines(parentFrameEngine, ctx)`를 호출하여 셀 프레임 엔진을 재구축한다. `buildCellFrameEngines`는 `gridResolution.placements`를 기반으로 각 셀의 `frameEngine`을 ID 기반 재사용 또는 새로 생성한다.

#### 7.7.1 셀 프레임 엔진 재사용 체인 (라벨 시프트 대응)

`buildCellFrameEngine`의 재사용은 2단 폴백 체인으로 동작한다 (H-3):

1. `cellEngine.findFrameEngineById(id)` — `TableEngine.layout()`이 `cellLabel`을 키로 복원한 엔진(구조 불변 시 대부분 여기서 히트)
2. `ctx.prevCellFrameEnginesById.get(id)` — **frame-ID stash 폴백**. 행/열 삭제, merge/split으로 `cellLabel`이 시프트되어 1단 매칭이 실패한 셀에서 기존 `FrameEngine`을 frame ID로 복원한다. 이때 단락 `_layoutCache`와 이미지 `rgbaData`가 보존되어 구조 편집 1회당 전체 셀 재래핑 비용이 발생하지 않는다.

stash는 상위에서 주입된다: `TableElement._layoutStructure()`는 `TableEngine.collectPrevCellFrameEngines()`(현재 셀 프레임 엔진을 frame ID로 수집)을 `ctx.prevCellFrameEnginesById`에 채우고, `PageEngine._buildTree()`는 `_collectPrevCellFrameEngines()`로 트리 전체(중첩 셀 프레임 포함)를 수집한다. 재사용된 엔트리는 consume 시 삭제되어 이중 재사용을 방지한다.

---

## 8. Selection Overlay

### 8.1 렌더링

`_renderSelectionOverlay(selection)`:
- `selection`이 null이면 `_clearSelectionOverlay()` 호출 후 return
- shadow DOM에 `_selectionLayerEl` (div, `pointerEvents: none`, `zIndex: Z_INDEX_TABLE_SELECTION = 99989`) 생성
- `_getSelectionCoords(selection)`로 선택된 모든 논리 좌표 계산
- 각 좌표에 대해 `_findPlacementAt(coord)`로 placement 위치/크기를 구함
- 각 셀에 100%×100% 반투명 사각형 오버레이 생성:
  - `backgroundColor: rgba(0, 100, 200, 0.3)` — 텍스트 선택 색상과 동일
  - `pointerEvents: none`
  - `data-cell` 속성: `"{row}-{col}"`

### 8.2 커서 표시 (range 모드)

range 모드에서 focus 셀의 중앙에 빨간색 원형 커서를 표시:
- 크기: 10px × 10px
- 색상: `red`
- `borderRadius: 50%` (원형)
- 위치: `(placement.x + placement.width/2) * ppm - 5`, `(placement.y + placement.height/2) * ppm - 5`
- `data-cell-cursor` 속성: `"{row}-{col}"`

single 모드에서는 커서 원이 표시되지 않는다.

### 8.3 갱신 시점

Selection overlay는 다음 시점에 갱신된다:
- `_updateSelection()` — 키보드/마우스로 selection 변경 시
- `_refreshOverlay()` — Alt+arrow 리사이즈 후
- `_onTableResizeMouseUp` — 마우스 리사이즈 완료 후
- `layout()` — layout() 호출 시 selection이 있으면 자동 갱신 (외부 요인: parent frame 이동, data setter 등)

---

## 9. Border 렌더링 (테이블 면 기반)

### 9.1 TableBorderStore — 단일 진실 소스

`src/engine/border-store.ts`의 `TableBorderStore`가 테이블 보더 면(face)의 단일 진실 소스다. 셀과 별개로 그리드 위에 존재하는 독립적인 면들을 관리한다.

- `TableBorderStore.create(rowCount, colCount, borders?)`: 스토어 생성. `borders`가 제공되면 기존 값을 복사하고, 크기가 맞지 않으면 기본값(`{0, 'black', 'solid'}`)으로 채움
- `setHFace(line, col, face)` / `setHFaceSpan(line, fromCol, toCol, face)`: 수평 면 기록 (last-write-wins)
- `getHFace(line, col)` / `getHFaceSpan(line, fromCol, toCol)`: 수평 면 조회. span 조회 시 모두 같으면 그 값, 섞여 있으면 `undefined`
- `setVFace(row, line, face)` / `setVFaceSpan(fromRow, toRow, line, face)`: 수직 면 기록
- `getVFace(row, line)` / `getVFaceSpan(fromRow, toRow, line)`: 수직 면 조회
- `toSegments(rowHeights, colWidths)`: `width > 0`인 면만 렌더링용 선분(`BorderSegment[]`)으로 변환
- `toTableBorders()`: 현재 면 상태를 `TableBorders` 객체로 직렬화

`TableEngine.layout()`이 호출될 때마다 스토어가 그리드 크기에 맞춰重建된다. `TableEngine.borderStore` getter로 접근.

### 9.2 셀 보더 API — LayoutTableElement

`LayoutTableElement`가 셀의 보더 getter/setter에 대한 프록시 API를 제공한다. TD 요소의 12개 border getter/setter는 이 API에 위임한다.

- `setCellBorder(cellEngine, side, face)`: 셀이 덮는 모든 면 세그먼트에 `face`를 기록 (last-write-wins)
- `getCellBorder(cellEngine, side)`: 셀이 덮는 면 세그먼트를 조회. 모두 같으면 `BorderFace`, 섞여 있으면 `undefined`
- `resetCellBorder(cellEngine, side)`: 기본값(`{0, 'black', 'solid'}`)으로 리셋

`side`는 `'top' | 'right' | 'bottom' | 'left'`. 셀의 `gridRow`/`gridCol`/`spanCols`/`spanRows`로 면 범위를 계산.

### 9.3 Border 레이어 렌더링

`_renderBorder()`는 `borderStore.toSegments()` 결과를 shadow DOM의 `_borderLayerEl`에 렌더링:

- `pointerEvents: none`
- `zIndex: Z_INDEX_TABLE_BORDER = 99990`
- 각 선분을 div 요소로 렌더링 (mm → px 변환)
- `width = 0`인 면은 렌더링하지 않음
- 키(`h-{line}-{col}` / `v-{row}-{line}`) 기반 diff 렌더링으로 기존 div 재사용

### 9.4 보더 위치 규칙 — 외곽 vs 내부

보더 두께가 커져도 한쪽으로 치우치지 않도록 3가지 케이스로 위치를 계산:

| 보더 위치      | 조건                            | 오프셋                     | 의미                              |
| -------------- | ------------------------------- | -------------------------- | --------------------------------- |
| **외곽 상단/좌측** | `lineIndex === 0`                 | `top/left = y/x`            | 테이블 영역 안쪽(하단/우측)으로만 |
| **외곽 하단/우측** | `lineIndex === rowCount/colCount` | `top/left = y/x - width`    | 테이블 영역 안쪽(상단/좌측)으로만 |
| **내부**           | 그 외                           | `top/left = y/x - width/2`  | 셀 경계 중심으로 양분             |

- **내부 보더**: 셀과 셀 사이의 경계선 중심에 위치. 두께를 양분하여 양쪽 셀에 균등하게 표시
- **외곽 상단/좌측**: 테이블 영역을 넘어가지 않도록 안쪽으로만 그림
- **외곽 하단/우측**: 테이블 영역을 넘어가지 않도록 안쪽(상단/좌측)으로만 그림

`BorderSegment.lineIndex`로 외곽 여부를 판정.

### 9.5 후처리 데이터 export

보더 면의 좌표/크기는 `TableEngine.printPostData`를 통해 `PrintPostBorderEdge[]`로 수집된다. `borderStore.toSegments()`가 mm 기준 좌표/두께/색상/스타일/`lineIndex`를 생성하고, `printPostData`가 절대 좌표로 변환하여 후처리 시스템에 전달. 엔진 트리가 단일 소스다.

각 `PrintPostBorderEdge`는 `lineIndex` 필드를 포함한다. 후처리 렌더링 시스템(pdf-gen 등)은 `PrintPostData`의 `tableRowCount`/`tableColCount`와 함께 `lineIndex`를 사용하여 외곽/내부 보더 정렬(9.4 규칙)을 재현한다. `x`/`y`는 보더 면의 시작 좌표(셀 경계)이며, 두께에 따른 오프셋은 렌더링 시점에 계산한다.

대각선(`PrintPostDiagonal`)의 끝점은 셀 경계가 아닌 **보더 안쪽 가장자리**로 보정하여 export한다. 셀의 4면 각각에 대해 `borderStore`에서 보더 두께를 조회하고, 9.4 규칙에 따라 외곽 면은 전체 두께, 내부 면은 절반 두께만큼 셀 경계에서 안쪽으로 당긴 좌표를 끝점으로 사용한다. 이렇게 하면 보더가 두꺼운 경우에도 대각선 끝점이 보더 안쪽 가장자리와 정확히 맞물려 틈이 생기지 않는다. 병합 셀(`colspan`/`rowspan > 1`)의 경우, 셀이 덮는 모든 면 세그먼트 중 최대 두께를 사용하여 보더 안쪽 가장자리가 일관되게 유지된다.

---

## 10. TD 내부 Frame 특수 처리

### 10.1 static frame 자동 맞춤

TD 내부의 `position: 'static'` frame는 TD의 content 영역(padding 제외)에 100%로 자동 맞춤된다. frame의 `_layoutStructure()`가 parent(TD)의 `GridCalculatorEngine`를 통해 columnCoords를 읽어 `left=0, top=0, width=tdContentWidth, height=tdContentHeight`로 설정한다.

### 10.2 resize handle 숨김

TD 내부 static frame는 `[td-static]` 속성이 설정된다:
- `_updateTdStaticAttr()`: `editableLayout === true && parentElement instanceof LayoutTableCellElement && position === 'static'`일 때 설정
- 호출 시점: `connectedCallback`, `position` setter, `editableLayout` setter
- CSS rule: `:host([td-static]) .resize-handle { display: none !important; }`
- CSS rule: `:host([td-static]) .type-label { display: none !important; }`
- CSS rule: `:host([td-static])` — `cursor: default` 적용 (비 `td-static` frame의 `grab` 커서와 구분)
- CSS rule: `:host([td-static][selected])` / `:host([td-static][hovered])` — selected/hovered box-shadow는 유지 (시각적 선택 상태는 표시)

**드래그 불가**: TD 내부 static frame(`td-static`)는 레이아웃 편집 모드에서 **드래그로 이동할 수 없다**.
`LayoutEditController._findEditableFrameFromEvent()`가 `td-static` 프레임를 드래그 대상에서 제외한다 —
경로(composedPath)에서 만난 `td-static` frame는 `continue`로 건너뛰고, TD 자체를 클릭한 경우 편집 가능한
부모 frame로 폴백하며(없으면 null), TD 내부 frame를 클릭한 경우에도 static이면 마찬가지로 부모 frame로 폴백한다.
static frame는 TD content 영역에 100%로 자동 맞춤되므로 이동이 무의미하고, 셀 블록 drag와의 경합을 방지한다.
빈 TD는 멀티선택 처리에서 제외된다 (`_onMouseDown` TD 클릭 시 `_setMultiSelect` 처리).

### 10.3 absolute frame

TD 내부 `position: 'absolute'` frame는 `[td-static]` 속성이 설정되지 않으므로 resize handle과 type-label이 정상 표시된다. absolute frame는 TD 내부에서 자유롭게 위치/크기를 조정할 수 있다.

### 10.3a 빈 TD 선택 — TD 자체 선택

빈 TD (자식 frame가 없는 TD)를 클릭하면 TD 자체가 `selectLayout`의 선택 대상이 된다. `LayoutElement = LayoutFrameElement | LayoutTableCellElement` 타입이 TD를 포함하므로, `selectLayout(tdEl)`로 TD를 직접 선택할 수 있다.

- **단일 클릭**: TD 자체 선택 + `single` 모드 셀 블록 설정. frame가 없으므로 셀 블록 overlay + TD `[selected]` 테두리가 시각적 피드백.
- **드래그 range**: range에 포함된 빈 TD는 TD 자체가 `selectLayout` 배열에 포함됨 (`c.items[0] ?? c`).
- **ESC 종료**: 셀 블록 종료 후 빈 TD는 TD 자체가 선택 상태로 유지됨.
- **시각적 피드백**: TD의 `_applyStyle`이 `:host([hovered])` / `:host([selected])` CSS 룰을 삽입 (`!important`로 우선순위 보장). hover=파란 테두리, selected=빨간 테두리. TD에 `mouseenter`/`mouseleave` 이벤트를 등록하여 `hovered` 속성 토글. `_renderPlaceholderBorder`는 `selected`/`hovered` 상태에서 placeholder 점선을 숨김.
- **type-label**: 빈 TD에 "빈 셀" 라벨 표시. `▲` parent-btn(상위 요소 선택) 포함. frame가 있는 TD는 라벨 숨김 (내부 frame가 자체 라벨을 가짐).
- **속성 주입**: 테두리, 배경색, padding 등 TD 속성은 `selectedLayouts`에 포함된 TD 요소에 직접 주입된다.
- **하위 frame가 있는 TD**: TD 자체가 선택되지 않음. `_findSelectableFrameFromEvent`와 `_findEditableFrameFromEvent`는 하위 frame가 있는 TD를 만나면 TD가 아닌 내부 frame를 반환.
- **요소 추가 시 selection 이동**: 빈 TD가 선택된 상태에서 `appendChildData`로 frame가 추가되면, TD 선택을 해제하고 새 frame를 선택 (`clearLayoutSelection` + `selectLayout(newFrame)`).
- **빈 셀 멀티선택 제약 (일반/캡처 모드 `_onMouseDown`)**: `Ctrl+클릭` 멀티선택에서 **빈 셀(TD)은 추가 선택에서 거부**된다 — 빈 TD는 단일 선택 대상으로만 의미가 있고, 프레임 속성 일괄 주입 대상이 아니므로 멀티선택에 넣지 않는다. 일반 셀(내부 frame가 있는 TD)을 `Ctrl+클릭`하면 **기존 선택에 포함된 빈 TD가 있으면 해당 TD만 선택 해제**된다. TD 클릭 경로는 `_setMultiSelect` 처리 후 `_suppressLayoutClick()`으로 후속 클릭이 레이아웃 선택을 덮어쓰지 않게 차단한다 (reparent 모드 동일).

### 10.4 상위 요소 선택 화살표 (_selectParent)

TD 내부 frame의 type-label에 있는 parent-btn(상위 선택 화살표)을 클릭하면:
- `_selectParent()`는 parentElement 체인을 따라 올라가 첫 번째 `LayoutFrameElement`를 찾는다
- 체인: frame → TD → TR → table → table parent frame
- 찾은 frame를 `selectLayout()`으로 선택

빈 TD의 type-label에 있는 parent-btn도 동일하게 동작한다:
- 체인: TD → TR → table → table parent frame
- `clearLayoutSelection(false)` + `selectLayout(parent)` + hover 복원

### 10.5 appendChildData

`td.appendChildData(child)`:
- `_layoutStructure()`를 먼저 호출하여 TD의 `GridCalculatorEngine` columnCoords를 갱신한다
- 새 frame를 생성하고 `frame.data = child`를 설정 (전체 초기화 파이프라인 실행)
- frame를 TD에 appendChild
- **빈 TD에서 요소 추가 시 selection 이동**: 추가 전 빈 TD였고 TD가 `selectedLayouts`에 포함되어 있으면, `clearLayoutSelection(false)` + `selectLayout(newFrame)`로 selection을 새 frame로 이동

### 10.6 TD에 요소 삽입/배치/재부모 룰

table frame(`contentType === 'table'`)에는 다른 요소를 추가할 수 없다. 모든 컨트롤러(InsertController, PlaceGunController, LayoutEditController)에서 `contentType === 'table'`인 frame를 후보에서 제외한다.

TD에 요소를 삽입/배치/재부모할 때의 룰:

| 시나리오                | absolute position   | static position                                         |
| ----------------------- | ------------------- | ------------------------------------------------------- |
| **요소 생성 (드래그 삽입)** | 제한 없음 (기존 룰) | 비어있는 TD만, 드래그 frame ≤ TD 크기, 위반 시 거부       |
| **요소 패턴 (PlaceGun)**    | 제한 없음           | 비어있는 TD만, 크기 무관, `left=0,top=0,width=1,height=1` |
| **Reparent**                | 제한 없음           | static 자식이 없는 TD만, 크기 무관, `left=0,top=0,width=1,height=1` |
| **Preview (드래그 중)**     | 기존 룰             | TD 위에서 TD bounding rect에 스냅 (grid line 무시)      |

- **비어있는 TD**: `td.items.length === 0` (자식 frame가 없는 TD)
- **static 자식이 없는 TD**: `td.items.every(item => item.position !== 'static')` (빈 TD이거나 absolute frame만 가진 TD). Reparent 타겟으로 지정 가능한 TD는 static position 자식 frame가 없어야 한다 — static frame는 TD content 영역에 100%로 자동 맞춤되므로 두 개 이상共存할 수 없기 때문이다.
- **static frame auto-fill**: TD에 static frame를 삽입하면 `left=0, top=0, width=1, height=1`로 설정되어 TD content 영역에 자동 맞춤됨
- **요소 생성 시 크기 검증**: 드래그한 frame의 mm 크기가 TD의 `model.editableWidth`/`model.contentHeight`를 초과하면 거부 (cleanup, no insertion)
- **Preview 스냅**: static 모드에서 드래그 중 TD 위에 있으면, preview rect를 TD의 bounding rect에 클램핑 (grid line 스냅 무시)
- **Reparent 모드에서 TD 내부 frame 드래그**: reparent 모드(`layoutEditType === 'reparent'`)에서 TD 내부 frame를 드래그하면 셀 블록 drag 대신 frame reparent drag가 실행된다. `LayoutSelectionController._onMouseDown`은 reparent 모드에서 cell drag 시작을 건너뛰고 `LayoutEditController._onMouseDown`이 frame drag를 처리하도록 이벤트 전파를 막지 않는다. `LayoutEditController._onMouseDown`도 reparent 모드에서는 셀 블록 갱신 처리를 건너뛴다.

---

## 11. 이벤트 처리 및 충돌 방지

### 11.1 keydown 이벤트 흐름

```
window capture (page.element.ts _onWindowKeyDown)
  → F5: layoutEditMode && (inTable || hasSelectedFrameInTd) → preventDefault
  → Alt+arrow: hasSelectedFrameInTd → preventDefault (모든 table 순회)
  ↓
document capture (table.element.ts _onTableKeyDown)
  → inTable || hasSelectedLayoutInTd → handleKeyDown → stopPropagation if handled
  ↓
target element (기본 동작 또는 무시)
```

**window keydown 블로커** (`page.element.ts`):
- F5: `layoutEditMode`가 true이고, 이벤트가 table 내부에서 발생했거나 TD 내부 frame가 선택되어 있을 때만 `preventDefault`
- Alt+arrow: TD 내부 frame가 선택되어 있을 때만 `preventDefault` (모든 table 순회하여 selection 확인)
- table 외부에서는 브라우저 기본 동작이 차단되지 않는다

**document keydown 핸들러** (`table.element.ts _onTableKeyDown`):
- `inTable` (이벤트 target이 table 내부) 또는 `hasSelectedLayoutInTd` (TD 내부 frame **또는 빈 셀의 TD 자체** 선택)인 경우만 `handleKeyDown` 호출. 빈 셀은 TD 자체가 선택 대상이므로 `LayoutFrameElement`뿐 아니라 `LayoutTableCellElement`도 게이트 검사에 포함한다 — frame-only 검사는 빈 셀에서 F5/F7/F8을 차단한다.
- `handleKeyDown`이 true를 반환하면 `stopPropagation()`으로 전파 중단

### 11.2 mousedown 이벤트 흐름

```
document capture (LayoutSelectionController._onMouseDown) — 항상 활성
  → table-resize-handle 체크 → return
  → table cell block 처리 (kc.selection 활성 시)
  → table cell block 클리어 (모든 table 순회)
  → _findSelectableFrameFromEvent → frame 찾으면 return
  → table 영역이면 marquee 시작 안 함
  → marquee 시작 (빈 영역)
  ↓
document capture (LayoutEditController._onMouseDown) — layoutEditMode 시 활성
  → table-resize-handle 체크 → return
  → table cell block 처리 (kc.selection 활성 시) → stopPropagation
  → _findEditableFrameFromEvent → frame 찾으면 drag/resize 시작
```

**등록 순서**: `LayoutSelectionController`가 `EditManager` 생성자에서 먼저 등록, `LayoutEditController`가 `layoutEditMode` setter에서 나중에 등록. 같은 element에 같은 phase로 등록된 리스너는 등록 순서대로 실행.

### 11.3 pointerdown (table resize)

`table.element.ts`의 `_startTableResize`는 table element 자체에 `pointerdown` 리스너로 등록. resize handle의 `pointer-events: auto`로 이벤트를 수신하고, `composedPath()`에서 handle을 찾아 리사이즈를 시작한다.

### 11.4 모드 전환 시 셀 블록 처리

`_onModeChange`:
- `layoutEditMode`가 true → `_activateTableEditing()` → `layout()` (resize handle 렌더링)
- `layoutEditMode`가 false → `_deactivateTableEditing()`:
  - resize state 취소, resize handle/layer 제거
  - `_resizeListenerRegistered = false` (재활성화 시 리스너 재등록 보장)
  - `layout()` 호출 (handle 제거 반영)
  - **셀 블록 selection은 클리어하지 않음** — ESC나 외부 클릭으로 별도 해제 필요

### 11.5 _collectTextFrames (텍스트 리플로우)

> **일반 렌더링 및 오버랩 회피 최적화 전략은 `docs/PERFORMANCE.md`를 참조.** 이 절은 테이블 특화 리플로우 수집을 다룬다.

`LayoutEditController._collectTextFrames`는 frame drag/resize 시 영향받는 textFrame를 수집하여 재렌더링한다. table 내부 textFrame도 포함되도록 `'table'` 타입 재귀 처리가 추가되어 있다:

```typescript
if (element.type === 'table') {
  for (const tr of (element as LayoutTableElement).items) {
    for (const td of tr.items) {
      for (const frame of td.items) {
        this._collectTextFrames(frame, set);
      }
    }
  }
}
```

이렇게 하지 않으면 frame drag/resize 시 table 내부 textFrame의 텍스트 textWrap이 갱신되지 않는다.

---

## 12. 구현 제약사항 및 한계

### 12.1 셀 내용은 반드시 frame로 감싸야 함

`TableCellData.children`은 `FrameData[]`만 허용한다. textFrame/image/table을 직접 넣을 수 없고 반드시 frame로 감싸야 한다. 이는 TD의 `GridCalculatorEngine`가 frame 배치 컨텍스트로 동작하기 위함이다.

### 12.2 셀 블록 모드는 모달 서브 상태

셀 블록 활성 시(`kc.selection != null`), TD 내부 frame의 마우스 drag/resize가 차단된다. `_onMouseDown`에서 `preventDefault()` + `stopPropagation()`을 호출하기 때문이다. 이는 의도된 동작이다 — 셀 블록 모드는 grid 구조 조작(merge/resize)에 집중하고, frame drag는 ESC로 셀 블록을 종료한 후 수행해야 한다.

### 12.3 테이블은 부모 frame를 가득 채움

테이블은 부모 frame의 content 영역(frame width/height - padding)을 가득 채운다. row heights의 합은 containerHeight에 맞춰 정규화되고, col widths의 합은 containerWidth에 맞춰 정규화된다. 개별 행/열의 크기를 독립적으로 설정할 수 없다 — 항상 비율로 동작한다.

부모 frame의 width/height가 변경되면 `LayoutFrameElement.layout()` 끝에서 자식 `LayoutTableElement`의 `layout()`을 호출하여 내부 셀 크기를 재계산한다. `table._layoutStructure()`는 부모의 `absWidth`/`absHeight`에서 padding을 뺀 contentWidth/contentHeight를 기반으로 `resolveTableGrid()`를 다시 실행하므로, 부모 크기 변경 시 모든 셀의 비율이 유지되며 전체 스케일만 조정된다.

### 12.4 MIN_TABLE_COL_WIDTH / MIN_TABLE_ROW_HEIGHT

- 열 너비 최소: 5mm (`MIN_TABLE_COL_WIDTH`)
- 행 높이 최소: 5mm (`MIN_TABLE_ROW_HEIGHT`)
- `normalizeWidths`가 이 값들을 보장하지만, 테이블 전체 크기가 너무 작으면 정규화가 불가능할 수 있다 (5mm × 열 수 > containerWidth).

### 12.5 중첩 표 지원

TD 내부 frame에 다시 표를 넣을 수 있다 (중첩 표). `_collectTextFrames`, `contentType` getter, `_selectParent` 모두 중첩 표를 재귀적으로 처리한다.

**중첩 표 이벤트 라우팅**: 각 표의 `_onTableKeyDown`은 `target.closest('x-layout-table') === this`로 검증하여 자신의 표 안의 이벤트만 처리한다. 부모 표의 `this.contains(target)`가 자식 표의 이벤트까지 true를 반환하는 것을 차단한다. `hasSelectedFrameInTd`도 TD의 owning table이 `this`인지 검증한다.

**셀 블록 좌표 검증**: `TableKeyboardController._ownsTd(td)`는 TD의 `closest('x-layout-table')`이 `this._tableEl`인지 검증한다. `_getCurrentCellCoord`와 `handleTab`은 이 헬퍼로 TD가 자신의 표에 속하는지 확인한 후 cellLabel을 좌표로 변환한다. 이 검증이 없으면 부모 표의 컨트롤러가 자식 표의 TD cellLabel(예: "A1")을 부모 표 좌표로 잘못 변환하여 셀 블록이 가장 바깥 표를 기준으로 작동한다.

**리사이즈 핸들 소유권 검증**: `_startTableResize`는 `composedPath()`에서 찾은 handle이 `this._resizeHandleEls`에 포함되는지 검증하고 `event.stopPropagation()`을 호출한다. 중첩 표에서 `composedPath()`가 shadow DOM 경계를 넘어 자식 표의 handle을 부모 표의 pointerdown 리스너까지 전달하는 것을 차단한다.

**중첩 표 크기 계산**: TD 내부 static frame의 `absHeight`는 TD의 `GridCalculatorEngine.contentHeight`를 반환한다. 일반 static frame처럼 `lineHeight * height` 공식을 적용하면 height=1(라인 수)이므로 `fontSize` 수준으로 붕괴하여, 이 frame를 부모로 하는 중첩 표의 `contentHeight`가 폰트 크기 수준으로 고장난다.

### 12.6 다중 표 처리

document 내 여러 표가 있을 때:
- 각 표는 자체 `TableKeyboardController`와 `_onTableKeyDown` 리스너를 가진다
- `_onTableKeyDown`의 `inTable` 체크(`target.closest('x-layout-table') === this`)로 자신의 표 내부 이벤트만 처리
- `hasSelectedFrameInTd`도 TD의 owning table이 `this`인지 검증하여 중첩 표에서 부모 표가 자식 표의 셀 선택을 가로채지 않도록 차단
- `handleKeyDown`에서 `_selection` 체크로 자신의 selection만 처리
- window keydown 블로커는 모든 표를 순회하여 `kc.selection`이 있는 경우 `preventDefault`

### 12.7 printPostData

`printPostData`는 엔진 전용 API로, `PageEngine.printPostData` → `FrameEngine.printPostData` → `TableEngine.printPostData` 경로로 엔진 트리에서 호출된다 — DOM에서 호출하지 않는다. `TableBorderStore.toSegments()`가 생성한 보더 선분의 좌표/크기, 대각선 정보, 배경색 정보를 mm 단위로 후처리(post-processing)용으로 수집한다.

### 12.8 F5 브라우저 새로고침 충돌

F5는 table 내부에서 셀 블록 단축키로 사용되므로, table 내부 또는 TD 내부 frame 선택 시 브라우저 새로고침을 차단한다. table 외부에서는 브라우저 새로고침이 정상 동작한다.

### 12.9 cellLabel 형식 제약

cellLabel은 `{행 알파벳}{열 번호}` 형식이어야 한다 (예: `A1`, `B3`, `AA12`). `_labelToCoord`는 정규식 `/^([A-Z]+)(\d+)$/`으로 파싱하므로, 소문자나 다른 형식의 라벨은 인식하지 못한다. 표가 26행 이상이면 `AA`, `AB`... 로 확장된다.

### 12.10 _resizeListenerRegistered 리셋

`_deactivateTableEditing`에서 `_resizeListenerRegistered = false`로 리셋하지 않으면, layoutEditMode를 토글한 후 resize handle이 표시되지만 pointerdown 리스너가 재등록되지 않아 리사이즈가 동작하지 않는다. 이 리셋은 layoutEditMode 토글 후에도 resize가 정상 동작하도록 보장한다.

### 12.11 _applyNewData에서 TR 전체 재생성

`_applyNewData`는 기존 TR을 모두 제거한 후 `table.data = newData`를 설정하고 `notifyTablePropertyChange()`를 1회 발행한다. TR 전체 재생성은 ID 기반 reconciliation으로 인한 frame shadow DOM style sheet 손상을 방지하기 위함이고, 이벤트 발행은 구조 편집의 undo 스냅샷 경계 역할을 한다. 병합/분할/삽입/삭제 후 항상 이 방식으로 데이터를 갱신한다.

### 12.12 shadow DOM styleEl stale 참조 방지

모든 레이아웃 요소(frame, TR, TD, table, textFrame, image)는 `_styleRule` 클래스 변수 대신 `_applyStyle()` 호출 시마다 `shadowRoot.querySelector('style')`로 styleEl을 직접 조회한다. styleEl이 없거나 `cssRules.length === 0`이면 재초기화한다. 이는 `table.data` reconciliation 시 새 TR/TD의 styleEl 규칙이 0개가 되는 stale 참조 문제를 원천 차단한다.

### 12.13 colspan/rowspan DOM attribute 동기화

TR은 `height` attribute를, TD는 `colspan`/`rowspan` attribute를 `observedAttributes`로 감지한다. property → attribute, attribute → property 양방향 동기화가 구현되어 있다. `data` setter에서도 attribute를 설정한다.

---

## 13. 공개 API

### 13.1 LayoutTableElement

```typescript
class LayoutTableElement extends HTMLElement {
  // 속성
  get data(): TableData;
  set data(value: TableData);

  get colWidths(): number | number[] | undefined;
  set colWidths(value: number | number[] | undefined);

  get rows(): TableRowData[];
  get gridResolution(): GridResolution | null;
  get inheritStyle(): InheritStyle | undefined;
  set inheritStyle(value: InheritStyle | undefined);

  get items(): LayoutTableRowElement[];
  get type(): 'table';
  get editManager(): EditManager | null;

  // 절대 좌표 (부모 frame에서 상속)
  get absLeft(): number;
  get absTop(): number;
  get absWidth(): number;
  get absHeight(): number;

  // 편집 제어
  get keyboardController(): TableKeyboardController | null;
  get structureEditor(): TableStructureEditor | null;
  _activateTableEditing(): void;
  _deactivateTableEditing(): void;

  // Selection overlay
  _renderSelectionOverlay(selection: TableCellSelection | null): void;
  _clearSelectionOverlay(): void;

  // 보더 면 API (셀 보더 getter/setter가 위임)
  setCellBorder(cellEngine: TableCellEngine, side: 'top'|'right'|'bottom'|'left', face: BorderFace): void;
  getCellBorder(cellEngine: TableCellEngine, side: 'top'|'right'|'bottom'|'left'): BorderFace | undefined;
  resetCellBorder(cellEngine: TableCellEngine, side: 'top'|'right'|'bottom'|'left'): void;

  // 구조 변경 알림
  notifyTablePropertyChange(): void;

  // 자식 추가
  appendChildData(child: TableRowData): LayoutTableRowElement;
}
```

### 13.2 TableKeyboardController

```typescript
class TableKeyboardController {
  get selection(): TableCellSelection | null;
  set selection(value: TableCellSelection | null);

  get active(): boolean;
  activate(): void;
  deactivate(): void;

  getSelectedCells(): LayoutTableCellElement[];
  handleKeyDown(event: KeyboardEvent): boolean;

  /**
   * Tab/Shift+Tab으로 표 내부 단락 간 포커스 이동.
   * textEditMode + focusedTextFrame이 표 내부일 때만 동작.
   * placements 정렬 순서로 순환 이동 (머지된 셀 건너뜀).
   */
  handleTab(shiftKey: boolean): boolean;

  /**
   * TD 요소를 전달하여 셀 블록 단일 선택을 설정한다.
   * TD의 cellLabel에서 좌표를 추출하여 selection을 설정하고 overlay를 갱신한다.
   * 같은 문서(EditManager.docEl 하위) 내 다른 테이블의 기존 selection은 해제한다.
   * — EditManager는 per-document 인스턴스이므로 다른 문서의 테이블은 간섭하지 않는다.
   */
  selectCell(td: LayoutTableCellElement): void;

  // 구조 편집 (selection 가드 — selection이 null이면 return)
  handleMerge(): void;
  insertRowBelow(): void;
  insertRowAbove(): void;
  insertColRight(): void;
  insertColLeft(): void;
  deleteRow(): void;
  deleteCol(): void;
}
```

### 13.3 TableStructureEditor

```typescript
class TableStructureEditor {
  // 병합/해제 — 모든 구조 편집 메서드는 _applyNewData()로 데이터를 갱신하며,
  // 갱신 시 notifyTablePropertyChange()를 발행하여 undo 스냅샷 경계가 된다 (§7.7).
  mergeCells(selection: TableCellSelection): void;
  unmergeCell(cellCoord: CellCoord): void;

  // 행/열 삽입
  insertRowBelow(): void;
  insertRowAbove(): void;
  insertColRight(): void;
  insertColLeft(): void;

  // 행/열 삭제
  deleteRow(): void;
  deleteCol(): void;

  // 너비/높이 균등 분할
  equalizeWidth(selection: TableCellSelection): void;
  equalizeHeight(selection: TableCellSelection): void;

  // 레거시 API (호환성 유지)
  insertRowOrCol(target: 'row' | 'col', index?: number, count?: number, size?: number): void;
  deleteRowOrCol(target: 'row' | 'col', index?: number, count?: number): void;
}
```

### 13.4 LayoutTableCellElement

```typescript
class LayoutTableCellElement extends HTMLElement {
  get data(): TableCellData;
  set data(value: TableCellData);

  get colspan(): number;
  set colspan(value: number);
  get rowspan(): number;
  set rowspan(value: number);

  get cellLabel(): string;
  get cellLabels(): string[];

  get borderTopWidth(): number | undefined;
  set borderTopWidth(value: number | undefined);
  // 보더 getter/setter — 부모 테이블 면 저장소에 위임
  // 병합 셀에서 여러 면을 덮는 경우, 값이 섞여 있으면 getter가 undefined 반환
  get borderTopWidth(): number | undefined;
  set borderTopWidth(value: number | undefined);
  get borderTopColor(): string | undefined;
  set borderTopColor(value: string | undefined);
  get borderTopStyle(): FrameBorderStyle | undefined;
  set borderTopStyle(value: FrameBorderStyle | undefined);
  get borderRightWidth(): number | undefined;
  set borderRightWidth(value: number | undefined);
  get borderRightColor(): string | undefined;
  set borderRightColor(value: string | undefined);
  get borderRightStyle(): FrameBorderStyle | undefined;
  set borderRightStyle(value: FrameBorderStyle | undefined);
  get borderBottomWidth(): number | undefined;
  set borderBottomWidth(value: number | undefined);
  get borderBottomColor(): string | undefined;
  set borderBottomColor(value: string | undefined);
  get borderBottomStyle(): FrameBorderStyle | undefined;
  set borderBottomStyle(value: FrameBorderStyle | undefined);
  get borderLeftWidth(): number | undefined;
  set borderLeftWidth(value: number | undefined);
  get borderLeftColor(): string | undefined;
  set borderLeftColor(value: string | undefined);
  get borderLeftStyle(): FrameBorderStyle | undefined;
  set borderLeftStyle(value: FrameBorderStyle | undefined);

  get backgroundColor(): string | undefined;
  set backgroundColor(value: string | undefined);
  get backgroundOpacity(): number | undefined;
  set backgroundOpacity(value: number | undefined);

  get diagonals(): Array<'tl-br' | 'tr-bl'> | undefined;
  set diagonals(value: Array<'tl-br' | 'tr-bl'> | undefined);

  get paddingTop(): number;
  set paddingTop(value: number);
  // paddingRight, paddingBottom, paddingLeft 동일

  get items(): LayoutFrameElement[];
  get contentType(): 'frame' | 'text-frame' | 'image' | 'table' | undefined;
  get contentElement(): LayoutFrameElement | LayoutTextFrameElement | LayoutImageElement | null;

  // 절대 좌표 (부모 TR 기준 + 자체 _x/_y/_width/_height)
  get absLeft(): number;
  get absTop(): number;
  get absWidth(): number;
  get absHeight(): number;

  appendChildData(child: FrameData): LayoutFrameElement;
}
```

### 13.5 LayoutTableRowElement

```typescript
class LayoutTableRowElement extends HTMLElement {
  get data(): TableRowData;
  set data(value: TableRowData);

  get height(): number;
  set height(value: number);

  get rowIndex(): number;
  get rowLabel(): string;

  get items(): LayoutTableCellElement[];
  get type(): 'tr';

  // 절대 좌표 (부모 table 기준 + 자체 _y/_width/_height)
  get absLeft(): number;
  get absTop(): number;
  get absWidth(): number;
  get absHeight(): number;

  appendChildData(child: TableCellData): LayoutTableCellElement;
}
```

---

## 14. 상수

```typescript
const Z_INDEX_TABLE_SELECTION = 99989;  // selection overlay
const Z_INDEX_TABLE_BORDER = 99990;     // border-collapse 레이어
const Z_INDEX_TABLE_DIAGONAL = 99991;   // 대각선
const Z_INDEX_TABLE_RESIZE = 99992;     // resize handle

const MIN_TABLE_COL_WIDTH = 5;           // mm
const MIN_TABLE_ROW_HEIGHT = 5;          // mm
const TABLE_KEYBOARD_RESIZE_STEP = 1;    // mm (Alt+arrow)

const HIT_WIDTH = 8;                     // px (resize handle 히트 영역)
```

---

## 15. 요소 삽입 모드를 통한 테이블 생성

### 15.1 InsertMode 확장

`InsertType`에 `'table'`이 추가되었다. `InsertMode`에 `tableRows`/`tableCols`/`tableFillCells` optional 필드가 추가되었다.

```typescript
interface InsertMode {
  type: 'frame' | 'text' | 'text-frame' | 'image' | 'table';
  position: 'absolute' | 'static';
  tableRows?: number;        // 기본값 3
  tableCols?: number;        // 기본값 3
  tableFillCells?: boolean;  // 기본값 true — false면 빈 셀(children: [])로 생성
  tableHeightMode?: TableRowHeightMode; // 'at-least'면 모든 행이 자동 확장 기본 (생략 시 고정)
}
```

### 15.2 테이블 생성 동작

`InsertController._createElement`에서 `mode.type === 'table'`일 때:
- `buildTableData(rows, cols, fillCells, heightMode?)`로 `TableData` 생성 — `src/edit/insert-table-data.ts` 단일 소스
- `tableFillCells !== false`(기본값)이면 각 셀은 빈 frame(빈 textFrame 포함)를 자식으로 가짐
- `tableFillCells === false`면 각 셀은 빈 셀(`children: []`)로 생성 — 사용자가 직접 셀에 요소를 삽입해야 함
- 행 높이 기본값: 5mm
- 행 높이 모드: `tableHeightMode: 'at-least'`일 때만 모든 행에 `heightMode: 'at-least'`(최소 높이 이상 자동 확장) 기록 — 미전달/'exact'는 키 미기록(고정 높이)
- 열 너비: 자동 균등 분할 (생성 후 `colWidths`로 조정 가능)
- frame의 `children`에 `TableData`를 설정

### 15.3 사용 방법

```typescript
// 기본값 (3행 3열, 셀을 textFrame로 채움)으로 테이블 생성
editManager.insertMode = { type: 'table', position: 'static' };

// 5행 4열 테이블 생성
editManager.insertMode = { type: 'table', position: 'static', tableRows: 5, tableCols: 4 };

// absolute 위치에 테이블 생성
editManager.insertMode = { type: 'table', position: 'absolute', tableRows: 2, tableCols: 2 };

// 빈 셀로 테이블 생성 (셀에 textFrame frame를 채우지 않음)
editManager.insertMode = { type: 'table', position: 'static', tableRows: 3, tableCols: 3, tableFillCells: false };
```

드래그로 영역을 그린 후 mouseup하면 해당 영역에 테이블이 생성된다. `tableRows`/`tableCols`를 생략하면 기본값(3×3)이, `tableFillCells`를 생략하면 `true`가 사용된다. 생성 후 `insertRowBelow`/`insertColRight`/`deleteRow`/`deleteCol` 등으로 행/열을 조정할 수 있다.

---

## 16. 행 높이 자동 확장·다중 페이지 스레딩 편집

- **행 높이 모드 및 표 옵션 (`TableStructureEditor`)**:
  - `setRowOptions(rowIndices, { height, heightMode, maxHeight, keepWithNext, breakBefore })`
  - `setTableOptions({ rowSizing, headerRowCount, footerRowCount })`
- **오버셋 포트 및 스레딩 연결 (`frame.element.ts`, `thread-link-controller.ts`, `edit-manager.ts`)**:
  - 직계 자식이 단일 `x-layout-table`인 프레임은 텍스트 프레임과 동일한 규격의 `data-thread-port` (`in` / `out`)를 표시하며, 오버셋 시 빨간 `+` 배지가 나타난다.
  - `out` 포트를 드래그해 빈 프레임 또는 다른 표 프레임에 연결하면 `EditManager.linkTableFrames()`가 `DocumentData.tableStories`에 추가하고 전체 체인을 재분배한다.
- **조각 편집 역매핑**:
  - `TableStructureEditor._applyNewData()`는 `EditManager.syncTableStoryFragment()` → `LayoutDocumentElement.syncTableStoryFromFragment()` → `DocumentEngine.syncTableStoryFromFragment()`를 통해 2페이지 이후 조각의 구조/셀 변경을 마스터 `TableData`에 역반영한다.
- **행 높이 리사이즈 핸들 (`table.element.ts`)**:
  - `rowSizing === 'natural'` 또는 `heightMode === 'at-least'` 행의 경계 드래그 시, 아래 행의 높이를 빼앗지 않고 해당 행의 `height`(=`minHeight`)만 독립 갱신한다.