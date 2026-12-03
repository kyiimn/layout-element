# 명명 스타일 시스템 (Named Style System) — 엔진·편집기 계약

> **상태**: 구현 완료 — layout-element(7층 해석·문자 스타일 `characterStyleName`·문단 블록 `paragraphs[]`·문단 5필드·편집 API·DOM 전파·`updateStyleResources`·`inheritStyleFieldsEqual`)·layout-editor(문단/문자 스타일 콤보 4상태·D′·문단 5필드 리본/패널/다이얼로그·`updateStyleResources` 핸들). 호스트 재주입·어드민 경고는 `apps/cts/layout/ARCHITECTURE.md` "명명 스타일" 참조.
> **검증**: `scripts/verify-named-style.mjs`(64)·`scripts/verify-named-style-browser.mjs`(21)·layout-editor vitest(353)·기존 verify 전량·snapshot byte-identical.

명명 스타일은 InDesign의 "스타일 + 오버라이드" 의미론을 구현한다. 스타일 정의는 문서에 임베드되고, 프레임은 **이름으로 참조**한다(`TextFrameData.styleName`) — 값 복사가 아니다.

"반드시" / "금지" = 계약. 위반 시 구현이 아니라 설계 오류로 취급한다.

---

## 1. 궁극적 목표 정의 (Why)

### 1.1 현재 방식과 그 한계

기존 "텍스트 스타일 프리셋"은 **스타일이 아니라 값 복사 도구**다.

- **정의 소스**: `TextStylePresetInfo` (`packages/cts/db/prisma/schema.prisma`) — `{ uid, mediaUid, name, data: Json({textStyle, paragraphStyle}), sort, isUse }`.
- **적용 방식**: 프리셋 선택 시 `onTextStyleChange(preset.textStyle)` / `onParagraphStyleChange(preset.paragraphStyle)` — **값이 프레임에 복사(flatten)** 되고 참조가 남지 않는다.
- **역추적**: `matchesPresetStyle` 값 비교로 "어떤 프리셋인지"를 추측한다. 값이 조금만 어긋나면 출처를 잃는다.

3가지 실패:

| # | 실패 | 원인 |
|---|---|---|
| F1 | 프리셋 정의를 고쳐도 이미 적용된 프레임이 무반응 | 값이 복사되어 연결이 끊어짐 |
| F2 | 프레임이 어떤 스타일에서 왔는지 알 수 없음 | 참조 미저장 → 값 역추적만 가능 |
| F3 | 저장 후 DB 색·스타일이 바뀌면 PDF가 달라짐 | pdf-gen이 PDF 시점에 DB에서 재로드 |

### 1.2 목표 상태 선언 (T1~T8)

- **T1 (임베드)**: 스타일 정의는 문서 데이터에 임베드된다 (`DocumentData.styles`). 색도 같다 (`DocumentData.colors`).
- **T2 (참조)**: 프레임은 스타일을 **이름으로 참조**한다 (`TextFrameData.styleName`). 적용은 참조 기록이며 값 복사가 아니다. 식별자는 uid가 아니라 **이름**이다.
- **T3 (오버라이드)**: 참조된 상태에서 속성을 직접 변경하면 그 값은 **로컬 오버라이드**로 기록되고 참조는 유지된다 ("+" 표시).
- **T4 (우선순위)**: **오버라이드 > 스타일 정의 > 문서/페이지 상속**.
- **T5 (정의 전파)**: 정의 변경(재주입)은 **오버라이드되지 않은 속성에만** 반영된다.
- **T6 (시점 고정)**: 저장 시점의 스타일·색이 문서에 스냅샷되고, PDF는 그 스냅샷만 소비한다.
- **T7 (무손상)**: 스타일 필드가 없는 기존 문서는 렌더·직렬화가 **한 바이트도 변하지 않는다**.
- **T8 (소유권)**: 편집 세션 중 스타일·색의 소유자는 호스트(DB)다. 로드 시 host-wins 재주입. 정의 편집은 어드민(DB)에서만.

### 1.3 범위 밖

| 항목 | 이유 |
|---|---|
| 문서 안에서 스타일 정의 편집 | 정의는 어드민(DB) 소유 (T8) |
| uid 기반 참조 | 이름 매칭이 import 요구사항 (T2) |
| 폰트 임베드 / 이미지 시점 고정 | 폰트는 실제 파일 필요, 이미지는 기존 인라인 유지 |
| `basedOn` 호스트 편성 UI | 엔진 타입·해석만 지원 |
| Clear Overrides / Redefine Style UI | Phase 2+ |
| 이름 변경(별칭) 추적 | 이름 불변 (§10.1) |

