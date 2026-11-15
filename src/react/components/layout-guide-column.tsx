import { forwardRef, useEffect } from 'react';
import { LayoutGuideColumnElement } from '@/components';
import type { GridRect } from '@/engine';
import { useLayoutElement, useLayoutElementProps } from '@/react/hooks';

export interface LayoutGuideColumnProps {
  rect?: GridRect;
  visible?: boolean;
  fontSize?: number;
  lineHeight?: number;
}

export const LayoutGuideColumn = forwardRef<LayoutGuideColumnElement, LayoutGuideColumnProps>(
  function LayoutGuideColumn({ rect, visible, fontSize, lineHeight }, ref) {
    const { ref: innerRef, define } = useLayoutElement<LayoutGuideColumnElement>();

    useEffect(() => {
      define('x-layout-guide-column', LayoutGuideColumnElement);
    }, [define]);

    useLayoutElementProps(innerRef, undefined, {
      rect,
      visible,
      fontSize,
      lineHeight,
    });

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
      <x-layout-guide-column ref={innerRef} />
    );
  }
);
