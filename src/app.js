/* ============================================================
   奕旺衡水体字帖生成器 · 渲染引擎
   数据流：编辑区 DOM → blocks(段落/行/字符 run) → 按词换行 rows → 分页 pages
   约定：
     · 1 行 = 一个 .row，行高 rowMM，内部格线由 gridMode 决定
     · 基线固定在行高的 2/3 处（.bm 撑高），文字用 --tx-fix 校准到格线
     · 所有宽度都用「隐藏标尺 DOM」实测，不用 canvas 估，避免跨浏览器偏差
   ============================================================ */
(() => {
'use strict';

/* ============================ 1. 常量与状态 ============================ */

const PX_PER_MM = 96 / 25.4;                     // CSS px ↔ 毫米
const PAPERS = {
  A4: [210, 297],
  B5: [176, 250],
  K16: [185, 260],          // 16K，国内练习本常用
  A3: [297, 420],
  Letter: [216, 279],
};
const FALLBACK_XH = 960 / 2048;                   // 舒窈衡体小写 x 高 / em，字体没加载时兜底
const CN_FONT = '-apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
const CN_COLOR = '#7a7a7a';
const CN_RATIO = 0.42;                            // 释义字号 = 英文行高 42%
const STORAGE_KEY = 'hs-copybook-v1';

// 词性缩写白名单（只有这些才并进中文释义，否则 dog. 这类句尾单词会被吞掉）
const POS_ABBRS = new Set(['n', 'v', 'vt', 'vi', 'adj', 'adv', 'prep', 'conj', 'pron',
  'art', 'num', 'int', 'interj', 'aux', 'pl', 'abbr', 'phr', 'pref', 'suff', 'part', 'excl']);

const DEFAULT_MARGIN_TB = 14;
const DEFAULT_MARGIN_LR = 19;

const state = {
  family: 'HengshuiTi',
  grid: 'two',
  slantDir: 'slant',
  lineColor: '#d65c5c',
  traceColor: '#c9c9c9',
  fontScale: 100,           // 字号缩放（%）：100 = 小写 x 高正好占满一格
  paper: 'A4',
  landscape: false,
  balance: true,            // 末行均衡
  pageNum: true,            // 页脚页码
  marginTB: DEFAULT_MARGIN_TB,
  marginLR: DEFAULT_MARGIN_LR,
  exportMode: 'pages',      // pages | long
  exportScale: 2,
  zoom: 100,
  xhRatio: FALLBACK_XH,
};

const $ = (id) => document.getElementById(id);

const el = {
  editor: $('editor'),
  sheet: $('sheet'),
  stage: $('stage'),
  rowMM: $('rowMM'), rowMMVal: $('rowMMVal'),
  gapMM: $('gapMM'), gapMMVal: $('gapMMVal'),
  words: $('wordPerLine'), wordsVal: $('wordPerLineVal'),
  wordGap: $('wordGapN'), wordGapVal: $('wordGapNVal'),
  slantGap: $('slantGap'), slantGapVal: $('slantGapVal'),
  fontScale: $('fontScale'), fontScaleVal: $('fontScaleVal'),
  fontSel: $('fontSel'), paperSel: $('paperSel'),
  gridSeg: $('gridSeg'), orientSeg: $('orientSeg'), slantDirSeg: $('slantDirSeg'),
  title: $('titleInput'), showHead: $('showHead'), headCustom: $('headCustom'),
  lineColor: $('lineColor'),
  insN: $('insN'),
  glossPop: $('glossPop'), glossPopInput: $('glossPopInput'),
  printHint: $('printHint'),
  zoomPct: $('zoomPct'),
  helpMask: $('helpMask'),
  clearMask: $('clearMask'),
  slantCell: $('slantCell'), slantDirCell: $('slantDirCell'),
  balanceChk: $('balanceChk'), pageNumChk: $('pageNumChk'),
  traceSeg: $('traceSeg'),
  marginTB: $('marginTB'), marginTBVal: $('marginTBVal'), marginHint: $('marginHint'),
  marginLR: $('marginLR'), marginLRVal: $('marginLRVal'),
  exportMenu: $('exportMenu'),
};

// 释义数据：word → 中文（小写单词为键）；行序号 → 整行注释
let glossMap = {};
let rowCnMap = {};

// 单词释义排在这一行下方：渲染时先登记，等整行进了 DOM 再按实际位置摆
let pendingGlosses = [];
// 长释义会折成两行的行序号（下一轮 render 按两行预留行距）
let glossTwoLines = {};
// 防止「发现要折两行 → 重排」无限递归
let glossRetryBusy = false;

/* ============================ 2. 文本实测工具 ============================ */

const ruler = document.createElement('div');
ruler.style.cssText = 'position:absolute;top:-99999px;left:0;visibility:hidden;white-space:pre;';
document.body.appendChild(ruler);

const measureCanvas = document.createElement('canvas');
const measureCtx = measureCanvas.getContext('2d');

const widthCache = new Map();
function clearMeasures() { widthCache.clear(); }

/** 实测一段文本的宽度（px）。sp = word-spacing，ls = letter-spacing */
function measure(text, font, sp = 0, ls = 0) {
  const key = `${font}\u0000${sp}\u0000${ls}\u0000${text}`;
  let w = widthCache.get(key);
  if (w !== undefined) return w;
  const span = document.createElement('span');
  span.style.font = font;
  span.style.whiteSpace = 'pre';
  if (sp) span.style.wordSpacing = sp + 'px';
  if (ls) span.style.letterSpacing = ls + 'px';
  span.textContent = text;
  ruler.appendChild(span);
  w = span.getBoundingClientRect().width;
  ruler.removeChild(span);
  widthCache.set(key, w);
  return w;
}

/** 实测当前字体的小写 x 高比例，保证字顶贴线 */
function calibrateXHeight() {
  if (!document.fonts || !document.fonts.check(`100px ${state.family}`)) return;
  measureCtx.font = `100px ${state.family}`;
  const mx = measureCtx.measureText('x');
  if (mx.actualBoundingBoxAscent > 0) state.xhRatio = mx.actualBoundingBoxAscent / 100;
}

/* 字体斜体策略：
   舒窈衡体原版字形自带约 9° 斜度，直接 normal 渲染就是正式字帖的斜体，
   再叠 italic 会变成 20°+ 的「大斜」；正体版是把字形扳直后的，倾斜用 oblique 9deg。 */
function fontStyleOf(run) {
  if (state.family === 'HengshuiTi') return 'normal';
  if (state.family === 'HengshuiTiUp') return run.i ? 'oblique 9deg' : 'normal';
  return run.i ? 'italic' : 'normal';
}

function fontCssOf(run, sizePx) {
  const st = fontStyleOf(run);
  return `${st !== 'normal' ? st + ' ' : ''}${run.b ? 700 : 400} ${sizePx}px ${state.family}`;
}

/* ============================ 3. 编辑区 ============================ */

const DEMO_HTML =
  '<div>The quick brown fox jumps over the lazy dog.</div>' +
  '<div>Practice makes perfect. Where there is a will, there is a way.</div>';

function currentBlock() {
  const sel = window.getSelection();
  if (!sel.rangeCount) return el.editor.children[0] || el.editor;
  let node = sel.getRangeAt(0).startContainer;
  while (node && node.parentNode !== el.editor) node = node.parentNode;
  return node && node !== el.editor ? node : (el.editor.children[0] || el.editor);
}

function traceWrapperOf(node) {
  while (node && node !== el.editor) {
    if (node.classList && node.classList.contains('tr')) return node;
    node = node.parentNode;
  }
  return null;
}

/** 给一个 range 覆盖的文本加上/去掉描红（span.tr） */
function setTraceOnRange(range, on) {
  const walker = document.createTreeWalker(el.editor, NodeFilter.SHOW_TEXT);
  const nodes = [];
  let n;
  while ((n = walker.nextNode())) if (range.intersectsNode(n)) nodes.push(n);

  for (const node of nodes) {
    let s = 0;
    let e = node.nodeValue.length;
    if (node === range.startContainer) s = range.startOffset;
    if (node === range.endContainer) e = range.endOffset;
    if (e <= s) continue;

    let target = node;
    if (s > 0) target = target.splitText(s);
    if (e - s < target.nodeValue.length) target.splitText(e - s);

    const wrap = traceWrapperOf(target);
    if (on && !wrap) {
      const span = document.createElement('span');
      span.className = 'tr';
      target.parentNode.insertBefore(span, target);
      span.appendChild(target);
    } else if (!on && wrap) {
      const parent = wrap.parentNode;
      while (wrap.firstChild) parent.insertBefore(wrap.firstChild, wrap);
      parent.removeChild(wrap);
      parent.normalize();
    }
  }
}

/** 光标/选区当前是否已处于描红状态 */
function isTraceAtCursor() {
  const sel = window.getSelection();
  if (sel && sel.rangeCount && !sel.isCollapsed && sel.anchorNode) {
    return !!traceWrapperOf(sel.anchorNode);
  }
  const block = currentBlock();
  return !!(block && block.querySelector && block.querySelector('.tr'));
}

/** 描红开关：有选区只作用于选区，折叠光标则作用于整行 */
function toggleTrace(on) {
  const sel = window.getSelection();
  if (!sel.rangeCount) return;
  const range = sel.getRangeAt(0);

  if (sel.isCollapsed) {
    const block = currentBlock();
    if (!block || block === el.editor || !block.classList) return;
    if (block.classList.contains('ln-blank') || block.classList.contains('ln-single')) return;
    const r = document.createRange();
    r.selectNodeContents(block);
    setTraceOnRange(r, on);
  } else {
    if (!el.editor.contains(range.commonAncestorContainer)) return;
    setTraceOnRange(range, on);
  }
  render();
  syncToolbar();
}

function insertPracticeLines(kind) {
  const count = Math.min(30, Math.max(1, parseInt(el.insN.value, 10) || 1));
  let block = currentBlock();
  let ref = block && block !== el.editor ? block : el.editor.lastElementChild;
  let first = null;

  for (let i = 0; i < count; i++) {
    const div = document.createElement('div');
    div.className = kind === 'blank' ? 'ln-blank' : 'ln-single';
    div.setAttribute('data-label', kind === 'blank' ? '（空白行）' : '（单线行）');
    div.appendChild(document.createElement('br'));
    if (!first) first = div;
    if (ref) el.editor.insertBefore(div, ref.nextSibling);
    else el.editor.appendChild(div);
    ref = div;
  }
  if (first) {
    const r = document.createRange();
    r.setStart(first, 0);
    r.collapse(true);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  }
  render();
  syncToolbar();
}

/** 三段式：示范段 → 描红整段 → 空白行 × N */
function applyThreeStage() {
  const block = currentBlock();
  if (!block || block === el.editor || !block.classList) return;
  if (block.classList.contains('ln-blank') || block.classList.contains('ln-single')) return;
  if (!(block.textContent || '').trim()) return;

  const count = Math.min(30, Math.max(1, parseInt(el.insN.value, 10) || 1));

  const dup = document.createElement('div');
  if (block.classList.contains('ln-indent')) dup.className = 'ln-indent';
  dup.innerHTML = block.innerHTML;
  block.parentNode.insertBefore(dup, block.nextSibling);

  const r = document.createRange();
  r.selectNodeContents(dup);
  setTraceOnRange(r, true);

  let ref = dup;
  for (let i = 0; i < count; i++) {
    const div = document.createElement('div');
    div.className = 'ln-blank';
    div.setAttribute('data-label', '（空白行）');
    div.appendChild(document.createElement('br'));
    ref.parentNode.insertBefore(div, ref.nextSibling);
    ref = div;
  }

  const nr = document.createRange();
  nr.setStart(dup, 0);
  nr.collapse(true);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(nr);
  render();
  syncToolbar();
}

function syncToolbar() {
  try {
    $('boldBtn').classList.toggle('on', document.queryCommandState('bold'));
    $('italicBtn').classList.toggle('on', document.queryCommandState('italic'));
  } catch (_) { /* 忽略：部分浏览器在失焦时会抛错 */ }

  const block = currentBlock();
  const cls = block && block.classList;
  $('indentBtn').classList.toggle('on', !!(cls && block.classList.contains('ln-indent')));
  $('centerBtn').classList.toggle('on', !!(cls && block.classList.contains('ln-center')));
  $('miaohongBtn').classList.toggle('on', isTraceAtCursor());
}

/** 只有选区不在编辑区里时才 focus，避免 focus 把已有选区丢掉 */
function ensureEditorFocus() {
  const sel = window.getSelection();
  if (!sel.anchorNode || !el.editor.contains(sel.anchorNode)) el.editor.focus();
}

function bindCommand(id, cmd) {
  const btn = $(id);
  btn.addEventListener('mousedown', (e) => e.preventDefault());   // 保住编辑区选区
  btn.addEventListener('click', () => {
    ensureEditorFocus();
    document.execCommand(cmd, false, null);
    render();
    syncToolbar();
  });
}

function bindBlockToggle(id, cls) {
  const btn = $(id);
  btn.addEventListener('mousedown', (e) => e.preventDefault());
  btn.addEventListener('click', () => {
    const block = currentBlock();
    if (block && block.classList && block !== el.editor) block.classList.toggle(cls);
    render();
    syncToolbar();
  });
}

function setupEditor() {
  el.editor.innerHTML = DEMO_HTML;

  bindCommand('boldBtn', 'bold');
  bindCommand('italicBtn', 'italic');
  bindBlockToggle('indentBtn', 'ln-indent');
  bindBlockToggle('centerBtn', 'ln-center');

  const traceBtn = $('miaohongBtn');
  traceBtn.addEventListener('mousedown', (e) => e.preventDefault());
  traceBtn.addEventListener('click', () => {
    // 先读状态再 focus：focus 可能重排选区，导致「再点一次取消」失效
    const next = !isTraceAtCursor();
    ensureEditorFocus();
    toggleTrace(next);
    traceBtn.classList.toggle('on', next);
  });

  const clearBtn = $('clearFmtBtn');
  clearBtn.addEventListener('mousedown', (e) => e.preventDefault());
  clearBtn.addEventListener('click', () => {
    el.editor.querySelectorAll('[style]').forEach((node) => node.removeAttribute('style'));
    el.editor.querySelectorAll('font').forEach((f) => {
      f.removeAttribute('face'); f.removeAttribute('size'); f.removeAttribute('color');
    });
    render();
    syncToolbar();
  });

  // 回车：手动拆成新的 <div>，避免某些浏览器只插 <br>（视觉换行但字帖不换行）
  el.editor.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
    e.preventDefault();
    const sel = window.getSelection();
    if (!sel.rangeCount) return;
    const range = sel.getRangeAt(0);

    let block = range.startContainer;
    while (block && block.parentNode !== el.editor) block = block.parentNode;

    const div = document.createElement('div');
    if (block && block !== el.editor && block.classList) {
      if (block.classList.contains('ln-blank') || block.classList.contains('ln-single')) return;
      div.className = [block.classList.contains('ln-indent') ? 'ln-indent' : '',
        block.classList.contains('ln-center') ? 'ln-center' : ''].filter(Boolean).join(' ');
      const tail = range.cloneRange();
      tail.selectNodeContents(block);
      tail.setStart(range.startContainer, range.startOffset);
      div.appendChild(tail.extractContents());
      if (!block.firstChild) block.appendChild(document.createElement('br'));
      block.parentNode.insertBefore(div, block.nextSibling);
    } else {
      el.editor.appendChild(div);
    }
    if (!div.firstChild) div.appendChild(document.createElement('br'));

    const nr = document.createRange();
    nr.selectNodeContents(div);
    nr.collapse(true);
    sel.removeAllRanges();
    sel.addRange(nr);
    render();
    syncToolbar();
  });

  // 粘贴：一律转纯文本、按段落拆行，剥掉网页/Word 的行高字号
  el.editor.addEventListener('paste', (e) => {
    e.preventDefault();
    const text = (e.clipboardData || window.clipboardData).getData('text/plain');
    if (!text) return;
    const html = text.replace(/\r/g, '').split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => '<div>' + line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') + '</div>');
    if (!html.length) return;
    document.execCommand('insertHTML', false, html.join(''));
    render();
    syncToolbar();
  });

  let inputTimer;
  el.editor.addEventListener('input', () => {
    clearTimeout(inputTimer);
    inputTimer = setTimeout(render, 150);
    syncToolbar();
  });
  ['keyup', 'mouseup', 'focus'].forEach((ev) => el.editor.addEventListener(ev, syncToolbar));

  $('insBlank').addEventListener('click', () => insertPracticeLines('blank'));
  $('insSingle').addEventListener('click', () => insertPracticeLines('single'));
  $('tplBtn').addEventListener('click', applyThreeStage);
}

