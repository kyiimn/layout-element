# Engine Layer — Node.js 호환 순수 계산 엔진

> 본 문서는 `src/engine/` 계층의 아키텍처, API 레퍼런스, Node.js 사용 예시를 기술한다.

---

## 1. 개요

`layout-element` 라이브러리의 수치 계산을 DOM/Canvas/FontFace 의존성 없이 수행하는 순수 엔진 계층. 브라우저와 Node.js 양쪽에서 동일한 결과를 보장하며, PDF 생성 등 서버 사이드 렌더링을 지원한다.

### 설계 원칙

- **Model-View 분리**: 엔진은 순수 계산, Custom Element는 디스플레이/캐싱/편집
- **ppm 외부 주입 (옵셔널)**: `PageEngine` 생성 시 ppm을 파라미터로 전달. 브라우저는 100mm div 측정, Node는 PDF 엔진 설정값. **엔진 연산은 mm 단위로만 동작하므로 ppm이 없어도 정상 작동** — ppm은 브라우저 요소가 화면 렌더링을 위해 참조하는 용도.
- **RGBA 데이터 주입**: `ImageEngine`은 canvas `getImageData()` 또는 `pngjs.decode()` 결과를 `Uint8Array`로 받음
- **엔진 캐싱 / 엘리먼트 DOM 캐싱**: 엔진은 연산 결과(글리프 폭, 레이아웃 결과, 오버랩 결과) 캐싱, 엘리먼트는 DOM 노드(span, div) 캐싱
- **자체 트리 관리**: 엔진 간 직접 참조로 부모-자식 트리 구성. `PageEngine.layout()` 하나로 전체 엔진 트리 자동 구축
- **엔진 우선 원칙**: 엔진 트리가 모든 레이아웃 계산의 유일한 진실 공급원이며, DOM 요소는 엔진 결과를 소비하기만 한다

---

## 2. 엔진 클래스 API 레퍼런스

### 2.1 `PageEngine`

문서 루트 엔진. ppm, 폰트, 색상 리소스를 주입받아 하위 엔진으로 전파.

#### 팩토리

```ts
static create(
  data: PageData,
  fontLoader: FontLoaderEngine,
  colorRegistry: ColorRegistryEngine,
  ppm?: number,
): PageEngine
```

> **ppm은 옵셔널**. Node.js에서 DOM 없이 연산할 때 생략 가능. 엔진의 모든 연산(그리드 계산, 텍스트 래핑, 오버랩, 좌표, printPostData)은 mm 단위로만 동작.

#### 퍼블릭 게터

| 게터 | 타입 | 설명 |
|------|------|------|
| `data` | `PageData` | 문서 데이터 |
| `extractData` | `PageData` | 엔진 현재 상태에서 조립한 문서 데이터. `children`은 자식 프레임 엔진의 `extractData`에서 동적 조립. padding은 getter 기본값 적용 |
| `ppm` | `number` | pixels-per-mm (0 if not injected) |
| `width` | `number` | 문서 너비 (mm) |
| `height` | `number` | 문서 높이 (mm) |
| `paddingTop/Right/Bottom/Left` | `number` | 패딩 (mm) |
| `columns` | `number \| number[]` | 컬럼 그리드 정의 |
| `gap` | `number \| number[]` | 컬럼 간격 |
| `paragraphStyle` | `ParagraphStyle` | 문서 기본 단락 스타일 |
| `textStyle` | `TextStyle` | 문서 기본 텍스트 스타일 |
| `childrenData` | `FrameData[]` | 설정된 자식 프레임 데이터 |
| `gridCalculator` | `GridCalculatorEngine` | 문서 레벨 그리드 계산기 |
| `childFrameEngines` | `FrameEngine[]` | 최상위 프레임 엔진 배열 |
| `absRect` | `AbsRect` | `{ absLeft: 0, absTop: 0, absWidth: width, absHeight: height }` |
| `isDocument` | `true` | 루트 식별 |
| `overlayElements` | `[]` | 루트는 오버레이 없음 |
| `resources` | `{ ppm, fontLoader, colorRegistry }` | 하위 엔진에 전파되는 리소스 번들 |
| `generation` | `number` | 캐시 무효화 감지용 카운터 |
| `dirty` | `boolean` | 커밋되지 않은 변경 여부 |
| `printPostData` | `PrintPostData[]` | z-index 정렬된 자식 printPostData (mm 단위). 후처리 시스템용 데이터 export |

#### 퍼블릭 세터

| 세터 | 타입 | 설명 |
|------|------|------|
| `data` | `PageData` | 데이터 전체 재구성. **`_dirty`를 세우지 않는다** — `_dirty`는 개별 setter pending 표식이며, 호출자가 즉시 `layout()`을 수행한다. layout 전 `extractData`는 파생값 stale을 거부하지 않는다(스냅샷 전 `layout()`/`ensureCommitted()` 필요) |
| `ppm` | `number` | ppm 업데이트 (줌 레벨 변경) |
| `childFrameEngines` | `FrameEngine[]` | 자식 프레임 엔진 교체 |
| `childrenData` | `FrameData[]` | 자식 프레임 데이터 설정. `_dirty = true` |
| `width` | `number` | 문서 너비. GC 재생성, `_dirty = true` |
| `height` | `number` | 문서 높이. GC 재생성, `_dirty = true` |
| `paddingTop/Right/Bottom/Left` | `number` | 패딩. GC 재생성, `_dirty = true` |
| `columns` | `number \| number[]` | 컬럼 그리드 정의. GC 재생성, `_dirty = true` |
| `gap` | `number \| number[]` | 컬럼 간격. GC 재생성, `_dirty = true` |
| `paragraphStyle` | `ParagraphStyle` | 문서 기본 단락 스타일. `_dirty = true` |
| `textStyle` | `TextStyle` | 문서 기본 텍스트 스타일. `_dirty = true` |

#### 퍼블릭 메서드

| 메서드 | 시그니처 | 설명 |
|--------|----------|------|
| `layout()` | `(childrenData?: FrameData[]): void` | `childrenData` setter로 주입된 데이터에서 전체 엔진 트리 재구축. 파라미터 전달 시 `childrenData` setter 호출(deprecated). `_data.children`을 읽지 않음. Node.js에서 base64 data URI 이미지의 rgbaData를 자동 주입 |
| `childrenData` (setter) | `FrameData[]` | 자식 프레임 데이터 설정. `data` setter는 페이지 자체 속성만 담당, 자식 데이터는 이 setter가 담당. 설정 시 `_dirty = true` |
| `prepareImageDecoder()` | `(): Promise<boolean>` | Node.js ESM 환경에서 pngjs 사전 로드. `layout()` 전 호출 필요. 브라우저 no-op |
| `findFrameEngineById(id)` | `(id: string): FrameEngine \| undefined` | 직계 프레임 엔진 중 ID 검색 (`FrameEngineParent` 인터페이스 구현) |
| `findEngineById(id)` | `(id: string): FrameEngine \| TextFrameEngine \| ImageEngine \| TableEngine \| undefined` | 엔진 트리 전체 재귀 검색. 모든 엔진 타입 포함. 테이블 셀 내부 프레임도 순회 |
| `appendChildFrameEngine(frame)` | `(frame: FrameEngine): void` | 프레임 엔진을 자식으로 추가. 다른 부모에 속해 있던 프레임인 경우 기존 부모에서 제거 후 이동 (reparent). `_dirty = true` |
| `removeChildFrameEngine(frame)` | `(frame: FrameEngine): void` | 프레임 엔진을 자식에서 제거. `_dirty = true` |
| `reparentFrameEngine(frame, newParent)` | `(frame: FrameEngine, newParent: FrameEngineParent): void` | 프레임 엔진을 다른 부모로 이동. 양쪽 부모 모두 `_dirty = true` |
| `findFrameEnginesByRole(role)` | `(role: FrameRole): FrameEngine[]` | 역할(`role`)으로 트리 전체에서 프레임 엔진 검색. 다수 반환 |
| `releaseImagePixels()` | `(): void` | **소비 파이프라인 전용** — 문서 전체의 최종 배치 확정(스레드 분배·커밋 포함) 뒤에만 호출. 전 트리(중첩 프레임·테이블 셀 포함)의 이미지 픽셀(rgbaData)을 해제해 대량 면 문서의 메모리 피크를 끊는다. 기하 정보(displayRect·오버랩 결과·printPostData)는 유지 |

#### 내부 메커니즘

- `_buildTree(childrenData)`: 최상위 `FrameEngine` 자식들 생성, 각 프레임는 재귀적으로 하위 엔진 구축. 기존 `childFrameEngines`에서 ID로 엔진 재사용. `childrenData` 파라미터에서 자식 프레임 데이터를 읽음 (`_data.children` 사용 안 함).
- `_buildFrameEngine(frameData, parent)`: 프레임별 `GridCalculatorEngine` 생성 (`isFrame: true`), static 프레임는 부모 그리드에서 컬럼/갭 슬라이스. **GC 파라미터 동일 시 인스턴스 재사용** (`_gcParamsEqual`).
- `_buildTextFrameEngine(paraData, parentFrame)`: `parentFrame.overlayElements`로 오버레이 계산. `layoutStructure()`만 호출, **`layoutText()`는 호출하지 않음** — `_refreshTextFrameOverlays`에서 단일 실행.
- `_refreshTextFrameOverlays(frameEngines)`: 모든 단락의 overlay 문맥을 `updateOverlayContext()`로 갱신 (`_layoutCache` 보존). `TableEngine` 내부 셀 프레임도 순회.
- `_layoutThreads()`: 스레드 프레임 순차 feed-forward 배치 (`StoryEngine` 위임). `stories`가 없으면 no-op (기존 동작 byte-identical).
- `_buildInheritStyle()`: 문서 텍스트/단락 스타일 + 부모 dimensions/padding 머지
- `printPostData`: 자식 프레임를 z-index로 정렬 후 각 프레임의 `printPostData` 위임. mm 단위 좌표를 후처리 시스템에 제공

#### 사용 예시

```ts
import { PageEngine, FontLoaderEngineImpl, ColorRegistryEngineImpl } from 'layout-element';

// Node.js (ppm 없이)
const fontLoader = FontLoaderEngineImpl.create();
await fontLoader.init(fontsArray);
const colorRegistry = ColorRegistryEngineImpl.create();
colorRegistry.init(cmykColorSet);

const engine = PageEngine.create(
  pageData,
  fontLoader,
  colorRegistry,
  // ppm 생략 가능
);
engine.childrenData = pageData.children ?? [];
engine.layout();
console.log(engine.gridCalculator.columnCoords);  // mm 단위
console.log(engine.printPostData);  // mm 단위. 후처리 시스템용 데이터 export
```

```ts
// 브라우저 (ppm 포함)
const engine = PageEngine.create(
  pageData,
  fontLoader,
  colorRegistry,
  3.78,  // ppm
);
```

---

### 2.2 `GridCalculatorEngine`

컬럼 그리드 좌표 계산 엔진.

#### 팩토리

```ts
static create(data: GridCalculatorEngineOptions, ppm?: number): GridCalculatorEngine
```

#### 퍼블릭 게터

| 게터 | 타입 | 설명 |
|------|------|------|
| `ppm` | `number` | pixels-per-mm |
| `textStyle` | `TextStyle` | 텍스트 스타일 |
| `paragraphStyle` | `ParagraphStyle` | 단락 스타일 |
| `columnCount` | `number` | 컬럼 수 |
| `columnCoords` | `GridRect[]` | 컬럼 좌표 배열 (`{ x1, y1, x2, y2 }`) |
| `columnWidth` | `number[]` | 컬럼 너비 배열 |
| `gaps` | `number[]` | 컬럼 간격 배열 |
| `lineHeight` | `number` | 라인 높이 (fontSize * lineGap) |
| `editableWidth` | `number` | 편집 가능 너비 (mm) |
| `editableHeight` | `number` | 편집 가능 높이 (mm, lineHeight의 정수 배로 내림) |
| `editableTextHeight` | `number` | 텍스트 배치 가능 높이 (mm). padding 제외 전체 높이로, 마지막 라인 fontSize 높이 규칙 반영 |
| `contentHeight` | `number` | 콘텐츠 높이 |
| `fontSize` | `number` | 폰트 크기 |
| `lineGap` | `number` | 라인 갭 |

#### 퍼블릭 세터

| 세터 | 타입 | 설명 |
|------|------|------|
| `data` | `GridCalculatorEngineOptions` | 데이터 갱신 시 컬럼 좌표 재계산 |
| `ppm` | `number` | ppm 업데이트 |

#### 내부 메커니즘

- `_calcColumnGridCoords()`: `columns`/`gap`/`padding`에서 `GridRect[]` 계산
- `columns: number` = 동일 너비 컬럼, `columns: number[]` = 명시적 컬럼 너비
- `isFrame === true`일 때 첫/마지막 명시적 컬럼 너비에서 좌/우 패딩만큼 감소
- `editableHeight`는 `lineHeight`의 정수 배로 내림
- `editableTextHeight`는 padding 제외 전체 높이(`height - paddingTop - paddingBottom`)로, 마지막 라인이 `lineHeight`가 아닌 `fontSize`만큼만 차지하는 규칙(`FrameEngine.absHeight = lineHeight * height - (lineHeight - fontSize)`)을 정확히 반영하여 N 라인 Frame가 N 라인을 모두 수용하도록 보장

---

### 2.3 `FrameEngine`

프레임 절대 좌표/오버랩 요소 계산. 부모 엔진과 직접 참조로 실시간 좌표 반영.

#### 타입

```ts
type FrameEngineParent = PageEngine | FrameEngine | TableCellEngine
```

#### 팩토리

```ts
static create(data: FrameData, parent: FrameEngineParent): FrameEngine
static createOrphan(data: FrameData): FrameEngine  // 부모 없이 생성. appendChildFrameEngine()로 연결 후 layout() 호출.
```

> **고아 엔진**: `createOrphan`으로 부모 없이 생성된 엔진은 `appendChildFrameEngine()`으로 부모에 연결하기 전에 `layout()`을 호출하면 `createNoParentError` 예외가 발생한다.

#### 퍼블릭 게터

| 게터 | 타입 | 설명 |
|------|------|------|
| `data` | `FrameData` | 프레임 데이터 |
| `extractData` | `FrameData` | 엔진 현재 상태에서 조립한 프레임 데이터. 모든 필드에 getter 기본값 적용 (`position ?? 'static'`, `zIndex ?? 0`, `borderTopWidth ?? 0`, `borderStyle ?? DEFAULT_BORDER_STYLE`, `priority ?? 0`, `backgroundOpacity ?? 1`). `lock`은 **omit-when-false** — `lock: true`만 방출하고 잠금 없음은 키를 남기지 않는다 (영속 잠금 byte-identity, `EDITING_LAYOUT.md` §2.4.2). `visible`은 **omit-when-true** — `visible: false`만 방출하고 표시 상태는 키를 남기지 않는다 (§16.2, V-2). `children`은 자식 엔진의 `extractData`에서 동적 조립 |
| `parent` | `FrameEngineParent` | 부모 엔진 참조 |
| `position` | `FramePosition` | `'static'` 또는 `'absolute'` |
| `left` | `number` | static=컬럼 인덱스, absolute=mm |
| `top` | `number` | static=라인 카운트, absolute=mm |
| `width` | `number` | static=컬럼 스팬, absolute=mm |
| `height` | `number` | static=라인 카운트, absolute=mm |
| `zIndex` | `number` | role override: `'ad'`→91000, `'header'`→91001 |
| `role` | `FrameRole` | 프레임 역할 |
| `contentUid` | `string \| undefined` | 프레임 콘텐츠 UID (setter + getter) |
| `groupMember` | `string[]` | 읽기 전용. 이 프레임의 `contentUid` + 하위 프레임들의 `groupMember`/`contentUid` 합산 (중복 제거). setter 없음. `extractData`에서 쉼표 구분 string으로 변환 |
| `paddingTop/Right/Bottom/Left` | `number` | 패딩 (mm) |
| `relLeft` | `number` | 부모 기준 상대 좌측 (mm) |
| `relTop` | `number` | 부모 기준 상대 상단 (mm) |
| `absLeft` | `number` | 절대 좌측 (mm) |
| `absTop` | `number` | 절대 상단 (mm) |
| `absWidth` | `number` | 절대 너비 (mm) |
| `absHeight` | `number` | 절대 높이 (mm) |
| `absRect` | `AbsRect` | `{ absLeft, absTop, absWidth, absHeight }` |
| `rotation` | `number \| undefined` | 프레임 회전 각도 (도, CSS 시계 방향 + — § 13.2). `undefined` = 회전 없음. omit-when-zero 규약 — 0 저장 금지 (§ 13.6) |
| `absTransform` | `AbsTransform` | 프레임-로컬→P 아핀 변환 (§ 13.2). 입력은 **자기 프레임 로컬 좌표**(자기 absRect 원점 기준). 재귀 합성 `T_parent ∘ Translate(rel) ∘ Spin(W/2,H/2)` |
| `absTransformS` | `AbsTransform` | S(지면 절대)→P 아핀 — absTransform의 승격 뷰 (§2.2). 지면 절대 좌표를 소비하는 경계 API는 반드시 이 게터를 사용한다 |
| `contentType` | `FrameContentType` | `'image'` / `'text-frame'` / `'table'` / `null` |
| `contentElement` | `ImageEngine \| TextFrameEngine \| TableEngine \| null` | 최深 콘텐츠 엔진 |
| `overlayElements` | `FrameEngine[]` | 오버레이 프레임 엔진 배열 |
| `childEngines` | `(FrameEngine \| ImageEngine \| TextFrameEngine \| TableEngine)[]` | 자식 엔진 배열 |
| `childFrameEngines` | `FrameEngine[]` | 자식 프레임 엔진만 필터링 |
| `gridCalculator` | `GridCalculatorEngine \| null` | 프레임 레벨 그리드 계산기 |
| `isDocument` | `false` | 프레임 식별 |
| `printPostData` | `PrintPostData[]` | z-index 정렬된 자식 printPostData (mm 단위). 후처리 시스템용 데이터 export |
| `absRect` | `AbsRect` | 프레임 절대 사각형 (mm). padding 포함 |
| `contentAbsRect` | `AbsRect` | 콘텐츠 영역 절대 사각형 (mm). padding 제외. ImageEngine absRect 전달용 |
| `childrenData` | `FrameData[] \| TextFrameData \| TextData \| ImageData \| TableData \| undefined` | 설정된 자식 데이터 |
| `generation` | `number` | 캐시 무효화 감지용 카운터 |
| `dirty` | `boolean` | 커밋되지 않은 변경 여부 |

#### 퍼블릭 세터

| 세터 | 타입 | 설명 |
|------|------|------|
| `data` | `FrameData` | 데이터 전체 재구성. **`_dirty`를 세우지 않는다** — layout 전 `extractData`는 파생 기하(GC/absRect) stale을 거부하지 않는다(호출자가 `layout()` 수행) |
| `parent` | `FrameEngineParent` | 부모 엔진 교체 (reparent/flip 시) |
| `childEngines` | `(FrameEngine \| ImageEngine \| TextFrameEngine \| TableEngine)[]` | 자식 엔진 교체 |
| `gridCalculator` | `GridCalculatorEngine \| null` | 그리드 계산기 교체 |
| `childrenData` | `FrameData[] \| TextFrameData \| TextData \| ImageData \| TableData \| undefined` | 자식 데이터 설정. `_dirty = true` |
| `position` | `FramePosition` | 배치 모드. `_generation++`, `_dirty = true` |
| `left` | `number` | static=컬럼 인덱스, absolute=mm. `_generation++`, `_dirty = true` |
| `top` | `number` | mm. `_generation++`, `_dirty = true` |
| `width` | `number` | static=컬럼 span, absolute=mm. `_generation++`, `_dirty = true` |
| `height` | `number` | static=라인 수, absolute=mm. `_generation++`, `_dirty = true` |
| `zIndex` | `number` | 렌더링 순서. `_generation++`, `_dirty = true` |
| `role` | `FrameRole` | 프레임 역할. `_generation++`, `_dirty = true` |
| `paddingTop/Right/Bottom/Left` | `number` | 패딩 (mm). `_dirty = true` |
| `borderTop/Right/Bottom/LeftWidth` | `number` | 테두리 두께. `_dirty = true` |
| `borderStyle` | `FrameBorderStyle` | 테두리 스타일. `_dirty = true` |
| `borderColor` | `string \| undefined` | 테두리 색상. `_dirty = true` |
| `backgroundColor` | `string \| undefined` | 배경색. `_dirty = true` |
| `backgroundOpacity` | `number \| undefined` | 배경 투명도. `_dirty = true` |
| `priority` | `number` | 정렬 우선순위. `_dirty = true` |
| `lock` | `boolean` | 편집 잠금. `_dirty = true` |
| `visible` | `boolean` | 표시 여부. `true`는 키 소거(omit-when-true), `false`는 `visible: false` 방출. 오버랩 후보 캐시 무효화를 위해 `_generation++`, `_dirty = true` |
| `contentUid` | `string \| undefined` | 콘텐츠 UID. `_dirty = true` |

> **`groupMember` setter 없음**: 하위 요소 집계값이므로 직접 설정 불가. getter만 제공.

#### 퍼블릭 메서드

| 메서드 | 시그니처 | 설명 |
|--------|----------|------|
| `layout()` | `(ctx: FrameBuildContext, childrenData?: ..., resources?: EngineResources, docStyle?: { paragraphStyle, textStyle }): void` | `childrenData` setter로 주입된 데이터에서 자식 엔진 트리 구축. 파라미터 전달 시 setter 호출(deprecated). `_data.children`을 읽지 않음. 자식 프레임는 재귀 `layout()` 호출. |
| `childrenData` (setter) | `FrameData[] \| TextFrameData \| TextData \| ImageData \| TableData \| undefined` | 자식 데이터 설정. `data` setter는 프레임 자체 속성만 담당. 설정 시 `_dirty = true` |
| `appendChildFrameEngine(frame)` | `(frame: FrameEngine): void` | 자식 프레임 엔진 추가. 다른 부모에 속해 있던 프레임인 경우 reparent. `_dirty = true` |
| `removeChildFrameEngine(frame)` | `(frame: FrameEngine): void` | 자식 프레임 엔진 제거. `_dirty = true` |
| `appendChildContentEngine(engine)` | `(engine: TextFrameEngine \| ImageEngine \| TableEngine): void` | 컨텐츠 엔진 추가/교체. 프레임는 단일 컨텐츠 또는 다중 자식 프레임. `_dirty = true` |
| `removeChildContentEngine(engine)` | `(engine: TextFrameEngine \| ImageEngine \| TableEngine): void` | 컨텐츠 엔진 제거. `_dirty = true` |
| `reparentFrameEngine(frame, newParent)` | `(frame: FrameEngine, newParent: FrameEngineParent): void` | 프레임 엔진을 다른 부모로 이동. 양쪽 부모 모두 `_dirty = true` |
| `findFrameEnginesByRole(role)` | `(role: FrameRole): FrameEngine[]` | 이 프레임와 하위 트리에서 역할(`role`)으로 프레임 엔진 검색. 다수 반환 |

#### 내부 메커니즘

- 부모 엔진을 참조로 저장 → 좌표 게터가 live 부모 상태를 읽음
- static: `left` = 컬럼 인덱스, `width` = 컬럼 스팬, `height` = 라인 카운트
- absolute: `left`/`top`/`width`/`height` = mm
- **`layout(ctx, childrenData, ...)`**: `childrenData` 파라미터에서 자식 엔진을 구축. `_data.children`을 읽지 않음. 자식 프레임는 `childFrameData.children`을 재귀 `layout()`에 전달.
- `overlayElements`: 부모 오버레이 + 형제 프레임(z-index 더 높고 공간 겹침, `textWrapMode !== 'none'`, `visible !== false`) 머지
- `visible`: 표시 여부. `false`면 `printPostData`가 빈 배열을 반환하고(자기 테두리·배경·하위 전체 제외) 오버랩 후보에서 빠진다. 엔진 트리·`children`·`extractData`는 불변이며 숨김 상태만 데이터에 보존된다 (§16.7, V-1).
- `contentType`/`contentElement`: 단일 중첩 프레임를 재귀 통과
- `absRect`: 프레임 절대 사각형 (mm). padding 포함.
- `contentAbsRect`: 콘텐츠 영역 절대 사각형 (mm). padding 제외. `LayoutImageElement.absLeft/absTop/absWidth/absHeight`와 동일 공식. ImageEngine `buildPrintPostData`에 전달.
- `printPostData`: 자식을 z-index 정렬, 각 엔진 printPostData 위임, `extractData` 사용. mm 단위 좌표를 후처리 시스템에 제공. ImageEngine 자식에는 `this.contentAbsRect`를 전달 (이미지 영역, 부모 frame 전체 영역 아님).
- `findFrameEngineById(id)`: 직계 자식 프레임 엔진 중 ID 검색 (`FrameEngineParent` 인터페이스 구현).
- `findEngineById(id)`: 자신 + 자식 엔진 + 중첩 프레임 + 테이블 셀 내부 프레임까지 재귀 검색. 모든 엔진 타입(FrameEngine, TextFrameEngine, ImageEngine, TableEngine) 포함.
- `findFrameEnginesByRole(role)`: 자신 + 하위 트리에서 역할이 일치하는 모든 프레임 엔진 수집. 테이블 셀 내부 프레임도 순회.

---

### 2.4 `ImageEngine`

이미지 오버랩 판정. RGBA 데이터 주입 방식:

- **브라우저**: `LayoutImageElement._feedRgbaToEngine()`가 원본 이미지 픽셀을 임시 canvas에서 추출하여 `ImageEngine.rgbaData`에 주입
- **Node.js**: `PageEngine._buildImageEngine()`에서 base64 data URI 자동 디코딩 (pngjs 사용)

#### 엔진 우선 object-fit

엔진이 object-fit 계산을 수행한다. `ImageEngine.displayRect`가 표시 위치/크기의 단일 소스다.
브라우저는 엔진의 `displayRect` 결과를 사용하여 canvas에 표시한다.

모드별 시맨틱:

- `'cover'`/`'contain'`/`'fill'`: 입력 `x`/`y`/`width`/`height`를 **무시**하고
  `contentAbsRect` + `objectFit` + `originalWidth`/`originalHeight`로 `computeObjectFit()` 계산.
- `'none'`: 입력 `x`/`y`/`width`/`height`를 그대로 사용. 생략된 `width`/`height`는
  `originalWidth`/`originalHeight`(1:1) 폴백.

`computeTextWrap()`은 `displayRect`를 기준으로 오버랩을 판정한다.
`textWrapMode: 'contour'`일 때 원본 RGBA를 `displayRect`에 매핑하여 픽셀 단위 판정을 수행한다.

#### rgbaData 소유권 (DOM 로드 실패와 무관)

오버랩 판정의 진실은 엔진 `rgbaData`가 소유한다. DOM 렌더 경로의 일시적 실패(DOM 로드 실패
`image-load-failed`, url loader가 null 반환)는 **표시 수준의 실패**일 뿐 엔진 픽셀을 소각하지
않는다 — `_clearImageCache()`는 DOM 표시 캐시(resolved URL, HTMLImageElement, 로딩
Promise)만 지우고, `rgbaData = null`은 **실제 URL 변경 시에만** 허용된다
(`data`/`url` setter의 urlChanged 분기). 인쇄/내보내기는 엔진 픽셀로 그려지므로 DOM 로드
실패와 무관하게 이미지가 출력되며, 화면 오버랩 회피도 엔진 판정과 일치를 유지한다. 실패
렌더는 오버랩 단락을 재갱신(`_notifyTextWrapTextFrames()`)하여 화면·엔진 불일치를 해소한다.

**공식 예외 — `releasePixelData()` (소비 파이프라인 전용)**: Node 소비자(pdf-gen)가 문서
전체의 최종 배치가 확정된 뒤 — 이후 어떤 `layout()`/`layoutText()`도 실행되지 않음이 보장된
뒤 — 이미지 픽셀의 메모리 피크를 끊는 경로다. `PageEngine.releaseImagePixels()`가 전 트리
이미지(중첩 프레임·테이블 셀 포함)에 대해 호출한다. 잘못된 시점(배치 잔존 중) 호출 시
contour 회피가 frame 근사로 떨어지므로 **DOM 편집 경로에서는 사용 금지**다. 해제 후에도
`displayRect`·오버랩 결과·`extractData`·`printPostData`는 유지된다.

#### Node.js 자동 rgbaData 주입

Node.js 환경에서 `ImageData.url`이 base64 data URI(`data:image/png;base64,...`)인 경우,
`PageEngine.layout()` 호출 시 `ImageEngine.rgbaData`가 자동 주입된다.
이를 통해 `textWrapMode: 'contour'`가 정상 동작한다 (rgbaData 없으면 frame 모드로 폴백).

**ESM / tsx ESM 환경**: `await engine.prepareImageDecoder()`를 `layout()` 호출 전에 실행해야 한다.
`import("pngjs")`는 비동기이므로, 동기 `layout()` 안에서 pngjs를 사용하려면 사전 로드가 필요하다.

**CommonJS 환경**: `globalThis.require('pngjs')`로 동기 로드되므로 `prepareImageDecoder()` 호출 불필요.

#### 타입

```ts
interface RgbaData { data: Uint8Array; width: number; height: number }
```

#### 팩토리

```ts
static create(data: ImageEngineData): ImageEngine
```

#### 퍼블릭 게터

| 게터 | 타입 | 설명 |
|------|------|------|
| `data` | `ImageEngineData` | 이미지 데이터 |
| `extractData` | `ImageData` | 엔진 현재 상태에서 조립한 이미지 데이터. 기본값 적용 (`dpi ?? DEFAULT_IMAGE_DPI`, `textWrapMode ?? 'contour'`, `objectFit ?? 'cover'`, `zIndex ?? 0`). `x`/`y`/`width`/`height`는 `displayRect`에서 산출 (모드별 단일 소스). `id`/`zIndex`는 엔진 필드에서 가져옴 |
| `id` | `string \| undefined` | 이미지 고유 식별자 (엔진 필드에서 관리, `ImageEngineData`에 포함되지 않음) |
| `zIndex` | `number \| undefined` | 렌더링 순서 (엔진 필드에서 관리) |
| `rgbaData` | `RgbaData \| null` | RGBA 픽셀 데이터 (원본 이미지) |
| `contentAbsRect` | `AbsRect \| null` | 부모 frame 콘텐츠 영역 (object-fit 계산용) |
| `displayRect` | `AbsRect` | object-fit으로 계산한 이미지 실제 표시 영역 (절대 좌표, mm) |
| `textWrapMode` | `TextWrapMode` | `'contour'` / `'frame'` / `'none'` (effective getter, 기본값 `'contour'`) |
| `textWrapOffset` | `number \| { top?, right?, bottom?, left? } \| undefined` | 오버랩 패딩 (mm) |
| `dpi` | `number` | DPI (기본 72) |
| `effectiveTextWrapMode` | `TextWrapMode` | 내부 소비용: `textWrapMode ?? 'contour'` |
| `effectiveObjectFit` | `ImageObjectFit` | 내부 소비용: `objectFit ?? 'cover'` |
| `effectiveX/Y/Width/Height` | `number` | 내부 소비용: `x/y/width/height ?? 0` |
| `effectiveOriginalWidth/Height` | `number` | 내부 소비용: `originalWidth/Height ?? 0` |
| `dirty` | `boolean` | 커밋되지 않은 변경 여부 |

#### 퍼블릭 세터

| 세터 | 타입 | 설명 |
|------|------|------|
| `data` | `ImageEngineData` | 데이터 갱신. `_displayRectDirty = true` |
| `id` | `string \| undefined` | 이미지 고유 식별자 |
| `zIndex` | `number \| undefined` | 렌더링 순서. `_dirty = true` |
| `rgbaData` | `RgbaData \| null` | RGBA 데이터 주입 (원본 이미지 픽셀) |
| `contentAbsRect` | `AbsRect \| null` | 부모 frame 콘텐츠 영역 주입 (object-fit 계산용). `_displayRectDirty = true`, `_dirty = true` |
| `x` | `number \| undefined` | 이미지 표시 시작 X. `_displayRectDirty = true`, `_dirty = true` |
| `y` | `number \| undefined` | 이미지 표시 시작 Y. `_displayRectDirty = true`, `_dirty = true` |
| `width` | `number \| undefined` | 이미지 표시 너비. `_displayRectDirty = true`, `_dirty = true` |
| `height` | `number \| undefined` | 이미지 표시 높이. `_displayRectDirty = true`, `_dirty = true` |
| `dpi` | `number` | DPI. `_dirty = true` |
| `url` | `string` | 이미지 URL. `_dirty = true` |
| `textWrapMode` | `TextWrapMode` | 오버랩 모드. `_dirty = true` |
| `textWrapOffset` | `number \| { top?, right?, bottom?, left? } \| undefined` | 오버랩 패딩. `_dirty = true` |
| `objectFit` | `ImageObjectFit` | object-fit. `_displayRectDirty = true`, `_dirty = true` |
| `originalWidth` | `number \| undefined` | 원본 너비. `_displayRectDirty = true`, `_dirty = true` |
| `originalHeight` | `number \| undefined` | 원본 높이. `_displayRectDirty = true`, `_dirty = true` |

#### 퍼블릭 메서드

| 메서드 | 시그니처 | 설명 |
|--------|----------|------|
| `computeTextWrap` | `(lineRectMm: MmRect): TextWrapResult` | 라인과 이미지 `displayRect`의 오버랩 판정. `displayRect`를 `contentAbsRect`로 클램프하여 프레임 밖 잘린 부분 제외 |
| `layout` | `(): { cropRectMm: AbsRect; displayRectMm: AbsRect }` | 크롭/디스플레이 영역 계산 |
| `buildPrintPostData` | `(absRect: AbsRect): PrintPostData[]` | 후처리 시스템용 printPostData 생성 (mm 단위). `extractData`를 사용하여 ImageData 조립 |

#### 내부 메커니즘

- `displayRect`: 모드별 단일 소스. `'cover'`/`'contain'`/`'fill'`이면 `contentAbsRect` + `objectFit` + `originalWidth/Height`로 `computeObjectFit()` 계산 (입력 x/y/w/h 무시). `'none'`이면 입력 `x`/`y`/`width`/`height` 그대로 사용 (`width`/`height` 생략 시 원본 크기 폴백). `contentAbsRect`가 없으면 `none`은 입력값을 절대 좌표로, 나머지 모드는 빈 rect.
- `computeTextWrap()`: `displayRect`를 `contentAbsRect`로 클램프한 영역을 `absRect`로 사용하여 `computeTextWrapSizeMm()`에 위임. 원본 `displayRect`는 `image.displayRect`로 전달하여 픽셀 매핑 기준으로 사용
- **프레임 밖 잘린 부분 제외 (클램핑)**: `cover` 모드 등에서 `displayRect`가 `contentAbsRect` 밖으로 넘칠 때, 넘친 부분은 실제로 보이지 않으므로 오버랩 영역에서 제외. `displayRect ∩ contentAbsRect`를 오버랩 판정 영역으로 사용
- `'contour'` 모드 + RGBA 데이터: `image.displayRect`(원본 표시 영역)에 매핑된 픽셀 단위 투명도 판정을 수행하되, 클램프된 영역 내 픽셀만 샘플링
- `'frame'` 모드: 클램프된 `displayRect` 기반 기하학적 판정
- `textWrapOffset` 설정 시 ellipse 기반 판정 (`ndx² + ndy² ≤ 1`). 결과를 클램프 영역으로 x축 클립
- `DEFAULT_IMAGE_DPI = 72`
- **`ImageEngineData`에서 `id`/`zIndex` 제거**: `id`/`zIndex`는 `ImageEngine._id`/`_zIndex` 필드에서 관리. `ImageEngineData`는 순수 계산용 타입이므로 메타데이터 제외. 엔진 생성 후 `id`/`zIndex` setter로 설정.

---

### 2.5 `TextFrameEngine`

텍스트 래핑 엔진 + 엔진 쿼리 API.

#### 타입

```ts
interface TextFrameEngineData {
  id?: string
  zIndex?: number
  content: string | (string | TextInlineData)[]
  column: number | number[]
  gap: number | number[]
  paragraphStyle: ParagraphStyle  // 주입값만 (부모 스타일과 병합하지 않음)
  textStyle: TextStyle            // 주입값만 (부모 스타일과 병합하지 않음)
  inheritStyle: InheritStyle      // 부모에서 상속된 스타일 + 부모 치수
  overlayEngines: FrameEngine[]
  parentAbsRect: AbsRect
  absTransform?: AbsTransform     // 소유 프레임의 S(지면 절대)→P 아핀 (§ 13.2 승격 계약). undefined = 회전 없음
  resources: EngineResources
  parentFrame?: FrameEngine           // 부모 프레임 엔진. 테이블 셀 내부 column/gap 보정용
}
```

#### 팩토리

```ts
static create(data: TextFrameEngineData): TextFrameEngine
static createOrphan(content: string | (string | TextInlineData)[], resources: EngineResources): TextFrameEngine  // 부모 없이 생성. appendChildContentEngine()로 연결 후 data setter 주입.
```

#### 퍼블릭 메서드

