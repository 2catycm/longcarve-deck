# 页型模板

复制片段改内容即可。每个片段都遵守总纲:标题写结论、`.takeaway` 收口、引文跟在断言后面。
引文优先写 `data-cite-key` 并在 `<deck>/cites.toml` 登记一次（`pdf` + `page` 或 `q="原句"`），
构建期自动变成可点原文证据；论文原图用 `<img data-paper-src="paper.pdf#page=3&clip=5,30,90,40">`，
不要手截。见 `CITATION.md`。

## Q 页 —— 提问 → 候选答案被否 → 真正答案

问题章的主力页型。它把"为什么必须这样做"讲成一次辩论,而不是一串结论。

```html
<section class="slide" id="q-why-edit" data-title="Q · 为什么过滤不够">
  <h2>Q:已经有过滤了,为什么还必须"编辑"?</h2>
  <div class="q fragment"><strong>候选答案:</strong>"把过滤规则调细一点不就行了?"</div>
  <ul>
    <li class="fragment">❌ 被否:过滤本质是<em>二元决策</em>——整篇留或整篇丢
      <span class="cite" data-cite-key="paper-2">[§2]</span></li>
    <li class="fragment">❌ 被否:规则再细也覆盖不了 instance-level 的差异
      <span class="cite" data-cite-key="paper-1">[§1]</span></li>
  </ul>
  <div class="kpi fragment">
    <span class="kpi-num">✂️</span>
    <span><strong>真正答案:</strong>局部噪声只有<em>文档内的精细编辑</em>才救得回来</span>
  </div>
  <p class="takeaway">👉 过滤回答"这篇要不要",编辑回答"这篇里每一行怎么改"。</p>
  <aside class="notes">节奏:先抛直觉答案,用原文两条否掉,再给定位。</aside>
</section>
```

## 图页 —— 一张图占满一页

从正文页拆出来的图独立成页。图给到 50vh 以上,图注就是这页的 takeaway。

```html
<section class="slide" id="fig-tokens" data-title="图 · 输出 token 量对比">
  <h2>同一处修改,两种输出:端到端重写 vs 编辑程序</h2>
  <div style="text-align:center">
    <img src="assets/e2e-vs-program.png" alt="输出 token 量对比(示意)"
         style="max-height:56vh;max-width:88%;border-radius:10px;border:1px solid var(--line)">
  </div>
  <p class="takeaway">👉 示意(自绘):输出量随<em>改动量</em>而非文档长度增长
    <span class="cite" data-cite-key="paper-1">[§1, A.2]</span></p>
</section>
```

## 演示页 —— 方法自己动一遍

优先于静态图。`data-demo` 挂 `runtime/demo.js` 的状态机,讲者与观众端同步。

```html
<section class="slide" id="demo-exec" data-title="演示 · 程序执行" data-demo="program-exec">
  <h2>编辑程序是怎么落到原文上的</h2>
  <div class="demo-stage" data-demo-steps="3">…</div>
  <p class="takeaway">👉 每一步都只动被点到的那一行,幻觉没有入口。</p>
</section>
```

## 对照页 —— before / after

```html
<section class="slide" id="cmp" data-title="对照 · 改前改后" data-knobs="cols:1-2=2">
  <h2>同一段文本,过滤丢掉 vs 编辑救回</h2>
  <div class="cols">
    <div class="col"><h3>过滤</h3><pre class="bad">整篇丢弃</pre></div>
    <div class="col"><h3>编辑</h3><pre class="good">删 2 行,留 38 行</pre></div>
  </div>
  <p class="takeaway">👉 差别不在判得准不准,在能不能只动坏的那部分。</p>
</section>
```

## 章节扉页

```html
<section class="slide section-title" id="ch-method" data-title="章 · 方法">
  <h2>方法:把"改写"变成"生成一段程序"</h2>
  <p class="lede">三件事:函数空间怎么定、程序怎么生成、执行器怎么保真。</p>
</section>
```

## 反面清单(出现即改)

- 标题是话题不是结论;
- 一页塞两个论点、要点超过 6 条;
- 靠调 `max-height` / `scale` 硬塞进一页;
- 自绘图没标「示意(自绘)」;
- 断言没有 `.cite`,或二手来源没标 `; verify`;
- 用静态图讲一个本可以演示的机制。