/* ============================ 4. 解析：段落 → blocks ============================ */

/** 把一个编辑区子元素拆成同样式的字符 run（b 粗 / i 斜 / tr 描红） */
function runsOfBlock(block) {
  const runs = [];
  (function walk(node, b, i, tr) {
    if (node.nodeType === 3) {
      if (node.nodeValue) runs.push({ t: node.nodeValue, b, i, tr });
      return;
    }
    if (node.nodeType !== 1) return;
    const tag = node.tagName;
    const nb = b || tag === 'B' || tag === 'STRONG';
    const ni = i || tag === 'I' || tag === 'EM';
    const nt = tr || !!(node.classList && node.classList.contains('tr'));
    for (let c = node.firstChild; c; c = c.nextSibling) walk(c, nb, ni, nt);
  })(block, false, false, false);

  // 相邻同格式 run 合并，减少分段数
  const merged = [];
  for (const r of runs) {
    const last = merged[merged.length - 1];
    if (last && last.b === r.b && last.i === r.i && last.tr === r.tr) last.t += r.t;
    else merged.push({ ...r });
  }
  return merged;
}

/**
 * 星号释义：正文里写 `fox*狐狸*`，两个星号之间的文字就是 fox 的释义（排在该词下方）。
 * 星号对本身不出现在字帖上。词后可带空格，也允许 `fox *狐狸*`。
 * 这里把「释义标记」拆出来，挂到它前面紧邻的那个单词上，并标 star（星号优先于双击词表）。
 */
