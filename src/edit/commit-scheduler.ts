export type CommitScheduler = {
  schedule(): void;
  flush(): boolean;
  cancel(): void;
};

export const createCommitScheduler = (commit: () => void): CommitScheduler => {
  let rafId: number | null = null;
  const schedule = (): void => {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
    }
    rafId = requestAnimationFrame(() => {
      rafId = null;
      commit();
    });
  };
  const flush = (): boolean => {
    if (rafId === null) return false;
    cancelAnimationFrame(rafId);
    rafId = null;
    commit();
    return true;
  };
  const cancel = (): void => {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  };
  return { schedule, flush, cancel };
};
