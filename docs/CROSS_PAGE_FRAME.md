# CROSS_PAGE_FRAME — 다중 면 걸침 프레임 설계 (rev 7 — 연속 공간 · 재구현 계약)

> **상태**: 설계 확정 · **R0 완료**(피처 플래그·descriptor 타입·dist 스탬프) · **R1 완료**(§5 기하 서비스·§6 해석기·§9 콘텐츠 무지·§7.1-② 해석/레지스트리·`extractData` 직렬화 가드·§8 DOM 렌더·§10 insert/resize/move·§10.5 속성 UI) · **R2 완료**(§11 양방향 대칭 쌍·토폴로지 캐시·`FrameEngineParent.foreignOverlays` 단일 게이트웨이·`TransientOverlay` zIndex/childEngines 보강·sticky 클린업) · **R4 엔진 완료**(§14 회전 쿼드 자동 걸침·D3 descriptor 소거 후 자동 전환·회전 소스 AABB 병진 오버랩·`renderZIndex` 자동 스팬 포함. R-6 인쇄 회전 배치는 R3 선행). **R3 완료**(§12 — `PageEngine.printPostData` 스팬 분리 + `DocumentEngine.crossPagePrintSnippets`(아이템·면별 Δx) + pdf-gen 렌더 경로: 소유 면 로컬 아이템을 대상 면 로컬로 평행이동·물리 페이지 경계 클립·3패스 재사용. 비걸침 byte-identical 유지. 서브-PDF embed 대신 동일 아이템 직접 그리기로 통일성 확보 — z 병합은 메인 패스 이후 append). **추가 완료**: G-1 무작위 코퍼스(2,000회/690 유효 스팬 케이스 — 방향 독립·커버리지·스냅≤1단·인코더 멱등, 절대 폭 클램프 결함 1건 적발·수정) · G-5 DOM `render()` 후 foreign overlay 유지 · G-6 제스처 중 `DocumentEngine.layout()` 0회/커밋 1회 계측. **추가 완료**: dist 재빌드+스탬프(57ca83b0) · pdf-gen 실문서 end-to-end 스팬 인쇄(텍스트+표, 2면) · pdf-gen 전체 38/38 · layout-ui `vite build` 성공 · A3(position:fixed 부재) 확인 · Node verify 전 스크립트 green + 브라우저 대표 회귀(dom-diff·visual·threading-browser·virtualization·remount-canvas·canvas-thread·hanging-punctuation-browser·ime·page-reorder) green. **G-7 실앱 부분 검증**(layout-ui 5173 · 지면 `63c66c48…` 4면): 실앱에서 다중 면 지면을 열고 플래그 ON 시 기존·신규(실 마우스 insert) 스팬이 해석되고, 관여 면 containment가 `style`, 비관여 면이 정상으로 유지되며, 유입 레지스트리 `[2,2,0,0]`, DOM 폭이 `spanWidth × 편집 줌`과 일치함을 확인(저장 없음 — version 12 유지). 이 과정에서 **실앱 결함 1건 적발·수정**: `page._applyStyle()`가 재레이아웃마다 contain을 무조건 `layout paint style`로 덮어써 `setSpanActive`의 early-return 때문에 소유 면 클립이 복원되지 않던 문제 → `_spanActive` 기반으로 단일 소스화. **실앱 G-2/G-7 추가 완료**: 프레임 속성 다이얼로그로 걸침 1/1 → 0 → 1/2 왕복(소거 시 absW 120.33·레지스트리 0 / 재생성 시 spanW 285.73·`[1,1]`) · A2(줌 = 공유 조상 div `matrix(0.46…)`, 페이지/프레임 개별 zoom 없음) · A4(contain 토글 전후 page/span rect 동일) · A5 `benchmark-browser` 실행(스팬 전용 비교는 G-6 제스처 0-layout·A4로 대체; 하네스 probe가 5173 layout-ui를 오선택하던 결함 수정) · 브라우저 verify 전량 green — 단 `verify-progressive-layout`의 `G. flush: 커서 좌표계 보장`은 baseline HEAD에서도 재현되는 기존 결함(미변경 경로). 실앱 검증은 저장/로드/인쇄 미리보기를 제외(데이터 변이 방지 — version 12 유지). **A6 완료**(브라우저 8항목: 스팬은 호스트 빨간 스트립 제거·마지막 컬럼 하단에만 표시·앞선 컬럼 무표시, 비걸침은 기존 호스트 스트립 유지, 오버플로 없는 스팬은 무표시, 런타임 에러 0). **저장/로드 검증 완료**(실앱 지면 `63c66c48…`): 무변경 저장(version 12→13) 후 재로드에서 page 수·치수, span descriptor(`2kfhsj1qip9v`: next/1/1), child column/gap 불변이고 직렬화 바이트 25,384 동일, 실앱 재로드에서 spanW 210.53·containment `style/style`·레지스트리 `[1,1,0,0]` 동일. 데이터 내용은 무변경(버전만 증가). **잔여**: 실앱 인쇄 미리보기 플로우, layout-ui 가상화 호스트 통합(별개 과제). **상세 작업·검증 이력·적발 결함(B-1~B-13)·계약 편차·검증 에이전트 보고 반영(C1~M7): §22.** 구현 중 소스 정합 교정 2건: (1) 페이지 그리드 좌표가 이미 패딩을 포함하므로 §6.2 static의 `G.paddingLeft + coords.x1` 이중 패딩을 제거, (2) absolute `relLeft`의 자체 패딩 규약(`frame.paddingLeft + left`)을 해석기·인코더에 반영. 본 문서는 **구현 계약**이다 — 아래 규칙을 그대로 기계적으로 따른다.
> **rev 7 배경 (2026-11-09)**: 사용자 요구 재확정 — *"프레임은 내부 요소에 걸침 여부를 알 수 없도록 공간을 제공하고, 내부 요소는 걸침이 아닌 프레임처럼 해당 공간에 맞아야 한다. 걸침프레임 내에 불필요한 분기가 있어서는 안 된다."* rev 6의 콘텐츠 무지(C-2)는 **파일 레벨**(TextFrameEngine 무수정)에서만 성립했고 **기하 레벨**에서는 실패했다 — 복합 단(composite)이 면 경계 거터(Fᵢ)를 단 간격에 주입해 (a) 최초 걸침 그리기에서 거터가 텍스트 단 사이의 큰 구멍으로 보이고 (b) 좌우 이동마다 소유/건넌 면의 단 폭 비중이 재계산되며 텍스트가 소유 면으로 쏠렸다. rev 7은 composite를 폐지하고 스팬 프레임의 내부 그리드를 **연속 균등 단**(총단수 N균등단 + 소유 면 gap 1개 값 균일 적용 — 비걸침 프레임과 동일한 `GridCalculatorEngine` 구성)로 전환한다. 렌더 사각형·관여 면·레지스트리·오버랩·인쇄 스니펫 기하는 불변이며 **내부 그리드만 교체**됐다. 인쇄는 면 물리 경계 클립을 유지하므로 거터 영역에 놓인 텍스트는 인쇄에서 해당 면에 출력되지 않는다(§12 명문화 — 편집기 화면이 연속 공간의 진실이다). 상세: §6.3(연속 단 규칙으로 대체), §9.1/§9.2(`_spanGridOptions` 단일 소스), §22.7(이력·B-29).
> **rev 6 배경 (2026-11-08)**: rev 5 계약을 다시 현행 소스와 대조하여, 문자 그대로 구현할 경우 **즉시 타입 붕괴·필터 전량 탈락·중첩 회귀**로 이어지는 6건을 적발·교정했다(§0.3: F-9~F-14). 핵심은 §11 오버랩 주입 계층 — rev 5가 전제한 `OverlayEngineItem` 인터페이스와 `_computeMovedTransformS` 메서드는 **코드베이스에 존재하지 않는다**. 교정은 새 타입 도입이 아니라 이미 존재하는 `TransientOverlay` 캐스팅 선례(`PageEngine.setTransientOverlays`)와 `FrameEngineParent.foreignOverlays` 선택 필드 1개로 수렴시켰다. §7.1 백본의 ①(=`page.layout()`) 위치 표기도 실제 실행 주체(`document.element.ts`)로 정정했다.
> **rev 5 배경 (2026-11-08)**: rev 4 계약에 대해 현행 코드베이스(`packages/layout-element`, `apps/pdf-gen`, `apps/layout-ui`) 전수 정합성 감사를 수행하여, 구현 시 즉시 결함으로 이어질 **8가지 기술적·논리적 모순**을 사전 발견·교정했다(§0.2). 또한 로컬 git 객체 DB에서 프루닝된 과거 롤백 커밋 SHA(`be6c54d` 등)에 의존하지 않고 본 문서 단독으로 구현 가능하도록 모든 수식·인터페이스를 자급자족(self-contained) 형태로 명문화했다.
> **rev 4 배경 (2026-11-07)**: 이 기능은 **두 번** 실패했다.
> 1차 — v2(복합 단)/v3(투영) 이원화 모델 → "될 때도 있고 안 될 때도" → 전면 롤백.
> 2차 — rev 3 설계 기반 P1~P9 구현(Option C) → 사용자 실사용 6개 증상 → 전면 롤백(커밋 `08ada8b`~`cb65a18` revert).
> 본 문서는 두 실패의 원인을 구조적으로 봉쇄하는 **6대 계약(§1)** 위에서 재설계한 최종 계약이다.
>
> **구현자 규칙**: 각 페이즈(§15) 완료 시 검증 커맨드를 통과시키고 **페이즈 단위로 커밋**한다. 계약 위반이 확인되면 구현을 중단하고 보고한다. (주의: 과거 롤백 커밋 SHA는 git에서 이미 정리되었으므로 `git show <SHA>`를 실행하지 말고 본 문서의 명세를 직접 구현한다.)
> **필수 선독**: `docs/EDITING_LAYOUT.md`(드래그/리사이즈), `docs/EDITING_INSERT.md`(insert), `docs/FRAME_ROTATION.md`(좌표계/회전), `docs/TEXT_ENGINE.md` §27(스레드 flush 계약)·§28(캔버스 렌더), `docs/PERFORMANCE.md`(캐시 키 규율).

---

## 0. 실패 분석 — rev 3가 죽은 이유 (재발 방지의 근거)

실사용 증상 → 코드 수준 근본 원인. **모두 실측**(revert된 diff 기준):

| # | 증상 (사용자 보고) | 근본 원인 (코드 실측) | 봉쇄 계약 |
|---|---|---|---|
| 1 | 드로잉 시 스냐 붕괴 | 프리뷰 스냅(`_snapCrossPreview`)과 생성(`_resolveCrossPageInsert`)이 **다른 좌표·다른 규칙**. absolute 프리뷰는 그리드 스냅, 커밋은 자유 mm — 구조적으로 프리뷰≠결과 | C-5 WYSIWYP |
| 2 | 그린 크기 ≠ 드래그 크기 | ① static/absolute 모두 `width = columnCount/editableWidth − left`로 **드래그 폭 무시·소유 면 풀폭 강제**(프리뷰는 드래그 영역 표시) ② `top`이 raw `startY` 사용 — **상방향 드래그 무정규화** ③ 끝점 1px 넘김 → `destWidth = max(1, …)` **1단 점프** | C-5 + C-1(정규화 1회) |
| 3 | 드래그 이동 붕괴 | `_resolveCrossPageDrop` 행 판정 `\|pageTop − frameTop\| < frameHeight/2` — **페이지 세로 중앙 프레임은 거의 항상 실패** → 일반 reparent 폴백 → `delete frameData.crossPage` **부작용 소거** | C-1(mm 판정) + §10.3(소거 정책) |
| 4 | 텍스트 안 채워짐 | `parentWidth` **3소스 분열**(엔진=`_baseAbsWidth` 선언 / DOM frame=`spanWidthMm` / text-frame 요소=자체 `absWidth`) + 복합 단 **3경로 주입 동기**(해석/재구축/DOM) — 어느 경로가 어긋나면 문단 host `overflow:hidden`이 소유 면 폭에서 건넌 면 컬럼 절단 | C-2 콘텐츠 무지 + C-3 단일 주입 |
| 5 | 걸친 면 오버랩 결함 | `if (resolved.length > 0)` **presence-gate** — 마지막 스팬 소거 시 foreign overlay 클린업 skip → **유령 회피 잔존**. 회전 소스 rect(`aabb`→`declaredRect`) 후반 재정의로 재앵커 미검증 | C-4 상태 총화 |
| 6 | 오버랩 시 성능 급락 | 리사이즈 rAF 핸들러 안에서 **매 프레임** `crossPage` descriptor 변이 → `_requestDocumentLayout()` → 문서 전체 재해석 + `O(면수×프레임수²)` 쌍 재열거 + 관여 면 **전 문단 재래핑** (60Hz) | C-3' 제스처 무변이 + §11 토폴로지 캐시 |

**메타 원인** (증상이 "간헐적"이던 이유):
1. 화면좌표(`getBoundingClientRect`) 휴리스틱이 insert·프리뷰·리사이즈·reparent·드롭 **5곳에 각각 다르게** 존재 — 구성(드래그 방향·세로 위치·면 수)마다 다르게 깨짐.
2. 상태 동기가 경로 분산(3경로·3소스) — "모든 경로가 매번 맞아야" 하는 구조.
3. 제스처=커밋 — 이미 검증된 TransientOverlay 패턴(크로스페이지 드래그)을 재사용하지 않음.
4. 검증이 plumbing(descriptor 필드 값)이지 **fidelity(사용자 기하)**가 아님 — 상방향 드래그·세로 중앙 배치·프리뷰≡커밋·성능 커버 0.
5. layout-ui는 **dist** 소비 — 페이즈별 재빌드 없이 실앱에서 보면 소스/dist 버전 어긋남.

### 0.2 rev 4 → rev 5 소스 정합성 감사에서 적발·교정된 8대 기술적 모순

rev 4 문서를 현행 코드베이스와 대조 검증한 결과, rev 4를 문자 그대로 구현할 경우 발생하는 치명적 모순 8건을 사전에 발견하여 본 rev 5에서 전면 교정했다:

| # | rev 4의 모순·결함 | 현행 소스 충돌 지점 (실측) | rev 5 해결책 |
|---|---|---|---|
| **F-1** | §9.1에서 `FrameEngine.gridCalculator`를 선언 폭(`declaredAbsWidth`)으로 고정하고 `text-frame.element.ts`는 무수정(§17.1)이라 가정 | 1) `LayoutTextFrameElement._layoutStructure()`(`text-frame.element.ts` L220–244)가 매 DOM 레이아웃마다 `this.parentModel`(`frameEl._model === frameEngine.gridCalculator`)의 `columnWidth`/`gaps`로 `TextFrameEngine`의 `column`/`gap`을 덮어쓰거나(`_column === undefined`일 때) `totalParentWidth`(1면 폭) 비율로 6단을 50% 축소 스케일링함.<br>2) `buildCompositeColumns`가 프레임 좌우 패딩(`paddingLeft`/`paddingRight`)을 첫/끝 단에서 차감하지 않아 패딩 존재 시 불변식 **I-2(`Σ columnWidths + Σ gaps == contentAbsRect.width`) 즉시 깨짐**. | 정적 스팬 프레임의 `FrameEngine.gridCalculator`(`isFrame: true`)도 해석 폭(`this.absWidth`)과 `composite.widths`/`gaps`로 **in-place 갱신**(`existingGc.data = gcOptions`, `frameEl._model` 참조 동일성 유지). `GridCalculatorEngine`이 첫/끝 단 패딩 차감을 자동 수행하며, `text-frame.element.ts` 무수정 상태에서 DOM/엔진 완전 일치 달성(§9.1). 중첩 프레임 폴드 금지는 `resolveCrossPage`의 `parent instanceof PageEngine` 가드(D5)로 이미 보장됨. |
| **F-2** | §9.2에서 `composite ? composite.widths : ...`로 무조건 덮어씀 | **1단 제목 프레임**(`draw-title`, `column: 1`)이나 사용자가 `ColumnSettingDialog`로 단 수를 명시 지정한 프레임(`column: 2` 등)이 걸침 시 6단 본문으로 강제 쪼개짐. 반대로 일반 본문 프레임은 최초 `extractData` 직후 `column: number[]`가 구체화되므로 리사이즈 시 이전 단 배열이 고착됨. | **그리드 정렬 단(`isGridAligned`) vs 사용자 지정 단(`column: number`) 구분 규칙** 명문화(§9.2·§9.5): `content.column === undefined`이면 `gridCalculator.columnWidth`/`gaps`(복합 단) 사용, `typeof content.column === 'number'`(예: `draw-title`의 `column: 1`)이면 해석된 `editableWidth`를 해당 단 수로 분할(1단 제목은 전폭 1단 유지). |
| **F-3** | §7.1에서 Step ①(`page.layout()`) 실행 후 Step ②(`_resolveCrossPage()`)가 `setCrossPageSpan`만 호출하고 Step ③(`_layoutThreads()`)로 넘어감 | Step ①에서 자식 엔진(`TextFrameEngine`·`ImageEngine`·`TableEngine`)이 이미 `_crossPageSpan = null`(1면 기하)로 빌드·레이아웃됨. Step ③(`_layoutThreads`)은 **비-스레드(`!threadId`) 텍스트 프레임을 건너뛰므로**(`document-engine.ts` L169) 일반 걸침 텍스트·이미지·표가 1면 폭에 머무름. 또한 `pdf-gen`의 `releaseInlinedImageUris`(`extract-post-data.ts` L184)가 Step ① 직후 `imgData.url = ''`로 비우므로 Step ②에서 `_buildImageEngine`을 재호출하면 `rgbaData`(contour wrap 데이터)가 증발함. | Step ②-d에서 `frameEngine.applyCrossPageSpan(override)` 호출: `gridCalculator` in-place 갱신 + 자식 `TextFrameEngine` 구조/단 동기화 + `ImageEngine`은 **재빌드 없이 in-place**(`contentAbsRect`/`absTransform` 갱신 후 `layout()`만 호출해 `rgbaData` 보존) + `TableEngine.layout()`·`buildCellFrameEngines()` 재실행. Step ②-e 직후 관여 면의 비-스레드 텍스트 프레임 `layoutText()` 재실행(§7.1). |
| **F-4** | §11.4에서 `ForeignOverlapSource`를 `TextFrameEngine.updateOverlayContext`에 직접 append하도록 규정 | 브라우저에서 `LayoutTextFrameElement._layoutStructure()`(L195) 및 `render()`(L452)가 매 렌더마다 `parentFrameEngine.overlayElements` + `pageEngine.transientOverlays`만 읽어 `updateOverlayContext`를 덮어쓰므로 **DOM 렌더 즉시 foreign overlay가 증발**함. 또한 `TableCellEngine.overlayElements`(`table-engine.ts` L299)와 중첩 프레임도 `parentFrame.overlayElements`를 읽으므로 표 셀 내부 텍스트 회피가 누락됨. | `PageEngine.foreignOverlays`를 **`FrameEngine.overlayElements`(`frame-engine.ts` L835) 내부에서 병합**한다. → **병합 방식은 rev 6 §11.4 / F-11로 교정됨**(`instanceof` 금지, `siblingGenSum`은 `childFrameEngines`만). 변경 시 `PageEngine._generation++`로 캐시 무효화. 이로써 `text-frame.element.ts`·`table-engine.ts` **로직** 0줄로 Node/DOM/표 셀/중첩 프레임 전 경로 단일 소스 달성(§11.4). |
| **F-5** | §3·§5.1에서 `buildRowTable(docData)`이 `docData.children`을 읽고 `offset(i→j) = Σ pages[k].width`로만 계산 | 1) `DocumentEngine`은 생성 시 `_data.children`을 제거하고 `adoptPageEngines(pageEngines)`로 페이지를 보유함(`document-engine.ts` L117, L143).<br>2) `LayoutDocumentElement._layoutPageOrder()`(`document.element.ts` L507–617)는 슬롯 피치를 `Math.max(docWidth, page.width \|\| docWidth)`로 계산하며, `pageStart === 'right'`(기본값)·2면 스프레드일 때 0행 좌측 빈 슬롯(pos=0)이 `docWidth`만큼 오프셋을 차지함. | `buildRowTable(docMeta, pages)`가 `this._pageEngines.map(pe => pe.data)`를 입력받고, `_layoutPageOrder()`와 동일한 가상 페이지 번호 부여·슬롯 피치(`colStarts[pos]`) 공식을 공유하도록 통일(§3, §5.1). |
| **F-6** | §10.1·§10.3에서 리사이즈 rAF 중 호스트에 `transform: scaleX/scaleY` 적용 | 1) `<x-layout-frame>`은 `transformOrigin: 'center center'`(`frame.element.ts` L563)이므로 `scaleX` 적용 시 양쪽 끝이 동시에 늘어남.<br>2) Shadow DOM 내부의 `.resize-handle`(8×8px 원), `.type-label` 배지 텍스트, `[border]` 선 두께, 자식 텍스트 글리프 비트맵이 2배로 찌그러짐. | 리사이즈 rAF 중에는 `scaleX/scaleY` 대신 **`SpanGeometryService`로 산출한 해석 사각형(mm)을 호스트 인라인 박스 스타일(`style.left`/`style.top`/`style.width`/`style.height`)에 직접 적용**(엔진 setter·`_data`·`DocumentEngine.layout()` 호출 0회). 핸들·테두리·라벨 왜곡 0 및 C-3·C-5 동시 충족(§10.1, §10.3). |
| **F-7** | §7.1-④·§8.3에서 clean 타깃 면의 DOM 텍스트 재렌더 누락 및 오버플로 CSS 파일 오기재 | 1) `LayoutDocumentElement.layout()`(`document.element.ts` L283–287)은 `page._structureDirty \|\| page.engine.dirty`인 면만 순회하므로, 1면의 스팬이 2면 텍스트를 밀어낼 때 clean 상태인 2면의 `<x-layout-text-frame>` 캔버스가 재렌더되지 않음.<br>2) `:host { box-shadow: inset 0 -8px 0 0 #ff0000 }`는 `frame.element.ts`가 아니라 `text-frame.element.ts` L397에 위치함. | §7.1-④ `_syncCrossPageDomState`에서 `foreignOverlays`가 변경된 면의 자식 `<x-layout-text-frame>`들에 `scheduleRender()`를 호출하도록 명시(§7.1, §8.1). 오버플로 표시 위치를 `text-frame.element.ts` L397로 바로잡음(§8.3, §17.1). |
| **F-8** | §6·§8.4·§12·§17·§20에서 롤백된 git SHA(`be6c54d` 등)를 **저장소 한정자 없이** `git show`로 복원하라고 지시 | 해당 SHA들은 **layout-element 서브모듈 커밋**이다. 메인 저장소(publix) 루트에서 `git show be6c54d`를 실행하면 즉시 `fatal: bad object`가 발생한다(실측 — 서브모듈 SHA는 메인 저장소에 존재하지 않음). **객체가 GC된 것은 아니다**: 서브모듈에서는 `git -C packages/layout-element show be6c54d`가 정상 동작한다(2026-11-08 재검증 — revert는 커밋을 제거하지 않으므로 원본은 HEAD의 조상으로 영구 보존). | 본 문서 명세를 1차 소스로 완결 명문화(§6, §11, §12, §14 — 승계) + 과거 구현은 **§21 자산표의 한정자 있는 커맨드**로 대조 참고자료로만 병행 사용. |

### 0.3 rev 5 → rev 6 2차 소스 정합성 감사에서 적발·교정된 6건

rev 5를 현행 소스와 재대조한 결과. rev 5를 문자 그대로 구현하면 **R1/R2 착수 즉시** 다음이 터진다:

| # | rev 5의 전제 | 현행 소스 실측 (2026-11-08) | rev 6 교정 |
|---|---|---|---|
| **F-9** | §11.3에서 `TransientOverlay`/`TransientImageOverlay`가 `OverlayEngineItem` 인터페이스를 구현한다고 전제하고, §11.4에서 그 배열을 `OverlayEngineItem[]`로 선언 | `OverlayEngineItem`이라는 타입은 `src/engine/` 전체에 **0건**. 실제 오버레이 채널은 전부 `FrameEngine[]`로 고정: `types.ts` L248(`FrameEngineParent.overlayElements`), `text-frame-engine.ts` L128(`overlayEngines`)·L3448(`updateOverlayContext`)·L3284(`_overlayHashKey`), `page-engine.ts` L404, `table-engine.ts` L295 | 새 타입을 만들지 않는다. **`TransientOverlay`를 `as unknown as FrameEngine` 캐스팅해 주입** — `PageEngine.setTransientOverlays(overlays: FrameEngine[])`(`page-engine.ts` L346–357)가 이미 쓰는 선례이며 `transient-overlay.ts` 파일 헤더에 명문화되어 있다("실제로는 `FrameEngine` 타입으로 캐스팅되어 `overlayEngines` 배열에 주입된다"). 타입 확장 0건 |
| **F-10** | §11.3의 `ForeignOverlapSource`가 `id`/`zIndex`/`textWrapMode`/`shape`/`padding`/`borderWidth`를 "동일 인터페이스로 구현"한다고 기술 | `TransientOverlay`가 실제 제공하는 것은 `absRect`·`absTransformS`·`contentType`·`contentElement`·`rotatedAabbOf()`뿐. **`zIndex` 게터 없음** → `overlayElements`의 `filter(e => e.zIndex > this.zIndex)`에서 `undefined > n`은 `false`라 **주입분이 전량 필터 탈락**한다. `childEngines` 없음 → `contentType === null`(컨테이너 프레임) 분기에서 크래시 | `TransientOverlay`에 `get zIndex() { return this._source.renderZIndex }`(D-12 강제 포함 — §11.1 쌍 열거의 `renderZIndex` 비교와 동일 기준. 선언 `zIndex`를 위임하면 승인된 쌍이 게터 필터에서 이중 탈락한다)와 `get childEngines()` 위임을 **추가**한다(§11.3). 게다가 이건 잠재 결함 수정이기도 하다 — 현재 `transientOverlays`는 `overlayElements`를 거치지 않아 드러나지 않았을 뿐이다 |
| **F-11** | §11.4 병합 스니펫이 `this._parent instanceof PageEngine`으로 분기 | `frame-engine.ts`는 순환 import를 피하려고 `this._parent.isDocument` 덕타이핑을 쓴다(L842). `instanceof PageEngine`은 런타임 import를 요구해 순환 의존을 만든다. 또한 문서의 폴백 `this._parent?.childFrameEngines ?? []`를 문자 그대로 넣으면 중첩 컨테이너 프레임의 **상위 오버레이 전파(`parentOverlay` 분기)가 회귀**한다 | `FrameEngineParent`에 `readonly foreignOverlays?: readonly FrameEngine[]` 1필드 추가 후 `this._parent.foreignOverlays ?? []`로 무조건 읽는다. `siblingGenSum`은 `childFrameEngines`만 합산하고, `parentOverlay` 분기는 **삭제하지 않는다**(§11.4) |
| **F-12** | §11.3이 회전 소스 재앵커링을 `TransientOverlay._computeMovedTransformS` "동일 공식"으로 규정 | 해당 메서드는 `transient-overlay.ts`에 **존재하지 않는다**. 회전 AABB는 이미 `rotatedAabbOf()` = `rotatedAabb(this.absTransformS, this._rect)`로 산출된다(`transient-overlay.ts` L198–203) | 재앵커링 행렬을 새로 만들지 않는다. 병진된 rect로 래퍼를 생성하면 `rotatedAabbOf()`가 회전 AABB를 자동 정합한다(R4 확장은 `absTransformS` 병진 성분만 확인) |
| **F-13** | §7.1 백본이 `DocumentEngine.layout()` 안에 ① `page.layout()` → ② resolve → ③ `_layoutThreads()`가 있다고 서술하고, "비-스레드 스킵"을 `document-engine.ts` L169로 인용 | `DocumentEngine.layout()`(`document-engine.ts` L162–165)은 `_ensureAutoThreads()` + `_layoutThreads()`뿐이고 **`page.layout()`을 호출하지 않는다**. `page.layout()`은 `document.element.ts` L281–287에서 dirty 면만 실행된 뒤 L288–295에서 `_layoutPageOrder()` → `adoptPageEngines()`. L169는 자동 체인 주석이다. Node/pdf-gen도 같은 형태(`extract-post-data.ts`: 페이지별 `engine.layout()` → `adoptPageEngines` → `docEngine.layout()`) | §7.1을 실행 주체별로 다시 쓴다. ②의 삽입 지점은 `DocumentEngine.layout()` 내부 `_layoutThreads()` **직전**이며, 진입 시점에 ①은 이미 끝나 있다. "③이 비-스레드 프레임을 재레이아웃하지 않는" 이유는 `StoryEngine.layoutThreads`가 stories만 처리하기 때문이다(결론 유지, 인용 정정) |
| **F-14** | §16 G-1이 "프리뷰 rect == 커밋 렌더 rect(**px 동등**)"을 요구하고, §8.3이 오버플로 표시를 `:host { box-shadow: … }` CSS 규칙으로 기술 | §5.1이 스스로 "mm 공간은 정확하므로 px tolerance 불필요"라 선언 — px 동등 게이트는 ppm·서브픽셀 반올림 때문에 구조적으로 불성립. 오버플로 표시는 CSS 규칙이 아니라 `text-frame.element.ts` `_applyStyle()`의 인라인 스타일 항목 `boxShadow: this._hasOverflow ? 'inset 0 -8px 0 0 #ff0000' : ''`(L397–399)이다 | G-1을 **mm 동등 + px 허용오차(≤1px, ppm 반올림분)** 로 교체. §8.3은 위치·메커니즘을 인라인 스타일로 정정하고, 걸침 프레임에서는 호스트 박스가 전폭이므로 "마지막 단 하단"은 컬럼 레이어에서 표현해야 함을 명시 |

---

## 1. 확정 계약 (C-1 ~ C-6 — 위반 시 구현 중단)

본 기능의 모든 코드는 아래 6계약을 만족해야 한다. 계약 위반은 구현 중단 조건이다.

| # | 계약 | 내용 |
|---|---|---|
| **C-1** | **기하 단일 소스** | 편집 기하(면 소속·행 판정·스냅·인코딩)는 `SpanGeometryService`(§5, mm 순수 함수)가 **유일 소스**. 모든 편집 경로(insert/resize/move/속성UI)는 이 서비스만 호출한다. **`getBoundingClientRect()` 기반 면/행 판정 금지.** |
| **C-2** | **콘텐츠 무지** | 텍스트/이미지/표 **콘텐츠 엔진 내부에 걸침 코드 0** — 분기·필드·가변 API 전부 금지. 콘텐츠는 부모 프레임의 **해석 기하**를 기존 채널(`contentAbsRect`, `parentAbsRect`, `column`/`gap`, `inheritStyle`)로 빌드 시점에 1회 소비한다. 부모가 걸침이든 아니든 동일 코드 경로. |
| **C-3** | **제스처 무변이** | 제스처(rAF) 중 허용: 왜곡 없는 인라인 박스 기하 프리뷰(`style.left/top/width/height`) 또는 CSS translate 프리뷰, `TransientOverlay` 주입+`renderForDrag`(기존 크로스페이지 드래그 기계), 프리뷰 div 갱신. **금지: 선언 데이터 변이, descriptor 변이, `DocumentEngine.layout()` 호출, 문단 재래핑, 호스트 `scaleX/scaleY`(핸들/글리프 왜곡).** 커밋(mouseup) 시 `documentElement.layout()` **정확히 1회**(T-rules §7.2). |
| **C-4** | **상태 총화** | 걸침 해석+레지스트리+foreign overlay 주입은 `hadSpans \|\| hasSpans`(**sticky**)일 때 **매 문서 레이아웃마다** 실행 — presence-gate 금지. 비활성화 프레임은 명시적 빈 목록 주입으로 클린업. 쌍 열거는 **토폴로지 버전** 변경 시만(§11.2). |
| **C-5** | **WYSIWYP** (What You See Is What You Print/Place) | 프리뷰는 **커밋될 FrameData를 인코더로 산출하고 그것을 해석기에 통과시켜 렌더**한 결과만 보여준다. 프리뷰와 커밋이 다른 계산 경로를 갖는 것 자체를 금지 — "그린 크기≠드래그 크기"류 버그의 구조적 봉쇄. |
| **C-6** | **검증은 fidelity** | 출구 기준은 descriptor 필드값이 아니라 **기하 동등(프리뷰≡커밋)·콘텐츠 동등(같은 폭 일반 vs 걸침)·성능 수치·기존 코퍼스 회귀**다(§16). |

---

## 2. 결정 사항 요약 (D-1 ~ D-22 — 변경 금지)

### 2.1 rev 3 승계 (재검증된 올바른 결정)

| # | 결정 |
|---|---|
| D-1 | **단일 모델**: 빈/텍스트/이미지/표 × 정적/절대 모두 하나의 해석기·렌더 경로 |
| D-2 | **소유 면 = 스팬의 최좌측 면** (데이터는 소유 면 `PageData.children`에만 존재) |
| D-3 | **라인=소유 면 기준**. 단은 rev 7부터 **연속 균등 단**(총단수 N + 소유 면 gap — 면 경계 무관, 일반 프레임과 동일 구성). 회전 텍스트는 프레임 로컬 단(§14 예외) |
| D-4 | 걸침은 **스프레드 한 줄 내에서만**. 행 경계 초과 → 생성 시 클램프 / 데이터 무효 시 소거 |
| D-5 | **Option C**: 소유 면에서 넓게 **한 번만** 그린다. 투영(projection) 요소는 **존재하지 않는다** — 투영·히트 라우팅·커서 미러 구현 금지(1차 실패의 원인) |
| D-6 | 데이터: 소유 면엔 **descriptor(선언형)**, 각 면엔 **파생 레지스트리**(저장 금지) |
| D-7 | 오버랩 회피 **양방향 + 스팬×스팬**: "텍스트는 z가 엄격히 높은 교차 프레임을 피한다 — 면 소속 무관". 같은 소유 면의 형제끼리는 기존 intra-page `overlayElements` 담당 |
| D-8 | 인쇄: **통일 스니펫**(스팬 전폭 서브-PDF 1개) → 각 면 embed + 물리 경계 클립. 비걸침 인쇄는 현행 유지(byte-identical) |
| D-9 | 좌측 리사이즈 시 **소유 면 변경**(재부모+재인코딩). 우측 리사이즈 = 끝 면 폭 변경 |
| D-10 | **회전 프레임 걸침 지원** — descriptor 없이 쿼드 기하로 자동 걸침(§14, R4 단계) |
| D-11 | **스레딩 지원** — thread 엔진 변경 0. 걸침 텍스트 프레임은 "복합 단이 주입된 넓은 텍스트 프레임"일 뿐 |
| D-12 | z-순서: 전역 z-index 교차. **렌더 z(`renderZIndex`) = 선언 z에 단조 +1**(배경 `:host` z=0 위 배치 — 걸침/비걸침 무차별 일괄, §22.32) |
| D-13 | 스팬 영향 변경 후 반드시 **문서 레이아웃 명시 트리거**(T-rules §7.2) |
| D-14 | **연속 공간 (rev 7)**: 프레임 표면(배경/테두리)과 **콘텐츠(텍스트·이미지·표) 모두** 거터를 관통해 연속으로 배치된다 — 거터를 단 간격에 주입하는 어떤 경로도 금지. 인쇄는 면 물리 경계 클립(§12)이 유일한 면 분리 지점이다 |