function extractStarGlosses(runs) {
  const marks = [];
  for (const run of runs) {
    const re = /\*([^*\n]{1,80})\*/g;
    let last = 0;
    let m;
    let hit = 0;
    while ((m = re.exec(run.t)) !== null) {
      hit += 1;
      const before = run.t.slice(last, m.index);
      if (before) marks.push({ ...run, t: before });
      marks.push({ ...run, t: '', glossMark: m[1].trim() });
      last = m.index + m[0].length;
    }
    if (!hit) { marks.push({ ...run }); continue; }
    if (last < run.t.length) marks.push({ ...run, t: run.t.slice(last) });
  }

  const out = [];
  for (const mk of marks) {
    if (!mk.glossMark) {
      if (mk.t) out.push(mk);
      continue;
    }
    if (!mk.glossMark) continue;
    const prev = out[out.length - 1];
    if (!prev || !prev.t) continue;
    // 取前一段末尾的英文单词（允许中间有空格）
    const m2 = /([A-Za-z][A-Za-z'\u2019-]*)(\s*)$/.exec(prev.t);
    if (!m2) continue;
    const head = prev.t.slice(0, m2.index);
    prev.t = head;
    out.push({
      t: m2[1], b: prev.b, i: prev.i, tr: prev.tr,
      gloss: mk.glossMark, star: true,
    });
  }
  return out.filter((r) => r.t && r.t.length);
}

function isPosAbbr(text) {
  const m = /^([A-Za-z]{1,7})\.$/.exec(text);
  return !!m && POS_ABBRS.has(m[1].toLowerCase());
}

/**
 * 把一行里的英文与中文分开：
 *   · 中文后面还有英文 → 该中文是「单词释义」，挂到前一个英文词上
 *   · 中文在行尾       → 「整句翻译」，排在整行下方
 *   · 中文前的 n./vt./adj. 等词性缩写一并收进释义
 */
function splitChinese(runs) {
  const tokens = [];
  const CJK = /([\u4e00-\u9fff\u3000-\u303f\uff01-\uff5e]+)|(\s+)|([^\s\u4e00-\u9fff\u3000-\u303f\uff01-\uff5e]+)/g;

  for (const r of runs) {
    let m;
    CJK.lastIndex = 0;
    while ((m = CJK.exec(r.t)) !== null) {
      const base = { b: r.b, i: r.i, tr: r.tr, gloss: r.gloss, star: r.star };
      if (m[1]) tokens.push({ type: 'cn', text: m[1], ...base });
      else if (m[2]) tokens.push({ type: 'sp', text: m[2], ...base });
      else tokens.push({ type: 'en', text: m[3], ...base });
    }
  }

  // 词性缩写并入后面的中文
  for (let k = 0; k < tokens.length; k++) {
    if (tokens[k].type !== 'cn') continue;
    let j = k - 1;
    while (j >= 0 && tokens[j].type === 'sp') j--;
    while (j >= 0 && tokens[j].type === 'en' && isPosAbbr(tokens[j].text)) {
      tokens[k].text = tokens[j].text + ' ' + tokens[k].text;
      tokens[j].type = 'ab';
      j--;
      while (j >= 0 && tokens[j].type === 'sp') j--;
    }
  }

  const outRuns = [];
  let blockCn = '';
  let pendingSpace = '';

  for (let k = 0; k < tokens.length; k++) {
    const tk = tokens[k];
    if (tk.type === 'ab') continue;
    if (tk.type === 'sp') { pendingSpace += tk.text; continue; }

    if (tk.type === 'en') {
      const prev = outRuns[outRuns.length - 1];
      if (prev && !prev.gloss && !tk.gloss && prev.b === tk.b && prev.i === tk.i && prev.tr === tk.tr && !pendingSpace) {
        prev.t += tk.text;
      } else {
        outRuns.push({
          t: pendingSpace + tk.text, b: tk.b, i: tk.i, tr: tk.tr,
          gloss: tk.gloss, star: tk.star,
        });
      }
      pendingSpace = '';
      continue;
    }

    // 中文：看后面还有没有真正的英文（中文后面顺手敲的 . ? ! 等标点不算）
    let idx = k + 1;
    const trailing = [];
    let hasNextEn = false;
    while (idx < tokens.length) {
      const nt = tokens[idx];
      if (nt.type === 'ab' || nt.type === 'sp') { idx++; continue; }
      if (nt.type === 'en' && !/[0-9A-Za-z]/.test(nt.text)) { trailing.push(idx); idx++; continue; }
      if (nt.type === 'en') { hasNextEn = true; break; }
      break;
    }

    if (hasNextEn) {
      const prev = outRuns[outRuns.length - 1];
      if (prev) {
        prev.t = prev.t.replace(/\s+$/, '');
        // 星号释义优先：已经挂上就不再被行内中文覆盖
        if (!prev.gloss) prev.gloss = tk.text;
      } else {
        blockCn += (blockCn ? ' ' : '') + tk.text;
      }
    } else {
      let cnText = tk.text;
      for (const q of trailing) { cnText += tokens[q].text; tokens[q].type = 'ab'; }
      blockCn += (blockCn ? ' ' : '') + cnText;
    }
    pendingSpace = '';
  }

  return {
    runs: outRuns.filter((r) => r.t.replace(/\s/g, '').length > 0),
    cn: blockCn.replace(/\s+/g, ' ').trim(),
  };
}

function parseEditor() {
  const blocks = [];
  for (const node of el.editor.children) {
    if (node.classList.contains('ln-blank')) { blocks.push({ type: 'blank' }); continue; }
    if (node.classList.contains('ln-single')) { blocks.push({ type: 'single' }); continue; }

    const { runs, cn } = splitChinese(extractStarGlosses(runsOfBlock(node)));
    if (!runs.length) {
      // 整行只有中文：挂到上面那行英文下面当注释
      const prev = blocks[blocks.length - 1];
      if (cn && prev && prev.type === 'solid') prev.cn = prev.cn ? prev.cn + ' ' + cn : cn;
      continue;
    }
    blocks.push({
      type: 'solid',
      runs,
      indent: node.classList.contains('ln-indent'),
      center: node.classList.contains('ln-center'),
      cn,
    });
  }
  return blocks;
}

/* ============================ 5. 单词释义表 ============================ */

const normKey = (t) => String(t).replace(/^[^\w']+/, '').replace(/[^\w']+$/, '').toLowerCase();

/** 查释义：先精确，再尝试简单还原复数（foxes→fox、cities→city、dogs→dog） */
function lookupGloss(word) {
  const k = normKey(word);
  if (!k) return null;
  if (glossMap[k]) return glossMap[k];
  if (/ies$/.test(k) && glossMap[k.replace(/ies$/, 'y')]) return glossMap[k.replace(/ies$/, 'y')];
  if (/(ch|sh|ss|x|z|o)es$/.test(k) && glossMap[k.slice(0, -2)]) return glossMap[k.slice(0, -2)];
  if (/s$/.test(k) && glossMap[k.slice(0, -1)]) return glossMap[k.slice(0, -1)];
  return null;
}

/* ============================ 6. 按词换行 ============================ */

/**
 * 把一行 runs 排成若干视觉行。
 * 规则（与原版一致）：
 *   · 先按「每行 N 词」切段，最后一个词装不下就整词换行
 *   · 行尾还装得下下一个词就继续装；差一点时装不下时把本行词距线性压小（最低压到 0）
 *   · 词距恒为用户设定值，只有为「多装一个词」才会压；绝不让文字越出横线右端
 *   · 末行自然收尾，不做两端对齐
 */
function wrapRuns(runs, m) {
  // ① 打散成 token（词 / 空格），单词释义只挂在「有文字」的分段上
  const tokens = [];
  for (const run of runs) {
    const parts = run.t.split(/(\s+)/);
    let lastText = -1;
    for (let q = parts.length - 1; q >= 0; q--) {
      if (parts[q].replace(/\s/g, '').length > 0) { lastText = q; break; }
    }
    for (let j = 0; j < parts.length; j++) {
      if (!parts[j].length) continue;
      let gloss = j === lastText ? run.gloss : undefined;
      let star = j === lastText ? !!run.star : false;
      // 星号释义优先；没有星号才用双击词表
      if (j === lastText && !star) {
        const fromMap = lookupGloss(parts[j]);
        if (fromMap) gloss = fromMap;
      }
      tokens.push({ t: parts[j], b: run.b, i: run.i, tr: run.tr, gloss, star });
    }
  }

  const ls = m.letterSpacing;
  // 释义现在排在单词下方，不再占用行宽 → 换行只按英文本身算
  const tokenWidth = (tk, sp) => measure(tk.t, fontCssOf(tk, m.fontSize), sp, ls);

  const rowWidth = (segs, sp) => {
    let sum = 0;
    for (const seg of segs) sum += tokenWidth(seg, sp);
    return sum;
  };
  const countSpaces = (segs) => {
    let n = 0;
    for (const seg of segs) {
      const found = seg.t.match(/ /g);
      if (found) n += found.length;
    }
    return n;
  };

  /** 合并 tokens[i, j) 为渲染分段；带释义的词单独成段（便于把释义定位到它正下方） */
  const buildSegs = (i, j) => {
    const segs = [];
    for (let p = i; p < j; p++) {
      const tk = tokens[p];
      const last = segs[segs.length - 1];
      if (last && !last.gloss && !tk.gloss && last.b === tk.b && last.i === tk.i && last.tr === tk.tr) {
        last.t += tk.t;
      } else {
        segs.push({ t: tk.t, b: tk.b, i: tk.i, tr: tk.tr, gloss: tk.gloss, star: tk.star });
      }
    }
    if (segs.length) {
      const tail = segs[segs.length - 1];
      if (/\s+$/.test(tail.t)) tail.t = tail.t.replace(/\s+$/, '');
    }
    return segs;
  };

  const hasWordFrom = (j) => {
    for (let p = j; p < tokens.length; p++) if (tokens[p].t.trim()) return true;
    return false;
  };

  /** 从 i 起取 n 个词，返回结束下标（行尾空格不带进下一行） */
  const takeWords = (i, n) => {
    let count = 0;
    let j = i;
    while (j < tokens.length) {
      if (tokens[j].t.trim()) {
        if (count >= n) break;
        count++;
      }
      j++;
    }
    return j;
  };

  const rows = [];
  const targetN = m.wordsPerLine;

  // 没有设定词数时：按宽度自动装满
  if (!(targetN > 0)) {
    let cur = [];
    let curW = 0;
    let limit = m.firstLimit != null ? m.firstLimit : m.maxPx;
    for (const tk of tokens) {
      const w = tokenWidth(tk, m.wordSpacing);
      const hasText = cur.some((s) => s.t.trim());
      if (curW + w > limit && hasText) {
        const tail = cur[cur.length - 1];
        if (/\s+$/.test(tail.t)) tail.t = tail.t.replace(/\s+$/, '');
        rows.push({ segs: cur, spacing: m.wordSpacing, last: false });
        cur = [];
        curW = 0;
        limit = m.maxPx;
        if (/^\s+$/.test(tk.t)) continue;
      }
      const last = cur[cur.length - 1];
      if (last && !last.gloss && !tk.gloss && last.b === tk.b && last.i === tk.i && last.tr === tk.tr) {
        last.t += tk.t;
      } else {
        cur.push({ t: tk.t, b: tk.b, i: tk.i, tr: tk.tr, gloss: tk.gloss, star: tk.star });
      }
      curW += w;
    }
    if (cur.length) {
      const tail = cur[cur.length - 1];
      if (/\s+$/.test(tail.t)) tail.t = tail.t.replace(/\s+$/, '');
      rows.push({ segs: cur, spacing: m.wordSpacing, last: true });
    }
    return rows;
  }

  // ---------- 固定词数 ----------
  // 排一遍：n 个词为保底，装不下就把最后一个词挪到下一行；
  // strict=true 时不做「行尾续装」（末行均衡重排时用，避免词又被吸回上一行）
  const layoutFixed = (fixedN, strict) => {
    const out = [];
    let i = 0;
    while (i < tokens.length) {
      while (i < tokens.length && /^\s+$/.test(tokens[i].t)) i++;   // 跳过行首空格
      if (i >= tokens.length) break;

      const limit = out.length === 0 && m.firstLimit != null ? m.firstLimit : m.maxPx;

      let n = fixedN;
      let j = takeWords(i, n);
      let segs = null;
      let spacing = m.wordSpacing;

      for (;;) {
        segs = buildSegs(i, j);
        if (rowWidth(segs, m.wordSpacing) <= limit - 0.5 || n <= 1) break;
        n -= 1;
        j = takeWords(i, n);
      }

      // 词数是保底不是上限：行尾还装得下就继续装（必要时轻微压词距）
      if (!strict) {
        while (hasWordFrom(j)) {
          const j2 = takeWords(i, n + 1);
          const segs2 = buildSegs(i, j2);
          if (rowWidth(segs2, m.wordSpacing) <= limit - 0.5) {
            n += 1; j = j2; segs = segs2; continue;
          }
          const base = rowWidth(segs2, 0);
          const spaces = countSpaces(segs2);
          if (base <= limit - 0.5 && spaces > 0) {
            const fit = (limit - 0.5 - base) / spaces;    // 反解本行需要的词距
            if (fit < m.wordSpacing) {
              n += 1; j = j2; segs = segs2; spacing = Math.max(0, fit); continue;
            }
          }
          break;
        }
      }

      out.push({ segs, spacing, last: !hasWordFrom(j) });
      i = j;
    }
    return out;
  };

  /** 数一行里有几个词（segs 是合并后的文本片段） */
  const countWords = (segs) => {
    let count = 0;
    for (const seg of segs) {
      const parts = seg.t.trim().split(/\s+/);
      if (parts[0] !== '') count += parts.length;
    }
    return count;
  };

  let fixedRows = layoutFixed(targetN, false);

  /* ---------- 末行均衡 ----------
     触发条件很苛刻：只有「最后一行只剩 1–2 个词」这种印出来很难看的情况才动手。
     做法：按 词总数 ÷ 行数 重新均分一次，这一轮关掉行尾续装；
     重排后行数不变、末行确实变多了才采用，否则保持原样。 */
  if (m.balance && fixedRows.length >= 2) {
    const lastCount = countWords(fixedRows[fixedRows.length - 1].segs);
    if (lastCount > 0 && lastCount <= 2) {
      let total = 0;
      for (const r of fixedRows) total += countWords(r.segs);
      const evenN = Math.ceil(total / fixedRows.length);
      if (evenN >= 2 && evenN < targetN) {
        const alt = layoutFixed(evenN, true);
        if (alt.length === fixedRows.length && countWords(alt[alt.length - 1].segs) > lastCount) {
          fixedRows = alt;
        }
      }
    }
  }
  return fixedRows;
}

/* ============================ 7. 渲染 ============================ */

const pageStyleEl = document.createElement('style');
document.head.appendChild(pageStyleEl);

function applyPaper() {
  const [w0, h0] = PAPERS[state.paper];
  const w = state.landscape ? h0 : w0;
  const h = state.landscape ? w0 : h0;
  el.sheet.style.setProperty('--pw', w + 'mm');
  el.sheet.style.setProperty('--ph', h + 'mm');
  // 打印时的页边距由 @page 承担；屏幕预览由 .page-content 的 padding 承担，两者必须同源
  pageStyleEl.textContent = `@page { size: ${w}mm ${h}mm; ` +
    `margin: ${state.marginTB}mm ${state.marginLR}mm; }`;
}

/** 版心宽度（mm）：纸张宽度减去左右页边距 */
function contentWidthMM() {
  const paper = PAPERS[state.paper];
  const pageW = state.landscape ? paper[1] : paper[0];
  return pageW - state.marginLR * 2;
}

/** 把描红浓度写到根变量，编辑区与字帖同步 */
function applyTraceColor() {
  document.documentElement.style.setProperty('--trace-color', state.traceColor);
}

function shadeColor(hex, f) {
  const n = parseInt(hex.slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  const mix = (c) => {
    const v = f >= 0 ? Math.round(c * (1 - f)) : Math.round(c + (255 - c) * -f);
    return Math.max(0, Math.min(255, v));
  };
  return `rgb(${mix(ch[0])},${mix(ch[1])},${mix(ch[2])})`;
}

/** 每种格线模式的横向线（top 用 mm，cls 决定粗细与颜色深浅）
 *  scale = 字号缩放：格线以基线为锚同比例缩放，保证字母永远贴合格线。
 *  100% 时与原先位置完全一致（顶线 0、中线 1/3、基线 2/3、底线 1）。 */
function gridLines(mode, rowMM, scale = 1) {
  const band = rowMM / 3;
  const base = 2 * band;                    // 基线：固定不动
  const mm = (v) => v + 'mm';
  const top = base - 2 * band * scale;      // 升部线（顶线）
  const mid = base - band * scale;          // 小写字母顶部（虚线 / 四线格的第二线）
  const bottom = base + band * scale;       // 降部线（底线）

  if (mode === 'single') return [{ top: mm(base), cls: 'base' }];
  if (mode === 'slant') {
    return [
      { top: mm(top), cls: 'aux' },
      { top: mm(base), cls: 'base' },
      { top: mm(bottom), cls: 'aux' },
    ];
  }
  if (mode === 'four') {
    return [
      { top: mm(top), cls: '' },
      { top: mm(mid), cls: '' },
      { top: mm(base), cls: 'base' },
      { top: mm(bottom), cls: '' },
    ];
  }
  return [
    { top: mm(mid), cls: 'dash' },
    { top: mm(base), cls: 'base' },
  ];
}

const lineColorOf = (cls) => {
  if (cls === 'base') return state.lineColor;
  if (cls === 'dash') return shadeColor(state.lineColor, -0.12);
  if (cls === 'aux') return shadeColor(state.lineColor, -0.25);
  return shadeColor(state.lineColor, -0.45);
};

function buildRow(item, m, diagPid) {
  const row = document.createElement('div');
  row.className = 'row';
  row.setAttribute('data-ridx', item.ridx);
  row.style.height = m.rowMM + 'mm';
  // 行距 = 设定行距 + 格线借位 + 行下小字（单词释义/句尾翻译/行注释）占用的高度
  row.style.marginBottom = (m.gapMM + (m.rowExtraMM || 0) + (item.cnExtraMM || 0)) + 'mm';

  // 单线行恒为单线；其余行（含空白行）跟随全局格线设置
  const mode = item.kind === 'single' ? 'single' : state.grid;
  for (const line of gridLines(mode, m.rowMM, m.scale)) {
    const gl = document.createElement('div');
    gl.className = 'gl ' + line.cls;
    gl.style.top = line.top;
    gl.style.borderTopColor = lineColorOf(line.cls);
    row.appendChild(gl);
  }

  // 斜线格：每页注入一次 pattern，行里只放一个引用矩形（打印/导出都可靠）
  // 引导线只铺在「顶线→底线」这段（随字号缩放），和格线严丝合缝
  if (state.grid === 'slant' && diagPid) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'diag');
    if (m.scale !== 1) {
      const band = m.rowMM / 3;
      svg.style.top = (2 * band - 2 * band * m.scale) + 'mm';
      svg.style.height = (m.rowMM * m.scale) + 'mm';
    }
    svg.innerHTML = `<rect width="100%" height="100%" fill="url(#${diagPid})"/>`;
    row.appendChild(svg);
  }

  if (item.kind === 'text') {
    if (item.center) row.style.textAlign = 'center';
    const lb = document.createElement('span');
    lb.className = 'lb';
    if (item.indentPx > 0) lb.style.marginLeft = item.indentPx + 'px';

    const bm = document.createElement('span');
    bm.className = 'bm';
    bm.style.height = m.baselineY + 'px';
    lb.appendChild(bm);

    for (const seg of item.row.segs) {
      const tx = document.createElement('span');
      tx.className = 'tx' + (seg.tr ? ' trace' : '');
      tx.style.fontFamily = state.family;
      tx.style.fontWeight = seg.b ? '700' : '400';
      tx.style.fontStyle = fontStyleOf(seg);
      tx.style.fontSize = m.fontSize + 'px';
      if (item.row.spacing) tx.style.wordSpacing = item.row.spacing + 'px';
      tx.textContent = seg.t;
      lb.appendChild(tx);

      // 释义不再贴在词后，登记下来，等这一行进 DOM 后再定位到单词正下方
      if (seg.gloss) {
        pendingGlosses.push({ tx, text: seg.gloss, star: !!seg.star, word: normKey(seg.t) });
      }
    }
    row.appendChild(lb);
  }

  // 行下小字的层次：单词释义 → 句尾翻译 → 整行注释（自上而下）
  const lineHmm = m.cnLineH / PX_PER_MM;
  // 行下小字挂在「底线」下方：字号放大时底线会探出行盒，小字跟着往下让
  const glossTop = m.rowMM + (m.guideOverMM || 0) + 0.4;
  const cnTop = glossTop + (item.glossLines || 0) * (lineHmm + 0.15);

  // 句尾中文（整句翻译）：小字挂在行下方、下一行上方的空隙里
  if (item.cn) {
    const cn = document.createElement('div');
    cn.className = 'cn';
    cn.textContent = item.cn;
    cn.style.top = cnTop + 'mm';
    if (item.center) {
      cn.style.left = '0';
      cn.style.textAlign = 'center';
    } else {
      cn.style.left = (item.cnLeft || 0) + 'px';
    }
    cn.style.right = '0';
    cn.style.fontSize = m.cnFontSize + 'px';
    cn.style.fontFamily = CN_FONT;
    cn.style.color = CN_COLOR;
    row.appendChild(cn);
  }

  // 行注释（预览里双击空白添加）：可叠加在句尾中文下面
  if (item.rowCn) {
    const rcn = document.createElement('div');
    rcn.className = 'cn rowcn';
    rcn.textContent = item.rowCn;
    rcn.style.top = (cnTop + (item.cn ? lineHmm + 0.15 : 0)) + 'mm';
    if (item.center) {
      rcn.style.left = '0';
      rcn.style.textAlign = 'center';
    } else {
      rcn.style.left = (item.cnLeft || 0) + 'px';
    }
    rcn.style.right = '0';
    rcn.style.fontSize = m.cnFontSize + 'px';
    rcn.style.fontFamily = CN_FONT;
    rcn.style.color = CN_COLOR;
    rcn.title = '双击可修改，清空回车即删除';
    row.appendChild(rcn);
  }

  return row;
}

function currentMetrics() {
  const rowMM = parseFloat(el.rowMM.value);
  const gapMM = parseFloat(el.gapMM.value);
  const slantMult = parseFloat(el.slantGap.value) || 1;

  el.rowMMVal.textContent = rowMM + ' mm';
  el.gapMMVal.textContent = gapMM + ' mm';
  el.slantGapVal.textContent = '×' + slantMult.toFixed(1);

  const wordsPerLine = parseInt(el.words.value, 10) || 0;
  el.wordsVal.textContent = wordsPerLine > 0 ? wordsPerLine + ' 词' : '自动';

  const wordGapN = parseFloat(el.wordGap.value);
  el.wordGapVal.textContent = wordGapN.toFixed(1) + ' 个字母';

  const bandPX = (rowMM / 3) * PX_PER_MM;      // 一格 = 行高 1/3
  // 100% 时让小写 x 高恰好占满一格；调小留白更多，调大更饱满（基线始终不变，字仍踩着格线）
  const fontSize = (bandPX / state.xhRatio) * (state.fontScale / 100);
  el.fontScaleVal.textContent = state.fontScale + '%';
  const cnFontSize = fontSize * CN_RATIO;
  const letterSpacing = 0;
  const baseFont = fontCssOf({ b: false, i: false }, fontSize);
  const letterW = measure('n', baseFont, 0, 0);
  const spaceW = measure(' ', baseFont, 0, letterSpacing);
  const wordSpacing = Math.max(0, wordGapN * letterW - spaceW);

  const [w0, h0] = PAPERS[state.paper];
  const pageW = state.landscape ? h0 : w0;
  const pageH = state.landscape ? w0 : h0;

  // 字号 > 100% 时，格线会往上下各多占一点（借行距的位置）；
  // 行距不够就自动撑到刚好容纳，避免相邻两行的格线互相穿插。
  const scale = state.fontScale / 100;
  // 底线/顶线探出行盒的量：字号 > 100% 时各行格线块需要 3×guideOverMM 的间距才不会互相穿插
  const guideOverMM = Math.max(0, (scale - 1) * (rowMM / 3));
  const rowExtraMM = guideOverMM > 0 ? Math.max(0, 3 * guideOverMM + 0.6 - gapMM) : 0;

  el.marginTBVal.textContent = state.marginTB + ' mm';
  el.marginLRVal.textContent = state.marginLR + ' mm';
  el.marginHint.style.display = state.marginLR < DEFAULT_MARGIN_LR ? '' : 'none';

  return {
    rowMM, gapMM, slantMult, wordsPerLine, cnFontSize,
    cnLineH: cnFontSize * 1.25,
    fontSize, letterSpacing, wordSpacing,
    scale: state.fontScale / 100,               // 格线随字号缩放用
    rowExtraMM,                                 // 格线借位需要补的行距
    guideOverMM,                                // 底线探出行盒的量
    baselineY: 2 * bandPX,
    maxPx: contentWidthMM() * PX_PER_MM,
    pageW, pageH,
    balance: state.balance,
    marginTB: state.marginTB,
    marginLR: state.marginLR,
    availPX: (pageH - state.marginTB * 2) * PX_PER_MM,   // 上下各 marginTB
  };
}

function render() {
  // 预览缩放会让实测尺寸带上 zoom，测量前先归 1
  const savedZoom = el.sheet.style.zoom;
  el.sheet.style.zoom = '1';

  const m = currentMetrics();
  const blocks = parseEditor();
  const titleText = el.title.value.trim();
  const headOn = el.showHead.checked;
  const headCustom = el.headCustom.value.trim();

  el.sheet.innerHTML = '';
  pendingGlosses = [];

  /* ---------- 7.1 展开成有序行队列 ----------
     ridx = 队列序号，行注释（rowCnMap）按它记忆；内容不变时序号稳定 */
  const queue = [];
  const push = (item) => {
    item.ridx = queue.length;
    item.rowCn = rowCnMap[item.ridx] || '';
    // 这一行下面有几层小字：单词释义（1 或 2 行）+ 句尾翻译 + 整行注释
    const hasGloss = item.kind === 'text' && item.row.segs.some((s) => s.gloss);
    item.glossLines = hasGloss ? (glossTwoLines[item.ridx] ? 2 : 1) : 0;
    const layers = item.glossLines + (item.cn ? 1 : 0) + (item.rowCn ? 1 : 0);
    // 行下要放小字时，行距不够自动撑开：要躲开本行底线(guideOver)、
    // 也要躲开下一行顶线探进来的量(2×guideOver)，再留 0.8mm 呼吸位
    item.cnExtraMM = layers
      ? Math.max(0, 1.2 + 3 * (m.guideOverMM || 0) + layers * (m.cnLineH / PX_PER_MM + 0.15)
          - (m.gapMM + (m.rowExtraMM || 0)))
      : 0;
    queue.push(item);
  };

  for (const b of blocks) {
    if (b.type !== 'solid') { push({ kind: b.type }); continue; }
    const indentPx = b.indent ? m.fontSize * 2 : 0;
    const rows = wrapRuns(b.runs, {
      ...m,
      firstLimit: b.indent ? m.maxPx - indentPx : null,
    });
    rows.forEach((row, idx) => {
      push({
        kind: 'text',
        row,
        style: 'text',
        indentPx: idx === 0 && b.indent ? indentPx : 0,
        center: b.center,
        cn: idx === rows.length - 1 ? b.cn : '',
        cnLeft: b.indent ? indentPx : 0,
      });
    });
  }

  /* ---------- 7.2 分页 ---------- */
  let page = null;
  let content = null;
  let used = 0;
  let firstPage = true;
  let pageNo = 0;
  let diagPid = null;

  const newPage = () => {
    page = document.createElement('div');
    page.className = 'page';
    content = document.createElement('div');
    content.className = 'page-content';
    // 页边距随设置走：屏幕预览靠这段 padding，打印时由 @page margin 接管（打印样式里 padding 归零）
    content.style.padding = `${m.marginTB}mm ${m.marginLR}mm`;
    page.appendChild(content);
    el.sheet.appendChild(page);

    if (state.grid === 'slant') {
      pageNo += 1;
      diagPid = 'hsdiag' + pageNo;
      const H = m.rowMM * PX_PER_MM * m.scale;
      // 水平间距 ≈ 0.38×行高 → 约 69° 斜线，接近主流衡水体字帖的疏密
      const dx = H * 0.38 * m.slantMult;
      const geom = state.slantDir === 'vert'
        ? `<line x1="0.5" y1="0" x2="0.5" y2="${H}"`
        : `<line x1="0" y1="${H}" x2="${dx}" y2="0"`;
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('width', '0');
      svg.setAttribute('height', '0');
      svg.style.position = 'absolute';
      svg.innerHTML = `<defs><pattern id="${diagPid}" patternUnits="userSpaceOnUse" width="${dx}" height="${H}">` +
        `${geom} stroke="${shadeColor(state.lineColor, -0.62)}" stroke-width="1"/></pattern></defs>`;
      content.appendChild(svg);
    } else {
      diagPid = null;
    }

    if (firstPage) {
      if (titleText) {
        const t = document.createElement('div');
        t.className = 'sheet-title show';
        t.textContent = titleText;
        t.style.fontFamily = state.family;
        t.style.fontSize = Math.max(m.fontSize * 1.15, 16) + 'px';
        content.appendChild(t);
      }
      if (headOn) {
        const head = document.createElement('div');
        head.className = 'page-head show';
        if (headCustom) {
          const span = document.createElement('span');
          span.className = 'custom';
          span.textContent = headCustom;
          head.appendChild(span);
        } else {
          ['姓名', '班级', '日期'].forEach((label) => {
            const span = document.createElement('span');
            span.textContent = label + ' ';
            const blank = document.createElement('span');
            blank.className = 'blank';
            span.appendChild(blank);
            head.appendChild(span);
          });
        }
        content.appendChild(head);
      }
      firstPage = false;
    }

    // 标题/页眉的高度实测（扣除 .page-content 自身 padding），别用经验公式估
    const cs = getComputedStyle(content);
    const pad = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
    used = Math.max(0, content.getBoundingClientRect().height - pad);
  };

  for (const item of queue) {
    const rowPx = m.rowMM * PX_PER_MM;
    const gapPx = (m.gapMM + (m.rowExtraMM || 0)) * PX_PER_MM;
    const extraPx = (item.cnExtraMM || 0) * PX_PER_MM;
    if (!page || used + rowPx + gapPx + extraPx > m.availPX + 0.5) newPage();
    content.appendChild(buildRow(item, m, diagPid));
    used += rowPx + gapPx + extraPx;
  }
  if (!queue.length) newPage();

  /* ---------- 7.3 孤行兜底：末页只剩一行时，从上一页挪一行下来 ---------- */
  const pages = el.sheet.querySelectorAll('.page');
  for (let i = 0; i + 1 < pages.length; i++) {
    const cur = pages[i].firstElementChild;
    const next = pages[i + 1].firstElementChild;
    if (cur && next && next.children.length <= 1 && cur.children.length >= 2) {
      next.insertBefore(cur.lastElementChild, next.firstElementChild);
    }
  }

  /* ---------- 7.4 页脚页码 ----------
     绝对定位在页面底部（落在下边距里），不参与分页计算；
     多页才显示，单页印页码没意义。 */
  if (state.pageNum && pages.length > 1) {
    const footBottom = (m.marginTB / 2).toFixed(1) + 'mm';
    pages.forEach((pageEl, idx) => {
      const foot = document.createElement('div');
      foot.className = 'page-foot';
      foot.textContent = `${idx + 1} / ${pages.length}`;
      foot.style.bottom = footBottom;
      pageEl.appendChild(foot);
    });
  }

  /* ---------- 7.5 单词释义摆到单词正下方 ---------- */
  const glossWrapped = layoutGlosses(m);

  /* ---------- 7.6 基线校准 ----------
     各字体的行盒基线相对格线偏移不同，写死只对舒窈准。
     这里实测一次 delta，把墨迹底边钉在基线格线描边内 0.85px 处。 */
  const sample = el.sheet.querySelector('.row .tx');
  if (sample) {
    const lb = sample.closest('.lb');
    const bm = lb && lb.querySelector('.bm');
    const row = sample.closest('.row');
    const baseLine = row && (row.querySelector('.gl.base') || row.querySelector('.gl'));
    if (bm && baseLine) {
      const delta = bm.getBoundingClientRect().bottom - baseLine.getBoundingClientRect().top;
      const fix = (0.85 - delta) + 'px';
      el.sheet.style.setProperty('--tx-fix', fix);
      // 每页单独设一份：导出图片只克隆 .page，克隆里要能取到这个变量
      pages.forEach((p) => p.style.setProperty('--tx-fix', fix));
    }
  }

  el.sheet.style.zoom = savedZoom;
  scheduleSave();

  // 有释义折成了两行 → 行距要多留一行，重排一次（只重排一轮，不会递归）
  if (glossWrapped && !glossRetryBusy) {
    glossRetryBusy = true;
    render();
    glossRetryBusy = false;
  }
}

/**
 * 把登记的释义逐个摆到单词正下方。
 * · 短释义：盒子贴着文字宽度，居中于单词
 * · 长释义：盒子撑到「到相邻释义中点」为止，超出自动折行（最多两行）
 * 返回是否有释义折到了两行（调用方据此多留一行行距再重排一次）
 */
function layoutGlosses(m) {
  if (!pendingGlosses.length) return false;
  const font = `400 ${m.cnFontSize}px ${CN_FONT}`;
  let wrapped = false;

  const byRow = new Map();
  for (const g of pendingGlosses) {
    const row = g.tx.closest('.row');
    if (!row || !g.tx.isConnected) continue;
    if (!byRow.has(row)) byRow.set(row, []);
    byRow.get(row).push(g);
  }

  byRow.forEach((list, row) => {
    let rowNeedsTwo = false;
    const rowRect = row.getBoundingClientRect();
    const rowW = rowRect.width;
    const items = list.map((g) => {
      const r = g.tx.getBoundingClientRect();
      return { ...g, center: r.left - rowRect.left + r.width / 2, wordW: r.width };
    }).sort((a, b) => a.center - b.center);

    items.forEach((it, idx) => {
      // 与邻居的「分界」取两个释义中心的中点，各自只在自己的槽里排，谁也不压谁
      const boundLeft = idx > 0 ? (items[idx - 1].center + it.center) / 2 : 0;
      const boundRight = idx < items.length - 1 ? (it.center + items[idx + 1].center) / 2 : rowW;
      const maxW = Math.max(28, 2 * Math.min(it.center - boundLeft, boundRight - it.center) - 4);
      const textW = measure(it.text, font) + 6;
      const width = Math.min(maxW, Math.max(it.wordW, textW));
      const left = Math.min(Math.max(0, it.center - width / 2), Math.max(0, rowW - width));

      const el = document.createElement('div');
      el.className = 'gloss-under';
      el.textContent = it.text;
      el.style.left = left + 'px';
      el.style.width = width + 'px';
      el.style.top = (m.rowMM + (m.guideOverMM || 0) + 0.35) + 'mm';
      el.style.fontSize = m.cnFontSize + 'px';
      el.style.fontFamily = CN_FONT;
      el.style.color = CN_COLOR;
      if (it.star) {
        el.dataset.star = '1';
        el.title = '星号释义：在正文里改动 *…* 之间的文字';
      } else if (it.word) {
        el.dataset.word = it.word;
        el.title = '双击可修改，清空回车即删除';
      }
      row.appendChild(el);

      if (el.offsetHeight > m.cnLineH * 1.45) rowNeedsTwo = true;
    });

    // 折行状态变了就让调用方重排一次（多留一行 / 收回一行）
    const ridx = row.getAttribute('data-ridx');
    if (ridx != null) {
      if (rowNeedsTwo && !glossTwoLines[ridx]) { glossTwoLines[ridx] = true; wrapped = true; }
      else if (!rowNeedsTwo && glossTwoLines[ridx]) { delete glossTwoLines[ridx]; wrapped = true; }
    }
  });

  return wrapped;
}

/* ============================ 8. 打印 / 导出 ============================ */

const isSafari = /^((?!chrome|android|crios|fxios|edg).)*safari/i.test(navigator.userAgent);

const stamp = () => {
  const d = new Date();
  const p2 = (n) => (n < 10 ? '0' : '') + n;
  return `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}`;
};

function doPrint() {
  // 浏览器用 document.title 当 PDF 默认文件名，打完把标题还回去
  const oldTitle = document.title;
  document.title = '奕旺衡水体字帖-' + stamp();
  const restore = () => { document.title = oldTitle; };
  window.addEventListener('afterprint', restore, { once: true });
  window.print();
  setTimeout(restore, 1500);   // 兜底：个别浏览器不派发 afterprint
}

function collectCss() {
  let css = '';
  for (const sheet of document.styleSheets) {
    let rules;
    try { rules = sheet.cssRules; } catch (_) { continue; }   // 跨域样式表跳过
    if (!rules) continue;
    for (const rule of rules) css += rule.cssText + '\n';
  }
  return css;
}

/** foreignObject 里没有 <body>，要把它父元素的可继承排版属性搬进包裹层，
    否则行盒基线整体上移、英文不贴线 */
function inheritCss(node) {
  const src = node && node.parentElement ? getComputedStyle(node.parentElement) : getComputedStyle(document.body);
  const props = ['font-family', 'font-weight', 'font-style', 'font-variant', 'font-stretch',
    'letter-spacing', 'word-spacing', 'text-align', 'text-indent', 'text-transform',
    'color', 'direction', 'white-space', 'tab-size', 'font-kerning'];
  let out = '';
  for (const p of props) {
    const v = src.getPropertyValue(p);
    if (v) out += `${p}:${v};`;
  }
  const fs = parseFloat(src.fontSize) || 16;
  const lh = parseFloat(src.lineHeight);
  out += `font-size:${fs}px;`;
  out += `line-height:${isFinite(lh) && lh > 0 ? lh / fs : 'normal'};`;   // 换算成无单位倍数
  return out.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** 单页 → SVG 字符串。footH 有值时把页脚从页面底部挪到裁切框底部（导出图里保留页码） */
function pageToSvg(pageEl, css, wpx, hpx, scale, footH) {
  const clone = pageEl.cloneNode(true);
  clone.style.margin = '0';
  clone.style.boxShadow = 'none';
  clone.style.minHeight = '0';
  clone.style.height = hpx + 'px';
  const inner = clone.querySelector('.page-content');
  if (inner) inner.style.paddingBottom = '0';
  const foot = clone.querySelector('.page-foot');
  if (foot && footH) {
    foot.style.bottom = 'auto';
    foot.style.top = Math.max(0, hpx - footH - 4) + 'px';
  }

  const xml = new XMLSerializer().serializeToString(clone);
  const inh = inheritCss(pageEl);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${wpx * scale}" height="${hpx * scale}" viewBox="0 0 ${wpx} ${hpx}">` +
    `<foreignObject x="0" y="0" width="${wpx}" height="${hpx}">` +
    `<div xmlns="http://www.w3.org/1999/xhtml" style="width:${wpx}px;height:${hpx}px;${inh}">` +
    `<style>${css}</style>${xml}</div></foreignObject></svg>`;
}

const download = (blob, filename) => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 3000);
};

