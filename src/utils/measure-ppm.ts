/**
 * 브라우저 DPI 측정을 통한 pixels-per-mm 산출 공용 헬퍼.
 *
 * `LayoutPageElement`/`LayoutDocumentElement`가 각자 구현하던 100mm div
 * 측정 로직을 단일 소스로 통합한다 (감사: ppm 측정 2중 복제 제거).
 *
 * @file src/utils/measure-ppm.ts
 */

import { isPositiveFiniteNumber } from "@/engine/spot-color/safe-record";

export { computePositivePxFromMm } from "@/engine/spot-color/safe-record";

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
