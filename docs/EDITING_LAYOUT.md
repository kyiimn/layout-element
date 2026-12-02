# layout-element 레이아웃 편집 모드 상세 명세



> 작성 기준: `src/edit/edit-manager.ts`, `src/edit/layout-edit-controller.ts`, `src/edit/frame-geometry-strategy.ts`, `src/edit/layout-selection-controller.ts`, `src/components/layout/frame.element.ts`, `src/react/hooks/use-edit-manager.ts`
>
> 본 문서는 `layout-element` 라이브러리의 레이아웃 편집 모드 기능, 공개 API, 선택 동작, 드래그-이동, 스냅-그리드, 경계 클램핑, 텍스트 회피(리플로우), ESC 취소, 시각적 피드백, React 연동 방법을 상세히 기술한다.
>
> **관련 문서**:
> - **`EDITING_INSERT.md`**: 삽입 모드(`InsertController`) 상세 명세 — API, 대상 컨테이너 찾기 알고리즘, 요소 생성, 좌표 변환, 미리보기, ESC 취소
> - **`EDITING_EVENTS.md`**: `EditManager` 이벤트 상세 명세 — 모든 11개 이벤트 타입의 payload, 발생 트리거, 재진입 보호, 클릭 억제 플래그
> - **`EDITING_TEXT.md`**: 텍스트 편집 모드 상세 명세

---

## 1. 개요 (Overview)

레이아웃 편집 모드는 `<x-layout-frame>` 요소를 시각적으로 선택하고 드래그하여 이동할 수 있는 기능이다. 텍스트 편집 모드(`editableText`)가 단락 내부의 텍스트를 수정하는 기능이라면, 레이아웃 편집 모드는 레이아웃 구조 요소 자체를 선택·이동하는 기능이다. `<x-layout-page>`는 레이아웃 편집 대상이 아니며, 오직 `<x-layout-frame>`만 편집 대상이 된다.

편집 모드는 `EditManager`의 글로벌 `layoutEditMode`와 필터(`editableRoles`, `editableFrameIds`)를 통해 문서 단위로 제어한다. 개별 `<x-layout-frame>`의 `editableLayout` 속성은 DOM 속성/커서 표시용이며, 실제 판단은 `EditManager.isFrameEditable()`이 수행한다.

### 1.1 레이아웃 편집 모드 아키텍처

`EditManager.layoutEditMode = true`로 설정되면:

1. **모드 스위칭**: `layoutEditMode = true`는 `textEditMode`를 `false`로, `insertMode`를 `null`로 전환한다. 반대로 `textEditMode = true`는 `layoutEditMode`를 `false`로, `insertMode`를 `null`로 전환한다. `insertMode`가 활성화되면 `layoutEditMode`와 `textEditMode` 모두 `false`가 된다.
2. **전역 필터 활성화**: `editableRoles`와 `editableFrameIds`에 맞는 frame가 편집 가능 상태로 전환된다.
3. **중앙 집중형 이벤트 처리**: `LayoutEditController`가 문서(document) 수준에서 `mousedown`을 캡처 단계로 감지하여, 편집 가능한 frame에 한해 선택, 드래그, 리사이즈를 처리한다.
4. **선택 처리**: `LayoutSelectionController`가 문서(document) 수준에서 `click`을 캡처 단계로 감지하여 선택 가능한 frame의 클릭 선택을 처리한다. 레이아웃 편집 모드에서 편집 가능한 frame의 `click`은 `LayoutEditController`가 `mousedown`에서 이미 처리하므로 중복 선택을 방지하기 위해 건너뛴다.
4. **시각적 피드백**: 선택된 요소에 `selected` 속성이 설정되고, Shadow DOM의 `:host([selected])` 규칙에 의해 빨간색 `box-shadow`가 표시된다. `editableLayout` 속성이 켜진 frame에는 `hovered` 상태로 파란색 외곽선이 표시된다.
5. **드래그 이동**: 선택된 요소를 마우스로 드래그하여 이동할 수 있다.
6. **크기 조정**: 선택된 요소의 가장자리·모서리에 리사이즈 핸들이 표시되며, 핸들을 드래그하여 크기를 조정할 수 있다. 단, 독립 직선 프레임(`shape === 'line'`)은 8방향 사각 핸들 대신 시작점(`data-handle="start"`)·끝점(`data-handle="end"`) **2-엔드포인트 핸들**만 표시되며, 한쪽 끝점을 드래그하면 반대쪽 끝점을 고정 앵커로 삼아 길이·각도(`rotation`)를 재계산한다(드래그 중 Shift 45° 제약 및 1D/2D 스마트 가이드 스냅 지원). 선 프레임은 reparent 드롭 대상 컨테이너에서 제외된다.
7. **텍스트 리플로우**: 드래그 중 주변 단락이 실시간으로 텍스트를 다시 배치하여 이미지/프레임를 회피한다.
8. **ESC 취소**: 드래그/리사이즈 중 ESC 키를 누르면 이동/크기 변경이 취소되고 시작 전 상태로 복원된다.
9. **이벤트 전파 차단**: `LayoutEditController`는 클릭 이벤트를 `stopPropagation()`하여 부모 요소까지 선택이 전파되지 않도록 한다.

```
┌─────────────────────────────────────────────────────────────────────┐
│ <x-layout-page>                                                  │
│   ┌────────────────────┐    ┌────────────────────┐                  │
│   │ <x-layout-frame      │    │ <x-layout-frame      │                  │
│   │  role="title"      │    │  role="body"       │                  │
│   │  [selected]        │    │  [hovered]         │                  │
│   │  cursor: grab ↄ   │    │  cursor: grab ↄ    │                  │
│   └────────────────────┘    └────────────────────┘                  │
│                                                                      │
│  EditManager (per-document instance)                                             │
│  ├── layoutEditMode: boolean                                         │
│  ├── editableRoles: ReadonlySet<FrameRole> | null                      │
│  ├── editableFrameIds: ReadonlySet<string> | null                      │
│  ├── editableRootId: string | null                                    │
│  ├── selectableRoles: ReadonlySet<FrameRole> | null                     │
│  ├── selectableFrameIds: ReadonlySet<string> | null                     │
│  ├── selectableRootId: string | null                                   │
│  ├── setEditableRootId(id) / setSelectableRootId(id)                  │
│  ├── isFrameEditable(frame) / isFrameSelectable(frame)                        │
│  ├── selectedLayouts: LayoutElement[]                               │
│  ├── selectLayout()                                                  │
│  ├── clearLayoutSelection(preserveFocusedFrame?)                        │
│  ├── setEditableRoles(roles) / setSelectableRoles(roles)              │
│  ├── setEditableFrameIds(ids) / setSelectableFrameIds(ids)                │
│  └── layoutSelectionChange event                                     │
│                                                                      │
│  LayoutSelectionController (선택 전용)                                  │
│  ├── document-level click (capture)                                    │
│  ├── isFrameSelectable → 선택 가능 frame 클릭 시 selectLayout 호출          │
│  ├── 빈 영역 클릭(문서 내부) → clearLayoutSelection(false) (모든 선택 해제) │
│  └── 편집 모드 + 편집 가능 frame 클릭 → 건너뜀 (mousedown에서 이미 처리)   │
│                                                                      │
│  LayoutEditController (편집 전용)                                        │
│  ├── document-level mousedown (capture)                                │
│  ├── drag state per frame: Map<LayoutFrameElement, FrameDragState>          │
│  ├── resize state per frame: Map<LayoutFrameElement, FrameResizeState>    │
│  ├── _computeNewPosition() / _computeNewSize()                        │
│  ├── ESC cancel                                                      │
│  └── affected textFrame rerender                                    │
└─────────────────────────────────────────────────────────────────────┘
```

---

## 2. API

### 2.1 Vanilla (Custom Element) API

#### 글로벌 레이아웃 편집 모드 (`EditManager.layoutEditMode`)

레이아웃 편집 모드는 per-document `EditManager`의 글로벌 상태로 제어한다.

```typescript
const manager = layoutDocEl.editManager;

// 기본 이동 모드(move): 부모 내부에서만 이동 (경계 클램핑 적용)
manager.layoutEditMode = true;

// 부모 변경 모드(reparent): frame를 다른 컨테이너로 옮기거나 부모 밖으로 빼낼 수 있음
manager.layoutEditMode = { type: 'reparent' };

// 비활성화
manager.layoutEditMode = false;

// 현재 편집 타입 조회
console.log(manager.layoutEditType); // 'move' | 'reparent'
```