const LONGPAGE_MAX_PX = 16000;   // 长图总高上限，超过就劝退（canvas 有尺寸天花板）

let exporting = false;

/** 导出图片：mode = 'pages' 逐页 / 'long' 全部页拼成一张长图 */
async function exportImages(mode, scale) {
  if (exporting) return;
  const btn = $('exportImgBtn');
  const oldText = btn.textContent;
  exporting = true;
  btn.textContent = '导出中…';

  const savedZoom = el.sheet.style.zoom;
  el.sheet.style.zoom = '1';

  try {
    const pages = [...el.sheet.querySelectorAll('.page')];
    const paper = PAPERS[state.paper];
    const wmm = state.landscape ? paper[1] : paper[0];
    const hmm = state.landscape ? paper[0] : paper[1];
    const wpx = wmm * PX_PER_MM;

    // 按内容实际高度裁掉底部空白；有页码的页再多留一行给页脚
    const contentHeight = (pageEl) => {
      const inner = pageEl.querySelector('.page-content');
      if (!inner) return Math.round(hmm * PX_PER_MM);
      const padBottom = parseFloat(getComputedStyle(inner).paddingBottom) || 0;
      let used = Math.max(inner.scrollHeight - padBottom, 10);
      // 字号 > 100% 时底线会探出行盒，绝对定位不参与 scrollHeight，得单独量一遍
      const innerTop = inner.getBoundingClientRect().top;
      let lowest = 0;
      inner.querySelectorAll('.gl').forEach((gl) => {
        const r = gl.getBoundingClientRect();
        lowest = Math.max(lowest, r.bottom - innerTop);
      });
      if (lowest > 0) used = Math.max(used, lowest + 2);
      const head = pageEl.querySelector('.page-head');
      if (head && getComputedStyle(head).display !== 'none') {
        used += head.offsetHeight + (parseFloat(getComputedStyle(head).marginBottom) || 0);
      }
      return Math.max(Math.round(used), 10);
    };

    const items = pages.map((pageEl) => {
      const foot = pageEl.querySelector('.page-foot');
      const footH = foot ? foot.offsetHeight : 0;
      return { pageEl, footH, h: contentHeight(pageEl) + (footH ? footH + 10 : 0) };
    });

    const css = collectCss();
    const tag = stamp();

    const toImage = (item) => new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = 'data:image/svg+xml;charset=utf-8,' +
        encodeURIComponent(pageToSvg(item.pageEl, css, wpx, item.h, scale, item.footH));
    });

    const blobOf = (canvas) => new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));

    if (mode === 'long') {
      const gap = 24;
      const totalH = items.reduce((sum, it) => sum + it.h, 0) + gap * Math.max(0, items.length - 1);
      if (totalH * scale > LONGPAGE_MAX_PX) {
        el.printHint.textContent = `页数较多（${pages.length} 页），长图会超出图片尺寸上限，请改用「逐页导出」。`;
        return;
      }
      const cv = document.createElement('canvas');
      cv.width = Math.round(wpx * scale);
      cv.height = Math.round(totalH * scale);
      const cx = cv.getContext('2d');
      cx.fillStyle = '#fff';
      cx.fillRect(0, 0, cv.width, cv.height);

      let y = 0;
      for (const it of items) {
        const img = await toImage(it);
        if (img) cx.drawImage(img, 0, Math.round(y * scale), cv.width, Math.round(it.h * scale));
        y += it.h + gap;
      }
      const blob = await blobOf(cv);
      if (blob) download(blob, `奕旺衡水体字帖-${tag}-长图.png`);
      el.printHint.textContent = `已导出长图：${pages.length} 页拼成 1 张 PNG（${scale} 倍高清）。`;
      return;
    }

    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const img = await toImage(it);
      if (!img) continue;
      const cv = document.createElement('canvas');
      cv.width = Math.round(wpx * scale);
      cv.height = Math.round(it.h * scale);
      const cx = cv.getContext('2d');
      cx.fillStyle = '#fff';
      cx.fillRect(0, 0, cv.width, cv.height);
      cx.drawImage(img, 0, 0, cv.width, cv.height);
      const blob = await blobOf(cv);
      if (blob) download(blob, `奕旺衡水体字帖-${tag}-p${i + 1}.png`);
    }
    el.printHint.textContent = `已导出 ${pages.length} 张 PNG（${scale} 倍高清，按内容高度裁切）到下载文件夹。`;
  } finally {
    el.sheet.style.zoom = savedZoom;
    exporting = false;
    btn.textContent = oldText;
  }
}

