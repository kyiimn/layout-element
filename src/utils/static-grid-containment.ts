import type { LayoutFrameElement } from "@/components/layout/frame.element";
import type { LayoutPageElement } from "@/components/layout/page.element";
import type { LayoutTableCellElement } from "@/components/layout/td.element";

/**
 * static 좌표계(컬럼 인덱스 × 라인 수)에서 요소의 영역이 컨테이너의
 * 편집 그리드 내에 완전히 포함되는지 검증한다.
 *
 * absolute 모드와 달리 static 모드는 좌표계가 "컬럼 인덱스"와 "라인 수"이므로,
 * 픽셀 단위의 4꼭짓점 containment가 아닌 그리드 범위 containment로 검증해야 한다.
 *
 * 컨테이너의 그리드는 `model.columnCount`(컬럼 수)와 라인 수로 정의된다.
 * 요소의 `left + width`(컬럼 인덱스 + 스팬)가 컨테이너의 컬럼 수를 초과하거나,
 * `top + height`(라인 인덱스 + 라인 수)가 컨테이너의 라인 수를 초과하면
 * 컨테이너 밖으로 벗어나므로 `false`를 반환한다.
 *
 * static frame 렌더링 원칙: 프레임 높이 N라인 = (N-1)*lineHeight + fontSize.
 * 마지막 라인의 line gap(= lineHeight - fontSize)은 렌더링에서 제외된다.
 * 컨테이너가 수용할 수 있는 최대 라인 인덱스 + 1 (= 라인 수)은:
 *   floor((editableTextHeight - fontSize) / lineHeight) + 1
 *
 * @param container - 삽입 대상 컨테이너 (LayoutPageElement 또는 LayoutFrameElement)
 * @param elementLeft - 요소의 static left (컬럼 인덱스, 0부터)
 * @param elementTop - 요소의 static top (라인 인덱스, 0부터)
 * @param elementWidth - 요소의 static width (컬럼 스팬 수, ≥1)
 * @param elementHeight - 요소의 static height (라인 수, ≥1)
 * @returns 요소 영역이 컨테이너 그리드 내에 완전히 포함되면 `true`, 아니면 `false`
 *
 * @example
 * ```ts
 * // 4컬럼 frame에 left=2, width=3 → 컬럼 4(인덱스 0~3 범위 초과) → false
 * staticGridContains(frame, 2, 5, 3, 10); // false
 * // 4컬럼 frame에 left=1, width=3 → 컬럼 1,2,3 (인덱스 3 이내) → true
 * staticGridContains(frame, 1, 5, 3, 10); // true
 * // editableTextHeight=180, fontSize=4, lineHeight=5 → (180-4)/5=35.2 → 36줄
 * // top=22, height=15 → bottom=37 > 36 → false
 * staticGridContains(frame, 0, 22, 3, 15); // false
 * ```
 */
export function staticGridContains(
  container: LayoutPageElement | LayoutFrameElement | LayoutTableCellElement,
  elementLeft: number,
  elementTop: number,
  elementWidth: number,
  elementHeight: number,
): boolean {
  const model = container.model;
  if (!model) return false;

  const { columnCount, lineHeight, editableTextHeight, fontSize } = model;

  const containerLineCount = lineHeight > 0
    ? Math.floor(Math.round(((editableTextHeight - fontSize) / lineHeight) * 1e6) / 1e6) + 1
    : 0;

  if (elementLeft < 0) return false;
  if (elementWidth < 1) return false;
  if (elementLeft + elementWidth > columnCount) return false;

  if (elementTop < 0) return false;
  if (elementHeight < 1) return false;
  if (elementTop + elementHeight > containerLineCount + 1e-6) return false;

  return true;
}

