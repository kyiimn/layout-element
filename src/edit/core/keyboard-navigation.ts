/**
 * 키보드 내비게이션의 순수 단위 경계 (NOTE_EDITING_SHARED_MECHANISM_PLAN §6 B-2 — D3).
 *
 * 본문·각주 표면이 공유하는 "단어 경계" 판정이다. 공백을 경계로 하는 단순 단어
 * 분할이며, 더블클릭 워드 선택·Ctrl+화살표 단어 이동이 소비한다.
 */

/** 공백이 단어 경계인지. */
export const isWordBoundary = (char: string): boolean => /\s/.test(char);

/** offset이 속한 단어의 `[start, end)` 범위를 반환한다. */
export const findWordBoundaries = (content: string, offset: number): { start: number; end: number } => {
  const clamped = Math.max(0, Math.min(offset, content.length));

  if (clamped < content.length && /\s/.test(content[clamped])) {
    let end = clamped;
    while (end < content.length && /\s/.test(content[end])) end++;
    let start = clamped;
    while (start > 0 && /\s/.test(content[start - 1])) start--;
    return { start, end };
  }

  let start = clamped;
  let end = clamped;
  while (start > 0 && !isWordBoundary(content[start - 1])) start--;
  while (end < content.length && !isWordBoundary(content[end])) end++;
  return { start, end };
};