/* ============================ 9. 释义浮层（双击预览） ============================ */

let popMode = null;   // 'word' | 'row'
let popKey = null;

function openPop(mode, key, prefill, rect) {
  popMode = mode;
  popKey = key;
  el.glossPopInput.value = prefill || '';
  el.glossPopInput.placeholder = mode === 'word' ? '中文释义' : '整行中文注释';
  el.glossPop.style.display = 'flex';

  // 定位到目标下方：getBoundingClientRect 已是屏幕坐标，扣掉 stage 原点再加滚动量
  const sr = el.stage.getBoundingClientRect();
  const left = Math.min(Math.max(8, rect.left - sr.left + el.stage.scrollLeft), el.stage.clientWidth - 250);
  const top = rect.bottom - sr.top + el.stage.scrollTop + 6;
  el.glossPop.style.left = left + 'px';
  el.glossPop.style.top = top + 'px';
  el.glossPopInput.focus();
  el.glossPopInput.select();
}

function closePop(save) {
  if (el.glossPop.style.display === 'none') return;
  if (save && popKey != null) {
    const value = el.glossPopInput.value.trim();
    if (popMode === 'word') {
      if (value) glossMap[popKey] = value; else delete glossMap[popKey];
      clearMeasures();            // 释义宽度变了，行宽缓存作废
    } else if (popMode === 'row') {
      if (value) rowCnMap[popKey] = value; else delete rowCnMap[popKey];
    }
    render();
  }
  el.glossPop.style.display = 'none';
  popMode = null;
  popKey = null;
}

