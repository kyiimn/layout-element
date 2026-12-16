# RULES.md — layout-element

본 파일은 코드 수정 시 반드시 지켜야 할 규칙과, 의도적 설계 결정, 피해야 할 실수를 기록한다.

---

## 1. 텍스트 레이아웃 엔진 규칙

### 1.1 `_charWidthMm()` 측정 방식

- **반드시 `glyph.advanceWidth / unitsPerEm * fontSize`를 사용할 것.** `actualBoundingBoxLeft + actualBoundingBoxRight`는 잉크 영역만 측정하여 좁은 문자(i, l, j)와 공백의 폭을 과소측정한다.
- **실측 advance width는 하한 클램프하지 말 것.** `i`/`l`/`.` 등 좁은 글자는 폰트가 지정한 실제 advance 폭을 사용한다. `minWidthMm = spaceRatio * fontSize`는 공백 폭과 폰트/글리프 메트릭 조회 실패 시 폴백에만 사용한다.
- **`rawWidth * widthRatio`를 곱하지 말 것.** `maxWidthMm = widthRatio * fontSize` 상한 클램프가 장평 비율을 반영한다. 이중 적용 방지.
- **미등록 글리프는 대표 글자로 치환하지 말 것 (폴백 폰트 없음).** `charToGlyphIndex(char) === 0`인 문자는 폰트 `.notdef` 글리프의 `advanceWidth`로 조판한다 — `'가'` 등 다른 글자의 폭/글리프로 대체하면 화면·폭·인쇄가 어긋난다. `.notdef` advance가 0/비정상인 경우에만 `minWidthMm` 폴백. 미등록 판정은 `isMissingGlyph` 단일 소스, 목록은 `TextFrameEngine.missingGlyphs`(본문·목록 마커·각주), 이벤트는 `missing-glyph`(bubbles/composed) + `render-complete.detail.missingGlyphs`. DOM/fillText는 시스템 폴백 글리프를 표시하되 폭은 `.notdef`, canvas glyph는 `.notdef` 경로 + 분홍 하이라이트. 검증: `scripts/verify-missing-glyph.mjs`.

### 1.2 `genCharStyle()` 스타일 생성

- **`maxWidth`는 `${widthRatio}em`, `scale: ${widthRatio * 0.88} 1` 함께 사용.** `maxWidth`는 레이아웃 프레임 너비 제한, `scale`은 글자 모양 축소. 둘 다 함께 사용해야 장평 적용.
- **`scale` 제거 금지.** 글자 모양이 축소되지 않아 장평 효과가 사라진다.
- **`minWidth`:** 공백/탭은 `spaceRatio × fontSize`, 일반 문자는 측정된 `width`와 동일(하한 클램프 없음). 일반 문자에 `0.5em` 하한을 다시 넣지 말 것.

### 1.3 `_layoutTextIntoColumns()` 무한 루프 방지

- 문자가 모든 파트 너비보다 클 경우(`charWidth > maxPartWidth`) 첫 번째 파트에 강제 배치 후 `break`. 이 가드를 제거하면 무한 루프 발생.

### 1.4 COVER 라인은 세로 공간을 차지함

- COVER 라인(이미지가 라인 전체를 덮음)은 `parts: []`이지만 라인 자체는 세로 공간을 차지한다. 버그가 아님. `scrollHeight`를 0으로 만들면 안 됨.

### 1.5 `_overlayRectsMm` 캐시 수명 주기

- `_layoutTextIntoColumns()` 시작 시 `null` 리셋.
- 첫 `_detectOverlapWithCache` 호출 시 `Map` 생성 후 모든 오버랩 요소 측정.
- 이후 동일 렌더링 사이클 내에서는 `Map.get(el)`로 재사용.
- 제거 시 라인마다 `absRect` 게터가 호출되어 성능 저하.

### 1.6 중첩 frame의 이미지 참조 시 `contentElement` 사용

- `contentType === 'image'`가 `true`여도 `items[0]`이 `LayoutImageElement`가 아닐 수 있다 (`frame(A) → frame(B) → image(C)` 구조).
- `items[0] as LayoutImageElement` 캐스트는 잘못된 요소를 참조한다.
- **반드시 `contentElement` 게터를 사용하여 실제 image 요소를 얻을 것.** `contentElement`는 `contentType`과 동일한 재귀 경로를 따른다.
- canvas 픽셀 매핑에도 이미지 요소의 rect를 사용해야 함.

### 1.7 `_layoutCache` 보존 규칙

- `TextFrameEngine.data` setter는 `resetIncrementalState()`를 호출하여 `_layoutCache`를 null로 만든다.
- overlay 위치만 변경된 경우 `data` setter 대신 `updateOverlayContext()`를 사용하여 `_layoutCache`를 보존한다.
- `_layoutStructure()`는 구조 변경(`_perfStructureChanged === true`) 시에만 호출해야 한다.
- `updateOverlayContext()`는 `_overlayRectsMm`만 null로 리셋하고 `_layoutCache`를 보존한다.
- `_computeLayoutInputHash()`가 overlay 위치를 포함하므로, 위치가 동일하면 `layoutText()`가 캐시 hit로 O(1) 스킵.

### 1.8 static frame 렌더링 높이 원칙 — 마지막 라인 line gap 제외

> **CRITICAL — 이 원칙은 드래그 클램핑, 리사이즈, containment 검사, 좌표 변환 등
> static frame의 높이가 관여하는 모든 계산에서 일관되게 적용되어야 한다.
> 위반 시 "프레임가 부모 하단까지 내려가지 않는" 버그가 반복적으로 재발한다.**

**원칙**: static frame의 렌더링 높이 N라인 = `(N-1) * lineHeight + fontSize`.
마지막 라인의 line gap(= `lineHeight - fontSize`)은 렌더링에서 제외된다.

이는 `FrameEngine.absHeight`의 공식(`lineHeight * height - (lineHeight - fontSize)`)과 동일하며,
`TextFrameEngine._computeAlignOffsetMm`의 `contentHeightMm = (visibleLineCount - 1) * lineHeight + fontSize`와도 일치한다.

**파생 공식** — 프레임의 렌더링 하단(top 기준)이 부모의 `editableTextHeight`를 넘지 않아야 할 때:

```
(top + height - 1) * lineHeight + fontSize ≤ editableTextHeight

maxTop      = floor((editableTextHeight - fontSize) / lineHeight) - height + 1
maxLines    = floor((editableTextHeight - fontSize) / lineHeight) + 1
maxHeight   = floor((editableTextHeight - fontSize) / lineHeight) - top + 1
```

**절대 금지** — 다음 공식들은 `fontSize`를 무시하여 마지막 라인의 line gap만큼
클램핑이 너무 일찍 걸리거나 containment가 너무 빡빡하게 잡힌다:

```
// WRONG — fontSize 누락
maxTop      = floor(editableTextHeight / lineHeight) - height
maxLines    = floor(editableTextHeight / lineHeight) + 1
containerLineCount = floor(editableHeight / lineHeight) + 1
```

**적용 대상** (모두 `parentModel.fontSize`와 `editableTextHeight`를 사용):

| 위치 | 계산 | 올바른 공식 |
|---|---|---|
| `layout-edit-controller.ts` `_computeNewPosition` | `maxTop` (드래그 이동) | `floor((editableTextHeight - fontSize) / lineHeight) - height + 1` |
| `layout-edit-controller.ts` `_computeNewSize` | `maxLines` (리사이즈) | `floor((editableTextHeight - fontSize) / lineHeight) + 1` |
| `static-grid-containment.ts` `clampStaticToContainer` | `containerLineCount` | `floor((editableTextHeight - fontSize) / lineHeight) + 1` |
| `static-grid-containment.ts` `staticGridContains` | `containerLineCount` | `floor((editableTextHeight - fontSize) / lineHeight) + 1` |

**새 코드 작성 시 체크리스트**:
- [ ] static frame 높이 계산에 `fontSize`가 포함되어 있는가?
- [ ] `editableTextHeight`를 사용하고 있는가? (`editableHeight`가 아님 — 전자는 padding 제외 전체 높이, 후자는 lineHeight 배수로 버림된 값)
- [ ] 드래그/리사이즈/containment/삽입/재배치(reparent) 중 하나라도 static 좌표를 다룬다면 위 표의 공식을 적용했는가?

### 1.9 걸침표(hanging punctuation) 패스 불변식

- **걸침 패스 → 금칙 패스 순서와 skip set**: `_applyHangingPunctuation()`는 `_applyLineBreakRules()` **직전에** 실행되고, 교정한 페어 키(`${col}:${lineIdx}`) 집합을 반환한다. 금칙 패스는 이 집합(`skipPairs`)의 페어를 재교정하지 않는다. 이 순서/위임을 깨면 금칙 이동이 걸침 마킹(`hangs`)을 훼손하거나 같은 페어를 두 번 교정한다. prefix 캐시 경로(`_applyPrefixCache`)에도 동일 배선이 필요하다.
- **엣지 게이트는 컬럼 경계로**: 걸침은 마지막 파트의 절대 우측 끝 === 컬럼 폭(행말)/첫 파트 `left === 0`(행두)일 때만 허용한다. `part.left`는 이후 파트에서 **갭 상대값**이므로, 우측 끝 판정은 반드시 `Σ(모든 파트 left) + Σ(모든 파트 width)` 누적 공식으로 한다 — 마지막 파트만 더하면 오버랩 파트 라인에서 오탐.
- **`hangs`는 raw content 인덱스 평행 배열**: `inlineStyles`와 동일한 인덱싱. 라인 경계 후처리(걸침/금칙)에서 `content`를 `push`/`pop`/`shift`/`unshift`할 때 `hangs`와 `inlineStyles`를 항상 함께 이동해야 한다. 하나라도 빠지면 걸침 마킹이 한 칸 어긋나고 `_computeCharOffsets`/`getCharRect`가 잘못된 글자를 걸침으로 처리한다.
- **걸침 글자의 폭은 offset 차분 금지**: 걸침 글자의 `charOffsets[k]`는 파트 경계 부근/밖(partWidth 부근 이상 또는 음수)이므로 `part.width - offset`류 차분은 부호 폭의 절반만큼 어긋난다. 폭 소비처(`getCharRect`, `getOffsetFromPoint`)는 걸침 글자를 `hangs`로 판별해 `getCharWidths().swidth`로 계산한다. `buildTextFramePrintPostData`는 이미 swidth 기반이므로 변경 금지.
- **행말 걸침은 반각 돌출**: 첫 걸침 부호의 offset은 `partWidth - 0.5 × swidth` — 부호 폭의 50%만 컬럼 밖으로 나간다 (InDesign 걸침 반각 돌출 방식). visible 정렬 기준 폭도 `partWidth - 0.5 × w₀`로 줄어든다. run의 둘째 부호부터 전체 폭 스택형. 히트 범위/`_computeHangExtents`의 우측 돌출량은 run 폭 합에서 첫 부호 폭의 절반을 뺀 몫이다. 행두 걸침('start')은 기존 전각(-swidth)을 유지한다.
- **OFF는 byte-identical**: `hangingPunctuation` 미설정/`false`/빈 객체 모두 기존 배치와 byte 단위로 동일해야 한다. 걸침 관련 코드를 건드릴 때마다 `snapshot-layout.mjs` byte 비교로 회귀를 확인한다. 검증: `scripts/verify-hanging-punctuation.mjs` (Test 1), 스냅샷 전후 비교.
- **클리핑 해제는 조건부**: 걸침 ON 시에만 `genColumnStyle`의 컬럼 overflow와 textFrame `:host` overflow가 `'visible'`로 전환된다. OFF 시 기존 `'hidden'` 방어 동작을 절대 제거하지 않는다.
- **강제 걸침(`lineEnd: 'always'`)은 마킹만 추가**: per-line 패스는 글자를 이동하지 않는다 — 페어 패스(케이스 1/2)와 달리 줄 구성/라인 수가 표준 걸침(`true`)과 동일해야 한다. 블록 마지막 줄(`endOfBlock`/`endOfText`)은 좌측 정렬 줄이므로 강제 걸침에서 **제외**한다. `'always'`는 행말 전용 확장이며 `lineStart`에는 없다. `'always'` ↔ `true` 토글 시 캐시 해시(`hp:` JSON.stringify)가 달라져 재래핑되어야 한다. 검증: `scripts/verify-hanging-punctuation.mjs` (Test 15).
- **행두금칙은 라인 폭 위반을 만들지 않는다**: 행두금칙(`isLineStartForbidden`) 1차 해소는 배치 단계 `_layoutColumnsPass`의 밀어내기(직전 라인 마지막 글자를 금칙 글자와 함께 새 라인으로 내보냄)가 담당한다. 후처리 `_applyLineBreakRules`의 pull-up은 **폭 게이트**를 통과해야 하며(합친 글자 폭 ≤ 파트 폭), 초과 시 밀어내기 폴백(위 줄 마지막 글자를 아래로)으로 전환한다 — 잔여 1자 파트만 기존 넘침 pull-up을 허용한다. 어떤 경로든 후처리 교정으로 **다음 줄의 파트 폭을 초과해선 안 된다** (초과 전이 방지). 검증: `scripts/verify-hanging-punctuation.mjs` (Test 2/10/11 — 라인 폭 위반 없음 어설션).
- **라인 첫 열기 부호 행두 걸침(케이스 5)은 마킹만 추가**: `lineStart` ON 시 라인 시작 파트의 첫 글자가 열기 부호면 `hangs[0]='start'`로 마킹해 좌측 밖(`-swidth`)으로 내보낸다 — 글자 이동은 없다 (열기 부호는 행두 허용이므로 배치·금칙과 무관). 가드: 첫 파트 `left === 0`, 잔여 2자 이상, 탭 제외, 케이스 1 마킹 중복 스킵. 검증: `scripts/verify-hanging-punctuation.mjs` (Test 16).

