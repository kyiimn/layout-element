import {
  getFootnoteBandInclusion,
  getFootnoteBlockHitFromPoint,
  getTableFootnoteBlockHitFromPoint,
  resolveNoteOffsetFromHit,
  type FootnoteBandRoute,
  type TableFootnoteAreaData,
} from "@/engine/footnote-layout";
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

/** 각주 히트 해석 입력 — 텍스트 프레임 채널과 표 스트림 채널이 같은 식을 공유한다. */
export type NoteHitResolutionInput = {
  rect: { left: number; top: number };
  ppm: number;
  scale: number;
  clientX: number;
  clientY: number;
  footnoteId: string;
  prefix: { noteNumberText: string; separator: string };
  chainDisplayBase: number;
} & (
  | { channel: "text"; textEngine: Parameters<typeof getFootnoteBlockHitFromPoint>[0] }
  | {
      channel: "stream";
      tableEngine: { tableFootnoteArea?: TableFootnoteAreaData };
      /** 표 스트림 glyph 원점 보정(mm) — 글리프가 프레임 콘텐츠 박스 기준이므로 차감한다. */
      originMm: { left: number; top: number };
    }
);

/**
 * 클라이언트 포인터 → 각주 note 오프셋 해석의 단일 소스.
 *
 * 진입 라우팅(텍스트 프레임·표 요소)과 표면 `hitTest`가 같은 변환·히트·오프셋
 * 환산을 공유한다. 표 스트림 채널은 프레임 콘텐츠 박스 원점을 차감한 뒤 0으로
 * 클램프한다 — 클램프가 없으면 패딩 인셋 안쪽 클릭이 음수 mm로 흘러 히트가
 * 어긋난다.
 *
 * @param input - 채널별 엔진·원점과 클라이언트 좌표
 * @returns 해석된 표시/본문 오프셋, 히트 불일치·prefix 부재면 undefined
 * @throws 없음
 */
export const resolveNoteHitFromClientPoint = (
  input: NoteHitResolutionInput,
): { displayOffset: number; noteOffset: number } | undefined => {
  const local = clientToFrameLocalMm(input.rect, input.ppm, input.scale, input.clientX, input.clientY);
  const hit = input.channel === "text"
    ? getFootnoteBlockHitFromPoint(input.textEngine, local.mmX, local.mmY)
    : getTableFootnoteBlockHitFromPoint(
        input.tableEngine,
        Math.max(0, local.mmX - input.originMm.left),
        Math.max(0, local.mmY - input.originMm.top),
      );
  return resolveNoteOffsetFromHit(hit, input.footnoteId, input.prefix, input.chainDisplayBase);
};

/**
 * 각주 밴드 포인터 라우팅(mousedown/dblclick/click)에 필요한 최소 호스트·매니저 계약.
 *
 * @property textEditMode - 텍스트 편집 모드 활성 여부
 * @property focusedNote - 현재 포커스된 각주 상태
 * @property noteEditSession - 현재 활성 각주 편집 세션
 * @property focusNote - 각주 편집 포커스 진입 메서드
 */
export type NoteBandRoutingManager<THost extends HTMLElement = HTMLElement> = {
  readonly textEditMode: boolean;
  readonly focusedNote: {
    readonly footnoteId: string;
    readonly noteOffset: number;
    readonly selection: { start: number; end: number } | null;
  } | null;
  readonly noteEditSession: {
    beginNoteDrag(
      shift: boolean,
      prevSelection: { start: number; end: number } | null,
      prevOffset?: number | null,
    ): void;
    handleNoteClick(x?: number, y?: number, shiftKey?: boolean): void;
    handleNoteDoubleClick?(): void;
  } | null;
  focusNote(footnoteId: string, noteOffset: number, hostElement: NoInfer<THost>): void;
};

