import { FrameData, ImageData, TextFrameData, TableData, TableRowData, TableCellData } from "../layout";
import type { FrameBorderStyle, ResolvedCornerRadii } from "../layout/frame.type";
import { CMYKColor, PlacedSpotInkInfo, PrintColorSpec } from "../style";

/**
 * 렌더링된 요소의 위치와 크기 정보.
 * 인쇄 후처리 시스템에서 요소의 렌더링된 위치를 전달할 때 사용한다.
 */
export type PrintPostDataRect = {
  /** 렌더링된 좌측 위치 (픽셀) */
  x: number;

  /** 렌더링된 상단 위치 (픽셀) */
  y: number;

  /** 렌더링된 너비 (픽셀) */
  width: number;

  /** 렌더링된 높이 (픽셀) */
  height: number;
};

/**
 * 렌더링된 개별 글자의 정보.
 *
 * textFrame의 `printPostData`가 반환하는 `chars` 배열의 각 항목이다.
 * 인쇄 후처리 시스템이 글자별 위치·폰트·장평·색상을 그대로 재현할 수 있도록
 * 렌더링 결과를 픽셀 단위 rect와 computed style 기반 스타일로 제공한다.
 */
export type PrintPostDataChar = {
  /** 글자 (빈 문자열일 수 없음) */
  char: string;

  /** 렌더링된 글자의 위치·크기 (픽셀) */
  rect: PrintPostDataRect;

  /** CSS `font-family` 값 (예: `'Myoungjo'`) */
  fontFamily: string;

  /** 폰트 크기 (mm) */
  fontSize: number;

  /** 폰트 굵기 (예: `400`, `700`) */
  fontWeight: number;

  /** 폰트 스타일. `TextStyle.fontStyle` → `inheritStyle.fontStyle` → `'normal'` */
  fontStyle: 'normal' | 'italic';

  /** 장평 비율. CSS `scale` 값에서 추출 (예: `0.9` = 90% 장평) */
  widthRatio: number;

  /** 자간 (em 단위). `textStyle.letterSpacing` → `inheritStyle.letterSpacing` → `DEFAULT_LETTER_SPACING` */
  letterSpacing: number;

  /** 공백 너비 비율 (em 단위). `textStyle.spaceRatio` → `inheritStyle.spaceRatio` → `DEFAULT_SPACE_RATIO` */
  spaceRatio: number;

  /**
   * 글자 색상 (CMYK).
   * `ColorRegistry.colorMap`에서 computed style의 RGB 값을 역추적하여
   * 원본 CMYK 색상을 반환한다.
   */
  color: CMYKColor;

  /** 글자 색상의 출력용 해석 사양 (Process/Spot/DeviceN + Tint/Overprint). */
  colorSpec?: PrintColorSpec;

  /**
   * 글자 외곽선(outline) 두께 (mm).
   * 화면은 em 단위이지만 인쇄에서는 mm로 정규화된다. `0`이면 외곽선 없음.
   */
  outline: number;

  /**
   * 외곽선 색상 (CMYK).
   * `underlineColor`/`outlineColor` 미지정 시 글자 색상을 따른다.
   */
  outlineColor: CMYKColor;

  /** 외곽선 색상의 출력용 해석 사양. */
  outlineColorSpec?: PrintColorSpec;
};

/**
 * 인쇄용 장식선(밑줄/취소선) 세그먼트. 절대 mm 좌표.
 *
 * `TextFrameEngine`의 `_computeDecorations()` 결과를 문서 절대 좌표로
 * 변환한 것이다. 화면에서 그려지는 실제 선 div와 동일한 엔진 좌표를 소비한다.
 */
export type PrintPostDecoration = {
  /** 선 종류 */
  kind: 'underline' | 'breakline';

  /** 지면 기준 절대 X (mm) */
  x: number;

  /** 지면 기준 절대 Y (mm) */
  y: number;

  /** 선 폭 (mm) */
  width: number;

  /** 선 두께 (mm) */
  height: number;

  /** 선 색상 (CMYK) */
  color: CMYKColor;

  /** 선 색상의 출력용 해석 사양. */
  colorSpec?: PrintColorSpec;
};

