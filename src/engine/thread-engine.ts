/**
 * 스레딩 오케스트레이터 (Node.js 호환, DOM-free).
 *
 * 문서의 각 `StoryData`를 프레임 순서대로 순회하며 텍스트를 feed-forward한다:
 * 1. head 프레임이 story 전체 콘텐츠를 소유 (`textContent = thread.content`)
 * 2. head `layoutText()` 실행 → `overflowContent` tail 산출
 * 3. tail을 다음 프레임에 `textContent`로 주입 + `updateThreadContext({ contentFrom })`
 * 4. 마지막 프레임의 tail은 thread 자체 오버플로우 (수용 불가)
 *
 * pull-back(이전 프레임에 여유가 생겨 다음 프레임 텍스트가 당겨지는)은
 * head가 항상 전체 story를 소유하므로 재배치가 자연히 당겨온다.
 *
 * @file src/engine/thread-engine.ts
 */

import type { StoryData } from "@/types";
import type { TextFrameEngine } from "./text-frame-engine";
import { isLineStartForbidden, isLineEndForbidden, isWordChar } from "@/constants/line-break";
import { resolveBlockBaseParagraphStyle } from "./style-resolver";

/**
 * 스레드 프레임 일괄 조회 계약 (`PageEngine.findEnginesByIds`).
 *
 * 트리를 1회만 순회해 전 프레임 엔진을 수집한다 — 프레임별 재귀 검색
 * (`findEngineById` × F)의 조회 수 × 트리 크기 증폭을 제거한다. `ReadonlyMap`으로
 * 선언해 엔진 구체 타입 맵과의 공변 할당을 보장한다.
 */
export type ThreadtextFrameBatchLookup = (
  ids: ReadonlySet<string>,
) => ReadonlyMap<string, { extractData?: unknown } | undefined>;

/**
 * 스레드 프레임 순차 배치 결과.
 */
export interface StoryLayoutResult {
  /** 스레드 id */
  threadId?: string;
  /** 배치 완료된 프레임 문단 id 목록 */
  textFrames: string[];
  /** 수용되지 않은 tail이 남은 마지막 프레임 id. 전부 수용되면 undefined */
  oversetAt?: string;
  /** 입력 불변으로 재배치를 스킵했으면 true (변경 감지 성능 최적화) */
  skipped?: boolean;
  /** 경계 교정 clamp로 재배치된 프레임 id (DOM 재렌더 대상 통지용) */
  correctedtextFrames?: string[];
  /**
   * 이번 패스에 실제 배치(`updateThreadContext` + `layoutText`)를 수행한
   * 프레임 id. 범위-증명 스킵으로 건너뛴 프레임은 제외된다.
   * DOM 재렌더 범위 판정에 사용한다. 전체 스킵(`skipped: true`)이거나
   * 생략된 경우 호출자는 기존 동작(영향 프레임 전체)을 유지해야 한다.
   */
  laidOuttextFrameIds?: string[];
  /**
   * 하류 증분 시프트 보존으로 재배치를 건너뛴 프레임 id (§3.4). 배치 출력이
   * **불변**임이 증명된 프레임이므로 DOM 재렌더에서도 제외해도 된다 —
   * coordinator가 `laidOuttextFrameIds`와 함께 소비한다. `preservedtextFrameIds`가
   * 제공되면 그 프레임은 렌더 생략 후보다 (textarea/runMap 동기는 기존
   * `ensureThreadtextFramesFresh` 경로가 방어한다).
   */
  preservedtextFrameIds?: string[];
}

  /**
   * 스레드별 커밋 기록 (범위-증명용).
   *
   * 마지막 배치에서 확정된 contentFrom 연쇄다. 키스트로크마다 story가 바뀌어도,
   * 커밋 tail 이전 영역은 불변이 증명되므로 해당 프레임의 배치를 생략할 수 있다.
   * 마지막 프레임은 항상 배치하므로 (tail·overset 엣지 소거) 기록에 tail이
   * 별도로 필요 없다.
   */
  interface StoryCommitRecord {
    /** 커밋 시점 프레임별 contentFrom (체인 순서) */
    contentFrom: number[];
  }

  /**
   * 스레드 배치 옵션 (범위-증명 demand).
   */
  export interface StoryLayoutOptions {
    /**
     * 스레드 키 → 편집 시작 오프셋(Ps, story plain 공간).
     * 생략된 스레드는 0(전체 배치, 기존 동작).
     */
    editPsByThreadKey?: ReadonlyMap<string, number>;
    /**
     * 항상 배치할 프레임 id (편집 진입점 보장용 — 보통 포커스된 문단).
     * 범위-증명 스킵 대상에서도 제외된다. 편집 중인 프레임의 모델이
     * 구 story에 머무르면 커밋이 구 내용 기반으로 이뤄져 다른 프레임의
     * 편집을 덮어쓰므로, 포커스된 프레임은 절대 스킵하지 않는다.
     */
    pinnedtextFrameIds?: ReadonlySet<string>;
    /**
     * 변경 감지·범위-증명 스킵을 우회해 전체 체인을 강제 재배치한다.
     * 지오메트리 변경(프레임 리사이즈)은 story 참조·contentFrom 연쇄가 불변이라
     * `_threadInputUnchanged`가 변경을 감지하지 못한다 — `hasLayoutCache`가
     * 리사이즈 재래핑으로 새 캐시를 세워 "불변"으로 오판하기 때문이다. force는
     * 이 두 스킵을 모두 우회한다.
     */
    force?: boolean;
    /**
     * 표시/숨김 토글로 체인 배치에서 제외할 문단 id 집합.
     *
     * 숨김 프레임은 텍스트를 **소비하지 않는다** (배치 0자, tail = 시작 오프셋).
     * 소비시키면 그 텍스트가 화면·인쇄 어디에도 나타나지 않는 콘텐츠 소실이
     * 된다 (docs/TEXT_ENGINE.md §28.7). story 데이터·소속은 무변경이며, 토글
     * 해제 시 다음 재배치가 체인에 다시 포함한다.
     */
    skiptextFrameIds?: ReadonlySet<string>;
    /**
     * 재배치를 강제할 스레드 키 집합. 각주 영역(컬럼 본문 높이 한계) 등 배치 입력이
     * 배치 외부에서 재정의되어 `_threadInputUnchanged`·커밋 체인 스킵이 stale인
     * 스레드만 선별해 강제한다. force보다 좁은 범위다.
     */
    forceThreadKeys?: ReadonlySet<string>;
    /**
     * 이 호출이 재배치할 스레드 키로 루프를 한정한다 (체인 한정 재배치 — 각주 본문
     * 기록 경로). 소속 확정(`validate`)은 **전체** stories에서 수행한다 —
     * first-claim-wins 판정이 배치 집합에 의존하면 결함 입력(프레임 이중 소속)의
     * 결과가 바뀐다. 미선정 스레드는 배치도 스킵 판정도 하지 않는다 — 그 스레드의
     * story 데이터·프레임 입력이 이 호출에서 바뀌지 않아야 하는 책임은 호출자에게
     * 있다(레거시 토큰 소유 스토리 스캔이 그 조건을 보증한다).
     */
    onlyThreads?: ReadonlySet<string>;
  }

