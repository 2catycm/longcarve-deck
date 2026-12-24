// 登壇 Dengtan (LongCarve Deck) runtime — vanilla ES module, zero deps, file:// safe.
// Paginates <section class="slide">, keyboard nav, progress bar,
// slide counter, deep-link via location.hash.

const slides = Array.from(document.querySelectorAll('section.slide'));

// ---- 惰性指点门闸 inert-pointer gate ---------------------------------------
// Registered FIRST (capture listeners on the same node fire in registration
// order), so while an INERT pointing tool is up — 指月 'i' / 放大镜 'z' — a
// pointer event inside a slide dies here: before the deck's own handlers, and
// before any demo's button/slider listener. That is what makes 指月 a pen you
// can sweep across a live demo with zero risk. The chrome ([data-editor-chrome]:
// presenter console, palette, toolbars) is exempt — you still need to drive the
// console while pointing. The LASER is deliberately NOT gated here: it is the
// working pen and its clicks are supposed to do things.
['pointerdown', 'mousedown', 'click', 'dblclick'].forEach((t) => {
  document.addEventListener(t, (e) => {
    if (document.body.dataset.edit === '1') return;
    if (!(inertOn || magOn || drawOn)) return;
    if (e.target.closest && e.target.closest('[data-editor-chrome]')) return;
    if (drawOn) return;                 // the drawing tools own the pointer themselves
    e.preventDefault(); e.stopPropagation();
  }, true);
});

// ---- deck identity ----------------------------------------------------------
// DECK_ID is the storage namespace (localStorage / BroadcastChannel / audience
// window name), written by build.py from deck.toml's deck.id. It must stay
// stable when the title slide is reworded, otherwise every persisted edit and
// annotation is orphaned. DECK_TITLE is display-only (tab title, help header).
// Declared HERE, at the top: the sync keys below are evaluated at module load.
const DECK_ID = (() => {
  const attr = (document.documentElement.dataset.deckId || '').trim();
  if (attr) return attr;
  const h1 = document.querySelector('.slide.title h1');
  return (h1 ? h1.textContent : 'deck').trim().replace(/\s+/g, '-').slice(0, 80);
})();
const DECK_TITLE = (() => {
  const h1 = document.querySelector('.slide.title h1');
  return (h1 ? h1.textContent : DECK_ID).trim().replace(/\s+/g, ' ').slice(0, 120);
})();

let idx = 0;

// ===========================================================================
// SLIDE TRANSITIONS — reveal.js/Slidev-style, direction-aware (see x-transitions.css)
// ---------------------------------------------------------------------------
// Modes: 'fade' (default — theme.css's cross-fade, untouched), 'slide'
// (horizontal, fwd = new enters from right / old exits left; bwd = reverse),
// 'zoom' (fwd = zoom-in, bwd = zoom-out), 'none' (instant). GLOBAL default is
// read from the FIRST slide's data-transition (else 'fade'); any slide may
// OVERRIDE via its own data-transition="…". The effective mode is the INCOMING
// slide's, applied to <html data-transition-mode>; direction to <html data-nav>.
// 'X' cycles the global default live (present mode). Transitions fire only on a
// SLIDE change (fragment/code steps never trigger one — they don't call render).
const TRANSITIONS = ['fade', 'slide', 'zoom', 'none'];
const TRANSITION_MS = 460;                 // must cover the longest x-transitions.css duration
let deckTransition = (() => {
  const t = slides[0] && slides[0].dataset.transition;
  return TRANSITIONS.includes(t) ? t : 'fade';
})();
let prevActiveIdx = null;                  // last rendered active slide (null = first render)
let pendingDir = null;                     // 'forward' | 'backward' set by go(); else derived
let settleTimer = null;
function prefersReducedMotion() {
  try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (_) { return false; }
}
function effectiveTransition(slide) {
  const t = slide && slide.dataset.transition;
  return TRANSITIONS.includes(t) ? t : deckTransition;
}
// Swap .active from the outgoing to the incoming slide, driving the chosen
// transition. Directional modes (slide/zoom) PARK the incoming off-screen
// (.deck-entering, no transition), force a reflow so that start pos registers,
// then animate it IN while the outgoing animates OUT (.deck-leaving) — this
// two-class dance is what lets enter/leave use OPPOSITE directions with a single
// shared stylesheet. 'fade'/'none' just toggle .active (theme.css / instant).
function applyTransitionSwap() {
  const root = document.documentElement;
  let mode = effectiveTransition(slides[idx]);
  if (prefersReducedMotion() && mode !== 'none') mode = 'fade';   // reduced-motion => quick fade
  root.dataset.transitionMode = mode;
  let dir = pendingDir;
  if (!dir && prevActiveIdx != null) dir = (idx >= prevActiveIdx) ? 'forward' : 'backward';
  root.dataset.nav = (dir === 'backward') ? 'bwd' : 'fwd';
  pendingDir = null;

  const incoming = slides[idx];
  const outgoing = (prevActiveIdx != null && prevActiveIdx !== idx) ? slides[prevActiveIdx] : null;
  const directional = (mode === 'slide' || mode === 'zoom') && !!outgoing;

  // clear any stale swap classes (e.g. a swap that was interrupted by a fast nav)
  slides.forEach((s) => { if (s !== outgoing) s.classList.remove('deck-leaving', 'deck-entering'); });

  if (directional) {
    incoming.classList.remove('active');
    incoming.classList.add('deck-entering');       // park at off-screen start, transition:none
    void incoming.offsetWidth;                      // reflow: lock the start position
    incoming.classList.remove('deck-entering');
    incoming.classList.add('active');               // now animate IN to identity
    outgoing.classList.remove('active');
    outgoing.classList.add('deck-leaving');         // still at identity => animates OUT cleanly
    clearTimeout(settleTimer);
    settleTimer = setTimeout(() => {
      outgoing.classList.remove('deck-leaving');
      if (slides[idx] === incoming) autofit(incoming);   // re-fit at settled scale (zoom-safe)
    }, TRANSITION_MS);
  } else {
    if (outgoing) outgoing.classList.remove('active', 'deck-leaving');
    slides.forEach((s, i) => { if (i !== idx) s.classList.remove('active'); });
    incoming.classList.add('active');
  }
  prevActiveIdx = idx;
}
// expose for headless verification / tooling
window.__deckSetTransition = (m) => { if (TRANSITIONS.includes(m)) { deckTransition = m; render(); } };
window.__deckGetTransition = () => deckTransition;
// 'X' key: advance the global default and flash a tiny toast. render() re-applies
// the mode to <html> (same slide => no animation, just the dataset flips).
let transToastEl = null, transToastTimer = null;
function cycleTransition() {
  deckTransition = TRANSITIONS[(TRANSITIONS.indexOf(deckTransition) + 1) % TRANSITIONS.length];
  render();
  showTransitionToast(deckTransition);
}
function showTransitionToast(mode) {
  if (!transToastEl) {
    transToastEl = document.createElement('div');
    transToastEl.id = 'deck-transition-toast';
    transToastEl.setAttribute('data-editor-chrome', 'skip');   // present-only aid
    document.body.appendChild(transToastEl);
  }
  transToastEl.innerHTML = `切换动画 · <b>${mode}</b>`;
  transToastEl.classList.add('show');
  clearTimeout(transToastTimer);
  transToastTimer = setTimeout(() => transToastEl.classList.remove('show'), 1100);
}

// --- chrome ---
const progress = document.createElement('div');
progress.id = 'deck-progress';
const counter = document.createElement('div');
counter.id = 'deck-counter';
document.body.append(progress, counter);

function clamp(n) { return Math.max(0, Math.min(slides.length - 1, n)); }

function render() {
  closeCitePop();                  // a slide change dismisses any open evidence card
  applyTransitionSwap();           // swap .active + drive the chosen slide transition
  const total = slides.length;
  counter.innerHTML = `<b>${idx + 1}</b> / ${total}`;
  progress.style.width = total > 1 ? `${(idx / (total - 1)) * 100}%` : '100%';
  const h = `#${idx + 1}`;
  if (location.hash !== h) history.replaceState(null, '', h);
  document.title = (slides[idx]?.dataset.title
    ? slides[idx].dataset.title + ' — ' : '') + DECK_TITLE;
  enhance(slides[idx]);            // math/code must render BEFORE autofit measures
  applyFrags(slides[idx], fragStep);   // reveal-state BEFORE autofit (frags occupy layout regardless)
  autofit(slides[idx]);
  renderStrokes();                 // show THIS slide's annotations (per-slide store)
  syncOut();                       // drive the audience window (guarded vs. remote)
  if (presenterOpen) renderPresenter();   // keep the console previews/notes live
  if (magOn) magRefresh();                // the lens holds a clone: re-clone on nav
}

// --- shrink-to-fit: dense slides scale down so nothing overflows/overlaps ---
// .slide is a flex-CENTER column with overflow:hidden, so tall content clips at
// BOTH ends. We compute a single zoom ratio from the union box of all descendants
// (content can overflow a nested .cols box, so we must walk descendants, not just
// direct children). Deterministic + synchronous (getBoundingClientRect forces layout).
function contentBox(slide) {
  let minTop = Infinity, maxBot = -Infinity;
  slide.querySelectorAll('*').forEach(el => {
    if (/^deck-/.test(el.id || '')) return;
    const r = el.getBoundingClientRect();
    if (r.height === 0 || r.width === 0) return;
    if (r.top < minTop) minTop = r.top;
    if (r.bottom > maxBot) maxBot = r.bottom;
  });
  return { minTop, maxBot };
}
function autofit(slide) {
  if (!slide || slide.style.display === 'none') return;
  slide.style.zoom = '';                              // measure at natural scale
  const cs = getComputedStyle(slide);
  const avail = slide.clientHeight - (parseFloat(cs.paddingTop) || 0) - (parseFloat(cs.paddingBottom) || 0);
  const { minTop, maxBot } = contentBox(slide);
  if (!isFinite(minTop)) return;
  const need = maxBot - minTop;
  if (need > avail + 1) {
    // 0.95 safety factor so scaled content clears the edges (avoids ~1-line clipping)
    slide.style.zoom = Math.max(0.5, (avail / need) * 0.95).toFixed(3);
  }
}
window.addEventListener('resize', () => autofit(slides[idx]));
window.addEventListener('load', () => autofit(slides[idx]));
if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { reRenderMermaid(); autofit(slides[idx]); });
// re-fit when any image in the deck finishes loading (async images change height)
document.querySelectorAll('section.slide img').forEach(img => {
  if (!img.complete) img.addEventListener('load', () => { if (img.closest('section.slide') === slides[idx]) autofit(slides[idx]); });
});

// ===========================================================================
// MATH (KaTeX) + CODE (highlight.js) enhancement pass
// ---------------------------------------------------------------------------
// Vendored globals `katex` / `hljs` are defined by classic <script>s that run
// before this ES module. We render math INTO the DOM (HTML+CSS) so the layout
// is final BEFORE autofit measures heights — enhanceAll() runs at boot ahead of
// the first render(), and render() re-enhances the active slide (cheap: every
// processed node is marked done) so autofit always sees the real height. The
// exported standalone .html keeps the pre-rendered KaTeX DOM + inlined CSS/fonts,
// so it renders offline even though enhance() also re-runs there harmlessly.
//
// Delimiters: $$…$$ / \[…\] = display, $…$ / \(…\) = inline. Legacy unicode
// equations (.eq / .m WITHOUT any $ or \(,\[ ) are left untouched.
const MATH_RE = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\$([^$\n]+?)\$|\\\(([\s\S]+?)\\\)/g;
function hasMathDelim(s) { return s.indexOf('$') >= 0 || s.indexOf('\\(') >= 0 || s.indexOf('\\[') >= 0; }
function renderTexTextNode(node) {
  const text = node.nodeValue;
  MATH_RE.lastIndex = 0;
  let m, last = 0, any = false;
  const frag = document.createDocumentFragment();
  while ((m = MATH_RE.exec(text))) {
    const disp = m[1] != null || m[2] != null;
    const tex = m[1] ?? m[2] ?? m[3] ?? m[4];
    if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)));
    const span = document.createElement('span');
    try {
      window.katex.render(tex, span, { throwOnError: false, displayMode: disp });
      any = true;
    } catch (_) { span.textContent = m[0]; }
    frag.appendChild(span);
    last = MATH_RE.lastIndex;
  }
  if (!any) return;
  if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
  const parent = node.parentNode;
  parent.replaceChild(frag, node);
  if (parent.setAttribute) parent.setAttribute('data-tex-done', '');
}
function renderMathIn(root) {
  if (!window.katex || !root || !root.querySelectorAll) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(n) {
      if (!n.nodeValue || !hasMathDelim(n.nodeValue)) return NodeFilter.FILTER_REJECT;
      const p = n.parentNode;
      if (!p) return NodeFilter.FILTER_REJECT;
      const tag = p.nodeName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'TEXTAREA') return NodeFilter.FILTER_REJECT;
      if (p.closest && p.closest('.katex')) return NodeFilter.FILTER_REJECT;
      if (p.hasAttribute && p.hasAttribute('data-tex-done')) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    }
  });
  const targets = [];
  let n; while ((n = walker.nextNode())) targets.push(n);
  targets.forEach(renderTexTextNode);
}
function highlightIn(root) {
  if (!window.hljs || !root || !root.querySelectorAll) return;
  root.querySelectorAll('pre code:not([data-hl-done])').forEach((el) => {
    // mermaid diagrams are handled by renderMermaidIn (which runs first and
    // removes them); belt-and-braces skip so hljs never tokenizes diagram source.
    if (el.classList.contains('language-mermaid')) return;
    try { window.hljs.highlightElement(el); } catch (_) {}
    el.setAttribute('data-hl-done', '');
    // Code line-step opt-in: after tokenizing, wrap each SOURCE line so it is
    // addressable for stepping (see CODE LINE-STEPS below). Only blocks that
    // opt in via data-line-steps are wrapped, so normal code is untouched.
    const pre = el.closest('pre');
    if (pre && pre.hasAttribute('data-line-steps') && !el.hasAttribute('data-lines-done')) {
      wrapCodeLines(el);
      el.setAttribute('data-lines-done', '');
    }
  });
}
// Wrap each SOURCE LINE of a (highlighted) <code> in <span class="hl-line"> so
// lines become addressable for stepping. Walks the token DOM and RE-OPENS any
// currently-open hljs span on each newline, so multi-line tokens (block comments,
// strings) keep their styling and nothing is dropped. The wrapped DOM is static
// (survives export); stepping only toggles classes on these spans.
function wrapCodeLines(code) {
  const lines = [];
  let line = null, stack = [];       // stack = open styled spans on the current line
  const newLine = () => {
    line = document.createElement('span');
    line.className = 'hl-line';
    lines.push(line);
    let parent = line;               // re-open the ancestor spans inside the fresh line
    stack = stack.map((s) => {
      const c = s.orig.cloneNode(false);
      parent.appendChild(c); parent = c;
      return { orig: s.orig, clone: c };
    });
  };
  const sink = () => (stack.length ? stack[stack.length - 1].clone : line);
  const walk = (node) => {
    node.childNodes.forEach((child) => {
      if (child.nodeType === 3) {
        const parts = child.nodeValue.split('\n');
        parts.forEach((p, i) => { if (i > 0) newLine(); if (p) sink().appendChild(document.createTextNode(p)); });
      } else if (child.nodeType === 1) {
        const c = child.cloneNode(false);
        sink().appendChild(c);
        stack.push({ orig: child, clone: c });
        walk(child);
        stack.pop();
      }
    });
  };
  newLine();                         // first line
  walk(code);
  code.textContent = '';
  lines.forEach((ln, i) => {
    ln.setAttribute('data-line', String(i + 1));
    code.appendChild(ln);
    if (i < lines.length - 1) code.appendChild(document.createTextNode('\n'));
  });
}
function enhance(root) { renderMermaidIn(root); renderMathIn(root); highlightIn(root); }
function enhanceAll() { enhance(document); }
// expose so editor.js can re-enhance freshly rendered markdown/html blocks
window.__deckEnhance = enhance;

