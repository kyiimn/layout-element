/**
 * TextEditController 키 네비게이션 서브모듈 — Arrow/Home/End 커서 이동 분기.
 *
 * `text-edit-controller.ts`의 `_onKeydown` 커서 이동 분기(ArrowLeft/Right/
 * Up/Down/Home/End)를 본문 그대로 이동한 파일이다. 컨트롤러 상태
 * (`_cursorModel`/`_mapper`/`_textFrame`/`_manager` 접근과 이동 후 갱신
 * 메서드)는 `NavContext` 인터페이스로 주입하며, bias 시맨틱(e13532a)·
 * phantom end placement·클램프/overflow 경계(`maxVisibleCursorOffset`) 계약은
 * 추출 시점과 동일하게 유지한다. 추출 후 계약 변경 이력:
 * - ArrowLeft 라인 시작 주차 — ArrowRight의 atLastChar 주차와 대칭으로,
 *   라인 시작(bias 'start')에서 Left가 이전 라인 끝(`getEndKeyOffset` 착지
 *   offset)으로 주차하고 다음 Left에서 교차한다. 제자리 'end' 오염 금지
 *   계약은 유지 — offset 0·스레드 프레임 첫 라인은 'start' 제자리
 *   (verify-caret-parking [26]/[26b]).
 *
 * 컨트롤러는 dispatch(`_onKeydown`의 switch 라우팅)를 유지하고 각 케이스
 * 본문을 이 모듈의 함수에 위임한다 — 호출부 시그니처 불변.
 *
 * Tab/Backspace/Delete/Enter는 커서 이동이 아니라 편집·포커스 이동이므로
 * 컨트롤러에 남는다 (계획서 범위: 커서 이동 분기만).
 *
 * @file src/edit/text-navigation.ts
 */

/**
 * 키 내비게이션이 소비하는 최소 기하 경계 — 논리 오프셋의 시각 라인 경계 조회.
 *
 * 본문은 `TextEditCoordinateMapper.findVisualLineBounds`(엔진 라인 walk + DOM
 * span 캐시)가 구현하고, 각주 표면은 각주 글리프 기하(`getLineAt`)가 같은 계약을
 * 구현한다. 전체 좌표 매퍼 대신 이 최소 인터페이스만 의존해 내비게이션을 양쪽
 * 표면에서 재사용한다(NOTE_EDITING_SHARED_MECHANISM_PLAN §6 B-2 — D3).
 */
export interface NavigationGeometry {
  /** offset이 속한 시각 라인의 `[start, end)` 평문 오프셋 경계. 없으면 null. */
  findVisualLineBounds(sourceOffset: number): { start: number; end: number } | null;
}

/**
 * 키 네비게이션 모듈 함수가 소비하는 컨트롤러 상태·동작의 주입 경계.
 *
 * 컨트롤러가 스스로를 구현해 주입한다 — 필드 접근(`_cursorModel` 등)을
 * 모듈이 직접 알지 못하게 하고, 본문의 `this._*` 사용을 전수 확인한
 * 최소 집합만 노출한다. bias 시맨틱은 `cursor`의 `bias` 필드가 소유한다
 * (RULES.md §2.4 — bias는 위치 값의 소속 소유권).
 */
