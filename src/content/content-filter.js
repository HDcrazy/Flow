// Flow — 内容屏蔽（content-filter.js）
// 规则来源：lockType=CONTENT 的规则（锁定 → 新建/编辑规则 → 锁定类型选「内容屏蔽」）。
// 同一个网站可能命中多条 CONTENT 规则：SW 的 rule-content.js 已经按「叠加取严格」
// 合成好一份计划（关键词并集 / 任一开摩擦即开 / 屏数取最小），内容脚本只负责执行。
//
// 两个策略：
//   1) 关键词隐藏：页面里出现关键词的卡片隐藏。只在「像一张卡片」的祖先上动手：
//      文字量受控、高度不超过一屏多、别爬到导航 / 整列 / 整个列表；支持 open shadow root。
//   2) 无限流滚动摩擦：滚过 N 屏后**夹住滚动**，不跳转、不盖全屏提示；
//      预算按「网站 + 自然日」累计（local.contentFrictionUsage），刷新 / 重开推荐流
//      不会清零 —— 当天滚够 N 屏后，重载也只能停在第一屏，次日 00:00 重置。
//
// 规则变化即时生效：监听 blockRules，重新向 SW 要计划；每 60s 兜底再问一次。
(async () => {
  if (!chrome?.runtime?.id) return;
  const href = location.href;
  if (!/^https?:/.test(href)) return;
  if (href.startsWith(chrome.runtime.getURL(""))) return;
  const rawHost = String(location.hostname || "").toLowerCase();
  // 规则对象可能写成 www.example.com / *.example.com：向 SW 要计划时用原始 host；
  // 滚动用量按去 www 的站点记账（www 和非 www 共享一份预算）。
  const host = rawHost.replace(/^www\./, "");

  const dayKey = () => {
    const d = new Date();
    const p = (n) => (n < 10 ? "0" : "") + n;
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
  };

  // 全局 allowList / neverTrackDomains 是「拦截 / 计时」的豁免，不控制内容屏蔽：
  // 内容屏蔽只看 CONTENT 规则自己的对象层。否则「站点以前加过全局白名单」会让
  // 规则看着配好了却完全不生效（我踩过这个坑）。

  // 今天的滚动预算（按站）：读一次，之后命中上限时写。
  let usedToday = 0;
  let usedLoads = 0;
  await new Promise((res) => {
    chrome.storage.local.get(["contentFrictionUsage"], (r) => {
      const all = (r && r.contentFrictionUsage) || {};
      const u = all && all[host];
      const today = dayKey();
      if (u && u.date === today) {
        usedToday = Math.round(Math.max(0, Math.min(10000, Number(u.screens) || 0)));
        usedLoads = Math.round(Math.max(0, Math.min(10000, Number(u.loads) || 0)));
      }
      res();
    });
  });

  const writeUsage = (screens, loads) => {
    try {
      chrome.storage.local.get(["contentFrictionUsage"], (r) => {
        const all = (r && r.contentFrictionUsage) || {};
        const next = {};
        const cutoff = Date.now() - 14 * 86400000;
        // 只留最近 14 天，避免 map 无限长
        Object.keys(all).forEach((h) => {
          const e = all[h];
          if (!e || typeof e !== "object") return;
          const t = Date.parse(e.date || "");
          if (isNaN(t) || t < cutoff) return;
          next[h] = e;
        });
        const prev = all[host] && all[host].date === dayKey() ? all[host] : null;
        next[host] = {
          date: dayKey(),
          screens: Math.max(0, Math.min(10000, Math.round(Number(screens) || 0))),
          loads: Math.max(
            Number(loads) || 0,
            prev && typeof prev.loads === "number" ? prev.loads : 0
          ),
        };
        chrome.storage.local.set({ contentFrictionUsage: next });
      });
    } catch (_) {}
  };

  // 当前生效的内容计划（由 SW 合成）。
  let cfg = { hideCards: false, keywords: [], sfEnabled: false, sfScreens: 3 };

  // 注意：消息名不要用 ENGINE_ 前缀 —— SW 的 handle() 会先把所有 ENGINE_* 交给
  // engine-runtime.handleMessage，不认识的会直接返回 {ok:false,error:"unknown"}，
  // 永远到不了 service-worker 的 switch（内容屏蔽「实测无效」的根因）。
  const fetchPlan = () =>
    new Promise((res) => {
      try {
        chrome.runtime.sendMessage({ type: "CONTENT_PLAN_GET", host: rawHost }, (r) => {
          if (chrome.runtime.lastError || !r || !r.ok) return res(null);
          res(r.plan);
        });
      } catch (_) {
        res(null);
      }
    });

  // ─────────────────────────── 1) 关键词隐藏 ───────────────────────────
  const HIDDEN_CLASS = "ff-kw-hidden";
  const TAG = "data-ff-kw";
  const SKIP_TAGS = ["SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA", "TITLE", "SVG", "CANVAS"];
  const SKIP_REGIONS = 'nav, header, footer, [role="navigation"], [role="banner"]';

  let seen = new WeakSet();
  let kwObserver = null;
  let kwTimer = null;
  let kwActive = false;
  let lastPassAt = 0;

  const clearHidden = () => {
    document.querySelectorAll("." + HIDDEN_CLASS).forEach((el) => {
      try {
        el.style.removeProperty("display");
        el.classList.remove(HIDDEN_CLASS);
        el.removeAttribute(TAG);
      } catch (_) {}
    });
    // shadow root 里的隐藏元素 querySelectorAll 选不到，单独扫一遍
    eachShadowRoot((root) => {
      root.querySelectorAll("." + HIDDEN_CLASS).forEach((el) => {
        try {
          el.style.removeProperty("display");
          el.classList.remove(HIDDEN_CLASS);
          el.removeAttribute(TAG);
        } catch (_) {}
      });
    });
  };

  // 收集文档 + 所有 open shadow root；深度封顶，避免怪页面把这里拖死。
  // 结果缓存 1.5s：无限流页面每 900ms 扫一遍时，别每次都 querySelectorAll("*")。
  const shadowRoots = [];
  let rootsCachedAt = 0;
  const collectShadowRoots = (root, depth) => {
    if (!root || depth > 6) return;
    let all;
    try {
      all = root.querySelectorAll("*");
    } catch (_) {
      return;
    }
    for (const el of all) {
      if (!el.shadowRoot) continue;
      shadowRoots.push(el.shadowRoot);
      collectShadowRoots(el.shadowRoot, depth + 1);
    }
  };
  function eachShadowRoot(fn) {
    if (!rootsCachedAt || Date.now() - rootsCachedAt > 1500) {
      shadowRoots.length = 0;
      try {
        collectShadowRoots(document, 0);
      } catch (_) {}
      rootsCachedAt = Date.now();
    }
    shadowRoots.forEach((r) => {
      try {
        fn(r);
      } catch (_) {}
    });
  }

  // 从命中关键词的元素往上找「一张卡片」：文字量 / 尺寸都受控，
  // 别爬到整列（子元素太多）或整块列表（文字太多、高度超一屏多）。
  const pickCard = (el) => {
    const vh = window.innerHeight || 800;
    let best = el;
    let node = el;
    for (let i = 0; i < 8; i++) {
      const parent = node.parentElement;
      if (!parent) break;
      const ptag = parent.tagName;
      if (ptag === "BODY" || ptag === "HTML" || ptag === "MAIN") break;
      if (SKIP_TAGS.indexOf(ptag) !== -1) break;
      if (parent.closest(SKIP_REGIONS)) break;
      if ((parent.textContent || "").length > 700) break;
      const rect = parent.getBoundingClientRect();
      if (!rect || rect.width < 80 || rect.height < 24) break;
      if (rect.height > vh * 1.2) break;
      if (parent.children && parent.children.length > 12) break;
      best = parent;
      node = parent;
    }
    return best;
  };

  const hideCard = (target, kw) => {
    if (!target) return false;
    const tag = target.tagName;
    if (tag === "BODY" || tag === "HTML" || tag === "MAIN") return false;
    if (SKIP_TAGS.indexOf(tag) !== -1) return false;
    if (target.closest(SKIP_REGIONS)) return false;
    if (target.closest("." + HIDDEN_CLASS)) return false;
    if (target.querySelector("." + HIDDEN_CLASS)) return false;
    try {
      target.style.setProperty("display", "none", "important");
      target.classList.add(HIDDEN_CLASS);
      target.setAttribute(TAG, kw);
      return true;
    } catch (_) {
      return false;
    }
  };

  const scanRoot = (root, budget) => {
    let node;
    try {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode: (n) => {
          const p = n.parentElement;
          if (!p) return NodeFilter.FILTER_REJECT;
          if (SKIP_TAGS.indexOf(p.tagName) !== -1) return NodeFilter.FILTER_REJECT;
          return NodeFilter.FILTER_ACCEPT;
        },
      });
      while (budget > 0 && (node = walker.nextNode())) {
        budget--;
        const text = (node.nodeValue || "").toLowerCase();
        if (!text) continue;
        const kw = cfg.keywords.find((k) => text.indexOf(k) !== -1);
        if (!kw) continue;
        const pe = node.parentElement;
        if (!pe || seen.has(pe)) continue;
        seen.add(pe);
        hideCard(pickCard(pe), kw);
      }
    } catch (_) {}
    return budget;
  };

  const hideKeywordMatches = () => {
    if (!document.body) return;
    lastPassAt = Date.now();
    seen = new WeakSet();
    let budget = 8000;
    budget = scanRoot(document, budget);
    eachShadowRoot((root) => {
      if (budget > 0) budget = scanRoot(root, budget);
    });
  };

  const scheduleKeywordPass = () => {
    if (kwTimer) return;
    // 400ms 防抖 + 最短 900ms 间隔：无限流的 DOM 一直在动，别把主线程占满。
    const wait = Math.max(400, 900 - (Date.now() - lastPassAt));
    kwTimer = setTimeout(() => {
      kwTimer = null;
      lastPassAt = Date.now();
      if (kwActive) hideKeywordMatches();
    }, wait);
  };

  const startKeywords = () => {
    if (kwActive) return;
    kwActive = true;
    hideKeywordMatches();
    if (kwObserver) return;
    kwObserver = new MutationObserver(() => scheduleKeywordPass());
    try {
      kwObserver.observe(document.documentElement, { childList: true, subtree: true });
    } catch (_) {}
  };

  const stopKeywords = () => {
    kwActive = false;
    if (kwTimer) {
      clearTimeout(kwTimer);
      kwTimer = null;
    }
    if (kwObserver) {
      try {
        kwObserver.disconnect();
      } catch (_) {}
      kwObserver = null;
    }
    clearHidden();
  };

  // ─────────────────────── 2) 无限流滚动摩擦（前 X 屏自由看，之后停住）───────────────────────
  // 语义：每次页面加载都允许**自由滚动前 X 屏**（不是从顶部就锁死），且受当天总量约束。
  // 到上限后拦输入（wheel / touchmove / 翻页键）；位置只在越界时夹一次，并用「锁定的像素位置」
  // 做比较 —— 不再按屏幕比例反复 setScrollTop，避免浏览器地址栏 / 布局变化导致的来回跳（闪烁）。
  const HINT_ID = "ff-friction-hint";
  let scrollAttached = false;
  let hintEl = null;
  let lastCheck = 0;
  let touchStartY = 0;
  let marked = false; // 本次加载是否已经到过上限（只用于提示 / 统计）
  // 当天总量：baseUsed = 这次加载前已经滚过的屏数；loadMaxDepth = 本页滚到的最深处。
  let baseUsed = usedToday;
  let baseLoads = usedLoads;
  let loadMaxDepth = 0;
  let lastSaved = usedToday;
  let loadCounted = false;
  let blocked = false;
  // 到点后锁定的像素位置（文档 / 各自滚动容器），只算一次。
  let lockedPx = new WeakMap();
  let docLockedPx = null;

  // 本次加载允许滚到第几屏 = min(每次上限, 当天剩余)。每天总量 0 = 不限。
  const allowedVh = () => {
    const daily = Number(cfg.sfDailyScreens) || 0;
    if (!daily) return cfg.sfScreens;
    const left = Math.max(0, daily - baseUsed);
    return Math.min(cfg.sfScreens, left);
  };

  // 从事件目标往上找真正在滚的容器；找不到就是文档滚动。
  // 结果按元素缓存：wheel 每秒几十个事件，别每次都 getComputedStyle。
  const scrollerCache = new WeakMap();
  const scrollerOf = (node) => {
    if (node && node.nodeType === 1 && scrollerCache.has(node)) return scrollerCache.get(node);
    let el = node && node.nodeType === 1 ? node : null;
    let found = null;
    while (el && el !== document.documentElement && el !== document.body) {
      const style = getComputedStyle(el);
      if ((style.overflowY === "auto" || style.overflowY === "scroll") &&
          el.scrollHeight > el.clientHeight + 2) {
        found = el;
        break;
      }
      el = el.parentElement;
    }
    if (node && node.nodeType === 1) scrollerCache.set(node, found);
    return found;
  };

  const scrollPx = (el) =>
    el ? Number(el.scrollTop) || 0
       : Number(window.scrollY) || Number((document.scrollingElement || document.documentElement).scrollTop) || 0;

  const distOf = (el) => scrollPx(el) / (el ? (el.clientHeight || 1) : (window.innerHeight || 1));

  const pxPerScreen = (el) => el ? (el.clientHeight || 1) : (window.innerHeight || 1);

  // 直接改 scrollTop（不用 window.scrollTo）：CSS scroll-behavior:smooth 会把 scrollTo 变成动画，看着像回弹。
  const setTo = (el, top) => {
    try {
      const px = Math.max(0, Math.round(top));
      if (el) el.scrollTop = px;
      else (document.scrollingElement || document.documentElement).scrollTop = px;
    } catch (_) {}
  };

  const getLocked = (el) => el ? (lockedPx.has(el) ? lockedPx.get(el) : null) : docLockedPx;
  const setLocked = (el, px) => {
    if (el) lockedPx.set(el, px);
    else docLockedPx = px;
  };

  const fmtScreens = (n) => {
    const r = Math.round(Number(n) * 10) / 10;
    return String(r);
  };

  const renderHint = () => {
    if (!hintEl) return;
    const daily = Number(cfg.sfDailyScreens) || 0;
    const used = Math.min(daily > 0 ? daily : Infinity, baseUsed + loadMaxDepth);
    hintEl.textContent = daily > 0 && used >= daily - 0.001
      ? "今天这个站已滚够 " + daily + " 屏 · 明天 00:00 重置"
      : daily > 0
        ? "已到本页上限（今日 " + fmtScreens(used) + " / " + daily + " 屏）· 往上可以继续看"
        : "已到本页 " + allowedVh() + " 屏上限 · 往上可以继续看";
  };

  const showHint = () => {
    if (hintEl || !document.body) return;
    hintEl = document.createElement("div");
    hintEl.id = HINT_ID;
    hintEl.style.cssText =
      "position:fixed;left:50%;bottom:18px;transform:translateX(-50%);z-index:2147483647;" +
      "max-width:min(90vw,420px);padding:8px 14px;border-radius:999px;pointer-events:none;" +
      "background:rgba(20,20,24,.92);border:1px solid rgba(255,255,255,.14);color:#e7e7ea;" +
      "font:600 12px/1.5 system-ui,-apple-system,sans-serif;text-align:center;box-shadow:0 6px 24px rgba(0,0,0,.35);";
    renderHint();
    try {
      document.body.appendChild(hintEl);
    } catch (_) {
      hintEl = null;
    }
  };

  const hideHint = () => {
    if (!hintEl) return;
    try {
      hintEl.remove();
    } catch (_) {}
    hintEl = null;
  };

  // ── 当天总量 / 次数用完：强制拦截（拦截页；失败时盖全屏）──
  const BLOCK_ID = "ff-content-blocked";
  let blockOverlay = null;
  let blockTimer = null;

  const blockMessage = (reason) => {
    const dS = Number(cfg.sfDailyScreens) || 0;
    const dL = Number(cfg.sfDailyLoads) || 0;
    if (reason === "loads" && dL > 0) {
      return "今天这个站已经打开 " + dL + " 次 · 明天 00:00 重置";
    }
    return "今天这个站已经滚够 " + (dS || baseUsed) + " 屏 · 明天 00:00 重置";
  };

  const showBlockOverlay = (reason) => {
    if (blockOverlay || !document.body) return;
    blockOverlay = document.createElement("div");
    blockOverlay.id = BLOCK_ID;
    blockOverlay.style.cssText =
      "position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;" +
      "background:rgba(8,8,12,.985);color:#f3f3f5;font:700 20px/1.6 system-ui,-apple-system,sans-serif;" +
      "text-align:center;padding:32px;pointer-events:all;";
    blockOverlay.textContent = blockMessage(reason);
    try {
      document.documentElement.style.overflow = "hidden";
      document.body.appendChild(blockOverlay);
      blockOverlay.addEventListener("wheel", (e) => e.preventDefault(), { passive: false });
      blockOverlay.addEventListener("touchmove", (e) => e.preventDefault(), { passive: false });
    } catch (_) {
      blockOverlay = null;
    }
  };

  const removeBlockOverlay = () => {
    if (!blockOverlay) return;
    try {
      blockOverlay.remove();
    } catch (_) {}
    blockOverlay = null;
    try {
      document.documentElement.style.removeProperty("overflow");
    } catch (_) {}
  };

  const blockNow = (reason) => {
    if (blocked) return;
    blocked = true;
    stopScroll();
    hideHint();
    // 先请 SW 用 tabs.update 跳拦截页；SW 不可用 / 失败时退化成页面内全屏拦截层。
    try {
      chrome.runtime.sendMessage({ type: "CONTENT_LIMIT_BLOCK", host: rawHost, reason: reason }, (resp) => {
        if (chrome.runtime.lastError || !resp || !resp.ok) showBlockOverlay(reason);
      });
      if (blockTimer) clearTimeout(blockTimer);
      blockTimer = setTimeout(() => {
        blockTimer = null;
        if (!document.hidden) showBlockOverlay(reason);
      }, 1200);
    } catch (_) {
      showBlockOverlay(reason);
    }
  };

  // 返回 "" = 还能放行；否则返回触发原因。
  const hardLimitReason = () => {
    if (!cfg.sfEnabled) return "";
    const dS = Number(cfg.sfDailyScreens) || 0;
    const dL = Number(cfg.sfDailyLoads) || 0;
    if (dS > 0 && baseUsed >= dS) return "screens";
    if (dL > 0 && baseLoads >= dL) return "loads";
    return "";
  };

  const countThisLoad = () => {
    if (loadCounted || !cfg.sfEnabled) return;
    loadCounted = true;
    baseLoads += 1;
    usedLoads = baseLoads;
    writeUsage(baseUsed, baseLoads);
  };

  // 当天累计进度：baseUsed + 本页最深处，按整屏节流写 storage。
  const persistProgress = (force) => {
    // 屏数按整数记账：本页滚进第 N 屏就算 N（ceil），screens=1 时每次加载固定 +1。
    const total = Math.min(
      cfg.sfDailyScreens > 0 ? cfg.sfDailyScreens : 10000,
      baseUsed + Math.ceil(loadMaxDepth)
    );
    if (!force && total < lastSaved + 1) return;
    if (total <= lastSaved) return;
    lastSaved = total;
    usedToday = Math.max(usedToday, total);
    writeUsage(total, baseLoads);
  };

  const markReached = () => {
    if (marked) return;
    marked = true;
    persistProgress(true);
    showHint();
  };

  const trackDepth = (d) => {
    const capped = Math.min(Math.max(0, d), allowedVh());
    if (capped <= loadMaxDepth) return;
    loadMaxDepth = capped;
    persistProgress(false);
    renderHint();
  };

  // 页面隐藏 / 卸载时把「这次加载滚到的最深处」落盘。
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") persistProgress(true);
  });
  window.addEventListener("pagehide", () => persistProgress(true));

  const scrollTargetOf = (ev) => {
    const t = ev && ev.target;
    if (!t || t.nodeType !== 1 || t === document.documentElement || t === document.body) return null;
    return scrollerOf(t);
  };

  // 锁到「当前允许的像素位置」：只在这里算一次并记下，后面都用这个 px 比较。
  const lockAt = (el) => {
    const allow = allowedVh();
    const px = Math.max(0, Math.floor(allow * pxPerScreen(el)));
    setLocked(el, px);
    if (scrollPx(el) > px) setTo(el, px);
    markReached();
  };

  // 滚动是安全网（滚轮已提前拦；主要防拖滚动条 / 惯性冲过头）。
  const onScroll = (ev) => {
    if (!cfg.sfEnabled) return;
    const now = Date.now();
    if (now - lastCheck < 60) return;
    lastCheck = now;
    const el = scrollTargetOf(ev);
    const locked = getLocked(el);
    if (locked != null) {
      // 已锁定：只在明显越界时拉回，阈值 2px，避免和页面布局变化来回打架。
      if (scrollPx(el) > locked + 2) setTo(el, locked);
      return;
    }
    const d = distOf(el);
    trackDepth(d);
    if (d > allowedVh() + 0.01) lockAt(el);
  };

  // 到上限后拦「向下」的输入：滚轮 / 触摸 / 翻页键。往上看始终放行。
  const onWheel = (ev) => {
    if (!cfg.sfEnabled) return;
    const dy = Number(ev.deltaY) || 0;
    if (dy <= 0) return;
    const el = scrollTargetOf(ev);
    const allow = allowedVh();
    const per = pxPerScreen(el);
    let px = dy;
    if (ev.deltaMode === 1) px = dy * 16;
    else if (ev.deltaMode === 2) px = dy * per;
    const locked = getLocked(el);
    const curPx = scrollPx(el);
    const limitPx = locked != null ? locked : Math.floor(allow * per);
    if (curPx >= limitPx - 2 || curPx + px > limitPx) {
      try {
        ev.preventDefault();
      } catch (_) {}
      if (locked == null) lockAt(el);
      else if (curPx > locked + 2) setTo(el, locked);
      markReached();
    }
  };

  // 视口高度变了（地址栏 / 缩放）：解锁重算，避免按旧像素反复夹。
  let resizeTimer = null;
  const onResize = () => {
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      resizeTimer = null;
      lockedPx = new WeakMap();
      docLockedPx = null;
      if (distOf(null) > allowedVh() + 0.01) lockAt(null);
    }, 200);
  };

  const onTouchStart = (ev) => {
    touchStartY = (ev.touches && ev.touches[0] && ev.touches[0].clientY) || 0;
  };

  const onTouchMove = (ev) => {
    if (!cfg.sfEnabled) return;
    const y = (ev.touches && ev.touches[0] && ev.touches[0].clientY) || 0;
    if (y >= touchStartY) return; // 手指往下拉 = 往上滚，放行
    const el = scrollTargetOf(ev);
    const locked = getLocked(el);
    const limitPx = locked != null ? locked : Math.floor(allowedVh() * pxPerScreen(el));
    if (scrollPx(el) >= limitPx - 2) {
      try {
        ev.preventDefault();
      } catch (_) {}
      if (locked == null) lockAt(el);
      markReached();
    }
  };

  const onKeyDown = (ev) => {
    if (!cfg.sfEnabled) return;
    const t = ev.target;
    const tag = t && t.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (t && t.isContentEditable)) return;
    if (ev.key !== "ArrowDown" && ev.key !== "PageDown" && ev.key !== "End" && ev.key !== " ") return;
    const el = scrollTargetOf(ev);
    const locked = getLocked(el);
    const limitPx = locked != null ? locked : Math.floor(allowedVh() * pxPerScreen(el));
    if (scrollPx(el) >= limitPx - 2) {
      try {
        ev.preventDefault();
      } catch (_) {}
      if (locked == null) lockAt(el);
      markReached();
    }
  };

  const startScroll = () => {
    if (scrollAttached) return;
    window.addEventListener("scroll", onScroll, { capture: true, passive: true });
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    window.addEventListener("wheel", onWheel, { capture: true, passive: false });
    window.addEventListener("touchstart", onTouchStart, { capture: true, passive: true });
    window.addEventListener("touchmove", onTouchMove, { capture: true, passive: false });
    window.addEventListener("keydown", onKeyDown, { capture: true });
    window.addEventListener("resize", onResize, { passive: true });
    // 到上限时别把滚动链甩给父级 / 浏览器橡皮筋
    try {
      document.documentElement.style.setProperty("overscroll-behavior", "contain");
    } catch (_) {}
    scrollAttached = true;
    // 今天总量已经用完：重载 / 重开推荐流只能在顶部（这是封顶的目的，不是 bug）。
    if (allowedVh() <= 0) {
      marked = true;
      showHint();
    }
  };

  const stopScroll = () => {
    if (!scrollAttached) return;
    window.removeEventListener("scroll", onScroll, true);
    document.removeEventListener("scroll", onScroll, true);
    window.removeEventListener("wheel", onWheel, true);
    window.removeEventListener("touchstart", onTouchStart, true);
    window.removeEventListener("touchmove", onTouchMove, true);
    window.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("resize", onResize);
    try {
      document.documentElement.style.removeProperty("overscroll-behavior");
    } catch (_) {}
    scrollAttached = false;
    marked = false;
    lockedPx = new WeakMap();
    docLockedPx = null;
    hideHint();
  };

  // ─────────────────────── 3) 计划应用 + 规则即时生效 ───────────────────────
  const normalizePlan = (plan) => {
    const active = !!(plan && plan.active);
    const keywords = active && Array.isArray(plan.keywords)
      ? plan.keywords.map((k) => String(k || "").trim().toLowerCase()).filter((k) => k.length >= 2)
      : [];
    const sf = (active && plan.scrollFriction) || {};
    // content script 在 MV3 不能 importScripts，这里只做本地 clamp 兜底；
    // 默认值 / 归一化口径以 SW 下发的 CONTENT_PLAN 为准（rule-model 单一来源）。
    return {
      hideCards: active && plan.hideCards === true && keywords.length > 0,
      keywords,
      sfEnabled: active && sf.enabled === true,
      sfScreens: Math.max(1, Math.min(50, Number(sf.screens) || 3)),
      sfDailyScreens: Math.max(0, Math.min(10000, Number(sf.dailyScreens) || 0)),
      sfDailyLoads: Math.max(0, Math.min(10000, Number(sf.dailyLoads) || 0)),
    };
  };

  const applyPlan = (plan) => {
    const next = normalizePlan(plan);
    const kwChanged = cfg.hideCards !== next.hideCards || cfg.keywords.join(",") !== next.keywords.join(",");
    const sfChanged = cfg.sfEnabled !== next.sfEnabled || cfg.sfScreens !== next.sfScreens ||
      cfg.sfDailyScreens !== next.sfDailyScreens;
    cfg = next;
    if (kwChanged) {
      stopKeywords();
      if (cfg.hideCards) startKeywords();
    }
    if (sfChanged) {
      stopScroll();
      if (cfg.sfEnabled) startScroll();
    }
  };

  let retryCount = 0;
  const refresh = async () => {
    const plan = await fetchPlan();
    if (plan == null) {
      try { console.debug("[FF][content] plan fetch failed", host, retryCount); } catch (_) {}
    }
    if (plan == null && retryCount < 5) {
      // SW 可能刚被唤醒 / 正在重启：短退避重试，别让页面等满 60s 才有内容屏蔽。
      retryCount++;
      setTimeout(refresh, 800 * retryCount);
      return;
    }
    retryCount = 0;
    applyPlan(plan);
    try {
      console.debug("[FF][content] plan", host, plan);
    } catch (_) {}
    if (!cfg.sfEnabled) {
      removeBlockOverlay();
      blocked = false;
      return;
    }
    const reason = hardLimitReason();
    if (reason) {
      blockNow(reason);
      return;
    }
    countThisLoad();
  };

  await refresh();

  let refetchTimer = null;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (!changes.blockRules && !changes.allowList && !changes.neverTrackDomains) return;
    if (refetchTimer) return;
    refetchTimer = setTimeout(() => {
      refetchTimer = null;
      refresh();
    }, 400);
  });

  // 兜底：SW 被回收 / 规则在别处改动过（storage 事件丢了）时，每分钟重新问一次。
  setInterval(() => {
    refresh();
  }, 60000);
})();
