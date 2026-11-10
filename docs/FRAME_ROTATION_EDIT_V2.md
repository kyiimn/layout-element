# FRAME_ROTATION 편집 v2 — 회전 1급 통합 설계 (A안)

> **상태**: 설계 확정(2026-11-09, 사용자 승인 "A안으로 하도록 합니다") · 구현 미착수 · **정합성 리뷰 반영(§9)**.
> 본 문서는 **구현 계약**이다 — 본 문서 + 아래 "선행 문서"만으로 신규(그린필드) 에이전트가
> 구현할 수 있도록, 모든 구현 지점·수식·경계 조건·검증 표본을 명시한다. 구현 중 본 문서의
> 규칙과 기존 코드가 어긋나면 본 문서를 우선하되, 어긋난 지점을 본 문서에 소급 기록한다.
>
> **선행 문서 (구현 전 필독)**:
> 1. `docs/FRAME_ROTATION.md` — 좌표 공간(S/P/T)·변환 체인(§2)·직렬화 omit-when-zero(§8)·클램프(§7)·v1 가드(§6.2)
> 2. `docs/CROSS_PAGE_FRAME.md` — rev 7 연속 공간·6대 계약(C-1~C-6)·§8.3 오버플로 호스트 boxShadow 통일
> 3. `docs/EDITING_LAYOUT.md` §9 (v1 가드 서술 — 본 v2가 대체한다)
> 4. `packages/layout-element/RULES.md` §1.8 (static 렌더 높이 원칙 — `fontSize` 누락 금지 공식. 루트 `RULES.md`에는 §1.8이 없음 — 리뷰 C-10)

---

## 0. 목표와 원칙 (RC 계약)

v1은 회전 프레임을 "비회전 루틴에 차단 가드를 덧붙인" 상태다 (`§6.2` — resize/insert/placegun/마키/스레드 교차/조합 밑줄 차단). v2는 가드를 전부 걷어내고 **단일 코드 경로**로 통합한다.

| # | 계약 | 내용 |
|---|---|---|
| RC-1 | 회전은 연속 파라미터 | `rotation`(기본 0)은 차단 플래그가 아니라 변환 체인의 파라미터다. 0 = 항등 변환. `isRotatedFrame`류 술어의 진입 차단 용법을 전면 폐지한다. |
| RC-2 | 가드 전면 제거 | `§3`의 가드 목록을 전부 삭제한다. 어떤 편집 기능도 회전 때문에 "거부/제외"되지 않는다. |
| RC-3 | rotation=0 byte-identity | 회전 0 프레임의 모든 편집 동작은 현행과 byte-identical해야 한다 (역회전 항등·앵커 보정 0·클램프 확장 0). 전체 기존 verify 패밀리가 이 계약의 검증관이다. |
| RC-4 | 화면→선언: 역회전 후 기존 수학 | 화면 델타는 `inverseRotateDelta`(역회전, 회전 0이면 항등)로 선언(S) 공간 델타로 강등한 뒤 **기존 수학을 그대로** 통과시킨다. `_computeNewSize`·`_computeNewPosition`의 내부 수학을 회전 때문에 수정하지 않는다. |
| RC-5 | 선언→화면: 회전 AABB/쿼드 | 화면 좌표가 필요한 곳(히트·클램프·프리뷰)은 `rotatedAabbOf()`/`getBoundingClientRect()`(회전 transform 반영)을 쓴다 — 스켈레톤 rect는 회전 시 과소 포함이다. |
| RC-6 | 엔진 S-공간 수학 불변 | 엔진 내부(래핑·그리드·오버랩 간격·absRect)는 계속 S 공간에서 계산한다 (v1 R6 승계). v2 변경은 **편집 레이어 + 프레임 DOM**에 국한된다. 엔진 회전 기반(absTransform/absTransformS/rotatedAabbOf/resolveRotatedCrossPage)은 이미 완결돼 있고 v2가 이를 소비한다. |

### 기능 동등성 요구 (사용자 원문)

> "누락되는 부분없이 기존의 모든 기능을 회전프레임에 동일하게 적용"

즉 아래 §4의 전 기능 표에서 "v1 상태"가 "가드/차단/강등"인 항목이 하나도 남지 않아야 한다. 추가로 사용자가 명시한 시맨틱:

> "크기 고정도 안되고(mm일경우 mm, 단일 경우 단... 단일 경우 단크기 변경으로 인한 크기 조정은 렌더링시점에서 처리하는것이지 단크기는 그대로 유지되는게 맞음)"

→ static 프레임의 **선언은 단수(컬럼 개수)**이고, 단 너비→mm 변환은 렌더 시점 공식(`absWidth` 등)이 소유한다. 리사이즈는 단수를 바꾸지 mm을 직접 바꾸지 않는다. absolute는 mm가 선언이다. 이 시맨틱은 회전 여부와 무관하게 동일하게 적용된다 (§4-1).

---

## 1. 좌표 모델 — 연산별 변환 소스 (구현의 핵심 표)

세 좌표 공간 정의는 `FRAME_ROTATION.md` §1을 그대로 승계한다 (S/P/T). 편집 연산이
"화면 델타"를 "선언 공간 델타"로 바꿀 때 **어떤 변환의 역을 쓰는지**가 연산마다 다르다 —
이 표가 틀리면 전부 틀린다.

| 연산 | 화면 델타 → 선언(S) 공간 | 변환 소스 | 근거 |
|---|---|---|---|
| **이동 (move)** | `inverseRotateDelta(frame.engine.parent.absTransform, dxMm, dyMm)` | **부모** absTransform | 프레임 자기 회전은 중심 기준이라 `left/top` 병진에 무관하다. 부모 체인의 회전(Σθ_조상)이 부모 로컬 공간을 회전시키므로 그 역만 필요. **현행 코드**(L1520/L3417)와 동일 — 변경 없음. |
| **리사이즈 (v2 신규)** | `inverseRotateDelta(frame.engine.absTransform, dxMm, dyMm)` | **자기** absTransform | 리사이즈 핸들은 프레임의 회전된 로컬 축(Σθ = 조상+자기)을 따라 움직인다. 선언 rect의 가로/세로축은 화면에서 R(Σθ) 방향이므로 역회전에 Σθ 전체가 필요하다. |
| **시각 앵커 보정 (v2 신규, absolute)** | 보정량 산출에 **자기 `rotation`만** 사용 (`frame.rotation ?? 0`) | 호스트 transform | 보정은 "부모 로컬 점의 보존"이고 부모 변환은 강체라 양변에 동일하게 적용돼 상쇄된다 (§4-2 수식 유도 참조). |

핵심 규칙:

- `inverseRotateDelta(t, dx, dy)` (`src/engine/affine-transform.ts:252`)는 `t.b, t.c ≈ 0`이면
  **항등**(델타 그대로)을 반환한다 — 이 fast-path가 RC-3 byte-identity를 구조적으로 보증한다.
  회전 0 문서에서 이 함수는 비용도 변화도 없다.
- ⚠️ **180° 경계 (리뷰 A-1)**: fast-path 술어 `|b|≤ε ∧ |c|≤ε`은 θ=180°(또는 −180°)에서도 참이다
  (`cos π = −1`, `sin π ≈ 1.22e−16`). 그러나 180°의 선형부는 `−I`이므로 역회전은
  `(−dx, −dy)`여야 한다 — fast-path가 이를 항등으로 오판해 이동/리사이즈 방향이 반전된다.
  `isTranslationOnly`(`affine-transform.ts:93`)도 동일 술어라 180° 프레임이
  `printPostData`에서 `rotated=false`로 처리된다(`frame-engine.ts:1066-1074`) — **화면은 회전,
  인쇄는 미회전**(WYSIWYP 위반). 회전 0 byte-identity(a=1)는 유지되므로 RC-3은 안전하다.
  **확정(2026-11-09, A-1→(a))**: fast-path에 `t.a > 0`(또는 `a≈1 ∧ d≈1`) 조건을 추가하고
  `isTranslationOnly`에도 동일하게 반영한다(180° 정규화 없음). 검증: V2-19, 변이 M-6.
- 델타의 px→mm 변환(`manager.screenDeltaToMm`)은 **회전보다 먼저** 한다. px→mm는 균등
  스케일이라 회전과 교환한다(순서 무관) — 현행 move 경로(L1520)와 동일한 순서를 유지한다.
- `inverseRotateDelta`는 순수 회전 선형부(직교)에만 유효하다. 변환 체인은 회전+병진만
  허용하므로(§FRAME_ROTATION §1) `absTransform`의 선형부는 항상 R(Σθ)다 — 전제 성립.

---

## 2. 걸침(스팬) × 회전 — 모델 계약 (D3 v2)

> ⚠️ **b안 전환 (2026-11-10, 사용자 확정 "b로 하도록")**: 본 절의 "회전 프레임은
> descriptor를 쓰지 않고 SAT 자동 감지" 모델은 **폐기**됐다. 회전은 표시 파라미터
> (RC-6 — 엔진 S-공간 수학 불변)이고, 걸침 descriptor(destCount/destWidth)는 S-공간
> 선언이므로 회전과 무관하다. 따라서 회전 프레임도 비회전과 **동일한 descriptor 경로**
> (`encodeSpanDrop/Resize/Collapse` → `resolveCrossPage`)로 걸침을 해석한다. SAT
> (`resolveRotatedCrossPage`/`quadIntersectsBox`)와 `CrossPageResolution.rotated`
> 필드는 제거됐고, 편집 레이어의 조기 스킵 가드(§4-6/§4-7)도 전면 제거됐다. 아래
> §2 본문은 v2(폐기 전) 이력으로만 남긴다. 상세는 §10 "b안 전환" 기록 참조.

회전 프레임의 걸침 모델은 **선언형 descriptor를 쓰지 않는다**(v1 D3 승계, 성격 재정의):

