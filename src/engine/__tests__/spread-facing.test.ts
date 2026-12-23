import { describe, expect, it } from "vitest";
import { type DocumentData, type PageData } from "../../types";
import { normalizeDocumentData } from "../document-normalize";
import {
  applyFacingSideConversion,
  applyMasterToPages,
  connectPrimaryTextFlow,
  createMasterPage,
  deleteMasterPage,
  reapplyMasterPreservingContent,
  removeMasterLocalOverrides,
  resolveEdgeMode,
  resolveFacingSide,
  resolveInsertedPageSlotPos,
  resolveMasterSlotMarginsForTarget,
  resolveMasterSpecTargetContext,
  resolvePageSpecTargetContext,
  syncDocumentSpreadMargins,
  toLogicalMarginsAndBleed,
  toPhysicalMarginsAndBleed,
  updateMasterPage,
} from "../index";

const makePage = (id: string, extra: Partial<PageData> = {}): PageData => ({
  id,
  width: 210,
  height: 297,
  paddingTop: 15,
  paddingRight: 10,
  paddingBottom: 15,
  paddingLeft: 20,
  columns: 2,
  gap: 5,
  paragraphStyle: {},
  textStyle: {},
  children: [],
  ...extra,
});

const makeDoc = (pages: PageData[], extra: Partial<DocumentData> = {}): DocumentData => ({
  id: "doc-spread",
  width: 210,
  height: 297,
  paddingTop: 15,
  paddingRight: 10,
  paddingBottom: 15,
  paddingLeft: 20,
  columns: 2,
  gap: 5,
  paragraphStyle: {},
  textStyle: {},
  pages,
  ...extra,
});

