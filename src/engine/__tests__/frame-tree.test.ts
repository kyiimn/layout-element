import { describe, expect, it } from "vitest";
import {
  cloneFrameTreeDeep,
  mapFrameTreeShallow,
  walkFrameTree,
} from "../frame-tree";

type TestNode = {
  id: string;
  children?: TestNode[];
};

describe("frame-tree", () => {
  it("caps recursion depth at MAX_RECURSION_DEPTH (128) without stack overflow", () => {
    const root: TestNode = { id: "n0" };
    let cursor = root;
    for (let i = 1; i <= 150; i += 1) {
      const next: TestNode = { id: `n${i}` };
      cursor.children = [next];
      cursor = next;
    }

    let maxSeenDepth = -1;
    walkFrameTree([root], (_node, depth) => {
      if (depth > maxSeenDepth) maxSeenDepth = depth;
    });
    expect(maxSeenDepth).toBe(128);
  });

  it("terminates on cyclic frame references and supports pre/post ordering", () => {
    const a: TestNode = { id: "a" };
    const b: TestNode = { id: "b", children: [a] };
    a.children = [b];

    const pre: string[] = [];
    walkFrameTree([a], (n) => {
      pre.push(n.id);
    }, { order: "pre" });
    expect(pre).toEqual(["a", "b"]);

    const post: string[] = [];
    walkFrameTree([a], (n) => {
      post.push(n.id);
    }, { order: "post" });
    expect(post).toEqual(["b", "a"]);
  });

  it("preserves structural sharing references for unchanged branches and deep-clones frozen trees", () => {
    const unchanged: TestNode = { id: "keep", children: [{ id: "keep-child" }] };
    const target: TestNode = { id: "change" };
    const tree: TestNode[] = [unchanged, target];

    const mapped = mapFrameTreeShallow(tree, (node) =>
      node.id === "change" ? { ...node, id: "changed" } : node,
    );
    expect(mapped).not.toBe(tree);
    expect(mapped[0]).toBe(unchanged);
    expect(mapped[1]).toEqual({ id: "changed" });

    const frozen = Object.freeze([Object.freeze({ id: "f1", children: Object.freeze([{ id: "f2" }]) })]);
    const cloned = cloneFrameTreeDeep(frozen as unknown as TestNode[]);
    expect(cloned).toEqual([{ id: "f1", children: [{ id: "f2" }] }]);
    expect(cloned).not.toBe(frozen);
    expect(cloned[0]).not.toBe(frozen[0]);
  });
});
