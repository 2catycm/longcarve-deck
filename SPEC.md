# Deck Slide Contract — 所有写内容的 agent 必读

本文件是**引擎侧的通用契约**，与任何一场具体演讲无关。每一场演讲（talk）自己带一份
`SOURCES.md` 说明「这一场的一手论文、图表映射、引用缩写」；那些信息**不允许**写进
本文件——否则换个话题这份契约就失效了。

## 一场 talk 的目录形状

```
talks/<date>-<topic>/
├── deck.toml        # 唯一的自我命名处：deck.id / title / kicker / subtitle / notes / deco / theme / title_section / inline_assets
├── BRIEF.md         # 本场目标、受众、时长、什么算讲成功
├── OUTLINE.md       # 问题驱动的大纲（先列研究问题，再填论据）
├── SOURCES.md       # 一手论文（citekey）、图表 ↔ 文件名映射、本场引用缩写
├── cites.toml       # （强烈鼓励）引文登记表：[键] → pdf + page/q，正文 data-cite-key 引用
├── sections/*.html  # 内容片段，按文件名排序拼接
├── assets/          # 图片等相对资源，随 index.html 一起分发（deck.inline_assets = true 时改嵌为 data: URI）
└── index.html       # 构建产物
```

构建：`python3 longcarve/deck/build.py --deck talks/<date>-<topic>`
演讲：`python3 longcarve/deck/serve.py talks/<date>-<topic>`（编辑自动写盘到 `edits.json`）

`deck.id` 是 localStorage / BroadcastChannel / 观众窗口的命名空间。**改了它等于丢弃
这一场已有的全部编辑与批注**，所以定下来就不要动；改标题文案不影响它。

## 片段写法

每个 `sections/*.html` 只放若干 `<section class="slide">`。**不要**写 `<html>` /
`<head>` / `<body>` / `<style>` / `<script>`——`build.py` 负责其余部分。

```html
<section class="slide" data-title="简短标题">
  <h2>本页唯一的核心信息</h2>
  <div class="cols">
    <div class="col">
      <ul><li>要点 <span class="cite">[来源, 定位]</span></li></ul>
    </div>
    <div class="col">
      <figure><img src="assets/fig2.png" alt=""><figcaption>Fig. 2 …</figcaption></figure>
    </div>
  </div>
  <p class="takeaway">👉 一句话结论</p>
  <aside class="notes">讲者备注（观众看不到）</aside>
</section>
```

`data-title` 供页码标题、总览网格、`/` 搜索使用。

## 复刻型固定舞台（`theme = "thu-ppt"`）

要逐页复刻一份「清华 · 顶边白底」版式的 pptx（或其它定尺寸稿）时，不用上面那套语义
class，而是走固定舞台：`python3 tools/pptx_to_thu_ppt.py source.pptx --out <deck-dir>`
生成 `deck.toml`（`theme = "thu-ppt"`、`title_section = "cover.html"`）、`cover.html`、
`sections/NN-*.html` 与 `assets/`。每页形状固定：

```html
<section class="slide thu-slide" data-title="页标题">
  <div class="stage-frame" data-stage-w="1280" data-stage-h="720">
    <div class="stage-canvas thu-stage">
      <div class="thu-fill" style="left:0;top:0;width:1280px;height:124.86px;background:#660874"></div>
      <img class="thu-pic" src="assets/image2.png" alt="" style="left:1162.43px;top:9.29px;width:106.64px;height:106.88px">
      <h2 class="thu-t thu-title" style="left:40px;top:11px;width:1115px;height:102px;font-size:37.33px;color:#FFFFFF;font-weight:700;text-align:left">…</h2>
      <div class="thu-t" style="…">…</div>
      <table class="thu-table" style="left:…;top:…;width:…px">…</table>
      <div class="thu-chartbox" style="…"><svg viewBox="0 0 W H">…</svg></div>
    </div>
  </div>
  <aside class="notes"><p>讲稿</p><p class="src">来源行</p></aside>
</section>
```

- 所有坐标是 1280×720 画布上的 px（= pptx EMU ÷ 9525），由 `x-stage.css` + `deck.js §17` 整体等比缩放并居中；窗口不是 16:9 时两侧 / 上下留白。
- 版式层的静态装饰（页眉带、底栏、校徽、校名、页码）在转换时抄进每一页；页码里的 `slidenum` 域换成当前页序。
- 出处行带 `class="cite thu-t thu-src"`，满足「每页至少一条在文引用」；主题已把 `.cite` 的等宽 `.62em` 外观改回继承，纯作来源标注用。
- 想把出处行里的某段变成**可点引文**：在行内放 `<span class="cite" data-cite-key="…">那段文字</span>`（或 `data-cite-q`）。`thu-src` 是列向 flex 容器，混排的 span 必须被一个块级子元素包住——`deck.js` 启动时会给含子元素的 `.thu-src` 自动包一层 `.thu-src-line`，转换器/手写稿也可以直接写这一层；主题只加一条细虚线作提示，不改变原稿行宽行高。
- 文字框不换行（对应 pptx 的 `wrap="none"`）；一个文本框多段 → 多个 `<p>`，段内混排 → `<span>` 覆盖。表格与图表都由转换器写成静态 HTML / SVG，不依赖运行时脚本。
- 该主题是复刻用途：内容改动请改 pptx 后重跑转换器，或在生成的 HTML 上直接改内联坐标；不要指望 autofit 或命名布局接管。
- 导出回 pptx：`python3 tools/thu_ppt_to_pptx.py --deck <deck-dir>` 把同样的结构映射回原生 OOXML（矩形/图片/文本框/表格/图表 SVG+PNG/备注页，页码为 slidenum 域），视觉与原始 pptx 一致；`--charts png` 只嵌栅格图，`--no-notes` 略过备注。
- 线上版：`deck.toml` 的 `pages_url` + 仓库里 `pages/<deck>/` 目录 + `.github/workflows/pages.yml`（模板 `templates/pages.yml`）把 deck 部署到 GitHub Pages；单文件 `index.html` 打开时自动比对 `<pages_url>/latest.json` 的 release，线上更新就切到线上播放，否则用本地内容。

## 硬规则一：每页至少一条在文引用，且引文要能点开看到原文

`<span class="cite">[来源, 定位]</span>`，定位精确到 §/Eq./Table/Fig./页码。
优先**一手 PDF**；若某条论断只来自二手解读，必须标 `; verify` 提醒回原文核对
（例：`[某解读; verify]`）。来源缩写在本场 `SOURCES.md` 里约定。

**鼓励做到「可点引文」**（本框架区别于静态 PPT 的核心特性）：每条在文引用最好能点开弹
出原文截图（整页或原句裁片）。低负担写法（按推荐顺序）：

- `cites.toml` 登记 `[键]`（`pdf="x.pdf"` + `page=N` 或 `q="原句"`），正文写
  `<span class="cite" data-cite-key="键">[来源 §x]</span>`；同一来源多页复用只写一次。
- 就地写 `<span class="cite" data-cite-pdf="x.pdf" data-cite-q="原句">[来源 §x]</span>`，
  构建期自动搜页码、算 clip。
- 登记条目有 `label="[来源 §x]"` 时，纯 `<span class="cite">[来源 §x]</span>` 自动绑定。
- 只有需要精确控制区域时才手写 `data-cite-src="x.pdf#page=N&clip=l,t,w,h"` 或 `data-cite-img="…"`。

PDF 查找顺序：`<deck>/assets/` → `deck.toml` 的 `[cite] pdf_dir`。构建期渲染并内嵌证据；
写错键 / 搜不到原句会 `WARNING`，`--verify` 报坏引文。运行时可点引文带虚线，裸鼠标直接点即可
弹证据卡（无需激光笔）。论文原图也走构建期裁切：`<img data-paper-src="x.pdf#page=N&clip=…">`。

## 硬规则二：一页一条信息

`<h2>` 写的是这一页要让听众记住的**那一句话**，不是章节名。装不下就拆页，不缩字号。

## 可用的语义 class（runtime/theme.css 提供，直接用）

`.cols .col` 双栏 · `.cite` 引用 · `.takeaway` 页尾结论 · `.kpi .kpi-num` 大数字 ·
`.badge` 标签 · `.eq` 块公式盒 · `.two` · `.note` 补充说明 · `.q` 研究问题 callout。

## 动画与交互 —— 这一节是与「传统 PPT」的分界线

- **fragment 逐步显示**：任意元素加 `class="fragment"`。变体：`fade-out` / `fade-up` /
  `grow` / `highlight-red` / `highlight-current-red`；`data-fragment-index="N"` 让相同
  N 的元素成组同步出现。隐藏走 opacity/transform 而非 `display:none`，所以 autofit
  一次量全高、步进之间不跳动。**凡是有推进节奏的论证页都该用。**
- **代码行步进**：`<pre data-line-steps="1|2-4|5|all"><code class="language-python">`。
- **命名布局**：给 `<section>` 加 `layout-<name>`，由 `x-layouts.css` 排版：`default /
  two-cols / image-left / image-right / center / quote / section / statement / cover`。
  **优先用它，不要靠编辑器自由拖拽去摆版式。**
- **数学**：行内 `$…$` / `\(…\)`，块级 `$$…$$` / `\[…\]`（KaTeX 已内联，离线可用）。
- **Mermaid**：` ```mermaid ` 或 `<pre class="mermaid">`，已 vendored 并内联，离线渲染。
- **切页过渡**：`data-transition="fade|slide|zoom|none"`（首页的值是全局默认，单页可
  覆盖，演示中 `X` 现场切换）。
- **针对方法的特别演示**：用 inline `<svg>` 或少量脚本做 pipeline 逐段点亮、参数
  slider 实时重算、before/after 对比滑块、算法 step-through、diff 高亮。
  **贴论文原图截图是下限，不是目标。**
- **写脚本演示 = 必须用 `LCDemo`**：状态放进一个 JSON 对象、`render` 写成纯函数、
  事件只调 `api.set()`。闭包里的 `var step = 0` 引擎看不见，讲者点了投影不动 ——
  这是硬要求，不是建议。规范与可抄的样例见 **`DEMO_STATE.md`**。

## 每页控制台 knobs —— 让页面可调，而不是只能重生成

在 `<section>` 上声明旋钮，编辑模式右下角自动出现「控制台 · 本页」：

```html
<section class="slide"
         data-knobs="cols:1-4=3|show:1-6=5|accent:violet,cyan,amber=violet|density:1-3=2|focus:1-5=2">
  <div class="knob-grid" data-knob-count="show" data-knob-focus="focus">
    <div class="kcard">…</div>   <!-- 写满 6 个，滑杆决定露几个 -->
  </div>
