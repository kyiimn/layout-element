import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 정적 소유권 검사 — 본문·각주 컨트롤러의 외부 sync 진입점이 공유 입력
 * 세션(`TextInputSession`)을 우회하지 않는지 존재 검사로 고정한다(계획 §5 WU-3.2).
 *
 * 검증 방식은 `core-purity.test.ts`와 동일 — 주석을 제거한 코드 영역만 regex로
 * 검사한다. 세션을 거치지 않는 외부 textarea 쓰기는 이 테스트가 막는다(재도입 차단).
 */

const EDIT_DIR = join(dirname(fileURLToPath(import.meta.url)));

const stripComments = (text: string): string =>
  text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

const readEditSource = (file: string): string => stripComments(readFileSync(join(EDIT_DIR, file), "utf8"));

describe("text-input ownership (정적 소유권 — 외부 sync 진입점)", () => {
  it("본문 postRender의 window sync는 세션 syncTextarea를 거친다", () => {
    const code = readEditSource("text-edit-controller.ts");
    expect(code).toContain("this._textInput.syncTextarea(");
  });

  it("본문 applyExternalContent는 세션 canApplyExternalContent로 판정한다", () => {
    const code = readEditSource("text-edit-controller.ts");
    expect(code).toContain("this._textInput.canApplyExternalContent");
  });

  it("각주 resync의 재동기는 세션 syncTextarea를 거친다", () => {
    const code = readEditSource("note-text-controller.ts");
    expect(code).toContain("this._textInput.syncTextarea(");
  });

  it("각주 mountIn의 재호스트는 세션 moveHost를 거친다", () => {
    const code = readEditSource("note-text-controller.ts");
    expect(code).toContain("this._textInput.moveHost(");
  });

  it("양 표면 keydown은 공유 라우터를 소비하고 조합 키 판정은 코어 상수 하나만 쓴다", () => {
    const body = readEditSource("text-edit-controller.ts");
    const note = readEditSource("note-text-controller.ts");
    const router = stripComments(readFileSync(join(EDIT_DIR, "core", "key-router.ts"), "utf8"));
    const policy = stripComments(readFileSync(join(EDIT_DIR, "core", "key-policy.ts"), "utf8"));
    expect(body).toContain("routeEditableKeyDown(this._keyRouting");
    expect(note).toContain("routeEditableKeyDown(this._keyRouting");
    // 조합 커서 키 목록·판정은 코어 두 모듈만 소유한다(표면 사본 금지).
    expect(policy).toContain("COMPOSITION_CURSOR_KEYS.includes(event.key)");
    expect(body).not.toContain("COMPOSITION_CURSOR_KEYS");
    expect(note).not.toContain("COMPOSITION_CURSOR_KEYS");
    expect(body).not.toContain("consumeCompositionKey(");
    expect(note).not.toContain("consumeCompositionKey(");
    expect(router).toContain("consumeCompositionKey(routing.session, event)");
  });

  it("두 컨트롤러에 raw 조합 상태 필드(_isComposing 등)가 남아 있지 않다(AC-RULES-2)", () => {
    const body = readEditSource("text-edit-controller.ts");
    const note = readEditSource("note-text-controller.ts");
    const noteComposition = readEditSource(join("note", "note-composition.ts"));
    const raw = /\b(_isComposing|_compositionStartOffset|_compositionData)\b/;
    expect(raw.exec(body) === null, `body 컨트롤러에 raw 상태 "${raw.exec(body)?.[0]}" 발견`).toBe(true);
    expect(raw.exec(note) === null, `note 컨트롤러에 raw 상태 "${raw.exec(note)?.[0]}" 발견`).toBe(true);
    expect(
      raw.exec(noteComposition) === null,
      `note 조합 컨트롤러에 raw 상태 "${raw.exec(noteComposition)?.[0]}" 발견`,
    ).toBe(true);
  });


  it("양 표면에 key 리터럴 분기가 없다 — 판정은 key-router 1곳(AC-K-2)", () => {
    const noteFiles = [
      "note-text-controller.ts",
      join("note", "note-navigation.ts"),
      join("note", "note-composition.ts"),
      join("note", "note-pointer.ts"),
      join("note", "note-text-surface.ts"),
      join("note", "note-pending-style.ts"),
      join("note", "note-style-query.ts"),
    ];
    for (const file of ["text-edit-controller.ts", ...noteFiles]) {
      const code = readEditSource(file);
      const comparison = /\.key\s*(?:===|!==)/.exec(code);
      expect(comparison === null, `${file}: key 비교 분기 "${comparison?.[0]}" 발견`).toBe(true);
      const keyCase = /case\s+"(?:Escape|Enter|Tab|Backspace|Delete|Arrow(?:Left|Right|Up|Down)|Home|End|Page(?:Up|Down)|[acx])"/.exec(code);
      expect(keyCase === null, `${file}: key case 분기 "${keyCase?.[0]}" 발견`).toBe(true);
    }
  });

  it("input·blur·visibility 조합 접착은 코어 수명 훅만 소비한다(AC-K-3)", () => {
    const body = readEditSource("text-edit-controller.ts");
    const note = readEditSource("note-text-controller.ts");
    for (const [file, code] of [
      ["text-edit-controller.ts", body],
      ["note-text-controller.ts", note],
      [join("note", "note-pointer.ts"), readEditSource(join("note", "note-pointer.ts"))],
      [join("note", "note-text-surface.ts"), readEditSource(join("note", "note-text-surface.ts"))],
    ]) {
      expect(code.includes("isComposing"), `${file}: 직접 isComposing 판정 발견`).toBe(false);
    }
    expect(
      /(?:ev|event)\.isComposing\b/.test(readEditSource(join("note", "note-composition.ts"))),
      "note/note-composition.ts: raw event.isComposing 판정 발견",
    ).toBe(false);
    expect(body).toContain("guardCompositionInput(");
    expect(note).toContain("guardCompositionInput(");
    expect(body).toContain("finalizeOnBlur(");
    expect(note).toContain("finalizeOnBlur(");
    expect(body).toContain("finalizeOnVisibilityHidden(");
    expect(note).toContain("finalizeOnVisibilityHidden(");
  });

  it("코어 key-policy/key-router/style-shortcuts에 표면 고유 의미론이 없다(AC-K-4)", () => {
    const surfaceSemantics = /nextStyle|splice|footnote|coverage|insertTextIntoInline|paragraph|\bmm\b|\bppm\b/i;
    for (const file of [join("core", "key-policy.ts"), join("core", "key-router.ts"), join("core", "style-shortcuts.ts")]) {
      const code = stripComments(readFileSync(join(EDIT_DIR, file), "utf8"));
      const hit = surfaceSemantics.exec(code);
      expect(hit === null, `${file}: 표면 고유 의미론 "${hit?.[0]}" 발견`).toBe(true);
    }
  });

  it("조합 상태 머신·보류 정책의 구현 소비자는 정확히 2곳이다(AC-RULES-4)", () => {
    const session = readFileSync(join(EDIT_DIR, "core", "text-input-session.ts"), "utf8");
    // 세션은 정확히 한 곳에서 구현된다 — ime-composition 상태 머신 재수출만 허용.
    expect(
      session.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "").trim(),
    ).toContain("export const createTextInputSession");
    const body = readEditSource("text-edit-controller.ts");
    const note = readEditSource("note-text-controller.ts");
    expect(body).toContain("createTextInputSession()");
    expect(note).toContain("createTextInputSession()");
    // `createTextInputSession` 소비자는 본문·각주 두 컨트롤러뿐이다 (동적 전수 스캔).
    const collectTsFiles = (dir: string, prefix = ""): string[] => {
      const results: string[] = [];
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        const rel = prefix ? `${prefix}/${entry}` : entry;
        if (statSync(full).isDirectory()) {
          results.push(...collectTsFiles(full, rel));
        } else if (entry.endsWith(".ts") && !entry.endsWith(".test.ts")) {
          results.push(rel);
        }
      }
      return results;
    };
    const callers = collectTsFiles(EDIT_DIR).filter((rel) => {
      if (rel === "core/text-input-session.ts") return false;
      const code = readEditSource(rel);
      return /\bcreateTextInputSession\s*\(/.test(code);
    });
    expect(callers.sort()).toEqual(["note-text-controller.ts", "text-edit-controller.ts"]);
  });
});