---

## 2. 개념·용어·기존 아키텍처

### 2.1 용어

| 용어 | 정의 |
|---|---|
| **스타일 정의** | `{ name, sort?, basedOn?, textStyle?, paragraphStyle? }` — 문서에 임베드되는 명명된 부분 스타일 |
| **스타일 참조** | `TextFrameData.styleName: string` — 프레임이 저장하는 이름 |
| **로컬 오버라이드** | 프레임의 `textStyle`/`paragraphStyle` 직접 지정 필드. 스타일 위에 덮어쓴다 |
| **해석(resolution)** | 상속 → 스타일 정의 → 오버라이드를 병합해 유효 스타일을 산출하는 순수 계산 |
| **재주입** | 호스트가 DB의 현재 스타일·색을 문서 데이터에 기록하는 동작 |
| **스냅샷** | 저장 시점의 `DocumentData.styles`/`colors`. PDF가 소비하는 유일한 소스 |

### 2.2 소유권·시점 모델

| 단계 | 스타일·색의 소유자 | 문서의 상태 |
|---|---|---|
| 편집 시작(로드) | **호스트(DB)** — host-wins 재주입 | 문서에 현재 DB 값 기록 |
| 편집 중 | 호스트(정의) + 문서(참조·오버라이드) | 정의는 세션 중 불변(명시적 실시간 갱신 제외) |
| 저장 | **문서(스냅샷)** | 직렬화에 styles·colors 포함 |
| PDF 생성 | **문서(스냅샷)** — DB 의존 없음 | `pageData.styles`/`colors`만 소비 |

### 2.3 기존 아키텍처 요약

1. **엔진-우선 원칙**: `PageEngine` → `FrameEngine` → `TextFrameEngine`이 레이아웃 계산의 단일 소스.
2. **상속 체인**: `FrameEngine._buildInheritStyle`이 문서 기본 스타일 + 부모 기하를 병합해 `InheritStyle`을 만든다.
3. **프레임 직접 지정**: `_buildTextFrameEngine`이 `inheritStyle`(문서 체인) + `textStyle`/`paragraphStyle`(프레임 직접 지정)을 주입한다. **명명 스타일 레이어는 이 두 층 사이**에 fold된다.
4. **byte-identity**: `crossPage`·`lockups`·`visible`·`rotation`의 omit-when-* 선례를 따른다.
5. **검증 스크립트**: `scripts/verify-*.mjs` — 모든 행동 변경은 대응 스크립트로 입증.
6. **pdf-gen DOM-free**: `extract-post-data.ts`는 `PageEngine`만으로 `printPostData`를 추출한다. **해석은 반드시 엔진 계층**.
7. **런맵 규율**: 런맵 변이는 편집 계층, 엔진은 정규화된 값만 소비. `styleName`은 프레임 속성이라 런맵과 무관.
8. **문서 조립**: `applyRoleToDocumentData(ensureIdsDeep(initialPageData), role)` — 최상위 필드 보존 필수.

---

## 3. 데이터 모델

### 3.1 신규 타입 — `src/types/style/named-style.type.ts`

```ts
export type NamedStyleType = 'paragraph' | 'character';

export type NamedStyleDefinition = {
  name: string;
  /** 스타일 구분 (`undefined`는 `'paragraph'`로 간주, 하위 호환) */
  type?: NamedStyleType;
  sort?: number;
  basedOn?: string;
  /** 다음 단락 스타일 이름 (문단 스타일 전용, `type !== 'character'`). omit-when-undefined. `basedOn`과 달리 순환 참조(예: `질문` ↔ `답변`)가 유효한 실무 패턴. */
  nextStyle?: string;
  textStyle?: Partial<TextStyle>;
  /** `'character'` 스타일에서는 해석 시 무시된다 */
  paragraphStyle?: Partial<ParagraphStyle>;
};

export type NamedStyles = NamedStyleDefinition[];
```

`textStyle`/`paragraphStyle`는 부분 정의 — 정의된 필드만 상속 체인 위에 덮어쓴다. `(type ?? 'paragraph', name)` 복합 키로 격리되므로 동명의 문단 스타일과 문자 스타일이 문서에 공존할 수 있다.

### 3.2 `DocumentData` 확장 — `src/types/layout/document.type.ts`

