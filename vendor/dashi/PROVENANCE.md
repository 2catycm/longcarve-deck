# vendor/dashi — 来源与许可

## 上游

- 项目：`dashi-ppt-skill`
- 仓库：`git@github.com:chuspeeism/dashi-ppt-skill.git`
- 取用版本：`7cb23347f91cda1a5519eafc8c040704e389535a`（2026-07-30，tag 语义为 skill v0.4.11）
- 许可：**AGPL-3.0**（全文见同目录 `LICENSE`）

## 取了什么，为什么只取这些

上游整包约 85 MB、12 套主题 × 1020 个版式。这里**只**取 theme01 一条线，共 850 KB：

- `layout-manifest.theme01.json`（247 KB）— 从上游 `skills/dashi-ppt/project/layout-manifest.json`
  （3.5 MB、1020 条）中筛出 `themePack == "theme01"` 的 84 条。每条含 `controls[]`、
  `countBindings`、`slot`、`label`、`dataLayout`。
- `theme-runtime/theme01.module.mjs`（560 KB）+ `theme01.profile.mjs` — 上游发布的**预编译**主题运行时，
  导出 `runtimePages`（84 项，每项带 React `Component` + `defaultProps` + `controls`）。
  取编译产物而非源码不是偷懒：上游的 `theme-source` 里只有 token 与 CSS，那 84 个页面组件
  仅以这份编译模块的形式存在。
- `theme-source/theme01/theme.js` — 上游主题 token 与 `THEME_CSS`，是 `runtime/x-dashi.css`
  内联的那份样式表的来源。

**没有取**：其余 11 套主题、上游的 React 编辑器、`scripts/export-pptx.mjs`、示例内容、
字体与图片资产。要扩到别的主题，按同样口径补 `layout-manifest.<theme>.json` +
`theme-runtime/<theme>.module.mjs` + `theme-source/<theme>/theme.js`，然后给
`tools/dashi-absorb.mjs` 加一个 `--theme` 开关即可（当前硬编码 theme01）。

## 这些文件怎么被用

`tools/dashi-absorb.mjs` 在**构建期**用 `react-dom/server` 把选定版式渲染成静态 HTML
（连同 `THEME_CSS` 一起写进 `runtime/x-dashi.css`），运行时不含 React。react / react-dom
因此只是 `devDependencies`，不进产物。理由与 knob 的实现代价写在该脚本的文件头注释里。

## AGPL 的后果（明确记录）

引入这些文件后，本仓库整体按 **AGPL-3.0** 发布（根 `LICENSE` 已是 AGPL-3.0）。这是
copyleft 传染的结果，只要 `vendor/dashi/` 还在就无法回退到更宽松的许可。若将来需要
换许可，必须先完整移除 `vendor/dashi/`、`tools/dashi-absorb.mjs`、`runtime/x-dashi.css`
以及由它生成的 `sections/*-dashi.html`。
