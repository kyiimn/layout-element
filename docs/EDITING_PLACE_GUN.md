# layout-element Place Gun 상세 명세



> 작성 기준: `src/edit/edit-manager.ts`, `src/edit/place-gun-controller.ts`, `src/types/edit/place-gun.type.ts`
>
> 본 문서는 `layout-element` 라이브러리의 Place Gun 기능(장전, 클릭 배치, 일시정지, 순서 변경)의 공개 API, 컨트롤러 아키텍처, 배치 알고리즘, 이벤트를 상세히 기술한다.

---

## 1. 개요 (Overview)

Place Gun은 InDesign의 "Place Gun" 개념을 차용한 기능으로, 여러 컨텐츠 항목을 메모리에 장전(Load)한 뒤 문서 표면에서 클릭할 때마다 장전된 순서대로 하나씩 배치한다.

- **장전 가능한 컨텐츠**: `text`(단락), `image`(이미지), `element`(요소 패턴), `style`(스타일 패턴), `story`(목차·색인 스토리)
- **배치 방식**: 단일 클릭(드래그 아님). 클릭 위치에 이미 매칭되는 요소가 있으면 그 요소에 데이터를 주입한다. element·story 항목은 새 frame를 생성하여 주입한다.
- **매칭 규칙**: 클릭 위치의 frame 자식이 항목 contentType과 일치해야 함
  - `text` 항목 → frame의 `contentType`이 `'text-frame'`인 자식 textFrame
  - `image` 항목 → frame의 `contentType`이 `'image'`인 자식 image
  - `element` 항목 → 클릭한 frame의 부모에 새 frame 생성하여 주입 (기존 요소 매칭 없음)
  - `style` 항목 → 클릭한 frame 내의 textFrame에 스타일 주입
  - `story` 항목 → 페이지 클릭이면 클릭점에 새 frame 생성, 비어 있고 스토리 미할당인 textFrame 클릭이면 그 textFrame에 목차/색인 스토리 연결 (§4.7)
- **비매칭 시 no-op**: 매칭되는 요소가 없으면 항목을 소비하지 않고 아무 동작도 하지 않는다 (element·story 항목은 매칭 없이 새 frame를 생성하므로 제외)
- **일시정지**: 장전된 항목이 있어도 배치를 일시정지할 수 있음
- **순서 변경**: 외부 UI에서 리스트 재정렬 (EditManager API로 반영)
- **취소**: 항목 삭제, 전체 비우기

Place Gun이 활성 상태(항목 ≥ 1, 일시정지 아님)이면 문서 커서가 `copy`로 변경되고, 문서 클릭 시 맨 위 항목이 배치된다.

### 1.1 컨트롤러 아키텍처

```
┌─────────────────────────────────────────────────────────────────────┐
│ <x-layout-page>                                                  │
│                                                                      │
│  EditManager (per-document instance)                                             │
│  ├── placeGunItems: PlaceGunItem[]                                    │
│  ├── placeGunPaused: boolean                                          │
│  ├── placeGunActive: boolean (get — items > 0 && !paused)            │
│  ├── _placeGunController: PlaceGunController | null                   │
│  ├── loadPlaceGun(items) / unloadPlaceGun()                           │
│  ├── removePlaceGunItem(index) / reorderPlaceGunItems(from, to)       │
│  ├── setPlaceGunPaused(paused)                                        │
│  ├── _consumePlaceGunItem() → PlaceGunItem | null                     │
│  ├── _syncPlaceGunController()                                        │
│  └── placeGunChange 이벤트 발송                                       │
│                                                                      │
│  PlaceGunController (클릭 배치 전용)                                   │
│  ├── attach() / detach() (커서 변경만)                                │
│  ├── handleFrameMouseDown(frame, event) [frame에서 호출]                    │
│  ├── _findTargetInFrame(frame, item)                                      │
│  ├── _injectItem(item, target)                                        │
│  └── _applyCursor(active)                                             │
│                                                                      │
│  LayoutFrameElement                                                      │
│  ├── _onPlaceGunMouseDown (mousedown 리스너)                           │
│  └── placeGunActive 시 EditManager.handlePlaceGunMouseDown 위임        │
└─────────────────────────────────────────────────────────────────────┘
```

### 1.2 사전 조건

- `<x-layout-page>` 요소가 DOM에 없으면 클릭 배치가 동작하지 않는다 (no-op).

---

## 2. API

### 2.1 장전 / 비우기

```typescript
const manager = layoutDocEl.editManager;

// 장전
manager.loadPlaceGun([
  { contentType: 'text', title: '기사1', sourceId: 'a1', content: '내용...' },
  { contentType: 'image', title: '사진1', sourceId: 'i1', content: '/img/1.png' },
]);

// 전체 비우기
manager.unloadPlaceGun();
```

| 메서드 | 설명 |
|--------|------|
| `loadPlaceGun(items)` | 항목들을 장전. 기존 항목은 모두 교체. `placeGunPaused`도 `false`로 리셋. 빈 배열이면 `unloadPlaceGun()`과 동일. |
| `unloadPlaceGun()` | 모든 항목 비우기 + 일시정지 해제 + 컨트롤러 제거. |

### 2.2 상태 조회

```typescript
manager.placeGunItems;    // PlaceGunItem[] (얕은 복사)
manager.placeGunPaused;   // boolean
manager.placeGunActive;   // boolean (items.length > 0 && !paused)
```

### 2.3 항목 조작

```typescript
// 개별 삭제
manager.removePlaceGunItem(0);

// 순서 변경 (3번째 → 맨 위)
manager.reorderPlaceGunItems(2, 0);
```

| 메서드 | 설명 |
|--------|------|
| `removePlaceGunItem(index)` | 지정 인덱스 항목 삭제. 컨트롤러가 자동 동기화됨. |
| `reorderPlaceGunItems(from, to)` | `from` 인덱스 항목을 `to` 인덱스로 이동. 맨 위(0) = 다음 쏠 항목. |

### 2.4 일시정지

```typescript
manager.setPlaceGunPaused(true);   // 일시정지 — 커서 복원, 클릭 무시
manager.setPlaceGunPaused(false);  // 재개 — 커서 copy, 클릭 배치 활성
```

### 2.5 항목 소비 (내부)

`_consumePlaceGunItem()`은 `PlaceGunController`가 클릭 배치를 완료한 후 호출한다. 맨 위 항목을 제거하고 반환하며, 리스트가 비면 컨트롤러가 자동 비활성화된다.

---

## 3. 타입 정의

### 3.1 `PlaceGunContentType`

```typescript
export type PlaceGunContentType = 'text' | 'image' | 'element' | 'style' | 'story';
```

### 3.2 `PlaceGunSubType`

```typescript
export type PlaceGunSubType = 'article' | 'image' | 'ad' | 'element' | 'style' | 'toc' | 'index';
```

이미지/광고의 URL 패턴을 결정한다.

### 3.3 `ArticleContent` / `ImageContent`

