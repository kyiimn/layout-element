import { forwardRef, useEffect, type ReactNode } from 'react';
import { LayoutPageElement } from '@/components';
import type { PageData, ParagraphStyle, TextStyle } from '@/types';
import { useLayoutElement, useLayoutElementProps } from '@/react/hooks';

export interface LayoutPageProps {
  data?: PageData;
  width?: number;
  height?: number;
  paddingTop?: number;
  paddingRight?: number;
  paddingBottom?: number;
  paddingLeft?: number;
  columns?: number | number[];
  gap?: number | number[];
  paragraphStyle?: ParagraphStyle;
  textStyle?: TextStyle;
  visibleGuide?: boolean;
  onRenderError?: (event: CustomEvent) => void;
  /** Called whenever innerWidth or innerHeight changes (derived from width/height minus padding) */
  onInnerSizeChange?: (innerWidth: number, innerHeight: number) => void;
  children?: ReactNode;
}

export const LayoutPage = forwardRef<LayoutPageElement, LayoutPageProps>(
  function LayoutPage({
    data,
    width,
    height,
    paddingTop,
    paddingRight,
    paddingBottom,
    paddingLeft,
    columns,
    gap,
    paragraphStyle,
    textStyle,
    visibleGuide,
    onInnerSizeChange,
    onRenderError,
    children,
  }, ref) {
    const { ref: innerRef, define } = useLayoutElement<LayoutPageElement>();

    useEffect(() => {
      define('x-layout-page', LayoutPageElement);
    }, [define]);

    useLayoutElementProps(innerRef, data, {
      width,
      height,
      paddingTop,
      paddingRight,
      paddingBottom,
      paddingLeft,
      columns,
      gap,
      paragraphStyle,
      textStyle,
      visibleGuide,
    });


    useEffect(() => {
      if (!onInnerSizeChange) return;
      const element = innerRef.current;
      if (!element) return;
      onInnerSizeChange(element.innerWidth, element.innerHeight);
    }, [innerRef, onInnerSizeChange, width, height, paddingTop, paddingRight, paddingBottom, paddingLeft, data]);

    useEffect(() => {
      const element = innerRef.current;
      if (!element || !onRenderError) return;

      const handler = (event: Event) => onRenderError(event as CustomEvent);
      element.addEventListener('render-error', handler);
      return () => element.removeEventListener('render-error', handler);
    }, [innerRef, onRenderError]);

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
      <x-layout-page ref={innerRef}>
        {children}
      </x-layout-page>
    );
  }
);