1. **엔진 단일 소스**: 회전 프레임의 걸침은 `resolveRotatedCrossPage`(`src/engine/cross-page-span.ts:155`)의
   **SAT 자동 감지**가 유일한 정의다. 선언 rect를 회전한 쿼드가 인접 면 사각형과 교차하면
   걸침(관여 면·렌더 rect·`rotated: true` 해석), 교차가 소멸하면 자동 해제. 커밋
   `doc.layout()` → `DocumentEngine._resolveOneFrame`(`src/engine/document-engine.ts:525`)이
    매 레이아웃마다 재감지한다. **이건 가드가 아니라 모델이다** — 회전 쿼드의 "몇 단을
    걸치는가"는 descriptor(destCount/destWidth)로 표현할 수 없고 기하 교차가 유일한 정의다.
    ⚠️ **SAT 부호 전제 (리뷰 B-6, 확정 2026-11-09)**: `resolveRotatedCrossPage`는 `rad = (-rotation·π)/180`
    (`cross-page-span.ts:169`)로 쿼드를 회전하지만, 렌더/transform은 `rotationAboutCenterTransform`
    (`affine-transform.ts:137-147`, `+θ`)을 쓴다 — 같은 `frameData.rotation`을 반대 부호로
    해석한다. **결정**: 4사분면 실측으로 부호를 확정한 뒤 **transform 관례(CSS 시계방향, `+θ`)에
    맞춰 SAT를 통일**한다(반대쪽 부호 제거, 리스크 R-10).
2. **편집 레이어 규칙 (v2 신규)**: `rotation !== 0` 프레임은 **선언형 스팬 인코딩 경로 전부를
   조기 스킵**한다 — `encodeSpanDrop`/`encodeSpanInsert`/`encodeSpanResizeLeft/Right`/
   `encodeSpanCollapse`를 부르는 모든 편집 지점(§4-7 표)에서 `rotation !== 0`이면 그 경로를
   건너뛰고 **표준 이동/리사이즈/reparent 경로**로 커밋한다. 커밋 후 `doc.layout()`이 SAT를
   재감지해 걸침이 자동으로 등록/해제된다. 결과: 회전 프레임에 descriptor를 쓰는 경로가
   사라지므로 D3 erase `console.warn`도 편집 중 발생하지 않는다(D3 소거 로직 자체는 외부
   데이터 주입 descriptor에 대한 방어로 존속).
3. **회전 프레임의 "비걸침→걸침"**: 드래그/리사이즈로 쿼드가 인접 면과 교차하면 커밋 시
   자동 등록된다 — 비회전의 "드래그로 면을 넘으면 스팬 생성(D-9)"에 대응하는 회전 버전이다.
   역방향(걸침→비걸침)도 교차 소멸 시 자동 해제된다. **회전 스팬의 단 구성은 frame-local
   그리드 슬라이스**(선언 단일 면 그리드, `_spanGridOptions` R-3)를 유지한다 — rev 7 연속
   균등 단은 비회전 declarative 스팬 전용이다. 회전 스팬은 선언 rect를 그대로 회전해
   보여주므로(R-4 폭 오버라이드 없음) 콘텐츠는 자기 그리드를 유지한 채 시각적으로 폴드를
   넘는다.
4. **크기 고정 시맨틱 (사용자 명시)**: static 회전 프레임의 리사이즈는 **단수(선언 width)와
   라인 수(선언 height)를 바꾼다** — mm 폭은 렌더 시점 파생(`absWidth`/`_snapAbsoluteResize`
   소비 그리드 좌표)이므로 직접 저장하지 않는다. absolute는 mm가 선언이다. 회전은 이
   시맨틱에 아무 영향을 주지 않는다(선언 공간 불변, 회전은 표시).
5. **스팬 속성 UI**: 회전 프레임은 descriptor가 없으므로 스팬 속성 패널(destCount/destWidth
   편집)이 대상으로 삼을 데이터가 없다 — 호스트 앱(layout-ui)의 속성 다이얼로그는
   `rotation !== 0` 프레임에 스팬 섹션을 숨긴다(편집 불가 데이터의 표출 방지). 라이브러리
   수정은 불요(호스트 앱 표시 규칙이므로), 본 문서에 규칙만 명시한다.

---

## 3. 가드 제거 목록 (전수 — 구현 체크리스트 #1)

아래는 v1 가드의 **전수 목록**이다. 각 항목을 제거하고, 제거 자체를 회귀 표본(§6)이 방어한다.

| # | 위치 | 현재 코드 | 제거 후 |
|---|---|---|---|
| G-1 | `src/edit/layout-edit-controller.ts:1242` (`_startResize`) | `if (frame.rotation !== undefined) return;` | **삭제** — 리사이즈 진입 허용 (§4-1) |
| G-2 | `src/components/layout/frame.element.ts:470` (`_applyStyle` 주입 CSS) | `@media screen { :host([rotated]) .resize-handle { display: none !important; } }` | **삭제** — 회전 프레임도 8개 핸들 표시. 핸들은 호스트 shadow 내부라 `rotate(θ)` transform을 공짜로 승계한다(위치 수정 불요). |
| G-3 | `src/edit/edit-manager.ts:3168` (`set insertMode`) | `if (mode && this._selectedLayouts.some(isRotatedFrame)) return;` | **삭제** — insert 모드 진입 허용 (§4-4) |
| G-4 | `src/edit/edit-manager.ts:4113` (`loadPlaceGun`) | `if (this._selectedLayouts.some(isRotatedFrame)) return;` | **삭제** — placegun 장전 허용 (§4-5) |
| G-5 | `src/edit/edit-manager.ts:240` (`isRotatedFrame` 함수) | 진입 차단용 술어 | **함수 삭제**(G-3/G-4 제거로 사용처 소멸. 만약 다른 사용처가 남으면 그 호출 지점의 가드도 본 표에 추가해 제거). ⚠️ **공개 API 주의 (리뷰 B-4)**: `isRotatedFrame`은 `export function`이며 `src/edit/index.ts`→`src/index.ts`의 `export *`로 재수출된다. 삭제는 호스트 앱 대상 파괴적 변경이므로 **deprecate(1 릴리스 유지) 또는 barrel 정리**를 병행한다. |
| G-6 | `src/edit/layout-selection-controller.ts:548` (마키 `_findIntersectingFramees`) | `if (frame.rotation !== undefined) continue;` | **삭제** — 마키 교차 판정은 `frame.getBoundingClientRect()`가 이미 회전 AABB(transform 반영)를 반환하므로 기존 AABB 교차 코드가 그대로 정합(과대 포함 방향, §4-3) |
| G-7 | `src/edit/edit-manager.ts:1719-1745` (`setThreadSelection` 강등) | 회전 소유 프레임 포함 시 교차 구성 거부→focus 소유 프레임 coverage로 강등 | **강등 분기 삭제** — 교차 구성 허용, 마스크 rect 좌표 변환 추가 (§4-9) |
| G-8 | `src/edit/text-edit-controller.ts:2443` (조합 밑줄) | 회전 소유 프레임이면 overlay 미표시 | **가드 삭제** — marker rect에 T_para 적용 (§4-10) |
| G-9 | `src/engine/cross-page-span.ts:269` (`resolveCrossPage`) | `if ((frameData.rotation ?? 0) !== 0) return null;` | **유지하되 주석 교정** — 이건 차단 가드가 아니라 "선언형 해석기는 비회전 descriptor 전용"이라는 모델 정의다(§2-1). 회전 프레임은 이 함수에 descriptor와 함께 들어오지 않는다(편집 레이어가 쓰지 않음, 외부 주입 descriptor는 D3가 먼저 소거). 주석을 "모델 정의"로 서술 변경. |
| G-10 | `src/engine/document-engine.ts` D3 소거(분기 `:533`·호출 `:535`, `console.warn`은 `:558`) | `console.warn('[cross-page] crossPage descriptor erased (D3 rotation) …')` | **유지**(외부 데이터 방어) — v2 편집 경로가 회전 프레임에 descriptor를 쓰지 않으므로 편집 중 warn이 발생하지 않는 것을 표본으로 단언한다(§6 V2-11). ⚠️ **재발 주의 (리뷰 B-5)**: `_resolveCrossPage`의 declared-data backfill(`document-engine.ts:293-299`)이 문서 데이터에 남은 descriptor를 매 `layout()`마다 재주입하면 소거→warn이 **매번 반복**될 수 있다. V2-11(c)는 편집 생성 데이터로 한정하거나 소거 멱등성을 함께 단언한다. |

그 외 **이미 동작하는 회전 경로**(v2에서 불변, 회귀 표본으로만 방어):
클릭→캐럿(`_getOffsetFromPointEngine` 역변환)·드래그 이동(`inverseRotateDelta(parent.absTransform)`)·
reparent(AABB 중심 앵커)·absolute 이동 클램프(회전 AABB 오버행/2, L1566-1572)·크로스페이지 드래그
임시 오버레이(`TransientOverlay.absTransformS` 재앵커)·오버랩 쿼드(§FRAME_ROTATION §4)·
부모 리사이즈 자식 min-bound(`_computeChildMinRightMm/BottomMm`의 `rotatedAabbOf`, L2136-2164)·
printPostData·가상화(회전 AABB footprint + §7 클램프).

---

## 4. 기능별 명세

각 기능: **현 상태 → v2 설계 → 구현 지점 → 수식/경계 조건 → 검증 표본 번호**(§6).

### 4-1. 리사이즈 (8핸들 — v2 핵심 신규)

**현 상태**: G-1/G-2로 전면 차단.

**v2 설계** — 3단계 파이프라인, `_computeNewSize` 내부 수학은 **불변**:

```
[1] 역회전 강등 (진입부, layout-edit-controller.ts _onResizeMouseMove / _applySpanResize 커밋 공통):
    deltaMmX = manager.screenDeltaToMm(dxPx)          // 기존과 동일 순서
    deltaMmY = manager.screenDeltaToMm(dyPx)
    const local = inverseRotateDelta(frame.engine.absTransform, deltaMmX, deltaMmY)
    → 이후 모든 기존 수학에 (local.dx, local.dy)를 넣는다.
    회전 0이면 inverseRotateDelta가 항등 → (deltaMmX, deltaMmY) 그대로 → RC-3 byte-identity.

[2] 기존 수학 통과 (불변):
    - absolute: _computeNewSize의 switch(handle) 8분기 (left/right/top/bottom/코너/Shift 비율)
    - static:   단/라인 양자화 (mmToColumns + Math.round(deltaMmY/lineHeight))
                → "단크기는 그대로 유지" 시맨틱: 선언은 단수·라인 수, mm은 렌더 파생.
    - 최소 크기: static 1단/1라인, absolute 5mm/5mm (기존 effectiveMinW/H — 자식 min-bound 포함)

[3] 시각 앵커 보정 (absolute 전용, v2 신규 — §4-2) + 회전 AABB 클램프 (§4-1b).
    static은 보정 없음: 앵커는 "반대쪽 그리드 셀"(선언 인덱스) — 그리드 양자화된 상태에서
    mm 보정을 인덱스로 표현할 수 없고, 비회전 static도 앵커가 셀 단위이므로 대등하다.
    시각 드리프트(중심 이동으로 반대 모서리가 화면에서 움직이는 것)는 중심 회전 모델(R2)의
    귀결이며 static은 이를 명시적으로 수용한다.
```

**구현 지점**:
- `_startResize` — G-1 삭제.
- `_computeNewSize(frame, state, deltaPxX, deltaPxY)` — **시그니처 불변**. 함수 머리
  (`isAbs`·자식 min-bound 산출 후, absolute/static 분기 전)에 [1] 역회전을 삽입한다:

```ts
const manager = this._manager;
const rawDx = manager.screenDeltaToMm(deltaPxX);
const rawDy = manager.screenDeltaToMm(deltaPxY);
// RC-4: 핸들은 프레임 로컬 축(Σθ)을 따라 움직인다 — 자기 absTransform(Σθ 포함)의
// 역으로 강등한다. 회전 0이면 inverseRotateDelta가 항등이라 기존 경로와 byte-identical.
const local = inverseRotateDelta(frame.engine?.absTransform, rawDx, rawDy);
const deltaMmX = local.dx;
const deltaMmY = local.dy;
```

  이후 기존 `const deltaMmX = manager.screenDeltaToMm(deltaPxX)` 줄을 위 값으로 대체한다
  (실제 호출 지점은 absolute 분기 **1916-1917**, static 분기 **2050-2051** 두 곳 — 역회전은
  분기 공통 앞에서 1회. 리뷰 C-1: 초안의 "1923-1924/2036-2037"은 주석·brace 라인으로 부정확).
  ⚠️ `_computeNewSize`는 mousemove(1329)·mouseup(1398) 외에도 **`_spanResizePreview`(2546)가
  세 번째 호출처**다(리뷰 C-3) — §4-7 조기 스킵을 진입부에 두므로 회전 프레임은 이 경로를
  타지 않지만, 호출처 전수 파악을 위해 기록한다.
- 마우스업 커밋 `_onResizeMouseUp`의 `computedSize = this._computeNewSize(frame, state, deltaX, deltaY)`는
  그대로 호출된다(`_computeNewSize` 내부에서 역회전이 일어나므로 호출부 수정 불요).
- **프리뷰는 공짜**: 비회전과 동일하게 리사이즈 중 `frame.left/width` 선언 setter가 DOM을
  갱신하고, 호스트 `rotate(θ)` transform이 그 위에 적용되므로 회전된 박스가 실시간으로
  리사이즈된다. 회전 전용 프리뷰 경로를 새로 만들지 않는다.
- **ESC 취소**: 기존 `_onResizeKeyDown`(start* 복원)이 선언 공간이라 수정 불요.
- **리사이즈 핸들 커서 방향 (확정 2026-11-09, 리뷰 B-8(ii))**: 핸들은 회전하지만 CSS 커서는
  축정렬이므로, 유효 회전각(θ mod 90°)에 따라 핸들별 커서를 회전 매핑한다 — 90° 배수에서
  `ew↔ns`·`nwse↔nesw` 스왑, 45° 배수에서 축↔대각 전환. 구현 지점은 `frame.element.ts`
  핸들 스타일 주입(§5 step 2).
- **Shift 비율 유지(absolute 코너)**: 기존 수학이 역회전된 로컬 델타 위에서 그대로 동작
  (로컬 축 비율이므로 오히려 회전 프레임에서 더 자연스럽다).

**4-1b. 회전 AABB 클램프 (absolute 리사이즈)**

현행 absolute 리사이즈 클램프는 선언 rect를 부모 안에 가둔다(`maxWidth = parentW - sLeft` 등).
회전 프레임은 선언 rect가 부모 내부여도 **회전 AABB가 부모를 벗어날 수 있다**(§7: footprint/
가상화 히스테리시스/인쇄 블리드 방지). 이동 경로가 이미 같은 문제를 푼 패턴을 쓴다
(L1564-1572 — 오버행/2만큼 max 넓힘). 리사이즈 absolute 분기에 동일 패턴을 적용:

```ts
// 회전 AABB를 부모 안에 가두려면 선언 rect가 아니라 회전 쿼드 AABB로 판정한다.
// 중심 회전이라 오버행은 대칭 → 확장분/2.
// ⚠️ (리뷰 A-4) 오버행은 **리사이즈 후 후보 크기**의 rotatedAabbOf()로 계산한다 — 시작
//    크기로 계산하면 확대 시 상한이 과소가 된다. 또 rotatedAabbOf()는 **P 공간 AABB**이므로
//    parentW/H(부모 로컬)와 동차 비교는 **부모 체인이 비회전**일 때만 정확하다(리스크 R-9,
//    V2-5는 페이지 부모 전제). 회전 부모 중첩 시 부모 로컬로 재강등 필요.
let overhangW = 0, overhangH = 0;
if ((frame.rotation ?? 0) !== 0 && frame.engine) {
  const aabb = frame.engine.rotatedAabbOf();  // 후보 크기 반영 후 재계산
  overhangW = Math.max(0, aabb.absWidth - frame.absWidth);
  overhangH = Math.max(0, aabb.absHeight - frame.absHeight);
}
// 각 핸들 분기의 상/하한을 오버행/2만큼 확장한다:
//   right:  maxWidth  = parentW - sLeft + overhangW/2
//   bottom: maxHeight = parentH - sTop + overhangH/2
//   left:   left 하한 = -overhangW/2  (선언 rect가 부모 좌측으로 나가더라도 회전 AABB는
//           부모 안에 남는다 — 회전에서 "left < 0"은 AABB 유지의 정당한 수단이다)
//   top:    top  하한 = -overhangH/2
// 회전 0이면 overhang = 0 → 기존 0-하한과 byte-identical (RC-3).
// ⚠️ (리뷰 A-3) 이 하한(−overhang/2)은 이동 경로(min 0 유지, L1576-1588)와 **의도적으로
//    다르다**: 이동은 "선언 좌표를 0 이상으로" 두고 AABB 좌측 오버행을 수용하는 기존 동작을
//    유지한다. 리사이즈만 AABB 완전 내포(§4-2 재클램프와 일관)를 목표로 한다.
// static 분기는 그리드 양자화가 부모 그리드 밖을 만들지 않으므로 확장하지 않는다.
```

**경계 조건 요약**: 최소 크기(자식 min-bound 포함)는 선언 공간 — 불변. 자식 보존
(`_computeChildMinRightMm/BottomMm`)은 이미 `rotatedAabbOf` 사용(L2136-2164) — 불변, 표본만.

**멀티 선택 리사이즈 전파 (`_applyMultiResize`)**: 메인 프레임의 선언 델타를 다른 선택
프레임에 그대로 적용한다(`el.left + deltaLeft`). **혼합 회전 다중 선택**에서 각 프레임의
화면 축이 다르다. 단, 전파 델타(`deltaLeft = frame.left - prevLeft` 등,
`layout-edit-controller.ts:1338-1342, 1415-1419`)는 **메인 프레임의 로컬 공간** 차분이므로,
대상 프레임 로컬로 옮기려면 `R_target⁻¹ · R_main`을 적용해야 한다(리뷰 B-1 — `R_target⁻¹`만
쓰면 `R_main`이 누락된다):

```ts
// _applyMultiResize 루프 내 — 각 대상 프레임의 로컬 축으로 재강등.
// 회전 0이면 항등 → 기존 동작 byte-identical.
// 1) 메인 로컬 병진 델타를 메인 absTransform 선형부로 화면(P) 공간에 올리고,
// 2) 대상 absTransform 선형부의 역으로 대상 로컬로 내린다. (forward 선형 델타 회전 헬퍼가
//    필요 — inverseRotateDelta는 역만 제공하므로 순방향은 행렬 곱으로 inline)
const d = inverseRotateDelta(
  el.engine?.absTransform,
  rotateDeltaLinear(mainFrame.engine?.absTransform, deltaLeft, deltaTop),
);
const newLeft = el.left + d.dx;  // …기존 minSize 클램프 유지
```
- **크기 델타**(`deltaWidth`/`deltaHeight`)는 프레임 로컬 축의 스칼라 치수 변화라 회전
  불변(단순 전파) — 변환 대상은 **병진 델타**(`deltaLeft`/`deltaTop`)만이다.
- 회전 0이면 R_main·R_target 모두 항등 → byte-identical. 검증: V2-21.

**검증**: V2-1 ~ V2-8, V2-16.

### 4-2. 시각 앵커 보정 (absolute 리사이즈 — 반대 핸들 화면 고정)

**요구**: 리사이즈 중 **반대편 핸들의 화면(P 공간) 위치가 고정**돼야 한다(PowerPoint/InDesign
관례). 회전 0에서는 "반대 모서리의 선언 좌표 고정"과 동치라 현행이 곧 정답이다. 회전≠0에서는
중심 회전 모델(R2) 때문에 선언만 고정하면 반대 모서리가 화면에서 흐른다 — 보정이 필요하다.

**수식 유도 (구현에 그대로 쓸 것)**:

호스트 변환은 프레임 **자기** θ만 선형부로 적용한다(부모 회전은 T_p에 있고 양변에
동일 적용돼 상쇄 — 보정에 자기 θ만 쓰는 근거). 프레임 로컬 점 q의 부모-로컬 화면 위치:

