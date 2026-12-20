// @vitest-environment jsdom
/**
 * 긴 문서 EditManager 커맨드의 "1 커밋 = 1 Undo 스냅샷" 원자성 통합 테스트.
 *
 * 플랜 WU-XREF-3 / WU-TOC-3 / WU-IDX-3 / WU-NOTE-3가 명시한 Undo/Redo 검증:
 *   - 삽입·갱신·형식 삭제(상호 참조) — 1 스냅샷 복원
 *   - 목차 생성·제자리 갱신·텍스트 앵커 자동 삽입 — 원자(같은 커밋) 복원
 *   - 색인 마커 삽입/삭제/토픽·색인 생성 — 1 스냅샷 복원
 *   - 각주 삽입 → 텍스트 편집 → 미주 변환 → Undo로 각주 복원
 *
 * 복원은 호스트와 동일한 스냅샷 기법(`element.data`에 커밋 시점 DocumentData 재주입)
 * 을 사용하며, 각 커밋의 산출이 한 커밋에 토큰+레지스트리를 모두 담는지(원자적)
 * 같이 단언한다.
 */
import { describe, expect, it, vi, beforeEach } from "vitest";
import "@/components";
import { LayoutDocumentElement } from "@/components/layout/document.element";
import { LayoutFrameElement } from "@/components/layout/frame.element";
import { LayoutPageElement } from "@/components/layout/page.element";
import { EditManager, type EditManagerEventType } from "./edit-manager";
import { ColorRegistry } from "@/resource/color-registry";
import { collectTocEntryLinkRects, evaluateCrossReference, isTocOutOfDate, normalizeDocumentData } from "@/engine";
import { ColorRegistryEngineImpl, DocumentEngine, FontLoaderEngineImpl, PageEngine } from "@/engine";
import { screenPointToContainerMm } from "@/utils";
import type { BookData, DocumentData, ParagraphBlockStyle, PlaceGunItem } from "@/types";
import { INLINE_MARKER_SENTINEL } from "@/constants";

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
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 0, 400, 600),
  );
  const sheetStore = new WeakMap<HTMLStyleElement, CSSStyleSheet>();
  Object.defineProperty(HTMLStyleElement.prototype, "sheet", {
    configurable: true,
    get(this: HTMLStyleElement) {
      if (!sheetStore.has(this)) {
        const rules: unknown[] = [];
        sheetStore.set(this, {
          cssRules: rules as unknown as CSSRuleList,
          insertRule: (rule: string, index = rules.length): number => {
            const styleObj = new Proxy(
              { setProperty: () => {}, removeProperty: () => "" } as unknown as Record<string, string> & { setProperty: (k: string, v: string) => void; removeProperty: (k: string) => string },
              {
                set: (target, prop, value) => {
                  target[String(prop)] = String(value);
                  return true;
                },
              },
            );
            rules.splice(index, 0, { cssText: rule, style: styleObj } as unknown as { cssText: string });
            return index;
          },
          deleteRule: (index: number): void => {
            rules.splice(index, 1);
          },
        } as unknown as CSSStyleSheet);
      }
      return sheetStore.get(this) as CSSStyleSheet;
    },
  });
};

const makeBaseDoc = (extra: Partial<DocumentData> = {}): DocumentData => ({
  id: "doc-longdoc",
  width: 210,
  height: 297,
  columns: 1,
  gap: 0,
  paragraphStyle: { lineGap: 1.25 },
  textStyle: { fontFamily: "sans-serif", fontSize: 4 },
  styles: [{ name: "H1", textStyle: { fontSize: 6 } }],
  colors: { K100: { c: 0, m: 0, y: 0, k: 255 } },
  pages: [
    {
      id: "page-1",
      pageNumber: 1,
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
      paragraphStyle: {},
      textStyle: {},
      children: [
        {
          id: "frame-1",
          type: "frame",
          position: "absolute",
          left: 15,
          top: 15,
          width: 120,
          height: 50,
          children: {
            id: "tf-1",
            type: "text-frame",
            styleName: "H1",
            content: ["제목 문단\n본문 문단"],
          },
        },
      ],
    },
  ],
  ...extra,
});

type TfContent = (string | { content: string; footnoteId?: string; endnoteId?: string; crossReferenceId?: string; indexMarkerIds?: string[]; textAnchorId?: string })[];

type InlineToken = Exclude<NonNullable<TfContent>[number], string>;

const tokenWhere = (pred: (t: InlineToken) => boolean): ((c: TfContent[number]) => c is InlineToken) =>
  (c): c is InlineToken => typeof c !== "string" && pred(c);

const readTfContent = (doc: DocumentData): TfContent => {
  const tf = doc.pages?.[0]?.children?.[0]?.children as
    | { content: TfContent }
    | undefined;
  return tf?.content ?? [];
};

/** 커밋 직후 `host.data`(엔진 extractData 결과)에 스냅샷을 두고, 복원 시 동일 경로로 재주입한다. */
const snapOf = (docEl: LayoutDocumentElement): DocumentData => structuredClone(docEl.data) as DocumentData;

const restore = (docEl: LayoutDocumentElement, snapshot: DocumentData): void => {
  docEl.data = structuredClone(snapshot);
  docEl.layout();
};

const canonical = (doc: DocumentData): string => JSON.stringify(normalizeDocumentData(doc));

const buildStandaloneEngine = (doc: DocumentData): DocumentEngine => {
  const fontLoader = FontLoaderEngineImpl.create();
  const colorRegistry = ColorRegistryEngineImpl.create();
  const engine = DocumentEngine.create(doc, fontLoader, colorRegistry);
  const pageEngines = (doc.pages ?? []).map((page) => {
    const pageEngine = PageEngine.create(page, fontLoader, colorRegistry);
    pageEngine.layout(page.children);
    return pageEngine;
  });
  engine.adoptPageEngines(pageEngines);
  engine.layout();
  return engine;
};

