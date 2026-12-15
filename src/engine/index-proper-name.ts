/**
 * 고유명사 성 뒤집기 색인 키 생성 (순수).
 *
 * @file src/engine/index-proper-name.ts
 */

export type ProperNameIndexKey = {
  display: string;
  sortBy: string;
};

/** "James Paul Carter" → display/sortBy "Carter, James Paul". 단일 토큰이면 null. */
export const buildProperNameIndexKey = (fullName: string): ProperNameIndexKey | null => {
  const tokens = fullName.trim().split(/\s+/).filter((t) => t.length > 0);
  if (tokens.length < 2) return null;
  const family = tokens[tokens.length - 1];
  const given = tokens.slice(0, -1).join(" ");
  if (family === undefined || given.length === 0) return null;
  const reversed = `${family}, ${given}`;
  return { display: reversed, sortBy: reversed };
};
