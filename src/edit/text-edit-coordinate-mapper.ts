import type { LayoutColumnElement } from "@/components/layout/column.element";
import type { LayoutTextFrameElement } from "@/components/layout/text-frame.element";
import type { CursorPosition } from "@/types/edit/cursor.type";
import type { CursorLineRange, CursorPlacement } from "@/engine/types";
import { EditManager } from "./edit-manager";
import { resolveTextFramePpm } from "@/utils/resolve-paragraph-ppm";
import { applyTransform, inverseTransform } from "@/engine/affine-transform";

export type { CursorPlacement };

/**
 * `<x-layout-text-frame>` 내부의 텍스트 오프셋과 픽셀 좌표를 매핑한다.
 *
 * source offset은 `textContent` 기반 0-indexed 위치이며 `\n`과 공백을 포함한다.
 * 렌더링에서 생략된 leading/trailing space와 `\n`은 span이 생성되지 않지만
 * `data-source-offset`이 연속된 가시 문자에 부여되므로 source offset 기반으로
 * span을 직접 찾을 수 있다.
 *
 * **좌표계 메모**: textFrame의 shadow root 자식 요소(cursor/selection)의
 * `top`/`left`는 textFrame local coordinate(transform: scale 적용 전 픽셀)를
 * 기대하지만, `getBoundingClientRect()`는 transform 적용 후 viewport 픽셀을
 * 반환한다. 그래서 `getCharRect` / `getTextRange` / `getFirstColumnRect`가
 * 반환하는 top/left/width/height는 모두 `EditManager.scale`로 나누어 local
 * coordinate로 변환한다. 단 `fontSize`는 `getComputedStyle`에서 오므로
 * local coordinate와 동일하여 보정하지 않는다.
 */
export class TextEditCoordinateMapper {
  private _textFrame: LayoutTextFrameElement;
  private _manager: EditManager;

  private _spanCache: Map<number, HTMLSpanElement> = new Map();
  private _columnSpansCache: Map<LayoutColumnElement, HTMLSpanElement[]> = new Map();

  /**
   * 스레딩 프레임의 story 절대 오프셋 기준점.
   *
   * 스레드 프레임은 story 전체를 `textContent`로 소유하고 `contentFrom`부터
   * 배치한다 — 렌더 span(`data-source-offset`)과 엔진 쿼리는 프레임 로컬
   * 오프셋이고, 편집 커서는 story 절대 오프셋을 사용한다. 이 기준점으로
   * 두 공간을 변환한다. 비-스레딩 문단은 0이라 변환이 항등이 된다.
   *
   * `rebuild()`/`rebuildMappingsOnly()` 시점에 model에서 읽는다.
   */
  private _contentFrom = 0;

  /**
   * 엔진 `cursorLineRanges` 캐시 — 라인 경계의 단일 소스가 엔진이다.
   * mapper는 placement 구축((b) 패스)만 소유하고, 라인 경계/소속 판정은
   * 이 캐시에서 읽는다. `rebuild`/`rebuildMappingsOnly` 시점에 갱신.
   * (구 mapper walk `_lineSourceOffsets`/`_columnRanges`/`_totalLineCount`는
   * 엔진 walk와의 이중화라 제거되었다 — 소거 커밋 계약.)
   */
  private _lineRanges: CursorLineRange[][] = [];

  /**
   * @param textFrame - 이 mapper가 바인딩된 textFrame 요소
   * @param manager - 이 mapper가 속한 EditManager 인스턴스
   */
  constructor(textFrame: LayoutTextFrameElement, manager: EditManager) {
    this._textFrame = textFrame;
    this._manager = manager;
    this.rebuild();
  }

  /**
   * 이 mapper가 바인딩된 textFrame 요소를 반환한다.
   * @returns textFrame 요소
   */
  get textFrame(): LayoutTextFrameElement {
    return this._textFrame;
  }