// ===========================================================================
// MERMAID diagrams — vendored offline (window.mermaid from a classic <script>)
// ---------------------------------------------------------------------------
// Renders every ```mermaid block to inline SVG so the diagram size is known
// BEFORE autofit measures the slide. Sources may appear as:
//   · <pre class="mermaid">…</pre>  /  <div class="mermaid">…</div>   (authored)
//   · <pre><code class="language-mermaid">…</code></pre>                (mini-md)
// Each source is replaced by a <div class="mermaid-rendered" data-mermaid-src>
// holding the SVG; the kept source lets us RE-RENDER on theme change (dark deck
// => mermaid 'dark'; light themes thu/minimal => mermaid 'default') so labels
// stay legible. mermaid.render is async: we launch it synchronously (the raw
// source node is removed at once, so highlight.js never sees it) and re-fit the
// active slide when the SVG lands. Rendered blocks carry data-mermaid-done so the
// pass is idempotent — the inline SVG survives export (exportHtml keeps content)
// and re-boot won't re-render it. All guarded: no window.mermaid => no-op.
let mermaidReady = false, mermaidSeq = 0;
function mermaidTheme() {
  const t = document.documentElement.dataset.theme || '';
  return (t === 'thu' || t === 'thu-ppt' || t === 'minimal') ? 'default' : 'dark';
}
function initMermaid() {
  if (mermaidReady || !window.mermaid) return;
  try {
    const fam = (getComputedStyle(document.body).getPropertyValue('--font-body') || '').trim();
    window.mermaid.initialize({
      startOnLoad: false, securityLevel: 'loose', theme: mermaidTheme(),
      flowchart: { htmlLabels: false, useMaxWidth: true },
      fontFamily: fam || 'system-ui, sans-serif',
    });
    mermaidReady = true;
  } catch (_) {}
}
function renderInto(box, code) {
  if (!window.mermaid) return;
  const id = 'mermaid-svg-' + (++mermaidSeq);
  try {
    const p = window.mermaid.render(id, code);
    if (p && typeof p.then === 'function') {
      p.then(({ svg, bindFunctions }) => {
        box.innerHTML = svg;
        if (bindFunctions) { try { bindFunctions(box); } catch (_) {} }
        if (box.closest('section.slide') === slides[idx]) autofit(slides[idx]);
      }).catch(() => {
        box.classList.add('mermaid-error');
        box.textContent = code;
      });
    }
  } catch (_) { box.classList.add('mermaid-error'); box.textContent = code; }
}
function renderMermaidIn(root) {
  if (!window.mermaid || !root || !root.querySelectorAll) return;
  initMermaid();
  const blocks = [];
  root.querySelectorAll('pre.mermaid:not([data-mermaid-done]), div.mermaid:not([data-mermaid-done])')
    .forEach((el) => blocks.push({ host: el, src: el.getAttribute('data-mermaid-src') || el.textContent }));
  root.querySelectorAll('code.language-mermaid').forEach((code) => {
    const pre = code.closest('pre') || code;
    if (pre.hasAttribute('data-mermaid-done')) return;
    blocks.push({ host: pre, src: code.textContent });
  });
  blocks.forEach(({ host, src }) => {
    const code = String(src || '').trim();
    host.setAttribute('data-mermaid-done', '');   // mark original before swap (idempotent)
    if (!code) return;
    const box = document.createElement('div');
    box.className = 'mermaid-rendered';
    box.setAttribute('data-mermaid-done', '');
    box.setAttribute('data-mermaid-src', code);   // keep source for theme re-render
    host.replaceWith(box);                          // synchronous: hljs won't see the code
    renderInto(box, code);
  });
}
// Re-render every diagram with a theme matching the deck when [data-theme] flips.
function reRenderMermaid() {
  if (!mermaidReady || !window.mermaid) return;
  try {
    window.mermaid.initialize({
      startOnLoad: false, securityLevel: 'loose', theme: mermaidTheme(),
      flowchart: { htmlLabels: false, useMaxWidth: true },
    });
  } catch (_) {}
  document.querySelectorAll('.mermaid-rendered[data-mermaid-src]')
    .forEach((box) => renderInto(box, box.getAttribute('data-mermaid-src')));
}
try {
  new MutationObserver((muts) => {
    if (muts.some((m) => m.attributeName === 'data-theme')) reRenderMermaid();
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
} catch (_) {}




// ===========================================================================
// FRAGMENTS — reveal.js-style incremental reveals inside a single slide
// ---------------------------------------------------------------------------
// Authoring: any element with class "fragment" is hidden until stepped in.
//   · data-fragment-index="N" orders/GROUPS fragments (same N reveals together);
//     fragments without it take their DOM order. Distinct indices => discrete steps.
//   · variants (extra class): fade-in (default) · fade-out (shown first, hides on
//     its step) · fade-up · grow · highlight-red · highlight-current-red.
// Fragments hide with opacity/transform (NEVER display:none) so they OCCUPY layout
// space even while hidden — autofit therefore measures the FULL slide once and the
// layout never jumps between steps. `fragStep` = how many step-groups are revealed
// on the active slide (0 = none .. total = all). A slide with no .fragment behaves
// exactly as before (fragTotal 0 => next()/prev() fall straight through to go()).
// `fragStep` is the slide's position in a COMBINED step timeline that interleaves
// element fragments AND code line-step groups (see CODE LINE-STEPS below) in DOM
// order. fragTotal()/applyFrags() keep their names (many call sites) but now walk
// that unified timeline; a slide with neither .fragment nor a stepped code block
// has total 0 and next()/prev() fall straight through to go().
let fragStep = 0;
function fragEls(slide) { return slide ? Array.from(slide.querySelectorAll('.fragment')) : []; }

// ---------------------------------------------------------------------------
// SPOTLIGHT MODE — deck.toml [behavior] fragments = "spotlight"
// (build.py writes it to <html data-fragments>). In this mode fragments never
// step: every .fragment is visible the moment the slide appears, the step
// timeline reports ZERO steps (URL / progress / presenter / audience sync all
// see a one-step slide), and a CLICK on a fragment spotlights it instead of
// turning the page (see the capture-phase click handler further down).
const SPOTLIGHT = (document.documentElement.dataset.fragments || 'steps') === 'spotlight';

// ---------------------------------------------------------------------------
// CODE LINE-STEPS — Slidev-style ` ```ts {1|2-5|all} ` line-highlight stepping.
// Authoring contract (our sections are HTML, not md):
//   <pre data-line-steps="1|2-5|all"><code class="language-ts">…</code></pre>
// Pipe-separated groups; EACH group is one forward step. A group is a comma list
// of line numbers / ranges (a-b), or the keyword `all`. Lines are 1-based over the
// block's source lines. The block joins the slide's step timeline in DOM position.
function codeStepBlocks(slide) { return slide ? Array.from(slide.querySelectorAll('pre[data-line-steps]')) : []; }
function parseLineGroups(spec) {
  return String(spec || '').split('|').map((s) => s.trim()).filter(Boolean).map((g) => {
    if (g.toLowerCase() === 'all') return 'all';
    const set = new Set();
    g.split(',').forEach((part) => {
      part = part.trim();
      const m = /^(\d+)\s*-\s*(\d+)$/.exec(part);
      if (m) { const a = +m[1], b = +m[2]; for (let i = Math.min(a, b); i <= Math.max(a, b); i++) set.add(i); }
      else if (/^\d+$/.test(part)) set.add(+part);
    });
    return set;
  });
}

// Unified per-slide STEP TIMELINE: element fragments (grouped by data-fragment-index)
// + code line-step groups, ORDERED BY DOM POSITION. Each returned entry = ONE
// forward step. frag entry: { kind:'frag', els:[…] }  ·  code: { kind:'code', pre, gi }.
function stepUnits(slide) {
  if (!slide) return [];
  const units = [];
  const fEls = fragEls(slide);
  if (fEls.length) {
    const withIdx = fEls.map((el, i) => ({
      el,
      idx: el.hasAttribute('data-fragment-index')
        ? (parseInt(el.getAttribute('data-fragment-index'), 10) || 0) : i,
    }));
    const distinct = [...new Set(withIdx.map((f) => f.idx))].sort((a, b) => a - b);
    distinct.forEach((v) => {
      const els = withIdx.filter((f) => f.idx === v).map((f) => f.el);
      units.push({ kind: 'frag', els, anchor: els[0] });
    });
  }
  const codes = codeStepBlocks(slide);
  // fast path: fragment-only slide keeps the EXACT legacy order (frag idx order)
  if (!codes.length) return units;
  codes.forEach((pre) => {
    const n = parseLineGroups(pre.getAttribute('data-line-steps')).length;
    for (let gi = 0; gi < n; gi++) units.push({ kind: 'code', pre, gi, anchor: pre });
  });
  // order the combined timeline by DOM position of each unit's anchor element
  units.sort((a, b) =>
    (a.anchor.compareDocumentPosition(b.anchor) & Node.DOCUMENT_POSITION_FOLLOWING) ? -1 : 1);
  return units;
}
function fragTotal(slide) { return SPOTLIGHT ? 0 : stepUnits(slide).length; }
// expose the combined step count for headless verification/tooling
window.__deckStepTotal = fragTotal;

// Apply the combined step state. Fragments reveal when their step index < step
// (CSS decides the visual per variant). For each code block, light up the LAST
// revealed group and dim the rest; step 0 (none of its groups revealed) => neutral
// (all lines plain & fully visible — also the exported / not-yet-stepped state).
function applyFrags(slide, step) {
  if (SPOTLIGHT) {
    // everything shown at once; fade-out variants keep their "shown first"
    // state (adding .visible would HIDE them), code blocks stay neutral.
    fragEls(slide).forEach((el) => {
      el.classList.toggle('visible', !el.classList.contains('fade-out'));
      el.classList.remove('current-fragment');
    });
    codeStepBlocks(slide).forEach((pre) => applyCodeStep(pre, -1));
    setSpotlight(null, true);                  // slide (re)render clears any highlight
    return;
  }
  const units = stepUnits(slide);
  const codeActive = new Map();                 // pre -> highest revealed group index
  units.forEach((u, si) => {
    if (u.kind === 'frag') {
      const on = si < step;
      u.els.forEach((el) => {
        el.classList.toggle('visible', on);
        el.classList.toggle('current-fragment', si === step - 1);
      });
    } else if (si < step) {
      codeActive.set(u.pre, u.gi);
    }
  });
  codeStepBlocks(slide).forEach((pre) =>
    applyCodeStep(pre, codeActive.has(pre) ? codeActive.get(pre) : -1));
}
// Toggle .is-active / .hl-dim on the wrapped .hl-line spans for group `gi`
// (gi < 0 => neutral: clear all, leaving every line visible). Class-only: no
// layout change, so autofit never re-flows between steps.
function applyCodeStep(pre, gi) {
  const code = pre.querySelector('code');
  if (!code) return;
  const lines = code.querySelectorAll('.hl-line');
  if (!lines.length) return;
  const groups = parseLineGroups(pre.getAttribute('data-line-steps'));
  if (gi < 0 || gi >= groups.length) {
    pre.classList.remove('is-stepping');
    lines.forEach((l) => l.classList.remove('is-active', 'hl-dim'));
    return;
  }
  pre.classList.add('is-stepping');
  const grp = groups[gi];
  lines.forEach((l, i) => {
    const on = grp === 'all' || grp.has(i + 1);
    l.classList.toggle('is-active', on);
    l.classList.toggle('hl-dim', !on);
  });
}

function go(n, dir) {
  const c = clamp(n);
  if (c !== idx || !slides[idx]?.classList.contains('active')) {
    idx = c;
    pendingDir = (dir === 'backward') ? 'backward' : 'forward';   // drive the transition direction
    // enter forward => 0 fragments shown; enter backward => ALL shown (reveal.js parity)
    fragStep = (dir === 'backward') ? fragTotal(slides[idx]) : 0;
    render();
  }
}
// --- 翻页手感 (2.0) --------------------------------------------------------
// 老行为只有一条路: → 一步一步显示片段, 全显完才翻页。对喜欢动画的讲者这很难受
// —— 想快走只能连点, 而每一点都要等一次过渡播完, 于是"我已经知道后面是什么了"
// 和"页面还在慢慢显示"打架。2.0 加两条出路, 都不改状态机:
//   · 快进 rush: 连打 / 长按 / 连点(RUSH_MS 内的连续操作)时不放过渡, 直接落位;
//   · 整页跳: Shift+→ / Shift+← / Shift+点击 跳过剩余片段直奔上下一页。
// 为什么用"最近一次操作的间隔"而不是按键计数: 长按的 keydown repeat、鼠标连点、
// 遥控器连发三种输入的共同特征就是间隔短, 一个阈值全覆盖。
const RUSH_MS = 340;
let lastNavAt = 0, rushT = 0;
function markRush(force) {
  const now = Date.now();
  const rushing = force || (now - lastNavAt < RUSH_MS);
  lastNavAt = now;
  if (rushing) {
    document.body.dataset.rush = '1';
    clearTimeout(rushT);
    // 停手后才落回正常观感; 多留一点余量, 避免刚好卡在阈值上闪一下
    rushT = setTimeout(() => { delete document.body.dataset.rush; }, RUSH_MS + 180);
  }
  return rushing;
}
// forward: reveal the next fragment on this slide; only when all are shown advance.
function next(fast) {
  markRush(fast);
  const slide = slides[idx];
  if (fragStep < fragTotal(slide)) { fragStep++; applyFrags(slide, fragStep); afterStep(); return; }
  go(idx + 1, 'forward');
}
// back: hide the last-shown fragment; if none shown, go to prev slide FULLY revealed.
function prev(fast) {
  markRush(fast);
  const slide = slides[idx];
  if (fragStep > 0) { fragStep--; applyFrags(slide, fragStep); afterStep(); return; }
  go(idx - 1, 'backward');
}
// 整页跳: 不管这页还剩几个片段, 直接换页。离开前把本页补全, 这样按 ← 退回来
// 看到的是"讲完的样子"(go(dir=backward) 的约定), 而不是半截。
function nextSlide() {
  markRush(true);
  const slide = slides[idx];
  if (fragStep < fragTotal(slide)) { fragStep = fragTotal(slide); applyFrags(slide, fragStep); }
  go(idx + 1, 'forward');
}
function prevSlide() { markRush(true); go(idx - 1, 'backward'); }
// a same-slide fragment step leaves idx untouched: just re-sync + refresh the console.
function afterStep() { syncOut(); if (presenterOpen) renderPresenter(); if (magOn) magRefresh(); }

// --- deep link ---
function fromHash() {
  const m = /^#(\d+)$/.exec(location.hash);
  if (m) { idx = clamp(parseInt(m[1], 10) - 1); fragStep = 0; }   // deep-link enters forward
}
window.addEventListener('hashchange', () => { fromHash(); render(); });

// --- edit-mode guard ---
// editor.js sets document.body.dataset.edit='1' while editing. When editing, or
// when focus is inside an editable/text field, deck.js must NOT paginate so the
// user can type, drag, and use arrow keys for the caret. Present mode = default.
function navSuspended(e) {
  if (document.body.dataset.edit === '1') return true;
  const t = e && e.target;
  return !!(t && (t.isContentEditable ||
    /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName || '')));
}

// --- keyboard ---
document.addEventListener('keydown', (e) => {
  // 'h' (or '?') toggles the shortcut help — PRESENT mode only. 'h' is the primary
  // binding because '?' needs Shift on most layouts and is awkward mid-talk. Handled
  // before the navSuspended guard so it also works with focus nowhere; never in edit
  // mode. Bare key only — Ctrl/Cmd/Alt+h stay with the browser/OS.
  if ((e.key === '?' || e.key === 'h' || e.key === 'H')
      && !e.ctrlKey && !e.metaKey && !e.altKey
      && !/^(INPUT|TEXTAREA|SELECT)$/.test((e.target && e.target.tagName) || '')
      && !(e.target && e.target.isContentEditable)
      && document.body.dataset.edit !== '1') {
    e.preventDefault(); toggleHelp(); return;
  }
  if (helpOpen) {                              // while help is open, Esc closes it
    if (e.key === 'Escape') { e.preventDefault(); toggleHelp(false); }
    return;                                    // swallow other keys so nav stays put
  }
  // PALETTE (jump/search) owns the keyboard while open. Its <input> has its own
  // keydown listener (Enter/Esc/↑↓ + stopPropagation), and focus-in-INPUT also
  // trips navSuspended below — this guard is belt-and-braces so slide nav never
  // fires behind the palette even if focus is lost.
  if (paletteOpen) { if (e.key === 'Escape') { e.preventDefault(); closePalette(); } return; }
  // OVERVIEW owns the keyboard while open: arrows move the cursor, Enter jumps,
  // 'o'/Esc close. Swallow everything else so slide nav stays put behind it.
  if (overviewOpen) {
    if (navSuspended(e)) return;
    e.preventDefault();
    switch (e.key) {
      case 'o': case 'O': case 'Escape': toggleOverview(false); break;
      case 'ArrowRight': ovMove(1); break;
      case 'ArrowLeft': ovMove(-1); break;
      case 'ArrowDown': ovMove(ovColumns()); break;
      case 'ArrowUp': ovMove(-ovColumns()); break;
      case 'Home': ovSetSel(0); break;
      case 'End': ovSetSel(slides.length - 1); break;
      case 'Enter': ovJump(ovSel); break;
    }
    return;
  }
  if (navSuspended(e)) return;   // let editor/inputs own keys in edit mode
  // A zoom card owns the keyboard while open: +/-/0 zoom, Esc closes, and slide
  // nav is held back so a stray arrow doesn't page out from under the crop.
  if (anyCardOpen()) {
    if (zoomKeys(e)) { e.preventDefault(); return; }
    if (e.key === 'Escape') { e.preventDefault(); closeImgCard(); closeCitePop(); return; }
    if (['ArrowRight', 'ArrowLeft', ' ', 'PageDown', 'PageUp', 'Home', 'End'].includes(e.key)) {
      e.preventDefault(); return;
    }
  }
  // Undo the last annotation while the drawing tools are active (Ctrl/Cmd+Z).
  if (drawOn && (e.ctrlKey || e.metaKey) && (e.key === 'z' || e.key === 'Z')) {
    e.preventDefault(); undoStroke(); return;
  }
  // While blanked (pause), any non-pause key resumes (reveal parity) and is consumed
  // so it doesn't also navigate. 'b'/'.'/'w' fall through to their toggle cases.
  if (pauseMode && e.key !== 'b' && e.key !== 'B' && e.key !== 'w' && e.key !== 'W' && e.key !== '.') {
    e.preventDefault(); setPause(null); return;
  }
  switch (e.key) {
    case 'ArrowRight': case ' ': case 'PageDown':
      e.preventDefault();
      // Shift = 整页跳; 长按时浏览器的 keydown repeat 直接进快进
      if (e.shiftKey) nextSlide(); else next(e.repeat);
      break;
    case 'ArrowLeft': case 'PageUp':
      e.preventDefault();
      if (e.shiftKey) prevSlide(); else prev(e.repeat);
      break;
    case 'Backspace':
      // return from a data-goto jump (no-op when the stack is empty)
      if (jumpStack.length) { e.preventDefault(); jumpBack(); }
      break;
    case 'Home': e.preventDefault(); go(0); break;
    case 'End': e.preventDefault(); go(slides.length - 1, 'backward'); break;
    case 'f': case 'F':
      e.preventDefault();
      if (!document.fullscreenElement) document.documentElement.requestFullscreen?.();
      else document.exitFullscreen?.();
      break;
    case 'l': case 'L':
      e.preventDefault(); toggleLaser(); break;
    case 'i': case 'I':
      // 指月 — the laser's quiet twin: points, but every click is swallowed.
      e.preventDefault(); toggleInert(); break;
    case 'z': case 'Z':
      // 放大镜 — a POINTING tool too, clicks stay inert while it is up.
      e.preventDefault(); toggleMag(); break;
    case 'd': case 'D':
      // Drawing tools — present-mode only (help/overview/palette handled above).
      e.preventDefault(); toggleDraw(); break;
    case 'p': case 'P':
      // Presenter console — present-mode only, and never in the audience window.
      if (!AUDIENCE) { e.preventDefault(); togglePresenter(); }
      break;
    case 'o': case 'O':
      // Overview grid — not while the presenter console is up (avoid stacking chrome).
      if (!presenterOpen) { e.preventDefault(); toggleOverview(true); }
      break;
    case 'Escape':
      // Esc opens the overview when nothing else owns it (presenter has its own
      // Esc handler that closes the console first; help/overview handled above).
      if (!presenterOpen) { e.preventDefault(); toggleOverview(true); }
      break;
    case 'b': case 'B': case '.':
      e.preventDefault(); togglePause('black'); break;
    case 'w': case 'W':
      e.preventDefault(); togglePause('white'); break;
    case 'g': case 'G':
      // Jump-to-slide: tiny centered input, number + Enter => go(n-1).
      e.preventDefault(); openPalette('jump'); break;
    case '/':
      // Search palette: match against slide titles, ↑/↓ pick, Enter jumps.
      e.preventDefault(); openPalette('search'); break;
    case 'x': case 'X':
      // Cycle the GLOBAL slide-transition style (present mode): fade→slide→zoom→none.
      e.preventDefault(); cycleTransition(); break;
  }
});

// ===========================================================================
// IN-DECK JUMPS + RETURN STACK — body ↔ appendix cross-references
// ---------------------------------------------------------------------------
// Authoring: any element with data-goto jumps to the target slide on click:
//   <a data-goto="appendix-proof">详见附录</a>       — target = <section id="…">
//   <a data-goto="12">跳到第 12 页</a>               — or a 1-based page number
// (data-title="…" also matches, as a fallback, so untagged slides stay reachable.)
// Each jump pushes the ORIGIN (slide idx + fragment step) onto a return stack;
// Backspace or the floating "↩ 返回" button pops it and restores that exact spot.
// Orthogonal to existing machinery: navigation goes through go()/render(), so
// hash, progress, and audience-window sync all behave as for any other nav; the
// stack is per-window, in-memory only (deliberately not synced or persisted —
// a "back" is the presenter's gesture, the audience just follows the nav).
const jumpStack = [];
function slideIndexByRef(ref) {
  ref = String(ref || '').trim();
  if (!ref) return -1;
  if (/^\d+$/.test(ref)) { const n = +ref; return (n >= 1 && n <= slides.length) ? n - 1 : -1; }
  return slides.findIndex((s) => s.id === ref || s.dataset.title === ref);
}
function jumpTo(ref) {
  const t = slideIndexByRef(ref);
  if (t < 0) { console.warn('[deck] data-goto: no slide matches "' + ref + '"'); return; }
  if (t === idx) return;
  jumpStack.push({ idx, frag: fragStep });
  go(t, t > idx ? 'forward' : 'backward');
  updateBackBtn();
}
function jumpBack() {
  const from = jumpStack.pop();
  updateBackBtn();
  if (!from) return;
  // restore the exact spot: slide AND fragment step (go() would reset frags)
  idx = clamp(from.idx);
  fragStep = Math.max(0, Math.min(fragTotal(slides[idx]), from.frag || 0));
  pendingDir = 'backward';
  render();
}
const backBtn = document.createElement('button');
backBtn.id = 'deck-back';
backBtn.setAttribute('data-editor-chrome', 'skip');   // present-only aid
backBtn.innerHTML = '↩ 返回 <kbd>⌫</kbd>';
backBtn.style.display = 'none';
backBtn.addEventListener('click', (e) => { e.stopPropagation(); jumpBack(); });
document.body.appendChild(backBtn);
const backStyle = document.createElement('style');
backStyle.textContent = `
#deck-back {
  position: fixed; right: 18px; bottom: 46px; z-index: 100;
  font-family: var(--font-mono, monospace); font-size: 13px; cursor: pointer;
  color: var(--ink, #e8edf5); background: var(--chrome-scrim, rgba(12,16,23,.72));
  border: 1px solid var(--accent, #f0b429); border-radius: 999px;
  padding: 6px 14px; opacity: .85; transition: opacity .2s;
}
#deck-back:hover { opacity: 1; }
#deck-back kbd {
  font-family: var(--font-mono, monospace); font-size: 11px;
  color: var(--accent, #f0b429);
}
html.editing #deck-back { display: none !important; }
`;
document.head.appendChild(backStyle);
function updateBackBtn() { backBtn.style.display = jumpStack.length ? 'block' : 'none'; }
// delegated: works for authored sections, baked edits, and editor-created blocks
document.addEventListener('click', (e) => {
  if (document.body.dataset.edit === '1') return;   // editor owns clicks
  if (inertOn || drawOn || magOn) return;            // 指月/放大镜/画笔: clicks inert
  const el = e.target.closest && e.target.closest('[data-goto]');
  if (!el) return;
  e.preventDefault(); e.stopPropagation();          // never fall through to half-click nav
  jumpTo(el.getAttribute('data-goto'));
}, true);   // capture: beats the half-click nav listener below
// expose for headless verification / tooling
window.__deckJumpTo = jumpTo;
window.__deckJumpBack = jumpBack;

// ===========================================================================
// CITE EVIDENCE — click an in-text citation, see the actual PDF page
// ---------------------------------------------------------------------------
// Authoring on any element (usually <span class="cite">):
//   data-cite-src="paper.pdf#page=9[&clip=l,t,w,h]"   → build.py renders that
//     page (clip = % of page) with pdftoppm and embeds it as a data: URI in the
//     #deck-cite-evidence JSON map keyed "src:<spec>".
//   data-cite-img="notes/shots/table2.png"            → embedded as "img:<spec>".
// Authors may also write data-cite-key="k" (cites.toml) or data-cite-q="…"
// data-cite-pdf="x.pdf" — build.py resolves those to data-cite-src before
// embedding, so the runtime only ever sees canonical specs.
// Runtime: tagged cites get .cite-evid (theme.css affordance: ¶ mark + dotted
// underline); a DIRECT CLICK opens a centered evidence card (source line, the
// page image, close hints) — no laser pen required, a cite is a real control.
// Esc / backdrop / re-click closes. The click listener is CAPTURE-phase and
// registered BEFORE the spotlight handler, so an evidence cite never triggers
// spotlight or page nav; a spec with no embedded image (build warned) simply
// behaves as an untagged cite.
const CITE_EVIDENCE = (() => {
  try {
    const el = document.getElementById('deck-cite-evidence');
    return el ? (JSON.parse(el.textContent || '{}') || {}) : {};
  } catch (_) { return {}; }
})();
function citeKey(el) {
  const src = el.getAttribute('data-cite-src');
  if (src) return 'src:' + src;
  const img = el.getAttribute('data-cite-img');
  return img ? 'img:' + img : null;
}
let citePopEl = null, citeOpenFor = null;
function buildCitePop() {
  const el = document.createElement('div');
  el.id = 'deck-cite-pop';
  el.setAttribute('data-editor-chrome', 'skip');   // present-only aid
  el.innerHTML = `
    <div class="cp-card" role="dialog" aria-modal="true" aria-label="原文佐证">
      <div class="cp-head">
        <span class="cp-kicker">原文佐证 · Source Evidence</span>
        <span class="cp-ref" id="cp-ref"></span>
        <button class="cp-close" id="cp-close" title="关闭 (Esc)">✕</button>
      </div>
      <div class="cp-body" id="cp-body"></div>
      <div class="cp-foot"><span id="cp-src"></span><span class="cp-hint"><kbd>Esc</kbd> / 点击空白处关闭</span></div>
    </div>`;
  document.body.appendChild(el);
  el.addEventListener('click', (e) => {
    e.stopPropagation();                            // never leaks to nav/spotlight
    if (e.target === el || e.target.closest('#cp-close')) closeCitePop();
  }, true);
  citePopEl = el;
}
function openCitePop(cite) {
  const key = citeKey(cite);
  const uri = key && CITE_EVIDENCE[key];
  if (!uri) return false;
  if (!citePopEl) buildCitePop();
  const spec = cite.getAttribute('data-cite-src') || cite.getAttribute('data-cite-img') || '';
  const m = /^([^#]+)#page=(\d+)/.exec(spec);
  citePopEl.querySelector('#cp-ref').textContent = (cite.textContent || '').trim();
  citePopEl.querySelector('#cp-src').textContent =
    m ? `${m[1]} · 第 ${m[2]} 页` : spec.replace(/^.*\//, '');
  const body = citePopEl.querySelector('#cp-body');
  body.innerHTML = '';
  const img = document.createElement('img');
  img.src = uri;
  img.alt = 'source evidence';
  body.appendChild(img);
  attachZoom(body, img, { sync: true });     // 佐证卡也能局部放大看清原文
  citePopEl.classList.add('open');
  citeOpenFor = cite;
  cite.classList.add('cite-active');
  // the evidence card is something the ROOM should see, not just the presenter
  post({ type: 'cite', spec: citeSpecOf(cite) });
  return true;
}
function citeSpecOf(cite) {
  return (cite && (cite.getAttribute('data-cite-src') || cite.getAttribute('data-cite-img'))) || '';
}
function citeBySpec(spec) {
  if (!spec) return null;
  const sel = `[data-cite-src="${CSS.escape(spec)}"], [data-cite-img="${CSS.escape(spec)}"]`;
  return (slides[idx] && slides[idx].querySelector(sel)) || document.querySelector(sel);
}
function closeCitePop() {
  const wasOpen = !!citeOpenFor || !!(citePopEl && citePopEl.classList.contains('open'));
  if (citePopEl) citePopEl.classList.remove('open');
  if (citeOpenFor) citeOpenFor.classList.remove('cite-active');
  citeOpenFor = null;
  if (wasOpen) post({ type: 'cite', spec: '' });   // don't spam a close on every nav
}
// thu-ppt source lines are column-flex boxes: mixed text + inline cite spans
// would become separate flex items and wrap. Wrap the line's content in one
// block child (idempotent; the build/converter may already emit it).
document.querySelectorAll('.thu-src').forEach((el) => {
  if (el.querySelector(':scope > .thu-src-line')) return;
  if (el.children.length === 0) return;   // plain text line: already one anonymous item
  const line = document.createElement('span');
  line.className = 'thu-src-line';
  while (el.firstChild) line.appendChild(el.firstChild);
  el.appendChild(line);
});

// boot: mark every cite that actually has embedded evidence (affordance + a11y)
document.querySelectorAll('[data-cite-src], [data-cite-img]').forEach((el) => {
  if (CITE_EVIDENCE[citeKey(el)]) {
    el.classList.add('cite-evid');
    el.setAttribute('role', 'button');
    el.setAttribute('title', '点击查看原文佐证 · click for source evidence');
  }
});
document.addEventListener('click', (e) => {
  if (document.body.dataset.edit === '1') return;
  // 指月 / 放大镜 / 画笔: every click is swallowed. The LASER is the working pen,
  // so it opens evidence like any other content interaction.
  if (inertOn || drawOn || magOn || pauseMode) return;
  if (citeOpenFor && !(e.target.closest && e.target.closest('#deck-cite-pop'))) {
    e.preventDefault(); e.stopPropagation();        // any outside click only closes
    closeCitePop();
    return;
  }
  const cite = e.target.closest && e.target.closest('.cite-evid');
  if (!cite) return;
  // 引文是「真控件」: 不用先拿激光笔, 直接点 ¶/虚线引文就弹原文佐证卡。
  // 它目标小、意图明确 (点它只可能是想看来源), 所以裸鼠标也认; 其余内容交互
  // (聚焦要点 / 点图放大) 仍归激光笔 L, 裸鼠标空白处照旧翻页 (§2.2)。
  e.preventDefault(); e.stopPropagation();          // interaction, not a page turn
  openCitePop(cite);
}, true);   // capture, registered BEFORE the spotlight handler => cites win
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && citeOpenFor) { e.preventDefault(); e.stopPropagation(); closeCitePop(); }
}, true);
// expose for headless verification / tooling
window.__deckCiteEvidence = CITE_EVIDENCE;
window.__deckOpenCite = openCitePop;
window.__deckCloseCite = closeCitePop;

// ===========================================================================
// ZOOMABLE CARD — click a figure to blow it up; zoom/pan INSIDE the card only
// ---------------------------------------------------------------------------
// One zoom behaviour, two hosts: the image card built here and the cite evidence
// card. Rules (deliberately narrow, so the wheel keeps meaning "next page" on a
// slide): zoom is ONLY live while a card is open, and only for events inside it.
//   wheel        zoom about the cursor (×1.12/notch)
//   Alt + wheel  coarse zoom (×1.35/notch) — the "局部临时放大" gesture
//   drag         pan · dblclick 1x⇄2.5x at the point · +/-/0 keys · Esc closes
// Zoom/pan mirrors to the audience window so the room sees the same crop.
const ZOOM_MIN = 1, ZOOM_MAX = 8;
function attachZoom(host, img, opts) {
  const st = { k: 1, tx: 0, ty: 0, drag: null, sync: !!(opts && opts.sync) };
  host._zoom = st;
  img.style.transformOrigin = '0 0';
  img.style.willChange = 'transform';
  const apply = (quiet) => {
    img.style.transform = `translate(${st.tx}px, ${st.ty}px) scale(${st.k})`;
    host.classList.toggle('zoomed', st.k > 1.001);
    if (st.sync && !quiet) post({ type: 'imgzoom', k: st.k, tx: st.tx, ty: st.ty });
  };
  host._applyZoom = apply;
  const zoomAt = (cx, cy, factor) => {
    const r = img.getBoundingClientRect();
    const k2 = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, st.k * factor));
    if (k2 === st.k) return;
    // keep the point under the cursor fixed
    const ix = (cx - r.left) / st.k, iy = (cy - r.top) / st.k;
    st.tx += ix * (st.k - k2); st.ty += iy * (st.k - k2);
    st.k = k2;
    if (st.k <= 1.001) { st.k = 1; st.tx = 0; st.ty = 0; }
    apply();
  };
  host._zoomAt = zoomAt;
  host.addEventListener('wheel', (e) => {
    e.preventDefault(); e.stopPropagation();       // never reaches the deck's paging
    zoomAt(e.clientX, e.clientY, (e.deltaY < 0 ? 1 : -1) > 0
      ? (e.altKey ? 1.35 : 1.12) : (e.altKey ? 1 / 1.35 : 1 / 1.12));
  }, { passive: false });
  host.addEventListener('dblclick', (e) => {
    e.preventDefault(); e.stopPropagation();
    if (st.k > 1.001) { st.k = 1; st.tx = 0; st.ty = 0; apply(); }
    else zoomAt(e.clientX, e.clientY, 2.5);
  });
  host.addEventListener('pointerdown', (e) => {
    if (st.k <= 1.001) return;                     // nothing to pan at 1x
    st.drag = { x: e.clientX, y: e.clientY };
    try { host.setPointerCapture(e.pointerId); } catch (_) {}
    host.classList.add('panning');
  });
  host.addEventListener('pointermove', (e) => {
    if (!st.drag) return;
    st.tx += e.clientX - st.drag.x; st.ty += e.clientY - st.drag.y;
    st.drag = { x: e.clientX, y: e.clientY };
    apply();
  });
  const end = () => { st.drag = null; host.classList.remove('panning'); };
  host.addEventListener('pointerup', end);
  host.addEventListener('pointercancel', end);
  return st;
}
function zoomKeys(e) {                              // +/-/0 while a card is open
  const host = openZoomHost();
  if (!host || !host._zoom) return false;
  const st = host._zoom, r = host.getBoundingClientRect();
  const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  if (e.key === '+' || e.key === '=') { host._zoomAt(cx, cy, 1.25); return true; }
  if (e.key === '-' || e.key === '_') { host._zoomAt(cx, cy, 1 / 1.25); return true; }
  if (e.key === '0') { st.k = 1; st.tx = 0; st.ty = 0; host._applyZoom(); return true; }
  return false;
}
function openZoomHost() {
  if (imgCardEl && imgCardEl.classList.contains('open')) return imgCardEl.querySelector('.zc-body');
  if (citePopEl && citePopEl.classList.contains('open')) return citePopEl.querySelector('.cp-body');
  return null;
}
function anyCardOpen() { return !!openZoomHost(); }

