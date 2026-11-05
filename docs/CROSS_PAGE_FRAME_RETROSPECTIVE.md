# CROSS_PAGE_FRAME_RETROSPECTIVE — 재설계 대비 회고

> **배경**: 2026-11-05 세션에서 "스프레드 다중 면 걸침 프레임"을 v2(복합 단) → v3(Model B 연속 스팬)로 구현 시도했으나, "될 때도 있고 안 될 때도 있고, 되는 경우도 엉망"이라는 결과로 **구현 전체를 롤백**했다. v2 설계 문서(`CROSS_PAGE_FRAME.md`, rev 2)만 커밋되어 있다.
> 이 문서는 **재설계 시 같은 함정을 반복하지 않기 위한** 실전 회고다. 구현 코드가 아니라 "왜 실패했는가 / 무엇을 조심할 것인가"의 기록이다.

---

## 0. 결론 요약 (한 줄)

**"단일 모델 + 문서 레이아웃 트리거 + 원본/투영 시각 일치 + 실제 사용자 경로 검증"** 이 4가지를 처음부터 지키지 않으면, 이 기능은 반드시 "간헐적/엉망"이 된다.

---

## 1. 아키텍처/모델 결정 — 가장 중요

### 1.1 이원화(v2/v3 하이브리드) 금지
이번에 가장 큰 실패 원인. `정적 텍스트 = v2(복합 단)`, `이미지/표/absolute = v3(연속 스팬)`로 나눈 순간:
- 콘텐츠 타입/모드에 따라 동작이 달라져 **"될 때도 있고 안 될 때도"** 발생.
- 테스트/검증이 두 모델로 이중화되어 회귀 파악이 불가능.
- 같은 프레임이라도 삽입 경로/모드에 따라 다른 엔진 경로를 타 **버그 위치가 매번 달라짐**.

**재설계: 하나의 모델로 통일.** 하이브리드/플래그 격리는 최후의 수단.

### 1.2 스코프를 표로 먼저 확정
v2 설계 §3.2는 `absolute / image / table / 중첩`을 **명시적으로 제외**했지만, 사용자 요구는 "모든 프레임(텍스트/이미지/표) + 정적/상대"였다. 설계와 요구가 어긋난 채 구현을 시작해 중간에 모델을 갈아엎었다.

재설계 전 아래 표를 **빈칸 없이** 확정할 것:

| 콘텐츠 \ position | static | absolute | 비고 |
| --- | --- | --- | --- |
| 텍스트 | ? | ? | 줄바꿈/컬럼 모델 |
| 이미지 | ? | ? | 폴드 클립 |
| 표 | ? | ? | 열 분할/클립 |
| 중첩 frame | ? | ? | |
| **인쇄** | ? | ? | 면별 크롭 방식 |

### 1.3 Model A vs Model B는 처음에 확정
- **Model A(복합 단, 페이지별 재레이아웃)**: 페이지별 폭 존중, 콘텐츠 타입별 분할 로직 필요.
- **Model B(연속 스팬, 1회 레이아웃 후 면별 클립/크롭)**: 콘텐츠 타입 무관 단일 메커니즘.

둘을 섞으면 §1.1의 참사가 재현된다. 한쪽을 골라 끝까지.

---

## 2. 엔진 트리거 함정 (이번 최대 삽질)

### 2.1 `appendChildData`는 문서 레이아웃을 돌리지 않는다
- `LayoutPageElement/FrameElement.appendChildData()` = **증분 경로**. 새 자식만 생성/렌더하며 **`DocumentEngine.layout()`을 호출하지 않는다**.
- crossPage 해석(`DocumentEngine._resolveCrossPageFrames`)과 투영 동기화(`DocumentElement._syncCrossPageProjections`)는 **오직 `DocumentElement.layout()` 안에서만** 실행된다.
- 즉 **삽입 직후 스팬이 절대 해석되지 않는다** (descriptor만 데이터에 존재, 원본 면만 그림).

### 2.2 앱의 데이터 동기화는 `ensureCommitted()`만 한다
- `apps/layout-ui`의 `readPageDataFlushed()`(=`readElementDataSafe`)는 `engine.ensureCommitted()` + textFrame flush + `element.data`만 수행하고 **`element.layout()`을 호출하지 않는다**.
- 따라서 앱의 `layoutAdd` → `scheduleDataSync` 경로로도 문서 레이아웃이 돌지 않는다.

**재설계 필수 규칙**
> crossPage 프레임을 **삽입/이동/속성변경한 직후 반드시 `documentElement.layout()`(또는 문서 레벨 재레이아웃)을 명시적으로 호출**한다. 엔진이 "스스로 해석할 것"이라고 가정하지 말 것.

