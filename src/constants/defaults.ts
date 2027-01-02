export const DEFAULT_BORDER_STYLE = 'solid';

/** 선 기본 두께 (mm) */
export const DEFAULT_LINE_STROKE_WIDTH_MM = 0.3;

/** 선 기본 색상 (ColorRegistry CMYK 키) */
export const DEFAULT_LINE_STROKE_COLOR = 'black';

/** 선 기본 모양 */
export const DEFAULT_LINE_STROKE_STYLE = 'solid' as const;

/** 선 기본 끝 처리 */
export const DEFAULT_LINE_CAP = 'butt' as const;

/** 선 기본 화살표 모양 */
export const DEFAULT_LINE_ARROWHEAD = 'none' as const;

/** 선 기본 화살표 크기 배율 */
export const DEFAULT_LINE_ARROW_SCALE = 1;

/** 선 화살표 크기 배율 최소/최대 */
export const MIN_LINE_ARROW_SCALE = 0.5;
export const MAX_LINE_ARROW_SCALE = 3;

/** 선 최소/최대 두께 (mm) */
export const MIN_LINE_STROKE_WIDTH_MM = 0.05;
export const MAX_LINE_STROKE_WIDTH_MM = 50;

/** 선 최소 길이 (mm) */
export const LINE_MIN_LENGTH_MM = 0.5;

/** 선 프레임 최소 높이 (mm) — AABB/클램프 0-높이 방지 */
export const LINE_MIN_FRAME_HEIGHT_MM = 0.1;

/** Shift 선 그리기/편집 각도 스냅 증분 (deg) */
export const LINE_SHIFT_ANGLE_STEP_DEG = 45;

/** DOM 선 클릭/드래그 투명 히트 영역 최소 두께 (px) */
export const LINE_DOM_HIT_STROKE_MIN_PX = 12;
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
export const DEFAULT_SPACE_BEFORE = 0;
export const DEFAULT_SPACE_AFTER = 0;
export const DEFAULT_LEFT_INDENT = 0;
export const DEFAULT_RIGHT_INDENT = 0;
export const DEFAULT_FIRST_LINE_INDENT = 0;

/** 목록 기본 글머리 기호 */
export const DEFAULT_LIST_BULLET_CHAR = '•';

/** 목록 번호 기본 포맷 템플릿 */
export const DEFAULT_LIST_FORMAT = '{n}.';

/** 목록 레벨당 기본 들여쓰기 폭 (mm) */
export const DEFAULT_LIST_INDENT_MM = 5;

/** 목록 마커와 본문 첫 글자 사이 기본 간격 (mm) */
export const DEFAULT_LIST_GAP_MM = 2;

/** left/justify 정렬 시 기본 마커 정렬 */
export const DEFAULT_LIST_MARKER_ALIGN = 'left' as const;

/** 다단계 목록 최대 깊이 (0..8) */
export const MAX_LIST_LEVEL = 8;

/**
 * 문단 스타일 필드 단일 소스 — 편집 레이어(회귀/주입/캐스케이드)와 엔진이 공유한다.
 * (`TEXT_INLINE_STYLE_FIELDS`의 문단 대응 상수.)
 */
export const PARAGRAPH_STYLE_FIELDS = [
  "lineGap",
  "lineGapMode",
  "firstLineIndent",
  "leftIndent",
  "rightIndent",
  "spaceBefore",
  "spaceAfter",
  "textAlign",
  "verticalAlign",
  "hangingPunctuation",
  "wordWrap",
  "listStyle",
] as const;

/** 블록 단위로 적용 가능한 문단 필드 (`verticalAlign`은 프레임 전용이므로 제외). */
export const BLOCK_PARAGRAPH_STYLE_FIELDS = [
  "lineGap",
  "lineGapMode",
  "firstLineIndent",
  "leftIndent",
  "rightIndent",
  "spaceBefore",
  "spaceAfter",
  "textAlign",
  "hangingPunctuation",
  "wordWrap",
  "listStyle",
] as const;

export const DEFAULT_TEXT_ALIGN = 'justify';
export const DEFAULT_VERTICAL_ALIGN = 'top';

/**
 * 좌우 밀기 탭 문자 (`\t`).
 *
 * InDesign의 Shift+Tab(좌우 밀기 탭)과 동일한 의미론을 가지는
 * 특수 마커 문자이다. 레이아웃 폭은 항상 **0**이며, `_computeCharOffsets()`
 * 후처리에서 이 문자 이후의 같은 파트 내 텍스트를 파트 오른쪽 끝에
 * 우측 정렬시키는 기준점으로 사용된다.
 *
 * 폭 0 규칙: 모든 폭 계산 경로(`_charWidthMm`, `_layoutColumnsPass`,
 * `_computeCharOffsets`, `getCharWidths`, `genCharStyle`, `genCharStyleFlat`)는
 * 이 문자를 특수 처리하여 0을 반환해야 한다. 폰트 글리프 조회 폴백
 * (`minWidthMm`)이 적용되면 의도치 않은 공백 폭이 생기므로 금지.
 */
