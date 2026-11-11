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

### 1.3 결함·개선 이력 (B-1 ~ B-45)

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
| `B-nn` | 걸침 결함·개선 (B-1~B-44) | 본 파일 § 1.3 |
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