### 2.3 엔진 데이터 vs DOM 타이밍
- `extractData`/`printPostData`는 dirty 시 throw. `ensureCommitted()`로 커밋 후 읽어야 한다.
- 투영/DOM 반영은 `layout()` 이후에만 정합.

---

## 3. 화면 렌더 함정

### 3.1 빈 프레임은 원본엔 보이고 투영엔 안 보인다
- 원본 `x-layout-frame`은 `:host([show-placeholder-borders]...)` CSS로 **점선 안내선(placeholder)** 을 그린다 → 빈(테두리/배경 없는) 프레임도 화면에 보인다.
- 투영 요소(`x-layout-cross-projection`)에는 이 규칙이 없어 **빈 프레임의 건넌 면 부분이 화면에서 사라진다**.
- 사용자 입장: "원본 페이지에만 그려진다"로 보임.

**재설계**: 투영이 원본 프레임의 **모든 시각**(테두리, 배경, placeholder 안내선, 콘텐츠)을 동일하게 재현해야 한다.

### 3.2 투영은 별도 요소 → 스타일을 "재현"해야 한다
- 프레임은 `:host` + shadow DOM. 투영은 다른 요소이므로 같은 스타일을 직접 재현해야 시각적으로 일치.
- 연속 스팬 투영: `:host { overflow: hidden }` + 콘텐츠 컨테이너 `left: -clipX` + 폭 `spanWidth`.

---

## 4. insert(그리기) 미리보기/드롭 함정

1. **미리보기 페이지 클램프**: `_updatePreview`가 `_getRootContainer()`(드래그 페이지)로 클램프 → 페이지 못 넘음. → **같은 행(row) 페이지 합집합 경계**로 클램프해야 cross가 보인다.
2. **그리드 스냅 클램프**: `_snapPreviewToGrid`가 드래그 페이지 컬럼으로 클램프 → cross 시 페이지에 가둠. → cross일 때 **좌=원본 그리드, 우=끝 그리드, 상하=라인**으로 스냅.
3. **가로 드래그 height=0**: `_finishInsert`의 `previewRect.height <= 1` 조기 종료. → cross 분기에서 **높이만 라인 스냅**(최소 1라인) 반드시.
4. **걸침 감지 필터**: `top 차 < 1px`, `r.left < rightX` 같은 엄격 필터는 실제 페이지 기하에서 끝 면을 놓친다. → **"좌표를 포함하는 페이지"(`x >= r.left && x <= r.right`) + 세로 겹침**으로 판정.
5. **드롭 후 스팬 미해석**: §2.1. 놓아도 문서 레이아웃을 안 돌리면 원본 면만 남는다.

---

## 5. 인쇄 함정

- **`PrintPostData`에는 `clip` 필드가 없다.** 이미지/표를 면 경계에서 자르는 메커니즘이 콘텐츠 타입마다 다르다:
  - **이미지**: `lib/image-to-pdf-snippet.ts`의 `imageToPdfSnippet`가 **스니펫(페이지) 경계로 이미 클립**한다. → rect = 면 클립, `data.x`를 클립 시작 기준으로 시프트.
  - **표**: `TableEngine.printPostData`는 단일 `'table'` 엔트리 → 전체 rect + **PDF 페이지 클립**에 의존.
  - **텍스트**: 글자 단위 절대 x 필터(`absXRangeMm`)로 크롭.
- 재설계 시 **인쇄 크롭을 단일 메커니즘으로 통일**할지, 타입별로 명시할지 먼저 결정.

---

## 6. 앱(layout-ui) 통합 함정

- `layout-ui`는 `layout-element`의 **dist**를 import한다 (`package.json exports.import` → `dist/layout-element-react.mjs`).
- 소스만 고치고 **dist 재빌드/서버 재시작을 안 하면 stale 번들**이 돈다 → "코드를 고쳤는데 로그도 없고 동작도 그대로"의 단골 원인.
- `<LayoutDocument ref={...} />`는 **uncontrolled**. `element.data = applied` 재주입 경로가 있다.
- `normalizeDocumentData`/`ensureIdsDeep`는 spread 기반이라 `crossPage`를 보존하지만, **재주입 후 문서 레이아웃이 스팬을 재해석하는지**를 반드시 확인.
- insert 후 앱은 `setToolbarMode` + `selectLayout` + `insertContextMenu.openForInsertedElement`를 호출한다(데이터를 재생성하진 않음).

---

## 7. 검증 전략 (이번에 부족했던 것)