export interface NavContext {
  /** textarea plain 콘텐츠 (이동 경계 계산 기준). */
  readonly content: string;
  /** 현재 커서 source offset. */
  readonly offset: number;
  /** Ctrl/Meta 눌림 여부 (단어 단위 이동 분기). */
  readonly hasShortcut: boolean;
  /** Shift 눌림 여부 (선택 확장 분기). */
  readonly isShift: boolean;
  /** 현재 커서 모델 (offset/bias/selection — 직접 변형). */
  readonly cursor: { offset: number; bias: 'start' | 'end'; selection: unknown };
  /** 좌표 매핑기 (라인 경계/placement 조회 — 최소 기하 경계). */
  readonly mapper: NavigationGeometry;
  /** 오버플로(숨김) 라인 진입 금지 경계 (null = 클램프 없음 — 스레드 프레임). */
  cursorMaxOffset(): number | null;
  /** Shift 이동의 선택 확장 (anchor 유지, bias → 'start'). */
  extendSelection(newOffset: number): void;
  /** 커서 이동 시 pending 스타일 해제 (Shift가 아닌 이동 경로 선행 호출). */
  releasePendingOnCursorMove(): boolean;
  /** 스레드 프레임 경계 이관 — 이관되면 true (호출자는 갱신 생략). */
  transferCursorAcrossThreadBoundary(approachDirection: 'left' | 'right' | null): boolean;
  /**
   * Shift 이동의 프레임 경계 선택 확장 — anchor를 story 절대로 보존한 채
   * 소유 프레임으로 포커스를 이관한다. 이관·확장이 완료되면 true (호출자는
   * 로컬 갱신 생략). 비-스레드 프레임/coverage 내부 목표면 false.
   */
  extendSelectionAcrossThreadBoundary(targetOffset: number, direction: 'left' | 'right' | 'up' | 'down'): boolean;
  /** 수직 이동 목표 offset 계산 (ArrowUp/Down). */
  computeVerticalOffset(direction: -1 | 1): number | null;
  /** 스레드 프레임 수직 경계 (ArrowDown — 다음 프레임 시작). */
  threadBoundaryDown(): number | null;
  /** 스레드 프레임 수직 경계 (ArrowUp — 현재 프레임 시작). ArrowLeft 라인 시작 주차의 프레임 첫 라인 판정도 소유한다. */
  threadBoundaryUp(): number | null;
  /** 현재 프레임이 스레드 프레임인지 (수직 경계 이관 대상 판정). */
  readonly isThreadtextFrame: boolean;
  /** Ctrl+Home/End의 논리 라인 시작/끝 (전체 문서 라인 기준). */
  findLineStart(content: string, offset: number): number;
  findLineEnd(content: string, offset: number): number;
  /** Shift+Home/End와 Home/End의 논리 라인 경계 (ArrowLeft 라인 시작 주차의 이전 라인 End 착지 offset 산출에도 소비). */
  getLogicalLineStart(offset: number): number;
  getEndKeyOffset(offset: number): number;
  /** 이동 후 textarea 선택 동기화. */
  syncTextareaSelection(): void;
  /** 이동 후 커서 렌더 배치. */
  updateCursorPosition(): void;
  /** 이동 후 selection 렌더 갱신. */
  updateSelection(): void;
  /** 이동 후 스타일 변화 통지 (Shift가 아닌 경로). */
  emitStyleChange(): void;
  /** cursorMove 이벤트 발화 (커서 키 경로). */
  notifyCursorMove(): void;
  /** 동적 변수 토큰 내부로 진입하는 목표 offset을 토큰 바깥 경계로 스냅한다. */
  snapVariableOffset?(offset: number, direction: 'left' | 'right'): number;
}

/**
 * 이동 후 공통 갱신 — textarea 동기·커서/선택 배치·스타일 통지·cursorMove를
 * 단일 소스로 수행한다. 모든 내비게이션 함수(화살표·수직·Home/End)가 같은
 * 순서로 이 헬퍼를 호출해 표면별 누락(§13.3 수직 이동·Home/End 동기 누락)을
 * 구조적으로 막는다. 스레드 경계 이관은 이 헬퍼가 아닌 이관 경로가 소유한다
 * (이관은 새 textarea를 재호스트·동기하므로 이 컨트롤러는 blur 상태가 된다).
 *
 * @param ctx - 컨트롤러 상태·동작 주입 경계
 * @throws 없음 — 주입 훅이 던진 오류는 상위로 전파된다
 */
const finishNavigation = (ctx: NavContext): void => {
  ctx.syncTextareaSelection();
  ctx.updateCursorPosition();
  ctx.updateSelection();
  if (!ctx.isShift) {
    ctx.emitStyleChange();
  }
  ctx.notifyCursorMove();
};

