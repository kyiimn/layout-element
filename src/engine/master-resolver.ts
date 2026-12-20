import type { DocumentData } from "../types/layout/document.type";
import type { FrameData } from "../types/layout/frame.type";
import type { MasterPageData, PageVariableContext, TextVariableKind } from "../types/layout/master-page.type";
import type { PageData } from "../types/layout/page.type";
import type { TextInlineData } from "../types/layout/text/text-inline.type";
import { INLINE_MARKER_SENTINEL } from "../constants/defaults";
import { buildRowTable } from "./cross-page-geometry";

/**
 * `masterId`부터 `basedOnMasterId` 체인을 거슬러 올라가
 * **[루트 조상 마스터, ..., 자기 자신]** 순서의 배열을 반환한다.
 *
 * 사이클이나 존재하지 않는 ID는 `visited` 셋으로 방어한다.
 */
export const resolveMasterChain = (
  masters: ReadonlyArray<MasterPageData>,
  masterId: string | undefined,
): MasterPageData[] => {
  if (!masterId || masters.length === 0) return [];
  const byId = new Map(masters.map((m) => [m.id, m]));
  const chain: MasterPageData[] = [];
  const visited = new Set<string>();
  let currId: string | undefined = masterId;
  while (currId !== undefined && !visited.has(currId)) {
    const master = byId.get(currId);
    if (!master) break;
    visited.add(currId);
    chain.push(master);
    currId = master.basedOnMasterId;
  }
  chain.reverse();
  return chain;
};

/**
 * 마스터 페이지에서 스프레드 슬롯 위치(`slotPos`)에 대응하는 슬롯 `PageData`를 선택한다.
 *
 * - 단면 마스터(`pages.length === 1`): 슬롯 위치와 무관하게 `pages[0]` 반환
 * - 펼침면 마스터(`pages.length >= 2`): `slotPos`에 해당하는 슬롯(0=좌, 1=우) 반환
 */
export const pickMasterSlotPage = (
  master: MasterPageData,
  slotPos: number,
): PageData | undefined => {
  if (master.pages.length === 0) return undefined;
  if (master.pages.length === 1) return master.pages[0];
  const clamped = Math.min(Math.max(0, Math.floor(slotPos)), master.pages.length - 1);
  return master.pages[clamped];
};

const cloneProjectedContent = (
  children: FrameData["children"],
  pageId: string,
  inheritedLayer: 'underlay' | 'overlay',
  inheritedAllowOverride: boolean,
): FrameData["children"] => {
  if (children === undefined) return undefined;
  if (Array.isArray(children)) {
    return children.map((child, idx) =>
      cloneAsProjectedMasterFrame(child, pageId, inheritedLayer, idx, inheritedAllowOverride),
    );
  }
  const cloned = { ...children };
  if ('id' in cloned && typeof cloned.id === 'string' && cloned.id.length > 0) {
    cloned.id = `masterproj:${pageId}:${cloned.id}`;
  }
  if (cloned.type === 'table' && Array.isArray(cloned.children)) {
    cloned.children = cloned.children.map((row) => ({
      ...row,
      children: row.children.map((cell) => ({
        ...cell,
        ...(cell.children && {
          children: cell.children.map((cf, idx) =>
            cloneAsProjectedMasterFrame(cf, pageId, inheritedLayer, idx, inheritedAllowOverride),
          ),
        }),
      })),
    }));
  }
  return cloned;
};

const cloneAsProjectedMasterFrame = (
  frame: FrameData,
  pageId: string,
  inheritedLayer: 'underlay' | 'overlay',
  anonIdx = 0,
  inheritedAllowOverride = true,
): FrameData => {
  const originId = frame.id ?? `anon-${anonIdx}`;
  const layer: 'underlay' | 'overlay' = frame.masterLayer === 'overlay' ? 'overlay' : inheritedLayer;
  const effectiveAllowOverride =
    frame.primaryFlow !== undefined
      ? inheritedAllowOverride
      : inheritedAllowOverride && frame.allowMasterOverride !== false;
  const projectedChildren = cloneProjectedContent(frame.children, pageId, layer, effectiveAllowOverride);
  return {
    ...frame,
    id: `masterproj:${pageId}:${originId}`,
    lock: true,
    masterOriginId: originId,
    _masterProjected: true,
    masterLayer: layer,
    ...(!effectiveAllowOverride && { allowMasterOverride: false }),
    ...(frame.primaryFlow !== undefined && { primaryFlow: frame.primaryFlow }),
    ...(projectedChildren !== undefined && { children: projectedChildren }),
  };
};