  /**
   * 캐시된 참조를 모두 지우고 오프셋 매핑을 다시 구축한다.
   * `textFrame.render()` 이후 컬럼이 다시 생성되면 호출해야 한다.
   */
  rebuild(): void {
    this._spanCache.clear();
    this._columnSpansCache.clear();
    this._lineRanges = [];
    this._rebuildMappings();
  }

  /**
   * 오프셋 매핑만 재구축하고 DOM span 캐시는 유지한다.
   *
   * 증분 렌더링(컬럼 재사용, span diff) 후에는 DOM 요소가 교체되지 않으므로
   * `querySelectorAll` 재쿼리 없이 엔진 `columnContents` 기반 매핑만 갱신하면
   * 된다. `postRender`의 타이핑 핫패스에서 이 메서드를 사용해 키 입력당
   * 컬럼 전체 `querySelectorAll` 비용을 제거한다.
   */
  rebuildMappingsOnly(): void {
    this._lineRanges = [];
    this._rebuildMappings();
  }

  invalidateSpanCache(): void {
    this._spanCache.clear();
    this._columnSpansCache.clear();
  }

  /**
   * 라인 경계(a)를 엔진 단일 소스에서 읽어 story 절대 공간으로 변환한다.
   *
   * 엔진 ranges는 프레임 로컬 오프셋이므로 `+contentFrom` 변환이 필요하다
   * (비-스레드는 contentFrom 0 항등). mapper의 남은 책임은 이 경계 캐시뿐이다
   * — 배치(placement) 구축은 `TextFrameEngine.getCursorPlacement` 엔진 쿼리가
   * 단일 소유한다 (useEngineCoordinateQueries 소거 커밋 계약).
   *
   * @throws 없음
   */
  private _rebuildMappings(): void {
    const model = this._textFrame.model;
    if (!model) return;

    this._contentFrom = model.isThreadtextFrame ? model.contentFrom : 0;

    const engine = this._textFrame.engine;
    const engineRanges = engine ? engine.cursorLineRanges : [];
    this._lineRanges = engineRanges.map(column =>
      column.map(range => ({
        ...range,
        startOffset: range.startOffset + this._contentFrom,
        endOffset: range.endOffset + this._contentFrom,
        firstVisible: range.firstVisible === null ? null : range.firstVisible + this._contentFrom,
        lastVisible: range.lastVisible === null ? null : range.lastVisible + this._contentFrom,
      })),
    );
  }

  /**
   * 주어진 컬럼/라인 인덱스의 line div rect를 반환한다.
   * @param columnIndex - 컬럼 인덱스
   * @param lineIndex - 라인 인덱스
   * @returns `{ top, left, width, height }` 또는 null
   */
  getLineRect(columnIndex: number, lineIndex: number): { top: number; left: number; width: number; height: number } | null {
    const columns = this._getAllColumns();
    const column = columns[columnIndex];
    // canvas 편집 모드: 컬럼 span 트리가 없다 — 엔진 게터 기반 폴백으로
    // 빈 라인 커서 주차(_resolveFallbackTop)와 폴백 경로를 유지한다.
    if (!column) {
      return this._getLineRectFromEngine(columnIndex, lineIndex);
    }
    if (!column.shadowRoot) return null;

    const lineEls = Array.from(column.shadowRoot.children).filter(
      (child): child is HTMLDivElement => child.tagName === 'DIV',
    );
    if (lineIndex < 0 || lineIndex >= lineEls.length) return null;

    const lineEl = lineEls[lineIndex];
    const rect = lineEl.getBoundingClientRect();
    const paraRect = this._textFrame.getBoundingClientRect();
    const scale = this._manager.scale;

    return {
      top: (rect.top - paraRect.top) / scale,
      left: (rect.left - paraRect.left) / scale,
      width: rect.width / scale,
      height: rect.height / scale,
    };
  }

