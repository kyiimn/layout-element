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

export { GenerationGate } from "@/engine/generation-gate";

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