/**
 * 마스터 상속 체인(`basedOnMasterId`)을 루트부터 순회하며 지정된 슬롯 위치(`slotPos`)의
 * 유효 마스터 원본 프레임 목록(자식 마스터의 `overriddenMasterFrameIds` 제외 포함)을 수집한다.
 *
 * `projectMasterFramesForPage`와 호스트 Override/Reapply 연산의 단일 진실 공급원(SSOT)이다.
 */
export const collectEffectiveMasterFramesForSlot = (
  masters: ReadonlyArray<MasterPageData>,
  masterId: string | undefined,
  slotPos: number,
): FrameData[] => {
  const chain = resolveMasterChain(masters, masterId);
  if (chain.length === 0) return [];

  let accumulated: FrameData[] = [];
  for (const master of chain) {
    const slotPage = pickMasterSlotPage(master, slotPos);
    if (!slotPage) continue;
    if (slotPage.overriddenMasterFrameIds && slotPage.overriddenMasterFrameIds.length > 0) {
      const slotOverridden = new Set(slotPage.overriddenMasterFrameIds);
      accumulated = accumulated.filter((f) => !f.id || !slotOverridden.has(f.id));
    }
    if (slotPage.children && slotPage.children.length > 0) {
      accumulated.push(...slotPage.children);
    }
  }

  return accumulated;
};

/**
 * 특정 일반 페이지에 투영될 마스터 프레임 목록을 산출한다.
 *
 * 다단계 상속(`basedOnMasterId`)을 루트부터 순회하며 프레임을 누적하고,
 * 각 마스터 슬롯 및 대상 페이지의 `overriddenMasterFrameIds`/`detachedMasterFrameIds`에 포함된 프레임을 제외한 뒤
 * 결정론적 ID(`masterproj:{pageId}:{originId}`)와 `_masterProjected: true`, `lock: true`를 부여해 반환한다.
 */
export const projectMasterFramesForPage = (params: {
  pageId: string;
  masterId: string | undefined;
  overriddenMasterFrameIds: ReadonlyArray<string> | undefined;
  detachedMasterFrameIds?: ReadonlyArray<string> | undefined;
  slotPos: number;
  masters: ReadonlyArray<MasterPageData>;
}): FrameData[] => {
  const { pageId, masterId, overriddenMasterFrameIds, detachedMasterFrameIds, slotPos, masters } = params;
  const accumulated = collectEffectiveMasterFramesForSlot(masters, masterId, slotPos);
  if (accumulated.length === 0) return [];

  const pageSuppressed = new Set<string>([
    ...(overriddenMasterFrameIds ?? []),
    ...(detachedMasterFrameIds ?? []),
  ]);
  const surviving = pageSuppressed.size > 0
    ? accumulated.filter((f) => !f.id || !pageSuppressed.has(f.id))
    : accumulated;

  return surviving.map((frame, idx) => cloneAsProjectedMasterFrame(frame, pageId, 'underlay', idx, true));
};

/** 변수 토큰이 확정된 인라인 아이템 — `variable`이 반드시 지정되어 있다. */
export type VariableToken = TextInlineData & { variable: TextVariableKind };

const isVariableToken = (item: string | TextInlineData | null): item is VariableToken =>
  typeof item === 'object' && item !== null && item.variable !== undefined;

const hasVariableToken = (content: ReadonlyArray<string | TextInlineData>): boolean =>
  content.some((item) => isVariableToken(item));