| 메서드 | 시그니처 | 설명 |
|--------|----------|------|
| `layoutStructure` | `(): void` | 단락 구조 레이아웃 |
| `layoutText` | `(): void` | 텍스트 컬럼 래핑 실행 |
| `resetIncrementalState` | `(): void` | 스켈레톤 캐시 초기화 |
| `updateOverlayContext` | `(overlayEngines, parentAbsRect, inheritStyle, absTransform?): void` | 오버랩 문맥 경량 갱신 (`_layoutCache` 보존). 4번째 인자는 승격된 S-abs 아핀 — 생략 시 기존 값 유지 (회전 0 문서 무영향) |
| `genColumnStyle` | `(idx: number): Partial<CSSStyleDeclaration>` | 컬럼 CSS 스타일 생성 |
| `genLineStyle` | `(columnIndex?, lineIndex?): Partial<CSSStyleDeclaration>` | 라인 CSS 스타일 |
| `genPartStyle` | `(): Partial<CSSStyleDeclaration>` | 파트 CSS 스타일 |
| `genCharStyle` | `(char, inlineStyle?): Partial<CSSStyleDeclaration>` | 문자 외부 CSS 스타일 |
| `genCharInnerStyle` | `(inlineStyle?): Partial<CSSStyleDeclaration>` | 문자 내부 CSS 스타일. 런 `widthRatio` 오버라이드 지원 |
| `genCharStyleFlat` | `(char, inlineStyle?): Partial<CSSStyleDeclaration>` | 평탄화 문자 스타일 |
| `getCharWidths` | `(char, inlineStyle?): { rawWidth, swidth, widthRatio }` | 문자 폭 정보 (런 letterSpacing/widthRatio/spaceRatio 오버라이드 반영) |
| `getCharRect` | `(sourceOffset: number): MmRect \| null` | 특정 오프셋 문자의 mm 단위 rect |
| `getOffsetFromPoint` | `(xMm, yMm): CursorPosition \| null` | 좌표→오프셋 매핑 |
| `getCursorPlacement` | `(sourceOffset, preferLineEnd?): CursorPlacement \| null` | 커서 배치 정보 |
| `getInlineStyleAt` | `(sourceOffset: number): TextInlineStyle \| undefined` | 소스 오프셋의 raw 인라인 스타일 (주입값만). `undefined`면 문단 기본. `\n` 포함 평문 오프셋 공간, `layoutText()` 무관 |
| `getEffectiveStyleAt` | `(sourceOffset: number): TextStyle` | 소스 오프셋의 effective 스타일 (`effectiveTextStyle` + 런 인라인 8필드 오버라이드: fontFamily/fontSize/fontWeight/fontStyle/color/letterSpacing/widthRatio/spaceRatio). 모든 필드 materialized |
| `getCommonStyleInRange` | `(startOffset, endOffset): TextStyle` | `[start, end)` 범위에서 공통 필드만. 런 단위 비교(O(런 수)). 8개 인라인 필드 공통값 판정. 문단 전용 필드는 ParagraphStyle 소속으로 포함하지 않는다 — `effectiveParagraphStyle` 조회 |

#### 퍼블릭 게터

| 게터 | 타입 | 설명 |
|------|------|------|
| `data` | `TextFrameEngineData` | 엔진 데이터 |
| `extractData` | `TextFrameData` | 엔진 현재 상태에서 조립한 단락 데이터. `paragraphStyle`/`textStyle`은 `effectiveParagraphStyle`/`effectiveTextStyle`이 아닌 주입값 `_paragraphStyle`/`_textStyle`만 순회하여 조립 (상속값/기본값 제외, 빈 객체면 `undefined`). `column`/`gap`은 보정된 `_columnWidths`/`_gaps`를 반환 (테이블 셀 내부에서는 부모 `gridCalculator` 기준, 그 외는 주입값). `textWrapMode ?? 'frame'`, `zIndex ?? 0`. 캐시 없음 — 매 호출마다 새 `TextFrameData` 객체 생성 |
| `id` | `string \| undefined` | 단락 고유 식별자 (엔진 필드에서 관리) |
| `zIndex` | `number \| undefined` | 렌더링 순서 (엔진 필드에서 관리) |
| `inheritStyle` | `InheritStyle` | 상속 스타일 |
| `textContent` | `string` | 현재 텍스트 (편집 반영) |
| `contents` | `TextInlineData[][]` | 라인 × 런 배열 (`\n`으로 분리된 라인별 런 시퀀스) |
| `textStyle` | `TextStyle` | 텍스트 스타일 (effective getter 반환: 주입값 → 상속값 → 기본값 병합) |
| `paragraphStyle` | `ParagraphStyle` | 단락 스타일 (effective getter 반환: 주입값 → 상속값 → 기본값 병합) |
| `effectiveParagraphStyle` | `ParagraphStyle` | 내부 소비용: `{ ...DEFAULT, ..._inheritStyle, ..._paragraphStyle }` |
| `effectiveTextStyle` | `TextStyle` | 내부 소비용: `{ ...DEFAULT, ..._inheritStyle, ..._textStyle }` |
| `columnCount` | `number` | 컬럼 수 |
| `columnContents` | `TextLineData[][]` | 컬럼별 라인 데이터 |
| `gaps` | `number[]` | 갭 배열 |
| `lineHeight` | `number` | 라인 높이 |
| `overflow` | `number` | 오버플로우 라인 수 |
| `visibleChars` | `number` | 컬럼 영역 내 visible 문자 수. 오버플로우 라인의 문자 제외. **`_cursorLineWalk()` 단일 walk의 `visibleCount`를 반환** — `maxVisibleCursorOffset`/`cursorLineRanges`와 동일 순회 (구조적 분기 불가) |
| `cursorLineRanges` | `CursorLineRange[][]` | 라인별 source offset 경계 — **라인 경계의 단일 소스**. `[columnIndex][lineIndex]` = `{ startOffset, endOffset, firstVisible, lastVisible, endOfBlock }` (프레임 로컬 오프셋). 누적 규칙: 파트 content 길이 = 선행 공백 + 가시 문자 + 후행 공백, endOfBlock 뒤 `\n` 소비. **소유권 규칙**: 라인 i의 `endOffset`은 라인 i+1의 `startOffset`과 같은 값 — 경계 offset은 편집 커서 기준 다음 라인 소속이며 시각적으로는 이전 라인 끝(phantom end)일 수 있고 어느 쪽인지는 커서 배치(bias)가 결정. 소비처: `TextEditCoordinateMapper`가 라인 소속 판정·내비게이션에 소비 — mapper 자체 라인 walk는 보유하지 않는다 (이 게터가 단일 소스). `visibleChars`/`maxVisibleCursorOffset`도 이 walk를 소비한다 — 라인 경계 계산은 구조적으로 분기 불가 |
| `cursorLineCount` | `number` | 라인 경계 walk의 평탄화 라인 수 (컬럼순 누적 합계). 편집 계층 수직 이동의 `_toFlatLineIndex`/`_fromFlatLineIndex`가 소비 |
| `maxVisibleCursorOffset` | `number` | 커서가 위치할 수 있는 마지막 source 오프셋 — 첫 오버플로 라인 직전 경계. `_cursorLineWalk()`가 산출 (경계 배치 보장: 직전 문자가 `\n`이면 그 `\n` 위치, 아니면 후행 공백을 건너뛴 첫 offset — `getCursorPlacement(offset, preferLineEnd=true)`가 유효 배치를 반환해 커서가 마지막 visible 라인에 그려진다). 오버플로 없음/배치 전/부모 높이 미설정이면 `-1` (클램프 비활성 신호 — 소비자 `_cursorMaxOffset`의 `max >= 0` 게이트). 편집 커서 화살표·End 이동의 클램프 경계로 소비 (`docs/EDITING_TEXT.md` §오버플로 라인 커서 클램프). 스레드 프레임은 프레임 경계 이관이 커서 이동을 소유하므로 소비하지 않는다 |
| `widthRatio` | `number` | 장평 비율 (effective getter) |
| `spaceRatio` | `number` | 스페이스 비율 (effective getter) |
| `fontSize` | `number` | 폰트 크기 (effective getter) |
| `columnWidths` | `number[]` | 컬럼 너비 배열 |
| `previousLineCount` | `number` | 이전 렌더 라인 수 |
| `previousOverflow` | `number` | 이전 오버플로우 |
| `scale` | `number` | 스케일 (현재 no-op) |
| `textWrapMode` | `TextFrameWrapMode` | 단락 오버랩 모드 |
| `printPostData` | `PrintPostData[]` | 문자별 printPostData (mm 단위). 후처리 시스템용 데이터 export. `verticalAlign`(top/center/bottom) 오프셋을 char rect.y에 반영. `widthRatio`/`letterSpacing`/`spaceRatio` 필드 포함 — 모두 글자별 런 오버라이드(`inlineStyle → textStyle → inheritStyle → 기본값`)로 추출. 내부 소비는 `effectiveParagraphStyle`/`effectiveTextStyle` getter 사용 |
| `column` | `number \| number[]` | 컬럼 정의 |
| `gap` | `number \| number[]` | 컬럼 간격 정의 |
| `dirty` | `boolean` | 커밋되지 않은 변경 여부 |

#### 퍼블릭 세터

| 세터 | 타입 | 설명 |
|------|------|------|
| `data` | `TextFrameEngineData` | 데이터 갱신 (캐시 초기화) |
| `inheritStyle` | `InheritStyle` | 상속 스타일 |
| `textContent` | `string \| (string \| TextInlineData)[]` | 텍스트 갱신 (편집). `_dirty = true` |
| `textWrapMode` | `TextFrameWrapMode` | 오버랩 모드 |
| `scale` | `number` | 스케일 (no-op) |
| `textStyle` | `TextStyle` | 텍스트 스타일. `_effectiveTsDirty = true`, `_dirty = true` |
| `paragraphStyle` | `ParagraphStyle` | 단락 스타일. `_effectivePsDirty = true`, `_dirty = true` |
| `column` | `number \| number[]` | 컬럼 정의. `_applyColumnGapFromData()`, `_initLayoutMetrics()`, `_dirty = true` |
| `gap` | `number \| number[]` | 컬럼 간격 정의. `_applyColumnGapFromData()`, `_initLayoutMetrics()`, `_dirty = true` |

#### 내부 메커니즘

- `_layoutTextIntoColumns()`: 문자 단위 래핑
- **`data` setter column/gap 보정**: `parentFrame`가 제공되고 `parentFrame.parent`가 `TableCellEngine`(`isTableCellEngine === true`)인 경우, `parentFrame.gridCalculator`의 `columnWidth`/`gaps`를 사용하여 column/gap을 보정한다. 테이블 셀 내부 textFrame는 명시적 `column`/`gap` 값과 무관하게 셀 크기에 맞춰진다. 보정된 값은 `_columnWidths`/`_gaps`에 저장되며 `extractData`에서 반환된다.
- 스켈레톤 캐시: `_computeLayoutInputHash()`로 입력 해시 → 동일하면 재레이아웃 스킵. 런 인라인 스타일의 배치 영향 필드(fontFamily/fontSize/fontStyle/letterSpacing/widthRatio/spaceRatio)를 포함 — 오버라이드 변경 시 stale 캐시 없이 재래핑. `_computePrefixHash`도 동일 키 사용
- LRU 캐시 (capacity 5000):
  - 문자 폭: key `${char}|${fontName}|${fontSize}`
  - 문자 외부 스타일: key `${char}|${widthRatio}|${letterSpacing}|${spaceRatio}|${fontSize}|${lineMaxFontSize}|${fontName}` (per-run 오버라이드 값 기준)
- 한글 금칙문자 규칙: `_applyLineBreakRules()` (`LINE_START_FORBIDDEN` / `LINE_END_FORBIDDEN`)
- 걸침표(hanging punctuation): `_applyHangingPunctuation()` — `ParagraphStyle.hangingPunctuation`가 ON이면 금칙 패스 직전에 실행되어 문장부호를 컬럼 밖에 배치(`TextPartData.hangs` 마킹). 교정한 페어는 skip set으로 금칙 패스가 재교정하지 않는다. OFF면 no-op (byte-identical). `docs/TEXT_ENGINE.md` §23 참조
- `_detectTextWrapWithCache()`: 렌더 사이클별 오버레이 rect 캐싱
- `_createLineWithParts()`: 오버랩 파트에서 자유 영역 계산, `minCharWidthMm = widthRatio * fontSize + letterSpacing * fontSize` — fontSize/widthRatio/letterSpacing 모두 라인 시작 런의 인라인 오버라이드 값(미정의 시 문단 effective). 런 글자 폭보다 좁은 자유 영역은 제외되어 COVER 처리된다(오버랩 요소 위로 글자가 넘치는 강제 배치 방지). `lineTopMm`에 `alignOffsetMm` 포함
- **verticalAlign 오버랩 판정 (2-pass)**: `verticalAlign: 'center'`/`'bottom'`인 경우, Pass 1(alignOffset=0)로 라인 수를 결정한 후 `_computeAlignOffsetMm()`로 오프셋을 계산하고 Pass 2로 오버랩 판정을 재수행. 라인 수가 안정될 때까지 최대 3회 반복. `verticalAlign: 'top'`이면 단일 pass.
- 커서/오프셋 쿼리: `getCharRect`, `getOffsetFromPoint`, `getCursorPlacement`
- `buildTextFramePrintPostData()`: 문자별 print data 생성. mm 단위 좌표를 후처리 시스템에 제공
- `data` setter 호출 시 `resetIncrementalState()` 자동 실행

---

### 2.6 `TableEngine`

테이블 그리드 해석. `resolveTableGrid()` 래핑.

#### 팩토리

```ts
static create(data: TableData, parentFrame: FrameEngine): TableEngine
static createOrphan(data: TableData): TableEngine  // 부모 없이 생성. appendChildContentEngine()로 연결 후 layout() 호출.
```
```

#### 퍼블릭 게터

| 게터 | 타입 | 설명 |
|------|------|------|
| `data` | `TableData` | 테이블 데이터 |
| `extractData` | `TableData` | 엔진 현재 상태에서 조립한 테이블 데이터. `children`은 `rowEngines` → `cellEngines` → `frameEngine.extractData`에서 동적 조립 |
| `gridResolution` | `GridResolution \| null` | 그리드 배치 결과 |
| `rowEngines` | `TableRowEngine[]` | 행 엔진 배열 |
| `cellEngines` | `TableCellEngine[]` | 셀 엔진 배열 |
| `parentFrame` | `FrameEngine` | 부모 프레임 엔진 |
| `borderStore` | `TableBorderStore \| null` | 보더 면 저장소 |
| `colWidths` | `number \| number[] \| undefined` | 컬럼별 너비 |
| `borders` | `TableBorders \| undefined` | 테이블 전체 보더 면 집합 |
| `childrenData` | `TableRowData[]` | 설정된 행 데이터 |
| `dirty` | `boolean` | 커밋되지 않은 변경 여부 |

#### 퍼블릭 세터

| 세터 | 타입 | 설명 |
|------|------|------|
| `data` | `TableData` | 데이터 갱신. `_dirty = true` |
| `childrenData` | `TableRowData[]` | 행 데이터 설정. `_dirty = true` |
| `colWidths` | `number \| number[] \| undefined` | 컬럼별 너비. `_dirty = true` |
| `borders` | `TableBorders \| undefined` | 테이블 전체 보더 면 집합. `_dirty = true` |

#### 퍼블릭 메서드

| 메서드 | 시그니처 | 설명 |
|--------|----------|------|
| `layout` | `(rowsData?: TableRowData[]): void` | `childrenData` setter로 주입된 행 데이터에서 그리드 계산. 파라미터 전달 시 setter 호출(deprecated). `_data.children`을 읽지 않음. `setRowMetrics`에 행 ID 주입. |
| `childrenData` (setter) | `TableRowData[]` | 행 데이터 설정. `data` setter는 테이블 자체 속성(colWidths/borders)만 담당. 설정 시 `_dirty = true` |
| `buildCellFrameEngines` | `(parentFrame: FrameEngine, ctx: FrameBuildContext): void` | `layout()` 후 셀 내부 프레임 엔진을 재구축. `gridResolution.placements`를 기반으로 각 셀의 `frameEngine`을 재생성/재사용. `TableStructureEditor`의 merge/split/insert/delete 등 구조 변경 후 `TableCellEngine.frameEngine`이 null이 되는 것을 방지. 재사용 체인: (1) `cellEngine.findFrameEngineById(id)` — `layout()`의 cellLabel 복원, (2) `ctx.prevCellFrameEnginesById` frame-ID stash 폴백 (라벨 시프트 시 캐시 보존), (3) 둘 다 실패 시 새 `FrameEngine` 생성. 재사용된 stash 엔트리는 consume 시 삭제. `newEnginesCreated` 플래그를 `ctx`에 반영. |
| `collectPrevCellFrameEngines` | `(): Map<string, FrameEngine>` | 현재 셀 프레임 엔진을 frame ID로 수집. `TableElement._layoutStructure()`가 `ctx.prevCellFrameEnginesById`에 주입하여 `buildCellFrameEngines` 재구축 시 라벨 시프트 후에도 엔진 상태(단락 `_layoutCache`, 이미지 `rgbaData`)를 보존. |

#### `TableCellEngine`

`FrameEngineParent` 인터페이스 구현 — 중첩 프레임가 셀을 부모로 인식.

`readonly isTableCellEngine = true` 식별자를 가진다. `TextFrameEngine.data` setter가 `parentFrame.parent`가 `TableCellEngine`인지 확인할 때 `instanceof` 대신 이 식별자를 사용한다 (순환 import 회피).

| 멤버 | 타입 | 설명 |
|------|------|------|
| `absRect` | `AbsRect` | 셀 절대 rect. `TableEngine.layout()`에서 `parentAbsRect`를 설정하면 페이지 기준 절대 좌표, 미설정 시 테이블 상대 좌표 |
| `absTransform` | `AbsTransform` | 셀 프레임(셀 absRect 원점 기준)→P 아핀 — `T_S(소유 프레임) ∘ Translate(cellRect.origin)`. 셀 내부 프레임의 rel 좌표가 셀 absRect 원점 기준이므로 같은 프레임의 위임이 필요 (§ 13.2) |
| `absTransformS` | `AbsTransform` | S(지면 절대)→P 아핀 — 소유 프레임 absTransformS 위임. 셀 absRect 등 절대 좌표의 변환에 소비 |
| `isDocument` | `false` | 셀 식별 |
| `gridCalculator` | `GridCalculatorEngine \| null` | 셀 단일 컬럼 그리드 계산기 |
| `overlayElements` | `[]` | 셀은 오버레이 없음 |
| `childFrameEngines` | `FrameEngine[]` | 셀 내부 프레임 엔진 |
| `frameEngine` | `FrameEngine \| null` | 셀 내부 프레임 엔진 getter/setter. setter는 reparent 수행 (기존 부모에서 제거 후 셀로 이동). `_dirty = true` |
| `appendChildFrameEngine(frame)` | `(frame: FrameEngine): void` | 프레임 엔진을 셀 자식으로 추가. 기존 frameEngine이 있으면 교체. reparent 수행 |
| `parentAbsRect` | setter | `TableEngine.layout()`에서 상위 프레임의 절대 rect를 주입 |
| `setCellMetrics` | `(x, y, width, height, cellLabel, labels): void` | 셀 메트릭 설정 |
| `x`, `y`, `width`, `height` | `number` | 셀 좌표/크기 |
| `cellLabel` | `string` | 셀 라벨 (예: `"A1"`). `TableEngine.layout()`에서 산출 |
| `labels` | `string[]` | 셀이 커버하는 모든 라벨. span 셀의 경우 복수 |
| `extractData` | `TableCellData` | 엔진 현재 상태에서 조립한 셀 데이터. 기본값 적용 (`colspan ?? 1`, `rowspan ?? 1`, `borderWidth ?? 0`, `borderStyle ?? 'solid'`, `padding ?? 0`). `children`은 `frameEngine.extractData`에서 조립 |
| `findFrameEngineById` | `(id): FrameEngine \| undefined` | 셀 내부 프레임 엔진 ID 검색 |
| `findEngineById` | `(id): FrameEngine \| TextFrameEngine \| ImageEngine \| TableEngine \| undefined` | 셀 내부 프레임에서 재귀 검색 |
| `cellData` | `TableCellData \| undefined` | 원본 셀 데이터. getter + setter. setter: `_dirty = true` |
| `colspan` | `number` | 셀 colspan. getter + setter. setter: `_dirty = true` |
| `rowspan` | `number` | 셀 rowspan. getter + setter. setter: `_dirty = true` |
| `cellPaddingTop/Right/Bottom/Left` | `number` | 셀 패딩. getter + setter. setter: `_dirty = true` |
| `cellBackgroundColor` | `string \| undefined` | 셀 배경색. getter + setter. setter: `_dirty = true` |
| `cellBackgroundOpacity` | `number \| undefined` | 셀 배경 투명도. getter + setter. setter: `_dirty = true` |
| `dirty` | `boolean` | 커밋되지 않은 변경 여부 |

셀의 `gridCalculator`는 `columns: 1`인 단일 컬럼 그리드이며, `TableEngine.layout()`에서 셀 메트릭 계산 후 생성된다. 이를 통해 셀 내부 FrameEngine은 `FrameEngineParent.gridCalculator`를 통해 좌표를 계산한다. `parentAbsRect`가 주입되면 `absRect`는 페이지 기준 절대 좌표를 반환하므로, 셀 내부 프레임의 `FrameEngine.absRect`도 누적된 페이지 절대 좌표가 된다.

#### `TableRowEngine`

| 멤버 | 타입 | 설명 |
|------|------|------|
| `setRowMetrics` | `(y, height, _contentWidth, rowIndex, rowLabel, id?): void` | 행 메트릭 설정. `id`는 TR 요소의 ID |
| `y`, `height`, `rowIndex` | `number` | 행 좌표/높이/인덱스 |
| `id` | `string \| undefined` | 행 ID. `extractData`에서 `originalRow?.id` 대신 사용 |
| `rowLabel` | `string` | 행 라벨 (예: `"A"`). `TableEngine.layout()`에서 산출 |
| `cellEngines` | `TableCellEngine[]` | 셀 엔진 getter/setter |

`TableEngine.layout()`은 그리드 해석 후 각 행의 `rowLabel`을 산출하고, 각 셀에 `cellLabel`과 병합(span) 시 커버하는 전체 `labels`를 계산한다.

---

### 2.7 `FontLoaderEngineImpl`

Node.js 호환 폰트 로더. `FontFace`/`fetch` 없이 동작.

#### 팩토리

```ts
static create(): FontLoaderEngineImpl
```

#### 퍼블릭 게터

| 게터 | 타입 | 설명 |
|------|------|------|
| `ready` | `boolean` | 초기화 완료 여부 |

#### 퍼블릭 메서드

| 메서드 | 시그니처 | 설명 |
|--------|----------|------|
| `init` | `(fonts: Font[]): Promise<void>` | 폰트 배열로 초기화 |
| `getParsedFont` | `(fontName?: string): ParsedFont \| null` | opentype.js 파싱 폰트 |
| `getFontFamily` | `(fontName?: string): string` | FontFace.family (없으면 첫 폰트) |

#### 내부 메커니즘

- `opentype.js` 동적 `import("opentype.js")` 로드
- `base64Data` 있는 폰트만 파싱, `ttfFilename`-only 폰트 스킵
- `atob()`로 base64 디코딩 → `opentype.parse(bytes.buffer)`
- `getParsedFont()` 첫 폰트 폴백
- `getFontFamily()` ready 아닐 시 throw

---

### 2.8 `ColorRegistryEngineImpl`

Node.js 호환 색상 레지스트리. `fetch` 없이 동작.

#### 팩토리

```ts
static create(): ColorRegistryEngineImpl
```

#### 퍼블릭 게터

| 게터 | 타입 | 설명 |
|------|------|------|
| `ready` | `boolean` | 초기화 완료 여부 |

#### 퍼블릭 메서드

| 메서드 | 시그니처 | 설명 |
|--------|----------|------|
| `init` | `(colorSet: CMYKColorSet): void` | CMYK 색상 세트로 초기화 |
| `getCSSColor` | `(name: string): string` | `#RRGGBB` 헥스 반환 |
| `getOpacityHex` | `(opacity: number): string` | 불투명도 헥스 |
| `get` | `(name: string): CMYKColor` | CMYK 색상 객체 반환 (`{ c, m, y, k }`) |

#### 내부 메커니즘

- `_colorSet` / `_defaultColor` 저장
- `init()` 기본 색상 `{ c:0, m:0, y:0, k:255 }`
- `_cmykToRgb()`: CMYK [0,1] 클램프 후 변환
- `_rgbHex()`: 대문자 `#RRGGBB`
- ready 아닐 시 throw

---

### 2.9 순수 오버랩 함수 (`overlap-engine.ts`)

| 함수 | 시그니처 | 설명 |
|------|----------|------|
| `checkTextWrapMm` | `(a: AbsRect, b: AbsRect): boolean` | AABB 교차 판정 |
| `computeTextWrapSizeMm` | `(lineRectMm: MmRect, overlay: TextWrapInput): TextWrapResult` | 오버랩 크기 계산 |
| `mergeTextWrapParts` | `(parts: TextWrapParts[]): TextWrapParts[]` | 인접 오버랩 파트 머지 |

`TextWrapInput` = `{ absRect, textWrapMode, textWrapOffset?, image?, contentType }`

### 2.9a 행간 높이 순수 함수 (`line-height.ts`)

| 함수 | 시그니처 | 설명 |
|------|----------|------|
| `computeLineHeightMm` | `(lineGap: number, mode: LineGapMode, maxFontSizeMm: number): number` | `ParagraphStyle.lineGapMode`별 lineHeight 단일 소스. `'ratio'` → `maxFontSizeMm × lineGap`, `'fixed'` → `lineGap`, `'fixed-min'` → `max(lineGap, maxFontSizeMm)` |
| `resolveLineGap` | `(paragraphStyle: { lineGap?, lineGapMode? }): number` | 모드별 lineGap 기본값 보정 단일 소스. 주입/상속값이 있으면 항상 그 값, 생략 시 `'ratio'` → `DEFAULT_LINE_GAP`(1.25), `'fixed'`/`'fixed-min'` → `DEFAULT_LINE_GAP_FIXED`(6mm) |

소비처: `computeLineHeightMm` — `TextFrameEngine._initLayoutMetrics`/`_createLineWithParts`/`_computePerLineHeights`/`_confirmLineHeight`, `GridCalculatorEngine._calcColumnGridCoords`, `PageEngine._documentContainerMetrics`. `'ratio'` 분기는 기존 `maxFontSizeMm × lineGap` 공식과 byte-identical. `resolveLineGap` — `TextFrameEngine.effectiveParagraphStyle`(병합 후 보정), `GridCalculatorEngine.lineGap` getter, `PageEngine._documentContainerMetrics`.

---

### 2.9b 문서 전용 계약 (`document-engine.ts` — D-7)

| 심볼 | 종류 | 설명 |
|------|------|------|
| `DocumentEngineParent` | 인터페이스 | 문서 엔진의 실제 표면 계약 (`absRect`/`relayoutThreads`/`ensureCommitted`). FrameEngineParent 스텁 격리 — 문서는 페이지의 부모가 아니므로 페이지 트리 엔진의 parent는 PageEngine이며, 문서를 FrameEngineParent로 기대하는 호출부는 존재하지 않는다. 스텁(`childFrameEngines`[]/`appendChildFrameEngine` no-op/`findFrameEngineById` undefined)은 제거됐고 `gridCalculator`는 불변 빈 싱글턴(`_EMPTY_GRID`)으로 교체 |
| `DocumentEngine.relayoutThreads` | 메서드 | story writeback + 체인 재배치 (스레드 조정 단일 소스 — RULES §1.10). `force=true`는 지오메트리 변경(리사이즈·패딩) 시 story 참조 불변으로 발동하는 변경 감지·범위-증명 스킵을 우회한다 |
| `DocumentEngine.ensureThreadtextFramesFresh` | 메서드 | 범위-증명 스킵 프레임의 DOM 동기 (A-6 — 참조는 step-1에서 신선화됨) |

---

### 2.10 공유 타입 (`types.ts`)

| 타입 | 정의 |
|------|------|
| `AbsRect` | `{ absLeft, absTop, absWidth, absHeight }` |
| `MmRect` | `{ left, right, top, bottom, width, height }` |
| `GridRect` | `{ x1, y1, x2, y2 }` |
| `TextWrapDirection` | `"NONE" \| "COVERS" \| "PART"` |
| `TextWrapResult` | `{ direction, parts: TextWrapParts[] }` |
| `TextWrapInput` | `{ absRect, textWrapMode, textWrapOffset?, image?, contentType }` |
| `ImageEngineRef` | `{ rgbaData, textWrapMode, textWrapOffset?, opaqueRowBitmap?, displayRect? }` |
| `FrameContentType` | `"image" \| "text-frame" \| "table" \| null` |
| `FontLoaderEngine` | 인터페이스 |
| `ParsedFont` | 인터페이스 |
| `ColorRegistryEngine` | 인터페이스 |
| `EngineResources` | `{ ppm, fontLoader, colorRegistry }` |
| `RgbaData` | `{ data: Uint8Array; width: number; height: number }` |
| `CursorPlacement` | `{ sourceOffset: number; atEndOfChar: boolean }` — 커서 배치 정보. 엔진에서 원본 정의, `@/edit` 계층이 소비 |

---

## 3. 엔진 트리 구축

`PageEngine.layout()` 하나로 `PageData`에서 전체 엔진 트리를 자동 구축한다. DOM 요소 없이 연산 가능.

```
PageEngine (root, owns ppm + resources)
  ├─ GridCalculatorEngine (isFrame: false)
  └─ FrameEngine[] (top-level frames)
       ├─ GridCalculatorEngine (isFrame: true, columns sliced from parent for static)
       ├─ FrameEngine[] (nested frames, recursive)
       ├─ TextFrameEngine (for textFrame/text content)
       │    └─ overlayEngines: FrameEngine[] (sibling frames with higher z-index)
       ├─ ImageEngine (for image content)
       │    └─ rgbaData injected by browser element or pngjs
       └─ TableEngine (for table content)
            └─ TableRowEngine[]
     └─ TableCellEngine[] (implements FrameEngineParent)
                       ├─ GridCalculatorEngine (columns: 1)
                       └─ FrameEngine (cell content, recursive)
```

### 좌표 전파

- 모든 좌표 게터(`absLeft`, `absTop`, `absWidth`, `absHeight`)는 부모 엔진 참조를 통해 live 누적 좌표 계산
- `FrameEngine.parent` setter로 reparent/flip 후 부모 교체 가능
- `PageEngine.absRect` = `{ 0, 0, width, height }`

### 리소스 전파

- `EngineResources = { ppm, fontLoader, colorRegistry }`
- `PageEngine.resources`로 하위 엔진에 전파
- `TextFrameEngine`은 `TextFrameEngineData.resources`로 수신
- `FrameEngine.printPostData`는 문서 엔진까지 올라가 `_colorRegistry` 접근

### printPostData 단일화 (mm)

- 엔진 트리(`PageEngine.printPostData`)가 단일 소스. 모든 rect/char 좌표는 **mm 단위**.
- `printPostData`는 엔진 전용 API로, DOM에서 호출하지 않는다.
- ppm 곱셈은 외부 후처리 시스템이 수행한다. 엔진은 mm만 다룬다.
- **숨김 프레임 가드**: `FrameEngine.printPostData` 상단에서 `visible === false`면 빈 배열을 반환한다. `PageEngine`은 동일 조건을 방어적으로 한 번 더 확인하고, `DocumentEngine.crossPagePrintSnippets`는 숨김 걸침 프레임의 스니펫 자체를 생략한다. pdf-gen 후처리는 무변경 (엔진이 단일 소스).

---

## 4. 브라우저 어댑터

브라우저 환경에서 `LayoutPageElement`는 싱글톤 `FontLoader`/`ColorRegistry`를 엔진 인터페이스에 맞게 변환하는 어댑터를 사용한다. 이 어댑터들은 `page.element.ts` 내부에 private으로 정의되어 외부로 노출되지 않는다.

### `FontLoaderSingletonAdapter implements FontLoaderEngine`

- `constructor(fl: FontLoader)`
- `get ready(): boolean`
- `async init(fonts: Font[]): Promise<void>`
- `getParsedFont(fontName?): ParsedFont | null`
- `getFontFamily(fontName?): string`

### `ColorRegistrySingletonAdapter implements ColorRegistryEngine`

- `constructor(cr: ColorRegistry)`
- `get ready(): boolean`
- `init(colorSet: CMYKColorSet): void`
- `get(name: string): CMYKColor`
- `getCSSColor(name: string): string`
- `getOpacityHex(opacity: number): string`

---

## 5. 엔진과 Custom Element 연동

각 Custom Element는 대응하는 엔진 인스턴스를 소유하고 `engine` 게터로 노출한다.

| Element | Engine | 엔진 생성 시점 |
|---------|--------|---------------|
| `LayoutPageElement` | `PageEngine` | `_layoutStructure()` |
| `LayoutFrameElement` | `FrameEngine` + `GridCalculatorEngine` | `_layoutStructure()` / `_updateEngine()` |
| `LayoutTextFrameElement` | `TextFrameEngine` | `_layoutStructure()` |
| `LayoutImageElement` | `ImageEngine` | `_updateEngine()` |
| `LayoutTableElement` | `TableEngine` | `_updateEngine()` |
| `LayoutTableCellElement` | `TableCellEngine` + `GridCalculatorEngine` | `table.element.ts` 엔진 구축 시 |
| `LayoutColumnElement` | (없음) | 부모 `TextFrameEngine` 위임 |
| `LayoutGuideColumnElement` | (없음) | `GridRect` 타입만 사용 |

### 엔진 접근 패턴

- **Document builds the engine tree**: `LayoutPageElement._layoutStructure()`는 `PageEngine.layout(this.items.map(e => e._rawData()))`를 호출하여 자식 프레임 데이터에서 전체 엔진 트리를 구축. `engine.data` setter는 자신의 속성만 설정 (children 제외), `layout()` 파라미터로 자식 데이터 전달.
- **Frame attaches to tree engine**: `LayoutFrameElement._layoutStructure()`는 부모 엔진(`PageEngine`/`FrameEngine`/`TableCellEngine.frameEngine`)에서 `findFrameEngineById(this.id)`로 미리 구축된 `FrameEngine`을 찾아 연결. `id`가 없거나 트리에 없는 경우(`appendChildData`로 새로 추가된 경우)에만 새 `FrameEngine`을 생성하고 부모 `childEngines`에 등록.
- **Reuse in place**: 좌표/크기/role/zIndex 등의 setter가 실행되면 `LayoutFrameElement`는 `FrameEngine.data`를 갱신하여 같은 엔진 인스턴스를 재사용. `_updateEngine()`은 새 엔진을 만들지 않고 기존 엔진의 `data`/`parent`만 갱신.
- **Parent 구축**: `frame.element.ts._findParentEngine()`이 부모 요소에서 `PageEngine`/`FrameEngine`/`TableCellEngine` 추출. 테이블 셀 내부 프레임는 `TableCellEngine` 자체를 부모 엔진으로 받으며, `TableCellEngine.findFrameEngineById(id)`가 셀의 `frameEngine` 자체를 반환한다 (FrameEngine.findFrameEngineById는 자식만 검색하므로 셀 내부 프레임를 찾지 못함).
- **Overlay wiring**: `text-frame.element.ts`가 `overlayElements` 프레임의 `FrameEngine`을 수집해 `TextFrameEngineData.overlayEngines`로 전달
- **RGBA injection**: `image.element.ts._feedRgbaToEngine()`가 원본 이미지 픽셀을 임시 canvas에서 추출하여 `ImageEngine.rgbaData`에 주입. canvas 렌더링 결과가 아닌 원본 픽셀을 주입한다.
- **object-fit**: 엔진의 `ImageEngine.displayRect`가 단일 소스. `cover`/`contain`/`fill`은 입력 `x/y/width/height`를 무시하고 자동 계산, `none`은 입력값을 그대로 사용. `image.element.ts._drawImage()`가 `displayRect` 결과로 canvas에 표시만 수행 (DOM은 `computeObjectFit`을 직접 호출하지 않음).

### `engine` 게터 (퍼블릭 API)

모든 주요 요소에 `engine` 게터가 추가되었다:

```ts
LayoutPageElement.engine: PageEngine | undefined
LayoutFrameElement.engine: FrameEngine | undefined
LayoutTextFrameElement.engine: TextFrameEngine | undefined
LayoutImageElement.engine: ImageEngine | undefined
LayoutTableElement.engine: TableEngine | undefined
LayoutTableCellElement.engine: TableCellEngine | undefined
```

> **참고**: `model` 게터는 하위 호환용으로 유지되며, `GridCalculatorEngine` (document/frame/td) 또는 `TextFrameEngine` (textFrame)을 반환한다.

---

## 6. Node.js 사용 예시

```ts
import { PageEngine, FontLoaderEngineImpl, ColorRegistryEngineImpl } from 'layout-element';
import { readFileSync } from 'fs';

// 1. 리소스 초기화
const fontLoader = FontLoaderEngineImpl.create();
const fontBase64 = readFileSync('Myoungjo.ttf').toString('base64');
await fontLoader.init([{ family: 'Myoungjo', weight: 400, style: 'normal', base64Data: fontBase64 }]);

const colorRegistry = ColorRegistryEngineImpl.create();
colorRegistry.init({ black: { c: 0, m: 0, y: 0, k: 255 } });

// 2. 문서 엔진 생성 (ppm 생략 가능 — 엔진 연산은 mm 단위)
const pageData = { width: 257, height: 370, columns: 6, gap: 3, paragraphStyle: { lineGap: 1.2 }, textStyle: { fontSize: 4, fontFamily: 'Myoungjo' }, children: [...] };
const engine = PageEngine.create(
  pageData,
  fontLoader,
  colorRegistry,
  // ppm 생략 — Node.js에서 불필요
);

// 3. 이미지 디코더 사전 로드 (ESM / tsx ESM 환경에서 필수)
//    CommonJS 환경에서는 생략 가능 (globalThis.require로 동기 로드)
await engine.prepareImageDecoder();

// 4. 레이아웃 계산 (childrenData 주입 + layout 호출 → 전체 엔진 트리 구축 + base64 이미지 rgbaData 자동 주입)
engine.childrenData = pageData.children ?? [];
engine.layout();
const grid = engine.gridCalculator;
console.log(grid.columnCoords);  // mm 단위 컬럼 좌표
console.log(grid.lineHeight);    // 4.8

// 5. printPostData (mm 단위). 후처리 시스템용 데이터 export
console.log(engine.printPostData);
```

### base64 이미지 textWrapMode: 'contour' 자동 처리

`ImageData.url`에 base64 data URI를 전달하면, `layout()` 호출 시
`ImageEngine.rgbaData`가 자동 주입된다. 별도로 `imageEngine.rgbaData = ...`를
호출할 필요가 없다.

```ts
const docData = {
  // ...
  children: [{
    type: 'frame',
    // ...
    children: {
      type: 'image',
      url: 'data:image/png;base64,iVBORw0KGgo...',  // base64 data URI
      dpi: 72,
      textWrapMode: 'contour',  // ← rgbaData 자동 주입으로 path 모드 정상 동작
    }
  }]
};

await engine.prepareImageDecoder();  // ESM 환경 필수
engine.childrenData = docData.children ?? [];
engine.layout();  // ImageEngine.rgbaData 자동 주입됨
```