`layoutEditMode`가 `true`(또는 `{ type: ... }`)가 되면 `EditManager`는 문서 안의 모든 `<x-layout-frame>`를 순회하며, `isFrameEditable(frame)` 결과에 따라 각 frame의 `editableLayout` 속성을 갱신한다. `false`로 설정되면 모든 frame의 `editableLayout` 속성이 `false`가 된다. **선택 컨트롤러(`LayoutSelectionController`)는 레이아웃 편집 모드와 무관하게 항상 부착되어 있으며**, 삽입 모드를 제외하면 항상 동작한다. 단, **선택 가능 여부(`isFrameSelectable`)는 `selectableRoles`/`selectableFrameIds`가 `null`일 때 `editableRoles`/`editableFrameIds`를 fallback으로 사용**하므로, 편집 필터를 설정하면 선택 필터도 같이 좁아진다. 자세한 내용은 [선택 필터](#선택-필터-setselectableroles-roles--setselectableframeids-ids--setselectablerootidid) 섹션을 참조.

**필터 좁힘 시 선택 자동 해제**: `layoutEditMode` setter, `setEditableRoles()`, `setEditableFrameIds()`, `addEditableFrame()`, `removeEditableFrame()`, `setEditableRootId()` 호출 시, 필터 변경으로 인해 더 이상 `isFrameSelectable()`을 통과하지 못하게 된 선택된 frame는 자동으로 선택 해제된다. `layoutSelectionChange` 이벤트가 발생한다. 포커스된 textFrame의 부모 frame는 텍스트 편집 포커스 유지를 위해 보존된다.

**기본적으로 모든 frame가 허용된다.** `layoutEditMode`만 켜고 `editableRoles`와 `editableFrameIds`를 모두 `null`로 두면 Root 제한(`setEditableRootId`)과 lock·숨김을 제외한 모든 frame가 편집·선택 가능하다. 편집을 막으려면 `layoutEditMode`를 `false`로 설정하거나, `editableRoles`/`editableFrameIds`를 지정해 허용 범위를 좁혀야 한다. frame의 `lock` 속성이 `true`이거나 조상 frame 중 하나라도 lock이면 해당 frame와 하위 요소는 항상 편집·선택 모두 불가이다. `visible === false`(숨김)도 동일하게 프레임과 하위 전체를 편집·선택·이벤트에서 제외한다.

> **⚠️ 주의: `setEditableRoles`는 선택에도 영향을 준다**
>
> `selectableRoles`가 `null`인 상태에서 `setEditableRoles(['none'])`을 호출하면, `isFrameSelectable()`이 `editableRoles`를 fallback으로 사용하여 `role='none'`인 frame만 선택 가능해진다. 즉, `role='title'`, `role='body'`, `role='group-article'` 등 명시적 역할이 부여된 frame는 편집뿐 아니라 **선택도 불가능**해진다.
>
> **편집은 제한하되 선택은 모든 frame에 허용하려면**, 선택 전용 필터를 명시적으로 설정해야 한다:
>
> ```typescript
> manager.setEditableRoles(['none']);           // 편집: role='none'만
> manager.setSelectableRoles(null);             // 선택: 편집 필터 fallback → 같이 제한됨
>
> // 대안: 선택은 모든 역할 허용 (편집 필터를 덮어씀)
> manager.setSelectableRoles(['none', 'title', 'body', 'group-article', 'image', 'caption', 'header', 'ad']);
> ```
>
> 또는 편집과 선택 모두 모든 frame에 허용하려면 `setEditableRoles(null)`을 사용한다.

**하위 호환**: `true`는 `{ type: 'move' }`와 동일하다. 기존 `boolean` API를 그대로 사용할 수 있다.

#### 역할 기반 필터: `setEditableRoles(roles)` / `editableRoles`

```typescript
manager.setEditableRoles(['body', 'title', 'none']);
console.log(manager.editableRoles); // ReadonlySet<FrameRole> | null

// 제한 해제
manager.setEditableRoles(null);
```

| 매개변수 | 타입 | 설명 |
|----------|------|------|
| `roles` | `FrameRole[] \| null` | 편집을 허용할 역할 목록. `null`이면 역할 기반 제한 없음 |

`FrameRole`에 `'none'`이 추가되었다. `frame.role`이 설정되지 않았을 때는 `'none'`을 반환한다. 역할 미지정 frame도 편집하려면 `'none'`을 목록에 포함해야 한다.

> **⚠️ 선택에 미치는 부작용**: `setEditableRoles()`로 편집 역할을 제한하면, `selectableRoles`가 `null`일 때 `isFrameSelectable()`이 `editableRoles`를 fallback으로 사용하므로 **선택도 같은 역할로 제한**된다. 편집은 제한하되 선택은 모든 frame에 허용하려면 `setSelectableRoles()`로 선택 전용 필터를 별도로 설정해야 한다. 자세한 내용은 [선택 필터](#선택-필터-setselectableroles-roles--setselectableframeids-ids--setselectablerootidid) 섹션을 참조.

#### ID 기반 필터: `setEditableFrameIds(ids)` / `editableFrameIds` / `addEditableFrame(id)` / `removeEditableFrame(id)`

```typescript
manager.setEditableFrameIds(['frame-1', 'frame-2']);
manager.addEditableFrame('frame-3');
manager.removeEditableFrame('frame-1');
console.log(manager.editableFrameIds); // ReadonlySet<string> | null

// 제한 해제
manager.setEditableFrameIds(null);
```

| 매개변수 | 타입 | 설명 |
|----------|------|------|
| `ids` | `string[] \| null` | 편집을 허용할 frame ID 목록. `null`이면 ID 기반 제한 없음 |
| `id` | `string` | `addEditableFrame`/`removeEditableFrame`로 개별 추가/제거할 frame ID |

#### `isFrameEditable(frame)` — 중앙 판별 함수

```typescript
const editable = manager.isFrameEditable(frame); // boolean
```

판별 규칙은 AND 기반이다:

1. `layoutEditMode`가 `true`여야 한다.
2. frame 자체 또는 조상 frame 중 lock이 설정된 것이 있으면 `false`를 반환한다. lock은 frame와 그 내부의 모든 하위 요소를 편집에서 제외한다.
2-1. frame 자체 또는 조상 frame 중 숨김(`visible === false`)이 있으면 `false`를 반환한다. 숨김은 선택·드래그·리사이즈·텍스트/이미지 편집 진입 전부에서 제외된다 (`ENGINE.md` §16, R-V5).
3. `editableRootId`가 지정된 경우, frame가 해당 Root frame 내부의 자손이어야 한다. Root frame 자체는 편집 불가하며 컨테이너 역할만 한다.
4. `editableRoles`가 설정되어 있으면 frame의 `role`이 그 안에 포함되어야 한다.
5. `editableFrameIds`가 설정되어 있으면 frame의 `id`가 그 안에 포함되어야 한다.
6. `editableRoles`와 `editableFrameIds`가 둘 다 `null`이면, Root 제한과 lock 제한을 제외한 모든 frame가 편집 가능하다 (모두 허용 규칙).

| `layoutEditMode` | lock/ancestor lock | Root 범위 | `editableRoles` | `editableFrameIds` | frame.role | frame.id | 결과 |
|------------------|------------------|-----------|-----------------|------------------|----------|--------|------|
| false | (any) | (any) | (any) | (any) | (any) | (any) | `false` |
| true | locked | (any) | (any) | (any) | (any) | (any) | `false` |
| true | unlocked | outside Root | (any) | (any) | (any) | (any) | `false` |
| true | unlocked | inside Root | `null` | `null` | (any) | (any) | `true` |
| true | unlocked | inside Root | `['body']` | `null` | `'body'` | (any) | `true` |
| true | unlocked | inside Root | `['body']` | `null` | `'image'` | (any) | `false` |
| true | unlocked | inside Root | `null` | `['b1']` | (any) | `'b1'` | `true` |
| true | unlocked | inside Root | `['body']` | `['b1']` | `'body'` | `'b1'` | `true` |
| true | unlocked | inside Root | `['body']` | `['b1']` | `'body'` | `'b2'` | `false` |

#### 선택 (항상 활성)

레이아웃 선택은 기본적으로 항상 활성이다. `LayoutSelectionController`는 처음부터 부착되어 있으며, 삽입 모드를 제외하면 항상 동작한다. 선택 컨트롤러의 부착 여부는 `layoutEditMode`와 독립적이지만, **개별 frame의 선택 가능 여부(`isFrameSelectable`)는 편집 필터의 영향을 받는다** — `selectableRoles`/`selectableFrameIds`가 `null`이면 `editableRoles`/`editableFrameIds`를 fallback으로 사용하므로, 편집 필터를 좁히면 선택도 같이 좁아진다.

```typescript
const manager = layoutDocEl.editManager;

// 항상 클릭 선택 가능 (삽입 모드 제외)
// 단, isFrameSelectable 통과 필요 — selectableRoles가 null이면 editableRoles를 fallback 사용
manager.selectLayout(frame);

// 레이아웃 편집 모드도 켜면 선택 + 이동/리사이즈 모두 가능
manager.layoutEditMode = true;
```

| 조건 | 선택 | 이동/리사이즈 |
|---|---|---|
| 삽입 모드 | ✗ | ✗ |
| 기본 상태 (필터 `null`) | ✓ | ✗ |
| 기본 상태 (`editableRoles` 설정) | `isFrameSelectable` 통과 시만 | ✗ |
| `layoutEditMode = true` (필터 `null`) | ✓ | ✓ |
| `layoutEditMode = true` (`editableRoles` 설정) | `isFrameSelectable` 통과 시만 | `isFrameEditable` 통과 시만 |

`LayoutSelectionController`가 항상 부착되어 있으므로 선택을 위해 별도의 모드를 켤 필요가 없다. 편집 모드가 꺼진 상태에서는 드래그/리사이즈는 시작되지 않고 클릭 선택만 처리된다. 문서의 빈 영역(frame가 아닌 곳)을 클릭하면 포커스된 frame를 제외한 선택이 해제된다.

**필터 좁힘 시 기존 선택 자동 해제**: 일반 모드에서 `editableRoles=null`로 모든 frame가 선택 가능했던 상태에서 `setEditableRoles(['none'])`을 호출하거나 `layoutEditMode = true`로 전환하면, 새 필터에서 선택 불가능해진 frame는 자동으로 선택 해제된다. 포커스된 textFrame의 부모 frame는 보존된다. `layoutSelectionChange` 이벤트가 발생한다.

#### 모드 스위칭

각 모드의 setter는 활성화 시 다른 모드를 자동으로 비활성화한다.

| 설정 | 자동 전환 |
|------|-----------|
| `layoutEditMode = true` (또는 `{ type: 'move' }`) | `textEditMode = false`, `insertMode = null` |
| `layoutEditMode = { type: 'reparent' }` | `textEditMode = false`, `insertMode = null` |
| `textEditMode = true` | `layoutEditMode = false`, `insertMode = null` |
| `insertMode = (non-null)` | `layoutEditMode = false`, `textEditMode = false` |

**편집 타입 전환**: `layoutEditMode = { type: 'reparent' }` → `layoutEditMode = true`(`{ type: 'move' }`) 처럼 타입만 변경할 때는 이미 편집 모드가 활성화되어 있으므로 다른 모드를 비활성화하지 않는다. `layoutEditType` getter로 현재 타입을 조회할 수 있다.

전환은 setter 호출을 통해 이루어지므로, 각 모드의 정리 로직(속성 해제, 커서 초기화, 컨트롤러 분리 등)이 자동으로 실행된다. 가드 `if (this._field === value) return`에 의해 무한 루프는 발생하지 않는다.

#### 선택 필터: `setSelectableRoles(roles)` / `setSelectableFrameIds(ids)` / `setSelectableRootId(id)`

선택 전용 필터는 편집 필터와 독립적으로 동작한다. **선택 전용 필터가 `null`이면 편집 필터를 fallback으로 사용**한다. 즉, `setEditableRoles(['none'])`만 호출하고 `setSelectableRoles`를 호출하지 않으면, 선택도 `editableRoles` 기준으로 필터링되어 `role='none'`인 frame만 선택 가능해진다. 편집은 제한하되 선택은 모든 frame에 허용하려면, `setSelectableRoles()`에 모든 허용 역할을 명시적으로 나열하거나, `setEditableRoles(null)`을 사용해 편집 필터 자체를 해제해야 한다.

```typescript
// 선택 전용 role 필터 설정
manager.setSelectableRoles(['body', 'title']);


// 선택 전용 frame id 필터 설정
manager.setSelectableFrameIds(['frame-1', 'frame-2']);

// 선택 전용 root 설정
manager.setSelectableRootId('root-frame');

// 제한 해제 (편집 필터를 따름)
manager.setSelectableRoles(null);
manager.setSelectableFrameIds(null);
manager.setSelectableRootId(null);
```

| 매개변수 | 타입 | 설명 |
|----------|------|------|
| `roles` | `FrameRole[] \| null` | 선택 허용할 역할 목록. `null`이면 편집 필터(`editableRoles`)를 따름 |
| `ids` | `string[] \| null` | 선택 허용할 frame ID 목록. `null`이면 편집 필터(`editableFrameIds`)를 따름 |
| `id` | `string \| null` | 선택 루트 frame ID. `null`이면 편집 루트(`editableRootId`)를 따름 |

#### `isFrameSelectable(frame)` — 선택 가능 판별 함수

```typescript
const selectable = manager.isFrameSelectable(frame); // boolean
```

`isFrameEditable()`과 달리 `layoutEditMode` 여부와 무관하게 동작한다.

판별 규칙:

1. frame 자체 또는 조상 frame 중 lock이 설정된 것이 있으면 `false`를 반환한다.
1-1. frame 자체 또는 조상 frame 중 숨김(`visible === false`)이 있으면 `false`를 반환한다 — 숨김 프레임은 선택할 수 없다.
2. 선택 전용 루트(`selectableRootId`)가 지정된 경우, frame가 해당 루트 내부의 자손이어야 한다. `null`이면 편집 루트(`editableRootId`)를 따른다.
3. 선택 전용 role 필터(`selectableRoles`)가 설정되어 있으면 frame의 `role`이 그 안에 포함되어야 한다. **`null`이면 편집 필터(`editableRoles`)를 따른다 — 이때 `editableRoles`도 `null`이어야 모든 역할이 허용된다.** `editableRoles`가 `['none']`이면 `selectableRoles`가 `null`이어도 `role='none'`인 frame만 선택 가능하다.
4. 선택 전용 ID 필터(`selectableFrameIds`)가 설정되어 있으면 frame의 `id`가 그 안에 포함되어야 한다. **`null`이면 편집 필터(`editableFrameIds`)를 따른다** — `editableFrameIds`도 `null`이어야 모든 ID가 허용된다.
5. 모든 필터가 `null`이면 lock/루트 제한을 제외한 모든 frame가 선택 가능하다. **`selectableRoles`와 `editableRoles`가 모두 `null`이어야 이 조건이 충족된다.**

| lock/ancestor lock | Root 범위 | `selectableRoles` | `selectableFrameIds` | frame.role | frame.id | 결과 |
|--------------------|-----------|-------------------|--------------------|----------|--------|------|
| locked | (any) | (any) | (any) | (any) | (any) | `false` |
| unlocked | outside Root | (any) | (any) | (any) | (any) | `false` |
| unlocked | Root 자체(`id === rootId`) | (any) | (any) | (any) | (any) | `false` |
| unlocked | inside Root | `null` | `null` | (any) | (any) | `true` |
| unlocked | inside Root | `['body']` | `null` | `'body'` | (any) | `true` |
| unlocked | inside Root | `['body']` | `null` | `'image'` | (any) | `false` |
| unlocked | inside Root | `null` | `['b1']` | (any) | `'b1'` | `true` |
| unlocked | inside Root | `['body']` | `['b1']` | `'body'` | `'b1'` | `true` |
| unlocked | inside Root | `['body']` | `['b1']` | `'body'` | `'b2'` | `false` |

> **참고**: `selectableRoles`/`selectableFrameIds`가 `null`이면 각각 `editableRoles`/`editableFrameIds`를 대신 사용한다(Row 2~3 참조). `selectableRootId`가 `null`이면 `editableRootId`를 대신 사용한다. **즉, `editableRoles`를 설정하는 것만으로 선택 범위도 같이 좁혀지는 부작용이 있다.** 편집과 선택을 독립적으로 제어하려면 `setSelectableRoles()` / `setSelectableFrameIds()`로 선택 전용 필터를 명시적으로 설정해야 한다.

#### `editableLayout` 속성 (하위 호환)

**지원 요소**: `<x-layout-frame>` (document는 레이아웃 편집 대상이 아님)

```typescript
// 활성화 (DOM 속성 + 커서 + 호버/선택 가능)
document.querySelector('x-layout-frame').editableLayout = true;

// 비활성화
element.editableLayout = false;
```

| 동작 | `<x-layout-frame>` |
|------|-------------------|
| `true` 설정 | `cursor: grab`, `editable-layout` DOM 속성 추가, 호버/선택 시각적 피드백 활성화 |
| `false` 설정 | `hovered`·`editable-layout` 제거, `cursor` 초기화. **`selected`는 제거되지 않는다** — 선택은 항상 활성 상태로 별도 토글이 없으므로 `editableLayout` 속성 변경과 무관하게 관리된다. `_unregisterLayout()`은 더 이상 호출되지 않는다 |

> **설계**: `editableLayout` 속성은 더 이상 이벤트 리스너를 직접 등록하지 않는다. `connectedCallback`은 `mouseenter`와 `mouseleave`만 등록하고, `click`/`mousedown`/리사이즈 핸들 이벤트는 `LayoutEditController`가 문서 수준에서 처리한다. 개별 frame에 `editableLayout = true`를 설정하면 `EditManager.isFrameEditable()`은 아니지만 `LayoutEditController`가 이전 버전과의 호환을 위해 여전히 편집 가능한 것으로 간주한다.

> **참고**: `<x-layout-page>`는 레이아웃 편집 대상이 아니므로 `editableLayout` 속성이 없다. 드래그와 선택은 `<x-layout-frame>`에서만 동작한다.

#### 선택 동작

| 입력 | 동작 |
|------|------|
| **단순 클릭** (선택되지 않은 frame) | 그것만 단일 선택. 기존 선택 모두 해제. `mousedown` 시점에 `_startDrag`에서 이미 `selectLayout(frame)`을 호출하여 단일 선택으로 전환. `mouseup` 단순 클릭 분기에서는 `wasSelectedOnMouseDown`이 false이므로 추가 작업 없음 (이벤트 중복 방지) |
| **단순 클릭** (이미 선택된 단일 frame) | 변화 없음 (이미 단일 선택). `mousedown`에서는 selectLayout을 호출하지 않음. `mouseup` 단순 클릭 분기에서 `isInMultiSelection`이 false이고 Ctrl이 없으므로 selectLayout 호출 생략 |
| **단순 클릭** (다중 선택 그룹의 일부 frame) | 그것만 단일 선택으로 축소. 나머지 다중 선택 해제. `mousedown`에서는 selectLayout을 호출하지 않으며 (다중 선택 그룹 유지), `mouseup` 단순 클릭 분기에서 `wasSelectedOnMouseDown === true` && `isInMultiSelection === true`이므로 `selectLayout(frame)`를 호출하여 축소 |
| **Ctrl+클릭** (선택되지 않은 frame) | 그것이 다중 선택에 추가. `mousedown` 시점에 `_startDrag`에서 `_setMultiSelect(true)` → `selectLayout(frame)`을 호출하여 추가. `mouseup`에서는 추가 작업 없음. (`wasSelectedOnMouseDown === false`) |
| **Ctrl+클릭** (이미 선택된 단일 frame) | 그것만 선택 해제 (토글). `mousedown`에서는 selectLayout 호출 안 함. `mouseup` 단순 클릭 분기에서 `isCtrlClick === true`이므로 multi-select 모드로 `selectLayout(frame)` 호출하여 토글 |
| **Ctrl+클릭** (이미 선택된 frame, 다중 선택 그룹의 일부) | 그것만 선택 해제 (토글). `mousedown`에서는 selectLayout 호출 안 함. `mouseup` 단순 클릭 분기에서 `isCtrlClick === true`이므로 multi-select 모드로 `selectLayout(frame)` 호출하여 그것만 제거 |
| **mousedown** (선택되지 않은 frame) | `_startDrag`에서 즉시 `selectLayout(frame)`을 호출. Ctrl/Meta가 눌려있으면 multi-select 모드 (다중 선택에 추가), 아니면 single-select 모드 (단일 선택으로 전환 + 기존 선택 해제). 이후 `_startLayoutDrag`가 `getTopLevelDragTargets`로 필터링할 때 이 frame만 drag 대상이 됨 |
| **mousedown** (이미 선택된 frame) | selectLayout을 호출하지 않음. 다중 선택 그룹의 일부일 수 있으므로 선택 유지. "다중 선택 그룹의 자식 frame를 끌어도 조상만 이동" 규칙 보존 |
| **mousedown + drag** (미선택 frame) | mousedown에서 그 frame만 단일 선택(또는 다중 추가)으로 전환됨. drag 시 그 frame만 이동. 기존 선택은 모두 해제됨(Ctrl 없이) 또는 유지됨(Ctrl+드래그). layoutSelectionChange 1회, layoutMove 1회 발생 |
| **mousedown + drag** (이미 선택된 frame) | mousedown에서 선택 변경 없음. drag 시 `getTopLevelDragTargets()`로 필터된 최상위 frame만 이동. layoutMove 1회 발생, layoutSelectionChange 발생 안 함 |
| **빈 영역 클릭** (문서 내부, frame가 아닌 영역) | 모든 선택 해제 (`clearLayoutSelection(false)`), 포커스 프레임도 해제, 텍스트 포커스도 blur |
| **문서 외부 클릭** (툴바 등) | 선택 유지, 포커스 유지 |
| **클릭** (이벤트 전파) | `stopPropagation()`으로 부모 요소의 클릭 이벤트 차단. 중첩된 frame를 클릭해도 상위 frame가 함께 선택되지 않음 |
| **하위 요소 클릭** | 이벤트가 하위 레이아웃 요소(frame)에서 발생한 경우, 상위 요소의 `LayoutEditController._onClick`/`LayoutEditController._onMouseDown`은 `_isEventFromDescendantLayout()` 검사로 해당 이벤트를 무시한다. 이를 통해 상위 요소가 선택된 상태에서도 하위 요소를 클릭하여 선택할 수 있다 |

#### Tab / Shift+Tab으로 selection 이동

`Tab` 키와 `Shift+Tab` 키로 선택 가능한 frame 사이를 키보드로 순환 이동할 수 있다. 이 동작은 일반 모드와 레이아웃 편집 모드 모두에서 동작하며, `<x-layout-page>`의 `_onWindowKeyDown`이 `window` capture phase에서 `Tab` 이벤트를 가로채 `EditManager.navigateByTab(shiftKey)`를 호출한다. 이벤트가 처리되면 `preventDefault()`와 `stopPropagation()`이 적용되어 브라우저 기본 Tab 포커스 이동이나 문서 내 다른 핸들러(`_onTableKeyDown` 포함)로 전파되지 않는다.

| 입력 | 동작 |
|------|------|
| **Tab** | 다음 선택 가능한 frame로 단일 선택 이동. 마지막 frame이면 첫 frame로 순환 |
| **Shift+Tab** | 이전 선택 가능한 frame로 단일 선택 이동. 첫 frame이면 마지막 frame로 순환 |
| **선택 없을 때 Tab** | 첫 번째 선택 가능한 frame를 단일 선택 |
| **선택 없을 때 Shift+Tab** | 마지막 선택 가능한 frame를 단일 선택 |
| **Tab** (insertMode) | 동작 안 함. 삽입 모드에서는 Tab 키가 레이아웃 선택 이동을 수행하지 않는다 |

**이동 순서**:

1. 선택 가능한 frame를 문서 전체에서 평탄화한 목록을 만든다.
2. 동일 깊이의 형제 frame는 `zIndex` 오름차순으로 정렬한다. `zIndex`가 같으면 DOM의 children 순서를 따른다.
3. 중첩된 frame는 부모보다 먼저 수집되지 않는다. 형제 목록을 전부 순회한 뒤 자식 frame로 재귀 들어가므로, 결과적으로 **pre-order DFS** 순서가 된다.
4. 표(`<x-layout-table>`) 내부의 frame는 셀 배치(grid row → grid col) 순서대로 수집되며, 각 셀 안의 frame는 셀 내부에서 다시 pre-order DFS로 수집된다. **빈 셀**(자식 frame가 없는 TD)은 TD 자체가 후보에 포함되어, 내용 있는 셀의 frame와 동일하게 Tab 순환에서 이동·선택된다. 빈 셀로 이동하면 `selectLayout(td)`로 TD 자체가 선택된다 (셀 클릭과 동일한 선택 시맨틱).
5. lock된 frame나 조상이 lock된 frame, 그리고 선택 필터(`selectableRoles`/`selectableFrameIds`/`selectableRootId`)를 통과하지 못하는 frame는 목록에서 제외된다. 빈 셀 TD도 동일한 lock/필터 검사를 통과해야 후보가 된다.

**선택 방식**:

- Tab 이동은 항상 **단일 선택**이다. `_setMultiSelect(true)`를 호출하지 않으므로 기존 다중 선택이 있어도 단일 선택으로 전환된다.
- 이동 대상 frame는 `EditManager.selectLayout(frame)`를 통해 선택되며, `layoutSelectionChange` 이벤트가 발생한다.
- 텍스트 편집 모드에서는 Tab/Shift+Tab이 단락(textFrame) 간 포커스를 이동시킨다. 자세한 내용은 **`EDITING_TEXT.md`**를 참조한다.

**공개 API**:

```typescript
const manager = layoutDocEl.editManager;

// 프로그래밍 방식으로 Tab 이동 시뮬레이션
manager.navigateByTab(false);  // Tab: 다음 요소
manager.navigateByTab(true);     // Shift+Tab: 이전 요소
```

| 메서드 | 시그니처 | 설명 |
|--------|---------|------|
| `EditManager.navigateByTab(shiftKey)` | `(shiftKey: boolean) => boolean` | `false`면 다음 요소로, `true`면 이전 요소로 단일 선택 이동. 이동에 성공하면 `true`, 이동할 후보가 없거나 insertMode면 `false` |

#### 드래그 이동 동작

| 입력 | 동작 |
|------|------|
| **선택된 frame에서 mousedown + drag** | 프레임를 마우스 이동 방향으로 이동. 이동 임계값 3px 초과 시 드래그로 인식 |
| **ESC (드래그 중)** | 드래그 취소, 시작 전 위치로 복원, 모든 드래그 리스너 해제 |
| **mouseup (드래그 완료)** | 최종 스냅 위치로 확정, 드래그 리스너 해제 |

#### 자석(Snap) 기능 — absolute frame 이동/리사이즈

`position: 'absolute'` 프레임를 드래그 이동하거나 리사이즈할 때, 부모 그리드의 컬럼/라인 경계에 가까이 다가가면 자석(Snap) 기능이 해당 경계로 프레임를 흡착시킨다. Figma/Illustrator의 스냅과 동일한 동작 방식이다.

**임계값 상수**: `SNAP_THRESHOLD_PX` (기본값 `10`, 단위: 화면 픽셀). `EditManager.screenPxToMm()`로 mm로 환산하여 비교한다. 값을 조정하려면 `src/edit/layout-edit-controller.ts` 상단의 상수만 변경하면 된다.

**스냅 대상**: 부모 `GridCalculatorEngine`의 컬럼 경계(`columnCoords[i].x1` 시작선, `x2` 끝선)와 라인 경계(`baseY + lineHeight * i`). 부모 콘텐츠 영역 하단(`contentHeight` = `height - paddingTop - paddingBottom`)도 스냅 대상에 포함된다.

**부모 하단 경계 스냅**: 부모 프레임의 콘텐츠 영역 하단(`contentHeight`)이 `lineHeight`의 정수배가 아닌 경우(라인 중간에 걸쳐있는 경우), absolute frame의 하단 엣지가 부모 실제 하단까지 내려갈 수 있도록 `contentHeight` 자체도 Y축 스냅 후보에 포함된다. 이는 이동 스냅(`_snapAbsolutePosition`)과 리사이즈의 `bottom` 핸들 스냅(`_snapAbsoluteResize`) 모두에 적용된다. absolute frame의 클램핑 한계도 `contentHeight`를 기준으로 적용되어, 프레임가 부모의 실제 하단까지 자유롭게 이동/확장될 수 있다. 단, `contentHeight`가 마지막 라인 경계와 정확히 일치하는 경우(정수배인 경우)에는 중복을 방지하기 위해 추가 후보에서 제외된다.

**이동 시 스냅** (`_snapAbsolutePosition`):

- 프레임의 **좌·우·상·하 4개 엣지** 각각이 임계값 이내로 가까운 컬럼/라인 경계를 찾아, 가장 가까운 한 엣지를 기준으로 `left`/`top`을 조정한다.
- 프레임 크기(`width`/`height`)는 유지된다. 좌·우 엣지가 동시에 임계값 이내여도 한쪽만 흡착하여 width가 변하지 않는다.
- 스냅 후에도 부모 경계를 벗어나지 않도록 재클램핑된다.
- 문서 직계 자식 absolute 프레임도 부모 그리드 모델(`parentModel`)이 있으면 스냅이 적용된다.

**리사이즈 시 스냅** (`_snapAbsoluteResize`):

- 각 리사이즈 핸들이 담당하는 **1개 엣지만** 검사한다 (이동과 달리 4엣지 전부가 아님):
  - `right` 핸들 → 우측 엣지(`left+width`) → 컬럼 `x2` 흡착 → `width` 조정, `left`/`top` 고정
  - `left` 핸들 → 좌측 엣지(`left`) → 컬럼 `x1` 흡착 → `left`·`width` 조정, 우측 끝 고정
  - `bottom` 핸들 → 하단 엣지(`top+height`) → 라인 y 흡착 → `height` 조정, `left`/`top` 고정
  - `top` 핸들 → 상단 엣지(`top`) → 라인 y 흡착 → `top`·`height` 조정, 하단 끝 고정
- 최소 크기 1mm가 보장된다.

**Shift 키로 비활성화**:

- 드래그/리사이즈 중 **Shift 키를 누른 상태**에서는 자석 기능이 비활성화되어 자유 이동/리사이즈가 가능하다.
- `FrameDragState.shiftKey`/`FrameResizeState.shiftKey`에 최신 mousemove의 `event.shiftKey` 값을 저장하고, rAF 콜백에서 `_computeNewPosition`/`_computeNewSize`가 이 값을 읽어 스냅 적용 여부를 결정한다.

**적용 범위**:

- `layoutEditMode = true` (move 모드)에서만 동작한다.
- `layoutEditMode = { type: 'reparent' }` (reparent 모드)에서는 transform 기반 이동이므로 스냅이 적용되지 않는다.
- `position: 'static'` 프레임는 이미 컬럼/라인 단위 스냅이 내장되어 있으므로 별도의 자석 기능이 적용되지 않는다.
- 부모가 `GridCalculatorEngine`(그리드 모델)를 가지지 않는 경우 스냅이 적용되지 않고 원래 위치가 그대로 반환된다.

#### 시각적 피드백

**선택 표시** (`selected`):

```css
:host([selected]) {
  outline: red solid 1px;
  outline-offset: -1px;
}

/* contentType이 null인 frame (자식이 없거나 다중 자식/중첩 프레임)는 3px 두께 */
:host([content-type-null][selected]) {
  outline: red solid 3px;
  outline-offset: -2px;
}
```

**타입 라벨** — 선택된 프레임의 좌측상단 안쪽에 요소 종류를 나타내는 라벨이 표시된다. `<x-layout-frame>`의 shadow DOM에 `.type-label` 요소로 렌더링되며, 상태별로 다음 색상으로 표시된다.

```css
.type-label {
  position: absolute; top: 0; left: 0;
  padding: 0px 0px 0px 6px;
  color: #fff;
  font-family: "Wanted Sans Variable";
  font-size: 12px;
  line-height: 1.3;
  pointer-events: auto;
  user-select: none;
  cursor: grab;
  z-index: 99999998;
  display: none;
  white-space: nowrap;
}
:host([selected]) .type-label        { display: flex; align-items: center; gap: 4px; background: rgba(255, 0, 0, 0.85); cursor: grab; }
:host([hovered]) .type-label         { display: flex; align-items: center; gap: 4px; background: rgba(74, 144, 217, 0.85); cursor: grab; }
:host([reparent-target]) .type-label { display: flex; align-items: center; gap: 4px; background: rgba(255, 152, 0, 0.85); cursor: grab; }
:host([editable-layout][selected]) .type-label:active, :host([editable-layout][hovered]) .type-label:active { cursor: grabbing; }
:host([text-focused]) .type-label    { display: none; }
.type-label .parent-btn { pointer-events: auto; cursor: pointer; padding: 1px 8px 3px 0px; user-select: none; opacity: 0.85; }
.type-label .parent-btn:hover { opacity: 1; }
```

라벨은 명칭 `<span>` 과 `▲` 버튼(`<span class="parent-btn">`) 두 자식으로 구성된다.

**라벨 드래그 이동** — 라벨은 `pointer-events: auto`이므로 `mousedown`을 받는다. `LayoutEditController`는 document 레벨의 `mousedown` capture phase 리스너에서 `composedPath()`로 shadow DOM 내부의 frame까지 추적하므로, 라벨에서 mousedown이 발생해도 동일한 흐름으로 frame 드래그가 시작된다. 즉 **레이아웃 편집 모드에서 프레임의 라벨을 잡고 끌어 이동**할 수 있다. 비편집 모드에서는 라벨이 클릭/드래그 이벤트를 받지만 `_isFrameEditable()`이 `false`라 드래그가 시작되지 않고, `LayoutSelectionController._onClick`만 거쳐 단순 클릭으로 선택된다. 커서는 `cursor: grab` → 드래그 중 `grabbing`으로 전환된다.

`▲` 버튼(`<span class="parent-btn">`)은 `pointer-events: auto`로 클릭 가능하며, 라벨의 드래그 동작과 별개로 동작한다. `LayoutEditController._onMouseDown`은 mousedown 시점에 `composedPath()`로 `parent-btn`을 감지하여 `_startDrag`로의 진입을 건너뛴다 (line 363 가드). 이는 mousedown의 `preventDefault()`가 click 이벤트 발생을 막을 수 있고, mouseup의 단순 클릭 분기에서 `selectLayout`이 호출되어 부모 선택을 덮어쓸 위험을 방지하기 위함이다. 결과적으로 `parent-btn`의 click 핸들러(`stopPropagation` → `_selectParent()`)가 정상 실행되어, 현재 선택을 모두 해제하고(`EditManager.clearLayoutSelection(false)`) 이 프레임의 부모 프레임를 선택한다(`EditManager.selectLayout(parent)`) — 멀티 선택이거나 다른 프레임가 선택되어 있어도 모두 해제되고 부모만 단일 선택된다. 부모가 `<x-layout-page>`인 경우(루트 프레임) 부모 선택이 무시된다. `LayoutSelectionController._onClick`도 `composedPath()`로 `parent-btn`을 감지하여 자체 selectLayout 호출을 건너뛴다.

라벨 텍스트는 프레임의 **직접 자식** 타입과 `role`에 의해 결정된다 (`LayoutFrameElement._updateLabelText()`). `contentType` getter는 오버랩 감지 등을 위해 중첩 frame을 재귀하지만, 라벨은 재귀하지 않고 `items[0]`(직접 자식)만 본다 — 따라서 `frame > frame > text`의 바깥 frame은 `텍스트`가 아니라 `프레임`으로 표기된다.

| 직접 자식 타입 | 기본 텍스트 | 의미 |
|---|---|---|
| `image` | `이미지` | 단일 `x-layout-image`를 **직접** 자식으로 가진 프레임 |
| `text-frame` | `텍스트` | 단일 `x-layout-text-frame`를 **직접** 자식으로 가진 프레임 |
| `table` | `표` | 단일 `x-layout-table`을 **직접** 자식으로 가진 프레임 |
| 그 외 | `프레임` | 자식 없음·2개 이상·직접 자식이 frame(중첩 `frame > frame > text` 포함) |

- `role`이 `'none'`이 아닌 경우 `[role=XXX]` 접미사가 붙는다. 예: `텍스트[role=body]`, `프레임[role=group-article]`, `이미지[role=image]`.
- 라벨은 `layout()` 호출 시, `role` 속성 변경 시(`attributeChangedCallback`), `appendChildData`/`data` 세터로 자식이 변경될 때(=`_childObserver` → `layout()` 흐름) 자동 갱신된다.
- **`content-type-null` 속성**: `_updateLabelText()`는 **재귀 `contentType`**이 `null`인 경우 `content-type-null` DOM 속성을 설정하고, 아닌 경우 제거한다. 라벨 텍스트(직접 자식 기준)와 달리 재귀 기준이므로, 중첩 frame 내부에 콘텐츠가 있으면 `content-type-null`이 설정되지 않는다. 이 속성은 `:host([content-type-null][selected])` CSS 규칙과 함께 `contentType`이 `null`인 frame가 선택되었을 때 3px 두께의 빨간색 테두리를 적용하기 위해 사용된다. `td-static` 프레임에도 동일한 3px 규칙이 적용된다(`:host([td-static][content-type-null][selected])`).

**지면 라벨** — `<x-layout-page>`에도 동일한 `.type-label` 요소가 shadow DOM(루트 div 내부)에 존재하며, `reparent-target` 속성이 설정된 경우에만 `지면`이라는 텍스트로 표시된다. reparent/insert 드래그 중 후보 컨테이너가 document일 때 주황색 라벨이 노출된다.

| 상태 | 색상 | 적용 대상 | 라벨 텍스트 |
|------|------|----------|-----------|
| `selected` | 빨간색 (`red`) | frame | `프레임`/`텍스트`/`이미지` (+`[role=XXX]`) |
| `selected` + `content-type-null` | 빨간색 (`red`) **3px** | frame | `프레임` (+`[role=XXX]`) |
| `hovered` | 파란색 (`#4a90d9`) | frame | 동일 |
| `reparent-target` | 주황색 (`rgba(255,152,0,0.85)`) | frame, document | frame는 동일 / document는 `지면` |

**호버 표시** (`hovered`) — `<x-layout-frame>`만 해당:

```css
:host([hovered]) {
  box-shadow: #4a90d9 0px 0px 0px 1px inset, #4a90d9 0px 0px 0px 1px;
}
```

| 속성 | 색상 | 적용 대상 | 조건 |
|------|------|----------|------|
| `selected` | 빨간색 (`red`) 1px | frame | 레이아웃 편집 모드에서 클릭으로 선택됨, **또는** 텍스트 편집 모드에서 내부 textFrame가 포커스됨 |
| `selected` + `content-type-null` | 빨간색 (`red`) 3px | frame | `contentType === null` (자식 없음, 다중 자식, 또는 중첩 프레임)인 frame가 선택됨 |
| `hovered` | 파란색 (`#4a90d9`) 1px | frame만 | 마우스 hover, 선택되지 않은 요소만 |

- **inset shadow**: 요소 내부에 1px 테두리
- **outset shadow**: 요소 외부에 1px 테두리
- 기존 `border`가 있는 요소에서도 표시가 정상적으로 보인다
- `outline` 대신 `box-shadow`를 사용하는 이유: `outline`은 기존 `border`와 겹칠 때 표시되지 않을 수 있기 때문

**호버 동작 규칙**:

1. `selected`가 없으며 `lock`이 `false`인 `<x-layout-frame>`에 마우스가 올라가면 `hovered`가 설정된다. 레이아웃 편집 모드 여부와 관계없이 화면 렌더링 중에는 항상 동작한다.
2. 이미 선택된 요소(`selected`)는 호버 표시가 나타나지 않는다. 텍스트 편집 포커스로 인해 `selected`가 설정된 frame도 동일하게 호버가 억제된다.
3. **textFrame 포커스로 인해 부모 frame가 `selected`로 전환될 때, 해당 frame의 기존 `hovered` 속성은 제거된다**. 이는 textFrame 위에 마우스가 있는 상태에서 클릭으로 포커스를 줄 때, 즉시 빨간색 `selected` 테두리가 파란색 `hovered` 테두리를 덮어쓰도록 보장한다.
4. 마우스가 요소에 진입하면 **조상 요소의 `hovered`를 모두 제거**하여, 가장 안쪽(최상위) 요소만 호버 표시가 보인다
5. 마우스가 자식 요소에서 부모 영역으로 돌아갈 때, `elementFromPoint`를 사용하여 마우스 위치 아래의 가장 가까운 `LayoutFrameElement`를 찾아 호버를 복원한다
6. **드래그 이동 중이거나 크기 조정 중에는 hover가 동작하지 않는다**. `EditManager._isDraggingLayout()` 또는 `_isResizingLayout()`이 `true`이면 `LayoutFrameElement._onLayoutMouseEnter`와 `_onLayoutMouseLeave`가 early return하여 hover 표시가 나타나지 않는다. 이로 인해 드래그/리사이즈 중에 마우스가 다른 프레임 위로 이동해도 방해가 되지 않는다. 드래그/리사이즈가 종료되면 정상적으로 hover가 동작한다. 비편집 모드에서는 드래그/리사이즈가 활성화되지 않으므로 이 제한이 적용되지 않는다.
7. **삽입 드래그 중에도 hover가 동작하지 않는다**. `EditManager._isInsertDragging()`이 `true`인 동안(= 사용자가 드래그로 새 요소를 그리고 있는 동안) `_onLayoutMouseEnter`/`_onLayoutMouseLeave`가 early return한다. 단, 삽입 모드(`insertMode`)가 활성화되어 있더라도 드래그 중이 아니면 hover가 정상 동작한다. 요소 삽입 완료 후 `insertMode`를 유지한 채로 다른 frame 위로 마우스를 올리면 파란색 hover 테두리가 표시된다.

**CSS 우선순위**: `:host([hovered])` 규칙이 `:host([selected])` 규칙보다 먼저 정의되어, 동일 specificity일 때 `selected`가 시각적으로 우선 적용된다. `hovered`와 `selected`가 동시에 있으면 빨간색 `selected` 테두리가 표시된다.

| 상태 | 커서 | 시각적 피드백 |
|------|------|-------------|
| 비편집 모드 (선택 안 됨, hover) | (기본값) | 파란색 테두리 (`hovered`) |
| 비편집 모드 (선택 됨) | (기본값) | 빨간색 테두리 (`selected`), 리사이즈 핸들은 미표시 |
| 비편집 모드 (선택 안 됨, 미호버) | (기본값) | 회색 기본 테두리 (`:host(:not([border]))`) |
| 텍스트 편집 포커스 (내부 textFrame가 포커스) | (기본값) | 빨간색 테두리 (`selected`), 리사이즈 핸들은 미표시 |
| `editableLayout = true` (선택 안 됨, hover) | `grab` | 파란색 테두리 (`hovered`) |
| `editableLayout = true` (선택됨, 대기) | `grab` | 빨간색 테두리 (`selected`), 리사이즈 핸들 4개 표시 |
| `editableLayout = true` (드래그 중) | `grabbing` | 빨간색 테두리 (`selected`) |
| `editableLayout = true` (리사이즈 중) | 핸들 방향별 (`ns-resize`/`ew-resize`) | 빨간색 테두리 (`selected`) |

#### 리사이즈 핸들 (Resize Handles)

선택된 `<x-layout-frame>`의 가장자리 중앙에 4개의 리사이즈 핸들이 표시된다.

```
                  ┌─────── [top] ───────┐
                  │         •           │
              [left]•                 •[right]
                  │         •         │
                  └─────── [bottom] ───┘
```

| 핸들 | 위치 | 커서 | 방향 |
|------|------|------|------|
| `top` | 상단 가장자리 중앙 | `ns-resize` | 상하 리사이즈 |
| `bottom` | 하단 가장자리 중앙 | `ns-resize` | 상하 리사이즈 |
| `left` | 좌측 가장자리 중앙 | `ew-resize` | 좌우 리사이즈 |
| `right` | 우측 가장자리 중앙 | `ew-resize` | 좌우 리사이즈 |

핸들은 CSS로 표시/숨김을 제어한다:
- `:host([editable-layout][selected]) .resize-handle { display: block; }` — 레이아웃 편집 모드(`editable-layout`)에서 선택(`selected`) 시 표시
- `:host(:not([selected])) .resize-handle { display: none; }` — 미선택 시 숨김
- 핸들의 `mousedown` 이벤트는 `stopPropagation()`으로 버블링을 차단하여, 드래그-이동이 함께 트리거되지 않도록 한다.

> **참고**: `editable-layout` 속성은 `EditManager.layoutEditMode = true`일 때 `_applyEditableLayoutToAllFramees()`를 통해 설정된다. 따라서 텍스트 편집 모드에서 textFrame 포커스로 인해 부모 frame가 `selected`가 되더라도 `editable-layout`이 없으면 리사이즈 핸들은 표시되지 않는다. 레이아웃 편집 모드에서만 리사이즈 핸들이 노출된다.

- **스레드 프레임 용량 변경 전파**: 스레드 소속 text-frame 프레임의 `width`/`height`/`padding*`이
  바뀌면 `LayoutFrameElement._requestThreadRelayoutOnCapacityChange()`가 소속 페이지/문서에
  `requestThreadRelayout(id, force=true)`를 예약한다. 리사이즈는 story 참조·`contentFrom` 연쇄를
  바꾸지 않아 변경 감지 스킵이 "입력 불변"으로 오판하므로 force로 두 스킵을 우회하며, tail과
  후속 프레임의 `contentFrom`이 체인 끝까지 재계산된다. 연속 리사이즈는 microtask로 1회
  재배치에 통합된다. 검증: `verify-threading.mjs` 기하 시나리오 — 상세 `TEXT_ENGINE.md` §27.3.

#### 스레드 포트 (Thread Ports — P1)

`text-frame` 프레임(직계 자식이 단일 `<x-layout-text-frame>`)의 모서리에 스레드
연결 조작점 2개를 표시한다 — **in-port**(좌상단) / **out-port**(우하단).
리사이즈 핸들과 동일한 **정적 DOM + 문서 capture 컨트롤러 소유** 패턴이다
(포트 자체에는 리스너가 없다).

| 항목 | 값 |
|------|-----|
| 생성 | `LayoutFrameElement._ensureThreadPorts()` — 직계 자식이 단일 text-frame일 때만. 형태 변경 시 제거 |
| DOM | `<div class="thread-port" data-thread-port data-port-kind="in\|out" data-port-state="empty\|linked\|overset">` (frame shadow root) |
| 위치/크기 | 코너 중심 10px(반절 프레임 밖) + `::after` 히트 확장(18px). z-index `Z_INDEX_THREAD_PORT`(99999 — 핸들과 동일 값, DOM 후순으로 포트 우선) |
| 표시 | `:host([selected]) .thread-port { display: block }` — 선택 시에만(모든 모드). `text-focused`에서도 유지(인라인 편집 중 포트 드래그 가능 — 가드가 소유). `placeGunActive`에서는 비표시(컨트롤러도 무시). `td-static` 제외 |
| 상태 | `EditManager.getThreadState()` 단일 소스 — `empty` / `linked`(체인 내 prev·next 존재) / `overset`(tail `overflowContentFrom >= 0`, 빨간 +). 1프레임 스토리는 연결 표시상 무소속이되 오버셋은 표시 |
| 스타일 | 10px + `::after` 18px 히트, `linked`=#4a90d9 채움 / `overset`=#ff3b30 + `+` / `source`=#ffb300, `cursor: crosshair`, `title` 툴팁(연결/오버셋 안내) |
| 갱신 | `selected` attribute 변경(`observedAttributes`, `_refreshThreadPortsState`), `layout()`, `stories` setter(스레드 변경 커밋) 후 `refreshThreadPorts()` |
| 회전 | shadow 자식 → 호스트 transform 상속으로 공짜 회전(핸들·라벨 동일 계약) |
| 이벤트 가드 | `LayoutSelectionController._onMouseDown`/`_onDblClick` 및 `LayoutEditController._onMouseDown`이 `composedPath()`로 `.thread-port`를 감지해 early-return — 마키·프레임 드래그·insert 위임·텍스트 편집 진입을 차단한다 (P2 드래그 컨트롤러가 이 지점을 소유) |

검증: `scripts/verify-thread-port.mjs` (13항목 — 생성/표시/상태/가드/갱신).
상세 계약: `docs/TEXT_ENGINE.md` §28.7.

#### 포트 드래그 연결 (`ThreadLinkController` — P2)

포트에서 시작하는 **드래그** 또는 **클릭(STICKY)** 으로 스레드를 연결하고,
포트 **더블클릭**으로 분할한다. `src/edit/thread-link-controller.ts`가
`EditManager` 생성자에서 상시 부착(선택 컨트롤러 직후)되고 `reset()`에서 detach된다.

| 상태 | 전이 | 동작 |
|------|------|------|
| `pending` | 포트 mousedown | 소스 포트 `data-port-state="source"`, 추적 리스너 등록 |
| `dragging` | mousemove ≥ 3px | body-fixed 프리뷰 연결선(포트 중심→커서, `z-index 99994`) + 유효 타겟 하이라이트 |
| `sticky` | mouseup(이동 없음) | InDesign loaded-cursor 대응 — 프리뷰 유지, 다음 mouseup에서 커밋 (ESC 취소) |
| 완료 | mouseup(dragging/sticky) | 유효 타겟이면 `linkTextFrames`(out=`after` / in=`before`) → `threadChange` → `_suppressLayoutClick()` |

- **유효 타겟**: 자기 자신 제외 · lock 제외 · 직계 자식 단일 `x-layout-text-frame` · 대상이 2프레임 이상 스토리 소속이면 제외(병합 v1 비지원). 콘텐츠 보유 대상은 API가 `target-has-content`로 거절.
- **시각 피드백**: 후보 프레임에 `thread-link-target` 속성(`:host([thread-link-target])` 파란 점선 외곽선), 소스 포트는 `source`(주황). 프리뷰는 body에 `position: fixed`로 생성되어 줌 transform과 무관하게 화면 좌표를 쓴다.
- **취소**: ESC · 무효 드롭 · detach — 프리뷰/하이라이트 제거 + 소스 포트 상태 복원(`refreshThreadPorts`), 데이터 무변경. `_cancel`은 `source` 상태를 **먼저** 비운 뒤 `refreshThreadPorts()`를 호출한다 — source 보존 가드와의 순서 계약(검증 4-3이 회귀 방어).
- **더블클릭 분할**: dblclick capture에서 sticky를 먼저 취소한 뒤 `splitThread`(out=`after` / in=`before`) — LSC dblclick 가드(P1)가 텍스트 편집 진입을 막는다.
- **이벤트 소유**: 포트 리스너 없음 — 문서 capture `composedPath()` 감지(리사이즈 핸들·table-resize-handle 선례).
- **빈 캔버스 드롭 → 새 프레임 (P4)**: 드래그(=`dragging`) 드롭 지점이 어떤 프레임도 아니고 페이지 위이면 `InsertController.createTextFrameLike`로 **소스와 같은 배치 모드·크기·단락 구성(column/gap/스타일)**의 text-frame 프레임을 생성한 뒤 즉시 연결한다(`EditManager.createThreadTextFrameAt` — 문서 호스트는 `layout()`으로 엔진 편입 보장, 좌표는 `clampAbsoluteToContainer`/`clampStaticToContainer`). STICKY(클릭) 경로와 페이지 밖 드롭은 생성하지 않는다(v1 취소).

검증: `scripts/verify-thread-link-drag.mjs` (26항목 — 드래그/프리뷰/하이라이트/STICKY/ESC/더블클릭 분할/클릭 억제/빈 캔버스 생성·상속/페이지 밖·STICKY 미생성).

#### 스레드 연결선 시각화 (P3 — InDesign Show Text Threads)

선택된 프레임(또는 텍스트 포커스된 단락의 부모 프레임)이 속한 **스토리 체인**을
페이지 로컬 오버레이에 그린다. `LayoutPageElement.refreshThreadConnectors()`가
단일 소스이며, `EditManager`가 선택 변경(`layoutSelectionChange`)/텍스트 포커스
(`focusChange`)/스레드 변경(`threadChange`)/페이지 `layout()`에서 갱신한다.

| 항목 | 값 |
|------|-----|
| 오버레이 | 페이지 light DOM의 `<svg class="thread-connector-layer">` — `position:absolute; inset:0`, `pointer-events:none`, `z-index 99993`(`Z_INDEX_THREAD_CONNECTOR`). 페이지 transform 상속으로 **줌·스크롤 무료** |
| 스코프 | 포커스 단락 우선, 없으면 선택 프레임의 직계 text-frame → 그 id가 속한 스토리만. 선택 없음/1프레임 스토리 → 선 없음. **텍스트 블러 후에도 레이아웃 선택이 유지되면 선 유지** |
| 세그먼트 | 체인 인접 쌍(out-port → in-port) `프레임 수-1`개: `<line>` + 도착 `<polygon>` 화살표 |
| 스타일 | 실선 #4a90d9 1.5px + 도착 in-port 방향 화살표 |
| 기하 | 엔진 `FrameEngine.absTransform`(프레임-로컬→P)으로 in=(0,0)/out=(absWidth,absHeight)를 사상 후 페이지 ppm 곱 — **회전 코너 정확**, 포트 중심과 일치 |
| 크로스페이지 | 두 프레임이 다른 면이면 이 면 가장자리까지 **스텁**(`edgeIntersection` 순수 유틸, 페이지 중심 방향) — 페이지별 오버레이 구조상 세그먼트를 면 단위로 나눈다 |
| 가상화 | 마운트되지 않은(parked) 프레임이 낀 세그먼트는 생략 |
| 데이터 | 스토리 소스는 `EditManager.getStories()`(스레드 엔진 — `PageEngine.data.stories` 레거시 필드 아님) |
| 토글 | `EditManager.showThreadConnectors`(휘발성, 기본 true) — false면 선택 시에도 표시하지 않는다. 호스트 프리퍼런스(`editorMetadata.showThreadConnectors`)로 영속화 |

검증: `scripts/verify-thread-connector.mjs` (13항목 — 세그먼트 수/좌표 정합 ±2px/선택 해제/포커스/1프레임/오버레이 계약/`showThreadConnectors` 토글) + `verify-thread-link.mjs` [7] 기하 유틸.

### 2.2 `LayoutEditController` 중앙 이벤트 처리

`LayoutEditController`는 `EditManager.layoutEditMode`가 활성화될 때 생성되어 문서(document) 수준에서 마우스 이벤트를 캡처 단계로 처리한다. 모든 드래그/리사이즈/선택 로직이 여기에 집중된다 — per-frame 핸들러를 요소에 두지 않는다.

`LayoutEditController`는 `EditManager.isFrameEditable()` 외에도 lock과 `editableRootId`를 별도로 검사한다. 따라서 `EditManager`에서 잠금이나 루트 제한을 판별하지 않더라도, 이벤트 처리 단계에서 동일한 제한이 적용되어 lock/Root 밖의 frame는 드래그/리사이즈/선택되지 않는다.

#### 이벤트 등록

```typescript
// EditManager.layoutEditMode = true 일 때
this._layoutEditController = new LayoutEditController(document.documentElement);
this._layoutEditController.attach();
```

`attach()`는 다음 리스너를 등록한다:

| 이벤트 | 단계 | 콜백 | 목적 |
|--------|------|------|------|
| `mousedown` | capture | `_onMouseDown` | 드래그 시작, 리사이즈 핸들 감지, 삽입 모드 위임 |

`detach()`는 위 리스너를 제거하고 진행 중인 모든 드래그/리사이즈를 취소한다.

### 2.3 `LayoutSelectionController` 클릭 선택 처리

`LayoutSelectionController`는 per-document `EditManager`가 생성자에서 자신이 관리하는 `<x-layout-page>` 요소(`docEl`)에 부착한다. 문서(document) 요소 수준에서 `click`/`mousedown`/`dblclick`/`contextmenu` 이벤트를 캡처 단계로 처리하며, 편집 모드(`layoutEditMode`)와 무관하게 동작하고 **선택만** 처리한다. 드래그/리사이즈는 `LayoutEditController`가 담당한다. EditManager가 per-document 인스턴스이므로, 셀 블록 해제 순회 등은 모두 `docEl` 하위 트리로 한정되며 다른 문서 요소와 간섭하지 않는다.

```typescript
// EditManager 생성자에서 항상 부착됨 (edit-manager.ts)
this._selectionController = new LayoutSelectionController(this._docEl, this);
this._selectionController.attach();
```

`attach()`는 다음 리스너를 `docEl`에 등록한다:

| 이벤트 | 단계 | 콜백 | 목적 |
|--------|------|------|------|
| `mousedown` | capture | `_onMouseDown` | 셀 드래그 시작 / 빈 영역 마키 시작 / 셀 블록 해제 |
| `click` | capture | `_onClick` | 단일/다중 선택 |
| `dblclick` | capture | `_onDblClick` | 텍스트 편집 모드 진입 |
| `contextmenu` | capture | `_onContextMenu` | 컨텍스트 메뉴 디스패치 |

`detach()`는 위 리스너를 모두 제거한다.

#### `_onClick` 처리 흐름

```
클릭 이벤트 (capture phase)
    │
    ▼
LayoutSelectionController._onClick(event)
    ├── _findSelectableFrameFromEvent(event) → frame
    ├── EditManager.insertMode? → return (삽입 모드에서는 선택 무시)
    ├── frame === null? → 문서 내부 클릭? → clearLayoutSelection(false); blurTextFrame(); return (빈 영역 클릭 → 모든 선택 해제 + 포커스 프레임도 해제)
    │                └── 문서 외부 클릭? → return (툴바 등 → 선택 유지)
    ├── layoutEditMode && isFrameEditable(frame)? → return (편집 모드에서는 mousedown이 이미 선택 처리)
    ├── event.stopPropagation()
    ├── _isEventFromDescendantLayout(event, frame)? → return
    ├── frame.removeAttribute('hovered')
    ├── _setMultiSelect(event.ctrlKey || event.metaKey)
    ├── selectLayout(frame)
    └── _setMultiSelect(false)
```

**빈 영역 클릭**: 선택 가능한 frame가 아닌 곳을 클릭하면 문서 영역 내부인지 확인한다. 문서 내부의 빈 공간이면 `clearLayoutSelection(false)` + `blurTextFrame()`로 모든 선택과 포커스를 해제한다. 문서 외부(툴바 등)의 클릭은 무시하며 선택과 포커스를 유지한다.

**편집 모드 가드**: `layoutEditMode`가 `true`이고 클릭한 frame가 `isFrameEditable()`을 통과하면, `mousedown`에서 `LayoutEditController`가 이미 선택을 처리했으므로 `click`에서 중복 실행을 건너뛴다. 편집 가능하지 않은 frame(필터링된 role 등)는 `click`에서 선택 처리된다.

> **드래그/리사이즈 후 클릭 억제**: 마우스가 frame 밖에서 mouseup되면 후속 `click` 이벤트가 발생하여 `LayoutSelectionController._onClick`가 빈 영역 클릭으로 처리, 선택이 해제되는 문제가 있다. 이를 방지하기 위해 `LayoutEditController`는 드래그 이동(`dragMoved`) 또는 리사이즈(`moved`) 완료 시 `EditManager._suppressLayoutClick()`를 호출한다. 이 메서드는 window capture phase에 일회성 `click` 리스너를 등록하여 `LayoutSelectionController._onClick`보다 먼저 실행되어 click 이벤트를 소비(`stopPropagation()` + `preventDefault()`)한다. click이 발생하지 않으면 200ms 타임아웃으로 리스너가 자동 제거된다. 기존 `_suppressNextClick` 플래그 방식은 mousedown의 `preventDefault()`로 인해 브라우저가 click 이벤트를 발생시키지 않을 때 플래그가 소비되지 않고 남아 다음 정상 클릭을 잘못 무시하는 문제가 있었으나, window capture 리스너 방식으로 해결되었다.

#### 상태 저장 방식

각 frame별 상태는 frame 인스턴스가 아닌 `LayoutEditController` 내부의 `Map`에 저장된다.

```typescript
private _dragStates = new Map<LayoutFrameElement, FrameDragState>();
private _resizeStates = new Map<LayoutFrameElement, FrameResizeState>();
```

| 상태 | 필드 | 설명 |
|------|------|------|
| 드래그 | `FrameDragState` | `isDragging`, `dragMoved`, `wasSelectedOnMouseDown`, `startMouseX/Y`, `startLeft/Top`, `originalLeft/Top/Width/Height/Position`, `lastClientX/Y`, `rafId`, `affectedTextFrames`, `reparentOutside`, `crossPageActive` |
| 리사이즈 | `FrameResizeState` | `isResizing`, `handle`, `moved`, `startMouseX/Y`, `startLeft/Top/Width/Height`, `lastClientX/Y`, `rafId`, `affectedTextFrames` |

#### 삽입 모드 위임

`_onMouseDown`은 `EditManager.insertMode`가 활성화되어 있으면 `EditManager.handleInsertMouseDown(event)`를 호출한 후 모든 레이아웃 편집 동작을 중단한다.

#### 하위 요소 이벤트 무시

`_isEventFromDescendantLayout(event, frame)`는 `event.composedPath()`를 검사하여 하위 frame에서 시작된 이벤트인지 확인한다. 하위 frame에서 시작된 이벤트면 상위 frame의 처리를 건너뛴다.

---

### 2.3 EditManager API

`EditManager`는 텍스트 편집과 레이아웃 선택 모두를 관리하는 **per-document 인스턴스**이다 (싱글톤 아님).

#### 레이아웃 편집 모드 및 필터

```typescript
const manager = layoutDocEl.editManager;

// 글로벌 모드
manager.layoutEditMode = true;

// 역할 필터 (null = 제한 없음)
manager.setEditableRoles(['body', 'title', 'none']);
console.log(manager.editableRoles); // ReadonlySet<FrameRole> | null

// ID 필터 (null = 제한 없음)
manager.setEditableFrameIds(['frame-1', 'frame-2']);
manager.addEditableFrame('frame-3');
manager.removeEditableFrame('frame-1');
console.log(manager.editableFrameIds); // ReadonlySet<string> | null

// 편집 루트 (null = 문서 전체)
manager.setEditableRootId('frame-1');
console.log(manager.editableRootId); // string | null

// 판별
const editable = manager.isFrameEditable(frame); // boolean
```

#### 레이아웃 선택 관련 메서드

```typescript
// 선택
manager.selectLayout(element);              // 단일 요소 선택 (기존 선택 해제)
manager.selectLayout('element-id');          // ID로 선택
manager.selectLayout([element1, element2]);  // 여러 요소 선택

// 모든 선택 해제 (포커스 프레임도 해제하려면 false 전달)
manager.clearLayoutSelection();            // preserveFocusedFrame=true (기본값)
manager.clearLayoutSelection(false);        // 포커스 프레임 포함 전체 해제

// 현재 선택된 요소들
manager.selectedLayouts;   // LayoutElement[]
manager.selectedLayoutIds; // string[]
```

#### `selectLayout(target, multi?)`

| 매개변수 | 타입 | 설명 |
|----------|------|------|
| `target` | `LayoutElement \| string \| (LayoutElement \| string)[]` | 선택할 요소, ID, 또는 배열 |
| 반환값 | `boolean` | 하나 이상 선택되면 `true`, 모두 실패하면 `false` |

**동작**:
- `EditManager.isFrameEditable(element)`가 `true`이거나, 하위 호환을 위해 `element.editableLayout`이 `true`인 요소만 선택 가능하다. 둘 다 아니면 무시된다.
- lock이거나 조상 lock인 frame, 또는 `editableRootId`가 지정된 경우 Root 밖의 frame는 선택되지 않는다.
- 기본(단일 선택) 모드: 기존 선택을 모두 해제하고 지정된 요소만 선택한다.
- 다중 선택 모드(`_multiSelect = true`): 기존 선택에 추가. 이미 선택된 요소를 다시 지정하면 선택 해제(토글).
- 다중 선택 모드는 클릭 핸들러가 Ctrl/Meta 키 상태에 따라 설정한다. 직접 호출해서는 변경할 수 없다.

#### `getTopLevelDragTargets()`

선택된 레이아웃 요소들 중에서 중첩(ancestor-descendant) 관계에 있는 하위 요소를 제외하고, 최상위 `LayoutFrameElement`만 반환한다.

- 서로 ancestor-descendant 관계에 있는 요소 중 ancestor만 유지되고 descendant는 제외된다.
- 서로 독립적인(형제 또는 다른 트리의) 요소들은 모두 유지된다.
- 단일 요소만 선택된 경우 필터링 없이 그대로 반환된다.

#### `_isDraggingLayout()`

현재 레이아웃 드래그 이동 중인지 반환한다.

| 반환값 | 타입 | 설명 |
|--------|------|------|
| 반환값 | `boolean` | 드래그 이동 중이면 `true`, 아니면 `false` |

`_startLayoutDrag()`가 호출되면 `true`로 설정되고, `_endLayoutDrag()`가 호출되면 `false`로 설정된다. 이 값은 `LayoutFrameElement._onLayoutMouseEnter`/`_onLayoutMouseLeave`에서 hover 표시를 차단하는 데 사용된다.

#### `_isResizingLayout()`

현재 레이아웃 크기 조정 중인지 반환한다.

| 반환값 | 타입 | 설명 |
|--------|------|------|
| 반환값 | `boolean` | 크기 조정 중이면 `true`, 아니면 `false` |

`_startLayoutResize()`가 호출되면 `true`로 설정되고, `_endLayoutResize()`가 호출되면 `false`로 설정된다. 이 값은 `LayoutFrameElement._onLayoutMouseEnter`/`_onLayoutMouseLeave`에서 hover 표시를 차단하는 데 사용된다.

#### `_isInsertDragging()`

현재 삽입 드래그를 진행 중인지 반환한다.

| 반환값 | 타입 | 설명 |
|--------|------|------|
| 반환값 | `boolean` | 삽입 드래그 중이면 `true`, 아니면 `false` |

`InsertController.isDragging` 값을 위임하며, `InsertController.startDrag()`가 호출되면 `true`로, `_cleanup()`이 호출되면 `false`로 전환된다. `insertMode`가 활성화되어 있더라도 드래그 중이 아니면 `false`를 반환한다. 이 값은 `LayoutFrameElement._onLayoutMouseEnter`/`_onLayoutMouseLeave`에서 삽입 드래그 중 hover 표시를 차단하는 데 사용된다.

#### `setEditableRootId(id)` / `editableRootId`

```typescript
// 특정 frame 내부 요소만 편집 가능. Root 자체는 이동/크기조정 불가
manager.setEditableRootId('frame-1');
manager.setEditableRoles(['body']);
manager.layoutEditMode = true;
// → frame-1 내부의 role='body' frame만 편집 가능
// → frame-1 자체는 편집 불가 (컨테이너)
// → frame-1 외부의 frame는 편집 불가

// 제한 해제
manager.setEditableRootId(null);
```

| 매개변수 | 타입 | 설명 |
|----------|------|------|
| `id` | `string \| null` | 편집 루트로 지정할 frame ID. `null`이면 루트 제한 없음 |

`setEditableRootId`는 레이아웃 편집 모드와 텍스트 편집 모드 모두에 동시에 적용된다. 값이 변경되면 두 모드에 대해 각각 `_applyEditableLayoutToAllFramees()`와 `_applyEditableTextToAllTextFrames()`가 호출되어, 활성화된 모드의 요소 상태를 갱신한다.

#### 이벤트: `layoutSelectionChange` / `layoutMove` / `layoutResize` / `insert` / `insertCancel`

레이이아웃 편집 및 삽입 관련 이벤트의 payload 필드, 발생 시점, 발생 조건, 사용 예시는 **`EDITING_EVENTS.md`**를 참조한다. 본 문서에서는 이벤트 발생과 관련된 동작 흐름만 기술한다.

- `layoutSelectionChange`: frame 선택이 변경될 때 발생. [3.1 요소 선택 흐름](#31-요소-선택-흐름)과 [6.4 `layoutMove` 이벤트 흐름](#64-layoutmove-이벤트-흐름) 참조.
- `layoutMove`: 드래그 이동 완료/취소 시 발생. [6.4 `layoutMove` 이벤트 흐름](#64-layoutmove-이벤트-흐름) 참조.
- `layoutResize`: 리사이즈 완료/취소 시 발생. [11.5 `layoutResize` 이벤트](#115-layoutresize-이벤트) 참조.
- `insert` / `insertCancel`: 삽입 완료/취소 시 발생. **`EDITING_INSERT.md`** 및 **`EDITING_EVENTS.md`** 참조.

#### 화면 scale 보정 (`EditManager.setScale`/`screenPxToMm`)

미리보기 영역에 CSS `transform: scale(s)`이 적용된 환경에서는 `MouseEvent.clientX/clientY` 및 `Element.getBoundingClientRect()`가 변환된 픽셀 좌표를 반환한다. 이때 `LayoutPageElement.ppm`을 그대로 사용하면 `mm ↔ px` 환산이 어긋나 영역 그리기, 드래그 이동, 리사이즈의 좌표가 모두 어긋난다. 단 `LayoutPageElement.ppm` 자체를 보정하면 `text-layout-engine`의 `fontSizePx = fontSize * ppm` 계산까지 절반/두배로 줄어드는 부작용이 생긴다.

해결: `EditManager`가 별도의 `_scale` 보정 계수를 보관하고, `screenPxToMm(px)` / `screenDeltaToMm(deltaPx)` 헬퍼가 `px / (manager.docEl.ppm * _scale)`로 환산한다. `manager.docEl.ppm`은 항상 `originalPpm`을 반환하므로 폰트 크기/column 폭 계산은 정상이다. `InsertController`/`LayoutEditController`의 모든 mm 환산은 이 헬퍼를 통해 정확하게 동작한다.

텍스트 편집(`TextEditController`/`TextEditCoordinateMapper`)은 `getBoundingClientRect()`만으로 좌표를 비교하므로 scale 보정과 무관하게 정확하다 (입력 clientX와 비교 대상 rect 모두 같은 viewport 픽셀 좌표계).

**scale 변경 시 textFrame 재렌더링**: `setScale(s)`는 보정 계수를 설정한 뒤, 문서 내 모든 `<x-layout-text-frame>`에 대해 `markStructureChangedAndRender()`를 호출한다. 이는 `TextFrameEngine._columnPpm`(컬럼 픽셀/mm 비율)이 `layoutStructure()` 시점의 scale을 반영하여 측정되기 때문이다. scale이 변경되어도 `textFrame.render()`가 `_perfStructureChanged = false` 상태로 호출되면 `layoutText()`만 실행되어 이전 scale 기준의 `_columnPpm`이 재사용되고, `partWidths`(현재 scale의 viewport 픽셀)와 `_charWidthPx`(이전 scale ppm 기반)가 불일치하여 컬럼에 들어가는 문자 수가 잘못 계산된다. `markStructureChangedAndRender()`가 `_perfStructureChanged = true`를 설정하여 다음 `render()`에서 `layoutStructure()`가 호출되도록 보장함으로써 `_columnPpm`이 새 scale 기준으로 재측정된다.

```typescript
const manager = layoutDocEl.editManager;

// 마운트 시: zoom 상태에 맞춰 보정 계수 적용
React.useEffect(() => {
  manager.setScale(previewScale);
}, [previewScale]);

// 언마운트 시: 1로 원복 (다른 인스턴스에 영향 방지)
React.useEffect(() => {
  return () => manager.resetScale();
}, []);
```

| 메서드 | 시그니처 | 설명 |
|--------|---------|------|
| `EditManager.setScale(s)` | `(scale: number) => void` | 보정 계수 설정. `s > 0`. 이후 `screenPxToMm`/`screenDeltaToMm`이 `originalPpm * s`로 환산. 또한 문서 내 모든 `<x-layout-text-frame>`에 대해 `markStructureChangedAndRender()`를 호출하여 `_columnPpm`이 새 scale 기준으로 재측정되도록 한다 |
| `EditManager.resetScale()` | `() => void` | 보정 계수를 `1`로 원복 |
| `EditManager.scale` | getter | 현재 보정 계수 |
| `EditManager.screenPxToMm(px)` | `(px: number) => number` | 화면 픽셀 → mm 환산 (`px / (ppm * scale)`) |
| `EditManager.screenDeltaToMm(deltaPx)` | `(deltaPx: number) => number` | 화면 픽셀 델타 → mm 델타 환산 |

**주의**: `_scale`은 `EditManager` 인스턴스에 종속된다. LayoutEditor는 단일 `EditManager` 인스턴스를 사용하므로 정상 동작하지만, 미니맵·툴팁 등 다른 동시 렌더링이 있다면 보정 없이 `1`로 유지하거나, unmount 시 반드시 `resetScale()`을 호출해 다른 인스턴스에 영향이 없도록 해야 한다.

### 2.4 LayoutElement 타입

```typescript
type LayoutElement = LayoutFrameElement;
```

`LayoutElement`은 `EditManager`에서 레이아웃 선택 대상이 되는 요소의 타입이다. `<x-layout-page>`은 레이아웃 편집 대상이 아니며, `<x-layout-text-frame>`도 레이아웃 선택 대상이 아니다.

#### 2.4.1 FrameRole (프레임 역할)

`<x-layout-frame>`는 `role` 속성을 통해 의미적 역할을 가진다. `FrameData.role` 필드에 매핑되며, 렌더링 및 레이아웃 배치 시 참조된다.

```typescript
type FrameRole =
  | 'group-article'   // 기사 그룹 컨테이너
  | 'body'            // 본문 영역
  | 'image'           // 이미지 영역
  | 'title'           // 제목 영역
  | 'caption'         // 캡션 영역
  | 'group-image'     // 이미지 그룹 컨테이너
  | 'header'          // 면머리 그룹 컨테이너
  | 'ad'              // 광고 이미지 영역
  | 'none';           // 역할 미지정 (기본값)
```

| 역할 | 설명 |
|------|------|
| `'group-article'` | 기사 그룹 컨테이너. 여러 프레임를 묶어 하나의 기사 단위로 구성 |
| `'body'` | 본문 영역. 일반 텍스트 본문이 위치하는 프레임 |
| `'image'` | 이미지 영역. 단일 이미지가 위치하는 프레임 |
| `'title'` | 제목 영역. 기사 제목이 위치하는 프레임 |
| `'caption'` | 캡션 영역. 이미지 캡션 등 부가 설명이 위치하는 프레임 |
| `'group-image'` | 이미지 그룹 컨테이너. 여러 이미지 프레임를 묶어 하나의 이미지 그룹으로 구성 |
| `'header'` | 면머리 그룹 컨테이너. 신문 지면 상단의 면머리 영역을 구성하는 프레임 그룹 |
| `'ad'` | 광고 이미지 영역. 광고 이미지가 위치하는 프레임 |
| `'none'` | 역할 미지정. `role` 속성이 없는 frame의 기본값 |

`role` 속성은 `<x-layout-frame>`의 `observedAttributes`에 등록되어 있어, DOM 속성 변경 시 `attributeChangedCallback`을 통해 `_role` 필드로 반영된다. `data` setter를 통해서도 `data.role`에서 `_role`로 동기화된다. React 래퍼(`LayoutFrame`)는 `role` prop을 통해 이 값을 설정한다. role이 설정되지 않은 frame의 `frame.role` getter는 이제 `null` 대신 `'none'`을 반환한다.

### 2.4.2 `lock` (편집 잠금)

`FrameData.lock?: boolean`은 frame의 편집 잠금 상태를 나타낸다. `true`이면 frame 자체와 내부의 모든 자식 요소(frame, textFrame, image 등)가 편집에서 제외된다. 조상 frame 중 하나라도 lock이면 하위 요소 전부에 적용된다.

```typescript
const frameData: FrameData = {
  type: 'frame',
  id: 'locked-group',
  lock: true,
  // lock이 적용되어 있으므로 이 안의 모든 자식 요소도 편집 불가
  children: [
    { type: 'frame', /* ... */ },
    { type: 'frame', /* ... */ },
  ],
};
```

| 상태 | 레이아웃 편집 | 텍스트 편집 | 요소 삽입 |
|------|--------------|------------|----------|
| lock = false, 조상도 unlock | 필터 통과 시 가능 | 필터 통과 시 가능 | 가능 |
| lock = true 또는 조상 lock | frame 이동/리사이즈 불가 | 내부 textFrame 포커스/입력 불가 | lock 영역 내부에 삽입 불가 |

`LayoutFrameElement`는 `lock`을 DOM 속성(`[lock]`)과 JS getter/setter로 노출한다. `data` setter로 `FrameData.lock`을 설정하거나, `element.lock = true`로 직접 설정할 수 있다. lock이 변경되면 `EditManager`가 활성화된 편집 모드에 따라 모든 frame/textFrame의 `editableLayout`/`editableText`를 재평가한다.

#### 런타임 토글 (사이드바 잠금 컬럼)

`frame.lock = value` setter 1회 안에서 순서대로 완결한다.

1. 엔진 데이터 동기화(`_syncEngineFrameData`)
2. 편집 상태 정리(`EditManager._applyLockSideEffects([frame])`): 진행 중
   드래그/리사이즈 취소 → 대상 하위 텍스트/이미지 포커스 blur →
   `_lastFocusedFrame` 폴백 해제 → `_pruneSelectionsInSubtrees` →
   `_applyEditableLayoutToAllFramees`
3. `framePropertyChange { property:'lock' }` 1회

해제(`true → false`) 시에도 2~3단계를 수행해 즉시 편집·선택이 가능해진다. 값이
동일하면 이벤트도 발생하지 않는다. **`data` setter(문서 주입) 경로는 이 setter를
거치지 않는다** — 대량 주입 중 프레임 수만큼 이벤트/부수효과가 발생하는 것을 막고,
초기 잠금은 `FrameData.lock`으로만 반영한다.

- `EditManager.setFrameLock(frameIds, locked): boolean` — 프레임별 `lock` setter
  경유. 불명 id는 스킵, 하나라도 변경되면 `true`, 무변경/전원 미발견이면 `false`.
- **해제 가능 여부는 호출자(편집 모드 정책)의 몫**이다. 엔진은 요청 상태를 그대로
  적용하며, 역할 기반 강제 잠금(`ad`/`header` 서브트리·`viewer`)은
  `apps/cts/layout`의 `applyRoleToDocumentData`가 부여하고 사이드바가 해제를 막는다.

#### 영속성 계약 (`lock`은 문서 상태)

`lock`은 **문서 데이터**다 — InDesign `Object > Lock`과 동일하게 저장·재오픈 시
유지된다. 잠금 변경은 문서 dirty/undo 대상이며 `framePropertyChange
{ property:'lock' }` 1회로 통지된다. 저장 시 `lock: false`는 방출하지 않는다
(omit-when-false, `FrameEngine.extractData`) — 잠금을 쓰지 않은 문서의
byte-identity를 보존한다.

**역할 우선순위** (`applyRoleToDocumentData`, apps/cts/layout):

| 역할 | 잠금 |
|---|---|
| `viewer` | 전 프레임 강제 잠금 (저장값 무시) |
| `layout` / `template` | 페이지 직속 `ad`·`header` 서브트리 강제 잠금. 나머지는 저장된 사용자 잠금 유지 |
| `header` / `ad` | 해당 역할 프레임만 표시. 저장된 잠금 유지 (사이드바에서 해제 가능) |

역할은 분업 장치다 — 역할이 강제한 잠금은 저장값을 이기고, 강제 대상이 아닌
프레임의 잠금은 문서 상태로 보존된다. 강제 여부는 트리의 `lockForced`로 파생하며
사이드바 토글은 `lockForced`에서 비활성화된다 (lockup은 유닛 전체). 역할 강제 범위는
`applyRoleToDocumentData`와 동일하다 — 비보호 부모 아래의 중첩 `ad`/`header`는
역할 강제가 아니라 사용자 잠금으로 취급한다.

**저장 경계**: 역할 강제 잠금은 로드 시 재계산되는 파생 상태이므로 저장 데이터에서
제거한다 (`apps/cts/layout` `stripRoleForcedLocks` — `viewer` 전체, `layout`/`template`
의 페이지 직속 `ad`·`header` 서브트리). 남겨 두면 layout 편집자가 저장한 강제 잠금을
header 편집자가 사용자 잠금으로 물려받아 분업이 막힌다. **역할 적용 전 원본에서
사용자 잠금이던 프레임은 id로 복원**(`preserveLockIds`)하므로 ad/header 편집자의
잠금이 layout 저장에서 유실되지 않고, viewer 저장도 강제 전체 잠금 대신 원본 잠금만
남긴다. 강제 대상이 아닌 사용자 잠금은 저장·재오픈 시 유지된다.

**일시 잠금**(AI 자동 피팅 등 문서 상태를 남기지 않아야 하는 보호)은 공개
`lock` setter 대신 `lock` 어트리뷰트를 직접 쓴다 — `attributeChangedCallback`이
`_lock`만 갱신하므로 엔진 동기화·이벤트·dirty·문서 데이터 포함이 발생하지 않는다.

### 2.4.3 `shape` (프레임 외곽 경계 형태)

`FrameData.shape?: 'rect' | 'ellipse' | 'line'`은 프레임 외곽 경계를 결정한다.

- `'rect'`(기본, 생략): 사각형 — 코너 라운딩은 `borderRadius`가 담당한다.
- `'ellipse'`: 프레임 사각형에 내접하는 타원(정사각형이면 원). 배경·테두리·이미지
  클리핑·내부 텍스트 라인 인셋·외부 텍스트 오버랩 회피가 모두 타원 경계를 따른다.
- `'line'`: 독립 직선 프레임 — 배경·테두리·모서리·안쪽 여백은 소비하지 않고
  `lineStyle`(§2.4.4)가 스타일을 담당한다. 선택 시 8방향 사각 핸들 대신 시작점
  (`data-handle="start"`)·끝점(`data-handle="end"`) 2-엔드포인트 핸들만 표시된다(§1 개요).

**상호 배타 규칙 (shape 우선)**: `shape === 'ellipse'`이면 `borderRadius`(코너
둥글기)는 **소비되지 않는다**. 데이터는 보존되므로 사각형으로 복귀하면 원래 반경이
복원된다. 스타일 다이얼로그(도형 셀렉트)와 리본 토글, 에이전트 op
(`frame.setProps`/`frame.create`의 `shape`)로 편집하며, `framePropertyChange
{ property: 'shape' }` 1회로 통지된다. `'rect'`/`undefined`는 키를 소거해
(`omit-when-undefined`) 기존 문서와 byte-identical이다. 상세 기하·직렬화 계약은
`ENGINE.md` §22(타원)·§23(직선)을 참조한다.

### 2.4.4 `lineStyle` (독립 직선 스타일)

`shape === 'line'` 프레임은 `FrameData.lineStyle?: FrameLineStyle`
(`{ strokeWidth?, strokeColor?, strokeStyle?, lineCap?, startArrow?, endArrow?, arrowScale? }`)을
소비한다. 소비 측은 항상 `resolveLineStyle(lineStyle)`으로 기본값(`0.3mm`·`'black'`·
`'solid'`·`'butt'`·`'none'`·`'none'`·`1`)을 복원하며, `strokeWidth` 변경 시 중심선
고정 보정(`top += (oldH − newH) / 2`)으로 양 끝점 좌표가 흔들리지 않는다. `lineStyle`
변경은 `framePropertyChange { property: 'lineStyle' }` 1회로 통지된다. 상세 계약은
`ENGINE.md` §23을 참조한다.

### 2.5 React API

#### `useEditManager` 훅

```typescript
import { useEditManager } from 'layout-element/react';

function MyComponent() {
  const {
    selectedLayouts,        // LayoutElement[]
    selectedLayoutIds,      // string[]
    selectLayout,           // (target) => boolean
    clearLayoutSelection,   // (preserveFocusedFrame?: boolean) => void
    layoutEditMode,         // boolean
    setLayoutEditMode,      // (value: boolean) => void
    setEditableRoles,       // (roles: FrameRole[] | null) => void
    setEditableFrameIds,    // (ids: string[] | null) => void
    onLayoutSelectionChange, // callback
    onLayoutMove,           // callback
  } = useEditManager({
    onLayoutSelectionChange: (event) => {
      console.log('Selection changed:', event.selectedLayouts);
    },
    onLayoutMove: (event) => {
      if (event.canceled) {
        console.log('Drag canceled, restored to:', event.previousLeft, event.previousTop);
      } else {
        console.log('Drag completed:', event.left, event.top);
      }
    },
  });

  return (
    // ...
  );
}
```

| 반환값 | 타입 | 설명 |
|--------|------|------|
| `selectedLayouts` | `LayoutElement[]` | 현재 선택된 레이아웃 요소 배열 |
| `selectedLayoutIds` | `string[]` | 선택된 요소의 ID 배열 |
| `selectLayout` | `(target) => boolean` | 레이아웃 선택 |
| `clearLayoutSelection` | `(preserveFocusedFrame?: boolean) => void` | 레이아웃 선택 해제. `preserveFocusedFrame=true`(기본값)면 포커스 프레임 선택 유지, `false`면 전체 해제 |
| `layoutEditMode` | `boolean` | 현재 글로벌 레이아웃 편집 모드 상태 |
| `setLayoutEditMode` | `(value: boolean) => void` | 글로벌 레이아웃 편집 모드 설정 |
| `setEditableRoles` | `(roles: FrameRole[] \| null) => void` | 편집 허용 역할 집합 설정 |
| `setEditableFrameIds` | `(ids: string[] \| null) => void` | 편집 허용 frame ID 집합 설정 |

#### 컴포넌트 Props

```tsx
<LayoutPage>
  {/* 권장: EditManager의 글로벌 모드 + 필터로 제어 */}
  <LayoutFrame role="body" id="body-1">
    {/* ... */}
  </LayoutFrame>
  <LayoutFrame role="image" id="image-1">
    {/* ... */}
  </LayoutFrame>
</LayoutPage>
```

| Prop | 타입 | 설명 |
|------|------|------|
| `editableLayout` | `boolean?` | 하위 호환용. DOM 속성/커서/시각적 피드백만 제어. 실제 편집 가능 여부는 `EditManager.isFrameEditable()`이 결정 |
| `role` | `FrameRole?` | 프레임의 의미적 역할. `'none'`이 기본값. 자세한 값은 [2.4.1 FrameRole](#241-framerole-프레임-역할) 참조 |
| `id` | `string?` | frame ID. `editableFrameIds` 필터와 `editableRootId`에 사용 |
| `lock` | `boolean?` | 편집 잠금. `true`이면 frame와 내부 자식 요소 모두 편집 불가. 조상 lock도 하위에 상속 적용 |

---

## 3. 동작 세부 사항

### 3.1 요소 선택 흐름

선택은 두 개의 독립적인 컨트롤러가 처리한다:

**`LayoutSelectionController._onClick`** (선택 전용, `click` capture):
```
클릭 이벤트
    │
    ▼
LayoutSelectionController._onClick(event)
    ├── _findSelectableFrameFromEvent(event) ← composedPath에서 가장 안쪽 선택 가능 frame 반환
    ├── insertMode? → return
    ├── frame === null? → 문서 내부? → clearLayoutSelection(false); blurTextFrame(); return (빈 영역 → 모든 선택 + 포커스 해제)
    │                └── 문서 외부? → return (선택 유지)
    ├── layoutEditMode && isFrameEditable(frame)? → return (편집 모드에서는 mousedown이 이미 처리)
    ├── event.stopPropagation()             ← 부모 요소로의 이벤트 전파 차단
    ├── _isEventFromDescendantLayout(event, frame)? ← 하위 레이아웃 요소에서 온 이벤트면 무시
    │   └── return (하위 요소가 자체적으로 처리)
    ├── _setMultiSelect(event.ctrlKey || event.metaKey)
    ├── EditManager.selectLayout(frame)
    │   ├── isFrameSelectable(frame) 검증
    │   ├── 기존 선택 해제 (단일 선택 모드)
    │   │   또는 토글 (다중 선택 모드)
    │   ├── selected 속성 설정/해제
    │   └── layoutSelectionChange 이벤트 발생
    └── _setMultiSelect(false)
```

**`LayoutEditController._onMouseDown`** (드래그/리사이즈, `mousedown` capture):
```
mousedown 이벤트
    │
    ▼
LayoutEditController._onMouseDown(event)
    ├── _findEditableFrameFromEvent(event) ← composedPath에서 가장 안쪽 편집 가능 frame 반환
    ├── frame === null? → return
    ├── insertMode? → handleInsertMouseDown(event); return
    ├── button !== 0? → return
    ├── _isEventFromResizeHandle(event, frame)? → _startResize(event, frame); return
    ├── _isEventFromDescendantLayout(event, frame)? → return
    ├── _isEventFromParentBtn(event)? → stopPropagation(); return
    │   (mousedown을 무시하여 frame의 click 핸들러(_selectParent)가 처리하도록 한다)
    └── _startDrag(event, frame)
        ├── frame가 미선택이면? → EditManager.selectLayout(frame)
        │   ├── Ctrl/Meta 눌림? → _setMultiSelect(true) (다중 선택에 추가)
        │   └── 일반 클릭?     → _setMultiSelect(false) (단일 선택으로 전환)
        │   (이후 _startLayoutDrag가 그 frame만 drag 대상으로 설정)
        ├── state.wasSelectedOnMouseDown = frame.hasAttribute('selected') (캡처)
        ├── event.preventDefault()
        ├── event.stopPropagation()
        └── ... (드래그 상태 초기화; 이미 선택된 frame는 선택 유지)
```

### 3.1.1 mousedown과 mouseup에서의 선택 갱신

mousedown 시점에는 frame의 선택 상태에 따라 다음과 같이 분기된다:

- **미선택 frame** (`!frame.hasAttribute('selected')`): 즉시 `EditManager.selectLayout(frame)`을 호출하여
  그 frame만 단일 선택으로 전환한다. 이후 `_startLayoutDrag()`가 `getTopLevelDragTargets()`로
  필터링할 때 이 frame만 drag 대상이 되어, 기존 선택된 frame들은 그대로 유지된다.
  ("선택 안 된 요소를 끌면 그것만 선택되고 기존 선택은 해제되고 그것만 이동")
  단, 이 분기는 drag 완료 시점의 mouseup 동작에 영향을 주지 않는다 (frame가 selected 상태로
  drag를 시작하므로 mouseup 단순 클릭 분기에서 중복 selectLayout 호출을 막는다).
- **이미 선택된 frame** (`frame.hasAttribute('selected')`): 선택 상태를 유지한다. 다중 선택
  그룹의 일부일 수 있으므로 drag 시 top-level 필터링이 적용된다.

mouseup 시점에는 다음 중 한 가지로 처리된다:

- **단순 클릭** (`!state.dragMoved`): `EditManager.selectLayout(frame)`을 호출하여 선택 갱신.
  - 미선택 frame였지만 mousedown에서 이미 selectLayout이 호출된 경우 (frame.selected === true) →
    selectLayout을 다시 호출하지 않음 (이벤트 중복 방지)
  - 이미 선택된 frame + Ctrl/Meta 클릭 → 그것만 선택 해제 (토글)
  - 이미 선택된 frame + 다중 선택 그룹의 일부 + 일반 클릭 → 그것만 단일로 축소
  - 이미 선택된 frame + 단일 선택 + 일반 클릭 → 변화 없음 (호출 자체를 생략)
  그 후 `_suppressLayoutClick()`으로 후속 click 이벤트를 차단하여 `LayoutSelectionController._onClick`과의 중복 호출을 막는다.
- **드래그** (`state.dragMoved === true`): 선택 상태는 mousedown에서 결정된 상태를 유지.
  - 미선택 frame였다면 mousedown에서 그 frame만 단일 선택으로 전환됨
  - 이미 선택된 frame였다면 기존 선택(다중 선택 포함) 유지
  `getTopLevelDragTargets()`로 필터된 최상위 frame만 이동한다.

```
LayoutEditController._onMouseDown(event)
    ├── _findSelectableFrameFromEvent(event)
    ├── button !== 0? → return
    ├── _isEventFromResizeHandle(event, frame)? → _startResize(event, frame); return
    ├── _isEventFromDescendantLayout(event, frame)? → return (하위 요소가 처리)
    ├── event.preventDefault()
    ├── event.stopPropagation()
    └── _startDrag(event, frame)              ← 드래그 상태 초기화
        ├── FrameDragState.isDragging = true
        ├── FrameDragState.dragMoved = false
        └── EditManager._startLayoutDrag()  ← getTopLevelDragTargets로 drag 대상 필터

LayoutEditController._onMouseUp(event)
    ├── state.dragMoved === false? → 단순 클릭
    │   ├── state.wasSelectedOnMouseDown === true? (mousedown에서 selectLayout 미호출)
    │   │   ├── isCtrlClick || isInMultiSelection? → EditManager.selectLayout(frame)
    │   │   │   (다중 선택 축소 또는 토글 해제)
    │   │   └── otherwise? → selectLayout 호출 생략 (선택 유지, 이벤트 중복 방지)
    │   └── state.wasSelectedOnMouseDown === false? (mousedown에서 selectLayout 호출됨)
    │       → selectLayout 호출 생략 (이미 mousedown에서 처리됨)
    │   (참고: _startDrag는 미선택 frame에 대해 mousedown 시점에 selectLayout을 호출하여
    │    단일 선택 또는 다중 추가한다. 따라서 mousedown 직후 frame.selected === true가 되어,
    │    위 "wasSelectedOnMouseDown === false" 분기로 진입한다.)
    │   ├── EditManager._suppressLayoutClick()  ← 후속 click 차단
    │   └── EditManager._endLayoutDrag()
    └── state.dragMoved === true? → 드래그
        ├── EditManager._suppressLayoutClick()
        ├── _computeNewPosition() / _tryReparent()로 위치 확정
        ├── EditManager._dispatchLayoutMove()  ← layoutMove 이벤트
        └── EditManager._endLayoutDrag()
```

### 3.1.2 하위 요소 클릭 시 이벤트 처리

중첩된 레이아웃 요소 구조에서 하위 frame를 클릭하면:

```
하위 frame 클릭 (상위 frame가 선택된 상태)
    │
    ├── mousedown 이벤트 (document capture)
    │   ├── LayoutEditController._onMouseDown
    │   │   └── _findEditableFrameFromEvent → 가장 안쪽 편집 가능 frame 반환
    │   └── _isEventFromDescendantLayout(event, 상위 frame) === true → return (상위는 무시)
    │
    ├── mouseup 이벤트 (document capture)
    │   └── LayoutEditController._onMouseUp
    │       ├── state.dragMoved === false (단순 클릭)
    │       │   └── EditManager.selectLayout(하위 frame) ← 선택 갱신
    │       └── _suppressLayoutClick() ← click 차단
    │
    └── click 이벤트 (window capture에서 차단됨, document capture 도달 안 함)
```

`LayoutEditController`의 `_onMouseDown`과 `_onMouseUp`은 `_isEventFromDescendantLayout()` 검사로
하위 레이아웃 요소에서 온 이벤트를 무시한다. 이를 통해 상위 요소가 선택된 상태에서도
하위 요소를 클릭하여 선택을 전환할 수 있다. 단순 클릭 시의 click 이벤트는
`_suppressLayoutClick()`이 window capture phase에서 `stopPropagation + preventDefault`로 차단하므로
`LayoutSelectionController._onClick`까지 도달하지 않는다.

### 3.2 단일 선택 vs 다중 선택

| 모드 | 조건 | 동작 |
|------|------|------|
| 단일 선택 | 일반 클릭 | 기존 선택 모두 해제 → 클릭한 요소만 선택 |
| 다중 선택 | Ctrl+클릭 / Cmd+클릭 | 이미 선택된 요소 → 선택 해제. 미선택 요소 → 선택 추가 |

### 3.3 `editableLayout` 비활성화 시 정리

`editableLayout`을 `false`로 설정하면:

**`<x-layout-frame>`**:
1. `hovered` 속성 제거 (호버 시각적 피드백 해제)
2. `editable-layout` DOM 속성 제거
3. `cursor` 스타일 초기화

> **참고**: `editableLayout = false` 설정 시 `selected` 속성은 제거되지 않으며 `_unregisterLayout()`도 호출되지 않는다. 선택은 항상 활성 상태로 관리되므로 모드 전환과 무관하게 유지된다.

이벤트 리스너는 frame에서 직접 등록하지 않으므로 제거할 `click`/`mousedown` 리스너도 없다.

### 3.4 `disconnectedCallback` 정리

요소가 DOM에서 제거되면 `EditManager._unregisterLayout()`이 호출되어 선택 목록을 정리한다. `LayoutEditController`는 계속 문서에 부착되어 있으며, 다음 이벤트에서 더 이상 DOM에 없는 frame를 자연스럽게 무시한다.

### 3.5 EditManager의 텍스트 편집과 레이아웃 선택의 관계

텍스트 편집(`focusTextFrame`)과 레이아웃 선택(`selectLayout`)은 부분적으로 연동된다.

- **포커스 → 선택 연동**: 단락이 텍스트 편집 포커스를 받으면 부모 `<x-layout-frame>`가 자동으로 선택된다(`_selectFrameForTextFrame()`).
- **모드 전환 시 선택 유지**: 레이아웃 편집 모드 ↔ 텍스트 편집 모드 전환 시 기존 선택은 해제되지 않는다. `editableLayout = false` 설정이 `_unregisterLayout()`을 호출하지 않으므로 선택이 유지된다.
- **텍스트 편집 모드 진입 시 선택 축소**: `textEditMode = true` 진입 시 다중 선택이 단일 선택으로 축소된다. 단락 frame가 있으면 가장 위의 단락 frame가 남고, 없으면 가장 위의 선택 요소가 남는다. 남은 단락은 `focusTextFrame()`로 포커스를 받는다.
- **삽입 모드 진입 시 전체 해제**: `insertMode` 진입 시 `clearLayoutSelection(false)`로 포커스 frame 포함 모든 선택이 해제된다.
- **포커스 상실 시 선택 유지**: 포커스가 다른 단락으로 이동하지 않고 blur되는 경우, `_lastFocusedFrame`를 통해 부모 frame의 선택이 유지된다.

---

## 4. 드래그 이동 (Drag-to-Move)

### 4.1 개요

선택된 `<x-layout-frame>` 요소는 마우스 드래그로 이동할 수 있다. 드래그 중에도 주변 텍스트가 실시간으로 회피(리플로우)하여, 프레임가 이동하면 텍스트가 그 주변을 흘러가는 신문 레이아웃 특유의 동작이 구현된다.

**다중 선택 드래그**: 여러 요소가 선택된 상태에서 드래그하면 선택된 모든 최상위 요소가 함께 이동한다. 중첩(ancestor-descendant) 관계에 있는 요소 중 하위 요소는 무시되고 가장 상위 요소만 이동한다. 예를 들어, 부모 frame와 그 안의 자식 frame가 모두 선택된 상태에서 드래그하면 부모 frame만 이동하고 자식 frame는 부모와 함께 자연스럽게 이동하므로 별도로 움직이지 않는다.

### 4.2 드래그 전체 흐름

```
┌─────────────────────────────────────────────────────────────────────┐
│                     드래그 생명주기 (Drag Lifecycle)                  │
├─────────────────────────────────────────────────────────────────────┤
│                                                                     │
│  ① mousedown (선택된 frame 위에서)                                     │
│     │                                                               │
│     ├── LayoutEditController._onMouseDown (document capture)         │
│     ├── _findSelectableFrameFromEvent(event)                             │
│     ├── button !== 0? → 무시                                        │
│     ├── _isEventFromResizeHandle(event, frame)? → _startResize(); return│
│     ├── _isEventFromDescendantLayout(event, frame)? → return            │
│     ├── _isEventFromParentBtn(event)? → stopPropagation(); return    │
│     │   (mousedown을 무시하여 frame의 click 핸들러(_selectParent)가     │
│     │    부모 프레임 선택을 처리하도록 한다)                            │
│     ├── event.preventDefault()                                       │
│     ├── event.stopPropagation()                                       │
│     ├── 미선택 frame? → EditManager.selectLayout(frame)                  │
│     │   ├── Ctrl/Meta? → _setMultiSelect(true) (다중 선택에 추가)    │
│     │   └── 일반?    → _setMultiSelect(false) (단일 선택으로 전환)   │
│     ├── FrameDragState.wasSelectedOnMouseDown = frame.hasAttribute('selected')│
│     │   (mouseup 단순 클릭 분기에서 selectLayout 중복 호출 방지)      │
│     ├── FrameDragState.isDragging = true                               │
│     ├── FrameDragState.dragMoved = false                               │
│     ├── FrameDragState.startMouseX/Y = clientX/Y                       │
│     ├── FrameDragState.startLeft/Top = frame.left/top (시작 위치 저장)   │
│     ├── FrameDragState.originalLeft/Top/Width/Height/Position = 현재값   │
│     ├── frame.style.cursor = 'grabbing'                               │
│     ├── EditManager._startLayoutDrag()                               │
│     │   ├── 선택된 요소 중 중첩 하위 요소 제거 (최상위만 유지)         │
│     │   └── 각 이동 대상의 시작 위치(left/top) 기록                   │
│     ├── FrameDragState.affectedTextFrames = _collectAffectedTextFrames(frame)
│     └── document에 mousemove, mouseup, keydown 리스너 등록            │
│     (이미 선택된 frame는 선택 변경 없음. 미선택 frame는 mousedown 시점에   │
│      단일 선택 또는 다중 추가됨)                                     │
│                                                                     │
│  ② mousemove (드래그 중)                                              │
│     │                                                               │
│     ├── LayoutEditController._onMouseMove                            │
│     ├── activeDragFrame가 없으면 return                                │
│     ├── FrameDragState.lastClientX/Y 업데이트                           │
│     ├── 이동 거리 ≤ 3px? → dragMoved 유지, return                    │
│     ├── FrameDragState.dragMoved = true                                │
│     ├── rAF 이미 예약? → return (중복 방지)                           │
│     └── requestAnimationFrame:                                       │
│          ├── FrameDragState.rafId = null                               │
│          ├── dx = lastClientX - startMouseX                           │
│          ├── dy = lastClientY - startMouseY                           │
│          ├── newPos = LayoutEditController._computeNewPosition(frame, dx, dy, startLeft, startTop)│
│          ├── if (newPos.converted) _applyPositionConversion(...)     │
│          ├── else if (newPos.left !== frame.left) frame.left = newPos.left│
│          ├── else if (newPos.top !== frame.top) frame.top = newPos.top    │
│          └── for each other drag target:                              │
│               ├── targetState = _dragStates.get(t)                   │
│               ├── tNewPos = _computeNewPosition(t, dx, dy, targetState.startLeft, targetState.startTop)│
│               ├── if (tNewPos.converted) _applyPositionConversion(t, ...)│
│               ├── else if (tNewPos.left !== t.left) t.left = tNewPos.left│
│               └── else if (tNewPos.top !== t.top) t.top = tNewPos.top │
│                                                                     │
│  ③ mouseup (드래그 완료)                                              │
│     │                                                               │
│     ├── LayoutEditController._onMouseUp                              │
│     ├── document 리스너 제거 (mousemove, mouseup, keydown)            │
│     ├── rAF 취소 (있으면)                                             │
│     ├── FrameDragState.isDragging = false                              │
│     ├── _flushRerenderAffectedTextFrames(frame, state)                 │
│     ├── frame.style.cursor = 'grab' (편집 가능 시)                     │
│     ├── FrameDragState.dragMoved === false? → 단순 클릭 분기            │
│     │   ├── state.wasSelectedOnMouseDown === true?                   │
│     │   │   ├── isCtrlClick || isInMultiSelection?                   │
│     │   │   │   ├── _setMultiSelect(isCtrlClick)                     │
│     │   │   │   ├── EditManager.selectLayout(frame)                    │
│     │   │   │   └── _setMultiSelect(false)                            │
│     │   │   └── otherwise? → selectLayout 호출 생략                    │
│     │   └── state.wasSelectedOnMouseDown === false?                 │
│     │       → selectLayout 호출 생략 (이미 mousedown에서 처리됨)      │
│     ├── EditManager._suppressLayoutClick()                           │
│     ├── EditManager._endLayoutDrag()                                 │
│     ├── return (단순 클릭이면 아래 drag 분기 생략)                    │
│     ├── _suppressLayoutClick()                                       │
│     ├── 최종 위치 계산 → frame.left/top 설정                           │
│     ├── EditManager._dispatchLayoutMove(frame, ...)                    │
│     ├── for each other drag target:                                  │
│     │    ├── tNewPos = _computeNewPosition(t, dx, dy, targetState.startLeft, targetState.startTop)│
│     │    ├── t.left/top 설정                                         │
│     │    └── EditManager._dispatchLayoutMove(t, ...)                 │
│     └── EditManager._endLayoutDrag()                                 │
│                                                                     │
│  ③' ESC 키 (드래그 취소)                                              │
│     │                                                               │
│     ├── LayoutEditController._onKeyDown                              │
│     ├── event.preventDefault() + stopPropagation() ← 모드 전환 차단  │
│     ├── rAF 취소 (있으면)                                             │
│     ├── document 리스너 제거 (mousemove, mouseup, keydown)            │
│     ├── FrameDragState.isDragging = false                              │
│     ├── FrameDragState.dragMoved = false                               │
│     ├── _flushRerenderAffectedTextFrames(frame, state)                 │
│     ├── frame.style.cursor = 'grab' (편집 가능 시)                     │
│     ├── _applyPositionConversion(frame, originalPosition, originalLeft/Top/Width/Height)│
│     ├── EditManager._dispatchLayoutMove(frame, start, start, canceled=true)│
│     ├── for each other drag target:                                  │
│     │    ├── _applyPositionConversion(t, targetState.originalPosition, targetState.originalLeft/Top/Width/Height)│
│     │    └── EditManager._dispatchLayoutMove(t, start, start, canceled=true)│
│     └── EditManager._endLayoutDrag()                                 │
│                                                                     │
└─────────────────────────────────────────────────────────────────────┘
```

### 4.3 위치 계산: `LayoutEditController._computeNewPosition(frame, deltaPxX, deltaPxY, startLeft?, startTop?)`

드래그 중 마우스 이동량(픽셀)을 받아 최종 위치를 계산한다. `position` 모드와 부모 요소 종류에 따라 다른 스냅/클램핑/변환 로직을 적용한다.

다중 선택 드래그에서 각 대상 요소의 시작 위치를 독립적으로 전달할 수 있다. `startLeft`/`startTop`을 생략하면 해당 frame의 `FrameDragState.startLeft`/`startTop`을 사용한다.

**반환값**: `{ left: number; top: number; converted?: { position: FramePosition; left: number; top: number; width: number; height: number } }`

`converted` 필드가 있으면 위치 변환이 필요함을 나타낸다. 드래그 핸들러는 이 필드를 확인하여 `position`, `left`, `top`, `width`, `height`를 모두 갱신한다.

실제 구현은 `src/edit/layout-edit-controller.ts`에 있으며, frame 인스턴스에 의존하지 않고 인자로 받은 frame의 좌표계와 부모 모델(parentModel)을 기반으로 계산한다.

#### 4.3.1 static 모드 (컬럼 그리드)

```
deltaPxX, deltaPxY (마우스 이동 픽셀)
    │
    ▼
deltaMmX = deltaPxX / LayoutPageElement.ppm     ← 픽셀 → mm 변환
deltaMmY = deltaPxY / LayoutPageElement.ppm
    │
    ▼
startX = columnCoords[dragStartLeft].x1         ← 시작 컬럼의 mm 좌표
startY = columnCoords[dragStartLeft].y1 + lineHeight * dragStartTop
newLeftMm = startX + deltaMmX                   ← mm 좌표계에서 이동
newTopMm  = startY + deltaMmY
    │
    ▼
newLeft = 컬럼 탐색: newLeftMm에 가장 가까운 컬럼의 x1을 찾아 해당 인덱스 결정
    │   (정확히 컬럼 범위 안에 없으면 가장 가까운 컬럼으로 스냅)
    │
    ▼
newLeft = clamp(newLeft, 0, columnCount - width)  ← 컬럼 스냅 + 범위 제한
    │
    ▼
maxTop = floor((editableTextHeight - fontSize) / lineHeight) - height + 1
newTop = clamp(round((newTopMm - columnCoords[newLeft].y1) / lineHeight),
               0, maxTop)                          ← 라인 스냅 + 범위 제한
    │
    ▼
return { left: newLeft, top: newTop }

- **static 요소는 편집 영역 밖으로 나갈 수 없다.** 컬럼/라인 스냅과 클램핑으로 항상 편집 영역 내에 유지된다.
- **position 자동 변환은 발생하지 않는다.** 드래그 중 static ↔ absolute 변환이 일어나지 않는다.
```

- **컬럼 스냅**: 프레임의 왼쪽 가장자리가 가장 가까운 컬럼에 스냅된다.
- **라인 스냅**: 프레임의 위쪽 가장자리가 `lineHeight` 단위로 스냅된다.
- **범위 제한**: 프레임가 `columnCount - width` 이상의 컬럼, `maxTop` 이상의 라인으로 이동하지 못한다.
- **문서 영역 밖 변환**: 클램핑 전의 mm 위치가 편집 영역 밖이면 absolute 위치로 자동 변환된다.
- **`maxTop` 계산 (static frame 렌더링 높이 원칙)**: static frame 렌더링 높이 N라인 = `(N-1) * lineHeight + fontSize` (마지막 라인 line gap 제외). 프레임의 렌더링 하단이 `editableTextHeight`를 넘지 않도록: `(top + height - 1) * lineHeight + fontSize ≤ editableTextHeight` → `maxTop = floor((editableTextHeight - fontSize) / lineHeight) - height + 1`. `fontSize`를 누락하면 프레임가 부모 하단까지 내려가지 않는 버그가 재발한다. (`RULES.md § 1.8` 참조)
- `columnCoords`, `lineHeight`, `columnCount`, `editableTextHeight`, `fontSize`는 부모의 `GridCalculatorEngine`(=`parentModel`)에서 가져온다.
- `parentModel`이 없으면 (예: 프레임가 DOM에 연결되지 않은 경우) 시작 위치를 그대로 반환한다.

#### 4.3.2 absolute 모드 (mm 좌표)

```
deltaPxX, deltaPxY (마우스 이동 픽셀)
    │
    ▼
deltaMmX = deltaPxX / LayoutPageElement.ppm     ← 픽셀 → mm 변환
deltaMmY = deltaPxY / LayoutPageElement.ppm
    │
    ▼
newLeft = dragStartLeft + deltaMmX              ← 시작 위치 + 이동량
newTop  = dragStartTop  + deltaMmY
    │
    ▼
 문서 직계 자식인지 확인:
    ├── YES → 클램핑 없이 자유 이동 (음수 좌표 허용)
    │       return { left: newLeft, top: newTop }
    └── NO → 부모 경계 클램핑
        maxLeft = max(0, parentWidth - paddingLeft - paddingRight - width)
        maxTop  = max(0, parentHeight - paddingTop  - paddingBottom - height)
        return { left: clamp(newLeft, 0, maxLeft),
                 top:  clamp(newTop,  0, maxTop) }
```

- **문서 직계 자식**: 클램핑 없이 자유롭게 이동. 음수 좌표도 가능. position은 absolute를 유지한다.
- **다른 프레임 안**: 부모의 padding을 고려하여 프레임가 부모 영역 밖으로 나가지 않도록 클램핑.
- **position 자동 변환은 발생하지 않는다.** absolute 요소가 편집 영역 안으로 들어와도 static으로 변환되지 않는다.

### 4.4 위치 설정 시 파이프라인: `left`/`top` setter

```typescript
set left(value: number) {
  if (this._left === value) return;  // 동일 값이면 무시 (불필요한 리렌더 방지)
  this._left = value;
  this.layout();                     // ← 1) DOM 재배치
  this._rerenderAffectedTextFrames();// ← 2) 주변 텍스트 리플로우
}

set top(value: number) {
  if (this._top === value) return;
  this._top = value;
  this.layout();                     // ← 1) DOM 재배치
  this._rerenderAffectedTextFrames();// ← 2) 주변 텍스트 리플로우
}
```

setter가 호출될 때마다:
1. **`this.layout()`**: GridCalculatorEngine를 사용하여 프레임와 자식 요소의 위치·크기를 재계산하고 DOM 스타일을 업데이트한다.
2. **`this._rerenderAffectedTextFrames()`**: 영향받는 단락들의 텍스트 레이아웃을 재실행하여 이미지/프레임 회피를 다시 계산한다.

### 4.4 드래그 중 position 변환 불가

드래그 중에는 `position` 자동 변환이 발생하지 않는다. static 요소는 항상 static으로, absolute 요소는 항상 absolute로 유지된다.

- **static 요소**: 컬럼/라인 스냅과 클램핑으로 편집 영역 내에 유지된다. 편집 영역 밖으로 드래그해도 absolute로 변환되지 않고 클램핑된 위치에 머무른다.
- **absolute 요소**: 자유롭게 이동하며, 편집 영역 안으로 들어와도 static으로 변환되지 않는다.

position 변환이 필요하면 `convertPosition()`을 명시적으로 호출해야 한다 (4.4.6 참조).

#### 4.4.1 ESC 취소 시 위치/크기/position 복원

ESC 키로 드래그를 취소하면 원래 상태로 완전히 복원된다:

1. `frame.applyPositionConversion(originalPosition, originalLeft, originalTop, originalWidth, originalHeight)` (static ↔ absolute 복원)

`FrameDragState.originalPosition`, `originalLeft`, `originalTop`, `originalWidth`, `originalHeight`는 `_startDrag()`에서 저장된다. 다중 선택의 경우, `LayoutEditController`가 모든 드래그 대상의 시작 상태를 저장하고, ESC 시 각각 `applyPositionConversion()`을 호출하여 원래 상태로 복원한다.

#### 4.4.5 컬럼 보존: `_savedColumns` / `_savedGap`

`position: 'static'` → `position: 'absolute'` 변환 시, `layout()`은 `columns: 1, gap: 0`으로 설정하여 다중 컬럼 단락이 단일 컬럼으로 붕괘되는 문제가 있었다. 이를 방지하기 위해 변환 전 컬럼/갭 설정을 저장한다.

**필드**:
```typescript
private _savedColumns: number | number[] = 1;
private _savedGap: number | number[] = 0;
```

**저장 시점** (`_applyPositionConversion` 호출 시):

| 변환 방향 | 동작 |
|-----------|------|
| `static` → `absolute` | `parentModel.columnWidth.slice(left, left + width)` → `_savedColumns`<br>`parentModel.gaps.slice(left, left + width - 1)` → `_savedGap` |
| `absolute` → `static` | `_savedColumns = 1`, `_savedGap = 0` (기본값 복원, `layout()`이 static 좌표로 재계산) |

**`layout()`에서의 사용**:

```typescript
columns: this.position !== 'absolute'
  ? columnWidth.slice(this.left, this.left + this.width)  // static: 컬럼 슬라이스
  : this._savedColumns,                                     // absolute: 저장된 값
gap: this.position !== 'absolute'
  ? gaps.slice(this.left, this.left + this.width - 1)     // static: 갭 슬라이스
  : this._savedGap,                                         // absolute: 저장된 값
```

이렇게 하면 absolute 모드에서도 프레임 내부의 단락이 원래 컬럼 수를 유지하여 텍스트 레이아웃이 붕괴되지 않는다.

**ESC 취소 시**: `_dragOriginal*` 필드에 드래그 시작 전 원래 `position`/`left`/`top`/`width`/`height`가 저장되어 있으므로, ESC 시 `_applyPositionConversion(_dragOriginalPosition, ...)`을 호출하면 `absolute` → `static` 변환 경로를 타서 `_savedColumns = 1`, `_savedGap = 0`으로 초기화되고 `layout()`이 static 좌표로 컬럼/갭을 재계산한다.

#### 4.4.6 프로그래밍 API: `convertPosition(targetPosition)` / `applyPositionConversion()`

프로그래밍 방식으로 position 모드를 변환할 수 있는 public 메서드. 드래그 중에는 자동 변환이 발생하지 않으므로, 변환이 필요하면 이 메서드를 명시적으로 호출해야 한다.

```typescript
frame.convertPosition('absolute');  // static → absolute
frame.convertPosition('static');    // absolute → static
```

`LayoutEditController`는 드래그 중 position 변환이 필요할 때 `frame.applyPositionConversion(position, left, top, width, height)`를 호출한다. 이 메서드는 `_applyPositionConversion()`의 public wrapper로, position과 좌표/크기를 원자적으로 갱신하고 한 번의 `layout()` 호출로 처리한다.

**static → absolute 변환**:
1. `columnCoords[left].x1` → `absLeft`
2. `columnCoords[left].y1 + lineHeight * top` → `absTop`
3. `absWidth` getter → `absWidth` (컬럼 스팬 → mm)
4. `absHeight` getter → `absHeight` (라인 수 → mm)
5. `_applyPositionConversion('absolute', ...)` 호출 → `_savedColumns`/`_savedGap` 보존

**absolute → static 변환**:
1. `round((left - editAreaLeft) / avgColWidth)` → `clampedColumn` (범위 클램핑)
2. `round((top - editAreaTop) / lineHeight)` → `clampedLine` (범위 클램핑)
3. `round(width / avgColWidth)` → `staticWidth` (최소 1)
4. `round(height / lineHeight)` → `staticHeight` (최소 1)
5. `_applyPositionConversion('static', ...)` 호출 → `_savedColumns = 1`, `_savedGap = 0` 초기화

**주의사항**:
- `parentModel`이 없으면 `Error`를 throw한다. 요소가 DOM에 연결되고 렌더링된 상태에서만 호출 가능.
- 현재 position과 동일한 모드를 지정하면 아무 동작도 하지 않는다 (no-op).
- 드래그 중에는 position 자동 변환이 발생하지 않는다. 변환이 필요하면 드래그 완료 후 `convertPosition()`을 명시적으로 호출해야 한다.

#### 4.4.7 변환 조건 요약

| 현재 position | 조건 | 동작 |
|---------------|------|------|
| `static` | 모든 경우 | 컬럼/라인 스냅 + 클램핑. 편집 영역 밖으로 나갈 수 없음. 변환 없음 |
| `absolute` (문서 직계 자식) | 모든 경우 | 클램핑 없이 자유 이동 (음수 좌표 가능). 변환 없음 |
| `absolute` (다른 프레임 안) | 모든 경우 | 부모 padding 영역 내로 클램핑. 변환 없음 |

### 4.5 부모 변경 모드 (Reparent Mode)

`layoutEditType`이 `'reparent'`인 경우의 드래그 동작. `layoutEditMode = { type: 'reparent' }`로 활성화한다.

#### 4.5.1 개요

reparent 모드에서는 frame를 드래그하여 다른 컨테이너로 옮기거나 부모 밖으로 빼낼 수 있다. 일반 `move` 모드와 달리 부모 경계를 벗어날 수 있으며, mouseup 시점의 커서 위치로 새 부모를 결정한다.

**페이지 간 이동 (다중 페이지 문서)**: reparent 모드는 **페이지를 가로질러** 동작한다 — 커서 아래 컨테이너가 다른 페이지의 frame/TD/페이지면 그곳으로 reparent된다(`_tryReparent`의 좌표 변환이 화면 rect 기반이라 페이지 간 오프셋이 자동 반영된다). 일반 `move` 모드에서도 커서가 드래그 중인 frame의 페이지가 아닌 **다른 페이지** 위로 넘어가면 reparent 드래그 시각화(§4.5.2 부모 밖 자유 이동 + §4.5.3 하이라이트)로 전환되고, 드롭 시 그 페이지(또는 그 페이지의 컨테이너)로 `_tryReparent`된다. 커서가 자기 페이지로 돌아오면 잔여 transform을 정리하고 기존 클램프 move로 복귀한다. **커서가 문서 배경(페이지 없음 — 스프레드 행 사이의 거터 포함)에 있으면 직전 상태를 유지한다(sticky, `_resolveCrossPageDrag`)**: 이미 크로스페이지 드래그 중이면 transform을 유지한 채 계속 따라가고(임시 오버레이·하이라이트만 해제), 소속 페이지로 복귀할 때만 정상 move로 전환한다. 과거에는 배경(`null` 페이지)을 "소속 페이지 복귀"와 동일하게 취급해, 거터를 지날 때마다 크로스페이지 ⇄ 정상 move가 토글되며 프레임 좌표·transform이 오염되어 드롭 위치가 어긋나는 버그가 있었다. 검증: `scripts/verify-crosspage-gutter.mjs`.

**static cross-page 스냅 프리뷰**: static frame을 다른 페이지 위로 드래그하면, `_snapCrossPageStaticPreview`가 타깃 페이지의 그리드 셀(컬럼/라인)에 시각적으로 스냅한다 — 원 페이지에서의 단/라인 단위 이동 체감이 페이지 간에도 유지된다. 스냅된 시각 위치가 곧 드롭 좌표가 되도록 `_tryReparent`와 동일한 mm↔px 변환·`clampStaticToContainer` 공식을 사용한다. absolute frame은 자유 이동으로 폴백한다. 회전 frame도 비회전과 **동일한 인코더 경로**를 탄다(b안 — § 9.1.8): 걸침 전환은 descriptor 인코딩(`encodeSpanDrop`/`encodeSpanCollapse` → `resolveCrossPage`)으로 일어나고 회전은 표시에만 관여한다. 걸침 드래그의 전체 규칙(상자 기준 게이트·스트래들/착지 크기 프리뷰·단수 보존·콘텐츠 실시간 재래핑)은 § 13을 참조한다.

**크로스페이지 드래그 중 오버랩 회피 (임시 오버레이)**: 드래그 중인 frame이 다른 페이지 위로 넘어가면, 드롭 전(드래그 중)에도 타깃 페이지의 문단이 드래그 frame을 실시간으로 회피한다. 드래그 frame은 여전히 원 페이지의 엔진 트리에 있고 `transform`으로만 시각 이동하므로, `TransientOverlay`(`src/engine/transient-overlay.ts`)가 드래그 frame의 `contentType`/`contentElement` 의미론을 유지한 채 `absRect`만 대상 페이지 로컬(mm)로 재배치한 경량 뷰를 제공한다. **이미지(contour 픽셀 판정)**는 `TransientImageOverlay`가 이미지 `displayRect`를 대상 페이지 좌표로 병진하고, `computeTextWrap`은 문단 라인 rect를 원 페이지 좌표로 역병진해 소스 `ImageEngine`에 위임한다 — 오버랩 부분(x 오프셋)은 공통 병진에 불변이므로 픽셀 판정이 좌표계 어긋남 없이 정확하다. `LayoutEditController._applyCrossPageOverlays`가 매 rAF 이동마다 **드래그 중인 모든 frame(단일·다중 선택)**의 `getBoundingClientRect()`(transform 포함)로 대상 페이지 로컬 rect를 계산해 `TransientOverlay`들을 생성하고, `LayoutPageElement.setTransientDragOverlays`가 `PageEngine.setTransientOverlays`(→ `_refreshTextFrameOverlays`가 교차 문단의 `overlayEngines`에 병합) + 문단 `renderForDrag()`로 주입한다. 드롭 시 `_clearTransientOverlay`로 해제되고 실제 `_tryReparent`의 `appendChildData`가 동일 좌표에 실제 frame을 추가해 대체한다(중복 회피 없음). **회전 frame**은 이제 reparent가 지원된다 — `_tryReparent`가 회전 불변인 AABB 중심(드래그 중 transform translate가 이미 반영됨)을 앵커로 `(W/2, H/2)`를 빼 S-공간 원점을 정확히 복원한다(시각 중심은 회전 불변이므로 별도 보정 불필요). 임시 오버레이의 `absTransformS`는 소스 유효 회전(Σθ) 선형부를 유지해 대상 중심 기준 회전으로 재앵커한다. 단, static 그리드 스냅 프리뷰(`_snapCrossPageStaticPreview`)는 회전 frame에서 자유 이동으로 폴백한다.

**editableRootId와 페이지 간 이동**: `editableRootId`가 **frame**을 가리키는 편집기(면머리/광고)에서는 root frame 필터가 모든 후보를 거부하므로 페이지 간 이동이 발생하지 않는다(root 밖 보호). 단, `editableRootId`가 **문서 id**(layout role — `resolveEditableRootId`가 `data.id`를 반환)인 경우에는 문서가 `LayoutFrameElement`가 아니므로 rootFrame으로 취급하지 않고(`instanceof` 검증) `null`로 간주한다 — 이 경우 페이지 간 이동이 정상 동작한다. (과거에는 문서를 `LayoutFrameElement`로 위장 캐스팅해 페이지 후보가 전부 스킵되고 grid 없는 문서가 컨테이너로 반환되어 static reparent가 중단되는 버그가 있었다.)

**히트 테스트 가림 방어 (부모 밖 드래그)**: 부모 밖으로 나온 frame(transform으로 커서를 따라감)은 드롭 지점을 가려 `elementsFromPoint` 스택에 타 페이지/컨테이너가 나타나지 않는다(스택에는 frame의 조상만 남는다). 세 가지 방어로 무력화한다: (1) 부모 밖 진입 시점에만 frame에 `pointer-events: none`을 걸어 히트 테스트에서 제외(드래그 시작 시점에 걸면 mouseup/click 타깃이 페이지로 리타깃되어 더블클릭 편집 진입이 사멸하므로 지연 적용), (2) `EditManager.resolvePageAtPoint`의 rect containment 폴백, (3) `_findReparentContainer` 최종 폴백의 커서 페이지 우선. 검증: `scripts/verify-document-edit.mjs` (31항목).

```typescript
manager.layoutEditMode = { type: 'reparent' };
```

#### 4.5.2 드래그 중 동작: 부모 안/밖 자동 전환

reparent 모드에서는 부모 안과 밖을 자동으로 전환하며 동작한다:

| 상태 | 조건 | 동작 |
|------|------|------|
| **부모 안** | 클램핑 위치 = 자유 이동 위치 | `frame.left`/`frame.top` 설정 (일반 이동), `transform = ''` |
| **부모 밖** | 클램핑 위치 ≠ 자유 이동 위치 | `frame.left`/`frame.top`을 클램핑 위치로 고정, `transform`으로 초과분 이동 |

매 rAF 프레임마다 `_applyReparentDragMove`가 호출되어:

1. `_computeNewPosition`(클램핑 포함)으로 부모 안에서의 최대 이동 위치 계산 → `clamped`
2. 클램핑 없는 자유 이동 위치 계산 → `free`
   - static frame: 시작 위치를 absolute mm로 변환 + delta → 다시 컬럼/라인 인덱스로 변환
   - absolute frame: `startLeft + deltaMm`
3. `clamped == free` → **부모 안**: `frame.left`/`frame.top` 설정, `transform = ''`
4. `clamped != free` → **부모 밖**:
   - 처음 진입 시: `reparentOutside`에 마우스 위치와 클램핑된 frame 위치 기록
   - `frame.left`/`frame.top`을 클램핑 위치로 고정 (frame 렌더링 크기 유지)
   - 진입 시점부터의 마우스 delta를 `frame.style.transform`으로 적용

이 방식으로 부모 안에서는 텍스트 회피 등 일반 렌더링이 동작하고, 부모 밖으로 나가면 frame의 렌더링 크기가 찌그러지지 않는다.

#### 4.5.3 드래그 중 컨테이너 하이라이트

reparent 모드 드래그 중, 커서 위치의 들어갈 수 있는 컨테이너에 **주황색(`#ff9800`) 2px 테두리**가 표시된다.

```
_onMouseMove rAF 콜백
    │
    ▼
_updateReparentHighlight(frame, clientX, clientY)
    │
    ├── _findReparentContainer(frame, clientX, clientY) → candidate
    ├── candidate === frame.parentElement? → target = null (하이라이트 없음)
    ├── target === _reparentHighlightTarget? → no-op (동일 컨테이너)
    ├── 이전 하이라이트 제거: _reparentHighlightTarget.removeAttribute('reparent-target')
    └── 새 하이라이트 설정: target.setAttribute('reparent-target', '')
```

| 속성 | 색상 | 적용 대상 | 조건 |
|------|------|----------|------|
| `reparent-target` | 주황 (`#ff9800`, 2px) | frame, document 또는 `<x-layout-td>` | reparent 드래그 중 들어갈 수 있는 컨테이너. **삽입 모드**에서도 동일한 속성/CSS로 컨테이너 하이라이트 표시 (`InsertController._updateInsertHighlight`)|

하이라이트는 `_onMouseUp`, `_onKeyDown`(ESC), `_cancelAllDrags`(detach)에서 `_clearReparentHighlight()`로 제거된다.

#### 4.5.4 mouseup 시 부모 변경 (`_tryReparent`)

mouseup 시점에 `_tryReparent`가 호출된다. 이 메서드는 **data 추출 → 좌표 변환 → 기존 frame 제거 → 새 frame 생성** 방식으로 동작한다.

```
_onMouseUp (reparent 모드, dragMoved === true)
    │
    ▼
_tryReparent(frame, clientX, clientY, state)
    │
    ├── 1. _findReparentContainer(frame, clientX, clientY) → newContainer
    │   ├── elementsFromPoint로 후보 수집
    │   ├── frame 자신/자손, lock, 비-frame 자식이 있는 frame 제외
    │   ├── `<x-layout-td>` 셀도 후보: static position 자식 frame가 없는 TD만 허용 (빈 TD이거나 absolute frame만 가진 TD)
    │   ├── editableRootId가 **frame**을 가리킬 때만 root frame 내부의 컨테이너로 한정
    │   │   (문서 id 등 비-frame id는 instanceof 검증으로 rootFrame = null 취급 → 제한 없음)
    │   ├── 기하학적 rect containment 폴백 (elementsFromPoint가 컨테이너를 찾지 못한 경우)
    │   │   ├── 드래그 중인 frame의 rect를 완전히 포함하는 가장 안쪽의 TD, 그다음 frame를 querySelectorAll로 순회
    │   │   ├── static position 자식이 있는 TD는 제외; 비-frame 자식이 있는 frame는 제외
    │   │   ├── root frame이 frame일 때만 root 내부 컨테이너로 한정
    │   │   ├── 1px 허용 오차로 서브픽셀 경계 문제 흡수
    │   │   └── 가장 작은 면적(가장 안쪽) 컨테이너를 선택
    │   └── 없으면 커서 지점의 페이지(`resolvePageAtPoint`) 또는 소속 페이지로 폴백
    │
    ├── 2. newContainer === frame.parentElement? → return null (부모 변경 없음)
    │
    ├── 3. frame의 화면 위치(getBoundingClientRect)를 새 컨테이너 내부 mm 좌표로 변환
    │   ├── containerPaddingLeft/Top 고려
    │   └── screenPxToMm() 사용 (scale 보정 적용)
    │
    ├── 4. 소속 페이지 엔진 `ensureCommitted()` — flush-then-read (DirtyPendingError 방지)
    │
    ├── 5. frame.data 추출 (자손 트리 포함, 원래 position/width/height 유지)
    │   └── extractData가 dirty로 거부하면 → console.error + return null (안전 중단, 유실 없음)
    │
    ├── 6. frameData 좌표 변환 (position 유지):
    │   ├── static + newContainer.model →
    │   │   ├── newContainer가 `<x-layout-td>` → left=0, top=0, width=1, height=1 (셀 가득)
    │   │   └── 그 외 → 컬럼/라인 스냅 (left/top만 변환, width/height 유지)
    │   └── absolute (또는 모델 없음) → absolute mm 좌표 (left/top만 변환, width/height 유지)
    │
    ├── 7. frameData.zIndex = 새 컨테이너 최대 z-index + 1
    │
    ├── 8. frame 제거 (removeChildData 또는 remove)
    │
    ├── 9. newContainer.appendChildData(frameData) — 새 frame 생성
    │   └── data setter 전체 파이프라인 실행 (layout + render)
    │
    ├── 10. 제거→추가 도중 실패 시 롤백 (원자성):
    │   ├── appendChildData 실패 → previousContainer.appendChildData(원본 frameData)로 복원
    │   └── 복원 성공 → return { container: previousContainer, newFrame: 복원 frame, reverted: true }
    │
    └── 11. return { container: newContainer, newFrame, reverted: false }
```

**position 유지**: 원래 `static`인 frame는 새 컨테이너에서도 `static`으로 유지되며, 컬럼/라인 스냅이 적용된다. 새 컨테이너가 `<x-layout-td>`이면 `left=0, top=0, width=1, height=1`로 설정되어 셀을 가득 채운다. 원래 `absolute`인 frame는 `absolute`로 유지되며 mm 좌표로 변환된다.

**유실 없음 (원자성)**: 제거→추가는 원자적으로 처리된다. `frame.data` 추출이 dirty로 거부되면(제거 이전이므로) 안전하게 중단되고, 제거 이후 `appendChildData`가 실패하면 드래그 시작 상태(`originalLeft/Top/Width/Height/Position`)로 롤백 복원한다. 복원 실패 시 `reverted: true`와 함께 원 컨테이너·원 위치의 복원 frame을 반환하고, `_onMouseUp`이 `canceled: true`의 `layoutMove`로 통지한다.

**width/height 보존**: `frame.data`에서 추출한 원래 `width`/`height`가 그대로 유지된다. 화면 위치(`getBoundingClientRect`)에서 다시 계산하지 않으므로, 부모 밖으로 드래그하여 frame 렌더링 크기가 찌그러진 상태에서도 올바른 크기로 새 frame가 생성된다.

**zIndex**: 새 컨테이너 내 기존 자식들의 최대 z-index + 1로 설정되어, 옮겨간 frame가 최상위에 표시된다.

**id 보존**: `frame.data`의 `id`가 그대로 전달되므로, 새 frame도 동일한 `id`를 갖는다.

**`appendChildData`**: `LayoutFrameElement`, `LayoutPageElement`, `LayoutTableCellElement`의 public 메서드로, `FrameData`를 받아 `<x-layout-frame>` 요소를 생성하고 `data` setter의 전체 초기화 파이프라인(`_layoutStructure` → `_applyStyle` → `_renderBorder` → `_propagateInheritStyle` → `render`)을 실행하여 반환한다.

**레이아웃 추가/제거 이벤트**: `_tryReparent`는 기존 frame 제거 후 `_dispatchLayoutRemove`, 새 frame 생성 후 `_dispatchLayoutAdd`를 호출하여 레이아웃 변경을 외부에 알린다. `source` 필드는 `'reparent'`로 설정된다.

#### 4.5.5 `_onMouseUp`에서의 reparent 처리

reparent 모드에서 `_onMouseUp`은 transform이 유지된 상태에서 `_tryReparent`를 먼저 호출한다:

```
_onMouseUp (reparent 모드)
    │
    ├── transform 초기화하지 않은 상태에서 _tryReparent 호출
    │   └── getBoundingClientRect()가 transform 반영된 화면 위치 반환
    │
    ├── reparent 성공 시 (reverted: false):
    │   ├── frame.style.transform = '' (frame가 제거되었으므로 의미 없지만 일관성)
    │   ├── manager.selectLayout(newFrame) — 새 frame로 선택 갱신
    │   └── _dispatchLayoutMove(newFrame, ..., newContainer, previousContainer)
    │
    ├── reparent 롤백 복원 시 (reverted: true):
    │   ├── manager.selectLayout(복원 frame) — 원 컨테이너·원 위치에 복원된 frame 선택
    │   └── _dispatchLayoutMove(복원 frame, ..., canceled: true) — 취소 semantics로 통지
    │
    └── reparent 실패 시 (부모 변경 없음):
        ├── frame.style.transform = '' — 원위치 복원
        ├── _computeNewPosition → frame.left/top 설정 (일반 move 처리)
        └── _dispatchLayoutMove(frame, ...)
```

`_finalizeDrop`은 `_onMouseUp`의 try/catch/finally와 분리된 순수 드롭 로직이다. 처리 중 오류가 발생해도 finally가 `_endLayoutDrag()`와 `_restoreDragHitTesting()`을 보장하여 transform·pointer-events·드래그 세션이 잔류하지 않는다.

#### 4.5.6 `layoutMove` 이벤트에 reparent 정보 포함

reparent가 발생하면 `layoutMove` 이벤트에 `newContainer`와 `previousContainer` 필드가 추가된다. 부모 변경이 없으면 두 필드 모두 `undefined`이다. **일반 `move` 모드의 cross-page 드롭에서도 `_tryReparent`를 경유하므로 동일하게 `newContainer`/`previousContainer`가 전달된다.** 롤백 복원(reverted)의 경우 `canceled: true`로 통지된다.

```typescript
manager.addEventListener('layoutMove', (event) => {
  if (event.newContainer) {
    console.log('Reparented:', event.previousContainer?.id, '→', event.newContainer.id);
  } else {
    console.log('Moved within same parent');
  }
});
```

이벤트 payload의 자세한 명세는 `EDITING_EVENTS.md`를 참조한다.

#### 4.5.7 제한 사항

- **자기 자신/자손 안으로 넣을 수 없음**: `elementsFromPoint` 결과에서 frame 자신과 frame의 자손을 제외한다.
- **lock된 frame 안으로 넣을 수 없음**: lock된 컨테이너는 후보에서 제외된다.
- **비-frame 자식이 있는 frame 안으로 넣을 수 없음**: 단락이나 이미지가 이미 들어 있는 프레임는 컨테이너로 부적합 (삽입 모드와 동일한 규칙).
- **static 자식이 있는 TD는 reparent 타겟 불가**: `<x-layout-td>` 셀 중 `position: 'static'`인 자식 frame를 가진 셀은 reparent 타겟에서 제외된다. static frame는 TD content 영역에 100%로 자동 맞춤되므로 두 개 이상 공존할 수 없기 때문이다. 빈 TD이거나 absolute frame만 가진 TD만 reparent 타겟이 될 수 있다.
- **다중 선택 reparent**: 다중 선택 상태에서 reparent 모드 드래그 시 각 frame가 mouseup 위치의 컨테이너로 독립적으로 reparenting된다.
- **ESC 취소 시 원래 부모로 복원**: ESC는 `frame.style.transform = ''`로 초기화하고 position/좌표를 원래 상태로 복원한다. reparenting 자체는 mouseup 시에만 발생하므로 ESC 시점에는 부모가 변경되지 않은 상태이다.
- **새 frame 참조**: reparent 성공 시 기존 frame는 제거되고 새 frame가 생성되므로, 외부에서 기존 frame 참조를 보유하고 있으면 무효화된다. `layoutMove` 이벤트의 `layoutElement`는 새 frame를 가리킨다.

#### 4.5.8 TD 내부 frame의 reparent drag

reparent 모드에서 TD 내부 frame를 드래그하면 셀 블록 drag 대신 frame reparent drag가 실행된다. 두 컨트롤러의 mousedown 핸들러가 reparent 모드에서 cell drag/cell block 처리를 건너뛰도록 협동한다:

```
TD 내부 frame mousedown (reparent 모드)
    │
    ├── LayoutSelectionController._onMouseDown (capture, 먼저 실행)
    │   ├── table 내부 클릭 → TD 추출
    │   ├── manager.layoutEditType === 'reparent'? → cell drag 시작 건너뜀
    │   │   ├── TD 내부 frame를 selectLayout으로 선택
    │   │   └── return (stopImmediatePropagation 호출 안 함 → 이벤트 전파 허용)
    │   └── (reparent 모드가 아니면 기존대로 cell drag 시작)
    │
    └── LayoutEditController._onMouseDown (capture, 나중 실행)
        ├── table 내부 클릭, kc.selection 활성?
        │   └── manager.layoutEditType === 'reparent'? → 셀 블록 갱신 건너뜀
        ├── _findEditableFrameFromEvent → TD 내부 frame 반환
        └── _startDrag(event, frame) → reparent drag 시작
```

이 협동 없이는 `LayoutSelectionController._onMouseDown`이 `stopImmediatePropagation()`으로 이벤트를 소비하여 `LayoutEditController`의 frame drag가 실행되지 않는다. reparent 모드에서만 이 협동 분기가 활성화되며, 일반 move 모드와 읽기 모드에서는 기존대로 cell drag가 동작한다.

### 4.6 Alt+드래그 복제 (Duplicate)

편집 가능한 frame에서 `Alt`를 누른 채 mousedown하면 `LayoutEditController._cloneFrameForAltDrag()`가 선택된 최상위 프레임들을 **같은 부모**에 복제하고, 복제본만 선택한 뒤 그 복제본으로 드래그를 시작한다. 복제본의 z-index는 형제 최대 + 1(`Z_INDEX_MAX_LAYOUT` 클램프)이며 원본은 유지된다.

**정체성 계약 — 루트 id만 교체하면 안 된다.** 복제 입력은 `target.data`(= `FrameEngine.extractData`)이고, `children`은 자식 엔진의 `extractData`로 조립되어 **자손 id가 그대로 실려 있다**. 루트 id만 교체하면 중첩 frame, text-frame, image, table과 그 tr/td/셀 내부 프레임·문단 id가 원본과 중복된다. DOM `id` 속성·엔진 트리 조회(`findEngineById`)·`data` setter의 ID 키 reconcile·직렬화 데이터가 모두 id를 키로 소비하므로, 중복은 복제본 조회를 원본으로 해석시키고 같은 부모 reconcile에서 자식 병합·소실을 만든다.

따라서 복제 데이터는 **단일 소스 `cloneFrameDataWithNewIds`(`src/utils/clone-layout-data.ts`)를 통과**시켜 모든 노드에 새 `genUUID()`를 발급한다. 자식 유니온(배열/단일 leaf)과 테이블 행·셀 재귀를 소유하며, 새 자식 타입은 `never` 소진 검사로 빌드에서 차단된다. id 외 필드(내용·기하·스타일·`contentUid`/`groupMember` 콘텐츠 메타데이터)는 그대로 보존하고 원본 데이터는 변이하지 않는다. 복제본은 `stories[].textFrameIds`에 추가되지 않으므로 스레드 소속을 상속하지 않는다.

검증: `scripts/verify-alt-drag-clone.mjs` (35항목 — 데이터 계층 중첩 frame/문단/테이블 전 자손 재발급·구조 보존·원본 불변, 실제 Alt+드래그 후 `document.data` id 유일, `doc.data = doc.data` 라운드트립 후 복제본 생존, 테이블 프레임, 다중 선택). **검출력**: 루트 id만 교체하던 구 구현에서 중복 id 관련 8항목이 FAIL한다.

---

## 5. 텍스트 회피 (Text Reflow) 상세

### 5.1 개요

드래그 중 프레임가 이동하면 주변 단락의 텍스트가 실시간으로 프레임를 회피하여 다시 배치된다. 이것이 신문 레이아웃 엔진의 핵심 기능이다: 텍스트가 이미지나 다른 프레임 주변을 자연스럽게 흘러가는 동작.

### 5.2 `_rerenderAffectedTextFrames()` 호출 흐름

```
left/top setter 호출
    │
    ▼
_rerenderAffectedTextFrames()
    │
    ├── 1) 자식 단락 수집
    │   for (item of this.items):
    │     if item.type === 'text-frame' → affected.add(item)
    │
    ├── 2) 형제 단락 수집
    │   for (sibling of this.parentElement.items):
    │     if sibling === this → skip
    │     _collectTextFrames(sibling, affected)
    │         ├── textFrame → add
    │         └── frame → 재귀적으로 자식 탐색
    │
    └── 3) 수집된 단락 리렌더
        for (p of affected):
          p._structureDirty = true     ← 구조 변경 플래그
          p.render()                    ← 전체 렌더 파이프라인 재실행
```

**수집 범위**:
- **자식 단락**: 이동하는 프레임 안에 포함된 단락들. 프레임가 이동하면 내부 단락도 함께 이동하므로 재배치가 필요하다.
- **형제 단락**: 같은 부모 안에 있는 다른 프레임/단락. 프레임가 이동하면 형제 단락의 오버랩 회피 영역이 변하므로 리렌더가 필요하다.

### 5.3 단락 렌더 파이프라인 (`textFrame.render()`)

```
textFrame.render()
    │
    ▼
_structureDirty === true?
    │
    ├── YES → 전체 재생성
    │   ├── layout() 호출
    │   │   └── GridCalculatorEngine 생성/업데이트
    │   │       ├── 컬럼 폭, 라인 높이, 간격 계산
    │   │       └── ppm (pixels-per-mm) 측정
    │   │
    │   ├── TextFrameEngine.create()
    │   │   ├── textWrapRects 수집
    │   │   │   └── computeTextWrapSizeMm(): 이미지/프레임의 오버랩 영역 계산 (mm 좌표계)
    │   │   │       ├── 캔버스 픽셀 스캔 (불투명 픽셀 감지)
    │   │   │       ├── textWrapOffset 적용 (타원형 패딩 존)
    │   │   │       └── 차단 범위(BlockingRange) 리스트 반환
    │   │   │           └── 각 컬럼별: { top, bottom } (픽셀 단위)
    │   │   │
    │   │   └── _overlayRectsMm 캐시에 저장
    │   │
    │   └── layoutText() 호출
    │       └── _layoutTextIntoColumns()
    │           ├── _parseContents() — 텍스트 파싱
    │           ├── 각 컬럼마다:
    │           │   ├── _createLineWithParts() — 라인 생성 (mm 좌표 직접 계산)
    │           │   │   ├── 오버랩 영역 확인
    │           │   │   │   └── _overlayRectsMm에서 해당 컬럼의 차단 범위 조회
    │           │   │   ├── 차단 영역이 있으면:
    │           │   │   │   └── COVER 라인 생성 (빈 라인, 텍스트 없음)
    │           │   │   └── 차단 영역이 없으면:
    │           │   │       └── 정상 라인 생성 (parts로 구성)
    │           │   ├── 문자 단위 배치:
    │           │   │   ├── _charWidthPx() — 각 문자 폭 측정 (Canvas measureText)
    │           │   │   ├── part 너비 초과 시 다음 part로 이동
    │           │   │   └── 모든 part 초과 시 다음 라인으로 줄바꿈
    │           │   └── 오버플로우 시 다음 컬럼으로 이동
    │           └── _columnContents에 결과 저장
    │
    └── render() 호출
        └── 각 자식 column 요소의 renderText() 호출
            └── DOM 업데이트 (span 기반 diff 렌더링)
```

### 5.4 오버랩 회피 (TextWrap Avoidance) 상세

텍스트가 이미지나 프레임 주변을 흘러가는 메커니즘:

#### 5.4.1 오버랩 영역 계산: `computeTextWrapSizeMm()`

```
이미지/프레임 위치 변경
    │
    ▼
computeTextWrapSizeMm(lineRectMm, overlayElement)
    │
    ├── 캔버스 사용 가능?
    │   ├── YES → 픽셀 단위 정밀 스캔
    │   │   ├── 이미지 캔버스에서 해당 컬럼 범위의 픽셀 스캔
    │   │   ├── 각 불투명 픽셀에 대해:
    │   │   │   ├── textWrapOffset 적용 (타원형 패딩)
    │   │   │   │   ndx = dx / horizontalPadding
    │   │   │   │   ndy = dy / verticalPadding
    │   │   │   │   if (ndx² + ndy² ≤ 1) → 패딩 존 내
    │   │   │   ├── 패딩 존 내 픽셀의 차단 범위 계산
    │   │   │   └── 차단 범위를 left/right로 확장 (padLeft, padRight)
    │   │   └── 결과: BlockingRange[] (컬럼별 top/bottom)
    │   │
    │   └── NO → 기하학적 사각형 계산 (fallback)
    │       └── 불투명 영역 + padding → 확장된 사각형
    │
    └── 결과: TextWrapParts[] (각 컬럼별 차단 범위)
```

#### 5.4.2 textWrapOffset (타원형 패딩)

`textWrapOffset`은 `ImageData`의 속성으로, 이미지의 불투명 영역 주변에 텍스트 회피 영역을 추가한다.

```typescript
// number인 경우: 모든 방향에 동일한 패딩 (mm)
textWrapOffset: 5

// 객체인 경우: 방향별 비대칭 패딩 (mm)
textWrapOffset: { top: 2, right: 5, bottom: 2, left: 5 }
```

- 값은 mm 단위이며, 내부적으로 `LayoutPageElement.ppm`을 사용해 픽셀로 변환된다.
- 타원형 패딩(`ndx² + ndy² ≤ 1`)을 사용하여 자연스럽게 둥근 회피 영역을 만든다.
- 투명 픽셀은 텍스트를 차단하지 않는다.

#### 5.4.3 텍스트 레이아웃에서의 오버랩 적용

`_createLineWithParts()`에서 각 라인을 생성할 때:

1. 현재 컬럼의 오버랩 영역을 `_overlayRects`에서 조회
2. 현재 y 위치와 오버랩 영역이 겹치면:
   - **COVER 라인**: 텍스트가 없는 빈 라인. 오버랩 영역의 높이만큼 공간을 차지한다.
   - **PART 분할**: 오버랩 영역이 라인 중간에 있으면, 라인을 여러 part로 나누어 오버랩 영역을 우회한다.
   - 각 part의 `left`(mm)와 `width`(mm)는 오버랩 영역을 제외한 가용 공간을 기반으로 계산된다.

### 5.5 `_collectTextFrames()` 재귀 탐색

```
_collectTextFrames(element, set)
    │
    ├── element.type === 'text-frame'
    │   └── set.add(element)  ← 단락 발견, 수집
    │
    ├── element.type === 'frame'
    │   └── for (child of element.items):
    │       _collectTextFrames(child, set)  ← 중첩 프레임 재귀 탐색
    │
    └── element.type === 'image'
        └── (이미지는 단락이 아니므로 무시)
```

---

## 6. ESC 키 취소 (Drag Cancel)

### 6.1 동작

드래그 중 ESC 키를 누르면:

1. **이벤트 전파 차단**: `event.preventDefault()` + `event.stopPropagation()`을 호출한다. `stopPropagation()`은 ESC가 window keydown 리스너(호스트 프로그램의 모드 전환 핸들러)까지 전파되어 편집 모드가 select로 빠지는 부작용을 막는다. `InsertController._onKeyDown`과 동일 정책으로, 동작 취소만 수행하고 모드는 유지한다.
2. **rAF 취소**: 대기 중인 `requestAnimationFrame` 콜백을 취소한다.
3. **리스너 해제**: `document`에 등록된 `mousemove`, `mouseup`, `keydown` 리스너를 모두 제거한다.
4. **상태 초기화**: `FrameDragState.isDragging = false`, `FrameDragState.dragMoved = false`로 설정한다.
5. **커서 복원**: `frame.style.cursor`를 `'grab'`(편집 가능 시) 또는 `''`(편집 불가 시)로 복원한다.
6. **위치/크기/position 복원**: `_applyPositionConversion(frame, originalPosition, originalLeft, originalTop, originalWidth, originalHeight)`를 호출하여 원래 상태로 복원한다. `applyPositionConversion()`은 private 필드를 원자적으로 갱신하고 `layout()` + `_renderAffectedTextFrames()`를 한 번만 실행하여 텍스트도 원래 배치로 복원한다. `LayoutEditController`는 `frame.applyPositionConversion()` public wrapper를 호출한다.
7. **다중 선택 복원**: 모든 드래그 대상의 시작 상태를 `applyPositionConversion()`으로 복원한다.

### 6.2 구현

```typescript
private _onKeyDown = (event: KeyboardEvent): void => {
  const frame = this._activeDragFrame;
  if (!frame) return;
  const state = this._dragStates.get(frame);
  if (!state || !state.isDragging) return;
  if (event.key !== 'Escape') return;

  event.preventDefault();
  event.stopPropagation();
  if (state.rafId !== null) {
    cancelAnimationFrame(state.rafId);
    state.rafId = null;
  }
  document.removeEventListener('mousemove', this._onMouseMove);
  document.removeEventListener('mouseup', this._onMouseUp);
  document.removeEventListener('keydown', this._onKeyDown);
  state.isDragging = false;
  state.dragMoved = false;
  this._flushRerenderAffectedTextFrames(frame, state);
  frame.style.cursor = this._isFrameEditable(frame) ? 'grab' : '';

  const manager = layoutDocEl.editManager;
  const dragTargets = manager._getDragTargets();
  const isTopLevel = dragTargets.includes(frame);

  if (isTopLevel) {
    this._applyPositionConversion(
      frame,
      state.originalPosition,
      state.originalLeft,
      state.originalTop,
      state.originalWidth,
      state.originalHeight,
    );
    manager._dispatchLayoutMove(frame, state.originalLeft, state.originalTop, state.originalLeft, state.originalTop, true);
  }

  for (const target of dragTargets) {
    if (target === frame) continue;
    const targetState = this._getOrCreateDragState(target);
    this._applyPositionConversion(
      target,
      targetState.originalPosition,
      targetState.originalLeft,
      targetState.originalTop,
      targetState.originalWidth,
      targetState.originalHeight,
    );
    manager._dispatchLayoutMove(
      target,
      targetState.originalLeft,
      targetState.originalTop,
      targetState.originalLeft,
      targetState.originalTop,
      true,
    );
  }

  manager._endLayoutDrag();
  this._activeDragFrame = null;
}
```

### 6.3 리스너 수명 주기

| 이벤트 | 등록 시점 | 해제 시점 |
|--------|----------|----------|
| `mousemove` | `LayoutEditController._startDrag` | `LayoutEditController._onMouseUp`, `LayoutEditController._onKeyDown(ESC)` |
| `mouseup` | `LayoutEditController._startDrag` | `LayoutEditController._onMouseUp`, `LayoutEditController._onKeyDown(ESC)` |
| `keydown` | `LayoutEditController._startDrag` | `LayoutEditController._onMouseUp`, `LayoutEditController._onKeyDown(ESC)` |

모든 드래그 종료 경로(mouseup, ESC)에서 세 리스너가 모두 해제됨을 보장한다.

### 6.4 `layoutMove` 이벤트 흐름

```
┌──────────────────────────────────────────────────────────┐
│               드래그 완료 (mouseup)                       │
│                                                          │
│  LayoutEditController._onMouseUp                           │
│      ├── 리스너 해제 (mousemove, mouseup, keydown)        │
│      ├── rAF 취소                                         │
│      ├── FrameDragState.isDragging = false                  │
│      ├── _flushRerenderAffectedTextFrames(frame, state)   │
│      ├── FrameDragState.dragMoved === false? → return (클릭이었음) │
│      ├── 최종 위치 계산: _computeNewPosition(frame, delta, startLeft, startTop)│
│      ├── if (converted) _applyPositionConversion(frame, ...) │
│      ├── else frame.left = left → layout() + reflow        │
│      ├──      frame.top  = top  → layout() + reflow        │
│      └── EditManager._dispatchLayoutMove(                 │
│              frame, startLeft, startTop, frame.left, frame.top, false)│
│                        │                                  │
│                        ▼                                  │
│          layoutMove 이벤트 발생                            │
│          (canceled = false, left/top = 최종 위치)          │
└──────────────────────────────────────────────────────────┘

┌──────────────────────────────────────────────────────────┐
│               드래그 취소 (ESC)                           │
│                                                          │
│  LayoutEditController._onKeyDown                          │
│      ├── rAF 취소                                         │
│      ├── 리스너 해제 (mousemove, mouseup, keydown)        │
│      ├── FrameDragState.isDragging = false, dragMoved = false│
│      ├── _flushRerenderAffectedTextFrames(frame, state)     │
│      ├── cursor = 'grab' (편집 가능 시)                   │
│      ├── _applyPositionConversion(frame, originalPosition, originalLeft/Top/Width/Height)│
│      │    → layout() + reflow                              │
│      └── EditManager._dispatchLayoutMove(                 │
│              frame, originalLeft, originalTop, originalLeft, originalTop, true)│
│                        │                                  │
│                        ▼                                  │
│          layoutMove 이벤트 발생                            │
│          (canceled = true, left/top = originalLeft/originalTop)│
└──────────────────────────────────────────────────────────┘
```

**발생 조건**: `FrameDragState.dragMoved === true`일 때만. 3px 이하의 이동(클릭으로 간주)에서는 `layoutMove` 이벤트가 발생하지 않는다.

**ESC 취소 시**: `left`/`top` 값은 `previousLeft`/`previousTop`과 동일하다. 이동이 취소되어 원래 위치로 복원되었음을 나타낸다.

---

## 7. 전체 드래그-리플로우 플로우차트

```
┌──────────────────────────────────────────────────────────────────────────┐
│                          사용자가 frame를 드래그                           │
└──────────────────────┬───────────────────────────────────────────────────┘
                       │
                       ▼
            ┌─────────────────────┐
             │ _onMouseDown (capture)│ ← document capture; 편집 가능 frame 감지
             │ (button=0 필터)      │
             └──────────┬──────────┘
                        │
                        ▼
             ┌─────────────────────┐
             │ _onMouseMove         │ ← rAF로 60fps 쓰로틀링
             │ delta > 3px? →      │    이동 임계값 초과 시 드래그로 인식
             │   dragMoved = true  │
             └──────────┬──────────┘
                        │
                        ▼
             ┌─────────────────────┐
             │ _computeNewPosition  │ ← position 모드에 따라 분기
             │ (frame, dx, dy, ...)   │
             │                     │
             │  ┌─────────────────┐│
             │  │ absolute 모드   ││ ← mm 좌표 + padding 경계 클램핑
             │  │ clamp(0, max)   ││
             │  └────────┬────────┘│
             │           │         │
             │  ┌─────────────────┐│
             │  │ static 모드      ││ ← 컬럼 스냅 + 라인 스냅 + 범위 제한
             │  │ 컬럼 인덱스 스냅 ││
             │  │ 라인 단위 스냅   ││
             │  └────────┬────────┘│
             │           │         │
             └───────────┼─────────┘
                         │
                         ▼
             ┌─────────────────────┐
             │ frame.left = newLeft │ ← setter 호출
             │ frame.top  = newTop  │
             └──────────┬──────────┘
                        │
               ┌────────┴────────┐
               │                  │
               ▼                  ▼
     ┌──────────────────┐  ┌───────────────────────────┐
     │   frame.layout()   │  │ _renderAffectedTextFrames│
     │                  │  │                             │
     │ GridCalculatorEngine   │  │ 1) 자식 단락 수집           │
     │ 재계산           │  │ 2) 형제 단락 수집           │
     │ DOM 스타일 업데이트│  │ 3) _structureDirty = true  │
     │                  │  │ 4) textFrame.render() 호출   │
     └────────┬─────────┘  └──────────┬──────────────────┘
             │                       │
             │              ┌────────┴────────┐
             │              │                 │
             │              ▼                 ▼
             │    ┌─────────────────┐  ┌────────────────────┐
             │    │ layout()       │  │ TextFrameEngine    │
             │    │ (구조 재계산)   │  │ .create()           │
             │    │                │  │                     │
             │    │ ppm 측정       │  │ textWrapRects 수집    │
             │    │ 컬럼 폭 계산   │  │ ┌─────────────────┐ │
             │    │ 라인 높이 계산 │  │ │computeTextWrapSizeMm │ │
             │    └────────┬────────┘  │ │                 │ │
             │             │           │ │ 캔버스 픽셀 스캔 │ │
             │             │           │ │ textWrapOffset   │ │
             │             │           │ │ 타원형 패딩 존   │ │
             │             │           │ └────────┬────────┘ │
             │             │           │          │          │
             │             │           │          ▼          │
             │             │           │ _overlayRects 캐시   │
             │             │           └────────┬────────────┘
             │             │                    │
             │             │                    ▼
             │             │           ┌────────────────────┐
             │             │           │ layoutText()        │
             │             │           │ _layoutTextIntoColumns│
             │             │           │                     │
             │             │           │ 각 컬럼마다:        │
             │             │           │ ├── _createLineWithParts│
             │             │           │ │   ├── 오버랩? → COVER 라인 │
             │             │           │ │   └── 정상 → PART 분할 │
             │             │           │ ├── 문자 단위 배치  │
             │             │           │ └── 오버플로우 → 다음 컬럼│
             │             │           └────────┬────────────┘
             │             │                    │
             │             │                    ▼
             │             │           ┌────────────────────┐
             │             │           │ renderText()        │
             │             │           │ (DOM 업데이트)      │
             │             │           │                     │
             │             │           │ span 기반 diff 렌더링│
             │             │           │ data-source-offset  │
             │             │           │ 기반 재사용/갱신    │
             │             │           └────────────────────┘
             │             │
             └─────┬───────┘
                   │
                   ▼
          ┌──────────────────────┐
          │ 다음 rAF 프레임      │ ← 60fps 쓰로틀링
          │ (또는 mouseup/ESC)   │
          └──────────────────────┘
```

---

## 8. 키보드 단축키

| 입력 | 동작 | 구현 여부 | 발생 이벤트 |
|------|------|-----------|------------|
| 클릭 | 단일 선택 | ✅ | `layoutSelectionChange` |
| Ctrl+클릭 / Cmd+클릭 | 다중 선택 (토글) | ✅ | `layoutSelectionChange` |
| 마우스 드래그 | 선택된 frame 이동 | ✅ | `layoutMove` (canceled=false) |
| ESC (드래그 중) | 드래그 취소, 시작 전 위치로 복원 | ✅ | `layoutMove` (canceled=true) |
| 리사이즈 핸들 드래그 | 선택된 frame 크기 조정 (4방향) | ✅ | `layoutResize` (canceled=false) |
| ESC (리사이즈 중) | 리사이즈 취소, 시작 전 크기로 복원 | ✅ | `layoutResize` (canceled=true) |
| Escape | 전체 선택 해제 | ❌ | — |
| Delete | 선택된 요소 삭제 | ❌ | — |
| 방향키 | 선택 이동 | ❌ | — |
| `ESC` (삽입 모드 드래그 중) | 삽입 취소 | ✅ | `insertCancel` |

---

## 9. 제한 사항

- **드래그 대상**: `<x-layout-frame>`만 드래그 이동할 수 있다.
- **리사이즈 대상**: `<x-layout-frame>`만 리사이즈할 수 있다. `<x-layout-page>`는 리사이즈할 수 없다.
- **리사이즈 방향**: 상/하/좌/우 4방향만 지원한다. 대각선 리사이즈는 지원하지 않는다.
- **리사이즈 단일 요소**: 리사이즈는 항상 단일 요소에만 적용된다. 다중 선택 상태에서도 리사이즈 핸들을 드래그하면 해당 요소만 크기가 변경된다.
- **선택 대상**: `<x-layout-frame>`만 선택할 수 있다. `<x-layout-page>`, `<x-layout-text-frame>`, `<x-layout-image>`, `<x-layout-column>`은 레이아웃 선택 대상이 아니다.
- **중첩 요소 무시**: 다중 선택 드래그 시 선택된 요소들 중 ancestor-descendant 관계에 있으면 가장 상위(ancestor) 요소만 이동하고 하위(descendant) 요소는 무시된다. 하위 요소는 상위 요소와 함께 자연스럽게 이동하므로 별도 이동 처리가 불필요하다. `EditManager.getTopLevelDragTargets()`가 이 필터링을 수행한다.
- **텍스트 편집과 독립**: 레이아웃 선택은 텍스트 편집 포커스와 무관하게 동작한다. 한 단락이 텍스트 편집 중이더라도 레이아웃 요소를 선택할 수 있다.
- **시각적 피드백**: 선택 표시는 `box-shadow`를 사용하므로 요소의 레이아웃에 영향을 주지 않는다. `outline`은 기존 `border`와 충돌할 수 있어 사용하지 않는다.
- **rAF 쓰로틀링**: 드래그 중 위치 업데이트는 `requestAnimationFrame`으로 60fps로 제한된다. 중복 rAF 요청은 무시된다.
- **이동 임계값**: mousedown 후 3px 이하의 이동은 클릭으로 간주하며, 드래그로 인식되지 않는다.
- **`FrameDragState.dragMoved` / `FrameResizeState.moved` 플래그**: 드래그/리사이즈 후 `click` 이벤트가 발생하면 빈 영역 클릭으로 처리되어 선택이 해제되는 것을 방지하기 위해, `LayoutEditController`는 실제 이동이 있었을 때(`dragMoved` 또는 `moved`가 `true`) `EditManager._suppressLayoutClick()`를 호출하여 후속 `click` 이벤트를 억제한다. 이 메서드는 window capture phase에 일회성 click 리스너를 등록하여 `LayoutSelectionController._onClick`보다 먼저 click을 소비한다. click이 발생하지 않으면 200ms 타임아웃으로 자동 제거된다.
- **`parentModel` 필수**: `LayoutEditController._computeNewPosition`에서 `position: 'static'` 모드는 `parentModel`(부모의 `GridCalculatorEngine`)이 필요하다. 없으면 시작 위치를 그대로 반환한다.
- **`maxTop` 계산 (static frame 렌더링 높이 원칙)**: static frame 렌더링 높이 N라인 = `(N-1) * lineHeight + fontSize` (마지막 라인 line gap 제외). 프레임 렌더링 하단이 `editableTextHeight`를 넘지 않도록 `maxTop = floor((editableTextHeight - fontSize) / lineHeight) - height + 1`로 계산한다. `fontSize`를 누락하면 프레임가 부모 하단까지 내려가지 않는 버그가 재발한다. (`RULES.md § 1.8` 참조)
- **문서 영역 밖 드래그**: 문서 직계 자식 프레임(`this.parentElement?.type === 'document'`)만 위치 변환 대상이다. 다른 프레임 안에 중첩된 프레임는 이 동작의 대상이 아니다.
- **absolute → static 변환 시 크기 근사**: 절대 위치에서 static으로 복귀할 때 `width = round(absWidth / avgColWidth)`, `height = round(absHeight / lineHeight)`로 근사 변환한다. 정밀한 값이 아닐 수 있으므로 사용자가 조정해야 할 수 있다.
- **회전 프레임 편집 (v2)**: 회전은 차단 플래그가 아니라 변환 체인의 연속 파라미터로 통합됐다 — v1의 가드(리사이즈 핸들 비활성·reparent 거부·insert 거부·placegun 거부·마키 제외)는 전면 소거됐고, 모든 편집 기능이 회전 프레임에 동일하게 적용된다. 전체 계약(연산별 변환 소스·시각 앵커 보정·회전 AABB 클램프·상속 계약·DO NOT)은 아래 **§ 9.1**을 참조한다.

### 9.1 회전 프레임 편집 (v2 — 1급 통합)

> **통합 기록**: 본 절은 구 독립 설계 문서 `FRAME_ROTATION_EDIT_V2.md`(2026-11-09 설계 확정·구현, 2026-11-10 b안 확정)을 2026-11-11 흡수 통합한 것이다. 가드 소거 전수 목록(G-1~G-10)·리뷰 반영(A/B/C)·소급 기록(I-1~I-3)은 `FRAME_HISTORY.md` 참조. 엔진 변환 체인 계약은 `ENGINE.md` § 13.

#### 9.1.0 원칙 (RC 계약)

| # | 계약 | 내용 |
|---|---|---|
| RC-1 | 회전은 연속 파라미터 | `rotation`(기본 0)은 차단 플래그가 아니라 변환 체인의 파라미터다. 0 = 항등 변환. `isRotatedFrame`류 술어의 진입 차단 용법은 전면 폐지(공개 API 호환으로 `@deprecated` 존치) |
| RC-2 | 가드 전면 제거 | 어떤 편집 기능도 회전 때문에 거부/제외되지 않는다 — "누락 없이 기존의 모든 기능을 회전 프레임에 동일하게 적용" |
| RC-3 | rotation=0 byte-identity | 회전 0 프레임의 모든 편집 동작은 현행과 byte-identical(역회전 항등·앵커 보정 0·클램프 확장 0). 전체 기존 verify 패밀리가 검증관 |
| RC-4 | 화면→선언: 역회전 후 기존 수학 | 화면 델타는 `inverseRotateDelta`(역회전, 회전 0이면 항등)로 선언(S) 공간 델타로 강등한 뒤 **기존 수학을 그대로** 통과시킨다. `_computeNewSize`·`_computeNewPosition`의 내부 수학을 회전 때문에 수정하지 않는다 |
| RC-5 | 선언→화면: 회전 AABB/쿼드 | 화면 좌표가 필요한 곳(히트·클램프·프리뷰)은 `rotatedAabbOf()`/`getBoundingClientRect()`(회전 transform 반영)을 쓴다 — 스켈레톤 rect는 회전 시 과소 포함 |
| RC-6 | 엔진 S-공간 수학 불변 | 엔진 내부(래핑·그리드·오버랩 간격·absRect)는 계속 S 공간에서 계산한다. v2 변경은 편집 레이어 + 프레임 DOM에 국한 |

**크기 고정 시맨틱**: static 프레임의 선언은 **단수(컬럼 개수·라인 수)**이고 단 너비→mm 변환은 렌더 시점 공식(`absWidth` 등)이 소유한다 — 리사이즈는 단수를 바꾸지 mm을 직접 바꾸지 않는다. absolute는 mm가 선언이다. 이 시맨틱은 회전 여부와 무관하게 동일하다.

#### 9.1.1 연산별 변환 소스 (핵심 표 — 이 표가 틀리면 전부 틀린다)

| 연산 | 화면 델타 → 선언(S) 공간 | 변환 소스 | 근거 |
|---|---|---|---|
| **이동 (move)** | `inverseRotateDelta(frame.engine.parent.absTransform, dxMm, dyMm)` | **부모** absTransform | 프레임 자기 회전은 중심 기준이라 left/top 병진에 무관. 부모 체인의 회전(Σθ_조상)이 부모 로컬 공간을 회전시키므로 그 역만 필요 |
| **리사이즈** | `inverseRotateDelta(frame.engine.absTransform, dxMm, dyMm)` | **자기** absTransform | 리사이즈 핸들은 프레임의 회전된 로컬 축(Σθ = 조상+자기)을 따라 움직인다. 선언 rect의 축은 화면에서 R(Σθ) 방향 |
| **시각 앵커 보정 (absolute)** | 보정량 산출에 **자기 `rotation`만** 사용 | 호스트 transform | 보정은 "부모 로컬 점의 보존"이고 부모 변환은 강체라 양변에 동일 적용돼 상쇄 |

- px→mm 변환(`manager.screenDeltaToMm`)은 **회전보다 먼저** 한다(균등 스케일이라 회전과 교환 — 현행 move 경로와 동일 순서).
- `inverseRotateDelta`는 병진 전용(`t.b, t.c ≈ 0`)이면서 **`t.a > 0`**일 때만 항등을 반환한다 — `a > 0` 게이트가 180°(선형부 `−I`)를 항등으로 오판해 이동/리사이즈 방향을 반전시키는 것을 막는다(`ENGINE.md` § 13.2 · V2-19/M-6).
- 클릭→캐럿·텍스트 드래그 점 매핑: `true_mm = (client − pageOrigin) / (ppm·scale)` → `local = T_para⁻¹ · true_mm` → `S_mm = parentAbsRect.origin + local` (`_getOffsetFromPointEngine`).

#### 9.1.2 리사이즈 파이프라인 (8핸들)

3단계 — `_computeNewSize` 내부 수학은 **불변**:

1. **역회전 강등**(진입부, absolute/static 분기 공통 1회): `screenDeltaToMm` → `inverseRotateDelta(frame.engine.absTransform, …)`.
2. **기존 수학 통과**: absolute는 switch(handle) 8분기(코너/Shift 비율 포함), static은 단/라인 양자화. 최소 크기(static 1단/1라인, absolute 5mm/5mm — 자식 min-bound 포함, 회전 자식은 `rotatedAabbOf` 기준)도 기존 그대로.
3. **시각 앵커 보정**(absolute 전용, § 9.1.3) + **회전 AABB 클램프**(§ 9.1.4). static은 앵커 보정 없음 — 앵커는 "반대쪽 그리드 셀"(선언 인덱스)이며, 시각 드리프트(중심 이동으로 반대 모서리가 화면에서 움직이는 것)는 중심 회전 모델의 귀결로 명시적으로 수용한다.

- **프리뷰는 공짜**: 리사이즈 중 `frame.left/width` 선언 setter가 DOM을 갱신하고 호스트 `rotate(θ)` transform이 그 위에 적용되므로 회전된 박스가 실시간 리사이즈된다 — 회전 전용 프리뷰 경로를 만들지 않는다. ESC 취소도 선언 공간이라 수정 불요.
- **핸들 커서 방향 매핑**: 핸들은 회전하지만 CSS 커서는 축정렬이므로 유효 회전각(θ mod 90°)에 따라 핸들별 커서를 회전 매핑한다 — 90° 배수에서 `ew↔ns`·`nwse↔nesw` 스왑, 45° 배수에서 축↔대각 전환(`frame.element.ts` 핸들 스타일 주입).
- **멀티 선택 전파(`_applyMultiResize`)**: 크기 델타는 프레임 로컬 축의 스칼라라 회전 불변(단순 전파). **병진 델타**(`deltaLeft/Top`)는 메인 프레임 로컬 공간의 차분이므로 대상 프레임 로컬로 재강등한다: `inverseRotateDelta(el.engine.absTransform, rotateDeltaLinear(mainFrame.engine.absTransform, dLeft, dTop))` — `R_target⁻¹ · R_main`. 회전 0이면 양변 항등 → byte-identical(V2-21).

#### 9.1.3 시각 앵커 보정 (absolute — 반대 핸들 화면 고정)

리사이즈 중 **반대편 핸들의 화면(P 공간) 위치가 고정**돼야 한다(PowerPoint/InDesign 관례). 회전 0에서는 "반대 모서리 선언 좌표 고정"과 동치라 현행이 곧 정답이지만, 회전≠0에서는 중심 회전 모델 때문에 선언만 고정하면 반대 모서리가 화면에서 흐른다. 호스트 변환은 프레임 자기 θ만 선형부로 적용한다(부모 회전은 양변에 동일 적용돼 상쇄). 프레임 로컬 점 q의 부모-로컬 위치:

```
A(q, C) = (left, top) + C + R(θ)·(q − C),   C = (W/2, H/2)
```

고정점 q_fix(핸들별 — 각 rect의 로컬 좌표):

| 핸들 | 고정 대상 | q_fix (old rect) | q_fix (new rect) |
|---|---|---|---|
| right | 좌측 모서리선 | (0, 0) | (0, 0) |
| left | 우측 모서리선 | (W, 0) | (W′, 0) |
| bottom | 상단 모서리선 | (0, 0) | (0, 0) |
| top | 하단 모서리선 | (0, H) | (0, H′) |
| se | nw 코너 | (0, 0) | (0, 0) |
| nw | se 코너 | (W, H) | (W′, H′) |
| ne | sw 코너 | (0, H) | (0, H′) |
| sw | ne 코너 | (W, 0) | (W′, 0) |

**적용 방식 — 원점 재산출**(`anchorDelta`, `src/engine/affine-transform.ts`): 보정량을 `left += dl`로 가산하면 원점 이동 핸들(left/top/nw/ne/sw)에서 `(L0−L1)` 항이 누락되고, 클램프가 걸리면 크기 차로 역산할 수도 없다. 크기 클램프·스냅이 끝난 뒤 **옛 원점(sLeft/sTop)과 옛/새 크기로 원점을 직접 재산출**한다:

```ts
// B(q, W, H) = (W/2, H/2) + R(θ)·(q − (W/2, H/2))   (부모-로컬, 원점 제외)
left = sLeft + B.x(q0, sWidth, sHeight) − B.x(q1, width, height);
top  = sTop  + B.y(q0, sWidth, sHeight) − B.y(q1, width, height);
// 보정 후 § 9.1.4 클램프 상/하한으로 재클램프 — 반대편 고정이 부모 밖으로 밀면 클램프가 우선.
```

**worked example(θ=90°, right 핸들, W 100→W′ 120)**: `Δleft = (W−W′)/2 = −10`, `Δtop = (W′−W)/2 = +10` — 부호 고정 표본(V2-3). 부호가 어긋나면 테스트를 고치지 말고 R(θ) 관례(CSS 시계방향)와 q_fix 표를 재확인한다. θ=0이면 항등(RC-3). rAF 프리뷰와 mouseup 커밋이 같은 `_computeNewSize`를 통과하므로 보정도 양쪽에 동일 적용(프리뷰 ≡ 커밋).

#### 9.1.4 회전 AABB 클램프 (absolute)

선언 rect를 부모 안에 가두는 현행 클램프는 회전 프레임에서 **회전 AABB**가 부모를 벗어날 수 있다(footprint/가상화 히스테리시스/인쇄 블리드 방지 — `ENGINE.md` § 13.7). 이동 경로의 패턴(오버행/2만큼 상/하한 확장)을 리사이즈 absolute 분기에도 적용:

```
overhangW = max(0, aabb.absWidth − frame.absWidth)   // aabb = 후보 크기 기준 rotatedAabbOf()
  right:  maxWidth  = parentW − sLeft + overhangW/2
  bottom: maxHeight = parentH − sTop  + overhangH/2
  left:   left 하한 = −overhangW/2   (선언 rect가 부모 좌측으로 나가도 회전 AABB는 부모 안에 남는다)
  top:    top  하한 = −overhangH/2
```

- 회전 0이면 overhang = 0 → 기존 0-하한과 byte-identical(RC-3).
- 이 하한(−overhang/2)은 **이동 경로(min 0 유지)와 의도적으로 다르다**: 이동은 기존 동작을 유지하고 리사이즈만 AABB 완전 내포를 목표로 한다.
- 후보 크기 기준 재계산은 별도 구현 없이 **증분 드래그 수렴**으로 달성된다(rAF 프리뷰가 직전 후보 크기를 커밋 → 오버행이 후보를 추적 — 고정점 수렴 실측 확인).
- static 분기는 그리드 양자화가 부모 그리드 밖을 만들지 않으므로 확장하지 않는다.

#### 9.1.5 마키·insert 모드·placegun

- **마키**: 교차 판정은 `frame.getBoundingClientRect()`(회전 AABB, CSS transform 반영)을 그대로 쓴다 — 축정렬 마키 ∩ 회전 AABB는 과대 포함 방향(45°에서 최대 √2배, 90°에서 정확). 허용 등급으로 명시한다.
- **insert 모드**: 회전 프레임 선택 상태에서도 진입 허용 — insert 드래그는 신규 프레임(회전 0)의 프리뷰/클램프/스냅만 다루고 선택된 회전 프레임의 기하를 소비하지 않는다.
- **placegun**: 장전·회전 컨테이너 배치 모두 허용 — 컨테이너 히트는 회전 AABB(과대 포함), 배치된 콘텐츠는 컨테이너 호스트 transform을 자동 상속(공짜 회전). 클램프(`clampStaticToContainer` 등)는 컨테이너 **선언** bounds를 쓰므로 회전 무관.

#### 9.1.6 스레드 교차 선택·조합 밑줄 — 상속 계약

- **스레드 교차 프레임 선택**: 강등 분기 없이 교차 구성을 허용한다. 타 프레임 마스크(`data-thread-selection` overlay)는 문단 shadow root에 append되고, 문단 shadow는 회전 프레임 호스트(`style.transform = rotate(θ)`)의 **자손**이므로 회전을 **상속**한다 — rect를 로컬 px(페이지 절대 mm − `parentAbsRect` 원점 × ppm)로 두면 회전이 공짜로 적용된다. **overlay에 `rotate(θ)`를 추가하면 이중 회전**이 된다(금지).
- **조합(IME) 밑줄**: 동일한 상속 계약 — 조합 밑줄 overlay도 문단 shadow 내부라 회전을 상속한다. 변환 추가 금지.
- 혼합 회전 체인(비회전 + 회전 프레임)도 프레임별 상속으로 각각 정합한다. 검증: `verify-thread-selection` · `verify-canvas-thread-editing`(DEF-1/2/3 회귀 방어).

#### 9.1.7 회전 프레임 내부 콘텐츠 드래그 (이미지 이동·테이블 리사이즈)

화면 델타를 S-공간 선언 좌표에 원시로 적용하던 경로들 — 소비자가 S-공간 선언 좌표를 쓰면 반드시 소유(조상) 프레임 `absTransform`의 역회전을 적용한다(회전 0 항등 → byte-identical):

| 경로 | 대상 | 규칙 |
|---|---|---|
| `image-edit-controller.ts` 이미지 드래그 | 이미지 x/y (소유 프레임 S-로컬) | `inverseRotateDelta(ownerFrame.engine.absTransform, dxMm, dyMm)` 후 기존 `_clampX/_clampY` 적용(contentAbsRect는 S-공간이라 정합). **휠 비율 리사이즈**는 균등 스케일이라 회전 불변 |
| `table.element.ts` 테이블 리사이즈 핸들 | 컬럼 폭(v-핸들)/행 높이(h-핸들) | 소유(조상) 프레임 absTransform 역회전 후 기존 수학에 적용. 테이블 행 편집·셀 선택·키보드는 회전 host 내부 DOM이라 공짜 회전 — 수정 불요 |
| insert/placegun 점 매핑(`_screenToContainerMm`) | 컨테이너 로컬 mm | 회전 컨테이너에서 AABB 기반 로컬 mm 오매핑 — 배치 확정 좌표는 역회전 변환 매핑이 소유(프리뷰 박스 표시는 AABB 역방향 렌더링 유지) |

**감사 규칙**: 회전 관련 화면 좌표 경로 수정 시 `grep -rn "screenDeltaToMm" src/edit/ src/components/` · `grep -rn "clientX - .*startMouse" src/components/layout/`를 재실행해 S-공간 선언 좌표 소비자를 전수 확인한다.

#### 9.1.8 걸침 × 회전 (b안 — descriptor 단일화)

회전은 **표시 파라미터**(RC-6)이고 걸침 descriptor는 S-공간 선언이므로 회전과 무관하다 — 회전 프레임도 비회전과 **완전히 동일한 인코더 경로**(`encodeSpanDrop/Resize/Collapse` → `resolveCrossPage`)로 걸침을 생성·수정·해제한다. SAT 자동 감지 모델(`resolveRotatedCrossPage`)과 편집 레이어 회전 조기 스킵 가드 5곳은 제거됐다. 회전은 `rotationDeg`(레지스트리)·print 스니펫·호스트 `rotate(θ)`로 표시에만 전달된다. 걸침 편집 계약은 § 13, 해석은 `ENGINE.md` § 14.

- **드래그 시작 rect 캡처**: `getBoundingClientRect()`(회전 AABB — 부풀림)를 그대로 캡처하면 `lineCountFor(rect.height)`가 회전분만큼 부풀려진다. `_captureSpanStartRect`가 **AABB 중심(회전 불변) + 엔진 스켈레톤 치수**(`absWidth`/`absHeight`, mm→px)으로 시작 rect를 재구성한다(회전 0은 원래 AABB 그대로 — byte-identical).

#### 9.1.9 회귀 표본 매핑 (이미 지원되는 경로 방어)

| 기능 | 회귀 스크립트 |
|---|---|
| 클릭→캐럿·텍스트 드래그 | caret-parking 48 · interaction-parity |
| 이동(단일·다중) | move-content 135 · document-edit 55 |
| Reparent | rotation-reparent 5 |
| absolute 이동 클램프 | rotation-edit 25 |
| Tab 프레임 순환 | interaction-parity(`isFrameSelectable`은 lock/role만 판정) |
| 크로스페이지 드래그 임시 오버레이 | cross-page-overlap 6 · transient-image-overlay 4 |
| 오버랩 회피(쿼드) | rotation-overlap 46 · cross-page-overlap-node 17 |
| 부모 리사이즈 × 회전 자식 min-bound | rotation-edit-v2 V2-16(부모 로컬 강등) |
| 오버플로 표시 | overflow-indicator 9(호스트 boxShadow — rotate가 같이 회전) |
| 가상화 park/unpark·pin | virtualization · cross-page-vpin |
| printPostData 회전 | rotation-print 29 · pdf-gen 40 |
| 직렬화 round-trip | rotation-transform 44 · cross-page-fidelity 42 |
| 이미지 objectFit·휠 비율 리사이즈 | image-edit-mode 64 |
| Undo/redo | document-edit 55 · engine-node 25(선언 setter 경로 불변 — 자동) |

#### 9.1.10 DO NOT

1. **엔진 S-공간 수학을 회전 때문에 수정하지 않는다**(RC-6).
2. **회전 프레임에 걸침 특수 분기를 만들지 않는다**(§ 9.1.8 — descriptor 경로 단일).
3. **`?? 0` 직렬화를 넣지 않는다** — omit-when-zero 위반. 회전 판정은 항상 `(rotation ?? 0)` 소비 시점 규약.
4. **회전 전용 프리뷰 경로를 새로 만들지 않는다** — 선언 setter + 호스트 rotate transform이 이미 회전 프리뷰를 공짜로 소유한다.
5. **`inverseRotateDelta`의 변환 소스를 혼동하지 않는다** — 이동은 `parent.absTransform`, 리사이즈는 자기 `absTransform`. 이 구분이 가장 자주 틀릴 지점이다.
6. **기존 회귀 스냅샷(rotation=0)을 타협하지 않는다**(RC-3).
7. **180°를 fast-path로 소거하지 않는다** — fast-path는 반드시 `a > 0`을 함께 확인한다(`ENGINE.md` § 13.2).
8. **shadow 내부 오버레이에 회전 transform을 추가하지 않는다** — 스레드 마스크·조합 밑줄 overlay는 호스트 회전을 상속한다(§ 9.1.6).

#### 9.1.11 알려진 제약

- **static 리사이즈의 시각 드리프트**: 그리드 셀 앵커(선언 인덱스)이므로 mm 보정을 인덱스로 표현할 수 없다 — 중심 회전 모델의 귀결로 수용한다.
- **마키/컨테이너 히트 과대 포함**: 45°에서 최대 √2배 — 허용 등급, 쿼드 정밀 판정은 후보 과제.
- **브라우저 CDP 실마우스 회전 걸침 드래그 표본**: 엔진 계약은 `verify-cross-page-rotation` 20항목으로 실증 — 후속 회귀 방어 표본 추가 권장.
- **IME 후보창 극단 각도 가독성**: 브라우저 처리 관찰 과제.

---

## 10. 새 세션에서 레이아웃 편집 작업을 위한 참조

### 10.1 핵심 파일

| 파일 | 역할 |
|------|------|
| `src/components/layout/frame.element.ts` | 프레임 렌더링, 위치/크기 setter, `_scheduleRerenderAfterGeometryChange()`, `startDragTracking(options?)` / `flushDragRerender()`, 엔진 mm 기하 기반 `collectAffectedTextFrames()` / `accumulateAffectedTextFrames()`, `convertPosition()`, `applyPositionConversion()`, `requestRerenderAffectedTextFrames()`, `editableLayout` 속성(DOM 속성/커서/시각적 피드백), `_onLayoutMouseEnter`/`_onLayoutMouseLeave` |
| `src/edit/edit-manager.ts` | 레이아웃 편집 모드/필터(`layoutEditMode`, `editableRoles`, `editableFrameIds`, `isFrameEditable`), 레이아웃 선택 상태 관리, `selectLayout`, `clearLayoutSelection(preserveFocusedFrame?)`, `_lastFocusedFrame`, `_reduceSelectionToSingleForTextMode`, `_startLayoutDrag`, `_endLayoutDrag`, `_startLayoutResize`, `_endLayoutResize`, `_isDraggingLayout`, `_isResizingLayout`, `getTopLevelDragTargets`, `_unregisterLayout`, `layoutSelectionChange` 이벤트, `_dispatchLayoutResize`, `insertMode`, `activateInsert`, `deactivateInsert`, `insert`/`insertCancel` 이벤트 |
| `src/edit/layout-edit-controller.ts` | 문서 수준 이벤트 처리, 드래그/리사이즈 단일 rAF 오케스트레이션(`Map` 기반 상태), `_computeNewPosition` / `_computeNewSize`(전략 모듈 어댑터), `_syncGestureOverlapPreview`(단일 면 형제 + 타 면 foreign 오버랩 일괄 동기화), `_resolveResizeSpanSourceData`, ESC 취소, `applyPositionConversion` 호출 |
| `src/edit/frame-geometry-strategy.ts` | DOM-free 순수 좌표·스냅 계산 전략 모듈: `resolveAxisLock`(Shift 축 고정), `computeMoveGeometry`(`static`/`absolute` 이동·클램프·스냅), `computeResizeGeometry`(8방향 핸들 × `static`/`absolute` × Shift 비율 × 회전 `anchorDelta` × 자식 하한 클램프) |
| `src/react/hooks/use-edit-manager.ts` | React 훅: `selectedLayouts`, `selectLayout`, `clearLayoutSelection`, `layoutEditMode`, `setLayoutEditMode`, `setEditableRoles`, `setEditableFrameIds`, `onLayoutSelectionChange` |
| `src/engine/text-frame-engine.ts` | `_layoutTextIntoColumns`, 오버랩 회피, COVER 라인, PART 분할 |
| `src/components/layout/text-frame.element.ts` | `render()`, `renderForDrag()`, `_structureDirty`, TextFrameEngine 생성 |
| `src/components/layout/column.element.ts` | `renderText()`, span 기반 diff 렌더링 |
| `src/engine/overlap-engine.ts` | `checkTextWrapMm()`, `mergeTextWrapParts()`, `computeTextWrapSizeMm()` |

### 10.2 드래그/리사이즈 관련 상태

드래그와 리사이즈 상태는 `LayoutEditController` 내부의 `Map`으로 관리된다.

```typescript
// layout-edit-controller.ts
private _dragStates = new Map<LayoutFrameElement, FrameDragState>();
private _resizeStates = new Map<LayoutFrameElement, FrameResizeState>();

interface FrameDragState {
  isDragging: boolean;
  dragMoved: boolean;
  /**
   * mousedown 시점에 frame가 이미 선택되어 있었는지 여부.
   * mouseup 단순 클릭 분기에서 selectLayout 중복 호출을 막기 위한 플래그.
   * - `true`: mousedown에서 selectLayout을 호출하지 않았으므로 mouseup에서
   *   토글/축소 동작을 처리해야 한다.
   * - `false`: mousedown에서 selectLayout을 호출하여 frame를 선택했으므로
   *   mouseup에서 다시 호출하면 안 된다 (이벤트 중복).
   */
  wasSelectedOnMouseDown: boolean;
  startMouseX: number;
  startMouseY: number;
  startLeft: number;
  startTop: number;
  originalLeft: number;
  originalTop: number;
  originalWidth: number;
  originalHeight: number;
  originalPosition: FramePosition;
  lastClientX: number;
  lastClientY: number;
  rafId: number | null;
  affectedTextFrames: Set<LayoutTextFrameElement> | null;
  reparentOutside: {
    mouseStartX: number;
    mouseStartY: number;
    left: number;
    top: number;
  } | null;
}

interface FrameResizeState {
  isResizing: boolean;
  handle: 'top' | 'bottom' | 'left' | 'right' | null;
  moved: boolean;
  startMouseX: number;
  startMouseY: number;
  startLeft: number;
  startTop: number;
  startWidth: number;
  startHeight: number;
  lastClientX: number;
  lastClientY: number;
  rafId: number | null;
  affectedTextFrames: Set<LayoutTextFrameElement> | null;
}

// frame.element.ts (frame 인스턴스에 남아있는 필드)
private _editableLayout: boolean = false;
private _savedColumns: number | number[] = 1;
private _savedGap: number | number[] = 0;
private _resizeHandles: HTMLDivElement[] = [];

// edit-manager.ts (드래그 상태 관리)
private _dragTargets: LayoutFrameElement[] = [];  // 드래그 중인 이동 대상 요소들 (중첩 하위 요소 제외)
private _dragStartPositions: Map<LayoutFrameElement, { left: number; top: number }>;  // 각 대상의 시작 위치
```

### 10.3 `left`/`top`의 의미 (position 모드에 따라 다름)

| `position` | `left` | `top` | `width` | `height` |
|------------|--------|-------|---------|----------|
| `'static'` | 컬럼 인덱스 (0부터) | 라인 인덱스 (0부터) | 컬럼 스팬 수 | 라인 수 |
| `'absolute'` | mm 좌표 | mm 좌표 | mm | mm |

### 10.4 드래그에서 `layout()` + `_renderAffectedTextFrames()`가 호출되는 경로

```
drag rAF 콜백
  → _computeNewPosition(frame, dx, dy, startLeft, startTop) → { left, top, converted? }
  → if converted:
      → _applyPositionConversion(frame, converted.position, converted.left, converted.top, converted.width, converted.height)
      → FrameDragState.startLeft/Top = converted.left/top (델타 재계산용)
      → FrameDragState.startMouseX/Y = lastClientX/Y (델타 재계산용)
  → else:
      → frame.left = left  → setter → layout() + _renderAffectedTextFrames()
      → frame.top  = top   → setter → layout() + _renderAffectedTextFrames()
  → for each other drag target:
      → targetState = _dragStates.get(t)
      → 동일한 변환 로직 적용

ESC 취소
  → _applyPositionConversion(frame, originalPosition, originalLeft, originalTop, originalWidth, originalHeight)
     → layout() + _renderAffectedTextFrames() (원자적 갱신)
  → EditManager._dispatchLayoutMove(frame, originalLeft, originalTop, originalLeft, originalTop, canceled=true)
  → for each other drag target:
      → _applyPositionConversion(t, targetState.originalPosition, targetState.originalLeft, targetState.originalTop, targetState.originalWidth, targetState.originalHeight)
      → EditManager._dispatchLayoutMove(t, targetState.originalLeft, targetState.originalTop, targetState.originalLeft, targetState.originalTop, canceled=true)
  → EditManager._endLayoutDrag()

mouseup
  → _computeNewPosition(deltaX, deltaY) → { left, top, converted? }
  → if converted:
      → _applyPositionConversion(frame, converted.position, converted.left, converted.top, converted.width, converted.height)
  → else:
      → frame.left = left  → setter → layout() + _renderAffectedTextFrames()
      → frame.top  = top   → setter → layout() + _renderAffectedTextFrames()
  → EditManager._dispatchLayoutMove(frame, startLeft, startTop, frame.left, frame.top, canceled=false)
  → for each other drag target:
      → 동일한 변환 로직 적용
      → EditManager._dispatchLayoutMove(t, targetState.startLeft, targetState.startTop, t.left, t.top, canceled=false)
  → EditManager._endLayoutDrag()
```

### 10.5 오버랩 회피 캐시 무효화

`_rerenderAffectedTextFrames()`에서 `_structureDirty = true`를 설정하면, 다음 `textFrame.render()` 호출 시 `TextFrameEngine.create()`가 재실행되어 `_overlayRects` 캐시가 새로 계산된다. 프레임가 이동할 때마다 오버랩 영역이 변하므로 이 캐시 무효화가 필수적이다.

### 10.6 성능: 중첩된 하위 요소를 가진 프레임의 드래그/리사이즈 및 단일 rAF 오버랩 파이프라인

> **공유 단락/컬럼 렌더링 최적화(LRU 캐시, span 스킵, 배치 렌더링)는 `docs/PERFORMANCE.md`를 참조.** 이 절은 레이아웃 편집 특화 드래그/리사이즈 오버랩 파이프라인과 성능을 다룬다.

드래그나 리사이즈 중 **프레임이 움직이거나 크기가 바뀔 때마다** 영향받는 단락들을 다시 렌더링한다. 영향 문단 추적·누적은 `LayoutFrameElement`가 엔진 mm 기하(`checkTextWrapMm`) 기반으로 단일 소유하며, 제스처 중 오케스트레이션은 `LayoutEditController`의 단일 rAF 파이프라인(`_syncGestureOverlapPreview`)이 담당한다(§ 13.8 참조):

1. **제스처 시작(`startDragTracking({ externalRerender: true })`)**: 활성 프레임 + 다중 선택 타깃 + Lockup 멤버 전원에 대해 시작 시점에 이미 겹쳐 있던 자식·형제 문단을 `collectAffectedTextFrames()`로 즉시 선제 누적하고, 프레임 setter 내부의 별도 `_dragRafId`/마이크로태스크 예약을 억제한다(`_externalDragRerender = true`).
2. **제스처 rAF(`_collectDragOverlapTextFrames` + `_syncGestureOverlapPreview`)**: 기하 반영 직후 각 타깃의 현재 `collectAffectedTextFrames()`를 `accumulateAffectedTextFrames()`에 누적하고, 누적 합집합(`extraTextFrames`)과 타 면 foreign 변경 페이지의 문단들을 단일 rAF 안에서 중복 없이 `tf.renderForDrag()`로 동기 갱신한다. (한 번 겹쳤다가 벗어난 문단도 누적 집합에 남아 매 rAF 갱신되므로 회피 잔상이 남지 않는다.)
3. **제스처 종료/취소(`flushDragRerender()`)**: `_externalDragRerender = false` 해제 + 최종(또는 ESC 복원) 위치의 `collectAffectedTextFrames()`를 한 번 더 합집합으로 누적한 뒤 `markStructureChangedAndFlushRender()`로 최종 확정 렌더링하고 `_dragAffectedTextFrames = null`로 정리한다.

#### 10.6.1 엔진 mm 기하 기반 교차 최적화 (`checkTextWrapMm`)

부모의 모든 형제 frame의 자식 단락을 무조건 재렌더링하지 않고, 실제로 이동 전/중/후 frame과 **교차하는 형제 frame**만 텍스트 회피의 영향을 받으므로 `LayoutFrameElement.collectAffectedTextFrames()`가 엔진 mm 기하(`checkTextWrapMm(sibling.engine, this._engine)`)로 교차 형제만 필터링한다.

- **단일 소유**: 과거 `LayoutEditController`에 중복 존재하던 DOM 픽셀(`getBoundingClientRect()`) 기반 `_collectAffectedTextFrames`/`state.affectedTextFrames`는 제거되었고, `LayoutFrameElement`의 엔진 mm 기반 `collectAffectedTextFrames()` / `accumulateAffectedTextFrames()`로 일원화되었다.
- **`ImageEditController` 호환**: 프레임 내부 이미지 위치/크기 조절 시에는 `parentFrame.startDragTracking()`(기본값 `externalRerender: false`)을 호출하여 `frame.element.ts` 자체 `_scheduleDragRerender()` rAF 배치를 그대로 사용한다.
- **효과**: 신문 지면처럼 형제가 100+ 개 있는 경우, **O(N)에서 O(k) (k = 교차하는 형제 수)로 감소**한다.

#### 10.6.2 성능 병목 현황

| 단계 | 비용 | 빈도 |
|------|------|------|
| `_collectAffectedTextFrames()`가 수집하는 단락 수 | O(frame 사각형과 교차하는 형제의 자식 트리 크기) | 드래그/리사이즈 시작 시 한 번 + frame setter 호출 시 (rAF 프레임마다) |
| `_collectTextFrames()` 재귀 순회 | O(트리 노드 수) | rAF 프레임마다 |
| `textFrame.layout()` | DOM 측정, GridCalculatorEngine 재생성/업데이트 | `_structureDirty` 변경 시 |
| `TextFrameEngine.layoutText()` | 문자 단위 줄바꿈 + 오버랩 계산 | rAF 프레임마다 |
| `_createLineWithParts()` | 가상 컬럼 생성 (mm 좌표계) | 매 라인마다 |
| `_applyTextWrap()` | `computeTextWrapSizeMm()` 호출 (mm 좌표계) | 매 라인마다, 오버랩 요소마다 |
| `column.renderText()` | span 단위 diff + DOM 조작 | rAF 프레임마다 |

#### 10.6.3 최적화 전략

**1. 렌더링 쓰로틀링 / 디바운싱 (가장 효과 큼)**
- 드래그/리사이즈 중 마우스 이동은 연속적으로 발생하지만, **사용자가 보는 것은 화면 프레임(60fps)**이다.
- 매 rAF마다 전체 텍스트를 재계산하지 않고, **누적된 마우스 이동을 한 번에 처리**하도록 조정.
- 또는 `_rerenderAffectedTextFrames()`를 쓰로틀링하여 16ms보다 긴 간격(예: 33ms, 50ms)으로만 실행.

**2. AABB 교차 최적화 (구현됨)**
- `LayoutEditController._collectAffectedTextFrames`와 `frame.element.ts._collectAffectedTextFrames`가 frame의 AABB와 교차하는 형제 frame만 수집한다. document 직계 자식 frame 이동 시 O(N) → O(k)로 감소.

**3. `_collectAffectedTextFrames()` 결과 캐싱**
- 드래그 중 영향받는 단락 집합(`Set<LayoutTextFrameElement>`)은 변하지 않는다면 매 프레임마다 재귀 순회할 필요 없음.
- `FrameDragState.affectedTextFrames`/`FrameResizeState.affectedTextFrames`에 캐시하고, 드래그/리사이즈 시작 시 한 번만 수집.
- 단, `frame.element.ts`의 setter는 호출 시점의 frame 위치로 캐시 무효화 여부를 결정해야 한다.

**4. `_structureDirty`와 `render()` 디바운싱**
- `textFrame.render()`를 즉시 실행하지 않고, **microtask/macrotask 큐에 예약**하여 동일한 rAF 안에서 여러 번 위치가 바뀌어도 한 번만 렌더링.
- 또는 `requestAnimationFrame`을 사용해 화면 갱신 직전에 한 번에 처리.

**5. 오버랩 캐시 갱신 최소화**
- `_applyTextWrap()`은 `computeTextWrapSizeMm()`를 통해 mm 좌표계에서 겹침을 판정하고, `_overlayRectsMm`는 `_layoutTextIntoColumns()` 시작 시 초기화된다.
- 드래그 중 프레임 위치만 변할 때는 오버랩 요소의 **rect가 이미 알고 있으므로** 매번 DOM 측정 대신 마지막 위치에서 이동량을 더하는 식으로 추정 가능.
- 또는 `_overlayRectsMm`를 `_layoutTextIntoColumns()` 외부에서 미리 계산해두고, 텍스트 배치 중에는 캐시만 참조.

**6. 증분 텍스트 레이아웃 활용**
- `TextFrameEngine`은 이미 `layoutText()`만 호출하면 `_columnContents`를 증분 갱신할 수 있다.
- 다만 `_structureDirty = true`이면 `layoutStructure()` + `layoutText()`를 모두 재실행하여 비용이 커진다.
- 프레임 이동 시 컬럼 구조(폭, 간격)가 변하지 않으면 `_structureDirty = false`로 유지할 수 있다면 증분 갱신 가능.

**7. DOM 측정 최소화**
- `_createLineWithParts()`에서 라인 폭을 계산할 때 `_columnWidths`의 mm 값을 직접 사용한다. `getBoundingClientRect()`를 호출하지 않으므로 reflow/layout 비용이 발생하지 않는다.

**7. 중첩 트리 순회 최적화**
- `_collectTextFrames()`는 재귀적으로 모든 하위 프레임를 탐색한다.
- `Set`에 이미 추가된 프레임 하위 트리는 스킵하도록 memoization.
- 형제 프레임의 하위 단락도 중복 수집될 수 있으므로, 전체 문서에서 중복 제거된 단락 집합을 한 번만 수집.

**8. 사용자 경험 트레이드오프**
- 실시간 텍스트 회피 vs. 끊김 없는 드래그: 둘 사이의 균형.
- 드래그/리사이즈 중에는 프레임 윤곽선만 이동시키고, **mouseup 후에 텍스트 회피를 적용**하는 "ghost drag" 모드를 선택적으로 제공.
- 또는 드래그 중에는 100ms~200ms 간격으로만 텍스트 회피를 업데이트하여 성능 확보.

### 10.7 주의사항

- **`LayoutEditController._onClick`과 `_onMouseDown`의 관계**: `_onMouseDown`은 편집 가능한 frame에서 드래그/리사이즈를 시작한다. `_onClick`은 `FrameDragState.dragMoved`나 `FrameResizeState.moved`가 `true`이면 무시한다. 두 핸들러는 문서 수준에서 캡처 단계로 동작한다.
- **`_onClick`의 `stopPropagation()`**: 클릭이 부모 프레임나 문서로 전파되는 것을 막는다. 이로 인해 중첩된 프레임를 클릭해도 부모가 함께 선택되지 않는다.
- **`_structureDirty`**: `textFrame.render()`에서 이 플래그가 `true`이면 `layout()`과 `TextFrameEngine.create()`를 재실행한다. `false`이면 기존 모델을 재사용하여 `layoutText()`만 재실행한다. 드래그 중에는 프레임 위치가 변하므로 항상 `true`로 설정해야 한다.
- **`_overlayRectsMm`**: `TextFrameEngine`이 `_layoutTextIntoColumns()` 시작 시 `null`로 초기화한다. `textFrame.render()`에서 `TextFrameEngine.create()` 호출 시 `computeTextWrapSizeMm()`를 통해 새로 계산된다.
- **`layoutMove` 이벤트**: 드래그 완료(mouseup) 또는 취소(ESC) 시 `EditManager._dispatchLayoutMove()`를 통해 발생한다. 단순 클릭(이동 임계값 3px 미만)에서는 발생하지 않는다. `canceled` 필드로 완료와 취소를 구분할 수 있다.
- **호버 표시 (`hovered`)**: `<x-layout-frame>`에만 적용되며, `<x-layout-page>`는 호버 표시를 지원하지 않는다. `mouseenter` 시 조상 요소의 `hovered`를 모두 제거하여 가장 안쪽 요소만 호버 표시가 보이도록 한다. `mouseleave` 시 `elementFromPoint`로 마우스 아래의 가장 가까운 `LayoutFrameElement`를 찾아 호버를 복원한다. 이 동작은 중첩된 프레임에서 자식→부모로 마우스가 돌아갈 때 부모의 호버가 복원되도록 보장한다.
- **호버와 선택의 우선순위**: `selected`가 있는 요소는 `hovered`를 표시하지 않는다. `LayoutFrameElement._onLayoutMouseEnter`에서 `hasAttribute('selected')`를 먼저 검사하여, 이미 선택된 요소 위에 마우스가 있을 때 파란색 호버 테두리가 빨간색 선택 테두리와 겹치지 않도록 한다. 조상의 `hovered` 제거는 `selected` 체크 전에 수행되어, 선택된 요소 위에서 마우스가 움직일 때 조상 요소의 호버 표시도 제거된다. **lock이 `true`인 frame도 호버가 억제된다** — `_onLayoutMouseEnter`에서 `this._lock`이 `true`이면 조상 `hovered` 제거 없이 즉시 early return하여 호버 표시가 나타나지 않는다.
- **드래그/리사이즈 중 hover 차단**: `EditManager._isDraggingLayout()` 또는 `_isResizingLayout()`이 `true`이면 `LayoutFrameElement._onLayoutMouseEnter`와 `_onLayoutMouseLeave`가 early return하여 hover 표시가 전혀 나타나지 않는다. 드래그 이동 중이나 크기 조정 중에 마우스가 다른 프레임 위로 이동해도 방해가 되지 않도록 한다. 드래그/리사이즈가 종료되면 `EditManager._endLayoutDrag()`/`_endLayoutResize()`에서 플래그가 해제되어 hover가 정상 동작한다.

---

## 11. 크기 조정 (Resize)

### 11.1 개요

선택된 `<x-layout-frame>` 요소는 4개의 리사이즈 핸들을 통해 크기를 조정할 수 있다. 핸들은 상/하/좌/우 가장자리의 중앙에 위치하며, 대각선 리사이즈는 지원하지 않는다.

### 11.2 리사이즈 핸들

선택된 frame(`selected` 속성 있음)에서만 핸들이 표시된다. 핸들은 Shadow DOM 내부의 `<div>` 요소이며, CSS로 표시/숨김을 제어한다:

- 기본: `.resize-handle { display: none; }`
- 선택 시: `:host([selected]) .resize-handle { display: block; }`

핸들의 시각적 속성:
- 크기: 8px × 8px 원형
- 배경: 흰색
- 테두리: 1px solid #4a90d9
- z-index: 99999999 (다른 요소 위에 표시)
- pointer-events: auto (핸들 위에서만 마우스 이벤트 수신)

### 11.3 리사이즈 상호작용

```
┌─────────────────────────────────────────────────────────────────────┐
│                     리사이즈 생명주기 (Resize Lifecycle)              │
├─────────────────────────────────────────────────────────────────────┤
│                                                                     │
│  ① mousedown on resize handle                                       │
│     │                                                               │
│     ├── LayoutEditController._onMouseDown (document capture)         │
│     ├── _findSelectableFrameFromEvent(event) → frame                       │
│     ├── _isEventFromResizeHandle(event, frame)? → _startResize(event, frame)│
│     ├── button !== 0? → 무시                                        │
│     ├── !frame.hasAttribute('selected')? → 무시                        │
│     ├── event.preventDefault() + stopPropagation()                   │
│     ├── FrameResizeState.handle = handle direction                     │
│     ├── FrameResizeState.isResizing = true                             │
│     ├── FrameResizeState.moved = false                                 │
│     ├── FrameResizeState.startMouseX/Y = clientX/Y                     │
│     ├── FrameResizeState.startLeft/Top/Width/Height = 현재 값            │
│     ├── FrameResizeState.affectedTextFrames = _collectAffectedTextFrames(frame)│
│     ├── EditManager._startLayoutResize() ← hover 차단 플래그 설정       │
│     └── document에 mousemove, mouseup, keydown 리스너 등록            │
│                                                                     │
│  ② mousemove (리사이즈 중)                                           │
│     │                                                               │
│     ├── LayoutEditController._onResizeMouseMove                      │
│     ├── activeResizeFrame가 없으면 return                              │
│     ├── FrameResizeState.lastClientX/Y 업데이트                         │
│     ├── 이동 거리 ≤ 3px? → moved 유지, return                         │
│     ├── FrameResizeState.moved = true                                  │
│     ├── rAF 이미 예약? → return (중복 방지)                           │
│     └── requestAnimationFrame:                                       │
│          ├── FrameResizeState.rafId = null                             │
│          ├── dx = lastClientX - startMouseX                           │
│          ├── dy = lastClientY - startMouseY                           │
│          ├── newSize = _computeNewSize(frame, state, dx, dy)           │
│          └── if 변경됨: frame.left/top/width/height 설정                 │
│                                                                     │
│  ③ mouseup (리사이즈 완료)                                            │
│     │                                                               │
│     ├── LayoutEditController._onResizeMouseUp                        │
│     ├── document 리스너 제거 (mousemove, mouseup, keydown)            │
│     ├── rAF 취소 (있으면)                                             │
│     ├── FrameResizeState.isResizing = false, FrameResizeState.handle = null│
│     ├── _flushRerenderAffectedTextFrames(frame, state)                 │
│     ├── EditManager._endLayoutResize() ← hover 차단 플래그 해제        │
│     ├── FrameResizeState.moved === false? → return (클릭이었음)        │
│     ├── 최종 크기 계산 → frame.left/top/width/height 설정               │
│     └── EditManager._dispatchLayoutResize(                           │
│              frame, start, end, canceled=false)                        │
│                                                                     │
│  ③' ESC 키 (리사이즈 취소)                                           │
│     │                                                               │
│     ├── LayoutEditController._onResizeKeyDown                        │
│     ├── event.preventDefault() + stopPropagation() ← 모드 전환 차단  │
│     ├── rAF 취소 (있으면)                                             │
│     ├── document 리스너 제거 (mousemove, mouseup, keydown)            │
│     ├── FrameResizeState.isResizing = false, FrameResizeState.handle = null│
│     ├── _flushRerenderAffectedTextFrames(frame, state)                 │
│     ├── EditManager._endLayoutResize() ← hover 차단 플래그 해제        │
│     ├── frame.left/top/width/height = 시작 값 복원                     │
│     └── EditManager._dispatchLayoutResize(                           │
│              frame, start, start, canceled=true)                       │
│                                                                     │
└─────────────────────────────────────────────────────────────────────┘
```

### 11.4 `LayoutEditController._computeNewSize(frame, state, deltaPxX, deltaPxY)`

픽셀 델타를 받아 리사이즈 방향(`FrameResizeState.handle`)과 `position` 모드에 따라 새 크기와 위치를 계산한다. 실제 구현은 `src/edit/layout-edit-controller.ts`에 있으며, frame 인스턴스에 의존하지 않고 인자로 전달받는다.

#### 11.4.1 absolute 모드 (mm 좌표)

```
deltaPxX, deltaPxY → deltaMmX/Y = px / LayoutPageElement.ppm
padL/R/T/B = inheritStyle padding values
parentWidth/Height = inheritStyle parent dimensions

right handle:
  maxWidth = parentWidth - padL - padR - startLeft
  width = clamp(startWidth + deltaMmX, 1, maxWidth)
  left, top unchanged

left handle:
  maxWidth = startLeft + startWidth
  width = clamp(startWidth - deltaMmX, 1, maxWidth)
  left = clamp(startLeft + deltaMmX, 0, startLeft + startWidth - 1)
  top unchanged

bottom handle:
  maxHeight = parentHeight - padT - padB - startTop
  height = clamp(startHeight + deltaMmY, 1, maxHeight)
  left, top unchanged

top handle:
  maxHeight = startTop + startHeight
  height = clamp(startHeight - deltaMmY, 1, maxHeight)
  top = clamp(startTop + deltaMmY, 0, startTop + startHeight - 1)
  left unchanged
```

#### 11.4.2 static 모드 (컬럼/라인 그리드)

```
deltaPxX, deltaPxY → deltaMmX/Y = px / LayoutPageElement.ppm
deltaCols = round(deltaMmX / avgColWidth)
deltaLines = round(deltaMmY / lineHeight)
avgColWidth = parentModel.editableWidth / parentModel.columnCount

right handle:
  maxWidth = columnCount - startLeft
  width = clamp(startWidth + deltaCols, 1, maxWidth)
  left, top unchanged

left handle:
  maxWidth = startLeft + startWidth
  width = clamp(startWidth - deltaCols, 1, maxWidth)
  left = clamp(startLeft + deltaCols, 0, startLeft + startWidth - 1)
  top unchanged

bottom handle:
   maxLines = floor((editableTextHeight - fontSize) / lineHeight) + 1
   maxHeightForFrame = maxLines - startTop
   height = clamp(startHeight + deltaLines, 1, maxHeightForFrame)
   left, top unchanged

top handle:
  maxHeight = startTop + startHeight
  height = clamp(startHeight - deltaLines, 1, maxHeight)
  top = clamp(startTop + deltaLines, 0, startTop + startHeight - 1)
  left unchanged
```

#### 11.4.3 리사이즈 시 내부 textFrame column/gap 갱신 (frame.element.ts)

리사이즈로 프레임 폭이 변하면 내부 textFrame의 column 너비가 새 프레임 폭에 맞게 갱신된다
(`frame.element.ts` `_layoutStructure`의 column/gap 판정):

- **absolute frame**: `_savedColumns`가 `number[]`(명시 단 너비)이면 **비례 스케일링** —
  `scale = 현재 absWidth / 저장된 단 너비 합계`를 곱해 각 단 너비를 재계산한다.
  `_savedColumns`이 `number`(단 개수)이면 GC가 `width / N`으로 자동 계산하므로 스케일링이 불필요하다.
- **textFrame column/gap**: `column`이 `undefined`면 부모 상속. `number`(단수)면 GC가 균등 분할.
  `number[]`(명시 너비)는 부모 frame width 변경 시 기존 비율을 유지하며 비례 조정된다.
  `gap`은 명시 설정 시 고정, 생략 시 부모 상속.
- **static text-frame**: 리셋 시 textFrame의 `column`/`gap`이 `undefined`로 전환되어
  `_layoutStructure()`가 `parentModel.columnWidth`/`gaps`를 사용한다 —
  extractData round-trip 후 `number[]`로 고정되어 부모 GC 너비 변경을 무시하는 현상을 방지한다.

### 11.5 `layoutResize` 이벤트

`EditManager`에서 발생하는 이벤트로, 리사이즈 완료 또는 취소 시 발생한다. 단일 요소에만 적용된다 (다중 선택 리사이즈 없음).

### 11.6 리사이즈와 드래그-이동의 상호작용

`LayoutEditController._onMouseDown`이 실행될 때, `_isEventFromResizeHandle()`로 먼저 핸들 클릭을 감지한다. 핸일 클릭이면 `_startResize()`를 호출하고 리턴한다. 핸들 DOM에는 별도의 리스너가 없으므로 `stopPropagation()`만으로 충분하지 않고, `composedPath()`에서 `.resize-handle` 클래스가 있는지 검사하여 핸들 클릭과 frame 본체 클릭을 구분한다.

### 11.7 `editableLayout` 비활성화 시 정리

`editableLayout`을 `false`로 설정하면:
1. `hovered` 속성 제거
2. `editable-layout` DOM 속성 제거
3. `cursor` 스타일 초기화

> **참고**: `selected` 속성은 제거되지 않으며 `_unregisterLayout()`도 호출되지 않는다. 선택은 모드 전환과 무관하게 항상 유지된다.

`LayoutEditController`는 문서에 계속 부착되어 있으며, 다음 이벤트에서 `isFrameEditable()`/`editableLayout` 조건을 만족하지 않는 frame는 무시한다.

### 11.8 리사이즈 관련 private 필드

리사이즈 상태도 `src/edit/layout-edit-controller.ts`의 `FrameResizeState` 인터페이스와 `_resizeStates` Map으로 이전되었다. frame 인스턴스에는 `_resizeHandles` 배열만 남아 핸들 DOM 요소를 재활용한다.

---

## 12. 삽입 모드 (Insert Mode)

삽입 모드(`InsertController`)의 상세 명세는 **`EDITING_INSERT.md`**를 참조한다. 본 절에서는 레이아웃 편집 모드와의 관계만 요약한다.

### 12.1 요약

- 삽입 모드는 `EditManager.insertMode = { type, position }`로 활성화한다.
- 활성화 시 `layoutEditMode = false`, `textEditMode = false`로 자동 전환된다 (모드 스위칭).
- 삽입 모드 중에는 레이아웃 선택/드래그/리사이즈가 비활성화된다.
- 삽입 완료 시 `insert` 이벤트, ESC 취소 시 `insertCancel` 이벤트가 발생한다 (이벤트 명세는 `EDITING_EVENTS.md` 참조).
- 대상 컨테이너는 드래그 영역의 **네 꼭짓점**을 기준으로 결정된다 — 드래그 사각형을 완전히 포함하는 가장 안쪽 유효 컨테이너를 선택하며, 없으면 `EditManager.editableRootId`의 루트 frame 또는 document 루트로 폴백한다.

자세한 내용:

- API (`insertMode` getter/setter, `activateInsert`, `deactivateInsert`, `InsertMode` 타입)
- 대상 컨테이너 찾기 알고리즘 (4-point hit test + 포함 검사 + 루트 폴백)
- 요소 생성 (`_createElement`, `column`/`gap` 상속, `zIndex` 계산)
- 좌표 변환 (`_screenToContainerMm`, `_mmToStatic`, absolute/static 모드)
- 미리보기 사각형 (`_createPreview`, `_updatePreview`, static 모드 스냅)
- ESC 취소, 드래그 임계값, mousedown 위임, 빈 공간 처리
- 핵심 파일, 주의사항
---

## 13. 다중 면 걸침 프레임 편집 (Cross-Page Span Editing)

> **통합 기록**: 본 절은 구 독립 설계 문서 `CROSS_PAGE_FRAME.md` § 10(편집)과 § 22의 편집 계약 개선(B-16~B-44)을 2026-11-11 흡수 통합한 것이다. 엔진 계약(해석·렌더·오버랩·인쇄)은 `ENGINE.md` § 14, 결함 보완 이력은 `FRAME_HISTORY.md`, insert 드래그는 `EDITING_INSERT.md`를 참조한다.

### 13.0 개요

- **피처 플래그**: `document.crossPageSpan = true`(`LayoutDocumentElement`) — OFF면 걸침 편집 경로 전체가 비활성이고 비걸침 문서와 byte-identical.
- 걸침 편집은 **기하는 `SpanGeometryService` 인코더가, 시각은 인라인 박스 프리뷰가, 상태는 커밋 시 문서 레이아웃 1회가** 소유한다(6대 계약 — `ENGINE.md` § 14.0: C-1 기하 단일 소스 · C-3 제스처 무변이 · C-5 WYSIWYP).
- **회전 프레임도 동일 경로를 탄다**(§ 9.1.8 — descriptor 단일화).

### 13.1 4경로 전환 (일반 ↔ 걸침)

일반↔걸침 전환은 **4경로 모두 동일 인코더**로 작동한다(D-15) — insert 드래그(`encodeSpanInsert`) · 우측/좌측 리사이즈(`encodeSpanResizeRight/Left`) · 이동 드롭(`encodeSpanDrop`/`encodeSpanCollapse`) · 속성 UI(`encodeSpanFromProperty`). 인코더 명세는 `ENGINE.md` § 14.3. **전환 실패의 부작용(descriptor 소거) 금지** — descriptor 소거는 명시적 전환 의도일 때만 일어난다.

### 13.2 제스처 매트릭스 (C-3/C-5)

| 제스처 | rAF에서 허용 | rAF에서 금지 | 커밋(mouseup) |
|---|---|---|---|
| insert 드래그 | 프리뷰 div(인코더+해석기 산출 렌더 사각형) | 데이터·descriptor 변이, 문서 레이아웃 | `encodeSpanInsert` → `appendChildData` → T1 |
| move 드래그 | translate/인라인 박스 + 교차 면 `TransientOverlay` 주입 + 스팬 전환 구간 콘텐츠 재래핑(§ 13.4) | 데이터 변이, descriptor 소거, 휴리스틱 판정, 문서 레이아웃 | `encodeSpanDrop`/`encodeSpanCollapse` → 재부모/재인코딩 → T2 |
| resize 드래그 | **인라인 박스 기하 프리뷰**(`style.left/top/width/height`) + 콘텐츠 재래핑(§ 13.4) | 호스트 `scaleX/scaleY`(핸들/라벨/글리프 왜곡), descriptor 변이, 문서 레이아웃 | 인코더 결과 → setter/재부모 → T3 |

- **왜 인라인 박스 기하 프리뷰인가**: `:host`에 `scaleX`를 걸면 `transformOrigin: center`로 양쪽이 동시에 늘어나며 shadow 내부 핸들(8×8px 원)·라벨·테두리·글리프가 왜곡된다. 인코더+해석기가 산출한 소유 면 기준 mm 사각형을 호스트 인라인 스타일에만 직접 쓰면 엔진 데이터·문서 레이아웃·문단 재래핑 0회(C-3) + 핸들 정배율 유지 + 커밋 위치 100% 일치(C-5)가 동시에 성립한다.
- **프리뷰의 containment 임시 완화**: 소유 면에 `setSpanActive(true)`를 임시 활성화해 우측 면으로 넘쳐 보이게 할 수 있다 — 시각 토글일 뿐이며 ESC 취소·중도 실패 시 시작 시점 값으로 즉시 원복한다.

### 13.3 이동 드래그 — 게이트·프리뷰 규칙

- **상자 기준 게이트 (B-28)**: 크로스페이지 드래그 활성화는 커서가 아니라 **드래그 상자의 자유 위치**가 소유 면 경계를 넘는 순간 전환한다(좌향 드래그에서 커서 그랩 오프셋 때문에 전환 구간을 통과해 버리는 방향 비대칭을 봉쇄). 드롭 reparent 트리거는 **상자가 소유 면을 벗어난 뒤**에만 열린다 — `상자 좌단이 타 면` ∪ `커서가 타 면 && 상자 좌단이 소유 면 밖`(B-31/B-39). 커서 판정은 트리거가 아니라 착지 앵커 선택(커서 우선 폴백: 상자 좌단)에만 쓴다.
- **캐치 구간**: 상자 우단만 폴드를 통과하고 좌단 잔여 단수가 0인 구간(스팬 인코딩 불가)에서는 자유 추종 transform이 맡는다 — 타 면 셀 스냅 프리뷰는 커밋의 reparent 조건과 **동일한 자**로만 게이트되어 순간이동 없이 추종→스트래들로 연속 전환된다.
- **스트래들 프리뷰 (B-21)**: 비걸침 프레임도 상자가 면을 넘으면 전환될 스팬 배치를 프리뷰한다 — translate가 아니라 **완전한 렌더 사각형 인라인 박스**(해당 면 단 너비 반영)로. 인라인 적용 시 잔류 transform 해제 대칭(이중 이동 방지)이 필요하다.
- **착지 크기 스냅 (B-22)**: 한 면 안 착지(reparent) 프리뷰도 타깃 그리드 단 피치의 **착지 크기 인라인 박스**로 — 앵커·프리뷰가 동일 크기를 써야 프리뷰 셀 = 커밋 셀(출발 면 크기 앵커는 단 수 차의 절반이 스냅을 밀어 ±1단 표류). 착지 높이는 엔진 `staticLandingSizeMm`가 단일 소스다.
- **해석 rect 추종 (B-16)**: 걸침 프레임은 DOM 상자가 해석 렌더 사각형이라 선언 left/top setter로 움직이지 않는다(해석은 문서 레이아웃에서만 갱신 — C-3) — 드래그 중 마우스 전체 델타 transform 추종 + mouseup 시 transform 포함 rect 재인코딩.
- **스냅 프리뷰 (B-18/B-20)**: 정적 스팬 이동은 커밋과 동일 파이프라인이 산출한 스냅 렌더 사각형을 transform 변위로 표시한다 — 스팬/수렴(걸침 해소) 어느 구간이든 스냅이 연결된다. 수렴 구간은 `encodeSpanCollapse` 배치(격자 양자화)를 그대로 프리뷰한다.
- **단수 보존 (B-19/B-25)**: static 드롭/수렴 인코딩은 렌더 mm 폭이 아니라 **선언 총단수를 직접 이전**한다 — 단 너비가 다른 이기종 그리드에서 mm 재양자화로 왕복마다 단수가 누적 증가하던 결함을 구조적으로 봉쇄한다. absolute는 선언 mm 폭을 가감 없이 통과(거터 포함이 데이터 모델 자체).
- **다중 선택 (B-23/B-32)**: 다중 선택 타깃도 활성과 동일한 `_applySpanDrop` 선행으로 커밋한다 — 공통 헬퍼 `_finalizeFrameDrop`(스팬→reparent→일반 move)의 early return은 **프레임 국소**이고 타깃 루프는 항상 실행된다. 대상의 시작 상자·`startMouse`는 mousedown 캡처, 착지 크기 앵커는 페이지 컨테이너로 한정한다(중첩 frame은 프리뷰 일관성 없음).

### 13.4 콘텐츠 실시간 재래핑 (프리뷰 중 텍스트·표·이미지)

- **요구**: "미리보기는 박스 외곽선이 아니라 크기 조정 중 내용(특히 텍스트)이 실제 그 크기로 리플로우되는 것"(B-36) — 비걸침 프레임과 대등해야 한다.
- **기계**: `_applySpanContentPreview`(move/resize 공용 단일 진입점)이 프리뷰 해석(`resolveCrossPage` 결과)을 `CrossPageSpanOverride`로 변환해 `applyCrossPageSpan` + `refreshCrossPageLayout` + `DocumentEngine.refreshForeignOverlayPreview()`를 호출한다(`ENGINE.md` § 14.7·14.8). `applyCrossPageSpan`은 descriptor(`_data.crossPage`)와 `_dirty`를 건드리지 않는 일시 오버라이드라 제스처 중 안전하고, mouseup 커밋이 실제 해석으로 재적용한다.
- **양방향**: 비걸침→걸침(해석 오버라이드)과 걸침→비걸침(단일 면 오버라이드 — `totalColumns = 단일 면 width`, 매 rAF 폭 연속 추적) 모두 드래그 중 재래핑된다. **일시 de-span(`applyCrossPageSpan(null)`)은 금지** — 원본 폭으로 한 번만 재래핑하고 이후 no-op이라 폭 추적이 끊기며, `crossPageSpan` getter 소거 부작용이 있다.
- **수렴 소속 판정**: 걸침 해소(수렴) 프리뷰의 소속 판정은 **선언 descriptor(`data.crossPage`)와 드래그 중 라이브 오버라이드(`engine.crossPageSpan`)의 합집합** — 커밋 전 스트래들 프레임은 후자만으로 걸침 상태를 인식한다. 수렴 폭은 항상 **목표 면 그리드**로 재양자화한다(소스 면 단 피치 잔류 금지).
- **오버라이드 복원 (B-41)**: `FrameDragState`/`FrameResizeState`가 시작 시점의 커밋 스팬 오버라이드를 `spanStartOverride`로 캡처한다 — 스팬 커밋 미수렴 드롭(일반 move/reparent)·ESC·중도 실패·리사이즈 단일 면 수렴에서 시작 오버라이드로 복원해, 잔여 프리뷰 오버라이드가 프레임을 스팬으로 계속 렌더하는 것을 막는다(move·resize 양 경로 동일).
- **비스팬 착지 폭 전파**: 비스팬 프레임의 타 면 착지 드래그 중에는 `_transientSizeOverride`(`applyTransientSize`)가 목표 면 단 피치의 착지 폭을 엔진에 일시 전파해 콘텐츠·transient 오버랩이 실시간 갱신된다(위치·라우팅은 선언값 유지, 커밋/ESC 전 해제 — `ENGINE.md` § 14.7).
- **드래그 소비자 오버랩 재스코프 (B-46)**: 크로스페이지 드래그 중 드래그 프레임 **자신**의 텍스트가 소스 면(A) 이미지를 phantom 회피하지 않도록, `_applyCrossPageOverlays`가 타깃(B) 형제를 소스(A) 로컬로 병진(`TransientOverlay` 재사용, `dx=screenPxToMm(B.left−A.left)`)해 `FrameEngine.setTransientConsumerOverlays`로 주입하고 드래그 문단을 `renderForDrag()`로 재렌더한다. `_clearTransientOverlay`(드롭/ESC/면 이탈)에서 `clearTransientConsumerOverlays`로 해제·복원.

### 13.5 리사이즈

- **걸침 리사이즈**: `encodeSpanResizeRight`(끝 면 폭 변경)/`encodeSpanResizeLeft`(**소유 면 변경** — 재부모+재인코딩, 구 스팬 우측 종점 보존) + `resolveCrossPage` 렌더 사각형을 인라인 박스로만 적용. 상/하·모서리의 수직 성분은 descriptor 불변 — 커밋과 동일 규칙으로 computed.top/height를 병합해 전 방향 프리뷰한다(B-36). 소유 면이 바뀌는 좌측 커밋은 `applied`(실제 배치 frame) 기준으로 delta/dispatch를 수행한다(구 frame 이중 적용 방지 — B-37).
- **비걸침→걸침 전환 리사이즈(B-41)**: descriptor 부재 시 끝 면 폭을 기존 우측 끝점(단 수/mm)에서 유도한다(기본값 1 폭수 축소 방지 — `ENGINE.md` § 14.3).
- **회전 프레임 리사이즈**: § 9.1.2 파이프라인이 그대로 적용된다(역회전 → 기존 수학 → 앵커 보정/클램프).

### 13.6 속성 UI 전환

호스트 앱(layout-ui)의 프레임 속성 다이얼로그는 **모든 면 직속 static/absolute 프레임**에 "건넌 면/건넌 단/건넌 폭" 입력을 노출한다(피처 플래그 ON 시) — `0→N`은 `encodeSpanFromProperty` 생성, `N→0`은 소거, 수치 변경은 갱신. 적용 후 **T5**(`documentElement.layout()`). 정적 스팬의 총단수 표시·편집은 `CrossPageResolution.totalColumns` 단일 소스를 소비한다(소유 면 `width`만 읽어 총단수가 −1로 보이던 결함 폐지 — B-26).

### 13.7 DO NOT (편집 관점)

1. **커서 기준 크로스페이지 게이트 복원 — 금지**(상자 기준 유지, B-28/B-39 — "커서 ∪ 상자 좌단"으로 되돌리면 우측 그랩에서 캐치 구간 순간이동이 재발한다).
2. **타 면 셀 스냅 프리뷰의 활성화만 기반 발동 — 금지**(커밋 reparent 조건과 동일한 자로 게이트, B-31 — 활성화 도메인만 넓히면 프리뷰 ≢ 커밋 재발, `RULES.md` § 2.11).
3. **다중 선택 커밋의 활성 전용 조기 return — 금지**(타깃 루프 항상 실행, B-32).
4. **제스처 중 `DocumentEngine.layout()`·descriptor 변이 — 금지**(§ 13.2 매트릭스; 단일 스팬 콘텐츠 재래핑만 허용).
5. **일시 de-span(null) 프리뷰 — 금지**(단일 면 오버라이드 사용, § 13.4).
6. **스팬 시작 rect의 `getBoundingClientRect()` 직접 캡처 — 금지**(회전 AABB 부풀림 — `_captureSpanStartRect` 스켈레톤 재구성 사용, § 9.1.8).
7. **콘텐츠 엔진의 걸침 인지 코딩 — 금지**(콘텐츠는 부모의 해석 기하만 소비 — C-2, `ENGINE.md` § 14.7).
8. **제스처 중 `LayoutFrameElement` 내부 `_dragRafId` 이중 예약 — 금지**(컨트롤러 드래그/리사이즈는 `startDragTracking({ externalRerender: true })`로 단일 rAF에서 기하 반영과 오버랩 재렌더를 동기 완결, § 13.8).

### 13.8 제스처(이동·리사이즈) 좌표 전략 분리 및 오버랩 프리뷰 단일 파이프라인

> **통합 기록**: 본 절은 구 `docs/GESTURE_OVERLAP_UNIFICATION_DESIGN.md`(Phase 1·Phase 2 완료, 2026-11-27)를 흡수 통합한 것이다. 이력 및 검증 매트릭스는 `FRAME_HISTORY.md` § 13 참조.

#### 13.8.1 설계 원칙

> **"어떻게 좌표를 단/라인(`static`) 또는 mm(`absolute`)로 계산·스냅할지"만 순수 전략 모듈로 분리하고, "드래그/리사이즈 중 프리뷰 적용·걸침 라우팅·오버랩 갱신·스레드/눈금자 동기화"는 단일 파이프라인으로 통합한다.**

- **배경**: `static`(정수 컬럼/라인)과 `absolute`(연속 mm)는 단위 변환과 스냅 규칙만 달라야 하지만, 과거에는 제스처 오케스트레이션(rAF 루프·걸침 프리뷰 진입·오버랩 갱신·DOM 재렌더)까지 파편화되어 ① 오버랩 갱신 경로 3종 분열, ② `LayoutFrameElement` setter의 내부 `_dragRafId`와 컨트롤러 rAF 간 이중 rAF 비동기 경합(특히 `absolute` 연속 mm 이동 시), ③ 중간 rAF에서 변이된 `frame.data` 재사용으로 인한 반대편 고정 끝점 오염이 발생했다.

#### 13.8.2 순수 좌표·스냅 전략 모듈 (`src/edit/frame-geometry-strategy.ts`)

DOM에 직접 접근하지 않는 순수 함수 모듈로 `static`/`absolute` 분기 계산을 캡슐화한다:

| 함수 | 역할 |
|---|---|
| `resolveAxisLock(deltaMmX, deltaMmY, shiftKey, lockAxis)` | Shift 제약 이동 시 첫 의미 있는 이동(≥1mm)에서 잠금 축(`'x' \| 'y'`)을 결정·유지. 일반 이동과 Lockup 유니온 판정(`_isLockupUnionInsideParent`)이 공유 |
| `computeMoveGeometry(input: MoveComputeInput): MoveComputeResult` | `position === 'absolute' \| 'static'` 분기 이동 계산 (`isPageChild` 자유 이동, `overhangW/H` 클램핑, `editableTextHeight` 기반 `maxTop`, `snapMove` 콜백 주입 후 재클램프 및 스마트 가이드 반환) |
| `computeResizeGeometry(input: ResizeComputeInput): ResizeComputeResult` | 8방향 핸들(`ResizeHandle`) × `static`/`absolute` × Shift 비율 유지 × 회전 `anchorDelta` 원점 재산출 후 재클램프 × `childMinRightMm`/`childMinBottomMm` 하한 클램프 × `snapResize` 콜백 |

- **컨트롤러 어댑터 유지**: `LayoutEditController._computeNewPosition`과 `_computeNewSize`는 시그니처를 그대로 유지하고 DOM/매니저에서 입력값을 수집해 `computeMoveGeometry`/`computeResizeGeometry`에 위임한 뒤 가이드 및 축 잠금 상태를 반영한다(`guides-integration.test.ts` 호환).
- **리사이즈 시작 기하 스냅샷 단일화 (`_resolveResizeSpanSourceData`)**: `_spanResizePreview`와 `_applySpanResize` 모두 이 헬퍼를 통해 비걸침 프레임(`!rawData.crossPage`)의 시작 기하(`state.startLeft/Top/Width/Height`)를 복원한 `FrameData`를 인코더 입력으로 사용한다 — 중간 rAF에서 변이된 `frame.data`가 스팬 인코더로 유입되어 고정 끝점이 어긋나는 현상을 구조적으로 방지한다.

#### 13.8.3 이중 rAF(`_dragRafId`) 제거 및 외부 재렌더 소유 (`DragTrackingOptions`)

```typescript
export type DragTrackingOptions = {
  /**
   * true면 컨트롤러가 자체 rAF 루프에서 오버랩 재렌더를 동기 소유한다.
   * 이 경우 left/top/width/height/padding setter는 내부 `_dragRafId`나
   * `scheduleRerenderAffectedTextFrames` 마이크로태스크를 예약하지 않는다.
   * 기본값: false (ImageEditController 등 기존 호출부 호환)
   */
  externalRerender?: boolean;
};
```

1. **시작 (`startDragTracking(options?)`)**:
   - `this._dragAffectedTextFrames = this.collectAffectedTextFrames()`로 시작 시점 오버랩 문단을 즉시 선제 누적한다.
   - `LayoutEditController`는 `_getAllActiveDragFrames(anchorFrame)`(단일·다중 선택 `dragTargets`·`_activeLockupDrag.members`·혼합 선택 `_lockupDragUnits` 전 멤버) 및 `_getResizeTargets(frame)`(활성 + 동일 `position` 다중 선택 프레임) 전원에 `startDragTracking({ externalRerender: true })`를 호출한다.
2. **세터 게이트 (`_scheduleRerenderAfterGeometryChange()`)**:
   - `left`/`top`/`width`/`height` 및 4방향 `padding` setter(총 8곳)는 `_externalDragRerender === true`이면 내부 `_scheduleDragRerender()`(`_dragRafId`) 및 마이크로태스크 예약을 생략한다.
3. **종료 (`flushDragRerender()`)**:
   - `_dragRafId` 취소 + `_externalDragRerender = false` 초기화 + `this.layout()`.
   - 최종(또는 ESC 복원) 위치의 `this.collectAffectedTextFrames()`를 합집합으로 한 번 더 누적한 뒤 `markStructureChangedAndFlushRender()`로 확정 렌더링하고 `_dragAffectedTextFrames = null`로 정리한다.
   - **라이프사이클 방어**: ① 단순 클릭(`!state.dragMoved` in `_onMouseUp`), ② 다중 선택 리사이즈 완료 및 ESC 취소(`_onResizeKeyDown` — 전 타깃 `start*` 원복 후 `flushDragRerender()`), ③ 제스처 강제 중단(`_cancelAllDrags`) 모두에서 활성 타깃 전원에 `flushDragRerender()`를 호출하여 `_externalDragRerender` 플래그가 잔류하지 않도록 보장한다.

#### 13.8.4 오버랩 프리뷰 갱신 단일 진입점 (`_syncGestureOverlapPreview`)

과거 3개로 분열되어 있던 오버랩 갱신 헬퍼(`_refreshForeignOverlayPreview`, `_refreshForeignOverlayDuringDrag`, `_refreshForeignOverlays`)는 `_syncGestureOverlapPreview(docEl, opts?)` 단일 진입점으로 통합되었다:

```typescript
type GestureOverlapSyncOptions = {
  /** 스팬 프리뷰(applyCrossPageSpan)처럼 frame setter를 타지 않을 때 물리 부모 페이지 형제 문단 오버랩도 강제 갱신할지 여부 */
  includeHostPage?: boolean;
  hostPageEl?: LayoutPageElement | null;
  /** applySpanContentPreview 직후 flushRender()가 별도 실행되는 대상 프레임 하위 문단 중복 렌더 제외 */
  skipFrame?: LayoutFrameElement;
  /** 동일 페이지 형제 중 함께 renderForDrag()로 갱신할 누적 영향 문단 집합 */
  extraTextFrames?: ReadonlySet<LayoutTextFrameElement>;
};
```

- **단일 면 이동/리사이즈 rAF**: 기하 반영 직후 `_collectDragOverlapTextFrames(targets)`로 각 타깃의 `collectAffectedTextFrames()`를 `accumulateAffectedTextFrames()`에 누적하고 그 합집합을 `extraTextFrames`로 전달하여, **소유 면 형제 문단 + 타 면 foreign 문단을 컨트롤러의 단일 rAF 안에서 일괄 `renderForDrag()`**한다(`crossPageSpan === false`인 문서에서도 `extraTextFrames` 갱신은 항상 동작).
- **걸침 프리뷰 (`_applySpanContentPreview`)**: `engine.applyCrossPageSpan(override)` 직후 `this._syncGestureOverlapPreview(docEl, { includeHostPage: true, hostPageEl, skipFrame: frame })`를 실행한 뒤 `frame.refreshCrossPageLayout()` + 자식 `tf.flushRender()`를 호출한다(B-43 순서 계약 준수).
- **rAF 공통 후처리**: `_onResizeMouseMove`와 `_onMouseMove` 모두 걸침 프리뷰 분기에서 조기 `return`하지 않고, 말미에서 `this._manager.refreshThreadConnectors()`와 `this._updateDragPageSpanFromFrame(frame)`를 공통 실행한다.

---

## 14. FRAME LOCKUP (편집)

lockup 데이터 계약·검증·연산 명세는 `ENGINE.md` § 15. 본 절은 편집 상호작용만
다룬다. 핵심 원칙: lockup은 **선택·이동·reparent·position·z의 단위**이며,
텍스트 편집 경로에는 개입하지 않는다.

### 14.1 선택

- `LayoutSelectionController`에서 프레임 해석 직후, `manager.textEditMode`이면
  **확장하지 않는다**(문단 포커스/IME 경로 보존).
- 대상 프레임에 `lockupId`가 있고 lockup이 유효하면 그 lockup 전체 멤버로
  선택을 확장한다(클릭/드래그 시작).
- Ctrl/Cmd+클릭은 lockup 전체 토글(전원 선택 시 전원 해제).
- 마키 선택은 후보를 lockup 단위로 확장한다(일부만 걸쳐도 불변식 보호).
- 우클릭은 부분 선택을 전체로 확장한다.
- `Tab`/`Shift+Tab`은 lockup 유닛 단위로 순회한다(멤버 개별 필터링 금지).
- **lockup 선택 중 비멤버 프레임**: 선택은 일반 규칙대로 갱신한다 — 미선택이면
  그 프레임 단일 선택(lockup 선택 해제) 후 단일 드래그로 진행하고, 이미 선택된
  혼합 선택이면 선택을 유지한 채 lockup 유닛과 비멤버를 **함께 이동**한다
  (§14.3). Ctrl/Cmd(additive) 클릭은 혼합 선택 토글만 하고 드래그는 시작하지
  않는다 — 선택된 프레임을 눌러 그룹 이동을 시작한다. **단, reparent 모드에서는
  Ctrl/Cmd가 additive가 아니라 모드 전환 키이므로 드래그를 시작한다** (호스트가
  Ctrl hold로 reparent 모드를 켜는 계약과 충돌하지 않도록). `layoutEditMode`에서
  선택의 소유자는 LSC `click`이 아니라 LEC `mousedown`(`_startDrag`)이므로,
  이 경로에서 선택을 갱신하지 않으면 다른 프레임을 고를 수 없다.
- 잠긴 lockup은 **유닛 전체가 선택 불가**다 — 멤버 중 하나라도 `lock`이면
  `selectLockup`/마키 확장/Tab 순회가 유닛을 통째로 건너뛴다.
- 공용 `EditManager.selectLayout()`은 element 단위 동작을 유지한다.
- **lockup 선택 판정(파생)**: 선택이 비어 있지 않고, 모든 선택 요소가 같은
  `lockupId`를 가지며, 선택 id 집합 == `memberIds` 집합. 두 lockup 혼합 선택은
  lockup 선택이 아니다. 별도 저장 상태를 두지 않는다.

### 14.2 시각 표시·리사이즈 차단

- 기존 `selected` 속성 유지 + 휘발성 `lockup-selected` 속성을 멤버에 추가.
- CSS `:host([lockup-selected])` — 리사이즈 핸들 `display: none`.
- **묶음 박스(union bbox)**: lockup 선택 시 멤버 공통 부모(페이지 또는 프레임)에
  union bbox 사각형 오버레이를 그린다. `LayoutPageElement`/`LayoutFrameElement`의
  `refreshLockupBox(members)`가 `Z_INDEX_LOCKUP_BOX`(99988) SVG `<rect>`를
  부모 로컬 px로 그린다. 좌표는 멤버 엔진의 부모 로컬 mm(`relLeft/relTop/
  absWidth/absHeight`)에 회전 AABB(`lockupMemberAabbMm` — 회전 멤버의 영역
  전체를 커버)를 적용하고 ppm으로 px 환산한 뒤, reparent/크로스페이지 드래그
  중의 임시 병진(`readHostTranslate`)을 더한다 — `getBoundingClientRect`
  (transform/scale 반영)를 쓰지 않으므로 확대/축소 환경에서도 실제 프레임
  위치와 일치한다. 멤버별 점선 아웃라인은 제거하고 단일 박스가 묶음 표시를
  담당한다. EditManager `_syncLockupBox`(선택 변경)와 `refreshLockupBox`
  (lockup 드래그 rAF)가 재계산을 트리거해 박스가 드래그를 따라간다.
- **표시 조건(편집 오버레이)**: 박스는 안내선(`showPlaceholderBorders`)이 켜져
  있을 때 그린다(선택 모드·레이아웃 편집 모드 모두). 안내선 숨김에서는
  해제된다. `showPlaceholderBorders` setter가 변경 시 박스를 재평가한다.
- 방어: `_startResize` 진입 시 lockup 멤버면 return(2차 차단). 혼합 선택에서는
  비멤버 핸들만 단일 프레임 리사이즈를 수행하고 lockup 유닛은 크기가 변하지
  않는다.
- **`editable-layout`을 끄지 않는다**(드래그 대상이 죽는다).

### 14.3 이동·nudge

- lockup 선택 시 앵커 = 멤버 union bbox 좌상단(부모-로컬). 앵커에 대해서만
  기존 스냅 로직을 1회 적용 → `snappedDelta`.
- 전 멤버에 동일 `snappedDelta` 적용 — static은 열/행 정수 델타, absolute는 mm
  델타. 개별 멤버 스냅 금지(상대 배치 드리프트).
- union bbox가 부모 범위를 벗어나면 **전체를 균일 시프트**해 클램프
  (`clampLockupDelta` — 드래그와 nudge가 같은 구현을 공유).
- Shift 축 고정·드롭 확정(`_finalizeLockupDrop`)도 동일한 union/Shift 규칙.
- **혼합 선택(lockup + 비멤버) 이동**: 선택에 전원 포함된 lockup은 각각 유닛으로
  움직이고(유니온 1회 스냅·균일 델타·유니온 클램프), 비멤버는 개별 스냅/클램프로
  같은 마우스 델타를 따른다. 드래그 앵커는 멤버·비멤버 어느 쪽이어도 된다 —
  드래그 대상(최상위)에 전 멤버가 포함된 lockup만 유닛(`_lockupDragUnits`).
- 키보드 nudge도 동일 규칙: lockup 유닛은 균일 델타, 비멤버는 개별 델타.
  **부분 선택**된 lockup(멤버 일부만 선택)은 차단한다.
- reparent/크로스페이지는 앵커 유닛만 시각 추종한다(착지 대상이 유닛별로
  갈리므로) — 혼합 동반 이동은 정규 move 한정. 크로스페이지 lockup 드래그에서
  비멤버·동반 유닛은 좌표·inline/transform 프리뷰를 건드리지 않는다.
- **ESC 취소**: 앵커 lockup 멤버뿐 아니라 혼합 선택의 동반 유닛·비멤버도 시작
  위치로 복원하고 `layoutMove(canceled: true)`를 각각 발행한다. reparent 성공/거부
  확정 시에도 이동하지 않은 대상의 프리뷰를 같은 복원 경로로 정리한다.
- **잠금**: lockup은 이동·선택의 단위이므로 `EditManager.isLockupLocked(uid)`
  (멤버 자신 또는 조상 프레임 `lock`)를 단일 술어로 쓴다. 잠긴 유닛은 선택 확장·
  마키·Shift 범위·Tab·드래그·nudge 대상이 아니며, API로 단일 멤버만 잠글 때도
  유닛 전체를 선택 프룬해 부분 선택을 남기지 않는다 — 부분 잠금 상태에서 잠긴
  멤버만 빼고 움직이지 않는다.
- z 불변.

### 14.4 reparent

- lockup 단위 reparent만 허용한다. 개별 멤버 reparent 금지.
- `LayoutEditController._tryReparentLockup` 반환: `'moved' | 'no-target' |
  'rejected'`. `no-target`은 동일/부적합 컨테이너로 일반 이동 폴백,
  `rejected`는 union fit 실패/롤백(원 컨테이너 복원, 무커밋).
- Ctrl+드래그(reparent 모드)에서 미선택 lockup을 만나면 전체 유닛으로 선택하고,
  앵커 left/top 델타·transform을 전 멤버에 복제한다. 부모 밖 멤버는 히트
  테스트에서 제외해 드롭 컨테이너 오탐을 막는다.
- 페이지 간 이동도 동일. 대상 형제 `max+1` z, 레지스트리 `parentId` 갱신,
  `memberIds` 재정렬, 문서 1회 커밋.
- union 미적합 시 무변경.

### 14.5 position 변환

- lockup 선택 시 단위 변환만 허용한다.
- static→absolute: 각 멤버 변환 적용, 상대 mm 오프셋 보존, z 불변.
- absolute→static: union 좌상단 앵커 스냅 + 동일 열/행 델타. union 미적합 시
  전체 거부.
- 호스트는 `convertLockupPosition(uid, target)` 1회 호출 + `lockupChange` 1회.
  멤버별 setter N회 금지.

### 14.6 z 재정렬

- 정책 계산은 엔진이 소유한다 — 호스트는
  `EditManager.reorderSelectedLayouts(order)`만 호출한다(`src/engine/z-order.ts`
  `buildZOrderDocument`). 문서 1회 커밋 + `zOrderChange` 1회.
- z 재정렬은 lockup을 한 유닛으로 취급한다.
- bring-to-front/send-to-back/forward/backward 모두 유닛 원자 적용 — lockup을
  찢지 않는다. 인접 유닛과는 z 값 스왑.
- 선택에 lockup 멤버가 하나라도 있으면 lockup 유닛 규칙만 적용하고, 혼합/다중
  lockup 선택은 무연산. lock/`z >= 90000` 유닛 제외, 최종 clamp 0..90000.
- 걸침(면 직속 `crossPage`) 프레임은 관여 면 합집합 스코프로 비교한다 —
  상대면 최상단/인접 z와 직접 스왑한다(양방향: 대상 면을 덮는 span도 포함).
  z는 선언 1회 기록으로 전 면에 전파된다. `bring-to-front`는 동률 z에서도
  tie-break한다.
- 걸침 **생성/확장**은 `EditManager.applyCrossPageSpan(frameIds, partial, options)`
  가 descriptor 조립 + 관여 면 최상단 배치(`placement:'front'`) + 파생 재계산(T7)을
  하나의 커밋·undo 스텝으로 수행한다. 명시적 zIndex 입력은 `placement:'preserve'`로
  사용자 값을 보존한다. 축소/해제·로드·undo 복원은 z를 유지한다.
- **1개 멤버 부분 선택 가드**: `frames.length >= 2` 조건으로 우회하지 않는다 —
  선택 집합의 lockup 일치 여부로 판정한다.
- **내부 오버랩 순서 불변**: z 재정렬은 `children` 배열 순서(= lockup 내부
  tie-break 순서)를 바꾸지 않고 유닛 z만 이동한다. 따라서 내부 회피 관계는
  유지되고, 상대 z가 뒤집힌 비멤버와의 회피만 새 z로 갱신된다.

### 14.7 삭제·복제·붙여넣기

- 부모 삭제 → 멤버 cascade, `pruneLockups()`가 orphan/멤버<2 엔트리 자동 해제.
- Alt+드래그 복제 → 전 멤버 복제 + 새 프레임 id + 새 lockup uid + `lockupId`
  재매핑. 자손 `lockupId`는 재귀 제거.
- 붙여넣기 → `lockupId` 제거(미묶음). `pruneLockups()`로 고아 정리.
- 개별 멤버 삭제로 2개 미만이 되면 자동 disband + warn.

### 14.8 텍스트 편집 보존

- 텍스트 모드는 LSC early-return으로 선택 확장을 우회한다.
- `_selectFrameForTextFrame`은 element 단위 선택 유지.
- `isTextFrameEditable`/`editableText`/`lock`에 lockup 개입 금지.
- Ctrl+드래그 Escape 시 전 멤버 원복.
- **내부 오버랩 회피(사용자 가시 동작)**: lockup 내 위 멤버(공유 z 동률 시
  `memberIds` 순서상 뒤)는 아래 멤버 텍스트의 회피 대상이 된다. 텍스트 편집
  경로는 무변경이며 엔진 오버랩 목록만 확장된다(`ENGINE.md § 15.6.8`).

### 14.9 개별 프레임 속성 편집 금지

- lockup 선택 시 프레임 속성 패널/팝오버 비활성(`frame-style-dialog`
  `lockupSelected`, `applyPopoverFrameStyle` 가드).
- 리본 속성(X/Y/W/H·패딩·테두리·배경·회전) 비활성.
- 컨텍스트 메뉴 role/영역맞춤 비활성. lockup 단위 명령만 노출: 묶음 풀기,
  z 순서, 삭제.
- 호스트 `handleFrameDimensionChange`/`handlePaddingChange` 진입부에도 동일
  가드(`lockupState !== null || hasLockupMember`).
- role을 `ad`/`header`로 변경 거부.

### 14.10 호스트 명령·활성 조건

- 선택/검증 파생은 `apps/cts/layout/src/lib/lockup-actions.ts`
  `deriveLockupActionState` 단일 함수 — context menu/keyboard/ribbon이 공유한다.
- 명령: `createLockup`/`disbandLockup`/`convertLockupPosition`/`selectLockup`/
  `pruneLockups`(모두 `EditManager`).
- 단축키: `Ctrl/Cmd+G` 묶기, `Ctrl/Cmd+Shift+G` 풀기.
- undo: 모든 lockup 구조 변경은 문서 1회 커밋 + `lockupChange` 1회 → 호스트
  rAF 병합·JSON dedupe로 1 undo 스텝. `lockupChange` 리스너가 스냅샷을
  push하므로 핸들러에서 이중 push 금지.

### 14.11 DO NOT

1. 멤버별 개별 reparent/스냅 — 금지.
2. `editable-layout`을 꺼서 핸들 숨김 — 금지.
3. 텍스트 모드 선택 경로에 확장 삽입 — 금지.
4. 부분 적용 — 금지(전부 또는 무변경).
5. `lockupId` 변경으로 `FrameEngine` 레이아웃 무효화 — 금지(`ENGINE.md` § 15.9).
6. lockup 선택 시 개별 프레임 속성 편집 허용 — 금지.
7. 혼합/다중 lockup 선택에 z 재정렬 적용 — 금지(무연산).
8. lockup 일부 멤버만 잠근 상태로 유닛을 선택·이동 — 금지(`isLockupLocked` 단일 술어).

---

## 15. FRAME VISIBILITY (표시/숨김 — 편집·UI)

엔진 계약(데이터·인쇄·오버랩·스레딩·불변식 V-1~V-6·DO NOT)은 `ENGINE.md` §16이
단일 소스다. 이 절은 **편집 표면**의 계약만 소유한다.

### 15.1 중앙 predicate (이벤트 차단)

`lock`의 차단 구조를 그대로 계승한다. 신규 헬퍼
`_isFrameOrAncestorHidden` / `_isAncestorHidden`가 DOM 조상 체인을 따라
(표 셀 `<td>` 경유 포함) `LayoutFrameElement.visible === false`를 판정한다.

| Predicate/메서드 | 차단 |
|---|---|
| `isFrameSelectable()` | 클릭 선택·마키·Tab 순회·컨텍스트 메뉴·`selectLayout` |
| `isFrameEditable()` | 드래그·리사이즈·reparent |
| `isTextFrameEditable()` | 텍스트 편집 진입·`editableText` 적용 |
| `isImageEditable()` | 이미지 편집 진입 |
| `selectLayout()`/`selectLayoutExclusive()` | id/요소 기반 프로그래매틱 선택(사이드바 포함) |
| `focusImage()`/`focusTextFrame()` | 포커스 API (`focusTextFrame`은 hidden 검사를 신규 포함) |

파급: `_flattenFramees`/`_flattenTextFrames`/`_flattenImages`/`_flattenTableFramees`,
마키 교차(`_selectIntersectingFramees` → `isFrameSelectable`), `navigateByTab`,
lockup 선택(멤버별 `selectLayout` → 숨김 멤버 제외)이 추가 코드 없이 차단된다.

**LayoutEditController 사설 사본**: `_isFrameEditable()`이
`manager.isFrameEditable(frame) || frame.editableLayout`이므로 stale
`editableLayout=true`가 predicate를 우회한다 — 같은 자리에
`_isFrameOrAncestorHidden`을 병합한다(`<td>` 경유 프레임 포함 DOM 체인 전체).

**직접 검사 우회 경로**(lock과 항상 같은 자리):

| 파일 | 지점 |
|---|---|
| `place-gun-controller.ts` | `handleFrameMouseDown`·`_findPatternContainer`·`_updatePreview` |
| `insert-controller.ts` | 삽입 컨테이너 후보 열거 전부 |
| `layout-edit-controller.ts` | `_isFrameHostCandidate`(reparent 컨테이너) |
| `thread-link-controller.ts` | `_isLocked`(스레드 연결 대상) |
| `td.element.ts` | `locked` 게터 — 자신/조상 숨김도 잠금 취급(셀 드래그·선택 경로) |
| `frame.element.ts` | `_onLayoutMouseEnter`(호버 차단) |

### 15.2 토글 시점 편집 상태 정리 (원자성)

`LayoutFrameElement.set visible` 1회 호출 안에서 순서대로 완결한다.

1. 엔진 데이터 동기화(`_syncEngineFrameData`)
2. 편집 상태 정리(`EditManager._applyVisibilitySideEffects([frame])`):
   진행 중 드래그/리사이즈 취소(ESC와 동일 경로) → 대상 하위 텍스트 포커스 blur →
   대상 하위 이미지 포커스 blur → `_lastFocusedFrame` 폴백 해제 →
   `_pruneSelectionsInSubtrees`(포커스 예외 없이 숨김 대상 선택 제거) →
   `_applyEditableLayoutToAllFramees`(숨김 프레임은 `editable-layout` 미부여)
3. 문서 범위 오버레이 갱신 + **변경된 문단만** 재렌더(`ENGINE.md` §16.5)
4. `layout()` — `_applyStyle`의 `display: none|inline-block` 토글
5. 스레드 재배치 예약(`renderSources=true`) + 연결선 즉시 갱신
6. `framePropertyChange { property:'visible' }` 1회

역방향(`false → true`)은 정리 단계가 no-op이고 오버레이/재렌더·display 복원만
수행한다. 값이 동일하면 이벤트도 발생하지 않는다.

### 15.3 화면 · 히트테스트

- `display: none`이 프레임 host에 적용되어 하위 전체(중첩·문단·이미지·표·셀·
  리사이즈 핸들·히트 레이어)가 함께 제거된다. DOM에는 남는다(V-1).
- 브라우저 히트테스트가 자연 차단되어 숨김 자리 클릭은 하단 프레임으로 투과한다.
- `render()` 상단 렌더 스킵은 v1 미적용 — display:none만으로 화면 제외가 완결되고,
  `render()`의 텍스트 커밋·이미지 feed 부수 효과를 건드리지 않는다.

### 15.4 공개 API · 이벤트 · undo · 사이드바

- `EditManager.setFrameVisibility(frameIds, visible): boolean` — 프레임별 `visible`
  setter 경유(정리·이벤트 포함). 불명 id는 스킵, 하나라도 변경되면 `true`,
  무변경/전원 미발견이면 `false`(문서·이벤트·선택 무변경).
- 이벤트: `framePropertyChange` `{ property:'visible', oldValue, newValue }`
  (`boolean`, 기본 `true`). 값 동일·attribute 경로 미발화
  (`EDITING_EVENTS.md` §9.1). 호스트 rAF 병합·JSON dedupe가 1 undo 스텝을 만든다.
- **조회 API 없음** — 사이드바는 `pageData`에서 `frame.visible !== false`를 파생한다.
- 사이드바(`apps/cts/layout` 프레임 탭): 행 Eye/EyeOff 토글 → `setFrameVisibility`,
  숨김 행 `opacity-60`, DnD 드래그 원 금지, 행 클릭은 엔진 게이트가 `false`를
  반환해 선택 no-op. lockup 헤더는 `memberFrameIds` 전체 일괄, 걸침 유입 행은
  소유면 프레임 id로 적용한다. 숨김 행의 삭제 버튼은 렌더를 유지하지만 삭제는
  기존 선택 경로에 종속된다(선택 불가 → 확인 요청 미발행).
- lockup: 가시성은 프레임 단위 속성 — 멤버 일부만 숨길 수 있다. lockup 선택은
  숨김 멤버를 제외하고, lockup 단위 이동·z는 전 멤버에 계속 적용된다(데이터 무결성).
- 걸침: `visible`은 소유면 FrameData 1곳에 존재하고 스팬 전체(상대면 연속부 포함)에
  일괄 적용된다. 상대면 유입 행의 눈 토글도 소유면 프레임 id를 쓴다.

### 15.5 DO NOT

1. 숨김 대상을 선택 집합에 남기기 — 금지(`_pruneUnselectableSelections`의 포커스
   예외에 기대지 말고 `_pruneSelectionsInSubtrees`로 명시 프룬).
2. 페이지 전체 문단 `markStructureChangedAndFlushRender` — 금지(엔진이 반환한
   변경 id만 재렌더).
3. 토글 정리를 호스트로 이관 — 금지(V-5).
4. `visible`을 attribute/`hidden`으로 구현 — 금지.
5. 스레드 재배치를 `renderSources=false`로 예약 — 금지(숨김 해제 프레임이 빈칸).

---

## 16. 객체 정렬·균등 분배 (편집)

`EditManager`가 선택된(또는 ID 기반) 프레임·lockup 유닛을 정렬·분배한다. 순수 수식은
`src/engine/align-distribute.ts`(엔진 계약 §21)가 단일 소스이고, 편집 계층은 유닛 해석·가드·적용 경로
(Fast Live / Full Commit)·이벤트 발행을 담당한다.

### 16.1 공개 API

| 메서드 | 반환 | 설명 |
|---|---|---|
| `getAlignCapability()` | `AlignCapability` | UI 활성/비활성 판정 단일 소스 |
| `setAlignKeyObject(id \| null)` | `boolean` | Key Object 지정/해제 |
| `alignSelectedLayouts(kind, options?)` | `boolean` | `getTopLevelDragTargets()` 대상 정렬 |
| `distributeSelectedLayouts(kind, options?)` | `boolean` | 선택 대상 분배 |
| `alignFrames(frameIds, kind, options?)` | `boolean` | 선택 상태 무변경 ID 기반 정렬 (에이전트/프로그래밍) |
| `distributeFrames(frameIds, kind, options?)` | `boolean` | ID 기반 분배 |

- `get alignKeyObjectId(): string | null` — 현재 Key Object (lockup 멤버는 lockup uid로 정규화).
- `AlignCapability` 필드: `unitCount`(lockup=1유닛), `canAlign`, `canAlignToSelection`, `canAlignToSpread`,
  `canUseKeyObject`, `canDistribute`, `canDistributeSpacing`, `keyObjectId`.

### 16.2 Key Object

- `setAlignKeyObject(id)`: 유효 유닛 수 ≥ 2이고 대상이 현재 선택 집합에 속할 때만 지정.
  lockup 멤버 id는 lockup uid로 정규화. 지정 시 `data-align-key-object` DOM 속성 부여(프레임 CSS 강조 아웃라인).
- **자동 해제 가드**: `_dispatchLayoutSelection`/`clearLayoutSelection`/`reset()`에서 선택 유닛이 2개 미만이 되거나
  Key Object 유닛이 선택에서 빠지면 `_alignKeyObjectId = null`로 자동 해제 + 속성 제거.
- Key Object는 `'key-object'` 기준에서 `dx=0, dy=0`(불변), 고정 간격 분배에서 앵커로 동작한다.

### 16.3 실행 파이프라인 (`_executeAlign`)

1. **가드**: `isConnected` · `!_isFrameOrAncestorLocked` · `!frame.engine?.isMasterProjected` 확인.
   - **부모 호환성**: 2+유닛이면 `_targetsAreAlignCompatible`(전부 같은 부모 또는 전부 페이지 직계) 검사.
     페이지 직계+중첩 혼합, 서로 다른 부모 프레임, 서로 다른 스프레드 행(selection/key-object/spread/분배)은
     조기 거부(`return false`) — Full Commit Path가 페이지 직계만 지원하므로 td/중첩 프레임의 조용한 실패를 차단한다.
   - 부분 lockup 선택은 거부, `alignFrames`는 lockup 멤버 id를 lockup 전체로 확장.
2. **좌표 계산**: `computeAlignDeltas`/`computeDistributeDeltas` → static은 `snapStaticFrameDelta`(또는 `convert-absolute`).
3. **No-op 검사**: 전 멤버 델타 ≤ 1e-4이고 재부모·재인코딩 변화 없으면 `return false`(DOM 무변경·이벤트 미발행·Undo 미기록).
4. **적용 경로 분기**:
   - **Fast Live Path** (재부모·걸침 수평 재인코딩 없음 — 99%): 각 `LayoutFrameElement`에
     `frame.left/top` setter 적용 → `_syncLockupSelectedAttribute()` · `_refreshThreadConnectors()` → `alignChange` 1회.
   - **Full Commit Path** (크로스페이지 재부모·걸침 재인코딩): `_readFullDocument(host)` → `buildAlignDocument(...)` →
     `host.data = built.document` 1회 커밋 → 속성 재동기화 → `alignChange` 1회.
5. 두 경로 모두 `alignChange` 이벤트를 **정확히 1회** 발행해 1-Undo 스텝을 보장한다.

### 16.4 엣지 케이스

| 시나리오 | 기대 동작 |
|---|---|
| 선택 0개 | 모든 정렬·분배 disabled, API `false` |
| 단일 프레임 + `'auto'` | 소유 페이지 여백 기준 정렬, 분배 disabled |
| 단일 lockup 전체 선택 | 1유닛(유니온 AABB), 멤버 동일 델타, 분배 disabled |
| lockup + 독립 프레임 혼합 | lockup=1유닛, 독립 프레임 각 1유닛 |
| 부분 lockup | `canAlign=false`, `return false` |
| 중첩 선택(부모+자식) | `getTopLevelDragTargets()`가 자식 제외, 부모만 이동 |
| 부모 프레임 내부 자식만 선택 | 부모 컨테이너 기준(`margin`=부모 패딩 내측, `page`=부모 외곽) |
| 같은 스프레드 서로 다른 면 | `page`/`margin` 각자 면, `selection`/`key-object`/`spread`/분배는 행 로컬 계산 + 면 경계 넘으면 재부모 |
| 이미 정렬(≤1e-4) | no-op, 이벤트 미발행 |
| `NEWSPAPER_PROFILE` (`alignAndDistribute:false`) | 리본·컨텍스트 메뉴 비노출(편집 계층은 호스트 게이팅) |

### 16.5 DO NOT

1. 프레임별 setter N번 호출로 N 이벤트/N 레이아웃 생성 — 금지(배치 완료 후 `alignChange` 1회).
2. 정렬·분배 버튼 클릭 시 `EditManager` 포커스/선택 해제 — 금지(`onMouseDown` preventDefault 유지).
3. `LayoutSelectionController`의 다중 선택 일반 클릭 축소 동작 변경 — 금지(Key Object는 우클릭/리본/API 경로).
4. td/중첩 프레임을 Full Commit Path로 우회 전달 — 금지(호환 가드가 조기 거부).
5. `static` 프레임을 명시 옵션 없이 `absolute` 전환 — 금지.

검증: `src/edit/align-integration.test.ts` · `packages/layout-editor` `align-ribbon-group.test.tsx` · `align-editor-integration.test.tsx`.
