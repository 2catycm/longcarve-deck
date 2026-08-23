# 引文:每条断言都要能点开看到 PDF 原文那一块

裸引文(`[UltraX §2]` 就完了)对听众等于没有引:他既不能当场核对,也不知道你是
转述还是原话。本框架的最佳实践是**引文可点开**——点一下弹出证据卡,里面是那句
话在 PDF 上的原始截图,构建期裁好内嵌,离线也看得到。

`talks/0818-progedit` 是活的参照:250 条引文,232 条带 PDF 证据(93%),0 条坏引文。

## 契约:两种证据源

写在任何元素上,通常是 `<span class="cite">`:

```html
<!-- 整页 -->
<span class="cite" data-cite-src="zhaoUltraX2026.pdf#page=9">[UltraX §3.2]</span>

<!-- 页面上的一块区域, clip = 左,上,宽,高, 单位是**页面百分比**(不是 px) -->
<span class="cite" data-cite-src="zhaoUltraX2026.pdf#page=9&clip=5,62,90,24">[UltraX §3.2]</span>

<!-- 已经有现成截图(自己框的表格、网页截屏) -->
<span class="cite" data-cite-img="assets/shots/table2.png">[UltraX 表 2]</span>
```

PDF 的查找顺序:`<deck>/assets/`,然后 `deck.toml` 里的

```toml
[cite]
pdf_dir = "../../bibliographies/papers/pdfs"
```

构建期用 `pdftoppm` 渲染 + PIL 裁剪,缓存在 `<deck>/assets/cite-cache/`,以 data URI
内嵌。**找不到 PDF 只是 WARNING,不会让构建失败**——所以别靠"构建通过"证明引文是好的,
要靠下面的体检。

## 别手工数百分比:用 cite_find.py

```bash
# 给一句原文, 拿到可粘贴的 span(顺便渲染一张预览自己看一眼裁得对不对)
python3 tools/cite_find.py \
    --pdf-dir ../../bibliographies/papers/pdfs \
    --pdf zhaoUltraXRefiningPreTraining2026.pdf \
    "a function-calling refinement framework for large-scale pre-training data" \
    --label "[UltraX Abstract]" --render /tmp/check.jpg
```

它用 `pdftotext -bbox-layout` 拿词级坐标,定位到页与行,算出百分比 clip,直接打出
`<span class="cite" data-cite-src="…">`。默认横向裁**整幅版心**(读起来有上下文);
`--tight` 才裁到词的外接框。同一句话在多页出现时会列出多个候选——原文重复很常见,
自己挑对的那一页,别默认第一个。

找不到时的常见原因:连字符断行、ligature(fi/fl)、双栏跨栏。**只给中间一小段确定
连续的词**就能捞到。

## 交稿前体检

```bash
python3 tools/cite_find.py --verify ../../talks/<场次>
```

报三件事:裸引文按文件排序(该补的清单)、PDF 缺失(构建期会静默跳过的那些)、
页码越界(`pdfinfo` 对页数)。坏引文非 0 时退出码 1,可以挂进上台前的检查。

## 规矩

- **一手来源优先**。PDF 走 `longcarve/library` 落到 `bibliographies/`,不要从网页
  转述里引数字。
- **二手来源必须标 `; verify`**:`[某综述转引 Foo 2023; verify]`。没核对过的数字
  在讲台上被问到就是事故。
- 自绘示意图的图注写「示意(自绘)」,它旁边的 `.cite` 指的是**数据来源**,不是图本身。
- 允许留少量裸引文(顺带一提的相关工作、自己的旧工作),但**页面上的核心论点不许裸引**。