/**
 * 렌더링 완료 후 인쇄/후처리 시스템으로 전달되는 데이터.
 *
 * 각 요소의 원본 데이터와 렌더링된 위치·크기를 함께 담는다.
 * 제네릭 타입으로 `T`에 `FrameData`, `ImageData`, `TextFrameData` 중 하나가 들어간다.
 *
 * `data.type` 필드(`'frame'` | `'image'` | `'text-frame'`)가 요소 종류 구분자 역할을 한다.
 * 인쇄 후처리 시스템은 이 필드를 기준으로 분기 처리한다.
 *
 * textFrame(`PrintPostData<TextFrameData>`)의 경우 `chars` 배열에 글자별
 * 렌더링 정보가 포함된다. frame/image는 `chars`를 사용하지 않는다.
 *
 * @example
 * const framePostData: PrintPostData<FrameData> = {
 *   color: { c: 0, m: 0, y: 0, k: 255 },          // 테두리 CMYK 색상
 *   backgroundColor: { c: 0, m: 255, y: 255, k: 0 }, // 배경 CMYK 색상
 *   backgroundOpacity: 0.5,                        // 배경 투명도
 *   data: frameData,                                 // 원본 FrameData
 *   rect: { x: 100, y: 200, width: 300, height: 150 }  // 렌더링된 위치
 * };
 */
export type PrintPostColumnRule = {
  /** 구분선 X 좌표 (mm, 회전 시 변환 원점 기준 로컬) */
  x: number;
  /** 수평 구분선 끝 X 좌표 (mm, 각주 구분선용. omit-when-undefined) */
  x2?: number;
  /** 구분선 상단 Y 좌표 (mm) */
  y1: number;
  /** 구분선 하단 Y 좌표 (mm) */
  y2: number;
  /** 선 두께 (mm) */
  width: number;
  /** 선 색상 (CMYK) */
  color: CMYKColor;
  /** 선 색상의 출력용 해석 사양. */
  colorSpec?: PrintColorSpec;
  /** 선 스타일 */
  style: FrameBorderStyle;
};