```
A(q, C) = (left,top) + C + R(θ)·(q − C),   C = (W/2, H/2)
```

고정점 q_fix(선언 공간의 반대 코너/모서리점)의 P 위치 보존 ⟺ (T_p는 강체·단사이므로)
부모-로컬 위치 보존 ⟺

```
left + A.x(q_fix, C_old) − left' − A.x(q_fix', C_new) = 0
→ Δleft = A.x(q_fix, C_old) − A.x(q_fix', C_new)
→ Δtop  = A.y(q_fix, C_old) − A.y(q_fix', C_new)
```

**q_fix 표 (핸들별 고정점 — 각 rect의 로컬 좌표로 표기)**:

| 핸들 | 고정 대상 | q_fix (old rect) | q_fix (new rect) |
|---|---|---|---|
| right | 좌측 모서리선 | (0, 0) | (0, 0) |
| left | 우측 모서리선 | (W, 0) | (W′, 0) |
| bottom | 상단 모서리선 | (0, 0) | (0, 0) |
| top | 하단 모서리선 | (0, H) | (0, H′) |
| se | nw 코너 | (0, 0) | (0, 0) |
| nw | se 코너 | (W, H) | (W′, H′) |
| ne | sw 코너 | (0, H) | (0, H′) |
| sw | ne 코너 | (W, 0) | (W′, 0) |

R(θ)는 CSS 관례(양의 각도 = 시계방향): `R(θ) = [[cosθ, −sinθ],[sinθ, cosθ]]`,
`A.x = C.x + cosθ·(q.x−C.x) − sinθ·(q.y−C.y)`, `A.y = C.y + sinθ·(q.x−C.x) + cosθ·(q.y−C.y)`.

**일반 항 (right 핸들, W→W′, H 불변, q=(0,0))**:

```
Δleft = (W − W′)·(1 − cosθ)/2
Δtop  = −sinθ·(W − W′)/2          // = sinθ·(W′−W)/2
θ=0 → (0,0)  [RC-3 byte-identity]
```

⚠️ **이 일반 항은 원점이 고정되는 핸들(right/bottom/se)에서만 성립**한다(리뷰 A-2).
left/top/nw/ne/sw는 보정 전 새 원점이 이동하므로, 아래 "적용 지점"의 **원점 재산출** 방식을
써야 `(L0−L1)` 항이 누락되지 않는다.

**검증용 worked example (θ=90°, right, W→W′)**: `Δleft = (W−W′)/2`, `Δtop = (W′−W)/2`.
W=100→W′=120이면 `Δleft=−10`, `Δtop=+10` — V2-3 표본이 이 값으로 부호를 고정한다.
구현 시 부호가 어긋나면 **테스트를 고치지 말고** R(θ) 부호 관례(CSS 시계방향)와
q_fix 표를 재확인한다.

**적용 지점**: `_computeNewSize`의 **absolute 분기 return 직전** — 크기 클램프·스냅이 끝난 뒤,
**원점을 옛 원점에서 재산출**한다(가산 방식이 아니라 원점 재계산 — 리뷰 A-2). 보정량을
`left += dl`로 더하면 원점 이동 핸들(left/top/nw/ne/sw)에서 `(L0−L1)` 항이 누락되고, 클램프가
걸리면 크기 차로 이를 역산할 수도 없다. 따라서 `anchorDelta`는 크기만 받는 시그니처가
아니라 **옛 원점(sLeft/sTop)과 옛/새 크기로 직접 재산출**한다:

```ts
// 시각 앵커 보정 (RC: 회전 0 → 항등, no-op) — absolute 전용. 원점 재산출 방식.
const th = (frame.rotation ?? 0) * Math.PI / 180;
if (th !== 0) {
  // q_fix 표: q0 = (sWidth,sHeight) 로컬, q1 = (width,height) 로컬 (핸들별 고정점)
  // B(q,W,H) = (W/2,H/2) + R(θ)·(q − (W/2,H/2))   (부모-로컬, 원점 제외)
  left = sLeft + B.x(q0, sWidth, sHeight) - B.x(q1, width, height);
  top  = sTop  + B.y(q0, sWidth, sHeight) - B.y(q1, width, height);
  // 보정 후 부모 경계 재클램프(§4-1b 오버행 확장 상/하한) — 반대편 고정이 부모 밖으로
  // 밀면 클램프가 우선한다 (드물지만 대형 각도·페이지 가장자리에서 발생).
  left = Math.max(-overhangW/2, Math.min(parentW - width + overhangW/2, left));
  top  = Math.max(-overhangH/2, Math.min(parentH - height + overhangH/2, top));
}
```

`anchorDelta(handle, θ, sWidth, sHeight, sLeft, sTop, width, height) → { left, top }`는 위 원점
재산출을 순수 함수로 래핑한 것으로 `src/utils/host-transform.ts`에 추가하고 `inverseRotateDelta`와
같은 항등 fast-path(`θ===0 → (sLeft, sTop)`)를 둔다. **static 분기에는 적용하지 않는다**
(§4-1 — 그리드 셀 앵커).

**프리뷰 일관성**: rAF 프리뷰(mousemove)와 커밋(mouseup)이 같은 `_computeNewSize`를
통과하므로 보정도 양쪽에 동일하게 적용된다 — 프리뷰 ≡ 커밋(C-5).

**검증**: V2-2, V2-3, V2-4 + 검출력 변이(M-1: 보정 제거 → V2-2/3 FAIL).

### 4-3. 마키 선택

**현 상태**: G-6 제외.

**v2**: 가드 삭제만으로 완결 — `_findIntersectingFramees`의 교차 판정은
`frame.getBoundingClientRect()`를 쓰고, 회전 프레임에서 이 값은 **회전 AABB**(CSS
transform 반영)다. 축정렬 마키 ∩ 회전 AABB는 과대 포함 방향(§FRAME_ROTATION §4.1과 동일
등급 — 실제 쿼드보다 넓게 잡힌다. 회전 90°에서 AABB=쿼드이므로 정확, 45°에서 최대
√2배 과대). 허용 등급으로 명시하고 쿼드 정밀 판정(`quadIntersectsBox`, `cross-page-span.ts:215`
재사용 가능)은 v2.1 옵션으로 남긴다.

**검증**: V2-9.

### 4-4. Insert 모드

**현 상태**: G-3 — 회전 프레임 선택 시 진입 거부.

**v2**: 가드 삭제. 근거: insert 드래그는 **신규 프레임(회전 0)**의 프리뷰/클램프/스냅만
다룬다 — 선택된 회전 프레임의 기하를 소비하지 않는다. 기존 insert 경로(`InsertController`,
`_snapCrossPageStaticPreview`의 신규 프레임 스냅)은 수정 없음. 회전 선택이 insert 드래그
중 시각적으로 방해되지 않는지(오버랩 프리뷰 `TransientOverlay`가 신규 프레임 기하만
사용) 표본으로 확인한다.

**검증**: V2-10.

### 4-5. Place gun

**현 상태**: G-4 — 회전 프레임 선택 시 장전 거부.

**v2**: 가드 삭제. 두 시나리오:
1. **회전 프레임 선택 상태에서 장전** — placegun의 커서 아이템은 신규 콘텐츠라 회전 무관.
2. **회전 프레임을 컨테이너로 클릭 배치** — 컨테이너 히트는 `getBoundingClientRect()`
   (회전 AABB, 과대 포함 방향 — §4-3과 동일 등급). 배치된 콘텐츠는 컨테이너의 자식으로
   호스트 transform을 자동 상속(공짜 회전) — 좌표 수정 불요. 클램프
   (`clampStaticToContainer`/`clampAbsoluteToContainer`)는 컨테이너 **선언** bounds를
   쓰므로 회전 무관(선언 공간 불변).

**검증**: V2-10.

### 4-6. 드래그 이동 × 걸침 전환 (회전)

**현 상태**: 이동 자체는 지원(inverseRotateDelta + reparent). 그러나 면 경계를 넘으면
**선언형 스팬 인코딩 경로**(`_spanDragPreviewRect` → `encodeSpanDrop`/`encodeSpanCollapse`,
`_applySpanDrop`)이 회전을 모른 채 descriptor를 썼다가 커밋 `doc.layout()`에서 D3가 소거
(`console.warn` 스팸) — 프리뷰도 `resolveCrossPage`가 null(회전)이라 실패.

**v2 (§2-2 규칙 구현)**: 아래 지점에 `rotation !== 0` 조기 스킵을 추가한다 —
표준 이동/reparent 경로가 커밋을 소유하고, 커밋 후 `doc.layout()`의 SAT이 걸침을 자동
등록/해제한다:

| 지점 (layout-edit-controller.ts) | 스킵 규칙 |
|---|---|
| `_spanDragPreviewRect` (L3521) | 진입부에 `if ((frame.rotation ?? 0) !== 0) return null;` — 프리뷰는 표준 이동 transform(`applyHostTransform` 병진)이 소유. |
| `_applySpanDrop` (L2725) | 동일 조기 `return false` — 커밋은 표준 move/reparent 경로로. |
| `_snapCrossPageStaticPreview` (L3587) | 동일 조기 `return false` (문서화된 "회전 자유 이동 폴백"이 코드가 된다 — EDITING_LAYOUT L1444 서술 갱신). |
| 크로스페이지 모드 진입 판정(`_resolveCrossPageDrag`) | 회전 프레임은 임시 오버레이 경로는 유지하되(이미 회전 지원 — TransientOverlay.absTransformS 재앵커), descriptor 커밋만 위 규칙으로 차단. |

**결과 동작(사용자 관점)**: 회전 프레임을 폴드 너머로 드래그 → 표준 reparent 프리뷰(병진
transform) → 드롭 → `doc.layout()` → SAT 자동 등록(관여 면 레지스트리) → 화면에 회전된
채 폴드를 넘는다. **descriptor 미기입·warn 0**을 표본으로 단언.

**검증**: V2-11.

### 4-7. 리사이즈 × 걸침 (회전)

**현 상태**: 리사이즈 자체가 차단(G-1)이라 회전 스팬의 리사이즈는 존재하지 않았다.