---

## 7. 검증

```bash
npm run verify:engine   # Node.js 호환성 테스트 (25개 assertion)
npm run build           # IIFE + React ESM + Engine ESM 빌드
```

### 엔진 번들

- `dist/layout-element-engine.mjs` (ESM): 엔진 진입점 `src/engine/index.ts`.
- **`opentype.js`는 external**: 엔진 번들에서 제외되어 사용자가 peer dependency로 설치.
  번들 크기 393KB → 74KB (81% 감소), 브라우저 의존 API 5건 → 0건.
- **`pngjs`, `module`도 external**: Node.js 환경에서만 사용.
- **`getOpenType()` 지연 로드 공유**: `font-loader-engine.ts`가 export하는 지연 로더를
  `resource/font-loader.ts`(브라우저)도 재사용한다. opentype.js 정적 import는 금지 —
  정적+동적 이중 포함이 생겨 번들러 경고(INEFFECTIVE_DYNAMIC_IMPORT)가 재발하고
  첫 파싱까지 로드 지연 이득이 소멸한다.
- engine 빌드의 `rolldownOptions.output.codeSplitting: false`: 단일 파일 출력
  (`inlineDynamicImports` deprecated 대체 — Vite 8).

### Node.js 요구사항

- **Node.js >= 16**: `font-loader-engine.ts`가 `atob()` 전역을 사용 (Node.js 16+ 전역 제공).
- `package.json`의 `engines.node` 필드에 명시.

### `verify:engine` 테스트 항목 (7개, 25개 assertion)

| # | 테스트 | Assertion 수 |
|---|--------|-------------|
| 1 | `GridCalculatorEngine` | 8 |
| 2 | `ImageEngine` with synthetic RGBA | 2 |
| 3 | `computeTextWrapSizeMm` pure function | 2 |
| 4 | `checkTextWrapMm` | 2 |
| 5 | `FontLoaderEngineImpl` | 3 |
| 6 | `ColorRegistryEngineImpl` | 4 |
| 7 | No DOM globals leaked | 4 |

---

## 8. 엔진보내기 (`src/index.ts`)

vanilla 진입점에서 명시적 engine보내기:

**값**:
`GridCalculatorEngine`, `ImageEngine`, `checkTextWrapMm`, `computeTextWrapSizeMm`, `engineMergeTextWrapParts` (alias), `FrameEngine`, `TableEngine`, `TableRowEngine`, `TableCellEngine`, `TextFrameEngine`, `PageEngine`, `FontLoaderEngineImpl`, `ColorRegistryEngineImpl`, `computeObjectFit`, `computeLineHeightMm`, `prepareImageDecoder`, `decodeBase64ImageToRgba`, `decodeBase64ImageToRgbaSync`, `isNodeJs`, `parseDataUri`

**타입**:
`GridRect`, `AbsRect`, `EngineMmRect` (alias), `TextWrapDirection`, `TextWrapResult`, `TextWrapInput`, `ImageEngineRef`, `FrameContentType`, `FontLoaderEngine`, `ParsedFont`, `ColorRegistryEngine`, `EngineResources`, `GridCalculatorEngineOptions`, `ImageEngineData`, `ImageLayoutResult`, `FrameLayoutResult`, `TableLayoutResult`, `TextFrameLayoutResult`, `PageLayoutResult`, `LayoutResult`, `EngineCursorPlacement` (alias), `RgbaData`, `ObjectFitRect`, `ObjectFitInput`

> `MmRect`과 `CursorPlacement`은 `@/core`/`@/utils` 및 `@/edit`에 동일 이름이 있어 alias 처리됨.
>
> **`CursorPlacement` 원본 정의 위치**: `src/engine/types.ts` (엔진 계층).
> `@/edit/text-edit-coordinate-mapper.ts`는 `@/engine/types`에서 `import type`하여 재export.
> 엔진이 `@/edit` 계층에 타입 의존성을 갖지 않도록 분리됨.

---

## 9. 디렉토리 구조

```
src/engine/
  types.ts                    # 공유 타입 (AbsRect, MmRect, TextWrapResult, EngineResources, CursorPlacement, FlipLayoutOptions, FrameMetricsById, createDirtyError, createNoParentError, removeFrameDataFromChildren 등)
  line-height.ts              # 행간 모드 lineHeight 순수 계산 (computeLineHeightMm)
  grid-calculator-engine.ts   # 컬럼 그리드 계산 (ppm 옵셔널)
  image-engine.ts             # 이미지 오버랩 (RGBA 데이터 기반, object-fit displayRect 계산)
  image-decoder.ts            # Node.js base64 → RGBA 디코딩 (pngjs, module.createRequire)
  object-fit-engine.ts        # object-fit 순수 계산 (cover/contain/fill/none)
  overlap-engine.ts           # 순수 오버랩 판정 함수
  frame-engine.ts               # 프레임 좌표/오버랩 요소 계산 + flipLayout
  table-engine.ts             # 테이블 그리드 해석 + TableCellEngine (FrameEngineParent 구현)
  text-frame-engine.ts         # 텍스트 래핑 + 엔진 쿼리 API + printPostData (mm) + flipLayout
  paragraph-text-utils.ts     # 순수 헬퍼 (strip 범위/인라인 스타일 동등성/trailing 공백/firstNonEmpty)
  lru-engine.ts               # LRU 캐시 컨테이너 (_LRU)
  paragraph-hanging.ts        # 걸침표(행말/행두) 패스 모듈 함수 (HangPassContext 주입)
  paragraph-print.ts          # printPostData 빌더 모듈 함수 (mm 좌표 단일 소스)
  paragraph-hash.ts           # 참조 단위 캐시 WeakMap + 해시 키 구성 본체 (digest/prefix)
  paragraph-overlap.ts        # 오버랩 회피 서브모듈 (자유 영역/판정 캐시/오버랩 해시 키)
  page-engine.ts          # 문서 루트 (ppm/리소스 관리, 트리 자동 구축, base64 이미지 자동 디코딩, flipLayout, _collectFrameMetrics)
  font-loader-engine.ts       # opentype.js 전용 (FontFace 없음, atob 전역 사용 — Node.js 16+ 필요, module.createRequire 지원)
  color-registry-engine.ts    # CMYK→RGB 변환 + get() (fetch 없음)
  index.ts                    # 진입점
```

---

## 10. 상수 (엔진이 사용하는 기본값)

`src/constants/defaults.ts`:

| 상수 | 값 | 설명 |
|------|----|------|
| `DEFAULT_BORDER_STYLE` | `'solid'` | 기본 보더 스타일 |
| `DEFAULT_FONT_SIZE` | `4` | 기본 폰트 크기 (mm) |
| `DEFAULT_LINE_GAP` | `1.25` | 기본 라인 갭 |
| `DEFAULT_LINE_GAP_MODE` | `'ratio'` | 기본 행간 모드 (기존 동작 byte-identical) |
| `DEFAULT_LINE_GAP_FIXED` | `6` | fixed/fixed-min 모드에서 lineGap 생략 시 기본 행 높이 (mm) |
| `DEFAULT_IMAGE_DPI` | `72` | 기본 이미지 DPI |
| `DEFAULT_SPACE_RATIO` | `0.5` | 기본 스페이스 비율 |
| `DEFAULT_LETTER_SPACING` | `-0.1` | 기본 자간 |
| `DEFAULT_WIDTH_RATIO` | `1` | 기본 장평 |
| `DEFAULT_TEXT_ALIGN` | `'justify'` | 기본 정렬 |
| `DEFAULT_VERTICAL_ALIGN` | `'top'` | 기본 수직 정렬 |
| `Z_INDEX_ROLE_AD` | `91000` | 광고 역할 z-index |
| `Z_INDEX_ROLE_HEADER` | `91001` | 헤더 역할 z-index |

---

## 11. 엔진 우선 원칙 (Engine-First Principle)

`layout-element`의 핵심 아키텍처 규칙이다. 엔진 트리가 모든 레이아웃 계산의 유일한 진실 공급원이며, DOM 요소는 그 결과를 표시하고 WYSIWYG 편집에 사용할 뿐이다.

- 엔진 트리(`PageEngine` → `FrameEngine` → `TextFrameEngine` / `ImageEngine` / `TableEngine`)가 모든 레이아웃 계산의 단일 진실 공급원이다.
- DOM 요소는 엔진 결과를 표시와 WYSIWYG 편집을 위해 소비한다.
- DOM 요소는 절대 엔진 트리를 만들거나 수정하지 않는다.
- 편집이 발생하면 편집된 콘텐츠를 `PageData` / `FrameData`로 직렬화하고, 엔진이 이를 다시 처리한 뒤 결과를 DOM에 전파한다.
- DOM 요소는 `engine.childEngines`를 DOM 자식으로부터 수동으로 채우는 등 엔진 트리를 우회해서는 안 된다.
- **테이블 셀 내부 column/gap 보정은 엔진이 수행**: `TextFrameEngine.data` setter가 `parentFrame.parent`가 `TableCellEngine`인지 확인하고, 맞으면 `parentFrame.gridCalculator`의 `columnWidth`/`gaps`로 column/gap을 보정한다. DOM은 보정을 수행하지 않으며, 엔진에 `parentFrame`를 전달하기만 한다.
- 구체적인 구현 규칙은 `RULES.md` 섹션 3을 참조한다.

---

## 12. 개별 프로퍼티 Setter (Dirty Flag + 지연 렌더링)

### 개요

모든 엔진 클래스는 개별 프로퍼티 setter를 제공한다. 개별 setter는 **즉시 렌더링/재계산을 수행하지 않고** `_dirty` 플래그만 `true`로 설정한다. `layout()`(또는 `layoutText()`) 호출 시점에 모든 dirty 변경이 원자적으로 반영된 후 `_dirty`가 `false`로 해제된다.

이 패턴은 InDesign Server의 lazy evaluation 모델과 동일하며, 부분 상태 렌더링, 트리 전파 폭발, 캐시 무효화 분산 문제를 회피한다.

### 동작 규칙

1. **개별 setter / `data` setter**: `_data` 갱신 + `_dirty = true`. 렌더링/재계산 비용 0.
2. **`layout()` / `layoutText()` / `setCellMetrics()`**: 커밋 — 트리 재구축 후 `_dirty = false`.
3. **`extractData` / `printPostData`**: `_dirty === true` 시 `createDirtyError()` 예외 발생.
4. **`dirty` getter**: 현재 dirty 상태 조회 (디버깅/검증용).

> **주의**: `data` setter도 `_dirty = true`를 설정합니다. `data` setter 호출 후에도 `layout()`을 명시적으로 호출해야 `extractData`/`printPostData` 조회가 가능합니다. 이 규칙은 `data` 통째 교체와 개별 setter 모두에 동일하게 적용되어, 부분 상태 렌더링 위험을 원천 차단합니다.

### 사용 패턴

```ts
// Headless (pdf-gen) — data + childrenData setter 경로
engine.data = newPageData;            // dirty = true (페이지 자체 속성)
engine.childrenData = pageData.children; // dirty = true (자식 프레임 데이터)
engine.layout();                           // 커밋 — dirty = false, 트리 구축 + 계산
engine.printPostData;                      // ✅ 정상

// Headless — 개별 setter 경로
engine.left = 100;                         // dirty = true
engine.width = 50;                         // dirty = true
engine.layout(ctx, ...);                   // 커밋 — dirty = false
engine.printPostData;                      // ✅ 정상

// 잘못된 패턴 (예외 발생)
engine.data = newPageData;             // dirty = true
engine.printPostData;                      // ❌ throw: "PageEngine has pending..."

engine.childrenData = children;            // dirty = true
engine.printPostData;                      // ❌ throw: "PageEngine has pending..."
```

### 엔진별 개별 setter 목록

| 엔진 | 개별 setter | 커밋 메서드 |
|------|------------|-----------|
| `PageEngine` | `width`, `height`, `paddingTop/Right/Bottom/Left`, `columns`, `gap`, `paragraphStyle`, `textStyle`, `childrenData` | `layout()` |
| `FrameEngine` | `left`, `top`, `width`, `height`, `position`, `zIndex`, `role`, `paddingTop/Right/Bottom/Left`, `borderTop/Right/Bottom/LeftWidth`, `borderStyle`, `borderColor`, `backgroundColor`, `backgroundOpacity`, `priority`, `lock`, `visible`, `contentUid`, `childrenData` | `layout()` |
| `TextFrameEngine` | `textContent`, `paragraphStyle`, `textStyle`, `column`, `gap` | `layoutText()` |
| `ImageEngine` | `x`, `y`, `width`, `height` (`'none'` 모드 입력값), `dpi`, `url`, `textWrapMode`, `textWrapOffset`, `objectFit`, `originalWidth`, `originalHeight`, `zIndex`, `rgbaData`, `contentAbsRect` | `layout()` |
| `TableEngine` | `colWidths`, `borders`, `childrenData` | `layout()` |
| `TableCellEngine` | `cellData`, `colspan`, `rowspan`, `cellPaddingTop/Right/Bottom/Left`, `cellBackgroundColor`, `cellBackgroundOpacity` | `setCellMetrics()` |

### `createDirtyError(engineName)`

`src/engine/types.ts`에서 export하는 헬퍼 함수. dirty 상태에서 `extractData`/`printPostData` 조회 시 발생시킬 에러를 생성한다. `Error` 서브클래스 `DirtyPendingError`(`name === 'DirtyPendingError'`)를 반환하므로, 소비자는 메시지 문자열 파싱 대신 `e instanceof Error && e.name === 'DirtyPendingError'`로 판별할 수 있다.

```ts
import { createDirtyError, DirtyPendingError } from "./types";
// createDirtyError('FrameEngine') → DirtyPendingError("FrameEngine has pending changes from individual setters. ...")
```

### `PageEngine.ensureCommitted()`

모든 엔진의 개별 setter pending 변경을 커밋하는 **명시적 스냅샷 경계** API. `extractData` / `printPostData`는 순수 읽기(자가 치유 없음)로 유지되므로, 일관 스냅샷이 필요한 소비자(저장/내보내기/print 후처리)는 데이터를 읽기 **전에** 이 메서드를 호출한다.

- 자기(`PageEngine`) dirty 시 `layout()`, 이후 하위 트리를 재귀 순회하며 타입별 커밋 수행: Frame/Image → `layout()`, Table → `layout()` + `buildCellFrameEngines()`.
- **단락 커밋 제외**: `hasPendingChanges`가 true인 단락은 **커밋하지 않고 건너뛴다** — 편집 파이프라인(rAF 디바운스, 커밋 → 이벤트 발행 순서 계약)이 소유 중이므로 `caretHint` 소비와 커밋 순서를 침범하지 않기 위함이다. 편집 중 단락의 스냅샷이 필요하면 `textFrame.flushRender()`를 먼저 호출할 것.
- **테이블 하강**: `TableEngine` 커밋 후 `rowEngines → cellEngines → frameEngine`으로 재귀 하강해 셀 내부(셀 프레임 → 이미지)의 pending 변경까지 커밋한다 — `TableEngine.layout()`은 셀 내부 커밋을 다루지 않기 때문이다 (D-1, `_refreshTextFrameOverlays`와 동일한 순회 구조). 셀 하강에서도 단락은 동일하게 건너뛴다.
- dirty가 없으면 O(1)로 즉시 반환한다.

```ts
// 저장/내보내기 직전 일관 스냅샷 확보
documentEngine.ensureCommitted();
const post = documentEngine.printPostData;
```

### `createNoParentError(engineName, attachMethod)`

`src/engine/types.ts`에서 export하는 헬퍼 함수. 고아 엔진(`createOrphan`으로 생성)에서 부모 연결 없이 `layout()` 호출 시 발생시킬 에러를 생성한다.

```ts
import { createNoParentError } from "./types";
// createNoParentError('FrameEngine', 'appendChildFrameEngine') → Error("FrameEngine has no parent. Call appendChildFrameEngine() to attach to a parent before layout().")
```

### 고아 엔진 생성 (Orphan Engine)

`createOrphan` 팩토리로 부모 없이 엔진을 생성한 후, `appendChildFrameEngine()` / `appendChildContentEngine()`으로 부모에 연결하는 패턴. DOM의 `createElement` → `appendChild` 흐름과 동일하다.

```ts
// 고아 생성 → 부모 연결 → 커밋
const frame = FrameEngine.createOrphan(frameData);
documentEngine.appendChildFrameEngine(frame);  // 부모 연결, dirty = true
documentEngine.layout();                   // 커밋 — 좌표 계산

// 부모 없이 layout() 호출 (예외 발생)
const frame = FrameEngine.createOrphan(frameData);
frame.layout(ctx, ...);  // ❌ throw: "FrameEngine has no parent. Call appendChildFrameEngine()..."
```

### 설계 근거

- **원자성**: `data` setter(전체 교체)와 개별 setter 모두 dirty만 표시 — `layout()` 호출 시점에 모든 프로퍼티가 동시 반영된 상태에서 계산. 부분 상태 렌더링 위험 원천 차단.
- **전파 제어**: `layout()`이 트리 전체를 1회에 재구축 — 개별 즉시 렌더링의 N회 전파 회피.
- **캐시 일관성**: `layout()` 진입 시 `resetIncrementalState` 단일 호출 — 무효화 분산 회피.
- **DOM 분업 유지**: DOM 개별 세터(`frame.left = 50`) → `scheduleRender` → `layout()` 자동 트리거. Headless는 `layout()` 명시적 호출.
- **`data` setter 동일 취급**: `data` 통째 교체 후에도 `layout()` 명시 호출 필요 — 개별 setter와 동일한 커밋 경로를 가져 일관성 확보.

### 잔존 주의점 (Headless 환경)

Headless(`pdf-gen` 등)에서는 `layout()` 명시적 호출이 필요하다. DOM 환경과 달리 자동 `layout()` 트리거가 없으므로, `layout()` 누락 시 `printPostData` 조회에서 예외 발생. 이 예외는 부분 갱신된 데이터가 인쇄 후처리로 전파되는 것을 차단하는 안전망이다.

---

## 13. 프레임 회전 기하 (Frame Rotation — 엔진 계약)

> **통합 기록**: 본 섹션은 구 독립 설계 문서 `FRAME_ROTATION.md`(2026-09-17 구현 · 2026-11-09 편집 v2 통합 · 2026-11-10 b안 확정)를 2026-11-11 흡수 통합한 것이다. 구현 단계·리뷰·결함 보완 이력은 `FRAME_HISTORY.md` 참조. 편집 인터랙션 계약(리사이즈·이동·마키·앵커 보정)은 `EDITING_LAYOUT.md` § 9, 걸침 프레임과의 결합은 § 14에 있다.

### 13.0 요구사항 (고정)

| # | 요구 |
|---|---|
| R1 | 프레임 회전은 `FrameData.rotation`만 (문단/테이블 개별 회전 불가). **이미지 콘텐츠 개별 회전은 독립 메커니즘(`ImageData.rotation`)이며 § 25에서 다룬다** |
| R2 | 회전 원점 = 프레임 border-box 중심 |
| R3 | 자식은 부모 중심 둘레 **공전** + 자전. 유효 각도 = 체인 합(Σθ) |
| R4 | 오버랩 평가는 회전된 모양 기준 (쿼드) |
| R5 | `printPostData`는 모든 하위 요소에 대해 ① 회전 적용 후 지면 절대 좌표 + ② 유효 누적 각도를 계산 |
| R6 | `rotation=0`일 때 기존 동작과 **byte-identical** — 전체 기존 verify 계열이 회귀 관문 |

### 13.1 좌표 공간 — S / P / T

- **S (skeleton space)**: 기존 병진 체인이 만드는 지면 절대 공간. **엔진 내부 계산(래핑·그리드·오버랩 간격·absRect·라인 rect)은 회전이 있든 없든 전부 S에서 수행한다.** 기존 `absLeft/absTop/absRect/contentAbsRect` 코드는 회전과 무관하다(회전은 표시 파라미터 — 편집 v2 RC-6).
- **P (true page)**: 회전이 실제 적용된 최종 화면/출력 공간.
- **T (absTransform)**: S→P를 사상하는 2×3 아핀 행렬 `{a,b,c,d,e,f}` (`x′ = a·x + c·y + e`, `y′ = b·x + d·y + f`). 회전+병진만 허용(스케일/전단 금지 — 역변환 가능성 보장).
- **불변식**: "S의 어떤 점 p의 P 좌표 = T·p". 엔진 내부는 S, 경계 API만 T를 적용한다.

### 13.2 변환 체인

**재귀 공식** — 앵커는 부모 로컬 `relLeft/relTop`이어야 한다(지면 절대 `absLeft/absTop`을 앵커로 쓰면 조상 병진이 이중 적용된다):

```
T_frame = T_parent ∘ Translate(relLeft, relTop) ∘ Translate(W/2, H/2) ∘ R(θ) ∘ Translate(-W/2, -H/2)
T_page  = identity (페이지는 회전하지 않는다 — R1)
```

- `FrameEngine.absTransform`의 **입력은 자기 프레임 로컬 좌표**(자기 absRect 원점 기준). `absTransform(0,0)` = 프레임 원점의 P 좌표. 중첩 검증 표본: A(100,100) 100×100 θ=90°, 자식 B rel(10,10) 20×20 θ=0 → B 중심 **(180,120)** (`verify-rotation-transform.mjs` 반례 포함).
- **승격 계약**: 지면 절대 좌표(absRect·char rect·displayRect 등)를 소비하는 모든 경계 API는 `absTransformS = absTransform ∘ Translate(−absLeft, −absTop)` 게터를 소비한다. 프레임-로컬 `absTransform`을 절대 좌표에 직접 적용하면 조상 병진이 이중 적용된다.
- **θ=0 수렴**: 부모가 병진만이면 `T_frame ≡ Translate(absLeft, absTop)` — 구조적 byte-identity(R6).
- 회전 중심 = border-box 중심 `(W/2, H/2)`(프레임 로컬). content는 자전 안에서 상대 위치를 유지하며 공전한다.

**소비자 전파 계약** (각 엔진이 받는 변환 — 양변 프레임 일치 필수):

| 엔진 | 수신 변환 | 비고 |
|---|---|---|
| `FrameEngine` | `absTransform`(프레임-로컬) / `absTransformS`(절대 소비자용 승격 뷰) | 양쪽 캐시. `rotation` setter → `_generation++`로 무효화 |
| `TextFrameEngine` | 소유 프레임의 `absTransformS` (`TextFrameEngineData.absTransform` 주입) | char rect 등 지면 절대 좌표에 직접 적용 |
| `ImageEngine` | 소유 프레임의 `absTransformS` | contentAbsRect/displayRect는 S 공간 좌표 |
| `TableEngine`/`TableCellEngine` | `TableCellEngine.absTransform` = 소유 프레임 absTransformS ∘ Translate(cellRect.origin) — **셀 프레임 정렬 위임** | 셀 내부 rel 좌표는 셀 absRect 원점 기준이므로 직접 위임하면 셀 오프셋만큼 어긋난다 |
| `PageEngine` | identity | — |

**유효 각도 (Σθ)**: 유효 각도는 체인 각도의 합이지만 위치는 항상 **풀 행렬**로 계산한다("Σθ 자기중심 회전 + 위치" 근사 금지 — 중첩 회전의 합성은 원격 중심 회전이라 근사로 재구성할 수 없다). 판정용 각도는 합성 행렬의 `atan2(b, a)`로 산출(부동소수 누적 드리프트 방지). 단위는 **도(degree)**, **CSS 관례 — 양의 각도 = 화면 기준 시계 방향**(`rotate(θdeg)`와 동일), 정규화 범위 `[-180, 180)`.

**180° 경계 (fast-path 게이트)**: `inverseRotateDelta`/`isTranslationOnly`의 병진 전용 술어(`|b|,|c| ≤ ε`)는 θ=180°에서도 참이지만(cos π = −1) 180°의 선형부는 `−I`이므로 항등으로 오판하면 이동/리사이즈 방향이 반전되고 `printPostData`에서 회전이 누락된다(화면 회전·인쇄 미회전 비정합). fast-path는 **반드시 `a > 0`을 함께 확인**한다(180° 정규화는 수행하지 않는다). 검증: `verify-rotation-edit-v2.mjs` V2-19 · 변이 M-6.

### 13.3 printPostData 계약

회전 체인에 회전이 하나라도 있으면 각 엔트리는:

```
rect.x/y = T · (로컬 (0,0))     — 변환 적용된 최종 원점
rect.w/h = 로컬 크기             — 회전은 크기를 바꾸지 않는다
rotation = 유효 각도 (도)
재구성 공식: p_page = (x, y) + R(θ) · p_local   — 외부 PDF 후처리의 cm/Tm 회전 행렬에 직접 대응
```

- **omit-when-zero**: `Σθ === 0`이면 `rotation` 필드를 생략한다(§ 13.6). `?? 0` 기본값 패턴을 쓰면 모든 엔트리에 `rotation: 0`이 주입되어 print 패리티 스냅샷·`extractData` 라운드트립 byte-identity가 깨진다.
- char/이미지/테이블 경계: char rect 원점에 `T_para` 적용(문단 엔트리의 유효 각도 상속), 이미지 rect에 `T_frame`, 테이블 `borderEdges`/`diagonals` 끝점에 `T_table` 적용.
- **항목 정합**: 프레임 항목은 `isTranslationOnly` 게이트, 문단 항목은 `effectiveRotationDeg` 게이트로 rotation 필드를 결정한다 — 한쪽만 적용하면 프레임 rect만 미회전으로 emit되는 항목 간 비정합이 된다(V2-19 표본 10a: 프레임+문단 양쪽 ±180 ≥ 2건 단언).
- z-order: `printPostData`는 zIndex 오름차순 — 회전은 z-order를 바꾸지 않으며, 회전된 형제 간 겹침도 기존 zIndex 순서가 권위를 가진다.

### 13.4 오버랩 평가 (회전된 모양 기준 — R4)

문단 내부 수학(라인 밴드·x-구간 파트·래핑)은 S 공간에서 전혀 바뀌지 않는다. 회전 오버레이는 오버레이 모양을 **문단 작업 프레임으로 역변환한 볼록 쿼드(quad)**로 판정한다:

```
rel = T_para⁻¹ ∘ T_overlayS        (양변 모두 S-abs 프레임이어야 한다 — 한쪽만 프레임-로컬이면 상대 판정이 무의미해진다)
overlay_shape_in_para_frame = rel · overlay_absRect → 볼록 사각형
```

- 라인 밴드 ∩ 볼록 쿼드 → 볼록성에 의해 단일 x-구간. 쿼드 정점의 밴드 내 y 판정 + 에지-밴드 교차로 O(1) 산출(Sutherland-Hodgman 불필요).
- **fast-path — byte-identity의 실질 보증**: 상대 변환이 병진 전용(`|b|,|c| ≈ 0 ∧ a≈d≈1`)이면 기존 간격/픽셀 수학 경로를 그대로 탄다. 회전 0 문서 전체 + 같은 회전 체인의 형제(동일 조상 회전)가 이 조건을 만족한다. 상대 각도 ≈0 → 기존 경로, ≠0 → 쿼드 폴백.
- `textWrapOffset` 패딩은 이미지 로컬에서 확장한 뒤 변환한다(패딩 방향은 이미지와 함께 회전). 상대 회전 존재 시 쿼드 폴백은 패딩 없는 보수 판정(허용 등급).
- **페어 선택 AABB는 변환된 쿼드의 AABB** — 스켈레톤 absRect AABB는 회전 시 과소 포함(회피 누락 false negative). 쿼드 4코너 기반 AABB는 과대 포함만 유발(안전).
- **오버랩 해시**(`_computeLayoutInputHash`/`_computePrefixHash`): 오버레이 키에 완전한 **상대 아핀**(또는 변환된 쿼드 코너)을 반영한다 — "각도만"으로는 같은 각도+다른 중심을 구분하지 못한다. identity일 때 기존 키와 동일 값(내부 값이므로 외부 출력 불변 → 기존 verify 유지).
- **캐시/무효화**: 자기 프레임 회전 변경은 `_layoutCache`를 **유효 유지**(스켈레톤 기하 불변)하고 `_generation++` + host transform 갱신 + 해당 프레임을 overlayElements에 포함하는 문단만 재렌더한다. 자기 자손은 재렌더 불필요(조상 CSS transform은 시각 전용). 오버레이 형제의 회전은 absRect/배열 참조가 불변이므로 상대 아핀 해시 항으로 stale 간격을 방지한다.

### 13.5 DOM 표시

- 프레임 host에 `style.transform = rotate(θdeg)` + `transform-origin: center` — 자식(문단/컬럼/라인/커서/selection/textarea/canvas)은 전부 로컬 좌표라 **표시는 공짜 회전**. ppm 측정(100mm div)은 회전 무영향. `[rotated]` 속성은 관찰점으로 유지된다.
- **`style.transform` 단일 소유자 — `applyHostTransform()`** (`src/utils/host-transform.ts`): reparent 드래그의 임시 `translate(...)`가 회전을 지우는 충돌을 봉쇄한다. translate+rotate 합성은 이 헬퍼 경로만 쓴다. rotation 인자를 생략하면 요소의 현재 회전을 유지한다 — 생략을 0으로 취급하면 단순 클릭 재선택의 mouseup 정리가 회전 transform을 소거한다(각도 프로퍼티는 잔존하는 비정합 — `verify-rotation-edit.mjs` [7] 단언).

### 13.6 데이터 직렬화 (omit-when-zero)

| 위치 | 규칙 |
|---|---|
| `FrameData.rotation` | `undefined` = 회전 없음(기본). **0을 저장하지 않는다** — 주입 시 0이면 필드 소거 |
| `extractData` | `?? 0` 패턴 금지 — 회전 0이면 필드 생략 (round-trip byte-identity) |
| printPostData 엔트리 | `Σθ === 0` → `rotation` 생략 + rect는 기존 절대 원점(구 계약 byte-identical) |
| 오버랩 해시 키 | 상대 아핀 항은 identity일 때 기존 키와 동일 문자열 |
| 소비 규약 | 회전 판정은 항상 `(rotation ?? 0)` **소비 시점** 규약만 사용 |

### 13.7 포함 클램프 (회전 AABB)

회전 프레임의 **회전 AABB**(`rotatedAabbOf()`)가 부모/페이지를 벗어나는 정책: 회전 AABB 기반 클램프를 적용한다. 비클램프 시 (a) page-mount footprint 측정(`getBoundingClientRect / scale` 분수 px) 오동작, (b) 가상화 히스테리시스 붕괴, (c) 인쇄 블리드가 발생한다. static 높이 클램프(`maxTop = floor((editableTextHeight − fontSize)/lineHeight) − height + 1` 등)는 스켈레톤 그대로 — **회전은 클램프 이후 시각 효과로만 작용한다**(RULES.md § 1.8 원칙 유지). 편집 경로의 클램프 상세(오버행/2 확장·앵커 보정과의 결합)는 `EDITING_LAYOUT.md` § 9.

### 13.8 검증

| 스크립트 | 항목 | 커버 |
|---|---|---|
| `verify-rotation-transform.mjs` | 44 | 재귀 공식·중첩 반례·θ=0 항등·셀 프레임 정렬 |
| `verify-rotation-print.mjs` | 29 | 재구성 공식 물리적 동치·omit-when-zero |
| `verify-rotation-overlap.mjs` | 46 | 상대 아핀 해시·쿼드 스캔라인·엔진 end-to-end |
| `verify-rotation-edit.mjs` | 25 | 클릭 수렴·가드 v2 전환 단언·reset 회전 유지 계약 |
| `verify-rotation-edit-v2.mjs` | 45 | 편집 v2 전체(역회전·앵커 보정·클램프·커서·180°) |
| `verify-cross-page-rotation.mjs` | 20 | 회전 걸침 descriptor 기하 (§ 14.4) |
| `verify-rotation-reparent.mjs` | 5 | 회전 프레임 reparent |

- 기존 회귀 코퍼스의 피처는 **회전시키지 않는다**(byte-identity 관문). 회전 케이스는 위 신규 스크립트로 분리한다.
- `verify-visual-render.mjs`는 rect 기반이므로 회전 피처 추가 금지(AABB 오판) — 회전의 진실은 쿼드 기반 스크립트로만 검증한다.

---

## 14. 다중 면 걸침 프레임 (Cross-Page Span — 엔진 계약)

> **통합 기록**: 본 섹션은 구 독립 설계 문서 `CROSS_PAGE_FRAME.md`(rev 3~7 · 2026-11-08 R0~R4 구현 완료 · 2026-11-09 rev 7 연속 공간 전환 · 2026-11-10 b안 회전 단일화)를 2026-11-11 흡수 통합한 것이다. 실패 분석·결함 보완 이력(B-1~B-44)은 `FRAME_HISTORY.md` 참조. 편집 인터랙션(4경로 전환·프리뷰·콘텐츠 실시간 재래핑)은 `EDITING_LAYOUT.md` § 13, insert 드래그는 `EDITING_INSERT.md`, 성능 예산은 `PERFORMANCE.md` § 13에 있다.

### 14.0 6대 계약 (C-1 ~ C-6 — 위반 시 구현 중단)

| # | 계약 | 내용 |
|---|---|---|
| **C-1** | **기하 단일 소스** | 편집 기하(면 소속·행 판정·스냅·인코딩)는 `SpanGeometryService`(§ 14.3, mm 순수 함수)가 유일 소스. `getBoundingClientRect()` 기반 면/행 판정 금지 |
| **C-2** | **콘텐츠 무지** | 텍스트/이미지/표 콘텐츠 엔진 내부에 걸침 코드 0 — 분기·필드·가변 API 전부 금지. 콘텐츠는 부모 프레임의 해석 기하를 기존 채널(`contentAbsRect`, `column`/`gap`, `inheritStyle`)로 빌드 시점에 1회 소비한다 |
| **C-3** | **제스처 무변이** | 제스처(rAF) 중 금지: 선언 데이터·descriptor 변이, `DocumentEngine.layout()` 호출, 호스트 `scaleX/scaleY`. 허용: 인라인 박스 기하 프리뷰, `TransientOverlay` 주입+`renderForDrag`, **단일 스팬 콘텐츠 재래핑**(§ 14.7·`EDITING_LAYOUT.md` § 13). 커밋(mouseup) 시 `documentElement.layout()` 정확히 1회 |
| **C-4** | **상태 총화** | 걸침 해석+레지스트리+foreign overlay 주입은 `hadSpans \|\| hasSpans`(sticky)일 때 매 문서 레이아웃마다 실행 — presence-gate 금지. 쌍 열거는 토폴로지 버전(§ 14.8) 변경 시만 |
| **C-5** | **WYSIWYP** | 프리뷰는 **커밋될 FrameData를 인코더로 산출하고 그것을 해석기에 통과시켜 렌더한 결과**만 보여준다. 프리뷰와 커밋이 다른 계산 경로를 갖는 것 자체를 금지 |
| **C-6** | **검증은 fidelity** | 출구 기준은 descriptor 필드값이 아니라 기하 동등(프리뷰≡커밋)·콘텐츠 동등(같은 폭 일반 vs 걸침)·성능 수치·기존 코퍼스 회귀 |

### 14.1 용어 · 좌표계

| 용어 | 정의 |
|---|---|
| **면(page)** | 스프레드 슬롯의 한 페이지. `pageNumber` 미지정(auto)이면 저장 번호 없이 문서 배열 순서에서 `resolvePageEffectiveNumbers`가 유효 번호를 해석한다. explicit 번호는 공백을 허용한다 |
| **소유 면 A** | 걸침 프레임 데이터가 사는 면. 축정렬 스팬에서 항상 최좌측(정규화 보장) |
| **걸친 면 D₁..Dₙ** | 소유 면 우측으로 프레임이 걸치는 면들. `destCount = n` |
| **거터 Fᵢ** | 인접 슬롯 폴드 i의 접합부. rev 7 연속 공간에서는 콘텐츠 기하에 **주입되지 않는다**(인쇄 물리 경계 클립이 유일한 면 분리 지점 — § 14.9) |
| **소유-로컬 mm** | 소유 면 좌상단 원점. 기존 페이지 절대 좌표와 동일 |
| **행-로컬 mm** | 행의 슬롯 0 좌상단 원점(`colStarts[pos]`). 면 j 로컬 `x′ = x − leftMm(j)`. **편집 서비스의 기본 좌표계** |
| **뷰 거터(view gutter)** | pages 출력 모드에서 편집 화면의 인접 면 사이 시각 간격(`pairGutterMm` = 좌 bleedRight + 우 bleedLeft). **뷰 좌표계에만 존재** — 물리(데이터·인코더·인쇄)는 무갭 유지 |
| **렌더 사각형** | 소유-로컬에서 프레임이 실제 페인트되는 사각형(회전 프레임은 선언 사각형 + 회전) |

**행·슬롯 배치 공식** (`LayoutDocumentElement._layoutPageOrder`와 100% 일치 — `verify-row-table.mjs`가 드리프트를 단언):

- `spread = Math.max(1, docMeta.spread || 1)`, `docWidth = docMeta.width`, `lead = spread − 1` — 좌/우 슬롯 단일 소스는 페이지 번호 홀짝이다(§30 `pageSpreadRowOf`, 인디자인 대조: 1페이지=첫 행 우측 끝).
- 유효 `pageNumber`(`resolvePageEffectiveNumbers` — auto는 배열 순서 커서, explicit은 그 값)에 대해 `slot = (pageNumber − 1) + (spread − 1)`, `row = floor(slot / spread)`, `pos = slot % spread` — `pageSpreadRowOf(pageNumber, spread)`와 동일. `docMeta.slotMode === 'positional'`이면 배열 인덱스가 위치를 정한다(`positionalRowOf`, §30).
- 슬롯 컬럼 폭(pitch) = 해당 슬롯 면 폭 `Math.max(docWidth, page.width || docWidth)`(빈 슬롯이면 `docWidth`).
- `leftMm(page) = colStarts[pos] = Σ pitch(c < pos)` — **물리 행-로컬 좌측(무갭)**. 같은 행 면 i, j (j ≥ i) 사이 오프셋 `offset(i→j) = leftMm(j) − leftMm(i)` — 홀짝 recto 시작의 0행 빈 슬롯에서도 DOM `page.style.left` 차이와 오차 0.
- **뷰/물리 분리**: `_layoutPageOrder`의 DOM `colStarts`는 pages 모드에서 인접 면 사이에 bleed 거터를 더해 **뷰** 좌표가 되고, `buildRowTable`의 `leftMm`은 무갭 **물리**다. 변환은 `buildRowGutters`(행별 `RowGutters`)·`viewXToPhysicalX`·`physicalXToViewX`·`pageViewLeftMm`이 담당하며, 편집 브리지(px↔mm)와 편집기 스팬 렌더(`resolveCrossPage(gutters?)`, `DocumentEngine.viewGutterEnabled` — DOM 호스트만 `true`)만 뷰를 소비한다. 저장 데이터·인코더·`crossPagePrintSnippets`·`pdf-gen`은 무갭 물리 유지.
- **선행 빈 행 비소비**: 첫 행(`lastRow === -1`)은 `skipped = 0`으로 계산한다 — `skipped = lastRow === -1 ? 0 : row - (lastRow + 1)`. 따라서 `pageNumber`가 1보다 큰 단일 면(예: 3면 → `pageNumber: 3`)도 선행 갭만큼 아래로 밀리지 않고 문서 상단(top 0)에 놓인다. `pageNumber`가 없는 문서는 `rowOfSlot(1) = 0`이라 기존 배치가 변하지 않는다. (구현: `LayoutDocumentElement._layoutPageOrder` — JSDoc과 코드의 단일 계약.)