### 2.2 rev 4/rev 5 신규/교정 (2차 실패 및 소스 충돌의 직접 봉쇄)

| # | 결정 | 내용 |
|---|---|---|
| D-15 | **4경로 전환 통합** | 일반↔걸침 전환은 insert·우측 리사이즈·이동 드롭·속성 UI **4경로 모두**에서 동일 인코더(§5.3)로 작동. 속성 UI는 **모든 면 직속 프레임**에 "건넌 면" 입력을 노출 — `0→N` 생성, `N→0`·소유 면 내 축소 소거. **전환 실패의 부작용(descriptor 소거) 금지** — 소거는 명시적 전환 의도일 때만 |
| D-16 | **콘텐츠 빌드는 해석 기하 소비 + GC 일원화(F-1 교정 · rev 7 연속 공간)** | `absWidth/absHeight/absRect/contentAbsRect` = 해석값(스팬 활성 시 스팬). 정적 스팬 프레임의 `FrameEngine.gridCalculator`(`frameEl._model`)는 해석 폭(`spanWidthMm`) 위 **연속 균등 단**(`columns: totalColumns` number + `gap`: 소유 면 gap 1개 값)으로 in-place 갱신한다(`_spanGridOptions` 단일 소스). 이로써 `GridCalculatorEngine`의 첫/끝 단 좌우 패딩 자동 차감, `editableWidth`, `LayoutTextFrameElement._layoutStructure()`의 `parentModel.columnWidth`/`gaps` 조회가 모두 단일 소스로 정합된다. rev 3의 `_baseAbsWidth`·rev 4의 `declaredAbsWidth` GC 분리 예외·composite 주입 **금지** |
| D-17 | **연속 균등 단은 표준 채널** | 스팬의 내부 그리드는 `FrameEngine.gridCalculator.columnWidth`/`gaps` → `TextFrameEngineData.column`(폭 배열) + `gap`(간격 배열) **표준 경로**로만 전달된다. 단, 1단 제목 프레임(`draw-title`, `column: 1`)이나 사용자 지정 단(`typeof column === 'number'`)은 해석된 `editableWidth` 위에서 해당 단 수를 유지한다(F-2 교정, §9.2). `crossPageColumns` 특수 필드·`setCrossPageColumns`/`clearCrossPageColumns` 가변 API **금지** |
| D-18 | **직렬화 불변** | 저장 데이터에는 descriptor(선언)만 존재. composite 폭·거터 gap이 저장 데이터에 유입되는 경로를 원천 차단(§9.5 round-trip 게이트) |
| D-19 | **제스처 중 변이 금지** | rAF 내 선언 데이터·descriptor·파생 오버라이드 변이 전부 금지. 라이브 시각 피드백은 인라인 박스 기하/translate 프리뷰 기반(호스트 `scaleX/scaleY` 금지 — F-6 교정). 커밋 시 1회 |
| D-20 | **클린업 총화** | foreign overlay 주입/해제는 sticky 조건에서 매 레이아웃 실행, 소비자 면(`PageEngine.setForeignOverlays`)별 **diff 적용**(빈 목록 = 클린업) 및 `FrameEngine.overlayElements` 단일 경로 소비(F-4 교정) |
| D-21 | **피처 플래그** | `crossPageSpan` 플래그(기본 OFF). OFF 시 `_resolveCrossPage` 즉시 반환 — **0비용·비걸침 문서 byte-identical**. layout-ui는 R3 통과 후 활성화 |
| D-22 | **행 테이블 단일 소스** | `buildRowTable(docMeta, pages)`(§5.1)가 행 구성·면 좌표(mm)의 유일 소스(F-5 교정). DOM `_layoutPageOrder` 배치는 이 표와의 **일치를 테스트로 단언**(드리프트 시 `_layoutPageOrder`가 표를 소비하도록 리팩터링) |

---

## 3. 용어 · 좌표계 (rev 3 §2 승계 + F-5 `_layoutPageOrder` 정합 교정)

| 용어 | 정의 |
|---|---|
| **면(page)** | 스프레드 슬롯의 한 페이지. 명시 `page.pageNumber`가 없으면 `_layoutPageOrder`(`document.element.ts` L507–528)와 동일하게 미사용 양의 정수를 순서대로 가상 부여 |
| **소유 면 A** | 걸침 프레임 데이터가 사는 면. 축정렬 스팬에서 항상 최좌측(정규화 보장). 회전은 §14 예외(선언 부모 면) |
| **걸친 면 D₁..Dₙ** | 소유 면 우측으로 프레임이 걸치는 면들. `destCount = n` |
| **거터 Fᵢ** | 인접 슬롯에 놓인 폴드 i의 접합부 텍스트 단 간격: `Fᵢ = (leftMm(Pᵢ) - (leftMm(Pᵢ₋₁) + Pᵢ₋₁.width)) + Pᵢ₋₁.paddingRight + Pᵢ.paddingLeft` (연속 슬롯이고 `Pᵢ₋₁.width >= docWidth`이면 `Pᵢ₋₁.paddingRight + Pᵢ.paddingLeft`와 정확히 일치) |
| **소유-로컬 mm** | 소유 면 좌상단 원점. 기존 페이지 절대 좌표와 동일 |
| **행-로컬 mm (신규)** | 행의 슬롯 0 좌상단 원점(`colStarts[pos]`). 면 j 로컬 `x′ = x − leftMm(j)`. **편집 서비스의 기본 좌표계** |
| **렌더 사각형** | 소유-로컬에서 프레임이 실제 페인트되는 사각형. 축정렬 = 스팬 전폭, 회전 = 선언 사각형+회전 |

**행·슬롯 배치 공식 (`LayoutDocumentElement._layoutPageOrder` L507–617 100% 일치)**:
- `spread = Math.max(1, docMeta.spread || 1)`, `docWidth = docMeta.width`, `lead = (docMeta.pageStart ?? 'right') === 'left' ? 0 : spread - 1`.
- 가상 페이지 번호 `pageNumber`에 대해 `slot = (pageNumber - 1) + lead`, `row = Math.floor(slot / spread)`, `pos = slot % spread`.
- 같은 `row` 내 각 슬롯 컬럼 `c ∈ [0, spread - 1]`의 폭(pitch)은 해당 슬롯의 면 폭 `Math.max(docWidth, page.width || docWidth)`(빈 슬롯이면 `docWidth`).
- `leftMm(page)` = `colStarts[pos] = Σ_{c=0}^{pos-1} pitch(c)`. 따라서 같은 행의 면 $i, j$ ($j \ge i$) 사이 오프셋은 `offset(i→j) = leftMm(j) - leftMm(i)`이며, `pageStart === 'right'`인 0행(pos=0이 빈 슬롯)에서도 DOM의 실제 `page.style.left` 차이와 오차 0으로 일치한다.

---

## 4. 데이터 모델 (rev 3 §3 승계 + D-15/18 교정)

### 4.1 descriptor (선언형 — `FrameData.crossPage`)

```ts
export type CrossPageDescriptor = {
  direction: 'next';              // 항상 'next' (소유 면 = 최좌측 정규화)
  destCount: number;              // 걸친 면 수 n ≥ 1
  destWidth?: number;             // [정적] 끝 면에서 차지할 단 수
  destWidthMm?: number;           // [절대] 끝 면 content 좌측에서의 mm 폭
};
```

- 적용 대상: `rotation === undefined`인 **면 직속 프레임만**. 중첩 프레임 descriptor 소거(D5).
- position별 필드: `static` → `destWidth`, `absolute` → `destWidthMm`. 반대쪽 필드는 무시+warn.
- **4경로가 이 descriptor를 생성/수정/소거한다**(§5.3) — 어떤 경로든 인코딩은 동일 함수.

### 4.2 round-trip 계약 (변경 금지)

- descriptor는 `_data`에 **선언형으로만** 존재 — `FrameEngine.extractData`의 `...this._data` spread가 보존.
- **composite 폭/gap은 extractData가 절대 반환하지 않는다**(D-18). 아동 텍스트 데이터는 선언값을 유지한다.
- undo/redo: descriptor 선언형 → 스냅숏 자연 캡처. 레지스트리는 파생이라 스냅숏에 없다.
- 앱 `normalizeDocumentData`/`ensureIdsDeep`는 spread 기반 — descriptor 보존(1차 회고 §6 확인 완료).

### 4.3 레지스트리 (파생 — 저장 금지)

```ts
export type CrossPageInboundEntry = {
  frameId: string;
  ownerPageNumber: number;
  zIndex: number;                  // renderZIndex (선언 z + 1, D-12)
  rotationDeg?: number;            // 회전 자동 걸침 (R4)
  contentType: 'text-frame' | 'image' | 'table' | null;
  textWrapMode: 'contour' | 'frame' | 'none';
  renderRectLocal: MmRect;         // 이 면 P 로컬 mm (음수 x 허용)
  renderRectOwner: MmRect;         // 소유-로컬 원본 (인쇄·재인코딩 기준)
  sourceFrameEngine: FrameEngine;
};
// PageEngine.crossPageInbound: CrossPageInboundEntry[] — 매 레이아웃 소거 후 재생성
```

소비자: 정방향 오버랩(§11), 인쇄 스니펫 배치(§12), 가상화 pin(§8.4), containment 토글(§8.1). **포션 다각형 금지** — 소유-로컬 rect + 오프셋 표로 전부 계산.

---

## 5. SpanGeometryService (신규 — `src/engine/cross-page-geometry.ts`)

> 편집 기하의 **유일 소스**(C-1). 전 함수가 순수·mm 기반·Node 테스트 가능. 화면 좌표(px)는 컨트롤러가 **진입 시 1회만** mm로 변환하고 이후 모든 판정은 서비스가 수행한다.

### 5.1 행 테이블 (D-22, F-5 교정)

```ts
export interface RowTableDocMeta {
  width: number;
  height: number;
  spread?: number;
  pageStart?: 'left' | 'right';
}
export interface RowPageEntry {
  pageIndex: number;   // pages 배열 내 인덱스 (0-based)
  pageNumber: number;  // 명시 또는 가상 부여된 페이지 번호 (1-based)
  row: number;         // 스프레드 행 인덱스 (0-based)
  pos: number;         // 행 내 슬롯 위치 (0 .. spread-1)
  leftMm: number;      // 행-로컬 좌측 (colStarts[pos] — _layoutPageOrder의 pageLeft와 동일)
  topMm: number;       // 행 내 상단 오프셋 (0 — 행 내 상단 정렬 A7)
  widthMm: number;     // 물리 폭 (page.width || docMeta.width, padding 포함)
  heightMm: number;    // 물리 높이 (page.height || docMeta.height)
  pageData: PageData;  // 해당 면의 그리드/패딩 계산용 PageData 참조
}
export function buildRowTable(
  docMeta: RowTableDocMeta,
  pages: ReadonlyArray<PageData>,
): Map<number, RowPageEntry>; // key = pageNumber (및 pageIndex 조회 헬퍼 제공)
export function rowPagesOf(table: Map<number, RowPageEntry>, ownerPageNumber: number): RowPageEntry[]; // 같은 행 면들, pos 오름차순 정렬
export function pageAtRowX(rowPages: RowPageEntry[], xMm: number): RowPageEntry | null;
// 판정: 닫힌 구간 [leftMm, leftMm+widthMm]. 경계 x는 **좌측 면 소속**(폴드 정확히 끝나면 일반 프레임).
// mm 공간은 정확하므로 px tolerance 불필요 (rev 3 CROSS_PAGE_EDGE_TOLERANCE_PX 폐지).
```

- **입력 소스 주의(F-5)**: `DocumentEngine`은 생성 시 `_data.children`을 분리하고 `adoptPageEngines(pageEngines)`로 페이지를 관리하므로(`document-engine.ts` L117, L143), `DocumentEngine` 내부에서는 반드시 `buildRowTable(this._data, this._pageEngines.map(pe => pe.data))`로 호출한다.
- **감사**: `scripts/verify-row-table.mjs` — 문서 DOM `_layoutPageOrder` 배치 rect를 이 표 예측과 비교 단언(드리프트 시 `_layoutPageOrder`가 표를 소비하도록 리팩터링 후 재검).

### 5.2 스냅 규칙 (position별 — 프리뷰·커밋 공통)

| position | 좌 | 우 | 상/하 | 높이 |
|---|---|---|---|---|
| `static` | 소유 면 그리드 **단 경계**(columnCoords[left].x1) | 끝 면 그리드 **단 우측 경계**(columnCoords[destWidth−1].x2) | 소유 면 **라인 스냅** | 라인 양자화, **최소 1라인** |
| `absolute` | 스냅 없음(자유 mm, content 기준) | 스냅 없음 — `destWidthMm` 자유 mm | 스냅 없음 | mm(최소 1라인 상당) |

- **방향 정규화는 서비스에서 1회**: `left = min(sx,ex)`, `top = min(sy,ey)` — 상방향/좌방향 드래그 부정합 원천 봉쇄(증상 ②).
- 정적 스팬은 **소유 면 풀폭 강제**(D-3: `width = columnCount − left`)를 유지한다. WYSIWYP에 따라 **프리뷰부터 풀폭이 보인다** — 드래그 즉시 스팬 확장이 화면에 나타나므로 "크기가 다르게 그려짐"이 구조적으로 불가능.
- `destWidth = max(1, mmToColumns(terminal, …))`의 1단 양자화도 유지되나 **프리뷰가 동일 값을 미리 보여주므로** 놀람이 없다.

### 5.3 4경로 인코더 (전환 통합 — D-15)

모든 인코더의 입출력 계약이 동일하다: **입력 = 행-로컬 mm 사각형(정규화됨) + 기존 FrameData, 출력 = `{ ownerPageNumber, frameData }` (frameData에 descriptor 포함/소거 반영)**. 커밋은 이 출력을 그대로 `appendChildData`/setter에 적용한다.

```ts
export function encodeSpanInsert(rowPages, dragRectRowMm, position): SpanPlacement | null;
// null = 단일 면 내 드래그 → 기존 일반 insert 경로 (서비스가 "멀티 면 아님"을 정확히 판정)

export function encodeSpanResizeRight(rowPages, frameData, rightEdgeRowMm): FrameData;
// 끝점이 소유 면 내 → descriptor 소거 + 소유 그리드 width 재인코딩 (명시적 전환)
// 끝점이 다른 면 → destCount/destWidth(또는 destWidthMm) 갱신, width = 풀폭 유지

export function encodeSpanResizeLeft(rowPages, ownerPageNumber, frameData, leftEdgeRowMm): { ownerPageNumber, frameData };
// 새 좌단이 다른 면 → 소유 면 변경(D-9): 새 소유 그리드로 left/top 재스냅, destCount 조정, destWidth 불변
// 같은 면 → left 재스냅 + width = columnCount − left (스팬 우측은 불변)

export function encodeSpanDrop(rowPages, frameData, dropRectRowMm): SpanPlacement | null;
// 드롭 사각형이 2+ 면과 실질 교차(교차 > 1mm) → 스팬 배치(소유=최좌측 교차 면)
// 1면 내 완전 포함 → 일반 배치(이때만 descriptor 소거 — 명시적 전환)
// 판정은 mm 정확 — rev 3의 절반높이 휴리스틱 부작용 소거 원천 봉쇄

export function encodeSpanFromProperty(frameData, destCount, destWidth?, destWidthMm?): FrameData;
// destCount 0→N: descriptor 생성(끝 면 폭 기본값 = 1단 / 1단 상당 mm) + z>=1 보정
// N→0: descriptor 소거. destCount/destWidth 수치 변경도 동일 경로
```

**WYSIWYP 계약(C-5)**: insert 및 resize 프리뷰는 인코더 출력 `FrameData`를 `resolveCrossPage`(§6)에 통과해 얻은 렌더 사각형을 변환해 그린다. 프리뷰 요소와 커밋 결과가 다른 계산 경로를 갖는 코드는 **리뷰에서 즉시 거부**한다.

### 5.4 컨트롤러 측 변환 규율

- 컨트롤러는 **px→행-로컬 mm 변환 1회**(드래그 기준 면 origin + `ppm × scale`) 후 서비스를 호출한다.
- 컨트롤러에 면 소속·행 판정 로직(`getBoundingClientRect` 순회·높이 비교·tolerance)을 두는 것 금지 — 그런 코드가 보이면 서비스로 흡수한다.

---

## 6. 해석기 (resolver — `src/engine/cross-page-span.ts`, 자급자족 명세)

> **자급자족 구현(F-8 교정)**: 본 문서의 입출력·수식·검증 규칙이 **1차 소스**다 — 그대로 구현한다. 과거 구현(`be6c54d` 등)은 살아 있으며 `git -C packages/layout-element show <sha>:<path>`로 열람할 수 있으나(메인 저장소 루트에서 실행하면 bad object — 서브모듈 SHA이므로), **명세와 어긋나는 경우 본 문서가 항상 우선**한다.

### 6.1 입출력

```ts
export function resolveCrossPage(
  docMeta: RowTableDocMeta,
  pages: ReadonlyArray<PageData>,
  ownerPageIndex: number,
  frameData: FrameData,
  isTopLevelOnPage: boolean = true,
): CrossPageResolution | null;

export type CrossPageResolution = {
  pageNumbers: number[];             // [소유, D₁…Dₙ]
  pageIndices: number[];             // pages 배열 내 0-based 인덱스 [ownerIdx, ...]
  offsets: number[];                 // [0, leftMm(D₁) - leftMm(A), …, leftMm(Dₙ) - leftMm(A)]
  renderRect: MmRect;                // 소유-로컬 렌더 사각형 { left, top, width, height }
  spanWidthMm: number;               // == renderRect.width
  totalColumns?: number;             // 정적 스팬 총단수(소유 잔여 + 체인 면 단수 — B-26/rev 7 그리드 입력)
};
```

### 6.2 축정렬 기하 (descriptor 경로)

소유 면 $P_0$(행 테이블 엔트리 $E_0$)과 걸친 면 $P_1 \dots P_n$($n = \text{destCount}$, 엔트리 $E_1 \dots E_n$)에 대해, 각 면 $P_k$의 페이지 `GridCalculatorEngine`(`isFrame: false`)을 $G_k$라 하자:
1. **정적(`position === 'static'` 또는 생략)**:
   - 소유 면 정합 검증: `left + width === G_0.columnCount`가 아니면 `left`를 유지한 채 `width = G_0.columnCount - left`로 정규화(또는 무효 시 D4 소거).
   - 끝 면 단 수: `destWidth = clamp(Math.round(cp.destWidth ?? 1), 1, G_n.columnCount)`.
   - 소유 면 시작 좌표: `startLeftMm = G_0.paddingLeft + G_0.columnGridCoords[left].x1`.
   - 끝 면 우측 끝 좌표(끝 면 로컬): `endRightLocalMm = G_n.paddingLeft + G_n.columnGridCoords[destWidth - 1].x2`.
   - 소유-로컬 렌더 폭: `spanWidthMm = (E_n.leftMm - E_0.leftMm) + endRightLocalMm - startLeftMm`.
   - 수직 좌표/높이: 소유 면 $G_0$ 기준 `topMm = G_0.paddingTop + top * G_0.lineHeight`, `heightMm = height * G_0.lineHeight - (G_0.lineHeight - G_0.baselineHeight)` (RULES §1.8: 마지막 라인은 lineGap 제외).
2. **절대(`position === 'absolute'`)**:
   - 소유 면 시작 좌표: `startLeftMm = G_0.paddingLeft + frameData.left`.
   - 끝 면 폭: `destWidthMm = clamp(cp.destWidthMm ?? G_n.columnWidth[0], 1, G_n.editableWidth)`.
   - 끝 면 우측 끝 좌표(끝 면 로컬): `endRightLocalMm = G_n.paddingLeft + destWidthMm`.
   - 소유-로컬 렌더 폭: `spanWidthMm = (E_n.leftMm - E_0.leftMm) + endRightLocalMm - startLeftMm`.
   - 수직 좌표/높이: `topMm = G_0.paddingTop + frameData.top`, `heightMm = frameData.height`.

### 6.3 연속 균등 단 (rev 7 — composite 폐지)

> **규칙**: 스팬 프레임의 내부 그리드는 렌더 사각형(`spanWidthMm × spanHeightMm`)을
> **하나의 연속 사각형**으로 취급한다. 면 경계 거터(Fᵢ)·면별 그리드 단폭은 콘텐츠
> 기하에서 **완전히 제거**된다 — 콘텐츠는 걸침 여부를 기하로 알 수 없다(C-2 기하 레벨).

`FrameEngine._spanGridOptions(span)`이 그리드 구성의 **단일 소스**다 (`isFrame: true`):

| 스팬 종류 | GC 옵션 | 의미 |
|---|---|---|
| static (`totalColumns` 정의) | `columns: totalColumns` (number), `gap: 소유 면 그리드 gaps[0] ?? 0` (number) | number 컬럼 경로가 `(spanWidth − 패딩 − Σgap)`을 N균등분 — 일반 프레임의 균등 단과 동일 구성. 거터 무주입, 이동 시 gap 불변 |
| absolute | `columns: [spanWidthMm]`, `gap: []` | 1단 전폭 — 비걸침 absolute와 동일 구성. 다단은 textFrame 자체 `column` 선언이 소유 |
| rotated static | 소유 면 그리드 슬라이스(`left..left+width`) | 프레임 로컬 선언 단 유지 (R-3, §14) |
| (비활성) | `layout()`의 선언 공식 그대로 | — |

- **프레임 좌우 패딩 자동 차감**: number 컬럼 경로는 `editableWidth = width − padL − padR − Σgaps`에서 균등 분할하므로 불변식 **I-1**(`contentAbsRect.width == spanWidth − 패딩`) 및 **I-2**(`Σ columnWidths + Σ gaps == contentAbsRect.width`)가 항상 성립한다.
- **이동 강체성**: 좌우 이동 시 `left`/`destWidth`만 재분배되고 그리드는 `(spanWidth, N, gap)`의 함수 — gap 배열은 불변이고 단 폭 변화는 전단 균등(ΔW/N)이라 **방향성 쏠림이 구조적으로 불가능**하다(검증: `verify-cross-page-geometry` §11b).
- **절대(`absolute`) 스팬**: 위와 같이 1단 전폭. 연속 mm 좌표라 면 경계가 그리드에 나타나지 않는다.

### 6.4 회전 쿼드(R4) · 소거 규칙

> ⚠️ **b안 전환 (2026-11-10)**: 회전 프레임도 descriptor 기반 걸침으로 단일화됐다 —
> 아래 "쿼드 OBB SAT(R4)"와 D3의 "rotation + descriptor → 소거 + 회전 자동 걸침"은
> **폐지**됐다. 회전은 표시 파라미터이므로 걸침 기하는 비회전과 동일하고,
> `resolveRotatedCrossPage`는 제거됐다. D1/D2/D4/D5 소거 규칙은 비회전·회전 공통으로
> 유지된다(회전 프레임의 descriptor는 D3로 소거되지 않고 보존). 상세:
> `FRAME_ROTATION_EDIT_V2.md` §11.

- **쿼드 OBB SAT(4축) — 폐지(2026-11-10)**: `frameData.rotation`이 0이 아닌 면 직속 프레임의
  회전 쿼드 교차로 걸침을 감지하던 SAT 경로는 제거됐다. 회전 프레임은 비회전과 동일하게
  선언 descriptor(`crossPage.destCount/destWidth`)로 걸침을 해석한다.
- **소거 D1~D5(rev 3 §4.6 승계)**:
  - D1: `destCount < 1` 또는 소유 면 우측 같은 행에 `destCount`개의 면이 존재하지 않음(행 초과)
  - D2: 소유 면부터 끝 면까지 슬롯 위치 `pos`가 1씩 연속 증가하지 않음(슬롯 비연속)
  - ~~D3: `rotation`이 설정된 프레임에 `crossPage` descriptor가 함께 존재함 → descriptor 소거 + warn 후 회전 자동 걸침(R4)으로 처리~~ — **폐지(b안)**: 회전 프레임의 descriptor는 보존·해석된다.
  - D4: 정적 프레임에서 `left < 0 || left >= G_0.columnCount`
  - D5: 면 직속 프레임이 아님(`!isTopLevelOnPage`, 즉 부모가 `FrameEngine`)
  → 위 D1/D2/D4/D5 해당 시 `delete frameData.crossPage` + logger.warn 후 일반 단일 면 프레임으로 폴백 렌더·인쇄(데이터 거부 아님).

---

## 7. 문서 레이아웃 순서 계약 (백본)

### 7.1 1패스 순서 (rev 3 §5.1 승계 + F-3 자식 엔진 동기화·F-7 DOM 재렌더·F-13 백본 위치 교정)

```
실행 주체별 실제 순서 (rev 6 — 현행 소스 실측):

DocumentElement.layout() (`components/layout/document.element.ts` L281–296):
  ① `_layoutStructure()` → `_applyStyle()` → **dirty 면만** `page.layout()`
     (L283–287: `page._structureDirty || page.engine?.dirty || !page.engine`)
     · clean 면은 여기서 재레이아웃되지 않는다 → ④-d의 명시적 scheduleRender가 필수인 이유(F-7)
  ①b `_layoutPageOrder()`(L288, §3 슬롯 배치) → `adoptPageEngines(...)`(L289–295, pageNumber 순)

DocumentEngine.layout() (`engine/document-engine.ts` L162–165) = `_ensureAutoThreads()` → `_layoutThreads()`
  · **page.layout()을 호출하지 않는다.** Node/pdf-gen도 동일 형태다:
    `apps/pdf-gen/src/document-pdf/extract-post-data.ts` — 페이지별 `engine.layout()`(L183) → `releaseInlinedImageUris`(L184)
    → `adoptPageEngines`(L192) → `docEngine.layout()`(L195)
  ⇒ ②는 `DocumentEngine.layout()` 내부, `_layoutThreads()` **직전**에 삽입한다. 진입 시점에 ①은 이미 완료다.
  ② _resolveCrossPage() (걸침 해석 — 플래그 ON일 때만, D-21):
     a. buildRowTable(this._data, this._pageEngines.map(pe => pe.data)) 생성
     b. descriptor 검증(§6.4) + 회전 쿼드 스캔(R4)
     c. 걸침 프레임 zIndex >= 1 보정(D-12)
     d. 각 PageEngine.crossPageInbound 레지스트리 소거 후 재생성
     e. 소유 FrameEngine에 applyCrossPageSpan(override | null) 적용(§9.1, F-3 교정):
        - 이전 스팬과 동일하면 no-op
        - 변경된 경우(생성/갱신/해제):
          1) _crossPageSpan 갱신 + _generation++ (단, _dirty는 세우지 않음)
          2) _gridCalculator를 해석 폭(spanWidthMm) 및 composite.{widths, gaps}로 in-place 갱신
          3) 자식 엔진 동기화:
             · TextFrameEngine: 갱신된 gridCalculator의 columnWidth/gaps(또는 사용자 지정 단)로 구조 동기화
             · ImageEngine: 재빌드 금지(pdf-gen rgbaData 보존) — 기존 엔진의 contentAbsRect/absTransform 갱신 후 imgEngine.layout() 호출
             · TableEngine: te.layout() + te.buildCellFrameEngines(this, ctx) 재실행
     f. _buildForeignOverlays() 쌍 계산 및 PageEngine.setForeignOverlays(entries) 주입(§11):
        - sticky(hadSpans || hasSpans) 조건(D-20), 토폴로지 캐시 소비
        - 스팬 오버라이드 또는 foreignOverlays가 변경된 면에 대해:
          pageEngine.refreshOverlaysAfterCrossPage() 호출(_refreshTextFrameOverlays + 비-스레드 텍스트 프레임 layoutText() 재실행)
  ③ _layoutThreads() (기존 — stories만 배분한다. **비-스레드 텍스트 프레임은 여기서 재레이아웃되지 않는다**
     — `StoryEngine.layoutThreads`가 `_data.stories`만 처리하므로 ②-e의 명시적 layoutText 재실행이 필요, F-3)

DocumentElement.layout() ④ (_syncCrossPageDomState — `_engine.layout()` 직후):
  a. 관여 면 containment 토글(§8.1) — pageEl.setSpanActive(active)
  b. 가상화 pin 갱신(§8.4)
  c. 스팬 상태가 변경된 걸침 프레임 DOM 기하 재적용(§9.3) — frameEl.refreshCrossPageLayout()
  d. foreignOverlays가 변경된 타깃 면(①에서 dirty가 아니었던 clean 면 포함)의 자식 <x-layout-text-frame>들에 scheduleRender() 호출(F-7 교정)
```

**비걸침 문서(플래그 OFF 또는 `hadSpans === false && hasSpans === false`)는 ②가 0비용**이어야 한다(R4 byte-identity).

### 7.2 트리거 규칙 (T-rules — rev 3 §5.2 승계)

증분 경로(`appendChildData`, 앱 `readPageDataFlushed`)는 문서 레이아웃을 돌리지 않는다(1차 회고 §2 — 실측). 다음 변경 직후 **반드시 `documentElement.layout()` 동기 호출**:

| # | 트리거 |
|---|---|
| T1 | insert로 걸침 프레임 생성 완료 직후 |
| T2 | 걸침 프레임 move/reparent·소유 면 변경 직후 |
| T3 | 걸침 프레임 좌/우 리사이즈 커밋 직후 |
| T4 | `rotation` 설정/변경 직후 (R4) |
| T5 | 속성 UI의 `destCount`/`destWidth`/`destWidthMm` 변경 직후 |
| T6 | 면 추가/삭제/재배치 직후 |
| T7 | 걸침 행 내 임의 프레임 `zIndex`/`role` 변경 직후 |

**추가 단언(2차 실패 방지)**: undo 복원·앱 `element.data = applied` 재주입 경로도 문서 레이아웃을 돌린다 — `verify-cross-page-roundtrip`으로 단언(§16 G-8).

---

## 8. 렌더링 — Option C (rev 3 §6 승계 + F-7 교정)

### 8.1 containment 완화

`page.element.ts`:
```ts
setSpanActive(active: boolean): void {
  if (this._spanActive === active) return;
  this._spanActive = active;
  if (this._root) {
    this._root.style.contain = active ? 'style' : 'layout paint style';
  }
}
```
- 관여 면 = 소유 면 + 모든 걸친 면(레지스트리에 owner 포함 — 소유 면도 `crossPageInbound`에 등록되어 `setSpanActive(true)` 대상이 됨).
- 비관여 면 현행 유지 — 페인트 성능 보존(A5 벤치마크 실측: 완화 자체는 ±1ms 노이즈).

### 8.2 감사 체크리스트 (R1 출구 조건 — 하나라도 실패 시 중단 보고)

A1 호스트 스태킹 컨텍스트 부재(z-index auto 제외/transform/opacity/filter/will-change) · A2 줌 transform이 문서 레벨(공유) · A3 `_root` 내 `position:fixed` 부재 · A4 `contain:layout` 제거 무해성 · A5 벤치마크 전후 비교 · A6 의도치 않은 넘침 회귀 없음 · A7 행 내 페이지 상단 정렬 · A8 걸침 프레임 z≥1.

### 8.3 오버플로 표시 교정 (F-7 파일 위치 정정)

현행 텍스트 오버플로 표시는 `src/components/layout/text-frame.element.ts` `_applyStyle()`의 **호스트 boxShadow**다: `boxShadow: this._hasOverflow ? 'inset 0 -8px 0 0 #ff0000' : ''`. 걸침·비걸침이 **동일한 호스트 boxShadow**를 쓴다 — rev 7 "연속 공간"이 면 경계 거터(composite)를 폐지했으므로 걸침 텍스트프레임 호스트 박스도 콘텐츠(균등 단) 전폭이고, 과거(composite 거터)에 문제됐던 "마지막 단 하단 표시" 특수 분기는 제거됐다(B-38 교정 — `_isSpanChild`/`_applySpanOverflowIndicator` 소거, DOM/canvas 양 모드 동일 동작).

### 8.4 가상화 pin (rev 3 §6.5 승계)

걸친 면이 마운트 대상이면 소유 면을 `PageMountManager` pin — 소유 면 park 시 스팬이 통째로 증발하는 문제 구조적 방지. `document.element.setMountManager` + `pageMountManager.setCrossPageOwnersResolver((mountedPageIndices) => ownerPageIndices)`.

### 8.5 Option C가 자동 해결하는 항목

빈 프레임 placeholder 점선·히트/선택/리사이즈 핸들/커서/IME — 전부 소유 면 실제 요소에서 동작. **투영·히트 라우팅 구현 금지**(D-5).

---

## 9. 콘텐츠 무지 계약 구현 (rev 5 핵심 교정 — C-2/D-16/D-17/D-18, F-1/F-2/F-3)

### 9.1 해석 기하 1소스 + `gridCalculator` 일원화 (F-1·F-3 교정)

`FrameEngine`(`src/engine/frame-engine.ts`):

```ts
// 걸침 렌더 오버라이드 (DocumentEngine._resolveCrossPage만 주입/소거)
type CrossPageSpanOverride = {
  renderRect: MmRect;          // 소유-로컬 렌더 사각형
  spanWidthMm: number;         // == renderRect.width
  spanHeightMm: number;        // == renderRect.height
  totalColumns?: number;       // 정적 스팬 총단수 — 연속 균등 단의 N (§6.3, rev 7)
};

applyCrossPageSpan(span: CrossPageSpanOverride | null, ctx?: LayoutContext): boolean
// 1. 이전 this._crossPageSpan과 동등 비교 — 같으면 false 반환(no-op)
// 2. this._crossPageSpan = span; this._generation++; (단, this._dirty는 세우지 않음 — 스냅숏 경계 보존)
// 3. this._syncGridCalculatorForSpan() 실행:
//    existingGc.data = gcOptions 로 in-place 갱신 (frameEl._model === this._gridCalculator 참조 동일성 보존!)
//    - span?.composite 가 있으면: width = this.absWidth(spanWidthMm), columns = span.composite.widths.slice(), gap = span.composite.gaps.slice()
//    - span === null 이면: 선언 폭 및 선언 컬럼으로 복원
//    → GridCalculatorEngine(isFrame: true)이 첫 단에서 paddingLeft, 끝 단에서 paddingRight를 자동 차감하여
//      editableWidth == contentAbsRect.width(I-1) 및 Σ columnWidth + Σ gaps == editableWidth(I-2) 자동 성립!
// 4. 자식 콘텐츠 엔진 동기화(F-3):
//    - TextFrameEngine: _syncTextFrameForSpan() 호출(§9.2)
//    - ImageEngine: 재빌드 금지(pdf-gen의 releaseInlinedImageUris가 imgData.url을 비운 뒤에도 rgbaData 보존) —
//      imgEngine.contentAbsRect = this.contentAbsRect; imgEngine.absTransform = this.absTransformS; imgEngine.layout();
//    - TableEngine: te.layout(); te.buildCellFrameEngines(this, ctx);
```

