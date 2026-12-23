# FRAME_HISTORY — 프레임 회전·다중 면 걸침 구현 이력 (압축 부록)

> **문서 성격**: 본 파일은 2026-11-11 문서 통합 작업에서 구 독립 설계 문서 3종(`CROSS_PAGE_FRAME.md` ·
> `FRAME_ROTATION.md` · `FRAME_ROTATION_EDIT_V2.md`)의 **현재 계약 본문**을 기능 영역 문서로 흡수한 뒤,
> 그 **이력(요구 배경·실패 분석·결함 보완 기록·리뷰)**만을 종합·압축해 보존한 부록이다.
> **현재 계약을 찾는다면**: 회전 엔진 — `ENGINE.md` § 13 · 걸침 엔진 — `ENGINE.md` § 14 ·
> 회전 편집 — `EDITING_LAYOUT.md` § 9.1 · 걸침 편집 — `EDITING_LAYOUT.md` § 13 · insert 드래그 —
> `EDITING_INSERT.md` § 8.6 · 데이터 모델/print 계약 — `API.md` · 성능 예산 — `PERFORMANCE.md` § 13.
> 본 파일은 근거(why)·재발 방지 기록이며, 규칙의 권위는 위 통합본이 갖는다.

---

## 1. 다중 면 걸침 프레임 (crossPageSpan) 이력

### 1.1 승계 배경 — 두 번의 실패와 방어 설계 (rev 3 → rev 7)

- **1차 실패**: v2(복합 단)/v3(투영) 이원화 모델 → "될 때도 있고 안 될 때도" → 전면 롤백. 교훈: 투영 요소·히트 라우팅
  금지(Option C), 프리뷰-커밋 단일 계산 경로(C-5).
- **2차 실패**: rev 3 설계 기반 P1~P9 구현(Option C) → 사용자 실사용 6증상 → 전면 롤백(커밋 `08ada8b`~`cb65a18` revert).
  증상 → 근본 원인(실측) → 봉쇄 계약:

| # | 증상 | 근본 원인 | 봉쇄 |
|---|---|---|---|
| 1 | 드로잉 시 스냅 붕괴 | 프리뷰와 커밋이 다른 좌표·다른 규칙 | C-5 WYSIWYP |
| 2 | 그린 크기 ≠ 드래그 크기 | 드래그 폭 무시·소유 면 풀폭 강제·상방향 무정규화·1단 점프 | C-1 정규화 1회 + C-5 |
| 3 | 드래그 이동 붕괴 | "절반 높이" 휴리스틱 행 판정 | mm 정확 판정(C-1) |
| 4 | 텍스트 안 채워짐 | parentWidth 3소스 분열 + 3경로 주입 동기 | C-2 콘텐츠 무지 + 단일 주입 |
| 5 | 걸친 면 오버랩 결함 | presence-gate 클린업 skip(유령 회피) | C-4 sticky |
| 6 | 오버랩 시 성능 급락 | rAF 매 프레임 descriptor 변이 → 문서 전체 재해석 | C-3 제스처 무변이 + 토폴로지 캐시 |

- **rev 4→5 소스 정합 감사 8모순(F-1~F-8)**: GC in-place 갱신 필요성(F-1)·1단 제목 보호(F-2)·자식 엔진
  동기화·이미지 `rgbaData` 보존(F-3)·foreign overlay DOM 증발(F-4)·행 테이블 `_layoutPageOrder` 정합(F-5)·
  `scaleX/scaleY` 프리뷰 왜곡(F-6)·clean 면 재렌더 누락(F-7)·롤백 SHA 서브모듈 한정자(F-8).
- **rev 5→6 감사 6건(F-9~F-14)**: `OverlayEngineItem` 부재 → `TransientOverlay` 캐스팅 선례(F-9/F-12)·
  `zIndex`/`childEngines` 위임 필수(F-10)·`instanceof PageEngine` 순환 import(F-11)·백본 실행 주체 정정(F-13)·
  mm 동등 게이트로 교정(F-14).
- **rev 7 연속 공간 전환 (2026-11-09, 사용자 재요구 확정)**: "프레임은 내부 요소에 걸침 여부를 알 수 없도록 공간을
  제공한다" — composite(면별 단 슬라이스 + 거터 gap)가 기하 레벨에서 콘텐츠 무지를 위반(거터 구멍·이동 시 쏠림)하여
  **composite 폐지, 연속 균등 단**(총단수 N균등분 + 소유 면 gap 1개 값)로 전환. `GC _gaps` 리셋 누적 결함(B-29) 동반 수정.

### 1.2 구현 페이즈 (R0~R4, 2026-11-08 완료)

| 페이즈 | 서브모듈 커밋 | 범위 |
|---|---|---|
| R0 | `0d5838b` | 피처 플래그 · descriptor 타입 · `check-dist-stamp.mjs` |
| R1 | `b12fd47` | 기하 서비스 · 해석기 · `applyCrossPageSpan` · 레지스트리 · Option C 렌더 · 4경로 편집 |
| R2/R4 | `08d22e4` | 양방향 오버랩 · 토폴로지 캐시 · foreignOverlays 게이트웨이 · 회전 쿼드 자동 걸침(후에 b안 폐지) |
| R3 | `bb67e48` | printPostData 스팬 분리 + `crossPagePrintSnippets` |

메인 저장소: `0611818`(layout-ui 속성 UI) · `7a8a16d`(pdf-gen 스니펫 렌더) 등. 1차 자산표(2차 구현 revert 분):
`be6c54d`(해석기) · `5ea81a7`(DOM) · `306339e`(편집) · `a3a78bc`(오버랩) · `892d141`/`92a17b7`(인쇄) ·
`721e231`(스레딩 verify) — `git -C packages/layout-element show <sha>:<path>`로 열람(메인 루트에서는 bad object).

### 1.3 결함·개선 이력 (B-1 ~ B-46)

> 형식: **ID — 증상/발견 → 원인 → 수정**. 검증 표본 상세는 각 verify 스크립트(`scripts/README.md` 참조).

- **B-1/B-2** — 해석기 static 수식 패딩 이중 가산 / absolute 시작 좌표 `relLeft` 불일치 → coords·relLeft 규약 정합.
- **B-3** — 신규 `MmRect` 타입 충돌 → `CrossPageRect` 개명.
- **B-4** — 스팬 z≥1을 저장 `_data.zIndex` 변이로 처리(이중 소스) → `renderZIndex` 파생 규칙.
- **B-5** — clean 페이지 엔진 트리 stale → `_resolveCrossPage`가 `_data.pages` 선언 보충.
- **B-6** — DOM 재레이아웃 시 스팬 오버라이드 해제(스팬 소멸) → 재구축 후 오버라이드 재적용.
- **B-7** — `frameData.crossPage` 누락 덮어쓰기 → `omit-when-undefined` 조건부 포함(4경로).
- **B-8** — absolute 인코더 raw 폭 → 해석기 클램프 종점과 동일화(멱등).
- **B-9** — pdf-gen 플래그 미활성 → `extractPostData`에서 ON.
- **B-10** — `_applyStyle`이 contain을 무조건 덮어씀 → `_spanActive` 단일 소스.
- **B-11/B-12/B-13** — 벤치마크 probe 오선택 / progressive-layout G(선존재) / dev 서버 고정 가정(환경).
- **B-14/B-15** — 이동 시 자식 유실(`engine.data` raw 인코딩) → `ensureCommitted()` 후 `frame.data`(children 포함);
  재부모 frame의 `editable-layout` 미전파 → 생성 직후 전파.
- **B-16** — 소유 면 영역 드래그 무시(선언 setter는 해석 박스를 못 움직임) → transform 추종 + transform 포함 재인코딩.
- **B-17** — 이미지 자식 상자 소유 면 폭 수축 → `_inheritParentWidth()` 해석 콘텐츠 폭 전파.
- **B-18** — 정적 이동 스냅 프리뷰 부재 → 커밋 파이프라인 산출 rect의 transform 표시.
- **B-19** — 이동 시 크기 변형(독립 양자화) → `encodeSpanMoveStatic` 강체 이동 + `encodeSpanCollapse`.
- **B-20** — 걸침 해소 순간 스냅 끊김 → 수렴 구간도 collapse 배치를 프리뷰(스냅 연속).
- **B-21** — 면 경계 드래그 전환 프리뷰 부재·출발 면 폭 그대로 → 렌더 사각형 인라인 박스 프리뷰.
- **B-22** — 타 면 착지 프리뷰가 출발 면 크기 → 착지 크기 앵커+프리뷰(타깃 그리드 피치).
- **B-23** — 타 면 이동 시 앞 2~3단 건너뜀 → 자유 위치 = 시작 상자 + 전체 델타 파생 + 진입 예약.
- **B-24** — 왕복 드래그 mm 폭 누적 → 위치 모드별 폭 보존 규칙(→ B-25의 단수 보존으로 대체 폐기).
- **B-25** — 이기종 그리드 왕복 단수 상향 재양자화 → **선언 총단수 직접 이전**(staticSpanTotalColumns).
- **B-26** — 총단수가 원래 단수 −1로 표시 → `CrossPageResolution.totalColumns` 단일 소스(패널·편집).
- **B-27** — 드롭 후 오버랩 회피 소멸 → 토폴로지 캐시 키에 **프레임 AABB** 포함.
- **B-28** — 역방향(2면→1면) 전환 거의 불가 → 게이트를 **상자 기준**으로 전환.
- **B-29** — GC `_gaps` 리셋 누적(rev 7 발현) → number 단 경로 `_gaps = []` 리셋.
- **B-30** — 이동 왕복 grid 정렬 소실(materialized column 유입) → `_guardDeclaredTextGeometry` 스팬 상태 무관 항상 복원.
- **B-31** — 좌측 그랩 걸침 캐치 순간 순간이동 → 스냅 프리뷰 착지 조건 게이트(커밋 reparent 자 미러).
- **B-32** — 다중 선택 타깃 스팬 커밋 우회 → `_finalizeFrameDrop` 공통 헬퍼, 타깃 루프 항상 실행.
- **B-33** — 사문 `converted` 분기 6곳 제거(생산부 0곳 실측).
- **B-34** — 편집 계층 raw `meta.paragraphStyle` → `?? {}` 정규화 통일(spanRowDocMeta 단일 소스).
- **B-35** — 단일 면 폴백 프리뷰 클램프 정합 → `declaredRenderRectOf` contentHeight 클램프(프리뷰 ≡ 커밋).
- **B-36** — 걸침 수직·모서리 리사이즈 프리뷰 부재·콘텐츠 동결 → 전 방향 프리뷰 + 스팬 콘텐츠 실시간 재래핑.
- **B-37** — 좌측 핸들 경계 축소 시 폭 폭주·커밋 오배치 → 인코더 우측 종점 보존 + `applied` 기준 delta.
- **B-38** — 걸침 텍스트 오버플로 표시 누락(canvas) → 호스트 boxShadow 통일(composite 잔재 분기 제거).
- **B-39** — 우측 그랩 캐치 순간이동 잔여 → reparent 트리거를 "상자 좌단 소유 면 밖" 자로 교정.
- **B-40** — move 드래그 걸침 전환 중 콘텐츠 미재래핑 → `_applySpanContentPreview`(resize와 동일 기계).
- **B-41** — 비걸침 좌측 리사이즈 걸침 전환 시 우측 끝점 수축·복귀 잔존 → 끝 면 폭 기존 종점 유도 + `spanStartOverride` 캡처·복원.
- **B-42** — 전환 중 foreign overlay 프리뷰 미재계산 → `DocumentEngine.refreshForeignOverlayPreview()`.
- **B-43** — 소유 면 전환 중 same-면 skip·좌표 이중 소스·DOM 덮어쓰기 → 논리 소유 면(`ownerPageIndex`)+
  `absTransform` 스팬 인식 + `applySpanForeignOverlays`.
- **B-44** — 재걸침(forward 복귀) 시 `_spanForeignOverlays` stale → `clearSpanForeignOverlays()`.
- **B-45** — pages 모드 bleed 뷰 간격이 무갭 기하와 갈라져 걸침 편집(드래그·리사이즈·전환) 전체 오동작 →
  **뷰/물리 좌표 분리** — `pairGutterMm`·`RowGutters`(`buildRowGutters`·`viewXToPhysicalX`·`physicalXToViewX`·
  `pageViewLeftMm`) 신규, `resolveCrossPage(gutters?)`, `DocumentEngine.viewGutterEnabled`(DOM 호스트만 `true`),
  편집 브리지(px↔mm) 뷰 인식화, `resolvePageAtPoint` 거터 폴백, `lineIndexAt` `Math.round` 통일.

  **설계 이력** — 증상 ①~⑤: 일반→걸침 드래그 전환 시 크기 변형 · 걸침→소유 면 수렴(축소) 전환 불가 · 이동/리사이즈
  드랍 원복 · 전환 Y 오착지 · 걸침 면 단(단란 경계) 미정렬. 재현 조건 `outputMode === 'pages'` && bleed > 0.
  **근본 원인**: bleed 간격 커밋이 DOM 배치(`_layoutPageOrder`)에만 인접 면 거터를 추가하고 기하(`buildRowTable`)는
  무갭을 유지 → 편집 px↔mm 브리지가 "DOM 실측 == 기하"를 단정해 거터가 모든 걸침 판정에 유입(오염 Δ = Σ 포인터
  왼쪽 거터, 거터당 `bleedRight(좌) + bleedLeft(우)` 누적). **좌표 모델**: 물리 P(무갭 — 데이터·인코더·인쇄) / 뷰 V
  (pages 간격 포함 — DOM 배치·편집 브리지·스팬 렌더·foreign overlay). 불변식 I-1(면-로컬 V ≡ P, 뷰는 면 사이만 밀어냄)
  · I-2(`viewX = physX + cum[i]`) · I-3(거터 단조 폴딩 → 우측 면 i+1 귀속, 역전 없음) · I-4(Y축 무간격 + `lineIndexAt`
  `Math.round` 통일) · I-5(프리뷰 ≡ 커밋). **설계 선택지**: 안1(테이블에 간격 포함 — `pageAtRowX` 구멍·인코더/인쇄 오염)
  / 안2(면 간격 0 복원 — 시각 분리 포기) / **채택안(물리 테이블 유지 + 뷰 거터만 브리지·뷰 렌더에 주입)**.
  **무변경 경로**: `buildRowTable`·인코더(`encodeSpan*`, `lineIndexAt` 제외)·`clampSpanMoveToRow`·`pageAtRowX`·
  `crossPagePrintSnippets`·pdf-gen 전체 — `viewGutterEnabled` 기본 `false`(DOM 호스트만 `true`)로 무갭 물리 유지.
- **B-46** — 크로스페이지 드래그 중 드래그 텍스트 프레임이 소스 면(A) 이미지를 phantom 회피(빈 타깃 면에서만 발현).
  **근본 원인**: 소비자 오버랩 문맥이 **물리 부모(A) 형제** 기준으로 남아 페이지 소속을 구분하지 않음(`overlayElements`가
  `_parent.childFrameEngines` 소비, `checkTextWrapMm`은 순수 기하·페이지 무관).
  **핵심 수정 — 소비자 문맥 재스코프**: `FrameEngine.setTransientConsumerOverlays`/`clearTransientConsumerOverlays` +
  `overlayElements`의 `isTransientConsumer` 분기(물리 형제/foreign 대신 주입 뷰 소비), `_applyCrossPageOverlays`가
  타깃(B) 형제를 소스(A) 로컬로 병진(`TransientOverlay` 재사용, `dx=screenPxToMm(B.left−A.left)`) 주입 + 드래그 문단
  `renderForDrag()`, `_clearTransientOverlay`에서 해제. **소비자 채널 = "바깥 분기"(비걸침 프레임이 실제로 소유 면을
  벗어난 경우) 전용**이며, 다음 3중 게이트로 배제한다(각각 회귀 수정 이력):
  1. **걸침 배제**: 커밋된 걸침(선언 `data.crossPage`)·전환 중(스팬 프리뷰 `crossPageSpan`) 프레임은 span 경로
     (`_syncSpanForeignOverlays`)가 오버랩을 담당 → 컨트롤러 `data.crossPage || crossPageSpan` 게이트 + 엔진
     `isTransientConsumer`에 `_data.crossPage == null && _crossPageSpan === null`. 소비자 채널이 span 오버랩을
     덮어쓰는 회귀 방지(구분자로 `data.crossPage`만 쓰면 전환 중 프레임이 소비자 채널에 걸려 span 오버랩 소실).
  2. **flaky 배제**: 커서만 타 면에 올라간 정적 프레임(이동 없음)은 엔진 위치가 stale하지 않으므로
     `state.reparentOutside` 예약이 없음 → 배제. 커서 위치(`cross.active`)로 소비자 채널을 걸면 오버랩이 커서 위치에
     따라 뒤집히는 flaky 발생(진단 로그로 확정: `_applyCrossPageOverlays`/`_clearTransientConsumerOverlays`가
     커서 플립마다 소비자 채널 설정/해제 반복).
  3. **복귀 소실 방지**: 가드로 스킵된 프레임의 stale 소비자 채널을 `_clearConsumerForFrame`으로 즉시 해제 — 바깥
     분기→스팬 프리뷰 전환 시 소비자 채널이 `_transientConsumerFrames`에서 빠져 드랍 시에도 해제되지 않아 오버랩이
     소실되는 회귀 방지.
  검증: `scripts/verify-cross-page-drag-consumer.mjs`.