  /**
   * 엔진 게터에서 라인 rect를 산출한다 — canvas 편집 모드 폴백.
   *
   * 라인 top은 `genLineStyle(columnIndex, lineIndex)`의 `top`(문단 로컬 mm,
   * alignOffset + 누적 lineHeight — parentAbsRect.absTop 미포함)을 소비하고,
   * 좌측은 `columnLeftOffset`의 컬럼 시작점, 높이는 `genLineStyle`의 `height`와
   * 동일 규칙(마지막 라인 = lineMaxFontSize, 그 외 lineHeight)으로 유도한다.
   * 엔진 단일 소스 원칙: 새 좌표 공식 없이 엔진 제공값만 변환한다.
   *
   * @param columnIndex - 컬럼 인덱스
   * @param lineIndex - 라인 인덱스
   * @returns 문단 로컬 px rect. 미배치 컬럼이면 null
   */
  private _getLineRectFromEngine(columnIndex: number, lineIndex: number): { top: number; left: number; width: number; height: number } | null {
    const engine = this._textFrame.engine;
    if (!engine) return null;
    const columns = engine.columnContents;
    if (columnIndex < 0 || columnIndex >= columns.length) return null;

    const style = engine.genLineStyle(columnIndex, lineIndex);
    if (!style.position || !style.top) return null;

    const lineTopMm = parseFloat(style.top);
    if (Number.isNaN(lineTopMm)) return null;
    const isLastLine = lineIndex === (columns[columnIndex]?.length ?? 0) - 1;
    const lineMaxFs = columns[columnIndex]?.[lineIndex]?.maxFontSize ?? engine.fontSize;
    const lineH = engine.baseLineHeight;
    const heightMm = isLastLine ? lineMaxFs : lineH;

    const pageEl = (this._textFrame as unknown as { _findPageElement: () => { engine?: { ppm: number } } | null })._findPageElement();
    const ppm = pageEl?.engine?.ppm ?? 3.78;

    let leftMm = 0;
    for (let i = 0; i < columnIndex; i++) {
      leftMm += engine.columnWidths[i] ?? 0;
      if (i < engine.gaps.length) leftMm += engine.gaps[i] ?? 0;
    }
    const widthMm = engine.columnWidths[columnIndex] ?? 0;

    return {
      top: lineTopMm * ppm,
      left: (leftMm) * ppm,
      width: widthMm * ppm,
      height: heightMm * ppm,
    };
  }

  /**
   * 주어진 source 오프셋에 커서를 배치하기 위한 정보를 반환한다.
   *
   * 생략된 leading space, `\n` 다음 위치 등 매핑이 없는 위치에서는
   * null을 반환하여 line rect 폴백으로 처리한다.
   *
   * @param sourceOffset - 소스 텍스트 오프셋
   * @param preferLineEnd - true면 라인 끝 배치를 우선한다. trailing space 없이 끝나는 라인의
   *   마지막 가시 문자 다음 offset(= 다음 라인 첫 글자 offset)에서 phantom end
   *   placement(이전 라인 마지막 가시 문자의 `atEndOfChar: true`)를 우선 반환하여
   *   커서가 라인 끝 문자의 오른쪽에 배치되도록 한다 (phantom end 계약 —
   *   TextFrameEngine.getCursorPlacement §6).
   * @returns 커서 배치 정보. 배치 불가능한 경우 null.
   * @throws 없음
   * @example
   * // offset 31이 라인 끝(일)과 다음 라인 시작(()의 경계일 때:
   * mapper.getCursorPlacement(31);            // → { sourceOffset: 31, atEndOfChar: false } (()의 왼쪽)
   * mapper.getCursorPlacement(31, true);      // → { sourceOffset: 30, atEndOfChar: true } (일의 오른쪽)
   */
  getCursorPlacement(sourceOffset: number, preferLineEnd = false): CursorPlacement | null {
    return this._getCursorPlacementFromEngine(sourceOffset, preferLineEnd);
  }

