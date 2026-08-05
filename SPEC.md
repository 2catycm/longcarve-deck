# Deck Slide Contract (READ FIRST — all content agents obey this)

We are building ONE academic talk on **RePro** (Yu & Xiong, 2025, CMU LTI, arXiv:2510.10681v1).
Each content agent writes an HTML **fragment** file `deck/sections/NN-name.html` containing a
sequence of `<section class="slide">` blocks. A build step concatenates them into `deck/index.html`.
Do NOT write `<html>`, `<head>`, `<body>`, `<style>`, or `<script>` — only slide fragments.

## Slide markup convention
```html
<section class="slide" data-title="Short Title">
  <h2>Slide headline (the ONE message)</h2>
  <div class="cols">           <!-- optional 2-col layout -->
    <div class="col">...</div>
    <div class="col"><figure><img src="assets/24462f34_fig2.png" alt=""><figcaption>Fig. 2 …</figcaption></figure></div>
  </div>
  <ul><li>point <span class="cite">[RePro §3.2, Eq. 5]</span></li></ul>
  <p class="takeaway">👉 one-line takeaway</p>
</section>
```

## HARD RULE: every single slide MUST carry at least one in-text citation
Use `<span class="cite">[source, locator]</span>`. Locator = paper section/equation/table/figure/page,
OR the interpretation doc. Prefer PRIMARY source (the PDF). Format examples:
- `[RePro Abstract]`, `[RePro §3.1, Eq. 2]`, `[RePro Table 2]`, `[RePro Fig. 1b]`, `[RePro §5.4]`
- If a claim comes only from the secondary 墨韵知音 interpretation, mark `[墨韵解读; verify]`.

## Available CSS classes (provided by runtime/theme.css — just use them)
`.slide .cols .col .cite .takeaway .kpi .kpi-num .badge .eq .two .note .q` (`.q` = a research-question callout box).

## Available figures in deck/assets/ (mapping confirmed from PDF)
- `24462f34_fig1.png` = Figure 1: (a) downstream perf vs data pool; (b) key-point support/omit/contradict recall
- `24462f34_fig2.png` = Figure 2: RePro overview (Rephraser Training + Web Recycling pipeline)
- `24462f34_fig3.png` = Figure 3: performance vs unique token budget (2-3× efficiency)
- `24462f34_fig4.png` = Figure 4: RL validation curves w/ vs w/o faithfulness rewards
- `24462f34_fig5.png` = Figure 5: fastText vs data-influence reward (reward hacking)
- `24462f34_fig6.png` = Figure 6: reward-related feature distributions (DataMan/BERTScore/structure/length)
- `24462f34_fig7/8/9.png`, `img_0/1.png` = extra figures/appendix; inspect before using
Paper PDF: `paper/Yu和Xiong - 2025 - RePro ....pdf`
Secondary interpretation: `二手整理/墨韵知音解读/映照解读 _ REPRO_ ....html` (Chinese deep read; NOT fully trusted — locate in PDF)

## Tone
Academic group-meeting talk. Logic = Problem → Method → Results → Conclusion (Aristotle: Logos-first).
Each slide = ONE message. Concise, no fluff. Chinese is fine (audience is a Chinese lab group).