- `absLeft`/`absTop`/`absWidth`/`absHeight`/`absRect`/`contentAbsRect`/`renderZIndex` — **해석값 반환**(스팬 활성 시 `renderRect` 기반, 아니면 선언 기반 — 현행 getter에 `_crossPageSpan` 분기만 추가).
- **왜 `gridCalculator`를 해석 폭(`spanWidthMm`)과 `composite`로 일원화하는가(F-1)**:
  1. `LayoutFrameElement._propagateInheritStyle()`(`frame.element.ts` L722)는 `childInheritStyle.parentWidth = this._model!.editableWidth`를 주입한다. `this._model`(`gridCalculator`)이 해석 폭이어야 `<x-layout-text-frame>`의 `:host` 폭(`this.absWidth`), `<x-layout-canvas>`, 인터랙션 레이어가 모두 스팬 전폭으로 일치한다.
  2. `LayoutTextFrameElement._layoutStructure()`(`text-frame.element.ts` L220–244)는 매 DOM 레이아웃마다 `this.parentModel.columnWidth`와 `this.parentModel.gaps`를 읽어 `TextFrameEngine`에 주입하거나, `totalParentWidth` 비율로 단 폭을 리스케일한다. `gridCalculator`가 복합 단을 보유하면 **`text-frame.element.ts`를 단 1줄도 수정하지 않고** Node와 DOM의 단 계산이 100% 일치한다.
  3. 중첩 프레임의 폴드 횡단 금지는 `resolveCrossPage`의 `isTopLevelOnPage`(`parent instanceof PageEngine`, §6.4 D5) 가드로 이미 차단된다.

### 9.2 텍스트 — 표준 채널 + 그리드 정렬 단(`isGridAligned`) 판별 (F-2 교정)

`FrameEngine._buildTextFrameEngine` 및 `_syncTextFrameForSpan`:

```ts
// 1. 그리드 정렬 단 vs 사용자 지정 단(예: draw-title의 column: 1, ColumnSettingDialog 커스텀 단) 판별:
//    - content.column === undefined 이면 그리드 정렬(isGridAligned = true)
//    - typeof content.column === 'number' 이면:
//      · content.column === 1 (단일 단 제목 프레임 draw-title 등): 스팬 여부와 무관하게 전폭 1단([gc.editableWidth], gaps: []) 유지!
//      · content.column > 1: 사용자가 명시 지정한 단 수이므로 gc.editableWidth를 content.column 등분
//    - Array.isArray(content.column) 이면 — 비교 대상 2종(2026-11-08 재검토 명확화):
//      · ① 현시점 this._gridCalculator.columnWidth (스팬 활성 시 = composite, 비활성 시 = 선언 단일 면 그리드)
//      · ② 선얭 단일 면 그리드의 columnWidth — 소유 면 페이지 그리드 columnWidth.slice(left, left + width)로 재파생
//        (또는 applyCrossPageSpan이 in-place 갱신 직전 값으로 메모해 사용 — 구현 편의 택일)
//      · 둘 중 **어느 하나**와 valueEqual이면 그리드 정렬(isGridAligned = true)로 간주하여 현재
//        this._gridCalculator.columnWidth / this._gridCalculator.gaps 로 갱신
//      · 둘 다 불일치(사용자 비균등 커스텀 폭)인 경우에만 비율 스케일링 유지
//      (이중 타깛 필요 이유: 비걸침 그리드 정렬 프레임은 기존 동작대로 저장 시 materialized 폭 배열로
//       round-trip한다. "저장 폭 배열 + 이후 걸침 전환" 조합에서 ①만 비교하면 커스텀 단으로 오분류되어
//       D-3 복합 단 계약을 위반한다 — ② 비교가 이를 정정한다.)
const column = isGridAligned ? this._gridCalculator.columnWidth : resolvedCustomColumn;
const gap    = isGridAligned ? this._gridCalculator.gaps        : resolvedCustomGap;
// TextFrameEngineData { column, gap, parentAbsRect: this.contentAbsRect, inheritStyle: { ...inherit, parentWidth: this._gridCalculator.editableWidth }, … }
```

- `TextFrameEngine`은 **파일 수정 없음**(`_applyColumnGapFromData`의 `column: number[]` + `gap: number[]` 기존 규약 그대로 소비). `setCrossPageColumns`/`clearCrossPageColumns`/`crossPageColumns` 금지.
- **1단 제목 프레임(`draw-title`, `column: 1`) 보호**: 걸침 제목 프레임을 그릴 때 `column: 1`이 유지되어 폴드 거터를 가로지르는 전폭 헤드라인으로 정상 렌더링된다(6단으로 쪼개지지 않음).
- `_dataInputEquivalent` 해시 게이트가 이미 `column`/`gap`/`parentWidth`를 포함(`text-frame-engine.ts` L5203–5204) → **캐시 무효화 자동**. 타이핑 prefix·IME·커서·히트·행두금칙·워드랩·탭·정렬 전 기계 무수정.

### 9.3 DOM 전파 (`frame.element.ts`)

- `_syncGridCalculatorData()`: `this._engine?.crossPageSpan?.composite`가 활성이면 `FrameEngine`과 동일하게 해석 폭 및 `composite.{widths, gaps}`를 사용해 `this._model.data`를 동기화한다.
- `_propagateInheritStyle()`: `this._model.editableWidth`가 이미 스팬 `contentAbsRect.width`이므로 `childInheritStyle.parentWidth = this._model.editableWidth` 그대로 정합된다.
- `refreshCrossPageLayout()`: 문서 레이아웃 ④-c에서 호스트 인라인 스타일(`width: ${this.absWidth}mm` 등)/보더/`_syncGridCalculatorData()`/`_propagateInheritStyle()` 재적용 후 자식 `<x-layout-text-frame>`의 `_layoutStructure()` 및 `scheduleRender()` 트리거. **이 메서드는 커밋 후에만 호출** — 제스처 rAF에서 호출 금지(C-3).

### 9.4 이미지/표 — 콘텐츠 엔진 변경 0

실측: `_buildImageEngine`는 `imgEngine.contentAbsRect = this.contentAbsRect`만 소비, `_buildTableEngine`는 부모 엔진(`this.contentAbsRect`) 참조로 기하 파생. Step ②-e의 `applyCrossPageSpan`이 `contentAbsRect` 갱신 후 in-place 재레이아웃을 호출하므로 **콘텐츠 엔진 파일(`image-engine.ts`, `table-engine.ts`)은 열지도 않는다**. 이미지 contour 좌표 병진(오버랩)은 주입 계층(`ForeignOverlapSource`)의 책임(§11.4).

### 9.5 직렬화 경계 (D-18 — **필수 가드** · rev 7 일반화: 스팬 상태 무관 항상 복원)

**유출 경로(엔진-우선 규칙 기준 실측)**: `FrameEngine.extractData`는 children을 `...this._data` spread가 아니라 **자식 엔진의 `extractData`에서 조립**한다(`frame-engine.ts` L161–169). `TextFrameEngine.extractData`는 항상 `column: this._columnWidths, gap: this._gaps`(구체화된 숫자 배열)를 반환한다(`text-frame-engine.ts` L6199–6200). 구체화 배열이 재주입에 유입되면 DOM 텍스트프레임 요소의 `column` 프로퍼티가 배열로 구체화되어 **그리드 정렬(`column === undefined`)이 영구 소실**한다 — rev 6 가드가 `_crossPageSpan !== null`일 때만 작동해 **수렴(일반) 상태 추출이 이동 커밋 재주입으로 유입되면 재스팬 후 모든 레이아웃이 오염 배열 기준 재스케일로 텍스트를 소유 면 폭으로 압축**했다(B-30, 사용자 증상: 이동 후 텍스트 소유 면 제한·재오픈하면 정상).

**가드 — 부모(`FrameEngine`) 경계 치환 (rev 7: 스팬 상태 무관)**: `TextFrameEngine`은 무지를 유지하고(C-2), **`FrameEngine`이 빌드 시 선언 단 의도를 메모하고 추출 시 항상 복원**한다:

```ts
// FrameEngine._buildTextFrameEngine(content=선언 TextFrameData, …) 최초 빌드 시:
// content.column이 그리드 정렬(§9.2 판별 — undefined 또는 ①/② 비교 일치)이면 undefined로 정규화 메모,
// 사용자 지정(예: column: 1 또는 커스텀)이면 그 값을 그대로 메모:
this._declaredTextGeometry = {
  column: isGridAligned ? undefined : content.column,
  gap: isGridAligned ? undefined : content.gap,
};

// FrameEngine.extractData의 children 조립 시 (rev 7: 스팬 상태 무관):
if (this._childTextFrameEngine && this._declaredTextGeometry) {
  extracted = {
    ...extracted,
    column: this._declaredTextGeometry.column,
    gap: this._declaredTextGeometry.gap,
  };
}
```

- 또한 정적/절대 프레임이 **일반 ↔ 걸침 전환 또는 좌/우 리사이즈**될 때(`encodeSpanResizeRight`, `encodeSpanResizeLeft`, `encodeSpanFromProperty`), 자식 텍스트의 `column`이 기존 그리드 정렬 배열이었다면 인코더가 자식 텍스트 데이터의 `column: undefined, gap: undefined`로 초기화하여 새 그리드(단일 면 또는 새 스팬)의 단을 깨끗하게 상속받게 한다.
- 비스팬 프레임은 치환 없이 현행 동작 그대로(byte-identical).
- **검증 게이트**(G-8, §16): 저장→로드→재저장·undo→descriptor 소거·1단 제목(`column: 1`) 걸침 왕복 시나리오에서 선언 `column`/`gap` 보존 및 composite/거터 gap 무유입을 단언. **R1 필수 항목.**

### 9.6 기하 정합 불변식 (전 회귀 상시 탑재)

- **I-1**: 모든 스팬 프레임 — `contentAbsRect.width == spanWidthMm − (paddingLeft+paddingRight)` ∧ `absRect == renderRect`.
- **I-2**: 모든 스팬 텍스트 — `Σ columnWidths + Σ gaps(마지막 제외) == contentAbsRect.width` (패딩이 있는 스팬 프레임 포함).
- 위반 시 즉시 fail — 어느 경로에서 동기가 깨졌는지 1초 내 노출.

---

## 10. 편집 (rev 5 전면 재작성 — 화면좌표 휴리스틱 폐지 & 왜곡 없는 박스 프리뷰)

### 10.1 제스처 중 허용/금지 매트릭스 (C-3/D-19, F-6 교정)

| 제스처 | rAF에서 허용 | rAF에서 금지 | 커밋(mouseup) |
|---|---|---|---|
| insert 드래그 | 프리뷰 div 갱신(§10.2, `encodeSpanInsert` + `resolveCrossPage` 결과 사각형 표시) | 데이터·descriptor 변이, 문서 레이아웃 | `encodeSpanInsert` → `appendChildData` → T1 |
| move 드래그 | 기존 크로스페이지 드래그 기계(translate + 교차하는 모든 면에 `TransientOverlay` 주입 + `renderForDrag`) + **스팬 전환 구간의 단일 스팬 콘텐츠 재래핑**(`applyCrossPageSpan` + `refreshCrossPageLayout` — resize와 동일, B-40) | 데이터 변이, descriptor 소거, `_resolveCrossPageDrop` 같은 휴리스틱 판정, 문서 레이아웃 | `encodeSpanDrop` → 재부모/재인코딩 → T2 |
| resize 드래그 | **인라인 박스 기하 프리뷰**(§5.3 인코더 + `resolveCrossPage`로 계산한 소유-로컬 mm 사각형을 호스트 `style.left/top/width/height`에 직접 반영 — 엔진/자식 무개입) | **호스트 `transform: scaleX/scaleY`(핸들/라벨/글리프 왜곡 및 center origin 양방향 팽창 금지 — F-6)**, descriptor 변이, `applyCrossPageSpan` per-rAF, 문서 레이아웃, 자식 `layout()` | 인라인 프리뷰 스타일 정리 후 §5.3 인코더 결과 → setter/재부모 → T3 |

> **왜 `scaleX/scaleY` 대신 인라인 박스 기하 프리뷰인가(F-6)**: `<x-layout-frame>`은 `:host`에 `transformOrigin: 'center center'`(`frame.element.ts` L563)가 설정되어 있고 Shadow DOM 내부에 `.resize-handle`(8×8px 원), `.type-label`, `[border]` 및 자식 캔버스를 포함한다. `:host`에 `scaleX`를 걸면 양옆으로 동시에 늘어나며 핸들·라벨·테두리·텍스트가 찌그러진다. 반면 `SpanGeometryService` 인코더 + `resolveCrossPage`로 구한 해석 사각형(소유 면 기준 `leftMm`, `topMm`, `widthMm`, `heightMm`)을 `:host`의 `style.left`/`style.top`/`style.width`/`style.height`에만 직접 쓰면(프레임 프로퍼티 setter 호출 없음):
> 1. 엔진 데이터(`_data`, `crossPage`) 변이 0회 · `DocumentEngine.layout()` 0회 · 문단 재래핑 0회(C-3 충족).
> 2. 핸들(8×8px), 테두리 두께, 라벨 배지가 1:1 정배율로 깨끗하게 유지되며 우측/좌측 스냅 단 경계가 커밋될 위치와 100% 일치(C-5 WYSIWYP 충족).
> 3. `Escape` 취소 시 저장해둔 시작 인라인 스타일로 즉시 복원 가능 — **임시 `setSpanActive` 토글도 함께 원복**한다(§10.3).

### 10.2 insert (`insert-controller.ts` — 재작성)

1. `mousemove`: px→행-로컬 mm 변환(드래그 시작 면 origin + ` buildRowTable` 오프셋) → `encodeSpanInsert` 호출 → 반환된 `SpanPlacement`의 `frameData`를 `resolveCrossPage`에 통과시켜 얻은 렌더 사각형(`renderRect`)을 px로 변환해 프리뷰 div에 적용. **프리뷰는 커밋의 미래다**(C-5).
2. 행 클램프: 드래그 사각형을 시작 면이 속한 스프레드 행의 좌우 경계(`[rowPages[0].leftMm, rowPages[last].leftMm + rowPages[last].widthMm]`)로 클램프.
3. `mouseup`: `encodeSpanInsert` 결과가 `null`(단일 면) → 기존 일반 insert 경로 그대로. 스팬 → 소유 면(`ownerPageNumber`)에 `appendChildData(frameData)`(descriptor·`zIndex >= 1` 포함) → **T1(`documentElement.layout()`)**.
4. 높이 스냅: static 라인 양자화·최소 1라인(§5.2). 가로 드래그 height≈0 함정(1차 회고 §4-3)은 정규화+최소 1라인으로 봉쇄.

### 10.3 resize (`layout-edit-controller.ts` — 재작성)

- **단일 면 내 비걸침 리사이즈**: 시작 시 `frame.crossPage`가 없고 드래그 끝점이 소유 면 내부에 머무는 동안에는 기존 단일 면 리사이즈 동작을 그대로 유지한다.
- **걸침 리사이즈(시작부터 `frame.crossPage` 활성이거나 드래그 끝점이 면 경계를 넘을 때)**:
  - `rAF`: `encodeSpanResizeRight` 또는 `encodeSpanResizeLeft` + `resolveCrossPage`로 계산된 렌더 사각형을 소유 면 기준 `style.left`/`style.top`/`style.width`/`style.height`에만 적용(소유 면에 `setSpanActive(true)` 임시 활성화하여 우측 면으로 넘쳐 보이게 함). 임시 `setSpanActive(true)`는 시각 토글일 뿐 파생 상태다 — **제스처 취소(ESC)·중도 실패 시에는 제스처 시작 시점에 저장해둔 이전 값으로 즉시 원복**한다. 커밋 없는 취소 후 containment가 완화 상태로 잔존하면 다음 문서 레이아웃 ④-a가 재평가하기 전까지 UI가 스팬 상태로 오보인다(G-1 단언 항목).
  - **우측 커밋(`mouseup`)**: `encodeSpanResizeRight`(§5.3) 결과를 프레임에 반영. 끝점이 소유 면 내로 들어왔으면 `frame.crossPage = undefined` + 소유 면 그리드 `width` 적용(명시적 전환) → **T3**.
  - **좌측 커밋(`mouseup`)**: `encodeSpanResizeLeft` — 소유 면이 변경된 경우(D-9) 기존 소유 면에서 `removeChildData` 후 새 소유 면에 재인코딩된 `frameData`를 `appendChildData`로 재부모화(실패 시 기존 `_tryReparent` 롤백 기계로 원상 복구) → **T3**.
  - **상/하**: 높이만 변경, `crossPage` descriptor 불변 → **T3**.

### 10.4 move/drop (`layout-edit-controller.ts` — 재작성)

- **드래그 중(`rAF`)**: 기존 크로스페이지 드래그 기계(`translate` + `TransientOverlay` 주입 + `renderForDrag`)를 그대로 사용하되, 드래그 중인 프레임(단일 면 프레임이든 스팬 프레임이든)의 행-로컬 AABB와 교차하는 **같은 행의 모든 면**에 각 면 로컬 오프셋으로 병진된 `TransientOverlay`를 주입한다(기존처럼 커서 아래 1개 면에만 주입하면 스팬 프레임 이동 시 걸친 면의 텍스트가 실시간 회피하지 않는 문제 해결).
- **드래그 중 콘텐츠 프리뷰(B-40)**: 드래그 프레임이 스팬 배치로 전환/이동되는 구간(`_spanDragPreviewRect`가 `override` 반환)에서는 resize와 동일하게 `_applySpanContentPreview`(`applyCrossPageSpan` + `refreshCrossPageLayout`)로 **내부 하위 프레임·텍스트·표·이미지를 예정 스팬 폭으로 실시간 재래핑**한다. 자식 텍스트의 오버랩 회피는 `applyCrossPageSpan` → `overlayElements`(z-index 우선순위) 경로로 함께 재주입된다. 스팬 커밋이 아닌 드롭(일반 move/reparent)·ESC·중도 실패에서는 시작 시점에 캡처한 `spanStartOverride`(스팬이면 그 커밋 기하, 비스팬이면 null)로 복원해 잔여 오버라이드가 프레임을 스팬으로 계속 렌더하는 것을 막는다.
- **드롭(`mouseup`)**: `encodeSpanDrop` — 드롭 사각형이 같은 행의 2개 이상 면과 실질 교차(교차 폭 > 1mm)하면 스팬 배치(소유 면 = 최좌측 교차 면, 기하 재인코딩), 1개 면 내부에 포함되면 일반 배치(이때만 `crossPage` descriptor 소거 — 명시적 전환). **mm 정확 판정이므로 세로 중앙 프레임에서도 판정 실패가 절대 발생하지 않는다**(증상 ③ 봉쇄). 적용 후 **T2**.

### 10.5 속성 UI 전환 (`apps/layout-ui` — D-15)

`frame-style-dialog.tsx`: `destCount !== null` 게이트를 **제거** — 모든 면 직속 static/absolute 프레임에 "건넌 면/건넌 단/건넌 폭" 입력 노출(피처 플래그 ON 시). `layout-editor-utils.ts`: `applyPopoverFrameStyle`의 `if (cp !== undefined)` 가드 제거 — `0→N`은 `encodeSpanFromProperty` 규칙으로 descriptor 생성(`left + width = columnCount` 정규화 포함), `N→0`은 소거, 수치 변경은 갱신. 적용 후 **T5**.

---

## 11. 오버랩 — 통합 쌍 처리 + `FrameEngine.overlayElements` 단일 경로 (R2 단계, F-4 교정)

### 11.1 규칙 (rev 3 §7 승계 — 양방향 대칭 공식)

> "모든 텍스트 프레임(및 표 셀·중첩 프레임 내부 텍스트)은, z가 자신보다 **엄격히 높은** 교차 프레임을 피해 흐른다 — 면 소속 무관." 동일 z 타이 무회피(계약 문서화).

같은 스프레드 행에 속한 임의의 두 면 $P_a, P_b$ ($a \ne b$, 행 테이블 좌측 좌표 $X_a = \text{leftMm}(P_a),\ X_b = \text{leftMm}(P_b)$)에 대해:
- $P_b$ 소속 직속 프레임 $U$의 행-로컬 수평 구간은 $[X_b + U.\text{absLeft},\ X_b + U.\text{absLeft} + U.\text{absWidth}]$ (회전 프레임은 회전 AABB 기준).
- 이 구간이 $P_a$의 물리 수평 구간 $[X_a,\ X_a + P_a.\text{widthMm}]$ 또는 $P_a$ 소속 프레임 $T$의 행-로컬 수평 구간 $[X_a + T.\text{absLeft},\ X_a + T.\text{absLeft} + T.\text{absWidth}]$와 교차하고, $U.\text{textWrapMode} \ne \text{'none'}$이며 $U.\text{renderZIndex} > T.\text{renderZIndex}$인 $T$가 $P_a$에 하나라도 존재하면:
- $U$를 $P_a$ 로컬 좌표계로 $\Delta x = X_b - X_a,\ \Delta y = 0$만큼 평행이동한 `new ForeignOverlapSource(U, X_b - X_a, 0)`를 $P_a$의 `foreignOverlays` 목록에 등록한다(`(P_a, U.id)` 기준 중복 제거).
- **이 단일 대칭 공식 하나로 3가지 교차 조합이 모두 해결된다**:
  1. **정방향(소유 면 $P_0$의 스팬 프레임 $U \to$ 걸친 면 $P_m$의 로컬 텍스트 $T$)**: $\Delta x = X_0 - X_m < 0$.
  2. **역방향(걸친 면 $P_m$의 고-z 프레임 $U$[광고/사진 등] $\to$ 소유 면 $P_0$의 저-z 스팬 텍스트 프레임 $T$)**: $\Delta x = X_m - X_0 > 0$. ($T$는 $P_0$에서 전폭으로 그려지므로 $P_m$ 위의 광고/사진 $U$가 $+ (X_m - X_0)$ 오프셋으로 $P_0$의 `foreignOverlays`에 주입되어야 $T$의 $P_m$ 쪽 단들이 광고/사진을 정확히 피한다!)
  3. **스팬 × 스팬($P_a$ 소유 스팬과 $P_b$ 소유 스팬)**: z가 높은 스팬이 낮은 스팬의 소유 면에 주입됨.
  4. 같은 소유 면($a === b$) 형제끼리는 기존 `this._parent.childFrameEngines`가 처리하므로 배제.

### 11.2 토폴로지 캐시 (rev 4 승계 — 성능 봉쇄)

```
_spanTopologyVersion: number   // 행 내 스팬/고-z 프레임 시그니처 {(frameId, ownerPageIdx, pageIndices[], renderZIndex, textWrapMode)} 변경 시 ++
_buildForeignOverlays():
  - 실행 조건: hadSpans(sticky) || hasSpans (D-20) — presence-gate 금지
  - 시그니처 불변(리사이즈·이동으로 rect만 변화) → 후보 쌍 목록 재사용, 교차/오프셋만 갱신
  - 시그니처 변경(스팬 생성/소거/소유 변경/z 변경) → 행 단위 쌍 재열거
```
면별 **diff 적용**: 각 `PageEngine`의 이전 `foreignOverlays` 목록(`(sourceFrameId, dx, dy, sourceGen)`)과 비교해 실제 변경된 면만 `pageEngine.setForeignOverlays(nextList)` 호출 → `PageEngine._generation++` 및 해당 면 텍스트 프레임만 정밀 재래핑. 마지막 스팬이 소거되면 이전에 `foreignOverlays`를 가졌던 모든 면에 빈 배열 `[]`을 주입하고 `hadSpans = false`로 리셋(유령 회피 원천 봉쇄 — 증상 ⑤).

### 11.3 합성 소스 (`ForeignOverlapSource` — `TransientOverlay` 재사용, rev 6 전면 교정)

> **선례**: `PageEngine.setTransientOverlays(overlays: FrameEngine[])`(`page-engine.ts` L346–357)는 이미 "원 페이지에 남아 있는 프레임을 대상 페이지 로컬 rect로 본 뷰"를 **`FrameEngine`으로 캐스팅해** 보관한다. `transient-overlay.ts` 파일 헤더(L19–20)가 이를 명문화한다: *"실제로는 `FrameEngine` 타입으로 캐스팅되어 `overlayEngines` 배열에 주입된다."* `ForeignOverlapSource`도 새 인터페이스를 만들지 않고 **이 선례를 그대로 쓴다** — `OverlayEngineItem` 같은 타입은 코드베이스에 존재하지 않는다(F-9).

- 구현: `new TransientOverlay(sourceFrameEngine, ownerRectTranslatedToTargetPage) as unknown as FrameEngine`
  - `absRect` = 병진된 대상 면 로컬 rect (생성자 인자)
  - `absTransformS` = 소스에서 파생, `rotatedAabbOf()` = `rotatedAabb(this.absTransformS, this._rect)`(`transient-overlay.ts` L198–203) → **회전 소스 병진 AABB 자동 정합**. 별도 재앵커링 행렬 메서드(`_computeMovedTransformS`)는 만들지 않는다 — 그런 메서드는 존재하지 않는다(F-12).
  - `contentType` / `contentElement` = 소스 위임. 이미지 프레임이면 `TransientImageOverlay`가 `displayRect`를 `(+dx, +dy)` 병진 → `ImageEngine` 무수정 contour wrap.
- **필수 보강 2건 — 현행 `TransientOverlay`에 없으며, 이대로 주입하면 전량 탈락/크래시한다(F-10)**:
  1. `get zIndex() { return this._source.renderZIndex }` — `overlayElements`의 `filter(e => e !== self && e.zIndex > this.zIndex)`(L858)에서 `undefined > n`은 `false`이므로 **주입분이 전부 제외**된다. **위임 대상은 선언 `zIndex`가 아니라 `renderZIndex`다** — §11.1의 쌍 열거가 `renderZIndex` 비교로 쌍을 승인하므로, 필터가 선언값을 읽으면 승인된 쌍이 이중 게이트에서 조용히 탈락한다(선언 z 0 스팬 소스 vs z 0 소비자: 열거 `1 > 0` 승인 → 필터 `0 > 0` 탈락 — 걸침 오버랩 "간헐적" 버그의 정확한 재생산 경로). D-12의 `Math.max(1, …)` 강제는 이 위임으로 자동 반영된다(래퍼 자체에 별도 필드를 두지 않는다 — `renderZIndex`는 R1 §9.1에서 `FrameEngine`에 추가된다). (`transientOverlays` 채널은 `overlayElements`를 경유하지 않아 지금까지 드러나지 않았을 뿐이다.)
  2. `get childEngines()` — `contentType === null`(내부에 텍스트 프레임을 감싼 컨테이너 프레임) 분기가 `e.childEngines.find(...)`(L870)를 호출한다. 위임이 없으면 크래시한다.

### 11.4 주입 경로 — `FrameEngine.overlayElements` 단일 게이트웨이 (F-4 핵심 교정 + rev 6 타입 교정)

> **금지**: `TextFrameEngine.updateOverlayContext`에 직접 append하는 별도 배관을 만들지 않는다(브라우저 `text-frame.element.ts`의 `render()` L452가 `parentFrameEngine.overlayElements`로 덮어써서 즉시 증발함 — F-4).

**단일 게이트웨이**: `FrameEngineParent`에 선택 필드 1개를 추가하고 `frame-engine.ts` L835 getter에서 병합한다. **`instanceof PageEngine` 금지** — 순환 import를 만들고, 현행 덕타이핑 규율(`this._parent.isDocument`, L842)을 깬다(F-11).

```ts
// src/engine/types.ts — FrameEngineParent (L230–250) 에 1줄 추가
readonly foreignOverlays?: readonly FrameEngine[];   // PageEngine만 제공. 문서/프레임은 미제공(undefined)

// src/engine/frame-engine.ts — overlayElements (L835)
const siblingFramees = this._parent.childFrameEngines;                        // 기존 라인 유지
const foreign = this._parent.foreignOverlays ?? [];                           // 신규
let siblingGenSum = 0;
for (const s of siblingFramees) siblingGenSum += s._generation;               // foreign은 합산 대상 아님
const parentOverlay = this._parent.isDocument ? null : this._parent.overlayElements;  // 기존 라인 유지 (중첩 상위 전파 보존)
...
let overlay = [...siblingFramees, ...foreign].filter(e => e !== self && e.zIndex > this.zIndex);
```

- `siblingGenSum`은 **`childFrameEngines`만** 합산한다(전부 `FrameEngine`). `foreignOverlays` 무효화는 `setForeignOverlays`의 `_generation++` → `_overlayParentGen` 비교로 이미 성립하므로 별도 캐시 키가 불필요하다.
- **`parentOverlay` 분기를 삭제하지 않는다.** 문서의 폴백(`this._parent?.childFrameEngines ?? []`)으로 대체하면 중첩 컨테이너 프레임의 상위 오버레이 전파가 회귀한다.
- `PageEngine.setForeignOverlays(overlays)` → `this._foreignOverlays = overlays; this._generation++;`
- 다음 **모든 소비자 경로가 로직 0줄 수정**으로 자동 작동한다(타입 확장 0건 — §11.3의 캐스팅 선례):
  1. Node/엔진 경로: `PageEngine._refreshTextFrameOverlays()` (`page-engine.ts` L1189)
  2. DOM 구조 경로: `LayoutTextFrameElement._layoutStructure()` (`text-frame.element.ts` L195)
  3. DOM 렌더 경로: `LayoutTextFrameElement.render()` (`text-frame.element.ts` L452)
  4. 표 셀 내부 텍스트 경로: `TableCellEngine.overlayElements` (`table-engine.ts` L295–299)
  5. 중첩 컨테이너 프레임 내부 경로: 자식 `FrameEngine.overlayElements` (`frame-engine.ts` L842)
- **R2 확인 항목**: `frame.element.ts` L1449–1451 `get overlayElements()`는 엔진 항목을 DOM 요소로 해석해 "재렌더 대상 수집"에 쓴다. 래퍼(`TransientOverlay`)는 대응 DOM 요소가 없으므로 **매핑 실패 시 크래시 없이 조용히 무시**되어야 한다(단언 항목으로 고정).

---

## 12. 인쇄 — 통일 스니펫 (R3 단계, rev 3 §9 승계 · 자급자족 명세)

- **파이프라인**: 레지스트리(`PageEngine.crossPageInbound`)에 등록된 스팬 프레임마다 스팬 전폭(회전은 로컬 선언 폭) 서브-PDF 1개(`spanSnippets`)를 생성하고, 각 관여 면 PDF의 물리 페이지 경계(`[0, 0, pageWidthPt, pageHeightPt]`)로 클립하여 해당 면 로컬 좌표(`renderRectLocal`)에 `drawPage`로 스탬핑한다. 비걸침 문서는 현행 코드와 **byte-identical**.
- **면 경계 클립 = 유일한 면 분리 지점 (rev 7 명문화)**: 화면(연속 공간)의 진실을 인쇄는 물리 면 경계로 자른다 — **거터 영역에 놓인 콘텐츠(텍스트 포함)는 해당 물리 면에 출력되지 않는다**. 거터를 건너뛰는 단 간격 주입은 폐지됐으므로(D-14 rev 7), 폴드를 가로지르는 단이 인쇄에서 면 경계에서 잘리는 것은 사용자 책임 영역이다(연속 공간을 요구한 설계 선택).
- **`PageEngine.printPostData`**: `crossPageInbound`에 등록된 스팬 프레임은 소유 면의 일반 `printPostData` 아이템 배열에서 제외하고 별도 `crossPageSnippets` 메타데이터로 추출한다(중복 출력 방지).
- **`apps/pdf-gen/src/document-pdf/`**:
  1. `extract-post-data.ts`: 페이지별 `releaseInlinedImageUris(page)` 호출 시, 걸침 이미지 프레임의 `rgbaData`는 이미 Step ①에서 디코딩되어 `ImageEngine`에 보존되어 있으므로 안전하다(단, Step ②의 `applyCrossPageSpan`은 절대 `_buildImageEngine`을 재호출하지 않는다 — F-3). 스팬 프레임의 `PostDataItem[]`(배경·테두리·텍스트·이미지·표)과 관여 면별 배치 정보(`pageNumber`, `zIndex`, `localLeftMm`, `localTopMm`, `widthMm`, `heightMm`, `rotationDeg`)를 수집한다.
  2. `render-pdf.ts`: 기존 페이지 아이템 드로우 루프를 `drawPostDataItems(pdfDoc, targetPage, items, pageHeightMm, resources)` 헬퍼로 추출한다. 스팬 프레임은 크기 `spanWidthMm × spanHeightMm`인 임시 1페이지 `PDFDocument`에 `drawPostDataItems`로 그린 뒤 `Uint8Array`로 직렬화하고, 각 청크(`chunkPages`)에서 관여 면을 그릴 때 일반 아이템과 스팬 스니펫을 `zIndex` 오름차순으로 병합하여 `pushGraphicsState() → rectangle(0, 0, pageW, pageH) → clip() → endPath() → drawPage(embeddedSnippet, { x, y, width, height, rotate }) → popGraphicsState()`로 출력한다.

---

## 13. 스레딩 (rev 3 §11 승계)

thread 엔진/자동 체인 스플리터 **변경 금지**. 스레딩 엔진은 용량 계산을 프레임 엔진에 위임하므로, 걸침 텍스트는 "복합 단이 주입된 넓은 텍스트 프레임"으로 자동 동작. 요구사항은 §7.1 순서(② `applyCrossPageSpan` 복합 단 반영 → ③ `_layoutThreads` 배분) 하나. 필수 테스트 5시나리오(`verify-cross-page-threading.mjs`): 노말→걸침 체인 / 걸침→노말 / 자동 체인에 걸침 본문 포함 / 걸침 프레임 타이핑(prefix 캐시) / 걸침 스레드 print 패리티.

---

## 14. 회전 — 자동 걸침 (R4 단계, rev 3 §8 승계)

R-1 쿼드 2+ 면 교차 시 descriptor 없이 레지스트리 자동 등록 · R-2 소유 면 = 선언 부모 면 · R-3 정적 회전 텍스트는 프레임 로컬 선언 단(D-3 예외) · R-4 폭 오버라이드 없음(선언 사각형+CSS 회전) · R-5 descriptor 보유 프레임에 rotation 설정 → descriptor 소거+warn(§6.4 D3) · R-6 인쇄 회전 배치(§12) · R-7 리사이즈는 기존 회전 AABB 기계 재사용, 소유 변경은 move만.

---

## 15. 구현 페이즈 (R0~R4 — 각 페이즈 = 독립 커밋 + 검증 통과 + dist 규율)

| 페이즈 | 범위 | 출구 기준(§16 게이트) |
|---|---|---|
| **R0** | 배관: 피처 플래그(D-21) + `CrossPageDescriptor` 타입 + 본 문서 AGENTS.md 등록 + 빌드 스탬프 스크립트(§18) | 플래그 OFF에서 snapshot byte-identical + 전 기존 verify green |
| **R1** | `cross-page-geometry.ts`(§5 전체) + 해석기(§6) + 레지스트리(§4.3) + `_resolveCrossPage`(§7.1-②, 플래그 연동) + Option C 렌더(§8 전체: `setSpanActive`·④-a/b/c/d·pin·오버플로 표시 교정·A1~A8) + 콘텐츠 무지 구현(§9 — `applyCrossPageSpan`·GC 일원화·`isGridAligned`·§9.5 직렬화 가드) + **4경로 편집 전체**(§10 — insert/resize/move/속성UI 전환) | G-1~G-4, G-8 + A1~A8 + 렌더 브라우저 검증 + 기존 코퍼스×스팬 픽스처 전 green |
| **R2** | 오버랩: `_buildForeignOverlays`(양방향 대칭 공식·토폴로지 캐시·sticky·diff) + `FrameEngine.overlayElements` 게이트웨이 연동(§11) | G-5(부정) + G-6(성능: 제스처 중 layout 0회·재열거 0회) + 정방향/역방향/스팬×스팬/표 셀 내부 회피 검증 |
| **R3** | 인쇄 스니펫(§12) + `pdf-gen` 테스트 | 스니펫 전 타입 산출 + **비걸침 인쇄 byte-identical** + 청크 안전 + 이미지 contour `rgbaData` 보존 |
| **R4** | 회전 자동 걸침(§14) + D3 + 오버랩 회전 소스(§11.3 재앵커) + 스레딩 5시나리오(§13) | 회전 쿼드 2면 등록·스니펫 회전 크롭·스레딩 green |
| **출시** | layout-ui 피처 플래그 ON + 실앱 검증(G-7) | G-7 전 항목 |

