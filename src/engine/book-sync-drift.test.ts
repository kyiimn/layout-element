import { describe, expect, it } from "vitest";
import { detectBookSyncDrift, synchronizeBookDocument } from "./book-sync";
import type { BookSyncDriftItem } from "./book-sync";
import type {
  BookData,
  BookSyncOptions,
  CrossReferenceFormatData,
  DocumentData,
  EndnoteOptions,
  FootnoteOptions,
  MasterPageData,
  PageData,
  TocStyleDefinition,
} from "../types";
import { DEFAULT_ENDNOTE_OPTIONS, DEFAULT_FOOTNOTE_OPTIONS } from "../types";

const makePage = (id: string, extra: Partial<PageData> = {}): PageData => ({
  id,
  width: 210,
  height: 297,
  columns: 1,
  gap: 0,
  paragraphStyle: {},
  textStyle: {},
  ...extra,
});

const makeMaster = (
  id: string,
  prefix: string,
  name: string,
  extra: Partial<MasterPageData> = {},
): MasterPageData => ({
  id,
  prefix,
  name,
  pages: [makePage(`${id}-slot`)],
  ...extra,
});

const tocStyle = (id: string, name: string, level = 1): TocStyleDefinition => ({
  id,
  name,
  title: "목차",
  entries: [{ sourceStyleName: "제목", level }],
});

const xrefFormat = (
  id: string,
  name: string,
  type: "pageNum" | "fullPara" = "pageNum",
): CrossReferenceFormatData => ({
  id,
  name,
  buildingBlocks: [{ type }],
});

const footnoteOptions = (startAt: number): FootnoteOptions => ({
  ...DEFAULT_FOOTNOTE_OPTIONS,
  startAt,
});

const endnoteOptions = (title: string): EndnoteOptions => ({
  ...DEFAULT_ENDNOTE_OPTIONS,
  title,
});

const fullSourceDoc = (): DocumentData => ({
  id: "doc-source",
  width: 210,
  height: 297,
  columns: 1,
  gap: 0,
  paragraphStyle: {},
  textStyle: {},
  styles: [
    { name: "본문", textStyle: { fontSize: 4 }, paragraphStyle: { lineGap: 1.2 } },
    { name: "제목", textStyle: { fontSize: 8 }, paragraphStyle: {} },
    { name: "동일", textStyle: { fontSize: 5 }, paragraphStyle: {} },
    { name: "강조", type: "character", textStyle: { fontWeight: 700 } },
    { name: "신규문자", type: "character", textStyle: { fontWeight: 500 } },
  ],
  colors: {
    Black: { c: 0, m: 0, y: 0, k: 255 },
    Red: { c: 0, m: 255, y: 255, k: 0 },
  },
  masters: [
    makeMaster("src-m-a", "A", "본문 마스터"),
    makeMaster("src-m-b", "B", "챕터 마스터", { basedOnMasterId: "src-m-a" }),
    makeMaster("src-m-c", "", "이름 마스터"),
  ],
  tocStyles: [tocStyle("src-toc", "목차", 1), tocStyle("src-toc-new", "새목차")],
  crossReferenceFormats: [xrefFormat("src-xref", "형식", "pageNum"), xrefFormat("src-xref-new", "새형식")],
  lists: [
    { name: "figure", continueAcrossStories: true },
    { name: "sourceOnly", continueAcrossBook: true },
  ],
  footnoteOptions: footnoteOptions(2),
  endnoteOptions: endnoteOptions("미주2"),
});

const fullTargetDoc = (): DocumentData => ({
  id: "doc-target",
  width: 210,
  height: 297,
  columns: 1,
  gap: 0,
  paragraphStyle: {},
  textStyle: {},
  styles: [
    { name: "본문", textStyle: { fontSize: 3 }, paragraphStyle: { lineGap: 1.0 } },
    { name: "동일", textStyle: { fontSize: 5 }, paragraphStyle: {} },
    { name: "강조", type: "character", textStyle: { fontWeight: 400 } },
    { name: "대상전용", textStyle: { fontSize: 5 }, paragraphStyle: {} },
  ],
  colors: {
    Red: { c: 0, m: 0, y: 0, k: 100 },
    Blue: { c: 255, m: 0, y: 0, k: 0 },
  },
  masters: [
    makeMaster("tgt-m-a", "A", "본문 마스터"),
    makeMaster("tgt-m-c", "", "이름 마스터"),
  ],
  tocStyles: [tocStyle("tgt-toc", "목차", 2)],
  crossReferenceFormats: [xrefFormat("tgt-xref", "형식", "fullPara")],
  lists: [
    { name: "figure", continueAcrossStories: false },
    { name: "targetOnly" },
  ],
  footnoteOptions: footnoteOptions(1),
});