- `styles?: NamedStyles` — omit-when-empty.
- `colors?: CMYKColorSet` — omit-when-empty (기존 0-255 형식 재사용).

정규화 규칙 (`normalizeDocumentData`):
1. `styles` undefined/빈 배열 → 키 소거.
2. `colors` undefined/빈 객체 → 키 소거.
3. `styles` 내 `name` 중복 → 첫 등장만 유지 + `console.warn`.
4. 레거시 래핑 시 `styles`/`colors`는 최상위 그대로 통과(페이지로 복사 안 함).
5. `normalizeNamedStyles`: `nextStyle` 존재 시 `trim()` 후 빈 문자열이면 키 제거(`type === 'character'`인 경우에도 `nextStyle` 제거).

### 3.3 `TextFrameData` 확장 — `src/types/layout/text-frame.type.ts`

- `styleName?: string` — omit-when-undefined (`[스타일없음]` 시 소거). 값 복사가 아니라 참조만 저장.

### 3.4 byte-identity

- 스타일 필드 없는 기존 문서의 직렬화는 구현 전과 byte 동일.
- `styleName` 주입→소거는 소거 전과 byte 동일.
- `styles: []`/`colors: {}`는 저장 시 키 방출 없음.

### 3.5 색은 "데이터", 스타일은 "해석 엔진" (의도적 비대칭)

| | `DocumentData.colors` | `DocumentData.styles` |
|---|---|---|
| 역할 | 스냅샷 **데이터** | 해석 **소스** (fontSize가 줄바꿈을 바꾼다) |
| 소비 | pdf-gen이 컬러셋에 주입 | 엔진이 문서 데이터에서 직접 해석 |
| 이유 | 색은 페인트 전용이라 레지스트리 경로 재사용 | 스타일은 폭·캐시 해시·printPostData 전 파이프라인에 스며듦 |

### 3.6 적용 대상 제약

- **문서 모드 전용**: standalone `<x-layout-page>`는 `DocumentData`가 없으므로 미지원.
- **`TextFrameData`만**: 레거시 `TextData`(type `'text'`)는 미지원. 표 셀 내부 textFrame은 동일하게 참조 가능.

---

## 4. 해석 파이프라인 (엔진 계약)

### 4.1 단일 해석 함수 — `src/engine/style-resolver.ts` (DOM-free)

```ts
export const resolveNamedStyle = (
  styleName: string,
  styles: readonly NamedStyleDefinition[] | undefined,
  targetType: NamedStyleType = 'paragraph',
): { textStyle: Partial<TextStyle>; paragraphStyle: Partial<ParagraphStyle> } | null;
```

- `(targetType, name)` 기준으로 `basedOn` 체인을 부모 → 자식 순서로 펼쳐 필드 단위 병합(정의된 필드만). `'character'` 스타일에서는 `paragraphStyle`을 무시한다.
- 순환·자기참조·dangling basedOn은 체인 종료 + `console.warn`, 크래치 금지. 깊이 상한 32.

### 4.2 유효 스타일 해석 순서 (7층 우선순위)

```
0a. doc styleName             — DocumentData.styleName ('paragraph')
0b. doc 직접 지정             — DocumentData.textStyle / paragraphStyle
0c. page styleName            — PageData.styleName ('paragraph')
0d. page 직접 지정            — PageData.textStyle / paragraphStyle
1. inheritStyle               — 0a~0d 병합 결과 (문서/페이지 상속)
2. frame styleName           — TextFrameData.styleName ('paragraph')
3. frame 직접 지정           — TextFrameData.textStyle / paragraphStyle
4. block styleName           — TextFrameData.paragraphs[b].styleName ('paragraph')
5. block 직접 지정           — TextFrameData.paragraphs[b].paragraphStyle
6. run characterStyleName    — TextInlineData.characterStyleName ('character', textStyle만)
7. run 직접 지정             — TextInlineData.style (인라인 TextStyle 오버라이드)
```

### 4.3 `basedOn` 계약

- 부모 → 자식 순서 병합, 자식의 정의된 필드가 부모를 이긴다.
- 순환·자기참조·부모 없음: 체인 종료 + `console.warn`, 크래치 금지.
- 깊이 상한 32.

### 4.4 dangling 참조

- 정의 레이어를 건너뛰고 상속값 + 로컬 오버라이드로 렌더(화면·PDF 동일).
- 콤보는 저장된 이름을 경고 표시와 함께 그대로 표시(D′). `[스타일없음]`으로 강제 치환 금지.

