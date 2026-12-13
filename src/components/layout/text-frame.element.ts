import { TextEditController } from "@/edit/text-edit-controller";
import { EditManager } from "@/edit/edit-manager";
import { ColorRegistry, FontLoader } from "@/resource";
import {
  buildFootnoteGlyphAreas,
  type FootnoteBandRoute,
} from "@/engine/footnote-layout";
import { resolveNoteBandFromEvent, resolveNoteHitFromClientPoint } from "@/utils/note-band-routing";
import { resolveTextFramePpm } from "@/utils/resolve-paragraph-ppm";
import { InheritStyle, TextFrameData, TextFrameColumnRule, TextFrameWrapMode, ParagraphStyle, RenderCompleteEventDetail, TextInlineData, TextStyle } from "@/types";
import { genUUID, valueEqual, createAiProcessingOverlay, setAiProcessingActive, isAiProcessingActive, removeAiProcessingOverlay, resolveCssColorName } from "@/utils";
import { DEFAULT_PARAGRAPH_RENDER_MODE, DEFAULT_CANVAS_DRAW_MODE, Z_INDEX_TEXTAREA } from "@/constants/defaults";
import { LayoutFrameElement } from "./frame.element";
import { LayoutColumnElement } from "./column.element";
import { LayoutCanvasElement } from "./canvas.element";

const HOST_STYLE_ID = '__layout_host_style__';
import { LayoutPageElement } from "./page.element";
import { TextFrameEngine, transformShallowEqual, foldNamedStyle, inheritStyleFieldsEqual, normalizeColumnRule, columnRulesEqual } from "@/engine";
import type { TextFrameEngineData } from "@/engine";

/**
 * 다중 컬럼 텍스트 영역 요소. `<x-layout-text-frame>` 커스텀 엘리먼트.
 *
 * `TextFrameData`를 받아 `TextLayoutEngine`을 통해 텍스트 래핑을 수행하고,
 * `LayoutColumnElement`를 생성하여 각 컬럼을 렌더링한다.
 *
 * 오버플로우 발생 시 `render-error` 커스텀 이벤트를 디스패치한다.
 * 렌더링 완료 후 항상 `render-complete` 커스텀 이벤트를 디스패치하여
 * 배치된 글자/라인 수와 오버플로우 통계를 전달한다.
 */

export class LayoutTextFrameElement extends HTMLElement {
  private _inheritStyle?: InheritStyle;

  private _model?: TextFrameEngine;
  private _engine?: TextFrameEngine;

  private _shadowRoot: ShadowRoot;

  private _sourceContent: string | (string | TextInlineData)[];
  private _column?: number | number[];
  private _gap?: number | number[];

  private _paragraphStyle: ParagraphStyle;
  private _textStyle: TextStyle;

  private _zIndex: number;

  private _textWrapMode: TextFrameWrapMode = 'bounding-box';
  private _columnRule?: TextFrameColumnRule;

  /** 적용된 명명 스타일 이름 (참조). omit-when-undefined — `[스타일없음]`이면 undefined. */
  private _styleName: string | undefined;

  /**
   * 렌더 모드 — 기본값 `DEFAULT_PARAGRAPH_RENDER_MODE`(§28.1 canvas 기본).
   * `'dom'`: span 트리 (패리티 참조 경로). `'canvas'`: x-layout-canvas 1장 페인트.
   * 렌더 모드가 편집 표면도 결정한다 — canvas면 편집도 canvas, dom이면 편집도 DOM.
   */
  private _renderMode: 'dom' | 'canvas' = DEFAULT_PARAGRAPH_RENDER_MODE;

  /** 히트 레이어 DOM 요소 — shadow root에 상시 존재한다 (EDITING_TEXT.md §5.0). */
  private _hitLayer: HTMLDivElement | null = null;

  /** canvas 내부 드로잉 방식 (`x-layout-canvas.drawMode` 위임 보존 값). */
  private _drawMode: 'fillText' | 'glyph' = DEFAULT_CANVAS_DRAW_MODE;

  private _editableText: boolean = false;
  private _editController: TextEditController | null = null;
  private _editManagerRef: EditManager | null = null;

  private _savedCursorOffset: number | null = null;
  private _savedCursorBias: 'start' | 'end' = 'start';
  private _savedSelection: import("@/types").SelectionRange | null = null;

  /** 성능 최적화: 구조 변경 여부 플래그. true면 다음 render()에서 전체 재생성을 수행한다. */
  private _perfStructureChanged: boolean = true;

  /** 성능 최적화: render() 배치 플래그. 한 마이크로태스크 내의 다중 render() 호출을 하나로 통합한다. */
  private _renderScheduled: boolean = false;

  /**
   * 오버플로우 시각 표시기 활성화 여부. `render()`에서 텍스트 오버플로우가
   * 감지되면 `true`로 설정되어 하단 8px 빨간 inset shadow가 표시된다.
   * 인쇄 모드에서는 항상 `false`이다.
   */
  private _hasOverflow: boolean = false;

  constructor() {
    super();

    this._shadowRoot = this.attachShadow({ mode: "open" });

    this._sourceContent = "";
    this._paragraphStyle = {};
    this._textStyle = {};
    this._zIndex = 0;
  }

  connectedCallback() {
    this._editManagerRef = this.editManager;
    this._updateInteractionLayer();
    this._attachNoteBandRouting();
    this.layout();
    createAiProcessingOverlay(this._shadowRoot);
    if (this._editableText && !this._editController) {
      this._editController = this._editManagerRef ? new TextEditController(this, this._editManagerRef) : null;
      if (this._editController && this._savedCursorOffset !== null) {
        this._editController.setCursor({ textOffset: this._savedCursorOffset });
        this._editController.setCursorBias(this._savedCursorBias);
        if (this._savedSelection) {
          this._editController.setSelection(this._savedSelection);
        }
        // G2(가상화 재부착): 복원된 커서/선택의 좌표 매퍼 재구축을 위해 렌더를 예약한다.
        // 매퍼 rebuild는 render()의 postRender에서 일어나는데, 재부착 경로는
        // layout()만 호출하므로 예약 없이는 복원 커서가 다음 렌더까지 부정확하다.
        // scheduleRender()는 _renderScheduled 가드로 병합되므로 reconcile 중
        // 후속 render()와 중복 실행되지 않으며, 캐시 히트 시 span diff는 스킵된다.
        this.scheduleRender();
      }
      this._savedCursorOffset = null;
      this._savedCursorBias = 'start';
      this._savedSelection = null;
    }
  }

  /**
   * 이 textFrame가 속한 문서의 EditManager를 반환한다.
   *
   * parent 체인을 따라 올라가 `LayoutPageElement.editManager`를 발견한다.
   * 문서에 연결되지 않은 경우 `null`을 반환한다.
   *
   * @returns 소속 문서의 EditManager. 문서에 연결되지 않았으면 `null`.
   */
  get editManager(): EditManager | null {
    let el: Element | null = this.parentElement;
    while (el) {
      if (el instanceof LayoutFrameElement) {
        const frameManager = el.editManager;
        if (frameManager) return frameManager;
      }
      el = el.parentElement;
    }
    return null;
  }

  /**
   * 이 textFrame에 연결된 TextFrameEngine 인스턴스를 반환한다.
   *
   * @returns TextFrameEngine 인스턴스. 연결 전이면 undefined.
   */
  get engine(): TextFrameEngine | undefined { return this._engine; }

  disconnectedCallback() {
    removeAiProcessingOverlay(this._shadowRoot);
    if (this._editController) {
      this._savedCursorOffset = this._editController.cursorOffset;
      this._savedCursorBias = this._editController.cursorBias;
      this._savedSelection = this._editController.selection;
      this._editController.destroy();
      this._editController = null;
    }
    // 노트 편집 세션은 매니저 단일 소유 — 세션 호스트 프레임이 detach(park) 되면 편집을 종료한다.
    const detachedManager = this._editManagerRef;
    if (detachedManager !== null && detachedManager.noteEditSession?.hostFrame === this) {
      detachedManager.blurNote();
    }
    this._editManagerRef = null;
    // 엔진을 부모 childEngines에서 splice하지 않는다 — frame.element.ts 참조.
    // PageEngine._buildTree()가 전체 트리를 재구축하므로 불필요하며,
    // 기존 엔진을 유지하는 편이 재사용 측면에서 더 효율적이다.
  }

