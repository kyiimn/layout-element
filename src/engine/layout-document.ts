/**
 * 지면 문서(layout document)의 프레임 구조를 다루는 순수 헬퍼 모음.
 *
 * `apps/cts/api`의 지면 문서 동기화 로직(초기 생성, 헤더/광고 프레임 재적용, 미리보기 결합)이
 * 공유하는 프레임 추출·제거·치환·잠금·생성 연산을 이 모듈로 이관한다.
 *
 * **단일 소스 원칙**: `FrameRole`(`'header'`/`'ad'` 등)과 `FrameData` 구조의 의미는
 * 이 패키지가 소유한다. 이 헬퍼들이 `FrameRole`/`FrameData` 타입을 직접 참조하므로,
 * role 값이나 프레임 구조가 바뀌면 이곳(및 이곳을 import하는 쪽)에서 컴파일 시점에
 * 즉시 감지된다. DOM/Canvas/FontFace 등 브라우저 의존 API를 사용하지 않으며
 * Node.js에서 그대로 실행 가능하다.
 *
 * 모든 함수는 인자로 받은 배열/객체를 직접 mutate하지 않고 새로운 값을 반환한다.
 * 단 `applyTextReplacements`는 헤더 프레임에 치환을 가하는 유일한 예외로,
 * caller가 명시적으로 전달한 프레임 배열에 대해 in-place로 치환한다.
 *
 * @file src/engine/layout-document.ts
 */

import type { DocumentData, FrameData, FrameRole, PageData, ParagraphStyle, TextStyle } from "@/types";
import { isPrototypePollutionKey } from "./color-resolver";

/**
 * 광고 프레임 생성에 필요한 지면 구조 치수.
 *
 * @example
 * const structData = { width: 350, height: 540, paddingLeft: 10, paddingRight: 10, paddingBottom: 15 };
 */
export type AdFrameGeometry = {
  /** 지면 너비 (mm) */
  width: number;
  /** 지면 높이 (mm) */
  height: number;
  /** 좌측 여백 (mm, 생략 시 0) */
  paddingLeft?: number;
  /** 우측 여백 (mm, 생략 시 0) */
  paddingRight?: number;
  /** 하단 여백 (mm, 생략 시 0) */
  paddingBottom?: number;
};

/**
 * FrameData가 주어진 role인지 판별한다.
 *
 * @param child - 검사할 프레임
 * @param role - 판별할 role 문자열
 * @returns child의 role이 일치하면 true
 */
const hasRole = (child: FrameData, role: FrameRole): boolean => {
  return child.role === role;
};

/**
 * children 배열에서 role이 일치하는 프레임만 추출하여 반환한다.
 * 원본 배열은 변경하지 않는다.
 *
 * @param children - FrameData 배열
 * @param role - 추출할 role
 * @returns role이 일치하는 프레임들만 모인 새 배열
 *
 * @example
 * const headers = extractFramesByRole(page.children, "header");
 * // headers에는 role="header" 프레임만 포함된다.
 */
export const extractFramesByRole = (children: FrameData[], role: FrameRole): FrameData[] => {
  return children.filter((child) => hasRole(child, role));
};

/**
 * children 배열에서 role이 일치하는 프레임을 모두 제거한 나머지를 반환한다.
 * 원본 배열은 변경하지 않는다.
 *
 * @param children - FrameData 배열
 * @param role - 제거할 role
 * @returns role이 일치하는 프레임이 제거된 새 children 배열
 *
 * @example
 * const remaining = removeFramesByRole(page.children, "header");
 */
export const removeFramesByRole = (children: FrameData[], role: FrameRole): FrameData[] => {
  return children.filter((child) => !hasRole(child, role));
};

/**
 * children 배열에서 role이 "header"인 프레임만 추출하여 반환한다.
 * 원본 배열은 변경하지 않는다.
 *
 * @param children - FrameData 배열
 * @returns role="header"인 프레임들만 모인 새 배열
 *
 * @example
 * const headers = extractHeaderFrames(page.children);
 */
export const extractHeaderFrames = (children: FrameData[]): FrameData[] => {
  return extractFramesByRole(children, "header");
};

/**
 * children 배열에서 role이 "header"인 프레임을 모두 제거한 나머지를 반환한다.
 * 원본 배열은 변경하지 않는다.
 *
 * @param children - FrameData 배열
 * @returns role="header"가 제거된 새 children 배열
 *
 * @example
 * const remaining = removeHeaderFrames(page.children);
 */
export const removeHeaderFrames = (children: FrameData[]): FrameData[] => {
  return removeFramesByRole(children, "header");
};