/**
 * 스레딩 오케스트레이터. `create()` 팩토리로만 생성한다.
 */
export class StoryEngine {
  /**
   * 스레드별 마지막 배치 입력 시그니처 (변경 감지 캐시).
   * 프레임 엔진 textContent 참조는 배열 인덱스(프레임 순서)로 매핑한다 —
   * 재배치마다 story 전체를 직렬화하는 해시 구성 비용(R3)을 참조 비교로
   * 대체하기 위해서다. contentFrom 연쇄는 각 프레임 게터에서 읽는다.
   */
  private readonly _lastInputByThread = new Map<string, unknown[]>();

  /**
   * 스레드별 커밋 기록 (범위-증명용). 마지막 전체/부분 배치에서 확정된
   * contentFrom 연쇄다. `_lastInputByThread`가 입력 불변 스킵용이라면,
   * 이것은 편집 범위와 무관하게 유효한 tail 증명용이다.
   */
  private readonly _committedByThread = new Map<string, StoryCommitRecord>();

  /**
   * 스레드별 마지막 배치의 숨김 스킵 집합 서명 (정렬 결합).
   *
   * 숨김 토글은 `textContent`·`contentFrom` 연쇄를 바꾸지 않으므로
   * `_threadInputUnchanged`가 변경을 감지하지 못한다 — 서명 비교가
   * 토글 시 재배치를 강제한다 (docs/TEXT_ENGINE.md §28.7).
   */
  private readonly _skipSigByThread = new Map<string, string>();

  /**
   * 범위-증명으로 스킵된 프레임 id — 스레드 키별. 배치 패스가 직접 기록한다.
   * step-1 참조 신선화(감사 A-6)로 스킵 프레임은 현재 story 참조를 소유하므로
   * 이 집합의 의미는 "구 story 참조 보유"가 아니라 **"배치를 스킵해 DOM
   * 렌더·textarea/runMap 동기가 건너뛴 프레임"**이다 — 편집 안전장치
   * (`ensureThreadtextFramesFresh`)가 포커스 진입 시 이 집합으로 동기 필요성을
   * 판정한다 (잔여 경로 방어). 전체 재배치(스킵 없음)면 삭제된다.
   */
  private readonly _staleSkippedByThread = new Map<string, Set<string>>();

  private constructor() {}

  /**
   * 스레드 키를 구한다. `_lastInputByThread`/`_committedByThread`와
   * 편집 범위 맵이 공유하는 단일 소스다.
   *
   * @param thread - 대상 스레드
   * @returns 스레드 키 (id 우선, 없으면 프레임 id 결합)
   */
  public static threadKeyOf(thread: StoryData): string {
    return thread.id ?? (thread.textFrameIds ?? []).join('\u0000');
  }

  /**
   * 지정 스레드 프레임들 중 범위-증명으로 스킵되어 DOM 렌더·동기가
   * 건너뛴 것이 있는지 반환한다. `ensureThreadtextFramesFresh`가 편집 진입
   * 전 동기 필요성을 판정하는 데 사용한다 (참조는 step-1에서 이미 신선화).
   *
   * @param threadKey - 스레드 키
   * @returns 스킵 프레임이 하나라도 있으면 true
   */
  public hasStaleSkippedtextFrames(threadKey: string): boolean {
    const stale = this._staleSkippedByThread.get(threadKey);
    return stale !== undefined && stale.size > 0;
  }

  /**
   * 범위-증명 clean 판정. 프레임의 slice가 편집 범위 밖에 있음이 증명되면
   * true — textContent 재주입·배치를 모두 생략해도 정확하다.
   *
   * 증명 (strict 부등호가 핵심): 커밋 tail(F) < Ps ⟹ F의 slice [.., tail)은
   * 편집 시작점 이전에 완전히 끝나므로 내용·소비량 모두 불변. tail == Ps인
   * 경계 프레임은 append-at-end처럼 slice가 확장될 수 있어 dirty로 처리한다
   * (보수적, 프레임당 최대 1~2개). 마지막 프레임은 항상 dirty다 —
   * tail·overset 엣지(확장·소진·tail 마킹)를 증명 위치에서 제외한다.
   *
   * @param committed - 커밋 기록 (체인 길이 일치 확인됨)
   * @param engines - 체인 순서 프레임 엔진 배열
   * @param index - 판정할 프레임 인덱스
   * @param editPs - 편집 시작 오프셋(story plain 공간)
   * @param pinned - 항상 배치할 프레임 id 집합 (편집 진입점 보장용).
   *   포함된 프레임은 범위-증명과 무관하게 스킵하지 않는다.
   * @returns 스킵해도 정확하면 true
   */
  private _istextFrameClean(
    committed: StoryCommitRecord,
    engines: TextFrameEngine[],
    index: number,
    editPs: number,
    pinned?: ReadonlySet<string>,
  ): boolean {
    if (index >= engines.length - 1) return false;
    const engine = engines[index];
    if (pinned !== undefined) {
      const id = engine.id;
      if (id !== undefined && pinned.has(id)) return false;
    }
    return committed.contentFrom[index + 1] < editPs
      && engine.contentFrom === committed.contentFrom[index]
      && engine.hasLayoutCache
      && engine.isThreadtextFrame
      && !engine.hasPendingChanges;
  }