export type PrintPostData<T = FrameData | ImageData | TextFrameData | TableData | TableRowData | TableCellData> = {
  /** 이 요소에 사용된 CMYK 색상 (인쇄용). frame의 경우 테두리 색상 또는 직선 색상 */
  color?: CMYKColor;

  /** 이 요소의 색상(테두리/직선/글자 등) 출력용 해석 사양. */
  colorSpec?: PrintColorSpec;

  /**
   * 배경색의 CMYK 값 (인쇄용). `data.type === 'frame'` 또는 `data.type === 'td'`인 경우에만 사용.
   * `FrameData.backgroundColor`/`TableCellData.backgroundColor`가 설정된 경우
   * `ColorRegistry.get()`으로 변환한 CMYK 값. 미설정 시 `undefined`.
   */
  backgroundColor?: CMYKColor;

  /** 배경색의 출력용 해석 사양. */
  backgroundColorSpec?: PrintColorSpec;

  /**
   * 배경색 투명도 (0~1). `data.type === 'frame'` 또는 `data.type === 'td'`인 경우에만 사용.
   * 미설정 시 `undefined`(불투명으로 간주).
   */
  backgroundOpacity?: number;

  /**
   * 유효 누적 객체 불투명도 (0~1, 조상 프레임들의 opacity 곱 × 자기 opacity).
   * **omit-when-one**: 1 이상이거나 미설정이면 키를 생략한다 (기존 스냅샷 byte-identity).
   */
  opacity?: number;

  /** 원본 레이아웃 데이터. `data.type`으로 요소 종류 구분 */
  data: T;

  /** 렌더링된 위치·크기 */
  rect: PrintPostDataRect;

  /**
   * 부모 프레임 경계 클리핑 사각형 (mm).
   * `omit-when-not-overset`: 표 등이 프레임 높이를 초과해 Overset 상태일 때만 방출.
   */
  clipRect?: PrintPostDataRect;

  /**
   * 이 요소의 유효 누적 회전 각도 (도, `[-180, 180)`) —
   * 조상 프레임들의 `rotation` 합(Σθ) + 자기 자신의 회전 (frame인 경우).
   *
   * **계약 (docs/ENGINE.md § 13.3)**:
   * - **omit-when-zero**: 체인 전체의 Σθ가 0이면 이 필드는 **생략**된다
   *   (`undefined`) — `rotation: 0`을 채우면 기존 비회전 문서의 print
   *   스냅샷 byte-identity가 깨진다. 소비자는 필드 존재 여부로 회전 존재를 판정한다.
   * - 회전이 존재하면 `rect.x`/`rect.y`는 **변환 적용 좌표**(T·로컬 원점)로
   *   전환되고, `width`/`height`는 로컬 크기(회전이 크기를 바꾸지 않음)를 유지한다.
   * - 재구성 공식: `p_page = (rect.x, rect.y) + R(rotation) · p_local` —
   *   쿼드는 `P, P+R(θ)(w,0), P+R(θ)(w,h), P+R(θ)(0,h)`와 동치
   *   ("최종 위치에서 자기 중심 회전"). PDF는 `cm`/`Tm` 회전 행렬로 직접 대응.
   * - `chars[].rect`도 같은 프레임의 변환 좌표이며, 글자 각도는 이 엔트리의
   *   `rotation`을 상속한다.
   */
  rotation?: number;

  /**
   * 렌더링된 글자별 정보 배열.
   * `data.type === 'text-frame'`인 경우에만 사용한다.
   * frame/image/table/tr/td는 이 필드를 생략한다.
   */
  chars?: PrintPostDataChar[];

  /**
   * 장식선(밑줄/취소선) 세그먼트 목록.
   * `data.type === 'text-frame'`인 경우에만 사용한다.
   * 밑줄/취소선이 활성화된 문단에서 실제 선의 절대 mm 좌표를 제공한다.
   */
  decorations?: PrintPostDecoration[];

  /**
   * 다단 구분선(Column Rule) 세그먼트 목록.
   * `data.type === 'text-frame'`이고 2단 이상 + `columnRule.width > 0`일 때만 포함된다 (**omit-when-empty**).
   */
  columnRules?: PrintPostColumnRule[];

  /**
   * 각주 구분선(ruleAbove / continuationRuleAbove) 정보 (omit-when-empty).
   */
  footnoteRules?: PrintPostColumnRule[];

  /**
   * 테이블 보더 엣지 정보.
   * `data.type === 'table'`인 경우에만 사용.
   * `TableBorderStore.toSegments()`로 해석된 엣지들의 절대 mm 좌표 + 색상/두께/스타일.
   */
  borderEdges?: PrintPostBorderEdge[];

  /**
   * 테이블 보더 렌더링에 필요한 그리드 크기.
   * `data.type === 'table'`인 경우에만 사용.
   * `borderEdges`의 `lineIndex`와 함께 외곽/내부 보더 정렬을 계산할 때 필요하다.
   * - 수평 엣지: `lineIndex === 0` → 외곽 상단, `lineIndex === tableRowCount` → 외곽 하단, 그 외 내부
   * - 수직 엣지: `lineIndex === 0` → 외곽 좌측, `lineIndex === tableColCount` → 외곽 우측, 그 외 내부
   */
  tableRowCount?: number;
  /** {@link tableRowCount} 참조. */
  tableColCount?: number;

  /**
   * 셀 대각선 정보.
   * `data.type === 'td'`인 경우에만 사용.
   */
  diagonals?: PrintPostDiagonal[];

  /**
   * 부모 프레임의 둥근 모서리에 의한 콘텐츠 클리핑 반경 (단위: mm).
   *
   * `data.type === 'image'`인 경우에만 사용한다 — 소유 프레임의
   * `FrameEngine.contentCornerRadii`(패딩 반영 내측 반경)를 `FrameEngine.printPostData`가
   * 자식 `ImageEngine.buildPrintPostData`에 전달한 값이다. 인쇄 후처리 시스템은 이 값을
   * 둥근 사각형 클리핑 마스크로 사용해 이미지를 마스킹한다 (DOM `border-radius` +
   * `overflow: hidden` 클리핑과 1:1 출력 일치).
   *
   * **omit-when-zero**: 모든 모서리가 `0`이면 키가 생략되어 기존 비둥근
   * 문서의 print 스냅샷과 바이트 동일성을 유지한다.
   */
  clipBorderRadius?: ResolvedCornerRadii;

  /**
   * 소유 프레임의 외곽 경계 형태가 타원임을 나타낸다.
   *
   * `data.type === 'image'`인 경우에만 사용한다 — 소유 프레임의 `shape === 'ellipse'`
   * 를 `FrameEngine.printPostData`가 자식 `ImageEngine.buildPrintPostData`에 전달한
   * 값이다. 인쇄 후처리 시스템은 콘텐츠 사각형(rect)에 내접하는 타원 클리핑
   * 마스크로 이미지를 마스킹한다 (DOM `clip-path: ellipse()`와 1:1 출력 일치).
   *
   * **omit-when-undefined**: 사각형 프레임이면 키가 생략되어 기존 문서의
   * print 스냅샷과 바이트 동일성을 유지한다. `clipBorderRadius`와 상호 배타다
   * (shape 우선).
   */
  clipShape?: 'ellipse';

  /** 그레이스케일/1비트 이미지 별색 착색 스와치의 출력용 해석 사양 (omit-when-undefined). */
  colorizeColorSpec?: PrintColorSpec;

  /** 배치 이미지에서 감지된 내장 별색 목록 (omit-when-empty). */
  placedSpotInks?: PlacedSpotInkInfo[];
};