/**
 * children 배열에서 role이 "ad"인 프레임만 추출하여 반환한다.
 * 원본 배열은 변경하지 않는다.
 *
 * @param children - FrameData 배열
 * @returns role="ad"인 프레임들만 모인 새 배열
 *
 * @example
 * const adFrames = extractAdFrames(page.children);
 */
export const extractAdFrames = (children: FrameData[]): FrameData[] => {
  return extractFramesByRole(children, "ad");
};

/**
 * children 배열에서 role이 "ad"인 프레임을 모두 제거한 나머지를 반환한다.
 * 원본 배열은 변경하지 않는다.
 *
 * @param children - FrameData 배열
 * @returns role="ad"가 제거된 새 children 배열
 *
 * @example
 * const remaining = removeAdFrames(page.children);
 */
export const removeAdFrames = (children: FrameData[]): FrameData[] => {
  return removeFramesByRole(children, "ad");
};

/**
 * 프레임 내 텍스트 플레이스홀더를 실제 값으로 치환한다.
 *
 * 치환은 `content` 필드(string 또는 block 배열)에만 적용되며,
 * 중첩 children을 재귀적으로 순회한다.
 *
 * @param frames - 치환을 적용할 프레임 배열 (in-place로 갱신됨)
 * @param replacements - 플레이스홀더 → 실제 값 매핑
 * @returns 치환이 적용된 프레임 배열 (frames와 동일 참조)
 *
 * @example
 * const replacements = { "$PG$": "1", "$SEC$": "종합" };
 * const headers = applyTextReplacements(headers, replacements);
 */
export const applyTextReplacements = (
  frames: FrameData[],
  replacements: Record<string, string>,
): FrameData[] => {
  const replaceInString = (s: string): string => {
    let result = s;
    for (const [key, value] of Object.entries(replacements)) {
      result = result.split(key).join(value);
    }
    return result;
  };

  const replaceInChildren = (child: unknown): unknown => {
    // 문자열은 여기서 치환하지 않는다 — JSDoc 계약(content 필드 한정)대로
    // `content` 키를 만났을 때만 치환해야 id/색상/폰트명이 오염되지 않는다.
    if (Array.isArray(child)) return child.map(replaceInChildren);
    if (child && typeof child === "object") {
      const obj = child as Record<string, unknown>;
      const next: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(obj)) {
        if (isPrototypePollutionKey(k)) continue;
        if (k === "content" && typeof v === "string") {
          next[k] = replaceInString(v);
        } else if (k === "content" && Array.isArray(v)) {
          next[k] = v.map(replaceInChildren);
        } else {
          next[k] = replaceInChildren(v);
        }
      }
      return next;
    }
    return child;
  };

  for (let i = 0; i < frames.length; i += 1) {
    frames[i] = replaceInChildren(frames[i]) as FrameData;
  }
  return frames;
};

/**
 * children 배열 내 모든 프레임과 그 하위 children을 재귀 순회하며
 * `lock: true`를 설정한다. 원본은 변경하지 않고 새 배열/객체를 반환한다.
 *
 * @param children - FrameData 배열
 * @returns 모든 프레임에 lock=true가 설정된 새 children 배열
 *
 * @example
 * const locked = lockAllChildren(page.children);
 */
export const lockAllChildren = (children: FrameData[]): FrameData[] => {
  const lockDeep = (child: unknown): unknown => {
    if (Array.isArray(child)) return child.map(lockDeep);
    if (child && typeof child === "object") {
      const obj = child as Record<string, unknown>;
      const next: Record<string, unknown> = { ...obj, lock: true };
      if (Array.isArray(obj.children)) {
        next.children = obj.children.map(lockDeep);
      }
      return next;
    }
    return child;
  };
  return children.map((child) => lockDeep(child) as FrameData);
};

/**
 * 지면 구조 데이터에 맞춰 광고 프레임을 생성한다.
 *
 * 지면 하단을 기준으로 섹션면이 홀수면 오른쪽, 짝수면 왼쪽에 배치한다.
 * position은 absolute, role은 "ad".
 *
 * @param adWidth - 광고 너비 (mm)
 * @param adHeight - 광고 높이 (mm)
 * @param sectionPage - 섹션면 번호 (홀짝 판별)
 * @param structData - 지면 구조 데이터 (너비, 높이, 패딩)
 * @returns 광고 프레임 FrameData
 * @throws TypeError if structData.width 또는 height가 누락된 경우
 *
 * @example
 * const adFrame = buildAdFrame(80, 50, 1, { width: 350, height: 540, paddingLeft: 10, paddingRight: 10, paddingBottom: 15 });
 * // → 우하단에 80×50 광고 프레임
 */