```typescript
export type ArticleContent = {
  uid: string;   // 기사 고유 식별자
  title: string; // 기사 제목
  body: string;   // 기사 본문 텍스트
  byline: string; // 기자명(검별). 빈 문자열일 수 있다. 주입 시 본문 맨 뒤에 `\t{byline}`으로 결합되어 주입된다.
};

export type ImageContent = {
  uid: string;      // 이미지/광고 고유 식별자
  caption: string;   // 이미지/광고 설명 (캡션)
  url: string;       // 이미지/광고 접근 URL
  width: number;     // 원본 이미지 너비 (픽셀). 주입 시 ImageData.originalWidth로 전달
  height: number;    // 원본 이미지 높이 (픽셀). 주입 시 ImageData.originalHeight로 전달
  dpi: number;       // 이미지 해상도 (DPI). 주입 시 ImageData.dpi로 전달
};
```

`contentType === 'text'`인 항목의 `content`는 `ArticleContent`, `contentType === 'image'`인 항목의 `content`는 `ImageContent`, `contentType === 'element'`인 항목의 `content`는 `ElementPatternContent`, `contentType === 'style'`인 항목의 `content`는 `StylePatternContent`, `contentType === 'story'`인 항목의 `content`는 `StoryPlaceContent`(`{ role: 'toc', tocStyleId } | { role: 'index', options }`)이다.

### 3.4 `PlaceGunItem`

```typescript
export type PlaceGunItem = {
  contentType: PlaceGunContentType;
  subType: PlaceGunSubType;
  title: string;
  sourceId: string;
  content: ArticleContent | ImageContent;
};
```

| 필드 | 타입 | 설명 |
|------|------|------|
| `contentType` | `'text' \| 'image' \| 'element' \| 'style' \| 'story'` | 컨텐츠 종류 (배치 매칭용) |
| `subType` | `'article' \| 'image' \| 'ad' \| 'element' \| 'style' \| 'toc'` | 세부 종류 |
| `title` | `string` | 패널 표시용 제목 |
| `sourceId` | `string` | 원본 컨텐츠 고유 식별자 |
| `content` | `ArticleContent \| ImageContent \| ElementPatternContent \| StylePatternContent \| StoryPlaceContent` | 본문 데이터 객체 |

### 3.5 `PlaceGunChangeEventDetail`

```typescript
export type PlaceGunChangeEventDetail = {
  items: PlaceGunItem[];
  paused: boolean;
};
```

`placeGunChange` 이벤트 payload. 상세는 `EDITING_EVENTS.md` 참조.

---

## 4. 클릭 배치 흐름

### 4.1 Place Gun 생명 주기

```
┌─────────────────────────────────────────────────────────────┐
│                    Place Gun 생명 주기                        │
├─────────────────────────────────────────────────────────────┤
│                                                             │
│  ① 항목 장전                                                 │
│     │                                                        │
│     ├── EditManager.loadPlaceGun(items)                     │
│     ├── _placeGunItems = items, _placeGunPaused = false      │
│     ├── _syncPlaceGunController()                           │
│     │   ├── placeGunActive === true?                         │
│     │   │   ├── yes → PlaceGunController 생성/재사용, attach() │
│     │   │   └── no → (빈 리스트면 컨트롤러 detach)             │
│     └── _dispatchPlaceGunChange() → placeGunChange 이벤트    │
│                                                             │
│  ② 커서 변경                                                  │
│     ├── attach() 시 document 커서를 'copy'로 변경           │
│     └── detach() 시 커서 복원                                │
│                                                             │
│  ③ 문서 클릭 (frame mousedown)                                   │
│     │                                                        │
│     ├── LayoutFrameElement._onPlaceGunMouseDown                │
│     │   (frame 자체의 mousedown 이벤트)                        │
│     ├── placeGunActive 가드 → 비활성이면 무시                │
│     ├── EditManager.handlePlaceGunMouseDown(frame, event)      │
│     │   → PlaceGunController.handleFrameMouseDown(frame, event)  │
│     ├── _findTargetInFrame(frame, nextItem)                      │
│     │   → frame.contentType === 항목 contentType 매칭         │
│     │   → 매칭 없으면 return (항목 소비 안 함, no-op)        │
│     ├── event.preventDefault() + stopPropagation()          │
│     ├── manager._consumePlaceGunItem()                      │
│     │   → 맨 위 항목 제거 + placeGunChange 디스패치          │
│     ├── _injectItem(item, target)                           │
│     │   ├── text → textFrame.content = item.content.body      │
│     │   │        + EditManager.notifyTextChange(textFrame)    │
│     │   ├── image → image.url = subType별 URL               │
│     │   │        + frame.contentUid = uid → framePropertyChange  │
│     │   ├── element → container.appendChild(newFrame)          │
│     │   │        + EditManager._dispatchLayoutAdd            │
│     │   └── style → textFrame.data = {...}                   │
│     │            + EditManager.notifyTextChange(textFrame)   │
│     └── manager._suppressLayoutClick()                      │
│         → 후속 클릭 이벤트가 선택을 해제하지 않도록 방지      │
│                                                             │
│  ④ 항목 모두 소진                                             │
│     ├── _consumePlaceGunItem() 후 items.length === 0         │
│     ├── _syncPlaceGunController() → detach() + 커서 복원    │
│     └── placeGunChange 이벤트                                │
│                                                             │
└─────────────────────────────────────────────────────────────┘
```

### 4.2 매칭 요소 찾기

`LayoutFrameElement`의 `mousedown` 이벤트 핸들러(`_onPlaceGunMouseDown`)가 `placeGunActive`일 때 `EditManager.handlePlaceGunMouseDown`을 호출한다. frame 자체의 이벤트이므로 `event.target`이 shadow DOM 내부 요소여도 `this`(frame)가 항상 정확하다.

`_findTargetInFrame(frame, item)`은 frame의 `contentType`과 항목의 contentType을 매칭한다.

| 항목 contentType | frame contentType | 매칭 대상 자식 요소 |
|------------------|-----------------|---------------------|
| `'text'` | `'text-frame'` | `LayoutTextFrameElement` |
| `'image'` | `'image'` | `LayoutImageElement` |

**매칭되지 않는 경우**:
- frame가 lock되어 있음 → 건너뜀
- frame의 `contentType`이 `null`(빈 frame) 또는 항목 contentType과 불일치 → 건너뜀
- 이벤트 경로에 frame가 없음 → `null` 반환 (no-op)

### 4.3 기사(text) 데이터 주입

기사 항목(`contentType === 'text'`)은 클릭한 frame의 역할에 따라 3가지 케이스로 분기한다. 아래 표에서 `article.body`는 byline이 존재하면 본문 맨 뒤에 `\t{byline}`을 결합한 텍스트를 의미한다.

#### 케이스 1: 조상에 `group-article` frame가 있는 경우

클릭한 frame의 조상 중 `role === 'group-article'`인 frame가 있으면, 그 group-article 내에서 title/body frame를 찾아 각각 주입한다.

| 대상 frame (role) | 주입 내용 | contentUid |
|-----------------|----------|-----------|
| group-article 내 `role === 'title'` frame의 textFrame | `article.title` | 기사 UID |
| group-article 내 `role === 'body'` frame의 textFrame | `article.body` | 기사 UID |