/**
 * ArrowLeft 커서 이동 분기 — `_onKeydown`의 `case "ArrowLeft"` 본문.
 *
 * bias 기반 순수 머신 (ArrowRight와 대칭 — 라인 내 이동/경계 주차/교차가
 * 양방향 순환한다):
 * - {X, 'start'}에서 Left → {X-1, 'start'} (라인 내 이동).
 * - {X, 'start'}에서 Left && X가 라인 시작 → 이전 라인 끝 주차
 *   {P, 'end'} (P = 이전 라인의 End 착지 offset — 소프트 래핑은 경계,
 *   \n 블록은 \n 위치. ArrowRight의 atLastChar 주차와 대칭).
 * - 주차 {P, 'end'}에서 Left → 이전 라인 마지막 문자 {P-1, 'start'}.
 *
 * 주차 착지는 End 키가 만드는 상태와 동일하다 (offset도 `getEndKeyOffset`
 * 단일 소스) — 렌더링(phantom end placement)·수직 이동(fromEndParked)·
 * End 가드(제자리)·Home bias 'end' 분기가 기존 계약을 그대로 소비한다.
 * 제자리 이동(offset 0, 스레드 프레임 첫 라인)은 'start'를 유지한다 —
 * 제자리에 'end'를 얹으면 End 가드·수직 bias-carry가 오염된다
 * (verify-caret-parking [26]/[26b]).
 *
 * @param ctx - 컨트롤러 상태·동작 주입 경계
 * @throws 없음
 */
export function navigateArrowLeft(ctx: NavContext): void {
  const { hasShortcut, isShift, offset } = ctx;
  let targetLeft: number;
  // 이전 라인 끝 주차 목표 — ArrowRight의 lineEndParkingConverted 대칭
  // (함수 내 지역 판정 — 네비게이션 간 상태 플래그 아님). null이 아니면
  // 스냅 통과 후 착지가 이 값과 같을 때 bias 'end'로 주차한다.
  let parkTargetLeft: number | null = null;
  if (hasShortcut) {
    targetLeft = findWordStart(ctx.content, offset);
  } else if (isShift) {
    targetLeft = offset > 0 ? offset - 1 : offset;
  } else {
    const lineBounds = ctx.mapper.findVisualLineBounds(offset);
    const atLineStart = lineBounds && offset === lineBounds.start;
    if (ctx.cursor.bias === 'end' && atLineStart) {
      targetLeft = offset > 0 ? offset - 1 : offset;
    } else if (atLineStart && offset > 0) {
      // 라인 시작 → 이전 라인 끝 주차 (첫 번째 누름). 주차 offset은 이전
      // 라인의 End 착지 — 소프트 래핑(경계 = 현재 라인 논리 시작)·\n 블록
      // (\n 위치)·trailing space 정규화를 getEndKeyOffset 단일 소스가 소유한다.
      // 스레드 프레임 첫 라인(논리 시작 === 프레임 시작)은 coverage 내에 이전
      // 라인이 없다 — 제자리를 유지하고 transferCursorAcrossThreadBoundary
      // 이관이 소유한다. offset 0은 여기서 걸러진다 (제자리 'end' 오염 금지).
      const lineStart = ctx.getLogicalLineStart(offset);
      const frameFirstLineStart = ctx.isThreadtextFrame
        ? (ctx.threadBoundaryUp() ?? 0)
        : 0;
      if (lineStart > frameFirstLineStart) {
        parkTargetLeft = ctx.getEndKeyOffset(lineStart - 1);
        targetLeft = parkTargetLeft;
      } else {
        targetLeft = offset;
      }
    } else {
      targetLeft = offset > 0 ? offset - 1 : offset;
    }
  }
  if (ctx.snapVariableOffset) {
    targetLeft = ctx.snapVariableOffset(targetLeft, 'left');
  }
  if (isShift) {
    // 프레임 경계 선택 확장: 목표가 현재 프레임 coverage 밖이면 소유 프레임으로
    // 이관+확장한다 (anchor story 절대 보존). 완료되면 이 컨트롤러는 blur 상태.
    if (ctx.isThreadtextFrame && targetLeft !== offset
      && ctx.extendSelectionAcrossThreadBoundary(targetLeft, 'left')) {
      ctx.notifyCursorMove();
      return;
    }
    ctx.extendSelection(targetLeft);
  } else {
    ctx.releasePendingOnCursorMove();
    ctx.cursor.offset = targetLeft;
    // ArrowLeft 착지 bias: 이전 라인 끝 주차만 'end', 그 외 'start'. 주차
    // 타당성은 구성이 보장한다 — parkTargetLeft는 getEndKeyOffset(이전 라인
    // End 착지) 단일 소스라 End 키가 만드는 주차 상태와 동일하고, trailing
    // space·선행 공백 정규화도 그 소스가 소유한다 (가시 끝과 비교하는 재판정은
    // trailing space의 lastVisible 제외에서 오탐한다). 스냅(변수 토큰)이 목표를
    // 옮겼으면(착지 !== 주차 목표) 'start'로 내려간다 — ArrowRight의 착지
    // 재판정과 대칭. 제자리 이동(offset 0·프레임 첫 라인)은 주차가 아니므로
    // 'start' 유지 — 제자리 'end'는 End 가드가 제자리 no-op이 되고 수직 이동
    // bias-carry까지 오염된다 (verify-caret-parking [26]/[26b]).
    ctx.cursor.bias = parkTargetLeft !== null && targetLeft === parkTargetLeft
      ? 'end'
      : 'start';
    ctx.cursor.selection = null;
    // 스레드 경계: 커서가 이 프레임 coverage를 벗어났으면 소유 프레임으로 이관.
    if (ctx.transferCursorAcrossThreadBoundary('left')) {
      ctx.notifyCursorMove();
      return;
    }
  }
  finishNavigation(ctx);
}