export const RIGHT_INDENT_TAB_CHAR = "\t";

/**
 * 일반 탭 문자 (`\uE000`, Private Use Area).
 *
 * InDesign의 "번호 + 탭 + 본문" 구분자(각주/미주/목차)와 동일한 의미론을 가지는
 * 고정폭 구분 문자이다. `RIGHT_INDENT_TAB_CHAR`(우측 들여쓰기 탭, `\t`)와는
 * 엄격히 구분된다:
 *
 * - **폭**: 공백과 동일한 고정폭(`spaceRatio × fontSize`)으로 조판되어
 *   마커와 본문 사이에 간격을 만든다(폭 0이 아니다).
 * - **정렬**: `RIGHT_INDENT_TAB_CHAR`와 달리 `_computeCharOffsets()`의
 *   좌우 밀기 세그먼트 분할(`tabIdx`)을 유발하지 않는다 — 뒤 텍스트는
 *   좌측 정렬을 유지한다.
 * - **희소성**: 일반 본문에 등장하지 않는 비인쇄 마커이므로, 미주 스토리
 *   역매핑(`endnote-sync.ts`의 `findSeparatorInBlock`)이 이 문자를 항목 경계
 *   검출에 안전하게 사용할 수 있다(공백은 본문에 흔해 경계 오탐 발생).
 * - **인쇄**: 글리프가 없으므로 print/canvas 경로에서 `RIGHT_INDENT_TAB_CHAR`와
 *   동일하게 비인쇄 처리된다(간격은 조판 단계의 char 위치로 반영).
 *
 * 주의: `RIGHT_INDENT_TAB_CHAR`(`\t`)를 구분자로 사용하면 좌우 밀기가 발생하므로
 * 각주/미주/목차 구분자의 기본값은 반드시 이 상수를 사용해야 한다.
 */
export const NORMAL_TAB_CHAR = "\uE000";

/** InDesign 특수문자 공백 (구분자 프리셋). 폭은 폰트 글리프 기준(리더 기능과 독립). */
export const EM_SPACE_CHAR = "\u2003";
export const EN_SPACE_CHAR = "\u2002";
export const NON_BREAKING_SPACE_CHAR = "\u00A0";

/** 목차 "항목과 번호 사이" 특수문자 프리셋 (InDesign 팝업 대응). 순서 = UI 노출 순서. */
export const TOC_SEPARATOR_PRESETS: readonly {
  id: "tab" | "rightIndentTab" | "emSpace" | "enSpace" | "nonBreakingSpace";
  char: string;
  inDesignCode: string; // UI 표시 코드(InDesign 메타문자)
}[] = [
  { id: "tab", char: NORMAL_TAB_CHAR, inDesignCode: "^t" },
  { id: "rightIndentTab", char: RIGHT_INDENT_TAB_CHAR, inDesignCode: "^y" },
  { id: "emSpace", char: EM_SPACE_CHAR, inDesignCode: "^m" },
  { id: "enSpace", char: EN_SPACE_CHAR, inDesignCode: "^n" },
  { id: "nonBreakingSpace", char: NON_BREAKING_SPACE_CHAR, inDesignCode: "^s" },
];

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

/** 예약: 프레임 border 오버레이 z-index — 핸들·포트(99999)보다 아래, 콘텐츠(≤90000)보다 위 */
export const Z_INDEX_FRAME_BORDER = 99990;

/** 예약: 스레드 포트 (thread-port) z-index — 핸들과 동일 값, shadow DOM 후순(포트가 위) */
export const Z_INDEX_THREAD_PORT = 99999;

/** 예약: 스레드 연결 드래그 프리뷰 (body fixed) z-index */
export const Z_INDEX_THREAD_DRAG_PREVIEW = 99994;

/** 예약: 스레드 연결선 오버레이 (페이지 로컬, 페이지 내 프레임 위) z-index */
export const Z_INDEX_THREAD_CONNECTOR = 99993;

/** 예약: lockup 묶음 박스 오버레이 (부모 컨테이너 로컬, 콘텐츠 위·핸들 아래) z-index */
export const Z_INDEX_LOCKUP_BOX = 99988;

/** 예약: 사용자 가이드선 오버레이 (페이지 로컬, 콘텐츠 위·lockup/핸들 아래) z-index */
export const Z_INDEX_USER_GUIDE = 99986;