// ---- the image card (present mode: click any figure/img) -------------------
let imgCardEl = null, imgCardFor = null;
function buildImgCard() {
  const style = document.createElement('style');
  style.setAttribute('data-editor-chrome', '1');
  style.textContent = `
#deck-imgcard {
  position: fixed; inset: 0; z-index: 9998; display: none;
  align-items: center; justify-content: center;
  background: rgba(4,7,12,.72); backdrop-filter: blur(5px);
  font-family: var(--font-body, system-ui);
}
#deck-imgcard.open { display: flex; }
html.editing #deck-imgcard { display: none !important; }
#deck-imgcard .zc-card {
  width: min(1180px, 92vw); max-height: 90vh; display: flex; flex-direction: column;
  background: var(--bg-2, #121826); color: var(--ink, #e8edf5);
  border: 1px solid var(--line, #263145); border-top: 3px solid var(--accent-2, #38bdf8);
  border-radius: 14px; box-shadow: 0 30px 90px rgba(0,0,0,.6); overflow: hidden;
}
#deck-imgcard .zc-head, #deck-imgcard .zc-foot {
  display: flex; align-items: baseline; gap: 12px; padding: 9px 14px;
  font: 12px/1.4 var(--font-mono, ui-monospace, monospace); color: var(--ink-dim, #9aa7bd);
  border-bottom: 1px solid var(--line, #263145);
}
#deck-imgcard .zc-foot { border-bottom: 0; border-top: 1px solid var(--line, #263145); justify-content: space-between; }
#deck-imgcard .zc-kicker { color: var(--accent-2, #38bdf8); letter-spacing: .12em; text-transform: uppercase; }
#deck-imgcard .zc-close { margin-left: auto; background: none; border: 0; color: var(--ink-dim, #9aa7bd); font-size: 18px; cursor: pointer; }
#deck-imgcard .zc-close:hover { color: var(--accent, #f0b429); }
#deck-imgcard .zc-body {
  flex: 1 1 auto; min-height: 0; overflow: hidden; position: relative;
  background: #0b0f16; cursor: zoom-in; touch-action: none;
}
#deck-imgcard .zc-body.zoomed { cursor: grab; }
#deck-imgcard .zc-body.panning { cursor: grabbing; }
#deck-imgcard .zc-body img { display: block; max-width: 100%; max-height: 78vh; margin: 0 auto; }
/* the cite evidence card gets the same zoom affordances */
#deck-cite-pop .cp-body { overflow: hidden !important; cursor: zoom-in; touch-action: none; }
#deck-cite-pop .cp-body.zoomed { cursor: grab; }
#deck-cite-pop .cp-body.panning { cursor: grabbing; }
`;
  document.head.appendChild(style);
  const el = document.createElement('div');
  el.id = 'deck-imgcard';
  el.setAttribute('data-editor-chrome', 'skip');
  el.innerHTML = `
    <div class="zc-card" role="dialog" aria-modal="true" aria-label="图片放大">
      <div class="zc-head">
        <span class="zc-kicker">图片 · Figure</span>
        <span class="zc-cap"></span>
        <button class="zc-close" title="关闭 (Esc)">✕</button>
      </div>
      <div class="zc-body"></div>
      <div class="zc-foot">
        <span>滚轮缩放 · <b>Alt+滚轮</b> 快挡 · 拖拽平移 · 双击 1×⇄2.5× · <kbd>0</kbd> 复位</span>
        <span><kbd>Esc</kbd> / 点空白处关闭</span>
      </div>
    </div>`;
  document.body.appendChild(el);
  el.addEventListener('click', (e) => {
    e.stopPropagation();
    if (e.target === el || e.target.closest('.zc-close')) closeImgCard();
  }, true);
  imgCardEl = el;
}
function openImgCard(img) {
  if (!img || !img.src) return false;
  if (!imgCardEl) buildImgCard();
  const fig = img.closest('figure');
  const cap = (fig && fig.querySelector('figcaption')) ? fig.querySelector('figcaption').textContent
    : (img.getAttribute('alt') || '');
  imgCardEl.querySelector('.zc-cap').textContent = (cap || '').trim();
  const body = imgCardEl.querySelector('.zc-body');
  body.innerHTML = '';
  const big = document.createElement('img');
  big.src = img.currentSrc || img.src;
  big.alt = img.getAttribute('alt') || '';
  body.appendChild(big);
  attachZoom(body, big, { sync: true });
  imgCardEl.classList.add('open');
  imgCardFor = img;
  const s = slides[idx];
  post({ type: 'imgcard', p: s ? elPath(s, img) : null });
  return true;
}
function closeImgCard() {
  if (!imgCardEl || !imgCardEl.classList.contains('open')) return;
  imgCardEl.classList.remove('open');
  imgCardFor = null;
  post({ type: 'imgcard', p: null });
}
// present-mode click: a figure opens the card. Registered CAPTURE and before the
// spotlight/half-click listeners. Requires the LASER (the working pen) — 指月 /
// 放大镜 / 画笔 swallow clicks, and a bare mouse click only pages.
document.addEventListener('click', (e) => {
  if (document.body.dataset.edit === '1') return;
  if (inertOn || drawOn || pauseMode || magOn) return;
  if (!laserOn) return;                            // 内容交互归激光笔
  if (anyCardOpen()) return;                       // a card owns its own clicks
  if (e.target.closest('[data-editor-chrome], a, button, [data-goto], .cite-evid')) return;
  const img = e.target.closest('section.slide img');
  if (!img || !slides[idx] || !slides[idx].contains(img)) return;
  e.preventDefault(); e.stopPropagation();
  openImgCard(img);
}, true);