  /**
   * 주어진 source 오프셋이 속한 라인의 컬럼 인덱스와 라인 인덱스를 반환한다.
   *
   * @param sourceOffset - 찾을 source 오프셋
   * @returns `{ columnIndex, lineIndex }` 또는 null
   */
  getLineInfoBySourceOffset(sourceOffset: number): { columnIndex: number; lineIndex: number } | null {
    for (let columnIndex = this._lineRanges.length - 1; columnIndex >= 0; columnIndex--) {
      const column = this._lineRanges[columnIndex];
      if (column.length === 0) continue;
      if (sourceOffset < column[0].startOffset) continue;

      for (let lineIndex = column.length - 1; lineIndex >= 0; lineIndex--) {
        if (sourceOffset >= column[lineIndex].startOffset) {
          return { columnIndex, lineIndex };
        }
      }
    }
    return null;
  }

  /**
   * 주어진 컬럼/라인 인덱스의 시작 source 오프셋을 반환한다.
   * @param columnIndex - 컬럼 인덱스
   * @param lineIndex - 라인 인덱스
   * @returns 시작 source 오프셋. 없으면 null.
   */
  getLineStartSourceOffset(columnIndex: number, lineIndex: number): number | null {
    const column = this._lineRanges[columnIndex];
    if (!column || lineIndex < 0 || lineIndex >= column.length) return null;
    return column[lineIndex].startOffset;
  }

  /**
   * 전체 라인 수를 반환한다.
   * @returns 라인 수
   */
  get totalLineCount(): number {
    return this._textFrame.engine?.cursorLineCount ?? 0;
  }

  /**
   * 주어진 source 오프셋에 해당하는 문자 span의 위치를 반환한다.
   * 좌표는 textFrame 로컬 좌표계(픽셀)로 변환된다.
   * @param sourceOffset - 소스 오프셋
   * @returns DOMRect 또는 null
   */
  getCharRect(sourceOffset: number): DOMRect | null {
    return this._getCharRectFromEngine(sourceOffset);
  }

  /**
   * `TextFrameEngine.getCharRect()`의 지면 절대 mm을
   * textFrame local 픽셀로 변환해 반환한다.
   *
   * 2단 변환 계약:
   * 1. **원점 차감 (mm)** — `getCharRect`는 parentAbsRect absLeft/absTop를
   *    포함한 지면 절대 mm를 반환하지만, 커서 오버레이 좌표계는 문단 로컬을
   *    기대하므로 `engine.data.parentAbsRect` 원점을 차감한다.
   * 2. **mm→px (scale 불변)** — ppm은 `document.body`에 직접 부착한 100mm
   *    div로 측정되므로(transform: scale 변환 밖) `mm × ppm`은 이미
   *    textFrame local 픽셀이다. `EditManager.scale` 나눗셈이 불필요하다 —
   *    DOM 경로(`getBoundingClientRect`)만 뷰포트 픽셀을 반환하므로 scale
   *    나눗셈으로 local 좌표를 재현한다 (좌표계 메모 참조).
   *
   * @param sourceOffset - story 절대 소스 오프셋
   * @returns 문단 로컬 픽셀 DOMRect. 엔진 부재·미배치 문자면 `null`.
   */
  private _getCharRectFromEngine(sourceOffset: number): DOMRect | null {
    const engine = this._textFrame.engine;
    if (!engine) return null;
    // 엔진 쿼리는 프레임 로컬 오프셋을 기대한다 — 절대 → 로컬 변환.
    const localOffset = sourceOffset - this._contentFrom;
    const mmRect = engine.getCharRect(localOffset);
    if (!mmRect) return null;

    const parentAbsRect = engine.data?.parentAbsRect;
    const localLeftMm = mmRect.left - (parentAbsRect?.absLeft ?? 0);
    const localTopMm = mmRect.top - (parentAbsRect?.absTop ?? 0);

    const pageEl = (this._textFrame as unknown as { _findPageElement: () => { engine?: { ppm: number } } | null })._findPageElement();
    const ppm = pageEl?.engine?.ppm ?? 3.78;

    return new DOMRect(
      localLeftMm * ppm,
      localTopMm * ppm,
      mmRect.width * ppm,
      mmRect.height * ppm,
    );
  }