const makeBook = (
  documents: BookData["documents"],
  styleSourceDocumentId?: string,
): BookData => ({
  id: "book-1",
  name: "Book",
  documents,
  ...(styleSourceDocumentId !== undefined && { styleSourceDocumentId }),
});

const fullOptions: BookSyncOptions = {
  paragraphStyles: true,
  characterStyles: true,
  colors: true,
  masters: true,
  tocStyles: true,
  crossReferenceFormats: true,
  lists: true,
  footnoteOptions: true,
  endnoteOptions: true,
};

const toReportLabel = (item: BookSyncDriftItem): string => {
  switch (item.category) {
    case "paragraphStyles":
      return `paragraphStyle:${item.key}`;
    case "characterStyles":
      return `characterStyle:${item.key}`;
    case "colors":
      return `color:${item.key}`;
    case "masters":
      return `master:${item.key}`;
    case "tocStyles":
      return `tocStyle:${item.key}`;
    case "crossReferenceFormats":
      return `crossReferenceFormat:${item.key}`;
    case "lists":
      return `list:${item.key}`;
    case "footnoteOptions":
      return "footnoteOptions";
    case "endnoteOptions":
      return "endnoteOptions";
    default: {
      const exhaustive: never = item.category;
      return exhaustive;
    }
  }
};

const deepFreeze = <T>(value: T): T => {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
};

