import type { DocumentData } from "@/types";
import type { ColorRegistryEngine, FontLoaderEngine } from "./types";
import { DocumentEngine } from "./document-engine";
import { PageEngine } from "./page-engine";

/**
 * 오버플로우(오버셋)가 발생한 텍스트 프레임 1건의 리포트.
 */
export type OversetFrameEntry = {
  /** 오버플로우가 발생한 텍스트 프레임 id */
  frameId: string;
  /** 오버플로우 라인 수 (양수) */
  overflowLines: number;
};

/**
 * 병합/레이아웃 후 문서 전체의 오버셋 텍스트 리포트.
 */
export type OversetTextReport = {
  /** 오버플로우 텍스트 프레임 수 */
  total: number;
  /** 오버플로우가 발생한 프레임 목록 */
  frames: OversetFrameEntry[];
};

/**
 * 문서를 레이아웃해 오버셋(넘침) 텍스트가 발생한 텍스트 프레임을 보고한다.
 *
 * 순수 데이터 병합(`mergeDocumentData`)과 달리 이 함수는 실제 조판을 수행하므로
 * 폰트·색상 리소스가 필요하다. 반환 리포트는 `TextFrameEngine.overflow`(오버플로우 라인 수)를
 * 집계한 것으로, InDesign의 "오버셋 텍스트 경고"에 대응한다. (`visible === false`인 숨김 프레임은 제외된다.)
 */
export const detectOversetText = (
  doc: DocumentData,
  fontLoader: FontLoaderEngine,
  colorRegistry: ColorRegistryEngine,
  ppm?: number,
): OversetTextReport => {
  const engine = DocumentEngine.create(doc, fontLoader, colorRegistry, ppm ?? 0);
  const pageEngines = (doc.pages ?? []).map((page) => {
    const pe = PageEngine.create(page, fontLoader, colorRegistry, ppm ?? 0);
    pe.layout(page.children ?? []);
    return pe;
  });
  engine.adoptPageEngines(pageEngines);
  engine.layout();

  const frames: OversetFrameEntry[] = [];
  for (const pe of pageEngines) {
    for (const tf of pe.collectVisibleTextFrameEngines()) {
      if (tf.overflow > 0 && tf.id !== undefined) {
        frames.push({ frameId: tf.id, overflowLines: tf.overflow });
      }
    }
  }
  return { total: frames.length, frames };
};