**v2**: §4-1로 리사이즈가 열리고, 회전 프레임은 descriptor가 없으므로(isSpan=false)
**비걸침 리사이즈 경로**를 탄다. 주의: 비걸침 리사이즈의 D-9 전환 경로
(`_spanResizePreview`/`_applySpanResize`의 `isLeft && !isSpan` — "좌측으로 끌어 이전 면으로
넘어가면 걸침 생성")이 회전 프레임에 descriptor를 만들려 한다 — 이 경로에도 조기 스킵:

| 지점 | 스킵 규칙 |
|---|---|
| `_spanResizePreview` (L2526) | 진입부에 `if ((frame.rotation ?? 0) !== 0) return null;` — 프리뷰는 선언 setter(회전 호스트가 공짜 회전)가 소유. |
| `_applySpanResize` (L2659) | 진입부에 동일 조기 `return null` — 커밋은 일반 리사이즈 경로(`_onResizeMouseUp`의 computedSize 적용)가 소유. |

**결과 동작**: 회전 스팬 상태에서 리사이즈 → 선언 rect 변경 → 커밋 `doc.layout()` → SAT
재감지(교차 유지/확대/해소 자동). "크기 고정" 시맨틱(§2-4)도 이 경로에서 자동 성립.

**검증**: V2-12, V2-13.

### 4-8. 스냅 (그리드/컬럼)

**현 상태**: 이동 스냅(`_snapAbsolutePosition`·`snapMmToGrid`)은 선언(S) 공간에서 동작 —
회전과 무관하게 이미 정합. 리사이즈 스냅(`_snapAbsoluteResize`)은 리사이즈 차단으로
회전 프레임에 도달한 적 없음.

**v2**: **수정 없음**. 스냅 대상(부모 그리드)은 S 공간에 있고, §4-1의 역회전이 델타를
S 공간으로 강등하므로 기존 스냅 수학이 그대로 동작한다. 회전 프레임의 스냅은 "선언 좌표가
그리드에 붙는다"를 의미한다(시각적 모서리는 회전돼 그리드 선에 붙지 않는다 — 중심 회전
모델의 귀결이며, 이동 스냅과 대등).

**검증**: V2-2/3/6이 스냅 켜짐 조건에서 수행(현행 verify 관례와 동일하게 snapEnabled
기본값 사용).

### 4-9. 스레드 교차 프레임 선택 (G-7)

**현 상태**: 체인에 회전 소유 프레임이 하나라도 있으면 교차 구성 거부 → focus 프레임
coverage로 강등(DEF-1/2/3 회귀 방지 목적).

**v2**: 강등 분기 삭제. **오버레이 회전 변환은 추가하지 않는다**(리뷰 B-2 — 이중 회전 방지):

