import { forwardRef, useEffect, type ReactNode } from 'react';
import { LayoutFrameElement } from '@/components';
import type { FrameData, FramePosition, FrameBorderStyle, FrameRole } from '@/types';
import { useLayoutElement, useLayoutElementProps } from '@/react/hooks';

export interface LayoutFrameProps {
  data: FrameData;
  left?: number;
  top?: number;
  width?: number;
  height?: number;
  position?: FramePosition;
  zIndex?: number;
  backgroundColor?: string;
  backgroundOpacity?: number;
  opacity?: number;
  borderTopWidth?: number;
  borderBottomWidth?: number;
  borderLeftWidth?: number;
  borderRightWidth?: number;
  borderStyle?: FrameBorderStyle;
  borderColor?: string;
  paddingTop?: number;
  paddingRight?: number;
  paddingBottom?: number;
  paddingLeft?: number;
  editableLayout?: boolean;
  role?: FrameRole;
  contentUid?: string;
  groupMember?: string[];
  priority?: number;
  /** 표시 여부. 미지정 시 미변경 (undefined = 간섭 없음). */
  visible?: boolean;
  children?: ReactNode;
}

export const LayoutFrame = forwardRef<LayoutFrameElement, LayoutFrameProps>(
  function LayoutFrame({
    data,
    left,
    top,
    width,
    height,
    position,
    zIndex,
    backgroundColor,
    backgroundOpacity,
    opacity,
    borderTopWidth,
    borderBottomWidth,
    borderLeftWidth,
    borderRightWidth,
    borderStyle,
    borderColor,
    paddingTop,
    paddingRight,
    paddingBottom,
    paddingLeft,
    editableLayout,
    role,
    contentUid,
    groupMember,
    priority,
    visible,
    children,
  }, ref) {
    const { ref: innerRef, define } = useLayoutElement<LayoutFrameElement>();

    useEffect(() => {
      define('x-layout-frame', LayoutFrameElement);
    }, [define]);

    useLayoutElementProps(innerRef, data, {
      left,
      top,
      width,
      height,
      position,
      zIndex,
      backgroundColor,
      backgroundOpacity,
      opacity,
      borderTopWidth,
      borderBottomWidth,
      borderLeftWidth,
      borderRightWidth,
      borderStyle,
      borderColor,
      editableLayout,
      paddingTop,
      paddingRight,
      paddingBottom,
      paddingLeft,
      role,
      contentUid,
      groupMember,
      priority,
      visible,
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
      <x-layout-frame ref={innerRef}>
        {children}
      </x-layout-frame>
    );
  }
);