추가로 group-article frame의 `groupMember` 배열에 기사 UID를 추가한다.

#### 케이스 2: 클릭한 frame의 role이 `title`/`body`인 경우

group-article 하위가 아니지만 frame 자체의 role이 `title`/`body`이면 그에 맞는 내용을 주입한다.

| frame role | 주입 내용 | contentUid |
|----------|----------|-----------|
| `title` | `article.title` | 기사 UID |
| `body` | `article.body` | 기사 UID |

#### 케이스 3: 그 외

frame의 textFrame에 `article.body`를 주입하고, frame의 `contentUid`에 기사 UID를 저장한다.

#### 주입 공통 동작

`textFrame.data` setter로 content를 설정하고, model이 있으면 `model.textContent`를 직접 갱신한 후 `markStructureChangedAndRender()`로 재렌더링한다. `model.textContent`를 직접 설정하는 이유: `textFrame.data` setter는 `_sourceContent`만 설정하고 `layout()`을 호출하지만, model이 이미 존재하면 `_layoutStructure()`가 `model.textContent`(이전 텍스트)를 사용하고 `_sourceContent`를 무시한다.

부모 frame의 `requestRerenderAffectedTextFrames()`로 오버랩된 다른 textFrame를 갱신한다. `notifyTextChange()`로 `textChange` 이벤트가 발생하므로 호스트는 `pageData` 동기화와 undo/redo 히스토리 push를 수행할 수 있다. `frame.contentUid` 설정 시 `framePropertyChange` 이벤트도 발생한다.

### 4.4 이미지/광고(image) 데이터 주입

이미지/광고 항목(`contentType === 'image'`)은 클릭한 frame의 역할에 따라 3가지 케이스로 분기한다. `ImageContent`의 `url`/`width`/`height`/`dpi` 필드를 사용해 이미지 요소에 데이터를 주입한다.

#### 케이스 1: 조상에 `group-image` frame가 있는 경우

클릭한 frame의 조상 중 `role === 'group-image'`인 frame가 있으면, 그 group-image 내에서 image/caption frame를 찾아 각각 주입한다.

| 대상 frame (role) | 주입 내용 | contentUid |
|-----------------|----------|-----------|
| group-image 내 `role === 'image'` frame의 image 요소 | `_applyImageToElement(image, imageFrame)` (url, originalWidth, originalHeight, dpi, objectFit='cover') | UID |
| group-image 내 `role === 'caption'` frame의 textFrame | `image.caption` | UID |

추가로 group-image frame의 `groupMember` 배열에 UID를 추가한다.

#### 케이스 2: 클릭한 frame의 role이 `image` 또는 `caption`인 경우

group-image 하위가 아니지만 frame 자체의 role이 `image`/`caption`이면 그에 맞는 내용을 주입한다.

| frame role | 주입 대상 | 주입 내용 | contentUid |
|----------|----------|----------|-----------|
| `image` | image 요소 | `_applyImageToElement(image, frame)` | UID |
| `caption` | textFrame 요소 | `image.caption` | UID |

#### 케이스 3: 그 외

frame 내의 image 요소가 있으면 `_applyImageToElement`로 이미지 데이터를 주입하고, textFrame 요소가 있으면 `image.caption`을 주입한다. frame의 `contentUid`에 UID를 저장한다.

#### 주입 공통 동작

이미지 주입은 `_applyImageToElement(imageEl, image, frame)` 헬퍼를 사용한다. 이 헬퍼는 `imageEl.data`를 `{ ...data, dpi, url, originalWidth, originalHeight, objectFit: 'cover' }`로 갱신한다 — 단순히 `url` setter만 호출하는 것이 아니라 원본 이미지 픽셀 크기(`originalWidth`/`originalHeight`)와 `dpi`, `objectFit: 'cover'`를 함께 설정하여 엔진(`ImageEngine.displayRect`)이 자동으로 크롭 영역을 계산하도록 한다. 이후 `void imageEl.render()`로 렌더링을 트리거한다.

textFrame 주입은 `_injectText` 헬퍼를 사용한다. 부모 frame의 `requestRerenderAffectedTextFrames()`로 오버랩된 다른 textFrame를 갱신한다. 이미지 주입(`_applyImageToElement`) 자체는 EditManager 이벤트를 발생시키지 않지만, 호출부에서 `frame.contentUid = uid`를 설정해 `framePropertyChange` 이벤트가 발생하므로 호스트는 `pageData` 동기화와 undo/redo 히스토리 push를 수행할 수 있다.

### 4.5 요소 패턴(element) 주입

요소 패턴 항목(`contentType === 'element'`)은 클릭한 frame의 부모 컨테이너에 새 frame를 생성하여 주입한다. `ElementPatternContent`의 `frameData`와 `position`을 사용한다.

주입 완료 후 `EditManager._dispatchLayoutAdd({ element, container, source: 'insert' })`로 `layoutAdd` 이벤트를 발생시킨다. 호스트(예: `LayoutEditor`)는 이 이벤트를 구독하여 `pageData` 동기화와 undo/redo 히스토리 push를 수행한다.

#### 컨테이너 찾기: `_findPatternContainer`

`_findPatternContainer(clientX, clientY, position, patternWidth, patternHeight)`는 클릭 위치에서 요소 패턴을 주입할 컨테이너를 찾는다. `elementsFromPoint`로 클릭 위치의 요소 목록을 가져와, frame-only 컨테이너(비-frame 자식이 없는 frame) 또는 `<x-layout-td>` 셀을 찾는다. 찾지 못하면 document로 폴백한다. `editableRootId`가 설정된 경우 root frame 내부의 컨테이너만 허용한다.

| 컨테이너 | static 모드 | absolute 모드 |
|----------|-------------|---------------|
| `<x-layout-td>` | `items.length === 0`일 때만 허용, 패턴이 TD 그리드(1컬럼) 안에 들어와야 함 | 제한 없이 허용 |
| `<x-layout-frame>` | 비-frame 자식이 없어야 하며, 패턴이 frame 그리드 안에 들어와야 함 | 비-frame 자식이 없어야 함 |

**static 모드 그리드 containment 검증**: `position === 'static'`일 때는 추가로, 클릭 좌표 + 패턴 크기(`patternWidth` 컬럼 스팬, `patternHeight` 라인 수)로 계산한 요소 영역이 후보 컨테이너의 컬럼/라인 그리드 안에 완전히 들어오는지 `staticGridContains()`로 검증한다. 요소가 후보 컨테이너의 컬럼 수나 라인 수를 초과하면 더 바깥 컨테이너로 폴백한다. 이는 InsertController의 static 모드 containment 검증과 동일한 로직이며, absolute 모드의 네 꼭짓점 containment와 대응된다.

**TD 내 static 패턴 주입**: 컨테이너가 `<x-layout-td>`이고 `position === 'static'`이면, 최종 `frameData.left = 0`, `frameData.top = 0`, `frameData.width = 1`, `frameData.height = 1`로 설정되어 셀 전체를 채운다. absolute 모드로는 지정된 `frameData.left`/`frameData.top`(mm)과 원래 크기로 주입된다.