  /**
   * 엔진 쿼리 경로: `TextFrameEngine.getCursorPlacement()`(walk 기반 라인
   * 소속·가시 경계 클램프)으로 배치를 조회한다.
   *
   * @param sourceOffset - story 절대 오프셋
   * @param preferLineEnd - true면 줄 마지막 가시 문자 우측 배치 우선
   * @returns 커서 배치 정보 또는 null
   */
  /**
   * 엔진 쿼리 경로의 배치 조회 — `TextFrameEngine.getCursorPlacement`로 위임한다.
   *
   * 엔진 게터는 story 절대 오프셋을 소비하고(walk 기반 소속 판정 + preferLineEnd
   * 시맨틱) 참조 오프셋을 프레임 로컬(columnContents 공간)로 반환한다 —
   * mapper가 `_contentFrom`으로 story 절대로 재변환해 반환한다. 소속 판정·
   * 가시 경계 클램프·phantom end 시맨틱은 모두 엔진 단일 소스에서 수행된다.
   *
   * @param sourceOffset - story 절대 오프셋
   * @param preferLineEnd - true면 라인 끝 주차 시맨틱 (라인 중간은 클릭 위치 유지)
   * @returns 커서 배치 정보 또는 null
   */
  private _getCursorPlacementFromEngine(sourceOffset: number, preferLineEnd: boolean): CursorPlacement | null {
    const engine = this._textFrame.engine;
    if (!engine) return null;
    const placement = engine.getCursorPlacement(sourceOffset - this._contentFrom, preferLineEnd);
    if (!placement) return null;
    return { sourceOffset: placement.sourceOffset + this._contentFrom, atEndOfChar: placement.atEndOfChar };
  }

  /**
   * 뷰포트 좌표(x, y) 위치의 문자에 해당하는 소스 오프셋을 반환한다 —
   * 엔진 `getOffsetFromPoint` 단일 경로 (클라이언트 px를 문단 로컬 mm로
   * 환산해 엔진에 전달한다). 구 DOM span 순회 경로는 인터랙션 레이어
   * 상시화 소거(2026-09-16)로 제거되었다 — 렌더 모드 무관히 히트가
   * 레이어로 수렴하고 매핑은 엔진 히트테스트 단일 경로다
   * (EDITING_TEXT.md §5.0).
   *
   * @param x - 뷰포트 x 좌표
   * @param y - 뷰포트 y 좌표
   * @returns CursorPosition 또는 null
   */
   getCharOffsetFromPoint(x: number, y: number): CursorPosition | null {
    return this._getOffsetFromPointEngine(x, y);
  }


  /**
   * start부터 end까지(끝 제외)의 선택 사각형 배열을 반환한다 — 엔진
   * `getSelectionRects`(walk 기반 라인별 rect 산출, §4.4 계약) 단일 경로.
   * 구 DOM span 순회 경로는 인터랙션 레이어 상시화 소거(2026-09-16)로
   * 제거되었다 — dom 모드에서도 히트·rect가 엔진 계약으로 수렴한다.
   *
   * @param startOffset - 시작 source 오프셋
   * @param endOffset - 끝 source 오프셋
   * @returns Rect 배열
   */
  getTextRange(startOffset: number, endOffset: number): { top: number; left: number; width: number; height: number }[] {
    if (startOffset >= endOffset) return [];
    return this._getTextRangeFromEngine(startOffset, endOffset);
  }

  /**
   * 뷰포트 좌표에서 가장 가까운 텍스트 위치를 반환한다.
   * `getCharOffsetFromPoint`와 동일 로직(엔진 히트테스트)을 위임한다.
   *
   * @param x - 뷰포트 x 좌표
   * @param y - 뷰포트 y 좌표
   * @returns CursorPosition 또는 null
   */
  getNearestOffsetFromPoint(x: number, y: number): CursorPosition | null {
    return this.getCharOffsetFromPoint(x, y);
  }