각 페이즈 시작 전 본 문서 해당 § 재독. **layout-element 변경이 layout-ui에 필요한 모든 페이즈는 dist 재빌드(`pnpm build`) 후 빌드 스탬프 확인(§18)**.

---

## 16. 검증 매트릭스 (C-6 — fidelity 게이트)

스크립트 관례: Node `npx tsx scripts/verify-*.mjs`, 브라우저는 Playwright+vite 자체 스폰. 테스트 문서: 2/3/4면 스프레드(`pageStart: 'right'` 0행 빈 슬롯 포함) + 상이한 column/padding 조합 + 프레임 좌우 패딩(`paddingLeft/Right > 0`) + 1단 제목(`column: 1`) + 세로 중앙 배치 프레임 + 드래그 방향 4사분면.

| 게이트 | 내용 | 위반 시 |
|---|---|---|
| **G-1 기하 속성** | 무작위 드래그 사각형 수천 개(방향×시작 사분면×세로 위치×면 수×`pageStart`) × position 2종: `프리뷰 rect == 커밋 렌더 rect`(**mm 동등** — px 동등이 아니다. 화면 표시값 비교가 필요하면 ppm 반올림 허용오차 ≤1px를 적용하며, 이는 §5.1의 "mm 공간은 정확" 규율과 정합한다), `렌더 rect ⊇ 드래그 rect`, 스냅 점프 ≤ 1단, 상방향/하방향 드래그 결과 동등. **리사이즈 ESC 취소**: 인라인 프리뷰 스타일·임시 `setSpanActive` 토글이 시작 상태로 원복됨을 단언(취소 후 완화 containment 잔존 0건) | R1 출구 불가 |
| **G-2 전환** | 4경로 각각 일반↔걸침 왕복: descriptor·렌더·undo 스냅숏 동등. **"전환 시도 후 descriptor가 사라져 있으면" 실패**(부작용 소거 봉쇄) | R1 출구 불가 |
| **G-3 콘텐츠 동등** | 같은 총폭·같은 컬럼 폭 배열의 일반 프레임 vs 걸침 프레임(패딩 유/무, 본문 다단 및 `column: 1` 제목 프레임 포함): 텍스트/이미지/표 렌더링 **완전 동등**(rev 7 — 거터 gap 분배 차 허용 폐지, 연속 균등 단은 일반 프레임과 동일 구성이므로 잔차가 없다) | R1 출구 불가 |
| **G-4 회귀** | ① 기존 verify 전 스크립트 green(현재 scripts/ 전체) — **move/drop 경로의 최근접 회귀이므로 `scripts/verify-crosspage-gutter.mjs`(스프레드 거터 통과 중 드래그 상태 오염)와 `scripts/repro-crosspage-loss.mjs`(실 저장본 4면 드랍 유실 추적)를 이름으로 명시 실행** ② 비걸침 문서 snapshot-layout byte-identical ③ **기존 텍스트/이미지/표 코퍼스를 "부모가 걸침인 프레임" 픽스처로 수정 없이 재실행** — 콘텐츠 무지의 구조적 증명 | 매 페이즈 |
| **G-5 부정 & 양방향 오버랩** | ① 스팬 생성→삭제: inbound 0건·foreign overlay 0건·텍스트 회피 원복(마지막 스팬 소거 시 sticky 클린업 단언) ② 정방향(1면 스팬→2면 텍스트) + **역방향(2면 고-z 광고/이미지→1면 저-z 스팬 텍스트)** + 표 셀 내부 텍스트 회피 + DOM `render()` 후 회피 유지 단언 ③ 해석 불가 descriptor는 일반 프레임 폴백 | R2 출구 불가 |
| **G-6 성능** | ① 제스처(리사이즈 3초) 중 `DocumentEngine.layout()` 호출 **0회**(계측 카운터), 커밋 시 **1회**, 리사이즈 중 핸들/라벨 스케일 왜곡 0 ② 100문단+스팬1 문서: 프레임 p95 < 16.7ms ③ 토폴로지 불변 시 쌍 재열거 0회 ④ 플래그 OFF/비걸침 문서 0비용 | R2 출구 불가 |
| **G-7 실앱** | layout-ui(dist 빌드 스탬프 일치 자동 확인) Playwright: insert→전환 4경로→속성 변경→저장/로드→인쇄 미리보기, 콘솔 무에러 | 출시 불가 |
| **G-8 round-trip** | 저장→로드→재저장·**undo→descriptor 소거**·**스팬 리사이즈 후 재추출**·**`column: 1` 제목 걸침 추출** 시나리오: descriptor 보존·선언 `column`/`gap` 보존·composite/거터 gap 무유입(§9.5 가드)·undo 복원 후 문서 레이아웃 재해석 단언(§7.2) | R1 출구 불가 |

---

## 17. 소스 파일별 작업 지도 (어디에 무엇을 코딩할지)

### 17.1 `packages/layout-element`

| 파일 | 작업 | 내용 |
|---|---|---|
| `src/engine/cross-page-geometry.ts` | **신규** | §5 전체: `buildRowTable(docMeta, pages)`(`_layoutPageOrder` 슬롯 피치 일치)/`rowPagesOf`/`pageAtRowX`/정규화/`encodeSpanInsert·ResizeRight·ResizeLeft·Drop·FromProperty`/스냅. 순수 mm 함수. |
| `src/engine/cross-page-span.ts` | **신규** | §6 전체: `resolveCrossPage`/`resolveRotatedCrossPage`/소거 규칙 D1~D5. (rev 7: 복합 단 계산 폐지 — 연속 균등 단은 §6.3/`_spanGridOptions`로 이관) |
| `src/types/layout/frame.type.ts` | 수정 | `CrossPageDescriptor` 타입(§4.1) 및 `FrameData.crossPage?: CrossPageDescriptor`. |
| `src/engine/document-engine.ts` | 수정 | §7.1-② `_resolveCrossPage`(플래그 게이트·sticky·토폴로지 버전) + 레지스트리 + `applyCrossPageSpan` 호출 + R2 `_buildForeignOverlays`(양방향 대칭 공식) + 변경 면 `refreshOverlaysAfterCrossPage()`. |
| `src/engine/page-engine.ts` | 수정 | §4.3 `crossPageInbound` 레지스트리 필드 + §11 `foreignOverlays` 필드·`setForeignOverlays`(`_generation++` 포함, 원소는 `TransientOverlay` 래퍼) + `refreshOverlaysAfterCrossPage()` + §12 `printPostData`에서 스팬 직접 emit 분리. |
| `src/engine/frame-engine.ts` | 수정 | §9.1: `CrossPageSpanOverride`·`applyCrossPageSpan`(`_generation++`, `_gridCalculator` in-place 갱신, 자식 엔진 동기화)·abs 계열 해석값 반환·`renderZIndex`·`isGridAligned` 기반 연속 균등 단/`column: 1` 처리(§9.2)·**§9.5 직렬화 가드**(`_declaredTextGeometry` 메모 + `extractData` 치환)·**§11.4 `overlayElements`에 `this._parent.foreignOverlays` 병합**(`instanceof` 금지, `siblingGenSum`은 `childFrameEngines`만, `parentOverlay` 분기 보존). |
| `src/engine/types.ts` | 수정 | §11.4 `FrameEngineParent`에 `readonly foreignOverlays?: readonly FrameEngine[]` 1줄 추가(PageEngine만 제공). 그 외 타입 신설 금지 — 오버레이 소스는 `TransientOverlay` 캐스팅 선례(§11.3). |
| `src/engine/text-frame-engine.ts` | **수정 금지** | 콘텐츠 무지(C-2) — 파일을 열지 않는다. 오버레이 소스는 `FrameEngine` 캐스팅 선례로 주입되므로 `overlayEngines`/`updateOverlayContext`/`_overlayHashKey`의 **타입 확장도 필요 없다**(§11.3). |
| `src/engine/image-engine.ts` | **수정 금지** | 콘텐츠 무지(C-2) — 파일을 열지 않는다. |
| `src/engine/table-engine.ts` | **수정 금지** | 콘텐츠 무지(C-2) — 파일을 열지 않는다(`TableCellEngine.overlayElements`는 `parentFrame.overlayElements`를 통해 자동으로 `foreignOverlays`를 소비함). |
| `src/engine/transient-overlay.ts` | 수정 | §11.3 `ForeignOverlapSource` = 기존 `TransientOverlay` 재사용 + **필수 보강 2건**: `get zIndex()`(`_source.zIndex`) · `get childEngines()`(컨테이너 프레임 `contentType === null` 분기 대응). 회전 재앵커링 메서드는 추가하지 않는다(`rotatedAabbOf()`가 이미 처리). |
| `src/components/layout/page.element.ts` | 수정 | §8.1 `setSpanActive(active)`. |
| `src/components/layout/document.element.ts` | 수정 | §7.1-④ `_syncCrossPageDomState`(토글·pin·`refreshCrossPageLayout`·`foreignOverlays` 변경 면의 `<x-layout-text-frame>` `scheduleRender()`) + `setMountManager`/`_resolveCrossPageOwners`. |
| `src/components/layout/frame.element.ts` | 수정 | descriptor plumbing(`data`/`_rawData`/`_layoutStructure`/data getter)·`refreshCrossPageLayout`·`_syncGridCalculatorData`(스팬 composite 연동)·`crossPage` setter. |
| `src/components/layout/text-frame.element.ts` | 수정(스타일 1곳) | §8.3 오버플로 표시를 호스트 인라인 `boxShadow`(L397–399)에서 **컬럼 레이어 마지막 단 하단**으로 이동(거터 비침 방지). 그 외 **스팬/오버레이 관련 로직 수정 금지**(`FrameEngine.gridCalculator` 및 `FrameEngine.overlayElements`를 통해 자동 정합). |
| `src/utils/page-mount-manager.ts` | 수정 | §8.4 `setCrossPageOwnersResolver` pin. |
| `src/edit/insert-controller.ts` | **수정** | §10.2: `SpanGeometryService` 기반 WYSIWYP 프리뷰 및 커밋 경로. 행 클램프는 `buildRowTable` 소비. |
| `src/edit/layout-edit-controller.ts` | **수정** | §10.1~10.4: `SpanGeometryService` 인코더 + 왜곡 없는 인라인 박스 기하 리사이즈 프리뷰 + 다중 면 드래그 `TransientOverlay` 주입. **기존 `_tryReparent` 롤백 기계·cross-page 드래그 시각화는 유지·재사용**. |
| `scripts/verify-cross-page-geometry.mjs` | **신규** | G-1/G-2 속성 테스트(무작위 드래그·`pageStart: 'right'`·전환 왕복). |
| `scripts/verify-cross-page-fidelity.mjs` | **신규** | G-3 동등성(패딩·`column: 1` 포함) + I-1/I-2 불변식 + G-8 round-trip. |
| `scripts/verify-row-table.mjs` | **신규** | D-22 행 테이블 ↔ `_layoutPageOrder` 일치 단언. |
| `scripts/verify-cross-page-render-browser.mjs` | **신규** | §8 A1~A8 + 광폭 페인트·z·pin·넘침. |
| `scripts/verify-cross-page-edit-browser.mjs` | **신규** | §10 편집 — 증상 시나리오(상방향 드래그·세로 중앙 프레임 이동·리사이즈 핸들 무왜곡) 포함. |
| `scripts/verify-cross-page-overlap-node.mjs` | **신규** | §11 정방향·역방향·스팬×스팬·표 셀·sticky 클린업. |
| `scripts/verify-cross-page-threading.mjs` | **신규** | §13 5시나리오. |
| `examples/cross-page-verify.html` | **신규** | 수동 검증 페이지. |
| `AGENTS.md` | 수정 | Required Documentation Loading 표에 본 문서 등록(R0). |

### 17.2 `apps/pdf-gen` (R3)

| 파일 | 작업 | 내용 |
|---|---|---|
| `src/document-pdf/extract-post-data.ts` | 수정 | `spanSnippets` 수집(Step ①에서 디코딩된 이미지 `rgbaData` 보존). |
| `src/document-pdf/render-pdf.ts` | 수정 | `drawPostDataItems` 추출·서브-PDF 생성·embed/클립·회전 배치·z-index 병합. |
| `src/document-pdf/generate-document-pdf.ts` | 수정 | 스니펫 데이터 배선. |
| `src/document-pdf/cross-page-span-print.test.ts` | **신규** | 전 콘텐츠 타입 스니펫 출력·클립·비걸침 byte-identical·청크 안전 검증. |

### 17.3 `apps/layout-ui` (R1 속성 UI + 출시)

| 파일 | 작업 | 내용 |
|---|---|---|
| `src/components/editor/popover/frame-style-dialog.tsx` | 수정 | 면 직속 static/absolute 프레임에 건넌 면/건넌 단/건넌 폭 입력 노출(§10.5). |
| `src/components/editor/layout-editor-utils.ts` | 수정 | `applyPopoverFrameStyle`에서 `encodeSpanFromProperty` 연동 및 T5(`documentElement.layout()`) 보장. |

### 17.4 DO NOT (리뷰 거부 항목 — 재발 방지)

1. `getBoundingClientRect()` 기반 면/행 판정 — 금지(서비스 mm 테이블만).
2. `setCrossPageColumns`/`clearCrossPageColumns`류 콘텐츠 엔진 가변 API — 금지.
3. 제스처(rAF) 중 선언 데이터·descriptor·`applyCrossPageSpan` 변이 — 금지(커밋 1회).
4. 호스트 `<x-layout-frame>`에 `transform: scaleX/scaleY` 리사이즈 프리뷰 적용 — 금지(핸들/라벨/글리프 왜곡 및 center origin 문제 — 인라인 `style.left/top/width/height` 박스 프리뷰만 허용).
5. presence-gate(`resolved.length > 0` 클린업 skip) — 금지(sticky).
6. `FrameEngine.gridCalculator`를 선언 폭(`declaredAbsWidth`)으로 남겨두는 분리 — 금지(`text-frame.element.ts`가 1면 폭으로 덮어쓰고 패딩 차감 불변식 I-2가 깨짐 — 해석 폭 및 `composite`로 in-place 일원화).
7. `ForeignOverlapSource`를 `TextFrameEngine.updateOverlayContext`에 직접 주입 — 금지(DOM `render()`가 덮어써서 증발함 — 반드시 `PageEngine.foreignOverlays` → `FrameEngine.overlayElements` 단일 경로 사용).8. 프리뷰와 커밋의 분리 계산 — 금지(동일 인코더 출력만).
9. 투영/히트 라우팅 요소 — 금지(D-5).
10. 콘텐츠 엔진(`text-frame-engine`/`image-engine`/`table-engine`) 내 걸침 분기·필드 — 금지(C-2).
11. 페이즈 dist 미재빌드 상태로 layout-ui 검증 — 금지(§18 스탬프).
12. **존재하지 않는 타입·메서드로 새 계약 만들기 — 금지**(rev 6 F-9/F-12): `OverlayEngineItem`, `TransientOverlay._computeMovedTransformS`, `declaredAbsWidth` GC 분리. 오버레이 계층은 `FrameEngineParent.foreignOverlays` + `TransientOverlay` → `FrameEngine` 캐스팅 선례만 쓴다. **rev 7 추가: composite(면별 단 슬라이스 + 거터 gap) 재도입 금지** — 스팬 내부 그리드는 `_spanGridOptions`의 연속 균등 단만 허용한다.
13. `FrameEngine.overlayElements` 병합 시 `this._parent instanceof PageEngine` — 금지(순환 import, F-11). `this._parent.foreignOverlays ?? []` + `isDocument` 덕타이핑만.
14. **타 면 셀 스냅(`_snapCrossPageStaticPreview`)의 활성화만 기반 발동 — 금지**(B-31/B-39): 스냅 프리뷰는 cross-page 활성화(`_boxCrossState` — 상자 우단 기준)만으로 발동하지 않으며 **커밋의 reparent 조건과 동일한 자 — `상자 좌단이 타 면` ∪ `커서가 타 면 && 상자 좌단이 소유 면 밖`(mouseup의 `boxDrop` ∪ `cursorOverOther && boxLeftOffOwner`)** 로 게이트된다. "커서 ∪ 상자 좌단"으로 되돌리면 우측 그랩에서 캐치 구간 순간이동(B-39)이 재발한다. 활성화 기준을 변경하는 수정(커서→상자 등)은 [활성화 직후 ~ `encodeSpanDrop` remaining≥1 임계] 사각지대를 좌측·우측 그랩 정밀 스텝 드래그 표본으로 같은 커밋에 포함해야 한다(L2/L3 — 게이트 제거 시 teleport FAIL로 검출력 실증). 활성화 도메인만 넓히고 하위 프리뷰 분기의 암묵 전제를 재검증하지 않으면 프리뷰 ≢ 커밋이 재발한다 — 상세 규칙: `RULES.md` §2.11.
15. **다중 선택 커밋 경로의 활성 전용 조기 return — 금지**(B-32, R2 구조화): `_finalizeDrop`에서 활성 frame의 스팬 커밋(`_applySpanDrop` true)이 타깃 루프를 우회하면 타깃이 인라인 프리뷰 잔채·중간 클램프 값에 방치된다(미통지·미종결). 확정은 공통 헬퍼 `_finalizeFrameDrop`(스팬→reparent→일반 move)로 프레임별로 수행하고 헬퍼의 early return은 **프레임 국소**여야 하며, 호출부의 타깃 루프는 **항상** 실행된다 — 타깃도 활성과 동일한 `_applySpanDrop` 선행으로 커밋한다(프리뷰가 타깃에도 B-21 스트래들을 보이므로 프리뷰 ≡ 커밋). 검출력: move-content U 섹션(변이 A·B로 FAIL 실증 — R2 재구조 후 헬퍼 pre-check 제거 변이로 재실증, §22.12).

---

## 18. dist 스큐 방지 (2차 실패의 프로세스 원인 봉쇄)

layout-ui는 **dist**를 import한다. 2차 구현에서 페이즈별 재빌드 없이 실앱을 확인해 "고쳤는데 로그도 없고 동작도 그대로" 문제가 반복됐다(1차 회고 §6 경고 재발).

- `scripts/check-dist-stamp.mjs`(신규): layout-element 소스 해시 → `dist/.build-stamp` 기록. layout-ui dev 서버 기동 시 스탬프 불일치 → **콘솔 대문자 경고**.
- 모든 페이즈의 브라우저 검증 커맨드는 스탬프 일치를 사전 조건으로 한다(G-7).

---

## 19. 성능 예산 (G-6 수치)

| 항목 | 예산 |
|---|---|
| 제스처 중 `DocumentEngine.layout()` | 0회(커밋 시 1회) |
| 제스처 중 문단 재래핑 | 0회(move 시 transient `renderForDrag`만) |
| 커밋 1회 비용 | 관여 소비자 면 문단만 재래핑(diff 적용) — 무관 면 재래핑 금지 |
| 쌍 재열거 | 토폴로지 버전 불변 시 0회 |
| 프레임 시간 | 100문단+스팬1 리사이즈 p95 < 16.7ms |
| 비걸침/플래그 OFF | 0비용(② 즉시 반환)·snapshot byte-identical |
| containment 완화 페인트 | 관여 면 한정(A5 ±1ms 실측 — 문제 없음. 성능 예산의 주적은 라이브 재레이아웃이었다) |

---

## 20. 첫 착수 체크리스트 (그린필드 에이전트용)

```
1. 기준선 확인: npx tsx scripts/verify-engine-node.mjs + 전 verify green + node scripts/snapshot-layout.mjs 기록
2. R0 시작: 플래그 배관 + CrossPageDescriptor 타입 + 본 문서 AGENTS.md 등록 + check-dist-stamp.mjs → 커밋
3. R1 착수 전: §0(실패 분석 및 rev 5 8대 모순 교정표)·**§0.3(rev 6 6건 교정 — §11 오버레이 계층은 이 표가 최종)**·§1(계약)·§5~§10 재독.
   (주의: 과거 구현 참조 시 반드시 서브모듈 저장소에서 열 것 — `git -C packages/layout-element show <sha>:<path>`. 메인 저장소 루트에서 실행하면 bad object. 명세와 어긋나면 본 문서 §5~§14가 우선. §21 자산표 참고.)
4. 각 인코더/불변식 구현 즉시 verify-cross-page-geometry.mjs 및 verify-cross-page-fidelity.mjs 항목 추가 — 테스트가 먼저 서 있어야 한다(C-6)
```

---

## 21. 과거 구현 자산표 (대조 참고자료 — 본 문서 명세가 항상 우선)

> 2차 구현(P1~P9)은 revert되었으나 **커밋은 HEAD의 조상으로 영구 보존**된다(F-8 재검증, 2026-11-08). 접근은 반드시 **서브모듈 저장소**에서: `git -C packages/layout-element show <sha>:<path>` (메인 저장소 루트에서는 bad object). 아래 자산은 Node 검증을 통과한 실측 코드로, 명세 구현 후 대조·디버깅에만 사용한다 — **명세(§5~§14)와 어긋나면 문서가 우선**이며, 스팬 관련 결함(§0 표)이 있었던 영역은 원인 분석 자료로만 활용한다.

| SHA | 내용 | 상태·비고 |
|---|---|---|
| `be6c54d` | P1~P2: `cross-page-span.ts`(해석기·SAT·복합 단, Node 97항목 통과) + document-engine 해석 + frame-engine 오버라이드 + 타입 | **대조 가치 높음**(해석기 수식). 단 `setCrossPageColumns` 3경로 주입은 rev 5 폐기(§9.2) |
| `5ea81a7` | P3: `setSpanActive`·`_syncCrossPageDomState`·`refreshCrossPageLayout`·가상화 pin·overflow 교정 | 골격 승계(§8) — 참고용 |
| `306339e` | P4: insert/resize/move 편집 — **결함 다수(§0 표 ①②③)** | 공식(mm 변환·재인코딩)만 참고, 호출 구조는 재작성 |
| `a3a78bc` | P5: `_buildForeignOverlays` 알고리즘(정/역/스팬×스팬) — presence-gate 결함 | 알고리즘 골격만 참고(§11 교정 반영) |
| `892d141` | P6: pdf-gen 통일 스니펫·embed/클립·청크 안전 | **대조 가치 높음**(인쇄 — 가장 결함 없던 영역) |
| `92a17b7` | P7: 인쇄 회전 배치 | §12·§14 회전 배치 참고 |
| `721e231` | P8: 스레딩 5시나리오 verify 스크립트 | §13 테스트 부활용 |
| 메인 저장소 `646defe` | layout-ui `frame-style-dialog.tsx`·`layout-editor-utils.ts` | §10.5 전환 UI 수정의 기반(가드 제거만) |

**rev 3 설계 문서**(대조용): `git -C packages/layout-element show 36c82c2:docs/CROSS_PAGE_FRAME.md` · **1차 회고**: `b3c58f2:docs/CROSS_PAGE_FRAME_RETROSPECTIVE.md`.


---

## 22. 구현·검증 이력 (2026-11-08 — R0~R4 완료)

> 본 절은 계약 본문(§1~§21)의 **이력·증거 기록**이다. 계약 규칙 자체는 위 절이 우선한다.

### 22.1 페이즈별 작업·커밋 (layout-element 서브모듈)

| 페이즈 | 커밋 | 내용 |
|---|---|---|
| **R0** | `0d5838b` | `crossPageSpan` 피처 플래그(DocumentEngine·LayoutDocumentElement, 기본 OFF) · `CrossPageDescriptor`/`FrameData.crossPage` · `DocumentEngine.layout()`의 `_resolveCrossPage` 삽입 지점 · `scripts/check-dist-stamp.mjs` + build 배선 · AGENTS.md rev 6 등록 |
| **R1** | `b12fd47` | §5 `cross-page-geometry.ts`(행 테이블·4경로 인코더) · §6 `cross-page-span.ts`(해석기·복합 단·D1~D5·회전 SAT) · §9 `FrameEngine.applyCrossPageSpan`(GC in-place·abs 해석값·텍스트/이미지/표 동기화·`extractData` 직렬화 가드·`renderZIndex`) · §4.3 `PageEngine.crossPageInbound` · §7.1-② `_resolveCrossPage` · §8 DOM(containment·DOM 동기화·호스트 기하·오버플로 표시) · §10 insert/resize/move · layout-ui 속성 UI(건넌 면/단/폭) |
| **R2/R4** | `08d22e4` | §11 양방향 대칭 쌍·토폴로지 캐시·`FrameEngineParent.foreignOverlays` 단일 게이트웨이·`TransientOverlay` zIndex/childEngines 위임·sticky 클린업 · §14 회전 쿼드 자동 걸침·D3 전환·회전 소스 AABB 병진 |
| **R3** | `bb67e48` | §12 `PageEngine.printPostData` 스팬 분리 + `DocumentEngine.crossPagePrintSnippets`(아이템·면별 Δ) |
| **마감** | 본 커밋 | A6 오버플로 게이트 · 실앱 검증 결함 수정(containment) · 인코더 클램프 수정 · benchmark 하네스 probe 수정 · 본 이력 문서 |

메인 저장소(publix): `0611818`(layout-ui 속성 UI), `534a341`/`c000e61`/`5e1753e`(서브모듈 포인터), `7a8a16d`(pdf-gen 스니펫 렌더).

### 22.2 구현·검증 중 적발한 결함과 교정