/**
 * ArrowRight 커서 이동 분기 — `_onKeydown`의 `case "ArrowRight"` 본문.
 *
 * bias 기반 순수 머신 (ArrowLeft와 대칭): {X, 'end'}에서 Right → {X, 'start'}
 * 전환; {X, 'start'}에서 Right → {X+1, 'start'} (X가 마지막 가시 문자면
 * 라인 끝 주차 {X+1, 'end'}). 착지가 maxVisibleCursorOffset 경계에
 * 도달/초과하면 경계로 클램프한다 (오버플로(숨김) 라인 진입 금지).
 *
 * @param ctx - 컨트롤러 상태·동작 주입 경계
 * @throws 없음
 */
export function navigateArrowRight(ctx: NavContext): void {
  const { hasShortcut, isShift, offset, content } = ctx;
  let targetRight: number;
  // 소속 전환 마킹 — 착지 bias 재계산이 targetRight-1(이전 라인 말미)을 참조해
  // targetAtLineEnd 참 → 전환이 'end'로 되돌아가 무한 no-op가 되었었다.
  let lineEndParkingConverted = false;
  if (hasShortcut) {
    targetRight = findWordEnd(content, offset);
  } else if (isShift) {
    targetRight = offset < content.length ? offset + 1 : offset;
  } else {
    // bias 기반 순수 머신 (ArrowLeft와 대칭):
    // - {X, 'end'}에서 Right: X가 라인 끝 주차(이전 라인 끝+1)이므로 다음 라인
    //   첫 글자 {X, 'start'}로 전환 (경계 소속 전환 — 렌더가 다음 라인 시작으로).
    // - {X, 'start'}에서 Right: {X+1, 'start'}. 단, X가 마지막 가시 문자면
    //   라인 끝 주차 {X+1, 'end'} (라인 끝 문자 우측).
    const lineBounds = offset > 0 ? ctx.mapper.findVisualLineBounds(offset - 1) : null;
    const atLineEnd = lineBounds && offset === lineBounds.end;
    const atLastChar = lineBounds && offset === lineBounds.end - 1;
    if (ctx.cursor.bias === 'end' && atLineEnd) {
      // 라인 끝 주차 → 다음 라인 시작 소속 전환 (offset 불변, bias 'start').
      targetRight = offset;
      lineEndParkingConverted = true;
    } else if (atLastChar) {
      targetRight = offset + 1;
    } else {
      targetRight = offset < content.length ? offset + 1 : offset;
    }
  }
  if (ctx.snapVariableOffset) {
    targetRight = ctx.snapVariableOffset(targetRight, 'right');
  }
  // 오버플로(숨김) 라인 진입 금지: 착지가 maxVisibleCursorOffset 경계에
  // 도달/초과하면 경계로 되돌린다 — 경계 밖 배치는 숨김 라인의 span
  // placement를 참조하므로 커서 렌더 폴백이 깨진다. 경계에서의 'end' 주차는
  // 소속 전환 금지다 — 전환하면 커서가 숨김 라인 시작을 참조한다 (클램프 계약:
  // 경계에서 bias 'end' 주차 유지).
  const maxOffset = ctx.cursorMaxOffset();
  const clamped = maxOffset !== null && targetRight >= maxOffset;
  if (clamped) {
    targetRight = maxOffset;
    lineEndParkingConverted = false;
  }
  if (isShift) {
    // 프레임 경계 선택 확장 (ArrowLeft와 대칭 — coverage 밖 목표만 이관).
    if (ctx.isThreadtextFrame && targetRight !== offset
      && ctx.extendSelectionAcrossThreadBoundary(targetRight, 'right')) {
      ctx.notifyCursorMove();
      return;
    }
    ctx.extendSelection(targetRight);
  } else {
    ctx.releasePendingOnCursorMove();
    ctx.cursor.offset = targetRight;
    // ArrowRight bias: 제자리 이동(라인 끝 주차)이면 'end' 유지, 실제 이동 중
    // 라인 끝 문자 우측 착지면 'end', 그 외 'start'. 라인 끝 주차 → 다음 라인
    // 소속 전환(bias 'start')은 위 마킹이 소유한다.
    const lineBounds2 = targetRight > 0 ? ctx.mapper.findVisualLineBounds(targetRight - 1) : null;
    const targetAtLineEnd = lineBounds2 && targetRight === lineBounds2.end;
    ctx.cursor.bias = lineEndParkingConverted || !targetAtLineEnd ? 'start' : 'end';
    ctx.cursor.selection = null;
    // 스레드 경계: 커서가 이 프레임 coverage를 벗어났으면 소유 프레임으로
    // 이관한다. 이관되면 이 컨트롤러는 blur 상태가 되므로 갱신을 마친다.
    if (ctx.transferCursorAcrossThreadBoundary('right')) {
      ctx.notifyCursorMove();
      return;
    }
  }
  finishNavigation(ctx);
}

