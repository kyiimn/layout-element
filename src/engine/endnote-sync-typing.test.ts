import { describe, expect, it } from "vitest";
import { NORMAL_TAB_CHAR } from "@/constants";
import type { DocumentData, NoteItemData, StoryData } from "@/types";
import { applyEndnoteStoryTextToRegistry, syncEndnoteStories } from "./endnote-sync";

const bodyContent = (): (string | { content: string; endnoteId?: string })[] => [
  { content: "1", endnoteId: "en-1" },
  " 본문",
  "\n",
  { content: "2", endnoteId: "en-2" },
  " 본문",
];

const docWithEndnotes = (endnotes: NoteItemData[], stories?: StoryData[]): DocumentData => ({
  id: "doc-en-sync",
  width: 100,
  height: 100,
  columns: 1,
  gap: 0,
  paragraphStyle: { lineGap: 1.25 },
  textStyle: { fontFamily: "sans-serif", fontSize: 4 },
  endnotes,
  pages: [
    {
      id: "p1",
      pageNumber: 1,
      width: 100,
      height: 100,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
      children: [
        {
          type: "frame",
          id: "f1",
          position: "absolute",
          left: 10,
          top: 10,
          width: 80,
          height: 40,
          children: { type: "text-frame", id: "tf1", content: bodyContent() },
        },
      ],
    },
  ],
  ...(stories !== undefined && { stories }),
});

const plainOfStory = (story: StoryData | undefined): string =>
  typeof story?.content === "string"
    ? story.content
    : (story?.content ?? [])
        .map((c) => (typeof c === "string" ? c : c.content))
        .join("");

const endnoteStoryOf = (doc: DocumentData): StoryData | undefined =>
  doc.stories?.find((s) => s.role === "endnote");