  /**
   * 구조 계산: TextFrameEngine 데이터 할당 및 모델 생성/갱신.
   * 내부 전용. `layout()`에서만 호출된다.
   */
  private _layoutStructure() {
    if (!this.isConnected || !this.parentModel || !this._inheritStyle) return;

    const pageEl = this._findPageElement();
    const resources = pageEl?.engine?.resources;
    if (!resources) return;

    const parentFrame = this.parentElement;
    if (!parentFrame) return;

    const parentFrameEngine = parentFrame.engine;
    if (!parentFrameEngine) return;
    const existing = parentFrameEngine.childEngines.find(e => e instanceof TextFrameEngine);
    if (existing && this._model !== existing) {
      // data setter가 model.textContent를 새 content로 갱신했지만, engine 트리 재구축으로
      // childEngines에 이전 content를 가진 PE가 existing으로 들어올 수 있다. 기존 model의
      // 신선한 content를 이관하여 텍스트가 되돌려지지 않도록 한다.
      //
      // 스레드 프레임은 방향이 반전된다 — 엔진 트리 existing이 문서 스레드
      // feed-forward로 주입한 story를 소유하므로, existing의 content가 진실이다.
      // DOM model의 stale content('')로 existing을 소거하면 스레드가 지워진다.
      if (existing.isThreadtextFrame) {
        this._sourceContent = existing.textContent;
      } else if (this._model) {
        existing.textContent = this._model.textContent;
      }
      this._model = existing;
    }

    const overlayFrameEngines: import("@/engine").FrameEngine[] = parentFrameEngine
      ? parentFrameEngine.overlayElements
      : [];

    // 소유 프레임의 S(지면 절대)→P 아핀 — 승격 계약 (ENGINE.md § 13.2).
    // 문단 소비 좌표(parentAbsRect/char rect)는 지면 절대이므로 absTransformS를
    // 주입한다. `undefined` = 회전 없음 (기존 문서 무영향 — 생략 계약).
    const parentAbsTransform = parentFrameEngine.absTransformS;

    const pageStyles = pageEl?.engine?.docDefaults?.styles;
    const inheritWithStyle = foldNamedStyle(this._inheritStyle, this._styleName, pageStyles);
    const newInheritStyle = {
      ...inheritWithStyle,
      parentHeight: this.absHeight,
      parentWidth: this.absWidth,
    };
    const newParentAbsRect = {
      absLeft: parentFrame.absLeft,
      absTop: parentFrame.absTop,
      absWidth: parentFrame.absWidth,
      absHeight: parentFrame.absHeight,
    };
    const newContent = this._model?.textContent ?? this._sourceContent;
    const newParagraphs = this._model?.paragraphs ?? this._paragraphs;
    const parentColumnWidths = this.parentModel.columnWidth;
    const parentGaps = this.parentModel.gaps;

    let newColumn: number | number[];
    let newGap: number | number[];

    if (this._column === undefined) {
      newColumn = parentColumnWidths;
      newGap = parentGaps;
    } else {
      const totalParentWidth = parentColumnWidths.reduce((a, b) => a + b, 0)
        + parentGaps.reduce((a, b) => a + b, 0);
      const newGapResolved = this._gap !== undefined ? this._gap : parentGaps;
      const gapTotal = Array.isArray(newGapResolved)
        ? newGapResolved.reduce((a, b) => a + b, 0)
        : (typeof this._column === 'number'
          ? (this._column - 1) * (newGapResolved as number)
          : ((this._column as number[]).length - 1) * (newGapResolved as number));
      const availableForColumns = totalParentWidth - gapTotal;
      const savedColTotal = typeof this._column === 'number'
        ? availableForColumns
        : (this._column as number[]).reduce((a, b) => a + b, 0);
      if (typeof this._column === 'number') {
        newColumn = this._column;
      } else if (savedColTotal > 0 && availableForColumns > 0 && Math.abs(savedColTotal - availableForColumns) > 0.01) {
        const scale = availableForColumns / savedColTotal;
        newColumn = (this._column as number[]).map(w => w * scale);
      } else {
        newColumn = this._column;
      }
      newGap = newGapResolved;
    }

    if (!this._model) {
      const engineData: TextFrameEngineData = {
        id: this.id,
        zIndex: this._zIndex,
        ...(this._styleName !== undefined && { styleName: this._styleName }),
        ...(newParagraphs !== undefined && { paragraphs: newParagraphs }),
        ...(pageStyles !== undefined && { styles: pageStyles }),
        content: newContent,
        column: newColumn,
        gap: newGap,
        ...(this._columnRule !== undefined && { columnRule: this._columnRule }),
        textWrapMode: this._textWrapMode,
        paragraphStyle: this._paragraphStyle,
        textStyle: this._textStyle,
        inheritStyle: newInheritStyle,
        overlayEngines: overlayFrameEngines,
        parentAbsRect: newParentAbsRect,
        absTransform: parentAbsTransform,
        resources,
        parentFrame: parentFrameEngine,
      };
      this._model = TextFrameEngine.create(engineData);
      if (parentFrameEngine) {
        parentFrameEngine.childEngines = [...parentFrameEngine.childEngines, this._model];
      }
    } else {
      const oldData = this._model.data;
      const oldContentForCompare = this._model.isThreadtextFrame
        ? this._model.textContent
        : oldData.content;
      const oldParagraphsForCompare = this._model.isThreadtextFrame
        ? this._model.paragraphs
        : oldData.paragraphs;
      const structureUnchanged =
        oldContentForCompare === newContent &&
        oldParagraphsForCompare === newParagraphs &&
        oldData.styles === pageStyles &&
        oldData.column === newColumn &&
        oldData.gap === newGap &&
        // textWrapMode는 updateOverlayContext가 반영하지 않으므로 data 경로를 타야 한다.
        oldData.textWrapMode === this._textWrapMode &&
        columnRulesEqual(oldData.columnRule, this._columnRule) &&
        oldData.paragraphStyle === this._paragraphStyle &&
        oldData.textStyle === this._textStyle &&
        oldData.styleName === this._styleName &&
        inheritStyleFieldsEqual(oldData.inheritStyle, newInheritStyle);

      if (structureUnchanged) {
        this._model.updateOverlayContext(overlayFrameEngines, newParentAbsRect, newInheritStyle,
          transformShallowEqual(parentAbsTransform, oldData.absTransform) ? undefined : parentAbsTransform);
      } else {
        const engineData: TextFrameEngineData = {
          id: this.id,
          zIndex: this._zIndex,
          ...(this._styleName !== undefined && { styleName: this._styleName }),
          ...(newParagraphs !== undefined && { paragraphs: newParagraphs }),
          ...(pageStyles !== undefined && { styles: pageStyles }),
          content: newContent,
          column: newColumn,
          gap: newGap,
          ...(this._columnRule !== undefined && { columnRule: this._columnRule }),
          textWrapMode: this._textWrapMode,
          paragraphStyle: this._paragraphStyle,
          textStyle: this._textStyle,
          inheritStyle: newInheritStyle,
          overlayEngines: overlayFrameEngines,
          parentAbsRect: newParentAbsRect,
          absTransform: parentAbsTransform,
          resources,
          parentFrame: parentFrameEngine,
        };
        this._model.data = engineData;
      }
    }

    if (parentFrameEngine) {
      parentFrameEngine.syncDeclaredTextGeometry(this._column, this._gap);
    }

    this._engine = this._model;

    this._perfStructureChanged = true;
  }

  private _findPageElement(): LayoutPageElement | null {
    let el: Element | null = this.parentElement;
    while (el) {
      if (el instanceof LayoutPageElement) return el;
      el = el.parentElement;
    }
    return null;
  }

  /**
   * CSS 스타일 적용: `:host` 규칙 생성 및 단락 위치/크기 스타일 갱신.
   * 내부 전용. `layout()`에서만 호출된다.
   */
  private _applyStyle() {
    if (!this.isConnected || !this.parentModel || !this._inheritStyle) return;

    // 엔진 우선 원칙: `:host` 표시 스타일은 DOM의 미접합 `_inheritStyle`이 아니라
    // 엔진이 fold까지 완료한 inheritStyle을 소비한다 (§4.5 — 명명 스타일의 color/
    // fontFamily/fontSize/hangingPunctuation이 화면에 반영되어야 한다).
    // `effectiveTextStyle`(DEFAULT 채움)이 아니라 `model.inheritStyle`(fold, 미채움)을
    // 써서 미지정 필드의 기존 상속 의미를 보존한다.
    const foldedInherit = this._model?.inheritStyle ?? this._inheritStyle;
    const color = this.textStyle.color || foldedInherit.color;
    const fontFamily = this.textStyle.fontFamily || foldedInherit.fontFamily;
    const fontWeight = this.textStyle.fontWeight || foldedInherit.fontWeight;
    const fontStyle = this.textStyle.fontStyle || foldedInherit.fontStyle;
    const fontSize = this.textStyle.fontSize ?? foldedInherit.fontSize;
    const paddingTop = foldedInherit.paddingTop || 0;

    const colorRegistry = ColorRegistry.getInstance();
    const fontLoader = FontLoader.getInstance();

    const hp = this._paragraphStyle?.hangingPunctuation ?? foldedInherit.hangingPunctuation;
    const hangOn = hp === true
      || (typeof hp === 'object' && hp !== null && (
        hp.lineEnd === true || hp.lineEnd === 'always' || hp.lineStart === true
      ));

    let styleEl = this._shadowRoot.querySelector<HTMLStyleElement>(`style#${HOST_STYLE_ID}`);
    let needsInit = !styleEl
      || !styleEl.sheet
      || styleEl.sheet.cssRules.length === 0;

    if (needsInit) {
      if (styleEl) styleEl.remove();
      styleEl = document.createElement('style');
      styleEl.id = HOST_STYLE_ID;
      this._shadowRoot.appendChild(styleEl);
      if (!styleEl.sheet) throw new Error("stylesheet is not initialized");

      styleEl.sheet.insertRule(":host {}", 0);

      Object.assign<CSSStyleDeclaration, Partial<CSSStyleDeclaration>>(
        (styleEl.sheet.cssRules[0] as CSSStyleRule).style,
        {
          display: 'flex',
          flexDirection: 'row',
          position: 'absolute',
          overflow: "hidden",
        }
      );
      if (!this._shadowRoot.querySelector('slot')) {
        this._shadowRoot.appendChild(document.createElement('slot'));
      }
    }
    // 인터랙션 레이어 계약(EDITING_TEXT.md §5.0): 렌더 서피스는 표시
    // 전용 — 히트는 shadow root의 레이어가 단일 소유한다 (레이어는 상시 활성).
    const slottedRule = Array.from(styleEl!.sheet!.cssRules).find(
      (r) => r instanceof CSSStyleRule && r.selectorText === '::slotted(x-layout-column)',
    ) as CSSStyleRule | undefined;
    if (!slottedRule) {
      styleEl!.sheet!.insertRule('::slotted(x-layout-column) { pointer-events: none; }', 1);
    }
    const hostRule = styleEl!.sheet!.cssRules[0] as CSSStyleRule;
    Object.assign<CSSStyleDeclaration, Partial<CSSStyleDeclaration>>(
      hostRule.style,
      {
        // color ''(상속)이면 color를 설정하지 않는다 — 부모의 color가 상속된다.
        color: color ? colorRegistry.getCSSColor(color) : undefined,
        fontFamily: fontFamily !== undefined ? fontLoader.getFontFamily(fontFamily) : undefined,
        fontStyle,
        fontWeight: fontWeight ? String(fontWeight) : undefined,
        fontSize: `${fontSize}mm`,
        height: `${this.absHeight}mm`,
        left: `${this.relLeft}mm`,
        top: `${paddingTop}mm`,
        width: `${this.absWidth}mm`,
        zIndex: `${this.zIndex}`,
        overflow: hangOn ? 'visible' : 'hidden',
        boxShadow: this._hasOverflow
          ? 'inset 0 -8px 0 0 #ff0000'
          : '',
      }
    );

    this._renderColumnRules();
  }

