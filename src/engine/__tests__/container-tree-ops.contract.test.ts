import { describe, expect, it } from "vitest";
import {
  appendFrameToContainer,
  findOwningPageEngine,
  reparentFrameBetweenContainers,
  type ContainerTreeGuards,
  type TreeFrameContainerLike,
  type TreeFrameLike,
  type TreePageContainerLike,
  type TreeTableCellContainerLike,
} from "../container-tree-ops";
import { FrameEngine } from "../frame-engine";
import { PageEngine } from "../page-engine";
import { TableCellEngine } from "../table-engine";
import type { ColorRegistryEngine, FontLoaderEngine } from "../types";
import type { FrameData, PageData } from "@/types";

type MockFrame = TreeFrameLike<{ id?: string }> & { kind: "frame" };

class MockFrameContainer implements TreeFrameContainerLike<MockFrame> {
  kind = "frame" as const;
  parent: unknown = null;
  childEngines: unknown[] = [];
  childrenData: { id?: string }[] = [];
  generation = 0;
  dirty = false;

  _removeFrameDataFromChildren(frameId: string): void {
    this.childrenData = this.childrenData.filter((d) => d.id !== frameId);
  }
  _appendChildFrameData(frameData: { id?: string }): void {
    this.childrenData = [...this.childrenData, frameData];
  }
  _markDirtyAndBumpGeneration(): void {
    this.generation++;
    this.dirty = true;
  }
  _setChildEngines(next: unknown[]): void {
    this.childEngines = next;
  }
}

class MockPageContainer implements TreePageContainerLike<MockFrame> {
  kind = "page" as const;
  childFrameEngines: MockFrame[] = [];
  childrenData: { id?: string }[] = [];
  generation = 0;
  dirty = false;

  _removeFrameDataFromChildren(frameId: string): void {
    this.childrenData = this.childrenData.filter((d) => d.id !== frameId);
  }
  _appendChildFrameData(frameData: { id?: string }): void {
    this.childrenData = [...this.childrenData, frameData];
  }
  _markDirtyAndBumpGeneration(): void {
    this.generation++;
    this.dirty = true;
  }
  _setChildFrameEngines(next: MockFrame[]): void {
    this.childFrameEngines = next;
  }
}

class MockCellContainer implements TreeTableCellContainerLike<MockFrame> {
  kind = "cell" as const;
  parentFrame: MockFrame | null = null;
  frameEngine: MockFrame | null = null;
  generation = 0;
  dirty = false;

  _detachFrameEngineWithoutReparent(frame: MockFrame): void {
    if (this.frameEngine === frame) {
      this.frameEngine = null;
      this.generation++;
      this.dirty = true;
    }
  }
  _attachFrameEngineDirect(frame: MockFrame): void {
    this.frameEngine = frame;
    this.generation++;
    this.dirty = true;
  }
}

const mockGuards: ContainerTreeGuards<
  MockFrame,
  MockFrameContainer,
  MockPageContainer,
  MockCellContainer
> = {
  isFrameContainer: (n): n is MockFrameContainer => n instanceof MockFrameContainer,
  isPageContainer: (n): n is MockPageContainer => n instanceof MockPageContainer,
  isTableCellContainer: (n): n is MockCellContainer => n instanceof MockCellContainer,
};

const makeMockFrame = (id: string, parent: unknown): MockFrame => ({
  kind: "frame",
  parent,
  data: { id },
});