function setupGlossPopover() {
  el.sheet.addEventListener('dblclick', (e) => {
    // ⓪ 双击单词下方的释义 → 改这一条（星号释义要回正文改）
    const under = e.target.closest && e.target.closest('.gloss-under');
    if (under && el.sheet.contains(under)) {
      if (under.dataset.star) return;                 // 星号释义不可在这里改
      const key = under.dataset.word;
      if (key) {
        openPop('word', key, glossMap[key] || '', under.getBoundingClientRect());
        e.preventDefault();
      }
      return;
    }

    // ① 双击英文单词 → 单词释义
    const tx = e.target.closest && e.target.closest('.tx');
    if (tx && el.sheet.contains(tx)) {
      const sel = window.getSelection();
      const picked = sel && sel.rangeCount ? sel.toString() : '';
      const word = (picked.match(/[A-Za-z][A-Za-z'\u2019-]*/) || [''])[0].replace(/[-'\u2019]+$/, '');
      const key = normKey(word);
      if (!key) return;
      openPop('word', key, glossMap[key] || lookupGloss(word) || '', sel.getRangeAt(0).getBoundingClientRect());
      e.preventDefault();
      return;
    }

    // ② 双击已有行注释 → 编辑这一条
    const rcn = e.target.closest && e.target.closest('.rowcn');
    if (rcn && el.sheet.contains(rcn)) {
      const row = rcn.closest('.row');
      const ridx = row && row.getAttribute('data-ridx');
      if (ridx != null && rowCnMap[ridx] != null) {
        openPop('row', parseInt(ridx, 10), rowCnMap[ridx], rcn.getBoundingClientRect());
        e.preventDefault();
      }
      return;
    }

    // 句尾中文（编辑区里写的）要在编辑区改，这里不响应
    if (e.target.closest && e.target.closest('.cn')) return;

    // ③ 双击行间空白 → 给上方那行加行注释
    const rows = [...el.sheet.querySelectorAll('.row')];
    const y = e.clientY;
    let target = null;
    for (let i = rows.length - 1; i >= 0; i--) {
      if (y >= rows[i].getBoundingClientRect().top) { target = rows[i]; break; }
    }
    if (!target) return;
    const rect = target.getBoundingClientRect();
    if (y - rect.bottom > rect.height * 2.2) return;    // 点得离最后一行太远，不认定
    const ridx = target.getAttribute('data-ridx');
    if (ridx == null) return;
    openPop('row', parseInt(ridx, 10), rowCnMap[ridx] || '', rect);
    e.preventDefault();
  });

  el.glossPopInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); closePop(true); }
    else if (e.key === 'Escape') { e.preventDefault(); closePop(false); }
  });
  el.glossPopInput.addEventListener('blur', () => closePop(true));
}