describe("endnote story typing persistence (WU-NOTE-3 회귀)", () => {
  it("inserting another endnote does not erase typed endnote body text", () => {
    const doc = docWithEndnotes(
      [
        { id: "en-1", content: "" },
        { id: "en-2", content: "" },
      ],
      [
        {
          id: "story-endnotes",
          role: "endnote",
          textFrameIds: ["tf-en"],
          content: `미주\n1${NORMAL_TAB_CHAR}미주 1 본문 — 타이핑됨\n2${NORMAL_TAB_CHAR}`,
        },
      ],
    );
    const synced = syncEndnoteStories(doc);
    const story = endnoteStoryOf(synced);
    expect(story).toBeDefined();
    expect(plainOfStory(story)).toContain("타이핑됨");
  });

  it("mirrors typed story text into the registry (writeback contract)", () => {
    const doc = docWithEndnotes([
      { id: "en-1", content: "" },
      { id: "en-2", content: ["기존"] },
    ]);
    const story: StoryData = {
      id: "story-endnotes",
      role: "endnote",
      textFrameIds: ["tf-en"],
      content: ["미주\n", `1${NORMAL_TAB_CHAR}`, "첫 미주 타이핑", "\n", `2${NORMAL_TAB_CHAR}`, "기존", " 타이핑 연장"],
    };
    const changed = applyEndnoteStoryTextToRegistry(doc, story);
    expect(changed).toBe(true);
    expect(doc.endnotes?.[0]?.content).toBe("첫 미주 타이핑");
    const second = doc.endnotes?.[1]?.content;
    const secondPlain = typeof second === "string"
      ? second
      : (second ?? []).map((c) => (typeof c === "string" ? c : c.content)).join("");
    expect(secondPlain).toBe("기존 타이핑 연장");
  });

  it("re-sync with no user edits keeps the story unchanged (no churn)", () => {
    const doc = docWithEndnotes([
      { id: "en-1", content: "첫 미주" },
      { id: "en-2", content: "둘째 미주" },
    ]);
    const first = syncEndnoteStories(doc);
    const story = endnoteStoryOf(first);
    expect(story).toBeDefined();
    const resynced = syncEndnoteStories(first);
    expect(resynced).toBe(first);
    expect(resynced.stories?.find((s) => s.role === "endnote")).toBe(story);
  });

  it("deleting a note body block empties only that note's registry content", () => {
    const doc = docWithEndnotes([
      { id: "en-1", content: "첫 미주" },
      { id: "en-2", content: "둘째 미주" },
    ]);
    const story: StoryData = {
      id: "story-endnotes",
      role: "endnote",
      textFrameIds: ["tf-en"],
      content: ["미주\n", `1${NORMAL_TAB_CHAR}`, "\n", `2${NORMAL_TAB_CHAR}`, "둘째 미주"],
    };
    applyEndnoteStoryTextToRegistry(doc, story);
    expect(doc.endnotes?.[0]?.content).toBe("");
    expect(doc.endnotes?.[1]?.content).toBe("둘째 미주");

    const synced = syncEndnoteStories(doc);
    const plain = plainOfStory(endnoteStoryOf(synced));
    expect(plain).toContain("둘째 미주");
    expect(plain).not.toContain("첫 미주");
  });

  it("preserves multi-paragraph note bodies across resync", () => {
    const doc = docWithEndnotes([
      { id: "en-1", content: "첫 줄\n둘째 줄" },
      { id: "en-2", content: "미주 2" },
    ]);
    const resynced = syncEndnoteStories(doc);
    const plain = plainOfStory(endnoteStoryOf(resynced));
    expect(plain).toContain("첫 줄\n둘째 줄");
    expect(plain).toContain("미주 2");
  });

  it("keeps story-scoped endnote stories separated per story", () => {
    const doc = docWithEndnotes([
      { id: "en-1", content: "" },
      { id: "en-2", content: "" },
    ]);
    const withScope: DocumentData = {
      ...doc,
      endnoteOptions: {
        title: "미주",
        numberingStyle: "arabic",
        startAt: 1,
        restartEvery: "continuous",
        referencePosition: "superscript",
        separator: NORMAL_TAB_CHAR,
        scope: "story",
      },
    };
    // sync가 스코프별 스토리 id(본문 프레임 귀속)를 배정한 뒤에야 미러 대상 id가 확정된다
    const first = syncEndnoteStories(withScope);
    const scopedStory = first.stories?.find((s) => s.role === "endnote");
    expect(scopedStory).toBeDefined();
    expect(scopedStory?.id).not.toBe("story-endnotes");

    const cloned: DocumentData = JSON.parse(JSON.stringify(first));
    const clonedStory = cloned.stories?.find((s) => s.role === "endnote");
    if (clonedStory === undefined) throw new Error("endnote story missing");
    clonedStory.content = ["미주\n", `1${NORMAL_TAB_CHAR}`, "s1 미주 본문 타이핑"];
    const changed = applyEndnoteStoryTextToRegistry(cloned, clonedStory);
    expect(changed).toBe(true);
    expect(cloned.endnotes?.[0]?.content).toBe("s1 미주 본문 타이핑");
    expect(cloned.endnotes?.[1]?.content).toBe("");
  });
});