- **§22.24~22.28/22.32/22.35 (B-id 없음)** — 오버랩 필터 단일 루틴(`overlay-filter.ts`)·렌더 z `renderZIndex`
  단조 +1 통일·인코더 z 강제 제거(z 오염)·DOM `overlayElements` 게터 6종 dead 제거·DOM 렌더 경로 z-게이트 누락 →
  `PageEngine.refreshTextFrameOverlay` 단일 소스.
- **§22.29/22.30/22.36/22.37** — 수렴(리사이즈/move) 시 오버라이드 `renderRect` 좌표 발산(offset 혼입) →
  **오버라이드 renderRect는 항상 소유 면 로컬**·`_transientSizeOverride`(비스팬 착지 폭 전파, spin 중심 선언 크기
  고정)·수렴 소속 판정 = 선언 descriptor ∪ 라이브 오버라이드.

### 1.4 리팩터링 이력 (조사 A1~A10·사문 B·비대칭 C 기반)

- **R2** — `_finalizeFrameDrop`·`_applyDragMoveForFrame` 공통 헬퍼 추출(행동 불변, 검출력 재실증).
- **R3** — 걸침 편집 공유 기하 문맥 `span-edit-context.ts`(쌍둥이 소거·메타 조립 5중·ownerLeftMm 통합).
- **R1/R4/R5** — `declaredRenderRectOf` 엔진 export(해석기 뷰와 의도적 포크)·자유 좌단 파생 미통합 판정·
  인코더 헬퍼(`spanPositionOf`/`spanPlacementOf`)·outside 예약 `_reserveReparentOutside`·`_isFrameHostCandidate`.
- **사문/dead 정리** — dead export 2종(`pageAtX`/`localAabbOf`)·연적 JSDoc 16곳 재부착/삭제/병합.

### 1.5 b안 전환 — 회전 걸침 descriptor 단일화 (2026-11-10, 사용자 확정)

회전 걸침의 SAT 자동 감지 모델(A안)이 "회전 프레임 비걸침↔걸침 전환 불가" 보고로 분석됐고, 사용자가
**b안(회전 걸침도 descriptor 기반 — 비회전과 완전 단일화)** 확정: `resolveCrossPage` G-9 회전 가드 제거 ·
SAT(`resolveRotatedCrossPage`/`quadIntersectsBox`/`CrossPageResolution.rotated`) 제거 · D3 descriptor 소거 제거 ·
편집 레이어 회전 조기 스킵 5곳 제거 · `_spanGridOptions` stale "rotated static" 주석 제거(회전 스팬도 연속 균등 단).
브라우저 드래그 높이 부풀림(시작 rect AABB 캡처) → `_captureSpanStartRect` 스켈레톤 재구성.

---

## 2. 프레임 회전 이력

### 2.1 기반 구현 (FRAME_ROTATION 단계 1~4, 2026-09-17)

변환 체인 엔진(`verify-rotation-transform` 44) → printPostData(`-print` 29) → 오버랩 쿼드(`-overlap` 46) →
DOM+편집 v1(`-edit` 25). Oracle 아키텍처 리뷰(D1~D6·Q1~Q5) 반영: relLeft 앵커·omit-when-zero·회전 쿼드 AABB·
상대 병진 fast-path. 회전 reset 계약(생략 시 현재 회전 유지) 2026-11-02 추가.

### 2.2 편집 v2 — 회전 1급 통합 (2026-11-09 설계·구현, "A안")

- **가드 소거 전수 목록**: G-1 `_startResize` 진입 차단 · G-2 `[rotated]` 핸들 CSS 숨김 · G-3 insertMode 진입 거부 ·
  G-4 placegun 장전 거부 · G-5 `isRotatedFrame`(공개 API — `@deprecated` 유지) · G-6 마키 제외 · G-7 스레드 교차 강등 ·
  G-8 조합 밑줄 미표시 · G-9 `resolveCrossPage` 회전 가드(→ b안에서 제거) · G-10 D3 소거 warn(→ b안 폐지).
- **리뷰 반영(정합성 재검증)**: A-1 180° fast-path 오판 → `a > 0` 게이트(확정) · A-2 `anchorDelta` 원점 재산출 방식 ·
  A-3 이동/리사이즈 클램프 하한 모순 정리 · A-4 오버행 후보 크기·좌표 공간 · B-1 멀티 선택 `R_target⁻¹·R_main` ·
  B-2 오버레이 이중 회전 방지(상속 확정) · B-3 점 매핑 감사 누락 · B-4 공개 API 파기 회피 · B-5 D3 warn 재발 주의 ·
  B-6 SAT 부호 통일(`+θ`, transform 관례) · B-7 테이블 ppm scale(기존 결함) · B-8 커서 θ 회전 매핑(확정) ·
  C-1~C-13 문서 라인 오기·stale 정리.
- **소급 기록**: I-1 `_computeChildMinRight/BottomMm` 좌표 혼용(페이지 절대 vs 부모 로컬 — V2-16 표본 발견·수정) ·
  I-2 오버행 후보 크기 추적은 증분 드래그 수렴으로 자연 성립 · I-3 180° 수정의 print 항목 정합(프레임
  `isTranslationOnly`/문단 `effectiveRotationDeg` 게이트).
- **검증 표본 ID(V2-1~21)·변이(M-1~M-7)**: `verify-rotation-edit-v2.mjs`(45항목)가 소유한다 — M-1 앵커 보정 제거 ·
  M-2 역회전 제거 · M-3 overhang 클램프 제거 · M-4 걸침 스킵(→ b안 폐지로 이력) · M-5 이미지 역회전 제거 ·
  M-6 180° 미반영 · M-7 원점 재산출 퇴행.

### 2.3 v1 가드 이력 (소거된 제약 — 재도입 금지)

v1은 회전≠0에서 리사이즈 핸들 숨김·reparent 지원만 허용·insert/placegun/마키/스레드 교차/조합 밑줄 차단·
부모 리사이즈 회전 자식 차단이었다. v2에서 전량 소거됐다 — 회전은 차단 플래그가 아니라 변환 체인의 연속 파라미터다(RC-1).

---

## 3. ID 레전드 (외부 참조 해석용)

| 접두어 | 의미 | 소유 |
|---|---|---|
| `C-n` | 걸침 6대 계약 (C-1~C-6) | `ENGINE.md` § 14.0 |
| `D-n` | 걸침 결정 사항 (D-1~D-22) | `ENGINE.md` § 14 (b안/rev 7 교정 반영) |
| `B-nn` | 걸침 결함·개선 (B-1~B-46) | 본 파일 § 1.3 |
| `F-n` | rev 4~6 소스 정합 감사 결함 (F-1~F-14) | 본 파일 § 1.1 |
| `R-n` | 걸침 리팩터링/구현 페이즈 (R0~R4·R1~R5) | 본 파일 § 1.2·1.4 |
| `T-n` | 문서 레이아웃 트리거 (T1~T7) | `ENGINE.md` § 14.5 |
| `I-n` | 회전 v2 구현 소급 기록 | 본 파일 § 2.2 |
| `G-n` | 회전 v1 가드 (G-1~G-10, 소거됨) | 본 파일 § 2.2 |
| `RC-n` | 회전 편집 원칙 (RC-1~RC-6) | `EDITING_LAYOUT.md` § 9.1.0 |
| `V2-n` / `M-n` | 회전 v2 검증 표본 / 검출력 변이 | `verify-rotation-edit-v2.mjs` |
| `A-n` | v2 정합성 리뷰 결함 (A-1~A-4) | 본 파일 § 2.2 |
| `D3`(소거 규칙) / `D5` 등 단일자 | 걸침 descriptor 소거 규칙 | `ENGINE.md` § 14.4 |

---

## 4. 잔여 과제 (미착수 — 구 설계 문서 § 23 승계)

1. **실앱 인쇄 미리보기 (layout-ui)**: pdf-gen 파이프라인은 e2e 검증 완료 — 클라이언트 미리보기 부재.
   지침: `POST /editor/page-layout/{uid}/preview`(`pageData` 읽기 전용, 부작용 0) + 사이드바 미리보기 액션 +
   Playwright(면 경계 클립·z 순서·회전 bleed·비걸침 byte-identical 재현) 검증.
2. **layout-ui 가상화 도입 — ✅ 완료 (루트 a9bfba1, 2026-11-11)**: 스프레드 단위 마운트
   (`setGroups` + focus pin + `setMountManager` + `use-page-mount-manager` 훅). 라이브러리 자원은
   `8f7a7c2`로 확장(스프레드 단위·`ensureMounted` 원자 API·`mountchange` 이벤트 — `PERFORMANCE.md` § 11 P5).
3. **브라우저 CDP 실마우스 회전 걸침 드래그 표본**: 엔진 계약은 `verify-cross-page-rotation` 20항목 실증 —
   후속 회귀 방어 표본 추가 권장.
4. **React 래퍼 `rotation`/`crossPage` 전용 prop 문서화**: 현재 `data` 주입 경로만 지원(공백 명시됨).
5. **(기록) 본 기능 범위 밖**: `verify-progressive-layout` G flush 기존 결함(baseline 재현) ·
   `benchmark-browser` 기존 핫패스(타이핑 rAF·이미지 이동) — 걸침 플래그 OFF·미변경 경로 관찰값.

---

## 5. Frame lockup 이력 (2026-11-13)

> **현재 계약**: 엔진 `ENGINE.md` § 15 · 편집 `EDITING_LAYOUT.md` § 14 ·
> 이벤트 `EDITING_EVENTS.md` § 19 · API `API.md` "Frame Lockup API" ·
> 호스트 `apps/cts/layout/ARCHITECTURE.md` "Frame Lockup UI" · 규칙 `RULES.md` § 9.
> 본 절은 근거(why)·설계 편차·재작업 기록만 보존한다.

### 5.1 배경·범위

여러 프레임을 하나의 단위로 선택·이동·정렬하기 위한 **lockup**(묶음) 도입.
`group` 명칭은 기존 role(`group-article`/`group-image`)·마운트 그룹
(`PageMountManager.setGroups`)·`RibbonGroup`과 충돌하므로 배제했다. v1 범위는
동일 부모·동일 position의 직계 프레임 ≥2, 페이지 내부 데이터, 공유 z, 단위
reparent/position/z만. 비목표: 리사이즈(스케일), 멤버 추가/제거, 중첩,
`ad`/`header` 멤버, `crossPage` 멤버.

### 5.2 구현 페이즈

| Phase | 범위 | 결과 |
|---|---|---|
| 0 | 데이터 모델·직렬화(`LockupData`/`lockups`/`lockupId`, 정규화·치유, 엔진 조회, DOM 스레딩) | 완료 |
| 1 | 생명주기 API·공유 z·`lockupChange` 이벤트 | 완료 |
| 2 | 선택 확장·`lockup-selected`·균일 드래그/nudge·리사이즈 가드·Alt+드래그·paste strip | 완료 |
| 3 | 단위 reparent(페이지 간)·position 변환·z 재정렬·cascade/prune | 완료 |
| 4 | 호스트 UI(컨텍스트 메뉴·리본·단축키·속성 비활성·undo 배선) | 완료 |
| 5 | 검증 하네스·문서 | 완료(빌드 제외) |

### 5.3 설계 대비 편차·구현 결정

1. **레지스트리 소유**: 별도 `_lockups` 이중 소스를 두지 않고
   `DocumentEngine._data.lockups`를 단일 소스로 사용하며 `lockups` getter로
   노출한다. `extractData`/`data` setter 경유 동작은 동일하다.
2. **순수 로직 분리**: 순회·정규화·재작성 유틸은
   `src/types/layout/lockup-data.ts`, 사용자 명령 빌더
   (`validateLockupCreation`/`buildLockupDocument`/`buildDisbandLockupDocument`/
   `buildReparentedLockupDocument`/`buildLockupPositionDocument`)는
   `src/engine/lockup-engine.ts`. `document.type.ts`는 계약 타입과
   `normalizeDocumentData`만 유지한다. union 경계 클램프는
   `utils/lockup-delta.ts`의 `clampLockupDelta`로 분리해 드래그와 nudge가 같은
   구현을 쓴다.
3. **선택 파생**: `lockup-selected` 속성 동기화는
   `EditManager._dispatchLayoutSelection` 진입점에서 수행 — 선택 변경 경로를
   하나로 수렴시킨다.
4. **단위 reparent**: `LayoutEditController._tryReparentLockup`이
   `'moved' | 'no-target' | 'rejected'`를 반환한다. `no-target`은 동일/부적합
   컨테이너로 일반 이동 폴백, `rejected`는 union fit 실패/롤백이다. 실패 시 원
   컨테이너로 복원하고 아무것도 커밋하지 않는다.
5. **호스트 타입**: `apps/cts/layout`는 패키지의 빌드된 `.d.ts`를 소비하므로,
   재빌드 전까지 신규 API를 구조적 타입 캐스트
   (`LockupCapableManager`)로 사용한다. **패키지 재빌드 후 정식 타입으로
   교체해야 한다.**
6. **검증 범위**: 브라우저 하네스는 선택 확장/Ctrl 토글/공유 z/핸들 숨김/
   nudge/드래그/position 왕복/페이지 간 reparent/cascade를 자동화했다.
   Alt+드래그 복제, 붙여넣기 strip, 속성 UI 비활성, 히스토리 1스텝은 호스트
   통합 영역으로 이번 자동화에서 제외했다.

### 5.4 재작업 이력

#### 5.4.1 1차 검증 리뷰

- **P0 자식 콘텐츠 유실**: 문서 스냅샷을 `host._rawData()`(프레임 `children`
  없음)에서 `engine.extractData` 전체 트리(`_readFullDocument`)로 전환.
  `LayoutDocumentElement._lockups` 이중 상태를 제거하고, `_layoutStructure()`는
  엔진 lockup을 `DocumentEngine.setLockups()`로 전체 트리 기준 재검증해
  보존한다. 텍스트/중첩 프레임/컨테이너 내부 lockup이
  create/disband/position/reparent/prune 후에도 유지됨을 브라우저로 검증.
- **union 앵커**: 드래그/드롭/reparent의 스냅 기준을 클릭 멤버가 아니라 union
  bbox 좌상단 멤버로 변경(`_lockupSnapMember`).
- **absolute reparent 간격**: 멤버별 `Math.max(0, …)` 클램프를 제거하고 union
  전체 균일 시프트로 변경. union이 부모보다 크면 전체 거부.
- **z-index 찢어짐**: 일반 프레임 bring-forward/send-backward가 `targetZ`
  형제 **전원**의 z를 교체하도록 수정. lockup z 유닛은 전체 멤버 선택을
  검증한 뒤에만 적용.
- **선택 우회**: 우클릭 시 lockup 확장, 혼합 선택 드래그 차단, 부분 선택
  nudge 차단, Ctrl+드래그 Escape 시 전 멤버 복원.
- **호스트 UI**: 리본 속성(X/Y/W/H·패딩·테두리·배경·회전) 비활성, 컨텍스트
  메뉴 role/영역맞춤 비활성, 단축키 도움말(Ctrl+G/Ctrl+Shift+G) 추가, lockup
  변환 시 중복 스냅샷 제거.
- **계층 분리**: `lockup-data.ts`/`lockup-engine.ts` 분리.
- **원자화**: `buildReparentedLockupDocument`/`buildLockupPositionDocument`로
  reparent·position을 문서 1회 변환·1회 커밋으로 통일. 멤버별
  `removeChildData`/`appendChildData`/layoutRemove/Add 루프 제거.
