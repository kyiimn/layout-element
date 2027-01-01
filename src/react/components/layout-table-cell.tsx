import { forwardRef, useEffect } from 'react';
import { LayoutTableCellElement } from '@/components';
import type { TableCellData } from '@/types';
import { useForwardRef, useLayoutElement, useLayoutElementProps } from '@/react/hooks';

export type LayoutTableCellProps = {
  data: TableCellData;
  colspan?: number;
  rowspan?: number;
  backgroundColor?: string;
  backgroundTint?: number;
  backgroundOverprint?: boolean;
  backgroundOpacity?: number;
  diagonals?: Array<'tl-br' | 'tr-bl'>;
  diagonalWidth?: number;
  diagonalColor?: string;
  diagonalTint?: number;
  diagonalOverprint?: boolean;
  paddingTop?: number;
  paddingRight?: number;
  paddingBottom?: number;
  paddingLeft?: number;
  children?: React.ReactNode;
};

export const LayoutTableCell = forwardRef<LayoutTableCellElement, LayoutTableCellProps>(
  function LayoutTableCell({
    data,
    colspan,
    rowspan,
    backgroundColor,
    backgroundTint,
    backgroundOverprint,
    backgroundOpacity,
    diagonals,
    diagonalWidth,
    diagonalColor,
    diagonalTint,
    diagonalOverprint,
    paddingTop,
    paddingRight,
    paddingBottom,
    paddingLeft,
    children,
  }, ref) {
    const { ref: innerRef, define } = useLayoutElement<LayoutTableCellElement>();

    useEffect(() => {
      define('x-layout-td', LayoutTableCellElement);
    }, [define]);

    useLayoutElementProps(innerRef, data, {
      colspan,
      rowspan,
      backgroundColor,
      backgroundTint,
      backgroundOverprint,
      backgroundOpacity,
      diagonals,
      diagonalWidth,
      diagonalColor,
      diagonalTint,
      diagonalOverprint,
      paddingTop,
      paddingRight,
      paddingBottom,
      paddingLeft,
    });

    useForwardRef(ref, innerRef);

    return (
      <x-layout-td ref={innerRef as unknown as React.Ref<LayoutTableCellElement>}>
        {children}
      </x-layout-td>
    );
  },
);