/**
 * static 좌표계에서 요소의 left/top/width/height를 컨테이너 그리드 내에 맞춘다.
 *
 * - `left`는 `0 ~ columnCount - width` 범위로 clamp.
 * - `width`는 `1 ~ columnCount` 범위로 clamp.
 * - `top`는 `0 ~ containerLineCount - height` 범위로 clamp.
 * - `height`는 `1 ~ containerLineCount` 범위로 clamp.
 *
 * `containerLineCount`는 static frame 렌더링 원칙((N-1)*lineHeight + fontSize)에
 * 따라 `floor((editableTextHeight - fontSize) / lineHeight) + 1`로 계산한다.
 *
 * @param container - 삽입 대상 컨테이너
 * @param left - 요소의 static left (컬럼 인덱스)
 * @param top - 요소의 static top (라인 인덱스)
 * @param width - 요소의 static width (컬럼 스팬 수)
 * @param height - 요소의 static height (라인 수)
 * @returns 컨테이너 그리드 내에 맞춰진 `{ left, top, width, height }`
 *
 * @example
 * ```ts
 * // 3컬럼 frame에 left=2, width=2 → left=2+2=4 > 3 → left=1, width=2
 * clampStaticToContainer(frame, 2, 0, 2, 5); // { left: 1, top: 0, width: 2, height: 5 }
 * // 3컬럼 frame에 width=5 → width=3
 * clampStaticToContainer(frame, 0, 0, 5, 5); // { left: 0, top: 0, width: 3, height: 5 }
 * ```
 */
export function clampStaticToContainer(
  container: LayoutPageElement | LayoutFrameElement | LayoutTableCellElement,
  left: number,
  top: number,
  width: number,
  height: number,
): { left: number; top: number; width: number; height: number } {
  const model = container.model;
  if (!model) return { left: 0, top: 0, width: 1, height: 1 };

  const { columnCount, lineHeight, editableTextHeight, fontSize } = model;
  const containerLineCount = lineHeight > 0
    ? Math.floor(Math.round(((editableTextHeight - fontSize) / lineHeight) * 1e6) / 1e6) + 1
    : 1;

  const clampedWidth = Math.max(1, Math.min(width, columnCount));
  const clampedHeight = Math.max(1, Math.min(height, containerLineCount));
  const clampedLeft = Math.max(0, Math.min(left, columnCount - clampedWidth));
  const clampedTop = Math.max(0, Math.min(top, Math.max(0, containerLineCount - clampedHeight)));

  return { left: clampedLeft, top: clampedTop, width: clampedWidth, height: clampedHeight };
}

/**
 * 단일 컬럼 폭(mm) = `editableWidth / columnCount`.
 *
 * `snapMmToGrid`·`mmToColumns`·`mmToColumnsCeil`이 공유하는 컬럼 폭 단일 소스.
 * 폭/델타를 컬럼 수로 변환하는 모든 경로가 동일한 컬럼 폭 기준을 쓰도록 보장한다.
 *
 * @param model - 그리드 모델 (editableWidth/columnCount)
 * @returns 단일 컬럼 폭 (mm)
 * @throws 없음
 */
const columnWidthMm = (model: { editableWidth: number; columnCount: number }): number => {
  return model.editableWidth / model.columnCount;
};

/**
 * absolute mm 좌표를 static 그리드의 가장 가까운 컬럼/라인 인덱스로 스냅한다.
 *
 * 드롭·삽입·place-gun·위치 변환 등 여러 경로가 "mm → nearestColumn/nearestLine"
 * 변환을 각자 인라인 계산하던 것을 단일 소스로 모은다 (단/라인 스냅 중복 제거).
 * `avgColWidth = editableWidth / columnCount`, 편집 영역 원점은 `columnCoords[0]`이다.
 *
 * @param model - 그리드 모델 (columnCoords/lineHeight/editableWidth/columnCount)
 * @param leftMm - 컨테이너 로컬 mm X
 * @param topMm - 컨테이너 로컬 mm Y
 * @returns `{ column, line }` — 스냅된 컬럼/라인 인덱스 (클램프 없음, 반올림만)
 * @throws 없음
 *
 * @example
 * ```ts
 * snapMmToGrid(page.model, 25.3, 12.1); // → { column: 1, line: 3 }
 * ```
 */
export function snapMmToGrid(
  model: {
    columnCoords: readonly { x1: number; y1: number }[];
    lineHeight: number;
    editableWidth: number;
    columnCount: number;
  },
  leftMm: number,
  topMm: number,
): { column: number; line: number } {
  const avgColWidth = columnWidthMm(model);
  const editAreaLeft = model.columnCoords[0]?.x1 ?? 0;
  const editAreaTop = model.columnCoords[0]?.y1 ?? 0;
  return {
    column: Math.round((leftMm - editAreaLeft) / avgColWidth),
    line: Math.round((topMm - editAreaTop) / model.lineHeight),
  };
}

