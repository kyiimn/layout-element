import { forwardRef, useEffect } from 'react';
import { LayoutImageElement } from '@/components';
import type { ImageData, TextWrapMode } from '@/types';
import { useLayoutElement, useLayoutElementProps } from '@/react/hooks';

export interface LayoutImageProps {
  data: ImageData;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  dpi?: number;
  url?: string;
  zIndex?: number;
  textWrapOffset?: number | { top?: number; right?: number; bottom?: number; left?: number };
  textWrapMode?: TextWrapMode;
  flipX?: boolean;
  flipY?: boolean;
  rotation?: number;
  aiProcessing?: boolean;
}

export const LayoutImage = forwardRef<LayoutImageElement, LayoutImageProps>(
  function LayoutImage({ data, x, y, width, height, dpi, url, zIndex, textWrapOffset, textWrapMode, flipX, flipY, rotation, aiProcessing }, ref) {
    const { ref: innerRef, define } = useLayoutElement<LayoutImageElement>();

    useEffect(() => {
      define('x-layout-image', LayoutImageElement);
    }, [define]);

    useLayoutElementProps(innerRef, data, {
      x,
      y,
      width,
      height,
      dpi,
      url,
      zIndex,
      textWrapOffset,
      textWrapMode,
      flipX,
      flipY,
      rotation,
      aiProcessing,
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
      <x-layout-image ref={innerRef} />
    );
  }
);
