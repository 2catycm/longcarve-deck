# 引文：每条断言都要能点开看到 PDF 原文那一块

裸引文（`[UltraX §2]` 就完了）对听众等于没有引：他既不能当场核对，也不知道你是
转述还是原话。本框架的最佳实践是**引文可点开**——点一下弹出证据卡，里面是那句
话在 PDF 上的原始截图，构建期裁好内嵌，离线也看得到。**裸鼠标直接点引文就开**，
不需要先拿激光笔 `L`；讲者窗口与观众窗口看到同一张。

`talks/0818-progedit` 是活的参照：250 条引文，232 条带 PDF 证据（93%），0 条坏引文。

## 30 秒上手（推荐写法：登记一次，正文写键）

1. `deck.toml` 指定 PDF 库（PDF 就在 `<deck>/assets/` 里时可省略）：

   ```toml
   [cite]
   pdf_dir = "../../bibliographies/papers/pdfs"
   ```

2. `<deck>/cites.toml` 一个 `[键]` 登记一条来源，**`q` 给一句原文**（构建期自动搜页码、自动裁 clip，
   不用手算百分比）或 **`page` 给页码**（整页截图）：

   ```toml
   [lora-41]
   pdf = "hu2022lora.pdf"
   q = "During training, W0 is frozen and does not receive gradient updates"

   [lora-72]
   pdf = "hu2022lora.pdf"
   page = 11
   ```

3. 正文里写键，**显示文字仍是你自己的 `[来源, 定位]`**：

   ```html
   <span class="cite" data-cite-key="lora-41">[LoRA §4.1]</span>
   ```

构建 `python3 build.py --deck <场次>` 时会打印 `cites: resolved N cite(s)`，把键展开成
`data-cite-src="hu2022lora.pdf#page=4&clip=…"`，把该页渲染成截图以 data URI 内嵌进
`index.html`（缓存在 `<deck>/assets/cite-cache/`）。同一来源在多页复用只写一次。

## 四种写法（按负担从低到高）

| 写法 | 作者侧负担 | 适用 |
|---|---|---|
| **`data-cite-key="键"`** + `cites.toml` | 最低：登记一次，重复引用只写键 | **首选**。同一来源在多页出现、来源常改页码 |
| **`data-cite-pdf` + `data-cite-q`**（就地原句，可加 `data-cite-page` 提示页） | 低：不碰 TOML，贴一句原文即可 | 一次性引用、单页临时补证据 |
| 纯 `<span class="cite">[标签]</span>` 自动绑定 | 最低：只要 `cites.toml` 某条写了 `label = "[标签]"` | 已有大量裸引文想批量长出证据 |
| `data-cite-src="x.pdf#page=N&clip=l,t,w,h"` / `data-cite-img="assets/shots/x.png"` | 高：手写页码与百分比（或现成截图） | 需要精确框住某块表格 / 图；`cite_find.py` 可直接产出 |

```html
<!-- 就地原句：构建期自动找页码、算 clip -->
<span class="cite" data-cite-pdf="hu2022lora.pdf"
      data-cite-q="During training, W0 is frozen">[LoRA §4.1]</span>

<!-- 手工 spec：clip = 左,上,宽,高，单位是页面百分比（不是 px），可省略 = 整页 -->
<span class="cite" data-cite-src="zhaoUltraX2026.pdf#page=9&clip=5,62,90,24">[UltraX §3.2]</span>

<!-- 已经有现成截图（自己框的表格、网页截屏） -->
<span class="cite" data-cite-img="assets/shots/table2.png">[UltraX 表 2]</span>
```

`cites.toml` 条目支持字段：`pdf`（或 `img="assets/x.png"` 用现成截图）、`q` 或 `page` 二选一（都没有会报错）；
`q` 配 `page` 时 `page` 是搜索提示页；可选 `label` 用于自动绑定、可选 `clip` 覆盖自动裁切。

## 原句定位有多宽容

`cite_find.py` 的搜索做了归一化，适合直接从论文里复制一句：

