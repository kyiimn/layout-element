import { afterEach, describe, expect, it, vi } from "vitest";
import type { DocumentData, FrameData } from "@/types";
import {
  INLINE_MARKER_SENTINEL,
  MISSING_GLYPH_HIGHLIGHT_COLOR,
  NORMAL_TAB_CHAR,
  RIGHT_INDENT_TAB_CHAR,
} from "@/constants/defaults";
import { ColorRegistryEngineImpl } from "./color-registry-engine";
import { DocumentEngine } from "./document-engine";
import { enumerateFootnoteGlyphs } from "./footnote-layout";
import { FontLoaderEngineImpl } from "./font-loader-engine";
import { PageEngine } from "./page-engine";
import { TextFrameEngine } from "./text-frame-engine";

const UPM = 1000;
const FONT_SIZE = 4;
const NOTDEF_ADV = 500;
const MAPPED_ADV = 800;
const MAPPED_CHARS = "abcdefg가나다0123456789";

type StubFontOptions = {
  notdefAdvance?: number;
  zeroAdvanceChars?: string;
  withoutGlyphIndex?: boolean;
};

const createStubFont = (options: StubFontOptions = {}): unknown => {
  const { notdefAdvance = NOTDEF_ADV, zeroAdvanceChars = "", withoutGlyphIndex = false } = options;
  const isMapped = (ch: string): boolean => MAPPED_CHARS.includes(ch) || zeroAdvanceChars.includes(ch);
  return {
    unitsPerEm: UPM,
    ascender: 800,
    descender: -200,
    charToGlyph: (ch: string) => ({
      advanceWidth: !isMapped(ch) ? notdefAdvance : zeroAdvanceChars.includes(ch) ? 0 : MAPPED_ADV,
    }),
    ...(!withoutGlyphIndex && { charToGlyphIndex: (ch: string) => (isMapped(ch) ? 1 : 0) }),
  };
};

type BuildOptions = {
  /** 문단/페이지 textStyle.fontFamily — 생략하면 기본 폰트(undefined) 경로. */
  fontFamily?: string;
  content?: string;
  paragraphStyle?: Record<string, unknown>;
  /** getParsedFont 응답 — 기본은 이름이 undefined 또는 'Stub'일 때만 스텁 폰트(빈 문자열은 null, 실제 로더와 동일). */
  getFont?: (name: string | undefined) => unknown;
};