### 14.2 데이터 모델 — descriptor(선언형) + 레지스트리(파생)

**descriptor** (`FrameData.crossPage` — `CrossPageDescriptor`):

```ts
type CrossPageDescriptor = {
  direction: 'next';        // 항상 'next' (소유 면 = 최좌측 정규화)
  destCount: number;        // 걸친 면 수 n ≥ 1
  destWidth?: number;       // [static] 끝 면에서 차지할 단 수
  destWidthMm?: number;     // [absolute] 끝 면 content 좌측에서의 mm 폭
};
```

- 적용 대상: **면 직속 프레임만**(중첩 프레임 descriptor는 소거 D5). position별 필드: static → `destWidth`, absolute → `destWidthMm`(반대쪽 필드는 무시+warn).
- **회전 프레임의 descriptor는 보존·해석된다(b안 — 2026-11-10 확정)**: 회전은 표시 파라미터(§ 13)이고 descriptor는 S-공간 선언이므로 회전과 무관하다. 과거의 "회전 자동 걸침(SAT)" 모델과 D3 descriptor 소거는 **폐기**됐다 — 회전 걸침의 생성·해석·소거 어디에도 회전이 개입하지 않는다.
- **round-trip 계약**: descriptor는 `_data`에 선언형으로만 존재(`FrameEngine.extractData`의 spread가 보존). 파생 값(스팬 렌더 폭·그리드)은 `extractData`가 절대 반환하지 않는다. undo/redo·앱 `normalizeDocumentData`(spread 기반)는 descriptor를 자연 보존한다.
- 인코더/스팬 전환은 저장 `zIndex`를 **변형하지 않는다** — 렌더 z는 `renderZIndex`가 소유한다(§ 14.8).

**파생 레지스트리** (`PageEngine.crossPageInbound` — 저장 금지, 매 레이아웃 소거 후 재생성):

```ts
type CrossPageInboundEntry = {
  frameId: string;
  ownerPageNumber: number;
  zIndex: number;                  // renderZIndex (선언 z + 1)
  rotationDeg?: number;           // 회전 표시 전달 (§ 13)
  contentType: 'text-frame' | 'image' | 'table' | null;
  textWrapMode: 'contour' | 'bounding-box' | 'none';
  renderRectLocal: MmRect;         // 이 면 로컬 mm (음수 x 허용)
  renderRectOwner: MmRect;         // 소유-로컬 원본 (인쇄·재인코딩 기준)
  sourceFrameEngine: FrameEngine;
};
```

**피처 플래그**: `crossPageSpan`(`DocumentEngine`/`LayoutDocumentElement`, 기본 OFF). OFF 시 `_resolveCrossPage` 즉시 반환 — 0비용·비걸침 문서 byte-identical. `apps/pdf-gen`은 `extractPostData`에서 플래그를 ON 한다(descriptor 없는 문서 no-op).

### 14.3 SpanGeometryService (`src/engine/cross-page-geometry.ts`)

편집 기하의 **유일 소스**(C-1). 전 함수가 순수·mm 기반·Node 테스트 가능. 컨트롤러는 화면 좌표(px)를 진입 시 1회만 행-로컬 mm로 변환하고 이후 모든 판정은 서비스가 수행한다.

- `buildRowTable(docMeta, pages)` → `Map<pageNumber, RowPageEntry>` — 행 구성·면 좌표(mm)의 유일 소스. **입력 소스 주의**: `DocumentEngine`은 생성 시 `_data.children`을 분리하고 `adoptPageEngines`로 페이지를 보유하므로 `buildRowTable(this._data, this._pageEngines.map(pe => pe.data))`로 호출한다.
- `rowPagesOf(table, ownerPageNumber)` → 같은 행 면들(pos 오름차순). `pageAtRowX(rowPages, xMm)` → 닫힌 구간 `[leftMm, leftMm + widthMm]` 판정, **경계 x는 좌측 면 소속**(폴드 정확히 끝나면 일반 프레임). mm 공간은 정확하므로 px tolerance 불필요.
- **4경로 인코더** — 입출력 계약 통일(입력 = 행-로컬 mm 사각형(정규화됨) + 기존 FrameData, 출력 = `{ ownerPageNumber, frameData }`에 descriptor 포함/소거 반영):
  - `encodeSpanInsert(rowPages, dragRectRowMm, position)` — `null` = 단일 면 드래그 → 기존 일반 insert 경로.
  - `encodeSpanResizeRight / encodeSpanResizeLeft` — 끝점이 소유 면 내로 들어오면 descriptor 소거(명시적 전환), 다른 면이면 `destCount`/`destWidth`(또는 `destWidthMm`) 갱신. 좌측은 **소유 면 변경**(재부모+재인코딩): 새 좌단이 다른 면이면 새 소유 그리드로 left/top 재스냅하고 구 스팬 우측 종점을 보존한다. **비걸침→걸침 전환 시** descriptor가 없으므로 끝 면 폭을 기존 우측 끝점(단 수/mm)에서 유도한다(기본값 1 폭수 축소 방지).
  - `encodeSpanDrop / encodeSpanCollapse` — 드롭 사각형이 같은 행 2+ 면과 실질 교차(교차 폭 > 1mm) → 스팬 배치(소유 = 최좌측 교차 면), 1면 내 완전 포함 → 단일 면 배치(이때만 descriptor 소거). **단수 보존 시맨틱**: static 드롭/수렴은 렌더 mm 폭이 아니라 **선언 총단수**(소유 잔여 + 체인 면 단수, 비걸침이면 `width`)를 직접 이전한다 — 단 너비가 다른 이기종 그리드에서 mm 폭은 단수의 충실한 캐리어가 아니다. absolute는 선언 mm 폭을 가감 없이 통과한다(거터 포함이 데이터 모델 자체).
  - `encodeSpanFromProperty(frameData, destCount, destWidth?, destWidthMm?)` — 속성 UI의 0→N 생성 / N→0 소거 / 수치 변경.
- **스냅 규칙**(position별 — 프리뷰·커밋 공통): static 좌측 = 소유 면 그리드 **단 경계**, 우측 = 끝 면 **단 우측 경계**, 상/하 = 소유 면 **라인 스냅**(최소 1라인). absolute는 자유 mm(최소 1라인 상당). 방향 정규화(`left = min(sx,ex)`)는 서비스에서 1회 — 상방향/좌방향 드래그 부정합 원천 봉쇄.
- **WYSIWYP(C-5)**: insert·resize·move 프리뷰는 인코더 출력 `FrameData`를 `resolveCrossPage`에 통과해 얻은 렌더 사각형으로만 그린다. 프리뷰 요소와 커밋 결과가 다른 계산 경로를 갖는 코드는 리뷰에서 즉시 거부한다.

### 14.4 해석기 (`resolveCrossPage` — `src/engine/cross-page-span.ts`)

```ts
resolveCrossPage(docMeta, pages, ownerPageIndex, frameData, isTopLevelOnPage = true, gutters?: RowGutters): CrossPageResolution | null
// CrossPageResolution = { pageNumbers, pageIndices, offsets, renderRect, spanWidthMm,
//                          totalColumns?, ownerPageNumber, ownerPageIndex }
```

- **`gutters?` (선택)**: `buildRowGutters` 산출물. 전달하면 `spanWidthMm`·`offsets`가 소유 면 ↔ 종착 면 누적 거터 차이를 더해 **뷰** 기준이 된다(걸침면 단 경계 정렬·foreign overlay 정합). 생략(기본 `undefined`)이면 무갭 물리 — `pdf-gen`·Node 인쇄 경로는 항상 생략한다.

- **축정렬 기하**(descriptor 경로): static `startLocalMm = G₀.columnCoords[left].x1`(coords는 패딩 포함 좌표 — 이중 가산 금지), `endLocalMm = Gₙ.columnCoords[destWidth − 1].x2`, `spanWidthMm = (Eₙ.leftMm − E₀.leftMm) + endLocalMm − startLocalMm`. 수직 `topMm = coords[left].y1 + top·lineHeight`, `heightMm = height·lineHeight − (lineHeight − baselineHeight)`(RULES.md § 1.8 — 마지막 라인 lineGap 제외). absolute `startLocalMm = relLeft 규약`(프레임 자체 `paddingLeft + left` — 페이지 그리드 패딩과 이중 가산 금지), 끝 면 폭 `destWidthMm` 클램프 `[1, editableWidth]`.
- **연속 균등 단 (rev 7)**: 스팬 프레임의 내부 그리드는 렌더 사각형을 **하나의 연속 사각형**로 취급한다 — 면 경계 거터·면별 단폭은 콘텐츠 기하에서 완전히 제거된다(C-2 기하 레벨). `FrameEngine._spanGridOptions(span)`이 그리드 구성의 단일 소스다:
  - **static**: `columns: totalColumns`(number) + `gap: 소유 면 그리드 gaps[0] ?? 0` — number 컬럼 경로가 `(spanWidth − 패딩 − Σgap)`을 N균등분(일반 프레임의 균등 단과 동일 구성). 거터 무주입, 이동 시 gap 불변, 단 폭 변화는 전단 균등(ΔW/N) → **방향성 쏠림이 구조적으로 불가능**.
  - **absolute**: `columns: [spanWidthMm]`, `gap: []` — 1단 전폭(다단은 textFrame 자체 `column` 선언이 소유).
  - **커스텀 단 보호**: `column: 1` 제목 프레임(draw-title)이나 사용자 지정 단(`typeof column === 'number'`)은 해석 `editableWidth` 위에서 해당 단 수를 유지한다(6단으로 강제 쪼개짐 방지).
- **소거 규칙** — 해당 시 `delete frameData.crossPage` + logger.warn 후 일반 단일 면 프레임으로 폴백 렌더·인쇄(데이터 거부 아님): **D1** `destCount < 1` 또는 소유 면 우측 같은 행에 destCount개 면 부족(행 초과) · **D2** 슬롯 `pos`가 1씩 연속 증가하지 않음 · **D4** static `left < 0 \|\| left ≥ G₀.columnCount` · **D5** 면 직속 프레임이 아님(`!isTopLevelOnPage`).
- **회전 프레임**: descriptor 기반으로 비회전과 **동일하게** 해석한다 — 회전은 `rotationDeg`(레지스트리)·print 스니펫·호스트 `rotate(θ)`로 표시에만 전달된다.

### 14.5 문서 레이아웃 파이프라인 (`_resolveCrossPage`)

매 문서 레이아웃의 실행 순서(피처 플래그 ON일 때):

```
DocumentElement.layout() ① _layoutStructure → dirty 면만 page.layout() → ①b _layoutPageOrder → adoptPageEngines
DocumentEngine.layout() = _ensureAutoThreads() → [② _resolveCrossPage — _layoutThreads 직전 삽입] → _layoutThreads()
  ② a. buildRowTable         b. descriptor 검증(§ 14.4 소거 규칙)
     d. 각 PageEngine.crossPageInbound 소거 후 재생성
     e. 소유 FrameEngine.applyCrossPageSpan(override | null) (§ 14.7)
     f. _buildForeignOverlays 쌍 계산 + PageEngine.setForeignOverlays 주입(§ 14.8)
        → 관여 면 refreshOverlaysAfterCrossPage + _syncSpanForeignOverlays(§ 14.8)
  ③ _layoutThreads — stories만 배분한다. 비-스레드 프레임은 ②-e의 명시적 재래핑이 담당
DocumentElement.layout() ④ _syncCrossPageDomState:
     a. 관여 면 containment 토글(§ 14.6)   b. 가상화 pin 갱신   c. 스팬 상태 변경 프레임 refreshCrossPageLayout
     d. foreignOverlays가 변경된 면(clean 면 포함)의 자식 textFrame scheduleRender
```

- 비걸침 문서(플래그 OFF 또는 sticky 무스팬)는 ②가 **0비용**이어야 한다(byte-identity).
- **T-트리거**: 걸침 영향 변경 직후 반드시 `documentElement.layout()` 동기 호출 — **T1** insert 생성 직후 · **T2** move/reparent·소유 면 변경 직후 · **T3** 좌/우 리사이즈 커밋 직후 · **T4** rotation 설정/변경 직후 · **T5** 속성 UI 변경 직후 · **T6** 면 추가/삭제/재배치 직후 · **T7** 관여 프레임 zIndex/role 변경 직후. undo 복원·앱 `element.data = applied` 재주입 경로도 문서 레이아웃을 돌린다(`verify-cross-page-fidelity` round-trip 게이트).
- **걸침 z 정합 루틴**: 걸침 descriptor **생성/확장**은 `EditManager.applyCrossPageSpan(frameIds, partial, options)`가 엔진에서 조립하고(`buildCrossPageTransitionDocument`), `placement:'front'`(기본)에서 `buildZOrderDocument(..., 'bring-to-front')`를 **같은 커밋에 흡수**한다. `normalizeSpanZ(frameId)`는 descriptor가 이미 커밋된 상태에서 z만 정합하는 저수준 진입점이다. 커밋이 문서 레이아웃을 돌려 T7 파생 상태(registry/foreign overlay/인쇄 스니펫)를 같은 트랜잭션에서 재계산한다. 걸침 **축소/해제**·문서 로드·undo 복원 경로는 z를 유지한다(`placement:'preserve'` 또는 미호출).

### 14.6 렌더링 — Option C

- **Option C**: 소유 면에서 넓게 **한 번만** 그린다. 투영(projection) 요소·히트 라우팅·커서 미러는 **존재하지 않는다**(구현 금지 — 1차 실패의 원인). 빈 프레임 placeholder 점선·히트/선택/리사이즈 핸들/커서/IME는 소유 면 실제 요소에서 동작한다.
- **containment 완화** `page.setSpanActive(active)`: 관여 면(소유+걸친 면 전부 — 레지스트리에 owner 포함)은 `contain = 'style'`, 비관여 면은 현행 `'layout paint style'` 유지(페인트 성능 보존). `page._applyStyle()`가 contain을 무조건 덮어쓰지 않도록 `_spanActive` 단일 소스로 계산한다.
- **오버플로 표시**: 걸침도 비걸침과 동일한 **호스트 boxShadow**(`text-frame.element.ts _applyStyle` 인라인 스타일)로 표시한다 — rev 7 연속 공간이 거터를 폐지했으므로 스팬 호스트 박스도 콘텐츠 전폭이고, 렌더 모드(DOM/canvas)·회전과 무관하다. "마지막 단 하단" 특수 분기는 composite 거터 모델의 잔재로 제거됐다.
- **가상화 pin**: 걸친 면이 마운트 대상이면 소유 면을 `PageMountManager` pin한다 — 소유 면 park 시 스팬이 통체로 증발하는 문제를 구조적으로 방지(`setCrossPageOwnersResolver`, `LayoutDocumentElement.setMountManager`). 소유 면은 보관 면제를 넘어 **마운트 대상에 합류**한다 — 이미 park된 소유 면도 관여 면이 마운트 대상인 동안 재마운트되며(소유 면의 그룹 폐포, fixpoint 수렴) 스팬이 표시 중 누락될 여지가 없다. 상세는 `PERFORMANCE.md` § 11·§ 13.
- 배치 전제 감사(A1~A8): A1 호스트 스태킹 컨텍스트 부재 · A2 줌 transform이 문서 레벨(공유 조상) · A3 `_root` 내 `position:fixed` 부재 · A4 contain 제거 무해성 · A5 벤치마크 전후 비교 · A6 의도치 않은 넘침 회귀 없음 · A7 행 내 페이지 상단 정렬 · A8 걸침 프레임 렌더 z ≥ 1.

### 14.7 콘텐츠 무지 구현 (C-2 — `applyCrossPageSpan`)

**`FrameEngine.applyCrossPageSpan(span: CrossPageSpanOverride | null, ctx?)`** — `DocumentEngine._resolveCrossPage`(커밋)와 `_applySpanContentPreview`(제스처 중 프리뷰)만 주입/소거한다:

- `CrossPageSpanOverride = { renderRect, spanWidthMm, spanHeightMm, totalColumns?, ownerPageIndex? }`. 이전 override와 동등하면 no-op. 변경 시 `_crossPageSpan` 갱신 + `_generation++` — 단, **`_dirty`는 세우지 않는다**(스냅숏 경계는 커밋이 소유).
- `absLeft/absTop/absWidth/absHeight/absRect/contentAbsRect`는 **해석값 반환**(스팬 활성 시 renderRect 기반, 아니면 선언 기반). `absTransform`은 스팬 시 병진 앵커를 `absLeft/absTop`(소유 면 로컬)로 삼는다(§ 14.8 논리 소유 면).
- **그리드 일원화**: `FrameEngine.gridCalculator`(`isFrame: true`, `frameEl._model`)를 `activeSpanGridOptions`로 **in-place 갱신**한다(참조 동일성 유지 — `_propagateInheritStyle`의 `parentWidth = _model.editableWidth`, `text-frame.element._layoutStructure`의 `parentModel.columnWidth/gaps` 조회가 모두 단일 소스로 정합). `GridCalculatorEngine`이 첫/끝 단 패딩을 자동 차감하여 불변식 **I-1**(`contentAbsRect.width == spanWidth − 좌우 패딩`)·**I-2**(`Σ columnWidths + Σ gaps == contentAbsRect.width`)가 항상 성립한다. DOM은 `refreshCrossPageLayout()`(커밋 후에만 호출 — 제스처 rAF 금지)이 같은 옵션을 소비한다.
- **자식 엔진 동기화**: TextFrame은 갱신된 GC의 `columnWidth/gaps`(또는 사용자 지정 단)로 구조 동기화. **ImageEngine은 재빌드 금지**(pdf-gen의 `rgbaData` 보존) — 기존 엔진의 `contentAbsRect`/`absTransform` 갱신 후 `layout()`만 호출. TableEngine은 `layout()` + `buildCellFrameEngines()` 재실행. 콘텐츠 엔진 파일 3종은 걸침 코드 0이어야 한다(C-2).
- **직렬화 가드(`_declaredTextGeometry`)**: 빌드 시 선언 단 의도(그리드 정렬이면 `undefined`, 사용자 지정이면 그 값)를 메모하고 `extractData`가 **항상**(스팬 상태 무관) 선언값으로 치환해 반환한다 — 구체화된 column 폭 배열이 이동 커밋 재주입으로 유입되어 그리드 정렬을 영구 소실하는 것을 구조적으로 차단한다. 인코더도 전환 시 자식 텍스트 `column: undefined, gap: undefined`로 초기화해 새 그리드를 깨끗하게 상속받게 한다.
- **단일 면 임시 오버라이드(`_transientSizeOverride` + `applyTransientSize()`)**: 비스팬 프레임의 **크기 전용** 임시 오버라이드 — 타 면 착지 드래그 중 목표 면 단 피치의 착지 폭을 콘텐츠·transient 오버랩에 실시간 전파한다. 위치(`absLeft/absTop`)·라우팅(`crossPageSpan` getter)·스팬 reverse는 선언값 유지, `_crossPageSpan`과 **상호 배타**(엔진이 강제 — `applyCrossPageSpan`이 상대를 소거), 커밋/ESC 전에 반드시 해제한다(printPostData가 `absRect`를 읽으므로). 회전 프레임에서 `absTransform`의 spin 중심은 **선언 크기**로 고정한다(착지 크기로 회전 중심이 어긋나 char 좌표·오버랩·print가 틀어지는 것 방지 — 병진 앵커 relLeft/relTop와 일관, 비활성 시 `absWidth === _declaredAbsWidth()`라 byte-identical).

### 14.8 오버랩 — 양방향 대칭 쌍 + 단일 게이트웨이

- **규칙(D-7)**: "모든 텍스트 프레임(및 표 셀·중첩 프레임 내부 텍스트)은 z가 자신보다 **엄격히 높은** 교차 프레임을 피해 흐른다 — 면 소속 무관. 동일 z 타이는 무회피." 정방향(소유 면 스팬 → 걸친 면 텍스트)·역방향(걸친 면 고-z 프레임 → 소유 면 스팬 텍스트)·스팬×스팬이 **하나의 대칭 공식**으로 해결된다: 교차 시 소스를 대상 면 로컬로 병진한 foreign 소스를 대상 면 `foreignOverlays`에 등록(`(P_a, U.id)` 중복 제거). 같은 소유 면 형제는 기존 intra-page `overlayElements`가 담당한다.
- **주입 단일 경로**: `FrameEngineParent.foreignOverlays`(선택 필드 1개 — PageEngine만 제공) → `FrameEngine.overlayElements` getter가 `[...siblingFramees, ...foreign]`로 병합한다. `instanceof PageEngine` 금지(순환 import — `isDocument` 덕타이핑 유지), `siblingGenSum`은 `childFrameEngines`만 합산, `parentOverlay` 분기(중첩 프레임 상위 전파)는 보존. 모든 소비자(Node `_refreshTextFrameOverlays`·DOM 구조/렌더·표 셀·중첩 프레임)가 로직 0줄로 자동 소비한다.
- **합성 소스 = `TransientOverlay` 캐스팅 선례**: `new TransientOverlay(sourceFrameEngine, translatedRect) as unknown as FrameEngine`(신규 타입 금지). 필수 위임 2건: `get zIndex()` → 소스의 **`renderZIndex`**(선언 z를 위임하면 승인된 쌍이 게이트에서 이중 탈락), `get childEngines()`(컨테이너 프레임 `contentType === null` 분기 크래시 방지). 회전 소스의 병진 AABB는 `rotatedAabbOf()`가 자동 정합한다.
- **필터 단일 루틴** (`src/engine/overlay-filter.ts`): `filterOverlayCandidates`가 3-게이트 — z 비교(`renderZIndex` 엄격 초과) · wrapMode(`getOverlayWrapMode`: image `?? 'contour'`, text-frame `?? 'bounding-box'`, 컨테이너는 자식 TextFrameEngine 위임, table `'bounding-box'` / `'none'` 제외) · 기하 교차(`rotatedAabbOf`) — 를 커밋 경로(`overlayElements`)와 드래그 경로 양쪽에 동일 적용한다. **오버랩 병합·갱신의 단일 소스는 `PageEngine.refreshTextFrameOverlay`**(내부 `computeOverlayForTextFrame`) — 엔진 일괄 갱신과 DOM 문단 `render()`가 같은 메서드를 호출하므로 z-게이트 누락·`absTransformS` 인자 누락이 구조적으로 재발하지 않는다.
- **토폴로지 캐시**: 쌍 시그니처 `{frameId, ownerPageIdx, pageIndices[], renderZIndex, textWrapMode}` + **프레임 AABB(`rotatedAabbOf`)** 를 키로 한다 — 기하 변화(이동)도 쌍 재열거를 유발하고(누락 방지), 타이핑 등 기하 불변 경로는 캐시 히트한다. sticky 클린업(D-20): 마지막 스팬 소거 시 이전 관여 면 전부에 빈 목록을 주입해 유령 회피를 봉쇄한다.
- **렌더 z 단일 규칙 (D-12)**: `renderZIndex = role('ad' 91000 / 'header' 91001) ?? (선언 z + 1)` — 단조 변환이라 오버랩 위/아래 판정이 선언 z 비교와 동일하면서 걸침 조건 분기가 소멸하고 배경(페이지 `:host` z=0) 위 배치가 보장된다. **페인트·회피·인쇄는 전부 `renderZIndex`만** 소비하고, 선언 `zIndex`(0~90000)는 사용자 순서(bring-to-front·reparent·role 복원·직렬화) 전용이다.
- **논리 소유 면(역방향)**: 소유 면 ≠ 물리 부모인 스팬(좌향 드래그로 소유 면이 전환된 제스처 중 상태)은 `CrossPageSpanOverride.ownerPageIndex` 기준으로 쌍을 재배정하고, `FrameEngine`에 `_spanForeignOverlays`(논리 소유 면 오버레이 목록)를 주입한다. **`CrossPageSpanOverride.renderRect`는 항상 소유 면 로컬** — 걸침 유지·단일 면 수렴 양 분기 공통(오버랩 판정 좌표계가 소유 면 전환과 무관하게 정합). `_spanForeignOverlays`는 드래그 경로(`refreshForeignOverlayPreview`)와 커밋 경로(`_resolveCrossPage`) 양쪽에서 `_syncSpanForeignOverlays`로 재동기화되며, forward(소유 면 == 물리 부모) 복귀 시 `clearSpanForeignOverlays()`로 즉시 소거한다(stale 역방향 좌표 누수 방지).
- **드래그 중 stale 위치 제외**: `draggedFrameIds` = transient 파생 + 커트롤러 등록(reparent transform 드래그 — 엔진 `_data` 좌표가 구 컨테이너 기준으로 stale)의 **합집합**. 형제/foreign 쌍 열거에서 제외하고, 커밋 레이아웃 전에 반드시 해제한다(커밋 프레임 오판정 방지). 스팬 프레임은 기하가 override로 라이브라 제외 대상이 아니다.
- **제스처 중 foreign 프리뷰**: `_applySpanContentPreview`(move/resize 공용)가 `applyCrossPageSpan` 직후 `DocumentEngine.refreshForeignOverlayPreview()`를 호출한다 — 전체 `layout()` 없이 행 테이블 + 쌍 재열거 + 관여 면 갱신만 수행해 타 면 이미지 회피가 드래그 중에도 실시간 적용된다(G-6: 제스처 중 `DocumentEngine.layout()` 0회 유지).
- **드래그 소비자 문맥 재스코프 (B-46)**: 크로스페이지 드래그 중 드래그 프레임 **자신**의 오버랩 판정은 물리 부모(A) 형제를 소비하면 안 되므로(소스 면 이미지가 phantom으로 잔류), `FrameEngine.setTransientConsumerOverlays`/`clearTransientConsumerOverlays`로 타깃(B) 형제를 소스(A) 로컬로 병진한 뷰(`TransientOverlay` 재사용)를 주입한다. `overlayElements`는 `isTransientConsumer` 분기로 물리 형제/foreign 대신 이 목록을 소비한다(스팬 reverse `_spanForeignOverlays`와 동일 미러링 — `_generation++`로 캐시 무효화). 드래그 종료/취소/드롭 시 반드시 해제(파생 상태 — 저장 비유출).

### 14.9 인쇄 (WYSIWYP)

- **파이프라인**: 스팬 프레임은 소유 면의 일반 `printPostData` 아이템 배열에서 제외하고 `DocumentEngine.crossPagePrintSnippets`(아이템 + 관여 면별 `{pageNumber, zIndex, localLeftMm, localTopMm, widthMm, heightMm, rotationDeg}`)로 1회 추출한다(중복 출력 방지).
- **pdf-gen 렌더**: 동일 아이템을 관여 면별로 물리 페이지 경계(`[0, 0, pageW, pageH]`) 클립 후 대상 면 로컬 좌표에 그린다 — 서브-PDF embed 대신 **동일 아이템 직접 그리기**(벡터/텍스트 결과 동일, 교차 문서 embed 불필요). z 순서는 `buildDrawUnits`로 메인 아이템과 스니펫을 zIndex 오름차순 안정 병합해 고-z 로컬 프레임/광고가 걸침 위에 그려진다.
- **면 경계 클립 = 유일한 면 분리 지점 (rev 7 명문화)**: 편집기 화면(연속 공간)이 진실이며, 인쇄는 물리 면 경계로 자른다 — **거터 영역에 놓인 콘텐츠(텍스트 포함)는 해당 물리 면에 출력되지 않는다**(연속 공간을 요구한 설계 선택의 귀결).
- 회전 스팬은 선언 폭 로컬 스니펫 + `rotationDeg` 배치로 처리하며, 우→좌 bleed(회전 프레임이 좌측 면으로 삐져나옴)도 양면 스니펫 클립으로 인쇄한다.
- **비걸침 인쇄는 현행과 byte-identical**(`verify-cross-page-print-node.mjs` 게이트).

### 14.10 스레딩

thread 엔진/자동 체인 스플리터는 **변경 금지** — 걸침 텍스트 프레임은 "연속 균등 단이 주입된 넓은 텍스트 프레임"일 뿐이다(용량 계산을 프레임 엔진에 위임하는 구조가 그대로 동작). 요구사항은 문서 레이아웃 순서 하나(② 스팬 적용 → ③ 스레드 배분). 시나리오 5종(노말↔걸침 체인 전환·자동 체인 걸침 포함·타이핑 prefix 캐시·print 패리티)은 `verify-cross-page-threading.mjs`가 방어한다. 상세는 `TEXT_ENGINE.md` § 27.

### 14.11 핵심 소스 파일

| 파일 | 역할 |
|---|---|
| `src/engine/cross-page-geometry.ts` | `SpanGeometryService` — 행 테이블·4경로 인코더·스냅·`RowGutters`(`buildRowGutters`·`viewXToPhysicalX`·`physicalXToViewX`·`pageViewLeftMm`) (§ 14.3) |
| `src/engine/cross-page-span.ts` | `resolveCrossPage(gutters?)`·소거 규칙·`CrossPageInboundEntry` (§ 14.4) |
| `src/engine/bleed.ts` | `resolveEffectiveBleed`·`pairGutterMm`(뷰 거터 단일 소스 — § 14.1) |
| `src/engine/document-engine.ts` | `_resolveCrossPage` 파이프라인·`_buildForeignOverlays`·`_syncSpanForeignOverlays`·`refreshForeignOverlayPreview`·`crossPagePrintSnippets` (§ 14.5·14.8·14.9) |
| `src/engine/page-engine.ts` | `crossPageInbound` 레지스트리·`setForeignOverlays`·`refreshTextFrameOverlay`·printPostData 스팬 분리 (§ 14.8·14.9) |
| `src/engine/frame-engine.ts` | `applyCrossPageSpan`·`_spanGridOptions`/`activeSpanGridOptions`·`renderZIndex`·`overlayElements` 게이트웨이·`_declaredTextGeometry` 가드·`_transientSizeOverride`·`_spanForeignOverlays`/`clearSpanForeignOverlays`·`_transientConsumerOverlays`/`setTransientConsumerOverlays`/`clearTransientConsumerOverlays` (§ 14.7·14.8) |
| `src/engine/overlay-filter.ts` | `filterOverlayCandidates`·`getOverlayWrapMode` (§ 14.8) |
| `src/engine/transient-overlay.ts` | foreign 합성 소스(캐스팅 선례 + `renderZIndex`/`childEngines` 위임) |
| `src/edit/span-edit-context.ts` | 걸침 편집 공유 기하 문맥(컨트롤러측 — `EDITING_LAYOUT.md` § 13) |
| `src/components/layout/document.element.ts` | `_syncCrossPageDomState`·`setMountManager`/소유 면 pin resolver |
| `src/components/layout/page.element.ts` | `setSpanActive` |
| `src/components/layout/frame.element.ts` | descriptor plumbing(`data`/`_rawData`/`_layoutStructure`)·`refreshCrossPageLayout`·`renderZIndex` 위임 |
| `src/utils/page-mount-manager.ts` | `setCrossPageOwnersResolver` pin (§ 14.6) |

### 14.12 DO NOT (엔진 관점)

1. `getBoundingClientRect()` 기반 면/행 판정 — 금지(서비스 mm 테이블만, C-1).
2. 콘텐츠 엔진(`text-frame-engine.ts`/`image-engine.ts`/`table-engine.ts`) 내 걸침 분기·필드·가변 API(`setCrossPageColumns`류) — 금지(C-2).
3. 제스처(rAF) 중 선언 데이터·descriptor 변이, `applyCrossPageSpan`의 `_dirty` 설정 — 금지(커밋 1회, C-3).
4. composite(면별 단 슬라이스 + 거터 gap) 재도입 — 금지(스팬 내부 그리드는 `_spanGridOptions`의 연속 균등 단만).
5. 호스트 `<x-layout-frame>`에 `transform: scaleX/scaleY` 리사이즈 프리뷰 — 금지(핸들/라벨/글리프 왜곡. 인라인 `style.left/top/width/height` 박스 프리뷰만).
6. presence-gate(`resolved.length > 0`일 때만 클린업) — 금지(sticky, C-4).
7. foreign 소스를 `TextFrameEngine.updateOverlayContext`에 직접 주입 — 금지(DOM `render()`가 덮어써서 증발. `PageEngine.foreignOverlays` → `overlayElements` 단일 경로만).
8. 투영(projection)/히트 라우팅 요소 — 금지(Option C).
9. 존재하지 않는 타입·메서드로 새 오버레이 계약 만들기 — 금지(`FrameEngineParent.foreignOverlays` + `TransientOverlay` 캐스팅 선례만).
10. `overlayElements` 병합 시 `this._parent instanceof PageEngine` — 금지(순환 import. `foreignOverlays ?? []` + `isDocument` 덕타이핑만).
11. 인코더·전환 경로의 **암묵적** 저장 `zIndex` 변형(`Math.max(1, …)` 강제) — 금지(렌더 z는 `renderZIndex` 소관, 저장값은 사용자 순서 전용). 걸침 생성/확장의 **명시적** 배치 정책 `EditManager.normalizeSpanZ`와 사용자 명령 `reorderSelectedLayouts`는 저장 z를 변경하는 정당한 경로다 — undo 스냅샷 대상이며 규칙은 `buildZOrderDocument`가 소유한다.
12. **회전 프레임의 걸침 특수 분기** — 금지(b안: 회전은 descriptor 해석에 개입하지 않는다. SAT(`resolveRotatedCrossPage`)·`CrossPageResolution.rotated` 재도입 금지).

---

## 15. FRAME LOCKUP (엔진 계약)

lockup은 **동일 부모·동일 position의 직계 프레임 집합**이며 하나의 z 슬래브로
동작한다. 공식 명칭은 **lockup**이다. `group`은 기존 role
(`group-article`/`group-image`)·마운트 그룹(`PageMountManager.setGroups`)·
`RibbonGroup`과 충돌하므로 신규 도메인 식별자로 사용하지 않는다.

### 15.1 제품 요구사항

| # | 요구 | 확정 사항 |
|---|---|---|
| R1 | 여러 프레임을 선택해 lockup 생성 | ≥2, 동일 부모, 동일 `position`, `role ad/header` 불가, 중첩 불가 |
| R2 | lockup 단위 이동 | 앵커 1회 스냅 + 전 멤버 동일 델타. 개별 스냅 금지 |
| R3 | 멤버 개별 이동/리사이즈 금지 | 리사이즈 핸들 숨김 + 이동 경로 차단. **텍스트 편집은 허용** |
| R4 | lockup 해제 | 레지스트리 제거 + `memberIds` 순서 연속 z 재할당(바닥 0 보정 포함 — R8/§ 15.6.2) |
| R5 | lockup 단위 z-index | 전 멤버 **동일 z 공유**. 별도 lockup z 저장소 없음 |
| R6 | lockup은 페이지 내 데이터 | 페이지 간 멤버십 불가. 걸침 프레임 **내부**의 lockup은 허용 |
| R7 | 실제 데이터에 계층 존재 | `DocumentData.lockups[]` + `FrameData.lockupId` |
| R8 | 해제 시 z 재할당 | 생성 순서(`memberIds`)대로 연속 z 재할당 + 하위 형제 shift(현상 유지) |
| R9 | lockup 단위 reparent | 허용. 페이지 간 이동 포함. `parentId` 동반 갱신 |
| R10 | lockup 단위 position 모드 변경 | 허용. absolute→static은 앵커 스냅 + 동일 열/행 델타 |
| R11 | 개별 멤버 reparent/프레임 속성 편집 | 금지 |
| R12 | 부모 삭제 시 lockup·멤버 | 함께 삭제(cascade) |
| R13 | `crossPage` 프레임을 멤버로 포함 | **금지(v1)** |
| R14 | lockup 중첩(묶음 재묶기·멤버 서브트리 내 lockup) | **금지** |
| R15 | 구버전 클라이언트 호환 | 불필요(미릴리즈). `schemaVersion` 미도입 |
| R16 | lockup 내부 순서에 따른 오버랩 회피 | 동률 shared z 멤버 간 위/아래는 `memberIds` 순서로 판정(§ 15.6.8) |

**비목표**: lockup 리사이즈(스케일), lockup bbox의 면 관통(`crossPage` bbox),
멤버 추가/제거(생성 시 고정), lockup 중첩, `ad`/`header` 멤버, `crossPage` 멤버.

### 15.2 용어

| 용어 | 정의 |
|---|---|
| **lockup** | 동일 부모의 직계 프레임 집합. 하나의 z 슬래브로 동작 |
| **멤버** | lockup에 속한 `FrameData`/`LayoutFrameElement` |
| **부모** | 멤버들의 직계 부모. `PageData` 또는 `FrameData`(컨테이너·걸침 프레임 포함) |
| **lockup 선택** | 선택 집합이 정확히 한 lockup의 전체 멤버와 일치하는 파생 상태(별도 저장 없음) |
| **공유 z** | 멤버 전원이 보유한 동일 `zIndex`. lockup의 z는 이 값 |
| **앵커** | 이동/변환 시 스냅 기준점(멤버 union bbox의 좌상단) |
| **union bbox** | 모든 멤버의 부모-로컬 사각형을 합친 경계 사각형. 클램프/적합성 판정 단위 |

### 15.3 불변식 (위반 시 구현 중단)