### 4.5 fold 단일 소스 (`foldNamedStyle`)

`src/engine/style-resolver.ts`의 `foldNamedStyle(inheritStyle, styleName, styles)`가 유일한 fold 지점. TextFrameEngine 자체는 무변경이 원칙(기존 병합이 오버라이드 역할).

fold는 **모든** inheritStyle 생성/갱신 경로에서 적용된다 — 하나라도 빠지면 오버레이·걸침·DOM 재렌더 시 스타일이 증발한다:

| 경로 | 위치 |
|---|---|
| 일반 프레임 빌드 | `FrameEngine._buildTextFrameEngine` |
| 걸침 텍스트 동기화 | `FrameEngine._syncTextFrameForSpan` |
| 걸침 foreign 오버레이 적용 | `FrameEngine.applySpanForeignOverlays` |
| 걸침 foreign 오버레이 소거 | `FrameEngine.clearSpanForeignOverlays` |
| 오버레이 문맥 갱신 | `PageEngine.refreshTextFrameOverlay` |
| DOM 표시 재동기화 | `LayoutTextFrameElement._layoutStructure` |

### 4.6 캐시·무효화 계약

1. `structureUnchanged`는 `inheritStyleFieldsEqual`(필드 전체 비교)을 쓴다 — `styleName`뿐 아니라 **fontSize/color/fontFamily/fontWeight/textAlign 등 비-메트릭 변화도 감지**한다. 빠뜨리면 스타일 정의 변경이 재계산을 건너뛴다.
2. `updateOverlayContext`는 metricsChanged 시 `_initLayoutMetrics()` + `resetIncrementalState()` — `_columnContents`를 비운 뒤 `_layoutCache`까지 무효화해야 텍스트가 증발하지 않는다.
3. `_computeLayoutInputHash`/`_computePrefixHash`는 effective 스타일을 소비하므로 fold된 inheritStyle이 해시에 자동 반영된다.
4. `printPostData`(pdf-gen 포함)는 유효 스타일 소비이므로 자동 반영된다.

### 4.7 DOM-free 요구

`style-resolver.ts`는 순수 함수만 포함(DOM·window 참조 금지). `verify-engine-node.mjs`가 통과해야 한다.

---

## 5. 편집 도메인 (layout-element/src/edit)

### 5.1 `EditManager.applyStyleName(name: string | null): boolean`

- 선택(또는 포커스)된 textFrame의 명명 스타일 참조를 기록/소거한다. 값 복사 금지.
- `null` → 참조 소거(`[스타일없음]`).
- 표적 규칙(`applyTextStyle`과 동일): 포커스 → 포커스 프레임, 다중 선택 → 전부, 대상 없음 → `false`.

### 5.2 이벤트·undo

- `framePropertyChange { property: 'styleName' }` 발화 (호스트 undo 스냅샷 계약). 상세: `docs/EDITING_EVENTS.md` §9.1.
- 프레임 속성이므로 런맵·커서·선택과 무관하다.

### 5.3 요소 프로퍼티·round-trip

- `LayoutTextFrameElement.styleName` getter/setter — `textStyle` setter 규율(dirty + 지연 렌더링).
- `_rawData()`가 `styleName`을 포함해 round-trip. HTML attribute 미노출.

---

## 6. 편집 UI (packages/layout-editor)

### 6.1 스타일 콤보박스 상태 모델 (4상태)

| 상태 | 조건 | 표시 |
|---|---|---|
| A 비활성 | textFrame 선택 없음 | disabled |
| B 참조 없음 | 선택 전원 `styleName` undefined | `[스타일없음]` |
| C 참조 | 선택 전원 동일 `styleName` | `이름`(오버라이드 시 `이름+`) |
| D 혼합 | 서로 다른 `styleName` 혼재 | 공백 placeholder |
| D′ dangling | 참조 이름이 레지스트리에 없음 | 저장된 이름 + 경고 표시(치환 금지) |

- 옵션 소스는 **`documentData.styles`** (단일 소스). `sort`→`name` 오름차순.
- `[스타일없음]` 선택 → `applyStyleName(null)` → 키 소거.

### 6.2 표시 원칙 — "해석값 표시, 참조 저장"

- 속성 입력란은 **유효(effective) 값**을 표시한다. 표시를 위해 값을 프레임에 기록하지 않는다.

### 6.3 적용 경로