/** 예약: 스마트 가이드 스냅 선 오버레이 (페이지 로컬, 드래그 중 가시성 확보) z-index */
export const Z_INDEX_SMART_GUIDE = 99987;

/** 예약: 찾기/바꾸기 텍스트 하이라이트 오버레이 (페이지 로컬, 사용자 가이드·스마트 가이드 아래) z-index */
export const Z_INDEX_TEXT_HIGHLIGHT = 99985;

/** 예약: 타입 라벨 (type-label) z-index */
export const Z_INDEX_TYPE_LABEL = 99998;

/** 예약: 삽입 미리보기 오버레이 (insert preview) z-index */
export const Z_INDEX_INSERT_PREVIEW = 99997;

/** 예약: AI 처리 중 오버레이 (ai processing) z-index */
export const Z_INDEX_AI_PROCESSING = 99996;

/** 텍스트 편집 textarea (IME 입력) z-index */
export const Z_INDEX_TEXTAREA = 9999;

/** 각주 본문 편집 커서·textarea 오버레이 z-index (텍스처 편집 계열 — 90001 미만) */
export const Z_INDEX_NOTE_CURSOR = 9999;

/**
 * 각주 본문 조합(IME) 밑줄 오버레이 z-index — 캐럿·선택 밴드(9999) 아래.
 * 밑줄은 조합 중임을 표시하는 피드백 마커이며, 캐럿·선택과 별도 상수를 쓴다
 * (`RULES.md` §2.13-6 — 표면별 상수 신설 금지, 용도별 오버레이 상수는 허용).
 */
export const Z_INDEX_NOTE_UNDERLINE = 9995;

/** 각주 본문 조합(IME) 밑줄 오버레이 투명도 및 높이(px) */
export const COMPOSITION_UNDERLINE_OPACITY = "0.7";
export const COMPOSITION_UNDERLINE_HEIGHT_PX = "1px";

/**
 * 편집 커서 폭(px) — 본문·각주 표면이 공유하는 단일 소스.
 * `RULES.md` §2.6이 이 값을 기준으로 커서 너비 계약을 기술한다 (본문 2px 진실).
 * 표면별로 다른 폭을 두지 않는다 — 각주 캐럿은 본문 커서와 같은 상수를 쓴다.
 */
export const CURSOR_WIDTH_PX = 2;

/** 인치당 밀리미터 환산 상수 (ISO 국제 인치). */
export const MM_PER_INCH = 25.4;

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
 * 문단 렌더 모드 기본값 (TEXT_ENGINE.md §28.1).
 *
 * `'canvas'` (기본): 렌더와 편집이 **canvas 한 표면**으로 수렴한다 — 비-포커스
 * 문단은 드로잉 명령 1장으로 렌더하고, 포커스(편집) 문단도 canvas 편집 모드로
 * canvas에 그대로 편집한다 (optimistic span 스킵 — rAF 엔진 커밋으로 대체,
 * 조합 밑줄은 엔진 rect 기반 overlay. EDITING_TEXT.md §6.8).
 * `'dom'`: 렌더와 편집이 **DOM span 트리 한 표면**으로 수렴한다 — span 트리로
 * 렌더하고 포커스 문단도 DOM 편집 (optimistic span·조합 span 밑줄 등 DOM 전용
 * 메커니즘 활성 — 레거시 하이브리드 게이트 `isFocused ? 'dom' : renderMode`가
 * 사실상 renderMode로 상수 수렴). 패리티 참조 경로가 필요하면 이 값으로 되돌린다.
 *
 * 편집 표면은 런타임 토글이 아니라 렌더 모드에 **따라간다** — 런타임에 표면을
 * 섞는 것은 계약 위반이다.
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

/** 테이블 보더 레이어 z-index. 셀 배경 위, 셀 컨텐츠(frame) 아래. */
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
  "colorTint", "colorOverprint",
  "letterSpacing", "widthRatio", "spaceRatio",
  "underline", "breakline", "outline",
  "underlineColor", "underlineColorTint", "underlineColorOverprint",
  "breaklineColor", "breaklineColorTint", "breaklineColorOverprint",
  "outlineColor", "outlineColorTint", "outlineColorOverprint",
] as const;

/**
 * 가상화 플레이스홀더 식별 속성.
 *
 * `LayoutPageElement.parkPage()`가 DOM에서 분리한 페이지 프레임 자리에 남기는
 * div와 `PageMountManager`가 공유하는 계약이다. 호스트가 이 속성을 직접 부여한
 * div를 문서 요소 안에 삽입하면 안 된다 (childrenData 조립이 오판한다).
 */
export const PARKED_PAGE_ATTR = 'data-parked-page';

