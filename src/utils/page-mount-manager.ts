import { PARKED_PAGE_ATTR } from "@/constants";
import type { LayoutFrameElement } from "../components/layout/frame.element";
import type { LayoutPageElement } from "../components/layout/page.element";
import type { LayoutDocumentElement } from "../components/layout/document.element";

/**
 * 마운트 루트 계약 (페이지 요소 또는 문서 요소).
 *
 * 두 요소는 `parkPage`/`unparkPage`/`parkedPageIds`를 동일 시그니처로
 * 제공한다 (단위만 다름: 페이지는 프레임, 문서는 페이지).
 */
export type PageMountRoot =
  | LayoutPageElement
  | LayoutDocumentElement;

/** 마운트 추적 단위 노드명. 페이지 루트면 프레임, 문서 루트면 페이지. */
const PAGE_UNIT_TAGS = new Set(['X-LAYOUT-FRAME', 'X-LAYOUT-PAGE']);

/** 마운트 집합 변화 이벤트명 — detail은 `{ mountedIds: readonly string[] }`. */
export const MOUNT_CHANGE_EVENT = 'mountchange';

/**
 * `PageMountManager` 생성 옵션.
 */
export interface PageMountManagerOptions {
  /**
   * 가상화를 적용할 루트 요소. 페이지 요소면 최상위 `x-layout-frame`가,
   * 문서 요소면 `x-layout-page`가 마운트 단위이다.
   */
  page: PageMountRoot;
  /**
   * IntersectionObserver root (스크롤 컨테이너). 생략 시 뷰포트를 사용한다.
   * scaled 서브트리 밖에 있어야 한다.
   */
  root?: Element | null;
  /**
   * 가시 페이지 앞뒤로 유지할 페이지 수. 기본값 `1`.
   * 마운트 판정은 인덱스 윈도우 방식이므로 `transform: scale`과 무관하다.
   * `setGroups()`로 그룹(스프레드)을 설정하면 윈도우 단위가 페이지에서
   * 그룹(스프레드)으로 전환된다 — 값은 그대로 쓰되 확장 대상이 그룹 인덱스다.
   */
  window?: number;
  /**
   * 화면 scale 보정 계수 getter. 플레이스홀더 footprint를 레이아웃 px로 환산할 때
   * 사용한다 (`getBoundingClientRect`는 transform 적용 픽셀을 반환하므로 scale로
   * 나눈다). 기본값은 항상 1. 호스트 줌 환경에서는
   * `() => pageEl.editManager.scale`을 전달한다.
   */
  scale?: () => number;
  /**
   * 페이지 마운트 후 호출된다 (비동기 페인트 확정 후가 아니라 교체 직후).
   */
  onMount?: (id: string, element: LayoutFrameElement | LayoutPageElement) => void;
  /**
   * 페이지 언마운트(보관) 직후 호출된다.
   */
  onUnmount?: (id: string) => void;
}