- **중복 파생 제거**: `deriveLockupActionState`(`lib/lockup-actions.ts`)로
  선택/검증 파생을 일원화하고 `useLockupActions`/context menu/keyboard가 같은
  구현을 소비.

#### 5.4.2 호스트 z-order 자동화

- `apps/cts/layout/src/components/editor/lockup-z-order.test.ts`(jsdom/vitest)
  추가 — lockup 유닛 bring-to-front, 인접 z 스왑(bring-forward/send-backward),
  부분 선택 무시를 실제 `applyZIndexOrderChange`로 검증.
- 테스트가 **1개 멤버 부분 선택 시 z 가드가 우회되는 실제 버그**를 발견해
  수정(`frames.length >= 2` 조건 제거).
- 페이지 삭제는 편집기에 명시 경로가 없으며, 문서 데이터에서 페이지를
  제거하면 `normalizeDocumentData`가 orphan lockup을 prune함을
  `verify-lockup` §14로 검증했다.

#### 5.4.4 move 모드 크로스페이지 단위 이동 결함 (2026-11-13)

- **증상**: move 모드에서 lockup을 페이지 경계 너머로 드래그하면 멤버가 개별
  이동·개별 `_resolveCrossPageDrag`로 A/B 면으로 갈라지고, static 멤버는
  `_spanDragPreviewRect`(걸침 프리뷰)를 타 개별 프레임이 걸침으로 시각화됐다.
- **원인**: `_onMouseMove` rAF 분기가 `lockupUnitDrag && crossPageDrag && !reparent`
  케이스를 `else`(멤버별 독립 `_applyDragMoveForFrame`)로 빠뜨렸다. `_applyReparentDragMove`
  의 비걸침→걸침 전환 프리뷰도 lockup 멤버를 걸림없이 통과시켰다.
- **수정**:
  1. `_onMouseMove` 분기를 `lockupUnitDrag` 단위로 재구성 — move 크로스페이지는
     앵커의 `cross` 결정을 전 멤버에 동일 적용(멤버별 `_resolveCrossPageDrag` 금지),
     reparent는 기존 `_applyLockupReparentMove`, 일반 move는 `_applyLockupMove`.
  2. `_applyReparentDragMove`에서 `frame.lockupId !== undefined`면 스팬 프리뷰
     (`_spanDragPreviewRect`)를 건너뛴다(ENGINE.md §15 R13 — 멤버 걸침 금지).
- **검증**: `verify-lockup-edit.mjs` 65/65(테스트 7 상대 간격 보존 추가),
  `verify-lockup.mjs` 59/59, `verify-document-edit.mjs` 55/55,
  `verify-alt-drag-clone.mjs` 35/35, `verify-cross-page-overlap.mjs` 6/6.

#### 5.4.5 lockup 내부 z 순서 확정·해제 연속 z 재할당 (2026-11-13)

- **배경**: 생성 시 전 멤버를 `max`로 붕괴하면 (1) 내부 스택킹 순서가 DOM 순서에
  종속되고 (2) disband 후 상대 z 관계가 소실된다.
- **수정**:
  1. `buildLockupDocument` — `memberIds`를 기존 z 오름차순(동률 시 부모 순서)으로
     정렬하고 같은 부모 children을 그 순서로 재배열(`reorderChildrenByOrder`).
     공유 z 동률 시 내부 스택킹이 생성 순서를 보존한다.
  2. `buildDisbandLockupDocument` — `memberIds` 순서대로 연속 z 재할당
     (`shared, shared-1, …, shared-N+1`) + 하위 형제가 하단 멤버와 충돌하면
     그 하위 형제 전부를 아래로 shift(현상 유지).
- **검증**: `verify-lockup.mjs` 64/64(연속 z·하위 shift 시나리오 추가),
  `verify-lockup-edit.mjs` 66/66, `verify-document-edit.mjs` 55/55,
  `verify-alt-drag-clone.mjs` 35/35.
- **잔여**: ~~lockup 내부 오버랩 회피(동일 z 멤버 간 텍스트 회피) — 미착수.~~
  → § 5.4.7에서 해소(2026-11-14).

#### 5.4.3 2차 재검증 수정

1. **생명주기 순서**: `_layoutStructure()`는 기존 lockup을 검증 없이 보존하고
   (`setLockups(..., false)`), `layout()`이 `adoptPageEngines()` **이후** 페이지
   엔진 트리 기준으로 재검증한다. 페이지 삭제 시 고아 lockup이 남지 않고, 새
   페이지가 포함된 `doc.data` 재주입 시 lockup이 증발하지 않는다.
2. **Ctrl+드래그 reparent**: `additive` 여부와 무관하게 미선택 lockup을 전체
   유닛으로 선택(`lockupSelectionChanged`로 mouseup 토글 중복 방지). reparent
   모드에서 `_applyLockupReparentMove`가 앵커 left/top 델타와 transform을 전
   멤버에 복제하고, 부모 밖 멤버도 히트 테스트에서 제외해 드롭 컨테이너 오탐을
   막는다.
3. **선택 엣지**: 마키 선택과 `Tab` 이동이 lockup 멤버를 만나면 유닛 전체로
   확장/이동한다. 우클릭은 부분 선택을 전체로 확장한다. 호스트는
   `hasLockupMember`로 부분/혼합 선택의 속성 편집을 비활성화하고,
   혼합/다중 lockup z-order는 무연산 처리한다.
4. **유니온 스냅**: `_lockupUnionStart`로 좌상단·폭·높이를 계산하고,
   `_computeNewPosition`에 유니온 크기와 **실제 앵커의 드래그 상태**를
   전달한다. 드롭 확정(`_finalizeLockupDrop`)도 동일한 유니온/Shift 규칙을
   사용한다.
5. **Alt+드래그 복제**: `stripLockupIds`가 복제 프레임 트리의 모든 자손에서
   `lockupId`를 재귀 제거한다. 유니온 비수용 reparent는 전 멤버를 원위치로
   되돌리고 lockup을 유지한다.
6. **코드 표준**: `lockup-engine.ts`의 사용자 명령 3종을 arrow-first로 전환.
7. **Tab/Shift+Tab 유닛 순회**: 후보를 lockup 단위로 묶어 현재 lockup 유닛의
   인덱스를 보존한다. 기존 멤버 개별 필터링으로 `currentIdx === -1`이 되어
   첫/마지막으로 점프하던 문제와, 빈 표 셀이 필터링되던 문제를 함께 해결.
8. **프레임 속성 다이얼로그 방어**: 우클릭 `프레임 속성` 항목을
   `lockupState !== null || hasLockupMember`로 비활성화하고, 호스트의
   `handleFrameDimensionChange`/`handlePaddingChange` 진입부에도 동일 가드를
   추가.
9. **엔진 DOM-free 정적 검사**: `lockup-engine.ts`의 `FrameLocation` 지역 변수
   `location` → `frameLoc`으로 변경해 `window.location` 감시 정규식 오탐을
   제거.

#### 5.4.6 묶음 박스(union bbox) 시각 표시 (2026-11-14)

lockup 선택의 시각 표시를 멤버별 점선 아웃라인에서 **단일 union bbox 박스**로
전환. 배경: 멤버 각각에 `lockup-selected` 점선을 그리면 묶음이 "여러 개의
따로 놓인 프레임"으로 읽혀, 사용자 요구("사각형 박스로 묶어서 표시")와
어긋났다.

- **표시 위치**: 멤버 공통 부모(`LayoutPageElement`/`LayoutFrameElement`)에
  `refreshLockupBox(members)`가 `Z_INDEX_LOCKUP_BOX`(99988) SVG `<rect>`를
  부모 로컬 px로 그린다. 부모가 페이지인지 프레임인지에 따라 양쪽 요소에 동일
  계약 메서드를 둔다.
- **계산**: 멤버 엔진의 부모 로컬 mm(`relLeft/relTop/absWidth/absHeight`)에 회전
  AABB(`lockupMemberAabbMm` — 엔진 `absTransform`의 자가 로컬 변환과 동일한
  `Translate(rel) ∘ Spin(W/2,H/2)` 합성으로 회전 멤버의 영역 전체를 커버)를
  적용하고 ppm으로 px 환산한 뒤, 임시 병진(`readHostTranslate`)을 더해 union을
  구한다(`utils/lockup-box.ts` `computeLockupBoxUnion`). 첫 구현은
  `getBoundingClientRect` 차이였으나, 호스트가 `transform: scale(s)`를 적용하면
  post-scale px가 반환되어 확대/축소 환경에서 **엉뚱한 위치**에 그려지는 결함이
  확인돼 엔진 mm×ppm으로 전환했다(스레드 연결선과 동일한 좌표계).
- **드래그 추종 보강**: (a) reparent/크로스페이지 드래그 중 멤버에 걸리는 임시
  `transform: translate`를 `readHostTranslate`로 읽어 박스에 반영(엔진
  `relLeft/relTop`에는 미반영). (b) move 모드 크로스페이지 경로(`_applyDragMoveForFrame`
  전 멤버 적용)에서 `refreshLockupBox()` 호출이 누락돼 박스가 못 따라오던
  결함을 보강.
- **회전 멤버 커버**: 회전 멤버는 스켈레톤 rect가 시각 AABB를 과소 포함하므로,
  `lockupMemberAabbMm`이 회전 쿼드 AABB를 산출해 박스가 회전 영역 전체를
  덮도록 한다.
- **표시 조건(편집 오버레이)**: 박스는 안내선(`showPlaceholderBorders`)이 켜져
  있을 때 그린다(선택 모드·레이아웃 편집 모드 모두). 안내선 숨김에서는
  해제된다. `showPlaceholderBorders` setter가 변경 시 `refreshLockupBox()`로
  재평가한다.
- **라이프사이클**: `EditManager._syncLockupSelectedAttribute`가
  `_syncLockupBox`를 호출해 선택 변경·create/disband 등에서 박스를 그리거나
  해제한다. lockup 드래그 중에는 `LayoutEditController._applyLockupMove`/
  `_applyLockupReparentMove`가 `EditManager.refreshLockupBox()`를 호출해 박스가
  멤버를 따라간다.
- **멤버별 점선 제거**: `frame.element.ts`의 `:host([lockup-selected])`
  아웃라인 규칙을 제거하고 리사이즈 핸들 숨김만 남긴다(`lockup-selected`
  속성은 그대로 — 핸들 숨김과 `verify-lockup-edit.mjs` 계약 유지).

#### 5.4.7 lockup 내부 오버랩 회피 (2026-11-14)

요구 원문은 § 5.4.5 잔여 항목 — "lockup 내에서도 순서가 있다. 이때 오버랩도
적용되어야 한다." 생성 시 `memberIds` 순서(§ 5.4.5)는 이미 데이터로 존재했고
페인트 순서도 올바랐으며, **깨진 것은 회피 판정뿐**이었다.

- **원인**: `filterOverlayCandidates`의 z-게이트가 strict `>`라, 공유 z로
  `renderZIndex`가 동률인 lockup 멤버 간에는 항상 실패했다. 텍스트가 위 멤버
  밑에 덮이는데도 회피하지 않았다.
- **설계 결정 1 — tie-break 위치**: `renderZIndex` 값은 건드리지 않고(페인트·
  인쇄·걸침·z-order 공유 단일 소스) z-게이트를 2-키 비교로 확장
  (`overlay-filter.ts` `isOverlayAbove`). 비lockup 동률 z·서로 다른 lockup 간
  동률은 기존 무회피 유지(F3 스코프).
- **설계 결정 2 — 순서 소스**: 레지스트리 조회 없이 부모 `childFrameEngines`
  인덱스 비교(I4: `memberIds` == 부모 children 순서). `FrameEngine.lockupOrderKey`
  게터 + 마이크로캐시. **계획 대비 편차**: 계획은 형제 배열 참조를 캐시 키로
  썼으나, 부모 `FrameEngine.childFrameEngines`는 접근마다 새 배열을 반환해
  참조 키가 항상 미스한다 — (자기 gen, 부모 gen, `siblings[cachedOrder] === this`
  위치 검증)으로 교체해 children 재배열까지 O(1)로 감지한다.
- **설계 결정 3 — I7′ 캐시 무효화**: all-equal-z create는 z를 바꾸지 않아
  종전엔 `overlayElements` 캐시가 stale했다(기본 z=0 두 프레임 묶기 = 주 경로).
  `FrameEngine.data` setter의 `cacheInvalidating`에 `lockupId`를 포함해
  `_generation`을 올린다 — 자기 캐시 + 형제 gen 합계 전파로 쌍방향 회피 캐시가
  무효화된다. `_dirty`는 연결하지 않는다(pending 아님).
- **기각 대안**: `overlayElements` 캐시 키에 lockup 시그니처(형제 lockupId join)
  추가 — 캐시 히트마다 O(N) 문자열 빌드 + 형제 전파 효과 없음.
- **z 재정렬 무영향 확인**: `buildZOrderDocument`는 children 순서를 바꾸지 않고
  zIndex만 바꾼다. lockup 유닛 원자 이동으로 내부 순서 불변 → tie-break 결과
  유지, 상대 z가 뒤집힌 비멤버와의 회피만 strict `>` 경로로 갱신된다.
- **검증**: `verify-lockup-overlap.mjs` **46/46** (당시 — F1~F3, I7′ 캐시
  스테일, INV-A/B, 컨테이너·회전, z 재정렬 T-15/T-16. 이후 T-10/T-14 z=0과
  T-13b 실제 crossPage 확장으로 53 — § 5.4.8). 검출력 실증 — tie-break 제거 시
  20항목 FAIL, I7′ 제거 시 T-8a FAIL.
  `verify-lockup.mjs` 64/64, `verify-lockup-edit.mjs` 66/66,
  `verify-document-edit.mjs` 55/55, `verify-cross-page-overlap.mjs` 6/6,
  `verify-cross-page-overlap-node.mjs` 17/17, `verify-overlap-none.mjs` 7/7,
  `verify-image-displayrect-cache.mjs` 4/4, `verify-engine-node.mjs` 35/35,
  패키지 vitest 39/39, `tsc --noEmit` clean.
- **잔여**: 비lockup 동률 z·lockup 간 동률 z의 tie-break는 F3에 따라 미적용.
  필요 시 별도 요구로 확장.

#### 5.4.8 disband 바닥(z=0) 음수 z 결함 수정 (2026-11-14)

§ 5.4.7 검증 중 발견된 **선행 결함**. lockup 내부 오버랩 회피와는 별개 수정.

- **증상**: 전 멤버가 기본 z=0인 lockup(가장 일반적인 create 경로)을 disband하면
  하단 멤버 z가 `shared - count + 1 = -1`이 된다. 실측: `[[a,-1],[b,0]]`.
  RULES의 "음수 z 금지"와 z 범위 계약(0..90000)을 위반한다.
- **원인**: `buildDisbandLockupDocument`의 연속 z 재할당이 최상단을 `shared`에
  고정하고 `shared < N-1`에서도 그대로 내려간다. 하위 형제 shift 경로도
  하단 멤버 바로 아래(`baseBottom - 1`)로 내리므로 `baseBottom <= 0`이면
  음수를 만든다.
- **수정**: 바닥 충돌 시 **멤버 블록을 들어올린다** — `targetBottom =
  max(0, 하위 형제 최대 z + 1)`, 델타만큼 `z >= shared` 형제(상위·동률)를 함께
  올려 상대 순서를 보존하고 상한은 `Z_INDEX_MAX_LAYOUT`으로 클램프.
  기존 하위 shift(현상 유지) 경로는 바닥과 충돌하지 않을 때 그대로 유지한다
  (9b 계약 불변). 클램프로 인한 동률은 children 순서가 결정한다.
- **재수정(리뷰 반영)**: (a) 두 shift 루프가 `z-order.ts`의
  `isComparableSibling`(루트 `RULES.md#z-index` 제외 필터)을 공유 — `ad`/`header`/
  `lock`/`z >= 90000` 프레임의 z를 변조하지 않는다(ad 미지정 z 주입, ad 91000 →
  90000 강등, lock z 변경 결함 해소). (b) lift 판정을 `baseBottom <= 0`에서
  **서로 다른 하위 z 그룹 2개 이상이 shift 후 0으로 뭉개지는지**로 교정 —
  s0=0·s1=1 아래 lockup z=2 같은 배치에서 두 하위 형제가 0으로 뭉개져 children
  순서 의존으로 순서가 역전되던 결함을 제거했다. 단일 그룹의 0 클램프는 다음
  그룹이 1 이상으로 남으므로 lift하지 않는다(verify-lockup-edit 9b/5 계약 유지).