  private _renderColumnRules(): void {
    const existing = this._shadowRoot.querySelector('[data-column-rules]');
    const segments = this._model?.computeColumnRuleSegments() ?? [];
    if (segments.length === 0) {
      if (existing) existing.remove();
      return;
    }

    const colorRegistry = ColorRegistry.getInstance();
    const container = existing instanceof HTMLElement ? existing : document.createElement('div');
    if (!existing) {
      container.setAttribute('data-column-rules', '');
      Object.assign(container.style, {
        position: 'absolute',
        inset: '0',
        pointerEvents: 'none',
        zIndex: '0',
      });
      this._shadowRoot.appendChild(container);
    }

    container.replaceChildren(
      ...segments.map((seg) => {
        const line = document.createElement('div');
        const cssColor = colorRegistry.getCSSColor(seg.color);
        Object.assign(line.style, {
          position: 'absolute',
          left: `${seg.x}mm`,
          top: `${seg.y1}mm`,
          height: `${Math.max(0, seg.y2 - seg.y1)}mm`,
          width: '0',
          borderLeft: `${seg.width}mm ${seg.style} ${cssColor}`,
          transform: 'translateX(-50%)',
          pointerEvents: 'none',
        });
        return line;
      }),
    );
  }

  /**
   * 레이아웃 오케스트레이터. `_layoutStructure()`, `_applyStyle()`를
   * 순서대로 호출한다. 기존 호출자와의 호환성을 위해 유지한다.
   */
  layout() {
    if (!this.isConnected || !this.parentModel || !this._inheritStyle) return;

    this._layoutStructure();
    this._applyStyle();
  }

  /**
   * 스타일 리소스(명명 스타일 정의·색) 변경을 즉시 재동기화한다.
   *
   * 문서 레벨 `updateStyleResources`(호스트 재주입)가 `docDefaults.styles`를
   * 갱신한 뒤 호출된다. 포커스 편집 중이어도 `_layoutStructure`(re-fold + 모델
   * 전체 재주입)와 `_applyStyle`(`:host` color/fontFamily/fontSize/hangingPunctuation
   * 재적용)을 수행해 캔버스·DOM에 즉시 반영한다 — `data` setter의 `editingPath`
   * 분기(포커스 중 `layout()` 생략)를 우회하는 전용 경로다.
   *
   * @returns 없음
   * @throws 없음 — 모델·부모 문맥이 없으면 무동작
   */
  refreshStyleResources(): void {
    if (!this.isConnected || !this.parentModel || !this._inheritStyle) return;
    this._layoutStructure();
    this._model?.resetIncrementalState();
    this._applyStyle();
    this._perfStructureChanged = true;
    this.scheduleRender();
  }

  /**
   * 텍스트 컬럼 렌더링: TextLayoutEngine으로 텍스트 래핑을 수행하고
   * 컬럼 DOM을 생성/갱신한다. 오버플로우 발생 시 `render-error` 이벤트를 디스패치한다.
   * 렌더링 완료 후 항상 `render-complete` 이벤트를 디스패치하여 배치/오버플로우 통계를 전달한다.
   * 오버플로우 시 하단 8px 빨간 inset shadow로 시각적 표시를 적용한다.
   */
  render() {
    if (!this.isConnected || !this._model) return;

    const manager = this._editManagerRef ?? this.editManager;
    if (manager) {
      this._model.scale = manager.scale;
    }

    // 스레딩 편집 전파: 편집(rAF 커밋)이 model.textContent를 갱신한 뒤 이
    // render()로 들어오면 문서 스레드 체인 재배치를 요청한다. dirty 여부로
    // "편집 직후"만 판별해 일반 재렌더와 구분한다.
    if (this._model.isThreadtextFrame && this._model.hasPendingChanges) {
      const pageEl = this._findPageElement();
      pageEl?.requestThreadRelayout(this.id);
    }

    const lineCountBefore = this._model.previousLineCount;
    const overflowBefore = this._model.previousOverflow;

    if (this._perfStructureChanged) {
      this._layoutStructure();
      // resetIncrementalState() is already called by TextFrameEngine.data setter
      // inside _layoutStructure() above — no need to call it again here.
      this._model.layoutStructure();
      this._model.layoutText();
      this._perfStructureChanged = false;
    } else {
      const parentFrame = this.parentElement;
      if (parentFrame) {
        const parentFrameEngine = parentFrame.engine;
        const pageEngine = this._findPageElement()?.engine;
        if (pageEngine && parentFrameEngine) {
          pageEngine.refreshTextFrameOverlay(parentFrameEngine);
        }
      }
      this._model.layoutText();
    }

    const renderStats = this._computeRenderStats();

    // 스레딩 중간 프레임의 overflow는 다음 프레임으로 흘러 소비된다 — 오류가
    // 아니므로 빨간 테두리/render-error는 체인 tail에서만 발동한다.
    const isOverflowError = this._model.overflow > 0 && this._model.isThreadTail;
    const visibleHasOverflow = renderStats.overflow.hasOverflow && this._model.isThreadTail;

    const hadOverflow = this._hasOverflow;
    const hasOverflowNow = visibleHasOverflow;
    if (hasOverflowNow !== hadOverflow) {
      this._hasOverflow = hasOverflowNow;
      this._applyStyle();
    }

    if (isOverflowError) {
      const event = new CustomEvent('render-error', {
        detail: { id: this.id, type: 'text-overflow', overflow: this._model.overflow },
        bubbles: true,
        composed: true,
      });
      this.dispatchEvent(event);
    }

    const overflowAfter = this._model.overflow;

    // 렌더 모드 = 편집 표면 계약(§28.1): renderMode가 표면을 결정한다 —
    // canvas면 편집 세션 소유 문단(포커스)도 canvas로 편집하고 컨트롤러가
    // DOM 전용 메커니즘(optimistic span·조합 temp span)을 건너뛴다.
    if (this.renderMode === 'canvas') {
      this._renderCanvas();
      this.dispatchEvent(new CustomEvent('render-complete', {
        detail: renderStats,
        bubbles: true,
        composed: true,
      }));
      return;
    }

    this.querySelector('x-layout-canvas')?.remove();

    const needsFullRecreate = this._perfShouldFullRecreate(lineCountBefore, overflowBefore, overflowAfter);

    if (needsFullRecreate) {
      this.replaceChildren();

      const columnContents = this._model.columnContents;
      for (let i = 0; i < columnContents.length; i++) {
        const columnEl = document.createElement('x-layout-column') as LayoutColumnElement;
        columnEl.index = i;
        // 인터랙션 레이어 계약 — 신규 컬럼도 표시 전용화를 승계한다.
        (columnEl as LayoutColumnElement & { pointerEventsNone: boolean }).pointerEventsNone = true;

        this.appendChild(columnEl);
        columnEl.renderText();
      }
    } else {
      const columnContents = this._model.columnContents;
      const columnEls = this.querySelectorAll('x-layout-column');
      if (columnEls.length !== columnContents.length) {
        this.replaceChildren();
        for (let i = 0; i < columnContents.length; i++) {
          const columnEl = document.createElement('x-layout-column') as LayoutColumnElement;
          columnEl.index = i;
          (columnEl as LayoutColumnElement & { pointerEventsNone: boolean }).pointerEventsNone = true;
          this.appendChild(columnEl);
        }
      } else {
        for (let i = 0; i < columnEls.length; i++) {
          (columnEls[i] as LayoutColumnElement).renderText();
        }
      }
    }

    if (this._editController) {
      let restyledSpans = 0;
      const colEls = this.querySelectorAll('x-layout-column');
      for (let i = 0; i < colEls.length; i++) {
        restyledSpans += (colEls[i] as LayoutColumnElement & { lastRestyledCount?: number }).lastRestyledCount ?? 0;
      }
      this._editController.postRender(needsFullRecreate, restyledSpans);
    }

    this._renderFootnoteAreas();
    if (this._isNoteSessionHost()) {
      (this._editManagerRef ?? this.editManager)?.noteEditSession?.resync();
    }

    // 인터랙션 레이어 계약 — 렌더 후 컬럼 무전력화를 재보장한다. diff 경로는
    // 기존 컬럼을 재사용하므로 생성 시점 승계만으로는 불충분하고(connectedCallback
    // 시점엔 컬럼이 아직 없음), 렌더마다 동기화해야 히트가 레이어로 수렴한다.
    const colElsForPE = this.querySelectorAll('x-layout-column') as NodeListOf<LayoutColumnElement>;
    for (let i = 0; i < colElsForPE.length; i++) {
      (colElsForPE[i] as LayoutColumnElement & { pointerEventsNone: boolean }).pointerEventsNone = true;
    }

    this.dispatchEvent(new CustomEvent('render-complete', {
      detail: renderStats,
      bubbles: true,
      composed: true,
    }));
  }