  /**
   * canvas 모드 클릭 매핑 — 엔진 `getOffsetFromPoint`(지면 절대 mm)로 조회한다.
   * 클라이언트 px를 문단 로컬 mm로 환산해 전달하고, 결과는 story 절대 오프셋으로
   * 변환해 반환한다. 레이어 상시화로 전 문단의 단일 경로다(렌더 모드 무관).
   *
   * **회전 프레임 (docs/FRAME_ROTATION.md §6.1)**: 소유 프레임의 S-abs 아핀
   * (absTransformS)이 회전을 포함하면 클라이언트 좌표를 역변환한다 —
   * `S_mm = T_S⁻¹ · P_mm` (P = 지면 절대 mm는 페이지 원점 기준 동일
   * 좌표계의 스켈레톤 위치). 페이지는 회전하지 않으므로 페이지 rect가
   * 유효 앵커다 (문단 rect의 AABB 부풀림 회피).
   *
   * @param x - 뷰포트 x 좌표
   * @param y - 뷰포트 y 좌표
   * @returns CursorPosition 또는 null
   */
  private _getOffsetFromPointEngine(x: number, y: number): CursorPosition | null {
    const engine = this._textFrame.engine;
    if (!engine) return null;
    const paraRect = this._textFrame.getBoundingClientRect();
    const scale = this._manager.scale || 1;
    const pageEl = (this._textFrame as unknown as { _findPageElement: () => { engine?: { ppm: number } } | null })._findPageElement();
    const ppm = pageEl?.engine?.ppm ?? 3.78;
    const parentAbsRect = engine.data?.parentAbsRect;
    // 클라이언트 px → (문단 로컬 mm + parentAbsRect 원점) = 지면 절대 mm.
    // 장평 보정 불필요 — paint가 translate(charOffset) 후 scale(wr×0.88)로
    // 글자 **폭만** 축소하므로 글자 시작 위치는 배치 좌표 그대로다. 화면 클릭
    // x를 배치 좌표로 직접 해석하는 것이 정확하다. 보정(x/0.88)을 적용하면
    // 클릭 글자보다 최대 4글자 우측으로 어긋난다 (실측 스캔: frac 0.26~0.30에서
    // diff -3~-4 — verify-canvas-parity J 판정이 이 실측으로 확정됨).
    const xMm = (x - paraRect.left) / (scale * ppm) + (parentAbsRect?.absLeft ?? 0);
    const yMm = (y - paraRect.top) / (scale * ppm) + (parentAbsRect?.absTop ?? 0);
    // 회전 역변환 (FRAME_ROTATION.md §6.1) — 조상 회전이 있으면 (a) 앵커를
    // 문단 rect(AABB 부풀림)에서 페이지 rect로 교체해 P mm(지면 절대)를 산출하고,
    // (b) 문단 주입 변환(S-abs 프레임)의 역으로 P mm를 S(스켈레톤) mm로 강등한다.
    // identity 게이트 — 회전 없으면 기존 좌표 그대로 (무영향).
    const ownTransform = engine.absTransform;
    const rotated = !!ownTransform
      && (Math.abs(ownTransform.b) > 1e-9 || Math.abs(ownTransform.c) > 1e-9);
    const inverted = ownTransform && rotated ? inverseTransform(ownTransform) : null;
    let sMm: { x: number; y: number };
    if (inverted) {
      const pageRect = (pageEl as HTMLElement | null)?.getBoundingClientRect();
      const pMmX = pageRect ? (x - pageRect.left) / (scale * ppm) : xMm;
      const pMmY = pageRect ? (y - pageRect.top) / (scale * ppm) : yMm;
      sMm = applyTransform(inverted, pMmX, pMmY);
    } else {
      sMm = { x: xMm, y: yMm };
    }
    const result = engine.getOffsetFromPoint(sMm.x, sMm.y);
    if (!result) return null;
    return { textOffset: result.textOffset + this._contentFrom };
  }

