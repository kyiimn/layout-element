export const DEFAULT_BORDER_STYLE = 'solid';
export const DEFAULT_FONT_SIZE = 4;
export const DEFAULT_FONT_STYLE = 'normal';
export const DEFAULT_FONT_WEIGHT = 400;
export const DEFAULT_LINE_GAP = 1.25;

/** 행간 계산 모드 기본값. 'ratio' = 기존 동작 (fontSize 배율)과 byte-identical. */
export const DEFAULT_LINE_GAP_MODE: 'ratio' | 'fixed' | 'fixed-min' = 'ratio';

/**
 * fixed/fixed-min 모드에서 lineGap이 생략될 때의 기본 행 높이 (mm).
 *
 * DEFAULT_LINE_GAP(1.25, 배율)이 그대로 mm로 재해석되는 footgun을 방지한다:
 * `lineGapMode: 'fixed'`만 주입하면 lineGap이 DEFAULT_LINE_GAP_FIXED로
 * 해석된다 (기존 lineGap이 명시되어 있으면 그 값을 유지).
 */
export const DEFAULT_LINE_GAP_FIXED = 6;
export const DEFAULT_IMAGE_DPI = 72;
export const DEFAULT_SPACE_RATIO = 0.5;
export const DEFAULT_LETTER_SPACING = -0.1;
export const DEFAULT_WIDTH_RATIO = 1;
export const DEFAULT_INDENT = 0;
export const DEFAULT_TEXT_ALIGN = 'justify';
export const DEFAULT_VERTICAL_ALIGN = 'top';

/** 걸침표 기본값. false = OFF (기존 레이아웃과 byte-identical) */
export const DEFAULT_HANGING_PUNCTUATION: boolean = false;

/** 워드 래핑 기본값. false = OFF (기존 글자 단위 줄바꿈과 byte-identical) */
export const DEFAULT_WORD_WRAP: boolean = false;

/** 밑줄 기본값. false = OFF */
export const DEFAULT_UNDERLINE: boolean = false;

/** 취소선(중앙선) 기본값. false = OFF */
export const DEFAULT_BREAKLINE: boolean = false;

/** 글자 외곽선(outline) 두께 기본값 (em). 0 = 외곽선 없음 */
export const DEFAULT_OUTLINE: number = 0;

/** 밑줄 색상 기본값. 빈 문자열 = 글자 색상을 따름 */
export const DEFAULT_UNDERLINE_COLOR: string = '';

/** 취소선 색상 기본값. 빈 문자열 = 글자 색상을 따름 */
export const DEFAULT_BREAKLINE_COLOR: string = '';

/** 외곽선 색상 기본값. 빈 문자열 = 글자 색상을 따름 */
export const DEFAULT_OUTLINE_COLOR: string = '';

/**
 * 텍스트 스타일 단축키가 주입하는 볼드 굵기 값.
 * 문단 기본값으로 복귀는 런의 fontWeight 필드 제거(`_toggleInlineStyle`)로 수행한다.
 */
export const SHORTCUT_BOLD_WEIGHT = 700;

/**
 * 텍스트 스타일 단축키가 주입하는 외곽선(outline) 두께 (em).
 * UI 툴바(text-style-toolbar-group / text-style-panel)의
 * `OUTLINE_TOGGLE_THICKNESS`와 동일 값이다. OFF(0) → ON 토글 시 주입되며,
 * ON → OFF는 런의 `outline` 필드 제거(`_toggleInlineStyle`)로 수행한다.
 */
export const SHORTCUT_OUTLINE_THICKNESS = 0.02;

/** 텍스트 스타일 단축키의 글자 크기 조절 step (mm). */
export const SHORTCUT_FONT_SIZE_STEP = 0.1;

/** 텍스트 스타일 단축키의 자간/장평/공백비율 조절 step (em·ratio 1%). */
export const SHORTCUT_METRIC_STEP = 0.01;

/** 텍스트 스타일 단축키로 축소 가능한 최소 글자 크기 (mm). 폭 계산 음수 방지. */
export const SHORTCUT_MIN_FONT_SIZE = 0.1;

/** 텍스트 스타일 단축키로 축소 가능한 최소 공백비율 (em). 폭 계산 음수 방지. */
export const SHORTCUT_MIN_SPACE_RATIO = 0;