describe("detectBookSyncDrift — 동기화 패리티", () => {
  it("PV1: 전 9카테고리 드리프트 items가 synchronizeBookDocument 보고서와 집합·개수까지 일치한다", () => {
    const source = fullSourceDoc();
    const target = fullTargetDoc();
    const book = makeBook(
      [
        { id: "doc-source", title: "소스", sourceRef: "s.pubx" },
        { id: "doc-target", title: "대상", sourceRef: "t.pubx" },
      ],
      "doc-source",
    );
    const docsById = new Map([
      ["doc-source", source],
      ["doc-target", target],
    ]);

    const drift = detectBookSyncDrift(book, docsById, fullOptions);
    const { report } = synchronizeBookDocument(source, target, fullOptions);

    expect(drift.sourceDocumentId).toBe("doc-source");
    expect(drift.documents).toHaveLength(1);
    expect(drift.driftedDocumentIds).toEqual(["doc-target"]);

    const documentDrift = drift.documents[0];
    expect(documentDrift?.documentId).toBe("doc-target");
    const addedLabels = (documentDrift?.items ?? [])
      .filter((item) => item.kind === "added")
      .map(toReportLabel);
    const updatedLabels = (documentDrift?.items ?? [])
      .filter((item) => item.kind === "updated")
      .map(toReportLabel);

    expect([...addedLabels].sort()).toEqual([...report.added].sort());
    expect([...updatedLabels].sort()).toEqual([...report.updated].sort());
    expect(documentDrift?.counts).toEqual({
      added: report.counts.added,
      updated: report.counts.updated,
    });
    expect(documentDrift?.items.every((item) => item.kind === "added" || item.kind === "updated")).toBe(true);
    expect(addedLabels).toContain("paragraphStyle:제목");
    expect(addedLabels).toContain("characterStyle:신규문자");
    expect(addedLabels).toContain("color:Black");
    expect(addedLabels).toContain("master:B");
    expect(addedLabels).toContain("tocStyle:새목차");
    expect(addedLabels).toContain("crossReferenceFormat:새형식");
    expect(addedLabels).toContain("list:sourceOnly");
    expect(addedLabels).toContain("endnoteOptions");
    expect(updatedLabels).toContain("paragraphStyle:본문");
    expect(updatedLabels).toContain("characterStyle:강조");
    expect(updatedLabels).toContain("color:Red");
    expect(updatedLabels).toContain("master:A");
    expect(updatedLabels).toContain("master:이름 마스터");
    expect(updatedLabels).toContain("tocStyle:목차");
    expect(updatedLabels).toContain("crossReferenceFormat:형식");
    expect(updatedLabels).toContain("list:figure");
    expect(updatedLabels).toContain("footnoteOptions");
    expect([...addedLabels, ...updatedLabels]).not.toContain("paragraphStyle:대상전용");
    expect([...addedLabels, ...updatedLabels]).not.toContain("paragraphStyle:동일");
    expect([...addedLabels, ...updatedLabels]).not.toContain("master:C");
  });

  it("PV2: 마스터 id 보존·basedOnMasterId 리매핑 직후에는 드리프트가 없다", () => {
    const source = fullSourceDoc();
    const target = fullTargetDoc();
    const { document: synced } = synchronizeBookDocument(source, target, fullOptions);
    const book = makeBook(
      [
        { id: "doc-source", title: "소스", sourceRef: "s.pubx" },
        { id: "doc-target", title: "대상", sourceRef: "t.pubx" },
      ],
      "doc-source",
    );
    const drift = detectBookSyncDrift(
      book,
      new Map([
        ["doc-source", source],
        ["doc-target", synced],
      ]),
      fullOptions,
    );
    expect(drift.driftedDocumentIds).toEqual([]);
    expect(drift.documents).toEqual([
      { documentId: "doc-target", items: [], counts: { added: 0, updated: 0 } },
    ]);
    const masters = synced.masters ?? [];
    expect(masters.find((m) => m.prefix === "A")?.id).toBe("tgt-m-a");
    expect(masters.find((m) => m.prefix === "B")?.basedOnMasterId).toBe("tgt-m-a");
    expect(masters.find((m) => m.name === "이름 마스터")?.id).toBe("tgt-m-c");
  });

  it("PV3: TOC 스타일·상호참조 형식은 id가 달라도 name·내용이 같으면 드리프트가 없다", () => {
    const source: DocumentData = {
      ...fullSourceDoc(),
      styles: [],
      colors: undefined,
      masters: undefined,
      lists: undefined,
      footnoteOptions: undefined,
      endnoteOptions: undefined,
      tocStyles: [tocStyle("source-toc-id", "목차", 1)],
      crossReferenceFormats: [xrefFormat("source-xref-id", "형식", "pageNum")],
    };
    const target: DocumentData = {
      ...fullTargetDoc(),
      styles: [],
      colors: undefined,
      masters: undefined,
      lists: undefined,
      footnoteOptions: undefined,
      endnoteOptions: undefined,
      tocStyles: [tocStyle("target-toc-id", "목차", 1)],
      crossReferenceFormats: [xrefFormat("target-xref-id", "형식", "pageNum")],
    };
    const book = makeBook(
      [
        { id: "doc-source", title: "소스", sourceRef: "s.pubx" },
        { id: "doc-target", title: "대상", sourceRef: "t.pubx" },
      ],
      "doc-source",
    );
    const docsById = new Map([
      ["doc-source", source],
      ["doc-target", target],
    ]);
    expect(detectBookSyncDrift(book, docsById).driftedDocumentIds).toEqual([]);
    const { document: synced } = synchronizeBookDocument(source, target);
    expect(synced.tocStyles?.[0]?.id).toBe("target-toc-id");
    expect(synced.crossReferenceFormats?.[0]?.id).toBe("target-xref-id");
  });

  it("PV4/PV5: 비활성 카테고리는 미보고, 각주/미주 옵션은 true일 때만 보고, 대상 전용 항목은 드리프트가 아니다", () => {
    const source = fullSourceDoc();
    const target = fullTargetDoc();
    const book = makeBook(
      [
        { id: "doc-source", title: "소스", sourceRef: "s.pubx" },
        { id: "doc-target", title: "대상", sourceRef: "t.pubx" },
      ],
      "doc-source",
    );
    const docsById = new Map([
      ["doc-source", source],
      ["doc-target", target],
    ]);

    const disabled = detectBookSyncDrift(book, docsById, {
      paragraphStyles: false,
      characterStyles: false,
      colors: false,
      masters: false,
      tocStyles: false,
      crossReferenceFormats: false,
      lists: false,
    });
    expect(disabled.documents[0]?.items).toEqual([]);

    const defaults = detectBookSyncDrift(book, docsById);
    const defaultLabels = (defaults.documents[0]?.items ?? []).map(toReportLabel);
    expect(defaultLabels).not.toContain("footnoteOptions");
    expect(defaultLabels).not.toContain("endnoteOptions");
    expect(defaultLabels).not.toContain("paragraphStyle:대상전용");
    expect(defaultLabels).not.toContain("color:Blue");
    expect(defaultLabels).not.toContain("list:targetOnly");

    const withNotes = detectBookSyncDrift(book, docsById, {
      footnoteOptions: true,
      endnoteOptions: true,
    });
    const noteLabels = (withNotes.documents[0]?.items ?? []).map(toReportLabel);
    expect(noteLabels).toContain("footnoteOptions");
    expect(noteLabels).toContain("endnoteOptions");
  });

  it("PV6: source/문서 해석 — styleSource 미지정·목록 외 id는 documents[0], source 누락·대상 누락·동기화 상태 처리", () => {
    const source = fullSourceDoc();
    const syncedTarget: DocumentData = {
      ...structuredClone(source),
      id: "doc-clean",
    };
    const docsById = new Map([
      ["doc-source", source],
      ["doc-clean", syncedTarget],
    ]);

    const noSourceOption = detectBookSyncDrift(
      makeBook([
        { id: "doc-source", title: "소스", sourceRef: "s.pubx" },
        { id: "doc-clean", title: "대상", sourceRef: "c.pubx" },
      ]),
      docsById,
    );
    expect(noSourceOption.sourceDocumentId).toBe("doc-source");
    expect(noSourceOption.driftedDocumentIds).toEqual([]);
    expect(noSourceOption.documents).toHaveLength(1);
    expect(noSourceOption.documents[0]?.items).toEqual([]);

    const missingOption = detectBookSyncDrift(
      makeBook(
        [
          { id: "doc-source", title: "소스", sourceRef: "s.pubx" },
          { id: "doc-clean", title: "대상", sourceRef: "c.pubx" },
        ],
        "not-in-book",
      ),
      docsById,
    );
    expect(missingOption.sourceDocumentId).toBe("doc-source");

    const sourceMissing = detectBookSyncDrift(
      makeBook([
        { id: "doc-source", title: "소스", sourceRef: "s.pubx" },
        { id: "doc-clean", title: "대상", sourceRef: "c.pubx" },
      ]),
      new Map([["doc-clean", syncedTarget]]),
    );
    expect(sourceMissing).toEqual({
      sourceDocumentId: "doc-source",
      documents: [],
      driftedDocumentIds: [],
    });

    const targetMissing = detectBookSyncDrift(
      makeBook([
        { id: "doc-source", title: "소스", sourceRef: "s.pubx" },
        { id: "doc-missing", title: "누락", sourceRef: "m.pubx" },
        { id: "doc-clean", title: "정상", sourceRef: "c.pubx" },
      ]),
      docsById,
    );
    expect(targetMissing.documents.map((doc) => doc.documentId)).toEqual(["doc-clean"]);
    expect(targetMissing.driftedDocumentIds).toEqual([]);
  });

  it("PV7: 입력 book/docsById를 변이하지 않는다", () => {
    const source = deepFreeze(fullSourceDoc());
    const target = deepFreeze(fullTargetDoc());
    const book = deepFreeze(
      makeBook(
        [
          { id: "doc-source", title: "소스", sourceRef: "s.pubx" },
          { id: "doc-target", title: "대상", sourceRef: "t.pubx" },
        ],
        "doc-source",
      ),
    );
    const sourceSnapshot = JSON.stringify(source);
    const targetSnapshot = JSON.stringify(target);
    const bookSnapshot = JSON.stringify(book);

    expect(() =>
      detectBookSyncDrift(
        book,
        new Map([
          ["doc-source", source],
          ["doc-target", target],
        ]),
        fullOptions,
      ),
    ).not.toThrow();
    expect(JSON.stringify(source)).toBe(sourceSnapshot);
    expect(JSON.stringify(target)).toBe(targetSnapshot);
    expect(JSON.stringify(book)).toBe(bookSnapshot);
  });

  it("P63-M-F (T2-03): planColors resolves intra-source NFC/NFD collisions NFC-first regardless of key order", () => {
    const nfc = "Caf\u00e9";
    const nfd = nfc.normalize("NFD");
    const spotA = {
      kind: "base" as const,
      colorType: "spot" as const,
      colorModel: "cmyk" as const,
      cmyk: { c: 255, m: 0, y: 0, k: 0 },
      spotName: nfc,
    };
    const spotB = {
      kind: "base" as const,
      colorType: "spot" as const,
      colorModel: "cmyk" as const,
      cmyk: { c: 0, m: 255, y: 0, k: 0 },
      spotName: nfd,
    };
    const makeBaseDoc = (id: string, overrides: Partial<DocumentData>): DocumentData => ({
      id,
      pageWidth: 210,
      pageHeight: 297,
      textStyle: {},
      pages: [],
      ...overrides,
    } as DocumentData);
    const run = (colors: NonNullable<DocumentData["colors"]>) => {
      const src = makeBaseDoc("src", { colors });
      const tgt = makeBaseDoc("tgt", { colors: {} });
      return synchronizeBookDocument(src, tgt, { colors: true });
    };
    const { document: doc1 } = run({ [nfc]: spotA, [nfd]: spotB });
    const { document: doc2 } = run({ [nfd]: spotB, [nfc]: spotA });
    expect(doc1.colors?.[nfc]).toEqual(spotA);
    expect(doc2.colors?.[nfc]).toEqual(spotA);
    expect(doc1.colors?.[nfd]).toBeUndefined();
    expect(doc2.colors?.[nfd]).toBeUndefined();
  });

  it("P63-M-G (T2-04): remapInkManagerByNfcMap keeps valid NFD override over self-alias-only NFC entry", () => {
    const nfc = "Caf\u00e9";
    const nfd = nfc.normalize("NFD");
    const spot = {
      kind: "base" as const,
      colorType: "spot" as const,
      colorModel: "cmyk" as const,
      cmyk: { c: 0, m: 255, y: 0, k: 0 },
      spotName: nfc,
    };
    const makeBaseDoc = (id: string, overrides: Partial<DocumentData>): DocumentData => ({
      id,
      pageWidth: 210,
      pageHeight: 297,
      textStyle: {},
      pages: [],
      ...overrides,
    } as DocumentData);
    const src = makeBaseDoc("src", { colors: { [nfc]: spot } });
    const tgt = makeBaseDoc("tgt", {
      colors: { [nfd]: spot },
      inkManager: { inks: { [nfc]: { aliasTo: nfd }, [nfd]: { convertToProcess: true } } },
    });
    const { document: syncedDoc } = synchronizeBookDocument(src, tgt, { colors: true });
    expect(syncedDoc.inkManager?.inks?.[nfc]).toEqual({ convertToProcess: true });
  });

  it("P63-M-H (T2-05): detectBookSyncDrift and synchronizeBookDocument agree on body-only NFD remap", () => {
    const nfc = "Caf\u00e9";
    const nfd = nfc.normalize("NFD");
    const spot = {
      kind: "base" as const,
      colorType: "spot" as const,
      colorModel: "cmyk" as const,
      cmyk: { c: 0, m: 255, y: 0, k: 0 },
      spotName: nfc,
    };
    const makeBaseDoc = (id: string, overrides: Partial<DocumentData>): DocumentData => ({
      id,
      pageWidth: 210,
      pageHeight: 297,
      textStyle: {},
      pages: [],
      ...overrides,
    } as DocumentData);
    const src = makeBaseDoc("doc-source", { colors: { [nfd]: { ...spot, spotName: nfd } } });
    const tgt = makeBaseDoc("doc-target", {
      colors: { [nfc]: spot },
      textStyle: { color: nfd },
    });
    const book = makeBook(
      [
        { id: "doc-source", title: "소스", sourceRef: "s.pubx" },
        { id: "doc-target", title: "대상", sourceRef: "t.pubx" },
      ],
      "doc-source",
    );
    const drift1 = detectBookSyncDrift(
      book,
      new Map([
        ["doc-source", src],
        ["doc-target", tgt],
      ]),
      { colors: true },
    );
    expect(drift1.driftedDocumentIds).toEqual(["doc-target"]);

    const { document: syncedDoc, report: syncedReport } = synchronizeBookDocument(src, tgt, { colors: true });
    expect(syncedReport.updated).toContain(`color:${nfc}`);
    expect(syncedDoc.textStyle?.color).toBe(nfc);

    const drift2 = detectBookSyncDrift(
      book,
      new Map([
        ["doc-source", src],
        ["doc-target", syncedDoc],
      ]),
      { colors: true },
    );
    expect(drift2.driftedDocumentIds).toEqual([]);
  });

  it("P63.1-M-B: detectBookSyncDrift and synchronizeBookDocument detect NFD remap in stories, footnotes, endnotes, and tableStories", () => {
    const nfc = "Caf\u00e9";
    const nfd = nfc.normalize("NFD");
    const spot = {
      kind: "base" as const,
      colorType: "spot" as const,
      colorModel: "cmyk" as const,
      cmyk: { c: 0, m: 255, y: 0, k: 0 },
      spotName: nfc,
    };
    const makeDoc = (id: string, extra: Partial<DocumentData>): DocumentData =>
      ({
        id,
        pageWidth: 210,
        pageHeight: 297,
        textStyle: {},
        pages: [],
        colors: { [nfc]: spot },
        ...extra,
      }) as DocumentData;
    const book = makeBook(
      [
        { id: "doc-source", title: "소스", sourceRef: "s.pubx" },
        { id: "doc-target", title: "대상", sourceRef: "t.pubx" },
      ],
      "doc-source",
    );
    const cases: Array<[string, Partial<DocumentData>]> = [
      ["stories", { stories: [{ id: "st1", paragraphs: [{ textStyle: { color: nfd }, runs: [] }] }] as never }],
      ["footnotes", { footnotes: [{ id: "fn1", paragraphs: [{ textStyle: { color: nfd }, runs: [] }] }] as never }],
      ["endnotes", { endnotes: [{ id: "en1", paragraphs: [{ textStyle: { color: nfd }, runs: [] }] }] as never }],
      [
        "tableStories",
        {
          tableStories: [
            {
              id: "ts1",
              table: {
                id: "t1",
                type: "table",
                colWidths: [20],
                rowHeights: [10],
                children: [{ type: "tr", children: [{ type: "td", backgroundColor: nfd, children: [] }] }],
              },
            },
          ] as never,
        },
      ],
    ];
    for (const [label, extra] of cases) {
      const src = makeDoc("doc-source", { colors: { [nfd]: { ...spot, spotName: nfd } } });
      const tgt = makeDoc("doc-target", extra);
      const drift1 = detectBookSyncDrift(
        book,
        new Map([
          ["doc-source", src],
          ["doc-target", tgt],
        ]),
        { colors: true },
      );
      expect(drift1.driftedDocumentIds, label).toEqual(["doc-target"]);
      const { document: syncedDoc, report: syncedReport } = synchronizeBookDocument(src, tgt, {
        colors: true,
      });
      expect(syncedReport.updated, label).toContain(`color:${nfc}`);
      const drift2 = detectBookSyncDrift(
        book,
        new Map([
          ["doc-source", src],
          ["doc-target", syncedDoc],
        ]),
        { colors: true },
      );
      expect(drift2.driftedDocumentIds, `${label} 2nd pass`).toEqual([]);
    }
  });

  it("P63.1-M-C: deletedMixedKeys does not emit spurious color:[Black] updated event", () => {
    const spot = {
      kind: "base" as const,
      colorType: "spot" as const,
      colorModel: "cmyk" as const,
      cmyk: { c: 0, m: 255, y: 0, k: 0 },
      spotName: "SpotA",
    };
    const proc = {
      kind: "base" as const,
      colorType: "process" as const,
      colorModel: "cmyk" as const,
      cmyk: { c: 0, m: 255, y: 0, k: 0 },
    };
    const src = {
      id: "doc-source",
      pageWidth: 210,
      pageHeight: 297,
      textStyle: {},
      pages: [],
      colors: { SpotA: proc },
    } as unknown as DocumentData;
    const tgt = {
      id: "doc-target",
      pageWidth: 210,
      pageHeight: 297,
      textStyle: { color: "MixedOnlySpotA" },
      pages: [],
      colors: {
        SpotA: spot,
        MixedOnlySpotA: { kind: "mixed-ink", components: [{ name: "SpotA", type: "spot", tint: 50 }] },
      },
    } as unknown as DocumentData;
    const book = makeBook(
      [
        { id: "doc-source", title: "소스", sourceRef: "s.pubx" },
        { id: "doc-target", title: "대상", sourceRef: "t.pubx" },
      ],
      "doc-source",
    );
    const drift1 = detectBookSyncDrift(
      book,
      new Map([
        ["doc-source", src],
        ["doc-target", tgt],
      ]),
      { colors: true },
    );
    const driftKeys = drift1.documents.flatMap(({ items: docItems }) =>
      docItems.map((it) => `${it.category}:${it.key}`),
    );
    expect(driftKeys).toContain("colors:MixedOnlySpotA");
    expect(driftKeys).not.toContain("colors:[Black]");

    const { document: syncedDoc, report: syncedReport } = synchronizeBookDocument(src, tgt, {
      colors: true,
    });
    expect(syncedReport.updated).toContain("color:MixedOnlySpotA");
    expect(syncedReport.updated).not.toContain("color:[Black]");
    expect(syncedDoc.textStyle?.color).toBe("[Black]");

    const drift2 = detectBookSyncDrift(
      book,
      new Map([
        ["doc-source", src],
        ["doc-target", syncedDoc],
      ]),
      { colors: true },
    );
    expect(drift2.driftedDocumentIds).toEqual([]);
  });

  it("P65-M-G (T2-03): single-pass mixedInkGroups NFC/NFD remap reaches 0 drift after synchronizeBookDocument", () => {
    const nfc = "Caf\u00e9";
    const nfd = nfc.normalize("NFD");
    const spotNfc = {
      kind: "base" as const,
      colorType: "spot" as const,
      colorModel: "cmyk" as const,
      cmyk: { c: 0, m: 255, y: 0, k: 0 },
      spotName: nfc,
    };
    const spotNfd = { ...spotNfc, spotName: nfd };
    const src: DocumentData = {
      ...fullSourceDoc(),
      id: "doc-source",
      colors: { [nfc]: spotNfc },
      mixedInkGroups: [
        {
          id: "g1",
          name: "G1",
          inks: [
            { name: "Cyan", type: "process", initialPct: 10, repeat: 2, incrementPct: 5 },
            { name: nfc, type: "spot", initialPct: 20, repeat: 2, incrementPct: 5 },
          ],
        },
      ],
    };
    const tgt: DocumentData = {
      ...fullSourceDoc(),
      id: "doc-target",
      colors: { [nfd]: spotNfd },
      mixedInkGroups: [
        {
          id: "g1",
          name: "G1",
          inks: [
            { name: "Cyan", type: "process", initialPct: 10, repeat: 2, incrementPct: 5 },
            { name: nfd, type: "spot", initialPct: 20, repeat: 2, incrementPct: 5 },
          ],
        },
      ],
    };
    const book = makeBook(
      [
        { id: "doc-source", title: "소스", sourceRef: "s.pubx" },
        { id: "doc-target", title: "대상", sourceRef: "t.pubx" },
      ],
      "doc-source",
    );
    const { document: synced } = synchronizeBookDocument(src, tgt, {
      colors: true,
    });
    expect(synced.mixedInkGroups?.[0]?.inks[1]?.name).toBe(nfc);
    const driftAfter = detectBookSyncDrift(
      book,
      new Map([
        ["doc-source", src],
        ["doc-target", synced],
      ]),
      { colors: true },
    );
    expect(driftAfter.driftedDocumentIds).toEqual([]);
  });

  it("P66-M-A (T2-01): planColors filters default and whitespace-padded default across drift and sync", () => {
    const validSpot = {
      kind: "base" as const,
      colorType: "spot" as const,
      colorModel: "cmyk" as const,
      cmyk: { c: 0, m: 255, y: 0, k: 0 },
      spotName: "SpotP66",
    };
    const badEntries = {
      default: { c: 0, m: 255, y: 0, k: 0 },
      " default ": { c: 0, m: 0, y: 255, k: 0 },
      "\tdefault\n": { c: 255, m: 0, y: 0, k: 0 },
    };
    const src: DocumentData = {
      ...fullSourceDoc(),
      id: "doc-source",
      colors: { ...badEntries, SpotP66: validSpot },
    };
    const tgt: DocumentData = {
      ...fullSourceDoc(),
      id: "doc-target",
      colors: { ...badEntries },
    };
    const book = makeBook(
      [
        { id: "doc-source", title: "소스", sourceRef: "s.pubx" },
        { id: "doc-target", title: "대상", sourceRef: "t.pubx" },
      ],
      "doc-source",
    );

    const drift1 = detectBookSyncDrift(
      book,
      new Map([
        ["doc-source", src],
        ["doc-target", tgt],
      ]),
      { colors: true },
    );
    const driftKeys = drift1.documents.flatMap(({ items: docItems }) => docItems.map((it) => it.key));
    for (const bad of ["default", " default ", "\tdefault\n"]) {
      expect(driftKeys).not.toContain(bad);
    }

    const { document: synced } = synchronizeBookDocument(src, tgt, { colors: true });
    for (const bad of ["default", " default ", "\tdefault\n"]) {
      expect(Object.prototype.hasOwnProperty.call(synced.colors ?? {}, bad)).toBe(false);
    }
    expect(synced.colors?.SpotP66).toBeDefined();

    const drift2 = detectBookSyncDrift(
      book,
      new Map([
        ["doc-source", src],
        ["doc-target", synced],
      ]),
      { colors: true },
    );
    expect(drift2.driftedDocumentIds).toEqual([]);
  });

  it("P67-M-C (C-09): deletedMixedKeys referenced in target.mixedInkGroups converges to 0 drift without [Black] pollution", () => {
    const spotA = {
      kind: "base" as const,
      colorType: "spot" as const,
      colorModel: "cmyk" as const,
      cmyk: { c: 0, m: 255, y: 0, k: 0 },
      spotName: "SpotA",
    };
    const deletedMix = {
      kind: "mixed-ink" as const,
      components: [{ name: "SpotA", type: "spot" as const, tint: 50 }],
    };
    const src: DocumentData = {
      ...fullSourceDoc(),
      id: "doc-source",
      colors: { SpotA: spotA },
      mixedInkGroups: [],
    };
    const tgt: DocumentData = {
      ...fullSourceDoc(),
      id: "doc-target",
      colors: { OrphanMix: deletedMix },
      mixedInkGroups: [
        {
          id: "g-corrupt",
          name: "Corrupt",
          inks: [
            { name: "OrphanMix", type: "spot", initialPct: 20, repeat: 2, incrementPct: 5 },
          ],
        },
      ],
    };
    const book = makeBook(
      [
        { id: "doc-source", title: "소스", sourceRef: "s.pubx" },
        { id: "doc-target", title: "대상", sourceRef: "t.pubx" },
      ],
      "doc-source",
    );

    const { document: synced } = synchronizeBookDocument(src, tgt, { colors: true });
    const inkNames = (synced.mixedInkGroups ?? []).flatMap((g) => g.inks.map((i) => i.name));
    expect(inkNames).not.toContain("[Black]");

    const driftAfter = detectBookSyncDrift(
      book,
      new Map([
        ["doc-source", src],
        ["doc-target", synced],
      ]),
      { colors: true },
    );
    expect(driftAfter.driftedDocumentIds).toEqual([]);
  });

  it("P68-M-E (planInkManager): merges orphan NFD target and NFC source inkManager keys to canonical NFC with 0 drift", () => {
    const nfc = "Spot\u00e9";
    const nfd = "Spot\u0065\u0301";
    const src: DocumentData = {
      ...fullSourceDoc(),
      id: "doc-source",
      colors: {},
      inkManager: { inks: { [nfc]: { solidity: 0.9 } } },
    };
    const tgt: DocumentData = {
      ...fullSourceDoc(),
      id: "doc-target",
      colors: {},
      inkManager: { inks: { [nfd]: { solidity: 0.4, convertToProcess: true } } },
    };
    const book = makeBook(
      [
        { id: "doc-source", title: "소스", sourceRef: "s.pubx" },
        { id: "doc-target", title: "대상", sourceRef: "t.pubx" },
      ],
      "doc-source",
    );

    const { document: synced } = synchronizeBookDocument(src, tgt, { colors: true });
    expect(synced.inkManager?.inks?.[nfc]).toEqual({ solidity: 0.9, convertToProcess: true });
    expect(Object.prototype.hasOwnProperty.call(synced.inkManager?.inks ?? {}, nfd)).toBe(false);

    const driftAfter = detectBookSyncDrift(
      book,
      new Map([
        ["doc-source", src],
        ["doc-target", synced],
      ]),
      { colors: true },
    );
    expect(driftAfter.driftedDocumentIds).toEqual([]);

    // Unnormalized source.inks with NFC followed by NFD: NFC values must win regardless of insertion order
    const srcDup: DocumentData = {
      ...fullSourceDoc(),
      id: "doc-source-dup",
      colors: {},
      inkManager: {
        inks: {
          [nfc]: { solidity: 0.9 },
          [nfd]: { solidity: 0.2, convertToProcess: true },
        },
      },
    };
    const tgtEmpty: DocumentData = {
      ...fullSourceDoc(),
      id: "doc-target-empty",
      colors: {},
    };
    const { document: syncedDup } = synchronizeBookDocument(srcDup, tgtEmpty, { colors: true });
    expect(syncedDup.inkManager?.inks?.[nfc]).toEqual({ solidity: 0.9, convertToProcess: true });
    expect(Object.prototype.hasOwnProperty.call(syncedDup.inkManager?.inks ?? {}, nfd)).toBe(false);
  });

  it("P69-M-G (WU-P69-08): planColors resolves colliding target keys deterministically regardless of insertion order", () => {
    const nfd = "Caf\u0065\u0301";
    const nfdUpper = "CAF\u0045\u0301";
    const nfc = "Caf\u00e9";
    const makeSpot = (name: string) => ({
      kind: "base" as const,
      colorType: "spot" as const,
      colorModel: "cmyk" as const,
      cmyk: { c: 0, m: 255, y: 0, k: 0 },
      spotName: name,
    });
    const src: DocumentData = {
      ...fullSourceDoc(),
      id: "doc-source",
      colors: { [nfc]: makeSpot(nfc) },
    };
    const tgt1: DocumentData = {
      ...fullSourceDoc(),
      id: "doc-target-1",
      colors: { [nfd]: makeSpot(nfd), [nfdUpper]: makeSpot(nfdUpper) },
    };
    const tgt2: DocumentData = {
      ...fullSourceDoc(),
      id: "doc-target-2",
      colors: { [nfdUpper]: makeSpot(nfdUpper), [nfd]: makeSpot(nfd) },
    };
    const s1 = synchronizeBookDocument(src, tgt1, { colors: true });
    const s2 = synchronizeBookDocument(src, tgt2, { colors: true });
    expect(Object.keys(s1.document.colors ?? {}).sort()).toEqual(
      Object.keys(s2.document.colors ?? {}).sort(),
    );
    expect(s1.report.updated).toEqual(s2.report.updated);
  });
});