/**
 * DOM 가상화 마운트 매니저.
 *
 * 문서의 최상위 프레임(페이지)를 `IntersectionObserver`로 감시하고, 윈도우
 * 밖 페이지는 `LayoutPageElement.parkPage()`로 DOM에서 분리(플레이스홀더로
 * 교체)하고 윈도우 안 페이지는 `unparkPage()`로 복원한다. 분리된 페이지의
 * 엔진은 유지되므로 재마운트는 캐시 히트로 동작한다.
 *
 * 설계 계약:
 * - 마운트 판정은 인덱스 윈도우(가시 페이지 ± `window`) 방식이다.
 *   `getBoundingClientRect` 기반 intersection은 transform을 반영하므로
 *   `transform: scale` 줌과 무관하게 동작한다. 경계 flapping 방지용 2px
 *   히스테리시스 밴드(`rootMargin`, root 좌표계라 스케일 무관)가 있어 IO 배치마다
 *   직접 적용해도 DOM surgery가 반복되지 않는다 (rAF 등 프레임 생산 의존
 *   매커니즘은 정적 페이지에서 starve되므로 사용하지 않는다).
 * - 마운트 단위는 최상위 프레임 서브트리 전체이다. 부모-자식 connectedCallback
 *   순서가 DOM 삽입 순서를 따르므로 서브트리 통째 재삽입만 안전하다.
 * - 플레이스홀더 footprint는 fractional 레이아웃 px(`getBoundingClientRect /
 *   scale`)로 지정한다. 정수 반올림(`offsetWidth`)은 이웃을 경계 너머로 밀어
 *   flapping을 유발한다.
 * - 호스트가 매니저 몰래 문서 구조를 바꾸면(appendChildData 등) `refresh()`를
 *   호출해야 한다.
 * - 편집 중인 페이지는 `pin()`으로 고정한다. 포커스된 페이지가 언마운트되면
 *   IME 조합 상태가 소실되므로, 호스트는 focusChange에서 pin/unpin해야 한다.
 *   pin/unpin은 즉시 `_apply`로 수렴한다 — 해제 후 다음 IO 배치까지 잔류
 *   마운트가 남지 않는다.
 * - `ensureMounted(id)`는 지정 페이지가 속한 그룹 전체를 즉시 마운트하는 원자
 *   API다 (원거리 페이지 명령 직전 사용 — 호스트 unpark+refresh 우회 대체).
 * - 마운트 집합이 변화하면 `mountchange` 이벤트(`MOUNT_CHANGE_EVENT`,
 *   detail `{ mountedIds }`)를 발화한다.
 * - 그룹(스프레드) 단위 마운트: `setGroups()`로 페이지 id → 스프레드 행 매핑을
 *   전달하면 마운트 판정이 그룹 단위로 전환된다 — 가시 id가 속한 그룹 전체가
 *   마운트 대상이 되고, 윈도우는 그룹 인덱스 ± `window`(스프레드 수 단위)로
 *   확장된다. `pin`·걸침 소유 면(`spanOwners`)도 그룹 폐포로 유지되어 스프레드의
 *   절반만 마운트되는 상태가 구조적으로 발생하지 않는다. 미설정 시 기존
 *   페이지(평탄 인덱스) 단위 경로와 byte-identical하다.
 *
 * @example
 * ```ts
 * const manager = new PageMountManager({ page: pageEl, window: 1 });
 * manager.attach();
 * editManager.addEventListener('focusChange', (e) => {
 *   // e.controller? — 포커스된 문단의 페이지를 pin
 *   const para = editManager.focusedTextFrame;
 *   const pageId = para?.closest('x-layout-frame')?.id;
 *   ...
 * });
 * ```
 */
export class PageMountManager extends EventTarget {
  private readonly _page: PageMountRoot;
  private readonly _root: Element | null;
  private readonly _window: number;
  private readonly _scale: () => number;
  private readonly _onMount?: (id: string, element: LayoutFrameElement | LayoutPageElement) => void;
  private readonly _onUnmount?: (id: string) => void;

  private _observer: IntersectionObserver | null = null;
  private _order: string[] = [];
  private readonly _nodes = new Map<string, Element>();
  private readonly _nodeToId = new Map<Element, string>();
  private readonly _mounted = new Set<string>();
  private readonly _pinned = new Set<string>();
  /** pin 참조 카운트 — id별 pin 소유자 수 (0 초과면 `_pinned`에 존재). */
  private readonly _pinRefs = new Map<string, number>();
  /**
   * 걸침 프레임 소유 면 resolver(§8.4) — 마운트 대상 면 id를 받아, 스팬이
   * 걸쳐 있으므로 함께 마운트 상태로 유지해야 하는 소유 면 id를 반환한다.
   */
  private _crossPageOwnersResolver: ((mountedIds: readonly string[]) => string[]) | null = null;
  /**
   * 최신 가시 집합. IO 배치마다 갱신되고 `_apply()`가 소비한다.
   * 경계 flapping은 2px 히스테리시스 밴드가 흡수하므로, 배치마다 직접 적용해도
   * DOM surgery가 반복되지 않는다. rAF 같은 프레임 생산 의존 매커니즘은 쓰지
   * 않는다 — 정적 페이지에서는 프레임이 생산되지 않아 적용이 starve될 수 있다.
   */
  private readonly _visible = new Set<string>();
  private readonly _groupOf = new Map<string, number>();
  private _groups: readonly (readonly string[])[] = [];