const buildEngine = (options: BuildOptions = {}): { engine: TextFrameEngine; page: PageEngine } => {
  const { fontFamily, content = "abc핳", paragraphStyle = {}, getFont } = options;
  const loader = FontLoaderEngineImpl.create();
  const font = createStubFont();
  vi.spyOn(loader, "getParsedFont").mockImplementation(
    (name?: string) => (getFont ? getFont(name) : name === undefined || name === "Stub" ? font : null) as never,
  );
  vi.spyOn(loader, "getFontFamily").mockReturnValue("Stub");
  vi.spyOn(loader, "ready", "get").mockReturnValue(true);
  const textStyle = { fontSize: FONT_SIZE, ...(fontFamily !== undefined && { fontFamily }) };
  const child: FrameData = {
    type: "frame",
    id: "f1",
    position: "absolute",
    left: 0,
    top: 0,
    width: 100,
    height: 100,
    children: { type: "text-frame", id: "tf1", content, paragraphStyle, textStyle: {} },
  };
  const page = PageEngine.create(
    { id: "p1", pageNumber: 1, width: 120, height: 120, columns: 1, gap: 0, paragraphStyle: { lineGap: 1.25 }, textStyle, children: [child] },
    loader,
    ColorRegistryEngineImpl.create(),
  );
  page.layout([child]);
  return { engine: page.findEngineById("tf1") as TextFrameEngine, page };
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("TextFrameEngine missing glyph — 판정", () => {
  it("fontFamily가 지정되지 않은 기본 폰트 경로에서도 미등록을 판정한다", () => {
    const { engine } = buildEngine();
    expect(engine.isMissingGlyph("핳")).toBe(true);
    expect(engine.isMissingGlyph("a")).toBe(false);
  });

  it("명시 fontFamily 경로에서도 판정한다", () => {
    const { engine } = buildEngine({ fontFamily: "Stub" });
    expect(engine.isMissingGlyph("핳")).toBe(true);
    expect(engine.isMissingGlyph("가")).toBe(false);
  });

  it("공백/탭/마커 sentinel 및 비가시 문자(ZWJ·제어·VS)는 미등록이 아니다", () => {
    const { engine } = buildEngine({ fontFamily: "Stub" });
    for (const ch of [" ", NORMAL_TAB_CHAR, RIGHT_INDENT_TAB_CHAR, INLINE_MARKER_SENTINEL, "\u200D", "\u0001", "\uFE0F"]) {
      expect(engine.isMissingGlyph(ch)).toBe(false);
    }
  });

  it("charToGlyphIndex 미지원 폰트(mock)는 안전하게 false", () => {
    const { engine } = buildEngine({ fontFamily: "Stub", getFont: () => createStubFont({ withoutGlyphIndex: true }) });
    expect(engine.isMissingGlyph("핳")).toBe(false);
  });

  it("폰트 미로드 상태의 false는 캐시하지 않아 로드 후 재판정된다", () => {
    let font: unknown = null;
    const { engine } = buildEngine({ fontFamily: "Stub", getFont: () => font });
    expect(engine.isMissingGlyph("핳")).toBe(false);
    font = createStubFont();
    expect(engine.isMissingGlyph("핳")).toBe(true);
  });
});

describe("TextFrameEngine missing glyph — 폭", () => {
  it("미등록 글자는 .notdef advance 폭, 등록 글자는 자체 폭", () => {
    const { engine } = buildEngine({ fontFamily: "Stub" });
    expect(engine.getCharWidths("핳").rawWidth).toBeCloseTo((NOTDEF_ADV / UPM) * FONT_SIZE, 9);
    expect(engine.getCharWidths("가").rawWidth).toBeCloseTo((MAPPED_ADV / UPM) * FONT_SIZE, 9);
  });

  it(".notdef advance가 0이면 minWidthMm(spaceRatio × fontSize)로 폴백한다", () => {
    const { engine } = buildEngine({ fontFamily: "Stub", getFont: () => createStubFont({ notdefAdvance: 0 }) });
    expect(engine.getCharWidths("핳").rawWidth).toBeCloseTo(0.5 * FONT_SIZE, 9);
  });

  it("등록 글리프의 0 advance(결합 문자 등)는 0을 유지한다", () => {
    const { engine } = buildEngine({ fontFamily: "Stub", getFont: () => createStubFont({ zeroAdvanceChars: "a" }) });
    expect(engine.getCharWidths("a").rawWidth).toBe(0);
  });
});

describe("TextFrameEngine missingGlyphs 목록", () => {
  it("본문 미등록 글자의 region/인덱스/fontFamily를 정확히 보고한다", () => {
    const { engine } = buildEngine({ fontFamily: "Stub", content: "a핳b핳" });
    expect(engine.missingGlyphs).toEqual([
      { char: "핳", codePoint: 0xd573, fontFamily: "Stub", region: "body", columnIndex: 0, lineIndex: 0, partIndex: 0, charIndex: 1 },
      { char: "핳", codePoint: 0xd573, fontFamily: "Stub", region: "body", columnIndex: 0, lineIndex: 0, partIndex: 0, charIndex: 3 },
    ]);
  });

  it("폰트 미지정이면 fontFamily는 로더가 실제로 쓰는 기본 폰트로 해석된다", () => {
    const { engine } = buildEngine({ content: "aힳ" });
    expect(engine.missingGlyphs[0]?.fontFamily).toBe("Stub");
  });

  it("등록 글자만 있으면 빈 목록", () => {
    const { engine } = buildEngine({ fontFamily: "Stub", content: "abc" });
    expect(engine.missingGlyphs).toEqual([]);
  });

  it("목록 마커의 미등록 글자는 list-marker region으로 보고한다", () => {
    const { engine } = buildEngine({ fontFamily: "Stub", content: "abc", paragraphStyle: { listStyle: { type: "bullet" } } });
    const markers = engine.missingGlyphs.filter((m) => m.region === "list-marker");
    expect(markers).toHaveLength(1);
    expect(markers[0]).toMatchObject({ partIndex: -1, charIndex: 0, lineIndex: 0, fontFamily: "Stub" });
  });

  it("레이아웃 재실행 후 목록 캐시가 갱신된다", () => {
    const { engine } = buildEngine({ fontFamily: "Stub", content: "a핳" });
    expect(engine.missingGlyphs).toHaveLength(1);
    engine.textContent = "abc";
    engine.layoutText();
    expect(engine.missingGlyphs).toHaveLength(0);
  });

  it("목록은 같은 참조를 재사용한다 (lazy 캐시)", () => {
    const { engine } = buildEngine({ fontFamily: "Stub", content: "a핳" });
    expect(engine.missingGlyphs).toBe(engine.missingGlyphs);
  });
});

describe("TextFrameEngine missing glyph — CSS", () => {
  it("genCharStyle/genCharStyleFlat: 미등록만 하이라이트, 글리프는 숨기지 않는다", () => {
    const { engine } = buildEngine({ fontFamily: "Stub" });
    for (const gen of [engine.genCharStyle, engine.genCharStyleFlat]) {
      const missing = gen("핳");
      expect(missing.backgroundColor).toBe(MISSING_GLYPH_HIGHLIGHT_COLOR);
      expect(missing.visibility).toBeUndefined();
      expect(missing.width).toBe(`${engine.getCharWidths("핳").swidth}mm`);
      expect(gen("가").backgroundColor).toBeUndefined();
    }
  });

  it("일반 글자의 minWidth는 측정 width와 동일(좁은 글자 보존), 공백은 spaceRatio×fontSize", () => {
    const { engine } = buildEngine({ fontFamily: "Stub" });
    const normal = engine.genCharStyle("가");
    expect(normal.minWidth).toBe(normal.width);
    expect(engine.genCharStyle(" ").minWidth).toBe(`${0.5 * FONT_SIZE}mm`);
    const flat = engine.genCharStyleFlat("가");
    expect(flat.minWidth).toBe(flat.width);
  });
});

describe("TextFrameEngine missing glyph — 각주", () => {
  const buildFootnoteEngine = (footnoteText: string): TextFrameEngine => {
    const loader = FontLoaderEngineImpl.create();
    const font = createStubFont();
    vi.spyOn(loader, "getParsedFont").mockImplementation(() => font as never);
    vi.spyOn(loader, "getFontFamily").mockReturnValue("Stub");
    vi.spyOn(loader, "ready", "get").mockReturnValue(true);
    const colors = ColorRegistryEngineImpl.create();
    const doc: DocumentData = {
      id: "doc-fn-missing",
      width: 200,
      height: 200,
      columns: 1,
      gap: 0,
      paragraphStyle: { lineGap: 1.2 },
      textStyle: { fontSize: FONT_SIZE, fontFamily: "Stub" },
      footnotes: [{ id: "fn-1", content: [footnoteText] }],
      pages: [
        {
          id: "p1",
          pageNumber: 1,
          width: 200,
          height: 200,
          columns: 1,
          gap: 0,
          paragraphStyle: { lineGap: 1.2 },
          textStyle: { fontSize: FONT_SIZE, fontFamily: "Stub" },
          children: [
            {
              type: "frame",
              id: "f1",
              position: "absolute",
              left: 10,
              top: 10,
              width: 150,
              height: 120,
              children: { type: "text-frame", id: "tf1", content: ["ab", { content: INLINE_MARKER_SENTINEL, footnoteId: "fn-1" }] },
            },
          ],
        },
      ],
    };
    const docEngine = DocumentEngine.create(doc, loader, colors, 96 / 25.4);
    const pageEngines = (doc.pages ?? []).map((p) => {
      const pe = PageEngine.create(p, loader, colors);
      pe.layout(p.children);
      return pe;
    });
    docEngine.adoptPageEngines(pageEngines);
    docEngine.layout();
    const tf = docEngine.pageEngines[0]?.childFrameEngines[0]?.contentElement;
    if (!(tf instanceof TextFrameEngine)) throw new Error("text frame engine missing");
    return tf;
  };

  it("각주 본문의 미등록 글자를 footnote region(footnoteId/blockIndex 포함)으로 보고한다", () => {
    const engine = buildFootnoteEngine("a핳c");
    const entries = engine.missingGlyphs.filter((m) => m.region === "footnote");
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ char: "핳", footnoteId: "fn-1", blockIndex: 0, fontFamily: "Stub", columnIndex: 0 });
  });

  it("각주 글리프 영역의 missing 플래그는 미등록 글자에만 설정된다", () => {
    const engine = buildFootnoteEngine("a핳c");
    const glyphs = enumerateFootnoteGlyphs(engine, "fn-1");
    expect(glyphs.filter((g) => g.missing).map((g) => g.char)).toEqual(["핳"]);
    expect(glyphs.find((g) => g.char === "a")?.missing).toBe(false);
  });
});
