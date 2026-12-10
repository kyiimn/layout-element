export type CommitScheduler = {
  schedule(): void;
  flush(): void;
  cancel(): void;
};

export const createCommitScheduler = (commit: () => void): CommitScheduler => {
  let rafId: number | null = null;
  const schedule = (): void => {
    if (rafId !== null) return;
    rafId = requestAnimationFrame(() => {
      rafId = null;
      commit();
    });
  };
  const flush = (): void => {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    commit();
  };
  const cancel = (): void => {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  };
  return { schedule, flush, cancel };
};