  /**
   * @param options - 매니저 옵션
   * @throws {Error} `options.page`가 없을 경우
   * @throws {RangeError} `window`가 0 미만의 정수가 아닐 경우
   */
  constructor(options: PageMountManagerOptions) {
    super();
    if (!options || !options.page) {
      throw new Error('PageMountManager: options.page가 필요합니다.');
    }
    const window = options.window ?? 1;
    if (!Number.isInteger(window) || window < 0) {
      throw new RangeError(`PageMountManager: window는 0 이상의 정수여야 합니다 (입력값: ${options.window}).`);
    }
    this._page = options.page;
    this._root = options.root ?? null;
    this._window = window;
    this._scale = options.scale ?? (() => 1);
    this._onMount = options.onMount;
    this._onUnmount = options.onUnmount;
  }

  /**
   * 감시를 시작한다. 현재 문서 구조를 스캔하고 모든 페이지·플레이스홀더를
   * observe한다. 초기 콜백에서 윈도우가 즉시 적용된다.
   *
   * @throws {Error} `IntersectionObserver`를 사용할 수 없는 환경일 경우
   */
  attach(): void {
    if (this._observer) return;
    if (typeof IntersectionObserver === 'undefined') {
      throw new Error('PageMountManager.attach: IntersectionObserver를 사용할 수 없는 환경입니다.');
    }
    this._observer = new IntersectionObserver(
      (entries) => this._onEntries(entries),
      // 2px 히스테리시스 밴드: mm 기반 fractional px 경계에 페이지가 정확히
      // 걸리면 반올림 노이즈로 0/1이 토글되어 park/unpark이 무한 반복된다
      // (실측). 밴드 안에서는 상태가 유지되어 flapping 배치가 DOM surgery까지
      // 전파되지 않는다. root 좌표계 px이므로 transform scale과 무관하다.
      { root: this._root, threshold: 0, rootMargin: '2px' },
    );
    this.refresh();
  }

  /**
   * 감시를 중단한다. 마운트 상태는 그대로 둔다 (언마운트하지 않는다).
   */
  detach(): void {
    this._observer?.disconnect();
    this._observer = null;
  }

  /**
   * 문서 구조를 다시 스캔한다. 호스트가 매니저 몰래 자식을 추가·삭제·재정렬한
   * 뒤 호출해야 한다. 재스캔 후 초기 콜백에서 윈도우가 다시 적용된다.
   */
  refresh(): void {
    const observer = this._observer;
    if (!observer) return;
    observer.disconnect();
    this._order = [];
    this._nodes.clear();
    this._nodeToId.clear();
    this._mounted.clear();
    this._visible.clear();
    for (const node of Array.from(this._page.childNodes)) {
      if (!(node instanceof Element)) continue;
      if (PAGE_UNIT_TAGS.has(node.nodeName)) {
        const id = node.id;
        if (!id) continue;
        this._track(id, node);
        this._mounted.add(id);
      } else if (node.nodeName === 'DIV') {
        const parkedId = node.getAttribute(PARKED_PAGE_ATTR);
        if (parkedId) this._track(parkedId, node);
      }
    }
  }

  /**
   * 페이지를 언마운트 대상에서 제외한다 (편집 중 페이지 고정).
   * 즉시 `_apply`로 수렴한다.
   *
   * **참조 카운트**: 같은 id를 여러 소유자(포커스 pin·스레드 연결선 pin 등)가
   * 각각 `pin`하면 참조 수가 누적되고, 어느 한쪽만 `unpin`해도 다른 소유자의
   * 참조가 남아 있으면 페이지는 계속 마운트 상태로 유지된다. 마지막 참조가
   * 해제될 때만 실제 언마운트가 일어난다. 각 소유자는 자신의 pin을 정확히 1회
   * unpin하면 된다 (균형 계약).
   *
   * @param id - 고정할 페이지 id
   * @returns void
   * @throws 없음 — 고정 불가 id는 no-op이다
   */
  pin(id: string): void {
    const refs = (this._pinRefs.get(id) ?? 0) + 1;
    this._pinRefs.set(id, refs);
    if (refs > 1) return;
    this._pinned.add(id);
    this._apply();
  }

  /**
   * `pin()` 참조를 하나 해제하고, 마지막 참조가 사라지면 즉시 윈도우 밖 페이지를
   * 보관한다 (다음 IO 배치 대기 없음). 참조가 남아 있으면 유지된다.
   *
   * @param id - 해제할 페이지 id
   * @returns void
   * @throws 없음 — 고정되지 않은 id는 no-op이다
   */
  unpin(id: string): void {
    const refs = this._pinRefs.get(id) ?? 0;
    if (refs <= 0) return;
    if (refs > 1) {
      this._pinRefs.set(id, refs - 1);
      return;
    }
    this._pinRefs.delete(id);
    this._pinned.delete(id);
    this._apply();
  }

