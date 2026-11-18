/**
 * 페이지 배열에서 각 페이지의 유효 면 번호(1-based)를 해석한다.
 *
 * 배열 순서를 따라 순회하며:
 * - explicit(`pageNumber` 지정): 그 값을 유효 번호로 삼고, 커서를 `값 + 1` 이상으로 이동.
 * - auto(`pageNumber` 미지정): 커서 값을 유효 번호로 삼고 커서를 1 증가.
 *
 * 배열 순서가 항상 유지되며, explicit 번호는 공백(gap)을 만들 수 있다.
 * auto 페이지에는 번호를 쓰지 않으므로 저장 데이터에 영향을 주지 않는 순수 해석 함수다.
 *
 * @param pages - `{ id, pageNumber }` 배열 (문서 배열 순서)
 * @returns 입력과 같은 순서·길이의 유효 번호 배열
 * @throws 없음 — 입력 배열이 비어 있으면 빈 배열
 *
 * @example
 * resolvePageEffectiveNumbers([
 *   { id: 'a', pageNumber: undefined },  // auto → 1
 *   { id: 'b', pageNumber: 5 },          // explicit → 5 (next=6)
 *   { id: 'c', pageNumber: undefined },  // auto → 6
 * ]); // → [1, 5, 6]
 */
export const resolvePageEffectiveNumbers = (
  pages: ReadonlyArray<{ id: string; pageNumber?: number }>,
): number[] => {
  let next = 1;
  return pages.map((page) => {
    if (page.pageNumber === undefined) return next++;
    const eff = Math.max(1, Math.floor(page.pageNumber));
    next = Math.max(next, eff + 1);
    return eff;
  });
};