/**
 * ArrowUp/ArrowDown 커서 이동 분기 — `_onKeydown`의 수직 이동 케이스 본문.
 *
 * 아래 방향만 클램프 (위 방향은 오버플로 영역으로 진입하지 않는다).
 * 수직 이동 bias-carry: End 주차('end')에서 착지도 라인 끝 근처('end'),
 * Home 주차/일반('start')에서 착지도('start'). 스레드 프레임은 프레임 경계
 * 이관이 소유한다.
 *
 * @param ctx - 컨트롤러 상태·동작 주입 경계
 * @param direction - -1 (ArrowUp) 또는 1 (ArrowDown)
 * @returns 스레드 경계 이관으로 갱신이 종료됐으면 true (호출자는 공통 갱신 생략)
 * @throws 없음
 */
export function navigateVertical(ctx: NavContext, direction: -1 | 1): boolean {
  const { isShift, offset } = ctx;
  let newOffset = ctx.computeVerticalOffset(direction);
  // 아래 방향만 클램프 — 위 방향은 오버플로 영역으로 진입하지 않는다.
  // 스레드 프레임은 _cursorMaxOffset가 null이므로 클램프 없이 이관 로직이 그대로 동작한다.
  if (direction > 0) {
    const cursorMax = ctx.cursorMaxOffset();
    if (newOffset !== null && cursorMax !== null && newOffset > cursorMax) {
      newOffset = cursorMax;
    }
  }
  // 출발 소속(bias) 보존: bias 'start'(라인 시작 소속)에서 Up/Down하면 착지도
  // 라인 시작에 그려지고, bias 'end'(라인 끝 소속)에서 Up/Down하면 착지도
  // 라인 끝 근처에 그려진다 — 아래 bias-carry가 그 소유이며,
  // 수직 이동에서 bias는 유지된다 (착지 렌더가 기본 경로(preferLineEnd)로
  // 돌아가 라인 경계 offset이 이웃 라인을 참조하는 것을 방지).
  if (isShift) {
    // 프레임 경계 선택 확장 (수직): computeVerticalOffset가 null(프레임
    // 첫/마지막 라인)이면 threadBoundary 목표(이전/다음 프레임 경계 오프셋)로,
    // 아니면 착지 오프셋으로 소유 프레임 이관+확장을 시도한다. 훅은 coverage
    // 밖 목표만 이관하고 내부면 false — false면 기존 extendSelection 경로.
    // x-carry는 미지원 — 착지는 경계 오프셋이다 (v2 계약).
    if (ctx.isThreadtextFrame && newOffset === null) {
      const verticalTarget = direction > 0
        ? ctx.threadBoundaryDown()
        : ctx.threadBoundaryUp();
      if (verticalTarget !== null
        && ctx.extendSelectionAcrossThreadBoundary(verticalTarget, direction > 0 ? 'down' : 'up')) {
        ctx.notifyCursorMove();
        return true;
      }
      ctx.extendSelection(offset);
      finishNavigation(ctx);
      return true;
    }
    // newOffset === null(프레임 첫/마지막 라인)이면 위 블록이 경계 확장 또는
    // 로컬 확장 후 반드시 반환하므로, 이 지점에서 isThreadtextFrame이면
    // newOffset !== null이 구조적으로 보장된다 — 도달 불가능한 `?? offset`
    // 폴백을 제거한다 (감사 REF-4).
    if (ctx.isThreadtextFrame && newOffset !== null
      && ctx.extendSelectionAcrossThreadBoundary(newOffset, direction > 0 ? 'down' : 'up')) {
      ctx.notifyCursorMove();
      return true;
    }
    ctx.extendSelection(newOffset ?? offset);
  } else {
    if (newOffset !== null) {
      ctx.cursor.offset = newOffset;
      // 수직 이동 bias-carry: End 주차('end')에서 착지도 라인 끝 근처('end'),
      // Home 주차/일반('start')에서 착지도('start') — 착지 렌더 소속 유지.
      ctx.cursor.bias = ctx.cursor.bias === 'end' ? 'end' : 'start';
    }
    ctx.cursor.selection = null;
    // 스레드 경계 (수직): 프레임 첫/마지막 라인에서 이동이 끝나면(null)
    // 이전/다음 프레임의 끝/시작 라인으로 커서를 넘긴다.
    if (newOffset === null && ctx.isThreadtextFrame) {
      const verticalTarget = direction > 0
        ? ctx.threadBoundaryDown()
        : ctx.threadBoundaryUp();
      if (verticalTarget !== null) {
        ctx.cursor.offset = verticalTarget;
        if (ctx.transferCursorAcrossThreadBoundary(direction > 0 ? 'right' : 'left')) {
          ctx.notifyCursorMove();
          return true;
        }
      }
    } else if (newOffset !== null && ctx.transferCursorAcrossThreadBoundary(direction > 0 ? 'right' : 'left')) {
      ctx.notifyCursorMove();
      return true;
    }
  }
  finishNavigation(ctx);
  return false;
}

