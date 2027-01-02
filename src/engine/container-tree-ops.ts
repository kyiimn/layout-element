/**
 * 컨테이너 트리 연산 SSOT (리프 모듈 — 클래스 값 import 금지, DOM-free).
 *
 * 해결하는 4종 실버그:
 * 1) PageEngine.reparentFrameEngine(frame, frameParent)의 _childEngines 푸시 및 _generation 갱신 누락
 * 2) FrameEngine/PageEngine.appendChildFrameEngine의 oldParent === this 시 중복 푸시
 * 3) FrameEngine.reparentFrameEngine의 oldParent !== this 시 oldParent dirty/generation 미갱신
 * 4) TableCellEngine.set frameEngine의 oldParent._frameEngine 직접 변이 시 dirty/generation 미갱신
 *
 * @file src/engine/container-tree-ops.ts
 */

const MAX_TREE_DEPTH = 256;

export interface TreeFrameLike<TData extends { id?: string } = { id?: string }> {
  parent: unknown;
  readonly data: TData;
}

export interface TreeFrameContainerLike<
  TFrame extends TreeFrameLike = TreeFrameLike,
> {
  readonly childEngines: readonly unknown[];
  _removeFrameDataFromChildren(frameId: string): void;
  _appendChildFrameData(frameData: TFrame["data"]): void;
  _markDirtyAndBumpGeneration(): void;
  _setChildEngines(next: unknown[]): void;
}

export interface TreePageContainerLike<
  TFrame extends TreeFrameLike = TreeFrameLike,
> {
  readonly childFrameEngines: readonly TFrame[];
  _removeFrameDataFromChildren(frameId: string): void;
  _appendChildFrameData(frameData: TFrame["data"]): void;
  _markDirtyAndBumpGeneration(): void;
  _setChildFrameEngines(next: TFrame[]): void;
}

export interface TreeTableCellContainerLike<
  TFrame extends TreeFrameLike = TreeFrameLike,
> {
  readonly parentFrame: TFrame | null | undefined;
  readonly frameEngine: TFrame | null;
  _detachFrameEngineWithoutReparent(frame: TFrame): void;
  _attachFrameEngineDirect(frame: TFrame): void;
}

export interface ContainerTreeGuards<
  TFrame extends TreeFrameLike,
  TFrameContainer extends TreeFrameContainerLike<TFrame>,
  TPageContainer extends TreePageContainerLike<TFrame>,
  TTableCellContainer extends TreeTableCellContainerLike<TFrame>,
> {
  isFrameContainer(node: unknown): node is TFrameContainer;
  isPageContainer(node: unknown): node is TPageContainer;
  isTableCellContainer(node: unknown): node is TTableCellContainer;
}

/**
 * 시작 부모 노드로부터 조상 체인을 따라 소유 Page 컨테이너를 찾는다.
 * 순환 참조가 있는 비정상 트리에서도 `MAX_TREE_DEPTH`에서 중단해 무한루프를 방지한다.
 *
 * @param startParent - 탐색 시작 부모 노드
 * @param guards - 컨테이너 타입 가드 묶음
 * @returns 소유 Page 컨테이너 또는 `null`
 * @throws 없음
 */
export function findOwningPageEngine<
  TFrame extends TreeFrameLike,
  TFrameContainer extends TreeFrameContainerLike<TFrame>,
  TPageContainer extends TreePageContainerLike<TFrame>,
  TTableCellContainer extends TreeTableCellContainerLike<TFrame>,
>(
  startParent: unknown,
  guards: ContainerTreeGuards<TFrame, TFrameContainer, TPageContainer, TTableCellContainer>,
): TPageContainer | null {
  let current: unknown = startParent;
  for (let depth = 0; depth < MAX_TREE_DEPTH; depth++) {
    if (guards.isPageContainer(current)) {
      return current;
    }
    if (guards.isFrameContainer(current)) {
      current = (current as unknown as { parent?: unknown }).parent;
      continue;
    }
    if (guards.isTableCellContainer(current)) {
      const owner = current.parentFrame;
      if (!owner) return null;
      current = owner.parent;
      continue;
    }
    return null;
  }
  return null;
}

/**
 * 지정된 이전 부모 컨테이너에서 프레임을 분리하고, 실제 제거가 발생하면 dirty/generation을 갱신한다.
 *
 * @param frame - 분리할 프레임
 * @param oldParent - 기존 부모 컨테이너
 * @param guards - 컨테이너 타입 가드 묶음
 * @param options - `removeData` 기본 `true` (데이터 목록에서도 id 기준 제거 여부)
 * @returns 엔진 트리에서 실제로 제거되었으면 `true`
 * @throws 없음
 */
export function detachFrameFromContainer<
  TFrame extends TreeFrameLike,
  TFrameContainer extends TreeFrameContainerLike<TFrame>,
  TPageContainer extends TreePageContainerLike<TFrame>,
  TTableCellContainer extends TreeTableCellContainerLike<TFrame>,
