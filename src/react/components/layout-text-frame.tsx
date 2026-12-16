import { forwardRef, useEffect, type ReactNode } from 'react';
import { LayoutTextFrameElement } from '@/components';
import type { TextFrameData, RenderCompleteEventDetail, MissingGlyphEventDetail } from '@/types';
import { useLayoutElement, useLayoutElementProps } from '@/react/hooks';

export type LayoutTextFrameProps = {
  data: TextFrameData;
  editableText?: boolean;
  aiProcessing?: boolean;
  onRenderError?: (event: CustomEvent) => void;
  onRenderComplete?: (detail: RenderCompleteEventDetail) => void;
  onMissingGlyph?: (detail: MissingGlyphEventDetail) => void;
  children?: ReactNode;
};

export const LayoutTextFrame = forwardRef<LayoutTextFrameElement, LayoutTextFrameProps>(
  function LayoutTextFrame({ data, editableText, aiProcessing, onRenderError, onRenderComplete, onMissingGlyph, children }, ref) {
    const { ref: innerRef, define } = useLayoutElement<LayoutTextFrameElement>();

    useEffect(() => {
      define('x-layout-text-frame', LayoutTextFrameElement);
    }, [define]);

    useLayoutElementProps(innerRef, data, {
      editableText,
      aiProcessing,
    });

    useEffect(() => {
      const element = innerRef.current;
      if (!element || !onRenderError) return;

      const handler = (event: Event) => onRenderError(event as CustomEvent);
      element.addEventListener('render-error', handler);
      return () => element.removeEventListener('render-error', handler);
    }, [innerRef, onRenderError]);

    useEffect(() => {
      const element = innerRef.current;
      if (!element || !onRenderComplete) return;

      const handler = (event: Event) => onRenderComplete((event as CustomEvent).detail as RenderCompleteEventDetail);
      element.addEventListener('render-complete', handler);
      return () => element.removeEventListener('render-complete', handler);
    }, [innerRef, onRenderComplete]);

    useEffect(() => {
      const element = innerRef.current;
      if (!element || !onMissingGlyph) return;

      const handler = (event: Event) => onMissingGlyph((event as CustomEvent).detail as MissingGlyphEventDetail);
      element.addEventListener('missing-glyph', handler);
      return () => element.removeEventListener('missing-glyph', handler);
    }, [innerRef, onMissingGlyph]);

    useEffect(() => {
      if (typeof ref === 'function') {
        ref(innerRef.current);
      } else if (ref) {
        ref.current = innerRef.current;
      }
      return () => {
        if (typeof ref === 'function') {
          ref(null);
        } else if (ref) {
          ref.current = null;
        }
      };
    }, [ref, innerRef]);

    return (
      <x-layout-text-frame ref={innerRef}>
        {children}
      </x-layout-text-frame>
    );
  }
);