  /**
   * 지정 페이지가 속한 그룹(스프레드) 전체를 즉시 마운트한다.
   *
   * 원거리 페이지 대상 명령(reveal·면 설정·반전 등) 직전에 사용한다. 호스트가
   * `unparkPage()` + `refresh()`를 조합하는 우회를 대체하는 원자 API로, 매니저
   * 부기(`_mounted`/`_nodes`/IO observe)를 정합 상태로 유지한다. 이미 마운트된
   * 멤버는 no-op이며, 다음 IO 배치의 `_apply`에서 윈도우 밖이면 평소처럼
   * 언마운트된다 (지속 유지가 필요하면 `pin`을 함께 사용한다).
   *
   * @param id - 마운트할 페이지 id (그룹 미지정 시 해당 페이지만)
   * @returns void
   * @throws 없음 — 문서에 없는 id는 no-op이다
   *
   * @example
   * ```ts
   * manager.ensureMounted('p15'); // p15가 속한 스프레드 전체 마운트
   * ```
   */
  ensureMounted(id: string): void {
    const groupIndex = this._groupOf.get(id);
    const members = groupIndex === undefined ? [id] : this._groups[groupIndex];
    let changed = false;
    for (const member of members) {
      if (this._mounted.has(member)) continue;
      if (!this._page.parkedPageIds.includes(member)) continue;
      this._mount(member);
      changed = true;
    }
    if (changed) this._dispatchMountChange();
  }

  /**
   * 걸침 소유 면 resolver를 설정한다(§8.4).
   *
   * resolver가 반환한 소유 면은 마운트 대상(wanted)에 없어도 **마운트 대상에
   * 합류**한다 — 이미 park된 소유 면도 관여 면이 마운트 대상인 동안 재마운트된다
   * (그룹 폐포 포함). 소유 면이 park되면 스팬이 통째로 사라지므로 보관 면제만으로는
   * 부족하기 때문이다.
   *
   * @param resolver - 마운트 대상 면 id → 함께 유지할 소유 면 id. null이면 해제.
   */
  setCrossPageOwnersResolver(
    resolver: ((mountedIds: readonly string[]) => string[]) | null,
  ): void {
    this._crossPageOwnersResolver = resolver;
  }

  /**
   * 그룹(스프레드) 마운트 단위를 설정한다.
   *
   * 가시 id가 속한 그룹 전체가 마운트 대상이 되고, 윈도우는 그룹 인덱스를
   * 기준으로 ±`window`만큼 확장된다. `pin()`·걸침 소유 면(`spanOwners`)도
   * 그룹 폐포로 함께 유지되므로, 스프레드의 절반만 마운트되는 상태가
   * 구조적으로 발생하지 않는다.
   *
   * - 호스트는 `_layoutPageOrder`/`buildPageStripRows`와 동일한 행 배정 규칙으로
   *   그룹을 계산해 전달한다 (문서 배열 순서가 아니라 시각적 스프레드 행 순서).
   * - 그룹에 속하지 않은 id(구조 변경 직후 과도기)는 기존 페이지 인덱스
   *   윈도우로 확장되어 마운트 구멍이 생기지 않는다.
   * - 같은 id가 여러 그룹에 중복되면 마지막 그룹이 승자다 (Map 재기입).
   * - 문서에 없는 id는 마운트 시 no-op으로 무시된다 (`_mount`의 unpark 실패 경로).
   *
   * @param groups - 스프레드 행별 페이지 id 목록 (빈 배열이면 그룹 해제)
   * @returns void
   * @throws 없음
   *
   * @example
   * ```ts
   * // 2면 스프레드: [p1,p2]·[p3,p4]가 스프레드 단위로 함께 마운트/언마운트된다
   * manager.setGroups([['p1', 'p2'], ['p3', 'p4']]);
   * ```
   */
  setGroups(groups: readonly (readonly string[])[]): void {
    this._groups = groups.map((members) => [...members]);
    this._groupOf.clear();
    this._groups.forEach((members, groupIndex) => {
      for (const id of members) this._groupOf.set(id, groupIndex);
    });
    this._apply();
  }

