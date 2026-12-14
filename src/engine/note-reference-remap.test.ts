import { describe, expect, it } from "vitest";
import type { FrameData, NoteItemData, TextFrameData, TextInlineData } from "@/types";
import { collectReferencedNoteIds, remapNoteReferences } from "./note-reference-remap";

const makeFrame = (): FrameData => ({
  type: "frame",
  id: "f1",
  position: "absolute",
  left: 0,
  top: 0,
  width: 100,
  height: 100,
  children: {
    type: "text-frame",
    id: "tf1",
    content: [
      "본문",
      { content: "1", footnoteId: "fn-1" },
      " 중간 ",
      { content: "2", endnoteId: "en-1" },
    ],
  },
});

describe("remapNoteReferences", () => {
  it("remaps footnote/endnote reference ids and returns new entries preserving content", () => {
    const frames = [makeFrame()];
    const footnotes: NoteItemData[] = [{ id: "fn-1", content: "각주 본문" }];
    const endnotes: NoteItemData[] = [{ id: "en-1", content: "미주 본문" }];

    const remapped = remapNoteReferences(frames, footnotes, endnotes);

    const content = (remapped.frames[0]!.children as TextFrameData).content as (string | TextInlineData)[];
    const fnItem = content.find((i): i is TextInlineData => typeof i !== "string" && i.footnoteId !== undefined);
    const enItem = content.find((i): i is TextInlineData => typeof i !== "string" && i.endnoteId !== undefined);

    expect(fnItem?.footnoteId).toBeDefined();
    expect(fnItem?.footnoteId).not.toBe("fn-1");
    expect(fnItem?.footnoteId).toBe(remapped.footnotes[0]?.id);

    expect(enItem?.endnoteId).toBeDefined();
    expect(enItem?.endnoteId).not.toBe("en-1");
    expect(enItem?.endnoteId).toBe(remapped.endnotes[0]?.id);

    expect(remapped.footnotes).toHaveLength(1);
    expect(remapped.footnotes[0]?.content).toBe("각주 본문");
    expect(remapped.endnotes).toHaveLength(1);
    expect(remapped.endnotes[0]?.content).toBe("미주 본문");
  });

  it("collects referenced note ids", () => {
    const ids = collectReferencedNoteIds([makeFrame()]);
    expect(ids.footnoteIds).toEqual(["fn-1"]);
    expect(ids.endnoteIds).toEqual(["en-1"]);
  });

  it("leaves unmatched references untouched and omits missing entries", () => {
    const frames = [makeFrame()];
    const remapped = remapNoteReferences(frames, [], []);

    expect(remapped.footnotes).toHaveLength(0);
    expect(remapped.endnotes).toHaveLength(0);
    const content = (remapped.frames[0]!.children as TextFrameData).content as (string | TextInlineData)[];
    const fnItem = content.find((i): i is TextInlineData => typeof i !== "string" && i.footnoteId !== undefined);
    expect(fnItem?.footnoteId).toBe("fn-1");
  });
});
