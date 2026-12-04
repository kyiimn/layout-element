// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import "@/components";
import { LayoutDocumentElement } from "@/components/layout/document.element";
import { LayoutFrameElement } from "@/components/layout/frame.element";
import { LayoutTextFrameElement } from "@/components/layout/text-frame.element";
import { PARKED_PAGE_ATTR } from "@/constants";
import { FontLoader } from "@/resource/font-loader";
import type { DocumentData, FrameData, PageData } from "@/types";
import { PageMountManager } from "@/utils/page-mount-manager";

const ensureJsdomShims = (): void => {
  if (!globalThis.CSS) {
    globalThis.CSS = { escape: (s: string) => s } as typeof CSS;
  }
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    clearRect: () => {},
    fillRect: () => {},
    strokeRect: () => {},
    fillText: () => {},
    strokeText: () => {},
    measureText: () => ({ width: 10 }),
    save: () => {},
    restore: () => {},
    translate: () => {},
    scale: () => {},
    rotate: () => {},
    beginPath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    stroke: () => {},
    fill: () => {},
    clip: () => {},
    rect: () => {},
    setTransform: () => {},
  } as unknown as CanvasRenderingContext2D);
  const fl = FontLoader.getInstance();
  vi.spyOn(fl, "ready", "get").mockReturnValue(true);
  vi.spyOn(fl, "getParsedFont").mockReturnValue(null);
  vi.spyOn(fl, "getFontFamily").mockReturnValue("sans-serif");
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 0, 400, 600),
  );
  vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (this: HTMLElement) {
    this.dispatchEvent(new FocusEvent("focus"));
  });
  const sheetStore = new WeakMap<HTMLStyleElement, CSSStyleSheet>();
  Object.defineProperty(HTMLStyleElement.prototype, "sheet", {
    configurable: true,
    get(this: HTMLStyleElement) {
      let s = sheetStore.get(this);
      if (!s) {
        const rules: { cssText: string; style: Record<string, string> & { setProperty: (k: string, v: string) => void; removeProperty: (k: string) => string } }[] = [];
        s = {
          cssRules: rules as unknown as CSSRuleList,
          insertRule: (rule: string, index = rules.length) => {
            const styleObj = new Proxy(
              { setProperty: () => {}, removeProperty: () => "" } as unknown as Record<string, string> & { setProperty: (k: string, v: string) => void; removeProperty: (k: string) => string },
              { set: (target, prop, value) => { target[String(prop)] = String(value); return true; } },
            );
            rules.splice(index, 0, { cssText: rule, style: styleObj });
            return index;
          },
          deleteRule: (index: number) => { rules.splice(index, 1); },
        } as unknown as CSSStyleSheet;
        sheetStore.set(this, s);
      }
      return s;
    },
  });
};

const setupThreePageDoc = (options: { withThread?: boolean } = {}): {
  docEl: LayoutDocumentElement;
  frame1: LayoutFrameElement;
  frame1b: LayoutFrameElement;
  frame2: LayoutFrameElement;
  frame3: LayoutFrameElement;
  tf1: LayoutTextFrameElement;
} => {
  ensureJsdomShims();
  const docEl = new LayoutDocumentElement();
  document.body.appendChild(docEl);

  const mkFrame = (id: string, paraId: string, left = 10): FrameData => ({
    type: "frame",
    id,
    position: "absolute",
    left,
    top: 10,
    width: 80,
    height: 60,
    children: { type: "text-frame", id: paraId, content: "Hello" },
  });
  const mkPage = (id: string, pageNumber: number, children: FrameData[]): PageData => ({
    id,
    pageNumber,
    width: 210,
    height: 297,
    columns: 1,
    gap: 0,
    paragraphStyle: { lineGap: 1.25 },
    textStyle: { fontFamily: "sans-serif", fontSize: 4 },
    children,
  });

  const data: DocumentData = {
    id: "doc-selection-pin",
    width: 210,
    height: 297,
    columns: 1,
    gap: 0,
    paragraphStyle: { lineGap: 1.25 },
    textStyle: { fontFamily: "sans-serif", fontSize: 4 },
    ...(options.withThread
      ? { stories: [{ id: "story-1", textFrameIds: ["tf-1", "tf-2"], content: "Hello" }] }
      : {}),
    pages: [
      mkPage("page-1", 1, [mkFrame("frame-1", "tf-1", 10), mkFrame("frame-1b", "tf-1b", 100)]),
      mkPage("page-2", 2, [mkFrame("frame-2", "tf-2", 10)]),
      mkPage("page-3", 3, [mkFrame("frame-3", "tf-3", 10)]),
    ],
  };

  docEl.data = data;
  docEl.layout();

  return {
    docEl,
    frame1: docEl.querySelector("#frame-1") as LayoutFrameElement,
    frame1b: docEl.querySelector("#frame-1b") as LayoutFrameElement,
    frame2: docEl.querySelector("#frame-2") as LayoutFrameElement,
    frame3: docEl.querySelector("#frame-3") as LayoutFrameElement,
    tf1: docEl.querySelector("#tf-1") as LayoutTextFrameElement,
  };
};