#### element 패턴 미리보기 (preview)

Place Gun이 활성 상태이고 다음으로 쏠 항목의 `contentType === 'element'`일 때, 마우스 커서를 따라 점선 프레임 미리보기가 표시된다. Insert 모드의 미리보기와 동일한 스타일(`2px dashed #1a73e8`, `rgba(26, 115, 232, 0.1)` 배경, `Z_INDEX_INSERT_PREVIEW`)을 사용한다.

- **mousemove**: `PlaceGunController._onMouseMove`가 마우스 위치에서 배치될 컨테이너(`_findPatternContainer`)와 좌표를 계산하여 preview 프레임의 화면 위치/크기를 갱신한다. 동시에 `_updateHighlight`로 배치될 부모 컨테이너에 `reparent-target` 속성(주황색 `#ff9800` 2px 테두리)을 설정하여 시각적으로 표시한다. 이전 하이라이트 대상과 다르면 이전 속성을 제거하고 새 컨테이너에 설정한다.
- **absolute 패턴**: 마우스 위치를 root 요소 기준 mm 좌표로 변환 → 점선 프레임 좌상단을 마우스 위치로, 크기는 `frameData.width`/`height`(mm)를 `manager.docEl.ppm × scale`로 화면 px 변환.
- **static 패턴**: root 요소의 컬럼/라인 그리드에 스냅. `columnCoords[startCol].x1` ~ `columnCoords[endCol].x2`로 스냅된 x범위, `줄 수 × lineHeight`로 높이를 화면 px로 변환. 컬럼 span은 `frameData.width`(컬럼 개수)를 사용하며 컨테이너의 컬럼 수를 초과하지 않도록 클램핑. 라인 상한은 `containerLineCount - frameData.height`로 클램핑하여 preview가 root 하단을 넘지 않도록 함.
- **root 요소 기준**: preview는 `editableRootId`가 지정한 프레임(없으면 document)의 그리드에 스냅한다. 특정 프레임 기준이 아니므로 마우스가 프레임 경계를 넘어도 자유롭게 따라간다.
- **표시 조건**: `placeGunActive === true` && 다음 항목 `contentType === 'element'` && 마우스 커서가 `<x-layout-page>` 영역 내 && `_findPatternContainer`가 컨테이너를 반환. 항목이 없거나 element가 아니거나 커서가 문서 밖이거나 컨테이너를 찾지 못하면 preview 및 하이라이트 제거.
- **제거 시점**: `detach()`(Place Gun 비활성화), `handleFrameMouseDown`/`handleDocumentMouseDown` 배치 직전, mousemove에서 조건 불만족 시. preview 제거와 하이라이트 제거는 항상 함께 수행된다.

#### absolute 패턴

클릭한 위치를 부모 컨테이너 기준 mm 좌표로 변환하여 `frameData.left`/`frameData.top`으로 설정한다. `manager.docEl.ppm`으로 픽셀→mm 변환을 수행한다.

#### static 패턴

클릭한 위치에서 컬럼 인덱스와 줄 수를 계산한다. 부모의 `GridCalculatorEngine`에서 `columnCoords`와 `lineHeight`를 가져와:
1. 클릭 x 좌표가 어느 컬럼에 속하는지 인덱스(`left`) 계산
2. 클릭 y 좌표가 컬럼 상단에서 몇 줄째인지(`top`) 계산: `Math.round((y - columnY1) / lineHeight)`

계산된 `left`/`top`으로 `frameData`를 갱신하여 새 frame를 생성한다.

### 4.6 스타일 패턴(style) 주입

스타일 패턴 항목(`contentType === 'style'`)은 클릭한 frame 내의 첫 번째 textFrame를 찾아 `StylePatternContent`의 `textStyle`/`paragraphStyle`을 기존 스타일에 덮어쓴다. `textFrame.data` setter로 갱신 후 `markStructureChangedAndRender()`로 재렌더링한다. 이후 `EditManager.notifyTextChange(textFrame)`로 `textChange` 이벤트를 발생시켜 호스트가 `pageData` 동기화와 undo/redo 히스토리 push를 수행하도록 한다.

### 4.7 파생 스토리(목차·색인) 배치

파생 스토리 항목(`contentType === 'story'`)은 `subType: 'toc'`(목차) 또는 `'index'`(색인)이며 **배치 커밋 시점에** 콘텐츠를 (재)생성한다.

- **목차**: `StoryPlaceContent`의 `tocStyleId`가 가리키는 TOC 스타일로 생성한다. `EditManager.generateToc`/`saveTocStyleAndGenerateToc`의 `placement: "place-gun"`이 배치 대상 프레임 없이 호출될 때 장전되며, 항목 `title`은 `목차: {스타일 이름}`이다.
- **색인**: `StoryPlaceContent`의 `options` 스냅샷으로 생성한다. `EditManager.generateIndex(..., { placement: "place-gun" })`가 대상 프레임 없이 호출되고 신규 색인이 필요(`needsIndexPlacement`)할 때 장전되며, 항목 `title`은 `색인: {제목}`이다. `replaceExisting !== false`이고 기존 `role: "index"` 스토리가 있으면 장전하지 않고 제자리 갱신한다.

| 배치 대상 | 계획 모드 | 동작 |
|-----------|----------|------|
| 페이지 빈 영역 클릭 | `story` | 클릭점(`_screenToContainerMm`)에서 페이지 여백까지 이어지는 frame을 생성하고 파생 스토리를 연결한다. 클릭점은 최소 크기(`AUTO_STORY_FRAME_MIN_SIZE_MM`)가 들어가도록 클램프된다. |
| 비어 있고 스토리 미할당인 textFrame 클릭 | `story-bind` | 그 textFrame에 파생 스토리를 연결한다. 내용이 있거나 다른 스토리에 할당된 textFrame, 잠긴 frame은 `unsupported-target`이다. |

- 배치는 `EditManager._placeTocStory`/`_placeIndexStory`가 **1 커밋(1 Undo)**으로 수행한다. 목차 스타일이 존재하지 않으면 커밋하지 않고 `placed: false`를 반환한다.
- `replaceExisting === true`이고 같은 파생 스토리가 이미 배치되어 있으면 새 배치 대신 제자리 갱신한다. `story-bind`는 이 경우 거부된다.
- Headless `placeGunItem(pageId, storyItem)`은 클릭점이 없으므로 페이지 여백 기본 rect(`_ensureStoryHasTextFrame`와 같은 `buildAutoStoryFrame`)로 배치한다.
- `story` 항목은 element 패턴과 같은 클릭 경로를 공유하지만 드래그 크기 지정과 미리보기는 지원하지 않는다(클릭만).

---

## 5. 커서 변경

Place Gun이 활성 상태면 이 컨트롤러가 속한 `EditManager`가 관리하는 `<x-layout-page>` 요소의 `style.cursor`가 `'copy'`로 설정된다. 비활성(비었거나 일시정지)이면 빈 문자열로 복원된다.

