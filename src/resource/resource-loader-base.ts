/**
 * 비동기 리소스 로더의 공통 기반 유틸리티.
 *
 * `FontLoader`/`ColorRegistry`가 공유하던 세대(generation) 추적과
 * JSON 리소스 fetch 보일러플레이트를 단일 진실 공급원으로 통합한다.
 * `GenerationGate`는 동시 호출된 비동기 `init()` 중 오래된 호출이
 * 최신 상태를 덮어쓰지 못하게 막고, `loadJsonResource`는 커스텀 로더를
 * 우선하면서 기본 `fetch` 경로의 `res.ok` 검사와 오류 정규화를 담당한다.
 *
 * @file src/resource/resource-loader-base.ts
 */

/**
 * 비동기 작업의 세대(generation)를 추적하는 게이트.
 *
 * `init()`처럼 여러 번 겹쳐 호출될 수 있는 비동기 작업에서, 각 호출이
 * 시작 시점에 세대 번호를 발급받아 완료 시점에 자신이 여전히 최신
 * 세대인지 확인하도록 한다. 더 새로운 호출이 들어오면 이전 호출의
 * 결과 쓰기를 무시해 stale 상태 덮어쓰기(경합)를 차단한다.
 *
 * @example
 * ```ts
 * const gate = new GenerationGate();
 * async function run() {
 *   const gen = gate.next();
 *   const data = await load();
 *   if (!gate.isCurrent(gen)) return; // superseded
 *   commit(data);
 * }
 * ```
 */
export class GenerationGate {
  private _generation = 0;

  /**
   * 새 세대 번호를 발급한다.
   *
   * 단조 증가하며, 각 비동기 호출은 반환값을 자신의 세대 식별자로
   * 보관했다가 완료 시 `isCurrent()`로 최신 여부를 확인한다.
   *
   * @returns 증가된 세대 번호 (1부터 시작)
   */
  next(): number {
    this._generation += 1;
    return this._generation;
  }

  /**
   * 주어진 세대 번호가 현재 세대인지 확인한다.
   *
   * @param gen - 발급받았던 세대 번호
   * @returns 현재 세대와 일치하면 `true`
   */
  isCurrent(gen: number): boolean {
    return gen === this._generation;
  }

  /**
   * 현재 세대를 무효화한다 (세대 번호를 증가시킨다).
   *
   * 이후 `isCurrent()` 호출은 이전에 발급된 모든 번호에 대해
   * `false`를 반환한다.
   */
  invalidate(): void {
    this._generation += 1;
  }
}

/**
 * JSON 리소스를 로드한다.
 *
 * `customLoader`가 제공되면 이를 우선 사용하고, 없으면 기본 `fetch(url)`
 * 경로를 사용한다. fetch 경로는 `res.ok`를 검사해 실패 시 `errorMessage`를
 * 담은 `Error`를 던지고, 파싱·네트워크 오류도 동일한 메시지로 정규화한다.
 * 로그 출력은 수행하지 않는다(호출부가 로깅한다).
 *
 * @param url - 기본 `fetch` 대상 URL
 * @param customLoader - 우선 사용할 커스텀 로더 (생략 시 `fetch`)
 * @param errorMessage - fetch 실패 시 던질 오류 메시지 (기본 `"server connection error"`)
 * @returns 파싱된 JSON 리소스
 * @throws {Error} fetch가 `res.ok`가 아니거나 파싱·네트워크 실패 시
 */
export async function loadJsonResource<T>(
  url: string,
  customLoader?: () => Promise<T>,
  errorMessage = "server connection error",
): Promise<T> {
  if (customLoader) {
    return customLoader();
  }

  try {
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(errorMessage);
    }
    const json = (await res.json()) as T;
    return json;
  } catch (e) {
    throw new Error(errorMessage);
  }
}