### 1.10 텍스트 스레딩(threading) 불변식

- **story 단일 소스**: 스레드(`PageData.stories`)의 `content`가 story 전체의 단일 소스다. head 프레임만 `textContent`로 전체를 소유하고, 후속 프레임은 `extractData`가 `content: undefined`를 반환한다 (중복 소유 → restore 시 텍스트 중복 버그 방지). 새 필드 추가 시 이 계약을 유지한다. 범위-증명 스킵 중에는 head의 `textContent`가 `stories[].content`보다 구 story일 수 있다 (한시적 불일치 — 복원 시 thread가 이기므로 자가 치유). story 권위는 항상 `stories[].content`이며 `head.content`를 진실로 취급하면 안 된다.
- **tail의 단일 소스는 라인 높이 순회**: `_captureThreadTail()`은 `columnContents`를 라인 높이 순서로 순회해 visible 라인 글자 수(`endOfBlock` 라인 뒤 `\n` 1자 포함)를 tail 시작점으로 기록한다. 배치 커서(`_layoutColumnsPass` 종료 상태)는 배치 완료 시 블록 범위를 벗어나므로 **배치 커서 기반 tail 산출은 금지** — 이 엔진의 `overflow`는 라인 높이 판정이지 배치 중단이 아니다.
- **tail 오프셋은 story plain 공간 절대값**: `overflowContentFrom` = `contentFrom + visible 라인 글자 수`. 다음 프레임의 `contentFrom`과 정확히 일치해야 한다 (체인 무중복).
- **plain 오프셋 → 재개 위치 매핑은 엔터 라인 소유권을 보존한다**: `_plainOffsetToContentsPos`는 `contentFrom`을 "배치를 재개할 첫 라인"으로 환산한다 — 내용 라인의 구분자(`S+L`)는 그 라인 소유이므로 다음 라인 시작(`charIdx 0`)으로 넘기고, **길이 0 라인(엔터만)** 의 구분자 위치(`S`)는 그 빈 라인 자신이 소유한다. 빈 블록을 건너뛰면 뒤 프레임의 선행 엔터 라인이 소실되고 다음 블록 `charIdx`가 음수가 되어 `content[-1]`(undefined)을 읽는다 — **반환 `charIdx >= 0` 불변식을 유지**하고, 빈 라인 경계를 배치 시작으로 쓰는 경로(`_layoutColumnsPass`·`_buildPrefixCache`)는 이 단일 매핑을 공유한다. 검증: `scripts/verify-thread-blank-lines.mjs` (24항목).
- **`contentFrom > 0` 조건부 해시 키**: `_computeLayoutInputHash`/`_computePrefixHash`의 `tf:` 키는 `contentFrom > 0`일 때만 포함한다 — 비-스레딩 문단의 해시가 기존과 byte 동일해야 한다. 검증: `snapshot-layout.mjs` byte 비교.
- **`_layoutCache`에 tail 포함**: `overflowContentFrom`을 캐시에 저장하고 히트 경로에서 복원한다. 누락 시 캐시 히트 경로에서 tail이 소실되어 feed-forward가 중단된다 (실제 회귀 경험).
- **DOM content setter 가드**: 스레드 프레임(`isThreadFrame`)의 `LayoutTextFrameElement.content` setter는 외부 주입을 무시한다 — story 단일 소스 계약.
- **`updateThreadContext` 변경 시 캐시 무효화**: `contentFrom`/`isThreadFrame` 변경은 배치 입력의 변화이므로 `_layoutCache`/`_prefixCache`를 무효화한다.
- **스레드 없으면 no-op**: `_layoutThreads()`는 stories가 없으면 즉시 반환한다. 모든 스레딩 코드 경로는 stories 존재 게이트를 유지해야 한다. 검증: `scripts/verify-threading.mjs` (104항목).
- **중간 프레임 overflow는 오류가 아니다 (`isThreadTail`)**: 스레드 중간 프레임의 overflow는 다음 프레임으로 흘러 소비된다. 빨간 테두리(`_hasOverflow`)/`render-error`는 `isThreadTail === true`(체인 마지막 또는 소진 지점)에서만 발동한다. 기본값 `true`로 비-스레드 프레임의 기존 동작을 보존한다. DOM 게이트를 제거하면 모든 스레드 프레임에 허위 테두리가 표시된다.
- **타이핑 전파는 story writeback으로**: 편집 프레임의 `model.textContent`가 story의 새 진실이다 — `PageEngine.relayoutThreads(sourceFrameIds)`가 `_writebackThreadStory`로 `thread.content`에 기록한 뒤 체인을 재배치한다. **story writeback은 엔진이 소유한다** (엔진-우선 원칙) — DOM 계층이 stories 데이터를 직접 mutate하면 안 된다. 편집 프레임 자체의 DOM은 편집 파이프라인이 소유하므로 재렌더 대상에서 제외한다.
- **`StoryEngine.validate`는 원본 identity를 보존**: 중복 프레임 제거가 필요한 스레드만 복사본을 만든다. 무조건 복사하면 writeback이 복사본에 기록되어 `engine.data.stories` 원본에 반영되지 않는다 (story 소실 버그). 검증: `scripts/verify-threading.mjs` [9].
- **중복 소속 프레임은 first-claim-wins (배치·writeback 동일 소속 판정)**: 한 프레임이 여러 thread에 소속되면 첫 유효 thread만 그 프레임을 소유한다 — `StoryEngine.validate`(데이터 정합성)와 `layoutThreads`(배치 소유권 확정)과 `PageEngine._writebackThreadStory`(story 기록)가 동일한 소속 판정을 사용해야 한다. 하나라도 다르면 (a) 다른 thread의 story가 head textContent로 덮어써지거나 (b) 편집 writeback이 다른 thread의 story를 오염시킨다 (재현: verify-threading [13]). 검증: `scripts/verify-threading.mjs` [13].
- **FrameEngine `childrenData` 삼분 계약**: `childrenData` setter/`layout(ctx)` 주입값의 의미는 3분기다 — **`undefined` = 보존** (DOM `_rawData()` 경로가 children을 의도적으로 제외하므로 이미 구축된 자식 엔진—스레드 프레임 포함—을 유지한다) / **`[]` = 명시적 소거** (childEngines를 비운다) / **데이터 주입 = 구축·재사용** (id 키 reconcile). 이 가드는 `=== undefined`로 판정한다 — falsy 체크(`!childrenData`)는 `[]` 소거를 보존으로 오분류해 자기 계약을 위반한다 (재현: verify-threading [12]). 소거의 실제 경로는 문서 레벨 `[]` 주입이 아니라 **프레임 제외 재주입**(DOM `removeChildData` 등가)이다. 새 가드는 자기 경계의 반대 시나리오(소거)를 반드시 같이 테스트한다. 검증: `scripts/verify-threading.mjs` [12].
- **소진 경로의 threadTail은 마지막 프레임에만**: story 소진 시 잔여 프레임은 `contentFrom = storyPlainLen`으로 빈 배치를 확정한다. 이때 `threadTail`은 **마지막 프레임에만** 마킹한다 — 소진 잔여 중간 프레임까지 `true`로 마킹하면 체인에 tail이 여러 개 생겨 "tail 정확히 1개" 계약이 깨지고 테두리가 여러 프레임에 표시된다 (지오메트리 행렬이 발견: frames≥3 × 소진 조합). 검증: `scripts/verify-threading.mjs` [11] (행렬 어설션 5).
- **스레드 단위 변경 감지는 참조 동등성**: `StoryEngine`은 스레드당 마지막 배치 시그니처(story 참조 + contentFrom 연쇄)를 기록하고, 재호출 시 **참조 비교**(textContent 참조 + contentFrom + `hasLayoutCache`)로 재배치를 스킵한다. `layoutText()`의 내부 캐시 히트조차 해시 구성에 story 전체 직렬화 비용을 지불하므로(R3), 입력 불변 스킵은 `layoutText` 호출 자체를 건너뛴다. 캐시 무효화 경로(data setter의 `resetIncrementalState`)가 `hasLayoutCache`를 지우므로, 캐시 존재가 "지오메트리·스타일·오버랩·story 모두 불변"의 증명이다. 검증: `scripts/verify-threading.mjs` [15] (래핑 카운터 0회 실측).
- **텍스트 파생 캐시는 참조 단위 공유 — 주입 배열 in-place 변이 금지 (R-T1/T3)**: 해시의 텍스트 직렬화(`_textContentDigest`), `plainText` 플래트닝, `_parseContents` 결과는 **정적 WeakMap에 소스 참조 단위**로 캐시한다. 스레드 체인의 전 프레임이 동일 스토리 참조를 소유하므로 체인당 1회만 O(N) 작업을 수행한다 — 인스턴스 캐시는 `textContent` setter마다 무효화되어 체인에서 F×O(N)으로 증폭된다(실측: 캐시 히트 재매핑 체인 Σ 6.12ms → 0.02ms). 전제는 **내용 변경은 항상 새 참조 주입**(편집 파이프라인이 새 배열/문자열을 만들어 주입 — 현재 코드베이스 계약)이며, 주입 배열을 소비자가 in-place 변이하면 다이제스트·파싱·플래트닝이 stale해진다. 이 전제는 기존 `_parsedContentsCache`/`_plainTextCache`가 이미 사용하던 참조 동등성 전제와 동일하다. 비-스레딩 문단은 동일 입력에 캐시 히트만 반복하므로 해시가 byte 동일하다. 검증: 스냅샷 byte 동일 + `verify-threading.mjs` [15](e).
- **캐시 히트 재매핑은 same-ref 게이트 (R-T2)**: `_layoutCache`는 `textContentRef`와 effective 스타일 참조(`effTextStyleRef`/`effParagraphStyleRef`)를 함께 저장하고, 히트 시 전부 동일 참조면 `_refreshInlineStylesOnly`(O(placed) 스트림 재매핑 + 장식 재계산)를 생략한다. 해시 일치만으로는 불충분하다 — `tf:` 키가 `contentFrom > 0` 조건부라 비-헤드 프레임은 소스 참조가 달라도 해시가 동일할 수 있고, 굵기·색상 같은 해시 무영향 스타일 변경은 effective 게터가 새 병합 객체를 만들어 effective 참조만 바뀐다. 참조 미저장 캐시는 `undefined !== value`로 안전 폴백(재매핑 실행)한다. 게이트가 stale을 만들지 않는 것은 `verify-threading.mjs` [15](e)가 증명한다 (해시 무영향 스타일 변경 → 재매핑 강제 + inlineStyles 최신화).
- **스레드 프레임 조회는 배치 조회로 — id→engine 맵 캐시 금지 (P2-2)**: 체인 배치(`StoryEngine.layoutThreads`의 `batchLookup`)·DOM 동기화(`_syncThreadFramesToDom`)·flush는 `PageEngine.findEnginesByIds(ids)`로 트리를 **1회만 순회**해 전 프레임 엔진을 수집한다. generation 기반 id→engine 맵 캐시는 금지다 — `_removeFrameFromParent` 등 엔진 트리 변이 경로 중 generation을 증가시키지 않는 직접 splice가 있어 무효화 누수로 stale 엔진을 반환할 수 있다. 배치 조회는 순회 순서·첫 일치 우선 시맨틱이 `findEngineById`와 동일하므로 조회 결과가 동등하다. 검증: `verify-threading.mjs` 전 시나리오(체인 seam·identity).
- **overset 소비 상한은 중간 프레임 한정 (P2)**: 스토리가 체인 용량을 초과하면 중간 프레임의 배치 패스가 잔여를 전부 방문해 `overflow++`로 카운트한다 — 프레임당 O(N)이 체인에서 F×O(N)으로 증폭된다. 중간 프레임(`threadTail === false`이고 clamp 재배치가 아닌 프레임)은 첫 overflow 라인 생성 시점에서 배치를 종료하고(`_oversetCutFrom` 기록 — 라인 생성 루프 + 배치 루프 4사이트), `_captureThreadTail`이 cut 이후의 non-newline 잔여를 해석적으로 산출한다. **tail 프레임(`threadTail === true`)과 비-스레드 문단은 컷이 없다** — 단일 프레임 기준선(byte-identical)과 overset tail 계약이 이 경로에 의존한다. cut 후 `_overflow`는 해석 산출(잔여 non-newline + 1)로 대체되며, 소비처가 `> 0` 판정뿐(테두리 게이트는 별도 라인 순회)이므로 계약이 유지된다. clamp 재배치 프레임도 컷에서 제외다 — clamp 이후 글자는 다음 프레임 소속이라 잔여 해석이 성립하지 않는다. 검증: `verify-threading.mjs` (단일 프레임 기준선 [2] byte-identical + 행렬 [11] + print 패리티 [14]), 스냅샷 byte 동일.
- **프레임 경계 금칙 교정은 배치 입력 인코딩(출력 변이 금지)**: 프레임 배치는 독립 실행되므로 `_applyLineBreakRules`가 프레임 경계(head 마지막 visible 라인 ↔ f2 첫 라인)를 교정하지 못한다 (R7). 교정은 **`tailClampFrom`(배치 상한)을 지정해 prev를 재배치**하는 방식이다 — 배치 결과는 항상 입력의 순수 함수이고 `charOffsets`·tail·`contentFrom`이 전부 재파생되어 체인 무중복이 구조적으로 성립한다. **배치된 출력(`columnContents`)을 사후 변이하는 교정은 금지** — `charOffsets` 평행 배열을 사후 소거하면 getCharRect/print 좌표가 x=0 폴백으로 붕괴한다. clamp가 배치를 제한하면 `_captureThreadTail`의 소진(-1) 판정은 우회하고 tail은 clamp 위치로 확정된다. **배치 캐시 키(`_layoutCache.hash`)는 clamp를 제외한 base 입력이다** — clamp는 소모되는 일회성 입력이고 그 결과가 committed 상태다. pending clamp(`>= 0`)는 캐시 조회를 우회해 반드시 적용하고, clamp가 만든 배치는 drawList 캐시를 무효화한다. 키에 clamp를 넣으면 소모 직후 render-path `layoutText()`가 캐시 미스로 교정을 잃어 밀어낸 글자가 앞/다음 프레임에 **중복**된다 (검증: `verify-threading.mjs` [17] render-path 재배치 안정성, `verify-threading-browser.mjs` [14]). **clamp로 끊긴 줄은 블록/텍스트의 마지막 줄이 아니다** — `_layoutColumnsPass`는 clamp 이후에도 다음 블록의 라인 생성을 계속하는데, 그때 직전 라인을 `endOfBlock`으로 마킹하면 `_computeCharOffsets`의 justify가 "블록 마지막 라인 = 좌측 정렬"로 빠져 clamp가 밀어낸 글자가 남긴 뒷 공백이 정렬로 분산되지 않는다 (사용자 보고: 경계 `(` 이동 후 앞 프레임 마지막 라인의 빈 공간 미처리 — 다중 문단 `\n` 스토리에서 재현). 마킹은 `!clampHit`로 금지하고, clamp 줄에는 `clampTruncated` 마커를 달아 endOfBlock/endOfText가 실제 텍스트 경계만 나타내게 하며, 걸침 패스는 이 마커를 스킵한다(인위적 경계에서 컬럼 밖 돌출 금지). 검증: `verify-threading.mjs` [17] clamp 줄 justify + `verify-threading-browser.mjs` [14] 화면 진실. 워드 글자는 clamp하지 않는다 (워드 무결성 > 금칙). **이동량은 고정 자수가 아니라 "새 경계가 금칙이 아니게 되는 최소량"이다** — 행말금지는 prev 가시 끝의 열기 부호 run 전체, 행두금지는 prev 가시 끝의 닫기 부호 run 전체 + 그 앞 일반 글자 1자다. prev 마지막 글자 자체가 닫기 부호여도(`.` + `」` 경계) run 계산에 포함해 이동한다 — 과거 `return 0`("붙을 짝이 없다") early-return은 이 경계의 위반을 그대로 남겼다. trailing space·블록 구분자 `\n`은 렌더 비가시 글자지만 raw clamp 공간이므로 이동량에 포함한다. DOM flush는 교정된 prev(`correctedFrames`)를 소스 제외에서 제외하고 재렌더한다. **clamp 수렴은 단방향이며 cap 2회로 고정이다 (A-10)**: clamp는 감소만 한다(clamp[n+1] < clamp[n] — pull이 0이면 즉시 break, 증가 경로 없음) + head contentFrom은 불증가(밀어내기 단방향 — head는 길어지지 않는다) + 시도는 cap 2회 이내. 첫 판정이 prev "이전 배치" 상태에서 출발하는 한계는 이 invariant 실측으로 봉합한다 (배치 1회 추가 비용의 조기 이동은 권장하지 않음). 검증: `scripts/verify-threading.mjs` [17] (A/B + seam + **경계 코퍼스**(양쪽 행두금지·닫기/열기 run·trailing space·블록 개행) + **charOffsets 파생 유지·print 폴백 방어** + **clamp 단방향 수렴 invariant**).
- **`updateOverlayContext`는 parentWidth 변화 시 컬럼 폭을 재계산한다**: `columnWidths`는 `data` setter의 `_applyColumnGapFromData`에서만 계산된다 — 경량 갱신(`updateOverlayContext`)이 `inheritStyle.parentWidth`만 바꾸면, 초기 reconcile 시간차에 parentWidth 0으로 생성된 PE의 **음수 columnWidths((0-Σgap)/N)**가 REUSE 판정(`structureUnchanged`는 갱신된 parentWidth를 비교하므로 통과)을 우회해 영구 고착된다 — 재현 증상: 1322자 문단이 315개 빈 라인(음수 폭)으로 렌더되고 verify-ime 전 항목이 붕괴한다 (bisect: childrenData 보존 가드가 치유용 wipe 재생성을 막으면서 발화). 재계산 조건은 `oldParentWidth !== newParentWidth` — 실제 폭 변화에만 O(N) 비용을 지불한다. 검증: `scripts/verify-ime.mjs` (전 시나리오), 스냅샷 byte 비교 (비-변화 경로 무영향).
- **스레드 프레임의 편집 좌표계는 story 절대 공간**: `TextEditCoordinateMapper`의 placement·라인·컬럼 맵은 `contentFrom` 기준으로 구축된다 (비-스레딩은 0 — 항등 변환, 스냅샷 byte 방어). 렌더 span(`data-source-offset`)과 엔진 쿼리(`getCharRect`/`getOffsetFromPoint`)는 프레임 **로컬** 공간을 쓰므로 mapper가 변환을 소유한다 — 컨트롤러/호스트 API(`setCursor`·`focusTextFrame({cursorOffset})`·클릭 매핑)는 **절대** 오프셋만 다룬다. 프레임 경계 이동은 `EditManager.transferCursorToOwningThreadFrame`이 소유 프레임으로 이관하고, 경계점은 이동 방향이 소유를 결정한다. IME 조합 중 이관 금지. 검증: `scripts/verify-threading-browser.mjs` [7].
- **prefix 캐시의 컬럼 경계 계산은 프레임 로컬 공간**: `caretHint`는 story 절대 plain 오프셋(계약 유지)이지만 `_buildPrefixCache`의 컬럼 글자수 누적은 로컬(0 기반)이므로 **비교 전에 `caretOffset - contentFrom`으로 환산**한다. 누락 시 절대 캐럿(f2: ≥1112)이 항상 전 컬럼 문자수보다 커서 전 컬럼이 prefix로 분류 → `startColumn === columnCount` → 재배치 0회 — **비-헤드 프레임의 두 번째 키스트로크부터 새 글자가 배치에 반영되지 않는다** (커서만 이동, 한글은 조합 span이 글자를 보였다 커밋 순간 사라지는 플리커로 나타남). 방어 2종: (a) 전 컬럼 prefix(`prefixColumnCount >= columnCount`)면 캐시 생성 거부 (b) `\n` 인덱싱·`_plainOffsetToContentsPos` 재개 위치는 `contentFrom`을 더한 절대값. 검증: `scripts/verify-threading-browser.mjs` [9] (영문 연속 타이핑 + 한글 연속 조합).
- **스레드 교차 선택 3계약 (v1 — 드래그 + setThreadSelection API)**: (a) **단일 소스 = 포커스 컨트롤러 `SelectionRange`**(story 절대) — EditManager의 `_threadSelection`은 파생 뷰일 뿐 이중 진실이 아니다 (getter는 컨트롤러 selection에서 조립). (b) **mask 클립은 반개구간 `[cov.start, cov.end)`** — 프레임 경계 공유 오프셋은 항상 이후 프레임 소속 (이중 하이라이트 금지), overset은 coverage 교차로 클램프. 커버리지 단일 소스는 `threadFrameCoverage`(`edit-manager-introspect.ts`) — thread-selection.ts는 이를 import해 소비한다. (c) **mask rect는 엔진 `getSelectionRects` 단일 경로** — DOM span 직독 금지, mm→px 변환 공식은 mapper `_getTextRangeFromEngine`과 동일(`(r.left - absLeft) × ppm`, scale 나눗셈 없음). 포커스 프레임은 컨트롤러 mask 단일 소유 — manager mask(`data-thread-selection`)는 타 프레임에만. 비포커스 프레임에 컨트롤러 생성 금지. mask 재동기는 rAF 1회 병합이며 실행 시점에 컨트롤러 selection을 다시 읽어 체인 재배치 flush 이후의 신선한 상태로 재클립한다. 드래그 교차 확장의 자기 문단 판정은 rect 게이트다 — 엔진 히트테스트의 nearest 폴백이 문단 밖에서도 non-null을 반환하므로 `result === null` 트리거는 발화하지 않는다 (실측). 검증: `scripts/verify-thread-selection-browser.mjs` (13항목).
- **스레드 교차 선택 v2 — 키보드 확장·강등·포커스 이관 이중 갱신**: (a) **Shift+Arrow 경계 확장은 anchor를 story 절대로 보존한 이관이다** — `transferSelectionToOwningThreadFrame`은 `focusTextFrame(target, { cursorOffset })` 이후 `setSelection(anchor, target)`을 이중 수행한다. focusTextFrame의 `selection` 옵션은 `CursorModel.offset`을 갱신하지 않으므로 생략하면 offset이 이전 프레임의 옛값으로 남아 되돌아가는 이관 루프가 생긴다 (실측: 6회 연타가 f1↔f2 왕복). 훅 진입 시 selection이 null(커서 상태)이면 anchor는 현재 `cursorOffset`에서 취득한다. (b) **비-Shift 커서 이동은 무변경** — 확장 로직 전체가 `isThreadFrame && Shift` 분기 뒤에 있으며 `verify-caret-parking.mjs` 37항목이 게이트다. (c) **강등 계약**: 체인 프레임 park(detach → 컨트롤러 destroy → 포커스 해제 — verify-virtualization E 계약) 시 교차 선택도 해제된다 — `_unregister`에서 파생 스냅샷 `_threadSelection`을 소멸시킨다 (getter의 컨트롤러 없음 폴백이 해제된 선택을 살아있는 것처럼 반환하는 누수 방지). (d) **포커스 이관 후 manager mask 소거** — `_syncThreadSelectionMasks`의 `id === textFrame.id` 경로에서 기존 manager mask를 dispose한다 (포커스 이관 전 '타 프레임'이었을 때 만들어진 mask 잔존 → 이중 하이라이트 방지). 문단 스타일 교차 적용은 선택이 닿는 타 프레임에만 전파하며 anchor 프레임 이중 적용 금지. 검증: `scripts/verify-thread-selection-browser.mjs` (21항목).
- **스킵 프레임 참조 신선화 — 구 story 참조는 상태에서 소멸한다 (A-6, 근본 해소)**: `StoryEngine`의 범위-증명 스킵(`committedTail(F) < Ps` strict)은 step-1에서 clean 프레임의 참조를 `refreshStoryReference(storyContent)`로 신선화한다 — setter가 세우는 `_dirty`·파생 배치 캐시 무효화를 우회하므로 step-2 스킵 판정(`hasLayoutCache`·`hasPendingChanges === false`·contentFrom 불변)이 그대로 성립하고, 스킵 프레임이 구 story 참조를 보유한 채 남는 상태(편집 소스가 되면 writeback이 구 내용으로 story를 덮어써 하류 편집 롤백 — 재현: 6체인 스트레스 후 head IME 커밋이 story 리버트)가 구조적으로 소멸한다. `refreshStoryReference`는 참조 키 없는 직접 유도 메모(`_plainTextCache`·`_styleRuns`)만 무효화한다 — `_boundaryCorrection`이 `plainText[contentFrom]`으로 금칙 판정을 하고 편집 진입 시 textarea/runMap 동기가 소비하므로, 이 2종을 남기면 참조만 교체된 프레임이 구 story plain을 공급한다. `_layoutCache`·`_dirty`는 불변(스킵 판정 전제), `_parsedContentsCache`는 참조 비교로 자가 치유된다. 검증: `scripts/verify-story-reference-refresh.mjs` (30항목 — 스킵 판정 통과/캐시·dirty 불변/해시 무영향 히트 유지/내용 변경 자가 치유/구 참조 소멸/writeback 롤백 방어). 잔여 경로 방어 3종(스킵 상태가 참조가 아닌 **DOM 렌더·textarea/runMap 동기를 건너뛴** 데서 오는 결함 방어): (1) `focusTextFrame`는 재포커스 포함 **항상** `ensureThreadFramesFresh(ids)`를 발화한다 (조건부 가드는 이미 포커스된 상태 재진입을 놓친다), (2) 신선화가 실제 일어났으면(`true` 반환) focused 문단을 `flushRender`/`scheduleRender`한다 — postRender의 `modelText !== textarea.value` 동기화가 runMap을 신 모델에 맞춘다, (3) `_flushThreadRelayout`은 focused 문단을 `pinned`로 전달해 배치 패스가 포커스 프레임을 절대 스킵하지 않게 한다. 검증: `scripts/verify-threading-browser.mjs` (조합 커밋 전파 + 경계 backspace), `scripts/verify-virtualization.mjs` K4 (범위-증명 prefix skip layouts=0), `scripts/verify-threading.mjs` (104).

