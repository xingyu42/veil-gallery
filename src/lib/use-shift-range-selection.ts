"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

export interface ShiftSelectionState<T extends string | number> {
  selectedIds: ReadonlySet<T>;
  anchorId: T | null;
}

export function createEmptySelection<
  T extends string | number,
>(): ShiftSelectionState<T> {
  return {
    selectedIds: new Set<T>(),
    anchorId: null,
  };
}

export function applySingleToggle<T extends string | number>(
  state: ShiftSelectionState<T>,
  id: T,
  selectableIds: readonly T[]
): ShiftSelectionState<T> {
  if (!selectableIds.includes(id)) {
    return state;
  }
  const next = new Set(state.selectedIds);
  if (next.has(id)) {
    next.delete(id);
  } else {
    next.add(id);
  }
  return {
    selectedIds: next,
    anchorId: id,
  };
}

export function applyShiftRangeSelect<T extends string | number>(
  state: ShiftSelectionState<T>,
  targetId: T,
  orderedIds: readonly T[],
  selectableSet?: ReadonlySet<T>
): ShiftSelectionState<T> {
  const isSelectable = (id: T) =>
    selectableSet ? selectableSet.has(id) : orderedIds.includes(id);

  if (!isSelectable(targetId)) {
    return state;
  }

  if (state.anchorId === null) {
    return applySingleToggle(
      state,
      targetId,
      selectableSet ? [...selectableSet] : orderedIds
    );
  }

  const startIndex = orderedIds.indexOf(state.anchorId);
  const endIndex = orderedIds.indexOf(targetId);
  if (startIndex === -1 || endIndex === -1) {
    return applySingleToggle(
      state,
      targetId,
      selectableSet ? [...selectableSet] : orderedIds
    );
  }

  const shouldSelect = state.selectedIds.has(state.anchorId);
  const low = Math.min(startIndex, endIndex);
  const high = Math.max(startIndex, endIndex);
  const next = new Set(state.selectedIds);

  for (let i = low; i <= high; i += 1) {
    const id = orderedIds[i];
    if (id === undefined || !isSelectable(id)) continue;
    if (shouldSelect) {
      next.add(id);
    } else {
      next.delete(id);
    }
  }

  return {
    selectedIds: next,
    anchorId: state.anchorId,
  };
}

export function applyToggleAllPage<T extends string | number>(
  state: ShiftSelectionState<T>,
  selectableIds: readonly T[]
): ShiftSelectionState<T> {
  if (selectableIds.length === 0) {
    return createEmptySelection<T>();
  }

  const allAlreadySelected = selectableIds.every((id) =>
    state.selectedIds.has(id)
  );
  if (allAlreadySelected) {
    return createEmptySelection<T>();
  }

  return {
    selectedIds: new Set(selectableIds),
    anchorId: selectableIds[0] ?? null,
  };
}

export function reconcileSelection<T extends string | number>(
  state: ShiftSelectionState<T>,
  visibleSelectableIds: readonly T[]
): ShiftSelectionState<T> {
  if (state.selectedIds.size === 0 && state.anchorId === null) {
    return state;
  }
  const visibleSet = new Set(visibleSelectableIds);
  let changed = false;
  const next = new Set<T>();
  for (const id of state.selectedIds) {
    if (visibleSet.has(id)) {
      next.add(id);
    } else {
      changed = true;
    }
  }
  const nextAnchor =
    state.anchorId !== null && visibleSet.has(state.anchorId)
      ? state.anchorId
      : null;
  if (!changed && nextAnchor === state.anchorId) {
    return state;
  }
  return {
    selectedIds: next,
    anchorId: nextAnchor,
  };
}

export function preventShiftTextSelection(event: {
  shiftKey?: boolean;
  preventDefault?: () => void;
}): void {
  if (event.shiftKey) {
    event.preventDefault?.();
  }
}

export interface UseShiftRangeSelectionOptions<T extends string | number> {
  orderedIds: readonly T[];
  selectableIds?: readonly T[];
  resetKey: string;
}

export interface UseShiftRangeSelectionResult<T extends string | number> {
  selectedIds: ReadonlySet<T>;
  selectedCount: number;
  totalSelectable: number;
  allSelected: boolean;
  someSelected: boolean;
  isSelected: (id: T) => boolean;
  toggleItem: (id: T, shiftKey: boolean) => void;
  toggleAll: () => void;
  selectOnly: (ids: readonly T[]) => void;
  clear: () => void;
}

export function useShiftRangeSelection<T extends string | number>({
  orderedIds,
  selectableIds,
  resetKey,
}: UseShiftRangeSelectionOptions<T>): UseShiftRangeSelectionResult<T> {
  const effectiveSelectableIds = selectableIds ?? orderedIds;
  const selectableSet = useMemo(
    () => new Set(effectiveSelectableIds),
    [effectiveSelectableIds]
  );

  const [state, setState] = useState<ShiftSelectionState<T>>(() =>
    createEmptySelection<T>()
  );
  const lastResetKeyRef = useRef(resetKey);

  useEffect(() => {
    if (lastResetKeyRef.current !== resetKey) {
      lastResetKeyRef.current = resetKey;
      setState((prev) =>
        prev.selectedIds.size === 0 && prev.anchorId === null
          ? prev
          : createEmptySelection<T>()
      );
      return;
    }
    setState((prev) => reconcileSelection(prev, effectiveSelectableIds));
  }, [effectiveSelectableIds, resetKey]);

  const toggleItem = useCallback(
    (id: T, shiftKey: boolean) => {
      if (shiftKey && typeof window !== "undefined") {
        window.getSelection?.()?.removeAllRanges();
      }
      setState((prev) =>
        shiftKey
          ? applyShiftRangeSelect(prev, id, orderedIds, selectableSet)
          : applySingleToggle(prev, id, effectiveSelectableIds)
      );
    },
    [effectiveSelectableIds, orderedIds, selectableSet]
  );

  const toggleAll = useCallback(() => {
    setState((prev) => applyToggleAllPage(prev, effectiveSelectableIds));
  }, [effectiveSelectableIds]);

  const selectOnly = useCallback(
    (ids: readonly T[]) => {
      const next = new Set<T>();
      for (const id of ids) {
        if (selectableSet.has(id)) {
          next.add(id);
        }
      }
      const first = next.values().next();
      setState({
        selectedIds: next,
        anchorId: first.done ? null : first.value,
      });
    },
    [selectableSet]
  );

  const clear = useCallback(() => {
    setState(createEmptySelection<T>());
  }, []);

  const isSelected = useCallback(
    (id: T) => state.selectedIds.has(id),
    [state.selectedIds]
  );

  const selectedCount = state.selectedIds.size;
  const totalSelectable = effectiveSelectableIds.length;
  const allSelected =
    totalSelectable > 0 &&
    effectiveSelectableIds.every((id) => state.selectedIds.has(id));
  const someSelected = selectedCount > 0 && !allSelected;

  return {
    selectedIds: state.selectedIds,
    selectedCount,
    totalSelectable,
    allSelected,
    someSelected,
    isSelected,
    toggleItem,
    toggleAll,
    selectOnly,
    clear,
  };
}