  private _renderFootnoteAreas(): void {
    const host = this.shadowRoot ?? this;
    for (const old of Array.from(host.querySelectorAll(':scope > div[data-footnote-area]'))) {
      old.remove();
    }
    const model = this._model;
    if (!model) return;
    const glyphAreas = buildFootnoteGlyphAreas(model);
    if (glyphAreas.length === 0) return;

    const fnStyles = model.resolveFootnoteEffectiveStyles();
    const fnEffText = fnStyles.textStyle;
    const defaultFs = fnEffText.fontSize ?? model.effectiveTextStyle.fontSize ?? 4;
    const defaultColor = fnEffText.color ?? '';
    const defaultWeight = fnEffText.fontWeight ?? model.effectiveTextStyle.fontWeight ?? 400;
    const defaultStyle = fnEffText.fontStyle ?? model.effectiveTextStyle.fontStyle ?? '';
    const defaultFamilyName = fnEffText.fontFamily ?? model.effectiveTextStyle.fontFamily ?? '';
    const defaultFamily = defaultFamilyName !== '' ? FontLoader.getInstance().getFontFamily(defaultFamilyName) : '';
    const defaultLetterSpacing = fnEffText.letterSpacing ?? model.effectiveTextStyle.letterSpacing ?? 0;
    const defaultWidthRatio = fnEffText.widthRatio ?? model.effectiveTextStyle.widthRatio ?? 1;

    for (const gArea of glyphAreas) {
      if (gArea.rule !== null) {
        const ruleEl = document.createElement('div');
        ruleEl.dataset.footnoteArea = `rule-${gArea.colLeftMm}`;
        ruleEl.style.position = 'absolute';
        ruleEl.style.left = `${gArea.rule.xMm}mm`;
        ruleEl.style.top = `${gArea.rule.yMm}mm`;
        ruleEl.style.width = `${gArea.rule.widthMm}mm`;
        ruleEl.style.borderTop = `${gArea.rule.weightMm}mm ${gArea.rule.style} ${resolveCssColorName(gArea.rule.colorName)}`;
        ruleEl.style.pointerEvents = 'none';
        host.appendChild(ruleEl);
      }
      for (const gBlock of gArea.blocks) {
        // 표시 전용 블록 — 히트는 엔진 밴드 포함 판정 라우팅이 소유한다(A-4).
        const blkEl = document.createElement('div');
        blkEl.dataset.footnoteArea = String(gArea.colLeftMm);
        blkEl.dataset.footnoteId = gBlock.footnoteId;
        blkEl.style.position = 'absolute';
        blkEl.style.left = '0mm';
        blkEl.style.top = '0mm';
        blkEl.style.width = `${gArea.colWidthMm}mm`;
        blkEl.style.height = `${Math.max(1, gBlock.glyphs.reduce((h, g) => Math.max(h, g.yMm + g.fontSizeMm), 0))}mm`;
        blkEl.style.pointerEvents = 'none';
        for (const glyph of gBlock.glyphs) {
          const ist = glyph.inlineStyle;
          const span = document.createElement('span');
          span.style.position = 'absolute';
          span.style.left = `${glyph.xMm}mm`;
          span.style.top = `${glyph.yMm}mm`;
          const fs = ist?.fontSize ?? defaultFs;
          span.style.fontSize = `${fs}mm`;
          span.style.lineHeight = '1';
          const colName = ist?.color ?? defaultColor;
          span.style.color = resolveCssColorName(colName);
          const familyName = ist?.fontFamily ?? defaultFamilyName;
          const family = familyName !== '' ? FontLoader.getInstance().getFontFamily(familyName) : defaultFamily;
          if (family !== '') span.style.fontFamily = family;
          const weight = ist?.fontWeight ?? defaultWeight;
          if (weight !== 400) span.style.fontWeight = String(weight);
          const fontStyle = ist?.fontStyle ?? defaultStyle;
          if (fontStyle !== '') span.style.fontStyle = fontStyle;
          const letterSpacing = (ist?.letterSpacing ?? defaultLetterSpacing) * fs;
          if (letterSpacing !== 0) {
            span.style.letterSpacing = `${letterSpacing}mm`;
            span.style.marginRight = `-${letterSpacing}mm`;
          }
          const spanInner = ((ist?.widthRatio ?? defaultWidthRatio) !== 1)
            ? (() => {
                const inner = document.createElement('span');
                inner.style.display = 'inline-block';
                inner.style.transformOrigin = 'left center';
                inner.style.transform = `scaleX(${(ist?.widthRatio ?? defaultWidthRatio) * 0.88})`;
                span.appendChild(inner);
                return inner;
              })()
            : span;
          spanInner.textContent = glyph.char;
          blkEl.appendChild(span);
        }
        host.appendChild(blkEl);
      }
    }
  }

  /**
   * 각주 블록 클릭 지점을 표시·본문 오프셋으로 매핑한다.
   *
   * 클라이언트 px는 메인 텍스트 히트테스트(EDITING_TEXT.md §5.0)와 동일 환산
   * (rect, scale, ppm)를 거쳐 프레임 로컬 mm로 축소되고, 엔진 glyph 사각 단일
   * 소스(`getFootnoteBlockHitFromPoint`)로 해석된다. 매핑 실패는 undefined.
   */
  private _resolveNotePointerHit(
    footnoteId: string,
    ev: MouseEvent,
    manager: EditManager | null,
  ): { displayOffset: number; noteOffset: number } | undefined {
    const engine = this._engine;
    if (engine === undefined || manager === null) return undefined;
    const prefix = engine.getFootnotePrefix(footnoteId);
    if (prefix === undefined) return undefined;
    return resolveNoteHitFromClientPoint({
      rect: this.getBoundingClientRect(),
      ppm: resolveTextFramePpm(this),
      scale: manager.scale || 1,
      clientX: ev.clientX,
      clientY: ev.clientY,
      footnoteId,
      prefix,
      chainDisplayBase: manager.getFootnoteChainDisplayBase(footnoteId, this),
      channel: "text",
      textEngine: engine,
    });
  }

  /**
   * 이 프레임이 현재 노트 편집 세션의 커밋 DOM 호스트인지 — 재호스트 시세션은
   * 매니저 단일 소유이므로 요소가 소유하지 않는다. 렌더 파이프라인이 이 판정으로
   * 세션 기하 동기를 위임한다.
   */
  private _isNoteSessionHost(): boolean {
    const session = (this._editManagerRef ?? this.editManager)?.noteEditSession;
    return session !== null && session !== undefined && session.hostFrame === this;
  }

  // ─── 각주 밴드 포인터 라우팅 (A-4 — 진입 라우팅 계약) ───────────────

  private _bandRoutingAttached = false;
  /** 실 mousedown 라우팅이 소유한 press 표식 — 실제 브라우저에서 preventDefault가
   * click 생성 자체를 억제하므로(§5.0 실측), click 경로는 합성 이벤트 환경(jsdom)과
   * click이 억제되지 않는 브라우저의 중복 소유 방지용이다. */
  private _bandPressRouted = false;

  private _attachNoteBandRouting(): void {
    if (this._bandRoutingAttached) return;
    this._bandRoutingAttached = true;
    // 캡처 단계 — 세션 입력 요소·레이어·컨트롤러·LSC의 소유 판정보다 먼저
    // 표면을 결정한다. 밴드 밖 좌표는 소비하지 않는다 — 본문 표면의 기존
    // 소유 규율(LSC 진입·컨트롤러 커서)이 그대로 흘러야 한다(변경 0).
    // shadowRoot 대상 — 블록·세션 DOM이 shadow 트리에 속하므로 jsdom의
    // shadow 경로 전파에서도 capture 리스너가 확정히 도달한다(host capture는
    // jsdom이 shadow 트리 경로를 재구성하지 않아 놓친다).
    const root = this.shadowRoot ?? this;
    root.addEventListener('mousedown', this._routeNoteBandPointer as EventListener, true);
    root.addEventListener('click', this._routeNoteBandClick as EventListener, true);
    root.addEventListener('dblclick', this._routeNoteBandDblclick as EventListener, true);
  }

  /** 밴드 포함 판정(엔진 기하 단일 소스). 세션 입력 요소 클릭은 표면 내부 이벤트로 둔다. */
  private _noteBandRouteFromEvent(ev: MouseEvent): FootnoteBandRoute | undefined {
    if (ev.target instanceof HTMLElement && ev.target.dataset.footnoteEdit !== undefined) {
      return undefined;
    }
    const manager = this._editManagerRef ?? this.editManager;
    if (manager === null) return undefined;
    return resolveNoteBandFromEvent(this, ev, manager.scale || 1);
  }

  private _dispatchNoteBandFallback(
    footnoteId: string,
    hit: { displayOffset: number; noteOffset: number } | undefined,
  ): void {
    this.dispatchEvent(
      new CustomEvent('footnote-click', {
        bubbles: true,
        composed: true,
        detail: {
          footnoteId,
          ...(hit !== undefined && { displayOffset: hit.displayOffset, noteOffset: hit.noteOffset }),
        },
      }),
    );
  }

  private _routeNoteBandPointer = (ev: MouseEvent): void => {
    this._bandPressRouted = false;
    const route = this._noteBandRouteFromEvent(ev);
    if (route === undefined) return;
    ev.preventDefault();
    ev.stopPropagation();
    this._bandPressRouted = true;
    const manager = this._editManagerRef ?? this.editManager;
    if (manager === null) return;
    const hit = this._resolveNotePointerHit(route.footnoteId, ev, manager);
    if (!manager.textEditMode) {
      // 비-편집 모드 폴백(G4) — 레이어의 mousedown preventDefault가 click 생성을
      // 억제하므로(§5.0 실측 선례) 폴백 발행은 mousedown에서 수행한다.
      this._dispatchNoteBandFallback(route.footnoteId, hit);
      return;
    }
    // 포함 판정으로 표면 결정(라우팅 전용) — 오프셋 해석은 기존 최근접 구현을
    // 재사용한다. 밴드 밖 본문 클릭의 오분류(B6)는 포함 판정이 봉쇄한다.
    if (hit === undefined) return;
    const prevSelection = manager.focusedNote?.footnoteId === route.footnoteId ? manager.focusedNote.selection : null;
    manager.focusNote(route.footnoteId, hit.noteOffset, this);
    manager.noteEditSession?.beginNoteDrag(ev.shiftKey, prevSelection);
  };