- **스레드 편집 연산은 순수 변환 + 전체 커밋 (freeze 세만틱)**: 수동 스레딩(link/unlink/split)의 데이터 변환은 `src/engine/thread-edit.ts`가 단일 소스다 — 원본 배열·스토리 객체를 변이하지 않고, **변경된 스토리만 새 객체**로 반환한다 (R-T1/T3 in-place 변이 금지 + writeback 원본 identity 보존). 연산은 `engine.data.stories`(명시 + materialize된 자동 체인 전체)를 읽어 수정하고 **결과 전체를 `_threads`에 커밋**한다 — 스토리 배열에서 사라진 체인의 프레임 엔진은 feed-forward가 주입한 story 전체 textContent를 보유하므로 부분 커밋은 중복 렌더를 유발한다. **id 규칙**: 연산 파생 스토리는 id가 없거나 `auto-thread-*`이면 `story-{uuid}`로 교체한다 (id-less 재정렬 하자드 차단 + 자동 수집 재클레임 차단). **1프레임 스토리 유지**: 해제/분할 잔여가 1프레임이어도 스토리를 삭제하지 않는다 (`validate` ≥1 유효 · 자동 분할 재클레임 방지 · InDesign 단일 프레임 스토리 패리티). **텍스트 소실 금지**: link 대상은 자기 콘텐츠가 비어 있어야 하며(`target-has-content` 거절), split 하류는 **명시적 `content: ''`** 를 부여한다 — `undefined`면 step-1 폴백(`thread.content ?? head.textContent`)이 분할 전 텍스트를 되살린다. **공통 절차**: 연산 전 `confirmThreadChain()`으로 최신 체인을 확정하고, 활성 thread selection이 변경 대상 스토리에 닿으면 `clearThreadSelection()`으로 정리한다(stale mask 방지). 검증: `scripts/verify-thread-link.mjs` (52항목).
- **스토리에서 방출된 프레임은 반드시 초기화한다**: unlink/split로 어떤 스토리에도 속하지 않게 된 프레임은 feed-forward 1단계가 주입한 story 전체 textContent를 엔진에 보유한다 — 초기화 없이 재렌더하면 해제된 프레임이 전체 텍스트를 중복 표시한다. `src/utils/release-thread-frames.ts`가 `updateThreadContext({ contentFrom: 0, isThreadtextFrame: false, threadTail: true })` → `textContent('')` → `layoutText()`로 되돌린다. `textContent` setter는 `data` setter의 빈 콘텐츠 보존 가드(`_isThreadtextFrame && content === ''`)를 우회하는 전용 경로다 — 가드 통과 경로로는 해제 프레임을 비울 수 없다. `stories` setter(document/page)가 이전 스토리 프레임 id와 새 스토리 프레임 id의 차집합으로 방출 프레임을 산출해 호출한다. 검증: `verify-thread-link.mjs` [5-6~5-8].
- **자동 체인 분할은 증분 공존 모드다 (전역 정책 OFF 폐기)**: `_ensureAutoThreads()`는 `stories`가 비어있지 않아도 조기 반환하지 않는다 — `collectAutoThreadChains`가 기존 stories의 프레임 전체를 claimed로 제외하므로 **미클레임 기사 체인만 append**되고, 동일 id(이전 materialize 포함) 체인은 재생성하지 않는다(id 중복 가드). 결과: stories 없음/빈 문서는 전량 수집으로 byte-identical, 기존 체인은 보존, 새 기사만 추가. 수동 연산이 파생한 스토리는 `story-*` id를 받으므로 `auto-thread-*` id 예약과 충돌하지 않아 재수집이 사용자 편집을 되돌릴 수 없다. **전역 OFF 게이트를 복원하지 말 것** — 수동 스레드 1개가 다른 기사의 자동 체인을 소멸시키는 결함이 재발한다. 검증: `verify-thread-link.mjs` [6], `verify-chain-split.mjs`, `verify-threading.mjs`.