- 大小写、弯引号 / 破折号、连字符、ligature（ﬁ/ﬂ）、多余空白都忽略；
- 标点差异、**行末连字符断词**（`decom-` / `position`）也能按“紧凑文本”命中；
- 双栏跨行、半句引用都行；给 `data-cite-page` / `cites.toml` 的 `page` 会优先在该页找；
- 找不到时：构建打 `WARNING: cite: …` 并保留你的原文（不失败），`--verify` 报坏引文。
  这时把 `q` 换短一点（只贴中间一小段确定连续的词）或改用 `page` 即可。

PDF 的查找顺序：`<deck>/assets/`，然后 `deck.toml` 的 `[cite] pdf_dir`。缓存目录
`<deck>/assets/cite-cache/` 按 spec 哈希缓存截图；换了 `q` 自然会生成新图。

## 论文原图也走构建期裁切（别手截图）

```html
<img data-paper-src="hu2022lora.pdf#page=3&clip=5,30,90,40" alt="Fig. 3 示意">
```

`data-paper-src` 的 PDF 查找、渲染缓存与 `data-cite-src` 相同；`clip` 是页百分比、可省略（整页）。
构建后 `src` 被写成 data URI，运行时的图片卡 / 放大镜照常可用。**注意：`data-cite-src` 是给可点引文
弹证据卡用的属性，不是 `<img>` 的 src。**

## 交稿前体检

```bash
python3 tools/cite_find.py --verify ../../talks/<场次>
python3 tools/cite_find.py --verify ../../talks/<场次> --strict   # 连裸引文也拦
```

体检能认出四种引文写法（`data-cite-src` / `data-cite-img` / `data-cite-key` / `data-cite-q` /
`label` 自动绑定），报告：

- 引文 N 条，其中带 PDF 证据 E 条(P%)、坏引文 B 条；
- 裸引文按文件排序（该补的清单）；
- PDF 缺失、键不在 `cites.toml`、原句搜不到、页码越界（`pdfinfo` 对页数）。

坏引文非 0 时退出码 1，可挂进上台前检查；`--strict` 时裸引文也算失败。
注意：`thu-ppt` 复刻稿的来源行 `div.cite.thu-src` 自身也算“引文容器”，没挂证据的“本研究”来源行
会被列为裸引文，这是预期行为。

## 手动工具（进阶，仍然可用）

需要看候选位置 / 预览裁图时：

```bash
python3 tools/cite_find.py \
    --pdf-dir ../../bibliographies/papers/pdfs \
    --pdf zhaoUltraXRefiningPreTraining2026.pdf \
    "a function-calling refinement framework for large-scale pre-training data" \
    --label "[UltraX Abstract]" --render /tmp/check.jpg
```

它用 `pdftotext -bbox-layout` 拿词级坐标，定位到页与行，算出百分比 clip，直接打出
`<span class="cite" data-cite-src="…">`。默认横向裁**整幅版心**（读起来有上下文）；
`--tight` 才裁到词的外接框。同一句话在多页出现时会列出多个候选——原文重复很常见；
优先用 `data-cite-page` / `page` 指定页。

## 运行时行为（作者不用写任何 JS）

- 带证据的引文自动加细虚线下划线（`.cite-evid`；thu-ppt 复刻主题隐藏 `¶` 角标，不改变原稿行宽行高）；
- **裸鼠标直接点**引文 → 弹 `#deck-cite-pop` 原文佐证卡；不会触发聚焦或翻页；
- 卡内滚轮 / `Alt`+滚轮缩放、拖拽平移、双击复位、`Esc` / 点空白关闭；
- 证据卡通过 `cite` 广播同步到观众窗口。

## 规矩

- **一手来源优先**。PDF 走 `longcarve/library` 落到 `bibliographies/`，不要从网页转述里引数字。
- **二手来源必须标 `; verify`**：`[某综述转引 Foo 2023; verify]`。没核对过的数字在讲台上被问到就是事故。
- 自绘示意图的图注写「示意(自绘)」，它旁边的 `.cite` 指的是**数据来源**，不是图本身。
- 允许留少量裸引文（顺带一提的相关工作、自己的旧工作），但**页面上的核心论点不许裸引**。