  /**
   * 정적 팩토리 메서드.
   *
   * @returns StoryEngine 인스턴스
   */
  public static create(): StoryEngine {
    return new this();
  }

  /**
   * 문서 스레드 데이터를 검증한다 (first-claim-wins 소속 확정의 단일 소스).
   *
   * - 프레임 id가 1개 미만이면 유효하지 않음
   * - 중복 프레임 id 금지 (한 문단은 최대 1개 thread 소속 — 전역 순서 기준
   *   첫 유효 thread만 소유)
   *
   * 중복 제거가 필요한 스레드만 새 객체를 만들고, 나머지는 **원본 객체
   * 참조를 그대로 반환**한다 — story writeback(`relayoutThreads`)이
   * `engine.data.stories`의 원본에 기록되어야 하므로 객체 identity가
   * 보존되어야 한다.
   *
   * RULES §1.10 (first-claim-wins): validate(정합성)·layoutThreads(배치 소유권)·
   * writeback(story 기록)이 모두 이 단일 판정을 소비한다 — 별도 소유권 구현은
   * 발산 원인이므로 금지. writeback은 소속 판정 후 기록 대상 **원본 객체**를
   * `originOf`로 되찾아 기록한다.
   *
   * @param stories - 검증할 스레드 배열
   * @returns 유효한 스레드 배열 (무효 항목 제외)
   */
  public static validate(stories: StoryData[] | undefined): StoryData[] {
    if (!stories || !Array.isArray(stories)) return [];
    const seen = new Set<string>();
    const valid: StoryData[] = [];
    for (const thread of stories) {
      const ids = (thread.textFrameIds ?? []).filter(Boolean);
      if (ids.length < 1) continue;
      const unique = ids.filter(id => {
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      });
      if (unique.length < 1) continue;
      valid.push(unique.length === ids.length ? thread : { ...thread, textFrameIds: unique });
    }
    return valid;
  }

  /**
   * validate가 반환한 thread의 데이터 원본 객체를 되찾는다.
   *
   * validate가 복사본(`{ ...thread, textFrameIds }`)을 반환한 스레드를
   * writeback이 story 기록 대상으로 삼을 때 사용한다 — 복사본에 기록하면
   * `engine.data.stories`의 원본에 반영되지 않아 story가 소실된다
   * (RULES §1.10 원본 identity 계약). id가 동일한 원본을 원본 배열에서
   * 되찾는다. id가 없는 thread(`threadKeyOf`가 textFrameIds 결합 키)는
   * 동일 textFrameIds를 가진 원본으로 매칭한다.
   *
   * @param validThread - validate 반환값의 thread (원본 또는 복사본)
   * @param originThreads - 원본 스레드 배열 (engine.data.stories)
   * @returns 원본 thread 객체. 없으면 undefined (원본이 제거된 경우)
   */
  public static originOf(validThread: StoryData, originThreads: StoryData[]): StoryData | undefined {
    const id = validThread.id;
    if (id !== undefined) {
      return originThreads.find(t => t.id === id);
    }
    const key = validThread.textFrameIds ?? [];
    return originThreads.find(t => t.id === undefined
      && (t.textFrameIds ?? []).length === key.length
      && (t.textFrameIds ?? []).every((pid, i) => pid === key[i]));
  }

  /**
   * 문단 id로 TextFrameEngine을 찾는다.
   * 스레드 프레임은 테이블 셀 내부에도 존재할 수 있으므로 문서 트리 전체를
   * 재귀 순회한다.
   *
   * @param id - 문단 id
   * @returns 일치하는 TextFrameEngine 또는 undefined
   */
  private _findTextFrameEngine(
    findEngineById: (id: string) => { extractData?: unknown } | undefined,
    id: string,
  ): TextFrameEngine | undefined {
    const found = findEngineById(id);
    return found as TextFrameEngine | undefined;
  }