---

## 2. 편집 컨트롤러 규칙

### 2.1 마우스 좌표 저장

- 모든 mousemove 이벤트에서 `clientX`/`clientY`를 인스턴스에 저장. `requestAnimationFrame` 콜백에서 `event.clientX`를 직접 읽으면 첫 번째 이벤트의 좌표만 사용되어 빠른 드래그 시 선택 영역이 뒤처진다.

### 2.2 커서 위치 — 빈 공간 클릭

- 줄 끝 빈 공간 클릭 → 마지막 글자 뒤에 커서 위치 (`x >= rightmostRight` → `rightmostSource + 1`).
- 줄 앞 빈 공간 클릭 → 첫 글자 앞에 커서 위치 (`x <= leftmostLeft` → `leftmostSource`).
- 두 검사는 midpoint 검사 **이전**에 수행.

### 2.3 커서 높이 — 공백 문자

- 공백 문자 span은 `getBoundingClientRect().height === 0`이다.
- `rect.height <= 1`이면 `getFirstColumnRect().fontSize`를 lineHeight 폴백으로 사용.
- 커서 `top` 위치는 `_resolveFallbackTop()`으로 결정. 우선순위: 인접 가시 문자 `rect.top` → 라인 div `top` → span `rect.top` → 첫 컬럼 `top`.
- **`rect.top - cursorHeight` 사용 금지.** 라인 끝 스페이스처럼 인접 가시 문자가 모두 height≈0일 때 위 라인으로 커서가 올라가는 버그 발생.