`PlaceGunController`는 per-document `EditManager`에 귀속되므로, 다른 문서 요소의 커서는 변경하지 않는다 — 다른 문서는 자신의 `EditManager`/`PlaceGunController` 인스턴스가 독립적으로 커서를 관리한다.

---

## 6. 이벤트

`placeGunChange` 이벤트 명세는 `EDITING_EVENTS.md`를 참조한다.

---

## 7. 핵심 파일

| 파일 | 역할 |
|------|------|
| `src/edit/edit-manager.ts` | `EditManager`: Place Gun 상태(`_placeGunItems`, `_placeGunPaused`), 공개 API(`loadPlaceGun`, `unloadPlaceGun`, `removePlaceGunItem`, `reorderPlaceGunItems`, `setPlaceGunPaused`), headless API(`planPlaceGunItem`, `placeGunItem`, `_resolvePlaceGunTarget`), 파생 스토리 배치 커밋(`_placeTocStory`, `_placeIndexStory`), `_consumePlaceGunItem`, `_syncPlaceGunController`, `_dispatchPlaceGunChange` |
| `src/edit/place-gun-controller.ts` | `PlaceGunController`: headless API(`planItem`/`placeItem`), 계획 헬퍼(`_planArticle`/`_planImageOrAd`/`_planStyle`/`_planElement`/`_planStory`, `_validateContent`, `_frameAvailabilityError`), 계획 기반 주입(`_applyTextPlan`/`_applyImagePlan`/`_applyStyleToTextFrame`, `_addGroupMember`, `_applyImageToElement`), `handleFrameMouseDown`/`handleDocumentMouseDown` (클릭 경로, `_placeFromDocumentClick` 공유), 위치 패치(`_patchElementItemPosition`), `layoutAdd` 발행(`_dispatchLayoutAddForCreated`), 커서 변경, element 패턴 미리보기(`_onMouseMove`/`_createPreview`/`_updatePreview`/`_removePreview`) |
| `src/components/layout/frame.element.ts` | `LayoutFrameElement`: `_onPlaceGunMouseDown` mousedown 리스너, `placeGunActive` 시 `EditManager.handlePlaceGunMouseDown` 위임 |
| `src/types/edit/place-gun.type.ts` | `PlaceGunContentType`, `PlaceGunItem`, `PlaceGunChangeEventDetail` 타입 정의 |

---

## 8. 주의사항

- **드래그 아님**: Place Gun은 단일 클릭으로 배치한다. 드래그(영역 그리기)는 `InsertController`의 역할이다.
- **새 요소 생성 안 함**: 클릭 위치에 매칭되는 기존 textFrame/image 요소가 있으면 그 요소에 데이터를 주입한다. 매칭되는 요소가 없으면 항목을 소비하지 않고 no-op로 종료한다. 새 프레임/요소를 생성하지 않는다 (element·story 항목은 새 frame을 생성하므로 제외).
- **매칭 규칙**: text 항목은 `contentType === 'text-frame'`인 frame의 textFrame 자식에만 매칭되고, image 항목은 `contentType === 'image'`인 frame의 image 자식에만 매칭된다. 빈 frame(`contentType === null`)에는 매칭되지 않는다.
- **항목 소비는 매칭 시에만**: 매칭되는 요소를 찾은 후에만 `_consumePlaceGunItem()`이 호출된다. 매칭 실패 시 항목은 리스트에 그대로 남는다.
- **컨트롤러 자동 관리**: `loadPlaceGun`/`unloadPlaceGun`/`setPlaceGunPaused`가 자동으로 `PlaceGunController`를 attach/detach한다. 직접 `attach()`/`detach()`를 호출할 필요가 없다.
- **클릭 억제**: 배치 후 `manager._suppressLayoutClick()`을 호출하여 후속 클릭이 빈 공간 클릭으로 처리되어 선택이 해제되는 것을 방지한다.
- **element 패턴 미리보기**: Place Gun 활성 상태에서 다음 항목이 `contentType === 'element'`일 때만 마우스 커서를 따라 점선 프레임가 표시된다. text/image/style/story 항목일 때는 preview가 표시되지 않는다. 일시정지(`placeGunPaused === true`) 시에는 `placeGunActive === false`가 되어 preview도 제거된다.

---

## 9. Headless 배치 API

마우스 이벤트 없이 **프레임/페이지 id + `PlaceGunItem`** 만으로 배치 계획을 계산하고 실행한다. 공개 진입점은 `EditManager`의 `planPlaceGunItem`/`placeGunItem`이고, resolve된 대상 요소를 직접 다루는 하위 API는 `PlaceGunController`의 `planItem`/`placeItem`이다. 클릭 경로(`handleFrameMouseDown`/`handleDocumentMouseDown`)도 내부적으로 같은 API를 경유하므로 role 판정·clamp·주입 동작은 클릭 배치와 동일하다.

기존 클릭 배치는 마우스 이벤트에 결합되어 있어 외부 에이전트가 role 규칙을 복제해야 했고 사전 검증이 불가능했다. 이 API는 배치를 **계획(plan, 문서 무변경)** 과 **실행(place)** 으로 분리하고, 컨텐츠 6타입(article/image/ad/element/style/toc)을 모두 지원한다. 클릭 경로는 대상 탐색·좌표 계산만 소유하고, role/컨테이너 판정·clamp·주입은 엔진 API가 단일 소스로 수행한다.

**범위 밖**: MCP 도구(Phase B, `docs/layout-agent-mcp.md` §4.2), Place Gun 큐 관리 API 변경, 광고 Pane·패턴 UI.

### 9.1 시그니처

| 메서드 | 시그니처 | 목적 |
|--------|----------|------|
| `EditManager.planPlaceGunItem` | `planPlaceGunItem(targetId: string, item: PlaceGunItem): PlaceGunContentPlan` | `targetId`를 문서에서 resolve한 뒤 배치 계획을 계산한다. 문서를 변경하지 않는다. |
| `EditManager.placeGunItem` | `placeGunItem(targetId: string, item: PlaceGunItem, options?: { pointMm?: { x: number; y: number } }): PlaceGunPlaceResult` | `targetId`에 계획대로 즉시 주입/생성하고 결과를 반환한다. 큐·커서·Place Gun 이벤트는 건드리지 않는다. `story` 항목에 `options.pointMm`(페이지 mm 좌표)을 주면 클릭 경로와 같은 클릭점 rect로 배치한다. |
| `PlaceGunController.planItem` | `planItem(target: PlaceGunTargetElement, item: PlaceGunItem): PlaceGunContentPlan` | 이미 resolve된 대상 요소로 계획을 계산한다. 테이블 셀이나 클릭 경로가 사용한다. |
| `PlaceGunController.placeItem` | `placeItem(target: PlaceGunTargetElement, item: PlaceGunItem, options?: { pointMm?: { x: number; y: number } }): PlaceGunPlaceResult` | 이미 resolve된 대상 요소에 실제 주입/생성을 수행한다. |