  /**
   * 문서의 모든 스레드를 순차 배치한다.
   *
   * 각 스레드에 대해:
   * 1. 프레임 엔진들을 문서 트리에서 조회 (누락 프레임은 스킵)
   * 2. head 프레임의 `textContent`를 story 전체로 갱신 (pull-back의 근거)
   * 3. 프레임 순서대로 `layoutText()` → tail을 다음 프레임에 주입
   *
   * @param stories - 문서 스레드 배열 (검증 후)
   * @param findEngineById - 엔진 트리 id 검색 함수 (PageEngine.findEngineById)
   * @param batchLookup - 트리 1회 순회 일괄 조회 함수 (선택)
   * @param opts - 배치 옵션 (편집 범위 Ps 맵, pinned 프레임 집합)
   * @returns 스레드별 배치 결과 배열
   */
  public layoutThreads(
    stories: StoryData[],
    findEngineById: (id: string) => { extractData?: unknown } | undefined,
    batchLookup?: ThreadtextFrameBatchLookup,
    opts?: StoryLayoutOptions,
  ): StoryLayoutResult[] {
    // 소속 확정은 StoryEngine.validate의 first-claim-wins 단일 소스를 소비한다 —
    // 한 프레임이 여러 thread에 중복 소속되면 첫 유효 thread만 소유한다.
    // 소속이 확정되지 않으면 (a) head의 textContent를 다른 thread의 story로
    // 덮어쓰거나 (b) 다른 thread 소유 프레임의 배치를 재배치해 story 소실이
    // 발생한다 (writeback이 동일 판정을 소비 — RULES §1.10 first-claim-wins).
    const valid = StoryEngine.validate(stories);
    if (valid.length === 0) return [];

    // 체인 한정 재배치(onlyThreads) — 소속 확정은 전체에서, 배치 루프와 배치
    // 조회는 선정 스레드에서만 수행한다. 무관 스레드의 프레임 조회·스킵 게이트
    // ·O(체인) step-1 비교는 문서 규모에 비례하므로(§9.6 문서 규모 독립성) 소유
    // 체인 변경 경로에서 이들을 지불하지 않게 한다.
    const onlyThreads = opts?.onlyThreads;
    const selected = onlyThreads === undefined
      ? valid
      : valid.filter(
          (thread) => onlyThreads.has(StoryEngine.threadKeyOf(thread)),
        );
    if (selected.length === 0) return [];

    // 배치 조회: 전 스레드 프레임 id를 한 번에 수집해 트리 1회 순회로 엔진 맵을
    // 얻는다. 미제공 시 기존 단건 경로로 폴백한다 (호환성 유지).
    const lookup = batchLookup
      ? this._buildBatchLookup(selected, batchLookup)
      : null;

    const results: StoryLayoutResult[] = [];
    for (const thread of selected) {
      const result = lookup
        ? this._layoutOneThread(thread, lookup, opts)
        : this._layoutOneThread(thread, findEngineById, opts);
      results.push(result);
    }
    return results;
  }

  /**
   * 전 스레드 프레임 id 집합으로 배치 조회 맵을 구축하고 단건 조회 함수로 변환한다.
   *
   * @param valid - 소속 확정된 스레드 배열
   * @param batchLookup - 트리 1회 순회 일괄 조회 함수
   * @returns id → 엔진 조회 함수 (미발견 id는 undefined — `findEngineById` 폴백과 동일 시맨틱)
   */
  private _buildBatchLookup(
    valid: StoryData[],
    batchLookup: ThreadtextFrameBatchLookup,
  ): (id: string) => { extractData?: unknown } | undefined {
    const ids = new Set<string>();
    for (const thread of valid) {
      for (const id of thread.textFrameIds ?? []) {
        if (id) ids.add(id);
      }
    }
    const map = batchLookup(ids);
    return (id: string) => map.get(id);
  }