- 값 복사(`onTextStyleChange(preset.textStyle)`)를 삭제하고 `onStyleNameChange(name | null)`(참조 기록)로 교체.
- `matchesPresetStyle`/`activePreset` 값 역추적 삭제(부활 금지).

### 6.4 "+"(오버라이드) 판정

- `styleName != undefined` && (주입 `textStyle`/`paragraphStyle` 필드 존재). 필드 존재 기준 단순 판정.

### 6.5 선택 상태 훅

- `selectionStyleName`/`selectionStyleNameMixed`/`selectionStyleNameOverride` — `recomputeSelectionStyleName`/`recomputeStyleName`으로 계산.
- `mergeParagraphStyle`은 엔진의 `model.effectiveParagraphStyle`(fold 반영값)을 소비한다.

### 6.6 이름 매칭 정규화 (§7.5 공용 계약)

- `normalizeStyleNameForMatch`(trim + 라틴 case-fold, NFKC 없음) / `styleNamesEqual` — 콤보·import 공용. 콤보 `value`는 정규화 매칭으로 옵션의 실제 value로 매핑한다.

---

## 7. 호스트·pdf-gen

호스트 재주입(host-wins)·어드민 이름 편집 경고·편집 중 실시간 반영(focus/visibilitychange)은 `apps/cts/layout/ARCHITECTURE.md` "명명 스타일" 참조. pdf-gen 색 우선순위는 `apps/pdf-gen/docs/press-pdf-generation.md` 참조.

핵심 계약:
- **호스트 재주입**: `applyStyleResources(pageData, styles, colors)` — 로드 시 1회(host-wins 전면 교체). `ensureIdsDeep`/`applyRoleToDocumentData`가 최상위 `styles`/`colors`를 보존.
- **편집 중 실시간 반영**: `LayoutDocumentElement.updateStyleResources` + `LayoutEditorHandle.updateStyleResources` + 호스트 focus/visibilitychange 감지 — 전체 재주입이 아니라 `styles`/`colors`만 교체해 undo/redo·포커스·커서를 보존.
- **pdf-gen**: `pageData.colors ?? input.colorSet ?? loadColors` (색 우선). 스타일 로더 금지.

---

## 8. 라이프사이클 시나리오

```
[로드]  지면 JSON fetch → 레거시 매핑 → applyStyleResources(styles, colors)   ← host-wins 재주입
        → <LayoutEditor initialPageData> → ensureIdsDeep/applyRole (필드 보존)
        → 엔진 data → 해석(상속 → named → 오버라이드) → 렌더
[편집]  스타일 콤보 선택 → applyStyleName(이름) → styleName 기록 (값 기록 없음)
        속성 직접 변경 → applyTextStyle → textStyle/paragraphStyle = 오버라이드 (+)
[저장]  문서 직렬화 — styles/colors 스냅샷 포함 (재주입 없음)
[PDF]   pageData.colors ?? 폴백 → 엔진 해석(pageData.styles) → printPostData → PDF
```

---

## 9. 이름 규칙·import·향후 확장

### 9.1 이름 불변 원칙

스타일 이름은 참조 토큰이므로 **불변**. 이름 변경은 사실상 "새 스타일 + 기존 삭제"다 — 참조 문서는 dangling 폴백 후 재적용 필요. 어드민 UI는 경고 표시.

### 9.2 (선택 확장) 별칭 추적

`TextStylePresetInfo.previousNames` + `NamedStyleDefinition.previousNames?`로 확장 가능(Phase 1 범위 밖).

### 9.3 외부 워드프로세서 import 계약 (미구현)

import 어댑터(호스트 소유)는 §6.6 정규화로 매칭. 실패 시 문서에 새 정의를 생성해 임베드. 엔진은 import를 모른다.

### 9.4 향후 (Phase 2+)

Clear Overrides / Redefine Style, TOC·Preflight·Data Merge.

---

## 9A. 문자 스타일(`characterStyleName`) · 문단 블록(`paragraphs[]`) · 문단 기하 5필드

### 9A.1 레지스트리 타입 격리 및 7층 해석 우선순위

