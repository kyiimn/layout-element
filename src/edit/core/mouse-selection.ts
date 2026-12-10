export type ClickCounter = {
  record(): number;
  reset(): void;
};

export const createClickCounter = (timeoutMs: number): ClickCounter => {
  let count = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const record = (): number => {
    count++;
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      count = 0;
      timer = null;
    }, timeoutMs);
    return count;
  };
  const reset = (): void => {
    count = 0;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
  return { record, reset };
};