| # | 발견 경로 | 결함 | 교정 |
|---|---|---|---|
| **B-1** | 구현(소스 대조) | §6.2 static 수식 `G.paddingLeft + coords.x1`가 페이지 그리드의 패딩 포함 좌표와 이중 가산 | 해석기/인코더를 `columnCoords` 그대로 사용(이중 패딩 제거) |
| **B-2** | 구현(소스 대조) | absolute 시작 좌표를 `G.paddingLeft + left`로 계산하면 `FrameEngine.relLeft`(자체 `frame.paddingLeft + left`)와 불일치 | 해석기·인코더를 `relLeft` 규약에 정합 |
| **B-3** | tsc(배럴) | 신규 `MmRect`가 `engine/types.ts`의 기존 `MmRect`와 충돌 | `CrossPageRect`로 개명 |
| **B-4** | 구현(D-12) | 스팬 z≥1을 저장 `_data.zIndex` 변이로 처리하면 DOM/round-trip 이중 소스 | `renderZIndex`(스팬/자동 스팬 포함 `max(1,z)`) 단일 규칙 + 레지스트리 z≥1 |
| **B-5** | 브라우저 실앱(G-7) | clean 페이지는 `page.layout()`이 스킵되어 엔진 트리가 descriptor 주입 이전 상태로 남음(F-7 계열) → 스팬 미해석 | `_resolveCrossPage`가 `_data.pages`의 선언을 프레임 id로 보충 |
| **B-6** | 편집 브라우저(이동) | `FrameEngine.layout()`이 스팬 오버라이드를 해제해 DOM 재레이아웃(드래그/선택) 중 스팬이 조용히 사라짐 | 재레이아웃 시 선언 기하로 재구축 후 오버라이드를 자기 상태로 재적용 |
| **B-7** | 편집 브라우저(이동) | `LayoutFrameElement._layoutStructure()`가 `crossPage`를 누락한 `frameData`로 엔진 데이터를 덮어써 descriptor 소실 | 조건부 포함(`omit-when-undefined`) — `data`/`_rawData`/`_syncEngineFrameData`/`_layoutStructure` 4경로 일치 |
| **B-8** | G-1 무작위 코퍼스 | absolute 인코더 `width`가 raw 드래그 끝을 쓰는데 `destWidthMm`/해석기는 클램프 → declared width ≠ 렌더 spanWidth(멱등 실패) | 인코더도 해석기와 같은 클램프 종점(`contentLeft + destWidthMm`)으로 폭 산출 |
| **B-9** | pdf-gen end-to-end | 인쇄 파이프라인이 `crossPageSpan`을 켜지 않아 스팬이 인쇄에서 전혀 해석되지 않음 | `extractPostData`에서 플래그 ON(descriptor 없는 문서는 no-op → byte-identical) |
| **B-10** | 실앱 G-7(삽입 후) | `LayoutPageElement._applyStyle()`가 매 레이아웃마다 `contain`을 `layout paint style`로 덮어써 `setSpanActive`의 early-return 때문에 소유 면 클립이 복원되지 않음 | `_spanActive` 단일 소스로 `contain` 계산 |
| **B-11** | A5 벤치마크 | `benchmark-browser` probe가 HTTP 200만 확인해 layout-ui(5173)를 dev 서버로 오선택 → BENCH_READY 타임아웃 | bench 타이틀 검사로 probe 강화 |
| **B-12** | 기존 코퍼스 | `verify-progressive-layout`의 `G. flush: 커서 좌표계 보장` 실패 — 본 변경과 무관, baseline HEAD에서도 동일 재현 | 미수정 경로(기존 결함)로 기록 |
| **B-13** | 기존 코퍼스(환경) | `verify-edit-manager-introspect`/`verify-right-indent-tab-guide`가 5175 dev 서버 고정 가정 | 5175 서버 기동 후 green(코드 결함 아님) |
| **B-14** | 실앱(이동) | 걸침 텍스트/이미지/표 프레임을 드래그 이동 시 자식 유실·라벨 `프레임` 회귀 — `_applySpanDrop`/`_applySpanResize`가 `frame.engine.data`(자손 제외 raw `_data`)로 인코딩해 `_applySpanPlacement`가 자식 없는 FrameData로 재배치. 동일 소유 면(`frame.data =`)과 변경 소유 면(removeChildData+appendChildData) 양 경로 모두 유실 | `ensureCommitted()` 후 `frame.data`(extractData, `children` 포함)로 인코딩. 회귀: `verify-cross-page-move-content.mjs`(25항목 — 동일/변경 소유 면 이동·리사이즈 축소 × 텍스트/표/이미지, 라벨·셀 문단·이미지 구조·스팬 DOM 폭 단언. 수정 전 9 FAIL 재현 → 수정 후 ALL PASS) |
| **B-15** | B-14 재검증 중 | 재부모(`_applySpanPlacement`·`_tryReparent` 롤백 복원 포함)로 생성된 새 frame이 `editable-layout` 속성을 받지 못해 — 모드 변경 시점의 전체 스윕(`_applyEditableLayoutToAllFramees`)만 시행해 이후 생성 요소를 놓침 — 면 간 이동 직후 리사이즈 핸들이 사라짐 | 새 frame 생성 직후 `manager.isFrameEditable(newFrame)` 전파(스윕과 동일 단일 소스). 회귀: `verify-cross-page-move-content.mjs` B2(핸들 표시)·C(재부모 프레임 리사이즈) — 수정 전 `display:none` 재현 |
| **B-16** | 실측(실지면 이동) | 걸침 프레임을 소유 면 영역에서 드래그하면 화면이 얼어붙고 이동이 무시됨 — DOM 상자는 해석 렌더 사각형이라 선언 left/top setter로 움직이지 않고(해석은 문서 layout에서만 갱신 — C-3), mouseup `_applySpanDrop`이 stale rect로 재인코딩. 타 면 영역 그랩만 히트 스택이 해당 면으로 해석돼 cross-page transform 경로로 우연히 동작(사용자 체감: "2페이지 영역으로 가야 이동됨") | `_applyReparentDragMove` 최상단에서 해석된 걸침 프레임은 마우스 전체 델타 transform 추종 + mouseup transform 포함 rect 재인코딩(선언 setter 기계 우회). ESC 다중 대상 transform 해제 누수도 함께 봉쇄. 회귀: `verify-cross-page-move-content.mjs` F — 수정 전 dTop=0(stale 재인코딩의 환상 좌단 점프만) → 수정 후 실이동 |
| **B-17** | 실측(실지면 편집모드) | 걸침 프레임 재레이아웃 시 이미지 자식 상자가 소유 면 폭으로 수축(이미지편집모드 진입 시 1면 클리핑으로 체감) — `_propagateInheritStyle`/`appendChild`가 선언 GC 폭(`editableWidth`)을 `parentWidth`로 전파 | `_inheritParentWidth()` — 해석된 스팬 콘텐츠 폭(`contentAbsRect.absWidth`) 전파(비걸침은 종래값). 회귀: `verify-cross-page-move-content.mjs` E/G — 수정 전 이미지 상자 98px(1단) 수축 재현 → 수정 후 스팬 폭 유지 |
| **B-18** | 실측(실지면 이동) | 걸침 프레임 드래그 중 단/라인 스냅 프리뷰 부재 — B-16 transform 추종이 자유 이동이라 정적 프레임의 그리드 정렬(단/라인 단위 스냅)이 화면에 안 보임 | `_spanDragSnapTransform` — 커밋(`encodeSpanDrop`+`resolveCrossPage`)과 동일 파이프라인이 산출한 스냅 렌더 사각형을 transform 변위로 표시(프리뷰≡커밋). `snapEnabled` 비활성·absolute·해석 실패는 자유 추종 폴백. 회귀: `verify-cross-page-move-content.mjs` H — 드래그 중 라인/단 피치 정수배(kTop=1.00/kLeft=0.00)·커밋≡프리뷰 |
| **B-19** | 실측(실지면 이동) | 정적 걸침 프레임 **이동 시 크기 변형** — 드롭 인코더가 raw 드롭 rect의 양끝을 독립적으로 열 경계에 양자화해 단 경계 통과 순간 최대 1단 성장/수축(아단 이동에서도 destWidth 3→4 성장 실측). 수렴 드롭(1면 내 완전 포함)은 선언 width만 남아 상자가 소유 면 폭으로 수축 | `encodeSpanMoveStatic` — 강체 이동: 시작점만 그리드 스냅, 종점은 스냅 시작+상자 폭으로 보존해 destCount/destWidth를 보존된 종점에서 유도. `encodeSpanCollapse` — 수렴 시 상자 크기를 보존하는 단일 면 배치(descriptor 소거, 명시적 전환). 절대 스팬은 mm 연속이라 무영향. 회귀: `verify-cross-page-geometry` 9b/9c(→87항목) + `verify-cross-page-move-content.mjs` H/I — 1단 평행이동에서 (left,destWidth) 동반 시프트(3→4)·렌더 폭 215.8→215.8mm 동일 |
| **B-20** | 실측(실지면 이동) | 걸침 프레임을 우/측으로 완전 이동해 **걸침이 해소되는 순간 스냅이 끊김** — 스냅 프리뷰(B-18)가 `encodeSpanDrop` null(수렴 구간)에서 자유 추종으로 폴백. 커밋(`encodeSpanCollapse`)은 격자 스냅이라 드래그 중엔 그리드에 안 붙다가 놓는 순간 점프해 보임 | `_spanDragPreviewRect`의 수렴 구간이 커밋의 collapse 배치(격자 양자화)를 그대로 프리뷰 — 스팬/수렴 어느 구간이든 스냅 연속(프리뷰≡커밋 유지). 회귀: `verify-cross-page-move-content.mjs` J/K — 우·측 완전 이동 중 열 x1 정렬(0.00mm)·커밋≡프리뷰·descriptor 소거(명시적 전환)·소유 면 전환(p1→p2)·콘텐츠 보존 |
| **B-21** | 실측(실지면 요구) | ① 비걸침 프레임을 면 경계로 드래그할 때 **전환될 스팬의 프리뷰가 없음**(커밋은 전환되나 화면은 단일 셀 스냅만 표시 — 프리뷰≠커밋) ② 드래그 프리뷰 상자가 출발 면 폭 그대로여서 **단 수가 다른 면에서 실제 착지 크기와 어긋남**(translate-only는 크기 미반영) | 프리뷰를 translate에서 **완전한 렌더 사각형 인라인 박스**로 전환(C-5 리사이즈 프리뷰와 동일 기제 — 해당 면 단 너비 반영). 비걸침 프레임도 상자가 면을 넘으면 전환될 스팬 배치를 프리뷰(한 면 안은 기존 reparent 시각화 소관). 인라인 적용 시 잔류 transform 해제 대칭(이중 이동 방지) + `EPS` 1e-6→0.02mm(CSS mm→레이아웃 px 양자화 흡수 — 미흡 시 환상 단 점프) + 수렴 폭 양자화를 폭 최근접으로(커버 규칙의 프리뷰→커밋 상방 드리프트 제거). 회귀: `verify-cross-page-move-content.mjs` L(전환 프리뷰·descriptor 생성)·M(4단 면 폭 적응 215.8→230.3mm·프리뷰≡커밋) |
| **B-28** | 실측(실지면 방향 비대칭) | **1면→2면 이동 드래그는 걸침으로 전환이 되지만 2면→1면(역방향)은 거의 전환되지 않는다** — 크로스페이지 드래그 게이트가 **커서 기준**이라 역방향에서 커서가 그랩 오프셋(상자 절반폭)만큼 늦게 소유 면을 벗어나 상자가 소유 면 가장자리에 얼어붙은 채 **걸침 전환 구간(소유 면 마지막 단)을 통과해 버린다** — 전환 프리뷰가 아예 뜨지 않아 드롭도 구간을 벗어남. 순방향은 같은 오프셋이 우연히 구간 안쪽으로 데려가 전환이 잘 돼 방향 비대칭으로 체감 | 게이트를 **상자 기준**으로 전환(`_boxCrossState` — 드래그 상자의 자유 위치가 소유 면 경계를 넘는 순간 커서와 무관하게 reparent 시각화·스냅 프리뷰 전환, 타깃 면 = 상자가 뻗은 면, 하이라이트·임시 오버레이도 상자 면 기준). 드롭 reparent도 상자 좌단(드롭 셀) 앵커를 **커서 판정 실패 시의 폴백**으로 추가(커서가 소유 면에 남아도 상자가 다른 면이면 착지; 커서 우선 유지 — 바꾸면 커서가 빈 면을 가리켜도 상자 좌단 아래 프레임으로 중첩 reparent). 실측: 역방향 실제 제스처(중앙 그랩)에서 전환 구간 전체에 걸쳐 스팬 프리뷰 가시·드롭 전환 성립. 회귀: `verify-cross-page-move-content.mjs` S(좌향 중앙 그랩 — 커서가 소유 면에 남아 있을 때 프리뷰 가시·1+1 전환·구간 통과 시 단일 면 착지) — 87항목; 검출력: 상자 신호 비활성 시 S 프리뷰 가시 FAIL(상자 소유 면 가장자리 동결 재현) |
| **B-27** | 실측(실지면 오버랩) | 소유 면이 1면인 이미지 스팬이 2면 문단과 겹칠 때 **이동 드래그 중에는 회피되지만 드롭하면 회피가 사라진다**(실지면: 이미지 z4 > 문단 z2 — z 비교는 통과) — 정지 회피는 `_buildForeignOverlays`의 foreign overlay인데, **페어 토폴로지 캐시 키가 `id:z:textWrapMode`만 담고 페어 열거는 기하 교차로 결정**한다. 스팬이 겹치는 위치로 이동해도 키가 불변이라 최초에 열거된 빈 페어 목록이 드롭 레이아웃에서도 재사용된다 — 드래그 중 임시 오버레이는 무캐시라 회피되는 것과 불일치 | 페어 토폴로지 키에 **프레임 AABB(rotatedAabbOf)를 포함** — 기하 변화가 캐시를 무효화해 페어를 재열거한다(타이핑 등 기하 불변 경로는 여전히 캐시 히트). **z-index 비교는 그대로 유지** — 페어 열거의 `source.renderZIndex > target.renderZIndex`, `overlayElements`의 엄격 z 필터, `TransientOverlay.renderZIndex` 소스 위임(타 면에서도 스팬의 z로 대상 면 스택과 비교 — 인바운드 레지스트리가 zIndex를 이미 운반). 회귀: move-content T(비접촉 스팬·문단 주입 → 위로 드래그 드롭 → foreign overlay 유입 + 대역 라인 콘텐츠 전멸; 사전 상태는 유입 없음) — 90항목; 검출력: 기하 키 제거 시 T 2항 FAIL(overlay 미유입·대역 7/7 라인 잔존 — 보고 증상 재현) |
| **B-26** | 실측(실지면 표시) | **프레임이 두 면에 걸쳐 있으면 단수가 원래 단수 − 1(예: 2+1=3단 스팬이 2로)으로 표시** — 속성 패널(리본 W)이 소유 면 쪽 `width`(= columnCount − left)만 읽어 총단수에서 건넌 면 단수가 빠진다. 편집도 같은 결함군: `frame.width = v` 직접 대입은 스팬 해석(left + destCount/destWidth 소비 — width 미소비)에서 무시돼 no-op | 해석 결과에 **총단수를 단일 소스로 노출**: `CrossPageResolution.totalColumns`(정적 스팬 — 소유 잔여 + 체인 면 단수, B-25 파생) → 엔진 오버라이드 `CrossPageSpanOverride.totalColumns` 전파 → UI가 중복 산술 없이 읽는다. layout-ui: `computeFrameDimensions`의 W가 `totalColumns`(폴백 `width`)를 표시(다중 선택 비교도 총단수 기준), `handleFrameDimensionChange('w')`는 총단수 의미 편집 — 소유 잔여 초과분은 `destWidth`에 반영, 잔여 이하로 줄면 걸침 해소 + `width` 확정. 회귀: geometry §11 `totalColumns=5` 단언 + move-content P2/R2 **패널 단수 소스** 조선(R2: `totalColumns=3` vs `declaredWidth=2` — 보고 증상의 소스 대조) — 84항목 |
| **B-25** | 실측(실지면 63c66c48 왕복) | 단 너비가 다른 면(p1 6단 57.67mm / p2 5단 70.2mm)에서 2+1(총 3단) 이미지 스팬을 2면으로 넘겼다 당기면 재걸침에서 **크기값 3단 / 실제 4단**(소유 3+1)이고 1면 완전 이동에도 4단 점유 — mm 강체 이동(B-19/B-24)은 렌더 mm 폭을 단수 유도에 재투입하는데, 단 너비가 다른 그리드들 위에서 소유 면 풀폭 강제와 종점 커버 규칙이 맞물려 매 왕복 단수가 상방 재양자화된다. mm 폭은 이기종 그리드에서 단수의 충실한 캐리어가 아니다 | **단수 보존으로 전환** — "단은 단이고 렌더링시 너비는 너비": static 드롭/수렴 인코딩(`encodeSpanDrop`/`encodeSpanCollapse` + `staticSpanTotalColumns`)이 **선언 총단수(소유 잔여 + 체인 면 단수, 비걸침이면 width)를 직접 이전**하고 드롭 상자는 위치(좌상단 열·상단 라인)만 제공한다. 잔여 단수가 총단수를 못 담으면 잔여분이 다음 면(들) 단수로 이어지고, 수렴은 총단수를 중심 면 그리드에 얹는다(수용량 초과 클램프). absolute는 선언 mm 통과 유지. B-24의 mm 정규화(`spanBoundaryPaddingMm`)는 폐기·제거 — 단수 직접 이전으로 거터 재유입이 구조적으로 불가능해진다. 회귀: `verify-cross-page-move-content.mjs` R(**실지면 재현** — 391×545mm·p1 6단/p2 5단·2+1 이미지 스팬·`setScale(0.45)` 지면 축소, 총단수 3 불변: 2p 수렴 3단(220.6mm)→재걸침 2+1 원복→1p 수렴 3단(183mm)) — 82항목; 검출력: 수정 제거 시 R2 total=4·R3 4단(보고 증상 재현) 및 P 6항 FAIL |
| **B-24** | 실측(실지면 왕복 이동) | 걸침 프레임을 이쪽저쪽 면으로 왕복 드래그하면 **단 수가 한 칸씩 계속 늘어나고 폭(mm) 값도 계속 변한다**(재현: 2+2 스팬 → 수렴 5단 → 재걸침 dest 3/158.2mm → 수렴 6단 → dest 4/187.0mm — 페이지 풀폭까지 단조 증가) — 해석기의 렌더 상자 폭(`spanWidthMm`)은 **행 연속 좌표라 면 경계의 좌우 패딩(거터, 벤치 픽스처 20mm)을 포함**하는데, 드래그 파이프라인이 이 렌더 폭을 보존할 콘텐츠 폭으로 그대로 재유입했다. 수렴(`encodeSpanCollapse`)은 패딩 포함 폭을 최근젠 양자화해 상위 단으로 확정하고, 재걸침(`encodeSpanMoveStatic`)은 커버 규칙(종점 소속 단 포함 claiming)으로 다시 종점을 끝까지 밀어 매 왕복 +1단씩 누적 | 드롭 사각형을 **시작 상자 + 전체 마우스 델타**의 단일 파생(`_spanDropRect`)으로 통일 — 프리뷰·커밋 동일 입력(구성적 커밋≡프리뷰, px 재독입 제거). 폭 보존은 **위치 모드별 규칙**: static은 크기 = 단수 — 렌더 폭에서 **면 경계 패딩 총합(`spanBoundaryPaddingMm` — 기하 서비스 순수 함수)을 뺀 콘텐츠 폭**이 보존 캐리어(동일 그리드에서 보존 종점이 정확히 열 경계에 떨어져 단수 그대로 이전 — 2+2 왕복: 수렴 4단 ↔ 원래 (left 4, dest 2) 복원, 무한 왕복 무누적), absolute는 **선언 mm 폭을 가감 없이 통과**(선언 폭 = 연속 상자 폭 — 거터 포함이 데이터 모델 자체, 차감하면 왕복마다 20mm씩 수축). 회귀: `verify-cross-page-move-content.mjs` P(정적 왕복 2사이클)+Q(절대 왕복 — 걸침→수렴→재걸침 폭 129.33mm·destWidthMm 54.67 불변) — 74항목; 검출력: 수정 제거 시 P 6항 FAIL(5단→158.2mm→6단→187.0mm 누적), 무차감 차감(v1) 시 Q 3항 FAIL(129.35→109.35→89.35mm 수축) |
| **B-23** | 실측(실지면 이동) | 타 면으로 프레임을 드래그하면 **대상 면의 앞 2~3단이 통째로 건너뛰어짐**(프레임 폭 비례, 1단 폭은 정상; 역방향 동일) — ① B-21 훅이 인라인 프리뷰 적용 시 `reparentOutside`(외부 진입 앵커)를 리셋해 상자가 한 면에 수렴하는 순간 outside 분기가 현재 커서로 재진입, ② 훅 가로채기로 진입 자체가 상자 착지 시점으로 지연 — 이후 자유 위치가 "클램프 위치 + 짧은 진입 후 델타"로만 계산돼 착지 셀이 폭(w/2)만큼 밀리거나 아예 고정 | 자유 위치 파생을 **시작 상자 + 전체 마우스 델타**로 전환(진입 시점 무관 — `_spanDragPreviewRect`와 동일 파생), 훅은 진입 리셋 대신 **진입 예약**(히트테스트 서프레션·앵커)을 보장. 다중 선택 대상의 시작 상자·`startMouseX/Y` 캡처, 드래그 집합(동일 id 새 요소 포함)의 컨테이너 후보 제외(다중 드롭 시 먼저 착지한 프레임 안으로 중첩 방지), B-22 착지 크기 앵커를 페이지 컨테이너로 한정(중첩 frame은 프리뷰 일관성 없음). 회귀: `verify-cross-page-move-content.mjs` O(드래그 깊이별 단 전진 436px·커밋≡프리뷰·p3→p2) — 64항목; document-edit 53(다중 선택·중첩 좌표 새 의미로 갱신)·overlap 6 복원 |
| **B-22** | 실측(실지면 추궁) | **비걸침 프레임을 A면에서 B면으로 드래그하면 프리뷰가 여전히 A면 단 크기** — B-21에서 상자가 면을 넘는 경로만 손보고 한 면 안 착지(reparent) 경로는 translate-only로 남아 출발 면 mm 폭이 그대로 보였고, 커밋(대상 면 단 수 재양자화)과 어긋남 | `_snapCrossPageStaticPreview`를 착지 크기 인라인 박스(선언 단/라인 수 × **타깃 그리드** 피치)로 전환 + `_tryReparent` 드롭 앵커도 착지 크기(`_staticLandingSize`)로 — 앵커·프리뷰가 동일 크기를 써야 프리뷰 셀 = 커밋 셀(고정점; 출발 면 크기 앵커는 단 수 차이의 절반이 스냅을 밀어 ±1단 표류). 같은 그리드 컨테이너에선 기존값과 동일(무변화). 인라인 좌표는 현재 면 기준 + **x·y 페이지 오프셋**(세로 스택 문서 대응 — y 누락 시 프리뷰 792px 이탈·임시 오버레이 rect 왜곡 회귀). 회귀: `verify-cross-page-move-content.mjs` N(4단 면 착지: 프리뷰 83.5mm=커밋, 출발 면 54.7mm 아님) + document-edit 53·overlap 6 복원 |

### 22.3 검증 이력 (실측)

- **Node verify 전량 green**(27개, `@playwright/test` 미사용 스크립트 전부).
- **브라우저 verify 35종**: 34 green + `verify-progressive-layout`의 기존 G 1건(B-12).
- 걸침 전용 신규 게이트: `verify-cross-page-geometry` **78**(결정적 71 + G-1 무작위 2,000회/유효 스팬 690 — 방향 독립·커버리지·스냅≤1단·멱등) · `verify-cross-page-fidelity` **38** · `verify-row-table` **26** · `verify-cross-page-overlap-node` **16** · `verify-cross-page-rotation` **17** · `verify-cross-page-print-node` **14** · `verify-cross-page-render-browser` **ALL PASS(A1/A2/A3/A8·G-5 DOM 유지)** · `verify-cross-page-edit-browser` **ALL PASS(insert/resize/move·G-6 제스처 0회/커밋 1회)** · `verify-cross-page-overflow-indicator-browser` **8**(A6).
- **pdf-gen**: vitest **38/38**(스니펫 렌더 2 + 실문서 e2e: 텍스트·표 스팬 → 면별 Δ0/−190 + 비걸침 byte-identical).
- **정적**: `tsc --noEmit` layout-element·layout-ui·pdf-gen 모두 0. **`snapshot-layout` byte-identical**(플래그 OFF). dist 재빌드 + 스탬프 `ffc1868b`(137파일) 검증.
- **실앱(layout-ui 5173, 지면 `63c66c48…` 4면)**: 플래그 ON 시 기존 스팬(`2kfhsj1qip9v`, spanW 210.53) 해석·관여 면 containment `style`; 실 마우스 insert로 신규 스팬 생성(spanW 293.35, 레지스트리 `[2,2,0,0]`); 프레임 속성 다이얼로그 왕복 `1/1 → 0`(absW 120.33·레지스트리 0) `→ 1/2`(spanW 285.73·`[1,1,0,0]`); **저장/로드**: 무변경 저장(version 12→13) 후 재로드에서 descriptor·선언 column/gap·page 치수 불변(직렬화 25,384=25,384), 재로드 렌더 동일. A2(공유 조상 `matrix(0.46)`, 개별 zoom 없음)·A4(contain 토글 전후 rect 동일)·A6(마지막 컬럼만 빨강). 데이터 내용 무변경.
- **A5 벤치마크**: 실행 완료. 스팬 플래그 OFF·미변경 경로에서 타이핑 rAF p95 100ms·이미지 이동 701ms 등 **기존 핫패스** 프레임 드랍이 관측됨(본 기능과 무관). 스팬 전용 예산은 G-6(제스처 중 `DocumentEngine.layout()` 0회)·A4(rect 안정)로 충족.

### 22.4 계약 대비 편차 (구현상 선택)

1. **§12 서브-PDF embed 대신 동일 아이템 직접 그리기**: 문서 레벨에서 1회 추출한 아이템을 면별로 `translate`+물리 페이지 경계 `clip` 후 기존 3패스로 그린다. 벡터/텍스트 결과는 동일하고 교차 문서 embed가 불필요하다. **z 병합은 메인 패스 이후 append**이며 아이템 단위 z 인터리브는 미구현.
2. `encodeSpanResizeRight(rowPages, ownerPageNumber, frameData, rightEdgeRowMm)` — 문서 시그니처에 owner 식별자가 없어 1인자 추가.
3. `CrossPageInboundEntry` 타입은 `cross-page-span.ts`에 둔다(프레임 순환 import 회피, `import type`만 사용).
4. 문서 §6.2의 패딩 수식 2건은 현행 소스 기준으로 교정(B-1/B-2) — 소스가 계약 문면보다 우선.

### 22.5 잔여

- 실앱 **인쇄 미리보기** 플로우(데이터 비변이 원칙으로 미실행 — pdf-gen 파이프라인은 e2e로 검증 완료).
- layout-ui **가상화 호스트 통합**(`new PageMountManager` + `setMountManager`) — 별개 제품 과제. 라이브러리 pin은 완결·테스트(`verify-cross-page-vpin-browser`).
- (기록) `verify-progressive-layout` G 기존 결함, benchmark 기존 핫패스 — 본 기능 범위 밖.


### 22.6 타 검증 에이전트 보고 반영 수정 (심각도순)

> 외부 검증 에이전트의 보고를 코드로 대조해 사실로 수용하고, 심각도순으로 수정했다.

| 항목 | 수정 |
|---|---|
| **C1**(Critical) layout-ui 플래그 미활성 | `layout-editor.tsx` `handleLayoutDocumentRef`에서 `el.crossPageSpan = true`(출시 배선). `applyCrossPagePatch`가 `destWidth`/`destWidthMm` 단독 변경도 반영(기존 `destCount` 유지 — 가드 제거). 실앱에서 수동 설정 없이 `flag:true` 확인 |
| **C2**(Critical) 타깃 면 DOM 텍스트 재렌더(§7.1-④-d) | `DocumentEngine.crossPageDirtyPageIds`(스팬 관여 면 ∪ foreign 변경 면) 노출 + `_syncCrossPageDomState`가 해당 면 `<x-layout-text-frame>`에 `scheduleRender()` |
| **C3**(Critical) 가상화 Pin | `PageMountManager.setCrossPageOwnersResolver` + `LayoutDocumentElement.setMountManager`/`_resolveCrossPageOwners` — 마운트 대상에 **소유 면이 아닌 걸친 면**이 있을 때만 소유 면을 pin(보관 방지). 검증: `verify-cross-page-vpin-browser`(배선·타깃→소유 pin·소유면만→무pin·빈 입력 5항목). 단, layout-ui는 아직 `PageMountManager`를 구성하지 않아 앱에서는 비활성(잠재) |
| **H4**(High) 다중 면·우측 시작 좌표 | 행-로컬 변환을 `originLeftMm`(행 최소 `leftMm`) 기준으로 통일, `_spanPreviewPx`에 `ownerEntry.leftMm` 오프셋, 커밋용 `_lastSpanRowRect` 저장(프리뷰≡커밋). insert/layout-edit 양쪽 수정 |
| **H5**(High) 리사이즈/드롭 엣지 | `encodeSpanResizeRight/Left`를 해석기 클램프·행 좌표 기준으로 재작성(absolute 폭=해석 spanWidth, 좌측 `destCount 0` 단일 면 축소 허용). `_applySpanResize`가 상하/모서리 핸들 수직 기하 반영, `_applySpanDrop`가 단일 면 드롭 시 descriptor 소거(어느 면이든) |
| **M6**(Medium) PDF z-병합 | `buildDrawUnits`로 메인 아이템(상위 프레임 zIndex)과 스니펫(zIndex)을 z 오름차순 안정 병합, 3패스 내부에서 인터리브 — 고-z 로컬 프레임/광고가 걸침 위에 그려짐 |
| **M7**(Medium) 회전 우→좌 무시 | `resolveRotatedCrossPage`가 좌측 교차 포함 + `CrossPageResolution.ownerPageNumber/ownerPageIndex` 명시(회전 소유 = 선언 부모 면) |

**신규 회귀**: `verify-cross-page-geometry` **81**(+리사이즈 1,022케이스 — absolute 폭=spanWidth·소유 면 내 축소 소거) · `verify-cross-page-rotation` **21**(+우→좌 4항목) · `verify-cross-page-render-browser`(+C2 dirty 표기) · **신규** `verify-cross-page-multipage-edit-browser`(3면 좌측 시작·우측 시작, 소유 면=2면) · pdf-gen **39**(+z-merge 단위) · dist 재빌드(스탬프 `135c343e`).

**후속 보완(2차)**: ① **rAF 실시간 걸침 프리뷰** 구현(§10.1 C-5) — 좌/우 리사이즈 드래그 중 인코더+해석기 산출 렌더 사각형을 호스트 inline 박스에만 반영(엔진/자식 무개입, C-3 준수), 단일 면 축소도 선언 기하로 프리뷰. 검증: verify-cross-page-edit-browser의 드래그-중-폭-라이브-갱신(축소 80.7mm) + DocumentEngine.layout 0회. ② **회전 우→좌 bleed 인쇄 검증** — pdf-gen e2e: 회전 프레임이 좌측 면으로 삐져나가면 양면 스니펫(Δ+190/Δ0)으로 클립 인쇄(소유 면 일반 postData 제외). ③ **layout-ui 가상화**: 앱이 IntersectionObserver/parkPage/PageMountManager를 전혀 사용하지 않아(전 페이지 마운트) pin은 라이브러리 수준 완결·테스트(verify-cross-page-vpin-browser) 후 앱에선 dormant — 가상화 도입은 별개 제품 과제로 남김.


---

### 22.7 rev 7 — 연속 공간 전환 (2026-11-09)

**사용자 보고 3증상**: ① 일반 텍스트프레임을 옆 면으로 걸치려는 전환이 여전히 불안정 ② 걸친 텍스트 프레임을 좌우로 조금씩 이동하면 내부 텍스트가 소유 면으로 쏠림 ③ 최초 걸침 그리기에서 거터가 단 간격에 적용됨 — "프레임 내부의 텍스트·표·이미지는 걸침 여부와 무관해야 한다"는 원 요구 위반.

**원인 실측**: rev 6의 composite(면별 그리드 단 슬라이스 + 폴드 거터 gap Fᵢ)가 `resolveCrossPage` → `CrossPageSpanOverride.composite` → `FrameEngine._spanGridOptions`(GC 주입) → `_spanTextGeometry`/`text-frame.element._layoutStructure`로 그대로 전달되어 (a) 텍스트 단 사이에 거터(벤치 기준 40mm)가 구멍으로 보이고(증상 ③) (b) 이동마다 소유/건넌 면 단 폭 비중(6단 57.67mm vs 5단 70.2mm 상이 그리드)이 재계산되며 거터 위치가 프레임 내부를 이동해 비대칭 재래핑 = 쏠림(증상 ②)이 발생했다. 콘텐츠 무지(C-2)가 **파일 레벨에서만 성립**하고 **기하 레벨에서는 실패**한 것이 근본 원인이다. 증상 ①의 전환 점프도 drop 직후 composite 재래핑이 주된 가시 요인이었다(전환 프리뷰·인코더 기하는 B-16~B-28에서 이미 preview≡커밋 정합 — move-content 90항목이 이를 계속 방어한다).

**변경 (6 파일)**:
1. `src/engine/cross-page-span.ts` — `CompositeColumns`·`buildCompositeColumns`·`foldGap`·`pageSegments` 삭제, `CrossPageResolution.composite` 폐지
2. `src/engine/frame-engine.ts` — `CrossPageSpanOverride.composite` 폐지, `_spanGridOptions` 연속 공간화(static: `columns: totalColumns` 균등단 + 소유 면 gap 균일 / absolute: `[spanWidthMm]` 1단 전폭 / rotated: 선언 슬라이스 유지 R-3), `spanOverrideEqual`에 `totalColumns` 포함(그리드 구성 입력의 비교 누락 수정), 신규 `activeSpanGridOptions` getter(DOM 동기화 단일 소스)
3. `src/engine/document-engine.ts` — override 조립에서 composite 라인 제거
4. `src/components/layout/frame.element.ts` — `refreshCrossPageLayout`가 엔진 `activeSpanGridOptions`로 동기화(기존 `[gc.editableWidth]` 폴백의 1단 이중 패딩 차감 quirk도 소거)
5. `src/engine/grid-calculator-engine.ts` — **B-29**: `_calcColumnGridCoords`가 `_gaps`를 리셋 없이 push → in-place GC 재사용(`.data` 재설정) 시 이전 구성의 gaps 누적(선언 슬라이스 3 + 연속 6 = 9개, Σ+9mm 오염). number 단 경로를 처음 사용하는 rev 7 연속 그리드에서 발현 — `_gaps = []` 리셋 추가
6. `scripts/verify-cross-page-geometry.mjs` — §11/§12/§14 composite 단언을 연속 공간 단언(균등 단·균일 gap·거터 무주입·I-1/I-2)으로 재작성 + **§11b 이동 강체성**(이기종 6단/5단 그리드 왕복에서 gap 배열 불변·전단 동일 ΔW/N·쏠림 0 단언)

**검증 (실측)**: `verify-cross-page-geometry` **102/102**(§11b 신설) · fidelity 38/38 · overlap-node 16/16 · rotation 21/21 · print-node 14/14 · 브라우저 move-content(90항목)·render·edit·overflow-indicator·crosspage-gutter·multipage-edit·vpin·row-table·cross-page-overlap·document-edit·dom-diff·visual-render **전량 ALL PASS** · **snapshot byte-identical**(1,338,172 bytes — 비걸침 무변경) · layout-element·layout-ui·pdf-gen `tsc --noEmit` 0 · dist 재빌드 스탬프 `9ab22ae7a2f8`(137파일).

**canvas 잉크 관통 검증 (rev 7 추가)**: 사용자 후속 보고("여전히 텍스트가 소유 면 영역으로 제한") 대응 실측 — 기존 브라우저 검증은 `renderMode='dom'`만 커버했으므로 **앱 기본 canvas 모드**에서 스팬 프레임(스토리 체인 멤버, pageStart:'right' 스프레드, 소유 p2→p3)의 비트맵 잉크를 픽셀 스캔해 단언했다: 엔진 연속 균등 단(Σcol+Σgap==spanWidth) · 체인 콘텐츠 전 단 유입(라인 있는 단 7/7) · 캔버스 폭 == parentWidth+bleed · **잉크 최우측 215.46mm > 소유 면 경계 112.33mm (스팬 전폭 215.83mm)** — 데이터 재주입·속성 이동·타이핑 왕복 전 흐름에서 동일. `verify-cross-page-render-browser`에 정식 게이트로 등록(잉크 관통·전폭 ±2mm). 사용자 증상은 라이브러리 계층에서 재현되지 않았다 — 실행 중인 dev 서버가 rev 7 dist를 serve 중임도 확인(`activeSpanGridOptions` 심볼 존재, `buildCompositeColumns` 부재). 잔여 원인 후보: 재빌드 이전에 로드된 브라우저 탭(경직 새로고침 필요) 또는 실지면 데이터/재현 절차 특이성.

### 22.8 B-30 — 이동 왕복 grid 정렬 소실 (2026-11-09, rev 7 후속)

**사용자 재보고**: "여전히 텍스트가 소유 면 영역으로 제한" + **"이동 후 발생, 닫았다 다시 열면 정상"**.

**실측 재현 (실마우스 드래그 × canvas 잉크 픽셀 스캔 × 배열 포렌식)**: 좌→우 원복 이동 직후 4계층 분리 측정 — 엔진 span GC는 연속(Σ172)·canvas는 정상 페인트·`columnContents`도 전 단 유입이나, **DOM 텍스트프레임 `_column`이 materialized 배열(arr(6) Σ155)**로 구체화되어 grid 정렬 소실, DOM 프레임 `_model`은 선언 5단 슬라이스(Σ129)로 stale — `_layoutStructure` 재스케일이 stale 폭(Σ141)을 기준으로 돌아가 21.03mm 압축 단 생성, 콘텐츠 117mm에서 단절(스팬 187mm·fold 151mm).

**원인 (2계층)**:
1. **§9.5 가드 조건 결함** — `_crossPageSpan !== null`일 때만 작동: 스팬→수렴(일반) 상태에서 추출된 materialized column이 이동 커밋 재주입(`frame.data = placement.frameData` → DOM textFrame `data` 세터)으로 유입 → 요소가 영구 배열 모드 → 이후 모든 레이아웃이 오염 배열 재스케일. 재주입(재오픈) 시 저장 데이터의 선언 `column: undefined`로 복귀해 "재오픈하면 정상".
2. **§9.3 `_syncGridCalculatorData` 스팬 분기 미구현** — DOM `_model`이 매 frame `_layoutStructure`마다 선언 슬라이스로 되돌아가(④-c refresh 이후 창구 포함) 배열 모드 요소의 재스케일 기준이 소유 면 폭이 됨.

**수정 (2파일)**:
1. `frame-engine.ts` — `_guardDeclaredTextGeometry`: `_crossPageSpan` 조건 제거, **메모 존재 시 항상 선언 의도 복원** (재주입 주기가 grid 정렬을 자가 치유). `_captureDeclaredTextGeometry`: §9.2의 이원 비교(① 현시점 GC ② 선얭 단일 면 그리드 파생) 코드화 — 저장 폭 배열+걸침 전환 조합의 오분류 방지.
2. `frame.element.ts` — `_syncGridCalculatorData`: 걸침 활성 시 `engine.activeSpanGridOptions`로 동기화(§9.3 스펙의 누락 구현) — DOM `_model`이 스팬 중 연속 그리드 유지.

**콘텐츠 타입 파급 확인 (실측)**: 표·이미지·중첩 프레임 스팬에 동일 왕복 이동(중간 수렴 `span=false left=0` 실제 통과 확인)을 가한 결과 3종 모두 오염 0 — **표/이미지는 기하가 엔진 단방향**(`TableEngine.resolveTableGrid`→`_setCellMetrics`, `ImageEngine.displayRect` — 스팬 DOM `_model`·materialized column을 소비하지 않음)이라 두 계층 모두에 구조적으로 면역, **중첩 자식 프레임**은 parentModel(스팬 연속 `_model`, Fix 2) 기반으로 정상(자식 3단 `[28.67×3]`·호스트 92mm), 표 셀·중첩 내부 문단은 universal 가드로 `domColumn=undefined` 유지. 표폭 187.01mm·이미지 `displayRect=187` 왕복 후 무변화.

**검증**: 재현 스크립트로 왕복 이동 후 `domColumn=undefined`·`engineCW=[28.67×6]`·`frameModelGC=Σ172`·잉크=엔진 콘텐츠 정합 확인. **fidelity §8.5 신설** (수렴 상태 추출 선언 복원 + 왕복 후 7단 연속 균등 + I-2 — 42항목). 전 Node 19종·브라우저 12종 ALL PASS · snapshot byte-identical(1,338,172) · tsc 3패키지 0 · dist 스탬프 `3895994974e8` · **pdf-gen 40/40 — §22.7 잔여였던 e2e 2건(스니펫 수집·회전 bleed)도 B-29 GC gaps 누적 수정의 후속 효과로 치유**.

**잔여 (§23)**: 인쇄 미리보기 통합(§23.1)·가상화 도입(§23.2) — pdf-gen e2e 2건은 본 rev에서 해소.

**검출력**: composite 재주입 시 geometry §11 'composite 폐지'·'거터 무주입', §11b 'gap 균일·불변', fidelity I-2가 즉시 FAIL한다.

### 22.9 B-31 — 걸침 캐치 순간 순간이동 (2026-11-09, rev 7 후속)

**사용자 재보고**: "좌측면 걸침이 아닌 프레임을 오른쪽으로 끌어당겨 걸침으로 하려 할 때, 우측면의 첫 번째 단에 걸리는 순간 프레임 전체가 우측으로 아예 갔다가 다시 돌아온다."

**실측 재현 (정밀 스텝 드래그 — 4px 스텝 × 매 스텝 박스 샘플링)**: 플러시 우측 비걸침 프레임(2단, 좌단 col4 → remaining=0)을 우측으로 끌면 ① 상자 우단이 폴드를 넘는 직후(d=12.7mm) **박스 전체가 타 면 1단(행 로컬 200mm = 타 면 col0 x1)으로 순간이동**, ② 좌단이 걸침 가능 단(col5)에 도달하는 d=28.8mm까지 **16mm 동안 그대로 고정**, ③ 그제야 B-21 스트래들 프리뷰로 복귀. 이 구간(커서도 상자 좌단도 소유 면 위)의 커밋은 잔류 no-op — `_applySpanDrop` remaining<1 → false, `cursorOverOther`·`_boxDropAnchor` 모두 null → 클램프 복귀 — 라서 **프리뷰 ≢ 커밋**.

**원인 (2계층)**:
1. **캐치 사각지대** — `_boxCrossState`는 상자 **우단** 기준으로 cross-page 드래그를 활성화하지만 `encodeSpanDrop`은 **좌단** 소유 면과 잔여 단수(remaining ≥ 1)로 스팬 배치를 인코딩한다. 플러시 우측 프레임의 캐치 구간(우단만 폴드 통과, 좌단 col4 → remaining = 총단수 − 잔여 = 0)에서는 스팬 프리뷰가 null로 떨어진다.
2. **타깃 면 셀 스냅 무게** — 프리뷰 null이면 outside 분기의 `_snapCrossPageStaticPreview`(B-22 착지 셀 프리뷰)가 **발동 조건 없이** 우기고, 자유 중심이 타깃 면 왼쪽에 있어 `clampStaticToContainer` col 0 클램프 → 상자 전체가 타 면 1단 셀로 끌려간다.

**수정 (`layout-edit-controller.ts` 2곳)**:
1. `_snapCrossPageStaticPreview` 진입부에 **착지 조건 게이트** — 커서 또는 상자 좌단이 타깃 면 위일 때(mouseup 커밋의 `cursorOverOther` ∪ `_boxDropAnchor`와 동일한 자)만 셀 스냅을 보인다. 캐치 구간은 호출자의 기존 자유 추종 transform이 맡아 추종→스트래들로 연속 전환된다.
2. `_onMouseMove` — 다중 선택 대상 state의 `lastClientX/Y` 갱신(활성 frame만 갱신되던 잠복 결함 — 대상은 (0,0)에 잔류해 freeCenter 파생이 타 면 좌상단 클램프되는 B-23 계열 앵커 부패). document-edit 시나리오 7이 이 결함의 ms-b 착지(타 면 좌상단 클램프)에 암묵적으로 기대고 있어 드롭 지점을 **클램프 없이 나란히 착지**(ms-a 0-1단·ms-b 2-3단)로 교정하고 **보조 프레임 상대 오프셋 보존 단언**을 신설, 8b 중첩 reparent 대상 모호성을 해소했다.