1. **사용자 실제 경로로 테스트**: 픽스처가 `text-frame`(v2)만 검증했는데 사용자는 `frame`(빈, v3)을 썼다 → 완전히 다른 경로. **모든 콘텐츠 타입 × position × (그리기/이동)** 을 커버.
2. **descriptor 존재만 보지 말 것**: `crossPage`가 데이터에 있어도 엔진이 해석했는지(`crossPageSpan`/`crossPageGeometry`), 투영이 생성됐는지(`x-layout-cross-projection` 개수)까지 검증.
3. **Node로는 DOM 삽입/투영을 못 본다**: 브라우저(Playwright) 테스트 필요.
4. **초기부터 진단 로그**: insert finish / cross resolve / engine resolve / projection 생성 지점에 로그를 박아라. 원격 디버깅은 로그 없이는 사실상 불가능(이번에 여러 라운드 소모).

---

## 8. 변경 관리 / 롤백

- **설계 문서만 커밋하고 구현 전체를 미커밋**으로 두면 선택적 롤백이 불가능해진다. → **기능 단위 작은 커밋**(엔진/화면/인쇄/앱/테스트).
- 모델 전환은 **B(엔진 전환) + C(화면 투영) + D(인쇄) + 테스트 마이그레이션**을 한 번에. 반만 켜면 건넌 면이 빈 화면이 되어 v2보다 나쁘다.
- 기존 v2 테스트가 v2 계약(복합 단/세그먼트/폴드 홀)에 강결합 → 모델을 바꾸면 **테스트도 함께 재작성**해야 한다.

---

## 9. 재설계 체크리스트

- [ ] **단일 모델** 확정 (콘텐츠 × position × 인쇄를 한 표로).
- [ ] 삽입/이동/속성변경 직후 **문서 레이아웃(`documentElement.layout()`) 명시 호출**.
- [ ] 투영 요소가 원본 프레임의 **모든 시각**(테두리/배경/placeholder 안내선/콘텐츠)을 재현.
- [ ] insert 미리보기: **row 클램프 + 페이지별 스냅 + 높이 스냅**.
- [ ] 걸침 감지: **좌표 포함 페이지 + 세로 겹침**.
- [ ] 인쇄 크롭 메커니즘 **단일화 또는 타입별 명시**.
- [ ] **모든 콘텐츠 타입/모드** 브라우저 테스트 + 엔진 해석/투영 생성까지 검증.
- [ ] **작은 커밋 단위**로 진행(엔진/화면/인쇄/앱/테스트).
- [ ] 초기부터 **진단 로그** 삽입.

---

## 10. 이번에 실제로 확인된 코드 지식 (재설계 시 재조사 비용 절감)

| 항목 | 사실 |
| --- | --- |
| 문서 레이아웃 진입점 | `LayoutDocumentElement.layout()` → `_layoutStructure()` + `page.layout()` + `DocumentEngine.layout()` + `_syncCrossPageProjections()` |
| crossPage 해석 | `DocumentEngine.layout()` 내 `_resolveCrossPageFrames()` (증분 경로/앱 데이터 동기화에서는 호출 안 됨) |
| 증분 삽입 | `appendChildData()` — 문서 레이아웃 미호출 |
| 앱 데이터 읽기 | `apps/layout-ui/src/lib/read-page-data.ts`: `ensureCommitted()`만, `layout()` 없음 |
| 앱 문서 렌더 | `<LayoutDocument ref=... />` (uncontrolled), `initialPageData` 이펙트가 `element.data = applied` 재주입 |
| 빈 프레임 안내선 | `frame.element._applyStyle()`의 `:host([show-placeholder-borders])` 점선 outline |
| 투영 요소 | `x-layout-cross-projection` (파생·비저장·표시 전용) |
| 이미지 인쇄 크롭 | `lib/image-to-pdf-snippet.ts` — 스니펫 경계 클립 |
| 표 인쇄 | `TableEngine.printPostData` 단일 `'table'` 엔트리 + PDF 페이지 클립 |
| textFrame 인쇄 | `buildTextFramePrintPostDataScoped(..., xRangeMm)` / 글자 절대 x 크롭 |
| 저장소 구조 | `packages/layout-element`는 **submodule**(자체 git), `apps/layout-ui`·`apps/api`는 root repo |

---

## 11. 롤백된 작업 복구 방법 (참고)

이번 롤백분은 각 저장소의 stash에 보존되어 있다(폐기하지 않은 경우):

```
# packages/layout-element
git -C packages/layout-element stash list   # wip: multipage-spanning v2+v3 implementation
git -C packages/layout-element stash pop    # 복구

# publix root (layout-ui UI 변경)
git -C . stash list                          # wip: layout-ui multipage-spanning UI
git -C . stash pop                           # 복구
```

> 단, 이 stash는 "실패한 구현"이므로 그대로 복구하기보다 **참고용**으로만 보고, 새 설계로 다시 작성할 것.