| ID | 불변식 | 강제 지점 |
|---|---|---|
| I1 | lockup 미사용 문서는 기존 직렬화와 **byte-identical**. `lockupId`/`lockups`는 omit-when-empty | `extractData`, `_rawData`, `normalizeDocumentData` |
| I2 | 멤버 전원 동일 `zIndex`. 생성 시 `max(멤버 z)`, 해제 시 생성 순서 기반 연속 z 재할당 | create/disband/재정렬 |
| I3 | 멤버는 동일 부모의 직계 프레임, 동일 `position`, `ad/header` 불가, 중첩 불가 | 데이터 검증 |
| I4 | `memberIds`가 단일 소스, 생성 시 z 오름차순(= 재배열된 부모 `children` 순서)으로 정규화. `lockupId`는 파생 인덱스 | 커밋 직전 정규화 |
| I5 | 모든 lockup 구조 변경은 **문서 1회 커밋 + 이벤트 1회** | EditManager API |
| I6 | lockup은 `lock`/`editableText`/텍스트 포커스 경로에 개입하지 않음 | `isTextFrameEditable`, `_selectFrameForTextFrame` 불변 |
| I7′ | `lockupId` 변경은 `_dirty`를 유발하지 않지만, lockup 내부 오버랩 회피의 판정 입력이므로 `_generation`을 올려 캐시(absRect/overlayElements/lockupOrderKey)를 무효화한다. lockupId는 기하(위치·크기·z)를 바꾸지 않는다 | `FrameEngine.data` 비교에서 `lockupId` 포함 |
| I8 | `crossPage` 프레임은 멤버 불가. 걸침 프레임 **내부** lockup은 허용 | 데이터 검증 |
| I9 | lockup은 페이지 내부 데이터. 멤버 부모 체인은 항상 한 페이지 서브트리 | 검증 + `parentId` 일치 |
| I10 | lockup 선택은 "선택 집합 == 한 lockup 전체"로만 성립. 부분 선택은 일반 선택 | 선택 파생 유틸 |
| I11 | 개별 멤버 reparent/프레임 속성 변경 금지. reparent는 lockup 단위 | 드래그/속성 UI |
| I12 | 부모 삭제 시 lockup·멤버 cascade. orphan 엔트리는 로드 시 prune | `normalizeDocumentData`, 문서 커밋 |

### 15.4 데이터 모델

```ts
export type DocumentData = {
  // ... 기존 필드 ...
  /** 프레임 lockup 레지스트리. 단일 소스. omit-when-empty. */
  lockups?: LockupData[];
};

export type LockupData = {
  /** lockup 고유 id (`genUUID`) */
  uid: string;
  /** 멤버들의 직계 부모 id (`PageData.id` 또는 `FrameData.id`) */
  parentId: string;
  /** 멤버 프레임 id 목록. 부모 `children` 순서로 정규화. 단일 소스. */
  memberIds: string[];
  /** 선택적 표시 이름. v1 UI에서는 사용하지 않아도 된다. */
  label?: string;
};

export type FrameData = {
  // ... 기존 필드 ...
  /** 소속 lockup id. 파생 인덱스 — `memberIds`가 진실. omit-when-undefined. */
  lockupId?: string;
};
```

- 레지스트리는 **`DocumentData.lockups[]`**(문서 레벨 단일 배열). `DocumentEngine.lockups`
  getter는 `_data.lockups`를 그대로 노출한다(별도 `_lockups` 이중 소스 없음).
- lockup은 항상 **한 페이지 서브트리 내부**에 존재한다(`parentId`로 보장).
- z는 레지스트리에 저장하지 않는다.
- 페이지 간 이동 시 레지스트리 배열을 옮기지 않고 **`parentId`만 갱신**한다.
- 걸침 프레임 컨테이너의 lockup: `parentId = 그 프레임 id`. 프레임 id는
  불변이므로 소유 면이 바뀌어도 메타 이동이 필요 없다.
- **멤버십 수명**: 생성 시 고정. 멤버 추가/제거 API를 만들지 않는다. 변경이
  필요하면 `disbandLockup` 후 `createLockup`. 멤버가 2개 미만이 되는 외부
  변경은 로드/커밋 검증에서 자동 해제(disband) + warn.

### 15.5 검증 규칙

#### 15.5.1 사용자 명령 — 전부 또는 무변경(거부)

`createLockup`/`reparentLockup`/`convertLockupPosition` 등 사용자 명령은 아래
중 하나라도 위반하면 **전체 거부**하고 문서를 변경하지 않는다.

| 코드 | 조건 | 사용자 메시지(예) |
|---|---|---|
| `LOCKUP_TOO_FEW` | 멤버 < 2 | "두 개 이상의 프레임을 선택해야 합니다." |
| `LOCKUP_PARENT_MISMATCH` | 부모가 다름 | "같은 영역(같은 부모)의 프레임만 묶을 수 있습니다." |
| `LOCKUP_POSITION_MISMATCH` | `position` 모드가 다름 | "배치 방식이 같은 프레임만 묶을 수 있습니다." |
| `LOCKUP_ROLE_FORBIDDEN` | `role ad/header` 포함 | "광고/면머리 프레임은 묶을 수 없습니다." |
| `LOCKUP_ALREADY_MEMBER` | 이미 `lockupId` 보유 | "이미 묶인 프레임은 먼저 풀어야 합니다." |
| `LOCKUP_NESTED` | 부모 체인/서브트리에 다른 lockup 멤버 존재 | "묶음 안의 프레임은 다시 묶을 수 없습니다." |
| `LOCKUP_CROSSPAGE_MEMBER` | 멤버가 `crossPage` 프레임 | "걸침 프레임은 묶음 멤버가 될 수 없습니다." |
| `LOCKUP_NO_PARENT` | 부모 프레임/페이지 해석 실패 | "묶을 수 없는 프레임이 포함되어 있습니다." |
| `LOCKUP_FIT_REJECTED` | 단위 reparent/position 변환 시 union bbox가 대상에 안 들어감 | "대상 영역에 묶음 전체가 들어가지 않습니다." |

#### 15.5.2 로드/외부 데이터 — 자동 치유

`normalizeDocumentData` 및 `DocumentEngine.setLockups(lockups, validate)`:

1. `lockups`가 배열이 아니면 제거.
2. 각 엔트리 검증 — `uid` 문자열, `parentId` 문자열, `memberIds` 문자열 배열
   (길이 ≥2, 중복 없음), 모든 멤버 존재 + `type === 'frame'`, 모든 멤버의
   직계 부모 id === `parentId`, 동일 `position`, `ad/header` 없음, `crossPage`
   없음, 부모 체인에 다른 lockup 멤버 없음. 위반 시 **해당 엔트리 drop + warn**.
3. 유효 엔트리의 멤버 `lockupId`를 `uid`로 강제 정합.
4. `lockupId`는 있으나 레지스트리에 없는 프레임은 `lockupId` 제거.
5. `memberIds`를 부모 `children` 순서로 재정렬.

> **원칙**: 로드는 절대 throw하지 않는다(치유). 사용자 명령은 절대 부분
> 적용하지 않는다(거부).

### 15.6 연산 명세

#### 15.6.1 `createLockup(memberIds)` → `string | null`

1. 프레임 요소/데이터 수집, 부모 확인, §15.5.1 검증.
2. `sharedZ = max(member.zIndex ?? 0)`.
3. `memberIds` 정규 순서 = 기존 `zIndex` 오름차순(동률 시 부모 `children` 순서).
   같은 부모의 `children`도 그 순서로 **재배열**해, 공유 z 동률 시 멤버 간
   스택킹이 생성 시점 z 순서를 보존한다(내부 순서 불변).
4. `uid = genUUID()`.
5. 문서 사본 조립 — `lockups.push({ uid, parentId, memberIds })`, 각 멤버
   `lockupId = uid`, `zIndex = sharedZ`.
6. `element.data = 사본` (**문서 1회 커밋**).
7. `lockupChange { operation:'create', uid, parentId, memberIds }` 1회.
8. `uid` 반환.

주의: DOM 프레임 setter를 멤버 수만큼 호출하지 않는다(이벤트 N개·레이아웃 N회
금지). 부모 `children`이 배열이 아니면(단일 콘텐츠) 생성 불가.

#### 15.6.2 `disbandLockup(uid)` → `boolean`

1. 레지스트리에서 `uid` 제거.
2. 멤버 `lockupId` 제거 + `memberIds` 순서대로 **연속 z 재할당**
   (`shared-N+1, …, shared`, 최상단 멤버는 `shared` 유지). 유닛이
   다른 프레임 사이에 끼어 있는 경우(같은 부모의 비멤버 형제가 하단 멤버 z
   이상 점유) 그 하위 형제 전부를 아래로 shift해 disband 전후 스택킹 순서를
   보존한다(현상 유지).
   - **바닥(z=0) 보정**: `shared < N-1`(하단 멤버가 음수)이거나 **서로 다른
     하위 z 그룹 2개 이상이 shift 후 0으로 뭉개지는** 배치는 z 순서 보존과 0
     하한을 동시에 위반한다. 이 경우 멤버 블록을
     `max(0, 하위 형제 최대 z + 1)`로 **들어올리고**, 들어올린 델타만큼
     `z >= shared` 형제(상위·동률)를 함께 올려 상대 순서를 보존한다. 상한은
     `Z_INDEX_MAX_LAYOUT`(90000)으로 클램프한다. 음수 z를 방출하지 않는다.
   - **제외 규칙**: z 재배치는 루트 `RULES.md#z-index`의 비교 가능 형제 필터
     (`isComparableSibling`)를 공유한다 — `ad`/`header`(예약 밴드), `lock`,
     예약 z(`>= 90000`) 프레임의 z는 변조하지 않는다. 제외 프레임은 기존 z를
     유지하며, 발생하는 동률은 children 순서가 결정한다.
3. 문서 1회 커밋.
4. `lockupChange { operation:'delete', uid, parentId, memberIds }`.

#### 15.6.3 `reparentLockup(uid, targetParentId)`

내부 빌더: `buildReparentedLockupDocument`.

1. `targetParent`가 프레임 자식을 받을 수 있는지 확인.
2. 전 멤버를 `targetParent` 기준으로 좌표 재해석.
3. union bbox가 `targetParent`에 들어가는지 확인. 아니면 거부
   (`LOCKUP_FIT_REJECTED`) — 전 멤버 원위치 복원, lockup 유지.
4. 전 멤버에 `targetParent` 형제 `max+1` z 부여(90000 상한).
5. 레지스트리 `parentId = targetParentId`, `memberIds`를 대상 `children`
   순서로 재정렬.
6. 문서 1회 커밋 + `lockupChange { operation:'update' }`.

페이지 간 이동도 동일하다. 레지스트리 배열 이동은 없다.

#### 15.6.4 `convertLockupPosition(uid, target)`

내부 빌더: `buildLockupPositionDocument`.

- **static → absolute**: 각 멤버의 기존 position 변환을 적용한다. 동일 부모
  그리드에서 결정적이며 상대 mm 오프셋이 보존된다. z 불변.
- **absolute → static**:
  1. `anchor` = union bbox 좌상단(mm).
  2. `anchor`를 부모 그리드에 스냅 → `anchorColumn`, `anchorLine`.
  3. 각 멤버 `i`: `rawCol_i`/`rawLine_i` 근사,
     `deltaCol_i = rawCol_i − anchorRawCol`,
     `deltaLine_i = rawLine_i − anchorRawLine`,
     `col_i = anchorColumn + deltaCol_i`, `line_i = anchorLine + deltaLine_i`.
  4. union이 부모에 안 들어가면 전체 거부.
  5. 문서 1회 커밋 + `lockupChange`.
- z 불변.

#### 15.6.5 z 재정렬(엔진 `buildZOrderDocument` / `EditManager.reorderSelectedLayouts`)

정책 계산·클램프·제외 필터·걸침 스코프는 `src/engine/z-order.ts`의 순수 함수
`buildZOrderDocument`가 단일 소유한다. 호스트는
`manager.reorderSelectedLayouts(order)`만 호출하고, 엔진이 문서를 1회 커밋한 뒤
`zOrderChange`를 1회 발행한다. lockup 선택이면 멤버 집합을 **한 유닛**으로
취급한다. 유닛 목록 = 같은 부모의 형제들을 "lockup 유닛 또는 단일 프레임"으로
묶은 목록. 정렬 키 = `(zIndex, DOM 순서)`.

- bring-to-front: 유닛 z = `max(전체 유닛 z) + 1`, 멤버 전원 동일 부여.
- send-to-back: `min − 1`.
- bring-forward / send-backward: 인접 유닛과 **z 값 스왑**(유닛의 모든 멤버에
  상대 유닛 z 부여).
- lock/`z >= 90000` 유닛은 제외(기존 규칙 유지). 최종 clamp 0..90000.
- 선택에 lockup 멤버가 하나라도 포함되면 lockup 유닛 규칙만 허용한다 —
  혼합/다중 lockup 선택은 무연산.
- 걸침(면 직속 `crossPage`) 프레임이 대상/형제이면 형제 집합이 **관여 면
  합집합**으로 확장된다 — 대상 자신이 span이 아니어도 대상 면을 덮는 span의
  관여 면까지 고정점으로 확장한다(양방향). 상대면의 최상단/인접 z와 직접
  비교·스왑한다. z는 소유 `FrameData`에 1회만 기록되고 `renderZIndex`가 전 면에
  전파된다(면별 z 저장·재번호 없음).
- `bring-to-front`는 **동률 z에서도 tie-break**한다 — 비교 대상 형제의 `max`를
  기준으로 `current > max ? current : max + 1`. 기본값 `z = 0` 또는 면별 동률
  `z`에서 걸침 생성/확장의 상대면 회피가 무연산으로 불발되는 회귀를 방지한다.
- `send-to-back`은 **하단 클램프 동률을 해소**한다 — 최하단 형제가 `z=0`이면
  음수 클램프 동률이 생기므로, 비교 대상 형제 전부를 1씩 shift(`shiftUpFrom: 0`,
  단조 변환이라 형제 간 상대 순서 보존)하고 대상을 0에 놓는다.
- `bring-forward`/`send-backward`도 **동률(tie)을 해소**한다 — 대상과 같은 z인
  형제가 있으면 한 칸 이동한다: `bring-forward`는 `currentZ + 1`(그 위를
  `shiftUpFrom: currentZ + 1`로 확보), `send-backward`는 tied peer를
  `shiftUpFrom: currentZ`로 올려 대상을 그 아래에 놓는다. 밀집(틈 없음)이어도
  단조 shift라 형제 간 상대 순서가 보존된다.
- 테이블 셀(`TableData → tr → td → FrameData`) 내부 프레임도 z-order 대상이며,
  셀 id를 부모 키로 형제 집합을 구성한다.
- **내부 오버랩 순서 불변**: 재정렬은 `children` 배열 순서를 바꾸지 않고 zIndex만
  변경한다. lockup 유닛 원자 이동으로 내부 `memberIds` 순서가 유지되므로 내부
  tie-break(§ 15.6.8) 결과는 불변이고, 상대 z가 뒤집힌 비멤버와의 회피만 strict
  `>` 경로로 갱신된다.
- **같은 부모 z 재정렬(reposition)**: `buildRepositionDocument`(엔진 순수 함수) +
  `EditManager.reorderLayoutsToPosition(frameIds, parentId, anchor)` — 트리 DnD의
  같은 계층 이동(R10). 유닛(lockup 전체 또는 단일 프레임)을 `anchor` 유닛의
  `before`/`after` 위치로 삽입한다:
  - **같은 부모 삽입**: `frameIds`는 `parentId` 직계 자식이어야 하며, 비교 가능
    형제 유닛 목록을 `(declaredZ, domIndex)` 오름차순(뒤→앞)으로 정렬해 앵커
    위치 기준 삽입 인덱스를 산출한다.
  - **lockup 원자성**: lockup 멤버가 하나라도 포함되면 `frameIds`가 그 lockup의
    전체 `memberIds`와 일치해야 한다(부분 → `partial-lockup` 거부). 이동 시 전
    멤버에 동일 z 부여.
  - **children 순서 불변**: `children` 배열은 절대 재배열하지 않고 zIndex만
    변경한다(§ 15.6.8 내부 오버랩 tie-break 불변).
  - **no-op 규칙**: 현재 위치와 동일한 삽입이면 빌더가 빈 `zBefore`/`zAfter`를
    반환하고, `reorderLayoutsToPosition`은 커밋·이벤트 없이 `false`를 반환한다.
  - **buildRepositionDocument 소유**: 정책 계산(제외 필터·걸침 스코프·클램프)은
    `buildZOrderDocument`의 프리미티브를 재사용하며 전부 이 함수가 단일 소유한다.
    호스트는 z를 계산하지 않는다.
  - **포화 가드**: 재정렬이 부여하는 z 상한은 `Z_INDEX_MAX_LAYOUT - 1`(89999)이다.
    `Z_INDEX_MAX_LAYOUT`(90000)은 z-order 비교에서 예약 경계로 제외되므로, 상향
    shift가 상한을 넘게 되면 **하향 shift**(아래 구간 −1)로 같은 간격을 만들고,
    아래쪽 공간도 없으면 `'z-overflow'`로 거부한다(무커밋). 이로써 재정렬 가능
    집합이 포화로 줄어들지 않는다.
  - **명시 z 정리 커맨드**: `buildNormalizeZOrderDocument` +
    `EditManager.normalizeZOrder(parentId?)` — 재정렬 경로와 분리된 유지보수
    진입점. 각 컨테이너의 직계 유닛을 `(declaredZ, domIndex)` 뒤→앞 순서로 연속
    z로 재번호한다. lock/role 예약(ad·header)/예약 z(≥ 90000) 프레임은 **고정
    앵커**로 두고 앵커 사이 구간에서만 압축하며, 앵커와 동률인 구간·용량이 부족한
    구간은 건너뛴다. lockup 유닛은 전 멤버 동일 z(원자성), `children` 배열 순서
    불변. 변경이 없으면 `null`/`false`로 무커밋·무이벤트. 성공 시 문서 1회 커밋 +
    `zOrderChange`(`order:'normalize'`) 1회.

#### 15.6.6 삭제 cascade

- 부모(페이지/컨테이너) 삭제 → 자식 멤버 삭제 → 레지스트리 엔트리 prune.
- 개별 멤버 삭제가 외부에서 발생 → 멤버 수 < 2면 자동 disband + warn.
- `normalizeDocumentData`와 문서 커밋 검증에서 orphan prune.

#### 15.6.7 복제·붙여넣기

- **Alt+드래그**: 전 멤버 복제 + 새 프레임 id + **새 lockup uid** + 레지스트리
  엔트리 복제 + 클론의 `lockupId` 재매핑. 자손 프레임의 `lockupId`는 재귀
  제거(`stripLockupIds`) — 원본 lockup과 alias 금지.
- **클립보드 복사/붙여넣기**: `lockupId`를 제거하고 붙여넣는다(붙여넣은 프레임은
  미묶음). v1 정책.

#### 15.6.8 내부 오버랩 회피 (동률 shared z tie-break)

lockup 멤버는 공유 z(R5/I2)를 가지므로 `renderZIndex`가 항상 동률이다. 종전
z-게이트(`candidate.renderZIndex > consumer.renderZIndex`)는 이 동률에서 전부
실패해 **내부 순서가 오버랩 회피에 전혀 반영되지 않았다**(텍스트가 위 멤버 밑에
덮이는데도 회피 없음). R16은 판정을 **2-키 비교**로 확장한다.

- **판정 규칙** (`src/engine/overlay-filter.ts` `isOverlayAbove`)
  1. `renderZIndex`가 다르면 기존 strict `>` 비교 — byte-identical 경로.
  2. 동률이면 **같은 lockup 멤버 쌍에 한해** 내부 순서 비교:
     `candidate.order > consumer.order` → 위(회피).
  3. 그 외(비lockup·서로 다른 lockup·transient)는 무회피 — 기존 동작 유지.
- **게이트 불변(F5)**: `textWrapMode: 'none'` 제외, 기하 교차
  (`checkTextWrapMm`), 회전 AABB(`rotatedAabbOf`) 게이트는 종전 그대로다 —
  tie-break은 z-게이트에만 개입한다.
- **불변 보존(F4/F6)**: lockup 미사용 문서는 직렬화·판정 전부 byte-identical하다.
  create는 기존 z-순서가 명확했던 쌍의 회피를 보존하고(INV-A), disband는 연속 z
  재할당이 `memberIds` 순서를 보존하므로 회피 결과가 동일하다(INV-B). 유일한
  의도된 변화는 create 전 동률이던 쌍이 내부 순서 기반 회피를 얻는 것이다.
- **데이터 흐름**: create → `document.data` 1회 커밋 → `FrameEngine.data`의
  `lockupId` 변화 → `_generation` 증가(I7′) → 형제 gen 합계 변화 →
  `overlayElements` 캐시 무효 → `_refreshTextFrameOverlays`/
  `updateOverlayContext`(레이아웃 캐시는 보존) → `layoutText` 상대좌표 해시
  변화 → 재래핑(파트 분할).
- **순서 소스**: `memberIds`(I4)가 단일 소스. 엔진 트리는 부모 `children` 데이터
  순서로 구축되므로 부모 자식 배열 내 **프레임 상대 위치** 비교가 곧
  `memberIds` 상대 순서다(`FrameEngine.lockupOrderKey`). 레지스트리 조회는
  불필요하며, 캐시는 (자기 gen, 부모 gen, `siblings[order] === this` 위치
  검증)으로 무효화된다 — 부모 `FrameEngine`은 안정 배열(`childEngines`)을 써서
  히트 경로 할당을 피한다.
- **스코프(F3)**: 비lockup 동률 z와 서로 다른 lockup 간 동률 shared z는 lockup
  도입과 무관하게 정착된 동작이므로 tie-break 대상이 아니다.
- **캐시 무효화(I7′)**: all-equal-z create는 z를 바꾸지 않으므로 종전에는
  `overlayElements` 캐시가 stale했다 — `data` setter가 `lockupId` 변화를
  `cacheInvalidating`에 포함해 전 멤버 `_generation`을 올린다. 자기 캐시 뿐 아니라
  형제 gen 합계 변화로 **형제 캐시까지** 전파된다(회피는 쌍방향 관계).
- **z 재정렬과의 관계**: `buildZOrderDocument`는 `children` 배열 순서를 바꾸지
  않고 `zIndex`만 바꾼다(§ 15.6.5). lockup 유닛은 원자적으로 이동하며 내부
  `memberIds` 순서는 불변이므로 tie-break 순서 소스는 재정렬에 영향받지 않는다.
  z 변화는 generation을 올려 오버랩 캐시만 무효화한다 — 상대 z가 뒤집히면
  strict `>` 경로가 새 위/아래를 그대로 반영한다.
- **적용 경계**: 규칙은 `filterOverlayCandidates` 단일 소스에만 존재한다.
  `TransientOverlay`/foreign overlay는 `lockupOrderKey`를 위임하지 않는다 —
  lockup은 페이지 내부 데이터(I9)이고 lockup 드래그 중 멤버는
  `draggedFrameIds`로 형제 목록에서 제외되므로 같은 lockup 공유가 구조적으로
  없다(위임 시 다른 부모의 인덱스를 비교하게 된다).
- **미변경 소비처**: 페인트 정렬(`PageEngine`: 안정 정렬 + children 순 = 이미
  올바른 내부 스택킹), 걸침 foreign pair 열거(`crossPage` 프레임은 멤버 불가
  — R13), `buildZOrderDocument`(유닛 z 슬래브), lockup 데이터 계층(무변경).
- **검증**: `scripts/verify-lockup-overlap.mjs` (53항목 — F1~F3, I7′ 캐시 회귀,
  INV-A/B(z=0 동률 disband), 컨테이너·실제 `crossPage` span 내부·회전·z 재정렬).

### 15.7 엔진 API

- `DocumentEngine.lockups` — `_data.lockups` 단일 소스.
- `DocumentEngine.setLockups(lockups, validate = true)` — 전체 페이지 트리 기준
  재검증. `validate=false`는 `_layoutStructure()`의 기존 lockup 보존 경로에서만
  사용하고, `adoptPageEngines()` 이후 `layout()`이 재검증한다.
- `DocumentEngine.getLockup(uid)` / `getLockupOfFrame(frameId)` /
  `getLockupMembers(uid)` (멤버 `FrameEngine[]`).
- `FrameEngine.data` setter는 `lockupId`를 통과시키고, 변화 시 `_generation`을
  올려 캐시를 무효화한다(I7′). `_dirty`는 올리지 않는다 — lockup은 기하를
  바꾸지 않으므로 pending 변경이 아니다.
- `FrameEngine.lockupOrderKey` — lockup 소속이면 `{ lockupId, order }`, 아니면
  `null`. `overlay-filter`의 2-키 z-게이트만 소비하는 런타임 파생값이다.
- `extractData`는 `lockupId`가 undefined면 키를 방출하지 않는다.
- 순수 로직 위치: `src/types/layout/lockup-data.ts`(순회·정규화·재작성),
  `src/engine/lockup-engine.ts`(사용자 명령 빌더 5종),
  `src/engine/z-order.ts`(z-order 정책 — `buildZOrderDocument`),
  `src/engine/cross-page-transition.ts`(걸침 descriptor 전환 —
  `buildCrossPageTransitionDocument`). 모두 DOM-free — Node에서 실행 가능해야 한다(`verify-engine-dom-free.mjs`).

### 15.8 엣지 케이스

| 케이스 | 기대 동작 |
|---|---|
| 선택에 서로 다른 lockup 멤버가 섞임 | 생성 거부(`LOCKUP_ALREADY_MEMBER`) |
| 선택이 한 lockup의 부분 집합 | 생성 거부(부분 묶기 금지) |
| 두 lockup을 함께 선택 | lockup 선택 아님. 일반 다중 선택 |
| 부모 `children`이 단일 콘텐츠 | 생성 불가(`LOCKUP_NO_PARENT`) |
| 멤버 프레임이 잠금(`lock`) | 생성 시 선택 불가(기존 `isFrameSelectable`). 이미 멤버인데 잠금 발생 시 해제만 허용 |
| role을 `ad`/`header`로 변경 | 거부(UI disabled + 데이터 검증) |
| 멤버 수 < 2로 감소(외부 변경) | 자동 disband + warn |
| 전 멤버 z=0(기본값)에서 disband | 블록을 0..N-1로 올리고 `z >= shared` 형제는 델타만큼 shift — 음수 z 없음, 스택킹 순서 보존 |
| 페이지 간 이동 후 z 충돌 | 대상 형제 `max+1`로 전원 재부여 |
| absolute→static 양자화 | 앵커 스냅 + 동일 델타. union 미적합 시 거부 |
| 걸침 프레임 내부 lockup | `parentId = 프레임 id`. 프레임 소유 면 변경과 무관하게 메타 유지 |
| `crossPage` 프레임을 멤버로 선택 | 거부 |
| 복제/붙여넣기 | 복제는 새 uid, 붙여넣기는 미묶음 |
| 구버전 문서 | 필드 없음 = 미묶음. 마이그레이션 없음 |
| lockup 내 위 멤버가 기하 겹침 | 아래 멤버의 텍스트가 위 멤버를 회피(파트 분할). 역방향은 회피 없음 |
| 비멤버/다른 lockup이 shared z와 동률 | 상호 무회피(F3 스코프). 페인트는 children 순서 그대로 |
| lockup 유닛 z 재정렬 | 내부 `memberIds` 순서 불변 → 내부 회피 유지. 상대 z가 뒤집힌 비멤버와의 회피만 갱신 |
| 위 멤버가 `textWrapMode: 'none'` | 회피 목록에서 제외(z-게이트 이후 wrap 게이트) |
| 위 멤버가 기하 비교차 | 회피 없음(`checkTextWrapMm`) |
| 회전된 위 멤버 | `rotatedAabbOf` AABB 기준 회피 |
| 컨테이너/테이블 셀 내부 lockup | 부모 프레임의 자식 배열 기준 — 부모 종류 무관 |
| lockup 단위 크로스페이지 드래그 중 | 멤버는 `draggedFrameIds`로 형제 목록에서 제외되고 transient 후보는 키가 없다 → 기존 동작 |
| orphan 엔진(부모 미연결) | `lockupOrderKey` null |
| `extractData`/직렬화 | `lockupOrderKey`를 방출하지 않는다(I1) |

### 15.9 DO NOT

1. 레지스트리에 z 저장 — 금지(공유 z가 단일 소스).
2. `lockupId` 변경으로 `_dirty`/pending 표시 — 금지. 단 캐시 무효화(`_generation`)는
   I7′에 따라 **필수**다(누락 시 all-equal-z create에서 회피가 영구 누락된다).
3. lockup을 `group`으로 명명 — 금지.
4. lockup 미사용 문서에 `lockups: []`/`lockupId: undefined` 방출 — 금지.
5. `lock`/`editableText`를 lockup 구현에 사용 — 금지.
6. 멤버별 개별 스냅으로 lockup 이동 — 금지(상대 배치 드리프트).
7. DOM 프레임 setter를 멤버 수만큼 호출해 N 이벤트/N 레이아웃 생성 — 금지.
8. `editable-layout`을 꺼서 핸들 숨김 — 금지(`lockup-selected` + CSS를 쓴다).
9. 텍스트 모드 선택 경로에 lockup 확장 삽입 — 금지.
10. 멤버 추가/제거 API(v1) — 금지.
11. `crossPage` 프레임을 lockup 멤버로 허용(v1) — 금지.
12. `schemaVersion` 도입 — 금지(미릴리즈).
13. lockup 구조 변경 부분 적용 — 금지(전부 또는 무변경).
14. 레지스트리(`LockupData`)에 오버랩 순서 저장 — 금지(순서 단일 소스는
    `memberIds`. 파생 인덱스만 쓴다).
15. `lockupOrderKey`를 `extractData`/직렬화에 방출 — 금지(I1 byte-identity.
    런타임 파생값이다).
16. `renderZIndex` 값에 lockup 인덱스를 인코딩(fractional z 등) — 금지(페인트·인쇄·
    걸침·z-order가 공유하는 단일 소스. tie-break은 비교 시점에만).
17. 비lockup 동률 z로 tie-break 확장 — 금지(F3 스코프 크립. 별도 요구로만).
18. `TransientOverlay`/foreign overlay에 `lockupOrderKey` 위임 — 금지(I9 근거,
    § 15.6.8).
19. `filterOverlayCandidates` 밖에서 z-게이트 재구현 — 금지(단일 소스 루틴).
20. disband z 재배치에서 `ad`/`header`/`lock`/`z >= 90000` 형제의 z 변조 — 금지
    (`isComparableSibling` 제외 필터 공유).
21. disband 하위 형제 shift로 음수 z 생성 — 금지(충돌 시 멤버 블록 lift).
22. DOM(`src/components/`)에서 오버랩 위/아래·lockup 순서를 재계산 — 금지
    (엔진 판정 단일 소스. DOM은 `overlayElements` 결과를 표시만 한다).

---

## 16. FRAME VISIBILITY (표시/숨김 — 엔진 계약)

프레임을 **문서에서 잠시 제외**하는 1급 데이터 속성. `lock`(편집만 차단)과
독립적으로 공존하며, 숨김 프레임은 화면·인쇄·오버랩·편집 이벤트에서 빠지지만
데이터·엔진 트리·DOM 구조에서는 제거되지 않는다.

| | `lock` | `visible: false` |
|---|---|---|
| 렌더링 | 그대로 표시 | 미표시 |
| print | 포함 | 제외 |
| 오버랩 회피 대상 | 포함 | 제외 |
| 스레드 체인 | 참여(용량 소비) | 제외(텍스트 재분배) |
| 선택 | 불가 | 불가(동일 게이트) |
| z-order 재부기 대상 | 제외(`RULES#z-index`) | 변경 없음(z 부기는 유지, 선택 불가일 뿐) |

숨긴 프레임을 잠글 수 있고 잠긴 프레임을 숨길 수 있다 — 두 속성은 직교한다.

### 16.1 요구사항

| # | 계약 |
|---|---|
| R-V1 | `FrameData.visible` 추가 (`true` 기본, `false` = 숨김) |
| R-V2 | 숨김 프레임은 하위 전체(중첩 프레임·문단·이미지·표·셀 내부)에 귀속 |
| R-V3 | `printPostData`에서 자기 자신(테두리·배경)과 하위 전체 제외 |
| R-V4 | 화면 렌더링(`display`)에서 제외 + 오버랩(텍스트 워프) 대상 제외 |
| R-V5 | 선택·드래그·리사이즈·텍스트/이미지 편집 진입·호버·키보드·insert/placegun/reparent 전부 차단 |
| R-V6 | `EditManager.setFrameVisibility(frameIds, visible)` 공개 API (사이드바 눈 토글) |
| R-V7 | 문서 데이터에 영속(저장·로드·undo·redo·복제 보존) |
| R-V8 | 숨김 프레임은 오버랩 회피 대상에서 제외되어 인쇄물에 빈 공간을 남기지 않음 |

### 16.2 데이터 모델 · 직렬화 (omit-when-true)

- `visible?: boolean`은 `lock` 바로 뒤에 위치한다. **프레임 전용** 속성이다
  (문단/이미지/표는 프레임 없이 단독 존재하지 않는다).
- **omit-when-true**: 기본값 `true`/`undefined`는 키를 방출하지 않는다.
  `FrameEngine._normalizeOptionalFields`가 `visible !== false`면 키를 소거하고,
  엔진 setter도 `true`를 필드 소거로 정규화한다 — 기능 도입 전 문서의 직렬화가
  byte 단위로 동일하다.
- DOM `data` setter는 full-replacement 정규화(`this._visible = data.visible !== false`)
  — 레거시 문서(키 부재)는 표시로 해석되고, undo가 키를 제거하면 표시로 복원된다.
- `_layoutStructure()`/`_syncEngineFrameData()`/`_rawData()` 3개 조립점 모두
  `...(this._visible === false ? { visible: false } : {})` 조건부 스프레드를 쓴다.
- `cloneFrameDataWithNewIds`는 스프레드이므로 Alt+드래그 복제본이 숨김 상태를
  자동 보존한다. **DTO/DB/마이그레이션 불필요** (`pageData`는 스키마 없는 JSON blob).
- `extractData`는 `{ ...this._data }` 스프레드로 조립되므로 `visible: false`만
  자동 방출된다 — 상시 방출 라인(`lock ?? false` 스타일)을 추가하지 않는다.

### 16.3 엔진 API · 캐시

- `FrameEngine.visible` getter/setter. setter는 `true`를 키 소거로 정규화하고
  `_dirty = true`를 세운다.
- 가시성 변경은 **오버랩 후보 집합**을 바꾸므로 `_generation`을 올린다 — 형제
  `overlayElements` 캐시(형제 generation 합계 키)와 `data` setter의
  cacheInvalidating 조건 모두 가시성 변화를 포함한다. 기하(좌표·크기·그리드)는
  불변이다.
- `extractData`/`printPostData` 조회는 dirty 시 `DirtyPendingError` — 개별 setter
  공통 계약. DOM 경로는 항상 `layout()`으로 즉시 커밋하고, headless 소비자는
  `ensureCommitted()`를 호출한다.
- 숨김 프레임도 `children`·엔진 트리·DOM에 남는다. 하위 엔진(텍스트 배치·이미지
  rgba)도 그대로 유지되어 토글 해제 즉시 복원된다.

### 16.4 인쇄 게이트

- `FrameEngine.printPostData` 상단에서 `visible === false`면 `[]` 반환 — 자기
  엔트리(테두리·배경)와 하위 전체가 조립되지 않는다. 이 한 곳이
  `PageEngine`/`DocumentEngine`/걸침 스니펫/`apps/pdf-gen` 모든 소비자를 커버한다.
- `PageEngine.printPostData`는 동일 조건을 방어적으로 한 번 더 확인한다(빈 배열
  전파 아티팩트 차단). `DocumentEngine.crossPagePrintSnippets`는 숨김 걸침
  프레임의 스니펫 자체를 생략한다(빈 draw unit 방지).
- 표 셀 내부 프레임이 숨겨져도 `td` 엔트리(배경·대각선)는 유지된다 — 셀 껍데기는
  표의 일부이고, 셀 **내부 콘텐츠**만 소멸한다.
- `apps/pdf-gen`은 무변경 — 엔진이 단일 소스이며 후처리에서 필터링하지 않는다.
- 숨김 프레임의 `render-error`(텍스트 오버플로)는 계속 발화하지만 `display:none`으로
  보이지 않는다 — 억제 로직을 추가하지 않는다. 스레드 프레임은 0자 배치라 오버플로가
  발생하지 않는다.

### 16.5 오버랩 게이트 (V-4 패리티)

화면 미표시 = 인쇄 미포함 = 오버랩 미참여가 항상 함께 성립해야 한다.

- `filterOverlayCandidates`의 첫 게이트로 `candidate.visible !== false`를 적용한다.
  `FrameEngine.overlayElements`의 **상위(페이지) 오버레이 경로**도 같은 필터를 쓴다.
- **foreign/스팬 원격 뷰**: `TransientOverlay`는 소스의 `visible`과 `generation`을
  위임한다. 소비자 `overlayElements` 캐시 키에는 자기/부모/형제 generation 외에
  **foreign 래퍼 generation 합**도 포함된다 — 위임만으로는 캐시된 오버레이 목록이
  stale해져 상대 면에 워프 공백이 남는다.
- `DocumentEngine.refreshAllTextFrameOverlays(force?)`가 전 페이지 문단의 컨텍스트를
  갱신하고 **재래핑된 textFrame id 집합**을 반환한다. `PageEngine`도 동일 시그니처.
  DOM은 이 집합만 재렌더한다(페이지 전체 렌더 금지 — `_perfStructureChanged` 폭격).
- 토글 경로: 엔진 데이터 동기화 → 편집 상태 정리 → 문서 범위 오버레이 갱신 +
  변경 문단 재렌더 → `layout()`(display) → 스레드 재배치 예약 → 이벤트 1회.

### 16.6 스레딩 (숨김 프레임은 텍스트를 소비하지 않는다)

숨긴 스레드 프레임이 텍스트를 소비하면 화면·인쇄 어디에도 나타나지 않는 콘텐츠
소실이 된다(InDesign "숨긴 프레임 = 텍스트 재흐름" 패리티).

