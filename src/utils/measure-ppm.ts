/**
 * 브라우저 DPI 측정을 통한 pixels-per-mm 산출 공용 헬퍼.
 *
 * `LayoutPageElement`/`LayoutDocumentElement`가 각자 구현하던 100mm div
 * 측정 로직을 단일 소스로 통합한다 (감사: ppm 측정 2중 복제 제거).
 *
 * @file src/utils/measure-ppm.ts
 */

import { isPositiveFiniteNumber } from "@/engine/color-resolver";

/**
 * mm 치수와 ppm을 양의 유한 픽셀(`Math.ceil(mm * ppm)`)로 변환한다.
 * 입력이 양의 유한수가 아니거나 곱셈 결과가 `Infinity`로 오버플로우하면 `undefined`를 반환한다.
 *
 * @param mm - mm 단위 치수
 * @param ppm - pixels-per-mm
 * @returns 양의 유한 정수 픽셀 값, 또는 변환 불가 시 `undefined`
 * @throws 없음
 */
export const computePositivePxFromMm = (mm: number, ppm: number): number | undefined => {
  if (!isPositiveFiniteNumber(mm) || !isPositiveFiniteNumber(ppm)) return undefined;
  const px = Math.ceil(mm * ppm);
  return isPositiveFiniteNumber(px) ? px : undefined;
};

/**
 * 브라우저 DPI를 측정하여 ppm(pixels-per-mm)을 계산한다.
 *
 * 100mm div를 DOM에 추가하고 `getBoundingClientRect()`로 픽셀 폭을 측정한다.
 *
 * @param label - 실패 시 예외 메시지에 포함할 소유 요소 이름 (예: 'LayoutPageElement')
 * @returns pixels-per-mm (px 폭 / 100)
 * @throws {Error} 측정된 ppm이 0 이하인 경우
 */
export function measurePpm(label: string): number {
  const div = document.createElement('div');
  div.style.width = '100mm';
  div.style.height = '1px';
  div.style.position = 'absolute';
  div.style.top = '-10000px';
  div.style.left = '-10000px';
  div.style.visibility = 'hidden';
  document.body.appendChild(div);
  const pxWidth100mm = div.getBoundingClientRect().width;
  document.body.removeChild(div);

  const ppm = pxWidth100mm / 100;
  if (!isPositiveFiniteNumber(ppm)) {
    throw new Error(`${label}: ppm 측정 실패 (${ppm}). 브라우저 렌더링 컨텍스트를 확인하세요.`);
  }
  return ppm;
}
