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
import { EditManager } from "./edit-manager";
import { ColorRegistry } from "@/resource/color-registry";
import { evaluateCrossReference, isTocOutOfDate, normalizeDocumentData } from "@/engine";
import type { DocumentData, ParagraphBlockStyle } from "@/types";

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
});
