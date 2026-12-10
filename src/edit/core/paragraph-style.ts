import type { ParagraphBlockStyle } from "@/types";

/**
 * 문단 스타일 명령의 순수 블록 조작 (NOTE_EDITING_SHARED_MECHANISM_PLAN §6 B-2 — D13).
 *
 * 본문·각주 표면이 공유하는 "문단 블록 배열에 [startBlock..endBlock] 오버레이를
 * 적용"하는 단일 소스다. 문단 경계 산정(`getBlockRangeForOffsets`·`getBlockIndexAtPlainOffset`)
 * 은 run-map이 소유하고, 이 모듈은 그 경계 위에 스타일 patch·명명 스타일을 적용하는
 * 배열 변환을 소유한다. 원본 블록을 변이하지 않는다.
 */

/** [startBlock..endBlock] 블록에 오버레이를 적용한 새 문단 블록 배열을 만든다. */
export const applyParagraphBlockOverlay = (
  existing: readonly ParagraphBlockStyle[] | undefined,
  totalBlocks: number,
  startBlock: number,
  endBlock: number,
  overlay: (block: ParagraphBlockStyle) => void,
): ParagraphBlockStyle[] => {
  const src = existing ?? [];
  const arr: ParagraphBlockStyle[] = [];
  for (let i = 0; i < totalBlocks; i++) {
    const block = src[i] ? { ...src[i] } : {};
    if (i >= startBlock && i <= endBlock) overlay(block);
    arr.push(block);
  }
  return arr;
};
