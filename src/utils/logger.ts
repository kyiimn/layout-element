/**
 * layout-element 내부 경량 로거 (`RULES.md#logger` 정합, DOM 비의존).
 */

export type LayoutLogger = {
  debug: (message: unknown, ...args: unknown[]) => void;
  log: (message: unknown, ...args: unknown[]) => void;
  warn: (message: unknown, ...args: unknown[]) => void;
  error: (message: unknown, ...args: unknown[]) => void;
};

export const createLogger = (context: string): LayoutLogger => {
  const prefix = `[${context}]`;
  return {
    debug: (message: unknown, ...args: unknown[]): void => {
      // eslint-disable-next-line no-console
      console.debug(prefix, message, ...args);
    },
    log: (message: unknown, ...args: unknown[]): void => {
      // eslint-disable-next-line no-console
      console.log(prefix, message, ...args);
    },
    warn: (message: unknown, ...args: unknown[]): void => {
      // eslint-disable-next-line no-console
      console.warn(prefix, message, ...args);
    },
    error: (message: unknown, ...args: unknown[]): void => {
      // eslint-disable-next-line no-console
      console.error(prefix, message, ...args);
    },
  };
};