  /**
   * 각주 밴드 dblclick 흡수 — 각주 단어/문단 선택은 클릭 카운터(click 경로)가
   * 소유하므로, 본문 `_onDoubleClick`(인터랙션 레이어)으로 새어 들어가 본문 텍스트에
   * 단어 선택이 일어나는 결함을 막는다. 밴드 밖 좌표는 흡수하지 않는다.
   */
  private _routeNoteBandDblclick = (ev: MouseEvent): void => {
    const route = this._noteBandRouteFromEvent(ev);
    if (route === undefined) return;
    ev.preventDefault();
    ev.stopPropagation();
  };

  private _routeNoteBandClick = (ev: MouseEvent): void => {
    const route = this._noteBandRouteFromEvent(ev);
    if (route === undefined) return;
    ev.stopPropagation();
    const manager = this._editManagerRef ?? this.editManager;
    if (manager === null) return;
    const hit = this._resolveNotePointerHit(route.footnoteId, ev, manager);
    if (manager.textEditMode) {
      // jsdom 합성 시퀀스는 click만 제공한다 — 진입은 click에서도 성립한다.
      if (hit === undefined) return;
      if (!manager.focusedNote || manager.focusedNote.footnoteId !== route.footnoteId) {
        manager.focusNote(route.footnoteId, hit.noteOffset, this);
      }
      // 클릭 카운터(단어/문단 선택)는 mousedown 있으/무 관 없이 모든 routed click에서
      // 실행되어야 한다 — 실브라우저 dblclick/tripleclick은 mousedown+click이
      // 2~3회 반복이므로, _bandPressRouted가 handleNoteClick을 스킵하면
      // 클릭 카운터가 무영향 상태로 남는다(더블클릭 선택 미작동 결함).
      // 좌표를 전달한다 — 위치 무관 시간 창만 보던 카운터는 커서 조정을 위한
      // 재클릭(다른 위치, 창 내)을 더블클릭으로 오인해 무공백 한글 문단 전체
      // 선택·캐럿 문단 끝 점프를 만들었다(사용자 보고 — 실측 재현).
      manager.noteEditSession?.handleNoteClick(ev.clientX, ev.clientY);
      return;
    }
    // mousedown(`_routeNoteBandPointer`)이 이미 폴백을 발행했으면 click에서 중복 발행 금지.
    if (this._bandPressRouted) {
      this._bandPressRouted = false;
      return;
    }
    this._dispatchNoteBandFallback(route.footnoteId, hit);
  };

  private _renderCanvas(): void {
    const existing = this.querySelector('x-layout-canvas') as LayoutCanvasElement | null;
    const canvasEl = existing ?? document.createElement('x-layout-canvas') as LayoutCanvasElement;
    if (!existing) {
      this.replaceChildren();
      this.appendChild(canvasEl);
    } else {
      const colEls = this.querySelectorAll('x-layout-column');
      for (let i = 0; i < colEls.length; i++) {
        colEls[i].remove();
      }
    }
    canvasEl.engine = this._model ?? null;
    canvasEl.drawMode = this._drawMode;
    canvasEl.pointerEvents = 'none';
    canvasEl.paint();
    if (this._editController) {
      this._editController.postRender(false, 0);
    }
  }

  /**
   * 히트 레이어 DOM을 동기화한다 (EDITING_TEXT.md §5.0).
   *
   * 레이어는 렌더 모드와 무관하게 **상시 존재한다** — dom↔canvas 전환
   * (render()의 light DOM 교체)이 이벤트 표면을 건드리지 않는 것이 조용한
   * 전환 계약(§5)의 핵심이므로, 렌더가 아닌 이 메서드가 소유한다.
   * 컨트롤러가 레이어에 부착한 리스너 보존을 위해 기존 요소를 재사용하고,
   * 없을 때만 생성한다.
   *
   * @returns void
   * @throws 없음
   */
  private _updateInteractionLayer(): void {
    if (!this._hitLayer) {
      const layer = document.createElement('div');
      // inset을 1px 확장한다 — 문단 rect 경계선(라인 top 경계·0높이 span의 y)에
      // 정확히 걸린 클릭에서 document-level 히트가 layer를 건너뛰고 textFrame
      // 호스트로 샌다 (실측: shadowRoot.elementFromPoint는 LAYER, document
      // elementsFromPoint는 X-LAYOUT-TEXT-FRAME — 경계 좌표에서만 재현).
      // 컨트롤러 진입 자체가 실패해 포커스가 설정되지 않는다 (실측: dy=0 실패,
      // dy=+0.5 정상). 확장은 표시 요소가 아니라 투명 히트 표면이라 시각 영향 없다.
      layer.style.cssText = [
        'position: absolute',
        'inset: -1px',
        'pointer-events: auto',
        'background: transparent',
        `z-index: ${Z_INDEX_TEXTAREA}`,
        'cursor: inherit',
      ].join(';');
      layer.setAttribute('aria-hidden', 'true');
      layer.setAttribute('data-interaction-layer', '');
      // 조용한 전환 계약(EDITING_TEXT.md §5.0): mousedown의 네이티브
      // 기본 동작(focus 이동·텍스트 선택 시작)을 원천 차단한다 — 편집 세션의
      // focus는 컨트롤러 focus()(textarea)만이 소유하며, 컨트롤러 부재 상태
      // (미포커스 진입 첫 mousedown)에서도 이 차단이 유지되어야 결함 D의
      // 경쟁이 소멸한다. stopPropagation은 호출하지 않는다 — LSC capture·
      // 프레임 선택 등 기존 소유 규율이 그대로 흘러야 한다.
      layer.addEventListener('mousedown', (event) => event.preventDefault());
      this._shadowRoot.appendChild(layer);
      this._hitLayer = layer;
    }
    // 캔버스 무전력화 — 기존 요소와 이후 렌더가 생성하는 요소 모두 커버하기
    // 위해 속성을 보존하고 _renderCanvas가 신규 생성 시 이 값을 적용한다.
    const canvasEl = this.querySelector('x-layout-canvas') as LayoutCanvasElement | null;
    if (canvasEl) canvasEl.pointerEvents = 'none';
    // 컬럼 무전력화 — pointer-events는 상속되지 않아 column shadow 내부의
    // line/part/span까지 무전력화해야 히트가 레이어로 수렴한다 (실측: span 히트).
    const colEls = this.querySelectorAll('x-layout-column') as NodeListOf<LayoutColumnElement>;
    for (let i = 0; i < colEls.length; i++) {
      (colEls[i] as LayoutColumnElement & { pointerEventsNone: boolean }).pointerEventsNone = true;
    }
  }

  /**
   * 텍스트 인터랙션 레이어 — 레이어는 항상 활성이므로 항상 true.
   *
   * @returns 항상 true
   */
  get interactionLayer(): boolean {
    return true;
  }

  /**
   * 히트 레이어 DOM 요소를 반환한다 — 컨트롤러가 이벤트 등록 대상을
   * 결정할 때 소비한다. 렌더 교체 시점에는 생성 전일 수 있다(null).
   *
   * @returns 히트 레이어 또는 null
   */
  get interactionLayerElement(): HTMLDivElement | null {
    return this._hitLayer;
  }

  /**
   * 텍스트 인터랙션 레이어 세터 — 레이어는 항상 활성(소거됨).
   *
   * 구 비교용 토글이던 세터는 호환성 보존을 위해 no-op으로 남긴다 —
   * 레이어는 완전 대체 목적으로 개발됐고 토글은 dom/canvas 패리티 비교용
   * 과도 장치였다(2026-09-16 소거, 호스트 사용례 전수 0건). 외부에서
   * false를 대입해도 레이어는 유지된다 — 히트 표면 단일화가 계약이다.
   *
   * @param value - 무시된다
   * @returns void
   * @throws 없음
   */
  set interactionLayer(value: boolean) {
    void value;
  }

  /**
   * 성능 최적화: 전체 재생성이 필요한지 판별한다.
   *
   * 라인 수와 오버플로우가 동일하면 diff 경로로 진입하여
   * `_skipSpanStyleIfUnchanged`가 모든 span을 스킵하도록 한다. 프레임 이동 시
   * Skeleton 레이아웃 캐시가 히트하면 `columnContents`가 동일 → 라인 수/오버플로우
   * 불변 → diff 렌더링으로 매 프레임 `replaceChildren()` + 전체 span 재생성을 회피.
   *
   * 라인 수가 변해도 diff 경로를 사용한다 — line div 생성/제거와 span 재사용
   * (`data-source-offset` 키)이 라인 인덱스와 무관하게 동작하므로 재래핑
   * (fontSize 변경, 문단 폭 변경)에서 겹치는 span을 그대로 재사용한다.
   *
   * 단, 아래 두 경우는 항상 전체 재생성이 필요하다:
   * - `lineCountBefore === -1` (초기 렌더 또는 `resetIncrementalState()` 직후):
   *   이전 상태가 없으므로 diff 비교가 불가능하다.
   * - overflow 변화: 오버플로우 라인은 part/span DOM을 생략(display:none)하므로
   *   visible↔overflow 전환 시 stale span 정리를 전체 재생성이 담당한다.
   *
   * @param lineCountBefore - 이전 렌더의 총 라인 수. `-1`이면 초기 상태.
   * @param overflowBefore - 이전 렌더의 오버플로우 문자 수.
   * @param overflowAfter - 현재 렌더의 오버플로우 문자 수.
   * @returns `true`이면 전체 재생성(`replaceChildren()`), `false`이면 diff 렌더링.
   */
  private _perfShouldFullRecreate(
    lineCountBefore: number,
    overflowBefore: number,
    overflowAfter: number,
  ): boolean {
    return lineCountBefore === -1
      || overflowBefore !== overflowAfter;
  }