### 2.4 라인 끝 커서 배치 — phantom end placement

- trailing space 없이 끝나는 라인의 마지막 가시 문자 다음 offset은 다음 라인 첫 글자의 offset과 동일.
- `_lineEndPlacements` 맵에 phantom end placement를 별도 저장.
- `getCursorPlacement(offset, preferLineEnd=true)`로 조회 시 라인 끝 배치 우선 반환.
- **소유 판정은 bias가 소유한다 (e13532a — cross-state 플래그 머신 삭제)**: bias `'end'`(라인 끝 소속 주차)면 phantom end placement가 정상이고, bias `'start'`(다음 라인 시작 소속)면 same-line 가드가 phantom placement가 이전 라인을 참조하는 경우 `preferLineEnd=false` 폴백으로 다음 라인 첫 글자 왼쪽에 배치한다 (`text-edit-controller.ts` `_updateCursorPosition` — bias 'start' same-line 가드).

### 2.5 스페이스 문자 커서 배치

- **중간 스페이스**: 커서가 스페이스 **앞**(왼쪽). `atEndOfChar: false`.
- **라인 마지막 trailing space**: 커서가 스페이스 **뒤**. `atEndOfChar: true`.
- **금지**: `placement.atEndOfChar === false`일 때 span 텍스트가 `' '`인지 검사하여 강제로 `true`로 바꾸면 안 됨. 모든 중간 스페이스를 뒤로 밀어버려 ArrowRight 시 커서가 뒤로 가는 버그 발생.

### 2.6 커서 너비

- 편집 커서 폭은 `CURSOR_WIDTH_PX`(본문 2px) 단일 상수다 — 본문(`<x-layout-cursor>`)과 각주 캐럿이 같은 값을 쓴다. 깜빡이지 않음. 표면별로 다른 폭을 두지 않는다.

### 2.7 Zero-height span 주의사항

- 공백 문자의 span은 `height === 0`, `width ≈ 0`, `top` 값이 실제 텍스트 줄과 다름.
- 모든 좌표 계산 메서드에서 이 속성을 반드시 고려해야 함.
- `_computeVerticalOffset`: `height === 0`이면 `fontSize`를 lineHeight 폴백으로 사용. 반환값이 현재 offset과 같으면 `null` 반환 (이동 없음).
- `findVisualLineBounds`: `anchorRect.height <= 1`일 때 가장 가까운 가시 span의 `top` 사용. `lineSpans` 수집 시 `height <= 1` span 제외.

### 2.8 편집 기능 회귀 방지 — 필수 검증

편집 컨트롤러/좌표 매퍼 수정 시 브라우저에서 수동 검증:
1. ArrowLeft / ArrowRight 한 글자씩 이동
2. ArrowUp / ArrowDown 시각적 줄 단위 이동 (공백 앞/뒤에서도)
3. Home / End 시각적 줄 시작/끝 이동
4. Ctrl+ArrowLeft / Ctrl+ArrowRight 단어 단위 이동
5. 클릭으로 커서 배치 (공백 위, 줄 끝 빈 공간)
6. IME 조합 (한국어 입력)

회귀의 가장 흔한 원인: **공백 문자의 zero-height span**을 일반 문자와 동일하게 처리.

### 2.9 커서 경계 수정 — 덮붙이기 패치 방지 (2026-09-16 감사)

> 근거: 2026-09-14~16 커서/클릭-포커스 결함 12건이 패치-온-패치로 누적 — `_ccShiftFor`는 3일간 4회
> 수정(e40f7a9 → c8928dc "3차 재발" → cf7543a가 c8928dc의 게이트를 다시 수정 → c6fcc99),
> `_updateCursorPosition`은 6겹 폴백 계단(same-line 가드 → default placement 재가드 → line rect →
> first column → IME 조합 폴백)이 각기 다른 커밋의 결함 설명 주석과 함께 쌓였다. 아래는 동일한
> 문제(경계 오프셋 계산 어긋남 → 커서 1글자/1라인 어긋남)가 재발하지 않기 위한 작성 규칙이다.

커서가 **오프셋 공간이나 경계 판정**과 어긋나는 결함을 수정할 때:

1. **경계 의미를 먼저 계약으로 적는다.** "이 오프셋은 이 라인의 어디 소속인가"를
   소유 규칙(bias 계약, `AGENTS.md` — 라인 경계는 두 라인이 공유, 소속은 bias가 소유)으로
   문서화한 뒤 코드를 고친다. 코드만 고치고 계약을 안 적으면 다음 패치는 계약 없는 코드를
   다시 패치한다 — cf7543a가 c8928dc를 정확히 이런 방식으로 다시 열었다
   (`plainOffset > range.startOffset` → `> range.endOffset`, 게이트 의미가 문서에 없었다).
2. **게이트 조건은 조건식 자체에 의미를 남긴다.** `>` vs `>=`, `startOffset` vs `endOffset`의
   차이가 "엄격히 이후/포함"의 의미라면, 비교 대상과 함께 주석이 아니라
   헬퍼 이름(`_ccNewlinesBefore` = 엄격, `_ccShiftFor` = 포함) 또는 검증 예제
   (`@example`의 `model._ccNewlinesBefore(3); // 0 (자기 라인의 \n@3은 미포함 — 엄격)`)으로
   차이가 구조에 남아야 한다. 같은 파일에 게이트가 2종 존재하면 반드시 상호 주석 참조
   (`_ccNewlinesBefore` ↔ `_ccShiftFor` 참조 문구)로 연결한다.
3. **같은 판정을 2곳에 쓰지 않는다.** "오프셋이 라인 내부인가 / `\n`을 지나쳤는가" 판정이
   필요하면 `_cursorLineWalk()` 파생 쿼리(`cursorLineRanges`/`getLineInfoBySourceOffset`) 한 곳에서만
   계산한다. 컨트롤러·매퍼·엔진 3곳에 같은 조건을 복제하면 한 곳만 고쳐지고 둘이 어긋난다
   (실측: 컨트롤러 `getLineInfoBySourceOffset` 13콜사이트 vs 매퍼 2콜사이트).
4. **수정은 "게이트 옮기기"가 아니라 원인을 소유권으로 환원한다.** 결함의 근원이
   "어느 쪽 라인이 이 경계를 소유하는가"이면 bias 모델(`CursorModel {offset, bias}`)로
   환원해서 고친다. 렌더링 함수(`_updateCursorPosition`)에 라인별 특수 케이스를
   추가하는 방식(가드 → 재가드 → 예외 → 재예외)으로 쌓지 않는다. `4aabf89`가 보인 올바른
   방향: bias를 `start`로 박아두던 타이핑 경로를 소유권 판정(`_typingBoundaryBias`)으로
   환원. 그러나 `_pendingTypingBoundary` 플래그(postRender 지연 확정)는 커밋 시점 계산이
   불가능한 이유(신선한 레이아웃 필요)가 계약으로 남아 있는 이상 예외 상태로 존재할 수
   있고, **이 계약은 반드시 문서화된다** (§2.9-6 문서화 의무의 적용례 —
   `EDITING_TEXT.md` §3.3 `postRender()` 항목).
5. **커서 내비게이션/배치 관련 코드를 수정한 커밋은 `scripts/verify-caret-parking.mjs`(37항목)을
   반드시 먼저 돌려 행동 동일성을 증명한 뒤, 신규 시나리오를 코퍼스에 추가한다.**
   커밋 메시지에 "34P ALL PASS"처럼 실행 결과를 남긴다. 클릭→포커스 파이프라인을 건드린
   커밋은 `verify-text-click-focus.mjs` + `verify-interaction-parity.mjs`도 동일하게.
6. **동작을 결정하는 플래그·기능 게이트를 추가한 커밋은 같은 커밋(또는 즉시 후속)에서
   문서를 갱신한다.** 반례(실측): `_pendingTypingBoundary`·`TextEditCoordinateMapper.useEngineCoordinateQueries`
   등 실동작 플래그가 소스에만 존재하고 문서에 기록되지 않아, 감사 시점에 동작과 문서의 정합
   확인이 불가능했다. "AGENTS.md Required Documentation Loading 표의 해당 섹션"을 갱신해야
   다음 수정자가 문서 기준으로 패치한다.

### 2.10 클릭→포커스 진입 경로 — 단일 소유 규율 (2026-09-16 감사)

클릭으로 문단이 포커스되는 경로는 3개이며, **각자 소유하는 클릭이 정해져 있다** (EDITING_TEXT.md §5.0 — 문단 히트 레이어 단일 소유 계약):

| 진입 경로 | 소유자 | 소유 클릭 |
|---|---|---|
| 미포커스 문단(컨트롤러 부재) 클릭 | `LayoutSelectionController._onClick` (document capture) | 단일 클릭 → `focusTextFrame` + `setCursor` |
| 포커스 문단(컨트롤러 존재) 클릭 | `TextEditController._onMouseDown/_onClick` | 커서 이동·드래그·워드/라인 선택 |
| 더블클릭 편집 모드 진입 | `LayoutSelectionController._onDblClick` | 더블클릭 |

위반 금지:
- **진입 경로에서 `focusTextFrame` 재호출 금지**: 컨트롤러가 이미 존재하는 문단을 LSC 진입
  경로에서 다시 focus하면 컨트롤러 인덱스 불일치 시 destroy/재생성으로 편집 세션 focus가
  파괴된다 (`textFrame.editController` 존재 가드 — 실측: 미포커스 문단 빠른 dblclick에서
  focused 소실). 가드 삭제 시 `verify-interaction-parity.mjs` S-시나리오가 잡는다.
- **새 진입 경로를 만들지 않는다.** 클릭이 포커스로 이어지는 새 핸들러를 element에
  추가하는 대신 위 3경로 중 소유자에 로직을 추가한다. 경로가 늘어나면 "어느 핸들러가
  먼저/나중에 focus를 소유하는가"의 경합이 재발한다 (6510297 이전 결함 D — 네이티브
  focus와 컨트롤러 focus의 경쟁, EDITING_TEXT.md §5.0).
- **조용한 전환 계약 유지**: 히트 레이어 mousedown은 `preventDefault()`로 네이티브
  focus 이동을 원천 차단한다 (focus는 컨트롤러 `focus()`만 소유). `stopPropagation()`
  호출 금지 — LSC capture·프레임 선택 등 기존 소유 규율이 흘러야 한다.
- **매핑은 엔진 히트테스트 단일 경로**: 클릭→오프셋 매핑은
  `mapper.getOffsetFromPoint` → 엔진 `getOffsetFromPoint`(+ nearest 폴백 + cc→plain 정규화)로
  단일화한다. span `dataset` 직독(`_getSourceOffsetFromEvent`의 DOM 경로)은 인터랙션 레이어
  ON 시 구조적으로 도달 불가(렌더 서피스 pointer-events: none)하며, 이 경로가 부활하면
  dom/canvas 모드 패리티가 깨진다 (b238066 — canvas 매핑에 DOM 보정을 잘못 적용한 사례).
- **좌표 변환은 레이아웃 네이티브**: 클릭 좌표→엔진 mm 변환에 렌더 표시 보정
  (widthRatio scale 등)을 적용하지 않는다 — 배치 좌표는 레이아웃 네이티브(b238066 계약:
  placement 좌표에 장평 보정 금지). DOMRect 기반 계산이 필요하면 mapper의 2단 변환
  (원점 차감 mm → mm×ppm) 계약을 따른다.