  /**
   * 단일 스레드를 순차 배치한다.
   *
   * @param thread - 대상 스레드
   * @param findEngineById - 엔진 트리 id 검색 함수
   * @param opts - 배치 옵션 (편집 범위 Ps, pinned 집합)
   * @returns 배치 결과
   */
  private _layoutOneThread(
    thread: StoryData,
    findEngineById: (id: string) => { extractData?: unknown } | undefined,
    opts?: StoryLayoutOptions,
  ): StoryLayoutResult {
    const textFrameIds = thread.textFrameIds ?? [];
    const engines: TextFrameEngine[] = [];
    for (const textFrameId of textFrameIds) {
      const engine = this._findTextFrameEngine(findEngineById, textFrameId);
      if (engine && this._isTextFrameEngine(engine)) {
        engines.push(engine);
      }
    }
    if (engines.length === 0) {
      return { threadId: thread.id, textFrames: [] };
    }

    const threadKey = StoryEngine.threadKeyOf(thread);
    const editPs = opts?.editPsByThreadKey?.get(threadKey) ?? 0;
    const pinned = opts?.pinnedtextFrameIds;
    const force = opts?.force === true || opts?.forceThreadKeys?.has(threadKey) === true;

    const skiptextFrameIds = opts?.skiptextFrameIds;
    const isSkippedEngine = (engine: TextFrameEngine): boolean =>
      engine.id !== undefined && skiptextFrameIds?.has(engine.id) === true;
    const skipSig = skiptextFrameIds === undefined || skiptextFrameIds.size === 0
      ? ''
      : [...skiptextFrameIds].sort().join('\u0000');
    let lastVisibleIndex = engines.length - 1;
    for (let i = engines.length - 1; i >= 0; i--) {
      if (!isSkippedEngine(engines[i])) {
        lastVisibleIndex = i;
        break;
      }
    }

    // 1. 모든 프레임이 story 전체를 textContent로 소유한다.
    //    배치 시작점은 contentFrom(plain 오프셋) 단일 소스로 제어한다 —
    //    tail 슬라이싱 주입과 contentFrom 스킵을 함께 쓰면 이중으로 건너뛴다.
    //    head의 contentFrom = 0 (pull-back의 근거: story 축소 시 이후 프레임이
    //    자연히 비워진다).
    //    범위-증명 clean 프레임은 참조만 신선화한다 (감사 A-6): setter가 세우는
    //    `_dirty`·캐시 무효화를 우회하므로 step-2의 스킵 판정이 그대로 성립하고,
    //    프레임이 구 story 참조를 보유한 채 남는 상태(편집 소싱 시 하류 롤백,
    //    f2bbe8b)가 구조적으로 소멸한다. slice 불변은 _istextFrameClean이 보증한다.
    const head = engines[0];
    const storyContent = thread.content ?? head.textContent;
    const storyParagraphs = thread.paragraphs ?? head.paragraphs;
    const committedForAssign = this._committedByThread.get(threadKey);
    const committedChain = !force
      && committedForAssign !== undefined
      && committedForAssign.contentFrom.length === engines.length
      ? committedForAssign
      : null;
    const namedStyles = head.data.styles;
    const storyHasList =
      engines.some((e) => e.effectiveParagraphStyle.listStyle !== undefined) ||
      storyParagraphs?.some((p) => {
        if (p.paragraphStyle?.listStyle !== undefined) return true;
        if (p.styleName && namedStyles) {
          return resolveBlockBaseParagraphStyle(
            head.effectiveParagraphStyle,
            p.styleName,
            namedStyles,
          ).listStyle !== undefined;
        }
        return false;
      }) === true;
    const effectiveEditPs =
      storyHasList && (editPs >= storyContent.length || engines.some((e) => e.paragraphs !== storyParagraphs))
        ? 0
        : editPs;
    for (let ei = 0; ei < engines.length; ei++) {
      const engine = engines[ei];
      const contentSame = engine.textContent === storyContent;
      const paragraphsSame = engine.paragraphs === storyParagraphs;
      if (contentSame && paragraphsSame) continue;
      if (committedChain !== null && this._istextFrameClean(committedChain, engines, ei, effectiveEditPs, pinned)) {
        engine.refreshStoryReference(storyContent, storyParagraphs);
      } else {
        if (!contentSame) engine.textContent = storyContent;
        if (!paragraphsSame) engine.paragraphs = storyParagraphs;
      }
    }

    // 1.5 변경 감지 (참조 동등성 — 해시 직렬화 비용 0):
    //    (a) 전 프레임이 story 전체를 동일 참조로 소유
    //    (b) 전 프레임 contentFrom이 이전 배치의 연쇄와 동일
    //    (c) 전 프레임 hasLayoutCache — 배치 입력이 바뀌면 data setter가
    //        resetIncrementalState()로 캐시를 지우므로, 캐시 존재가
    //        "지오메트리·스타일·오버랩·story 모두 불변"의 증명이다.
    // 세 조건이 성립하면 updateThreadContext+layoutText를 통째로
    // 스킵한다 — layoutText의 내부 캐시 히트조차 해시 문자열 구성
    // 비용(story 전체 직렬화, 프레임당)을 지불하므로 (R3).
    const lastInput = this._lastInputByThread.get(threadKey);
    if (!force
      && lastInput !== undefined
      && (this._skipSigByThread.get(threadKey) ?? '') === skipSig
      && this._threadInputUnchanged(engines, lastInput)) {
      // stale 집합의 의미("구 story 참조 보유")는 step-1 재주입이 끝난
      // 이 시점에 성립하지 않는다 — 스킵 판정 통과 = 전 프레임 동일 참조.
      this._staleSkippedByThread.delete(threadKey);
      const placedtextFrames = engines.map(e => e.id ?? '');
      const tailEngine = engines[lastVisibleIndex];
      const oversetAt = tailEngine.isThreadTail
        && tailEngine.overflowContentFrom >= 0
        ? placedtextFrames[lastVisibleIndex]
        : undefined;
      return { threadId: thread.id, textFrames: placedtextFrames, oversetAt, skipped: true };
    }

    // 2. 순차 feed-forward 배치 — 이전 프레임의 tail 오프셋이 다음 시작점.
    //    threadTail: 중간 프레임의 overflow는 다음 프레임으로 흘러 소비되므로
    //    오류가 아니다. 마지막 프레임(또는 소진 지점)만 tail로 마킹한다.
    const storyPlainLen = head.plainText.length;
    const placedtextFrames: string[] = [];
    const laidOuttextFrameIds: string[] = [];
    const preservedtextFrameIds: string[] = [];
    const correctedtextFrames: string[] = [];
    const contentFromChain: number[] = [];
    let oversetAt: string | undefined;
    let contentFrom = 0;
    let exhausted = false;

    // 범위-증명 스킵용 커밋 기록은 step-1에서 이미 조회했다 (동기 실행이라
    // 중간에 변하지 않는다). 없거나 체인 길이가 다르면 전체 배치한다.

    for (let i = 0; i < engines.length; i++) {
      const engine = engines[i];
      const isLasttextFrame = i === lastVisibleIndex;
      const hidden = isSkippedEngine(engine);
      if (hidden) {
        // 숨김 프레임은 텍스트를 소비하지 않는다 — clamp = 시작 오프셋으로
        // 0자 배치 후 tail이 시작점에 고정되어 다음 프레임이 같은 지점에서
        // 이어받는다 (docs/TEXT_ENGINE.md §28.7). story 데이터·소속은 무변경.
        engine.updateThreadContext({
          contentFrom,
          isThreadtextFrame: true,
          threadTail: false,
          tailClampFrom: contentFrom,
        });
        engine.layoutText();
        if (engine.id) laidOuttextFrameIds.push(engine.id);
        contentFromChain.push(engine.contentFrom);
        continue;
      }
      if (exhausted) {
        // story 소진 — 잔여 프레임은 story 끝부터 시작해 배치 대상이 없다
        // (pull-back: 축소된 story의 이전 배치 결과를 비운다).
        // threadTail은 마지막 프레임에만 마킹한다 — 소진 경로의 중간
        // 프레임까지 tail로 마킹하면 체인에 tail이 여러 개 생겨
        // "tail 정확히 1개" 계약(RULES §1.10)이 깨진다.
        // 소진 경로는 항상 실행한다 (조기 종료라 저렴): story 길이 변화에
        // contentFrom이 추종해야 하므로 스킵 대상이 아니다.
        engine.updateThreadContext({ contentFrom: storyPlainLen, isThreadtextFrame: true, threadTail: isLasttextFrame });
        engine.layoutText();
        if (engine.id) laidOuttextFrameIds.push(engine.id);
        contentFromChain.push(engine.contentFrom);
        continue;
      }

      // 범위-증명 스킵: 커밋 tail이 편집 시작점보다 완전히 앞이면 이 프레임의
      // slice는 불변임이 보장된다 (편집이 뒤에서 일어났으므로). textContent
      // 재주입·updateThreadContext·layoutText를 모두 생략하고 커밋값을
      // 그대로 쓴다 (step-1 참조 신선화는 `_dirty`·캐시를 건드리지 않으므로
      // 스킵 판정이 그대로 성립한다). 스킵 프레임은 참조가 이미 신선하므로
      // stale 집합의 의미는 "DOM 렌더·textarea/runMap 동기 스킵"이다 —
      // 포커스 진입 시 ensureThreadtextFramesFresh가 동기한다 (잔여 경로 방어).
      if (committedChain !== null
        && !hidden
        && this._istextFrameClean(committedChain, engines, i, effectiveEditPs, pinned)) {
        contentFromChain.push(committedChain.contentFrom[i]);
        contentFrom = i + 1 < engines.length
          ? committedChain.contentFrom[i + 1]
          : contentFrom;
        const staleSet = this._staleSkippedByThread.get(threadKey) ?? new Set<string>();
        if (engine.id) staleSet.add(engine.id);
        this._staleSkippedByThread.set(threadKey, staleSet);
        continue;
      }

      // 1.75 프레임 경계 금칙 교정 (P2-9/10) — 직전 프레임의 tail과 이번
      // 프레임의 시작이 라인 경계를 이룬다. 프레임 배치는 독립 실행되므로
      // `_applyLineBreakRules`가 이 경계를 교정하지 못한다.
      //
      // 교정은 **배치 입력 인코딩**(단일소스)이다: prev의 배치 상한
      // (tailClampFrom)을 지정해 **재배치**하면 prev tail이 clamp 위치에서
      // 재산출되고, 이번 프레임의 contentFrom은 그 tail을 그대로 받으므로
      // 체인 무중복이 구조적으로 성립한다. 출력(columnContents)을 사후
      // 변이하는 방식(shiftVisibleTail)은 charOffsets 재산출을 우회해
      // getCharRect/print 좌표를 붕괴시키므로 금지한다 (엔진우선 원칙).
      // clamp는 prev가 이번 contentFrom까지 배치한 상태에서 시작하므로
      // clamp만 줄이면 tail이 그만큼 당겨진다 (단방향 수렴, cap 2회).
      if (i > 0 && contentFrom > 0) {
        // 숨김 프레임은 0자 배치라 경계 교정의 상대가 될 수 없다 — 직전
        // **가시** 프레임까지 거슬러 올라가 교정한다 (docs/TEXT_ENGINE.md §28.7).
        let prevIndex = i - 1;
        while (prevIndex >= 0 && isSkippedEngine(engines[prevIndex])) prevIndex--;
        if (prevIndex >= 0) {
          const prevEngine = engines[prevIndex];
          let clamp = contentFrom;
          let corrected = false;
          for (let attempt = 0; attempt < 2; attempt++) {
            const pull = this._boundaryCorrection(prevEngine, engine, clamp);
            if (pull === 0) break;
            clamp -= pull;
            if (clamp <= prevEngine.contentFrom) { clamp = prevEngine.contentFrom; break; }
            prevEngine.updateThreadContext({ tailClampFrom: clamp });
            prevEngine.layoutText();
            corrected = true;
          }
          if (corrected && prevEngine.id) correctedtextFrames.push(prevEngine.id);
          // prev 재배치 확정 — clamp가 풀리지 않았다면 이번 프레임 시작은
          // prev의 새 tail이다. prev가 clamp 해제(소진 등)면 contentFrom 유지.
          // prev가 범위-증명으로 스킵된 상태였더라도 여기서 실제 배치되므로
          // laidOut에 포함한다 (DOM 재렌더 대상).
          if (corrected) {
            const prevId = prevEngine.id ?? '';
            if (prevId && !laidOuttextFrameIds.includes(prevId)) laidOuttextFrameIds.push(prevId);
          }
          const newTail = prevEngine.overflowContentFrom;
          if (clamp !== contentFrom && newTail >= 0) {
            contentFrom = newTail;
          } else {
            contentFrom = clamp;
          }
          // 교정으로 시작점이 이동했으면 사이의 숨김 프레임들도 새 시작점에서
          // 0자로 재배치한다 — tail/contentFrom 연쇄가 어긋나면 다음 프레임이
          // 구간을 중복 소비한다.
          for (let hiddenIndex = prevIndex + 1; hiddenIndex < i; hiddenIndex++) {
            const hiddenEngine = engines[hiddenIndex];
            hiddenEngine.updateThreadContext({
              contentFrom,
              isThreadtextFrame: true,
              threadTail: false,
              tailClampFrom: contentFrom,
            });
            hiddenEngine.layoutText();
            if (hiddenEngine.id) laidOuttextFrameIds.push(hiddenEngine.id);
            contentFromChain[hiddenIndex] = hiddenEngine.contentFrom;
          }
        }
      }

      // 하류 증분 (§3.4): 상류 편집이 이 프레임의 윈도우를 **내용 불변 시프트**로
      // 밀었으면 (editPs < 이 프레임 이전 contentFrom, 새 from = 이전 from + Δ)
      // 재래핑을 생략하고 배치 출력을 보존한다. 증명은 엔진의 스트림 비교가
      // 소유한다 — 실패(파문이 라인 경계를 넘음)면 기존 재배치 경로로 폴백한다.
      // 경계 교정이 필요한 프레임(1.75의 clamp 경로 진입 전)은 재배치 대상이므로
      // 이 시프트 시도는 교정 분기 이전의 contentFrom 기준으로 판정한다.
      const shift = contentFrom - engine.contentFrom;
      if (
        shift !== 0
        && engine.contentFrom > 0
        && editPs < engine.contentFrom
        && engine.preserveThreadWindowShift(contentFrom, shift)
      ) {
        if (engine.id) preservedtextFrameIds.push(engine.id);
        contentFromChain.push(engine.contentFrom);
        const nextFrom = engine.overflowContentFrom;
        if (nextFrom >= 0 && !isLasttextFrame) {
          contentFrom = nextFrom;
          placedtextFrames.push(engine.id ?? '');
        } else {
          if (nextFrom >= 0) {
            oversetAt = engine.id ?? '';
          } else {
            exhausted = true;
          }
          placedtextFrames.push(engine.id ?? '');
        }
        continue;
      }

      engine.updateThreadContext({ contentFrom, isThreadtextFrame: true, threadTail: isLasttextFrame });
      engine.layoutText();
      if (engine.id) laidOuttextFrameIds.push(engine.id);
      contentFromChain.push(engine.contentFrom);

      const engineId = engine.id ?? '';
      const nextFrom = engine.overflowContentFrom;
      if (nextFrom >= 0 && !isLasttextFrame) {
        contentFrom = nextFrom;
        placedtextFrames.push(engineId);
      } else {
        if (nextFrom >= 0) {
          oversetAt = engineId;
        } else {
          // tail 없음 = story 소진 — 남은 프레임을 이후 이터레이션의
          // exhausted 경로에서 빈 배치로 확정한다 (break하지 않는다).
          exhausted = true;
        }
        placedtextFrames.push(engineId);
      }
    }

    // 배치 후 다음 스킵 판정용 시그니처를 기록한다 — story 참조 +
    // 이번에 확정된 contentFrom 연쇄. 프레임별 hasLayoutCache는 판정 시점에
    // 게터로 읽는다 (배치 직후 캐시 존재, 이후 data setter가 지우면
    // 다음 판정이 실패해 재배치된다).
    this._lastInputByThread.set(threadKey, [storyContent, storyParagraphs, ...contentFromChain]);
    this._skipSigByThread.set(threadKey, skipSig);
    // 범위-증명용 커밋 기록은 라이브 값으로 다시 읽는다 — clamp 교정이 prev
    // 프레임의 tail을 바꿨을 수 있어 루프 중 기록과 다를 수 있다.
    // 스킵된 프레임은 손대지 않았으므로 커밋값 그대로 정확하다.
    this._committedByThread.set(threadKey, {
      contentFrom: engines.map(e => e.contentFrom),
    });
    // 이번 패스에서 배치된 프레임은 최신 story 참조를 소유하므로 stale에서
    // 제거한다. 스킵 없이 전체 배치면 stale 집합은 비게 된다.
    for (const id of laidOuttextFrameIds) this._staleSkippedByThread.get(threadKey)?.delete(id);
    if (this._staleSkippedByThread.get(threadKey)?.size === 0) {
      this._staleSkippedByThread.delete(threadKey);
    }

    return {
      threadId: thread.id,
      textFrames: placedtextFrames,
      oversetAt,
      correctedtextFrames: correctedtextFrames.length > 0 ? correctedtextFrames : undefined,
      laidOuttextFrameIds: laidOuttextFrameIds.length > 0 ? laidOuttextFrameIds : undefined,
      preservedtextFrameIds: preservedtextFrameIds.length > 0 ? preservedtextFrameIds : undefined,
    };
  }

