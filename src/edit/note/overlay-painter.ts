import type { CursorBias } from "../core/cursor-model";
import type { CursorRect, EditableTextSurface } from "../core/editable-text-surface";

export type CursorOverlay = {
  top: number;
  left: number;
  height: number;
  visible: boolean;
};

/**
 * 커서 rect를 표면 기하에서 산출해 오버레이에 배치한다.
 *
 * 산출 rect를 반환해 호출자가 같은 엔진 기하를 **1회 산출로 재사용**하게 한다 —
 * 각주 표면은 이 rect로 커밋 textarea를 캐럿 위치에 배치해 본문과 같은 네이티브
 * 캐럿 스크롤 추적(textarea가 캐럿에 있어야 브라우저가 실제 캐럿을 들인다)을 얻는다.
 *
 * @param surface - 커서 rect(엔진 기하 환산 px)를 제공하는 표면 어댑터
 * @param overlay - 배치 대상 커서 오버레이 (좌표 필드 변이)
 * @param offset - 커서 논리 오프셋
 * @param bias - 라인 경계 소속 (`end` = 이전 라인 끝 주차)
 * @param visible - 오버레이 표시 여부
 * @returns 산출 rect. rect를 구할 수 없으면 null (호출자는 갱신 생략).
 * @throws 없음
 */
export const paintCursor = (
  surface: EditableTextSurface,
  overlay: CursorOverlay,
  offset: number,
  bias: CursorBias,
  visible: boolean,
): CursorRect | null => {
  const rect = surface.getCursorRect(offset, bias);
  if (rect === null) {
    overlay.visible = false;
    return null;
  }
  if (visible) {
    overlay.left = rect.left;
    overlay.top = rect.top;
    overlay.height = rect.height;
    overlay.visible = true;
  } else {
    overlay.visible = false;
  }
  return rect;
};