- **각주 밴드 라우팅은 포함 판정 단일 소유 (A-4)**: 각주 밴드 클릭의 표면 결정은
  엔진 포함 판정(`getFootnoteBandInclusion` — 라우팅 전용)이 소유한다. textFrame
  요소의 shadowRoot 캡처 라우팅이 밴드면 note 표면(편집: 진입 / 비편집: `footnote-click`),
  밖이면 본문 표면으로 나눈다. 최근접 판정(`getFootnoteBlockHitFromAreas`)은 커서
  배치에만 쓰고 라우팅에 쓰지 않는다(밴드 밖 본문 클릭의 오분류 방지 — B6). LSC의
  캡처 소비는 밴드로 판정되면 건너뛴다(표 각주 스트림 `data-table-footnote-area`
  예외와 동일 선례). canvas 모드에서 각주용 DOM을 만들지 않는다 — 판정은 전부
  엔진 기하다.

### 2.11 활성화/게이트 조건 변경 — 하위 분기는 활성화가 아니라 커밋 조건에 결합 (B-31)

- **드래그/제스처의 활성화 기준(커서→상자 등)·임계값·게이트를 변경하는 수정은, 구활성화 도메인을 암묵적으로 전제하던 모든 하위 분기를 새 도메인에 대해 재유도해야 한다.** 하위 시각화 분기(프리뷰·스냅)는 활성화가 아니라 **커밋의 자체 조건과 동일한 자**로만 발동한다 — 활성화 기준이 나중에 다시 바뀌어도 프리뷰 ≡ 커밋이 구성으로 유지된다.
- **실제 결함(B-31)**: B-28이 cross-page 드래그 활성화를 커서 기준→상자 우단 기준으로 넓히자, B-22 타 면 셀 스냅의 암묵 전제("활성화 = 커서가 타 면에 넘어왔다 = reparent 예정")가 조용히 깨졌다. [상자 우단 폴드 통과 ~ 스팬 인코딩 remaining≥1 임계] 사각지대에서 셀 스냅이 상자 전체를 타 면 1단으로 순간이동시키는 프리뷰를 우기는데 커밋은 잔류 no-op였다 — 프리뷰 ≢ 커밋. 수정은 셀 스냅을 커밋의 reparent 조건(커서 ∪ 상자좌단이 타 면 위)에 게이트하는 것으로, 활성화와 프리뷰의 결합을 끊어 구조적으로 재발 불가하게 만든다.
- **잔여 결함(B-39)**: B-31의 "커서 ∪ 상자좌단" 게이트는 커밋의 reparent 트리거(`cursorOverOther ∪ boxDrop`)를 미러했지만, 그 트리거 자체가 커서 우선이라 **우측 그랩**(그랩점이 상자 우단 근처)에서 상자 우단이 폴드를 넘는 순간 커서도 타 면에 있어 캐치 구간에서도 열렸다 — 순간이동 잔여. 수정은 reparent·스냅 게이트를 **상자 좌단이 소유 면을 벗어난 뒤**(거터·타 면)에만 열리도록 — `boxDrop` ∪ `cursorOverOther && boxLeftOffOwner` — 교정한다. 교훈: 하위 분기를 커밋 조건에 결합하되, 커밋 조건 자체가 "커서 우선" 신호에 기대면 그랩 오프셋에 따라 사각지대가 다시 열리므로, 커밋 조건도 **상자 기하(좌단의 소유 면 이탈)** 로 정립해야 한다.
- **경계 창 표본화**: 활성화 직후~각 하위 분기 전환 임계 사이(사각지대)를 정밀 스텝(≤0.2단 피치) 드래그로 매 스텝 샘플링해 (a) 커밋 조건 불충족 구간에서 프리뷰가 커밋을 앞서지 않는지 (b) 시각화 전이가 연속인지(순간이동·동결 없음)를 단언한다. **기존 깊은 드래그 표본은 사각지대를 통과해버리므로 이 변경의 증거가 될 수 없다.** 검증: `scripts/verify-cross-page-move-content.mjs` L2(게이트 제거 시 teleport=7/8·drift=74.7mm로 즉시 FAIL — 검출력 실증).
- **프로세스 원칙**: "A를 고치며 B의 숨은 전제를 깨는" 패턴 방지 — 활성화/게이트 조건을 건드린 커밋은 그 변경으로 새로 도달 가능해진 경계 창의 검증 표본을 **같은 커밋에** 포함해야 한다.

### 2.12 복제(duplicate)는 전 자손 id 재발급 — 루트 id 교체 금지

- **복제 입력은 `FrameEngine.extractData`이고 `children`은 자식 엔진 `extractData`의 조립이다** — 루트 `id`만 교체하면 중첩 frame·text-frame·image·table(tr/td/셀 내부 프레임·문단) id가 원본과 중복된다. DOM `id` 속성, 엔진 트리 조회(`findEngineById`), `data` setter의 ID 키 reconcile, 직렬화 데이터가 모두 id를 키로 소비하므로 중복은 조회를 원본으로 해석시키고, 같은 부모 안의 reconcile에서는 자식 병합·소실을 만든다.
- **단일 소스는 `cloneFrameDataWithNewIds`(`src/utils/clone-layout-data.ts`)** — Alt+드래그 복제(`LayoutEditController._cloneFrameForAltDrag`)를 포함한 모든 프레임 복제 경로는 이 함수를 통과해야 한다. 자식 유니온(배열/단일 leaf)과 테이블 행·셀 재귀를 소유하며, 자식 타입 추가는 소진 검사(`never`)로 빌드 단계에서 차단된다.
- **보존 계약**: id 외 필드(내용·기하·스타일·`contentUid`/`groupMember` 콘텐츠 메타데이터)는 그대로 복사한다. 복제본은 story에 자동 소속되지 않는다(스레드 소속은 `stories[].textFrameIds`가 소유). 원본 데이터는 변이하지 않는다.
- 검증: `scripts/verify-alt-drag-clone.mjs` (35항목 — 데이터 계층 전 자손 재발급/구조 보존/원본 불변 + 실제 Alt+드래그 `document.data` id 유일 + data 라운드트립 + 테이블 + 다중 선택). 검출력: 루트 id만 교체하던 구 구현에서 8항목 FAIL.

### 2.13 공유 편집 메커니즘 — 동시 수정 규율 (S-MECH)

> 본문(일반 텍스트 프레임)과 각주 본문은 **같은 편집 메커니즘**(같은 진실의 위치·같은 입력 코어·같은 동기화)을 쓴다. 코어를 추출해 쓰면 버그도 함께 전달되므로, 어느 한쪽이 수정되었을 때 **함께 수정·검증**되어야 한다.

1. **공유 메커니즘 목록을 단일 소스로 유지한다.** 소비자(본문·각주)가 둘 이상인 메커니즘: 커서·선택 모델, 키보드 내비게이션, IME 조합, **IME 조합·textarea 소유권·보류 sync(`src/edit/core/text-input-session.ts` — §18.6)**, **keydown 라우터·조합 키 정책·수명 훅(`src/edit/core/key-policy.ts`·`key-router.ts` — §18.7)**, 클립보드, pending style, 서식 단축키, 문단 속성·명명 문단 스타일 명령, 커서·선택 표시, 히트→오프셋 판정, 논리 텍스트↔호스트 매핑(재호스트), 확정 타이밍, 인라인 콘텐츠 연산(`inlineToPlain`·`replaceTextInRange`·`spliceNoteContent`), 각주 글리프 기하(`buildFootnoteGlyphAreas`).
2. **한쪽에서 찾은 결함은 공유 지점에서 고친다.** 원인이 공유 메커니즘에 있으면 코어(또는 공유 함수·상수)에서 고치고, 한쪽 어댑터·호스트에서 우회 분기를 추가하지 않는다.
3. **고친 쪽과 짝이 되는 쪽을 같은 변경에서 확인한다.** 공유 메커니즘 수정은 양쪽 표면의 동일 시나리오를 실행하는 파리티 코퍼스(`src/edit/core/surface-parity.test.ts` — Phase B)를 갱신·통과시켜야 한다.
4. **새 동작은 두 표면에 함께 추가한다.** 한쪽만 가능한 동작은 표면 고유 기능으로 분류하고 사유를 스펙에 적는다.
5. **코드·어댑터·스펙을 같은 변경에서 맞춘다.** 동작·상수·계약 변경은 (a) 코어 (b) 양쪽 어댑터 (c) 스펙의 계약표를 한 변경에서 함께 갱신한다.
6. **표면별 상수를 만들지 않는다.** 커서 폭(`CURSOR_WIDTH_PX`)·디바운스 시간·z-index·허용 오차는 공유 상수 하나만 쓴다.
7. **엔진 소비자를 함께 검증한다.** `buildFootnoteGlyphAreas`·`footnote-layout.ts`·`paragraph-print.ts`처럼 화면과 pdf-gen이 같이 쓰는 엔진 함수를 수정하면 인쇄 동일성(§9.7 — 화면=인쇄=전체 재조판)을 같은 변경에서 통과시킨다.
8. **코어 세션 밖에서 조합 중 textarea를 쓰지 않는다.** 조합(`TextInputSession.isComposing`) 중 네이티브 IME가 textarea의 value/selection을 소유한다 — 외부 sync·재호스트·사용자 주입은 공유 세션(`syncTextarea`/`moveHost`/`canApplyExternalContent`)을 거쳐야 하고, raw 조합 상태 필드(`_isComposing`·`_compositionStartOffset`·`_compositionData`)를 컨트롤러에 재도입하지 않는다(`src/edit/text-input-ownership.test.ts` 정적 검사 + `surface-parity.test.ts` IME 소유권 행). **keydown/keyup 판정도 코어가 소유한다** — 표면 컨트롤러에 `event.key === "..."` 분기·`case "Arrow..."`·직접 `isComposing`/input 가드·blur/visibility 접착을 두지 않고 `routeEditableKeyDown`·`consumeCompositionKey`·`guardCompositionInput`·`finalizeOnBlur`/`finalizeOnVisibilityHidden`을 소비한다(§18.7).

### 2.14 각주 본문 기록 — 엔진 단일 경로 (A-1)

