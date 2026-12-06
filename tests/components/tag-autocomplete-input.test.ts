import {
  createElement,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TagItem } from "@/lib/types";

interface HookSlot<T = unknown> {
  value: T;
  setter?: (action: T | ((prev: T) => T)) => void;
}

interface MemoSlot<T = unknown> {
  value: T;
  deps: readonly unknown[] | undefined;
}

interface EffectSlot {
  deps: readonly unknown[] | undefined;
  cleanup?: (() => void) | void;
  create: () => (() => void) | void;
  dirty: boolean;
}

const harness = vi.hoisted(() => ({
  enabled: false,
  stateSlots: [] as HookSlot[],
  stateCursor: 0,
  refSlots: [] as Array<{ current: unknown }>,
  refCursor: 0,
  memoSlots: [] as MemoSlot[],
  memoCursor: 0,
  passiveEffects: [] as EffectSlot[],
  passiveCursor: 0,
  idCursor: 0,
  needsRerender: false,
}));

function depsChanged(
  prev: readonly unknown[] | undefined,
  next: readonly unknown[] | undefined
): boolean {
  if (!prev || !next) return true;
  if (prev.length !== next.length) return true;
  for (let i = 0; i < next.length; i += 1) {
    if (!Object.is(prev[i], next[i])) return true;
  }
  return false;
}

vi.mock("react", async (importOriginal) => {
  const original = await importOriginal<typeof import("react")>();
  (globalThis as Record<string, unknown>).React = original;

  return {
    ...original,
    useId() {
      if (!harness.enabled) return original.useId();
      return `tag-ac-${harness.idCursor++}`;
    },
    useRef<T>(initial: T) {
      if (!harness.enabled) return original.useRef(initial);
      const idx = harness.refCursor++;
      if (!(idx in harness.refSlots)) {
        harness.refSlots[idx] = { current: initial };
      }
      return harness.refSlots[idx] as { current: T };
    },
    useState<S>(initial: S | (() => S)) {
      if (!harness.enabled) return original.useState(initial);
      const idx = harness.stateCursor++;
      if (!(idx in harness.stateSlots)) {
        const initialValue =
          typeof initial === "function" ? (initial as () => S)() : initial;
        const slot: HookSlot<S> = { value: initialValue };
        slot.setter = (action: S | ((prev: S) => S)) => {
          const nextValue =
            typeof action === "function"
              ? (action as (prev: S) => S)(slot.value)
              : action;
          if (!Object.is(nextValue, slot.value)) {
            slot.value = nextValue;
            harness.needsRerender = true;
          }
        };
        harness.stateSlots[idx] = slot as HookSlot;
      }
      const slot = harness.stateSlots[idx] as HookSlot<S>;
      return [slot.value, slot.setter!] as const;
    },
    useMemo<T>(factory: () => T, deps: readonly unknown[]): T {
      if (!harness.enabled) return original.useMemo(factory, deps);
      const idx = harness.memoCursor++;
      const prev = harness.memoSlots[idx] as MemoSlot<T> | undefined;
      if (!prev || depsChanged(prev.deps, deps)) {
        const value = factory();
        harness.memoSlots[idx] = { value, deps: [...deps] };
        return value;
      }
      return prev.value;
    },
    useCallback<T extends (...args: never[]) => unknown>(
      callback: T,
      deps: readonly unknown[]
    ): T {
      if (!harness.enabled) return original.useCallback(callback, deps);
      const idx = harness.memoCursor++;
      const prev = harness.memoSlots[idx] as MemoSlot<T> | undefined;
      if (!prev || depsChanged(prev.deps, deps)) {
        harness.memoSlots[idx] = { value: callback, deps: [...deps] };
        return callback;
      }
      return prev.value;
    },
    useEffect(create: () => (() => void) | void, deps?: readonly unknown[]) {
      if (!harness.enabled) return original.useEffect(create, deps);
      const idx = harness.passiveCursor++;
      const prev = harness.passiveEffects[idx];
      const nextDeps = deps ? [...deps] : undefined;
      const changed = !prev || depsChanged(prev.deps, nextDeps);
      harness.passiveEffects[idx] = {
        deps: nextDeps,
        cleanup: prev?.cleanup,
        create,
        dirty: changed,
      };
    },
  };
});

