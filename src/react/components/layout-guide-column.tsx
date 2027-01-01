import { forwardRef, useEffect } from 'react';
import { LayoutGuideColumnElement } from '@/components';
import type { GridRect } from '@/engine';
import { useForwardRef, useLayoutElement, useLayoutElementProps } from '@/react/hooks';

export type LayoutGuideColumnProps = {
  rect?: GridRect;
  visible?: boolean;
  fontSize?: number;
  lineHeight?: number;
};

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

    useForwardRef(ref, innerRef);

    return (
      <x-layout-guide-column ref={innerRef} />
    );
  }
);
