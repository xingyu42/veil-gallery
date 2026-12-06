import { describe, expect, it, vi } from "vitest";
import {
  applyShiftRangeSelect,
  applySingleToggle,
  applyToggleAllPage,
  createEmptySelection,
  preventShiftTextSelection,
  reconcileSelection,
} from "@/lib/use-shift-range-selection";

describe("shift-range selection pure state transitions", () => {
  const orderedIds = [101, 102, 103, 104, 105] as const;

  it("toggles single items and updates the anchor id", () => {
    let state = createEmptySelection<number>();
    expect(state.selectedIds.size).toBe(0);
    expect(state.anchorId).toBeNull();

    state = applySingleToggle(state, 102, orderedIds);
    expect([...state.selectedIds]).toEqual([102]);
    expect(state.anchorId).toBe(102);

    state = applySingleToggle(state, 104, orderedIds);
    expect([...state.selectedIds]).toEqual([102, 104]);
    expect(state.anchorId).toBe(104);

    // Toggling an already selected item removes it and updates anchor
    state = applySingleToggle(state, 102, orderedIds);
    expect([...state.selectedIds]).toEqual([104]);
    expect(state.anchorId).toBe(102);
  });

  it("ignores single toggle on non-selectable items", () => {
    const selectable = [102, 103, 104];
    const state = applySingleToggle(createEmptySelection<number>(), 101, selectable);
    expect(state.selectedIds.size).toBe(0);
    expect(state.anchorId).toBeNull();
  });

  it("selects forward and reverse ranges with Shift while skipping non-selectable items", () => {
    // Select anchor 102, then Shift-click 105 (forward) while 103 is protected/unselectable
    const selectable = new Set([101, 102, 104, 105]);
    let state = applySingleToggle(
      createEmptySelection<number>(),
      102,
      [...selectable]
    );
    state = applyShiftRangeSelect(state, 105, orderedIds, selectable);
    expect([...state.selectedIds].sort((a, b) => a - b)).toEqual([102, 104, 105]);

    // Reverse range: select anchor 104, then Shift-click 101
    let reverse = applySingleToggle(
      createEmptySelection<number>(),
      104,
      [...selectable]
    );
    reverse = applyShiftRangeSelect(reverse, 101, orderedIds, selectable);
    expect([...reverse.selectedIds].sort((a, b) => a - b)).toEqual([101, 102, 104]);
  });

  it("deselects a range when anchor itself was deselected before Shift-clicking", () => {
    let state = applyToggleAllPage(createEmptySelection<number>(), orderedIds);
    // Deselect 102 -> anchor becomes 102 (unselected)
    state = applySingleToggle(state, 102, orderedIds);
    expect(state.selectedIds.has(102)).toBe(false);

    // Shift-click 104 -> deselects [102, 103, 104]
    state = applyShiftRangeSelect(state, 104, orderedIds, new Set(orderedIds));
    expect([...state.selectedIds].sort((a, b) => a - b)).toEqual([101, 105]);
  });

  it("falls back to single toggle when Shift-clicking without an active anchor", () => {
    const state = applyShiftRangeSelect(
      createEmptySelection<number>(),
      103,
      orderedIds,
      new Set(orderedIds)
    );
    expect([...state.selectedIds]).toEqual([103]);
    expect(state.anchorId).toBe(103);
  });

  it("toggles all selectable items on the current page and clears when already all selected", () => {
    const selectable = [102, 104, 105];
    let state = applyToggleAllPage(createEmptySelection<number>(), selectable);
    expect([...state.selectedIds]).toEqual([102, 104, 105]);
    expect(state.anchorId).toBe(102);

    // Calling again when all selectable are selected clears everything
    state = applyToggleAllPage(state, selectable);
    expect(state.selectedIds.size).toBe(0);
    expect(state.anchorId).toBeNull();
  });

  it("reconciles selection when page items change and drops stale ids and anchor", () => {
    let state = applyToggleAllPage(createEmptySelection<number>(), [101, 102, 103]);
    state = reconcileSelection(state, [102, 104]);
    expect([...state.selectedIds]).toEqual([102]);
    expect(state.anchorId).toBeNull();
  });

  it("prevents browser text selection on Shift+mousedown without blocking normal clicks", () => {
    const preventDefault = vi.fn();
    preventShiftTextSelection({ shiftKey: false, preventDefault });
    expect(preventDefault).not.toHaveBeenCalled();

    preventShiftTextSelection({ shiftKey: true, preventDefault });
    expect(preventDefault).toHaveBeenCalledTimes(1);
  });
});