```ts
type PlaceGunTargetElement =
  | LayoutFrameElement
  | LayoutPageElement
  | LayoutTableCellElement;
```

- 공개 API(`planPlaceGunItem`/`placeGunItem`)의 `targetId`는 문서 내 `x-layout-frame` 또는 `x-layout-page`의 `id`다. **테이블 셀은 id가 없어 공개 API 대상이 아니다**. 클릭 경로가 `PlaceGunController`에 요소를 직접 전달할 때만 대상이 된다.
- `planPlaceGunItem`/`placeGunItem`은 내부 `_placeGunController`가 없으면 `PlaceGunController`를 지연 생성하지만 **`attach()`는 호출하지 않는다**. 커서 변경도, mousemove 리스너 설치도 일어나지 않는다.

### 9.2 target × contentType 유효 조합

| item contentType | `LayoutFrameElement` | `LayoutPageElement` | `LayoutTableCellElement` |
|------------------|----------------------|---------------------|---------------------------|
| `text` (article) | O, role 3-case 주입 | X, `unsupported-target` | X, `unsupported-target` |
| `image` (image/ad) | O, role 3-case 주입 | X, `unsupported-target` | X, `unsupported-target` |
| `element` (패턴) | O, frame을 컨테이너로 사용 | O, 컨테이너로 프레임 생성 | O, 컨테이너로 프레임 생성 |
| `style` | O, textFrame 스타일 주입 | X, `unsupported-target` | X, `unsupported-target` |
| `story` (toc/index) | O, 빈·미할당 textFrame에 바인딩(`story-bind`) | O, 클릭 점에 새 프레임 생성(`story`) | X, `unsupported-target` |

- `text`/`image`/`style`은 대상이 `LayoutFrameElement`여야 한다. 페이지나 셀에 호출하면 `ok: false, reason: 'unsupported-target'`이 된다.
- `element`는 frame/page/table cell 모두 컨테이너가 될 수 있다. frame 대상일 때만 `lock`/`visible` 검사가 적용된다.
- `element`의 frame 컨테이너는 **비어 있거나 frame 자식만 가진 프레임**이어야 한다. `text-frame`/`image`/`table` 자식을 가진 프레임은 `unsupported-target`이다 (클릭 경로 `_findPatternContainer`와 동일 가드). `static` 패턴은 내용이 있는 테이블 셀에도 주입할 수 없다.
- 테이블 셀 대상은 `PlaceGunController.planItem`/`placeItem`에 요소를 직접 넘겨야 한다.

### 9.3 위치 결정 출처 (`element` 패턴)

`element` 패턴의 위치는 **item content에서 온다**. 엔진은 위치를 새로 계산하지 않고 컨테이너에 맞게 clamp만 한다.

| 경로 | 위치 원천 | `position: 'static'` | `position: 'absolute'` |
|------|-----------|----------------------|------------------------|
| 클릭 경로 | `_patchElementItemPosition`가 item **복제본**을 패치 (큐 원본 불변) | `_screenToContainerMm` → `_mmToStatic`로 컬럼 인덱스/줄 수에 스냅 | `_screenToContainerMm`가 계산한 mm 값 그대로 |
| Headless | item content의 `ElementPatternContent.frameData.left`/`top` | 저장된 그리드 값 그대로 | 저장된 mm 값 그대로 |
| 엔진 (`_planElement`) | 위 값을 컨테이너에 맞춰 clamp만 | `clampStaticToContainer` | `clampAbsoluteToContainer` |

- 테이블 셀 컨테이너: `static`은 기존 동작대로 `{ left: 0, top: 0, width: 1, height: 1 }`로 셀을 채운다. `absolute`는 **저장된 mm 좌표/크기를 유지한 채 셀 모델로 clamp**된다 (1×1로 축소되지 않는다).
- 안전 가드: `element`의 frame 컨테이너가 비-frame 자식(`text-frame`/`image`/`table`)을 가지면 `unsupported-target`, `static` 패턴의 셀에 내용이 있으면 `unsupported-target`이다. 좌표 clamp보다 가드가 먼저 적용된다.
- 클릭 경로는 원본 큐 항목을 수정하지 않는다. 따라서 headless 호출자는 패턴 저장 위치를 그대로 재사용할 수 있고, 같은 항목을 여러 번 배치해도 첫 배치 위치가 오염되지 않는다.

### 9.4 책임 분리

| 주체 | 책임 |
|------|------|
| **UI (클릭 경로)** | 컨테이너 탐색(`_findPatternContainer`), 클릭 → 컨테이너 로컬 좌표 변환(`_screenToContainerMm`/`_mmToStatic`), item 위치 패치(`_patchElementItemPosition`), 큐 소비(`_consumePlaceGunItem`), 커서 변경, `placeGunBefore`/`placeGunAfter` 발행, `layoutAdd` 발행(`_dispatchLayoutAddForCreated`), 클릭 억제(`_suppressLayoutClick`) |
| **Engine API** | id → 요소 resolve(`_resolvePlaceGunTarget`, 독립 페이지 호스트는 자기 id 포함), content 형태 검증(`_validateContent`), role/컨테이너 판정·잠금/숨김 필터(`planItem` 3-case), clamp(`_planElement`), 계획 소비 주입/생성(`placeItem` → `_applyTextPlan`/`_applyImagePlan`/`_applyStyleToTextFrame`) |

### 9.5 실패 사유 (`PlaceGunPlanFailureReason`)

`planItem`/`planPlaceGunItem`은 실패를 throw하지 않고 `{ ok: false, reason, message }`로 반환한다.

| reason | 의미 |
|--------|------|
| `'unsupported-content'` | `contentType`이 `text`/`image`/`element`/`style`/`story`이 아니거나, content 형태가 계약과 다르다 (예: `frameData` 없는 element, `body` 없는 article, 비어 있는 `tocStyleId`를 가진 story). JS/MCP 입력 방어. |
| `'unsupported-target'` | resolve된 요소가 contentType 요구와 맞지 않는다 (예: 페이지에 `text` 주입, 비-frame 자식 프레임에 `element` 생성, 내용 있는 static 셀, 내용이 있거나 스토리에 할당된 textFrame에 `story` 바인딩). |
| `'unknown-target'` | `targetId` resolve에 실패했다. **`EditManager.planPlaceGunItem` 경로에서만 발생**한다 (컨트롤러는 요소를 직접 받는다). |
| `'no-content-element'` | 대상 안에 주입 가능한 textFrame/image 요소가 없다. group 모드에서 주입 가능한 role이 하나도 없을 때도 이 사유다. |
| `'locked'` | 대상 frame, group 프레임, 또는 **조상 frame 체인** 중 하나의 `lock === true`다. group 자손이 잠겨 있으면 그 role은 대상에서 제외되고 `missingRoles`에 남는다. |
| `'hidden'` | 대상 frame, group 프레임, 또는 **조상 frame 체인** 중 하나의 `visible === false`다. group 자손이 숨겨져 있으면 `locked`와 동일하게 제외된다. |

