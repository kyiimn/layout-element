# AGENTS.md — layout-element

## Project Overview

Newspaper layout engine implemented as Web Components (Custom Elements). Renders document layouts in the browser — multi-column text, character-by-character text wrapping with overlap avoidance around images, and proportional font width (장평) control — features CSS cannot properly handle.

**Engine-first principle**: The engine tree (`PageEngine` → `FrameEngine` → `TextFrameEngine`/`ImageEngine`/`TableEngine`) is the single source of truth for all layout calculations and data. DOM elements delegate `data` getter to `engine.extractData` — they do not independently assemble data from their own properties. When editing occurs, DOM properties are updated, `_layoutStructure()` collects data via `_rawData()` (bypassing `data` getter to avoid circular reference), the engine reprocesses it, and the result propagates back to the DOM through `extractData`.

**Editing support**: Cursor, selection, IME composition, and inline run style editing (bold/italic/size/color/letterSpacing/widthRatio/spaceRatio via `EditManager.applyInlineStyle`/`toggleInlineStyle`) are implemented in `TextEditController` and `TextEditCoordinateMapper`. Inline run editing uses `RunMap` (`src/edit/run-map.ts`) to map plain-text offsets (textarea) ↔ inline runs (`model.textContent`); every text change syncs the run map first, then rebuilds `model.textContent` via `plainToInline`. Text/textFrame style injection goes through `EditManager.applyTextStyle(textPatch?, textFramePatch?)` — the single entry point decides the injection target by edit state: selection → inline run range; cursor inside a run → that run only; cursor on plain text → textFrame style + cascade to all runs; focused-out selected textFrame/textFrame-frame → textFrame style + full cascade. TextFrame-only fields (textAlign, lineGap, verticalAlign, spaceBefore, spaceAfter, leftIndent, rightIndent, firstLineIndent, hangingPunctuation, wordWrap) always go to the textFrame (or paragraph block). `TextInlineStyle` supports per-run overrides of `letterSpacing`/`widthRatio`/`spaceRatio` (undefined → textFrame effective fallback); every width consumer (`_charWidthMm`, `_layoutColumnsPass`, `_computeCharOffsets`, `genCharStyle*`, `genCharInnerStyle`, `getCharWidths`, `getCharRect`, `buildTextFramePrintPostData`) and both cache hashes (`_computeLayoutInputHash`, `_computePrefixHash`) use the per-run values — verification: `scripts/verify-inline-metrics.mjs`. `normalizeRunMap` unwraps runs identical to the textFrame effective style and merges adjacent same-style runs (auto-run on focus/blur/after injection); cursor and selection positions are preserved. Edit state (focus, events) is managed by per-document `EditManager` instances.

**Style injection layering rule (run-map-mutation is edit-domain work)**: Run map mutation — field override via `applyStyleToRange`, and removal of run fields that became identical to the textFrame effective style after injection — lives in the edit layer (`TextEditController._applyTextStyle` / `run-map.ts`), NOT in the engine. The engine (`TextFrameEngine`) receives only the fully normalized `(string | TextInlineData)[]` via `model.textContent` and owns all wrapping/line-breaking/column computation (`layoutText`). DOM elements only display engine output (`columnContents`). Do not move the "strip textFrame-default run fields" responsibility into `run-map.ts`'s `normalizeRunMap` or into the engine — it is an edit policy; detail in `docs/EDITING_TEXT.md` § 6A.5.1.

**Cursor biased position (line-boundary ownership is a property of the position value)**: The cursor is `CursorModel { offset, bias }` (`src/edit/text-edit-controller.ts`) — `bias: 'end'` means a line-end boundary offset belongs to the previous line's end (phantom end placement, `atEndOfChar: true`), `bias: 'start'` means the next line's start. A line-end boundary offset is shared by two lines (line end = next line start, same source offset); which side the cursor renders on is owned by `bias`, not by history. ArrowLeft/Right/Home/End navigation is a pure function of (biased position, engine line ranges, plainText) — do not reintroduce per-navigation state flags. The engine is the single source of line boundaries: `TextFrameEngine.cursorLineRanges` (frame-local `{startOffset, endOffset, firstVisible, lastVisible, endOfBlock}` per line) is the **only** line-boundary walk — `getLineInfoBySourceOffset`/`getLineStartSourceOffset`/`totalLineCount` delegate to the engine ranges (mapper caches the translated story-absolute ranges in `_lineRanges`; `totalLineCount` delegates to `engine.cursorLineCount`), and `visibleChars`/`maxVisibleCursorOffset` share the same `_cursorLineWalk()` — the line-boundary computation cannot structurally diverge. The mapper retains only the placement pass (leading-space skip, trailing-space atEndOfChar, phantom-end registration, hole-filling). `bias` never leaks outside the controller: textarea `setSelectionRange`, public `SelectionRange`/`CursorPosition`, `cursorMove` payload, and `caretHint` remain plain offsets (React/host API compatibility). Verification: `scripts/verify-caret-parking.mjs` (28 checks — key-sequence × caret px-position + bias corpus) must be run BEFORE any cursor-navigation change pins the current behavior.

## Commands

```bash
npm run dev              # Vite dev server, opens examples/index.html
npm run build            # Vite library build → dist/ (IIFE + React ESM + .d.ts)
npm run build:obfuscate  # build + JavaScript obfuscation (scripts/obfuscate.mjs)
npm run preview          # Preview production build
```

No test runner, linter, or formatter is configured.

## Measurement & Verification Harness (scripts/)

성능 최적화와 버그 수정의 검증 도구. **모든 최적화는 실측 데이터로 근거를 확보하고, 모든 수정은 정합성 검증을 통과해야 한다.**

```bash
npx tsx scripts/benchmark-browser.mjs   # 브라우저 전체 파이프라인 벤치마크 (5 시나리오, 60fps 판정)
npx tsx scripts/benchmark-typing.mjs     # 엔진 layoutText 타이핑 패스별 실측 (Node)
npx tsx scripts/snapshot-layout.mjs > /tmp/opencode/snapshot.json  # 엔진 배치 결과 직렬화 (전후 byte 비교)
npx tsx scripts/verify-dom-diff.mjs     # DOM ↔ 엔진 렌더 정합성 (fontSize/trailing \n/wrap)
npx tsx scripts/verify-visual-render.mjs # 실제 화면 렌더 검증 (호스트 CSS rule stale/0폭/클립 — rect 기반)
npx tsx scripts/verify-ime.mjs          # 한글 IME 조합 정합성 (커밋/취소/혼합)
npx tsx scripts/verify-multicolumn.mjs  # 멀티컬럼 타이핑 정합성 (prefix 캐시 경로)
npx tsx scripts/verify-inline-metrics.mjs # 인라인 letterSpacing/widthRatio/spaceRatio 오버라이드 전 파이프라인 정합성
npx tsx scripts/verify-text-decoration.mjs # 텍스트 장식 underline/breakline/outline 엔진 전 파이프라인 정합성
npx tsx scripts/verify-pending-style.mjs # pending style 라이프사이클 (blur 재포커스 유지/커서 이동 해제/타이핑·paste 적용)
npx tsx scripts/verify-text-click-focus.mjs # 텍스트편집모드 클릭-포커스 (미포커스 textFrame 단일 클릭 → 즉시 포커스+커서 설정)
npx tsx scripts/verify-remount-canvas.mjs # 가상화 재부착 × canvas 모드 (재부착 문단 canvas 기본값 유지 + 포커스→DOM 복귀+blur→canvas 복귀)
npx tsx scripts/verify-image-edit-mode.mjs # 이미지 편집 모드 전 동작 (진입/드래그/휠/ESC/Tab/selection 연동)
npx tsx scripts/verify-engine-node.mjs  # 엔진 계층 Node.js 호환성 (DOM-free 검증)
npx tsx scripts/verify-hanging-punctuation.mjs # 걸침표(행말/행두) 엔진 전 파이프라인 정합성
npx tsx scripts/verify-hanging-punctuation-browser.mjs # 걸침표 ON 상태 실제 화면 페인트 (파트 밖 span/클리핑/히트테스트)
npx tsx scripts/verify-word-wrap.mjs # 워드 래핑(영문·숫자 단위 줄바꿈) 엔진 전 파이프라인 정합성
npx tsx scripts/verify-threading.mjs # 텍스트 스레딩 엔진 전 파이프라인 정합성 (지오메트리 행렬/childrenData 계약/writeback 방어/print 패리티/경계 clamp 줄 justify·render-path 안정성)
npx tsx scripts/verify-thread-blank-lines.mjs # 스레딩 프레임 경계 × 엔터만 있는 라인 (tail 연쇄/선행·후행 빈 라인/구분자 재개/전 오프셋 안전성)
npx tsx scripts/verify-thread-link.mjs # 수동 스레드 편집 API 정합성 (link/unlink/split 의미론·id 규칙·불변성·엔진 재배치·자동분할 증분 공존/방출 프레임 초기화)
npx tsx scripts/verify-thread-port.mjs # 스레드 포트 어포던스 (생성/선택 표시/체인 상태/이벤트 가드/스레드 변경 갱신)
npx tsx scripts/verify-thread-link-drag.mjs # 포트 드래그 연결 (프리뷰/타겟 하이라이트/STICKY/ESC 취소/더블클릭 분할/클릭 억제)
npx tsx scripts/verify-thread-connector.mjs # 스레드 연결선 시각화 (선택 스코프 세그먼트/좌표 정합/포커스/1프레임/오버레이 계약)
npx tsx scripts/verify-threading-browser.mjs # 스레딩 화면 진실 (타이핑 전파 seam/테두리 tail 분기/round-trip/역방향 편집 보존/엔터 후 클릭 매핑)
npx tsx scripts/verify-threading-virtualization.mjs # 스레딩 × 가상화 정합성 (park 엔진 상태 보존/head 타이핑→park tail 오버셋 재계산/unpark 오버플로 표시·render-error 복원)
npx tsx scripts/verify-document-edit.mjs # 문서-호스트 다중 페이지 편집 (2페이지 — insert press-페이지 스코핑/크로스페이지 move·다중선택·reparent/배경 no-op/data round-trip)
npx tsx scripts/verify-alt-drag-clone.mjs # Alt+드래그 복제 정체성 (전 자손 id 재발급/실제 드래그 document.data id 유일/data 라운드트립/테이블/다중선택)
npx tsx scripts/verify-cross-page-overlap.mjs # 크로스페이지 드래그 중 오버랩 회피 (임시 오버레이 주입/드롭 후 실제 frame 대체)
npx tsx scripts/verify-cross-page-threading.mjs # 걸침 × 스레딩 체인 (일반↔걸침 전환 재분배·용량·타이핑·print 패리티)
npx tsx scripts/verify-transient-image-overlay.mjs # 크로스페이지 드래그 중 이미지(contour) 임시 오버레이 병진 정합성
npx tsx scripts/verify-rotation-reparent.mjs # 회전 frame reparent (v1 가드 해제 — p1→p2 이동/rotation 보존)
npx tsx scripts/verify-rotation-edit-v2.mjs # 회전 편집 v2 통합 45항목 (anchorDelta/180° fast-path/가드 소거/리사이즈 정밀·8핸들 앵커 불변/클램프 고정점/다중 선택 전파/placegun 실배치/자식 min-bound 부모 로컬(V2-16)/이미지·테이블 방향(V2-17/18)/θ=180 print — FRAME_HISTORY.md § 2.2 소급 기록 포함)
npx tsx scripts/verify-chain-split.mjs # 자동 체인 분할 (group-article 감지 기사별 체인 — N체인/정책 OFF byte-identical/보수 게이트/writeback identity/print 패리티)
npx tsx scripts/verify-overflow-cursor-clamp.mjs # 오버플로(숨김) 라인 커서 진입 금지 클램프 (화살표·End 이동 경계)
npx tsx scripts/verify-caret-parking.mjs # 커서 주차 회귀 코퍼스 (End/Home/ArrowUp/Down × 커서 px 좌표+bias — 커서 내비게이션 변경 시 선행 실행)
npx tsx scripts/verify-canvas-thread-editing.mjs # canvas 편집 모드 × 스레드 2번째 프레임 교차 (조합 밑줄 contentFrom 변환/커서 폴백 좌표 공간/교차 선택 firstLineIndent 전파 — DEF-1/2/3 회귀 방어)
npx tsx scripts/verify-page-reorder-parked.mjs # parked placeholder 순서 추적 (parked 중 pages 재배치 → 수집 순서 일치/unpark 후 보존)
npx tsx scripts/verify-parked-layout.mjs # 문서 레벨 페이지 park × data 재주입 회귀 (park 후 data setter → adoptPageEngines가 마운트+park 전 페이지 엔진 편입 — 소실 방지)
npx tsx scripts/verify-progressive-layout.mjs # 시분할 프로그레시브 표시 패스 (OFF byte-identical/ON 세션 완결/park 조합/flush 관문)
npx tsx scripts/verify-frame-visibility.mjs # 프레임 표시/숨김 (omit-when-true/print·오버랩 제외/round-trip/스레딩 재분배)
npx tsx scripts/verify-frame-visibility-browser.mjs # 프레임 표시/숨김 화면·이벤트 (화면 제외/클릭 투과/predicate·Tab·마키/토글 정리/오버랩·스레드 토글/Alt+드래그/lockup/undo)
npx tsx scripts/verify-note-edit.mjs   # 각주 본문 인컨텍스트 편집 전 경로 (glyph sourceOffset/히트→note 오프셋/커밋 런 보존/재래핑 커서/문단 스플라이스/서식 적용/체인 정렬 — 21항목)
```