const installMockIO = (): {
  emit: (entries: Array<{ target: Element; isIntersecting: boolean }>) => void;
  restore: () => void;
} => {
  const origIO = globalThis.IntersectionObserver;
  let mountManagerCallback: ((entries: IntersectionObserverEntry[]) => void) | null = null;
  globalThis.IntersectionObserver = vi.fn((cb: IntersectionObserverCallback, init?: IntersectionObserverInit) => {
    // PageMountManager가 생성한 첫 번째 2px 밴드 옵저버를 고정한다 (후속 canvas unpark 시 재부착 옵저버로 덮어쓰지 않음).
    if (mountManagerCallback === null && init?.rootMargin === "2px") {
      mountManagerCallback = (entries) => cb(entries, {} as IntersectionObserver);
    }
    return {
      observe: vi.fn(),
      unobserve: vi.fn(),
      disconnect: vi.fn(),
      root: null,
      rootMargin: init?.rootMargin ?? "",
      thresholds: [],
      takeRecords: () => [],
    };
  }) as unknown as typeof IntersectionObserver;

  return {
    emit: (entries) => {
      mountManagerCallback?.(entries as unknown as IntersectionObserverEntry[]);
    },
    restore: () => {
      globalThis.IntersectionObserver = origIO;
    },
  };
};

