---
version: 1
slug: "src-app-page-tsx"
primary_target: "src/app/page.tsx"
related_targets: ["src/components/Header.tsx","src/components/GalleryCard.tsx","src/components/Footer.tsx"]
---

# Surface Brief: Home (`/`)

- **Scope**: `src/app/page.tsx`, `src/components/Header.tsx`, `src/components/GalleryCard.tsx`, `src/components/Footer.tsx`
- **Mode**: `experience`
- **Audience & Job**: 公开访问的中文写真浏览者，兼顾桌面端大屏沉浸看图与移动端双列随时刷图；核心动作是一眼扫图判断、识别模特/厂牌/刊号、原地扫览套图内页或一键收藏，再进入套图详情连看。

## Direction contract

- **THESIS**: 彻底移除营销 Hero、暖米金模板和物理道具隐喻，让 Veil Gallery 打开第一秒就是占满视口 90% 以上的纯粹原生画幅写真瀑布流，以静止态极净画面与悬停态即时扫帧快览解决高密度图库的判断效率问题。
- **OWN-WORLD**: 默认深炭黑 `#0F0F10`（同步支持纯白 `#FFFFFF` 切换）极净中性画布，零卡片边框、零阴影盒、零静止画面文字遮罩，全部色彩空间让渡给照片本身；交互反馈采用 `Archivo` + 中文无衬线（避开高频 AI 默认字体 `Geist`）配合 `tabular-nums` 数字、顶部极细扫帧丝线与红色本地收藏标记。
- **STORY**: 访客进入首页立刻看到真实高清写真作品流，在无干扰视线下直接通过模特名与原生构图挑选套图，悬停即可横扫多帧内页并按厂牌/刊号筛选或本地收藏，无需先读宣传语或忍受报错框。
- **FIRST VIEWPORT**: 顶部 56px 通透单行导航（`Veil` + `发现 / 热门 / 标签` + 居中搜索框 + 收藏入口与明暗切换），紧随极薄横向无边框频道条（`最新 / 已收藏 / 分类 / 全部分类 / 精选标签`），下方直接铺开桌面 4-5 列、手机 2 列等宽不等高原生瀑布流（`rounded-xl`，零边框，图下仅单行静默图注）。
- **FORM**: 行业标准原生瀑布流（Canon · Pinterest / Pixiv / Unsplash 工艺标杆），`seed:de2eacd4477e8e42`，明确拒绝 Hero 横幅、全大写眉标、中点拼接、胶囊按钮堆砌及物理道具拟物。
- **FINISH**: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