- **확정 (리뷰 B-2)**: 스레드 마스크는 `_acquireThreadMask`(`edit-manager.ts:1963-1973`)가
  `textFrame.shadowRoot`에 `<x-layout-selection data-thread-selection>`을 append한다(1969).
  문단 shadow는 회전 프레임 호스트(`style.transform = rotate(θ)`, `frame.element.ts:594`)의
  **자손**이므로 회전을 **상속**한다. rect는 로컬 px(페이지 절대 mm − `parentAbsRect` 원점
  × ppm)로 두면 회전이 공짜로 적용된다 — `overlay.style.transform = rotate(θ)`를 **추가하면
  이중 회전**이 된다. 따라서 구현은 **강등 분기 삭제만**이고 변환 추가는 금지(§8 DO NOT #8).
- **요구**: 타 프레임 마스크(`data-thread-selection` overlay)와 교차 선택 하이라이트가
  **화면의 회전된 텍스트와 정확히 일치**(±0.5px — thread-selection-browser 관례). 이 정합은
  상속에 의해 구조적으로 성립한다.
- **동일 회전 체인 완화**: v1 대안("동일 회전 체인 요구")은 폐기 — 혼합 회전 체인도
  프레임별 상속으로 정합한다.

**검증**: V2-14 + 기존 thread-selection-browser/canvas-thread-editing 전체 회귀.

### 4-10. 조합(IME) 밑줄 — 회전 문단 (G-8)

**현 상태**: 회전 소유 프레임이면 overlay를 그리지 않음(조합 본문은 drawList에 정상 반영).

**v2**: 가드 삭제만 (marker rect 변환 불요 — 리뷰 B-2):

- `text-edit-controller.ts` L2443 가드 제거.
- **확정**: 조합 밑줄 overlay는 `_ensureCompositionOverlayEl`(`text-edit-controller.ts:2376-2388`)이
  `this._textFrame.shadowRoot`에 append한다(2386) — 문단 shadow는 회전 프레임 호스트의 자손이라
  회전을 **상속**한다. rect는 로컬 px(페이지 절대 mm − `parentAbsRect` 원점 × ppm)로 두면
  회전이 공짜로 적용된다. `applyTransform(...)/rotate`를 **추가하면 이중 회전**이 된다
  (§8 DO NOT #8). `_ccShiftFor`는 offset 정규화 헬퍼(좌표 변환이 아님)다.
- DEF-1/2/3 회귀: `verify-canvas-thread-editing` 10항목 전체 회귀로 방어.

**검증**: V2-15.

### 4-11. 이미 회전 경로인 기능 (변경 불요 — 회귀 표본으로 방어)

| 기능 | 근거 | 회귀 스크립트 |
|---|---|---|
| 클릭→캐럿/텍스트 드래그 | §6.1 역변환 (`_getOffsetFromPointEngine`) | caret-parking 48·interaction-parity |
| 이동(단일·다중) | inverseRotateDelta(parent) L1520/L3417 | move-content 128·document-edit 55 |
| Reparent | AABB 중심 앵커(§6.2 지원 행) | rotation-reparent 5 |
| absolute 이동 클램프 | 회전 AABB 오버행/2 (L1566) | rotation-edit 23 |
| Tab 프레임 순환 | `isFrameSelectable`(L2906)은 lock/role만 판정 — 회전 제외 없음(이동/선택 가능 프레임 대상) | interaction-parity |
| 크로스페이지 드래그 임시 오버레이 | TransientOverlay.absTransformS 재앵커 | cross-page-overlap 6·transient-image-overlay 4 |
| 오버랩 회피(쿼드) | §FRAME_ROTATION §4 단계 3 | rotation-textWrap 23·cross-page-overlap-node 16 |
| 부모 리사이즈 × 회전 자식 min-bound | rotatedAabbOf (L2136/2163) | V2-16 신규 표본 |
| 오버플로 표시 | 호스트 boxShadow 통일(B-38, 렌더 모드·회전 무관 — rotate가 host boxShadow를 같이 회전) | overflow-indicator 9 |
| 가상화 park/unpark·C3 pin | 회전 AABB footprint + resolveRotatedCrossPage pageNumbers | virtualization·cross-page-vpin |
| printPostData 회전 | 단계 2 완료 | rotation-print 29·pdf-gen 40 |
| 직렬화 round-trip | omit-when-zero(§8) | rotation-transform 44·fidelity 42 |
| 이미지 objectFit·휠 비율 리사이즈 | 엔진 S-space displayRect + 균등 스케일(회전 불변) | image-edit-mode 64 |
| Undo/redo | 선언 setter 경로 불변 — v2도 선언 공간만 쓰므로 자동 | document-edit·engine-node |

### 4-12. 회전 프레임 내부 콘텐츠 드래그 (이미지 이동·테이블 리사이즈 — 감사로 발견한 누락 경로)

**현 상태**: 가드가 **아니라** 가드 없이 방치된 잘못된 경로다. 두 경로 모두 화면 델타를
원시로 S-공간 선언 좌표에 적용한다:

| 지점 | 현재 코드 | 문제 |
|---|---|---|
| `src/edit/image-edit-controller.ts:241-242` | `dxMm = screenDeltaToMm(ΔclientX)` → `image.x = start + dxMm` | 이미지 x/y는 소유 프레임 S-로컬 공간 — 회전 프레임 내부에서 드래그하면 화면 축≠프레임 로컬 축이라 **방향이 틀린다** (예: θ=90°에서 화면 우측 드래그가 이미지 y축 이동이어야 하는데 x에 적용). |
| `src/components/layout/table.element.ts:782-811` (`_onTableResizeMouseMove`) | `dx = clientX - startMouseX` → **컬럼 폭(v-핸들)/행 높이(h-핸들)** 에 적용(`_applyColumnResize`/`_applyRowResize`, 801-808) | 동일 — 테이블 리사이즈 핸들(테이블 shadow 내부라 회전은 공짜)의 드래그 델타가 원시 화면 축. (문서 초안의 "테이블 width 적용"은 부정확 — 실제는 컬럼/행 단위) |

**전수 감사 규칙 (구현자는 이 grep을 재실행해 신규 경로를 잡는다)**:

```
grep -rn "screenDeltaToMm" src/edit/ src/components/
grep -rn "event.clientX - .*startMouse\|clientY - .*startMouse" src/components/layout/
```

→ 소비자가 **S-공간 선언 좌표를 쓰는 경우**(이미지 x/y·테이블 컬럼/행) 반드시 §1 표의
역회전 패턴을 적용한다. `layout-edit-controller.ts`의 L1513/L3411(이동 — 이미 역회전됨)과
L1916/L2050(리사이즈 — §4-1에서 수정)은 제외 목록.

⚠️ **점 매핑(point-mapping) 경로도 회전 감사 대상 (리뷰 B-3)**: 위 grep은 "델타"만 잡는다.
회전 컨테이너에서 **점을 로컬 mm로 매핑**하는 아래 경로는 AABB(축정렬)를 쓰므로 회전 시
로컬 좌표가 틀린다 — insert/placegun의 컨테이너 배치 시나리오에서 회전 컨테이너를 허용한다면
역회전 강등이 필요하다(또는 v2.1로 유예하고 명시):

| 경로 | 현재 | 회전 시 |
|---|---|---|
| `insert-controller.ts` `_screenToContainerMm`(692-705)·`_updatePreview`(831-914) | `screenPxToMm(clientX - rect.left)` (AABB) | 회전 컨테이너에서 로컬 mm 오매핑 |
| `place-gun-controller.ts` `_screenToContainerMm`(580-596)·`_findPatternContainer`(498-528) | `screenPxToMm(clientX - rect.left)` (AABB) | 동일 |

⚠️ **테이블 ppm/scale (리뷰 B-7)**: `_onTableResizeMouseMove`는 `this._getPpm()`(페이지 ppm,
scale 미반영, `table.element.ts:400`)으로 나누지만, `EditManager.screenDeltaToMm`
(`edit-manager.ts:729`)은 `ppm * scale`을 쓴다. 줌(scale≠1)에서 테이블 리사이즈가 이미
어긋난다(기존 결함). v2의 역회전 패치 후에도 남으므로, scale 반영 여부를 확인·보정하거나
V2-18을 scale>1로 확장한다.

**v2 수정** — §4-1과 동일한 패턴(소유 프레임 absTransform 역회전, 회전 0 항등):

```ts
// image-edit-controller.ts _onMouseMove rAF 내:
const ownerFrame = image.closest('x-layout-frame') as (LayoutFrameElement & { engine?: { absTransform?: AbsTransform } }) | null;
const d = inverseRotateDelta(ownerFrame?.engine?.absTransform, dxMm, dyMm);
const nextX = this._clampX(state.startX + d.dx);
const nextY = this._clampY(state.startY + d.dy);
```

```ts
// table.element.ts _onTableResizeMouseMove — 소유(조상) 프레임의 absTransform으로
// 화면 델타를 강등 후 기존 width/height 수학에 적용 (회전 0 → 항등 → byte-identical).
// 테이블의 조상 프레임: this.closest('x-layout-frame').
```

- 이미지 **클램프**(`_clampX/_clampY`의 `contentAbsRect`)는 S-공간이라 역회전된 델타와
  정합 — 수정 불요. **휠 비율 리사이즈**는 균등 스케일이라 회전 불변 — 수정 불요.
- 테이블 **행 편집**(TableStructureEditor — 삽입/삭제/병합)은 데이터 조작이라 화면 델타가
  없음 — 수정 불요. 테이블 **셀 선택/키보드**는 회전 host 내부 DOM이라 공짜 회전 — 수정 불요.

**검증**: V2-17, V2-18.

---

## 5. 구현 체크리스트 (파일별·순서)

> 순서는 의존성 정렬이다. 각 단계 끝에 §7의 해당 회귀를 실행한다.

**1단계 — 리사이즈 코어** (§4-1, §4-2, §4-12):
1. `src/utils/host-transform.ts` — `anchorDelta(handle, θ, sWidth, sHeight, sLeft, sTop, width, height)
   → { left, top }` 순수 함수 추가(§4-2 원점 재산출 수식·q_fix 표·항등 fast-path(θ=0→원점 그대로)·
   JSDoc with @example 90° right·left).
2. `src/components/layout/frame.element.ts` — G-2 CSS 규칙 삭제 + 회전 프레임 리사이즈 핸들의
   CSS 커서를 θ에 따라 회전 매핑(리뷰 B-8(ii), §4-1).
3. `src/edit/layout-edit-controller.ts` — G-1 삭제; `_computeNewSize` 진입부 역회전 [1];
   absolute 분기 오버행 클램프 [4-1b]; absolute return 직전 앵커 보정 [4-2];
   `_applyMultiResize` per-frame 역회전.
4. `src/edit/image-edit-controller.ts` — 이미지 드래그 역회전(§4-12).
   `src/components/layout/table.element.ts` — 테이블 리사이즈 델타 역회전(§4-12).
5. 신규 `scripts/verify-rotation-edit-v2.mjs` — V2-1~V2-8, V2-16~V2-18 표본 + 변이 M-1/M-2/M-3.

**2단계 — 걸침 편집 경로** (§4-6, §4-7):
6. `layout-edit-controller.ts` — `_spanDragPreviewRect`·`_applySpanDrop`·
   `_snapCrossPageStaticPreview`·`_spanResizePreview`·`_applySpanResize` 회전 조기 스킵 5곳.
7. V2-11~V2-13 표본 추가(레지스트리·descriptor 미기입·warn 0·단수 선언).

**3단계 — 선택·삽입·플레이건** (§4-3~§4-5):
8. `layout-selection-controller.ts` G-6 삭제; `edit-manager.ts` G-3/G-4/G-5 삭제.
9. V2-9/V2-10 표본.

**4단계 — 스레드 교차·조합 밑줄** (§4-9, §4-10):
10. `edit-manager.ts` G-7 강등 삭제 + 마스크 변환; `text-edit-controller.ts` G-8 삭제 +
   (체크리스트 결과에 따라) 변환.
11. V2-14/V2-15 표본.

**5단계 — 문서 갱신**:
12. `FRAME_ROTATION.md` §6.2 → "v2 전환(가드 소거)"로 재작성 + **§12(v2 이력) 추가** (⚠️ §11은
    이미 "검증 계획"으로 점유 — 리뷰 C-6).
13. `EDITING_LAYOUT.md` — L1444("회전 폴백" 서술 → 조기 스킵 규칙), L2089(v1 가드 나열 → v2).
14. `AGENTS.md` — 문서 표 Frame rotation 행은 **이미 존재**(`AGENTS.md:78`)이므로 갱신 불요
    (리뷰 C-7). scripts 목록에 `verify-rotation-edit-v2.mjs` 추가만 남음.
15. `scripts/README.md` — 신규 스크립트 행 추가(⚠️ 기존 `verify-rotation-edit/transform/print/
    overlap` 행도 누락돼 있고 `reparent`·`cross-page-rotation`만 있음 — 리뷰 C-8, 함께 정리 권장).

---

## 6. 검증 계획 — `scripts/verify-rotation-edit-v2.mjs` (신규)

픽스처: bench.html 부트(관례 — 포트 5175/5173 타이틀 검증 프로브 + 자체 스폰, move-content
참조). 페이지 190×260·6단·gap 3·padding 10·fontSize 4·lineGap 1.2. 절대 프레임
`position:'absolute'`(px→mm 좌표는 `d.ppm`로 환산, move-content Y섹션 관례).

| # | 표본 | 단언 |
|---|---|---|
| V2-1 | 회전 프레임(θ=30) 선택 → 핸들 8개 `getComputedStyle.display !== 'none'` | 핸들 표시 (G-2) |
| V2-2 | absolute θ=45, right 핸들 +화면 우측(회전된 축 방향) 드래그 → 선언 width 증가·left/top 앵커 보정·**반대(nw) 코너 화면 좌표 불변(±0.5px)** | 역회전 + 앵커 (§4-1/4-2) |
| V2-3 | absolute θ=90, right, W 100→드래그로 120 | `Δleft=−10, Δtop=+10` 정밀(§4-2 worked example — 부호 고정) |
| V2-4 | absolute θ=30, se 코너 드래그 | 반대(nw) 코너 화면 불변(±0.5px) + width/height 양축 증가 |
| V2-5 | absolute θ=80, 부모 가장자리까지 리사이즈 | 회전 AABB가 부모를 벗어나지 않음(overhang/2 클램프) — `rotatedAabbOf`로 단언 |
| V2-6 | static θ=30, right 드래그 | width(단수) ±1 정수 변경·mm 렌더 폭은 그리드 파생 — "단크기 유지·렌더 시점 변환" 시맨틱 |
| V2-7 | 최소 크기: static 1단/1라인, absolute 5mm로 축소 시도 → 하한 클램프 + 자식 있는 프레임 축소 → 자식 min-bound(rotatedAabbOf)가 하한 상향 | §4-1 경계 |
| V2-8 | **rotation=0 리사이즈 전 회귀** | 기존 move-content 128·document-edit 55 전체 ALL PASS가 곧 증명 (신규 표본 아님 — 회귀 관문) |
| V2-9 | θ=30 프레임 위로 마키 드래그 | 선택됨(AABB 교차) + 비회전 회귀는 기존 suite |
| V2-10 | θ=30 선택 상태 → insertMode 진입 성공 + placegun 장전 성공 + 회전 컨테이너에 placegun 배치(컨테이너 transform 상속 — 하위 텍스트가 회전 표시) | G-3/G-4/G-5 |
| V2-11 | θ=45 프레임을 p1→p2 폴드 너어 드래그·드롭 | (a) 커밋 후 `resolveRotatedCrossPage` 재감지로 관여 면 2개 등록(engine 레지스트리/`crossPageSpan.rotated`), (b) `data.crossPage === undefined`(descriptor 미기입), (c) console.warn("D3 rotation") 0건 (G-10 방어 성립 실증) |
| V2-12 | 회전 스팬(폴드 교차 상태)에서 right 리사이즈 확대/축소 | 커밋 후 SAT 재감지 — 확대: 교차 유지, 축소: 교차 소멸 시 자동 해제(관여 면 1개) |
| V2-13 | static 회전 프레임 width 3단→5단 리사이즈·왕복 | 선언 width가 단수로 왕복(3→5→3)·mm 폭은 파생값 왕복 — 크기 고정 시맨틱 |
| V2-14 | 혼합 체인(f1 비회전 + f2 θ=30) 교차 선택 드래그 | 강등 없음(양 프레임 마스크 존재) + 회전 f2 마스크가 화면 회전 텍스트와 ±0.5px 정합 |
| V2-15 | θ=30 문단 2번째 스레드 프레임 IME 조합 | 조합 밑줄 overlay 존재 + 회전된 글자 아래 ±0.5px 정합(CT-1류) |
| V2-16 | 회전 자식(θ=45) 가진 부모 리사이즈 축소 | 자식 min-bound가 rotatedAabb 기준 — 부모가 자식 회전 AABB를 자르지 않음 |
| V2-17 | θ=90 회전 프레임 내부 이미지 드래그(화면 우측) | 이미지 **y**(프레임 로컬)가 증가하고 x 불변 — 방향 정합(§4-12; θ=0에서 기존 image-edit-mode 64항목이 회귀 방어) |
| V2-18 | θ=90 회전 프레임 내부 테이블 리사이즈 핸들 드래그 | 화면 세로 드래그가 **행 높이**(h-핸들)/가로가 **컬럼 폭**(v-핸들)에 적용 — 방향 정합(§4-12) |
| V2-19 | θ=180(또는 −180) 프레임 이동·리사이즈·printPostData | 델타가 `(−dx,−dy)`로 반전·printPostData에 `rotation` 포함(또는 fast-path 결정에 따른 정합 단언) — 리뷰 A-1 |
| V2-20 | absolute θ=45, **left/top/nw/ne/sw** 핸들 각각 리사이즈 | 반대편(고정점) 화면 좌표 불변(±0.5px) — 리뷰 A-2 (right/se는 V2-2/3/4가 커버) |
| V2-21 | 혼합 회전 다중 선택(메인 θ=30 + 대상 θ=90) 리사이즈 | 병진 델타가 R_target⁻¹·R_main으로 재강등 — 대상 원점 이동이 화면 축과 정합(리뷰 B-1) |

**검출력 변이 (수정 되돌림 → 해당 표본 FAIL 실측 — B-관례)**:
- M-1: 앵커 보정 제거 → V2-2/V2-3/V2-4 FAIL(반대 코너 흐름).
- M-2: `_computeNewSize` 역회전 제거 → V2-2 FAIL. (단, 45°에서 역회전 제거 시 width는 "0"이
  아니라 **dx/√2**만큼 변하므로, 단언은 "width 미변화"가 아니라 **정확한 로컬 델타**여야
  검출력이 생긴다 — 리뷰 D.)
- M-3: overhang 클램프 제거 → V2-5 FAIL.
- M-4: 걸침 스킵 제거(회전이 descriptor를 씀) → V2-11 FAIL(warn 1건+descriptor 기입).
- M-5: 이미지 드래그 역회전 제거 → V2-17 FAIL(θ=90에서 화면 우측 드래그가 x에 적용).
- M-6: fast-path 180° 경계 처리 미반영 → V2-19 FAIL(이동 방향 반전/print rotation 누락).
- M-7: `anchorDelta` 원점 재산출을 크기-only 보정으로 퇴행 → V2-20 FAIL(left/top 원점 이동 누락).

**기존 회귀 관문(전량)**: tsc 0에러 · move-content 128 · document-edit 55 · geometry 104 ·
fidelity 42 · threading 17+104 · print-node 14 · rotation(transform 44/print 29/overlap 23/
edit 23/reparent 5) · overflow-indicator 9 · 브라우저 5종+remount-canvas·canvas-thread-editing·
thread-selection 21·interaction-parity 21·visual-render 9·virtualization·engine-node 25 ·
snapshot byte 동일 · dist 스탬프 · pdf-gen 40.

---

## 7. 리스크 레지스터

| # | 리스크 | 등급 | 완화 |
|---|---|---|---|
| R-1 | 앵커 보정 부호 오류(CSS 시계방향 vs 수학 반시계) | 상 | V2-3 worked example이 부호 고정 — 부호 어긋 시 테스트가 아니라 R(θ) 관례 재확인(§4-2) |
| R-2 | 마스크/조합 밑줄 좌표계 오염(DEF-1/2/3 재발) | 상 | **상속 확정(리뷰 B-2)** — overlay는 문단 shadow 내부라 회전 상속, 가드 삭제만 + canvas-thread-editing·thread-selection 전체 회귀 |
| R-3 | static 앵커 부재의 시각 드리프트 체감 | 중 | 명시적 스펙(그리드 셀 앵커, §4-1) — 체감 불만 시 v2.1에서 static에도 mm 보상을 absolute 전환으로 해결하는 별도 안 |
| R-4 | 혼합 회전 다중 선택 전파 왜곡 | 중 | `_applyMultiResize` 병진 델타를 **R_target⁻¹·R_main**으로 재강등(§4-1, 리뷰 B-1) + V2-21 |
| R-5 | 회전 스팬 SAT 재감지가 리사이즈 중 프리뷰와 커밋 어긋남 | 중 | 회전은 descriptor가 없어 인라인 스팬 프리뷰 자체가 없음 — 선언 setter 프리뷰(공짜 회전) ≡ 커밋(§4-7) |
| R-6 | 마키/컨테이너 히트 과대 포인(45° 최대 √2) | 하 | 허용 등급 명시(§4-3/4-5) — 쿼드 정밀판정은 v2.1 옵션 |
| R-7 | D3 warn 소멸 확인 누락 | 하 | V2-11(c)로 단언(단, declared-data backfill 재주입 주의 — 리뷰 B-5) |
| R-8 | 180° fast-path 오판(이동·리사이즈 방향 반전, print rotation 누락) | 상 | fast-path에 `a>0`/`a≈1` 조건 추가(**확정**, §1) + V2-19/M-6 |
| R-9 | 오버행 클램프의 후보 크기·좌표 공간(P vs parent-local) | 중 | 후보 크기 기준 rotatedAabbOf 재계산 + 회전 부모 중첩 시 부모 로컬 강등(§4-1b, 리뷰 A-4) |
| R-10 | SAT 회전 부호 불일치(`resolveRotatedCrossPage` `-rotation` vs transform `+rotation`) | 상 | **기존 엔진 불일치**(리뷰 B-6, **확정**) — 4사분면 실측 → transform 관례(`+θ`)로 SAT 통일(§2-1, §9) |

---

## 8. DO NOT (구현 금지)

1. **엔진 S-공간 수학을 회전 때문에 수정하지 않는다** (RC-6) — 래핑·그리드·absRect·오버랩
   간격은 S 공간 그대로. 회전은 편집 레이어 델타 강등과 화면 소비(rotatedAabbOf)에서만.
2. **회전 프레임에 `crossPage` descriptor를 쓰지 않는다** (§2) — 걸침은 SAT 자동 감지
   단일 소스. 인코더 호출부의 조기 스킵 외에 인코더/해석기 자체를 회전 지원으로 확장하지
   않는다(G-9는 모델 정의로 유지).
3. **`?? 0` 직렬화를 넣지 않는다** — omit-when-zero(§8) 위반, round-trip byte-identity 붕괴.
   회전 판정은 항상 `(rotation ?? 0)` **소비 시점** 규약만 쓴다.
4. **회전 전용 프리뷰 경로를 새로 만들지 않는다** — 선언 setter + 호스트 rotate transform이
   이미 회전 프리뷰를 공짜로 소유한다(§4-1/4-7).
5. **`inverseRotateDelta`의 변환 소스를 혼동하지 않는다** — 이동은 `parent.absTransform`,
   리사이즈는 자기 `absTransform`(§1 표). 이 구분이 본 설계에서 가장 자주 틀릴 지점이다.
6. **기존 회귀 스냅샷(rotation=0)을 타협하지 않는다** — 어떤 표본도 기존 suite 통과를
   전제로 한다(RC-3).
7. **180°를 fast-path로 소거하지 않는다** — `inverseRotateDelta`/`isTranslationOnly`의
   `|b|,|c|≤ε` 술어를 180°에 그대로 쓰면 화면·인쇄가 갈린다(리뷰 A-1). fast-path는
   반드시 `a>0`(또는 `a≈1 ∧ d≈1`)을 함께 확인한다.
8. **shadow 내부 오버레이에 회전 transform을 추가하지 않는다** — 스레드 마스크·조합 밑줄
   overlay는 회전 프레임 호스트의 자손이라 회전을 상속한다(리뷰 B-2). `rotate(θ)`를 또
   적용하면 이중 회전이 된다.

---

## 9. 리뷰 반영 (2026-11-09 — 설계 정합성 재검증)

> 구현 전 **정적 코드 대조 + 수식 재유도**로 검증한 결과를 소급 반영했다. 각 항목의 근거와
> 반영 지점을 기록한다(문서 우선 원칙: 본 절이 상위 절의 규칙을 정정한 경우 여기가 최신).

| # | 결함 | 등급 | 반영 지점 |
|---|---|---|---|
| A-1 | 180° fast-path 오판 (`inverseRotateDelta`·`isTranslationOnly`) — 이동/리사이즈 반전·print 미회전 | 상 | §1 핵심규칙, §8 DO NOT #7, R-8, V2-19, M-6 |
| A-2 | `anchorDelta`가 원점 이동 핸들 표현 불가 + V2 사각지대(right/se만) | 상 | §4-2 일반 항 주의·적용 지점(원점 재산출), §5 step 1, V2-20, M-7 |
| A-3 | §4-1b/§4-2 클램프 하한 모순(0 vs −overhang/2) + V2-5 범위 | 상 | §4-1b(하한 −overhang/2로 통일), V2-5는 페이지 부모 전제 |
| A-4 | 오버행 후보 크기·P vs parent-local 불일치 | 중 | §4-1b 주석, R-9 |
| B-1 | 멀티 선택 전파식 `R_main` 누락 | 중 | §4-1, R-4, V2-21 |
| B-2 | §4-9/§4-10 오버레이 이중 회전 위험 | 중 | §4-9/§4-10(가드 삭제만), R-2, §8 DO NOT #8 |
| B-3 | §4-12 감사가 insert/placegun 점 매핑 누락, "테이블 width" 오기 | 중 | §4-12 표·감사 문단 |
| B-4 | G-5 `isRotatedFrame` 공개 API 파괴 | 중 | §3 G-5 행 |
| B-5 | G-10 라인 오기 + declared backfill 재주입 warn 재발 | 중 | §3 G-10 행, R-7 |
| B-6 | SAT 회전 부호 불일치(기존 엔진) | 상 | §2-1 주의, R-10 |
| B-7 | 테이블 `_getPpm` scale 미반영(기존 결함) | 중 | §4-12 감사 문단 |
| B-8 | G-2 삭제 후 `rotated` 속성 잔존 + 커서 축정렬 UX | 하 | (i) `rotated` 속성은 **유지**(관찰점) · (ii) 커서는 **θ 회전 매핑으로 v2 범위 포함**(확정) — §4-1·§5 step 2 |
| C-1 | §4-1 delta 라인 오기(1923-1924/2036-2037) | 하 | §4-1 구현 지점(1916-1917/2050-2051로 정정) |
| C-2 | §4-1 "함수 첫머리(핸들 파생 후)" 서술 부정확(핸들은 함수 머리에서 파생되지 않음) | 하 | §4-1 구현 지점 문구 정정 |
| C-3 | `_computeNewSize` 세 번째 호출처(`_spanResizePreview` 2546) 누락 | 하 | §4-1 구현 지점 |
| C-4 | span 라인 2521/2654/≈2720 오기 | 하 | §4-6/§4-7 표(2526/2659/2725로 정정) |
| C-5 | `_resolveOneFrame` 529 / D3 warn 536 오기 | 하 | §2-1(525), §3 G-10(533/535/558) |
| C-6 | checklist §11(v2 이력)가 기존 §11 "검증 계획"과 충돌 | 하 | §5 step 12(§12로 정정) |
| C-7 | AGENTS.md v2 행 "추가" 지시가 실제로 이미 존재 | 하 | §5 step 14 |
| C-8 | scripts/README rotation 행 누락(edit/transform/print/overlap) | 하 | §5 step 15 |
| C-9 | `verify-rotation-textWrap.mjs` 미존재(실제 `-overlap`) → 게이트 "textWrap 23" stale | 하 | §6 회귀 관문("overlap 23"으로 정정) |
| C-10 | `RULES.md §1.8` 경로 모호(루트에는 §1.8 없음, 패키지 RULES.md에만) | 하 | §9 본 절에만 기록(선행 목록은 패키지 기준으로 해석) |
| C-11 | `AbsTransform` JSDoc "반시계 방향 +" vs 실제 시계방향 행렬 | 하 | §9 본 절에만 기록(코드 주석 정정은 FRAME_ROTATION.md 소관) |
| C-12 | §4-1 static 설명이 maxLines/fontSize 클램프 미언급 | 하 | V2-6/7에서 §1.8 공식 고정 권고(§9 본 절) |
| C-13 | `quadIntersectsBox`는 module-private(재사용하려면 export 필요) | 하 | §4-3 재사용 문구(v2.1 옵션)에 전제 기록 |

**결정 사항 (2026-11-09, 사용자 확정)**:
1. **A-1 → (a) `a > 0` 조건 추가** — `inverseRotateDelta`/`isTranslationOnly`의 fast-path에
   `t.a > 0`(또는 `a≈1 ∧ d≈1`)를 추가해 180°를 항등으로 오판하지 않도록 한다(180° 정규화 없음).
   `affine-transform.ts`는 엔진 소유이므로 이 수정은 `FRAME_ROTATION.md`와 함께 회전 엔진 오너가 반영.
2. **B-6 → (a) 실측 후 transform 관례(`+θ`)로 통일** — 4사분면 실측으로 `resolveRotatedCrossPage`의
   `-rotation` 부호를 확정한 뒤, CSS 시계방향(transform) 관례에 맞춰 SAT를 `+θ`로 통일한다.
3. **B-8 → (ii) 커서 방향 θ 회전 매핑** — 리사이즈 핸들 커서를 유효 회전각에 따라 회전 매핑해
   v2 범위에 포함한다. (i) `rotated` 속성은 관찰점으로 **유지**한다.

> A/B/C 식별자는 리뷰 보고서와 동일하다. inline 반영이 없는 항목은 위 표의 "반영 지점"을 따른다.

---

## 10. 구현 소급 기록 (2026-11-09, v2 구현 완료 후 감사)

구현 중 본 문서의 규칙과 기존 코드가 어긋난 지점을 소급 기록한다 (헤더 계약).

| # | 발견 | 등급 | 조치 |
|---|---|---|---|
| I-1 | `_computeChildMinRightMm/BottomMm` 회전 자식 분기가 자식 `rotatedAabbOf()`의 **페이지 절대** right/bottom을 `frameAbsLeft/Top` 감산 없이 부모 최소 폭·높이와 비교(좌표 혼용). 원점(absLeft=0) 부모에서만 우연히 정상 — 원점 밖 부모에서 축소가 시작 폭보다 큰 값으로 **점프**. §3이 "불변, 표본만"으로 분류했던 경로의 잠복 결함으로, V2-16 표본이 발견 | 상 | 부모 로컬 right/bottom으로 강등(`(aabb.absLeft − frameAbsLeft) + aabb.absWidth`) 수정. V2-16 표본 8g-a/b + 변이 실측으로 방어 |
| I-2 | §4-1b 오버행의 "후보 크기 기준 재계산"은 별도 구현 없이도 **증분 드래그 수렴**으로 달성됨을 실측(rAF 프리뷰가 직전 후보 크기를 커밋 → 오버행이 후보 추적 → 고정점 `W* = (2(P−L)+H·|sinΣθ|)/(3−|cosΣθ|)` 수렴, 84.34↔이론 84.39). R-9의 "후보 크기 기준" 요구가 자연 충족 | — | A-4 주석을 실측 사실로 정정(§4-1b 주석). R-9 유예 항목에서 고정점 수렴 제외 |
| I-3 | 180° fast-path(A-1) 수정이 print에 미치는 영향 실측: **프레임 항목**은 `isTranslationOnly` 게이트, **문단 항목**은 `effectiveRotationDeg` 게이트(180° 안전) — A-1 전에는 프레임 rect만 미회전으로 emit되는 **항목 간 비정합** 상태였다. V2-19 표본 10a는 "프레임+문단 양쪽 ±180 ≥ 2건" 단언으로 정합을 검증 | — | 10a 단언 강안(≥2건), M-6 변이 실측 |

**구현 완료 시점 검증 요약**: tsc 0에러 · `verify-rotation-edit-v2.mjs` **45항목 ALL PASS**
(V2-1/2/4/5/6/7/9/10/16/17/18/19/20/21 + §4-12 전 경로) · 변이 검출력 **6종 실측**
(M-1/2/3/5/6/7 — M-4는 V2-11 브라우저 표본과 함께 v2.1) · 기존 회귀 전량 통과
(snapshot byte-identical 포함).

---

## 11. b안 전환 기록 (2026-11-10 — 회전 걸침 descriptor 단일화)

사용자 보고("회전 프레임 비걸침→걸침 전환 불가, 정적 회전 프레임 걸침→비걸침 시 단수 변화")
에 대한 조사 결과, v2의 회전 걸침은 §2의 SAT 자동 감지 모델로 분기됐고 그 브라우저 전환
표본(V2-11~13)은 v2.1로 유예된 상태였다. 사용자가 **b안(회전 걸침도 descriptor 기반으로
비회전과 완전 단일화)** 을 확정했다.

| # | 변경 | 위치 |
|---|---|---|
| B-1 | `resolveCrossPage`의 G-9 회전 가드 제거 — 회전 프레임도 descriptor로 해석 | `cross-page-span.ts` |
| B-2 | SAT 제거 — `resolveRotatedCrossPage`/`quadIntersectsBox`/`hasSeparatingAxis`/`declaredRectOf`/`EPS` + `CrossPageResolution.rotated` 필드 삭제 | `cross-page-span.ts` |
| B-3 | `_resolveOneFrame`의 회전→SAT 라우팅·D3 descriptor 소거 제거 — 회전 프레임 descriptor 보존 | `document-engine.ts` |
| B-4 | `_resolveCrossPage`의 `rotated` 특수 분기 제거 — descriptor 존재 시에만 해석 | `document-engine.ts` |
| B-5 | 편집 레이어 회전 조기 스킵 가드 5곳 제거(`_applySpanDrop`/`_applySpanResize`/`_spanResizePreview`/`_spanDragPreviewRect`/`_snapCrossPageStaticPreview`) — 회전 프레임도 인코더 경로 진입 | `layout-edit-controller.ts` |
| B-6 | `_spanGridOptions`의 stale "rotated static R-3" 주석 제거 (회전 스팬도 연속 균등 단) | `frame-engine.ts` |

**의미론**: 회전은 표시 파라미터(회전 0 = 항등)다. 걸침 descriptor는 S-공간 선언이며
회전과 무관하므로, 회전 프레임의 걸침/비걸침 전환은 비회전과 **byte-identical한 기하**를
낸다. 회전이 걸침 descriptor의 생성·해석·소거 어디에도 개입하지 않는다. 회전은 여전히
`rotationDeg`(인바운드 레지스트리)·print 스니펫·호스트 `rotate(θ)`로 전달된다.

**검증**: `verify-cross-page-geometry.mjs` 104항목 ALL PASS(§13 D3 단언 → "회전 +
descriptor → 해석", §15 SAT → "회전 descriptor 기하 = 비회전 동일"로 교체) ·
`verify-cross-page-rotation.mjs` 20항목 ALL PASS(descriptor 걸침·descriptor 보존·
rotationDeg 전달·foreign overlay·sticky 클린업) · `verify-cross-page-fidelity` 42 ·
`overlap-node` 16 · `print-node` 14 · `threading` 17 ALL PASS.

**잔여 과제 (부분 해소)**: 브라우저 CDP 실마우스 회전 걸침 드래그 표본(구 V2-11~13에 대응) —
엔진 계약은 위 검증으로 실증됐고, 드래그→`encodeSpanDrop`은 `...frameData` 확산으로 rotation을
보존하므로 브라우저 경로도 단일화돼 있다.

**브라우저 드래그 높이 부풀림 수정 (2026-11-10, 사용자 보고)**: 회전 걸침 프레임을 드래그로
이동하면 press 순간 높이가 점점 커지는 결함 — `_startDrag`가 `spanStartRect`를
`getBoundingClientRect()`(회전 AABB, 부풀림)로 캡처해 `_spanDropRect` → `encodeSpanDrop`/
`encodeSpanGeometry`의 `lineCountFor(rect.height)`/`rect.height`가 회전분만큼 부풀렸다.
`_captureSpanStartRect` 헬퍼를 추가해 AABB 중심(회전 불변) + 엔진 스켈레톤 치수
(`absWidth`/`absHeight`, mm→px)로 스켈레톤 rect를 재구성한다. 회전 0은 원래 AABB 그대로라
byte-identical(RC-3). 브라우저 CDP 실마우스 표본은 여전히 후속 회귀 방어로 추가 권장.