/* ============================ 10. 控件绑定 ============================ */

function selectInGroup(container, btn) {
  container.querySelectorAll('button').forEach((b) => b.classList.remove('on'));
  btn.classList.add('on');
}

/** 滑块轨道按当前值填色（--fill 供 CSS 的 linear-gradient 用） */
function paintRange(input) {
  const min = parseFloat(input.min) || 0;
  const max = parseFloat(input.max) || 100;
  const value = parseFloat(input.value) || 0;
  input.style.setProperty('--fill', ((value - min) / (max - min) * 100) + '%');
}

function paintAllRanges() {
  document.querySelectorAll('input[type="range"]').forEach(paintRange);
}

function setupControls() {
  let timer;
  const debounced = () => { clearTimeout(timer); timer = setTimeout(render, 120); };

  el.title.addEventListener('input', debounced);
  el.headCustom.addEventListener('input', debounced);
  el.showHead.addEventListener('change', render);
  el.rowMM.addEventListener('input', render);
  el.gapMM.addEventListener('input', render);
  el.words.addEventListener('input', render);
  el.wordGap.addEventListener('input', render);
  el.slantGap.addEventListener('input', render);
  el.fontScale.addEventListener('input', function () {
    state.fontScale = parseInt(this.value, 10) || 100;
    render();
  });

  el.lineColor.addEventListener('input', function () {
    state.lineColor = this.value;
    render();
  });
  document.querySelectorAll('.swatch').forEach((sw) => {
    sw.addEventListener('click', () => {
      state.lineColor = sw.getAttribute('data-c');
      el.lineColor.value = state.lineColor;
      render();
    });
  });

  el.paperSel.addEventListener('change', function () {
    state.paper = this.value;
    applyPaper();
    render();
  });

  el.orientSeg.addEventListener('click', function (e) {
    if (e.target.tagName !== 'BUTTON') return;
    state.landscape = e.target.getAttribute('data-o') === 'landscape';
    selectInGroup(this, e.target);
    applyPaper();
    render();
  });

  el.gridSeg.addEventListener('click', function (e) {
    if (e.target.tagName !== 'BUTTON') return;
    state.grid = e.target.getAttribute('data-g');
    selectInGroup(this, e.target);
    const showSlant = state.grid === 'slant';
    el.slantCell.style.display = showSlant ? '' : 'none';
    el.slantDirCell.style.display = showSlant ? '' : 'none';
    render();
  });

  el.slantDirSeg.addEventListener('click', function (e) {
    if (e.target.tagName !== 'BUTTON') return;
    state.slantDir = e.target.getAttribute('data-d');
    selectInGroup(this, e.target);
    render();
  });

  el.fontSel.addEventListener('change', function () {
    state.family = this.value;
    state.xhRatio = FALLBACK_XH;
    calibrateXHeight();
    document.fonts.load(`100px ${state.family}`).then(() => {
      clearMeasures();           // 旧字体的测宽缓存全部作废
      calibrateXHeight();
      render();
    });
    render();
  });

  $('printBtn').addEventListener('click', doPrint);

  /* ---------- 导出：主按钮用上次的选择，箭头打开选项菜单 ---------- */
  const runExport = () => exportImages(state.exportMode, state.exportScale);
  $('exportImgBtn').addEventListener('click', runExport);

  const closeMenu = () => el.exportMenu.classList.remove('show');
  $('exportMenuBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    el.exportMenu.classList.toggle('show');
  });
  el.exportMenu.addEventListener('click', (e) => {
    const item = e.target.closest('button[data-mode]');
    if (!item) return;
    state.exportMode = item.getAttribute('data-mode');
    state.exportScale = parseInt(item.getAttribute('data-scale'), 10) || 2;
    markExportMenu();
    closeMenu();
    scheduleSave();
    runExport();
  });
  document.addEventListener('click', closeMenu);

  /* ---------- 细节调整 ---------- */
  el.balanceChk.addEventListener('change', function () {
    state.balance = this.checked;
    render();
  });
  el.pageNumChk.addEventListener('change', function () {
    state.pageNum = this.checked;
    render();
  });
  el.traceSeg.addEventListener('click', function (e) {
    if (e.target.tagName !== 'BUTTON') return;
    state.traceColor = e.target.getAttribute('data-t');
    selectInGroup(this, e.target);
    applyTraceColor();
    render();
  });
  el.marginTB.addEventListener('input', function () {
    state.marginTB = parseInt(this.value, 10);
    applyPaper();
    render();
  });
  el.marginLR.addEventListener('input', function () {
    state.marginLR = parseInt(this.value, 10);
    applyPaper();
    render();
  });

  /* ---------- 清空并恢复示例 ---------- */
  const clearMask = el.clearMask;
  const openClear = () => clearMask.classList.add('show');
  const closeClear = () => clearMask.classList.remove('show');
  $('resetBtn').addEventListener('click', openClear);
  $('clearCancel').addEventListener('click', closeClear);
  $('clearClose').addEventListener('click', closeClear);
  clearMask.addEventListener('click', (e) => { if (e.target === clearMask) closeClear(); });
  $('clearOk').addEventListener('click', () => { closeClear(); resetAll(); });

  /* ---------- 快捷键 ---------- */
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { closeMenu(); closeClear(); el.helpMask.classList.remove('show'); return; }
    if (!(e.ctrlKey || e.metaKey)) return;
    const key = e.key.toLowerCase();
    if (key === 'p') { e.preventDefault(); doPrint(); }
    else if (key === 's') { e.preventDefault(); runExport(); }
    else if (key === 'k' && e.shiftKey) { e.preventDefault(); openClear(); }
  });

  // 拖动中缝调整左栏宽度（320–720px）
  const divider = $('divider');
  let dragging = false;
  divider.addEventListener('mousedown', (e) => {
    dragging = true;
    divider.classList.add('drag');
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    e.preventDefault();
  });
  document.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    const w = Math.min(720, Math.max(320, e.clientX));
    document.documentElement.style.setProperty('--side-w', w + 'px');
  });
  document.addEventListener('mouseup', () => {
    if (!dragging) return;
    dragging = false;
    divider.classList.remove('drag');
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
  });

  // 预览缩放：只影响屏幕，打印/导出始终真实尺寸
  const applyZoom = () => {
    el.sheet.style.zoom = state.zoom / 100;
    el.zoomPct.textContent = state.zoom + '%';
  };
  $('zoomIn').addEventListener('click', () => { state.zoom = Math.min(200, state.zoom + 10); applyZoom(); });
  $('zoomOut').addEventListener('click', () => { state.zoom = Math.max(50, state.zoom - 10); applyZoom(); });
  $('zoomReset').addEventListener('click', () => { state.zoom = 100; applyZoom(); });

  // 使用说明
  $('helpBtn').addEventListener('click', () => el.helpMask.classList.add('show'));
  $('helpClose').addEventListener('click', () => el.helpMask.classList.remove('show'));
  el.helpMask.addEventListener('click', (e) => { if (e.target === el.helpMask) el.helpMask.classList.remove('show'); });

  el.printHint.textContent = isSafari
    ? 'Safari：打印框左下角「PDF ▾」→ 存储为 PDF'
    : '导出 PDF：打印框里切「另存为 PDF」';

  // 滑块填充色随值变化
  document.querySelectorAll('input[type="range"]').forEach((input) => {
    paintRange(input);
    input.addEventListener('input', () => paintRange(input));
  });
}

