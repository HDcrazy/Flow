/* Flow — t.bilibili.com 动态页兜底隐藏
   仅注入 https://t.bilibili.com/*，由弹窗里的「动态页」开关控制（granularRules["bilibili.com"]）。
   CSS（lib/constants.js 的 CSS_MAP）已经按类名隐藏左栏 / 回到旧版按钮；
   这里再按“可见文字”定位一次，作为 B 站改类名 / 改结构时的兜底（两段都由
   bb-dynamic 分组统一控制）：
     左栏          → 找到写着「社区中心」的标题，向上收窄到左侧栏（宽度受限且不含动态列表）
     回到旧版按钮  → 找到写着「回到旧版」的按钮（文字或 title / aria-label 都算），隐藏它本身；
                      另外把「明显不是回到旧版」的同排按钮放回去，避免 CSS 的 :first-child
                      在 B 站下线 / 换序这个按钮之后指错目标                            */
(() => {
  'use strict';
  if (typeof location === 'undefined' || location.hostname !== 't.bilibili.com') return;
  if (typeof chrome === 'undefined' || !chrome.storage) return;

  const STORE = 'bilibili.com';
  const ATTR = 'data-ff-dyn-hide';
  const SIDEBAR_BTN = '.bili-dyn-sidebar__btn';
  const OLDVER = '回到旧版';
  // 仪表盘 / 弹窗已把这几种动态页精简合并成一个 bb-dynamic 分组开关；
  // kind 只用于区分两段兜底各自的 DOM 标记，是否生效统一看 bb-dynamic。
  const GROUP = 'bb-dynamic';
  const RULES = [
    { kind: 'dyn-left', text: '社区中心' },
    { kind: 'dyn-oldver', text: OLDVER },
  ];
  const DEFAULTS = { [GROUP]: true };

  let rules = {};
  let timer = 0;

  const flat = (el) => String(el.textContent || '').replace(/\s+/g, '');
  const enabled = (id) => (typeof rules[id] === 'boolean' ? rules[id] : DEFAULTS[id] === true);
  // 文字 + title + aria-label：图标按钮没有文字，标签只在这些属性里
  const labelOf = (el) => flat(el) + ' ' + (el.getAttribute('title') || '') + ' ' + (el.getAttribute('aria-label') || '');

  // 只包着这段文字的、最外层的元素（例如 <button><span>回到旧版</span></button> 里的 button）
  function tightest(el, text) {
    let node = el;
    let parent = el.parentElement;
    while (parent && parent !== document.body && flat(parent) === text) {
      node = parent;
      parent = parent.parentElement;
    }
    return node;
  }

  function byText(text) {
    if (!document.body) return null;
    for (const el of document.body.querySelectorAll('*')) {
      if (el.childElementCount > 6) continue;
      const raw = el.textContent;
      if (!raw || raw.length > 12) continue;
      if (flat(el) !== text) continue;
      let nested = false;
      for (const child of el.children) {
        if (flat(child) === text) {
          nested = true;
          break;
        }
      }
      if (!nested) return el;
    }
    return null;
  }

  // 从标题向上找到左侧栏：只收「宽度有限、且不含动态列表」的祖先，避免误伤整个页面
  function columnOf(el, limit) {
    let node = el;
    let parent = el.parentElement;
    while (parent && parent !== document.body) {
      const width = parent.getBoundingClientRect().width;
      if (!(width > 0 && width <= limit)) break;
      if (parent.querySelector('main, .bili-dyn-list, .bili-dyn-item, [class*="dyn-item"]')) break;
      node = parent;
      parent = parent.parentElement;
    }
    return node;
  }

  function hide(el, id) {
    if (!el || el.getAttribute(ATTR) === id) return;
    el.setAttribute(ATTR, id);
    el.style.setProperty('display', 'none', 'important');
  }

  function unhide(id) {
    const nodes = document.querySelectorAll('[' + ATTR + '="' + id + '"]');
    for (const el of nodes) {
      el.removeAttribute(ATTR);
      el.style.removeProperty('display');
    }
  }

  // 返回真正的「回到旧版」按钮（认不出就返回 null），并把明显不是它的同排按钮放回去。
  // CSS 那条规则是 :first-child（按顺序认），B 站一旦下线 / 换序这个按钮就会指错，
  // 所以：认得出目标 → 其余按钮一律放回；认不出目标 → 只放回有明确标签的按钮，
  // 完全无标签的按钮留给 CSS 判断（避免把真正的目标放出来）。
  function reconcileOldver() {
    const buttons = document.querySelectorAll(SIDEBAR_BTN);
    if (!buttons.length) return null;
    let target = null;
    for (const b of buttons) {
      if (labelOf(b).indexOf(OLDVER) !== -1) {
        target = b;
        break;
      }
    }
    for (const b of buttons) {
      if (target && (b === target || b.contains(target))) continue;
      if (!labelOf(b).trim()) continue;
      b.style.setProperty('visibility', 'visible', 'important');
    }
    return target;
  }

  function releaseOldver() {
    for (const b of document.querySelectorAll(SIDEBAR_BTN)) b.style.removeProperty('visibility');
  }

  function apply() {
    for (const { kind, text } of RULES) {
      if (!enabled(GROUP)) {
        unhide(kind);
        if (kind === 'dyn-oldver') releaseOldver();
        continue;
      }
      const leaf = byText(text);
      if (leaf) {
        const block = tightest(leaf, text);
        hide(kind === 'dyn-left' ? columnOf(block, Math.min(420, Math.max(260, window.innerWidth * 0.32))) : block, kind);
      }
      if (kind === 'dyn-oldver') {
        const target = reconcileOldver();
        if (!leaf && target) hide(target, kind);
      }
    }
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(apply, 300);
  }

  function start() {
    apply();
    if (document.documentElement) {
      new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true });
    }
  }

  chrome.storage.local.get('granularRules', (data) => {
    rules = (data && data.granularRules && data.granularRules[STORE]) || {};
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
    else start();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.granularRules) return;
    rules = (changes.granularRules.newValue || {})[STORE] || {};
    apply();
  });
})();