- **검증**: `verify-lockup.mjs` **80/80** (9c 3시나리오/9단언 + 9d 2시나리오/
  7단언 — 제외 규칙 4, 반전 children 순서 하위 형제 바닥). 검출력 실증 — 제외 필터 제거 시 3 FAIL, 바닥
  조건 복원 시 2 FAIL. `verify-lockup-overlap.mjs` **53/53** (T-10/T-14 z=0,
  T-13b 실제 `crossPage` span 내부). 회귀: `verify-lockup-edit` 66/66,
  `verify-document-edit` 55/55, `verify-cross-page-overlap` 6/6,
  `verify-engine-node` 35/35, `verify-engine-dom-free` PASS, vitest 39/39,
  `tsc --noEmit` clean.

#### 5.4.9 lockup 선택 중 비멤버 프레임 선택 불가 결함 (2026-11-15)

- **증상**: 레이아웃 편집 모드에서 lockup이 선택된 상태로 다른(비멤버) 프레임을
  클릭/드래그해도 선택이 바뀌지 않는다.
- **원인**: `LayoutEditController._startDrag`의
  `selectionHasLockupMember && !frameLockup` 조기 return이 **선택 갱신과 드래그
  시작을 함께** 막았다. `layoutEditMode`에서 `LayoutSelectionController._onClick`은
  `isFrameEditable()` 통과 시 조기 return하므로(선택 소유자는 LEC mousedown)
  대체 선택 경로가 없어, §5.4.3에서 추가한 "혼합 선택 드래그 차단" 가드가 선택
  자체를 사망시켰다.