`EditManager.placeGunItem`은 resolve 실패 시 사유 대신 `{ placed: false, mode: 'unsupported', ... }`를 반환한다. `placeItem`도 계획 실패 또는 주입 실패 시 `placed: false, mode: 'unsupported'`를 반환하며, 이때 문서는 변경되지 않는다.

### 9.6 예제

#### plan → role 엄격성 검사 → place

```ts
const manager = layoutDocEl.editManager;

const articleItem: PlaceGunItem = {
  contentType: 'text',
  subType: 'article',
  title: '기사 제목',
  sourceId: 'article-123',
  content: {
    uid: 'article-123',
    title: '기사 제목',
    body: '오늘의 뉴스 본문...',
    byline: '홍길동 기자',
  },
};

const plan = manager.planPlaceGunItem('frame-body', articleItem);

if (!plan.ok) {
  console.warn(plan.reason, plan.message); // 예: 'no-content-element'
} else if (plan.kind === 'text') {
  // group 모드에서 title/body 중 누락된 role이 있으면 호출자 정책으로 거부
  if (plan.missingRoles.length > 0) {
    console.warn('필수 role 누락:', plan.missingRoles); // 예: ['title']
  } else {
    const result = manager.placeGunItem('frame-body', articleItem);
    if (result.placed) {
      console.log(result.mode);              // 'article-group' | 'article-role' | 'article-fallback'
      console.log(result.affectedFrameIds);  // contentUid가 기록된 frame id 배열
    }
  }
}
```

#### place 단독 호출 (element 패턴)

```ts
const patternItem: PlaceGunItem = {
  contentType: 'element',
  subType: 'element',
  title: '2단 박스',
  sourceId: 'pattern-42',
  content: {
    uid: 'pattern-42',
    frameData: {
      type: 'frame',
      left: 0,
      top: 0,
      width: 2,
      height: 6,
      position: 'static',
    },
    position: 'static',
  },
};

// 페이지 id를 컨테이너로 사용. 저장된 위치를 그대로 쓰고 엔진이 clamp만 한다.
const result = manager.placeGunItem('page-1', patternItem);

if (result.placed) {
  console.log(result.mode);             // 'element'
  console.log(result.createdFrameIds);  // 새로 생성된 frame id 배열
} else {
  console.warn('배치 실패', result.mode); // 'unsupported'
}
```

### 9.7 Headless가 하지 않는 것

`placeItem`/`placeGunItem`은 주입/생성만 수행한다. 아래 UI 상태는 **클릭 경로 소유**이며 headless 호출에서는 일어나지 않는다.

- 큐 소비 없음: `placeGunItems`가 줄지 않고 `placeGunChange`도 발생하지 않는다.
- 커서 변경 없음: `attach()`를 호출하지 않으므로 문서 커서가 `copy`로 바뀌지 않는다.
- `placeGunBefore`/`placeGunAfter` 발행 없음.
- `layoutAdd` 발행 없음: element 패턴으로 프레임을 만들어도 `createdFrameIds`만 반환한다.
- 클릭 억제 없음: `_suppressLayoutClick()`을 호출하지 않는다.

단, 실제 주입 자체는 문서를 변경하므로 주입 경로가 발생시키는 `textChange`, `framePropertyChange` 같은 기존 이벤트는 그대로 발생한다.

**부분 주입**: group 모드(`article-group`, `image-group`)에서 일부 role만 주입 가능하면 가능한 role만 주입하고 `placed: true`와 함께 `missingRoles`에 누락 role을 담아 반환한다 (클릭 동작과 동일). 주입 가능한 role이 하나도 없으면 계획 단계에서 `no-content-element`로 실패한다.

**안전 계약 (headless 전용 보강)**:
- `group-article`/`group-image` 프레임 id를 직접 넘겨도 그룹 모드로 동작한다 (자기 자신을 그룹으로 취급).
- group 자체가 잠김/숨김이면 `locked`/`hidden`, 자손 프레임이 잠김/숨김이면 주입 대상에서 제외된다.
- 잠김/숨김은 **대상과 조상 frame 체인 전체**에 전파된다. 잠긴 컨테이너의 자식을 직접 타깃팅해도 `locked`/`hidden`이다.
- `element`는 빈 프레임 또는 frame-only 프레임에만 생성된다. 텍스트/이미지/표 콘텐츠 프레임은 `unsupported-target`.
- 중첩 프레임(`A→B→text-frame`)은 자손 검색 폴백으로 주입 대상 textFrame/image를 찾는다.
- content 형태가 계약과 다르면 주입 전에 `unsupported-content`로 거부한다 (TypeError 없음).

### 9.8 검증

```bash
npx tsx scripts/verify-place-gun-headless.mjs   # 106항목, dev 서버 없으면 자동 기동 (포트 5231)
```

- 신규 하니스(`examples/place-gun-headless.html`)가 다음을 검증한다:
  - article/image/ad/element/style의 plan·place, group role 부분 주입, `ad-group`/`ad-role` mode 치환
  - element clamp (frame/page/셀 `static` 1×1 vs `absolute` mm 보존), 컨테이너 안전 가드
  - 실패 사유 6종 전부 (`unsupported-content` malformed content 포함)
  - group 자기 타깃, 잠긴 그룹/자손 필터, 조상 frame 체인 lock/visible 전파, 중첩 프레임 탐색, 독립 페이지 호스트 자기 id resolve, id 없는 프레임 `affectedFrameIds` 제외(text/image/style 공통)
  - 큐 미소비, 커서 미변경(`reattachControllers` 무영향 포함), `placeGunBefore`/`placeGunAfter`/`layoutAdd` 미발행
  - 클릭 경로 회귀: article(group/role/fallback), image(group/role/fallback), ad group, style(textStyle+paragraphStyle), 좌표 정확성, document 클릭 실패 시 큐 보존
- 클릭 경로 회귀는 `scripts/verify-edit-manager-introspect.mjs`(25항목)와 `scripts/verify-rotation-edit-v2.mjs`(45항목, V2-10 placegun 실배치 좌표 정합)가 함께 담당한다.
- 2026-11-17 검증 리뷰 반영: 셀 `absolute` 복원, document 클릭 선소비 제거, 독립 페이지 자기 id, 조상 lock/visible 전파, content 형태 검증, plan 소비 주입(단일 소스), `reattachControllers` 가드.
- 선행 하니스 결함 수정: `examples/rotation-edit-v2.html`의 `anchorDelta` import를 이동된 모듈(`src/engine/affine-transform`)로 정정 (45/45).

### 9.9 하위호환성