// ===========================================================================
// SPOTLIGHT click interaction (only in [behavior] fragments = "spotlight")
// ---------------------------------------------------------------------------
// Click DISPATCH on the document splits three ways:
//   1. click lands on interactive content (a / button / input / [data-goto] /
//      the data-editor chrome) => untouched: page demos, links, jumps all keep
//      their own handlers (the data-goto capture listener above already runs
//      first and stopPropagation()s).
//   2. click lands INSIDE a .fragment of the active slide => interaction:
//      toggle the highlight on that fragment, and stopPropagation() so the
//      half-click nav below never turns the page.
//   3. click lands anywhere else => if a fragment is spotlit, the click only
//      CLEARS the highlight (consumed); otherwise it falls through to the
//      half-click nav, i.e. paging behaves exactly as in steps mode.
// Keyboard / wheel / touch nav never routes through here.
// This listener is CAPTURE-phase and registered AFTER the data-goto one, so
// data-goto wins; being capture also means it beats any bubble listener, hence
// the interactive-content guard in (1) protecting in-slide demos.
let spotlitEl = null;
// Spotlighting is a VIEW state, not a private gesture: the room must see the same
// element lit. It syncs by element PATH (same markup in both windows), keyed to
// the slide it lives on, so a late-joining audience window that navigates to the
// slide still gets it from the next nav/spotlight message.
function setSpotlight(el, quiet) {
  if (spotlitEl) spotlitEl.classList.remove('spotlit');
  slides.forEach((s) => s.classList.remove('has-spotlight'));
  spotlitEl = el || null;
  if (spotlitEl) {
    spotlitEl.classList.add('spotlit');
    const host = spotlitEl.closest('section.slide');
    if (host) host.classList.add('has-spotlight');
  }
  if (!quiet) {
    const s = slides[idx];
    post({ type: 'spotlight', p: (spotlitEl && s) ? elPath(s, spotlitEl) : null });
  }
}
if (SPOTLIGHT) document.addEventListener('click', (e) => {
  if (document.body.dataset.edit === '1') return;
  // NOT gated on presenterOpen: the console's current panel hosts the live slide,
  // so spotlighting a fragment must work while presenting. Clicks on the console
  // itself are excluded by the [data-editor-chrome] guard below.
  if (overviewOpen || helpOpen || paletteOpen) return;
  if (pauseMode || inertOn || drawOn || magOn) return;   // those pens swallow clicks
  if (!laserOn) return;                             // 聚焦是激光笔的活;裸鼠标只翻页
  if (e.target.closest('a, button, input, select, textarea, [data-goto], [data-editor-chrome], [contenteditable="true"]')) return;
  const frag = e.target.closest('.fragment');
  if (frag && slides[idx] && slides[idx].contains(frag)) {
    e.preventDefault(); e.stopPropagation();          // interaction, not a page turn
    setSpotlight(frag === spotlitEl ? null : frag);   // same element toggles off
  } else if (spotlitEl) {
    e.preventDefault(); e.stopPropagation();          // blank click just clears
    setSpotlight(null);
  }
}, true);

// --- click / tap: right half = next, left half = prev ---
// The halves are measured on the SLIDE's on-screen rect, so while the presenter
// console is up the split follows the live frame instead of the whole window, and
// a click on the console's own chrome (buttons, notes, next preview) never pages.
document.addEventListener('click', (e) => {
  if (document.body.dataset.edit === '1') return; // no tap-nav while editing/dragging
  if (overviewOpen || e.target.closest('#deck-overview')) return;  // overview owns its own clicks
  if (pauseMode) { setPause(null); return; }      // blanked: a click resumes, no nav
  if (helpOpen) return;                           // help open: clicks manage the modal
  if (laserOn || inertOn || magOn) return;        // 指点工具在手: 左键不翻页, 右键翻页
  if (drawOn) return;                             // drawing tools own pointer input
  if (e.target.closest('a')) return;
  if (e.target.closest('[data-editor-chrome]')) return;   // console / palette / toolbars
  const r = slideViewRect();
  if (presenterOpen) {
    // outside the live frame there is no page to turn — that area is console
    if (e.clientX < r.left || e.clientX > r.left + r.width
      || e.clientY < r.top || e.clientY > r.top + r.height) return;
  }
  // Shift+点击 = 整页跳(鼠标党的 Shift+→): 不想一条一条点出来就按住 Shift 连点
  if (e.shiftKey) { (e.clientX < r.left + r.width * 0.32) ? prevSlide() : nextSlide(); return; }
  (e.clientX < r.left + r.width * 0.32) ? prev() : next();
});


// --- right-click paging while a pointing tool is up -------------------------
// With a pen in hand the LEFT button is spent on pointing/interacting, so paging
// moves to the RIGHT button: 右键 = 下一页, Shift+右键 = 上一页. Only while a
// pointing tool is active — otherwise the browser context menu stays available.
document.addEventListener('contextmenu', (e) => {
  if (document.body.dataset.edit === '1') return;
  if (!pointingOn()) return;
  if (e.target.closest('[data-editor-chrome]')) return;
  e.preventDefault();
  if (anyCardOpen()) { closeImgCard(); closeCitePop(); return; }   // first right-click closes the card
  e.shiftKey ? prevSlide() : next();
});

// --- scroll-wheel / trackpad paging (debounced, present-mode only) ---
let wheelCooldown = false, wheelAccum = 0;
window.addEventListener('wheel', (e) => {
  if (navSuspended(e)) return;                     // never page while editing/typing
  if (anyCardOpen()) return;                       // a card owns the wheel (zoom)
  if (magOn) { e.preventDefault(); magZoomStep(e.deltaY < 0 ? 1 : -1); return; }  // lens power
  // ignore wheels inside a genuinely scrollable element (e.g. a tall html block)
  const sc = e.target.closest('.scrollable, [data-scroll]');
  if (sc && sc.scrollHeight > sc.clientHeight + 2) return;
  e.preventDefault();
  if (wheelCooldown) return;
  wheelAccum += e.deltaY;
  if (Math.abs(wheelAccum) < 30) return;           // require a deliberate scroll
  // 连滚(上一次翻页在 RUSH_MS 内)= 讲者在快走: 冷却砍到 1/3, 过渡也不放,
  // 于是"滚三格穿三页"是三下清脆的落位, 而不是排队等三次动画。
  const rushing = Date.now() - lastNavAt < RUSH_MS;
  if (e.shiftKey) { (wheelAccum > 0) ? nextSlide() : prevSlide(); }
  else { (wheelAccum > 0) ? next(rushing) : prev(rushing); }
  wheelAccum = 0;
  wheelCooldown = true;
  setTimeout(() => { wheelCooldown = false; }, rushing ? 140 : 420);
}, { passive: false });

// ===========================================================================
// CONTENT ANCHORS — hitting the same WORD in two differently shaped windows
// ---------------------------------------------------------------------------
// A fraction of the slide box is NOT enough to carry a gesture across windows:
// each window lays the slide out at its own viewport size (fluid layout + the
// autofit zoom), so the same fraction can land a line lower, and the presenter
// console's frame has the presenter window's aspect ratio, not the projector's.
// Every pointer message therefore also carries a SEMANTIC anchor: the child-index
// path of the element under the cursor plus the fraction INSIDE that element's
// box. The receiver resolves the same path in its own DOM (identical markup — it
// is the same built file) and re-derives pixels from ITS layout, so the dot sits
// on the same word at any window size. The slide-box fraction stays in the
// payload as the fallback for blank areas and path misses.
function elPath(slide, el) {
  const p = [];
  let n = el;
  while (n && n !== slide) {
    const parent = n.parentElement;
    if (!parent) return null;
    p.push(Array.prototype.indexOf.call(parent.children, n));
    n = parent;
  }
  return (n === slide) ? p.reverse() : null;
}
function pathEl(slide, path) {
  let n = slide;
  for (let i = 0; i < path.length; i++) {
    if (!n || !n.children || !n.children[path[i]]) return null;
    n = n.children[path[i]];
  }
  return n;
}
function anchorAt(clientX, clientY) {
  const s = slides[idx];
  if (!s) return null;
  let el = document.elementFromPoint(clientX, clientY);
  if (el && el.nodeType !== 1) el = el.parentElement;
  if (!el || !s.contains(el) || el === s) return null;
  const path = elPath(s, el);
  if (!path || !path.length) return null;
  const r = el.getBoundingClientRect();
  if (r.width < 1 || r.height < 1) return null;
  return {
    p: path,
    fx: +((clientX - r.left) / r.width).toFixed(4),
    fy: +((clientY - r.top) / r.height).toFixed(4),
  };
}
function anchorPoint(a) {                 // -> {x, y} in THIS window, or null
  const s = slides[idx];
  if (!s || !a || !Array.isArray(a.p)) return null;
  const el = pathEl(s, a.p);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width < 1 || r.height < 1) return null;
  return { x: r.left + a.fx * r.width, y: r.top + a.fy * r.height };
}

// --- 指点工具 pointing tools ------------------------------------------------
// TWO pens, deliberately opposite:
//   激光笔 laser ('l')  — the WORKING pen: the red dot is what the room sees, and a
//                        click DOES what a click means (聚焦 / 引文 / 图片 / 按钮).
//                        Paging moves to the RIGHT button while it is up.
//   指月 zhiyue ('i')   — 指月之指: pure pointing, every click is swallowed. For the
//                        moments you want to sweep over a slide (or hand the mouse
//                        to someone) with zero risk of triggering anything.
// The plain mouse is the third state and the quietest one: it does NOT interact —
// clicks only page (real controls — a / button / input / [data-goto] — still work,
// because a demo button that pages the deck instead of running would be absurd).
// Rationale (author, 2026-08-18): the audience cannot see the presenter's cursor,
// so "where I am pointing" has to be the laser; therefore the laser is exactly
// where interaction belongs, not where it is forbidden.
let laserOn = false;
let inertOn = false;                 // 指月: pointing with clicks inert
function pointingOn() { return laserOn || inertOn || magOn; }
const laser = document.createElement('div');
laser.id = 'deck-laser';
laser.style.display = 'none';
document.body.appendChild(laser);
// Pointer moves are broadcast so the red dot lands on the AUDIENCE screen (the one
// the room sees). Coords are normalized against the SLIDE's on-screen rect — not
// the viewport — so pointing inside the presenter console's (shrunken) live frame
// maps to the same content on the projector, and a differently-shaped audience
// window sees the dot on the same word.
let lastLaserSend = 0;
function moveLaser(e) {
  laser.style.left = e.clientX + 'px';
  laser.style.top = e.clientY + 'px';
  const now = Date.now();
  if (now - lastLaserSend >= 60) {
    lastLaserSend = now;
    const r = slideViewRect();
    const cl = (v) => Math.max(0, Math.min(1, v));
    post({
      type: 'lasermove',
      // fallback: fraction of the slide's on-screen box
      x: cl((e.clientX - r.left) / r.width),
      y: cl((e.clientY - r.top) / r.height),
      // preferred: the element under the cursor + fraction inside it
      a: anchorAt(e.clientX, e.clientY),
    });
  }
}
function paintPointer() {
  const on = laserOn || inertOn;
  laser.classList.toggle('inert', inertOn && !laserOn);
  laser.style.display = on ? 'block' : 'none';
  document.body.classList.toggle('laser-on', laserOn);
  document.body.classList.toggle('zhiyue-on', inertOn);
  if (on) window.addEventListener('mousemove', moveLaser);
  else window.removeEventListener('mousemove', moveLaser);
}
function toggleLaser(force) {
  laserOn = (typeof force === 'boolean') ? force : !laserOn;
  if (laserOn) { inertOn = false; if (magOn) toggleMag(false); }   // one pen at a time
  paintPointer();
  post({ type: 'laser', on: laserOn || inertOn, kind: laserOn ? 'laser' : 'inert' });
}
function toggleInert(force) {                        // 指月
  inertOn = (typeof force === 'boolean') ? force : !inertOn;
  if (inertOn) { laserOn = false; if (magOn) toggleMag(false); }
  paintPointer();
  post({ type: 'laser', on: laserOn || inertOn, kind: laserOn ? 'laser' : 'inert' });
}
// Remote pointer (driven by a peer window): reuse the same #deck-laser dot, positioned
// from normalized coords. Independent of local laserOn so an audience window that
// never pressed 'l' still shows the presenter's pointer. `kind` only picks the colour —
// the audience never interacts anyway, so inert/live is a presenter-side distinction.
function showRemoteLaser(on, kind) {
  laser.classList.toggle('inert', kind === 'inert');
  laser.style.display = on ? 'block' : 'none';
}
function moveRemoteLaser(x, y, a) {
  // Anchor first (same element, same word), slide-box fraction as the fallback.
  const pt = anchorPoint(a);
  if (pt) {
    laser.style.display = 'block';
    laser.style.left = pt.x + 'px';
    laser.style.top = pt.y + 'px';
    return;
  }
  if (typeof x !== 'number' || typeof y !== 'number') return;
  const r = slideViewRect();          // map into THIS window's slide rect
  laser.style.display = 'block';
  laser.style.left = (r.left + x * r.width) + 'px';
  laser.style.top = (r.top + y * r.height) + 'px';
}

// --- 放大镜 magnifier ('z' toggles) : a lens that magnifies the LIVE slide ----
// Parallel to the laser: a POINTING tool, so clicks stay inert while it is up.
// The lens holds a scaled clone of the active slide (same trick the presenter
// previews use — no library, works offline, survives file://), offset so the
// point under the cursor sits at the lens centre. Position is mirrored to the
// audience through the same content anchor as the laser, so the room sees the
// same region blown up, not a differently-placed circle.
let magOn = false, magEl = null, magInner = null, magK = 2.5;
const MAG_R = 150;                                  // lens radius in px
function buildMag() {
  const style = document.createElement('style');
  style.setAttribute('data-editor-chrome', '1');
  style.textContent = `
#deck-mag {
  position: fixed; z-index: 9995; display: none; pointer-events: none;
  width: ${MAG_R * 2}px; height: ${MAG_R * 2}px; margin-left: ${-MAG_R}px; margin-top: ${-MAG_R}px;
  border-radius: 50%; overflow: hidden; background: var(--bg, #0c1017);
  border: 3px solid var(--accent-2, #38bdf8);
  box-shadow: 0 0 0 2px rgba(4,7,12,.6), 0 18px 50px rgba(0,0,0,.6);
}
#deck-mag .mg-inner { position: absolute; transform-origin: 0 0; }
/* the cloned slide inside the lens carries .active, whose pointer-events:auto
   would otherwise beat the lens's none and shadow the real content — which
   breaks elementFromPoint, i.e. the content anchor the audience lens needs. */
#deck-mag, #deck-mag * { pointer-events: none !important; }
#deck-mag .mg-k {
  position: absolute; right: 6px; bottom: 6px; z-index: 2;
  font: 700 10px/1 ui-monospace, monospace; color: #0c1017;
  background: var(--accent-2, #38bdf8); padding: 3px 5px; border-radius: 4px;
}
html.editing #deck-mag { display: none !important; }
`;
  document.head.appendChild(style);
  magEl = document.createElement('div');
  magEl.id = 'deck-mag';
  magEl.setAttribute('data-editor-chrome', '1');
  magEl.innerHTML = '<div class="mg-inner"></div><span class="mg-k"></span>';
  document.body.appendChild(magEl);
  magInner = magEl.querySelector('.mg-inner');
}
function magRefresh() {                             // re-clone the current slide
  if (!magOn || !magInner) return;
  const s = slides[idx];
  if (!s) return;
  const r = slideViewRect();
  magInner.innerHTML = '';
  const clone = s.cloneNode(true);
  clone.classList.add('active');
  clone.removeAttribute('id'); clone.removeAttribute('data-sid');
  clone.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
  clone.querySelectorAll('[data-editor-chrome], aside.notes, .edit-overlay').forEach((n) => n.remove());
  clone.style.position = 'absolute';
  clone.style.inset = 'auto';
  clone.style.width = r.width + 'px';
  clone.style.height = r.height + 'px';
  clone.style.transform = 'none';
  clone.style.opacity = '1';
  magInner.appendChild(clone);
  magEl.querySelector('.mg-k').textContent = magK.toFixed(1) + '×';
}
function magMove(e) {
  if (!magOn) return;
  const r = slideViewRect();
  const inX = e.clientX - r.left, inY = e.clientY - r.top;
  magEl.style.left = e.clientX + 'px';
  magEl.style.top = e.clientY + 'px';
  // put the magnified point at the lens centre
  magInner.style.transform = `translate(${MAG_R - inX * magK}px, ${MAG_R - inY * magK}px) scale(${magK})`;
  const now = Date.now();
  if (now - lastLaserSend >= 60) {                  // reuse the laser throttle
    lastLaserSend = now;
    const cl = (v) => Math.max(0, Math.min(1, v));
    post({
      type: 'mag', on: true, k: magK,
      x: cl(inX / r.width), y: cl(inY / r.height),
      a: anchorAt(e.clientX, e.clientY),
    });
  }
}
function toggleMag(force) {
  if (!magEl) buildMag();
  magOn = (typeof force === 'boolean') ? force : !magOn;
  if (magOn && (laserOn || inertOn)) {              // one pointing tool at a time
    laserOn = false; inertOn = false; paintPointer();
    post({ type: 'laser', on: false, kind: 'laser' });
  }
  document.body.classList.toggle('mag-on', magOn);
  magEl.style.display = magOn ? 'block' : 'none';
  if (magOn) { magRefresh(); window.addEventListener('mousemove', magMove); }
  else window.removeEventListener('mousemove', magMove);
  post({ type: 'mag', on: magOn, k: magK });
}
function magZoomStep(dir) {                          // wheel while the lens is up
  magK = Math.max(1.5, Math.min(6, magK + dir * 0.5));
  magRefresh();
  post({ type: 'mag', on: true, k: magK });          // the room follows the power too
}
// Remote lens (audience side): same lens, placed from the anchor / fraction.
function showRemoteMag(on, k) {
  if (!magEl) buildMag();
  if (typeof k === 'number') magK = k;
  magEl.style.display = on ? 'block' : 'none';
  if (on) magRefresh();
}
function moveRemoteMag(d) {
  if (!magEl || magEl.style.display === 'none') return;
  const pt = anchorPoint(d.a);
  const r = slideViewRect();
  const x = pt ? pt.x : (r.left + (typeof d.x === 'number' ? d.x : .5) * r.width);
  const y = pt ? pt.y : (r.top + (typeof d.y === 'number' ? d.y : .5) * r.height);
  magEl.style.left = x + 'px'; magEl.style.top = y + 'px';
  magInner.style.transform =
    `translate(${MAG_R - (x - r.left) * magK}px, ${MAG_R - (y - r.top) * magK}px) scale(${magK})`;
}

