// dashi-absorb.mjs — 把 dashi-ppt-skill 的版式库在「构建期」渲染成静态 HTML/CSS。
//
// 为什么是构建期渲染，而不是把 React 打进 dist/deps.js：
//   1. 产物必须仍是单文件、file:// 可开、离线可用。dashi 的 theme01 运行时单主题就
//      560KB，12 主题全带上会让每份讲稿多出数 MB，而 React 只在首屏渲染时有用。
//   2. 引擎的编辑器是 DOM-as-truth（按 e 直接 contenteditable，改完落 edits.json）。
//      React 一旦接管这些节点，重渲染会覆盖用户的手改，这是不可调和的冲突。
//   所以：build 期用 react-dom/server 渲染成死 HTML，运行时保持 vanilla。
//
// knob 的做法（诚实说明代价）：
//   dashi 的 controls[] 是 React props，静态 HTML 没法「改 prop 重渲染」。这里的办法是
//   把「同一版式在该控件不同取值下」的多份渲染结果全部内联，用 CSS 按 data-k-<name>
//   只显示命中的那一份。代价是该页体积随取值个数线性增长，所以每个版式只挑一个主控件
//   做成可调（见 pickKnob），其余控件用 defaultProps 定死。换来的是真的能拖、不用回去
//   改代码，而不是一个只长得像滑杆的装饰。
//
// 用法：
//   node tools/dashi-absorb.mjs --list
//   node tools/dashi-absorb.mjs --layout theme01_page001 --layout theme01_page003 \
//        --out example/sections/02-dashi.html --css runtime/x-dashi.css

import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'

const HERE = dirname(fileURLToPath(import.meta.url))
const ENGINE = resolve(HERE, '..')
const VENDOR = join(ENGINE, 'vendor', 'dashi')

const manifest = JSON.parse(readFileSync(join(VENDOR, 'layout-manifest.theme01.json'), 'utf8'))
const { runtimePages } = await import(join(VENDOR, 'theme-runtime', 'theme01.module.mjs'))
const { THEME_CSS } = await import(join(VENDOR, 'theme-source', 'theme01', 'theme.js'))

const pageByKey = new Map(runtimePages.map((p) => [p.key, p]))

// --- knob 选择 -------------------------------------------------------------
// 只挑一个控件，理由见文件头。优先「数量」类：它改的是结构（几列 / 几张卡 / 几行元信息），
// 是临场最常调的东西；其次主题色 select，一行 knob 换掉整页配色。
function pickKnob(entry) {
  const counts = entry.countBindings || []
  if (counts.length) {
    const c = counts[0]
    const ctl = (entry.controls || []).find((x) => x.key === c.key)
    const min = c.min ?? ctl?.min ?? 0
    const max = c.max ?? ctl?.max ?? 3
    if (max > min) {
      return { css: 'count', prop: c.key, label: c.label || c.key, kind: 'count',
               min, max, def: ctl?.default ?? max,
               values: Array.from({ length: max - min + 1 }, (_, i) => min + i) }
    }
  }
  const sel = (entry.controls || []).find((x) => x.type === 'select' && Array.isArray(x.options) && x.options.length > 1)
  if (sel) {
    return { css: 'palette', prop: sel.key, label: sel.label || sel.key, kind: 'select',
             def: sel.default ?? sel.options[0].value, values: sel.options.map((o) => o.value) }
  }
  return null
}

// dashi 的取值可能是 #5b8def 这样的十六进制，直接进 data-knobs 会和我们的分隔符 `|` `,` `=`
// 打架，也不适合当属性选择器的值。所以对外用序号，内部映射回真值。
const tokenOf = (knob, v) => (knob.kind === 'count' ? String(v) : 'v' + knob.values.indexOf(v))

function renderVariant(page, knob, value) {
  const props = { ...page.defaultProps }
  if (knob) props[knob.prop] = value
  return renderToStaticMarkup(createElement(page.Component, props))
}

function buildSection(key) {
  const entry = manifest.layouts[key]
  const page = pageByKey.get(key)
  if (!entry || !page) throw new Error(`unknown layout: ${key}`)
  const knob = pickKnob(entry)

  const variants = (knob ? knob.values : [null]).map((v) => {
    const html = renderVariant(page, knob, v)
    const tok = knob ? tokenOf(knob, v) : 'only'
    return `      <div class="dashi-variant" data-dv="${tok}">${html}</div>`
  }).join('\n')

  const knobAttr = knob
    ? ` data-knobs="${knob.css}:${knob.kind === 'count'
        ? `${knob.min}-${knob.max}=${knob.def}`
        : `${knob.values.map((v) => tokenOf(knob, v)).join(',')}=${tokenOf(knob, knob.def)}`}"`
    : ''

  // 每页都要有 .cite：这是本仓库的硬约定（讲稿里每个论断都要能追到出处），
  // 吸收进来的版式也不例外，来源就写成上游的 key。
  return `<section class="slide dashi-slide" data-title="${entry.label}"${knobAttr}>
  <h2>${entry.label} <span class="cite">[dashi-ppt-skill ${key}; AGPL-3.0]</span></h2>
  <div class="dashi-frame">
    <div class="dashi-stage" data-dashi-layout="${key}">
${variants}
    </div>
  </div>
  <aside class="notes">上游版式 ${key}（${entry.dataLayout}）。${
    knob ? `按 e 进编辑模式，右下角控制台可调「${knob.label}」。` : '本版式无可调控件。'
  }</aside>
</section>`
}

