# Radix 与 Tailwind v4 工程约定

> 状态：已生效契约（verified in `c5109b1`）。

## 1. `ModalDialog` 内嵌非模态 `Popover`

- 模态 `Dialog.Root` 开启时会在 `document.body` 上设置 `pointer-events: none`。
- 在 `ModalDialog` 内使用 `TagAutocompleteInput`（`Popover.Root modal={false}`）时，必须传入 `portal={false}`，并在 `Popover.Content` 保留 `pointer-events-auto` 与较高层级（`z-[60]`）；同时在可点击候选项与底部链接上保留 `onPointerDown={(e) => e.preventDefault()}`，防止触摸或鼠标按下先触发输入框 `onBlur`（[TagAutocompleteInput.tsx](../../../src/components/TagAutocompleteInput.tsx)、[SearchClient.tsx](../../../src/components/SearchClient.tsx#L1235-L1244)）。

## 2. Tailwind CSS v4 `!important` 语法

- 本项目使用 Tailwind CSS v4，覆盖工具类优先级必须将 `!` 放在类名**末尾**（如 `h-10!`、`w-full!`、`bg-background!`、`max-w-lg!`），不得使用 v3 前缀写法（如 `!h-10`）。

## 3. 原生 `input[type="search"]` 清除按钮

- 当搜索输入使用自定义 `×` 按钮时，全局样式已在 [globals.css](../../../src/app/globals.css#L165-L169) 的 `@layer base` 中隐藏 `::-webkit-search-cancel-button` 与 `::-webkit-search-decoration`，避免右侧出现双清除图标。