- **복합 키 격리**: `NamedStyleDefinition.type?: 'paragraph' | 'character'` (`undefined === 'paragraph'`). `normalizeNamedStyles`와 `resolveNamedStyle(name, styles, targetType)`은 `(type ?? 'paragraph', name)` 복합 키로 격리해 동명 문단 스타일과 문자 스타일이 공존하며, `basedOn`도 동일 타입 내에서만 해석한다.
- **문자 스타일 제약**: `type === 'character'` 정의의 `paragraphStyle`은 런에 적용 불가(엔진은 무시, DTO/API는 거부).
- **7층 해석 계층**:
  - **문단 속성 (`ParagraphStyle`, 블록 `b`)**: `① inheritStyle` → `② 프레임 styleName` → `③ 프레임 paragraphStyle` → `④ 블록 paragraphs[b].styleName` → `⑤ 블록 paragraphs[b].paragraphStyle` (`verticalAlign`은 프레임 전용이므로 3층까지만 소비).
  - **글자 속성 (`TextStyle`, 블록 `b` 내 런 `r`)**: `① inheritStyle` → `② 프레임 styleName.textStyle` → `③ 프레임 textStyle` → `④ 블록 paragraphs[b].styleName.textStyle` → `⑤ 블록 paragraphs[b].textStyle` → `⑥ 런 r.characterStyleName.textStyle` → `⑦ 런 r.textInlineStyle`.

### 9A.2 문단 블록(`ParagraphBlockStyle[]`) 및 스레딩 계약

- `TextFrameData.paragraphs?: ParagraphBlockStyle[]` / `StoryData.paragraphs?: ParagraphBlockStyle[]` (`{ styleName?, paragraphStyle?, textStyle? }`). `normalizeParagraphBlocks`가 빈 필드를 제거하고 후행 `{}`를 정리하며, 비어 있으면 키 자체를 생략한다(`omit-when-empty`).
- **단일 블록 프레임 정규화**: `\n`이 없는 단일 블록 프레임(`totalBlocks === 1`)에서 `paragraphs` 미사용 시에는 `TextFrameData` 루트에 기록한다.
- **블록 편집 연속성**: `spliceParagraphBlocks`가 `Enter` 분할 시 앞 블록 스타일을 복제 계승하고, `\n` 삭제 병합 시 앞 블록(`startBlock`) 스타일을 유지한다.
- **런 병합·언랩 금지**: `characterStyleName`이 다른 인접 런은 병합하지 않으며, `characterStyleName`이 있는 런은 해석 결과가 블록 기본과 같아도 `normalizeRunMap`이 언랩하지 않는다.
- **스레딩 보존**: `StoryData.paragraphs`가 체인 전 프레임에 feed-forward되며, `_writebackThreadStory`가 정규화해 역기록한다.

### 9A.3 `ParagraphStyle` 여백·들여쓰기 5필드 (기본값 `0`, 레거시 `indent` 제거)

- `spaceBefore`(문단 앞 간격), `spaceAfter`(문단 뒤 간격), `leftIndent`(좌측 들여쓰기), `rightIndent`(우측 들여쓰기), `firstLineIndent`(첫 줄 들여쓰기/내어쓰기, 음수 허용) — 모두 **mm 단위, 기본값 `0`** (`DEFAULT_SPACE_BEFORE`, `DEFAULT_SPACE_AFTER`, `DEFAULT_LEFT_INDENT`, `DEFAULT_RIGHT_INDENT`, `DEFAULT_FIRST_LINE_INDENT`, 직렬화 `omit-when-undefined`).
- 기존 비율 기반 레거시 `ParagraphStyle.indent` 및 `DEFAULT_INDENT`는 영구 제거되었다.
- **기하 산식**:
  - 첫 줄 좌측 인셋: `Math.max(0, leftIndent + firstLineIndent)`, 후속 줄 좌측 인셋: `leftIndent`, 우측 가용 끝: `lineWidthMm - rightIndent`.
  - `spaceBefore`: 블록 첫 줄(`firstOfBlock`) 위에 추가하되, 컬럼 최상단 첫 줄(`columnContent.length === 0`)에서는 생략한다.
  - `spaceAfter`: 블록 마지막 줄(`endOfBlock && !clampTruncated`) 아래에 추가한다.
  - 줄 Y 좌표 9개 소비처(`_getCumulativeLineTop`, `_computeAlignOffsetMm`, `getCharRect`, `getCompositionMarkerRects`, `_getOffsetFromPointStrict`/`Nearest`, `getSelectionRects`, `_cursorLineWalk`, `buildTextFramePrintPostData`, `buildTextFrameDrawList`)가 `sb + lineH + sa` 규약을 공유한다.

### 9A.4 편집 상태별 라우팅

