
13. **측정 래퍼와 프레임 시간의 "갭"도 측정값이다** — rAF 델타(50ms 플래토)의 대부분이 측정 코드의 대기(sleep 40ms)였다 — 커밋 동기 소요(_commitPendingInput 직접 계측)는 **p50 3.6ms/키(예산 21%)**였다. 프레임 시간을 논할 때는 (a) 델타 측정의 대기 혼입을 분리 (b) 동기 작업 소요(래핑 직접 계측)를 병행한다 — ⑧의 p50 수치 갱신(33.3→50)은 개선이 아니라 측정 방식 차이였다 (교훈 11의 보완 — 래퍼의 rAF 대기뿐 아니라 키 사이 sleep도 델타에 혼입된다).# TEXT_EDIT_PERF — 스레딩 대용량 스토리 편집 성능 조사 기록

> 작성일: 2026-10-02 | 갱신: 2026-10-02 (①②③④⑤ + ⑥ 근본 해법 구현 완료) | 상태: **⑥ textarea window 뷰 계약 구현 완료 — 실사용자 스파이크 max 367→83ms (4.4×), textarea 50k→window 4.5k. 계약 상세: EDITING_TEXT.md §9.3-b. 지배 병목이 Commit+paint로 이동 — 다음: 뷰포트 밖 paint 지연(제품 결정)/Commit 축소 조사**
> 이 문서는 성능 조사 세션의 전체 기록이자 핸드오프 문서다 — 다음 세션은 이 문서 하나로 맥락을 이어받는다.
> 관련 별개 과제: `.omo/plans/wasm-engine-migration.md` (엔진 전체 WASM 이식 — **소스 은닉 목적**, 성능 중립 예산. 이 문서의 결론과 목적이 다름. §7.5 참조)

---

## 1. 사용자 질문과 결론 요약

| # | 질문 | 결론 |
|---|---|---|
| 1 | "문자 수가 늘수록 글자 수정이 기하급수적으로 느려진다. 편집 지점 뒷쪽을 전부 재계산해서 그런가?" | 방향은 맞음. 하지만 곡선은 지수가 아니라 **초선형(2차로 수렴)**. 일반 문단(비-스레딩)은 prefix 캐시로 선형 이하 (100자→2000자 비용 3배). |
| 2 | (조건 명시) canvas 렌더 + 스레딩 + **편집 위치 1/4 지점** + **텍스트 50,000자 이상** | 조건 재현 실측: 키당 **32.7ms** (엔진만, 실경로 주입). 60fps 예산 16.7ms의 2.0배. 지배 병목 2개 발견. **→ ① 장식 얼리-익시트 적용 후 엔진 15.4ms (예산 진입, 2.13× 개선 — §7.1). 브라우저 전체(§7.2)는 flush ~94ms/키 — 병목이 paint 파이프라인(render 44% + canvas 40%)으로 이동** |
| 3 | "연산 자체의 문제는 없나? 그 부분만 WASM(Rust) 전환하면 이득인가?" | 배치 정합성은 이상 없음(하류 재래핑은 시맨틱상 필수). **54%가 순수 낭비**(장식 패스) → **해결 완료(§7.1)**. WASM은 이득 있으나 **낭비 제거가 선행**이어야 하고, 알고리즘 개선(하류 증분)이 언어 교체보다 근본적. |

---

## 2. 사용자 시나리오 (재현 조건)

- **렌더 모드**: canvas (`DEFAULT_PARAGRAPH_RENDER_MODE='canvas'` — 프로덕션 기본값)
- **스레딩**: 사용 중 (기사가 여러 프레임에 걸친 체인)
- **스토리**: 50,000자 이상 (1개 thread chain의 story 전체)
- **편집 위치**: story 1/4 지점 — **하류 프레임 대부분이 매 키 재배치되는 최악 위치** (범위-증명 스킵은 편집점 "앞" 프레임만 구제)
- 재현 스펙(`scripts/benchmark-thread-edit.mjs`): 신문 페이지 257×370mm, 프레임 박스 6컬럼×350mm 높이, fontSize 4mm, lineGap 1.2, 폰트 KMIBMyoungjo → **프레임당 4,558자 수용, 50k = 12프레임 체인**

---

## 3. 핵심 발견

### 3.1 배치 정합성 — 문제 없음

하류 프레임 재래핑은 **필수 작업**이다:

- 1/4 지점 삽입 → 하류 프레임 `contentFrom`이 +1 시프트 → 각 프레임이 배치하는 story 윈도우 자체가 변함
- 프레임 배치는 독립 래핑이므로 윈도우가 1자 밀리면 재계산 없이 결과를 알 수 없음
- 범위-증명 스킵(`thread-engine.ts` `_layoutOneThread`의 `_isFrameClean`)은 "커밋 tail이 편집점보다 완전히 앞"인 프레임만 스킵 → 1/4 편집이면 하류 75%는 구제 불가
- 실측: 재배치 **9.1프레임/키** (12프레임 중), 스킵 0

### 3.2 순수 낭비 — `_computeDecorations` 54%

**실측 (실경로, 50k, 2026-10-02 재실행 기준)**:

| 패스 | ms/키 | 비중 | 판정 |
|---|---|---|---|
| `_computeDecorations` | 17.14 | **52%** | **순수 낭비** — 밑줄/취소선이 하나도 없어도 placed 글자 전부(~41k자/키)에 `getCharWidths` 폭 조회 |
| `_layoutColumnsPass` | 8.53 | 26% | 필수 재래핑 (9.1프레임/키) |
| `_applyPrefixCache` | 4.89 | 15% | 편집 프레임 증분 경로 (정상 — 편집점 이후만 재래핑) |
| `_parseContents` | 2.40 | 7% | 정상 — 참조 공유 작동 (§5.2의 왜곡 정정 참조) |
| `_computeCharOffsets` | 1.95 | 6% | 필수 |
| 해시/금칙/기타 | ~1.5 | 4% | 해시는 참조 캐시로 0.4ms 미만 |

**낭비 메커니즘** (`paragraph-engine.ts` `_computeDecorations` 내부):

```ts
// 장식 on/off와 무관하게 항상 실행:
const charStartMm = this._charOffsetMmAt(part, i - stripStart, stripStart);
const charEndMm = charStartMm + this._charSwidthAt(part, i, inlineStyle);
```

- `charEndMm`는 트랙 활성화 판정에 필요하지만, **문단 전체에 underline/breakline이 하나도 없으면** 이 값들은 아무 flush에도 쓰이지 않음
- 매 글자마다 `getCharWidths` 호출 (LRU 캐시 있지만 여전히 비용)
- no-op 교체 실험으로 절감 상한 확정: **17.79ms/키 (54%)** — 32.70 → 14.92ms

**수정 방향**: 얼리-익시트 — 활성 장식 가능성 검사(런 스타일 + 문단 effective 스타일 스캔, O(runs)) 후 장식이 없으면 전체 스킵. 장식 없는 문단에서 모든 part의 `decorationRects = undefined`가 되는 것과 byte-identical하므로 계약 안전.
**검증 조건**: `verify-text-decoration.mjs` ALL PASS + `snapshot-layout.mjs` byte 동일 (장식 있는/없는 시나리오 모두) — §9 참조.

### 3.3 곡선: 초선형 (지수 아님, 2차로 수렴 중)

실경로 스케일 사다리 (`scripts/benchmark-thread-edit.mjs`, 2026-10-02):

| 스토리 | 프레임 | 재배치/키 | 키당 | 배증비 |
|---|---|---|---|---|
| 12.5k | 4 | 3.0 | 11.20ms | — |
| 25k | 7 | 5.0 | 15.26ms | ×1.36 |
| 50k | 12 | 9.1 | **32.70ms** | ×2.14 |

- 25k→50k가 선형(2×)을 넘는 가속 → 하류 재배치 프레임 수가 스토리에 비례해 늘어나는 구조적 2차 항
- "기하급수 체감"의 실체: 25k에서 이미 60fps 예산 근접/초과, 50k에서 키 하나당 2프레임 드랍
- 비-스레딩 기준선(`benchmark-typing.mjs`): 100자→2000자(20배)에 키당 0.11→0.35ms(3배) — LRU 글자폭 캐시 효과로 선형 이하. 스케일 문제는 스레딩 조합에서 발생

### 3.4 알고리즘 개선 여지 — 하류 증분 (최대 효과, 최고 리스크) — **구현 완료 (2026-10-02, 본 세션 ③)**

하류 프레임의 재래핑 결과는 대부분 **"이전 배치의 1자 시프트"** — 이론상 라인 경계 재계산만으로 유도 가능. 하지만:

- **계약 충돌 리스크**: story 단일 소스 계약 (`textContent` = story 전체, `contentFrom` 단일 소스 — `thread-engine.ts` step-1 주석 "tail 슬라이싱 주입과 contentFrom 스킵을 함께 쓰면 이중으로 건너뛴다")
- 검증 부담: `verify-threading.mjs` 104항목 + 지오메트리 행렬 81조합 + snapshot byte 동일
- **추정 효과**: 재배치 9.1프레임/키 → 1~2프레임/키 (편집 파문이 라인 경계를 넘는 프레임만) — 커널 비용을 언어로 줄이는 것보다 수학적으로 우위
- 선행 조건: §3.2 낭비 제거 후 브라우저 전체 재측정에서 여전히 예산 초과일 때만

**③ 구현 결과 (2026-10-02)** — 전제 실증 후 "시프트 보존" 형태로 구현:

1. **전제 실증 (프로브)**: 1/4 지점 1자 삽입 후 하류 9프레임 중 7개(77%)가 **배치 출력 byte-identical** (`contentFrom`만 +1 — 새 윈도우가 가리키는 텍스트가 이전 배치가 소비한 텍스트와 동일). 2개(#5, #6)만 파문 프레임(tail 재분할)으로 스트림 1자 슬라이드.
2. **구현 계약** — `ParagraphEngine.preserveThreadWindowShift(newFrom, shift)` (엔진):
   - 게이트 (O(1)): `_layoutCache` 존재 && 스레드 프레임 && `tail ≥ 0` && `tailClampFrom < 0` && shift≠0
   - 증명 (O(window), 조기 발산): 이전 배치의 가시 스트림(컬럼×라인×파트 content + endOfBlock `\n` — renderText plain 워크와 동일 규칙)을 새 story `[newFrom..]` 슬라이스와 앞에서부터 비교. 파문 프레임은 라인 첫 글자 근처에서 즉시 발산 → 실패 비용 O(라인)
   - 성공: `contentFrom`/`tail` bookkeeping 시프트 + dirty 청산(배치 반영 확정) + `_layoutCache.hash` 재계산(`tf:` 키만) + **clamp 소모(-1, 인스턴스·캐시 양쪽)** + 파생 메모 무효화. `columnContents`는 불변
3. **ThreadEngine fast path**: feed-forward 루프에서 `editPs < engine.contentFrom && shift≠0`면 preserve 시도 — 성공 시 `preservedFrameIds` 보고, 실패 시 기존 재배치 경로
4. **coordinator render 스킵**: `preservedFrameIds` 프레임은 DOM render/canvas repaint에서 제외 (§7.2가 증명한 flush 비용의 84%가 render+paint)

**정합성 증명**: A(fast path 강제 OFF) vs B(ON) 전 프레임 상태 20키 **byte-identical** (`contentFrom`/`tail`/`overflow`/`visibleChars`/`columnContents`/dirty 전부). 검증: verify-threading 115 / story-refresh 30 / engine-node 25 / chain-split 33 / multicolumn / threading-browser 51 / canvas-thread-editing / caret-parking 37 / thread-selection 22 — ALL PASS + snapshot byte-identical.

**실측 (③ 적용 후)**:

| 항목 | ② 후 | ③ 후 |
|---|---|---|
| 엔진 50k (Node) | 15.37ms/키 | **9.86ms/키** (누적 3.31×, 60fps 예산의 59%) |
| preserved/키 (브라우저 10키 계측) | 0 | **5.8프레임/키** (laid 4.6) |
| 9c relayoutThreads | 15.4~21ms | **7.5ms** |
| 9c preserved | 0 | **7프레임** |
| 9b rAF 델타 p50 | 133ms | **83~100ms** (~30%↓) |
| DOM render (10키) | 64회 | **45회** |

**추가 발견 — 기존 잠복 결함 (main에 이미 존재, ③와 무관)**: 50k 12프레임 체인에서 33~34키째 연속 타이핑 시 `_plainOffsetToContentsPos`가 블록 경계 contentFrom(27,334)에서 `charIdx=-1` 반환 → `_layoutColumnsPass`의 `content[charIdx]` undefined → `codePointAt` 크래시. **근본 원인: 경계 교정 clamp(`tailClampFrom`)가 일회성 배치 상한인데 소모되지 않고 인스턴스·캐시에 잔재** — 소진 경로에서 stale 절대 오프셋 상한이 적용돼 0자 배치·story 유실(프레임 #6 visible=0, 하류 4,558자 소실)로 이어진다. **수정**: `_layoutTextIntoColumns` 배치 완료 시 clamp 소모(인스턴스·캐시 -1). fast path OFF에서도 재현(키 33) → 기존 결함 확정. 60키 연속 ON/OFF 모두 성공 + placed 문자수 동일로 무결성 확인.

---

## 4. WASM(Rust) 전환 판단

**결론: 이득은 있으나 순서가 중요하다 — 지금 바로 가면 54%가 낭비인 코드를 Rust로 빠르게 계산하게 된다.**

### 4.1 이득 구간 계산

```
현재(실경로)                     32.7ms/키   — 60fps 예산 2.0× 초과
① JS 낭비 제거(장식 얼리-익시트)  → ~14.9ms  — 2.2× 개선, 위험 낮음 (JS 수 시간)
② WASM 커널 이식(추가 이득)       → ~10-13ms  — 추가 1.3-1.6×, 비용 최대
③ 하류 증분(알고리즘)             → 재배치 프레임 수 자체 축소 — 언어로 대체 불가
```

### 4.2 WASM의 이득과 경계 비용

**이득의 성격**: 핫 커널(`_layoutColumnsPass` + charOffsets)은 순수 산술이 아니라 캐시 조회 + 객체 할당(파트/라인/charOffsets 배열) → Rust 이식 시 **GC 압력 제거**가 주 수혜. 실측 성격상 2~4× 커널 개선은 현실적.

**경계 비용 (이득을 먹는 항목)**:

1. **출력 역직렬화** — 엔진 출력(`columnContents`)은 JS 객체 계약 (snapshot byte-identical, canvas drawList, printPostData 소비). 키당 9~12프레임의 결과를 WASM 선형 메모리 → JS 객체로 역직렬화가 매 키스트로크 발생
2. **입력 직렬화** — 50k story + 런 스타일 + 오버레이 rect + contentFrom/clamp 매 키 전달
3. **폰트 메트릭** — opentype.js glyph 폭을 Rust가 쓰려면 폰트당 메트릭 테이블 사전 복사 (별도 구현)
4. **이식 범위** — 핫 루프가 걸침표·워드랩·금칙·per-line 높이·clamp까지 전부 → 사실상 ParagraphEngine 대부분(5,900줄) 이식 + 검증 체계 전면 재실행 + 영구 이중 유지보수

### 4.3 WASM이 정말 이득이 되는 조건

- (a) ① 낭비 제거 + 브라우저 전체 실측 후에도 예산 초과
- (b) 스토리 100k+ 수준의 추가 헤드룸 요구
- (c) 출력 역직렬화를 피하기 위해 렌더 경로(drawList 소비)까지 포함한 이식을 감수할 때

### 4.4 권고 순서 (다음 세션 실행 순서)

1. **① 장식 패스 얼리-익시트** (JS, 즉시, ~2.2×) — §3.2
2. **② `benchmark-browser.mjs` 브라우저 전체 재측정** — 엔진 측정엔 canvas paint(12프레임 repaint) + drawList 빌드 비용이 없어서 최종 판단 데이터가 아님
3. ③ 여전히 초과면 하류 증분 설계 검토 (§3.4)
4. ④ 그 후에도 헤드룸 필요하면 WASM 커널 이식 타당

---

## 5. 측정 방법론과 함정 (재측정 시 필독)

### 5.1 벤치마크 스크립트

- `scripts/benchmark-thread-edit.mjs` — 이 조사의 전용 벤치마크. 스케일 사다리(12.5k/25k/50k) + 장식 no-op 실험(B 시나리오) 내장. 실행: `npx tsx scripts/benchmark-thread-edit.mjs`
- 프레임 용량 캘리브레이션 상수 `FRAME_CAP = 4558`은 문서 지오메트리 의존 — 컬럼 수/박스 높이/fontSize 변경 시 재실측 필요

### 5.2 ⚠️ 가장 중요한 함정 — textContent 주입 형태

**실제 편집 파이프라인은 배열을 주입한다** (`text-edit-controller.ts` → `plainToInline` → `run-map.ts` — 빈 런맵이면 `[text]` 반환):

- **배열 주입** → R-T1 digest WeakMap(`paragraph-hash.ts`) + R-T3 파싱 공유 WeakMap이 작동 → 체인 전체에서 파싱 O(N) 1회
- **문자열 주입** → WeakMap 키가 될 수 없어 참조 공유 전부 미작동 → 프레임마다 O(story) 재파싱

이 세션 초반의 문자열 주입 측정에서 `_parseContents`가 36%로 과대측정된 사례가 있었다. 재측정 시 반드시 `editFrame.textContent = [nextPlain]` 형태로 주입할 것.

### 5.3 타이핑 전파 시뮬레이션 경로 (실경로 미러)

```js
const nextPlain = curPlain.slice(0, caret) + '가' + curPlain.slice(caret);
editFrame.textContent = [nextPlain];          // plainToInline(nextPlain, []) === [nextPlain]
editFrame._dirty = true;
editFrame.caretHint = caret + 1;              // 절대 오프셋 (스레드 프레임은 story 절대 공간)
const results = docEngine.relayoutThreads(new Set([`para-${editFrameIdx}`]));  // DocumentElement._flushThreadRelayout과 동일 경로 (verify-threading.mjs [8c] 계약)
```

### 5.4 기타 측정 원칙 (`scripts/README.md`에서 적용한 것)

- 계측은 엔진만 (Node, DOM-free) — DOM/canvas 비용은 별도 (`benchmark-browser.mjs` 시나리오 1/7)
- 편집 프레임 선택: `contentFrom <= floor(story.length/4)` 조건으로 1/4 지점 소유 프레임 탐색

---

## 6. 코드 근거 인덱스 (수정 시 재확인 필요)

| 위치 | 내용 | 이 조사에서의 역할 |
|---|---|---|
| `src/engine/paragraph-engine.ts` `_layoutTextIntoColumns` | 3단 계층: `_layoutCache` 해시 히트 → `_prefixCache` 히트 → 전체 재래핑 | 타이핑 증분 구조 증명 |
| `:1610-1623` (prefix 캐시 게이트) | `caretHint > 0` + `verticalAlign ≠ center/bottom` 조건 | 캐시 미스 조건 식별 (center/bottom이면 매 키 전체 재래핑) |
| `:2181-2233` (`_computeDecorations`) | 장식 on/off 무관 `charStartMm/charEndMm` 항상 계산 | **54% 낭비의 원천** — 수정 대상 |
| `:1513-1569` (`_parseContents`) | R-T3 참조 공유 (배열만), 문자열은 공유 불가 | §5.2 함정의 실체 |
| `:3194-3211` (`_textContentDigest`) | R-T1 참조 단위 digest 캐시 (문자열은 미작동) | 해시 비용이 미미한 이유 (배열 경로) |
| `:3219-3274` (`_computeLayoutInputHash`) | `tf:`(contentFrom)/`tc:`(clamp) 키 | 스레드 프레임의 contentFrom 시프트 → 해시 미스 → 재래핑의 구조적 원인 |
| `:1899-1922` (`updateThreadContext`) | contentFrom 변경 시 `_layoutCache`/`_prefixCache` 무효화 | 하류 프레임 캐시가 매 키 무효화되는 지점 |
| `:1961-` (`_buildPrefixCache`) | caret 절대→로컬 환산 (`caretLocal = caretOffset - contentFrom`) | 스레드 프레임 prefix 캐시 정합 |
| `src/engine/thread-engine.ts` `_layoutOneThread` | step-1 참조 신선화 → 변경 감지 스킵 → feed-forward 배치 | 하류 재배치 경로 전체 |
| `:442-459` (범위-증명 스킵) | `_isFrameClean` — 편집점 "앞" 프레임만 구제 | 1/4 편집이 하류 75%를 못 구제하는 이유 |
| `:473-503` (프레임 경계 금칙 교정) | `_boundaryCorrection` — 최대 2회 prev 재배치 | 하류 배치의 추가 비용 요소 |
| `src/engine/document-engine.ts` `relayoutThreads` / `_writebackThreadStory` | writeback + `_firstDiffOffset`(O(N))으로 editPs 산출 | 편집 전파 단일 경로. 하류 증분 설계 시 참조 |
| `src/engine/paragraph-hash.ts:22,29,36` | WeakMap 3종 (digest/plain/parsed 공유) | §5.2 함정의 실체 |
| `src/edit/run-map.ts` `plainToInline` | 빈 런맵 `[text]` 반환 | §5.2의 실경로 근거 |

---

## 7. 대기/미해결 항목

### 7.1 장식 패스 얼리-익시트 구현 — **완료 (2026-10-02, 본 세션)**

이 조사의 마지막 질문 "①부터 진행할까요?"에 대한 답을 받지 못한 채 조사 세션이 종료됐다가, 문서 첨부로 다음 세션이 구현을 이어받아 완료했다.

**구현 내용** (`src/engine/paragraph-engine.ts`):

- `_decorationActive()`: O(runs) 활성 검사 — 문단 effective `underline`/`breakline` 플래그 + `this._contents` 런 스캔(파싱된 런). 활성 판정 근거: 글자 판정식이 `inlineStyle?.underline ?? eff.underline`이므로 "활성 존재 ⟺ eff true 또는 true 명시 런 존재"가 논리적으로 동치다.
- `_clearAllDecorationRects()`: O(parts) 클리어 워크. **필수 이유**: `_applyPrefixCache`/`_refreshInlineStylesOnly` 경로는 이전 배치의 파트 객체를 재사용하므로, 얼리-익시트가 `undefined`만 반환하고 클리어를 생략하면 장식이 꺼진 상태에서 재매핑/증분 배치 시 stale rect가 잔류한다.
- `_computeDecorations()` 진입부에 얼리-익시트. 세 호출부(전체 재래핑 L1656, `_applyPrefixCache` L1743→2052 부근, `_refreshInlineStylesOnly`) 모두 `_parseContents()`를 선행하므로 `_contents`는 항상 최신 — 검사 시점 계약 성립.

**검증 결과 (전 항목 PASS)**:

```bash
npx tsx scripts/verify-text-decoration.mjs   # 60항목 ALL PASS (문서 기재 55 → 슈트 확장됨)
npx tsx scripts/snapshot-layout.mjs          # byte-identical ✓ (before/after diff 없음)
npx tsx scripts/verify-threading.mjs         # 115항목 ALL PASS
npx tsx scripts/verify-story-reference-refresh.mjs  # 30항목 ALL PASS
npx tsx scripts/verify-engine-node.mjs       # 25항목 ALL PASS
npx tsx scripts/verify-multicolumn.mjs       # ALL PASS
npx tsc --noEmit -p tsconfig.json            # 0 에러
npm run build                                # 성공
```

**실측 결과 (① 적용 후, `benchmark-thread-edit.mjs` 2026-10-02)**:

| 항목 | 이전(§8.3 A) | 이후 | 개선 |
|---|---|---|---|
| 50k 키당 (relayoutThreads) | 32.70ms | **15.37ms** (재실행 14.55~15.55ms 범위) | **2.13×** |
| `_computeDecorations`/키 | 17.14ms | **0.13ms** | 사실상 소거 |
| B no-op 시나리오 대비 A | B가 17.79ms 절감 상한이었음 | A ≈ B (동등) | **상한 전부 회수** — 얼리-익시트가 no-op 교체와 동등함을 실증 |

50k는 **60fps 예산(16.7ms) 진입**. 스케일 사다리(이후): 12.5k ≈ 6.3ms, 25k ≈ 6.3ms, 50k ≈ 15.4ms — 초선형(2차) 곡선 자체는 유지(하류 재배치 프레임 수가 스토리 비례). 비-스레딩 기준선(`benchmark-typing.mjs`) 변화 없음.

**주의 — 벤치마크 해석**: B 시나리오(no-op 교체)의 "절감 상한" 측정은 이제 목적을 다했다 — A에 얼리-익시트가 있으므로 A≈B가 정상이고, B가 A보다 크게 나오면(노이즈) 개선 후퇴가 아니다. 향후 재측정 시 B 해석은 "얼리-익시트 작동 확인" 용도로만 사용할 것.

### 7.2 브라우저 전체 재측정 (① 완료 후) — **완료 (2026-10-02, 본 세션)**

`benchmark-browser.mjs`에 **시나리오 9 (사용자 시나리오 브라우저 재현)** 를 추가해 측정했다 — 기존 시나리오 1~8은 2000자 비-스레딩 문단이라 사용자 최악 조건(50k 스레딩 × canvas × 1/4 지점)을 커버하지 못했다. `examples/bench.html`에 `window.bench.thread` 네임스페이스 추가(엔진 벤치마크와 동일 지오메트리: 257×370mm, 6컬럼, FRAME_CAP 4558, 12프레임 체인, 실경로 textarea 파이프라인).

**측정 결과 (시나리오 9, 2026-10-02)**:

| 항목 | 수치 | 판정 |
|---|---|---|
| 9a. 입력 동기 (textarea → model) | p95 2.7ms | ✓ — 입력 경로 가볍다 |
| 9b. rAF 프레임 델타 | **p50 133ms / p95 267ms** | ✗ 프레임 드랍 — 사용자 체감의 실체 |
| 9c. flush 1회 분해 — 엔진 `relayoutThreads` | **15.4ms** | Node 벤치마크(15.4ms)와 동일 — ① 개선 유지 |
| 9d. flush 1회 — 하류 10프레임 `render()` 합 | **41.3ms** | 프레임당 ~4ms |
| 9d. flush 1회 — canvas `paint()` 합 | **37.6ms** | 프레임당 ~4ms (drawList 빌드 포함) |
| **flush 총 워크로드** | **~94ms/키** | 60fps 예산 5.6× |

**핵심 발견 — 병목은 엔진이 아니라 페인트 파이프라인이다**:

```
flush 1키 = 엔진 relayout 15.4ms (16%) + 프레임 render 41.3ms (44%) + canvas paint 37.6ms (40%)
```

- 엔진 커널(① 적용)은 예산 이내 — **브라우저 전체 수치는 엔진의 6배**
- 지배 비용: 하류 10프레임 전체 재배치 → 전 프레임 `render()`(drawList 재구성) → 전 프레임 canvas repaint. 엔진 최적화만으로는 60fps 도달 불가
- §3.4 하류 증분(재배치 프레임 수 9.1 → 1~2개)이 render+paint를 **선형으로** 줄인다 — 엔진 개선과 페인트 개선 양쪽에 동시에 유효한 유일한 레버
- 프레임 render 4ms의 내역(엔진 drawList 캐시 → canvas paint)은 `ParagraphDrawList`/`_drawListCache` 경로의 별도 최적화 여지

**측정 방법론 교훈 (재측정 시 필독)**:

- rAF 기반 커밋(`_debouncedRender`) 플러시는 **래핑 설치 직후의 rAF에 이전 키 flush가 유입**된다 — 프로토타입 계측 전에 rAF 3회 정착 없이 계측하면 `relayoutThreads`가 이중 카운트된다 (본 세션의 오탐: "relayout 2회"로 보였으나 textContent setter 스택 추적으로 warmup 잔여 flush임을 증명)
- `typeInThread`의 `await raf()×2` 정착은 키→커밋(rAF)→flush(microtask)→render 체인을 프레임 경계에 분산시킨다 — 9b의 p50 133ms은 "키당 flush 1회" 워크로드(94ms) + rAF 스케줄 지연의 합이다

**다음 단계 우선순위 재정렬 (§4.4 권고 순서 갱신)**:

1. ~~① 장식 패스 얼리-익시트~~ — 완료
2. ~~② 브라우저 전체 재측정~~ — 완료: 병목이 paint 파이프라인임을 확정
3. **③ 하류 증분 설계 검토 (§3.4)** — 이제 근거 강화: 엔진 15.4ms뿐 아니라 render 41.3 + paint 37.6ms도 함께 줄어든다 (재배치 프레임 수의 선형 함수)
4. ④ canvas paint 최적화 (drawList 재구성 비용) — 별도 과제 후보
5. ⑤ WASM 커널 이식 — 엔진 비중이 16%로 축소되어 우선순위 대폭 하향

### 7.3 하류 증분 설계 (② 결과 예산 초과 시) — **완료 (③, 2026-10-02)**

§3.4 구현 결과 참조. 시프트 보존(`preserveThreadWindowShift`) + coordinator render 스킵으로 엔진 9.86ms/키, 브라우저 p50 83~100ms. 잠복 clamp 소모 결함 수정 포함.

### 7.4 WASM 커널 이식 — **④ 조사 후 우선순위 계속 하향**

§4 참조. **③④ 완료 후 갱신**: 엔진 relayout 7.5ms/키(브라우저 실측)로 축소돼 WASM 이식의 실측 상한이 더 낮아졌다. 60fps 잔여 갭은 paint 파이프라인이 지배하나 ④ 조사에서 배치 fill 가설이 **실측 반증**되어(§8.0-④) 마땅한 다음 레버가 없다 — p50 83ms대에서 사용자 체감 개선의 여지는 사용자 시나리오 자체(50k 단일 체인 편집 빈도)에 달렸다. 소스 은닉 목적(§7.5)과는 별개다.

### 7.4-④ canvas paint 최적화 — **조사 완료 (2026-10-02, 가설 반증)**

§7.2가 지목한 paint 비중(40%)에 대한 레버 탐색. 결과:

1. **④-1 drawList 캐시 보존 (채택)** — `preserveThreadWindowShift`가 기존에 `_drawListCache = null`로 날렸다. drawList는 배치 출력(`columnContents`)의 순수 함수인데 시프트 보존이 배치 출력을 불변으로 유지하므로 **캐시가 그대로 유효**하다 (게터의 hash 재계산이 stale 히트를 구조적으로 차단). preserved 프레임이 이후 파문 도달로 render될 때 4,000자 drawList 재빌드를 방지한다. 효과는 미미(빌드 미스 33→32/10키 — 미스 대부분이 재배치 프레임의 필수 빌드)지만 근거가 수학적으로 정확한 정합 변경이므로 유지.
2. **④-2 배치 fill (가설, 실측 반증 후 원복)** — 동일 스타일·베이스라인 연속 글자를 `Path2D.addPath(path, DOMMatrix)`로 누적해 fill 1회(글자당 4,000회 → 배치 수십 회)로 줄이는 가설. 구현·타입 클린·캔버스 검증망 전부 통과(drawlist 31/parity 31/remount/canvas-thread-editing + 잉크 픽셀 12프레임 정상). 그러나 **성능 실측: paint 회당 3.88→13.13ms (3.4× 악화)** — `addPath`의 matrix 변환 path 복사(글자당 O(정점수))와 거대 누적 Path2D의 Skia fill 비용이 개별 fill 절감을 초과한다. **원복. 반증 데이터는 재시도 금지 근거로 보존** — 이 함정(브라우저 canvas API의 batching 직관이 Skia 구현에서 역효과)을 다음 세션이 반복하지 말 것.
3. **잔여 paint의 정체** — ③ 이후 flush의 paint는 **실제 재배치된(laid) 프레임만**이다 (preserved는 ③에서 render 스킵). 4.5 paint/키 × 4ms = 18ms/키는 진짜로 바뀐 프레임의 필수 repaint다. fill 자체 가속 외에 마땅한 레버가 없고, fill 가속 가설은 반증됐다 — **④ 종결**.

### 7.5 기존 WASM 계획과의 관계

`.omo/plans/wasm-engine-migration.md` (XL 계획, 실행 대기중):

- **목적이 다름**: 그 계획은 **소스 은닉**(난독화 대체)이 목적, 성능은 "개선 안 함, +10% 예산 내" — 이 문서의 성능 결론과 충돌하지 않음
- **이 조사가 그 계획에 주는 입력**: ① 장식 낭비 제거는 WASM 이식 전에 완료되어야 이식 코드량/검증 부담이 줄고, JS 백엔드(기본값)의 성능에도 유효
- ①이 먼저 landing되면 그 계획의 Wave 3 (Paragraph core port) 이식 대상 코드가 달라짐 — 계획 재검토 시 이 문서 참조

### 7.6 사용자 체감 원본 수치 — 미확보

사용자가 실제 앱에서 겪는 지연 수치(ms)를 받으면 벤치마크와의 상관 검증 가능 — 필요시 요청할 것.

---

## 8. 세션 실측 원본 데이터

> §8.2/§8.3은 **① 적용 전 기준값**으로 보존한다(개선 전후 비교 근거). §8.0에 ①②③ 적용 후 수치가 있다.

### 8.0-③ 하류 증분 적용 후 (2026-10-02, ③ 구현 세션)

| 항목 | 측정 | 값 |
|---|---|---|
| 엔진 50k (Node, K=20) | 키당 | **9.86ms** (재실행 9.99, 편차 ~1%) |
| 엔진 사다리 | 12.5k / 25k / 50k | 6.33 / 4.44 / **9.86ms** |
| preserved/키 (브라우저 10키) | relayout 결과 | **5.8프레임** (laid 4.6 — 파문+소진 프레임) |
| 9c 분해 | relayoutThreads | 7.5ms / preserved 7프레임 |
| 9b rAF 델타 | p50 | 83~100ms (② 후 133ms 대비 ~30%↓) |
| DOM render 10키 | coordinator 스킵 실측 | 45회 (② 후 64회) |
| 정합성 A/B | 전 프레임 상태 20키 | **byte-identical** |

### 8.0-⑦ 다음 병목 — flush 스레드 체인 파이프라인의 남은 비용 (2026-10-03)

⑥ 이후 남은 계층의 정밀 소거 (CDP Tracing + 단일 변수 격리 + 픽셀·지문 실측).

**기준선 (50k 12프레임 체인, 편집 프레임 #2, CDP 실사용자 키)**:
- rAF 델타 p50=100.3ms, p95=138.3, max=286.7
- typeInThread(벤치 API) p50=183~195 — **측정 경계에 rAF 대기 포함**(프레임 대기 ~100ms는 체감 아님 — 교훈 11)
- flushThreadRelayout 실측 **24.2ms/키** — 소거 후 세부로 분해

**trace 분해 (1 키 이벤트별 카테고리 집계, trace 4,379 이벤트)**:
| 항목 | 값 |
|---|---|
| AnimationFrame | p50=24.7, max=334ms |
| Script::Execute | p50=50.1, max=84.4 (14 프레임 — 대형 스크립트 프레임) |
| StyleAndLayout | p50=0.3, max=8.8 |
| Layout(dirty 531~540) | 7.4~7.9ms × 49 — **flush/renderSet 경로** |
| confirmThreadChain(FunctionCall) | 21~61ms × 11/12키 — **noop 소거로 무죄** (±3%) |
| _shiftFollowingSpans | noop 소거 무죄 |
| GC (Scavenger) | 매 키 10~15ms — **잔여 지배부 중 하나** |

**flush 24ms의 내부 (단독 실측)**:
- relayoutThreads (엔진) **7.5ms** — 재래핑 필수 (preserve 21/27 — 라인 경계 파문)
- syncThreadFramesToDom **0~0.1ms** — 무죄
- renderSet render **~16ms** — 2~3 프레임 × 5~8ms — 재래핑 필수 프레임의 paint+postRender

**정체의 최종 귀속**:
- 키당 paint (4,5k자 fill) 3.6~5.9ms × 4~5 프레임 — **불변 프레임도 재-fill** — L1 레버
- postRender 6-7.7ms × 2~3/키 — 지배부 `_updateCursorPosition`(실측: rebuild=0/taSync=0.2/cursorPos=6.5) — **클린 상태 단독 0.2ms** → thrashing(쓰기 후 rect 읽기) 상태에서만 발화
- getCharRect 단독 **8~36us** — 무죄 (예상과 반대 — 스트림 순회 아님)

**L1 채택 — paint 스킵 게이트 (`canvas.element.ts paint()`)**:
- `_lastPaintKey`(backingW×backingH@DPR) + `_lastDrawList` 참조 동등이면 clear+fill 전체 생략
- 안전 근거: drawList는 배치 출력의 순수 함수 — 참조 동등 = 비트맵 재현 동일. 폰트/색상은 runStyleRef 페인트 시점 해석(§3.2)이라 stale 해시 히트가 페인트를 오염시키지 않는다. a11y는 값 비교 게이트가 별도 소유
- **효과 (실측)**: flush 24.2 → **13.8ms/키 (-42%)** — preserve 성공(배치 불변) 프레임의 fill 스킵 (3.8→0.1ms)
- 캔버스 정합 (alpha 채널 실측): 변화한 프레임만 페인트 — 뷰포트 밖 포함 전 프레임의 alpha 해시가 변화 프레임에서만 변화 (측정 함정: **fillStyle 검정이면 R 채널이 0 — alpha 채널로 검증**)

**L1-a (clamp 유지/시프트 동조) — 구현 후 실측 반증, 원복**:
- 가설: clamp 소모가 교정의 재판정을 강제해(라인 경계 부호 상주) 배치 입력이 왕복 — preserve에서 clamp를 +shift 동조해 유지하면 왕복 소멸
- 실측: flush **18→33ms 악화** — preserve 실패 21→**35** (clamp 유지 판정이 불변 프레임의 preserve를 실패시켜 재래핑 증가 — failIds a-5/7/8/9로 확산)
- 교정 flapping 자체(a-5 chars 3419↔3421 왕복)는 실측됐으나 clamp 유지가 해법이 아님 — clamp는 라인 경계 파문 지배 상황에서 매 키 새 판정 대상
- **원복 완료** — threading(115)/chain-split(33)/story-refresh(30)/snapshot byte-identical 전부 원복 검증 PASS

**⑦ 잔여 병목 처리 (2026-10-03, 레버 1~3 완료)**:

1. **postRender thrashing (레버 1) — 잘못된 병목, 종결**: 단일 쓰기→rect 읽기 교차가 모두 0~0.4ms, `_updateCursorPosition` 클린 단독 0.2ms. 6.5ms는 **flush 누적 쓰기의 커밋 내 정상 레이아웃 소진**이지 강제 리플로우가 아니다 — 실측 확정: input 직후 rect 읽기 6.7ms → rAF 커밋 후 0.2ms — dirty가 rAF 커밋(정상 레이아웃 시점)에서 소진. 배칭으로 제거 불가. ⑦-잔여 1의 "postRender thrashing" 서술은 오판 — 정정.
   - 파생 실험 L1-A (setRangeText 국소 치환): ta.value 대입 → setRangeText diff 갱신 완화 9% (6.7→6.2ms) — Blink의 diff 갱신도 트리 dirty — 근본 차단 아님 — **원복**.
2. **drawList diff (레버 2) — 평가 후 보류**: 불변 프레임은 drawList 캐시가 이미 유지(preserve 성공 — 객체 생성 없음). 매 키 4.5k 객체는 재래핑(파문) 프레임의 필수 재구성 — 부분 갱신은 라인 단위 diff가 필요 — 절감 ~50% / 복잡도 높음 / 다음 세션 후보.
3. **뷰포트 밖 paint 생략 (레버 3) — **채택·구현 완료 (제품 결정 승인)**:
   - `paint()` 시작에서 canvas rect ↔ viewport 교차 판정 — 밖이면 fill 생략 (a11y는 갱신 유지 — 접근성·히트테스트 정합) — `_lastPaintKey`에 `offscreen:` 접두 기록으로 **재노출 시 스킵 게이트 통과** 보장 (밖→안 전환 시 참조/키가 불변이어도 상태 전환이 게이트를 통과)
   - 별도 IntersectionObserver 불필요 — paint 호출마다 rect 읽기로 재판정
   - **효과 (실측, 편집 프레임 화면 중앙)**: rAF 델타 **p50 100.3 → 33.3ms (3.0×), max 286.7 → 49.9ms (5.7×)** — 60fps(16.7ms)까지의 잔여 = GC+re-wrap 프레임의 필수 fill
   - 검증: canvas-parity(31)/visual-render(7)/threading(115)/chain-split(33)/story-refresh(30)/virtualization(54)/caret-parking(37)/pending-style(31)/interaction-parity(21)/image-edit-mode(64)/engine-node(25)/dom-diff/multicolumn/ime/threading-browser/remount/thread-selection/canvas-thread-editing/overflow-clamp(24)/click-focus — **ALL PASS**, snapshot byte-identical, tsc, build

**⑦ 최종 성능 테이블 (50k 12프레임 체인, 편집 프레임 화면 중앙)**:
| 단계 | rAF p50 | rAF max |
|---|---|---|
| ⑤ 후 (textarea 병목) | 133ms | 367ms |
| ⑥ 후 (window 뷰) | 83ms | 83ms* |
| ⑦ 전 (CDP 실사용측정) | 100.3ms | 286.7ms |
| **⑦ 후 (L1+레버3)** | **33.3ms** | **49.9ms** |

*⑥ 후 기록의 83ms는 측정 방식(p50 기록 조건) 차이 — ⑦ 측정이 동일 방법론의 직접 비교 대상이다.

**누적 (① 착수 시점 32.7ms/키 엔진 + 브라우저 133ms 대비)**: 브라우저 rAF p50 **133 → 33.3ms (4.0×)**

### 8.0-⑧ 레버 2 채택 — drawList 라인 단위 명령 재사용 (2026-10-03)

⑦의 보류 후보(레버 2)를 착수. **사전 실측이 효과를 먼저 증명**했다 (측정 원칙 준수):

**라인 불변율 실측 (50k 체인 10키 타이핑, 전 프레임 라인 비교)**:
- 비교 라인-인스턴스 총계 53,490 중 **53,052 (99.2%) 내용 불변** — 재래핑(라인 파문)
  프레임도 라인 대다수가 이전 배치와 동일 — 라인 단위 재사용의 효과 근거.

**구현 (`paragraph-canvas.ts`)**:
- `ParagraphDrawList.lineSpans: LineSpan[]` 신설 — 라인 1개의 chars/decos 배열
  경계 + colIdx/lineIdx/lineTopMm/lineData(live 참조).
- `lineEquals(prev, next, prevTop, nextTop)` — GC-free 값 비교 (parts/content/
  charOffsets/inlineStyles/hangs/decorationRects 요소별 — 참조 비교는 재래핑이
  항상 새 배열을 만들어 무효. 런 객체는 참조 동등 우선 + 필드 비교 폴백).
- `buildParagraphDrawList(engine, previous?)` — 동일 (colIdx, lineIdx) 스팬이
  lineEquals를 통과하면 이전 명령 객체를 **그대로 push (참조 공유 — 할당 0)** —
  변화 라인만 재구성. 라인 좌표(lineTop)가 명령에 bake되므로 lineTop 비교가
  라인 이동 감지를 소유.
- 엔진 `drawList` getter가 해시 미스 시 `previous = 이전 캐시`를 전달 (2단 캐시).

**A/B 실측 (50k 체인 8키, CDP trace 작업량)**:
| 항목 | 기준선 | 적용 후 | 절감 |
|---|---|---|---|
| confirmThreadChain | 65.1ms | 55.5ms | -15.1% |
| commitPendingInput (flush 전체) | 46.7ms | 34.1ms | -27.0% |
| 메인스레드 GC | 24.5ms | 21.8ms | -11.0% |
| **작업 총량** | **136.3ms** | **111.4ms** | **-18.3%** |

- 라인 재사용율 실측: 재구성된 28프레임의 9,416 라인 중 **62.8% 공유** — 예상
  99.2%보다 낮은 원인은 파문으로 라인 수/컬럼 분배가 변한 라인의 (colIdx, lineIdx)
  경계 어긋남 — **정상 미스**(실제 이동 라인은 재구성이 옳다 — 무손실).
- 측정 델타(rAF p50)는 교훈 11의 rAF 대기 혼입으로 판정 기준에서 제외 —
  **trace 작업 총량**이 판정 기준.

**정확성 방어**:
- deco(decorationRects) 비교 포함 — 장식선 변화 시 stale deco 공유 방지 (요소 비교).
- 명령의 `runStyle.paragraph` 래퍼는 재사용 명령에서 이전 빌드의 것 — 내부가
  engine의 동일 textStyle/inheritStyle 참조라 페인트 시점 해석(§3.2)값 무해.
- 검증: 전 verify 19종 ALL PASS / 스냅샷 byte-identical / tsc / build.


**⑧-a 정정 — lineSpans 경계의 이전 인덱스 재기록 결함 (2026-10-03, 사용자 보고)**:

"Shift+Tab(우측밀기 탭) 삽입 후 타이핑 중 글자 단위 겹침" — 재현·근원 확정 (bench 50k
6컬럼 문단, 탭 삽입 + 타이핑):
- **근원**: 라인 재사용 경로가 `lineSpans.push({start: prevSpan.start, end: prevSpan
  .end, ...})`로 **이전 chars 배열의 인덱스를 새 배열의 스팬에 재기록**했다 — 재구성
  라인 수 차이로 이후 스팬의 [start, end)가 새 chars 배열 인덱스와 어긋나, paint의
  slice가 **다른 라인의 명령을 그려** 라인 명령 ↔ 라인 데이터 어긋남(실측: 라인 438 중
  **193 개** 어긋남 — "다.응" 뒤 글자가 좌측으로 역전 — 글자 겹침).
- **수정**: 스팬 경계를 **새 chars/decos 배열의 인덱스**(재사용 push 전/후
  `chars.length`)로 기록 — 어긋남 **193 → 0**.
- **배울 점**: 재사용(구간 공유)을 이어받는 캐시는 **인덱스 기반 경계를 재구성
  배열 기준으로 갱신**해야 한다 — 이전 배열 인덱스의 습관적 재기록은 구간 어긋남의
  직접 경로 (객체 공유 자체는 정합 — push 순서가 배열 인덱스를 소유).

**⑧-a.5 → ⑨ 캐시 키 누수의 실체 — 문단 기본 fontFamily (2026-10-03)**:

"Shift+Tab 후 글자 겹침" 추적 중 발견한 **캐시 키 누수의 교과서 사례**:
- `_computeLayoutInputHash`/`_computePrefixHash` 양쪽에서 **문단 기본 fontFamily가 누락** —
  per-run fontFamily는 digest의 `s:` 키에 있으나, 문단 기본(textStyle.fontFamily)은
  `_charWidthMm`의 폰트 소스(inlineStyle 미지정 → 빈 문자열 폴백 → FontLoader 기본)를
  **갈라놓는 값인데 해시에 없었다**.
- 실측(벤치 문서): `textStyle.fontFamily = 'Serif'` 교체 → **wraps 0** (재래핑 없음 —
  라인 32 유지) — 폰트별 글자 폭 차이가 무시된 stale 배치. (대조) fontSize 5 → wraps 1 +
  라인 32→41 정합 재래핑; fontWeight(무영향 필드) → wraps 0 정상 히트.
- 수정: 양쪽 해시에 `ffn:` 키 추가 — 재래핑 1회로 정착. 스냅샷 byte-identical.
- **일반화**: 폭 영향 필드(fontFamily/fontSize/letterSpacing/widthRatio/spaceRatio/wordWrap)는
  해시 키의 필수 멤버다 — 이 체크리스트를 docs/PERFORMANCE.md §2.11로 문서화 (새 캐시 추가
  시 반드시 통과할 체크리스트 + 전 캐시 키 구성 전수 대조표 + 누수 사례 기록).
**⑧ 이후 상한**: flush 작업량의 나머지는 (a) 변화 라인의 필수 재구성 (b) relayout
엔진 배치 7.5ms (feed-forward 파문의 필연) — drawList diff로 더 줄이려면 라인
인덱스가 아닌 **라인 내용 기반 매칭**(경계 어긋난 이동 라인도 재사용)이 필요 —
효과 대비 복잡도 급증 — 현물 이상은 보류.

### 8.0-⑥ 후속 결함 — 라인 끝 조합 커서 역주행 (2026-10-02, 사용자 보고 검증 세션)

사용자 보고: `/examples/virtualization.html`에서 "기존 문자열이 존재하는 곳에 삽입하면 원래 텍스트와 새 텍스트가 뒤섞임".

**소거 실측 과정** (교훈 9의 재적용 — 단일 변수 격리):
- CDP `Input.imeSetComposition`으로 실제 IME 조합 파이프라인 재현 — 라인 중간 삽입 28키: **이상 0건** (model/커서/textarea 매 키 정합).
- 라인 끝 커버리지 끝에서 조합 28키: **재현** — 초성 키는 placement 정상, 조합이 프레임 visible 커버리지 끝(`contentFrom + visibleChars`)을 넘으면 offset이 엔진 미배치 영역을 가리켜 placement null → 조합 시작 위치 폴백이 커서를 **역주행·고정**(실측 642.5px → 504.1px).
- execCommand f2→f3 커서 이관, 경계 클릭(dy=-0.5~+300 전수): 전부 **설계 동작/정상** — 소거 과정에서 "결함"으로 잡았던 2건은 비결함.

**수정** (결함 A): `_applyCursorFallbackPlacement`의 조합 중 분기 2단계화 — 조합이 시작 위치보다 성장했으면(`offset > _compositionStartOffset`) 마지막 visible 글자의 atEndOfChar 주차로 폴백(라인 끝 주차), 아니면 기존 조합 시작 위치. 엔진 `getCursorPlacement`의 커버리지 밖 null 시맨틱은 유지 — 미배치 텍스트 위치는 엔진 지식 밖이고 폴백은 컨트롤러 레이어가 소유한다.

**검증**: verify-virtualization K5 신설(커버리지 끝 넘김 재현/역주행 없음/story 보존/커밋 이관 — 4항목, 51항목 ALL PASS) + verify-ime·threading-browser·caret-parking·thread-selection·canvas-thread-editing·overflow-clamp·click-focus·interaction-parity·remount-canvas·pending-style·threading(115)·dom-diff + snapshot byte-identical + tsc.

**측정 함정 (검증기 작성 교훈)**: K5의 조합 중 `ta.value` 수동 조작은 **절대 → window 로컬 환산**(`offset - _taWindowStart()`) 필수 — 미환산 slice(절대)는 window 전체를 넘어 커밋 diff가 조합 잔재를 반영한다(storyLen +33 폭등 오탐).

**결함 C (커밋 중복 삽입 — 사용자 보고의 엔진 데이터 실체, 두 번째 수정)**: 사용자 재보고("동일하게 계속 발생") 후 실경로(가상화 데모 클릭 진입 + canvas 모드)에서 재추적 — 커밋 diff의 after 조건(`after !== modelWin && after !== beforeWin`)은 정확한 의도지만, **조합이 배치 끝(windowEnd, stale) 뒤에서 성장하면 ta.value가 window 슬라이스 길이를 초과**하는 상태에서 diff가 초과분을 통째로 반영해 조합 텍스트가 중복 삽입된다 (실측: ㅎ→하 조합 커밋 → "하하", after 1097 vs modelWin 1096). 수정: `_onCompositionEnd`의 after를 window 길이로 **클램프** (`rawAfter.slice(0, winEnd - winStart)`) — 초과분 제거, model은 update 경로가 진실이므로 무손실. 비대칭 계약: after가 window보다 짧은 방향(브라우저 미반영분)은 클램프 없이 diff 반영. 검증: verify-virtualization K6 신설(라인 중간 조합 — 조합 중 단조/커밋 정확 1회/커서 정착 — 54항목 ALL PASS) + 전 스위프 재실행.

### 8.0-⑥ 근본 해법 구현 — textarea window 뷰 계약 (2026-10-02, ⑥ 세션)

⑤의 textarea.value 병목의 **계약 변경 구현** — 상세 계약은 `docs/EDITING_TEXT.md` §9.3-b.

**설계** (아키텍처 최소 침입):
- 컨트롤러의 모든 상태(커서 offset/selection/runMap/model)는 기존 **story 절대 계약 유지** — 좌표 변환은 mapper 단일 소스 그대로다.
- textarea 접근만 **래퍼 7종**으로 한정: `_taWindowStart/_taWindowEnd/_taSetValue/_taGetValue/_taSetSelection/_taSetWindowText/_taSetSelectionWindow/_taReadSelection/_taResyncAfterWindowChange`. 비-스레드 문단은 contentFrom=0 항등 — 기존 동작.
- `_onInput` diff는 **window 로컬 공간**에서 양변을 맞춰 계산한 뒤 +winStart로 절대 환산 (커서 동일 글자 런 재분할 계약 보존 — cursorWin 전달).
- 조합(IME): update는 점진 반영 유지, **end의 절대 재조립(plainToInline(afterAbs)) 제거** — window 모드에서 이 조립은 story 일부를 전체로 갈아치운다(실측 grew -1,214). 커밋 diff는 "model보다 textarea가 앞선 경우"의 window 차분만.
- 붙여넣기/선택 삭제/엔터/탭/Backspace/Delete: model 먼저 갱신 → `_taResyncAfterWindowChange()`.

**검증 (전부 재실행 PASS)**: verify-threading-browser 51항목 / verify-ime / verify-thread-selection-browser 22항목 ([4]는 교차 선택의 window 클램프 뷰 계약으로 갱신 — textarea는 단일 프레임 뷰라 window 밖 부분을 시작 클램프로 표현) / verify-caret-parking 37 / verify-pending-style 31 / verify-multicolumn / verify-dom-diff / verify-visual-render / verify-canvas-parity 31 / verify-remount-canvas / verify-canvas-thread-editing / snapshot byte-identical / tsc / build.

**사용자 체감 실측 (CDP 실사용자 키, 50k 12프레임 체인 #2, 12키)**:

| 항목 | ⑥ 전 | ⑥ 후 |
|---|---|---|
| textarea value | 50,013자 | **~4,565자 (window)** |
| rAF p50 | 16.7ms | 16.7ms |
| **스파이크 max** | **367ms (22× 예산)** | **83ms (5× 예산)** |
| p95 | 350ms | 67ms |
| 무거운 프레임(>40ms) 평균 | ~270ms | ~57ms |

벤치마크 경로(시나리오 9, ta.value 대입): 9a 입력 동기 2.0 → **0.35ms**, p95 267→167ms, max 283→200ms. 엔진 회귀 없음 (9.28ms/키 대역 유지). snapshot byte-identical.

**남은 것**: rAF p50 83ms의 지배부가 이제 Commit(컴포지터 플립, 27.5ms/키 대역)+laid paint+window 재구성이다 — textarea 병목 제거로 다음 계층이 드러났다. 60fps 근접을 위한 다음 레버는 (i) 뷰포트 밖 laid 프레임 paint 지연(제품 결정), (ii) Commit 축소 — 별도 조사.

### 8.0-⑤ 미계측 브라우저 영역 정체 규명 (2026-10-02, ⑤ 세션 — CDP tracing)

CDP tracing으로 p50 83ms의 미계측 갭(~50ms)을 분해한 결과:

| 파이프라인 단계 | ms/키 | 정체 |
|---|---|---|
| **Layout** | **62.6** | dirty 5,775/5,782 (문서 전체 재계산), 26회 |
| Commit | 27.5 | 대형 canvas 12개 컴포지터 플립 |
| FireAnimationFrame + FunctionCall | 43 | JS 본체 (relayout+paint+render) |
| Paint / UpdateLayoutTree | 1.5 | 래스터·스타일 재계산은 무죄 |
| GC | 무죄 | 전부 background 스레드, 메인 중단 <2ms |

**소거 추적 과정** (각 단계 A/B 실험):
1. a11y 텍스트 재할당 가설 → **단독 실험 dirty=4, 무해** (1px hidden + clip). 단, 불변 값 재할당 방지 게이트는 정합 개선으로 유지 (커밋 `721f010` 이후)
2. paragraph `_applyStyle` 재기록 가설 → 차단 무효
3. 커서 :host rule + textarea style → 차단 시 73→60ms (2차 기여 ~13ms, 정상 갱신이라 제거 불가)
4. **paragraph `render()` 전체 차단 → 무효 (74ms 그대로)** — Layout이 render와 무관함을 증명
5. **최종 규명: `textarea.value` 재할당** — 50k 문자열 value 세팅이 매 키 발생하며, 직후 첫 Layout이 **77ms** (dirty 5,775). `setSelectionRange`는 무해(0ms), value 세팅만이 발화점.

**왜 50k textarea가 문서 전체를 dirty 하는가**: `<textarea>` 값은 Blink 내부 편집 컨트롤의 자식 텍스트 트리로 구성되며, value 세팅은 이 트리를 재구성한다. 스레드 프레임의 textarea는 **story 전체(50k)를 value로 소유** (절대 좌표계·경계 이관·runMap 정합의 기반 계약 — EDITING_TEXT.md)하므로 매 키스트로크가 50k value 재할당을 수반하고, 이것이 Layout 전체 재계산을 유발한다.

**완화 레버 실측**:
- `setRangeText()` 증분 삽입: 77.3 → **64.3ms (17%↓)** — value 전체 재구성을 피한다. 단 `input` 이벤트 파생·IME 조합 경로와의 정합 검증이 선행되어야 반영 가능 (편집 파이프라인 `_onInput`은 value diff 기반이라 setRangeText가 만든 값과 정합)
- 근본 해법은 **편집 프레임 textarea의 value를 프레임 window로 축소**하는 구조 변경이나, 이는 절대 좌표 textarea 계약 대변경이라 별도 설계 과제 (runMap/contentFrom 이관/`_computeTextChange` 전면 재검증)

**시나리오 9의 rAF p50가 이 시점까지 측정된 상한**: 엔진(③) + paint(필수 repaint) + **textarea value Layout(~64ms)** — 사용자 체감 프레임 드랍의 최종 근원이 여기서 마감된다. 50k 단일 체인 편집에서 60fps 도달은 textarea window 계약 변경 없이는 불가능하다는 데이터적 결론.

### 8.0-④ canvas paint 최적화 조사 (2026-10-02, ④ 세션)

| 항목 | 측정 | 값 |
|---|---|---|
| paint 회당 (③ 후) | 10키 45회 | **3.88ms** (순수 래스터 ~3.4 + drawList 게터 ~0.5) |
| drawList 빌드 미스 | 10키 | 33회 (히트 57) — 대부분 재배치 프레임의 필수 빌드 |
| 배치 fill 가설 (④-2) | 구현 후 | paint 회당 **13.13ms — 3.4× 악화, 원복** |
| ③+④-1 후 시나리오 9 | 20키 rAF p50 | **83.4ms** (안정) |

반증 교훈: `Path2D.addPath`의 누적은 글자당 O(정점수) 복사를 유발하고, 수천 서브패스를 가진 단일 Path2D의 fill은 개별 fill보다 Skia에서 느리다. canvas API의 "배치가 빠르다"는 직관은 이 프로필(소형 글리프 × 수천)에서 성립하지 않는다.

### 8.0-① 적용 후 스케일 사다리 (`benchmark-thread-edit.mjs` 2026-10-02, ① 구현 세션)

| 스토리 | 프레임 | 재배치/키 | 키당 (ms) | `_computeDecorations` | `_layoutColumnsPass` |
|---|---|---|---|---|---|
| 12.5k | 4 | 3.0 | 6.27 | 0.043 | 2.95 |
| 25k | 7 | 5.0 | 6.29 | 0.047 | 3.16 |
| 50k | 12 | 9.1 | **15.37** | 0.131 | 7.69 |

- 50k 재실행 편차: 14.55~15.55ms — 본 문서 대표값 15.37ms (첫 완주 배치 기준, 노이즈 이상치 17.07ms는 제외)
- B no-op 시나리오: 15.55ms ≈ A — 얼리-익시트가 절감 상한 전부를 회수
- 비-스레딩 기준선(`benchmark-typing.mjs`): 100자 0.141ms / 2000자 0.330ms 등 §8.1 대비 변화 없음 (장식 없는 문단이라 얼리-익시트 경로)

### 8.1 비-스레딩 기준선 (`benchmark-typing.mjs` — 전체 재래핑 최악 케이스)

| 글자 수 | 키당 엔진 (ms) | `_layoutColumnsPass` | `_computeCharOffsets` |
|---|---|---|---|
| 100자/1col | 0.114 | 0.054 | 0.042 |
| 500자/1col | 0.154 | 0.110 | 0.022 |
| 1000자/1col | 0.301 | 0.191 | 0.076 |
| 2000자/1col | 0.350 | 0.222 | 0.076 |
| 1000자/2col | 0.225 | 0.151 | 0.042 |
| 1000자/3col | 0.200 | 0.127 | 0.043 |
| 1000자/6col | 0.278 | 0.171 | 0.062 |
| 인라인런 10개/500자/3col | 0.181 | 0.105 | 0.037 |

→ 글자 20배(100→2000)에 비용 3배 — LRU 글자폭 캐시 효과로 선형보다 완만.

### 8.2 스레딩 스케일 사다리 (실경로, `benchmark-thread-edit.mjs` 2026-10-02)

| 스토리 | 프레임 | 재배치/키 | 키당 (ms) | `_computeDecorations` | `_layoutColumnsPass` |
|---|---|---|---|---|---|
| 12.5k | 4 | 3.0 | 11.20 | 5.26 | 2.96 |
| 25k | 7 | 5.0 | 15.26 | 8.34 | 4.01 |
| 50k | 12 | 9.1 | **32.70** | 17.14 | 8.53 |

### 8.3 50k 패스별 상세 (실경로 기준 A / 장식 no-op B)

**A. 기준 (키당 32.70ms, 60fps 예산 2.0× 초과)**:

| 패스 | 호출/키 | ms/키 |
|---|---|---|
| relayoutThreads | 1.0 | 32.70 |
| layoutText | 10.3 | 32.19 |
| _computeDecorations | 10.3 | 17.14 |
| _layoutColumnsPass | 10.3 | 8.53 |
| _applyPrefixCache | 0.9 | 4.89 |
| _parseContents | 10.3 | 2.40 |
| _computeCharOffsets | 10.3 | 1.95 |
| _applyLineBreakRules | 10.3 | 0.59 |
| _computeLayoutInputHash | 11.2 | 0.41 |
| _computePerLineHeights | 10.3 | 0.36 |
| _buildPrefixCache | 1.0 | 0.02 |
| _computePrefixHash | 1.9 | 0.03 |

**B. 장식 no-op (키당 14.92ms)**: 장식 패스 절감 상한 **17.79ms/키 (54%)**.

### 8.4 세션 초반의 측정 왜곡 기록 (교훈 보존)

초반 문자열 주입 측정(v1)에서 `_parseContents`가 36% (18.7ms/키)로 측정됐으나, 이는 실경로(배열 주입)가 아니어서 참조 공유 캐시가 전부 미작동한 **측정 왜곡**이었다. 실경로 재측정으로 7% (2.40ms)로 정정. 상세는 §5.2.

---

## 9. 관련 검증 스크립트 (수정 시 실행 목록)

```bash
# 장식 패스 수정(§7.1) 시:
npx tsx scripts/verify-text-decoration.mjs   # 장식 전 파이프라인
npx tsx scripts/snapshot-layout.mjs > /tmp/opencode/snapshot-after.json
diff /tmp/opencode/snapshot-before.json /tmp/opencode/snapshot-after.json  # byte 동일
npx tsx scripts/verify-threading.mjs          # 스레딩 104항목
npx tsx scripts/verify-story-reference-refresh.mjs  # 참조 신선화 30항목
npx tsx scripts/verify-engine-node.mjs       # DOM-free 게이트
# 재측정:
npx tsx scripts/benchmark-thread-edit.mjs    # 이 조사의 벤치마크 (개선 전후 비교)
npx tsx scripts/benchmark-browser.mjs        # 브라우저 전체 — 시나리오 9 (스레딩 50k 사용자 시나리오) 포함
npx tsx scripts/verify-multicolumn.mjs       # prefix 캐시 경로 정합
```

수정 전 필독: `docs/TEXT_ENGINE.md` §27 (스레딩 flush 라이프사이클), §23 (걸침표 — `_applyLineBreakRules`와 장식 패스의 상호작용), `scripts/README.md` (측정 원칙).

---

## 10. 교훈 (다음 세션이 반복하지 말아야 할 것)

1. **벤치마크 충실도**: 엔진 setter에 주입하는 형태가 실경로와 다르면(문자열 vs 배열) 참조 캐시 작동 여부가 달라져 측정이 왜곡된다. 항상 실제 파이프라인(`plainToInline` 산출물)과 동일한 형태로 주입할 것. (§8.4)
2. **"기하급수"라는 체감은 검증 가능한 곡선으로 치환해야 답이 나온다** — 실측 결과는 초선형(2차 수렴)이었고, 병목은 가설(뒷쪽 재계산)보다 다른 곳(장식 패스)에 절반 이상 있었다.
3. **WASM 논의 전에 JS 레벨 낭비부터 확인** — 언어 교체는 낭비까지 충실히 빠르게 만든다.
4. 이 조사는 **조사만 수행** — `src/` 파일은 단 한 줄도 수정되지 않았다. 산출물: 이 문서 + `scripts/benchmark-thread-edit.mjs`. (이후 세션: ① 구현 + §7.2 시나리오 9 추가)
5. **rAF 커밋 체인의 프로토타입 계측은 래핑 설치 전에 프레임을 정착시킬 것** — 래핑 직후 rAF에 직전 키의 flush가 유입되어 `relayoutThreads`가 "2회"로 오탐됐다 (textContent setter 스택 추적 + ts 비교로 warmup 잔여 flush임을 증명 — §7.2 측정 방법론).
6. **성능 개선 작업은 기존 결함을 발견하는 탐지기다** — 벤치마크를 돌리던 중 34키째 크래시가 나왔고, fast path OFF로 재현해보니 **main에 이미 존재하던 잠복 결함**(clamp 잔재 소모 부재 → `_plainOffsetToContentsPos` char=-1 → 크래시)이었다. 새 최적화가 결함을 만든 것인지 기존 결함인지 **최적화 OFF 재현으로 먼저 판정**할 것 (§3.4 구현 기록).
7. **증명 기반 스킵은 "출력 불변"을 스스로 검증해야 한다** — 시프트 보존은 게이트(O(1)) + 스트림 증명(O(window), 조기 발산)으로 실패 시 기존 경로 폴백한다. 실패 경로를 둔 스킵은 결함 시 전체 붕괴 대신 국소적 성능 저하로 수렴한다.
8. **canvas API "배치가 빠르다"는 직관을 검증 없이 믿지 말 것** — `Path2D.addPath` 누적 fill은 이 프로필(소형 글리프 × 수천)에서 **3.4× 악화**였다. 구현·타입·정합성 검증이 전부 통과해도 성능 가설은 실측으로 반증될 수 있다 — ④-2는 성능 실측 전에는 merge하지 말았어야 했다 (§8.0-④ 반증 데이터 보존).
9. **"범인 지목 → 차단 실험"의 소거법이 CDP보다 강력하다** — ⑤의 Layout dirty 5,775 추적은 mutation observer(가설 오도: a11y로 보였다)에서 시작했지만, **a11y 단독 실험(dirty=4)**, **render 전체 차단(무효)**, **value 세팅 단독(77ms)**의 3단 소거로 진범(textarea.value)을 특정했다. 관찰 도구의 데이터는 후보 나열일 뿐 — 단일 변수 격리 실험이 판정을 소유한다 (§8.0-⑤).
10. **편집 표면의 원시 비용은 프레임워크 아래에 있다** — 50k textarea value 재할당의 Layout 64ms는 어떤 JS 최적화로도 제거되지 않는다(브라우저 편집 컨트롤의 내부 트리 재구성). 구조적 병목은 "최적화"가 아니라 **계약 변경**(value window 축소)으로만 풀린다 — 그 순간 성능 논의는 설계 논의가 된다.
11. **flush의 "측정 소요"와 실제 작업 비용은 다르다** — typeInThread류 계측 래퍼의 rAF 대기(2프레임 ~30-50ms)가 측정값의 절반 이상 — trace의 Script::Execute(50ms)가 실제 작업. "측정 소요" 수치를 rAF 대기를 분리하지 않고 개선 전후 비교에 쓰면 병목 방향을 오독한다 (⑦ L9 반증의 첫 오탐 — 측정 소요 악화만 보고 원복 판정이 아니라 trace로 실제 작업 변화를 확인).
12. **캐시 유지형 스킵 게이트는 "재판정 유도"의 역효과를 실측해야 한다** — paint 게이트(참조 동등)는 캐시 히트 판정을 소유하는 엔진 게터의 성격을 그대로 이어받아 안전하지만, clamp 유지형(상태 동조)은 배치 재판정 조건 자체를 바꿔 실패(preserve)를 증가시킨다 — **동일 "스킵" 욕구라도 상태 유지가 판정 경로를 바꾸는 설계는 A/B 실측이 필수** (⑦ L9 반증의 두 번째 오탐 — 정합 논리는 완전했으나 재래핑 증가로 무산).