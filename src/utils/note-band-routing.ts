import { getFootnoteBandInclusion, type FootnoteBandRoute } from "@/engine/footnote-layout";
import { resolveTextFramePpm } from "./resolve-paragraph-ppm";

/**
 * 클라이언트(뷰포트) px를 프레임 로컬 mm로 환산하는 단일 소스 (A-4 — 진입 라우팅 계약).
 *
 * 메인 텍스트 히트테스트(EDITING_TEXT.md §5.0)와 동일 공식(rect, scale, ppm)이다.
 * 각주 라우팅 진입(텍스트 프레임·표)과 각주 표면 `hitTest`가 같은 변환을 공유한다 —
 * 각 소비자는 이후 자신의 원점 오프셋(표 스트림)을 적용한다.
 */
export const clientToFrameLocalMm = (
  rect: { left: number; top: number },
  ppm: number,
  scale: number,
  clientX: number,
  clientY: number,
): { mmX: number; mmY: number } => ({
  mmX: (clientX - rect.left) / (scale * ppm),
  mmY: (clientY - rect.top) / (scale * ppm),
});

/**
 * 각주 밴드 라우팅의 DOM 변환 단일 소스 (A-4 — 진입 라우팅 계약).
 *
 * 클라이언트 좌표를 프레임 로컬 mm로 환산하고 엔진 포함 판정(`getFootnoteBandInclusion`)으로
 * 밴드 사각(컬럼 x 범위 × 블록 y 범위) 포함을 판정한다. 좌표는 전부 엔진이
 * 산출한 기하를 소비한다 — 편집 계층이 판정용 mm를 따로 계산하지 않는다.
 *
 * 텍스트 프레임 요소(포인터 라우팅)와 LayoutSelectionController의 캡처
 * 소비 예외가 같은 변환·판정을 공유한다 — 두 경로가 어긋나면 밴드 클릭이
 * 본문 진입으로 이중 소유된다(§2.10 단일 소유 규율).
 */
export const resolveNoteBandFromEvent = (
  host: {
    readonly engine?: TextFrameEngineLike;
    getBoundingClientRect(): DOMRect;
  },
  event: MouseEvent,
  scale: number,
): FootnoteBandRoute | undefined => {
  const engine = host.engine;
  if (engine === undefined) return undefined;
  const rect = host.getBoundingClientRect();
  const ppm = resolveTextFramePpm(host as unknown as HTMLElement);
  const { mmX, mmY } = clientToFrameLocalMm(rect, ppm, scale, event.clientX, event.clientY);
  return getFootnoteBandInclusion(engine as TextFrameEngineLike, mmX, mmY);
};

type TextFrameEngineLike = Parameters<typeof getFootnoteBandInclusion>[0];