  /**
   * 현재 마운트된 페이지 id 목록을 문서 순서로 반환한다.
   *
   * @returns 마운트된 페이지 id 배열
   */
  get mountedIds(): string[] {
    return this._order.filter(id => this._mounted.has(id));
  }

  /**
   * 현재 고정된 페이지 id 목록을 반환한다.
   *
   * @returns 고정된 페이지 id 배열
   */
  get pinnedIds(): string[] {
    return [...this._pinned];
  }

  /**
   * @param id - 추적할 페이지 id
   * @param node - 프레임 요소 또는 플레이스홀더
   */
  private _track(id: string, node: Element): void {
    this._order.push(id);
    this._nodes.set(id, node);
    this._nodeToId.set(node, id);
    this._observer?.observe(node);
  }

  /**
   * @param entries - IntersectionObserver 콜백 항목
   */
  private _onEntries(entries: IntersectionObserverEntry[]): void {
    let changed = false;
    for (const entry of entries) {
      const id = this._nodeToId.get(entry.target);
      if (id === undefined) continue;
      if (entry.isIntersecting) {
        if (!this._visible.has(id)) {
          this._visible.add(id);
          changed = true;
        }
      } else if (this._visible.delete(id)) {
        changed = true;
      }
    }
    if (changed) this._apply();
  }

  /**
   * 최신 가시 집합을 인덱스 윈도우로 확장해 마운트 상태를 수렴시킨다.
   * IO 배치는 프레임당 최대 1회이므로 직접 적용해도 프레임당 1회로 수렴한다.
   *
   * 그룹(스프레드)이 설정된 경우: 가시 id가 속한 그룹 전체를 마운트하고
   * 윈도우는 그룹 인덱스 ±`window`로 확장한다. 그룹 미지정 id는 기존
   * 페이지 인덱스 윈도우 폴백으로 확장한다 (구조 변경 과도기 방어).
   */
  private _apply(): void {
    if (!this._observer) return;
    for (const id of [...this._visible]) {
      if (!this._nodes.has(id)) this._visible.delete(id);
    }
    if (this._visible.size === 0) return;

    const wanted = new Set<string>();
    // 그룹(스프레드) 윈도우 — 가시 그룹의 멤버 전체를 그룹 인덱스 ±window로 확장.
    const visibleGroupIndexes = new Set<number>();
    for (const id of this._visible) {
      const groupIndex = this._groupOf.get(id);
      if (groupIndex !== undefined) visibleGroupIndexes.add(groupIndex);
    }
    const lastGroup = this._groups.length - 1;
    for (const groupIndex of visibleGroupIndexes) {
      for (
        let g = Math.max(0, groupIndex - this._window);
        g <= Math.min(lastGroup, groupIndex + this._window);
        g++
      ) {
        for (const member of this._groups[g]) wanted.add(member);
      }
    }
    // 그룹 미지정 id 폴백 — 기존 평탄 인덱스 윈도우 (그룹 미설정 시 유일 경로).
    const last = this._order.length - 1;
    for (const id of this._visible) {
      if (this._groupOf.has(id)) continue;
      const idx = this._order.indexOf(id);
      if (idx < 0) continue;
      for (let i = Math.max(0, idx - this._window); i <= Math.min(last, idx + this._window); i++) {
        wanted.add(this._order[i]);
      }
    }

    // 걸침 소유 면(§8.4) — 마운트 대상에 걸친 면이 있으면 그 소유 면도 마운트
    // 대상에 합류시킨다: 소유 면이 park되면 스팬이 통째로 사라지므로 보관 면제만으로는
    // 부족하고 마운트 자체를 보장해야 한다. 소유 면이 다른 스팬의 관여 면일 수
    // 있으므로 신규 소유 면이 없을 때까지 반복한다 (유한 수렴).
    const mountSet = new Set<string>(wanted);
    if (this._crossPageOwnersResolver) {
      let frontier = [...wanted];
      while (frontier.length > 0) {
        const fresh = this._crossPageOwnersResolver(frontier)
          .filter((id) => !mountSet.has(id));
        for (const id of fresh) mountSet.add(id);
        frontier = fresh;
      }
    }

    let changed = false;
    // 마운트 — 대상 집합을 그룹(스프레드) 폐포로 확장한다.
    const mountTargets = new Set<string>();
    this._closeGroupsInto(mountTargets, mountSet);
    for (const id of mountTargets) {
      if (!this._mounted.has(id)) {
        this._mount(id);
        changed = true;
      }
    }
    // pin의 그룹 폐포까지 유지 집합에 담아 보관 여부를 결정한다.
    const keep = new Set<string>(mountTargets);
    this._closeGroupsInto(keep, this._pinned);
    for (const id of [...this._mounted]) {
      if (!keep.has(id)) {
        this._unmount(id);
        changed = true;
      }
    }
    if (changed) this._dispatchMountChange();
  }

