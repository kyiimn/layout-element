# FRAME_ROTATION — 프레임 회전 기능 설계 (단계 1~4 구현 완료)

> **상태**: 단계 1(변환 체인 엔진)·2(printPostData)·3(오버랩 quad)·4(DOM+편집 v1) 구현 완료 (2026-09-17).
> 단계 5(문서/리액트)는 API.md/EDITING_LAYOUT.md/EDITING_TEXT.md 계약 갱신까지 완료 — React props 문서화는 별도 과제.
> Oracle 아키텍처 리뷰 판정(D1~D6 채택/수정, Q1~Q5)을 반영함. 구현 시 이 문서의 규칙이 계약이다.
>
> 조사 보고서(2026-09-17): 좌표 체인 순수 병진, 오버랩 AABB 전제, 편집 좌표 축정렬 전제 — 검증 완료.
> Oracle 판정: **아키텍처 타당, Large.** 본 문서는 판정의 4건 수정(relLeft 앵커, omit-when-zero, 회전 쿼드 AABB, 상대 병진 fast-path)을 반영한다.

---

## 0. 요구사항 (고정)

| # | 요구 |
|---|---|
| R1 | 프레임만 회전 (FrameData.rotation, 문단/이미지/테이블 개별 회전 불가) |
| R2 | 회전 원점 = 프레임 자기 중심 (border-box 중심) |
| R3 | 자식은 "단순 동일 회전"이 아니다 — 부모 중심 둘레 **공전** + 자전, 유효 각도는 체인 합(Σθ) |
| R4 | 오버랩 평가는 회전된 모양 기준 |
| R5 | printPostData는 모든 하위 요소에 대해 ① 회전 적용 후 지면 절대 좌표 + ② 유효 누적 각도를 계산 |
| R6 | **rotation=0일 때 기존 동작과 byte-identical** (25+ verify 스크립트의 회귀 계약) |

## 1. 좌표 공간 정의 (핵심 개념)

- **S (skeleton space)**: 기존 병진 체인이 만드는 지면 절대 공간. 회전이 있든 없든 모든 엔진 내부 계산(래핑, 그리드, 오버랩 간격, `absRect`, `displayRect`, 라인 rect)은 **S에서 그대로** 수행한다. 기존 `absLeft/absTop/absRect/contentAbsRect` 코드는 전혀 바꾸지 않는다.
- **P (true page)**: 회전이 실제 적용된 최종 화면/출력 공간.
- **T (absTransform)**: S→P 사상하는 2×3 아핀 행렬 `{a,b,c,d,e,f}` (x' = a·x + c·y + e, y' = b·x + d·y + f).
  - 회전+병진만 허용 (스케일/전단 없음 — 역회전 가능성 보장).
- **불변식**: "S의 어떤 점 p의 P 좌표 = T·p". 엔진 내부는 S, 경계 API만 T를 적용한다.

## 2. 변환 체인 (D1 — Oracle 반례 반영)

### 2.1 정확한 재귀 공식

```
T_frame = T_parent ∘ Translate(relLeft, relTop) ∘ Translate(W/2, H/2) ∘ R(θ) ∘ Translate(-W/2, -H/2)
T_page = identity (페이지는 회전하지 않는다 — R1)
```

- **`FrameEngine.absTransform`의 입력 프레임 = 자기 프레임 로컬 좌표**(자기 absRect 원점 기준). `absTransform(0,0)`은 프레임 원점의 P 좌표다. 이 프레임 정의는 Oracle 반례(B 중심 정답 (180,120))와 양립하며, verify-rotation-transform [3]/[4]가 판정한다.
- **앵커는 `relLeft/relTop` (부모 로컬)이어야 한다.** 초안의 `absLeft/absTop`(지면 절대) 앵커는 회전 체인에서 조상 병진을 이중 적용한다.
  - **반례** (Oracle 검증): A(100,100) 100×100 θ=90°, 자식 B rel(10,10) 20×20 θ=0 → B 중심 정답 **(180,120)**, 초안 공식은 **(80,220)**. 순수 병진에서는 교환법칙으로 오차가 상쇄되어 현재 코드가 동작하지만, 회전이 들어가면 깨진다.
