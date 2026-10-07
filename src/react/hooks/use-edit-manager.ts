import { useCallback, useEffect, useRef, useState } from 'react';
import {
  EditManager,
  EditManagerEvent,
  EditManagerEventType,
  type LayoutElement,
} from '@/edit/edit-manager';
import { LayoutTextFrameElement } from '@/components/layout/text-frame.element';
import type { TextEditController, CurrentStyle } from '@/edit/text-edit-controller';
import type { TextInlineStyle, TextStyle, ParagraphStyle } from '@/types/style';
import type { SelectionRange } from '@/types/edit';

export interface UseEditManagerOptions {
  onFocusChange?: (event: EditManagerEvent) => void;
  onTextChange?: (event: EditManagerEvent) => void;
  onStyleChange?: (event: EditManagerEvent) => void;
  onSelectionStart?: (event: EditManagerEvent) => void;
  onSelectionEnd?: (event: EditManagerEvent) => void;
  onCursorMove?: (event: EditManagerEvent) => void;
  onLayoutSelectionChange?: (event: EditManagerEvent) => void;
  onLayoutMove?: (event: EditManagerEvent) => void;
  onFramePropertyChange?: (event: EditManagerEvent) => void;
}

export interface UseEditManagerReturn {
  focusedTextFrame: LayoutTextFrameElement | null;
  focusedController: TextEditController | null;
  cursorOffset: number | null;
  selection: SelectionRange | null;
  currentStyle: CurrentStyle | null;
  selectedLayouts: LayoutElement[];
  selectedLayoutIds: string[];
  focusTextFrame: (
    target: LayoutTextFrameElement | string,
    options?: { cursorOffset?: number; selection?: SelectionRange },
  ) => boolean;
  blurTextFrame: (target?: LayoutTextFrameElement | string) => boolean;
  selectLayout: (target: LayoutElement | string | (LayoutElement | string)[]) => boolean;
  clearLayoutSelection: () => void;
  applyInlineStyle: (style: Partial<TextInlineStyle>) => void;
  toggleInlineStyle: <K extends keyof TextInlineStyle>(
    field: K,
    value: NonNullable<TextInlineStyle[K]>,
  ) => void;
  applyTextStyle: (
    textPatch?: Partial<TextStyle>,
    paragraphPatch?: Partial<ParagraphStyle>,
  ) => boolean;
}

const EVENT_TYPES: Array<{ key: keyof UseEditManagerOptions; type: EditManagerEventType }> = [
  { key: 'onFocusChange', type: 'focusChange' },
  { key: 'onTextChange', type: 'textChange' },
  { key: 'onStyleChange', type: 'styleChange' },
  { key: 'onSelectionStart', type: 'selectionStart' },
  { key: 'onSelectionEnd', type: 'selectionEnd' },
  { key: 'onCursorMove', type: 'cursorMove' },
  { key: 'onLayoutSelectionChange', type: 'layoutSelectionChange' },
  { key: 'onLayoutMove', type: 'layoutMove' },
  { key: 'onFramePropertyChange', type: 'framePropertyChange' },
];

export function useEditManager(
  manager: EditManager,
  options: UseEditManagerOptions = {},
): UseEditManagerReturn {
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const [focusedTextFrame, setFocusedTextFrame] =
    useState<LayoutTextFrameElement | null>(manager.focusedTextFrame);
  const [focusedController, setFocusedController] =
    useState<TextEditController | null>(manager.focusedController);
  const [cursorOffset, setCursorOffset] = useState<number | null>(manager.cursorOffset);
  const [selection, setSelection] = useState<SelectionRange | null>(manager.selection);
  const [currentStyle, setCurrentStyle] = useState<CurrentStyle | null>(manager.currentStyle);
  const [selectedLayouts, setSelectedLayouts] = useState<LayoutElement[]>(manager.selectedLayouts);
  const [selectedLayoutIds, setSelectedLayoutIds] = useState<string[]>(manager.selectedLayoutIds);

  const syncState = useCallback(() => {
    setFocusedTextFrame(manager.focusedTextFrame);
    setFocusedController(manager.focusedController);
    setCursorOffset(manager.cursorOffset);
    setSelection(manager.selection);
    setCurrentStyle(manager.currentStyle);
    setSelectedLayouts(manager.selectedLayouts);
    setSelectedLayoutIds(manager.selectedLayoutIds);
  }, [manager]);

  useEffect(() => {
    const listeners: Array<{ type: EditManagerEventType; listener: (event: EditManagerEvent) => void }> = [];

    for (const { key, type } of EVENT_TYPES) {
      const listener = (event: EditManagerEvent) => {
        syncState();
        const handler = optionsRef.current[key];
        if (handler) handler(event);
      };
      manager.addEventListener(type, listener);
      listeners.push({ type, listener });
    }

    return () => {
      for (const { type, listener } of listeners) {
        manager.removeEventListener(type, listener);
      }
    };
  }, [manager, syncState]);

  const focusTextFrame = useCallback(
    (target: LayoutTextFrameElement | string, focusOptions?: { cursorOffset?: number; selection?: SelectionRange }): boolean =>
      manager.focusTextFrame(target, focusOptions),
    [manager],
  );

  const blurTextFrame = useCallback(
    (target?: LayoutTextFrameElement | string): boolean => manager.blurTextFrame(target),
    [manager],
  );

  const selectLayout = useCallback(
    (target: LayoutElement | string | (LayoutElement | string)[]): boolean =>
      manager.selectLayout(target),
    [manager],
  );

  const clearLayoutSelection = useCallback(
    (): void => manager.clearLayoutSelection(),
    [manager],
  );

  const applyInlineStyle = useCallback(
    (style: Partial<TextInlineStyle>): void => manager.applyInlineStyle(style),
    [manager],
  );

  const toggleInlineStyle = useCallback(
    <K extends keyof TextInlineStyle>(field: K, value: NonNullable<TextInlineStyle[K]>): void =>
      manager.toggleInlineStyle(field, value),
    [manager],
  );

  const applyTextStyle = useCallback(
    (textPatch?: Partial<TextStyle>, paragraphPatch?: Partial<ParagraphStyle>): boolean =>
      manager.applyTextStyle(textPatch ?? {}, paragraphPatch ?? {}),
    [manager],
  );

  return {
    focusedTextFrame,
    focusedController,
    cursorOffset,
    selection,
    currentStyle,
    selectedLayouts,
    selectedLayoutIds,
    focusTextFrame,
    blurTextFrame,
    selectLayout,
    clearLayoutSelection,
    applyInlineStyle,
    toggleInlineStyle,
    applyTextStyle,
  };
}