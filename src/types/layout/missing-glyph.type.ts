/**
 * 미등록 글리프(missing glyph) 정보.
 *
 * 폰트 cmap에 매핑되지 않아 `.notdef`(gid 0)로 해석되는 문자를 기록한다.
 * 텍스트 데이터(Unicode)는 변경하지 않으며, 레이아웃·렌더·Preflight가 같은
 * 판정을 공유하도록 엔진이 노출하는 단일 소스 목록이다.
 */
export type MissingGlyphInfo = {
  /** 원본 문자 */
  char: string;
  /** Unicode 코드포인트 */
  codePoint: number;
  /** 판정에 사용한 요청 폰트 패밀리 (빈 문자열이면 문단 기본 폴백 폰트) */
  fontFamily: string;
  /** 발생 영역 */
  region: 'body' | 'list-marker' | 'footnote';
  /** 컬럼 인덱스 (각주 영역은 결과 배열 인덱스) */
  columnIndex: number;
  /** 라인 인덱스 (각주 블록은 블록-로컬 라인 인덱스) */
  lineIndex: number;
  /** 파트 인덱스 (목록 마커는 -1) */
  partIndex: number;
  /** 파트 내 문자 인덱스 (목록 마커는 마커 텍스트 내 인덱스) */
  charIndex: number;
  /** 각주 영역의 각주 id */
  footnoteId?: string;
  /** 각주 영역의 각주 블록 인덱스 */
  blockIndex?: number;
};

/**
 * `missing-glyph` 커스텀 이벤트 페이로드.
 *
 * 미등록 글리프가 하나 이상 있을 때 `LayoutTextFrameElement.render()`가
 * `bubbles: true, composed: true`로 디스패치한다.
 */
export type MissingGlyphEventDetail = {
  type: 'missing-glyph';
  id: string;
  missingGlyphs: readonly MissingGlyphInfo[];
};