// --- '?' help overlay (present-mode shortcut cheat-sheet) --------------------
// A centered modal listing every shortcut. Toggled with '?', closed with '?',
// Esc, or a click on the backdrop. Themed via CSS vars so it reads in all 4
// themes. Independent of edit mode (hidden while editing via html.editing rule).
let helpOpen = false;
const helpStyle = document.createElement('style');
helpStyle.textContent = `
#deck-help {
  position: fixed; inset: 0; z-index: 9998; display: none;
  align-items: center; justify-content: center;
  background: rgba(4,7,12,.62); backdrop-filter: blur(4px);
  font-family: var(--font-body, system-ui);
}
#deck-help.open { display: flex; }
html.editing #deck-help { display: none !important; }
#deck-help .hh-card {
  width: min(760px, 92vw); max-height: 86vh; overflow: auto;
  background: var(--bg-2, #121826); color: var(--ink, #e8edf5);
  border: 1px solid var(--line, #263145); border-radius: 16px;
  box-shadow: 0 24px 70px rgba(0,0,0,.55); padding: 26px 30px 30px;
}
#deck-help h3 {
  font-family: var(--font-serif, Georgia, serif);
  font-size: 26px; color: #fff; margin: 0 0 2px;
}
#deck-help .hh-sub {
  font-family: var(--font-mono, monospace); font-size: 12px;
  letter-spacing: .12em; text-transform: uppercase;
  color: var(--accent, #f0b429); margin-bottom: 18px;
}
#deck-help .hh-cols {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
  gap: 18px 26px;
}
#deck-help .hh-group h4 {
  font-size: 13px; letter-spacing: .06em; text-transform: uppercase;
  color: var(--accent-2, #38bdf8); margin: 0 0 8px;
  border-bottom: 1px solid var(--line, #263145); padding-bottom: 5px;
}
#deck-help dl { margin: 0; display: grid; grid-template-columns: auto 1fr; gap: 6px 12px; }
#deck-help dt { text-align: right; font-size: 13px; color: var(--ink-dim, #9aa7bd); align-self: center; }
#deck-help dd { margin: 0; font-size: 14px; color: var(--ink-dim, #9aa7bd); align-self: center; }
#deck-help kbd {
  font-family: var(--font-mono, monospace); font-size: 12px; line-height: 1;
  color: var(--ink, #e8edf5); background: var(--bg-3, #1a2233);
  border: 1px solid var(--line, #263145); border-bottom-width: 2px;
  border-radius: 6px; padding: 3px 6px; white-space: nowrap;
}
#deck-help .hh-foot {
  margin-top: 20px; font-size: 12px; color: var(--ink-faint, #64748b);
  text-align: center;
}
/* subtle present-mode affordance: bottom-left "? 快捷键" */
#deck-help-hint {
  position: fixed; left: 16px; bottom: 14px; z-index: 100;
  font-family: var(--font-mono, monospace); font-size: 12px;
  color: var(--ink-faint, #64748b); background: var(--chrome-scrim, rgba(12,16,23,.55));
  border: 1px solid var(--line, #263145); border-radius: 999px;
  padding: 4px 10px; cursor: pointer; opacity: .72; transition: opacity .2s, color .2s;
  user-select: none;
}
#deck-help-hint:hover { opacity: 1; color: var(--accent, #f0b429); }
#deck-help-hint kbd {
  font-family: var(--font-mono, monospace); color: var(--accent, #f0b429); font-weight: 700;
}
html.editing #deck-help-hint, body.laser-on #deck-help-hint,
body.zhiyue-on #deck-help-hint { display: none; }
`;
document.head.appendChild(helpStyle);

const helpEl = document.createElement('div');
helpEl.id = 'deck-help';
helpEl.setAttribute('data-editor-chrome', 'skip');   // present-only aid; not persisted
const kb = (...keys) => keys.map(k => `<kbd>${k}</kbd>`).join(' / ');
helpEl.innerHTML = `
<div class="hh-card" role="dialog" aria-modal="true" aria-label="快捷键帮助">
  <h3>快捷键 · Keyboard Shortcuts</h3>
  <div class="hh-sub">${DECK_TITLE}</div>
  <div class="hh-cols">
    <div class="hh-group">
      <h4>演示 Present</h4>
      <dl>
        <dt>${kb('→', 'Space', 'PgDn')}</dt><dd>下一步 / 下一页 next step / slide</dd>
        <dt>${kb('←', 'PgUp')}</dt><dd>上一步 / 上一页 prev step / slide</dd>
        <dt>片段 fragment</dt><dd><code>class="fragment"</code> 逐步显示；全部显示后翻页</dd>
        <dt>${kb('Shift+→', 'Shift+←')}</dt><dd><b>整页跳</b> whole slide — 跳过本页剩余片段直奔下 / 上一页（Shift+点击、Shift+滚轮同理）</dd>
        <dt>快进 rush</dt><dd>连打 / 长按 <kbd>→</kbd> 或连点、连滚时<b>不放过渡动画</b>，直接落位；停手约 0.5s 后恢复正常观感</dd>
        <dt>${kb('Home', 'End')}</dt><dd>首页 / 末页</dd>
        <dt>${kb('F')}</dt><dd>全屏 fullscreen</dd>
        <dt>${kb('L')}</dt><dd>激光笔 laser（<b>工作笔</b>：红点同步给观众，左键点<b>正常交互</b>——聚焦 / 引文 / 图片 / 演示按钮；<b>右键翻页</b>，Shift+右键上一页）</dd>
        <dt>${kb('I')}</dt><dd>指月 zhiyue（<b>只指不点</b>：玉色光点，所有点击被吞掉，适合大范围扫视或把鼠标交给别人；右键仍翻页）</dd>
        <dt>${kb('Z')}</dt><dd>放大镜 magnifier（第三支指点工具；滚轮调倍率 1.5–6×，点击同样零交互）</dd>
        <dt>${kb('D')}</dt><dd>画笔标注 draw / annotate（<kbd>Ctrl/⌘+Z</kbd> 撤销）</dd>
        <dt>${kb('P')}</dt><dd>演讲者模式 presenter</dd>
        <dt>${kb('O', 'Esc')}</dt><dd>总览网格 overview grid</dd>
        <dt>${kb('G')}</dt><dd>跳转到第 N 页 jump to slide</dd>
        <dt>${kb('/')}</dt><dd>搜索标题 search titles</dd>
        <dt>${kb('X')}</dt><dd>切换切页动画 slide transition (fade/slide/zoom/none)</dd>
        <dt>${kb('B', '.', 'W')}</dt><dd>黑屏 / 白屏 blank screen (pause)</dd>
        <dt>滚轮 wheel</dt><dd>翻页 page（连滚=快进，冷却自动缩短；Shift+滚轮=整页跳；卡片弹出时改为缩放，放大镜开启时改为调倍率）</dd>
        <dt>点击 click</dt><dd><b>裸鼠标只翻页</b>（右半下一页 / 左半上一页；按钮、链接、<b>可点引文</b>仍然可点——点引文直接弹原文佐证，不必拿笔）。其余内容交互要拿起<b>激光笔 <kbd>L</kbd></b>：<b>要点</b>=聚焦高亮 · <b>图片</b>=放大成卡片</dd>
        <dt>右键 right-click</dt><dd>拿着指点工具时 = 下一页（Shift+右键 = 上一页；卡片开着时先关卡片）</dd>
        <dt>卡片内 in-card</dt><dd>滚轮缩放 · <kbd>Alt</kbd>+滚轮快挡 · 拖拽平移 · 双击 1×⇄2.5× · <kbd>0</kbd> 复位（<b>只有卡片弹出时才有缩放</b>）</dd>
        <dt>${kb('#N')}</dt><dd>深链跳转 deep-link</dd>
        <dt>${kb('⌫')}</dt><dd>返回跳转前的页 return from data-goto jump</dd>
      </dl>
    </div>
    <div class="hh-group">
      <h4>全局 Global</h4>
      <dl>
        <dt>${kb('E')}</dt><dd>编辑模式 edit</dd>
        <dt>${kb('T')}</dt><dd>切换主题 theme</dd>
        <dt>${kb('H', '?')}</dt><dd>本帮助 this help</dd>
      </dl>
      <h4 style="margin-top:16px">编辑 Edit</h4>
      <dl>
        <dt>${kb('→', 'PgDn')}</dt><dd>下一页</dd>
        <dt>${kb('←', 'PgUp')}</dt><dd>上一页</dd>
        <dt>${kb('Esc')}</dt><dd>退出编辑 exit</dd>
      </dl>
    </div>
  </div>
  <div class="hh-foot">
    主题 Themes：Dark-Tech · 清华紫 THU · 清华紫·夜 · Minimal　|
    编辑工具栏：＋Markdown ＋Image ＋HTML ＋备注 · 分页增删/复制/拖拽排序 · 导出/导入 JSON · 导出 HTML
  </div>
  <div class="hh-foot">按 <kbd>H</kbd> 或 <kbd>Esc</kbd> 关闭 · 点击空白处关闭</div>
</div>`;
document.body.appendChild(helpEl);
helpEl.addEventListener('click', (e) => {
  if (e.target === helpEl) { e.stopPropagation(); toggleHelp(false); }  // backdrop click closes
});

const helpHint = document.createElement('div');
helpHint.id = 'deck-help-hint';
helpHint.setAttribute('data-editor-chrome', 'skip');
helpHint.innerHTML = `<kbd>H</kbd> 快捷键`;
helpHint.addEventListener('click', (e) => { e.stopPropagation(); toggleHelp(true); });
document.body.appendChild(helpHint);

function toggleHelp(force) {
  helpOpen = (typeof force === 'boolean') ? force : !helpOpen;
  if (document.body.dataset.edit === '1') helpOpen = false;   // never in edit mode
  helpEl.classList.toggle('open', helpOpen);
}

// ===========================================================================
// OVERVIEW / 总览网格 ('o' or Esc)  — reveal.js-style thumbnail grid
// ---------------------------------------------------------------------------
// A scrollable grid of ALL slides as scaled-down live clones (reusing the
// presenter console's makePreview() DOM-snapshot technique — zero-dep, no
// iframe, file:// safe). The current slide is outlined; a keyboard cursor
// (arrows + Enter) or a click jumps to a slide and closes the overview.
// Present-mode only chrome: tagged data-editor-chrome so exportHtml() strips
// it, hidden while editing (html.editing rule), and independent of autofit
// (the real slides underneath are untouched). Built lazily on first open and
// re-rendered each open so highlight/cursor always reflect the live index.
let overviewOpen = false;
let overviewEl = null, ovGrid = null, ovSel = 0;

function buildOverview() {
  const style = document.createElement('style');
  style.setAttribute('data-editor-chrome', '1');   // stripped on export
  style.textContent = `
#deck-overview {
  position: fixed; inset: 0; z-index: 9996; display: none; overflow: auto;
  background: var(--bg-1, #0b0f16); font-family: var(--font-body, system-ui);
  padding: 62px 40px 64px; box-sizing: border-box;
}
#deck-overview.open { display: block; }
html.editing #deck-overview { display: none !important; }
#deck-overview .ov-head {
  position: fixed; top: 0; left: 0; right: 0; height: 52px; z-index: 2;
  display: flex; align-items: center; gap: 14px; padding: 0 26px; box-sizing: border-box;
  background: linear-gradient(var(--bg-1, #0b0f16) 60%, transparent);
}
#deck-overview .ov-title-main { font-family: var(--font-serif, Georgia, serif); font-size: 21px; color: #fff; }
#deck-overview .ov-sub {
  font-family: var(--font-mono, monospace); font-size: 11px; letter-spacing: .14em;
  text-transform: uppercase; color: var(--accent, #f0b429);
}
#deck-overview .ov-spacer { flex: 1 1 auto; }
#deck-overview .ov-tip { font-family: var(--font-mono, monospace); font-size: 11px; color: var(--ink-faint, #64748b); }
#deck-overview .ov-tip kbd {
  font-family: var(--font-mono, monospace); color: var(--ink, #e8edf5);
  background: var(--bg-3, #1a2233); border: 1px solid var(--line, #263145);
  border-radius: 5px; padding: 2px 5px;
}
#deck-overview .ov-grid {
  display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: 22px 20px; max-width: 1560px; margin: 0 auto;
}
#deck-overview .ov-cell {
  cursor: pointer; border-radius: 11px; padding: 6px;
  border: 2px solid transparent; transition: border-color .15s, transform .15s, background .15s;
}
#deck-overview .ov-cell:hover { transform: translateY(-2px); background: var(--bg-2, #121826); }
#deck-overview .ov-cell.is-sel { border-color: var(--accent-2, #38bdf8); }
#deck-overview .ov-cell.is-current .pv-box { outline: 2px solid var(--accent, #f0b429); outline-offset: -1px; }
#deck-overview .pv-box {
  position: relative; overflow: hidden; width: 100%; aspect-ratio: 16 / 9;
  border-radius: 7px; background: var(--bg-3, #0e131c); border: 1px solid var(--line, #263145);
}
#deck-overview .pv-stage { transform-origin: top left; position: absolute; overflow: hidden; }
#deck-overview .ov-cap { display: flex; align-items: baseline; gap: 8px; margin-top: 8px; padding: 0 3px; }
#deck-overview .ov-num { font-family: var(--font-mono, monospace); font-size: 12px; font-weight: 700; color: var(--accent, #f0b429); flex: 0 0 auto; }
#deck-overview .ov-cell.is-current .ov-num { color: #fff; }
#deck-overview .ov-title { font-size: 13px; color: var(--ink-dim, #9aa7bd); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
`;
  document.head.appendChild(style);

  const el = document.createElement('div');
  el.id = 'deck-overview';
  el.setAttribute('data-editor-chrome', '1');
  const head = document.createElement('div');
  head.className = 'ov-head';
  head.innerHTML = `<span class="ov-title-main">总览</span>`
    + `<span class="ov-sub">Overview</span><span class="ov-spacer"></span>`
    + `<span class="ov-tip"><kbd>↑↓←→</kbd> 选择 · <kbd>Enter</kbd> 跳转 · <kbd>O</kbd>/<kbd>Esc</kbd> 关闭</span>`;
  ovGrid = document.createElement('div');
  ovGrid.className = 'ov-grid';
  el.append(head, ovGrid);
  document.body.appendChild(el);
  overviewEl = el;
}

function renderOverview() {
  if (!ovGrid) return;
  ovGrid.innerHTML = '';
  slides.forEach((s, i) => {
    const cell = document.createElement('div');
    cell.className = 'ov-cell' + (i === idx ? ' is-current' : '');
    cell.dataset.i = String(i);
    const box = document.createElement('div');
    box.className = 'pv-box';
    const cap = document.createElement('div');
    cap.className = 'ov-cap';
    const num = document.createElement('span');
    num.className = 'ov-num'; num.textContent = String(i + 1);
    const title = document.createElement('span');
    title.className = 'ov-title'; title.textContent = s.dataset.title || '';
    cap.append(num, title);
    cell.append(box, cap);
    cell.addEventListener('click', () => ovJump(i));
    ovGrid.appendChild(cell);
  });
  ovSel = idx;
  // fill scaled previews AFTER layout so pv-box has real dimensions (aspect-ratio
  // resolves its height from the grid-computed width). rAF guarantees a layout pass.
  requestAnimationFrame(() => {
    if (!overviewOpen) return;
    slides.forEach((s, i) => {
      const box = ovGrid.children[i] && ovGrid.children[i].querySelector('.pv-box');
      if (box) makePreview(box, s);
    });
    ovSetSel(idx);
  });
}

function ovColumns() {
  const cells = ovGrid ? ovGrid.children : [];
  if (cells.length < 2) return 1;
  const t0 = cells[0].offsetTop; let c = 0;
  for (const cell of cells) { if (cell.offsetTop === t0) c++; else break; }
  return Math.max(1, c);
}
function ovSetSel(i) {
  if (!ovGrid || !ovGrid.children.length) return;
  ovSel = clamp(i);
  Array.from(ovGrid.children).forEach((c, k) => c.classList.toggle('is-sel', k === ovSel));
  const cur = ovGrid.children[ovSel];
  if (cur) cur.scrollIntoView({ block: 'nearest' });
}
function ovMove(delta) { ovSetSel(ovSel + delta); }
function ovJump(i) { toggleOverview(false); go(clamp(i)); }   // go(forward) resets frags

function toggleOverview(force) {
  if (document.body.dataset.edit === '1') return;   // never over the editor
  overviewOpen = (typeof force === 'boolean') ? force : !overviewOpen;
  if (overviewOpen && !overviewEl) buildOverview();
  if (overviewEl) overviewEl.classList.toggle('open', overviewOpen);
  if (overviewOpen) renderOverview();
}

// ===========================================================================
// PAUSE / 黑屏 ('b' / '.' = black, 'w' = white)  — reveal.js blank-screen
// ---------------------------------------------------------------------------
// A full-viewport opaque overlay so the room's attention returns to the
// speaker. Toggled with 'b'/'.' (black) or 'w' (white); any nav key or a click
// resumes. The blank state is mirrored to the audience window over the existing
// BroadcastChannel ('pause' message) so the projector blanks in lock-step.
// Present-mode chrome (data-editor-chrome, hidden while editing).
let pauseMode = null;          // null | 'black' | 'white'
let pauseEl = null;
function buildPause() {
  const style = document.createElement('style');
  style.setAttribute('data-editor-chrome', '1');
  style.textContent = `
#deck-pause { position: fixed; inset: 0; z-index: 10000; display: none; background: #000; }
#deck-pause.open { display: block; }
#deck-pause.is-white { background: #fff; }
html.editing #deck-pause { display: none !important; }
`;
  document.head.appendChild(style);
  const el = document.createElement('div');
  el.id = 'deck-pause';
  el.setAttribute('data-editor-chrome', '1');
  document.body.appendChild(el);
  pauseEl = el;
}
function setPause(mode) {
  mode = (mode === 'white' || mode === 'black') ? mode : null;
  if (pauseMode === mode) return;                 // no-op (also breaks remote echo loops)
  pauseMode = mode;
  if (mode && !pauseEl) buildPause();
  if (pauseEl) {
    pauseEl.classList.toggle('open', !!mode);
    pauseEl.classList.toggle('is-white', mode === 'white');
  }
  post({ type: 'pause', mode: mode || '' });      // mirror to audience (suppressed while applying remote)
}
function togglePause(mode) {
  if (document.body.dataset.edit === '1') return; // never blank while editing
  setPause(pauseMode === mode ? null : mode);     // same key toggles off; black↔white swaps
}

// ===========================================================================
// PRESENTER CONSOLE ('p') + AUDIENCE WINDOW (?audience) + cross-window SYNC
// ---------------------------------------------------------------------------
// Present-mode features only. All chrome is tagged data-editor-chrome="1" and
// built lazily, so exportHtml() (which strips [data-editor-chrome="1"]) never
// includes it. Zero-dep, file:// safe: sync degrades gracefully when cross-
// window messaging is unavailable (single-window console still fully works).
// ===========================================================================

// Audience window renders a clean present view and never opens a console.
const AUDIENCE = /(?:^|[?&])audience(?:=|&|$)/.test(location.search) ||
  location.hash === '#audience';