- **수정**: 가드를 드래그 전용으로 좁힌다 — 비-additive는
  `selectLayout(frame)`으로 lockup 선택을 해제하고 그 프레임만 선택한 뒤 단일
  드래그로 진행, additive(Ctrl/Meta)는 혼합 선택 토글만 수행하고 드래그는
  시작하지 않는다(lockup 멤버 개별 이동 금지 — §14.3 DO NOT #1).
- **검증**: `verify-lockup-edit.mjs` **72/72** (테스트 20 추가 — 선택 교체·
  `lockup-selected` 해제·이어진 드래그·Ctrl 혼합 선택). 검출력 실증 — 가드
  원복 시 5 FAIL.

#### 5.4.10 혼합 선택 이동(lockup + 비멤버) (2026-11-15)

- **요구**: lockup과 일반 프레임을 함께 선택했을 때 리사이즈는 lockup을 제외하되
  (기존 `_startResize` 가드), **이동은 함께** 되어야 한다.
- **이전 동작**: `_startDrag`의 혼합 가드(§5.4.9 이전)가 비멤버 앵커 드래그를
  막았고, lockup 멤버 앵커 드래그는 `_activeLockupDrag`만 이동해 비멤버가
  따라오지 않았다. nudge는 `getLockupState()`가 null인 혼합 선택을 무연산으로
  차단했다.
- **수정**:
  1. LEC `_lockupDragUnits` — 드래그 대상(최상위)에 전 멤버가 포함된 lockup을
     유닛 컨텍스트로 캡처(앵커 포함). `_applyLockupMove`를
     `_applyLockupUnitMove(context)`로 분리해 앵커/동반 유닛이 같은 유니온
     스냅·균일 델타·유니온 클램프를 공유한다.
  2. 정규 move rAF에서 앵커 lockup 이동 후 동반 유닛·비멤버를 함께 이동하고,
     비멤버 앵커일 때도 유닛을 이동한다. 개별 이동 루프는 유닛 멤버를 건너뛴다
     (`_isLockupUnitMember`). reparent/크로스페이지는 앵커 유닛만 추종(변경 없음).
  3. `_finalizeDrop` — `_finalizeMixedSelectionTargets`가 앵커 유닛을 제외한
     lockup 유닛을 유니온 규칙으로, 비멤버를 기존 단일 경로로 확정한다.
     `_finalizeFrameDrop`은 reparent 여부를 boolean으로 반환한다.
  4. `EditManager.getSelectedLockupUnits()`(선택 ⊇ 멤버) + nudge 분기 — 혼합
     선택에서 lockup 유닛 균일 델타, 비멤버 개별 델타. 부분 선택 nudge는 차단
     유지.
- **검증**: `verify-lockup-edit.mjs` **84/84** (테스트 21 추가 — 비멤버 앵커
  드래그의 유닛 동반 이동·상대 간격, 멤버 앵커 드래그의 비멤버 동반 이동,
  혼합 nudge 균일/개별). 검출력 실증 — 가드·유닛 캡처·`getSelectedLockupUnits`
  원복 시 11 FAIL(신규 항목 포함).

### 5.5 최종 검증 결과

> 2026-11-14 재실행 기준. 호스트(`apps/cts/layout`) 게이트는 이번 범위 밖이며
> § 5.4.6 시점 기록(아래 "이전 스냅샷")을 유지한다.
> 2026-11-15: `verify-lockup-edit` 94/94 · `tsc --noEmit` clean · vitest 61/61 재확인
> (§ 5.7 혼합 선택 확정·유닛 잠금 수정 포함).

| 게이트 | 결과 |
|---|---|
| `packages/layout-element` `tsc --noEmit` | clean |
| `verify-lockup.mjs` | 80/80 |
| `verify-lockup-edit.mjs` | 94/94 |
| `verify-lockup-overlap.mjs` | 53/53 |
| `verify-document-edit.mjs` | 55/55 |
| `verify-cross-page-overlap.mjs` | 6/6 |
| `verify-cross-page-overlap-node.mjs` | 17/17 |
| `verify-overlap-none.mjs` | 7/7 |
| `verify-image-displayrect-cache.mjs` | 4/4 |
| `verify-engine-node.mjs` | 35/35 |
| `verify-engine-dom-free.mjs` | PASS |
| 패키지 vitest (engine) | 61/61 |

**이전 스냅샷(§ 5.4.6 시점, 2026-11-14)**: `apps/cts/layout` tsc clean,
`verify-lockup.mjs` 59/59, `verify-lockup-edit.mjs` 65/65,
`apps/cts/layout` vitest 16/16, `verify-alt-drag-clone.mjs` 35/35,
`verify-text-click-focus.mjs`/`verify-ime.mjs` ALL PASS,
`verify-engine-node.mjs` 25/25, `snapshot-layout.mjs` byte-identical.

### 5.6 남은 항목

1. **`pnpm --filter layout-element build`** — AGENTS.md 승인 규칙에 따라 미실행.
2. **호스트 구조적 타입 캐스트 제거** — 패키지 재빌드 후 정식 `EditManager`/
   `FrameData` 타입으로 교체.
3. **`verify-lockup-edit.mjs` 확장** — Alt+드래그 복제/붙여넣기 strip/속성 UI
   비활성/히스토리 1스텝을 브라우저 자동화로 추가.
4. **lockup 리사이즈(스케일)** — v1 비목표.

### 5.7 후속 수정 — 혼합 선택 확정·유닛 잠금 (2026-11-15)

혼합 선택(lockup + 비멤버/동반 유닛)과 잠금 토글의 상호작용에서 발견된 6건을
두 뿌리로 정리해 수정했다.

1. **혼합 선택 확정 경로 비대칭** — `e798d06`가 동반 유닛·비멤버 이동을 추가했지만
   `_finalizeDrop`의 lockup 분기는 `no-target`에서만 `_finalizeMixedSelectionTargets`를
   호출했고, ESC는 앵커 멤버만 복원했다.
   - ESC: 모든 drag 대상(동반 유닛·비멤버 포함)을 시작 상태로 복원하고
     `layoutMove(canceled:true)` 발행 (`_restoreFrameToDragStart` 단일 경로).
   - 크로스페이지 rAF: 앵커 유닛 멤버로 한정 — 비멤버·동반 유닛은 추종하지 않는다
     (§14.3 계약). 이전에는 앵커의 cross 판정을 전 drag 대상에 적용해 비멤버의
     선언 좌표가 페이지 경계로 클램프·커밋되고 프리뷰가 잔류했다.
   - reparent 성공/거부: 이동한 대상은 delta로 확정, 이동하지 않은 대상은 복원
     (`_restoreMixedSelectionTargets`). 실측 검출력: 소스 원복 시 ESC 2항·크로스페이지
     1항 FAIL(비멤버 c가 10/80 → -131/330로 이동).
2. **`lock`이 유닛/세션 상태로 모델링되지 않음** — lockup 멤버 개별 잠금이 부분
   선택을 만들고 잠긴 멤버가 끌려갔다.
   - `EditManager.isLockupLocked(uid)` 단일 술어 — `selectLockup`/마키 확장/Tab/
     드래그 진입/`_captureLockupDrag*`/nudge가 유닛 단위로 차단.
   - 트리: 멤버 행 잠금 토글도 유닛 전체 적용, 조상 lock을 `lock`/`lockForced`/
     `draggable`로 상속 미러, 잠긴 행 더블클릭은 텍스트 모드 진입 금지.
   - 호스트: `lock` 이벤트를 dirty/undo로 승격하지 않고(세션 상태 계약, §2.4.2),
     AI 피팅은 `lock` 어트리뷰트 일시 잠금으로 전환.

검증: `verify-lockup-edit` 94/94(신규 10항목 — 혼합 ESC 3·크로스페이지 3·유닛 잠금 4),
`packages/layout-element` vitest 61/61, `apps/cts/layout` vitest 232/232, 양쪽
`tsc --noEmit` clean.

> **5.8에서 전환됨**: 5.7의 "세션 상태 계약"(lock 이벤트를 dirty/undo로 승격하지
> 않음)은 폐기됐다. 현재는 잠금이 문서 상태로 저장되고 dirty/undo 대상이다.

### 5.8 잠금 영속화 — 방안 B (2026-11-15, 사용자 확정)

InDesign `Object > Lock`과 동일하게 `lock`을 **문서 상태**로 승격했다. 5.7의
세션 계약(방안 A)은 폐기하고, 역할(분업 장치)은 유지한다.

- **직렬화**: `FrameEngine.extractData`가 `lock: true`만 방출한다(omit-when-false).
  잠금 미사용 문서의 byte-identity를 보존하고, 저장 JSON에 `lock: false`가
  번지지 않는다(`_rawData`의 `lock || undefined`와 일치).
- **저장**: `getPageData`가 사용자 잠금을 유지한다(`stripLocksDeep` 삭제).
  역할이 강제한 잠금(`viewer` 전체, `layout`/`template`의 `ad`·`header` 서브트리)만
  `stripRoleForcedLocks`로 제거한다 — 강제 잠금은 로드 시 재계산되는 파생 상태라
  저장하면 다른 역할 세션에 사용자 잠금처럼 새어든다. **역할 적용 전 원본에서
  잠겨 있던 프레임은 `preserveLockIds`로 복원**하므로, ad/header 편집자가 설정한
  잠금이 layout 저장에서 유실되지 않고 viewer(강제 전체) 저장도 원본 잠금만 남긴다.
  잠금 변경은 dirty/undo 대상이며, lockup 유닛 토글은 rAF로 coalesce해 부분 잠금
  중간 상태가 undo 스택에 남지 않는다.
- **역할 우선순위** (`applyRoleToDocumentData`): `viewer` 전 프레임 강제 잠금 /
  `layout`·`template`은 페이지 직속 `ad`·`header` 서브트리만 강제하고 나머지는 저장값
  유지 / `header`·`ad`는 해당 역할 프레임만 남기고 저장값 유지. 역할이 강제한 잠금은
  저장값을 이기고, 강제 대상이 아닌 사용자 잠금은 문서와 함께 이동한다. 트리 모델의
  `lockForced`도 같은 범위(페이지 직속 보호 role + viewer 전체 + 조상 상속)를
  미러한다 — 비보호 부모 아래 중첩 ad/header는 사용자 잠금이다.
- **일시 잠금**(AI 피팅)은 `lock` 어트리뷰트 경로 유지 — 문서 데이터에 포함되지
  않는다. 피팅 종료 시 1회 문서 레이아웃으로 엔진의 실제 잠금 상태를 재동기화한다
  (transient 구간에 전체 레이아웃이 실행된 경우의 잔류 방어).

검증: `verify-lockup-edit` 96/96(잠금 저장 방출/omit 2항 추가) ·
`verify-document-edit` 55/55 · `verify-lockup` 80/80 · `verify-engine-node` 35/35 ·
`verify-frame-visibility-browser` 57/57 · 엔진 vitest 65/65(`frame-lock.test.ts` 4항
신규) · `apps/cts/layout` vitest 246/246 · 양쪽 `tsc --noEmit` clean.

#### 5.8.1 전문 리뷰(Oracle/Explore) 보정

- **부분 잠금 undo 제거**: lockup 유닛 잠금이 프레임별 이벤트를 연속 발화해 첫
  멤버만 잠긴 중간 스냅샷이 undo에 남던 문제 — `lock` 이벤트의 스냅샷을 rAF로
  coalesce해 1스텝으로 기록.
- **강제 대상 내 사용자 잠금 보존**: `ad`/`header` 편집자가 설정한 잠금이 layout
  저장에서 유실되던 문제 — 역할 적용 전 원본의 잠금 id(`preserveLockIds`)를
  `stripRoleForcedLocks`가 복원. viewer 저장도 원본 잠금만 남긴다(pressed 페이지
  저장이 전체 잠금을 지우던 경로 포함).
- **트리/역할 범위 일치**: `lockForced`를 `applyRoleToDocumentData`와 같은 페이지
  직속 범위로 정렬(비보호 부모 아래 중첩 ad/header는 사용자 잠금), span-inbound
  스냅샷에 조상 lock 상속을 추가.
- **토글 판정 단일화**: lockup 헤더/멤버 토글이 모두 DOM 실제 잠금을 기준으로
  방향을 결정(pageData 지연 구간 오판 방지).
- **AI 일시 잠금 잔류 방어**: 피팅 종료 시 1회 문서 레이아웃으로 엔진 잠금 상태
  재동기화(transient 구간 전체 레이아웃 실행 대비).
- **문서**: `AGENTS.md` extractData `lock ?? false` 잔재, FRAME_HISTORY 5.7 세션
  계약, migration 문서의 "lock 미제거" 서술 정정.

후속 Low 보정(2차 리뷰):
- `isLockupLocked`가 멤버 자신의 `lock`뿐 아니라 **조상 프레임 lock**까지 판정
  (`_isFrameOrAncestorLocked`) — 트리 `ancestorLocked` 상속과 일치.
- `_applyLockSideEffects`가 잠그는 프레임이 lockup 소속이면 **유닛 전체를 선택
  프룬** — API `setFrameLock(['frame-a'], true)` 직접 호출에서도 부분 선택 차단.
- 프레임 트리 Shift 범위 선택이 펼친 lockup 멤버 행에 걸쳐도 **유닛 전체 id**로
  확장하고 잠긴 유닛은 제외 — 범위 선택 부분 선택 차단.
- (`handleFramePropertyChange`의 lock 분기 위치는 보정하지 않음 — lock setter가
  `_lock`을 먼저 반영한 뒤 이벤트를 발화하므로, 텍스트 디바운스를 먼저 flush해도
  스냅샷은 이미 lock을 포함해 히스토리가 분리되지 않는다. 다른 mutation과 동일한
  coalesce 동작.)

---

## 6. z-order 엔진 소유화 이력 (2026-11-13)

> **현재 계약**: 엔진 `ENGINE.md` § 14.5(걸침 z 정합)·§ 15.6.5(z 재정렬) ·
> 이벤트 `EDITING_EVENTS.md` § 20(`zOrderChange`) · 규칙 `RULES.md` § 6.4(패키지)·
> 루트 `RULES.md`#z-index · 호스트 `apps/cts/layout/ARCHITECTURE.md`.
> 본 절은 근거(why)·설계 편차·재작업 기록만 보존한다.

### 6.1 배경·범위

프레임 겹침 순서(z-order) 4명령(맨 앞/앞/뒤/맨 뒤)의 **정책 계산이 전부 UI**
(`apps/cts/layout/.../layout-editor-utils.ts`의 `applyZIndexOrderChange`/
`applyLockupZIndexOrderChange`)에 존재했다. 엔진은 `LayoutFrameElement.zIndex`
setter(숫자 대입 원시)만 제공했다. 이로 인한 결함:

1. **규칙 이중 유지보수**: lockup 공유 z, role 예약 밴드(ad=91000/header=91001),
   `Z_INDEX_MAX_LAYOUT=90000` 클램프, lock/예약 제외 필터를 UI가 엔진 규칙과 중복.
2. **이중 undo 스냅샷**: `frame.zIndex = …` 대입마다 setter가
   `framePropertyChange`를 동기 발행 → UI가 즉시 `pushSnapshot(중간 상태)`. 다중
   프레임 재정렬 시 첫 대입의 중간 상태가 undo 스택에 잔존.
3. **걸침 비소유 면 무시**: 형제 비교가 소유 면 `parent.items`로 한정 → 걸친
   면(상대면) 프레임과 순서 불일치. z 변경 후 `DocumentEngine.layout()` 미실행 →
   `crossPageInbound[].zIndex`/foreign overlay 쌍이 stale(**T7 위반**).
4. **DO NOT#11 위반**: `applyCrossPagePatch`가 `zIndex: Math.max(1, frame.zIndex)`
   로 저장 z 강제 변형.

목표: UI는 `reorderSelectedLayouts`/`applyCrossPageSpan` 시맨틱 호출만 남기고,
정책 계산·규칙·원자성·이벤트 발행을 엔진으로 이전. 비목표: undo/history 스택의
엔진 이전(호스트 `use-editor-history.ts` 유지), 인쇄 z-공간 비대칭 통일.

### 6.2 구현 페이즈

| Phase | 범위 | 결과 |
|---|---|---|
| 1 | 엔진: `engine/z-order.ts`(`buildZOrderDocument`), `engine/cross-page-transition.ts`, `edit-manager.ts` 3 API(`reorderSelectedLayouts`/`normalizeSpanZ`/`applyCrossPageSpan`), 타입, `zOrderChange` 이벤트, vitest 인프라 | 완료 |
| 2 | 호스트: 핸들러 경량화, `zOrderChange` 리스너, 레거시 제거, `mutation-batch.ts` | 완료 |
| 3 | 문서: ENGINE/EDITING_EVENTS/EDITING_LAYOUT/RULES/AGENTS/ARCHITECTURE | 완료 |

### 6.3 설계 대비 편차·구현 결정

1. **`normalizeSpanZ` 입력 확장**: 설계는 `string`이었으나 `string | readonly
   string[]`로 확장 — 다중 선택 걸침 확장을 프레임별 N회 커밋/N 이벤트가 아닌
   1회 커밋·1회 이벤트로 처리.
2. **shift 프리미티브 일반화**: `shiftAllUp: boolean` → `shiftUpFrom: number`
   (`z >= shiftUpFrom` 형제 전부 +1). 단조 변환이라 형제 간 상대 순서 보존,
   `z=0` 바닥을 건드리지 않는다.
3. **`applyCrossPageSpan` 신설**: 걸침 전환 경로의 엔진 소유화 진입점 —
   descriptor 조립(생성/확장/축소/해제) + `bring-to-front` 배치를 **1회 커밋**에
   흡수. `normalizeSpanZ`는 "커밋된 descriptor의 z만 정합"하는 저수준 API로 잔존
   (호스트는 `applyCrossPageSpan`만 호출).
4. **tie-break 전 방향 확대**: `bring-to-front`(및 `send-to-back`)뿐 아니라
   `bring-forward`/`send-backward`도 동률(tie)을 `±1 + shiftUpFrom`으로 해소.
5. **테이블 셀 지원**: `indexFrames`/`cloneFrame`이 `TableData → tr → td →
   FrameData`를 순회 — 기존 UI의 `parent.items`(td 포함)와 패리티. 셀 id를 부모
   키로 사용.
6. **양방향 걸침 스코프**: `collectInvolvedPages`가 고정점 확장 — 대상 자신이
   span이 아니어도 대상 면을 덮는 span의 관여 면 합집합을 형제 집합에 포함.
7. **`mutation-batch.ts`**: `applyPopoverFrameStyle` 배치 구간에서
   `framePropertyChange` 스냅샷을 억제해 1명령=1스냅샷을 보장. 명시적 `zIndex`
   입력은 `placement:'preserve'`로 사용자 값 우선.

### 6.4 재작업 이력

#### 6.4.1 1차 검증 에이전트 리뷰 반영

- **P0-1 동률 z 무연산**: `computeStep` `bring-to-front`가 `current > max ?
  current : max + 1`로 tie-break — 기본값 `z=0`/면별 동률에서 상대면 회피가
  무연산으로 불발되는 회귀 방지.
- **P0-2 단방향 스코프**: `collectInvolvedPages` 고정점 확장으로 상대면(비소유
  면) 프레임 재정렬 시 걸침 프레임을 형제 집합에 포함.
- **P1-1 테이블 셀 누락**: `indexFrames`/`cloneFrame`에 `TableData` 순회 추가.
- **P1-2 undo 2스텝**: `mutation-batch.ts` 도입으로 중간 스냅샷 억제.
- **규칙 정리**: `ribbon/shared.ts` pass-through 재수출 제거(4개 소비처
  `layout-element` 직접 import), `ZOrderChangeGroup`/`ZOrderChangeEventDetail`
  `type` 전환, `_dispatchZOrderChange` `private`, 구조적 캐스트 제거.
- **테스트 보강**: 동률/양방향/테이블/클램프/다중선택/`foreignOverlays`/
  `crossPagePrintSnippets` 시나리오 추가.

#### 6.4.2 잔여 비목표 구현

- **`send-to-back` 하단 클램프**: 최하단 형제 `z=0`이면 음수 클램프 동률 →
  `shiftUpFrom:0`(전체 +1)으로 대상을 0에 놓고 상대 순서 보존.
- **걸침 전환 경로 엔진 소유화**: `buildCrossPageTransitionDocument` +
  `EditManager.applyCrossPageSpan` — 호스트 `applyCrossPagePatch` 제거.

#### 6.4.3 forward/backward 동률·밀집 해소

- `computeStep`이 `tied`(같은 z 형제)를 swap보다 먼저 판정:
  - `bring-forward` tied → `newZ = currentZ+1`, `shiftUpFrom: currentZ+1`.
  - `send-backward` tied → `newZ = currentZ`, `shiftUpFrom: currentZ`.
  - 밀집(틈 없음)이어도 단조 shift라 상대 순서 보존.

#### 6.4.4 2차 검증 리뷰(경미·문서)

- 루트 `RULES.md`#z-index: `normalizeSpanZ` → `applyCrossPageSpan`(호스트 진입점)
  정정, 두 API 관계 명시.
- `editor-ribbon.tsx`: 인라인 union → `ZIndexOrder` 타입.
- `verify-engine-node.mjs`: `buildCrossPageTransitionDocument` DOM-free 검증 추가.
- §12.4 후속과제(동일부모 다중선택 그룹 이동) 기록.

### 6.5 최종 검증 결과

| 게이트 | 결과 |
|---|---|
| `packages/layout-element` `tsc --noEmit` | clean |
| `apps/cts/layout` `tsc --noEmit` | clean |
| `packages/layout-element` vitest | 39/39 (`z-order` 29 · `z-order-engine` 4 · `cross-page-transition` 6) |
| `apps/cts/layout` vitest | 173/173 |
| `verify-engine-node.mjs` | 35/35 (Test 7 z-order · Test 8 cross-page-transition) |
| `verify-engine-dom-free.mjs` | PASS (정적 감사) |
| `pnpm --filter layout-element build` | 성공 (dist 재생성) |

### 6.6 남은 항목

1. **인쇄 z-공간 비대칭**: 페이지 인쇄 아이템 z=선언 vs 스니펫 z=renderZIndex가
   `buildDrawUnits` 단일 정렬 공간에 섞임 — renderZIndex 통일 권장.
2. **undo/history 스택의 엔진 이전**: 현재 호스트(`use-editor-history.ts`) 소유.
3. **동일부모 다중선택 forward/backward 그룹 이동**: 비-lockup 다중선택에서
   `bring-forward`/`send-backward`는 순차 독립 처리(레거시)라 net no-op 가능 —
   "선택 집합 그룹 이동" 의미론 필요 시 재설계.
4. **브라우저 undo 통합 테스트**: `zOrderChange` 1회 + 호스트 단일 스냅샷 경로는
   코드 정합으로 확인했으나, jsdom CSSOM 제약으로 자동화된 undo-stack 통합
   테스트는 미착수(Playwright 하네스 후속).

## 7. 같은 부모 z 재정렬(reposition) 이력 (2026-11-14)

> **현재 계약**: 엔진 `ENGINE.md` § 15.6.5(reposition) · 이벤트
> `EDITING_EVENTS.md` § 20(`order:'reposition'`) · API `API.md` "Frame Lockup API"·
> 호스트 명세 `apps/cts/layout/ARCHITECTURE.md` "Frame Tree Panel". 본 절은
> 근거·구현 결정·검증 기록만 보존한다.

### 7.1 배경·범위

프레임 트리 패널(R10)의 같은 계층 DnD 정렬을 위해, 기존 4방향 명령
(`reorderSelectedLayouts`)과 별개로 **위치 기반 삽입**(before/after)이 필요했다.
기존 `buildZOrderDocument`는 방향(맨 앞/앞/뒤/맨 뒤) 기반 스왑·shift라,
"특정 형제의 바로 앞/뒤로"라는 앵커 삽입 의미론을 표현하지 못한다. 정책 계산을
호스트에 두면 `RULES.md`#z-index 소유권을 위반하므로, 엔진 순수 함수
`buildRepositionDocument` + `EditManager.reorderLayoutsToPosition`으로 이전했다.

### 7.2 구현 페이즈

| Phase | 범위 | 결과 |
|---|---|---|
| 1 | `ZIndexOrder`에 `'reposition'` 확장, `engine/z-order.ts`에 `buildRepositionDocument`(순수 함수) + `RepositionAnchor`/`RepositionError`/`RepositionSuccess`/`RepositionResult` 타입 | 완료 |
| 2 | `edit-manager.ts` `reorderLayoutsToPosition` — `reorderSelectedLayouts` 패턴 재사용(빌더 호출 → 커밋 → `zOrderChange` 1회) | 완료 |
| 3 | vitest `z-order` 스위트 확장(명세 §12.2 케이스 1~10) + 4개 문서 갱신 | 완료 |

### 7.3 설계 대비 편차·구현 결정

1. **no-op 판정 위치**: 빌더의 오류 코드 union은 스펙상 고정이라 no-op을
   오류 리터럴로 표현할 수 없다. 빌더가 no-op(현재 위치와 동일 삽입)을 내부
   감지해 **빈 `zBefore`/`zAfter`**로 반환하고, 매니저가
   `Object.keys(zBefore).length === 0`일 때 커밋·이벤트 없이 `false`를 반환한다.
   이렇게 하면 동률 z(`[a,b,c]` 모두 `z=0`에서 `b`를 `c` 앞에 놓기)에서도 순서가
   변하지 않는 삽입을 무연산으로 잡는다.
2. **유닛 정렬 키**: 비교 가능 형제를 "lockup 유닛 또는 단일 프레임" 단위로
   묶고 `(declaredZ, domIndex)` 오름차순(뒤→앞)으로 정렬한다. `domIndex`는 첫
   멤버의 후보 배열 인덱스로, 동률 z tie-break를 결정적으로 만든다.
3. **걸침 스코프 재사용**: 면 직속 부모면 `collectInvolvedPages`를 그대로
   재사용해 관여 면 합집합으로 비교 집합을 확장한다(§ 6.3-6 양방향 스코프와 동일).
4. **shift 프리미티브 재사용**: `shiftUpFrom(threshold)` 의미론을 유닛 단위
   `shiftRepositionUnitsUp`으로 재현한다(단조 변환이라 형제 상대 순서 보존).

### 7.4 최종 검증 결과

| 게이트 | 결과 |
|---|---|
| `packages/layout-element` `tsc --noEmit` | clean |
| vitest 전체 | 49/49 (`z-order` 39 · `z-order-engine` 4 · `cross-page-transition` 6) |
| `verify-engine-node.mjs` | 35/35 |
| `verify-engine-dom-free.mjs` | PASS |
| `verify-lockup.mjs` | 80/80 |

### 7.5 후속 반영·남은 항목

1. **호스트 연결 — 완료(2026-11-14)**: `FrameTreePane` DnD 드롭 핸들러가
   `reorderLayoutsToPosition`을 호출하며, 호스트는 pushSnapshot/이벤트를 발행하지
   않는다(명세 § 10.6). 시각 삽입선(위=z 높음)과 엔진 `before`/`after`(아래=z 낮음)는
   반대 좌표계이므로 호스트에서 매핑한다.
2. **패키지 빌드 — 완료(2026-11-14)**: 사용자 승인 후
   `pnpm --filter layout-element build`로 dist를 재생성했다(명세 § 10.7).
3. **브라우저 undo 통합 테스트 — 미착수**: `zOrderChange` 1회 + 호스트 단일 스냅샷
   경로는 코드 정합으로 확인했으나 jsdom CSSOM 제약으로 자동화하지 않았다
   (§ 6.6-4와 동일).

## 8. z 포화 가드·정리 커맨드 이력 (2026-11-14)

> **현재 계약**: `ENGINE.md` § 15.6.5(포화 가드·normalize) · 이벤트
> `EDITING_EVENTS.md` § 20(`order:'normalize'`) · API `API.md` "Frame Lockup API".

### 8.1 배경

`reposition`의 상향 shift는 비교 가능 형제(`zIndex < 90000`)만 대상으로 하므로
`90000` 초과는 불가능하지만, **89999 → 90000 도달** 시 해당 유닛이
`isComparableSibling`에서 제외되어 이후 재정렬에서 영구히 빠지는 포화가
발생할 수 있었다. zIndex 속성 UI가 `0..90000` 입력을 허용하므로 가져온 문서·
수동 입력에서도 도달 가능하다. 또한 반복 재정렬로 z가 밀집되면 shift 대상이
넓어져 diff·undo가 커지는 단편화가 누적된다.

### 8.2 구현

1. **포화 가드**: 재정렬 z 상한을 `Z_INDEX_MAX_LAYOUT - 1`(89999)로 두고,
   상향 shift가 상한을 넘으면 삽입 지점 아래 구간을 −1 하는 하향 shift로
   대체한다. 양쪽 모두 불가하면 `'z-overflow'`(무커밋). 일반(비포화) 경로는
   종전과 동일하다.
2. **명시 정리 커맨드**: `buildNormalizeZOrderDocument` +
   `EditManager.normalizeZOrder(parentId?)`. 앵커(lock/role 예약/예약 z) 고정,
   앵커 구간별 연속 z 압축, lockup 원자성, `children` 순서 불변, 무변경 시
   `null`/`false`. 성공 시 문서 1회 커밋 + `zOrderChange('normalize')` 1회.
   자동 정리는 채택하지 않았다 — 다수 프레임 z 재작성은 diff·undo를 키우고
   사용자가 지정한 z 간격을 조용히 지우며, 고정 앵커와의 순서를 항상 보존하는
   전역 압축은 불가능하다.

### 8.3 검증

| 게이트 | 결과 |
|---|---|
| `pnpm tsc --noEmit` | clean |
| vitest | 61/61 (`z-order` 51 · `z-order-engine` 4 · `cross-page-transition` 6) |
| `verify-engine-node.mjs` | 35/35 |
| `verify-engine-dom-free.mjs` | PASS |
| `verify-lockup.mjs` | 80/80 |

신규 케이스: 포화 가드 5건(중간·최상단·최하단, 하향 대체/거부), 정리 7건
(압축·앵커·동률 스킵·lockup 원자·parent 스코프·예약 z·중첩).

---

## 9. Frame visibility (표시/숨김) 이력 (2026-11-14)

### 9.1 배경

설계 문서(현재 `docs/ENGINE.md` §16 · `docs/EDITING_LAYOUT.md` §15 ·
`docs/TEXT_ENGINE.md` §28.7 · `docs/EDITING_EVENTS.md` §9.1로 흡수)의 P1~P5를
단일 릴리스로 구현했다. 숨김은 **문서에서 잠시 제외**하는 의미론이며
`lock`(편집만 차단)과 독립적으로 공존한다. 데이터는 `FrameData.visible`(기본 `true`,
**omit-when-true**) 하나이고, 제외는 5개 소비 지점의 게이트로만 수행한다 —
(a) DOM `display` (b) `printPostData` 조립 (c) 오버랩 대상 열거 (d) 스레드 체인 배치
(e) 편집 predicate. 엔진 트리·`children`·DOM 구조는 불변이다 (V-1).

### 9.2 구현 범위

| 페이즈 | 내용 |
|---|---|
| P1 | `FrameData.visible`·`FrameEngine.visible`(+omit-when-true 정규화), `printPostData` 상단 가드, `PageEngine` 방어 continue, `overlayElements` 후보 필터(`overlay-filter.ts`), `crossPagePrintSnippets` 스킵, `_applyStyle` display 토글 |
| P2 | `_isFrameOrAncestorHidden`/`_isAncestorHidden` predicate 배선(선택·편집·텍스트/이미지 진입), LEC 사설 사본 + reparent 컨테이너 게이트, place-gun/insert/thread-link/td `locked` 우회 게이트, `_applyVisibilitySideEffects`(선택 프룬·blur·드래그 취소·`editable-layout` 재적용), `EditManager.setFrameVisibility`, `framePropertyChange` `'visible'`(boolean 유니온), React `LayoutFrameProps.visible` |
| P3 | `StoryLayoutOptions.skiptextFrameIds` + `_layoutOneThread` 숨김 스킵(0자 clamp 배치 — 소비 0/tail=시작점), `PageEngine.collectHiddenTextFrameIds`, 토글 시 스레드 재배치, 커넥터 숨김 세그먼트 생략 |
| P4 | 사이드바 프레임 탭 눈(Eye) 토글 — 모델 `visible` 파생(lockup 전멤버 AND, span-inbound 소유면 상태), 행 버튼·숨김 행 `opacity-60`, lockup 헤더 일괄 토글 |
| P5 | 검증 스크립트·문서 갱신 |

### 9.3 설계 대비 확정 편차

1. **오버랩 캐시 무효화를 위해 `_generation`을 올린다.** 흡수 전 설계 문서 §3.1은 "기하는
   불변이라 `_generation`을 올리지 않는다"고 적었으나, 형제 `overlayElements` 캐시가
   형제 generation 합계를 키로 쓰므로 가시성 변경을 generation에 반영하지 않으면
   숨김 이미지 주위의 워프 갭이 해제되지 않는다 (V-4 위반). `FrameEngine.visible`
   setter와 `data` setter의 cacheInvalidating 조건 모두 가시성 변화를 포함한다.
2. **스레드 숨김은 `textContent` 소거 대신 0자 clamp 배치로 처리한다.** head
   `textContent`가 story 소스로 쓰이는 경로(`thread.content` 부재)에서 숨김이 story를
   소실시키지 않도록, `tailClampFrom = contentFrom`으로 배치를 0자에서 끊는다. 결과는
   "소비 0 + tail=시작점"이며 story 데이터·소속은 무변경이다 — `release-thread-frames`의
   `keepMembership` 옵션은 불필요해 추가하지 않았다.
3. **숨김 스킵 집합은 배치 입력 시그니처에 포함한다.** `_threadInputUnchanged`는
   `textContent`·`contentFrom`만 비교하므로 토글을 감지하지 못한다. `_skipSigByThread`
   서명 비교가 토글 시 재배치를 강제한다.
4. **`visible`은 HTML attribute가 아니다.** `observedAttributes` 미변경, `HTMLElement.hidden`
   미사용 (UA `display:none`이 host 인라인 display에 약함).
5. **사이드바 숨김 행의 삭제 버튼은 렌더를 유지하지만 삭제는 선택 경로에 종속된다.**
   숨김 프레임은 선택 불가(R-V5)이므로 `selectLayoutExclusive`가 `false`를 반환하면
   확인 요청이 발행되지 않는다 — 행 클릭·삭제 모두 무해한 no-op이다.

### 9.4 검증

| 게이트 | 결과 |
|---|---|
| `packages/layout-element` `pnpm tsc --noEmit` | clean |
| `apps/cts/layout` `pnpm tsc --noEmit` | clean (dist d.ts 재생성 후) |
| `scripts/verify-frame-visibility.mjs` | 34/34 (V-1 바이트 왕복·V-2 이미지/표 셀·V-12 복제·걸침 foreign overlay 포함) |
| `scripts/verify-frame-visibility-browser.mjs` | 57/57 (V-4~V-9·V-11~V-13 + 면 걸침 상대 면 DOM 재래핑·크로스페이지 연결선·다중 스토리 컨테이너) |
| vitest (layout-ui frame-tree 3 파일) | 47/47 |
| `verify-engine-node.mjs` · `verify-engine-dom-free.mjs` | 35/35 · PASS |
| `verify-threading.mjs` · `verify-thread-link.mjs` · `verify-thread-blank-lines.mjs` | 165 · 60 · 24 |
| `verify-lockup.mjs` · `verify-lockup-edit.mjs` | 80 · 66 |
| `verify-document-edit.mjs` · `verify-alt-drag-clone.mjs` | 55 · 35 |
| `verify-cross-page-overlap.mjs` · `verify-cross-page-threading.mjs` | 6 · 17 |
| `verify-thread-link-drag.mjs` · `verify-thread-connector.mjs` · `verify-thread-port.mjs` | ALL PASS |
| `verify-caret-parking.mjs` · `verify-image-edit-mode.mjs` | 50 · 64 |

신규 케이스: omit-when-true·왕복 4건, print 제외 9건(이미지·표 셀 포함), round-trip
6건, 오버랩 제외 2건, 걸침 스니펫 2건, 스레딩 재분배 4건, 복제 3건 / 브라우저 — 화면
제외 5건, 클릭 투과 2건, 이벤트 차단 11건(Tab·마키 포함), 토글 정리 8건, 오버랩
리플로우 3건, 스레드 동적 토글 3건, 면 걸침 상대 면 DOM 재래핑 3건, 크로스페이지
연결선 4건, 다중 스토리 컨테이너 2건, Alt+드래그 복제 2건, lockup 3건, undo 5건,
런타임 에러 0.

후속 메모 반영: `overlay-filter.ts`의 `TransientOverlay` 미제공 주석을 위임 구현에
맞게 정정했고, `_requestThreadRelayoutForVisibility`의 조기 `return`을 제거해 한
컨테이너에 서로 다른 스토리의 문단이 있어도 전 스토리가 재배치 예약된다(마이크로태스크
합산). 브라우저 검증이 예약 소스 집합(`tca`,`tcb`)을 직접 확인한다.

후속 검증 중 `verify-cross-page-render-browser.mjs`의 G-5 2건은 **HEAD 워크트리에서도
동일하게 실패하는 사전 실패**로 확인했다(본 기능 변경과 무관 — 스팬 z=0 픽스처의
foreign 쌍 조건). 사전 실패는 별도 기록하며 본 이력의 수용 기준에는 포함하지 않는다.

브라우저 검증에서 발견·수정한 결함 1건: 숨김 토글 시 선택 프룬이
`_pruneUnselectableSelections`의 "포커스된 프레임 보존" 예외(`_lastFocusedFrame`
폴백)에 걸려 숨김 프레임이 선택에 남았다. `_applyVisibilitySideEffects`가
`_lastFocusedFrame`을 끊고 `_pruneSelectionsInSubtrees`로 포커스 예외 없이
프룬하도록 보완했다.

### 9.5 검증 보고서 대응 (2026-11-14 후속)

외부 검증 보고서의 항목을 코드로 재확인해 다음과 같이 처리했다.

| 보고 항목 | 판정 | 조치 |
|---|---|---|
| 스레드 숨김 해제 후 화면 빈칸 (V-9) | **확인 — 실제 결함** | `flushThreadRelayout`에 `renderSources` 추가. 가시성 토글은 `requestThreadRelayout(id, true, true)`로 소스도 재렌더한다. 브라우저 V-9(DOM↔엔진 글자 수 일치)가 회귀를 잡는다. |
| 스레드 중간 숨김 시 경계 금칙 교정 실패 | **확인** | `_boundaryCorrection`의 상대를 직전 **가시** 프레임으로 탐색하고, 교정으로 이동한 시작점을 사이 숨김 프레임들에 재적용한다. |
| 걸침·foreign overlay가 숨김을 무시 (V-4) | **확인** | `TransientOverlay.visible` 소스 위임 + `overlayElements` 상위 오버레이 경로에도 `visible` 필터. 문서 범위 `refreshAllTextFrameOverlays`로 상대 면 문단 재래핑. Node #9가 검증. |
| 문서 레벨 스레드 연결선 숨김 미가드 | **확인** | `LayoutDocumentElement.refreshThreadConnectors`에 프레임/조상 숨김 가드, 페이지·문서 연결선 모두 조상 숨김 판정. `visible` 세터가 연결선을 즉시 갱신. 호스트 `threadRevision`도 `visible`에서 갱신. |
| 페이지 전체 문단 재렌더(`_rerenderPageTextFrames`) | **확인 — 성능 계약 위반** | 제거. `refreshAllTextFrameOverlays`가 반환하는 실제 재래핑 문단 id만 `markStructureChangedAndFlushRender`한다. |
| 표 셀 관통 조상 숨김 판정 누락 (LEC) | **확인** | `_isFrameOrAncestorHidden`가 `<td>`를 넘어 DOM 조상 체인 전체를 순회. |
| Lockup 부분 숨김 토글 불능 | **불일치 — 코드에 없음** | 현 구현은 `setFrameVisibility(targetIds, !node.visible)`로 묶음 행 상태를 사용한다(첫 멤버 상태 아님). 보고서가 참조한 `!frame.visible`/`LockupTreeItem`은 현재 코드에 존재하지 않는다. |
| V-1 `snapshot-layout.mjs` 미수행 | **부분 불일치** | 세션에서 HEAD 워크트리 대비 snapshot diff 0을 확인했고, 스크립트에는 표시 문서 직렬화 **바이트 왕복 동일** 검사를 추가했다. |
| V-11/V-13 매트릭스 설명 | **불일치** | V-11은 lockup 부분 숨김 선택 제외, V-13은 문서 data 복원(undo 경로)으로 구현·검증되어 있다. |

후속 검증: Node 34/34, 브라우저 48/48, `verify-threading` 165, `verify-thread-link` 60,
`verify-thread-link-drag`/`connector`/`port` ALL PASS, `verify-lockup-overlap` 53,
`verify-cross-page-*` 17/14/17, `verify-alt-drag-clone` 35, `verify-image-edit-mode` 64,
`verify-caret-parking` 50, layout-ui vitest 47/47 (전체 220).

### 9.6 검증 시나리오 ID (흡수 전 설계 문서 §12 승계)

| ID | 계층 | 기대 |
|---|---|---|
| V-1 | Node | 표시 문서 직렬화 byte-identity (omit-when-true) |
| V-2 | Node | `printPostData` 제외 — 중첩·표 셀 내부·이미지·테두리/배경 |
| V-3 | Node | 숨김 걸침 `crossPagePrintSnippets` 0건 |
| V-4 | Browser | 화면 제외 — host `display:none`, 하위 미페인트, 상대 면 재래핑 |
| V-5 | Browser | 클릭 투과 — 숨김 상단 클릭이 하단 프레임 선택 |
| V-6 | Browser | 이벤트 차단 — 드래그·리사이즈·편집 진입·호버·Tab·마키 제외 |
| V-7 | Browser | 토글 정리 — 선택 프룬·포커스 blur·`layoutSelectionChange` 1회 |
| V-8 | Browser | 오버랩 재유동 — 워프 갭 소멸, 재표시 복원 |
| V-9 | Node+Browser | 스레드 재분배 — 숨김 mid 0자, 재표시 DOM↔엔진 일치 |
| V-10 | Node | 데이터 round-trip — `visible:false` 보존·구조 불변 |
| V-11 | Browser | lockup 상호작용 — 부분 숨김 멤버 선택 제외, 데이터 유지 |
| V-12 | Node+Browser | 복제(Alt+드래그) 숨김 보존 |
| V-13 | Browser | undo — 문서 `data` 복원으로 표시 상태 복구 |

검증 스크립트·항목 수는 §9.4 및 `scripts/README.md` 참조.

## 10. Frame lock 토글 (사이드바 잠금 컬럼) 이력 (2026-11-15)

### 10.1 배경

`lock`은 `FrameData.lock`(omit-when-false)으로 저장되고 편집 predicate만 차단하는
상태였으나, 런타임에 바꾸는 공개 수단이 없었다(sidebar 잠금 컬럼은 표시 전용).
앱이 잠금을 토글하려면 (a) `pageData` 재동기화 신호 (b) 선택/포커스 정리
(c) `editable-layout` 재적용이 한 번에 필요하다.

### 10.2 구현 범위

| 항목 | 내용 |
|---|---|
| `LayoutFrameElement.lock` setter | 엔진 데이터 동기화 → `EditManager._applyLockSideEffects` → `framePropertyChange { property:'lock' }`. 값 동일 시 무발생 |
| `EditManager._applyLockSideEffects` | 가시성과 동일한 정리 본문을 `_resetEditStateInSubtrees`로 공통화(제스처 취소·포커스 blur·`_lastFocusedFrame` 해제·선택 프룬·`editable-layout` 재적용) |
| `EditManager.setFrameLock(frameIds, locked)` | 사이드바 공식 진입점. 프레임별 setter 경유, 불명 id 스킵, 무변경 `false` |
| `FramePropertyName` | `'lock'` 추가 (`EDITING_EVENTS.md` §9.1) |
| `FrameData` 주입 경로 | `data` setter는 setter를 거치지 않고 `_lock`/`[lock]`을 직접 반영 — 대량 주입 중 이벤트 폭주 방지 |

### 10.3 앱 정책 (강제 잠금)

강제 잠금은 엔진이 아니라 `apps/cts/layout`의 `applyRoleToDocumentData`가 부여한다.

| 편집 모드 | 잠금 해제 금지 대상 |
|---|---|
| `layout` / `template` | `ad`·`header` 역할 프레임과 그 서브트리 (`PROTECTED_ROLES`) |
| `viewer` | 모든 프레임 |
| `header` / `ad` | 없음 — 룰이 해당 역할만 남기고 전부 잠금 해제한다 |

사이드바는 `FrameTreeNode.lockForced`(자신 또는 조상 역할이 강제 대상)로 토글을
비활성화하고, 강제가 아닌 프레임만 `setFrameLock`을 호출한다. lockup 헤더 행은
전 멤버 일괄이며 멤버 중 하나라도 강제면 비활성화한다. 걸침 유입 행은 소유면
프레임 id로 적용한다(가시성 토글과 동일 규칙).

## 11. 지면 DocumentData 전환 이력 (2026-11-02 ~ )

> **문서 성격**: 지면(면) 플로우를 단일 `PageData`에서 다중 페이지 `DocumentData`로
> 전환한 작업의 **이력·함정·재발 방지 기록**이다. **현재 계약의 권위는 정본 문서**가
> 갖는다 — 데이터/정규화는 `API.md` "DocumentData"·"normalizeDocumentData", 페이지
> 배치·인쇄는 `ENGINE.md` § 14, 편집은 `EDITING_LAYOUT.md`·`EDITING_INSERT.md`,
> 앱 파이프라인은 `apps/cts/api/ARCHITECTURE.md`·`apps/cts/layout/ARCHITECTURE.md`·
> `apps/pdf-gen/docs/press-pdf-generation.md`를 참고한다.

### 11.1 배경·범위

- 변경 전: 지면 1개 = `PageData` 1개(파일 1개). API `PageLayout`/`PageLayoutAd`,
  layout-ui `<LayoutPage>`, pdf-gen `PageEngine.create(pageData)`가 단일 페이지를 전제했다.
- 변경 후: `DocumentData.pages[]`가 실제 면의 단일 소스. 전환 당시에는 단일 페이지
  (`pages` 원소 1개)로 시작했고, 다중 페이지는 `pages`에 원소를 추가하는 것만으로
  활성화된다. `columns`/`gap`/`width`/`height`/`flipLayout`은 **페이지(면) 단위** 속성이고,
  문서 레벨 동명 필드는 "새 페이지 추가 시 기본값"일 뿐 실제 면 값이 아니다.
- 범위: `packages/layout-element`(서브모듈) + `apps/cts/api` + `apps/cts/layout` + `apps/pdf-gen`.

### 11.2 아키텍처 요약

- **정규화 단일 경로**: `normalizeDocumentData`가 DOM `data` setter·`DocumentEngine`·
  앱 로더/미리보기에서 공유된다. 레거시 `children` 루트는 1원소 `pages`로 래핑되고,
  문서 레벨 geometry(padding 4면 포함)가 `pages[0]`에 복사된다.
- **엔진 편입**: `LayoutDocumentElement.layout()`이 자식 `<x-layout-page>`의
  `PageEngine`을 `DocumentEngine.adoptPageEngines()`로 편입한다 — `items[i]`를 직접
  편집해도 `element.data`(`extractData`)에 반영된다.
- **인쇄 페이지 경계**: `DocumentEngine.printPostData`는 페이지 경계가 없는 평탄 배열이므로,
  pdf-gen은 페이지별 `PageEngine`의 `printPostData`와 치수를 대응시킨 뒤 `DocumentEngine`에
  편입해 스레딩을 분배한다(`apps/pdf-gen/docs/press-pdf-generation.md` § 3.2).
- **앱 생성 경로**: 일일지면계획·지면계획 지면추가·지면열기 지면추가가 모두
  `InitialLayoutBuilder.build()`를 경유하며, `pages[0].pageNumber`에 면 번호(`plan.page`)를
  주입한다(`apps/cts/api/ARCHITECTURE.md` "지면 문서(DocumentData) 파이프라인").

### 11.3 발견·수정 결함

타입 치환만으로는 잡히지 않는 **구조 의미(semantic) 결함**이 반복됐다. 공통 원인은
`DocumentData.children`(deprecated 루트) 직접 읽기, 또는 정규화 이전 `pages` 순회다.

| # | 위치 | 결함 | 수정 |
|---|---|---|---|
| 1 | `apps/cts/layout/src/hooks/editor/use-editor-history.ts` `pageDataEqual` | deprecated `DocumentData.children` 접근 → 항상 `[]` | `pages?.[0]?.children` 비교 |
| 2 | `apps/cts/layout/src/components/editor/layout-editor.tsx` `getPageData` | 루트 `currentData.children` 접근 | `pages[0].children` |
| 3 | `apps/cts/layout/src/routes/planner/header/$uid.tsx` | `merged`/`data`를 루트 `children`으로 구성 → `pages`와 충돌 | `pages: [{ ...geometry, children }]` |
| 4 | `apps/pdf-gen/src/document-pdf/inline-images.ts` | `pageData.pages ?? []`만 순회 → 레거시 문서 이미지 미인라인 | `normalizeDocumentData(...).pages` 순회 |
| 5 | `apps/cts/layout/src/components/editor/layout-editor-utils.ts` `ensureIdsDeep` | 정규화 없이 `pages` 순회 → 레거시 지면이 **빈 지면**으로 열림 | 첫 줄에서 `normalizeDocumentData(data)` |
| 6 | `apps/cts/api/src/modules/editor/page-layout/layout-doc-loader.ts` | `stored.children` 직접 접근 → 헤더/템플릿 레거시 로드 실패 | `normalizeDocumentData(stored).pages?.[0]?.children` |
| 7 | `packages/layout-element/src/types/layout/document.type.ts` `normalizeDocumentData` | 레거시 래핑이 padding 4면을 복사하지 않음 → 여백이 우측에만 보이는 좌표 붕괴(인쇄도 동일) | `paddingTop/Right/Bottom/Left` 복사 |
| 8 | `packages/layout-element/src/components/layout/document.element.ts` `_layoutPageOrder` | 첫 행에서 선행 빈 행을 소비 → `pageNumber: 3` 단일 면이 2페이지 아래로 밀림 | `skipped = lastRow === -1 ? 0 : row - (lastRow + 1)` |
| 9 | `packages/layout-element/src/edit/{insert-controller,place-gun-controller,layout-edit-controller}.ts` | 문서-호스트에서 insert/place-gun 불능, 페이지 간 move 불가 | press 지점 편집 페이지 해석(`resolvePageAtPoint`)·후보 스코핑·cross-page reparent |
| 10 | 편집 컨트롤러 후속 3건 | 다중 선택 reparent 무효(`dragMoved` 미전파), 드래그 frame이 드롭 지점 가림(`elementsFromPoint` 실패), 처음부터 `pointer-events:none` 억제로 더블클릭 편집 사망 | 모든 대상에 `dragMoved` 전파 · 부모 밖 진입 시점에만 `pointer-events:none` 지연 억제 + rect 폴백 (드래그 시작 시점 억제 금지) |

**공통 규칙**: `DocumentData.children`(deprecated)을 직접 읽지 말고 **항상
`pages[0].children` 또는 `normalizeDocumentData(...).pages`를 읽는다.** 편집기 진입점은
`ensureIdsDeep`처럼 **가장 먼저** 정규화해야 하며, `LayoutDocumentElement.data` setter의
내부 정규화에 의존하면 이미 늦다(레거시 `children`이 그 전에 버려질 수 있다).

### 11.4 편집 계층 — 다중 페이지 의미론 (확정 계약)

| 동작 | 계약 |
|---|---|
| **삽입(insert)** | 마우스가 **처음 눌린(press) 페이지**가 편집 페이지다. 그 드래그의 삽입 컨테이너·후보 탐색 스코프가 된다. |
| **place-gun** | 클릭 지점의 페이지가 주입 컨테이너다(미리보기도 동일). |
| **move/reparent** | **페이지 간 이동 가능** — 일반 move 드래그 중 커서가 타 페이지로 넘어가면 reparent 시각화(자유 이동+하이라이트)로 전환하고, 드롭 시 그 페이지로 reparent된다. reparent 모드는 처음부터 페이지 무관. |
| **편집기 면 명령** | `LayoutDocumentElement`의 geometry setter는 읽기 전용이므로 `items[i]`(자식 `LayoutPageElement`)로 편집한다. 면 설정은 선택/포커스 면에 일괄 적용된다. |

문서-호스트에서 이미 정상이던 지점(선택·마키·우클릭, move/resize 클램핑, alt-드래그 복제,
텍스트/이미지 편집, `editableRootId`, 가이드/ppm/storyEngine, EditManager 해석 체인)은
전수조사에서 검증됐다. 상세 계약은 `EDITING_INSERT.md` § 5.4·`EDITING_LAYOUT.md` § 4.5.1.

### 11.5 구현 함정 (Gotchas)

1. **서브모듈 빌드 필수**: `layout-element`는 `dist/` 산출물로 소비된다. 소스 변경 후
   `pnpm build`를 하지 않으면 api/pdf-gen이 새 export(`DocumentData`/`normalizeDocumentData`)를
   해석하지 못한다. `src/engine/types.ts`의 명시적 재수출도 필요했다.
2. **`replaceAll` 미지원**: `layout-element` tsconfig lib이 ES2020 이하라
   `String.prototype.replaceAll`이 없다 — `split(key).join(value)`로 대체.
3. **`noUncheckedIndexedAccess`**: 배열 인덱스 접근이 `T | undefined`가 되어 `.role` 접근/할당
   오류가 난다. 루프 불변식이 보장되는 곳만 non-null assertion(`!`)으로 처리.
4. **DOM 편집 표면 차이**: `LayoutDocumentElement`에는 `columns`/`gap`/`width`/`height`
   setter(쓰기)와 `flipLayout`이 없다 — 페이지 단위 편집은 `items[0]`로 우회하고,
   `adoptPageEngines`가 엔진 동기화를 보장한다.
5. **식별자 이름 보존**: `initialPageData`/`getPageData`/`syncPageDataFromElement`/
   `readPageDataFlushed` 같은 이름은 유지하고 타입 토큰만 바꾼다. 전역 치환 시
   `\bPageData\b` 단어 경계를 사용해 식별자 내부 문자열을 오치환하지 않는다.
6. **정규화 시점**: 저장 파일·헤더/템플릿·미리보기 샘플·dev-playground처럼 레거시
   `children` 루트로 조립하는 모든 경로는 **조립 직후** `normalizeDocumentData`로 감싼다.

### 11.6 검증

- 정적: `apps/cts/api` typecheck · `apps/cts/layout` `tsc --noEmit` · `apps/pdf-gen`
  `tsc --noEmit` + `vitest run` · `packages/layout-element` `pnpm build`.
- 브라우저/엔진: `verify-document-edit.mjs`(문서-호스트 insert/move/reparent/round-trip +
  레거시 padding 정규화), `verify-image-edit-mode.mjs`, `verify-engine-node.mjs`,
  `verify-text-click-focus`, `verify-dom-diff`. 항목 수는 변경되므로 현재 기준은
  `packages/layout-element/scripts/README.md`를 따른다.
- 전환 시점 항목 수(역사값): `verify-document-edit` 31→35→55, `verify-image-edit-mode` 64,
  `verify-engine-node` 25.

### 11.7 후속 상태 (전환 기록 대비 현재)

- **스레딩(stories) 인쇄**: 전환 당시 pdf-gen은 페이지별 `PageEngine`만 순회해
  크로스 페이지 스레딩을 반영하지 못했다. 현재는 페이지 엔진을 `DocumentEngine`에
  편입해 문서 레벨 스레딩을 분배한 뒤 추출한다 — `apps/pdf-gen/docs/press-pdf-generation.md`
  § 3.2가 정본.
- **다중 페이지 편집 UI**: 전환 당시 범위 밖이었으나, 현재 페이지 포커스·페이지 패널·
  스프레드 단위 가상화(`use-page-mount-manager`)가 layout-ui에 존재한다 —
  `apps/cts/layout/ARCHITECTURE.md` "Page Management"가 정본.
- **헤더/템플릿 파일**: `layout-doc-loader`가 `normalizeDocumentData`로 읽도록 수정되어
  레거시(children 루트)와 신형(pages) 파일을 모두 로드한다. 저장 파일 자체의 형식 전환은
  하지 않는다(레거시는 읽기 시 자동 래핑).
- **면 설정 명칭**: `DocumentSettingDialog` → `PageSettingDialog`, 라벨 `문서 설정` →
  `면 설정`으로 변경됐다. 데이터/렌더링 계약은 `API.md`, 호스트 배선은
  `apps/cts/layout/ARCHITECTURE.md`를 참고한다.

## 12. 면 번호 auto 미저장 · 유효 번호 단일 소스 이력 (2026-11-18)

> **현재 계약**: 데이터 모델 `docs/API.md` "페이지 배치와 `pageNumber`" +
> `resolvePageEffectiveNumbers` 유틸리티 · `docs/ENGINE.md` § 14.1(용어·행·슬롯 공식) ·
> 호스트 연산 `apps/cts/layout/ARCHITECTURE.md` "Page Management".
> 본 절은 근거(why)·구현 범위·편차·결함 보완·검증 기록만 보존한다.

### 12.1 배경·범위

기존 엔진은 미지정 `pageNumber`에 `i + 1`을 주입해 왕복 보존했다 — auto 페이지에 저장
번호가 남는 I-2 위반. 호스트의 페이지 추가·제거·순서변경·면 번호 수정 기능을 위해
**auto 미저장 모델**(`pageNumber` 미지정 = 저장 안 함, 유효 번호는 배열 순서에서 유도)로
전환했다. 기존 저장 문서는 전 페이지에 explicit 번호가 저장된 상태이므로 마이그레이션
불필요(byte-identical 로드).

### 12.2 구현 범위 (엔진)

- **`src/engine/page-order.ts` 신설** — `resolvePageEffectiveNumbers`(DOM-free 단일 소스):
  auto는 커서 값·+1, explicit은 그 값(공백 허용)·커서 `값+1` 이상. 충돌 `[1,1]`은
  판정하지 않고 그대로 반환(초기 구현 — §12.6에서 null 처리로 강화). `engine/index.ts` re-export.
- **`document.element.ts`**: data setter auto-fill 제거, `_collectPageEntries()` 신설
  (문서 순서 수집 — childNodes + parked placeholder, `_parkedPages` Map 순서 미사용),
  `layout()`·`_layoutPageOrder()` 유효 번호 stable 정렬(I-1 위반 입력에 대한 방어적
  정규화), `_resolveCrossPageOwners()` 유효 번호화, `appendChildData` auto-fill 제거.
- **`page.element.ts`**: `_pageNumber` 전체 교체 의미론(§2.6 잔류 함정 제거) + auto 직렬화
  `pageNumber` 키 미방출(omit-when-auto conditional spread).
- **`cross-page-geometry.ts`** `buildRowTable`: 자체 정렬(`numberedMax`/`nextVirtual`) 삭제 →
  resolver로 해석 일원화(DOM 배치와 걸침 기하/인쇄 스니펫의 순서 일치).
- **`z-order.ts`** 5개 `?? index+1` 폴백 제거, **`document-engine.ts`** 행 테이블 단일 소스화 +
  foreign overlay 정리 유효 번호 조회.
- **`span-edit-context`·`insert-controller`·`layout-edit-controller`·`frame.element`**:
  스팬 owner/rowEls를 pageNumber가 아닌 **page id**로 조회 — `buildSpanRowContext`가
  마운트 DOM 부분집합이 아닌 `engine.pageEngines` 전체로 `pagesData`를 조립(parked
  부분집합에서 유효 번호가 어긋나는 결함 보완).
- **`pageNumber` 사용처 전수 감사**: layout-ui(`toPageListItems`·요약·프레임 트리·세션
  클라이언트)와 pdf-gen(`extract-post-data`)의 임시 폴백을 resolver로 교체.

### 12.3 편차·구현 결정

1. **arrow-first**: resolver는 설계 스니펫(function 선언)이 아닌 `export const`로 구현
   (레포 규칙). 알고리즘은 동일.
2. **placeholder 위치**: `_layoutPageOrder`의 실제 배치는 placeholder DOM 노드 기준
   (`nodeOf` 재조회) — `verify-page-reorder-parked.mjs` 계약 유지.
3. **`verify-parked-layout.mjs`**: auto-fill 제거로 명시 `pageNumber`를 전달하도록 수정.

### 12.4 결함 보완 (2차 검증, 2026-11-18)

- **foreign overlay 정리 잔류**(`document-engine.ts`): `_foreignPageCache` 키(유효 번호)로
  `p.data.pageNumber`(raw)를 비교해 auto 페이지의 잔류 오버레이 정리가 동작하지 않았다 →
  `resolvePageEffectiveNumbers` 기반 유효 번호 조회로 수정.
- **`pageNumber: undefined` 키 잔류**(`page.element.ts` 3곳): auto 직렬화에 키가 남아
  I-2를 위반했다 → conditional spread(omit-when-auto).

### 12.5 검증

- 단위: `page-order.test.ts` 7항목(해석 커서·방어 클램프·충돌 `[1,1]` 반환 명세 포함),
  엔진 6파일 84 테스트 통과.
- 정합성 스크립트: `verify-page-reorder-parked`(parked 중 재배치)·`verify-parked-layout`·
  `verify-document-edit`(55)·`verify-progressive-layout`·`verify-cross-page-overlap`(6)·
  `verify-cross-page-threading`(17)·`verify-threading-virtualization`·`verify-thread-link`(60)·
  `verify-cross-page-geometry`(116)·`verify-engine-node`(36) 통과. 항목 수는 현재 기준을
  `scripts/README.md`가 소유한다.
- **워크플로 주의**: 엔진 소스 변경 후 `pnpm build`(dist)가 선행되어야 layout-ui/pdf-gen이
  resolver export를 본다(dist는 gitignore — `export not found` 시 복제가 아니라 빌드 재수행).

### 12.6 유효 번호 null 처리 (역행·중복 → auto) (2026-11-18)

면 번호 해석 규칙을 명확히 정의하고, `resolvePageEffectiveNumbers`가 역행·중복 번호를
**null 처리**하도록 강화했다(§12.2 초기 구현은 raw 반환 후 호스트가 "밀기(push)"로 유일화).

- **규칙 5조** — (1) 첫 auto=1/explicit=그 값, (2) 문서 배열 순서(정렬 없음),
  (3) auto=앞 페이지 뒷 순번, (4) explicit=그 값(공백 허용, 중복이면 null 처리),
  (5) 뒤 페이지는 번호로 앞으로 못 감(역행이면 null 처리).
- **null 처리 = 밀기와 동일 효과** — 잘못된 번호의 페이지를 auto로 되돌리고
  `resolvePageEffectiveNumbers`가 임시(저장 안 됨) 순번을 부여한다. 결과는 항상
  비감소·중복 없음.
- **엔진**: `resolvePageEffectiveNumbers`가 `requested < next`면 `next++`(auto 취급).
  `page-order.test.ts` 10항목으로 규칙 1~5·비감소·방어 클램프 고정.
- **호스트**: `pushDuplicateNumbers`·`applyPushedNumbers`·`resolvePageNumberCollisions`·
  면 번호 다이얼로그 "밀기 확인" 제거 → `nullInvalidPageNumbers`(저장 번호 정리)로 대체.
  `insertPage`는 explicit을 번호 비감소 위치에 직접 삽입(정렬 의존 제거).
- **검증**: `pnpm vitest run` layout-ui 413 · 엔진 87 통과, `verify-page-reorder-permutation`
  (3·4페이지 전 순열 + parked + 프레임 자식) ALL PASS.

---

## 13. 제스처(이동·리사이즈) 좌표 전략 분리 및 오버랩 파이프라인 통합 이력 (2026-11-27)

> **현재 계약**: `docs/EDITING_LAYOUT.md` § 10.6·§ 13.8 · `docs/PERFORMANCE.md` § 4.10~4.11.
> 구 설계 문서 `docs/GESTURE_OVERLAP_UNIFICATION_DESIGN.md`는 Phase 1·Phase 2 구현 및 검증 완료 후 위 문서로 흡수·제거되었다.

### 13.1 배경 및 3대 근본 원인

`static`(정수 컬럼/라인)과 `absolute`(연속 mm)는 단위 변환과 스냅 규칙만 달라야 하지만, 제스처 오케스트레이션까지 파편화되어 다음 결함이 반복되었다:

1. **오버랩 갱신 경로 파편화**: 단일 면 setter(`_scheduleDragRerender`), 걸침 프리뷰(`_refreshForeignOverlayPreview`), 크로스페이지 이동(`_applyCrossPageOverlays` + `_refreshForeignOverlayDuringDrag`)이 서로 다른 헬퍼와 타이밍에 의존.
2. **이중 rAF 경합(`_dragRafId`)**: `LayoutFrameElement`의 `left/top/width/height` setter가 내부에서 별도 `requestAnimationFrame`(`_dragRafId`)을 예약. `static`은 정수 단위로 값이 변해 면 경계에서 setter가 스킵되지만, `absolute`는 연속 mm로 매 프레임 setter가 호출되어 컨트롤러의 걸침 프리뷰 rAF와 비동기 경합/덮어쓰기 발생.
3. **모드별 임의 가드 및 기준점 오염**: 중간 rAF에서 변이된 `frame.data`를 스팬 인코더 입력으로 재사용해 고정 반대편 끝점이 어긋남.

### 13.2 구현 범위 (Phase 1 → Phase 2)

| 단계 | 범위 |
|---|---|
| **Phase 1** | 오버랩 갱신 진입점 단일화(`_syncGestureOverlapPreview` — `includeHostPage`/`skipFrame`/`extraTextFrames`), 리사이즈 시작 기하 스냅샷 헬퍼 단일화(`_resolveResizeSpanSourceData`), `_onResizeMouseMove` rAF 후처리(`refreshThreadConnectors` + `_updateDragPageSpanFromFrame`) 걸침/단일 면 통합 |
| **Phase 2** | DOM-free 순수 좌표·스냅 전략 모듈 `src/edit/frame-geometry-strategy.ts`(`resolveAxisLock`, `computeMoveGeometry`, `computeResizeGeometry`) 분리, `LayoutFrameElement.startDragTracking({ externalRerender: true })` + `_scheduleRerenderAfterGeometryChange()`로 setter 이중 rAF(`_dragRafId`) 억제, 엔진 mm(`checkTextWrapMm`) 기반 `collectAffectedTextFrames`/`accumulateAffectedTextFrames` 단일 소유 및 컨트롤러 내 DOM 픽셀 기반 중복 수집·렌더 코드 제거, 단순 클릭/다중 리사이즈 ESC/`_cancelAllDrags` 시 `flushDragRerender()` 정리 |

### 13.3 검증

- `src/edit/frame-geometry-strategy.test.ts` (27개 단위 테스트): `resolveAxisLock`, `computeMoveGeometry`(`static`/`absolute`), `computeResizeGeometry`(8방향 핸들 × `static`/`absolute` × Shift 비율 × 회전 `anchorDelta` × 자식 min-bound).
- `src/edit/drag-escape-overlap.test.ts` (19개 통합 테스트): `static`/`absolute` 매트릭스(비걸침→타 면 `se` 리사이즈→단일 면 복귀→ESC, `left` 핸들 소유 면 전환 리사이즈, 면 경계 걸침 이동), 제스처 rAF 중 `frame._dragRafId === null` 검증, 단순 클릭·다중 리사이즈 ESC·Lockup·혼합 선택·`_cancelAllDrags()` 후 `_externalDragRerender === false` 및 `_dragAffectedTextFrames === null` 검증.
- `pnpm tsc --noEmit` · `verify:engine-dom-free` · `pnpm vitest run` · `pnpm build` · `check-dist-stamp.mjs` PASS.

## 14. 객체 정렬·균등 분배 이력 (2026-11-28 ~ )

> **현재 계약**: `docs/ENGINE.md` §21 · `docs/EDITING_LAYOUT.md` §16 · `docs/EDITING_EVENTS.md` §21 · `docs/API.md` "객체 정렬·균등 분배 API".
> 구 설계 문서 `OBJECT_ALIGNMENT_DISTRIBUTION_DESIGN.md`(리포 루트 `docs/`)는 Track 1~4 구현 및 검증(11회) 완료 후 위 문서로 흡수·제거되었다.

### 14.1 배경

DTP 갭 분석(`docs/plan/2026112301_DTP_INDESIGN_GAP_ANALYSIS.md` §3.4)의 다중 객체 정렬·분배가 미구현이었다.
InDesign 대비 P0 기능으로, 기존 좌표계(`static`/`absolute` 이중 배치)·회전 외접 AABB·lockup 단일 유닛·
걸침(cross-page) 재인코딩·마스터 투영 가드와 정합하는 정렬·분배가 요구되었다.

### 14.2 구현 범위

| Track | 범위 | 계약 위치 |
|---|---|---|
| 1 | 순수 엔진 `src/engine/align-distribute.ts` (AABB·델타·분배·static 스냅·문서 빌더) | `ENGINE.md` §21 |
| 2 | `EditManager` 공개 API·Key Object·Fast/Full 경로·이벤트 | `EDITING_LAYOUT.md` §16 · `EDITING_EVENTS.md` §21 |
| 3 | 편집기 리본·컨텍스트 메뉴·피처 게이팅 (`@publix/layout-editor`) | `layout-editor` 코드·테스트 |
| 4 | 에이전트 `frame.align`/`frame.distribute` LayoutOp (`@publix/dto` · `editor-commands.ts`) | dto 스키마·툴 카탈로그 |

### 14.3 설계 대비 확정 편차 (검증 반영)

1. **소유 박스 단일 소스** — `computeOwnerBoxes`를 export해 엔진 행 테이블·`resolveAlignUnits`·
   `EditManager._unitOwnerRects`의 여백/트림 공식을 통일(설계안은 각자 재구현).
2. **`td`/중첩 프레임 Full Commit 가드** — `_executeAlign`에서 2+유닛의 `_targetsAreAlignCompatible`를
   조기 검사. `indexAllFrames`는 페이지 직계·중첩(frame→frame)만 순회하므로, 표 셀 내부 프레임이
   Full Commit Path로 진입해 조용히 실패하는 것을 차단(설계안의 `indexAllFrames` td 순회 대신 가드 방식 채택).
3. **`convert-absolute` 역연산** — `editor-commands.ts`가 `staticPolicy === 'convert-absolute'`일 때
   `frame.setProps { convertPosition: 'static' }`를 `frame.move` 앞에 unshift해 position 모드 복원.
   `crossPage`/reparent는 호스트 히스토리 롤백 의존(경고)으로 한계 명시.
4. **엔진 헬퍼 확장** — 설계안에 없던 `snapStaticLockupDelta`/`snapAndClampStaticLockup`(lockup 유니온
   스냅), `groupFramesIntoAlignUnits`/`planAlignMemberMove`(유닛 해석·멤버 계획 단일 소스) 추가.
5. **Key Object 이벤트** — 설계안의 "택1"에서 `alignKeyObjectChange` 별도 이벤트로 확정.
6. **`@publix/ui` 최소 확장** — `RibbonComboBox`에 `option.disabled`·`aria-label` 추가(사용자 승인).

### 14.4 검증

- `src/engine/align-distribute.test.ts` (51개): 6종 정렬 × 5기준, 8종 분배 + 고정 간격,
  회전 외접 AABB(30/45/90/180°), `paddingLeft` 이중 가감 없음, static 스냅·클램프,
  걸침 재인코딩, lock/부분 lockup/다른 행 거부, `omit-when-*` byte-identity.
- `src/edit/align-integration.test.ts` (14개): 단일/다중/락업/부분 락업/중첩, Key Object 자동 해제,
  no-op 무발행, `alignChange` 1회, 크로스페이지 재부모, 비페이지직계 컨테이너 가드.
- `@publix/layout-editor`: `align-ribbon-group.test.tsx`·`align-editor-integration.test.tsx` (1-Undo/Redo,
  피처 게이팅, Key Object), `editor-commands.test.ts`(역연산·convert-absolute position 복원).
- `pnpm tsc --noEmit` · `verify:engine-dom-free` · `pnpm vitest run` · `pnpm build` PASS.
  검증 에이전트 11회 반복 후 결함·경미 항목 전수 해소.

## 15. 걸침 드랍 시 라이브 프레임 롤백 회귀 이력 (2026-12-20)

> **증상 성격**: 드래그 중에는 프리뷰가 정상이나, **마우스 버튼을 놓는(드랍) 순간**에만
> 비걸침↔걸침 크기 변형, 이동·리사이즈 위치/크기 롤백, `position: 'absolute' → 'static'`
> 복귀, `crossPage === undefined`인데 `crossPageSpan`만 남은 혼합 상태가 발생했다.
> 겉모습은 과거 B-1~B-46과 동일했으나 **실제 원인은 기하·드래그 로직이 아니라
> `DocumentEngine`의 페이지 재레이아웃 경로가 라이브 `FrameEngine._data`를 초기
> 스냅샷으로 덮어쓴 것**이었다.

### 15.1 재발 타임라인 (왜 과거에 해결됐다가 다시 나타났나)

| 시점 | 커밋 | 변화 |
|---|---|---|
| 2026-11-08 ~ 11-18 | B-1 ~ B-46 | 걸침 기능 구현·결함 해소. 당시 `adoptPageEngines()`/`DocumentEngine.layout()`은 이미 구축된 페이지에 인자 없는 `pe.layout()`을 호출하지 않았음. |
| 2026-11-22 | `34a191b` | 명명 스타일 시스템 도입 — `DocumentEngine.adoptPageEngines()`에 `if (stylesChanged) pe.layout();` 추가. `pe.docDefaults.styles` 초기값이 `undefined`이므로 **`styles` 배열이 있는 모든 실제 문서**는 첫 `doc.layout()`(첫 드랍)에서 반드시 분기 진입. |
| 2026-11-24 | `9a51041` | 마스터 페이지 투영·동적 변수 도입 — `DocumentEngine._resolveMasterPages()`에 `if (pe.setMasterContext(...)) pe.layout();` 추가. 마스터/동적 변수 변경 시 동일하게 라이브 프레임이 롤백되는 구조 형성. |

### 15.2 실패 메커니즘 (실제 문서 `e7bacb38-7970-4bc4-a94c-1a939c141737.22.json` 실측)

1. 드랍 커밋이 `frame.data = placement.frameData`로 라이브 `FrameEngine._data`를 갱신하고 `ctx.doc.layout()` 호출 (`_applySpanPlacement`).
2. `LayoutDocumentElement.layout()` → `DocumentEngine.adoptPageEngines()`에서 `pe.docDefaults.styles !== docDefaults.styles`가 `true`가 되어 인자 없는 `pe.layout()` 실행.
3. `PageEngine.layout()`(인자 없음)은 라이브 `childFrameEngines`가 아니라 **초기 로드 시점의 stale `this._childrenData`**로 `_buildTree()`를 실행해, 모든 라이브 프레임의 `left`/`top`/`width`/`height`/`position`/`crossPage`를 과거 값으로 덮어씀.
   - `T1` (static 이동 비걸침→걸침): `decl={l:3,w:3,cp:next/1/1}` (`totalCols=4`) → `doc.layout()` 내부에서 `{l:2,w:4}`로 롤백되고 `totalCols=5`로 팽창 (`dL=-82.9px, dW=+82.9px`).
   - `T7` (absolute 이동): 드랍 직후 `position`이 `'static'`으로 복귀.
   - `T8`·`T10`: `crossPage: null`인데 `hasSpan: true`인 혼합 상태 발생.
4. 또한 `PageEngine._ensureSubtreeCommitted()`가 `TextFrameEngine`을 커밋하지 않고 건너뛰어, `relayoutWithLiveChildren()`의 `extractData`에서 `DirtyPendingError`가 발생하고 `_onMouseUp`의 `catch` 블록이 예외를 삼키며 `applyCrossPageSpan(null)`로 스팬을 제거하는 2차 증상이 동반됨.

### 15.3 왜 기존 검증이 모두 놓쳤나

- `bench.html`, `dev-playground`, `verify-cross-page-*` 스크립트의 픽스처는 모두 **`styles: undefined`**였고 마스터 투영/동적 변수 변경도 없어 `adoptPageEngines`와 `_resolveMasterPages`의 `pe.layout()` 분기가 한 번도 실행되지 않았다.
- 따라서 단독 하네스(51개 드래그→드랍 시나리오)와 기존 Node/브라우저 검증은 전부 통과하는 반면, `styles`와 마스터가 포함된 실제 문서에서만 드랍 순간마다 재발했다.

### 15.4 수정 내용 및 재발 방지 불변식

- **공유 규칙(불변식)**: 문서 레벨 컨텍스트 변경(`styles`·마스터·동적 변수 등)으로 **이미 구축된 페이지 엔진을 재레이아웃할 때는 절대 인자 없는 `pe.layout()`을 호출하지 않는다** — 반드시 `pe.relayoutWithLiveChildren()`을 사용한다.
- `PageEngine.relayoutWithLiveChildren()` (`src/engine/page-engine.ts`):
  1. `this.ensureCommitted()` 대신 `this._ensureSubtreeCommitted(this._childFrameEngines)` 호출 (`setMasterContext` 직후 `this._dirty === true`일 때 `ensureCommitted()`가 stale `this.layout()`을 선행 호출하는 함정 차단).
  2. 편집 중이 아닌(`!ce.hasPendingChanges`) dirty `TextFrameEngine`은 `layoutText()`로 커밋하고, 활성 편집 세션(`dirty || hasPendingChanges`)이 남아 있으면 `extractData`를 건너뛰어 `DirtyPendingError` 방지.
  3. 마스터 투영 프레임(`fe.isMasterProjected`)을 제외한 라이브 `fe.extractData` 배열로 `this.layout(liveChildren)` 호출.
- `DocumentEngine.adoptPageEngines()` · `DocumentEngine._resolveMasterPages()` (`src/engine/document-engine.ts`): `pe.layout()` → `pe.relayoutWithLiveChildren()`.

### 15.5 검증 및 추후 진단 체크리스트

- **실제 문서 `e7bacb38-7970-4bc4-a94c-1a939c141737.22.json` (`T1`~`T10`)**: 수정 전 7건 실패 → 수정 후 **10/10 통과** (전 항목 `dL=0 dT=0 dW=0 dH=0`, `PAGEERROR` 0).
- **회귀 테스트**: `src/engine/page-engine-live-relayout.test.ts` (2/2 통과) — `styles`가 있는 문서에서 라이브 `left`/`width`/`crossPage` 변경 후 `adoptPageEngines()`+`layout()` 보존, dirty 비편집 `TextFrameEngine` 커밋 확인.
- **기타**: `pnpm tsc --noEmit`, `verify:engine-dom-free`, `verify-cross-page-geometry.mjs` (128/128) 통과.
- **추후 유사 증상 재발 시 최우선 확인 항목**:
  1. `applyCrossPageSpan` / `PageEngine.layout`의 호출 스택을 로깅해, **드랍 커밋 `doc.layout()` 내부에서 인자 없는 `pe.layout()`이 호출되는 신규 경로**가 생겼는지 확인.
  2. `_onMouseUp` / `_onResizeMouseUp`의 `catch` 블록에 `DirtyPendingError`가 걸려 스팬을 지우고 있는지(`pageerror`/콘솔 에러) 확인.
  3. 검증 픽스처에 `styles`·마스터·`bleed`가 포함된 실제 문서를 포함해 단독 하네스 맹점을 피할 것.
