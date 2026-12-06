import {
  createElement,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CategoryItem } from "@/lib/types";

interface HookSlot<T = unknown> {
  value: T;
  setter?: (action: T | ((prev: T) => T)) => void;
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
  passiveEffects: [] as EffectSlot[],
  passiveCursor: 0,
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
  Trigger: ({ children }: { children?: ReactNode; asChild?: boolean }) =>
    createElement("span", { "data-popover-trigger": "true" }, children),
  Portal: ({ children }: { children?: ReactNode }) =>
    createElement("div", { "data-popover-portal": "true" }, children),
  Content: ({
    children,
    className,
    align,
    side,
    sideOffset,
    collisionPadding,
    ...rest
  }: {
    children?: ReactNode;
    className?: string;
    align?: string;
    side?: string;
    sideOffset?: number;
    collisionPadding?: number;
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
        ...rest,
      },
      children
    ),
}));

vi.mock("@/components/ModalDialog", () => ({
  default: ({
    open,
    onOpenChange,
    placement,
    title,
    closeLabel,
    children,
  }: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    placement?: string;
    title: ReactNode;
    closeLabel?: string;
    children?: ReactNode;
  }) =>
    createElement(
      "div",
      {
        "data-modal-dialog": "true",
        "data-open": String(open),
        "data-placement": placement ?? "center",
        "data-title": typeof title === "string" ? title : "",
        "data-close-label": closeLabel ?? "",
        onOpenChange,
      },
      open ? children : null
    ),
}));

import * as Popover from "@radix-ui/react-popover";
import ModalDialog from "@/components/ModalDialog";
import HomeCategoryPicker, {
  filterCategories,
  type HomeCategoryPickerProps,
} from "@/components/HomeCategoryPicker";

const SAMPLE_CATEGORIES: CategoryItem[] = [
  { name: "Xiuren秀人网", gallery_count: 1420 },
  { name: "Cosplay", gallery_count: 380 },
  { name: "XingYan星颜社", gallery_count: 512 },
  { name: "YouMi尤蜜荟", gallery_count: 295 },
];

function resetHarness() {
  for (const eff of harness.passiveEffects) {
    eff.cleanup?.();
  }
  harness.stateSlots = [];
  harness.stateCursor = 0;
  harness.passiveEffects = [];
  harness.passiveCursor = 0;
  harness.needsRerender = false;
}