describe("container-tree-ops unit contracts (NG-03)", () => {
  it("Bug #1: Page -> Frame reparent pushes child into Frame.childEngines and bumps both generations", () => {
    const page = new MockPageContainer();
    const target = new MockFrameContainer();
    const child = makeMockFrame("c1", page);
    page.childFrameEngines = [child];
    page.childrenData = [child.data];

    reparentFrameBetweenContainers(child, target, mockGuards);

    expect(child.parent).toBe(target);
    expect(page.childFrameEngines).toEqual([]);
    expect(page.childrenData).toEqual([]);
    expect(page.dirty).toBe(true);
    expect(page.generation).toBe(1);

    expect(target.childEngines).toEqual([child]);
    expect(target.childrenData).toEqual([child.data]);
    expect(target.dirty).toBe(true);
    expect(target.generation).toBe(1);
  });

  it("Bug #2: appendFrameToContainer on same parent is idempotent", () => {
    const frameParent = new MockFrameContainer();
    const child = makeMockFrame("c2", frameParent);
    frameParent.childEngines = [child];
    frameParent.childrenData = [child.data];

    appendFrameToContainer(child, frameParent, mockGuards);

    expect(frameParent.childEngines).toHaveLength(1);
    expect(frameParent.childrenData).toHaveLength(1);
    expect(frameParent.generation).toBe(0);
    expect(frameParent.dirty).toBe(false);
  });

  it("Bug #3: FrameA -> FrameB reparent marks both FrameA and FrameB dirty with generation +1", () => {
    const frameA = new MockFrameContainer();
    const frameB = new MockFrameContainer();
    const child = makeMockFrame("c3", frameA);
    frameA.childEngines = [child];
    frameA.childrenData = [child.data];

    reparentFrameBetweenContainers(child, frameB, mockGuards);

    expect(frameA.childEngines).toEqual([]);
    expect(frameA.dirty).toBe(true);
    expect(frameA.generation).toBe(1);
    expect(frameB.childEngines).toEqual([child]);
    expect(frameB.dirty).toBe(true);
    expect(frameB.generation).toBe(1);
  });

  it("Bug #4: TableCell <-> Page reparent updates dirty/generation and frameEngine on both sides", () => {
    const page = new MockPageContainer();
    const cell = new MockCellContainer();
    const child = makeMockFrame("c4", page);
    page.childFrameEngines = [child];
    page.childrenData = [child.data];

    reparentFrameBetweenContainers(child, cell, mockGuards);
    expect(cell.frameEngine).toBe(child);
    expect(cell.dirty).toBe(true);
    expect(cell.generation).toBe(1);
    expect(page.childFrameEngines).toEqual([]);
    expect(page.dirty).toBe(true);
    expect(page.generation).toBe(1);

    cell.dirty = false;
    page.dirty = false;

    reparentFrameBetweenContainers(child, page, mockGuards);
    expect(cell.frameEngine).toBeNull();
    expect(cell.dirty).toBe(true);
    expect(cell.generation).toBe(2);
    expect(page.childFrameEngines).toEqual([child]);
    expect(page.dirty).toBe(true);
    expect(page.generation).toBe(2);
  });

  it("findOwningPageEngine walks nested Frame -> TableCell -> Frame -> Page and breaks cycles", () => {
    const page = new MockPageContainer();
    const outer = new MockFrameContainer();
    outer.parent = page;
    const cell = new MockCellContainer();
    cell.parentFrame = outer as unknown as MockFrame;
    const inner = new MockFrameContainer();
    inner.parent = cell;

    expect(findOwningPageEngine(inner, mockGuards)).toBe(page);

    // Cycle guard
    const a = new MockFrameContainer();
    const b = new MockFrameContainer();
    a.parent = b;
    b.parent = a;
    expect(findOwningPageEngine(a, mockGuards)).toBeNull();
  });
});

describe("container-tree-ops real engine integration (NG-04)", () => {
  const fl = {
    ready: true,
    revision: 0,
    init: async () => {},
    getParsedFont: () => null,
    getFontFamily: () => "Test",
  } as unknown as FontLoaderEngine;
  const cr = {
    revision: 0,
    getColor: () => undefined,
    getSwatch: () => undefined,
  } as unknown as ColorRegistryEngine;

  const pageData = {
    id: "p1",
    width: 210,
    height: 297,
    columns: 1,
    gap: 0,
    padding: { top: 0, right: 0, bottom: 0, left: 0 },
  } as unknown as PageData;

  const makeFrameData = (id: string): FrameData =>
    ({
      id,
      position: "absolute",
      left: 0,
      top: 0,
      width: 50,
      height: 50,
      zIndex: 0,
    }) as unknown as FrameData;

  it("reparents a real FrameEngine from PageEngine into another FrameEngine and keeps append idempotent", () => {
    const page = PageEngine.create(pageData, fl, cr, 4);
    const parentFrame = FrameEngine.create(makeFrameData("parent"), page);
    const childFrame = FrameEngine.create(makeFrameData("child"), page);
    page.appendChildFrameEngine(parentFrame);
    page.appendChildFrameEngine(childFrame);

    // Bug #2: repeated append on same parent must not duplicate
    const lenBefore = page.childFrameEngines.length;
    page.appendChildFrameEngine(childFrame);
    expect(page.childFrameEngines.length).toBe(lenBefore);

    // Bug #1: Page -> Frame reparent pushes into childEngines and removes from page
    page.reparentFrameEngine(childFrame, parentFrame);
    expect(childFrame.parent).toBe(parentFrame);
    expect(parentFrame.childEngines).toContain(childFrame);
    expect(page.childFrameEngines).not.toContain(childFrame);

    // Bug #2 on FrameEngine
    const childLenBefore = parentFrame.childEngines.length;
    parentFrame.appendChildFrameEngine(childFrame);
    expect(parentFrame.childEngines.length).toBe(childLenBefore);

    // Bug #4: Frame -> TableCell -> Page
    const cell = new TableCellEngine();
    parentFrame.reparentFrameEngine(childFrame, cell);
    expect(cell.frameEngine).toBe(childFrame);
    expect(parentFrame.childEngines).not.toContain(childFrame);

    page.appendChildFrameEngine(childFrame);
    expect(cell.frameEngine).toBeNull();
    expect(page.childFrameEngines).toContain(childFrame);
  });
});