/**
 * 변수 토큰의 치환 결과가 빈 문자열일 때의 표시 문자열.
 *
 * 빈 값은 "보이지 않지만 본문에 존재하는 토큰"이어야 한다. 엔진이 조판·인쇄에서 0폭으로
 * 처리하는 센티넬을 쓰면 화면·PDF에는 아무것도 그리지 않으면서 편집 파이프라인이 다른
 * 원자 토큰과 동일하게 보존한다. 빈 문자열을 그대로 두면 0길이 토큰이 되어 다음
 * 입력·삭제·정규화에서 토큰이 소실된다(빈 필드·빈 섹션명 자리표시자 유실).
 *
 * @param value - 문맥에서 해석된 변수 값
 * @returns 비어 있지 않으면 `value`, 빈 문자열이면 0폭 센티넬
 * @throws 없음
 */
const toVariableDisplay = (value: string): string => (value.length > 0 ? value : INLINE_MARKER_SENTINEL);

/**
 * 인라인 콘텐츠의 변수 토큰 원본 `content`를 저장용 정규 플레이스홀더로 정규화한다.
 *
 * 변수 토큰의 `content`는 사용자가 입력한 본문이 아니라 문맥에서 매번 유도되는 표시 값이다.
 * 원본에는 항상 정규 플레이스홀더(`#`·`##`·`§`·`«필드명»`)만 남겨야 편집 레이어가 치환된
 * 표시 값(레코드 값 등)을 기록한 뒤에도 미리보기 해제 시 자리표시자로 복원되고 직렬화가
 * 흔들리지 않는다.
 *
 * @param content - 정규화할 인라인 콘텐츠 (변경하지 않음)
 * @returns 변수 토큰의 `content`가 정규 플레이스홀더로 바뀐 새 배열. 변수 토큰이 없으면 `content` 참조 그대로
 * @throws 없음
 */
export const canonicalizeVariableRuns = (
  content: string | (string | TextInlineData)[],
): string | (string | TextInlineData)[] => {
  if (typeof content === 'string' || !hasVariableToken(content)) {
    return content;
  }
  return content.map((item) =>
    isVariableToken(item)
      ? { ...item, content: canonicalizeVariablePlaceholder(item.variable, item.dataFieldName) }
      : item,
  );
}

/**
 * `TextFrameData.content` 내 동적 변수 토큰(`variable`)을 페이지 문맥 값으로 치환한다.
 *
 * - `variable` 런이 하나도 없으면 **원본 배열 참조를 그대로** 반환하여 `WeakMap` 캐시를 보존한다.
 * - 치환 결과가 빈 문자열이면 0폭 센티널로 방출한다 — 보이지 않는 토큰으로 본문에 남는다.
 *
 * @param content - 원본 인라인 콘텐츠 (변경하지 않음)
 * @param ctx - 페이지 변수 문맥. `undefined`면 치환하지 않는다
 * @returns 치환된 인라인 콘텐츠. 치환 대상이 없으면 `content` 참조 그대로
 * @throws 없음
 */
export const resolveContentVariables = (
  content: string | (string | TextInlineData)[] | undefined,
  ctx: PageVariableContext | undefined,
): string | (string | TextInlineData)[] | undefined => {
  if (content === undefined || typeof content === 'string' || ctx === undefined) {
    return content;
  }
  if (!hasVariableToken(content)) return content;

  return content.map((item) => (isVariableToken(item) ? resolveVariableToken(item, ctx) : item));
};

const resolveVariableToken = (item: VariableToken, ctx: PageVariableContext): TextInlineData => {
  if (item.variable === 'dataField') {
    // 활성 레코드가 없으면 자리표시자를 유지한다 (InDesign 미리보기 OFF와 동일).
    const record = ctx.dataRecord;
    if (record === undefined) return item;
    return { ...item, content: toVariableDisplay(record[item.dataFieldName ?? ''] ?? '') };
  }
  const resolved =
    item.variable === 'pageNumber'
      ? ctx.pageNumber
      : item.variable === 'pageCount'
        ? ctx.pageCount
        : item.variable === 'chapterNumber'
          ? (ctx.chapterNumber ?? '')
          : ctx.sectionName;
  return {
    ...item,
    content: toVariableDisplay(resolved),
  };
};