  /**
   * 엔진 `getSelectionRects`(mm)를 textFrame local 픽셀로 변환해 반환한다.
   *
   * @param startOffset - story 절대 시작 오프셋
   * @param endOffset - story 절대 끝 오프셋 (제외)
   * @returns 선택 rect 배열
   */
  private _getTextRangeFromEngine(startOffset: number, endOffset: number): { top: number; left: number; width: number; height: number }[] {
    const engine = this._textFrame.engine;
    if (!engine) return [];
    const pageEl = (this._textFrame as unknown as { _findPageElement: () => { engine?: { ppm: number } } | null })._findPageElement();
    const ppm = pageEl?.engine?.ppm ?? 3.78;
    const parentAbsRect = engine.data?.parentAbsRect;
    const mmRects = engine.getSelectionRects(
      startOffset - this._contentFrom,
      endOffset - this._contentFrom,
    );
    return mmRects.map(r => ({
      left: (r.left - (parentAbsRect?.absLeft ?? 0)) * ppm,
      top: (r.top - (parentAbsRect?.absTop ?? 0)) * ppm,
      width: r.width * ppm,
      height: r.height * ppm,
    }));
  }

  /**
   * start부터 end까지(끝 제외)의 소스 텍스트를 반환한다 — model.plainText
   * 슬라이스 단일 소스. 구 DOM span 순회 경로는 인터랙션 레이어 상시화
   * 소거(2026-09-16)로 제거되었다 — span은 배치 렌더 산출물이지 텍스트의
   * 소스가 아니며(strip 규칙·\n 공백이 span에 부정확히 매핑됨), 편집 커서
   * 공간(plain)의 단일 소스는 model이다.
   *
   * @param startOffset - 시작 source 오프셋
   * @param endOffset - 끝 source 오프셋
   * @returns 텍스트
   */
  getTextContent(startOffset: number, endOffset: number): string {
    if (startOffset >= endOffset) return '';
    const model = this._textFrame.model;
    if (!model) return '';
    return model.plainText.slice(startOffset, endOffset);
  }

  /**
   * 첫 번째 컬럼의 rect와 폰트 크기를 반환한다.
   * @returns `{ top, left, fontSize }` 또는 null
   */
  getFirstColumnRect(): { top: number; left: number; fontSize: number } | null {
    const columns = this._getAllColumns();
    const firstColumn = columns[0];
    // canvas 편집 모드: 컬럼 span 트리가 없다 — 엔진 게터 기반 폴백.
    if (!firstColumn) {
      return this._getFirstColumnRectFromEngine();
    }
    if (!firstColumn.shadowRoot) return null;

    const firstLineDiv = Array.from(firstColumn.shadowRoot.children).find(
      (child): child is HTMLDivElement => child.tagName === 'DIV',
    );
    if (!firstLineDiv) return null;

    const rect = firstLineDiv.getBoundingClientRect();
    const paraRect = this._textFrame.getBoundingClientRect();
    const scale = this._manager.scale;

    const computedStyle = window.getComputedStyle(firstLineDiv);
    const fontSize = parseFloat(computedStyle.fontSize) || 0;

    return {
      top: (rect.top - paraRect.top) / scale,
      left: (rect.left - paraRect.left) / scale,
      fontSize,
    };
  }

