/**
 * 공통 별색 엔진 진입점.
 *
 * Layer 0(safe-record) → Layer 1(plate-identity) → 스와치/잉크 파사드 →
 * 순수 표면 페인트 엔진을 단일 barrel로 노출한다. DOM/ColorRegistry 의존은 0건이다.
 *
 * @file src/engine/spot-color/index.ts
 */

export * from "./safe-record";
export * from "./plate-identity";
export * from "./mixed-ink-rules";
export * from "./swatch-ink-engine";
export * from "./surface-paint-engine";