**검증**: 재현 스크립트로 순간이동 소거 확인(decl 추종 → tfm 자유 추종 → inline 스트래들 — 모드 전이 연속). **move-content L2 신설** (캐치 구간 순간이동 0·자유 추종 drift 11.9mm·캐치 돌파 스트래들 w=86.1mm 폴드 관통·드롭 커밋≡프리뷰·콘텐츠 보존 — **94항목**). **검출력**: 게이트 제거 시 L2가 teleport=7/8 샘플·drift=74.7mm로 즉시 FAIL. document-edit **55항목**(신설 2항목 포함) 전 수트 ALL PASS · 브라우저 12종 ALL PASS · Node 크로스페이지 전 수트 ALL PASS · tsc 0에러 · dist 스탬프 `6c492a177104` (엔진 무변경 — snapshot·pdf-gen은 rev 7 결과 승계).

### 22.10 B-32~B-34 — 다중 선택 스팬 커밋·사문 전환 분기·docMeta 정합 (2026-11-09, 리팩터링 사전 조사 파생)

리팩터링 가능성 조사(중복 A1~A10·사문 B·비대칭 C1~C3)의 판정을 받아 수정했다. 조사 중 발견된 사실: 마우스 커밋 경로의 position 변환(`converted`) 분기는 **생산부가 전체 src에 0곳**인 사문이었다 — `_computeNewPosition`·`clampStaticToContainer` 어디서도 `converted`를 만들지 않아 6개 소비 분기(활성/타깃 mousemove·mouseup 4곳 + `_applyReparentDragMove` 2곳)가 전부 도달 불가능했다. C2로 보고했던 "전환 시 startMouse 리셋·spanStartRect 미갱신 페어링 어긋남"은 이 사문 안의 잠재 결함이었다.

**B-32 다중 선택 타깃 스팬 커밋 (C1)** — 다중 선택 드래그에서 비걸침 타깃의 프리뷰는 `_spanDragPreviewRect`가 활성과 동일한 B-21 스트래들을 보이는데 커밋은 활성 frame만 `_applySpanDrop`을 통과했다. 실측 재현으로 **2계층**임을 확인했다:
1. `_finalizeDrop` 활성 스팬 커밋의 조기 `return;`가 **다중 선택 타깃 루프 전체를 우회** — 타깃은 드래그 중간 값(인라인 프리뷰 잔채 `style.left="154.167mm"`·중간 스텝 클램프 left=4)에 방치되고 `layoutMove` 미통지·미종결이었다.
2. 타깃 루프 자체에 `_applySpanDrop` 선행이 없어 활성이 스팬이 아닌 경로에서도 타깃은 reparent(단면 착지)로만 귀결되었다.

**수정 (`layout-edit-controller.ts`)**: ① 활성 스팬 커밋을 `return` 대신 `spanCommitted` 플래그로 마치고 reparent/일반 move 블록을 `if (!spanCommitted)`로 감싸 타깃 루프가 항상 실행되게 했다. ② 타깃 루프에 활성 경로의 미러로 `_applySpanDrop(target, …)` 선행을 추가(타깃의 시작 상자·시작 마우스는 mousedown 캡처, B-23).

**B-33 사문 전환 분기 제거 (C2)** — `converted` 소비 분기 6곳 제거 + `_computeNewPosition` 반환 타입에서 `converted?` 필드 삭제. 재도입은 tsc 컴파일 에러로 차단된다(행동 불변 — 도달 불가능 분기 제거이므로). `_applyPositionConversion`은 ESC 취소 복원 경로(1217/1227)에서 사용 중이라 유지.

**B-34 docMeta 스타일 정합 (C3)** — 편집 계층 5곳(LEC `_spanCtxForPage`/`_spanResizePreview`/`_spanDragPreviewRect`, IC `_spanRowContext`/`_spanPreviewPx`)이 raw `meta.paragraphStyle`를 전달하던 것을 엔진 경로(`DocumentEngine`)와 동일한 `?? {}` 정규화로 통일. 현재 `buildRowTable` 소비가 스프레드 병합(`{...docMeta.paragraphStyle, ...page.paragraphStyle}`)이라 undefined ≡ {}가 행동 동치지만, 향후 비스프레드 소비 유입 시 경로 분기 가능성을 구조적으로 차단한다.

**검증**: move-content **U 섹션 신설 7항목 → 101항목**(다중 선택 폴드 드래그: 타깃 스트래들 프리뷰 대칭·타깃 스팬 커밋 descriptor·커밋≡프리뷰·상대 오프셋 6라인 보존·콘텐츠 보존). **검출력 변이 실증**: (A) 타깃 pre-check 제거 → 타깃 단면 클램프 귀결 FAIL, (B) 조기 return 복원 → 타깃 인라인 잔채·미종결 FAIL. geometry **§18 신설 2항목 → 104항목**(buildRowTable·resolveCrossPage의 undefined≡{} 기하 동치 단언). 전 크로스페이지 패밀리(move-content 101·document-edit 55·geometry 104·overlap 6·threading 17·fidelity 42·print-node 14·rotation 21·overlap-node 16·edit/render/multipage/vpin/overflow 브라우저·gutter 11·rotation-reparent 5·transient-image-overlay 4·row-table) ALL PASS · tsc 0에러 · dist 스탬프 `a0a9a52d6229` · pdf-gen 40/40.

### 22.11 사문/dead 정리 (2026-11-09, 리팩터링 사전 조사 항목 — R6 선행 실행)

리팩터링 조사가 적발한 사문 3종을 정리했다. **전 행동 무변경**(소비 0건 export 제거·주석 수선)이며, 전수 src 스캔으로 조사 보고(3곳)보다 넓은 **연적 JSDoc 16곳**을 발견했다 — 이번 배치는 접촉 파일(LEC·frame.element.ts) 5곳을 정리했고 나머지 **11곳은 신규 발견(B5)** 로 판정 대기한다.

1. **Dead export 제거** (`cross-page-span.ts`): `pageAtX`(행-로컬 x→면, `pageAtRowX`의 1행 래퍼)·`localAabbOf`(AABB 회전 소스 로컬 사각형) — src·scripts·docs 전체 소비 0건. 전용 `AbsRect` import와 `pageAtRowX` 재import도 함께 정리(noUnusedLocals tsc 에러로 적발·확인).
2. **연적(이중) JSDoc 정리**: LEC `_getOrCreateDragState`·`_tryReparent` 문서가 Helpers 섹션 위에 떨어져 **어느 메서드에도 부착돼 있지 않은 고아**로 쌓여 있었다(실 메서드는 무문서) — 제자리 재부착(본문 실측으로 `@throws 없음` 추가). LEC `_findEditableFrameFromEvent` 이중 블록은 내용 병합(composedPath 순회 + TD static 제외 예외 서술 — 구 블록 2개 모두 보존). frame.element.ts `_propagateInheritStyle` 고아 문서 재부착 시 호출부 서술을 본문 실측으로 교정(`layout()`에서만 → `layout()`과 `refreshCrossPageLayout()`에서, 프레임/표/단락/이미지 4종 parentHeight). frame.element.ts `appendChildData` 중복 블록은 live 블록이 stale 블록을 완전 포함 → stale 삭제.
3. **사문 주석 갱신** (`frame.element.ts` `refreshCrossPageLayout`): "엔진 GC가 해석 폭/복합 단으로 갱신" → rev 7 연속 균등 단 계약으로 표현 교정. docs 내 "복합 단" 잔존 언급은 전부 역사 서술(§9.1 rev 5 기록·결함 표·커밋 표)로 판정 — 수정하지 않았다.

**검증(1차 배치)**: tsc 0에러 · engine-node 25 · geometry 104 · move-content 101 · document-edit 55 · threading 17 · print-node 14 · fidelity 42 · rotation 21 · overlap-node 16 ALL PASS · dist 스탬프 `13b4158b3e52` · pdf-gen 40/40.

**B5 완료 (연적 JSDoc 잔여 11곳 전수 정리)**: 고아/live 판별 결과 — **재부착 6**: document.element.ts `setMountManager`(tags 보강), insert-controller.ts `_getRootContainer`, document-engine.ts `DocumentEngineParent` 인터페이스·`get dirty()`(전사 오탈자 1건 교정), text-frame-engine.ts `getOffsetFromPoint`·`visibleChars`. **중복 삭제 4**: text-frame.element.ts 히트레이어 쌍둥이(부착본 유지), text-edit-controller.ts `_clearCompositionUnderline`(canvas overlay 관문 확장본이 stale 축약본을 포함), mapper `_getCursorPlacementFromEngine`(주차 시맨틱 확장본이 stale 앞블록을 포함), frame-engine.ts `absTransform` 구계약 블록(S→P 구버전 — @example이 절대 좌표 입력을 권해 §2.2 승격 계약 위반; 유일 순정 정보인 relLeft/relTop 게터 재사용 퀴크만 live 블록 앵커 불릿에 흡수). **병합 1**: page.type.ts `stories`(의미 서술 + `@deprecated` 태그 단일화). 전 src 재스캔 **연적 0건**.

**검증(B5)**: tsc 0에러 · engine-node 25 · geometry 104 · caret-parking 48 · ime ALL · text-click-focus ALL · move-content 101 · document-edit 55 ALL PASS · dist 스탬프 `7b40e5d8e140` · pdf-gen 40/40.

### 22.12 R2 — 드래그 확정·추종 공통 헬퍼 추출 (2026-11-09, 리팩터링 조사 A1·A2·A9)

B-32가 활성/타깃 확정 경로를 미러로 만든 것을 전제로, 드래그 코드의 2중 복제를 공통 헬퍼로 추출했다. **행동 불변** — 모든 게이트 조건·통지 페이로드·방어 주석(B-21·B-23·B-28·B-32)은 원문 그대로 이동했다.

1. **`_finalizeFrameDrop`** (A1·A9): `_finalizeDrop`의 활성 확정 블록(스팬 `spanCommitted` 플래그 + reparent/일반 move ~50행)과 타깃 루프 몸체(스팬 `continue` + 동일 시퀀스 ~50행)를 단일 헬퍼로 통합. 스팬 커밋의 early return은 이제 **프레임 국소**이고, B-32 불변식(타깃 루프 항상 실행)은 호출부의 무조건 루프 구조로 승격돼 우회가 구조적으로 불가능해졌다(플래그 변수 소거). 커밋/정리 시퀀스 `_clearSpanInline`+`applyHostTransform` 6곳 → 헬퍼 내 3곳.
2. **`_applyDragMoveForFrame`** (A2): mousemove rAF의 활성/타깃 이동 블록(~17행 ×2 — `_applyReparentDragMove` | cross-page 복귀 정리 + 그리드 스냅 대입)을 단일 헬퍼로. cross 해석 삼항은 앵커 폴백 값(활성 state의 lastClient)을 정확히 보존하기 위해 호출부에 유지했다.

**검증**: 전 크로스페이지 패밀리 ALL PASS(move-content 101 — U 7항목 포함 · document-edit 55 · geometry 104 · overlap 6 · threading 17 · fidelity 42 · print-node 14 · rotation 21 · overlap-node 16 · 브라우저 5종 · gutter 11 · rotation-reparent 5 · transient-image-overlay 4 · row-table · engine-node 25) · **검출력 재실증**: 헬퍼의 스팬 pre-check 제거 변이 → A·B·D·E·F·U 다중 FAIL(수트 전체가 재구조된 경로를 감지) → 복원 후 ALL PASS · tsc 0에러 · dist 스탬프 `0027afc749b3` · pdf-gen 40/40.

### 22.13 R3 — 걸침 편집 공유 기하 문맥 `span-edit-context.ts` (2026-11-09, 리팩터링 조사 A3·A4·A6)

LEC·InsertController가 각자 유지하던 걸침 편집 기하 코드를 공유 모듈(`src/edit/span-edit-context.ts`)로 통합했다. 문서 엔진 표면은 순환 import 회피를 위해 덕타이핑을 유지한다(DocumentEngine 직접 import 금지 — 기존 두 타입 블록의 주석 계약 승계). **행동 불변.**

1. **쌍둥이 소거 (A3)**: `_spanCtxForPage`(LEC) ≈ `_spanRowContext`(IC) ~45행 2중 → 공유 `buildSpanRowContext`(행 테이블 단일 소스 — 페이지 수집·메타·소유 엔트리 id 우선/pageNumber 폴백 매칭·행 페이지·화면/mm 원점). 컨트롤러 특화 입력만 잔류: LEC는 소유 면 파라미터, IC는 시작 커서 좌표의 면 해석. `_resolveSpanDocHost`/`_resolveSpanDoc`(~8행 ×2) → 공유 `resolveSpanDocHost`. 타입 2중(SpanEditDocEngine/SpanEditDocHost + IC SpanDocEngine/SpanDocHost) → SpanDocEngine·SpanDocHost·SpanRowCtx 단일화 — IC 문맥에 ownerEntry/ownerPageEl 가산 필드(소비부 영향 없음).
2. **메타 조립 5중 (A4)**: buildRowTable 2중 + resolveCrossPage 3중의 `{width, height, spread, pageStart, paragraphStyle: ?? {}, textStyle: ?? {}}` 조립 → `spanRowDocMeta`(B-34 `?? {}` 정규화의 단일 소스) + `spanRowPagesData`.
3. **소유 면 leftMm 조립 (A6)**: `rowPages.find(pageIndex)→?.leftMm ?? 0` 3중 중 2곳(드롭 프리뷰 오프셋·insert 렌더 기준) → 공유 `ownerLeftMm`. **1곳(리사이즈 프리뷰의 단일 면 폴백)은 gridCalculator를 소유한 엔트리 객체 자체를 소비하므로 find를 유지**했다 — 헬퍼 치환 시 tsc가 잔존 소비를 적발해 즉시 원문 복구 + 이탈 방어 주석("왜 이 사이트만 통합 안 했는가")을 남겼다. 이것이 R3 실행 중 유일한 실제 함정이었다.

**검증**: 전 크로스페이지 패밀리 ALL PASS(move-content 101 · document-edit 55 · geometry 104 · overlap 6 · threading 17 · fidelity 42 · print-node 14 · rotation 21 · overlap-node 16 · 브라우저 5종 · gutter 11 · rotation-reparent 5 · transient-image-overlay 4 · row-table · engine-node 25) · **검출력**: `resolveSpanDocHost` 항상 null 변이 → 44 FAIL(공유 경로 부하 실증) → 복원 ALL PASS · tsc 0에러 · dist 스탬프 `9d46cf75a552`(137→138 파일 — 신규 모듈 .d.ts) · pdf-gen 40/40.

### 22.14 R1·R4·R5 — 선언 기하 렌더 뷰·인코더 헬퍼·outside 예약 통합 (2026-11-09, 리팩터링 조사 A5·A7·A8)

**R1 — `declaredRenderRectOf` 엔진 export (A5)**: descriptor 없는 단일 면 배치(리사이즈 축소·collapse)의 프리뷰 rect 계산이 LEC에 2중(~15행)으로 재구현돼 있던 것을 엔진 순수 함수로 통합했다. **주의 — 이것은 `declaredRectOf`(해석기 뷰)와의 의도적 포크다**: 해석기 뷰는 contentHeight 클램프를 포함하지만 렌더 뷰는 클램프 없는 공식 `(N-1)×lineHeight + fontSize`다. 실측 결과 **커밋 렌더(`FrameEngine.absHeight`)는 contentHeight를 클램프하므로 선언 높이가 소유 면 잔여 콘텐츠 높이를 넘는 배치에서 프리뷰 ≡ 커밋이 어긋난다 — B-35 결함 후보** (클램프 정합은 행동 변경이라 별도 판정 대기. R1은 현행 시맨틱을 그대로 보존하는 순수 통합으로 수행).

**R4 — 자유 좌단 파생 (A7) — 통합 대상 아님 판정**: 조사 보고의 "4중"은 실측 결과 **1~3행 산술의 패턴 공유**(시작 상자+마우스 델타 파생)일 뿐 코드 블록 중복이 아니었다. 좌단/중심/양변 앵커로 소비 의미가 각기 달라 헬퍼화는 파라미터 수프가 된다 — 과도한 추상화 회피로 미수행.

**R5 — 인코더 헬퍼·outside 예약·컨테이너 자격 (A5·A8)**:
1. 인코더 공통 헬퍼(cross-page-geometry.ts): `spanPositionOf`(position 정규화 5중)·`spanPlacementOf`(SpanPlacement 조립 3중 — encodeSpanResizeRight 내부). 검출력: `spanPositionOf` 항상 static 변이 → move-content **4 FAIL**(Drop/Collapse absolute 인코딩 경로 실증). `spanPlacementOf` ownerPageIndex 오염 변이 → **0 FAIL — 선존 커버리지 갭 발견**(우측 다중면 리사이즈 샘플 부재; 리팩터링과 무관한 기존 공백, 회귀 표본 후보).
2. A8 outside 진입 예약 3중 → `_reserveReparentOutside`(B-23 앵커 캡처·히트테스트 서프레션·중복 예약 no-op — 예약 객체 반환형으로 소비부 null 좁힘 제공). 2사이트는 완전 동일 블록, 1사이트(일반 outside 진입)는 클램프 앵커 + 위치 고정 대입을 동반 — 고정 대입은 신규 예약 시에만 수행(기존 앵커 보존)을 가드+주석으로 명시.
3. `_findReparentContainer`의 frame 자격 검사 2중(`elementsFromPoint` 분기 ≡ 기하 보충 루프) → `_isFrameHostCandidate`(lock·비-frame 자식·table·편집 루트 스코프 — 탐지 경로 무관 동일 자격).

**검증**: 전 크로스페이지 패밀리 ALL PASS(항목 수 §22.13과 동일) · tsc 0에러 · dist 스탬프 `59a27ae93cbe` · pdf-gen 40/40.

### 22.15 B-35 — 단일 면 폴백 프리뷰 클램프 정합 (2026-11-09, §22.14 발견·판정 실행)

R1 조사에서 발견해 후보로 보고했던 B-35를 수정했다. `declaredRenderRectOf`(§22.14 R1 통합)의 static 분기에 contentHeight 클램프를 추가했다 — 커밋 렌더(`FrameEngine.absHeight`)와 해석기 뷰(`declaredRectOf`)가 모두 `min(raw, contentHeight − 선언 top)`로 자르는데 프리뷰 폴백만 raw를 그대로 보여, 선언 높이가 소유 면 잔여 콘텐츠를 넘는 배치(리사이즈 축소·collapse)에서 **프리뷰 ≡ 커밋이 어긋났다(C-5 위반)**. 클램프 공간은 세 뷰 공통의 콘텐츠 로컬(선언 top 라인 오프셋) 기준이다.

**회귀 표본** (move-content **V·W 섹션 신설 → 111항목**):
- **V(§22.14 커버리스 갭 폐쇄)**: 우측 다중면 리사이즈 — 리부트 후 xcm-span의 우측 에지를 p2 1단 우측(행-로컬 225.833mm)으로 축소(다중면 유지), 프리뷰 owner 로컬 rect(col2 x1=67.667 기점·폭 158.167)와 커밋 descriptor(destWidth 3→1)·선언(left 2·width 4)·콘텐츠 보존 단언. **검출력**: `spanPlacementOf` ownerPageIndex 오염 변이 → 프리뷰 left 257.7mm로 어긋나 **FAIL**(§22.14의 0-FAIL 갭 폐쇄 실증).
- **W(B-35)**: 선언 top 44 + height 8(잔여 28.8mm 초과) 배치의 우측 리사이즈 단일 면 축소 — 프리뷰 **28.80mm**(커밋 렌더와 동일 자)·커밋 DOM 28.80mm·선언 보존 단언. **검출력**: 클램프 되돌림 변이 → 프리뷰 raw **37.60mm** FAIL.

**검증**: move-content 111 ALL PASS · document-edit 55 · geometry 104 · overlap 6 · threading 17 · fidelity 42 · print-node 14 · rotation 21 · overlap-node 16 · 브라우저 5종 · gutter 11 · rotation-reparent 5 · transient-image-overlay 4 · row-table · engine-node 25 ALL PASS · tsc 0에러 · dist 스탬프 `e2b8912f550b` · pdf-gen 40/40.

### 22.16 B-36 — 걸침 수직 리사이즈 프리뷰 동등화 (2026-11-09, 사용자 보고)

**사용자 보고**: "걸침 프레임에 대해 리사이즈 시에도 걸침이 아닌 프레임과 같이 미리보기가 가능해야 합니다."

**실측 재현**: 걸침 프레임의 **하단 핸들** 드래그 중 DOM 박스 높이가 142.1px → 142.1px(동결), mouseup 커밋 때 196.5px로 점프. 비걸침 프레임은 같은 제스처에서 69.5px → 124.0px 실시간 추종. **원인**: `_spanResizePreview`가 상/하 핸들에서 `return null`(`if (!isLeft && !isRight)`)이라 수직 리사이즈가 프리뷰 없는 일반 setter 폴백으로 흘렀는데, 걸침 프레임은 선언 setter가 해석 렌더 박스를 갱신하지 못한다(B-16/C-3 — 해석은 문서 layout에서만 갱신) — 결과적으로 화면 동결 + 커밋 점프. 모서리(nw/ne/sw/se)도 수평 배치만 프리뷰하고 수직 성분을 무시했다(커밋은 `_applySpanResize`가 placement 후 computed.top/height를 덮어쓴다).

**수정 (`_spanResizePreview` — 전 방향 프리뷰)**:
1. **상/하 핸들**: descriptor 불변(수직 리사이즈는 걸침 배치를 바꾸지 않음)이므로, 커밋과 동일한 `_computeNewSize` 양자화 top/height를 현재 data에 덮어 `resolveCrossPage`로 재해석한 렌더 사각형을 인라인 박스로 보인다 — **프리뷰 ≡ 커밋(단일 소스 재해석)**. 비걸침 프레임은 기존 setter 경로가 이미 화면을 갱신하므로 계속 null로 개입하지 않는다.
2. **모서리 수직 병합**: 스팬 배치 인코더 결과(좌/우)에 커밋과 동일 규칙(top: isTop만, height: 상/하 성분 모두)으로 computed.top/height를 병합해 재해석한다 — 단일 면 폴백(`declaredRenderRectOf`)에도 병합된 데이터를 쓴다.

**회귀 표본** (move-content **X 섹션 신설 9항목 → 120항목**): 하단 핸들 +60px(≈3.3라인 → 양자화 +3)의 프리뷰 실시간성(mid inline 52.0mm·mid DOM 196.5px)·프리뷰≡커밋(mid DOM ≈ after DOM)·커밋 선언(height 11·descriptor 유지)·콘텐츠 보존, sw 모서리의 좌측 배치(col2→col1, 67.667→38.833mm)와 수직(52.0mm) 동시 반영·커밋(left 1·width 5·height 11)·콘텐츠 보존. **검출력 변이 실증**: (1) 수직 분기 되돌림 → mid 142.1px 동결·midStyle NaN **FAIL**(수정 전 결함 그대로 재현), (2) 코너 병합 제거 → midH 37.6mm(수평만) **FAIL** — 좌측 배치 단언은 통과해 정밀 귀속.

**검증**: move-content 120 ALL PASS · document-edit 55 · geometry 104 · overlap 6 · threading 17 · fidelity 42 · print-node 14 · rotation 21 · overlap-node 16 · 브라우저 5종 · gutter 11 · rotation-reparent 5 · transient-image-overlay 4 · row-table · engine-node 25 ALL PASS · tsc 0에러 · dist 스탬프 `3cab12d4f1f8` · pdf-gen 40/40.

**후속 보강 (텍스트 콘텐츠 리플로우)**: 사용자가 "미리보기 = 박스 외곽선이 아니라 크기 조정 중 **내용(특히 텍스트)이 실제 그 크기로 리플로우**되는 것"으로 명시했다. 실측: 비걸침은 리사이즈 중 텍스트가 실시간 재래핑(2단→1단, [4,6]→[10] 라인)인데 걸침은 동결(박스만 인라인 프리뷰, 텍스트 무변화)이었다. **원인**: 스팬 텍스트의 단/간격은 문서 레벨 해석(연속 균등 단)에서 오는데, 기존 프리뷰는 C-3(제스처 중 문단 재래핑·엔진 변이 금지)에 따라 인라인 박스만 반영했기 때문.

**수정 (`_spanResizePreview` 오버라이드 반환 + `_applySpanResizeContentPreview`)**: 프리뷰 해석(`resolveCrossPage` 결과)을 `CrossPageSpanOverride`로 변환해 프레임 엔진에 `applyCrossPageSpan`으로 일시 적용 + `refreshCrossPageLayout`으로 DOM 재렌더 — 스팬 텍스트가 예정 기하로 재래핑된다. `applyCrossPageSpan`은 descriptor(`_data.crossPage`)와 `_dirty`를 건드리지 않는 일시 오버라이드(스냅숏 경계는 커밋 소유)라 제스처 중 안전하고, mouseup 커밋이 실제 해석으로 재적용한다. **단일 면 폴백(해석 null)은 재래핑을 건너뛴다** — 일시 de-span(`applyCrossPageSpan(null)`)은 제스처 중 `crossPageSpan` getter를 소거해 커밋 전 조회가 비걸침으로 보이는 부작용이 있었다(edit-browser C-5 "드래그 중 폭 라이브 갱신"이 이걸 적발 — span을 find로 못 잡아 midWidth undefined). 박스는 inline이 이미 단일 면 rect를 보이므로 콘텐츠만 마지막 다중 면 기하를 유지하고 커밋이 재적용한다.

**C-3 스코핑 정리**: C-3의 "문단 재래핑 금지"는 F-6의 **문서 전체 재해석**(descriptor 변이 → `_requestDocumentLayout` → O(면수×프레임수²) + 관여 면 전 문단 재래핑)을 막는 계약이며, 여기서는 **단일 스팬 텍스트만 재래핑**한다(비걸침 리사이즈와 동일 비용 — 프레임 레벨, `DocumentEngine.layout()` 0회). edit-browser G-6(제스처 중 DocumentEngine.layout 0회)이 계속 통과해 스코핑을 실증한다.

**회귀 표본 (X 섹션 +1 → 121항목)**: sw 모서리 좌측 배치 변경(총단수 7→8)에서 **드래그 중 텍스트 재래핑** 단언(before=7 · mid=8 · after=8 — 프리뷰≡커밋) 추가. **검출력**: `_applySpanResizeContentPreview` 호출 제거 변이 → mid=7(미재래핑)·after=8(커밋만) **FAIL** — 라이브 재래핑 부재 정밀 귀속.

**후속 결함 (전환 콘텐츠 재래핑)**: 사용자 재보고 — "비걸침·걸침 리사이즈는 OK인데 비걸침↔걸침 **전환 후**부터 내용에 리사이즈 반영이 안 된다". 실측: 걸침→비걸침 축소(단일 면)에서 **재래핑이 끊겨** 콘텐츠가 마지막 다중 면 기하에 동결(7단 유지)했다. 원인은 단일 면 폴백에서 재래핑을 스킵(`if (!override) return`)한 것 — 일시 de-span의 `crossPageSpan` getter 소거 부작용(edit-browser C-5)을 회피하려던 조치였다.

**수정 (최종 — 단일 면 오버라이드)**: 단일 면 폴백에서 `override: null`(de-span) 대신 **단일 면 오버라이드**(`totalColumns = 단일 면 width`, `spanWidthMm/spanHeightMm = 단일 면 rect`)를 반환한다 — `_spanGridOptions(span)`의 균등 단 그리드가 균등 페이지에서 소유 면 그리드와 **동일 열 폭**이라 커밋(비걸침 소유 면 그리드)과 정합하면서, 매 rAF 다른 오버라이드로 텍스트가 **축소 폭을 연속 추적**한다. de-span은 `_data.width`(원본)로 한 번만 재래핑하고 이후 `applyCrossPageSpan(null)`이 no-op이라 "전환 후 프레임 틀만 리사이즈"가 됐다. edit-browser C-5 find는 단일 면 오버라이드가 `crossPageSpan`을 유지하므로 원복했다. 이로써 비걸침→걸침(해석 오버라이드)과 걸침→비걸침(단일 면 오버라이드 연속 추적) **양방향**이 드래그 중 연속 재래핑된다.

**회귀 표본 (Y 섹션 → 125항목)**: Y1 걸침→비걸침 **연속 축소**(7단→단일 면 4단→3단→2단, 드래그 중 다중 지점 단언·커밋 descriptor 소거)·Y2 비걸침→걸침(2단→4단 걸침, 해석 오버라이드·커밋 descriptor 생성) — 전환 중 텍스트 연속 재래핑 + 상태 전이 단언. **검출력**: de-span 되돌림 변이 → Y1 `samples=4단,4단,4단`(텍스트 동결) **FAIL** — "전환 후 틀만 리사이즈" 정밀 귀속.

### 22.17 B-37 — 걸침 좌측 핸들 경계 축소 시 폭 폭주·커밋 오배치 (2026-11-09, 사용자 보고)

**사용자 보고**: "걸침프레임의 왼쪽면에서 오른쪽으로 크기를 줄일때 왼쪽면이 아예 옆면으로 넘어가면 오히려 크기가 커져버리고 드랍을 하면 프레임자체가 엉뚱한 위치로 가버립니다."

**실측 재현** (좌측 핸들을 오른쪽으로, 7단 스팬: p1 4단 + p2 3단): 좌단 67.7mm → 180mm까지는 정상 축소(215.8→129.3mm), **190mm(p1/p2 경계)에서 동결**, **200mm(p2 진입)에서 170mm로 점프·확대**, 커밋은 p2 전체 폭(6단)으로 오배치. 두 개의 독립 결함이 중첩됐다:

1. **인코더 결함** (`encodeSpanResizeLeft` static 단일 면 축소 분기): `newDestCount <= 0`(좌단이 종점 면으로 넘어감)에서 `width = newOwnerGc.columnCount - left`(새 소유 면 **우단까지** 확장)를 써 **우측 종점을 버렸다**. 우측 핸들의 `encodeSinglePageRight`(ownerLocalRight 보존)와 absolute 분기(`rowRight` 보존)와 비대칭이었다. 수정: 구 스팬 우측 종점(`terminal.columnCoords[destWidth-1].x2` 행-로컬)을 새 소유 면 로컬로 환산해 `columnCountUntil(...) - left`로 폭을 산출한다.
2. **reparent delta 이중 적용** (`_applySpanResize` → mouseup): 좌측 핸들은 소유 면이 바뀌므로 `_applySpanPlacement`가 새 frame을 생성(removeChildData + appendChildData)한다. 그런데 mouseup이 여전히 **구(舊·detached) frame**으로 `frame.left=...`를 적용하고 그로부터 delta(-1, -2)를 산출해 `_applyMultiResize`에 흘렸다 — `el !== mainFrame`이라 새 frame(선택된)에 **이중 적용**돼 left 1→0·width 2→1로 붕괴했다(드롭 경로 `_applySpanDrop`은 `applied`를 직접 쓰는 올바른 패턴이었음). 수정: `_applySpanResize`가 `applied`(실제 배치 frame)를 반환하고 mouseup이 delta/dispatch를 `applied` 기준으로 수행한다 — reparent 시 prevLeft=applied.left=최종값이라 delta=0, 이중 적용 소거.

**회귀 표본 (Z 섹션 신설 3항목 → 128항목)**: 좌측 핸들 150/200/230mm 연속 축소의 DOM 폭(158.2/83.5/54.7mm)이 경계에서 커지지 않음 + 커밋 소유 면 전환(owner xcm-p2)·우측 종점 보존(left 1·width 2)·descriptor 소거 단언. **검출력 변이 실증**: (1) 인코더 보존 되돌림 → samples `158.2/170.0/141.2`(폭주)·커밋 W=5 **FAIL**, (2) `applied`→`frame` 되돌림 → 커밋 L=0·W=1(이중 적용) **FAIL** — 두 결함 정밀 귀속.

**검증**: move-content 128 ALL PASS · document-edit 55 · geometry 104 · edit/render/multipage/vpin/overflow 브라우저 5종 · fidelity 42 · threading 17 · print-node 14 · rotation 21 · overlap-node 16 · overlap 6 · transient-image-overlay 4 · rotation-reparent 5 · gutter 11 · engine-node 25 ALL PASS · tsc 0에러 · dist 스탬프 `c7da6ace20b5` · pdf-gen 40/40.

### 22.18 B-38 — 걸침 텍스트 오버플로 표시 누락 (2026-11-09, 사용자 보고)

**사용자 보고**: "걸침 텍스트프레임에서는 텍스트 오버플로 처리가 안됩니다."

**실측 재현**: `render-error` 이벤트와 `overflow` 값은 정상 발화하지만, **시각적 오버플로 표시(빨간 스트립)가 canvas 기본 렌더 모드에서 통째로 누락**됐다. §8.3의 걸침 표시(`_applySpanOverflowIndicator`)는 DOM 모드의 마지막 `x-layout-column` boxShadow를 썼는데, 기본 렌더 모드(`DEFAULT_PARAGRAPH_RENDER_MODE='canvas'`)에는 컬럼 요소가 없어 `querySelectorAll('x-layout-column')`이 0개 → 표시 미적용. 비걸침은 호스트 boxShadow(렌더 모드 무관)라 정상 동작해 비대칭이었다. 기존 검증(`verify-cross-page-overflow-indicator-browser`)은 `renderMode='dom'`을 강제해 이 공백을 못 잡았다.

**수정 (최종 — 호스트 boxShadow 통일)**: 걸침도 비걸침과 **동일하게 호스트 boxShadow**로 표시한다 — `_applyStyle`의 `boxShadow: this._hasOverflow && !this._isSpanChild() ? … : ''` 분기를 `this._hasOverflow` 단일 조건으로 바꾸고, `_isSpanChild()`·`_applySpanOverflowIndicator()`(마지막 단 boxShadow)를 제거했다. 근거: **rev 7 "연속 공간"이 면 경계 거터(composite)를 폐지**했으므로(cross-page-span.ts L10), 걸침 텍스트프레임 호스트 박스도 콘텐츠(균등 단) 전폭이어서 "거터 비침"이 구조적으로 발생하지 않는다(실측: 스팬 호스트 폭 215.84mm = 7개 균등 단 콘텐츠, 페이지 인접). §8.3의 "마지막 단 하단" 특수 분기는 composite 거터 모델의 잔재였다.

**회귀 표본** (overflow-indicator 9항목): DOM·canvas 양 모드에서 걸침 호스트 빨간 스트립(비걸침과 동일)·비걸침 호스트 스트립 유지·오버플로 없는 스팬 무표시 단언.

**검증**: overflow-indicator 9 ALL PASS · 전 패밀리(move-content 128·geometry 104·fidelity 42·threading 17·print-node 14·rotation 21·overlap-node 16·overlap 6·transient-image-overlay 4·rotation-reparent 5·gutter 11·edit/render/multipage/vpin 브라우저·remount-canvas·canvas-thread-editing·visual-render 9) ALL PASS · engine-node 25 · tsc 0에러 · dist 스탬프 `fe3d89a1c2bf` · pdf-gen 40/40.

