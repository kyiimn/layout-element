import { ImageData } from "./image.type";
import { TextFrameData } from "./text-frame.type";
import { TableData } from "./table.type";
import { TextData } from "./text.type";
import type { PrimaryFlowKind } from "./master-page.type";

/**
 * 프레임 배치 모드.
 * - `'static'`: 컬럼 그리드 기반 배치. `left`는 컬럼 인덱스(0부터), `width`는 컬럼 개수(span)를 의미.
 * - `'absolute'`: mm 좌표 기반 절대 배치. `left`와 `width`가 실제 mm 단위 좌표/크기.
 */
export type FramePosition = 'static' | 'absolute';

/**
 * 프레임 테두리 스타일. CSS `border-style`과 동일.
 */
export type FrameBorderStyle = 'solid' | 'dotted' | 'dashed';

/**
 * 프레임 모서리 둥글기 (단위: mm).
 *
 * - 단일 숫자: 네 모서리에 동일한 반경 적용
 * - 객체: 각 모서리(`tl`: 좌상, `tr`: 우상, `br`: 우하, `bl`: 좌하)에 개별 반경 적용
 *
 * **omit-when-zero 직렬화 계약** (docs/ENGINE.md §20.1):
 * 네 모서리가 모두 `0`/`undefined`이면 직렬화 시 `borderRadius` 키 자체를 생략한다
 * (`FrameEngine._normalizeOptionalFields` 정규화). 네 모서리가 동일한 양수이면
 * 단일 숫자로, 그 외에는 `> 0`인 모서리 키만 포함한 객체로 정규화된다.
 *
 * @example
 * ```ts
 * borderRadius: 3;                        // 네 모서리 3mm
 * borderRadius: { tl: 5, tr: 5 };         // 좌상·우상만 5mm
 * ```
 */
export type FrameBorderRadius =
  | number
  | {
      tl?: number;
      tr?: number;
      br?: number;
      bl?: number;
    };

/**
 * 프레임 외곽 경계 형태.
 * - `'rect'` (기본값, 생략): 사각형 — 기존 동작 (borderRadius로 코너 둥글기)
 * - `'ellipse'`: 프레임 크기에 내접하는 타원 (정사각형이면 원)
 * - `'line'`: 프레임 수평 중심선 `(0, H/2) → (W, H/2)`을 따라 그리는 독립 직선 (회전으로 각도 표현)
 *
 * **omit-when-undefined 직렬화 계약**: `'rect'`/생략은 키를 방출하지 않는다.
 * `shape === 'ellipse'`이면 borderRadius(코너 둥글기)는 소비되지 않는다(데이터 보존).
 */
export type FrameShape = 'rect' | 'ellipse' | 'line';

/**
 * 직선 선 모양.
 * - `'solid'`: 실선 (기본값)
 * - `'dotted'`: 점선
 * - `'dashed'`: 파선
 * - `'dash-dot'`: 일점쇄선 (긴 선 - 짧은 점 교대)
 * - `'double'`: 이중선 (2개의 평행 실선)
 */
export type LineStrokeStyle = 'solid' | 'dotted' | 'dashed' | 'dash-dot' | 'double';

/**
 * 직선 끝 처리 (SVG `stroke-linecap` / PDF `LineCapStyle` 1:1 대응).
 * - `'butt'`: 선 끝에서 정확히 절단 (기본값)
 * - `'round'`: 반원 캡 (두께/2 돌출)
 * - `'square'`: 사각 캡 (두께/2 돌출)
 */
export type LineCap = 'butt' | 'round' | 'square';

/**
 * 직선 시작/끝 화살표 모양 (InDesign 표준 8종).
 * - `'none'`: 없음 (기본값)
 * - `'triangle'`: 채운 삼각형
 * - `'triangle-open'`: 열린 V형 화살표 (선 스트로크)
 * - `'stealth'`: 오목한 뒷면의 스텔스 화살표 (채움)
 * - `'circle'`: 채운 원
 * - `'circle-open'`: 빈 원 (테두리만 스트로크)
 * - `'diamond'`: 채운 마름모
 * - `'bar'`: 선에 수직인 막대
 */