describe("LayoutDocumentElement selected-layout page pin", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("keeps selected frames' pages mounted across out-of-window scrolls and unparks/parks cleanly on selection changes", () => {
    const { docEl, frame1, frame1b, frame2, frame3 } = setupThreePageDoc();
    const io = installMockIO();
    try {
      const mountManager = new PageMountManager({ page: docEl, window: 0 });
      mountManager.attach();
      docEl.setMountManager(mountManager);

      const page1 = docEl.querySelector("#page-1")!;
      const page3 = docEl.querySelector("#page-3")!;

      // 초기 가시: page-3만 뷰포트 안 -> page-1, page-2는 park
      io.emit([{ target: page3, isIntersecting: true }]);
      expect(docEl.parkedPageIds).toEqual(["page-1", "page-2"]);

      // 1. page-3 프레임 선택 -> page-3 pin, page-1/2 여전히 park
      docEl.editManager.selectLayout(frame3);
      expect(mountManager.pinnedIds).toEqual(["page-3"]);

      // 2. page-1(현재 placeholder)이 다시 뷰포트에 들어왔다가 page-1의 프레임 2개 다중 선택 후 원거리(page-2 placeholder만 가시)로 스크롤
      const page1Node = docEl.querySelector(`[${PARKED_PAGE_ATTR}="page-1"]`)!;
      io.emit([
        { target: page3, isIntersecting: false },
        { target: page1Node, isIntersecting: true },
      ]);
      docEl.editManager.selectLayout([frame1, frame1b]);
      expect(mountManager.pinnedIds).toEqual(["page-1"]);

      // 원거리 스크롤로 page-1이 비가시가 되고 page-2만 가시여도, 선택된 frame1/1b의 page-1은 park되지 않는다
      const page2Node = docEl.querySelector(`[${PARKED_PAGE_ATTR}="page-2"]`)!;
      expect(page2Node).not.toBeNull();
      io.emit([{ target: page2Node, isIntersecting: true }]);
      expect(mountManager.mountedIds).toContain("page-2");
      io.emit([{ target: page1, isIntersecting: false }]);
      expect(mountManager.mountedIds).toContain("page-2");
      expect(docEl.parkedPageIds).toEqual(["page-3"]);
      expect(docEl.editManager.selectedLayouts).toEqual([frame1, frame1b]);
      expect(frame1.isConnected).toBe(true);

      // 3. 다중 페이지 선택(page-1 + page-3) -> page-3 unpark(또는 mount 유지) 및 양쪽 pin
      docEl.ensureTextFrameMounted("tf-3");
      docEl.editManager.selectLayout([frame1, frame3]);
      expect(new Set(mountManager.pinnedIds)).toEqual(new Set(["page-1", "page-3"]));
      expect(docEl.parkedPageIds).toEqual([]);

      // 4. 선택 전체 해제 -> 비가시 page-1, page-3이 즉시 park된다
      docEl.editManager.clearLayoutSelection();
      expect(mountManager.pinnedIds).toEqual([]);
      expect(new Set(docEl.parkedPageIds)).toEqual(new Set(["page-1", "page-3"]));

      // page-2 프레임 선택은 가시 페이지이므로 그대로 유지
      docEl.editManager.selectLayout(frame2);
      expect(mountManager.pinnedIds).toEqual(["page-2"]);

      mountManager.detach();
      docEl.setMountManager(null);
    } finally {
      io.restore();
      docEl.remove();
    }
  });

  it("does not prematurely park a newly selected page when thread/focus pins clear in refreshThreadConnectors", () => {
    const { docEl, frame3, tf1 } = setupThreePageDoc({ withThread: true });
    const io = installMockIO();
    try {
      const mountManager = new PageMountManager({ page: docEl, window: 0 });
      mountManager.attach();
      docEl.setMountManager(mountManager);

      const page2 = docEl.querySelector("#page-2")!;
      // page-2만 뷰포트 가시 상태
      io.emit([{ target: page2, isIntersecting: true }]);

      // 스레드 tf-1 포커스 -> _syncFocusedPagePin(page-1) & _syncThreadConnectorPins(page-1, page-2)
      docEl.ensureTextFrameMounted("tf-1");
      docEl.editManager.focusTextFrame(tf1);
      expect(mountManager.pinnedIds).toContain("page-1");

      // 원거리 page-3을 ensureMounted로 마운트한 직후 frame-3을 선택(텍스트 포커스/스레드 pin 해제와 동시 전환)
      // refreshThreadConnectors()가 _clearThreadConnectorPins()/_syncFocusedPagePin()의 unpin->_apply()보다
      // 먼저 _syncSelectedLayoutPins()를 수행하므로 page-3이 동기적으로 재-park되지 않아야 한다.
      docEl.ensureTextFrameMounted("tf-3");
      tf1.editController?.blur();
      docEl.editManager.selectLayout(frame3);

      expect(mountManager.pinnedIds).toContain("page-3");
      expect(docEl.parkedPageIds).not.toContain("page-3");
      expect(docEl.editManager.selectedLayouts).toEqual([frame3]);
      expect(frame3.isConnected).toBe(true);

      mountManager.detach();
      docEl.setMountManager(null);
    } finally {
      io.restore();
      docEl.remove();
    }
  });

  it("pins already-selected layout pages when setMountManager is attached after selection", () => {
    const { docEl, frame1 } = setupThreePageDoc();
    const io = installMockIO();
    try {
      docEl.editManager.selectLayout(frame1);

      const mountManager = new PageMountManager({ page: docEl, window: 0 });
      mountManager.attach();
      docEl.setMountManager(mountManager);

      expect(mountManager.pinnedIds).toEqual(["page-1"]);

      const page2 = docEl.querySelector("#page-2")!;
      io.emit([{ target: page2, isIntersecting: true }]);
      expect(docEl.parkedPageIds).toEqual(["page-3"]);

      mountManager.detach();
      docEl.setMountManager(null);
      expect(mountManager.pinnedIds).toEqual(["page-1"]); // setMountManager(null)은 detach된 기존 매니저를 건드리지 않는다
    } finally {
      io.restore();
      docEl.remove();
    }
  });

  it("unparks a parked page when its frame is selected and clears pins on editManager.reset()", () => {
    const { docEl, frame1 } = setupThreePageDoc();
    const io = installMockIO();
    try {
      const mountManager = new PageMountManager({ page: docEl, window: 0 });
      mountManager.attach();
      docEl.setMountManager(mountManager);

      const page2 = docEl.querySelector("#page-2")!;
      // page-2만 가시 -> page-1, page-3 park
      io.emit([{ target: page2, isIntersecting: true }]);
      expect(docEl.parkedPageIds).toContain("page-1");

      // parked 페이지(page-1)의 frame1을 선택 -> pin()이 _apply()로 즉시 unpark
      docEl.editManager.selectLayout(frame1);
      expect(mountManager.pinnedIds).toEqual(["page-1"]);
      expect(docEl.parkedPageIds).not.toContain("page-1");
      expect(frame1.isConnected).toBe(true);

      // mountManager가 연결된 상태에서 editManager.reset() 호출 시 pin이 정리되고 비가시 page-1이 다시 park된다
      docEl.editManager.reset();
      expect(mountManager.pinnedIds).toEqual([]);
      expect(docEl.parkedPageIds).toContain("page-1");

      mountManager.detach();
      docEl.setMountManager(null);
    } finally {
      io.restore();
      docEl.remove();
    }
  });

  it("resolves and unparks a parked page when selectLayout is called with a string frame id", () => {
    const { docEl } = setupThreePageDoc();
    const io = installMockIO();
    try {
      const mountManager = new PageMountManager({ page: docEl, window: 0 });
      mountManager.attach();
      docEl.setMountManager(mountManager);

      const page2 = docEl.querySelector("#page-2")!;
      io.emit([{ target: page2, isIntersecting: true }]);
      expect(docEl.parkedPageIds).toContain("page-1");

      // 문자열 ID로 parked 페이지의 프레임을 선택해도 findParkedElementById 폴백 + syncMountPins로 즉시 unpark/pin된다
      const selected = docEl.editManager.selectLayout("frame-1");
      expect(selected).toBe(true);
      expect(mountManager.pinnedIds).toEqual(["page-1"]);
      expect(docEl.parkedPageIds).not.toContain("page-1");
      expect(docEl.editManager.selectedLayoutIds).toEqual(["frame-1"]);

      mountManager.detach();
      docEl.setMountManager(null);
    } finally {
      io.restore();
      docEl.remove();
    }
  });

  it("syncs mount pins on blurImage and imageEditMode = false without stale focused-page pins", () => {
    const { docEl, frame1 } = setupThreePageDoc();
    const io = installMockIO();
    try {
      const img = document.createElement("x-layout-image");
      img.id = "img-1";
      frame1.appendChild(img);

      const mountManager = new PageMountManager({ page: docEl, window: 0 });
      mountManager.attach();
      docEl.setMountManager(mountManager);

      const page2 = docEl.querySelector("#page-2")!;

      // 이미지 포커스 진입 -> _focusedPagePinId + _selectedLayoutPinnedIds 모두 page-1 pin
      expect(docEl.editManager.focusImage(img)).toBe(true);
      expect(mountManager.pinnedIds).toEqual(["page-1"]);

      // 원거리 스크롤(page-2만 가시) 후에도 포커스된 이미지의 page-1은 park되지 않는다
      io.emit([{ target: page2, isIntersecting: true }]);
      expect(docEl.parkedPageIds).not.toContain("page-1");

      // blurImage() 호출 시 _focusedPagePinId가 즉시 해제되어야 이후 clearLayoutSelection(false) 후 잔류 pin이 남지 않는다
      expect(docEl.editManager.blurImage()).toBe(true);
      expect(mountManager.pinnedIds).toEqual(["page-1"]); // 부모 frame1 선택 pin은 유지
      docEl.editManager.clearLayoutSelection(false);
      expect(mountManager.pinnedIds).toEqual([]);
      expect(docEl.parkedPageIds).toContain("page-1");

      // page-1이 다시 가시 상태일 때 imageEditMode = false 경로에서도 _releaseImageFocus()가 syncMountPins()를 호출해 잔류 pin을 남기지 않는다
      const page1Node = docEl.querySelector(`[${PARKED_PAGE_ATTR}="page-1"]`)!;
      io.emit([{ target: page1Node, isIntersecting: true }]);
      const page1El = docEl.querySelector("#page-1")!;
      expect(docEl.editManager.focusImage(img)).toBe(true);
      expect(mountManager.pinnedIds).toEqual(["page-1"]);
      io.emit([{ target: page1El, isIntersecting: false }]);
      docEl.editManager.imageEditMode = false;
      docEl.editManager.clearLayoutSelection(false);
      expect(mountManager.pinnedIds).toEqual([]);
      expect(docEl.parkedPageIds).toContain("page-1");

      mountManager.detach();
      docEl.setMountManager(null);
    } finally {
      io.restore();
      docEl.remove();
    }
  });

  it("selects and unparks a parked page frame even when editableRootId is set to the document host", () => {
    const { docEl } = setupThreePageDoc();
    docEl.id = "doc-root";
    const io = installMockIO();
    try {
      const mountManager = new PageMountManager({ page: docEl, window: 0 });
      mountManager.attach();
      docEl.setMountManager(mountManager);

      const page2 = docEl.querySelector("#page-2")!;
      io.emit([{ target: page2, isIntersecting: true }]);
      expect(docEl.parkedPageIds).toContain("page-1");

      docEl.editManager.setSelectableRootId("doc-root");
      expect(docEl.editManager.selectLayout("frame-1")).toBe(true);
      expect(mountManager.pinnedIds).toEqual(["page-1"]);
      expect(docEl.parkedPageIds).not.toContain("page-1");

      mountManager.detach();
      docEl.setMountManager(null);
    } finally {
      io.restore();
      docEl.remove();
    }
  });

  it("syncs mount pins on focusImage without a LayoutFrameElement parent and blurImage by string id", () => {
    const { docEl } = setupThreePageDoc();
    const io = installMockIO();
    try {
      const page1El = docEl.querySelector("#page-1")!;
      const standaloneImg = document.createElement("x-layout-image");
      standaloneImg.id = "standalone-img";
      page1El.appendChild(standaloneImg);

      const mountManager = new PageMountManager({ page: docEl, window: 0 });
      mountManager.attach();
      docEl.setMountManager(mountManager);

      const page2 = docEl.querySelector("#page-2")!;
      io.emit([{ target: page2, isIntersecting: true }]);
      expect(docEl.parkedPageIds).toContain("page-1");

      // parked 페이지가 아니라 마운트 상태일 때 standaloneImg 포커스 -> _selectFrameForImage 조기 반환에도 syncMountPins로 pin 유지
      const page1Node = docEl.querySelector(`[${PARKED_PAGE_ATTR}="page-1"]`)!;
      io.emit([{ target: page1Node, isIntersecting: true }]);
      expect(docEl.editManager.focusImage(standaloneImg)).toBe(true);
      expect(mountManager.pinnedIds).toEqual(["page-1"]);

      // 비가시 전환 후에도 포커스 pin으로 page-1 유지
      io.emit([{ target: page1El, isIntersecting: false }]);
      expect(docEl.parkedPageIds).not.toContain("page-1");

      // 문자열 ID로 blurImage 호출 시 잔류 pin 해제 및 즉시 park
      expect(docEl.editManager.blurImage("standalone-img")).toBe(true);
      expect(mountManager.pinnedIds).toEqual([]);
      expect(docEl.parkedPageIds).toContain("page-1");

      mountManager.detach();
      docEl.setMountManager(null);
    } finally {
      io.restore();
      docEl.remove();
    }
  });

  it("focuses and unparks a parked page when focusImage is called by string id or element, while rejecting detached images", () => {
    const { docEl, frame1 } = setupThreePageDoc();
    const io = installMockIO();
    try {
      const img = document.createElement("x-layout-image");
      img.id = "parked-img";
      frame1.appendChild(img);

      const detachedImg = document.createElement("x-layout-image");
      detachedImg.id = "detached-img";

      const mountManager = new PageMountManager({ page: docEl, window: 0 });
      mountManager.attach();
      docEl.setMountManager(mountManager);

      const page2 = docEl.querySelector("#page-2")!;
      io.emit([{ target: page2, isIntersecting: true }]);
      expect(docEl.parkedPageIds).toContain("page-1");

      // 미연결 외부 이미지는 여전히 거부한다
      expect(docEl.editManager.focusImage(detachedImg)).toBe(false);

      // 문자열 ID로 parked 페이지의 이미지를 포커스해도 즉시 unpark/pin된다
      expect(docEl.editManager.focusImage("parked-img")).toBe(true);
      expect(mountManager.pinnedIds).toEqual(["page-1"]);
      expect(docEl.parkedPageIds).not.toContain("page-1");
      expect(img.isConnected).toBe(true);

      expect(docEl.editManager.blurImage()).toBe(true);
      docEl.editManager.clearLayoutSelection(false);
      expect(docEl.parkedPageIds).toContain("page-1");

      // parked 상태의 이미지 요소 참조를 직접 넘겨도 동일하게 unpark/pin된다
      expect(docEl.editManager.focusImage(img)).toBe(true);
      expect(mountManager.pinnedIds).toEqual(["page-1"]);
      expect(docEl.parkedPageIds).not.toContain("page-1");

      mountManager.detach();
      docEl.setMountManager(null);
    } finally {
      io.restore();
      docEl.remove();
    }
  });

  it("still syncs mount pins when selectLayout is called re-entrantly inside a focusChange listener", () => {
    const { docEl, tf1 } = setupThreePageDoc();
    const io = installMockIO();
    try {
      const mountManager = new PageMountManager({ page: docEl, window: 0 });
      mountManager.attach();
      docEl.setMountManager(mountManager);

      const page2 = docEl.querySelector("#page-2")!;
      io.emit([{ target: page2, isIntersecting: true }]);
      expect(docEl.parkedPageIds).toEqual(["page-1", "page-3"]);

      // focusChange 리스너(_dispatching === true) 내부에서 재진입으로 page-3 프레임을 선택해도
      // _dispatchLayoutSelection()이 _syncMountPins()를 건너뛰지 않고 page-3을 pin/unpark해야 한다.
      let reentrantTriggered = false;
      const listener = (): void => {
        if (reentrantTriggered) return;
        reentrantTriggered = true;
        docEl.editManager.selectLayout("frame-3");
      };
      docEl.editManager.addEventListener("focusChange", listener);

      docEl.ensureTextFrameMounted("tf-1");
      expect(docEl.editManager.focusTextFrame(tf1)).toBe(true);

      expect(reentrantTriggered).toBe(true);
      expect(docEl.editManager.selectedLayoutIds).toEqual(["frame-3"]);
      expect(mountManager.pinnedIds).toContain("page-3");
      expect(docEl.parkedPageIds).not.toContain("page-3");

      docEl.editManager.removeEventListener("focusChange", listener);
      mountManager.detach();
      docEl.setMountManager(null);
    } finally {
      io.restore();
      docEl.remove();
    }
  });
});