/**
 * 텍스트 스타일 단축키의 증감량 세트 (엔진 저장 단위).
 *
 * 기본값은 위 개별 상수와 동일하다. 호스트(예: layout-ui)가 업체 표시
 * 단위에 맞춰 `EditManager.shortcutSteps`로 교체한다 — 예: 급(Q) 표시 업체는
 * fontSize step을 0.25mm(=1Q)로 교체해 단축키 1회가 표시값 1만큼 움직이게 한다.
 */
export type ShortcutMetricSteps = {
  /** 글자 크기 증감량 (mm) */
  fontSize: number;
  /** 자간 증감량 (em) */
  letterSpacing: number;
  /** 장평 증감량 (ratio) */
  widthRatio: number;
  /** 공백비율 증감량 (em) */
  spaceRatio: number;
};

/** 단축키 증감량 기본값 — `SHORTCUT_*_STEP` 상수와 동일 (주입 없을 때의 동작). */
export const DEFAULT_SHORTCUT_METRIC_STEPS: ShortcutMetricSteps = {
  fontSize: SHORTCUT_FONT_SIZE_STEP,
  letterSpacing: SHORTCUT_METRIC_STEP,
  widthRatio: SHORTCUT_METRIC_STEP,
  spaceRatio: SHORTCUT_METRIC_STEP,
};

/** 레이아웃 요소 zIndex 최댓값. 90001 이상은 예약 범위이므로 사용 불가 */
export const Z_INDEX_MAX_LAYOUT = 90000;

/** 예약: 리사이즈 핸들 (resize-handle) z-index */
export const Z_INDEX_RESIZE_HANDLE = 99999;

/** 예약: 타입 라벨 (type-label) z-index */
export const Z_INDEX_TYPE_LABEL = 99998;

/** 예약: 삽입 미리보기 오버레이 (insert preview) z-index */
export const Z_INDEX_INSERT_PREVIEW = 99997;

/** 예약: AI 처리 중 오버레이 (ai processing) z-index */
export const Z_INDEX_AI_PROCESSING = 99996;

/** 텍스트 편집 textarea (IME 입력) z-index */
export const Z_INDEX_TEXTAREA = 9999;

/**
 * pixels-per-mm 기본 폴백값 (3.78 = 96dpi / 25.4mm).
 *
 * 페이지 엔진에 접근할 수 없는 경로(분리된 요소, 엔진 미주입)에서 mm→px
 * 변환이 필요할 때 사용하는 공용 폴백이다 — `LayoutPageElement.ppm`은
 * 100mm 기준 측정값이므로 정상 경로에서는 이 폴백이 소비되지 않는다.
 * 신규 코드에서 하드코딩 금지 — 이 상수를 소비한다 (기존 경로는 후속
 * 정비에서 점진 치환).
 */
export const DEFAULT_PPM = 3.78;

/** 마키(고무줄) 선택 사각형 z-index */
export const Z_INDEX_MARQUEE_RECT = 99995;

/** 역할 고정 z-index: 광고 (ad) */
export const Z_INDEX_ROLE_AD = 91000;

/** 역할 고정 z-index: 면머리 (header) */
export const Z_INDEX_ROLE_HEADER = 91001;

/**
 * 문단 렌더 모드 기본값 (TEXT_ENGINE.md §28.1 (구 CANVAS_RENDERING.md 단계 5) — canvas 기본값화).
 *
 * `'canvas'`: 비-포커스 문단은 드로잉 명령 1장으로 렌더 — 글자 span 수와
 * 무관하게 페인트 비용이 정산된다. 하이브리드 계약(§6)에 따라 편집 포커스
 * 문단은 자동으로 DOM 복귀하므로 편집 UX는 DOM 경로를 유지한다.
 * 호스트가 명시적으로 `renderMode = 'dom'`을 설정하면 기존 동작으로 되돌린다.
 */
export const DEFAULT_PARAGRAPH_RENDER_MODE: 'dom' | 'canvas' = 'canvas';

/**
 * canvas 내부 텍스트 드로잉 방식 기본값 (TEXT_ENGINE.md §28.2 (구 CANVAS_RENDERING.md §3.3 B안 기본화)).
 *
 * `'glyph'`: opentype.js 글리프 경로(Path2D)로 fill — 배치(advanceWidth)와
 * 래스터화(글리프 윤곽)가 동일 폰트 소스에서 수렴한다. 인쇄(printPostData)와
 * 동일 기하로 화면이 그려져 패리티에 유리하다. 힌팅 없음 — 획이 인쇄와 동일하게
 * 약간 두껍게 보인다 (실측: fillText 대비 잉크 +12%).
 * `'fillText'`: 브라우저 래스터라이저 위임 — 힌팅·서브픽셀을 얻는다. 호스트가
 * `drawMode = 'fillText'`를 설정하면 되돌린다.
 */
