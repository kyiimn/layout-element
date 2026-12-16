# PERFORMANCE.md — 렌더링 성능 최적화 전략

이 문서는 `layout-element`의 전체 소스에서 발견된 모든 성능 최적화 전략을 체계적으로 정리한다. 각 최적화는 소스의 특정 병목을 해결하기 위해 도입되었으며, 캐시 키, 용량, 제거 정책, 스킵 조건, 배치 동작을 포함한다.

> **관련 파일**: `src/engine/text-frame-engine.ts`, `src/engine/grid-calculator-engine.ts`, `src/components/layout/*.ts`, `src/components/edit/*.ts`, `src/edit/*.ts`, `src/resource/*.ts`, `src/utils/*.ts`

---

## 목차

- [1. LRU 캐시 인프라](#1-lru-캐시-인프라)
- [2. 캐싱 전략](#2-캐싱-전략)
  - [2.1 글자 폭 캐시](#21-글자-폭-캐시-_charwidthcache)
  - [2.2 글자 외부 span 스타일 캐시](#22-글자-외부-span-스타일-캐시-_charouterstylecache)
  - [2.3 내부 span 스타일 캐시](#23-내부-span-스타일-캐시-_charinnerstyle)
  - [2.4 ppm 주입 및 캐시](#24-ppm-주입-및-캐시)
  - [2.5 이미지 3단계 캐시](#25-이미지-3단계-캐시)
  - [2.6 오버랩 rect 캐시](#26-오버랩-rect-캐시-_overlayrectsmm)
  - [2.7 폰트 파싱 캐시 + 시그니처 스킵](#27-폰트-파싱-캐시--시그니처-스킵)
  - [2.8 EditCoordinateMapper 매핑 캐시](#28-editcoordinatemapper-매핑-캐시)
  - [2.9 테이블 border edge 캐시](#29-테이블-border-edge-캐시-_borderedgemap)
  - [2.10 drawList 캐시](#210-drawlist-캐시-_drawlistcache--canvas-렌더-경로)
  - [2.11 캐시 키 필수 체크리스트 — 입력 필드 전수 대조 (결함 방지 규칙)](#211-캐시-키-필수-체크리스트--입력-필드-전수-대조-결함-방지-규칙)
- [3. 렌더링 최적화 전략](#3-렌더링-최적화-전략)
  - [3.1 Span 스타일 스킵 조건](#31-span-스타일-스킵-조건-_skipspanstyleifunchanged)
  - [3.2 queueMicrotask 배치 렌더링](#32-queuemicrotask-배치-렌더링-schedulerender)
  - [3.3 증분 스타일 시트 갱신](#33-증분-스타일-시트-갱신-_cachedcolstylekey)
  - [3.4 Diff 기반 데이터 세터](#34-diff-기반-데이터-세터-id-keyed-child-reconciliation)
  - [3.5 Diff 기반 span 렌더링](#35-diff-기반-span-렌더링-data-source-offset-key)
  - [3.6 단락 증분 전체 재생성 가드](#36-단락-증분-전체-재생성-가드-_perfshouldfullrecreate)
  - [3.7 단락 오버플로우 shadow change-gating](#37-단락-오버플로우-shadow-change-gating)
  - [3.8 라인/파트 요소 재사용](#38-라인파트-요소-재사용)
  - [3.9 가이드 컬럼 재사용](#39-가이드-컬럼-재사용)
  - [3.10 임시 span 제거](#310-임시-span-제거)
  - [3.11 AI 처리 오버레이 CSS 토글](#311-ai-처리-오버레이-css-토글)
  - [3.12 Skeleton 레이아웃 캐시](#312-skeleton-레이아웃-캐시-_layoutcache)
  - [3.13 charOffsets 단일 span 구조](#313-charoffsets-단일-span-구조)
  - [3.14 Prefix 캐시](#314-prefix-캐시-_prefixcache)
  - [3.15 Span 델타 적용 모드](#315-span-델타-적용-모드-_applyspanstyle-mode)
  - [3.16 정렬 변경 증분 렌더](#316-정렬-변경-증분-렌더-preserverendershapeacrossreset)
  - [3.17 문서에 누락됐던 추가 최적화](#317-문서에-누락됐던-추가-최적화-전수-조사-보충--2026-10-09)
- [4. 이벤트/입력 최적화](#4-이벤트입력-최적화)
  - [4.1 TextEditController 디바운스 렌더링](#41-texteditcontroller-디바운스-렌더링-_debouncedrender)
  - [4.2 낙관적 span](#42-낙관적-span-optimistic-span)
  - [4.3 마우스 좌표 최신성](#43-마우스-좌표-최신성)
  - [4.4 커서 dirty + rAF 단일 스케줄링](#44-커서-dirty--raf-단일-스케줄링)
  - [4.5 선택 하이라이트 div 풀 재사용](#45-선택-하이라이트-div-풀-재사용)
  - [4.6 EditManager \_dispatching 재진입 가드](#46-editmanager-_dispatching-재진입-가드)
  - [4.7 EditManager \_modeChangeSuppressed](#47-editmanager-_modechangesuppressed)
  - [4.8 LayoutEditController rAF 스로틀링](#48-layouteditcontroller-raf-스로틀링)
  - [4.9 LayoutEditController 3px 임계값](#49-layouteditcontroller-3px-임계값)
  - [4.10 LayoutEditController 시작 시 AABB 사전 수집](#410-layouteditcontroller-시작-시-aabb-사전-수집)
  - [4.11 LayoutEditController lockAxis 메모이제이션](#411-layouteditcontroller-lockaxis-메모이제이션)
  - [4.12 LayoutSelectionController marquee rAF + 3px](#412-layoutselectioncontroller-marquee-raf--3px)
  - [4.13 InsertController \_lastPreviewRect 재사용](#413-insertcontroller-_lastpreviewrect-재사용)
  - [4.14 InsertController 컨테이너 후보 Map 스코어링](#414-insertcontroller-컨테이너-후보-map-스코어링)
  - [4.15 InsertController 기하 fallback 지연](#415-insertcontroller-기하-fallback-지연)
  - [4.16 PlaceGun 미리보기 요소 재사용](#416-placegun-미리보기-요소-재사용)
  - [4.17 텍스트 영역 스타일 JSON 가드](#417-텍스트-영역-스타일-json-가드)
- [5. 메모리 관리](#5-메모리-관리)
  - [5.1 이미지 캐시 생명 주기](#51-이미지-캐시-생명-주기)
- [6. 기하/알고리즘 최적화](#6-기하알고리즘-최적화)
  - [6.1 mergeTextWrapParts O(n) 병합](#61-mergetextWrapparts-on-병합)
  - [6.2 타원 기반 픽셀 컬링](#62-타원-기반-픽셀-컬링)
  - [6.3 GridCalculatorEngine editableHeight 정수 절사](#63-gridcalculatorengine-editableheight-정수-절사)
  - [6.4 staticGridContainment 조기 거부](#64-staticgridcontainment-조기-거부)
  - [6.5 flipLayout metricsById Map](#65-fliplayout-metricsbyid-map)
  - [6.6 테이블 seen Set 중복 셀 제거](#66-테이블-seen-set-중복-셀-제거)
  - [6.7 테이블 removeSet 배치 제거](#67-테이블-removeset-배치-제거)
  - [6.8 FrameEngine GC 인스턴스 재사용](#68-frameengine-gc-인스턴스-재사용-_gcparamsequal)
  - [6.9 테이블 셀 프레임 엔진 스태시](#69-테이블-셀-프레임-엔진-스태시-prevcellframeenginesbyid)
  - [6.10 ThreadEngine 입력 불변 스킵 + 커밋 기록](#610-threadengine-입력-불변-스킵--커밋-기록-_lastinputbythread_committedbythread)
  - [6.11 ThreadEngine 범위-증명 스킵](#611-threadengine-_istextframeclean-범위-증명-스킵)
- [7. 렌더링 핫 경로 전체 흐름](#7-렌더링-핫-경로-전체-흐름)
- [8. 캐시 용량 튜닝 가이드](#8-캐시-용량-튜닝-가이드)
- [9. 최적화되지 않은 영역](#9-최적화되지-않은-영역)
- [10. 향후 최적화 후보](#10-향후-최적화-후보)
- [11. 문서 스케일 대응 — 가상화·프로그레시브·페이지 모델](#11-문서-스케일-대응--가상화프로그레시브페이지-모델)

- [12. 스레딩 대용량 스토리 편집 성능](#12-스레딩-대용량-스토리-편집-성능)

---

## 1. LRU 캐시 인프라

엔진 계층은 전용 `_LRU` 제네릭 클래스(`src/engine/lru-engine.ts`, `src/engine/index.ts`에서 재export)를 사용한다 — `Map`의 삽입 순서를 활용하여 eviction을 구현한다. `TextFrameEngine`은 이 클래스를 import하여 사용하며(`export { _LRU }` 재노출 포함), 엔진 계층이 `src/utils`를 import하지 않는 관례를 유지한다.

| 항목              | 값                                                                 |
| ----------------- | ------------------------------------------------------------------ |
| 자료구조          | `Map<K, V>` (삽입 순서 보장)                                       |
| 용량              | 생성자 인수 `capacity` (양의 정수)                                 |
| 제거 정책         | LRU — 용량 초과 시 가장 오래 사용되지 않은 항목(첫 번째 항목) 제거 |
| `get(key)`        | 값 반환 + 해당 항목을 최근 사용 위치(끝)로 이동                    |
| `set(key, value)` | 기존 키면 갱신(위치 이동), 신규 키면 용량 체크 후 삽입             |

> **주의**: `_LRU`의 공개 API는 `get`/`set` **두 메서드뿐**이다 (`lru-engine.ts`는 65줄, 생성자 + get + set). `has`/`delete`/`clear` 메서드는 존재하지 않는다 — 캐시 제거는 전적으로 `set` 시 용량 초과 eviction(`Map.keys().next()`)으로만 일어난다. 단일 키 제거나 전체 초기화가 필요한 소비처는 `_LRU`를 쓰지 않는다 (예: `_overlayRectsMm`는 `_LRU`가 아닌 일반 `Map`이며 렌더 사이클마다 `= null` 재할당으로 초기화한다).

> **주의**: `src/utils/lru-cache.ts`는 존재하지 않는다 — 어떤 모듈도 import하지 않는 데드 파일이므로 생성 금지. 엔진은 자체 `_LRU`를 사용하며, 엔진 계층은 `src/utils`를 import하지 않는 관례를 유지한다.

### 도입 배경

기존 `_charOuterStyleCache`는 `Map` + `size > 5000 → clear()` 전체 삭제 정책을 사용했다. 5000개 임계값 도달 시 **모든 캐시를 한 번에 무효화**하여 대형 문서에서 성능 급감(performance cliff)을 유발했다. LRU eviction은 초과 시 가장 오래된 항목 1개만 제거하므로 캐시 적중률이 안정적으로 유지된다.

---

## 2. 캐싱 전략

### 2.1 글자 폭 캐시 (`_charWidthCache`)

| 항목   | 값                                                           |
| ------ | ------------------------------------------------------------ |
| 위치   | `TextFrameEngine._charWidthCache` (`text-frame-engine.ts:339`) |
| 타입   | `_LRU<string, number>`                                       |
| 용량   | 5000                                                         |
| 키     | `${char}\|${fontName}\|${fontSize}`                          |
| 값     | 원본 폰트 메트릭 폭 (mm, 장평 미적용)                        |
| 호출자 | 직접: `_charWidthMm`(:651, :658), `_computeCharOffsets`(:1135), `_computePendingMaxFontSize`(:2500), `_layoutColumnsPass`(:2815). 간접: `genCharStyle`/`getCharWidths`는 `_charWidthMm` 경유 |

레이아웃 핫 루프(`_layoutTextIntoColumns` → `_layoutColumnsPass`)에서 매 글자마다 `FontLoader.getParsedFont()` + `parsedFont.charToGlyph()`가 재호출되는 것을 방지. **2단 캐시** `_charWidthByFontCache`(`:345`, `Map<fontFamily|fontSize, Map<char, widthMm>>`)가 이 LRU 앞에 놓여 조합 키 문자열 생성과 LRU 해시 조회를 핫 루프에서 우회한다(§2.11-B, §3 미문서 최적화 참조). 장평(`widthRatio`)은 키에 포함되지 않는다 (장평 곱셈은 호출자에서 적용하므로 동일 문자/폰트/크기는 장평이 바뀌어도 캐시 적중). 실측 폭은 캐시값을 그대로 반환하며, `minWidthMm = spaceRatio × fontSize`는 공백 폭과 메트릭 조회 실패(`null`) 시 폴백에만 사용한다.

#### 캐시 무효화 시나리오

| 시나리오                   | 캐시 영향                                              |
| -------------------------- | ------------------------------------------------------ |
| 장평(`widthRatio`) 변경    | 영향 없음 (장평은 호출자에서 적용)                     |
| 폰트 크기 변경             | 새 `fontSize` 키 → 자동 신규 항목                      |
| 폰트 패밀리 변경           | 새 `fontName` 키 → 자동 신규 항목                      |
| 자간(`letterSpacing`) 변경 | 영향 없음 (자간은 `genCharStyle`에서 적용)             |
| `spaceRatio` 변경          | 영향 없음 (캐시된 값은 원본 폭, 하한값은 반환 시 적용) |
| 새 폰트 로드               | 기존 `fontName` 키는 그대로; 새 `fontName` 키 생성     |
| 단락 제거                  | `TextFrameEngine` 인스턴스 소멸 → 캐시도 GC 대상       |

### 2.2 글자 외부 span 스타일 캐시 (`_charOuterStyleCache`)

| 항목 | 값                                                                                                            |
| ---- | ------------------------------------------------------------------------------------------------------------- |
| 위치 | `TextFrameEngine._charOuterStyleCache` (`text-frame-engine.ts:334`)                                             |
| 타입 | `_LRU<string, Partial<CSSStyleDeclaration>>`                                                                  |
| 용량 | 5000                                                                                                          |
| 키   | `${char}\|${widthRatio}\|${letterSpacing}\|${spaceRatio}\|${fontSize}\|${lineMaxFontSize}\|${fontName}\|${outline}` |
| 값   | `genCharStyle()` 결과 CSS 스타일 객체                                                                         |

`genCharStyle()`은 장평을 적용한 최종 `width`를 CSS 값으로 포함하므로 장평이 키에 포함된다. `width` 계산에 `letterSpacing`(`lsMm`)과 `spaceRatio`도 사용되므로 이 값들도 키에 포함된다 — 자간이나 공백 비율이 변경되면 별도 캐시 항목이 생성되어 잘못된 스타일이 반환되는 것을 방지한다. **`lineMaxFontSize`(수직 하단 앵커 계산 입력)와 `fontName`도 키에 포함된다** — `width`가 `inlineStyle.fontFamily`별 메트릭(`_charWidthMm`)에서 나오므로, 동일 수치 파라미터 + 다른 폰트 조합이 충돌하면 잘못된 `width/minWidth/maxWidth` CSS가 반환된다 (D-2 교착 폰트 충돌 수정). **8번째 키 성분 `outline`(`ol`)도 포함된다** — 외곽선(breakline/outline 장식)이 `genCharStyle`의 스타일 출력에 영향을 주므로, 외곽선 값이 바뀌면 별도 캐시 항목이 필요하다. 실제 키는 `text-frame-engine.ts:3636`에서 `` `${char}|${wr}|${lsEm}|${sr}|${fs}|${lmfs}|${fontName}|${ol}` ``로 조립된다. LRU eviction 정책을 사용한다 — 용량 초과 시 전체 clear()가 아니라 최소 사용 항목부터 제거되어 성능 cliff가 발생하지 않는다.

#### LRU 도입 전후 비교

| 항목      | 이전 (`Map` + `clear()`)    | 이후 (`LRU`)           |
| --------- | --------------------------- | ---------------------- |
| 제거 시점 | `size > 5000` 도달 시       | `set` 시 용량 초과 시  |
| 제거 범위 | 전체 항목 (5000개 전부)     | 가장 오래된 항목 1개   |
| 성능 특성 | 임계값 도달 시 급감 (cliff) | 안정적 (O(1) eviction) |
| 적중률    | 임계값 이후 0% → 재빌드     | 지속적 높은 적중률     |

### 2.3 내부 span 스타일 캐시 (`_charInnerStyle`)

| 항목 | 값                                                                                     |
| ---- | -------------------------------------------------------------------------------------- |
| 위치 | `TextFrameEngine._charInnerStyle` / `_charInnerStyleKey` (`text-frame-engine.ts:336-337`) |
| 타입 | 단일 키 메모이제이션 (LRU 아님)                                                        |
| 키   | `inner\|${widthRatio}`                                                                 |

글자 무관·장평에만 의존하므로 단일 키 메모이제이션으로 충분하다. `widthRatio`는 런 오버라이드 가능 필드이므로 키는 per-run 값(`inlineStyle.widthRatio ?? 문단 effective`)별로 구분되고, 서로 다른 장평 런이 섞여 있으면 값 수만큼 키가 존재한다 (값 종류는 통상 1~3개로 미미).

### 2.4 ppm 주입 및 캐시

| 항목      | 값                                                                                                                                        |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| 위치      | `GridCalculatorEngine._ppm` (`grid-calculator-engine.ts:41, 72`) — 인스턴스 필드                                                          |
| 주입 경로 | `GridCalculatorEngine.create(data, ppm?)` — 생성 시 1회 주입                                                                              |
| 측정      | `LayoutPageElement._measurePpm()` (`page.element.ts:339`) — 100mm `<div>`를 DOM에 추가해 `getBoundingClientRect()`로 측정 후 `px/100`     |
| 재측정    | `LayoutPageElement.resetPpm()` (`page.element.ts:233`)                                                                                    |

> **ppm 소유 규칙**: DOM 측정은 `LayoutPageElement`가 수행하고, 엔진은 주입받은 `ppm`을 인스턴스 필드로만 보유한다 (Node.js 호환 — 엔진 레이어 DOM-free 원칙). `grid-calculator-engine.ts` 헤더에 `document.createElement` / `getBoundingClientRect` 사용 금지가 명시되어 있다. ppm은 줌/CSS transform 등으로 변할 수 있으므로 `resetPpm()`으로 재측정한다.

### 2.5 이미지 3단계 캐시

| 단계             | 필드                               | 위치                     | 설명                                                   |
| ---------------- | ---------------------------------- | ------------------------ | ------------------------------------------------------ |
| resolved URL     | `_cachedResolvedUrl`               | `image.element.ts:105`   | `urlLoader` 결과를 캐싱하여 재호출 방지                |
| HTMLImageElement | `_cachedImage` + `_cachedImageSrc` | `image.element.ts:87-93` | 로드된 이미지 객체를 재사용하여 네트워크 재요청 방지   |
| 로딩 Promise     | `_imageLoadingPromise`             | `image.element.ts`       | 동일 URL에 대한 동시 로드 요청을 하나의 Promise로 통합 |

캐시 히트 시 동기 `drawImage` 경로로 진행하여 `await` 없이 빈 프레임 없이 즉시 렌더링 (`image.element.ts:293-295`).

### 2.6 오버랩 rect 캐시 (`_overlayRectsMm`)

| 항목      | 값                                                                                                                                                                                            |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 위치      | `TextFrameEngine._overlayRectsMm` (`text-frame-engine.ts:355`)                                                                                                                                 |
| 타입      | `Map<FrameEngine, MmRect> \| null`                                                                                                                                                              |
| 생명 주기 | 렌더링 사이클 시작(`_layoutTextIntoColumns` 진입 캐시 히트 분기/`resetIncrementalState`/`updateOverlayContext`)마다 `null` 리셋, 첫 `_detectTextWrapWithCache()` 호출 시 구축 (`text-frame-engine.ts:1373-1380`) |

한 렌더링 사이클 내에서 오버랩 **엔진(`FrameEngine`)**의 `absRect`를 `Map`에 캐싱하여 rect 접근을 1회로 통합. 이후 모든 라인의 오버랩 판정은 이 Map 조회로 수행된다. 엔진 우선 전환으로 키가 DOM 요소(`LayoutFrameElement`)에서 엔진(`FrameEngine`)으로 변경되었다. 오버랩 픽셀 판정 자체는 `ImageEngine.rgbaData`에서 로드 시 1회 추출한 데이터와 사전 빌드된 `opaqueRowBitmap` 비트맵으로 수행된다 — 비트맵의 **소유자**는 `ImageEngine`(`image-engine.ts:65` 필드, `:128` 빌드, `:136` 게터)이고 `overlap-engine.ts:191`이 이를 **소비**한다. 이 캐시는 이 판정에 필요한 rect 조회를 사이클당 1회로 줄인다. 리셋 지점은 문서에 나열된 세 곳 외에도 `_layoutColumnsPass` 내부(`:2639`, `:2657`)와 `_applyPrefixCache`(`:2054`)에 존재한다.

### 2.7 폰트 파싱 캐시 + 시그니처 스킵

| 항목                  | 위치                     | 설명                                                                                                           |
| --------------------- | ------------------------ | -------------------------------------------------------------------------------------------------------------- |
| `_parsedFonts`        | `font-loader.ts:50`      | `Map<string, ParsedFont>` — 폰트 패밀리별 파싱된 폰트(`ParsedFont` 래퍼, `charToGlyph`/`unitsPerEm` 노출) 캐싱 |
| `_lastFontsSignature` | `font-loader.ts:42, 117-142` | 동일 `Font[]`이 전달되면 `init()` 스킵 (재파싱/재등록 방지)                                                        |
| `_ready`              | `font-loader.ts`         | 초기화 완료 플래그                                                                                             |

`_computeFontsSignature()`로 폰트 배열의 변경 여부를 판단하여 동일 폰트 데이터 재전달 시 `FontFace` 등록 및 `opentype.parse()`를 전체 스킵한다.

### 2.8 EditCoordinateMapper 매핑 캐시

2026-09-16 인터랙션 레이어 상시화 리팩터링(커밋 d3ecdc4)으로 mapper는 **엔진 `cursorLineRanges` 단일 소스** 구조로 재편되었다. 라인 경계/소속 판정은 엔진이 소유하고, mapper는 placement 구축만 소유한다.

| 캐시                | 위치                                 | 키                                    | 설명                                                                                     |
| ------------------- | ------------------------------------ | ------------------------------------- | ---------------------------------------------------------------------------------------- |
| `_lineRanges`       | `text-edit-coordinate-mapper.ts:53`  | —                                     | 엔진 `cursorLineRanges`(story 절대 라인 경계)의 캐시. `rebuild`/`rebuildMappingsOnly` 시점에 갱신. 라인 소속 판정·`findVisualLineBounds`·`totalLineCount`가 이 캐시에서 읽는다 (구 mapper walk `_lineSourceOffsets`/`_columnRanges`는 엔진 walk와의 이중화라 소거됨) |
| `_contentFrom`      | `text-edit-coordinate-mapper.ts:44`  | —                                     | 스레딩 프레임 story 절대 오프셋 기준점 (비-스레딩 문단은 0 — 항등 변환)                  |
| `_spanCache`        | `text-edit-coordinate-mapper.ts:31`  | source offset (`number`)              | span 요소 캐싱 (optimistic span 앵커 조회 전용 — 히트테스트 아님)                        |
| `_columnSpansCache` | `text-edit-coordinate-mapper.ts:32`  | `LayoutColumnElement`                 | 컬럼별 span 배열 캐싱. `querySelectorAll` 호출을 `rebuild()` 주기당 1회로 통합           |

`rebuild()` 호출 시 모든 캐시가 `clear()`되고 재구축. `rebuild()`는 `EditController.postRender(fullRebuild=true)`(전체 재생성 렌더)에서 호출된다.

증분 렌더(컬럼 재사용 + span diff, `postRender(fullRebuild=false)`)에서는 `rebuildMappingsOnly()`가 호출되어 `_lineRanges`(엔진 `cursorLineRanges`)만 갱신하고 `_spanCache`/`_columnSpansCache`는 `invalidateSpanCache()`로만 정리한다 — 타이핑 핫패스에서 컬럼별 `querySelectorAll` 재쿼리가 제거된다.

`getNearestOffsetFromPoint()`/`getCharOffsetFromPoint()`는 엔진 히트테스트(`TextFrameEngine.getOffsetFromPoint`)로 위임하는 단일 경로다 (구 span binary-search + span마다 `getBoundingClientRect()` 경로는 소거됨). `getSpanByOffset()`(optimistic span 앵커 조회)만 `_spanCache` + 컬럼 shadow DOM 직독을 수행한다.

### 2.9 테이블 border edge 캐시 (`_borderEdgeMap`)

| 항목 | 값                             |
| ---- | ------------------------------ |
| 위치 | `table.element.ts:54`          |
| 타입 | `Map<string, HTMLDivElement>`  |
| 키   | `seg.key` (보더 엣지 고유 키, `_renderBorder` `:460`/`:466` 재사용) |

`_renderBorder()`에서 기존 div를 `edge.key`로 재사용하고, 새 엣지 세트에 없는 키의 div만 제거. 매 렌더마다 모든 보더 div를 재생성하는 것을 방지.

### 2.10 drawList 캐시 (`_drawListCache`) — canvas 렌더 경로

| 항목      | 값                                                                       |
| --------- | ------------------------------------------------------------------------ |
| 위치      | `TextFrameEngine._drawListCache` (`text-frame-engine.ts:429-432`)         |
| 타입      | `{ hash: string; drawList: TextFrameDrawList } \| null`                  |
| 게이트    | `_computeLayoutInputHash` — `_layoutCache`와 동일 해시                    |
| 소비처    | `TextFrameEngine.drawList` 게터 → `x-layout-canvas.paint()`              |

canvas 렌더 모드(기본)의 문단이 매 프레임 드로잉 명령 목록을 재구축하지 않도록 하는 해시 게이트 캐시다. 해시 불변이면 O(1) 재사용, 변화 시 `buildTextFrameDrawList(engine)`(`src/engine/paragraph-canvas.ts` — printPostData와 동일 워크)로 재구성한다. 명령은 굵기/색상을 내장하지 않고 live `inlineStyle` 참조(`runStyleRef`)만 보유하므로, 해시 무영향 스타일(굵기/색상) 주입에서 캐시가 stale 히트해도 **페인트가 항상 현재 스타일을 해석**한다 — stale 페인트가 구조적으로 불가능하다 (TEXT_ENGINE.md §28.2). `_dirty`(개별 setter 미커밋)면 `DirtyPendingError`를 throw한다. 무효화는 `_layoutCache`와 동일 지점(`resetIncrementalState`/`data` setter)에서 수행된다.

### 2.11 캐시 키 필수 체크리스트 — 입력 필드 전수 대조 (결함 방지 규칙)

> 도입: 2026-10-03. 캐시를 추가할 때마다 키에 배치 출력에 영향 주는 입력이 하나씩
> 빠지는 결함이 반복되었다(실측: 문단 기본 fontFamily가 `_computeLayoutInputHash`/
> `_computePrefixHash` 양쪽에서 누락 — 폰트 교체가 재래핑 0회 → stale 폰트 배치,
> §12.6/§2.11-C 사례). 이 장은 **새 캐시 추가 시 반드시 통과할 체크리스트**와
> 현재 전 캐시의 키 구성 전수 대조표를 소유한다.

#### A. 새 캐시 추가 시 체크리스트 (작성 순서)

1. **출력을 결정하는 전체 입력 나열** — 이 캐시의 값(출력)이 무엇으로 결정되는지
   코드가 아닌 **시맨틱**으로 나열한다. 결정자 1개라도 키에서 누락되면 stale 히트.
2. **입력 → 해시 키 대조** — 나열한 입력 전부가 키에 있나:
   - **폭 영향 필드**(글자 폭을 바꾸는 것) = fontFamily/fontSize/letterSpacing/
     widthRatio/spaceRatio/wordWrap — **전부 키에 필수** (폰트 교체가 재래핑을
     유발하지 않으면 stale 배치).
   - **폭 무영향 필드**(fontWeight/color/underline/breakline/outline) = 키에서
     **의도적으로 제외** — 스타일만 바꾼 주입에서 캐시 히트(재래핑 생략)이 계약.
     단, 소비처가 그 값을 해석하는 캐시(DOM span 스타일/canvas 페인트)는
     **live 참조(runStyleRef)**여야 아니면 값 비교 게이트가 필요하다 — 캐시에
     bake하면 stale 렌더.
   - **구조 입력** — columnWidths/gaps/parentHeight/(parentAbsRect 중 absLeft/
     absTop은 배치 출력이 로컬 좌표계면 무영향 — 출력에 절대 좌표가 bake되면 필수).
   - **특수 문자 처리 분기** — 탭(`\t`: 폭 0/우측밀기 세그먼트), 공백(strip
     규칙), 걸침 부호(hangs), 조이터(`.`/`,` 워드 소속) — 이 처리는 입력 필드가
     아니라 **문자에 대한 분기**다 — 키에는 영향이 없고, 분기의 입력(예:
     firstOfBlock strip 조건)이 **라인 데이터에 기록**되므로 라인 단위 캐시는
     라인 데이터 동등 비교가 분기 입력을 전부 비교해야 한다.
3. **캐시 소각 지점** — 위 입력 중 **하나라도 쓰이는 setter/메서드** 전부에서
   캐시가 소각(또는 dirty)되는가. 해시 히트 판정은 setter 소각을 대체한다.
4. **히트 경로의 복원 완전성** — 히트 시 재구성 경로가 채우는 **모든 파생 상태**
   (columnContents/overflow/overflowContentFrom/tailClampFrom/walk 캐시)가
   복원되는가 — 누락 시 히트 경로에서만 결함(재현이 어려움).
5. **동등 판정의 기준 재배열** — 재래핑이 항상 **새 객체**를 만들면 참조 비교는
   무효 — 값 비교(GC-free)로. 재사용 캐시가 **인덱스/구간 경계**를 기록하면
   경계는 **새 배열 기준**으로 기록(이전 배열 인덱스 재기록 금지 — 실측:
   lineSpans 이전 인덱스 재기록 → paint slice 어긋남 → 글자 겹침, §8.0-⑧-a).
6. **A/B 실측 의무** — 캐시 튜닝(키 추가/게이트 유형 변경) 후 (a) 정합 전수
   (b) 재래핑 카운터(wraps) (c) trace 작업량 — 3종 실측. 스킵 게이트가
   **판정 경로 자체를 바꾸는 유형**(상태 유지형)은 preserve율 관측 필수 (교훈 12).

#### B. 현재 전 캐시 키 구성 전수 대조표

| 캐시 | 키 | 포함 필드 | 의도적 제외 (폭 무영향) |
|---|---|---|---|
| `_layoutCache` (skeleton 배치) | `_computeLayoutInputHash` | textContent digest(digest는 per-run s:에 fontFamily/fontSize/fontStyle/letterSpacing/widthRatio/spaceRatio), overlay 키(abs 포함), cw/g/lh/lg/lgm/wr/ls/sr/fs/**ffn**/ph/ta/va/in/hp/ww + 조건부 tf/tc | fontWeight/color/장식(무영향) |
| `_prefixCache` (프리픽스) | `_computePrefixHash` → computePrefixHashKey | pt(캐럿 이전 plain 슬라이스 + per-run s:), overlayKeys, cw/g/lh/lg/lgm/wr/ls/sr/fs/**ffn**/ph/ta/va/in/hp/ww/tf/tc | 동일 |
| `_drawListCache` (canvas 명령) | `_computeLayoutInputHash` 동일 | 동일 해시 + lineSpans 라인 동등(`lineEquals` — parts/content/charOffsets/inlineStyles/hangs/decorationRects 값 비교) | paint가 runStyleRef 시점 해석이라 굵기/색상 bake 불요 |
| `_charWidthCache` (글자 폭 LRU) | `char\|fontName\|fontSize` | 글자/폰트/크기 | — (폰트 메트릭은 이 3개로 결정) |
| `_charOuterStyleCache` (외부 span 스타일) | `char\|widthRatio\|letterSpacing\|spaceRatio\|fontSize\|lineMaxFontSize\|fontName\|outline` | + 라인 maxFs(하단 앵커) + outline | color/장식 중 fontWeight/fontStyle/color는 별도 소비 |
| `_charFlatStyleTextCache`/`_charFlatStyleTopCache` | `char\|wr\|lsEm\|sr\|fs\|lmfs\|fontName\|outline` | + outline | fontWeight/color(color는 별도 결합) |
| `_parsedContentsCache`/`_plainTextCache`/WeakMap 3종 | **소스 참조** (WeakMap/참조 동등) | 파서가 런을 새 객체로 생성하므로 참조 키 안전 | — |
| `_cursorLineWalkCache` | 배치 사이클 시작마다 소각(A-9) | 파생 상태(ranges/visibleCount/maxCursorOffset/lastVisibleLineData/overflowHadNoOverflow/threadVisibleCount) | — |
| `_effectivePsCache`/`_effectiveTsCache` | **dirty 플래그** 메모이제이션 (`_effectivePsDirty`/`_effectiveTsDirty`) | 병합 결과 | — |
| `_overlayRectsMm` | RULES §1.5 수명 계약 | rect | — |
| `_charWidthByFontCache` | `fontFamily\|fontSize` → `Map<char, widthMm>` | 2단 글자 폭 캐시 (LRU 앞단 핫 루프 우회) | — |
| `_ascentRatioCache`/`_ascentRatioCacheKey` | `ascent\|${fontName}` (단일 키) | canvas baseline 상승비 메모 | — |
| `_lastDigestKey`/`_lastDigest` | 인스턴스 메모 | textContent digest O(1) 핫 경로 메모 (R-T1 앞단) | — |
| `_styleRuns` | — | lazily 빌드되는 런 인덱스 (`data`/`textContent`/`refreshStoryReference`에서 무효화) | — |
| FrameEngine `_absRectCache`/`_absTransformCache`/`_absTransformSCache`/`_overlayElementsCache` | generation 기반 무효화 | frame-engine.ts:76/87/97/109 — absRect/absTransform/overlayElements 캐시 | — |
| TableEngine `_absTransformCache` | — | table-engine.ts:55 | — |
| ImageEngine `_displayRectCache`/`_displayRectDirty` | dirty 플래그 메모이제이션 | image-engine.ts:61-62 — displayRect 계산 캐시 (`contentAbsRect`/`data` 변경 시 `_displayRectDirty = true`로 무효화, `:169-171` 히트) | — |
| FrameEngine `_gcParamsEqual` (GC 재사용) | 입력 파라미터 동등 비교 (값/참조) | width/height/padding/columns/gap/paragraphStyle/textStyle/isFrame — §6.8 | — |
| `prevCellFrameEnginesById` (셀 프레임 스태시) | frameId → FrameEngine | 테이블 구조 편집 후 셀 프레임 엔진 복원 — §6.9 | — |
| ThreadEngine `_lastInputByThread`/`_committedByThread`/`_staleSkippedByThread` | threadKey → 입력 참조/커밋 기록/스킵 id 집합 | 스레딩 입력 불변 스킵 + 범위-증명 tail 증명 — §6.10/§6.11 | — |

#### C. 누수 사례 기록 (재발 방지 — 실측 근거)

| 발견 | 누락 키 | 증상 | 수정 |
|---|---|---|---|
| 2026-10-03 §8.0-⑨ | 문단 기본 `fontFamily`(ffn) | 폰트 교체 → 재래핑 0회 → stale 폰트 폭 배치 (wraps 0 실측) | `_computeLayoutInputHash`/`computePrefixHashKey` 양쪽에 `ffn:` 추가 |
| 2026-10-03 §8.0-⑧-a | lineSpans 경계의 **배열 기준** | paint slice가 다른 라인 명령을 그림 — 글자 겹침 (193/438 어긋남 실측) | 스팬 경계를 새 chars/decos 인덱스로 기록 |
| 이력 | hp(hangingPunctuation) 토글 | 걸침 재래핑 생략 — stale 마킹 | `hp:` 키 추가 (Test 15) |
| 이력 | ww(wordWrap) | 워드 래핑 재래핑 생략 | `ww:` 키 추가 |
| 이력 | lgm/lg 원시 값 | fixed-min에서 per-line 높이 stale | `lgm:`/`lg:` 원시 키 추가 |

---

## 3. 렌더링 최적화 전략

### 3.1 Span 스타일 스킵 조건 (`_skipSpanStyleIfUnchanged`)

| 항목      | 값                                                                                                                                                                           |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 위치      | `LayoutColumnElement._skipSpanStyleIfUnchanged()` (`column.element.ts:654`)              |
| 스킵 조건 | `data-offset` === renderedOffset **AND** `data-source-offset` === sourceOffset **AND** `data-char-offset` 일치 **AND** `data-inline-key` 일치 **AND** `data-line-max-fs` 일치 **AND** `textContent` === char (charOffsets 경로는 span 직접 비교, flexbox 경로는 inner span 비교) |

renderText() diff 루프에서 재사용 span의 오프셋/내용/charOffset(절대 좌표 경로)/인라인 스타일 키가 모두 동일하면 `_applySpanStyle()` 전체 스킵 (`column.element.ts:869` 호출부).

- `data-inline-key` 비교: 인라인 런 스타일 주입(굵게/기울임 등)은 텍스트·오프셋을 바꾸지 않으므로 dataset에 기록된 직전 인라인 스타일 키와 비교하여 변경을 감지한다 — 이 비교가 없으면 인라인 스타일 주입 시 재사용 span이 잘못 스킵되어 화면이 갱신되지 않는다.
- `data-char-offset` 비교: charOffsets 절대 좌표 경로에서 좌표 변화(부모 프레임 이동 등)를 감지한다.

#### 스킵이 발생하는 시나리오

- **부모 프레임 이동**: 프레임 위치 변경 → 단락 `layout()` + `render()` → 컬럼 `renderText()` → 텍스트 내용/오프셋/charOffset 변경 없음 → 모든 재사용 span 스킵
- **오버플로우 상태 변경 없음**: 동일 텍스트 재렌더링 시 전체 스킵
- **스타일 변경 없는 재렌더**: `scheduleRender()` 배치 후 동일 내용 재렌더 시

#### 스킵이 발생하지 않는 시나리오

- **텍스트 편집**: 글자 추가/삭제 → 오프셋 변경 → 스킵 불가
- **장평/자간 변경**: `textStyle` setter가 `_perfStructureChanged = true`를 설정하여 `render()`에서 전체 재생성(`replaceChildren()`)을 트리거 → diff 루프가 아닌 신규 span 생성 경로로 진입
- **컬럼 수 변경**: `_perfShouldFullRecreate()`가 전체 재생성을 트리거 → diff 루프 미진입
- **인라인 런 스타일 변경**: `data-inline-key` 불일치 → 스킵 불가 (델타 적용, §3.15 참조)

### 3.15 Span 델타 적용 모드 (`_applySpanStyle` mode)

| 항목        | 값                                                                                  |
| ----------- | ----------------------------------------------------------------------------------- |
| 위치        | `LayoutColumnElement._applySpanStyle()` (`column.element.ts`)                       |
| 모드        | `'full'` \| `'inline-only'` \| `'position-only'`                                    |
| 판별 데이터 | `dataset.inlineKey` / `dataset.dimKey` / `dataset.charOffset` / `dataset.lineMaxFs` |

스킵 조건(`§3.1`)을 통과하지 못한 재사용 span은 **무조건 전체 재적용하지 않고**, 변경 원인에 따라 세 모드로 나누어 최소한의 DOM 쓰기만 수행한다. 2000자 전체 선택 후 굵게 주입 시 전체 스타일 재적용(cssText 초기화 + 모든 property 쓰기)이 renderText의 지배적 비용이었기 때문이다 (실측 8.7ms → 4.4ms).

#### 모드 판별 규칙

| 조건                                                                         | 모드            | DOM 쓰기                             |
| ---------------------------------------------------------------------------- | --------------- | ------------------------------------ |
| 레거시 flexbox ↔ charOffsets 경로 전환                                       | `full`          | 전체 재적용                          |
| `dimKey`(fontFamily/fontSize) 변경                                           | `full`          | 전체 재적용 (치수가 실제로 바뀜)     |
| `lineMaxFs` 변경                                                             | `full`          | 전체 재적용 (수직 하단 앵커 재계산)  |
| 같은 source-offset 슬롯에 **다른 글자** (탭 0폭 등 폭 변화 가능)             | `full`          | 전체 재적용 (`charChanged`)          |
| inlineKey + position 동시 변경                                               | `full`          | 전체 재적용 (방어적)                 |
| inlineKey만 변경 (치수 무영향 필드: fontWeight/fontStyle/color 값 변경/추가) | `inline-only`   | 오버라이드 property만 + dataset      |
| charOffset만 변경 (정렬 변경)                                                | `position-only` | `left`/`top` (값이 같으면 쓰기 생략) |
| 그 외 (skip 실패 원인 불명)                                                  | `full`          | 전체 재적용                          |

- **`inline-only` 안전 조건** (`_isNonDestructiveInlineDelta`): 이전 inlineKey의 필드 집합이 새 필드 집합의 부분집합일 때만. 오버라이드 **제거**(예: `fontWeight 700 → undefined`)는 기존 style 속성이 잔존하므로 반드시 `full`로 cssText를 재초기화해야 한다.
- **`position-only`의 조건부 쓰기**: `style.left`/`style.top`을 현재 값과 비교해 변경 시에만 쓴다 — 동일 값 쓰기도 style dirty 플래그를 세워 리플로우 범위를 넓히기 때문이다. `justify → center` 전환에서도 실제로 위치가 변하지 않는 span(라인 첫 문자 등)의 쓰기가 생략된다.
- **식별 필드 동기화**: `data-offset`/`data-source-offset`/`textContent`는 모드와 무관하게 항상 갱신한다. 텍스트 대체 + 스타일 주입이 동시에 일어나도 `TextEditCoordinateMapper`의 오프셋 매핑이 최신을 유지해야 하기 때문이다.

#### 연동: postRender 커서/선택 배치 지연 (`POST_RENDER_DEFER_THRESHOLD`)

`postRender(fullRebuild, restyledSpans)`는 직전 `renderText()`가 재적용한 span 수를 받아 커서/선택 rect 읽기(`getBoundingClientRect`)의 실행 시점을 정한다:

- `restyledSpans ≤ 8` (타이핑 등 소량 변경): **동기 배치**. 소량 dirty 위 rect 읽기 비용 < rAF 지연 비용이며, 지연 시 다음 입력 프레임과 2차 리플로우가 겹쳐 오히려 느려진다 (실측: 동기 6.4ms ↔ 무조건 지연 14.6ms).
- `restyledSpans > 8` (대량 스타일 주입): **rAF 지연 배치** (`_scheduleCursorSelectionUpdate`). 수천 span을 dirty로 만든 직후의 rect 읽기는 강제 리플로우를 유발한다 (실측: fontSize 주입 18ms). 다음 프레임에 clean layout에서 읽는다.

컬럼은 `lastRestyledCount` getter로 재적용 수를 노출하고, `textFrame.render()`가 전 컬럼 합산을 `postRender`에 전달한다. 지연 배치는 `_cancelCursorSelectionUpdate()`로 취소 가능하며 `destroy()`가 항상 해제한다.

### 3.16 정렬 변경 증분 렌더 (`preserveRenderShapeAcrossReset`)

| 항목 | 값                                                                                                                            |
| ---- | ----------------------------------------------------------------------------------------------------------------------------- |
| 위치 | `TextFrameEngine.preserveRenderShapeAcrossReset()` (`text-frame-engine.ts`) + `paragraphStyle` setter (`text-frame.element.ts`) |
| 효과 | 정렬 변경 p95 31.6ms → 12.4ms (2000자, 3컬럼)                                                                                 |

`textAlign`은 래핑(line breaking)에 영향을 주지 않아 라인 수가 불변이다. 그러나 `paragraphStyle` setter → `layout()` → 엔진 `data` setter → `resetIncrementalState()` 경로에서 `_previousLineCount`가 -1로 리셋되고, `render()`의 `_perfShouldFullRecreate(-1, …)`가 항상 true가 되어 2000개 span 전체 파괴·재생성(`replaceChildren()`)이 발생했다.

해결: `paragraphStyle` setter가 **textAlign-only 변경**을 감지하면 렌더 직전 형태(라인 수/오버플로우)를 `preserveRenderShapeAcrossReset()`으로 예약한다. `resetIncrementalState()`는 예약이 있으면 캐시 무효화는 하되 센티넬만 보존하고(1회성 소비), 이후 `layoutText()`가 커밋한 새 형태와 비교되어 diff 경로(`position-only` 델타)가 실행된다.

**안전 가드**: 오버플로우가 실제로 다르면 `_perfShouldFullRecreate()`가 전체 재생성한다 (라인 수는 비교하지 않음 — §3.6). `lineGap`/`verticalAlign` 등 래핑·라인 수에 영향을 주는 필드는 예약 대상에서 제외된다(`textAlign` 키 검사).

**fontSize 주입 — 라인 수 변화 diff 렌더링**: `_perfShouldFullRecreate()`는 라인 수 비교를 하지 않는다(overflow 비교만). 라인 수가 변해도 line div 생성/제거와 span 재사용(`data-source-offset` 키)이 라인 인덱스와 무관하게 동작하므로, 재래핑(fontSize 변경, 문단 폭 변경)에서 겹치는 span을 그대로 재사용한다 (실측: fontSize 주입 p95 32.5ms → 21.5ms). overflow 변화는 여전히 전체 재생성을 트리거한다 — 오버플로우 라인은 part/span DOM을 생략하므로 visible↔overflow 전환 시 stale span 정리가 필요하기 때문이다. DOM 정합성은 `scripts/verify-dom-diff.mjs`가 검증한다 (DOM ↔ 엔진 라인별 텍스트 일치, span source-offset 단조성·무중복, 타이핑+wrap 혼합).

### 3.2 queueMicrotask 배치 렌더링 (`scheduleRender`)

| 항목          | 값                                                                                          |
| ------------- | ------------------------------------------------------------------------------------------- |
| 위치          | `LayoutTextFrameElement.scheduleRender()` (`text-frame.element.ts:1373`)                     |
| 배치 메커니즘 | `queueMicrotask()`                                                                          |
| 통합 대상     | `textStyle` / `paragraphStyle` / `column` / `gap` setter, `markStructureChangedAndRender()` |

한 이벤트 루프 틱 내의 다중 `render()` 호출을 `queueMicrotask`로 하나로 통합. `layout()`은 동기적으로 즉시 실행되며 `render()`만 배치된다.

```
이벤트 루프 틱:
  1. textStyle = {...}  → layout() + scheduleRender()  (예약)
  2. column = 3          → layout() + scheduleRender()  (스킵 — 이미 예약됨)
  3. gap = 2             → layout() + scheduleRender()  (스킵 — 이미 예약됨)
  ── 마이크로태스크 ──
  4. render() 실행 (1회)
```

> **주의**: `render()` 내부에서 `editController.postRender()` 및 `render-complete`/`render-error` 이벤트 디스패치가 수행되므로, 배치로 인해 이벤트 발생 시점이 미루어진다. 외부 코드에서 이벤트 리스너를 통해 다음 동작을 결정하는 경우, `queueMicrotask` 지연(일반적으로 <1ms)을 고려해야 한다.

### 3.3 증분 스타일 시트 갱신 (`_cachedColStyleKey`)

| 항목      | 값                                                                |
| --------- | ----------------------------------------------------------------- |
| 위치      | `LayoutColumnElement._cachedColStyleKey` (`column.element.ts:97`) |
| 비교 방식 | `JSON.stringify(colStyle)` 문자열 비교 (+ CSSOM 무효화 감지 `rulesInvalidated`) |

`renderText()`에서 `:host` CSS rule을 colStyle이 실제로 변경된 경우에만 재구축. 미변경 시 `deleteRule`/`insertRule`/`Object.assign` 스킵.

#### 스킵이 발생하는 시나리오

- 부모 프레임 이동 (컬럼 스타일은 위치에 영향받지 않음)
- 텍스트 편집에 의한 재렌더 (컬럼 폭/높이 변경 없음)
- `scheduleRender()` 배치 후 재렌더

#### 스킵이 발생하지 않는 시나리오

- 컬럼 수 변경 (`column` setter)
- 컬럼 간격 변경 (`gap` setter)
- 단락 폭 변경 (상속 스타일 변경)

### 3.4 Diff 기반 데이터 세터 (ID-keyed child reconciliation)

| 요소                          | 위치                                                         |
| ----------------------------- | ------------------------------------------------------------ |
| `LayoutPageElement.data`      | `page.element.ts` (`data` setter)                            |
| `LayoutFrameElement.data`       | `frame.element.ts` (`data` setter, `_rebuildingChildren` 가드) |
| `LayoutTableElement.data`     | `table.element.ts` (ID-keyed reconcile)                      |
| `LayoutTableRowElement.data`  | `tr.element.ts` (ID-keyed reconcile)                         |
| `LayoutTableCellElement.data` | `td.element.ts` (ID-keyed reconcile)                         |

기존 자식을 `id`로 매핑(`Map<id, element>`), 동일 `id`+동일 태그 타입이면 `element.data = child`로 in-place 갱신, 순서는 `appendChild`로 재정렬, 미사용 `id`는 제거. 전체 자식 재생성(이미지 깜빡임, GC 부하)을 방지.

#### `_pendingData` getter 캐시

`frame.element.ts:91-94`(필드) / `:790`(setter 할당) / `:886`(clear) / `:1169-1175`(getter), `page.element.ts:106`(필드) / `:988`(할당) / `:1111`(clear) / `:1195-1198`(getter) — 데이터 세터 실행 중 `_rebuildingChildren = true`일 때 getter가 `_pendingData`를 반환하여 외부 코드가 중간 상태를 읽지 않도록 방지.

#### `_rebuildingChildren` 재귀 가드

`frame.element.ts:774-784` — 자식 `remove()`가 부모의 `_rebuildingChildren` 플래그를 읽어, 데이터 세터의 reconcile 과정 중이면 부모의 `removeChildData()` 호출을 생략하고 `super.remove()`로 무한 재귀를 방지한다.

> **가드 구조**: 자식 DOM 변이 감시자는 없다 — 위 플래그 기반 가드(및 부모 플래그 읽기)만이 `data` setter reconcile 중 이중 layout/render를 억제한다. 외부 코드는 반드시 `appendChildData()`/`removeChildData()`를 사용해야 한다 (raw DOM `appendChild`는 엔진 트리를 어긋나게 한다).

#### 프레임 value-equal setter 조기 반환

`frame.element.ts:969-1003` — 각 기하 setter(`left`/`top`/`width`/`height`)가 `if (this._left === value) return;`로 동일 값 재설정 시 `layout()` + `render()`를 스킵. `zIndex`(:1013-1027)·`position`(:1005)·`background`(:1029-1039)·보더(:1041-1075)·패딩(:1077-1111)도 동일 조기 반환 가드를 갖는다 (문서는 기하 4종만 나열했으나 전 setter에 적용).

#### 프레임 영향 단락 재렌더링 microtask 배치

`frame.element.ts:1769-1777` — `scheduleRerenderAffectedTextFrames()`는 `_rerenderScheduled` 플래그 + `queueMicrotask`로 배치. 드래그 중이 아닐 때 여러 setter가 연속 호출되어도 `_collectAffectedTextFrames()` AABB 계산을 microtask당 1회로 통합. `scheduleRender()`의 `_renderScheduled` 가드가 단락 중복 `render()`를 방지하므로 실제 렌더링은 1회만 실행.

### 3.5 Diff 기반 span 렌더링 (`data-source-offset` key)

| 항목               | 값                                                           |
| ------------------ | ------------------------------------------------------------ |
| 위치               | `LayoutColumnElement.renderText()` (`column.element.ts:691`) |
| reconciliation key | `span.dataset.sourceOffset`                                  |

기존 span을 `data-source-offset` 기준으로 `Map`에 저장하고, 새 content의 각 문자에 대해 source offset을 계산하여 재사용/갱신/생성/제거. `innerHTML = ''`를 사용하지 않고 `<style>` 요소를 보존.

> **`data-source-offset` vs `data-offset`**: `data-source-offset` = 소스 문자열의 문자 위치 (diff key). `data-offset` = 렌더링된 문자 위치 (`TextEditCoordinateMapper`가 클릭-to-커서 매핑에 사용). 두 속성은 모든 span에 공존.

### 3.6 단락 증분 전체 재생성 가드 (`_perfShouldFullRecreate`)

| 항목 | 값                                                                                                     |
| ---- | ------------------------------------------------------------------------------------------------------ |
| 위치 | `LayoutTextFrameElement._perfShouldFullRecreate()` (`text-frame.element.ts:718`)                        |
| 조건 | `lineCountBefore === -1 \|\| overflowBefore !== overflowAfter`                                          |

**라인 수 비교는 하지 않는다** — 실제 코드는 `return lineCountBefore === -1 || overflowBefore !== overflowAfter;` (`:718-725`)이며, `lineCountBefore` 파라미터는 `-1` 센티널(초기 렌더, `resetIncrementalState()` 직후) 판정에만 쓰인다. 라인 수가 변해도 diff 경로를 탄다 (fontSize 주입 등 재래핑에서 겹치는 span 재사용 — §3.16). 오버플로우만 변경될 때 `replaceChildren()` + 전체 컬럼 재생성하고, 오버플로우 불변 시 기존 컬럼의 `renderText()` diff만 호출한다. 프레임 이동 시 Skeleton 캐시가 히트하면 `columnContents`가 동일 → 오버플로우 불변이므로 diff 렌더링으로 충분하다. (구 문서는 `lineCountBefore !== lineCountAfter` 비교를 포함했으나 이는 라인 수 변화 diff 렌더링 도입으로 제거됨.)

### 3.7 단락 오버플로우 shadow change-gating

| 항목 | 값                                                                 |
| ---- | ------------------------------------------------------------------ |
| 위치 | `LayoutTextFrameElement.render()` (`text-frame.element.ts:484-489`) |

오버플로우 상태가 변경된 경우에만 `_applyStyle()` 호출 (하단 inset shadow 스타일 갱신). 미변경 시 스타일시트 재기록 스킵. **게이트 기준은 "가시 tail 오버플로우"**다 — `visibleHasOverflow = renderStats.overflow.hasOverflow && this._model.isThreadTail` (`:481-482`). 스레딩 중간 프레임의 오버플로우는 다음 프레임으로 흘러 소비되므로 오류·빨간 테두리·`render-error` 이벤트는 체인 **tail 프레임에서만** 발동한다 (`:479-498`, `isOverflowError = overflow > 0 && isThreadTail`).

### 3.8 라인/파트 요소 재사용

| 항목     | 위치                        |
| -------- | --------------------------- |
| 라인 div | `column.element.ts:766-773` |
| 파트 div | `column.element.ts:833-840` |

인덱스 기반 재사용 — 기존 `<div>` 자식이 있으면 재사용, 부족하면 생성, 초과하면 제거. 매 렌더마다 모든 라인/파트 div를 재생성하는 것을 방지.

### 3.9 가이드 컬럼 재사용

| 항목             | 위치                            |
| ---------------- | ------------------------------- |
| 길이 + 속성 비교 | `page.element.ts:574-604`       |
| 비가시 조기 반환 | `guide-column.element.ts:55-56` |

기존 가이드 컬럼 수와 새 컬럼 수가 같으면 기존 요소를 재사용하고 `rect`/`fontSize`/`lineHeight`/`visible` 중 변경된 속성만 갱신. 비가시 시 `innerHTML = ''` 후 즉시 반환.

### 3.10 임시 span 제거

`column.element.ts:738-740` — `data-temporary` 속성을 가진 span(IME 조합 중 생성된 임시 span)을 diff 시작 전 모두 제거. diff 렌더링이 임시 span을 잘못 재사용하는 것을 방지.

### 3.11 AI 처리 오버레이 CSS 토글

`ai-processing-overlay.ts:76-89`(생성, `:77` 1회 가드), `:109-113`(토글) — 오버레이는 한 번만 생성. `setAiProcessingActive()`는 `data-active` 속성만 토글하여 CSS `display`를 변경. `layout()`/`render()`를 트리거하지 않아 비용이 거의 없다.

### 3.12 Skeleton 레이아웃 캐시 (`_layoutCache`)

| 항목      | 값                                                                                                                                               |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| 위치      | `TextFrameEngine._layoutCache` (`text-frame-engine.ts:376-398`)                                                                                     |
| 타입      | `{ hash; columnContents; overflow; overflowContentFrom; tailClampFrom; textContentRef?; effTextStyleRef?; effParagraphStyleRef? } \| null`        |
| 적용 대상 | `_layoutTextIntoColumns()` 진입부                                                                                                                |

> `_layoutCache`는 3필드(`hash`/`columnContents`/`overflow`)가 아니라 **8필드**다. 스레딩 배치 경계(`overflowContentFrom`/`tailClampFrom`)와 R-T2 same-ref 게이트용 참조 3종(`textContentRef`/`effTextStyleRef`/`effParagraphStyleRef`)이 함께 저장된다. 캐시 히트 경로(`:1597-1617`)는 `overflowContentFrom`/`tailClampFrom`까지 전부 복원한다.

`_layoutTextIntoColumns()`가 호출될 때마다 전체 텍스트를 0번째 컬럼부터 끝까지 재배치하는 것을 방지. `_computeLayoutInputHash()`로 입력 매개변수를 해시화하고, 해시가 동일하면 캐시된 `_columnContents`와 `_overflow`를 반환하여 재배치를 생략.

#### 해시에 포함되는 입력 매개변수

`_computeLayoutInputHash()`(`text-frame-engine.ts:3308`)의 실제 키(`text-frame-engine.ts:3308-3369`):

| 매개변수 (키 접두어)                                                                          | 설명                                                                                                                                                                                                                                                                                                                                                |
| -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `textContent`                                                                                | 텍스트 내용. **R-T1 참조 단위 직렬화 캐시** — 배열 소스는 `_TEXT_DIGEST_BY_REF` 정적 WeakMap에서 참조 단위로 digest를 재사용 (키스트로크마다 O(N) 직렬화를 O(1) 조회로)                                                                                                                                                                              |
| `textInlineStyle` (배열 블록별)                                                              | 인라인 런 스타일 중 **배치 영향 필드** (`fontFamily`/`fontSize`/`fontStyle`/`letterSpacing`/`widthRatio`/`spaceRatio`). `fontWeight`/`color`는 글자 폭/라인 높이에 무영향이므로 **해시에서 제외** — 굵게/색상 주입 시 캐시 히트 → 재래핑 생략. 캐시 히트 시 `_refreshInlineStylesOnly()` 경량 패스가 `inlineStyles`만 최신 `textContent`에서 재매핑 |
| `_columnWidths` + `_gaps` (`cw:`/`g:`)                                                       | 컬럼 폭/간격                                                                                                                                                                                                                                                                                                                                        |
| `_lineHeight` (`lh:`)                                                                        | 줄 높이 (fontSize × lineGap)                                                                                                                                                                                                                                                                                                                        |
| `lineGap`/`lineGapMode` (`lg:`/`lgm:`)                                                       | 행간 원시 값 + 모드 — fixed/fixed-min에서 base lineHeight가 결정적이지 않아 원시 값도 키에 포함 (stale 히트 방지)                                                                                                                                                                                                                                   |
| `widthRatio` (`wr:`)                                                                         | 장평                                                                                                                                                                                                                                                                                                                                                |
| `letterSpacing` (`ls:`)                                                                      | 자간                                                                                                                                                                                                                                                                                                                                                |
| `spaceRatio` (`sr:`)                                                                         | 공백 비율                                                                                                                                                                                                                                                                                                                                           |
| `fontSize` (`fs:`)                                                                           | 폰트 크기                                                                                                                                                                                                                                                                                                                                           |
| `_inheritStyle.parentHeight` (`ph:`)                                                         | 단락 높이 (오버플로우 판정)                                                                                                                                                                                                                                                                                                                         |
| `textAlign` (`ta:`)                                                                          | charOffsets 계산에 반영 (정렬은 래핑에 무영향이지만 캐시된 `columnContents`의 charOffsets에 영향)                                                                                                                                                                                                                                                   |
| `verticalAlign` (`va:`)                                                                      | 라인 y 오프셋(alignOffsetMm) 계산에 반영                                                                                                                                                                                                                                                                                                            |
| `spaceBefore`/`spaceAfter`/`leftIndent`/`rightIndent`/`firstLineIndent` (`sb:`/`sa:`/`li:`/`ri:`/`fli:`, 조건부) | 문단 여백 및 좌/우/첫 줄 들여쓰기 (0 또는 미지정 시 키 생략)                                                                                                                                                                                                                                                                                         |
| `hangingPunctuation` (`hp:`)                                                                 | 걸침 여부 — 라인 경계 교정(걸침/금칙)과 charOffsets에 직접 개입 (§TEXT_ENGINE 23 참조)                                                                                                                                                                                                                                                              |
| `wordWrap` (`ww:`)                                                                           | 워드 래핑 여부 — 배치(워드 단위 라인 브레이크)에 직접 개입 (§TEXT_ENGINE 24 참조)                                                                                                                                                                                                                                                                   |
| `contentFrom` (`tf:`, 조건부)                                                                | 스레딩 배치 시작점 — `contentFrom > 0`일 때만 키에 반영 (비-스레딩 문단은 해시 byte 동일 유지)                                                                                                                                                                                                                                                      |
| `tailClampFrom` (`tc:`)                                                                      | **배치 캐시 키에서 제외** — clamp는 StoryEngine 경계 교정의 일회성 입력이고 소모되며, 그 결과(교정된 `columnContents`/tail)가 committed 상태다. pending clamp(`>= 0`)는 캐시 조회를 우회해 반드시 적용된다. 키에 넣으면 소모 직후 render-path `layoutText()`가 캐시 미스로 교정을 잃어 밀어낸 글자가 앞/다음 프레임에 **중복**된다 (§12.2). `_computePrefixHash`의 `tc:`는 prefix 경로가 pending clamp에서 스킵되므로 실사용 키에는 등장하지 않는다 |
| 오버랩 요소 **상대 좌표** (`el.absLeft - textFrame.absLeft`, `el.absTop - textFrame.absTop`) | 단락 기준 상대 위치. 오버랩 요소가 없으면 해시에 포함되지 않음. 키 생성도 `overlayKeysFor()` 정적 헬퍼로 참조 단위 캐싱                                                                                                                                                                                                                             |
| 오버랩 요소 `absWidth/absHeight`                                                             | 오버랩 크기                                                                                                                                                                                                                                                                                                                                         |
| 오버랩 요소 `textWrapMode`                                                                    | 오버랩 처리 모드 (`'contour'`/`'bounding-box'`). 모드 변경 시 캐시 무효화. **값은 `'bounding-box'`다** — 구 `'box'`/`'frame'`에서 리네임됨 (`TextWrapMode = 'contour' \| 'bounding-box' \| 'none'`, `image.type.ts:36`)                                                                                                                                |
| 오버랩 요소 `hasRgba` (`0`/`1`)                                                             | 이미지 rgbaData 존재 여부 — 픽셀 판정(`'contour'`) 가용성 결정                                                                                                                                                                                                                                                                                      |
| 오버랩 요소 `textWrapOffset` (`paddingKey`)                                                  | 패딩 값 (`number`면 `n{val}`, 객체면 `o{top},{right},{bottom},{left}`, 없으면 `0`)                                                                                                                                                                                                                                                                    |
| 오버랩 요소 `displayRect` (`displayRectKey`)                                                  | 실제 판정 기준 영역 — `objectFit`/`'none'` x/y/w/h 변경 감지 (`d:{relLeft},{relTop},{w},{h}`)                                                                                                                                                                                                                                                        |
| 오버랩 요소 **회전 항** (`r:`/`ra:`)                                                         | 상대 회전각 + 회전 AABB. 회전이 없으면(identity) 항상 빈 문자열 — 기존 키와 byte 동일. 회전 존재 시 `r:{deg},ra:{left},{top},{width},{height}` (상세: `paragraph-overlap.ts:425-472`)                                                                                                                                                                  |

> **오버랩 키의 실제 구성**은 `overlayHashKey`(`paragraph-overlap.ts:425-472`) 한 곳에서 결정된다: `"o:" + relLeft,relTop,absWidth,absHeight,mode,hasRgba,paddingKey,displayRectKey + relAngleKey`. 문서의 해시 입력 표는 모드·상대 좌표·크기만 나열했지만, 실제로는 `hasRgba`/`textWrapOffset`/`displayRect`/회전 항도 포함된다.

> **단락 절대 위치(`textFrame.absLeft`/`absTop`)는 해시에서 제외됨**. 오버랩 판정은 단락 rect와 오버랩 요소 rect의 **상대 기하학**에만 의존하므로, 절대 좌표 대신 오버랩 요소의 단락 기준 상대 좌표를 사용한다. 이로써:
>
> - **오버랩 없는 프레임 이동**: 해시 불변 → 캐시 히트 → 재배치 스킵
> - **부모 프레임 통째 이동**: 단락과 오버랩 요소가 동시에 이동 → 상대 좌표 불변 → 캐시 히트
> - **오버랩 요소만 독립 이동**: 상대 좌표 변화 → 캐시 미스 → 재배치 (정확성 유지)

#### 캐시 무효화

- `resetIncrementalState()` 호출 시 `_layoutCache = null` (구조 변경 시). 동시에 `_overlayRectsMm`/`_cursorLineWalkCache`/`_drawListCache`도 리셋된다 — drawList 캐시는 같은 해시 게이트를 공유하므로 `_layoutCache`와 동일 무효화 지점을 갖는다.
- `data` setter 호출 시 → `resetIncrementalState()` → `_layoutCache = null` — **단, 재주입 게이트가 있다**: `_dataInputEquivalent`(`text-frame-engine.ts:5090-5175`, 게이트 `:5110-5118`)가 레이아웃 입력이 동등한 재주입을 감지하면 `resetIncrementalState()`를 **건너뛰어** `_layoutCache`/`_prefixCache`/`_renderShapePreserved`를 보존한다. 동일 데이터 재주입(외부 `data` 세터 왕복 등) 시 캐시 무효화를 회피하는 게이트다 (문서 §3.12에 기존엔 미기재).
- **`updateOverlayContext()`는 `_layoutCache`를 보존** — overlay 위치만 변경 시 사용. `_overlayRectsMm`만 null로 리셋. `PageEngine._refreshTextFrameOverlays()`와 `LayoutTextFrameElement.render()` else 분기에서 사용.
- 입력 매개변수 변경 시 자동으로 해시가 달라져 캐시 미스 → 전체 재배치
- **이미지 로드 완료 시**: `LayoutImageElement.render()`의 캐시 미스(첫 로드) 경로 완료 후 `_notifyTextWrapTextFrames()`가 부모 프레임의 `requestRerenderAffectedTextFrames()`를 호출 → `markStructureChangedAndRender()` → `resetIncrementalState()` → 캐시 무효화 → 재배치. 최초 로딩 시 이미지 canvas가 비어 있는 상태에서 단락이 먼저 렌더링되어 오버랩 판정이 누락되는 문제를 해결.

#### 캐시 히트 시 `inlineStyles` 갱신 (`_refreshInlineStylesOnly`)

해시에서 `fontWeight`/`color`가 제외되어, 굵게/색상 주입만 변경된 경우 캐시 히트가 발생. 이때 캐시된 `columnContents`의 `inlineStyles`는 구 값이므로, `_refreshInlineStylesOnly()` 경량 패스가 `_contents`를 평탄화하여 각 파트의 `inlineStyles[j]`를 최신 `textContent`에서 재매핑. 배치 결과(라인/파트 구조, `charOffsets`)는 캐시된 그대로 유지. `_computePerLineHeights()`도 재호출하여 인라인 `fontSize` 변경 시 `maxFontSize`/`lineHeight` 갱신.

**same-ref 게이트 (R-T2)**: `_layoutCache`가 `textContentRef`와 effective 스타일 참조(`effTextStyleRef`/`effParagraphStyleRef`)를 함께 저장하고, 히트 시 전부 동일 참조면 `_refreshInlineStylesOnly`의 O(placed) 재매핑(+장식 재계산) 자체를 생략한다. 해시 일치만으로는 불충분하다 — `tf:` 키가 조건부라 비-헤드 스레드 프레임은 해시가 동일해도 참조가 다를 수 있고, 굵기·색상 같은 해시 무영향 변경은 effective 참조만 바뀐다. 참조 미저장 캐시는 안전 폴백(재매핑)한다.

#### `_parseContents()` 결과 캐싱 (`_parsedContentsCache` + R-T3 정적 공유)

`_parseContents()`는 `_textContent` 참조 동일성 기반으로 결과를 캐싱. Skeleton 캐시 미스 시에도 `textContent`가 변경되지 않았으면 편집(블록/런 분해)을 생략. `data` setter / `textContent` setter에서 무효화. `updateOverlayContext()`는 `textContent`를 변경하지 않으므로 캐시 보존.

**R-T3 정적 공유 캐시**: 배열 소스의 파싱 결과는 `TextFrameEngine._PARSED_CONTENTS_BY_REF` 정적 WeakMap에 **소스 참조 단위로** 캐시된다 — 스레드 체인의 전 프레임이 동일 스토리 참조를 소유하므로 체인당 1회만 O(N) 파싱을 수행하고 나머지 프레임은 O(1) 조회다 (기존 인스턴스 캐시는 `textContent` setter마다 무효화되어 체인에서 F×O(N)으로 증폭됐다). 전제는 **주입 배열의 in-place 변이 금지**(내용 변경은 항상 새 참조 주입).

#### 효과

| 시나리오                                   | 현재 (캐시 없음)                  | Skeleton 캐시 적용 후                                                                 |
| ------------------------------------------ | --------------------------------- | ------------------------------------------------------------------------------------- |
| 프레임 이동 (오버랩 없음, 컬럼 폭 변경 없음) | `_layoutTextIntoColumns()` 2~8ms  | 해시 계산 ~0.1ms → **캐시 히트 → 0ms**                                                |
| 부모 프레임 통째 이동 (오버랩 요소 포함)     | `_layoutTextIntoColumns()` 2~8ms  | 상대 좌표 불변 → **캐시 히트 → 0ms**                                                  |
| `scheduleRender` 배치 후 동일 입력 재렌더  | `_layoutTextIntoColumns()` 재실행 | **해시 히트 → 0ms**                                                                   |
| 단락 끝 1글자 타이핑                       | 전체 재배치                       | 해시 미스 → 전체 재배치 (정확함)                                                      |
| 장평/자간 변경                             | 전체 재배치                       | 해시 미스 → 전체 재배치 (정확함)                                                      |
| 오버랩 이미지만 독립 이동                  | 전체 재배치                       | 상대 좌표 변화 → 해시 미스 → 전체 재배치 (정확함)                                     |
| 이미지 첫 로드 완료                        | 오버랩 누락 (canvas 비어있음)     | `_notifyTextWrapTextFrames()` → 캐시 무효화 → **재배치로 오버랩 정상 적용**            |
| 인라인 굵게/색상 주입 (인라인 런)          | 전체 재배치                       | `fontWeight`/`color` 해시 제외 → **캐시 히트 → `_refreshInlineStylesOnly` 경량 패스** |
| 인라인 `fontSize`/`fontFamily` 변경        | 전체 재배치                       | 해시 미스 → 전체 재배치 (정확함 — 폭/높이 영향)                                       |
| 연속 타이핑 (캐럿 이후 1글자 추가)         | 전체 재배치                       | **prefix 캐시 히트 → 캐럿 이후만 재배치** (§3.14)                                     |

### 3.14 Prefix 캐시 (`_prefixCache`)

| 항목      | 값                                                                                                     |
| --------- | ------------------------------------------------------------------------------------------------------ |
| 위치      | `TextFrameEngine._prefixCache` (`text-frame-engine.ts:411-419`)                                          |
| 타입      | `{ caretOffset, hash, columnContents, startColumnIdx, startBlockIdx, startRunIdx, startCharIdx } \| null` |
| 적용 대상 | `_layoutTextIntoColumns()` 진입부, `_caretHint`가 설정된 경우                                          |

> 타입에 `caretOffset`이 **존재**하고, `cumulativeOverflow`는 **존재하지 않는다** (구 문서의 필드명은 오기 — `_buildPrefixCache` `:2033-2041`에서도 `cumulativeOverflow` 필드는 없다). 해시는 **캐시된** `caretOffset`(`this._prefixCache.caretOffset`)으로 계산된다.

연속 타이핑 시 재배치 비용을 문단 전체 길이가 아닌 **캐럿 이후 길이**에 비례하도록 단축. `TextEditController._commitPendingInput()`이 `flushRender()` 전에 `model.caretHint = cursorOffset`으로 편집 위치를 전달하면, 엔진이 캐럿 이전 컬럼들의 배치 결과를 재사용하고 이후만 재배치.

**적용 조건** (모두 만족 시, `text-frame-engine.ts:1622-1626`):

- `_caretHint`가 `undefined`가 아니고 `> 0`
- `verticalAlign`이 `'center'`/`'bottom'` **이 아닐 것** (코드는 `!== 'center' && !== 'bottom'` 배제형 검사 — `VerticalAlign` 3값 체계에서 `=== 'top'`과 동치)
- `_prefixCache`가 존재하고 해시가 동일 (해시는 **캐시된** `caretOffset` 기준)

**`_computePrefixHash`** (`computePrefixHashKey` — `src/engine/paragraph-hash.ts` 단일 소스): 캐럿 이전의 plain-text + 배치 영향 인라인 필드(`fontFamily`/`fontSize`/`fontStyle`/`letterSpacing`/`widthRatio`/`spaceRatio`) + 컬럼/스타일 파라미터(`lineGap`/`lineGapMode`/`textAlign`/`verticalAlign`/`spaceBefore`/`spaceAfter`/`leftIndent`/`rightIndent`/`firstLineIndent`/`hangingPunctuation`/`wordWrap` 포함) + 오버랩 상대 좌표를 해싱. `_computeLayoutInputHash`와 동일 키 규칙을 유지한다.

**`_buildPrefixCache`**: 전체 재배치 후 호출. 캐럿 오프셋 이전에 해당하는 컬럼들을 prefix로 저장하고, 재배치 시작점(`startColumnIdx`/`startBlockIdx`/`startRunIdx`/`startCharIdx`)을 계산.

**`_applyPrefixCache`**: prefix 컬럼들을 `this._columnContents`에 복원하고, `_layoutColumnsPass`를 `startColumn`부터 시작하여 재배치. 이후 `_applyLineBreakRules`/`_computeCharOffsets`/`_computePerLineHeights`로 후처리.

**캐시 무효화**: `data` setter에서만 무효화(`:5133`). **`textContent` setter는 `_prefixCache`를 무효화하지 않는다** (`:5209-5215`는 `_plainTextCache`/`_styleRuns`/`_parsedContentsCache`/`_dirty`만 정리 — 필드 주석 `:408-409`에 "해시가 정확성을 보장" 명시). `verticalAlign`이 `center`/`bottom`인 것은 무효화가 아니라 **적용 게이트**다. `layoutText()` 소비 후 `_caretHint`는 자동으로 `undefined`로 리셋.

#### 테이블 `refreshBorder` 증분 갱신

`table.element.ts:651-657` — 보더 속성 변경 시 자식 TD/TR DOM 트리를 재구축하지 않고 엔진 `layout()` + `_layoutStructure()` + `_renderBorder()`만 실행.

#### 테이블 리사이즈 중 write-back 스킵

`table.element.ts:341`(게이트 `if (this._gridResolution && !this._resizeState)`) — 리사이즈 핸들 드래그 중 `_resizeState`가 존재할 때 `data` write-back을 스킵하여 레이아웃 스래싱 방지.

### 3.13 charOffsets 단일 span 구조

| 항목      | 값                                                                |
| --------- | ----------------------------------------------------------------- |
| 위치      | `LayoutColumnElement._applySpanStyle()` (`column.element.ts:291`) |
| 스타일    | `TextFrameEngine.genCharStyleFlat()` (`text-frame-engine.ts:3788`) |
| 적용 조건 | `charOffsetMm !== undefined` (charOffsets 절대 좌표 경로)         |

charOffsets 경로에서는 outer/inner 중첩 span 대신 **단일 span**을 사용한다. absolute 배치이므로 outer의 `width`/`textAlign`이 의미 없고, 정렬은 charOffsets가 직접 산출한다. inner의 `scale`/`transformOrigin`을 단일 span에 직접 적용(`genCharStyleFlat()`).

편집 모드(`editableText=true`)에서도 charOffsets가 활성화되어 단일 span + absolute 배치를 사용한다.
임시 span(optimistic, IME 조합)은 `columnContents`에 포함되지 않으므로, 삽입 시 기준 span의
`data-char-offset`과 `data-swidth`로부터 임시 span의 `left`를 동적 계산한다
(`TextEditController._computeTempSpanLeft()`). 임시 span의 폭/`scale`은 삽입 위치 런의
인라인 스타일(`letterSpacing`/`widthRatio`/`spaceRatio`/`fontSize` 오버라이드 포함)로
`genCharStyleFlat`/`getCharWidths`를 호출해 계산한다.

flexbox 폴백 경로(`charOffsets === undefined`, 외부에서 임의로 `TextPartData`를 생성한 경우)에서만
기존 outer/inner 중첩 span 구조를 유지한다.

| 항목                        | 중첩 span (flexbox)                       | 단일 span (charOffsets)                          |
| --------------------------- | ----------------------------------------- | ------------------------------------------------ |
| DOM 노드 수                 | 글자 수 × 2                               | 글자 수 × 1 (**50% 감소**)                       |
| `_applySpanStyle` DOM 작업  | `querySelector` + inner 생성/갱신         | `textContent` 직접 설정                          |
| `_skipSpanStyleIfUnchanged` | `querySelector` + inner textContent 비교  | `textContent` 직접 비교                          |
| 스타일 속성                 | outer `width`/`textAlign` + inner `scale` | `scale`/`transformOrigin`/`position`/`left` 통합 |
| 편집 모드                   | 미사용 (charOffsets 활성화)               | 임시 span 동적 offset 계산                       |

#### `printPostData` 엔진 전용 API

`buildTextFramePrintPostData()`가 엔진의 `columnContents`/`charOffsets`에서 직접 char 데이터를 생성한다. `printPostData`는 엔진 전용 API이며 `PageEngine.printPostData` 엔진 트리가 단일 소스다 — DOM 요소에서 호출하지 않는다 (mm 단위).

### 3.17 문서에 누락됐던 추가 최적화 (전수 조사 보충 — 2026-10-09)

> 이 절은 본 문서 갱신을 위한 소스 전수 조사에서 **존재하지만 기존 문서에 누락돼 있던** 최적화를
> 보충한다. 항목 대부분은 §2.11-B 키 대조표에 키만 등장하거나 §12에 파편적으로 언급됐을 뿐,
> 독립 절로 정리된 적이 없다.

| #   | 최적화 | 위치 | 설명 |
| --- | ------ | ---- | ---- |
| U1 | `_charWidthByFontCache` 2단 글자 폭 캐시 | `text-frame-engine.ts:340-345` (소비 `:1136`/`:2462`/`:2816`) | `Map<fontFamily\|fontSize, Map<char, widthMm>>` — LRU 조합 키 문자열 생성·해시 조회를 핫 루프에서 우회. §2.1의 `_charWidthCache` 앞단 |
| U2 | cssText 단일 쓰기 경로 | `column.element.ts:341-356` + `genCharStyleFlatCss`/`getCachedCharFlatStyleTop` (`text-frame-engine.ts:3677-3753`) | full 모드 span 재적용을 `cssText` 초기화 + per-property `Object.assign` 대신 **1회 `cssText` 대입**으로 축약. 직렬화 캐시 `_charFlatStyleTextCache`/`_charFlatStyleTopCache`(LRU 5000×2)가 이 경로를 공급 (L-2) |
| U3 | 엔진 data 재주입 게이트 `_dataInputEquivalent` | `text-frame-engine.ts:5090-5175` (게이트 `:5110-5118`) | 레이아웃 입력이 동등한 재주입은 `resetIncrementalState()`를 건너뛰어 `_layoutCache`/`_prefixCache`/`_renderShapePreserved`를 보존 |
| U4 | canvas 글리프 Path2D 캐시 + 미매핑 문자 캐시 | `canvas.element.ts:46-65`(`glyphPathCache`, 8000), `:52-53`/`:174-190`(`unmappedCharCache`) | `(fontId\|char\|weight)`별 Path2D 재사용 + cmap 미매핑 문자 판정 캐시 |
| U5 | canvas 페인트 스킵 + 뷰포트 밖 생략 + a11y 텍스트 게이트 | `canvas.element.ts:202-227`, `:397-426` | `_lastPaintKey`/`_lastDrawList` 참조 동등 게이트(`:422-426`), `offscreen:` 키 뷰포트 밖 fill 생략(`:418`), `_a11yTextValue` 텍스트 노드 재삽입 게이트 — §12.1 ⑦과 동일 메커니즘, 범용 canvas 경로 절에 미기재였음. **뷰포트 밖 생략의 재노출 복구는 문단 단위 `IntersectionObserver`(`_watchViewport`)가 소유** — 스크롤·호스트 zoom은 `paint()`를 재호출하지 않으므로 IO 없이는 재노출 문단이 빈 캔버스로 남는다 (2026-10-09 결함 수정) |
| U6 | `_ascentRatioCache` | `text-frame-engine.ts:2576-2598` | `fontName`별 ascent ratio 메모 (`ascent\|${fontName}` 단일 키) — canvas baseline 경로 |
| U7 | 장식 rect diff 렌더링 | `column.element.ts:415-455` | `data-deco-key` 키 기반 장식 div 재사용 + 조건부 스타일 쓰기 |
| U8 | 페이지 `_structureDirty` + 문서 페이지 루프 레이아웃 게이트 | `page.element.ts:145`, `document.element.ts:283-287` | `if (page._structureDirty \|\| page.engine?.dirty \|\| !page.engine) page.layout()` — dirty 없는 페이지는 문서 레이아웃에서 구조 패스 전체 생략 |
| U9 | 페이지 루트 `contain: layout paint style` | `page.element.ts:560-567` | 페이지 단위 paint/composite 스코프 클리핑 (L-3) |
| U10 | 프레임 보더 방향별 재사용 `_borderEls` | `frame.element.ts:83-85`, `:622-660` | 방향별 보더 div 재사용/갱신/제거 — §2.9는 테이블 `_borderEdgeMap`만 다룸 |
| U11 | 테이블 리사이즈 rAF 스로틀 + 3px 임계 + 이벤트 억제 | `table.element.ts:790-810`(rAF), `:790-793`(3px), `:828-831`(드래그 중 `framePropertyChange` 억제), `:867-868`(pointerup 단일 스냅숏) | §4.8/§4.9는 LayoutEditController만 다룸 |
| U12 | `_setRowMetrics`/`_setCellMetrics` change-gated 레이아웃 | `tr.element.ts:145-154`, `td.element.ts:417-435` | 메트릭 실제 변경 시에만 `layout()` |
| U13 | textFrame `_layoutStructure` 구조 불변 패스트패스 | `text-frame.element.ts:276-306` | content/column/gap/스타일/부모 치수 불변 시 `data` setter 대신 `updateOverlayContext`(캐시 보존) 호출 |
| U14 | `render()` else-분기 overlayChanged 게이트 | `text-frame.element.ts:447-473` | 오버레이 배열이 실제 변경됐을 때만 `updateOverlayContext` |
| U15 | `_computeRenderStats` model-only 통계 | `text-frame.element.ts:738-796` | `render-complete` 페이로드를 DOM/GBCR 읽기 없이 모델 데이터만으로 산출 |
| U16 | canvas `_applyHostStyle` dataset.key 게이트 | `canvas.element.ts:306-321` | JSON 키 비교로 스타일 시트 재작성 스킵 |
| U17 | tr/td `_rebuildingChildren` 전파 | `frame.element.ts:851-860`, `tr.element.ts:105-112`, `td.element.ts:173-180` | 테이블 복원 시 셀 하위 중복 layout/render 억제 (§3.4는 frame 단일 레벨만 기재) |
| U18 | `_lastDigestKey`/`_lastDigest` 핫패스 메모 | `text-frame-engine.ts:330-331`, `:3288-3299` | textContent digest 인스턴스 메모 (R-T1 WeakMap 앞단) |
| U19 | 이미지 캔버스 크기 재설정 회피 | `image.element.ts:425-430`, `:370-372` | 크기 불변 시 width/height 재설정 대신 `clearRect`+`drawImage` (깜빡임·비용 회피) — §2.5는 동기 캐시 히트 경로만 기재 |
| U20 | 기타 가드 | `frame.element.ts:548-549`(`_ensureResizeHandles` 8개 조기 반환), `:480`(`_labelEl` dedup), `page.element.ts:340`(`_measurePpm` 조기 반환), `text-frame.element.ts:287`/엔진 `:5168`(`transformShallowEqual`), `page.element.ts:778-794`(`requestThreadRelayout` microtask 배치) | 소규모 조기 반환·배치 가드 |

---

## 4. 이벤트/입력 최적화

### 4.1 TextEditController 디바운스 렌더링 (`_debouncedRender`)

| 항목      | 값                                                                     |
| --------- | ---------------------------------------------------------------------- |
| 위치      | `text-edit-controller.ts` (`_debouncedRender` / `_commitPendingInput`) |
| 메커니즘  | 보류 중 rAF 취소 → **rAF 프레임 병합**                                 |
| 통합 대상 | 키 입력, Backspace, Delete, Enter, 붙여넣기, 문자 입력                 |

`_debounceTimer`에 보류 중인 rAF가 있으면 취소하고 새 rAF 스케줄링. rAF 콜백에서
`_commitPendingInput()`이 실행된다:

- **`model.hasPendingChanges === true`** → `textFrame.flushRender()`로 **동기 커밋** 후 같은 프레임 안에서 `_notifyTextChange` + `_notifyCursorMove`를 **프레임당 1회** 발행. `textContent` setter의 `_dirty`는 `render()`의 `layoutText()`에서만 커밋되므로, dirty가 남은 채 `textChange` 이벤트를 먼저 쏘면 이벤트 구독자가 `element.data` → `engine.extractData`를 읽는 순간 dirty 가드가 throw된다. 커밋 → 알림 순서는 반드시 유지된다.
- **dirty가 아닐 때** → `textFrame.scheduleRender()` (queueMicrotask 배치 참여).

연속 타이핑 시 같은 프레임 내 여러 키 입력은 하나의 rAF로 병합되어 `layoutText()` 전체
재배치가 **프레임당 1회**로 수렴한다. 대기 구간의 시각 피드백은 optimistic span(§4.2)이
담당한다. `destroy()` 시에도 보류 중 입력이 있으면 `_commitPendingInput()`으로 커밋 → 알림
순서를 유지한다.

Enter/compositionend 핸들러는 커서/선택 동기 갱신이 필요하므로 여전히 동기
`flushRender()` + 즉시 이벤트를 사용한다. blur/compositionstart/compositionupdate/compositioncancel
핸들러는 `scheduleRender()`를 사용해 배치에 참여한다.

> **커밋 → 이벤트 순서 계약**: 커밋(`flushRender()`의 render)과 이벤트 발행(`textChange`/`cursorMove`)은
> rAF 프레임에서 1회로 병합되어 순서가 보장된다 — dirty가 남은 채 이벤트를 먼저 쏘면 구독자의
> `extractData` 읽기가 dirty 가드에 걸린다. Enter/compositionend는 동기 `flushRender()`로 즉시 실행한다.
> 키 입력당 O(N) `inlineToPlain`은 `model.plainText` 캐시 getter로 회피한다.

### 4.2 낙관적 span (optimistic span)

| 항목 | 값                                         |
| ---- | ------------------------------------------ |
| 위치 | `text-edit-controller.ts:115`(`_optimisticSpan`), `:117`(`_optimisticSpanWidthMm`) |

입력 즉시 `_optimisticSpan`에 글자를 삽입하여 사용자에게 시각적 피드백 제공. `render()` 대기 시간 동안 사용자가 입력한 글자를 즉시 볼 수 있으며, `render()` 후 `renderText()`가 실제 span으로 교체.

### 4.3 마우스 좌표 최신성

| 항목 | 값                                          |
| ---- | ------------------------------------------- |
| 위치 | `text-edit-controller.ts:143-144`(필드), `:724-725`/`:740-741`/`:768-769`(저장), `:781`/`:856`(읽기) |

`_onMouseMove`가 매 mousemove 이벤트마다 `_lastMouseX`/`_lastMouseY`를 저장하고 `requestAnimationFrame` 콜백에서 읽음. 빠른 마우스 이동 중에도 드래그 선택이 커서를 정확히 따라가도록 보장.

### 4.4 커서 dirty + rAF 단일 스케줄링

| 항목 | 값                        |
| ---- | ------------------------- |
| 위치 | `cursor.element.ts:15-45` |

`_dirty` 플래그 + 단일 `_rafId`로 커서 위치 변경 시 중복 DOM 스타일 기록을 방지. 이미 스케줄된 rAF가 있으면 재스케줄하지 않음.

**커서 rect 읽기 단일화 (L-1, 2026-09-15)**: `TextEditController._onInput`의
optimistic-span 동기 커서 갱신은 rAF 스케줄(`_scheduleCursorSelectionUpdate`)로
병합됐다 — 같은 프레임의 rAF 커밋(`_debouncedRender` → postRender)이 커서를
재배치하므로, 입력 경로의 동기 `getBoundingClientRect`는 키당 2회 강제 리플로우
중 1회였다(실측: GBCR 셀프타임 705→316ms, −55% (성능 감사 세션 — L-1 실측 기록,
구 PAGE_STRUCTURE_PERF_AUDIT.md §2.2a는 2026-09-16 흡수 후 제거)). 스케줄된 rAF는 postRender의 `_cancelCursorSelectionUpdate`가 소비하므로
커밋 도달 프레임에서 갱신 1회로 수렴하고, 커밋 전 시각 피드백은 optimistic
span이 담당한다. postRender의 소량 동기 배치(`POST_RENDER_DEFER_THRESHOLD` ≤8)
는 기존 실측 계약(6.4→14.6ms)을 유지하며, 조합(IME) 경로는 동기 갱신을 유지한다
(조합 underline과의 같은 프레임 정합 — 계약 EDITING_TEXT §1.4).

### 4.5 선택 하이라이트 div 풀 재사용

| 항목 | 값                               |
| ---- | -------------------------------- |
| 위치 | `selection.element.ts:10, 28-51` |

`_pool: HTMLDivElement[]`를 유지하여 선택 영역 변경 시 미사용 div는 `visibility: hidden`으로 숨기고, 인덱스로 재사용. 범위 수가 증가할 때만 새 div를 생성. 매 선택 변경마다 div를 생성/파괴하는 것을 방지.

### 4.6 EditManager `_dispatching` 재진입 가드

| 항목 | 값                                               |
| ---- | ------------------------------------------------ |
| 위치 | `edit-manager.ts:256`(필드) (모든 `_dispatch*` 메서드) |

이벤트 리스너가 추가 이벤트를 트리거할 때 무한 루프/중복 처리를 방지. `_dispatching === true`이면 즉시 반환. `try/finally`로 플래그를 리셋.

### 4.7 EditManager `_modeChangeSuppressed`

| 항목 | 값                             |
| ---- | ------------------------------ |
| 위치 | `edit-manager.ts:353`(필드), `:585-592`/`:2002-2006`/`:2322-2326`/`:2363-2367`/`:2427-2431`/`:3136-3140` (연쇄 호출 지점) |

여러 모드 세터가 내부적으로 연쇄 호출될 때 중간 `modeChange` 이벤트 발생을 억제. 플래그 설정 후 연쇄 호출, 플래그 해제 후 최종 1회만 이벤트 발생.

### 4.8 LayoutEditController rAF 스로틀링

| 항목     | 위치                              |
| -------- | --------------------------------- |
| 드래그   | `layout-edit-controller.ts:722`   |
| 리사이즈 | `layout-edit-controller.ts:1107`  |

`requestAnimationFrame`으로 프레임 위치/크기 갱신을 60fps 이내로 스로틀링. 매 mousemove마다 `layout()` + `render()`를 실행하지 않고 다음 프레임에 1회만 실행.

### 4.9 LayoutEditController 3px 임계값

| 항목     | 위치                                  |
| -------- | ------------------------------------- |
| 드래그   | `layout-edit-controller.ts:715`       |
| 리사이즈 | `layout-edit-controller.ts:1101`      |

`Math.abs(deltaX) > 3 || Math.abs(deltaY) > 3`일 때만 `dragMoved`/`moved`를 `true`로 설정. 미세한 마우스 이동을 드래그/리사이즈로 처리하지 않음.

### 4.10 제스처 중 엔진 mm 교차 필터링 및 단일 rAF 오버랩 동기화

| 항목     | 위치                                  |
| -------- | ------------------------------------- |
| 영향 문단 추적·누적 | `frame.element.ts` (`startDragTracking`, `collectAffectedTextFrames`, `accumulateAffectedTextFrames`, `flushDragRerender`) |
| 단일 rAF 오버랩 동기화 | `layout-edit-controller.ts` (`_collectDragOverlapTextFrames`, `_syncGestureOverlapPreview`) |

드래그/리사이즈 시작 시 참여 프레임 전원(단일·다중 선택·Lockup 멤버)에 `target.startDragTracking({ externalRerender: true })`를 호출해 시작 시점의 교차 문단 집합을 선제 누적하고, setter 내부의 별도 `_dragRafId` 예약을 억제(`_externalDragRerender = true`)한다.

#### Frame 엔진 mm 교차 필터링 영향 단락 수집 (`collectAffectedTextFrames`)

`frame.element.ts` — 드래그/리사이즈 중 프레임과 엔진 mm 기하로 교차하는 형제 프레임(`checkTextWrapMm(sibling.engine, this._engine)`)의 자식 단락만 수집하고 `accumulateAffectedTextFrames()`에 누적한다. 매 프레임 형제 전체 순회 비용을 줄이면서도, 제스처 중 한 번 겹쳤다가 벗어난 문단까지 누적 집합에 유지해 회피 잔상을 방지한다.

#### 컨트롤러 단일 rAF 동기화 vs Frame 자체 rAF 배치

- **`LayoutEditController` 프레임 드래그/리사이즈 (`externalRerender: true`)**: setter의 `_scheduleRerenderAfterGeometryChange()`가 내부 `_dragRafId` 예약을 생략하고, 컨트롤러의 단일 rAF 안에서 기하 반영 직후 `_syncGestureOverlapPreview(docEl, { extraTextFrames })`가 동일 페이지 누적 영향 문단과 타 면 foreign 변경 페이지 문단을 한 번에 `renderForDrag()`로 동기 갱신한다 (`static`/`absolute` 이중 rAF 비동기 경합 제거 — `EDITING_LAYOUT.md` § 13.8).
- **`ImageEditController` 이미지 드래그/리사이즈 (`externalRerender: false`, 기본값)**: 부모 프레임에 `startDragTracking()`을 호출하고 `_scheduleDragRerender`로 단일 `requestAnimationFrame`을 스케줄해 동일 rAF 프레임 내 여러 setter 호출을 1회 갱신으로 배치한다.

#### 드래그 중 diff 렌더링 경로 (`renderForDrag`)

`frame.element.ts:_renderAffectedTextFrames(affected, isDrag=true)` 및 `layout-edit-controller.ts:_syncGestureOverlapPreview` — 드래그/리사이즈 중에는 `markStructureChangedAndFlushRender()` 대신 `textFrame.renderForDrag()`(`text-frame.element.ts`)를 호출. `renderForDrag()`는 `_perfStructureChanged`를 명시적으로 `false`로 설정하고 `flushRender()`만 실행.

> **주의**: 드래그 중 영향 문단이 canvas 모드면 `render()`가 `renderMode` 분기를 통과해 `_renderCanvas()`로 그려진다 — canvas 경로에서도 Skeleton/drawList 해시가 동일하게 히트하므로 드래그 중 재배치 스킵 계약은 유지된다.

- **비드래그 경로**(`markStructureChangedAndFlushRender`): `_perfStructureChanged = true` → `render()`에서 `resetIncrementalState()` + `layoutStructure()` + 전체 재생성. 드래그 종료(`flushDragRerender`) 및 비드래그 setter에서 사용.
- **드래그 경로**(`renderForDrag`): `_perfStructureChanged = false` 유지 → `render()`에서 `layoutText()`만 호출 (Skeleton 캐시 히트 시 즉시 반환) → `_perfShouldFullRecreate()`가 `false` → diff 기반 `renderText()` → `_skipSpanStyleIfUnchanged`가 모든 span 스킵.

이로써 드래그 중 매 프레임 `replaceChildren()` + 전체 span 재생성이 발생하던 성능 저하를 해결. 텍스트 내용이 아닌 프레임 위치만 변경된 경우 Skeleton 캐시가 히트하면 0ms에 가까운 렌더링.

### 4.11 LayoutEditController lockAxis 메모이제이션 (`resolveAxisLock`)

| 항목 | 값                                              |
| ---- | ----------------------------------------------- |
| 위치 | `frame-geometry-strategy.ts` (`resolveAxisLock`), `layout-edit-controller.ts` |

Shift 제약 드래그 중 첫 의미 있는 이동(≥1mm)이 발생할 때 잠금 축(`'x' | 'y'`)을 한 번 결정하고 드래그 세션 종료(또는 Shift 해제)까지 유지. 매 이벤트마다 축을 재계산하지 않음.

### 4.12 LayoutSelectionController marquee rAF + 3px

| 항목 | 값                                              |
| ---- | ----------------------------------------------- |
| 위치 | `layout-selection-controller.ts:60-64`(필드), `:322`(3px 게이트), `:419`(rAF) |

marquee 선택 시 3px 이동 임계값 통과 후에만 `requestAnimationFrame`으로 marquee DOM 갱신을 스케줄링. 매 mousemove마다 marquee를 갱신하지 않음.

### 4.13 InsertController `_lastPreviewRect` 재사용

| 항목 | 값                                          |
| ---- | ------------------------------------------- |
| 위치 | `insert-controller.ts:22, 99, 111-112, 153` (변경 없음 확인) |

마지막으로 계산된 미리보기 rect를 저장하고 재사용. 매 mousemove마다 처음부터 미리보기 rect를 재계산하지 않음.

### 4.14 InsertController 컨테이너 후보 Map 스코어링

| 항목 | 값                             |
| ---- | ------------------------------ |
| 위치 | `insert-controller.ts:397-399` |

드래그 영역의 네 모서리에서 `elementsFromPoint`를 호출하고 각 컨테이너의 히트 수를 `Map`으로 스코어링. 가장 깊은 완전 포함 컨테이너를 선택. 모든 요소를 반복적으로 조회하지 않음.

### 4.15 InsertController 기하 fallback 지연

| 항목 | 값                             |
| ---- | ------------------------------ |
| 위치 | `insert-controller.ts:435`     |

> `querySelectorAll('x-layout-frame')` 전체 스캔은 코너 히트 테스트가 **유효한 frame-only 후보를 못 찾을 때에만** 실행된다 (`:432` `hasValidFrameCandidate` 게이트 — `!lock && !items.some(type !== 'frame') && contentType !== 'table'`).

코너 히트 테스트로 유효한 프레임 후보를 찾지 못한 경우에만 `querySelectorAll('x-layout-frame')` 전체 스캔 실행. 일반적인 경우 비용이 큰 전체 문서 프레임 스캔을 지연.

### 4.16 PlaceGun 미리보기 요소 재사용

| 항목 | 값                                      |
| ---- | --------------------------------------- |
| 위치 | `place-gun-controller.ts:49`(`_previewEl`), `:56`(`_highlightTarget`) |

`_previewEl`과 `_highlightTarget` 참조를 유지하여 매 mousemove마다 미리보기 요소를 재생성하지 않음. 필요할 때만 제거.

### 4.17 텍스트 영역 스타일 JSON 가드

| 항목 | 값                                      |
| ---- | --------------------------------------- |
| 위치 | `text-edit-controller.ts:118`(필드), `:3596-3597`(비교·갱신) |

`JSON.stringify`로 직렬화한 스타일 객체를 `_lastStyleJson`과 비교하여 동일하면 textarea 스타일 재적용을 스킵.

---

## 5. 메모리 관리

### 5.1 이미지 캐시 생명 주기

| 항목             | 위치                                                                      | 설명                                                                                                 |
| ---------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| resolved URL     | `_cachedResolvedUrl`                                                      | `image.element.ts:105`                                                                               |
| HTMLImageElement | `_cachedImage` + `_cachedImageSrc`                                        | `image.element.ts:87-93`                                                                             |
| 로딩 Promise     | `_imageLoadingPromise` (동일 URL 동시 로드 통합)                          | `image.element.ts:99, 383-384`                                                                       |
| blob URL 캐시    | `imageUrlCache` (호스트 앱 `apps/cts/layout/src/lib/layout-loader.ts:150`) | URL → blob URL Map. `releaseLayoutImageCache()`(동일 파일 :191-195)로 앱 수명 주기 종료 시 전체 해제 |

캐시 히트 시 동기 `drawImage` 경로로 진행하여 `await` 없이 빈 프레임 없이 즉시 렌더링 (`image.element.ts:293-295`).

#### blob URL 해제 정책

blob URL의 수명은 **호스트 앱의 모듈 레벨 `imageUrlCache`**가 관리한다 — 같은 URL은 세션 내 재사용되므로, 요소가 DOM에서 분리되면(disconnectedCallback) 해제하지 않고 캐시도 보존한다(`image.element.ts:132` 코멘트 참조). 이미지 캐시는 URL 변경(`data`/`url` setter) 또는 명시적 `_clearImageCache()` 호출 시에만 무효화된다. 엔진 주입용 rgbaData는 로드 완료 시 1회 추출하며, 이후 오버랩 판정은 typed array/비트맵 스캔으로 동작한다.

---

## 6. 기하/알고리즘 최적화

### 6.1 mergeTextWrapParts O(n) 병합

| 항목 | 값                         |
| ---- | -------------------------- |
| 위치 | `engine/overlap-engine.ts` |

오버랩 파트를 `x1` 기준 정렬 후 O(n) 순회로 겹치는/접하는 구간을 병합. 텍스트 래퍼가 처리해야 할 구간 수를 감소.

### 6.2 타원 기반 픽셀 컬링

| 항목 | 값                                             |
| ---- | ---------------------------------------------- |
| 위치 | `engine/overlap-engine.ts` (ellipse detection) |

`textWrapOffset`이 설정된 경우 `opaqueColumns: Set<number>`로 불투명 픽셀의 열을 기록. 정규화된 타원 거리(`ndx² + ndy² ≤ 1`) 조건으로만 차단 여부를 판정. 투명 픽셀은 제외. 기하 fallback은 캔버스를 사용할 수 없는 경우에만 사용.

### 6.3 GridCalculatorEngine editableHeight 정수 절사

| 항목 | 값                              |
| ---- | ------------------------------- |
| 위치 | `grid-calculator-engine.ts:103, 122` |

`Math.floor((height - padding) / lineHeight) * lineHeight`로 편집 가능 높이를 항상 lineHeight의 정수 배로 보장. 소수 라인으로 인한 분할 레이아웃을 방지.

### 6.4 staticGridContainment 조기 거부

| 항목 | 값                                 |
| ---- | ---------------------------------- |
| 위치 | `static-grid-containment.ts:48-63` |

음수 left/top, 무효 width/height, 컬럼/라인 초과 등 부적절한 static 삽입 위치를 즉시 `false` 반환. 전체 검증을 수행하기 전에 빠르게 거부.

### 6.5 flipLayout metricsById Map

| 항목 | 값                                     |
| ---- | -------------------------------------- |
| 위치 | `page-engine.ts:686`(`_collectFrameMetrics`), `:559`(`flipLayout`) |

프레임 mm 메트릭을 `metricsById` Map으로 미리 수집하여 레이아웃 플립 중 재계산을 방지. `PageEngine.flipLayout()`이 `_collectFrameMetrics()`로 엔진 트리에서 `absWidth`/`absHeight`를 수집한 후 `FrameEngine.flipLayout()`에 전달. `frame.lock === true`인 서브트리는 변경 없이 원본 반환.

### 6.6 테이블 seen Set 중복 셀 제거

| 항목 | 값                                     |
| ---- | -------------------------------------- |
| 위치 | `table-keyboard-controller.ts:608-612` (변경 없음 확인) |

셀 블록 선택 영역 확장 시 `Set<string>`(키 **`cell.id`**)으로 동일 물리 셀의 중복 추가를 방지. 병합된 셀을 스팬할 때 중복을 방지.

### 6.7 테이블 removeSet 배치 제거

| 항목 | 값                                           |
| ---- | -------------------------------------------- |
| 위치 | `table-structure-editor.ts:55-77` |

셀 병합 중 제거할 물리적 인덱스를 `Set<string>`으로 수집한 후 역순으로 한 패스에 제거. 같은 행을 반복적으로 splice하는 것을 방지.

### 6.8 FrameEngine GC 인스턴스 재사용 (`_gcParamsEqual`)

| 항목 | 값                                          |
| ---- | ------------------------------------------- |
| 위치 | `frame-engine.ts:1184-1187`(재사용 판정), `:1734-1758`(`_gcParamsEqual`) |

`_buildFrameEngine`이 기존 `GridCalculatorEngine`의 입력 파라미터와 새 옵션을 비교해 동일하면 GC 인스턴스를 **재사용**하고 `_calcColumnGridCoords()` 재실행을 스킵한다. 비교 필드: `width`/`height`/`paddingTop/Right/Bottom/Left`/`columns`/`gap`(`valueEqual`)/`paragraphStyle`/`textStyle`(참조 동등)/`isFrame`. `layout()`마다 GC를 재생성하면 열 좌표 재계산이 O(열)로 반복되는 것을 방지한다.

### 6.9 테이블 셀 프레임 엔진 스태시 (`prevCellFrameEnginesById`)

| 항목 | 값                                                                                     |
| ---- | -------------------------------------------------------------------------------------- |
| 위치 | `page-engine.ts:869, 992, 996, 1069-1081` + `frame-engine.ts:1670-1728` |

테이블 구조 편집(병합/분할/행삽입/삭제) 후 `buildCellFrameEngines`이 셀 프레임 엔진을 재구축할 때, 이전 프레임 id 스태시(`Map<frameId, FrameEngine>`)에서 엔진을 복원한다. 소비 시 맵에서 삭제해 이중 재사용을 방지하며, 라벨 이동(행/열 삭제, 병합/분할)에도 textFrame `_layoutCache`와 image `rgbaData`가 보존된다. `TableElement._layoutStructure()`도 `TableEngine.collectPrevCellFrameEngines()`(`:577-593`)로 스냅숏을 사전 수집한다.

> **이중 복원 체인**: `TableEngine.layout()`은 재호출마다 새 `TableCellEngine`을 생성하므로, **cellLabel 키 기반** 복원 맵 `prevFrameEngines`(`table-engine.ts:668-672`)으로 기존 `frameEngine` 참조를 셀 라벨별로 이어붙인다 (구조 무편집 layout 왕복 시 캐시 보존). 구조 편집(라벨 이동) 시에는 cellLabel이 깨지므로 id 기반 `prevCellFrameEnginesById` 스태시가 폴백한다 — 두 단계가 상호 보완.

### 6.10 ThreadEngine 입력 불변 스킵 + 커밋 기록 (`_lastInputByThread`/`_committedByThread`)

| 항목 | 값                                       |
| ---- | ---------------------------------------- |
| 위치 | `thread-engine.ts:103`(`_lastInputByThread`), `:110`(`_committedByThread`), `:403`/`:570`(판정·기록) |

스레딩 재배치 시 **스레드별 입력 불변 스킵**을 수행한다. `_lastInputByThread`는 마지막 배치의 `[storyContent, ...contentFromChain]` 참조를 보관해, 스토리 참조가 동일하면 story 전체 직렬화·해시 구성 비용(R3)을 참조 비교로 대체한다. `_committedByThread`는 마지막 확정 contentFrom 연쇄를 기록해 **범위-증명 tail 스킵**(`_istextFrameClean`, §12.2)이 편집 범위와 무관하게 유효한 tail 증명을 재사용하게 한다. `_staleSkippedByThread`는 배치를 스킵한 프레임 id 집합으로, 포커스 진입 시 `ensureThreadtextFramesFresh`가 DOM 렌더·textarea/runMap 동기 필요성을 판정하는 잔여 경로 방어에 쓰인다.

### 6.11 ThreadEngine `_istextFrameClean` 범위-증명 스킵

| 항목 | 값                          |
| ---- | --------------------------- |
| 위치 | `thread-engine.ts:608`(판정), `:644-679`(`_lastVisibleChar` 헬퍼) |

편집점 "앞" 프레임은 배치를 스킵한다 — 프레임의 마지막 가시 문자(`_lastVisibleChar`)를 비교해 편집이 해당 프레임의 가시 범위에 영향을 주지 않으면 재래핑을 생략한다. `hasLayoutCache`(`:608`)가 전제다. 하류 프레임의 재래핑은 필연(§12.2)이지만, 앞 프레임만이라도 O(프레임) 재배치를 구제한다 (③ 하류 시프트 보존과 조합).

---

## 7. 렌더링 핫 경로 전체 흐름

```
이벤트 (스타일 변경 / 프레임 이동 / 텍스트 편집)
  │
  ├─ textFrame setter (textStyle/column/gap/...)
  │   ├─ this.layout()          [동기]
  │   ├─ _perfStructureChanged = true
  │   └─ this.scheduleRender()  [queueMicrotask 배치]
  │
  ├─ text edit input
  │   └─ _debouncedRender()     [rAF 프레임 병합: 보류 rAF 취소 → 재스케줄]
  │       └─ _commitPendingInput()
  │           ├─ model.hasPendingChanges → flushRender()  [동기 커밋 — §4.1]
  │           │   └─ 같은 프레임에 _notifyTextChange/_notifyCursorMove 1회
  │           └─ 아니면 → scheduleRender()  [queueMicrotask 배치]
  │
  ├─ text edit (Enter/compositionend — 동기 커서 갱신 필요)
  │   └─ textFrame.flushRender()  [대기 중 배치 취소 + 즉시 render()]
  │
  ├─ frame drag/resize
  │   └─ _scheduleDragRerender() [requestAnimationFrame 배치]
  │
  ├─ frame setter (비드래그)
  │   └─ scheduleRerenderAffectedTextFrames() [queueMicrotask 배치]
  │
  ── 마이크로태스크 / rAF ──
  │
  └─ textFrame.render()
      ├─ _perfShouldFullRecreate() → 전체 재생성 or 증분?
      │
      ├─ model.layoutText()
      │   └─ _layoutTextIntoColumns()
      │       ├─ _computeLayoutInputHash() 히트? → 캐시 반환
      │       └─ 미스 → 전체 재래핑
      │           └─ _charWidthMm() per char
      │               ├─ _charWidthCache 히트? → 즉시 반환
      │               └─ 미스 → opentype.js → 캐시 저장
      │
      └─ column.renderText()  ← ※ DOM 모드 (포커스 문단 or renderMode='dom')
          ├─ colStyle 변경? → _cachedColStyleKey 비교 (+CSSOM 무효화 감지)
          │   ├─ 변경 → 스타일 시트 재구축
          │   └─ 미변경 → 스킵
          │
          └─ span diff 루프 (data-source-offset key)
              ├─ 임시 span 제거
              ├─ 라인/파트 div 재사용 (인덱스 기반)
              ├─ 재사용 span + 동일 내용?
               │   ├─ _skipSpanStyleIfUnchanged → true → 스킵
               │   │   (data-offset + data-source-offset + data-char-offset
               │   │    + data-inline-key + data-line-max-fs + textContent — §3.1)
               │   └─ false → _applySpanStyle
               │       ├─ genCharStyle → _charOuterStyleCache
               │       │   (LRU, 키: char|wr|ls|sr|fs|lmfs|fontName|ol)
              │       └─ genCharInnerStyle → 단일 키 메모이제이션
              └─ 신규 span → _createSpanElement
```

**canvas 모드 분기** (`textFrame.render()` — `renderMode` 분기, 기본 `'canvas'`):

```
renderMode === 'canvas'  (canvas 문단 — 문서의 대다수)
  └─ _renderCanvas()
      ├─ 기존 x-layout-column 제거 + x-layout-canvas 확보 (재사용)
      ├─ canvasEl.engine = model; canvasEl.paint()
      │   └─ engine.drawList  [_computeLayoutInputHash 게이트 캐시]
      │       ├─ 해시 히트 → O(1) 재사용 (span 트리 재구축 전체 생략)
      │       └─ 미스 → buildTextFrameDrawList(engine)
      │           (printPostData와 동일 워크 — 엔진 게터만 소비)
      │       └─ paint: mm×ppm 변환 → glyph Path2D/fillText
      │           (runStyleRef 페인트 시점 해석 — 굵기/색상 stale 불가)
      └─ postRender(false, 0)  [커서/선택 배치는 히트 레이어 경로]

  → 타이핑 핫패스에서 비-포커스 문단은 span diff 루프 자체가 소멸한다
    (L-2 실측: DOM 경로의 재스타일 대상 96%가 비-포커스 문단).
    렌더 모드 = 편집 표면 계약 상세는 TEXT_ENGINE.md §28 참조.
```

---

## 8. 캐시 용량 튜닝 가이드

| 캐시                   | 용량           | 근거                                                                                                                                                               |
| ---------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `_charWidthCache`      | 5000           | 한국어 11,172 음절 + ASCII + 기호. 폰트×크기 조합 2~3개 고려 시 충분.                                                                                              |
| `_charOuterStyleCache` | 5000           | `${char}\|${widthRatio}\|${letterSpacing}\|${spaceRatio}\|${fontSize}\|${lineMaxFontSize}\|${fontName}\|${outline}` 키. 장평/자간/공백비율/폰트크기/혼용폰트/외곽선 조합 × 고유 문자. |
| `_charInnerStyle`      | 1              | 모든 글자 동일 내부 스타일.                                                                                                                                        |
| `_parsedFonts`         | 무제한 (`Map`) | 등록된 폰트 패밀리 수는 제한적.                                                                                                                                    |
| `_overlayRectsMm`      | 무제한 (`Map`) | 렌더링 사이클당 오버랩 요소 수는 제한적. 매 사이클 재구축.                                                                                                         |

### 용량 증설이 필요한 시나리오

- **다국어 문서** (한/영/중/일 혼용): `_charWidthCache` 10000 권장
- **다중 폰트 문서** (3+ 패밀리 동시 사용): `_charWidthCache` 10000 권장
- **다중 장평 문서** (5+ widthRatio): `_charOuterStyleCache` 10000 권장

---

## 9. 최적화되지 않은 영역

| 영역                       | 메서드                      | 문제                                                                                                                                                                                                                                                               |
| -------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `_getAllColumns()`         | `EditCoordinateMapper`      | 호출마다 `querySelectorAll('x-layout-column')` 수행 (`text-edit-coordinate-mapper.ts:581-583`) — **3개 호출 지점** (`getLineRect`:138, `getFirstColumnRect`:499, `getSpanByOffset` 폴백:601). 히트테스트·라인 소속 판정은 엔진 단일 경로로 전환되어 이 목록을 쓰지 않는다 (§10 후보) |
| `getCharRect()`            | `EditCoordinateMapper`      | 엔진 쿼리 단일 경로로 전환 완료 (구 `useEngineCoordinateQueries` 플래그·DOM 배치 맵은 소거됨 — 2026-09-16)                                                                                                                                                         |
| `getCharOffsetFromPoint()` | `EditCoordinateMapper`      | 엔진 히트테스트(`TextFrameEngine.getOffsetFromPoint`) 위임 단일 경로로 전환 완료 (2026-09-16 인터랙션 레이어 상시화 — 구 span binary search·span마다 GBCR 경로 소거). `getNearestOffsetFromPoint`도 동일 메서드 위임                                                                  |
| `getTextRange()`           | `EditCoordinateMapper`      | 엔진 `getSelectionRects()`(mm) + ppm 변환 단일 경로로 전환 완료 — span마다 GBCR 하지 않음 (구 span 순회 경로 소거)                                                                                                                                                  |
| `findVisualLineBounds()`   | `EditCoordinateMapper`      | 엔진 `_lineRanges`(cursorLineRanges 캐시) 조회로 전환 완료 — span GBCR 없이 라인 경계에서 O(1) 산출                                                                                                                                                                |
| `getLineRect()`            | `EditCoordinateMapper`      | **엔진 경로로 전환 완료** — `_getLineRectFromEngine`(`:178-213`)이 엔진 `genLineStyle`/`columnWidths`/`gaps`에서 mm 좌표를 산출하고 ppm 곱셈만 수행. GBCR 2회(라인+문단) 경로는 소거됨 (구 문서의 "라인 div GBCR 2회" 주장은 stale)                                                                                 |
| 라인 rect 측정             | `_detectTextWrapWithCache()` | `_overlayRectsMm`는 오버랩 엔진 rect만 캐싱, 라인 자체의 rect는 라인마다 측정(계산)                                                                                                                                                                                |
| 오버랩 픽셀 스캔           | `computePixelTextWrap()`     | 재래핑마다 겹침 밴드의 rgbaData/비트맵 재스캔. `getImageData()`는 아니지만(오버랩 경로에서 제거됨) 큰 이미지 × 다수 라인에서 비용 발생                                                                                                                             |
| `overlayElements` 게터     | `LayoutFrameElement`          | **엔진 캐시로 전환 완료** — DOM 게터(`frame.element.ts:1413-1415`)는 `this._engine.overlayElements`(FrameEngine `_overlayElementsCache`, `frame-engine.ts:109`)에 위임한다. generation 기반 무효화(`:103-109`)로 호출마다 재계산하지 않는다. `checkTextWrapMm()`은 mm 좌표 기반이라 `getBoundingClientRect()` 강제 리플로우가 없다 (구 문서의 "호출마다 재계산" 주장은 stale) |
| 키 입력 O(N) 패스          | `TextEditController`        | Phase 2로 해소: 모든 텍스트 편집 지점이 `insertTextIntoInline`/`deleteTextFromInline` 델타 스플라이스 사용 (`run-map.ts:509, 539`). 편집 비용이 문단 길이가 아닌 **변경 런 수**에 비례. 잔존 해시 비용은 R-T1 참조 단위 digest 캐시로 키스트로크당 O(1)화                    |

### 9.1 스레드 flush 경로 (`ThreadRelayoutCoordinator`)

flush 본체는 `src/utils/thread-relayout-coordinator.ts` 단일 소스이며 document/page 요소는 위임만 수행한다:

| 항목              | 설계                                                                                                                         |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| DOM 문단 조회     | `querySelectorAll` 1회 + `Map` 구축 1회 — O(P + F)                                                                           |
| dirty 소진 assert | `THREAD_RELAYOUT_ASSERT` 전역 플래그 게이트 — 기본 false, `globalThis.__LAYOUT_ELEMENT_DEBUG_THREAD_FLUSH__ = true`로 옵트인 |
| 중복 소유         | coordinator 단일 소스 + 요소별 위임(~10줄 × 2)                                                                               |

재진입 차단 플래그(`_threadRelayoutFlushing`)는 요소별 인스턴스 상태로 유지한다 — flush 중 파생 relayout 이월 계약(E-2)은 요소 수명 주기와 결합되어 있다.

---

## 10. 향후 최적화 후보

| 후보                    | 설명                                                                                                                                                                                                                                                                                                                        | 예상 효과                            | 노력          |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | ------------- |
| Web Worker 레이아웃     | **재시도 금지** — 구조적으로 실패가 필연이다. 원인: 동기 계약(`renderText`의 즉시 `columnContents` 읽기, `ensureCommitted`), DOM-fed 증분 입력(참조 전달 불가 → structured clone 비용 > layout 비용 + 캐시 콜드), 엔진 트리 이중화(단일 소스 원칙 정면충돌). Worker 유효 틈은 이미지 디코드·printPostData 직렬화뿐 (§ 11.1) | —                                    | 폐기 (§ 11.1) |
| 한국어 정적 폭 테이블   | 11,172 한글 음절 균일 폭(970/1000 em) 룩업 테이블                                                                                                                                                                                                                                                                           | 콜드 스타트 시 opentype.js 파싱 생략 | 중간          |
| `Promise.all` 병렬 렌더 | `LayoutPageElement.render()` 순차 await (`page.element.ts:668-673`) → 병렬                                                                                                                                                                                                                                                  | 이미지 로드 블로킹 해소              | 낮음          |
| `_getAllColumns()` 캐싱 | `EditCoordinateMapper`에서 컬럼 목록 캐싱                                                                                                                                                                                                                                                                                   | `querySelectorAll` 호출 감소         | 낮음          |
| rgbaData 다운사이징     | 오버랩 판정 진실은 `opaqueRowBitmap`이므로 원본 rgbaData는 판정 완료 후 해제하고 URL 재주입 시 재추출하는 LRU(활성 페이지 기준 10~20장) 도입. "DOM 로드 실패 시 엔진 픽셀 소각 금지" 원칙 유지, 보관 정책만 페이지 스코프화                                                                                                 | 이미지 수 × 상주 픽셀 메모리 감소    | 미구현        |
| 문서 스케일 스케줄러    | 문단별 `queueMicrotask` 배치를 문서 단위 우선순위 큐로 통합 (뷰포트 내 편집 > 뷰포트 내 갱신 > 뷰포트 밖 > 프리페치 프리레이아웃)                                                                                                                                                                                           | 전역 순회 우선순위화                 | 미구현        |
| 히스토리/상태 스코프화  | undo/redo를 풀 스냅샷 대신 커맨드 패치(run-map 델타 스플라이스 기반) 단위로. EditManager 편집 상태를 활성 페이지로 한정                                                                                                                                                                                                     | 스냅샷 메모리 스파이크 제거          | 미구현        |
| 보관 트리 eviction      | park된 페이지의 분리 DOM을 LRU로 해제 (현행: 분리+보유 — `performance.memory`/DOM counters가 감소하지 않음, § 11.5 방법론 주의)                                                                                                                                                                                             | 프로세스 RSS급 메모리 해제           | 미구현        |

---

## 11. 문서 스케일 대응 — 가상화·프로그레시브·페이지 모델

수백 페이지 문서 처리를 위한 문서 스케일 축(DOM 노드 총량, 전역 O(N) 경로, 메모리 상주 픽셀) 대응.
단일 페이지 전제(페이지 개념 없는 단일 캔버스 모델) 위의 문단 단위 캐싱·diff 최적화(§1~§6)와 별개 축이다.

### 11.1 진단 — 문서 스케일 문제와 Web Worker 폐기 근거

#### 구조적 문제

| #   | 문제                                                                                                                                                 | 근거                                  |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| 1.1 | 페이지 추상화 부재 — 페이지 경계·흐름·"현재 페이지"가 데이터 모델에 없음                                                                             | 단일 캔버스 모델 = width/height 1세트 |
| 1.2 | 전역 O(N) 경로 — `PageEngine._buildTree()`가 `layout()`마다 전 트리 순회, 자식마다 `findFrameEngineById` **직계 자식 선형 스캔**(`.find`) → 트리 재구축 전체에서 O(N²) 성분 | `page-engine.ts:383-385`, `frame-engine.ts:930-934` |
| 1.3 | ~~`_refreshTextFrameOverlays` 무조건 전체 갱신~~ — **완화됨**: `overlayChanged` 값 비교 게이트(`:1112-1115`)가 오버레이 불변 시 `updateOverlayContext`+`layoutText`를 건너뛰고, `else if (!ce.hasLayoutCache)`(`:1127`)로 skeleton 캐시 존재 시 `layoutText` 생략 | `page-engine.ts:1112-1129`            |
| 1.4 | 풀 스냅샷 라운드트립 — undo/redo·외부 주입이 `data` setter 전체 reconcile 경로                                                                       | AGENTS.md "data setter는 풀 복원용"   |
| 1.5 | 스레딩 체인 순차 feed-forward — 1페이지 타이핑 → 체인 후속 페이지 전부 재배치 (`relayoutThreads(sourcetextFrameIds?, pinnedtextFrameIds?)`로 부분 완화) | `document-engine.ts:53, 286`          |
| 1.6 | EditManager 전역 단일 — 포커스/커서/모드가 문서당 1세트                                                                                              | AGENTS.md Managers                    |

#### 성능 문제

| #   | 문제                                                                                                                       | 규모 환산                                     |
| --- | -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| 2.1 | 메인 스레드 글자 단위 래핑 — 풀 리플로우 시 전체 문자 수 비례 점유                                                         | A4 300p × 7,500자 ≈ 225만 자 → 수십 초 블로킹 |
| 2.2 | 증분 캐시가 문단 단위에서 끝남 — 페이지/문서 스케일 증분 없음                                                              | §3.12, §3.14                                  |
| 2.3 | 캐시가 엔진 인스턴스별 — `_charWidthCache`(LRU 5,000)가 `TextFrameEngine`당 존재, 동일 폰트 메트릭 문단마다 중복 계산·보관 | `text-frame-engine.ts`                         |
| 2.4 | rgbaData 문서 수명 유지 — A4 300dpi 1장 ≈ 33MB → 이미지 300장이면 ~10GB급 잠재 메모리                                      | §5, §10                                       |
| 2.5 | 렌더 순차 await — 이미지 로드 순차 await로 한 장 지연이 전체 렌더 지연                                                     | §10 후보                                      |
| 2.6 | printPostData 전체 직렬화 — 내보내기 시 메모리 스파이크 + `ensureCommitted`까지 전체 커밋 요구                             | AGENTS.md 엔진 전용 API                       |

#### 렌더링 문제

| #   | 문제                                                                                                             | 규모 환산                 |
| --- | ---------------------------------------------------------------------------------------------------------------- | ------------------------- |
| 3.1 | 글자당 span DOM — 최대 병목                                                                                      | 225만 글자 = 225만 span   |
| 3.2 | 가상화 부재 — 뷰포트 밖 페이지까지 전부 DOM 생성                                                                 | § 11.2에서 해소           |
| 3.3 | Shadow DOM 수천 개 — 컬럼마다 shadow root + 개별 `<style>` sheet (CSSOM invalidation 방어 코드 존재 자체가 방증) | `column.element.ts`       |
| 3.4 | 좌표 쿼리 강제 리플로우 — span마다 `getBoundingClientRect()`, 대형 선택·스크롤 시 레이아웃 스래싱                | §9 명시                   |
| 3.5 | 문서 단위 렌더 위상 — z-index 정렬 + 재귀 + 문단마다 `render-complete`                                           | frame/textFrame render 재귀 |

#### Web Worker 폐기 (역사적 사실 — 재시도 금지)

Web Worker 이관은 구조적으로 실패가 필연이다 (`src/`에 Worker 관련 심볼이 없도록 유지한다).
실패가 필연이었던 구조적 원인:

1. **동기 계약** — `_layoutStructure() → engine.layout() → render() → renderText()` 전부 동기 체인.
   `TextEditCoordinateMapper`와 커서/선택 배치는 렌더 완료 직후 동기 rect를 요구하고,
   `DirtyPendingError` 가드(`ensureCommitted()`)의 존재 자체가 "읽는 시점엔 엔진이 커밋돼 있다"는
   동기 전제다. Worker로 가는 순간 `layoutText()`가 Promise가 되고 모든 소비자가 비동기로 전염된다.
   특히 IME 조합은 같은 프레임 시각 피드백이 없으면 글자가 깜빡인다.
2. **입력 측면** — 엔진 트리는 DOM에서 점진적으로 공급된다 (`items.map(e => e._rawData())`,
   ID-keyed reconcile, `_syncEngineIdsToDom`, `prevCellFrameEnginesById` 스태시,
   `updateOverlayContext`의 엔진 인스턴스 참조 Map). Worker는 참조를 받을 수 없으므로
   변경마다 전체 structured clone 필요 → **clone 비용 > layout 비용**, Worker 쪽 엔진은
   매번 캐시 콜드(`_layoutCache`/`_prefixCache`/`_charWidthCache` 전부 소멸).
3. **상태 이중화** — Worker용 엔진 트리를 유지하면 엔진 트리가 두 개가 되어
   "엔진 트리가 단일 소스"(RULES.md §3)가 깨진다.

Worker가 유효한 좁은 틈 (동기 계약 무관, 입출력 자기완결): **이미지 디코드 +
rgbaData/opaqueRowBitmap 추출** (입력 URL 바이트 → 출력 다운샘플 비트맵,
`_feedRgbaToEngine` 비동기 흐름에 자연 결합), **printPostData 직렬화(내보내기)** (풀 문서
일괄 변환 — 배치 모델이라 Worker 모델과 일치). **레이아웃 자체는 넣지 않는다.**

### 11.2 DOM 가상화 — park/unpark + `PageMountManager` (구현됨)

엔진 트리는 **전체 문서 유지**(엔진은 DOM-free — 이 설계의 수혜자가 가상화),
**DOM만 뷰포트 근처 페이지 ±1~2개** 마운트. 225만 span → 화면 페이지 분(≈1.5만),
노드 수 3~4자릿수 절감. API·계약 상세는 AGENTS.md "DOM Virtualization — Parked Pages" 절 참조.

#### 연결/해제 콜백 설계 근거

기존 콜백이 겨냥한 것은 data 세터 reconcile 중 appendChild 재정렬의 순간적(ms급)
disconnect다. 가상화의 장기(분~시간급) detach를 위해서는 공백 G1~G3의 보강이 필요하며
P1~P4로 해소되어 있다:

- **G1(치명)** — `data` 세터의 ID-keyed reconcile이 DOM에 있는 자식만 수집 →
  가상화 detach 상태에서 풀 복원이 페이지 전부 재마운트 (가상화 무효화).
  → **P2**: `_parkedPages` 보관소 + `data` 세터 스킵 + `_collectChildrenData()` 합류 +
  `_syncEngineIdsToDom` id 기반 매칭.
- **G2(중간)** — textFrame `connectedCallback`이 `layout()`만 호출, 재부착 직후 render 미호출 →
  복원된 커서/선택 좌표가 다음 렌더까지 부정확. → **P1**: `_savedCursorOffset` 복원 시
  `scheduleRender()` 호출 (`_renderScheduled` 가드로 병합).
- **G3(중간)** — detach 시 이미지 편집 모드·PlaceGun·Insert 타깃 참조가 자동 해제되지 않음.
  → **P3**: `EditManager._unregisterLayoutSubtree(root)` — 서브트리 잔류 레이아웃 선택 배치 정리
  (1회 dispatch) + 포커스 이미지 blur + imageEditMode 종료. PlaceGun/Insert는 라이브 hit-test라
  호스트 계약으로 남김.
- **G4(경미, 미대응)** — 재삽입 프레임 z-순서. `render()`가 zIndex 정렬을 소유하므로 문서 렌더 1회 후 해소.
- **P4**: `PageMountManager`(`src/utils/page-mount-manager.ts`) — IntersectionObserver +
  인덱스 윈도우(가시 ±N) 마운트. 마운트: `unparkPage()` + `void frame.render()`.
  언마운트: 분리 전 footprint를 플레이스홀더에 지정. `pin()`으로 편집/선택 중
  페이지 고정(IME 조합 상태 보호·선택 유지 — `LayoutDocumentElement.syncMountPins()`가
  `focusChange`·`layoutSelectionChange`에서 단일 소스로 `pin/unpin` 관리). `pin/unpin`은
  즉시 수렴하고, `ensureMounted(id)`가 원거리 명령용 원자 마운트 API다. 마운트 집합
  변화는 `mountchange` 이벤트로 노출된다. 포커스 리다이렉트·커서 이관도
  `ensureTextFrameMounted` 훅으로 원거리 parked 면을 마운트한다(`focusChange`·`layoutSelectionChange`
  시 `EditManager`가 `syncMountPins()`(`_syncFocusedPagePin()`·`_syncSelectedLayoutPins()`)를
  `_refreshThreadConnectors()`보다 먼저 호출해 즉시 `mountTargets`에 합류시켜 유지 마운트를 확정한다).
- **P5 (스프레드 단위)**: `setGroups()` — 그룹(스프레드) 마운트 단위. 기본 마운트
  단위는 페이지(평탄 인덱스 윈도우)지만, 신문 스프레드가 열람·편집 단위이므로
  윈도우 경계에서 스프레드의 절반만 마운트되는 상태(반쪽 스프레드)가 편집 맥락을
  파편화한다. 그룹 설정 시 가시 id → 소속 그룹 전체가 마운트 대상이 되고, 윈도우는
  그룹 인덱스 ±N(스프레드 수 단위)으로 확장되며, `pin`·걸침 소유 면(`spanOwners`)도
  그룹 폐포로 유지된다 — 마운트 유지 집합이 항상 스프레드 단위로 닫힌다. 소유 면은
  보관 면제가 아니라 **마운트 대상에 합류한다** (이미 park된 소유 면도 재마운트 —
  pin 즉시 수렴 도입으로 keep-only 잔류 창이 사라지며 드러난 구멍의 구조적 방지
  완성, resolver 소유·그룹 폐포는 유한 fixpoint로 확정).
  그룹 미지정 id(구조 변경 과도기)는 페이지 인덱스 윈도우 폴백. 미설정 시 기존
  페이지 단위 경로와 byte-identical (회귀는 `verify-virtualization.mjs` L 시나리오).

가상화에 유리한 기존 설계 (그대로 수혜): 엔진 무 splice 원칙(disconnect 시 엔진 트리·
`_layoutCache`·`columnContents`·rgbaData 생존 → 재마운트 비용 ≈ 0 — Skeleton 해시 히트,
renderText 전 span 스킵), 커서/선택 save-restore, 엔진 완결성(`findEngineById`, 스레딩
writeback, `printPostData`/`ensureCommitted`가 언마운트 페이지 포함 전체 문서 동작),
mm 좌표계(ppm/줌 변화가 언마운트 페이지에 무영향), `items` = 마운트된 자식만.

#### transform: scale 호환성 (검증됨 — 상관없다)

이 코드베이스는 `transform: scale`을 이미 1급 시민으로 다룬다 (호스트 앱 layout-ui가
프로덕션에서 `transform: scale` + `setScale()` 조합 운영 중). 가상화와 스케일은 서로 다른
축이라 충돌하지 않는다:

| 계층        | 증거                                                                                                                           |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 엔진        | 모든 계산 mm-only — `transform: scale`은 엔진 수학에 전혀 들어가지 않음                                                        |
| ppm 측정    | `_measurePpm()`이 측정 div를 `document.body`에 직접 부착(호스트 scaled 컨테이너 밖) — 호스트 transform이 ppm을 오염시키지 않음 |
| EditManager | `_scale` 필드 + `setScale()`/`resetScale()` 전용 API. `screenPxToMm() = px / (ppm × scale)`                                    |
| 편집 좌표   | `TextEditCoordinateMapper`가 모든 rect 변환에서 `manager.scale`로 나눔                                                         |
| 드래그/삽입 | PlaceGun·Insert가 `screenPpm = ppm × scale`, reparent 델타도 scale 보정                                                        |

책임 분리: `transform: scale(s)`는 브라우저 컴포지트 단계만 변경(layout/reflow 유발 안 함 —
엔진·캐시·columnContents 전부 무영향), 가상화는 DOM 마운트/언마운트만 변경(엔진 트리는
mm-only라 detach 페이지도 계산 유지). 주의점:

1. 마운트 판정은 반드시 `getBoundingClientRect` 기반 (BCR은 transform 반영 좌표 —
   `scrollTop`/`offsetTop` 역산 방식 금지).
2. IO `rootMargin`은 스케일 인지 px로 계산 (`mm × ppm × scale`; root 좌표계는 scaled 서브트리 밖).
3. **ppm과 scale은 다른 것** — 호스트 `transform: scale` → `setScale()`만 (ppm 불변).
   브라우저 줌/환경 변화 → `resetPpm()`. 이 구분이 흐트러지면 편집 좌표가 이중 보정됨.
4. 축소에서 동시 가시 페이지 수 증가는 가상화의 본질적 한계 — 전체 조감용은 썸네일 렌더
   경로(엔진 `printPostData`/축소 canvas)로 분리.

### 11.3 페이지 모델

`DocumentData.pages` 1급화 + `DocumentEngine`(스레드 문서 소유·페이지 스코프 배치) +
`<x-layout-document>` (EditManager·park·스레드 소유) + 레거시 호환(`normalizeDocumentData`).
스레드 정의·EditManager·보관 단위가 문서로 이동했다. 검증: `verify-page-model.mjs` **21항목** ALL PASS.

### 11.4 시분할 프로그레시브 레이아웃

**원칙**: 엔진 구축은 동기 유지, **표시 패스만 시분할**.

- `document.layout()`이 반환되는 시점에 엔진 트리·스레드 배치·스냅샷 읽기
  (`extractData`/`printPostData`)가 완결된다 — 단일 소스 불변식·dirty 계약에
  새 가드 불필요. Worker 폐기 사유(§ 11.1)의 동기 계약을 청크 단위로 지킨다.
- 청크 내 동기 계약은 기존 `render()`와 동일 — `renderText`가
  `columnContents`를 즉시 읽고, `flushRender`(Enter/compositionend)는 무변경.
- **스케줄링**: `setTimeout(0)` + 인라인 8ms 예산 (`performance.now()`).
  `queueMicrotask`는 렌더링으로 양보하지 않아 실격 (세션이 하나의 롱태스크가
  된다), `requestIdleCallback`은 배경 탭에서 starve. 300p 기준 페이지당
  렌더 ~0.83ms → 청크당 ~9페이지, 31청크 ≈ 400ms 벽시계.
- **공개 API**: `progressive` 프로퍼티 (document, `true` → 표시 패스를 페이지 청크로
  펌프, `false`/`undefined`는 기존 동기 경로 byte-identical), `flushProgressiveLayout()`
  (대기열 동기 소진 — 편집 진입 관문, `EditManager._requestFocus`/`focusImage`/`_scheduleThreadMaskSync` 상단
  호출로 전 경로 방어 — `_flushProgressiveDisplay()` 헬퍼가 조상 docEl의 `flushProgressiveLayout`을 호출), `progressiveIdleYield(delayMs)`
  (`src/utils/progressive-layout.ts`, 테스트 훅 `__LAYOUT_ELEMENT_PROGRESSIVE_IDLE__`).

동작 구조:

```
doc.data = bigData (progressive=true)
  ├─ reconcile 루프: 각 page.data setter → 엔진 구축은 동기 (page.layout() 유지),
  │   표시 패스(page.render())만 _deferDisplayPass로 억제
  ├─ this.layout(): 구조 패스 + adoptPageEngines + 스레드 패스 + frame 동기 (동기)
  ├─ 최종 render() → _enqueueDisplayPass() → _pumpDisplayPass()
  │   └─ 시간 예산 내 동기 렌더(void el.render()) → 예산 초과 시 setTimeout(0) 양보 → 반복
  └─ 펌프 중 park(언마운트)된 페이지는 isConnected skip, IO 재마운트는
     connectedCallback이 자체 표시 패스 수행 (대기열 중복 항목은 건너뛴다)
```

- 스레드 확정 시점: `document.layout()` 내 페이지 엔진 편입 → `engine.layout()`(스레드) →
  `_syncThreadtextFramesToDom`이 기존과 동일하게 동작하므로 스레드 프레임 문단은
  **스레드 배치 후** 표시된다 (동기 경로와 동일한 표시 출력).
- 검증: `verify-progressive-layout.mjs` 21항목 — (a) OFF 기준선
  byte-identical(span 816), (b) ON 세션 완결(엔진 완결 + 체인 + 패리티),
  (c) 재주입 3페이지 표시, (d) park/unpark 재마운트 표시 패스 + story 보존,
  (e) textStyle 교체 DOM 수렴, (f) 타이핑 seam 정합, (g) flush 관문
  (커서 좌표계 보장).

> **검증 스크립트 주의 (canvas 기본화로 인한 테스트 갭)**: `G. flush: 커서 좌표계 보장` 항목은 canvas 기본화 이후 **실패 상태**다. 원인은 스크립트 자체의 테스트 갭이다 — 시나리오 C/D/E/F는 `p.renderMode = 'dom'`을 명시하지만(`:112, :148, :175`), G 시나리오의 재주입 픽스처(u1~u4)는 renderMode를 지정하지 않아 canvas 기본값으로 렌더링되어 `span[data-source-offset]` DOM 노드가 존재하지 않는다. 커서 좌표계 보장의 실체(flush가 커서 좌표계를 소진)는 엔진 회귀가 아니라 "DOM span 산출" 검사 방식이 canvas 모드와 비정합인 것이다. 검증 재개 시 G 시나리오에 `renderMode='dom'`을 추가하거나 canvas 모드 호환 검사(예: canvas의 커서 좌표)로 교체해야 한다.

### 11.5 측정 & 검증

`scripts/README.md` 워크플로 (기준선 측정 → 수정 → 검증 → 재측정) 준수.
가상화 시나리오 측정은 `benchmark-browser.mjs` 시나리오 8
(`scripts/README.md` §시나리오 8 참조), 회귀는 `verify-virtualization.mjs`(85항목)·
`verify-page-model.mjs`(21항목)·`verify-progressive-layout.mjs`(21항목).
canvas 렌더 모드(기본)와의 조합 회귀는 `verify-remount-canvas.mjs`(21항목 — 재부착 문단 canvas 유지 + canvas 편집 계약)가 소유한다.

#### canvas 기본화의 문서 스케일 상호작용 (2026-09-16)

문단 렌더가 canvas 기본(`DEFAULT_PARAGRAPH_RENDER_MODE='canvas'`)이 되면서 문서 스케일 축의 최대 병목(§ 11.1 렌더링 문제 3.1 "글자당 span DOM")이 **구조적으로 소멸**했다 — canvas 문단은 1개의 `<canvas>` 요소만 light DOM에 가지며, 포커스(편집) 문단도 canvas로 편집한다(렌더 모드 = 편집 표면 통합 계약, TEXT_ENGINE.md §28.1). 다만 §11.2 가상화의 가치는 그대로다 — 마운트 윈도우 밖 페이지의 shadow root·컬럼·캔버스 요소 자체가 여전히 문서당 O(페이지)로 상주하며, 엔진 트리·스레딩·printPostData의 완결성은 DOM 유지와 무관하다. park/unpark 재부착 시 canvas 문단 기본값 유지는 `verify-remount-canvas.mjs`가 방어한다.

#### 스레드 체인 타이핑 비용 귀속 (측정 데이터)

30프레임 단일 체인 데모 기준 키스트로크당 비용 (헤드리스, `longtask` 합산):

| 조건                              | 롱태스크 합 | 엔진 전체 재계산                                         |
| --------------------------------- | ----------- | -------------------------------------------------------- |
| head 타이핑, window=1 (3p 마운트) | ~468ms      | 30프레임 중 유의미 전체 재계산 다수                      |
| tail 타이핑, window=1             | ~472ms      | 1프레임만 전체 재계산 (슬라이스-로컬 해시로 나머지 히트) |
| head 타이핑, window=0 (2p 마운트) | ~308ms      | 동일 체인 (30프레임)                                     |

결론:

- **위치 무관성이 정상이다.** 엔진은 끝쪽이 6배 저렴하지만(50ms→8ms), 전체의
  90%를 차지하는 마운트 윈도우 DOM 비용(span 쓰기 + 강제 리플로우 + 페인트
  커밋)이 위치와 무관하므로 체감이 같다.
- **윈도우 크기가 직접 비례한다.** 마운트 3→2페이지에 490ms→308ms (페이지당
  약 160ms, 헤드리스). 타이핑 체감의 즉시 레버는 윈도우 축소와 체인 분할이다.
- 헤드리스(SwiftShader) 수치는 실기보다 5~10배 부풀려져 있다. headed Chromium +
  RTX 5070 Ti 측정 기준 키당 귀속: 엔진 layoutText 2.7ms·4% 대 DOM측 90% 이상.
- **overflow 카운트 변화 시 span 전체 재생성은 하지 않는다** — 동일 페이지 A/B
  (강제 recreate vs diff) 측정에서 484ms vs 458ms로 유의미한 차이가 없어
  diff 경로를 유지한다 (근거 없는 최적화 금지 원칙).

#### 메모리 방법론 주의

`performance.memory`는 JS 힙만 보고 Blink 측 `Memory.getDOMCounters`도 분리
보관 트리를 JS 참조로 유지하는 한 감소하지 않는다 (실측: 풀 394,522 →
윈도우 394,819, +297은 플레이스홀더). 가상화의 메모리 story는 "파괴"가
아니라 "분리+보유"다 — 즉각 재마운트(~7ms)가 이 보유의 대가이자 효과다.
프로세스 RSS급 해제를 원하면 보관 트리 eviction(LRU)이 필요하며 미구현이다
(§10 후보 표 참조).

---

## 12. 스레딩 대용량 스토리 편집 성능

> 이 장은 기존 조사 문서(`TEXT_EDIT_PERF.md`, 2026-10-02~03, 삭제·흡수 2026-10-03)의
> 상습 지식을 이관한 것이다 — 스레딩 50k 스토리 편집의 병목 분해·레버 이력·측정 원칙.
> 재현 환경: `scripts/benchmark-thread-edit.mjs` (Node/엔진) + `benchmark-browser.mjs`
> 시나리오 9 (브라우저 전체) + `examples/bench.html` `window.bench.thread` API.

### 12.1 현황 (2026-10-03 최종)

| 단계 | 수정 | 효과 (실측) |
|---|---|---|
| ① 장식 패스 얼리-익시트 | `_decorationActive()` O(runs) 게이트 | 엔진 32.7 → 15.4ms/키 (2.13×) |
| ③ 하류 시프트 보존 | `preserveThreadWindowShift` + coordinator render 스킵 | 엔진 15.4 → 9.86ms/키, preserved 5.8프레임/키 |
| ⑥ textarea window 뷰 | textarea value 50k → 프레임 window 4.5k (EDITING_TEXT §9.3-b) | 스파이크 max 367 → 83ms (4.4×) |
| ⑦ L1 paint 스킵 게이트 + 뷰포트 밖 생략 | `_lastPaintKey` + `_lastDrawList` 참조 동등, `offscreen:` 키 | flush 24.2 → 13.8ms/키 (-42%), rAF 델타 플래토 절반 |
| ⑧ drawList 라인 재사용 | `lineSpans` + `lineEquals` — 불변 라인 명령 객체 공유 | trace 작업 총량 -18.3% (flush -27%/GC -11%) |
| ⑨ ffn 키 | 폰트 패밀리 해시 누수 — stale 폰트 배치 방지 | 정합 복구 (§2.11 사례 기록) |

**최종 커밋 경로** (`_commitPendingInput` = flush+렌더+이관의 동기 소요): **p50 3.6ms/키
(max 11.6ms — 파문 유발 키)** — 60fps 예산(16.7ms)의 21% — **동기 작업 기준 예산 진입**.

### 12.2 곡선과 구조

- 스레딩 편집 비용은 **초선형(2차로 수렴)** — 하류 재배치 프레임 수가 스토리에 비례
  (실측 사다리 ① 전: 12.5k 11.2ms → 25k 15.3ms → 50k 32.7ms; ①③ 후 50k 9.86ms).
- 하류 프레임 재래핑은 **필연**: 1/4 지점 삽입 → 하류 `contentFrom` 시프트 → 프레임이
  독립 래핑이라 재계산 없이 결과를 알 수 없다. 범위-증명 스킵(`_istextFrameClean`)은 편집점
  "앞" 프레임만 구제 — ③의 시프트 보존이 **뒤 프레임도 구제**(77% byte-identical 증명 —
  파문 2~3프레임만 실재배치). 검증 방법: fast path OFF(A) vs ON(B) 전 프레임 상태 20키
  byte-identical.
- 비-스레딩 문단은 prefix 캐시로 선형 이하 (100→2000자 비용 3배 — LRU 글자 폭 효과).
- 잠복 결함 기록(③ 중 발견): 경계 교정 clamp(`tailClampFrom`)가 일회성 배치 상한인데
  소모되지 않음 — 소진 경로에서 stale 오프셋 상한 → 0자 배치·story 유실. 수정: 배치
  완료 시 clamp 소모(인스턴스·캐시 쌍방).
- 경계 교정 결과의 committed 안정성(사용자 보고): clamp를 소모하면서 배치 캐시 키가
  clamp를 포함하면, 소모 직후 `text-frame.render()`가 호출하는 `layoutText()`가
  무clamp 해시로 캐시 미스 → 교정 전 배치로 되돌아가 **앞 프레임이 밀어낸 글자를
  되가져온다** (앞 프레임 마지막 `(` + 다음 프레임 첫 `(` 중복). 수정: 배치 캐시 키는
  clamp 제외 base 입력, pending clamp는 캐시 조회 우회(항상 적용), clamp가 만든 배치는
  drawList 캐시 명시 무효화. 검증: `verify-threading.mjs` [17] render-path 재배치
  안정성 + `verify-threading-browser.mjs` [14] 화면 span 중복 없음.
- clamp 줄의 마지막-줄 오마킹(사용자 보고): clamp 이후 다음 블록의 라인 생성이
  직전 라인을 `endOfBlock`으로 마킹하면 justify가 "블록 마지막 라인 = 좌측 정렬"로
  빠져, 밀어낸 글자가 남긴 뒷 공백이 분산되지 않는다(다중 문단 `\n` 스토리에서
  재현). 수정: `clampHit` 시 이후 블록 마킹 금지 + `endOfText` 미설정 +
  `clampTruncated` 마커(걸침 패스 스킵). 검증: `verify-threading.mjs` [17] clamp 줄
  justify(수정 전 18항목 FAIL) + `verify-threading-browser.mjs` [14] 화면 진실.
- 스레드 프레임 지오메트리 변경(리사이즈·패딩)은 참조 동등성 스킵의 사각지대:
  story 참조·`contentFrom` 연쇄가 불변이고 리사이즈 재래핑이 `hasLayoutCache`를 새로
  세워 "입력 불변"으로 오판한다 → tail·후속 `contentFrom` 미전파·체인 중복 배치.
  수정: `requestThreadRelayout(id, force=true)`가 `_committedByThread` 재사용과
  `_lastInputByThread` 스킵을 모두 우회하고, 연속 리사이즈는 microtask OR로 1회 재배치에
  통합한다. `storyPlainLen`은 개행 제외 `totalChars`가 아니라 개행 포함
  `plainText.length`를 쓴다. 검증: `verify-threading.mjs` 기하 시나리오.

### 12.3 레버 이력 (재시도 금지 포함)

| 레버 | 판정 | 근거 |
|---|---|---|
| ④-2 배치 fill (Path2D.addPath 누적) | **반증·원복** | paint 3.88 → 13.13ms (3.4× 악화) — 글자당 O(정점수) 복사 + 거대 Path2D의 Skia fill 비용 — **재시도 금지** |
| L1-A setRangeText 국소 치환 | **반증·원복** | 9% 완화(6.7→6.2ms)뿐 — Blink diff 갱신도 트리 dirty |
| L9 clamp 시프트 동조 유지 | **반증·원복** | flush 18→33ms 악화 — preserve 실패 21→35(판정 경로 변경의 역효과) |
| 레버 1 postRender 배칭 | **오판 종결** | 6.5ms는 커밋 내 정상 레이아웃 소진 — thrashing 아님 (교훈 11/13) |
| 레버 2 이동 라인 내용 매칭 | 보류 | 라인 재사용율 62.8% 상향 여지 — 복잡도 급증 (§8.0-⑧ 상한 기록) |

### 12.4 병목 분해의 최종 귀속 (⑦~⑧ trace 소거)

- flush 작업 = relayoutThreads(엔진) 7.5ms + 변화 프레임 render (drawList+paint+postRender).
- **불가피한 비용**: (a) 변화 라인의 필수 재구성+fill (b) 커밋 내 정상 레이아웃 소진
  (input 직후 rect 읽기 6.7ms → rAF 커밋 후 0.2ms — 배칭 불가) (c) 체인 feed-forward 파문.
- ⑤의 근본 소거법 사례: Layout dirty 5,775의 규명 — a11y 단독 실험(dirty=4 무해)/
  render 차단 무효/`textarea.value` 세팅 단독 77ms — 관찰 도구는 후보 나열, 단일 변수
  격리 실험이 판정 소유.
- **캔버스 정합 검증 함정**: fillStyle 검정이면 R 채널 0 — 비트맵 정합은 **alpha 채널**로.

### 12.5 WASM(Rust) 전환 판단 (보류 — 우선순위 하향 연쇄)

엔진 비중이 ①③ 후 16%로 축소되어 우선순위가 낮아졌다. 이득 구간 계산(① 전 기준):

```
현재(실경로)                     32.7ms/키   — 60fps 예산 2.0×
① JS 낭비 제거(장식 얼리-익시트) → ~14.9ms  — 2.2× (완료)
② WASM 커널(추가)                → ~10-13ms  — 1.3-1.6×, 비용 최대
③ 하류 증분(알고리즘)            → 프레임 수 자체 축소 — 언어 대체 불가 (완료)
```

**경계 비용**(이득을 먹는 항): 출력 역직렬화(columnContents는 JS 객체 계약 — snapshot/
drawList/printPostData 소비), 입력 직렬화(50k story + 런 스타일 + 오버레이 + contentFrom
매 키), 폰트 메트릭 테이블 사전 복사, 이식 범위(걸침·워드랩·금칙·per-line 높이·clamp —
사실상 TextFrameEngine 대부분 ~5,900줄) + 검증 체계 전면 재실행 + 영구 이중 유지보수.

**WASM이 이득이 되는 조건**: (a) JS 최적화 후에도 예산 초과 (b) 스토리 100k+ 헤드룸 요구
(c) 렌더 경로까지 이식하는 비용을 감수할 때. 소스 은닉 목적의 WASM 계획
(`.omo/plans/wasm-engine-migration.md`)과는 별개 — 그 계획은 성능 중립 예산.
(참고: 현재 리포지토리에 `.omo/plans/` 경로 자체가 부재 — `.omo/`에는 `run-continuation/`만 존재. 해당 계획 문서는 별도 보관처로 이동했거나 제거됨.)

### 12.6 측정 원칙 (이 조사의 교훈 — 재측정 시 필독, scripts/README.md와 상호 참조)

1. **textContent 주입은 배열 경로**(실경로 미러) — 문자열 주입은 WeakMap 참조 캐시가
   전부 미작동해 `_parseContents`가 36%로 과대측정된 왜곡 사례 (실경로 7%).
   `editFrame.textContent = [nextPlain]` 형태 필수.
2. **측정 래퍼의 rAF 대기 + 키 사이 sleep도 델타에 혼입** — rAF 델타(50ms 플래토)의
   대부분이 측정 코드 대기였고 커밋 동기 소요는 p50 3.6ms였다 — 프레임 시간 판정은
   (a) 대기 혼입 분리 (b) 동기 작업 소요 직접 계측 병행.
3. **rAF 커밋 체인의 프로토타입 계측은 래핑 전 rAF 3회 정착** — 래핑 직후 rAF에 직전
   키 flush가 유입되어 이중 카운트 오탐.
4. **성능 개선 작업은 기존 결함의 탐지기** — 최적화 중 발견 결함은 **최적화 OFF 재현**으로
   기존/신규를 먼저 판정 (clamp 잔재 크래시 — 33키 사례).
5. **증명 기반 스킵은 "출력 불변"을 스스로 검증** — 게이트(O(1)) + 스트림 증명(O(window)
   조기 발산) + 실패 시 기존 경로 폴백 — 결함 시 전체 붕괴 대신 국소 성능 저하로 수렴.
6. **"범인 지목 → 차단 실험"의 소거법이 CDP보다 강력** — 관찰 도구는 후보 나열, 단일 변수
   격리 실험이 판정 소유.
7. **편집 표면의 원시 비용은 프레임워크 아래에 있다** — 50k textarea value 재할당의
   Layout 64ms는 JS 최적화로 제거 불가 — **계약 변경**(value window 축소)으로만 풀린다.
8. **캐시 유지형 스킵 게이트는 "재판정 유도" 역효과를 A/B 실측** — 상태 유지가 판정
   경로를 바꾸는 설계(L9)는 정합 논리가 완전해도 실측 악화 — §2.11 체크리스트 참조.

### 12.7 관련 검증 (수정 시 실행 목록)

```bash
npx tsx scripts/benchmark-thread-edit.mjs      # 엔진 (스케일 사다리)
npx tsx scripts/benchmark-browser.mjs          # 브라우저 전체 — 시나리오 9
npx tsx scripts/verify-threading.mjs           # 115항목
npx tsx scripts/verify-threading-browser.mjs   # 51항목 (화면 진실)
npx tsx scripts/verify-virtualization.mjs      # 85항목 (K5-K10 결함 코퍼스 + L 스프레드 단위·원자 API·이벤트)
npx tsx scripts/verify-canvas-parity.mjs       # 31항목
npx tsx scripts/snapshot-layout.mjs            # byte-identical
```

수정 전 필독: `docs/TEXT_ENGINE.md` §27 (스레딩 flush 라이프사이클), `docs/EDITING_TEXT.md`
§9.3-b (textarea window 계약 + 결함 A~G), `scripts/README.md` (측정 원칙).

---

## 13. 다중 면 걸침 프레임 성능 예산 (Cross-Page Span)

> **통합 기록**: 본 절은 구 독립 설계 문서 `CROSS_PAGE_FRAME.md` § 19(성능 예산)·§ 11.2(토폴로지 캐시)와 검증 매트릭스 G-6을 2026-11-11 흡수 통합한 것이다. 기능 계약은 `ENGINE.md` § 14, 편집 계약은 `EDITING_LAYOUT.md` § 13.

### 13.1 성능 예산 (G-6 게이트)

| 항목 | 예산 |
|---|---|
| 제스처(리사이즈·move 드래그) 중 `DocumentEngine.layout()` 호출 | **0회** (커밋 시 정확히 1회 — T-트리거) |
| 제스처 중 문단 재래핑 | 원칙 0회 — 단 **단일 스팬 프레임의 콘텐츠 재래핑**만 허용(비걸침 리사이즈와 동일 비용, `EDITING_LAYOUT.md` § 13.4) |
| 제스처 중 foreign overlay 재계산 | `refreshForeignOverlayPreview`(전체 문서 재해석 없이 쌍 재열거만) |
| 커밋 1회 비용 | 관여 소비자 면 문단만 재래핑(diff 적용) — 무관 면 재래핑 금지 |
| 오버랩 쌍 재열거 | 토폴로지 시그니처 + 프레임 AABB 불변 시 **0회** (기하 변화·소유 면 전환은 재열거) |
| 프레임 시간 | 100문단 + 스팬 1 리사이즈 rAF p95 < 16.7ms |
| 비걸침/플래그 OFF | `_resolveCrossPage` 즉시 반환 — **0비용** · snapshot byte-identical |
| containment 완화(`setSpanActive`) | 관여 면 한정 — 완화 자체는 ±1ms 노이즈 수준(실측 A5) |

### 13.2 토폴로지 캐시

`_buildForeignOverlays`의 쌍 재열거는 시그니처 `{frameId, ownerPageIdx, pageIndices[], renderZIndex, textWrapMode}` + **프레임 AABB(`rotatedAabbOf`)** 로 캐시한다 — 리사이즈·이동 등 기하 변화도 무효화 조건이고, 타이핑 등 기하 불변 경로는 캐시 히트한다. sticky 클린업(마지막 스팬 소거 시 이전 관여 면에 빈 목록 주입)은 presence-gate 금지 계약과 결합된다. 상세: `ENGINE.md` § 14.8.

### 13.3 관련 검증 (수정 시 실행 목록)

```bash
npx tsx scripts/verify-cross-page-edit-browser.mjs   # G-6: 제스처 중 layout 0회/커밋 1회 계측
npx tsx scripts/verify-cross-page-geometry.mjs      # 인코더/불변식 (이동 강체성 포함)
npx tsx scripts/verify-cross-page-move-content.mjs  # 드래그 프리뷰≡커밋·콘텐츠 보존
npx tsx scripts/verify-cross-page-fidelity.mjs      # 콘텐츠 동등·round-trip
npx tsx scripts/verify-cross-page-vpin-browser.mjs  # 가상화 pin (소유 면 park 방지)
npx tsx scripts/snapshot-layout.mjs                 # 비걸침 byte-identical
```

- 스팬 드래그 리프레시 비용 벤치마크: `scripts/benchmark-crosspage-drag.mjs`.
- `benchmark-browser.mjs`의 기존 핫패스(타이핑 rAF·이미지 이동)는 걸침 플래그 OFF·미변경 경로의 선존재 관찰값이다(걸침 기능 범위 밖 — `FRAME_HISTORY.md` 잔여 기록).