- **진실의 위치**: 각주 본문은 `DocumentEngine._data.footnotes`가 단일 소스다. `extractData`가 `_data`를 그대로 내보내므로 저장·undo 스냅샷·pdf-gen 입력이 같은 값을 본다.
- **기록 경로**: 본문 변경은 `DocumentEngine.updateFootnoteBody(footnoteId, content, paragraphs?)`가 유일 경로다. 편집·다이얼로그·서식 적용이 모두 이 API를 쓴다(`EditManager.updateFootnoteContent`가 단일 집결점). 문서 전체 재주입(`host.data =`)은 하지 않는다.
- **소유 체인 재배치**: 참조 토큰이 속한 스토리 체인(또는 표 스토리 조각)만 재배치한다(`_layoutThreads({forceThreadKeys})`·`_rerunTableStoryFootnotes` 재사용 — 새 배치 경로 금지). 무관 스토리·페이지의 배치는 호출되지 않는다.
- **국소 재배치 ≡ 전체 재배치**: 각주 편집 후 `buildFootnoteGlyphAreas` 기하는 같은 데이터를 새 엔진에 전체 조판한 결과와 같아야 한다(§9.7). 어긋나면 `updateFootnoteBody`의 재배치 범위 산정이 틀린 것이다(화면만 고치지 않는다).
- **글리프 기하 라인 스택**: `collectFootnoteGlyphAreasCore`는 라인 누적 top(Σ 라인 `lineHeight`)을 glyph·장식 y에 더한다 — 래핑된 노트의 라인이 같은 y에 중첩되는 것을 금한다. 라인 소속 판정은 glyph baseline 키(`yMm + fontSizeMm + baselineShiftMm`, 같은 라인 내 상수)를 쓴다.
- **커서 bias 주차**: `getFootnoteCaretRect`/`getTableFootnoteCaretRect`는 `preferLineEnd`를 받는다(본문 §6 phantom end 계약의 glyph 공간 해석). 라인 경계 offset에서 이전 라인 마지막 glyph 우측 주차, 라인 중간 offset은 불변. 각주 표면 `getCursorRect`는 `bias === "end"`를 전달한다. 표면별 캐럿 좌표 공식을 새로 만들지 않는다.
- **오프셋으로 위치를 찾는 조회는 각주 범위로 한정한다**: 각주 표시 오프셋(`sourceOffset`·`emptyLines`·`newlineSlots`)은 각주별로 0에서 시작한다(`collectFootnoteGlyphAreasCore`의 `blockBase`가 footnoteId 키) — 같은 프레임·표 스트림 밴드의 각주들은 오프셋 공간이 겹친다. `areas.blocks`를 순회해 오프셋 일치로 위치를 찾는 소비자는 반드시 `blk.footnoteId`로 블록을 한정한다. 빠뜨리면 다른 각주의 빈 줄이 같은 오프셋에서 캐럿을 가로채 **캐럿만 다른 각주의 줄에 그려진다**(논리 오프셋·내비게이션·입력은 정상). 검증: `footnote-layout.test.ts`(타 각주 빈 줄·끝 Enter 충돌 — 한정 제거 시 FAIL), `table-story-footnote.test.ts` NF-caret.
- **drawList 캐시 무효화**: `TextFrameEngine.setFootnoteContext`는 컨텍스트 변경 시 `_drawListCache`를 무효화한다. drawList는 각주 글리프(`buildFootnoteGlyphAreas`)를 포함하지만 drawList 캐시 게이트(`_computeLayoutInputHash`)는 각주 본문을 키에 넣지 않으므로, 무효화를 빠뜨리면 각주 타이핑이 화면(canvas)에 반영되지 않는다.
- **엔진 밖 각주 본문 사본 금지**: 매니저·컨트롤러·호스트에 각주 본문의 드래프트(사본)를 두지 않는다. 읽기는 `DocumentEngine.readFootnote(footnoteId)`로 한다.
- 검증: `src/engine/update-footnote-body.test.ts`(기록·체인 한정·이월·고아·국소≡전체·문단 omit-when-unchanged) + `src/engine/table-story-footnote.test.ts`(NF-update) + `src/engine/footnote-layout.test.ts`(라인 스택·bias 주차) + `scripts/verify-note-entry-browser.mjs`(CDP 신뢰 이벤트 진입·오분류 방지·타이핑 최신).

---

## 3. 엔진-DOM 동기화 규칙 (엔진 우선 원칙)

> **CRITICAL — 본 섹션의 규칙 위반은 아키텍처를 파괴한다.**
> 엔진은 향후 canvas 렌더링으로 전환되므로, DOM 의존성이 추가되면 전환이 불가능해진다.

### 3.0 엔진/DOM 경계 — 절대 규칙 (위반 시 PR 반려)

1. **엔진은 DOM을 참조하지 않는다.** `src/engine/` 내에서 `HTMLElement`, `localName`, `items`, `_rawData()`, `querySelector`, `getAttribute`, `style` 등 DOM API/요소를 사용하지 않는다. 엔진은 **순수 데이터**만 다룬다.

2. **엔진은 `_data.children`을 저장하지 않는다.** `engine.layout(childrenData)`로 자식 데이터를 **파라미터**로 받는다. `engine.data` setter는 자신의 속성만 설정한다. `_data.children`을 읽어 자식 엔진을 구축하는 것은 금지.

3. **DOM 요소는 `this._children`/`this._rows`/`this._cells`를 저장하지 않는다.** 자식 데이터가 필요할 때 `this.items.map(e => e._rawData())`로 그때그때 수집한다. 저장하면 부모-자식 간 동기화 문제가 발생한다.

4. **`engine.layout()` 시그니처:**
   - `FrameEngine.layout(ctx, childrenData, resources?, docStyle?)`
   - `PageEngine.layout(childrenData?)`
   - `TableEngine.layout(rowsData?)`
   - `childrenData`는 순수 데이터 배열만 허용. DOM 요소 배열(`HTMLElement[]`) 전달 금지.

5. **DOM → 엔진 데이터 전달 경로:**
   ```
   _layoutStructure()
     → engine.data = { ...ownProps }  // children 제외
     → engine.layout(this.items.map(e => e._rawData()))  // 자식 데이터만 파라미터로
   ```
   이 경로는 DOM 렌더링을 위한 **잠정적 중간 상태**다. canvas 전환 후 제거된다.

6. **엔진 → 외부 데이터 추출:** `extractData`는 `_childEngines.map(e => e.extractData)`로 자식 엔진에서 조립. `_data.children`에서 읽지 않는다.

7. **새 엔진 추가/수정 시 체크리스트:**
   - [ ] `src/engine/` 내에서 DOM import/참조가 없는가?
   - [ ] `engine.data` setter에 `children` 필드가 없는가?
   - [ ] `engine.layout()`이 자식 데이터를 파라미터로 받는가?
   - [ ] `extractData`가 자식 엔진에서 조립하는가?

### 3.1 엔진이 단일 소스 오브 트루스

- 엔진 트리가 모든 레이아웃 계산의 단일 소스다. DOM은 엔진을 보완/대체하지 않는다.
- DOM은 엔진 결과를 소비만 한다. 엔진을 생성/수정하지 않는다.
- 편집 발생 시: 편집된 내용 → `PageData`/`FrameData` 직렬화 → 엔진 재처리 → 결과 DOM 전파.
- DOM에서 엔진 `childEngines`을 수동으로 채우지 말 것.
- **DOM 요소는 `this._children`/`this._rows`/`this._cells`를 저장하지 않는다.** 자식 데이터는 `this.items.map(e => e._rawData())`로 그때그때 수집. 저장 시 부모-자식 동기화 버그 발생.
- **엔진은 `_data.children`을 저장하지 않는다.** `engine.layout(childrenData)` 파라미터로만 자식 데이터 수신.

### 3.2 `disconnectedCallback` — 엔진 splice 금지

- `disconnectedCallback`에서 엔진을 부모의 `childEngines`/`childFrameEngines`에서 splice하지 않는다.
- `data` setter의 ID-keyed reconcile이 `appendChild`로 자식을 재배치할 때 `disconnectedCallback` → `connectedCallback`이 같은 부모 내에서 발생. splice 시 `findFrameEngineById`가 기존 엔진을 못 찾아 새 엔진 생성 → 엔진 상태(rgbaData, _layoutCache 등) 손실.
- `PageEngine._buildTree()`가 전체 트리를 재구축하므로 splice는 불필요.

### 3.3 `disconnectedCallback` — 이미지 캐시 보존

- `LayoutImageElement.disconnectedCallback`에서 `_clearImageCache()` 호출 금지.
- reconcile 중 `appendChild` → `disconnectedCallback` → 캐시 삭제 → 비동기 재로딩 → 이미지 깜빡임.
- 이미지 캐시는 URL 변경(`data`/`url` setter) 또는 명시적 `_clearImageCache()` 호출 시에만 무효화.

### 3.4 `disconnectedCallback` — 커서/선택 보존

- `LayoutTextFrameElement.disconnectedCallback`는 `_editController` 파괴 전 `_savedCursorOffset`/`_savedSelection`에 커서 offset과 selection을 저장.
- `connectedCallback`은 `_editController` 재생성 후 저장된 값을 복원, 그 후 저장값 클리어.
- `data` setter reconcile 중 커서 점프 방지.

### 3.5 `HOST_STYLE_ID` — style 요소 식별

- 모든 레이아웃 요소는 `HOST_STYLE_ID = '__layout_host_style__'`로 자신의 `<style>` 요소를 식별.
- `_applyStyle()`은 `querySelector('style')` 대신 `querySelector('style#${HOST_STYLE_ID}')` 사용.
- AI processing overlay가 별도의 `<style>` 요소(`OVERLAY_STYLE_ID`)를 추가. ID 기반 조회가 없으면 AI overlay style을 잡아 `:host` 규칙을 덮어씀.
- `removeAiProcessingOverlay()`도 자신의 style 요소(`OVERLAY_STYLE_ID`)를 제거하여 누적 방지.

### 3.6 `_refreshTextFrameOverlays` — 모든 단락 갱신

- `overlayEngines.length > 0` 가드를 두지 않는다. 모든 단락을 갱신해야 이전에 overlay가 있었지만 현재 사라진 단락의 stale `overlayEngines`가 제거된다.
- `updateOverlayContext()`를 사용하여 `_layoutCache`를 보존. 입력 해시 동일 시 `layoutText()`가 캐시 hit.
- `TableEngine` 내부 셀 프레임도 순회: `rowEngines` → `cellEngines` → `cellEngine.frameEngine` → 재귀.

### 3.7 `_buildTextFrameEngine` — `layoutText()` 미호출

- `_buildTextFrameEngine`은 `layoutStructure()`만 호출. `layoutText()`는 호출하지 않는다.
- `layoutText()`는 `_refreshTextFrameOverlays()`에서 단일 실행.
- 이중 실행 시 첫 결과가 `resetIncrementalState()`로 버려지는 문제 방지.

### 3.8 `_buildFrameEngine` — GC 재사용

- `_gcParamsEqual()`로 기존 `GridCalculatorEngine`의 파라미터 비교. 동일 시 인스턴스 재사용, `_calcColumnGridCoords` 재실행 스킵.
- 비교 필드: `width`, `height`, `padding*`, `columns`, `gap` (`valueEqual`), `paragraphStyle` (참조 비교), `textStyle` (참조 비교), `isFrame`.

### 3.9 `appendChildData` — 증분 추가

- `appendChildData()`는 `this.data = {...}` round-trip을 사용하지 않는다.
- `_appendChildData(child)` + `requestRerenderAffectedTextFrames()` — O(1) 증분 추가.
- `data` setter round-trip은 O(N) — 모든 기존 자식 reconcile + 중복 렌더링.
- `data` setter는 전체 복원(undo/redo, 외부 데이터 할당) 시에만 사용.

### 3.10 `gridCalculator!` non-null assertion 금지

- `TableCellEngine.gridCalculator`는 `GridCalculatorEngine | null` 타입. `!`로 우회하면 런타임 crash 위험.
- null-safe 분기(`parentGc = parent.gridCalculator; isStatic && parentGc ? ... : ...`)로 처리.

---

## 4. 후처리 데이터 export 규칙

### 4.1 `ColorRegistry.init()` — 스타일시트 없는 환경

- `globalThis.document?.styleSheets[0]`가 없을 때 `_ready = true` 설정, `colorMap` 반환. CSS 변수 주입은 건너뛰되 색상 데이터 접근 가능해야 함. SSR/테스트 환경에서 throw 방지.