export type LineArrowhead =
  | 'none'
  | 'triangle'
  | 'triangle-open'
  | 'stealth'
  | 'circle'
  | 'circle-open'
  | 'diamond'
  | 'bar';

/**
 * 직선(`shape === 'line'`) 전용 스타일 속성.
 *
 * **omit-when-undefined 직렬화 계약**:
 * - `shape !== 'line'`인 프레임에는 방출하지 않는다.
 * - 각 선택 필드는 기본값과 동일하면 정규화 시 생략된다(모두 기본값이면 키 생략 → `resolveLineStyle`이 기본값 복원).
 */
export type FrameLineStyle = {
  /** 선 굵기 (mm, 기본값 0.3, 범위 0.05~50) */
  strokeWidth?: number;
  /** 선 색상 (`ColorRegistry` CMYK 키, 기본값 `'black'`) */
  strokeColor?: string;
  /** 선 색상 Tint 농도 (0–100, 기본 100, omit-when-default). */
  strokeTint?: number;
  /** 선 색상 오버프린트 지정 (생략 시 `[Black]` 100%는 자동 오버프린트, 그 외 false; omit-when-undefined). */
  strokeOverprint?: boolean;
  /** 선 모양 (기본값 `'solid'`) */
  strokeStyle?: LineStrokeStyle;
  /** 선 끝 처리 (기본값 `'butt'`) */
  lineCap?: LineCap;
  /** 시작점(P1) 화살표 모양 (기본값 `'none'`) */
  startArrow?: LineArrowhead;
  /** 끝점(P2) 화살표 모양 (기본값 `'none'`) */
  endArrow?: LineArrowhead;
  /** 화살표 크기 배율 (기본값 1.0, 범위 0.5~3.0) */
  arrowScale?: number;
};

/** 모든 선택 필드가 기본값으로 해석된 직선 스타일 (엔진·DOM·PDF 소비용). */
export type ResolvedLineStyle = {
  strokeWidth: number;
  strokeColor: string;
  strokeTint?: number;
  strokeOverprint?: boolean;
  strokeStyle: LineStrokeStyle;
  lineCap: LineCap;
  startArrow: LineArrowhead;
  endArrow: LineArrowhead;
  arrowScale: number;
};

/**
 * 네 모서리가 모두 숫자로 해석된 모서리 반경 (단위: mm).
 *
 * `unpackBorderRadius`/`resolveEffectiveCornerRadii`(`src/engine/corner-radius.ts`)가
 * `FrameBorderRadius`를 풀어낸 결과 형태다. 클램핑 전 원시 값과 CSS Level 3
 * 비례 축소된 유효 값 모두 이 형태로 표현된다.
 */
export type ResolvedCornerRadii = {
  tl: number;
  tr: number;
  br: number;
  bl: number;
};

/**
 * 프레임의 의미적 역할.
 * - `'group-article'`: 기사 그룹 컨테이너
 * - `'body'`: 본문 영역
 * - `'image'`: 이미지 영역
 * - `'title'`: 제목 영역
 * - `'caption'`: 캡션 영역
 * - `'group-image'`: 이미지 그룹 컨테이너
 * - `'header'`: 면머리 그룹 컨테이너
 * - `'ad'`: 광고 이미지 영역
 * - `'none'`: 역할 미지정 (기본값)
 */
export type FrameRole = 'group-article' | 'body' | 'image' | 'title' | 'caption' | 'group-image' | 'header' | 'ad' | 'none';