export const DEFAULT_CANVAS_DRAW_MODE: 'fillText' | 'glyph' = 'glyph';

/**
 * 문단 편집 표면 모드 기본값 (TEXT_ENGINE.md §28.1 canvasEditing 계약).
 *
 * 편집 표면(DOM span 트리 ↔ canvas drawList)은 런타임 토글이 아닌 **빌드 시점
 * 상수**로 결정한다 — 호스트는 이 값을 코드 수정으로 바꾸며, 한 빌드 안에서
 * 표면이 섞이지 않는다 (일관된 편집 UX 계약).
 *
 * `true`(기본): **canvas 편집 모드** — 포커스 문단도 canvas drawList로 편집.
 * optimistic span은 스킵(rAF 엔진 커밋으로 대체 — 1프레임 지연 수용), 조합은
 * 엔진 즉시 커밋 설계라 본문 갭 없음, 조합 밑줄은 엔진 rect 기반 overlay로
 * 그린다. EDITING_TEXT.md §6.8 참조.
 * `false` (레거시): 기존 하이브리드 계약 — 포커스 문단만 DOM span 트리로 편집
 * (optimistic span·조합 span 밑줄 등 DOM 전용 메커니즘 활성). 호스트가 DOM
 * 편집 역학(optimistic 즉시 피드백)을 유지해야 하면 이 값으로 되돌린다.
 */
export const DEFAULT_CANVAS_EDITING: boolean = true;

/** 테이블 보더 레이어 z-index. 셀 배경 위, 셀 컨텐츠(box) 아래. */
export const Z_INDEX_TABLE_BORDER = 99990;

/** 테이블 대각선 z-index. 셀 컨텐츠 위, 보더 레이어와 독립. */
export const Z_INDEX_TABLE_DIAGONAL = 99991;

/** 테이블 리사이즈 핸들 레이어 z-index. �들이 보더/대각선 위에 표시. */
export const Z_INDEX_TABLE_RESIZE = 99992;

/** 테이블 셀 블록 선택 레이어 z-index. border-layer(99990) 아래. */
export const Z_INDEX_TABLE_SELECTION = 99989;

/** 테이블 컬럼 최소 너비 (mm). 리사이즈 시 이하로 축소 불가. */
export const MIN_TABLE_COL_WIDTH = 5;

/** 테이블 행 최소 높이 (mm). 리사이즈 시 이하로 축소 불가. */
export const MIN_TABLE_ROW_HEIGHT = 5;

/** 키보드 셀 크기 조절 단위 (mm per key press). */
export const TABLE_KEYBOARD_RESIZE_STEP = 1;

/** 밑줄/취소선 두께 비율 (fontSize에 대한 em 배수). */
export const DECORATION_THICKNESS_RATIO = 0.06;

/** 밑줄/취소선 최소 두께 (mm). 작은 글자에서도 보이는 두께 보장. */
export const DECORATION_MIN_THICKNESS_MM = 0.12;

/**
 * 인라인 런 오버라이드 가능 필드 집합 — TextStyle 전 필드 중 런 단위 주입 가능한
 * 14필드. 편집 레이어(revert/주입/캐스케이드 판정)와 엔진(getCommonStyleInRange
 * 공통값 산출)이 동일 목록을 소비한다. 필드 추가 시 이 배열만 갱신한다 —
 * d6ba0c9가 수리한 부분 적용 버그가 복사본 간 드리프트에서 비롯했으므로
 * 3곳 로컬 복사본을 이 단일 소스로 통합했다.
 * (과거 3복사본의 선언 순서가 상이했으나 모든 소비처가 집합 순회만 하므로 순서 무의미)
 */
export const TEXT_INLINE_STYLE_FIELDS = [
  "fontFamily", "fontSize", "fontWeight", "fontStyle", "color",
  "letterSpacing", "widthRatio", "spaceRatio",
  "underline", "breakline", "outline",
  "underlineColor", "breaklineColor", "outlineColor",
] as const;

/**
 * 가상화 플레이스홀더 식별 속성.
 *
 * `LayoutPageElement.parkPage()`가 DOM에서 분리한 페이지 박스 자리에 남기는
 * div와 `PageMountManager`가 공유하는 계약이다. 호스트가 이 속성을 직접 부여한
 * div를 문서 요소 안에 삽입하면 안 된다 (childrenData 조립이 오판한다).
 */
export const PARKED_PAGE_ATTR = 'data-parked-page';