### 4.2 모든 레이아웃 요소는 `printPostData` 게터 필요

- `LayoutPageElement`, `LayoutFrameElement`, `LayoutTextFrameElement`, `LayoutImageElement`, `LayoutGuideColumnElement`, `LayoutTableElement`, `LayoutTableRowElement`, `LayoutTableCellElement` — 모두 `printPostData` 게터.
- 엔진 mm 좌표를 `ppm`으로 환산한 픽셀 rect + 원본 데이터. DOM `getBoundingClientRect()` 미의존.
- 새 레이아웃 요소 추가 시 반드시 구현.

---

## 5. 성능 관련 규칙

> **구현된 렌더링 최적화 인프라는 `docs/PERFORMANCE.md` 참조.**

### 5.1 `renderText` key 기반 증분 렌더링

- `data-source-offset`을 reconciliation key로 사용. 기존 span 재사용 시 `innerText`, 스타일, `data-offset`만 갱신.
- `innerHTML = ''` 사용 금지. `<style>` 요소는 재사용, CSS 룰만 갱신.
- `data-temporary` span은 diff 시작 전 제거.
- COVER 라인(`parts: []`)은 라인 div의 모든 자식 제거, 빈 div만 유지.

### 5.2 `data-source-offset` vs `data-offset`

- `data-source-offset`: 소스 문자열 위치. diff 렌더링 key.
- `data-offset`: 렌더링된 문자 위치. `EditCoordinateMapper` 클릭-to-커서 매핑용.
- 두 속성은 모든 span에 공존. 제거 시 각 기능이 동작하지 않음.

### 5.3 `EditCoordinateMapper.rebuild()` 캐시 무효화

- `rebuild()`는 `_renderedToSource`, `_sourceToRendered`, `_spanCache`, `_columnSpansCache`, `_columnRanges`, `_columnStartOffsets` 초기화.
- `postRender()`에서 호출됨. 렌더링 후 반드시 `postRender()` 호출 필요.
- `rebuild()` 없이 DOM 직접 조작 시 캐시 stale.

### 5.4 `_layoutCache` — 배치 결과 eviction 금지

> LO Writer 2025 실측 근거: 문단 라인 캐시의 eviction+재생성 분기가 메모리
> 절감보다 비쌌다 (1000p 실측 — 라인 LRU를 통째로 제거하고 프레임 직접 소유로
> 전환 — 구 PAGE_STRUCTURE_PERF_AUDIT.md §5.3 LO Writer 리서치에서 도출,
> 문서는 2026-09-16 흡수 후 제거).

- `TextFrameEngine._layoutCache`는 **소유형**으로 유지한다 — 메모리 재검증 분기보다
  캐시 생존이 싸다. 대형 문서 지원을 명분으로 LRU/용량 상한 축출 정책을
  만들지 않는다.
- 축출 정책이 도입되면 `StoryEngine._threadInputUnchanged`의 `hasLayoutCache`
  조건(thread-engine.ts:568)이 무효화된다 — 캐시 존재가 "지오메트리·스타일·
  오버랩·story 모두 불변"의 증명이므로, 축출은 체인 전체 재배치와 범위-증명
  스킵(`_committedByThread`)의 실효성 소실로 직결된다.
- 소각은 **명시적 무효화 경로만** 허용: `resetIncrementalState()`(진짜 구조 변경),
  `updateThreadContext` 변경 감지(contentFrom/isThreadFrame/threadTail/tailClampFrom),
  `textContent` setter(진짜 편집). 이외의 시간·메모리 기반 축출 금지.

---

## 6. z-index 제약사항

### 6.1 레이아웃 요소 z-index 범위

- 레이아웃 요소 `zIndex`: `0 ~ 90000` (`Z_INDEX_MAX_LAYOUT`).
- `90001 ~ 99999`: 예약 범위 (편집 UI, 오버레이, 테이블 크롬 등).
- `100000` 이상 사용 금지.

### 6.2 예약 z-index 값

| 값 | 용도 | 사용 위치 |
|---|---|---|
| `91000` | 광고 역할 고정 (`role: 'ad'`) | `frame.element.ts` |
| `91001` | 면머리 역할 고정 (`role: 'header'`) | `frame.element.ts` |
| `99999` | 리사이즈 핸들 | `frame.element.ts` |
| `99998` | 타입 라벨 | `frame.element.ts`, `page.element.ts` |
| `99997` | 삽입 미리보기 오버레이 | `insert-controller.ts` |
| `9999` | 텍스트 편집 textarea (IME) | `text-edit-controller.ts` |

### 6.3 역할 기반 z-index 고정

- `role: 'ad'` → `zIndex` getter 항상 `91000` 반환. `zIndex` setter 및 `data` setter의 `zIndex` 할당 무시.
- `role: 'header'` → 항상 `91001` 반환. 동일 규칙.
- role 해제 시 `_zIndex`를 형제 중 역할 고정 값 제외한 최댓값 + 1로 복원 (`Z_INDEX_MAX_LAYOUT` 한계).
- 새 요소 생성 / reparent 시 `91000`/`91001`은 0으로 취급하여 `max` 계산.

### 6.4 z-order 정책 소유 (엔진)

- 겹침 순서 정책은 `src/engine/z-order.ts`의 `buildZOrderDocument`가 단일 소유한다 —
  lockup 유닛 원자성, role 예약 밴드 제외, lock/`z >= 90000` 제외, 0..90000 클램프,
  걸침 프레임의 관여 면 합집합 스코프.
- 호스트는 `EditManager.reorderSelectedLayouts(order)`와 걸침 전환 시
  `normalizeSpanZ(frameId)`만 호출한다. 프레임별 `zIndex` setter 루프로 정책을
  재구현하지 않는다(중간 undo 스냅샷·파생 상태 stale).
- 걸침 인코더/전환 경로는 저장 z를 암묵 변형하지 않는다. 명시적 배치 정책
  `normalizeSpanZ`는 걸침 생성/확장 커밋에서만 호출한다(`ENGINE.md` § 14.12 #11).
- 걸침 스코프는 **양방향**이다 — 대상 자신이 span이 아니어도 대상 면을 덮는
  span의 관여 면 합집합을 형제 집합에 포함한다. `bring-to-front`는 동률 z에서도
  tie-break하고, `send-to-back`은 하단 클램프 동률을 비교 대상 형제 전부의
  단조 shift(`shiftUpFrom: 0`)로 해소한다. `bring-forward`/`send-backward`도
  동률을 `currentZ ± 1`과 단조 shift(`shiftUpFrom`)로 해소한다(밀집·틈 없음 포함).
  테이블 셀(`TableData → tr → td → FrameData`) 내부 프레임도 z-order 대상이다.
- 걸침 descriptor 전환은 엔진이 소유한다 — `engine/cross-page-transition.ts`의
  `buildCrossPageTransitionDocument` + `EditManager.applyCrossPageSpan`이 descriptor
  조립·z 배치·1회 커밋을 수행한다. 호스트는 걸침 필드를 직접 조립하지 않는다.

---

## 7. 빌드 및 검증 규칙

### 7.1 빌드

- `npm run build` — Vite IIFE 빌드 + React ESM 빌드 + `.d.ts` 생성.
- 빌드 실패 시 `noUnusedLocals`/`noUnusedParameters` 확인.
- TypeScript 7 RC: `noEmit: true` — `tsc`는 타입 체크만, Vite가 컴파일.
- React 빌드는 `emptyOutDir: false` — IIFE 빌드 결과 보존.

### 7.2 테스트 인프라 없음

- 코드 수정 후 `npm run build`로 검증. 시각적 변경은 `npm run dev`로 브라우저 확인.

---

## 8. React 래퍼 규칙

### 8.1 Custom Element API 변경 시 React 래퍼 동기화

- Custom Element public API 수정 시 `src/react/components/`의 대응 래퍼도 검토/수정.

### 8.2 새 Custom Element 추가 시 React 래퍼 생성

- `src/components/`에 새 Custom Element 추가 시 `src/react/components/`에 대응 래퍼 생성.

### 8.3 공개 export 재출력 확인

- `src/types/`, `src/engine/`, `src/resource/`, `src/constants/`, `src/edit/`에 새 공개 export 추가 시 `src/react/index.ts`에서 재출력 확인.

### 8.4 React 의존성 범위 제한

- `src/react/` 외부 파일이 `react`를 import하지 않음. IIFE 빌드에 React 코드 침범 방지.
- `react`는 peer dependency (`>=19.0.0`). 번들에 포함되지 않음.

### 8.5 React 래퍼 변경 후 빌드 검증

- `src/react/` 수정 후 `npm run build` 실행. IIFE + React ESM 빌드 모두 성공 확인.

---

## 9. FRAME LOCKUP {#lockup}

- `DocumentData.lockups[]`가 단일 소스, `FrameData.lockupId`는 파생 인덱스다.
  별도 `_lockups` 이중 상태를 만들지 않는다.
- lockup 미사용 문서는 **byte-identical**해야 한다. `lockups`/`lockupId`는
  omit-when-empty — 빈 배열/`undefined` 키를 방출하지 않는다.
- lockup 멤버는 **동일 z**를 공유한다. 레지스트리에 z를 저장하지 않는다.
- `FrameData.lockupId` 변경은 `_dirty`를 유발하지 않지만, lockup 내부 오버랩 회피의
  판정 입력이므로 `_generation`을 올려 캐시(absRect/overlayElements/lockupOrderKey)를
  무효화한다(I7′).
- lockup 내부 오버랩 회피의 z tie-break은 `engine/overlay-filter.ts`의
  `isOverlayAbove` 단일 소스다 — 같은 lockup 멤버 쌍만 내부 순서로 판정하고,
  비lockup·서로 다른 lockup 간 동률 z는 무회피를 유지한다(F3).
- disband z 재배치는 음수 z를 방출하지 않는다(바닥 0 보정 — 블록 lift). 루트
  `RULES.md#z-index` 제외 대상(`ad`/`header`, `lock`, `z >= 90000`)의 z는 변조하지
  않는다.
- z 재정렬 시 lockup은 한 유닛이다. 멤버별로 순서를 계산하지 않는다.
  혼합/다중 lockup 선택은 무연산.
- lockup은 `lock`(편집 잠금)과 무관하다. lockup 구현이 `lock`을 설정/해제하지 않는다.
- 텍스트 편집 경로(`isTextFrameEditable`, `_selectFrameForTextFrame`, LSC
  early-return)에 lockup 확장을 삽입하지 않는다.
- 멤버 개별 reparent/position 변환 금지 — lockup 단위 API만 사용한다.
- **사용자 명령은 전부 또는 무변경**: 검증 실패 시 문서를 부분 적용하지 않는다.
  **로드는 throw하지 않고 치유**한다(drop + warn, prune).
- 멤버 추가/제거 API를 만들지 않는다(v1). 변경은 disband → create로만.
- lockup 구조 변경은 **문서 1회 커밋 + 이벤트 1회**. 멤버별 setter N회 금지.
- 순수 로직은 `types/layout/lockup-data.ts`(순회·정규화)와
  `engine/lockup-engine.ts`(사용자 명령 빌더)에 두고 DOM-free를 유지한다.
- 신규 도메인 식별자로 `group`을 사용하지 않는다(기존 role/마운트 그룹과 충돌).