/**
 * 변수 토큰 1건의 표시 문자열을 반환한다 — 편집 레이어의 토큰 삽입 경로용 단일 소스.
 *
 * 삽입 시 사용하는 표시 문자열은 화면 치환과 같은 규칙(레코드 없음 → 자리표시자, 빈 값 → 0폭
 * 센티넬)이어야 삽입 직후의 커서 오프셋이 화면 텍스트와 어긋나지 않는다.
 *
 * @param item - 변수 토큰 (`content`는 정규 플레이스홀더)
 * @param ctx - 페이지 변수 문맥. `undefined`면 치환하지 않는다
 * @returns 치환된 표시 문자열. 문맥이 없으면 `item.content`
 * @throws 없음
 */
export const resolveVariableTokenDisplay = (
  item: VariableToken,
  ctx: PageVariableContext | undefined,
): string => (ctx === undefined ? item.content : resolveVariableToken(item, ctx).content);

const DATA_FIELD_PLACEHOLDER_OPEN = '«';
const DATA_FIELD_PLACEHOLDER_CLOSE = '»';

/**
 * 변수 토큰 종류별 저장용 플레이스홀더 문자열을 반환한다.
 * 페이지 번호가 바뀌어도 직렬화된 원본 `TextFrameData`가 불필요하게 흔들리지 않도록 한다.
 */
export const canonicalizeVariablePlaceholder = (
  kind: TextVariableKind,
  fieldName?: string,
): string => {
  switch (kind) {
    case 'pageNumber':
      return '#';
    case 'pageCount':
      return '##';
    case 'sectionName':
      return '§';
    case 'chapterNumber':
      return '¶';
    case 'dataField':
      return fieldName ? `${DATA_FIELD_PLACEHOLDER_OPEN}${fieldName}${DATA_FIELD_PLACEHOLDER_CLOSE}` : '';
  }
};

/**
 * `PageVariableContext`에서 토큰 종류별 표시 값을 추출한다.
 * `'dataField'`는 편집 레이어 `insertTextVariable` 경로에서 지원하지 않으므로 `undefined`를 반환한다
 * (데이터 필드 삽입은 호스트가 별도 API로 제공).
 */
export const resolveVariableContextValue = (
  ctx: PageVariableContext | undefined,
  kind: TextVariableKind,
): string | undefined => {
  if (ctx === undefined) return undefined;
  switch (kind) {
    case 'pageNumber':
      return ctx.pageNumber;
    case 'pageCount':
      return ctx.pageCount;
    case 'sectionName':
      return ctx.sectionName;
    case 'chapterNumber':
      return ctx.chapterNumber ?? '';
    case 'dataField':
      return undefined;
  }
};

/**
 * `rootMasterId` 자신과 `basedOnMasterId`로 상속된 모든 하위 마스터 ID 집합을 반환한다.
 */
export const collectDescendantMasterIds = (
  masters: ReadonlyArray<MasterPageData>,
  rootMasterId: string,
): Set<string> => {
  const result = new Set<string>([rootMasterId]);
  let added = true;
  while (added) {
    added = false;
    for (const m of masters) {
      if (m.basedOnMasterId && result.has(m.basedOnMasterId) && !result.has(m.id)) {
        result.add(m.id);
        added = true;
      }
    }
  }
  return result;
};

/**
 * 문서 내 각 일반 페이지의 스프레드 슬롯 위치(`pageId → slotPos`) 맵을 계산한다.
 */
export const resolvePageSlotPosMap = (doc: DocumentData): Map<string, number> => {
  const pages = doc.pages ?? [];
  const table = buildRowTable(
    {
      width: doc.width,
      height: doc.height,
      spread: doc.spreadPages ?? 1,
      ...(doc.slotMode !== undefined && { slotMode: doc.slotMode }),
    },
    pages,
  );
  const slotPosByPageId = new Map<string, number>();
  for (const entry of table.values()) {
    const page = pages[entry.pageIndex];
    if (page?.id) {
      slotPosByPageId.set(page.id, entry.pos);
    }
  }
  return slotPosByPageId;
};

/**
 * 특정 일반 페이지의 스프레드 슬롯 위치(`slotPos`)를 반환한다. 찾지 못하면 `0`.
 */
export const resolvePageSlotPos = (doc: DocumentData, pageId: string): number =>
  resolvePageSlotPosMap(doc).get(pageId) ?? 0;