### 22.19 B-39 — 우측 그랩 걸침 캐치 순간이동 잔여 (2026-11-09, 사용자 보고)

**사용자 보고**: "비걸침 프레임을 끌고 옆페이지로 이동시키고 있으면 페이지를 넘어서 걸쳐지는 순간 순간적으로 프레임 전체가 옆쪽 페이지로 넘어갔다가 다시 돌아옵니다."

**실측 재현 (정밀 스텝 드래그 — 우측 그랩)**: B-31이 좌측(라벨) 그랩으로 캐치 구간 순간이동을 막았지만, **그랩점이 상자 우단 근처**인 우측 그랩에서는 상자 우단이 폴드를 넘는 순간 커서(그랩점)도 함께 타 면에 있어 B-31 게이트("커서 ∪ 상자 좌단이 타 면 위")가 캐치 구간에서도 열린다 — 상자 전체가 타 면 1단으로 순간이동했다가 좌단이 걸침 가능 단(col5)에 도달해야 스트래들로 돌아온다. B-31의 L2는 좌측 그랩으로 커서를 소유 면에 고정해 이 구멍을 방치했다(스크립트 주석에 "우측 그랩이면 커서가 폴드를 넘어 게이트가 정당히 열린다"고 명시).

**원인 (B-31 게이트의 과포함)**: B-31의 "커서 ∪ 상자 좌단" 게이트는 커밋의 reparent 트리거(`cursorOverOther ∪ boxDrop`)를 그대로 미러했지만, 이 트리거 자체가 **커서 우선**이라 상자가 소유 면에 남아 있는 캐치 구간(스팬 인코딩 remaining<1)에서 커서만 타 면에 있어도 reparent/스냅이 발동했다. 커밋이 잔류 no-op인데 프리뷰만 타 면으로 순간이동하는 프리뷰 ≢ 커밋 위반이다.

**수정 (`layout-edit-controller.ts` 2곳 + 헬퍼)**:
1. **reparent 트리거 교정** (`_finalizeFrameDrop`): 커서 판정(`cursorOverOther`)을 단독 트리거에서 제거하고, **상자가 소유 면을 벗어난 뒤**(상자 좌단이 거터 또는 타 면)에만 열리도록 게이트한다 — `boxDrop`(좌단 타 면 착지) ∪ `cursorOverOther && boxLeftOffOwner`(커서가 타 면 + 상자 좌단이 소유 면 밖). 상자 좌단이 소유 면에 남아 있으면(캐치 구간) 그랩 위치와 무관하게 잔류 no-op. 커서 판정은 트리거가 아니라 앵커 선택(커서 우선 — B-28)에만 쓴다.
2. **스냅 프리뷰 게이트 교정** (`_snapCrossPageStaticPreview`): B-31의 "커서 ∪ 상자 좌단"을 커밋과 동일한 자(`상자 좌단이 타 면` ∪ `커서가 타 면 && 상자 좌단이 소유 면 밖`)로 좁힌다 — 캐치 구간은 자유 추종 transform이 맡아 추종→스트래들로 연속 전환된다.
3. **공유 헬퍼 `_boxLeftPageOf`**: 상자 좌단 자유 위치의 면·좌표를 반환(소유 면/거터(null)/타 면 구분 없이 원면) — `_finalizeFrameDrop`이 "소유 면 밖"(거터·타 면)과 "타 면 착지"(비소유 면)를 한 번의 `resolvePageAtPoint`로 판정한다. 기존 `_boxDropAnchor`(타 면일 때만 좌표)를 흡수·제거(dead code, B-28 "좌단·중심 아님" 계약은 헬퍼 문서로 승계).

**회귀 표본 (move-content L3 신설 4항목 → 132항목)**: 우측 그랩(`rect.right - 10`)으로 `xcm-catch-r`(p2 플러시 우측 4-5단, B-31의 `xcm-catch`와 동일 기하)을 p2|p3 폴드로 끌어 ① 캐치 구간 순간이동 0 ② 자유 추종 drift ③ 캐치 돌파 스트래들(w=86.1mm 폴드 관통) ④ 드롭 커밋≡프리뷰·걸침 전환·콘텐츠 보존을 단언한다. **검출력**: 수정 전 게이트("커서 ∪ 상자 좌단")에서 L3 2항 FAIL(teleport=8/8) — 우측 그랩 순간이동 재현.

**검증**: move-content **132 ALL PASS**(L2 좌측 그랩·L3 우측 그랩 모두) · document-edit **55**(일반 move·static cross-page·editableRootId reparent — 커서 우선 앵커·거터 좌단 착지 보존) · gutter 11 · rotation-reparent 5 · cross-page-overlap 6 · cross-page-edit-browser ALL PASS · tsc 0에러. (엔진 무변경 — snapshot·pdf-gen은 rev 7 결과 승계. dist 재빌드 필요: `npm run build`.)

### 22.20 B-40 — move 드래그 걸침 전환 중 내부 콘텐츠 실시간 재래핑 (2026-11-10, 사용자 보고)

**사용자 보고**: "정적 비걸침 프레임을 옆페이지로 드래그해 걸침 프레임으로 전환할 때, 드래그 중 단 너비/거터 때문에 프레임 폭이 바뀌는데도 내부 하위 프레임·텍스트·표·이미지가 변경 전 모습 그대로 유지됩니다. 텍스트라면 오버랩도 적용돼야 합니다."

**원인**: resize 경로(`_onResizeMouseMove`)는 B-36에서 `_applySpanResizeContentPreview`(`applyCrossPageSpan` + `refreshCrossPageLayout`)로 스팬 텍스트를 예정 기하로 실시간 재래핑했지만, **move/drop 경로(`_applyReparentDragMove`)는 `_spanDragPreviewRect`가 반환하는 인라인 박스(`left/top/width/height`)만 호스트에 반영하고 내부 콘텐츠를 재래핑하지 않았다**(§10.4, B-18/B-21은 위치/크기 프리뷰만). 따라서 드래그 중 폭 변경이 화면 콘텐츠에 반영되지 않고 mouseup 커밋(`doc.layout`)에서야 재래핑됐다.

**수정 (`layout-edit-controller.ts`)**:
1. `_spanDragPreviewRect`가 스팬 배치 구간에서 `override: CrossPageSpanOverride`(`encodeSpanDrop`+`resolveCrossPage`의 `renderRect`/`spanWidthMm`/`totalColumns`)를 함께 반환하도록 확장 — 콘텐츠 프리뷰가 resize와 동일 인코더를 소비해 프리뷰 ≡ 커밋 유지.
2. `_applyReparentDragMove`가 스팬 구간·스트래들 구간 모두에서 `_applySpanContentPreview`(구 `_applySpanResizeContentPreview` — move/resize 공용으로 일반화)로 내부 콘텐츠를 실시간 재래핑. 자식 텍스트 오버랩은 `applyCrossPageSpan` → `overlayElements`(z-index 우선순위) 경로로 재주입.
3. **역방향(걸침→비걸침 수렴)도 동일 적용**: collapse 구간(`encodeSpanCollapse`)은 `override: null`(de-span) 대신 **단일 면 오버라이드**(`totalColumns = 단일 면 width`, B-36과 동일)를 반환해 콘텐츠가 수렴 폭을 드래그 중 연속 추적한다 — de-span(null)은 `_data.width` 원본으로 한 번만 재래핑해 수렴 폭을 놓치고 선언 데이터를 흔들므로 금지(초기 구현의 K·S·R3 회귀 원인).
4. 복원 경로: `FrameDragState.spanStartOverride`에 드래그 시작 시점의 커밋 스팬 오버라이드를 캡처하고, 스팬 커밋 미수렴 드롭(일반 move/reparent)·ESC·중도 실패에서 `applyCrossPageSpan(spanStartOverride)`로 복원(스팬이면 커밋 기하, 비스팬이면 null) — 잔여 프리뷰 오버라이드가 프레임을 스팬으로 계속 렌더하는 것과, 복원 전 `getBoundingClientRect`를 읽는 reparent 좌표 계산이 스팬 기하를 읽는 것을 동시에 봉쇄.

**계약 메모**: C-3(제스처 무변이)의 "문서 전체 재해석 금지"는 유지 — 단일 스팬 프레임의 콘텐츠 재래핑만 허용(resize B-36과 동일 비용, `DocumentEngine.layout()` 0회 — G-6 단언 통과). 이번 변경은 §10.4 move 드래그에 resize와 동일한 단일 스팬 콘텐츠 프리뷰를 적용한 것이며, 외부 면 오버랩(foreign overlay) 재계산은 기존대로 커밋(doc.layout) 소관이다. (이후 §22.22에서 제스처 중에도 `refreshForeignOverlayPreview`로 재계산하도록 확장)

**검증**: tsc 0에러 · move-content **ALL PASS**(K·S·R3 수렴·프리뷰≡커밋 포함) · cross-page-edit-browser ALL PASS(G-6 제스처 layout 0회/커밋 1회) · cross-page-overlap 6 · document-edit 55 · geometry 104 · fidelity 42.

---

### 22.21 B-41 — 비걸침 프레임 좌측 리사이즈로 걸침 전환 시 우측 끝점 수축·복귀 잔존 (2026-11-10, 사용자 보고)

**사용자 보고 ①**: "비걸침 프레임의 왼쪽면을 왼쪽으로 늘려 왼편 페이지와 걸침상태로 만들면 비정상적으로 동작한다(소유 페이지가 오른편에서 왼편으로 전환되며 걸침 프레임으로 전환되는 상황)."
**사용자 보고 ②**: "마우스를 떼지 않고 다시 오른쪽으로 이동시켜 왼쪽 끝을 오른쪽 면으로 가져가면 비정상 동작한다(왼쪽 면으로 왔다가 다시 오른쪽 면으로 돌아갈 때)."

**원인 ①(전환 인코딩)**: `encodeSpanResizeLeft`(`cross-page-geometry.ts`)는 좌측 리사이즈의 **고정된 우측 끝점**을 끝 면(구 소유 면) 폭으로 인코딩해야 하는데, 끝 면 폭을 기존 descriptor에서 읽었다. 비걸침 프레임은 `crossPage` descriptor가 없어 `frameData.crossPage?.destWidth ?? 1` / `destWidthMm ?? 1`이 **기본값 1**로 떨어져, 끝 면 부분이 원래 폭(예: 3단) 대신 **1단/1mm로 수축**했다. `oldDestCount = 0` → `terminalIndex = ownerIndexInRow`(구 소유 면)라 소유 면·`destCount` 판정은 정확했고, 끝 면 폭 유도만 누락됐다. B-37은 반대 방향(걸침→단일 면 수렴, `newDestCount <= 0`)만 수정했고 비걸침→걸침(`newDestCount > 0` + descriptor 부재) 방향은 공백이었다.

**원인 ②(복귀 잔존)**: 리사이즈 프리뷰는 걸침 구간에서 `applyCrossPageSpan(spanOverride)`로 `_crossPageSpan` 콘텐츠 오버라이드를 걸었다. move/drop 경로(B-40)는 `FrameDragState.spanStartOverride`로 시작 오버라이드를 캡처하고 취소/단일 면 낙하 시 복원하지만, **리사이즈 경로(`FrameResizeState`)에는 이 캡처·복원이 없었다**. 따라서 같은 제스처에서 왼쪽 끝이 왼편 면으로 갔다가 다시 오른편 면으로 돌아오면 `_spanResizePreview`가 null(단일 면)을 반환해 `_clearSpanInline`만 하고 콘텐츠 오버라이드는 잔존했다 — 텍스트가 걸침 폭으로 동결된 채 박스만 단일 면 기하로 돌아갔다. mouseup 커밋(단일 면 → `_applySpanResize` null)과 ESC 취소도 동일하게 오버라이드를 복원하지 않았다.

**수정 ① (`cross-page-geometry.ts` — `encodeSpanResizeLeft`)**:
1. static: `destWidth = frameData.crossPage?.destWidth ?? clamp(left + width, 1, terminalGc.columnCount)` — 비걸침의 우측 끝점(단 `left+width-1`)을 끝 면(구 소유 면) 단수로 환산.
2. absolute: `destWidthMm = frameData.crossPage?.destWidthMm ?? clamp(paddingLeft + left + width - terminalContentLeft, 1, editableWidth)` — `relLeft(=paddingLeft+left)+width`(border 우측 끝)를 끝 면 content 좌측 기준 mm로 환산.

descriptor가 있으면 기존 값 그대로 유지(걸침 프레임 리사이즈 무영향). `terminalEntry`/`terminalGc`를 static 분기 상단으로 호이스트해 `newDestCount <= 0`(B-37) 분기와 동일 엔트리를 공유한다.

**수정 ② (`layout-edit-controller.ts` — 리사이즈 오버라이드 캡처·복원)**:
1. `FrameResizeState`에 `spanStartOverride` 필드 추가, `_startResize`에서 `frame.engine?.crossPageSpan ?? null` 캡처(move 경로와 대칭).
2. `_onResizeMouseMove` null 분기(단일 면)에서 `_applySpanContentPreview(frame, state.spanStartOverride)`로 복원 — 걸침 프리뷰가 걸었던 오버라이드를 단일 면 기하로 원복.
3. `_onResizeMouseUp`에서 `_applySpanResize`가 null(단일 면 커밋)이면 동일하게 복원.
4. `_onResizeKeyDown`(ESC)에서 `state.spanStartOverride`로 복원 — 비걸침 시작이면 null, 기존 걸침 프레임이면 커밋 스팬으로 복귀.

**검증**: tsc 0에러 · geometry **111/111**(신설 8b — static/absolute 비걸침→걸침: 소유 면 전환·destCount=1·우측 끝점 보존(destWidth=5/destWidthMm=74)·렌더 우측 끝 == 원본 우측 끝 mm 단언) · fidelity 42 · overlap-node 16 · move-content **ALL PASS**(신설 Y3 — 비걸침→걸침→비걸침 왕복: `before=2단/span=false → mid=5단/span=true → return=2단/span=false → after=2단/desc=false` — 복귀 시 오버라이드 원복 단언) · edit-browser ALL PASS(G-6) · document-edit 55.

---

### 22.22 B-42 — 리사이즈/드래그 걸침 전환 중 foreign overlay 프리뷰 재계산 (2026-11-10, 사용자 보고)

**사용자 보고**: "비걸침 텍스트 프레임을 리사이즈해 걸침으로 전환할 때, 제스처 중(마우스업 전)에는 프레임 폭(스팬 폭)은 실시간 재래핑되지만 타 면 이미지에 대한 텍스트 오버랩 회피(foreign overlay)가 적용되지 않는다. 커밋(마우스업) 후에는 정상이다."

**원인**: B-40의 move 콘텐츠 프리뷰는 내부 콘텐츠(단/폭) 재래핑만 실시간화했고, foreign overlay 재계산은 커밋(`doc.layout`) 소관으로 남겨뒀다(§22.20 계약 메모). 제스처 중 `applyCrossPageSpan` → `_syncTextFrameForSpan`이 `overlayEngines: this.overlayElements`를 재주입하지만, 이 시점의 `PageEngine.foreignOverlays`는 프리뷰 스팬 기하로 아직 재열거되지 않아(커밋 전) 빈 목록이다 → 타 면 이미지가 주입되지 않는다. 크기(단/폭)는 그리드 체인(X grid → 텍스트 `parentModel`)으로 따라가므로 정상 재래핑되는 것과 대비된다.

**수정**:
1. `DocumentEngine.refreshForeignOverlayPreview()` 신설 — `layout()` 전체 재해석 없이(제스처 중 `DocumentEngine.layout()` 0회, C-3/G-6 유지) `buildRowTable` + `_buildForeignOverlays` + `refreshOverlaysAfterCrossPage`만 수행. 프리뷰 스팬 AABB는 `applyCrossPageSpan`이 `_crossPageSpan`을 갱신하므로 `_buildForeignOverlays`가 `rotatedAabbOf()`로 자동 소비한다.
2. `_applySpanContentPreview`(move/resize 공용 단일 진입점)가 `applyCrossPageSpan` 직후 이 메서드를 호출 — 스팬 적용과 복원(단일 면 수렴/취소) 양방향 모두 재열거되어, 비걸침 AABB에서는 목록이 비워진다(sticky 클린업).

**계약**: 프리뷰 ≡ 커밋(C-5)이므로 커밋의 `_resolveCrossPage → _buildForeignOverlays`가 동일 기하로 재계산해 정합하다. G-6 단언(제스처 중 layout 0회/커밋 1회)은 그대로 유지된다. **별첨 — (b) 중첩 콘텐츠 검증**: 프레임 내 텍스트+이미지(중첩 FrameEngine)의 **내부** 오버랩은 이 변경과 무관하게 이미 정상 동작한다(제스처 중에도) — `_syncContentEnginesForSpan`이 직계 콘텐츠만 순회해도, DOM `refreshCrossPageLayout` → 자식 `frame.layout()` 재귀와 엔진 `refreshOverlaysAfterCrossPage` → `_refreshTextFrameOverlays` 재귀가 중첩 리프 텍스트의 overlay·기하를 재주입하기 때문. `verify-cross-page-nested-overlap-node.mjs`(6항목)·`verify-cross-page-nested-overlap-browser.mjs`(7항목)로 고정(별도 수정 불필요).

**검증**: tsc 0에러 · `verify-cross-page-resize-overlap-preview.mjs` 신설 6항목(사전 비접촉·드래그 중 스팬 프리뷰 활성·드래그 중 foreign overlay 주입·커밋 대조·런타임 에러 0) · overlap-node 16 · move-content ALL PASS · edit-browser ALL PASS(G-6) · cross-page-overlap 6.

### 22.23 B-43 — 걸침 전환(소유 면 전환) 중 foreign overlay 프리뷰 재계산 (2026-11-10, 사용자 보고)

**사용자 보고**: "좌/우 스프레드에서 우페이지(R)에 텍스트 프레임 T와 이미지 프레임 I가 이미 오버랩(I의 z > T의 z, T가 I를 피해 래핑 — 같은-페이지 sibling 오버랩)되어 있을 때, T를 좌향 드래그로 좌페이지(L)에 걸치게 전환하면(소유 면 R→L), 드래그 중에는 T↔I 오버랩이 갱신되지 않는다. 드랍(커밋)하면 정상."

**근본 원인** (3중):
1. **소유 면 판정 이중 소스**: `_enumerateForeignPairs`가 소속을 물리 멤버십(`childFrameEngines`)으로 판정해, 제스처 중 T가 여전히 R에 남아 있는 동안 T↔I를 "같은 면"으로 skip했다. (B-42의 `refreshForeignOverlayPreview`는 foreign "재열거"만 하므로, 같은 면에 남은 두 프레임에 대해 foreign 쌍을 만들 수 없다.)
2. **좌표 이중 소스**: 스팬 프레임의 `rotatedAabbOf()`/`absTransform`이 병진 앵커로 `relLeft`(물리 부모 로컬)를 쓰는 반면 `absRect`/`absLeft`는 `renderRect`(소유 면 로컬)를 쓴다. 정방향(소유 면 == 물리 부모)은 두 값이 같아 발산이 가려지고, 역방향(소유 면 전환)에서만 드러난다.
3. **DOM 재파생 덮어쓰기**: `refreshCrossPageLayout` → `text-frame._layoutStructure`(및 비동기 `render()`의 `_layoutStructure`)가 `overlayEngines`를 `parentFrameEngine.overlayElements`(물리 부모)로 재파생해, foreign 주입을 덮어쓴다.

**수정**:
1. `CrossPageSpanOverride`에 `ownerPageIndex?: number` 추가 — 커밋(`_resolveCrossPage`)·프리뷰(리사이즈/드래그 5곳) 양쪽에 동일 주입(C-5).
2. `_enumerateForeignPairs`를 논리 소유 면(`ownerPageIndex`) 기준 재배정(`ownedByIndex` 그룹) + `_buildForeignOverlays` 토폴로지 키에 논리 소유 면 반영.
3. `FrameEngine.absTransform` 스팬 인식 — 스팬이면 병진 앵커를 `absLeft`/`absTop`(소유 면 로컬)으로, 부모(페이지, identity) 변환 생략. `rotatedAabbOf`·`absTransformS`가 자동 정합.
4. `FrameEngine.applySpanForeignOverlays` + `_spanForeignOverlays` 필드 + `overlayElements`가 스팬(역방향)에서 논리 소유 면 오버레이만 소비. `_syncSpanForeignOverlays`(DocumentEngine)가 소유 면 ≠ 물리 부모인 스팬 프레임을 항상 재주입하며, `_spanOverlaySet`이 foreign + 논리 소유 면 교차 sibling(높은 z) 합집합을 조립해 sibling 오버랩 누락을 방지.
5. `_applySpanContentPreview` 순서 — foreign 주입을 `refreshCrossPageLayout` 이후로.

**계약**: 제스처 중 `DocumentEngine.layout()` 0회(G-6) 유지. 프리뷰 ≡ 커밋(C-5) — 정방향(소유 면 == 물리 부모)은 `_spanForeignOverlays`가 비어 물리 부모 기반으로 폴백해 byte-identical.

**검증**: tsc 0에러 · `verify-cross-page-owner-transition-overlap.mjs` 신설 6항목(사전 sibling 오버랩·좌향 드래그 중 소유 면 전환·드래그 중 foreign overlay 주입·커밋 대조·런타임 에러 0) · `verify-cross-page-resize-overlap-preview-sources.mjs` 신설 11항목(문제 A — 텍스트/빈 프레임 foreign overlay source 일반화) · overlap-node 16 · nested-overlap node 6/browser 7 · rotation-overlap 46 · rotation-transform 44 · cross-page-rotation 20 · move-content ALL PASS.

### 22.24 오버랩 후보 필터 단일 루틴 통합 (`overlay-filter.ts`) (2026-11-10, 사용자 보고)

**사용자 보고**: "걸침프레임(교차 페이지 스팬)의 오버랩 처리(z-index)가 이동(드래그)·커밋/배치·리사이즈 상태별로 다르다. 커밋/배치가 의도된 설계이므로 그것에 맞춰, 상태별로 루틴을 따로 두지 말고 공통 루틴으로 통합하라."

**근본 원인**: 커밋/배치는 `FrameEngine.overlayElements` 게터가 z-순서(`e.zIndex > this.renderZIndex`)·textWrapMode(`none` 제외)·기하 교차(`checkTextWrapMm`) 3-게이트를 적용한다. 그러나 드래그 중 임시 오버레이 병합(`PageEngine._refreshTextFrameOverlays`)은 `_transientOverlays`를 `overlayElements`를 경유하지 않고 `checkTextWrapMm`(기하 교차)만 걸어 직접 concat했다. 결과적으로 드래그 중에는 z가 낮은 프레임도 회피되고, 커밋 후에는 게이트를 통과하지 못해 회피가 사라지는 불일치가 있었다. 이는 `§11.3`이 "(`transientOverlays` 채널은 `overlayElements`를 경유하지 않아 지금까지 드러나지 않았을 뿐)"이라고 이미 예고한 경로다.

**수정**:
1. `src/engine/overlay-filter.ts` 신설 — `OverlayCandidate`·`OverlayConsumer` 구조 인터페이스 + `filterOverlayCandidates(consumer, candidates)` 순수 함수. `overlayElements`의 3-게이트 로직을 그대로 추출(제네릭 `T extends OverlayCandidate`로 입력 타입 보존).
2. `frame-engine.ts` `overlayElements` — 후보(형제 + foreign)에서 `e !== this` 제외 후 `filterOverlayCandidates(this, candidates)` 호출로 대체. 커밋/배치 경로 동작 byte-identical.
3. `page-engine.ts` `_refreshTextFrameOverlays` — `checkTextWrapMm(be.absRect, t.absRect)` 단독 필터를 `filterOverlayCandidates(be, this._transientOverlays)`로 대체해 z-게이트·textWrapMode 게이트를 드래그 경로에도 동일 적용.

**계약**: `TransientOverlay.zIndex`가 `source.renderZIndex`를 위임(§11.3)하므로, 드래그 후보가 커밋 경로와 동일한 `renderZIndex` 비교를 받는다. 엔진-우선 원칙 유지(순수 함수, DOM 무참조, `verify-engine-node.mjs` 통과). 기하 게이트 기준이 `be.absRect` → `be.rotatedAabbOf()`로 승격되어 회전 소비자 프레임에서도 커밋 경로와 정합(비회전은 byte-identical). 문서/표 엔진 파일 수정 0건.

**검증**: tsc 0에러 · `verify-engine-node.mjs` 25 · `verify-cross-page-overlap.mjs` 6(드래그 중 TransientOverlay 주입 → 드롭 후 FrameEngine 대체) · `verify-cross-page-overlap-node.mjs` 16 · `verify-cross-page-nested-overlap-node.mjs` 6 · `verify-cross-page-resize-overlap-preview.mjs` 6 · `verify-cross-page-resize-overlap-preview-sources.mjs` 11 · `verify-transient-image-overlay.mjs` 4 · `verify-overlap-none.mjs` 7 · `verify-document-edit.mjs` 55 ALL PASS.

### 22.25 렌더 z-순서 단일 규칙 통합 (`renderZIndex` — 페인트·회피·인쇄) (2026-11-10, 사용자 보고)

**사용자 보고**: "2·3페이지 사이에 걸친 프레임이 이동(드래그) 시에는 3페이지 텍스트프레임 위에, 놓으면(커밋) 그 아래로 온다." — 시각 페인트 순서가 드래그/커밋 간에 불일치.

**근본 원인**: D-12(스팬 z≥1)를 구현하는 데 **이중 소스**가 있었다 — B-4가 이미 "스팬 z≥1을 `_data.zIndex` 변이로 처리하면 DOM/round-trip 이중 소스"로 경고하고 `renderZIndex` 단일 규칙을 택했지만, 그 규칙이 **텍스트 회피에만** 적용되고 있었다. DOM 페인트(`frame.element.ts _applyStyle`의 `this.zIndex`)·인쇄(`Math.max(1, frame.zIndex)` 직접 복사)·회피 후보(선언 `zIndex`)는 여전히 선언값을 써서, 스팬의 유효 z가 커밋/드래그 간에 갈렸다.

**수정** — 렌더 결정 전부를 `renderZIndex`(스팬 `max(1, zIndex)`) 단일 규칙으로 통합:
1. `frame.element.ts` — `renderZIndex` getter 신설(엔진 위임, 엔진 없으면 `zIndex` 폴백), `_applyStyle` 페인트 `zIndex: ${this.renderZIndex}`.
2. `overlay-filter.ts` — 후보 인터페이스·필터를 `renderZIndex`로(양쪽 모두 유효 렌더 z 비교 — §22.24의 후속).
3. `transient-overlay.ts` — `renderZIndex` getter 추가(소스 `renderZIndex` 위임).
4. `document-engine.ts`(676·796)·`page-engine.ts`(1091) — 인쇄 z 순서를 `Math.max(1, …)` 직접 복사 → `frame.renderZIndex`로.

**계약**: 선언 `zIndex`는 사용자 순서(bring-to-front `maxZ+1`, reparent, role 복원, 직렬화) 전용으로 유지하고, 렌더 페인트·회피·인쇄는 `renderZIndex`만 쓴다. 인코더의 `zIndex = Math.max(1, …)` 강제는 유지(직렬화 값 보존·역호환)하되 이제 무해한 중복이 됐다. 렌더 정렬(`frame/page/td.element.ts`의 `render()` 재귀 순서)은 중첩 콘텐츠(비스팬) 정렬이라 선언 `zIndex` 그대로 — 페인트와 무관.

**검증**: tsc 0에러 · `verify-engine-node.mjs` 25 · `verify-cross-page-overlap.mjs` 6 · `verify-cross-page-overlap-node.mjs` 16 · `verify-cross-page-print-node.mjs` 14(zIndex ≥ 1·비걸침 byte-identical) · `verify-cross-page-fidelity.mjs` 42 · `verify-cross-page-render-browser.mjs` ALL PASS(A8 스팬 z≥1·containment·canvas bleed) · `verify-rotation-overlap.mjs` 46 · `verify-cross-page-nested-overlap-node.mjs` 6 · `verify-print-image-overlap.mjs` 18 · `verify-overlap-none.mjs` 7 · `verify-document-edit.mjs` 55 ALL PASS.

### 22.26 오버랩 wrapMode 판정 단일 헬퍼 (`getOverlayWrapMode`) (2026-11-10, 리팩터링 요청)

**요청**: "textWrapMode none 제외·z 비교·교차 판정이 여러 곳에 반복 구현돼 관리 포인트가 많다 — 오버랩 엔진에 통합하라."

**근본 원인**: "후보가 textWrapMode 'none'이면 회피에서 제외"라는 3분기(image/text-frame/컨테이너) 판정이 (1) `filterOverlayCandidates` 인라인, (2) `document-engine._wrapModeOf`(단순 1분기 — 컨테이너 누락 + 기본값 `'frame'` 오기재), (3) `_registerInbound` 인라인으로 3벌 중복돼 있었다. 더불어 실제 값은 `'bounding-box'`인데 `document-engine`/`cross-page-span` 타입이 `'frame'`(유효하지 않은 값)으로 남아 불일치했다.

**수정**:
1. `overlay-filter.ts` — `getOverlayWrapMode(candidate)` 단일 헬퍼 신설(image `?? 'contour'`, text-frame `?? 'bounding-box'`, 컨테이너는 자식 `TextFrameEngine` 위임, table 'bounding-box'). `filterOverlayCandidates`가 이를 소비해 인라인 3분기 제거.
2. `document-engine.ts` — `_wrapModeOf` 메서드 제거, `_spanOverlaySet`·`_enumerateForeignPairs`·토폴로지 키·`_registerInbound` 전부 `getOverlayWrapMode`로 교체. 컨테이너 프레임 누락 + `'frame'` 기본값 오기재 교정.
3. `cross-page-span.ts` — `CrossPageInboundEntry.textWrapMode` 타입 `'frame'` → `'bounding-box'`.

**계약**: `getOverlayWrapMode`는 구조 인터페이스(`WrapModeCandidate` = contentType/contentElement/childEngines)로 동작해 `FrameEngine`·`TransientOverlay` 양쪽이 충족 — `TransientOverlay`는 `contentType`/`contentElement`/`childEngines`를 소스에 위임.

**검증**: tsc 0에러 · `verify-engine-node.mjs` 25 · `verify-cross-page-overlap-node.mjs` 16 · `verify-cross-page-fidelity.mjs` 42 · `verify-cross-page-print-node.mjs` 14 · `verify-overlap-none.mjs` 7 · `verify-cross-page-render-browser.mjs` ALL PASS · `verify-document-edit.mjs` 55 · `verify-rotation-overlap.mjs` 46 · `verify-cross-page-nested-overlap-node.mjs` 6 · `verify-print-image-overlap.mjs` 18 ALL PASS.

### 22.27 미사용 DOM `overlayElements` 게터 제거 (2026-11-10, 호출 여부 조사)

**요청**: "DOM `overlayElements` getter의 실제 호출 여부를 조사해 사용하지 않으면 제거하라."

**조사 결과**: DOM 측 `overlayElements` 게터 6개(`frame.element.ts`·`text-frame.element.ts`·`image.element.ts`·`table.element.ts`·`td.element.ts`·`tr.element.ts`)는 전부 **미호출(dead)**이었다 — 실제 렌더링/편집은 전부 엔진 `overlayElements`(`parentFrameEngine.overlayElements`, `this._engine.overlayElements`)를 소비하고, DOM 게터들은 서로 위임만 할 뿐 최종 소비자가 없었다. "재렌더 대상 수집"으로 문서화돼 있던 `_collectAffectedTextFrames`도 `overlayElements`를 사용하지 않았다(문서 stale).

**수정**:
1. `frame.element.ts`·`text-frame.element.ts`·`image.element.ts`·`table.element.ts`·`td.element.ts`·`tr.element.ts` — `get overlayElements()` 게터 6개 제거.
2. `text-frame.element.ts` — `LayoutImageElement` import 제거, `tr.element.ts` — `LayoutFrameElement` import 제거(게터 시그니처 전용이던 것).
3. `docs/API.md` — `LayoutFrameElement.overlayElements`·`LayoutTextFrameElement.overlayElements` 항목 2개 제거.

**계약**: DOM 요소는 오버랩을 계산하지 않는다 — 엔진 `FrameEngine.overlayElements`가 단일 소스(엔진-우선 원칙). 엔진 `overlayElements`(FrameEngine/PageEngine/TableCellEngine)는 유지.

**검증**: tsc 0에러 · `verify-engine-node.mjs` 25 · `verify-cross-page-render-browser.mjs` ALL PASS · `verify-document-edit.mjs` 55 ALL PASS.

### 22.28 DOM 렌더 경로 임시 오버레이 z-게이트 누락 (2026-11-10, 사용자 보고 beaefe7c)

**사용자 보고**: "걸친 텍스트프레임을 드래그로 이동할 때, 3페이지 텍스트프레임이 이동 중인 프레임을 회피한다(상호 회피). 커밋하면 정상(단방향)."

**근본 원인**: 드래그 중 임시 오버레이(`TransientOverlay`)를 문단 `overlayEngines`에 병합하는 지점이 **두 곳** 있었는데, §22.24에서 `PageEngine._refreshTextFrameOverlays`(엔진)만 z-게이트로 통합하고, **`LayoutTextFrameElement.render()`의 else 분기(DOM 재렌더 경로, `text-frame.element.ts` L449~463)는 `checkTextWrapMm` 단독 필터(z-게이트 없음)로 남아** 있었다. 실데이터(beaefe7c v8)에서 스팬 z=1 vs 3페이지 텍스트 z=2이므로, DOM 경로가 z 무관하게 주입해 3페이지 텍스트가 스팬을 잘못 회피했다(커밋 경로는 `_enumerateForeignPairs`의 `renderZIndex >` 게이트로 정상).

**수정** (1차 z-게이트 교정 후, 병합·갱신 로직 자체를 엔진 단일 소스로 승격):
1. `overlay-filter.ts`(신설) — `filterOverlayCandidates`(z·wrapMode·기하 게이트 순수 함수) + `getOverlayWrapMode` + `OverlayCandidate`/`WrapModeCandidate`/`OverlayConsumer`. 커밋 경로와 드래그 경로가 동일 게이트를 공유.
2. `page-engine.ts` — 단일 소스 메서드 2개 신설:
   - `computeOverlayForTextFrame(frameEngine)`: `FrameEngine.overlayElements` + `_transientOverlays`를 `filterOverlayCandidates`로 병합해 최종 오버랩 목록 반환.
   - `refreshTextFrameOverlay(frameEngine)`: 병합 + `updateOverlayContext`(absRect·`_buildInheritStyle`·**`absTransformS`** 포함) + `layoutText`를 한 번에 수행하는 단일 프레임 갱신. `_refreshTextFrameOverlays`가 이를 호출.
3. `text-frame.element.ts` — DOM `render()` else 분기의 자체 병합·`updateOverlayContext` 로직을 **전부 제거**하고 `pageEngine.refreshTextFrameOverlay(parentFrameEngine)` 호출로 대체(엔진 소비만, 중복 구현·`absTransform` 인자 누락 없음).
4. `engine/index.ts` — `overlay-filter` export 추가.
5. `verify-cross-page-overlap.mjs` — 드래그 프레임에 `zIndex: 5` 부여(동률 z=0이던 픽스처가 D-7 '엄격히 높은 z만 회피'와 모순됐던 옛 동작을 검증했음 — 메커니즘 검증은 유지하되 유효한 z-게이트 통과 케이스로 교정).