export const buildAdFrame = (
  adWidth: number,
  adHeight: number,
  sectionPage: number,
  structData: AdFrameGeometry,
): FrameData => {
  if (typeof structData.width !== "number" || typeof structData.height !== "number") {
    throw new TypeError("structData.width와 height는 필수입니다.");
  }

  const pageWidth = structData.width;
  const pageHeight = structData.height;
  const padLeft = structData.paddingLeft ?? 0;
  const padRight = structData.paddingRight ?? 0;
  const padBottom = structData.paddingBottom ?? 0;

  const isOdd = sectionPage % 2 === 1;
  const left = isOdd ? pageWidth - padRight - adWidth : padLeft;
  const top = pageHeight - padBottom - adHeight;

  return {
    type: "frame",
    left,
    top,
    width: adWidth,
    height: adHeight,
    position: "absolute",
    role: "ad",
    zIndex: 0,
    children: [],
  };
};

/**
 * PageStructInfo.data 컬럼의 구조 (지면 데이터 스켈레톤 생성용).
 *
 * @example
 * const structData: PageStructData = {
 *   width: 350, height: 540,
 *   paddingLeft: 10, paddingRight: 10,
 *   columns: [70, 70, 70, 70, 70],
 *   gap: 3,
 * };
 */
export type PageStructData = {
  /** 지면 너비 (mm) */
  width: number;
  /** 지면 높이 (mm) */
  height: number;
  /** 상단 여백 (mm) */
  paddingTop?: number;
  /** 하단 여백 (mm) */
  paddingBottom?: number;
  /** 좌측 여백 (mm) */
  paddingLeft?: number;
  /** 우측 여백 (mm) */
  paddingRight?: number;
  /** 명시적 컬럼 너비 배열 (mm) */
  columns: number[];
  /** 컬럼 간격 (mm) */
  gap: number;
  /** 기본 명명 문단 스타일 이름 (선택) */
  styleName?: string;
  /** 전역 기본 텍스트 스타일 (선택) */
  textStyle?: TextStyle;
  /** 전역 기본 문단 스타일 (선택) */
  paragraphStyle?: ParagraphStyle;
};

/**
 * 지면 문서 스켈레톤.
 *
 * `PageData`와 동일하되 `paragraphStyle`/`textStyle`을 선택 필드로 둔다.
 * 지면 구조(PageStructInfo.data)에 스타일이 없으면 생략되어야 하므로,
 * 스켈레톤 생성 시점에는 스타일이 없을 수 있다.
 */
export type PageSkeleton = Omit<PageData, "paragraphStyle" | "textStyle"> & {
  paragraphStyle?: ParagraphStyle;
  textStyle?: TextStyle;
};

/**
 * PageStructInfo.data로 지면 문서 스켈레톤을 구성한다.
 *
 * children은 빈 배열이며, width/height/padding/columns/gap과
 * 존재하는 경우 textStyle/paragraphStyle을 주입한다.
 *
 * @param structData - 지면 구조 데이터
 * @returns 스켈레톤 PageSkeleton
 *
 * @example
 * const skeleton = createPageSkeleton({ width: 350, height: 540, columns: [70, 70, 70, 70, 70], gap: 3 });
 */
export const createPageSkeleton = (structData: PageStructData): PageSkeleton => {
  const normalizedStyleName =
    typeof structData.styleName === "string" && structData.styleName.trim().length > 0
      ? structData.styleName.trim()
      : undefined;
  return {
    width: structData.width,
    height: structData.height,
    ...(structData.paddingTop !== undefined && { paddingTop: structData.paddingTop }),
    ...(structData.paddingBottom !== undefined && { paddingBottom: structData.paddingBottom }),
    ...(structData.paddingLeft !== undefined && { paddingLeft: structData.paddingLeft }),
    ...(structData.paddingRight !== undefined && { paddingRight: structData.paddingRight }),
    columns: structData.columns,
    gap: structData.gap,
    ...(normalizedStyleName !== undefined && { styleName: normalizedStyleName }),
    ...(structData.paragraphStyle && { paragraphStyle: structData.paragraphStyle }),
    ...(structData.textStyle && { textStyle: structData.textStyle }),
    children: [],
  };
};

/**
 * 문서의 children을 교체한 새 문서를 반환한다. 원본 문서는 변경하지 않는다.
 *
 * @param doc - 대상 문서
 * @param children - 새 children 배열
 * @returns children이 교체된 새 문서
 *
 * @example
 * const doc = setChildren(skeleton, headerFrames);
 */
export const setChildren = (doc: PageSkeleton, children: FrameData[]): PageSkeleton => {
  return { ...doc, children };
};