// ---- cross-window sync: BroadcastChannel with a localStorage-event fallback ----
// ONE channel carries a small typed protocol so the presenter/console and the
// audience window stay in lock-step. Message shape (JSON):
//   { src, t, type, ... }
//     src         random per-window id — a window IGNORES its own messages (echo guard)
//     t           Date.now() timestamp (also forces a distinct localStorage value)
//     type='nav'      { idx }              — active slide index (legacy: missing type ⇒ nav)
//     type='theme'    { theme }            — document.documentElement.dataset.theme value
//     type='laser'    { on, kind }        — pointer on/off; kind='laser'(红,工作笔)
//                                          | 'inert'(指月, 玉色, 点击惰性)
//     type='lasermove'{ x, y, a }          — pointer position: `a` = {p:childIndexPath,
//                                            fx, fy} content anchor (preferred),
//                                            x/y = fraction of the slide box (fallback)
//     type='spotlight'{ p }                — click-to-highlight target (path | null)
//     type='cite'     { spec }             — evidence card: source spec to open, '' = close
//     type='mag'      { on, k, x, y, a }   — 放大镜 lens: on/off, power, position
//     type='imgcard'  { p }                — enlarge THIS <img> (path) | null = close
//     type='imgzoom'  { k, tx, ty }        — the crop shown inside the open card
// BroadcastChannel never echoes to the sender and 'storage' only fires in OTHER
// windows, so cross-window loops can't form; the src check + applyingRemote flag
// are belt-and-braces so applying a remote update never rebroadcasts.
const SYNC_KEY = 'lcdeck-sync::' + DECK_ID;
const SRC_ID = Math.random().toString(36).slice(2) + Date.now().toString(36);
let bc = null;
try { bc = ('BroadcastChannel' in window) ? new BroadcastChannel('lcdeck::' + DECK_ID) : null; }
catch (_) { bc = null; }
let applyingRemote = false;   // guard so applying a remote update never rebroadcasts
function post(msg) {
  if (applyingRemote) return;
  const payload = JSON.stringify(Object.assign({ src: SRC_ID, t: Date.now() }, msg));
  if (bc) { try { bc.postMessage(payload); } catch (_) {} }
  try { localStorage.setItem(SYNC_KEY, payload); } catch (_) {}
}
function syncOut() { post({ type: 'nav', idx, frag: fragStep }); }
// Theme broadcast is invoked by editor.js's applyTheme via this global bridge
// (deck.js owns the channel; editor.js owns theme state). Suppressed while we are
// applying a remote theme so presenter⇄audience never ping-pong.
function broadcastTheme(theme) { post({ type: 'theme', theme: theme || '' }); }
window.__lcDeckBroadcastTheme = broadcastTheme;
function applyRemote(payload) {
  let d; try { d = JSON.parse(payload); } catch (_) { return; }
  if (!d || d.src === SRC_ID) return;              // ignore our own echo
  const type = d.type || 'nav';
  if (type === 'nav') {
    // carry BOTH the slide index and the fragment step so the audience reveals in
    // lockstep. When only the step changed (same slide) we apply frags without a
    // full render (no cross-fade); an index change renders with the incoming step.
    const tIdx = (typeof d.idx === 'number') ? clamp(d.idx) : idx;
    let tFrag = (typeof d.frag === 'number') ? d.frag : 0;
    tFrag = Math.max(0, Math.min(fragTotal(slides[tIdx]), tFrag));
    if (tIdx === idx && tFrag === fragStep) return;
    applyingRemote = true;
    if (tIdx !== idx) { idx = tIdx; fragStep = tFrag; render(); }   // post() suppressed by flag
    else { fragStep = tFrag; applyFrags(slides[idx], fragStep); }
    applyingRemote = false;
  } else if (type === 'theme') {
    const theme = d.theme || '';
    if ((document.documentElement.dataset.theme || '') === theme) return;
    applyingRemote = true;
    // Prefer editor.js's applyTheme (updates dropdown + persists); fall back to a
    // bare dataset write when the editor module isn't present.
    if (typeof window.__lcDeckApplyTheme === 'function') window.__lcDeckApplyTheme(theme);
    else document.documentElement.dataset.theme = theme;
    applyingRemote = false;
  } else if (type === 'laser') {
    showRemoteLaser(!!d.on, d.kind);
  } else if (type === 'lasermove') {
    moveRemoteLaser(d.x, d.y, d.a);
  } else if (type === 'mag') {
    // 放大镜: on/off + power, then position (anchor first, fraction as fallback)
    showRemoteMag(!!d.on, d.k);
    if (d.on) moveRemoteMag(d);
  } else if (type === 'imgcard') {
    // mirror the enlarged figure: resolve the same <img> by path, open it here
    applyingRemote = true;
    const s = slides[idx];
    const el = (Array.isArray(d.p) && s) ? pathEl(s, d.p) : null;
    if (el && el.tagName === 'IMG') openImgCard(el); else closeImgCard();
    applyingRemote = false;
  } else if (type === 'imgzoom') {
    // mirror the crop the presenter is showing inside the open card
    const host = openZoomHost();
    if (host && host._zoom && typeof d.k === 'number') {
      host._zoom.k = d.k; host._zoom.tx = d.tx || 0; host._zoom.ty = d.ty || 0;
      host._applyZoom(true);                    // quiet: never echo a zoom back
    }
  } else if (type === 'spotlight') {
    // mirror the presenter's click-to-highlight; resolved by element path so the
    // audience lights the same element even at a different window size
    applyingRemote = true;
    const target = Array.isArray(d.p) && slides[idx] ? pathEl(slides[idx], d.p) : null;
    setSpotlight(target, true);
    applyingRemote = false;
  } else if (type === 'cite') {
    // mirror the evidence card (open with the same source spec, or close)
    applyingRemote = true;
    const cite = d.spec ? citeBySpec(d.spec) : null;
    if (cite) openCitePop(cite); else closeCitePop();
    applyingRemote = false;
  } else if (type === 'pause') {
    // mirror the presenter's blank-screen state; setPause's post() is suppressed
    // by applyingRemote so this never echoes back.
    applyingRemote = true;
    setPause(d.mode || null);
    applyingRemote = false;
  } else if (type === 'draw' || type === 'drawlive' || type === 'drawall') {
    // Annotation sync. 'draw' = committed full slide state; 'drawlive' = the
    // in-progress stroke (live preview); 'drawall' = clear every slide. Keyed by
    // slide key (data-sid|idx) so it applies to the right slide regardless of the
    // audience's current index. Only re-render if it's the visible slide.
    applyingRemote = true;
    if (!drawEl) buildDraw();        // audience builds the overlay on first remote stroke
    if (type === 'drawall') { drawing = {}; curStroke = null; }
    else if (type === 'draw') {
      if (typeof d.key === 'string') drawing[d.key] = Array.isArray(d.strokes) ? d.strokes : [];
      if (d.key === curKey()) curStroke = null;
    } else if (type === 'drawlive') {
      // show the presenter's live stroke only while it targets THIS slide
      curStroke = (d.key === curKey() && d.stroke) ? d.stroke : curStroke;
    }
    if (type === 'drawall' || d.key === curKey()) renderStrokes();
    saveDrawings();
    applyingRemote = false;
  }
}
if (bc) bc.onmessage = (e) => applyRemote(e.data);
window.__deckApplyRemote = applyRemote;   // headless verification hook (peer-window sim)
window.addEventListener('storage', (e) => {
  if (e.key === SYNC_KEY && e.newValue) applyRemote(e.newValue);
});

// ---- persisted speaker notes: mirror editor.js's LS schema (read-only here) ----
// Prefer the edited text in localStorage (store.slides[sid].notes.text); fall back
// to the inline <aside class="notes"> (editor.js also restores persisted notes into
// that aside before we boot, so the inline read already reflects most edits).
function persistedNotes(slide) {
  const sid = slide && slide.dataset.sid;
  if (sid) {
    try {
      const raw = localStorage.getItem('lcdeck-edits::' + DECK_ID);
      if (raw) {
        const st = JSON.parse(raw);
        const t = st && st.slides && st.slides[sid] && st.slides[sid].notes
          && st.slides[sid].notes.text;
        if (typeof t === 'string' && t.trim()) return t;   // HTML string
      }
    } catch (_) {}
  }
  const aside = slide && slide.querySelector('aside.notes');
  if (aside) {
    const c = aside.cloneNode(true);
    c.querySelectorAll('.notes-handle, [data-editor-chrome]').forEach((n) => n.remove());
    return c.innerHTML;
  }
  return '';
}

// ---- scaled preview of a slide (DOM snapshot; no iframe) ----
// Contain-fit: scale the full-viewport clone to fit inside the (already laid-out)
// preview box, centered. Box heights come from the flex/grid layout, so the
// console never overflows the viewport.
function makePreview(box, slide, endLabel) {
  box.innerHTML = '';
  if (!slide) {
    box.classList.add('pv-empty');
    box.innerHTML = `<div class="pv-end">${endLabel || '— 结束 —'}</div>`;
    return;
  }
  box.classList.remove('pv-empty');
  const vw = window.innerWidth || 1280, vh = window.innerHeight || 720;
  const bw = box.clientWidth || 1, bh = box.clientHeight || 1;
  const scale = Math.min(bw / vw, bh / vh);
  const stage = document.createElement('div');
  stage.className = 'pv-stage';
  stage.style.width = vw + 'px';
  stage.style.height = vh + 'px';
  stage.style.transform = `scale(${scale})`;
  stage.style.left = Math.max(0, (bw - vw * scale) / 2) + 'px';
  stage.style.top = Math.max(0, (bh - vh * scale) / 2) + 'px';
  const clone = slide.cloneNode(true);
  clone.classList.add('active');            // force the visible/present layout
  clone.removeAttribute('data-sid');
  clone.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
  clone.querySelectorAll('[data-editor-chrome], .edit-overlay, aside.notes').forEach((n) => n.remove());
  clone.removeAttribute('id');
  stage.appendChild(clone);
  box.appendChild(stage);
}

// ---- presenter console overlay (built lazily on first 'p') ----
let presenterOpen = false;
let presenterEl = null;
let clockTimer = null, elapsedTimer = null;
let elapsedMs = 0, elapsedRunning = false, elapsedAnchor = 0;

function buildPresenter() {
  const style = document.createElement('style');
  style.setAttribute('data-editor-chrome', '1');
  style.textContent = `
#deck-presenter {
  position: fixed; inset: 0; z-index: 9990; display: none;
  grid-template-columns: 1.55fr 1fr; grid-template-rows: minmax(0, 1fr) auto;
  gap: 18px; padding: 20px; box-sizing: border-box;
  background: var(--bg-1, #0b0f16); color: var(--ink, #e8edf5);
  font-family: var(--font-body, system-ui);
}
#deck-presenter.open { display: grid; }
html.editing #deck-presenter { display: none !important; }
/* ---- LIVE current panel -------------------------------------------------
   The "current" panel is a FRAME, not a preview: the real .slide keeps its
   full-viewport layout box (so autofit / line breaks / knobs measure exactly
   what the audience window measures) and is only scaled+translated into the
   frame with a transform. Same DOM, same renderer, same fragment state =>
   nothing to drift. The transform is applied to EVERY slide so an outgoing
   slide cross-fades inside the frame instead of flashing at full size. */
html.presenting section.slide {
  /* !important + a fade-only transition: the slide/zoom transition rules
     ([data-transition-mode=…] .slide.deck-entering) are more specific and would
     otherwise fly the page across the screen at FULL size inside the console.
     The audience window has no .presenting class, so it still gets the real
     transition — the console just cross-fades in place. */
  transform: translate(var(--pp-x, 0px), var(--pp-y, 0px)) scale(var(--pp-s, 1)) !important;
  transition: opacity .28s ease !important;
  transform-origin: top left;
  z-index: 9991;
  box-shadow: 0 0 0 1px var(--line, #263145), 0 20px 60px rgba(0,0,0,.6);
}
html.presenting #deck-draw {
  transform: translate(var(--pp-x, 0px), var(--pp-y, 0px)) scale(var(--pp-s, 1));
  transform-origin: top left;
  z-index: 9992;
}
html.presenting #deck-presenter .pp-current .pv-box { background: transparent; }
/* Leaving the console must SNAP back to fullscreen: without this the base
   'transform .35s' transition animates a zoom-out, and a nav that lands mid-
   animation leaves the slide parked at an arbitrary scale. */
html.pp-settling section.slide,
html.pp-settling #deck-draw { transition: none !important; }
/* belt-and-braces: editing must never inherit the console's scaled-down stage */
html.editing.presenting section.slide,
html.editing.presenting #deck-draw { transform: none !important; }
#deck-presenter .pp-panel {
  background: var(--bg-2, #121826); border: 1px solid var(--line, #263145);
  border-radius: 14px; padding: 12px 14px; min-height: 0; overflow: hidden;
  display: flex; flex-direction: column;
}
#deck-presenter .pp-label {
  font-family: var(--font-mono, monospace); font-size: 11px; letter-spacing: .14em;
  text-transform: uppercase; color: var(--accent, #f0b429); margin-bottom: 8px;
  display: flex; justify-content: space-between; align-items: baseline; flex: 0 0 auto;
}
#deck-presenter .pp-current { grid-row: 1 / 2; grid-column: 1 / 2; }
#deck-presenter .pp-right { grid-row: 1 / 2; grid-column: 2 / 3; display: flex; flex-direction: column; gap: 18px; min-height: 0; }
#deck-presenter .pp-next { flex: 0 0 42%; }
#deck-presenter .pp-notes { flex: 1 1 auto; min-height: 0; }
#deck-presenter .pp-bar { grid-row: 2 / 3; grid-column: 1 / 3; flex-direction: row; align-items: center; gap: 14px; flex-wrap: wrap; }
#deck-presenter .pv-box {
  flex: 1 1 auto; width: 100%; min-height: 0;
  background: var(--bg-3, #0e131c); border: 1px solid var(--line, #263145);
  border-radius: 8px; overflow: hidden; position: relative;
}
#deck-presenter .pv-stage { transform-origin: top left; position: absolute; overflow: hidden; }
#deck-presenter .pv-box.pv-empty { display: flex; align-items: center; justify-content: center; }
#deck-presenter .pv-end { font-family: var(--font-serif, Georgia, serif); font-size: 24px; color: var(--ink-dim, #9aa7bd); }
#deck-presenter .pp-notes .notes-body,
#deck-presenter .pp-notesbody {
  overflow: auto; font-size: 21px; line-height: 1.65; color: var(--ink, #e8edf5);
  font-family: var(--font-serif, Georgia, serif); flex: 1 1 auto; min-height: 0;
  padding-right: 6px;
}
#deck-presenter .pp-notesbody:empty::before,
#deck-presenter .pp-notesbody.empty::before {
  content: '（本页无备注）'; color: var(--ink-faint, #64748b);
  font-style: italic; font-size: 16px;
}
#deck-presenter .pp-timer { font-family: var(--font-mono, monospace); font-size: 40px; font-weight: 700; color: #fff; letter-spacing: .03em; }
#deck-presenter .pp-clock { font-family: var(--font-mono, monospace); font-size: 22px; color: var(--accent-2, #38bdf8); }
#deck-presenter .pp-count { font-family: var(--font-mono, monospace); font-size: 22px; color: var(--ink-dim, #9aa7bd); }
#deck-presenter .pp-count b { color: #fff; font-size: 28px; }
#deck-presenter button {
  font: inherit; font-size: 14px; cursor: pointer; color: var(--ink, #e8edf5);
  background: var(--bg-3, #1a2233); border: 1px solid var(--line, #263145);
  border-bottom-width: 2px; border-radius: 8px; padding: 7px 13px;
}
#deck-presenter button:hover { color: var(--accent, #f0b429); border-color: var(--accent, #f0b429); }
#deck-presenter button.pp-primary { color: #08121f; background: var(--accent, #f0b429); border-color: var(--accent, #f0b429); font-weight: 700; }
#deck-presenter .pp-spacer { flex: 1 1 auto; }
#deck-presenter .pp-hint { font-size: 11px; color: var(--ink-faint, #64748b); max-width: 320px; }
`;
  document.head.appendChild(style);

  const el = document.createElement('div');
  el.id = 'deck-presenter';
  el.setAttribute('data-editor-chrome', '1');   // stripped on export
  el.innerHTML = `
    <div class="pp-panel pp-current">
      <div class="pp-label"><span>当前 · Current（实时 live）</span><span class="pp-count" id="pp-count"></span></div>
      <div class="pv-box" id="pp-current-pv"></div>
    </div>
    <div class="pp-right">
      <div class="pp-panel pp-next">
        <div class="pp-label"><span id="pp-next-label">下一页 · Next</span></div>
        <div class="pv-box" id="pp-next-pv"></div>
      </div>
      <div class="pp-panel pp-notes">
        <div class="pp-label"><span>备注 · Speaker Notes</span></div>
        <div class="pp-notesbody" id="pp-notes"></div>
      </div>
    </div>
    <div class="pp-panel pp-bar">
      <span class="pp-timer" id="pp-timer">00:00</span>
      <button id="pp-start" class="pp-primary">▶ 开始</button>
      <button id="pp-reset">⟲ 重置</button>
      <span class="pp-clock" id="pp-clock">--:--</span>
      <span class="pp-spacer"></span>
      <button id="pp-prev">← 上一页</button>
      <button id="pp-next-btn">下一页 →</button>
      <button id="pp-audience">🔗 打开观众窗口</button>
      <button id="pp-close">✕ 关闭 (p)</button>
      <span class="pp-hint">同源 http 下双窗口自动同步；file:// 可能不同步，建议用本地服务。</span>
    </div>`;
  document.body.appendChild(el);
  presenterEl = el;

  el.querySelector('#pp-prev').addEventListener('click', () => prev());
  el.querySelector('#pp-next-btn').addEventListener('click', () => next());
  el.querySelector('#pp-close').addEventListener('click', () => togglePresenter(false));
  el.querySelector('#pp-audience').addEventListener('click', openAudience);
  el.querySelector('#pp-start').addEventListener('click', toggleElapsed);
  el.querySelector('#pp-reset').addEventListener('click', resetElapsed);
}

