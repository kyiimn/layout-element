# scripts/ — 벤치마크 및 검증 도구

성능 최적화·버그 수정 작업에서 사용하는 측정/검증 harness 모음.
**모든 최적화는 측정 데이터로 근거를 확보하고, 모든 수정은 정합성 검증을 통과해야 한다.**

## 빠른 참조

| 스크립트 | 분류 | 측정/검증 대상 | 종료 기준 |
|---|---|---|---|
| `benchmark-typing.mjs` | 벤치마크 (Node) | 엔진 `layoutText` 타이핑 패스별 시간 | 수치 기록 (비교용) |
| `benchmark-hotloop.mjs` | 벤치마크 (Node) | `_layoutColumnsPass` 핫 루프 세분 계측 | 수치 기록 |
| `benchmark-thread-edit.mjs` | 벤치마크 (Node) | 스레딩 체인 story 1/4 지점 타이핑 (12.5k/25k/50k 사다리 + 장식 패스 no-op 절감 상한) — 재현 조건·측정 함정·결론은 `docs/PERFORMANCE.md` §12 | 수치 기록 (60fps 예산 16.7ms) |
| `benchmark-browser.mjs` | 벤치마크 (브라우저) | 전체 파이프라인 5 시나리오 + 분해 계측 + 대규모 가상화(300p) + 스레딩 50k 사용자 시나리오(9) | 60fps 예산 16.7ms |
| `benchmark-crosspage-drag.mjs` | 벤치마크 (브라우저) | 크로스페이지 드래그 리프레시 동기 시간(`applyCrossPageSpan`/`applyTransientSize`/`refreshForeignOverlayPreview` 프로토타입 래핑) + rAF 프레임 드랍 지표 — 비걸침→걸침→비걸침 왕복 20회 | 60fps 예산 16.7ms |
| `snapshot-layout.mjs` | 정합성 (엔진) | `columnContents` + `overflow` 직렬화 | **byte 동일** |
| `verify-dom-diff.mjs` | 정합성 (DOM) | DOM ↔ 엔진 텍스트/span 무결성 | ALL PASS |
| `verify-visual-render.mjs` | 정합성 (화면) | 실제 렌더 검증 — 렌더 모드 무관 표시성 (dom=column span rect / canvas=a11y 히든 텍스트 + canvas rect — TEXT_ENGINE.md §28.1). 호스트 CSS rule stale/0폭 감지(M-1 회귀) + **F: canvas 뷰포트 재노출 재페인트(문단 IO `_watchViewport` — 화면 밖 fill 생략 후 스크롤 재노출 시 backing store alpha 복구)** | ALL PASS (9항목) |
| `verify-ime.mjs` | 정합성 (IME) | 한글 조합 커밋/취소/혼합/엔진 렌더 경로 통일(optimistic 조합 span 제거·컬럼 밖 밀어남 방지·걸침표 ON 포함) | ALL PASS (서버 없으면 자동 기동) |
| `verify-multicolumn.mjs` | 정합성 (멀티컬럼) | prefix 캐시 경로 === 전체 재래핑 | ALL PASS |
| `verify-inline-metrics.mjs` | 정합성 (엔진) | 인라인 `letterSpacing`/`widthRatio`/`spaceRatio` 런 오버라이드 — 폭 공식/캐시 해시/printPostData/extractData/스타일 조회/런 맵 병합/오버랩 회피(파트 분할·좁은 영역 COVER) | ALL PASS |
| `verify-text-decoration.mjs` | 정합성 (엔진) | 텍스트 장식 `underline`/`breakline`/`outline` — 장식선 rect 산출(구간 병합·듀얼 트랙)/색상 폴백/캐시 무효화/printPostData decorations+chars.outline/화면-인쇄 패리티/스타일 조회/런 맵 병합/OFF 기준선 | ALL PASS |
| `verify-style-revert.mjs` | 정합성 (스타일) | 인라인 회귀 주입 범위 (selection/캐스케이드 통일) | ALL PASS (서버 없으면 자동 기동) |
| `verify-pending-style.mjs` | 정합성 (스타일) | pending style 라이프사이클 — blur 재포커스 유지(핵심)/커서 이동·selection 해제/타이핑·paste 적용/연속 타이핑 유지 | ALL PASS (서버 없으면 자동 기동) |
| `verify-missing-glyph.mjs` | 정합성 (엔진) | 미등록 글리프 처리(폴백 폰트 없음) — `.notdef` 폭/판정/목록/하이라이트/인쇄 패리티 | ALL PASS |
| `verify-hanging-punctuation.mjs` | 정합성 (엔진) | 걸침표(행말/행두) — OFF 기준선 byte 동일/금칙 대체 배치/trailing run/justify/getCharRect/print 패리티/히트테스트/엣지 게이트/블록 경계/prefix 캐시/API | ALL PASS |
| `verify-line-gap-mode.mjs` | 정합성 (엔진) | 행간 고정값 모드 (`lineGapMode` ratio/fixed/fixed-min) — 기본값 byte 동일/fixed 균일 라인+absHeight/fixed-min 스케일업/오버랩 근사 방향/오버플로우↔absHeight/verticalAlign/해시 충돌(lgm:·lg:)/개별 setter/GC 정합/두 층위/flipLayout/prefix 캐시/extractData | ALL PASS |
| `verify-hanging-punctuation-browser.mjs` | 정합성 (브라우저) | 걸침표 ON 실제 화면 페인트 — 파트 밖 span rect/overflow 해제/원상 복구 | ALL PASS |
| `verify-textWrap-inline-fontsize.mjs` | 정합성 (엔진) | 인라인 fontSize 오버라이드 컬럼의 오버랩 판정 rect — per-line 높이 기준 | ALL PASS |
| `verify-image-displayrect-cache.mjs` | 정합성 (엔진) | 이미지 displayRect(objectFit/none x/y/w/h) 변화 시 오버랩 회피 재계산 — layout input hash 무효화 | ALL PASS |
| `verify-image-edit-mode.mjs` | 정합성 (브라우저) | 이미지 편집 모드 전 동작 — dblclick 진입(일반/레이아웃 모드), 부모 frame 빨간테두리+라벨 숨김, 드래그/objectFit 자동전환, 휠 비율 유지, ESC 취소/복귀, Tab 순회, selection 이동 시 포커스 상실, 클램핑, **extractData/printPostData 3소스 일치, 오버랩 회피 갱신 A/B** | ALL PASS |
| `verify-document-edit.mjs` | 정합성 (브라우저) | 문서-호스트 다중 페이지 편집 — 2페이지 문서에서 신뢰 마우스 이벤트로 insert press-페이지 스코핑(absolute mm 좌표/static 그리드 스냅/문서 배경 no-op), 같은 페이지 move 회귀 방어, **크로스페이지 move(단일·다중 선택 — 보조 프레임 상대 오프셋 보존 단언 포함, B-31)·reparent**, `document.data` round-trip 일치, 레거시 정규화 geometry(padding 4면) 보존, 런타임 에러 0 | ALL PASS (55항목, 서버 없으면 자동 스폰) |
| `verify-alt-drag-clone.mjs` | 정합성 (브라우저+엔진) | Alt+드래그 프레임 복제 정체성 — 데이터 계층 `cloneFrameDataWithNewIds`(중첩 frame/문단/table/tr/td/셀 프레임 전 자손 id 재발급·구조 보존·원본 불변) + 실제 Alt+드래그 `document.data` id 유일 + 복제 서브트리 id 비충돌 + `doc.data` 라운드트립 생존 + 테이블 프레임 + 다중 선택 | ALL PASS (35항목, 서버 없으면 자동 스폰 — 포트 5207) |
| `verify-lockup.mjs` | 정합성 (엔진) | lockup 데이터·정규화·생명주기 — 미사용 문서 byte-identical, 생성 공유 z/`memberIds` 정규화, 해제 연속 z 재할당(하위 형제 shift·**바닥 z=0 보정**·**minBelow lift**·**RULES#z-index 제외 필터**·**Z_INDEX_MAX_LAYOUT 상한 경계**), 왕복 보존, 오류 코드 9종 거부·무변경, 로드 치유(중복/부모 불일치/orphan prune), 삭제 cascade | ALL PASS (86항목 — z 상한 경계 6항목 포함) |
| `verify-lockup-edit.mjs` | 정합성 (브라우저) | lockup 편집 상호작용 — 선택 확장/Ctrl 토글/공유 z/핸들 숨김/nudge/균일 드래그/position 왕복/페이지 간 reparent(단위 이동·상대 간격 보존)/삭제 cascade/Ctrl+드래그·Shift·Alt+드래그 | ALL PASS (66항목, 서버 없으면 자동 스폰) |
| `verify-frame-visibility-browser.mjs` | 정합성 (브라우저) | 표시/숨김 화면·이벤트 — host display:none/중첩 rect 0, 클릭 투과, predicate 4종·LEC 사본 게이트·flatten 열거·호버·Tab·마키 제외, 토글 정리(선택 프룬·텍스트/이미지 blur·이벤트 1회), 오버랩 리플로우, 스레드 숨김→용량 변경→재표시 DOM↔엔진 일치, Alt+드래그 복제 숨김 보존, 면 걸침 상대 면 DOM 재래핑, 크로스페이지 연결선 숨김 가드, 다중 스토리 컨테이너 재배치 예약, Alt+드래그 복제 숨김 보존, lockup 부분 숨김 선택 제외, data 복원(undo) | ALL PASS (57항목, 서버 없으면 자동 스폰) |
| `verify-frame-visibility.mjs` | 정합성 (엔진) | 프레임 표시/숨김 — omit-when-true 직렬화(visible 키 미방출)·바이트 왕복, printPostData 제외(자기 테두리·배경·중첩 자식·내부 텍스트·이미지·표 셀 내부), data round-trip 보존, 오버랩 회피 대상 제외, 숨김 걸침 스니펫 0건 + 상대 면 foreign overlay 제외/워프 회수, 스레딩 mid 프레임 숨김 0자·총 배치 보존·print 미등장, 복제(Alt+드래그) 숨김 보존 | ALL PASS (34항목) |
| `verify-lockup-overlap.mjs` | 정합성 (엔진) | lockup 내부 오버랩 회피(R16) — 공유 z 동률 tie-break(F1~F3)/I4 순서 소스/비lockup strict `>` 동치(byte-identity)/`textWrapMode none`·컨테이너·회전·**실제 `crossPage` span 내부**·INV-A/B(z=0 동률 disband)/**I7′ 캐시 스테일(all-equal-z create)**/**z 재정렬 무영향(유닛 bring-to-front·내부 순서 불변)**/컨테이너 부모 캐시 히트. 검출력: tie-break 제거 20 FAIL, I7′ 제거 T-8a FAIL | ALL PASS (53항목) |
| `verify-cross-page-overlap.mjs` | 정합성 (브라우저) | 크로스페이지 드래그 중 오버랩 회피 — 드래그 중(drag, mouseup 전) 대상 페이지 문단 `overlayEngines`에 `TransientOverlay` 주입, 드롭 후 실제 `FrameEngine`으로 대체 + 임시 오버레이 해제, 런타임 에러 0 | ALL PASS (서버 없으면 자동 스폰) |
| `verify-cross-page-resize-overlap-preview.mjs` | 정합성 (브라우저) | 리사이즈(비걸침→걸침 전환) 중 foreign overlay 프리뷰 — 제스처 중(마우스업 전) 문단 `overlayEngines`에 타 면 이미지(TransientOverlay)가 주입되는지 + 커밋 대조(B-42 — `FRAME_HISTORY.md`) | ALL PASS (서버 없으면 자동 스폰) |
| `verify-cross-page-resize-overlap-preview-sources.mjs` | 정합성 (브라우저) | foreign overlay source 타입 일반화(문제 A) — 텍스트 프레임·빈 프레임이 foreign overlay source로 주입되는지(제스처 중 + 커밋 대조, 11항목) | ALL PASS (서버 없으면 자동 스폰) |
| `verify-cross-page-owner-transition-overlap.mjs` | 정합성 (브라우저) | 걸침 전환(소유 면 전환) 중 foreign overlay 프리뷰 — 우페이지 T+I 사전 오버랩 → 좌향 드래그로 소유 면 전환 시 제스처 중 I가 foreign overlay로 주입되는지 + 커밋 대조(B-43 — `FRAME_HISTORY.md`) | ALL PASS (서버 없으면 자동 스폰) |
| `verify-cross-page-straddle-converge-width.mjs` | 정합성 (브라우저) | 비걸침→걸침→비걸침(단 너비 상이 면) 드래그 수렴 폭·오버랩 재양자화 — 스트래들 중 수렴(collapse) 프리뷰가 선언 descriptor 미기입(커밋 전) 프레임에도 발동해 소유 면 전환 + 착지 폭/회피 오버레이 폭이 목표 면 단 피치(83.5mm)로 재양자화되는지 + 커밋 ≡ 프리뷰(`FRAME_HISTORY.md`) | ALL PASS (서버 없으면 자동 스폰) |
| `verify-transient-image-overlay.mjs` | 정합성 (Node) | 크로스페이지 드래그 중 이미지(contour) 임시 오버레이 병진 — `TransientImageOverlay.displayRect` 대상 페이지 좌표 병진, `computeTextWrap` 병진 불변(부분 x 오프셋 byte-identical), 비교차 라인 NONE | ALL PASS |
| `verify-rotation-reparent.mjs` | 정합성 (브라우저) | 회전 frame reparent(v1 가드 해제) — 회전 frame 드롭 시 p1→p2 이동/rotation 보존/position 유지/런타임 에러 0 | ALL PASS (서버 없으면 자동 스폰) |
| `verify-rotation-transform.mjs` | 정합성 (엔진) | 회전 변환 체인 — 재귀 합성(relLeft 앵커)/승격 absTransformS/셀 프레임 정렬/θ=0 항등/유효 각도 | ALL PASS (44항목) |
| `verify-rotation-print.mjs` | 정합성 (엔진) | 회전 printPostData — 변환 적용 원점 rect/rotation 필드/omit-when-zero/재구성 공식 | ALL PASS (29항목) |
| `verify-rotation-overlap.mjs` | 정합성 (엔진) | 회전 오버랩 쿼드 — 상대 아핀 해시/쿼드 스캔라인/쿼드 AABB 페어/path 폴백 | ALL PASS (46항목) |
| `verify-rotation-edit.mjs` | 정합성 (브라우저) | 회전 편집 — host rotate 표시/클릭→캐럿 역변환/드래그 방향/reset 계약(재선택 회전 유지)/가드 v2 전환(핸들 표시·insert 허용 — `EDITING_LAYOUT.md` § 9.1) | ALL PASS (25항목) |
| `verify-rotation-edit-v2.mjs` | 정합성 (브라우저) | 회전 편집 v2 통합 — `anchorDelta` 수식(`EDITING_LAYOUT.md` § 9.1.3)/180° fast-path(A-1)/핸들·커서(G-2·B-8)/insert·placegun 허용(G-3/G-4)/마키 실측(V2-9)/회전 리사이즈 정밀(로컬 델타 정합 + 반대 nw 코너 화면 불변 ±0.5px — M-1/M-2 검출력)/클램프 상한 고정점(V2-5/M-3)/최소 하한(V2-7)/8핸들 고정점 sweep(V2-4/20/M-7)/static 단수(V2-6)/rotation=0 회귀(V2-8)/혼합 회전 다중 선택 전파(V2-21)/placegun 실배치 좌표 정합(V2-10·B-3)/회전 자식 min-bound 부모 로컬 강등(V2-16 — 페이지 절대 좌표 점프 결함 방어)/이미지 드래그 방향(V2-17·M-5)/테이블 리사이즈 방향(V2-18)/θ=180 printPostData 항목 정합(V2-19) | ALL PASS (45항목, 서버 없으면 자동 스폰) |
| `verify-row-table.mjs` | 정합성 (브라우저) | 행 테이블 ↔ `_layoutPageOrder` 배치 일치 — `buildRowTable` leftMm/row 예측 vs 실제 문서 DOM(spread 1/2/4 × slotMode page-number/positional, A7 행 내 상단 정렬) | ALL PASS (26항목) |
| `verify-cross-page-overflow-indicator-browser.mjs` | 정합성 (브라우저) | A6 오버플로 표시(`ENGINE.md` § 14.6) — 걸침·비걸침 모두 호스트 하단 빨간 스트립(`inset 0 -8px 0 0 #ff0000`)으로 동일 표시(rev 7 거터 폐지 — DOM/canvas 양 모드 동일), 오버플로 없는 스팬 무표시, 런타임 에러 0 | ALL PASS (9항목) |
| `verify-cross-page-multipage-edit-browser.mjs` | 정합성 (브라우저) | 다중 면·우측 시작 insert 좌표 — 3면 positional(2면→3면)과 spread2 홀짝(page-number 기본, 2면→3면)에서 소유 면이 1면으로 튀지 않고 2면에 생성됨(H4 회귀) | ALL PASS |
| `verify-cross-page-vpin-browser.mjs` | 정합성 (브라우저) | C3 가상화 소유 면 pin(`ENGINE.md` § 14.6) — setMountManager 배선·타깃 면 마운트 시 소유 면 pin·소유 면만 마운트 시 무pin·빈 입력 (5항목) | ALL PASS |
| `verify-cross-page-render-browser.mjs` | 정합성 (브라우저) | 걸침 프레임 렌더 — 스팬 폭/좌표(mm)·텍스트 호스트 폭·연속 균등 단 컬럼(7)·관여 면 containment 완화(A1)·z>=1(A8)·플래그 OFF 클린업·G-5 걸친 면 foreign overlay 회피 및 DOM render() 후 유지(F-4)·**canvas 모드 잉크 관통(rev 7 — 앱 기본 canvas + 스토리 체인 + 홀짝(page-number) 스프레드에서 비트맵 잉크가 소유 면 경계 통과·스팬 전폭 ±2mm)**·런타임 에러 0 | ALL PASS |
| `verify-cross-page-edit-browser.mjs` | 정합성 (브라우저) | 걸침 편집 — 다중 면 insert(descriptor 생성·스팬 렌더·레지스트리)·스팬 이동(부작용 소거 없음)·우측 리사이즈 축소(descriptor 소거·클린업)·G-6 제스처 중 DocumentEngine.layout 0회/커밋 1회 계측 실 마우스 이벤트 | ALL PASS |
| `verify-span-bleed-edit-browser.mjs` | 정합성 (브라우저) | pages 모드 bleed 뷰 거터 하 걸침 편집(ENGINE.md §14) — static 드래그→걸침 전환(총단수 보존)·static 걸침 우단 p2 단 경계(x1) ±0.5mm 정렬·착지 Y `Math.round`(+0.6라인→+1)·absolute 삽입 걸침 크기 불변·몸체 드래그 수렴 descriptor 소거+클린업·거터 위 커서 우측 면 히트·foreign overlay 뷰 거터 dx 반영·spreads/bleed 0 회귀 | ALL PASS |
| `verify-cross-page-move-content.mjs` | 정합성 (브라우저) | 걸침 프레임 이동·리사이즈 전 계약(B-14~B-28·B-27·B-31) — 자식 보존·재부모 `editable-layout` 누락·소유 면 드래그 이동 무시·재레이아웃 자식 상자 수축·드래그 중 단/라인 스냅 프리뷰·이동 시 크기 변형(강체 이동)·걸침 해소 순간 스냅 연속·**비걸침 프레임의 면 경계 드래그 스팬 전환 프리뷰 + 해당 면 단 너비 반영**(완전한 렌더 사각형 인라인 프리뷰 — 단 수 상이 면 적응)·**걸침 캐치 진입 연속성**(캐치 구간 — 우단만 폴드 통과·스팬 인코딩 remaining<1 — 에서 상자 전체 타 면 순간이동 없음·자유 추종→스트래들 연속 전환, B-31)·**다중 선택 폴드 드래그 스팬 커밋 대칭**(타깃도 활성과 동일한 `_applySpanDrop` 선행·활성 스팬 커밋의 조기 return 우회 폐지 — 타깃 스트래들 프리뷰 대칭·스팬 descriptor 커밋·커밋≡프리뷰·상대 오프셋 보존, B-32)·**비걸침 타 면 착지 프리뷰의 대상 면 단 크기**(착지 크기 앵커·x/y 페이지 오프셋 포함)·**타 면 드래그 중 단 전진**(시작 상자+전체 델타 자유 위치·다중 선택 대상 캡처·드래그 집합 컨테이너 제외)·**왕복 드래그 크기 안정성**(정적: **선언 총단수 직접 이전** — mm 재유입·이기종 그리드 재양자화 방지 / 절대: 선언 mm 폭 통과 — 걸침→수렴→재걸침 불변)·**실지면 재현 왕복**(6단/5단 상이 그리드 2+1 스팬, setScale 축소 — 총단수 불변)·**패널 단수 소스 총단수**(해석기 `totalColumns` — 소유 쪽 width 아님, B-26)·**좌향 실제 제스처 걸침 전환**(상자 기준 게이트 — 커서 지연 무관 프리뷰 가시·구간 통과 착지, B-28)·**드롭 후 정지 오버랩 회피**(foreign overlay — 페어 토폴로지 캐시 키에 기하 포함, z 비교 유지, B-27). 128항목: 동일/변경 소유 면·몸체 그랩·1단 평행이동·우/측 완전 이동(수렴)·비걸침 경계 드래그·4단 면 이동 × 텍스트/표/이미지, 위치·라벨·셀 문단·스팬 DOM 폭·자식 상자·핸들·스냅 피치·열 x1 정렬·프리뷰≡커밋·폭 적응 단언, 수정 제거 검출력(B-25 제거 시 R 2항·P 6항 FAIL — 4단 점유 재현, B-28 상자 신호 비활성 시 S FAIL — 상자 동결 재현, B-27 기하 키 제거 시 T 2항 FAIL — overlay 미유입·대역 라인 잔존, B-31 게이트 제거 시 L2 2항 FAIL — 캐치 순간이동 재현, B-32 타깃 pre-check 제거/조기 return 복원 시 U FAIL — 타깃 단면 클램프·인라인 잔채 재현)·**우측 다중면 리사이즈**(다중면 유지 축소의 프리뷰 ownerPageIndex 정합·descriptor·선언 단언, B-35 V표본(`FRAME_HISTORY.md`))·**단일 면 폴백 프리뷰 클램프**(선언 초과 높이 absHeight와 동일 자 절단 — 프리뷰 ≡ 커밋, B-35)·**수직(상/하)·모서리 리사이즈 프리뷰**(descriptor 불변 재해석·코너 수직 병합·스팬 텍스트 실시간 재래핑 + **비걸침↔걸침 전환 콘텐츠 연속 재래핑**(단일 면 de-span·해석 오버라이드 전환 — 비걸침과 동등한 콘텐츠 리플로우, B-36)·**좌측 핸들 경계 축소**(소유 면이 종점 면으로 넘어가는 순간 우측 종점 보존 — 폭 폭주·커밋 오배치 없음, B-37)·**회전 걸침 전환(b안)**(회전 비걸침→걸침 descriptor 생성·걸침→비걸침 총단수 보존·rotation 보존) | ALL PASS |
| `verify-cross-page-print-node.mjs` | 정합성 (엔진) | 걸침 인쇄 스니펫 — 소유 면 printPostData에서 스팬 제외·문서 레벨 1회 추출·면별 Δx(0/-190) 배치·비걸침 ON/OFF byte-identical·스팬 해제 시 복귀 (14항목) | ALL PASS |
| `verify-cross-page-rotation.mjs` | 정합성 (엔진) | 회전 걸침 descriptor 단일화(b안) — 회전 프레임 descriptor 해석(가드 제거)·descriptor 보존(D3 소거 제거)·기하 = 비회전 동일·rotationDeg 레지스트리/print 스니펫 전달·foreign overlay·sticky 클린업 (20항목) | ALL PASS |
| `verify-cross-page-overlap-node.mjs` | 정합성 (엔진) | 걸침 오버랩 — 양방향 대칭 쌍(정방향·역방향·스팬×스팬)·z 타이 무회피·표 셀 내부 회피·토폴로지 캐시(참조 유지/generation 무변화)·sticky 클린업 (16항목) | ALL PASS |
| `verify-cross-page-nested-overlap-node.mjs` | 정합성 (엔진) | 걸침 프레임 중첩 콘텐츠(프레임 내 텍스트+절대 이미지)의 **내부** 오버랩 — 커밋 상태에서 리프 텍스트가 내부 이미지를 회피(overlayEngines 포함)·선언 단수 보존 (6항목 — B-42 별첨, `FRAME_HISTORY.md`) | ALL PASS |
| `verify-cross-page-drag-consumer.mjs` | 정합성 (엔진) | 크로스페이지 드래그 소비자 오버랩 문맥 재스코프(B-46) — phantom 제거/복원·소비자 대체(union 아님)·clear idempotent·**전환 중(crossPageSpan) 소비자 채널 무시**·**커밋된 걸침(data.crossPage) 무시** (12항목 — `FRAME_HISTORY.md`) | ALL PASS |
| `verify-cross-page-nested-overlap-browser.mjs` | 정합성 (브라우저) | 걸침 프레임 중첩 콘텐츠 내부 오버랩 — 리사이즈 제스처 중(마우스업 전)에도 리프 텍스트가 내부 이미지를 회피 + DOM 재렌더 (7항목 — B-42 별첨, `FRAME_HISTORY.md`) | ALL PASS (서버 없으면 자동 스폰) |
| `verify-cross-page-threading.mjs` | 정합성 (엔진) | 걸침 × 스레딩 체인 (`ENGINE.md` § 14.10) — **일반↔걸침 전환 시 기하 변화가 스토리 재분배를 강제**(스킵 게이트 `hasLayoutCache` 봉쇄: 용량 성장/축소·체인 무중복·연속 균등 단 전 단 유입)·걸침 체인 프레임 타이핑(story 성장·seam·스팬 유지)·print 패리티(스팬 contentAbsRect 내부·소유 면 물리 우측 관통) (17항목) | ALL PASS |
| `verify-cross-page-geometry.mjs` | 정합성 (엔진) | 다중 면 걸침 기하 서비스 — 행 테이블(`_layoutPageOrder` 공식)·경계 면 판정·정규화·4경로 인코더(insert/resize-right/resize-left/drop/property)·해석기 연속 균등 단/composite 폐지/I-1/I-2/소거 D1~D5/회전 descriptor 단일화(b안)·**§11b 이동 강체성(rev 7 — 이기종 그리드 왕복 gap 불변·전단 동일 ΔW/N·쏠림 0)**·**§18 docMeta 스타일 정규화 패리티(undefined ≡ {} — buildRowTable/resolveCrossPage 기하 동치, B-34)** (104항목 + G-1 무작위 코퍼스 2,000회/690 유효 케이스: 방향 독립·커버리지·스냅≤1단·인코더 멱등) | ALL PASS |
| `verify-cross-page-fidelity.mjs` | 정합성 (엔진) | 걸침 프레임 엔진 정합성 — 스팬 기하 적용(I-1)·텍스트 연속 균등 단(I-2)·유입 레지스트리·1단 제목 보호·플래그 OFF 무영향·G-8 round-trip/undo·descriptor 소거·스레딩 무수정·**B-30 이동 왕복 grid 정렬 보존(수렴 상태 추출 선언 복원·왕복 후 연속 균등 단)** (42항목) | ALL PASS |
| `verify-crosspage-gutter.mjs` | 정합성 (브라우저) | 크로스페이지 드래그 × 스프레드 거터 통과 — 거터(행 사이 30mm, `resolvePageAtPoint` null)를 지나도 `_resolveCrossPageDrag` sticky 상태로 크로스페이지 모드 유지. 차등 검증(A 직행 vs B 거터 경유 드롭 위치 동일) + mid-drag transform 유지(원 페이지 튕김 없음) | ALL PASS (서버 없으면 자동 스폰 — 포트 5212) |
| `verify-textWrap-none.mjs` | 정합성 (엔진) | textWrapMode 'none' 시맨틱 — 단일 관문(computeTextWrapSizeMm)에서 NONE 조기 반환, frame/path 회피 유지 | ALL PASS |
| `verify-threading.mjs` | 정합성 (엔진) | 텍스트 스레딩 — 비-스레드 회귀/단일 프레임 기준선/feed-forward/콘텐츠 무결성/런 슬라이싱/pull-back/extractData round-trip/overset/threadTail 마킹/**지오메트리 행렬 81조합**/childrenData 삼분 계약/writeback 방어/printPostData 패리티/**변경 감지 스킵**/**프레임 경계 금칙 교정(경계 코퍼스 — 양쪽 행두금지·부호 run·trailing space·블록 개행)**/**테이블 셀 프레임 행 삭제**/**프레임 내부 \n 커서 레인지 정합([19] — 엔터 후 커서 +1 회귀 방어)** | ALL PASS |
| `verify-thread-blank-lines.mjs` | 정합성 (엔진) | 스레딩 프레임 경계 × 엔터만 있는 라인 — tail이 빈 라인 시작을 가리킬 때 뒷 프레임이 선행 빈 라인을 보존/텍스트 위치/체인 무중복/연속·선두·후행 빈 라인/구분자 위치 재개/전 plain 오프셋 음수 charIdx·undefined 글자 부재 | ALL PASS (24항목) |
| `verify-story-reference-refresh.mjs` | 정합성 (엔진) | 스킵 프레임 참조 신선화(A-6) — 폴백 판정(스킵 판정 참조 비교 통과)/hasLayoutCache·dirty 불변/해시 무영향 캐시 히트 유지/내용 변경 자가 치유/구 story 참조 시스템 소멸/writeback 롤백 방어/직접 유도 메모 무효화 | ALL PASS (30항목) |
| `verify-chain-split.mjs` | 정합성 (엔진) | 자동 체인 분할(옵션 B) — group-article 감지 N체인/contentUid·프레임 id 그룹핑(페이지 경계 기사 통합)/체인 스코프 타이핑(타 체인 skipped)/feed-forward·tail 유일성/정책 OFF byte-identical/보수 게이트(1프레임·빈 기사·독립 콘텐츠·id 없는 문단)/재호출 멱등+writeback identity/print 패리티 | ALL PASS (33항목) |
| `verify-threading-browser.mjs` | 정합성 (브라우저) | 스레딩 화면 진실 — 초기 로드 3계층(엔진↔DOM span)/타이핑 전파 seam/테두리 tail 분기/round-trip 체인 동등/**타이핑 스트레스 flush 통합**/**IME 조합 × flush**/**키보드 프레임 경계 이동(절대 좌표계)**/**엔터 후 커서 +1 절대 위치 기준([13] — 레인지 \n 소비 시프트 방어)**/**경계 금칙 교정 × render 재배치([14] — 앞 프레임 마지막 `(`와 다음 프레임 첫 `(` 중복 없음)** | ALL PASS |
| `verify-overflow-cursor-clamp.mjs` | 정합성 (브라우저) | 오버플로(숨김) 라인 커서 진입 금지 클램프 — 엔진 경계(`maxVisibleCursorOffset`)/경계 placement 보장/ArrowRight 반복·수렴·bias 'end' 주차 유지/Shift·Ctrl 변형/ArrowDown·Up 방향성/오버플로 해제 비활성/\n 경계/Ctrl+End/End·Shift+End | ALL PASS (서버 없으면 자동 기동) |
| `verify-caret-parking.mjs` | 정합성 (브라우저) | 커서 주차 회귀 코퍼스 — 키 시퀀스 × 커서 px 좌표 + bias: End/Home 단일·연타(제자리)/라인 맨앞→Up/라인 끝→Down·Up/라인 맨앞→Down 전 라인 스캔 + End 반복 입력 이벤트 스트림(cursorMove 발화·styleChange dedupe) + 동일 글자 런 caret 삽입 귀속(_computeTextChange caret 재분할 — "ddddddd" 앞에서 'd') + 마지막 라인 End 주차 px(part.width 잔여 금지 — swidth) + 라인 끝 주차 ArrowRight 소속 전환(1회 전환/2회 다음 라인) + 엔터 라인 getCharRect 정합(_ccShiftFor 라인 내부 \n 보정 금지) + 엔터 라인 말미 빈공간 클릭(매핑 = \n 주차 오프셋, 커서는 말미 글자 잉크 우측 [21/21b]) + 엔터 라인 말미 연속 타이핑(optimistic 커서 라인 이탈 금지 [22]) + 여유/가득 엔터 라인 말미 타이핑([23]/[24]) + 빈 라인(엔터만 있는 라인) 클릭 — nearest 3b 라인 경계 walk 단일 소스: 매핑 = 빈 라인 자기 \n(라인 시작, 수정 전 skip-and-continue 손유도로 텍스트 끝 역행 — 사용자 보고 결함 재현) + 커서 라인 렌더 + CDP 실제 마우스 클릭 종단(히트 레이어→컨트롤러→mapper viewport→mm 변환→엔진 전체 경로, 시나리오 23/23b/24/24b) + 선택 영역 대체 입력 커서/textarea selection 동기화([27]). **커서 내비게이션 변경 시 선행 실행** — bias 이행·placement 리졸버 변경의 동작 동일성 증명망. **픽스처는 `renderMode='dom'` 핀이 의도** — DOM 경로의 px 단언 코퍼스이며, canvas 편집 모드 좌표 계약은 `verify-canvas-thread-editing.mjs`가 소유한다 (검증 공백이 아님) | ALL PASS (55항목, 서버 없으면 자동 기동) |
| `verify-print-image-textWrap.mjs` | 정합성 (엔진) | 이미지/오버랩 수정의 printPostData 반영 — 모드별 print 좌표 === displayRect, objectFit 갱신, textWrapMode none 관통 | ALL PASS |
| `verify-right-indent-tab.mjs` | 정합성 (엔진) | 좌우 밀기 탭(`\t`) 배치·정렬·print 스킵 | ALL PASS |
| `verify-right-indent-tab-browser.mjs` | 정합성 (브라우저) | Shift+Tab 키 삽입·DOM 렌더·커서 | ALL PASS |
| `verify-right-indent-tab-composition.mjs` | 정합성 (브라우저) | 탭 라인 한글 조합 표시·우측 정렬·이탈 방지 | ALL PASS |
| `verify-right-indent-tab-guide.mjs` | 정합성 (브라우저) | 탭 점선 가이드 (편집 모드 전용 표시·원복) | ALL PASS |
| `verify-right-indent-tab-single-source.mjs` | 정합성 (원칙) | 탭 좌표 단일 소스: DOM === 엔진 === print | ALL PASS |
| `verify-engine-node.mjs` | 정합성 (Node) | 엔진 계층 DOM-free 동작 | ALL PASS |
| `verify-defect-regressions.mjs` | 정합성 (Node) | 2026-11 감사 수정분 회귀 방어 — 금칙 word-wrap 글자 유실(`_applyLineBreakRules`)/drawList·print 장식선 파트 누적 x/print 오버플로 라인 제외/`removeStyleFieldInRange` 범위 한정/`applyTextReplacements` content 한정/ColorRegistryEngine `'default'` 거부/getParsedFont null 계약/drawList 라인 재사용 fontFamily·outlineColor 감지/문단 fontFamily 폴백(폭·ascent) | ALL PASS (18항목) |
| `verify-note-edit.mjs` | 정합성 (Node) | 각주 본문 인컨텍스트 편집 전 경로 — glyph `sourceOffset` 단조·prefix 정렬/히트→표시↔본문 오프셋 환산 라운드트립(spliceNoteContent 승계)/커밋 런 보존(스타일 객체 원본 참조)/재래핑 후 본문 끝 커서 주차/문단 스플라이스 계승/footnote-click detail 확장 계약/WU-F 서식 적용(applyStyleToRange 조합 — 텍스트 불변·런 주입)/**WU-E 엔진 체인 단조 비중첩·프레임 체인 fixture(이월 continuation 블록·체인 베이스 반영 클릭 환산 이월 구간 착지)·끝 커서 주차** (21항목) | ALL PASS |
| `verify-note-entry-browser.mjs` | 정합성 (브라우저) | 각주 밴드 진입 라우팅(A-4) — canvas 모드(기본)에서 각주 밴드 클릭 → note 포커스 진입, 본문 클릭 → note 오분류 없음(B6 포함 판정), 타이핑 후 `extractData.footnotes` 즉시 최신(문서 재주입 없음), **타이핑 중 스크롤 추적** — 프레임(200mm) 최상단을 화면 밖으로 밀어 넣고 밴드 중앙에서 신뢰 키 타이핑: 스크롤 불변(네이티브 캐럿 스크롤이 커밋 textarea의 캐럿을 따라감 — textarea 캐럿 앵커 계약, 결함 시 프레임 최상단으로 점프)·캐럿 화면 내 가시·textarea ≡ 엔진 커서 rect 앵커 단언. **CDP 신뢰 이벤트**로 검증(합성 dispatchEvent는 shadow 경로 전파·히트를 재현 못 함) | ALL PASS (11항목, 서버 없으면 자동 기동) |
| `verify-note-caret-boundary-browser.mjs` | 정합성 (브라우저) | 각주 커서 **행 소유권**(타이핑 경계 bias — 본문 `_typingBoundaryBias` 각주판)+드래그 선택 동기 — 하드 개행 라인 끝 타이핑·Enter(빈 줄 앞 주차)·소프트랩 라인 끝 클릭(bias 'end' 이전 행 끝 주차)·**재래핑 이중 시각 타이핑**(커밋 직후 캐럿이 방금 입력 글자의 잉크 행을 따른다 — 캐럿-잉크 동행 계약, 결함 시 캐럿만 다음 행 앞 점프)·라인 끝 연속 타이핑 동행·**드래그 재위치 후 textarea 동기**(결함 시 구 `textarea.selectionStart` 위치에 삽입 — "드래그 후 타이핑이 구 위치에 들어감" 재현)·라인 끝 조합 커밋 정착·**focusNote 프레임선택**(호스트 프레임 `selected`+`text-focused`)·**각주 더블클릭 단어 선택**(본문 `_onDoubleClick` 새어 들어가 본문 단어가 선택되는 결함 방어)·**라인 텍스트 뒤 빈공간 클릭**(그 라인 끝 `\n` 슬롯 커서)·**긴 래핑 라인 아래 짧은 라인 뒤 빈공간 클릭**(수직(라인) 판정이 수평(글자) 판정을 지배 — 거리 공식 `dy*(fs+1)+dx`가 인접 긴 라인 glyph에 빨려 들어가 offset 0에 착지하는 결함 방어). **CDP 신뢰 이벤트**로 검증 | ALL PASS (14항목, 서버 없으면 자동 기동 — 포트 5244) |
| `verify-note-ime-browser.mjs` | 정합성 (브라우저) | 각주 IME 조합 × textarea **소유권**(공유 세션 — `EDITING_TEXT.md` §18.6) — 3음절("하나다") **CDP 실사 IME**(`Input.imeSetComposition`+`Input.insertText`, `page.keyboard.type()`은 composition 이벤트를 만들지 않음) × 4 시나리오(라인2 중간·라인2 끝 슬롯·라인1 끝 슬롯·좁은 폭 30mm 재래핑): 조합 중 `_syncTextareaFromNote` 0회(소유권 가드)·최종 평문 정확 일치(중복 없음)·개행 개수 불변·`noteOffset` 삽입 끝·textarea selection 동일 오프셋·조합 종료 후 최종 값·선택 정착·**재래핑 시 캐럿-잉크 행 동행**. **검출력**: 세션 가드 제거 시 24항목 FAIL(조합 중 sync 6회 — 네이티브 조합 선택 `[6,7]`→`[6,6]` 되돌림 + "하나다다나하" 중복 재현 — 본 계획 수정 전 실측) | ALL PASS (25항목, 서버 없으면 자동 기동 — 포트 5245) |
| `verify-note-navigation-anchor.mjs` | 정합성 (브라우저) | 수직·Home/End 내비게이션 × textarea 동기(**IME 조합 앵커**) — 각주·본문 **두 표면 파리티**(`RULES.md` §2.13 S-MECH): 7라인 픽스처 → ArrowUp×6 → CDP 실사 IME(`Input.imeSetComposition`+`Input.insertText`) → **홀드 4음절(30ms 커밋-재조합)** → ArrowDown×3 → 홀드 4음절 → **Home/End 이동 후 조합**(Home → 조합 → End → 조합). 매 키 이동마다 `textarea.selectionStart(+windowStart) === 논리 캐럿`·조합이 이동 후 캐럿 위치에 기록·각주 편집이 본문 plain 무간섭. **검출력**: 공유 코어 `navigateVertical`·`navigateHome`·`navigateEnd`의 `syncTextareaSelection` 제거 시 두 표면 FAIL(수직 18항목 + Home/End 8항목 — sel 고정 재현; 본문 컨트롤러의 중복 동기는 §14 WU-K2에서 소거되어 코어가 단일 소스). 정식 코퍼스(계획 §14 WU-K0) | ALL PASS (52항목, 서버 없으면 자동 기동 — 포트 5246) |
| `benchmark-note-typing.mjs` | 벤치마크 (Node) | 각주 본문 타이핑 비용(`updateFootnoteBody` 키 입력당 동기 시간) — 공유 편집 메커니즘 성능 수용: (a) 단일 페이지 → (b) 8페이지·스토리 → (c) 4배(32p)에서 입력당 비용 유의미 증가 금지(×1.5 관용 내 — 문서 규모 독립성), (d) 이월 체인 프레임 2·4에서 체인 비례 확인. **체인 한정 배치(`onlyThreads`) 이전 실측**: 4배 페이지에서 p50 ×1.77(무관 스레드 스킵 게이트·배치 조회가 문서 규모 비례 — V11 결함), 이후 PASS | PASS — 실측(2026-12-11, 재실측): (a) p50 0.202ms · (b) 0.184ms · (c) 0.215ms · (d2) 0.019ms · (d4) 0.018ms/키 |
| `verify-virtualization.mjs` | 정합성 (브라우저) | DOM 가상화 — park/unpark 엔진 완결, data 세터 부활 방지(G1), 재마운트 커서 복원+예약 렌더(P1), detach 서브트리 정리(P3), PageMountManager 윈도우/pin, parked 오버레이 회피(H), 리사이즈 attach/detach(I), 성능 실측(J), 스레드+park story 보존·체인 전파(K), 라인 끝 조합 커서 주차(K5 — 역주행 방지), 라인 중간 조합 무결성(K6 — 커밋 중복 방지), 스프레드(그룹) 단위 마운트 all-or-nothing·pin/소유 면 폐포·소유 면 마운트 합류·ghost 행·미지정 폴백·스프레드 윈도우(L1-L9), ensureMounted 원자 마운트·부기 무누출(L10), unpin 즉시 수렴(L11), mountchange 이벤트 발화·detail 정합(L12) | ALL PASS (85항목, 서버 없으면 자동 기동) |
| `verify-threading-virtualization.mjs` | 정합성 (브라우저) | 스레딩 × DOM 가상화 — park/unpark 라운드트립에서 스레드 엔진 상태(isThreadTail·overflow·contentFrom·overflowContentFrom·story 텍스트) 보존, head 타이핑 시 park된 tail 프레임 오버셋 재계산(전각 삽입 → overflow +1, contentFrom 불변), unpark 재마운트 후 오버플로 표시(_hasOverflow)·render-error 복원 | ALL PASS (16항목, 서버 없으면 자동 기동) |
| `verify-page-reorder-parked.mjs` | 정합성 (브라우저) | parked placeholder 순서 추적 — parked 페이지 존재 시 data setter가 pages 순서를 재배치하면 placeholder도 이동해 수집 순서(= 엔진 입력 순서)가 데이터 순서와 일치, unpark 후 최종 순서 보존 | ALL PASS (4항목, 서버 없으면 자동 기동) |
| `verify-parked-layout.mjs` | 정합성 (브라우저) | **문서 레벨** 페이지 park × data 재주입 회귀 — 다중 `x-layout-page` 문서에서 가상화 park 후 data setter(스프레드 변경·undo·저장)가 `layout()`을 유발해도 `adoptPageEngines`가 마운트+park 페이지 엔진을 전부 편입(`_pageEngines`=extractData.pages 축소 없음) — park된 페이지가 데이터에서 소실되지 않고, 스프레드 변경 후 재마운트 페이지가 placeholder 좌표를 복사해 이전 spread 행에 잔류하지 않는다. **분리 중 같은 ID 자식 기하·중첩/테이블/텍스트 변경의 엔진 동기화** + 페이지 삭제 후 추가 시 pageNumber 최대+1/유일성, **id 없는 최상위 프레임의 DOM/엔진 id 일치(선행 발급)** | ALL PASS (20항목, 서버 없으면 자동 기동) |
| `verify-progressive-layout.mjs` | 정합성 (브라우저) | ③′ 시분할 프로그레시브 표시 패스 — OFF 기준선 byte-identical, ON 세션 완결(엔진 완결+체인+패리티), 재주입 표시, park/unpark 재마운트 표시 패스, 풀 리플로우 DOM 수렴, 타이핑 seam, flush 관문 | ALL PASS (24항목, 서버 없으면 자동 기동 — 포트 5205; flush 게이트는 대기열 잔존 전제 + 모드 무관 render-complete로 판정) |
| `verify-remount-canvas.mjs` | 정합성 (브라우저) | 가상화 재부착 × canvas 렌더 모드 — 재부착(unpark) 문단 canvas 기본값 유지 + **렌더 모드 = 편집 표면 통합 계약(편집 표면 = `renderMode`, 2026-09-17 상수 통합)**: 포커스 문단이 canvas로 편집(포커스 진입 canvas 유지/타이핑 커밋+커서 표시/optimistic 스킵/조합 밑줄 overlay 생성·취소 제거·커밋 해제/blur canvas 유지). 픽스처 주의: bench.html 자체 데모 페이지(#page)가 존재하므로 `querySelector('x-layout-page')`가 아닌 문단 `closest('x-layout-page')`로 EditManager를 얻는다 | ALL PASS (20항목, 서버 없으면 자동 기동) |
| `verify-edit-manager-introspect.mjs` | 정합성 (브라우저) | EditManager introspect 로직 핀 — placeGun 상태 머신(load/unload/reorder/remove/pause × getter × placeGunChange 페이로드)/reorder RangeError 경계/unload 거듭 호출 이벤트 횟수/threadtextFrameCoverage 소속 판정(coverage 내부 이관 없음/경계점 방향 편입/클램프)/비매칭 PlaceGun 주입의 대기열 보존·실패 이벤트. **edit-manager-introspect 추출 전후 실행** | ALL PASS (25항목, 서버 없으면 자동 기동) |
| `verify-place-gun-headless.mjs` | 정합성 (브라우저) | Place Gun headless 배치 API — article/image/ad/element/style plan·place, `ad-group`/`ad-role` mode, group role 부분 주입 `missingRoles`, element clamp(static/absolute/셀 static 1×1·absolute mm 보존), 컨테이너 안전 가드, 실패 사유 6종(malformed content 포함), group 자기 타깃·잠금/숨김 필터·조상 lock/visible 전파·중첩 프레임, 독립 페이지 자기 id resolve, 큐 미소비·커서 불변(`reattachControllers` 포함)·placeGunBefore/After·layoutAdd 미발행, 클릭 경로 article/image/ad/style 회귀·좌표 정확성·document 클릭 실패 시 큐 보존·id 없는 프레임 affectedFrameIds 제외 | ALL PASS (106항목, 서버 없으면 자동 기동 — 포트 5231) |
| `verify-text-click-focus.mjs` | 정합성 (브라우저) | 텍스트편집모드 클릭-포커스 — 미포커스 textFrame 단일 클릭 → 즉시 포커스 이동(`focusedTextFrame`·`text-focused`) + 유효 커서 offset. 추가한 두 번째 textFrame을 신뢰 마우스 입력으로 클릭 → 포커스 이관 및 이전 `text-focused` 해제 | ALL PASS (8항목, 서버 없으면 자동 기동) |
| `verify-interaction-parity.mjs` | 정합성 (브라우저) | 인터랙션 레이어 패리티(`docs/EDITING_TEXT.md` §5.0) — 문단(레이어 상시 활성)이 dom/canvas 양 렌더 모드에서 동일 UX: 미포커스 클릭 진입/빈공간 nearest/빠른 dblclick(포커스 유지+워드 선택)/드래그/트리플/Shift+클릭/멀티블록 `\n` 뒤 클릭 매핑(S11, 결함 B 방어)/개행 누적 드래그 mask(S12, 결함 E 방어)/**frame hover 흡수 금지(S13 — 레이어가 문단 rect를 덮어도 frame mouseenter는 유지)**/레이어 pointer-events 구조. 감사 결함 A~E의 재현 시나리오를 회귀 방어로 포함. **레이어 상시화(2026-09-16 토글 소거)의 회귀 방어망** | ALL PASS (21항목, 서버 없으면 자동 기동) |
| `verify-thread-selection-browser.mjs` | 정합성 (브라우저) | 스레드 교차 텍스트 선택 — `setThreadSelection`/`clearThreadSelection`/`threadSelection` API + 드래그 교차 확장(CDP 실제 마우스): 프로그래밍 설정/getter 보존/**mask 소유 계약(타 프레임 manager mask + 포커스 프레임 컨트롤러 단일 소유 — 이중 없음)**/클립 기하 패리티(engine getSelectionRects 직접 계산 ±0.5px)/포커스 일관(textarea 동기)/clear/드래그 생성·리버스·체인 밖 클램프/인라인 스타일 교차 적용(경계 양쪽 fontWeight + 체인 무중복)/타이핑 치환(story 손실 없음 + mask 소멸)/비스레드 무영향/포커스 스위치 정리. **v2**: Shift+ArrowRight/Left 경계 확장(anchor 보존 이관 — 커서 offset 이중 갱신 결함 방어)/Shift+ArrowUp 수직 경계/키보드 확장 후 편집 치환/문단 스타일 교차(타 프레임 전파 + anchor 이중 없음)/더블클릭 워드(스토리 공간)/가상화 park 강등(unpark 후 재설정)/v1 API 불변/**키 hold shiftKey 재평가 방어(repeat keydown 교정 — `recordTransferKeyContext` + 200ms 창, 항목 22)**. **시나리오 격리 주의**: 타이핑 치환(항목 10·17)이 story를 변형하므로 이후 항목은 페이지 리로드로 격리한다 | ALL PASS (21항목, 서버 없으면 자동 기동 — 포트 5206) |
| `verify-canvas-thread-editing.mjs` | 정합성 (브라우저) | **canvas 편집 모드 × 스레드 2번째 프레임 교차 검증** (결함 클래스 "canvas 편집(renderMode='canvas' 기본) × 스레드 후속 프레임" 코퍼스 공백 방어 — 감사 thread-selection-canvas-editing-audit DEF-1/DEF-2/DEF-3): CT-1 스레드 frame2 IME 조합 → 조합 밑줄 overlay deco rect가 `getCharRect(조합 시작 story offset)` 변환값과 일치(contentFrom 변환 — DEF-2 회귀 방어)/CT-1d 조합 취소 overlay 해제/CT-2 frame2 커서가 문단 rect 위로 벗어나지 않음(폴백 absTop 감산 — DEF-1 회귀 방어)/CT-3 빈 문단(absTop>0 프레임) 커서 top ≥ 0 && `getFirstColumnRect` 일치/CT-4 교차 선택 firstLineIndent 전파(`applyTextStyle({}, { firstLineIndent: 4 })` → 양 프레임 `effectiveParagraphStyle.firstLineIndent === 4`)+CT-4b textStyle 무오염(쓰레기 키 부재 — DEF-3 오주입 방지). dom 빌드는 SKIP(렌더 모드 프로브 CT-0) | ALL PASS (10항목, 서버 없으면 자동 기동 — 포트 5206) |
| `verify-named-style.mjs` | 정합성 (엔진) | 명명 스타일 시스템(`docs/named-style-system.md`) 엔진 계층 — `resolveNamedStyle` 순수 함수(직접 참조·`basedOn` 체인·dangling·순환·자기참조·깊이 32 상한)/엔진 fold 우선순위(상속 → named → 로컬 오버라이드)/정의 변경 재주입 전파/round-trip 참조 보존·값 flatten 없음·byte-identity(`omit-when-empty`·중복 name 첫 등장 유지)/오버레이 갱신 fold 보존/재주입 시 텍스트 증발 방어 | ALL PASS (33항목) |
| `verify-named-style-browser.mjs` | 정합성 (브라우저) | 명명 스타일 시스템 실브라우저 E2E — DOM 렌더 fold 생존/`applyStyleName` 참조 저장·`[스타일없음]` 키 소거(S7)/`framePropertyChange { styleName }` 발화 및 undo byte-identical 복원/`updateStyleResources` 편집 중 실시간 반영(메트릭 `fontSize`·비메트릭 `color`·`:host` CSS·`focusedTextFrame` 보존·스레드 체인 줄바꿈 재분배) | ALL PASS (17항목, 서버 없으면 자동 스폰 — 포트 5196) |
| `verify-obfuscated.mjs` | 정합성 (빌드) | 난독화 IIFE 번들 로딩 | ALL PASS |
| `obfuscate.mjs` | 빌드 | IIFE 번들 난독화 | build 완료 |

---

## 벤치마크

### `benchmark-typing.mjs` — 엔진 타이핑 패스별 실측 (Node)

**목적**: 키스트로크당 `layoutText()` 내부 패스(`_parseContents`, `_layoutColumnsPass`, `_applyLineBreakRules`, `_computeCharOffsets`)별 소요 시간 분해. 엔진 계층만 측정하므로 DOM/리플로우 영향이 없다 — **병목이 엔진인지 DOM인지 분리**하는 첫 단계.

**실행**:
```bash
npx tsx scripts/benchmark-typing.mjs
```

**사용 시점**: 엔진 최적화 전/후 기준선 비교. 문자 수(100/500/1000/2000)별 키스트로크당 시간을 출력한다.

**결과 해석**: 패스별 시간이 키 수에 선형 증가하면 O(N) 문제, 상수면 캐시 효과. 2000자 기준 이전 기록: 최적화 전 2.53ms/키 → 현재 0.31ms/키 (엔진만).

---

### `benchmark-hotloop.mjs` — 핫 루프 세분 계측 (Node)

**목적**: 매 글자마다 실행되는 `_layoutColumnsPass` 내부 비용 요소별 시간 분해:
1. `_charWidthMm` (캐시 키 문자열 생성 + LRU 조회)
2. `_createLineWithParts` (오버랩 체크 포함)
3. 글자 수 기반 전체 처리량

**실행**:
```bash
npx tsx scripts/benchmark-hotloop.mjs
```

**사용 시점**: `benchmark-typing`에서 엔진 병목이 확인됐을 때, **그 안의 어떤 연산**이 지배적인지 좁히는 2단계. 핫 루프 최적화(`a0baa7f`, 57% 개선)와 2단 캐시(`d149f52`, 누적 88% 개선)의 근거 데이터를 만들었다.

---

### `benchmark-browser.mjs` — 브라우저 전체 파이프라인 벤치마크 (Playwright)

**목적**: 사용자 상호작용 → 엔진 → DOM 렌더링까지 **실제 프레임 시간** 측정. 5개 시나리오 + 분해 계측 + 대규모 가상화(300p):

| 시나리오 | 측정 | 측정 기준 |
|---|---|---|
| 1. 텍스트 편집(타이핑) | 입력 이벤트 dispatch 동기 시간 + rAF 프레임 델타 | dirty layout 정착 후 1키/프레임 (실사용 패턴) |
| 2. 오버랩 이미지 이동 | frame `left` 변경 → `render-complete`까지 | 프레임 시간 |
| 3. 인라인 스타일 주입 | 절반 선택 → bold/italic/color 주입/해제 | `render-complete` 프레임 시간 |
| 4. 인라인 글자크기 | 절반 선택 → fontSize 지정/수정/제거 | `render-complete` 프레임 시간 |
| 5. 정렬 변경 | `paragraphStyle.textAlign` 전환 | `render-complete` 프레임 시간 |
| 6. 분해: focus/applyInlineStyle | 각 단계의 순수 동기 시간 | setTimeout 오염 제거 |
| 7. 분해: 파이프라인 | runMap → textContent → layoutText → renderText | 단계별 동기 시간 + 캐시 히트 여부 |
| 8. 대규모 가상화(300p) | 빌드·풀렌더·park·재마운트 p95·300p 타이핑·메모리 | bench 문서 교체 — 마지막 실행 (PERFORMANCE § 11.5) |
| 9. 스레딩 50k 스토리 편집 | 사용자 시나리오 재현(PERFORMANCE.md §12) — 12프레임 체인 × story 1/4 지점 타이핑, canvas 기본 렌더, 실경로 textarea 파이프라인. 9c flush 엔진 패스 분해(프로토타입 래핑) + 9d 프레임 render/canvas paint 합산 | bench 문서 교체 — 8 다음 마지막 실행 |

**실행**:
```bash
npx tsx scripts/benchmark-browser.mjs
```
dev server(5175 → 5173 → 자동 스폰)를 자동 탐지한다. `examples/bench.html`의 `window.bench` API를 구동한다.

**측정 원칙 (이전 세션에서 학습한 함정들)**:
- `render-complete` 대기 시간은 **rAF/microtask 지연이 포함**된다 — "동기 작업 시간"과 별도 항목으로 해석
- 타이핑은 **dirty layout 정착 후(rAF 2회) 측정** — 직전 커밋의 리플로우가 다음 키 측정을 오염시킨다
- 스크립트 내 `setTimeout`이 타이밍 윈도우 안에 있으면 측정 오염 — 시나리오 6/7은 rAF 대기 없이 순수 동기만 측정
- **rAF 커밋 체인의 프로토타입 계측(시나리오 9c)은 래핑 설치 전에 rAF 3회 정착** — 래핑 직후 rAF에 직전 키의 커밋 flush가 유입되어 `relayoutThreads`가 이중 카운트된다 (2026-10-02 오탐 교훈 — PERFORMANCE.md §12.6 원칙 3)
- **rAF 델타 계측의 sleep 혼입** — 키 사이 대기(`sleep 30-40ms`)가 델타에 그대로 들어간다 — rAF 델타가 개선 전후 비교에 쓰인다면 델타에서 대기를 빼거나(`delta - sleepMs`) 커밋 동기 소요(래핑 직접 계측)를 병행한다 (⑦⑧ 실측: rAF 델타 50ms 플래토의 대부분이 대기, 커밋 동기 p50 3.6ms — PERFORMANCE.md §12.6 원칙 2)
- **textContent 주입은 배열 경로**(`[nextPlain]`) — 문자열 주입은 WeakMap 참조 캐시(digest/plaintext/parsed 공유)가 전부 미작동해 `_parseContents` 비용이 과대측정된다 (36% → 실경로 7%, PERFORMANCE.md §12.6 원칙 1)

**판정 기준**: 60fps 프레임 예산 **16.7ms** (p95). 현재 기록 (2000자 문단, 3컬럼):

| 시나리오 | p95 | 판정 |
|---|---|---|
| 타이핑 | ~9ms | ✓ 60fps |
| 오버랩 이미지 이동 | ~14ms | ✓ 60fps |
| 인라인 스타일 주입 | ~12ms | ✓ 60fps |
| 정렬 변경 | ~10ms | ✓ 60fps |
| 인라인 글자크기 | ~22ms | 1회성 액션 (라인 수 변화 → 구조적 비용) |
| 8d. 재마운트 (unpark+render, 300p 중 20p) | 9.10ms | ✓ 60fps 이내 |
| 8e. 300p 문서 타이핑 (입력 동기) | 3.30ms | ✓ 60fps 이내 |

### 시나리오 8 실측 기록 (2026-09-14, 헤드리스)

300페이지(페이지당 600자, 절대 프레임 적층) 문서에서의 가상화 효과.
`window.bench.large` API (`buildLargeDoc`/`renderAll`/`parkAllBut`/
`remountCycle`/`typeInPage`/`memoryMB`)로 구동한다:

| 단계 | 수치 | 의미 |
|---|---|---|
| 8a. 빌드 (data assign) | 172.5ms | 300 프레임+문단 생성·엔진 레이아웃 |
| 8b. 풀렌더 (풀마운트) | 249.4ms, spans 179,400, nodes 909 | 풀마운트도 249ms로 가능 — 가상화는 필수 대응이 아닌 여유 확보 |
| 8c. park 297페이지 | 232.7ms (0.78ms/페이지) | spans 179,400→1,794 (100:1), nodes 909→315 |
| 8d. 재마운트 20페이지 | avg 7.44ms / p95 9.10ms | J(30p) 1~10ms 밴드와 동일 — 스케일 무관 |
| 8e. 300p 타이핑 (20키) | 입력 동기 p95 3.30ms | 엔진 트리 규모와 무관 (600자 문단 기준) |
| JS 힙 | 빌드 132.6MB → 풀렌더 132.6MB → 윈도우 132.6MB | 평탄 — span은 Blink C++ 메모리에 상주 |

**메모리 방법론 주의**: `performance.memory`는 JS 힙만 보므로 DOM 메모리와
무관하게 평탄하게 나온다. Blink 측 `Memory.getDOMCounters.nodes`도 분리
보관 트리를 JS 참조로 유지하는 한 감소하지 않는다 (실측: 풀 394,522 →
윈도우 394,819, +297은 플레이스홀더). 가상화의 메모리 story는 "파괴"가
아니라 "분리+보유"다 — 즉각 재마운트(~7ms)가 이 보유의 대가이자 효과다.
프로세스 RSS급 해제를 원하면 보관 트리 eviction(LRU)이 필요하며 미구현이다
(향후 과제 후보 — PERFORMANCE.md § 11.5 참조).

---

### `benchmark-crosspage-drag.mjs` — 크로스페이지 드래그 리프레시 비용 벤치마크 (브라우저)

**목적**: 비걸침→걸침→비걸침(단 너비 상이 면) 드래그의 리프레시 루틴이 60fps
예산(16.7ms)을 지키는지 실측한다. 리프레시 진입점 셋(`FrameEngine.applyCrossPageSpan`/
`applyTransientSize` + `DocumentEngine.refreshForeignOverlayPreview`)을 **프로토타입
래핑**으로 호출별 동기 시간을 기록하고, 동시에 연속 rAF 루프로 프레임 델타(프레임 드랍
지표)를 기록한다. 대용량 텍스트(드래그 프레임 ~800자 + 회피 대상 ~1200자) 픽스처에서
실제 Playwright 마우스 드래그(스트래들↔착지 왕복 20회)를 수행한다.

**측정 주의 (rAF 델타 ≠ 동기 시간)**:
- rAF 델타는 60Hz 주기(≈16.67ms)가 바닥이라, 리프레시가 한 프레임 안에 끝나면 항상
  16.67ms로 보인다(프레임 드랍 여부만 판정 가능). **동기 비용은 프로토타입 래핑으로
  직접 재야 한다.**
- rAF 델타 판정: >17.5ms면 드랍, ≈16.67ms면 60fps 유지.

**실행**:
```bash
npx tsx scripts/benchmark-crosspage-drag.mjs   # dev server 필요 (없으면 자동 스폰)
```

**기준선 (2026-11-11 실측, ~800/1200자 텍스트)**:

| 리프레시 진입점 | avg | p95 | max |
|---|---|---|---|
| `applyCrossPageSpan` (엔진 재동기화+재래핑) | 0.20ms | 0.50ms | 1.40ms |
| `applyTransientSize` (비스팬 착지) | ~0ms | — | — |
| `refreshForeignOverlayPreview` (foreign 재열거) | 0.32ms | 1.00ms | 3.00ms |

- 왕복 20회 리프레시 호출 445회 · 누적 ~120ms (왕복당 ~6ms)
- rAF p95 = 16.70ms = 60Hz 주기 수준 → **프레임 드랍 없음**
- 결론: 리프레시는 프레임 예산의 약 1~18%(평균 1~2%, 최대 8~18%)로 **무시 가능**.
  비용은 텍스트 길이에 선형(O(글자수))이므로 더 큰 문단은 비례 증가하나, 실측상
  60fps를 위협하지 않는다.

---

## 정합성 검증

**최적화/버그 수정의 커밋 조건**: 아래 검증들이 모두 통과해야 한다. 측정 개선은 "정합성이 깨지지 않은 상태에서의 개선"일 때만 의미가 있다.

### `snapshot-layout.mjs` — 엔진 배치 결과 byte 비교 (Node)

**목적**: 리팩터링 전후 **엔진 출력이 byte 단위로 동일**한지 검증. 시드 고정 텍스트 5개 시나리오의 `columnContents` + `overflow`를 직렬화한다.

**실행**:
```bash
npx tsx scripts/snapshot-layout.mjs > /tmp/opencode/snapshot-after.json
diff /tmp/opencode/snapshot-before.json /tmp/opencode/snapshot-after.json
# → 출력 없으면 IDENTICAL
```

**사용 시점**: 엔진 코드(`text-frame-engine.ts` 등)를 건드리는 모든 변경. **주의**: 엔진 출력만 검증하므로 DOM 재사용 경로(`renderText` diff)의 결함은 잡지 못한다 — `verify-dom-diff`를 함께 실행.

**한계**: 스냅샷 시나리오에 포함되지 않은 케이스(trailing `\n`, 멀티컬럼 흐름)는 검증 못함 — 버그 수정 시 해당 시나리오를 관련 verify 스크립트에 추가할 것.

### `verify-dom-diff.mjs` — DOM 렌더 정합성 (브라우저)

**목적**: 엔진이 계산한 텍스트와 실제 렌더된 DOM이 일치하는지. 스냅샷이 커버하지 못하는 **DOM 재사용/diff 경로**를 검증:

1. **fontSize 5/6/undefined 주입·수정·제거** — 라인 수 변화(25→28→31→25)가 diff 렌더에서 정확히 반영되는지
2. **타이핑 + wrap 경계 혼합** — 줄바꿈 발생 키스트로크의 span 재배치
3. **trailing `\n`** — 문단 끝 엔터의 빈 라인 렌더, 커서 폴백, extractData round-trip 보존
4. **span 무결성** — `data-source-offset` 단조 증가, 무중복
5. **커서 rect 조회** — mapper가 DOM 재사용 후에도 올바른 span을 찾는지

**검증 방식**: DOM 가시 텍스트(라인별) === 엔진 가시 텍스트(strip 규칙 반영). **주의 — 오탐 교훈**: 엔진 `part.content`는 `string[]`(글자 배열)이므로 `join('')` 필요, 첫/마지막 파트의 leading/trailing space strip 규칙을 renderText와 동일하게 적용해야 한다.

**dev server 방어 (포트 오인 사고 교훈)**: 포트만으로 서버를 판별하면 **다른 앱의 Vite 서버**(예: `apps/cts/layout`, 5173)를 layout-element 서버로 오인한다 — SPA fallback이 존재하지 않는 경로에도 앱 index를 200으로 반환하므로 `res.ok`로는 판별 불가 (실제 사고: BENCH_READY 타임아웃 30초, `x-layout-page` null TypeError). probe는 **HTML title까지 검증**(`Layout Element Benchmark`)하고, 어느 포트에도 정상 서버가 없으면 **자체 스폰**(포트 5198) 후 종료 시 정리한다.

**실행**:
```bash
npx tsx scripts/verify-dom-diff.mjs   # ALL PASS / exit 1 (서버 없으면 자동 기동)
```

### `verify-visual-render.mjs` — 실제 화면 렌더 검증 (브라우저)

**목적**: `verify-dom-diff.mjs`는 DOM↔엔진 **데이터** 일치를 보지만, **데이터는 있는데 화면에 안 보이는** 결함 클래스는 잡지 못한다. 실제 회귀 사례: M-1 수정이 frame `inheritStyle` 캐스케이드를 억제하면서 단락의 자체 `layout()`이 생략 → 호스트 CSS `:host` rule이 `width: 0mm`에 고정 → span 수천 개가 존재해도 화면에 텍스트 없음 (데이터 비교로는 무장애 통과).

이 스크립트는 **렌더 모드 무관 판정**(TEXT_ENGINE.md §28.1)으로 검증한다:

1. **A. 단락 표시성**: 내용 있는 단락 전부 렌더 표면 텍스트 — dom 모드 = column shadow span의 비어있지 않은 rect, canvas 모드 = `x-layout-canvas`의 a11y 히든 텍스트(paint가 drawList에서 갱신)
2. **B. 멀티컬럼**: 3단 단락 — dom 모드는 light column 수 === 엔진 `columnContents` + 컬럼별 span, canvas 모드는 엔진 3컬럼 + a11y 텍스트
3. **C. 호스트 CSS 정합**: 내용 있는 단락의 `:host` rule width ≠ `0mm`, rule ↔ 렌더 표면 rect(column 또는 canvas) 정합 (M-1 회귀 직접 감지)
4. **D. 표 셀**: 각 td의 셀 단락이 화면에 텍스트 (dom=span / canvas=a11y)
5. **E. 타이핑 체인**: 입력 1글자 → textarea 커밋 → span 증가(dom 모드) 또는 a11y 증가 (canvas 편집 모드 — 렌더 체인 실측)
6. **F. canvas 뷰포트 재노출 재페인트**: 화면 밖 문단의 fill 생략(빈 캔버스) 후 스크롤로 다시 노출될 때 backing store 잉크(alpha)가 복구되는지 — 문단 단위 `IntersectionObserver`(`_watchViewport`)의 재페인트 트리거 회귀 방어. 별도 픽스처(`examples/canvas-viewport-repro.html`, 세로 12문단)에서 검증한다. **a11y 텍스트 판정은 이 결함을 못 잡는다** — 화면 밖에서도 a11y는 갱신되므로(접근성·히트테스트 정합), fill 생략 여부는 backing store의 alpha 합계로만 판별 가능하다. 수정 전 검출력 실증: 초기 화면 밖 문단(alpha=0) 스크롤 재노출 시 alpha=0 잔존(F2 FAIL — para-10/11 미복구).

**판별 원칙**: 스팬 존재가 아니라 **비어있지 않은 화면 사각형(dom) 또는 페인트 근거(canvas a11y)**가 기준 — 사용자가 "본다"는 것의 프로그래밍적 정의. **주의**: span 수집은 반드시 `column.shadowRoot.querySelectorAll`로 — light DOM `p.querySelectorAll('span[...]')`은 shadow 내부를 못 본다 (E1 오탐 교훈). canvas fill 생략 여부는 a11y가 아니라 **backing store alpha**로 판별한다 (F 시나리오).

**판별 원칙**: 스팬 존재가 아니라 **비어있지 않은 화면 사각형**이 기준 — 사용자가 "본다"는 것의 프로그래밍적 정의.

**dev server 방어 (포트 오인 사고 교훈)**: `verify-dom-diff.mjs`와 동일한 2중 방어 — probe가 HTML title(`Layout Element Demo`)까지 검증해 타 앱 Vite 서버의 SPA fallback 200을 걸러내고, 정상 서버가 없으면 **자체 스폰**(포트 5197) 후 종료 시 정리한다. 실제 사고: layout-ui 서버(5173)를 잡아 A-D 시나리오가 "0개 요소"로 공허하게 통과하고 E 시나리오에서 `editManager` null으로 폭발 — 요소가 없으면 **통과가 아님**에 주의.

**실행**:
```bash
npx tsx scripts/verify-visual-render.mjs   # ALL PASS (서버 없으면 자동 기동)
```

### `verify-ime.mjs` — 한글 IME 조합 정합성 (브라우저)

**목적**: 조합 중 표시를 **엔진 렌더 경로로 통일**(optimistic 조합 span 제거 — 라인 폭 경계를 모르는 `_shiftFollowingSpans` 밀어내기가 `overflow: hidden`에 가려진 채 데이터상 라인 밖 배치를 만드는 근본 결함 제거)한 뒤에도 조합 동작이 정확한지:

1. 조합 중 엔진 렌더 경로 (optimistic span 없음) + 커서 위치
2. 조합 커밋 후 DOM === 엔진 (`한`, `한글` 연속)
3. **조합 취소(compositioncancel) 원상 복원**
4. 영문+한글 혼합 시퀀스 (`한글abc력xy`)
5. 조합 중 음절 커밋 해소 (rAF 커밋 — dirty 없음), 커서 매핑
6. 조합 중 엔진 wrap 실증 (라인 수 증가) + **컬럼 밖 span 0개** (`data-char-offset > columnWidth` 직접 검증)
7. 걸침표 ON (`overflow: visible`) 조합 좌표 무결성

**이벤트 시뮬레이션**: Playwright는 OS IME를 구동하지 못해 **Chromium 실제 이벤트 시퀀스를 모방**한다: `compositionstart → (compositionupdate + input(isComposing))× → compositionend + input`. **한계**: 브라우저/IME별 이벤트 순서 차이는 커버하지 못함 — 실사용 체감 이상 시 이 시퀀스를 해당 환경에 맞춰 확장할 것.

**실행**:
```bash
npx tsx scripts/verify-ime.mjs   # 25항목 ALL PASS (서버 없으면 자동 기동)
```

**dev server 방어 (포트 오인 사고 교훈)**: `verify-multicolumn.mjs`와 동일한 2중 방어 — probe가 HTML title(`Layout Element Benchmark`)까지 검증해 타 앱 Vite 서버의 SPA fallback 200을 걸러내고, 정상 서버가 없으면 **자체 스폰**(포트 5200) 후 종료 시 정리한다. 리포트(2026-09)가 지적한 HEAD 프로브 전용 취약 3종 중 두 번째 이식 사례.

### `verify-multicolumn.mjs` — 멀티컬럼 타이핑 정합성 (브라우저)

**목적**: prefix 캐시(`_applyPrefixCache`)가 앞 단을 재사용할 때 뒷 단 재래핑 시작 위치가 정확한지. 결함이 있으면 **앞 단 마지막 글자들이 현재 단으로 당겨와 렌더**된다 (3단 문서의 2·3단 타이핑 시 "3글자 왔다갔다" 버그).

**시나리오** (신문 형태 재현 환경 — 컬럼당 18라인 × 3단 가득):
- **A**: 2단 첫 위치(컬럼 경계, 가장 취약) 타이핑 — 캐시 경로 결과 === `resetIncrementalState()` 후 전체 재래핑 결과 (DOM 바이트 비교)
- **B**: 2단 중간 타이핑
- **C**: 3단 중간 타이핑
- **D**: 2단 중간 백스페이스 (삭제 경로)

**중요 — 벤치마크 맹점 교훈**: 기존 bench 문단(높이 500mm)은 텍스트가 **1단에만** 들어가 멀티컬럼 흐름을 테스트하지 못했다. 이 스크립트는 `paraFrame.height = 18`(라인 수)으로 축소해 실제 3단 흐름을 만든다. 멀티컬럼 관련 검증은 반드시 이 재현 환경을 사용할 것.

**dev server 방어 (포트 오인 사고 교훈)**: `verify-hanging-punctuation-browser.mjs`와 동일한 2중 방어 — probe가 HTML title(`Layout Element Benchmark`)까지 검증해 타 앱 Vite 서버의 SPA fallback 200을 걸러내고, 정상 서버가 없으면 **자체 스폰**(포트 5198) 후 종료 시 정리한다. 실제 사고: layout-ui 서버(5173)를 잡아 BENCH_READY 타임아웃 30초.

**실행**:
```bash
npx tsx scripts/verify-multicolumn.mjs   # 15항목 ALL PASS (서버 없으면 자동 기동)
```

### `verify-inline-metrics.mjs` — 인라인 letterSpacing/widthRatio/spaceRatio 전 파이프라인 (엔진)

**목적**: `TextInlineStyle`의 자간/장평/공백비율 런 오버라이드가 전 소비 경로에 반영되는지 — 폭 계산(`getCharWidths`), 배치(줄바꿈 위치), 레이아웃 캐시 해시 무효화, `printPostData` 글자별 추출, `extractData` round-trip, 커서 스타일 조회(`getEffectiveStyleAt`/`getCommonStyleInRange`), 런 맵 병합/해제 판정. 런 필드만 변경됐을 때 `_layoutCache` 해시가 stale 히트로 재래핑을 생략하면 print/화면이 옛 배치를 유지하는 버그 클래스를 방어한다.

**검증 항목** (47항목):
1. 폭 공식 — 오버라이드 `swidth === rawWidth × widthRatio + letterSpacing × fontSize`, 공백 `spaceRatio × fontSize × widthRatio + letterSpacing × fontSize`
2. 배치 — 폭 증가 오버라이드 런이 더 많은 라인 생성 + 배치 폭 합계 ≤ 파트 폭
3. 캐시 해시 — 런 widthRatio 변경 시 재래핑(라인 수 변화), 동일 입력 재주입은 캐시 히트
4. printPostData — 오버라이드 런 글자의 widthRatio/letterSpacing/spaceRatio가 런 값, plain 런은 문단 기본
5. extractData — 런 스타일 3개 필드 round-trip 보존
6. 스타일 조회 — 커서/범위 공통 스타일이 per-run 값 오버라이드, 혼합 범위는 상이 필드 제외
7. 런 맵 병합 — 3개 필드 값 상이 인접 런 미병합, 동일 스타일 병합
8. normalizeRunMap — 문단 기본과 동일한 런 해제, 상이 필드 존재 시 유지
9. **오버랩 파트 분할** — 오버랩 라인 자유 영역 좌/우 파트 분할 + 좌측 파트 배치 폭 ≤ 파트 폭
10. **오버랩 × 런 widthRatio 확대** — 확대 폭으로 배치해도 모든 파트 폭 준수 + visible 글자 오버랩 영역 0교차
11. **좁은 자유 영역 × 큰 런 폭** — 자유 영역 < 런 글자 폭이면 COVER 처리(오버랩 요소 위 글자 넘침 방지), 오버랩 밖 라인 정상 배치

**실행**:
```bash
npx tsx scripts/verify-inline-metrics.mjs   # 47항목 ALL PASS
```

### `verify-style-revert.mjs` — 인라인 스타일 회귀 주입 범위 (브라우저)

**목적**: `_applyTextStyle`이 문단 상속값과 동일한 값을 주입받을 때(상속 회귀), **적용 범위가 편집 상태에 맞는지** 검증한다. 이력: 회귀 주입이 편집 분기와 무관하게 전체 런 맵에서 필드를 제거해, "문단 fontSize 4 + 런 fontSize 6" 상태에서 런 일부에 4를 주입하면 **런 전체는 물론 다른 런의 오버라이드까지 사라지는** 버그가 있었다.

**시나리오** (7개 인라인 필드 × 6 assertion = 42항목 — fontSize, fontWeight, fontStyle, color, letterSpacing, widthRatio, spaceRatio):
- **selection 경로**: 선택 영역만 회귀 — 선택 밖 런 오버라이드 보존
- **selection 없음 (커서 런 안)**: 전체 런 회귀 (기본 복원 — 의도적 동작). 구 규칙(런 단위 "그 런만" 회귀)은 제거되었다 — `isCascadePath = !hasSelection`으로 캐스케이드 통일 (docs/EDITING_TEXT.md §6A)
- **캐스케이드**(커서가 런 밖): 전체 런 회귀 (기본 복원 — 의도적 동작)
- 무관 필드 런(fontWeight 마커)이 회귀 주입에서 영향받지 않는지

**검증기 작성 주의 (이 세션의 오탐 교훈)**: `focusTextFrame(cursorOffset)` → `setCursor`는 **selection을 clear하지 않는다** — selection 시나리오 후 커서 시나리오를 실행하려면 `_cursorModel.selection = null`을 명시해야 분기가 독립적으로 진입한다.

**실행**:
```bash
npx tsx scripts/verify-style-revert.mjs   # 42항목 ALL PASS (7개 인라인 필드, 서버 없으면 자동 기동)
```

**dev server 방어 (포트 오인 사고 교훈)**: `verify-multicolumn.mjs`와 동일한 2중 방어 — probe가 HTML title(`Layout Element Benchmark`)까지 검증해 타 앱 Vite 서버의 SPA fallback 200을 걸러내고, 정상 서버가 없으면 **자체 스폰**(포트 5201) 후 종료 시 정리한다. 리포트(2026-09)가 지적한 HEAD 프로브 전용 취약 3종 중 세 번째 이식 사례.

### `verify-pending-style.mjs` — pending style 라이프사이클 (브라우저)

**목적**: 커서 상태의 툴바 스타일 변경이 pending으로 보관되고, 이후 입력에 적용되는 전 라이프사이클을 검증한다. 특히 **blur → 같은 위치 재포커스 시 pending 유지** 계약(§4.1.7)을 회귀 방어한다 — 버그 이력: `setCursor`가 이동 전 오프셋 비교 없이 `_releasePendingOnCursorMove`를 무조건 호출해, blur 복원(`focusTextFrame` 커서 복원) 시 pending이 소실되었음. 수정은 `_releasePendingIfCursorMoved` 가드(이동 전/후 오프셋 동일 시 유지)로 이루어졌다.

**시나리오** (12개 그룹 31항목):
- **A. 설정/조회**: `setPendingNextStyle` → `pendingNextStyle` 조회, 명시적 `undefined` 해제, 재설정 시 `_lastStyleJson` 리셋 (이후 styleChange dedupe 생략 방지)
- **B. blur 재포커스 유지 (핵심)**: blur 직후 커서 보존 → 같은 오프셋 재포커스 시 pending 유지 → 유지된 pending이 타이핑 런(`textInlineStyle.bold`)으로 삽입 → 삽입 직후에도 유지 (연속 타이핑)
- **C. blur → 다른 오프셋 재포커스**: 실제 커서 이동이므로 해제
- **D. mousedown**: 같은 위치(span mid-point 우측 클릭 → +1 규칙) 유지 / 다른 위치 해제
- **E. 화살표 키 이동**: 해제
- **F. selection 형성**: 해제 (pending은 "앞으로 입력될 텍스트"에만 의미)
- **G. pendingBaseStyle**: pending 없으면 현재 삽입점 유효 스타일(시드용), 있으면 currentStyle과 동일
- **H. 붙여넣기**: paste 텍스트가 pending 런으로 삽입
- **I. 커서 이동 해제 후 styleChange 발화**: 툴바가 커서 유효 스타일로 복귀
- **J. 커서 상태 토글 단축키 (§4.1.6)**: Ctrl+U pending 설정(기존 런 무변경)/`pendingStyle` 페이로드/ON-OFF 반복/타이핑 런 적용, Ctrl+Shift+X/O(breakline/outline), selection 상태 런 즉시 토글(pending 미설정), 삽입점 유효 ON + pending 없음 → pending 생성 안 함, pending ON 토글 → 해제
- **K. 커서 상태 증감 단축키 (§4.1.6, InDesign 타이핑 속성)**: Ctrl+Shift+. pending fontSize 증감(기존 런 무변경)/증감 왕복 값 보존(필드 제거 아님)/하한 클램프(SHORTCUT_MIN_FONT_SIZE)/`pendingStyle` 페이로드/해제 후 유효 스타일 기저 재시드/selection 상태 per-run 즉시 적용 위임(pending 미설정)/공개 API `adjustPendingMetric`

**검증기 작성 주의**: 삽입 런의 스타일 필드명은 `i.style`이 아니라 **`i.textInlineStyle`**이다 (`TextInlineData` 계약) — 이를 잘못 읽으면 pending 적용이 정상인데도 FAIL이 난다 (실측 오탐 경험). 또한 명시적 `setPendingNextStyle(undefined)` 해제는 styleChange를 발화하지 않는다 — 발화하는 해제 경로는 커서 이동 해제(`_releasePendingOnCursorMove`)뿐이다.

**실행**:
```bash
npx tsx scripts/verify-pending-style.mjs   # 31항목 ALL PASS (서버 없으면 자동 기동)
```

**dev server 방어 (포트 오인 사고 교훈)**: `verify-multicolumn.mjs`와 동일한 2중 방어 — probe가 HTML title(`Layout Element Benchmark`)까지 검증해 타 앱 Vite 서버의 SPA fallback 200을 걸러내고, 정상 서버가 없으면 **자체 스폰**(포트 5199 — multicolumn의 5198과 충돌 방지) 후 종료 시 정리한다. 실제 사고(2026-09): layout-ui 서버(5173)를 잡아 BENCH_READY 타임아웃 30초 — 초기 버전은 HEAD 프로브만으로 `res.ok` 판정이라 이를 걸러내지 못했다.

### `verify-right-indent-tab.mjs` / `verify-right-indent-tab-browser.mjs` — 좌우 밀기 탭 정합성

**목적**: InDesign의 Shift+Tab(좌우 밀기 탭) 기능 — `\t` 이후 텍스트를 파트 오른쪽 끝에 우측 정렬 — 의 엔진/브라우저 정합성 검증.

**Node 스크립트** (`verify-right-indent-tab.mjs`, 32항목):
1. 탭 파트 보존 + plain text round-trip
2. 우측 정렬 수식 (`lastRight == partWidth`, `tabOffset == partWidth - ΣpostWidths`)
3. justify 문단에서 탭 파트 비분산
4. 다중 탭 collapse
5. trailing tab offset == partWidth
6. `getCharWidths('\t').swidth === 0`
7. printPostData에서 `\t` 제외 + print 좌표 == 엔진 charOffsets
8. 오버랩 파트 내 우측 정렬 (자유 영역 끝 기준, 컬럼 끝 아님)
9. 멀티컬럼 파트 폭 내 유지

**브라우저 스크립트** (`verify-right-indent-tab-browser.mjs`, 10항목): bench.html에서 Shift+Tab 키 이벤트 → 탭 삽입, 0폭/hidden span 렌더링, 커서 위치, textarea 동기화. dev server 필요 (5175 → 5173).

**주의 — 좌표 검증 방식**: DOM `getBoundingClientRect().width`는 `scale: 0.704 1` transform이 반영된 **시각적 glyph 폭**이라 엔진의 배치 폭(`swidth`)과 다르다. 좌표 비교는 span의 `dataset.charOffset` + `dataset.swidth` (엔진 산출값)로 수행한다.

**실행**:
```bash
npx tsx scripts/verify-right-indent-tab.mjs            # Node (엔진)
npx tsx scripts/verify-right-indent-tab-browser.mjs   # 브라우저 (dev server 필요)
```

### `verify-right-indent-tab-single-source.mjs` — 탭 좌표 단일 소스 원칙 (원칙 검증)

**목적**: 엔진 우선/단일 소스 원칙 검증 — 화면 렌더링 좌표와 인쇄(printPostData) 좌표가 모두 엔진의 `_computeCharOffsets()` 단일 루틴에서 나오는지. DOM은 엔진 출력을 받아 표시만 하고, 인쇄 후처리도 동일한 charOffsets를 소비하며, 어느 쪽에서도 정렬 재계산을 하지 않는다. 이렇게 해야 **화면 편집 내역과 실제 출력 내용이 일치**한다. (탭 가이드는 DOM 전용 표시로 이 원칙에서 제외)

**정적 검증** (소스 코드 패턴):
1. `renderText`(DOM)에 정렬 재계산 공식 없음 — `offsetMm` 소스가 엔진 `charOffsets`뿐
2. `buildTextFramePrintPostData`가 `charOffsets[k]`를 소비만 하고 재계산 없음
3. `charOffsets` 쓰기는 `_computeCharOffsets` 단일 지점

**런타임 검증** (탭+긴 텍스트 재배치 후):
- DOM span `dataset.charOffset` === 엔진 `columnContents[].parts[].charOffsets` (전 span, 1e-9 허용 오차)
- `printPostData`에 탭 문자 미포함
- Node에서 print 좌표를 파트 로컬로 환산한 값 === 엔진 `charOffsets` (전 글자, 정밀 수치 비교)

**실행**:
```bash
npx tsx scripts/verify-right-indent-tab-single-source.mjs   # dev server 필요
```

### `verify-engine-node.mjs` — 엔진 Node.js 호환성

**목적**: 브라우저 API(window/document/canvas/FontFace) 없이 엔진 계층(`src/engine/`)이 동작하는지 — **엔진 우선 원칙**(엔진은 DOM을 참조하지 않는다)의 위반을 감지한다.

**실행**:
```bash
npx tsx scripts/verify-engine-node.mjs
```

엔진 코드에 DOM 참조가 추가되면 import/실행 단계에서 실패한다.

### `verify-virtualization.mjs` — DOM 가상화 정합성 (브라우저)

**목적**: P1~P4 보강(`parkPage`/`unparkPage`/`_collectChildrenData`/
`_unregisterLayoutSubtree`/`PageMountManager`)의 정합성을 검증한다. 6페이지
문서(텍스트 5 + 중첩 프레임 1 + 이미지 1) 픽스처에서 **CDP가 아닌 DOM 직접
조작**으로 검증한다 (park/unpark는 프로그래밍 API이므로 합성 스크롤 외에
직접 호출 경로도 검증).

**검증 항목** (85항목, 12 시나리오):
1. **A. 기준선** — 6페이지 마운트 + 엔진 6엔트리 + 전 페이지 DOM===엔진
2. **B. park** — 플레이스홀더 교체 + 원래 인덱스 유지 + 엔진·extractData 6유지
   + 나머지 페이지 정합
3. **C. G1** — 보관 중 `data` 세터 풀 라운드트립 후 부활 없음(items 5 유지) +
   보관·엔진 유지
4. **D. 보관 중 편집** — data 세터로 보관 페이지 텍스트 변경 → unpark 후 반영 +
   순서 보존 + 정합
5. **E. P1** — detach 시 포커스 해제(설계 동작) + 재부착 컨트롤러 재생성·커서
   복원 + 예약 렌더 실행(render 스파이 ≥1) + 정합
6. **F. P3** — 중첩 자식 프레임 선택 후 detach 시 선택 해제 + dispatch 1회 +
   이미지 포커스 후 detach 시 포커스 해제·모드 종료
7. **G. PageMountManager** — 하단 스크롤 시 윈도우(page-3,4,5) 분리·유지 +
   footprint 유지 + 복귀 시 재마운트·정합 + pin 유지/unpin 분리 + data 세터 후
   마운트 수 안정 + 전 페이지 복원·최종 정합
8. **H. parked 오버레이 회피 (핵심)** — 텍스트(z1) + 교차 이미지(z10, frame 모드,
   `objectFit: none` 명시 rect) 최상위 형제. 기준선 파트 분할 → 이미지 페이지
   분리 + 텍스트 재계산(콘텐츠 변경으로 캐시 무효화 강제) 후에도 분할 유지 +
   가시 글자 중심의 이미지 rect 침범 0 (0.05mm 엡실론) + 복원 후 유지.
   픽스처 주의: `cover` 모드는 비율 맞춤으로 rect가 재계산되어 비결정적이므로
   `none` + 명시 rect를 쓴다. 또한 행머리/행끝 공백 금지와 더불어 이미지 경계와
   라인 경계의 정확 일치도 피한다 (exclusive-boundary 시맨틱상 미분할이 정상).
9. **I. 리사이즈** — 600px 기준 윈도우 → 300px 축소 시 마운트 축소 + 정합 →
   1400px 확대 시 마운트 확대. 엔진(mm)은 무영향, 마운트 집합만 변경.
   뷰포트 변경은 Node 컨텍스트(`page.setViewportSize`)에서 수행하므로 단계별
   evaluate로 나눈다.
10. **J. 성능** — 30페이지(22,750 span) 풀 렌더 후 27개 park → 윈도우 span
    2,310 (약 10%, park 13.2ms) + 페이지당 재마운트(unpark+render) ~1~10ms +
    샘플 정합. 실측 수치 기록 (판정은 비율·상한 기준).
11. **K. 스레드 + park** — 2프레임 체인 별도 문서. 기준선 정합 →
    프레임 페이지 park + `data` 세터 풀 라운드트립 후 story 보존
    (`textContent` 길이 = story 전체 — `_buildTextFrameEngine`의
    `?? pe.textContent` 가드가 `content: undefined` 스냅샷으로부터 보호) +
    체인·보관 유지 → unpark 후 안정·정합 → head 타이핑 중 분리 프레임의
    `contentFrom` +1 전파 → 복원 후 slice 안정(DOM 불변이 정답: 동일 용량
    소비 시 내용물 동일) + 정합.
12. **K5. 라인 끝 조합 커서 주차 (결함 A 회귀 방어)** — 후속 프레임(tframe-1)
    커서를 커버리지 끝(`contentFrom + visibleChars`)에 둔 채 초성→완성 치환
    진화 조합('ㄱ,가,가ㄴ,가나'...)을 시작하면 첫 키부터 offset이 엔진 미배치
    영역을 가리킨다 (placement null 10/10 — 재현 유효성 판정). 계약: 커서가
    조합 시작 위치로 역주행하지 않고 마지막 visible 글자의 atEndOfChar 주차에
    유지되며(사용자 보고 "기존 텍스트와 새 텍스트가 뒤섞임"의 커서 체감 결함),
    커밋 시 체인 재배치 + 프레임 이관 후 story가 조합 전 상태 + 조합 커밋
    순증(k5PreLen + acc, 삽입 위치 내용 비교 포함)으로 보존된다. **측정
    함정**: 조합 중 ta.value 조작은 **절대 → window 로컬 환산**
    (`offset - _taWindowStart()`) 필수 — 미환산 slice(절대)는 window 전체를
    초과해 커밋 diff가 잔재를 반영한다 (K5 작성 과정의 실측 결함 — `storyLen`
    +33 폭등으로 재현).
13. **K6. 라인 중간 삽입 조합 무결성 (결함 C 회귀 방어)** — 커서를 커버리지
    내부(cf+20)에 둔 초성→완성 치환 조합 → 커밋 — 조합 중 단조 증가(초성 +1,
    치환 +0 → 최종 story+5), 커밋 후 삽입 위치에 조합 결과 **정확 1회**
    (`commitExact` — 결함 C의 중복 삽입 방지 — window 초과 클램프 계약,
    EDITING_TEXT.md §9.3-b), 커서 정착 + 조합 해제. 결함 발견 실측: ㅎ→하
    조합 커밋이 "하하" 중복 삽입을 만들었다 (after가 window 길이를 1자 초과하는
    상태 그대로 diff 반영 — 클램프 없을 때).
14. **L. 스프레드(그룹) 단위 마운트 (P5)** — `setGroups()` 계약: 가시 id가 속한
    그룹 전체가 마운트 단위(all-or-nothing — 반쪽 스프레드 금지, L1/L2), pin·걸침
    소유 면의 그룹 폐포(L3/L4), ghost 행(1인 그룹) 단독 마운트(L5), 그룹 미지정
    id의 평탄 인덱스 윈도우 폴백(L6), 그룹+보관 상태 data 세터 부활 방지(L7),
    윈도우 확장 단위가 그룹 인덱스 ±`window`임의 실증(L8 — page-2 유입이
    페이지 ±1과 구별되는 스프레드 윈도우 증거), 원복(L9).
    **L4 소유 면 마운트 합류**: pin 즉시 수렴 도입으로 keep-only 잔류 창이
    사라지며 드러난 구멍 — 관여 면이 마운트 대상일 때 이미 park된 소유 면도
    재마운트한다 (보관 면제만으로는 스팬이 화면에서 사라진다).
15. **L10-L12. 원자 API·즉시 수렴·이벤트** — `ensureMounted` 원자 그룹 마운트
    (호스트 unpark+refresh 우회 대체 — 부기 무누출: 다음 수렴에서 원상 복구,
    L10), `unpin` 즉시 수렴(IO 대기 없이 동기 — L11), `mountchange` 이벤트
    (변화 시 1회 발화·무변화 무발화·detail `{ mountedIds }` 정합, L12).

**검증기 작성 주의**: bench 페이지와 픽스처 문서를 공유하므로 절대 스크롤 좌표가
아니라 `scrollIntoView`로 대상 페이지를 뷰포트에 둔다. 픽스처 텍스트는
행머리/행끝 공백 없이 작성한다 (strip 규칙이 DOM↔엔진 비교를 어긋나게 한다).

**실행**:
```bash
npx tsx scripts/verify-virtualization.mjs   # 85항목 ALL PASS (서버 없으면 자동 기동 — 포트 5203)
```

### `verify-missing-glyph.mjs` — 미등록 글리프 처리 (폴백 폰트 없음)

**목적**: cmap 미등록 문자(`charToGlyphIndex === 0`)를 대표 글자(구 `'가'` 폴백)로
치환하지 않고 폰트 `.notdef` 글리프의 advance 폭으로 조판하는지, 그리고 미등록
판정·목록·하이라이트·인쇄 패리티가 단일 소스로 동작하는지 검증한다. DOM/fillText는
시스템 폴백 글리프를 표시하되 폭은 `.notdef`, canvas glyph는 `.notdef` 경로 + 분홍
하이라이트를 그린다.

**검증 항목** (38항목):
1. 폭 측정 — 미등록(한글/비한글)은 `.notdef` 폭, 등록 글리프·좁은 라틴·공백은 자체 폭 (0.5em 하한 미적용)
2. `isMissingGlyph` — 공백/탭/마커/폰트 누락 제외 판정
3. `.notdef` advance 0 폰트 → `minWidthMm` 폴백 (미등록 전용 방어)
4. `missingGlyphs` — 본문/목록 마커/각주 영역·인덱스·fontFamily
5. `genCharStyle`/`genCharStyleFlat` — 미등록 배경색, 등록 무배경
6. 인쇄 패리티 — printPostData 글자 폭 === `getCharWidths().swidth` (단일 소스)

**실행**:
```bash
npx tsx scripts/verify-missing-glyph.mjs   # 38항목 ALL PASS
```

### `verify-hanging-punctuation.mjs` — 걸침표 엔진 전 파이프라인 (엔진)

**목적**: `ParagraphStyle.hangingPunctuation`(행말/행두 걸침)이 금칙 교정에 우선하는 라인 경계 후처리로서 전 소비 경로에 정확히 반영되는지. 걸침은 문장부호를 **컬럼 밖**에 배치하므로 파트 밖 좌표를 다루는 최초의 기능이다 — 기대값은 모두 `getCharWidths` 런타임 실측 폭으로 구성한다 (폭 공식이 들어간 값이므로 사전 계산하면 오탐).

**검증 항목** (55항목):
1. OFF 기준선 — `undefined`/`false`/빈 객체 모두 deep equal (byte-identical 보장)
2. 행말 걸침 — 닫기 부호가 위 줄 끝으로 당겨지고 `charOffset === partWidth`. OFF(금칙)는 같은 이동을 in-flow로 수행
3. 행두 걸침 — 열기 부호가 아래 줄 앞으로 내려가고 `charOffset === -swidth`, 이후 글자 0부터. OFF(금칙)는 같은 이동을 in-flow로
4. justify — 걸침 글자를 분산에서 제외, visibleCount 기준 균등 분산
5. trailing run — 연속 닫기 부호(`).`) 전체 당겨짐 + 스택형 오프셋
6. 캐시 해시 — `hp:` 키로 토글 시 재래핑, 재토글 시 원본 복원 (stale 캐시 방어)
7-9. 소비처 — `getCharRect` 폭(swidth, 음수 방어)/printPostData 패리티/`getOffsetFromPoint` 히트 범위 확장
10. 엣지 게이트 — 오버랩 파트 라인은 걸침 스킵 + 금칙 폴백 (OFF와 deep equal)
11. 블록 경계 — `\n` 경계 쌍은 걸침 마킹만 스킵 (OFF와 deep equal)
12. prefix 캐시 — 2단계 타이핑으로 캐시 적용 경로가 전체 재래핑과 deep equal + 걸침 마킹 보존
13. API — `genColumnStyle` overflow 조건화 / `extractData` round-trip
14. 방향별 설정 — `lineEnd`만 ON이면 행두 교정은 금칙 폴백

**금칙 의미론 주의**: 금칙 패스는 위반 **부호 자체**를 이동한다 (닫기 부호를 위 줄 끝으로 in-flow 당김 / 열기 부호를 아래 줄 앞으로 내림). 계획 단계의 "이웃 글자 push-down/pull-up" 서술과 다르므로 기대값 작성 시 실제 코드(`_applyLineBreakRules`) 기준으로 검증한다.

**실행**:
```bash
npx tsx scripts/verify-hanging-punctuation.mjs   # 55항목 ALL PASS
```

### `verify-hanging-punctuation-browser.mjs` — 걸침표 ON 실제 화면 페인트 (브라우저)

**목적**: 기존 브라우저 검증(dom-diff/visual-render/...)은 걸침 OFF 상태로 동작하므로(회귀 방어), 걸침 ON의 **화면 결과** — 파트 밖 span 페인트, 컬럼/호스트 overflow 해제 — 는 별도 검증이 필요하다.

**핵심 함정**: `overflow: hidden`은 `getBoundingClientRect()`(레이아웃 기하)에 영향 없이 **페인트만 클립**한다. rect 비교로는 클리핑을 감지할 수 없고, 실제 hit-test로 확인해야 한다. 또한 `page.elementFromPoint`는 오픈 섀도우 루트 내부 히트를 **호스트로 리타기팅**한다 — 컬럼 밖 지점에서 `X-LAYOUT-COLUMN`이 반환된 것 자체가 걸침 span이 페인트되었다는 방증(클립되면 뒤의 문단/바디가 나옴)이며, 확정 검증은 `shadowRoot.elementFromPoint`로 섀도우 내부 요소를 직접 조회한다.

**검증 항목** (11항목): OFF 기준(hangs 없음 + overflow hidden) → ON 토글(부호 run 당겨짐 + 스택형 오프셋) → computed overflow visible → 걸침 span DOM(`data-char-offset === partWidth`) → 화면 rect 컬럼 밖 연장 → shadowRoot 히트 도달 → OFF 재토글 원상 복구.

**실행**:
```bash
npx tsx scripts/verify-hanging-punctuation-browser.mjs   # 11항목 ALL PASS (서버 없으면 자체 스폰 — 포트 5198)
```

### `verify-textWrap-inline-fontsize.mjs` — 인라인 fontSize 오버라이드 + 오버랩 판정 rect (엔진)

**목적**: 인라인으로 큰 글자(예: 2단 인라인 영역 6mm > 문단 기본 4mm)가 섞인 컬럼에서 오버랩 회피 판정이 **per-line 렌더링 위치**(`getCharRect`/`genLineStyle`와 동일한 라인별 maxFontSize 높이 누적)에서 발생하는지. 이력: `_createLineWithParts`가 라인 rect top을 `lineIndex × baseLineHeight`(균일 가정)로 계산하던 시절, 2단 인라인 큰 글자 문단에서 회피가 실제 위치보다 위의 엉뚱한 라인에서 일어나 텍스트가 오버랩 요소 위로 덮였다.

**검증 항목** (22항목, 실측 글자 폭 기반):
1. 균일 경로 보존 — 오버라이드 없는 오버랩 문단은 기존 회피 위치·결과 유지 (스냅샷 회귀 방어)
2. 사용자 버그 재현 — 2단 big 런 + 중단 오버랩: 파트 분할이 per-line top 라인에서 발생 (균일 가정이면 한 라인 뒤에서 발생)
3. overflow 판정 per-line화 — 큰 글자 컬럼이 균일 가정보다 일찍 참 (DOM visible 판정과 동일 공식)
4. 혼합 라인 누적 top — base→big 전환 라인의 `getCharRect` top (하단 앵커 vertical offset 포함)
5. 하단 COVER + 전 visible 글자 오버랩 영역 밖 (렌더링 관점 최종)

**재현 환경 주의**: 문단은 프레임 children이 **단일 객체**일 때만 TextFrameEngine으로 생성되므로 (배열이면 FrameEngine 취급), 오버랩 프레임는 문단 프레임와 **document 형제 프레임**로 둔다. 기대값은 `getCharWidths` 실측 폭('가' 4mm→3.28mm, 6mm→4.92mm, 기본 widthRatio 1) 기반으로 계산한다 — 폭 공식(장평/letterSpacing)이 들어간 값이므로 `advanceWidth` 직접 계산으로 기대값을 만들면 오탐된다.

**실행**:
```bash
npx tsx scripts/verify-textWrap-inline-fontsize.mjs   # 22항목 ALL PASS
```

### `verify-image-displayrect-cache.mjs` — 이미지 displayRect 변화 시 오버랩 재계산 (엔진)

**목적**: 이미지 오버랩 판정은 프레임 rect가 아닌 **`displayRect`**(objectFit/none x/y/w/h 기반 실제 표시 영역)를 기준으로 수행하는데, `TextFrameEngine`의 `_layoutCache` 입력 해시가 displayRect를 포함하지 않으면 — objectFit 변경이나 `'none'` 모드 좌표 변경 시 프레임 rect는 불변이므로 해시가 동일 → stale 캐시 히트로 **회피가 재계산되지 않는다**. 재현: displayRect가 `{20,20,60,30}` → `{30,25,40,20}`으로 변해도 레이아웃이 재사용됨.

검증 항목 (4항목):
1. objectFit cover→contain 변경 후 재레이아웃 결과 변화
2. objectFit none + x/y/w/h 명시 변경 후 재레이아웃 결과 변화
3. none 모드 개별 x setter 변경 후 재레이아웃 결과 변화 (split 라인 변화 실측)
4. displayRect 변화 시 `_computeLayoutInputHash` 변화 (캐시 무효화 메커니즘 직접 확인)

**해시 키 단일 소스**: `_computeLayoutInputHash`와 `_computePrefixHash`가 동일한 오버랩 키(`_overlayHashKey`)를 공유한다 — prefix 캐시와 전체 캐시가 일관되게 무효화되어야 하므로.

**실행**:
```bash
npx tsx scripts/verify-image-displayrect-cache.mjs   # 4항목 ALL PASS
```

### `verify-image-edit-mode.mjs` — 이미지 편집 모드 전 동작 정합성 (브라우저)

**목적**: `ImageEditController` + `EditManager` 이미지 편집 API가 전 요구사항대로 동작하는지 — 이미지 편집 관련 모든 변경(모드 시스템, 시각 피드백, Tab 순회, selection 연동)의 회귀를 방어한다. 전용 검증 페이지(`examples/image-edit-verify.html`, 이미지 2개 + 텍스트 프레임 통제 환경)에서 **CDP 신뢰 이벤트**로 검증한다.

**검증 항목** (64항목, 12 시나리오):
1. **일반 모드 dblclick 진입 + 시각 피드백** — 이미지 dblclick → imageEditMode 진입, 부모 frame `outline: red` + `.type-label display: none` (텍스트 포커스와 동일 패턴), 이미지 자체 파란 outline 없음/커서 move
2. **ESC 종료** — 일반 모드 진입이면 완전 종료, 레이아웃 모드 진입이면 레이아웃 복귀. 종료 시 `text-focused` 제거 + `selected` 유지
3. **드래그** — objectFit cover→none 자동 전환 (전환 시 표시 영역 스냅샷 고정, 크기 점프 없음), x/y 갱신
4. **클램핑** — 부모 contentAbsRect 밖 드래그 시 `content - w/2` 상한으로 제한
5. **휠** — 1.1배 확대 + 원본 비율 유지 + `imageResize`/`imagePropertyChange` 이벤트
6. **드래그 중 ESC 취소** — 시작 위치 복원 + `imageMove(canceled=true)` + 모드 유지
7. **Tab/Shift+Tab** — 편집 가능 이미지 순회 (포커스 + 부모 frame 선택 이동)
8. **selection 이동 → 포커스 상실** — 다른 frame 클릭 시 `focusedImage` 해제, 단 이미지 편집 모드는 유지 (다른 이미지 클릭으로 재포커스)
9. **텍스트 편집과 상호 전환** — 텍스트 편집 중 이미지 dblclick → 텍스트 blur + 이미지 편집 전환
10. **데이터 정합성 (3소스 일치)** — 드래그+휼 후 `DOM getter === engine.extractData === printPostData.data === document.data`의 x/y/w/h/objectFit. dirty 가드(`DirtyPendingError`)는 `ensureCommitted()` 후 읽는 계약대로. print rect가 이미지 프레임 contentAbsRect 유지(크롭 컨텍스트)도 확인
11. **ESC 취소 복원값의 3소스 일치** — 취소 후 복원값이 DOM/extractData/printPostData 모두 동일
12. **오버랩 회피 갱신 (비-공허 A/B)** — 이미지가 단락을 덮으면 첫 라인이 다중 파트로 분할(회피 발생), 휼 축소+드래그로 치우면 단일 파트 회복 + 해제 영역에 print chars 복귀. **path 모드 시맨틱 주의**: 불투명 픽셀 윤곽만 회피하므로 "이미지 rect 내 char=0"은 frame 모드에만 성립하는 잘못된 기대치다 (실측: 첫 라인이 이미지 왼쪽 자유 영역 0~37.6mm + 내부 틈으로 파트 분할). 모드 무관 기준으로 **파트 분할 구조**를 검증한다.

**이 스크립트가 잡은 실제 버그들 (작성 과정)**:
- **가이드 컬럼 wheel 가로채기** — `x-layout-guide-column`이 `pointer-events: auto`여서 신뢰 wheel 히트 테스트가 이미지 대신 가이드를 잡음 → `pointer-events: none` 수정. 합성 이벤트 검증으로는 발견 불가 (target을 직접 지정하므로).
- **휠 폴백 비율 역방향** — `originalWidth` 미설정 이미지의 폴백 ratio가 `h/w`였는데 `nextHeight = nextWidth / ratio`에 넣어 역수가 두 번 적용 → height 폭주 (197.5mm 폭 이미지가 height 1100mm). `w/h`로 수정.
- **Playwright `mouse.wheel` 좌표 옵션 부재** — 시그니처는 `wheel(deltaX, deltaY)`이고 **현재 커서 위치**에서 굴러간다. `{x, y}` 전달은 무시되므로 반드시 `mouse.move()` 후 호출한다.
- **path 모드 회피 오탐 (검증기 작성 교훈)** — "이미지 rect 내 char=0" 기대는 frame 모드에만 성립. path 모드는 불투명 픽셀만 회피하므로 이미지 내부 투명 영역에 글자가 올 수 있다 (실측: 첫 라인이 0~37.6mm 자유 영역 + 내부 틈 2파트로 분할). 오버랩 검증은 모드 무관한 **파트 분할 구조** 기준으로 한다.
- **chars 좌표계 오탐** — `buildTextFramePrintPostData`의 char rect는 **문서 절대 mm**(`parentAbsRect.absLeft/absTop` 기준 산출). para rect를 한 번 더 더하면 2배 오프셋이 된다.

**실행**:
```bash
npx tsx scripts/verify-image-edit-mode.mjs   # 46항목 ALL PASS (서버 없으면 자동 스폰)
```

### `verify-textWrap-none.mjs` — textWrapMode 'none' 시맨틱 (엔진)

**목적**: `computeTextWrapSizeMm`는 이미지/문단 오버랩 판정이 모두 수렴하는 **단일 관문**인데, 여기에 `'none'` 분기가 없으면 `path`+RGBA가 아닌 모든 케이스가 frame 기하학 판정으로 낙하한다 — `'none'`(회피 없음) 설정이 **frame 처리**되는 버그. 재현: `textWrapMode: 'none'` 이미지가 라인과 겹쳐도 PART 반환.

수정: 관문에서 `'none'` → `{ direction: 'NONE', parts: [] }` 조기 반환. `FrameEngine.overlayElements`의 목록 제외와 독립적인 세이프티 넷 — 개별 setter 경로에서 목록 캐시가 stale해 `'none'` 요소가 `overlayEngines`에 남아 있어도 시맨틱이 유지된다.

검증 항목 (7항목): 순수 함수 'none'→NONE/'frame'→PART, `ImageEngine.computeTextWrap` 동일, end-to-end 라인 수 왕복(frame 41 → none 33 → frame 41).

**실행**:
```bash
npx tsx scripts/verify-textWrap-none.mjs   # 7항목 ALL PASS
```

### `verify-lockup-overlap.mjs` — lockup 내부 오버랩 회피 (엔진)

**목적**: lockup 멤버는 공유 z(R16)로 `renderZIndex`가 동률이므로 z-게이트만으로는 위/아래가 결정되지 않는다. `memberIds`(I4 == 형제 배열 순서) 기반 tie-break(F1~F3), I7′ 캐시 무효화, z-index 재정렬 무영향을 Node 엔진 레벨에서 검증한다. 회피 판정은 ① `FrameEngine.overlayElements` 목록 ② `TextFrameEngine` 라인 파트 분할 2단계로 단언한다.

**시나리오 (T-1~T-16, 53항목)**: 정/역방향 회피(F1/F2), 비멤버·타 lockup 동률 무회피(F3), `textWrapMode none` 게이트, 비lockup 문서의 strict `>` 동치(byte-identity 방어), I4 순서 정합, I7′ 캐시 스테일(all-equal-z create — `PageEngine.layout()` 재호출로 엔진 재사용 재현), create/disband 회피 보존(INV-A/B, z=0), 컨테이너 내부, 실제 `crossPage` span 내부(`DocumentEngine`+`adoptPageEngines`+`crossPageSpan=true`), 회전 위 멤버, z 재정렬(유닛 bring-to-front·내부 순서 불변·children 순서 불변), 컨테이너 부모 캐시 히트.

**작성 주의**:
- 텍스트 frame은 `children`이 **단일 객체**일 때만 `TextFrameEngine`으로 생성된다(배열이면 FrameEngine).
- 파트 분할 기대값은 라인 인덱스 산수가 아니라 "위 멤버 rect와 교차하는 라인의 다중 파트"로 쓴다(균일 라인 높이 가정 금지 — `TEXT_ENGINE.md § 5.4.1`).
- contour 모드는 불투명 픽셀만 회피하므로 엔진 검증은 **frame 모드**(`textWrapMode:'frame'`)로 고정한다.
- all-equal-z create의 캐시 스테일은 Node에서 `PageEngine.layout()` 재호출(엔진 재사용)로 재현된다 — 브라우저 이행 불필요.

**검출력**: tie-break 제거 시 20항목 FAIL, I7′(`lockupId` generation) 제거 시 T-8a FAIL.

**실행**:
```bash
npx tsx scripts/verify-lockup-overlap.mjs   # 53항목 ALL PASS
```

### `verify-threading.mjs` — 텍스트 스레딩 엔진 전 파이프라인 (엔진)

**목적**: `PageData.stories`(스레드 = story 콘텐츠 단일 소스 + 프레임 순차 feed-forward)가 전 소비 경로에서 정확히 동작하는지. 스레딩이 없는 문서와의 byte-identical 회귀를 최우선으로 방어한다.

**핵심 설계 교훈 — 지오메트리 행렬**: B1(이중 스킵)·B5(소진 조합)는 단일 시나리오를 우회 통과했다 — 프레임 용량이 잔여보다 작으면 이중 스킵이 배치를 소진시키지 않아 `visibleChars>0` 어설션이 통과한다. 스레딩은 **지오메트리 변수**(컬럼 수·높이·프레임 수·story 길이)가 결함을 은폐할 수 있는 도메인이므로 [11]은 81조합 행렬(columns×height×textFrames×story)에 공통 어설션 5종을 일괄 적용한다. 이 행렬이 실제로 발견한 결함: 소진 경로의 잔여 중간 프레임까지 `threadTail: true`로 마킹되어 tail이 다중 생성되는 것([8b]의 f=3 단일 시나리오는 이를 우회했다).

검증 항목 (165항목, 19그룹):
1. 비-스레드 회귀 — stories 없는 문단 tail 없음/isThreadtextFrame false
2. 단일 프레임 기준선 — 스레드 없는 배치와 byte-identical + overset tail (**P2 컷의 제외 대상 — tail 프레임은 레거시 카운트 유지**)
3. 2프레임 feed-forward — head tail이 next contentFrom으로 정확 전달
4. 콘텐츠 무결성 — 배치 중복 없음 + tail 체인 오프셋 정합
5. 런 슬라이싱 — 볼드 런 경계 보존(런 중간 분할 허용)
6. pull-back — story 축소 시 이후 프레임 자동 비워짐
7. extractData round-trip — head만 content 보유, 후속 프레임 생략, stories 보존
8. overset + threadTail — 마지막 프레임 잔여 tail, 중간 프레임은 소비 표시(테두리 비대상)
8b. threadTail 마킹 — 3프레임 체인의 tail 정확히 1개 + 소진 지점 contentFrom
8c. 타이핑 전파 — `relayoutThreads(sources)` 엔진 story writeback + 체인 재배치 + seam 정합(f2 첫 배치 글자 === story[tail]) + 미소속 id story 불변
9. StoryEngine.validate — 중복 프레임/빈 스레드 필터 + **원본 identity 보존**(중복 제거 시에만 복사)
10. sliceInlineContent 엣지
11. **지오메트리 행렬** — 81조합 × 5어설션(seam 오프셋·seam 문자·단조성·커버·tail 유일성) + **이중 스킵 검출력 증명**(결함 변형에서 어설션이 FAIL함을 확인 — 어설션 자체의 검출력 증명)
12. **childrenData 삼분 계약** — undefined 주입 보존/`[]` 주입 소거/제외 재주입 선택 소거 + 잔여 엔진 identity 보존
13. **writeback 방어** — 중복 소속 프레임 first-claim-wins: 첫 thread만 갱신, 둘째 thread story 보존, 둘째 thread 프레임은 자기 story 배치 유지
14. **printPostData 패리티** — print 첫 글자 === story[contentFrom](seam print 판)/chars 전부 contentAbsRect 내부(mm)/스토리 문자 동일성(strip 규칙 포함 기대 스트림)/getCharRect === print rect(좌표 일치)/R8 로컬 오프셋 0 = story[contentFrom]
15. **스레드 단위 변경 감지 (P1-6) + R-T2 same-ref 게이트** — 변경 없는 재호출은 `skipped: true`로 프레임 `layoutText`를 통째로 스킵(래핑 카운터 0회 실측)/story 편집(참조 변경)·캐시 무효화(`hasLayoutCache` 소실)는 재배치/재배치 후 시그니처 수렴. 스킵 판정은 **참조 동등성**(story 참조 + contentFrom 연쇄 + hasLayoutCache) — 해시 직렬화 비용 0. **R-T2 게이트**: 캐시 히트 layoutText 재진입에서 동일 참조(textContent + effective 스타일)면 inlineStyles 재매핑 생략(재매핑 호출 카운터 0회 실측 — DOM flush가 비-소스 프레임 render()로 재진입하는 경로의 O(placed) 제거)/해시 무영향 스타일 변경(굵기)은 참조만 바뀌어 재매핑 강제 + inlineStyles 최신화 (호출 1회 실측). **배치 조회(P2-2)**: 체인 배치·DOM 동기화가 `findEnginesByIds`(트리 1회 순회)로 전 프레임 엔진을 수집 — 프레임별 재귀 검색(F×트리) 제거
16. **relayoutThreads 사이클 (P1-7)** — 첫 배치 후 연속 재호출 모두 스킵 + 배치 상태 byte 불변 (DOM render() 진입의 재실행은 제거 — unsynced 판정이 초기 로드를 방어)
17. **프레임 경계 금칙 교정 (P2-9/10)** — 위반 유도 스토리(story[tail] = 전각 닫기 부호 `」`)에서 A/B: 교정 OFF는 f2 행두금칙 위반 잔존, 교정 ON은 해소 + seam 정합(head tail === f2 contentFrom). 이동은 밀어내기(prev 마지막 일반 글자와 닫기 부호를 함께 내보냄 — 라인 경계 `_applyLineBreakRules`와 동일 시맨틱). **경계 코퍼스**: prev 마지막 글자 자체가 금칙인 경우(양쪽 행두금지 `.`+`」`, `」`+`」`, `.」`+`」`), 열기 부호 run `(((`, trailing space, 블록 개행(`(\n`, `.\n`+`」`) — 판정은 이동량이 아니라 **새 경계의 상태**(prev 가시 행말 / next 가시 행두) + seam 정합. 워드 가드: prev 마지막이 워드 글자면 위반 잔존 허용(워드 무결성 > 금칙)
18. **테이블 셀 프레임 × 행 삭제 (P2-11)** — 셀 내 2프레임 스레드 체인 배치/행 삭제(라벨 시프트) 후 잔여 프레임 엔진 identity 보존 + stories 데이터로 체인 재배치 + story 배치 지속

**print 스트림 비교 주의 (오탐 방지)**: print chars는 라인 경계 공백(strip 규칙)과 탭이 제외된다 — raw story 슬라이스와 직접 비교하면 오탐이다. `printWalk` 측정 유틸이 print와 동일한 워크(overflow 게이팅 + stripRange + 탭 스킵 + source offset 누적)로 기대 스트림을 산출한다. 또한 **justify 정렬은 charOffsets 차분 ≠ swidth가 기하학적으로 정상**(분산 gap)이므로 getCharRect↔print 폭 비교는 left 정렬 문서로 수행하고, 파트 마지막 글자는 getCharRect가 커서 시맨틱(파트 잔여 폭)을 주는 사전 존재 동작이므로 폭 비교에서 제외한다.

**실행**:
```bash
npx tsx scripts/verify-threading.mjs   # 165항목 ALL PASS
```

### `verify-thread-blank-lines.mjs` — 스레딩 프레임 경계 × 엔터만 있는 라인 (엔진)

**목적**: 앞 프레임 tail이 엔터만 있는 라인의 시작 오프셋에 도달했을 때 뒷 프레임이 그 빈 라인들을 배치하는지 검증한다. 과거 `_plainOffsetToContentsPos`는 길이 0 블록을 통과할 수 없어 빈 라인들을 건너뛰고 다음 텍스트 블록을 음수 `charIdx`로 반환했다 — 현재 소스에서는 글자 폭 조회(`codePointAt`) 예외, 번들/예외 흡수 경로에서는 "뒷 프레임의 선행 엔터 라인 무시"로 나타났다.

**핵심 계약**: plain 오프셋은 "이미 소비한 글자 수"이고 매핑 결과는 "재개할 첫 라인"이다. 내용 라인의 구분자(`S+L`)는 그 라인 소유이므로 다음 라인 시작으로 귀속되고, 길이 0 라인의 구분자 위치(`S`)는 그 빈 라인 자신이 소유한다. 반환 `charIdx >= 0`이 불변식이다.

검증 항목 (24항목, 9그룹):
1. tail 오프셋 — 첫 엔터 라인 시작(`\n` 위치) + head의 빈 라인 표시
2. 뒷 프레임 — 선행 빈 라인 보존, 텍스트 위치(3번째 빈 라인 뒤), `endOfBlock`
3. 체인 무중복 — 프레임별 라인 스트림 합성 === story 글자
4. 연속 엔터 라인 다수 — 경계 분할 후 빈 라인 수 보존
5. story 선두 엔터 라인 — 경계에서 보존
6. 라인 구분자 위치 재개 — 다음 라인(빈 라인)부터
7. story 끝 엔터 라인(trailing `\n`) — 뒷 프레임 보존 + tail 없음
8. 전 오프셋 재개 — 예외/음수 charIdx/undefined 글자 부재
9. prefix 캐시 재개점 — 빈 라인 시작 블록에서 재개한 배치 === 전체 재배치

**실행**:
```bash
npx tsx scripts/verify-thread-blank-lines.mjs   # 24항목 ALL PASS
```

### `verify-story-reference-refresh.mjs` — 스킵 프레임 참조 신선화 전제 실증 (엔진)

**목적**: `TextFrameEngine.refreshStoryReference` + `StoryEngine` step-1 참조 신선화(감사 A-6, 5단계 W1)의 전제를 실증한다. 범위-증명 스킵이 프레임에 남기던 **구 story 참조**(편집 소싱 시 하류 롤백 — f2bbe8b)를 상태에서 제거하는 수정의 착수/폴백 판정을 이 스크립트가 소유한다.

검증 항목 (30항목, 5그룹):
1. **폴백 판정 지점** — 참조 신선화 후 `relayoutThreads` 재호출이 시그니처 재수렴 → 스킵(skipped: true)으로 수렴한다. 스킵 판정(`_threadInputUnchanged`)은 참조 비교를 소비하므로, 이 항목이 FAIL하면 W1은 폴백(3종 봉합의 계약화)으로 전환해야 한다.
2. **캐시·dirty 불변** — 신선화 후 `hasLayoutCache` 유지(스킵 판정 전제) + `hasPendingChanges` false 불변(setter와 달리 `_dirty`를 세우지 않음) + 배치 상태 byte 보존.
3. **해시 무영향 참조 교체** — 동일 직렬화 새 참조는 `_layoutCache` 히트 유지(재래핑 0회 — `_layoutColumnsPass` 카운터 실측), 내용 변경 참조는 재래핑(해시 미스 자가 치유). R-T2 same-ref 게이트가 재매핑 소유.
4. **시스템 소멸** — 4프레임 체인에서 하류 편집 패스 후 (i) 전 프레임이 현재 story 참조 소유 (ii) stale 집합 소멸 (iii) 다음 재호출 전체 스킵 (iv) 스킵 프레임 편집 소싱 시 신 story 기록 + 하류 편집 보존(f2bbe8b 회귀 방어).
5. **직접 유도 메모** — `_plainTextCache`/`_styleRuns`는 참조 키 없는 메모라 신선화가 무효화해야 한다(무효화 누락 시 `_boundaryCorrection`의 `plainText[contentFrom]` 금칙 오판정 + textarea/runMap 구 plain 공급). 신 참조에서 재산출됨을 실증.

**측정 주의 — 캐시 히트 판정 위치**: 캐시 히트 조기 반환은 `_layoutTextIntoColumns` 내부에 있으므로 그 함수의 진입 카운터로는 히트/미스를 구분할 수 없다. 실제 재래핑 작업(`_layoutColumnsPass`)을 카운트해야 한다 (첫 시도의 측정 오류 교훈).

**실행**:
```bash
npx tsx scripts/verify-story-reference-refresh.mjs   # 30항목 ALL PASS
```

### `verify-chain-split.mjs` — 자동 체인 분할 (옵션 B, 엔진)

**목적**: `collectAutoThreadChains`(src/engine/auto-thread-splitter.ts) + `DocumentEngine._ensureAutoThreads()`의 정합성. 호스트가 `stories`를 명시하지 않은 문서에서 `group-article` 프레임 감지로 기사별 체인을 자동 조립하는 기능의 전 계약을 검증한다. 상세 계약은 `docs/TEXT_ENGINE.md` §28.6 (구 PAGE_STRUCTURE_PERF_AUDIT.md §6.7.5-a — 흡수 통합).

검증 항목 (33항목, 8그룹):
1. **N체인 생성** — group-article N개 → 기사별 N체인, contentUid 그룹핑([p1,p1b] 결합), story 무발명(`content: undefined` → head `textContent` 폴백)
2. **체인 스코프 타이핑** — 기사 A head 편집 소싱 시 기사 B 체인 `skipped: true`(재배치 0) + A만 재배치
3. **페이지 경계 그룹핑** — 동일 contentUid가 2페이지 body에 걸쳐도 1체인 + feed-forward(contentFrom === head tail) + threadTail 마지막 프레임만
4. **정책 OFF** — 명시적 stories 존재 시 자동 분할 미발동 + 명시적 체인 배치 === 자동 분할 배치 (전 프레임 byte-identical)
5. **기존 동작 보존** — group-article 없는 문서는 stories undefined 유지, 비-스레드 배치
6. **보수 게이트** — 1프레임 기사/전 프레임 빈 기사/독립 콘텐츠 body 제외/재호출 멱등(stories 참조 동일 — writeback identity)/writeback이 materialize 객체에 story 기록
7. **contentUid 폴백** — contentUid 없으면 group-article 프레임 id가 그룹핑 키
8. **print 패리티** — 자동 체인 printPostData === 명시적 체인 printPostData (글자·좌표 1e-9)

**작성 교훈**: 프레임 `children`에 단일 FrameData 객체는 콘텐츠(문단/이미지)로 해석되고 중첩 프레임는 **배열**이어야 한다 — fixture 오류로 group-article이 자식을 잃는 사례. 픽스처는 반드시 `children: [FrameData, ...]` 배열 구조로.

**실행**:
```bash
npx tsx scripts/verify-chain-split.mjs   # 33항목 ALL PASS
```

### `verify-threading-browser.mjs` — 스레딩 화면 진실 (브라우저)

**목적**: 엔진 검증(verify-threading.mjs)이 증명하지 못하는 "화면 진실"을 검증한다. B3(엔진 트리/DOM model 이원화)·B6(타이핑 미전파·허위 테두리)는 **엔진 게터가 올바른데 DOM span이 0개인 상태**로 발생했다 — 3계층(엔진 게터 → 섀도우 DOM span → :host boxShadow)을 모두 측정해야 "보인다"가 증명된다. `examples/threading.html`(3 스레드 × 프레임 체인)에서 Playwright로 검증한다.

검증 항목 (35항목, 9 시나리오):
1. **초기 로드** — 전 스레드 프레임 `isThreadtextFrame` + 컬럼 수 일치(엔진↔DOM) + span 글자 수 === 엔진 visibleChars 근사(strip 편차 허용) + 배치 대상 프레임 span 존재(소진 프레임의 빈 렌더는 정상)
2. **타이핑 전파** — head `execCommand('insertText')` → story 갱신 + seam 문자 일치(f2 DOM 첫 글자 === story[f2.contentFrom]) + 체인 일치(f2.from === head tail) + 소스 프레임 편집 파이프라인 렌더 유지. **주의**: tail이 이동하지 않으면 f2 헤드가 불변인 것이 기하학적으로 정상(라인 충전률 불변 시 tail 불변) — 전파 판정은 story 성장+seam+체인의 3각 구조로 한다 (기대값 직관 오탐 방지)
3. **테두리 분기** — 중간 프레임 boxShadow에 빨간 없음 / overset 유도 후 tail만 `rgb(255,0,0)`. **주의**: overset 유도는 `doc.data` setter 경로로 — `engine.data` 직접 주입은 `doc.layout()`의 `_layoutStructure`가 DOM 캐시(`_threads`)로 되돌리므로 스레딩 story 갱신 경로가 아니다
4. **round-trip** — `ensureCommitted` → `engine.extractData` 직렬화 → `doc.data` 재주입 → stories 보존 + 프레임 체인 동등(contentFrom·visibleChars) + 배치 대상 프레임 span 존재

**측정 유틸 모듈화** (`plainOf`/`domTextOf`/`readFrameShadow`/`frameOf`/`threadtextFrameIds`): 측정 코드 자체의 버그(속성명 혼동, 배열 인덱싱)가 seam 판정을 오측한 실패 모드를 종지한다 — 전 시나리오가 동일 함수를 재사용한다.

**이 스크립트가 잡은 실제 버그 (작성 과정)**:
- **문서 요소 id 덮어쓰기** — `LayoutPageElement.data` setter가 id 없는 문서 데이터에 `genUUID()`를 자동 생성해 `this.id`를 덮어써, HTML 마크업이 부여한 `id="doc"`이 난수로 바뀌고 `document.getElementById('doc')`가 null을 반환했다. 수정: 문서 요소 자신의 id는 자동 생성하지 않는다(자식 프레임/문단은 reconcile 키로 쓰이므로 유지).

**dev server 방어**: `verify-multicolumn.mjs`와 동일한 2중 방어 — probe가 HTML title(`Threading Demo — 텍스트 스레딩`)까지 검증하고, 정상 서버가 없으면 자체 스폰(포트 5202) 후 종료 시 정리한다.

**검증 항목 확장 (P1-8/P2-12/Phase 3)**: 브라우저 검증은 28항목으로 확장되었다 (아래 5~9):
5. **타이핑 스트레스 (P1-8)** — 연속 10키 타이핑으로 (a) 마이크로태스크 통합 동작 (b) flush 후 체인 dirty 전부 소진(`hasPendingChanges` 전부 false — 재진입 원천 제거) (c) 스트레스 후 seam 정합. `_flushThreadRelayout`은 `_threadRelayoutFlushing` 플래그로 재진입을 차단하고 flush 종료 시 dirty 잔존을 console.error로 assert한다
6. **IME 조합 × flush (P2-12)** — Chromium 이벤트 모방(compositionstart → update → end)으로 (a) 조합 중 세션 `isComposing` 유지(flush가 조합 상태를 훼손하지 않음 — `isComposing` 게이트 불필요를 실측으로 확인) (b) 커밋('한')의 story 반영 (c) 커밋 후 체인 seam 정합
7. **키보드 프레임 경계 이동 (Phase 3 — story 절대 좌표계)** — 스레드 프레임의 편집 커서는 story 절대 오프셋(mapper 통일)이다: (a) ArrowRight@head 끝 → f2 포커스 이관 + 커서 유지 (b) ArrowLeft@f2 시작(경계점) → head 이관 (경계점은 이동 방향이 소유 결정) (c) Backspace@f2 시작 → head 마지막 visible 글자 삭제 + head 이관 (d) 클릭 매핑 → 절대 오프셋(f2 첫 span = contentFrom)
8. **f2 클릭(CDP) 진입 → 실제 타이핑 — 컨트롤러 직접 파싱 경로** — `_getSourceOffsetFromEvent`가 span dataset(프레임 로컬)을 직접 파싱한다: 절대 변환이 없으면 f2 클릭이 로컬 오프셋을 커서로 주고, 타이핑이 head 영역에 삽입돼 **"커서만 이동하고 글자가 안 써지는"** 회귀가 난다 (실측 재현). 합성 dispatchEvent로는 span 히트가 재현되지 않으므로 독립 페이지 로드에서 CDP 마우스·키보드로 검증한다: (a) f2 span 클릭 → f2 편집 포커스 (b) 클릭 커서가 절대 오프셋 (c) 실제 타이핑 → f2 화면 렌더 + 포커스 유지
9. **f2 연속 타이핑 — prefix 캐시 좌표계 (비-헤드 프레임)** — `_buildPrefixCache`가 절대 캐럿과 로컬 컬럼 글자수를 비교하면 전 컬럼이 prefix로 분류돼 재배치가 0회가 된다 — **두 번째 키스트로크부터 새 글자가 화면에 안 쓰지는 회귀** (영문: 커서만 이동 / 한글: 조합 span이 커밋 순간 사라지는 플리커 = "원본으로 돌아갔다가"). (a) 영문 5자 연속 타이핑 → "abcde" 전부 렌더 (b) 한글 2단어 연속 조합 → 커밋 전부 렌더

**검증 항목 확장 (범위-증명 편집 안전장치 + 엔터 커서 + 경계 금칙 중복/정렬)**: 브라우저 검증은 56항목으로 확장되었다 (아래 10~14):
10. **스킵 프레임 편집 소싱 안전장치 (범위-증명 §4.6)** — 스트레스 타이핑으로
    스킵 프레임을 만든 뒤 (a) `focusTextFrame` 재포커스가 `ensureThreadtextFramesFresh`
    가드를 발화(조건부 가드의 재포커스 누락 방어) (b) 신선화 후 focused 문단
    flush로 textarea/runMap이 신 모델 동기 (c) IME 커밋('한')이 story에 정확히
    반영 (구 story 리버트 회귀 방어) (d) 경계 backspace가 head 마지막 글자 삭제
11. **역방향 편집 — 상류 재편집 후 하류 편집 보존** — 1→2→3페이지 순편집(Q/W/E) 후
    2페이지 재편집(R) 시 3페이지 편집(E)이 살아있어야 한다. StoryEngine 범위-증명
    스킵이 상류 프레임을 스킵해 구 story 참조를 남기면, 그 프레임이 **클릭 경로**
    (`controller.focus` = textarea focus → `_requestFocus`)의 편집 소스가 될 때
    writeback이 구 story로 `stories[].content`를 덮어써 하류 편집이 롤백되었다
    (사용자 보고: 가상화 데모에서 3→2 페이지 역순 편집 시 앞 페이지 편집 소실).
    신선화 가드가 `focusTextFrame`에서 `_requestFocus` 단일 관문으로 이동되어
    모든 포커스 진입 경로가 방어된다. 검증: story 4문자(Q/W/E/R) 전부 보존 +
    하류 프레임 엔진·DOM 3계층 편집 보존 + 엔터 직후 커서 offset+1 계약.
12. **엔터 후 개행 뒤 텍스트 클릭 매핑 — 0높이 공백 span 라인 경계 함정** —
    Enter로 쪼개진 다음 블록의 leading space span은 height=0으로 라인 top
    경계에만 걸려 rect 중심이 라인 경계와 일치한다. 라인 div 중심 거리 탐색은
    이전/현재 라인이 동률(dist 동일)이 되어 **위 라인을 반환** → 개행 뒤
    텍스트 클릭이 한 라인 앞 오프셋으로 매핑되어 커서가 실제보다 +1 어긋났다
    (사용자 보고: 2번째 스레드 프레임부터 엔터 후 커서 +1 불일치).
    `getCharOffsetFromPoint`가 라인 div rect 포함 판정([top, top+height)
    내부)을 중심 거리보다 우선하도록 수정. 검증: 라인1 첫 span 클릭 매핑 =
    소속 오프셋 + 엔터 후 커서 개행 다음 위치 유지 + 커서가 개행 뒤 라인에 그려짐.
13. **엔터 후 커서 +1 불일치 — 절대 위치 기준 (라인 레인지 \n 소비 시프트)** —
    [12]의 클릭 교정은 근본이 아니었다: 엔진 `_cursorLineWalk`와 렌더
    `renderText`의 `\n` 소비 판정이 **프레임 로컬 오프셋을 story 절대 plain
    인덱스에 그대로 사용**해, contentFrom > 0인 2번째 프레임부터 프레임 내부
    `\n`(엔터)이 소비되지 않고 이후 라인 레인지와 span key가 -1 시프트됐다.
    시프트가 렌더/엔진 양측에 **자기일관적**이라 span key 상대 비교([11]류,
    기대값 = spanKey + contentFrom)는 이 결함을 잡지 못한다 — [13]은 기대값을
    **story 문자에서 직접** 산출한다: 라인1 첫 span 절대 오프셋의 story 문자,
    커서 placement 참조 문자, 클릭 매핑 절대 오프셋. 수정: 판정 인덱싱에
    `+contentFrom` (결과값은 로컬 공간 유지 — 비-스레드 문단은 항등, 스냅샷
    byte-identical). 체인 배치(contentFrom)는 파트 합산 기반이라 무영향 —
    "배치는 맞는데 커서만 +1"인 증상과 일치. 엔진 정합은 `verify-threading.mjs` [19].
14. **경계 금칙 교정 × render-path 재배치 — 경계 글자 중복 없음 (사용자 보고)** —
    앞 스레드 프레임 마지막 글자가 `(`(행말금지)인데 그 글자가 앞 프레임에 남고
    다음 프레임 첫 글자도 `(`로 시작해 같은 글자가 두 번 표시됐다. 원인: 경계
    교정 clamp가 소모되는데 배치 캐시 키가 clamp를 포함해, `text-frame.render()`가
    호출하는 `engine.layoutText()`가 무clamp 해시로 캐시 미스 → 교정 전 배치로
    회귀. 검증: 교정 OFF로 자연 경계를 유도한 story를 주입한 뒤(force relayout)
    교정 ON 배치 + render 후 **섀도우 span**에서 (a) 앞 프레임 마지막 가시 글자
    ≠ `(` (b) 다음 프레임 첫 가시 글자 = `(` (c) `f1.tail === f2.contentFrom`
    (d) 반복 render 후에도 중복 없음. 추가로 주입 story를 다중 문단(200자마다 개행)으로
    만들어 clamp가 문단 중간에 걸리는 조건에서 **clamp 줄 justify**(마지막-줄 오마킹
    방어)를 엔진 `lastVisibleLine`의 `charOffsets`가 파트 폭을 채우는지로 검증한다
    (endOfBlock/endOfText false + clampTruncated). 수정 전 3항목 FAIL(양쪽 `(`) +
    justify FAIL, 수정 후 ALL PASS.

**실행**:
```bash
npx tsx scripts/verify-threading-browser.mjs   # 56항목 ALL PASS (서버 없으면 자동 기동)
```

### `verify-print-image-textWrap.mjs` — 이미지/오버랩 수정의 print 반영 (엔진)

**목적**: 화면(엔진 `displayRect`/`columnContents`)과 인쇄(`printPostData`)가 동일한 좌표를 유지하는지 — 엔진-우선 원칙의 최종 목적을 이미지/오버랩 경로에서 검증한다. 기존 print 검증(`verify-right-indent-tab*.mjs`)은 문단 텍스트 좌표만 커버했고, 이미지 displayRect(objectFit/none 좌표)와 오버랩 회피의 print 반영은 검증 공백이었다.

검증 항목 (18항목):
1. **모드별 print 좌표 === displayRect** — cover/contain/fill/none(명시 좌표, w/h 생략 원본 폴백)의 print `data.x/y/w/h`가 objectFit 계산 결과와 일치 (print는 `buildPrintPostData`가 `displayRect`에서 산출하므로 모드 시맨틱이 그대로 반영되어야 함)
2. **objectFit 변경 → print 갱신** — 개별 data setter 경로에서 print 좌표가 stale하지 않고 갱신
3. **textWrapMode 'none' → print chars 관통 반영** — frame(회피)는 이미지 rect 내부 char ≈ 0, none(관통)은 이미지 rect 내부에 char 존재 (회피 결과가 print chars에 그대로 반영되는지)
4. **print rect === 이미지 프레임 contentAbsRect**

**실행**:
```bash
npx tsx scripts/verify-print-image-textWrap.mjs   # 18항목 ALL PASS
```

### `verify-obfuscated.mjs` — 난독화 빌드 무결성

**목적**: `npm run build:obfuscate` 결과 IIFE 번들이 (1) 문법 오류 없이 실행되고 (2) `LayoutElement` 전역이 노출되며 (3) 핵심 프로퍼티가 존재하는지. Custom Elements/canvas는 헤드리스가 필요하므로 **로딩 단계만** 검증 — 렌더링은 실제 앱으로 확인.

**실행**:
```bash
npm run build:obfuscate && npx tsx scripts/verify-obfuscated.mjs
```

### `verify-alt-drag-clone.mjs` — Alt+드래그 복제 정체성 (엔진 + 브라우저)

**목적**: Alt+드래그 프레임 복제가 원본과 **중복 id**를 만들지 않는지 검증한다. 복제 입력 `target.data`(`FrameEngine.extractData`)의 `children`에는 자손 엔진 id가 실려 있으므로, 루트 id만 교체하는 구현은 중첩 frame·text-frame·image·table(tr/td/셀 내부 프레임·문단) id를 그대로 재사용한다. DOM `id`·엔진 트리 조회·`data` setter의 ID 키 reconcile이 모두 id를 키로 쓰므로 중복은 복제본을 원본으로 해석시키고 같은 부모 reconcile에서 자식 병합·소실을 만든다.

**검증 항목** (35항목):
1. **데이터 계층** — `cloneFrameDataWithNewIds`가 노드 수를 보존하며 **모든** 노드 id를 새로 발급(원본과 교집합 0, 복제본 내 유일). 테이블 행/셀/셀 프레임/문단 포함. id 제외 deep-equal 보존, `contentUid` 등 콘텐츠 메타데이터 보존, 원본 불변, 자식 참조 비공유, 단일 `text-frame` 자식 경로.
2. **기준선** — 초기 `document.data` id 유일, data ↔ DOM 자식 일치.
3. **중첩 frame 실제 Alt+드래그** — 복제본 1개 생성, 전 문서 id 유일, 복제 서브트리 id가 원본과 비충돌, 문단 내용 보존, 새 DOM id로 조회 가능.
4. **flush-then-read 라운드트립** — `ensureCommitted()` + `flushRender()`(앱 `readPageDataFlushed` 계약) 후 `doc.data = doc.data` → render. 프레임 수 보존, id 유일, 복제본 생존(data ↔ DOM 일치) — ID 키 reconcile 병합 방어.
5. **테이블 프레임** — table/tr/td/셀 프레임/문단 id 전부 재발급, 셀 내용 보존.
6. **다중 선택** — 선택된 2프레임이 모두 복제되고 각 서브트리 id가 원본과 비충돌. 런타임 에러 0.

**검출력 실증**: `_cloneFrameForAltDrag`를 루트 `id: genUUID()`만 교체하던 구 구현으로 되돌리면 [3]/[4]/[5]/[6]의 중복 id 관련 8항목이 FAIL한다(복제본 서브트리 overlap: `dup-nested-child`, `dup-nested-para`, 테이블 9개 id 등).

**실행**:
```bash
npx tsx scripts/verify-alt-drag-clone.mjs   # 35항목 ALL PASS (서버 없으면 자동 스폰 — 포트 5207)
```

---

## 빌드 도구

### `obfuscate.mjs` — IIFE 번들 난독화

`npm run build:obfuscate`에서 호출됨. 직접 실행하지 않는다.

---

## 워크플로 (다른 세션에서의 활용법)

### 성능 최적화를 할 때

```text
1. npx tsx scripts/benchmark-browser.mjs        # 현재 상태 기록 (개선 전 기준선)
2. npx tsx scripts/benchmark-typing.mjs         # 병목이 엔진인지 확인
3. (엔진이면) npx tsx scripts/benchmark-hotloop.mjs  # 엔진 내부 어느 연산인지
4. 수정 구현
5. npx tsx scripts/snapshot-layout.mjs > after  # 엔진 출력 byte 동일 확인
6. npx tsx scripts/verify-dom-diff.mjs          # DOM 정합성
7. npx tsx scripts/benchmark-browser.mjs       # 개선 측정 — 전 단계 대비 수치로
```

### 렌더링/편집 버그를 수정할 때

```text
1. 재현 스크립트를 임시로 작성해 버그를 수치/DOM 상태로 capture
2. 수정 구현
3. 관련 verify 스크립트에 **재현 시나리오를 정식 추가** (임시 스크립트는 삭제)
   - 엔진 데이터 문제   → snapshot 시나리오 추가
   - DOM 렌더 문제      → verify-dom-diff 시나리오 추가
   - IME/조합 문제      → verify-ime 시나리오 추가
   - 멀티컬럼 문제      → verify-multicolumn 시나리오 추가
4. 전체 verify + snapshot + benchmark 회귀 확인
```

### 커밋 메시지에 포함할 근거 (기존 커밋 관례)

커밋 메시지에 **실측 수치**를 포함한다 (이전/후 비교 + 어떤 검증을 통과했는지):
```
perf: ... (실측: X ms → Y ms, verify-dom-diff ALL PASS, 스냅샷 byte 동일)
fix: ... (재현: 수정 전 A → 수정 후 B, verify-multicolumn ALL PASS)
```

### 과거 최적화 기록 (참고 기준선)

| 커밋 | 내용 | 결과 |
|---|---|---|
| `7e76d8c` | skeleton 캐시 키 분리 + 1-pass 파싱 | 엔진 1차 |
| `a0baa7f` | 핫 루프 최적화 (클로저 제거, 캐시 키 인라인) | 57% 개선 |
| `d149f52` | 글자 폭 2단 캐시 (문자열 키 제거) | 누적 88% (2000자 0.31ms/키) |
| `6d1890a` | span 델타 적용 + postRender 조건부 지연 | 인라인 스타일 p95 35.9→12.7ms |
| `9a0d2b0` | 정렬 변경 증분 렌더 (센티넬 보존) | 정렬 p95 31.6→12.4ms |
| `7701813` | 라인 수 변화 diff 허용 | fontSize p95 32.5→21.5ms |
| `53c8557` | 한글 IME 조합 최적화 (조합 중 렌더 지연 + optimistic span) | 조합 음절 29→8.2ms, render 80→10회 — **2026-09에 optimistic 경로 제거로 대체** (라인 밖 밀어남 결함, 음절당 2회 렌더는 이중 예약 문제였음 — 현재 rAF 프레임당 1회로 동일 예산 달성) |
| `37e32b7` | prefix 캐시 `\n` 누락 수정 | 2·3단 타이핑 글자 당겨옴 버그 |
| `c11850c` | trailing `\n` 빈 블록 보존 | 문단 끝 엔터 커서 폴백 버그 |
| `2fad972` | `_columnLeftOffsets` gap 누락 수정 | 3단 오버랩 오른쪽 치우침 버그 |