각 스크립트의 목적·측정 원칙·오탐 주의사항·워크플로는 **`scripts/README.md`** 참조. 성능 작업 시 `scripts/README.md`의 워크플로(기준선 측정 → 수정 → 검증 → 재측정)를 따른다.

## Required Documentation Loading

Before working on any feature, you **must** read the corresponding documentation file first. After completing changes, you **must** also update the documentation to reflect the results.

| Feature Area | Required Reading | When to Load |
|---|---|---|
| TextFrame text rendering | `docs/TEXT_ENGINE.md` | TextFrameEngine, text wrapping, column rendering, character layout, overlap avoidance, hanging punctuation (걸침표) |
| Font & color management | `docs/RESOURCE.md` | FontLoader, ColorRegistry, CMYK/RGB conversion, font registration |
| Text editing mode | `docs/EDITING_TEXT.md` | TextEditController, TextEditCoordinateMapper, EditManager text-mode API, cursor, selection, IME composition, keyboard shortcuts |
| 공유 편집 코어·표면 어댑터 (본문·각주 공통) | `docs/EDITING_TEXT.md` § 18 + `RULES.md` § 2.13 | `src/edit/core/` — `EditableTextSurface`·커서 모델·키보드 내비게이션·IME(조합 상태 기계 `ime-composition.ts`)·`TextInputSession`(조합 상태 + textarea 소유권/보류 sync — §18.6)·keydown 라우터·조합 키 정책·수명 훅(`key-policy.ts`/`key-router.ts` — §18.7)·클립보드·pending style·서식 단축키·문단 스타일·오버레이 페인터. 공유 메커니즘은 한쪽이 수정되면 양쪽을 함께 수정·검증(S-MECH); 조합 중 textarea 쓰기는 코어 세션 밖에서 금지 |
| Footnote layout (각주 조판·진입·글리프 기하) | `docs/ENGINE.md` § 29 + `RULES.md` § 2.14 | `footnote-layout.ts` — `buildFootnoteGlyphAreas`·`getFootnoteBandInclusion`·`getFootnoteCaretRect`·`resolveNoteOffsetFromHit`는 화면·인쇄·진입 라우팅의 단일 소스. 각주 본문 기록은 `DocumentEngine.updateFootnoteBody` 단일 경로 |
| 자동 목차(TOC) — 생성·스냅샷·갱신·PDF 북마크/하이퍼링크 | `docs/ENGINE.md` § 29.1 | MUST LOAD before touching `toc-engine.ts`, `toc.type.ts` 또는 pdf-gen의 목차 아웃라인/링크 추출: 생성 결과 스냅샷(`TocInstanceData.generatedEntries`)이 북마크·하이퍼링크의 단일 소스이고, 갱신 판정은 `sourceHash`만 사용한다. 신규/레거시 게이트 `isTocPdfInteractive`, 인스턴스 단위 갱신 `refreshTocInstances`, 레거시 필드 정규화 `canonicalizeTocStyle`, 소스 범위 `TocSourceScope`, 링크 rect 단일 경로 `collectRangeHits`+`collectHitRectGroups`. 검증: `src/engine/toc-engine.test.ts`·`src/types/layout/toc.type.test.ts` |
| Layout editing mode | `docs/EDITING_LAYOUT.md` | LayoutEditController, `frame-geometry-strategy.ts` (`resolveAxisLock`/`computeMoveGeometry`/`computeResizeGeometry`), LayoutSelectionController, frame positioning, drag/resize single-rAF overlap pipeline (`startDragTracking({ externalRerender: true })` · `_syncGestureOverlapPreview`), selection |
| Rulers, user guides & smart snap (눈금자·사용자 가이드선·스마트 가이드) | `docs/RULER_GUIDES_SMART_SNAP.md` | MUST LOAD before touching `PageGuide`/`PageData.guides`, `snap-engine.ts`/`snap-context.ts`, `snapRotatedAbsoluteResize`, `LayoutPageElement` `[data-user-guides]`/`[data-smart-guides]`, `EditManager` `smartGuidesEnabled`/`updatePageGuides`/`clearSmartGuides`/`dragPageSpanChange`/`pageGuidesChange`, or `@publix/layout-editor` ruler/guide UI (`RulerGuideEntry`, `z-100000`). 구 `docs/RULER_GUIDES_SMART_SNAP_SPEC.md`는 구현·검증 완료 후 이 문서로 통합·제거 (2026-11-26) |
| Insert mode | `docs/EDITING_INSERT.md` | InsertController, insert mode activation, drag-to-insert, target container selection |
| Cross-page span frames (다중 면 걸침 프레임 — rev 7 연속 공간 계약) | `docs/ENGINE.md` § 14 + `docs/EDITING_LAYOUT.md` § 13 + `docs/EDITING_INSERT.md` § 8.6 | MUST LOAD before touching anything 걸침-related: `crossPage` descriptor(`ENGINE.md` § 14.2), SpanGeometryService·해석기 연속 균등 단(§ 14.3~14.4), 문서 레이아웃 파이프라인·T-트리거(§ 14.5), Option C 렌더·containment·가상화 pin(§ 14.6), 콘텐츠 무지 `applyCrossPageSpan`(§ 14.7), 오버랩 양방향 대칭·`renderZIndex` 단일 규칙(§ 14.8), 인쇄 스니펫·면 경계 클립(§ 14.9), 4경로 편집·게이트·프리뷰·콘텐츠 실시간 재래핑(`EDITING_LAYOUT.md` § 13), insert 드래그(`EDITING_INSERT.md` § 8.6), 성능 예산(`PERFORMANCE.md` § 13). 6대 계약 C-1~C-6·소거 규칙 D1~D5·DO NOT 포함. 피처 플래그 `crossPageSpan`(DocumentEngine/DocumentElement) 기본 OFF — OFF 경로 byte-identical. 결함 보완 이력(B-1~B-44): `docs/FRAME_HISTORY.md` |
| Image editing mode | `docs/EDITING_IMAGE.md` | ImageEditController, imageEditMode, focusImage/blurImage, image drag move, wheel resize, objectFit auto-switch to none |
| 이미지 콘텐츠 반전·개별 회전 (flipX/flipY/rotation) | `docs/ENGINE.md` § 25 | MUST LOAD before touching `buildImageContentTransform`/`clipConvexPolygonToRect`/`isTranslationOnly`(`d > 0`), `ImageEngine` `flipX`/`flipY`/`rotation`/`contentTransform`/`flipLayout`, `LayoutImageElement._drawImage`, `overlap-engine.ts`/`paragraph-overlap.ts` 반전·회전 경로, `overlayHashKey`: `T_img` 단일 소스·omit-when-false/zero byte-identity·`rgbaData` 무변환·`isTranslationOnly` `d > 0` 강화·프레임/이미지 회전 독립. 검증: `affine-transform.test.ts`·`image-transform-overlap.test.ts`·`apps/pdf-gen` `image-transform-print.test.ts` |
| Frame rotation (회전 1급 통합 — 편집 v2·b안 descriptor 단일화) | `docs/ENGINE.md` § 13 + `docs/EDITING_LAYOUT.md` § 9.1 | MUST LOAD before any 회전 프레임 작업: 변환 체인 absTransform/absTransformS·승격 계약·omit-when-zero 직렬화·180° fast-path `a > 0` 게이트·printPostData 재구성 공식(`ENGINE.md` § 13), RC 계약(회전=연속 파라미터·가드 전면 제거·rotation=0 byte-identity), 연산별 변환 소스 표(이동=parent.absTransform/리사이즈=자기 absTransform), 시각 앵커 보정 `anchorDelta`·회전 AABB 클램프·핸들 커서 매핑(`EDITING_LAYOUT.md` § 9.1.2~9.1.4), 마키/insert/placegun(§ 9.1.5), 스레드 교차·조합 밑줄 상속 계약(§ 9.1.6), 회전 컨테이너 내부 콘텐츠 드래그(§ 9.1.7), 걸침 descriptor 단일화 b안(§ 9.1.8), DO NOT 8건(§ 9.1.10). 가드 소거 전수 목록(G-1~G-10)·V2 표본·리뷰 이력: `docs/FRAME_HISTORY.md` |
| Frame lockup (프레임 묶음) | `docs/ENGINE.md` § 15 + `docs/EDITING_LAYOUT.md` § 14 + `docs/EDITING_EVENTS.md` § 19 + `docs/API.md` "Frame Lockup API" | MUST LOAD before touching lockup: `DocumentData.lockups[]` 단일 소스·`FrameData.lockupId` 파생 인덱스·omit-when-empty(byte-identity), 공유 z(생성 시 max·해제 시 연속 z 재할당 + 바닥 0 보정·RULES#z-index 제외)·레지스트리 z 저장 금지, 검증 규칙(사용자 명령 전부/무변경 · 로드 drop+warn 치유)·오류 코드 9종, 연산 명세(create/disband/reparent/position/z 유닛/cascade/prune), 선택 확장(텍스트 모드 제외)·`lockup-selected`·리사이즈 가드·앵커 1회 스냅·`clampLockupDelta`, 단위 reparent/position·혼합 선택 무연산, `lockupChange`(문서 1회 커밋 + 이벤트 1회), **내부 오버랩 회피(R16 — 동률 shared z tie-break: `overlay-filter.ts` `isOverlayAbove` 2-키 게이트 + `FrameEngine.lockupOrderKey`(형제 인덱스) + I7′ `lockupId` generation 무효화, 스코프는 같은 lockup 쌍만)**, DO NOT 22건. 순수 로직 `types/layout/lockup-data.ts`·`engine/lockup-engine.ts`(DOM-free). 이력: `docs/FRAME_HISTORY.md` § 5 |
| EditManager events | `docs/EDITING_EVENTS.md` | EditManager event types, payload fields, event dispatch, reentrancy guard |
| Frame visibility (표시/숨김) | `docs/ENGINE.md` §16 + `docs/EDITING_LAYOUT.md` §15 + `docs/TEXT_ENGINE.md` §28.7 + `docs/EDITING_EVENTS.md` §9.1 | `ENGINE.md` §16 — `FrameData.visible` omit-when-true, print/overlay 게이트, foreign generation 캐시 키, 스레딩 스킵·`renderSources`, 불변식 V-1~V-6·DO NOT. `EDITING_LAYOUT.md` §15 — predicate 4종·LEC 사본·우회 게이트·토글 정리·공개 API·사이드바. `TEXT_ENGINE.md` §28.7 — 스레드 0자 배치·경계 교정·다중 스토리. 이력: `docs/FRAME_HISTORY.md` §9 |
| 재단 여백(bleed) · 출력 모드 | `docs/ENGINE.md` §18 | MUST LOAD before touching `PageData.bleed*`·`DocumentData.bleed*`/`outputMode`·`resolveEffectiveBleed`(`src/engine/bleed.ts`)·페이지 bleed 가이드/containment(`page.element.ts`)·문서 화이트리스트 전파(`document.element.ts`): 좌표 불변(T2 — 페이지 리사이즈·엔진 오프셋 주입 금지), omit-when-zero/undefined(byte-identity), `outputMode` 단일 소스(T10 — pdf-gen 호출부 인자 없음), 문서 요소 `_layoutStructure`/`_rawData`/`set data` 화이트리스트 유실 경고(C-1), 생성·unpark 전파(C-2). 검증: `scripts/verify-bleed-guide.mjs` |
| 객체 정렬·균등 분배 (Object Alignment & Distribution) | `docs/ENGINE.md` §21 + `docs/EDITING_LAYOUT.md` §16 + `docs/EDITING_EVENTS.md` §21 + `docs/API.md` "객체 정렬·균등 분배 API" | MUST LOAD before touching `src/engine/align-distribute.ts`(순수 수식 단일 소스 — DOM-free), `EditManager` `alignSelectedLayouts`/`distributeSelectedLayouts`/`alignFrames`/`distributeFrames`/`getAlignCapability`/`setAlignKeyObject`/`alignKeyObjectId`, `alignChange`/`alignKeyObjectChange` 이벤트, 또는 `@publix/layout-editor` 정렬 리본/컨텍스트 메뉴(`AlignRibbonGroup`·`useAlignActions`·`alignAndDistribute` 피처): 기준 6종(`auto`/`selection`/`key-object`/`margin`/`page`/`spread`), 맞춤 6종·분배 8종(고정 간격), 회전 외접 AABB(`computeFrameLocalVisualAabb`)·`computeOwnerBoxes`(여백/트림 단일 소스)·static 스냅(`snapStaticFrameDelta`)·`convert-absolute`, Fast Live Path vs Full Commit Path, 비페이지직계(td/중첩) 컨테이너 호환 가드, `alignChange` 1회 발행(1-Undo). 이력: `docs/FRAME_HISTORY.md` §14 |
| 마스터 페이지(Parent Page) · 동적 변수 · 스프레드 대칭 여백/도련 | `docs/MASTER_PAGE.md` | MUST LOAD before touching `DocumentData.masters`/`defaultMasterId`, `PageData.masterId`/`overriddenMasterFrameIds`/`detachedMasterFrameIds`/`sectionName`/`marginOverridden`, `FrameData.masterLayer`/`masterOriginId`/`_masterProjected`/`allowMasterOverride`/`primaryFlow`, `TextInlineData.variable`, `master-resolver.ts`, `master-ops.ts`, `spread-facing.ts`, `PlaceGunController` 자동 Override/Primary, 또는 `EditManager.insertTextVariable`: 런타임 투영(`_masterProjected`), 3단계 생명주기(Projected→Overridden→Detached), `omit-when-*` byte-identity, 인디자인 표준 좌/우↔안쪽/바깥쪽 여백·도련 및 `syncDocumentSpreadMargins`. 검증: `master-page.test.ts` · `spread-facing.test.ts` · `master-edit.test.ts` |
| Place Gun | `docs/EDITING_PLACE_GUN.md` | PlaceGunController, item loading/unloading, click-to-place, pause, reorder, TOC story placement (`story` content, §4.7) |
| Table editing | `docs/EDITING_TABLE.md` | Table element, cell block selection, cell merge/split, table keyboard shortcuts, TableStructureEditor |
| Rendering performance | `docs/PERFORMANCE.md` | LRU caching, char width cache, style cache, queueMicrotask batch rendering, incremental style sheet update, skeleton layout cache, document-scale optimization (virtualization, progressive layout, page model) |
| Canvas rendering (기본 사양 — 흡수 통합) | `docs/TEXT_ENGINE.md` § 28 | MUST LOAD before any textFrame canvas rendering work or before touching `renderMode`/`drawMode`/`drawList`: 문단 렌더는 canvas 기본(`DEFAULT_PARAGRAPH_RENDER_MODE='canvas'`), **렌더 모드 = 편집 표면 통합 계약(편집 표면 = `renderMode` — canvas면 포커스 문단도 canvas로 편집, dom이면 DOM span 트리로 편집)**, runStyleRef 페인트 시점 해석(드로잉 캐시 stale 구조 방어), drawMode A/B 스위칭, 리스크 레지스터(DPR 캡·걸침 bleed·이벤트 계약·a11y·워커 금지), Oracle 금지 6건. **구 CANVAS_RENDERING.md는 구현 완료(단계 0~5) 후 이 섹션으로 흡수·제거 (2026-09-16)** |
| Auto thread chain split (구현 완료) | `docs/TEXT_ENGINE.md` § 28.6, `src/engine/auto-thread-splitter.ts` | MUST LOAD before touching thread data assembly, `DocumentEngine.layout()`, or Place Gun article injection semantics: grouping key contract (`contentUid` → group-article frame id), story non-invention (`content: undefined` → head `textContent` fallback), conservative gates (≥2 frames, protection gate, policy OFF when explicit stories exist), materialize-once identity for writeback. 구 PAGE_STRUCTURE_PERF_AUDIT.md §6.7.5-a가 §28.6으로 흡수됨 (감사 문서 제거 2026-09-16 — 결함 카드 T1/T2/L 전부 해결·불요·완료, L-3 contain 체감은 실기 사용자 판정 과제) |
| TextFrame mouse interaction (히트 레이어 — 기본 사양) | `docs/EDITING_TEXT.md` § 5.0 | MUST LOAD before touching textFrame mouse event handling (`TextEditController` listeners, `LayoutSelectionController` entry paths, pointer-events, click→offset mapping): 문단 히트 레이어 단일 소유 계약 (shadow root 상시 존재 — 렌더 서피스 pointer-events: none, `pointer-events`는 상속되지 않아 column shadow 전체 무전력화 필요), 매핑 엔진 히트테스트 단일 경로 (nearest 폴백 + cc→plain 정규화 — span 직독·모드 분기 소거됨), 조용한 전환 계약 (preventDefault로 네이티브 focus 차단), LSC/컨트롤러 소유 규율 (컨트롤러 존재 문단은 컨트롤러가 소유 — LSC 진입은 컨트롤러 부재 문단만), `focusTextFrame` 파괴적 재생성 금지. 구 `docs/INTERACTION_LAYER.md`는 2026-09-16 기본 사양으로 이 섹션에 흡수 후 제거 |
| Threaded text flush lifecycle | `docs/TEXT_ENGINE.md` § 27 | Thread relayout request → flush scheduling contract (E-2), `ThreadRelayoutCoordinator`, reentrancy deferral, force(지오메트리 변경) 우회 |
| Manual thread editing (수동 스레딩 — P0~P5.1) | `docs/TEXT_ENGINE.md` § 28.7 + `docs/EDITING_LAYOUT.md` "스레드 포트/포트 드래그 연결/스레드 연결선 시각화" + `docs/EDITING_EVENTS.md` § 18 + `docs/API.md` "스레드 편집 API" | MUST LOAD before touching link/unlink/split, `stories` setter, `_ensureAutoThreads`, ports, `ThreadLinkController`, connectors, or host thread UI: 연산 의미론·id 규칙(`story-*`)·freeze 전체 커밋·1프레임 클레임 보호·`target-has-content`·공통 절차·엣지 케이스 23종·호스트 undo 계약. 검증: `verify-thread-link` 52, port 13, drag 26, connector 13, blank-lines 24, virtualization 16, alt-drag 35 |
| DocumentData / page model (지면 문서·페이지 모델) | `docs/API.md` "DocumentData"·"normalizeDocumentData" + `docs/ENGINE.md` § 14.1 | MUST LOAD before touching `DocumentData`/`PageData` normalization, legacy children-root input, `pageNumber` page order, or `spreadPages`: `pages` 단일 소스, 레거시 래핑·padding 4면 복사·`spreadPages` 기본 1, `DocumentData.children`/`PageData.stories` deprecated, 선행 빈 행 비소비. 이력·함정: `docs/FRAME_HISTORY.md` §11·§12 |
| Vanilla JS API reference | `docs/API.md` | Custom Element public API (properties, methods, events), utility functions, constants |
| React component layer | `docs/REACT_COMPONENT.md` | React wrapper components, props, hooks (`useEditManager`, `useLayoutElement`, `useEditableText`) |
| Engine layer (Node.js) | `docs/ENGINE.md` | `src/engine/` classes, ppm injection, RGBA data, overlap detection, Node.js compatibility |
| Named style (명명 스타일 — 참조·오버라이드) | `docs/NAMED_STYLE.md` + `docs/API.md` "Named Style" | MUST LOAD before touching `TextFrameData.styleName`·`DocumentData.styles/colors`·`resolveNamedStyle`/`foldNamedStyle`·`FrameEngine` fold·`EditManager.applyStyleName`·`text-frame.element.ts` styleName setter/`refreshStyleResources`·`document.element.ts` styles/colors 보존/`updateStyleResources`: 이름 참조(값 복사 금지)·basedOn 체인 해석·DOM-free 단일 해석·omit-when-empty byte-identity·`adoptPageEngines` 재레이아웃 게이트·`structureUnchanged` = `inheritStyleFieldsEqual`(전체 필드 비교 — 비메트릭 감지)·`framePropertyChange {property:'styleName'}`. 검증: `scripts/verify-named-style.mjs`(33)·`verify-named-style-browser.mjs`(14) |

## Build Output

- **IIFE bundle** (`dist/layout-element.iife.js`): Format IIFE, global name `LayoutElement`, entry `src/index.ts`, no React code.
- **React ESM bundle** (`dist/layout-element-react.mjs`): Format ESM, entry `src/react/index.ts`, externalizes `react` and `react/jsx-runtime` (peer dependency).
- **Types**: `vite-plugin-dts` with `insertTypesEntry` — produces `dist/layout-element.d.ts` and per-file `dist/**/*.d.ts`.
- **Path alias**: `@` → `./src/*`.

## Architecture

### Custom Element Tree

```
<x-layout-document>      ← Root. Owns DocumentEngine + EditManager. Threads + park + global defaults live here
  <x-layout-page>          ← Page. Owns PageEngine, coordinates rendering pipeline (standalone root keeps own EditManager + implicit thread engine for legacy single-page usage)
    <x-layout-guide-column>    ← Debug grid overlay
    <x-layout-frame>             ← Positioned container (static=column-grid | absolute=mm coords). Floating element — NOT a page
    <x-layout-text-frame>     ← Multi-column text area with wrapping; owns TextEditController when editableText
      <x-layout-column>      ← Individual text column (rendered text lines)
    <x-layout-image>         ← Canvas-based image crop element
    <x-layout-table>         ← Table container (frame content type). Grid + border layer + resize handles
      <x-layout-tr>          ← Table row. height(mm)
        <x-layout-td>        ← Table cell. colspan/rowspan, frame-equivalent container
          <x-layout-frame>     ← Cell content (textFrame/image/nested-table wrapped in frame)

Edit mode elements (in shadow DOM of <x-layout-text-frame>):
  <x-layout-cursor>         ← CURSOR_WIDTH_PX (2px) width cursor element (shared with footnote caret)
  <x-layout-selection>      ← Selection highlight element
```

### Rendering Pipeline (3 phases)

1. **`layout()`** — synchronous. `_layoutStructure()` (model data assignment), `_applyStyle()` (CSS styles), `_renderGuideColumns()` (document) / `_renderBorder()` (frame/table), `_propagateInheritStyle()` (child style propagation). Table additionally calls `_renderResizeHandles()` and optionally `_renderSelectionOverlay()`.
2. **`render()`** — async. `render()` in document/frame sorts children by z-index descending and recurses; `render()` in textFrame calls TextFrameEngine for text wrapping + column DOM update; `render()` in image loads and crops canvas image.
3. **`renderText()`** (on `<x-layout-column>`) — Diff-based character-by-character rendering via TextFrameEngine. Reuses existing spans by `data-source-offset` key.

**Order matters.** `layout()` must complete before `render()`; image elements must render before adjacent text so overlap detection works.

### Key Domain Concepts

- **All measurements are in mm** (millimeters). `LayoutPageElement.ppm` (pixels-per-mm, measured from a 100mm `<div>`) is injected into `PageEngine.ppm`. Engine computations are mm-only — ppm is optional and only needed for browser display.
- **Column grid system**: `columns: number` = equal-width columns; `columns: number[]` = explicit per-column widths. Same for `gap`.
- **`position: 'static'`** (default): `left` = column index (0-based), `width` = column span count, `height` = line count. **Not mm.**
- **`position: 'absolute'`**: `left`/`top`/`width`/`height` are actual mm values.
- **`FrameRole`** (`FrameData.role`): `'group-article'`, `'body'`, `'image'`, `'title'`, `'caption'`, `'group-image'`, `'header'`, `'ad'`, `'none'` (default).
- **InheritStyle cascade**: `TextStyle` + `ParagraphStyle` + parent dimensions flow downward. Children override individual fields.
- **Text overflow**: `render-error` CustomEvent with `{ type: 'text-overflow', overflow: number }`. `:host` gets `inset 0 -8px 0 0 #ff0000` when overflow.
- **Render complete**: `render-complete` CustomEvent after every `LayoutTextFrameElement.render()`. Payload: `RenderCompleteEventDetail`.
- **printPostData 엔진 전용 API**: 엔진 트리(`PageEngine.printPostData`)가 단일 소스. `printPostData`는 엔진 전용 API로, DOM에서 호출하지 않는다. 모든 rect/char 좌표는 **mm 단위 number**. ppm 곱셈은 외부 후처리 시스템이 수행한다.
- **`FrameEngine.contentAbsRect`**: padding 제외한 콘텐츠 영역 절대 사각형 (mm). `ImageEngine.contentAbsRect`로 주입되어 object-fit 계산에 사용.
- **`FrameEngine.absHeight` 테이블 셀 stretch**: 부모가 `TableCellEngine`인 static frame는 `gc.contentHeight`(셀 높이 - 셀 패딩)를 반환. DOM `frame.element.ts _applyStyle`가 `tdContentHeight`를 height로 사용하는 것과 일치. 일반 static frame는 `lineHeight × height - (lineHeight - fontSize)` 공식 유지.
- **`ImageEngine.displayRect`**: 표시 위치/크기의 모드별 단일 소스. `cover`/`contain`/`fill`이면 `contentAbsRect` + `objectFit` + `originalWidth/Height`로 자동 계산 (입력 x/y/w/h 무시), `none`이면 입력 x/y/w/h 그대로 사용 (width/height 생략 시 원본 크기 폴백). 엔진이 단일 소스이며, 브라우저는 이 결과로 canvas에 표시.
- **`ImageEngine.computeOverlap`**: `displayRect`를 기준으로 오버랩 판정. 시그니처는 `(lineRectMm: MmRect)` — imgRectMm 파라미터 제거, 내부적으로 `displayRect` 사용.
- **`verticalAlign` 엔진 좌표 기반 (엔진 우선 원칙)**: 라인의 수직 정렬은 브라우저 flexbox에 위임하지 않는다. 엔진이 각 라인의 절대 y 좌표를 산출하고 DOM은 좌표에 라인을 배치한다. `genColumnStyle`은 `display: block` + `position: relative` 컨테이너이며, `genLineStyle(textBlockStyle, columnIndex, lineIndex)`이 `position: absolute` + `top: ${alignOffsetMm + lineIndex × lineHeight}mm`를 적용한다. `buildTextFramePrintPostData`, `getCharRect`, `getOffsetFromPoint` 모두 동일한 `_computeAlignOffsetMm(column, effectiveColumnHeightMm, baseFontSizeMm, columnHeightMm)` 헬퍼를 사용하여 단일 소스를 보장한다.
- **스레드 교차 텍스트 선택 (v1+v2)**: 한 스레드의 프레임 경계를 넘는 선택을 드래그, `EditManager.setThreadSelection()` API, Shift+Arrow 키보드 확장(v2 — anchor 보존 이관 `transferSelectionToOwningThreadFrame`)으로 지원한다. 단일 소스는 포커스 컨트롤러의 `SelectionRange`(story 절대)이며 manager는 파생 상태(스레드 id + 타 프레임 mask)만 소유한다. mask는 각 프레임이 `threadFrameCoverage`와의 반개구간 `[cov.start, cov.end)` 교차로 클립해 엔진 `getSelectionRects` 단일 경로로 그린다 — 포커스 프레임은 컨트롤러 mask 단일 소유, manager mask(`data-thread-selection`)는 타 프레임에만. 교차 범위의 인라인 스타일/문단 스타일(선택 닿는 타 프레임 전파 — anchor 이중 적용 금지)/타이핑 치환은 기존 story-절대 경로로 체인 전체에 반영된다. 가상화 park(포커스 detach) 시 교차 선택은 강등 해제되고 unpark 후 재설정 가능. 수직 이동의 x-carry는 미지원 (경계 오프셋 착지). 상세: `docs/EDITING_TEXT.md` § 14.1, `RULES.md` § 1.10. 검증: `scripts/verify-thread-selection-browser.mjs` (21항목). (React `useThreadSelection` 훅은 문서에만 존재 — src 미구현.)
- **수동 스레드 편집 (P0 — 엔진 데이터 API)**: `EditManager.linkTextFrames`/`unlinkTextFrame`/`splitThread`/`getThreadState` + `threadChange` 이벤트로 사용자가 프레임 간 스레드를 생성·해제·분할한다. 순수 변환은 `src/engine/thread-edit.ts`(원본 불변·변경 스토리만 새 객체·id 규칙 `auto-thread-*`→`story-*`), 커밋은 `LayoutDocumentElement.stories`/`LayoutPageElement.stories` setter(엔진 주입 → `relayoutThreads` → DOM 동기화 → `releaseThreadFrames` → 영향 프레임 렌더, 전체 layout 없음). 연산은 `engine.data.stories` 전체를 읽어 전체를 커밋하며(freeze — 자동 체인이 `_threads`로 명시화), 방출 프레임은 빈 비-스레드로 초기화한다. `_ensureAutoThreads`는 **증분 공존 모드**(미클레임 기사만 append, stories 없음/빈 byte-identical). 상세: `docs/TEXT_ENGINE.md` § 28.7, `docs/API.md` "스레드 편집 API", `RULES.md` § 1.10. 검증: `scripts/verify-thread-link.mjs` (52항목). **P1 구현 완료 — 포트 어포던스**: `text-frame` 프레임(직계 자식 단일 text-frame) 모서리에 in/out 포트(in-port 좌상단 / out-port 우하단, 10px, 선택 시 표시, 상태 empty/linked/overset), `selected` attribute 변경·layout·스레드 커밋 시 상태 갱신, LSC/LEC/dblclick `composedPath()` 가드로 마키·드래그·insert 위임·텍스트 편집 진입 차단(`docs/EDITING_LAYOUT.md` "스레드 포트", 검증 `scripts/verify-thread-port.mjs` 13항목). **P2 구현 완료 — 포트 드래그 연결**: `ThreadLinkController`(`src/edit/thread-link-controller.ts`, EditManager 상시 부착) — pending→dragging(≥3px)/sticky(클릭) 상태머신, body-fixed 프리뷰 연결선(`Z_INDEX_THREAD_DRAG_PREVIEW=99994`), `thread-link-target` 하이라이트, out=`after`/in=`before`, 더블클릭 분할, ESC 취소, `_suppressLayoutClick`(`docs/EDITING_LAYOUT.md` "포트 드래그 연결", 검증 `scripts/verify-thread-link-drag.mjs` 26항목). **P3 구현 완료 — 연결선 시각화**: `LayoutPageElement.refreshThreadConnectors()`(`src/utils/thread-connector.ts` 기하 유틸 — 페이지 light DOM SVG 오버레이 z 99993, 엔진 absTransform 기반 회전 정확 코너, 크로스페이지 엣지 스텁, parked 세그먼트 생략), `EditManager.getStories()`/`getSelectedThreadFrameId()` + 선택·포커스·스레드 변경 훅(`docs/EDITING_LAYOUT.md` "스레드 연결선 시각화", 검증 `scripts/verify-thread-connector.mjs` 13항목). **P4 구현 완료 — 빈 캔버스 드롭**: `InsertController.createTextFrameLike` + `EditManager.createThreadTextFrameAt` — 소스 배치 모드/크기/단락 구성 상속 프레임 생성 후 즉시 연결(sticky·페이지 밖 미생성), 검증 `verify-thread-link-drag.mjs` 6-1~6-6.
- **P5 호스트 통합 (apps/cts/layout)**: 컨텍스트 메뉴 "스레드" 서브메뉴(선택 순서대로 연결/연결 해제/이후 분할/체인 이전·다음 이동), 텍스트 탭 `ThreadRibbonGroup`(연결선 토글/선택 연결/해제/분할), `ThreadStatusChip`(오버셋 스토리 수 + 클릭 이동), 단축키 `Ctrl/Cmd+Alt+Y`(연결선 토글)·`Ctrl/Cmd+Alt+PageUp/Down`(체인 이동, +Shift 처음/끝), `editorMetadata.showThreadConnectors` 영속화. 엔진 측 휘발성 토글 `EditManager.showThreadConnectors`. P5 이후 결함 보완(경계 금칙 최소 이동량·엔터 라인 소유권·clamp 캐시/정렬·리사이즈 force 전파·스레딩×가상화 검증)은 `docs/TEXT_ENGINE.md` §26/§27과 `docs/PERFORMANCE.md` §12.2에 기록.
- **static frame 렌더링 높이 원칙 — 마지막 라인 line gap 제외**: static frame의 렌더링 높이 N라인 = `(N-1) * lineHeight + fontSize` (`FrameEngine.absHeight` 공식). 마지막 라인의 line gap(`= lineHeight - fontSize`)은 렌더링에서 제외된다. **드래그 클램핑, 리사이즈, containment 검사, 좌표 변환 등 static frame 높이가 관여하는 모든 계산은 이 원칙을 따라야 한다.** `maxTop = floor((editableTextHeight - fontSize) / lineHeight) - height + 1`, `maxLines = floor((editableTextHeight - fontSize) / lineHeight) + 1`. `fontSize`를 누락하면 "프레임가 부모 하단까지 내려가지 않는" 버그가 재발한다. 상세한 적용 대상과 금지 공식은 `RULES.md § 1.8` 참조.
- **`buildTextFramePrintPostData` part.left 누적 오프셋**: `part.left`는 이전 part 끝에서의 갭이므로, printPostData char x 좌표 계산 시 `partStartMm`에 갭과 width를 누적하여 절대 오프셋을 계산.
- **걸침표 (hanging punctuation)**: `ParagraphStyle.hangingPunctuation` (`boolean | { lineEnd?: boolean | 'always', lineStart? }`, 기본 `false`). ON이면 `_applyHangingPunctuation()` 패스가 금칙 패스(`_applyLineBreakRules`) 직전에 실행되어 문장부호를 컬럼 밖에 배치한다 — 행말: 닫기 부호를 위 줄 끝 파트 우측 경계에 폭의 50%만 걸치도록 배치 (반각 돌출, InDesign 걸침 반각 돌출 — `charOffset = partWidth - 0.5×w₀`, 이후 run은 전체 폭 스택형), 행두: 열기 부호를 아래 줄 시작 파트 좌측 밖으로 (`charOffset = -swidth`). 교정한 페어는 skip set으로 금칙 패스가 재교정하지 않는다. 걸침 글자는 `TextPartData.hangs`(`'start'|'end'`, raw content 인덱스 평행 배열)로 마킹되며 `_computeCharOffsets` 정렬 산출에서 제외된다 (visible 정렬 기준 폭도 첫 부호 안쪽 절반만큼 감소). 엣지 게이트: 마지막 파트 절대 우측 끝(`Σ left + Σ width`) === 컬럼 폭 / 첫 파트 `left === 0`일 때만 걸침. `lineEnd: 'always'`는 **강제 걸침**(InDesign 걸침 '강제'/ CSS `force-end`) — 페어 패스 후 per-line 패스가 들어맞은 닫기 부호도 마킹(글자 이동 없음), 블록 마지막 줄(`endOfBlock`/`endOfText`)은 제외. `lineStart` ON 시 라인 첫 글자가 열기 부호면 좌측 밖으로 마킹하는 per-line 패스(케이스 5, CSS `first` 확장)도 실행된다. `true`는 표준 걸침(InDesign '표준'/ CSS `allow-end` — 오버플로우 시에만). 걸침 ON 시 `genColumnStyle` 컬럼 overflow와 textFrame `:host` overflow가 `'visible'`로 전환된다 (OFF 시 기존 `'hidden'` 유지 — byte-identical). 검증: `scripts/verify-hanging-punctuation.mjs` (85항목), `scripts/verify-hanging-punctuation-browser.mjs` (11항목). 상세: `docs/TEXT_ENGINE.md` §23, `RULES.md` §1.9.
- **워드 래핑 (word wrap)**: `ParagraphStyle.wordWrap` (`boolean`, 기본 `false`, 비인라인 문단 필드). ON이면 영문 대소문자·숫자 토큰이 줄 끝에서 분리되지 않고 통째로 다음 라인/파트/컬럼으로 이동한다. 조인터 `.`/`,`는 앞뒤가 모두 alnum일 때만 워드 소속("3.14", "1,000" 비분리; 단일 소스 `isWordChar(prev, char, next)` — `src/constants/line-break.ts`). **eager lookahead** 방식: `_layoutColumnsPass` charLoop가 워드 시작을 감지하면 워드 전체 폭을 미리 측정해 분기한다 — (a) 현재 파트 잔여에 들어감 → 기존 경로, (b) 라인 내 다음 파트가 품음 → 파트 이동(건너뛴 구간 비움), (c) 어느 파트에도 못 들어감 → **강제 분할**(현재 파트 기준, 최소 1자 — `overflow-wrap: break-word`). 측정은 charLoop와 동일 공식·캐시(`_charWidthCache`)·epsilon(1e-6)이라 통째 배치 후 mid-word 넘침이 구조적으로 발생하지 않고 되돌리기(un-place)가 존재하지 않는다. 워드 무결성은 run 경계를 관통한다(인라인 스타일 변경이 워드를 쪼개지 않음)하고 block(`\n`) 경계에서 종료한다. **워드 무결성 > 금칙·걸침**: 배치 단계 밀어내기 pop 후보, 금칙 pull-up 대상/폴백 outChar, 걸침 행말 pull-up 런/강제 마킹 대상이 워드 글자이면 교정을 건너뛴다(행두 위반 잔존 허용). OFF 시 기존 배치와 byte-identical. `_computeLayoutInputHash`·`_computePrefixHash`에 `ww:` 키 포함(양쪽 동일). 검증: `scripts/verify-word-wrap.mjs`. 상세: `docs/TEXT_ENGINE.md` §24.
- **Overlap padding**: `textWrapOffset` on `ImageData` — mm values, `number` or `{ top?, right?, bottom?, left? }`. Ellipse-based detection: `ndx² + ndy² ≤ 1`.
- **Overlap mode**: `textWrapMode` on `ImageData` — `'contour'` (default, pixel contour), `'frame'` (solid frame), `'none'` (no avoidance). TextFrame-level: `TextFrameData.textWrapMode` — `'frame'` (default), `'none'` (excludes frame from overlay targets).
- **Node.js base64 이미지 자동 디코딩**: `PageEngine._buildImageEngine()`에서 `ImageData.url`이 base64 data URI인 경우 pngjs로 자동 디코딩하여 `ImageEngine.rgbaData`에 주입. ESM 환경에서는 `await engine.prepareImageDecoder()` 사전 호출 필요.
- **object-fit 엔진 우선**: `ImageEngine.displayRect`가 표시 위치/크기의 단일 소스. `cover`/`contain`/`fill`은 입력 x/y/w/h를 무시하고 `src/engine/object-fit-engine.ts`의 `computeObjectFit()`으로 자동 계산, `none`은 입력값 그대로 사용. `image.element.ts`(`_drawImage`)는 엔진의 `displayRect` 결과를 소비만 한다 — DOM은 `computeObjectFit`을 직접 호출하지 않는다.
- **이미지 속성 변경 시 재렌더링**: `textWrapOffset`, `textWrapMode`, `objectFit`, `originalWidth`, `originalHeight` setter가 `_updateEngine()` + `requestRerenderAffectedTextFrames()`를 호출하여 엔진 데이터 갱신과 textFrame 재렌더링을 트리거.
- **AI processing overlay**: `<x-layout-text-frame>` and `<x-layout-image>` have volatile `aiProcessing: boolean` property. `true` → semi-transparent overlay with shimmer + spinner. Not included in `data` getter. Implemented in `src/utils/ai-processing-overlay.ts`.
- **`extractData` — 엔진 데이터 추출**: 모든 엔진 타입이 `extractData` getter를 통해 현재 상태에서 데이터를 조립하여 반환. `children`은 원본이 아닌 자식 엔진의 `extractData`에서 동적으로 조립. TextFrameEngine은 주입된 스타일만 반환 (effective getter 사용 안 함).
- **`_rawData()` — DOM 프로퍼티 조립**: 모든 DOM 요소가 `_rawData()` 메서드를 가짐. 엔진에 의존하지 않고 DOM 프로퍼티에서 직접 데이터를 조립. `_layoutStructure()`와 `_serializeChildren()`에서 `data` getter 대신 `_rawData()`를 사용하여 순환 참조 방지.
- **DOM `data` getter 위임**: `get data()`는 `engine.extractData`를 반환 (엔진이 없으면 `_rawData()` 폴백). DOM은 엔진이 주는 값만 사용.
- **`effectiveParagraphStyle`/`effectiveTextStyle`**: 내부 소비용 getter. `{ ...DEFAULT, ..._inheritStyle, ..._paragraphStyle }` 순서로 병합 (주입값 → 상속값 → 기본값). `textStyle`/`paragraphStyle` getter도 이 effective getter를 반환.
- **`ImageEngineData`에서 `id` 제거**: `id`/`zIndex`는 `ImageEngine._id`/`_zIndex` 필드에서 관리. `ImageEngineData`는 순수 계산용 타입이므로 메타데이터 제외.

### Managers (ColorRegistry and FontLoader are singletons; EditManager is per-document. All must init before rendering.)

- **`ColorRegistry`**: Loads `color.json` → CMYK→RGB→hex. `getCSSColor(name)` returns hex. **`'default'` name is prohibited** — throws `Error`. Fallback: `_defaultColor` (K100 black).
- **`FontLoader`**: Loads `fonts.json` → registers `FontFace` objects. `base64Data` takes precedence over `ttfFilename`. Uses `opentype.js` for char width measurement. `getFontFamily(fontName?)` returns dynamic `FontFace.family`.
- **`EditManager`**: Per-document instance created in `LayoutPageElement` constructor. Dispatches events: `focusChange`, `textChange`, `styleChange`, `selectionStart`, `selectionEnd`, `cursorMove`, `layoutSelectionChange`, `layoutMove`, `layoutResize`, `layoutAdd`, `layoutRemove`, `insert`, `insertCancel`, `modeChange`, `framePropertyChange`, `contextMenu`, `placeGunChange`, `placeGunBefore`, `placeGunAfter`, `cellSelectionChange`, `imageMove`, `imageResize`, `imagePropertyChange`. Provides `focusTextFrame()` / `blurTextFrame()` and `focusImage()` / `blurImage()` API. `reset()` clears all edit state (not event listeners).

## Important Constraints

### Git Commits — Explicit Request Only

- **Never commit unless the user explicitly requests it.** Even if previous commits were made in the same session, each commit requires its own explicit instruction.
- Commits must only stage files relevant to the current change. Do not stage unrelated modified files (e.g., `examples/index.html`, `docs/` unless directly changed by the task).
- Follow the repo's commit message style: `type: description` (e.g., `fix: ...`, `refactor: ...`, `feat: ...`).

### Engine-First Principle

> **CRITICAL — Read before any engine or DOM modification.**
> Violating these rules breaks the architecture and causes data synchronization bugs.
> See `RULES.md § 3` for enforcement details.

#### Architecture Boundary

The system has two layers:

| Layer | Role | Knows about |
|---|---|---|
| **Engine** (`src/engine/`) | Pure computation — layout calculation, data extraction | Own data + child engines. **NOT DOM.** |
| **DOM** (`src/components/`) | Rendering — displays engine results | Own engine + DOM children (for rendering only) |

The engine layer is designed for future **canvas rendering** — it must remain DOM-free so it can render without DOM elements.

#### Hard Rules

1. **Engines MUST NOT reference DOM elements.** No `HTMLElement` parameters, no `localName`, no `items`, no `_rawData()` calls from within `src/engine/`. Engines receive **pure data** (`FrameData`, `TableRowData`, etc.) only.

2. **Engines MUST NOT store `children` in `_data`.** `engine.layout(childrenData)` receives children as a **parameter** — a pure data array. `engine.data` setter receives only the element's own properties (no `children` field). This prevents stale `_data.children` synchronization bugs.

3. **`engine.layout()` signature**: `layout(ctx, childrenData, resources?, docStyle?)` for `FrameEngine`; `layout(childrenData?)` for `PageEngine` and `TableEngine`. The `childrenData` parameter is the **only** source of child data during layout.

4. **DOM elements pass children data to engine**: `engine.layout(this.items.map(e => e._rawData()))`. This is a **temporary** DOM-era pattern. When canvas rendering replaces DOM, the engine will read from its own child engine tree directly.

5. **`extractData` assembles children from child engines**: `_childEngines.map(e => e.extractData)`, NOT from `_data.children`. This is the engine's single source for external data extraction.

6. **DOM property setters update engine first**: `frame.left = 50` → `this._left = 50` → `_syncEngineFrameData()` → `engine.data = { ..., left: 50 }` (no children) → `layout()`. The engine is always up-to-date before rendering.

7. **`_rawData()` excludes `children`** for elements that have engines (`Frame`, `Document`, `Table`). It returns only the element's own properties. Children are assembled by `extractData` or passed via `layout(childrenData)`.

8. **Leaf elements** (`TextFrame`, `Image`) have no child engines. Their `_rawData()` may include content/properties but not children. Their engines are created by parent `FrameEngine` (which has the required context: `inheritStyle`, `parentAbsRect`, `resources`, `overlayEngines`).

- The engine tree is the single source of truth for all layout calculations **and data extraction**. DOM elements delegate `data` getter to `engine.extractData` — they do not independently assemble data from their own properties.
- When editing occurs: DOM property update → `_layoutStructure()` → `_rawData()` (not `data` getter, to avoid circular reference) → `engine.data` setter (own props only) → `engine.layout(childrenData)` → `extractData` returns updated data.
- **`extractData` getter**: Every engine type (`PageEngine`, `FrameEngine`, `TextFrameEngine`, `ImageEngine`, `TableEngine`, `TableCellEngine`) has an `extractData` getter that assembles the current engine state into the corresponding data type (`PageData`, `FrameData`, etc.). Children are dynamically assembled from child engines' `extractData`, not from `_data.children`.
- **`_rawData()` method**: Every DOM element has a `_rawData()` method that assembles data from DOM properties without engine dependency. For elements with child engines (`Frame`, `Document`, `Table`), `_rawData()` excludes `children`. Used by `_layoutStructure()` to avoid circular reference when `data` getter delegates to `engine.extractData`.
- **`data` getter delegation**: `get data()` returns `engine.extractData` if engine exists, otherwise falls back to `_rawData()`.
- **Default values via effective getters**: Engine getters (`effectiveParagraphStyle`, `effectiveTextStyle`, `effectiveTextWrapMode`, etc.) merge injected values → inherited values → default values. These getters are for **internal layout computation only** — they are NOT used by `extractData`. DOM receives data from the engine where `paragraphStyle`/`textStyle` contain injected values only (not merged with inherited/default).
- **`sourceParagraphStyle`/`sourceTextStyle` 미사용**: `_paragraphStyle`/`_textStyle` store injected values only (no merge with parent styles). `effectiveParagraphStyle`/`effectiveTextStyle` getters perform the merge: `{ ...DEFAULT, ..._inheritStyle, ..._paragraphStyle }`.

#### Single-Source Invariants (Engine = Truth for PDF/Print Parity)

엔진은 PDF·인쇄물·화면이 **동일한 데이터**를 유지하게 하는 단일 소스다. 이를 깨는 모든 이중 소스는
화면과 출력의 어긋남(렌더링 미스)으로 돌아온다. 아래 불변식은 엔진-우선 원칙의 소유권별 정리다:

1. **좌표/기하(mm)**: 엔진 단일 소스 (`ImageEngine.displayRect`, `FrameEngine.absRect`,
   `TextFrameEngine.getCharRect`). DOM px 변환은 표시 전용이며 계산에 역주입되지 않는다.
   이외의 mm 계산 공식을 DOM에 새로 추가하는 것은 금지 — 엔진 getter로 소비한다.
   (예외적으로 DOM 좌표 변환은 엔진의 순수 함수(`computeObjectFit` 등)만 호출할 수 있다.)
2. **픽셀(이미지)**: `ImageEngine.rgbaData`가 오버랩 판정의 진실. DOM 로드 실패는 표시 수준의
   실패일 뿐 엔진 픽셀을 소각하지 않는다 (`_clearImageCache()`는 DOM 캐시만 지운다).
   `rgbaData = null`은 **실제 URL 변경 시에만** 허용된다.
3. **데이터 추출**: 스냅샷(`extractData`/`printPostData`)은 오직 엔진에서 조립된다. 읽기는
   자가 치유하지 않는다 (`DirtyPendingError` 계약, `PageEngine.ensureCommitted()` 참조).
4. **ID 발급**: 인덱스 기반이 아닌 `id` 키 재사용(부모 자식 reconcile, `findFrameEngineById`,
   `prevCellFrameEnginesById`의 key)은 엔진이 소유한 id를 기준으로 판정한다. 엔진 발급 id는
   `_syncEngineIdsToDom`을 통해 DOM에 write-back되어 id가 양방향으로 어긋나지 않는다.
5. **라인/라벨 배치**: 테이블 셀 라벨, 행 Y/높이, 컬럼 폭, 보더 면 등의 배치 결정은
   `TableEngine.layout()`(→`resolveTableGrid`)만이 수행한다. DOM은 `_setRowMetrics`/
   `_setCellMetrics`로 엔진 결과를 전달받을 뿐이며, 그리드를 재계산하지 않는다.

> 판별 규칙: 새 코드에서 mm 계산·배치·판정 로직을 작성할 때, 그 함수가 **DOM 없이 Node.js에서
> 실행되고 있지 않다면**(`scripts/verify-engine-node.mjs`가 감지) 엔진-우선 원칙 위반이다.
> 위치는 `src/engine/`이어야 하고, DOM 엘리먼트는 그 결과를 표시만 한다.

### `extractData` — Engine Data Extraction

- **`PageEngine.extractData`**: Returns `PageData` with `children` dynamically assembled from `childFrameEngines.map(e => e.extractData)`. Padding values use getter defaults (`?? 0`).
- **`FrameEngine.extractData`**: Returns `FrameData` with all fields defaulted via getters (`position ?? 'static'`, `zIndex ?? 0`, `role ?? 'none'`, `borderTopWidth ?? 0`, `borderStyle ?? DEFAULT_BORDER_STYLE`, `priority ?? 0`, `backgroundOpacity ?? 1`, etc.). `lock` is **omit-when-false** — only `lock: true` is emitted (persisted lock contract, `EDITING_LAYOUT.md` §2.4.2). `children` dynamically assembled from `childEngines.map(e => e.extractData)`.
- **`TextFrameEngine.extractData`**: Returns `TextFrameData` assembled from the engine's actual internal state — **not** the merged `effectiveParagraphStyle`/`effectiveTextStyle`. `paragraphStyle`/`textStyle` iterate over the injected `_paragraphStyle`/`_textStyle` objects only (주입값 only, excludes inherited and default values), returning `undefined` when the injected object is empty. `column`/`gap` are the adjusted `_columnWidths`/`_gaps` (in table cells, parent `gridCalculator` values; outside, injected values). `textWrapMode ?? 'frame'`, `zIndex ?? 0`. No caching — a fresh `TextFrameData` object is built on every access.
- **`ImageEngine.extractData`**: Returns `ImageData` with defaults (`dpi ?? DEFAULT_IMAGE_DPI`, `textWrapMode ?? 'contour'`, `objectFit ?? 'cover'`, `zIndex ?? 0`). `x`/`y`/`width`/`height` are derived from `displayRect` (mode-based single source), not from injected data.
- **`TableEngine.extractData`**: Returns `TableData` with `children` assembled from `rowEngines` → `cellEngines` → `frameEngine.extractData`. `borders` from `borderStore.toTableBorders()`.
- **`TableCellEngine.extractData`**: Returns `TableCellData` with defaults (`colspan ?? 1`, `rowspan ?? 1`, `padding ?? 0`). `children` from `frameEngine.extractData`. No border fields — borders are managed by `TableBorderStore` on the parent `TableEngine`.
- **`TableBorderStore` — 테이블 면 기반 보더 관리**: 테이블 보더는 셀이 아닌 테이블이 면(face) 단위로 관리. `TableBorderStore`가 `hFaces[line][col]` (수평, `(rowCount+1) × colCount`) / `vFaces[row][line]` (수직, `rowCount × (colCount+1)`) 배열을 보유. 셀의 border getter/setter는 부모 테이블 스토어에 위임. `setCellBorder(cellEngine, side, face)` / `getCellBorder(cellEngine, side)` / `resetCellBorder(cellEngine, side)`. Last-write-wins. 병합 셀 getter는 여러 면 조회 시 값이 섞여 있으면 `undefined`. 보더 위치: 내부는 셀 경계 중심(`y/x - width/2`), 외곽 상단/좌측은 안쪽으로만(`y/x`), 외곽 하단/우측은 안쪽으로만(`y/x - width`). `BorderSegment.lineIndex`로 외곽 판정.

### `findEngineById()` — Engine Tree Search

- **`PageEngine.findEngineById(id)`**: Recursively searches the entire engine tree (FrameEngine, TextFrameEngine, ImageEngine, TableEngine). Traverses nested framees and table cell framees.
- **`FrameEngine.findEngineById(id)`**: Searches self + child engines + nested child framees + table cell framees.
- **`TableCellEngine.findEngineById(id)`**: Delegates to `frameEngine.findEngineById()`.
- **`TableCellEngine.findFrameEngineById(id)`**: Returns `this._frameEngine` if `this._frameEngine.data.id === id` (the cell's own frameEngine, not a child). `FrameEngine.findFrameEngineById` searches `childEngines` only, so it cannot find the cell's frameEngine itself — `LayoutFrameElement._findParentEngine()` returns the `TableCellEngine` (not its `frameEngine`) to ensure the correct lookup.
- Existing `findFrameEngineById(id)` (FrameEngine-only search) is retained for `FrameEngineParent` interface compatibility.

### ID Auto-Generation

- **DOM `data` setter**: All DOM elements (`document`, `frame`, `textFrame`, `image`, `table`, `tr`, `td`) auto-generate `id` via `genUUID()` in the `data` setter when `data.id` is `undefined`. This ensures id is assigned immediately upon data injection, before `engine.layout()`.
- **`connectedCallback`**: `genUUID()` is NOT called in any element's `connectedCallback`. ID generation is exclusively handled by `data` setter (for DOM) or engine (for Node.js standalone).
- **Engine fallback**: `_buildFrameEngine`, `_buildTextFrameEngine`, `_buildImageEngine`, `_buildTableEngine` still auto-generate `id` via `generateEngineId()` when `data.id` is `undefined`, for Node.js standalone usage without DOM.
- **`_syncEngineIdsToDom()`**: After `engine.layout()`, engine-generated IDs are written back to DOM elements recursively (`_syncEngineIdsToDomRecursive`). This covers nested framees, textFrames, images, and tables.
- **Ownership rule (single source)**: All reuse decisions keyed by `id` — the DOM `data` setter reconcile (`existingById`), `findFrameEngineById`, `prevCellFrameEnginesById` stash — must use the **engine-owned** id. When the DOM `genUUID()` and the engine `generateEngineId()` would diverge (id-less input), the engine-assigned id wins and is written back to DOM by `_syncEngineIdsToDom`; DOM `genUUID()` only exists so that the DOM element has a stable key *before* the first `engine.layout()` (engine needs a context: parent GC, resources). Never re-generate ids from DOM state on top of engine-assigned ones — that breaks the reconcile and `prevCellFrameEnginesById` reuse.

### `_syncEngineIdsToDom()` — Engine ID Write-Back

- Called after `engine.layout()` in `document._layoutStructure()`.
- **ID-based matching** (not positional): each engine frame is matched to the DOM frame with the same id. Parked pages (DOM virtualization) have no DOM element and are skipped; engine-generated ids for id-less DOM framees are written back via positional fallback among id-less framees only.
- Recursive: `_syncEngineIdsToDomRecursive(engineFrame, domFrame)` traverses child engines and matches by `localName` (not `instanceof`, to avoid circular import issues).
- Matches `x-layout-frame`, `x-layout-text-frame`, `x-layout-image`, `x-layout-table` by `localName` string comparison.

### `disconnectedCallback` — No Engine Splice

- **`disconnectedCallback` must NOT splice the element's engine from the parent's `childEngines`/`childFrameEngines`.**
- Reason: `data` setter's ID-keyed reconcile uses `appendChild` to reorder existing children. `appendChild` fires `disconnectedCallback` → `connectedCallback` within the same parent. Splicing the engine during this transient disconnect causes `_buildTree`'s `findFrameEngineById` to miss the existing engine and create a new one, losing engine state (rgbaData, _layoutCache, etc.).
- `PageEngine._buildTree()` rebuilds the entire engine tree on every `layout()` call, so manual splice is redundant.
- Applied to: `LayoutFrameElement`, `LayoutTextFrameElement`, `LayoutImageElement`.

### `disconnectedCallback` — Image Cache Preservation

- **`LayoutImageElement.disconnectedCallback` must NOT call `_clearImageCache()`.**
- During `data` setter reconcile, `appendChild` triggers `disconnectedCallback`. Clearing the cache forces async re-loading (`await _resolveUrl + await _loadImage`), causing image flicker.
- Image cache is invalidated only on URL change (`data`/`url` setter) or explicit `_clearImageCache()` call.
- **Engine `rgbaData` survives DOM load failures** — overlap truth is owned by the engine, not the DOM canvas. `_clearImageCache()` clears only DOM display caches (resolved URL, HTMLImageElement, loading promise). Engine `rgbaData` is nulled **only on real URL change** (`data`/`url` setter) and re-fed by `_feedRgbaToEngine` on successful load. A DOM load failure (`image-load-failed` / loader null) keeps the previous `rgbaData` alive: print/export render from engine pixels regardless of the DOM failure, so overlap avoidance must remain consistent with the engine — failed renders re-notify overlap textFrames (`_notifyOverlapTextFrames()`) rather than wiping the engine's pixel truth.

### `disconnectedCallback` — Cursor/Selection Preservation

- **`LayoutTextFrameElement.disconnectedCallback` saves cursor offset and selection** via `_savedCursorOffset` / `_savedSelection` before destroying `_editController`.
- **`connectedCallback` restores them** when recreating `_editController`, then clears the saved values.
- On restore, `connectedCallback` also calls `scheduleRender()` so the coordinate mapper rebuilds via `postRender` (otherwise the restored cursor stays misplaced until the next render — required for virtualization remount; coalesced by the `_renderScheduled` guard in reconcile flows).
- This prevents cursor jump during `data` setter reconcile.

### DOM Virtualization — Parked Pages

- `LayoutPageElement.parkPage(id)` detaches a top-level page frame, leaving a `PARKED_PAGE_ATTR` (`data-parked-page`) placeholder div at its DOM index, and stores `{ element, data }` in `_parkedPages`. `unparkPage(id)` restores via `replaceWith` (position-preserving). Shared contract constant lives in `src/constants/defaults.ts`.
- **Engine keeps parked pages**: `document._layoutStructure()` builds `childrenData` via `_collectChildrenData()` — mounted framees contribute `_rawData()` in DOM order, placeholders contribute the stored snapshot at their index. With zero parked pages this is byte-identical to `items.map(e => e._rawData())`. Never revert to items-only assembly — parked pages would drop from the engine tree (stories, printPostData, overlay refresh) on the next document layout.
- **`data` setter never resurrects parked pages**: the creation branch skips parked ids (refreshing the stored snapshot + detached element props instead) and drops parked entries missing from the new `children`. `removeChildData(id)` also clears the parked entry + placeholder.
- **Detach sweep**: `frame.disconnectedCallback` calls `EditManager._unregisterLayoutSubtree(this)` after `_unregisterLayout(this)` — batch-removes descendant layout selections (single dispatch) and ends image edit mode when the focused image is inside the detached subtree. Text focus is handled by textFrame controller `destroy()` → `_unregister()`. Fast-path no-op when nothing is active (reconcile churn safe).
- Mount orchestration: `PageMountManager` (`src/utils/page-mount-manager.ts`) — IntersectionObserver + index-window (±N), 2px hysteresis band (`rootMargin`, scale-independent) + direct apply per IO batch (rAF 등 프레임 생산 의존 매커니즘 미사용 — 정적 페이지에서 프레임이 생산되지 않아 apply가 starve될 수 있음; IO 배치마다 직접 적용하되 `changed` 가드로 반복 DOM surgery 방지). Unmount measures footprint as fractional layout px (`getBoundingClientRect / scale`, `scale` option defaulting to 1 — integer `offsetWidth` rounding pushes neighbors across boundaries). Host must `pin()` the focused page and call `refresh()` after out-of-band structural changes.
- **Spread-unit mounting (P5)**: `setGroups(groups)` switches the mount unit to spreads — visible id → whole group, window expands over group indexes (±N spreads), and `pin`/cross-page owner sets are group-closed (all-or-nothing, no half spreads). Ungrouped ids fall back to the flat page-index window. Owners join the **mount set** (not merely exempt from unmount) — a parked owner is re-mounted while any involved page is wanted, iterated to fixpoint; `pin`/`unpin` converge immediately (`_apply` per call); `ensureMounted(id)` atomically mounts a page's whole group with bookkeeping intact (host unpark+refresh workaround replacement); the manager is an `EventTarget` emitting `mountchange` (`MOUNT_CHANGE_EVENT`, detail `{ mountedIds }`) on mount-set changes. No groups configured → legacy page-unit path byte-identical.
- `EditManagerHost.ensureTextFrameMounted?(textFrameId)` — optional contract called by the engine right before sending focus/cursor to a potentially parked text frame. Only `LayoutDocumentElement` implements it (`_pageIdOfFrame` → `mountManager.ensureMounted`, falling back to `unparkPage` when no manager is attached). `EditManager` consumers: focus redirect (`materialize: true`), cursor/selection transfer, and by-id focus; Tab candidate filtering stays side-effect-free (`materialize: false`).
- Detail design + audit record: `docs/PERFORMANCE.md` § 11.

### `HOST_STYLE_ID` — Style Element Identification

- All layout elements (`frame`, `column`, `table`, `td`, `tr`, `textFrame`) use `HOST_STYLE_ID = '__layout_host_style__'` to identify their own `<style>` element in shadow DOM.
- `_applyStyle()` queries `style#${HOST_STYLE_ID}` instead of bare `querySelector('style')`.
- Reason: AI processing overlay adds its own `<style>` element (`OVERLAY_STYLE_ID`). Without ID-based query, `_applyStyle()` could pick up the AI overlay style and overwrite it, losing `:host` rules.
- `removeAiProcessingOverlay()` also removes its own style element (`OVERLAY_STYLE_ID`) to prevent accumulation across disconnect/reconnect cycles.

### `TextFrameEngine.updateOverlayContext()` — Cache-Preserving Overlay Update

- `updateOverlayContext(overlayEngines, parentAbsRect, inheritStyle)` updates overlay context while preserving `_layoutCache`.
- Use this instead of `data` setter (which calls `resetIncrementalState()` → `_layoutCache = null`) when only overlay positions changed.
- `_computeLayoutInputHash()` includes overlay positions, so if positions are unchanged, `layoutText()` returns cached result in O(1).
- Used in: `LayoutTextFrameElement.render()` else branch, `PageEngine._refreshTextFrameOverlays()`.

### `PageEngine._refreshTextFrameOverlays()` — Overlay Refresh

- Called after `_buildTree()`. Updates all textFrame overlay contexts.
- Uses `updateOverlayContext()` (not `data` setter) to preserve `_layoutCache`.
- **Traverses `TableEngine` children**: `rowEngines` → `cellEngines` → `cellEngine.frameEngine` → recursive `_refreshTextFrameOverlays([cellFrame])`. TableEngine is not in `FrameEngine.childFrameEngines`, so explicit traversal is required.
- **No `overlayEngines.length > 0` guard**: All textFrames are refreshed, including those with zero overlays. This ensures textFrames that previously had overlays but no longer do are updated (stale overlayEngines cleared).

### `PageEngine._buildTextFrameEngine()` — No `layoutText()`

- `_buildTextFrameEngine` does NOT call `layoutText()`. It only calls `layoutStructure()`.
- `layoutText()` is executed once in `_refreshTextFrameOverlays()`.
- Reason: Previously `_buildTextFrameEngine` called `layoutText()`, then `_refreshTextFrameOverlays` called `data` setter → `resetIncrementalState()` → `_layoutCache = null`, discarding the first `layoutText()` result. Now there is a single `layoutText()` execution.

### `TextFrameEngine.data` setter — Table Cell column/gap Adjustment (Engine-First)

- The `data` setter checks `options.parentFrame?.parent.isTableCellEngine` and, if true, uses `parentFrame.gridCalculator.columnWidth`/`gaps` instead of `options.column`/`options.gap`.
- This ensures table cell textFrames use the cell's actual width (from `TableEngine.layout()`) regardless of any explicit `column`/`gap` stored in `TextFrameData`.
- The adjustment happens entirely in the engine — DOM (`LayoutTextFrameElement._layoutStructure`) passes `parentFrame` via `TextFrameEngineData` and does not perform any cell-width adjustment itself.
- `extractData` returns the adjusted `_columnWidths`/`_gaps`, so `page.data` round-trips preserve the cell-width-corrected values.
- `TableCellEngine` exposes `readonly isTableCellEngine = true` as a duck-type identifier (used instead of `instanceof` to avoid a circular import between `text-frame-engine.ts` and `table-engine.ts`).

### `TableEngine.buildCellFrameEngines()` — Post-Layout Cell Frame Engine Rebuild

- `TableEngine.layout()` rebuilds `_rowEngines` and `TableCellEngine` instances but does **not** rebuild cell frame engines (`TableCellEngine.frameEngine`). Cell frame engines are only created inside `FrameEngine._buildTableEngine()`, which is called during the parent `FrameEngine.layout()`.
- After table structure edits (merge/split/insert/delete via `TableStructureEditor`), `TableElement._layoutStructure()` calls `engine.layout()` but the parent `FrameEngine.layout()` is never called, so `frameEngine` stays `null` for cells where `prevFrameEngines` label-based restoration fails.
- `TableCellEngine.extractData` returns `this._frameEngine ? [this._frameEngine.extractData] : []` — when `frameEngine` is null, `children` is an empty array, losing cell content data.
- `TableEngine.buildCellFrameEngines(parentFrame, ctx)` iterates `gridResolution.placements`, finds matching `TableCellEngine`, and calls `parentFrame.buildCellFrameEngine(cellData, cellEngine, ctx)` for each cell to rebuild its `frameEngine`. Reuse chain: (1) `cellEngine.findFrameEngineById(id)` (label restoration in `TableEngine.layout()`), (2) `ctx.prevCellFrameEnginesById` frame-ID stash, then create new if both miss.
- `FrameBuildContext.prevCellFrameEnginesById`: `Map<frameId, FrameEngine>` stash of previous cell frame engines. `PageEngine._buildTree()` collects it recursively via `_collectPrevCellFrameEngines()` (including table cell framees and nested framees inside them). `TableElement._layoutStructure()` builds it via `TableEngine.collectPrevCellFrameEngines()`. `buildCellFrameEngine` deletes a map entry when consumed, preventing double reuse. This preserves textFrame `_layoutCache` and image `rgbaData` across label shifts (row/col delete, merge/split).
- `FrameEngine.buildCellFrameEngine(data, cellEngine, ctx)` is the public alias of `_buildCellFrameEngine`, exposing cell frame engine construction for `TableEngine` to call after its own `layout()`.
- `TableElement._layoutStructure()` calls `this._engine.buildCellFrameEngines(parentFrameEngine, ctx)` immediately after `this._engine.layout(...)`, with `ctx.prevCellFrameEnginesById` populated by `TableEngine.collectPrevCellFrameEngines()` (snapshot taken before `TableEngine.layout()` rebuilds cell engines), ensuring `extractData` always returns complete cell content after structure edits without losing engine state.

### `PageEngine._buildFrameEngine()` — GC Reuse

- `_buildFrameEngine` checks if the existing `GridCalculatorEngine` has the same parameters via `_gcParamsEqual()`. If equal, the GC instance is reused (skipping `_calcColumnGridCoords`).
- Compared fields: `width`, `height`, `paddingTop/Right/Bottom/Left`, `columns`, `gap` (via `valueEqual`), `paragraphStyle` (reference equality), `textStyle` (reference equality), `isFrame`.
- `paragraphStyle`/`textStyle` are from `this._data` (PageData), so they are stable references within a single `layout()` call.

### `appendChildData()` — Incremental Addition

- `LayoutFrameElement.appendChildData(child)` and `LayoutPageElement.appendChildData(child)` use `_appendChildData(child)` + `requestRerenderAffectedTextFrames()` — NOT `this.data = {...}` round-trip.
- The `data` setter round-trip reconciles ALL existing children (`.data = child` → each child's `layout()` + `render()`), causing O(N) redundant rendering for a single child addition.
- Incremental path: O(1) — only the new child is created + rendered, then affected textFrames re-render.
- The `data` setter is still used for full-document restores (undo/redo, external data assignment) where ID-keyed reconciliation is needed.

### Diff-based `data` Setter (ID-keyed child reconciliation)

- `LayoutPageElement` and `LayoutFrameElement` `data` setters reconcile children by `id`:
  0. Refresh own `GridCalculatorEngine` (`_layoutStructure()`) before any `appendChild` (children's `connectedCallback` reads `parentModel.columnCoords`).
  1. Build `Map<id, element>` from existing children.
  2. For each child: if `id` matches existing element of same tag type → reuse (`element.data = child`), else create new.
  3. Reorder with `appendChild`.
  4. Remove unused elements.
- Elements without `id` in `data` get auto-generated via `genUUID()` in the `data` setter. All elements have `id` guaranteed after `data` setter.

### z-index Range Constraint

- Layout element `zIndex`: `0 ~ 90000` (`Z_INDEX_MAX_LAYOUT`).
- `90001 ~ 99999`: reserved for UI elements (edit handles, labels, overlays, table chrome). See `src/constants/defaults.ts`.
- Role-based override: `role: 'ad'` → `91000` (`Z_INDEX_ROLE_AD`), `role: 'header'` → `91001` (`Z_INDEX_ROLE_HEADER`). Setter and `data` setter's zIndex assignment are blocked when role is `ad`/`header`.
- Reorder policy is engine-owned: `buildZOrderDocument` (`src/engine/z-order.ts`) applies lockup unit atomicity, role/lock/reserved-z exclusion, 0..90000 clamp, and the cross-page involved-page union scope. Hosts call `EditManager.reorderSelectedLayouts` and, for span create/expand/collapse, `EditManager.applyCrossPageSpan` (which assembles the descriptor and absorbs front-placement in one commit). `normalizeSpanZ` is a lower-level entry for z-only normalization of an already-committed descriptor.
- `Z_INDEX_TEXTAREA = 9999` is intentionally below `90001` (editing affordance, not layout data).

### Other Constraints

- **No `new` on models**: `GridCalculatorEngine.create()` and `TextFrameEngine.create()` are the only way to instantiate. Constructors are `private`.
- **Shadow DOM**: Every element uses `attachShadow({ mode: "open" })`. Styles injected via `styleEl.sheet.insertRule()`.
- **CSSOM invalidation on shadow DOM slot reassignment**: Observed empirically: when `appendChild(x-layout-text-frame)` is called on `x-layout-frame`'s shadow DOM, column `cssRules.length` drops from 1→0 synchronously. No `deleteRule` call, no `styleEl.remove()`, and no `_applyStyle()` on the column causes this — it happens during the browser's internal slot re-evaluation. The exact Chromium internal mechanism is unconfirmed (would require browser source verification), but the observable trigger is `appendChild` of a slotted element into a parent shadow DOM. Two defenses: (1) `connectedCallback` clears `_cachedColStyleKey` so reconnecting columns always re-inject styles; (2) `renderText()` also checks `styleEl.sheet.cssRules.length === 0` as a safety net for CSSOM invalidation without reconnect.
- **Column `connectedCallback` cache clear**: `LayoutColumnElement.connectedCallback()` sets `this._cachedColStyleKey = ''` before calling `renderText()`. This ensures that when a column is reconnected to the DOM (e.g. during data setter reconciliation with `appendChild` reorder), the style cache is invalidated and styles are always re-injected.
- **`<slot>` deduplication**: All layout elements with `<slot>` in `_applyStyle()` (`frame`, `textFrame`, `table`, `tr`, `td`) guard against accumulation with `!this._shadowRoot.querySelector('slot')`. Without this guard, `needsInit = true` on repeated calls causes `<slot>` accumulation in the shadow DOM.
- **Frame `_labelEl` deduplication**: `LayoutFrameElement._applyStyle()` only creates `_labelEl` when it doesn't already exist (`!this._labelEl`). Without this guard, `needsInit = true` on repeated calls creates duplicate label elements.
- **opentype.js char width**: `_charWidthMm()` uses `glyph.advanceWidth / unitsPerEm * fontSize`. Measured widths are honored without a lower clamp — `minWidthMm = spaceRatio * fontSize` is only the space width and the fallback when font/glyph metrics are unavailable (per-run `spaceRatio` override honored, textFrame effective fallback). **미등록 글리프(폴백 폰트 없음)**: `charToGlyphIndex(char) === 0`인 문자는 대표 글자로 치환하지 않고 `.notdef` advance 폭을 그대로 사용한다 (`.notdef` advance 0/비정상 시에만 `minWidthMm` 폴백). 판정 단일 소스 `isMissingGlyph(char, inlineStyle)`, 목록 `TextFrameEngine.missingGlyphs`(본문·목록 마커·각주), 이벤트 `missing-glyph` + `render-complete.detail.missingGlyphs`. DOM/fillText는 시스템 폴백 글리프 표시(폭 `.notdef`), canvas glyph는 `.notdef` 경로 + 분홍 하이라이트(`MISSING_GLYPH_HIGHLIGHT_COLOR`). 검증: `scripts/verify-missing-glyph.mjs`. `genCharStyle()` sets `width`/`maxWidth` in mm (per-run `letterSpacing`/`widthRatio`/`spaceRatio`/`fontSize` overrides honored), inner span uses `scale: ${widthRatio * 0.88} 1` for 장평 (per-run `widthRatio` via `genCharInnerStyle(inlineStyle)`).
- **Infinite loop guard**: `_layoutTextIntoColumns()` force-places characters wider than any part width into the first part.
- **`getFontFamily()` is dynamic**: Returns matching `FontFace.family` from registered fonts, not hardcoded.
- **Tests**: vitest (`pnpm vitest run`) — colocated `*.test.ts(x)` suites cover engine/controller logic (Node/jsdom). Verify with `pnpm tsc --noEmit` + `pnpm vitest run`; browser-only behavior additionally via the `scripts/verify-*.mjs` harness.
- **`noUnusedLocals`/`noUnusedParameters`**: Enabled in tsconfig — dead imports/params cause build errors.
- **TypeScript 7 RC**: `noEmit: true` — `tsc` is type-check only, Vite handles compilation.
- **Key-based span rendering**: `renderText()` uses `data-source-offset` as diff key. `data-offset` (rendered position) coexists for `EditCoordinateMapper`.
- **Optimistic spans**: `data-temporary="true"` spans stripped at start of every `renderText()`.
- **Edited text flows through `model.textContent`**: `textFrame.data.content` getter and `_layoutStructure()` use `this._model?.textContent ?? this._sourceContent`.
- **`textFrame.data` setter triggers `scheduleRender()`**: `layout()` + `_perfStructureChanged = true` + `scheduleRender()`.
- **Frame `_rebuildingChildren` flag**: Direct DOM `appendChild`/`remove` on a frame does NOT sync the engine — the flag-based guard alone (with `_pendingData` cache) suppresses double layout/render during `data` setter reconcile. External code must use `appendChildData()`/`removeChildData()`, never raw DOM `appendChild`, or the engine tree diverges. See `docs/PERFORMANCE.md` §3.4.
- **`contentElement` getter**: Recursively follows `contentType` path to return deepest non-frame child. Used by `computeOverlapSizeMm` for safe `textWrapOffset`/`canvas`/mm coordinate access in nested frame structures.
- **Reparent mode**: `layoutEditMode = { type: 'reparent' }`. `_tryReparent` extracts `frame.data`, converts coordinates, clamps via `clampStaticToContainer`/`clampAbsoluteToContainer`, sets zIndex to new container's max + 1, calls `newContainer.appendChildData()`.
- **Container clamp**: `clampStaticToContainer`/`clampAbsoluteToContainer` applied in reparent, insert, and placegun.
- **Tab key interception**: `LayoutPageElement._onWindowKeyDown` at `window` capture phase calls `editManager.navigateByTab(shiftKey)`. Returns early if `activeElement` is input/textarea/button/select.
- **LRU char width cache**: `TextFrameEngine._charWidthCache` (capacity 5000), key: `${char}|${fontName}|${fontSize}`.
- **LRU char outer style cache**: `TextFrameEngine._charOuterStyleCache` (capacity 5000), key: `${char}|${widthRatio}|${letterSpacing}|${spaceRatio}|${fontSize}|${lineMaxFontSize}|${fontName}` — per-run inline values when overridden.
- **Skeleton layout cache**: `TextFrameEngine._layoutCache` — input-parameter hash. `resetIncrementalState()` clears it. `updateOverlayContext()` preserves it.
- **queueMicrotask batch rendering**: `scheduleRender()` coalesces multiple `render()` calls. `flushRender()` cancels and runs immediately.
- **Frame resize rules**: Minimum size (static: 1단×1라인, absolute: 5mm×5mm). Child-content-based blocking via `_computeChildMinRightMm()`/`_computeChildMinBottomMm()`. Multi-select resize propagates delta.

## Directory Structure

```
src/
  components/     # Custom Elements (each file = one element + customElements.define)
    edit/
      cursor.element.ts      # <x-layout-cursor>
      selection.element.ts   # <x-layout-selection>
      index.ts
    layout/
      frame.element.ts
      column.element.ts
      page.element.ts
      guide-column.element.ts
      image.element.ts
      text-frame.element.ts
      table.element.ts
      tr.element.ts
      td.element.ts
      index.ts
    index.ts
  engine/                    # Node.js-compatible pure computation (no DOM/Canvas/FontFace)
    types.ts
    table-grid-resolver.ts
    border-store.ts
    grid-calculator-engine.ts
    image-engine.ts
    image-decoder.ts
    object-fit-engine.ts
    overlap-engine.ts
    frame-engine.ts
    table-engine.ts
    text-frame-engine.ts
    page-engine.ts
    page-order.ts
    font-loader-engine.ts
    color-registry-engine.ts
    index.ts
  edit/
    text-edit-controller.ts
    text-edit-coordinate-mapper.ts
    edit-manager.ts
    image-edit-controller.ts
    layout-edit-controller.ts
    layout-selection-controller.ts
    insert-controller.ts
    place-gun-controller.ts
    table-keyboard-controller.ts
    table-structure-editor.ts
    index.ts
  resource/
    color-registry.ts
    font-loader.ts
    index.ts
  types/
    layout/                  # PageData, FrameData, TextFrameData, ImageData, etc.
    style/                   # TextStyle, ParagraphStyle, InheritStyle, etc.
    print/                   # PrintPostData
    edit/                    # CursorPosition, SelectionRange, InsertMode, etc.
    index.ts
  constants/                 # DEFAULT_*, Z_INDEX_* constants, line-break rules
  utils/                     # genUUID, ai-processing-overlay, valueEqual, LRU, containment clamp
  examples/                  # exampleData (demo content for dev)
  react/                     # React wrapper layer (separate ESM build)
    components/              # LayoutPage, LayoutFrame, LayoutTextFrame, LayoutImage, LayoutTable, etc.
    hooks/                   # useEditableText, useEditManager, useLayoutElement
    context.tsx
    index.ts
  globals.d.ts
  opentype.d.ts
  index.ts                   # Vanilla entry point
examples/
  index.html
  color.json
  fonts.json
  fonts/
  test/
```

## React Integration

- **Vanilla**: `layout-element` (or `dist/layout-element.iife.js`) — Custom Elements only.
- **React**: `layout-element/react` (or `dist/layout-element-react.mjs`) — React wrappers rendering the same Custom Elements.
- `react` is a peer dependency (`>=19.0.0`). IIFE bundle does not contain React.
- `src/react/` re-exports vanilla API + adds wrapper components, hooks, and context.
- React build does **not** empty `dist/`, preserving IIFE bundle and `.d.ts`.

```ts
import { LayoutPageElement } from 'layout-element';
import { LayoutPage, LayoutFrame, LayoutTextFrame, LayoutImage, useEditableText } from 'layout-element/react';
```