/**
 * TextFrameEngine 캐시/해시 서브모듈 — 참조 단위 캐시와 해시 키 구성.
 *
 * `text-frame-engine.ts`의 digest 직렬화 본체, 프리픽스 해시 키 구성 본체,
 * 정적 WeakMap 3종을 본문 그대로 이동한 파일이다. 해시 문자열 규칙
 * (cw:/g:/lh:/lg:/lgm:/wr:/ls:/sr:/fs:/ph:/ta:/va:/in:/hp:/ww: + 조건부
 * tf:/tc:/cr:)은 1바이트도 변경하지 않는다 — snapshot byte-identical 계약.
 * (cr:은 부모 프레임 모서리 둥글기가 있을 때만 추가된다 — 없는 문서는 기존
 * 해시와 바이트 동일.)
 *
 * 인스턴스 메모(`_lastDigestKey`/`_lastDigest`)와 인스턴스 캐시
 * (`_layoutCache`/`_parsedContentsCache`/`_prefixCache`)는 클래스에 유지된다.
 *
 * @file src/engine/paragraph-hash.ts
 */

import type { ListStyleConfig, NamedStyleDefinition, ParagraphBlockStyle, TextInlineData } from "@/types";
import { hasAtomicTokenFields } from "@/types";
import { resolveBlockTextStylePatch, resolveRunCharacterStyle } from "./style-resolver";

export const _TEXT_DIGEST_BY_REF = new WeakMap<
  object,
  { styles: readonly NamedStyleDefinition[] | undefined; paragraphs: readonly ParagraphBlockStyle[] | undefined; digest: string }
>();

export const _PLAIN_TEXT_BY_REF = new WeakMap<object, string>();

export const _PARSED_CONTENTS_BY_REF = new WeakMap<
  object,
  { styles: readonly NamedStyleDefinition[] | undefined; paragraphs: readonly ParagraphBlockStyle[] | undefined; contents: TextInlineData[][] }
>();

const pushInlineStyleSeg = (segs: string[], s: TextInlineData["textInlineStyle"]): void => {
  if (!s) return;
  segs.push(
    "s:" +
      (s.fontFamily ?? "") + "," +
      (s.fontSize ?? "") + "," +
      (s.fontStyle ?? "") + "," +
      (s.letterSpacing ?? "") + "," +
      (s.widthRatio ?? "") + "," +
      (s.spaceRatio ?? ""),
  );
};

const pushAtomicTokenSeg = (segs: string[], b: TextInlineData): void => {
  if (!hasAtomicTokenFields(b)) return;
  segs.push(
    "tok:" +
      JSON.stringify({
        v: b.variable,
        fn: b.footnoteId,
        en: b.endnoteId,
        xr: b.crossReferenceId,
        im: b.indexMarkerIds,
        ta: b.textAnchorId,
      }),
  );
};

/**
 * 인라인 콘텐츠 배열을 해시용 텍스트 직렬화 segs로 구성한다.
 */
export const textContentSegs = (
  tc: readonly (string | TextInlineData)[],
  styles?: readonly NamedStyleDefinition[],
  paragraphs?: readonly ParagraphBlockStyle[],
): string[] => {
  const segs: string[] = [];
  if (!styles && !paragraphs) {
    // 레거시 fast-path (CS-4 / PB-4: byte-identical)
    for (const block of tc) {
      if (typeof block === "string") {
        segs.push(block);
      } else {
        segs.push(block.content);
        pushInlineStyleSeg(segs, block.textInlineStyle);
        pushAtomicTokenSeg(segs, block);
      }
    }
    return segs;
  }

  let blockIdx = 0;
  let blockTextPatch = resolveBlockTextStylePatch(paragraphs?.[0], styles);
  for (const block of tc) {
    const charStyleName = typeof block === "string" ? undefined : block.characterStyleName;
    const rawStyle = typeof block === "string" ? undefined : block.textInlineStyle;
    const content = typeof block === "string" ? block : block.content;
    segs.push(content);
    if (!content.includes("\n")) {
      const resolved = resolveRunCharacterStyle(charStyleName, rawStyle, styles, blockTextPatch);
      pushInlineStyleSeg(segs, resolved);
    } else {
      const parts = content.split("\n");
      for (let i = 0; i < parts.length; i += 1) {
        if (i > 0) {
          blockIdx += 1;
          blockTextPatch = resolveBlockTextStylePatch(paragraphs?.[blockIdx], styles);
        }
        const resolved = resolveRunCharacterStyle(charStyleName, rawStyle, styles, blockTextPatch);
        pushInlineStyleSeg(segs, resolved);
      }
    }
    if (typeof block !== "string") pushAtomicTokenSeg(segs, block);
  }
  return segs;
}