/** 비-편집 모드 또는 히트 미스 시의 `footnote-click` 커스텀 이벤트 발행 단일 소스. */
export const dispatchFootnoteClickFallback = (
  host: HTMLElement,
  footnoteId: string,
  hit: { displayOffset: number; noteOffset: number } | undefined,
): void => {
  host.dispatchEvent(
    new CustomEvent("footnote-click", {
      bubbles: true,
      composed: true,
      detail: {
        footnoteId,
        ...(hit !== undefined && { displayOffset: hit.displayOffset, noteOffset: hit.noteOffset }),
      },
    }),
  );
};

/**
 * 각주 밴드 mousedown 공통 라우터 — 텍스트 프레임 밴드와 표 스트림 밴드가 공유한다.
 * @returns 비-편집 모드에서 폴백을 발행했으면 true
 */
export const routeNoteBandMouseDown = <THost extends HTMLElement>(
  host: THost,
  manager: NoteBandRoutingManager<THost>,
  footnoteId: string,
  hit: { displayOffset: number; noteOffset: number } | undefined,
  ev: MouseEvent,
): boolean => {
  if (ev.button !== 0) return false;
  ev.preventDefault();
  ev.stopPropagation();
  if (!manager.textEditMode) {
    dispatchFootnoteClickFallback(host, footnoteId, hit);
    return true;
  }
  if (hit === undefined) return false;
  const sameNote = manager.focusedNote?.footnoteId === footnoteId;
  const prevSelection = sameNote ? (manager.focusedNote?.selection ?? null) : null;
  const prevOffset = sameNote ? (manager.focusedNote?.noteOffset ?? null) : null;
  manager.focusNote(footnoteId, hit.noteOffset, host);
  manager.noteEditSession?.beginNoteDrag(ev.shiftKey, prevSelection, prevOffset);
  return false;
};

/** 각주 밴드 dblclick 공통 라우터 — 본문/표 상위 요소로 새어나가지 않도록 차단하고 네이티브 dblclick 단어 선택을 연결한다. */
export const routeNoteBandDblClick = <THost extends HTMLElement>(
  ev: MouseEvent,
  host?: THost,
  manager?: NoteBandRoutingManager<THost>,
  footnoteId?: string,
  hit?: { displayOffset: number; noteOffset: number },
): void => {
  ev.preventDefault();
  ev.stopPropagation();
  if (
    manager !== undefined
    && manager.textEditMode
    && host !== undefined
    && footnoteId !== undefined
    && hit !== undefined
  ) {
    if (!manager.focusedNote || manager.focusedNote.footnoteId !== footnoteId) {
      manager.focusNote(footnoteId, hit.noteOffset, host);
    }
    manager.noteEditSession?.handleNoteDoubleClick?.();
  }
};

/** 각주 밴드 click 공통 라우터 — jsdom 합성 click 진입 및 다중 클릭 선택을 공유 처리한다. */
export const routeNoteBandClick = <THost extends HTMLElement>(
  host: THost,
  manager: NoteBandRoutingManager<THost>,
  footnoteId: string,
  hit: { displayOffset: number; noteOffset: number } | undefined,
  ev: MouseEvent,
  pressFallbackDispatched: boolean,
): void => {
  ev.stopPropagation();
  if (manager.textEditMode) {
    if (hit === undefined) return;
    if (!manager.focusedNote || manager.focusedNote.footnoteId !== footnoteId) {
      manager.focusNote(footnoteId, hit.noteOffset, host);
    }
    manager.noteEditSession?.handleNoteClick(ev.clientX, ev.clientY, ev.shiftKey);
    return;
  }
  if (pressFallbackDispatched) return;
  dispatchFootnoteClickFallback(host, footnoteId, hit);
};

/**
 * 각주 세션의 호스트 요소가 재렌더된 직후 활성 세션을 DOM과 재동기화한다.
 * 텍스트 프레임과 표 스트림 각주 호스트가 동일한 resync 계약을 공유한다.
 */
export const resyncNoteSessionIfHost = <THost extends HTMLElement>(
  host: THost,
  manager: { noteEditSession?: { hostFrame?: unknown; resync(): void } | null } | null | undefined,
): void => {
  const session = manager?.noteEditSession;
  if (session !== null && session !== undefined && session.hostFrame === host) {
    session.resync();
  }
};
