import { forwardRef, useEffect } from 'react';
import { LayoutTableCellElement } from '@/components';
import type { TableCellData } from '@/types';
import { useLayoutElement, useLayoutElementProps } from '@/react/hooks';

export interface LayoutTableCellProps {
  data: TableCellData;
  colspan?: number;
  rowspan?: number;
  backgroundColor?: string;
  backgroundOpacity?: number;
  paddingTop?: number;
  paddingRight?: number;
  paddingBottom?: number;
  paddingLeft?: number;
  children?: React.ReactNode;
}

export const LayoutTableCell = forwardRef<LayoutTableCellElement, LayoutTableCellProps>(
  function LayoutTableCell({
    data,
    colspan,
    rowspan,
    backgroundColor,
    backgroundOpacity,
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
      backgroundOpacity,
      paddingTop,
      paddingRight,
      paddingBottom,
      paddingLeft,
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
      <x-layout-td ref={innerRef as unknown as React.Ref<LayoutTableCellElement>}>
        {children}
      </x-layout-td>
    );
  },
);