function fmt(ms) {
  const s = Math.floor(ms / 1000);
  const hh = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60), ss = s % 60;
  const p2 = (n) => String(n).padStart(2, '0');
  return (hh > 0 ? p2(hh) + ':' : '') + p2(mm) + ':' + p2(ss);
}
function curElapsed() { return elapsedMs + (elapsedRunning ? (performance.now() - elapsedAnchor) : 0); }
function tickElapsed() {
  const t = presenterEl && presenterEl.querySelector('#pp-timer');
  if (t) t.textContent = fmt(curElapsed());
}
function toggleElapsed() {
  const btn = presenterEl.querySelector('#pp-start');
  if (elapsedRunning) {
    elapsedMs = curElapsed(); elapsedRunning = false;
    btn.textContent = '▶ 继续'; btn.classList.add('pp-primary');
  } else {
    elapsedAnchor = performance.now(); elapsedRunning = true;
    btn.textContent = '⏸ 暂停'; btn.classList.remove('pp-primary');
  }
  tickElapsed();
}
function resetElapsed() {
  elapsedMs = 0; elapsedRunning = false; elapsedAnchor = 0;
  const btn = presenterEl.querySelector('#pp-start');
  if (btn) { btn.textContent = '▶ 开始'; btn.classList.add('pp-primary'); }
  tickElapsed();
}
function tickClock() {
  const c = presenterEl && presenterEl.querySelector('#pp-clock');
  if (!c) return;
  const d = new Date();
  c.textContent = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

// ---- place the LIVE slide inside the console's "current" frame -------------
// Slides keep their full-viewport layout box; we only compute a contain-fit
// transform (same math as makePreview, but applied to the real element instead
// of a clone) and publish it as CSS vars. Called on open, on nav, and on resize.
function updatePresenterStage() {
  const root = document.documentElement;
  if (!presenterOpen || !presenterEl) {
    if (root.classList.contains('presenting')) {
      // snap (no transition) back to the fullscreen stage, then restore transitions
      root.classList.add('pp-settling');
      setTimeout(() => root.classList.remove('pp-settling'), 120);
    }
    root.classList.remove('presenting');
    root.style.removeProperty('--pp-x');
    root.style.removeProperty('--pp-y');
    root.style.removeProperty('--pp-s');
    return;
  }
  const box = presenterEl.querySelector('#pp-current-pv');
  if (!box) return;
  const r = box.getBoundingClientRect();
  const vw = window.innerWidth || 1280, vh = window.innerHeight || 720;
  if (r.width < 2 || r.height < 2) return;          // grid not laid out yet
  const s = Math.min(r.width / vw, r.height / vh);
  root.style.setProperty('--pp-s', s.toFixed(5));
  root.style.setProperty('--pp-x', (r.left + (r.width - vw * s) / 2).toFixed(2) + 'px');
  root.style.setProperty('--pp-y', (r.top + (r.height - vh * s) / 2).toFixed(2) + 'px');
  root.classList.add('presenting');
}

// The on-screen rect of the slide the audience is looking at. Equals the viewport
// in a normal window, and the console frame while presenting — every pointer
// mapping (laser, drawing, half-click nav) normalizes against THIS, so a gesture
// made inside the shrunken frame lands on the same content on the projector.
function slideViewRect() {
  const s = slides[idx];
  const r = s && s.getBoundingClientRect();
  if (r && r.width > 2 && r.height > 2) return r;
  return { left: 0, top: 0, width: window.innerWidth || 1, height: window.innerHeight || 1 };
}
window.__deckSlideViewRect = slideViewRect;   // headless verification hook
window.__deckElPath = elPath;                 // editor.js (透视眼/批注) speaks the same address
window.__deckPathEl = pathEl;

function renderPresenter() {
  if (!presenterEl) return;
  // NO clone of the current slide: the real one is transformed into the frame.
  makePreview(presenterEl.querySelector('#pp-next-pv'), slides[idx + 1] || null, '— 结束 —');
  updatePresenterStage();
  const notes = presenterEl.querySelector('#pp-notes');
  const html = persistedNotes(slides[idx]);
  notes.innerHTML = html || '';
  notes.classList.toggle('empty', !html);
  notes.scrollTop = 0;
  const cnt = presenterEl.querySelector('#pp-count');
  const total = fragTotal(slides[idx]);
  if (cnt) cnt.innerHTML = `<b>${idx + 1}</b> / ${slides.length}`
    + (total ? ` <span style="color:var(--accent-2)">· 动画 ${fragStep}/${total}</span>` : '');
  // Next-panel hint: when more fragments remain on THIS slide, the next '→' reveals
  // an animation rather than turning the page. The current frame needs no work —
  // it IS the live slide, fragments and all.
  const nextLbl = presenterEl.querySelector('#pp-next-label');
  if (nextLbl) nextLbl.textContent = (fragStep < total) ? '▸ 下一步 · 动画' : '下一页 · Next';
}

function openAudience() {
  const base = location.href.split('#')[0].split('?')[0];
  const url = base + '?audience=1#' + (idx + 1);
  const w = window.open(url, 'lcdeck-audience::' + DECK_ID);
  syncOut();                       // push current index so a fresh window catches up
  if (w) { try { w.focus(); } catch (_) {} }
}

function togglePresenter(force) {
  if (AUDIENCE) return;            // audience window never shows a console
  presenterOpen = (typeof force === 'boolean') ? force : !presenterOpen;
  if (document.body.dataset.edit === '1') presenterOpen = false;
  if (presenterOpen && !presenterEl) buildPresenter();
  if (presenterEl) presenterEl.classList.toggle('open', presenterOpen);
  if (presenterOpen) {
    renderPresenter();
    // the grid needs one frame before #pp-current-pv has a real rect
    requestAnimationFrame(updatePresenterStage);
    tickClock(); tickElapsed();
    clockTimer = setInterval(tickClock, 1000);
    elapsedTimer = setInterval(tickElapsed, 250);
  } else {
    updatePresenterStage();          // drops html.presenting + the transform vars
    clearInterval(clockTimer); clearInterval(elapsedTimer);
    clockTimer = elapsedTimer = null;
  }
}

// Esc closes the console (present-mode only; arrows still navigate while open).
// editor.js calls __lcDeckExitPresenter() before entering edit mode so the
// editor never inherits the console's scaled stage.
window.__lcDeckExitPresenter = () => togglePresenter(false);
window.__lcDeckTogglePresenter = togglePresenter;
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && presenterOpen && document.body.dataset.edit !== '1') {
    e.preventDefault(); e.stopPropagation(); togglePresenter(false);
  }
});
window.addEventListener('resize', () => { if (presenterOpen) renderPresenter(); if (overviewOpen) renderOverview(); });

// ===========================================================================
// JUMP-TO-SLIDE + SEARCH PALETTE ('g' = jump, '/' = search)
// ---------------------------------------------------------------------------
// A tiny centered input. In 'jump' mode a number + Enter jumps to that slide
// (go(n-1)). In 'search' mode, typing filters slides by data-title (case-
// insensitive, with a visible-text fallback) and shows a short results list;
// ↑/↓ pick, Enter jumps, Esc closes. Reuses go() for navigation. Present-mode
// chrome (data-editor-chrome so exportHtml() strips it; hidden while editing via
// html.editing). Precedence is enforced in the keydown handler (help/overview/
// pause/edit take priority; '?' help lists both keys). The <input>'s own keydown
// handler owns all keys while open and stopPropagation()s so nav never fires.
let paletteOpen = false, paletteMode = null;
let paletteEl = null, palInput = null, palResults = null;
let palMatches = [], palSel = 0;

function buildPalette() {
  const style = document.createElement('style');
  style.setAttribute('data-editor-chrome', '1');   // stripped on export
  style.textContent = `
#deck-palette {
  position: fixed; inset: 0; z-index: 9999; display: none;
  align-items: flex-start; justify-content: center;
  background: rgba(4,7,12,.5); backdrop-filter: blur(3px);
  font-family: var(--font-body, system-ui);
}
#deck-palette.open { display: flex; }
html.editing #deck-palette { display: none !important; }
#deck-palette .pl-card {
  margin-top: 16vh; width: min(560px, 92vw);
  background: var(--bg-2, #121826); color: var(--ink, #e8edf5);
  border: 1px solid var(--line, #263145); border-radius: 14px;
  box-shadow: 0 24px 70px rgba(0,0,0,.55); padding: 14px 16px 12px;
}
#deck-palette .pl-input {
  width: 100%; box-sizing: border-box; font: inherit; font-size: 22px;
  color: var(--ink, #e8edf5); background: var(--bg-3, #1a2233);
  border: 1px solid var(--line, #263145); border-radius: 10px;
  padding: 10px 14px; outline: none;
}
#deck-palette .pl-input:focus { border-color: var(--accent, #f0b429); }
#deck-palette .pl-hint {
  font-family: var(--font-mono, monospace); font-size: 11px; letter-spacing: .06em;
  color: var(--ink-faint, #64748b); margin: 8px 2px 0;
}
#deck-palette .pl-hint kbd {
  font-family: var(--font-mono, monospace); color: var(--ink, #e8edf5);
  background: var(--bg-3, #1a2233); border: 1px solid var(--line, #263145);
  border-radius: 5px; padding: 2px 5px;
}
#deck-palette .pl-results { list-style: none; margin: 10px 0 0; padding: 0; max-height: 46vh; overflow: auto; }
#deck-palette .pl-item {
  display: flex; align-items: baseline; gap: 10px; padding: 8px 10px;
  border-radius: 8px; cursor: pointer; color: var(--ink-dim, #9aa7bd);
}
#deck-palette .pl-item:hover { background: var(--bg-3, #1a2233); }
#deck-palette .pl-item.is-sel { background: var(--bg-3, #1a2233); color: var(--ink, #e8edf5); outline: 1px solid var(--accent-2, #38bdf8); }
#deck-palette .pl-num { font-family: var(--font-mono, monospace); font-size: 13px; font-weight: 700; color: var(--accent, #f0b429); flex: 0 0 auto; }
#deck-palette .pl-title { font-size: 15px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
#deck-palette .pl-empty { padding: 10px; font-size: 14px; color: var(--ink-faint, #64748b); font-style: italic; }
`;
  document.head.appendChild(style);

  const el = document.createElement('div');
  el.id = 'deck-palette';
  el.setAttribute('data-editor-chrome', '1');
  el.innerHTML = `
    <div class="pl-card" role="dialog" aria-modal="true" aria-label="跳转 / 搜索">
      <input class="pl-input" id="pl-input" type="text" autocomplete="off"
             spellcheck="false" aria-label="jump or search" />
      <ul class="pl-results" id="pl-results"></ul>
      <div class="pl-hint" id="pl-hint"></div>
    </div>`;
  document.body.appendChild(el);
  paletteEl = el;
  palInput = el.querySelector('#pl-input');
  palResults = el.querySelector('#pl-results');

  el.addEventListener('click', (e) => { if (e.target === el) closePalette(); });   // backdrop closes
  // the input owns ALL keys while the palette is open (stopPropagation => no nav behind it)
  palInput.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); closePalette(); return; }
    if (paletteMode === 'jump') {
      if (e.key === 'Enter') {
        e.preventDefault();
        const n = parseInt(palInput.value.trim(), 10);
        if (Number.isFinite(n)) go(clamp(n - 1));
        closePalette();
      }
      return;
    }
    // search mode
    if (e.key === 'ArrowDown') { e.preventDefault(); palMove(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); palMove(-1); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      const m = palMatches[palSel];
      if (m) { go(m.i); closePalette(); }
    }
  });
  palInput.addEventListener('input', () => { if (paletteMode === 'search') renderResults(); });
}

function renderResults() {
  const q = palInput.value.trim().toLowerCase();
  // primary: match slide title; fallback: any visible text on the slide.
  palMatches = [];
  slides.forEach((s, i) => {
    const title = (s.dataset.title || '').toLowerCase();
    if (!q || title.includes(q) || (s.textContent || '').toLowerCase().includes(q)) {
      palMatches.push({ i, title: s.dataset.title || `Slide ${i + 1}` });
    }
  });
  palMatches = palMatches.slice(0, 12);
  palSel = 0;
  palResults.innerHTML = '';
  if (!palMatches.length) {
    const li = document.createElement('li');
    li.className = 'pl-empty'; li.textContent = '无匹配 · no matches';
    palResults.appendChild(li);
    return;
  }
  palMatches.forEach((m, k) => {
    const li = document.createElement('li');
    li.className = 'pl-item' + (k === palSel ? ' is-sel' : '');
    li.innerHTML = `<span class="pl-num">${m.i + 1}</span><span class="pl-title"></span>`;
    li.querySelector('.pl-title').textContent = m.title;
    li.addEventListener('click', () => { go(m.i); closePalette(); });
    palResults.appendChild(li);
  });
}
function palMove(delta) {
  if (!palMatches.length) return;
  palSel = Math.max(0, Math.min(palMatches.length - 1, palSel + delta));
  Array.from(palResults.children).forEach((c, k) => c.classList.toggle('is-sel', k === palSel));
  const cur = palResults.children[palSel];
  if (cur && cur.scrollIntoView) cur.scrollIntoView({ block: 'nearest' });
}
function openPalette(mode) {
  if (document.body.dataset.edit === '1') return;   // never over the editor
  if (!paletteEl) buildPalette();
  paletteMode = mode; paletteOpen = true;
  paletteEl.classList.add('open');
  palInput.value = '';
  palInput.placeholder = (mode === 'jump')
    ? `跳转到第 N 页 (1–${slides.length}) · jump to slide`
    : '搜索标题 · search titles…';
  paletteEl.querySelector('#pl-hint').innerHTML = (mode === 'jump')
    ? `<kbd>Enter</kbd> 跳转 · <kbd>Esc</kbd> 关闭`
    : `<kbd>↑</kbd><kbd>↓</kbd> 选择 · <kbd>Enter</kbd> 跳转 · <kbd>Esc</kbd> 关闭`;
  palResults.style.display = (mode === 'search') ? '' : 'none';
  palMatches = []; palSel = 0;
  if (mode === 'search') renderResults(); else palResults.innerHTML = '';
  palInput.focus();
}
function closePalette() {
  paletteOpen = false; paletteMode = null;
  if (paletteEl) paletteEl.classList.remove('open');
  if (palInput) palInput.blur();
}

// ===========================================================================
// TOUCH SWIPE — horizontal swipe navigates (left = next, right = prev)
// ---------------------------------------------------------------------------
// touchstart/touchend (passive) record the gesture. A swipe navigates only when
// it clears ~40px horizontally AND is more horizontal than vertical, so a
// vertical drag to scroll a tall html block still scrolls. Ignored while editing
// or when any overlay owns the screen; a swipe over a blanked screen resumes.
// The existing click-half nav is untouched (a tap fires 'click', not a swipe).
let touchX = 0, touchY = 0, touchActive = false;
window.addEventListener('touchstart', (e) => {
  if (!e.touches || e.touches.length !== 1) { touchActive = false; return; }
  touchActive = true;
  touchX = e.touches[0].clientX; touchY = e.touches[0].clientY;
}, { passive: true });
window.addEventListener('touchend', (e) => {
  if (!touchActive) return;
  touchActive = false;
  if (document.body.dataset.edit === '1') return;        // no swipe-nav while editing
  if (overviewOpen || helpOpen || paletteOpen || presenterOpen) return;
  if (pauseMode) { setPause(null); return; }             // blanked: a swipe resumes
  const t = e.changedTouches && e.changedTouches[0];
  if (!t) return;
  const dx = t.clientX - touchX, dy = t.clientY - touchY;
  if (Math.abs(dx) < 40) return;                          // below swipe threshold
  if (Math.abs(dx) < Math.abs(dy) * 1.2) return;          // mostly vertical => let it scroll
  (dx < 0) ? next() : prev();                             // swipe left => next, right => prev
}, { passive: true });

// ===========================================================================
// DRAWING / ANNOTATION overlay ('d')  — Slidev-style native freehand layer
// ---------------------------------------------------------------------------
// A single fixed full-viewport <svg> sits above the active slide. Strokes are
// stored PER-SLIDE (keyed by data-sid, falling back to index) and always stay
// VISIBLE — pressing 'd' only toggles the drawing TOOLS (toolbar + pointer
// capture), reveal.js/Slidev parity. The overlay uses a 0..1000 viewBox with
// preserveAspectRatio=none so a NORMALIZED coord (clientX/innerWidth*1000)
// maps to the same spot regardless of window size or autofit zoom (zoom scales
// slide CONTENT, not the viewport) — this is why strokes line up across the
// presenter and #audience windows. vector-effect=non-scaling-stroke keeps line
// widths constant in px despite the non-uniform viewBox stretch.
// Strokes broadcast over the EXISTING per-deck BroadcastChannel so the
// audience window mirrors annotations live; echo-guarded via applyingRemote.
// Present-mode chrome (data-editor-chrome="1") => exportHtml() strips it.
// Optional persistence in localStorage under a DISTINCT key (separate from the
// editor store) so annotations survive reload.
const SVGNS = 'http://www.w3.org/2000/svg';
const DRAW_TOOLS = ['pen', 'highlighter', 'arrow', 'rect', 'ellipse', 'eraser'];
const DRAW_COLORS = ['#f0b429', '#f87171', '#38bdf8', '#34d399', '#ffffff'];
const DRAW_LS_KEY = 'lcdeck-drawings::' + DECK_ID;

let drawOn = false;                 // are the TOOLS active (capture + toolbar)?
let drawTool = 'pen';
let drawColor = DRAW_COLORS[0];
let drawing = {};                   // { slideKey : [ stroke, ... ] }  in-memory model
let curStroke = null;               // stroke being drawn right now
let drawEl = null, toolsEl = null;  // <svg> overlay + toolbar
let lastLiveSend = 0;

function slideKey(i) {
  const s = slides[i];
  return (s && s.dataset.sid) ? s.dataset.sid : ('idx-' + i);
}
function curKey() { return slideKey(idx); }
function strokesFor(key) { return drawing[key] || (drawing[key] = []); }

// ---- persistence (best-effort; distinct key, never touches the editor store) ----
function loadDrawings() {
  try {
    const raw = localStorage.getItem(DRAW_LS_KEY);
    if (raw) { const d = JSON.parse(raw); if (d && typeof d === 'object') drawing = d; }
  } catch (_) {}
}
let saveTimer = null;
function saveDrawings() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try { localStorage.setItem(DRAW_LS_KEY, JSON.stringify(drawing)); } catch (_) {}
  }, 300);
}

// ---- overlay + toolbar construction (lazy, once) ----
function buildDraw() {
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.id = 'deck-draw';
  svg.setAttribute('viewBox', '0 0 1000 1000');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('data-editor-chrome', '1');   // stripped on export
  // arrowhead marker (colour set per-stroke via marker on a group is fiddly; we
  // instead draw an explicit polygon head so colour always matches the line).
  document.body.appendChild(svg);
  drawEl = svg;

  const bar = document.createElement('div');
  bar.id = 'deck-draw-tools';
  bar.setAttribute('data-editor-chrome', '1');
  const toolLabel = { pen: '✎ 笔', highlighter: '⍟ 荧光', arrow: '↗ 箭头', rect: '▭ 矩形', ellipse: '◯ 椭圆', eraser: '⌫ 橡皮' };
  const btns = DRAW_TOOLS.map(t =>
    `<button class="dt-btn dt-tool" data-tool="${t}" title="${t}">${toolLabel[t]}</button>`).join('');
  const sw = DRAW_COLORS.map(c =>
    `<button class="dt-btn dt-swatch" data-color="${c}" style="background:${c}" title="${c}"></button>`).join('');
  bar.innerHTML =
    `<span class="dt-label">绘图</span>${btns}` +
    `<span class="dt-sep"></span>${sw}` +
    `<span class="dt-sep"></span>` +
    `<button class="dt-btn dt-clear" title="清除本页 clear slide">🗑 本页</button>` +
    `<button class="dt-btn dt-clearall" title="清除全部 clear all">✖ 全部</button>` +
    `<button class="dt-btn dt-undo" title="撤销 undo (Ctrl/Cmd+Z)">↶</button>`;
  document.body.appendChild(bar);
  toolsEl = bar;

  bar.querySelectorAll('.dt-tool').forEach(b =>
    b.addEventListener('click', () => setTool(b.dataset.tool)));
  bar.querySelectorAll('.dt-swatch').forEach(b =>
    b.addEventListener('click', () => setColor(b.dataset.color)));
  bar.querySelector('.dt-clear').addEventListener('click', () => clearSlide());
  bar.querySelector('.dt-clearall').addEventListener('click', () => clearAll());
  bar.querySelector('.dt-undo').addEventListener('click', () => undoStroke());

  svg.addEventListener('pointerdown', drawPointerDown);
  svg.addEventListener('pointermove', drawPointerMove);
  svg.addEventListener('pointerup', drawPointerUp);
  svg.addEventListener('pointercancel', drawPointerUp);
  syncToolbar();
}

function syncToolbar() {
  if (!toolsEl) return;
  toolsEl.querySelectorAll('.dt-tool').forEach(b =>
    b.classList.toggle('is-active', b.dataset.tool === drawTool));
  toolsEl.querySelectorAll('.dt-swatch').forEach(b =>
    b.classList.toggle('is-active', b.dataset.color === drawColor));
}
function setTool(t) {
  if (!DRAW_TOOLS.includes(t)) return;
  drawTool = t;
  if (drawEl) drawEl.classList.toggle('tool-eraser', t === 'eraser');
  syncToolbar();
}
function setColor(c) { drawColor = c; syncToolbar(); }

// ---- coordinate mapping: client px -> normalized viewBox (0..1000) ----
// Normalized against the SLIDE's on-screen rect (== the viewport in a normal
// window, == the console's live frame while presenting), so strokes drawn in the
// presenter console land on the same content in the audience window.
function toVB(e) {
  const r = slideViewRect();
  const cl = (v) => Math.max(0, Math.min(1000, v));
  return {
    x: +cl(((e.clientX - r.left) / (r.width || 1)) * 1000).toFixed(2),
    y: +cl(((e.clientY - r.top) / (r.height || 1)) * 1000).toFixed(2),
  };
}

