export type HostSpan<T> = {
  host: T;
  start: number;
  end: number;
};

export const findOwningHost = <T>(
  hosts: readonly HostSpan<T>[],
  offset: number,
): HostSpan<T> | null => {
  const exact = hosts.find((h) => offset >= h.start && offset < h.end);
  if (exact !== undefined) return exact;
  const last = hosts[hosts.length - 1];
  return last !== undefined && offset >= last.end ? last : null;
};
