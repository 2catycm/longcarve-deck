// ============================================================================
// studio.js — LongCarve Deck Studio (edit-mode shell)
// ----------------------------------------------------------------------------
// Concatenated AFTER editor.js inside the same ES module by build.py, so it can
// call the editor's real operations (showSlide / addSlide / reorderSlide /
// applyTheme / exportHtml / undo …) instead of clicking hidden buttons.
//
// This file is deliberately an adapter, not a second editor:
//   · editor.js owns the document model, block manipulation and persistence;
//   · studio.js owns the surrounding authoring surface (rail / inspector /
//     command palette / selection toolbar / template gallery);
//   · present mode and exported HTML never see any of it (data-editor-chrome).
// ============================================================================

(() => {
  'use strict';

  const THEME_META = {
    '':          { title: 'Dark-Tech',       sub: '基础暗色',   bg: '#0c1017', accent: '#f0b429' },
    atlas:       { title: 'Atlas 纸本',       sub: '现代学术',   bg: '#f6f2ea', accent: '#df5b3c' },
    longcarve:   { title: '雕龍 墨石',        sub: '家族深色',   bg: '#100e0d', accent: '#c8482f' },
    longcarve2:  { title: '雕龍 金石',        sub: '留白',       bg: '#f2ece1', accent: '#2f5f6e' },
    thu:         { title: '清华紫',           sub: '亮底',       bg: '#ffffff', accent: '#660874' },
    'thu-dark':  { title: '清华紫 · 夜',      sub: '暗底',       bg: '#140b18', accent: '#b58cc9' },
    'thu-ppt':   { title: '清华·顶边白底',     sub: '顶边紫条',   bg: '#ffffff', accent: '#660874' },
    minimal:     { title: 'Minimal',          sub: '纯白',       bg: '#ffffff', accent: '#2563eb' },
  };

  const LAYOUT_LABEL = {
    'default': '默认', 'two-cols': '双栏', 'three-cols': '三栏',
    'image-left': '图左', 'image-right': '图右', 'center': '居中',
    'quote': '引用', 'section': '章节', 'statement': '声明',
    'cover': '封面', 'agenda': '议程', 'timeline': '时间线',
    'compare': '对比', 'stat': '数字',
  };

  let shell = null;
  let thumbsEl = null;
  let palette = null;
  let menu = null;
  let selbar = null;
  let activeTab = 'design';
  let thumbSig = '';
  let thumbIO = null;
  let lastThumbIdx = -1;
  let thumbRefreshTimer = null;
  let helpEl = null;
  let toastTimer = null;
  let noteTimer = null;
  let storageMode = 'file';

  const LAZY_THUMBS_AT = 24;
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  function el(tag, cls, html) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (html != null) n.innerHTML = html;
    return n;
  }

  function registry() {
    try {
      const node = document.getElementById('deck-plugin-registry');
      return node ? JSON.parse(node.textContent || '{}') : {};
    } catch (_) { return {}; }
  }

  function themeList() {
    const reg = registry();
    const seen = new Set();
    const out = [];
    (reg.themes || []).forEach((t) => {
      if (!t || !t.id || seen.has(t.id)) return;
      seen.add(t.id);
      const meta = THEME_META[t.id] || {};
      out.push({ id: t.id, title: t.title || meta.title || t.id,
                 sub: meta.sub || t.plugin || '', bg: meta.bg || '#222',
                 accent: meta.accent || '#e8b45a' });
    });
    Object.keys(THEME_META).forEach((id) => {
      if (seen.has(id)) return;
      const m = THEME_META[id];
      out.push({ id, title: m.title, sub: m.sub, bg: m.bg, accent: m.accent });
    });
    return out;
  }

  function templateList() {
    const reg = registry();
    return (reg.templates || []).filter((t) => t && t.html);
  }

  function currentSlide() { return liveSlides()[editIdx] || null; }
  function currentSid() { const s = currentSlide(); return s ? sidOf(s) : ''; }

  function slideTitle(slide) {
    if (!slide) return 'Slide';
    return (slide.dataset.title || (slide.querySelector('h1,h2,h3')?.textContent || 'Slide')).trim().slice(0, 60);
  }

  function saveLabel() {
    if (diskState === 'saving') return ['saving', '保存中…'];
    if (diskState === 'error') return ['error', '保存失败'];
    if (diskState === 'fallback') return ['error', 'Board 离线 · 已存本地'];
    if (diskState === 'saved') return ['saved', storageMode === 'file' ? '已写盘' : 'Board 已保存'];
    if (diskState === 'local') return ['local', '已自动保存'];
    return ['saved', '自动保存'];
  }

  function saveBadgeTitle() {
    if (diskState === 'local') return '编辑保存在此浏览器的本地存储（file:// 模式）；用「导出」可固化 HTML';
    if (diskState === 'saved') return '已写入 deck/edits.json，构建时自动烘焙进 HTML';
    if (diskState === 'error') return '写入失败：请检查 serve.py 或本地存储权限';
    if (diskState === 'fallback') return 'Board 离线，已写入本地缓存 edits.json';
    if (diskState === 'saving') return '正在写入 edits.json…';
    return '修改会自动保存';
  }

  function updateSaveBadge() {
    if (!shell) return;
    const [state, label] = saveLabel();
    const save = $('#lcs-save', shell);
    if (save) { save.className = 'lcs-save ' + state; save.textContent = label; save.title = saveBadgeTitle(); }
  }

  function toast(msg, action) {
    let t = document.getElementById('lc-studio-toast');
    if (!t) {
      t = el('div', 'lcs-toast');
      t.id = 'lc-studio-toast';
      t.dataset.editorChrome = '1';
      document.body.appendChild(t);
    }
    t.innerHTML = '';
    t.appendChild(document.createTextNode(msg));
    if (action && typeof action.run === 'function') {
      const b = el('button', 'lcs-toast-btn', action.label || '操作');
      b.addEventListener('click', () => { t.classList.remove('show'); action.run(); });
      t.appendChild(b);
    }
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), action ? 4200 : 1900);
  }

  // -------------------------------------------------------------------------
  // shell
  // -------------------------------------------------------------------------
  function buildShell() {
    shell = el('div');
    shell.id = 'lc-studio';
    shell.dataset.editorChrome = '1';
    shell.innerHTML = `
      <header class="lcs-top">
        <div class="lcs-brand" title="LongCarve Deck Studio">
          <span class="lcs-seal">雕</span>
          <span class="lcs-brand-copy"><b>LongCarve</b><span>Studio</span></span>
        </div>
        <div class="lcs-doc">
          <span class="lcs-doc-title" id="lcs-doc-title"></span>
          <span class="lcs-save" id="lcs-save">自动保存</span>
        </div>
        <div class="lcs-actions">
          <button class="lcs-btn icon" data-act="undo" title="撤销 (⌘Z)" aria-label="撤销">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/></svg>
          </button>
          <button class="lcs-btn icon" data-act="redo" title="重做 (⇧⌘Z)" aria-label="重做">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 14 5-5-5-5"/><path d="M20 9H10a6 6 0 0 0 0 12h3"/></svg>
          </button>
          <span class="lcs-divider"></span>
          <button class="lcs-btn" data-act="palette" title="命令面板 (⌘K)"><span class="lcs-kbd">⌘K</span>命令</button>
          <button class="lcs-btn" data-act="insert" title="插入页面模板">＋ 插入</button>
          <button class="lcs-btn outline" data-act="export" title="导出 HTML / JSON / PDF">导出</button>
          <button class="lcs-btn quiet" data-act="promote-all" title="全部提升：把本页所有作者元素变成可自由拖拽的自由块（实验，可逐个收回 ⤵）">⇧ 提升全部</button>
          <button class="lcs-btn primary" data-act="present" title="从本页开始演讲者放映（含备注页）">▶ 放映</button>
          <button class="lcs-btn quiet" data-act="exit" title="退出编辑器，返回普通浏览 (E)">退出编辑</button>
        </div>
      </header>

      <aside class="lcs-left">
        <div class="lcs-panel-head">
          <span>幻灯片</span>
          <span class="lcs-count" id="lcs-count">0</span>
          <button class="lcs-icon-btn" data-act="new-slide" title="新建幻灯片">＋</button>
        </div>
        <div class="lcs-filter-wrap"><input class="lcs-filter" id="lcs-filter" type="search" placeholder="筛选页码或标题…" aria-label="筛选幻灯片"></div>
        <div class="lcs-thumbs" id="lcs-thumbs"></div>
        <div class="lcs-left-foot">拖动排序 · 双击改名 · Delete 删页</div>
      </aside>

      <main class="lcs-stage">
        <div class="lcs-stage-label" id="lcs-stage-label"></div>
        <div class="lcs-stage-hint">单击选中 · 双击改字 · 拖动移动 · 方向键微调 · Shift 多选 · 右键菜单 · Tab 切换对象</div>
      </main>

      <aside class="lcs-right">
        <div class="lcs-tabs" id="lcs-tabs" role="tablist">
          <button class="lcs-tab active" data-tab="design" role="tab">设计</button>
          <button class="lcs-tab" data-tab="insert" role="tab">插入</button>
          <button class="lcs-tab" data-tab="notes" role="tab">备注</button>
          <button class="lcs-tab" data-tab="inspect" role="tab">检查</button>
        </div>
        <div class="lcs-panels">
          <section class="lcs-panel active" data-panel="design">
            <div class="lcs-sec">
              <div class="lcs-kicker">主题</div>
              <div id="lcs-theme-restore" class="lcs-restore-bar" hidden></div>
              <div class="lcs-themes" id="lcs-themes"></div>
            </div>
            <div class="lcs-sec">
              <div class="lcs-kicker">版式</div>
              <div class="lcs-layouts" id="lcs-layouts"></div>
              <div class="lcs-note-card" id="lcs-layout-note" hidden>本页是清华模板定制排版，通用分栏版式不会改变其结构。需要标准版式时可从「插入」页添加模板页。</div>
            </div>
            <div class="lcs-sec" id="lcs-knob-sec" hidden>
              <div class="lcs-kicker">本页参数</div>
              <div id="lcs-knobs"></div>
            </div>
          </section>

          <section class="lcs-panel" data-panel="insert">
            <div class="lcs-sec">
              <div class="lcs-kicker">插入元素</div>
              <div class="lcs-el-grid">
                <button class="lcs-el-btn" data-ins="markdown" title="插入可自由拖动的文本框">T 文本框</button>
                <button class="lcs-el-btn" data-ins="image" title="从本地选择图片插入">▧ 图片</button>
                <button class="lcs-el-btn" data-ins="html" title="插入自定义 HTML 卡片">⟨ ⟩ HTML</button>
              </div>
              <p class="lcs-copy">选中块后右侧「检查」可改字号、颜色、位置与对齐；也可直接粘贴图片。</p>
            </div>
            <div class="lcs-kicker">插入页面</div>
            <p class="lcs-copy">插入后可继续编辑的页面模板，文案与版式都能再改。</p>
            <div class="lcs-template-grid" id="lcs-templates"></div>
          </section>

          <section class="lcs-panel" data-panel="notes">
            <div class="lcs-kicker">讲者备注</div>
            <div class="lcs-notes-context" id="lcs-notes-context"></div>
            <textarea class="lcs-notes" id="lcs-notes" placeholder="写下这一页要讲、但不想放在幻灯片上的内容…"></textarea>
            <div class="lcs-notes-meta"><span id="lcs-notes-count">0 字</span><span>自动保存</span></div>
            <p class="lcs-copy">只在演讲者模式显示，观众窗口与导出页面都看不到。</p>
          </section>

          <section class="lcs-panel" data-panel="inspect">
            <div class="lcs-sec lcs-obj-sec">
              <div class="lcs-kicker" id="lcs-obj-kicker">选中对象</div>
              <div id="lcs-inspect"></div>
            </div>
            <details class="lcs-page-details" id="lcs-page-details">
              <summary class="lcs-page-summary" id="lcs-page-summary">当前页</summary>
              <div id="lcs-pageinfo"></div>
            </details>
            <div class="lcs-sec" id="lcs-storage-sec" hidden>
              <div class="lcs-kicker">存储</div>
              <select class="lcs-storage" id="lcs-storage" aria-label="Deck 资产存储">
                <option value="file">文件（默认，权威副本）</option>
                <option value="plugin-data">Board 数据面（本地缓存保留）</option>
                <option value="board-card">Board 索引卡（隐藏 doc 卡）</option>
              </select>
              <p class="lcs-copy" id="lcs-storage-note">文件是权威副本；build.py 直接读取。</p>
            </div>
          </section>
        </div>
      </aside>

      <footer class="lcs-bottom">
        <span class="lcs-foot-page"><b id="lcs-bottom-slide">1 / 1</b> · <span id="lcs-bottom-layout">默认</span></span>
        <span class="grow"></span>
        <span class="lcs-zoom">
          <button data-act="zoom-out" title="缩小舞台">−</button>
          <button class="lcs-zoom-label" id="lcs-zoom-label" data-act="zoom-fit" title="恢复适应窗口">适应</button>
          <button data-act="zoom-in" title="放大舞台">＋</button>
        </span>
        <span class="lcs-foot-links">
          <button class="lcs-foot-btn" data-act="help" title="快捷键 (H / ?)">快捷键 <span class="lcs-kbd">H</span></button>
        </span>
      </footer>
    `;
    document.body.appendChild(shell);

    thumbsEl = $('#lcs-thumbs', shell);

    shell.addEventListener('click', onShellClick);
    $('#lcs-tabs', shell).addEventListener('click', (e) => {
      const b = e.target.closest('[data-tab]');
      if (b) setTab(b.dataset.tab);
    });
    $('#lcs-notes', shell).addEventListener('input', onNoteInput);
    const filterInput = $('#lcs-filter', shell);
    if (filterInput) {
      filterInput.addEventListener('input', () => { thumbFilterQuery = filterInput.value.trim().toLowerCase(); applyThumbFilter(); });
      filterInput.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
          e.preventDefault();
          const first = parseInt(thumbsEl.dataset.firstMatch || '-1', 10);
          if (first >= 0) showSlide(first);
        } else if (e.key === 'Escape') {
          e.preventDefault(); filterInput.value = ''; thumbFilterQuery = ''; applyThumbFilter(); filterInput.blur();
        }
      });
    }
    const storageSel = $('#lcs-storage', shell);
    if (storageSel) storageSel.addEventListener('change', () => setStorage(storageSel.value));

    buildThemes();
    buildLayouts();
    buildTemplates();
    buildSelectionBar();
    buildPalette();

    document.documentElement.classList.add('lc-studio-on');
    shell.style.display = 'grid';
    thumbsEl.addEventListener('dragover', (e) => e.preventDefault());
  }

  function onShellClick(e) {
    const insBtn = e.target.closest('[data-ins]');
    if (insBtn) { insertElementByKind(insBtn.dataset.ins); return; }
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const act = b.dataset.act;
    const actions = {
      undo: () => { undo(); sync(); },
      redo: () => { redo(); sync(); },
      palette: openPalette,
      insert: () => { setTab('insert'); },
      present: () => presentFromHere(),
      exit: () => exitToPresent(),
      export: () => openExportMenu(b),
      'new-slide': () => { addSlide(); sync(); },
      'zoom-in': () => nudgeStageZoom(.05),
      'zoom-out': () => nudgeStageZoom(-.05),
      'zoom-fit': () => resetStageZoom(),
      help: () => openHelp(),
      'promote-all': () => promoteAllOnSlide(),
    };
    (actions[act] || (() => {}))();
  }

  function setTab(tab) {
    activeTab = tab;
    $$('#lcs-tabs [data-tab]', shell).forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    $$('.lcs-panel', shell).forEach((p) => p.classList.toggle('active', p.dataset.panel === tab));
    if (tab === 'notes') syncNotes();
  }

  function presentFromHere() {
    exitToPresent();
    // Open the presenter console (with notes + next-slide preview) once back in present mode.
    setTimeout(() => {
      if (!document.documentElement.classList.contains('editing') && typeof window.__lcDeckTogglePresenter === 'function') {
        window.__lcDeckTogglePresenter(true);
      }
    }, 60);
  }

  let pickImageInput = null;
  function chooseImageIntoBlock(modelInfo) {
    if (!pickImageInput) {
      pickImageInput = document.createElement('input');
      pickImageInput.type = 'file';
      pickImageInput.accept = 'image/*';
      pickImageInput.style.display = 'none';
      pickImageInput.dataset.editorChrome = '1';
      document.body.appendChild(pickImageInput);
      pickImageInput.addEventListener('change', () => {
        const f = pickImageInput.files && pickImageInput.files[0];
        pickImageInput.value = '';
        if (!f) return;
        const reader = new FileReader();
        reader.onload = () => {
          const src = String(reader.result || '');
          const target = pickImageTarget;
          pickImageTarget = null;
          if (target && target.authoredEl && target.authoredEl.isConnected) {
            const ael = target.authoredEl;
            const aslide = ael.closest('section.slide');
            if (aslide) {
              if (!ael.dataset.eid) {
                const sid0 = sidOf(aslide);
                let mx = 0;
                aslide.querySelectorAll('[data-eid]').forEach((n) => { mx = Math.max(mx, parseInt(n.dataset.eid.split(':').pop(), 10) + 1 || 0); });
                ael.dataset.eid = sid0 + ':' + mx;
                pristineInlineCss.set(ael.dataset.eid, ael.getAttribute('style') || '');
              }
              const asid = sidOf(aslide), st = slideStoreBySid(asid);
              st.images ||= {}; st.images[ael.dataset.eid] = src;
              if (typeof pristineImgSrc !== 'undefined' && !pristineImgSrc.has(ael.dataset.eid)) pristineImgSrc.set(ael.dataset.eid, '');
            }
            ael.src = src;
            saveNow(); updateStage(); sync();
            toast('已替换图片（可 Ctrl+Z 撤销）');
          } else if (target && target.el && target.el.isConnected && target.m) {
            target.m.src = src;
            renderBlock(target.slide, target.sid, target.m);
            saveNow(); updateStage(); sync();
            toast('已替换图片');
          } else {
            insertStudioBlock('image', { src });
            toast('已插入图片');
          }
        };
        reader.readAsDataURL(f);
      });
    }
    pickImageTarget = modelInfo || null;
    pickImageInput.click();
  }
  let pickImageTarget = null;

  function insertElementByKind(kind) {
    if (kind === 'markdown') { insertStudioBlock('markdown', { content: '双击编辑文字', w: 420 }); sync(); toast('已插入文本框，双击即可改写'); }
    else if (kind === 'html') { insertStudioBlock('html', {}); sync(); toast('已插入 HTML 块，双击可改文字'); }
    else if (kind === 'image') { chooseImageIntoBlock(null); }
  }

  // -------------------------------------------------------------------------
  // left rail
  // -------------------------------------------------------------------------
  function makeThumbClone(slide) {
    const clone = slide.cloneNode(true);
    clone.removeAttribute('id');
    clone.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
    clone.querySelectorAll('.edit-overlay, aside.notes, .notes-handle, [data-editor-chrome], .eb-guide').forEach((n) => n.remove());
    clone.querySelectorAll('[contenteditable]').forEach((n) => n.removeAttribute('contenteditable'));
    clone.querySelectorAll('.promoted-hidden').forEach((n) => n.classList.remove('promoted-hidden'));
    clone.querySelectorAll('.eb-selected').forEach((n) => n.classList.remove('eb-selected'));
    clone.classList.remove('active');
    clone.style.width = window.innerWidth + 'px';
    clone.style.height = window.innerHeight + 'px';
    clone.style.zoom = '';
    clone.style.transformOrigin = '0 0';
    return clone;
  }

  // Render one thumbnail from the live slide. Kept separate from the DOM so a
  // 100-page deck can paint only the rail thumbnails near the viewport first.
  function paintThumb(thumb, slide, idx) {
    if (!thumb || !slide) return;
    const frame = thumb.querySelector('.lcs-thumb-frame');
    if (!frame) return;
    thumb._painted = true;
    frame.innerHTML = '';
    const clone = makeThumbClone(slide);
    frame.appendChild(clone);
    const fit = () => {
      if (!frame.isConnected) return;
      const w = frame.clientWidth;
      if (!w) return;
      clone.style.transform = `scale(${Math.max(0.01, w / Math.max(1, window.innerWidth))})`;
    };
    fit();
    requestAnimationFrame(fit);
  }

  function scrollToCurrentThumb(slides, center) {
    if (!thumbsEl) return;
    const cur = thumbsEl.querySelector('.lcs-thumb.current');
    if (!cur) return;
    const r = thumbsEl.getBoundingClientRect();
    const c = cur.getBoundingClientRect();
    if (center) {
      thumbsEl.scrollTop += (c.top - r.top) - Math.max(0, (r.height - c.height) / 2);
    } else if (c.top < r.top + 4 || c.bottom > r.bottom - 4) {
      thumbsEl.scrollTop += (c.top - r.top) - 6;
    }
    if (!cur._painted) {
      const idx = parseInt(cur.dataset.idx, 10);
      paintThumb(cur, slides[idx], idx);
    }
  }

  function refreshCurrentThumb() {
    if (!thumbsEl) return;
    const cur = thumbsEl.querySelector('.lcs-thumb.current');
    const slide = currentSlide();
    if (!cur || !slide || !cur._painted) return;
    paintThumb(cur, slide, editIdx);
  }

  function startThumbRename(thumb, slide, titleEl) {
    if (!titleEl || thumb.querySelector('.lcs-thumb-rename')) return;
    const sid = sidOf(slide);
    const oldTitle = (store.slides[sid] && store.slides[sid].title) || slide.dataset.title || slideTitle(slide);
    const input = document.createElement('input');
    input.className = 'lcs-thumb-rename';
    input.value = oldTitle;
    input.maxLength = 80;
    input.setAttribute('aria-label', '页面标题');
    titleEl.style.display = 'none';
    titleEl.after(input);
    input.focus(); input.select();
    let done = false;
    const finish = (commit) => {
      if (done) return;
      done = true;
      const val = input.value.trim();
      input.remove();
      titleEl.style.display = '';
      if (commit && val && val !== oldTitle) {
        slide.dataset.title = val;
        slideStoreBySid(sid).title = val;
        saveNow();
        sync();
      } else {
        sync();
      }
    };
    input.addEventListener('click', (e) => e.stopPropagation());
    input.addEventListener('dblclick', (e) => e.stopPropagation());
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    input.addEventListener('blur', () => finish(true));
  }

  function buildThumbs(force) {
    if (!thumbsEl) return;
    const slides = liveSlides();
    const sig = slides.map((s) => (sidOf(s) || '') + ':' + slideTitle(s)).join('|');
    if (!force && sig === thumbSig) {
      $$('.lcs-thumb', thumbsEl).forEach((n, i) => n.classList.toggle('current', i === editIdx));
      if (lastThumbIdx !== editIdx) {
        scrollToCurrentThumb(slides, false);
        lastThumbIdx = editIdx;
      }
      return;
    }
    thumbSig = sig;
    if (thumbIO) { thumbIO.disconnect(); thumbIO = null; }
    thumbsEl.innerHTML = '';
    const lazy = slides.length > LAZY_THUMBS_AT && typeof IntersectionObserver === 'function';
    const built = [];
    slides.forEach((slide, i) => {
      const thumb = el('div', 'lcs-thumb' + (i === editIdx ? ' current' : ''));
      thumb.draggable = true;
      thumb.tabIndex = -1;
      thumb.dataset.idx = String(i);
      const frame = el('div', 'lcs-thumb-frame');
      frame.dataset.ph = String(i + 1).padStart(2, '0');
      const meta = el('div', 'lcs-thumb-meta');
      meta.innerHTML = `<span class="n">${String(i + 1).padStart(2, '0')}</span><span class="t">${escapeHtml(slideTitle(slide))}</span>`;
      const ops = el('div', 'lcs-thumb-ops');
      ops.innerHTML = '<button data-op="copyclip" title="复制此页到剪贴板（WPS / PPT）">⎘</button><button data-op="dup" title="复制此页">⧉</button><button data-op="del" title="删除此页">✕</button>';
      thumb.append(frame, meta, ops);
      thumb.addEventListener('click', (e) => {
        if (e.target.closest('[data-op]') || e.target.closest('.lcs-thumb-rename')) return;
        try { thumb.focus({ preventScroll: true }); } catch (_) {}
        if (i !== editIdx) showSlide(i);
      });
      thumb.addEventListener('dblclick', (e) => {
        if (e.target.closest('[data-op]')) return;
        startThumbRename(thumb, slide, meta.querySelector('.t'));
      });
      ops.querySelector('[data-op="copyclip"]').addEventListener('click', (e) => { e.stopPropagation(); copySlideToClipboard(i); });
      ops.querySelector('[data-op="dup"]').addEventListener('click', (e) => { e.stopPropagation(); duplicateSlide(i); });
      ops.querySelector('[data-op="del"]').addEventListener('click', (e) => { e.stopPropagation(); doDeleteSlide(i); });
      thumb.addEventListener('dragstart', (e) => {
        e.dataTransfer.setData('text/plain', String(i));
        e.dataTransfer.effectAllowed = 'move';
      });
      thumb.addEventListener('dragover', (e) => {
        e.preventDefault();
        const r = thumb.getBoundingClientRect();
        const after = (e.clientY - r.top) > r.height / 2;
        thumb.classList.toggle('drop-after', after);
        thumb.classList.toggle('drop-before', !after);
      });
      thumb.addEventListener('dragleave', () => thumb.classList.remove('drop-before', 'drop-after'));
      thumb.addEventListener('drop', (e) => {
        e.preventDefault();
        const from = parseInt(e.dataTransfer.getData('text/plain'), 10);
        const r = thumb.getBoundingClientRect();
        const after = (e.clientY - r.top) > r.height / 2;
        thumb.classList.remove('drop-before', 'drop-after');
        reorderSlide(from, i + (after ? 1 : 0));
      });
      built.push(thumb);
      thumbsEl.appendChild(thumb);
    });
    if (lazy) {
      thumbIO = new IntersectionObserver((entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          const t = entry.target;
          const idx = parseInt(t.dataset.idx, 10);
          if (!t._painted) paintThumb(t, slides[idx], idx);
          thumbIO.unobserve(t);
        });
      }, { root: thumbsEl, rootMargin: '320px 0px' });
      built.forEach((t) => thumbIO.observe(t));
    } else {
      built.forEach((t, i) => paintThumb(t, slides[i], i));
    }
    lastThumbIdx = editIdx;
    // The current page may be #98: bring it into view first, then paint it
    // immediately so the active thumb never waits on the observer.
    scrollToCurrentThumb(slides, true);
    applyThumbFilter();
  }

  // Left-rail filter: hides non-matching thumbnails visually (DOM stays intact so
  // lazy-painted thumbs and page indices never shift).
  let thumbFilterQuery = '';
  function applyThumbFilter() {
    if (!thumbsEl || !shell) return;
    const thumbs = $$('.lcs-thumb', thumbsEl);
    const slides = liveSlides();
    const q = thumbFilterQuery;
    let matched = 0, firstMatch = -1, firstPageMatch = -1;
    const isNumQuery = /^\d+$/.test(q);
    thumbs.forEach((t, i) => {
      if (i >= slides.length) return;
      const title = slideTitle(slides[i]).toLowerCase();
      const pageHit = String(i + 1) === q || (String(i + 1).padStart(2, '0') === q && isNumQuery);
      const ok = !q || pageHit || title.includes(q) || (t.textContent || '').toLowerCase().includes(q);
      t.style.display = ok ? '' : 'none';
      if (ok) {
        matched++;
        if (firstMatch < 0) firstMatch = i;
        if (pageHit && firstPageMatch < 0) firstPageMatch = i;
      }
    });
    if (isNumQuery && firstPageMatch >= 0) firstMatch = firstPageMatch;
    const c = $('#lcs-count', shell);
    if (c) c.textContent = q ? `${matched} / ${slides.length}` : `${slides.length} 页`;
    thumbsEl.dataset.firstMatch = String(firstMatch);
  }

  function doDeleteSlide(idx) {
    const ok = deleteSlide(idx);
    if (!ok) return;
    sync();
    requestAnimationFrame(() => {
      const cur = $$('.lcs-thumb', thumbsEl).find((t) => t.classList.contains('current'));
      if (cur) try { cur.focus({ preventScroll: true }); } catch (_) {}
    });
    toast('已删除幻灯片', { label: '撤销', run: () => { undo(); sync(); } });
  }

  // -------------------------------------------------------------------------
  // right panels
  // -------------------------------------------------------------------------
  function buildThemes() {
    const host = $('#lcs-themes', shell);
    if (!host) return;
    host.innerHTML = '';
    themeList().forEach((t) => {
      const b = el('button', 'lcs-theme');
      b.dataset.theme = t.id;
      b.title = t.sub ? `${t.title} · ${t.sub}` : t.title;
      b.innerHTML = `<span class="lcs-theme-swatch" style="--sw:${t.bg};--sw-accent:${t.accent}"></span>
        <span class="lcs-theme-name">${escapeHtml(t.title)}</span>`;
      b.addEventListener('click', () => {
        const cur = document.documentElement.dataset.theme || '';
        const bar = $('#lcs-theme-restore', shell);
        if (cur !== t.id) {
          applyTheme(t.id);
          sync();
          if (bar) {
            bar.hidden = false;
            bar.innerHTML = `<span>已预览「${escapeHtml(t.title)}」</span><button class="lcs-btn mini" data-trestore="1">恢复原主题</button>`;
            const rb = bar.querySelector('[data-trestore]');
            if (rb) rb.addEventListener('click', () => {
              applyTheme(cur); bar.hidden = true; bar.innerHTML = ''; sync();
            });
          }
          if (cur === 'thu-ppt' && t.id !== 'thu-ppt') toast('已切换预览主题；若文字与底色撞色，可点上方「恢复原主题」');
          return;
        }
        applyTheme(t.id); sync();
      });
      host.appendChild(b);
    });
  }

  function buildLayouts() {
    const host = $('#lcs-layouts', shell);
    if (!host) return;
    host.innerHTML = '';
    LAYOUTS.forEach(([id, label]) => {
      const b = el('button', 'lcs-layout');
      b.dataset.layout = id;
      b.innerHTML = `<span class="lcs-layout-icon"></span><span>${escapeHtml(LAYOUT_LABEL[id] || label)}</span>`;
      b.addEventListener('click', () => { setSlideLayout(id); sync(); });
      host.appendChild(b);
    });
  }

  function buildTemplates() {
    const host = $('#lcs-templates', shell);
    if (!host) return;
    host.innerHTML = '';
    const templates = templateList();
    if (!templates.length) {
      host.innerHTML = '<div class="lcs-empty">当前项目没有登记 deck 模板。把模板放进插件并在 <code>longcarve-plugin.json</code> 的 <code>provides.deck.templates</code> 声明，构建时会自动出现。</div>';
      return;
    }
    templates.forEach((t) => {
      const b = el('button', 'lcs-template');
      b.dataset.template = t.id;
      b.innerHTML = `<span class="lcs-template-thumb" style="--tc:${t.plugin === 'deck' ? '#df5b3c' : '#2457c5'}"></span>
        <span><span class="lcs-template-name">${escapeHtml(t.title || t.id)}</span>
        <span class="lcs-template-desc">${escapeHtml(t.description || '')}</span></span>
        <span class="lcs-template-plus">＋</span>`;
      b.addEventListener('click', () => insertTemplate(t));
      host.appendChild(b);
    });
  }

  function updateThemes() {
    const cur = document.documentElement.dataset.theme || '';
    $$('.lcs-theme', shell).forEach((b) => b.classList.toggle('active', b.dataset.theme === cur));
  }

  function isAuthoredFixedSlide(s) {
    if (!s) return false;
    return s.classList.contains('thu-slide') || (document.documentElement.dataset.theme === 'thu-ppt' && !s.classList.contains('layout-driven'));
  }
  function updateLayouts() {
    const s = currentSlide();
    const cur = s ? layoutOf(s) : 'default';
    $$('.lcs-layout', shell).forEach((b) => b.classList.toggle('active', b.dataset.layout === cur));
    const fixed = isAuthoredFixedSlide(s);
    const grid = $('#lcs-layouts', shell), note = $('#lcs-layout-note', shell);
    if (grid) grid.hidden = fixed;
    if (note) note.hidden = !fixed;
  }

  function insertTemplate(t) {
    if (!t || !t.html) return;
    const node = nodeFromHTML(t.html);
    if (!node) { toast('模板 HTML 里没有 section.slide'); return; }
    const sid = 'n' + (++uid).toString(36);
    node.dataset.sid = sid;
    store.created[sid] = t.html;
    const targetIdx = editIdx + 1;
    insertSlideNode(node, targetIdx);
    assignEids(); assignPids(); applyTextStyles(); setEditableText(true); setEditableNotes(true);
    showSlide(targetIdx);
    sync();
    toast(`已插入：${t.title || t.id}`);
  }

  // -------------------------------------------------------------------------
  // page knobs (same model as editor.js; rendered in the inspector, not as a
  // floating panel over the stage)
  // -------------------------------------------------------------------------
  function buildKnobs() {
    const host = $('#lcs-knobs', shell);
    if (!host) return;
    const sec = $('#lcs-knob-sec', shell);
    const s = currentSlide();
    const knobs = s ? parseKnobs(s) : [];
    if (sec) sec.hidden = !knobs.length;
    if (!knobs.length) { host.innerHTML = ''; return; }
    const sid = currentSid();
    host.innerHTML = '';
    knobs.forEach((k) => {
      const row = el('label', 'lcs-knob-row');
      const v = knobValue(sid, k);
      row.innerHTML = `<span class="lcs-knob-name">${escapeHtml(k.name)}</span>`;
      let input;
      if (k.type === 'range') {
        input = el('input');
        input.type = 'range'; input.min = k.min; input.max = k.max; input.step = 1; input.value = v;
      } else {
        input = el('select');
        k.options.forEach((o) => {
          const op = el('option'); op.value = o; op.textContent = o;
          if (o === String(v)) op.selected = true;
          input.appendChild(op);
        });
      }
      const val = el('span', 'lcs-knob-val', String(v));
      input.addEventListener('input', () => {
        const st = slideStoreBySid(sid);
        st.knobs = st.knobs || {};
        st.knobs[k.name] = k.type === 'range' ? +input.value : input.value;
        val.textContent = String(st.knobs[k.name]);
        applyKnobsToSlide(s);
        save();
      });
      row.append(input, val);
      host.appendChild(row);
    });
  }

  // -------------------------------------------------------------------------
  // notes
  // -------------------------------------------------------------------------
  function noteText(slide) {
    const n = noteEl(slide);
    if (!n) return '';
    const body = n.querySelector('.notes-body') || n;
    return (body.innerText || body.textContent || '').trim();
  }

  function setNoteText(slide, text) {
    const sid = sidOf(slide);
    let n = noteEl(slide);
    if (!n) n = ensureNoteEl(slide, true);
    const body = n.querySelector('.notes-body') || n;
    if (n.classList.contains('notes-editing') && body.classList.contains('notes-body')) {
      body.textContent = text;
      notesModel(sid).text = noteHtml(n);
      save();
    } else {
      n.textContent = text;
      notesModel(sid).text = escapeHtml(text).replace(/\n/g, '<br>');
      save();
    }
  }

  function syncNotes() {
    if (!shell) return;
    const s = currentSlide();
    const ctx = $('#lcs-notes-context', shell);
    if (ctx) ctx.textContent = s ? `第 ${editIdx + 1} 页 · ${slideTitle(s)}` : '';
    const ta = $('#lcs-notes', shell);
    if (!ta || document.activeElement === ta) return;
    ta.value = s ? noteText(s) : '';
    const c = $('#lcs-notes-count', shell);
    if (c) c.textContent = `${ta.value.length} 字`;
    if (window.__lcDeckEditor && window.__lcDeckEditor.refreshNoteChips) {
      window.__lcDeckEditor.refreshNoteChips();
    }
  }

  function onNoteInput() {
    const s = currentSlide();
    if (!s) return;
    clearTimeout(noteTimer);
    const ta = $('#lcs-notes', shell);
    const c = $('#lcs-notes-count', shell);
    if (c) c.textContent = `${ta.value.length} 字`;
    noteTimer = setTimeout(() => { setNoteText(s, ta.value); }, 180);
  }

  // -------------------------------------------------------------------------
  // inspect + selection bar
  // -------------------------------------------------------------------------
  function updatePageInfo() {
    const host = $('#lcs-pageinfo', shell);
    if (!host) return;
    const slides = liveSlides();
    const s = currentSlide();
    if (!s) { host.innerHTML = ''; return; }
    const sid = sidOf(s);
    const blocks = (store.slides[sid] && store.slides[sid].blocks) || [];
    const layout = LAYOUT_LABEL[layoutOf(s)] || layoutOf(s) || '默认';
    host.innerHTML = `
      <div class="lcs-info-card">
        <div class="lcs-inspect-row"><b>页码</b><span>第 ${editIdx + 1} / ${slides.length} 页</span></div>
        <div class="lcs-inspect-row"><b>标题</b><span>${escapeHtml(slideTitle(s))}</span></div>
        <div class="lcs-inspect-row"><b>版式</b><span>${escapeHtml(layout)}</span></div>
        <div class="lcs-inspect-row"><b>自由块</b><span>${blocks.length} 个</span></div>
      </div>`;
    const psum = $('#lcs-page-summary', shell);
    if (psum) psum.textContent = `当前页 · 第 ${editIdx + 1} / ${slides.length} 页`;
  }

  function rgbHex(rgb) {
    const m = /(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(String(rgb || ''));
    if (!m) return '#222222';
    return '#' + [m[1], m[2], m[3]].map((n) => Math.max(0, Math.min(255, +n)).toString(16).padStart(2, '0')).join('');
  }

  function currentSelTarget() {
    if (typeof textEditEl !== 'undefined' && textEditEl && textEditEl.isConnected) return textEditEl;
    const inf = selectedInfo();
    if (inf && inf.el) return inf.el;
    if (typeof selectedAuthoredEl !== 'undefined' && selectedAuthoredEl && selectedAuthoredEl.isConnected) return selectedAuthoredEl;
    return null;
  }

  function applyAuthoredStyleMulti(prop, val, noRefresh) {
    let list = (typeof allSelectedAuthored === 'function') ? allSelectedAuthored().filter((x) => x.isConnected && x.dataset.eid && x.tagName !== 'TABLE') : [];
    if (typeof textEditEl !== 'undefined' && textEditEl && textEditEl.dataset.eid && list.indexOf(textEditEl) < 0) list = [textEditEl];
    if (!list.length && selectedAuthoredEl && selectedAuthoredEl.dataset.eid && selectedAuthoredEl.tagName !== 'TABLE') list = [selectedAuthoredEl];
    if (!list.length) { toast('请先选中文字或单元格（整表格式请点具体单元格调整）'); return; }
    list.forEach((el) => {
      const slide = el.closest('section.slide'); if (!slide) return;
      const st = slideStoreBySid(sidOf(slide));
      st.styles ||= {};
      const cur = Object.assign({}, st.styles[el.dataset.eid] || {});
      if (val === '') delete cur[prop]; else cur[prop] = val;
      st.styles[el.dataset.eid] = cur;
      el.style[prop] = val === null ? '' : String(val);
    });
    saveNow(); updateStage();
    if (typeof paintSelLayer === 'function') paintSelLayer();
    if (!noRefresh) updateInspect();
  }

  function runSelAction(a) {
    if (a === 'align-left' || a === 'align-center' || a === 'align-right') {
      const m = a === 'align-left' ? 'left' : a === 'align-center' ? 'hcen' : 'right';
      if (typeof alignAnySelection === 'function') alignAnySelection(m); else alignSelection(m);
      return;
    }
    if (a && a.indexOf('salign:') === 0) a = 'sal-' + a.slice(7);
    const info = selectedInfo();
    const authT = typeof textEditEl !== 'undefined' && textEditEl ? textEditEl : selectedAuthoredEl;
    if (!info && authT) {
      const cs = getComputedStyle(authT);
      const curFs = parseFloat(cs.fontSize) || 18;
      if (a === 'fs-up' || a === 'fs-down') applyAuthoredStyleMulti('fontSize', Math.max(8, Math.min(120, curFs + (a === 'fs-up' ? 2 : -2))) + 'px');
      else if (a === 'bold') applyAuthoredStyleMulti('fontWeight', (parseInt(cs.fontWeight, 10) >= 600) ? '400' : '700');
      else if (a === 'italic') applyAuthoredStyleMulti('fontStyle', cs.fontStyle === 'italic' ? 'normal' : 'italic');
      else if (a === 'sal-left' || a === 'sal-center' || a === 'sal-right') applyAuthoredStyleMulti('textAlign', a.slice(4));
      else if (a === 'brush') { if (typeof toggleFormatBrush === 'function') toggleFormatBrush(); updateStageHint(); }
      else if (a === 'reset') resetSelectedAuthoredAll();
      else if (a === 'reimg') chooseImageIntoBlock({ authoredEl: authT });
      else if (a === 'dup') duplicateAnySelected();
      else if (a === 'delete') deleteAnySelected();
      else if (a === 'menu') { const r = authT.getBoundingClientRect(); openCtxMenu(r.left + r.width / 2, Math.max(50, r.top - 10)); }
      sync();
      return;
    }
    if (a === 'front' || a === 'back') bumpLayer(a);
    else if (a === 'lock') toggleLock();
    else if (a === 'dup') { duplicateSelected(); }
    else if (a === 'delete') deleteSelected();
    else if (a === 'demote') { demoteSelectedBlock(); }
    else if (a === 'fs-up' || a === 'fs-down') {
      if (!info) return;
      const body = info.el.querySelector('.eb-body');
      const curFs = info.model.fontSize || (body ? Math.round(parseFloat(getComputedStyle(body).fontSize) || 18) : 18);
      info.model.fontSize = Math.max(8, Math.min(120, curFs + (a === 'fs-up' ? 2 : -2)));
      renderBlock(info.slide, info.sid, info.model); saveNow(); updateStage();
    } else if (a === 'bold') {
      if (!info) return;
      info.model.bold = !info.model.bold;
      renderBlock(info.slide, info.sid, info.model); saveNow();
    } else if (a === 'sal-left' || a === 'sal-center' || a === 'sal-right') {
      if (!info) return;
      info.model.align = a.slice(4);
      renderBlock(info.slide, info.sid, info.model); saveNow();
    } else if (a === 'brush') {
      if (typeof toggleFormatBrush === 'function') toggleFormatBrush();
      updateStageHint();
    } else if (a === 'change-img') {
      if (!info) return;
      chooseImageIntoBlock({ slide: info.slide, sid: info.sid, m: info.model, el: info.el });
    }
    sync();
  }

  function alignIconSvg(kind) {
    const paths = {
      left: '<path d="M2.5 3v10M5 5h8M5 11h5"/>',
      center: '<path d="M8 3v10M4 5h8M5.5 11h5"/>',
      right: '<path d="M13.5 3v10M3 5h8M6 11h5"/>',
      top: '<path d="M3 2.5h10M5 5v8M11 5v5" transform="rotate(90 8 8)"/>',
      vcen: '<path d="M3 8h10M5 4v8M11 5.5v5"/>',
      bottom: '<path d="M2.5 8h10M5 5v6M11 7v4"/>',
    };
    // crisp geometric line-align icons (no rotated confusion)
    const clean = {
      left: '<path d="M3 2.5v11"/><path d="M6 4.5h7M6 11.5h4.5"/>',
      hcen: '<path d="M8 2.5v11"/><path d="M4 4.5h8M5.5 11.5h5"/>',
      right: '<path d="M13 2.5v11"/><path d="M3 4.5h7M5.5 11.5h4.5"/>',
      top: '<path d="M2.5 3h11"/><path d="M4.5 6v7M11.5 6v4.5"/>',
      vcen: '<path d="M2.5 8h11"/><path d="M4.5 4v8M10.5 6v4"/>',
      bottom: '<path d="M2.5 13h11"/><path d="M4.5 3v7M10.5 5.5v4.5"/>',
    }[kind] || '<path d="M3 4h10M3 8h10M3 12h10"/>';
    if (kind === 'center') return '<svg class="lcs-svg" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2v12M3.5 5h9M5 11h6"/></svg>';
    return `<svg class="lcs-svg" viewBox="0 0 16 16" aria-hidden="true">${clean}</svg>`;
  }
  function cellColIndex(cell) {
    return cell && cell.parentElement ? Array.from(cell.parentElement.children).indexOf(cell) : 0;
  }
  function alignLabelBtns() {
    return [['left', '左对齐'], ['hcen', '水平居中'], ['right', '右对齐'],
            ['top', '顶对齐'], ['vcen', '垂直居中'], ['bottom', '底对齐']]
      .map(([k, label]) => `<button class="lcs-btn sm lcs-pill-btn" data-align="${k}" title="${label}（1 个对象=相对页面，多个=相互对齐）">${alignIconSvg(k)}<span class="lcs-ico-cap">${label}</span></button>`).join('');
  }

  function bindInspectActions() {
    const host = $('#lcs-inspect', shell);
    if (!host) return;
    host.querySelectorAll('[data-sact]').forEach((b) => b.addEventListener('click', () => runSelAction(b.dataset.sact)));
    host.querySelectorAll('[data-align]').forEach((b) => b.addEventListener('click', () => {
      if (typeof alignAnySelection === 'function') alignAnySelection(b.dataset.align); else alignSelection(b.dataset.align);
      saveNow(); sync();
    }));
    host.querySelectorAll('[data-dist]').forEach((b) => b.addEventListener('click', () => {
      distributeSelection(b.dataset.dist); saveNow(); sync();
    }));
    host.querySelectorAll('[data-geom]').forEach((inp) => inp.addEventListener('change', () => {
      const info = selectedInfo(); if (!info) return;
      const prop = inp.dataset.geom;
      const v = parseFloat(inp.value);
      if (!Number.isFinite(v)) { updateInspect(); return; }
      if (prop === 'w') info.model.w = Math.max(40, Math.round(v));
      else if (prop === 'h') info.model.h = Math.max(16, Math.round(v));
      else info.model[prop] = Math.round(v);
      renderBlock(info.slide, info.sid, info.model);
      saveNow(); updateStage(); updateInspect();
    }));
    host.querySelectorAll('input[data-bstyle]').forEach((inp) => {
      const ev = inp.tagName === 'INPUT' && inp.type === 'color' ? 'input' : 'change';
      inp.addEventListener(ev, () => {
        const info = selectedInfo(); if (!info) return;
        const prop = inp.dataset.bstyle;
        if (prop === 'fontSize') info.model.fontSize = Math.max(8, Math.min(120, parseFloat(inp.value) || 18));
        else if (prop === 'color') info.model.color = inp.value;
        else if (prop === 'align') info.model.align = inp.value;
        renderBlock(info.slide, info.sid, info.model); saveNow(); updateStage(); updateInspect();
      });
    });
    // Authored object typography overrides (persisted in store.slides[sid].styles[eid])
    const applyAst = (prop, val, noRefresh) => applyAuthoredStyleMulti(prop, val, noRefresh);
    host.querySelectorAll('[data-fs-step]').forEach((b) => b.addEventListener('click', () => {
      const src = (typeof textEditEl !== 'undefined' && textEditEl) ? textEditEl : selectedAuthoredEl;
      if (!src) return;
      const cur = parseFloat(getComputedStyle(src).fontSize) || 18;
      applyAst('fontSize', Math.max(8, Math.min(120, Math.round(cur + parseFloat(b.dataset.fsStep)))) + 'px');
    }));
    host.querySelectorAll('[data-dist-any]').forEach((b) => b.addEventListener('click', () => { if (typeof distributeAnySelection === 'function') distributeAnySelection(b.dataset.distAny); updateInspect(); }));
    host.querySelectorAll('[data-eq-any]').forEach((b) => b.addEventListener('click', () => { if (typeof equalSizeAny === 'function') equalSizeAny(b.dataset.eqAny); updateInspect(); }));
    host.querySelectorAll('[data-colw]').forEach((inp) => inp.addEventListener('change', () => {
      const cell = selectedAuthoredEl; if (!cell) return;
      const tbl = cell.closest('table'); if (!tbl || !tbl.dataset.eid) return;
      const cols = currentTableColWidths(tbl);
      const colIdx = cell.parentElement ? Array.from(cell.parentElement.children).indexOf(cell) : -1;
      if (colIdx < 0 || colIdx >= cols.length) return;
      cols[colIdx] = Math.max(36, Math.round(parseFloat(inp.value) || cols[colIdx]));
      const st = slideStoreBySid(sidOf(tbl.closest('section.slide')));
      st.tblCols ||= {}; st.tblCols[tbl.dataset.eid] = cols;
      applyTableColStylesFor(tbl, cols);
      saveNow(); updateStage(); paintSelLayer(); updateInspect();
    }));
    host.querySelectorAll('[data-ageo]').forEach((inp) => inp.addEventListener('change', () => {
      const el = selectedAuthoredEl; if (!el || !el.dataset.eid) return;
      const slide = el.closest('section.slide'); if (!slide) return;
      const st = slideStoreBySid(sidOf(slide));
      st.geo ||= {};
      const g = Object.assign({ dx: 0, dy: 0 }, st.geo[el.dataset.eid] || {});
      const prop = inp.dataset.ageo;
      const v = parseFloat(inp.value);
      if (!Number.isFinite(v)) { updateInspect(); return; }
      if (prop === 'w') {
        g.w = Math.max(20, Math.round(v));
        if (el.tagName === 'TABLE' && st.tblCols && Array.isArray(st.tblCols[el.dataset.eid]) && el.offsetWidth > 0) {
          const ratio = g.w / el.offsetWidth;
          st.tblCols[el.dataset.eid] = st.tblCols[el.dataset.eid].map((c) => Math.max(24, Math.round(c * ratio)));
        }
      } else g[prop] = Math.round(v);
      st.geo[el.dataset.eid] = g;
      applyTextStyles();
      if (el.tagName === 'TABLE' && st.tblCols && st.tblCols[el.dataset.eid]) applyTableColStylesFor(el, st.tblCols[el.dataset.eid]);
      el.classList.add('lc-authored-sel');
      saveNow(); updateStage(); paintSelLayer(); updateInspect();
    }));
    host.querySelectorAll('[data-astyle-num]').forEach((inp) => inp.addEventListener('change', () => {
      const v = Math.max(8, Math.min(96, parseFloat(inp.value) || 18));
      applyAst('fontSize', v + 'px');
    }));
    host.querySelectorAll('[data-astyle-toggle]').forEach((b) => b.addEventListener('click', () => {
      const el = selectedAuthoredEl; if (!el) return;
      const cs = getComputedStyle(el);
      const kind = b.dataset.astyleToggle;
      if (kind === 'fontWeight') {
        const on = !(parseInt(cs.fontWeight, 10) >= 600 || cs.fontWeight === 'bold');
        applyAst('fontWeight', on ? '700' : '400');
      } else if (kind === 'fontStyle') {
        applyAst('fontStyle', cs.fontStyle === 'italic' ? 'normal' : 'italic');
      }
    }));
    host.querySelectorAll('[data-astyle-color]').forEach((inp) => {
      inp.addEventListener('input', () => applyAst('color', inp.value, true));
      inp.addEventListener('change', () => updateInspect());
    });
    host.querySelectorAll('[data-astyle-align]').forEach((b) => b.addEventListener('click', () => applyAst('textAlign', b.dataset.astyleAlign)));
    host.querySelectorAll('[data-authored-act]').forEach((b) => b.addEventListener('click', () => {
      const el = selectedAuthoredEl;
      const act = b.dataset.authoredAct;
      if (act === 'insert-md') { insertElementByKind('markdown'); return; }
      if (act === 'selall') { selectAllObjects(); sync(); return; }
      if (act === 'present') { presentFromHere(); return; }
      if (act === 'paste') { pasteClipboard(); sync(); return; }
      if (act === 'copy') { copySelected(); sync(); return; }
      if (act === 'dup') { duplicateAnySelected(); sync(); return; }
      if (act === 'del') { deleteAnySelected(); sync(); return; }
      if (act === 'clear') { clearSelection(); clearAuthoredSelection(); sync(); return; }
      if (act === 'paintfmt') { toggleFormatBrush(); updateStageHint(); updateInspect(); return; }
      if (!el || !el.isConnected) return;
      if (act === 'seltable') { const t = el.closest('table') || el; selectAuthored(t); return; }
      if (act === 'edit') beginTextEdit(el);
      else if (act === 'replaceimg') { chooseImageIntoBlock({ authoredEl: el }); }
      else if (act === 'resetall') { resetSelectedAuthoredAll(); toast('已恢复原始位置、尺寸与列宽'); }
      else if (act === 'resetgeo') {
        const slide = el.closest('section.slide'); if (!slide) return;
        const st = slideStoreBySid(sidOf(slide));
        if (st.geo) delete st.geo[el.dataset.eid];
        applyTextStyles(); saveNow(); sync();
        toast('已恢复原始位置');
      }
      else if (act === 'promote') {
        const bEl = promoteElement(el);
        if (bEl) { selectBlock(bEl); sync(); toast('已转为自由块，可任意拖动与缩放'); }
        else toast('该元素已在自由层中');
      }
    }));
  }

  function updateInspect() {
    const host = $('#lcs-inspect', shell);
    if (!host) return;
    const info = selectedInfo();
    const nAll = (typeof allSelectedEls === 'function') ? allSelectedEls().length : (info ? 1 : 0);
    const kicker = $('#lcs-obj-kicker', shell);
    if (kicker) kicker.textContent = nAll > 1 ? `选中对象（${nAll} 个）` : '选中对象';
    if (nAll > 1) {
      const blocksN = selectionEls().length;
      const authList = allSelectedAuthored();
      const txtTargets = authList.filter((x) => x.dataset.eid && x.tagName !== 'TABLE');
      const primaryA = authList[0] || null;
      const csA = primaryA ? getComputedStyle(primaryA) : null;
      const canHide = authList.some((x) => x.tagName === 'IMG' || (x.dataset.shape === '1' && !(x.textContent || '').trim()));
      host.innerHTML = `
        <div class="lcs-info-card">
          <div class="lcs-inspect-row"><b>多选</b><span>共 ${nAll} 个对象（自由块 ${blocksN} · 页面元素 ${authList.length}）</span></div>
          <p class="lcs-mini-tip">一起拖动或按方向键整体移动；对齐以选中组边界为基准（只选 1 个时相对页面居中/对齐）。</p>
        </div>
        <div class="lcs-kicker" style="margin-top:10px">对齐</div>
        <div class="lcs-icon-grid lcs-align6">${alignLabelBtns()}</div>
        <div class="lcs-align-grid lcs-grid2">
          <button class="lcs-btn sm" data-dist-any="h" ${nAll >= 3 ? '' : 'disabled'} title="水平方向等距分布（需 ≥3 个对象）">水平等距</button>
          <button class="lcs-btn sm" data-dist-any="v" ${nAll >= 3 ? '' : 'disabled'} title="垂直方向等距分布（需 ≥3 个对象）">垂直等距</button>
          <button class="lcs-btn sm" data-eq-any="w" title="统一为首个选中对象的宽度">等宽</button>
          <button class="lcs-btn sm" data-eq-any="h" title="统一为首个选中对象的高度">等高</button>
        </div>
        ${txtTargets.length ? `
        <div class="lcs-prop-card" style="margin-top:10px">
          <div class="lcs-prop-row lcs-fs-row">
            <span class="lcs-prop-label">字号</span>
            <button class="lcs-btn sm" data-fs-step="-2" title="减小 2px">−</button>
            <input class="lcs-num-input" type="number" min="8" max="120" value="${csA ? Math.round(parseFloat(csA.fontSize) || 18) : 18}" data-astyle-num="fontSize" title="批量设置字号">
            <button class="lcs-btn sm" data-fs-step="2" title="增大 2px">＋</button>
            <button class="lcs-btn sm" data-astyle-toggle="fontWeight" title="加粗/取消加粗"><b>B</b></button>
            <label class="lcs-color-wrap" title="文字颜色"><input type="color" value="${csA ? rgbHex(csA.color) : '#222222'}" data-astyle-color="color"></label>
          </div>
          <div class="lcs-align-row">
            <span class="lcs-prop-label">对齐</span>
            ${['left', 'center', 'right'].map((al) => `<button class="lcs-btn sm lcs-ico-btn" data-astyle-align="${al}" title="文字${al === 'left' ? '左' : al === 'center' ? '居' : '右'}对齐">${alignIconSvg(al)}</button>`).join('')}
          </div>
        </div>` : ''}
        <div class="lcs-inspect-actions" style="margin-top:10px">
          <button class="lcs-btn sm" data-authored-act="paintfmt" ${txtTargets.length || selectedBlockEl ? '' : 'disabled'}>🖌 格式刷</button>
          <button class="lcs-btn sm" data-authored-act="dup">复制一份 (⌘D)</button>
          <button class="lcs-btn sm" data-authored-act="copy">复制 (⌘C)</button>
          <button class="lcs-btn sm" data-authored-act="paste" ${canPaste() ? '' : 'disabled'}>粘贴 (⌘V)</button>
          <button class="lcs-btn sm" data-authored-act="clear" style="grid-column:1/-1">取消全部选择 (Esc)</button>
          ${(blocksN || canHide) ? `<button class="lcs-btn sm danger" data-authored-act="del" style="grid-column:1/-1">${canHide && !blocksN ? '隐藏选中图形/图片（可撤销）' : '删除选中对象 (Del)'}</button>` : ''}
        </div>`;
      bindInspectActions();
      positionSelbar(null);
      return;
    }
    if (!info) {
      if (selectedAuthoredEl && selectedAuthoredEl.isConnected) {
        const el = selectedAuthoredEl;
        const cs = getComputedStyle(el);
        const isBold = parseInt(cs.fontWeight, 10) >= 600 || cs.fontWeight === 'bold';
        const isItalic = cs.fontStyle === 'italic';
        const curAlign = (cs.textAlign === 'start' || cs.textAlign === 'left') ? 'left' : cs.textAlign;
        const hasText = (el.textContent || '').trim().length > 0;
        const isCell = /^(TD|TH)$/.test(el.tagName);
        const isTable = el.tagName === 'TABLE';
        const isImg = el.tagName === 'IMG';
        const tagLabel = isImg ? '图片' : isTable ? '表格（整表）' : isCell ? (el.tagName === 'TH' ? '表头单元格' : '表格单元格')
          : (el.dataset.shape === '1' && !hasText ? '色块 / 形状'
            : ({ H1: '一级标题', H2: '标题', H3: '小标题', H4: '小标题', P: '正文段落', LI: '列表项' }[el.tagName] || (hasText ? '模板文本框' : '形状')));
        const rawTxt = (el.textContent || '').replace(/\s+/g, ' ').trim();
        const snippet = rawTxt.length > 18 ? rawTxt.slice(0, 18) + '…' : rawTxt;
        const asid = sidOf(el.closest('section.slide')), eid = el.dataset.eid || '';
        const ast = store.slides[asid] || {};
        const ag = (ast.geo && ast.geo[eid]) || {};
        const hasOffset = !!(ag.dx || ag.dy || ag.w || ag.h || (ast.tblCols && ast.tblCols[eid]));
        const canPromote = !!el.dataset.pid && !el.closest('.promoted-hidden') && !isCell && !isTable;
        const inTable = el.closest('table');
        const curFont = Math.round(parseFloat(cs.fontSize) || 18);
        // Column index & width for cell inspector
        let colIdx = 0, curColW = 0;
        if (isCell && inTable) {
          colIdx = cellColIndex(el);
          const widths = (ast.tblCols && ast.tblCols[inTable.dataset.eid]) || currentTableColWidths(inTable);
          curColW = Math.round(widths[colIdx] || el.offsetWidth || 100);
        }
        host.innerHTML = `
          <div class="lcs-info-card lcs-obj-head-card">
            <div class="lcs-obj-head-row"><span class="lcs-chip">${tagLabel}</span><span class="lcs-obj-dim">${el.offsetWidth} × ${el.offsetHeight}</span></div>
            ${hasText && !isTable ? `<div class="lcs-obj-snippet" title="${escapeHtml(rawTxt)}">${escapeHtml(snippet)}</div>` : (isTable ? '<div class="lcs-obj-snippet">拖左上 ⊞ 移动整表；拖粉色列线调列宽</div>' : '')}
          </div>
          ${isCell ? `
          <div class="lcs-kicker" style="margin-top:10px">列宽（舞台像素）</div>
          <div class="lcs-cell-geom-row">
            <label class="lcs-colw-label">第 ${colIdx + 1} 列 <input class="lcs-num-input" type="number" min="36" value="${curColW}" data-colw title="当前列宽 px，改后整表宽度同步调整"></label>
            <button class="lcs-btn sm" data-authored-act="seltable" title="选中整张表后可整体移动或缩放">选中整张表</button>
          </div>` : `
          <div class="lcs-kicker" style="margin-top:10px">位置偏移与宽度</div>
          <div class="lcs-ageo-grid ${isImg || isTable ? 'cols4' : ''}">
            <label>ΔX<input class="lcs-num-input" type="number" step="5" value="${Math.round(ag.dx || 0)}" data-ageo="dx" title="水平位移 px（相对原始位置）"></label>
            <label>ΔY<input class="lcs-num-input" type="number" step="5" value="${Math.round(ag.dy || 0)}" data-ageo="dy" title="垂直位移 px（相对原始位置）"></label>
            <label>宽<input class="lcs-num-input" type="number" min="20" value="${Math.round(ag.w || el.offsetWidth)}" data-ageo="w" title="宽度 px"></label>
            ${isImg ? `<label>高<input class="lcs-num-input" type="number" min="12" value="${Math.round(ag.h || el.offsetHeight)}" data-ageo="h" title="高度 px"></label>` : (isTable ? `<label class="lcs-dim-ro" title="表格高度随内容自适应">高<span>自适应</span></label>` : '')}
          </div>`}
          ${!isTable ? `
          <div class="lcs-prop-card">
            <div class="lcs-prop-row lcs-fs-row">
              <span class="lcs-prop-label">字号</span>
              <button class="lcs-btn sm" data-fs-step="-2" title="减小字号 (-2px)">−</button>
              <input class="lcs-num-input" type="number" min="8" max="120" value="${curFont}" data-astyle-num="fontSize" title="字号 (px)">
              <button class="lcs-btn sm" data-fs-step="2" title="增大字号 (+2px)">＋</button>
              <button class="lcs-btn sm ${isBold ? 'active' : ''}" data-astyle-toggle="fontWeight" title="加粗 / 取消加粗 (B)"><b>B</b></button>
              <button class="lcs-btn sm ${isItalic ? 'active' : ''}" data-astyle-toggle="fontStyle" title="斜体 (I)"><i>I</i></button>
              <label class="lcs-color-wrap" title="文字颜色"><input type="color" value="${rgbHex(cs.color)}" data-astyle-color="color"></label>
            </div>
            <div class="lcs-align-row">
              <span class="lcs-prop-label">对齐</span>
              <div class="lcs-align-btns">
                ${['left', 'center', 'right'].map((al) => `<button class="lcs-btn sm lcs-ico-btn ${curAlign === al ? 'active' : ''}" data-astyle-align="${al}" title="${al === 'left' ? '左对齐' : al === 'center' ? '居中对齐' : '右对齐'}">${alignIconSvg(al)}</button>`).join('')}
              </div>
              <button class="lcs-btn sm lcs-brush-btn ${typeof formatBrush !== 'undefined' && formatBrush ? 'active' : ''}" data-authored-act="paintfmt" title="格式刷：把此对象的字体格式刷到别的文字（按住 Alt 连续刷）">格式刷</button>
            </div>
          </div>` : ''}
          <div class="lcs-inspect-actions">
            ${isImg ? '<button class="lcs-btn sm" data-authored-act="replaceimg">▧ 更换图片…</button>' : ''}
            <button class="lcs-btn sm" data-authored-act="resetall" ${hasOffset ? '' : ''} title="恢复原始位置、宽度、高度与列宽">↺ 复位位置尺寸</button>
            ${!isCell && !isTable ? `<button class="lcs-btn sm" data-authored-act="dup">复制一份</button>` : ''}
            ${inTable && !isTable ? '<button class="lcs-btn sm" data-authored-act="seltable">选中整张表</button>' : ''}
            ${canPromote ? '<button class="lcs-btn sm" data-authored-act="promote" title="转为画布自由层对象（非破坏原排版快照）">转为自由块</button>' : ''}
          </div>`;
        bindInspectActions();
        positionSelbar(currentSelTarget());
        return;
      }
      host.innerHTML = `<div class="lcs-empty-state">
          <div class="lcs-empty-title">未选中画布对象</div>
          <p class="lcs-mini-tip">单击对象选中并拖动；<b>双击</b>文字直接改字；在空白处按住拖出<b>框选矩形</b>批量选择；<b>Shift</b> 加选，<b>Tab</b> 依次切换。</p>
        </div>
        <div class="lcs-inspect-actions" style="margin-top:10px">
          <button class="lcs-btn sm" data-authored-act="insert-md">＋ 插入文本框</button>
          <button class="lcs-btn sm" data-authored-act="selall">全选本页对象 (⌘A)</button>
          <button class="lcs-btn sm primary" data-authored-act="present" style="grid-column:1/-1">▶ 从本页开始演讲者放映</button>
        </div>`;
      bindInspectActions();
      positionSelbar(null);
      return;
    }
    const m = info.model;
    const typeLabel = { markdown: '文本框 (Markdown)', image: '图片', html: m.promoted != null ? '自由块（原页面元素）' : 'HTML 块' }[m.type] || m.type || '自由块';
    const body = info.el.querySelector('.eb-body');
    const curFs = m.fontSize || (body ? Math.round(parseFloat(getComputedStyle(body).fontSize) || 18) : 18);
    const curColor = m.color || (body ? rgbHex(getComputedStyle(body).color) : '#222222');
    const curAlign = m.align || 'left';
    const wVal = Math.round(m.w || info.el.offsetWidth || 0);
    const hVal = Math.round(info.el.offsetHeight || m.h || 0);
    const multi = selectionEls().length;
    host.innerHTML = `
      <div class="lcs-info-card">
        <div class="lcs-inspect-row"><b>类型</b><span>${escapeHtml(typeLabel)}${multi > 1 ? `（已多选 ${multi} 块）` : ''}</span></div>
      </div>
      <div class="lcs-geom-grid" title="位置与尺寸（舞台像素，回车生效）">
        <label>X<input class="lcs-num-input" type="number" value="${Math.round(m.x || 0)}" data-geom="x"></label>
        <label>Y<input class="lcs-num-input" type="number" value="${Math.round(m.y || 0)}" data-geom="y"></label>
        <label>宽<input class="lcs-num-input" type="number" min="40" value="${wVal}" data-geom="w"></label>
        <label>高<input class="lcs-num-input" type="number" min="16" value="${hVal}" data-geom="h"></label>
      </div>
      <div class="lcs-prop-row">
        <span class="lcs-prop-label">字号</span>
        <input class="lcs-num-input" type="number" min="8" max="120" value="${curFs}" data-bstyle="fontSize" title="字号 (px)">
        <button class="lcs-btn sm ${m.bold ? 'active' : ''}" data-sact="bold" title="加粗"><b>B</b></button>
        <label class="lcs-color-wrap" title="文字颜色"><input type="color" value="${curColor}" data-bstyle="color"></label>
      </div>
      <div class="lcs-prop-row">
        <span class="lcs-prop-label">对齐</span>
        <button class="lcs-btn sm ${curAlign === 'left' ? 'active' : ''}" data-bstyle="align" data-val="left">左</button>
        <button class="lcs-btn sm ${curAlign === 'center' ? 'active' : ''}" data-bstyle="align" data-val="center">中</button>
        <button class="lcs-btn sm ${curAlign === 'right' ? 'active' : ''}" data-bstyle="align" data-val="right">右</button>
      </div>
      <div class="lcs-kicker" style="margin-top:12px">排列与分布（Shift 点击画布可多选）</div>
      <div class="lcs-icon-grid lcs-align6">${alignLabelBtns()}</div>
      <div class="lcs-prop-row" style="margin-top:6px">
        <span class="lcs-prop-label">分布</span>
        <button class="lcs-btn sm" data-dist="h" ${multi < 3 ? 'disabled' : ''} title="水平等距（需选中 3 个以上）">水平等距</button>
        <button class="lcs-btn sm" data-dist="v" ${multi < 3 ? 'disabled' : ''} title="垂直等距（需选中 3 个以上）">垂直等距</button>
      </div>
      <div class="lcs-inspect-actions">
        <button class="lcs-btn sm" data-sact="front">置顶</button>
        <button class="lcs-btn sm" data-sact="back">置底</button>
        <button class="lcs-btn sm" data-sact="lock">${m.locked ? '解锁' : '锁定'}</button>
        <button class="lcs-btn sm" data-sact="dup">复制</button>
        ${m.promoted != null ? '<button class="lcs-btn sm" data-sact="demote" style="grid-column:1/-1">收回流内（还原到原版面位置）</button>' : ''}
        ${m.type === 'image' ? '<button class="lcs-btn sm" data-sact="change-img" style="grid-column:1/-1">更换图片…</button>' : ''}
        <button class="lcs-btn sm" data-sact="brush" title="格式刷：将此文本框的字体格式应用到其他文字">格式刷</button>
        <button class="lcs-btn sm danger" data-sact="delete">删除选中块 (Del)</button>
      </div>`;
    // Align buttons with data-bstyle also carry data-val; bind explicitly here.
    host.querySelectorAll('[data-bstyle="align"]').forEach((b) => {
      b.onclick = () => {
        const inf = selectedInfo(); if (!inf) return;
        inf.model.align = b.dataset.val || 'left';
        renderBlock(inf.slide, inf.sid, inf.model); saveNow(); updateInspect();
      };
    });
    bindInspectActions();
    // Prevent generic data-bstyle change handler double-firing on align buttons (they are buttons, only 'change' bound on inputs so safe).
    positionSelbar(currentSelTarget());
  }

  function buildSelectionBar() {
    selbar = el('div');
    selbar.id = 'lc-selbar';
    selbar.dataset.editorChrome = '1';
    document.body.appendChild(selbar);
    // Keep text caret / text selection alive while clicking toolbar buttons
    selbar.addEventListener('mousedown', (e) => { if (e.target.closest('button')) e.preventDefault(); });
    selbar.addEventListener('click', (e) => {
      const b = e.target.closest('[data-sb]');
      if (!b) return;
      runSelAction(b.dataset.sb);
    });
    window.addEventListener('resize', () => { if (editing) updateInspect(); });
  }

  function positionSelbar(target) {
    if (!selbar) return;
    if (!target || !target.isConnected || !editing) { hideSelbar(); return; }
    let r = target.getBoundingClientRect();
    let isMulti = false;
    try {
      const all = typeof allSelectedEls === 'function' ? allSelectedEls().filter((x) => x && x.isConnected) : [];
      if (all.length > 1) {
        isMulti = true;
        const L = Math.min(...all.map((e) => e.getBoundingClientRect().left));
        const R = Math.max(...all.map((e) => e.getBoundingClientRect().right));
        const T = Math.min(...all.map((e) => e.getBoundingClientRect().top));
        const B = Math.max(...all.map((e) => e.getBoundingClientRect().bottom));
        r = { left: L, right: R, top: T, bottom: B, width: R - L, height: B - T };
      }
    } catch (_) {}
    if (r.width === 0 || r.height === 0) { hideSelbar(); return; }
    const isAuth = !target.classList.contains('edit-block');
    let html;
    if (isMulti) {
      html = `<button data-sb="align-left" title="左对齐">左对齐</button><button data-sb="align-center" title="水平居中">水平居中</button><button data-sb="align-right" title="右对齐">右对齐</button><span class="sep"></span><button data-sb="brush" title="格式刷">格式刷</button><button data-sb="dup" title="复制一份 (⌘D)">复制</button><button data-sb="menu" title="更多操作（右键菜单）">⋯</button>`;
    } else if (isAuth) {
      const isImg = target.tagName === 'IMG', isTbl = target.tagName === 'TABLE';
      if (isTbl) {
        html = `<button data-sb="menu" title="表格更多操作">表格操作 ▾</button>`;
      } else if (isImg) {
        html = `<button data-sb="reimg" title="从本地选择图片替换">更换图片</button><button data-sb="brush" title="格式刷">格式刷</button><span class="sep"></span><button data-sb="reset" title="恢复原始位置和尺寸">复位</button><button data-sb="menu" title="更多操作">⋯</button>`;
      } else {
        html = `<button data-sb="fs-down" title="减小字号">A−</button><button data-sb="fs-up" title="增大字号">A＋</button><button data-sb="bold" title="加粗"><b>B</b></button><button data-sb="italic" title="斜体"><i>I</i></button><span class="sep"></span><button data-sb="salign:left" title="左对齐">左</button><button data-sb="salign:center" title="居中">中</button><button data-sb="salign:right" title="右对齐">右</button><span class="sep"></span><button data-sb="brush" title="格式刷（把字体格式刷到其他文字）">格式刷</button><button data-sb="reset" title="恢复原始位置尺寸">复位</button><button data-sb="menu" title="更多操作（右键菜单）">⋯</button>`;
      }
    } else {
      html = `<button data-sb="fs-down" title="减小字号">A−</button><button data-sb="fs-up" title="增大字号">A＋</button><button data-sb="bold" title="加粗"><b>B</b></button><span class="sep"></span><button data-sb="salign:left" title="左对齐">左</button><button data-sb="salign:center" title="居中">中</button><button data-sb="salign:right" title="右对齐">右</button><span class="sep"></span><button data-sb="brush" title="格式刷">格式刷</button><button data-sb="dup" title="复制一份 (⌘D)">复制</button><button data-sb="delete" class="danger" title="删除 (Del)">删除</button>`;
    }
    if (selbar.dataset.kind !== (isAuth ? 'a' : 'b') || selbar.innerHTML !== html) { selbar.innerHTML = html; selbar.dataset.kind = isAuth ? 'a' : 'b'; }
    selbar.classList.add('show');
    const w = selbar.offsetWidth || 340;
    const leftPanel = $('.lcs-left', shell);
    const rightPanel = $('.lcs-right', shell);
    const minLeft = (leftPanel ? leftPanel.getBoundingClientRect().right : 0) + 8;
    const maxRight = (rightPanel && rightPanel.offsetParent ? rightPanel.getBoundingClientRect().left : window.innerWidth) - 8;
    const left = Math.max(minLeft, Math.min(Math.max(minLeft, maxRight - w), r.left + r.width / 2 - w / 2));
    const sbH = selbar.offsetHeight || 34;
    let top = r.top - sbH - 10;
    if (top < 64) top = Math.min(window.innerHeight - sbH - 8, r.bottom + 10);  // below object when above would hit top bar/handles
    // Avoid covering the table ⊞ move handle positioned just left of a table corner.
    const th = document.querySelector('#lcs-sel-layer .lcs-tbl-move');
    if (th && th.style.display !== 'none') {
      const hr = th.getBoundingClientRect();
      const overlaps = !(left + w < hr.left || left > hr.right || top + sbH < hr.top || top > hr.bottom);
      if (overlaps) top = Math.min(window.innerHeight - sbH - 8, Math.max(top, hr.bottom + 6));
    }
    selbar.style.left = left + 'px';
    selbar.style.top = top + 'px';
  }

  function hideSelbar() { if (selbar) selbar.classList.remove('show'); }

  // -------------------------------------------------------------------------
  // command palette + export menu
  // -------------------------------------------------------------------------
  function buildPalette() {
    palette = el('div');
    palette.id = 'lcs-palette';
    palette.dataset.editorChrome = '1';
    palette.innerHTML = `<div class="lcs-palette-box" role="dialog" aria-label="命令面板">
      <div class="lcs-palette-search"><span>⌘K</span><input id="lcs-palette-input" placeholder="搜索命令、页面、主题或版式…" autocomplete="off" spellcheck="false"><span style="font-size:10px">Esc 关闭</span></div>
      <div class="lcs-cmd-list" id="lcs-cmd-list"></div>
    </div>`;
    document.body.appendChild(palette);
    palette.addEventListener('click', (e) => { if (e.target === palette) closePalette(); });
    const input = $('#lcs-palette-input', palette);
    input.addEventListener('input', () => renderPalette(input.value));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); closePalette(); }
      if (e.key === 'Enter') {
        const first = $('#lcs-cmd-list .lcs-cmd', palette);
        if (first) first.click();
      }
    });
  }

  // Promote the first non-promoted authored element on the active slide.
  function promoteFirstOnSlide() {
    const E = window.__lcDeckEditor;
    if (!E) return;
    const slide = liveSlides()[editIdx];
    const el = slide && slide.querySelector('[data-pid]:not(.promoted-hidden)');
    if (el) E.promoteElement(el);
  }

  function commands() {
    const cmds = [
      { kind: '动作', label: '新建幻灯片', run: () => { addSlide(); sync(); } },
      { kind: '动作', label: '复制当前页', run: () => { duplicateSlide(editIdx); sync(); } },
      { kind: '动作', label: '复制当前页到剪贴板（粘贴到 WPS / PPT）', run: () => { copySlideToClipboard(editIdx); } },
      { kind: '动作', label: '复制当前页为 PNG 图片到剪贴板', run: () => { copySlideAsImage(editIdx); } },
      { kind: '动作', label: '进入放映', run: () => exitToPresent() },
      { kind: '动作', label: '导出 standalone HTML', run: () => exportHtml() },
      { kind: '动作', label: '导出 edits JSON', run: () => exportJson() },
      { kind: '动作', label: '导入 edits JSON', run: () => importJson() },
      { kind: '动作', label: '插入文本框（自由块）', run: () => insertElementByKind('markdown') },
      { kind: '动作', label: '插入图片…', run: () => insertElementByKind('image') },
      { kind: '动作', label: '打开讲者备注', run: () => setTab('notes') },
      { kind: '动作', label: '打开编辑快捷键', run: () => openHelp() },
      { kind: '动作', label: '重置全部编辑（危险）', run: () => resetEdits() },
      { kind: '提升', label: '提升本页首个元素为自由块', run: promoteFirstOnSlide },
      { kind: '提升', label: '全部提升本页元素（实验）', run: () => promoteAllOnSlide() },
    ];
    themeList().forEach((t) => cmds.push({ kind: '主题', label: `切换到主题：${t.title}`, run: () => { applyTheme(t.id); sync(); } }));
    if (!isAuthoredFixedSlide(currentSlide())) LAYOUTS.forEach(([id, label]) => cmds.push({ kind: '版式', label: `本页版式：${LAYOUT_LABEL[id] || label}`, run: () => { setSlideLayout(id); sync(); } }));
    templateList().forEach((t) => cmds.push({ kind: '插入', label: `插入页面：${t.title}`, run: () => insertTemplate(t) }));
    liveSlides().forEach((s, i) => cmds.push({ kind: '页面', label: `跳到 p${i + 1} · ${slideTitle(s)}`, run: () => showSlide(i) }));
    return cmds;
  }

  function renderPalette(q = '') {
    const list = $('#lcs-cmd-list', palette);
    if (!list) return;
    const needle = q.trim().toLowerCase();
    const rows = commands().filter((c) => !needle || (c.label + c.kind).toLowerCase().includes(needle)).slice(0, 40);
    list.innerHTML = '';
    rows.forEach((c, i) => {
      const b = el('button', 'lcs-cmd' + (i === 0 ? ' sel' : ''));
      b.innerHTML = `<span class="kind">${escapeHtml(c.kind)}</span><span>${escapeHtml(c.label)}</span>`;
      b.addEventListener('click', () => { closePalette(); c.run(); });
      list.appendChild(b);
    });
    if (!rows.length) list.innerHTML = '<div class="lcs-empty" style="margin:8px">没有匹配的命令。</div>';
  }

  function openPalette() {
    if (!palette) buildPalette();
    closeCtxMenu();
    palette.classList.add('open');
    const input = $('#lcs-palette-input', palette);
    if (input) { input.value = ''; renderPalette(''); input.focus(); }
  }

  function closePalette() {
    if (!palette) return;
    palette.classList.remove('open');
    const input = $('#lcs-palette-input', palette);
    if (input && document.activeElement === input) input.blur();  // else later keys still count as typing
  }

  function openExportMenu(anchor) {
    closeMenu();
    closeCtxMenu();
    menu = el('div', 'lcs-menu');
    menu.dataset.editorChrome = '1';
    menu.innerHTML = `
      <button data-m="html">导出 standalone HTML <small>离线</small></button>
      <button data-m="json">导出 edits JSON <small>补丁</small></button>
      <button data-m="import">导入 edits JSON <small>恢复</small></button>
      <hr>
      <button data-m="print">打印 / 导出 PDF <small>系统</small></button>
      <button data-m="pptx">PPTX <small>命令行</small></button>
      <hr>
      <button data-m="reset" style="color:#f07a6a">重置全部编辑</button>`;
    document.body.appendChild(menu);
    const r = anchor.getBoundingClientRect();
    menu.style.top = Math.max(60, r.bottom + 6) + 'px';
    menu.style.left = Math.max(8, Math.min(window.innerWidth - 230, r.right - 210)) + 'px';
    menu.addEventListener('click', (e) => {
      const b = e.target.closest('[data-m]');
      if (!b) return;
      const m = b.dataset.m;
      closeMenu();
      if (m === 'html') exportHtml();
      else if (m === 'json') exportJson();
      else if (m === 'import') importJson();
      else if (m === 'print') window.print();
      else if (m === 'pptx') {
        const cmd = 'node export_deck.mjs <deck-dir> --pptx';
        navigator.clipboard?.writeText(cmd).catch(() => {});
        toast('PPTX 命令已复制：' + cmd);
      } else if (m === 'reset') resetEdits();
    });
    setTimeout(() => document.addEventListener('pointerdown', onDocDownForMenu, { once: true }), 0);
  }

  function onDocDownForMenu(e) {
    if (menu && !menu.contains(e.target)) closeMenu();
  }

  function closeMenu() {
    if (menu) { menu.remove(); menu = null; }
  }

  // -------------------------------------------------------------------------
  // block context menu (right-click a free block: clipboard / arrange / align)
  // -------------------------------------------------------------------------
  let ctxMenu = null;
  function buildCtxMenu() {
    if (ctxMenu) return;
    ctxMenu = el('div', 'lcs-ctx-menu');
    ctxMenu.dataset.editorChrome = '1';
    document.body.appendChild(ctxMenu);
    document.addEventListener('pointerdown', (e) => {
      if (ctxMenu && ctxMenu.classList.contains('show') && !ctxMenu.contains(e.target)) closeCtxMenu();
    }, true);
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeCtxMenu(); }, true);
    window.addEventListener('scroll', closeCtxMenu, true);
    window.addEventListener('wheel', closeCtxMenu, true);
  }
  function openCtxMenu(x, y, ctxArg) {    buildCtxMenu();
    closeMenu();
    closePalette();
    const ctx = typeof ctxArg === 'string' ? { kind: ctxArg, target: null } : (ctxArg || {});
    const kind = ctx.kind || (selectedBlockEl ? 'block' : (selectedAuthoredEl ? 'authored' : 'canvas'));
    const allEls = typeof allSelectedEls === 'function' ? allSelectedEls() : (selectedBlockEl ? [selectedBlockEl] : []);
    const nSel = allEls.length || (ctx.kind === 'canvas' ? 0 : (selectedBlockEl ? 1 : 0));
    const multi = nSel > 1;
    const dist = nSel >= 3;
    const info = selectedInfo();
    const authT = selectedAuthoredEl;
    const isImg = authT && authT.tagName === 'IMG';
    const isTbl = authT && authT.tagName === 'TABLE';
    const isCell = authT && /^(TD|TH)$/.test(authT.tagName);
    const hasTxt = authT && (authT.textContent || '').trim().length > 0;
    const locked = info && info.model.locked;
    let items;
    if (kind === 'canvas' && !nSel) {
      items = [
        { label: '全选本页对象', kbd: '⌘A', run: () => selectAllObjects() },
        'sep',
        { label: '插入文本框', kbd: '插入', run: () => insertElementByKind('markdown') },
        { label: '插入图片…', run: () => insertElementByKind('image') },
        { label: '粘贴', kbd: '⌘V', disabled: !canPaste(), run: () => pasteClipboard() },
        'sep',
        { label: '撤销', kbd: '⌘Z', disabled: !canUndo(), run: () => undo() },
        { label: '重做', kbd: '⇧⌘Z', disabled: !canRedo(), run: () => redo() },
        'sep',
        { label: '复制当前页', kbd: '⌘D', run: () => duplicateSlide(editIdx) },
        { label: '复制本页到剪贴板（WPS / PPT）', kbd: '⌘C', run: () => { copySlideToClipboard(editIdx); } },
        { label: '从本页放映', run: () => presentFromHere() },
        'sep',
        { label: '⇧ 全部提升本页（实验）', run: () => promoteAllOnSlide() },
      ];
    } else if (kind === 'canvas' && nSel) {
      // right-clicked blank spot while selection exists: offer selection ops + clear
      items = buildObjectCtxItems({ nSel, multi, dist, info, authT, isImg, isTbl, isCell, hasTxt, locked });
      items.push('sep', { label: '取消选择 (Esc)', run: () => { clearSelection(); clearAuthoredSelection(); } });
    } else {
      items = buildObjectCtxItems({ nSel, multi, dist, info, authT, isImg, isTbl, isCell, hasTxt, locked });    }
    ctxMenu.innerHTML = '';
    items.forEach((it) => {
      if (it === 'sep') { ctxMenu.appendChild(el('hr')); return; }
      const b = el('button');
      if (it.disabled) b.disabled = true;
      if (it.danger) b.classList.add('danger');
      b.innerHTML = `<span>${escapeHtml(it.label)}</span>${it.kbd ? `<small>${escapeHtml(it.kbd)}</small>` : ''}`;
      b.addEventListener('click', () => {
        if (b.disabled) return;
        closeCtxMenu();
        it.run();
        sync();
      });
      ctxMenu.appendChild(b);
    });
    ctxMenu.classList.add('show');
    const r = ctxMenu.getBoundingClientRect();
    const left = Math.max(8, Math.min(window.innerWidth - r.width - 8, x));
    const top = Math.max(8, Math.min(window.innerHeight - r.height - 8, y));
    ctxMenu.style.left = left + 'px';
    ctxMenu.style.top = top + 'px';
  }
  function buildObjectCtxItems(o) {
    const { nSel, multi, info, authT, isImg, isTbl, isCell, hasTxt, locked } = o;
    const hasSel = nSel > 0 || info || authT;
    const items = [];
    if (isImg) items.push({ label: '更换图片…', run: () => chooseImageIntoBlock({ authoredEl: authT }) });
    if (authT && !isTbl && hasTxt) items.push({ label: '编辑文字', kbd: '双击', run: () => beginTextEdit(authT) });
    // Explicit promote entry (native authored element → free block with resize/layer/geom).
    if (authT && !authT.closest('.promoted-hidden')) {
      const pEl = authT.closest('[data-pid]');
      if (pEl) items.push({ label: '⤴ 提升为自由块（可缩放/图层/几何输入）', run: () => window.__lcDeckEditor && window.__lcDeckEditor.promoteElement(pEl) });
    }
    if (authT && (isCell || (authT.closest && authT.closest('table') && !isTbl))) items.push({ label: '选中整张表', run: () => selectAuthored(authT.closest('table') || authT) });
    if (info || (!isTbl && !isCell)) {
      items.push({ label: '剪切', kbd: '⌘X', disabled: !info, run: () => cutSelected() });
    }
    items.push({ label: '复制', kbd: '⌘C', disabled: !hasSel, run: () => copySelected() });
    items.push({ label: '粘贴', kbd: '⌘V', disabled: !canPaste(), run: () => pasteClipboard() });
    items.push({ label: '复制一份（偏移放置）', kbd: '⌘D', disabled: !hasSel, run: () => duplicateAnySelected() });
    items.push({ label: info ? '删除' : '隐藏图形/图片（可撤销）', kbd: 'Del', danger: true, disabled: !hasSel || (authT && !info && !(isImg || (authT.dataset.shape === '1' && !hasTxt)) && !(info)), run: () => deleteAnySelected() });
    items.push('sep');
    if (info) {
      items.push({ label: '置于顶层', run: () => bumpLayer('front') });
      items.push({ label: '置于底层', run: () => bumpLayer('back') });
      items.push({ label: locked ? '解锁' : '锁定', run: () => toggleLock() });
      items.push({ label: '格式刷', run: () => toggleFormatBrush() });
    } else if (authT && !isTbl) {
      items.push({ label: '格式刷', run: () => toggleFormatBrush() });
      items.push({ label: '恢复原始位置、尺寸与列宽', run: () => resetSelectedAuthoredAll() });
    }
    items.push('sep');
    items.push({ label: '左对齐', run: () => alignAnySelection('left') });
    items.push({ label: '水平居中', run: () => alignAnySelection('hcen') });
    items.push({ label: '右对齐', run: () => alignAnySelection('right') });
    items.push({ label: '顶对齐', run: () => alignAnySelection('top') });
    items.push({ label: '垂直居中', run: () => alignAnySelection('vcen') });
    items.push({ label: '底对齐', run: () => alignAnySelection('bottom') });
    items.push('sep');
    items.push({ label: '等宽', disabled: !multi, run: () => equalSizeAny('w') });
    items.push({ label: '等高', disabled: !multi, run: () => equalSizeAny('h') });
    items.push({ label: '水平等距', disabled: nSel < 3, run: () => distributeAnySelection('h') });
    items.push({ label: '垂直等距', disabled: nSel < 3, run: () => distributeAnySelection('v') });
    return items;
  }
  function closeCtxMenu() { if (ctxMenu) ctxMenu.classList.remove('show'); }

  document.addEventListener('contextmenu', (e) => {
    if (!document.documentElement.classList.contains('lc-studio-on')) return;
    const t = e.target;
    if (!t.closest) return;
    if (t.closest('#lc-studio, #lc-selbar, #lcs-palette, .lcs-menu, .lcs-ctx-menu, #deck-blockedit, #deck-xray, #deck-note, #deck-knobs, #lcs-sel-layer')) return;
    if (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName || '')) return;
    const slide = t.closest('section.slide');
    if (!slide) return;
    e.preventDefault();
    const blk = t.closest('.edit-block');
    let kind = 'canvas', target = null;
    if (blk) {
      kind = 'block'; target = blk;
      const already = (typeof allSelectedEls === 'function' ? allSelectedEls() : [selectedBlockEl]).indexOf(blk) >= 0;
      if (!already) { clearAuthoredSelection(true); selectBlock(blk); }
    } else {
      const cell = t.closest('td, th');
      const ael = cell || t.closest('[data-eid]');
      if (ael) {
        kind = 'authored'; target = ael;
        const already = (typeof allSelectedEls === 'function' ? allSelectedEls() : []).indexOf(ael) >= 0;
        if (!already) selectAuthored(ael);
      } else kind = 'canvas';
    }
    openCtxMenu(e.clientX, e.clientY, { kind, target });
  });
  // -------------------------------------------------------------------------
  // stage zoom — updateStage() owns fit + scaling; these only nudge stageZoom
  // so zoom stays centred and survives slide changes without drifting.
  // -------------------------------------------------------------------------
  function nudgeStageZoom(delta) {
    setStageZoom(stageZoom + delta);
  }
  // Ctrl/Cmd + wheel zooms the stage; plain wheel does nothing in edit mode.
  document.addEventListener('wheel', (e) => {
    if (!document.documentElement.classList.contains('lc-studio-on')) return;
    if (!e.ctrlKey && !e.metaKey) return;
    const stage = shell && shell.querySelector('.lcs-stage');
    if (stage && !stage.contains(e.target)) return;
    e.preventDefault();
    nudgeStageZoom(e.deltaY < 0 ? .05 : -.05);
  }, { passive: false });

  // -------------------------------------------------------------------------
  // storage adapter (serve.py is the authority; file:// stays file-only)
  // -------------------------------------------------------------------------
  function storageNote() {
    const note = $('#lcs-storage-note', shell);
    if (!note) return;
    note.textContent = storageMode === 'file'
      ? '文件是权威副本，build.py 直接读取；切换存储不会迁移或删除本地文件。'
      : storageMode === 'plugin-data'
        ? '写入 Board 数据面，同时保留本地 edits.json 供构建读取；离线自动回退。'
        : '写入 Board 索引卡（doc + deck_asset），二进制仍走数据面。';
  }

  async function loadStorage() {
    // Storage mode only exists under serve.py; keep the whole section out of the
    // way for file:// decks (the common authoring path) instead of showing
    // developer-only Board options in the design inspector.
    const sec = $('#lcs-storage-sec', shell);
    if (sec) sec.hidden = !/^https?:$/.test(location.protocol);
    if (!/^https?:$/.test(location.protocol)) return;
    try {
      const r = await fetch('api/deck/storage', { cache: 'no-store' });
      if (!r.ok) return;
      const info = await r.json();
      if (info && info.mode) storageMode = info.mode;
    } catch (_) {}
    const sel = $('#lcs-storage', shell);
    if (sel) sel.value = storageMode;
    storageNote();
    sync();
  }

  async function setStorage(mode) {
    const sel = $('#lcs-storage', shell);
    const previous = storageMode;
    try {
      const r = await fetch('api/deck/storage', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode }),
      });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const info = await r.json();
      storageMode = info.mode || mode;
      if (sel) sel.value = storageMode;
      storageNote();
      toast(storageMode === 'file' ? '存储：文件（权威）' : storageMode === 'plugin-data' ? '存储：Board 数据面' : '存储：Board 索引卡');
      sync();
    } catch (err) {
      storageMode = previous;
      if (sel) sel.value = previous;
      toast('存储切换失败：' + (err.message || err));
    }
  }

  // -------------------------------------------------------------------------
  // shortcut help + undo/redo state
  // -------------------------------------------------------------------------
  function updateHistoryButtons() {
    if (!shell) return;
    const canU = histIdx > 0;
    const canR = histIdx < history.length - 1;
    const u = shell.querySelector('[data-act="undo"]');
    const r = shell.querySelector('[data-act="redo"]');
    if (u) { u.disabled = !canU; u.classList.toggle('is-disabled', !canU); }
    if (r) { r.disabled = !canR; r.classList.toggle('is-disabled', !canR); }
  }

  function buildHelp() {
    if (helpEl) return helpEl;
    helpEl = el('div', 'lcs-modal');
    helpEl.id = 'lcs-help';
    helpEl.dataset.editorChrome = '1';
    helpEl.innerHTML = `<div class="lcs-modal-box" role="dialog" aria-modal="true" aria-label="编辑快捷键">
      <header class="lcs-modal-head">
        <div><b>编辑快捷键</b><span>在画布上工作更快</span></div>
        <button class="lcs-btn quiet" data-help-close title="关闭 (Esc)">Esc</button>
      </header>
      <div class="lcs-help-cols">
        <section>
          <h4>页面与文件</h4>
          <dl>
            <dt>← / →</dt><dd>无选中时翻页；选中对象时微调位置</dd>
            <dt>⌘Z · ⇧⌘Z</dt><dd>撤销 / 重做（删页、改字、拖动、缩放、列宽）</dd>
            <dt>⌘K</dt><dd>命令面板（跳页、主题、版式、插入）</dd>
            <dt>⌘S · H</dt><dd>立即保存 / 打开本快捷键面板</dd>
            <dt>E · Esc</dt><dd>E 退出编辑器；Esc 依次退出格式刷→结束改字→取消选中，<b>绝不退出编辑器</b></dd>
            <dt>?edit=1</dt><dd>URL 加 ?edit=1 直接以编辑器模式打开本页</dd>
          </dl>
        </section>
        <section>
          <h4>画布编辑</h4>
          <dl>
            <dt>双击文字 / 图片</dt><dd>直接改写文字（含 td 单元格、标题、卡片）/ 更换图片</dd>
            <dt>拖动 · 手柄</dt><dd>拖动移动并吸附参考线；8 向手柄缩放（图片默认锁比例）</dd>
            <dt>方向键</dt><dd>微调全部选中对象 1px（Shift 10px，Alt 拖动临时关吸附）</dd>
            <dt>框选 / Shift / Tab</dt><dd>空白处拖框批量选；Shift 点选加选；Tab 循环切换所有对象</dd>
            <dt>⌘A · ⌘D · Del</dt><dd>全选对象 / 复制选中对象（无选中时复制页）/ 删块或隐藏图形</dd>
            <dt>右键菜单</dt><dd>空白处与任意对象上均可右键：对齐、分布、等宽高、复位</dd>
            <dt>表格 ⊞ 与列线</dt><dd>拖 ⊞ 移动整表 / 单击选中整表；拖列边界调列宽</dd>
            <dt>与 PPT/WPS 互粘</dt><dd>选中对象 ⌘C → 粘到 PPT/WPS 为可编辑文字/表格/图片；<b>不选任何对象 ⌘C → 复制整页</b>（960×540pt 绝对布局 HTML + 纯文本 + longcarve 标记）。从 WPS/PPT 复制整页后回画布 ⌘V：识别为整页幻灯片并弹出选择（贴成新页·可编辑文字 / 贴成新页·整页图片 / 只贴到当前页）；识别结果与失败原因可在 window.__lcDeckEditor / toast 中查看</dd>
          </dl>
        </section>
      </div>
      <footer class="lcs-modal-foot">讲者备注在右侧「备注」面板里写——它不会挤占画布，也不会出现在放映和导出页中。</footer>
    </div>`;
    document.body.appendChild(helpEl);
    helpEl.addEventListener('click', (e) => {
      if (e.target === helpEl || e.target.closest('[data-help-close]')) closeHelp();
    });
    return helpEl;
  }

  function openHelp() {
    const node = buildHelp();
    node.classList.add('open');
  }

  function closeHelp() {
    if (helpEl) helpEl.classList.remove('open');
  }

  // -------------------------------------------------------------------------
  // lifecycle
  // -------------------------------------------------------------------------
  function sync() {
    if (!shell || !document.documentElement.classList.contains('lc-studio-on')) return;
    const slides = liveSlides();
    const s = currentSlide();
    const doc = $('#lcs-doc-title', shell);
    if (doc) { doc.textContent = DECK_TITLE || 'Untitled deck'; doc.title = DECK_TITLE || ''; }
    const count = $('#lcs-count', shell);
    if (count) count.textContent = `${slides.length} 页`;
    updateSaveBadge();
    updateHistoryButtons();
    buildThumbs(false);
    updateThemes();
    updateLayouts();
    buildKnobs();
    syncNotes();
    updatePageInfo();
    updateInspect();
    const n = editIdx + 1;
    const layoutId = s ? layoutOf(s) : 'default';
    const layoutLabel = LAYOUT_LABEL[layoutId] || layoutId;
    const stage = $('#lcs-stage-label', shell);
    if (stage) stage.innerHTML = `<b>${String(n).padStart(2, '0')}</b> / ${String(slides.length).padStart(2, '0')} 页 · ${escapeHtml(layoutLabel)}`;
    const bs = $('#lcs-bottom-slide', shell);
    if (bs) bs.textContent = `第 ${n} / ${slides.length} 页`;
    const bl = $('#lcs-bottom-layout', shell);
    if (bl) bl.textContent = s ? layoutLabel : '—';
    const zl = $('#lcs-zoom-label', shell);
    if (zl) zl.textContent = stageZoom === 1 ? '适应' : Math.round(stageZoom * 100) + '%';
    const nSel = typeof allSelectedEls === 'function' ? allSelectedEls().length : 0;
    const itab = shell.querySelector('#lcs-tabs [data-tab="inspect"]');
    if (itab) itab.textContent = nSel > 1 ? `检查 (${nSel})` : '检查';
    if (s) positionSelbar(currentSelTarget());
  }

  function setEditing(on) {
    if (on) {
      if (!shell) buildShell();
      document.documentElement.classList.add('lc-studio-on');
      shell.style.display = 'grid';
      buildThumbs(true);
      sync();
      loadStorage();
      requestAnimationFrame(() => { if (document.documentElement.classList.contains('lc-studio-on')) updateStage(); });
    } else {
      document.documentElement.classList.remove('lc-studio-on');
      if (shell) shell.style.display = 'none';
      if (thumbIO) { thumbIO.disconnect(); thumbIO = null; }
      hideSelbar();
      closeCtxMenu();
      closePalette();
      closeMenu();
      closeHelp();
    }
  }

  function selectionChanged() {
    if (!shell || !document.documentElement.classList.contains('lc-studio-on')) return;
    const nSel = typeof allSelectedEls === 'function' ? allSelectedEls().length : 0;
    if ((selectedBlockEl || selectedAuthoredEl) && (activeTab === 'design' || activeTab === 'insert')) setTab('inspect');
    const itab = shell.querySelector('#lcs-tabs [data-tab="inspect"]');
    if (itab) itab.textContent = nSel > 1 ? `检查 (${nSel})` : '检查';
    updateInspect();
    positionSelbar(currentSelTarget());
  }

  function historyChanged() {
    if (!shell || !document.documentElement.classList.contains('lc-studio-on')) return;
    const u = shell.querySelector('[data-act="undo"]');
    const r = shell.querySelector('[data-act="redo"]');
    if (u) u.disabled = !canUndo();
    if (r) r.disabled = !canRedo();
    updateInspect();
  }

  function themeChanged() {
    if (!shell) return;
    updateThemes();
  }

  // Ctrl/Cmd+K, Escape for palette/menu; never eat keys while typing.
  document.addEventListener('keydown', (e) => {
    if (!document.documentElement.classList.contains('lc-studio-on')) return;
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName || '') || e.target.isContentEditable;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault(); e.stopPropagation();
      if (palette && palette.classList.contains('open')) closePalette(); else openPalette();
      return;
    }
    if (editing && !e.metaKey && !e.ctrlKey && !e.altKey && (e.key === 'h' || e.key === 'H')) {
      const ht = e.target;
      const hTyping = ht && ht.closest && ht.closest('input, textarea, [contenteditable="true"]');
      if (!hTyping) {
        e.preventDefault();
        if (helpEl && helpEl.classList.contains('open')) closeHelp(); else openHelp();
        return;
      }
    }
    if (e.key === 'Escape') {
      if (helpEl && helpEl.classList.contains('open')) { e.preventDefault(); e.stopPropagation(); closeHelp(); return; }
      if (palette && palette.classList.contains('open')) { e.preventDefault(); e.stopPropagation(); closePalette(); return; }
      if (menu) { e.preventDefault(); e.stopPropagation(); closeMenu(); return; }
      return;   // selection/text Esc is owned by editor.js (never exits Studio)
    }
    if (typing) return;
    const activeThumb = document.activeElement && document.activeElement.classList && document.activeElement.classList.contains('lcs-thumb');
    if (activeThumb && (e.key === 'Delete' || e.key === 'Backspace')) {
      e.preventDefault(); e.stopPropagation();
      doDeleteSlide(parseInt(document.activeElement.dataset.idx, 10));
      return;
    }
    if (e.key === '?' || e.key === 'h' || e.key === 'H') {
      e.preventDefault(); e.stopPropagation();
      if (helpEl && helpEl.classList.contains('open')) closeHelp(); else openHelp();
      return;
    }
  }, true);

  // Observe edit mode in case a future entry path bypasses setEditing().
  new MutationObserver(() => {
    const on = document.documentElement.classList.contains('editing');
    if (on && !document.documentElement.classList.contains('lc-studio-on')) setEditing(true);
    if (!on && document.documentElement.classList.contains('lc-studio-on')) setEditing(false);
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });

  document.addEventListener('lc-deck-changed', () => {
    if (!shell || !document.documentElement.classList.contains('lc-studio-on')) return;
    updateSaveBadge();
    updateHistoryButtons();
    clearTimeout(thumbRefreshTimer);
    thumbRefreshTimer = setTimeout(refreshCurrentThumb, 360);
  });

  window.__lcDeckStudio = {
    setEditing, sync, selectionChanged, themeChanged, historyChanged, toast,
    saveStateChanged: updateSaveBadge,
    replaceAuthoredImage: (el) => chooseImageIntoBlock({ authoredEl: el }),
    refreshAuthoredPos: () => { if (shell && shell.style.display !== 'none') updateInspect(); },
  };
  window.__lcDeckStudioVersion = 2;

  // If the editor booted straight into edit mode (session resume / ?selftest),
  // the class exists before this module evaluates; catch up on the next tick.
  setTimeout(() => {
    if (document.documentElement.classList.contains('editing')) setEditing(true);
  }, 0);
})();
