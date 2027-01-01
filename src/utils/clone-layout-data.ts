import type {
  FrameData,
  ImageData,
  TableCellData,
  TableData,
  TableRowData,
  TextData,
  TextFrameData,
} from "@/types";
import { safeDeepClonePlainValue } from "@/engine/spot-color/safe-record";
import { genUUID } from "./gen-uuid";

const clonePlainData = <T>(data: T): T => {
  const cloned = safeDeepClonePlainValue(data, "skip");
  return (cloned !== undefined ? cloned : data) as T;
};

/**
 * 프레임 데이터 서브트리를 새 요소 id로 깊게 복제한다.
 *
 * 복제 입력은 `FrameEngine.extractData`의 결과다. `children`은 자식 엔진의
 * `extractData`로 조립되므로 자손 id가 그대로 실려 있고, 루트 id만 교체하면
 * 중첩 frame·text-frame·image·table(tr/td 포함)의 id가 원본과 중복된다.
 * DOM `id` 속성, 엔진 트리 조회(`findEngineById`), `data` setter의 ID 키
 * reconcile, 직렬화 데이터가 모두 id를 키로 쓰므로 중복은 복제본을 원본과
 * 병합·소실시킨다.
 *
 * 따라서 **모든 노드**에 새 id를 발급한다 — 프레임 자체, 중첩 프레임,
 * 문단/텍스트/이미지, 테이블과 그 행·셀(셀 내부 프레임 포함). 요소 id 외의
 * 필드(내용·기하·스타일·contentUid/groupMember 등 콘텐츠 메타데이터)는
 * 그대로 보존하고, 원본 데이터는 변이하지 않는다.
 *
 * 선택적 `remap` 맵을 전달하면 각 노드의 `기존 id → 새 id` 매핑을 기록한다.
 * 스레딩(`StoryData.textFrameIds`)처럼 복제본의 id를 외부 레지스트리와 다시
 * 연결해야 할 때 사용한다. `remap`을 생략한 기존 호출부는 동작이 변하지 않는다.
 *
 * @param data - 복제할 프레임 데이터 (`extractData` 결과)
 * @param remap - `기존 id → 새 id` 매핑 기록용 맵 (선택)
 * @returns 루트와 모든 자손에 새 id가 발급된 깊은 복제본
 * @throws 없음 — 지원하지 않는 자식 타입은 컴파일 타임에 배제된다
 *
 * @example
 * ```typescript
 * const newData: FrameData = cloneFrameDataWithNewIds(frame.data);
 * parent.appendChildData(newData);
 * ```
 */
export const cloneFrameDataWithNewIds = (data: FrameData, remap?: Map<string, string>): FrameData => {
  const newId = genUUID();
  if (data.id !== undefined) remap?.set(data.id, newId);
  const { children, ...own } = data;
  const clonedOwn = clonePlainData(own);
  return {
    ...clonedOwn,
    id: newId,
    ...(children !== undefined
      ? {
          children: Array.isArray(children)
            ? children.map((child) => cloneFrameDataWithNewIds(child, remap))
            : cloneLeafDataWithNewIds(children, remap),
        }
      : {}),
  };
};

/**
 * 중첩 프레임이 아닌 자식(문단/텍스트/이미지/테이블)을 새 id로 복제한다.
 *
 * @param data - 자식 데이터
 * @param remap - `기존 id → 새 id` 매핑 기록용 맵 (선택)
 * @returns 새 id가 발급된 복제본
 * @throws 없음
 */
const cloneLeafDataWithNewIds = (
  data: TextFrameData | TextData | ImageData | TableData,
  remap?: Map<string, string>,
): TextFrameData | TextData | ImageData | TableData => {
  switch (data.type) {
    case "table":
      return cloneTableDataWithNewIds(data, remap);
    case "text-frame":
    case "text":
    case "image": {
      const newId = genUUID();
      if (data.id !== undefined) remap?.set(data.id, newId);
      return { ...clonePlainData(data), id: newId };
    }
    default:
      return assertNeverChildData(data);
  }
};

/**
 * 테이블 데이터를 새 id로 복제한다 (행·셀·셀 내부 프레임 포함).
 *
 * @param data - 테이블 데이터
 * @param remap - `기존 id → 새 id` 매핑 기록용 맵 (선택)
 * @returns 새 id가 발급된 복제본
 * @throws 없음
 */
const cloneTableDataWithNewIds = (data: TableData, remap?: Map<string, string>): TableData => {
  const newId = genUUID();
  if (data.id !== undefined) remap?.set(data.id, newId);
  const { children, ...own } = data;
  const clonedOwn = clonePlainData(own);
  return {
    ...clonedOwn,
    id: newId,
    ...(children !== undefined
      ? { children: children.map((row) => cloneTableRowWithNewIds(row, remap)) }
      : {}),
  };
};

/**
 * 테이블 행 데이터를 새 id로 복제한다.
 *
 * @param data - 행 데이터
 * @param remap - `기존 id → 새 id` 매핑 기록용 맵 (선택)
 * @returns 새 id가 발급된 복제본
 * @throws 없음
 */
const cloneTableRowWithNewIds = (data: TableRowData, remap?: Map<string, string>): TableRowData => {
  const newId = genUUID();
  if (data.id !== undefined) remap?.set(data.id, newId);
  const { children, ...own } = data;
  const clonedOwn = clonePlainData(own);
  return {
    ...clonedOwn,
    id: newId,
    children: children.map((cell) => cloneTableCellWithNewIds(cell, remap)),
  };
};

/**
 * 테이블 셀 데이터를 새 id로 복제한다 (셀 내부 프레임 서브트리 포함).
 *
 * @param data - 셀 데이터
 * @param remap - `기존 id → 새 id` 매핑 기록용 맵 (선택)
 * @returns 새 id가 발급된 복제본
 * @throws 없음
 */
const cloneTableCellWithNewIds = (data: TableCellData, remap?: Map<string, string>): TableCellData => {
  const newId = genUUID();
  if (data.id !== undefined) remap?.set(data.id, newId);
  const { children, ...own } = data;
  const clonedOwn = clonePlainData(own);
  return {
    ...clonedOwn,
    id: newId,
    children: children.map((frame) => cloneFrameDataWithNewIds(frame, remap)),
  };
};

/**
 * 자식 데이터 유니온의 컴파일 타임 소진 검사.
 *
 * 자식 타입이 추가되면 `data`가 `never`로 좁혀지지 않아 컴파일 에러가 나므로,
 * 새 컨테이너 타입의 자손 id 재발급 누락을 빌드 단계에서 차단한다.
 *
 * @param data - 소진되지 않은 자식 데이터
 * @returns 반환하지 않는다
 * @throws 지원하지 않는 자식 타입
 */
const assertNeverChildData = (data: never): never => {
  throw new Error(`cloneFrameDataWithNewIds: unsupported child data: ${JSON.stringify(data)}`);
};