/**
 * Home 커서 이동 분기 — `_onKeydown`의 `case "Home"` 본문.
 *
 * bias 기반 순수 머신 (End case와 대칭): {X, 'end'}(End 주차)에서 Home →
 * 출발 라인 시작 (출발 라인은 bias가 소유 — offset-1로 이전 라인을 찾음);
 * {X, 'start'}에서 Home → 라인 시작, 'start' 유지.
 *
 * @param ctx - 컨트롤러 상태·동작 주입 경계
 * @returns 이동이 없어 조기 종료했으면 true (호출자는 공통 갱신 생략)
 * @throws 없음
 */
export function navigateHome(ctx: NavContext): boolean {
  const { hasShortcut, isShift, offset, content } = ctx;
  if (hasShortcut) {
    const lineStart = ctx.findLineStart(content, offset);
    if (isShift) { ctx.extendSelection(lineStart); } else { ctx.cursor.offset = lineStart; ctx.cursor.selection = null; }
  } else if (isShift) {
    const lineStart = ctx.getLogicalLineStart(offset);
    // 프레임 경계 선택 확장: 라인 시작이 현재 프레임 contentFrom과 일치하면
    // 이전 프레임 tail로 확장한다 (coverage 밖 목표만 이관 — 내부면 기존 경로).
    if (ctx.isThreadtextFrame && lineStart !== offset
      && ctx.extendSelectionAcrossThreadBoundary(lineStart, 'left')) {
      ctx.notifyCursorMove();
      return true;
    }
    ctx.extendSelection(lineStart);
  } else {
    // bias 기반 순수 머신 (End case와 대칭):
    // - {X, 'end'} (End 주차 = 이전 라인 끝+1)에서 Home → 출발 라인 시작.
    //   출발 라인은 bias가 소유한다 — offset-1로 이전 라인을 찾아 시작으로 이동.
    //   (라인 끝 경계 offset은 getLineInfoBySourceOffset 기준 다음 라인 소속이므로
    //   offset-1로 출발 라인을 찾는다 — 이중 소속 함정).
    // - {X, 'start'}에서 Home → 라인 시작으로 이동, 'start' 유지.
    // - 이미 라인 시작 주차 {X, 'start'} (X === 라인 시작)에서 Home → 제자리.
    if (ctx.cursor.bias === 'end') {
      const sourceLineStart = ctx.getLogicalLineStart(Math.max(0, offset - 1));
      ctx.cursor.offset = sourceLineStart === offset ? offset : sourceLineStart;
    } else {
      const lineStart = ctx.getLogicalLineStart(offset);
      if (lineStart === offset && offset === 0) {
        return true;
      }
      ctx.cursor.offset = lineStart;
    }
    ctx.cursor.selection = null;
    ctx.cursor.bias = 'start';
  }
  finishNavigation(ctx);
  return false;
}