/**
 * `_computePrefixHash`의 키 문자열 구성 본체 — 캐럿 이전 컬럼 글자수 비교 키.
 *
 * 측정값(plain, textContent, columnWidths, gaps, effective 스타일 등)은
 * 인자로 주입받아 기존 인라인 코드와 byte 동일한 순서·포맷으로 구성한다.
 *
 * @param m - 프리픽스 해시 측정값 묶음 (엔진 상태 파라미터 주입)
 * @returns 프리픽스 해시 문자열 (`parts.join("|")` 결과)
 * @throws 없음
 */
export const computePrefixHashKey = (m: {
  caretOffset: number;
  plainText: string;
  textContent: string | (string | TextInlineData)[];
  columnWidths: number[];
  gaps: number[];
  lineHeight: number;
  lineGap: number;
  lineGapMode: string;
  widthRatio: number;
  letterSpacing: number;
  spaceRatio: number;
  fontSize: number;
  fontFamily: string;
  parentHeight: number;
  textAlign: string;
  verticalAlign: string;
  hangingPunctuation: unknown;
  wordWrap: boolean;
  contentFrom: number;
  tailClampFrom: number;
  overlayKeys: string[];
  ownRotationKey: string;
  /** 컬럼별 본문 높이 한계(mm) — 각주 영역이 본문 하단을 점유할 때만 전달된다. */
  bodyHeightLimits?: number[] | null;
  spaceBefore?: number;
  spaceAfter?: number;
  leftIndent?: number;
  rightIndent?: number;
  firstLineIndent?: number;
  listStyle?: ListStyleConfig;
  listSeedKey?: string;
  styles?: readonly NamedStyleDefinition[];
  paragraphs?: readonly ParagraphBlockStyle[];
  paragraphBlockHashSegs?: string[];
  /**
   * 부모 프레임의 모서리 둥글기+패딩+크기 해시 키 (모서리 반경이 있을 때만
   * 비어있지 않은 문자열). 라인 코너 인셋의 배치 입력이므로 프리픽스 캐시
   * 무효화에 포함된다. 빈 문자열/undefined면 해시에 아무것도 추가하지 않는다.
   */
  cornerRadiusKey?: string;
  /**
   * 부모 프레임의 타원 shape+패딩+크기 해시 키 (타원일 때만 비어있지 않은
   * 문자열). 라인 타원 인셋의 배치 입력이므로 프리픽스 캐시 무효화에 포함된다.
   * `cornerRadiusKey`와 상호 배타(빈 문자열/undefined면 해시에 추가하지 않는다).
   */
  shapeKey?: string;
}): string => {
  const parts: string[] = [];
  const prefixText = m.plainText.slice(0, m.caretOffset);
  parts.push("pt:" + prefixText);

  const tc = m.textContent;
  if (typeof tc !== "string") {
    let consumed = 0;
    let blockIdx = 0;
    let blockTextPatch = resolveBlockTextStylePatch(m.paragraphs?.[0], m.styles);
    for (const block of tc) {
      const content = typeof block === "string" ? block : block.content;
      const blockLen = content.length;
      if (consumed >= m.caretOffset) break;
      const end = Math.min(consumed + blockLen, m.caretOffset);
      const slice = content.slice(0, end - consumed);
      parts.push(slice);
      if (typeof block !== "string") pushAtomicTokenSeg(parts, block);
      if (typeof block !== "string" || m.styles || m.paragraphs) {
        const charName = typeof block === "string" ? undefined : block.characterStyleName;
        const rawStyle = typeof block === "string" ? undefined : block.textInlineStyle;
        if (!slice.includes("\n")) {
          const s = resolveRunCharacterStyle(charName, rawStyle, m.styles, blockTextPatch);
          pushInlineStyleSeg(parts, s);
        } else {
          const segParts = slice.split("\n");
          for (let si = 0; si < segParts.length; si += 1) {
            if (si > 0) {
              blockIdx += 1;
              blockTextPatch = resolveBlockTextStylePatch(m.paragraphs?.[blockIdx], m.styles);
            }
            const s = resolveRunCharacterStyle(charName, rawStyle, m.styles, blockTextPatch);
            pushInlineStyleSeg(parts, s);
          }
        }
      }
      consumed += blockLen;
    }
  }

  for (const overlayKey of m.overlayKeys) {
    parts.push(overlayKey);
  }
  if (m.ownRotationKey) parts.push(m.ownRotationKey);

  parts.push(
    "cw:" + m.columnWidths.join(","),
    "g:" + m.gaps.join(","),
    "lh:" + m.lineHeight,
    "lg:" + m.lineGap,
    "lgm:" + m.lineGapMode,
    "wr:" + m.widthRatio,
    "ls:" + m.letterSpacing,
    "sr:" + m.spaceRatio,
    "fs:" + m.fontSize,
    "ffn:" + (m.fontFamily ?? ""),
    "ph:" + m.parentHeight,
    "ta:" + m.textAlign,
    "va:" + m.verticalAlign,
    "hp:" + JSON.stringify(m.hangingPunctuation ?? false),
    "ww:" + (m.wordWrap ?? false),
    // 부모 프레임 모서리 둥글기/타원 — 비어있지 않을 때만 추가 (기존 해시와 바이트 동일).
    ...(m.cornerRadiusKey ? ["cr:" + m.cornerRadiusKey] : [] as string[]),
    ...(m.shapeKey ? ["sh:" + m.shapeKey] : [] as string[]),
    ...((m.spaceBefore ?? 0) !== 0 ? ["sb:" + m.spaceBefore] : [] as string[]),
    ...((m.spaceAfter ?? 0) !== 0 ? ["sa:" + m.spaceAfter] : [] as string[]),
    ...((m.leftIndent ?? 0) !== 0 ? ["li:" + m.leftIndent] : [] as string[]),
    ...((m.rightIndent ?? 0) !== 0 ? ["ri:" + m.rightIndent] : [] as string[]),
    ...((m.firstLineIndent ?? 0) !== 0 ? ["fli:" + m.firstLineIndent] : [] as string[]),
    ...(m.listStyle !== undefined ? ["ls:" + JSON.stringify(m.listStyle)] : [] as string[]),
    ...(m.listSeedKey !== undefined ? ["lseed:" + m.listSeedKey] : [] as string[]),
    ...(m.paragraphBlockHashSegs ?? []),
    ...(m.contentFrom > 0 ? ["tf:" + m.contentFrom] : [] as string[]),
    ...(m.tailClampFrom >= 0 ? ["tc:" + m.tailClampFrom] : [] as string[]),
    ...((m.bodyHeightLimits?.length ?? 0) > 0
      ? ["fbl:" + m.bodyHeightLimits!.map((v) => Math.round(v * 1e6) / 1e6).join(",")]
      : [] as string[]),
  );

  return parts.join("|");
}

/**
 * 오버랩 요소 해시 키 배열 구성기 — `_computeLayoutInputHash`의 키 부분
 * 문자열 추출 (`overlayKeysFor(els, pAbsLeft, pAbsTop): string[]`).
 *
 * 개별 키 생성 로직(`overlayHashKey`)의 소유자는 `paragraph-overlap.ts`이며,
 * 엔진은 `overlayKeysFor(els, (el) => this._overlayHashKey(el, ...))`로
 * 위임자를 주입한다 — 해시 모듈은 키 배열 구성만 담당한다.
 *
 * @param els - 오버랩 프레임 엔진 배열
 * @param keyFn - 개별 오버랩 요소의 해시 키 생성기 (엔진 위임)
 * @returns 오버랩 요소 해시 키 배열
 * @throws 없음
 */
export function overlayKeysFor<T>(els: readonly T[], keyFn: (el: T) => string): string[] {
  const keys: string[] = [];
  for (const el of els) {
    keys.push(keyFn(el));
  }
  return keys;
}