vi.mock("@radix-ui/react-popover", () => ({
  Root: ({
    open,
    modal,
    onOpenChange,
    children,
  }: {
    open?: boolean;
    modal?: boolean;
    onOpenChange?: (open: boolean) => void;
    children?: ReactNode;
  }) =>
    createElement(
      "div",
      {
        "data-popover-root": "true",
        "data-open": String(Boolean(open)),
        "data-modal": String(modal),
        onOpenChange,
      },
      children
    ),
  Anchor: ({
    children,
    className,
  }: {
    children?: ReactNode;
    className?: string;
    ref?: unknown;
  }) =>
    createElement(
      "div",
      { "data-popover-anchor": "true", className },
      children
    ),
  Portal: ({ children }: { children?: ReactNode }) =>
    createElement("div", { "data-popover-portal": "true" }, children),
  Content: ({
    children,
    className,
    align,
    side,
    sideOffset,
    collisionPadding,
    onOpenAutoFocus,
    onCloseAutoFocus,
    onPointerDownOutside,
    onFocusOutside,
    ...rest
  }: {
    children?: ReactNode;
    className?: string;
    align?: string;
    side?: string;
    sideOffset?: number;
    collisionPadding?: number;
    onOpenAutoFocus?: (e: { preventDefault: () => void }) => void;
    onCloseAutoFocus?: (e: { preventDefault: () => void }) => void;
    onPointerDownOutside?: (e: {
      target: unknown;
      preventDefault: () => void;
    }) => void;
    onFocusOutside?: (e: {
      target: unknown;
      preventDefault: () => void;
    }) => void;
    [key: string]: unknown;
  }) =>
    createElement(
      "div",
      {
        "data-popover-content": "true",
        "data-align": align,
        "data-side": side,
        "data-side-offset": sideOffset,
        "data-collision-padding": collisionPadding,
        className,
        onOpenAutoFocus,
        onCloseAutoFocus,
        onPointerDownOutside,
        onFocusOutside,
        ...rest,
      },
      children
    ),
}));

import * as Popover from "@radix-ui/react-popover";
import TagAutocompleteInput from "@/components/TagAutocompleteInput";

function resetHarness() {
  for (const eff of harness.passiveEffects) {
    eff.cleanup?.();
  }
  harness.stateSlots = [];
  harness.stateCursor = 0;
  harness.refSlots = [];
  harness.refCursor = 0;
  harness.memoSlots = [];
  harness.memoCursor = 0;
  harness.passiveEffects = [];
  harness.passiveCursor = 0;
  harness.idCursor = 0;
  harness.needsRerender = false;
}

function renderInHarness(
  props: Parameters<typeof TagAutocompleteInput>[0]
): ReactElement {
  harness.enabled = true;
  try {
    let tree!: ReactElement;
    for (let pass = 0; pass < 8; pass += 1) {
      harness.stateCursor = 0;
      harness.refCursor = 0;
      harness.memoCursor = 0;
      harness.passiveCursor = 0;
      harness.idCursor = 0;
      harness.needsRerender = false;

      tree = TagAutocompleteInput(props) as ReactElement;

      for (const eff of harness.passiveEffects) {
        if (eff.dirty) {
          eff.dirty = false;
          eff.cleanup?.();
          eff.cleanup = eff.create();
        }
      }
      if (!harness.needsRerender) break;
    }
    return tree;
  } finally {
    harness.enabled = false;
  }
}

function findElements(
  node: ReactNode,
  predicate: (el: ReactElement<Record<string, unknown>>) => boolean,
  acc: Array<ReactElement<Record<string, unknown>>> = [],
  popoverOpen = true
): Array<ReactElement<Record<string, unknown>>> {
  if (!node) return acc;
  if (Array.isArray(node)) {
    for (const child of node) {
      findElements(child, predicate, acc, popoverOpen);
    }
    return acc;
  }
  if (!isValidElement(node)) return acc;
  const el = node as ReactElement<Record<string, unknown>>;
  if (el.type === Popover.Portal && !popoverOpen) {
    return acc;
  }
  const nextPopoverOpen =
    el.type === Popover.Root ? Boolean(el.props.open) : popoverOpen;
  if (predicate(el)) {
    acc.push(el);
  }
  findElements(el.props.children as ReactNode, predicate, acc, nextPopoverOpen);
  return acc;
}