/**
 * End 커서 이동 분기 — `_onKeydown`의 `case "End"` 본문.
 *
 * bias 기반 순수 머신 (Home case와 대칭): {X, 'end'}에서 End → 제자리;
 * {X, 'start'}에서 End → 라인 끝 이동 (경계 클램프 포함), 착지는 항상 'end'
 * 주차 (phantom end placement 참조).
 *
 * @param ctx - 컨트롤러 상태·동작 주입 경계
 * @throws 없음
 */
export function navigateEnd(ctx: NavContext): void {
  const { hasShortcut, isShift, offset } = ctx;
  if (hasShortcut) {
    let lineEnd = ctx.findLineEnd(ctx.content, offset);
    // Ctrl+End는 라인이 아닌 문서 끝으로 이동하므로 단일 블록 텍스트에서
    // 숨김 영역(오버플로 라인)에 착지할 수 있다 — 경계로 클램프한다.
    const endMax = ctx.cursorMaxOffset();
    if (endMax !== null && lineEnd > endMax) lineEnd = endMax;
    if (isShift) { ctx.extendSelection(lineEnd); } else { ctx.cursor.offset = lineEnd; ctx.cursor.selection = null; }
  } else if (isShift) {
    let lineEnd = ctx.getEndKeyOffset(offset);
    // Shift+End가 커서 경계(offset)의 논리 라인이 아닌 오버플로 라인의 끝을
    // 계산하는 케이스를 경계로 되돌린다 (커서가 숨김 영역의 offset 위에 있으면
    // getLineInfoBySourceOffset가 오버플로 라인을 반환한다).
    const shiftEndMax = ctx.cursorMaxOffset();
    if (shiftEndMax !== null && lineEnd > shiftEndMax) lineEnd = shiftEndMax;
    // 프레임 경계 선택 확장 (Shift+Home과 대칭 — 다음 프레임 시작으로 확장).
    if (ctx.isThreadtextFrame && lineEnd !== offset
      && ctx.extendSelectionAcrossThreadBoundary(lineEnd, 'right')) {
      ctx.notifyCursorMove();
      return;
    }
    ctx.extendSelection(lineEnd);
  } else {
    // bias 기반 순수 머신 (Home case와 대칭):
    // - {X, 'end'}에서 End → 제자리 (이미 라인 끝 주차).
    // - {X, 'start'}에서 End → 라인 끝으로 이동. 단, X가 이미 라인 끝
    //   (X === 라인 끝 경계)이면 제자리.
    // - 착지는 항상 'end' 주차 (라인 끝 문자 우측, phantom end placement 참조).
    if (ctx.cursor.bias === 'end') {
      // 제자리
    } else {
      let endOffset = ctx.getEndKeyOffset(offset);
      // 커서가 경계(마지막 visible 라인 끝)에 있으면 논리 라인이 오버플로
      // 라인이라 그 끝이 숨김 영역에 착지한다 — 경계로 되돌린다. 경계 offset은
      // line-end phantom placement를 참조하므로 커서는 마지막 visible 문자
      // 오른쪽에 그려진다.
      const endKeyMax = ctx.cursorMaxOffset();
      if (endKeyMax !== null && endOffset > endKeyMax) endOffset = endKeyMax;
      ctx.cursor.offset = endOffset;
    }
    ctx.cursor.selection = null;
    ctx.cursor.bias = 'end';
  }
  finishNavigation(ctx);
}