  /**
   * `render()` 완료 시 `render-complete` 이벤트의 페이로드를 계산한다.
   *
   * `columnContents`를 순회하며 각 라인의 누적 높이(mm)와 컬럼 높이
   * (`inheritStyle.parentHeight`, mm)를 비교해 오버플로우 라인을 식별한다.
   * `LayoutColumnElement.renderText()`의 `display: none` 처리 로직과 동일한
   * 기준을 사용하되 DOM에 의존하지 않고 모델 데이터만으로 동작한다.
   * 라인 높이는 문단 기본 fontSize 기준으로 고정이다.
   *
   * @returns `RenderCompleteEventDetail` 페이로드 객체
   */
  private _computeRenderStats(): RenderCompleteEventDetail {
    const model = this._model;
    if (!model) {
      return {
        type: 'text-frame',
        id: this.id,
        placed: { chars: 0, lines: 0 },
        overflow: { hasOverflow: false, chars: 0, lines: 0 },
        columnCount: 0,
      };
    }

    const columnContents = model.columnContents;
    const columnCount = columnContents.length;
    const parentHeight = this.absHeight;
    const baseLineHeight = model.baseLineHeight;
    const lastColumnIdx = columnCount - 1;

    const effectiveColumnHeight = parentHeight + (baseLineHeight - model.fontSize);

    let placedLines = 0;
    let overflowLines = 0;
    const overflowChars = model.overflow;
    const placedChars = model.visibleChars;

    for (let c = 0; c < columnCount; c++) {
      const lines = columnContents[c] || [];
      let accumulatedHeightMm = 0;
      let hasOverflowed = false;

      for (let i = 0; i < lines.length; i++) {
        const lineH = lines[i]?.lineHeight ?? baseLineHeight;
        const isOverflowLine = hasOverflowed
          || (effectiveColumnHeight > 0 && accumulatedHeightMm + lineH > effectiveColumnHeight + 1e-6);

        if (isOverflowLine) {
          hasOverflowed = true;
          if (c === lastColumnIdx) {
            overflowLines++;
          }
        } else {
          accumulatedHeightMm += lineH;
          placedLines++;
        }
      }
    }

    return {
      type: 'text-frame',
      id: this.id,
      placed: { chars: placedChars, lines: placedLines },
      overflow: {
        hasOverflow: overflowChars > 0 || overflowLines > 0,
        chars: overflowChars,
        lines: overflowLines,
      },
      columnCount,
    };
  }

  set data(data: TextFrameData) {
    if (!data.id) data = { ...data, id: genUUID() };
    if (data.id !== undefined) this.id = data.id;
    if (data.column !== undefined) this._column = data.column;
    if (data.gap !== undefined) this._gap = data.gap;
    if (data.textStyle !== undefined) this._textStyle = data.textStyle;
    if (data.paragraphStyle !== undefined) this._paragraphStyle = data.paragraphStyle;
    this._styleName = data.styleName;
    this._paragraphs = data.paragraphs;
    if (data.zIndex !== undefined) this._zIndex = data.zIndex;
    if (data.textWrapMode !== undefined) this._textWrapMode = data.textWrapMode;
    this._columnRule = normalizeColumnRule(data.columnRule);

    this._sourceContent = data.content ?? '';
    let editingPath = false;
    if (this._model && data.content !== undefined) {
      const manager = this._editManagerRef ?? this.editManager;
      const isEditingThis = manager?.focusedTextFrame === this;
      const controller = this._editController;
      if (isEditingThis && controller) {
        const applied = controller.applyExternalContent(data.content);
        if (!applied) {
          // IME 조합 중 — applyExternalContent가 content를 적용하지 못했다.
          // model에 직접 반영하여 content가 손실되지 않도록 한다.
          this._model.textContent = data.content;
        }
        editingPath = true;
        this._model.paragraphs = data.paragraphs;
        if (data.paragraphStyle !== undefined) {
          this._model.paragraphStyle = data.paragraphStyle;
        } else if (this._model.effectiveParagraphStyle.listStyle !== undefined) {
          this._model.paragraphStyle = {};
        }
      } else if (!isEditingThis && !this._model.isThreadtextFrame) {
        this._model.textContent = data.content;
        this._model.paragraphs = data.paragraphs;
      } else if (!isEditingThis && this._model.isThreadtextFrame) {
        // 스레드 프레임 — 비어 있지 않은 data 주입은 새 story로 전달한다
        // (프레임 = story 전체 소유 계약). '' 주입은 기존 계약대로 no-op —
        // 엔진 data 세터의 빈 주입 story 보존 가드와 정합.
        this._injectThreadStory(data.content);
      }
    }

    this._perfStructureChanged = true;
    if (!editingPath) {
      const parentFrame = this.parentElement;
      const rebuilding = parentFrame && (parentFrame as unknown as { _rebuildingChildren?: boolean })._rebuildingChildren;
      if (!rebuilding) {
        this.layout();
        this.scheduleRender();
      }
    } else {
      this.scheduleRender();
    }
  }

  /**
   * 엔진 우선: engine.extractData를 반환한다.
   * 엔진이 없으면 _rawData()로 폴백한다.
   */
  get data() {
    if (this._model) return this._model.extractData;
    return this._rawData();
  }

  /**
   * DOM 프로퍼티에서 직접 데이터를 조립한다.
   * 엔진에 의존하지 않는다. _layoutStructure()에서 자식 데이터를 수집할 때 사용한다.
   */
  _rawData(): TextFrameData {
    const paragraphs = this._model?.paragraphs ?? this._paragraphs;
    return {
      id: this.id,
      column: this._column,
      content: this.content,
      ...(paragraphs !== undefined && { paragraphs }),
      gap: this._gap,
      ...(this._columnRule !== undefined && { columnRule: this._columnRule }),
      ...(this._styleName !== undefined && { styleName: this._styleName }),
      paragraphStyle: this._paragraphStyle,
      textStyle: this._textStyle,
      zIndex: this._zIndex,
      textWrapMode: this._textWrapMode,
      type: this.type,
    };
  }

  /**
   * 단락의 텍스트 콘텐츠를 반환한다.
   *
   * 렌더링된 실제 텍스트를 기준으로 한다. `TextEditController`로 편집 중인 경우
   * `model.textContent`를, model이 아직 생성되지 않은 초기 상태에서는
   * 세터로 전달된 원본 콘텐츠(`_sourceContent`)를 반환한다.
   *
   * @returns 렌더링된 텍스트 콘텐츠. `string` 또는 인라인 런 배열.
   */
  get content(): string | (string | TextInlineData)[] {
    return this._model?.textContent ?? this._sourceContent;
  }

  /**
   * 단락의 텍스트 콘텐츠를 설정한다.
   *
   * `data` setter의 `content` 갱신 경로를 캡슐화한다. 다음 상태를
   * 동시에 동기화한 뒤 재렌더링까지 한 번에 수행한다.
   *
   * 1. `_sourceContent` — model이 없는 초기 상태에서 `data` getter가
   *    반환할 폴백 콘텐츠.
   * 2. `model.textContent` — model이 이미 존재하는 경우 `layout()`의
   *    `_layoutStructure()`가 `_model.textContent ?? _sourceContent`를
   *    평가하므로, 새 텍스트를 model에도 직접 반영해야 기존 텍스트가
   *    우선되는 규칙을 덮어쓸 수 있다. `string`인 경우에만 갱신한다.
   * 3. `markStructureChangedAndRender()` — 구조 변경 플래그 설정 후
   *    `render()` 호출.
   *
   * `data` setter는 내부 필드를 직접 갱신한 뒤 자체 `layout()`을
   * 호출하므로 이 setter를 거치지 않는다 (중복 렌더링 방지).
   *
   * 스레딩 프레임(engine-fed, `_isThreadtextFrame`)에서는 콘텐츠가 스레드
   * story에서 feed-forward되므로 외부 주입을 무시한다 — story 단일 소스
   * 계약을 유지한다.
   *
   * @param value - 새 텍스트 콘텐츠. `string` 또는 인라인 런 배열.
   *
   * @example
   * ```ts
   * // 외부 컨트롤러(PlaceGun, AI fit 등)에서 텍스트 주입
   * textFrame.content = '새 본문 텍스트';
   * ```
   */
  set content(value: string | (string | TextInlineData)[]) {
    this._sourceContent = value;
    const model = this._model;
    if (model && !model.isThreadtextFrame) {
      model.textContent = value;
    } else if (model?.isThreadtextFrame && value !== '' && model.textContent !== value) {
      this._injectThreadStory(value);
    }
    this.markStructureChangedAndRender();
  }

  /**
   * 스레드 프레임에 비어 있지 않은 콘텐츠를 story 주입으로 전달한다.
   *
   * 프레임의 textContent는 story 전체를 소유한다 (_layoutOneThread step-1
   * 참조 주입 계약). 어떤 프레임에 주입했든 value가 곧 새 story이므로,
   * textContent를 갱신한 뒤 requestThreadRelayout으로 스레드 체인
   * 재배치(writeback → feed-forward → DOM 동기화)를 예약한다 — 타이핑
   * 전파 경로와 동일 파이프라인.
   *
   * @param value - 새 story 콘텐츠. 호출부에서 `''` no-op 가드 선행 요구.
   * @throws 없음
   *
   * @example
   * ```ts
   * // tail 프레임에 story 주입 → head부터 전체 재배치
   * tailTextFrame.content = '새 기사 본문';
   * ```
   */
  private _injectThreadStory(value: string | (string | TextInlineData)[]): void {
    const model = this._model;
    if (!model || model.textContent === value) return;
    model.textContent = value;
    const pageEl = this._findPageElement();
    if (pageEl) pageEl.requestThreadRelayout(this.id);
  }

  get columnEl(): LayoutColumnElement[] {
    return Array.from(this.querySelectorAll('x-layout-column')) as LayoutColumnElement[];
  }

