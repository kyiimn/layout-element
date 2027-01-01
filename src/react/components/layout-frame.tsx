import { forwardRef, useEffect, type ReactNode } from 'react';
import { LayoutFrameElement } from '@/components';
import type { FrameData, FramePosition, FrameBorderStyle, FrameBorderRadius, FrameRole } from '@/types';
import { useForwardRef, useLayoutElement, useLayoutElementProps } from '@/react/hooks';

export type LayoutFrameProps = {
  data: FrameData;
  left?: number;
  top?: number;
  width?: number;
  height?: number;
  position?: FramePosition;
  zIndex?: number;
  backgroundColor?: string;
  backgroundTint?: number;
  backgroundOverprint?: boolean;
  backgroundOpacity?: number;
  opacity?: number;
  borderTopWidth?: number;
  borderBottomWidth?: number;
  borderLeftWidth?: number;
  borderRightWidth?: number;
  borderStyle?: FrameBorderStyle;
  borderColor?: string;
  borderTint?: number;
  borderOverprint?: boolean;
  borderRadius?: FrameBorderRadius;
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
};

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
    backgroundTint,
    backgroundOverprint,
    backgroundOpacity,
    opacity,
    borderTopWidth,
    borderBottomWidth,
    borderLeftWidth,
    borderRightWidth,
    borderStyle,
    borderColor,
    borderTint,
    borderOverprint,
    borderRadius,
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
      backgroundTint,
      backgroundOverprint,
      backgroundOpacity,
      opacity,
      borderTopWidth,
      borderBottomWidth,
      borderLeftWidth,
      borderRightWidth,
      borderStyle,
      borderColor,
      borderTint,
      borderOverprint,
      borderRadius,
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

    useForwardRef(ref, innerRef);

    return (
      <x-layout-frame ref={innerRef}>
        {children}
      </x-layout-frame>
    );
  }
);