/**
 * 문서의 children 끝에 프레임들을 추가한 새 문서를 반환한다. 원본 문서는 변경하지 않는다.
 *
 * @param doc - 대상 문서
 * @param frames - 추가할 프레임 배열
 * @returns frames가 추가된 새 문서
 *
 * @example
 * const doc = appendFrames(page, [adFrame]);
 */
export const appendFrames = (doc: PageSkeleton, frames: FrameData[]): PageSkeleton => {
  return setChildren(doc, [...(doc.children ?? []), ...frames]);
};

/**
 * 문서 스켈레톤.
 *
 * `DocumentData`와 동일하되 `paragraphStyle`/`textStyle`을 선택 필드로 둔다.
 * 지면 구조(PageStructInfo.data)에 스타일이 없으면 생략되어야 하므로,
 * 스켈레톤 생성 시점에는 스타일이 없을 수 있다.
 */
export type DocumentSkeleton = Omit<DocumentData, "paragraphStyle" | "textStyle" | "pages"> & {
  paragraphStyle?: ParagraphStyle;
  textStyle?: TextStyle;
  pages?: PageSkeleton[];
};

/**
 * PageStructInfo.data로 지면 문서 스켈레톤을 구성한다.
 *
 * 단일 페이지(`pages[0]`)를 포함하는 `DocumentData` 형태를 생성한다.
 * 페이지는 `createPageSkeleton`으로 구성되고, 문서 레벨 geometry/스타일은
 * 동일한 `structData`로부터 주입된다. 다중 페이지가 필요해지면
 * `pages`에 페이지를 추가하는 것만으로 확장된다.
 *
 * @param structData - 지면 구조 데이터
 * @returns 단일 페이지 문서 스켈레톤 DocumentSkeleton
 *
 * @example
 * const skeleton = createDocumentSkeleton({ width: 350, height: 540, columns: [70, 70, 70, 70, 70], gap: 3 });
 * // → { width: 350, ..., pages: [{ width: 350, ..., children: [] }] }
 */
export const createDocumentSkeleton = (structData: PageStructData): DocumentSkeleton => {
  const page = createPageSkeleton(structData);
  const normalizedStyleName =
    typeof structData.styleName === "string" && structData.styleName.trim().length > 0
      ? structData.styleName.trim()
      : undefined;
  return {
    width: structData.width,
    height: structData.height,
    columns: structData.columns,
    gap: structData.gap,
    ...(structData.paddingTop !== undefined && { paddingTop: structData.paddingTop }),
    ...(structData.paddingBottom !== undefined && { paddingBottom: structData.paddingBottom }),
    ...(structData.paddingLeft !== undefined && { paddingLeft: structData.paddingLeft }),
    ...(structData.paddingRight !== undefined && { paddingRight: structData.paddingRight }),
    ...(normalizedStyleName !== undefined && { styleName: normalizedStyleName }),
    ...(structData.paragraphStyle && { paragraphStyle: structData.paragraphStyle }),
    ...(structData.textStyle && { textStyle: structData.textStyle }),
    spreadPages: 1,
    pages: [page],
  };
};

/**
 * 문서의 단일 페이지(`pages[0]`) children을 교체한 새 문서를 반환한다.
 * 원본 문서는 변경하지 않는다.
 *
 * @param doc - 대상 문서 (단일 페이지 가정)
 * @param children - 새 children 배열
 * @returns children이 교체된 새 문서
 * @throws TypeError if pages가 비어 있는 경우
 *
 * @example
 * const doc = setDocumentChildren(skeleton, headerFrames);
 */
export const setDocumentChildren = (doc: DocumentSkeleton, children: FrameData[]): DocumentSkeleton => {
  const page = doc.pages?.[0];
  if (!page) {
    throw new TypeError("DocumentSkeleton은 최소 한 개의 페이지를 포함해야 합니다.");
  }
  return { ...doc, pages: [setChildren(page, children)] };
};

/**
 * 문서의 단일 페이지(`pages[0]`) children 끝에 프레임들을 추가한 새 문서를 반환한다.
 * 원본 문서는 변경하지 않는다.
 *
 * @param doc - 대상 문서 (단일 페이지 가정)
 * @param frames - 추가할 프레임 배열
 * @returns frames가 추가된 새 문서
 * @throws TypeError if pages가 비어 있는 경우
 *
 * @example
 * const doc = appendDocumentFrames(page, [adFrame]);
 */
export const appendDocumentFrames = (doc: DocumentSkeleton, frames: FrameData[]): DocumentSkeleton => {
  const page = doc.pages?.[0];
  if (!page) {
    throw new TypeError("DocumentSkeleton은 최소 한 개의 페이지를 포함해야 합니다.");
  }
  return { ...doc, pages: [appendFrames(page, frames)] };
};
