export type HostSpan<T> = {
  host: T;
  start: number;
  end: number;
};

/**
 * 오프셋을 소유한 호스트 스팬을 찾는다.
 *
 * @param hosts - 호스트 스팬 목록
 * @param offset - 조회할 논리 오프셋
 * @returns 오프셋을 포함하는 스팬(범위 끝 이상이면 마지막 스팬), 없으면 null
 */
export const findOwningHost = <T>(
  hosts: readonly HostSpan<T>[],
  offset: number,
): HostSpan<T> | null => {
  const exact = hosts.find((h) => offset >= h.start && offset < h.end);
  if (exact !== undefined) return exact;
  const last = hosts[hosts.length - 1];
  return last !== undefined && offset >= last.end ? last : null;
};