>(
  frame: TFrame,
  oldParent: unknown,
  guards: ContainerTreeGuards<TFrame, TFrameContainer, TPageContainer, TTableCellContainer>,
  options?: { removeData?: boolean },
): boolean {
  const removeData = options?.removeData ?? true;
  if (guards.isFrameContainer(oldParent)) {
    const idx = oldParent.childEngines.indexOf(frame);
    const removed = idx >= 0;
    if (removed) {
      oldParent._setChildEngines(oldParent.childEngines.filter((_, i) => i !== idx));
    }
    if (removeData && frame.data.id) {
      oldParent._removeFrameDataFromChildren(frame.data.id);
    }
    if (removed) {
      oldParent._markDirtyAndBumpGeneration();
    }
    return removed;
  }
  if (guards.isPageContainer(oldParent)) {
    const idx = oldParent.childFrameEngines.indexOf(frame);
    const removed = idx >= 0;
    if (removed) {
      oldParent._setChildFrameEngines(oldParent.childFrameEngines.filter((_, i) => i !== idx));
    }
    if (removeData && frame.data.id) {
      oldParent._removeFrameDataFromChildren(frame.data.id);
    }
    if (removed) {
      oldParent._markDirtyAndBumpGeneration();
    }
    return removed;
  }
  if (guards.isTableCellContainer(oldParent)) {
    if (oldParent.frameEngine === frame) {
      oldParent._detachFrameEngineWithoutReparent(frame);
      return true;
    }
    return false;
  }
  return false;
}

/**
 * 프레임을 대상 컨테이너에 추가한다. 동일 부모에 이미 속해 있으면 멱등하게 반환한다(Bug #2).
 * 다른 부모에 속해 있던 프레임은 기존 부모의 엔진·데이터·dirty/generation을 모두 갱신한 뒤 이동한다.
 *
 * @param frame - 추가할 프레임
 * @param targetContainer - 대상 부모 컨테이너
 * @param guards - 컨테이너 타입 가드 묶음
 * @throws 없음
 */
export function appendFrameToContainer<
  TFrame extends TreeFrameLike,
  TFrameContainer extends TreeFrameContainerLike<TFrame>,
  TPageContainer extends TreePageContainerLike<TFrame>,
  TTableCellContainer extends TreeTableCellContainerLike<TFrame>,
>(
  frame: TFrame,
  targetContainer: TFrameContainer | TPageContainer | TTableCellContainer,
  guards: ContainerTreeGuards<TFrame, TFrameContainer, TPageContainer, TTableCellContainer>,
): void {
  if (frame.parent === targetContainer) {
    if (guards.isFrameContainer(targetContainer) && targetContainer.childEngines.includes(frame)) {
      return;
    }
    if (guards.isPageContainer(targetContainer) && targetContainer.childFrameEngines.includes(frame)) {
      return;
    }
    if (guards.isTableCellContainer(targetContainer) && targetContainer.frameEngine === frame) {
      return;
    }
  } else if (frame.parent != null) {
    detachFrameFromContainer(frame, frame.parent, guards, { removeData: true });
  }

  frame.parent = targetContainer;

  if (guards.isFrameContainer(targetContainer)) {
    targetContainer._setChildEngines([...targetContainer.childEngines, frame]);
    targetContainer._appendChildFrameData(frame.data);
    targetContainer._markDirtyAndBumpGeneration();
  } else if (guards.isPageContainer(targetContainer)) {
    targetContainer._setChildFrameEngines([...targetContainer.childFrameEngines, frame]);
    targetContainer._appendChildFrameData(frame.data);
    targetContainer._markDirtyAndBumpGeneration();
  } else if (guards.isTableCellContainer(targetContainer)) {
    targetContainer._attachFrameEngineDirect(frame);
  }
}

/**
 * 프레임을 새 부모 컨테이너로 이동(reparent)한다.
 * `appendFrameToContainer`에 위임해 양쪽 컨테이너의 정합성과 멱등성을 단일 경로로 보장한다.
 *
 * @param frame - 이동할 프레임
 * @param newParent - 대상 부모 컨테이너
 * @param guards - 컨테이너 타입 가드 묶음
 * @throws 없음
 */
export function reparentFrameBetweenContainers<
  TFrame extends TreeFrameLike,
  TFrameContainer extends TreeFrameContainerLike<TFrame>,
  TPageContainer extends TreePageContainerLike<TFrame>,
  TTableCellContainer extends TreeTableCellContainerLike<TFrame>,
>(
  frame: TFrame,
  newParent: TFrameContainer | TPageContainer | TTableCellContainer,
  guards: ContainerTreeGuards<TFrame, TFrameContainer, TPageContainer, TTableCellContainer>,
): void {
  appendFrameToContainer(frame, newParent, guards);
}