- **θ=0일 때 기존 체인으로 수렴**: 부모가 병진만이면 `T_frame = Translate(absLeft, absTop)`과 동치 → 구조적 byte-identity.
- `relLeft/relTop`는 기존 게터를 **그대로 재사용**한다 (static: grid columnCoords, absolute: `paddingLeft + left` 자체패딩 퀴크 — frame-engine.ts:460-484). 새 오프셋 수학을 만들지 않는다.
- 회전 중심 = border-box 중심 `(W/2, H/2)` (프레임 로컬). content는 자전 안에서 상대 위치를 유지하며 공전한다.
- **승격 계약 (§2.2와 짝)**: 프레임-로컬 `absTransform`은 재귀 전용 프레임이다. 지면 절대 좌표(absRect, char rect, displayRect 등)를 소비하는 모든 경계 API는 `absTransformS = absTransform ∘ Translate(−absLeft, −absTop)` 게터를 소비해야 한다 — 절대 좌표에 `absTransform`을 직접 적용하면 조상 병진 이중 적용(리스크 #2 계열).

### 2.2 전파 대상 (엔진별 수신 계약)

**소비자는 승격된 변환(`absTransformS`, S 지면 절대→P)을 받는다.** 문단/이미지/테이블의 소비 좌표는 모두 지면 절대이므로, 프레임-로컬 `absTransform`을 절대 좌표에 직접 적용하면 조상 병진이 이중 적용된다 (구현 초기 실결함 — overlayElements 공전, hanging-punctuation 회귀로 발각).

| 엔진 | 수신 | S→P 매핑 |
|---|---|---|
| `FrameEngine` | `absTransform` 게터 (프레임-로컬 입력, absRect처럼 캐시 — own + parent gen + 부모 참조) / `absTransformS` 게터 (절대 좌표 소비자용 승격 뷰, absTransform 캐시 참조 + absRect 참조 키) | 재귀 합성 + 승격 `T_S = T_frame ∘ Translate(−absRect.origin)` |
| `TextFrameEngine` | **소유 프레임의 `absTransformS`** (새 필드 `absTransform` on TextFrameEngineData — S-abs 프레임 주입) | `T_para = absTransformS(소유 프레임)` — char rect 등 지면 절대 좌표에 직접 적용 |
| `ImageEngine` | 소유 프레임의 `absTransformS` (contentAbsRect 주입과 동일 지점에서 주입) | `T_img = absTransformS` (contentAbsRect/displayRect는 S 공간 좌표) |
| `TableEngine` / `TableCellEngine` | `TableCellEngine.absTransform` = `T_S(소유 프레임) ∘ Translate(cellRect.origin)` — **셀 프레임 정렬 위임** (셀 내부 프레임 rel 좌표는 셀 absRect 원점 기준이므로 소유 프레임 absTransformS를 그대로 위임하면 셀 오프셋만큼 어긋난다). `absTransformS` = 소유 프레임 absTransformS 참조 위임 → 셀 frameEngine은 같은 변환 | `T_table = absTransformS(소유 프레임)` |
| `PageEngine` | identity | — |

- `rotation` setter → `_generation++` (absRect/absTransform/absTransformS/overlayElements 캐시 무효화).
- `updateOverlayContext` 시그니처에 4번째 인자 `absTransform` 추가 (승격 변환 주입) — 생략 시 기존 값 유지 (회전 0 문서 무영향).
- 오버레이 엔진이 `FrameEngine` 참조이므로 오버랩 판정은 `el.absTransformS`를 직접 읽는다 (`overlayHashKey` 포함 — 회전 존재 시 쿼드 AABB + 유효 각도를 키에 반영).
- DOM 피드 경로(text-frame.element.ts:203-208 등)도 같은 필드를 병행 전달 (단계 4 범위).

### 2.3 유효 각도 (D2)

- 유효 각도 = 체인 각도 합 **Σθ** (임의 중심 회전의 합성에서 각도는 정확히 가산). 위치는 항상 **풀 행렬**로 계산 — "Σθ만큼 자기중심 회전 + 위치"로 근사 금지.
- 내부 비교/판정용 각도는 합성 행렬의 `atan2(b, a)`로 산출 (float 누적 드리프트 방지).
- 단위: `FrameData.rotation`·printPostData 모두 **도(degree)** (CSS/PDF 친화). 정규화 범위 문서화 (`[-180, 180)`).

## 3. printPostData 계약 (D3 — 변환 적용 원점 채택)

### 3.1 계약 (채택: option a)

회전 체인에 회전이 하나라도 있으면:

```
rect.x/y    = T · (로컬 (0,0))          — 변환 적용된 최종 원점
rect.w/h    = 로컬 크기 (회전이 크기를 바꾸지 않음)
rotation    = 유효 각도 (도)
재구성 공식  = p_page = (x, y) + R(θ) · p_local   (계약 문서에 명시)
```

즉 각 엔트리의 쿼드는 `P, P+R(θ)(w,0), P+R(θ)(w,h), P+R(θ)(0,h)` — "최종 위치에서 자기 중심 회전"과 동치. 외부 PDF 후처리 소비자는 `cm/Tm` 회전 행렬에 그대로 대응 가능.

- **option b (로컬 좌표 + 각도만) 기각**: 중첩 회전의 합성은 **원격 중심** 회전이라 로컬 rect + 각도만으로는 공전 병진을 재구성할 수 없고, 결국 풀 행렬을 수출하게 되어 이중 계약이 됨.
- **결정적 규칙 — omit-when-zero**: `Σθ === 0`이면 `rotation` 필드 **undefined로 생략**. `?? 0` 게터-기본값 패턴을 쓰면 모든 엔트리에 `rotation: 0`이 주입되어 print 패리티 스냅샷(verify 9종)과 `extractData` 라운드트립 byte-identity가 깨진다. (Q5의 최대 함정)
- char/이미지/테이블 경계: char rect 원점에 `T_para` 적용 (char당 O(1) — 수천 char × 6곱, 무시 가능), `rotation`은 문단 엔트리의 유효 각도 상속. 이미지는 `buildPrintPostData`의 rect에 `T_frame` 적용. 테이블 `borderEdges`/`diagonals` 끝점도 `T_table` 적용 (초안에서 누락됐던 항목).
- 스타일 JSDoc "픽셀" 오기 수정 (실제 계약 mm) — 계약 변경 작업과 함께 정리.

### 3.2 z-order

printPostData는 zIndex 오름차순 — 회전은 z-order를 바꾸지 않으며, 회전된 형제 간 시각적 겹침도 기존 zIndex 순서가 그대로 권위를 가진다 (설계 도구 관례).

## 4. 오버랩 평가 (D4 — 회전된 모양 기준, R4)

### 4.1 프레임 원리

문단 내부 수학(라인 밴드, x-구간 파트, 래핑)은 **S 공간에서 전혀 바뀌지 않는다**. 라인 rect는 S 절대(스켈레톤) 좌표이며, 오버랩 판정은 오버레이 모양을 **문단 작업 프레임(라인 rect와 같은 S 절대 프레임)으로 역변환**한 뒤 비교한다:

```
rel = T_para⁻¹ ∘ T_overlayS        (양변 모두 S-abs 프레임)
overlay_shape_in_para_frame = rel · overlay_absRect → 볼록 사각형(quad)
```

- **양변 프레임 일치 필수**: 문단 주입 변환(T_para)과 오버레이 소유 프레임 변환은 모두 `absTransformS`(S-abs 프레임)다. 프레임-로컬 absTransform을 한쪽에만 쓰면 상대 판정이 무의미해진다.
- `textWrapOffset`은 **이미지 로컬에서 패딩 확장한 뒤 변환** (패딩 방향은 이미지와 함께 회전 — 축정렬 ellipse 수학을 상대 회전에서 재사용 금지). v1에서는 상대 회전 존재 시 쿼드 폴백이 패딩 없는 쿼드로 판정한다 (보수적 — §4.3 path 폴백과 동일 등급).
- 라인 밴드 ∩ 볼록 쿼드 → 볼록성에 의해 단일 x-구간. 쿼드 정점의 밴드 내 y 판정 + 에지-밴드 교차로 **O(1)** 산출 (Sutherland-Hodgman 불필요, SAT는 구간 산출 불가 — Oracle 판정). 쿼드는 판정당 rel에서 파생 (레이아웃당 1회 전계산 — `_overlayRectsMm` 캐시와 별도).

### 4.2 fast-path — byte-identity의 실질 보증

fast-path 조건은 "same-frame"이 아니라 **"상대 변환이 병진 전용"** (`|b|,|c| ≈ 0 && a≈d≈1`):

- 기존 비회전 문서 전체가 이 조건을 만족 → 전 문서가 기존 간격 수학 경로로 byte-identical.
- 같은 회전 체인의 형제(동일 조상 회전)도 상대 변환은 병진 → 기존 경로 유지.
- 상대 각도 ε-게이트: `≈0` → 기존 pixel 경로 그대로 (byte-identical), `≠0` → quad 폴백.

### 4.3 모드별 v1 동작

| 모드 | 회전 상대각 ≈0 | 상대각 ≠0 | v2+ |
|---|---|---|---|
| `frame` | 기존 AABB 간격 (병경) | 쿼드 스캔라인 (정확) | — |
| `path` (픽셀) | 기존 픽셀 샘플링 (byte-identical) | 회전 밴드의 이미지 로컬 샘플링 (픽셀 재매핑) | — |
| cover 판정 | 기존 | 라인 rect 4모서리가 볼록 쿼드 내부 (point-in-convex-polygon ×4) | — |

- **페어 선택 AABB는 변환된 쿼드의 AABB** — 스켈레톤 absRect AABB는 회전 시 **과소 포함** (회피 누락 false negative). 쿼드 4코너 변환 기반 AABB는 과대 포함만 유발 (안전). `checkTextWrapMm` 시그니처 유지, 인자만 쿼드-AABB.
- **오버랩 해시**: `_computeLayoutInputHash`/`_computePrefixHash`의 오버레이 키에 **완전한 상대 아핀**(또는 변환된 쿼드 코너)을 반영 — "각도만"은 같은 각도+다른 중심을 구분 못 함. 회전 0 → 기존 키와 동일 값 (키는 내부 값이므로 외부 출력 불변 → 기존 verify 유지).

### 4.4 캐시/무효화 (D6)

- `_layoutCache`: 자기 프레임 회전 변경 시 **유효 유지** (스켈레톤 기하 불변 — `structureUnchanged`가 `parentWidth/Height` 비교로 이을어줌).
- 회전 변경 → `_generation++` + host `style.transform` 갱신 + **해당 프레임를 overlayElements에 포함하는 문단만** `requestRerenderAffectedTextFrames()`. 자기 자손은 재렌더 불필요 (조상 CSS transform은 시각 전용, 로컬 기하 불변).
- 오버레이 형제의 회전은 스켈레톤 absRect도 배열 참조도 불변 → 해시 불변 → **stale 간격** 위험 → 4.2의 상대 아핀 해시 항으로 해소.

## 5. DOM 렌더링

- 프레임 host에 `style.transform = rotate(θdeg)` + `transform-origin: center` — 자식(문단/컬럼/라인/스팬/커서/selection/textarea/canvas)은 전부 로컬 좌표라 **표시는 공짜 회전**.
- **style.transform 단일 소유자**: reparent 드래그의 임시 `style.transform = translate(...)` (layout-edit-controller.ts:2556)가 회전을 지운다. `applyHostTransform()` 단일 소유 헬퍼로 translate+rotate 합성, 모든 기록자가 이 경로로만 쓴다 (layout-edit-controller.ts:825/880/889/900/914/922/982/2523의 reset 포함). reset(옵션 생략)은 요소의 현재 `rotation`을 읽어 회전을 유지한다 — 생략을 0으로 취급하면 단순 클릭 재선택의 mouseup 정리가 회전 transform을 소거한다 (각도 프로퍼티는 잔존 — 2026-11 수정, verify [7] 회귀 방어).
- ppm 측정은 body 부착 100mm div — 회전 무영향.
- `transform`은 containing block을 만들지만, 자식은 프레임 shadow 슬롯 안에 있어 배치 체계 불변.

## 6. 편집 인터랙션 (D5 — v1 스코프)

### 6.1 수학 (검증 완료)

- **클릭 (절대점)**: `true_mm = (client − pageOrigin) / (ppm·scale)` → `local = T_para⁻¹ · true_mm` → `S_mm = parentAbsRect.origin + local` → `engine.getOffsetFromPoint(S_mm)`. 페이지는 회전하지 않으므로 페이지 `getBoundingClientRect`가 유효 앵커 (AABB 부풀림 회피).
- **드래그 (델타)**: `Δlocal = R(-θ_eff) · Δclient / (scale·ppm)` — 선형부만으로 정확.
- 커서/selection/textarea/IME: textFrame-local px (회전된 host 내부) → 브라우저가 변환된 캐럿/IME 후보창을 처리.

### 6.2 v1 가드 (구체 명시)

> ⚠️ **v2 전환 (2026-11-09)**: 본 절의 가드는 `docs/FRAME_ROTATION_EDIT_V2.md`(A안)에 의해
> **전면 소거**됐다 — 회전은 차단 플래그가 아니라 변환 체인의 연속 파라미터(RC-1)이며,
> 아래 "v1 처리"의 거부/강등 항목은 모두 단일 코드 경로로 통합됐다. v2의 구현·검증 계약은
> FRAME_ROTATION_EDIT_V2.md가 단일 소스다. 본 표는 v1 이력으로만 남긴다.

| 조작 | v1 처리 |
|---|---|
| 클릭→캐럿, 텍스트 이동 드래그 | **지원** (6.1 역변환) |
| 리사이즈 핸들 | 회전≠0이면 핸들 **숨김/비활성** |
| reparent | **지원** (회전 불변 중심 앵커 — `_applyReparentDragMove`가 자유 이동 위치도 `_computeNewPosition`과 동일하게 역회전해 부모 밖 진입 판정을 일관화하고, `_tryReparent`가 AABB 중심(드래그 중 translate 반영)에서 (W/2,H/2)를 빼 S-공간 원점을 복원. 시각 중심은 회전 불변이므로 별도 역회전 보정 없이 정확) |
| insert / placegun / marquee | 회전 선택 시 **거부** (v1 진입 차단) |
| 부모 리사이즈 × 회전 자식 | `_computeChildMinRightMm/BottomMm`이 스켈레톤 rect 사용 — 회전 자식이 시각적으로 탈출 가능 → **회전 AABB 사용 또는 차단** |
| 스레드 교차 프레임 선택/조합 밑줄 | **한쪽이라도 회전이면 교차 프레임 마스크/장식 스킵** (또는 동일 회전 체인 요구) — verify-canvas-thread-editing DEF-1/2/3 좌표 공간 회귀 방지 |

- 기존 회귀 코퍼스(`verify-caret-parking` 28항목 등)의 피처는 **회전시키지 않는다** (byte-identity로 유지). 회전 케이스는 신규 스크립트로 분리.

## 7. 포함 클램프 (Q4-6 — 초안 누락)

회전 프레임의 회전 AABB가 부모/페이지를 벗어나는 것에 대한 정책: **회전 AABB 기반 clamp를 부모/페이지에 적용** (`clampStaticToContainer` 철학 계승). 이유: 비클램프 시 (a) page-mount footprint 측정(`getBoundingClientRect/scale` 분수 px)이 오동작, (b) 가상화 히스테리시스 붕괴, (c) 인쇄 블리드. `maxTop = floor((editableTextHeight - fontSize)/lineHeight) - height + 1` 등 static 클램프는 스켈레톤(로컬) 그대로 — 회전은 클램프 **이후** 시각 효과로만 작용한다 (RULES §1.8 원칙 유지).

## 8. 데이터 직렬화 규칙 (Q5 — byte-identity의 뼈대)

| 위치 | 규칙 |
|---|---|
| `FrameData.rotation` | `undefined` = 회전 없음 (기본). **0을 저장하지 않는다** — 주입 시 0이면 필드 소거 |
| `extractData` | `?? 0` 패턴 **금지** — 회전 0이면 필드 생략 (round-trip byte-identity) |
| printPostData 엔트리 | `Σθ === 0` → `rotation` 생략 + rect는 기존 절대 원점 (구 계약 byte-identical) |
| 해시 키 | 상대 아핀 항은 identity일 때 기존 키와 동일 문자열 |

## 9. 구현 단계

| 단계 | 범위 | 산출 | 상태 |
|---|---|---|---|
| **1. 변환 체인 엔진** | `FrameData.rotation`, `absTransform`/`absTransformS` 게터+캐시, TextFrame/Image/Table 전파(승격 계약), `extractData` omit-when-zero, rotation setter generation | `verify-rotation-transform.mjs` 44항목 (반례 포함 중첩 공전/자전 판정, θ=0 항등, 셀 프레임 정렬 7d/7e) | **완료** |
| **2. printPostData** | 엔트리 rect = T·로컬 (0,0) + `rotation` 필드, char/border/diagonal S-abs 적용 | `verify-rotation-print.mjs` 29항목 (재구성 공식 물리적 동치, omit-when-zero) | **완료** |
| **3. 오버랩 quad** | 상대 아핀 해시 항(쿼드 AABB+각도), 쿼드 스캔라인(문단 프레임 역변환), 쿼드-AABB 페어 필터, path 폴백 | `verify-rotation-textWrap.mjs` 23항목 (실제 엔진 end-to-end [7] 포함 — 비회전 문단 × 회전 오버레이 다이아몬드 간격) | **완료** |
| **4. DOM + 편집 v1** | host rotate(`applyHostTransform` 단일 소유 헬퍼 — `src/utils/host-transform.ts`), rotation DOM property(엔진 동기 + `_applyStyle` transform + `[rotated]` 속성), DOM 피드 경로 absTransformS 병행 전달(`text-frame.element._layoutStructure`/`image.element._updateEngine`), 클릭 역변환(`_getOffsetFromPointEngine` — 페이지 rect 앵커 + T_S⁻¹), 드래그 델타 회전(`_computeNewPosition` 선형부 역), 가드(§6.2 — resize/insert/placegun/reparent/마키/스레드 교차/조합 밑줄), 클램프(§7 — AABB 오버행/2), omit-when-zero undefined 소거(`_normalizeRotation`) | `verify-rotation-edit.mjs` 23항목 ALL PASS (표시/클릭 수렴 offset 12/가드/해제 원복/재설정/단순 클릭 재선택 회전 유지 — reset 계약 [7], 2026-11 추가) | **완료** |
| **5. 문서/리액트** | API.md(frame.rotation), EDITING_LAYOUT.md §9 가드, EDITING_TEXT.md §1.6 매핑 계약, React props | React props 문서화 미착수 | **부분 완료** |

각 단계 완료 시 기존 전체 verify 스크립트 재실행 (rotation=0 회귀 관문).
단계 1~3 완료 시점 회귀 실측 (2026-09-17): tsc clean, snapshot byte-identical, hanging-punctuation 82/0, threading 115/0, multicolumn/word-wrap/inline-metrics/text-decoration/chain-split/textWrap-none/print-image-textWrap/textWrap-inline-fontsize/line-gap-mode/hangul-glyph-fallback/story-reference-refresh/right-indent-tab/engine-node 전부 ALL PASS, 브라우저 계열 dom-diff/visual-render/ime/virtualization/threading-browser/pending-style/caret-parking/canvas-thread-editing/thread-selection/interaction-parity/remount-canvas/image-edit-mode ALL PASS. verify-progressive-layout G. flush 1건은 **베이스라인에서도 동일한 선존재 실패** (본 작업 무관).

 단계 4 완료 시점 회귀 실측 (2026-09-17): tsc clean, snapshot byte-identical 유지, 엔진 계열 전체(hanging 82/0·engine-node·threading 115/0·multicolumn·word-wrap 32/0·inline-metrics 47/0·text-decoration 60/0·chain-split 33/0·print-image-textWrap 18/0·textWrap-inline-fontsize 22/0·line-gap-mode 69/0·hangul-glyph 25/0·story-reference 30항목·right-indent-tab 32/0·textWrap-none 7/0·displayrect-cache 4/0) + 브라우저 계열 전체(dom-diff·visual-render 7/0·ime·caret-parking 37/0·canvas-thread-editing·thread-selection·interaction-parity 21/0·image-edit-mode 64/0·virtualization·threading-browser·pending-style 31/0·remount-canvas) ALL PASS + 신규 `verify-rotation-edit.mjs` 27항목 ALL PASS.
 회전 reset 계약 수정 실측 (2026-11-02): `applyHostTransform` 생략 rotationDeg 폴백 추가(요소 현재 회전 유지) — tsc clean, `verify-rotation-edit.mjs` 23항목 ALL PASS(신규 [7] 단순 클릭 재선택 회전 유지 — 수정 전 코드에서 [7b]만 FAIL로 결함 고립 실증), `verify-rotation-transform.mjs` 44항목 ALL PASS.

## 10. 리스크 레지스터

| # | 리스크 | 등급 | 완화 |
|---|---|---|---|
| 1 | `?? 0` 직렬화로 byte-identity 붕괴 | 치명 | §8 omit-when-zero 규칙, 단계별 전수 verify |
| 2 | relLeft 앵커 미준수 → 중첩 위치 오류 (반례) | 치명 | §2.1 공식 고정 + verify-rotation-transform 반례 포함 |
| 3 | 스레드 × 회전 교차 프레임 (선택 마스크/조합 밑줄 좌표 공간) | 상 | v1 교차 마스크 스킵 가드 (§6.2) |
| 4 | 오버레이 회전 시 해시 불변 → stale 간격 | 상 | §4.2 상대 아핀 해시 |
| 5 | reparent 드래그 transform 충돌 | 상 | §5 applyHostTransform 단일 소유 |
| 6 | page-mount footprint (회전 AABB 분수 px) | 중 | §7 클램프 |
| 7 | flipLayout × 회전 부호 규약 미검증 | 중 | verify 케이스 추가 |
| 8 | path 픽셀 컨투어의 회전 정밀도 | 중 | v1 쿼드 폴백 (보수적, 문서화), v2 샘플링 |
| 9 | canvas DPR 캡 — 회전 리샘플링 선명도 | 하 | 문서화 (허용) |
| 10 | IME 후보창 극단 각도 가독성 | 하 | UX 관찰 과제 (브라우저 처리) |

## 11. 검증 계획

- 신규: `verify-rotation-transform.mjs`(엔진 Node, 44항목), `verify-rotation-textWrap.mjs`(23항목), `verify-rotation-print.mjs`(29항목), `verify-rotation-edit.mjs`(브라우저, 27항목).
- 기존 25+ 스크립트: **피처 무회전 유지** 원칙 — byte-identity 관문.
- `verify-visual-render.mjs`는 rect 기반이므로 회전 피처 추가 금지 (AABB 오판) — 회전 진실은 별도 스크립트에서 쿼드 기반 검증.

## 12. 외부 계약 (소비자 통지 필요)

1. printPostData: `rotation` 신규 필드 (additive — 구버전 소비자 무시 가능) + **회전 존재 시 rect가 변환 적용 좌표로 전환** (계약 브레이킹 → 소비자 갱신 필요).
2. 재구성 공식: `p_page = (x, y) + R(θ) · p_local` (문서 명시). PDF는 `cm/Tm` 회전 행렬로 직접 대응.

## 13. v2 전환 이력 (FRAME_ROTATION_EDIT_V2 — 2026-11-09 구현)

편집 v2(회전 1급 통합, A안)가 구현 완료됐다 — 단일 소스는 `docs/FRAME_ROTATION_EDIT_V2.md`.

- **소거**: §6.2 v1 가드 전량(G-1~G-8) 삭제. `isRotatedFrame`은 공개 API 호환을 위해 `@deprecated` 유지.
- **신규**: 리사이즈 역회전 강등(자기 `absTransform`), absolute 시각 앵커 보정(`anchorDelta` — §4-2),
  회전 AABB 클램프(오버행/2), 핸들 커서 θ 회전 매핑(유효 회전각 Σθ), 이미지/테이블 내부
  델타 역회전(§4-12), insert/placegun 점 매핑 `screenPointToContainerMm`(B-3),
  테이블 리사이즈 scale 보정(B-7).
- **엔진 정합**: 180° fast-path 오판 수정(`inverseRotateDelta`/`isTranslationOnly`에 `a > 0`,
  리뷰 A-1 — print 미회전 결함 해소), `resolveRotatedCrossPage` SAT 부호 transform 관례(+θ) 통일(B-6).
- **검증**: `verify-rotation-edit-v2.mjs`(24항목 — 변이 M-1/M-2/M-6 검출력 실측 포함),
  `verify-rotation-edit.mjs` 가드 단언 v2 전환(25항목), snapshot byte-identical,
  기존 회귀 전량(transform 44/print 29/overlap 46/cross-page-rotation 21/geometry 104/
  engine-node 25/reparent 5/canvas-thread 10/thread-selection 22/document-edit 55/
  image-edit-mode 64/move-content 128/threading 115/fidelity 42/ime).
- **v2 구현 중 발견·수정(소급)**: `_computeChildMinRightMm/BottomMm`의 회전 자식 분기가
  자식 `rotatedAabbOf()`의 **페이지 절대** right를 `frameAbsLeft/Top` 감산 없이 부모 최소
  폭과 비교하던 좌표 혼용 결함(V2-16 표본이 발견) — 부모 로컬 right로 강등 수정.
  원점(absLeft=0) 부모에서만 우연히 정상이었던 v1 잠복 결함이다.
- **v2.1 유예(명시)**: 회전 컨테이너 내 insert 드래그의 **프리뷰 박스 표시**는 AABB 역방향
  렌더링 유지(배치 확정 좌표는 변환 매핑 소유 — B-3), 오버행 클램프의 후보 크기 재계산(R-9),
  브라우저 SAT 걸침 표본(V2-11~13 — 엔진 계약은 verify-cross-page-rotation 21/0 실증)·
  회전 스레드/IME 표본(V2-14/15 — G-7/G-8 shadow 상속 구조 + 기존 suite 방어).
- **b안 전환 (2026-11-10, 사용자 확정)**: 회전 걸침을 descriptor 기반으로 비회전과 완전
  단일화 — SAT(`resolveRotatedCrossPage`)와 `CrossPageResolution.rotated` 필드 제거,
  `resolveCrossPage`의 G-9 회전 가드 제거, 편집 레이어 회전 조기 스킵 가드 5곳 제거.
  회전은 표시 파라미터(RC-6)이므로 걸침 기하는 비회전과 동일하다. 상세는
  `FRAME_ROTATION_EDIT_V2.md` §11. `verify-cross-page-rotation.mjs`는 descriptor 의미론으로
  재작성(20항목).
3. `rotation` 단위 도, 정규화 `[-180, 180)`.