  /**
   * 단락의 모든 단(column)을 순회하며, 텍스트가 실제로 끝나는 단 인덱스와
   * 그 단의 보이는 라인 수를 반환한다.
   *
   * 각 단의 `visibleLineCount`는 `TextLayoutEngine`이 이 단락 자체의
   * `textStyle.fontSize`와 `paragraphStyle.lineGap`을 곱해 계산한
   * `lineHeight`(mm)로 렌더링한 line div 중 `display: none`이 아닌 것의 수이다.
   * 따라서 document 기본 스타일이 아닌 단락 자체 스타일 기반의 가시 라인 수이다.
   *
   * 이 메서드는 단락의 컬럼 요소(`LayoutColumnElement.visibleLineCount`)를
   * 통해서만 가시 라인 수를 가져오므로, 외부 코드가 컬럼의 shadow DOM 내부
   * 구조(line div, span 등)를 직접 순회할 필요를 제거한다.
   *
   * @returns `{ columnIndex, visibleLineCount }` — 보이는 라인이 있는 가장 마지막
   *   단의 0-base 인덱스와 그 단의 보이는 라인 수. 단이 없거나 보이는 라인이
   *   하나도 없으면 `null`.
   * @example
   * const last = textFrame.getVisibleLineCount();
   * if (last) {
   *   console.log(`텍스트 끝: ${last.columnIndex + 1}번 단, ${last.visibleLineCount}줄`);
   * }
   */
  getVisibleLineCount(): { columnIndex: number; visibleLineCount: number } | null {
    const columns = this.columnEl;
    if (columns.length === 0) return null;

    let result: { columnIndex: number; visibleLineCount: number } | null = null;
    for (let c = 0; c < columns.length; c++) {
      const column = columns[c];
      if (!column) continue;
      const visible = column.visibleLineCount;
      if (visible > 0) {
        result = { columnIndex: c, visibleLineCount: visible };
      }
    }
    return result;
  }

  get parentElement() {
    return super.parentElement as LayoutFrameElement;
  }

  get parentModel() {
    return this.parentElement?.model;
  }

  get model() {
    return this._model;
  }

  /**
   * 입력된 텍스트의 총 문자 수.
   *
   * 엔진의 `totalChars` getter를 전달한다. `\n`은 포함되지 않는다.
   *
   * @returns 총 문자 수. 엔진이 없으면 0.
   */
  get totalChars(): number {
    return this._model?.totalChars ?? 0;
  }

  /**
   * 컬럼 영역 내에 실제로 보이는(visible) 문자 수.
   *
   * 엔진의 `visibleChars` getter를 전달한다. 오버플로우로 숨겨진 라인의 문자는 제외된다.
   *
   * @returns visible 문자 수. 엔진이 없으면 0.
   */
  get visibleChars(): number {
    return this._model?.visibleChars ?? 0;
  }

  /**
   * 오버플로우된 문자 수.
   *
   * 엔진의 `overflow` getter를 전달한다.
   *
   * @returns 오버플로우 문자 수. 엔진이 없으면 0.
   */
  get overflow(): number {
    return this._model?.overflow ?? 0;
  }

  /**
   * 오버플로우 발생 여부.
   *
   * 엔진의 `hasOverflow` getter를 전달한다.
   *
   * @returns 오버플로우가 발생했으면 `true`. 엔진이 없으면 `false`.
   */
  get hasOverflow(): boolean {
    return this._model?.hasOverflow ?? false;
  }

  set inheritStyle(style: InheritStyle | undefined) {
    this._inheritStyle = style;
    const parentFrame = this.parentElement;
    const rebuilding = parentFrame && (parentFrame as unknown as { _rebuildingChildren?: boolean })._rebuildingChildren;
    if (!rebuilding) {
      this.layout();
    }
    this._perfStructureChanged = true;
  }

  get inheritStyle() {
    return this._inheritStyle;
  }

  /**
   * 단락의 글자 스타일을 설정한다.
   * 스타일이 변경되면 단락의 구조 재계산과 텍스트 재렌더링을 수행한다.
   *
   * @param value - 새로운 TextStyle 객체. 기존 값과 같으면 아무 작업도 수행하지 않는다.
   */
  set textStyle(value: TextStyle) {
    if (this._textStyle === value) return;
    this._textStyle = value;
    this.layout();
    this._perfStructureChanged = true;
    this.scheduleRender();
  }

  private _paragraphs: import("@/types").ParagraphBlockStyle[] | undefined = undefined;

  get paragraphs(): import("@/types").ParagraphBlockStyle[] | undefined {
    return this._model?.paragraphs ?? this._paragraphs;
  }

  set paragraphs(value: import("@/types").ParagraphBlockStyle[] | undefined) {
    if (this._paragraphs === value) return;
    this._paragraphs = value;
    if (this._model) this._model.paragraphs = value;
    this.layout();
    this._perfStructureChanged = true;
    this.scheduleRender();
  }

  /** 편집 컨트롤러가 model.paragraphs를 직접 동기화한 뒤 DOM 미러만 갱신할 때 사용 (즉시 layout 생략). */
  syncParagraphsFromModel(value: import("@/types").ParagraphBlockStyle[] | undefined): void {
    this._paragraphs = value;
  }

  get textStyle(): TextStyle {
    return this._textStyle;
  }

  /**
   * 단락의 문단 스타일을 설정한다.
   * 스타일이 변경되면 단락의 구조 재계산과 텍스트 재렌더링을 수행한다.
   *
   * `textAlign`은 래핑(line breaking)에 영향을 주지 않아 라인 수가 불변이다.
   * 그 외 필드(lineGap 등)는 라인 수가 변할 수 있다. 라인 수가 불변인 변경은
   * 렌더 형태 보존을 예약(`preserveRenderShapeAcrossReset`)하여 data setter의
   * 센티널 리셋이 DOM diff 경로를 차단하지 않도록 한다 — 보존 예약이 있어도
   * 라인 수가 실제로 바뀌면 `_perfShouldFullRecreate()`가 전체 재생성한다.
   *
   * @param value - 새로운 ParagraphStyle 객체. 기존 값과 같으면 아무 작업도 수행하지 않는다.
   */
  set paragraphStyle(value: ParagraphStyle) {
    if (this._paragraphStyle === value) return;
    const textAlignOnly = this._model !== undefined
      && value !== undefined
      && Object.keys(value).every(k => k === 'textAlign');
    this._paragraphStyle = value;
    if (textAlignOnly && this._model) {
      this._model.preserveRenderShapeAcrossReset();
    }
    this.layout();
    this._perfStructureChanged = true;
    this.scheduleRender();
  }

  get paragraphStyle(): ParagraphStyle {
    return this._paragraphStyle;
  }

  /**
   * 적용된 명명 스타일 참조를 기록/소거한다 (T2 — 값 복사 금지).
   *
   * `undefined`(또는 `null`)로 설정하면 참조를 소거한다(`[스타일없음]`).
   * 변경 시 구조 재계산과 재렌더링을 수행한다 — 해석은 엔진 fold(단일 소스)에서
   * 이루어지므로 여기서는 참조 값만 보존한다.
   *
   * @param value - 스타일 이름 또는 `undefined`(소거)
   */
  set styleName(value: string | undefined) {
    if (this._styleName === value) return;
    this._styleName = value;
    this.layout();
    this._perfStructureChanged = true;
    this.scheduleRender();
  }

  get styleName(): string | undefined {
    return this._styleName;
  }

  /**
   * 단락의 하위 컬럼 그리드 정의를 설정한다.
   * `number`는 동일 너비 컬럼 수, `number[]`는 컬럼별 명시적 너비 배열이다.
   * 값이 변경되면 단락의 구조 재계산과 텍스트 재렌더링을 수행한다.
   *
   * @param value - 새로운 컬럼 정의. `undefined`로 설정하면 부모의 컬럼 설정을 상속받는다.
   *
   * @example
   * // 3개 동일 너비 컬럼
   * textFrame.column = 3;
   *
   * @example
   * // 컬럼별 명시적 너비 (mm)
   * textFrame.column = [30, 40, 30];
   */
  set column(value: number | number[] | undefined) {
    if (valueEqual(this._column, value)) return;
    this._column = value;
    this.layout();
    this._perfStructureChanged = true;
    this.scheduleRender();
  }

  /**
   * 단락의 하위 컬럼 그리드 정의를 반환한다.
   * `undefined`이면 부모의 컬럼 설정을 상속받는다.
   *
   * @returns 컬럼 정의. `number`는 동일 너비 컬럼 수, `number[]`는 명시적 너비 배열.
   */
  get column(): number | number[] | undefined {
    return this._column;
  }

  /**
   * 단락의 하위 컬럼 간격을 설정한다.
   * `number`는 균일 간격, `number[]`는 컬럼 사이별 명시적 간격 배열이다.
   * 값이 변경되면 단락의 구조 재계산과 텍스트 재렌더링을 수행한다.
   *
   * @param value - 새로운 간격. `undefined`로 설정하면 부모의 간격 설정을 상속받는다.
   *
   * @example
   * // 모든 컬럼 사이에 3mm 간격
   * textFrame.gap = 3;
   *
   * @example
   * // 컬럼 사이별 명시적 간격 (mm)
   * textFrame.gap = [2, 4, 2];
   */
  set gap(value: number | number[] | undefined) {
    if (valueEqual(this._gap, value)) return;
    this._gap = value;
    this.layout();
    this._perfStructureChanged = true;
    this.scheduleRender();
  }

  /**
   * 단락의 하위 컬럼 간격을 반환한다.
   * `undefined`이면 부모의 간격 설정을 상속받는다.
   *
   * @returns 컬럼 간격. `number`는 균일 간격, `number[]`는 명시적 간격 배열.
   */
  get gap(): number | number[] | undefined {
    return this._gap;
  }

  get relLeft() {
    return this._inheritStyle?.paddingLeft || 0;
  }

  get relTop() {
    if (!this._inheritStyle || !this.parentModel) return 0;
    return this._inheritStyle.paddingTop || 0;
  }

  get absLeft(): number {
    return this.parentElement.absLeft + this.relLeft;
  }