/**
 * Ctrl+ArrowLeft: 이전 단어의 시작 위치로 이동.
 * `_onKeydown`에서 `this._findWordStart`로 소비하던 본문의 모듈 이동판.
 *
 * @param content - textarea plain 콘텐츠
 * @param offset - 현재 커서 offset
 * @returns 이전 단어 시작 offset
 * @throws 없음
 */
export function findWordStart(content: string, offset: number): number {
  if (offset <= 0) return 0;
  let pos = offset;
  while (pos > 0 && /\s/.test(content[pos - 1])) {
    pos--;
  }
  while (pos > 0 && !/\s/.test(content[pos - 1])) {
    pos--;
  }
  return pos;
}

/**
 * Ctrl+ArrowRight: 다음 단어의 시작 위치로 이동.
 * `_onKeydown`에서 `this._findWordEnd`로 소비하던 본문의 모듈 이동판.
 *
 * @param content - textarea plain 콘텐츠
 * @param offset - 현재 커서 offset
 * @returns 다음 단어 시작 offset
 * @throws 없음
 */
export function findWordEnd(content: string, offset: number): number {
  if (offset >= content.length) return content.length;
  let pos = offset;
  while (pos < content.length && !/\s/.test(content[pos])) {
    pos++;
  }
  while (pos < content.length && /\s/.test(content[pos])) {
    pos++;
  }
  return pos;
}