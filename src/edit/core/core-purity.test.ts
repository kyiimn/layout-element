import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * 코어 순수성 정적 검사 (§9.4 — NOTE_EDITING_SHARED_MECHANISM_PLAN).
 *
 * `src/edit/core/`는 본문·각주 두 표면이 공유하는 입력 코어다 — 표면 고유
 * 개념(프레임 요소·엔진 타입·각주 식별자·커버리지)에 결합되면 코어가 어댑터별
 * 분기로 오염된다(계획 §8.2 재검토 트리거). 이 검사는 그 침입을 컴파일보다
 * 이르게 차단한다. 기하 단위(mm·ppm)도 금지 — 코어는 어댑터가 환산한 px만
 * 소비한다.
 */

/** 표면 고유 단어 — 코어 소스에 없어야 한다(§9.4 표적 목록). */
const SURFACE_SPECIFIC_WORD =
  /LayoutTextFrameElement|StoryEngine|TableEngine|EditManager|NoteTextController|TextEditController|footnoteId|endnoteId|coverage|TextFrameEngine/;
const FORBIDDEN_CORE_IMPORT = /from\s+["'](\.\.\/note|@\/components)/;

/** mm·ppm 기하 단위 식별자 — 코어는 px 기하만 소비한다(§9.4 mm 계산 금지). */
const MM_UNIT = /\bppm\b|\bmm\b/;

/** DOM 전역 식별자 — 코어 세션은 DOM 요소를 받지 않고 콜백만 받는다(계획 §5 WU-1.2). */
const DOM_GLOBAL =
  /\b(document|window|navigator|HTMLElement|HTMLTextAreaElement|queryBoundingClientRect|getBoundingClientRect|requestAnimationFrame|cancelAnimationFrame)\b/;

/** 주석·문자열 바깥의 코드만 남긴다 — 계약 설명 주석은 침입이 아니다. */
const stripComments = (text: string): string =>
  text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

const listCoreSources = (): string[] => {
  const dir = new URL(".", import.meta.url).pathname;
  return readdirSync(dir)
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
    .map((f) => join(dir, f));
};

describe("core purity (§9.4 정적 검사)", () => {
  it("코어 소스 모듈에 표면 고유 단어가 0건이다", () => {
    const files = listCoreSources();
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      const hit = SURFACE_SPECIFIC_WORD.exec(text);
      expect(hit === null, `${file}: 표면 고유 단어 "${hit?.[0]}" 발견`).toBe(true);
      const importHit = FORBIDDEN_CORE_IMPORT.exec(text);
      expect(importHit === null, `${file}: 금지된 표면 import "${importHit?.[0]}" 발견`).toBe(true);
    }
  });

  it("코어 소스 모듈에 mm·ppm 기하 계산이 없다(px만 소비)", () => {
    for (const file of listCoreSources()) {
      const code = stripComments(readFileSync(file, "utf8"));
      const hit = MM_UNIT.exec(code);
      expect(hit === null, `${file}: 기하 단위 "${hit?.[0]}" 발견 — 코어는 어댑터가 환산한 px만 소비한다`).toBe(true);
    }
  });

  it("코어 소스 모듈에 DOM 전역이 없다(콜백만 받는다)", () => {
    const files = listCoreSources();
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const code = stripComments(readFileSync(file, "utf8"));
      const hit = DOM_GLOBAL.exec(code);
      expect(hit === null, `${file}: DOM 전역 "${hit?.[0]}" 발견 — 코어는 DOM 요소 대신 콜백만 받는다`).toBe(true);
    }
  });
});