- `StoryEngine.layoutThreads`의 `StoryLayoutOptions.skiptextFrameIds`로 숨김
  문단 id 집합을 받는다. `DocumentEngine._layoutThreads`가
  `PageEngine.collectHiddenTextFrameIds()`(자신/조상 숨김 서브트리)를 합산해 전달한다.
- 숨김 프레임은 `contentFrom`을 유지한 채 `tailClampFrom = contentFrom`으로
  **0자 배치**한다 — 소비 0, tail = 시작점. `textContent`를 비우지 않으므로
  head가 story 소스인 경로(`thread.content` 부재)에서도 story가 소실되지 않는다.
- 스킵 집합은 배치 입력 시그니처(`_skipSigByThread`)에 포함한다 — `textContent`/
  `contentFrom`만 비교하는 `_threadInputUnchanged`는 토글을 감지하지 못한다.
- 경계 금칙 교정(`_boundaryCorrection`)은 숨김 프레임을 건너뛰고 **직전 가시
  프레임**과 수행한다. 교정으로 시작점이 이동하면 사이의 숨김 프레임들도 새
  시작점에서 0자로 재배치하고 `contentFromChain`을 갱신한다.
- 토글 시 `requestThreadRelayout(id, force=true, renderSources=true)`로 재배치한다.
  `renderSources`는 "소스는 편집 파이프라인이 이미 렌더했다"는 기본 스킵을 우회해
  **숨김 해제된 프레임 자신도 DOM 재렌더**한다(누락 시 엔진에는 텍스트가 있으나
  화면은 빈칸). 한 컨테이너에 여러 스토리 문단이 있으면 전부 예약한다(마이크로태스크 합산).
- `story` 데이터(`stories[].content`)·소속·`memberIds`·lockup 레지스트리는 무변경.
  용량 감소는 체인 끝의 가시 tail에서 overset으로 나타난다(기존 tail 계약).
- 스레드 연결선(페이지·문서 레벨)은 자신 또는 조상이 숨김인 세그먼트를 생략한다
  — 숨김 프레임의 `getBoundingClientRect()`가 0이라 원점으로 선이 뻗는 것을 막는다.

### 16.7 불변식 (위반 시 구현 중단)

| # | 불변식 |
|---|---|
| V-1 | 숨김은 `children`/엔진 트리/DOM에서 **제거하지 않는다**. 제외는 (a) 페인트 (b) `printPostData` (c) 오버랩 열거 (d) 스레드 배치 (e) 편집 predicate — 5개 소비 지점의 게이트로만. |
| V-2 | 표시 문서의 직렬화는 기능 도입 전과 byte 동일 — omit-when-true. |
| V-3 | 가시성 판정의 단일 소스는 엔진 데이터. 새 mm 계산·판정을 DOM에 만들지 않는다. |
| V-4 | 화면 미표시 = 인쇄 미포함 = 오버랩 미참여가 항상 함께 성립. |
| V-5 | 토글은 엔진 갱신·오버레이 갱신+재렌더·편집 상태 정리·스레드 재배치를 **1회 setter 안에서** 완결한다. |
| V-6 | 숨김 프레임은 predicate 4종 + 우회 경로 전부에서 차단된다. `display:none`이 히트테스트를 막지만 id 기반 API·목록 열거·기하 마키는 명시 게이트가 필요하다. |

### 16.8 DO NOT

1. 숨김 프레임을 `children`/엔진 트리/DOM에서 제거 — 금지(V-1. round-trip 소실).
2. `HTMLElement.hidden` 프로퍼티/속성 사용 — 금지(UA `display:none`이 host 인라인
   `display`보다 약해 숨김이 뚫린다). `visible` + `_applyStyle` 조건부 display만.
3. `visible: true` 직렬화 — 금지(omit-when-true).
4. `observedAttributes`/attribute 경로 추가 — 금지(JS 프로퍼티 + 데이터만).
5. 호스트(layout-ui/pdf-gen)에서 가시성 필터링 — 금지(단일 소스는 엔진).
6. predicate에 hidden 검사 없이 LEC 사본만 게이트 — 금지(stale `editableLayout` 우회).
7. 숨김 프레임 z-order/`buildZOrderDocument` 변경 — 금지(z 부기는 유지, 선택 불가일 뿐).
8. 숨김 스레드 프레임이 텍스트를 소비하는 상태로 출하 — 금지.
9. `story`/`memberIds`/lockup 레지스트리를 토글로 변이 — 금지.
10. `getFrameVisibility` 조회 API 추가 — 금지(사이드바는 `pageData` 파생).
11. 토글 정리를 setter 밖(호스트)에 두기 — 금지(V-5).
12. 값 동일 시 이벤트 발화 — 금지(role/priority 규약).

---

## 17. 명명 스타일 해석 (Named Style Resolution — 엔진 계약)

InDesign의 "스타일 + 오버라이드" 의미론. 스타일 정의는 문서(`DocumentData.styles`)에
임베드되고 프레임은 **이름으로 참조**(`TextFrameData.styleName`)한다 — 값 복사가 아니다.
설계 전체: `./NAMED_STYLE.md`.

### 17.1 해석 단일 소스 (`foldNamedStyle`)