describe("long-doc EditManager commands — 1 commit = 1 Undo snapshot (WU-NOTE/XREF/TOC/IDX-3)", () => {
  beforeEach(async () => {
    ensureJsdomShims();
    await ColorRegistry.getInstance().init({
      K100: { c: 0, m: 0, y: 0, k: 255 },
    });
  });

  it("WU-NOTE-3: footnote insert → footnote text edit → endnote convert → undo restores the footnotes atomically", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = makeBaseDoc();
    docEl.layout();

    const manager = new EditManager(docEl);

    // 1) 각주 삽입 — 토큰 + 레지스트리 + 참조 재번호가 한 커밋에 모두 담긴다.
    const fn = manager.insertFootnote("각주 본문", { frameId: "tf-1", offset: 5 });
    expect(fn).not.toBeNull();
    const firstDoc = docEl.data;
    expect(firstDoc.footnotes?.some((f) => f.id === fn?.id)).toBe(true);
    expect(readTfContent(firstDoc).some((c) => typeof c !== "string" && c.footnoteId === fn?.id)).toBe(true);
    const fnToken = readTfContent(firstDoc).find(
      tokenWhere((t) => t.footnoteId === fn?.id),
    );
    expect(fnToken?.content).toBe("1");
    const snapshotWithFootnote = snapOf(docEl);

    // 2) 각주 본문 텍스트 편집 — 한 커밋.
    expect(manager.updateFootnoteContent(fn!.id, "수정된 각주 본문")).toBe(true);
    expect(docEl.data.footnotes?.find((f) => f.id === fn?.id)?.content).toBe("수정된 각주 본문");

    // 3) 미주 변환 — 본문 토큰 교환 + 레지스트리 이전 + 미주 스토리 텍스트 프레임 생성이 한 커밋.
    expect(manager.convertFootnotesToEndnotes()).toBe(true);
    const converted = docEl.data;
    expect(converted.footnotes ?? []).toHaveLength(0);
    expect(converted.endnotes?.some((e) => e.id === fn?.id)).toBe(true);
    expect(
      readTfContent(converted).some((c) => typeof c !== "string" && c.endnoteId === fn?.id),
    ).toBe(true);
    const endnoteStories = (converted.stories ?? []).filter((s) => s.role === "endnote");
    expect(endnoteStories.length).toBeGreaterThan(0);
    expect(endnoteStories.every((s) => (s.textFrameIds ?? []).length > 0)).toBe(true);

    // 3b) scope를 'story'로 변경 시 새 스토리별 미주 프레임도 자동 생성된다.
    expect(manager.updateEndnoteOptions({ scope: "story" })).toBe(true);
    const storyScopedEndnotes = (docEl.data.stories ?? []).filter((s) => s.role === "endnote");
    expect(storyScopedEndnotes.length).toBeGreaterThan(0);
    expect(storyScopedEndnotes.every((s) => (s.textFrameIds ?? []).length > 0)).toBe(true);

    // 4) Undo — 각주로 완전히 복원된다 (토큰·레지스트리·본문·호수).
    restore(docEl, snapshotWithFootnote);
    expect(canonical(docEl.data)).toBe(canonical(snapshotWithFootnote));
    expect(docEl.data.footnotes?.[0]?.id).toBe(fn?.id);
    expect(readTfContent(docEl.data).some((c) => typeof c !== "string" && c.footnoteId === fn?.id)).toBe(true);

    docEl.remove();
  });

  it("WU-NOTE-3b: updateFootnoteContent applies paragraphs only when changed (omit-when-unchanged)", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = makeBaseDoc();
    docEl.layout();

    const manager = new EditManager(docEl);
    const fn = manager.insertFootnote("각주 본문", { frameId: "tf-1", offset: 5 });
    expect(fn).not.toBeNull();

    // paragraphs 미전달 — 노트 기존 paragraphs 참조 유지
    expect(manager.updateFootnoteContent(fn!.id, "수정된 각주 본문")).toBe(true);
    const withoutParagraphs = docEl.data.footnotes?.find((f) => f.id === fn?.id);
    expect(withoutParagraphs?.content).toBe("수정된 각주 본문");
    expect(withoutParagraphs?.paragraphs).toBeUndefined();

    // paragraphs 전달 — 참조 반영
    const noteParagraphs = [{ styleName: "주석" }] as ParagraphBlockStyle[];
    expect(manager.updateFootnoteContent(fn!.id, "문단 편집 본문", noteParagraphs)).toBe(true);
    const withParagraphs = docEl.data.footnotes?.find((f) => f.id === fn?.id);
    expect(withParagraphs?.content).toBe("문단 편집 본문");
    expect(withParagraphs?.paragraphs).toBe(noteParagraphs);

    // 동일 참조 재전달 — paragraphs 미반영
    expect(manager.updateFootnoteContent(fn!.id, "다시 수정", noteParagraphs)).toBe(true);
    expect(docEl.data.footnotes?.find((f) => f.id === fn?.id)?.paragraphs).toBe(noteParagraphs);

    docEl.remove();
  });

  it("WU-XREF-3: anchor / cross-reference insert, updateAll, format upsert+delete keep snapshot-restorable state", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = makeBaseDoc();
    docEl.layout();

    const manager = new EditManager(docEl);
    const baseline = snapOf(docEl);

    // 삽입 — 앵커 토큰 + 레지스트리가 한 커밋.
    const anchor = manager.insertTextAnchor("A1", { frameId: "tf-1", offset: 0 });
    expect(anchor).not.toBeNull();
    const afterAnchor = docEl.data;
    expect(afterAnchor.textAnchors?.some((a) => a.id === anchor?.id)).toBe(true);
    expect(readTfContent(afterAnchor).some((c) => typeof c !== "string" && c.textAnchorId === anchor?.id)).toBe(true);

    // 상호 참조 삽입 — 토큰(페이지 번호 해석 결과)+레지스트리 한 커밋.
    const xref = manager.insertCrossReference({
      destinationType: "textAnchor",
      targetAnchorId: anchor!.id,
      formatId: "preset-page-num",
      frameId: "tf-1",
      offset: 5,
    });
    expect(xref).not.toBeNull();
    const afterXref = docEl.data;
    expect(afterXref.crossReferences?.some((x) => x.id === xref?.id)).toBe(true);
    const xrefJoined = readTfContent(afterXref)
      .filter(tokenWhere((t) => t.crossReferenceId === xref?.id))
      .map((c) => c.content)
      .join("");
    expect(xrefJoined).toBe(xref?.lastResolvedText);
    const snapshotWithRefs = snapOf(docEl);

    // 형식 업서트 + 삭제 — 각각 한 커밋, restore로 원복 가능.
    const format = { id: "fmt-x", name: "사용자 형식", buildingBlocks: [{ type: "paraText" as const }] };
    expect(manager.upsertCrossReferenceFormat(format)).toBe(true);
    expect(docEl.data.crossReferenceFormats?.some((f) => f.id === "fmt-x")).toBe(true);
    expect(manager.deleteCrossReferenceFormat("fmt-x")).toBe(true);
    expect(docEl.data.crossReferenceFormats ?? []).toHaveLength(0);

    // 대상 앵커 토큰 삭제(고아화) → 평가는 unresolved 유지(레지스트리·참조는 보존 — InDesign 계약).
    const pruned = structuredClone(docEl.data) as DocumentData;
    const tfPruned = pruned.pages?.[0]?.children?.[0]?.children as { content: TfContent } | undefined;
    if (tfPruned) {
      tfPruned.content = tfPruned.content.filter((c) => typeof c === "string" || c.textAnchorId !== anchor?.id);
    }
    docEl.data = pruned;
    docEl.layout();
    const evaluated = evaluateCrossReference(
      docEl.data,
      docEl.data.crossReferences?.find((x) => x.id === xref?.id)!,
    );
    expect(evaluated.status).toBe("unresolved");

    // Undo — 앵커+상호 참조 상태로 복원, 토큰과 레지스트리 모두.
    restore(docEl, snapshotWithRefs);
    expect(canonical(docEl.data)).toBe(canonical(snapshotWithRefs));

    // 더 뒤로 Undo — 앵커 삽입 이전 상태(키 미발생).
    restore(docEl, baseline);
    expect(canonical(docEl.data)).toBe(canonical(baseline));
    expect(docEl.data.textAnchors ?? []).toHaveLength(0);
    expect(readTfContent(docEl.data).every((c) => typeof c === "string")).toBe(true);

    docEl.remove();
  });

  it("WU-XREF-4: convertCrossReferenceToText strips token + registry in one commit and undo restores", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = makeBaseDoc();
    docEl.layout();

    const manager = new EditManager(docEl);

    const anchor = manager.insertTextAnchor("A1", { frameId: "tf-1", offset: 0 });
    expect(anchor).not.toBeNull();
    const xref = manager.insertCrossReference({
      destinationType: "textAnchor",
      targetAnchorId: anchor!.id,
      formatId: "preset-page-num",
      frameId: "tf-1",
      offset: 5,
    });
    expect(xref).not.toBeNull();
    const snapshotWithRefs = snapOf(docEl);
    expect(docEl.data.crossReferences?.some((x) => x.id === xref?.id)).toBe(true);

    let mutationCount = 0;
    manager.addEventListener("documentMutation", () => {
      mutationCount += 1;
    });
    expect(manager.convertCrossReferenceToText(xref!.id)).toBe(true);
    expect(mutationCount).toBe(1);

    const converted = docEl.data;
    expect(converted.crossReferences ?? []).toHaveLength(0);
    expect(readTfContent(converted).some(tokenWhere((t) => t.crossReferenceId === xref?.id))).toBe(false);

    // Undo — 라이브 상호 참조(토큰 + 레지스트리)로 복원된다.
    restore(docEl, snapshotWithRefs);
    expect(canonical(docEl.data)).toBe(canonical(snapshotWithRefs));
    expect(docEl.data.crossReferences?.some((x) => x.id === xref?.id)).toBe(true);
    expect(readTfContent(docEl.data).some(tokenWhere((t) => t.crossReferenceId === xref?.id))).toBe(true);

    docEl.remove();
  });

  it("WU-TOC-3: TOC generate commits story + instance + auto text anchors atomically; in-place update renews one story; undo removes all", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = makeBaseDoc();
    docEl.layout();

    const manager = new EditManager(docEl);
    const baseline = snapOf(docEl);

    expect(manager.upsertTocStyle({
      id: "toc-1",
      name: "기본 목차",
      title: "목차",
      replaceExisting: true,
      createTextAnchors: true,
      entries: [{ sourceStyleName: "H1", level: 1, pageNumberPosition: "after" }],
    })).toBe(true);

    expect(manager.generateToc("toc-1")).not.toBeNull();
    const afterGenerate = docEl.data;
    expect(afterGenerate.tocInstances?.filter((i) => i.tocStyleId === "toc-1")).toHaveLength(1);
    expect(afterGenerate.stories?.filter((s) => s.role === "toc")).toHaveLength(1);
    const tocStory = afterGenerate.stories?.find((s) => s.role === "toc");
    expect(
      Array.isArray(tocStory?.content)
        ? (tocStory!.content as TfContent).map((c) => (typeof c === "string" ? c : c.content)).join("")
        : "",
    ).toContain("목차");
    expect((afterGenerate.textAnchors ?? []).length).toBeGreaterThan(0);
    expect(isTocOutOfDate(afterGenerate, afterGenerate.tocInstances![0]!)).toBe(false);
    const snapshotWithToc = snapOf(docEl);
    const instanceId = afterGenerate.tocInstances![0]!.id;
    const storyId = tocStory!.id;

    // 본문이 바뀌면 out-of-date가 되고, 같은 인스턴스·스토리로 제자리 갱신된다.
    const mutated = structuredClone(docEl.data) as DocumentData;
    const tfMutated = mutated.pages?.[0]?.children?.[0]?.children as { content: TfContent } | undefined;
    if (tfMutated) {
      tfMutated.content = ["제목 문단 (개정)\n본문 문단"];
    }
    docEl.data = mutated;
    docEl.layout();
    expect(isTocOutOfDate(docEl.data, docEl.data.tocInstances![0]!)).toBe(true);

    expect(manager.generateToc("toc-1")).not.toBeNull();
    const afterUpdate = docEl.data;
    expect(afterUpdate.tocInstances).toHaveLength(1);
    expect(afterUpdate.tocInstances![0]!.id).toBe(instanceId);
    expect(afterUpdate.stories?.filter((s) => s.role === "toc")).toHaveLength(1);
    expect(afterUpdate.stories?.find((s) => s.role === "toc")?.id).toBe(storyId);
    expect(isTocOutOfDate(afterUpdate, afterUpdate.tocInstances![0]!)).toBe(false);

    // 갱신 직전(생성 직후) 스냅샷으로의 Undo — 목차 갱신도 1 스냅샷으로 원복된다.
    restore(docEl, snapshotWithToc);
    expect(canonical(docEl.data)).toBe(canonical(snapshotWithToc));
    expect(isTocOutOfDate(docEl.data, docEl.data.tocInstances![0]!)).toBe(false);

    // Undo — 목차(스토리·인스턴스·자동 앵커 전부)가 한 스냅샷으로 사라진다.
    restore(docEl, baseline);
    expect(docEl.data.tocInstances ?? []).toHaveLength(0);
    expect((docEl.data.stories ?? []).filter((s) => s.role === "toc")).toHaveLength(0);
    expect(docEl.data.textAnchors ?? []).toHaveLength(0);
    expect(canonical(docEl.data)).toBe(canonical(baseline));

    docEl.remove();
  });

  it("WU-TOC-14a: updateToc refreshes a replaceExisting=false instance in place (C-1)", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = makeBaseDoc();
    docEl.layout();

    const manager = new EditManager(docEl);
    expect(
      manager.upsertTocStyle({
        id: "toc-rf",
        name: "다중 목차",
        title: "목차",
        replaceExisting: false,
        entries: [{ sourceStyleName: "H1", level: 1 }],
      }),
    ).toBe(true);
    expect(manager.generateToc("toc-rf")).not.toBeNull();
    const afterGen = docEl.data;
    const storyCount = afterGen.stories?.filter((s) => s.role === "toc").length ?? 0;
    const instanceCount = afterGen.tocInstances?.length ?? 0;
    expect(instanceCount).toBe(1);

    expect(manager.updateToc("toc-rf")).toBe(true);
    const afterUpdate = docEl.data;
    expect(afterUpdate.stories?.filter((s) => s.role === "toc")).toHaveLength(storyCount);
    expect(afterUpdate.tocInstances).toHaveLength(instanceCount);

    docEl.remove();
  });

  it("WU-TOC-14b: saveTocStyleAndGenerateToc upserts style + generates in one snapshot", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = makeBaseDoc();
    docEl.layout();

    const manager = new EditManager(docEl);
    const undoStack: DocumentData[] = [];
    let preMutation = snapOf(docEl);
    let mutationCount = 0;
    manager.addEventListener("documentMutation" as EditManagerEventType, () => {
      mutationCount++;
      undoStack.push(preMutation);
      preMutation = snapOf(docEl);
    });

    const baseline = snapOf(docEl);
    const inst = manager.saveTocStyleAndGenerateToc({
      id: "toc-2",
      name: "목차",
      title: "목차",
      entries: [{ sourceStyleName: "H1", level: 1 }],
    });
    expect(inst).not.toBeNull();
    expect(mutationCount).toBe(1);
    expect(docEl.data.tocStyles?.some((s) => s.id === "toc-2")).toBe(true);
    expect(docEl.data.tocInstances?.some((i) => i.tocStyleId === "toc-2")).toBe(true);
    expect(docEl.data.stories?.some((s) => s.role === "toc")).toBe(true);

    // 1 Undo 스냅샷 복원 — 스타일·스토리·인스턴스 모두 원복.
    restore(docEl, undoStack.pop()!);
    expect(canonical(docEl.data)).toBe(canonical(baseline));
    expect(docEl.data.tocStyles ?? []).toHaveLength(0);
    expect(docEl.data.tocInstances ?? []).toHaveLength(0);

    docEl.remove();
  });

  it("WU-TOC-BOOK: saveTocStyleAndGenerateToc with bookScope collects all book documents and bypasses place-gun", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = makeBaseDoc();
    docEl.layout();

    const manager = new EditManager(docEl);
    let mutations = 0;
    manager.addEventListener("documentMutation" as EditManagerEventType, () => {
      mutations++;
    });
    const otherDoc = structuredClone(makeBaseDoc({ id: "other-doc" })) as DocumentData;
    const otherPage = otherDoc.pages![0]!;
    otherPage.id = "other-page-1";
    otherPage.pageNumber = undefined;
    otherPage.children![0]!.id = "other-frame-1";
    const otherTf = otherPage.children![0]!.children as {
      id: string;
      content: unknown;
      styleName?: string;
    };
    otherTf.id = "other-tf-1";
    otherTf.content = "다른 장";
    otherTf.styleName = "H1";
    const book: BookData = {
      id: "book-1",
      name: "Book",
      documents: [
        { id: "doc-longdoc", title: "D1", sourceRef: "d1" },
        { id: "other-doc", title: "D2", sourceRef: "d2" },
      ],
    };
    const result = manager.saveTocStyleAndGenerateToc(
      {
        id: "toc-book",
        name: "목차",
        title: "목차",
        entries: [{ sourceStyleName: "H1", level: 1 }],
        includeBookDocuments: true,
      },
      undefined,
      {
        placement: "place-gun",
        bookScope: {
          book,
          docsById: new Map([["other-doc", otherDoc]]),
          documentId: "doc-longdoc",
        },
      },
    );
    expect(result).not.toBeNull();
    expect(manager.placeGunItems).toHaveLength(0);
    expect(mutations).toBe(1);
    const data = docEl.data;
    const instance = data.tocInstances?.[0];
    expect(instance).toBeDefined();
    expect((instance?.generatedEntries ?? []).map((entry) => entry.text)).toEqual([
      "제목 문단",
      "본문 문단",
      "다른 장",
    ]);
    expect(
      instance?.generatedEntries?.some((entry) => entry.documentId === "other-doc"),
    ).toBe(true);
    const story = data.stories?.find((s) => s.role === "toc");
    expect(story?.textFrameIds?.length ?? 0).toBeGreaterThan(0);
    const storyContent = story?.content ?? [];
    const storyText = (typeof storyContent === "string" ? [storyContent] : storyContent)
      .map((item) => (typeof item === "string" ? item : item.content))
      .join("");
    expect(storyText).toContain("다른 장");
    expect(storyText).toContain("2");
    docEl.remove();
  });

  it("WU-IDX-BOOK: generateIndex with bookScope collects book-wide topics and commits once", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = makeBaseDoc();
    docEl.layout();

    const manager = new EditManager(docEl);
    let mutations = 0;
    manager.addEventListener("documentMutation" as EditManagerEventType, () => {
      mutations++;
    });
    const otherDoc = structuredClone(makeBaseDoc({ id: "other-doc" })) as DocumentData;
    const otherPage = otherDoc.pages![0]!;
    otherPage.id = "other-page-1";
    otherPage.pageNumber = undefined;
    otherPage.children![0]!.id = "other-frame-1";
    const otherTf = otherPage.children![0]!.children as { id: string; content: unknown };
    otherTf.id = "other-tf-1";
    otherTf.content = ["본문", { content: INLINE_MARKER_SENTINEL, indexMarkerIds: ["m-other"] }];
    otherDoc.indexTopics = [{ id: "tp-other", levels: ["다른색인"] }];
    otherDoc.indexMarkers = [{ id: "m-other", topicId: "tp-other", pageRangeType: "currentPage" }];
    const book: BookData = {
      id: "book-1",
      name: "Book",
      documents: [
        { id: "doc-longdoc", title: "D1", sourceRef: "d1" },
        { id: "other-doc", title: "D2", sourceRef: "d2" },
      ],
    };
    const story = manager.generateIndex(
      {
        title: "색인",
        format: "nested",
        includeSectionHeadings: false,
        includeBookDocuments: true,
      },
      undefined,
      {
        placement: "place-gun",
        bookScope: {
          book,
          docsById: new Map([["other-doc", otherDoc]]),
          documentId: "doc-longdoc",
        },
      },
    );
    expect(story).not.toBeNull();
    expect(manager.placeGunItems).toHaveLength(0);
    expect(mutations).toBe(1);
    const content = story?.content ?? [];
    const storyText = (typeof content === "string" ? [content] : content)
      .map((item) => (typeof item === "string" ? item : item.content))
      .join("");
    expect(storyText).toContain("다른색인");
    expect(storyText).toContain("2");
    expect(
      docEl.data.stories?.some((s) => s.role === "index" && (s.textFrameIds?.length ?? 0) > 0),
    ).toBe(true);
    docEl.remove();
  });

  it("WU-TOC-14c: generateToc place-gun loads a story item with no commit; already-loaded is no-op; already-placed commits in place", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = makeBaseDoc();
    docEl.layout();

    const manager = new EditManager(docEl);
    expect(
      manager.upsertTocStyle({
        id: "toc-1",
        name: "목차",
        title: "목차",
        entries: [{ sourceStyleName: "H1", level: 1 }],
      }),
    ).toBe(true);

    const beforePlaceGun = snapOf(docEl);
    let mutations = 0;
    manager.addEventListener("documentMutation" as EditManagerEventType, () => {
      mutations++;
    });

    // 배치 대기 — null + 커밋 없음 + 문서 무변경 + 자동 프레임 없음 + Place Gun story 항목 장전.
    expect(manager.generateToc("toc-1", undefined, { placement: "place-gun" })).toBeNull();
    expect(mutations).toBe(0);
    expect(canonical(docEl.data)).toBe(canonical(beforePlaceGun));
    expect(docEl.data.stories ?? []).toHaveLength(0);
    expect(manager.placeGunItems).toHaveLength(1);
    expect(manager.placeGunItems[0]?.contentType).toBe("story");
    expect((manager.placeGunItems[0]?.content as { role: string; tocStyleId: string }).tocStyleId).toBe("toc-1");

    // 이미 장전된 상태에서 재호출 — null no-op (자동 프레임 생성·커밋 없음).
    expect(manager.generateToc("toc-1", undefined, { placement: "place-gun" })).toBeNull();
    expect(mutations).toBe(0);
    expect(canonical(docEl.data)).toBe(canonical(beforePlaceGun));
    expect(docEl.data.stories ?? []).toHaveLength(0);
    expect(manager.placeGunItems).toHaveLength(1);

    // 이미 배치된 인스턴스 존재 → 커밋 경로(비배치 보류 없음).
    manager.loadPlaceGun([]);
    expect(manager.generateToc("toc-1")).not.toBeNull();
    expect(manager.generateToc("toc-1", undefined, { placement: "place-gun" })).not.toBeNull();

    docEl.remove();
  });

  it("WU-TOC-14d: saveTocStyleAndGenerateToc place-gun defers style commit until placement (1 commit = 1 Undo)", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = makeBaseDoc();
    docEl.layout();

    const manager = new EditManager(docEl);
    const baseline = snapOf(docEl);
    let mutations = 0;
    manager.addEventListener("documentMutation" as EditManagerEventType, () => {
      mutations++;
    });

    const style = {
      id: "toc-pg",
      name: "목차 PG",
      title: "목차",
      entries: [{ sourceStyleName: "H1", level: 1 }],
    };

    // 장전 시점에는 커밋 없음 (취소 시 잔여 스타일 없음).
    expect(manager.saveTocStyleAndGenerateToc(style, undefined, { placement: "place-gun" })).toBeNull();
    expect(mutations).toBe(0);
    expect(docEl.data.tocStyles ?? []).toHaveLength(0);
    expect(manager.placeGunItems).toHaveLength(1);

    // 배치 시점에 스타일 저장 + 프레임/스토리/인스턴스 생성이 단일 커밋(1 Undo)으로 수행됨.
    const pageId = docEl.data.pages?.[0]?.id ?? "p1";
    const loadedItem = manager.placeGunItems[0];
    expect(loadedItem).toBeDefined();
    if (!loadedItem) return;
    const placeRes = manager.placeGunItem(pageId, loadedItem);
    expect(placeRes.placed).toBe(true);
    expect(mutations).toBe(1);
    expect(docEl.data.tocStyles?.some((s) => s.id === "toc-pg")).toBe(true);
    expect(docEl.data.tocInstances?.some((i) => i.tocStyleId === "toc-pg")).toBe(true);

    restore(docEl, baseline);
    expect(docEl.data.tocStyles ?? []).toHaveLength(0);
    expect(docEl.data.tocInstances ?? []).toHaveLength(0);

    docEl.remove();
  });

  it("WU-TOC-PLACEGUN: headless Place Gun story placement, clamp, story-bind, guards, and 1-commit undo", () => {
    const base = makeBaseDoc();
    const docWithFrames: DocumentData = {
      ...base,
      pages: [
        {
          ...base.pages![0]!,
          paddingLeft: 12,
          paddingTop: 14,
          paddingRight: 16,
          paddingBottom: 18,
          children: [
            ...base.pages![0]!.children!,
            {
              id: "frame-empty",
              type: "frame",
              position: "absolute",
              left: 15,
              top: 80,
              width: 100,
              height: 40,
              children: { id: "tf-empty", type: "text-frame", content: "" },
            },
            {
              id: "frame-locked",
              type: "frame",
              position: "absolute",
              left: 15,
              top: 130,
              width: 100,
              height: 40,
              lock: true,
              children: { id: "tf-locked", type: "text-frame", content: "" },
            },
            {
              id: "frame-assigned",
              type: "frame",
              position: "absolute",
              left: 15,
              top: 180,
              width: 100,
              height: 40,
              children: { id: "tf-assigned", type: "text-frame", content: "" },
            },
          ],
        },
      ],
      stories: [
        {
          id: "story-existing",
          role: "body",
          content: "",
          textFrameIds: ["tf-assigned"],
        },
      ],
    };

    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = docWithFrames;
    docEl.layout();

    const manager = new EditManager(docEl);
    expect(
      manager.upsertTocStyle({
        id: "toc-pg",
        name: "목차",
        title: "목차",
        entries: [{ sourceStyleName: "H1", level: 1 }],
      }),
    ).toBe(true);
    expect(
      manager.upsertTocStyle({
        id: "toc-rf-pg",
        name: "다중 목차",
        title: "목차",
        replaceExisting: false,
        entries: [{ sourceStyleName: "H1", level: 1 }],
      }),
    ).toBe(true);

    const makeStoryItem = (tocStyleId: string) => ({
      contentType: "story" as const,
      subType: "toc" as const,
      title: "목차",
      sourceId: tocStyleId,
      content: { role: "toc" as const, tocStyleId },
    });

    // 1) _validateContent 가드: 빈 tocStyleId 거부
    const invalidContentPlan = manager.planPlaceGunItem("page-1", makeStoryItem(""));
    expect(invalidContentPlan).toMatchObject({ ok: false, reason: "unsupported-content" });

    // 2) 비어있지 않은 프레임 / 이미 스토리에 할당된 프레임 / 잠긴 프레임 거부
    expect(manager.planPlaceGunItem("frame-1", makeStoryItem("toc-pg"))).toMatchObject({
      ok: false,
      reason: "unsupported-target",
    });
    expect(manager.placeGunItem("frame-1", makeStoryItem("toc-pg")).placed).toBe(false);

    expect(manager.planPlaceGunItem("frame-assigned", makeStoryItem("toc-pg"))).toMatchObject({
      ok: false,
      reason: "unsupported-target",
    });
    expect(manager.planPlaceGunItem("frame-locked", makeStoryItem("toc-pg"))).toMatchObject({
      ok: false,
      reason: "locked",
    });

    // 3) 알 수 없는 tocStyleId → committed: false → placed: false & 문서 무변경
    const beforeInvalid = snapOf(docEl);
    const badRes = manager.placeGunItem("page-1", makeStoryItem("missing-style"));
    expect(badRes.placed).toBe(false);
    expect(canonical(docEl.data)).toBe(canonical(beforeInvalid));

    // 4) pointMm 생략 시 페이지 여백 rect(buildAutoStoryFrame) 사용 + 1 Undo 스냅샷
    const undoStack: DocumentData[] = [];
    let pre = snapOf(docEl);
    let mutations = 0;
    manager.addEventListener("documentMutation" as EditManagerEventType, () => {
      mutations++;
      undoStack.push(pre);
      pre = snapOf(docEl);
    });

    const baselineDefault = snapOf(docEl);
    const defaultRes = manager.placeGunItem("page-1", makeStoryItem("toc-pg"));
    expect(defaultRes.placed).toBe(true);
    expect(defaultRes.kind).toBe("story");
    expect(defaultRes.mode).toBe("story");
    expect(defaultRes.createdFrameIds).toHaveLength(1);
    expect(mutations).toBe(1);
    const createdDefaultFrame = docEl.data.pages?.[0]?.children?.find(
      (f) => f.id === defaultRes.createdFrameIds[0],
    );
    expect(createdDefaultFrame).toBeDefined();
    expect(createdDefaultFrame!.left).toBe(12);
    expect(createdDefaultFrame!.top).toBe(14);
    expect(createdDefaultFrame!.width).toBe(182);
    expect(createdDefaultFrame!.height).toBe(265);

    // 5) replaceExisting=true 인스턴스가 이미 있으면 빈 프레임에 story-bind 거부 (Finding 4)
    expect(manager.planPlaceGunItem("frame-empty", makeStoryItem("toc-pg"))).toMatchObject({
      ok: false,
      reason: "unsupported-target",
    });
    expect(manager.placeGunItem("frame-empty", makeStoryItem("toc-pg")).placed).toBe(false);

    // 1 Undo 복원 → baselineDefault
    restore(docEl, undoStack.pop()!);
    expect(canonical(docEl.data)).toBe(canonical(baselineDefault));

    // 6) pointMm 클램프 검증 (x: -10 → 0, y: 290 → 297 - AUTO_STORY_FRAME_MIN_SIZE_MM(40) = 257)
    const clampedRes = manager.placeGunItem("page-1", makeStoryItem("toc-rf-pg"), {
      pointMm: { x: -10, y: 290 },
    });
    expect(clampedRes.placed).toBe(true);
    expect(clampedRes.createdFrameIds).toHaveLength(1);
    const clampedFrame = docEl.data.pages?.[0]?.children?.find(
      (f) => f.id === clampedRes.createdFrameIds[0],
    );
    expect(clampedFrame).toBeDefined();
    expect(clampedFrame!.left).toBe(0);
    expect(clampedFrame!.top).toBe(257);
    expect(clampedFrame!.width).toBe(194);
    expect(clampedFrame!.height).toBe(40);

    // 7) 빈 미할당 프레임에 story-bind
    const bindRes = manager.placeGunItem("frame-empty", makeStoryItem("toc-rf-pg"));
    expect(bindRes.placed).toBe(true);
    expect(bindRes.mode).toBe("story-bind");
    expect(bindRes.createdFrameIds).toHaveLength(0);
    expect(
      docEl.data.stories?.some((s) => s.role === "toc" && s.textFrameIds?.includes("tf-empty")),
    ).toBe(true);

    docEl.remove();
  });

  it("TOC entry link rects match the exported story text after the document round trip", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = makeBaseDoc();
    docEl.layout();

    const manager = new EditManager(docEl);
    expect(
      manager.upsertTocStyle({
        id: "toc-rt",
        name: "목차",
        title: "목차",
        entries: [{ sourceStyleName: "H1", level: 1, betweenEntryAndNumber: "\t" }],
      }),
    ).toBe(true);
    expect(manager.generateToc("toc-rt")).not.toBeNull();

    const exported = docEl.data;
    const links = collectTocEntryLinkRects(exported, buildStandaloneEngine(exported));
    expect(links).toHaveLength(2);
    expect(links.map((link) => link.targetPageIndex)).toEqual([0, 0]);
    expect(links.every((link) => link.rects.length > 0)).toBe(true);

    docEl.remove();
  });

  it("WU-TOC-PLACEGUN-CLICK: page/frame click paths place the story item and consume the queue only on success", () => {
    const base = makeBaseDoc();
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = {
      ...base,
      pages: [
        {
          ...base.pages![0]!,
          children: [
            ...base.pages![0]!.children!,
            {
              id: "frame-empty",
              type: "frame",
              position: "absolute",
              left: 15,
              top: 80,
              width: 100,
              height: 40,
              children: { id: "tf-empty", type: "text-frame", content: "" },
            },
          ],
        },
      ],
    };
    docEl.layout();

    const manager = new EditManager(docEl);
    expect(
      manager.upsertTocStyle({
        id: "toc-pg",
        name: "목차",
        title: "목차",
        entries: [{ sourceStyleName: "H1", level: 1 }],
      }),
    ).toBe(true);
    expect(
      manager.upsertTocStyle({
        id: "toc-rf",
        name: "다중 목차",
        title: "목차",
        replaceExisting: false,
        entries: [{ sourceStyleName: "H1", level: 1 }],
      }),
    ).toBe(true);

    const makeStoryItem = (tocStyleId: string): PlaceGunItem => ({
      contentType: "story",
      subType: "toc",
      title: "목차",
      sourceId: tocStyleId,
      content: { role: "toc", tocStyleId },
    });
    const pageEl = docEl.querySelector("x-layout-page");
    const frameEl = docEl.querySelector("#frame-empty");
    expect(pageEl).toBeInstanceOf(LayoutPageElement);
    expect(frameEl).toBeInstanceOf(LayoutFrameElement);
    const page = pageEl as LayoutPageElement;
    const frame = frameEl as LayoutFrameElement;

    const events: string[] = [];
    for (const type of ["placeGunBefore", "placeGunAfter", "layoutAdd"] as const) {
      manager.addEventListener(type, () => events.push(type));
    }

    // 실패 경로: 배치에 실패한 항목은 큐에 남고 문서를 바꾸지 않는다.
    manager.loadPlaceGun([makeStoryItem("missing-style")]);
    const beforeFailedClick = snapOf(docEl);
    expect(
      manager.handlePlaceGunDocumentMouseDown(page, new MouseEvent("mousedown", { button: 0, bubbles: true })),
    ).toBe(false);
    expect(manager.placeGunItems).toHaveLength(1);
    expect(canonical(docEl.data)).toBe(canonical(beforeFailedClick));
    expect(events).toEqual(["placeGunBefore", "placeGunAfter"]);

    // 페이지 클릭: 클릭점에서 페이지 여백까지인 프레임에 목차 스토리가 1 커밋으로 배치된다.
    events.length = 0;
    manager.loadPlaceGun([makeStoryItem("toc-pg")]);
    const click = new MouseEvent("mousedown", { button: 0, clientX: 40, clientY: 60, bubbles: true, cancelable: true });
    expect(manager.handlePlaceGunDocumentMouseDown(page, click)).toBe(true);
    expect(click.defaultPrevented).toBe(true);
    expect(events).toEqual(["placeGunBefore", "layoutAdd", "placeGunAfter"]);
    expect(manager.placeGunItems).toHaveLength(0);
    const instance = docEl.data.tocInstances?.find((i) => i.tocStyleId === "toc-pg");
    const tocStory = docEl.data.stories?.find((s) => s.id === instance?.storyId);
    const createdFrame = docEl.data.pages?.[0]?.children?.find(
      (f) =>
        f.children !== undefined &&
        !Array.isArray(f.children) &&
        f.children.type === "text-frame" &&
        f.children.id !== undefined &&
        tocStory?.textFrameIds?.includes(f.children.id),
    );
    expect(createdFrame).toBeDefined();
    const clickMm = screenPointToContainerMm(page, 40, 60, (px) => manager.screenPxToMm(px), 0, 0);
    expect(createdFrame!.left).toBeCloseTo(clickMm.left, 5);
    expect(createdFrame!.top).toBeCloseTo(clickMm.top, 5);

    // 프레임 클릭: 비어 있고 스토리 미할당인 textFrame에 목차 스토리가 연결된다(story-bind).
    manager.loadPlaceGun([makeStoryItem("toc-rf")]);
    expect(manager.handlePlaceGunMouseDown(frame, new MouseEvent("mousedown", { button: 0, bubbles: true }))).toBe(true);
    expect(manager.placeGunItems).toHaveLength(0);
    expect(
      docEl.data.stories?.some((s) => s.role === "toc" && s.textFrameIds?.includes("tf-empty")),
    ).toBe(true);

    docEl.remove();
  });

  it("WU-TOC-UPDATE-ALL: updateToc() without arg refreshes all instances and ensures missing text frames", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = makeBaseDoc();
    docEl.layout();

    const manager = new EditManager(docEl);
    expect(
      manager.upsertTocStyle({
        id: "toc-a",
        name: "목차 A",
        title: "목차 A",
        entries: [{ sourceStyleName: "H1", level: 1 }],
      }),
    ).toBe(true);
    expect(
      manager.upsertTocStyle({
        id: "toc-b",
        name: "목차 B",
        title: "목차 B",
        entries: [{ sourceStyleName: "H1", level: 1 }],
      }),
    ).toBe(true);
    expect(manager.generateToc("toc-a")).not.toBeNull();
    expect(manager.generateToc("toc-b")).not.toBeNull();

    // toc-b 스토리의 textFrameIds를 비우고 원본 제목을 변경한 뒤 인자 없는 updateToc() 실행
    const instB = docEl.data.tocInstances!.find((i) => i.tocStyleId === "toc-b")!;
    const modified: DocumentData = {
      ...docEl.data,
      stories: (docEl.data.stories ?? []).map((s) =>
        s.id === instB.storyId ? { ...s, textFrameIds: [] } : s,
      ),
      pages: (docEl.data.pages ?? []).map((p, idx) =>
        idx === 0
          ? {
              ...p,
              children: (p.children ?? []).map((f) =>
                f.id === "frame-1"
                  ? { ...f, children: { id: "tf-1", type: "text-frame", styleName: "H1", content: ["변경된 제목\n본문"] } }
                  : f,
              ),
            }
          : p,
      ),
    };
    docEl.data = modified;
    docEl.layout();

    let mutations = 0;
    manager.addEventListener("documentMutation" as EditManagerEventType, () => {
      mutations++;
    });

    expect(manager.updateToc()).toBe(true);
    expect(mutations).toBe(1);
    for (const inst of docEl.data.tocInstances ?? []) {
      expect(isTocOutOfDate(docEl.data, inst)).toBe(false);
      const story = docEl.data.stories?.find((s) => s.id === inst.storyId);
      expect((story?.textFrameIds ?? []).length).toBeGreaterThan(0);
    }

    docEl.remove();
  });

  it("WU-IDX-3: index marker insert/delete and generate commit+undo as one snapshot each", () => {
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = makeBaseDoc();
    docEl.layout();

    const manager = new EditManager(docEl);
    const baseline = snapOf(docEl);

    // 토픽 업서트 + 마커 삽입 — 한 커밋(토큰+레지스트리+토픽).
    const marker = manager.upsertIndexTopicAndInsertMarker(
      { id: "topic-1", levels: ["항목1"] },
      { pageRangeType: "currentPage", frameId: "tf-1", offset: 2 },
    );
    expect(marker).not.toBeNull();
    const afterMarker = docEl.data;
    expect(afterMarker.indexTopics?.some((t) => t.id === "topic-1")).toBe(true);
    expect(afterMarker.indexMarkers?.some((m) => m.id === marker?.id)).toBe(true);
    expect(
      readTfContent(afterMarker).some(
        (c) => typeof c !== "string" && c.indexMarkerIds?.includes(marker!.id) === true,
      ),
    ).toBe(true);
    const snapshotWithMarker = snapOf(docEl);

    // 마커 삭제 — 토큰과 레지스트리가 한 커밋에서 함께 제거된다.
    expect(manager.deleteIndexMarker(marker!.id)).toBe(true);
    const afterDelete = docEl.data;
    expect(afterDelete.indexMarkers ?? []).toHaveLength(0);
    expect(
      readTfContent(afterDelete).every(
        (c) => typeof c === "string" || c.indexMarkerIds === undefined,
      ),
    ).toBe(true);

    // Undo — 마커+토큰 복원.
    restore(docEl, snapshotWithMarker);
    expect(canonical(docEl.data)).toBe(canonical(snapshotWithMarker));

    // 색인 생성 — index 스토리 + 배치 프레임이 한 커밋에 생긴다.
    expect(
      manager.generateIndex({
        title: "색인",
        titleStyleName: "H1",
        format: "nested",
        includeSectionHeadings: true,
      }),
    ).not.toBeNull();
    const afterGenerate = docEl.data;
    expect(afterGenerate.stories?.filter((s) => s.role === "index")).toHaveLength(1);
    expect((afterGenerate.stories?.find((s) => s.role === "index")?.textFrameIds ?? []).length).toBeGreaterThan(0);

    // Undo — 색인 스토리·프레임이 사라지고 마커 상태로 복원.
    restore(docEl, snapshotWithMarker);
    expect(canonical(docEl.data)).toBe(canonical(snapshotWithMarker));

    // 최초 상태로 Undo — 0변경 상태와 동일.
    restore(docEl, baseline);
    expect(canonical(docEl.data)).toBe(canonical(baseline));
    expect(docEl.data.stories ?? []).toHaveLength(0);

    docEl.remove();
  });

  it("WU-IDX-PLACEGUN: generateIndex place-gun loads an options snapshot with no commit, then story/story-bind placement commits 1 Undo", () => {
    const base = makeBaseDoc();
    const docEl = new LayoutDocumentElement();
    document.body.appendChild(docEl);
    docEl.data = {
      ...base,
      pages: [
        {
          ...base.pages![0]!,
          children: [
            ...base.pages![0]!.children!,
            {
              id: "frame-empty",
              type: "frame",
              position: "absolute",
              left: 15,
              top: 80,
              width: 100,
              height: 40,
              children: { id: "tf-empty", type: "text-frame", content: "" },
            },
          ],
        },
      ],
    };
    docEl.layout();

    const manager = new EditManager(docEl);
    const options = { title: "색인", format: "nested" as const, includeSectionHeadings: true };
    const beforePlaceGun = snapOf(docEl);
    let mutations = 0;
    manager.addEventListener("documentMutation" as EditManagerEventType, () => {
      mutations++;
    });

    // 배치 대기 — null + 커밋 없음 + 문서 무변경 + Place Gun story/index 항목 장전.
    expect(manager.generateIndex(options, undefined, { placement: "place-gun" })).toBeNull();
    expect(mutations).toBe(0);
    expect(canonical(docEl.data)).toBe(canonical(beforePlaceGun));
    expect(docEl.data.stories ?? []).toHaveLength(0);
    expect(manager.needsIndexPlacement(options)).toBe(true);
    expect(manager.placeGunItems).toHaveLength(1);
    const item = manager.placeGunItems[0]!;
    expect(item.contentType).toBe("story");
    expect(item.subType).toBe("index");
    expect(item.content).toEqual({ role: "index", options });

    // 이미 장전된 상태에서 동일 옵션 재호출 — null + 커밋 없음 + 1건 유지.
    expect(manager.generateIndex(options, undefined, { placement: "place-gun" })).toBeNull();
    expect(mutations).toBe(0);
    expect(manager.placeGunItems).toHaveLength(1);

    // 이미 장전된 상태에서 옵션을 변경해 재호출 — 장전된 항목의 옵션 스냅샷이 최신으로 갱신된다.
    const updatedOptions = { title: "찾아보기", format: "run-in" as const, includeSectionHeadings: false };
    expect(manager.generateIndex(updatedOptions, undefined, { placement: "place-gun" })).toBeNull();
    expect(mutations).toBe(0);
    expect(manager.placeGunItems).toHaveLength(1);
    expect(manager.placeGunItems[0]?.title).toBe("색인: 찾아보기");
    expect(manager.placeGunItems[0]?.content).toEqual({ role: "index", options: updatedOptions });

    // 원래 옵션으로 되돌려 이후 단언과 일치시킨다.
    expect(manager.generateIndex(options, undefined, { placement: "place-gun" })).toBeNull();
    expect(manager.placeGunItems[0]?.content).toEqual({ role: "index", options });

    // 잘못된 색인 옵션 스냅샷은 배치 계획 단계에서 거부.
    expect(
      manager.planPlaceGunItem("page-1", {
        ...item,
        content: { role: "index", options: { title: "색인" } } as never,
      }),
    ).toMatchObject({ ok: false, reason: "unsupported-content" });

    // 비어있지 않은 프레임에 색인 배치 시도 시 Index 전용 메시지로 거부.
    const bodyFrameId = base.pages?.[0]?.children?.[0]?.id;
    if (bodyFrameId === undefined) throw new Error("expected body frame in base doc");
    expect(manager.planPlaceGunItem(bodyFrameId, item)).toMatchObject({
      ok: false,
      reason: "unsupported-target",
      message: expect.stringContaining("Index story requires an empty, unassigned text frame"),
    });

    // 빈 미할당 프레임에 story-bind — 1 커밋, 생성 프레임 없음.
    const bindRes = manager.placeGunItem("frame-empty", item);
    expect(bindRes.placed).toBe(true);
    expect(bindRes.mode).toBe("story-bind");
    expect(bindRes.createdFrameIds).toHaveLength(0);
    expect(mutations).toBe(1);
    expect(
      docEl.data.stories?.some((s) => s.role === "index" && s.textFrameIds?.includes("tf-empty")),
    ).toBe(true);
    expect(manager.needsIndexPlacement(options)).toBe(false);

    // 기존 색인이 있는 상태에서 placement: "place-gun" + replaceExisting !== false → 장전 없이 제자리 갱신.
    manager.unloadPlaceGun();
    const inPlaceStory = manager.generateIndex(
      { title: "갱신된 색인", format: "run-in", includeSectionHeadings: false },
      undefined,
      { placement: "place-gun" },
    );
    expect(inPlaceStory).not.toBeNull();
    expect(manager.placeGunItems).toHaveLength(0);
    expect(docEl.data.stories?.filter((s) => s.role === "index")).toHaveLength(1);
    expect(docEl.data.indexOptions?.title).toBe("갱신된 색인");

    // replaceExisting: false + placement: "place-gun" → 기존 색인이 있어도 Place Gun 장전 → 2번째 색인 스토리 생성.
    const secondOptions = {
      title: "별도 색인",
      format: "nested" as const,
      includeSectionHeadings: true,
      replaceExisting: false,
    };
    expect(manager.generateIndex(secondOptions, undefined, { placement: "place-gun" })).toBeNull();
    expect(manager.placeGunItems).toHaveLength(1);
    const secondPlaceRes = manager.placeGunItem("page-1", manager.placeGunItems[0]!);
    expect(secondPlaceRes.placed).toBe(true);
    expect(docEl.data.stories?.filter((s) => s.role === "index")).toHaveLength(2);

    // Undo 복원 후 페이지 배치 — 클릭점이 없는 headless 배치는 페이지 여백 rect.
    restore(docEl, beforePlaceGun);
    expect(canonical(docEl.data)).toBe(canonical(beforePlaceGun));
    mutations = 0;
    const pageRes = manager.placeGunItem("page-1", item);
    expect(pageRes.placed).toBe(true);
    expect(pageRes.mode).toBe("story");
    expect(pageRes.createdFrameIds).toHaveLength(1);
    expect(mutations).toBe(1);
    const indexStory = docEl.data.stories?.find((s) => s.role === "index");
    expect(indexStory).toBeDefined();
    expect(indexStory?.textFrameIds?.length).toBe(1);
    expect(
      docEl.data.pages?.[0]?.children?.some(
        (f) =>
          f.id === pageRes.createdFrameIds[0]
          && f.children !== undefined
          && !Array.isArray(f.children)
          && f.children.type === "text-frame"
          && f.children.id === indexStory?.textFrameIds?.[0],
      ),
    ).toBe(true);

    // 기존 색인 교체 모드에서는 다른 빈 프레임에 story-bind 거부.
    expect(manager.planPlaceGunItem("frame-empty", item)).toMatchObject({
      ok: false,
      reason: "unsupported-target",
    });

    docEl.remove();
  });
});