**계약**: D-7("텍스트는 z가 엄격히 높은 교차 프레임만 회피")을 드래그 임시 오버레이에도 동일 적용. 오버랩 **병합·갱신 규칙의 단일 소스는 `PageEngine.refreshTextFrameOverlay`(내부 `computeOverlayForTextFrame`)** — 엔진 일괄 갱신(`_refreshTextFrameOverlays`)과 DOM 문단 재렌더(`render()`)가 동일 메서드를 호출하므로, 규칙·`absTransform` 인자 불일치가 구조적으로 재발하지 않는다.

**검증**: tsc 0에러 · `verify-cross-page-overlap.mjs` 6 · `verify-cross-page-overlap-node.mjs` 16 · `verify-cross-page-fidelity.mjs` 42 · `verify-cross-page-render-browser.mjs` ALL PASS · `verify-cross-page-move-content.mjs` 128 ALL PASS · `verify-document-edit.mjs` 55 · `verify-engine-node.mjs` 25 ALL PASS.

### 22.29 걸침→비걸침(단일 면 수렴) 좌측 리사이즈 중 foreign overlay 좌표 발산 (2026-11-10, 사용자 보고)

**사용자 보고**: "2·3페이지에 걸친 텍스트프레임(2페이지 소유)이 있고 3페이지에 오버랩된 이미지가 있을 때, 걸침 프레임의 좌측면을 우향 리사이즈 드래그해 2페이지 소유 스팬이 3페이지 비걸침(단일 면) 상태로 수렴하면, 드래그 중(계속 드래그중) 오버랩 회피가 누락된다. 커밋하면 정상."

**근본 원인**: `_spanResizePreview`의 **단일 면(수렴) 분기**가 `singleFaceOverride.renderRect`를 `declaredRenderRectOf(previewFd, ownerEntry, offsetMm)`로 계산해 **`offsetMm`이 섞인 좌표**를 주입했다. 반면 걸침 유지(resolution) 분기는 `override.renderRect`에 `resolution.renderRect`(offset 없는 소유 면 로컬)를 주입하고 인라인 `rect`에만 `+offsetMm`을 더했다 — 두 분기의 `renderRect` 좌표계가 불일치. 수렴 시 `absLeft`/`rotatedAabbOf()`가 소유 면(3페이지) 로컬이 아니라 offset(≈페이지 폭)만큼 밀린 좌표를 반환해, 3페이지 이미지(`rotatedAabbOf` = 페이지 로컬)와의 `checkTextWrapMm` 교차 판정이 어긋나 `_spanOverlaySet`이 이미지를 놓쳤다(오버랩 회피 누락). 커밋은 `doc.layout`이 프레임을 3페이지로 reparent해 페이지 로컬 좌표가 재정렬되므로 정상이었다.

**수정**:
1. `layout-edit-controller.ts` — `_spanResizePreview` 단일 면 분기에서 오버라이드용 `renderRect`를 `declaredRenderRectOf(previewFd, ownerEntry, 0)`(offset 없는 소유 면 로컬)으로 분리하고, 인라인 `rect`는 기존대로 `offsetMm` 적용(물리 부모 기준 표시). `spanWidthMm`/`spanHeightMm`은 offset 무관(폭·높이 동일)이라 동일 값.

**계약**: `CrossPageSpanOverride.renderRect`는 **항상 소유 면 로컬** — 걸침 유지·수렴 양 분기 공통. `absLeft`/`absTop`/`absRect`/`rotatedAabbOf()`/`absTransform`은 이 renderRect를 단일 소스로 하므로, 오버랩 판정 좌표계가 소유 면 전환(걸침→비걸침)과 무관하게 타 면 프레임과 정합한다. 프리뷰 ≡ 커밋(C-5) — 커밋 reparent의 페이지 로컬 재정렬과 동일 좌표계.

**검증**: tsc 0에러 · `verify-cross-page-resize-collapse-overlap.mjs` 신설 6항목(사전 foreign 주입·좌측 리사이즈 단일 면 수렴(owner=2)·드래그 중 오버랩 유지·커밋 대조·런타임 에러 0 — 수정 전 검출력 실증: offset 복원 시 "드래그 중 오버랩 유지" FAIL) · `verify-cross-page-geometry.mjs` 111 · `verify-cross-page-fidelity.mjs` 42 · `verify-cross-page-overlap-node.mjs` 16 · `verify-cross-page-resize-overlap-preview.mjs` 6 · `verify-cross-page-owner-transition-overlap.mjs` 6 · `verify-cross-page-move-content.mjs` ALL PASS · `verify-document-edit.mjs` 55 ALL PASS.

### 22.30 걸침→비걸침(단일 면 수렴) move(드래그) 중 foreign overlay 좌표 발산 (2026-11-10, 사용자 보고)

**사용자 보고**: "리사이즈는 정상인데, 걸침→비걸침 move(드래그) 시 오버랩 처리가 이상해진다." (§22.29 리사이즈 수렴 수정 후 후속 보고 — move 경로에도 동일 결함 존재.)

**근본 원인**: §22.29와 **동일한 좌표 발산**이 move 경로(`_spanDragPreviewRect`의 단일 면 수렴 분기)에도 있었다. `collapseRect = declaredRenderRectOf(collapse.frameData, newOwnerEntry, newOwnerEntry.leftMm - ctx.ownerEntry.leftMm)`로 offset이 섞인 좌표를 `singleFaceOverride.renderRect`에 주입 → `absLeft`/`rotatedAabbOf`가 소유 면(3페이지) 로컬이 아니라 offset(≈페이지 폭)만큼 밀려 타 면 이미지와 교차 판정 누락. 걸침 유지(resolution) 분기는 `override.renderRect = resolution.renderRect`(offset 없는 소유 면 로컬)라 정상이었다.

**수정**:
1. `layout-edit-controller.ts` — `_spanDragPreviewRect` 단일 면 분기에서 오버라이드용 `renderRect`를 `declaredRenderRectOf(collapse.frameData, newOwnerEntry, 0)`(offset 없는 소유 면 로컬)으로 분리. 인라인 반환(`{ ...collapseRect, override }`)은 offset 유지(물리 부모 기준 표시).

**계약**: §22.29와 동일 — `CrossPageSpanOverride.renderRect`는 항상 소유 면 로컬. 리사이즈·move 양 경로의 수렴 분기가 같은 규칙을 공유한다.

**검증**: tsc 0에러 · `verify-cross-page-move-collapse-overlap.mjs` 신설 6항목(사전 foreign 주입·우향 move 단일 면 수렴(owner=2)·드래그 중 오버랩 유지·커밋 대조·런타임 에러 0) · `verify-cross-page-geometry.mjs` 111 · `verify-cross-page-fidelity.mjs` 42 · `verify-cross-page-overlap-node.mjs` 16 · `verify-cross-page-resize-overlap-preview.mjs` 6 · `verify-cross-page-owner-transition-overlap.mjs` 6 · `verify-cross-page-resize-collapse-overlap.mjs` 6 · `verify-cross-page-move-content.mjs` ALL PASS · `verify-cross-page-render-browser.mjs` ALL PASS · `verify-document-edit.mjs` 55 ALL PASS.

### 22.31 B-44 — reverse→forward(소유 면 복귀) 시 `_spanForeignOverlays` stale 잔류 (2026-11-10, 사용자 보고 beaefe7c v8)

**사용자 보고**: "2·3페이지에 이미지/텍스트 프레임이 각각 있고 2·3페이지에 걸친 텍스트 프레임이 있을 때, 걸침 프레임을 우향 드래그해 걸침을 해제했다가 다시 좌향 드래그해 걸치게 하면(걸침→해제→재걸침), 오버랩되는 텍스트프레임들과의 좌표가 어긋난다. 전부 드래그 상태에서 벌어진다."

**근본 원인**: `_spanForeignOverlays`(B-43 역방향 소유 면 foreign overlay 목록)가 **reverse→forward 전환 시 비워지지 않아 stale 잔류**했다. `_syncSpanForeignOverlays`는 `ownerIndex === peIndex`(forward)면 `continue`로 건너뛰고 `applySpanForeignOverlays`를 호출하지 않아, collapse(소유 면 p2→p3, reverse) 단계에서 채워진 p3 로컬 좌표의 형제 FrameEngine이 재걸침(소유 면 p3→p2, forward) 후에도 남았다. `overlayElements`는 `_spanForeignOverlays.length > 0`만으로 `isSpanReverse`를 판정하므로, stale 목록이 있으면 부모 `foreignOverlays`(정방향, p2 로컬 병진 완료) 대신 p3 로컬 좌표를 소비해 오버랩 좌표가 한 면 폭(≈391mm)만큼 밀리고, collapse 시 교차하지 않던 이미지(`6inm5w3n2x1p`)가 누락됐다.

**수정**:
1. `frame-engine.ts` — `clearSpanForeignOverlays()` 신설. `_spanForeignOverlays`를 비운 뒤(→ `isSpanReverse` false → `overlayElements`가 부모 foreignOverlays로 폴백) `overlayElements`를 텍스트 자식에 재주입한다. `applySpanForeignOverlays([])`는 **빈 목록**을 주입해 정방향 foreignOverlays를 잃게 하므로 쓰지 않는다. 정방향(이미 빈 목록)이면 no-op.
2. `document-engine.ts` — `_syncSpanForeignOverlays` forward 분기(`ownerIndex === peIndex`)에서 `clearSpanForeignOverlays()` 호출.

**계약**: `_spanForeignOverlays`는 reverse(소유 면 ≠ 물리 부모) 제스처에서만 비어있지 않고, forward 복귀 시 즉시 소거되어 `overlayElements`가 항상 정방향(부모 foreignOverlays)으로 폴백한다. 정방향 상태의 no-op 덕분에 forward 전용 경로는 byte-identical. 리사이즈(좌측 핸들 — 소유 면 전환 D-9)도 동일 `_applySpanContentPreview → refreshForeignOverlayPreview → _syncSpanForeignOverlays` 경로를 타므로 함께 수정된다.

**검증**: tsc 0에러 · 실데이터(beaefe7c v8) Node 재현(재걸침 후 `_spanForeignOverlays` 3→1 stale 재현 → 수정 후 3개 복원: `33kqh602rwl8`/`30u9rtf74gd4`@463.7/`6inm5w3n2x1p`@463.7) · 리사이즈 재현(좌측 핸들 소유 면 왕복 — forward 복귀 시 소거 확인) · `verify-cross-page-move-collapse-overlap.mjs` 9항목(신설 3항목: 재걸침 복귀(owner=1)·재걸침 후 `_spanForeignOverlays` 소거·재걸침 후 회피 유지) · `verify-cross-page-overlap-node.mjs` 16 · `verify-cross-page-geometry.mjs` 111 · `verify-cross-page-fidelity.mjs` 42 · `verify-cross-page-owner-transition-overlap.mjs` 6 · `verify-cross-page-resize-collapse-overlap.mjs` 6 · `verify-cross-page-move-content.mjs` 128 ALL PASS.

### 22.32 렌더 z 단조 +1로 단일화 (걸침 조건 분기 제거) (2026-11-10, 사용자 보고)

**사용자 보고**: "걸침/비걸침 전환, 양쪽 페이지 이동을 반복 조작하면 오버랩이 불규칙하게 오동작한다. `renderZIndex`와 `zIndex`가 혼용되고 있다."

**근본 원인**: §22.25가 페인트·회피·인쇄를 `renderZIndex`로 통합하려 했으나, 그 공식 `isSpan ? Math.max(1, zIndex) : zIndex`는 **비단조**(z=0 스팬→1, z=1 비스팬→1 — 서로 다른 선언 z가 렌더 z에서 충돌)라서 오버랩 위/아래 비교에 쓸 수 없었다. 그 결과 오버랩 비교만 선언 `zIndex`로 되돌아가(overlay-filter.ts) 페인트/인쇄(renderZIndex)와 갈렸고, 걸침↔비걸침 전환 시 renderZIndex가 급변하며 불규칙한 오동작으로 드러났다.

**수정** — `renderZIndex`를 **단조 +1**로 바꿔 조건 분기 자체를 제거:
1. `frame-engine.ts` — `renderZIndex` = `role(ad/header, 91000/91001) ?? (선언 z + 1)`. 배경(페이지 `:host`, z=0) 위 배치를 위해 모든 프레임에 +1을 일괄 적용한다(단조 변환이라 상대 순서 보존 — 걸침/비걸침 무차별). role은 예약 밴드라 +1 제외(선언 z와 동일). `zIndex` getter의 하드코딩 91000/91001도 상수(`Z_INDEX_ROLE_AD/HEADER`)로 교체.
2. `overlay-filter.ts` — `OverlayCandidate`/`OverlayConsumer` 필드와 필터 비교를 `renderZIndex`로 전환(이제 단조라 안전).
3. `document-engine.ts` — `_spanOverlaySet`·`_enumerateForeignPairs` 비교를 `renderZIndex`로 전환.
4. `transient-overlay.ts`·`cross-page-span.ts` — stale 주석(옛 `max(1,…)`/선언 z 언급) 갱신.

**계약**: 선언 `zIndex`(0..90000, role 91000/91001)는 사용자 순서(bring-to-front·reparent·직렬화) 전용으로 유지하고, **페인트·회피·인쇄는 단일 값 `renderZIndex`(= 선언 z + 1)만** 소비한다. +1은 단조 변환이므로 오버랩 위/아래 판정이 선언 z 비교와 완전히 동일하면서도 걸침 조건 분기가 소멸한다. 인코더(`cross-page-geometry.ts`)의 `zIndex = Math.max(1, …)` 직렬화 강제는 유지(역호환, 이제 무해한 중복). 비걸침 인쇄 byte-identical 보존(내장 z는 `extractData`의 선언 z, 정렬만 renderZIndex — 단조라 순서 동일).

**검증**: tsc 0에러 · `verify-engine-node.mjs` 25 · `verify-cross-page-overlap-node.mjs` 16 · `verify-cross-page-print-node.mjs` 14(비걸침 byte-identical 72064·zIndex ≥ 1) · `verify-cross-page-fidelity.mjs` 42 · `verify-overlap-none.mjs` 7 · `verify-rotation-overlap.mjs` 46 · `verify-cross-page-overlap.mjs` 6 · `verify-cross-page-nested-overlap-node.mjs` 6 · `verify-print-image-overlap.mjs` 18 · `verify-cross-page-owner-transition-overlap.mjs` 6 · `verify-cross-page-move-collapse-overlap.mjs` 9 ALL PASS.

### 22.33 transform 드래그 stale 커밋 위치 제외 포괄화 (reparent 잔상) (2026-11-10, 사용자 보고)

**사용자 보고**: "이동 테스트 중 이동 프레임에 이전 오버랩 잔상이 불규칙하게 남는다. 드랍(커밋)하면 해소."

**근본 원인**: `draggedFrameIds`(이동 중 프레임의 stale 커밋 위치를 형제/foreign 오버랩 열거에서 제외하는 장치)가 `_buildForeignOverlays`에서 **cross-page transient 오버레이에서만 파생**됐다. transient는 크로스페이지 드래그에서만 세팅되므로, **reparent 모드**(transient 없이 `_applyReparentDragMove`가 CSS transform으로만 이동 — 엔진 `_data` 좌표는 구 컨테이너 기준으로 stale)에서는 stale 위치가 형제 오버랩에 그대로 노출되어, 이동 전 위치를 문단이 계속 회피했다(잔상). 커밋은 `document.layout()`이 전체 재열거로 소거하므로 해소됐다.

**수정** — 컨트롤러가 transform 드래그 프레임을 직접 등록해 transient 파생과 합집합:
1. `document-engine.ts` — `_controllerDraggedIds` 필드 + `setControllerDraggedIds(ids)` 신설. `_buildForeignOverlays`가 컨트롤러 등록분을 transient 파생 `globalDraggedIds`에 우선 합집합한다.
2. `layout-edit-controller.ts` — `_syncControllerDraggedIds()`가 reparent 모드 드래그 프레임 id를 매 rAF마다 등록하고, `_clearTransientOverlay()`(취소/종료 공통)와 `_finalizeDrop()`(커밋 레이아웃 전)에서 해제한다. cross-page는 transient 파생이 이미 커버하므로 reparent만 등록한다.

**계약**: `draggedFrameIds` = "현재 transform으로 이동 중(커밋 기하 stale)인 프레임 id"로, transient 파생 + 컨트롤러 등록의 합집합. 걸침(스팬) 프레임은 기하가 override로 라이브라 제외 대상이 아니다. 커밋 레이아웃 전에 반드시 해제해 커밋 프레임이 stale 제외로 오판정되지 않도록 한다.

**검증**: tsc 0에러 · `verify-engine-node.mjs` 25 · `verify-cross-page-overlap-node.mjs` 16 · `verify-cross-page-print-node.mjs` 14 · `verify-cross-page-fidelity.mjs` 42 · `verify-cross-page-overlap.mjs` 6 · `verify-cross-page-move-content.mjs` 128 · `verify-document-edit.mjs` 55(reparent 포함) · `verify-cross-page-owner-transition-overlap.mjs` 6 · `verify-cross-page-move-collapse-overlap.mjs` 9 · `verify-cross-page-resize-overlap-preview.mjs` 6 ALL PASS.

### 22.34 커밋 레이아웃에서 `_spanForeignOverlays` 재동기화 (오버랩 위치 어긋남) (2026-11-10, 사용자 보고)

**사용자 보고**: "걸침/비걸침 전환 + 이 페이지 저 페이지를 계속 왔다갔다 하면 오버랩 위치가 불규칙하게 어긋난다."

**근본 원인**: `_spanForeignOverlays`(역방향 소유 면 foreign overlay 목록, B-43/B-44)는 드래그 경로(`refreshForeignOverlayPreview` → `_syncSpanForeignOverlays`)에서만 재동기화되고, **커밋 레이아웃(`layout()` → `_resolveCrossPage`)에서는 재동기화되지 않았다**. 드래그 중 reverse 상태(소유 면 ≠ 물리 부모)로 채워진 stale 좌표가 커밋 후(소유 면 전환/reverse→forward)에도 잔류해, `overlayElements`의 `isSpanReverse`가 거짓 참이 되어 물리 부모(정방향) foreignOverlays 대신 stale reverse 좌표를 소비 — 텍스트가 한 면 폭(≈페이지 폭)만큼 밀렸다(오버랩 위치 어긋남).

**수정**:
1. `document-engine.ts` — `_resolveCrossPage`의 `_buildForeignOverlays` + `refreshOverlaysAfterCrossPage` 이후에 `_syncSpanForeignOverlays(overlayChanged)`를 호출해 커밋 경로도 드래그 경로와 동일하게 stale reverse 좌표를 소거/갱신한다.

**계약**: `_spanForeignOverlays`는 드래그 경로(`refreshForeignOverlayPreview`)와 커밋 경로(`_resolveCrossPage`) 양쪽에서 `_syncSpanForeignOverlays`로 재동기화된다 — forward(소유 면 == 물리 부모)면 소거, reverse면 소유 면 좌표로 재주입. 어느 경로로도 stale reverse 좌표가 형제 오버랩에 누수되지 않는다.

**검증**: tsc 0에러 · `verify-cross-page-overlap-node.mjs` 17(신설 1항목 — 커밋 후 `_spanForeignOverlays` 소거, 수정 전 FAIL 실증) · `verify-cross-page-print-node.mjs` 14 · `verify-cross-page-fidelity.mjs` 42 · `verify-cross-page-overlap.mjs` 6 · `verify-cross-page-move-content.mjs` 128 · `verify-document-edit.mjs` 55 · `verify-cross-page-owner-transition-overlap.mjs` 6 · `verify-cross-page-move-collapse-overlap.mjs` 9 ALL PASS.

### 22.35 스팬 인코더의 zIndex `Math.max(1, …)` 강제 제거 (zIndex 오염) (2026-11-10, 사용자 보고)

**사용자 보고**: "걸침/비걸침 전환·이동을 반복하면 zIndex가 오염되는 경우가 발생한다."

**근본 원인**: 스팬 인코더(`cross-page-geometry.ts`의 `encodeSpanInsert`/`encodeSpanDrop`/`encodeSpanResizeLeft/Right`/`encodeSpanCollapse`/`encodeSpanFromProperty`)가 `zIndex = Math.max(1, zIndex)`로 **저장 zIndex를 강제 ≥1**했다(D-12 잔재). `clearSpan`/콜랩스가 이 강제값을 되돌리지 않아, 원래 zIndex 0인 프레임이 걸침 전환을 거치면 영구히 1로 변형됐다(오염). §22.32가 "무해한 중복"으로 판단했으나 실제로는 저장값 변형(오염)을 일으키는 유해 중복이었다.

**수정**:
1. `cross-page-geometry.ts` — 스팬/콜랩스 인코더 전 사이트(9곳)의 `zIndex: Math.max(1, …)` 강제를 제거하고 `zIndex: (template|frameData).zIndex ?? 0`으로 원본 보존.

**계약**: 저장(선언) `zIndex`는 스팬 전환·인코더가 **변형하지 않는다** — 걸침 여부와 무관하게 사용자가 지정한 값이 보존된다. 렌더 z ≥1(배경 위 배치)은 `renderZIndex`(= 선언 z + 1, §22.32)가 단일 소스로 보장하므로, 저장값 강제는 더 이상 필요 없다(비걸침 프레임도 renderZIndex ≥1). 구 데이터(z ≥1 저장)는 그대로 round-trip되므로 역호환 유지.

**검증**: tsc 0에러 · `verify-cross-page-geometry.mjs` 116(2항목 갱신 — `zIndex 보존 (강제 없음)`) · `verify-cross-page-fidelity.mjs` 42 · `verify-cross-page-print-node.mjs` 14 · `verify-cross-page-move-content.mjs` 128 · `verify-document-edit.mjs` 55 · `verify-cross-page-rotation.mjs` 20 ALL PASS.

### 22.36 비스팬 크로스페이지 이동 드래그 중 착지 폭 콘텐츠·오버랩 미전파 (단 크기 상이 면) (2026-11-10, 사용자 보고)

**사용자 보고**: "이동드래그로 프레임을 다른 페이지로 옮기면 단 크기 때문에 프레임 폭이 바뀌는데, 드래그 중에 내부 프레임·텍스트·표·이미지 너비와 오버랩 좌표가 갱신되지 않는다(드롭 후에야 반영)."

**근본 원인**: `_snapCrossPageStaticPreview`(비스팬 static 프레임의 타 면 착지 프리뷰, B-22)가 목표 페이지 단 피치의 착지 폭을 **시각 인라인 박스(`_applySpanInline`)에만** 반영하고 엔진에는 전파하지 않았다. 드래그 중 (1) 내부 콘텐츠 재래핑(`absWidth`/`absHeight` 소비)과 (2) transient 오버랩 폭(`_applyCrossPageOverlays`가 `engine.absWidth`를 읽음)이 소스 페이지 단 피치로 동결됐다. B-40은 **스팬 전환 경로**만 커버했고, 비스팬 단일 면 착지는 B-21에서 명시적으로 제외(`if (!data.crossPage) return null`)되어 누락됐다.

**수정**:
1. `frame-engine.ts` — `_transientSizeOverride`(크기 전용 임시 오버라이드, `_crossPageSpan`과 분리) + `applyTransientSize()`. `absWidth`/`absHeight`/`activeSpanGridOptions`/`_syncGridCalculatorForSpan`이 transient를 소비. `_crossPageSpan` 비접촉으로 `crossPageSpan` getter가 null 유지 — `_applyReparentDragMove`의 스팬/비스팬 라우팅이 뒤집히지 않는다(모드 플립 방지).
2. `frame.element.ts` — `refreshCrossPageLayout()`이 transient 오버라이드도 소비(`activeSpanGridOptions` 단일 소스 — `span && gridOptions` 조건 제거).
3. `layout-edit-controller.ts` — `_applyTransientSizePreview()` 헬퍼 + `_snapCrossPageStaticPreview`에서 착지 크기 오버라이드 적용 + 모든 복원 지점(이동 mousemove·드롭·ESC·catch)에서 null 해제.
4. **회전 보완** — transient가 `absWidth`/`absHeight`를 착지 크기로 바꾸자, `absTransform`(회전 프레임)의 회전 중심(`absWidth/2, absHeight/2`)이 착지 중심으로 어긋나 `Translate(소스 relLeft) ∘ Rotate(θ, 착지중심)`이 되어 자식 `absTransformS`(char 좌표·오버랩·print)가 틀어졌다(비회전은 spin이 항등이라 무증상). 수정: `absTransform`의 spin 중심을 transient 활성 시 **선언 크기**(`_declaredAbsWidth()`/`_declaredAbsHeight()`)로 고정 — 병진 앵커(`relLeft`/`relTop`)와 일관되며, transient 비활성 시 `absWidth === _declaredAbsWidth()`라 byte-identical.

**계약**: `_transientSizeOverride`는 비스팬 프레임의 크기(폭/높이)만 재해석한다 — 위치(`absLeft`/`absTop`)·라우팅(`crossPageSpan`)·스팬 reverse(`overlayElements`)는 선언값 유지. `_crossPageSpan`과 상호 배타적이며 커밋/ESC 전에 반드시 null 해제된다(printPostData가 `absRect`를 읽으므로). 엔진 착지 폭을 transient가 소유하므로 `_applyCrossPageOverlays`(드래그 rAF에서 `_applyDragMoveForFrame` 이후 실행)가 목표 폭의 transient 오버랩 rect를 자동 산출한다.

**방어 보강(상호 배타성 엔진 강제)**: `applyCrossPageSpan`이 `_crossPageSpan`을 설정할 때 `_transientSizeOverride`를 null로 소거해, 상호 배타 불변식을 엔진 레벨에서 강제한다. (초기에는 이것이 "비걸침→걸침→비걸침 오버랩 잔상"의 원인으로 추정됐으나, 실제 원인은 스트래들 중 수렴(collapse) 프리뷰 누락 — **§22.37** 참조. 이 방어는 그와 무관하게 유효한 불변식 보강으로 유지한다.)

**검증**: tsc 0에러 · `verify-cross-page-move-content.mjs` 135(신설 7항목 — 드래그 중 엔진 착지 폭/텍스트 자식 재래핑 = 목표 4단 2단폭 83.5mm, 회전 N2 포함) · `verify-cross-page-geometry.mjs` 116 · `verify-cross-page-overlap.mjs` 6 · `verify-cross-page-move-collapse-overlap.mjs` 9 · `verify-cross-page-owner-transition-overlap.mjs` 6 · `verify-cross-page-resize-collapse-overlap.mjs` 6 · `verify-cross-page-overlap-node.mjs` 17 · `verify-cross-page-nested-overlap-node.mjs` 6 · `verify-cross-page-fidelity.mjs` 42 · `verify-cross-page-print-node.mjs` 14 · `verify-cross-page-threading.mjs` 17 · `verify-cross-page-rotation.mjs` 20 · `verify-rotation-reparent.mjs` 5 · `verify-rotation-overlap.mjs` 46 · `verify-document-edit.mjs` 55 ALL PASS.

---

### 22.37 비걸침→걸침→비걸침(단 너비 상이 면) 드래그 수렴 폭·오버랩 재양자화 누락 (2026-11-11, 사용자 보고)

**사용자 보고**: 비스팬 프레임을 **단 너비가 다른** 페이지로 드래그해 걸침(스트래들)을 거쳐 타 면에 착지할 때, 대상 문단이 이동한 프레임의 **옛 자리(소스 면 단 피치 폭)** 를 계속 회피하는 오버랩 잔상이 발생한다. 회전·비회전 공통.

**근본 원인**: `_spanDragPreviewRect`의 수렴(collapse) 분기가 `if (!data.crossPage) return null`로 걸쳐져 있었다. 드래그 중 스트래들로 전환된 프레임은 **커밋 전**이라 선언 descriptor(`data.crossPage`)가 아직 미기입(undefined)이고, 엔진의 라이브 오버라이드(`engine.crossPageSpan`)만 세팅된다. 따라서 스트래들 프레임이 단일 면으로 수렴하는 순간(collapse) `data.crossPage`가 거짓이라 분기를 타지 못하고 `state.spanStartOverride`(비스팬 시작 = null)로 폴백 — `applyCrossPageSpan(null)`로 걸침 상태가 해제되고 **소스 면 단 피치의 선언 폭**(6단 2단폭 54.7mm)으로 착지했다(목표 4단 2단폭 83.5mm가 아님). 이 잘못된 폭으로 `_applyCrossPageOverlays`가 transient 오버랩 rect를 산출해 대상 문단이 잘못된 폭을 회피했다(오버랩 잔상).

**수정**: 수렴 분기 게이트를 `if (!data.crossPage && !frame.engine?.crossPageSpan) return null`로 넓혀, 드래그 중 스트래들로 전환된 프레임(선언 descriptor 미기입·엔진 걸침 라이브)도 수렴 분기를 타도록 한다. `encodeSpanCollapse`는 `crossPage`가 없는 `frameData`도 `staticSpanTotalColumns`의 비스팬 분기(`min(ownerGc.columnCount, width)`)로 정상 처리하고, `declaredRenderRectOf`가 **목표 면 그리드**(`owner.gridCalculator`)로 재양자화하므로 수렴 폭이 목표 단 피치(83.5mm)로 정확히 산출된다.

**계약**: 걸침 해소(수렴) 프리뷰의 소속 판정은 **선언 descriptor(`data.crossPage`)와 드래그 중 라이브 오버라이드(`engine.crossPageSpan`)의 합집합**이다 — 커밋 전 스트래들 프레임은 후자만으로 걸침 상태를 인식해야 하며, 둘 다 없을 때만(진짜 비걸침 한 면 안 착지) 기존 reparent 시각화(B-21)로 폴백한다. 수렴 폭은 항상 **목표 면 그리드**로 재양자화된다(소스 면 단 피치 잔류 금지).

**검증**: tsc 0에러 · `verify-cross-page-straddle-converge-width.mjs`(신설 7항목 — 스트래들 프리뷰 활성/수렴 소유 면 p2 전환/엔진 착지 폭 83.5mm/대상 문단 회피 오버레이 폭 83.5mm 동기화/커밋 ≡ 프리뷰·폭 보존) · 기존 크로스페이지 전 스위트(`move-content` 135 · `fidelity` 42 · `overlap` 6 · `move-collapse-overlap` 9 · `owner-transition-overlap` 6 · `geometry` 116 · `print-node` 14 · `threading` 17 · `rotation` 20 · `rotation-reparent` 5 · `rotation-overlap` 46 · `document-edit` 55) ALL PASS.

---

## 23. 추후 과제 — 즉시 착수 가능한 구현 지침 (미착수)

### 23.1 ① 실앱 인쇄 미리보기 (layout-ui)

**현황**: pdf-gen 파이프라인(`extractPostData` → `renderPdf`)은 e2e로 검증 완료(텍스트/표/회전 스팬, z-병합, 회전 bleed 클리핑 — `apps/pdf-gen/src/document-pdf/cross-page-span-print.test.ts`). layout-ui에는 **클라이언트 PDF 미리보기가 없고**, 현재 "교정출력"은 `handleProofConfirm`이 `POST /editor/page-layout/{uid}/proof`(`{ printerUid, pageData }`)로 출력만 요청한다(`apps/layout-ui/src/routes/editor/{-$uid}.tsx` L448~468).

**구현 지침**:
1. **서버 측 미리보기 API**: `apps/api/src/modules/editor/page-layout/`에 `POST /editor/page-layout/{uid}/preview`(body `{ pageData: DocumentData }`) 추가. `apps/pdf-gen`의 `extractPostData`+`renderPdf`(임시 outputDir, chunkPages 기본)로 임시 PDF를 생성해 `storage`에 기록하고 `{ uid, url }`(또는 바이트) 반환. `proof`와 달리 저장/압판/교정출력 **아무 부작용 없음**.
2. **클라이언트 표시**: `layout-editor` 사이드바(또는 `ProofPrinterSelectDialog` 옆)에 "미리보기" 액션 → `editorRef.current?.getPageData()`로 읽은 `pageData`를 preview API에 POST → 반환 URL을 새 탭/`<iframe>`으로 표시.
3. **검증(Playwright)**: 스팬(텍스트·표·회전) 지면에서 미리보기 PDF가 (a) 면 물리 경계 클립, (b) D-12 z 순서(고-z 로컬 프레임/광고가 걸침 위), (c) 회전 우→좌 bleed, (d) 비걸침 byte-identical 을 재현하는지 단언. 콘솔 무에러.
4. **데이터 비변이**: `pageData`는 `getPageData()` 읽기 전용, 저장 없음.

### 23.2 ② layout-ui 가상화 도입 (PageMountManager 연결)

**현황**: layout-ui는 가상화 코드 0건(전 페이지 상시 마운트). 라이브러리 `PageMountManager`(`src/utils/page-mount-manager.ts`)·`LayoutDocumentElement.setMountManager`·소유 면 pin resolver(`_resolveCrossPageOwners`)는 완결·테스트 완료(`scripts/verify-cross-page-vpin-browser.mjs`).

**구현 지침**(`apps/layout-ui/src/components/editor/layout-editor.tsx`):
1. **스크롤 루트**: `previewScrollRef`(`className="h-full overflow-auto p-4"`, L1528)를 `PageMountManager`의 `root`로 사용. 주의 — 줌 `transform: scale(previewScale)`이 스크롤 루트 **자식**에 적용되므로, IO `root`는 scaled 서브트리 **밖**(스크롤 컨테이너)에 두고 `scale` getter로 보정한다(매니저 주석 참고).
2. **생성·연결**: `handleLayoutDocumentRef`에서 요소 확보 후
   ```ts
   const manager = new PageMountManager({
     page: el, root: previewScrollRef.current, window: 1,
     scale: () => editManagerRef.current?.scale ?? 1,
   });
   el.setMountManager(manager); // C3 소유 면 pin resolver 자동 주입
   manager.attach();
   ```
   (`PageMountManager`는 `layout-element`에서 export.)
3. **focus pin**: `usePageFocus`(`src/hooks/editor/use-page-focus.ts`)의 `activePageId` 변화에 `manager.pin(id)`/`manager.unpin(prevId)` — 포커스 면의 IME/편집 상태 보호(매니저 기존 계약).
4. **구조 변경 후 refresh**: `appendChildData`/undo/redo/압판/reparent 등 호스트가 문서 구조를 바꾼 뒤 `manager.refresh()`.
5. **검증**: `scripts/verify-virtualization.mjs` 시나리오를 실앱 4면 지면에서 재현 + 걸침 지면에서 **소유 면이 park되지 않음**을 `verify-cross-page-vpin-browser`의 시나리오로 확인.

### 23.3 (기록) 본 기능 범위 밖
- `scripts/verify-progressive-layout.mjs`의 `G. flush: 커서 좌표계 보장` — baseline HEAD에서도 재현되는 기존 결함(미변경 경로).
- `scripts/benchmark-browser.mjs`의 타이핑 rAF 100ms·이미지 이동 701ms 등 기존 핫패스 — 걸침 플래그 OFF·미변경 경로.