  /**
   * 스레드 배치 입력이 이전 배치와 동일한지 판정한다 (스킵 가능 여부).
   *
   * @param engines - 프레임 엔진 배열 (스레드 순서)
   * @param lastInput - 이전 배치의 시그니처: [story 참조, contentFrom...]
   * @returns 입력이 불변이면 true
   */
  private _threadInputUnchanged(engines: TextFrameEngine[], lastInput: unknown[]): boolean {
    if (engines.length !== lastInput.length - 2) return false;
    const storyRef = lastInput[0];
    const paragraphsRef = lastInput[1];
    for (let i = 0; i < engines.length; i++) {
      const engine = engines[i];
      if (engine.textContent !== storyRef) return false;
      if (engine.paragraphs !== paragraphsRef) return false;
      if (engine.contentFrom !== lastInput[i + 2]) return false;
      if (!engine.hasLayoutCache) return false;
      if (!engine.isThreadtextFrame) return false;
    }
    return true;
  }

  /**
   * 프레임 경계 금칙·워드 교정량을 계산한다.
   *
   * 프레임 경계(직전 프레임 마지막 visible 라인 ↔ 이번 프레임 첫 라인)는
   * 라인 경계와 동일한 금칙 시맨틱을 따른다 — 프레임 배치가 독립 실행되므로
   * `_applyLineBreakRules`가 이 경계를 보지 못해, StoryEngine이 경계에서만
   * 교정한다. 이동은 밀어내기 단방향(직전 프레임의 마지막 visible 글자를
   * contentFrom 앞으로 내보냄)이므로 head는 길어지지 않고 재배치가 유한
   * 수렴한다. 워드 글자는 이동하지 않는다 (워드 무결성 > 금칙 — 기존
   * 컨벤션의 경계 판).
   *
   * 교정량은 "몇 자 고정"이 아니라 **새 라인의 첫 글자가 금칙이 아니게 되는
   * 최소 이동량**이다:
   * - 행말금칙: prev 가시 끝의 열기 부호 run 길이 전체
   * - 행두금칙: prev 가시 끝의 닫기 부호 run 전체 + 그 앞 일반 글자 1자
   *
   * clamp는 plain(raw) 공간이므로 렌더에서 보이지 않는 글자(trailing space,
   * 블록 구분자 `\n`)도 함께 이동량에 포함한다 (`_visibleTail`).
   *
   * @param prevEngine - 직전 프레임 엔진 (배치 완료 상태)
   * @param nextEngine - 이번 프레임 엔진 (아직 이번 배치 전 — 이전 배치 상태)
   * @param contentFrom - 이번 프레임의 예상 시작 오프셋 (prev tail)
   * @returns contentFrom에서 빼야 할 이동 글자 수 (0이면 교정 없음)
   */
  private _boundaryCorrection(
    prevEngine: TextFrameEngine,
    nextEngine: TextFrameEngine,
    contentFrom: number,
  ): number {
    if (contentFrom <= 0) return 0;

    // 이번 프레임의 "첫 배치 글자" — 이번 배치는 아직이므로 story에서
    // contentFrom 위치의 글자를 직접 읽는다 (스레드 프레임은 story 전체를
    // textContent로 소유하므로 plain 인덱싱이 정확하다).
    const plain = nextEngine.plainText;
    const nextFirst = plain[contentFrom];
    if (nextFirst === undefined) return 0;

    const tail = this._visibleTail(prevEngine, contentFrom);
    if (tail === undefined || tail.chars.length === 0) return 0;
    const { chars, rawPad } = tail;

    // 행말금칙: prev 가시 끝의 열기 부호 run 전체를 내보낸다. 이동 글자가 전부
    // 금칙 부호(괄호·따옴표)라 워드 무결성은 훼손되지 않는다. 1자 고정이면
    // `(((` 같은 run이 교정 루프 상한(2회)에 걸려 prev가 여전히 열기 부호로
    // 끝난다 — run 길이를 한 번에 반영한다.
    let endRun = 0;
    while (endRun < chars.length && isLineEndForbidden(chars[endRun])) endRun++;
    if (endRun > 0) return rawPad + endRun;

    // 행두금칙: next 행두가 닫기 부호면 prev의 trailing 닫기 부호 run **전부**와
    // 그 앞 일반 글자 1자를 함께 내보내 새 행두가 일반 글자가 되게 한다.
    // prev 마지막 글자 자체가 닫기 부호여도(예: `.` + `」`) run 계산에 포함되므로
    // 이동량이 0이 되지 않는다 — 과거 "붙을 짝이 없다" early-return은 이 경계의
    // 위반을 그대로 남겼다. clamp가 prev 시작에 닿으면 호출부 루프가 중단한다.
    if (isLineStartForbidden(nextFirst)) {
      let ordinaryIdx = 0;
      while (ordinaryIdx < chars.length
        && (isLineStartForbidden(chars[ordinaryIdx]) || chars[ordinaryIdx] === ' ')) {
        ordinaryIdx++;
      }
      const ordinary = chars[ordinaryIdx];
      if (ordinary === undefined) return 0; // prev가 전부 금칙·공백 — 이동할 짝 없음
      // 워드 무결성 > 금칙: 새 행두가 될 글자가 워드를 구성하면 교정을 건너뛴다
      // (기존 라인 경계 규칙과 동일 — 행두 위반 잔존 허용).
      const before = chars[ordinaryIdx + 1];
      const after = ordinaryIdx === 0 ? nextFirst : chars[ordinaryIdx - 1];
      if (isWordChar(before, ordinary, after)) return 0;
      return rawPad + ordinaryIdx + 1;
    }
    return 0;
  }