function getComboboxInput(tree: ReactElement) {
  const inputs = findElements(tree, (el) => el.type === "input");
  expect(inputs).toHaveLength(1);
  return inputs[0]!;
}

function getOptionElements(tree: ReactElement) {
  return findElements(tree, (el) => el.props.role === "option");
}

function makeKeyEvent(
  key: string,
  overrides: {
    isComposing?: boolean;
    keyCode?: number;
    repeat?: boolean;
  } = {}
) {
  const preventDefault = vi.fn();
  return {
    key,
    repeat: overrides.repeat ?? false,
    keyCode: overrides.keyCode ?? 0,
    nativeEvent: { isComposing: overrides.isComposing ?? false },
    preventDefault,
  };
}

const SAMPLE_TAGS: TagItem[] = [
  { id: 1, name: "黑丝", normalized_name: "黑丝", gallery_count: 1280 },
  { id: 2, name: "白丝", normalized_name: "白丝", gallery_count: 860 },
  { id: 3, name: "丝袜", normalized_name: "丝袜", gallery_count: 420 },
];

const ORIG_FETCH = globalThis.fetch;

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  resetHarness();
});

afterEach(() => {
  resetHarness();
  vi.useRealTimers();
  globalThis.fetch = ORIG_FETCH;
});

describe("TagAutocompleteInput", () => {
  it("renders WAI-ARIA combobox semantics on SSR without shadows", () => {
    const html = renderToStaticMarkup(
      createElement(TagAutocompleteInput, {
        selectedTags: [],
        onSelectTag: () => {},
      })
    );
    expect(html).toContain('role="combobox"');
    expect(html).toContain('aria-autocomplete="list"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('placeholder="+ 添加标签"');
    expect(html).not.toContain("shadow-lg");
  });

  it("debounces /api/tags by 300ms (ADR-0002), renders inside non-modal Radix Popover, auto-highlights first unselected option with tabular-nums count, and handles Arrow/Enter/Escape/Backspace/IME", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ items: SAMPLE_TAGS }),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const onSelectTag = vi.fn();
    const onRemoveLastTag = vi.fn();
    const onSubmitSearch = vi.fn();

    const baseProps = {
      selectedTags: ["黑丝"],
      onSelectTag,
      onRemoveLastTag,
      onSubmitSearch,
    };

    let tree = renderInHarness(baseProps);
    const input = getComboboxInput(tree);

    // Typing triggers 300ms debounced fetch
    (input.props.onChange as (e: { target: { value: string } }) => void)({
      target: { value: "丝" },
    });
    tree = renderInHarness(baseProps);
    expect(fetchMock).not.toHaveBeenCalled();

    vi.advanceTimersByTime(299);
    expect(fetchMock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [calledUrl] = fetchMock.mock.calls[0]!;
    expect(String(calledUrl)).toBe(
      `/api/tags?q=${encodeURIComponent("丝")}&sort=popular&limit=10`
    );

    tree = renderInHarness(baseProps);
    const popoverRoot = findElements(tree, (el) => el.type === Popover.Root)[0];
    expect(popoverRoot?.props.modal).toBe(false);
    expect(popoverRoot?.props.open).toBe(true);

    const popoverContent = findElements(
      tree,
      (el) => el.type === Popover.Content
    )[0];
    expect(popoverContent).toBeDefined();
    expect(popoverContent?.props.collisionPadding).toBe(12);
    expect(String(popoverContent?.props.className)).toContain(
      "veil-dropdown-content"
    );
    expect(String(popoverContent?.props.className)).toContain("bg-surface");
    expect(String(popoverContent?.props.className)).toContain("border-border");
    expect(String(popoverContent?.props.className)).not.toContain(
      "backdrop-blur"
    );
    expect(String(popoverContent?.props.className)).not.toContain("shadow-");
    const preventFocus = vi.fn();
    (
      popoverContent!.props.onOpenAutoFocus as (e: {
        preventDefault: () => void;
      }) => void
    )({ preventDefault: preventFocus });
    expect(preventFocus).toHaveBeenCalledTimes(1);

    const options = getOptionElements(tree);
    // "黑丝" is already selected so it is excluded; "白丝" (index 0) and "丝袜" (index 1) remain
    expect(options).toHaveLength(2);
    expect(options[0]!.props["aria-selected"]).toBe(true);
    expect(options[1]!.props["aria-selected"]).toBe(false);
    expect(String(options[0]!.props.className)).toContain("bg-surface-hover");

    const openInput = getComboboxInput(tree);
    expect(openInput.props["aria-expanded"]).toBe(true);
    expect(openInput.props["aria-activedescendant"]).toBe(options[0]!.props.id);

    const openHtml = renderToStaticMarkup(tree);
    expect(openHtml).toContain('role="listbox"');
    expect(openHtml).toContain("tabular-nums");
    expect(openHtml).toContain("860");
    expect(openHtml).not.toContain("shadow-");
    expect(openHtml).not.toContain("backdrop-blur");

    // IME composing Enter MUST NOT select or submit
    const imeEnter = makeKeyEvent("Enter", { isComposing: true });
    (openInput.props.onKeyDown as (e: unknown) => void)(imeEnter);
    expect(onSelectTag).not.toHaveBeenCalled();
    expect(onSubmitSearch).not.toHaveBeenCalled();

    // ArrowDown moves highlight to index 1 ("丝袜")
    const arrowDown = makeKeyEvent("ArrowDown");
    (openInput.props.onKeyDown as (e: unknown) => void)(arrowDown);
    expect(arrowDown.preventDefault).toHaveBeenCalled();
    tree = renderInHarness(baseProps);
    expect(getOptionElements(tree)[1]!.props["aria-selected"]).toBe(true);

    // Enter while menu is open selects highlighted option ("丝袜") and closes menu
    const enterSelect = makeKeyEvent("Enter");
    (getComboboxInput(tree).props.onKeyDown as (e: unknown) => void)(enterSelect);
    expect(enterSelect.preventDefault).toHaveBeenCalled();
    expect(onSelectTag).toHaveBeenCalledWith("丝袜");
    expect(onSubmitSearch).not.toHaveBeenCalled();

    tree = renderInHarness(baseProps);
    expect(getComboboxInput(tree).props["aria-expanded"]).toBe(false);
    expect(getComboboxInput(tree).props.value).toBe("");

    // Enter while menu is closed submits current search
    const enterSubmit = makeKeyEvent("Enter");
    (getComboboxInput(tree).props.onKeyDown as (e: unknown) => void)(enterSubmit);
    expect(enterSubmit.preventDefault).toHaveBeenCalled();
    expect(onSubmitSearch).toHaveBeenCalledTimes(1);

    // Backspace on empty input removes last selected tag (unless IME composing)
    const imeBackspace = makeKeyEvent("Backspace", { keyCode: 229 });
    (getComboboxInput(tree).props.onKeyDown as (e: unknown) => void)(imeBackspace);
    expect(onRemoveLastTag).not.toHaveBeenCalled();

    const emptyBackspace = makeKeyEvent("Backspace");
    (getComboboxInput(tree).props.onKeyDown as (e: unknown) => void)(
      emptyBackspace
    );
    expect(emptyBackspace.preventDefault).toHaveBeenCalled();
    expect(onRemoveLastTag).toHaveBeenCalledTimes(1);
  });

  it("aborts stale requests and drops out-of-order responses via sequence counter, and closes on Escape", async () => {
    const signals: AbortSignal[] = [];
    const resolvers: Array<(value: unknown) => void> = [];
    const fetchMock = vi.fn((_url: string, init?: { signal?: AbortSignal }) => {
      if (init?.signal) signals.push(init.signal);
      return new Promise((resolve) => {
        resolvers.push(resolve);
      });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const props = {
      selectedTags: [] as string[],
      onSelectTag: vi.fn(),
    };

    let tree = renderInHarness(props);
    (getComboboxInput(tree).props.onChange as (e: { target: { value: string } }) => void)({
      target: { value: "黑" },
    });
    tree = renderInHarness(props);
    vi.advanceTimersByTime(300);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(signals[0]?.aborted).toBe(false);

    // Second query aborts the first request
    (getComboboxInput(tree).props.onChange as (e: { target: { value: string } }) => void)({
      target: { value: "白" },
    });
    tree = renderInHarness(props);
    vi.advanceTimersByTime(300);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);

    // Resolve the SECOND request first
    resolvers[1]!({
      ok: true,
      json: async () => ({
        items: [{ id: 2, name: "白丝", normalized_name: "白丝", gallery_count: 860 }],
      }),
    });
    await vi.advanceTimersByTimeAsync(0);

    // Now resolve the STALE first request late (simulating out-of-order response)
    resolvers[0]!({
      ok: true,
      json: async () => ({
        items: [{ id: 1, name: "黑丝", normalized_name: "黑丝", gallery_count: 1280 }],
      }),
    });
    await vi.advanceTimersByTimeAsync(0);

    tree = renderInHarness(props);
    const html = renderToStaticMarkup(tree);
    expect(html).toContain("白丝");
    expect(html).not.toContain("黑丝");

    // Escape closes the open listbox
    const esc = makeKeyEvent("Escape");
    (getComboboxInput(tree).props.onKeyDown as (e: unknown) => void)(esc);
    expect(esc.preventDefault).toHaveBeenCalled();
    tree = renderInHarness(props);
    expect(getComboboxInput(tree).props["aria-expanded"]).toBe(false);
    expect(getOptionElements(tree)).toHaveLength(0);
  });

  it("cancels pending debounce, aborts in-flight fetch, and never reopens a blurred combobox on late /api/tags response", async () => {
    const signals: AbortSignal[] = [];
    const resolvers: Array<(value: unknown) => void> = [];
    const fetchMock = vi.fn((_url: string, init?: { signal?: AbortSignal }) => {
      if (init?.signal) signals.push(init.signal);
      return new Promise((resolve) => {
        resolvers.push(resolve);
      });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const props = {
      selectedTags: [] as string[],
      onSelectTag: vi.fn(),
    };

    // Case 1: User types then blurs BEFORE 300ms debounce fires -> fetch must never fire
    let tree = renderInHarness(props);
    (getComboboxInput(tree).props.onFocus as () => void)();
    (
      getComboboxInput(tree).props.onChange as (e: {
        target: { value: string };
      }) => void
    )({ target: { value: "黑丝" } });
    tree = renderInHarness(props);
    vi.advanceTimersByTime(150);
    (getComboboxInput(tree).props.onBlur as () => void)();
    tree = renderInHarness(props);

    await vi.advanceTimersByTimeAsync(500);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(getComboboxInput(tree).props["aria-expanded"]).toBe(false);

    // Case 2: User refocuses, types a new query, waits 300ms so fetch is in-flight, then blurs BEFORE response arrives
    (getComboboxInput(tree).props.onFocus as () => void)();
    (
      getComboboxInput(tree).props.onChange as (e: {
        target: { value: string };
      }) => void
    )({ target: { value: "白丝" } });
    tree = renderInHarness(props);
    vi.advanceTimersByTime(300);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(signals[0]?.aborted).toBe(false);

    // Blur while request is still in-flight -> aborts controller and bumps seq
    (getComboboxInput(tree).props.onBlur as () => void)();
    tree = renderInHarness(props);
    expect(signals[0]?.aborted).toBe(true);

    // Even if the in-flight promise resolves late, menu MUST remain closed
    resolvers[0]!({
      ok: true,
      json: async () => ({ items: SAMPLE_TAGS }),
    });
    await vi.advanceTimersByTimeAsync(0);
    tree = renderInHarness(props);
    expect(getComboboxInput(tree).props["aria-expanded"]).toBe(false);
    expect(getOptionElements(tree)).toHaveLength(0);

    // Case 3: Outside pointerdown cancels/closes cleanly
    (getComboboxInput(tree).props.onFocus as () => void)();
    (
      getComboboxInput(tree).props.onChange as (e: {
        target: { value: string };
      }) => void
    )({ target: { value: "丝袜" } });
    tree = renderInHarness(props);
    vi.advanceTimersByTime(300);
    resolvers[1]!({
      ok: true,
      json: async () => ({ items: SAMPLE_TAGS }),
    });
    await vi.advanceTimersByTimeAsync(0);
    tree = renderInHarness(props);
    expect(getComboboxInput(tree).props["aria-expanded"]).toBe(true);

    const content = findElements(tree, (el) => el.type === Popover.Content)[0];
    (
      content!.props.onPointerDownOutside as (e: {
        target: unknown;
        preventDefault: () => void;
      }) => void
    )({ target: {}, preventDefault: vi.fn() });
    tree = renderInHarness(props);
    expect(getComboboxInput(tree).props["aria-expanded"]).toBe(false);
  });

  it("throttles held ArrowDown/ArrowUp key repeats to 65ms and clamps at edges while keeping fresh taps instant with wrap-around", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ items: SAMPLE_TAGS }),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const props = {
      selectedTags: [] as string[],
      onSelectTag: vi.fn(),
    };

    let tree = renderInHarness(props);
    (getComboboxInput(tree).props.onFocus as () => void)();
    (
      getComboboxInput(tree).props.onChange as (e: {
        target: { value: string };
      }) => void
    )({ target: { value: "丝" } });
    tree = renderInHarness(props);
    await vi.advanceTimersByTimeAsync(300);
    tree = renderInHarness(props);

    // Starts auto-highlighted at index 0
    expect(getOptionElements(tree)[0]!.props["aria-selected"]).toBe(true);

    // First tap moves immediately to index 1
    (getComboboxInput(tree).props.onKeyDown as (e: unknown) => void)(
      makeKeyEvent("ArrowDown")
    );
    tree = renderInHarness(props);
    expect(getOptionElements(tree)[1]!.props["aria-selected"]).toBe(true);

    // Rapid OS key repeat at +33ms must be throttled (still index 1)
    vi.advanceTimersByTime(33);
    const fastRepeat1 = makeKeyEvent("ArrowDown", { repeat: true });
    (getComboboxInput(tree).props.onKeyDown as (e: unknown) => void)(fastRepeat1);
    expect(fastRepeat1.preventDefault).toHaveBeenCalled();
    tree = renderInHarness(props);
    expect(getOptionElements(tree)[1]!.props["aria-selected"]).toBe(true);

    // Next repeat tick at +66ms total steps smoothly to index 2 (last item)
    vi.advanceTimersByTime(33);
    (getComboboxInput(tree).props.onKeyDown as (e: unknown) => void)(
      makeKeyEvent("ArrowDown", { repeat: true })
    );
    tree = renderInHarness(props);
    expect(getOptionElements(tree)[2]!.props["aria-selected"]).toBe(true);

    // Continuing to hold at bottom clamps at index 2 (does NOT spin back to 0)
    vi.advanceTimersByTime(70);
    (getComboboxInput(tree).props.onKeyDown as (e: unknown) => void)(
      makeKeyEvent("ArrowDown", { repeat: true })
    );
    tree = renderInHarness(props);
    expect(getOptionElements(tree)[2]!.props["aria-selected"]).toBe(true);

    // Releasing key and tapping ArrowDown wraps cleanly to index 0
    (getComboboxInput(tree).props.onKeyUp as (e: unknown) => void)({
      key: "ArrowDown",
    });
    (getComboboxInput(tree).props.onKeyDown as (e: unknown) => void)(
      makeKeyEvent("ArrowDown")
    );
    tree = renderInHarness(props);
    expect(getOptionElements(tree)[0]!.props["aria-selected"]).toBe(true);
  });

  it("commits typed tag on Enter even during the 300ms debounce before suggestions open instead of dropping it", () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ items: SAMPLE_TAGS }),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const onSelectTag = vi.fn();
    const onSubmitSearch = vi.fn();
    const props = {
      selectedTags: [] as string[],
      onSelectTag,
      onSubmitSearch,
    };

    let tree = renderInHarness(props);
    (getComboboxInput(tree).props.onFocus as () => void)();
    (
      getComboboxInput(tree).props.onChange as (e: {
        target: { value: string };
      }) => void
    )({ target: { value: "cos" } });
    tree = renderInHarness(props);

    // Menu has not opened yet (within 300ms debounce)
    expect(getComboboxInput(tree).props["aria-expanded"]).toBe(false);

    const enterEvent = makeKeyEvent("Enter");
    (getComboboxInput(tree).props.onKeyDown as (e: unknown) => void)(enterEvent);
    expect(enterEvent.preventDefault).toHaveBeenCalled();
    expect(onSelectTag).toHaveBeenCalledWith("cos");
    expect(onSubmitSearch).not.toHaveBeenCalled();
  });
});