// --- CSS -------------------------------------------------------------------
// 舞台是 dashi 的固定 1920x1080，必须等比缩到 .dashi-frame 里。
//
// 两个坑，留个记录：
//  1. 最初写的是 transform: scale(calc(100cqw / 1920))，看着合理但是无效 CSS ——
//     scale() 要无单位数，而 calc 里「长度 / 数字」得到的仍是长度，拿不到比例。
//     结果缩放完全不生效，1920px 舞台把页面撑爆。
//  2. 改成按宽度算比例、frame 用 aspect-ratio: 16/9 之后，宽度方向对了，但
//     h2 + 16:9 的 frame 合起来超过了 .slide 的高度预算，?audit=1 仍然报越界。
//     所以 frame 不能自己决定高度，要 flex 吃掉标题之后的剩余空间，比例取
//     min(w/1920, h/1080) —— 宽高谁先到边谁说话。
// 这个 min 只能由 JS 算，见 deck.js §17。
function buildCss(sections) {
  const variantRules = sections.map(({ key, knob }) => {
    const stage = `.dashi-stage[data-dashi-layout="${key}"]`
    if (!knob) return `${stage} > .dashi-variant[data-dv="only"] { display: block; }`
    const hit = knob.values.map((v) => {
      const tok = tokenOf(knob, v)
      return `.slide[data-k-${knob.css}="${tok}"] ${stage} > .dashi-variant[data-dv="${tok}"] { display: block; }`
    })
    // 兜底：editor.js 尚未写入 data-k-* 时（首帧、或 edits.json 里没有这一页）显示默认变体。
    // 用 :not([data-k-…]) 而不是 :first-child，否则默认变体会和 knob 命中的那份同时可见 —
    // 前者特异性更低但没有任何规则把它关回去，这是实测踩到的坑。
    hit.push(`.slide:not([data-k-${knob.css}]) ${stage} > .dashi-variant[data-dv="${tokenOf(knob, knob.def)}"] { display: block; }`)
    return hit.join('\n')
  }).join('\n')

  return `/* x-dashi.css — 由 tools/dashi-absorb.mjs 生成，请勿手改。
 *
 * 三部分：(1) 承载 dashi 固定 1920x1080 舞台的缩放壳（比例由 deck.js §17 注入
 * --dashi-scale，见那里的注释说明为什么不能纯 CSS 算）；(2) 把 knob 值映射到
 * 「显示哪一份预渲染变体」的规则；(3) 上游 THEME_CSS。上游样式本身已 scope 在
 * .aip-* 前缀下，只有一条 body[data-mode="edit"] 规则是给上游编辑器用的，
 * 这里改写成 .dashi-stage 内部选择器，避免影响本引擎的编辑模式。
 */
.dashi-frame { width: 100%; flex: 1 1 auto; min-height: 0; position: relative; overflow: hidden; }
.dashi-stage {
  position: absolute; top: 0; left: 0; width: 1920px; height: 1080px;
  transform-origin: top left; transform: scale(var(--dashi-scale, 0.5));
}
/* 变体默认全部隐藏，由下方 knob 规则点亮命中的那一份。用 display 而不是
   visibility，让没命中的变体不参与布局，也不被 ?audit=1 的越界检查扫到。 */
.dashi-stage > .dashi-variant { display: none; width: 100%; height: 100%; }

${variantRules}

/* dashi 版式自带完整排版与背景，外层 .slide 不要再加内边距和标题以外的装饰 */
.slide.dashi-slide { display: flex; flex-direction: column; }
.slide.dashi-slide > h2 { flex: 0 0 auto; }

/* ---- 以下为上游 theme01 的 THEME_CSS（AGPL-3.0，见 vendor/dashi/PROVENANCE.md） ---- */
${THEME_CSS.replace(/body\[data-mode="edit"\]\s+/g, '.dashi-stage ')}
`
}

// --- CLI -------------------------------------------------------------------
function parseArgs(argv) {
  const out = { layouts: [], list: false, out: null, css: null }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--list') out.list = true
    else if (a === '--layout') out.layouts.push(argv[++i])
    else if (a === '--out') out.out = argv[++i]
    else if (a === '--css') out.css = argv[++i]
    else throw new Error(`unknown arg: ${a}`)
  }
  return out
}

const args = parseArgs(process.argv.slice(2))

if (args.list) {
  for (const [key, e] of Object.entries(manifest.layouts)) {
    const k = pickKnob(e)
    console.log(`${key}\t${e.slot}\t${e.label}\t${k ? `${k.kind}:${k.prop}(${k.values.length})` : '-'}`)
  }
  process.exit(0)
}

if (!args.layouts.length) {
  console.error('nothing to do: pass --layout <key> (repeatable) or --list')
  process.exit(2)
}

const sections = args.layouts.map((key) => ({ key, knob: pickKnob(manifest.layouts[key]) }))
const html = args.layouts.map(buildSection).join('\n\n') + '\n'
const css = buildCss(sections)

if (args.out) { writeFileSync(join(ENGINE, args.out), html); console.log(`wrote ${args.out} (${html.length} B)`) }
else console.log(html)
if (args.css) { writeFileSync(join(ENGINE, args.css), css); console.log(`wrote ${args.css} (${css.length} B)`) }