/* ============================ 11. 控件状态同步 ============================ */

/** 单选组按钮态跟着 state 走 */
function markSeg(container, attr, value) {
  container.querySelectorAll('button').forEach((btn) => {
    btn.classList.toggle('on', btn.getAttribute(attr) === value);
  });
}

/** 导出菜单里给当前选项打勾 */
function markExportMenu() {
  el.exportMenu.querySelectorAll('button[data-mode]').forEach((btn) => {
    const hit = btn.getAttribute('data-mode') === state.exportMode &&
      parseInt(btn.getAttribute('data-scale'), 10) === state.exportScale;
    const tick = btn.querySelector('.tick');
    if (tick) tick.textContent = hit ? '✓' : '';
  });
}

/** 把所有控件刷成当前 state（启动、恢复存档、清空重来共用） */
function syncControls() {
  el.fontSel.value = state.family;
  el.paperSel.value = state.paper;
  el.lineColor.value = state.lineColor;
  el.marginTB.value = state.marginTB;
  el.marginLR.value = state.marginLR;
  el.fontScale.value = state.fontScale;
  el.balanceChk.checked = state.balance;
  el.pageNumChk.checked = state.pageNum;

  markSeg(el.orientSeg, 'data-o', state.landscape ? 'landscape' : 'portrait');
  markSeg(el.gridSeg, 'data-g', state.grid);
  markSeg(el.slantDirSeg, 'data-d', state.slantDir);
  markSeg(el.traceSeg, 'data-t', state.traceColor);

  const slant = state.grid === 'slant';
  el.slantCell.style.display = slant ? '' : 'none';
  el.slantDirCell.style.display = slant ? '' : 'none';

  paintAllRanges();
  markExportMenu();
}

/** 清空正文、释义与全部设置，回到自带示例 */
function resetAll() {
  try { localStorage.removeItem(STORAGE_KEY); } catch (_) { /* 隐私模式忽略 */ }

  Object.assign(state, {
    family: 'HengshuiTi', grid: 'two', slantDir: 'slant',
    lineColor: '#d65c5c', traceColor: '#c9c9c9',
    paper: 'A4', landscape: false, balance: true, pageNum: true,
    fontScale: 100,
    marginTB: DEFAULT_MARGIN_TB, marginLR: DEFAULT_MARGIN_LR,
    exportMode: 'pages', exportScale: 2, zoom: 100,
  });

  glossMap = {};
  rowCnMap = {};
  glossTwoLines = {};
  el.title.value = '';
  el.showHead.checked = false;
  el.headCustom.value = '';
  el.rowMM.value = 8.5;
  el.gapMM.value = 4;
  el.words.value = 11;
  el.wordGap.value = 1.2;
  el.slantGap.value = 1;
  el.fontScale.value = 100;
  el.insN.value = 1;
  el.editor.innerHTML = DEMO_HTML;
  el.sheet.style.zoom = '1';
  el.zoomPct.textContent = '100%';

  applyTraceColor();
  applyPaper();
  syncControls();
  clearMeasures();
  render();
}

/* ============================ 12. 本地存档 ============================ */

let saveTimer;
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 600);
}

function save() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      v: 1,
      editor: el.editor.innerHTML,
      gloss: glossMap,
      rowCn: rowCnMap,
      cfg: {
        family: state.family, grid: state.grid, slantDir: state.slantDir,
        lineColor: state.lineColor, traceColor: state.traceColor,
        fontScale: state.fontScale,
        paper: state.paper, landscape: state.landscape,
        balance: state.balance, pageNum: state.pageNum,
        marginTB: state.marginTB, marginLR: state.marginLR,
        exportMode: state.exportMode, exportScale: state.exportScale,
        title: el.title.value, head: el.showHead.checked, headCustom: el.headCustom.value,
        rowMM: el.rowMM.value, gapMM: el.gapMM.value, words: el.words.value,
        wordGap: el.wordGap.value, slantGap: el.slantGap.value,
      },
    }));
  } catch (_) { /* 隐私模式下 localStorage 可能不可用，忽略 */ }
}

function restore() {
  let data;
  try { data = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null'); } catch (_) { return false; }
  if (!data || data.v !== 1) return false;

  const cfg = data.cfg || {};
  state.family = cfg.family || state.family;
  state.grid = cfg.grid || state.grid;
  state.slantDir = cfg.slantDir || state.slantDir;
  state.lineColor = cfg.lineColor || state.lineColor;
  state.traceColor = cfg.traceColor || state.traceColor;
  state.fontScale = cfg.fontScale ? parseInt(cfg.fontScale, 10) : state.fontScale;
  state.paper = cfg.paper || state.paper;
  state.landscape = !!cfg.landscape;
  state.balance = cfg.balance !== undefined ? !!cfg.balance : state.balance;
  state.pageNum = cfg.pageNum !== undefined ? !!cfg.pageNum : state.pageNum;
  state.marginTB = cfg.marginTB ? parseInt(cfg.marginTB, 10) : state.marginTB;
  state.marginLR = cfg.marginLR ? parseInt(cfg.marginLR, 10) : state.marginLR;
  state.exportMode = cfg.exportMode || state.exportMode;
  state.exportScale = cfg.exportScale ? parseInt(cfg.exportScale, 10) : state.exportScale;

  el.title.value = cfg.title || '';
  el.showHead.checked = !!cfg.head;
  el.headCustom.value = cfg.headCustom || '';
  if (cfg.rowMM) el.rowMM.value = cfg.rowMM;
  if (cfg.gapMM) el.gapMM.value = cfg.gapMM;
  if (cfg.words) el.words.value = cfg.words;
  if (cfg.wordGap) el.wordGap.value = cfg.wordGap;
  if (cfg.slantGap) el.slantGap.value = cfg.slantGap;

  if (typeof data.editor === 'string' && data.editor.trim()) el.editor.innerHTML = data.editor;
  glossMap = data.gloss || {};
  rowCnMap = data.rowCn || {};
  return true;
}

/* ============================ 13. 启动 ============================ */

function boot() {
  setupEditor();
  setupControls();
  setupGlossPopover();

  const restored = restore();
  applyTraceColor();
  applyPaper();
  syncControls();
  calibrateXHeight();
  render();

  // 字体加载完成后重测一遍（加载前测到的都是回退字体的宽度）
  const family = state.family;
  document.fonts.load(`100px ${family}`).then(() => {
    clearMeasures();
    calibrateXHeight();
    render();
  });

  if (!restored) el.editor.focus({ preventScroll: true });   // 别让 focus 把设置栏滚到底部
}

boot();
})();
