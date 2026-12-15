/**
 * 결정론적 32비트 FNV-1a 해시(hex) — 장문 생성 스토리·인스턴스 ID 발급의 단일 소스.
 *
 * @file src/engine/id-hash.ts
 */
export const fnv1aHex = (input: string): string => {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
};
