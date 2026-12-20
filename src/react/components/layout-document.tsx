import { forwardRef, useEffect, type ReactNode } from 'react';
import { LayoutDocumentElement } from '@/components';
import type { BookDocumentRuntimeContext, DocumentData, ParagraphStyle, TextStyle } from '@/types';
import { useLayoutElement, useLayoutElementProps } from '@/react/hooks';

export type LayoutDocumentProps = {
  data?: DocumentData;
  paragraphStyle?: ParagraphStyle;
  textStyle?: TextStyle;
  visibleGuide?: boolean;
  bleedGuideVisible?: boolean;
  bookContext?: BookDocumentRuntimeContext;
  children?: ReactNode;
};

export const LayoutDocument = forwardRef<LayoutDocumentElement, LayoutDocumentProps>(
  function LayoutDocument({
    data,
    paragraphStyle,
    textStyle,
    visibleGuide,
    bleedGuideVisible,
    bookContext,
    children,
  }, ref) {
    const { ref: innerRef, define } = useLayoutElement<LayoutDocumentElement>();

    useEffect(() => {
      define('x-layout-document', LayoutDocumentElement);
    }, [define]);

    useLayoutElementProps(innerRef, data, {
      paragraphStyle,
      textStyle,
      visibleGuide,
      bleedGuideVisible,
      bookContext,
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
      <x-layout-document ref={innerRef}>
        {children}
      </x-layout-document>
    );
  }
);