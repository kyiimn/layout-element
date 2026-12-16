# API Reference — Vanilla JS

이 문서는 `layout-element` 패키지의 **바닐라 JavaScript API**(Custom Element 기반)에 대한
전체 레퍼런스입니다. 모든 측정은 **mm(밀리미터)** 단위이며, 픽셀 변환 비율(`ppm`)은 런타임에
`LayoutPageElement.ppm`(100mm div 측정)을 통해 주입되어 `PageEngine.ppm`으로 전파됩니다.
엔진 계층의 모든 연산은 mm 단위로만 동작하므로 ppm은 브라우저 화면 렌더링용도이며 Node.js에서는 불필요합니다.
엔진 계층에 대한 상세 문서는 [`ENGINE.md`](./ENGINE.md)를 참고하세요.

- **두 가지 빌드 출력**을 사용합니다:
  - **IIFE 번들**(`dist/layout-element.iife.js`): `LayoutElement` 전역 네임스페이스로 노출
  - **ESM 진입점**(`layout-element`): `import { ... } from 'layout-element'`
- **React** 레이어는 별도 문서 [`REACT_COMPONENT.md`](./REACT_COMPONENT.md)를 참고하세요.

---

## 목차

1. [빠른 시작](#빠른-시작)
2. [Custom Elements](#custom-elements)
   - [`<x-layout-document>`](#x-layout-document)
   - [`<x-layout-page>`](#x-layout-page)
   - [`<x-layout-frame>`](#x-layout-frame)
   - [`<x-layout-text-frame>`](#x-layout-text-frame)
   - [`<x-layout-image>`](#x-layout-image)
   - [`<x-layout-table>`](#x-layout-table)
   - [`<x-layout-tr>`](#x-layout-tr)
   - [`<x-layout-td>`](#x-layout-td)
    - [`<x-layout-column>`](#x-layout-column)
    - [`<x-layout-guide-column>`](#x-layout-guide-column)
   - [`<x-layout-cursor>`](#x-layout-cursor)
   - [`<x-layout-selection>`](#x-layout-selection)
3. [Core / Engine](#core--engine)
   - [`GridCalculatorEngine`](#gridcalculatorengine)
   - [`TextFrameEngine`](#textFrameengine)
   - [`FrameEngine`](#frameengine)
   - [`PageEngine`](#documentengine)
   - [`ImageEngine`](#imageengine)
   - [`TableEngine`](#tableengine)
   - [`FontLoaderEngineImpl`](#fontloaderengineimpl)
   - [`ColorRegistryEngineImpl`](#colorregistryengineimpl)
   - [순수 오버랩 함수](#순수-오버랩-함수)
   - [`GridRect`](#gridrect)
4. [Resource Managers](#resource-managers)
   - [`ColorRegistry`](#colorregistry)
   - [`FontLoader`](#fontloader)
5. [Edit](#edit)
   - [`EditManager`](#editmanager)
   - [`TextEditController`](#texteditcontroller)
   - [`TextEditCoordinateMapper`](#texteditcoordinatemapper)
    - [`InsertController`](#insertcontroller)
    - [`LayoutEditController`](#layouteditcontroller)
    - [`PlaceGunController`](#placeguncontroller)
    - [`TableKeyboardController`](#tablekeyboardcontroller)
    - [`TableStructureEditor`](#tablestructureeditor)
6. [Types](#types)
   - [Layout](#layout-types)
   - [Style](#style-types)
   - [Print](#print-types)
   - [Edit](#edit-types)
7. [Constants](#constants)
8. [Utilities](#utilities)
9. [Examples](#examples)
10. [이벤트 레퍼런스](#이벤트-레퍼런스)

---

## 빠른 시작

```html
<!DOCTYPE html>
<html>
<head>
  <script src="./dist/layout-element.iife.js"></script>
</head>
<body>
  <x-layout-page id="doc"></x-layout-page>
  <script>
    // 1. 리소스 매니저 초기화 (필수)
    await LayoutElement.ColorRegistry.getInstance().init();
    await LayoutElement.FontLoader.getInstance().init();

    // 2. 데이터 주입
    const doc = document.getElementById('doc');
    doc.data = {
      width: 210, height: 297,        // A4 (mm)
      columns: 6, gap: 3,             // 6-컬럼 그리드
      paddingTop: 10, paddingRight: 10,
      paddingBottom: 10, paddingLeft: 10,
      paragraphStyle: { lineGap: 1.2, textAlign: 'justify' },
      textStyle: { fontFamily: 'Myoungjo', fontSize: 4, color: 'black' },
      children: [
        {
          type: 'frame',
          left: 0, top: 0, width: 3, height: 30,
          children: { type: 'text', content: '제목', textStyle: { fontSize: 8 } },
        },
      ],
    };
  </script>
</body>
</html>
```

> **ESM 사용 시**:
> ```ts
> import {
>   LayoutPageElement, ColorRegistry, FontLoader,
> } from 'layout-element';
> ```

---

## Custom Elements

모든 요소는 Shadow DOM(`mode: 'open'`)을 사용하며, 자동 등록을 위해 모듈을 import만 하면
`customElements.define`이 호출됩니다. React 환경이 아니라면 `useLayoutElement` 훅이 없으므로
직접 `<x-layout-page>` 마크업을 사용하세요.

### `<x-layout-document>`

**문서 루트 컨테이너** (다중 페이지 + 스레딩 + park/progressive 소유). 페이지 배열(`DocumentData.pages`), 문서 스레드(`stories`), 전역 스타일 기본값을 정의하고 페이지 간 텍스트 스레딩을 조율합니다. 단일 페이지 레거시 용도로는 `<x-layout-page>`를 직접 루트로 사용할 수 있다 (암묵 문서 엔진 폴백).

#### Class: `LayoutDocumentElement`

```ts
class LayoutDocumentElement extends HTMLElement
```

#### 메서드

| 메서드 | 시그니처 | 설명 |
|---|---|---|
| `layout()` | `(): void` | DOM 트리/스타일 재구성 + `DocumentEngine` 편입 + 스레드 배치. `connectedCallback`에서 자동 호출. |
| `render()` | `(): Promise<this \| null>` | 페이지를 비동기 렌더링 (`progressive=true`면 표시 패스를 청크로 펌프). |
| `parkPage(id)` / `unparkPage(id)` | page와 동일 계약 | 문서 소속 페이지 가상화. |
| `ensureTextFrameMounted(id)` | `(textFrameId: string): void` | 문단이 속한 면을 마운트(parked 해소). 마운트 매니저 연결 시 `ensureMounted` 경유. `EditManagerHost` 계약 — 포커스 리다이렉트·커서 이관이 사용. |
| `flushProgressiveLayout()` | `(): void` | 시분할 표시 패스 대기열 동기 소진 (편집 진입 관문). |
| `appendChildData(child)` | `(child: PageData): LayoutPageElement` | 페이지를 O(1) 추가 (data setter 전체 reconcile 회피). |
| `removeChildData(id)` | `(id: string): void` | 페이지 제거 (parked 엔트리/플레이스홀더도 정리). |
| `confirmThreadChain()` | `(): void` | 스레드 체인 재확정 (초기 로드·구조 변경 후). |
| `requestThreadRelayout(sourcetextFrameId, force?)` | `(id: string, force?: boolean): void` | 스레드 체인 재배치 예약 (microtask 통합 — flush 중 파생 요청은 이월, E-2 계약). `force=true`는 변경 감지·범위-증명 스킵을 우회해 프레임 리사이즈·패딩 같은 지오메트리 변경을 tail·후속 `contentFrom`까지 전파한다. |
| `hasUnsyncedThreadtextFrames()` | `(): boolean` | 엔진 배치 후 미동기화 프레임 존재 여부. |

#### 데이터 프로퍼티

| 이름 | 타입 | 단위 | 설명 |
|---|---|---|---|
| `data` | `DocumentData` | — | 문서 전체 갱신. `pages` 배열 + `stories` + 전역 스타일 기본값. `data` getter는 `engine.extractData`를 반환. |
| `progressive` (set/get) | `boolean` | — | 시분할 표시 패스 (§11.4 — PERFORMANCE.md). `true`면 페이지 청크 펌프. |
| `paragraphStyle` / `textStyle` (set) | `ParagraphStyle` / `TextStyle` | — | 문서 전역 기본 스타일 (페이지·프레임에서 오버라이드). |
| `visibleGuide` (set/get) | `boolean` | — | 가이드 컬럼 표시 토글. |
| `stories` (get/set) | `StoryData[] \| undefined` | — | 스레딩 정의. **setter는 스레드 편집 커밋 단일 경로** — 엔진 스토리 교체 후 체인 재배치·DOM 동기화·영향 프레임 렌더·방출 프레임 초기화를 전체 `layout()` 없이 수행한다 (`TEXT_ENGINE.md` §28.7). |
| `width` / `height` (get) | `number` (mm) | — | 문서 기준 용지 크기 (새 페이지 기본값). |
| `columns` / `gap` (get) | `number \| number[]` | — | 문서 기준 컬럼 그리드 (새 페이지 기본값). |
| `pageStart` / `spreadPages` (get) | `'left' \| 'right'` / `number` | — | 페이지 흐름 시작 방향 (recto/verso) / 펼침면 구성 페이지 수 — 스프레드 행 사이 `SPREAD_ROW_GAP_MM` 간격과 행별 종이 그림자로 렌더. |
| `crossPageSpan` (set/get) | `boolean` | — | 다중 면 걸침 프레임 피처 플래그 (기본 `false`). `true`면 문서 레이아웃마다 `_resolveCrossPage`가 descriptor를 해석해 렌더·오버랩·인쇄에 반영한다 (`ENGINE.md` § 14.5). `false`면 해석 0비용 — 비걸침 문서와 byte-identical. |
| `parkedPageIds` (get) | `string[]` | — | 분리 보관 중인 페이지 id 목록. |
| `items` (get) | `LayoutPageElement[]` | — | 마운트된 페이지 요소 배열 (parked 제외). |

**페이지 배치와 `pageNumber`**: `pages[i].pageNumber`(1-based)는 스프레드 슬롯 번호로
해석된다 — `pageStart`/`spreadPages` 기준으로 `slot = (pageNumber − 1) + lead`,
`row = floor(slot / spread)`, `pos = slot % spread`. **첫 행은 선행 빈 슬롯을 소비하지
않으므로** 3면처럼 1보다 큰 `pageNumber`를 가진 단일 면도 문서 상단(top 0)에 놓인다.

`pageNumber`가 없는 페이지(auto)는 저장 데이터에 번호를 쓰지 않는다. 유효(임시) 번호는
문서 배열 순서에서 `resolvePageEffectiveNumbers`(`layout-element` export)가 해석한다.
**유효 번호 해석 규칙**(단일 소스 — 이 함수가 전부 소유한다):

1. 첫 페이지가 auto면 1부터 시작하고, explicit이면 그 번호부터 시작한다.
2. 배치 순서는 문서 배열 순서다(정렬하지 않는다).
3. auto(`pageNumber` 미지정)는 앞 페이지 바로 뒷 순번(커서)을 받는다.
4. explicit(`pageNumber` 지정)은 그 번호를 쓴다 — 중간이 비어도(gap) 그대로 배치한다.
   단, 그 번호를 앞 페이지가 이미 점유했으면(중복) null 처리로 앞 페이지 뒷 순번을 쓴다
   (앞 페이지 우선권).
5. 문서 순서상 뒤 페이지는 번호를 지정했다는 이유로 앞으로 갈 수 없다 — 지정 번호가
   현재 커서보다 작으면(역행) null 처리한다.

결과 유효 번호는 항상 비감소(non-decreasing)하고 중복이 없다. **null 처리**는 잘못된
번호(역행·중복)의 페이지를 auto로 되돌리고 임시(저장 안 됨) 순번을 부여하는 것으로,
결과는 "뒤로 밀기"와 동일한 효과다. 면 번호 불변식(코드·문서 전반에서 ID로 참조):

- **I-1** — `pages` 배열은 항상 유효 번호 오름차순(비감소)이다 — 문서 배열 순서 = 유효
  번호 순서(엔진 계약: `ENGINE.md` § 14.1).
- **I-2** — auto 페이지는 `pageNumber` 필드를 갖지 않는다. 어떤 연산도 auto에 저장
  번호를 쓰지 않는다(역행·중복 번호는 null 처리로 auto가 된다).
- **I-3** — 유효 번호 해석의 단일 소스는 `resolvePageEffectiveNumbers`다 — 다른
  소비처에서 `pageNumber ?? index + 1`류 임시 폴백을 만드는 것은 금지된다.

저장 데이터의 무효 번호 정리(null 처리)는 호스트 페이지 연산이 수행한다
(`apps/cts/layout/ARCHITECTURE.md` "Page Management").

#### 예제

```ts
const doc = document.createElement('x-layout-document') as LayoutDocumentElement;
document.body.appendChild(doc);
doc.data = {
  width: 210, height: 297,
  columns: 6, gap: 3,
  paragraphStyle: { lineGap: 1.2, textAlign: 'justify' },
  textStyle: { fontFamily: 'Myoungjo', fontSize: 4 },
  pages: [
    { width: 210, height: 297, columns: 6, gap: 3, paragraphStyle: {...}, textStyle: {...}, children: [...] },
    // ...
  ],
  stories: [{ id: 't1', textFrameIds: ['p1', 'p2'], content: '연속 본문...' }],
};
```

`DocumentData` 타입 상세는 `src/types/layout/document.type.ts`, `normalizeDocumentData()`/`isLegacyDocumentData()` 구현은 `src/engine/document-normalize.ts`(엔진 barrel 소유). 레거시 단일 페이지 입력(`PageData` 직접 주입)은 `normalizeDocumentData()`가 1원소 pages로 래핑한다.

---

### `<x-layout-page>`

**루트 컨테이너**. 문서 전체의 사이즈, 컬럼 그리드, 기본 스타일을 정의하고 자식 프레임 트리를
조율합니다.

#### Class: `LayoutPageElement`

```ts
/**
 * 문서 루트 요소. `<x-layout-page>` 커스텀 엘리먼트.
 *
 * `PageData`를 받아 전체 렌더링 파이프라인을 조율한다.
 *
 * 렌더링 파이프라인:
 * 1. `layout()` (동기) — DOM 트리 구축, 자식 프레임 생성, `PageEngine` 생성 (`GridCalculatorEngine` 포함)
 * 2. `render()` (비동기) — 이미지 로딩 후 자식 프레임 렌더링
 *
 * @example
 * const doc: LayoutPageElement = document.querySelector('x-layout-page')!;
 * doc.data = {
 *   width: 210, height: 297,
 *   columns: 6, gap: 3,
 *   paragraphStyle: { lineGap: 1.2 },
 *   textStyle: { fontSize: 4, fontFamily: 'Myoungjo' },
 *   children: [/* ... *\/],
 * };
 */
class LayoutPageElement extends HTMLElement
```

#### 메서드

| 메서드 | 시그니처 | 설명 |
|---|---|---|
| `layout()` | `(): this \| null` | DOM 트리/스타일/가이드 컬럼을 재구성. `connectedCallback`에서 자동 호출. |
| `render()` | `(): Promise<this \| null>` | 자식 프레임를 z-index 역순으로 비동기 렌더링. `layout()` 완료 후 호출. |
| `appendChild<T>(node)` | `(node: T): T` | 프레임/단락/이미지 자식에 `InheritStyle` 자동 전파. |
| `flipLayout(options)` | `(options: FlipLayoutOptions): void` | 문서 또는 지정된 프레임의 **하위 요소** 배치를 좌우/상하/상하좌우 반전. 엔진의 `PageEngine.flipLayout()`을 호출하여 엔진 트리에서 직접 반전을 수행하고, 반환된 `PageData`를 `data` setter에 적용. `targetId` 지정 시 해당 프레임가 root, 생략 시 문서가 root. 반전 전 편집 상태(포커스, 선택)를 해제. |
| `parkPage(id)` | `(id: string): HTMLDivElement \| null` | 페이지 프레임를 DOM에서 분리하고 보관 (DOM 가상화). `data-parked-page` 플레이스홀더로 교체. 엔진 트리에는 유지되므로 스레딩·추출·내보내기가 정상 동작. 반환된 플레이스홀더에 분리 전 footprint 크기를 지정해야 스크롤이 유지된다. |
| `unparkPage(id)` | `(id: string): LayoutFrameElement \| null` | 보관된 페이지를 플레이스홀더 자리에 복원. `connectedCallback → layout()`으로 기존 엔진에 재연결 (캐시 히트). 비동기 페인트 확정이 필요하면 반환 요소의 `render()`를 호출. |
| `appendChildData(child)` | `(child: FrameData): LayoutFrameElement` | 자식 프레임를 O(1) 추가 (`data` setter 전체 reconcile 회피 — 단일 자식 추가 시 중복 렌더링 방지). |
| `removeChildData(id)` | `(id: string): void` | 자식 프레임를 데이터 기반 제거 (엔진 트리 동기화 포함). |
| `resetPpm()` | `(): void` | ppm 재측정 (브라우저 줌·환경 변화 후). 호스트 `transform: scale`과는 무관 — scale 변경 시 `editManager.setScale()`만 호출. |

> **시분할 표시 패스(`progressive`)와 `flushProgressiveLayout()`은 `<x-layout-document>` 소유다** — 단일 페이지 요소에는 존재하지 않는다. 하단 `<x-layout-document>` 섹션 참조.

#### 데이터 프로퍼티 (setter / getter)

| 이름 | 타입 | 단위 | 설명 |
|---|---|---|---|
| `data` | `PageData` | — | 한 번에 모든 필드 갱신. 자식 프레임는 ID 기반 diff로 재구성 (같은 ID는 in-place 업데이트, 새 ID는 생성, 없는 ID는 제거). `data` getter는 `engine.extractData`를 반환 (엔진 우선 원칙). |
| `id` | `string` | — | 요소 고유 식별자. 페이지 요소 자신의 id는 `data` setter에서 자동 생성하지 않는다 (자식 프레임/문단/이미지는 자동 생성). 엔진에서 생성된 id는 `_syncEngineIdsToDom()`을 통해 DOM에 write-back. |
| `width` | `number` | mm | 문서 너비. |
| `height` | `number` | mm | 문서 높이. |
| `paddingTop` | `number` | mm | 상단 여백. |
| `paddingRight` | `number` | mm | 우측 여백. |
| `paddingBottom` | `number` | mm | 하단 여백. |
| `paddingLeft` | `number` | mm | 좌측 여백. |
| `columns` | `number \| number[]` | — | 균등 분할 개수 또는 명시적 컬럼 폭 배열. |
| `gap` | `number \| number[]` | mm | 균등 간격 또는 명시적 간격 배열. |
| `paragraphStyle` | `ParagraphStyle` | — | 문서 전역 문단 스타일. |
| `textStyle` | `TextStyle` | — | 문서 전역 텍스트 스타일. |
| `innerWidth` | `number` (get) | mm | `width - paddingLeft - paddingRight`. |
| `innerHeight` | `number` (get) | mm | `height - paddingTop - paddingBottom`. |

#### 게터 (계산 프로퍼티)

| 이름 | 타입 | 설명 |
|---|---|---|
| `items` | `LayoutFrameElement[]` | 직속 자식 프레임 (`<x-layout-frame>`) 배열. |
| `model` | `GridCalculatorEngine \| undefined` | 컬럼 그리드 계산기. |
| `engine` | `PageEngine \| undefined` | 문서 루트 엔진 (ppm, 리소스, 트리 관리). |
| `editManager` | `EditManager` | 이 문서 요소 전용 `EditManager` 인스턴스. constructor에서 생성되어 요소 생명주기 내내 존재한다. |
| `visibleGuide` | `boolean` | 가이드 컬럼 표시 여부. |
| `parkedPageIds` | `string[]` | 현재 분리 보관 중인(언마운트된) 페이지 id 목록. |
| `type` | `'page'` | 타입 리터럴. |
| `zIndex` | `number` | 항상 0. |

#### 가시성 / 후처리 데이터

| 이름 | 타입 | 설명 |
|---|---|---|
| `visibleGuide` (set) | `boolean` | 가이드 컬럼의 표시 여부 토글. |

#### 예제

```ts
// 1. 컬럼 수 동적 변경
doc.columns = 5;
doc.gap = 4;

// 2. 패딩 변경
doc.paddingTop = 15;

// 3. 자식 직접 추가
const frame = document.createElement('x-layout-frame') as LayoutFrameElement;
  frame.data = {
    type: 'frame', left: 0, top: 0, width: 2, height: 10,
    children: { type: 'text', content: 'Hello' },
  };
doc.appendChild(frame);

// 4. 후처리 데이터 수집 (엔진에서)
const postData = doc.engine?.printPostData;

// 5. 배치 반전
doc.flipLayout({ axis: 'horizontal' });                           // 문서의 하위 프레임들을 좌우 반전
doc.flipLayout({ axis: 'vertical' });                             // 문서의 하위 프레임들을 상하 반전
doc.flipLayout({ axis: 'both' });                                 // 180도 회전
doc.flipLayout({ axis: 'horizontal', targetId: 'frame-42' });       // frame-42의 하위 요소들만 좌우 반전
```

#### DOM 가상화

수백 페이지 문서에서 뷰포트 밖 페이지의 DOM(span 수만 개)을 분리한다.
엔진 트리는 유지되므로 스레딩·`extractData`·`printPostData`는 분리 페이지 포함
완결 동작한다. 마운트 단위는 최상위 프레임 서브트리 전체이다.
`EditManager`는 parked 문단으로 포커스를 보내기 직전에 호스트 훅 `ensureTextFrameMounted(textFrameId)`를 경유해 해당 면을 먼저 마운트한다(미구현 호스트는 기존 동작).

관측용 데모: `examples/virtualization.html` (`npm run dev` 후 접속) —
30페이지 6스레드 체인(각 5프레임) + 매니저 기본 장착 + 마운트 상태 패널 +
플레이스홀더 틴트. 스크롤만으로 교환을 관측할 수 있다.

```ts
import { PageMountManager } from 'layout-element';

const manager = new PageMountManager({ page: doc, window: 1 });
manager.attach();
// 스프레드 단위 마운트(선택) — 페이지 패널 스트립과 동일한 행 배정 규칙으로
// 스프레드 행별 페이지 id를 전달한다 (그룹 미설정 시 페이지 단위 동작)
manager.setGroups(spreadGroups);

// 편집 중인 페이지는 고정 (포커스된 페이지가 언마운트되면 IME 상태 소실)
// pin 대상은 최상위 프레임 id이다
editManager.addEventListener('focusChange', () => {
  const para = editManager.focusedTextFrame;
  let page: Element | null = para;
  while (page?.parentElement && page.parentElement.localName !== 'x-layout-page') {
    page = page.parentElement;
  }
  const pageId = page?.localName === 'x-layout-frame' ? (page as Element).id : null;
  // 이전 pin 해제 + pageId를 pin (호스트 상태로 관리)
});

// 구조 변경(appendChildData 등) 후에는 스캔 갱신
manager.refresh();

// 종료 시
manager.detach();
```

| API | 설명 |
|---|---|
| `new PageMountManager({ page, root?, window?, scale?, onMount?, onUnmount? })` | `page` = 가상화를 적용할 루트 요소 (페이지 요소면 최상위 `x-layout-frame`가, 문서 요소면 `x-layout-page`가 마운트 단위). `window` = 가시 페이지 앞뒤 유지 페이지 수 (기본 1). `root` = 스크롤 컨테이너 (생략 시 뷰포트). 마운트 판정은 인덱스 윈도우 방식이라 `transform: scale` 줌과 무관 (경계 flapping 방지 2px 히스테리시스 — IO 배치마다 직접 적용, rAF 의존 없음). `scale` = 화면 scale getter (기본 1, 줌 환경은 `() => doc.editManager.scale`) — 플레이스홀더 footprint 환산용. |
| `manager.attach()` / `detach()` | 감시 시작/중단. `detach()`은 마운트 상태를 그대로 둔다. |
| `manager.refresh()` | 문서 구조 재스캔 (호스트가 구조를 바꾼 뒤 호출). |
| `manager.pin(id)` / `unpin(id)` | 언마운트 제외/해제 — 즉시 윈도우로 수렴한다 (해제 후 다음 IO 배치까지 잔류하지 않는다). |
| `manager.ensureMounted(id)` | 지정 페이지가 속한 그룹(스프레드) 전체를 즉시 마운트한다 — 원거리 페이지 명령(reveal·면 설정 등) 직전용 원자 API. 이미 마운트된 멤버는 no-op이며 매니저 부기를 정합 상태로 유지한다. |
| `manager.setGroups(groups)` | 그룹(스프레드) 마운트 단위 설정 — 가시 id가 속한 그룹 전체가 마운트 대상이 되고 윈도우는 그룹 인덱스 ±`window`(스프레드 수 단위)로 확장된다. `pin`·걸침 소유 면도 그룹 폐포로 유지되어 스프레드의 절반만 마운트되는 상태가 발생하지 않는다. 빈 배열이면 그룹 해제 (기존 페이지 인덱스 윈도우로 복귀). |
| `manager.mountedIds` / `pinnedIds` | 현재 마운트/고정 페이지 id 목록. |

매니저는 `EventTarget`이다 — 마운트 집합이 변화할 때마다 `mountchange` 이벤트
(`CustomEvent<{ mountedIds: readonly string[] }>`·상수 `MOUNT_CHANGE_EVENT`)를 발화한다.

제약:
- `data` setter 풀 복원 중에도 분리 페이지는 재생성되지 않고 보관 스냅샷이
  갱신된다. 보관 중 삭제된 페이지는 보관소·플레이스홀더와 함께 정리된다.
- `setGroups`로 그룹을 설정하면 그룹에 속하지 않은 id(구조 변경 직후 과도기)는
  기존 페이지 인덱스 윈도우로 확장되어 마운트 구멍이 생기지 않는다.
- 분리된 서브트리 내부의 잔류 레이아웃 선택·이미지 포커스는 detach 시점에
  자동 해제된다 (`EditManager._unregisterLayoutSubtree`). 텍스트 포커스는
  컨트롤러 destroy 경로에서 정리된다.
- 재마운트된 문단의 커서 복원은 `connectedCallback`의 예약 렌더가 mapper를
  재구축하여 확정한다.

---

### `<x-layout-frame>`

**위치 지정 가능한 컨테이너**. 컬럼 그리드(`position: 'static'`) 또는 mm 좌표
(`position: 'absolute'`)로 배치되며, 자식으로 여러 프레임(`FrameData[]`) 또는 하나의 콘텐츠 요소(`TextFrameData`, `TextData`, `ImageData`)를 가질 수 있습니다. 프레임 자식과 콘텐츠 자식을 같은 배열에 섞을 수 없습니다.

#### Class: `LayoutFrameElement`

```ts
/**
 * 위치 지정 가능한 컨테이너. `<x-layout-frame>` 커스텀 엘리먼트.
 *
 * `position` 값에 따라 `left`/`width` 의미가 달라진다:
 * - `'static'`: `left` = 컬럼 인덱스, `width` = 컬럼 span
 * - `'absolute'`: mm 좌표
 *
 * @example
 * // 그리드 모드: 1번 컬럼부터 3개 컬럼 차지
 * const frame = document.createElement('x-layout-frame') as LayoutFrameElement;
 * frame.data = {
 *   type: 'frame', position: 'static', left: 1, top: 0, width: 3, height: 10,
 *   children: { type: 'text-frame', content: '본문' },
 * };
 */
class LayoutFrameElement extends HTMLElement
```

#### 메서드

| 메서드 | 시그니처 | 설명 |
|---|---|---|
| `layout()` | `(): void` | 좌표/스타일/테두리/상속 스타일 재계산. `data` setter에서 자동 호출. |
| `render()` | `(): Promise<void>` | 자식 프레임를 z-index 역순으로 비동기 렌더링. |
| `appendChild<T>(node)` | `(node: T): T` | 자식에 `InheritStyle` 자동 전파 (textFrame는 텍스트 영역). |
| `convertPosition(target)` | `(target: 'static' \| 'absolute'): void` | 좌표계를 변환 (예: 드래그 중 자동 호출). |
| `requestRerenderAffectedTextFrames()` | `(): void` | 오버랩 영향 단락 즉시 재렌더링. |

#### 데이터 프로퍼티 (setter / getter)

| 이름 | 타입 | 단위 | 의미 |
|---|---|---|---|
| `data` | `FrameData` | — | 한 번에 갱신. 자식은 ID 기반 diff로 재구성 (같은 ID는 in-place 업데이트, 새 ID는 생성, 없는 ID는 제거). |
| `left` | `number` | mm (static: 컬럼 인덱스) | 좌측 위치. |
| `top` | `number` | mm | 상단 위치. |
| `width` | `number` | mm (static: 컬럼 수) | 너비. |
| `height` | `number` | mm (static: 줄 수) | 높이. |
| `position` | `'static' \| 'absolute'` | — | 배치 모드. |
| `rotation` | `number \| undefined` | 도 | 프레임 회전 각도 (CSS 관례 — 양의 각도 = 화면 기준 시계 방향 +, border-box 중심 기준). `undefined` = 회전 없음 (기본). omit-when-zero 규약 — `0` 주입은 필드 소거로 정규화되어 data round-trip에 `rotation: 0`이 고착되지 않는다. 자식 프레임는 부모 중심 둘레를 공전하며 유효 각도는 체인 합(Σθ). `printPostData`는 회전 존재 시 변환 적용 좌표 + `rotation` 필드를 수출한다 (엔진 계약 — `ENGINE.md` § 13). 회전 프레임의 편집은 v2부터 **차단 가드 없이** 모든 기능이 동일하게 적용된다 (리사이즈·insert·placegun·reparent·마키 — `EDITING_LAYOUT.md` § 9). |
| `crossPage` | `CrossPageDescriptor \| undefined` | — | 다중 면 걸침 선언 (`{ direction: 'next', destCount, destWidth? / destWidthMm? }`). 소유 면(데이터가 사는 면)에만 존재. 읽기 전용 — 생성·수정·소거는 편집 인코더(`encodeSpan*`)와 속성 UI 경유로만 일어난다 (`EDITING_LAYOUT.md` § 13). 해석·렌더·오버랩·인쇄 계약은 `ENGINE.md` § 14. 문서 요소의 `crossPageSpan` 플래그가 OFF면 해석되지 않는다. |
| `zIndex` | `number` | — | 렌더링 순서. |
| `backgroundColor` | `string \| undefined` | — | 배경색. `ColorRegistry`에 등록된 CMYK 색상 이름만 사용 가능. |
| `backgroundOpacity` | `number \| undefined` | 0~1 | 배경색 투명도. CSS `opacity`와 동일 범위. 생략 시 1(불투명). |
| `borderTopWidth` | `number` | mm | 상단 테두리 두께. |
| `borderRightWidth` | `number` | mm | 우측 테두리 두께. |
| `borderBottomWidth` | `number` | mm | 하단 테두리 두께. |
| `borderLeftWidth` | `number` | mm | 좌측 테두리 두께. |
| `borderStyle` | `'solid' \| 'dotted' \| 'dashed'` | — | 테두리 스타일. |
| `borderColor` | `string \| undefined` | — | 테두리 색상. `ColorRegistry`에 등록된 CMYK 색상 이름만 사용 가능. |
| `borderRadius` | `FrameBorderRadius \| undefined` | mm | 프레임 모서리 둥글기. 단일 숫자(4모서리 동일) 또는 `{ tl?, tr?, br?, bl? }`. 0/전체 0은 `undefined`로 정규화(`omit-when-zero`, `ENGINE.md` §20). |
| `shape` | `'rect' \| 'ellipse' \| 'line' \| undefined` | — | 프레임 외곽 경계 형태. `'ellipse'`는 사각형에 내접하는 타원(정사각형이면 원), `'line'`은 독립 직선(`lineStyle`로 굵기·색상·모양·선 끝·화살표 지정). `'rect'`/`undefined`는 키 생략(`omit-when-undefined`, `ENGINE.md` §22·§23). 타원에서는 `borderRadius`가 소비되지 않는다. |
| `lineStyle` | `FrameLineStyle \| undefined` | — | 직선(`shape === 'line'`) 전용 스타일. `{ strokeWidth?, strokeColor?, strokeStyle?, lineCap?, startArrow?, endArrow?, arrowScale? }`. `shape !== 'line'`이면 정규화 시 키가 소거된다(`omit-when-default`, `ENGINE.md` §23). |

> **스타일 setter의 엔진 동기화**: 스타일 관련 setter(`borderTopWidth` 등 4종, `borderStyle`,
> `borderColor`, `backgroundColor`, `backgroundOpacity`)는 변경 시 `layout()`을 호출한다.
> `layout()`이 `_layoutStructure()`를 거쳐 `FrameEngine` data에 값을 전달하므로 **저장 시 값이 누락되지
> 않는다** (border 스타일 setter는 반드시 `layout()` 경로를 거쳐야 한다 — shadow DOM만 갱신하면
> 엔진 data가 동기화되지 않는다. `borderColor`를 `undefined`로 설정하면 테두리
> 렌더링이 스킵된다.)
| `paddingTop` | `number` | mm | 내부 상단 여백. |
| `paddingRight` | `number` | mm | 내부 우측 여백. |
| `paddingBottom` | `number` | mm | 내부 하단 여백. |
| `paddingLeft` | `number` | mm | 내부 좌측 여백. |
| `role` | `FrameRole` | — | 의미적 역할 (예: `'body'`, `'image'`, `'title'`). |
| `contentUid` | `string \| undefined` | — | 콘텐츠 외부 식별자(UID). 렌더링/레이아웃에 영향 없는 단순 메타정보. |
| `groupMember` | `string[]` | — | 그룹 멤버 ID 배열. |
| `priority` | `number` | — | 정렬 우선순위. |
| `lock` | `boolean` | — | 편집 잠금. |
| `visible` | `boolean` | — | 표시 여부 (기본 `true`). `false`면 화면 렌더링·인쇄 데이터·오버랩 회피·편집 이벤트에서 프레임과 하위 전체가 제외된다. **omit-when-true** — 표시 상태는 데이터에 키를 방출하지 않는다 (`ENGINE.md` §16). |
| `editableLayout` | `boolean` | — | 레이아웃 편집 가능 여부. |
| `inheritStyle` (set) | `InheritStyle \| undefined` | — | 부모에서 전파받은 캐스케이드 스타일. |

#### 계산 게터

| 이름 | 타입 | 단위 | 설명 |
|---|---|---|---|
| `relLeft` | `number` | mm | 부모 기준 좌측 위치. |
| `relTop` | `number` | mm | 부모 기준 상단 위치. |
| `absLeft` | `number` | mm | 루트 기준 절대 좌측. |
| `absTop` | `number` | mm | 루트 기준 절대 상단. |
| `absWidth` | `number` | mm | 절대 너비 (그리드 모드는 컬럼 폭 합). |
| `absHeight` | `number` | mm | 절대 높이 (그리드 모드는 lineHeight × 줄 수). |
| `parentModel` | `GridCalculatorEngine \| undefined` | — | 부모 계산기. |
| `engine` | `FrameEngine \| undefined` | — | 프레임 엔진 (절대 좌표, 오버레이, contentType). |
| `items` | `(Frame \| TextFrame \| Image)[]` | — | 직속 자식 요소 배열. |
| `contentType` | `'image' \| 'text-frame' \| 'table' \| null` | — | 자식이 1개일 때 그 타입. `'table'`은 `LayoutTableElement` 자식을 나타냄. |
| `type` | `'frame'` | — | 타입 리터럴. |

#### `data` setter 동작

- 모든 필드를 갱신하고 자식을 ID 기반 diff로 재구성합니다.
- **부분 병합**: `undefined`인 필드는 현재 값을 유지합니다(예: `borderColor` 생략 시 기존 색 유지). `visible`/`rotation`/`lock`/`lockupId`/`crossPage`는 "키 부재 = 기본값"으로 전체 교체 정규화됩니다. **`children`은 예외** — 생략하면 빈 배열로 reconcile되어 기존 자식이 제거됩니다. 전체 교체가 필요하면 `frame.data`(엔진 `extractData` 스냅샷)를 왕복해 완전한 `FrameData`를 주입하세요.
- 같은 `id`를 가진 기존 자식 요소는 `element.data = child`로 in-place 업데이트 (재생성 없음, 이미지 캐시 유지).
- 새 `id`를 가진 자식은 새로 생성하여 `appendChild`합니다.
- 새 `children`에 없는 `id`를 가진 기존 자식은 제거합니다.
- 자식 순서는 `appendChild`로 재배열합니다.
- `id`가 없는 자식은 항상 새로 생성됩니다 (안정적 식별자가 없음).
- `_rebuildingChildren` 플래그로 reconcile 중 자식의 중복 layout/render를 억제합니다.
- `lock: true`면 frame 자신과 모든 자손이 편집에서 제외됩니다 (drag/resize/text edit 모두).
- `data.lock === true`일 때만 잠금으로 설정됩니다. `data.lock`이 `undefined` 또는 `false`이면 기존 잠금 상태와 무관하게 **잠금이 해제**됩니다. (role 전환 등으로 `setFrameLockDeep(false)`가 `delete next.lock`을 수행해 `data.lock`이 `undefined`가 되는 경우를 안전하게 처리하기 위함입니다.)
- `data.visible !== false`는 표시(true)로 정규화됩니다. `data.visible === false`만 숨김이며, 키 부재(레거시 문서)는 표시로 해석됩니다.

#### 예제

```ts
const frame = document.createElement('x-layout-frame') as LayoutFrameElement;
frame.data = {
  type: 'frame',
  position: 'static',
  left: 0, top: 0, width: 3, height: 12,
  role: 'body',
  borderColor: 'black',
  borderBottomWidth: 0.5,
  paddingLeft: 5,
  children: { type: 'text', content: '제목', textStyle: { fontSize: 8 } },
};
parentFrame.appendChild(frame);

// 그리드 → 절대 좌표 변환
frame.convertPosition('absolute');
console.log(frame.left, frame.top, frame.width, frame.height); // mm 값
```

#### 자식 DOM 직접 조작 금지

`<x-layout-frame>`는 MutationObserver로 자식 변이를 감시하지 않습니다 — 자식 reconcile은
오직 `data` setter(ID 기반 diff)와 `appendChildData()`/`removeChildData()`(증분 추가/삭제)
경로로만 수행됩니다. raw `appendChild`/`removeChild`로 자식을 조작하면 엔진 트리가
DOM과 어긋납니다 — 자식 변이 감시는 `_rebuildingChildren` 플래그 기반 가드만 존재하며
가드는 이 공개 경로를 전제로 동작합니다 (PERFORMANCE.md §3.4 참조).

#### Attributes

| 속성 | 타입 | 설명 |
|---|---|---|
| `role` | `FrameRole` | `role` setter/getter와 동기화. |
| `content-uid` | `string` | `contentUid` setter/getter와 동기화. 단순 메타정보. |
| `group-member` | `string` | 쉼표 구분 그룹 멤버 ID. |
| `priority` | `number` | 우선순위. |
| `lock` | `boolean` | 잠금. |
| `selected` | `boolean` | 선택 상태 (편집기에서 토글). |
| `hovered` | `boolean` | 호버 상태. |
| `editable-layout` | `boolean` | 편집 가능 상태. |
| `border` | `boolean` | `borderColor` 설정 시 자동 부여. |

> `visible`은 **HTML attribute가 아니다** — JS 프로퍼티 + 데이터 필드 전용이다
> (`observedAttributes` 미등록). 내장 `HTMLElement.hidden`과도 무관하다.

---

### `<x-layout-text-frame>`

**다중 컬럼 텍스트 영역**. `TextFrameEngine`이 텍스트를 래핑하고, 각 컬럼을
`<x-layout-column>`으로 렌더링합니다. 오버플로우 발생 시 `render-error` 커스텀 이벤트를
디스패치합니다.

#### Class: `LayoutTextFrameElement`

```ts
/**
 * 다중 컬럼 텍스트 영역. `<x-layout-text-frame>` 커스텀 엘리먼트.
 *
 * @example
 * const p = document.createElement('x-layout-text-frame') as LayoutTextFrameElement;
 * p.data = {
 *   type: 'text-frame',
 *   content: '안녕하세요',
 *   column: 3, gap: 3,
 * };
 */
class LayoutTextFrameElement extends HTMLElement
```

#### 메서드

| 메서드 | 시그니처 | 설명 |
|---|---|---|
| `layout()` | `(): void` | 모델/스타일 갱신. `data` setter에서 자동 호출. |
| `render()` | `(): void` | 텍스트 래핑 + 표면 렌더링. 오버플로우 시 `render-error` 디스패치. `renderMode`에 따라 canvas 또는 DOM 경로 실행 — 편집 표면도 renderMode를 따른다 (TEXT_ENGINE.md §28.1). |
| `renderForDrag()` | `(): void` | 드래그 중 전용 재렌더 — `_perfStructureChanged`를 세우지 않고 `flushRender()`만 실행 (전체 재생성 회피). |
| `scheduleRender()` | `(): void` | queueMicrotask 배치 재렌더 (`_renderScheduled` 가드로 병합). |
| `flushRender()` | `(): void` | 대기 중 배치를 취소하고 즉시 동기 `render()` (Enter/compositionend 등 동기 커서 갱신 경로). |
| `markStructureChangedAndRender()` | `(): void` | 구조 변경 플래그 설정 후 `render()`. |
| `markStructureChangedAndFlushRender()` | `(): void` | 구조 변경 플래그 설정 후 즉시 동기 `render()`. |
| `syncThreadEngine(enginePe)` | `(enginePe: TextFrameEngine): boolean` | 스레드 프레임 문단을 엔진 트리 PE로 교체 (flush 이관). |
| `getVisibleLineCount()` | `(): { columnIndex, visibleLineCount } \| null` | 텍스트가 실제로 끝나는 단 인덱스와 보이는 라인 수 반환. |

#### 데이터 프로퍼티

| 이름 | 타입 | 단위 | 설명 |
|---|---|---|---|
| `data` | `TextFrameData` | — | 한 번에 갱신. `content` 필드는 렌더링된 실제 텍스트를 반환 (편집 반영). |
| `content` | `string \| (string \| TextInlineData)[]` | — | 텍스트 콘텐츠 단독 갱신/조회. setter는 `_sourceContent`와 `model.textContent`를 동시에 동기화한 뒤 `markStructureChangedAndRender()`로 재렌더링까지 수행. `data` setter는 이 setter를 거치지 않고 내부 필드를 직접 갱신 후 `layout()` + `scheduleRender()` 호출 (중복 렌더링 방지). |
| `column` | `number \| number[]` (via `data`) | — | 하위 컬럼 그리드. `undefined`이면 부모 상속. `number`(단수)는 GC가 균등 분할. `number[]`(명시 너비)는 부모 frame width 변경 시 비례 조정. |
| `gap` | `number \| number[]` (via `data`) | mm | 하위 컬럼 간격. 명시 설정 시 고정. 생략 시 부모 상속. |
| `zIndex` | `number` (via `data`) | — | 렌더링 순서. |
| `textWrapMode` (set) | `TextFrameWrapMode` | — | 다른 textFrame가 이 textFrame를 감싼 프레임를 텍스트 회피 대상으로 취급할지 제어 (`'frame'` \| `'none'`). 기본값 `'frame'`. `'none'`으로 설정하면 다른 textFrame가 이 프레임와 겹쳐도 텍스트를 회피하지 않는다. 변경 시 `markStructureChangedAndRender()` 호출. 본문과 시각적으로 겹치되 텍스트 회피가 필요 없는 영역에 사용. |
| `renderMode` (set/get) | `'dom' \| 'canvas'` | — | 렌더 + 편집 표면 모드. 기본 `'canvas'` (`DEFAULT_PARAGRAPH_RENDER_MODE`). **렌더 모드가 편집 표면을 결정** — `'canvas'`면 포커스(편집) 문단도 canvas로 편집, `'dom'`이면 DOM span 트리로 편집 (TEXT_ENGINE.md §28.1). 변경 시 `markStructureChangedAndRender()`. |
| `drawMode` (set/get) | `'fillText' \| 'glyph'` | — | canvas 내부 텍스트 드로잉 방식 (`x-layout-canvas.drawMode` 위임). 기본 `'glyph'` (opentype 글리프 Path2D — 배치와 동일 소스 페인트). canvas 모드가 아닌 문단(포커스/`renderMode='dom'`)에는 무효이며 값은 보존된다. |
| `editableText` (get/set) | `boolean` | — | 텍스트 편집 모드. `true` 시 `TextEditController` 생성. getter는 현재 상태 반환. |
| `editController` (get) | `TextEditController \| null` | — | 현재 편집 컨트롤러 (editableText 해제 시 null). |
| `interactionLayer` (get/set) | `boolean` | — | 히트 레이어 활성 여부 (기본 `true`). 레이어는 문단 마우스 이벤트의 단일 소유자 — 렌더 모드(dom/canvas)와 무관하게 shadow root에 상시 존재한다 (EDITING_TEXT.md §5.0). `interactionLayerElement` 게터로 실제 레이어 div 조회. |
| `aiProcessing` (set) | `boolean` | — | AI 처리 중 오버레이 토글. `true` 시 반투명 오버레이 + shimmer/spinner 애니메이션 표시. `pointer-events: auto`로 마우스 이벤트 차단. `data` getter에 포함되지 않는 휘발성 속성 (저장/직렬화 시 제외). `layout()`/`render()` 미호출. |
| `textStyle` (set) | `TextStyle` | — | 글자 스타일. 변경 시 구조 재계산 + 재렌더링. 기존 값과 같으면 no-op. |
| `paragraphStyle` (set) | `ParagraphStyle` | — | 문단 스타일. 변경 시 구조 재계산 + 재렌더링. 기존 값과 같으면 no-op. |
| `inheritStyle` (set) | `InheritStyle \| undefined` | — | 상위 캐스케이드 스타일. |

#### 계산 게터

| 이름 | 타입 | 설명 |
|---|---|---|
| `model` | `TextFrameEngine \| undefined` | 텍스트 래핑 엔진. |
| `engine` | `TextFrameEngine \| undefined` | `model`과 동일 (엔진 게터). |
| `columnEl` | `LayoutColumnElement[]` | 렌더링된 컬럼 요소들. |
| `textStyle` | `TextStyle` | 단락의 글자 스타일. |
| `paragraphStyle` | `ParagraphStyle` | 단락의 문단 스타일. |
| `relLeft` / `relTop` | `number` (mm) | 부모 기준 상대 위치. |
| `absLeft` / `absTop` | `number` (mm) | 루트 기준 절대 위치. |
| `absWidth` / `absHeight` | `number` (mm) | 절대 크기 (InheritStyle 기준). |
| `type` | `'text-frame'` | 타입 리터럴. |
| `zIndex` | `number` | 렌더링 순서. |
| `totalChars` | `number` | 입력된 텍스트의 총 문자 수 (`\n` 제외). 엔진의 `totalChars` 전달. 엔진이 없으면 0. |
| `visibleChars` | `number` | 컬럼 영역 내에 실제로 보이는(visible) 문자 수. 오버플로우로 숨겨진 라인의 문자는 제외. 엔진의 `visibleChars` 전달. 엔진이 없으면 0. |
| `overflow` | `number` | 마지막 컬럼에서 오버플로우된 문자 수. 엔진의 `overflow` 전달. 엔진이 없으면 0. |
| `hasOverflow` | `boolean` | 오버플로우 발생 여부 (`overflow > 0`). 엔진의 `hasOverflow` 전달. 엔진이 없으면 `false`. |

#### 메서드

| 메서드 | 시그니처 | 설명 |
|---|---|---|
| `getVisibleLineCount()` | `(): { columnIndex: number; visibleLineCount: number } \| null` | 단락의 모든 단(column)을 순회하며 텍스트가 실제로 끝나는 단 인덱스(0-base)와 그 단의 보이는 라인 수를 반환. 각 단의 `visibleLineCount`는 textFrame 자체 `textStyle.fontSize` × `paragraphStyle.lineGap`으로 계산된 `lineHeight`(mm)로 렌더링된 line div 중 `display: none`이 아닌 것의 수. 보이는 라인이 있는 가장 마지막 단을 반환하며, 단이 없거나 보이는 라인이 하나도 없으면 `null`. 외부 코드가 컬럼의 shadow DOM 내부 구조를 직접 순회할 필요를 제거하는 캡슐화 API. |

#### `render-error` 이벤트

```ts
textFrame.addEventListener('render-error', (e) => {
  const detail = (e as CustomEvent<{ id: string; type: 'text-overflow'; overflow: number }>).detail;
  console.warn(`TextFrame ${detail.id} 오버플로우 ${detail.overflow}자`);
});
```

#### `data` getter 동작

- 엔진 우선 원칙: `engine.extractData`를 반환 (엔진이 없으면 `_rawData()`로 폴백).
- `content` 필드는 엔진의 현재 `textContent`를 반환한다.
  - 편집 모드에서 텍스트가 수정된 경우, 수정된 내용이 엔진에 반영되어 `extractData`에 포함된다.
- `paragraphStyle`/`textStyle`은 엔진의 주입값 `_paragraphStyle`/`_textStyle`만 순회하여 반환 (상속값/기본값 제외). 빈 객체면 `undefined`. 매 호출마다 새 객체 생성.

#### `data` setter 동작

- `content` 필드(`string` 또는 `(string | TextInlineData)[]`)를 `model.textContent`에 전파한 후 `layout()` + `scheduleRender()` 호출.
- 구조 변경이 감지되면 `_perfStructureChanged` 플래그가 켜져 다음 `render()`에서
  모든 `<x-layout-column>`을 다시 만듭니다. 변경이 없는 부분(같은 `data-source-offset`)은
  diff로 재사용됩니다.

#### 예제

```ts
const p = document.createElement('x-layout-text-frame') as LayoutTextFrameElement;
p.data = {
  type: 'text-frame',
  content: [
    '첫 번째 단락. ',
    { content: '굵은 텍스트', textInlineStyle: { fontWeight: 700, fontSize: 5 } },
    ' 다시 기본 텍스트.',
  ],
  column: 3,
  gap: 3,
  textStyle: { fontSize: 4 },
};
frame.appendChild(p);

// 텍스트 편집 활성화
p.editableText = true;
```

---

### `<x-layout-image>`

**이미지 크롭 렌더링**. `<canvas>`를 사용해 원본 이미지의 `(x, y, width, height)` 영역을
`dpi`로 mm 단위 변환하여 표시합니다. `textWrapOffset`으로 텍스트 회피 영역을 지정할 수
있습니다.

#### Class: `LayoutImageElement`

```ts
/**
 * 이미지 크롭 렌더링. `<x-layout-image>` 커스텀 엘리먼트.
 *
 * @example
 * const img = document.createElement('x-layout-image') as LayoutImageElement;
 * img.data = {
 *   type: 'image',
 *   x: 0, y: 0, width: 800, height: 600,  // 픽셀
 *   dpi: 300,
 *   url: '/sample.png',
 *   textWrapOffset: { top: 2, right: 5, bottom: 2, left: 5 },
 * };
 */
class LayoutImageElement extends HTMLElement
```

#### 메서드

| 메서드 | 시그니처 | 설명 |
|---|---|---|
| `layout()` | `(): void` | DOM/스타일 갱신. |
| `render()` | `(): Promise<void>` | 원본 이미지 로드 후 `<canvas>`에 배치. 캐싱된 이미지가 있으면 동기 `drawImage`만 수행. |

#### 렌더링 모델 — clip-as-crop, 엔진-우선 object-fit

`ImageEngine.displayRect`가 표시 위치/크기의 단일 소스다. DOM(`LayoutImageElement`)은 계산을 수행하지 않고 엔진 결과를 canvas에 표시만 한다.

- `objectFit`이 `'cover'`/`'contain'`/`'fill'`이면: 입력 `x`/`y`/`width`/`height`를 **무시**하고 `objectFit` + `originalWidth`/`originalHeight` + 프레임 크기로 자동 계산한 값으로만 렌더링한다.
- `objectFit`이 `'none'`이면: `x`/`y`/`width`/`height` **입력값을 그대로** 사용해 프레임 내 지정 위치/크기로 배치한다. 생략된 `width`/`height`는 원본 크기(1:1)로 폴백.

캔버스 크기 = 프레임 크기이므로 프레임 밖 영역은 자동으로 clip되어 크롭 효과를 낸다.

| 이름 | 타입 | 단위 | 설명 |
|---|---|---|---|
| `data` | `ImageData` | — | 한 번에 갱신. |
| `engine` | `ImageEngine \| undefined` | — | 이미지 오버랩 엔진 (RGBA 데이터 주입, textWrapMode, textWrapOffset). |
| `x` | `number \| undefined` | mm | 프레임 내 이미지 표시 시작 X. `objectFit: 'none'`일 때만 렌더링 반영. 음수면 프레임 왼쪽으로 치워져 원본 오른쪽이 크롭. `undefined` 시 0. |
| `y` | `number \| undefined` | mm | 프레임 내 이미지 표시 시작 Y. `objectFit: 'none'`일 때만 렌더링 반영. 음수면 프레임 위쪽으로 치워져 원본 아래쪽이 크롭. `undefined` 시 0. |
| `width` | `number \| undefined` | mm | 이미지 표시 너비. `objectFit: 'none'`일 때만 렌더링 반영, `undefined` 시 원본 너비(1:1). |
| `height` | `number \| undefined` | mm | 이미지 표시 높이. `objectFit: 'none'`일 때만 렌더링 반영, `undefined` 시 원본 높이(1:1). |
| `dpi` | `number` | DPI | 캔버스 렌더링 해상도 (mm→canvas px 변환 전용). 원본 메타데이터의 dpi와 무관. |
| `url` | `string \| undefined` | — | 이미지 URL. `urlLoader`가 설정되면 로더를 거쳐 변환. |
| `zIndex` | `number` | — | 렌더링 순서. |
| `textWrapOffset` | `number \| { top?, right?, bottom?, left? }` | mm | 텍스트 회피 패딩. |
| `textWrapMode` | `TextWrapMode` | — | 오버랩 처리 모드 (`'contour'` \| `'frame'` \| `'none'`). 기본값 `'contour'`. `'contour'`=불투명 픽셀 윤곽 따라 흐름, `'frame'`=프레임 rect 기준 회피(투명 영역도 차단), `'none'`=오버랩 회피 없음(텍스트가 이미지 아래에 쓰여짐). | |
| `objectFit` | `ImageObjectFit` | — | object-fit 모드 (`'cover'` \| `'fill'` \| `'contain'` \| `'none'`). `ImageEngine.displayRect`가 표시 위치/크기를 계산하는 단일 소스 — `'cover'`/`'contain'`/`'fill'`은 `x`/`y`/`width`/`height` 입력을 무시하고 자동 계산, `'none'`은 입력값 그대로 사용. 기본값 `'cover'`. |
| `originalWidth` | `number \| undefined` | mm | 원본 이미지 너비 (mm). Place Gun에서 `px / dpi × 25.4`로 변환하여 주입. |
| `originalHeight` | `number \| undefined` | mm | 원본 이미지 높이 (mm). Place Gun에서 `px / dpi × 25.4`로 변환하여 주입. |
| `aiProcessing` (set) | `boolean` | — | AI 처리 중 오버레이 토글. `true` 시 반투명 오버레이 + shimmer/spinner 애니메이션 표시. `pointer-events: auto`로 마우스 이벤트 차단. `data` getter에 포함되지 않는 휘발성 속성 (저장/직렬화 시 제외). `layout()`/`render()` 미호출. |

#### 게터

| 이름 | 타입 | 설명 |
|---|---|---|
| `canvas` | `HTMLCanvasElement \| undefined` | 렌더링된 캔버스. |
| `absLeft` / `absTop` | `number` (mm) | 절대 위치. |
| `absWidth` | `number` (mm) | 절대 너비. `inheritStyle.parentWidth`(부모 editableWidth, 이미 padding 차감됨)을 그대로 사용. 위치 보정은 `relLeft`(`paddingLeft`)에서 처리. |
| `absHeight` | `number` (mm) | 절대 높이. `inheritStyle.parentHeight`를 그대로 사용. |
| `type` | `'image'` | 타입 리터럴. |

#### `textWrapOffset` 사용

- `number` → 4방향 동일.
- `{ top, right, bottom, left }` → 방향별 지정.
- **타원형 감지**: 불투명 픽셀 주변을 `(ndx² + ndy² ≤ 1)` 타원으로 패딩 적용.
  투명 픽셀은 텍스트를 막지 않음.
- `textWrapOffset` 또는 `zIndex` 변경 시 형제 단락을 재렌더링하여
  텍스트가 새 영역을 회피하도록 함.

#### `textWrapMode` 사용

- `'contour'` (기본값): 캔버스 불투명 픽셀 윤곽을 따라 텍스트가 흐른다. 투명 영역은 통과.
- `'frame'`: 이미지를 프레임처럼 취급하여 프레임 rect 기준으로 텍스트가 회피한다. `textWrapOffset` 적용. 투명 영역도 차단.
- `'none'`: 오버랩 회피를 하지 않는다. 텍스트가 이미지 아래에 그대로 쓰여지고 이미지가 그 위를 덮는다. `overlayElements`에서 제외되어 `TextFrameEngine`이 오버랩 요소로 취급하지 않음.
- `textWrapMode` 변경 시 `layout()` + `render()` + 부모 `requestRerenderAffectedTextFrames()` 호출.

#### 이미지 재렌더링 트리거

이미지 캔버스(`absWidth` × `absHeight`)와 크롭 영역(`x`, `y`, `width`, `height`,
`objectFit`)이 바뀌면 `render()`를 다시 호출하여 픽셀을 다시 그려야 한다.
`LayoutImageElement`는 다음 상황에서 자동으로 `render()`를 호출한다.

| 트리거 | 경로 | 비고 |
|---|---|---|
| `data` setter | `layout()` + `render()` | `objectFit`, `x`/`y`/`width`/`height`, `url`, `originalWidth`/`originalHeight` 등 일괄 갱신. URL 변경 시에만 엔진 `rgbaData` 무효화 |
| `x`, `y`, `width`, `height`, `dpi`, `url`, `originalWidth`, `originalHeight` setter | `render()` | 단일 필드 변경 (기존 값과 같으면 no-op). `x`/`y`/`width`/`height`/`originalWidth`/`originalHeight`는 `requestRerenderAffectedTextFrames()`도 호출 — `displayRect`(오버랩 경계)가 이 값들에서 파생되므로 형제 단락 회피 재계산 필요 |
| `objectFit` setter | `render()` + 부모 `requestRerenderAffectedTextFrames()` | 엔진 `_updateEngine`으로 `objectFit` 전달 → 엔진 `displayRect` 재계산 → DOM은 결과를 canvas에 표시 |
| `zIndex`, `textWrapOffset`, `textWrapMode` setter | `layout()` + `render()` + 부모 `requestRerenderAffectedTextFrames()` | 형제 단락 텍스트 회피 재계산 |
| `inheritStyle` setter | `layout()` + `render()` | 상위 frame의 크기/여백 변경 시. `absWidth`/`absHeight`가 `inheritStyle.parentWidth`/`parentHeight`에 의존하므로 캔버스 픽셀을 다시 그려야 함. `_updateEngine()`이 `contentAbsRect`를 재주입하여 엔진 `displayRect` 재계산 |

> **image 자식의 `parentHeight`는 `contentHeight`**: 부모 frame의 `_propagateInheritStyle()`은
> image 자식에 `parentHeight: model.contentHeight`(실제 콘텐츠 높이)를 주입한다.
> `editableHeight`(static frame의 라인 버림 계산)가 아니라 `contentHeight`가 정확한 값이다 —
> `editableHeight`를 쓰면 absolute 프레임 내 이미지가 프레임를 꽉 채우지 못한다. textFrame 자식은
> `parentHeight: editableTextHeight`(텍스트 라인 계산 기준)를 사용한다.

**상위 frame 크기/여백 변경 경로**:

```
frame.width = N  (또는 height/top/left/paddingTop/...)
  → frame.layout()
    → frame._propagateInheritStyle()
      → childImage.inheritStyle = newStyle
        → childImage.layout() + childImage.render()  ← 캔버스 재그리기
  → frame.scheduleRerenderAffectedTextFrames()  ← 형제 단락 텍스트 회피
```

> **참고**: `LayoutFrameElement.scheduleRerenderAffectedTextFrames()`는
> 단락만 수집한다. 자식 image는 `_propagateInheritStyle()` 경로로
> `inheritStyle` setter가 `render()`를 호출하므로 별도 수집이 불필요하다.

#### 이미지 로딩 캐싱 및 깜빡임 방지

> **일반 단락/컬럼 렌더링 최적화는 `docs/PERFORMANCE.md`를 참조.** 이 절은 이미지 특화 로딩/깜빡임 방지 캐싱을 다룬다.

`render()`가 호출될 때마다 `new Image()`를 만들고 `onload`를 기다리면 상위 frame
크기 변경 등 빈번한 재렌더링에서 비효율적이며, 캔버스를 비운 뒤 이미지를 다시
그리는 동안 빈 프레임이 노출되어 깜빡임이 발생한다. `LayoutImageElement`는
두 가지 최적화로 이를 해결한다.

**1. 이미지 캐싱** — 한 번 로드한 `HTMLImageElement`를 재사용

| 내부 필드 | 설명 |
|---|---|
| `_cachedImage` | 로드된 `HTMLImageElement` |
| `_cachedImageSrc` | `_cachedImage`가 로드된 resolved URL (캐시 키) |
| `_imageLoadingPromise` | 진행 중인 로드 Promise. 같은 URL에 대한 동시 `render()` 호출 시 중복 네트워크 요청 방지 |
| `_cachedResolvedUrl` | `_resolveUrl()` 결과 캐시. `url`이 바뀌지 않으면 매 `await` 없이 동기 경로로 진행 |

**2. 깜빡임 방지 렌더링** — 캔버스를 먼저 비우지 않음

| 최적화 | 기존 동작 | 개선 동작 |
|---|---|---|
| 캔버스 초기화 | `render()` 시작 시 `canvas.width = canvas.width`로 전체 초기화 | 초기화 제거. `_drawImage()`에서 필요 시에만 크기 변경 |
| 캔버스 크기 변경 | 매 `render()`마다 `width`/`height` 설정 (내용 지워짐) | 새 크기가 기존과 다를 때만 설정. 같으면 `clearRect` + `drawImage` |
| resolved URL | 매 `render()`마다 `await _resolveUrl()` | `_cachedResolvedUrl`로 캐시. 히트 시 `await` 없음 |
| 캐시 히트 drawImage | `await` 후 `drawImage` | 완전 동기 `drawImage` (빈 프레임 없음) |

**캐시 히트/미스 동작**:

- **히트**: `_cachedImageSrc === resolvedUrl` → 완전 동기 `drawImage`. `await`/네트워크/빈 프레임 없음.
- **미스**: `_loadImage()`로 새 `HTMLImageElement` 로드 → 캐싱 → `drawImage`.

**캐시 무효화 시점** (`_clearImageCache()` 호출):

- `url` setter — 새 URL로 교체 시
- `data` setter — `data.url`이 기존 값과 다를 때
- `disconnectedCallback` — DOM에서 제거 시
- `render()`에서 `resolvedUrl`이 `null`/`undefined`일 때 (로드 불가 상태)

> `urlLoader`가 매번 다른 URL을 반환하는 경우(예: 서명 URL 갱신) 캐시가 계속
> 미스 처리된다. `urlLoader`는 같은 원본 URL에 대해 안정적인 결과를 반환하는
> 것이 권장된다.

#### Object URL 수명주기 (메모리 누수 방지)

`urlLoader`가 `blob:` URL(`URL.createObjectURL()` 결과)을 반환하거나 `url` 자체가
`blob:` 스킴인 경우, `LayoutImageElement`는 해당 Object URL을 추적하여 DOM에서
분리될 때 `URL.revokeObjectURL()`로 해제한다. 이중 등록된 Object URL은 새 URL이
로드될 때 이전 것을 먼저 해제한다.

| 시점 | 동작 |
|---|---|
| `render()`에서 `resolvedUrl.startsWith('blob:')` | `_objectUrl`에 저장. 이전 `_objectUrl`이 있고 새 URL과 다르면 `revokeObjectURL` 호출 |
| `disconnectedCallback` | DOM 분리 시 `_objectUrl`이 있으면 `revokeObjectURL` 후 `undefined`로 초기화 |

> **주의**: 외부 코드에서 `URL.createObjectURL()`로 만든 blob URL을 `url`에
> 전달한 뒤 직접 `revokeObjectURL()`을 호출하면, `LayoutImageElement`가 이미지를
> 로드하기 전에 URL이 무효화될 수 있다. Object URL의 해제는
> `LayoutImageElement`에 위임하거나, 로드 완료 후에 수행해야 한다.

#### 예제

```ts
// 단방향 패딩
img.textWrapOffset = 5;
// 비대칭 패딩
img.textWrapOffset = { top: 2, right: 8, bottom: 2, left: 3 };
```

---

### `<x-layout-table>`

**표 컨테이너**. `<x-layout-frame>`의 `children`에 `TableData`로 지정되면, 부모 frame의
콘텐츠 영역을 가득 채우며 내부를 `colWidths` × 행 높이 그리드로 분할한다.
렌더링·셀 블록 선택·리사이즈·구조 편집(병합/삽입/삭제)에 대한 상세 명세는
`EDITING_TABLE.md`를 참조.

#### Class: `LayoutTableElement`

```ts
class LayoutTableElement extends HTMLElement
```

#### 데이터 프로퍼티 (setter / getter)

| 프로퍼티 | 타입 | 설명 |
|---|---|---|
| `data` | `TableData` | 표 데이터. setter에서 `id`·`colWidths`·`rows`를 설정하고 `layout()` + `render()`를 트리거. ID 기반 diff 재구성. |
| `engine` | `TableEngine \| undefined` | 테이블 그리드 엔진 (rowEngines, cellEngines, gridResolution). |

#### 게터 (계산 프로퍼티)

| 게터 | 타입 | 설명 |
|---|---|---|
| `rows` | `TableRowData[]` | 현재 행 데이터 배열. 리사이즈/구조 편집 후에도 최신값 유지. |
| `colWidths` | `number \| number[] \| undefined` | 컬럼별 너비. `undefined`=자동 균등 분할, `number`=모든 열 동일, `number[]`=개별. |
| `resolvedColWidths` | `number[]` | `resolveTableGrid`로 정규화된 실제 열 너비 배열(mm). |
| `gridResolution` | `GridResolution \| undefined` | 현재 그리드 해석 결과. |
| `keyboardController` | `TableKeyboardController \| null` | 셀 블록 선택·키보드 단축키 컨트롤러. 레이아웃 편집 모드에서 활성. |
| `structureEditor` | `TableStructureEditor \| null` | 행/열 삽입·삭제·병합·분할 외부 API. 레이아웃 편집 모드에서 활성. |
| `inheritStyle` | `InheritStyle \| undefined` | 부모 frame에서 전달받은 상속 스타일. `tr` → `td` → 셀 내부 frame로 전파. |
| `items` | `LayoutTableRowElement[]` | 직계 자식 TR 요소 배열. |
| `type` | `'table'` | 요소 타입 식별자. |
| `zIndex` | `number` | 항상 `0` — 부모 frame의 zIndex를 따르므로 정렬에 영향 없음. |
| `editManager` | `EditManager \| null` | 부모 체인에서 `LayoutPageElement.editManager` 조회. |
| `absLeft` | `number` | 문서 기준 절대 X 좌표(mm). 부모 frame에서 상속. |
| `absTop` | `number` | 문서 기준 절대 Y 좌표(mm). 부모 frame에서 상속. |
| `absWidth` | `number` | 절대 너비(mm). 부모 frame의 콘텐츠 영역 너비. |
| `absHeight` | `number` | 절대 높이(mm). 부모 frame의 콘텐츠 영역 높이. |

#### 메서드

| 메서드 | 시그니처 | 설명 |
|---|---|---|
| `layout()` | `(): void` | 그리드 재계산 + 스타일 적용 + 보더 렌더 + 리사이즈 핸들 + 상속 전파. |
| `render()` | `(): Promise<void>` | 자식 TR의 `render()`를 순차 호출. |
| `appendChildData(child)` | `(child: TableRowData): LayoutTableRowElement` | 새 TR을 생성하여 추가. |
| `removeChildData(id)` | `(id: string): void` | 행을 데이터 기반 제거 (엔진 트리 동기화 포함). |
| `setCellBorder(cellEngine, side, face)` | `(cell: TableCellEngine, side: 'top' \| 'right' \| 'bottom' \| 'left', face: BorderFace): void` | 셀의 한 면 보더를 설정 — 테이블이 **면(face) 단위**로 관리(`TableBorderStore`, hFaces/vFaces). Last-write-wins. |
| `getCellBorder(cellEngine, side)` | `(cell, side): BorderFace \| undefined` | 셀의 면 보더 조회. 병합 셀이 여러 면을 걸치고 값이 섞여 있으면 `undefined`. |
| `resetCellBorder(cellEngine, side)` | `(cell, side): void` | 셀의 한 면을 기본값으로 리셋. |
| `refreshBorder()` | `(): void` | TD/TR 속성 변경을 border 레이어에만 반영 (자식 DOM 재구축 없이). |
| `notifyTablePropertyChange()` | `(): void` | `framePropertyChange` 이벤트 트리거. |

> **보더 소유권 (면 기반)**: 테이블 보더는 셀이 아닌 **테이블이 면 단위로 관리**한다 — `TableBorderStore`가 `hFaces[line][col]`/`vFaces[row][line]` 배열을 보유하고, 셀의 border getter/setter는 스토어에 위임된다. 위치 규칙: 내부 면은 셀 경계 중심(`y/x - width/2`), 외곽은 안쪽으로만 정렬. 보더 데이터는 `TableData.borders`로 직렬화되며, 구 `TableCellData`의 per-cell border 필드는 제거되었다.

#### 그리드 계산

`_layoutStructure()`에서 `resolveTableGrid()` 호출 후 산출된 `rowHeights`/`colWidths`를
원본 데이터에 write-back하여, 이후 `layout()`이 리사이즈된 값을 입력으로 사용하도록 한다.
리사이즈 핸들 드래그 중(`_resizeState` 활성)에는 write-back하지 않는다.

자세한 알고리즘은 `EDITING_TABLE.md` §3 참조.

---

### `<x-layout-tr>`

**표 행**. `<x-layout-table>`의 직계 자식으로, `height`(mm)와 셀 배열을 가진다.

#### Class: `LayoutTableRowElement`

```ts
class LayoutTableRowElement extends HTMLElement
```

#### 데이터 프로퍼티

| 프로퍼티 | 타입 | 설명 |
|---|---|---|
| `data` | `TableRowData` | 행 데이터. `height` + `children`(TableCellData[]). ID 기반 diff 재구성. |
| `height` | `number` | 행 높이(mm). 변경 시 `layout()`. |

#### 게터

| 게터 | 타입 | 설명 |
|---|---|---|
| `rowIndex` | `number` | 0-based 행 인덱스. |
| `rowLabel` | `string` | 행 라벨 (A, B, C, ...). |
| `items` | `LayoutTableCellElement[]` | 직계 자식 TD 요소 배열. |
| `inheritStyle` | `InheritStyle \| undefined` | 부모 table에서 전달받은 상속 스타일. |
| `editManager` | `EditManager \| null` | 부모 체인에서 조회. |
| `absLeft` | `number` | 문서 기준 절대 X 좌표(mm). 부모 table에서 상속. |
| `absTop` | `number` | 문서 기준 절대 Y 좌표(mm). 부모 table의 `absTop` + 자체 `_y`. |
| `absWidth` | `number` | 절대 너비(mm). 자체 `_width`. |
| `absHeight` | `number` | 절대 높이(mm). 자체 `_height`. |

#### 메서드

| 메서드 | 시그니처 | 설명 |
|---|---|---|
| `layout()` | `(): void` | 구조 + 스타일 + 상속 전파 + 자식 TD `layout()`. |
| `render()` | `(): Promise<void>` | 자식 TD의 `render()` 순차 호출. |
| `appendChildData(child)` | `(child: TableCellData): LayoutTableCellElement` | 새 TD 생성하여 추가. |

---

### `<x-layout-td>`

**표 셀**. `<x-layout-tr>`의 자식으로, frame 배치 컨텍스트(`GridCalculatorEngine` `columns=1`)를
가지며 textFrame/image/nested-table을 frame로 감싸서 자식으로 둔다.

#### Class: `LayoutTableCellElement`

```ts
class LayoutTableCellElement extends HTMLElement
```

#### Attributes

| 속성 | 타입 | 설명 |
|---|---|---|
| `colspan` | `number` | 열 병합 수. 기본 1. |
| `rowspan` | `number` | 행 병합 수. 기본 1. |

#### 데이터 프로퍼티

| 프로퍼티 | 타입 | 설명 |
|---|---|---|
| `data` | `TableCellData` | 셀 데이터. `colspan`/`rowspan`/보더/배경/대각선/패딩/`children`(FrameData[]). ID 기반 diff 재구성. |

#### 게터

| 게터 | 타입 | 설명 |
|---|---|---|
| `colspan` | `number` | 열 병합 수. |
| `rowspan` | `number` | 행 병합 수. |
| `borderTopWidth/Color/Style` 등 4면 | `number \| undefined` / `string \| undefined` / `FrameBorderStyle \| undefined` | 셀 경계 보더 — **부모 테이블의 `TableBorderStore`(면 기반)에 위임하는 프록시 게터** (`borderTopWidth`, `borderTopColor`, `borderTopStyle`, 우/하/좌 동일). 셀이 보더를 직접 소유하지 않는다. |
| `backgroundColor` | `string \| undefined` | 배경색 (ColorRegistry CMYK 이름). |
| `backgroundOpacity` | `number \| undefined` | 배경색 투명도 (0~1). |
| `diagonalWidth` | `number` | 대각선 두께 (mm, 0 = 없음). |
| `diagonalColor` | `string \| undefined` | 대각선 색상 (CMYK 이름). |
| `diagonals` | `Array<'tl-br' \| 'tr-bl'> \| undefined` | 대각선 방향. |
| `locked` | `boolean` | 잠금 여부 (조상 frame lock 상속 포함). |
| `paddingTop/Right/Bottom/Left` | `number` | 셀 내부 여백(mm). |
| `cellLabel` | `string` | 셀 라벨 (예: "A1"). |
| `cellLabels` | `string[]` | 병합된 전체 셀 라벨 배열. |
| `model` | `GridCalculatorEngine \| undefined` | 셀 내부 그리드 계산기. |
| `engine` | `TableCellEngine \| undefined` | 테이블 셀 엔진 (FrameEngineParent 구현). |
| `contentType` | `'frame' \| 'text-frame' \| 'image' \| 'table' \| undefined` | 첫 번째 자식 frame의 콘텐츠 타입. |
| `contentElement` | `LayoutFrameElement \| LayoutTextFrameElement \| LayoutImageElement \| LayoutTableElement \| null` | 가장 깊은 콘텐츠 요소. |
| `items` | `LayoutFrameElement[]` | 직계 자식 frame 요소 배열. |
| `inheritStyle` | `InheritStyle \| undefined` | 부모 tr에서 전달받은 상속 스타일. |
| `editManager` | `EditManager \| null` | 부모 체인에서 조회. |
| `absLeft` | `number` | 문서 기준 절대 X 좌표(mm). 부모 TR의 `absLeft` + 자체 `_x`. |
| `absTop` | `number` | 문서 기준 절대 Y 좌표(mm). 부모 TR의 `absTop` + 자체 `_y`. |
| `absWidth` | `number` | 절대 너비(mm). 자체 `_width`. |
| `absHeight` | `number` | 절대 높이(mm). 자체 `_height`. |

#### 메서드

| 메서드 | 시그니처 | 설명 |
|---|---|---|
| `layout()` | `(): void` | 구조 + 스타일 + 대각선 + placeholder border + 상속 전파 + 자식 frame `layout()`. |
| `render()` | `(): Promise<void>` | 자식 frame의 `render()` 순차 호출. |
| `appendChildData(child)` | `(child: FrameData): LayoutFrameElement` | 새 frame 생성하여 추가. |

#### Placeholder border

보더가 선언되지 않은 면에 회색(`#aaaaaa`) 점선 placeholder border를 렌더링한다.
`EditManager.showPlaceholderBorders`가 `false`면 렌더링하지 않는다. 자세한 내용은 `EDITING_TABLE.md` 참조.

> **우선순위**: `selected` > `hovered` > `reparent-target` > placeholder. frame는 CSS attribute selector로 해당 상태일 때 placeholder 규칙이 제외되며, td는 `_renderPlaceholderBorder()`가 해당 속성을 감지해 div를 제거한다. 즉, 선택/호버/리페런트 타겟 상태에서는 placeholder border가 표시되지 않고 실제 상태 표시(outline)만 보인다. selected와 hovered가 동시에 있으면 selected(빨간 실선)가 우선한다.

---

### `<x-layout-column>`

**단락 내부의 실제 텍스트 컬럼**. `LayoutTextFrameElement`가 `TextFrameEngine`의
`columnContents[i]`를 소비하여 생성합니다. 외부에서 직접 만들지 않습니다.

#### Class: `LayoutColumnElement`

```ts
class LayoutColumnElement extends HTMLElement
```

#### Attributes

| 속성 | 타입 | 설명 |
|---|---|---|
| `index` | `number` | 컬럼 인덱스 (0-based). |

#### 게터

| 이름 | 타입 | 설명 |
|---|---|---|
| `index` | `number \| undefined` | 컬럼 인덱스. |
| `left` / `top` (mm) | `number` | 부모 단락 내 상대 위치. |
| `absLeft` / `absTop` (mm) | `number` | 루트 기준 절대 위치. |
| `model` | `TextFrameEngine \| undefined` | 부모 단락의 모델. |
| `parentElement` | `LayoutTextFrameElement` | 부모 단락. |
| `zIndex` | `0` | 항상 0. |
| `type` | `'column'` | 타입 리터럴. |
| `visibleLineCount` | `number` | shadow DOM 내 `display: none`이 아닌 line div의 수. `renderText()`가 오버플로우된 줄을 `display: none`으로 숨기므로 실제로 화면에 보이는 줄 수만 센다. textFrame 자체 `textStyle.fontSize`와 `paragraphStyle.lineGap` 기반의 `lineHeight`로 렌더링된 결과이므로 document 기본 스타일이 아닌 textFrame 자체 스타일 기반이다. 외부 코드는 이 게터를 통해 캡슐화된 가시 라인 수만 가져올 수 있어 shadow DOM 내부 구조를 직접 순회할 필요가 없다. |

#### 메서드

| 메서드 | 시그니처 | 설명 |
|---|---|---|
| `renderText()` | `(): void` | `data-source-offset` 키로 diff 렌더링. 기존 span 재사용. |

> **Note**: `<x-layout-column>`은 `LayoutTextFrameElement`가 관리하며, 직접 생성하지
> 마세요. `textFrame.data`를 변경하면 `render()`가 자동으로 컬럼 DOM을 갱신합니다.

---

### `<x-layout-guide-column>`

**텍스트 줄 위치 가이드**. 편집 모드에서 텍스트 줄의 위치/높이를 시각적으로 보여주는
오버레이입니다.

각 가이드 라인은 `position: absolute`로 `top: ${lineHeight * j}mm` 위치에 배치된다.
flexbox `gap`으로 라인 간격을 구현하면 브라우저의 mm→px 하위픽셀 변환
오차가 라인이 아래로 갈수록 누적되어 static frame의 수학적 `top` 계산(`lineHeight * top`)과
어긋나므로, absolute positioning으로 계산식과 정확히 일치시킨다.

> **`pointer-events: none`**: 가이드 컬럼 오버레이 전체는 마우스 이벤트를 받지 않는다.
> 문서 캔버스 위에 겹쳐 렌더링되지만 wheel 스크롤·클릭·드래그를 가로채지 않아
> 아래 레이어의 편집 조작이 그대로 통과된다.

#### Class: `LayoutGuideColumnElement`

```ts
class LayoutGuideColumnElement extends HTMLElement
```

#### 데이터 프로퍼티

| 이름 | 타입 | 단위 | 설명 |
|---|---|---|---|
| `rect` | `Rect` | mm | 한 번에 위치/크기 갱신. |
| `left` / `top` | `number` | mm | 위치. |
| `width` / `height` | `number` | mm | 크기. |
| `fontSize` | `number` | mm | 가이드 라인 높이 (글자 크기). |
| `lineHeight` | `number` | mm | 라인 간격. |
| `visible` | `boolean` | — | 표시 여부. |
| `data` (get) | `GuideColumnData` | — | 데이터 직렬화. |

#### 예제

```ts
const guide = document.createElement('x-layout-guide-column') as LayoutGuideColumnElement;
guide.rect = { x1: 10, y1: 10, x2: 100, y2: 200 };  // mm
guide.fontSize = 4;
guide.lineHeight = 5;
guide.visible = true;
document.body.appendChild(guide);
```

---

### `<x-layout-cursor>`

**편집 커서 오버레이**. `TextEditController`가 단락 shadow DOM에 추가하는 1px 폭의
세로 라인입니다. 깜빡임 없음.

#### Class: `LayoutCursorElement`

```ts
/**
 * 편집 커서. `<x-layout-cursor>` 커스텀 엘리먼트.
 *
 * 좌표는 단락 로컬(px) 기준이다. `pointer-events: none`.
 * `requestAnimationFrame`을 통해 변경을 디바운스한다.
 */
class LayoutCursorElement extends HTMLElement
```

#### 데이터 프로퍼티

| 이름 | 타입 | 단위 | 설명 |
|---|---|---|---|
| `top` | `number` | px | 단락 로컬 좌표. |
| `left` | `number` | px | 단락 로컬 좌표. |
| `height` | `number` | px | 커서 높이. |
| `visible` | `boolean` | — | 표시 여부. |

> **자동 관리**: `TextEditController`가 마우스/키보드 이벤트에 따라 `top`/`left`/`height`를
> 갱신합니다. 직접 조작할 필요는 없습니다.

---

### `<x-layout-selection>`

**선택 영역 하이라이트 오버레이**. `TextEditController`가 관리합니다.

#### Class: `LayoutSelectionElement`

```ts
/**
 * 선택 영역 하이라이트. `<x-layout-selection>` 커스텀 엘리먼트.
 *
 * 모든 좌표는 단락 로컬(px) 기준.
 */
class LayoutSelectionElement extends HTMLElement
```

#### 메서드

| 메서드 | 시그니처 | 설명 |
|---|---|---|
| `setRanges(ranges)` | `(ranges: { top, left, width, height }[]): void` | 하이라이트 영역을 설정. 빈 배열이면 모두 제거. |

#### 내부 동작

- 사각형 풀(`_pool`)을 유지하며, `setRanges` 호출 시 기존 사각형을 재사용하거나 새로 생성.
- 각 사각형의 색상은 `rgba(0, 100, 200, 0.3)`.

---

## Core / Engine

> 상세 API는 [`ENGINE.md`](./ENGINE.md)를 참고하세요.

### `GridCalculatorEngine`

문서/프레임 단위의 컬럼 그리드 좌표를 계산하는 순수 엔진.

```ts
class GridCalculatorEngine {
  static create(data: GridCalculatorEngineOptions, ppm?: number): GridCalculatorEngine;

  get ppm: number;
  get textStyle: TextStyle;
  get paragraphStyle: ParagraphStyle;
  get columnCount: number;
  get columnCoords: GridRect[];      // 각 컬럼의 (x1, y1, x2, y2)
  get columnWidth: number[];          // 각 컬럼의 폭
  get gaps: number[];                 // 컬럼 간 간격
  get lineHeight: number;             // fontSize × lineGap
  get lineGapMode: 'ratio' | 'fixed' | 'fixed-min';  // 행간 모드 (문서 수준 paragraphStyle에서 결정)
  get editableWidth: number;          // mm
  get editableHeight: number;         // mm (lineHeight의 정수 배로 내림)
  get editableTextHeight: number;     // height - paddingTop - paddingBottom (마지막 라인 fontSize 규칙 반영)
  get contentHeight: number;          // mm
  get fontSize: number;               // 상속 또는 기본값 (4)
  get lineGap: number;                // 상속 또는 기본값 (1.25)

  set data(data: GridCalculatorEngineOptions): void;
  set ppm(v: number): void;
}
```

#### 팩토리

```ts
/**
 * GridCalculatorEngine 인스턴스를 생성한다. `new` 직접 사용 금지.
 *
 * @param data - width, height, padding, columns, gap, paragraphStyle, textStyle, isFrame
 * @param ppm - pixels-per-mm (옵셔널, 브라우저 화면 렌더링용)
 * @returns 새 GridCalculatorEngine 인스턴스
 *
 * @example
 * const grid = GridCalculatorEngine.create({
 *   width: 210, height: 297,
 *   paddingTop: 10, paddingLeft: 10, paddingRight: 10, paddingBottom: 10,
 *   columns: 6, gap: 3,
 *   paragraphStyle: { lineGap: 1.2 },
 *   textStyle: { fontSize: 4 },
 *   isFrame: false,
 * }, 3.78);
 */
static create(data: GridCalculatorEngineOptions, ppm?: number): GridCalculatorEngine;
```

> **ppm은 옵셔널** — 엔진 연산은 mm 단위로만 동작하므로 Node.js에서는 생략 가능.

#### `GridCalculatorEngineOptions`

```ts
interface GridCalculatorEngineOptions {
  width: number;
  height: number;
  columns: number | number[];      // 컬럼 수 또는 명시적 너비 배열
  gap: number | number[];          // 컬럼 간격 또는 명시적 간격 배열
  paddingTop?: number;
  paddingRight?: number;
  paddingBottom?: number;
  paddingLeft?: number;
  paragraphStyle: ParagraphStyle;
  textStyle: TextStyle;
  isFrame?: boolean;                 // 프레임 레벨 여부 (기본 false)
}
```

#### 사용 예제

```ts
const grid = GridCalculatorEngine.create({
  width: 210, height: 297,
  paddingTop: 10, paddingLeft: 10, paddingRight: 10, paddingBottom: 10,
  columns: 6, gap: 3,
  paragraphStyle: { lineGap: 1.2 },
  textStyle: { fontSize: 4 },
  isFrame: false,
});

console.log(grid.columnCoords);    // GridRect[6]
console.log(grid.editableWidth);   // 190 - 3*5 = 175 (mm)
console.log(grid.lineHeight);      // 4 × 1.2 = 4.8 (mm)
```

---

### `TextFrameEngine`

다중 컬럼 텍스트 래핑, 오버랩 회피, 스타일 생성, 커서/오프셋 쿼리를 담당하는 순수 엔진.

```ts
class TextFrameEngine {
  static create(data: TextFrameEngineData): TextFrameEngine;

  // 렌더링 파이프라인
  layoutStructure(): void;
  layoutText(): void;
  resetIncrementalState(): void;

  // 스타일 생성
  genColumnStyle(idx: number): Partial<CSSStyleDeclaration>;
  genLineStyle(columnIndex?: number, lineIndex?: number): Partial<CSSStyleDeclaration>;
  genPartStyle(): Partial<CSSStyleDeclaration>;
  genCharStyle: (char: string, inlineStyle?: TextInlineStyle, lineMaxFontSize?: number) => Partial<CSSStyleDeclaration>;
  genCharInnerStyle: (inlineStyle?: TextInlineStyle) => Partial<CSSStyleDeclaration>;
  genCharStyleFlat: (char: string, inlineStyle?: TextInlineStyle, lineMaxFontSize?: number) => Partial<CSSStyleDeclaration>;
  genCharStyleFlatCss: (char: string, inlineStyle?: TextInlineStyle, lineMaxFontSize?: number) => string;  // CSS 문자열 직렬화 (LRU 캐시)

  // 문자 폭
  getCharWidths: (char: string, inlineStyle?: TextInlineStyle) => { rawWidth, swidth, widthRatio };

  // 엔진 쿼리 API (mm 단위)
  getCharRect(sourceOffset: number): MmRect | null;
  getOffsetFromPoint(xMm: number, yMm: number): CursorPosition | null;
  getCursorPlacement(sourceOffset: number, preferLineEnd?: boolean): CursorPlacement | null;
  getSelectionRects(startOffset: number, endOffset: number): MmRect[];
  getLineMaxFontSize(columnIndex: number, lineIndex: number): number;

  // 게터
  get data: TextFrameEngineData;
  get inheritStyle: InheritStyle;
  get textContent: string | (string | TextInlineData)[];
  get plainText: string;               // 평문 (참조 단위 캐시)
  get contents: TextInlineData[][];
  get textStyle: TextStyle;
  get paragraphStyle: ParagraphStyle;
  get columnCount: number;
  get columnContents: TextLineData[][];
  get gaps: number[];
  get baseLineHeight: number;          // 기본 라인 높이 (mm)
  get overflow: number;
  get hasOverflow: boolean;
  get totalChars: number;
  get visibleChars: number;
  get cursorLineRanges: CursorLineRange[][];  // 라인 경계 단일 소스
  get cursorLineCount: number;
  get maxVisibleCursorOffset: number;
  get previousLineCount: number;
  get previousOverflow: number;
  get widthRatio: number;
  get spaceRatio: number;
  get columnWidths: number[];
  get scale: number;
  get textWrapMode: TextFrameWrapMode;
  get printPostData: PrintPostData[];
  get hasLayoutCache: boolean;
  get hasPendingChanges: boolean;
  get drawList: TextFrameDrawList;     // canvas 드로잉 명령 (mm — TEXT_ENGINE.md §28.2)
  get dirty: boolean;

  // 세터
  set data(options: TextFrameEngineData): void;
  set inheritStyle(value: InheritStyle): void;
  set textContent(value: string | (string | TextInlineData)[]): void;
  set caretHint(value: number | undefined): void;  // prefix 캐시 힌트 (타이핑 핫패스)
  set textWrapMode(v: TextFrameWrapMode): void;
  set scale(v: number): void;

  // 참조 신선화 (스레딩 전용 — 배치·캐시·dirty 불변)
  refreshStoryReference(value: string | (string | TextInlineData)[]): void;
}
```

#### `refreshStoryReference(value)`

텍스트 콘텐츠의 **참조만** 교체한다 — `textContent` setter가 세우는 `_dirty`·
파생 배치 무효화를 우회한다. `StoryEngine` 범위-증명 스킵 프레임의 구 story
참조를 현재 story로 신선화하는 전용 경로 (A-6 — 호출자는 slice 불변을 보증).
참조 키 없는 직접 유도 메모(`_plainTextCache`·`_styleRuns`)만 무효화하고
`_layoutCache`·`_dirty`는 보존해 스킵 판정을 유지한다.
검증: `scripts/verify-story-reference-refresh.mjs`.

#### `TextFrameEngineData`

```ts
interface TextFrameEngineData {
  content: string;
  column: number | number[];
  gap: number | number[];
  paragraphStyle: ParagraphStyle;
  textStyle: TextStyle;
  inheritStyle: InheritStyle;
  overlayEngines: FrameEngine[];
  parentAbsRect: AbsRect;
  resources: EngineResources;
}
```

#### 엔진 쿼리 API

`TextFrameEngine`은 DOM 없이 mm 단위로 커서/오프셋 쿼리를 수행할 수 있다.

- `getCharRect(sourceOffset)`: 특정 오프셋의 문자 rect를 mm 단위로 반환
- `getOffsetFromPoint(xMm, yMm)`: mm 좌표에서 가장 가까운 오프셋 반환
- `getCursorPlacement(sourceOffset, preferLineEnd?)`: 커서 배치 정보 반환

이 API는 브라우저 텍스트 편집의 단일 경로다 — `TextEditCoordinateMapper`의
구 기능 플래그(`useEngineCoordinateQueries`)와 DOM 배치 맵은 전환 완료 후 소거되었다
(2026-09-16, EDITING_TEXT.md §3.5.1).

#### `columnContents`

`TextLineData[][]` — 컬럼별 줄 데이터. `LayoutColumnElement`가 이 데이터를 소비하여
DOM을 만듭니다. **읽기 전용**으로 취급하세요.

#### `overflow`

컨테이너 밖으로 밀려난(잘린) 문자 수. `> 0`이면 `textFrame`가 `render-error` 이벤트를
디스패치합니다. 마지막 컬럼에서만 집계됩니다.

#### `hasOverflow`

`overflow > 0`과 동일하지만 boolean으로 제공됩니다.

#### `totalChars`

입력된 텍스트의 총 문자 수 (`\n` 제외). `textContent`가 문자열이면 `string.length`에서
`\n`을 뺀 값, 배열이면 각 블록 `content`의 `\n` 제외 길이 합산.

#### `visibleChars`

컬럼 영역 내에 실제로 보이는(visible) 문자 수. `_layoutTextIntoColumns`가 산출한
`columnContents`에서 컬럼 유효 높이를 초과하지 않는 라인의 part content 길이를 합산합니다.
오버플로우로 숨겨진 라인의 문자는 제외됩니다.

visible 판정 기준은 `effectiveColumnHeight = parentHeight + (lineHeight - fontSize)`이며,
한 번 overflow가 발생하면 이후 라인은 모두 overflow로 처리합니다.

> **참고**: `totalChars - visibleChars`와 `overflow`의 값이 다를 수 있습니다.
> `overflow`는 마지막 컬럼에서만 집계되지만, `totalChars - visibleChars`는 모든 컬럼의
> visible하지 않은 문자를 포함합니다.

#### 예제

```ts
const engine = TextFrameEngine.create({
  content: 'Hello, world!',
  column: 3, gap: 3,
  paragraphStyle: { lineGap: 1.2, textAlign: 'justify' },
  textStyle: { fontSize: 4, fontFamily: 'Myoungjo', color: 'black' },
  inheritStyle: { parentWidth: 100, parentHeight: 200, fontSize: 4 },
  overlayEngines: [],
  parentAbsRect: { absLeft: 0, absTop: 0, absWidth: 100, absHeight: 200 },
  resources: { ppm: 3.78, fontLoader, colorRegistry },
});

engine.layoutStructure();
engine.layoutText();

console.log(engine.columnContents); // TextLineData[][]
console.log(engine.overflow);        // 0
console.log(engine.getCharRect(0));  // MmRect | null
```

---

### `FrameEngine`

프레임 절대 좌표/오버랩 요소 계산 엔진.

```ts
class FrameEngine {
  static create(data: FrameData, parent: FrameEngineParent): FrameEngine;

  get data: FrameData;
  get extractData: FrameData;
  get parent: FrameEngineParent;
  get position: 'static' | 'absolute';
  get left: number;
  get top: number;
  get width: number;
  get height: number;
  get zIndex: number;
  get role: FrameRole;
  get paddingTop/Right/Bottom/Left: number;
  get relLeft: number;
  get relTop: number;
  get absLeft: number;
  get absTop: number;
  get absWidth: number;
  get absHeight: number;
  get absRect: AbsRect;
  get contentType: 'image' | 'text-frame' | 'table' | null;
  get contentElement: ImageEngine | TextFrameEngine | TableEngine | null;
  get overlayElements: FrameEngine[];
  get childEngines: (FrameEngine | ImageEngine | TextFrameEngine | TableEngine)[];
  get childFrameEngines: FrameEngine[];
  get gridCalculator: GridCalculatorEngine | null;
  get isDocument: false;
  get printPostData: PrintPostData[];

  set data(d: FrameData): void;
  set parent(p: FrameEngineParent): void;
  set childEngines(engines: (FrameEngine | ImageEngine | TextFrameEngine | TableEngine)[]): void;
  set gridCalculator(calc: GridCalculatorEngine | null): void;

  layout(
    ctx: FrameBuildContext,
    childrenData: FrameData[] | TextFrameData | TextData | ImageData | TableData | undefined,
    resources?: EngineResources,
    docStyle?: { paragraphStyle: ParagraphStyle; textStyle: TextStyle },
  ): void;
}

type FrameEngineParent = PageEngine | FrameEngine | TableCellEngine;
```

---

### `PageEngine`

문서 루트 엔진. ppm, 폰트, 색상 리소스를 주입받아 하위 엔진으로 전파.

```ts
class PageEngine {
  static create(
    data: PageData,
    fontLoader: FontLoaderEngine,
    colorRegistry: ColorRegistryEngine,
    ppm?: number,
  ): PageEngine;

  get data: PageData;
  get extractData: PageData;
  get ppm: number;
  get width: number;
  get height: number;
  get paddingTop/Right/Bottom/Left: number;
  get gridCalculator: GridCalculatorEngine;
  get childFrameEngines: FrameEngine[];
  get absRect: AbsRect;
  get isDocument: true;
  get overlayElements: [];
  get resources: { ppm, fontLoader, colorRegistry };
  get printPostData: PrintPostData[];

  set data(d: PageData): void;
  set ppm(v: number): void;
  set childFrameEngines(engines: FrameEngine[]): void;

  layout(childrenData?: FrameData[]): void;  // childrenData로 전체 엔진 트리 자동 구축. _data.children 사용 안 함
  ensureCommitted(): void;  // 명시적 스냅샷 경계: 트리 전체의 개별 setter pending 변경을 타입별 커밋 (Frame/Image→layout, TextFrame 건너뜀, Table→layout + buildCellFrameEngines). hasPendingChanges인 편집 중 단락은 편집 파이프라인 소유이므로 skip. dirty 없으면 O(1) 반환
}
```

> **ppm은 옵셔널** — Node.js에서 DOM 없이 연산할 때 생략 가능. `layout(childrenData)`에 자식 프레임 데이터 배열을 전달하면 전체 트리 구축.
>
> **dirty 계약**: 개별 setter는 `_dirty`만 설정하고 `extractData`/`printPostData` 조회 시 `DirtyPendingError`(`e.name === 'DirtyPendingError'`로 판별 가능)를 throw한다 — 읽기는 자가 치유하지 않는다. 일관 스냅샷이 필요한 소비자(저장/내보내기/print)는 읽기 전에 `ensureCommitted()`를 호출한다. `engine.layout()` 등 커밋 연산 후에는 조회가 정상화된다.

> **스레딩**: `PageData.stories`가 정의되면 `layout()` 종료 시 스레드 프레임이 순차 feed-forward 배치된다 (`StoryEngine` 위임). head 프레임이 story 전체를 소유하고 후속 프레임은 `contentFrom` 이후부터 배치된다. 상세: `TEXT_ENGINE.md` §26, 검증: `scripts/verify-threading.mjs`.

---

### `StoryEngine`

문서 스레드의 순차 feed-forward 배치 오케스트레이터 (Node.js 호환).

```ts
class StoryEngine {
  static create(): StoryEngine;

  // 문서 stories를 프레임 순서대로 배치한다.
  // head = story 전체 소유 → layoutText → tail 슬라이싱 → 다음 프레임 주입.
  layoutThreads(
    stories: StoryData[],
    findEngineById: (id: string) => { extractData?: unknown } | undefined,
  ): StoryLayoutResult[];

  static validate(stories: StoryData[] | undefined): StoryData[];  // 중복 프레임/빈 스레드 필터
}

interface StoryLayoutResult {
  threadId?: string;
  textFrames: string[];      // 배치 완료된 프레임 문단 id 목록
  oversetAt?: string;    // 수용되지 않은 tail이 남은 마지막 프레임 id
}

function sliceInlineContent(
  content: string | (string | TextInlineData)[] | undefined,
  start: number,
  end: number,
): (string | TextInlineData)[];  // plain 오프셋 범위 슬라이싱 (런 경계 보존)
```

---

### `TextFrameEngine` 스레딩 API 추가

```ts
class TextFrameEngine {
  get isThreadtextFrame: boolean;            // 문서 스레드에 등록된 프레임 여부
  get isThreadTail: boolean;             // 체인 마지막(또는 소진 지점) 프레임 여부.
                                         // 중간 프레임의 overflow는 소비되므로 빨간
                                         // 테두리/render-error는 tail에서만 발동.
  get contentFrom: number;               // 배치 시작 plain 오프셋 (0 = 전체 배치)
  get overflowContentFrom: number;       // tail 시작 story plain 오프셋. tail 없으면 -1
  get overflowContent: (string | TextInlineData)[];  // tail 콘텐츠 (런 경계 보존)

  updateThreadContext(ctx: {
    contentFrom?: number;
    isThreadtextFrame?: boolean;
    threadTail?: boolean;
  }): void;
  // 문서 스레드 feed-forward 패스가 호출. contentFrom/isThreadtextFrame 변경 시
  // _layoutCache/_prefixCache 무효화. threadTail은 표시 전용 시맨틱이라
  // 캐시를 무효화하지 않는다.
}
```

> **타이핑 전파**: `PageEngine.relayoutThreads(sourcetextFrameIds?, pinnedtextFrameIds?, force?)` —
> 편집 프레임 id 집합을 전달하면 `_writebackThreadStory`가 소스 프레임의
> `textContent`를 소속 thread의 story(`content`)에 기록한 뒤 체인을 재배치한다.
> story writeback은 엔진이 소유한다 (엔진-우선 원칙). DOM `LayoutPageElement`는
> `requestThreadRelayout(sourcetextFrameId, force?)`로 이 경로를 예약(마이크로태스크 통합)한다.
> `force=true`는 `_committedByThread` 재사용과 `_lastInputByThread` 스킵을 모두 우회한다 —
> 프레임 리사이즈·패딩은 story 참조·`contentFrom` 연쇄를 바꾸지 않아 참조 동등성 스킵이
> 변경을 감지하지 못하기 때문이다. 연속 리사이즈의 force 요청은 microtask에서 OR로 승격되어
> 재배치 1회로 통합된다.
>
> **범위-증명 스킵 (§4.6)**: 키스트로크 시 `_writebackThreadStory`가 구 story vs
> 소스 `textContent`의 평문 공간 prefix/suffix 비교로 편집 범위 `[Ps, Pe)`를
> 산출하고, `committedTail(F) < Ps`인 프레임(레이아웃 캐시 보유, 최후 프레임 제외,
> `pinnedtextFrameIds` 제외)의 재주입·`layoutText`를 스킵한다 — O(체인 전체) →
> O(편집점 이후). 스킵 프레임은 step-1에서 `refreshStoryReference`로 참조가
> 이미 신선하다 (구 story 참조 소멸 — A-6). 스킵 프레임을 편집 소스로 삼기
> 전에는 `ensureThreadtextFramesFresh(ids): boolean`으로 DOM 렌더·textarea/runMap
> 동기를 수행해야 한다 (true 반환 시 호출자는 focused 문단을 flush해야 한다 —
> `EditManager.focusTextFrame` 참조).

---

### `ImageEngine`

이미지 오버랩 판정 엔진. RGBA 데이터 주입 방식.

```ts
class ImageEngine {
  static create(data: ImageEngineData): ImageEngine;

  get data: ImageEngineData;
  get extractData: ImageData;              // x/y/width/height는 displayRect 파생값
  get rgbaData: RgbaData | null;           // 오버랩 판정의 픽셀 진실
  get displayRect: AbsRect;                // 표시 위치/크기 모드별 단일 소스
  get contentAbsRect: AbsRect;             // 콘텐츠 영역 절대 rect
  get textWrapMode: TextWrapMode;
  get textWrapOffset: number | { top?, right?, bottom?, left? } | undefined;
  get dpi: number;

  set data(d: ImageEngineData): void;
  set rgbaData(input: RgbaData | null): void;

  computeTextWrap(lineRectMm: MmRect): TextWrapResult;   // displayRect 기준 — imgRectMm 파라미터 제거
  layout(): { cropRectMm: AbsRect; displayRectMm: AbsRect };
  buildPrintPostData(absRect: AbsRect): PrintPostData[];
}

interface RgbaData { data: Uint8Array; width: number; height: number }
```

---

### `TableEngine`

테이블 그리드 해석 엔진.

```ts
class TableEngine {
  static create(data: TableData, parentFrame: FrameEngine): TableEngine;

  get data: TableData;
  get extractData: TableData;
  get gridResolution: GridResolution | null;
  get rowEngines: TableRowEngine[];
  get cellEngines: TableCellEngine[];
  get parentFrame: FrameEngine;

  set data(d: TableData): void;

  layout(rowsData?: TableRowData[]): void;
}

class TableCellEngine implements FrameEngineParent {
  get absRect: AbsRect;
  get isDocument: false;
  get gridCalculator: null;
  get overlayElements: [];
  get childFrameEngines: FrameEngine[];
  get frameEngine: FrameEngine | undefined;
  get x/y/width/height: number;
  setCellMetrics(x, y, width, height, cellLabel, labels): void;
}

class TableRowEngine {
  get y/height/rowIndex: number;
  get id: string | undefined;
  get cellEngines: TableCellEngine[];
  setRowMetrics(y, height, _contentWidth, rowIndex, rowLabel, id?): void;
}
```

---

### `FontLoaderEngineImpl`

Node.js 호환 폰트 로더. `FontFace`/`fetch` 없이 동작. `opentype.js` 기반.

```ts
class FontLoaderEngineImpl implements FontLoaderEngine {
  static create(): FontLoaderEngineImpl;

  get ready: boolean;

  async init(fonts: Font[]): Promise<void>;
  getParsedFont(fontName?: string): ParsedFont | null;
  getFontFamily(fontName?: string): string;
}
```

---

### `ColorRegistryEngineImpl`

Node.js 호환 색상 레지스트리. `fetch` 없이 동작.

```ts
class ColorRegistryEngineImpl implements ColorRegistryEngine {
  static create(): ColorRegistryEngineImpl;

  get ready: boolean;

  init(colorSet: CMYKColorSet): void;
  getCSSColor(name: string): string;
  getOpacityHex(opacity: number): string;
  get(name: string): CMYKColor;  // { c, m, y, k }
}
```

---

### 순수 오버랩 함수

`src/engine/overlap-engine.ts`에서 내보내는 순수 함수들. DOM 의존성 없음.

```ts
// AABB 교차 판정
function checkTextWrapMm(a: AbsRect, b: AbsRect): boolean;

// 오버랩 크기 계산 (이미지 RGBA, textWrapMode, textWrapOffset 지원)
function computeTextWrapSizeMm(lineRectMm: MmRect, overlay: TextWrapInput): TextWrapResult;

// 인접 오버랩 파트 머지
function mergeTextWrapParts(parts: TextWrapParts[]): TextWrapParts[];
```

---

### `GridRect`

```ts
type GridRect = {
  /** 좌측 경계 (mm) */
  x1: number;
  /** 상단 경계 (mm) */
  y1: number;
  /** 우측 경계 (mm) */
  x2: number;
  /** 하단 경계 (mm) */
  y2: number;
};
```

`GridCalculatorEngine.columnCoords`의 원소 타입. 가이드 컬럼의 위치 지정에도 사용됩니다.

---

## Resource Managers

### `ColorRegistry`

CMYK 색상 데이터 로드 + RGB 변환 + CSS 변수 주입을 관리하는 **싱글톤**.

```ts
class ColorRegistry {
  static getInstance(): ColorRegistry;
  static registerLoader(loader: ColorLoaderFn): void;
  static resetLoader(): void;

  init(colorSet?: CMYKColorSet): Promise<ColorMap[]>;
  getCSSColor(name: string): string;
  get(name: string): CMYKColor;
  get colorMap: ColorMap[];
  get ready: boolean;
}

type ColorLoaderFn = () => Promise<CMYKColorSet>;
```

#### 정적 메서드

```ts
/**
 * 싱글톤 인스턴스 반환.
 */
static getInstance(): ColorRegistry;
```

```ts
/**
 * 커스텀 색상 로더 등록. 기본 `fetch('color.json')` 대신 사용.
 *
 * @param loader - CMYKColorSet을 반환하는 비동기 함수
 *
 * @example
 * ColorRegistry.registerLoader(async () => {
 *   const res = await fetch('/api/v1/colors');
 *   return res.json() as Promise<CMYKColorSet>;
 * });
 */
static registerLoader(loader: ColorLoaderFn): void;
```

```ts
/**
 * 커스텀 로더 제거. 기본 `fetch('color.json')`로 복귀.
 */
static resetLoader(): void;
```

#### 인스턴스 메서드

```ts
/**
 * 색상 데이터를 로드하고 CSS 변수를 주입.
 *
 * - `_loadServer()` (커스텀 로더 또는 `color.json` fetch)
 * - 외부 데이터 주입 시: `colorSet` 인자 직접 사용
 * - stylesheet이 없으면 (SSR/test) `_ready = true`만 설정하고 colorMap은 반환
 *
 * @param colorSet - 외부 데이터 주입 시 사용할 CMYKColorSet
 * @returns ColorMap[] (RGB-CMYK 쌍)
 * @throws {Error} 외부 데이터 주입 시 `colorSet`이 없을 때
 *
 * @example
 * // 기본 사용
 * await ColorRegistry.getInstance().init();
 *
 * // 외부 데이터 주입
 * await ColorRegistry.getInstance().init({ black: { c:0, m:0, y:0, k:255 } });
 */
async init(colorSet?: CMYKColorSet): Promise<ColorMap[]>;
```

```ts
/**
 * CSS 색상 문자열 반환.
 *
 * 등록된 색상 이름이면 해당 색상의 `#RRGGBB` hex 문자열을 반환한다.
 * 등록되지 않은 이름이나 CSS 색상 문자열(`#000`, `rgb(...)`)은
 * 기본 색상 hex로 폴백된다. 스타일 필드(`TextStyle.color`,
 * `FrameData.backgroundColor` 등)에는 등록된 색상 이름만 사용해야 한다.
 *
 * 반환값이 hex 문자열이므로 `getOpacityHex()`로 생성한 2자리 alpha hex를
 * 뒤에 결합하여 `#RRGGBBAA` 형태의 투명도 포함 색상을 만들 수 있다.
 *
 * @param name - CMYKColorSet에 등록된 색상 이름
 * @returns `#RRGGBB` hex 문자열. 등록되지 않은 이름은 기본 색상 hex
 * @throws {Error} `ready === false`일 때
 *
 * @example
 * const bg = registry.getCSSColor('red');
 * // → '#FF0000'
 *
 * registry.getCSSColor('#000000');   // → 기본 색상 hex (폴백)
 * registry.getCSSColor('unknown');   // → 기본 색상 hex (폴백)
 *
 * // 투명도 결합
 * const bg50 = registry.getCSSColor('red') + registry.getOpacityHex(0.5);
 * // → '#FF000080'
 */
getCSSColor(name: string): string;

/**
 * 0~1 투명도 값을 2자리 hex alpha 문자열로 변환.
 *
 * CSS `opacity`와 동일한 0~1 범위를 받아 `00`(완전 투명) ~ `FF`(완전 불투명)
 * hex 2자리로 변환한다. `getCSSColor()`가 반환한 `#RRGGBB` hex 뒤에 결합하여
 * `#RRGGBBAA` 8자리 hex 색상을 만드는 데 사용한다. 범위를 벗어나면 clamp.
 *
 * @param opacity - 0~1 투명도. 음수는 0, 1 초과는 1로 clamp.
 * @returns 2자리 hex alpha 문자열 (`00`~`FF`)
 *
 * @example
 * registry.getOpacityHex(0);    // → '00'
 * registry.getOpacityHex(0.5);  // → '80'
 * registry.getOpacityHex(1);    // → 'FF'
 */
getOpacityHex(opacity: number): string;
```

```ts
/**
 * CMYK 색상값 반환.
 *
 * @param name - CMYK 색상 이름
 * @returns 해당 색상의 CMYK 값 또는 기본값
 * @throws {Error} `ready === false`일 때
 */
get(name: string): CMYKColor;
```

#### 게터

| 이름 | 타입 | 설명 |
|---|---|---|
| `colorMap` | `ColorMap[]` | RGB-CMYK 쌍 배열. |
| `ready` | `boolean` | 초기화 완료 여부. |

#### 예제

```ts
// 기본 사용
const registry = ColorRegistry.getInstance();
await registry.init();

frame.borderColor = 'red';      // '#FF0000'로 렌더링
const cmyk = registry.get('red');  // { c:0, m:255, y:255, k:0 }

// 배경색 + 투명도
frame.backgroundColor = 'red';
frame.backgroundOpacity = 0.5;   // getCSSColor('red') + getOpacityHex(0.5) → '#FF000080'

// 외부 데이터 주입
const colorSet: CMYKColorSet = {
  red: { c: 0, m: 255, y: 255, k: 0 },
  blue: { c: 255, m: 0, y: 0, k: 0 },
};
await registry.init(colorSet);
```

### `FontLoader`

폰트 로드 + `FontFace` API 등록을 관리하는 **싱글톤**.

```ts
class FontLoader {
  static getInstance(): FontLoader;
  static registerLoader(loader: FontLoaderFn): void;
  static resetLoader(): void;

  init(fonts?: Font[]): Promise<FontFace[]>;
  getFontFamily(fontFamily?: string): string;
  get fontFaces: FontFace[];
  get ready: boolean;
}

type FontLoaderFn = () => Promise<Font[]>;
```

#### 정적 메서드

```ts
/**
 * 커스텀 폰트 로더 등록. 기본 `fetch('fonts.json')` 대신 사용.
 *
 * @param loader - Font[]을 반환하는 비동기 함수
 *
 * @example
 * FontLoader.registerLoader(async () => {
 *   const res = await fetch('/api/v1/fonts');
 *   return res.json() as Promise<Font[]>;
 * });
 */
static registerLoader(loader: FontLoaderFn): void;
```

```ts
/**
 * 커스텀 로더 제거.
 */
static resetLoader(): void;
```

#### 인스턴스 메서드

```ts
/**
 * 폰트 데이터를 로드하고 `FontFace` API로 등록.
 *
 * - 일반 사용: `ttfFilename` 또는 `base64Data` 사용
 * - 외부 데이터 주입 시: `base64Data` 권장
 *
 * @param fonts - 외부 데이터 주입 시 사용할 Font 배열
 * @returns 로드된 FontFace[] 배열
 * @throws {Error} 외부 데이터 주입 시 `fonts`가 없을 때
 *
 * @example
 * // 기본 사용
 * await FontLoader.getInstance().init();
 *
 * // 외부 데이터 주입
 * await FontLoader.getInstance().init([
 *   { family: 'Myoungjo', weight: 400, style: 'normal', base64Data: '...' },
 * ]);
 */
async init(fonts?: Font[]): Promise<FontFace[]>;
```

```ts
/**
 * 폰트 패밀리명 반환.
 *
 * `FontLoader`에 등록된 `Font` 중 `family`가 `fontName`과 일치하는 폰트를
 * 찾아 해당 `FontFace.family`를 반환한다. 일치하는 폰트가 없으면 등록된
 * 첫 번째 폰트의 `FontFace.family`로 폴백된다. 스타일 필드의
 * `fontFamily` 값은 `Font.family` 값이어야 하며, CSS `font-family`
 * 키워드(`"serif"` 등)는 매칭되지 않아 폴백된다.
 *
 * @param fontName - 등록된 Font.family 값
 * @returns 일치하는 FontFace.family, 또는 등록된 첫 폰트의 family
 * @throws {Error} `ready === false`일 때
 *
 * @example
 * const family = FontLoader.getInstance().getFontFamily('Myoungjo');
 * // → 등록된 FontFace.family 중 'Myoungjo'와 일치하는 값
 */
getFontFamily(fontName?: string): string;
```

#### 게터

| 이름 | 타입 | 설명 |
|---|---|---|
| `fontFaces` | `FontFace[]` | 등록된 FontFace 배열. |
| `ready` | `boolean` | 초기화 완료 여부. |

> **폰트 패밀리 매칭**: `getFontFamily(fontName)`는 등록된 `Font` 중
> `family`가 `fontName`과 일치하는 폰트를 찾아 `FontFace.family`를
> 반환합니다. 일치하는 폰트가 없으면 등록된 첫 번째 폰트로
> 폴백됩니다. 스타일 필드(`TextStyle.fontFamily`,
> `TextInlineStyle.fontFamily`)에는 `FontLoader`에 등록된
> `Font.family` 값만 사용해야 합니다.

#### 예제

```ts
await FontLoader.getInstance().init();
console.log(FontLoader.getInstance().ready); // true

// 등록된 Font.family로 폰트 패밀리 조회
const family = FontLoader.getInstance().getFontFamily('Myoungjo');
// → 등록된 'Myoungjo' FontFace.family

// 미등록 폰트는 첫 폰트로 폴백
FontLoader.getInstance().getFontFamily('serif'); // → 등록된 첫 폰트
```

---

## Edit

### `EditManager`

편집 상태를 관리하는 **문서(document)별 인스턴스**. 포커스, 선택, 편집 모드, 레이아웃 선택, 삽입 모드
모두를 이 매니저로 제어합니다. `LayoutPageElement.editManager`로 접근한다.

```ts
class EditManager {
  // 이벤트
  addEventListener(type: EditManagerEventType, listener: EditManagerEventListener): void;
  removeEventListener(type: EditManagerEventType, listener: EditManagerEventListener): void;

  // 텍스트 포커스
  focusTextFrame(target, options?): boolean;
  blurTextFrame(target?): boolean;
  deactivateAll(): void;

  // 텍스트 편집 모드
  get textEditMode: boolean;
  set textEditMode(value: boolean): void;
  setEditableTextRoles(roles: FrameRole[] | null): void;
  get editableTextRoles: ReadonlySet<FrameRole> | null;
  setEditableTextFrameIds(ids: string[] | null): void;
  get editableTextFrameIds: ReadonlySet<string> | null;
  setEditableTextFrameIds(ids: string[] | null): void;
  get editableTextFrameIds: ReadonlySet<string> | null;
  addEditableTextFrame(id: string): void;
  removeEditableTextFrame(id: string): void;

  // 레이아웃 편집 모드
  get layoutEditMode: boolean;
  set layoutEditMode(value: boolean): void;
  setEditableRoles(roles: FrameRole[] | null): void;
  get editableRoles: ReadonlySet<FrameRole> | null;
  setEditableFrameIds(ids: string[] | null): void;
  get editableFrameIds: ReadonlySet<string> | null;
  addEditableFrame(id: string): void;
  removeEditableFrame(id: string): void;
  setEditableRootId(id: string | null): void;
  get editableRootId: string | null;

  // 이미지 편집 모드
  get imageEditMode: boolean;
  set imageEditMode(value: boolean): void;
  focusImage(target: LayoutImageElement | string, options?: { fromLayoutEditMode?: boolean }): boolean;
  blurImage(target?: LayoutImageElement): boolean;
  get focusedImage: LayoutImageElement | null;
  isImageEditable(image: LayoutImageElement): boolean;

  // 레이아웃 선택
  selectLayout(target): boolean;
  selectLayoutExclusive(target: LayoutElement | string): boolean;
  clearLayoutSelection(preserveFocusedFrame?: boolean): void;
  get selectedLayouts: LayoutElement[];
  get selectedLayoutIds: string[];

  // 삽입 모드
  get insertMode: InsertMode | null;
  set insertMode(mode: InsertMode | null): void;
  activateInsert(mode: InsertMode): void;
  deactivateInsert(): void;
  handleInsertMouseDown(event: MouseEvent): void;

  // Place Gun
  get placeGunItems: PlaceGunItem[];
  get placeGunPaused: boolean;
  get placeGunActive: boolean;
  loadPlaceGun(items: readonly PlaceGunItem[]): void;
  unloadPlaceGun(): void;
  removePlaceGunItem(index: number): void;
  reorderPlaceGunItems(from: number, to: number): void;
  setPlaceGunPaused(paused: boolean): void;
  planPlaceGunItem(targetId: string, item: PlaceGunItem): PlaceGunContentPlan;
  placeGunItem(targetId: string, item: PlaceGunItem, options?: { pointMm?: { x: number; y: number } }): PlaceGunPlaceResult;

  // 상태 조회
  get focusedTextFrame: LayoutTextFrameElement | null;
  get focusedController: TextEditController | null;
  get cursorOffset: number | null;
  get selection: SelectionRange | null;
  get currentStyle: CurrentStyle | null;
  get controllers: Set<TextEditController>;

  // 인라인 스타일 편집
  applyInlineStyle(style: Partial<TextInlineStyle>): void;
  toggleInlineStyle<K extends keyof TextInlineStyle>(field: K, value: NonNullable<TextInlineStyle[K]>): void;
  togglePendingInlineStyle<K extends keyof TextInlineStyle>(field: K, value: NonNullable<TextInlineStyle[K]>): void;
  adjustPendingMetric(field: NumericInlineMetricField, delta: number): void;

  // 텍스트/문단 스타일 주입 (상태 기반 라우팅)
  applyTextStyle(textPatch?: Partial<TextStyle>, paragraphPatch?: Partial<ParagraphStyle>): boolean;

  // 스레드 교차 선택 (프레임 경계를 넘는 텍스트 선택)
  setThreadSelection(threadId: string, anchor: number, focus: number): boolean;
  clearThreadSelection(): void;
  get threadSelection: StorySelectionState | null;
  mapPointToThreadOffset(threadId: string, clientX: number, clientY: number): { textOffset: number; textFrameId: string } | null;
  findThreadIdByTextFrame(textFrameId: string): string | null;

  // 스레드 편집 (수동 스레딩)
  linkTextFrames(source: ThreadTarget, target: ThreadTarget, options?: { position?: 'after' | 'before' }): boolean;
  unlinkTextFrame(target: ThreadTarget): boolean;
  splitThread(target: ThreadTarget, at: 'before' | 'after'): boolean;
  getThreadState(target: ThreadTarget): ThreadFrameState | null;
  getStories(): StoryData[];
  getSelectedThreadFrameId(): string | null;
  createThreadTextFrameAt(sourceFrame: LayoutFrameElement, clientX: number, clientY: number): LayoutFrameElement | null;

  // 휘발성 표시 토글
  get showPlaceholderBorders: boolean;
  set showPlaceholderBorders(value: boolean): void;

  // 판별
  isTextFrameEditable(textFrame: LayoutTextFrameElement): boolean;
  isFrameEditable(frame: LayoutFrameElement): boolean;

  // 라이프사이클
  /** 모든 편집 상태를 초기화. LayoutEditor unmount 시 호출하여 문서 매니저의 잔류 상태를 제거. */
  reset(): void;
}
```

#### Place Gun Headless 배치 API

```ts
planPlaceGunItem(targetId: string, item: PlaceGunItem): PlaceGunContentPlan;
placeGunItem(targetId: string, item: PlaceGunItem, options?: { pointMm?: { x: number; y: number } }): PlaceGunPlaceResult;
```

마우스 이벤트 없이 프레임/페이지 id와 `PlaceGunItem`만으로 배치 계획을 계산(`planPlaceGunItem`)하거나 실제 주입/생성(`placeGunItem`)한다. 클릭 배치와 동일한 role 판정·clamp·주입 경로를 사용한다.

- `PlaceGunContentPlan`: `{ ok: true, kind: 'text' | 'image' | 'style' | 'element' | 'story', ... }` 또는 `{ ok: false, reason: PlaceGunPlanFailureReason, message: string }`.
- `PlaceGunPlaceResult`: `{ placed, kind, subType, mode, sourceId, affectedFrameIds, createdFrameIds, missingRoles }`.

- **`planPlaceGunItem`**: 문서를 변경하지 않는다. `targetId`를 `x-layout-frame`/`x-layout-page` id로 resolve한 뒤 `PlaceGunContentPlan`을 반환한다. resolve 실패는 `{ ok: false, reason: 'unknown-target', message }`이다.
- **`placeGunItem`**: `PlaceGunPlaceResult`를 반환한다. target resolve 실패 또는 계획/주입 실패 시 `{ placed: false, mode: 'unsupported' }`이며 문서는 변경되지 않는다.
- **UI 상태 비침범**: 두 메서드 모두 큐를 소비하지 않고, 커서를 바꾸지 않으며, `placeGunBefore`/`placeGunAfter`/`layoutAdd`를 발행하지 않고, 클릭을 억제하지 않는다. 내부 컨트롤러는 필요 시 지연 생성되지만 `attach()`는 호출하지 않는다. 실제 주입으로 발생하는 `textChange`/`framePropertyChange`는 그대로 발생한다.
- **대상 제한**: `targetId`는 frame/page id만 받는다. 독립 페이지 호스트에서는 호스트 페이지의 자기 id도 resolve된다. 테이블 셀은 id가 없어 `PlaceGunController.planItem`/`placeItem`에 요소를 직접 넘겨야 한다. `text`/`image`/`style`은 frame 대상만 유효하고(페이지/셀은 `unsupported-target`), `element`는 frame/page/cell 모두 가능하다. `story`(목차)는 page(클릭 점 새 프레임)와 frame(빈·미할당 textFrame 바인딩)만 유효하고 셀은 `unsupported-target`이다. `element`의 frame 컨테이너는 비어 있거나 frame 자식만 가져야 하며, `text-frame`/`image`/`table` 자식 프레임과 내용 있는 static 셀은 `unsupported-target`이다. **잠김/숨김은 대상과 조상 frame 체인 전체에 전파**되므로 잠긴 컨테이너의 자식을 직접 타깃팅해도 `locked`/`hidden`이다.
- **content 검증**: content 형태가 계약과 다르면(예: `frameData` 없는 element, `body` 없는 article) 주입 전에 `{ ok: false, reason: 'unsupported-content' }`로 거부한다. JS/MCP 입력에서도 throw하지 않는다.
- **`affectedFrameIds`**: 계획의 주입 대상(`plan.targets`)에서 직접 산출한다. `sourceId`와 `content.uid`가 달라도 실제 주입된 프레임 id가 반환되고, id가 없는(raw DOM) 프레임은 제외된다.
- **부분 주입**: `article-group`/`image-group`에서 일부 role만 가능하면 가능한 role만 주입하고 `missingRoles`에 누락 role을 담아 `placed: true`를 반환한다.

```js
const manager = doc.editManager;

const articleItem = {
  contentType: 'text',
  subType: 'article',
  title: '기사 제목',
  sourceId: 'article-123',
  content: { uid: 'article-123', title: '기사 제목', body: '본문...', byline: '홍길동 기자' },
};

const plan = manager.planPlaceGunItem('frame-body', articleItem);
if (plan.ok && plan.kind === 'text' && plan.missingRoles.length === 0) {
  const result = manager.placeGunItem('frame-body', articleItem);
  console.log(result.placed, result.mode, result.affectedFrameIds);
}
```

자세한 target×contentType 매트릭스, 위치 출처, 책임 분리는 [`EDITING_PLACE_GUN.md`](./EDITING_PLACE_GUN.md) § 9 참조.

#### `showPlaceholderBorders`

```ts
get showPlaceholderBorders(): boolean;
set showPlaceholderBorders(value: boolean): void;
```

보더가 없는 frame/td의 회색(`#aaaaaa`) 점선 placeholder border 및 document 가이드 컬럼 표시 여부를 토글한다. **휘발성** — `FrameData`/`TableData`에 저장되지 않으며 편집 세션 중에만 적용된다. 기본값 `true`. `selected` > `hovered` > `reparent-target` > placeholder 순으로 우선하며, 해당 상태에서는 placeholder border가 표시되지 않는다.

- `true`: 보더 없는 frame/td에 placeholder border 표시, 가이드 컬럼 표시
- `false`: placeholder border 숨김, 가이드 컬럼 숨김

setter 호출 시 기존 frame/td에 즉시 적용되며, 이후 추가되는 요소도 `connectedCallback`에서 현재 상태를 상속받는다. 편집 중 실제 내역만 확인하고 싶을 때 `false`로 설정한다.

#### 스레드 교차 선택 API

```ts
setThreadSelection(threadId: string, anchor: number, focus: number): boolean;
clearThreadSelection(): void;
get threadSelection(): StorySelectionState | null;
mapPointToThreadOffset(threadId: string, clientX: number, clientY: number): { textOffset: number; textFrameId: string } | null;
findThreadIdByTextFrame(textFrameId: string): string | null;
transferSelectionToOwningThreadtextFrame(storyOffset: number, approachDirection: 'left' | 'right' | 'up' | 'down'): boolean;
```

한 스레드(story)가 여러 프레임 문단에 걸쳐 흐를 때, 프레임 경계를 넘는 텍스트 선택을 만든다 (EDITING_TEXT.md § 14.1). 선택은 story 절대 평문 오프셋으로 관리되며, 선택이 닿은 각 프레임에 mask 하이라이트가 표시된다.

- **`setThreadSelection`** — 스레드 미발견이면 `false`. focus 오프셋 소유 프레임(경계는 다음 프레임 우선, coverage 밖은 최근접 클램프)에 선택을 적용하고 타 프레임 mask를 갱신한다.
- **`clearThreadSelection`** — 전 프레임 mask 제거 + 컨트롤러 selection 해제.
- **`threadSelection`** — `{ threadId, anchor, focus }` 파생 뷰 (단일 소스는 포커스 컨트롤러 `SelectionRange`). 비스레드/선택 없음이면 `null`.
- **`mapPointToThreadOffset`** — 체인 프레임 히트테스트 위임. 클라이언트 좌표 → story 절대 오프셋 (coverage 클램프 적용). 체인 밖 좌표는 `null`.
- **`findThreadIdByTextFrame`** — 문단 id의 소속 스레드 id 조회. 비스레드면 `null`.
- **`transferSelectionToOwningThreadtextFrame`** — Shift+Arrow 선택 확장의 프레임 경계 이관 (v2). anchor를 story 절대로 보존한 채 focus 오프셋의 소유 프레임으로 포커스를 옮긴다. 목표가 현재 프레임 coverage 내부면 `false` (컨트롤러 내부 확장이 소유), overset 목표는 체인 가장자리로 클램프. 수직 이동의 x-carry는 미지원 (경계 오프셋 착지).

```js
const manager = page.editManager;
manager.setThreadSelection('thread-1', 50, 150);  // frame1 시작 ~ frame2 중간
manager.threadSelection;  // { threadId: 'thread-1', anchor: 50, focus: 150 }
manager.clearThreadSelection();
```

#### `showThreadConnectors` — 연결선 표시 토글 (휘발성)

```ts
get showThreadConnectors(): boolean;
set showThreadConnectors(value: boolean): void;
```

선택 시 표시되는 스레드 연결선(P3)의 표시 여부. 기본 `true`. 문서 데이터에
저장되지 않는 **휘발성 UI 상태**이며, 호스트는 프리퍼런스(예: `editorMetadata`)로
영속화하고 로드 시 setter로 복원한다. 값 변경 시 연결선 오버레이를 즉시 갱신한다.
(비교: `showPlaceholderBorders` — 동일한 휘발성 토글 패턴)

#### 스레드 편집 API (수동 스레딩)

```ts
type ThreadTarget = LayoutTextFrameElement | LayoutFrameElement | string;  // string = 단락 id

linkTextFrames(source: ThreadTarget, target: ThreadTarget, options?: { position?: 'after' | 'before' }): boolean;
unlinkTextFrame(target: ThreadTarget): boolean;
splitThread(target: ThreadTarget, at: 'before' | 'after'): boolean;
getThreadState(target: ThreadTarget): ThreadFrameState | null;
```

지면편집 화면에서 프레임 간 스레드를 생성·해제·분할한다 (의미론·id 규칙·freeze
커밋: `TEXT_ENGINE.md` §28.7). 컨테이너 `LayoutFrameElement`는 자동 분할기와 동일
규칙으로 첫 `x-layout-text-frame` 자손을 대상으로 해석한다.

- **`linkTextFrames`** — `'after'`(out-port) / `'before'`(in-port prepend) 삽입. 소스
  무소속이면 신규 2프레임 스토리. **대상은 자기 콘텐츠가 비어 있어야 한다**
  (`target-has-content` 거절 — 텍스트 소실 금지). 타 스토리 소속 대상은
  `target-threaded` 거절(병합은 v1 비지원). 1프레임 대상 스토리는 용해 후 편입.
- **`unlinkTextFrame`** — 단일 프레임 excise. 잔여 체인 텍스트는 재류(tail 오버셋
  가능), 방출 프레임은 빈 비-스레드 상태. 1프레임 잔여는 스토리 유지(자동 분할
  재클레임 방지), 0프레임이면 스토리 제거.
- **`splitThread`** — 상류 content 불변(오버셋 보존) + 하류 신규 스토리(빈
  프레임). 경계 무효는 `invalid` 거절.
- **`getThreadState`** — `{ storyId, index, prevId, nextId, isHead, isTail,
  isOverset, totalFrames }`. 포트 상태·체인 탐색·메뉴 활성화의 단일 소스.
- **`createThreadTextFrameAt`** — 포트 드래그 빈 캔버스 드롭 시 소스와 같은 배치 모드·크기·
  단락 구성의 text-frame 프레임 생성(P4). 연결은 호출자가 `linkTextFrames`로 수행.
- **`getStories`/`getSelectedThreadFrameId`** — 스레드 엔진 스토리 배열(레거시 `PageEngine.data.stories` 아님) ·
  선택 스코프 단락 id(P3 연결선 시각화 소스).
- **거절** — `false` 반환 + `threadChange{kind:'reject', reason}` 이벤트. 성공 시
  `threadChange{kind:'link'|'unlink'|'split'}` → 호스트 undo 스냅샷 갱신.

```js
const manager = doc.editManager;
manager.linkTextFrames(frameA, frameB);                                  // A → B (after)
manager.linkTextFrames(frameB, frameC, { position: 'before' });          // C를 B 앞에
manager.splitThread(frameB, 'after');                                    // B까지 상류 / 이후 하류
manager.unlinkTextFrame(frameB);                                         // B만 체인에서 제거
manager.getThreadState(frameB);                                          // { index, prevId, nextId, isOverset, ... }
```

#### 이벤트

```ts
type EditManagerEventType =
  | 'focusChange'           // 포커스 변경
  | 'textChange'            // 텍스트 변경
  | 'styleChange'           // 스타일 변경
  | 'selectionStart'        // 선택 시작
  | 'selectionEnd'          // 선택 종료
  | 'cursorMove'            // 커서 이동
  | 'layoutSelectionChange' // 레이아웃 선택 변경
  | 'layoutMove'            // 레이아웃 이동
  | 'layoutResize'          // 레이아웃 리사이즈
  | 'layoutAdd'             // 레이아웃 요소 추가
  | 'layoutRemove'          // 레이아웃 요소 제거
  | 'insert'                // 삽입 완료
  | 'insertCancel'          // 삽입 취소
  | 'modeChange'            // 모드 전환
  | 'framePropertyChange'     // Frame 속성 변경
  | 'contextMenu'           // 컨텍스트 메뉴 요청
  | 'placeGunChange'        // Place Gun 상태 변경
  | 'placeGunBefore'        // Place Gun 배치 직전 (취소 가능)
  | 'placeGunAfter'         // Place Gun 배치 직후
  | 'cellSelectionChange'   // 테이블 셀 블록 선택 변경
  | 'imageMove'             // 이미지 드래그 이동 완료/취소
  | 'imageResize'           // 이미지 휠 크기 조절
  | 'imagePropertyChange';  // 이미지 개별 속성 변경

interface EditManagerEvent {
  type: EditManagerEventType;
  textFrame: LayoutTextFrameElement;
  controller: TextEditController | null;
  previousTextFrame?: LayoutTextFrameElement | null;
  previousController?: TextEditController | null;
  /**
   * 커서/선택 위치의 유효 스타일 (styleChange 이벤트에서만 제공).
   *
   * selection이 없으면 커서 위치의 최종 스타일(상속 + 문단 + 런 병합),
   * selection이 있으면 영역 내 모든 위치에서 공통인 필드만 담긴다 —
   * 영역 내에 상이한 값이 있는 필드는 생략된다.
   */
  style?: CurrentStyle;
  selectedLayouts?: LayoutElement[];
  previousLayouts?: LayoutElement[];
  layoutElement?: LayoutElement;
  previousLeft?: number; top?: number; left?: number;
  previousWidth?: number; width?: number; previousHeight?: number; height?: number;
  canceled?: boolean;
}

type EditManagerEventListener = (event: EditManagerEvent) => void;
```

#### 텍스트 포커스

```ts
/**
 * 단락에 포커스 설정.
 *
 * - `editableText = false`인 단락이면 자동으로 `true`로 만들어 컨트롤러를 생성.
 * - `options.selection`이 있으면 우선 적용.
 * - `options.cursorOffset`만 있으면 그 오프셋으로 커서 이동.
 *
 * @param target - 단락 요소 또는 ID
 * @param options - { cursorOffset?, selection? }
 * @returns 성공 여부
 */
focusTextFrame(
  target: LayoutTextFrameElement | string,
  options?: { cursorOffset?: number; selection?: SelectionRange },
): boolean;
```

```ts
/**
 * 포커스 해제. `target` 생략 시 현재 포커스된 단락.
 *
 * @param target - 단락 요소 또는 ID (선택)
 * @returns 성공 여부
 */
blurTextFrame(target?: LayoutTextFrameElement | string): boolean;
```

```ts
/**
 * 모든 단락의 편집 모드를 비활성화.
 */
deactivateAll(): void;
```

#### 인라인 스타일 편집

```ts
/**
 * 포커스된 단락의 현재 선택 영역에 인라인 스타일을 적용한다.
 *
 * 선택 영역이 없거나 포커스된 단락이 없으면 무시. 내부 RunMap
 * (src/edit/run-map.ts)을 갱신하고 model.textContent를 재구성한 뒤
 * 재렌더링한다.
 *
 * @param style - 적용할 인라인 스타일 (부분 객체)
 *   필드: fontFamily, fontSize, fontWeight, fontStyle, color
 *
 * @example
 * const manager = layoutDocEl.editManager;
 * manager.applyInlineStyle({ fontWeight: 700, color: 'red' });
 */
applyInlineStyle(style: Partial<TextInlineStyle>): void;
```

```ts
/**
 * 포커스된 단락의 현재 선택 영역에서 인라인 스타일 필드를 토글한다.
 *
 * 선택 영역 전체가 이미 해당 값이면 제거(기본 복귀), 아니면 적용한다.
 *
 * @param field - 토글할 TextInlineStyle 필드명
 * @param value - 적용할 값
 *
 * @example
 * const manager = layoutDocEl.editManager;
 * manager.toggleInlineStyle('fontWeight', 700);  // 굵게 토글
 * manager.toggleInlineStyle('fontStyle', 'italic');  // 기울임 토글
 */
toggleInlineStyle<K extends keyof TextInlineStyle>(
  field: K,
  value: NonNullable<TextInlineStyle[K]>,
): void;
```

```ts
/**
 * 커서 상태(selection 없음)에서 인라인 스타일 필드를 pending style로 토글한다.
 *
 * 기존 런/문단은 변경하지 않고 이후 타이핑/붙여넣기/IME 확정 텍스트에
 * 적용될 대기 스타일만 변경한다. 판정 기준은 `pendingNextStyle ??
 * pendingBaseStyle`(커서 삽입점 유효 스타일)의 해당 필드값이다.
 * 발화한 styleChange 이벤트의 `pendingStyle` 페이로드로 호스트 툴바가
 * pending 상태를 표시한다. 상세는 `EDITING_TEXT.md` § 4.1.6/§ 4.1.7 참조.
 *
 * @param field - 토글할 TextInlineStyle 필드명
 * @param value - 토글 ON 값
 *
 * @example
 * const manager = layoutDocEl.editManager;
 * // 커서 상태에서 밑줄 pending 설정 — 이후 타이핑이 밑줄 런으로 삽입
 * manager.togglePendingInlineStyle('underline', true);
 * // 다시 누르면 pending에서 underline 제거 (이후 타이핑은 유효 스타일 그대로)
 */
togglePendingInlineStyle<K extends keyof TextInlineStyle>(
  field: K,
  value: NonNullable<TextInlineStyle[K]>,
): void;
```

```ts
/**
 * 커서 상태(selection 없음)에서 수치형 인라인 스타일 필드를 pending style로
 * 증감한다 — InDesign 타이핑 속성(typing attributes) 증감과 동일 개념.
 *
 * `pendingNextStyle ?? pendingBaseStyle`(삽입점 유효 스타일)의 해당 필드값에
 * `delta`를 더해 pending을 재설정한다. selection 있으면 per-run 상대 증감
 * 경로로 위임한다. 왕복은 필드 제거가 아니라 값 보존이 원칙이다 (토글과
 * 다른 규약). 발화한 styleChange 이벤트의 `pendingStyle` 페이로드로 호스트
 * 툴바가 pending 상태를 표시한다. 상세는 `EDITING_TEXT.md` § 4.1.6 참조.
 *
 * @param field - 증감할 수치형 필드 (`fontSize` | `letterSpacing` | `widthRatio` | `spaceRatio`)
 * @param delta - 증감량 (양수: 증가, 음수: 감소)
 *
 * @example
 * const manager = layoutDocEl.editManager;
 * // 커서 상태에서 글자 크기 pending 증감 — 이후 타이핑이 4.1mm 런으로 삽입
 * manager.adjustPendingMetric('fontSize', 0.1);
 * // 호스트 표시 단위 스텝으로 증감
 * manager.adjustPendingMetric('letterSpacing', shortcutSteps.letterSpacing);
 */
adjustPendingMetric(field: NumericInlineMetricField, delta: number): void;
```

> **참고**: 편집 데이터 구조의 상세는 `EDITING_TEXT.md` § 6A(RunMap) 참조.

```ts
/**
 * 텍스트/문단 스타일 주입의 단일 진입점. 편집 상태에 따라 주입 대상을 판별한다.
 *
 * - 포커스 + selection 있음 → 선택 범위에 인라인 주입 (기존 런은 필드 오버라이드)
 * - 포커스 + selection 없음 → textFrame 스타일 수정 + 명시 필드를 모든 런에 캐스케이드
 *   (커서 위치와 무관)
 * - 포커스 없음 + textFrame / content-type='text-frame' frame가 selected (단일·복수 모두) →
 *   선택된 모든 대상의 textFrame 수정 + 전체 캐스케이드. lock된 대상은 스킵.
 *
  * 문단 전용 필드(textAlign, lineGap, verticalAlign,
  * spaceBefore, spaceAfter, leftIndent, rightIndent, firstLineIndent,
  * hangingPunctuation, wordWrap)는 항상 textFrame에 적용된다.
 * 처리 후 런 맵을 정규화하고 커서/selection 위치를 보존한다.
 *
 * @param textPatch - TextStyle 부분 객체 (제공된 필드만 부분 업데이트)
 * @param paragraphPatch - ParagraphStyle 부분 객체
 * @returns 최소 1개 대상에 주입이 수행되었으면 true
 *
 * @example
 * const manager = layoutDocEl.editManager;
 * // 폰트 변경: 커서 상태에 따라 런 또는 textFrame + 전체 캐스케이드
 * manager.applyTextStyle({ fontFamily: 'Batang' });
 * // 정렬 변경: 항상 textFrame
 * manager.applyTextStyle({}, { textAlign: 'center' });
 * // 다중 선택(마키/Shift+클릭) 시 선택된 모든 textFrame-frame에 적용
 */
applyTextStyle(
  textPatch?: Partial<TextStyle>,
  paragraphPatch?: Partial<ParagraphStyle>,
): boolean;
```

**주입 대상 판별표** (`EDITING_TEXT.md` § 6A.5.1 상세):

| 편집 상태 | 인라인 가능 필드<sup>※1</sup> | 인라인 불가 필드<sup>※2</sup> |
|-----------|------------------------------|------------------------------|
| 포커스 + selection 있음 | 선택 범위 런 주입/업데이트 | textFrame |
| 포커스 + selection 없음 | textFrame + 전체 캐스케이드 (커서 위치 무관) | textFrame |
| 포커스 없음 + textFrame/textFrame-frame selected (단일·복수) | 선택된 모든 대상 + 전체 캐스케이드 (lock 스킵) | textFrame |

> ※1 `fontFamily`, `fontSize`, `fontWeight`, `fontStyle`, `color`, `letterSpacing`, `widthRatio`, `spaceRatio`
> ※2 `textAlign`, `lineGap`, `verticalAlign`, `spaceBefore`, `spaceAfter`, `leftIndent`, `rightIndent`, `firstLineIndent`, `hangingPunctuation`, `wordWrap` (ParagraphStyle 소속)

**캐스케이드**: selection 없이 textFrame 스타일을 수정하면(포커스 유무 무관), 명시 주입 필드가 내부 모든 인라인 런에 일괄 적용된다. 캐스케이드로 런 필드가 주입 후의 문단 기본과 동일해지면 그 필드는 런에서 제거되고, 모든 필드가 동일해진 런은 `normalizeRunMap`이 해제한다. 정규화는 포커스 획득/blur 시에도 자동 수행된다. 병합·해제 규칙의 상세는 `EDITING_TEXT.md` § 6A.5 참조.

**textFrame-frame**: `content-type='text-frame'` frame는 바로 하위에 textFrame를 하나만 가지므로, frame가 selected일 때 그 frame의 `contentElement`(단일 textFrame)가 주입 대상이 된다. **복수 선택**이면 선택된 모든 textFrame-frame/textFrame가 대상이며, lock된 대상은 스킵하고 하나라도 적용되면 `true`를 반환한다.

#### 텍스트 편집 모드

```ts
/**
 * 텍스트 편집 모드 활성 여부.
 *
 * `true`이면 `isTextFrameEditable()` 통과 시 단락 편집 가능.
 * `false`이면 모든 단락이 편집 불가, 포커스 해제.
 *
 * @example
 * const manager = layoutDocEl.editManager;
 * manager.setEditableTextRoles(['body', 'title']);
 * manager.textEditMode = true;
 * // → 부모 frame role이 'body' 또는 'title'인 textFrame만 편집 가능
 */
get textEditMode: boolean;
set textEditMode(value: boolean): void;
```

```ts
/**
 * 텍스트 편집 허용 frame role 집합. null이면 role 제한 없음.
 *
 * @param roles - 허용할 FrameRole 배열. null이면 제한 해제.
 */
setEditableTextRoles(roles: FrameRole[] | null): void;
```

```ts
/**
 * 텍스트 편집 허용 frame id 집합. null이면 제한 없음.
 */
setEditableTextFrameIds(ids: string[] | null): void;
```

```ts
/**
 * 텍스트 편집 허용 textFrame id 집합. null이면 제한 없음.
 */
setEditableTextFrameIds(ids: string[] | null): void;
```

```ts
/**
 * 단일 textFrame id를 허용 목록에 추가.
 */
addEditableTextFrame(id: string): void;
```

```ts
/**
 * 단일 textFrame id를 허용 목록에서 제거.
 */
removeEditableTextFrame(id: string): void;
```

```ts
/**
 * 해당 textFrame가 텍스트 편집 가능한지 판별.
 *
 * 판별 규칙 (AND):
 * 1. textEditMode === true
 * 2. 조상 frame 중 lock 없음
 * 3. editableRootId가 설정돼 있으면 root 내부에 있어야 함
 * 4. editableTextRoles !== null이면 부모 frame role이 포함돼야 함
 * 5. editableTextFrameIds !== null이면 부모 frame id가 포함돼야 함
 * 6. editableTextFrameIds !== null이면 textFrame id가 포함돼야 함
 */
isTextFrameEditable(textFrame: LayoutTextFrameElement): boolean;
```

#### 레이아웃 편집 모드

```ts
/**
 * 레이아웃 편집 모드 활성 여부.
 *
 * `true`이면 `isFrameEditable()` 통과 시 프레임 드래그/리사이즈 가능.
 */
get layoutEditMode: boolean;
set layoutEditMode(value: boolean): void;
```

```ts
/**
 * 레이아웃 편집 허용 role 집합. null이면 role 제한 없음.
 */
setEditableRoles(roles: FrameRole[] | null): void;
```

```ts
/**
 * 레이아웃 편집 허용 frame id 집합. null이면 제한 없음.
 */
setEditableFrameIds(ids: string[] | null): void;
```

```ts
/**
 * 단일 frame id를 허용 목록에 추가.
 */
addEditableFrame(id: string): void;
```

```ts
/**
 * 단일 frame id를 허용 목록에서 제거.
 */
removeEditableFrame(id: string): void;
```

```ts
/**
 * 편집 루트 frame id.
 *
 * `null`이 아니면 해당 frame 내부의 요소만 편집 가능, 루트 frame 자체는 이동/리사이즈 불가.
 *
 * @example
 * manager.setEditableRootId('frame-1');
 * manager.setEditableRoles(['body']);
 * manager.layoutEditMode = true;
 * // → frame-1 내부의 role='body' frame만 편집 가능
 */
setEditableRootId(id: string | null): void;
```

```ts
/**
 * 해당 frame가 레이아웃 편집 가능한지 판별.
 */
isFrameEditable(frame: LayoutFrameElement): boolean;
```

#### 레이아웃 선택

```ts
/**
 * 레이아웃 요소를 선택.
 *
 * - `editableLayout`이 켜진 frame만 선택 가능.
 * - `target`은 단일/배열 모두 지원. ID 문자열도 가능.
 *
 * @param target - 단일 요소, ID, 또는 그 배열
 * @returns 선택 성공 여부
 */
selectLayout(target: LayoutElement | string | (LayoutElement | string)[]): boolean;
```

```ts
/**
 * 단일 요소를 명시적으로 단일 선택한다. `multiSelect` 상태와 무관하게
 * 기존 선택을 모두 제거하고 대상만 선택하여 `layoutSelectionChange`를 1회 발생시킨다.
 * 컨텍스트 메뉴 우클릭 등 clear+select를 원자적으로 수행해야 하는 경우 사용한다.
 *
 * @param target - 선택할 단일 요소 또는 ID
 * @returns 선택 성공 여부. 대상이 검증을 통과하지 못하면 `false`
 */
selectLayoutExclusive(target: LayoutElement | string): boolean;
```

```ts
/**
 * 레이아웃 선택 모두 해제.
 * @param preserveFocusedFrame - true(기본값)면 포커스 프레임 선택 유지, false면 전체 해제
 */
clearLayoutSelection(preserveFocusedFrame?: boolean): void;
```

```ts
/** 현재 선택된 레이아웃 요소들 */
get selectedLayouts: LayoutElement[];

/** 현재 선택된 레이아웃 요소들의 ID 배열 */
get selectedLayoutIds: string[];
```

#### Tab 탐색

```ts
/**
 * Tab/Shift+Tab 키로 문서 내 요소를 순회한다.
 *
 * - `textEditMode === true`: 편집 가능한 textFrame 사이에서 포커스를 이동.
 * - `textEditMode === false`: 선택 가능한 frame 사이에서 단일 선택을 이동.
 * - 후보가 없거나 삽입 모드면 `false`를 반환하고 아무 동작도 하지 않는다.
 *
 * @param shiftKey - true면 역방향(Shift+Tab), false면 순방향(Tab)
 * @returns 이동 성공 여부
 */
navigateByTab(shiftKey: boolean): boolean;
```

탐색 순서:

1. 문서 전체를 전위 순회(pre-order DFS)로 평면화한다.
2. 같은 깊이의 형제는 `zIndex` 오름차순으로 정렬한다.
3. 표 내부 셀은 `gridRow` → `gridCol` 순서로 탐색한다.
4. 마지막 후보에서 Tab을 누르면 처음으로 돌아가고, 첫 번째 후보에서 Shift+Tab을 누르면 마지막으로 이동한다.

```ts
// 키 이벤트 핸들러에서 직접 호출
window.addEventListener('keydown', (e) => {
  if (e.key === 'Tab') {
    e.preventDefault();
    const moved = layoutDocEl.editManager.navigateByTab(e.shiftKey);
    if (!moved) {
      console.log('이동할 후보가 없거나 현재 모드에서 Tab이 차단됨');
    }
  }
});
```

> **참고**: `<x-layout-page>`는 `window` capture phase에서 Tab 키를 가로채서
> `navigateByTab`을 자동 호출하므로, 일반적으로 외부에서 별도 핸들러를 달 필요는 없다.

#### 삽입 모드

```ts
/**
 * 삽입 모드. null이면 비활성.
 *
 * `null`이 아닌 값을 설정하면 드래그-삽입 모드가 활성화되어
 * 문서 표면에서 드래그로 새 요소를 그릴 수 있다.
 *
 * 빈 문서(편집 가능 frame가 0개)에서도 활성화된다. 이 경우 document가
 * 삽입 컨테이너로 사용되어 첫 frame를 그려 넣을 수 있다.
 */
get insertMode: InsertMode | null;
set insertMode(mode: InsertMode | null): void;
```

```ts
/** 삽입 모드 활성화. insertMode = mode와 동일. */
activateInsert(mode: InsertMode): void;

/** 삽입 모드 비활성화. insertMode = null과 동일. */
deactivateInsert(): void;

/** 레이아웃 편집 핸들러에서 mousedown 위임. */
handleInsertMouseDown(event: MouseEvent): void;
```

#### 상태 조회 게터

| 이름 | 타입 | 설명 |
|---|---|---|
| `focusedTextFrame` | `LayoutTextFrameElement \| null` | 포커스된 단락. |
| `focusedController` | `TextEditController \| null` | 포커스된 컨트롤러. |
| `cursorOffset` | `number \| null` | 현재 커서 오프셋 (소스 텍스트). |
| `selection` | `SelectionRange \| null` | 현재 선택 영역. |
| `currentStyle` | `CurrentStyle \| null` | 커서 위치의 유효 스타일. |
| `controllers` | `Set<TextEditController>` | 등록된 모든 컨트롤러. |

#### 예제

```ts
const manager = layoutDocEl.editManager;

// 텍스트 포커스
manager.focusTextFrame('textFrame-1', { cursorOffset: 5 });

// 편집 모드 + 허용 범위
manager.setEditableTextRoles(['body', 'title']);
manager.textEditMode = true;

// 인라인 스타일 편집 (선택 영역 대상)
manager.applyInlineStyle({ fontWeight: 700, color: 'red' });
manager.toggleInlineStyle('fontStyle', 'italic');

// 레이아웃 편집 모드 + 루트 제한
manager.setEditableRootId('root-frame');
manager.setEditableRoles(['body']);
manager.layoutEditMode = true;

// 이벤트 구독
manager.addEventListener('textChange', (e) => {
  console.log('Text changed in', e.textFrame.id);
});
manager.addEventListener('layoutSelectionChange', (e) => {
  console.log('Selected:', e.selectedLayouts?.map(b => b.id));
});
manager.addEventListener('insert', (e) => {
  console.log('Inserted', e.layoutElement);
});
```

### `TextEditController`

단락 편집 상태(커서, 선택, IME 입력, 클립보드)를 관리하는 컨트롤러. `textFrame.editableText = true`
설정 시 자동 생성됩니다.

```ts
class TextEditController {
  constructor(textFrame: LayoutTextFrameElement);

  // 게터
  get cursorOffset: number;
  get selection: SelectionRange | null;
  get currentStyle: CurrentStyle;

  // 제어
  focus(): void;
  blur(): void;
  setCursor(position: CursorPosition): void;
  setSelection(range: SelectionRange): void;
  destroy(): void;
  postRender(_fullRebuild?: boolean): void;
}

type CurrentStyle = {
  textStyle: TextStyle;
  paragraphStyle: ParagraphStyle;
};
```

#### 게터

```ts
/**
 * 커서의 현재 소스 텍스트 오프셋 (0-based).
 */
get cursorOffset: number;
```

```ts
/**
 * 현재 선택 영역. 선택이 없으면 null.
 */
get selection: SelectionRange | null;
```

```ts
/**
 * 현재 커서 위치에서 유효한 TextStyle/ParagraphStyle.
 *
 * 단락의 기본 스타일 + InheritStyle + 커서 위치 런의 textInlineStyle을 모두 병합.
 *
 * @returns 현재 스타일
 */
get currentStyle: CurrentStyle;
```

#### 메서드

```ts
/**
 * 컨트롤러에 포커스. EditManager._requestFocus 호출.
 */
focus(): void;
```

```ts
/**
 * 컨트롤러 포커스 해제. EditManager._releaseFocus 호출.
 */
blur(): void;
```

```ts
/**
 * 외부에서 커서 위치 설정.
 *
 * @param position - { textOffset: number }
 *
 * @example
 * controller.setCursor({ textOffset: 10 });
 */
setCursor(position: CursorPosition): void;
```

```ts
/**
 * 외부에서 선택 영역 설정.
 *
 * @param range - SelectionRange
 */
setSelection(range: SelectionRange): void;
```

```ts
/**
 * 컨트롤러 제거. 이벤트 리스너, DOM, EditManager 등록 모두 해제.
 */
destroy(): void;
```

```ts
/**
 * 단락 `render()` 직후 호출되어 좌표 매퍼를 재구축하고 커서/선택을 다시 배치.
 *
 * @param _fullRebuild - DOM이 새로 생성됐으면 true (현재는 항상 full rebuild)
 */
postRender(_fullRebuild?: boolean): void;
```

#### IME / Composition

`compositionstart`, `compositionupdate`, `compositionend` 이벤트를 처리하여 한국어,
일본어, 중국어 IME 입력을 지원합니다. composition 중에는 textarea와 렌더링된 텍스트가
동기화되지 않으며, `compositionend` 시점에 적용됩니다.

#### 마우스 인터랙션

- **단일 클릭**: 가장 가까운 오프셋으로 커서 이동.
- **드래그**: 선택 영역 설정.
- **더블 클릭**: 단어 단위 선택.
- **트리플 클릭**: 줄 단위 선택.

#### 키보드 인터랙션

| 키 | 동작 |
|---|---|
| `←` `→` `↑` `↓` | 단일 글자 이동 |
| `Home` / `End` | 줄 시작/끝 |
| `Shift + 화살표` | 선택 확장 |
| `Ctrl/Cmd + A` | 전체 선택 |
| `Backspace` / `Delete` | 삭제 |
| `Enter` | 단락 분리 (`\n`) |
| `Ctrl/Cmd + Z` / `Shift + Z` | Undo/Redo |
| `Ctrl/Cmd + C/X/V` | 클립보드 |

### `TextEditCoordinateMapper`

소스 텍스트 오프셋 ↔ 엔진 좌표 간의 매핑. 라인 경계/소속 판정은 **엔진 `cursorLineRanges` 단일 소스**를 캐시(`_lineRanges`)로 소비하고, 히트테스트는 엔진 `getOffsetFromPoint`로 위임한다 (구 `sourceOffset()`/`renderedOffset()` 메서드는 2026-09-16 리팩터링에서 소거되었다).

```ts
class TextEditCoordinateMapper {
  constructor(textFrame: LayoutTextFrameElement, manager: EditManager);

  rebuild(): void;
  rebuildMappingsOnly(): void;      // 엔진 columnContents/cursorLineRanges 기반 매핑만 갱신 (span 재쿼리 없음)
  invalidateSpanCache(): void;      // span 캐시만 정리 (타이핑 핫패스)
  getLineRect(columnIndex: number, lineIndex: number): { top, left, width, height } | null;
  getCharRect(offset: number): DOMRect | null;
  getCharOffsetFromPoint(x: number, y: number): CursorPosition | null;
  getNearestOffsetFromPoint(x: number, y: number): CursorPosition | null;
  getTextRange(startOffset: number, endOffset: number): { top, left, width, height }[];
  getTextContent(startOffset: number, endOffset: number): string;
  getFirstColumnRect(): { top, left, fontSize } | null;
  getCursorPlacement(sourceOffset: number): CursorPlacement | null;
  getLineInfoBySourceOffset(sourceOffset: number): { columnIndex, lineIndex } | null;
  getLineStartSourceOffset(sourceOffset: number): number | null;
  findVisualLineBounds(sourceOffset: number): { start, end } | null;
  getSpanByOffset(offset: number): HTMLSpanElement | null;
  get totalLineCount: number;
}
```

#### 메서드

```ts
/**
 * 매퍼를 다시 빌드. `postRender()`(전체 재생성 렌더)에서 호출.
 */
rebuild(): void;
```

```ts
/**
 * 증분 렌더용 매핑 갱신 — 엔진 `columnContents`/`cursorLineRanges` 기반 매핑만
 * 재구축하고 span 캐시는 `invalidateSpanCache()` 수준으로만 정리한다.
 * 타이핑 핫패스에서 컬럼별 `querySelectorAll` 재쿼리가 제거된다.
 */
rebuildMappingsOnly(): void;
```

```ts
/**
 * 소스 오프셋의 글자 사각형 좌표 (viewport 기준).
 *
 * @param offset - 소스 오프셋
 * @returns DOMRect 또는 null
 */
getCharRect(offset: number): DOMRect | null;
```

```ts
/**
 * 화면 좌표 → 가장 가까운 소스 오프셋 (정확한 hit test).
 *
 * @param x - viewport X (px)
 * @param y - viewport Y (px)
 * @returns CursorPosition 또는 null
 */
getCharOffsetFromPoint(x: number, y: number): CursorPosition | null;
```

```ts
/**
 * 화면 좌표 → 가장 가까운 소스 오프셋 (대략적 hit test).
 * 공백 영역(줄의 처음/끝)도 처리.
 */
getNearestOffsetFromPoint(x: number, y: number): CursorPosition | null;
```

```ts
/**
 * 텍스트 범위를 화면 사각형 배열로 변환 (선택 하이라이트용).
 *
 * @param startOffset - 시작 오프셋
 * @param endOffset - 끝 오프셋
 * @returns 단락 로컬 px 좌표 사각형 배열
 */
getTextRange(startOffset: number, endOffset: number): {
  top: number; left: number; width: number; height: number;
}[];
```

```ts
/**
 * 소스 오프셋 범위의 실제 텍스트 (공백·줄바꿈 포함).
 */
getTextContent(startOffset: number, endOffset: number): string;
```

```ts
/**
 * 첫 번째 컬럼의 위치/글자 크기.
 */
getFirstColumnRect(): { top: number; left: number; fontSize: number } | null;
```

```ts
/**
 * 특정 오프셋이 속한 시각적 줄의 시작/끝 오프셋.
 */
findVisualLineBounds(sourceOffset: number): { start: number; end: number } | null;
```

```ts
/**
 * source 오프셋에 해당하는 DOM span 요소 (optimistic span 앵커 조회 전용 — 히트테스트 아님).
 * 컬럼 소속 판정은 `getLineInfoBySourceOffset`(엔진 라인 경계 단일 소스)으로 수행한다.
 */
getSpanByOffset(sourceOffset: number): HTMLSpanElement | null;
```

### `InsertController`

`EditManager.insertMode`가 활성화되었을 때 마우스 드래그로 새 요소를 그려서 삽입하는
컨트롤러. 일반적으로 직접 인스턴스화하지 않습니다.

```ts
class InsertController {
  constructor(document: LayoutPageElement);

  get mode: InsertMode | null;
  setMode(mode: InsertMode | null): void;
  startDrag(event: MouseEvent): void;
  destroy(): void;
}
```

```ts
/**
 * 컨트롤러의 현재 모드.
 */
get mode: InsertMode | null;
```

```ts
/**
 * 모드 변경. null이면 비활성.
 */
setMode(mode: InsertMode | null): void;
```

```ts
/**
 * mousedown 이벤트 위임.
 */
startDrag(event: MouseEvent): void;
```

```ts
/**
 * 컨트롤러 제거.
 */
destroy(): void;
```

### `LayoutEditController`

레이아웃 편집 모드에서 마우스/키보드 인터랙션을 처리하는 컨트롤러. `EditManager`가
자동으로 생성/관리합니다.

```ts
class LayoutEditController {
  constructor(doc: HTMLElement);

  attach(): void;
  detach(): void;
  destroy(): void;
}
```

```ts
/**
 * 이벤트 리스너를 등록하고 편집 모드를 활성화.
 */
attach(): void;
```

```ts
/**
 * 이벤트 리스너를 해제하고 편집 모드를 비활성.
 */
detach(): void;
```

```ts
/**
 * 컨트롤러 완전 제거.
 */
destroy(): void;
```

---

### `PlaceGunController`

Place Gun 클릭 배치를 관리하는 컨트롤러. `EditManager.placeGunActive`가 true일 때
문서 클릭을 감지하여 장전된 맨 위 항목을 클릭 위치의 기존 요소에 주입한다.

> **참고**: `EditManager`가 자동으로 `attach()`/`detach()`를 관리하므로 직접 호출할 필요가 없다.

```ts
class PlaceGunController {
  attach(): void;
  detach(): void;
}
```

#### 동작

- `attach()`: 문서 커서를 `copy`로 변경
- `detach()`: 커서 복원
- `handleFrameMouseDown(frame, event)`: frame의 mousedown 이벤트에서 호출. 매칭되는 기존 요소에 데이터 주입 (새 요소 생성 안 함)

#### 매칭 규칙

| 항목 contentType | 매칭 대상 frame `contentType` | 주입 대상 자식 요소 |
|------------------|----------------------------|---------------------|
| `'text'` | `'text-frame'` | `LayoutTextFrameElement` |
| `'image'` | `'image'` | `LayoutImageElement` |

매칭되는 요소가 없으면 항목을 소비하지 않고 no-op로 종료한다.

#### 데이터 주입

| 항목 contentType | 주입 동작 |
|------------------|-----------|
| `'text'` | `textFrame.content = item.content.body` + `EditManager.notifyTextChange(textFrame)` |
| `'image'` | `image.url = subType === 'ad' ? /storage/ad/{uid} : /storage/image/{uid}` (url setter가 자동으로 `render()` 호출) |

자세한 내용은 [`EDITING_PLACE_GUN.md`](./EDITING_PLACE_GUN.md) 참조.

---

### `TableKeyboardController`

표 키보드 단축키·셀 블록 선택·구조 편집 컨트롤러. `LayoutTableElement.keyboardController`로 접근.

```ts
class TableKeyboardController {
  // 셀 블록 selection
  get selection(): TableCellSelection | null;
  set selection(value: TableCellSelection | null): void;

  get active(): boolean;
  activate(): void;
  deactivate(): void;

  // 셀 블록 설정 (외부 호출)
  selectCell(td: LayoutTableCellElement): void;

  getSelectedCells(): LayoutTableCellElement[];
  handleKeyDown(event: KeyboardEvent): boolean;

  // 구조 편집 (selection이 null이면 no-op)
  handleMerge(): void;
  insertRowBelow(): void;
  insertRowAbove(): void;
  insertColRight(): void;
  insertColLeft(): void;
  deleteRow(): void;
  deleteCol(): void;
}
```

#### `selectCell(td)`

TD 요소를 전달하여 셀 블록 단일 선택을 설정한다. TD의 `cellLabel`에서 좌표를 추출하여 `selection`을 설정하고 overlay를 갱신한다. 다른 테이블의 기존 selection은 해제한다.

```ts
const td = tableEl.querySelector('x-layout-td');
tableEl.keyboardController.selectCell(td);
```

#### selection 가드

`insertRowBelow`/`insertRowAbove`/`insertColRight`/`insertColLeft`/`deleteRow`/`deleteCol`은 `selection`이 `null`이면 즉시 return한다. 셀 블록 모드에서만 동작한다.

자세한 내용은 [`EDITING_TABLE.md`](./EDITING_TABLE.md) 참조.

---

### `TableStructureEditor`

표 구조 편집 외부 API. `LayoutTableElement.structureEditor`로 접근. selection 가드 없이 직접 호출 가능.

```ts
class TableStructureEditor {
  mergeCells(selection: TableCellSelection): void;
  unmergeCell(cellCoord: CellCoord): void;

  insertRowBelow(): void;
  insertRowAbove(): void;
  insertColRight(): void;
  insertColLeft(): void;

  deleteRow(): void;
  deleteCol(): void;

  equalizeWidth(selection: TableCellSelection): void;
  equalizeHeight(selection: TableCellSelection): void;
}
```

#### 행/열 삽입 동작

- 행 삽입: 현재 행의 높이를 1/2로 분할 (기존 행 절반, 새 행 절반). `MIN_TABLE_ROW_HEIGHT`(5mm) 보장.
- 열 삽입: 현재 열의 너비를 1/2로 분할 (기존 열 절반, 새 열 절반). `MIN_TABLE_COL_WIDTH`(5mm) 보장.

자세한 내용은 [`EDITING_TABLE.md`](./EDITING_TABLE.md) 참조.

---

## Types

### Layout Types

#### `PageData`

```ts
type PageData = {
  id?: string;                         // 고유 식별자 (선택). 미지정 시 data setter에서 genUUID()로 자동 생성.
  pageNumber?: number;                 // explicit 면 번호 (1-based). 미지정(auto)은 저장하지 않고 배열 순서로 유효 번호를 해석.
  width: number;                       // mm (필수)
  height: number;                      // mm (필수)
  paddingTop?: number;                 // 기본 0
  paddingRight?: number;               // 기본 0
  paddingBottom?: number;              // 기본 0
  paddingLeft?: number;                // 기본 0
  bleedTop?: number;                   // 재단 여백(도련) 상단 — 기본 0 (omit-when-zero)
  bleedRight?: number;                 // 재단 여백 우측 (omit-when-zero)
  bleedBottom?: number;                // 재단 여백 하단 (omit-when-zero)
  bleedLeft?: number;                  // 재단 여백 좌측 (omit-when-zero)
  columns: number | number[];          // 균등 분할 또는 명시적 폭
  gap: number | number[];              // 균등 간격 또는 명시적 간격
  paragraphStyle: ParagraphStyle;      // 필수
  textStyle: TextStyle;                // 필수
  children?: FrameData[];
  /** @deprecated 문서 계층(`DocumentData.stories`)으로 이동. 레거시 입력 호환용 — 엔진은 문서 데이터의 stories만 읽는다. */
  stories?: StoryData[];
};
```

#### `DocumentData`

다중 페이지 문서 데이터. `<x-layout-document>`의 `data` 타입이다.

```ts
type DocumentData = {
  id?: string;
  pages?: PageData[];                  // 페이지 배열. 레거시 단일 페이지 입력은 normalizeDocumentData()가 1원소로 래핑.
  stories?: StoryData[];              // 스레딩 정의 (프레임 문단 id는 전 페이지 통틀어 유일).
  paragraphStyle: ParagraphStyle;      // 문서 전역 기본 문단 스타일 (문서→페이지 상속).
  textStyle: TextStyle;                // 문서 전역 기본 텍스트 스타일 (문서→페이지 상속).
  width: number;                       // 문서 기준 용지 너비 (mm) — 새 페이지 기본값.
  height: number;                      // 문서 기준 용지 높이 (mm) — 새 페이지 기본값.
  columns: number | number[];          // 문서 기준 컬럼 그리드 — 새 페이지 기본값.
  gap: number | number[];              // 문서 기준 컬럼 간격 — 새 페이지 기본값.
  paddingTop?: number;                 // 문서 기준 여백 — 새 페이지 기본값.
  paddingRight?: number;
  paddingBottom?: number;
  paddingLeft?: number;
  bleedTop?: number;                   // 문서 기준 재단 여백 — 새 페이지 기본값 (omit-when-zero).
  bleedRight?: number;
  bleedBottom?: number;
  bleedLeft?: number;
  outputMode?: 'pages' | 'spreads';    // 출력 모드 단일 소스 (기본 'pages'). pdf-gen이 이 필드만 읽는다.
  pageStart?: 'left' | 'right';         // 페이지 흐름 시작 방향 (기본 'right' — recto 시작).
  spreadPages?: number;                 // 펼침면 구성 페이지 수 (기본 1 — 단면).
};
```

**재단 여백(bleed)·출력 모드(outputMode)**

- `PageData.bleed*`는 trim(`width`/`height`) 밖으로 인쇄하는 잉크 영역(mm)이며, `padding`
  (안전 여백)과 **독립**이다. 레이아웃 좌표를 바꾸지 않는다 — 편집 표시와 PDF 박스·오프셋
  계산만 소비한다. 0/미설정은 직렬화에서 키를 방출하지 않는다(omit-when-zero).
- 유효 bleed 해석은 `resolveEffectiveBleed(page, options)`가 단일 소스다. `options.spreadsMode`
  + `innerEdges`를 주면 스프레드 인접 경계(접힘) bleed를 0으로 클램프한다. 편집 표시와
  pdf-gen이 같은 함수를 소비해 화면·출력이 어긋나지 않게 한다.
- `DocumentData.outputMode`는 출력 모드의 **단일 소스**다 (`'pages'` 기본 | `'spreads'`).
  pdf-gen은 문서 파일의 이 필드만 읽어 PDF 페이지 조성을 결정한다 — 호출부 인자·운영 정책은
  없다. 스프레드별·매체별·출력 작업별 설정은 존재하지 않으며, 편집은 페이지 패널이 소유한다.
- `DocumentData.bleed*`는 **새 페이지 추가 시 기본값**이다(padding 패턴과 동일). 레거시
  children 루트 래핑에서는 페이지 필드로 복사되지 않는다(문서 기본값은 생성 시점 개념).

**레거시 정규화 계약 — `normalizeDocumentData(raw)`**

`DocumentData.pages`가 단일 소스지만, 저장 파일·외부 입력에는 페이지 개념이 없는
레거시 단일 캔버스(`children` 루트)가 남아 있을 수 있다. `normalizeDocumentData`는 이 둘을
하나의 신형 문서로 정규화하는 **순수 함수**이며, DOM `data` setter와 `DocumentEngine`이
공유한다.

- `pages`가 있으면 그대로 반환한다(신형). `pageStart`/`spreadPages` 기본값만 보충한다.
- `pages`가 없고 루트 `children`이 있으면 **1원소 `pages`로 래핑**한다. 이때 문서 레벨
  `width`/`height`/`columns`/`gap`/`paddingTop|Right|Bottom|Left`를 `pages[0]`에 복사한다.
  특히 **padding 4면을 누락하면 페이지 그리드가 좌측 0에서 시작해 컬럼 폭 합계보다 남는
  폭이 전부 우측 여백으로 보이는 좌표 붕괴**가 발생하고, 같은 정규화를 쓰는 인쇄(pdf-gen)도
  함께 어긋난다.
- `pageStart` 기본값은 `'right'`(recto 시작), `spreadPages` 기본값은 **1**(단면, 한 번에
  한 면)이다.
- `DocumentData.children`은 **deprecated**(레거시 단일 캔버스)이며, `PageData.stories`도
  deprecated(문서 레벨 `DocumentData.stories`가 단일 소스)다. 소비자는 `pages[0].children`
  또는 `normalizeDocumentData(...).pages`를 읽어야 한다 — 루트 `children`을 직접 읽으면
  신형 문서에서 항상 빈 배열이 된다.
- lockup 메타데이터가 있으면 이 함수가 레지스트리를 검증·치유한다(무효 엔트리 drop,
  `memberIds`를 부모 `children` 순서로 정렬, orphan prune). lockup이 없으면 `lockups`
  필드를 방출하지 않는다(byte-identity).

```ts
import { normalizeDocumentData } from 'layout-element';

normalizeDocumentData({
  width: 350, height: 540, columns: 5, gap: 3,
  paddingLeft: 10, paddingRight: 10, paragraphStyle: {}, textStyle: {},
  children: [frame],
});
// → {
//   pages: [{
//     width: 350, height: 540, columns: 5, gap: 3,
//     paddingLeft: 10, paddingRight: 10, children: [frame],
//   }],
//   pageStart: 'right', spreadPages: 1,
// }
```

#### `FrameData`

```ts
type FrameData = {
  type: 'frame';
  id?: string;
  left: number;        // mm (static: 컬럼 인덱스)
  top: number;         // mm
  width: number;       // mm (static: 컬럼 수)
  height: number;      // mm (static: 줄 수)
  position?: 'static' | 'absolute';  // 기본 'static'
  zIndex?: number;
  backgroundColor?: string;   // ColorRegistry 등록 이름
  backgroundOpacity?: number; // 0~1, 생략 시 1
  borderTopWidth?: number;
  borderRightWidth?: number;
  borderBottomWidth?: number;
  borderLeftWidth?: number;
  borderColor?: string;
  borderStyle?: 'solid' | 'dotted' | 'dashed';
  borderRadius?: FrameBorderRadius;    // 모서리 둥글기 (mm). omit-when-zero (ENGINE.md §20)
  shape?: FrameShape;                 // 외곽 경계 형태 ('rect' | 'ellipse' | 'line'). omit-when-undefined (ENGINE.md §22·§23)
  lineStyle?: FrameLineStyle;           // 직선(shape === 'line') 전용 스타일. omit-when-default (ENGINE.md §23)
  paddingTop?: number;
  paddingRight?: number;
  paddingBottom?: number;
  paddingLeft?: number;
  role?: FrameRole;
  contentUid?: string;
  groupMember?: string;
  priority?: number;
  lock?: boolean;
  rotation?: number;                   // 프레임 회전 각도 (도, CSS 시계 방향 +). omit-when-zero — 0 저장 금지 (ENGINE.md § 13.6)
  crossPage?: CrossPageDescriptor;     // 다중 면 걸침 선언 (면 직속 프레임만 — ENGINE.md § 14.2)
  children?: FrameData[] | TextFrameData | TextData | ImageData | TableData;
};

type FramePosition = 'static' | 'absolute';
type FrameBorderStyle = 'solid' | 'dotted' | 'dashed';
type FrameBorderRadius = number | { tl?: number; tr?: number; br?: number; bl?: number };
type ResolvedCornerRadii = { tl: number; tr: number; br: number; bl: number };
type FrameShape = 'rect' | 'ellipse' | 'line';
type LineStrokeStyle = 'solid' | 'dotted' | 'dashed' | 'dash-dot' | 'double';
type LineCap = 'butt' | 'round' | 'square';
type LineArrowhead =
  | 'none' | 'triangle' | 'triangle-open' | 'stealth'
  | 'circle' | 'circle-open' | 'diamond' | 'bar';
type FrameLineStyle = {
  strokeWidth?: number;           // 선 굵기 (mm, 0.05~50, 기본 0.3)
  strokeColor?: string;           // ColorRegistry CMYK 키 (기본 'black')
  strokeStyle?: LineStrokeStyle;  // 기본 'solid'
  lineCap?: LineCap;              // 기본 'butt'
  startArrow?: LineArrowhead;     // 시작점(P1) 화살표 (기본 'none')
  endArrow?: LineArrowhead;       // 끝점(P2) 화살표 (기본 'none')
  arrowScale?: number;            // 화살표 배율 (0.5~3.0, 기본 1)
};
type ResolvedLineStyle = {
  strokeWidth: number;
  strokeColor: string;
  strokeStyle: LineStrokeStyle;
  lineCap: LineCap;
  startArrow: LineArrowhead;
  endArrow: LineArrowhead;
  arrowScale: number;
};

type CrossPageDescriptor = {
  direction: 'next';        // 항상 'next' (소유 면 = 최좌측 정규화)
  destCount: number;        // 걸친 면 수 (≥ 1)
  destWidth?: number;       // [static] 끝 면에서 차지할 단 수
  destWidthMm?: number;     // [absolute] 끝 면 content 좌측에서의 mm 폭
};
type FrameRole =
  | 'group-article' | 'body' | 'image' | 'title' | 'caption'
  | 'group-image' | 'header' | 'ad' | 'none';
```

#### `TextFrameData`

```ts
type TextFrameWrapMode = 'frame' | 'none';

type TextFrameData = {
  type: 'text-frame';
  id?: string;
  column?: number | number[];
  gap?: number | number[];
  content: string | (string | TextInlineData)[];
  paragraphStyle?: ParagraphStyle;
  textStyle?: TextStyle;
  zIndex?: number;
  textWrapMode?: TextFrameWrapMode;
};
```

`textWrapMode` — 다른 textFrame가 이 textFrame를 감싼 프레임를 텍스트 회피 대상으로 취급할지 제어. 기본값 `'frame'` (회피 대상). `'none'`으로 설정하면 다른 textFrame가 이 프레임와 겹쳐도 텍스트를 회피하지 않는다. 본문과 시각적으로 겹치되 텍스트 회피가 필요 없는 영역에 사용.

#### `TextData`

```ts
type TextData = {
  type: 'text';
  id?: string;
  content: string;
  paragraphStyle?: ParagraphStyle;
  textStyle?: TextStyle;
};
```

#### `TextInlineData` / `TextPartData` / `TextLineData`

```ts
type TextInlineData = {
  content: string;
  textInlineStyle?: TextInlineStyle;
};

type TextWrapParts = { x1: number; x2: number };

type TextPartData = {
  content: string[];
  left: number;     // mm (오버랩 회피 여백)
  width: number;    // mm
  charOffsets?: number[];  // 글자별 파트 내 x 오프셋 (mm, 정렬 반영 — _computeCharOffsets 산출)
  inlineStyles?: (TextInlineStyle | undefined)[]; // 글자별 인라인 스타일 (content와 평행)
  hangs?: ('start' | 'end' | undefined)[];        // 걸침 글자 마킹 (content와 평행 — TEXT_ENGINE.md §23.4)
  decorationRects?: TextDecorationRect[];          // 밑줄/취소선 rect (파트 로컬 mm — TEXT_ENGINE.md §25.2)
};

type TextLineData = {
  firstOfBlock?: boolean;
  firstOfText?: boolean;
  endOfBlock?: boolean;
  endOfText?: boolean;
  parts: TextPartData[];
  maxFontSize?: number;   // 이 줄의 최대 폰트 크기 (mm) — 라인 높이 산출 근거
  lineHeight?: number;    // 이 줄의 높이 (mm) — computeLineHeightMm(lineGap, lineGapMode, maxFontSize)
};
```

`TextInlineData`는 연속 텍스트 흐름 안에서 스타일이 적용된 런(span 구간)이다. 독립 블록이 아니며, 런은 여러 라인에 걸쳐 흐를 수 있고 한 라인에 여러 런이 포함될 수 있다. `\n`이 라인 경계를 만들고, `\n` 다음 라인 시작에 문단 indent가 적용된다.

`TextLineData`는 **내부 전용** — `TextFrameEngine`이 자동 생성합니다. `firstOfBlock`/`endOfBlock`은 독립 블록이 아니라 `\n`으로 구분되는 라인의 시작/끝을 표시하는 플래그이다.

#### `ImageData`

`x`/`y`/`width`/`height`는 모두 **mm 단위**로 통일됩니다. `ImageEngine.displayRect`가 표시 위치/크기의 단일 소스입니다:

- `objectFit`이 `'cover'`/`'contain'`/`'fill'`이면: `x`/`y`/`width`/`height` **입력값을 무시**하고 `objectFit` + `originalWidth`/`originalHeight` + 프레임 크기로 자동 계산한 값으로만 렌더링합니다.
- `objectFit`이 `'none'`이면: `x`/`y`/`width`/`height` **입력값을 그대로** 사용합니다. 원본 이미지 전체를 `width`×`height`(mm) 크기로 리사이즈하여 프레임 내 `(x, y)`에 배치하며, 프레임 밖은 캔버스 clip으로 잘립니다(= 크롭).

```ts
type ImageObjectFit = 'cover' | 'fill' | 'contain' | 'none';

type TextWrapMode = 'contour' | 'frame' | 'none';

type ImageData = {
  type: 'image';
  id?: string;
  /** 프레임 내 이미지 표시 시작 X (mm). objectFit 'none'일 때만 반영. 음수면 원본 오른쪽이 크롭. 생략 시 0. */
  x?: number;
  /** 프레임 내 이미지 표시 시작 Y (mm). objectFit 'none'일 때만 반영. 음수면 원본 아래쪽이 크롭. 생략 시 0. */
  y?: number;
  /** 이미지 표시 너비 (mm). objectFit 'none'일 때만 반영. 생략 시 원본 너비(1:1). */
  width?: number;
  /** 이미지 표시 높이 (mm). objectFit 'none'일 때만 반영. 생략 시 원본 높이(1:1). */
  height?: number;
  /** 캔버스 렌더링 해상도 (DPI). mm→canvas px 변환 전용. */
  dpi: number;
  /** 이미지 URL. urlLoader가 설정되면 로더를 거쳐 변환. */
  url: string;
  /** 렌더링 순서 (z-index). */
  zIndex?: number;
  /** 오버랩 감지 시 이미지 불투명 픽셀 주변 패딩 (mm). */
  textWrapOffset?: number | {
    top?: number; right?: number; bottom?: number; left?: number;
  };
  /**
   * 오버랩 처리 모드. 'contour'=불투명 픽셀 윤곽 따라 흐름(기본값),
   * 'frame'=프레임 rect 기준 회피, 'none'=오버랩 회피 없음.
   */
  textWrapMode?: TextWrapMode;
  /** 원본 이미지 너비 (mm). Place Gun에서 px/dpi×25.4로 변환하여 주입. */
  originalWidth?: number;
  /** 원본 이미지 높이 (mm). Place Gun에서 px/dpi×25.4로 변환하여 주입. */
  originalHeight?: number;
  /**
   * object-fit 모드. ImageEngine.displayRect가 표시 위치/크기 계산의 단일 소스.
   * 'cover'/'contain'/'fill'=입력 x/y/w/h 무시 후 자동 계산,
   * 'none'=입력값 그대로 사용. 기본값 'cover'.
   */
  objectFit?: ImageObjectFit;
};
```

#### `TableData`

표 데이터. `FrameData.children`에 직접 지정. 테이블 자체의 위치/크기는 부모 frame가 정의하며,
테이블은 부모 frame의 콘텐츠 영역을 가득 채운다.

```ts
type TableData = {
  type: 'table';
  id?: string;
  /**
   * 컬럼별 너비(mm).
   * - `number` = 모든 컬럼 동일 너비
   * - `number[]` = 컬럼별 개별 너비. 합이 부모 frame 콘텐츠 폭과 일치 권장.
   * - 누락 시 콘텐츠 폭을 컬럼 수로 균등 분할.
   */
  colWidths?: number | number[];
  /** 면(face) 기반 보더 정의 — 셀이 아닌 테이블이 관리. `TableBorderStore`로 로드. */
  borders?: TableBorders;
  /** 행 데이터. */
  children: TableRowData[];
};
```

#### `TableRowData`

```ts
type TableRowData = {
  type: 'tr';
  id?: string;
  /** 행 높이(mm). */
  height: number;
  /** 셀 데이터. */
  children: TableCellData[];
};
```

#### `TableCellData`

각 셀은 frame들을 자식으로 가지며(textFrame/image/nested-table은 항상 frame로 감싸임),
자체 `GridCalculatorEngine`(columns=1)를 보유하여 cell 내부를 frame 배치 컨텍스트로 동작시킨다.

```ts
type TableCellData = {
  type: 'td';
  id?: string;
  colspan?: number;                                 // 열 병합. 기본 1
  rowspan?: number;                                 // 행 병합. 기본 1
  backgroundColor?: string;                         // ColorRegistry CMYK 이름
  backgroundOpacity?: number;                       // 0~1, 생략 시 1
  /** 대각선. 셀 내부에 그려짐. 복수 지정 가능(X 표시). */
  diagonals?: Array<'tl-br' | 'tr-bl'>;
  diagonalWidth?: number;                           // 대각선 두께 (mm, 0 = 없음)
  diagonalColor?: string;                           // 대각선 색상 (CMYK 이름)
  paddingTop?: number;                             // mm, 기본 0
  paddingRight?: number;                            // mm, 기본 0
  paddingBottom?: number;                           // mm, 기본 0
  paddingLeft?: number;                             // mm, 기본 0
  /** 셀 내용. FrameData[]만 허용. */
  children: FrameData[];
};
```

> **보더는 TableCellData에 없다**: 테이블 보더는 셀이 아닌 테이블이 면(face) 단위로 관리한다 (`TableData.borders` → `TableBorderStore`의 `hFaces`/`vFaces`). 셀 보더 읽기/쓰기는 `TableElement.setCellBorder/getCellBorder/resetCellBorder` 경유. 구 per-cell `borderTop/Right/Bottom/Left` 필드(`CellBorderEdge`)는 타입에서 제거되었다.

#### `GuideColumnData`

```ts
type GuideColumnData = {
  type: 'guide-column';
  id?: string;
  left: number;
  top: number;
  width: number;
  height: number;
  visible: boolean;
  fontSize: number;
  lineHeight: number;
};
```

### Style Types

#### `TextStyle`

```ts
type TextStyle = {
  color?: string;          // CSS 색상 또는 CMYK 이름
  fontFamily?: string;
  fontWeight?: number;     // 기본 400
  fontStyle?: 'normal' | 'italic';
  fontSize?: number;       // mm, 기본 4
  letterSpacing?: number;  // em
  widthRatio?: number;     // 장평, 기본 1
  spaceRatio?: number;     // 공백 최소 너비 (em), 기본 0.5
  underline?: boolean;        // 밑줄 — CSS text-decoration이 아닌 실제 선(rect). 기본 false
  breakline?: boolean;        // 취소선(중앙선) — 실제 선(rect). 기본 false
  outline?: number;           // 글자 외곽선 두께 (em). 0이면 없음. 기본 0
  underlineColor?: string;    // 밑줄 색상 (CMYK 이름). 미지정 시 글자 color
  breaklineColor?: string;    // 취소선 색상. 미지정 시 글자 color
  outlineColor?: string;      // 외곽선 색상. 미지정 시 글자 color
};
```

장식 필드(underline/breakline/outline)의 좌표는 엔진이 mm로 산출하는 단일 소스다 — 상세는 `TEXT_ENGINE.md` §25 참조.

#### `ParagraphStyle`

```ts
type HangingPunctuationConfig = {
  lineEnd?: boolean | 'always'; // 행말 걸침. true=표준(오버플로우 시), 'always'=강제(들어맞은 부호도 걸침). 기본 false
  lineStart?: boolean;          // 행두 걸침: 열기 부호를 다음 줄 시작 왼쪽 밖으로. 기본 false
};

type ParagraphStyle = {
  lineGap?: number;        // mode에 따라 배율('ratio') 또는 mm('fixed'/'fixed-min'), 기본 1.25
  lineGapMode?: 'ratio' | 'fixed' | 'fixed-min';  // 행간 계산 모드, 기본 'ratio'
  verticalAlign?: 'top' | 'center' | 'bottom';  // 기본 'top'
  textAlign?: 'left' | 'right' | 'center' | 'justify';  // 기본 'justify'
  hangingPunctuation?: boolean | HangingPunctuationConfig;  // 걸침표. 기본 false
  wordWrap?: boolean;      // 워드 래핑 (영문·숫자 단위 줄바꿈). 기본 false
  spaceBefore?: number;    // 문단 앞 간격 (mm, ≥ 0). 기본 0
  spaceAfter?: number;     // 문단 뒤 간격 (mm, ≥ 0). 기본 0
  leftIndent?: number;     // 좌측 들여쓰기 (mm, ≥ 0). 기본 0
  rightIndent?: number;    // 우측 들여쓰기 (mm, ≥ 0). 기본 0
  firstLineIndent?: number; // 첫 줄 들여쓰기/내어쓰기 (mm, 음수=내어쓰기). 기본 0
};
```

`hangingPunctuation`: 걸침표(행말/행두 걸침) 설정. `true`면 양방향 ON, 객체면 방향별 설정. `false`/`undefined`(기본)면 기존 배치와 byte 단위로 동일하다. 걸침은 금칙 교정에 우선하며, 걸침 ON 시 컬럼/문단 `overflow`가 `visible`로 전환되어 부호가 틀 밖으로 렌더링된다. 상세는 `TEXT_ENGINE.md` §23 참조.

`wordWrap`: 워드 래핑(영문·숫자 단위 줄바꿈) 설정(비인라인 필드). `true`면 영문 대소문자·숫자 토큰이 줄 끝에서 분리되지 않고 통째로 다음 줄(또는 다음 파트·컬럼)로 이동한다. 숫자 내부 `.`/`,`(앞뒤가 모두 alnum)도 워드에 포함되어 "3.14", "1,000"이 분리되지 않는다. 단어가 파트 폭보다 길면 `overflow-wrap: break-word` 방식으로 파트 폭에 맞춰 강제 분할한다(최소 1자 보장). `false`/`undefined`(기본)면 기존 글자 단위 배치와 byte 단위로 동일하다. 한글은 워드 글자가 아니므로 ON 상태에서도 기존 글자 단위 줄바꿈이 유지된다. 워드 무결성은 금칙·걸침 교정보다 우선한다 — 워드 글자를 이동시켜야 하는 교정은 건너뛴다(행두 금칙 위반이 남을 수 있다). 상세는 `TEXT_ENGINE.md` §24 참조. 검증: `scripts/verify-word-wrap.mjs`.

`lineGapMode`: `lineGap`의 해석을 제어하는 문단 스타일(비인라인 필드)이다. 검증: `scripts/verify-line-gap-mode.mjs`.

- **`'ratio'` (기본)** — `lineGap`을 fontSize 배율로 해석. 기존 동작과 byte-identical. (`lineHeight = maxFontSize × lineGap`)
- **`'fixed'`** — `lineGap`을 **고정 mm** 행 높이로 해석 (InDesign 고정 행간). `lineGap < fontSize`이면 글자가 행 간 겹친다 (의도된 동작).
- **`'fixed-min'`** — `lineGap`을 **최소 보장 mm**로 해석. 라인의 `maxFontSize`(인라인 오버라이드 포함)가 고정값보다 크면 그 값(maxFontSize 자체, 배율 재적용 없음)으로 스케일업.

`lineGap` 생략 시 모드별 기본값이 적용된다 (`resolveLineGap` 단일 소스): `'ratio'` → `DEFAULT_LINE_GAP`(1.25, 배율), `'fixed'`/`'fixed-min'` → `DEFAULT_LINE_GAP_FIXED`(6mm). `lineGap`이 명시(또는 상속)되어 있으면 항상 그 값이 모드로 해석된다.

> **UI 권고 — 모드 전환 시 값 단위 변환**: `lineGapMode`만 전환하고 `lineGap`을 그대로 두면 상속/명시 값이 새 모드로 재해석된다 (예: 1.2 배율 → 1.2mm 고정). UI에서 모드를 전환할 때는 값을 함께 변환해야 한다 (ratio → fixed: 현재 fontSize 곱셈, fixed → ratio: 나눗셈 — 호스트 앱 책임).
>
> **두 층위 소스**: static frame 그리드 좌표·`absHeight`·insert 스냅·가이드 컬럼은 **문서 수준** `PageData.paragraphStyle`의 모드를 따르고, 문단 텍스트 라인 높이는 문단 자체 effective 스타일의 모드를 따른다. 두 층위가 다른 모드이면 그리드 단위와 텍스트 행간이 어긋날 수 있다 (기존 `lineGap`과 동일한 구조).

#### `TextInlineStyle`

```ts
type TextInlineStyle = {
  fontFamily?: string;
  fontSize?: number;       // mm
  fontWeight?: number;
  fontStyle?: 'normal' | 'italic';
  color?: string;
  letterSpacing?: number;  // 자간 (em 단위). 미정의 시 문단 effective 값
  widthRatio?: number;     // 장평 비율. 미정의 시 문단 effective 값
  spaceRatio?: number;     // 공백 최소 너비 비율 (em 단위). 미정의 시 문단 effective 값
  underline?: boolean;     // 밑줄. 미정의 시 문단 effective 값
  breakline?: boolean;     // 취소선. 미정의 시 문단 effective 값
  outline?: number;        // 외곽선 두께 (em). 미정의 시 문단 effective 값
  underlineColor?: string; // 밑줄 색상 (런 오버라이드)
  breaklineColor?: string; // 취소선 색상 (런 오버라이드)
  outlineColor?: string;   // 외곽선 색상 (런 오버라이드)
};
```

`letterSpacing`/`widthRatio`/`spaceRatio`(및 장식 필드)는 런 단위 오버라이드 가능하며, 미정의 시 문단 effective(`TextStyle` → `InheritStyle` → 기본값) 폴백 체인을 따른다 — 모든 폭 소비처(배치/charOffsets/getCharRect/printPostData)가 동일 폴백을 사용한다.

#### `InheritStyle`

```ts
type InheritStyle = TextStyle & ParagraphStyle & {
  parentWidth: number;     // mm
  parentHeight: number;    // mm
  paddingTop?: number;
  paddingRight?: number;
  paddingBottom?: number;
  paddingLeft?: number;
};
```

### Print Types

#### `PrintPostData`

```ts
type PrintPostData<T = FrameData | ImageData | TextFrameData | TableData | TableRowData | TableCellData> = {
  color?: CMYKColor;       // 인쇄용 CMYK 색상 (frame 테두리)
  backgroundColor?: CMYKColor;  // 배경색 CMYK (frame/td)
  backgroundOpacity?: number;  // 배경 투명도 (frame/td)
  data: T;                 // 원본 데이터. data.type이 요소 종류 구분자
  rect: PrintPostDataRect;  // mm 단위
  chars?: PrintPostDataChar[];  // textFrame 전용. 글자별 렌더링 정보
  decorations?: PrintPostDecoration[];  // textFrame 전용. 밑줄/취소선 세그먼트 (절대 mm — TEXT_ENGINE.md §25.4)
  borderEdges?: PrintPostBorderEdge[];  // table 전용. 보더 엣지 정보 (mm)
  diagonals?: PrintPostDiagonal[];      // td 전용. 셀 대각선 정보 (mm)
  clipShape?: 'ellipse';               // image 전용. 소유 프레임 shape === 'ellipse'일 때 타원 클리핑 (omit-when-undefined, ENGINE.md §22)
};

type PrintPostDataRect = {
  x: number;      // mm
  y: number;
  width: number;
  height: number;
};

type PrintPostDataChar = {
  char: string;              // 글자
  rect: PrintPostDataRect;   // 글자별 위치·크기 (mm)
  fontFamily: string;        // CSS font-family
  fontSize: number;          // 폰트 크기 (mm)
  fontWeight: number;        // 폰트 굵기 (예: 400, 700)
  fontStyle: 'normal' | 'italic';  // 폰트 스타일 — `inlineStyle → textStyle → inheritStyle → 'normal'`
  widthRatio: number;        // 장평 비율 — `inlineStyle → textStyle → inheritStyle → DEFAULT_WIDTH_RATIO` (글자별 런 오버라이드 가능)
  letterSpacing: number;     // 자간 (em 단위) — 동일 폴백 체인 (글자별)
  spaceRatio: number;        // 공백 너비 비율 (em 단위) — 동일 폴백 체인 (글자별)
  color: CMYKColor;           // CMYK 색상 (ColorRegistry에서 색상 명칭으로 조회)
  outline: number;            // 외곽선 두께 (mm — 인쇄는 em이 아닌 mm로 정규화). 0이면 없음
  outlineColor: CMYKColor;    // 외곽선 색상 (CMYK)
};
```

`PrintPostDataChar.color` 결정 우선순위 (화면 렌더링의 글자별 CSS 상속과 동일):

1. `part.inlineStyles[charIndex]?.color` — 글자별 인라인 런 오버라이드
2. `textFrame.textStyle.color` — 단락 수준 글자 스타일
3. `textFrame.inheritStyle.color` — 부모에서 상속된 색상
4. 폴백 — K100 검정 `{ c:0, m:0, y:0, k:255 }` (`ColorRegistry._defaultColor`와 동일)

> `ColorRegistry.get('default')`는 브라우저 구현에서 `Error`를 throw하므로, 엔진의 `buildTextFramePrintPostData`는 폴백 시 `ColorRegistry.get()`를 호출하지 않고 직접 `{ c:0, m:0, y:0, k:255 }` 리터럴을 사용한다.

`inlineStyle.color`만 확인하면 단락 레벨(`textStyle.color`)이나 상속(`inheritStyle.color`)으로 색상을 지정한 일반 텍스트가 검은색 default로 폴백되어, 검은 배경 프레임 안의 흰 글자가 보이지 않는 버그가 발생한다.

#### `ColorMap`

```ts
type ColorMap = {
  rgb: RGBColor;
  cmyk: CMYKColor;
};

type RGBColor = { r: number; g: number; b: number };
type CMYKColor = { c: number; m: number; y: number; k: number };
type CMYKColorSet = { [name: string]: CMYKColor };
```

### Edit Types

#### `CursorPosition`

```ts
type CursorPosition = {
  textOffset: number;  // 0-based, '\n' 포함
};
```

#### `SelectionRange`

```ts
class SelectionRange {
  readonly anchor: CursorPosition;
  readonly focus: CursorPosition;

  constructor(anchor: CursorPosition, focus: CursorPosition);

  /** 오프셋 두 개로 SelectionRange 생성 */
  static fromOffsets(anchor: number, focus: number): SelectionRange;

  /** anchor/focus를 문서 순서대로 정렬 */
  normalized(): { start: CursorPosition; end: CursorPosition };
}
```

#### `InsertMode` / `InsertEventDetail`

```ts
type InsertType = 'frame' | 'text' | 'text-frame' | 'image' | 'table';
type InsertPosition = 'absolute' | 'static';

interface InsertMode {
  type: InsertType;
  position: InsertPosition;
  tableRows?: number;       // type === 'table'일 때만. 기본 3
  tableCols?: number;       // type === 'table'일 때만. 기본 3
  tableFillCells?: boolean; // type === 'table'일 때만. 기본 true — false면 빈 셀(children: [])로 생성
}

interface InsertEventDetail {
  type: InsertType;
  position: InsertPosition;
  element: HTMLElement;    // 삽입된 프레임
  container: HTMLElement;  // 부모
  left: number;            // static: 컬럼 인덱스, absolute: mm
  top: number;             // static: 라인 인덱스, absolute: mm
  width: number;
  height: number;
  zIndex: number;
  canceled: boolean;       // ESC로 취소 시 true
}
```

#### `LayoutElement` (EditManager 보조 타입)

```ts
type LayoutElement = LayoutFrameElement | LayoutTableCellElement;
```

#### `PlaceGunItem` / `PlaceGunChangeEventDetail`

```ts
type PlaceGunContentType = 'text' | 'image' | 'element' | 'style' | 'story';
type PlaceGunSubType = 'article' | 'image' | 'ad' | 'element' | 'style' | 'toc' | 'index';

type ArticleContent = {
  uid: string;       // 기사 고유 식별자
  title: string;     // 기사 제목
  body: string;       // 기사 본문 텍스트
  byline: string;    // 기자명(검별). 빈 문자열 가능 — 주입 시 본문 맨 뒤에 `\t{byline}`으로 결합
};

type ImageContent = {
  uid: string;        // 이미지/광고 고유 식별자
  caption: string;    // 이미지/광고 설명 (캡션)
  url: string;         // 이미지/광고 접근 URL
  /** 원본 이미지 너비 (픽셀). Place Gun 주입 시 ImageData.originalWidth로 전달. */
  width: number;
  /** 원본 이미지 높이 (픽셀). Place Gun 주입 시 ImageData.originalHeight로 전달. */
  height: number;
  /** 이미지 해상도 (DPI). Place Gun 주입 시 ImageData.dpi로 전달. */
  dpi: number;
};

type ElementPatternContent = {
  uid: string;                      // 패턴 고유 식별자
  frameData: FrameData;                 // 저장된 FrameData 트리 (id 제거, 최상위 left/top=0)
  position: 'static' | 'absolute';  // 주입 시 클릭 위치 기준 좌표 계산에 사용
};

type StylePatternContent = {
  uid: string;                                  // 패턴 고유 식별자
  textStyle: Partial<TextStyle>;                // 주입 시 클릭 textFrame의 textStyle 덮어쓰기
  paragraphStyle: Partial<ParagraphStyle>;      // 주입 시 paragraphStyle 덮어쓰기
};

type StoryPlaceContent =
  | {
      role: 'toc';       // 파생 스토리 종류 (목차)
      tocStyleId: string; // 배치 커밋 시점에 (재)생성할 TOC 스타일 id
    }
  | {
      role: 'index';              // 파생 스토리 종류 (색인)
      options: IndexGenerateOptions; // 배치 시점까지 item에 스냅샷으로 보관
    };

type PlaceGunItem = {
  contentType: PlaceGunContentType;
  subType: PlaceGunSubType;        // URL 패턴 결정용
  title: string;                    // 패널 표시용 제목
  sourceId: string;                 // 원본 컨텐츠 고유 식별자
  content: ArticleContent | ImageContent | ElementPatternContent | StylePatternContent | StoryPlaceContent;
};

type PlaceGunChangeEventDetail = {
  items: PlaceGunItem[];
  paused: boolean;
};
```

자세한 Place Gun 동작 명세는 [`EDITING_PLACE_GUN.md`](./EDITING_PLACE_GUN.md) 참조.

---

## Constants

`@/constants`에서 export되는 모든 상수:

| 이름 | 값 | 단위 | 설명 |
|---|---|---|---|
| `DEFAULT_BORDER_STYLE` | `'solid'` | — | 프레임 테두리 기본 스타일. |
| `DEFAULT_FONT_SIZE` | `4` | mm | 글자 크기 기본값. |
| `DEFAULT_FONT_STYLE` | `'normal'` | — | 폰트 스타일 기본값. |
| `DEFAULT_FONT_WEIGHT` | `400` | — | 폰트 굵기 기본값. |
| `DEFAULT_LINE_GAP` | `1.25` | — | `lineHeight = fontSize × lineGap` (ratio 모드). |
| `DEFAULT_LINE_GAP_MODE` | `'ratio'` | — | 행간 계산 모드 기본값. |
| `DEFAULT_LINE_GAP_FIXED` | `6` | mm | fixed/fixed-min 모드에서 lineGap 생략 시 기본값. |
| `DEFAULT_IMAGE_DPI` | `72` | DPI | 이미지 기본 해상도. |
| `DEFAULT_SPACE_RATIO` | `0.5` | em | 공백 최소 너비. |
| `DEFAULT_LETTER_SPACING` | `-0.1` | em | 자간. |
| `DEFAULT_WIDTH_RATIO` | `1` | — | 장평 (글자 가로폭 비율). |
| `DEFAULT_TEXT_ALIGN` | `'justify'` | — | 양쪽 정렬. |
| `DEFAULT_VERTICAL_ALIGN` | `'top'` | — | 상단 정렬. |
| `DEFAULT_HANGING_PUNCTUATION` | `false` | — | 걸침표 기본값. |
| `DEFAULT_WORD_WRAP` | `false` | — | 워드 래핑 기본값. |
| `DEFAULT_PARAGRAPH_RENDER_MODE` | `'canvas'` | — | 문단 렌더 표면 기본 모드 (TEXT_ENGINE.md §28). |
| `DEFAULT_CANVAS_DRAW_MODE` | `'glyph'` | — | canvas 텍스트 드로잉 기본 방식 (opentype 글리프 Path2D). |
| `PARKED_PAGE_ATTR` | `'data-parked-page'` | — | park된 페이지 플레이스홀더 식별 속성. |
| `Z_INDEX_MAX_LAYOUT` | `90000` | — | 레이아웃 요소 zIndex 최댓값. 90001 이상은 예약 범위. |
| `Z_INDEX_RESIZE_HANDLE` | `99999` | — | 예약: 리사이즈 핸들. |
| `Z_INDEX_TYPE_LABEL` | `99998` | — | 예약: 타입 라벨. |
| `Z_INDEX_INSERT_PREVIEW` | `99997` | — | 예약: 삽입 미리보기 오버레이. |
| `Z_INDEX_AI_PROCESSING` | `99996` | — | 예약: AI 처리 중 오버레이. |
| `Z_INDEX_TEXTAREA` | `9999` | — | 예약: 텍스트 편집 textarea·히트 레이어 (편집 어포던스 — 레이아웃 데이터 아님). |
| `Z_INDEX_ROLE_AD` | `91000` | — | 역할 고정 z-index: 광고 (ad). |
| `Z_INDEX_ROLE_HEADER` | `91001` | — | 역할 고정 z-index: 면머리 (header). |

---

## Utilities

`@/utils`에서 export되는 함수들. 패키지 진입점(`src/index.ts`)이 `export * from './utils'`로
재노출하므로 `import { genUUID, PageMountManager } from 'layout-element'`로 직접 가져올 수 있다.

> `genRandom`은 `@/utils/random.ts`에 존재하지만 `utils/index.ts`에서 export되지 않으므로
> 패키지 진입점에서도 사용할 수 없다. 오버랩 판정 유틸은 **엔진 계층**(`@/engine`)에서
> `checkTextWrapMm(a: AbsRect, b: AbsRect)` / `mergeTextWrapParts()` / `computeTextWrapSizeMm()`로
> 제공된다 — DOM 요소가 아닌 mm rect 순수 함수다.

### `checkTextWrapMm(a, b)`

```ts
/**
 * 두 mm 사각형이 교차하는지 검사 (순수 함수 — DOM-free).
 *
 * @param a - AbsRect (absLeft/absTop/absWidth/absHeight)
 * @param b - AbsRect
 * @returns mm 영역 교차 여부
 */
export function checkTextWrapMm(a: AbsRect, b: AbsRect): boolean;
```

### `mergeTextWrapParts(parts)`

```ts
/**
 * 인접한 오버랩 구간을 병합.
 *
 * @param parts - 오버랩 구간 배열
 * @returns 병합된 구간 배열
 */
const mergeTextWrapParts: (parts: TextWrapParts[]) => TextWrapParts[];
```

### `computeTextWrapSizeMm(lineRectMm, overlay)`

```ts
/**
 * 오버랩 크기 계산 (mm 좌표계). 이미지 textWrapOffset 적용 시 타원형 감지.
 * DOM 요소 대신 TextWrapInput 객체를 받아 Node.js에서도 동작.
 *
 * @param lineRectMm - 라인 영역 (mm)
 * @param overlay - { absRect, textWrapMode, textWrapOffset?, image?, contentType }
 * @returns { direction: 'NONE' | 'COVERS' | 'PART', parts: TextWrapParts[] }
 *
 * @example
 * const result = computeTextWrapSizeMm(lineRect, {
 *   absRect: { absLeft: 10, absTop: 5, absWidth: 40, absHeight: 30 },
 *   textWrapMode: 'contour',
 *   textWrapOffset: 2,
 *   image: imageEngine,  // ImageEngine with rgbaData
 *   contentType: 'image',
 * });
 */
const computeTextWrapSizeMm: (
  lineRectMm: MmRect,
  overlay: TextWrapInput,
) => TextWrapResult;
```

### `genUUID()`

```ts
/**
 * 랜덤 ID 생성 (`Date.now()` 기반 BigInt → base36).
 * 프레임/단락/이미지 요소의 기본 id로 사용.
 */
const genUUID: () => string;
```

### `genRandom(min?, max?)`

```ts
/** `Math.random()` 기반 헬퍼. 패키지 진입점에서 export되지 않음. */
const genRandom: (min?: number, max?: number) => number;
```

### `normalizeDocumentData(raw)` / `isLegacyDocumentData(raw)`

> 이 함수들은 `src/engine/document-normalize.ts` 구현이며 `layout-element` 루트·`layout-element/engine`·`layout-element/react` 모든 서브패스에서 export된다
> (엔진 barrel이 자기 모듈을 export — 패스스루 재수출 아님).
> `@/utils`가 아니므로 위 Utilities 인트로의 "`@/utils` export" 설명과 구분한다.

```ts
/**
 * 레거시 단일 캔버스(children 루트)를 신형 다중 페이지 문서로 정규화한다.
 *
 * - `pages`가 있으면 그대로 반환하고 `pageStart`/`spreadPages` 기본값만 보충한다.
 * - `pages`가 없으면 루트 `children`을 1원소 `pages`로 래핑하고, 문서 레벨
 *   `width`/`height`/`columns`/`gap`/`padding` 4면을 `pages[0]`에 복사한다.
 * - lockup 메타데이터는 검증·치유한다(무효 drop, `memberIds` 재정렬, orphan prune).
 * - 원본을 변경하지 않는 순수 함수 — DOM `data` setter·`DocumentEngine`·앱 로더가 공유한다.
 *
 * @param raw - 정규화 전 문서 데이터 (레거시 또는 신형)
 * @returns `pages`가 보장된 신형 문서 데이터
 * @throws 없음 — 잘못된 lockup은 폐기로 치유한다
 *
 * @example
 * const doc = normalizeDocumentData(legacyChildrenRoot);
 * const frames = doc.pages[0]?.children ?? [];
 */
export function normalizeDocumentData(
  raw: DocumentData,
): Required<Pick<DocumentData, "pages">> & DocumentData;

/**
 * 레거시 판정 — `pages`가 없고 루트 `children`이 있으면 true.
 *
 * @param raw - 판정 대상 문서 데이터
 * @returns 레거시 단일 캔버스 형태이면 true
 */
export function isLegacyDocumentData(raw: DocumentData): boolean;
```

레거시 정규화 규칙의 상세 계약은 [Types → `DocumentData`](#documentdata)의
"레거시 정규화 계약"을 참고한다.

### `resolvePageEffectiveNumbers(pages)`

면 번호 해석의 **단일 소스** — 페이지 배열에서 각 페이지의 유효 면 번호(1-based)를
해석한다. `engine/index.ts`에서 re-export되며 루트 엔트리에서 import한다.

```ts
/**
 * 문서 배열 순서를 따라 순회하며 유효 번호를 배정한다.
 * auto는 커서 값을 받고 커서를 1 증가, explicit은 max(1, floor(v))을 유효 번호로
 * 삼고 커서를 값 + 1로 이동한다(공백/gap 허용). 지정 번호가 현재 커서보다 작으면
 * (역행·중복) null 처리로 커서 값을 쓴다 — 결과는 항상 비감소·중복 없음.
 */
const resolvePageEffectiveNumbers: (
  pages: ReadonlyArray<{ id: string; pageNumber?: number }>,
) => number[];
```

엔진 내부(`buildRowTable`·`_layoutPageOrder`·z-order·foreign overlay 정리)와
호스트·pdf-gen이 모두 이 함수를 import한다 — 다른 파일에 복제·재구현하거나
`pageNumber ?? index + 1`류 임시 폴백을 만드는 것은 금지된다(정합성 회귀의 원인).
호스트 연산 계약: `apps/cts/layout/ARCHITECTURE.md` "Page Management".

```ts
import { resolvePageEffectiveNumbers } from 'layout-element';

resolvePageEffectiveNumbers([
  { id: 'a' },                   // auto → 1
  { id: 'b', pageNumber: 5 },   // explicit → 5 (커서 6)
  { id: 'c' },                   // auto → 6
]); // → [1, 5, 6]

resolvePageEffectiveNumbers([
  { id: 'a', pageNumber: 5 },
  { id: 'b', pageNumber: 5 },   // 중복 → null 처리 → 6
]); // → [5, 6]

resolvePageEffectiveNumbers([
  { id: 'a', pageNumber: 10 },
  { id: 'b', pageNumber: 5 },   // 역행 → null 처리 → 11
]); // → [10, 11]
```

### AI Processing Overlay 헬퍼

`<x-layout-text-frame>`와 `<x-layout-image>`의 AI 처리 중 오버레이를 관리하는 4개 함수.
모든 함수는 shadow DOM 내부에 오버레이 요소를 생성/토글/제거한다.

#### `createAiProcessingOverlay(shadowRoot)`

```ts
/**
 * AI 처리 중 오버레이를 shadow DOM에 생성한다.
 * shadow root에 `<style>`과 `<div>`를 한 번만 주입한다.
 * 오버레이는 기본적으로 `display: none` 상태이며, `setAiProcessingActive`로 활성화한다.
 *
 * @param shadowRoot - 오버레이를 삽입할 shadow root
 * @throws stylesheet 생성에 실패한 경우
 *
 * @example
 * createAiProcessingOverlay(this._shadowRoot);
 */
function createAiProcessingOverlay(shadowRoot: ShadowRoot): void;
```

#### `setAiProcessingActive(shadowRoot, active)`

```ts
/**
 * AI 처리 중 오버레이의 활성화 상태를 토글한다.
 * 오버레이가 shadow DOM에 없으면 아무 작업도 수행하지 않는다.
 * `layout()`/`render()`를 트리거하지 않으므로 비용이 거의 없다.
 *
 * @param shadowRoot - 오버레이가 위치한 shadow root
 * @param active - `true`면 오버레이 표시, `false`면 숨김
 *
 * @example
 * setAiProcessingActive(this._shadowRoot, true);  // AI 처리 시작
 * setAiProcessingActive(this._shadowRoot, false); // AI 처리 완료
 */
function setAiProcessingActive(shadowRoot: ShadowRoot, active: boolean): void;
```

#### `isAiProcessingActive(shadowRoot)`

```ts
/**
 * AI 처리 중 오버레이의 현재 활성화 상태를 반환한다.
 * 오버레이가 shadow DOM에 없으면 `false`를 반환한다.
 *
 * @param shadowRoot - 오버레이가 위치한 shadow root
 * @returns 활성화 여부. 오버레이 미존재 시 `false`
 *
 * @example
 * if (isAiProcessingActive(this._shadowRoot)) { /* AI 처리 중 *\/ }
 */
function isAiProcessingActive(shadowRoot: ShadowRoot): boolean;
```

#### `removeAiProcessingOverlay(shadowRoot)`

```ts
/**
 * AI 처리 중 오버레이를 shadow DOM에서 제거한다.
 * `disconnectedCallback` 등에서 호출하여 잔류 DOM을 정리한다.
 * 오버레이가 없으면 아무 작업도 수행하지 않는다.
 *
 * @param shadowRoot - 오버레이가 위치한 shadow root
 *
 * @example
 * disconnectedCallback() {
 *   removeAiProcessingOverlay(this._shadowRoot);
 * }
 */
function removeAiProcessingOverlay(shadowRoot: ShadowRoot): void;
```

---

## Examples

`@/examples`에서 export되는 데모 데이터:

```ts
export const exampleData: PageData;  // 신문 1면 데모
```

`exampleData`는 5-컬럼 신문 레이아웃으로, 다음을 포함합니다:
- 제목 (10mm 큰 글씨)
- 3개 본문 단락 (이미지 오버랩 회피 포함)
- 광고 프레임 (외곽선)

```ts
import { exampleData } from 'layout-element';

const doc = document.querySelector('x-layout-page')!;
doc.data = exampleData;
```

---

## 이벤트 레퍼런스

| 이벤트 | 발생 시점 | 대상 | `detail` |
|---|---|---|---|
| `render-error` | 단락 오버플로우 시 (스레드 체인은 tail 프레임에서만) | `<x-layout-text-frame>` | `{ id, type: 'text-overflow', overflow: number }` |
| `render-error` | 그리드 해석 경고 발생 시 | `<x-layout-table>` | `{ type: 'table-grid', warnings: string[] }` |
| `render-error` | 이미지 로드/그리기 실패 시 | `<x-layout-image>` | `{ id, type: 'image-load-failed' \| 'image-draw-failed', message }` |
| `render-complete` | 문단 `render()` 완료 후 항상 (canvas/DOM 모드 무관) | `<x-layout-text-frame>` | `RenderCompleteEventDetail` (`{ id, placed, overflow, columnCount, missingGlyphs, ... }`) |
| `missing-glyph` | 미등록 글리프가 하나 이상일 때 (render-complete 이전) | `<x-layout-text-frame>` | `MissingGlyphEventDetail` (`{ type: 'missing-glyph', id, missingGlyphs }`) |
| EditManager `focusChange` | 포커스 변경 | `EditManager` | `{ textFrame, controller, previousTextFrame, previousController }` |
| EditManager `textChange` | 텍스트 변경 | `EditManager` | `{ textFrame, controller }` |
| EditManager `styleChange` | 스타일 변경 | `EditManager` | `{ textFrame, controller, style: CurrentStyle, pendingStyle? }` — `style`은 커서 위치의 최종 스타일 또는 selection 공통값(상이 필드 생략), `pendingStyle`은 pending 토글 발화 시 |
| EditManager `selectionStart` | 선택 시작 | `EditManager` | `{ textFrame, controller }` |
| EditManager `selectionEnd` | 선택 종료 | `EditManager` | `{ textFrame, controller }` |
| EditManager `cursorMove` | 커서 이동 | `EditManager` | `{ textFrame, controller }` |
| EditManager `layoutSelectionChange` | 레이아웃 선택 변경 | `EditManager` | `{ selectedLayouts, previousLayouts, ... }` |
| EditManager `layoutMove` | 프레임 이동 | `EditManager` | `{ layoutElement, previousLeft, left, previousTop, top, canceled, newContainer?, previousContainer? }` |
| EditManager `layoutResize` | 프레임 리사이즈 | `EditManager` | `{ layoutElement, previousWidth, width, previousHeight, height, canceled }` |
| EditManager `layoutAdd` / `layoutRemove` | 레이아웃 요소 추가/제거 | `EditManager` | `{ layoutAddDetail / layoutRemoveDetail, ... }` |
| EditManager `insert` | 삽입 완료 | `EditManager` | `InsertEventDetail` (extend with `type`, `textFrame`, `controller`) |
| EditManager `insertCancel` | 삽입 취소 | `EditManager` | `{ type: 'insertCancel', ... }` |
| EditManager `modeChange` | 편집 모드 전환 | `EditManager` | `{ previousMode, mode }` (`EditModeState` 스냅샷) |
| EditManager `framePropertyChange` | Frame 속성 변경 | `EditManager` | `{ framePropertyDetail: { frame, property, oldValue, newValue } }` |
| EditManager `contextMenu` | 우클릭 | `EditManager` | `{ contextMenuDetail: { element, mouseX, mouseY, selectedLayouts } }` |
| EditManager `placeGunChange` / `placeGunBefore` / `placeGunAfter` | Place Gun 상태/배치 전후 | `EditManager` | `{ placeGunDetail / placeGunBeforeDetail / placeGunAfterDetail }` |
| EditManager `cellSelectionChange` | 셀 블록 선택 변경 | `EditManager` | `{ cellSelectionDetail: { selection, selectedCells, source } }` |
| EditManager `imageMove` / `imageResize` | 이미지 이동/휠 크기 조절 | `EditManager` | `{ imageDetail: ImageMoveResizeEventDetail }` |
| EditManager `imagePropertyChange` | 이미지 개별 속성 변경 | `EditManager` | `{ imagePropertyDetail: { image, property, oldValue, newValue, source } }` |

전체 23종 EditManager 이벤트의 상세(payload·트리거·재진입 계약)는 [`EDITING_EVENTS.md`](./EDITING_EVENTS.md) 참조.

`render-error`/`render-complete`는 `bubbles: true, composed: true`의 DOM CustomEvent이며, EditManager 이벤트 시스템과 독립적으로 요소의 `addEventListener`로 수신한다.

---

## 후처리 데이터 export 가이드

`printPostData`는 엔진 전용 API입니다. `PageEngine.printPostData`에서 계산된 **mm 단위** 좌표를 반환합니다. 외부 후처리 시스템(PDF 생성 등)이 엔진에서 직접 호출합니다. DOM에서는 `printPostData`를 호출하지 않습니다.

1. **엔진 전용 API**: `printPostData`는 `PageEngine`의 getter다 — DOM에서 호출하지 않는다.
2. **mm 단위**: 모든 rect/char 좌표는 mm 단위 number. 화면 표시용 ppm 변환은 외부에서 수행한다.
3. **DOM 독립**: DOM `getBoundingClientRect()`에 의존하지 않는다.
4. **z-index 오름차순**: 자식 요소를 z-index **오름차순**(낮은 것부터)으로 재귀 수집한다.
   PDF 콘텐츠 스트림은 나중에 추가된 것이 위에 렌더링되므로, CSS z-index 동작과 일치한다.
5. **회전 계약**: 회전 체인에 회전이 하나라도 있으면 각 엔트리의 rect는 변환 적용 원점 `T · (0,0)`이고
   `rotation` 필드(유효 각도, 도)가 수반된다. 재구성 공식 `p_page = (x, y) + R(θ) · p_local` —
   PDF `cm/Tm` 회전 행렬에 직접 대응. `Σθ === 0`이면 `rotation` 필드는 생략된다 (omit-when-zero).
   상세: `ENGINE.md` § 13.3.
6. **다중 면 걸침 스니펫**: 걸침 프레임은 소유 면의 일반 아이템 배열에서 제외되고
   `DocumentEngine.crossPagePrintSnippets`(아이템 + 관여 면별 `{pageNumber, zIndex, localLeftMm,
   localTopMm, widthMm, heightMm, rotationDeg}`)로 1회 추출된다 — 소비자는 면별 **물리 페이지 경계
   클립** 후 대상 면 로컬 좌표에 배치한다. 상세: `ENGINE.md` § 14.9.

```ts
// Headless 환경에서 엔진 직접 사용
const engine = PageEngine.create(pageData, fontLoader, colorRegistry);
engine.childrenData = pageData.children ?? [];
engine.layout();
const postData = engine.printPostData;
// → 외부 후처리 시스템에 전달
```

---

## Named Style (명명 스타일)

InDesign의 "스타일 + 오버라이드" 의미론을 구현한다. 스타일 정의는 문서에 임베드되고,
프레임은 **이름으로 참조**한다 (`TextFrameData.styleName`) — 값 복사가 아니다. 설계 전체는
[`./NAMED_STYLE.md`](./NAMED_STYLE.md) 참조.

### 데이터 모델

- **`DocumentData.styles`** — 명명 스타일 레지스트리 (`NamedStyleDefinition[]`, omit-when-empty).
  각 정의는 `{ name, type?: 'paragraph' | 'character', sort?, basedOn?, textStyle?, paragraphStyle? }`. `(type ?? 'paragraph', name)` 복합 키로 격리된다.
- **`DocumentData.colors`** — CMYK 색상 스냅샷 (`CMYKColorSet`, omit-when-empty). PDF 생성이 이 스냅샷만 소비한다.
- **`TextFrameData.styleName`** — 프레임 기저 문단 스타일 이름 (참조). omit-when-undefined.
- **`TextFrameData.paragraphs`** — `\n`으로 구분된 문단 블록별 `{ styleName?, paragraphStyle? }` 배열 (`ParagraphBlockStyle[]`, trailing empty는 omit-when-empty).
- **`TextInlineData.characterStyleName`** — 인라인 런에 적용된 문자 스타일 이름 (`type: 'character'`). omit-when-undefined.

### 해석 (resolveNamedStyle)

`src/engine/style-resolver.ts` — DOM-free 순수 함수. `basedOn` 체인을 부모→자식 순서로 펼쳐
필드 단위 병합한다. 순환·자기참조·dangling basedOn은 경고 후 체인 종료(크래치 금지), 깊이 상한 32.

```ts
import { resolveNamedStyle } from 'layout-element/engine';
const merged = resolveNamedStyle('본문', documentData.styles, 'paragraph');
// → { textStyle: {...}, paragraphStyle: {...} } | null (dangling 참조면 null)
```

해석 우선순위 (7층): 문서/페이지 상속 → 프레임 `styleName` → 프레임 로컬 오버라이드 →
블록 `paragraphs[b].styleName` → 블록 `paragraphs[b].paragraphStyle` →
런 `characterStyleName` → 런 인라인 `style`.

### 편집 API

```ts
// 문단 스타일 참조 기록 (커서/선택 블록 또는 프레임 전체)
manager.applyStyleName('본문');
// 문단 스타일 참조 소거 — [스타일없음]
manager.applyStyleName(null);
// 문자 스타일 참조 기록 (선택 영역 인라인 런)
manager.applyCharacterStyleName('강조');
// 문자 스타일 참조 소거
manager.applyCharacterStyleName(null);
```

`applyStyleName`은 포커스 프레임 또는 선택된 textFrame 전체에 적용하며,
`framePropertyChange { property: 'styleName' }` 이벤트를 발화한다 (호스트 undo 스냅샷 계약).

### 요소 프로퍼티

`LayoutTextFrameElement.styleName` getter/setter — `textStyle` setter와 동일한 규율
(dirty flag + 지연 렌더링). 값은 `_rawData()`/`extractData`로 round-trip 한다.

---

## 추가 참고

- **렌더링 파이프라인**: `layout()` (동기, 모델/스타일/DOM 구축) → `render()` (비동기, 이미지/텍스트).
- **단락 성능 최적화**: `data-source-offset` 키 기반 diff 렌더링. 변경이 없는 span은 재사용.
- **이미지 오버랩**: `textWrapOffset`이 설정되면 타원형(`ndx² + ndy² ≤ 1`)으로 텍스트 회피 영역 계산.
- **lock 의미**: 프레임 자신과 모든 자손이 drag/resize/text edit에서 제외됨.
- **편집기 자동 생성**: `textFrame.editableText = true` 시 `TextEditController`가 자동 생성되고 `EditManager`에 등록.
- **React 사용자**: [`REACT_COMPONENT.md`](./REACT_COMPONENT.md) 참고.

---

## Frame Lockup API

`DocumentData.lockups[]`가 단일 소스이고 `FrameData.lockupId`는 파생 인덱스다.
전체 계약(요구사항·불변식·검증·연산 명세)은 `ENGINE.md` § 15, 편집 상호작용은
`EDITING_LAYOUT.md` § 14.

### 데이터 타입

```ts
type LockupData = {
  uid: string;
  parentId: string;      // PageData.id 또는 FrameData.id
  memberIds: string[];   // 부모 children 순서로 정규화된 단일 소스
  label?: string;
};

type LockupValidationResult =
  | { ok: true }
  | { ok: false; code: LockupErrorCode };
```

`DocumentData.lockups`/`FrameData.lockupId`는 **omit-when-empty** — lockup이
없으면 키를 방출하지 않는다(미사용 문서 byte-identical).

### `EditManager` API

| API | 설명 |
|---|---|
| `createLockup(memberIds)` | §15.5.1 검증 후 생성. 공유 z = max(멤버 z). uid 반환/실패 null |
| `disbandLockup(uid)` | 레지스트리·`lockupId` 제거. z 무연산 |
| `selectLockup(uid, additive)` | lockup 전체 선택/토글 |
| `getLockupState()` | 선택이 한 lockup 전체일 때 엔트리 반환 |
| `getLockup(uid)` | uid로 레지스트리 엔트리 조회 |
| `getLockupOfFrame(frameId)` | 프레임 소속 lockup 조회 |
| `getLockupMembers(uid)` | 멤버 프레임 요소 목록 |
| `isLockupLocked(uid)` | 유닛 잠금 판정 — 멤버 중 하나라도 `lock`이면 `true` |
| `validateLockupCreation(memberIds)` | `{ ok }` 또는 `{ ok:false, code }` (문서 무변경) |
| `convertLockupPosition(uid, target)` | 단위 position 변환(union fit 거부) |
| `pruneLockups()` | 멤버<2/orphan 엔트리 prune + 1회 커밋 |
| `reorderLayoutsToPosition(frameIds, parentId, anchor)` | 같은 부모 z 재정렬(트리 DnD). 성공 시 커밋·`zOrderChange` 1회, no-op/검증 실패 `false` |
| `normalizeZOrder(parentId?)` | z 단편화 정리(명시 커맨드). 앵커 고정 구간 압축, 변경 시 커밋·`zOrderChange('normalize')` 1회 |
| `setFrameVisibility(frameIds, visible)` | 프레임 표시/숨김 일괄 변경 (사이드바 눈 토글). 프레임별 `framePropertyChange` 1회. 변경 없으면 `false` |
| `setFrameLock(frameIds, locked)` | 프레임 편집 잠금 일괄 변경 (사이드바 잠금 토글). 프레임별 `framePropertyChange` 1회. 변경 없으면 `false` |

모든 구조 변경은 **문서 1회 커밋 → `lockupChange` 1회**다. 검증 실패 시 문서를
변경하지 않고 `null`/`false`를 반환한다.

#### `setFrameVisibility(frameIds, visible)`

```ts
setFrameVisibility(frameIds: readonly string[], visible: boolean): boolean;
```

프레임(들)의 표시/숨김을 일괄 변경한다 (`EDITING_LAYOUT.md` §15). 각 프레임의
`visible` setter를 경유하므로 표시 상태 변경 → 편집 상태 정리(선택 프룬·blur·
드래그 취소) → `framePropertyChange { property:'visible' }` 발화가 프레임별
1회씩 일어난다. 불명 id는 스킵하며, 하나라도 실제 변경되면 `true`를 반환한다.
조회 API(`getFrameVisibility`)는 없다 — 사이드바는 `pageData`에서 파생한다.

데이터·인쇄·오버랩·스레딩 계약과 불변식(V-1~V-6)은 `ENGINE.md` §16, 편집 게이트·
토글 정리·사이드바 상호작용은 `EDITING_LAYOUT.md` §15, 스레딩 세부는
`TEXT_ENGINE.md` §28.7이 단일 소스다. 숨김 프레임은 데이터/엔진 트리/DOM에서
제거되지 않으며, `printPostData`·오버랩·편집 이벤트에서만 게이트로 제외된다.

#### `setFrameLock(frameIds, locked)`

```ts
setFrameLock(frameIds: readonly string[], locked: boolean): boolean;
```

프레임(들)의 편집 잠금을 일괄 변경한다 (`EDITING_LAYOUT.md` §2.4.2). 각 프레임의
`lock` setter를 경유하므로 엔진 데이터 동기화 → 편집 상태 정리(선택 프룬·blur·
드래그 취소) → `editable-layout` 재적용 → `framePropertyChange { property:'lock' }`
발화가 프레임별 1회씩 일어난다. 불명 id는 스킵하며, 하나라도 실제 변경되면 `true`를
반환한다. 조회 API(`getFrameLock`)는 없다 — 사이드바는 `pageData`에서 `frame.lock`을
파생한다.

엔진은 요청된 잠금 상태를 그대로 적용한다. 편집 모드별 **해제 금지** 규칙(지면/템플릿
모드의 `ad`·`header` 서브트리, `viewer` 전체)은 앱 계층(`applyRoleToDocumentData`)이
부여하고 사이드바가 토글을 비활성화한다.

`lock`은 **문서 상태**다 — InDesign `Object > Lock`과 동일하게 저장·재오픈 시
유지된다. 잠금 변경은 dirty/undo 대상이며, 저장 시 `lock: false`는 방출하지 않는다
(omit-when-false). 역할 우선순위(`EDITING_LAYOUT.md` §2.4.2): `viewer`는 전체 강제
잠금, `layout`/`template`은 `ad`·`header` 서브트리 강제 잠금 + 나머지 저장값 유지,
`header`/`ad`는 해당 역할 프레임만 표시하고 저장값 유지. AI 피팅 등의 **일시
잠금**은 공개 setter 대신 `lock` 어트리뷰트를 직접 써서 엔진 동기화·이벤트·dirty를
피한다.

#### `reorderLayoutsToPosition(frameIds, parentId, anchor)`

```ts
reorderLayoutsToPosition(
  frameIds: string[],
  parentId: string,
  anchor: { frameId: string; position: 'before' | 'after' },
): boolean;
```

유닛(lockup이면 전체 멤버)을 **같은 부모**의 지정 앵커 위치로 이동한다.
정책 계산(lockup 원자성·제외 필터·걸침 스코프·클램프)은 엔진
`buildRepositionDocument`가 단일 소유하며, 성공 시 문서를 1회 커밋한 뒤
`zOrderChange`(`order:'reposition'`, `trigger:'command'`)를 1회 발행한다.
호스트는 z를 계산하지 않는다.

- `frameIds` — 이동 대상 프레임 id. lockup 멤버는 **전체**를 지정해야 한다
  (부분 지정은 `partial-lockup`으로 거부).
- `parentId` — 대상 부모 id(페이지 또는 프레임). 같은 계층 내 이동만 허용.
- `anchor` — 기준 유닛의 프레임 id와 삽입 위치(`before` = 그 유닛 아래,
  `after` = 그 유닛 위).
- 반환 `true` = 커밋·이벤트 발생, `false` = **no-op**(현재 위치와 동일 삽입) 또는
  검증 실패 — 이때 문서·이벤트 모두 무변경.

```ts
const manager = documentEl.editManager;
// frame-b를 frame-c 바로 아래로 이동
manager.reorderLayoutsToPosition(['frame-b'], 'page-1', { frameId: 'frame-c', position: 'before' });
```

#### `normalizeZOrder(parentId?)`

```ts
normalizeZOrder(parentId?: string): boolean;
```

z 단편화를 정리하는 **명시 유지보수 커맨드**다. 재정렬(reposition) 경로와
분리되어 있으며, 호출 시에만 수행한다(자동 정리 금지).

- 각 컨테이너(페이지·중첩 프레임)의 직계 유닛을 `(declaredZ, domIndex)` 뒤→앞
  순서로 **연속 z**로 재번호한다. `children` 배열 순서는 바꾸지 않는다.
- lock/role 예약(ad·header)/예약 z(≥ 90000) 프레임은 **고정 앵커**다. 앵커의 z는
  건드리지 않고 앵커 사이 구간에서만 압축하며, 앵커와 동률인 구간·용량이 부족한
  구간은 건너뛴다(순서 보존 우선).
- lockup 유닛은 전 멤버 동일 z를 받는다(원자성).
- 부여 z 상한은 `Z_INDEX_MAX_LAYOUT - 1`(89999) — 90000은 z-order 비교의 예약
  경계다.
- 반환 `true` = 커밋·`zOrderChange`(`order:'normalize'`, `trigger:'command'`) 1회,
  `false` = 변경 없음/부모 미발견(문서·이벤트 무변경).

```ts
const manager = documentEl.editManager;
manager.normalizeZOrder();          // 문서 전체 컨테이너
manager.normalizeZOrder('page-1');  // 특정 페이지만
```

### `DocumentEngine` API

| API | 설명 |
|---|---|
| `lockups` | `_data.lockups` 단일 소스 getter |
| `setLockups(lockups, validate?)` | 전체 페이지 트리 기준 재검증·설정 |
| `getLockup(uid)` | 레지스트리 엔트리 |
| `getLockupOfFrame(frameId)` | 프레임 소속 엔트리 |
| `getLockupMembers(uid)` | 멤버 `FrameEngine[]` |

`FrameEngine.data` setter는 `lockupId`를 통과시키되 레이아웃 무효화
(`_generation`/`_dirty`)를 유발하지 않는다.

### 요소 속성

| 속성 | 영속 | 설명 |
|---|---|---|
| `lockupId` | ✓ (`FrameData.lockupId`) | 소속 lockup id(파생 인덱스) |
| `lockup-selected` | ✗ (휘발성) | lockup 단위 선택 표시 — 리사이즈 핸들 숨김 (묶음 표시는 부모 컨테이너의 union bbox 박스 오버레이가 담당) |

### 검증 오류 코드

`LOCKUP_TOO_FEW` · `LOCKUP_PARENT_MISMATCH` · `LOCKUP_POSITION_MISMATCH` ·
`LOCKUP_ROLE_FORBIDDEN` · `LOCKUP_ALREADY_MEMBER` · `LOCKUP_NESTED` ·
`LOCKUP_CROSSPAGE_MEMBER` · `LOCKUP_NO_PARENT` · `LOCKUP_FIT_REJECTED`

조건·메시지 전문은 `ENGINE.md` § 15.5.1.

이벤트: `lockupChange` (`EDITING_EVENTS.md` §19).
검증: `scripts/verify-lockup.mjs`, `scripts/verify-lockup-edit.mjs`.

---

## 객체 정렬·균등 분배 API

다중 프레임(단일 프레임·lockup 유닛)을 기준 박스에 대해 정렬(6종)·분배(8종 + 고정 간격)하는
`EditManager` 공개 API다. 순수 수식·유닛 해석은 엔진 `src/engine/align-distribute.ts`
(`ENGINE.md` §21), 편집 상호작용은 `EDITING_LAYOUT.md` §16, 이벤트 계약은 `EDITING_EVENTS.md` §21.

### 데이터 타입

```ts
type AlignKind = 'left' | 'center-x' | 'right' | 'top' | 'center-y' | 'bottom';
type DistributeKind = AlignKind | 'space-x' | 'space-y';
type AlignReference = 'auto' | 'selection' | 'key-object' | 'margin' | 'page' | 'spread';
type AlignStaticPolicy = 'snap-grid' | 'convert-absolute';

type AlignSelectedOptions = {
  reference?: AlignReference;
  keyObjectId?: string;
  staticPolicy?: AlignStaticPolicy;
};

type DistributeSelectedOptions = AlignSelectedOptions & { spacingMm?: number };

type AlignCapability = {
  unitCount: number;               // 선택 유효 유닛 수 (lockup=1)
  canAlign: boolean;               // >= 1유닛 & 호환 컨테이너/비잠금/비부분 lockup
  canAlignToSelection: boolean;    // >= 2유닛 & 같은 부모/같은 스프레드 행
  canAlignToSpread: boolean;       // 페이지 직계 & spreadPages >= 2
  canUseKeyObject: boolean;        // >= 2유닛 & 같은 부모/같은 스프레드 행
  canDistribute: boolean;          // >= 3유닛 (자동 균등)
  canDistributeSpacing: boolean;   // >= 2유닛 (고정 간격)
  keyObjectId: string | null;      // 지정된 Key Object (없으면 null)
};
```

### `EditManager` API

| API | 설명 |
|---|---|
| `getAlignCapability()` | UI 활성/비활성 판정 단일 소스 (`AlignCapability`) |
| `get alignKeyObjectId` | 현재 Key Object id (`string \| null`, lockup 멤버는 uid 정규화) |
| `setAlignKeyObject(id \| null)` | Key Object 지정/해제. 유효 유닛 ≥ 2일 때만 지정, 변경 시 `alignKeyObjectChange` |
| `alignSelectedLayouts(kind, options?)` | 선택(`getTopLevelDragTargets`) 대상 정렬. 성공 시 `alignChange` 1회 |
| `distributeSelectedLayouts(kind, options?)` | 선택 대상 분배 |
| `alignFrames(frameIds, kind, options?)` | 선택 상태 무변경 ID 기반 정렬 (에이전트/프로그래밍) |
| `distributeFrames(frameIds, kind, options?)` | ID 기반 분배 |

모든 정렬·분배 메서드는 `boolean`을 반환한다. `true` = 반영·`alignChange` 1회,
`false` = no-op(델타 ≤ 1e-4)·가드 거부·대상 없음(문서·이벤트 무변경, Undo 미기록).

#### `setAlignKeyObject(id)`

```ts
setAlignKeyObject(id: string | null): boolean;
```

Key Object를 지정/해제한다. 지정 시 `data-align-key-object` DOM 속성을 부여해 캔버스에서
강조 아웃라인을 표시한다. lockup 멤버 id는 lockup uid로 정규화된다. 선택 유닛이 2개
미만으로 줄거나 Key Object 유닛이 선택에서 빠지면 자동 해제된다.

```ts
const manager = documentEl.editManager;
manager.setAlignKeyObject('frame-a');   // 지정
manager.setAlignKeyObject(null);        // 해제
```

#### `alignSelectedLayouts(kind, options?)` / `alignFrames(frameIds, kind, options?)`

```ts
alignSelectedLayouts(kind: AlignKind, options?: AlignSelectedOptions): boolean;
alignFrames(frameIds: readonly string[], kind: AlignKind, options?: AlignSelectedOptions): boolean;
```

```ts
const manager = documentEl.editManager;
manager.alignSelectedLayouts('left');                                  // 선택 대상 왼쪽 맞춤
manager.alignFrames(['a', 'b'], 'center-x', { reference: 'selection' });
manager.alignSelectedLayouts('left', { staticPolicy: 'convert-absolute' });
```

#### `distributeSelectedLayouts(kind, options?)` / `distributeFrames(frameIds, kind, options?)`

```ts
distributeSelectedLayouts(kind: DistributeKind, options?: DistributeSelectedOptions): boolean;
distributeFrames(frameIds: readonly string[], kind: DistributeKind, options?: DistributeSelectedOptions): boolean;
```

```ts
manager.distributeSelectedLayouts('space-x');                             // 자동 균등
manager.distributeFrames(['a', 'b', 'c'], 'space-x', { spacingMm: 5 });   // 고정 간격
manager.distributeSelectedLayouts('center-y', { reference: 'key-object', keyObjectId: 'a' });
```

### 요소 속성

| 속성 | 영속 | 설명 |
|---|---|---|
| `data-align-key-object` | ✗ (휘발성) | Key Object 지정 표시 — 강조 아웃라인 (`@media print` 미출력) |

이벤트: `alignChange` · `alignKeyObjectChange` (`EDITING_EVENTS.md` §21).
검증: `src/engine/align-distribute.test.ts` · `src/edit/align-integration.test.ts`.

---

## 찾기/바꾸기 API

문서 전체 문자열 검색·치환의 엔진 프리미티브다. 순수·DOM-free 모듈 `src/edit/find-replace.ts`가
단일 소스이며, 호스트 오케스트레이션(세션·훅·다이얼로그·단축키)은 `@publix/layout-editor`가 소유한다.
오프셋 공간·검색 제외 규칙·치환 합성·하이라이트 오버레이 계약은 `EDITING_TEXT.md` §16이 소유한다.

### 엔진 프리미티브 (`src/edit/find-replace.ts`)

| 함수 | 설명 |
|---|---|
| `findTextMatchesInContent(content, options)` | content 1건(문자열 또는 `(string \| TextInlineData)[]`)에 검색 조건을 적용해 `ContentTextMatch[]`를 반환 (변수 런 교차 매치 제외) |
| `replaceTextInRange(content, paragraphs, plainBefore, start, end, replacement)` | `[start, end)` 범위를 순수 치환한 `{ content, paragraphs }` 반환 (`deleteTextFromInline` → `insertTextIntoInline` → `spliceParagraphBlocks`, 원본 불변) |
| `collectDocumentTextMatches(documentEngine, options)` | 문서 전체를 결정적 순서(페이지 → 프레임 → 오프셋 오름차순)로 검색해 `DocumentTextMatch[]` 반환 (스레드 스토리는 1회 검색 후 커버리지 귀속) |
| `buildTextHighlightItems(documentEngine, matches, { activeIndex? })` | 매치를 `TextHighlightItem[]`로 변환 (`getSelectionRects`로 rect 산출, 빈 rect 매치 제외) |

### 데이터 타입

```ts
type FindTextOptions = {
  query: string;        // 빈 문자열이면 결과 없음
  matchCase?: boolean;  // 기본 false
  wholeWord?: boolean;  // 기본 false (워드 경계 + CJK 음절 인접 제외)
};

/** content plain 공간(변수 해석됨)의 매치. 반개구간 [start, end). */
type ContentTextMatch = {
  start: number;
  end: number;
};

/** 문서 단위 매치 — 오프셋은 소속 프레임의 model plain 공간(스레드=스토리 절대). */
type DocumentTextMatch = {
  pageId: string;
  frameId: string;      // 매치를 표시하는 커버링 프레임 엔진 id
  storyId?: string;     // 스레드 소속 시, 단일 프레임이면 undefined
  start: number;
  end: number;
  text: string;         // 매치 원문 (컨텍스트/표시용)
};

/** 텍스트 하이라이트 오버레이 항목 (휘발성 — 직렬화 무관). */
type TextHighlightItem = {
  frameId: string;
  kind: 'find' | 'find-active' | 'spell';  // 'spell'은 철자교정 후속 확장 슬롯
  rects: MmRect[];                          // getSelectionRects 출력 (S 공간 skeleton mm)
  absTransform?: AbsTransform;              // 소유 회전 컨텍스트 (undefined면 축정렬)
};
```

### 스레드 커버리지 (`src/edit/thread-coverage.ts`)

| 함수 | 설명 |
|---|---|
| `threadtextFrameCoverageFromEngine(pe)` | 프레임 문단 엔진의 story 절대 커버리지 `{ start, end } \| null` 반환. 커버리지 공식(`contentFrom`~`overflowContentFrom`/`totalChars`)의 저수준 단일 소스 (DOM-free). 비스레드/빈 구간이면 `null` |

`find-replace.ts`는 엔진을 이미 보유하므로 id 역직렬화 없이 이 함수를 직접 소비한다. 스레드 스토리는 head 프레임 `textContent`를 1회 검색하고, 각 매치를 커버리지 교차 프레임에 귀속한다(오버셋 매치는 마지막 커버 프레임).

### 좌표 변환 (`src/utils/mm-rect-transform.ts`)

| 함수 | 설명 |
|---|---|
| `transformMmRectCorners(rect, transform)` | `MmRect`의 4코너를 S 공간(skeleton mm)에서 P 공간(페이지, 회전+이동)으로 변환해 `[좌상, 우상, 우하, 좌하]` `[number, number][]` 반환. `transform`이 `undefined`/항등이면 축정렬 fast-path |

`getSelectionRects`는 회전 미적용 S 공간을 반환하므로, 페이지 하이라이트 오버레이는 이 함수로 소유 `absTransform`을 적용해 P 공간 코너를 얻는다.

### 요소 속성

| 속성 | 영속 | 설명 |
|---|---|---|
| `textHighlights` | ✗ (휘발성) | `LayoutPageElement` 페이지-로컬 SVG 오버레이(`[data-text-highlights]`)를 갱신한다. `null`/빈 배열이면 레이어 제거. `extractData`/직렬화/`data` 경로에 진입하지 않으며, 축정렬 rect는 `<rect>`, 회전 rect는 `transformMmRectCorners`로 `<polygon>` 렌더 |

### 상수

```ts
// packages/layout-element/src/constants/defaults.ts
export const Z_INDEX_TEXT_HIGHLIGHT = 99985; // 찾기/바꾸기 텍스트 하이라이트 오버레이 (페이지-로컬, pointer-events: none)
```

검증: `src/edit/find-replace.test.ts` · `src/utils/mm-rect-transform.test.ts`. 상세 계약: `EDITING_TEXT.md` §16.

## Long Document API (EditManager)

장문(각주/미주/목차/색인/상호 참조/텍스트 앵커) 명령은 `_commitDocumentMutation`
순수 변이 + `normalizeDocumentData` 재주입으로 **1 커밋 = 1 Undo 스냅샷**을 보장한다.

| Method | 설명 |
|---|---|
| `insertTextAnchor(name, target?)` | 커서 위치에 텍스트 앵커(`\uFFFC`) 삽입 |
| `insertCrossReference(params)` | 상호 참조 필드 삽입 (마지막 해석 텍스트로 즉시 치환) |
| `updateCrossReferences()` | 전체 상호 참조 재평가·갱신 |
| `upsertCrossReferenceFormat(format)` / `deleteCrossReferenceFormat(id)` / `deleteCrossReference(id)` | 형식 레지스트리·인스턴스 관리 |
| `generateToc(tocStyleId, targetFrameId?, options?)` / `saveTocStyleAndGenerateToc(style, targetFrameId?, options?)` | 목차 생성/원자 upsert+generate. `options.placement: "place-gun"`이고 `targetFrameId` 미지정 + 배치 필요(`needsTocPlacement`) 시 Place Gun(`story`)을 장전하고 `null` 반환(save 계열은 1단계에서 스타일만 1 커밋 저장 후 Place Gun 장전, 2단계 배치 시 인스턴스·스토리 커밋) |
| `updateToc(tocStyleId?)` | 인스턴스 단위 갱신 — `tocStyleId` 지정 시 그 스타일의 모든 인스턴스, 미지정 시 모든 인스턴스 (`replaceExisting`과 무관) |
| `upsertTocStyle(style)` / `deleteTocStyle(id)` | TOC 스타일 정의 (삭제 시 인스턴스·스토리·북마크 스냅샷 유지 — InDesign) |
| `upsertIndexTopic(topic)` / `upsertIndexTopicAndInsertMarker(topic, marker)` / `insertIndexMarker(params)` / `updateIndexMarker(marker)` / `deleteIndexMarker(id)` / `deleteIndexMarkersForTopic(topicId)` | 색인 토픽·마커 |
| `generateIndex(options, targetFrameId?, generateOptions?)` | 색인 스토리 생성/갱신. `generateOptions.placement: "place-gun"`이고 `targetFrameId` 미지정 + 신규 색인 필요(`needsIndexPlacement`) 시 Place Gun(`story`/`subType: "index"`)을 장전하고 `null` 반환. 기존 색인 교체(`replaceExisting !== false` + 기존 `role: "index"` 스토리) 시 장전 없이 제자리 갱신 |
| `needsIndexPlacement(options)` | 색인 스토리가 Place Gun 배치를 필요로 하는지(신규 생성 여부: `replaceExisting === false` 또는 기존 `role: "index"` 스토리 없음) 판정 |
| `insertFootnote(content, target?)` / `insertEndnote(content, target?)` / `updateFootnoteContent(id, content)` | 각주·미주 삽입/편집 |
| `readFootnote(footnoteId)` / `readEndnote(endnoteId)` | 레지스트리 노트 조회(불변 스냅숏 — `updateFootnoteContent`/`updateEndnoteContent`의 런 보존 원본) |
| `updateFootnoteOptions(patch)` / `updateEndnoteOptions(patch)` | 문서 전역 각주·미주 옵션 |
| `convertFootnotesToEndnotes()` / `convertEndnotesToFootnotes()` | 일괄 변환 |
| `pruneOrphanedLongDocEntries()` | 토큰 삭제 후 고아 엔트리 원자 정리 |

InDesign 기본: 각주 번호는 **스토리마다 새로 시작**하며 각주는 **컬럼 하단**에
붙는다(`placeEndOfStoryAtBottom`은 스토리 마지막 프레임만 본문 바로 아래로 올린다).
각주 영역에 밀린 본문은 컬럼 높이 한계 재배치로 다음 컬럼·체인 프레임으로 이월된다.

### Long Document 엔진 보조 API (DocumentEngine)

| Member | 설명 |
|---|---|
| `collectNoteScanSupplement(storyFrameIds, visitedFrameIds): NoteScanFrameEntry[]` | `computeDocumentNoteNumbers`의 엔진 보강 스캔 소스 — 데이터 걷기(pass-1)가 발견하지 못한(중첩 frame children 배제 스냅숏) 프레임을 `frameId`·`pageIdx`·`readingKey`(데이터 걷기 정렬 키 경로)·`rawTextContent`로 공급. standalone 토큰 보유 프레임만 내용을 제공하고 스토리 프레임은 랭크 산출용으로만 공급된다. |
| `syncNoteReferenceViews(next: DocumentData): void` | 커밋 직전 무장된 각주/미주 참조 뷰를 커밋 문서의 최신 번호로 재무장(`_commitDocumentMutation`이 호출 — 낡은 맵 뷰의 재적용으로 인한 재번호 되돌림 원천 차단). 각주/미주 인프라가 없는 문서는 no-op. |

`readingKey`는 프레임 배열 레벨마다 `[top, left, 원본 children 인덱스]`, 표 레벨은
`[rowIdx, cellIdx]`를 경로 순서로 이어붙인 값 공간으로, 사전식 비교가
`collectTextFramesInReadingOrder`의 DFS 방문 순서와 동일함이 테스트로 고정되어 있다.