function renderPicker(props: HomeCategoryPickerProps): ReactElement {
  harness.enabled = true;
  try {
    let tree!: ReactElement;
    for (let pass = 0; pass < 6; pass += 1) {
      harness.stateCursor = 0;
      harness.passiveCursor = 0;
      harness.needsRerender = false;
      tree = HomeCategoryPicker(props) as ReactElement;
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
  acc: Array<ReactElement<Record<string, unknown>>> = []
): Array<ReactElement<Record<string, unknown>>> {
  if (!node) return acc;
  if (Array.isArray(node)) {
    for (const child of node) {
      findElements(child, predicate, acc);
    }
    return acc;
  }
  if (!isValidElement(node)) return acc;
  const el = node as ReactElement<Record<string, unknown>>;
  if (predicate(el)) {
    acc.push(el);
  }
  findElements(el.props.children as ReactNode, predicate, acc);
  return acc;
}

beforeEach(() => {
  vi.clearAllMocks();
  resetHarness();
});

afterEach(() => {
  resetHarness();
});

describe("filterCategories", () => {
  it("filters category names case-insensitively with trimmed input", () => {
    expect(filterCategories(SAMPLE_CATEGORIES, "")).toHaveLength(4);
    expect(filterCategories(SAMPLE_CATEGORIES, "   ")).toHaveLength(4);
    expect(
      filterCategories(SAMPLE_CATEGORIES, "  cos ").map((c) => c.name)
    ).toEqual(["Cosplay"]);
    expect(
      filterCategories(SAMPLE_CATEGORIES, "星颜").map((c) => c.name)
    ).toEqual(["XingYan星颜社"]);
    expect(filterCategories(SAMPLE_CATEGORIES, "nonexistent")).toEqual([]);
  });
});

describe("HomeCategoryPicker desktop Popover and mobile bottom drawer", () => {
  it("renders non-modal desktop Radix Popover with opaque bg-surface, 1px border, collisionPadding, no backdrop-blur/heavy shadow, and no active:scale on anchor triggers", () => {
    const html = renderToStaticMarkup(
      createElement(HomeCategoryPicker, {
        categories: SAMPLE_CATEGORIES,
        activeCategory: "Cosplay",
        isFeedTab: true,
        mode: "popover",
        onModeChange: () => {},
        onSelectCategory: () => {},
        onSelectLatest: () => {},
      })
    );

    expect(html).toContain('data-popover-root="true"');
    expect(html).toContain('data-modal="false"');

    const popoverContentMatch = html.match(
      /<div[^>]*data-popover-content="true"[^>]*>/
    );
    expect(popoverContentMatch).not.toBeNull();
    const contentTag = popoverContentMatch![0];
    expect(contentTag).toContain("veil-dropdown-content");
    expect(contentTag).toContain("bg-surface");
    expect(contentTag).toContain("border-border");
    expect(contentTag).toContain('data-collision-padding="12"');
    expect(contentTag).not.toContain("backdrop-blur");
    expect(contentTag).not.toMatch(/\bshadow-(?:md|lg|xl|2xl)\b/);
    expect(contentTag).not.toContain("shadow-black/");

    // Desktop and mobile triggers must NOT use active:scale-*
    const triggerButtons = Array.from(
      html.matchAll(/<button[^>]*>[\s\S]*?全部分类[\s\S]*?<\/button>/g),
      (m) => m[0]
    );
    expect(triggerButtons).toHaveLength(2);
    for (const btn of triggerButtons) {
      expect(btn).not.toContain("active:scale-");
    }
    expect(triggerButtons[0]).toContain("hidden");
    expect(triggerButtons[0]).toContain("md:inline-flex");
    expect(triggerButtons[1]).toContain("md:hidden");
    expect(triggerButtons[1]).toContain('aria-haspopup="dialog"');

    // Displays tabular-nums gallery counts
    expect(html).toContain("tabular-nums");
    expect(html).toContain("1420");
    expect(html).toContain("380");
    expect(html).toContain("回到最新");
  });

  it("filters categories in real time inside the popover, shows empty state when unmatched, selects category, and clears query on close", () => {
    const onModeChange = vi.fn();
    const onSelectCategory = vi.fn();
    const onSelectLatest = vi.fn();

    let mode: "closed" | "popover" | "drawer" = "popover";
    const getProps = (): HomeCategoryPickerProps => ({
      categories: SAMPLE_CATEGORIES,
      activeCategory: null,
      isFeedTab: true,
      mode,
      onModeChange: (next) => {
        onModeChange(next);
        mode = next;
      },
      onSelectCategory,
      onSelectLatest,
    });

    let tree = renderPicker(getProps());
    const getPopoverContent = (root: ReactElement) =>
      findElements(root, (el) => el.type === Popover.Content)[0]!;

    const inputs = findElements(
      getPopoverContent(tree),
      (el) => el.type === "input"
    );
    expect(inputs).toHaveLength(1);
    const filterInput = inputs[0]!;

    // Type "xiu" -> only Xiuren秀人网 matches
    (filterInput.props.onChange as (e: { target: { value: string } }) => void)({
      target: { value: "xiu" },
    });
    tree = renderPicker(getProps());
    const matchedButtons = findElements(
      getPopoverContent(tree),
      (el) => el.type === "button" && el.props["aria-pressed"] !== undefined
    );
    expect(matchedButtons).toHaveLength(1);
    const matchedHtml = renderToStaticMarkup(getPopoverContent(tree));
    expect(matchedHtml).toContain("Xiuren秀人网");
    expect(matchedHtml).toContain("1420");
    expect(matchedHtml).not.toContain("Cosplay");

    // Type unmatched query -> empty state
    (
      findElements(getPopoverContent(tree), (el) => el.type === "input")[0]!
        .props.onChange as (e: { target: { value: string } }) => void
    )({
      target: { value: "不存在的厂牌" },
    });
    tree = renderPicker(getProps());
    expect(renderToStaticMarkup(getPopoverContent(tree))).toContain(
      "未找到匹配的分类"
    );

    // Closing popover clears filter query
    const popoverRoot = findElements(tree, (el) => el.type === Popover.Root)[0]!;
    (popoverRoot.props.onOpenChange as (open: boolean) => void)(false);
    expect(onModeChange).toHaveBeenCalledWith("closed");

    // Reopening shows all categories again with empty filter
    mode = "popover";
    tree = renderPicker(getProps());
    const reopenedInput = findElements(
      getPopoverContent(tree),
      (el) => el.type === "input"
    )[0]!;
    expect(reopenedInput.props.value).toBe("");
    const allButtons = findElements(
      getPopoverContent(tree),
      (el) => el.type === "button" && el.props["aria-pressed"] !== undefined
    );
    expect(allButtons).toHaveLength(4);

    // Clicking a category calls onSelectCategory and closes
    (allButtons[1]!.props.onClick as () => void)();
    expect(onSelectCategory).toHaveBeenCalledWith("Cosplay");
  });

  it("opens mobile bottom drawer via ModalDialog(placement='bottom') and supports filtering and selection", () => {
    const onModeChange = vi.fn();
    const onSelectCategory = vi.fn();

    let mode: "closed" | "popover" | "drawer" = "closed";
    const getProps = (): HomeCategoryPickerProps => ({
      categories: SAMPLE_CATEGORIES,
      activeCategory: "YouMi尤蜜荟",
      isFeedTab: true,
      mode,
      onModeChange: (next) => {
        onModeChange(next);
        mode = next;
      },
      onSelectCategory,
      onSelectLatest: () => {},
    });

    let tree = renderPicker(getProps());
    const mobileTrigger = findElements(
      tree,
      (el) =>
        el.type === "button" && el.props["aria-haspopup"] === "dialog"
    )[0]!;
    expect(mobileTrigger.props["aria-expanded"]).toBe(false);

    // Click mobile trigger -> opens bottom drawer
    (mobileTrigger.props.onClick as () => void)();
    expect(onModeChange).toHaveBeenCalledWith("drawer");

    tree = renderPicker(getProps());
    const modal = findElements(tree, (el) => el.type === ModalDialog)[0]!;
    expect(modal.props.open).toBe(true);
    expect(modal.props.placement).toBe("bottom");
    expect(modal.props.title).toBe("全部分类");
    expect(modal.props.closeLabel).toBe("关闭分类面板");

    const drawerHtml = renderToStaticMarkup(modal);
    expect(drawerHtml).toContain("YouMi尤蜜荟");
    expect(drawerHtml).toContain("295");
    expect(drawerHtml).toContain("tabular-nums");

    // Filtering inside drawer & closing drawer via onOpenChange(false) (Esc / overlay)
    const drawerInput = findElements(modal, (el) => el.type === "input")[0]!;
    (drawerInput.props.onChange as (e: { target: { value: string } }) => void)({
      target: { value: "youmi" },
    });
    tree = renderPicker(getProps());
    const filteredModal = findElements(tree, (el) => el.type === ModalDialog)[0]!;
    const filteredButtons = findElements(
      filteredModal,
      (el) => el.type === "button" && el.props["aria-pressed"] !== undefined
    );
    expect(filteredButtons).toHaveLength(1);
    (filteredButtons[0]!.props.onClick as () => void)();
    expect(onSelectCategory).toHaveBeenCalledWith("YouMi尤蜜荟");

    (filteredModal.props.onOpenChange as (open: boolean) => void)(false);
    expect(onModeChange).toHaveBeenCalledWith("closed");
  });

  it("supports Enter to select a unique filtered match (ignoring IME composition) and closes on viewport breakpoint crossover", () => {
    const mqListeners = new Set<(e: { matches: boolean }) => void>();
    const origWindow = (globalThis as Record<string, unknown>).window;
    (globalThis as Record<string, unknown>).window = {
      matchMedia: () => ({
        matches: true,
        addEventListener: (_type: string, cb: (e: { matches: boolean }) => void) => {
          mqListeners.add(cb);
        },
        removeEventListener: (
          _type: string,
          cb: (e: { matches: boolean }) => void
        ) => {
          mqListeners.delete(cb);
        },
      }),
    };

    try {
      const onModeChange = vi.fn();
      const onSelectCategory = vi.fn();

      const props: HomeCategoryPickerProps = {
        categories: SAMPLE_CATEGORIES,
        activeCategory: null,
        isFeedTab: true,
        mode: "popover",
        onModeChange,
        onSelectCategory,
        onSelectLatest: () => {},
      };

      let tree = renderPicker(props);
      const getPopoverInput = (root: ReactElement) => {
        const content = findElements(root, (el) => el.type === Popover.Content)[0]!;
        return findElements(content, (el) => el.type === "input")[0]!;
      };

      (getPopoverInput(tree).props.onChange as (e: { target: { value: string } }) => void)({
        target: { value: "Cosplay" },
      });
      tree = renderPicker(props);

      // IME composing Enter must NOT trigger selection
      const imeEvent = {
        key: "Enter",
        keyCode: 229,
        nativeEvent: { isComposing: true },
        preventDefault: vi.fn(),
      };
      (getPopoverInput(tree).props.onKeyDown as (e: unknown) => void)(imeEvent);
      expect(onSelectCategory).not.toHaveBeenCalled();

      // Normal Enter selects the sole matching category
      const enterEvent = {
        key: "Enter",
        keyCode: 13,
        nativeEvent: { isComposing: false },
        preventDefault: vi.fn(),
      };
      (getPopoverInput(tree).props.onKeyDown as (e: unknown) => void)(enterEvent);
      expect(enterEvent.preventDefault).toHaveBeenCalled();
      expect(onSelectCategory).toHaveBeenCalledWith("Cosplay");

      // Crossing below md (< 768px) while popover is open closes it cleanly
      for (const cb of mqListeners) {
        cb({ matches: false });
      }
      expect(onModeChange).toHaveBeenCalledWith("closed");
    } finally {
      if (origWindow === undefined) {
        delete (globalThis as Record<string, unknown>).window;
      } else {
        (globalThis as Record<string, unknown>).window = origWindow;
      }
    }
  });
});