  /**
   * 마지막 visible 라인의 가시 꼬리를 뒤에서부터 수집한다 (경계 금칙 판정용).
   *
   * 렌더·커서 walk(`_cursorLineWalk`)와 동일한 가시 규칙을 쓴다 — 마지막 파트의
   * trailing space는 `endOfBlock`이 아니면 렌더에서 제외되고, 라인 끝의 블록
   * 구분자 `\n`도 가시 글자가 아니다. clamp는 plain(raw) 공간이므로 보이지 않는
   * 글자 수를 `rawPad`로 함께 반환해 호출자가 이동량에 더한다.
   *
   * @param engine - 배치 완료 상태의 프레임 엔진
   * @param contentFrom - 이번 배치의 tail(plain 절대 오프셋). 블록 구분자 판정용
   * @returns `chars`(index 0 = 마지막 가시 글자, tail-first) + `rawPad`(trailing
   *   space + 블록 구분자 수). visible 라인이 없으면 undefined
   */
  private _visibleTail(
    engine: TextFrameEngine,
    contentFrom: number,
  ): { chars: string[]; rawPad: number } | undefined {
    const line = engine.lastVisibleLine;
    if (line === undefined) return undefined;

    // 렌더 strip 규칙(`_cursorLineWalk` trailingStrip): 마지막 파트의 trailing
    // space는 endOfBlock이 아니면 가시 범위에서 제외된다.
    let trailingSpaces = 0;
    if (line.endOfBlock !== true) {
      for (let p = line.parts.length - 1; p >= 0; p--) {
        const content = line.parts[p].content;
        let i = content.length - 1;
        while (i >= 0 && content[i] === ' ') {
          trailingSpaces++;
          i--;
        }
        if (i >= 0) break;
      }
    }

    // 라인 끝의 블록 구분자 `\n`은 tail 산식(endOfBlock마다 +1)에 포함되지만
    // 가시 글자가 아니다 — raw clamp에서는 함께 밀어야 앞 글자가 실제로 이동한다.
    const blockBreak = line.endOfBlock === true
      && engine.plainText[contentFrom - 1] === '\n' ? 1 : 0;

    const chars: string[] = [];
    let skip = trailingSpaces;
    for (let p = line.parts.length - 1; p >= 0; p--) {
      const content = line.parts[p].content;
      for (let i = content.length - 1; i >= 0; i--) {
        if (skip > 0) {
          skip--;
          continue;
        }
        chars.push(content[i]);
      }
    }
    return { chars, rawPad: trailingSpaces + blockBreak };
  }

  /**
   * duck-type 판정: TextFrameEngine인지 (instanceof 회피 — 순환 import 방지).
   *
   * @param engine - 판정 대상 엔진
   * @returns TextFrameEngine이면 true
   */
  private _isTextFrameEngine(engine: unknown): engine is TextFrameEngine {
    const candidate = engine as Partial<TextFrameEngine>;
    return typeof candidate.layoutText === 'function'
      && typeof candidate.updateThreadContext === 'function'
      && 'columnContents' in candidate;
  }
}