/**
 * 스프레드(펼침면) 행 사이 세로 간격 (mm).
 *
 * 문서 뷰 전용 렌더 값이다 — `_layoutPageOrder`가 행 사이에 삽입하며
 * 인쇄(printPostData)·페이지 콘텐츠 데이터에는 관여하지 않는다.
 */
export const SPREAD_ROW_GAP_MM = 30;

/**
 * 스프레드별 종이 그림자 box-shadow — 화면 렌더 전용.
 *
 * 문서 요소가 스프레드(행) 단위로 shadow root에 깔아주는 backdrop div의
 * 그림자다. 페이지들이 불투명 배경을 가지므로 행 내부 페이지 경계에는
 * 그림자가 번지지 않고 스프레드 외곽에만 나타난다.
 */
export const SPREAD_BACKDROP_BOX_SHADOW = '0 0 1px #000000, 4px 4px 24px #00000040';

/**
 * 재단 여백(bleed) 가이드 레이어 z-index — 페이지 배경 레벨(콘텐츠 아래).
 *
 * 콘텐츠 프레임의 renderZIndex는 1부터 시작하므로(zIndex 0 → +1), 가이드
 * 라인이 페이지 배경 위·콘텐츠 아래에 페인트된다. `guide-column`의 선례와
 * 동일한 배경 레벨 값이다.
 */
export const Z_INDEX_BLEED_GUIDE = 0;

/**
 * bleed 가이드 경계선 스타일 (docs/ENGINE.md §18.4 — InDesign식).
 *
 * InDesign 스프레드 뷰와 동일하게 **바깥 변에만** bleed 경계선(점선)과 trim 경계선
 * (실선)을 그린다. 내부(거터) 변은 표시용 유효 bleed가 0이므로 선을 그리지 않는다
 * (내부 bleed는 편집 중 보이지 않고, 단일 페이지 PDF 내보내기에서만 채워진다).
 */
export const BLEED_GUIDE_CUT_BORDER = '1px dashed #999999';
export const BLEED_GUIDE_TRIM_BORDER = '1px solid #333333';
/** 개별 면(페이지) 실제 bleed 박스 경계선 스타일 (InDesign식 — 붉은 실선). */
export const BLEED_GUIDE_BOX_BORDER = '1px solid #e11d48';
/** 페이지 여백(편집 가능 영역) 가이드 점선 스타일 (InDesign식 마젠타 — 도련 #e11d48·마스터 #6366f1과 구분). */
export const MARGIN_GUIDE_BORDER = '1px dashed #d946ef';
/** 동적 텍스트 변수 토큰 가이드 배경색 (가이드 ON 시 캔버스/DOM 공용). */
export const VARIABLE_GUIDE_BG_COLOR = 'rgba(99, 102, 241, 0.12)';
/** 미등록 글리프 표시 배경색 (InDesign missing glyph 하이라이트 대응 — DOM/canvas 공용). */
export const MISSING_GLYPH_HIGHLIGHT_COLOR = 'rgba(255, 0, 128, 0.28)';
/** 동적 텍스트 변수 토큰 가이드 하단 점선 색상 (가이드 ON 시 캔버스/DOM 공용). */
export const VARIABLE_GUIDE_BORDER_COLOR = 'rgba(99, 102, 241, 0.75)';
/** 상호 참조 필드 토큰 가이드 배경색 (가이드 ON 시 캔버스/DOM 공용). */
export const CROSS_REFERENCE_GUIDE_BG_COLOR = 'rgba(217, 119, 6, 0.14)';
/** 상호 참조 필드 토큰 가이드 하단 점선 색상 (가이드 ON 시 캔버스/DOM 공용). */
export const CROSS_REFERENCE_GUIDE_BORDER_COLOR = 'rgba(217, 119, 6, 0.8)';

/** 스프레드 backdrop 컨테이너 식별 속성 (문서 요소 shadow root 전용). */
export const SPREAD_BACKDROP_ATTR = 'data-spread-backdrops';

/** 예약: 마스터 페이지 overlay 레이어(`masterLayer: 'overlay'`) 렌더 z 기준값 (90500 ~ 90999) */
export const Z_INDEX_MASTER_OVERLAY_BASE = 90500;
export const Z_INDEX_MASTER_OVERLAY_MAX = 90999;

/** 0폭 인라인 마커(색인 마커, 텍스트 앵커) 센티넬 문자 */
export const INLINE_MARKER_SENTINEL = '\uFFFC';

/** InDesign 각주 참조 상·하첨자 크기 비율 — 본문 크기의 58.3% */
export const NOTE_REFERENCE_SIZE_RATIO = 0.583;
/** InDesign 각주 참조 상·하첨자 베이스라인 오프셋 비율 — 본문 크기의 33.3% */
export const NOTE_REFERENCE_BASELINE_RATIO = 0.333;