| 기존 공개 API | 변경 |
|---------------|------|
| `loadPlaceGun`/`unloadPlaceGun`/`placeGunItems`/`placeGunPaused`/`placeGunActive`/`removePlaceGunItem`/`reorderPlaceGunItems`/`setPlaceGunPaused` | 변경 없음 |
| `handlePlaceGunMouseDown`/`handlePlaceGunDocumentMouseDown` | 시그니처 변경 없음. 내부만 `placeItem` 경유 |
| `placeGunChange`/`placeGunBefore`/`placeGunAfter` | 클릭 경로에서 발행 유지. headless `placeItem`은 미발행 |
| `_injectElementPattern` | 삭제. 호출자는 클릭 경로뿐이었고 신규 API로 대체 |
| `_injectArticle`/`_injectIntoGroupArticle`/`_injectImageOrAd`/`_injectIntoGroupImage`/`_injectStylePattern` | 삭제. `placeItem`이 `plan.targets`를 소비하는 단일 경로로 통합 |
| 호스트(layout-ui)의 `addArticleToPlaceGun`/`addImageToPlaceGun` | 변경 없음 |

**의도된 동작 변화**:
- 잠김/숨김은 대상과 **조상 frame 체인 전체**에 전파된다. 잠긴 컨테이너의 자식을 직접 타깃팅해도 `locked`/`hidden`이다 (클릭·headless 공통).
- headless에서 내용 있는 테이블 셀에 `static` element 패턴을 넣으면 `unsupported-target`이다. 클릭 경로는 원래부터 그 셀을 컨테이너로 선택하지 않았고, `absolute`는 종전대로 저장 mm를 유지한다.

### 9.10 설계 결정

| # | 결정 | 근거 |
|---|------|------|
| PG-A1 | headless API를 layout-element에 추가(엔진 무수정 원칙 예외 승인) | role 규칙 이중화 방지, 클릭/headless가 동일 구현 공유 |
| PG-A2 | plan/place 2단계 | 사전 검증으로 부분 주입 방지, 호출자가 role 엄격성/충돌 정책 결정 |
| PG-A3 | 5타입 전부 지원 | 클릭 경로 전체가 이 API를 쓰려면 전 타입 커버 필요 |
| PG-A4 | 공개 API는 프레임 ID 문자열만, 위치값 파라미터 없음 | 클릭 → 타겟 탐색·위치 계산은 UI의 몫. API 표면 최소화 |
| PG-A5 | `placeItem`은 큐 미소비·UI 이벤트 미발행 | headless 호출자는 사람의 큐를 침범하지 않는다. 큐/이벤트는 클릭 경로 책임 |
| PG-A6 | 컨테이너 탐색·좌표 변환은 클릭 경로에 잔류 (`_findPatternContainer`/`_screenToContainerMm`/`_mmToStatic`) | API가 위치 파라미터를 받지 않으므로 UI가 계산해 item content에 패치. 엔진은 clamp만 소유 |
| PG-A7 | `placeItem` 부분 주입 허용은 기존 동작 유지 | 클릭 UX 회귀 방지. 엄격성은 MCP가 `planItem`+requireRole로 부과 |
| PG-A8 | plan targets는 frame 참조를 전달 (contentUid 노출 안 함) | `contentUid`/`groupMember` 판독은 호출자 몫(Phase B 충돌 판정). 엔진은 상태 변경만 소유. group 모드에 `groupFrame` 노출로 groupMember 중복 검사 지원 |
| PG-A9 | 검증은 스크립트 | layout-element에 테스트 러너 없음, `scripts/` 하니스 관례 |
| PG-A10 | element 위치 근원은 item content: 클릭 경로는 복제본 패치, headless는 패턴 저장 위치, 엔진은 clamp만 | 위치 파라미터 제거하면서 클릭 배치 정확성 유지. 큐 원본 불변으로 재배치 보존 |
| PG-A11 | `layoutAdd` 발행은 클릭 경로로 이동 | headless가 UI 이벤트를 발행하지 않도록 책임 분리 유지 |

### 9.11 구현 노트 (설계 대비)

| # | 설계 지침 | 실제 구현 | 영향 |
|---|-----------|-----------|------|
| D-1 | Step 7 스니펫은 `_placeGunController`를 직접 호출 | 컨트롤러가 `null`이면 지연 생성하고 `attach()`는 호출하지 않음 | 큐를 장전하지 않은 상태에서도 headless 호출 가능. 큐·커서·리스너 무영향 |
| D-2 | unknown target `kind`를 `'text'`로 예시 | `item.contentType`으로 `kind` 매핑 | 실패 결과의 `kind`가 실제 항목과 일치 |
| D-3 | `PlaceGunContentPlan`은 `kind: "text" \| "image"` 단일 멤버 | `kind`가 리터럴인 `text`/`image` 별도 멤버 + 공유 `PlaceGunInjectPlanBase` | `plan.kind` 판별(discriminated union)이 정확히 동작. 소비자 필드 구성은 동일 |
| D-4 | `placeItem`이 기존 `_inject*`를 재사용 | `plan.targets`/`plan.target`을 직접 소비하고 `_inject*` 5종 삭제 | 3-case 탐색이 계획 단일 소스로 통합. `affectedFrameIds`도 `plan.targets`에서 산출 |
| D-5 | `_planElement`가 셀 검사를 `absolute`보다 먼저 수행 | `absolute` 우선, 셀 1×1은 `static` 전용 (리팩터링 전 동작 복원) | 셀 `absolute` 패턴 1×1 축소 회귀 제거 |

추가 보강: `_validateContent`(malformed content → `unsupported-content`), 조상 frame 체인 lock/visible 전파, 독립 페이지 호스트 자기 id resolve, `placeGunActive` 가드(`reattachControllers`).

### 9.12 호스트 통합 인계 (Phase B/MCP)

- 공개 표면은 `EditManager.planPlaceGunItem(targetId, item)` / `placeGunItem(targetId, item)`이다. `targetId`는 frame/page id만 해석하고 테이블 셀은 컨트롤러 직접 호출로만 도달한다.
- 사전 검증: `plan.ok === false`의 `reason` 6종과 `missingRoles`로 role 엄격성·충돌 정책을 호출자가 부과한다 (PG-A2/PG-A8). 엄격성이 필요하면 `missingRoles.length === 0`을 요구한다.
- headless 배치는 `textChange`/`framePropertyChange`를 발생시킨다. 호스트 동기화·undo는 이 이벤트를 기준으로 처리한다.
- element 계획의 `rect`는 clamp 완료 값이므로 Phase B는 재계산 없이 충돌 판정에 사용할 수 있다.
- MCP JSON 입력은 TypeScript 타입을 우회하므로 `_validateContent`가 malformed content를 `unsupported-content`로 거부한다. `element`는 빈 프레임/frame-only 프레임에만 생성된다.
- 호스트(예: `LayoutEditor`)를 headless로 대체할 때의 인계 사항:
  - element는 `layoutAdd`를 발행하지 않으므로 호스트가 데이터 동기화·undo 스냅샷을 직접 수행해야 한다.
  - `placeGunBefore`를 구독하는 자동 맞춤(예: `useAiFitLoop`)은 headless에서 트리거되지 않는다.
  - 동일 UID 이미지/광고를 같은 프레임에 재주입하면 `contentUid` setter의 동일값 early-return으로 `framePropertyChange`가 발생하지 않는다 (클릭 경로와 동일).
  - 페이지 가상화(park) 환경에서는 대상 페이지를 먼저 마운트해야 `unknown-target`을 피할 수 있다.