// ---- render one stroke to an SVG node ----
function strokeNode(st) {
  const stroke = st.color || '#f0b429';
  if (st.tool === 'rect' || st.tool === 'ellipse') {
    const [a, b] = st.pts;
    if (!a || !b) return null;
    const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
    const w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y);
    const el = document.createElementNS(SVGNS, st.tool === 'rect' ? 'rect' : 'ellipse');
    if (st.tool === 'rect') { el.setAttribute('x', x); el.setAttribute('y', y); el.setAttribute('width', w); el.setAttribute('height', h); }
    else { el.setAttribute('cx', x + w / 2); el.setAttribute('cy', y + h / 2); el.setAttribute('rx', w / 2); el.setAttribute('ry', h / 2); }
    el.setAttribute('fill', 'none'); el.setAttribute('stroke', stroke);
    el.setAttribute('stroke-width', 3); el.setAttribute('vector-effect', 'non-scaling-stroke');
    return el;
  }
  if (st.tool === 'arrow') {
    const [a, b] = st.pts;
    if (!a || !b) return null;
    const g = document.createElementNS(SVGNS, 'g');
    const line = document.createElementNS(SVGNS, 'line');
    line.setAttribute('x1', a.x); line.setAttribute('y1', a.y);
    line.setAttribute('x2', b.x); line.setAttribute('y2', b.y);
    line.setAttribute('stroke', stroke); line.setAttribute('stroke-width', 4);
    line.setAttribute('stroke-linecap', 'round'); line.setAttribute('vector-effect', 'non-scaling-stroke');
    g.appendChild(line);
    // arrowhead in viewBox units (scaled by the line's angle)
    const ang = Math.atan2(b.y - a.y, b.x - a.x);
    const L = 22, spread = 0.42;
    const hx1 = b.x - L * Math.cos(ang - spread), hy1 = b.y - L * Math.sin(ang - spread);
    const hx2 = b.x - L * Math.cos(ang + spread), hy2 = b.y - L * Math.sin(ang + spread);
    const head = document.createElementNS(SVGNS, 'polygon');
    head.setAttribute('points', `${b.x},${b.y} ${hx1},${hy1} ${hx2},${hy2}`);
    head.setAttribute('fill', stroke);
    g.appendChild(head);
    return g;
  }
  // pen / highlighter: freehand path
  const pts = st.pts || [];
  if (!pts.length) return null;
  const d = pts.map((p, i) => (i ? 'L' : 'M') + p.x + ' ' + p.y).join(' ');
  const path = document.createElementNS(SVGNS, 'path');
  path.setAttribute('d', d);
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', stroke);
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  path.setAttribute('vector-effect', 'non-scaling-stroke');
  if (st.tool === 'highlighter') { path.setAttribute('stroke-width', 18); path.setAttribute('stroke-opacity', '0.38'); }
  else path.setAttribute('stroke-width', 4);
  return path;
}

// ---- (re)render all strokes for the active slide + any live stroke ----
function renderStrokes() {
  if (!drawEl) return;
  drawEl.textContent = '';
  const list = drawing[curKey()] || [];
  list.forEach((st, i) => {
    const n = strokeNode(st);
    if (n) { n.dataset.i = i; drawEl.appendChild(n); }
  });
  if (curStroke) { const n = strokeNode(curStroke); if (n) { n.dataset.live = '1'; drawEl.appendChild(n); } }
}

// ---- pointer handlers (only fire while tools active => pointer-events:auto) ----
function drawPointerDown(e) {
  if (!drawOn) return;
  e.preventDefault();
  try { drawEl.setPointerCapture(e.pointerId); } catch (_) {}
  const p = toVB(e);
  if (drawTool === 'eraser') { eraseAt(e); return; }
  curStroke = { tool: drawTool, color: drawColor, pts: [p] };
  renderStrokes();
}
function drawPointerMove(e) {
  if (!drawOn) return;
  if (drawTool === 'eraser') { if (e.buttons & 1) eraseAt(e); return; }
  if (!curStroke) return;
  const p = toVB(e);
  if (curStroke.tool === 'arrow' || curStroke.tool === 'rect' || curStroke.tool === 'ellipse') {
    curStroke.pts[1] = p;                     // 2-point shapes: track the end
  } else {
    curStroke.pts.push(p);                    // freehand: append
  }
  renderStrokes();
  const now = Date.now();                      // throttled live mirror to audience
  if (now - lastLiveSend >= 50) { lastLiveSend = now; postDraw('drawlive', { stroke: curStroke }); }
}
function drawPointerUp(e) {
  if (!drawOn || !curStroke) return;
  try { drawEl.releasePointerCapture(e.pointerId); } catch (_) {}
  // discard degenerate strokes (a single tap with no movement)
  const ok = curStroke.pts.length >= 2 || curStroke.tool === 'eraser';
  if (ok) strokesFor(curKey()).push(curStroke);
  curStroke = null;
  renderStrokes();
  saveDrawings();
  postDraw('draw', { strokes: drawing[curKey()] || [] });   // commit full slide state
}
function eraseAt(e) {
  const el = document.elementFromPoint(e.clientX, e.clientY);
  if (!el || !drawEl.contains(el)) return;
  const host = el.closest('[data-i]');
  if (!host) return;
  const i = +host.dataset.i;
  const list = drawing[curKey()];
  if (list && i >= 0 && i < list.length) {
    list.splice(i, 1);
    renderStrokes(); saveDrawings();
    postDraw('draw', { strokes: list });
  }
}
function undoStroke() {
  const list = drawing[curKey()];
  if (list && list.length) {
    list.pop(); renderStrokes(); saveDrawings();
    postDraw('draw', { strokes: list });
  }
}
function clearSlide() {
  drawing[curKey()] = [];
  renderStrokes(); saveDrawings();
  postDraw('draw', { strokes: [] });
}
function clearAll() {
  drawing = {};
  renderStrokes(); saveDrawings();
  postDraw('drawall', {});
}

// ---- sync: reuse the existing per-deck channel; carry the slide key so the
// audience applies to the right slide even if its index model matched by sid ----
function postDraw(kind, extra) {
  post(Object.assign({ type: kind, key: curKey() }, extra));
}

function toggleDraw(force) {
  if (document.body.dataset.edit === '1') return;   // never in edit mode
  drawOn = (typeof force === 'boolean') ? force : !drawOn;
  if (!drawEl) buildDraw();
  document.body.classList.toggle('draw-on', drawOn);
  drawEl.classList.toggle('drawing', drawOn);
  toolsEl.classList.toggle('open', drawOn);
  if (!drawOn) curStroke = null;
  renderStrokes();
}
// expose the broadcast entry point for headless verification/documentation
window.__lcDeckPostDraw = postDraw;

loadDrawings();

if (slides.length) { fromHash(); enhanceAll(); render(); }
else console.warn('[deck] no slides found');

// ---------------------------------------------------------------------------
// 15b. ?export=1 — flag the page for per-slide image export
// ---------------------------------------------------------------------------
// Only sets a body attribute; everything visual lives in runtime/x-export.css.
// export_deck.mjs screenshots one slide per PNG and assembles the .pptx, and an
// exported slide must show its FINAL state (all fragments revealed) — the reveal
// order is a live-talk device, not part of the artifact.
if (new URLSearchParams(location.search).has('export')) {
  document.body.dataset.export = '1';
}

// ---------------------------------------------------------------------------
// 16. ?audit=1 — RENDERED-STATE layout gate
// ---------------------------------------------------------------------------
// The long-standing hole in qa_smoke.py: it reads the DOM but never asks whether
// the page actually FITS. `.slide` is `position:fixed; inset:0` with
// `overflow:hidden`, so anything too tall is silently clipped on stage and
// nobody notices until they are standing in front of the room.
//
// Every slide is laid out even while inactive (display:flex + opacity:0), so all
// of them can be measured in one pass without navigating. The verdict goes into
// the #lcdeck-audit element, which qa_smoke.py reads out of --dump-dom. (Never
// write that tag literally in a comment — build.py inlines this file, so the
// literal would end up in index.html and the reader's regex would match it.)
//
// Absorbed from jinwyp/open-ppt-skill: its export_images.py renders every page
// to an image and hands it to a VLM to judge overflow / empty regions. There is
// no VLM in this gate, so we take the mechanically checkable half — clipping,
// out-of-stage boxes, unreadable type — and leave taste to the human.
// Timing: the gate used to blind-wait 1200ms, which races late layout work
// (webfonts, KaTeX, image decode). Now: wait for document.fonts.ready, then poll
// until the tallest scrollHeight stops moving, with a hard ceiling so a genuinely
// animating deck cannot hang the gate forever. What settling does NOT do is make
// a real overflow disappear. A deck copied to /tmp once "passed" only because its
// relative <img> 404'd there (natural size 0x0) while the same bytes on the real
// path loaded a 179px-tall image and honestly overflowed — the /tmp pass was the
// false negative. A reported clip means content too tall for the slide.
function auditWhenSettled(run) {
  const DEADLINE = 8000, QUIET = 2, STEP = 250;
  const t0 = Date.now();
  let last = -1, quiet = 0;
  const tick = () => {
    const h = slides.reduce((m, s) => Math.max(m, s.scrollHeight), 0);
    quiet = h === last ? quiet + 1 : 0;
    last = h;
    if (quiet >= QUIET || Date.now() - t0 > DEADLINE) { run(); return; }
    setTimeout(tick, STEP);
  };
  const fonts = document.fonts && document.fonts.ready
    ? document.fonts.ready : Promise.resolve();
  // Never block on fonts.ready indefinitely. With megabytes of inlined base64
  // woff2 it can stay pending past the harness's virtual-time budget, and then
  // the verdict element is never written at all — the gate reports "no verdict"
  // instead of a result, which reads like a failure but says nothing. Racing it
  // against a timer makes the gate deterministic: we always emit a verdict.
  const settle = Promise.race([fonts, new Promise((r) => setTimeout(r, 3000))]);
  // Do NOT hang the chain on requestAnimationFrame: headless-shell composites no
  // frames, so the rAF callback never runs and the verdict is never written —
  // that was the "audit reported / PENDING" flake, not a layout problem.
  settle.then(() => setTimeout(tick, STEP));
}
if (new URLSearchParams(location.search).has('audit')) {
  // 先落一个 PENDING 占位:harness 若在裁决写出前就 dump 了 DOM, 读到的是
  // PENDING(可重试), 而不是「什么都没有」(看起来像 JS 挂了)。
  const pending = document.createElement('pre');
  pending.id = 'lcdeck-audit';
  pending.style.display = 'none';
  pending.textContent = 'AUDIT PENDING';
  document.body.appendChild(pending);
}
if (new URLSearchParams(location.search).has('audit')) auditWhenSettled(() => {
  const TOL = 2;            // px; sub-pixel rounding is not a bug
  const MIN_FONT = 11;      // below this the back row cannot read it
  const bad = [];
  const note = (i, msg) => bad.push(`slide ${i + 1}: ${msg}`);

  slides.forEach((s, i) => {
    // 1. clipped content — the slide's scroll box overflows its border box
    if (s.scrollHeight - s.clientHeight > TOL) {
      note(i, `content clipped vertically by ${s.scrollHeight - s.clientHeight}px`);
    }
    if (s.scrollWidth - s.clientWidth > TOL) {
      note(i, `content clipped horizontally by ${s.scrollWidth - s.clientWidth}px`);
    }

    const box = s.getBoundingClientRect();
    s.querySelectorAll('*').forEach((el) => {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') return;
      if (el.classList.contains('knob-hidden')) return;
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) return;

      // 2. an element sticking out of the stage
      if (r.right - box.right > TOL || box.left - r.left > TOL ||
          r.bottom - box.bottom > TOL || box.top - r.top > TOL) {
        const cls = String(el.className || '').split(/\s+/)[0];
        note(i, `<${el.tagName.toLowerCase()}${cls ? '.' + cls : ''}> escapes the stage`);
      }

      // 3. unreadable type (leaf nodes carrying actual text only)
      //    Exempt: KaTeX / mermaid internals (1px struts and other measuring
      //    scaffolding we do not author) and `.cite` / `.footnote`, which the
      //    theme deliberately sets at .62em — that is a design decision, not a
      //    defect, and failing on it would make the gate un-passable.
      if (el.children.length === 0 && el.textContent.trim()
          && !el.closest('.katex, svg, .mermaid, .cite, .footnote')) {
        const fs = parseFloat(cs.fontSize);
        if (fs && fs < MIN_FONT) note(i, `font-size ${fs}px < ${MIN_FONT}px floor`);
      }
    });
  });

  // de-duplicate: one page usually trips the same rule on many siblings
  const uniq = [...new Set(bad)];
  // Chrome smoke: every lazily-built overlay gets INSTANTIATED once here. These
  // build their own <style> from a template literal, so a stray backtick or a bad
  // selector only blows up the first time a presenter presses the key — which is
  // exactly the wrong moment to find out. Building them under ?audit=1 turns that
  // into a console error the qa gate already watches for.
  try {
    if (!magEl) buildMag();
    if (!imgCardEl) buildImgCard();
    if (!citePopEl) buildCitePop();
    if (!presenterEl) buildPresenter();
    if (!paletteEl) buildPalette();
    if (!drawEl) buildDraw();
    ['deck-mag', 'deck-imgcard', 'deck-cite-pop', 'deck-presenter', 'deck-palette', 'deck-draw']
      .forEach((id) => { if (!document.getElementById(id)) uniq.push(`chrome ${id} failed to build`); });
  } catch (err) {
    uniq.push('chrome build threw: ' + (err && err.message));
  }
  const out = document.getElementById('lcdeck-audit') || document.createElement('pre');
  out.id = 'lcdeck-audit';
  out.style.display = 'none';
  out.textContent = uniq.length
    ? 'AUDIT FAILED\n' + uniq.join('\n')
    : `AUDIT OK (${slides.length} slides at ${window.innerWidth}x${window.innerHeight})`;
  document.body.appendChild(out);
});

// ===========================================================================
// 17. 固定尺寸舞台（.stage-frame）与 dashi 版式舞台的等比缩放
//
// 吸收进来的 dashi 版式（tools/dashi-absorb.mjs 构建期渲染，见 x-dashi.css）是
// 一块固定 1920x1080 的绝对定位舞台，必须缩进 .dashi-frame 里。通用容器
// .stage-frame（见 x-stage.css）沿用同一思路：舞台尺寸写在 data-stage-w /
// data-stage-h 上（默认 1280x720），子元素用固定像素坐标排好，由这里整体缩放
// 并居中。这一步只能由 JS 做，理由有两层：
//   (a) scale() 需要无单位数，而 CSS 里 calc(100cqw / 1280) 得到的仍是长度，
//       不是比例 —— 那样写是无效值，缩放完全不生效，舞台会把页面撑爆。
//   (b) 比例要取 min(w/W, h/H)：frame 的宽由页面给定、高是标题之后的剩余
//       空间，只按宽算会在竖直方向溢出（?audit=1 会以 escapes the stage 报出来）。
//       CSS 没有 min() 跨两个「实测尺寸」的写法。
//
// 用 ResizeObserver 而不是 resize 事件：投影切分辨率、进出编辑模式、以及
// ?export=1 改窗口大小都会改变 frame 尺寸，但不一定伴随 window resize。
if (typeof ResizeObserver === 'function') {
  const frames = document.querySelectorAll('.dashi-frame, .stage-frame');
  if (frames.length) {
    const fit = (frame) => {
      const w = frame.clientWidth, h = frame.clientHeight;
      if (!w || !h) return;
      const isDashi = frame.classList.contains('dashi-frame');
      const W = parseFloat(frame.dataset.stageW) || (isDashi ? 1920 : 1280);
      const H = parseFloat(frame.dataset.stageH) || (isDashi ? 1080 : 720);
      const s = Math.min(w / W, h / H);
      frame.style.setProperty('--stage-scale', String(s));
      frame.style.setProperty('--stage-w', `${W}px`);
      frame.style.setProperty('--stage-h', `${H}px`);
      if (isDashi) frame.style.setProperty('--dashi-scale', String(s));
      // 通用舞台在 frame 里居中（非 16:9 窗口两侧/上下留白），dashi 保持左上对齐
      if (!isDashi) {
        frame.style.setProperty('--stage-x', `${(w - s * W) / 2}px`);
        frame.style.setProperty('--stage-y', `${(h - s * H) / 2}px`);
      }
    };
    const ro = new ResizeObserver((entries) => entries.forEach((e) => fit(e.target)));
    frames.forEach((f) => { fit(f); ro.observe(f); });
  }
}


// 18. 单文件 HTML 的线上版本自检（GitHub Pages 自动更新）
//
// build.py 把 release 元数据写进 <script type="application/json" id="deck-release">
// （deck id、构建戳 release=YYYYMMDDTHHMMSSZ、pages_url）。pages_url 非空时，
// 打开页面会去拉 <pages_url>latest.json（CI 部署由 tools/pages.py 生成）。
// 线上 release 比本地新 → 跳到线上副本播放（location.replace 到 pages_url，
// 带 lc-online=1 防止来回跳，保留 #N 页码）；否则继续用本文件的本地内容。
// 离线 / 404 / 超时 / CORS 失败 → 静默留在本地。?audit=1、?export=1、?edit=1、
// 编辑模式、#audience 以及线上副本（?lc-online=1）都不做检查。
(() => {
  const relEl = document.getElementById('deck-release');
  if (!relEl) return;
  let rel = null;
  try { rel = JSON.parse(relEl.textContent || '{}'); } catch (e) { return; }
  const pagesUrl = String(rel.pages_url || '').replace(/\/+$/, '');
  const q = new URLSearchParams(location.search);
  const skipped = !pagesUrl || !/^https?:\/\//.test(pagesUrl)
    || q.has('lc-online') || q.get('audit') === '1' || q.has('export') || q.has('edit')
    || location.hash === '#audience' || document.body.dataset.edit === '1';
  const state = { local: rel.release || '', remote: null, action: 'skip' };
  window.__lcReleaseCheck = state;
  if (skipped) return;

  const toast = (msg) => {
    const el = document.createElement('div');
    el.id = 'lc-release-toast';
    el.textContent = msg;
    el.style.cssText = 'position:fixed;left:50%;bottom:28px;transform:translateX(-50%);'
      + 'z-index:2147483647;padding:10px 18px;border-radius:999px;background:rgba(20,20,24,.88);'
      + 'color:#fff;font:14px/1.4 "Microsoft YaHei","PingFang SC",system-ui,sans-serif;'
      + 'box-shadow:0 6px 24px rgba(0,0,0,.28);pointer-events:none;transition:opacity .35s';
    document.body.appendChild(el);
    return el;
  };

  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), 4000) : null;
  state.action = 'checking';
  fetch(pagesUrl + '/latest.json?t=' + Date.now(), {
    cache: 'no-store',
    signal: ctrl ? ctrl.signal : undefined,
  }).then((r) => (r.ok ? r.json() : null)).then((remote) => {
    if (timer) clearTimeout(timer);
    if (!remote || !remote.release) { state.action = 'local'; return; }
    state.remote = remote.release;
    if (remote.deck && rel.deck && remote.deck !== rel.deck) { state.action = 'local'; return; }
    if (String(remote.release) <= String(state.local)) { state.action = 'local'; return; }
    state.action = 'online';
    const next = new URL(pagesUrl + '/', location.href);
    location.search.replace(/^\?/, '').split('&').forEach((kv) => {
      if (!kv) return;
      const k = decodeURIComponent(kv.split('=')[0] || '');
      if (k && k !== 'lc-online') next.searchParams.set(k, new URLSearchParams(location.search).get(k) || '');
    });
    next.searchParams.set('lc-online', '1');
    if (location.hash) next.hash = location.hash;
    console.info('[longcarve-deck] newer release online:', remote.release, '>', state.local);
    const el = toast('检测到线上有更新版本，正在切换到最新演示…');
    setTimeout(() => {
      el.style.opacity = '0';
      setTimeout(() => { location.replace(next.toString()); }, 350);
    }, 550);
  }).catch(() => {
    if (timer) clearTimeout(timer);
    state.action = 'local';
  });
})();