/**
 * absolute mm 폭(또는 mm 델타)을 static 그리드의 컬럼 수로 변환한다 (반올림).
 *
 * "폭→컬럼 수"와 "델타→컬럼 수" 변환을 각자 `Math.round(mm / avgColWidth)`로
 * 인라인 계산하던 중복을 단일 소스로 제거한다 (폭→컬럼 변환 중복 제거).
 * 반올림이므로 `snapMmToGrid`의 nearest column과 일관된다.
 * 클램프(`Math.max(1, …)`/`Math.min(…, columnCount)`)는 호출처에서 적용한다.
 *
 * @param model - 그리드 모델 (editableWidth/columnCount)
 * @param mm - 변환할 mm 폭(또는 mm 델타). 음수면 음수 컬럼 델타.
 * @returns 가장 가까운 컬럼 수
 * @throws 없음
 *
 * @example
 * ```ts
 * // editableWidth=200mm, columnCount=4 → 단일 컬럼 폭 50mm
 * mmToColumns(page.model, 80); // → 2 (80mm ≈ 1.6컬럼 → 반올림 2)
 * mmToColumns(page.model, -120); // → -2 (리사이즈 left 델타)
 * ```
 */
export function mmToColumns(
  model: { editableWidth: number; columnCount: number },
  mm: number,
): number {
  return Math.round(mm / columnWidthMm(model));
}

/**
 * absolute mm 폭을 static 그리드의 최소 필요 컬럼 수로 변환한다 (올림).
 *
 * 하위 콘텐츠가 요구하는 최소 폭(`childMinRightMm`)을 컬럼 수로 역변환할 때 사용.
 * `Math.ceil`로 "적어도 이만큼의 컬럼"을 보장해 하위 콘텐츠 잘림을 방지한다.
 *
 * @param model - 그리드 모델 (editableWidth/columnCount)
 * @param mm - 변환할 mm 폭
 * @returns 최소 필요 컬럼 수 (≥ `mmToColumns` 반올림 결과)
 * @throws 없음
 *
 * @example
 * ```ts
 * // 단일 컬럼 폭 50mm, 하위 콘텐츠 최소 폭 110mm
 * mmToColumnsCeil(page.model, 110); // → 3 (110/50 = 2.2 → 올림 3)
 * ```
 */
export function mmToColumnsCeil(
  model: { editableWidth: number; columnCount: number },
  mm: number,
): number {
  return Math.ceil(mm / columnWidthMm(model));
}

/**
 * absolute 좌표계에서 요소의 left/top/width/height를 컨테이너 편집 영역 내에 맞춘다.
 *
 * - `left`는 `0 ~ editableWidth - width` 범위로 clamp.
 * - `width`는 `1 ~ editableWidth` 범위로 clamp.
 * - `top`는 `0 ~ editableHeight - height` 범위로 clamp.
 * - `height`는 `1 ~ editableHeight` 범위로 clamp.
 *
 * @param container - 삽입 대상 컨테이너
 * @param leftMm - 요소의 absolute left (mm)
 * @param topMm - 요소의 absolute top (mm)
 * @param widthMm - 요소의 absolute width (mm)
 * @param heightMm - 요소의 absolute height (mm)
 * @returns 컨테이너 편집 영역 내에 맞춰진 `{ left, top, width, height }` (mm)
 *
 * @example
 * ```ts
 * // editableWidth=200mm에 left=150, width=100 → 150+100=250 > 200 → left=100, width=100
 * clampAbsoluteToContainer(frame, 150, 0, 100, 50); // { left: 100, top: 0, width: 100, height: 50 }
 * // editableWidth=200mm에 width=300 → width=200
 * clampAbsoluteToContainer(frame, 0, 0, 300, 50); // { left: 0, top: 0, width: 200, height: 50 }
 * ```
 */
export function clampAbsoluteToContainer(
  container: LayoutPageElement | LayoutFrameElement | LayoutTableCellElement,
  leftMm: number,
  topMm: number,
  widthMm: number,
  heightMm: number,
): { left: number; top: number; width: number; height: number } {
  const model = container.model;
  if (!model) return { left: 0, top: 0, width: 1, height: 1 };

  const { editableWidth, editableHeight } = model;

  const clampedWidth = Math.max(1, Math.min(widthMm, editableWidth));
  const clampedHeight = Math.max(1, Math.min(heightMm, editableHeight));
  const clampedLeft = Math.max(0, Math.min(leftMm, Math.max(0, editableWidth - clampedWidth)));
  const clampedTop = Math.max(0, Math.min(topMm, Math.max(0, editableHeight - clampedHeight)));

  return { left: clampedLeft, top: clampedTop, width: clampedWidth, height: clampedHeight };
}