  get absTop(): number {
    return this.parentElement.absTop + this.relTop;
  }

  get absWidth() {
    if (!this._inheritStyle) return 0;
    return this._inheritStyle.parentWidth;
  }

  get absHeight() {
    if (!this._inheritStyle) return 0;
    return this._inheritStyle.parentHeight;
  }

  get type() { return 'text-frame' as const; }

  get zIndex() { return this._zIndex; }

  /**
   * 다른 textFrame가 이 textFrame를 감싼 프레임를 텍스트 회피 대상으로 취급할지 제어한다.
   *
   * `'none'`으로 변경하면 다른 textFrame가 이 프레임와 겹쳐도 텍스트를 회피하지 않는다.
   * 변경 시 영향받는 형제 textFrame들을 재렌더링하도록 부모 frame에 요청한다.
   *
   * @param value - 오버랩 모드 (`'frame'` | `'none'`)
   */
  set textWrapMode(value: TextFrameWrapMode) {
    if (this._textWrapMode === value) return;
    this._textWrapMode = value;
    this.markStructureChangedAndRender();
    this.parentElement?.requestRerenderAffectedTextFrames();
  }

  get textWrapMode(): TextFrameWrapMode {
    return this._textWrapMode;
  }

  set columnRule(value: TextFrameColumnRule | undefined) {
    const normalized = normalizeColumnRule(value);
    if (columnRulesEqual(this._columnRule, normalized)) return;
    this._columnRule = normalized;
    this.layout();
    this.scheduleRender();
  }

  get columnRule(): TextFrameColumnRule | undefined {
    return this._columnRule;
  }

  /**
   * 렌더 모드를 전환한다 — 변경 시 구조 재생성 플래그를 세우고 재렌더한다.
   * 렌더 모드가 편집 표면을 함께 결정한다 — `'canvas'`면 편집도 canvas
   * (포커스 문단 포함), `'dom'`이면 편집도 DOM span 트리다.
   *
   * @param value - `'dom'` | `'canvas'`
   */
  set renderMode(value: 'dom' | 'canvas') {
    if (this._renderMode === value) return;
    this._renderMode = value;
    this.markStructureChangedAndRender();
  }

  /** 렌더 모드 — 편집 표면을 함께 결정한다 (기본 'canvas'). */
  get renderMode(): 'dom' | 'canvas' {
    return this._renderMode;
  }

  /**
   * canvas 내부 텍스트 드로잉 방식 전환 — `x-layout-canvas.drawMode` 위임.
   * `'fillText'`(기본)는 브라우저 래스터라이저, `'glyph'`은 opentype.js 글리프
   * 경로(Path2D)로 그린다 — 배치와 래스터화가 동일 폰트 소스에서 수렴해
   * 인쇄 패리티에 유리하다 (TEXT_ENGINE.md §28.2 (구 TEXT_ENGINE.md §28.2 (구 TEXT_ENGINE.md §28.2 (구 CANVAS_RENDERING.md §4.1) B안))).
   * canvas 모드가 아닌 문단(renderMode='dom'/편집 포커스)에는 무효이며, 값은
   * 보존되어 canvas 복귀 시 적용된다.
   */
  set drawMode(value: 'fillText' | 'glyph') {
    const canvasEl = this.querySelector('x-layout-canvas') as LayoutCanvasElement | null;
    if (canvasEl) canvasEl.drawMode = value;
    this._drawMode = value;
  }

  get drawMode(): 'fillText' | 'glyph' {
    return this._drawMode;
  }

  /**
   * 구조 변경 플래그를 설정하고 `scheduleRender()`를 호출한다.
   * 외부 컨트롤러가 단락의 재렌더링을 트리거할 때 사용한다.
   */
  markStructureChangedAndRender(): void {
    this._perfStructureChanged = true;
    this.scheduleRender();
  }

  /**
   * 구조 변경 플래그를 설정하고 즉시 `render()`를 실행한다.
   * rAF 콜백 내에서 드래그/리사이즈 중 영향받는 단락을 갱신할 때 사용 —
   * `scheduleRender()`의 microtask 지연 없이 rAF 콜백 내에서 렌더링을 완료한다.
   */
  markStructureChangedAndFlushRender(): void {
    this._perfStructureChanged = true;
    this.flushRender();
  }

  /**
   * 스레딩 프레임 동기화 — 문서 스레드 배치가 완료된 엔진 트리 PE를
   * 이 문단의 model로 이관한다.
   *
   * DOM 초기 reconcile이 스레드 패스보다 먼저 DOM model을 만들면
   * 엔진 트리 PE(스레드 배치 소유)와 DOM model이 서로 다른 인스턴스가
   * 된다. 이 상태로는 DOM 렌더가 스레드 결과(빈 후속 프레임)를 표시하지
   * 못한다. `LayoutPageElement.layout()`이 엔진 배치 직후 호출한다.
   *
   * @param enginePe - 엔진 트리의 TextFrameEngine (스레드 배치 완료 상태)
   * @returns 이관되었으면 true
   */
  syncThreadEngine(enginePe: TextFrameEngine): boolean {
    if (!enginePe) return false;
    // 해제(release) 경로에서 `enginePe.textContent`가 이미 비워진 뒤 호출되므로,
    // `enginePe === this._model`이어도 `_sourceContent`를 갱신해야 한다 —
    // 그렇지 않으면 해제 전 스토리 전체 텍스트가 `_sourceContent`에 잔존해
    // model 재생성 시 되살아난다.
    this._sourceContent = enginePe.textContent;
    if (enginePe === this._model) return false;
    this._model = enginePe;
    this._engine = enginePe;
    this._perfStructureChanged = false;
    return true;
  }

  /**
   * 드래그/리사이즈 중 영향받는 단락을 즉시 `render()`로 갱신한다.
   * `markStructureChangedAndFlushRender()`와 달리 `_perfStructureChanged`를
   * `true`로 설정하지 않는다 — 텍스트 내용이 아닌 프레임 위치만 변경된 경우,
   * Skeleton 레이아웃 캐시가 히트하면 `columnContents`가 동일하므로 diff 기반
   * `renderText()` 경로로 진입하여 `_skipSpanStyleIfUnchanged`가 모든 span을
   * 스킵하도록 한다. 전체 재생성(`replaceChildren()`)을 피한다.
   *
   * 단, 오버랩 요소의 위치가 변경되었을 수 있으므로 `_layoutStructure()`를
   * 호출하여 `overlayEngines`를 갱신한다 — 엔진의 `data` setter가
   * 새 `overlayEngines` / `parentAbsRect`를 받아 skeleton 캐시 해시가
   * 변경되어 재래핑이 트리거된다.
   */
  renderForDrag(): void {
    this._perfStructureChanged = false;
    this.flushRender();
  }

  /**
   * `render()`를 마이크로태스크 배치로 예약한다.
   * 한 이벤트 루프 틱 내의 다중 `scheduleRender()` 호출을 하나의 `render()`로 통합하여
   * 불필요한 중복 렌더링을 방지한다.
   */
  scheduleRender(): void {
    if (this._renderScheduled) return;
    this._renderScheduled = true;
    queueMicrotask(() => {
      this._renderScheduled = false;
      this.render();
    });
  }

  /**
   * 대기 중인 `scheduleRender()` 배치를 취소하고 즉시 `render()`를 실행한다.
   * `render()` 직후에 동기적으로 커서/선택을 갱신해야 하는 호출자
   * (예: `TextEditController`의 Enter/compositionend 핸들러)가 사용한다.
   */
  flushRender(): void {
    this._renderScheduled = false;
    this.render();
  }

  get editableText(): boolean {
    return this._editableText;
  }

  /**
   * 이 문단에 연결된 편집 컨트롤러를 반환한다 — EditManager의 컨트롤러
   * 인덱스(Set)와 무관하게 실제 연결 상태의 진실이다 (focusTextFrame의
   * 재생성 분기가 소비한다: 인덱스 누락 시 destroy/재생성으로 편집 세션
   * focus를 파괴하지 않도록).
   *
   * @returns 연결된 컨트롤러. 없으면 null.
   */
  get editController(): TextEditController | null {
    return this._editController;
  }

  set editableText(value: boolean) {
    if (value && !this._editController) {
      const manager = this._editManagerRef ?? this.editManager;
      if (manager) {
        this._editController = new TextEditController(this, manager);
      }
    } else if (!value && this._editController) {
      this._editController.destroy();
      this._editController = null;
    }
    this._editableText = value;
    this.markStructureChangedAndRender();
  }

  /**
   * AI 처리 중 상태를 반환한다.
   *
   * `data` getter에 포함되지 않는 휘발성 속성으로, 저장/직렬화 시 자동 제외된다.
   *
   * @returns AI 처리 중 여부
   *
   * @example
   * ```ts
   * if (textFrameElement.aiProcessing) {
   *   // AI 처리 중 로직
   * }
   * ```
   */
  get aiProcessing(): boolean {
    return isAiProcessingActive(this._shadowRoot);
  }

  /**
   * AI 처리 중 상태를 설정한다.
   *
   * `true`이면 요소를 반투명 오버레이로 덮고 shimmer + spinner 애니메이션을 표시한다.
   * 오버레이는 `pointer-events: auto`로 마우스 이벤트를 가로채 요소 조작을 차단한다.
   * `layout()`/`render()`를 트리거하지 않으므로 비용이 거의 없다.
   * `data` setter와 독립적이며 저장 시 직렬화되지 않는다.
   *
   * @param value - `true`면 AI 처리 중 오버레이 표시, `false`면 숨김
   *
   * @example
   * ```ts
   * // AI 처리 시작
   * textFrameElement.aiProcessing = true;
   *
   * // AI 처리 완료
   * textFrameElement.aiProcessing = false;
   * ```
   */
  set aiProcessing(value: boolean) {
    setAiProcessingActive(this._shadowRoot, value);
  }
}
customElements.define('x-layout-text-frame', LayoutTextFrameElement);