describe("spread-facing", () => {
  it("Byte-Identity 회귀: marginOverridden false/undefined 및 마스터 미연결 시 키를 방출하지 않는다", () => {
    const doc = makeDoc(
      [
        makePage("p1", { marginOverridden: false }),
        makePage("p2", { marginOverridden: true }),
        makePage("p3", { masterId: "m-1", marginOverridden: false }),
        makePage("p4", { masterId: "m-1", marginOverridden: true }),
      ],
      {
        masters: [
          {
            id: "m-1",
            prefix: "A",
            name: "기본",
            pages: [makePage("m-slot-0")],
          },
        ],
      },
    );

    const normalized = normalizeDocumentData(doc);
    expect("marginOverridden" in normalized.pages![0]!).toBe(false);
    expect("marginOverridden" in normalized.pages![1]!).toBe(false);
    expect("marginOverridden" in normalized.pages![2]!).toBe(false);
    expect(normalized.pages![3]!.marginOverridden).toBe(true);
  });

  it("resolveEdgeMode & resolveFacingSide: 단면·2면·3면·4면 제본선 방향 판정", () => {
    expect(resolveEdgeMode(undefined)).toBe("physical");
    expect(resolveEdgeMode(1)).toBe("physical");
    expect(resolveEdgeMode(2)).toBe("facing");
    expect(resolveEdgeMode(3)).toBe("facing");

    expect(resolveFacingSide(1, 0)).toBe("single");
    expect(resolveFacingSide(2, 0)).toBe("left");
    expect(resolveFacingSide(2, 1)).toBe("right");
    expect(resolveFacingSide(3, 0)).toBe("left");
    expect(resolveFacingSide(3, 1)).toBe("right");
    expect(resolveFacingSide(3, 2)).toBe("right");
    expect(resolveFacingSide(4, 0)).toBe("left");
    expect(resolveFacingSide(4, 1)).toBe("left");
    expect(resolveFacingSide(4, 2)).toBe("right");
    expect(resolveFacingSide(4, 3)).toBe("right");
  });

  it("toLogicalMarginsAndBleed & toPhysicalMarginsAndBleed: 좌/우 ↔ 안쪽/바깥쪽 왕복 변환", () => {
    const leftPage = makePage("p-left", {
      paddingLeft: 10,
      paddingRight: 20,
      bleedLeft: 3,
      bleedRight: 0,
    });
    const logical = toLogicalMarginsAndBleed(leftPage, "left");
    expect(logical.insideOrLeft).toBe(20);
    expect(logical.outsideOrRight).toBe(10);
    expect(logical.bleedInsideOrLeft).toBe(0);
    expect(logical.bleedOutsideOrRight).toBe(3);

    const physicalRight = toPhysicalMarginsAndBleed(logical, "right");
    expect(physicalRight.paddingLeft).toBe(20);
    expect(physicalRight.paddingRight).toBe(10);
    expect(physicalRight.bleedLeft).toBe(0);
    expect(physicalRight.bleedRight).toBe(3);
  });

  it("무손실 왕복 변환 (1 ↔ 2+): 단면 → 2면 → 단면 복귀 시 여백·도련 완벽 복원", () => {
    const p1 = makePage("p1", { paddingLeft: 20, paddingRight: 10, bleedRight: 3 });
    const p2 = makePage("p2", { paddingLeft: 20, paddingRight: 10, bleedRight: 3 });
    const singleDoc = makeDoc([p1, p2], { spreadPages: 1 });

    const twoUpDoc = syncDocumentSpreadMargins(
      singleDoc,
      { ...singleDoc, spreadPages: 2 },
      { syncDocumentToggleToPages: true },
    );

    // 1면(오른면): L=20, R=10, bleedR=3 유지
    expect(twoUpDoc.pages![0]!.paddingLeft).toBe(20);
    expect(twoUpDoc.pages![0]!.paddingRight).toBe(10);
    expect(twoUpDoc.pages![0]!.bleedLeft).toBeUndefined();
    expect(twoUpDoc.pages![0]!.bleedRight).toBe(3);

    // 2면(왼면): L=10, R=20, bleedL=3 대칭 스왑
    expect(twoUpDoc.pages![1]!.paddingLeft).toBe(10);
    expect(twoUpDoc.pages![1]!.paddingRight).toBe(20);
    expect(twoUpDoc.pages![1]!.bleedLeft).toBe(3);
    expect(twoUpDoc.pages![1]!.bleedRight).toBeUndefined();

    // 다시 단면으로 복귀
    const restoredDoc = syncDocumentSpreadMargins(
      twoUpDoc,
      { ...twoUpDoc, spreadPages: 1 },
      { syncDocumentToggleToPages: true },
    );

    expect(restoredDoc.pages![0]!.paddingLeft).toBe(20);
    expect(restoredDoc.pages![0]!.paddingRight).toBe(10);
    expect(restoredDoc.pages![0]!.bleedRight).toBe(3);
    expect(restoredDoc.pages![1]!.paddingLeft).toBe(20);
    expect(restoredDoc.pages![1]!.paddingRight).toBe(10);
    expect(restoredDoc.pages![1]!.bleedLeft).toBeUndefined();
    expect(restoredDoc.pages![1]!.bleedRight).toBe(3);
  });

  it("syncDocumentSpreadMargins: 마스터 연결 vs marginOverridden vs 독립 페이지", () => {
    const base = makeDoc([], { spreadPages: 2 });
    const { doc: withMaster, createdMasterId } = createMasterPage(base, {
      prefix: "A",
      name: "양면",
      pageCount: 2,
      width: 210,
      height: 297,
      columns: 2,
      gap: 5,
      paddingTop: 15,
      paddingBottom: 15,
      paddingLeft: 25, // inside
      paddingRight: 12, // outside
      bleedLeft: 0, // inside bleed
      bleedRight: 3, // outside bleed
    });

    // createMasterPage 대칭 생성 검증: 슬롯 0(왼면) L=12, R=25, bleedL=3 / 슬롯 1(오른면) L=25, R=12, bleedR=3
    const m = withMaster.masters![0]!;
    expect(m.pages[0]!.paddingLeft).toBe(12);
    expect(m.pages[0]!.paddingRight).toBe(25);
    expect(m.pages[0]!.bleedLeft).toBe(3);
    expect(m.pages[0]!.bleedRight).toBeUndefined();
    expect(m.pages[1]!.paddingLeft).toBe(25);
    expect(m.pages[1]!.paddingRight).toBe(12);
    expect(m.pages[1]!.bleedLeft).toBeUndefined();
    expect(m.pages[1]!.bleedRight).toBe(3);

    // 1면(오른면, 마스터), 2면(왼면, marginOverridden), 3면(오른면, 독립)
    const prevDoc: DocumentData = {
      ...withMaster,
      pages: [
        makePage("p1", { masterId: createdMasterId, paddingLeft: 25, paddingRight: 12, bleedRight: 3 }),
        makePage("p2", {
          masterId: createdMasterId,
          marginOverridden: true,
          paddingLeft: 8, // outside
          paddingRight: 30, // inside
          bleedLeft: 5,
        }),
        makePage("p3", { paddingLeft: 18, paddingRight: 9, bleedRight: 2 }),
      ],
    };

    // slotMode를 'positional'로 변경 → p1은 왼면(0), p2는 오른면(1), p3는 왼면(0)으로 이동
    const nextDoc: DocumentData = { ...prevDoc, slotMode: "positional" };
    const synced = syncDocumentSpreadMargins(prevDoc, nextDoc);

    // p1(마스터 미오버라이드): 왼면 마스터 슬롯 0 상속 (L=12, R=25, bleedL=3)
    expect(synced.pages![0]!.paddingLeft).toBe(12);
    expect(synced.pages![0]!.paddingRight).toBe(25);
    expect(synced.pages![0]!.bleedLeft).toBe(3);
    expect(synced.pages![0]!.bleedRight).toBeUndefined();

    // p2(marginOverridden): 마스터 슬롯 덮어쓰기 대신 자신의 (안쪽=30, 바깥쪽=8) 유지하며 오른면으로 스왑
    expect(synced.pages![1]!.paddingLeft).toBe(30);
    expect(synced.pages![1]!.paddingRight).toBe(8);
    expect(synced.pages![1]!.bleedLeft).toBeUndefined();
    expect(synced.pages![1]!.bleedRight).toBe(5);
    expect(synced.pages![1]!.marginOverridden).toBe(true);

    // p3(독립): 왼면으로 스왑 (L=9, R=18, bleedL=2)
    expect(synced.pages![2]!.paddingLeft).toBe(9);
    expect(synced.pages![2]!.paddingRight).toBe(18);
    expect(synced.pages![2]!.bleedLeft).toBe(2);
    expect(synced.pages![2]!.bleedRight).toBeUndefined();
  });

  it("1면 마스터를 2면 문서에 적용 & reapplyMasterPreservingContent 시 marginOverridden 초기화", () => {
    const base = makeDoc(
      [
        makePage("p1"),
        makePage("p2"),
      ],
      { spreadPages: 2 },
    );
    const { doc: with1Master, createdMasterId } = createMasterPage(base, {
      prefix: "S",
      name: "단면 마스터",
      pageCount: 1,
      width: 210,
      height: 297,
      columns: 2,
      gap: 5,
      paddingLeft: 24,
      paddingRight: 10,
      bleedRight: 3,
    });

    const applied = applyMasterToPages(with1Master, ["p1", "p2"], createdMasterId);
    // p1(오른면): L=24, R=10, bleedR=3
    expect(applied.pages![0]!.paddingLeft).toBe(24);
    expect(applied.pages![0]!.paddingRight).toBe(10);
    expect(applied.pages![0]!.bleedRight).toBe(3);
    // p2(왼면): L=10, R=24, bleedL=3
    expect(applied.pages![1]!.paddingLeft).toBe(10);
    expect(applied.pages![1]!.paddingRight).toBe(24);
    expect(applied.pages![1]!.bleedLeft).toBe(3);

    // p2에 marginOverridden 설정 후 reapplyMasterPreservingContent 실행
    const overriddenDoc: DocumentData = {
      ...applied,
      pages: [
        applied.pages![0]!,
        { ...applied.pages![1]!, paddingLeft: 5, paddingRight: 5, marginOverridden: true },
      ],
    };
    const { doc: reapplied } = reapplyMasterPreservingContent(overriddenDoc, ["p2"], {
      syncPageGeometry: true,
    });
    expect(reapplied.pages![1]!.marginOverridden).toBeUndefined();
    expect(reapplied.pages![1]!.paddingLeft).toBe(10);
    expect(reapplied.pages![1]!.paddingRight).toBe(24);
  });

  it("resolveInsertedPageSlotPos & resolveMasterSlotMarginsForTarget", () => {
    const pages = [makePage("p1")];
    const info = resolveInsertedPageSlotPos({
      pages,
      spreadPages: 2,
      activePageId: "p1",
    });
    expect(info.effectivePageNumber).toBe(2);
    expect(info.slotPos).toBe(0);
    expect(info.facingSide).toBe("left");

    const singleSame = applyFacingSideConversion(pages[0]!, "single", "right");
    expect(singleSame).toBe(pages[0]);

    const { doc } = createMasterPage(makeDoc([]), {
      prefix: "A",
      name: "2면",
      pageCount: 2,
      width: 210,
      height: 297,
      columns: 2,
      gap: 5,
      paddingLeft: 22,
      paddingRight: 11,
    });
    const m = doc.masters![0]!;
    // 단면 문서에 2면 마스터 슬롯 0(왼면)을 적용하면 canonical single(L=22, R=11)로 정규화
    const normalizedForSingle = resolveMasterSlotMarginsForTarget(m, 0, 1);
    expect(normalizedForSingle?.paddingLeft).toBe(22);
    expect(normalizedForSingle?.paddingRight).toBe(11);
  });

  it("resolveInsertedPageSlotPos: position 4종의 착지 슬롯 예측 (D-05)", () => {
    // spread=2: 유효 번호 홀수 → pos 1(오른면), 짝수 → pos 0(왼면)
    const pages = [makePage("p1"), makePage("p2")];

    // start: 착지 인덱스 0 → 유효 번호 1 → 오른면
    const start = resolveInsertedPageSlotPos({
      pages, spreadPages: 2, activePageId: "p2", position: "start",
    });
    expect(start.effectivePageNumber).toBe(1);
    expect(start.slotPos).toBe(1);
    expect(start.facingSide).toBe("right");

    // end: 착지 인덱스 2 → 유효 번호 3 → 오른면
    const end = resolveInsertedPageSlotPos({
      pages, spreadPages: 2, activePageId: "p1", position: "end",
    });
    expect(end.effectivePageNumber).toBe(3);
    expect(end.slotPos).toBe(1);
    expect(end.facingSide).toBe("right");

    // before-active(p2 앞): 착지 인덱스 1 → 유효 번호 2 → 왼면
    const before = resolveInsertedPageSlotPos({
      pages, spreadPages: 2, activePageId: "p2", position: "before-active",
    });
    expect(before.effectivePageNumber).toBe(2);
    expect(before.slotPos).toBe(0);
    expect(before.facingSide).toBe("left");

    // after-active(p1 뒤): 착지 인덱스 1 → 유효 번호 2 → 왼면 (기존 기본값 보존)
    const after = resolveInsertedPageSlotPos({
      pages, spreadPages: 2, activePageId: "p1",
    });
    expect(after.effectivePageNumber).toBe(2);
    expect(after.slotPos).toBe(0);
    expect(after.facingSide).toBe("left");
  });

  it("resolveInsertedPageSlotPos: position 폴백 — 앵커 null·무효 (D-05)", () => {
    const pages = [makePage("p1"), makePage("p2")];

    // after-active + null 앵커 → 끝(유효 3, 오른면)
    const afterNull = resolveInsertedPageSlotPos({
      pages, spreadPages: 2, activePageId: null,
    });
    expect(afterNull.effectivePageNumber).toBe(3);
    expect(afterNull.slotPos).toBe(1);

    // after-active + 무효 앵커 → 끝
    const afterBad = resolveInsertedPageSlotPos({
      pages, spreadPages: 2, activePageId: "missing", position: "after-active",
    });
    expect(afterBad.effectivePageNumber).toBe(3);
    expect(afterBad.slotPos).toBe(1);

    // before-active + null/무효 앵커 → 처음(유효 1, 오른면)
    const beforeNull = resolveInsertedPageSlotPos({
      pages, spreadPages: 2, activePageId: null, position: "before-active",
    });
    expect(beforeNull.effectivePageNumber).toBe(1);
    expect(beforeNull.slotPos).toBe(1);
    const beforeBad = resolveInsertedPageSlotPos({
      pages, spreadPages: 2, activePageId: "missing", position: "before-active",
    });
    expect(beforeBad.effectivePageNumber).toBe(1);
    expect(beforeBad.slotPos).toBe(1);

    // 빈 문서: 모든 auto 위치의 착지 인덱스는 0 → 유효 1, 오른면
    for (const position of ["after-active", "before-active", "start", "end"] as const) {
      const empty = resolveInsertedPageSlotPos({
        pages: [], spreadPages: 2, activePageId: null, position,
      });
      expect(empty.effectivePageNumber).toBe(1);
      expect(empty.slotPos).toBe(1);
      expect(empty.facingSide).toBe("right");
    }
  });

  it("resolveInsertedPageSlotPos: explicit 면번호 지정 시 position을 무시한다 (D-05/D-06)", () => {
    // p1(1), p2(2), p3(3), p5(5) — explicit 4는 3과 5 사이 착지(인덱스 3)
    const pages = [
      makePage("p1", { pageNumber: 1 }),
      makePage("p2", { pageNumber: 2 }),
      makePage("p3", { pageNumber: 3 }),
      makePage("p5", { pageNumber: 5 }),
    ];
    for (const position of ["after-active", "before-active", "start", "end"] as const) {
      const info = resolveInsertedPageSlotPos({
        pages, spreadPages: 2, activePageId: "p1", requestedPageNumber: 4, position,
      });
      // 착지 유효 번호는 4 → spread=2에서 짝수 → 왼면(pos 0)
      expect(info.effectivePageNumber).toBe(4);
      expect(info.slotPos).toBe(0);
      expect(info.facingSide).toBe("left");
    }
  });

  it("updateMasterPage: 2면 마스터 대칭 갱신, 1→2면 확장, marginOverridden 보호, delete/removeLocalOverrides", () => {
    const base = makeDoc(
      [
        makePage("p1"),
        makePage("p2"),
      ],
      { spreadPages: 2 },
    );

    const { doc: with1Master, createdMasterId } = createMasterPage(base, {
      prefix: "A",
      name: "단면",
      pageCount: 1,
      width: 210,
      height: 297,
      columns: 2,
      gap: 5,
      paddingLeft: 24,
      paddingRight: 10,
    });

    let doc = applyMasterToPages(with1Master, ["p1", "p2"], createdMasterId);
    // p2에 로컬 여백 오버라이드 설정
    doc = {
      ...doc,
      pages: doc.pages!.map((p) =>
        p.id === "p2" ? { ...p, paddingLeft: 7, paddingRight: 30, marginOverridden: true } : p,
      ),
    };

    // 1면 → 2면 확장 + columns 변경 + 여백 변경
    const updated = updateMasterPage(doc, createdMasterId, {
      pageCount: 2,
      geometry: { columns: 3, paddingLeft: 26, paddingRight: 12 },
      syncConnectedPages: true,
    });

    const master = updated.masters![0]!;
    expect(master.pages).toHaveLength(2);
    // 슬롯 0(왼면): L=12, R=26 / 슬롯 1(오른면): L=26, R=12
    expect(master.pages[0]!.paddingLeft).toBe(12);
    expect(master.pages[0]!.paddingRight).toBe(26);
    expect(master.pages[1]!.paddingLeft).toBe(26);
    expect(master.pages[1]!.paddingRight).toBe(12);

    // p1(미오버라이드, 오른면): columns=3 및 L=26, R=12 동기화
    expect(updated.pages![0]!.columns).toBe(3);
    expect(updated.pages![0]!.paddingLeft).toBe(26);
    expect(updated.pages![0]!.paddingRight).toBe(12);

    // p2(marginOverridden=true, 왼면): columns=3는 동기화되지만 로컬 여백(L=7, R=30)은 보호!
    expect(updated.pages![1]!.columns).toBe(3);
    expect(updated.pages![1]!.paddingLeft).toBe(7);
    expect(updated.pages![1]!.paddingRight).toBe(30);
    expect(updated.pages![1]!.marginOverridden).toBe(true);

    // removeMasterLocalOverrides: p2의 marginOverridden 제거 및 마스터 슬롯 0(왼면) 여백 복원
    const cleared = removeMasterLocalOverrides(updated, ["p2"]);
    expect(cleared.pages![1]!.marginOverridden).toBeUndefined();
    expect(cleared.pages![1]!.paddingLeft).toBe(12);
    expect(cleared.pages![1]!.paddingRight).toBe(26);

    // deleteMasterPage: 마스터 삭제 시 marginOverridden 고아 필드 제거
    const withOverride = {
      ...cleared,
      pages: cleared.pages!.map((p) => (p.id === "p1" ? { ...p, marginOverridden: true } : p)),
    };
    const deleted = deleteMasterPage(withOverride, createdMasterId);
    expect(deleted.pages![0]!.masterId).toBeUndefined();
    expect("marginOverridden" in deleted.pages![0]!).toBe(false);
  });

  it("connectPrimaryTextFlow(autoAddPages): 추가된 페이지들이 착지 면 방향에 맞춰 대칭 여백을 갖는다", () => {
    const base = makeDoc([], { spreadPages: 2 });
    const { doc: withMaster, createdMasterId } = createMasterPage(base, {
      prefix: "A",
      name: "본문",
      pageCount: 2,
      width: 210,
      height: 297,
      columns: 1,
      gap: 0,
      paddingLeft: 25,
      paddingRight: 10,
      bleedLeft: 0,
      bleedRight: 3,
    });
    withMaster.masters![0]!.pages[0]!.children = [
      {
        id: "mf-0",
        type: "frame",
        position: "absolute",
        left: 10,
        top: 10,
        width: 175,
        height: 200,
        primaryFlow: "text",
        children: {
          type: "text-frame",
          content: "",
          column: [175],
          gap: [],
          paragraphStyle: {},
          textStyle: {},
        },
      },
    ];
    withMaster.masters![0]!.pages[1]!.children = [
      {
        id: "mf-1",
        type: "frame",
        position: "absolute",
        left: 25,
        top: 10,
        width: 175,
        height: 200,
        primaryFlow: "text",
        children: {
          type: "text-frame",
          content: "",
          column: [175],
          gap: [],
          paragraphStyle: {},
          textStyle: {},
        },
      },
    ];

    const doc = applyMasterToPages(
      { ...withMaster, pages: [makePage("p1"), makePage("p2")] },
      ["p1", "p2"],
      createdMasterId,
    );
    const res = connectPrimaryTextFlow(doc, ["p1", "p2"], { autoAddPages: 2 });
    expect(res.addedPageIds).toHaveLength(2);
    // p3(3면, 오른면): L=25, R=10, bleedR=3
    expect(res.doc.pages![2]!.paddingLeft).toBe(25);
    expect(res.doc.pages![2]!.paddingRight).toBe(10);
    expect(res.doc.pages![2]!.bleedRight).toBe(3);
    // p4(4면, 왼면): L=10, R=25, bleedL=3
    expect(res.doc.pages![3]!.paddingLeft).toBe(10);
    expect(res.doc.pages![3]!.paddingRight).toBe(25);
    expect(res.doc.pages![3]!.bleedLeft).toBe(3);
  });

  it("Bug 2·3·4·6 회귀: 2→4면 확장, pageCount+columns 동반 변경, applyMasterToPages(null), resolvePageSpecTargetContext", () => {
    const base = makeDoc([makePage("p1"), makePage("p2")], { spreadPages: 2 });
    const { doc: with2Master, createdMasterId } = createMasterPage(base, {
      prefix: "A",
      name: "양면",
      pageCount: 2,
      width: 210,
      height: 297,
      columns: 2,
      gap: 5,
      paddingLeft: 26,
      paddingRight: 12,
      bleedLeft: 0,
      bleedRight: 3,
    });
    const doc = applyMasterToPages(with2Master, ["p1", "p2"], createdMasterId);

    // Bug 3: 2면 → 4면 확장 시 새 슬롯 2, 3(오른면)이 L=26, R=12로 유지되어야 함
    const expanded4 = updateMasterPage(doc, createdMasterId, { pageCount: 4 });
    const m4 = expanded4.masters![0]!;
    expect(m4.pages).toHaveLength(4);
    expect(m4.pages[2]!.paddingLeft).toBe(26);
    expect(m4.pages[2]!.paddingRight).toBe(12);
    expect(m4.pages[3]!.paddingLeft).toBe(26);
    expect(m4.pages[3]!.paddingRight).toBe(12);

    // Bug 2: MasterPageDialog처럼 geometry: { columns, gap }와 pageCount: 1 동시 변경 시
    // 기존 왼면(slot 0: L=12, R=26)이 canonical single(L=26, R=12)로 정규화되어 p1(오른면)=26/12, p2(왼면)=12/26 유지
    const shrunk1 = updateMasterPage(doc, createdMasterId, {
      pageCount: 1,
      geometry: { columns: 3, gap: 4 },
      syncConnectedPages: true,
    });
    expect(shrunk1.pages![0]!.columns).toBe(3);
    expect(shrunk1.pages![0]!.paddingLeft).toBe(26);
    expect(shrunk1.pages![0]!.paddingRight).toBe(12);
    expect(shrunk1.pages![1]!.paddingLeft).toBe(12);
    expect(shrunk1.pages![1]!.paddingRight).toBe(26);

    // Bug 4: 혼합 선택(p1 오른면 + p2 왼면) 시 resolvePageSpecTargetContext는 previewFacingSide='single'
    const mixedCtx = resolvePageSpecTargetContext(doc, ["p1", "p2"]);
    expect(mixedCtx?.edgeMode).toBe("facing");
    expect(mixedCtx?.previewFacingSide).toBe("single");
    const masterAllCtx = resolveMasterSpecTargetContext(doc, createdMasterId);
    expect(masterAllCtx?.edgeMode).toBe("facing");
    expect(masterAllCtx?.previewFacingSide).toBe("single");

    // Bug 6: applyMasterToPages(doc, ids, null, { clearOverrides: false }) 시에도 marginOverridden 제거
    const withOverridden = {
      ...doc,
      pages: doc.pages!.map((p) => (p.id === "p1" ? { ...p, marginOverridden: true } : p)),
    };
    const detached = applyMasterToPages(withOverridden, ["p1"], null, { clearOverrides: false });
    expect("masterId" in detached.pages![0]!).toBe(false);
    expect("marginOverridden" in detached.pages![0]!).toBe(false);
  });

  it("PageEngine.extractData: marginOverridden false 및 마스터 미연결 시 키를 방출하지 않는다", async () => {
    const { PageEngine } = await import("../page-engine");
    const mockFontLoader = { loadFont: async () => false, getFont: () => undefined } as unknown as Parameters<typeof PageEngine.create>[1];
    const mockColorRegistry = { resolve: () => "#000000" } as unknown as Parameters<typeof PageEngine.create>[2];

    const engineFalse = PageEngine.create(
      makePage("pe-1", { masterId: "m-1", marginOverridden: false }),
      mockFontLoader,
      mockColorRegistry,
      1,
    );
    expect("marginOverridden" in engineFalse.extractData).toBe(false);

    const engineTrue = PageEngine.create(
      makePage("pe-2", { masterId: "m-1", marginOverridden: true }),
      mockFontLoader,
      mockColorRegistry,
      1,
    );
    expect(engineTrue.extractData.marginOverridden).toBe(true);
  });

  it("spreadPages: 3 및 4에서 slotMode/페이지 순서 변경 시 제본선 방향에 맞춰 대칭 동기화한다", () => {
    // 3면 펼침, slotMode='positional': pos 0(left), pos 1(right), pos 2(right)
    const p1 = makePage("p1", { paddingLeft: 20, paddingRight: 10, bleedRight: 3 });
    const p2 = makePage("p2", { paddingLeft: 20, paddingRight: 10, bleedRight: 3 });
    const p3 = makePage("p3", { paddingLeft: 20, paddingRight: 10, bleedRight: 3 });
    const singleDoc = makeDoc([p1, p2, p3], { spreadPages: 1 });

    const threeUp = syncDocumentSpreadMargins(
      singleDoc,
      { ...singleDoc, spreadPages: 3, slotMode: "positional" },
      { syncDocumentToggleToPages: true },
    );
    // pos 0('left'): 스왑 → L=10, R=20, bleedL=3
    expect(threeUp.pages![0]!.paddingLeft).toBe(10);
    expect(threeUp.pages![0]!.paddingRight).toBe(20);
    expect(threeUp.pages![0]!.bleedLeft).toBe(3);
    // pos 1, 2('right'): 유지 → L=20, R=10, bleedR=3
    expect(threeUp.pages![1]!.paddingLeft).toBe(20);
    expect(threeUp.pages![2]!.paddingLeft).toBe(20);

    // 4면 펼침, slotMode='positional': pos 0,1('left'), pos 2,3('right')
    const p4 = makePage("p4", { paddingLeft: 20, paddingRight: 10, bleedRight: 3 });
    const fourUp = syncDocumentSpreadMargins(
      { ...singleDoc, pages: [p1, p2, p3, p4] },
      { ...singleDoc, spreadPages: 4, slotMode: "positional", pages: [p1, p2, p3, p4] },
      { syncDocumentToggleToPages: true },
    );
    expect(fourUp.pages![0]!.paddingLeft).toBe(10);
    expect(fourUp.pages![1]!.paddingLeft).toBe(10);
    expect(fourUp.pages![2]!.paddingLeft).toBe(20);
    expect(fourUp.pages![3]!.paddingLeft).toBe(20);
  });
});