  /**
   * 엔진 게터에서 첫 컬럼 첫 라인의 rect를 산출한다 — canvas 편집 모드 폴백.
   *
   * 커서 폴백 최종 안전망(빈 단락·offset 0)이 소비한다. 라인 top은
   * `genLineStyle(0, 0)`의 `top`, fontSize는 첫 라인 `maxFontSize` 폴백 체인
   * (columnContents → engine.fontSize)을 따른다 — `getLineRectFromEngine`과
   * 동일 엔진 단일 소스.
   *
   * @returns 문단 로컬 px 좌표 또는 null (엔진 부재·미배치)
   */
  private _getFirstColumnRectFromEngine(): { top: number; left: number; fontSize: number } | null {
    const engine = this._textFrame.engine;
    if (!engine) return null;
    const rect = this._getLineRectFromEngine(0, 0);
    if (!rect) return null;
    const firstLineMaxFs = engine.columnContents[0]?.[0]?.maxFontSize ?? engine.fontSize;
    return {
      top: rect.top,
      left: rect.left,
      fontSize: firstLineMaxFs * this._getPpm(),
    };
  }

  /** 문단의 ppm을 조회한다 — mm→px 변환 단일 헬퍼 (DEFAULT_PPM 폴백은 공용 유틸 소유). */
  private _getPpm(): number {
    return resolveTextFramePpm(this._textFrame);
  }

  /**
   * 주어진 source 오프셋이 속한 시각적 라인의 시작/끝 오프셋을 반환한다.
   *
   * 엔진 레인지 단일 소스(B-2) — `cursorLineRanges`의 `firstVisible`/`lastVisible`
   * 을 반환한다. 구 rect-top 그룹핑 구현은 (a) 컬럼 전체 span의
   * `getBoundingClientRect` 루프(O(spans) 레이아웃 스래시)와 (b) 하단 앵커
   * 렌더(혼합 fontSize 라인에서 span top이 제각각)로 같은 라인의 다른 폰트
   * span을 누락하는 결함이 있었다. 렌더 가능 글자가 없는 빈 라인이거나 offset이
   * 매핑 밖(span 부재)이면 기존과 동일하게 null을 반환한다.
   *
   * @param sourceOffset - source 오프셋
   * @returns `{ start, end }` 또는 null. start = 라인의 첫 배치 가능 글자 offset,
   *   end = 마지막 배치 가능 글자 offset + 1 (배타적 — 구 시맨틱 유지).
   */
  findVisualLineBounds(sourceOffset: number): { start: number; end: number } | null {
    const info = this.getLineInfoBySourceOffset(sourceOffset);
    if (info === null) return null;
    const column = this._lineRanges[info.columnIndex];
    const range = column?.[info.lineIndex];
    if (!range) return null;
    if (range.firstVisible === null || range.lastVisible === null) return null;
    return {
      start: range.firstVisible,
      end: range.lastVisible + 1,
    };
  }

  private _getAllColumns(): LayoutColumnElement[] {
    return Array.from(this._textFrame.querySelectorAll('x-layout-column'));
  }

  /**
   * 주어진 source 오프셋에 해당하는 문자 `span` 요소를 반환한다 —
   * optimistic span 앵커 조회 전용(히트테스트 아님). 컬럼 소속은
   * `getLineInfoBySourceOffset`(엔진 라인 경계 단일 소스)으로 판정한다.
   *
   * @param sourceOffset - story 절대 소스 오프셋
   * @returns span 요소 또는 null
   */
  getSpanByOffset(sourceOffset: number): HTMLSpanElement | null {
    if (this._spanCache.has(sourceOffset)) {
      return this._spanCache.get(sourceOffset)!;
    }

    const lineInfo = this.getLineInfoBySourceOffset(sourceOffset);
    if (lineInfo === null) return null;

    const columns = this._getAllColumns();
    const column = columns[lineInfo.columnIndex];
    if (!column || !column.shadowRoot) return null;

    // span의 data-source-offset은 렌더 로컬 오프셋이다 (contentFrom 기준).
    const localOffset = sourceOffset - this._contentFrom;
    const span = column.shadowRoot.querySelector<HTMLSpanElement>(
      `[data-source-offset="${localOffset}"]:not([data-temporary])`,
    );
    if (!span) return null;

    this._spanCache.set(sourceOffset, span);
    return span;
  }
}