/**
 * 다중 면 걸침(스팬) 선언형 descriptor — `FrameData.crossPage`.
 *
 * 선언만 저장한다 (파생 렌더 기하는 저장 금지 — `docs/ENGINE.md § 14` §4).
 * 소유 면은 항상 스팬의 최좌측 면으로 정규화되므로 `direction`은 `'next'` 고정이다.
 * 적용 대상은 면 직속(페이지 자식) 프레임이다 — **회전 프레임도 포함**된다
 * (b안 단일화: 회전 스팬도 descriptor 기반, `rotation`/`rotationDeg` 보존). 중첩 프레임
 * descriptor는 소거된다(§6.4 D5).
 *
 * @example
 * ```ts
 * // static: 2면에 걸치고 끝 면에서 3단 차지
 * { left: 2, top: 0, width: 4, height: 10, crossPage: { direction: 'next', destCount: 1, destWidth: 3 } }
 *
 * // absolute: 2면을 60mm 폭으로 걸침
 * { left: 10, top: 20, width: 80, height: 30, position: 'absolute', crossPage: { direction: 'next', destCount: 1, destWidthMm: 60 } }
 * ```
 */
export type CrossPageDescriptor = {
  /** 걸침 방향 — 소유 면 = 최좌측 정규화이므로 항상 `'next'` */
  direction: 'next';

  /** 걸친 면 수 n (≥ 1) */
  destCount: number;

  /** `position: 'static'` 전용 — 끝 면에서 차지할 단 수 */
  destWidth?: number;

  /** `position: 'absolute'` 전용 — 끝 면 content 좌측 기준 mm 폭 */
  destWidthMm?: number;
};

/**
 * 위치 지정 가능한 컨테이너 데이터.
 *
 * `position` 값에 따라 `left`/`width`의 의미가 달라진다:
 * - `'static'` (기본값): `left`는 컬럼 인덱스, `width`는 차지할 컬럼 개수
 * - `'absolute'`: `left`는 mm 좌표, `width`는 실제 너비(mm)
 *
 * `GridCalculator.create()`가 static 모드의 컬럼 기반 좌표를 실제 mm 좌표(`Rect`)로 변환한다.
 *
 * @example
 * // static 모드: 부모 그리드의 2번째 컬럼부터 3개 컬럼 차지
 * { left: 1, width: 3, position: 'static' }
 *
 * @example
 * // absolute 모드: 부모 기준 (10mm, 20mm) 위치에 50mm×30mm 프레임
 * { left: 10, top: 20, width: 50, height: 30, position: 'absolute' }
 */
