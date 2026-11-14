import { DetailedHTMLProps, HTMLAttributes } from 'react';
import {
  LayoutFrameElement,
  LayoutColumnElement,
  LayoutPageElement,
  LayoutDocumentElement,
  LayoutGuideColumnElement,
  LayoutImageElement,
  LayoutTextFrameElement,
  LayoutTableElement,
  LayoutTableRowElement,
  LayoutTableCellElement,
} from "./components";
import type { DocumentData, PageData, FrameData, TextFrameData, ImageData, GuideColumnData, TableData, TableRowData, TableCellData, FrameRole } from "./types";

declare global {
  interface HTMLElementTagNameMap {
    'x-layout-frame': LayoutFrameElement;
    'x-layout-guide-column': LayoutGuideColumnElement;
    'x-layout-column': LayoutColumnElement;
    'x-layout-document': LayoutDocumentElement;
    'x-layout-page': LayoutPageElement;
    'x-layout-image': LayoutImageElement;
    'x-layout-text-frame': LayoutTextFrameElement;
    'x-layout-table': LayoutTableElement;
    'x-layout-tr': LayoutTableRowElement;
    'x-layout-td': LayoutTableCellElement;
  };
}

declare module 'react' {
  namespace JSX {
    interface IntrinsicElements {
      'x-layout-document': DetailedHTMLProps<
        HTMLAttributes<LayoutDocumentElement> & {
          data?: DocumentData;
          guide?: boolean;
        },
        LayoutDocumentElement>;
      'x-layout-page': DetailedHTMLProps<
        HTMLAttributes<LayoutPageElement> & {
          data?: PageData;
          guide?: boolean;
        },
        LayoutPageElement> & {
          onTextOverflow?: (e: Event) => void;
        };
      'x-layout-frame': DetailedHTMLProps<HTMLAttributes<LayoutFrameElement> & { data?: FrameData; role?: FrameRole; contentUid?: string; groupMember?: string[]; priority?: number; lock?: boolean; visible?: boolean; }, LayoutFrameElement>;
      'x-layout-guide-column': DetailedHTMLProps<HTMLAttributes<LayoutGuideColumnElement> & { data?: GuideColumnData; }, LayoutGuideColumnElement>;
      'x-layout-column': DetailedHTMLProps<HTMLAttributes<LayoutColumnElement> & { data?: TextFrameData; }, LayoutColumnElement>;
      'x-layout-image': DetailedHTMLProps<HTMLAttributes<LayoutImageElement> & { data?: ImageData; }, LayoutImageElement>;
      'x-layout-text-frame': DetailedHTMLProps<HTMLAttributes<LayoutTextFrameElement> & { data?: TextFrameData; }, LayoutTextFrameElement>;
      'x-layout-table': DetailedHTMLProps<HTMLAttributes<LayoutTableElement> & { data?: TableData; }, LayoutTableElement>;
      'x-layout-tr': DetailedHTMLProps<HTMLAttributes<LayoutTableRowElement> & { data?: TableRowData; height?: number; }, LayoutTableRowElement>;
      'x-layout-td': DetailedHTMLProps<HTMLAttributes<LayoutTableCellElement> & { data?: TableCellData; colspan?: number; rowspan?: number; }, LayoutTableCellElement>;
    }
  }
}
export { };