- **포커스 + 커서만 있음**: 문단 스타일(`applyStyleName`) · 문단 속성(`paragraphPatch`) · 리본/팝오버 글자 속성(`textPatch`)은 커서 소속 `\n` 블록 1개에만 적용. 단축키는 `pendingNextStyle`에 적용. `applyCharacterStyleName`은 no-op(`false`).
- **포커스 + 선택 영역 있음**: 문단 스타일·문단 속성은 선택이 걸친 `startBlock..endBlock`에 적용. 글자 속성·`applyCharacterStyleName`은 선택 범위 `[start, end)` 인라인 런에만 적용.
- **레이아웃 선택 모드(포커스 없음)**: 선택된 텍스트 프레임 전체에 일괄 적용하고 블록 오버라이드를 정리한다.
- **편집기 UI (`layout-editor`)**: 리본 `문단` 그룹은 좌측 스택에 `firstLineIndent`(위) · `spaceRatio`(아래), 우측 스택에 `spaceBefore`/`leftIndent` · `spaceAfter`/`rightIndent` 2×2로 배치하며, 5개 항목 모두 기본값 `0` 및 전용 SVG 아이콘(`FirstLineIndentIcon`, `SpaceBeforeIcon`, `SpaceAfterIcon`, `LeftIndentIcon`, `RightIndentIcon`)을 사용한다.

---

## 9B. 다음 스타일(`nextStyle`) — InDesign Next Style 대응

> 구 `docs/INDESIGN_LISTS_AND_NEXT_STYLE_DESIGN.md`(nextStyle 파트)는 구현·검증 완료 후 이 섹션과 `EDITING_TEXT.md` §15.4·§15.5로 흡수·제거되었다.

- **의미**: `NamedStyleDefinition.nextStyle`(문단 스타일 전용, `type !== 'character'`)이 지정되면, 해당 스타일이 적용된 단락의 **끝에서** Enter 시 새 단락에 `nextStyle`이 자동 적용된다(예: `"제목 1"` → Enter → `"본문"`, `"질문"` ↔ `"답변"` 교대).
- **`basedOn`과의 차이**: `nextStyle`은 **순환 참조가 유효**한 실무 패턴이다(`질문` ↔ `답변`). 따라서 `basedOn` 순환 제한(`wouldCreateBasedOnCycle`)을 걸지 않는다.
- **편집기 동작**: 단락 끝 Enter 3분기·프레임 수준 `styleName` 승격·`spliceParagraphBlocks` `nextStyleName` 확장·`applyStyleNameThenNext` 체인 적용은 `EDITING_TEXT.md` §15.4·§15.5가 소유한다.
- **편집 UI(`NamedStyleDialog`)**: 문단 스타일 탭에서 `기반 스타일(basedOn)` 아래 `다음 스타일(nextStyle)` Select — 옵션 `[동일 스타일 유지]`(`NO_NEXT_STYLE = '__same__'`) + 동일 타입 스타일 목록(자기 자신 선택 가능, `undefined`와 동일 의미). 이름 변경 시 `s.nextStyle === selectedName`이면 새 이름으로 연쇄 갱신, 삭제 시 삭제 스타일을 가리키던 `nextStyle`을 `undefined`로 정리. `namedStylesEqual`에 `x.nextStyle !== y.nextStyle` 비교 추가(dirty 감지).
- **Preflight**: `ref-dangling-style` 규칙에 `style.type !== 'character' && style.nextStyle`이 유효 문단 스타일이 아니면 `ref-dangling-style:nextStyle:doc:${style.name}` 이슈 방출(순환 검사는 의도적으로 하지 않음).

---

## 10. 구현 파일 매핑

### packages/layout-element

| 파일 | 변경 |
|---|---|
| `src/types/style/named-style.type.ts` | NamedStyleDefinition/NamedStyles |
| `src/types/layout/document.type.ts` | `styles`/`colors` + 정규화 |
| `src/types/layout/text-frame.type.ts` | `styleName` |
| `src/engine/style-resolver.ts` | `resolveNamedStyle`/`foldNamedStyle`/`inheritStyleFieldsEqual` |
| `src/engine/frame-engine.ts` | fold + `structureUnchanged` |
| `src/engine/document-engine.ts`/`page-engine.ts` | 레지스트리 전파 + `adoptPageEngines` 게이트 |
| `src/components/layout/text-frame.element.ts` | `styleName` setter + `refreshStyleResources` |
| `src/components/layout/document.element.ts` | styles/colors 보존 + `updateStyleResources` |
| `src/edit/edit-manager.ts` | `applyStyleName` |
| `scripts/verify-named-style.mjs`/`-browser.mjs` | 검증 |