export type FrameData = {
  /** 타입 식별자 (리터럴) */
  type: 'frame';

  /** 고유 식별자 (선택) */
  id?: string;

  /**
   * 좌측 위치.
   * - `position: 'static'`: 컬럼 인덱스 (0부터)
   * - `position: 'absolute'`: mm 좌표
   * @unit mm (static 모드에서는 컬럼 인덱스)
   */
  left: number;

  /**
   * 상단 위치.
   * @unit mm
   */
  top: number;

  /**
   * 너비.
   * - `position: 'static'`: 차지할 컬럼 개수 (span)
   * - `position: 'absolute'`: 실제 너비
   * @unit mm (static 모드에서는 컬럼 개수)
   */
  width: number;

  /**
   * 높이.
   * - `position: 'static'`: 줄 수 (lineHeight 배수로 변환됨)
   * - `position: 'absolute'`: 실제 높이
   * @unit mm (static 모드에서는 줄 수)
   */
  height: number;

  /** 배치 모드. 기본값: `'static'` */
  position?: FramePosition;

  /** 렌더링 순서 (z-index). 높을수록 위에 표시됨 */
  zIndex?: number;

  /**
   * 배경색.
   *
   * `ColorRegistry`에 등록된 CMYK 색상 이름(`CMYKColorSet`의 키)만
   * 사용 가능. `ColorRegistry.getCSSColor()`가 `#RRGGBB` hex로
   * 변환한다. 등록되지 않은 이름(또는 CSS 색상 문자열)은
   * 기본 색상 hex로 폴백된다.
   */
  backgroundColor?: string;

  /** 배경색 Tint 농도 (0–100, 기본 100, omit-when-default). */
  backgroundTint?: number;

  /** 배경색 오버프린트 지정 (생략 시 `[Black]` 100%는 자동 오버프린트, 그 외 false; omit-when-undefined). */
  backgroundOverprint?: boolean;

  /**
   * 배경색 투명도. CSS `opacity`와 동일한 0~1 범위.
   *
   * `backgroundColor`와 함께 사용되며, `ColorRegistry.getOpacityHex()`가
   * 0~1 값을 2자리 hex(`00`~`FF`)로 변환하여 `getCSSColor()`가 반환한
   * `#RRGGBB` hex 뒤에 결합한다. 예: `backgroundColor: 'red'`,
   * `backgroundOpacity: 0.5` → `getCSSColor('red') + getOpacityHex(0.5)` →
   * `#FF000080` 형태로 적용.
   * 생략 시 1(불투명)으로 간주한다.
   */
  backgroundOpacity?: number;

  /**
   * 객체 전체 불투명도 (0~1).
   * 프레임의 배경·테두리·내부 텍스트·이미지·표·자식 프레임 전체에 곱연산으로 적용된다.
   * 생략 또는 1이면 완전 불투명(**omit-when-one** — 직렬화 시 키 생략).
   */
  opacity?: number;

  /** 상단 테두리 두께 */
  borderTopWidth?: number;

  /** 우측 테두리 두께 */
  borderRightWidth?: number;

  /** 하단 테두리 두께 */
  borderBottomWidth?: number;

  /** 좌측 테두리 두께 */
  borderLeftWidth?: number;

  /**
   * 테두리 색상.
   *
   * `ColorRegistry`에 등록된 CMYK 색상 이름(`CMYKColorSet`의 키)만
   * 사용 가능. `ColorRegistry.getCSSColor()`가 `#RRGGBB` hex로
   * 변환한다. 등록되지 않은 이름(또는 CSS 색상 문자열)은
   * 기본 색상 hex로 폴백된다.
   */
  borderColor?: string;

  /** 테두리 색상 Tint 농도 (0–100, 기본 100, omit-when-default). */
  borderTint?: number;

  /** 테두리 색상 오버프린트 지정 (생략 시 `[Black]` 100%는 자동 오버프린트, 그 외 false; omit-when-undefined). */
  borderOverprint?: boolean;

  /** 테두리 스타일. 기본값: `'solid'` */
  borderStyle?: FrameBorderStyle;

  /**
   * 프레임 모서리 둥글기 (단위: mm, 기본값: `undefined` = 직각).
   *
   * 프레임 전용 속성이다 — 문단(`TextFrameData`)/이미지(`ImageData`)에는
   * 중복 저장되지 않으며, 소유 프레임의 `FrameEngine.effectiveCornerRadii`/
   * `contentCornerRadii`에서 파생 소비된다 (엔진-우선 원칙).
   *
   * **omit-when-zero**: `0`이거나 모든 모서리가 `0`인 경우 직렬화에서
   * 키가 생략되어 기존 CTS 문서 JSON 및 스냅샷과 바이트 동일성을 유지한다.
   */
  borderRadius?: FrameBorderRadius;

  /**
   * 프레임 외곽 경계 형태 (기본값: `undefined` = 사각형).
   *
   * **omit-when-undefined**: `'rect'` 주입/기본값은 키를 소거해 기존 CTS 문서
   * JSON 및 스냅샷과 바이트 동일성을 유지한다 (`FrameEngine._normalizeShapeField`).
   *
   * `'ellipse'`이면: 배경·테두리·이미지 클리핑·텍스트 라인 인셋·외부 오버랩
   * 회피가 모두 타원 경계를 따른다. `borderRadius`는 무시된다(데이터 보존).
   */
  shape?: FrameShape;

  /**
   * 직선(`shape === 'line'`) 전용 스타일.
   *
   * **omit-when-undefined**: `shape !== 'line'`이면 정규화 시 키를 소거해
   * 기존 CTS/사각/타원 문서 JSON과 바이트 동일성을 유지한다.
   */
  lineStyle?: FrameLineStyle;

  /** 내부 상단 여백 */
  paddingTop?: number;

  /** 내부 우측 여백 */
  paddingRight?: number;

  /** 내부 하단 여백 */
  paddingBottom?: number;

  /** 내부 좌측 여백 */
  paddingLeft?: number;

  /** 프레임의 의미적 역할 (예: 기사 그룹, 본문, 이미지) */
  role?: FrameRole;

  /**
   * 프레임가 담고 있는 콘텐츠의 외부 식별자(UID).
   * 렌더링/레이아웃에 영향을 주지 않는 단순 메타정보이며 `role`과 동일하게 취급된다.
   * `data` setter/`attributeChangedCallback`을 통해 `content-uid` DOM 속성과 동기화된다.
   */
  contentUid?: string;

  /** 그룹 멤버 ID 목록. 쉼표로 구분된 문자열로 직렬화됨 (요소의 JS getter/setter는 string[]로 동작) */
  groupMember?: string;

  /**
   * 소속 lockup id. **파생 인덱스**이며 `DocumentData.lockups[].memberIds`가
   * 진실이다. lockup 미사용 프레임에는 이 필드가 존재하지 않는다
   * (omit-when-undefined — 직렬화 byte-identity 계약).
   *
   * `lockupId` 변경은 레이아웃 무효화(`FrameEngine._generation`/`_dirty`)를
   * 유발하지 않는다 — lockup은 z 슬래브 메타데이터일 뿐 기하를 바꾸지 않는다.
   *
   * @example
   * ```ts
   * // lockup 미사용 (필드 생략)
   * { left: 0, top: 0, width: 2, height: 5, type: 'frame' }
   *
   * // lockup 멤버
   * { left: 0, top: 0, width: 2, height: 5, type: 'frame', lockupId: 'lockup-1' }
   * ```
   */
  lockupId?: string;

  /** 정렬 우선순위 (높을수록 중요). 렌더링 및 레이아웃 배치 시 참조 */
  priority?: number;

  /**
   * 편집 잠금 여부. `true`이면 frame 자체와 내부의 모든 자식 요소가
   * 편집(레이아웃 드래그/리사이즈, 텍스트 편집, 요소 삽입)에서 제외된다.
   * 조상 frame 중 하나라도 lock이면 하위 요소 전부에 적용된다.
   */
  lock?: boolean;

  /**
   * 표시 여부. `false`(숨김)이면 프레임 자신과 모든 하위 항목이 화면 렌더링·
   * 인쇄 데이터(printPostData)·오버랩 회피 대상·편집 이벤트에서 제외된다.
   *
   * 계약 (docs/ENGINE.md §16):
   * - **omit-when-true**: 기본값 `true`는 필드 생략으로 표현한다. 주입 시
   *   `true`이면 키를 소거하며(`FrameEngine._normalizeOptionalFields`),
   *   data round-trip에 `visible: true`가 고착되지 않는다 — 기존 문서
   *   byte-identity 계약의 뼈대다 (V-2).
   * - 숨김 프레임은 `children`·엔진 트리·DOM에서 제거되지 않는다 (V-1).
   *   제외는 소비 지점의 게이트로만 수행된다.
   * - 조상 프레임 하나라도 숨겨지면 하위 전부가 숨겨진 효과를 가진다
   *   (게이트는 ancestor-walk으로 판정).
   * - HTML attribute로는 노출하지 않는다 — JS 프로퍼티 + 데이터 필드만.
   *
   * @example
   * ```ts
   * // 표시 (기본 — 필드를 아예 쓰지 않는다):
   * { left: 0, top: 0, width: 2, height: 5, type: 'frame' }
   *
   * // 숨김:
   * { left: 0, top: 0, width: 2, height: 5, type: 'frame', visible: false }
   * ```
   */
  visible?: boolean;

  /**
   * 프레임 회전 각도 (도, 반시계 방향 +). 프레임 **중심**(border-box 중심)을
   * 기준으로 회전한다 (docs/ENGINE.md § 13.2).
   *
   * 계약:
   * - **프레임만 회전 가능** (`undefined` = 회전 없음 기본). 문단/이미지/테이블은
   *   개별 회전을 지원하지 않는다.
   * - 자식 프레임는 부모의 회전에 따라 **공전**하며(부모 중심 둘레 이동 + 자전),
   *   유효 각도는 체인 각도의 합(Σθ)이 된다.
   * - **omit-when-zero 규약**: 회전 0은 `0`이 아니라 필드 생략(`undefined`)으로
   *   표현한다. 주입 시 `0`이면 소거하는 것이 data round-trip byte-identity
   *   계약의 뼈대다 (ENGINE.md § 13.6).
   *
   * @example
   * ```ts
   * // 10° 기울인 프레임 (중심 기준 반시계 방향 +10°):
   * { left: 10, top: 20, width: 50, height: 30, position: 'absolute', rotation: 10 }
   *
   * // 회전 없음 — rotation 필드를 아예 쓰지 않는다:
   * { left: 10, top: 20, width: 50, height: 30, position: 'absolute' }
   * ```
   */
  rotation?: number;

  /**
   * 다중 면 걸침 선언 (descriptor). 생략 시 단일 면 프레임 — 기존 동작과
   * byte-identical. 렌더 기하는 이 선언에서 파생되며 저장되지 않는다.
   */
  crossPage?: CrossPageDescriptor;

  /**
   * true이면 내부 TableData(natural 모드) 총 높이에 맞춰 프레임 높이를 자동 확장한다.
   * omit-when-false.
   */
  autoHeight?: boolean;

  /**
   * 마스터 프레임 스태킹 레이어.
   * - `'underlay'`(기본값, 생략): 일반 페이지 프레임 아래(바탕)에 배치
   * - `'overlay'`: 일반 페이지 프레임 위(전면)에 배치 (배경 이미지 위에 찍히는 쪽번호·머리글용)
   * omit-when-underlay (`'overlay'`일 때만 직렬화).
   */
  masterLayer?: 'underlay' | 'overlay';

  /**
   * 마스터에서 일반 페이지로 Override(잠금 해제)되어 실체화된 프레임이거나
   * 런타임 투영된 프레임일 때, 원본 마스터 프레임의 `id`를 가리킨다.
   * omit-when-undefined.
   */
  masterOriginId?: string;

  /**
   * @internal 런타임 전용 플래그 — `MasterResolver`가 일반 페이지에 마스터 프레임을
   * 투영할 때만 `true`로 설정한다. `PageEngine.extractData` 및 DOM `_rawData()`에서
   * 이 플래그가 `true`인 프레임은 저장 데이터에서 제외된다. 직렬화 금지.
   */
  _masterProjected?: boolean;

  /**
   * 일반 페이지에서 이 마스터 프레임의 잠금 해제(Override / Detach / Place Gun 자동 해제) 허용 여부.
   * - `undefined` / `true`(기본값, 생략): 잠금 해제 허용 (`omit-when-true`)
   * - `false`: 고정 마스터 요소(쪽번호·머리글·로고 등) — 모든 경로에서 Override 차단
   */
  allowMasterOverride?: boolean;

  /**
   * 마스터 슬롯의 기본 콘텐츠 흐름 프레임 지정 (`'text'` | `'image'`).
   * 슬롯당 종류별로 최대 1개만 지정할 수 있으며, 지정된 프레임은 `allowMasterOverride`가 항상 `true`(생략)로 강제된다.
   * 일반 페이지로 Override 실체화된 후에도 빈 Primary 프레임 탐색을 위해 보존되며, Detach 시 소거된다.
   * omit-when-undefined.
   */
  primaryFlow?: PrimaryFlowKind;

  /** 자식 요소들. 복수의 중첩 프레임이거나 단일 컨텐츠(문단, 텍스트, 이미지, 테이블)이다. */
  children?: FrameData[] | TextFrameData | TextData | ImageData | TableData;
};