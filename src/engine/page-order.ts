/**
 * 페이지 배열에서 각 페이지의 유효 면 번호(1-based)를 해석한다.
 *
 * 문서 배열 순서를 따라 순회하며 유효 번호를 배정한다:
 * 1. 첫 페이지가 auto면 1부터, explicit이면 그 번호부터 시작한다.
 * 2. 배치 순서는 문서 배열 순서다(정렬하지 않는다).
 * 3. auto(`pageNumber` 미지정): 앞 페이지 바로 뒷 순번(커서)을 쓴다.
 * 4. explicit(`pageNumber` 지정): 그 번호를 쓴다 — 중간이 비어도(gap) 그대로
 *    배치한다. 단, 그 번호를 앞 페이지가 이미 점유했으면(중복) null 처리로
 *    앞 페이지 뒷 순번을 쓴다(앞 페이지 우선권).
 * 5. 문서 순서상 뒤 페이지가 번호를 지정했다는 이유로 앞으로 갈 수 없다 —
 *    지정 번호가 현재 커서보다 작으면(역행) null 처리한다.
 *
 * 결과 유효 번호는 항상 비감소(non-decreasing)하고 중복이 없다. auto 페이지에는
 * 번호를 쓰지 않으므로 저장 데이터를 바꾸지 않는 순수 해석 함수다.
 *
 * @param pages - `{ id, pageNumber }` 배열 (문서 배열 순서)
 * @param options - 옵션. `startNumber`(기본 1)는 첫 auto 페이지/커서 시작 번호를
 *   바꾼다. 북 컨텍스트에서 문서 시작 번호를 주입할 때 사용한다.
 * @returns 입력과 같은 순서·길이의 유효 번호 배열
 * @throws 없음 — 입력 배열이 비어 있으면 빈 배열
 *
 * @example
 * resolvePageEffectiveNumbers([
 *   { id: 'a', pageNumber: undefined },  // auto → 1
 *   { id: 'b', pageNumber: 5 },          // explicit → 5 (gap 허용)
 *   { id: 'c', pageNumber: undefined },  // auto → 6
 * ]); // → [1, 5, 6]
 *
 * resolvePageEffectiveNumbers([
 *   { id: 'a', pageNumber: 5 },
 *   { id: 'b', pageNumber: 5 },          // 중복 → null 처리 → 6
 * ]); // → [5, 6]
 *
 * resolvePageEffectiveNumbers([
 *   { id: 'a', pageNumber: 10 },
 *   { id: 'b', pageNumber: 5 },          // 역행 → null 처리 → 11
 * ]); // → [10, 11]
 *
 * resolvePageEffectiveNumbers([
 *   { id: 'a' },
 *   { id: 'b' },
 * ], { startNumber: 4 }); // → [4, 5]
 */
export const resolvePageEffectiveNumbers = (
  pages: ReadonlyArray<{ id: string; pageNumber?: number }>,
  options?: { startNumber?: number },
): number[] => {
  const startNumber = options?.startNumber;
  let next =
    startNumber !== undefined && Number.isFinite(startNumber)
      ? Math.max(1, Math.floor(startNumber))
      : 1;
  return pages.map((page) => {
    if (page.pageNumber === undefined) return next++;
    const requested = Math.max(1, Math.floor(page.pageNumber));
    // 규칙 4b·5: 지정 번호가 앞 페이지가 점유했거나(중복) 역행이면 null 처리 —
    // 앞 페이지 바로 뒷 순번을 쓴다(앞 페이지 우선권).
    if (requested < next) return next++;
    next = requested + 1;
    return requested;
  });
};

/**
 * 페이지 배열에서 각 페이지의 유효 섹션 이름(전방 상속)을 해석한다.
 *
 * 규칙:
 * 1. 문서 배열 순서대로 순회하며 `currentSection = ''`에서 시작한다.
 * 2. 페이지에 비어 있지 않은 `sectionName`이 지정되어 있으면 `currentSection = page.sectionName.trim()`으로 갱신한다.
 * 3. 이후 `sectionName`이 미지정(`undefined`)인 페이지들은 직전 `currentSection`을 그대로 상속한다.
 *
 * @param pages - `{ id, sectionName? }` 배열 (문서 배열 순서)
 * @returns 입력과 같은 순서·길이의 유효 섹션 이름 배열 (미지정 구간은 `''`)
 */
export const resolvePageEffectiveSections = (
  pages: ReadonlyArray<{ id: string; sectionName?: string }>,
): string[] => {
  let current = '';
  return pages.map((page) => {
    if (typeof page.sectionName === 'string' && page.sectionName.trim().length > 0) {
      current = page.sectionName.trim();
    }
    return current;
  });
};