describe("note-body-preserving renumber (NOTE_NUMBERING_AND_ENDNOTE_CONTENT_SYNC 결함 회귀)", () => {
  it("신규 미주를 기존 참조 앞에 삽입해도 기존 본문이 노트에 귀속 유지된다", () => {
    const sep = NORMAL_TAB_CHAR;
    const story: StoryData = {
      id: "story-endnotes",
      role: "endnote",
      textFrameIds: ["tf-en"],
      content: ["미주", "\n", `1${sep}`, "미주첫번째설명"],
    };
    const doc = docWithEndnotes(
      [
        { id: "en-1", content: "미주첫번째설명" },
        { id: "en-2", content: "" },
      ],
      [story],
    );
    const body: (string | { content: string; endnoteId?: string })[] = [
      { content: "1", endnoteId: "en-2" },
      { content: "2", endnoteId: "en-1" },
    ];
    (doc.pages?.[0]?.children?.[0]?.children as { content: unknown }).content = ["본문", ...body];

    const synced = syncEndnoteStories(doc);
    const noteStory = synced.stories?.find((s) => s.role === "endnote");
    expect(noteStory).toBeDefined();
    const plain = plainOfStory(noteStory);
    expect(plain).toContain("미주첫번째설명");
    expect(doc.endnotes?.[0]?.content).toBe("미주첫번째설명");
    expect(doc.endnotes?.[1]?.content).toBe("");
  });

  it("생성 직후(대응 블록 부재) 미주의 레지스트리 본문이 소각되지 않는다", () => {
    const sep = NORMAL_TAB_CHAR;
    const story: StoryData = {
      id: "story-endnotes",
      role: "endnote",
      textFrameIds: ["tf-en"],
      content: ["미주", "\n", `1${sep}`, "미주본문A"],
    };
    const doc = docWithEndnotes(
      [
        { id: "en-1", content: "미주본문A" },
        { id: "en-2", content: "미주본문B" },
      ],
      [story],
    );
    const body: (string | { content: string; endnoteId?: string })[] = [
      { content: "1", endnoteId: "en-1" },
      "\n",
      { content: "2", endnoteId: "en-2" },
    ];
    (doc.pages?.[0]?.children?.[0]?.children as { content: unknown }).content = ["본문", ...body];

    const synced = syncEndnoteStories(doc);
    const plain = plainOfStory(synced.stories?.find((s) => s.role === "endnote"));
    expect(plain).toContain("미주본문A");
    expect(plain).toContain("미주본문B");
    expect(doc.endnotes?.[0]?.content).toBe("미주본문A");
    expect(doc.endnotes?.[1]?.content).toBe("미주본문B");
  });

  it("객체 키 순서가 다른 스타일이 있어도 동일 내용이면 스토리를 재작성하지 않는다", () => {
    const sep = NORMAL_TAB_CHAR;
    const baseDoc = docWithEndnotes([{ id: "en-1", content: [{ content: "본문", textInlineStyle: { fontWeight: 700, fontStyle: "italic" } }] }]);
    const firstSync = syncEndnoteStories(baseDoc);
    const story = firstSync.stories?.find((s) => s.role === "endnote");
    expect(story).toBeDefined();
    if (!story) return;

    // 키 순서를 뒤집은 동일 스타일로 교체
    const reorderedStory: StoryData = {
      ...story,
      content: [
        "미주",
        "\n",
        `1${sep}`,
        { content: "본문", textInlineStyle: { fontStyle: "italic", fontWeight: 700 } },
      ],
    };
    const reorderedDoc: DocumentData = {
      ...firstSync,
      stories: (firstSync.stories ?? []).map((s) => (s.role === "endnote" ? reorderedStory : s)),
    };
    const resynced = syncEndnoteStories(reorderedDoc);
    expect(resynced).toBe(reorderedDoc);
  });

  it("다문단 미주 내부의 빈 문단(\\n\\n)이 역매핑 및 재동기화에서 보존된다", () => {
    const sep = NORMAL_TAB_CHAR;
    const doc = docWithEndnotes([
      { id: "en-1", content: "첫 문단\n\n둘째 문단" },
      { id: "en-2", content: "다음 미주" },
    ]);
    const synced = syncEndnoteStories(doc);
    const story = endnoteStoryOf(synced);
    expect(story).toBeDefined();
    if (!story) return;

    const changed = applyEndnoteStoryTextToRegistry(synced, {
      ...story,
      content: ["미주\n", `1${sep}첫 문단`, "\n", "\n", "둘째 문단", "\n", `2${sep}다음 미주`],
    });
    expect(changed).toBe(false);
    expect(synced.endnotes?.[0]?.content).toBe("첫 문단\n\n둘째 문단");

    const afterMutate = applyEndnoteStoryTextToRegistry(synced, {
      ...story,
      content: ["미주\n", `1${sep}첫 문단`, "\n", "\n", "수정된 둘째 문단", "\n", `2${sep}다음 미주`],
    });
    expect(afterMutate).toBe(true);
    expect(synced.endnotes?.[0]?.content).toBe("첫 문단\n\n수정된 둘째 문단");
  });
});