  /**
   * 마운트 집합 변화를 `mountchange` 이벤트로 발화한다.
   *
   * @returns void
   * @throws 없음
   */
  private _dispatchMountChange(): void {
    this.dispatchEvent(new CustomEvent(MOUNT_CHANGE_EVENT, {
      detail: { mountedIds: this.mountedIds },
    }));
  }

  /**
   * id 목록과 그 id가 속한 그룹(스프레드)의 멤버 전체를 keep 집합에 추가한다
   * (그룹 폐포). 그룹 미지정 id는 자기 자신만 추가한다.
   *
   * @param target - 폐포를 추가할 집합 (원본 수정)
   * @param ids - 그룹 폐포를 적용할 id 목록
   * @returns void — target을 수정한다
   */
  private _closeGroupsInto(target: Set<string>, ids: Iterable<string>): void {
    for (const id of ids) {
      target.add(id);
      const groupIndex = this._groupOf.get(id);
      if (groupIndex === undefined) continue;
      for (const member of this._groups[groupIndex]) target.add(member);
    }
  }

  /**
   * 보관된 페이지를 복원하고 비동기 페인트를 확정한다.
   *
   * @param id - 마운트할 페이지 id
   */
  private _mount(id: string): void {
    const prev = this._nodes.get(id);
    const el = this._page.unparkPage(id);
    if (!el) return;
    const observer = this._observer;
    if (observer && prev) observer.unobserve(prev);
    if (prev) this._nodeToId.delete(prev);
    this._nodes.set(id, el);
    this._nodeToId.set(el, id);
    if (observer) observer.observe(el);
    this._mounted.add(id);
    // 텍스트·테이블은 connectedCallback 경로에서 복원된다. 이미지 등
    // 비동기 페인트 확정만 여기서 수행한다 (테이블의 `void this.render()` 선례).
    void el.render();
    this._onMount?.(id, el);
  }

  /**
   * 페이지를 분리 보관하고 플레이스홀더에 분리 전 footprint를 지정한다.
   *
   * @param id - 언마운트할 페이지 id
   */
  private _unmount(id: string): void {
    const node = this._nodes.get(id);
    if (!node || !PAGE_UNIT_TAGS.has(node.nodeName)) return;
    const frame = node as unknown as LayoutFrameElement;
    // 분리 전 footprint 측정 — 연결 상태에서만 유효하므로 park보다 먼저 수행한다.
    // offsetWidth/Height는 정수 반올림이라 이웃 페이지를 fractional 경계 너머로
    // 밀어 flapping을 유발할 수 있으므로, fractional인 getBoundingClientRect를
    // scale로 나눈 레이아웃 px를 사용한다.
    const scale = this._scale() || 1;
    const rect = frame.getBoundingClientRect();
    const width = rect.width / scale;
    const height = rect.height / scale;
    const computed = getComputedStyle(frame);
    const isAbsolute = computed.position === 'absolute';
    const left = computed.left;
    const top = computed.top;
    const placeholder = this._page.parkPage(id);
    if (!placeholder) return;
    // static 흐름 유지: offset 치수로 고정. absolute 프레임는 계산 위치를 복사한다
    // (px 단위 — transform scale과 무관한 레이아웃 좌표계).
    placeholder.style.width = `${width}px`;
    placeholder.style.height = `${height}px`;
    if (isAbsolute) {
      placeholder.style.position = 'absolute';
      placeholder.style.left = left;
      placeholder.style.top = top;
    }
    const observer = this._observer;
    if (observer) {
      observer.unobserve(node);
      observer.observe(placeholder);
    }
    this._nodes.set(id, placeholder);
    this._nodeToId.delete(node);
    this._nodeToId.set(placeholder, id);
    this._mounted.delete(id);
    this._onUnmount?.(id);
  }
}
