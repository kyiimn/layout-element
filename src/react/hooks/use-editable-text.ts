import { useEffect } from 'react';
import type { RefObject } from 'react';
import { LayoutTextFrameElement } from '@/components/layout/text-frame.element';

export interface UseEditableTextOptions {
  ref: RefObject<LayoutTextFrameElement | null>;
  editableText: boolean;
}

export function useEditableText({ ref, editableText }: UseEditableTextOptions): void {
  useEffect(() => {
    const element = ref.current;
    if (!element) return;

    element.editableText = editableText;

    return () => {
      if (element.isConnected) {
        element.editableText = false;
      }
    };
  }, [ref, editableText]);
}