`src/engine/style-resolver.ts`의 `foldNamedStyle(inheritStyle, styleName, styles)`가
유일한 fold 지점이다. `resolveNamedStyle`(basedOn 체인 → 필드 병합)을 호출해
기저 inheritStyle에 명명 스타일을 덮어쓴다. 순수 함수(DOM-free)이며, 화면·PDF가
같은 해석을 공유한다(DO NOT #6).

fold는 다음 **모든** inheritStyle 생성/갱신 경로에서 적용된다 — 하나라도 빠지면
오버레이 갱신·걸침 해석·DOM 재렌더 시 명명 스타일이 증발한다:

| 경로 | 위치 |
|---|---|
| 일반 프레임 빌드 | `FrameEngine._buildTextFrameEngine` |
| 걸침 텍스트 동기화 | `FrameEngine._syncTextFrameForSpan` |
| 걸침 foreign 오버레이 적용 | `FrameEngine.applySpanForeignOverlays` |
| 걸침 foreign 오버레이 소거 | `FrameEngine.clearSpanForeignOverlays` |
| 오버레이 문맥 갱신 | `PageEngine.refreshTextFrameOverlay` |
| DOM 표시 재동기화 | `LayoutTextFrameElement._layoutStructure` |

### 17.2 캐시·메트릭 계약

- `structureUnchanged`(FrameEngine/DOM 양쪽)에 `styleName` 비교 포함 — 참조 변경 시 재주입 누락 방지.
- `TextFrameEngine.updateOverlayContext`는 inheritStyle의 `fontSize`/`lineGap`/`lineGapMode`가
  바뀌면 `_initLayoutMetrics()`를 호출해 `_lineHeight`·배치를 재계산한다 — 같은 styleName에서
  정의만 바뀐 경우(문서 재주입)에도 고착되지 않는다.
- `_computeLayoutInputHash`/`_computePrefixHash`는 effective 스타일을 소비하므로 fold된
  inheritStyle이 해시에 자동 반영된다.

### 17.3 dangling·우선순위 (7층)

- 해석 우선순위: 문서/페이지 상속 → 프레임 `styleName` → 프레임 로컬 오버라이드 → 블록 `paragraphs[b].styleName` → 블록 `paragraphs[b].paragraphStyle` → 런 `characterStyleName` → 런 인라인 `style`.
- 문단 블록별 `spaceBefore` / `spaceAfter` / `leftIndent` / `rightIndent` / `firstLineIndent` 및 `wordWrap` / `hangingPunctuation`은 `TextFrameEngine`과 `StoryEngine`이 블록 단위로 해석하며, `_computePrefixHash`와 `set paragraphs`가 캐시를 무효화한다.
- dangling(레지스트리 미등록 `styleName` / `characterStyleName`)은 정의 레이어를 건너뛰고 상위 레이어로 폴백(크래치 금지).
- `DocumentData.styles`/`colors`는 omit-when-empty — 미사용 문서 byte-identity 보존.

검증: `scripts/verify-named-style.mjs`(63)·`verify-named-style-browser.mjs`(21).

---

## 18. 재단 여백(bleed) · 출력 모드 (엔진 계약)

> 재단 여백(bleed)·출력 모드의 엔진·DOM 계약을 정리한다. (구 설계서 `bleed-and-spread-output.md`는 구현 완료 후 본 절로 흡수·제거됨)

### 18.1 데이터 모델 (단일 소스)

- `PageData.bleedTop/Right/Bottom/Left` — 면 4면 재단 여백(mm). **omit-when-zero** — 0·음수·비숫자는 직렬화에서 키를 방출하지 않는다 (T1·T8).
- `DocumentData.bleedTop/Right/Bottom/Left` — **새 페이지 추가 시 기본값** (`padding*`와 동일한 생성-시 복사 원본). 엔진·pdf-gen은 **페이지 필드만** 읽는다.
- `DocumentData.outputMode?: 'pages' | 'spreads'` — 출력 모드 단일 소스 (T10). `undefined`면 기본 `'pages'`, 키 미방출. 명시 `'pages'`는 사용자 설정값으로 보존.
- `normalizeDocumentData`가 문서·**각 페이지**의 bleed를 `normalizeBleedQuad`로 정규화하고(음수·비숫자 소거), `outputMode`는 `'pages'|'spreads'` 외 값을 소거+warn한다.

### 18.2 유효 bleed 해석 (단일 함수)

`resolveEffectiveBleed(page, { spreadsMode?, innerEdges? })` (`src/engine/bleed.ts`, DOM-free):

- 기본: `{ top: page.bleedTop ?? 0, … }` — 음수·NaN은 0 클램프.
- `spreadsMode` + `innerEdges`(`'left'|'right'`)의 변은 **접힘**이므로 0으로 강제 클램프 + 원값 > 0이면 warn 1회 (§1.2 모순 설정).
- 편집 표시(containment·가이드)와 PDF 박스·오프셋이 **같은 함수를 소비**한다 — 화면/출력 단일 소스.

### 18.3 좌표 불변 (T2)

bleed는 **레이아웃 좌표를 바꾸지 않는다.** 페이지 루트는 trim(`width/height`) 크기 그대로, 프레임·스팬·printPostData 좌표는 trim 로컬. bleed는 오직 (1) 편집 표시(containment 완화 + 가이드), (2) pdf-gen 박스·오프셋 계산만 소비한다. **페이지 리사이즈·재배치 금지, 엔진 좌표에 bleed 오프셋 주입 금지** (§11 DO NOT 1·2).

### 18.4 편집 표시 (DOM)

- **containment 완화 단일 소스** (`page.element.ts` `_refreshContainment`): `spanActive || bleedActive`면 `contain: 'style'`(스팬 경로가 검증한 값), 아니면 `'layout paint style'`. `_bleedActive`는 `resolveEffectiveBleed(page)` 4면 중 하나 > 0이면 true — 가이드 토글과 무관 (T3 콘텐츠는 항상 밴드까지 표시).
- **가이드 요소 — trim 실선** (`page.element.ts` `_renderBleedGuide`): `bleedGuideVisible === true` + bleed > 0일 때만 렌더. 면(페이지) 단위 trim(재단) 실선만 그린다. z는 `Z_INDEX_BLEED_GUIDE = 0`(배경 레벨), `pointer-events: none`. 출력 모드를 `setSpreadsBleedMode`로 전달받아 spreads 모드의 접힘 변은 trim 실선을 생략한다(접힘은 재단하지 않음).
- **가이드 요소 — bleed 점선** (`document.element.ts` `_syncSpreadBackdrops`): 스프레드(행) 단위 종이 블럭 경계 = trim + 행 내 최대 bleed, 점선을 바깥 경계에 그린다. bleed를 편집 영역(문서 경계) 안에 담기 위해 `_layoutPageOrder`가 **전역 bleed 오프셋**(전 면 최대 bleed)만큼 페이지·backdrop을 이동하고 문서 `:host` 크기를 확장한다 — bleed가 바깥으로 삐져나가지 않는다(§18.3 좌표 불변 — 페이지 **trim 크기**는 그대로, bleed는 표시 전용 이동·확장). backdrop 컨테이너는 `<slot>` 앞(배경 레벨)에 두어 페이지 아래에 페인트된다. `bleedGuideVisible` 토글 시 `_syncSpreadBackdrops`가 점선을 켜고 끈다.
- **전파** (`document.element.ts`): 새 페이지 생성·`appendChildData`·`unparkPage`에서 `bleedGuideVisible`/`visibleGuide`를 페이지로 동기화 (C-2 — 생성 후 토글 재적용 누락 방지).

### 18.5 문서 요소 화이트리스트 (유실 경고)

`LayoutDocumentElement`는 `_layoutStructure()`가 `normalizeDocumentData({...})` 화이트리스트로 엔진 데이터를 재조립하므로, `outputMode`·문서 bleed 4면이 화이트리스트·`set data` 필드 할당·`_rawData()`에 빠지면 **`this.layout()`이 `_engine.data`를 덮어쓸 때 증발**한다 (C-1). 세 지점 모두 omit-when-zero/undefined 계약을 지켜야 한다.

### 18.6 pdf-gen

- `pages` 모드: 면 = PDF 페이지 1개. 박스 `MediaBox=BleedBox=trim+bleed`, `TrimBox=trim`, 콘텐츠 `(bL, bT)` 1회 이동. 스팬 스니펫 클립은 페이지 박스(= bleed 박스)를 그대로 따르므로 자동 확장 (T4·T5).
- `spreads` 모드: 행 = PDF 페이지 1개. 내부 경계 무클립(연속), 바깥에만 bleed. 스니펫은 **소유 면 복사본 1개만** 배치(중복 금지), z는 `renderZIndex` 규칙 재사용 (T6).
- 모드 판정은 `DocumentData.outputMode ?? 'pages'` — pdf-gen 호출부 인자·운영 정책 없음 (T10).

### 18.7 DO NOT

- 페이지 요소 리사이즈·재배치 금지 (trim 불변).
- 엔진 좌표계에 bleed 오프셋 주입 금지 (pdf-gen 변환 계층에서만).
- `outputMode`/bleed 키 무조건 방출 금지 (omit-when-zero/undefined).
- spreads 모드 스니펫 N회 배치 금지 (소유 면 복사본 1개).
- 원본 postData 행 concat 금지 (`lastType` 캐리 오염 — `buildDrawUnits` 단위 병합).
- 새 z 규칙 금지 (`renderZIndex` + 안정 정렬 재사용).

검증: `scripts/verify-bleed-guide.mjs`(표시·containment·위치 불변·S11 round-trip) · pdf-gen `bleed-and-spread.test.ts`(S3~S7 — 박스·오프셋·스니펫).

---

## 19. 마스터 페이지(Parent Page) · 동적 변수 · 스프레드 대칭 여백/도련

> 상세 전체 명세는 [`MASTER_PAGE.md`](./MASTER_PAGE.md)를 참조한다.

- **마스터 투영 및 변수 조판 (`src/engine/master-resolver.ts`, `page-order.ts`)**: `DocumentEngine.layout()`이 `_ensureAutoThreads()` 직전에 `_resolveMasterPages()`를 실행하여 `basedOnMasterId` 상속 체인을 합산한 `_masterProjected: true` 프레임을 `PageEngine`에 투영하고, `resolvePageEffectiveNumbers`/`resolvePageEffectiveSections` 기반 `PageVariableContext`를 `TextFrameEngine.updateVariableContext()`로 전파한다(`variable` 런 미사용 문단은 `WeakMap` 캐시 무효화 0회). `PageEngine.printPostData`는 `underlay` 마스터 → 일반 프레임 → `overlay` 마스터 순으로 정렬 방출한다.
- **오버랩 단방향 규칙 (`src/engine/overlay-filter.ts`)**: 투영 마스터 프레임은 일반 프레임을 회피하지 않으며, 일반 프레임은 투영 마스터 프레임을 항상 회피한다.
- **마스터 순수 편집 연산 (`src/engine/master-ops.ts`)**: 생성·수정·복제·삭제·적용(`applyMasterToPages`)·일괄/개별 잠금 해제(`overrideMasterFrameOnPage`/`overrideAllMasterFramesOnPage`, `allowMasterOverride === false` 차단)·분리(`detachMasterFrameOnPage`, `detachedMasterFrameIds`)·내용 유지 레이아웃 재적용(`reapplyMasterPreservingContent`)·Primary Flow 연결(`setMasterFramePrimaryFlow`/`connectPrimaryTextFlow`)·마스터 캔버스 뷰 변환(`buildMasterEditViewData`/`mergeMasterCanvasData`)을 제공한다.
- **스프레드 대칭 여백·도련 (`src/engine/spread-facing.ts`)**: 물리 `paddingLeft/Right`, `bleedLeft/Right` 저장 구조를 유지한 채, `spreadPages === 1`(좌/우) ↔ `spreadPages >= 2`(안쪽/바깥쪽) 1:1 무손실 매핑, `resolveFacingSide`(2면 및 3면 이상 제본선 판정), 구조 연산·문서 설정 전환 시 `syncDocumentSpreadMargins`(마스터 상속 vs `marginOverridden` 로컬 보호), 다중 페이지·마스터 슬롯 규격 적용(`applyPageSpecToPages`/`applyPageSpecToMaster`), 삽입 착지 슬롯 계산(`resolveInsertedPageSlotPos`)을 제공한다.

---

## 20. 모서리 둥글기 (Corner Radius — 엔진 · DOM · 오버랩 · 인쇄 계약)

> 모서리 둥글기(`borderRadius`)의 데이터·기하·텍스트 조판·오버랩 회피·DOM/이미지 클리핑·PDF 인쇄 계약을 정리한다. (구 설계서 `docs/CORNER_RADIUS_IMPLEMENTATION_PLAN.md`는 구현 완료 후 본 절로 흡수·제거됨)

### 20.1 데이터 모델 및 직렬화 계약 (`omit-when-zero`)

- **프레임 전용 속성**: `FrameData.borderRadius?: FrameBorderRadius` (단위: `mm`). `TextFrameData`·`ImageData`에는 중복 저장하지 않는다.
- **타입** (`src/types/layout/frame.type.ts`):
  - `FrameBorderRadius = number | { tl?: number; tr?: number; br?: number; bl?: number }`
  - `ResolvedCornerRadii = { tl: number; tr: number; br: number; bl: number }`
- **정규화 단일 소스** (`normalizeBorderRadius`, `src/engine/corner-radius.ts`):
  - 유한 양수만 유효하며 µm 정밀도(`1/1000 mm`)로 반올림하고, `0`/음수/비유수는 `0`으로 정리한다.
  - **omit-when-zero**: 4모서리가 모두 `0`이면 `undefined`를 반환하고 `FrameEngine._normalizeOptionalFields`가 `borderRadius` 키를 삭제한다(기존 문서와 100% 바이트 동일).
  - 4모서리가 동일한 양수이면 단일 `number`로 축약하고, 서로 다르면 `> 0`인 모서리 키만 포함한 객체로 정규화한다.
- **대칭 반전**: `FrameEngine.flipLayout(axis)`는 `flipBorderRadius`를 통해 가로 반전 시 `tl↔tr`·`bl↔br`, 세로 반전 시 `tl↔bl`·`tr↔br`를 스왑한다.

### 20.2 유효 반경 클램핑 · 패딩 내측 기하 (`src/engine/corner-radius.ts`)

- **CSS Level 3 코너 중첩 축소** (`resolveEffectiveCornerRadii(borderRadius, widthMm, heightMm)`):
  인접 두 모서리의 반경 합이 변 길이($W$ 또는 $H$)를 초과하면 모든 반경에 동일 비례 계수 $f = \min(1, W/(r_{\text{tl}}+r_{\text{tr}}), W/(r_{\text{bl}}+r_{\text{br}}), H/(r_{\text{tl}}+r_{\text{bl}}), H/(r_{\text{tr}}+r_{\text{br}}))$를 곱해 원호 겹침을 방지한다. (`FrameEngine.effectiveCornerRadii`)
- **동심 내측 반경** (`resolveContentCornerRadii(effectiveOuterRadii, padding)`):
  프레임 안쪽 여백 $(P_T, P_R, P_B, P_L)$이 적용된 콘텐츠 영역(`contentAbsRect`)의 유효 클리핑 반경은 각 모서리의 인접 패딩 최솟값을 차감한 $R_{\text{in},k} = \max(0, R_k - \min(P_x, P_y))$를 사용한다. (`FrameEngine.contentCornerRadii`)

### 20.3 내부 텍스트 조판 인셋 (`TextFrameEngine`)

- `TextFrameEngine._createLineWithParts`는 부모 프레임(`_data.parentEngine`)의 `effectiveCornerRadii`와 패딩을 바탕으로 `computeCornerLineInsetsMm`를 호출하여 현재 줄의 글자 잉크 세로 밴드 $[y_{\text{inkTop}}, y_{\text{inkBottom}}]$ ($y_{\text{inkTop}} = P_T + \text{lineRelTopMm}$, $y_{\text{inkBottom}} = y_{\text{inkTop}} + \min(\text{lineHeightMm}, \max(\text{fontSize}, \text{pendingMaxFontSizeMm}))$)에서의 좌/우 현(chord) 인셋을 산출한다.
  - 상단 모서리(`tl`/`tr`)는 가장 좁은 $y_{\text{inkTop}}$, 하단 모서리(`bl`/`br`)는 가장 좁은 $y_{\text{inkBottom}}$에서 평가한다.
  - 다단(`column > 1`)에서는 프레임 가용 구간 $[x_{\text{frameMin}}, x_{\text{frameMax}}]$을 각 단의 프레임 로컬 범위 $[P_L + \text{columnLeftOffset}, + \text{columnWidth}]$로 투영하므로 좌/우 외곽 단만 자연스럽게 인셋된다.
  - 산출된 `cornerLeftInsetMm`/`cornerRightInsetMm`은 `leftIndent`/`rightIndent`/`firstLineIndent`와 합산되어 `freeRegions`를 축소한다. 가용 폭이 최소 글자 폭 미만이면 `usableRegions`가 비어 `cover: true`를 반환하고 다음 줄로 자동 전진한다(원형·캡슐형 프레임 지원).
- **2차 패스·캐시 무효화**:
  - `verticalAlign !== 'top'`일 때 부모 프레임에 `borderRadius`가 있으면 `_layoutTextIntoColumns`가 `alignOffsetsMm` 반영 후 2차 조판 패스를 실행한다.
  - `_computeLayoutInputHash` 및 `computePrefixHashKey`(`paragraph-hash.ts`의 `cornerRadiusKey`)는 코너 반경이 0이 아닐 때만 해시에 `\x00cr:...` 세그먼트를 추가해 0일 때의 해시 바이트 동일성을 보존한다.

### 20.4 외부 텍스트 오버랩 회피 (`overlap-engine.ts` · `paragraph-overlap.ts`)

- **기하학적 오버랩 (`textWrapMode: 'frame'` 및 비이미지 프레임)**:
  `computeTextWrapSizeMm`는 `overlay.cornerRadii`가 존재할 때 `computeRoundedRectOverlaySpanMm`를 호출하여, 오버랩 간격(`textWrapOffset`)만큼 확장된 둥근 사각형과 줄 세로 밴드 $[r_1.\text{top}, r_1.\text{bottom}]$이 교차하는 실제 수평 현 구간 `[minX, maxX]`만 차단한다. 줄이 둥근 코너 바깥 빈 공간만 지나면 `NONE`을 반환한다.
- **이미지 윤곽선 픽셀 오버랩 (`textWrapMode: 'contour'` + `rgbaData`)**:
  `computeSimplePixelTextWrap`, `computeEllipseTextWrap`, `rotatedPixelTextWrap`은 `image.contentCornerRadii`가 존재할 때 `isPointInsideRoundedRectMm`로 판정해 프레임 둥근 모서리 바깥에 잘려나간 픽셀을 투명 픽셀로 간주하고 스킵한다.
- **오버레이 캐시 해시**: `overlayHashKey`는 `el.effectiveCornerRadii`가 0이 아닐 때만 말미에 `,cr:${toCornerRadiusHashKey(...)}`를 부착한다.

### 20.5 DOM · 이미지 클리핑 · PDF 인쇄 계약

- **DOM (`LayoutFrameElement`, `LayoutImageElement`)**:
  - `LayoutFrameElement` `:host`에는 `border-radius`만 설정하고 **`overflow: visible`을 유지**한다(`-4px` 리사이즈 핸들 및 `-5px` 스레드 포트가 잘리지 않도록 함).
  - 테두리는 4모서리 반경이 0일 때 기존 4개 직선 div를 유지하고, 반경 $> 0$일 때 단일 `border="rounded"` 오버레이 div로 `border-radius` + 방향별 `border*Width`를 렌더링한다.
  - 자식 `LayoutImageElement` `:host`는 `refreshParentCornerClip()`을 통해 부모의 `contentCornerRadii`를 읽어 `border-radius`와 `overflow: hidden`을 적용한다.
  - `LayoutFrameElement.set borderRadius`는 정규화·엔진 동기화·`layout()`·자식 이미지/텍스트 갱신·`scheduleRerenderAffectedTextFrames()`(하위 오버랩 텍스트 재조판)·스레드 리플로우·`framePropertyChange { property: 'borderRadius' }` 발화를 1회 setter 안에서 완결한다.
- **PDF (`PrintPostData`, `@publix/imaging`, `apps/pdf-gen`)**:
  - `FrameEngine.printPostData`는 자식 `ImageEngine.buildPrintPostData(this.contentAbsRect, clipBorderRadius)`에 `contentCornerRadii`를 전달하며, 반경이 0일 때는 `PrintPostData.clipBorderRadius` 키를 생략한다(`omit-when-zero`).
  - `@publix/imaging`의 `buildRoundedRectPdfPathOps`(`rounded-rect-path.ts`, Cubic Bézier $\kappa \approx 0.55228475$)를 공유하여 `drawBackground`, `drawBorder`, `overlayImageOnPdf`(`clip()` + `endPath()`)가 비회전/회전 모두 동일한 벡터 둥근 모서리를 출력한다.

### 20.6 DO NOT

1. `:host`(`LayoutFrameElement`)에 `overflow: hidden` 설정 금지 (리사이즈 핸들·스레드 포트 절단).
2. `borderRadius: 0` 또는 모든 모서리가 `0`인 객체 직렬화 금지 (`omit-when-zero`).
3. `TextFrameData`·`ImageData`에 `borderRadius` 중복 저장 금지 (프레임 단일 소스).
4. `borderRadius === undefined`인 문서의 해시·`PrintPostData`·PDF 연산에 신규 키/연산자 유입 금지 (바이트 동일성).

검증: `src/engine/corner-radius.test.ts` · `src/engine/text-frame-corner-radius.test.ts` · `@publix/imaging` `draw-background.test.ts`/`draw-border.test.ts` · `apps/pdf-gen` `render-pdf.test.ts`.

---

## 21. 객체 정렬·균등 분배 (Object Alignment & Distribution — 엔진 계약)

다중 프레임(단일 프레임·lockup 유닛)을 기준 박스(선택 영역/주요 오브젝트/여백/페이지/스프레드)에 대해
정렬(맞춤 6종)·분배(8종 + 고정 간격)하는 **순수 엔진 모듈**이다. 모든 수식은
`src/engine/align-distribute.ts`가 단일 소스이며 DOM/Canvas/HTMLElement를 참조하지 않는다
(`verify:engine-dom-free.mjs` 필수 통과). 편집 계층(`EditManager`)과 UI/에이전트 경로가 이 모듈을 소비한다.

### 21.1 데이터 모델 (순수 타입)

| 타입 | 값/필드 | 설명 |
|---|---|---|
| `AlignKind` | `'left' \| 'center-x' \| 'right' \| 'top' \| 'center-y' \| 'bottom'` | 맞춤 6종 |
| `DistributeKind` | `AlignKind + 'space-x' \| 'space-y'` | 분배 8종 (`space-*`는 고정 간격 시 2+유닛 동작) |
| `AlignReference` | `'auto' \| 'selection' \| 'key-object' \| 'margin' \| 'page' \| 'spread'` | 정렬·분배 기준 |
| `AlignStaticPolicy` | `'snap-grid' \| 'convert-absolute'` | static 프레임 처리 정책 (기본 `'snap-grid'`) |
| `AlignRect` | `{ left, top, width, height }` | 좌상단+크기 사각형 (mm) |
| `AlignUnitInput` | `{ unitId, kind: 'frame'\|'lockup', aabb, memberIds, position, ownerPageIndex?, ownerMarginRect?, ownerPageRect? }` | 계산 입력 유닛 (부모 로컬 또는 행 로컬 mm) |
| `AlignDeltaResult` | `{ unitId, dx, dy }` | 유닛별 이동 델타 |

- **`AlignReference` 실효 해석** (`resolveEffectiveReference`): `'auto'`는 1유닛이면 `'margin'`,
  2+유닛이면 `'selection'`, `keyObjectUnitId`가 유닛 목록에 있으면 `'key-object'`로 해석한다.
- **회전 포함 AABB**: 유닛 `aabb`는 회전 프레임의 **외접 AABB**(`rotatedAabbOf` 등가)다.

### 21.2 순수 기하 함수

- **`computeFrameLocalVisualAabb(originLeft, originTop, absWidth, absHeight, rotationDeg)`**
  — 부모 로컬 스켈레톤 공간에서 프레임 1개의 시각 AABB. `rotation === 0`이면 `{left,top,width,height}` 그대로,
  아니면 `Translate(originLeft,originTop) ∘ RotateAboutCenter(rot, w/2, h/2)`를 적용한 `rotatedAabb`.
  `PageEngine` 직계는 `absTransformS === identity`라 `frameEngine.rotatedAabbOf()`와 부동소수 오차 없이 일치한다.
- **`unionAlignRects(rects)`** — 사각형 합집합(유니온 AABB). 빈 배열은 0 박스.
- **`computeAlignDeltas(params)`** / **`computeDistributeDeltas(params)`** — 기준별 참조 박스와 유닛 AABB로
  축별 델타를 산출. `ALIGN_EPSILON_MM = 1e-4` 이하 델타는 no-op으로 간주한다.
  - `computeRefRect`: `selection`(2+유닛 유니온)/`key-object`(지정 유닛 AABB)/`spread`(공통 박스)를 담당.
    `margin`/`page`는 유닛별 `ownerMarginRect`/`ownerPageRect`로 해석한다.
  - 분배는 **결정적 안정 정렬**(X축: left/centerX/right 키 + `centerX`→`top`→원본 인덱스 타이브레이커,
    Y축 대칭) 후 등분/고정 간격을 적용한다. `spacingMm`은 `space-x`/`space-y`에서만 유효하며 앵커는
    Key Object 위치(없으면 0번)다.
- **`computeOwnerBoxes(width, height, padTop, padRight, padBottom, padLeft)`**
  — 여백(콘텐츠) 박스 `{ padLeft, padTop, width-padLR, height-padTB }`와 트림 박스 `{0,0,w,h}`의 **단일 소스**.
  행 로컬 `pageRowMarginRect`/`pageRowTrimRect`, `resolveAlignUnits`의 부모 프레임 경로, `EditManager._unitOwnerRects`
  폴백이 이 헬퍼를 공유해 공식 드리프트를 막는다.

### 21.3 static 스냅

- **`snapStaticFrameDelta(frame, dxMm, dyMm, grid)`** — `position:'static'` 불변식을 깨지 않고 mm 델타를
  가장 가까운 유효 정수 `(column, line)`으로 스냅. X/Y 모두 `|delta| <= 1e-4`면 기존 좌표를 보존한다.
  `maxCol = columnCount - width`, `maxTop = floor((editableTextHeight - fontSize)/lineHeight) - height + 1`
  (`EditManager._nudgeFrame`과 동일 공식)로 클램프.
- **`snapStaticLockupDelta` / `snapAndClampStaticLockup`** — lockup 유닛의 유니온 델타에 대해
  `(dCol, dLine)`을 1회 구한 뒤 `clampLockupDelta`로 전 멤버를 동일 델타 이동(부분 클램프 붕괴 방지).
- **`staticPolicy === 'convert-absolute'`** — 비걸침·비록업 static 프레임을 `absolute`
  (`left=relLeft, top=relTop, width=absWidth, height=absHeight`)로 전환 후 mm 델타를 적용한다.

### 21.4 문서 수준 순수 빌더

- **`buildAlignDocument` / `buildDistributeDocument`** — `DocumentData` → `{ document, changes } | null` 순수 변환.
  크로스페이지 재부모·걸침 수평 재인코딩이 필요한 경로와 Headless Node/Agent(`@publix/dto`) 호출용.
  내부에서 `buildRowTable`·`clampSpanMoveToRow`·`encodeSpanDrop`으로 면 간 재부모(`pages[from]`→`pages[to]`)와
  스팬 재인코딩을 DOM 없이 수행한다.
- **`groupFramesIntoAlignUnits` / `planAlignMemberMove`** — 유닛 해석(lockup 원자화·부분 lockup 거부)과
  멤버별 최종 좌표 계획(static 스냅/absolute 델타/재부모)의 단일 소스. `indexAllFrames`는 **페이지 직계와
  중첩 프레임(frame→frame)만** 순회하며, 표 셀(`td`) 내부 프레임은 순회하지 않는다 — td 내부 정렬은
  편집 계층 가드가 조기 거부한다(§16).
- `DocumentData`에 `lock: true` 또는 마스터 투영(`_masterProjected`) 프레임은 거부한다.

### 21.5 엣지 케이스

| 케이스 | 기대 동작 |
|---|---|
| 유닛 0개 | 빈 델타/`null` 반환 (no-op) |
| 회전 프레임 포함 | 외접 AABB 기준 정렬·분배, `frame.left += dx` 병진 등변성 유지 |
| `absolute` 프레임 자체 `paddingLeft` | 델타 가산(`frame.left += dx`)으로 이중 가감 없음 |
| `static` 프레임 | 유효 정수 `(column, line)` 스냅 + 클램프 (`convert-absolute` 명시 시 전환) |
| 부분 lockup | 거부 (`null`) |
| 서로 다른 스프레드 행 | `margin`/`page`는 각자 면 기준 허용, `selection`/`key-object`/`spread`/분배는 거부 |
| 걸침 프레임 수평 이동 | `clampSpanMoveToRow`+`encodeSpanDrop` 재인코딩, 수직은 `top`만 갱신 |
| 이미 정렬(델타 ≤ 1e-4) | 변경 없음, 호출부는 이벤트 미발행·Undo 미기록 |

### 21.6 DO NOT

1. mm 계산·배치·판정 로직을 DOM(`src/components/`)에 추가 — 금지(엔진 단일 소스).
2. 회전 프레임을 스켈레톤 `width/height` 기준으로 정렬 — 금지(외접 AABB 기준).
3. `static` 프레임을 `staticPolicy: 'convert-absolute'` 명시 없이 임의로 `absolute` 전환 — 금지.
4. 여백/트림 박스 공식을 재구현 — 금지(`computeOwnerBoxes` 공유).
5. 분배 정렬에 비결정적 키(불안정 sort) 사용 — 금지(결정적 타이브레이커 필수).
6. `td` 내부 프레임을 문서 빌더로 직접 전달 — 금지(편집 가드가 조기 거부).

검증: `src/engine/align-distribute.test.ts` · `src/edit/align-integration.test.ts` · `pnpm verify:engine-dom-free`.

---

## 22. 타원 프레임 (Ellipse Frame — 엔진 · DOM · 오버랩 · 인쇄 계약)

> 프레임 외곽 경계 형태 `FrameData.shape`(`'rect' | 'ellipse'`)의 데이터·기하·텍스트 조판·오버랩 회피·DOM/이미지 클리핑·PDF 인쇄 계약을 정리한다. 사각형 코너 원호(`borderRadius`, §20)와 달리 **직선 구간 없는 완전한 타원**(사각형에 내접, 정사각형이면 원)을 다룬다.

### 22.1 데이터 모델 및 직렬화 계약 (`omit-when-undefined`)

- **프레임 전용 속성**: `FrameData.shape?: FrameShape` (`'rect' | 'ellipse'`). `TextFrameData`·`ImageData`에는 중복 저장하지 않는다.
- **정규화 단일 소스** (`normalizeFrameShape`, `src/engine/ellipse-geometry.ts`): `'ellipse'`만 통과, `'rect'`/`undefined`는 `undefined`로 수렴.
- **omit-when-undefined**: `FrameEngine._normalizeShapeField`가 `'rect'`/`undefined`에서 `shape` 키를 삭제한다(기존 문서와 100% 바이트 동일).
- **`shape === 'ellipse'`이면 `borderRadius`는 소비되지 않는다** (데이터는 보존 — rect 복귀 시 원래 값 복원). 모든 소비 지점에서 shape 우선 분기.
- **타원 테두리는 균일 두께 단일 스트로크**: 닫힌 곡선에 면별 두께·변별 점선은 기하적으로 성립하지 않으므로, 유효 두께는 `FrameEngine.effectiveEllipseStrokeWidthMm = max(4면 두께)`를 사용하고 DOM/PDF가 동일 공식을 소비한다.

### 22.2 순수 기하 (`src/engine/ellipse-geometry.ts`)

- 타원은 항상 사각형에 내접: 외곽 `cx = left + W/2, cy = top + H/2, rx = W/2, ry = H/2`, 콘텐츠 타원은 콘텐츠 사각형(`[P_L, W−P_R] × [P_T, H−P_B]`)에 내접.
- **내부 텍스트 라인 인셋** (`computeEllipseLineInsetsMm`): 현 반폭 `halfChord = rx_c·√(max(0, 1−(dy/ry_c)²))`은 `|y − cy_c|`에 단조 감소하므로, 줄 잉크 밴드에서 가장 좁은 지점은 **중심에서 더 먼** 밴드 끝에서 평가한다. `dy ≥ ry_c`이면 `halfChord = 0`(꼭대기/바닥 접선점).
- **외부 텍스트 오버랩 회피** (`computeEllipseOverlaySpanMm`): 오버랩 간격으로 확장한 사각형에 내접하는 확장 타원(비대칭 pad는 반경 분리가 아닌 **중심 이동**)과 밴드 교차의 가장 넓은 지점(**중심에서 더 가까운** 밴드 끝)에서 현을 구한다.
- **이미지 contour 픽셀 판정** (`isPointInsideEllipseMm`): `((x−cx)/rx)² + ((y−cy)/ry)² ≤ 1`.

### 22.3 내부 텍스트 조판 인셋 (`TextFrameEngine`)

- `_getParentEllipseGeometry()`가 부모 `parentFrame.isEllipse`를 판정하고, `_createLineWithParts`는 `computeEllipseLineInsetsMm`로 좌/우 인셋을 산출해 §20.3과 동일한 `freeRegions` 축소 경로를 재사용한다.
- 해시(`_computeLayoutInputHash`/`_computePrefixHash`)는 `_getParentShapeHashKey()`(모서리/타원 통합, 비빈값일 때만 `cornerRadiusKey` 세그먼트)를 사용해 shape 변경 시 캐시를 무효화한다.

### 22.4 외부 텍스트 오버랩 회피 (`overlap-engine.ts` · `paragraph-overlap.ts`)

- `TextWrapInput.shape === 'ellipse'`이면 `computeTextWrapSizeMm`가 cornerRadii 대신 `computeEllipseOverlaySpanMm`로 현(chord) 구간만 차단한다(§20.4와 동일한 COVERS/PART 규칙).
- contour 픽셀 판정은 `image.clipShape === 'ellipse'`일 때 `isPointInsideEllipseMm`로 타원 밖 픽셀을 투명으로 간주한다(bitmap fast-path는 타원에 성립하지 않으므로 전 행 픽셀별 필터).
- `overlayHashKey`는 `el.isEllipse`일 때 말미에 `,sh:${toEllipseOverlayHashKey(W, H)}`를 부착한다.
- **회전 제약**: `computeEllipseOverlaySpanMm`는 축정렬 타원만 정확하다. 회전 오버레이는 기존 `rotatedQuadTextWrap` 쿼드 폴백(§20.4와 동일 등급)으로 판정한다.

### 22.5 DOM · 이미지 클리핑 · PDF 인쇄 계약

- **DOM (`LayoutFrameElement`)**:
  - shape가 타원이면 배경·테두리·placeholder 외곽선을 단일 `svg[data-ellipse-overlay]`(shadow root slot 앞)로 렌더링한다. `:host`에 `clip-path`를 걸지 않는다(리사이즈 핸들·스레드 포트 절단 방지).
  - `:host` 배경은 `transparent`로, 테두리는 `t/2` 내측 축소 타원 중심선 스트로크(`stroke-width = t·ppm`)로 그린다. dash 계수는 PDF `getDash`와 동일(`dashed [3t,1.5t]` / `dotted [t,t]`).
  - 자식 `LayoutImageElement`는 `refreshParentShapeClip()`으로 `clip-path: ellipse(50% 50%)`를 적용하고 `borderRadius` 클리핑을 해제한다(shape 우선).
  - `LayoutFrameElement.set shape`는 정규화·엔진 동기화·`layout()`·자식 갱신·`scheduleRerenderAffectedTextFrames()`·`framePropertyChange { property: 'shape' }` 발화를 1회 setter 안에서 완결한다.
- **PDF (`PrintPostData`, `@publix/imaging`, `apps/pdf-gen`)**:
  - `FrameEngine.printPostData`는 자식 이미지에 `clipShape: 'ellipse'`를 전달하고 `PrintPostData.clipShape` 키를 방출한다(사각형이면 생략 — omit-when-undefined). `clipBorderRadius`와 상호 배타(shape 우선).
  - `@publix/imaging`의 `buildEllipsePdfPathOps`(`ellipse-path.ts`, `BEZIER_ARC_KAPPA` 재사용, 직선 구간 없음)를 공유하여 `drawBackground`(fill), `drawBorder`(균일 스트로크 + dash), `overlayImageOnPdf`(`clip()` + `endPath()`)가 동일한 타원 벡터를 출력한다.

### 22.6 DO NOT

1. `:host`(`LayoutFrameElement`)에 `clip-path` 직접 적용 금지 (리사이즈 핸들·스레드 포트 절단).
2. `shape: 'rect'`/`undefined` 직렬화 금지 (`omit-when-undefined`).
3. 타원 테두리에 면별 두께·변별 점선 구현 금지 (균일 두께 단일 스트로크 계약).
4. `TextFrameData`·`ImageData`에 `shape` 중복 저장 금지 (프레임 단일 소스).
5. `shape` 미지정 문서의 해시·`PrintPostData`·PDF 연산에 신규 키/연산자 유입 금지 (바이트 동일성).

검증: `src/engine/ellipse-geometry.test.ts` · `src/engine/frame-ellipse.test.ts` · `src/engine/text-frame-ellipse.test.ts` · `@publix/imaging` `ellipse-path.test.ts` · `apps/pdf-gen` `ellipse-frame.test.ts` · `@publix/layout-editor` `layout-element-ellipse.test.ts`.

---

## 23. 독립 직선 프레임 (`shape: 'line'`, `lineStyle`)

### 23.1 데이터 계약 & 직렬화

- **`FrameData.shape` (`FrameShape`)**: `'rect' | 'ellipse' | 'line'`. `'rect'`/`undefined`는 키를 생략한다(`omit-when-undefined`).
- **`FrameData.lineStyle` (`FrameLineStyle`)**: `{ strokeWidth?, strokeColor?, strokeStyle?, lineCap?, startArrow?, endArrow?, arrowScale? }`.
  - **omit-when-default 직렬화**: `shape !== 'line'`이면 정규화 시 `lineStyle` 키를 강제 제거한다. `shape === 'line'`일 때도 각 필드가 기본값(`strokeWidth: 0.3`, `strokeColor: 'black'`, `strokeStyle: 'solid'`, `lineCap: 'butt'`, `startArrow: 'none'`, `endArrow: 'none'`, `arrowScale: 1`)과 같으면 생략하고, 모든 필드가 기본값이면 `lineStyle` 키 자체를 생략한다.
  - 소비 측(`FrameEngine.resolvedLineStyle`, DOM, PDF, Preflight)은 항상 `resolveLineStyle(lineStyle)`로 기본값을 복원한다.

### 23.2 기하 표현 — 수평 중심선 + 회전(`rotation`)

- 부모 로컬 mm 좌표계의 두 점 $P_1 = (x_1, y_1)$, $P_2 = (x_2, y_2)$는 `endpointsToLineFrameRect(start, end, strokeWidthMm)`로 `(left, top, width, height, rotation)`에 1:1 매핑된다(`src/engine/line-geometry.ts`).
  - 프레임 로컬 공간에서 선분은 항상 수평 중심선 `(0, H/2) → (W, H/2)`이며 `height = max(strokeWidthMm, LINE_MIN_FRAME_HEIGHT_MM)`.
  - `strokeWidth` 변경으로 `height`가 바뀌어도 중심 $C$를 보존하도록 `top += (oldH - newH) / 2`로 보정하면 양 끝점 $P_1, P_2$가 흔들리지 않는다.

### 23.3 오버랩(텍스트 회피) & `PrintPostData`

- **텍스트 회피 `'none'` 고정**: `overlay-filter.ts` `getOverlayWrapMode(candidate)`에서 `candidate.shape === 'line'`이면 항상 `'none'`을 반환해 형제 문단 텍스트를 밀어내지 않는다.
- **`PrintPostData`**: `FrameEngine.isLine`일 때 `color`를 `colorRegistry.get(resolvedLineStyle.strokeColor)`로 설정하고 `backgroundColor`/`backgroundOpacity`는 방출하지 않는다. 선 프레임은 순수 벡터 리프이므로 `children`을 담지 않는다.
- **화살표·트리밍 단일 수학**: `computeArrowheadGeometry`(8종) · `computeTrimmedLineSegmentMm` · `computeLineDashArray` · `computeDoubleLineMetrics` 공식이 DOM(`frame.element.ts`)과 PDF(`@publix/imaging/src/pdf/draw-line.ts`) 간 패리티를 보장한다.

---

## 24. 객체 전체 투명도 (Object Opacity — 엔진 · DOM · 인쇄 계약)

> 구 `docs/DTP_PREVIEW_OPACITY_COLUMN_RULE_IMPLEMENTATION_PLAN.md`(Track B)는 구현·검증 완료 후 이 섹션으로 흡수·제거되었다.

`FrameData.backgroundOpacity`는 프레임 배경색의 알파만 제어한다. `opacity`는 **배경·테두리·내부 텍스트·이미지·표·자식 프레임 전체**(`shape: 'line'` 포함)에 곱연산으로 적용되는 객체 전체 불투명도다.

### 24.1 데이터 모델 및 직렬화 계약 (`omit-when-one`)

- **`FrameData.opacity?: number`** (`types/layout/frame.type.ts`) — 0~1. 생략 또는 `>= 1`이면 직렬화·`PrintPostData`에서 키를 생략한다(**omit-when-one**).
- **`PrintPostData.opacity?: number`** (`types/print/post-data.type.ts`) — 유효 누적 객체 불투명도(조상 프레임들의 `opacity` 곱 × 자기 `opacity`). 1 이상이거나 미설정이면 키 생략(기존 스냅샷 byte-identity).

### 24.2 엔진 정규화 및 전파 (`FrameEngine`)

- **정규화 유틸** `normalizeFrameOpacity(value: number | undefined): number | undefined`:
  - `undefined`/비유한수 → `undefined`; `clamped = Math.max(0, Math.min(1, value))`; `clamped >= 1 - 1e-9` → `undefined`; 그 외 `clamped`.
- **Getter/Setter**: `get opacity(): number | undefined`, `set opacity(v)` — 정규화 후 동일하면 no-op; `undefined`면 `_data`에서 키 제거 후 `_dirty`/업데이트. `data` 변경 비교와 `extractData`는 정규화된 `opacity`만 보존(1이면 생략).
- **누적 투명도 계산·`printPostData` 전파** `_buildPrintPostData(inheritedOpacity = 1)`:
  - `selfOpacity = this._data.opacity ?? 1`; `effectiveOpacity = inheritedOpacity * selfOpacity`; `effectiveOpacity < 1 - 1e-9`일 때만 `{ opacity: effectiveOpacity }` 엔트리를 프레임 자신(`line` 포함)에 부여.
  - 직계 자식 전파: `child instanceof FrameEngine` → `child._buildPrintPostData(effectiveOpacity)`(중첩 곱연산); `TextFrameEngine`/`ImageEngine`/`TableEngine` → 반환된 각 `PrintPostData` 항목(표의 `table`/`td`/셀 내부 중첩 프레임·텍스트·이미지 포함)에 `opacity`가 있으면 `item.opacity * effectiveOpacity`, 없으면 `effectiveOpacity < 1`일 때 `opacity: effectiveOpacity` 병합.
- **마스터 동기화** (`master-ops.ts`): `syncOptionalFrameField(next, masterFrame, "opacity")` 추가.
- **복제/변환**: `clone` / `extractData` / `flip` 경로에서 `opacity` 누락 없이 보존·생략.

### 24.3 DOM 렌더링 (`frame.element.ts`)

- `FrameElement`에 `_opacity?`, `get opacity()`/`set opacity()`, `getData()`/`setData()` 연동. `_applyStyle()`에서 `:host`에 `opacity: _opacity !== undefined && _opacity < 1 ? String(_opacity) : ''` 적용.
- **트레이드오프**: `:host` `opacity`는 CSS 스펙상 배경·테두리·SVG 타원/선·내부 텍스트·이미지·자식 프레임을 하나의 오프스크린 그룹으로 합성해 내부 요소 간 이중 블렌딩이 없다. 단 Shadow DOM의 `.resize-handle`·스레드 포트도 함께 반투명해지므로, 매우 낮은 `opacity` 선택 시 핸들 가시성은 선택 상태(`:host([selected])`)에서 별도 최소 외곽선 유지 등으로 보완한다.

### 24.4 PDF 렌더링 (1차 전략 — `@publix/imaging` + `apps/pdf-gen`)

- 기존 3패스(`drawBackgroundItems` → `drawImageItems` → `drawBorderTextItems`)를 유지하며, 각 드로잉 프리미티브에 `ExtGState`(`/ca` fill alpha, `/CA` stroke alpha)를 일관 적용한다. 프레임 단위 Transparency Group Form XObject 합성은 블렌드 모드/드롭 섀도우 도입 시 일괄 전환한다(1차 방식은 프레임 내부 요소끼리 겹칠 때 미세 투과 가능).
- 공용 헬퍼 `buildOpacityGraphicsStateOperator(page, fillAlpha, strokeAlpha = fillAlpha)`: `fillAlpha >= 1 && strokeAlpha >= 1`이면 `null`(기존 무투명 PDF 스트림 **byte-identical**); 그 외 `page.doc.context.obj({ Type: 'ExtGState', ...(fillAlpha < 1 && { ca: fillAlpha }), ...(strokeAlpha < 1 && { CA: strokeAlpha }) })` 등록 후 `setGraphicsState(key)` 반환.
- 드로잉 함수 확장(`opacity?: number` 옵셔널 파라미터, 생략/`>= 1` 시 기존 경로 100% 불변): `drawBackground`(이미 지원 — `effectiveOpacity = (backgroundOpacity ?? 1) * (postItem.opacity ?? 1)`), `drawBorder`(`DrawBorderConfig.opacity` — `pushGraphicsState()` 직후 삽입), `drawLine`, `drawTextDecoration`, `drawTableBorderEdges`/`drawDiagonals`, `overlayImageOnPdf`(`OverlayConfig.opacity` — `rotated`/비회전 분기 모두), `drawTextFrameChars`(`opacity` — `opacity < 1`이면 글자 루프를 `pushGraphicsState()`+`setGraphicsState`+`popGraphicsState()`로 감싸 1회 설정).
- `merge-pdfs.ts`가 페이지 리소스(`ExtGState`) 병합 시 보존하는지 기존 `merge-pdfs.test.ts`로 확인.

### 24.5 DTO · 편집기 UI

- `packages/dto/src/agent/layout-op.schema.ts`: `FrameSetPropsOpSchema`/`FrameCreateOpSchema`에 `opacity: z.number().min(0).max(1).optional()`; `tool-catalog.ts`의 `frame.setProps`/`frame.create` 설명에 `opacity` 문서화.
- `@publix/layout-editor`: `frame-style-dialog.tsx`(전체 투명도 슬라이더/숫자 입력, 기존 `배경 투명도`와 라벨 구분) · `frame-ribbon-group.tsx` · `layout-editor-utils.ts`/`editor-commands.ts`(다중 선택 공통값 추출, `opacity` 변경 및 undo/redo 연동) · `layout-frame.tsx`(`opacity` prop).

### 24.6 DO NOT

1. `opacity === undefined || opacity >= 1`인 기존 문서의 직렬화 JSON·`PrintPostData`·PDF에 신규 키/연산자를 유입 금지 (byte-identity — `omit-when-one`).
2. `backgroundOpacity`와 `opacity`를 혼용 금지 — `backgroundOpacity`는 배경 알파, `opacity`는 전체 곱연산이며 PDF 호출 측에서 `(backgroundOpacity ?? 1) * (postItem.opacity ?? 1)`로 곱한다.
3. 누적 투명도를 `extractData`에 기록 금지 — 누적은 `printPostData` 전파에서만 산출한다.
4. `opacity >= 1`인 프레임에 `ExtGState` 오퍼레이터를 방출 금지 (무투명 PDF byte-identical 유지).

검증: `packages/layout-element/src/engine/frame-opacity.test.ts` · `apps/pdf-gen/src/document-pdf/frame-opacity.test.ts`.

---

## 25. 이미지 콘텐츠 반전·개별 회전 (Image Content Transform — 엔진 계약)

> **통합 기록**: 본 섹션은 `docs/IMAGE_TRANSFORM_DESIGN.md`(이미지 좌우/상하 반전 `flipX`/`flipY` 및 프레임 독립 개별 회전 `rotation` 설계·작업 분할)를 구현·검증 완료 후 흡수 통합한 것이다(2026-12-06). 설계 원문의 작업 단위(WU-1~8)는 구현 완료로 소멸하며, 아래 계약이 영속 사양이다. pdf-gen 출력 계약은 §25.6, 편집기 UI 계약은 `@publix/layout-editor` `docs/IMAGE_STYLE_EDITING.md`에 있다.

### 25.1 핵심 원칙

1. **단일 소스 — 엔진 우선 & DOM·오버랩·PDF 패리티**: `buildImageContentTransform`(`src/engine/affine-transform.ts`)이 이미지 콘텐츠 아핀 변환의 유일한 수학 정의다. `<canvas>` 렌더(`LayoutImageElement._drawImage`), 오버랩 판정(`overlap-engine.ts`/`paragraph-overlap.ts`), PDF 출력(`apps/pdf-gen`)은 모두 이 정의를 소비한다.
2. **직렬화 Byte-Identity (`omit-when-*`)**: `flipX`/`flipY`는 `false`/`undefined`일 때, `rotation`은 `0`/`undefined`/비유한수일 때 직렬화(`extractData`)·해시(`overlayHashKey`)·PDF 연산자에서 **완전 생략**한다. 기존 반전/회전 미사용 문서의 JSON·오버랩·PDF 바이트는 1바이트도 변하지 않는다.
3. **근사·중복 구현 금지**: `rgbaData` 픽셀 버퍼를 반전/회전으로 재샘플링하지 않는다 — 항상 원본 무변환 픽셀을 유지하고, 모든 기하·오버랩·렌더는 $T_{img}$로 정직하게 사상한다. `paragraph-overlap.ts` `rotatedPixelTextWrap`의 `textWrapOffset` 수평 근사를 제거하고 4방향 타원 패딩을 변환 공간에서 정직 계산한다.
4. **프레임 회전과 완전 독립**: `ImageData.rotation`(이미지 콘텐츠 개별 회전)은 `FrameData.rotation`(프레임 회전, §13)과 무관한 독립 메커니즘이다. 프레임 회전은 `FrameEngine.absTransformS`, 이미지 개별 회전은 `ImageEngine` 콘텐츠 변환이 각각 담당하며 합성 순서가 명확히 분리된다.

### 25.2 수학 모델 ($T_{img}$)

- `ImageEngine.displayRect`는 반전·회전 **적용 전** 기준 사각형 `(dx, dy, dw, dh)`(S 공간). 반전·회전은 항상 `displayRect`의 기하 중심 $(cx, cy)$ 기준:
  $$cx = absLeft + \frac{absWidth}{2}, \qquad cy = absTop + \frac{absHeight}{2}$$
- $s_x = flipX ? -1 : 1$, $s_y = flipY ? -1 : 1$. 이미지 로컬 반전을 먼저, 그 위에 개별 회전 $\theta_{img}$:
  $$T_{img} = Translate(cx, cy) \circ R(\theta_{img}) \circ Scale(s_x, s_y) \circ Translate(-cx, -cy)$$
- 행렬 성분(`x' = a x + c y + e`, `y' = b x + d y + f`), $M = R(\theta_{img}) \cdot diag(s_x, s_y)$:
  $$a = s_x \cos\theta, \quad b = s_x \sin\theta, \quad c = -s_y \sin\theta, \quad d = s_y \cos\theta$$
  $$e = cx - (a\,cx + c\,cy), \quad f = cy - (b\,cx + d\,cy)$$
- **직교성(Orthogonality)**: $s_x, s_y \in \{-1,+1\}$이므로 $M^T M = I$가 항상 성립($\det(M) = s_x s_y = \pm 1$). 기존 `inverseTransform(t)`($M^{-1} = M^T$)가 반전 포함 $T_{img}$ 및 합성 $T_{total} = T_{frameRel} \circ T_{img}$에 대해서도 **나눗셈 없이 100% 정확한 역변환**을 제공한다.
- **`isTranslationOnly(t)` 강화**: 기존 `a > 0 && |b| ≤ ε && |c| ≤ ε`는 `flipY` 단독 반전(`a=1, d=-1`)을 병진 전용으로 오판할 위험이 있다. **`t.d > 0`를 추가**해 `a > 0 && d > 0 && |b| ≤ ε && |c| ≤ ε`로 강화한다(회전 전용 행렬은 `a === d`이므로 기존 회전 동작과 100% 동일, `flipY` 단독 반전을 안전 구분). 180° 방어는 §13의 `a > 0` 게이트와 동일 취지다.
- **신규 순수 함수 `clipConvexPolygonToRect(poly, rect)`**: Sutherland-Hodgman으로 임의 볼록 사각형(회전된 `displayRect` 쿼드)을 축 정렬 사각형(`contentAbsRect`)으로 클리핑한다. `bounding-box` 모드에서 이미지 개별 회전 시 근사 AABB가 아닌 실제 보이는 클리핑 다각형을 계산하는 데 사용한다.

### 25.3 데이터 타입·엔진 계약

| 대상 | 변경 |
| --- | --- |
| `ImageData` | `flipX?: boolean`(omit-when-false) · `flipY?: boolean`(omit-when-false) · `rotation?: number`(도, `[-180, 180)`, omit-when-zero) |
| `ImageEngineData` / `ImageEngineRef` | 위 3필드 추가(ref는 `overlayHashKey`·`paragraph-overlap` 소비용) |
| `ImagePropertyName` | `'x'\|'y'\|'width'\|'height'\|'objectFit'\|'flipX'\|'flipY'\|'rotation'` |
| `LayoutImageProps`(React) | `flipX?`·`flipY?`·`rotation?` prop 전달 |

- 정규화 헬퍼(모듈 내부): `normalizeImageFlip(v)` → `v === true ? true : undefined`; `normalizeImageRotation(v)` → 비유한수/0이면 `undefined`, 그 외 `normalizeRotationDeg(v)`(`[-180, 180)`, `-0` 방지). 생성자·`set data`에서 `_data` 저장 시 적용.
- Getter/Setter: `get flipX()`/`get flipY()`(`_data.flipX === true`), `set flipX/flipY(v: boolean | undefined)`, `get rotation()`(`_data.rotation ?? 0`), `set rotation(v)`. 변경 시 `_dirty = true`(기존 `objectFit`/`x`/`y` setter 계약과 동일). `displayRect`는 변환 전 기준 rect이므로 `_displayRectDirty`는 건드리지 않는다(변환 캐시만 무효화).
- `get contentTransform(): AbsTransform` → `buildImageContentTransform(this.displayRect, this._data.flipX, this._data.flipY, this._data.rotation)`.
- `get extractData()`: 기본값(`false`/`false`/`0`)일 때 키 자체를 방출하지 않아 기존 문서와 **byte-identical**.
- `flipLayout(axis, containerWidth, containerHeight)`: `horizontal`/`both` → `flipX` 토글 + `objectFit === 'none'`이면 x 대칭 이동(`containerWidth - (x ?? 0) - (width ?? originalWidth ?? 0)`); `vertical`/`both` → `flipY` 토글 + y 대칭 이동. **단축 반전 시 `rotation = -rotation`**(거울 반전 시 각도 부호 반전).
- `FrameEngine._buildImageEngine`이 `imgData.flipX/flipY/rotation`을 `imgEngine.data`/`ImageEngine.create`에 전달하고, `FrameEngine.flipLayout` 자식 순회에 `else if (child instanceof ImageEngine) { child.flipLayout(axis, childContainer.innerWidth, childContainer.innerHeight); }` 분기를 추가한다.

### 25.4 DOM Canvas (`LayoutImageElement._drawImage`)

- Private 필드 `_flipX?`/`_flipY?`/`_rotation?`, `data` setter에서 동기화. Property getter/setter(`flipX`/`flipY`/`rotation`)는 `_updateEngine()` + `render()` + `requestRerenderAffectedTextFrames()` 호출.
- 변환이 전혀 없으면 기존 `ctx.drawImage(img, 0, 0, nw, nh, dx, dy, dw, dh)` 그대로. 변환이 있으면:
  ```ts
  ctx.translate(dx + dw / 2, dy + dh / 2);
  ctx.rotate((rotation * Math.PI) / 180);          // |rotation| > ε일 때
  ctx.scale(flipX ? -1 : 1, flipY ? -1 : 1);        // flipX || flipY일 때
  ctx.drawImage(img, 0, 0, nw, nh, -dw / 2, -dh / 2, dw, dh);
  ```
- `_rawData()`는 `flipX`/`flipY`/`rotation`을 omit-when-*로 방출.

### 25.5 오버랩 판정

합성 변환 관문: `T_img = buildImageContentTransform(displayRect, flipX, flipY, rotation)`, `T_frameRel = relativeTransform(paraTransform, el.absTransformS)`, `T_total = composeTransform(T_frameRel, T_img)`.

1. **Fast-path 1 — 무회전·무반전**: `isTranslationOnly(T_frameRel)` AND `!flipX && !flipY && |imgRotation| ≤ ε` → 기존 `img.computeTextWrap(lineRectMm)` 경로 100% 그대로(**byte-identical**).
2. **Fast-path 2 — 반전만** (`isTranslationOnly(T_frameRel)` AND `(flipX || flipY)` AND `|imgRotation| ≤ ε`): `displayRect`/`contentAbsRect` 기하 AABB는 불변(`bounding-box` 동일). `contour`는 `computeSimplePixelTextWrap`/`computeEllipseTextWrap`에 `flipX`/`flipY`를 전달해 픽셀 인덱스만 대칭 매핑(`srcPx = flipX ? rgba.width - 1 - px : px`, `srcPy = flipY ? rgba.height - 1 - py : py`) — `opaqueRowBitmap`도 동일 O(1) 조회. 4방향 타원 패딩·`cornerRadii`·`clipShape:'ellipse'` 필터가 추가 근사 없이 정확히 동작한다.
3. **일반 변환 경로 — 개별 회전(`|imgRotation| > ε`) 또는 프레임 상대 회전(`!isTranslationOnly(T_frameRel)`)**:
   - `textWrapMode === 'bounding-box'`(`transformedBoundingBoxTextWrap`): `displayRect` 4모서리에 `T_img` 적용 → S 공간 쿼드 → `contentAbsRect` 있으면 `clipConvexPolygonToRect(quad, contentAbsRect)`로 실제 보이는 다각형 $P_S$ → 각 꼭짓점에 `T_frameRel` 적용 → 문단 로컬 $P_{para}$ → 패딩(`textWrapOffset`)은 문단 로컬 좌표계에서 라인 밴드 교차 전 확장(또는 다각형 스캔라인 + `padLeft`/`padRight`)으로 정직하게 x-구간 산출.
   - `textWrapMode === 'contour'`(`transformedPixelTextWrap`, 구 `rotatedPixelTextWrap` 리팩터): `rgbaData` 없으면 bounding-box 폴백. `invTotal = inverseTransform(T_total)`로 패딩 확장 rect의 4모서리를 원본 픽셀 좌표로 역변환해 스캔 범위 결정. 각 불투명 픽셀에 대해 (1) 원본 S 좌표 → (2) `T_img` 적용 → (3) **S 공간 클리핑 검증**(`contentAbsRect`/`ellipse`/`rounded-rect`) → (4) `T_frameRel` 적용 후 문단 로컬 타원 패딩 검증. 기존 `displayRect` 공간 클램프를 S 공간 검증으로 교체해 이미지 자체 회전 시 프레임 경계 클리핑 어긋남을 100% 해결한다.
- **`overlayHashKey` 무효화**: 이미지 블록에서 `flipKey = (flipX ? ",fx:1" : "") + (flipY ? ",fy:1" : "")`, `imgRotKey = |rotation| > ε ? ",ir:" + rotation.toFixed(6) : ""`을 해시 말미에 추가. 기본값이면 빈 문자열 → 기존 해시 **byte-identical**.

### 25.6 PDF 출력 패리티 (`apps/pdf-gen`)

- `render-pdf.ts`(`drawImageItems`) → `overlayImageOnPdf`의 `image`에 `flipX`/`flipY`/`rotation` 전달(omit-when-*). `overlay-image.ts`(`ImageDisplay`)와 `image-to-pdf-snippet.ts`(`SnippetInput`)에 3필드 추가.
- `imageToPdfSnippet`: `page.pushOperators(pushGraphicsState())` 직후, `dValue`/`drawPage` **이전**에 CTM 삽입 — `translate(cxPt, cyPt)` → `rotateDegrees(-θ)` → `scale(sx, sy)` → `translate(-cxPt, -cyPt)`(snippet y-up pt, `cxPt = imageXPt + imageWidthPt/2`, `cyPt = pageHeightPt - (imageYPt + imageHeightPt/2)`). 벡터 클리핑 패스 `dValue`와 이미지 Form XObject `drawPage`가 동시에 반전·회전되고, 프레임 경계 클리핑·`clipBorderRadius`·`clipShape:'ellipse'`·프레임 `rotation`은 바깥(`overlayImageOnPdf`)에서 그대로 유지된다.
- 변환이 전혀 없으면(`!hasFlipX && !hasFlipY && !hasRot`) 연산자 미방출 → 기존 PDF 스니펫 **byte-identical**.

### 25.7 DO NOT

1. `rgbaData`를 반전/회전으로 재샘플링 금지 — 픽셀은 원본 유지, 변환은 행렬로.
2. 기본값(`false`/`false`/`0`) 문서에 `flipX`/`flipY`/`rotation` 키·연산자 유입 금지(byte-identity).
3. `isTranslationOnly`를 `d > 0` 조건 없이 `flipY` 단독 반전을 병진 전용으로 오판하는 회귀 금지.
4. 이미지 개별 회전(`ImageData.rotation`)과 프레임 회전(`FrameData.rotation`)을 합성 순서 없이 혼용 금지.
5. `textWrapOffset` 수평 근사를 재도입하지 않는다 — 4방향 타원 패딩은 변환 공간에서 정직 계산.

검증: `packages/layout-element/src/engine/affine-transform.test.ts`(직교 역변환·180°·flipY 단독·다각형 클립) · `packages/layout-element/src/engine/image-transform-overlap.test.ts`(비대칭 `flipX`/`flipY`/`rotation=45°/90°`, contour/bounding-box/none, 4방향 패딩, 프레임 회전 조합, `overlayHashKey` 무효화, 미변환 byte-identity) · `apps/pdf-gen/src/document-pdf/image-transform-print.test.ts`(cm 회전/반전 연산자 존재·미변환 byte-identity).

---

## 26. 표 행 높이 자동 확장 및 다중 페이지 표 분할

### 26.1 행 높이 자동 확장 (`heightMode: 'at-least'` / `rowSizing: 'natural'`)

- **데이터 계약 (`table.type.ts`, `frame.type.ts`)**:
  - `TableRowData.heightMode?: 'exact' | 'at-least'` (`exact`/생략 시 기존 고정 높이), `maxHeight?: number`, `keepWithNext?: boolean`, `breakBefore?: 'auto' | 'frame'`.
  - `TableData.rowSizing?: 'fit-frame' | 'natural'`, `headerRowCount?: number`, `footerRowCount?: number`.
  - `FrameData.autoHeight?: boolean`: `natural` 표의 총 높이에 맞춰 부모 프레임 높이를 자동 확장.
  - 모든 신규 필드는 `omit-when-default` / `omit-when-empty` 계약을 따라 기존 CTS 문서의 `extractData` 및 `printPostData`를 **100% byte-identical**하게 유지한다.
- **2-Pass 측정 (`table-row-measure.ts`, `table-grid-resolver.ts`, `table-engine.ts`)**:
  - `TextFrameEngine.measureContentHeightMm(availableWidthMm?)`가 `layoutText()`의 `_columnContents` 줄 높이·`spaceBefore`·`spaceAfter`를 그대로 재사용한다.
  - Pass 1에서 `colWidths` 확정 후 셀 내부 프레임 엔진을 구축하고, Pass 2(`resolveAutoRowHeights`)에서 `rowspan === 1` 셀 높이 산출 후 `rowspan > 1` 부족분을 스팬 내 마지막 `'at-least'` 행에 분배한다.
  - `TableRowData.height`는 최소/고정 설정값으로 불변 보존되며 계산된 높이는 `TableRowEngine.height` / `GridResolution.rowHeights`로 분리된다.
  - `TableEngine.isOverset`이 `true`일 때 `printPostData`는 `clipRect`를 방출(omit-when-not-overset)하여 `apps/pdf-gen` PDF 클리핑과 DOM `overflow: hidden` 패리티를 맞춘다.

### 26.2 다중 페이지 표 분할 (`TableStoryEngine`)

- `DocumentData.tableStories?: TableStoryData[]` (`{ id?, frameIds, table? }`)를 기반으로 `TableStoryEngine` (`table-story-engine.ts`)이 `DocumentEngine._layoutTableStories()` 단계에서 순수 TS로 분할을 수행한다.
- `partitionTableRows()`는 `headerRowCount` / `footerRowCount`를 매 조각 상·하단에 반복 배치하고, `rowspan > 1` 원자적 블록, `keepWithNext` 역추적(무한 루프 방지 게이트 포함), `breakBefore: 'frame'`을 처리한다.
- `TableBorderStore.sliceByRowIndices()`는 조각 행 인덱스에 맞는 수직/수평 보더 면을 추출해 기존 `drawTableBorderEdges` 파이프라인을 그대로 재사용한다.
- `DocumentEngine.getTableFragmentMeta()`, `getFragmentCellMapping()`, `commitTableStoryEdit()`, `syncTableStoryFromFragment()`가 조각 편집의 마스터 역매핑 및 Push-Forward/Pull-Back을 담당한다.

## § 29. 장문 조판 (각주·미주 — 2026-12-08)

`src/engine/footnote-layout.ts`(순수) + `TextFrameEngine.setFootnoteContext` +
`DocumentEngine._resolveFootnotes` 3계층으로 각주 조판이 수렴한다.

- **컬럼 본문 높이 한계**: 각주 영역 점유 높이 `H_fn`의 하단 한계
  (`FootnoteAreaResult.bodyMaxBottomMm`)가 배치 패스의 컬럼별 본문 높이(
  `_effectiveColumnHeightMm`)로 반영된다. 라인 생성(`_createLineWithParts`)과
  라인 경계 walk(`_cursorLineWalk`)·레이아웃 해시(`fbl:` 키)가 단일 산식을 공유한다.
  밀린 본문은 잘라내기(slice)가 아니라 **배치 입력 갱신 반복**으로 다음
  컬럼·체인 프레임의 `contentFrom`으로 자연 이월된다 (출력 변이 금지 원칙).
- **분할 간주 이월**: `carryOverOut`은 같은 스토리 체인의 다음 프레임이
  `carryFrom`(직전 프레임 엔진)에서 직접 pull-up한다 (StoryEngine 체인 순서 전제).
- **경계 진동 이월 (2026-12-08)**: 본문 트림이 각주 집합을 비우면 참조 줄 L과
  각주 f_k를 함께 후속 컬럼/프레임으로 이월한다(한계 = 마지막 유지 줄 하단,
  플랜 WU-NOTE-2 계약). 밴드가 컬럼보다 커서 본문 전체가 트림되는 경우에는
  밴드가 앵커로 삼을 참조가 남지 않으므로 본문을 유지하고 각주를 미배치로 둔다
  — 프리플라이트 `footnote-overset` 규칙의 "미배치 간주" 경고가 검출한다.
  스팬 수렴은 전 컬럼이 동일 밴드 하단을 공유하고(단일 결과 복제), 진동 이월이
  확정되면 컬럼별 푸시 한계(`pushedBodyLimitsMm`)를 적용한다.
- **이월 상태 고정 (2026-12-08)**: 가시 본문에 각주 참조가 사라진 컬럼은 한계를
  유지한 채 밴드만 비운다(컬럼 할당 회수 없음 — InDesign 컬럼 할당 계약).
  회수는 `setFootnoteContext`의 컨텍스트 변경 리셋과 `DocumentEngine._footnoteContextEngines`
  stale clear(이번 resolve에서 재무장되지 않은 엔진의 컨텍스트 해제 — 삭제 후
  stale 한계 영구 잔존 방지)가 담당하며, 주기 상태(seenLimits 재방문)는 마지막
  해석의 한계를 레이아웃에 고정(freeze-pin)해 렌더 상태와 확정 결과를 일치시킨다.
- **InDesign 기본**: 각주는 컬럼 하단(기본), `placeEndOfStoryAtBottom`은 스토리
  마지막 프레임만 본문 바로 아래. 번호는 스토리마다 재시작. `spanFootnotesAcrossColumns`
  기본 true(CC 2017+). 각주 본문 크기 기본 축소 없음(지정 문단 스타일만 적용).
- **참조 표시**: 각주/미주 참조 런의 표시 문자열은 저장 본문과
  `noteNumbers`(엔진 재산출)를 `substituteNoteReferences`로 재조정한 **레이아웃
  뷰**에서 결정한다. 폰트 크기 58.3%·위첨자 시프트 +33.3%(InDesign 표준,
  `defaults.ts`의 `NOTE_REFERENCE_SIZE_RATIO`·`NOTE_REFERENCE_BASELINE_RATIO` 상수),
  하첨자 −33.3%.
- **렌더 단일 소스**: 각주 글자·장식·구분선 기하는
  `buildFootnoteGlyphAreas`(footnote-layout.ts)가 산출하고 인쇄(paragraph-print)·
  캔버스(paragraph-canvas)·DOM(text-frame.element)이 소비한다.
- **렌더 오버플로 경계 = 배치 경계 (2026-12-12, 결함 수정)**: 캔버스
  `buildTextFrameDrawList`와 인쇄 `buildTextFramePrintPostData`는 각주 밴드로
  축소된 **본문 높이 한계**를 엔진 단일 소스(`_effectiveColumnHeightMm`·
  `_bodyColumnHeightMm` — 공개)로 소비한다. 이전에는 프레임 전체 높이
  (`parentHeight`)로 오버플로 경계를 재산출해, 각주 밴드가 본문 하단을 점유한
  상태에서 첫 오버플로 라인이 밴드 구간에 그려졌다(본문이 각주 영역 침범 —
  화면·인쇄 동시). 한계 미설정(각주 없음)이면 기존 산식과 byte-identical.
  검증: `footnote-layout.test.ts`(각주 + 본문 오버플로 → drawList·print 본문 글자
  수 = `visibleChars` — 오버플로 라인 제외 단언).
- **미주 본문 역영속(2026-12-08)**: `role: 'endnote'` 스토리는 사용자가 직접 타이핑하는
  편집 표면이다. `_writebackThreadStory`는 plain 커밋마다
  `applyEndnoteStoryTextToRegistry`(endnote-sync.ts)로 스토리 블록을
  `endnotes[].content`에 역매핑한다(제자리 identity 갱신). `syncEndnoteStories`는
  기존 스토리 블록을 역매핑해 **타이핑 본문을 보존**하고 호수 접두·항목 추가/삭제만
  재조립하며, 무변경 시 원본을 그대로 반환한다(미주 없는 문서 byte-identical 유지).
  블록 매핑은 `noteText + separator` 접두(낡은 호수는 첫 separator까지 절단)로
  새 항목을 판정하고, 노트 사이 구조적 `\n`이 만드는 빈 블록은 건너뛴다. 제한:
  미주 본문 중간의 separator 동일 문자열은 다음 항목 접두와 구별할 수 없다
  (평문 평면 모델 한계 — InDesign도 본문 텍스트로 항목 경계를 산정한다).
- 문단·오프셋 → 배치 페이지 매핑은 `document-walker.ts`(`resolveStoryBlockPageIndex`,
  `resolveStoryCharOffsetPageIndex`) 단일 소스. 토픽/마커/참조 번호 스캔과
  목차/색인 수집(`toc-engine.ts`, `index-engine.ts`, `cross-ref-engine.ts`)·
  고아 정리(`document-cleanup.ts`)도 모두 DOM-free다. 고아 정리 호출 배선:
  텍스트 토큰 삭제(`TextEditController._pruneOrphanedIfTokenRemoved`)와 호스트의
  프레임 삭제·잘라내기·페이지 제거 커밋(`use-editor-clipboard`·
  `handleRemovePagesConfirm` — 플랜 WU-0.3)이 `EditManager.pruneOrphanedLongDocEntries()`
  를 호출한다(각각 1 사용자 액션 = 1 정리 = 1 undo 스냅샷).
- **알려진 한계(표 셀 조각) — 해소·InDesign 네이티브 정합 (2026-12-09, 계획 rev2)**:
  표 스토리 조각(`TableStoryEngine`)의 각주는 **조각 프레임 하단 스트림** 소유 모델이다
  (InDesign CC 2019+ 패리티 — 표 각주는 표가 속한 텍스트 프레임 하단 스토리 스트림에
  배치되고 넘칠 때 다음 프레임으로 계속; creativepro CC 2019 리뷰, Adobe helpx "Create
  and manage footnotes" 확인 기록). 셀 하단 밴드 모델은 rev1 이행 사양으로 폐기되었고,
  standalone(비-스토리) 표 프레임에만 유지된다(InDesign의 "표를 자체 프레임에 두는"
  트릭 등가 — 셀-로컬 의미론).
  구조: `layoutTableStories`의 5번째 선택 인자 `TableStoryFootnoteSupport`(각주 재료
  묶음)를 `_resolveFootnotes` 말미 드라이버가 **1회 재실행**으로 전달하며, 이때 순차
  파이프라인(`planFootnoteFragmentStreams`)이 (1) 프레임별 남은 행 블록을 예산에 배정하고,
  (2) 배정 행을 유사-라인(bottomMm = 누적 행 하단, footnoteIds = 행 참조)으로
  `solveStreamWithFootnotes` 큐 solver(WU-F8 — 단일 `solveColumnWithFootnotes`는 텍스트
  프레임 전용으로 불변)에 넘겨 프레임 하단 스트림을 해석하며, (3) 스트림이 침식하면
  `bodyMaxBottomMm` 기준 행 예산 축소로 블록 경계 스냅을 재시도한다(상한 3회).
  블록 경계 스냅의 keepWithNext 반쪽 — 마지막 배정 블록이 keepWithNext면 다음 블록과
  함께 다음 조각 프레임으로 승격한다(parallel 경로의 역추적 가드 `fi < length − 1`는
  단일 프레임 예산 호출에서 항상 거짓이므로 순차 파이프라인은
  `partitionTableRows({ keepWithNextPopback })` 선택 옵션으로 전달한다; 마지막
  조각 프레임은 역추적하지 않는다, 기본값 경로 무변경).
  스냅 예산은 해석 분기별로 다르다 — settled(블록 ≥ 1) 해석의 `bodyMaxBottomMm`은
  프레임 하단 밴드 상한이라 **표 전체 하단(푸터 반복 행 포함)이 그 아래에 있어야
  한다**(푸터 행이 밴드를 덮는 것을 방지 — 가산 상쇄 없는 예산화), trimmed(블록 0)
  해석에서는 마지막 유지 행 하단이며 푸터는 그 아래 반복되므로 `+footerHeight`로
  partition의 `-footerHeight` 차감을 상쇄해 유지 행 집합을 보존한다.
  solver의 본문 행 pop은 반복 푸터 행도 pop할 수 있다 — pop된 푸터 행은 물리적으로
  이동하지 않으므로 그 분량은 행 유지 예산으로 돌아가고, 참조는 구제 이월로 다음
  조각 스트림에 이어진다.
  하단 앵커 계약 — 마지막 스트림 블록의 하단은 프레임 콘텐츠 하단에 정확히 닿는다
  (`bodyMaxBottomMm` = columnHeight − occupied, 이중 gap 여유 없음).
  확정 스트림은 `TableEngine.tableFootnoteArea`로 설치되며 DOM(table.element)·인쇄
  (`TableEngine.printPostData` — 표준 text-frame 엔트리 1건, `buildFootnotePrintParts`
  공유 변환)·글자 기하(`buildTableFootnoteGlyphAreas`)가 소비한다. 밴드 좌표계(프레임
  콘텐츠 박스)의 표 요소 내 원점은 `frameContentOffsetMm`(프레임 패딩 인셋)으로 함께
  노출된다 — DOM 밴드·캐럿/선택 오버레이가 같은 오프셋을 공유한다. 조각 셀은
  `suppressFootnoteArea` 문맥으로 참조 마커만 렌더한다(밴드 없음). 조각 간 carry는
  큐 solver의 이월 목록(`carryOuts`)이 다음 조각 스트림에 직접 이어지고(`isContinuation` +
  `continuationRuleAbove`; `carryOverOut`은 첫 이월의 호환 필드), solver가 이월 없이
  버린 참조 행 각주(머리/바닥글 반복 행 등)는 **구제 이월**(rescue carry — 참조 순서 그대로
  목록 병합)로 다음 프레임에 이어진다.
  스토리 단위 placed-집합이 머리/바닥글 반복 행의 초과 배치를 막는다. 각주·미주 없는
  문서는 지원 인자 없이 현행 경로 그대로(byte-identical — G4). 셀 참조 마커 문맥 주입은
  무변경 경로에서 실행되지만 `suppressFootnoteArea`로 밴드를 두지 않아 측정은
  마커 뷰만 보며, 'at-least' 행이 없는 측정 표는 문맥 주입 자체를 생략한다
  (Pass 2 게이트 동일 조건). 각주 삭제 시 stale disarm된 조각 셀은 `_resolveFootnotes`가
  즉시 plain relayout으로 커밋하고 조각 표의 스트림 상태는 해제된다.
  검출: 최종 조각까지 회수되지 못한 분할 잔여는 `TableFragmentPartition.carryOverUnplaced`
  로 노출되고 프리플라이트 `footnote-overset`이 검출한다(셀 밴드 검출 표면 유지).
  NF6 해소(2026-12-09, WU-F8/F9): (a) 다중 carry — 스트림 큐 solver
  (`solveStreamWithFootnotes`)가 직전 조각의 이월 각주 목록을 참조 순서로 큐에 채워
  넣고 최초 미완 각주를 분할, 뒤따르는 각주 전체를 후속 이월(`FootnoteCarryOver[]`)
  로 넘긴다(텍스트 프레임 단일 solver는 불변). 구제 이월도 다중 병합되며, 마지막
  조각까지 회수되지 않은 잔여는 `carryOverUnplaced.footnoteIds`로 검출된다.
  (b) row-span 블록 원자성은 본질적 제약으로 계약 고정(행 블록 경계 스냅).
  (c) 인컨텍스트 편집 — 노트 세션의 호스트가 `NoteEditHost` 연합(텍스트 프레임|
  표)으로 확장되어 조각 프레임 스트림 각주도 표 요소 shadow에서 캐럿/선택 오버레이
  캐럿 편집이 동작한다(채널은 상호 배타 — 스트림 블록 존재 시 스트림 채널만).
  커밋 경로(`setNoteBodyText` → spliceNoteContent)는 채널 무관 단일 경로.
  스트림 블록 클릭 진입 계약 — LSC(`layout-selection-controller`) 캡처 라우팅은
  `data-table-footnote-area` 표적 클릭을 소비하지 않고 통과시키며(텍스트 프레임
  밴드의 `editController` 조기 return 선례), 블록 리스너가 히트(`getTableFootnoteBlockHitFromPoint`)
  → 체인 베이스(`getFootnoteChainDisplayBase` — 연속 블록의 조각 로컬 오프셋을
  note 절대 표시 오프셋으로 승산) → `focusNote`로 진입한다. 텍스트 프레임 밴드와
  동일 게이트 — 편집 모드 밖 클릭은 `footnote-click`(다이얼로그 경로, hit 상세 포함)
  폴백을 발행한다.
  (d) `_columnBodyHeightMm` stash/restore는 측정 계약으로 유지된다.

- **노트 번호 매김 소스 정합(2026-12-10, 결함 수정)**: `computeDocumentNoteNumbers`
  (note-numbering.ts)의 occurrence 수집은 2-패스다. pass-1은 기존 `doc.pages`
  데이터 걷기(전체-children 입력에서 전량 방문 — 출력 기존과 동일), pass-2는
  `DocumentEngine.collectNoteScanSupplement` 엔진 보강(요소 경로 스냅숏처럼 중첩
  frame children이 배제된 입력에서 pass-1이 발견하지 못한 스토리·standalone
  프레임을 공급 — 결함: 통과된 번호 맵이 비어 영역 마커가 전부 "1" 폴백).
  두 패스는 `visitedStories`·`visitedFrameIds`로 중복 방문이 차단되고, pass-2의
  스토리 방문 순서는 프레임 `readingKey`(프레임 배열 레벨마다
  `[top, left, 원본 children 인덱스]`, 표 레벨 `[rowIdx, cellIdx]` —
  `collectTextFramesInReadingOrder`의 정렬 키와 동일 값 공간, 사전식 비교 ==
  데이터 걷기 DFS 순서)의 프레임 최솟값 순서다. 이 공용 순회는
  `scanStandaloneEngines`의 arm 스캔과 동일 범위이며 단일
  `_visitTextFrameEngines` 헬퍼를 공유한다.
- **커밋 시점 참조 뷰 재무장(2026-12-10, 결함 수정)**: 무장된 참조 뷰는 이전
  resolve의 번호 맵을 소유한다 — 재번호 커밋(삭제·삽입·재정렬) 직후 요소
  리콘사일(`LayoutTextFrameElement._layoutStructure`의 `existing.textContent`
  트랜스플랜트 + `textContent` 세터의 `_applyFootnoteReferenceView`)가 커밋
  컨텐츠에 **낡은 맵 뷰를 다시 적용**해 방금 커밋한 번호를 되돌린다(기존 결함
  A의 빈 맵이 우연히 이 pollution을 마스킹했다). `_commitDocumentMutation`은
  `host.data` 주입 전에 `DocumentEngine.syncNoteReferenceViews(`next`)`로 맵을
  커밋 문서 기준으로 교체한다(각주/미주 인프라가 없는 문서 no-op, 맵 동등 시
  `setFootnoteContext` 동등성 게이트가 재무장 생략).
- **미주 미러 본문 귀속(2026-12-10, 결함 수정)**:
  `mapEndnoteBlocksFromStory`의 블록 귀속은 **노트 본문(identity) 예약이 우선**
  이다 — 헤드 후보로 절단된 본문이 레지스트리 `NoteItemData.content`와 정확히
  일치하면(빈 본문 후보는 identity 신호가 아니므로 제외) 그 블록은 호수 밀림과
  무관하게 그 노트에 귀속되고, 커서 순회는 타 노트 예약 블록을 claim 금지하며
  흡수도 예약 블록에서 정지한다. 반환값은 이원화된다 — `null` = 대응 블록
  없음(**레지스트리 보존** — 신규 노트의 방금 삽입된 본문을 소각하지 않는다),
  `[]` = 빈 본문 블록(사용자의 본문 삭제, 소거 존중). `syncEndnoteStories`는
  먼저 레지스트리 기준 재빌드를 비교하고(동일 → 미러 skip, 참조 유지), 상이한
  경우(사용자 타이핑 divergence)에만 미러를 수행한다. `patchEndnoteStoryBody`의
  대상 외 `null` 매핑 노트는 레지스트리 본문을 폴백으로 사용한다.
  스레드 writeback(`applyEndnoteStoryTextToRegistry(this._data, thread, this)`)
  은 엔진을 전달받아 요소 경로에서도 미러가 동작한다(기존: 번호 맵 공백으로
  항상 skip).
- **진단**: 토큰이 구동하는 각주 측정·prefix 경로에서 번호 맵 미스는 `?? "1"/빈
  본문` 우아한 강등을 유지하되 `footnote-layout.ts`의
  `warnUnresolvedNoteNumber`(id+site warn-once, `[note-numbering]` 태그)가
  경고한다. 미참조 노트(레지스트리에 있고 본문 참조가 없는 항목)의 prefix 폴백은
  정상 상태이므로 경고하지 않는다.
- **각주 본문 기록 API — 소유 체인 재배치**:
  `DocumentEngine.updateFootnoteBody(footnoteId, content, paragraphs?)`가 각주 본문을
  기록하는 **유일한 엔진 경로**다. `this._data.footnotes`의 해당 노트를 불변 교체로
  갱신하고(즉시 `extractData`·저장·undo 스냅샷·pdf-gen 입력이 새 값을 본다), 소유
  체인(참조 토큰이 속한 스토리의 `textFrameIds` 순서 — 이월 순서)의 엔진에만
  새 `footnotesById` 맵을 재무장한 뒤 `_layoutThreads({ forceThreadKeys })`로
  재배치한다. 표 채널은 해당 표 스토리만 `_rerunTableStoryFootnotes`를 수행한다.
  재무장은 기존 맵을 제자리에서 고치지 않고 **새 맵**을 만들어 `setFootnoteContext`의
  동등성 비교가 변경을 감지하게 한다. 참조가 없는 고아 노트는 기록만 하고 배치를
  생략하며, 존재하지 않는 노트는 `false`를 돌려준다. 번호 재계산은 하지 않는다
  (본문 변경은 번호를 바꾸지 않으므로 `noteNumbers`를 그대로 쓴다). API는 DOM-free이며
  `verify-engine-node.mjs` 통과를 유지한다. 단일 소스 규율(`RULES.md` §2.14): 매니저·
  컨트롤러·호스트는 각주 본문 사본을 두지 않고 `readFootnote`/`updateFootnoteBody`로
  읽고 쓴다.
- **국소 재배치 ≡ 전체 재조립 불변식 (§9.7 엔진 절반)**: `updateFootnoteBody`의 체인 한정
  재배치 결과(`footnoteAreaResults`의 각주 글리프·구분선 기하)는 같은 데이터를 새 엔진에
  전체 `layout()`한 결과와 **같아야 한다**(mm 1e-9 허용 오차). 체인 한정이 `_resolveFootnotes`
  전체와 다른 상태를 만들면 이 단언이 실패한다 — 원인은 A-1의 재배치 범위 산정이며, 화면만
  고치지 않고 범위를 고친다. 검증: `src/engine/update-footnote-body.test.ts` (국소 ≡ 전체).
- **각주 글리프 기하의 라인 스택 + 커서 bias 주차 (phantom end 해소)**:
  `collectFootnoteGlyphAreasCore`는 블록의 라인을 순회하며 **라인 누적 top
  (`lineTopMm` += 라인 `lineHeight`)** 를 glyph·장식 rect의 블록 로컬 y에 더한다 —
  `measureFootnoteWithEngine`의 블록 높이 산출(Σ lineHeight)과 같은 라인 스택이다.
  누락되면 래핑된 노트의 모든 라인이 같은 y에 중첩되어 밴드 렌더(캔버스·DOM·인쇄)·
  캐럿·히트·선택이 라인을 구분하지 못한다(단일 소스 수정 — 모든 소비자가 함께 고쳐진다).
  라인 소속은 각 glyph의 **baseline 키(`yMm + fontSizeMm + baselineShiftMm` — 같은 라인
  내 정확히 상수)** 로 판정하고, `getFootnoteCaretRect`/`getTableFootnoteCaretRect`는
  `preferLineEnd`(본문 §6 phantom end 계약의 glyph 공간 해석)를 받아 라인 경계 offset에서
  이전 라인 마지막 glyph 우측에 주차한다(라인 중간 offset은 배치 불변 — 본문
  `getCursorPlacement`와 동일 규칙). 각주 표면 `getCursorRect`는 `bias === "end"`를
  `preferLineEnd`로 전달한다. 검증: `src/engine/footnote-layout.test.ts`(래핑 라인 스택·
  라인 경계 주차 — 구현이 옳지 않으면 실패), `src/edit/note-text-controller.test.ts`
  (표면 bias 배선). 인쇄 동일성: 화면·인쇄가 같은 엔진 산출을 소비하므로 동일 변경에서
  함께 갱신된다(`apps/pdf-gen` `footnote-pdf.test.ts` 통과 유지).
- **각주 표시 공간 = `prefix + plain` 1:1 (개행 노트 슬롯 — 2026-12-11)**:
  `collectFootnoteGlyphAreasCore`의 블록 로컬 표시 오프셋 누적(`displayAcc`)은 라인
  파트의 렌더 문자에 더해 **블록 경계의 소스 `\n` 1자 슬롯**을 계수한다
  (`endOfBlock && !endOfText` 라인). 각주 본문의 `\n`은 렌더되지 않지만 소스는
  소비하므로, 슬롯이 소거되면 표시 오프셋(`sourceOffset`·`chars`·히트
  `displayOffset`·캐럿 조회)이 note 논리 오프셋에서 개행 수만큼 앞당겨진다 —
  첫 개행 이후의 캐럿·클릭·라인·선택·체인 베이스 전반이 어긋난다. 슬롯 계수로
  표시 공간 = `noteNumberText + separator + plain` 1:1이 닫힌다(단일 문단 노트는
  슬롯 0 — byte-identical). 각주 표면은 `resolveNoteOffsetFromHit`·
  `footnoteDisplayOffsetToNoteOffset`로 이 단일 공간을 소비한다. 검증:
  `src/edit/note-text-controller.test.ts`(개행 노트 캐럿·클릭·라인 1:1 — 슬롯
  소거 시 FAIL), `src/engine/footnote-layout.test.ts`(기존 라인 스택·경계 주차).
- **각주 표면 Home/End의 시각 라인 경계 (2026-12-11)**: 각주 내비게이션
  (`text-navigation.ts` `getLogicalLineStart`/`getEndKeyOffset`)은 glyph 그룹 라인
  bounds(`NoteTextController.getLineAt`)를 블록 경계(`paragraphRangeAt`)로 클램프한
  `[start, end)`를 소비한다 — 래핑 라인의 Home/End가 문단이 아닌 시각 라인 경계로
  이동(본문 mapper 라인 walk와 동일 의미)하고, 빈 블록(엔터 전용 라인은 glyph이
  없음)은 클램프 역전 시 블록 자기 경계로 수렴한다. 검증:
  `src/edit/note-text-controller.test.ts`(래핑 Home/End·빈 블록 경계).
- **각주 컨텍스트 변경 시 drawList 캐시 무효화 (2026-12-11, 결함 수정)**: `TextFrameEngine.setFootnoteContext`는 `_layoutCache`·`_prefixCache`·`_plainTextCache`·`_styleRuns`·`_blockRanges`·`_columnBodyHeightMm`와 함께 **`_drawListCache`를 무효화**해야 한다. drawList는 `paragraph-canvas.ts`가 `buildFootnoteGlyphAreas`로 각주 글리프를 `chars`에 포함하는데, drawList 캐시 게이트(`_computeLayoutInputHash`)는 각주 본문을 키에 넣지 않는다 — 각주 본문 타이핑(컨텍스트 변경)에도 해시가 불변해 stale 캐시 히트가 난다. 무효화를 빠뜨리면 각주 타이핑이 엔진 데이터(`footnoteAreaResults`·`extractData`)에는 반영되지만 화면(canvas drawList)은 이전 본문을 다시 그린다(사용자 보고 "타이핑이 다음 렌더에서만 반영"). 인쇄(`paragraph-print.ts` → `buildFootnotePrintParts`)는 캐시 없이 `buildFootnoteGlyphAreas`를 매번 재산출하므로 영향받지 않는다. 검증: `src/engine/update-footnote-body.test.ts`(drawList 캐시 무효화 회귀 — 무효화 제거 시 FAIL).
- **각주 빈 라인(개행만 있는 라인) 기하 (2026-12-11, 결함 수정)**: 각주 본문의 빈 라인(`\n`만 있는 블록)은 glyph이 없으므로 기존 glyph 기반 소비자(캐럿·클릭·내비게이션)가 인식하지 못했다. `collectFootnoteGlyphAreasCore`는 이제 `FootnoteGlyphBlock.emptyLines`에 빈 라인의 **표시 오프셋(`\n` 슬롯 — 체인 로컬)·위치(`xMm`/`yMm`/`heightMm`)** 를 기록한다. 소비자: (a) `getFootnoteCaretRectFromAreas`는 display 오프셋이 빈 라인 슬롯과 일치하면 그 라인 시작(컬럼 왼쪽)에 캐럿을 배치(다음 라인으로 넘기지 않음), (b) `getFootnoteBlockHitFromAreas`는 클릭 y가 빈 라인의 `[top, top+height]`(±1e-6 mm)에 닿으면 그 `\n` 슬롯으로 매핑, (c) 각주 표면 `getLineAt`은 빈 라인을 0폭 논리 라인으로 돌려줘 위/아래 이동이 빈 라인을 건너뛰지 않는다. 인쇄는 빈 라인에 glyph가 없어 영향받지 않는다. 검증: `src/engine/footnote-layout.test.ts`(빈 라인 기록·캐럿·클릭), `src/edit/note-text-controller.test.ts`(빈 라인 위/아래 이동·캐럿 rect).
- **각주 개행 슬롯 bias 무관 주차 + 라인 밴드 목록 (2026-12-11, 결함 수정)**: 렌더 라인(빈 라인 제외)이 소유한 개행 `\n` 슬롯을 `FootnoteGlyphBlock.newlineSlots`(체인 로컬 표시 오프셋)로 기록하고, `getFootnoteCaretRectFromAreas`는 표시 오프셋이 이 슬롯이면 **bias와 무관하게 이전 라인 마지막 glyph 우측**에 주차한다 — 본문 `TextFrameEngine.getCursorPlacement`의 개행 경계 예외와 동일 계약. glyph 탐색(`sourceOffset >= displayOffset`)은 렌더 문자만 보므로 이 규칙이 없으면 라인 끝 주차 커서(라인 끝 클릭·End 주차)가 개행 뒤 "다음 보이는 glyph" 좌측으로 빠지고, 그 next가 빈 라인을 건너면 두 줄 아래에 그려진다(사용자 보고 "라인 끝 클릭·엔터 커서가 엉뚱한 라인"). 수직 이동은 `enumerateFootnoteNoteLines`/`enumerateTableFootnoteNoteLines`의 라인 밴드 목록(glyph baseline 키 그룹 + 빈 라인 0폭 밴드 — 표시 공간 `prefix+plain` 1:1을 연속 분할)의 인접 인덱스 이동으로 재작성했다(`NoteTextController._computeVerticalNoteOffset` — carry 공식은 본문과 동일 `min(offset − lineStart, targetPastLast − targetStart)`; 본문 오프셋 공간 클램프 포함). 개행 슬롯 주차는 인쇄를 바꾸지 않는다(인쇄는 glyph 기하를 소비). 검증: `src/engine/footnote-layout.test.ts`(개행 슬롯 bias 무관 주차 — 무효화 시 FAIL), `src/edit/note-text-controller.test.ts`(라인 끝 주차 캐럿 렌더 + 중간/끝 엔터 커밋·캐럿).
- **각주 문장 끝 빈 줄(endOfText 라인) 기록 — 마지막 라인 끝 엔터 커서 주차 (2026-12-12, 결함 수정)**:
  문장 끝 trailing `\n`은 엔진 조판에서 **endOfBlock=false, endOfText=true인 빈 라인**(파트 0, 표시 슬롯 소모 0)을 만들고 밴드는 그 높이를 배려하지만, 기존 빈 라인 기록 게이트(`endOfBlock === true && endOfText !== true`)가 이 라인을 놓쳤다. 기록이 없으면 "마지막 라인 끝 엔터" 직후 문단 길이 커서가 emptyLines 매치도 glyph 탐색도 실패해 past-end 폴백(마지막 glyph 우측)으로 엔터 이전 위치에 머무르고(사용자 보고 "라인끝 엔터 커서 미이동"), 그 상태의 타이핑은 논리 위치(빈 줄 앞)에 삽입되어 캐럿과 화면이 어긋난다(사용자 보고 "라인 앞 타이핑이 엉뚱한 곳에 입력"). `collectFootnoteGlyphAreasCore`는 이제 이 라인을 `FootnoteGlyphBlock.emptyLines`에 기록한다(체인 로컬 시작 오프셋 = 이전 라인 `\n` 슬롯 + 1 — 표시 공간 `prefix + plain` 1:1 불변, 슬롯 계수 변경 없음). 표시 슬롯을 소모하는 라인(공백 전용 등)은 여전히 기록하지 않는다 — 그때 past-end 주차(마지막 glyph 우측)가 정확하다. 소비자(캐럿·클릭·`getLineAt`·라인 밴드 목록)는 기존 빈 라인 경로를 그대로 소비 — 코드 변경은 기록 한 곳. 인쇄는 glyph를 소비하므로 영향 없음. 검증: `src/engine/footnote-layout.test.ts`(빈 줄 기록·past-end 캐럿·클릭·라인 목록 — 기록 제거 시 FAIL), `src/edit/note-text-controller.test.ts`(마지막 라인 끝 엔터 커밋·캐럿 주차, 빈 줄 앞 타이핑, 빈 줄 클릭 — 결함 코드에서 FAIL).
- **각주 레지스트리 — 문서 재조판의 엔진 단일 소스 (2026-12-11, 결함 수정)**: `LayoutDocumentElement._layoutStructure`는 장문 레지스트리(`footnotes`/`endnotes`/`tocStyles`/`indexTopics`/`textAnchors`/`crossReferences`/`crossReferenceFormats`/`tocInstances`/`indexMarkers` + 옵션 3종)를 **엔진이 존재하면 `engine.data`에서** 읽고, 엔진 미생성 시에만 요소 스냅샷(`_longDocData`)을 읽는다(`tableStories`의 기존 engine-first 계약과 동일). 노트 본문 커밋(`updateFootnoteContent` → `engine.updateFootnoteBody`)은 엔진만 갱신하므로, 문서 재조판이 요소 스냅샷을 퍼 올리면 커밋 본문이 revert되어 엔터 직후 빈 라인·라인 앞 타이핑이 커밋과 함께 유실되었다(실측: layout 후 `"첫째줄\n\n둘째줄"` → `"첫째줄\n둘째줄"` — 커서 슬롯 소실로 "커서가 엔터 전 위치에 머무름"). 검증: `src/edit/note-text-controller.test.ts`(엔터 빈 라인·라인 앞 타이핑 × docEl.layout 생존 — 스냅샷 읽기 복원 시 FAIL).
- **각주 캐럿 빈 줄 조회의 각주 범위 한정 (2026-12-14, 결함 수정)**: 각주 표시 오프셋(`sourceOffset`·`emptyLines`·`newlineSlots`)은 **각주별로 0에서 시작**한다(`collectFootnoteGlyphAreasCore`의 `blockBase`가 footnoteId 키 — 첫 블록 base 0). 같은 텍스트 프레임·표 스트림 밴드의 각주들은 표시 오프셋 공간이 겹치는데, `getFootnoteCaretRectFromAreas`의 빈 라인 조회만 전 블록을 순회해 각주 ID를 걸러내지 않았다(개행 슬롯·타이핑 bias 조회는 걸러냈다). 다른 각주의 빈 줄(빈 문단 `\n\n`·끝 Enter가 만든 문장 끝 빈 줄)의 표시 오프셋이 현재 커서의 표시 오프셋과 같으면 그 빈 줄 위치가 캐럿 rect로 반환되었다 — 논리 오프셋·내비게이션·입력은 각주 범위 조회를 쓰므로 정상이고 **캐럿(과 그 rect를 따라가는 textarea 앵커)만 다른 각주의 줄에 그려지는** 결함(사용자 보고 "키보드 이동 중 다른 라인에 커서가 그려지고 실제로는 이동하지 않음"). 빈 라인 조회는 이제 `blk.footnoteId === footnoteId` 블록으로 한정한다(텍스트 프레임·표 스트림이 쓰는 공유 코어 한 곳). 인쇄는 캐럿 함수를 소비하지 않아 영향이 없다. 검증: `src/engine/footnote-layout.test.ts`(타 각주 빈 줄·끝 Enter 충돌 시 자기 glyph 위치 — 한정 제거 시 FAIL; 자기 빈 줄 주차 유지), `src/engine/table-story-footnote.test.ts` NF-caret(표 스트림 — 한정 제거 시 FAIL).

### § 29.1 자동 목차(TOC) — 2026-12-16

- **스냅샷 단일 소스 및 북마크 기본값 비대칭**: 생성·갱신 시 `TocInstanceData.generatedEntries`
  (`text`·`level`·`pageIndex`·`textRange`)를 기록한다. PDF 북마크(`/Outlines` — `resolveTocOutlineNodes`가
  스냅샷 우선·레거시 재수집 폴백으로 제공)와 항목 하이퍼링크(`/Link /GoTo`)는 화면 목차 텍스트와
  **같은 스냅샷**을 읽는다 — 내보내기 시점 재수집 불일치(C-14)를 없앤다.
  게이트 `isTocPdfInteractive`(`src/types/layout/toc.type.ts`)는 신규/레거시 비대칭 계약을 가진다:
  스냅샷(`generatedEntries !== undefined`, 빈 배열 포함)이 있으면 `TocInstanceData.bookmarks`
  (기본값 `true`, 명시적 `false`일 때만 비활성)를 따르며 스타일 삭제 후에도 유지된다(U-3);
  반면 스냅샷이 없는 레거시 인스턴스(`generatedEntries === undefined`)는 스타일의 명시적
  `createPdfBookmarks === true`일 때만 활성된다.
- **갱신 판정(`isTocOutOfDate`)**: `isTocOutOfDate`는 `generatedEntries`를 읽지 않고, 현재 문서로
  `buildTocStoryPayload(toTocSourceScope(doc, engine), style)`를 재계산한 뒤 산출된
  `sourceHash`를 `instance.sourceHash`와 비교한다.
- **인스턴스 갱신 · 정규화 · 배치 판정**:
  - `refreshTocInstances(doc, instanceIds, engine?)`: 지정된 인스턴스들을 `replaceExisting`과 무관하게
    제자리 재생성한다(`updateToc(tocStyleId?)`의 단일 소스).
  - `canonicalizeTocStyle(style)`: 레거시 필드(`entryStyleName`·`includeListNumbering`)를 제거하고
    기본값(`replaceExisting: true`, `includeHidden: false`, `numberedParagraphs: "includeFullParagraph"`,
    `createTextAnchors: false`, `createPdfBookmarks: true`, `runIn: false`, `includeBookDocuments: false`)을
    omit해 저장·직렬화 byte-identity를 유지한다.
  - `needsTocPlacement(doc, tocStyleId)`: 스타일이 존재하고(`replaceExisting === false`이거나
    기존 `tocInstances`에 해당 `tocStyleId`가 없을 때) `true`를 반환한다.
  - `saveTocStyleAndGenerateToc(style, targetFrameId?, { placement: "place-gun" })` 2단계 동작:
    `targetFrameId`가 없고 `needsTocPlacement`가 `true`이면 (1단계) 정규화된 스타일만 1 커밋으로
    upsert한 뒤 Place Gun에 `contentType: "story"` 항목을 장전하고 `null`을 반환한다; (2단계) 사용자가
    페이지나 빈 미할당 프레임에 Place Gun을 배치할 때(`_placeTocStory`) 스토리·프레임·인스턴스를 1 커밋으로
    생성한다.
- **구분자 프리셋**: `TOC_SEPARATOR_PRESETS`(`src/constants/defaults.ts`)가 `NORMAL_TAB_CHAR`(`^t`),
  `RIGHT_INDENT_TAB_CHAR`(`^y`), `EM_SPACE_CHAR`(`\u2003`, `^m`), `EN_SPACE_CHAR`(`\u2002`, `^n`),
  `NON_BREAKING_SPACE_CHAR`(`\u00A0`, `^s`) 5종을 정의한다.
- **소스 범위(scope)**: 수집은 `collectTocEntries(scope, tocStyle)`로 소스 문서
  배열(`TocSourceScope`)을 받는다(단일 문서는 `toTocSourceScope(doc, engine)`).
  각 항목은 `documentIndex`로 태깅된다 — 북 확장(§9)의 심. 자동 텍스트 앵커(`createTextAnchors`)는
  현재 문서(`documentIndex === 0`) 항목에 대해서만 생성한다.
- **파생 스토리 제외**: `buildStoryByFrameId(doc, ["toc","index","endnote"])` —
  목차·색인·미주 스토리는 수집에서 제외한다(C-13).
- **번호 문단 3분기**: `numberedParagraphs`(`includeFullParagraph`/`includeNumbersOnly`/
  `excludeNumbers`) → `resolveTocEntryText`가 항목 텍스트를 해석. 레거시
  `includeListNumbering` 읽기는 `resolveTocNumberedParagraphs` 단일 소스.
- **Entry Style [Same Style]**: `entryStyle: { type: "sameAsSource" }`는 원본 문단
  스타일 이름을 그대로 적용(`resolveTocEntryStyle` 단일 소스). 레거시
  `entryStyleName` 읽기만 유지(쓰기 금지).
- **Run-in**: `runIn: true`는 제목 뒤 `\n` 개행 후 모든 항목을 한 문단으로 이어 쓴다(`; ` 구분자).
  문단 스타일은 첫 항목의 Entry Style(U-1).
- **링크 rect·아웃라인 유효 항목(수동 편집 반영)**: `resolveEffectiveTocEntries`가
  스냅샷 `textRange` 구간이 현재 스토리 평문과 일치하면 스냅샷을 그대로 사용하고(미편집·스타일만
  편집), 텍스트가 수동 편집되어 어긋나면 현재 스토리 블록(문단) 순서와 TOC 스타일의 페이지 번호
  위치·구분자로 제목 구간을 재산출한다(런인 모드는 항목 구분자로 분할). `collectTocEntryLinkRects`는
  유효 항목 구간을 `collectRangeHits` + `collectHitRectGroups`(cross-ref-engine 공용)로 프레임
  로컬 rect로 변환하고, `resolveTocOutlineNodes`도 유효 항목 제목을 사용한다 — 생성 후 TOC를 직접
  편집한 텍스트·스타일이 본문·링크·아웃라인 PDF에 동일하게 반영된다. 명시적 TOC 업데이트
  (`refreshTocInstances`/`generateOrUpdateToc`)만 현재 문서 기준으로 스토리·스냅샷을 재생성해
  수동 편집을 덮어쓴다. 해석 불가 항목은 잘못된 링크 대신 링크를 생략한다.
- **텍스트 앵커**: `attachTextAnchorsForToc(doc, entries, documentIndex)`는 소스 범위에서
  `documentIndex`가 일치하는 항목의 원본 문단에만 `ta-toc-*` 앵커를 삽입한다(북 확장 §9의 심).
- **해시 안정**: `sourceHash` 시드는 레거시 키·값을 유지하고 비기본값 신규 필드만
  추가 키로 기록한다(`JSON.stringify`의 `undefined` 속성 생략에 의존) — 업그레이드
  후에도 기존 인스턴스의 해시가 변하지 않아 오탐 out-of-date를 막는다.

## 30. 펼침면 슬롯 단일 소스 (Spread Slot Single-Source — 엔진 계약, 2026-12-20)

> 설계서: `docs/plan/2026122001_SPREAD_SLOT_SINGLE_SOURCE_DESIGN.md` (단일 소스). 이 절은 엔진 계약 요약이다.

- **두 단일 소스** — 각 객체의 슬롯은 정확히 하나의 소스에서 유도한다:
  - **문서·북 페이지** → 페이지 유효 번호의 **홀짝** (`pageSpreadRowOf(pageNumber, spread)`): 홀수=우(recto), 짝수=좌(verso), 1페이지=첫 행 우측 끝(lead = spread − 1). 인디자인과 동일(어도비 헬프: "Odd-numbered pages always appear on the right").
  - **마스터 슬롯·위치 투영** → **배열 인덱스(0-based)** (`positionalRowOf(index, spread)`): 슬롯0=좌. `buildRowTable`의 `docMeta.slotMode === 'positional'`.
- **`slotMode`** (`DocumentData.slotMode?: 'page-number' | 'positional'`, omit-when-default `'page-number'`): 렌더 전용 마킹. `'positional'`은 마스터 편집 뷰 투영(`buildMasterEditViewData`)과 위치 테스트 픽스처만 소유 — 저장 문서에는 기록되지 않는다(normalize가 `'positional'`만 보존). `DocumentEngine`·DOM `_layoutPageOrder`·`buildRowTable`·`resolveCrossPage`는 모두 이 두 함수만 호출한다(lead 공식 3중복 제거).
- **`pageStart` 폐기**: `@deprecated` — 어떤 슬롯 계산도 읽지 않는다. 직렬화 호환(byte-identity)을 위해 normalize·`extractData`/`_rawData`·getter로 round-trip만 보존. 공유 DTO `PageSetPropsOp.pageStart`(packages/dto, Tier 1)도 deprecated 패스스루로 유지.
- **북 전역 번호 주입**: `generateBookPdf`는 문서를 추출하기 전 각 페이지에 북 전역 유효 번호(`resolveBookNumbering.effectivePageNumbers`)를 `pageNumber`로 주입한다(인디자인 북 재페이지네이션). 전역 짝수(verso) 시작 문서가 좌측 슬롯부터 행을 채우고, `#9` 자동 빈 페이지 병합(짝수→다음 문서 첫 행 좌측, 홀수→이전 문서 마지막 행 우측)과 정합한다.
- **UI**: 문서 규격 다이얼로그의 좌/우 시작 선택기 제거(인디자인처럼 시작 면은 페이지 번호로 표현). 검증: `src/engine/spread-slot.test.ts`.
