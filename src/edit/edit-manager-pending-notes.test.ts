// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { FrameData, NoteItemData } from "@/types";
import { EditManager } from "./edit-manager";

type PendingNotesHarness = {
  _pendingNoteEntries: { footnotes: NoteItemData[]; endnotes: NoteItemData[] } | null;
  _placeGunItems: unknown[];
  _placeGunPaused: boolean;
  _placeGunController: unknown;
  _syncPlaceGunController: () => void;
  _dispatchPlaceGunChange: () => void;
  addDuplicatedNotes: ReturnType<typeof vi.fn>;
  setPendingNoteEntries: EditManager["setPendingNoteEntries"];
  flushPendingNoteEntries: EditManager["flushPendingNoteEntries"];
  unloadPlaceGun: EditManager["unloadPlaceGun"];
  loadPlaceGun: EditManager["loadPlaceGun"];
};

const makeFrameWithNote = (id: string, footnoteId: string): FrameData => ({
  type: "frame",
  id,
  position: "absolute",
  left: 0,
  top: 0,
  width: 50,
  height: 50,
  children: {
    type: "text-frame",
    id: `tf-${id}`,
    content: ["본문", { content: "1", footnoteId }],
  },
});

const createPendingNotesHarness = () => {
  const manager = Object.create(EditManager.prototype) as unknown as PendingNotesHarness;
  manager._pendingNoteEntries = null;
  manager._placeGunItems = [];
  manager._placeGunPaused = false;
  manager._placeGunController = null;
  manager._syncPlaceGunController = vi.fn();
  manager._dispatchPlaceGunChange = vi.fn();
  const addDuplicatedNotes = vi.fn(() => true);
  manager.addDuplicatedNotes = addDuplicatedNotes;
  return { manager, addDuplicatedNotes };
};

describe("EditManager pending note entries (partial Place Gun placement)", () => {
  it("commits only the notes referenced by the placed frame and discards unplaced ones on unload", () => {
    const { manager, addDuplicatedNotes } = createPendingNotesHarness();
    const frameA = makeFrameWithNote("f-a", "fn-a");
    const fnA: NoteItemData = { id: "fn-a", content: "각주 A" };
    const fnB: NoteItemData = { id: "fn-b", content: "각주 B" };

    manager.setPendingNoteEntries([fnA, fnB], []);
    manager.flushPendingNoteEntries(frameA);

    expect(addDuplicatedNotes).toHaveBeenCalledTimes(1);
    expect(addDuplicatedNotes).toHaveBeenCalledWith([fnA], []);
    expect(manager._pendingNoteEntries).toEqual({ footnotes: [fnB], endnotes: [] });

    manager._placeGunItems = [{}];
    manager.unloadPlaceGun();
    expect(manager._pendingNoteEntries).toBeNull();
  });

  it("clears pending notes when loadPlaceGun([]) is called", () => {
    const { manager } = createPendingNotesHarness();
    manager.setPendingNoteEntries([{ id: "fn-a", content: "각주 A" }], []);
    manager._placeGunItems = [{}];

    manager.loadPlaceGun([]);

    expect(manager._pendingNoteEntries).toBeNull();
  });
});