</section>
```

- 语法：`name:min-max=default` 滑杆 / `name:a,b,c=a` 下拉，`|` 分隔。
- 效果：该 `<section>` 上得到 `--k-<name>` 与 `data-k-<name>`。数字用变量
  （`repeat(var(--k-cols),1fr)`），离散值用属性选择器（`[data-k-accent="cyan"]`）。
- `data-knob-count="<knob>"` 容器只保留前 N 个子节点（其余 `display:none`，栅格真重排）。
- `data-knob-focus="<knob>"` 容器点亮第 N 个子节点、压暗其余。
- `x-knobs.css` 已给了 `.knob-grid` / `.kcard` / 5 组风格内配色 / 3 档密度，直接用。
- 值存进 `edits.json`，演示与导出看到的是调好的结果——**不要为了换个列数去重写这一页。**

## 排版底线

不滚动、不溢出、面板不重叠、字号不低于舒适阅读。超了就**拆页**，不靠缩放硬塞。
autofit 会逐页自动缩放，但它是安全网，不是排版手段。

自由块的位置有磁吸：拖动会对齐到页面和其它块的边与中线（`Alt` 临时关闭），方向键
微调 1px（`Shift` 10px），`Shift` 点选多个后可对齐/等距分布。**但先用命名布局。**

## 作者元素的两套操控（别混）

- **WPS 式直接操控（默认，不动结构）**：单击作者元素只选中（`.lc-authored-sel`），
  拖动/方向键写 `store.geo[eid]` 的 translate 偏移（不克隆、不提升），双击进入内联改字
  （写 `store.texts[eid]`）；`Esc` 逐层：先退出改字 → 清选中 → 再退编辑。
- **提升为自由块（显式入口才发生）**：需要自由缩放/图层/对齐/几何输入时，用悬浮 `⤴`、
  右键作者元素、命令面板或右侧检查面板「转为自由块」把元素 clone 成 `type:"html"` 块。

## 提升的已知风险


编辑器的全部提升入口（悬浮 `⤴`、命令面板、右键菜单、顶栏 `⇧ 提升全部`）会把元素
clone 到 slide 级 `.edit-overlay`，依赖祖先的 CSS（`.cols > .col ul`、`figure img`
的宽度约束等）随即失配；且宽高被冻结、px 坐标不随主题/文字变化重算。
固定尺寸舞台（thu-ppt 复刻型主题）的元素本就是绝对定位，提升时按 `.stage-canvas`
的 `--stage-scale` 换算坐标并给克隆补 `scale()`、保留宽高，实测色带/标题/表格/图表框
/文本框落点与原元素一致（±1px）；但缩放是提升当时的快照，换视口尺寸后不跟随重排。
流动双栏页提升仍可能压到相邻块，要自由版式请用命名布局。
旧工具栏的 `?promoteall=1` 开关保留作为兼容入口。

## 整页复制粘贴契约（编辑器剪贴板子系统）

编辑器支持「整页」粒度的剪贴板互通（README §3.3「整页幻灯片复制粘贴」有完整口味与阈值）：

- **复制整页出去**：无选中按 `Cmd/Ctrl+C` 写 `text/html`（960pt×540pt 绝对定位 Office 快照，
  `<!--lcdeck-slide:<base64>-->` 标记）+ `text/plain`（+ 可选 `image/png`）。自定义 MIME
  `application/x-lcdeck-slide+json` 是 best-effort，失败必须回退标准口味，不得让整条写出失败。
- **跨主题 / 跨 deck 整页归一化（`theme` + `portable`）**：`buildCopiedSlidePayload` payload 新增

- **对象级剪贴板视觉保真（原生 authored 文本 / 表格）**：`lcClipOverlayScale(slide, el)` 以
  `localBoxOf(slide, el).w / el.offsetWidth`（guards 回退 1）把元素局部 CSS px 转为 1600×900 overlay px；
  `collectSelectionClipboardPayload` 对非 TABLE 原生对象：outer `style` 的 `font-size` 为
  `cs.fontSize × k × 0.75` pt（k=1 保持旧整数 pt；否则 1 位小数，如 35pt/30pt/22.5pt），`line-height` 为
  computed `lineHeight/fontSize` clamp 0.8–3（normal/异常回退 1.3），保留 `text-align`、有效
  `white-space`（nowrap/pre-wrap/pre/pre-line/break-spaces）、`letter-spacing×k`；`cleanInlineCss`/
  `cleanInlineCssHtml` 增加可选 `fontScale`（默认 1），内联显式 px/pt 字号乘 k，旧 Office/PPTX/RTF 调用
  输出不变。TABLE 使用独立 `nativeTableToClipboardHtml`（不改变 `nativeTableToCleanHtml` code path）：读
  live table/cell computed style；table `border-collapse:collapse;table-layout:fixed;width:100%`，overlay
  font-size pt、实际 line-height 比例、font-family/color；col widths 由 live col computed width×k（回退首行
  cell localBox）写 overlay px，tr height 由 `localBoxOf(slide,tr).h`（回退 offsetHeight×k）；每 cell 保留
  独立 font-size pt、line-height 比例、color、font-family、font-weight（th/≥600→700）、background-color（含
  opaque rgb）、text-align、vertical-align、四向 padding×k、四边 computed border（width×k/style/color，禁止
  统一 #c2c8d0）与 colspan/rowspan，cell inner HTML 经 `cleanInlineCssHtml(..., true, false, ck)` 缩放。落位仍走
  `doPasteObjects`（模型 w/x/y 已为 overlay 坐标），单步 undo/toast/`lastClipPaste.kind` 不变；旧 payload 无
  新字段仍可粘贴。selftest example/midterm 均新增 12 条断言（241 PASS）；探针
  `tools/object_fidelity_clip_probe.json`（example+midterm 均可跑）。
  `theme: document.documentElement.dataset.theme || ''` 与 `portable`（try/catch 失败为 null）：
  `buildPortableSlideSnapshot(slide)` 以 `slideCanvasScreenRect` 归一化到 `960×540`，页面背景取
  `.stage-canvas`/slide computed background，原生原子（标题/段落/列表/表格/图片/色块填充，含无文字但
  有背景/clip/radius 的叶节点，如 `.thu-fill`）与 `.edit-overlay` 自由块（按 store model：img、bgGeom、
  imgFill、rot/flipH/flipV、固定 h）均生成源主题无关 shapes（`fixedH:true`；计算样式经
  `lcPortableSerializeElement` 内联并相对 `em`/比例化；剥离 class/编辑器 chrome；SVG/KaTeX 保留 raw；
  样式 clip/radius 存 `bgGeom:{prst:'css',css}`，`lcGeomCss` 支持该分支）；notes 从 `noteEl`/`noteHtml`
  抓取。字体/行高按屏幕字号换算：原生原子/表格 `fsPt = fsLocalPx × atomScale × kx`（`atomScale` 优先
  `r.w/offsetWidth`，内联/旋转/坏盒回退 `canvasScale = cr.w/canvasEl.offsetWidth`），局部 `fsPx` 仍用于 em
  序列化；自由块基准优先内容实际元素（单/首个非 IMG/SVG/CANVAS 子节点）的 computed font/line-height，
  `fsPt = fsPx × slideLocalScale(slide) × kx`，`lineHeight = lhRaw/fsPx`（不用 `.eb-body` 默认 25px/1.5）；
  `lcPortableGeomFromEl` 的 `w/h` 传元素局部 `offsetWidth/offsetHeight`，`lcPortableBorderRadiusCss` 解析
  computed 长语法的 horizontal/vertical 两值，使 border-radius 百分比不随主题/缩放漂移；重拷贝后校验
  target screen font ±15%、line-height ratio ±0.08 且单行标题不换行。`lcSafeInlineBackground` 允许
  `<color> <gradient>` 组合串。`pasteSlidePayloadAsNewSlide` 仅当
  payload 显式带字符串 `theme`、`payload.theme !== 当前 dataset.theme` 且 `portable.shapes` 为数组时走
  `pastePortableSlideAsNewSlide` → `pasteShapeListAsNewSlide(shapes,{title,srcW:960,srcH:540,bg,originX:0,
  originY:0,kind:'lc-slide',reason:'portable-cross-theme',portable:true,fromTheme})`（`pasteShapeListAsNewSlide`
  同步返回；支持可选 `fontFamily/lineHeight/whiteSpace`、`fixedH`、notes/layout/knobs；落位后写回
  `store.created` 保持 `padding=0`/背景/`data-lc-page-fit`）。目标 flow：`padding=0`、`data-lc-page-fit="1"`、
  `zoom=''`、16:9 铺满不 fit-zoom；fixed-stage：`createPastedSlideSkeleton` 的 `.stage-frame/.stage-canvas`，
  块在 canvas 内。标题/notes 保留；`layout`/`knobs` 仅在目标 deck 确有对应 layout 支持
  （`lcTargetDeckSupportsLayout`：非 fixed-stage、`LAYOUT_NAMES` 且 live slides 有该 layout class）或
  `lcTargetDeckSupportsKnobs`（存在 `data-knobs`）时套用；toast 仍「可编辑」且带撤销；
  `lastClipPaste.kind='lc-slide'` 可含 `portable:true,fromTheme`；一次 undo/redo 复原页/块。便携页再复制走
  同一快照（无文字 fill html block 仍保留为 `kind:'fill'`）。同步 `copy` 事件、异步 `copySlideToClipboard`、
  `text/html` marker、自定义 MIME、Office HTML 均保持；无 `theme` 的 legacy payload 或同主题 payload 走
  旧 HTML 精确路径且忽略 `portable`，旧输出/旧 toast/旧 `lastClipPaste` 不变。夹具
  `tests/fixtures/clip_cross_theme_fixture.json`（`python3 tests/make_cross_theme_clip_fixture.py` 生成）；
  探针 `tools/cross_theme_clip_probe.json`；真实双 deck 探针 `tools/cross_theme_font_probe.mjs <mtUrl> <exUrl>`
  （fixed→flow / flow→fixed / normalized re-copy 三链路的屏幕字号 ±15%、line-height、换行断言）。
- **对象级剪贴板富文本与合并单元格保真（rich inline / merged grid）**：非 TABLE 原生 authored 对象的 inner HTML 与 TABLE 每 cell 的 inner HTML 使用 clipboard-only `nativeRichInlineHtml(rootEl, slide, k)`，旧 `cleanInlineCssHtml` / `nativeTableToCleanHtml` / Office·PPTX 输出保持逐字节不变。walker 沿 live DOM 递归：文本 escape；保留语义标签（`a/b/strong/i/em/u/s/code/sup/sub/mark/span/br/img/ul/ol/li` 等，未知标签落 `span` 保留子节点），剥离 `class/id/data-*/contenteditable/script/style` 与事件属性，`display:none`/`visibility:hidden|collapse`/opacity=0 跳过，SCRIPT/STYLE/SVG/CANVAS/VIDEO/AUDIO/IFRAME/OBJECT/SELECT/TEXTAREA/INPUT/BUTTON 跳过；基于自身与父级 `getComputedStyle` 差异内联并按 `k=lcClipOverlayScale(slide, el)`（异常回退 1）缩放 overlay px：color、font-family（安全去双引号）、font-weight、font-style、font-size（与父不同或源 inline 显式 font-size）、line-height 比例（差>0.01）、letter-spacing×k、text-transform、vertical-align（px×k）、white-space（白名单）、opacity（<1 且与父不同，避免根列表重复）、text-decoration-line/style/color/thickness×k、text-underline-offset×k、overflow-wrap/word-break（有效且变化时）、background-color（保留 rgba）、安全 gradient（`lcSafeInlineBackground`）、四边 border（width×k/style/color）、border-radius（px×k、% 保留）、padding 四向×k、margin 四向×k。`<img>` 保留安全 src（`data:image/`、`http(s):`、`blob:` 或相对地址；其它 scheme 丢弃）与 alt，宽高取 `localBoxOf(slide,img)`（0 时回退 computed×k），保留 vertical-align×k 与 border-radius×k；`<a>` 保留非 `javascript:` href（相对/绝对均允许）与 title；`<ul>/<ol>` 且为被选根时输出容器标签本身（嵌套递归保留），style 写 computed `list-style-type`、非默认 `list-style-position`、`padding:0 0 0 paddingLeft×k`、`margin:0`，保留 `<ol start>` 与 `<li value>`，li 的 margin/padding 按 computed×k；根列表的盒样式只留在内层列表，`lcClipRootExtras(cs,k,skipBox=true)` 不在外包裹重复 padding/border/background/radius，避免粘贴双层缩进/边框。非列表外包裹仍 `<div style="${style}">…</div>`：旧字段顺序/值（font-size pt、font-family、color、font-weight、font-style、line-height、text-align、white-space、letter-spacing）不变，其后追加 `lcClipRootExtras(cs,k)` 的 opacity、强制 computed decoration（line/style/color/thickness/underline-offset）、非 none text-transform、非 normal overflow-wrap/word-break，以及根盒背景/边框/圆角/padding（根文本为无自身容器标签，需由外包裹承载）。TABLE：`lcClipTableGrid(tbl,slide,kTable)` 按 `tr` 顺序与 rowspan/colspan 渲染占用矩阵（跨行/跨列占位、跳过已占列、短行/不规则行、末行被 rowspan 占用后只剩少量 cell）；`lcClipTableColumnWidths` 先取 `<colgroup>` 全部 `<col>`（展开 `col[span]`，先解析 inline `style width` 再回退 `getComputedStyle(col).width`，×k，要求展开数==grid 列数且全正才采用），否则以单列 cell 的 live overlay 宽（`localBoxOf(slide,cell).w`）按列平均为已知列宽，再对 colspan>1 的 cell 用 `cell.w - 已知列和` 均分未知列迭代至稳定，缺列用 table 盒宽（`localBoxOf(slide,tbl).w`）剩余均分，最后按 `tableBoxW/total` 归一化，输出每列 `<col style="width:…px">` 完整 colgroup；table 仍 `border-collapse:collapse;table-layout:fixed;width:100%` + overlay font pt/line-height/font-family/color；每 cell 保留 `colspan/rowspan`、独立 font-size pt/line-height 比例/color/font-family/font-weight（th/≥600→700）/background-color/text-align/vertical-align、padding 四向×k、四边 `getComputedStyle` border（width×k/style/color，折叠表格下按浏览器 computed 解析结果、可非整数）；逐 tr 高度用 `localBoxOf(slide,tr).h`（回退 offsetHeight×k；rowspan 行不重复计高）；cell inner 走 `nativeRichInlineHtml(liveTd,slide,ck)`。采集 `collectSelectionClipboardPayload` 期间对选中根元素及全部后代（含表格 cell）同步移除 `lc-authored-sel`/`lc-inline-editing`（记录原 `class` 属性字符串，`finally` 恢复，不改选区状态/undo/事件），避免 `x-studio.css` 选中/行内编辑 chrome 的 `border-radius:3px`/box-shadow 进入 `getComputedStyle` 与 payload；元素自身 inline/主题声明的真实 border-radius 保留并按 k 缩放。落位/undo/toast/`lastClipPaste.kind`/旧 payload 兼容不变。边界：无完整 colgroup 且所有列仅由 colspan 覆盖时未知列均分；`a[href^=javascript:]` 不输出 href；`img` 非安全 scheme 跳过；collapsed table 的 computed border-width 受浏览器设备像素取整影响。selftest example/midterm 260 PASS（+19，含 selected authored radius=0/4px 与 paste/undo 回归）；探针 `tools/object_rich_clip_probe.json`（example+midterm 9/9：rich inline 样式/缩放/href/alt/img/外层 wrapper、列表根容器/nested/marker/indent/宽度/paste/undo/ol、合并表格列宽/逐行高/边框/rich cell/paste 几何/undo、`col[span]`）；旧 `tools/object_fidelity_clip_probe.json`、`tools/clip_probe.json`、`tools/cross_theme_clip_probe.json`、`tools/cross_theme_font_probe.mjs` 回归通过。
- **对象级剪贴板伪元素与视觉特效保真**：clipboard-only rich 路径在 `nativeRichInlineHtml` 内对每个元素按 `::before`/子节点/`::after` 顺序输出；仅合成 computed `position` 为 `static`/`relative`、非 `display:none`/`visibility:hidden|collapse`/`opacity:0`、`content` 为纯 quoted string（可相邻字符串拼接；空串/`none`/`normal` 跳过；拒绝 counter/attr/url/非字符串 token）的伪元素，转义后写成 `<span style="${lcClipRichStyle(null,pcs,parentCs,k,{})}">`，按 k 缩放字号/padding/margin/圆角/边框等（`.cite-evid::after` ¶ 角标与 `.slide.layout-quote` 内联引号合成；`.q::before` ❓、h2 下划线等 absolute/fixed 装饰跳过）。`lcClipEffectsCss(cs,pcs,k)` 仅序列化 `text-shadow`（非 none 且与父级不同；根列表内层与父相同跳过）、`box-shadow`、安全 `filter`（白名单 blur/brightness/contrast/drop-shadow/grayscale/hue-rotate/invert/opacity/saturate/sepia/rgb/rgba/hsl/hsla/calc；任一 `url(`/`expression(`/`javascript:` 或未知函数整条丢弃）、computed `transform`（`matrix(a,b,c,d,tx,ty)` 保留 a–d、tx/ty×k；`matrix3d()` 保留非平移项、第 13–15 项×k；通用 `translate*`/`perspective` px×k；`rotate*/skew*/scale*` 原样；未知函数拒绝）及 `transform-origin`（px×k）。位置：非列表根由 `lcClipRootExtras` 写在外层包裹；rich 后代写在其自身 span 样式；`nativeTableToClipboardHtml` 的 cell 仅在 `lcClipEffectsCss` 非空时追加（无特效旧 cell 输出不变）。颜色/角度/scale 不缩放；伪元素文本进入 payload `textContent` 与 paste 结果。保留选区 chrome 剥离、同 deck paste/单步 undo/toast/`lastClipPaste.kind`/旧 payload 兼容；旧 `cleanInlineCssHtml`、`nativeTableToCleanHtml`、Office/PPTX 路径不变。selftest example/midterm 275 PASS（对象级 +7、便携扩展 +8；累计 275）；新增 `tools/object_extras_clip_probe.json`（example+midterm 均 6/6 checks、`ok=true`，example k=1 / midterm k=1.25）；既有 `object_rich_clip_probe` / `object_fidelity_clip_probe` / `cross_theme` / `clip_probe` / `cross_theme_font_probe` 回归通过。边界：counter/attr 伪内容不合成；伪元素 display 未单独输出；绝对/固定定位伪装饰跳过；未知 filter/transform 函数整条丢弃。
- **便携快照（跨主题整页）视觉特效与伪元素保真**：只改跨主题 `portable` 路径（`payload.theme !== 当前 dataset.theme` + `portable.shapes`），不改同主题/legacy 精确 HTML、旧 Office/PPTX 输出或对象级 rich 路径；纯 helper 复用 `lcClipSafeFilterCss` 白名单与 `lcClipPseudoContent` 规则。形状根（text/table/fill/img/free-block）新增可选 `fx:{opacity?,textShadow?,boxShadow?,filter?}`：`opacity<0.999` 记录数值；`text-shadow`/`box-shadow`/安全 `filter` 的 px 长度按复制尺度换算到 960×540 页面单位（颜色/角度/scale 不变），粘贴时 `lcPortableFxCss(p.fx, (sr.w/srcW)/sc)` 还原到目标内联 px 并再次过滤 safety；`fx` 不包含 `transform`（任意 root transform 本轮不做，避免与 shape AABB/rot 双变换）。后代（富文本子元素、li、free-block 内容元素、table cell）通过 `lcPortableEffectDecls` 相对父级输出 `opacity`、`text-shadow`（仅当与 parent computed 不同才输出，继承同值跳过）、`box-shadow`、安全 `filter`，px 长度转相对自身 font-size 的 `em`；table cell 非 none 特效写入 cell style；无特效时输出保持旧便携 HTML。`::before`/`::after` 用 `lcPortablePseudoHtml` 合成纯 quoted string 伪内容（可相邻字符串、转义为文本；仅 static/relative、非隐藏非 opacity:0；absolute/fixed、counter/attr/url/非字符串 token 跳过）；根原子/后代/free-block/cell 按 before→子→after，伪元素样式调用 `lcPortableRelStyle` 相对元素内联（颜色/字号/字重/行高/margin/padding/border/radius/背景/opacity/文字特效，em 或页面单位）；已物化伪元素 `SPAN` 若具非零 padding/margin、border、radius 或 `inline-block/inline-flex/inline-grid`，也走盒模型声明输出（普通无盒值 span 不变）；便携文档序列化 `TABLE` 始终 pin `font-size:1em`（防目标固定舞台 `.slide table{font-size:.82em}` 压缩 cell 字号与 em 阴影），table 根伪元素放在 `<table>` 外层同父容器 `<span>`（cell 伪元素在 cell 内）。防重复：`lcPortableAtomHtml` 设 `ctx.rootEl` 由 shape wrapper 独占根特效，内层 list/table/child 不再输出根 effects；free-block `rootCtx.rootEl=baseEl` 且仅 `serializeChildren(body,rootCtx)` 一次，不误出 body 伪元素；table root fx 由 wrapper 承载，其 cell text-shadow 相对 table root 判断。img 形状 fx 对应粘贴时包裹 `lcImgPayloadContentHtml` 的 wrapper，再复制从 wrapper 读取。便携页 recopy 保持 fx/pseudo，无 NaN，不泄漏 class/data-eid/portable 字段到可见文本；旧 payload 无新字段时输出不变；legacy/同主题忽略 `portable`；undo 恢复页数，`lastClipPaste` 保持 `kind:'lc-slide'`/跨主题 `portable:true`。selftest example/midterm 275 PASS（+8；+3 条 recopy 回归：伪元素 span 盒模型保留、table font-size pin 后 cell 字号/阴影屏幕尺度不缩水）；新增 `tools/portable_extras_clip_probe.json`（两 deck 5/5 checks：snapshot/paste/recopy/legacy/undo，recopy 额外校验 span margin/padding/border 与 cell 字号/阴影比例）；新增 `tools/portable_table_recopy_clip_probe.json`（两 deck 7/7 checks：snapshot/paste1/recopy1/paste2/recopy2/paste3/undo）；回归 `cross_theme_clip_probe`、`cross_theme_font_probe`、`object_rich/fidelity/extras`。边界：root transform 不做；filter 仅白名单函数（url()/expression()/javascript:/未知函数整条丢弃）；伪内容仅纯字符串 static/relative，absolute/fixed/counter/attr/url 跳过，不重放伪元素定位偏移；table 根伪元素位于 table 外层；跨主题粘贴后的单表格自由块（body → 可选 wrapper DIV → 唯一 TABLE，允许物化 table 根伪元素 SPAN 兄弟、无并列文本/块）再复制保持 `kind:'table'`（位置/尺寸/rot/flip/fixedH/text/fsPt/fontFamily/lineHeight/html；wrapper 根级 opacity/text-shadow/box-shadow/safe filter 记入 shape.fx）；TABLE 根不内联 background/margin/padding/border/border-radius/overflow/box-shadow 主题 chrome（通用 `lcPortableSerializeElement`/`lcPortableRelStyle` 的 TABLE 分支同样剥离；cell 级背景/边框/padding/字号/字体/颜色/特效/伪元素/colspan/列宽完整保留），目标主题 table 根 computed 与同页同字号参考 plain table 一致，三跳稳定。边界：自由块表格与文本/其他块并列或非唯一单表仍走 text 路径；该归一化不改同主题/legacy 精确 HTML、对象级 rich 或 Office/PPTX 路径。
- **粘回自家整页**：识别 marker → 直接贴成新页（重排块 id、保留 title/layout/knobs/notes/自由块、
  文字可编辑），一次撤销。导出/交付物不依赖剪贴板。
- **粘外部整页**（PowerPoint/WPS 幻灯片 HTML，或 WPS 实机的 960×540 整页 PNG）：
  先分类再弹 `#lc-paste-chooser`；标准 16:9 整页图片默认「贴成新页（整页图片）」，
  非标准 16:9 图片（如 1768×1004 选区截图）默认「只贴到当前页」。
- **粘 PPTX 文件**（剪贴板里的 `.pptx` 文件 / `pptxFile`）：纯浏览器解析（不引第三方库）：
  ZIP 手读 EOCD+中央目录+本地头，method 0 直取、method 8 `DecompressionStream('deflate-raw')`；
  按 `p:sldIdLst` + `presentation.xml.rels` 顺序读页；`p:sp`/`p:pic`/`p:graphicFrame`(a:tbl)/
  `p:grpSp`(按 `a:xfrm` off/ext/chOff/chExt/rot 复合变换：子坐标缩放→平移→绕组中心顺时针旋转，嵌套递归复合；子形状中心映射、有效 rot=自身+祖先组 rot、宽高按累计轴因子缩放) 转纯 JSON shape（pt 坐标、文字/表格/图片 data URL/填充块），
  `p:cxnSp`/图表计入 skipped；`p:bg` 作页背景。选择器内完成「解析中 → 页选择 + 贴成新页 /
  插入全部 N 页（单次历史，整批一次撤销）/ 取消」，失败在框内红色诊断 + toast；
  `pasteClipboard()` 读 pptx 文件口味并走同一链路。`__lcDeckEditor.parsePptxBytes` /
  `pastePptxSlideAsNewSlide` / `pastePptxSlidesAsNewSlides` 为调试/验收入口。
- **Finder / 文件 URL `.pptx` 兜底（`pptx-uri`）**：Finder/Safari 或异步 Clipboard API 可能只暴露
  `.pptx` 文件 URL、无文件本体；不可把文件名/URL 当普通文字粘贴或静默失败。
  - **双通道 URI 口味**：同步 `readClipboardPartsSync(dt)`（`document paste`）与异步 `pasteClipboard()`
    （`navigator.clipboard.read()`）都识别 `text/uri-list`、`public.file-url`、`text/x-moz-url`，优先序同左。
    `text/uri-list` 与 `public.file-url` 按行 trim，跳过空行与 `#` 注释行；`text/x-moz-url` 只取首行作为 URL
    （不扫描第二行标题）。每条候选经 `lcSafeDecodeUri`（`decodeURIComponent`，非法 `%` 序列 catch 后保留原串）
    解码；`lcPptxUriParts` 只接受 `^file:`：先剥离 `?query`/`#hash`（`file://` 用 `new URL(...).pathname`，否则取
    `file:` 后路径），`\` 归一为 `/`，仅当解码后路径匹配 `/\.pptx$/i` 命中；`uri` 为原始 trim 字符串，
    `name` 为解码后 basename（空回退 `演示文稿.pptx`）。非 `file:` URI（`http:`/`https:`/`//host`/`smb:` 等）与
    非 `.pptx` 扩展名不识别；query/hash 不影响扩展名判断，支持中文/空格 percent-encoding。
  - **文件项扫描与优先级**：`lcPickPptxFile(items, files)` 先扫描 `dt.items` 中 `kind === 'file'` 且
    `typeof getAsFile === 'function'` 的项（`try getAsFile()`；空 MIME 时按文件名 `.pptx` 识别），再扫描
    `dt.files`；`lcIsPptxFile` 先判文件名 `/\.pptx$/i`，否则保留旧 `/presentation|powerpoint|\.pptx?$/i`
    对 `${type} ${name}` 的兼容；返回首个命中 File。真实 File 永远优先于 URI：`classifyClipboardParts` 先返回
    `pptx-file`，仅当 `parts.pptxFile` 缺失才看 `pptxUri`。
  - **分类与降级**：`classifyClipboardParts` 顺序为 `lc-slide` → `lc-objects` → `pptx-file` → `pptx-uri` →
    `ext-slide`/`html` → `rtf` → `plain-text` → `image`；`pptx-uri` 仅在没有 `html`、没有 `imgBlob`、没有内存
    `clipboardSlidePayload`/`clipboardModel` 时返回 `{kind:'pptx-uri', uri, name}`（有效 longcarve payload /
    slide payload 已在前序返回，优先于 URI）。URI-only 时 `doPasteParts` 不建页/块、不进粘贴选择器，写入
    `lastClipPaste = {kind:'pptx-uri', at, reason:'pptx-uri', uri, name}` 并 toast：
    `检测到「<name>」的 PPTX 文件链接，但浏览器没拿到文件本体，无法直接读取本地路径；请从 Finder 重新复制 PPTX 文件本身，再在编辑器直接按 ⌘V 粘贴。`
    （无 `name` 文案为 `检测到 PPTX 文件链接，但浏览器没拿到文件本体，无法直接读取本地路径；请从 Finder 重新复制 PPTX 文件本身，再在编辑器直接按 ⌘V 粘贴。`），
    然后返回 0。同步 `document paste` 拦截 guard 增加 `!parts.pptxUri`（纯 URI 无 plain 也会被 `preventDefault`
    并诊断）；异步 `pasteClipboard()` 将 `pptxUri` 计入非空条件，返回 `false`，且 `lastClipPaste.kind === 'pptx-uri'`
    时不再叠加通用空内容 toast。`window.__lcDeckEditor.readClipboardPartsSync` 暴露供探针直接调用。
  - **旧路径不变**：同时有 `html` / 真实 File / 有效 payload / slide payload / 图片 / 内存模型时走旧优先级，
    不触发 `pptx-uri`；`http(s)` 链接与普通文字仍走 `plain-text`；粘贴选择器打开时的 busy 保护（直接
    `preventDefault` + busy 提示，不改 `lastClipPaste`）与编辑态（`textEditEl` / `contenteditable` / input /
    textarea）原生粘贴保护（不拦截）均先于 URI 读取，行为不变。
  - **未做/边界**：浏览器安全模型下无法从 `file:` URI 读取本地文件本体或路径（仅诊断 + toast，仍需从 Finder
    复制文件本体后在编辑器按 ⌘V）；非 `file:` URI、非 `.pptx` 扩展名、`public.file-url` 缺失或被浏览器隐藏时
    无法诊断；Finder 未提供 URI 口味而只有文件名文字时仍按普通文字处理。
- 新页统一带 `.lc-imported-slide`；thu-ppt 固定舞台保持 16:9 1280×720 舞台坐标系（页背景写
  `.stage-canvas`），流式主题整页图片/形状铺满整页（清 padding，不触发 fit-zoom）；
  归一化整页导入（`pasteShapeListAsNewSlide` 的 shapes+`srcW/srcH` 分支、`pasteImageAsSlide` 整页图片）
  在 slide 节点写 `data-lc-page-fit="1"`（随 `store.created`/undo/复制/重载保留），`contentNeed` 见标记直接
  返回 0 → flow 主题下 fit=1（`slide.style.zoom` 为空）、块中心按 slide 本地盒归一化不缩放；旋转 AABB /
  裁剪图 / 效果溢出页边按页边界裁切（等同 PowerPoint），绝不触发全页 fit-zoom。`contentNeed` 另规定只统计
  自由块 `.edit-block` 外层盒（跳过块内会被 `overflow:hidden` 裁剪或旋转的子元素），普通原生页内容 fit
  与 fixed-stage 行为不变。`flowHtml`（无绝对几何的外部流式 HTML）不写该标记，保留旧内容 fit。
  自由块 `.eb-body` 撑满块盒（`width/height:100%`），填充块与 `object-fit:contain` 图片依赖它。
- 对象级复制 HTML 必须转义 `font-family` 中的双引号（`cssFontFamily`，改单引号），否则
  `style="…"` 会被截断；整页 Office HTML 与对象级 HTML 都有 selftest/探针断言。
- **PPTX 图片几何/效果（`p:pic`）**：`a:xfrm` 的 `flipH`/`flipV` → shape 仅在 true 时带 `flipH:true`/`flipV:true`；
  `p:blipFill/a:srcRect` 的 `l/t/r/b`（1/1000 % → 小数，负值按 0；`l+r>=0.98` 或 `t+b>=0.98` 忽略裁剪）
  → 仅非 0 时带 `crop:{l,t,r,b}`（0–1，4 位小数）；`a:blip/a:alphaModFix@amt`（1/1000 %）→
  `opacity=clamp(amt/100000,0,1)`，仅 <0.999 时写入。普通图/文本/表格不带这些字段。渲染：无变换时保持
  原单 `<img … object-fit:contain …>` markup 不变；有变换时外包 `position:relative;width:100%;height:100%;
  overflow:hidden` div，裁剪按 `vw=1-l-r`、`vh=1-t-b` 拉伸填满（img `position:absolute; width:(100/vw)%;
  height:(100/vh)%; left:-(l/vw*100)%; top:-(t/vh*100)%`，3 位小数），flip **不写进** wrapper/img（内层无 scale，`a:tile@flip` 的 pattern 内部镜像仍保留），改由 block model
  可选布尔 `flipH/flipV` 与外层 `.edit-block` transform `scaleX(-1)` / `scaleY(-1)` 统一施加（单一来源；
  裁剪后的可见框同样随外层翻转），opacity 写在 img 上，块仍为 fixedH 固定 w/h。
  **p:sp 图片填充与预设几何**：共用 `a:blipFill` 解析（`a:stretch` 支持且优先；仅 tile-only 走 `a:tile` 平铺，
  见下）；`p:sp` 无文字且有有效图片填充（stretch 或 tile）→ `kind:'img'`（同带 src/crop/flipH/flipV/opacity + geom，
  tile 时另带 `tile`；blipFill 优先于 solidFill）。**`p:sp` 图片填充 + 文字叠加**：`p:sp` 有非空 `txBody` 文字且
  `a:blipFill`（stretch 或 tile-only）有效（`lcPptxBlipFillParse` 返回非 unsupported 且有 src）时，仍输出
  `kind:'text'`，保留 text/x/y/w/h/fsPt/color/bold/italic/align/font/html/rot/flipH/flipV/isTitle 等字段，并新增
  可选 `imgFill:{src, crop?, opacity?, tile?, geom?}`：`src` 为内嵌 data URL；`crop` 仅有效时；`opacity` 仅 <0.999
  时；`tile` 仅 tile-only 路径；`geom` 仅 `lcPptxGeomParse` 识别出的非 rect 预设。形状自身 `a:xfrm` 的
  `rot/flipH/flipV` 留在 text 顶层（外层块翻转/旋转），**不放进** `imgFill`；`a:tile@flip` 仍只在 `imgFill.tile.flip`。
  有效 blipFill 作为形状填充优先于 solidFill/gradFill（此时 text 形状不带 `bg`）；blipFill 无法解析/不支持（缺 rel、
  外链、图不可解码的 tile 等）时**完全回退**现有 `solidFill > gradFill > 无 bg` 文本背景逻辑，旧行为不变。
  粘贴/渲染：带 `imgFill` 的 text shape 落为可编辑 html 块，model 保留 `imgFill`（深拷贝/对象复制粘贴/duplicate/
  undo-redo/reload 全保留），并附带可选 `imgFillW/imgFillH` = 源形状 pt 盒（供 tile viewBox/origin/cell 与
  roundRect 百分比和同源 `kind:'img'` 块逐字一致；缺省回退 block w/h）。`renderBlock` 在 `.edit-block` 下、`.eb-body`
  之前维护直接子层 `div.eb-fillbg`（`position:absolute;inset:0;overflow:hidden;pointer-events:none;`，不标
  data-editor-chrome），内部复用 `kind:'img'` 图片填充 markup：plain `<img>`（无 crop/opacity/geom 时保持旧样式）、
  crop 百分比定位、opacity、`lcGeomCss` clip/圆角、tile-only 的 `svg.lc-tile` + `<pattern>`（唯一 id、viewBox/原点/
  cell 与同尺寸 img 块一致）；文字 `.eb-body` 设 `position:relative;z-index:1` 在背景层之上；背景层不得放进
  `.eb-body`，不得进入可编辑文本/model.content/innerText；块固定 h（与 img/fill 一致）。无 `imgFill` 的块不出现
  `.eb-fillbg` 且旧 DOM/样式逐字节不变。翻转块 inline 编辑 counter 只作用于 `.eb-body`，背景层继续随外层
  `.edit-block` 的 rot/flip；handle/选择/拖拽/缩放/删除不回归。`renderBlock` 重渲染幂等：相同 `imgFill` + 源盒复用
  现有 `.eb-fillbg` 节点与 pattern id（不重建 innerHTML）；模型去掉 `imgFill` 时移除 `.eb-fillbg` 并清除 body 的
  position/z-index；再恢复时重建于 `.eb-body` 之前。复制/导出：`buildOfficeSlideHtml` 对带 `imgFill` 的自由块在
  同一绝对盒（保持 rot/flip transform 与源布局）内输出背景层 + 文字层（不重复输出两套文字/盒）；无 `imgFill` 块
  输出保持原字符串不变。对象复制 `collectSelectionClipboardPayload` 的 `payload.items[].model.imgFill` 保留供
  longcarve 回贴；外部 HTML 对带 `imgFill` 的 text 块自包含背景 data URL + 文字（`absolute` 背景层 + `z-index:1`
  文字层），`plain` 仍只含文字；`copyPayloadStrings` 保持 marker+body。
  **`a:tile` 平铺图片填充**：`lcPptxBlipFillParse` 仅在无 `a:stretch` 时读 `a:tile`：`lcPptxTileParse` 解析
  `sx/sy`（ST_Percentage：带 `%` → parseFloat/100，否则 /100000；非有限或 ≤0 → 1；clamp 0.01..100；4 位小数）、
  `tx/ty`（EMU÷12700 → pt，允许负值，2 位小数）、`algn` 白名单 `tl/t/tr/l/ctr/r/bl/b/br` 缺省/未知 → `tl`、
  `flip` 白名单 `none/x/y/xy` 缺省/未知 → `none`；`lcPptxImageSize` 用 `new Image()` 解码 dataURL 取自然像素
  `nw/nh`（PNG/JPEG/GIF/WebP），解码失败或 0 尺寸 → `{unsupported:true}`（`p:pic` skipped、`p:sp` 旧回退）；
  平铺单元 96dpi 口径 `w=round2(nw*cropW*0.75*sx)`、`h=round2(nh*cropH*0.75*sy)`（cropW=1-l-r、cropH=1-t-b，
  无 crop 为 1），w/h≤0 → unsupported；成功返回 `{src, crop?, opacity, tile:{sx,sy,tx,ty,algn,w,h,nw,nh, flip?}}`
  （无 crop 不写 crop，`flip==='none'` 不写 flip），`p:pic`/无文字 `p:sp` 的 img 输出把 `tile` 附在 payload 末尾。
  渲染（`kind:'img'` 且 `tile.w>0 && tile.h>0`）：wrapper `position:relative;width:100%;height:100%;overflow:hidden;
  display:block;` + geom CSS（不含 flip transform；flip 由 `.edit-block` 外层统一施加），fixedH；内部 `<svg class="lc-tile" width="100%" height="100%"
  viewBox="0 0 p.w p.h" preserveAspectRatio="none" style="width:100%;height:100%;display:block;[opacity:…]">`，
  `<defs><pattern id="lctpN" patternUnits="userSpaceOnUse" width=cellW height=cellH x=originX y=originY>`（id 模块级
  递增唯一）放 tile 图像，末尾 `<rect width="100%" height="100%" fill="url(#lctpN)"/>`；对齐 `ax(l/tl/bl=0,ctr=0.5,
  r/tr/br=1)`、`ay(t/tl/tr=0,ctr=0.5,b/bl/br=1)`（单字符 `t`→ax.5/ay0、`l`→ax0/ay.5），`originX=ax*(p.w-tile.w)+tx`、
  `originY=ay*(p.h-tile.h)+ty`（3 位小数）；cell/图像数：flip none `w×h` 1 个，flip x `2w×h` 2 个（[w,2w]
  `<g transform="translate(2w 0) scale(-1,1)">`），flip y `w×2h` 2 个（`translate(0 2h) scale(1,-1)`），flip xy
  `2w×2h` 4 个（含 `translate(2w 2h) scale(-1,-1)`）；crop 用嵌套 `<svg x y width=tile.w height=tile.h
  viewBox="l*nw t*nh cw ch" preserveAspectRatio="none"><image href x=0 y=0 width=nw height=nh/></svg>`；opacity<0.999
  写 svg style；`tile` 异常回退旧 `<img>` 路径，无 tile 旧 markup 一字不变。`lcPptxGeomParse(spPr)`：
  `ellipse` → `geom:{prst:'ellipse'}`；`roundRect` → `a:gd[@name="adj"]/@fmla` 的 `val N`（缺省 16667，
  clamp 0..50000，4 位小数 frac，仅 >0 写入 `{prst:'roundRect',adj}`）；`rect`/其它不写。渲染时 img
  wrapper 追加 `border-radius`（ellipse `50%`；roundRect `rad=adj*min(p.w,p.h)` →
  `border-radius:(rad/w*100)%.3f / (rad/h*100)%.3f`）；fill 有 geom 时替换 `border-radius:2px`，无 geom 保持原
  markup；crop/flip/opacity 规则不变。解析字段由 `parsePptxBytes` 返回（无新增导出）；
  **预设 clip-path 几何与 a:gradFill**：`lcPptxGeomParse` 另支持 16 个常见预设（triangle/rtTriangle/diamond/
  parallelogram/trapezoid/pentagon/hexagon/octagon/chevron/homePlate/rightArrow/leftArrow/upArrow/downArrow/plus/star5）
  → `{prst}`，`flowChartDecision`→`diamond`、`flowChartTerminator`→`roundRect adj=0.5`；`lcGeomCss` 输出固定顶点的
  `clip-path:polygon(…)`（百分号坐标），img wrapper 与 fill div 均适用；`rect`/未知仍返回 null。
  `lcPptxGradFillParse(gradFill, theme)`：`a:gsLst/a:gs` pos clamp 0..100000 → 颜色（`srgbClr`/`schemeClr`/
  `sysClr`/`prstClr`）→ 升序。渐变色标 alpha（`a:alpha@val`，1/1000%）：缺省/非法/NaN 视为 100000，夹到 0..100000；
  <5000 跳过；alpha=100000 输出 `#RRGGBB`（旧格式）；5000..99999 输出 `rgba(R, G, B, A)`（R/G/B 整数、逗号后空格，
  `A=Math.round(alpha*1000)/1000` 去尾零，如 `rgba(255, 0, 0, 0.5)`；99999 四舍五入为 `1`）。
  `solidFill` 的 `a:alpha` 与渐变色标共用同一规则（见下方「纯色填充半透明」）。`a:lin@ang`(1/60000°) 优先于 `a:path` →
  `deg=(ang/60000+90) mod 360`（缺 a:lin 且无 a:path 默认 90deg；a:lin@ang 缺省 0 → 90deg）；
  `a:path path="circle"` → `radial-gradient(circle at <cx>% <cy>%, <全部色标>)`；`path="rect"` →
  `radial-gradient(ellipse farthest-side at <cx>% <cy>%, <全部色标>)`（矩形径向按 CSS ellipse 椭圆近似，不是精确 rect 距离场）；
  `path="shape"`/缺 `path` 属性/未知 path → `linear-gradient(90deg, <全部色标>)`（保留全部中间色标，不再只取首末）。
  径向中心读 `a:path/a:fillToRect`（兼容 `a:gradFill` 直接子元素）的 `l/t/r/b`：数值 `0..100000` 归一化 /100000，
  百分比字符串 `"N%"` 归一化 /100；缺失属性=0；空串/非数字/非有限/超界（数值越 0..100000 或百分比越 0..100%）→
  整个 `fillToRect` 回退 50% 50%；无 `fillToRect` 等价全 0 → 50% 50%；`cx=(l+1-r)/2`、`cy=(t+1-b)/2`，
  百分比保留 2 位小数并去尾零（0% 0%、50% 75%、16.67% 33.33%）。≥2 有效色标 → 对应 gradient CSS
  （stop 位置 `pos/1000`% 最多 2 位小数）；1 色标回退纯色（半透明输出同一 `rgba(...)`，不透明 `#RRGGBB`）；0 色标为空。
  应用：`p:bg/p:bgPr/a:gradFill` 整页背景（fixed-stage 写 `.stage-canvas`，流式主题写页节点）；`p:sp` 无文字无
  solidFill/blipFill 时 gradFill→`kind:'fill'`（可与 geom 叠加）；`p:sp` 有文字且 blipFill 无效/无、仅 gradFill 时写入 text 的 `bg`；
  solidFill 优先级与旧 markup 不变。Office HTML 导出：free block 内联 `background` 允许安全纯 CSS 值
  （`#hex`/`rgb()`/`rgba()`/`linear-gradient()`/`radial-gradient()`，拒绝 `url(`、引号、反斜杠、大括号、尖括号、
  `expression(`/`javascript:`），fill 块 solid/rgba/gradient 与渐变文字背景均进入 Office HTML（无 background 旧内容输出不变）；
  `buildOfficeSlideHtml` 的 960×540pt 包装层取 canvas 的 computed `backgroundImage`：含 `gradient(` 且无引号/反斜杠/`url(` 时
  在原 `background-color` 后追加 `background-image:<computed>;`，无渐变时包装层 markup 逐字节不变。未做：`a:tile`
  平铺尺寸按 96dpi 自然像素口径估算、`a:tile` 不可解码/未知格式回退（unsupported）、外链图片、未列预设（按矩形）。
  **纯色填充半透明（solidFill/a:alpha）**：`lcPptxColorFromFill` 统一处理 `srgbClr`/`schemeClr`/`sysClr`/`prstClr`
  的 `a:alpha@val`（1/1000%）：缺省/非法/NaN → 100000，夹到 0..100000；<5000 返回 `''`（透明跳过）；100000 →
  `#RRGGBB`（旧格式逐字节一致）；5000..99999 → `rgba(R, G, B, A)`（R/G/B 整数、逗号后空格，
  A=`Math.round(alpha*1000)/1000` 去尾零；99999 四舍五入为 `1`）。覆盖：`p:sp` 无文字 fill 块、文字 shape 背景
  （`blipFill` 缺失 rel/不可解码等无效/不支持时回退 solidFill，solidFill 优先于 gradFill）、`p:bg/p:bgPr/a:solidFill`、
  `p:bg/p:bgRef`、表格 `tcPr/a:solidFill` 单元格底色、`lnB/a:solidFill` 边框、文字 run 颜色（`rPr/a:solidFill`）；
  无 alpha/alpha=100000 输出与旧 markup 逐字节一致。`<5000`：无文字 shape 不产生块；有文字 shape 保留文本但无背景；
  表格底色省略、边框走旧默认 `#d0d5dd` 回退。渲染链路：页面背景（fixed-stage `.stage-canvas` / 流式页节点）、fill 块、
  文字底/字色、表格单元格底色/边框/字色全部保留 rgba 字符串；DOM computed、对象复制 payload/external HTML、
  `buildOfficeSlideHtml` 保留 rgba；`renderBlock` 重渲染幂等、整页重贴与 undo 不丢。Office HTML：free block 的
  rgba `background`/`color` 经 `cleanInlineCss` 保留；`allowBackground=true` 额外放行 0<alpha<1 的
  `border-bottom`/`border-bottom-color: … rgba(...)`（无 alpha 旧输出不变）；960×540pt 包装层继续写 canvas computed
  `background-color`（纯色 rgba 页背景即 `rgba(...)`），无渐变时 markup 逐字节不变。夹具
  `tests/fixtures/clip_solid_alpha_fixture.pptx`（`python3 tests/make_pptx_solid_alpha_fixture.py` 生成：
  srgb/scheme/sys/prst solidFill alpha、100000/无 alpha/非法/缺失 val/越界 clamp/4999 跳过/99999·12345 舍入、
  坏 blipFill 回退、solidFill 胜 gradFill、文字底/字色、表格底色/lnB 边框/字色、opaque 对照、bgPr/bgRef 页背景）；
  探针 `tools/pptx_solid_alpha_probe.json`。未做/边界：`a:avLst` 自定义参数（roundRect adj 除外）不解析（`a:custGeom` 见下）；solidFill 的 lumMod/lumOff/tint/shade/hueMod/satMod 等颜色变换忽略（仅 alpha 生效）；表格只解析 `lnB`
  边框（lnT/lnL/lnR/斜线不还原）；`p:bg` 仍仅 bgPr/solidFill（或 bgPr/gradFill 见上）与 bgRef 纯色/渐变，bgPr
  图片背景不解析。
  **自定义几何（a:custGeom → polygon clip-path）**：`lcPptxGeomParse(spPr)` 先查 `spPr` 子节点是否存在 `a:custGeom`；
  存在则只走 `lcPptxCustGeomParse`，成功返回 `{prst:'custom',pts:[[xPct,yPct],…]}`，失败返回 null（按无 geom/矩形处理，
  **不回退** `prstGeom`）；不存在时旧 `prstGeom` 逻辑与输出逐字节不变。parser：在 `a:custGeom/a:pathLst` 中忽略空
  `a:path`，要求恰有一个非空 `a:path`（多个非空/无 path → null）；`a:path@w`、`@h` 必须为正有限数字，否则 null；
  不处理 `a:gdLst` 公式/guide 引用（`a:pt@x/@y` 必须是数字字面量，非数字/`#…` → null）。按顺序解析 path 子命令：
  `a:moveTo`（1 pt；已开始子路径再 moveTo → null）；`a:lnTo`（1 pt）追加；`a:cubicBezTo`（3 pts）从当前点按参数
  t=i/8（i=1..8）采 8 点追加；`a:quadBezTo`（2 pts）按 t=i/6（i=1..6）采 6 点追加；`a:arcTo`（wR/hR/stAng/swAng
  均为数字，角度单位 1/60000°；要求 wR/hR>0 且有当前点；圆心=当前点−(wR·cos(stAng), hR·sin(stAng))；
  swDeg=swAng/60000；n=max(2,min(36,ceil(|swDeg|/15)))；按角度 stAngRad+swRad·i/n（i=1..n）追加椭圆弧采样点）；
  `a:close` 结束当前子路径（之后同 path 再出现非空绘制命令/moveTo → null）；其它非空命令、pt 数不对、lnTo 前
  未 moveTo → null。归一化 `xPct=round2(x/pathW*100)`、`yPct=round2(y/pathH*100)`（按 path@w/h，不按形状 ext）；
  相邻相同点去重，末点等于首点则去掉末点；少于 3 点或总点数 >400 → null。`lcGeomCss(geom,w,h)`：`prst==='custom'`
  且 pts 为 ≥3 个有限点 → `clip-path:polygon(${pts.map(([x,y])=>`${x}% ${y}%`).join(', ')});`（数字用 JS String，无多余
  尾零；负数/超 100% 原样保留）；异常 pts 返回空串；既有 ellipse/roundRect/16 预设/rect 输出逐字节不变。custom
  自动作用于 `kind:'fill'` div、`kind:'img'` wrapper（含 `p:pic`）、`p:sp` 文字+blipFill 的 `imgFill.geom`/`.eb-fillbg`；
  `p:sp` 有文字且仅 solidFill/gradFill 的文本背景几何见下节（`bgGeom` + `.eb-bgshape`，无 geom/rect/无底文本仍走旧逻辑）；组变换/rot/flip/xfrm 逻辑不变（custGeom
  不参与坐标变换）。对象复制/粘贴 payload 与外部 HTML、整页复制→贴为新页、重渲染幂等、单步 undo/redo 均保留
  custom geom；Office HTML 沿用现有 free-block clean CSS（不新增 clip-path 放行），只保证无 NaN/不破坏导出。夹具
  `tests/fixtures/clip_cust_geom_fixture.pptx`（`python3 tests/make_pptx_cust_geom_fixture.py` 生成：2 页，直线多边形
  fill、cubic blob fill、quad fill、arcTo 半圆 fill、`p:pic` custom geom、`p:sp` 文字+blipFill custom geom、rot30
  custom fill、组内 custom child、custom 与 prstGeom ellipse 共存（custom 胜出）、空 path 忽略后第二 path 生效；
  fallback 对照：多非空 path/多 moveTo/guide 引用/缺 path@w/缺 path@h 均 null 且不回退 ellipse；roundRect adj=25000、
  ellipse pic、triangle、rect 回归）；探针 `tools/pptx_cust_geom_probe.json`。边界/未做：`a:gdLst` 公式与 guide 引用
  不解析（回退矩形）；多子路径/多 path 不拼合；`a:avLst` 自定义参数（roundRect adj 除外）仍未做。
  **`p:sp` 文字形状 solidFill/gradFill 背景几何（`bgGeom` → `.eb-bgshape`）**：`p:sp` 有非空 `txBody`、无有效 `blipFill` 时，背景色沿用旧优先级 `solidFill > gradFill > 无背景`（含 `a:alpha` 半透明与 `lcPptxGradFillParse` 渐变 CSS）；若 `lcPptxGeomParse(spPr)` 得到非 rect geom（ellipse / roundRect 含 `adj` / 16 预设 / custom polygon），解析结果额外写 `shape.bg`（背景 CSS 字符串）、`shape.bgGeom`（同 `lcPptxGeomParse` 结果）、`shape.bgGeomW/bgGeomH`（源形状 pt 盒，口径同 `imgFillW/imgFillH`，供 `lcGeomCss` 计算 roundRect 百分比）。无 geom、rect、非法 custom（`lcPptxCustGeomParse` 返回 null 时不回退 prstGeom）、缺失 geom、no-fill 均不写 `bg/bgGeom/bgGeomW/bgGeomH`，沿用旧文本 content 内联 `background:…`（或纯文本），旧 DOM/旧输出逐字节不变。有效 `blipFill` 仍优先（`imgFill` 分支不变，不写 bgGeom）。粘贴 `pasteShapeListAsNewSlide` 仅在非 imgFill 且 `p.bg && p.bgGeom` 时深拷贝到 free block model 的 `model.bg/model.bgGeom/model.bgGeomW/model.bgGeomH`（固定 h，`content` 只保留文字 div，不写 `background:`/`clip-path`）；无 geom 控制块不新增这些键。渲染：`renderBlock` 在 `.edit-block` 下、`.eb-body` 之前创建直接子层 `div.eb-bgshape`（`position:absolute;inset:0;pointer-events:none;`），内部 `lcBlockBgGeomHtml` 输出 `<div style="width:100%;height:100%;background:<bg>;<lcGeomCss>"></div>`，背景先经 `lcSafeInlineBackground` 校验（拒绝 `url(`/引号/反斜杠/`{}<>`/`expression(`/`javascript:`）；geom 缺失/异常时 `lcGeomCss` 为空即矩形回退；`lcBlockBgGeomBox` 取正数 `bgGeomW/bgGeomH`，否则回退 `model.w/model.h`/1；`lcBlockBgGeomKey` 由 box、bg、JSON.stringify(bgGeom) 组成，重渲染复用同一层节点/innerHTML（幂等）；去掉 bgGeom 时移除层并清 body `position/z-index`，恢复后重插于 `.eb-body` 前。有背景层时 `.eb-body` 设 `position:relative;z-index:1`、无 clip-path，文字保持可编辑且不被裁剪；背景层不进入 `model.content`/`.eb-body`/`innerText`。`imgFill` 优先，`lcBlockTextBgHtml` 先返回旧 `lcBlockImgFillHtml`（旧 `.eb-fillbg` 逐字节不变），否则返回 bgGeom 层。旋转/翻转由外层 `.edit-block` 统一施加到背景层与文字；组变换在解析/paste 阶段已落在模型的 x/y/w/h/rot/flipH/flipV。无 bgGeom/无 imgFill 的控制块不出现 `.eb-bgshape`/`.eb-fillbg`，body 无 position/z-index 内联样式（旧 DOM 逐字节兼容）。对象复制 `collectSelectionClipboardPayload`/`computeTextPlainAndHtml`、`copyPayloadStrings`、`doPasteParts`、整页 `buildCopiedSlidePayload`/`slidePayloadStrings`/`pasteSlidePayloadAsNewSlide`、重渲染幂等、inline 编辑、单步 undo/redo 全链路保留模型字段；复制外部 HTML 为 `relative` 容器内背景层（带 clip/border-radius）+ `z-index:1` 文字层，`plain` 仅文字；整页 Office HTML 的 free block 在同一绝对盒内输出 fillLayer（裁剪只作用于背景）+ 未裁剪文字层，旧无 geom 块输出不变且无 NaN。夹具 `tests/fixtures/clip_text_bg_geom_fixture.pptx`（`python3 tests/make_pptx_text_bg_geom_fixture.py` 生成：单页 960×540pt，17 个 `p:sp` 文本形状：ellipse/roundRect adj=25000/triangle/custom diamond/quad + solidFill/gradFill 含 rgba 渐变、rect solid/grad 对照、no-fill、非法 custom（两非空 path + ellipse 不回落）、缺 geom、rot30、flipH、组缩放 0.5 内 triangle、有效 blipFill 优先、坏 blipFill 回退 solidFill+geom）；探针 `tools/pptx_text_bg_geom_probe.json`。边界：仅 `p:sp` 有文字且 solidFill/gradFill 的背景几何；图片填充走既有 `imgFill`；custom 不解析 guide/多 path（回退矩形）；`a:avLst` 自定义参数（roundRect adj 除外）仍未做。
  **`a:xfrm@rot` 形状旋转与 `p:grpSp` 组旋转/翻转传播**：`lcPptxXfrmParse` 读 `rot`（1/60000° 顺时针，→
  `lcNormRotDeg`：`%360` 到 `[0,360)`，round2，非法/缺省/0/整圈→0）与 `flipH/flipV`（布尔）；`p:sp`（text /
  img 含 tile / fill）、`p:pic`、`p:graphicFrame`(table) payload 仅 `rot>0` 写 `rot`、仅 true 写
  `flipH/flipV`（未旋转未翻转不带键，旧 markup 不变）。**组变换几何**：`lcPptxGroupTransform(tf,gxf)` 合成
  子坐标→slide EMU 仿射：`fx=gxf.flipH?-1:1, fy=gxf.flipV?-1:1`，`sx=w/chW, sy=h/chH, tx=x−chX·sx,
  ty=y−chY·sy, C=(x+w/2,y+h/2)`；`q = C + R(gxf.rot)·F·(S·p+Tg−C)`（先缩放/平移→绕组中心翻转 F→绕组中心
  顺时针旋转；组矩阵 `G=Rg·F·S`：`sx'=fx·sx, sy'=fy·sy, ga=co·sx', gb=si·sx', gc=−si·sy', gd=co·sy',
  ge=cx+co·fx·(tx−cx)−si·fy·(ty−cy), gf=cy+si·fx·(tx−cx)+co·fy·(ty−cy)`）；祖先复合 `M=A∘G`，嵌套
  `p:grpSp` 递归（内组 off/ext 在外组子坐标空间）。`tf` 维护祖先组净旋转 `rot`（归一化 [0,360)）与净翻转
  `flipH/flipV`（初始 0/false/false）；新组朝向 `O_new=O_tf·R(grot)·D(gflip)`：`sign=(tf.flipH XOR
  tf.flipV)?−1:1`、`rot_new=lcNormRotDeg(tf.rot+sign·gxf.rot)`、`flipH_new=tf.flipH XOR gxf.flipH`、
  `flipV_new=tf.flipV XOR gxf.flipV`。仅当祖先链无旋转无翻转（`tf.pure`）且本组 `rot=0`、`flipH/flipV` 均
  false 时走旧 `dx+x·kx` / `dy+y·ky` 快路径（rot=0 无翻转组 payload 逐字节一致，不能用归一化 rot 判定）；
  任何翻转使 `pure=false` 走矩阵路径。`lcPptxPlaceXfrm(xf,tf)`：有效 `rot=lcNormRotDeg(tf.rot+signTf·xf.rot)`
  （`signTf=(tf.flipH XOR tf.flipV)?−1:1`）、净翻转 `fH=tf.flipH XOR xf.flipH`、`fV=tf.flipV XOR xf.flipV`；
  宽高仍按正轴因子 `w=xf.w·kx/12700, h=xf.h·ky/12700`；中心经矩阵（或 pure 快路径）映射后
  `x=centerX−w/2, y=centerY−h/2`（round2）；返回 `{x,y,w,h,rot,flipH,flipV}`，payload 仅非 0 写 `rot`、仅
  true 写 `flipH/flipV`。组翻转传播到所有子类型：`p:sp` text / fill(solid+gradient) / img（stretch 与 tile）/
  `p:pic` / `p:graphicFrame` table；`p:sp`、`p:pic`、`graphicFrame` 全部改用 `pg` 的 flip/rot。语义验证：
  组 flipH 子中心绕组中心水平镜像；子自身 rot=30 在 flipH 组→有效 rot 330；flipH+flipV parity 偶→子 rot
  保持 30 且两 flip 均 true；flipH+rot90 按 `Rg·Fg` 顺序；嵌套外层 flipH+内层 flipH+内层 rot30→rot 330
  无 flip（`D(H)R(30)D(H)=R(−30)`）；图片自身 flip XOR 组 flip。边界：祖先组非等比缩放+子形状自身旋转的
  剪切按轴因子缩放宽高+角度相加近似；组内文字字号不随组缩放；组 `a:xfrm` 无效（w/h/chW/chH 非正或缺
  chOff/chExt）整组跳过。**block 模型与渲染/编辑**：`pasteShapeListAsNewSlide` 对所有 kind 把 payload 的
  `rot`（可选）与 `flipH/flipV`（可选布尔，true 才写）写入 free block model。统一块变换
  `lcBlockTransform(model)` = `translate(xpx, ypx)` + 可选 `rotate(<rot>deg)` + 可选 `scaleX(-1)` + 可选
  `scaleY(-1)`（顺序 rotate→scaleX→scaleY，CSS 右到左即 `R(rot)·D(flips)`；无 rot 无 flip 时保持旧
  `translate(xpx, ypx)` 一字不变）；`lcBlockTransformSuffix`/`lcApplyBlockTransform` 同步，rot 或 flip 时写
  inline `transform-origin:50% 50%`。**图片翻转单一来源**：img 的 `flipH/flipV` 不再写 inner wrapper/content
  的 `scaleX/scaleY`（stretch/crop 与 tile 路径都去掉，仅 `a:tile@flip` 内部 pattern flip 保留），统一由
  `.edit-block` 外层 transform 施加；所有写 transform 的站点（renderBlock / drag / resize / align / distribute /
  nudge / setBlockGeom / placeModelAtScreen 等）保留 flip；`collectSelectionClipboardPayload` 深拷贝 model 自动
  保留（对象复制粘贴/duplicate/undo-redo/重载/Office HTML 同一事实来源）。`.eb-handle` 反向补偿 `D·R(−rot)`：
  `transform:scaleX(fx) scaleY(fy) rotate(-<rot>deg)`（按需省略；无 flip 保持旧 `rotate(-<rot>deg)` 字符串，
  无 rot 无 flip 清空）；`.eb-rs` 对称无需反向。缩放：非旋转 flip 块按视觉边交换 E/W、N/S（flipH 交换 E/W、
  flipV 交换 N/S，拖视觉边增缩、对边固定；磁吸按实际移动的盒边映射并仍启用）；旋转/翻转块
  `du=cos·dx+sin·dy`、`dv=−sin·dx+cos·dy` 后按 `rw=baseW+fx·hx·du`、`rh=baseH+fy·hy·dv` 改宽高（min
  clamp/lockAspect 同旧），以翻转后的局部对边/对角世界锚点 `aw=c0+R(rot)·D(f)·a0` 不动反算新中心
  `C'=aw−R(rot)·D(f)·a1`；旋转块禁磁吸。拖拽 translate 最外层 1:1；drag scale=`slideLocalScale(slide)`。
  缩放手势 pointermove/pointerup/pointercancel 在 pointerdown 临时挂 window capture 并按 pointerId 过滤。
  `buildOfficeSlideHtml` free-block 分支：有 rot 或 flip 时按未旋转布局尺寸（`offsetWidth*slideLocalScale`）+
  AABB 中心（flip 不改 AABB）输出绝对盒，写
  `transform:[rotate(<deg>deg)] [scaleX(-1)] [scaleY(-1)];transform-origin:50% 50%;`（按需省略），字号系数
  用 `slideLocalScale`；无 rot 无 flip 输出旧 markup 一字不变。**翻转块 inline 编辑态**：`flipH` / `flipV`（含
  `rot`+flip）的自由块进入 `.eb-body` inline 文本编辑（双击或 `beginTextEdit`）时，对编辑中的 `.eb-body` 临时施加
  counter transform（`lcBlockEditCounter(model)`：`flipH`→`scaleX(-1)`、`flipV`→`scaleY(-1)`，均有则
  `scaleX(-1) scaleY(-1)`，后接 `transform-origin:50% 50%`，并加 `data-lc-edit-counter="1"`），与外层
  `.edit-block` 的 `R(rot)·D(f)` 合成后只剩 `R(rot)`，文字/光标/选区方向恢复正常阅读；`renderBlock` 在
  `body === textEditEl` 时维持 counter、否则清理陈旧 counter；所有退出路径（Esc、空白 pointerdown、`selectBlock`
  换块、`setEditableText(false)`、`showSlide`、`endTextEdit` 直接调用等）都汇入 `endTextEdit` 清除该 body 的
  counter style 与标记；`setEditableText` 清理非编辑中 body、`cleanClone` 剥离残留 `data-lc-edit-counter` 及
  transform。counter 只存在于编辑态 DOM style，永不写入 `model.content` / 导出 / `buildOfficeSlideHtml` /
  `collectSelectionClipboardPayload`；`model.rot/flipH/flipV` 与几何不因进入/退出编辑改变；非翻转块（含仅
  `rot`）不写任何 counter style/属性，旧 DOM 字符串一字不变。未做/边界：祖先组非等比缩放+子旋转剪切近似、
  组内文字字号不缩放；旋转块磁吸、旋转块对齐/分布（按 AABB 像素盒）。
- **静态装饰不参与对象级操作**：`.thu-pagenum`（及 `[data-lc-static]`）保留 eid 编号不变，
  但不得被对象级选中/编辑/拖动/框选/全选/循环选择/复制（`selectAuthored` 返回 false 且不改已有
  选择，`beginTextEdit` 不设 contenteditable，pointerdown/dblclick 视同空白，选择/框选候选与
  `collectSelectionClipboardPayload` 均跳过；`eligiblePromote` 亦返回 null，含 start 为静态装饰后代）；
  整页复制仍保留页码。
- **RTF 兜底与优先级**：分类顺序 `html`（含外部整页嗅探）→ `rtf` → `plain-text` → `image`；
  `text/html` 在场时行为不变，`text/rtf` 能解析出非空内容时优先于 `text/plain`。`parseRtfToHtml(rtf)`
  为纯函数（空/非法输入安全返回空、不抛错），支持 `\b \i \ul \strike \fsN \cfN(colortbl)
  \highlightN \plain \pard`、`\par/\line/\tab/\cell/\row`（简单表格降级为制表符/换行）、
  `\uN`（有符号 16bit + `\uc` fallback 吞掉）、`\'hh` 按 `\ansicpgN` 解码（936 GBK / 950 Big5 /
  1252 默认 windows-1252，`TextDecoder` 缺失回退 Latin-1），跳过 `fonttbl/colortbl/stylesheet/
  info/pict/object/header/footer/listtable/...` 与 `{\*\...}` 组，文本一律 `escapeHtml`。
  RTF 只走对象管线 `doPasteObjects`（单个可编辑 html 块，字号按 `slideLocalScale` 适配，单次 undo），
  不进入 `detectExternalSlide`；`pasteClipboard()` 与 `DataTransfer` 两条路径都读 `text/rtf`；
  html 路径产不出对象时也回退 RTF；`document paste` 入口的「有意义剪贴板」guard 必须包含可解析的
  `text/rtf`（纯 `text/rtf` 事件要 `preventDefault` 并粘贴，空/垃圾 RTF 不得吞掉普通 paste 事件）。
- **粘贴选择器键盘焦点**：`#lc-paste-chooser` 打开时聚焦对话框容器（非按钮）；焦点在
  select/input/textarea/contenteditable 内不劫持 Enter/数字（Esc 仍关闭）；焦点在 button 上时
  Enter/Space 走原生 click；仅焦点不在交互控件上时 Enter=首个可用按钮、1-9=对应项；解析中吞
  Enter/数字、失败态仅取消可点。**选择器打开时再粘贴不叠加重开**：`document paste` 事件、
  `pasteClipboard()`、`doPasteParts()` 均直接忽略并保留同一节点/当前选页/解析状态（轻闪 + toast
  「请先处理当前粘贴选择器（Enter / Esc）」）。
- 回归：`?selftest=1` 含 `clip:` 断言（payload 标记往返、Office HTML 无 NaN/属性不被引号破坏、
  外部整页嗅探、贴新页 + 一次撤销、页面内 stored-ZIP PPTX 解析/分类/贴页/整批撤销/坏文件报错、
  对象级复制 HTML 的 font-family 断言、RTF 解析/优先/兜底/undo/空输入、Finder/文件 URL `.pptx` 双通道识别与降级（`text/uri-list` 多行/`#` 注释/非 file/其它扩展名、`public.file-url`、`text/x-moz-url` 首行、percent-decode 中文/空格/非法 `%`、query/hash、`dt.items` 空 MIME + `dt.files` + 真实 File 优先、URI-only sync/async 无页块 + `lastClipPaste` + toast + 无通用空 toast、html 优先、普通 https plain、busy/typing 保护）、`eligiblePromote` 静态装饰）；`tools/clip_probe.json`（整页剪贴板 + 对象级复制）；`tools/cross_theme_clip_probe.json`
  （跨主题/同主题/legacy 整页剪贴板：payload `theme` + `portable` 快照、流式目标 `padding=0`/
  `data-lc-page-fit="1"`/`zoom=''`、固定舞台 `.stage-frame/.stage-canvas` 内落位、标题/notes/自由块
  bgGeom/imgFill/flip/旋转/填充保留、目标 layout/knobs 门控、便携页再复制、`lastClipPaste`
  diagnostic、单步 undo/redo；夹具 `tests/fixtures/clip_cross_theme_fixture.json`，由
  `tests/make_cross_theme_clip_fixture.py` 生成）；
  `tools/pptx_probe.json`（`tests/fixtures/clip_fixture.pptx` deflate 夹具：解析→chooser→
  贴单页→undo→插入全部→undo→坏文件诊断）；`tools/chooser_probe.json`（普通选择器 + PPTX 选择器的
  焦点/Enter/数字/Esc/select 聚焦不粘贴/防叠 + `.thu-pagenum` 点击选择清除与整页保留）；
  `tools/pptx_geom_probe.json`（`tests/fixtures/clip_geom_fixture.pptx`，由 `tests/make_pptx_geom_fixture.py` 生成：
  裁剪/翻转/透明/普通/非法裁剪图 + 文本的解析字段、DOM 计算几何（翻转断言在 block model/外层 `.edit-block` computed transform，内层 img transform none）、未裁剪 markup 不变、undo）；
  `tools/pptx_fill_probe.json`（`tests/fixtures/clip_fill_fixture.pptx`，由 `tests/make_pptx_fill_fixture.py` 生成：
  roundRect/ellipse pic、p:sp blipFill+crop/flip/alphaModFix+roundRect、solidFill ellipse/rect/roundRect clamp、
  tile-only pic / sp → tile img（带 tile，无 solidFill 回退）、旧 img markup 不变、border-radius 百分比与 50%、
  翻转由 block flip + 外层 transform 断言（内层无 scale）、计算样式、画布内、undo）；
  `tools/pptx_tile_probe.json`（`tests/fixtures/clip_tile_fixture.pptx`，由 `tests/make_pptx_tile_fixture.py` 生成：
  sx/sy 缩放与 clamp、tx/ty 偏移（含负值）、algn tl/ctr/br/t/bl、`a:tile@flip` none/x/y/xy 的 pattern cell/图像数/内部镜像 transform（与 block 级 flip 独立）、
  p:pic tile、无文字 p:sp tile、p:sp 有文字仍 text、tile+stretch 走 stretch、tile+srcRect crop+alphaModFix+roundRect、
  非等比 sx/sy、tile 胜过 solidFill、非法属性默认值、pattern id 唯一、DOM 计算样式（display/opacity/transform/clipPath）、
  画布内、单步 undo）；
  `tools/pptx_rot_probe.json`（`tests/fixtures/clip_rot_fixture.pptx`，由 `tests/make_pptx_rot_fixture.py` 生成：
  rot 正/负/超 360°/0/非法/小数 120.5°、text/fill/img/tile/table payload 透传、grpSp 30° 全页组子 pic 继承 rot=30 并绕组中心重算位置、model rot 与几何、
  inline/computed transform 与 transform-origin、无 rot 块旧 transform、`.eb-handle` 反旋转、8 个 `.eb-rs`、
  Office HTML 的 `transform:rotate` 盒与布局宽、旋转拖拽 slideLocalScale 位移、旋转缩放局部轴投影 + 锚点不动、
  setBlockGeom 保 rot、undo/redo、画布内、撤销贴页）；
  `tools/pptx_grp_probe.json`（`tests/fixtures/clip_grp_fixture.pptx`，由 `tests/make_pptx_grp_fixture.py` 生成：
  90° 组 text/fill/img、0.5× 缩放+270° 组 fill/tile、嵌套两级组 30°+60°（子自带 45°）、非等比轴缩放+子自带旋转、
  rot=0 无翻转组 text/table 对照（旧公式逐字节）、组 flipH 传播 text/fill/img/table（中心镜像 + flip 字段）、
  flipH+子 rot30→330、flipH+flipV→rot 保持+双 flip、flipH+rot90 顺序、嵌套双 flipH+rot30→rot330 无 flip、
  flip+非等比缩放、图片自身 flip XOR 组 flip、非法 chExt 跳过、组外对照的解析坐标/rot/flip/宽高；
  paste 后 model rot/flip 与 x/y/w/h、外层 inline/computed transform（translate+rotate+scaleX/scaleY 顺序）、
  内层无 scale、handle `D·R(-rot)` 补偿、Office HTML 12 个 rotate 盒与 flip-only scale 盒（transform-origin:50% 50%）、
  rot90+flipH 读块拖动保持 flip 与 1:1 位移、画布内、撤销贴页）；
  `tools/pptx_grad_geom_probe.json`（`tests/fixtures/clip_grad_geom_fixture.pptx`，由 `tests/make_pptx_grad_geom_fixture.py` 生成：
  16 预设 clip-path、flowChartDecision/Terminator、hexagon pic、gradFill 倒序色标/角度 90°·270°·0°/schemeClr/单色标/
  透明色标跳过/径向 circle 保留全部色标、渐变底文本/纯色底文本/普通文本、solidFill 优先、rect 对照、渐变+roundRect/triangle、
  计算 clipPath/backgroundImage/borderRadius、画布内、undo）；
  `tools/pptx_solid_alpha_probe.json`（`tests/fixtures/clip_solid_alpha_fixture.pptx`，由 `tests/make_pptx_solid_alpha_fixture.py` 生成：
  srgb/scheme/sys/prst solidFill alpha、100000/无 alpha/非法/缺失 val/越界 clamp/4999 跳过/99999·12345 舍入、坏 blipFill 回退、
  solidFill 胜 gradFill、文字底/字色、表格底色/lnB 边框/字色、opaque 对照、bgPr/bgRef 页背景；parse/paste 22 blocks/
  DOM computed/Office HTML/undo；selftest 同步覆盖重渲染幂等、对象复制 payload/外部 HTML、重贴与 undo）；
  `tools/pptx_cust_geom_probe.json`（`tests/fixtures/clip_cust_geom_fixture.pptx`，由 `tests/make_pptx_cust_geom_fixture.py` 生成：
  slide1 直线多边形/cubic/quad/arcTo/pic/文字 imgFill/rot30/组内 custom/custom 胜 prst/空 path 忽略；slide2 5 个 fallback
  （多 path、多 moveTo、guide ref、缺 path w/h）→ 矩形 border-radius:2px 不回退 ellipse，加 roundRect/ellipse pic/triangle/rect
  回归；parse 几何、paste content、DOM computed polygon（fill/pic/文字 `.eb-fillbg`/rot/组）、Office HTML 无 NaN/undo；
  selftest 同步覆盖 moveTo/cubic/quad/arcTo/去重/400 点边界、fallback、对象复制 payload+回贴+undo、整页重贴、重渲染幂等）；
  `tools/pptx_text_bg_geom_probe.json`（`tests/fixtures/clip_text_bg_geom_fixture.pptx`，由 `tests/make_pptx_text_bg_geom_fixture.py` 生成：17 个 `p:sp` 文本形状——preset/custom 几何 + solidFill/gradFill 半透明背景、rect/no-fill/非法 custom/缺 geom/坏 blip 回退对照、rot30/flipH/组缩放、blipFill 优先；parse 17 shapes、paste 17 blocks 的 model/content、DOM `.eb-bgshape` computed clip/border-radius 与未裁剪 `.eb-body`、Office HTML 背景层裁剪且文字不裁/无 NaN、整页 payload 复制→重贴→单步 undo；旧无 geom/rect/no-fill DOM 不变）；
  `tools/rtf_probe.json`（合成 `ClipboardEvent` + `DataTransfer` text/rtf、mock `navigator.clipboard.read`
  text/rtf、RTF 优先/HTML 优先/纯文本回退/undo/空 rtf toast/eligiblePromote）；CDP 探针
  `tools/cdp_probe.mjs` 在 `CDP_CLIP=1` 下可授予剪贴板权限做真实 `navigator.clipboard` 读写验证。