### packages/layout-editor

`applyStyleResources`·`recomputeSelectionStyleName`·`styleNamesEqual`(util), 콤보 4상태·D′(ribbon), `selectionStyleName`(hook), `LayoutEditorHandle.updateStyleResources`(layout-editor).

### apps/cts/layout · apps/pdf-gen

호스트: `injectHostStyleResources`(로드·개판) + focus/visibilitychange 실시간 재주입 + 어드민 이름 경고. pdf-gen: 색 우선순위 1줄.

---

## 11. 수용 기준 (검증 에이전트용)

| # | 시나리오 (목표) | 절차 | 기대 | 측정 |
|---|---|---|---|---|
| S1 | 기존 문서 무손상 (T7) | 스타일 필드 없는 문서 로드→렌더→직렬화 | byte 동일 | snapshot 대조 + 기존 verify 전량 |
| S2 | 참조 적용 (T2) | 콤보에서 스타일 선택 | `styleName`만 기록, 값 복사 없음 | `document.data` 검사 |
| S3 | 정의 전파 (T1·T5·T8) | 어드민 fontSize 변경 → 재로드 | 참조 프레임 전부 새 값 | 렌더/printPostData 대조 |
| S4 | 오버라이드 우선 (T3·T4·T5) | 스타일 + 속성 직접 변경 → 정의 변경 → 재로드 | 오버라이드 유지, 나머지 정의 따름 | 데이터 + 렌더 대조 |
| S5 | 시점 고정 (T6) | 저장 → DB 변경 → PDF | 저장 시점 크기·색 | pdf-gen 통합 테스트 |
| S6 | 색 레거시 폴백 (T7) | `colors` 없는 문서 PDF | DB 색으로 정상 생성 | pdf-gen 기존 테스트 |
| S7 | [스타일없음]·undo | 선택 → 소거 → undo → redo | 소거 시 키 소거, undo 왕복 무결 | 직렬화 대조 + undo |
| S8 | dangling (T4) | 미등록 `styleName` 주입 | 상속값 렌더, 콤보 경고(원 이름) | verify + 수동 관찰 |
| S9 | round-trip (T7·T8) | 주입→저장→재로드→재주입→저장 | byte 동일 | byte 대조 |
| S10 | 혼합·4상태 (T3) | 다른 `styleName` 2개 다중 선택 | 콤보 공백, 단일 선택 시 각 이름 | 수동 관찰 |

---

## 12. DO NOT (금지 목록)

1. **값 flatten 금지** — 표시를 위해 프리셋 값을 `textStyle`/`paragraphStyle`에 기록하지 않는다 (T2).
2. **값 역추적 부활 금지** — `matchesPresetStyle`류 로직 재도입 금지.
3. **문서 내 정의 편집 금지** — `DocumentData.styles` 정의를 수정하는 API·UI 금지 (T8).
4. **pdf-gen에 스타일 로더 금지** — DB/API에서 스타일 읽는 경로 추가 금지 (T6).
5. **byte-identity 위반 금지** — omit 규칙을 어기는 직렬화 금지 (S1).
6. **DOM 해석 금지** — `style-resolver.ts`는 DOM-free, pdf-gen과 해석 공유.
7. **런맵 혼동 금지** — `styleName`은 프레임 속성, 런맵 경로를 건드리지 않는다.
8. **저장 시 재주입 금지** — 재주입은 로드 시(또는 명시적 실시간 갱신). 저장 직전 재주입 금지 (T6).
9. **`input.colorSet` > 문서 색 금지** — 시점 고정이 배치 재사용 편의보다 우선.
10. **검증 없는 행동 변경 금지** — `structureUnchanged`·해시 입력 변경은 verify 스크립트와 함께.

---

## 부록 A. 결정 이력

| 결정 | 내용 |
|---|---|
| 식별자 | uid가 아니라 **스타일 이름** 매칭 (import 대비) |
| 저장 위치 | 문서 임베드 (`DocumentData.styles`) — pdf-gen 분리 때문 |
| 색 | 스타일과 같이 문서 임베드. 폰트는 현행 유지 |
| 재주입 | 호스트 재주입 원칙 (host-wins 전면 교체, 로드 시 1회 + 실시간 갱신 예외) |
| 편집기 UX | 스타일 ≠ 속성 분리, `[스타일없음]`, 속성 변경 = 오버라이드(+), 혼합 공백 |
| 정의 편집 | 어드민(DB) 소유 — 편집기는 참조·오버라이드만 |