/**
 * 인쇄용 보더 엣지 정보 (절대 픽셀 좌표).
 *
 * `TableBorderStore.toSegments()` 결과를 절대 좌표로 변환한 것이다.
 * `x`/`y`는 보더 면의 시작 좌표(셀 경계)이며, 보더 두께에 따른 정렬(외곽/내부)은
 * 렌더링 시점에 `lineIndex`와 부모 `PrintPostData`의 `tableRowCount`/`tableColCount`로
 * 계산해야 한다 (EDITING_TABLE.md 9.4 규칙).
 */
export type PrintPostBorderEdge = {
  /** 엣지 방향 */
  direction: 'horizontal' | 'vertical';

  /** 시작 X (픽셀, 절대) */
  x: number;

  /** 시작 Y (픽셀, 절대) */
  y: number;

  /** 엣지 길이 (픽셀) */
  length: number;

  /** 보더 두께 (픽셀) */
  width: number;

  /** 보더 색상 (CMYK) */
  color: CMYKColor;

  /** 보더 색상의 출력용 해석 사양. */
  colorSpec?: PrintColorSpec;

  /** 보더 스타일 */
  style: 'solid' | 'dotted' | 'dashed';

  /**
   * 그리드 라인 인덱스.
   * 수평 엣지: 0~rowCount (0=외곽 상단, rowCount=외곽 하단).
   * 수직 엣지: 0~colCount (0=외곽 좌측, colCount=외곽 우측).
   * 외곽 판정은 부모 `PrintPostData`의 `tableRowCount`/`tableColCount`와 함께 수행.
   */
  lineIndex: number;
};

/**
 * 인쇄용 대각선 정보 (절대 픽셀 좌표).
 */
export type PrintPostDiagonal = {
  /** 대각선 방향 */
  direction: 'tl-br' | 'tr-bl';

  /** 시작점 X (픽셀, 절대) */
  x1: number;

  /** 시작점 Y (픽셀, 절대) */
  y1: number;

  /** 끝점 X (픽셀, 절대) */
  x2: number;

  /** 끝점 Y (픽셀, 절대) */
  y2: number;

  /** 선 두께 (픽셀) */
  width: number;

  /** 선 색상 (CMYK) */
  color: CMYKColor;

  /** 선 색상의 출력용 해석 사양. */
  colorSpec?: PrintColorSpec;
};