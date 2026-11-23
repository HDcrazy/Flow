// Flow — 规则引擎宿主运行时（Service Worker 侧）
// 契约：docs/rule-engine-host-protocol.md。依赖 rule-model/time/unlock/compose/host。
// 负责：真实导航判定、拦截请求、提前解锁、突破限制、日志、保护守卫、当前生效。
(function (root) {
  "use strict";

  var P = root.ENGINE_PROTOCOL;
  var LOCAL_RULES = "blockRules";
  var K_GRANTS = "engineGrants";
  var K_USAGE = "engineUnlockUsage";
  var K_LOG = "engineLog";
  var K_AUTH = "engineAuth";
  var K_REQ = "engineRequests";
  var K_BYPASS = "engineBypass";
  var K_STATES = "engineRuleStates";
  var K_OVERRIDES = "engineOverrides";
  // 阶段 2 运行态（local，按本地日重置）：
  //   engineLimitUsage  { [ruleId]: { date, secs, notifiedDate? } }  限时锁当日累计秒
  //   engineGateOpens   { ["ruleId|站点家族"]: { date, count } }     闸门当日打开次数
  //   engineTimedLocks  { [ruleId]: { until, startedAt } }           立即锁定到期时刻
  //   engineGatePasses  { ["ruleId|站点家族"]: { date, at } }         闸门 once 模式当天已拦过
  //   engineGateSessions（session）{ [ruleId]: { family, date, at } } 闸门 stay 模式当前停留站点
  var K_LIMIT = "engineLimitUsage";
  var K_GATE = "engineGateOpens";
  var K_TIMED = "engineTimedLocks";
  var K_GATE_PASS = "engineGatePasses";
  var K_GATE_SESS = "engineGateSessions";
  var MAX_LOG = 500;
  var MAX_REQ = 30;
  var MAX_OVERRIDES = 1000;
  var AUTH_TTL = 2 * 60 * 1000;
  var BYPASS_TTL = 60 * 1000;
  var OVERRIDE_BYPASS_TTL = 30 * 60 * 1000;

  var _detector = root.createAnomalyDetector ? root.createAnomalyDetector() : null;
  var _navigating = Object.create(null);
  var _installed = false;
  var K_CLOCK = "engineClock";
  var CLOCK_ROLLBACK_MS = 2 * 60 * 1000;
  var CLOCK_HOLD_MS = 10 * 60 * 1000;
  var _persist = { lastWall: 0, lastWrite: 0 };
  var _persistAnomaly = null;
  var _clockSeedPromise = null;
  var _clockSeeded = false;

  // 规则运行态缓存（limit / gate / timed）：loadContext 每次从 local 刷新；
  // clock().runtime(key) 同步读它 —— 时间层 / 合成是纯函数，运行态只能靠注入时钟拿到。
  var _runtime = { limits: {}, gates: {}, timed: {}, gatePasses: {}, gateSessions: {} };
  // 运行态写入串行化：心跳累计和闸门计数都是「读-改-写」，并发会互相覆盖。
  var _rtChain = Promise.resolve();

  function isObj(v) {
    return !!v && typeof v === "object" && !Array.isArray(v);
  }

  function now() { return Date.now(); }
  function tz() {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch (_) { return "UTC"; }
  }
  function todayKey() {
    return root.localDateKey(now(), tz());
  }

  // ── 运行态：clock().runtime(key) ─────────────────────────────────────
  // 跨日按「今天还没有」处理（返回 null），由时间层/合成层回落到 0 秒 / 第 1 次打开。
  function refreshRuntime(loc) {
    loc = loc || {};
    var prev = _runtime || {};
    // 有的调用方（RULES_LIST）只读 partial：缺的键保留上一次的值，别把闸门会话清空。
    _runtime = {
      limits: isObj(loc[K_LIMIT]) ? loc[K_LIMIT] : (prev.limits || {}),
      gates: isObj(loc[K_GATE]) ? loc[K_GATE] : (prev.gates || {}),
      timed: isObj(loc[K_TIMED]) ? loc[K_TIMED] : (prev.timed || {}),
      gatePasses: isObj(loc[K_GATE_PASS]) ? loc[K_GATE_PASS] : (prev.gatePasses || {}),
      gateSessions: isObj(loc[K_GATE_SESS]) ? loc[K_GATE_SESS] : (prev.gateSessions || {}),
    };
    return _runtime;
  }

  function runtimeFor(key) {
    var s = String(key == null ? "" : key);
    var cut = s.indexOf("_");
    if (cut <= 0) return null;
    var kind = s.slice(0, cut);
    var id = s.slice(cut + 1);
    if (!id) return null;
    var today = todayKey();
    if (kind === "limit") {
      var l = _runtime.limits[id];
      if (!isObj(l) || l.date !== today) return null;
      return { date: today, secs: Math.max(0, Number(l.secs) || 0) };
    }
    if (kind === "gate") {
      var g = _runtime.gates[id];
      if (!isObj(g) || g.date !== today) return null;
      var count = Math.max(0, Math.floor(Number(g.count) || 0));
      // count=0 = 今天还没打开过：交回 null，让合成层按第 1 次（opens=1）算等待秒数。
      return count > 0 ? { date: today, count: count } : null;
    }
    // 闸门 once：今天这个站点已经拦过一次 → 合成层直接放行。
    if (kind === "gatepass") {
      var p = _runtime.gatePasses[id];
      if (!isObj(p) || p.date !== today) return null;
      return { date: today, at: Number(p.at) || 0 };
    }
    // 闸门 stay：当前还待在哪个站点家族（切走时 SW 会删掉这条）。
    if (kind === "gatesess") {
      var sess = _runtime.gateSessions[id];
      if (!isObj(sess) || sess.date !== today) return null;
      return { family: String(sess.family || ""), at: Number(sess.at) || 0 };
    }
    if (kind === "timed") {
      var t = _runtime.timed[id];
      var until = t ? Number(t.until) : NaN;
      if (!isFinite(until) || until <= 0) return null;
      return { until: until, startedAt: Number(t.startedAt) || 0 };
    }
    return null;
  }

  function enqueueRuntimeWrite(run) {
    _rtChain = _rtChain.then(run, run);
    return _rtChain;
  }

  // MV3 SW 会被回收，只靠内存 detector 的话「改完时间再重开浏览器」完全检测不到。
  // 把上次看到的墙钟落盘，启动后第一次 tick 和它比较：明显回拨 = fail-closed。
  function ensureClockSeed() {
    if (_clockSeedPromise) return _clockSeedPromise;
    _clockSeedPromise = localGet([K_CLOCK]).then(function (r) {
      var v = r && r[K_CLOCK];
      if (v && isFinite(Number(v.lastWall))) _persist.lastWall = Number(v.lastWall);
      _clockSeeded = true;
      return null;
    }, function () { _clockSeeded = true; return null; });
    return _clockSeedPromise;
  }
  function reloadClockSeed() {
    _clockSeedPromise = null;
    _clockSeeded = false;
    _persist.lastWall = 0;
    _persist.lastWrite = 0;
    _persistAnomaly = null;
  }
  function persistClockTick() {
    // 落盘基线还没读回来时不能写：否则启动后第一条非导航消息会先把错误的新时间写进去，
    // 覆盖掉「上次看到的正确时间」，回拨检测就失效了。
    if (!_clockSeeded) return;
    var n = now();
    if (_persist.lastWall && n < _persist.lastWall - CLOCK_ROLLBACK_MS) {
      _persistAnomaly = {
        code: "clock_backwards",
        expectedAt: _persist.lastWall,
        actualAt: n,
        detectedAt: n,
        until: n + CLOCK_HOLD_MS,
      };
    }
    if (_persistAnomaly && n > _persistAnomaly.until) _persistAnomaly = null;
    _persist.lastWall = n;
    if (!_persist.lastWrite || n - _persist.lastWrite > 30000) {
      _persist.lastWrite = n;
      var w = {}; w[K_CLOCK] = { lastWall: n }; localSet(w);
    }
  }
  function clock() {
    persistClockTick();
    if (_detector) {
      _detector.tick(now(), (typeof performance !== "undefined" && performance.now) ? performance.now() : 0);
      return root.createClock({
        now: now,
        timezone: tz,
        anomaly: function () { return _persistAnomaly || _detector.get(now()); },
        runtime: runtimeFor,
      });
    }
    return root.createClock({
      now: now,
      timezone: tz,
      anomaly: function () { return _persistAnomaly; },
      runtime: runtimeFor,
    });
  }

  function localGet(keys) {
    return new Promise(function (resolve) {
      try {
        chrome.storage.local.get(keys, function (r) { resolve(r || {}); });
      } catch (_) { resolve({}); }
    });
  }
  function localSet(obj) {
    return new Promise(function (resolve) {
      try { chrome.storage.local.set(obj, function () { resolve(); }); } catch (_) { resolve(); }
    });
  }
  function syncGet(keys) {
    return new Promise(function (resolve) {
      try { chrome.storage.sync.get(keys, function (r) { resolve(r || {}); }); } catch (_) { resolve({}); }
    });
  }
  var SESSION_PREFIX = "__engine_session_";
  function sessionGet(keys) {
    if (chrome.storage.session) {
      return new Promise(function (resolve) {
        try { chrome.storage.session.get(keys, function (r) { resolve(r || {}); }); } catch (_) { resolve({}); }
      });
    }
    // Firefox 旧版无 storage.session：退回 local 的私有前缀（仍然不参与 DNR/同步）。
    return localGet(keys.map(function (k) { return SESSION_PREFIX + k; })).then(function (raw) {
      var out = {};
      keys.forEach(function (k) { if (raw[SESSION_PREFIX + k] !== undefined) out[k] = raw[SESSION_PREFIX + k]; });
      return out;
    });
  }
  function sessionSet(obj) {
    if (chrome.storage.session) {
      return new Promise(function (resolve) {
        try { chrome.storage.session.set(obj, function () { resolve(); }); } catch (_) { resolve(); }
      });
    }
    var w = {};
    Object.keys(obj).forEach(function (k) { w[SESSION_PREFIX + k] = obj[k]; });
    return localSet(w);
  }
  function sessionRemove(keys) {
    if (chrome.storage.session) {
      return new Promise(function (resolve) {
        try { chrome.storage.session.remove(keys, function () { resolve(); }); } catch (_) { resolve(); }
      });
    }
    var w = {};
    keys.forEach(function (k) { w[SESSION_PREFIX + k] = null; });
    return new Promise(function (resolve) {
      try { chrome.storage.local.remove(keys.map(function (k) { return SESSION_PREFIX + k; }), function () { resolve(); }); } catch (_) { resolve(); }
    });
  }

  async function logEvent(ev) {
    try {
      var r = await localGet([K_LOG]);
      var log = Array.isArray(r[K_LOG]) ? r[K_LOG] : [];
      log.push(Object.assign({ ts: now() }, ev));
      if (log.length > MAX_LOG) log = log.slice(-MAX_LOG);
      var w = {}; w[K_LOG] = log; await localSet(w);
    } catch (_) { }
  }

  async function loadContext() {
    await ensureClockSeed();
    var loc = await localGet([LOCAL_RULES, K_GRANTS, K_USAGE, "allowList", K_LIMIT, K_GATE, K_TIMED, K_GATE_PASS]);
    // 闸门 stay 会话放 session：浏览器重启 = 重新计时，不把昨天的「还待在里面」带过来。
    var sess = await sessionGet([K_GATE_SESS]);
    loc[K_GATE_SESS] = sess[K_GATE_SESS];
    // 运行态缓存跟着这次读取一起刷新：clock().runtime 随后拿到的就是最新运行态。
    refreshRuntime(loc);
    var rules = root.engineRuleList(loc[LOCAL_RULES] || []);
    var grants = (loc[K_GRANTS] || []).filter(function (g) { return g && Number(g.until) > now(); });
    if (grants.length !== (loc[K_GRANTS] || []).length) {
      var w = {}; w[K_GRANTS] = grants; await localSet(w);
    }
    var sync = await syncGet(["settings"]);
    var settings = sync.settings || {};
    return {
      rules: rules,
      grants: grants,
      usage: loc[K_USAGE] || {},
      allowList: Array.isArray(loc.allowList) ? loc.allowList : [],
      freeTimeHours: Array.isArray(settings.freeTimeHours) ? settings.freeTimeHours : [],
      settings: {},
    };
  }

  // 全局自由时间：和旧 DNR 路径一样，命中就整段放行（不是规则时间层）。
  function freeTimeActive(list) {
    if (!Array.isArray(list) || !list.length) return false;
    try {
      if (typeof isTimeWindowActive === "function") {
        return list.some(function (t) {
          return t && isTimeWindowActive(t.start, t.end, t.days);
        });
      }
    } catch (_) {}
    // 测试 / 无 SW helper 时的本地兜底。
    var d = new Date();
    var mins = d.getHours() * 60 + d.getMinutes();
    var dow = d.getDay(); // 0=周日
    function parse(v) {
      var m = /^(\d{1,2}):(\d{2})$/.exec(String(v || ""));
      if (!m) return -1;
      return Number(m[1]) * 60 + Number(m[2]);
    }
    return list.some(function (t) {
      if (!t) return false;
      var days = Array.isArray(t.days) ? t.days : [0, 1, 2, 3, 4, 5, 6];
      var s = parse(t.start), e = parse(t.end);
      if (s < 0 || e < 0) return false;
      if (s === e) return days.indexOf(dow) >= 0;
      if (s < e) return days.indexOf(dow) >= 0 && mins >= s && mins < e;
      // 跨天：今天开始或昨天开始（与 SW 旧判定一致）
      if (mins >= s) return days.indexOf(dow) >= 0;
      return mins < e && days.indexOf((dow + 6) % 7) >= 0;
    });
  }

  // 全局硬豁免：自由时间 + SSO 登录域名。这两类始终放行（任何规则都不拦登录页）。
  function hardGlobalExempt(target, ctx) {
    if (!target) return false;
    if (freeTimeActive(ctx.freeTimeHours)) return true;
    if (target.kind !== "domain") return false;
    var host = String(target.host || target.value || "").toLowerCase().trim();
    if (!host) return false;
    try {
      var sso = (typeof SSO_EXCLUSIONS !== "undefined") ? SSO_EXCLUSIONS : globalThis.SSO_EXCLUSIONS;
      if (Array.isArray(sso)) {
        for (var i = 0; i < sso.length; i++) {
          var ex = String(sso[i] || "").toLowerCase();
          if (!ex) continue;
          if (ex === host) return true;
          if (typeof root.domainMatches === "function" && root.domainMatches(ex, host)) return true;
        }
      }
    } catch (_) {}
    return false;
  }

  // 旧全局 allowList：对所有 BLOCK 生效（阶段 1 起不再有「强制锁定」例外）。
  // 时间异常仍然照拦：那是 fail-closed，不归 allowList 管。
  function allowListExempt(target, ctx) {
    if (!target || target.kind !== "domain") return false;
    var host = String(target.host || target.value || "").toLowerCase().trim();
    if (!host || !ctx.allowList || !ctx.allowList.length) return false;
    try {
      return !!(typeof root.findMatchingPattern === "function" &&
        root.findMatchingPattern(host, ctx.allowList));
    } catch (_) {
      return false;
    }
  }

  function makeTarget(target) {
    if (!target) return null;
    return {
      kind: target.kind || "domain",
      value: target.value || target.host || "",
      host: target.host || (target.kind === "domain" ? target.value : ""),
      url: target.url || "",
      file: target.file || "",
    };
  }

  function evaluateTarget(target, ctx, requestId) {
    return root.evaluateOpenRequest({
      target: makeTarget(target),
      rules: ctx.rules,
      clock: clock(),
      grants: ctx.grants,
      unlockUsage: ctx.usage,
      settings: ctx.settings,
      requestId: requestId,
    });
  }

  async function saveRequest(view, tabId) {
    var r = await sessionGet([K_REQ]);
    var map = r[K_REQ] || {};
    map[view.requestId] = { view: view, tabId: tabId || null, savedAt: now() };
    var ids = Object.keys(map).sort(function (a, b) { return (map[a].savedAt || 0) - (map[b].savedAt || 0); });
    while (ids.length > MAX_REQ) { delete map[ids.shift()]; }
    var w = {}; w[K_REQ] = map; await sessionSet(w);
  }

  function viewFromDecision(decision, targetUrl, mode, extra) {
    var v = root.engineDecisionView(decision, { targetUrl: targetUrl, mode: mode });
    if (extra) Object.assign(v, extra);
    return v;
  }

  // 请求日志里的 overrideMode：优先用页面模型；没有就从命中明细取最严的一档。
  var _OVERRIDE_RANK = { open: 0, reason: 1, locked: 2 };
  function pageOverrideMode(d) {
    if (!d) return "open";
    if (d.blockPage && d.blockPage.overrideMode) return d.blockPage.overrideMode;
    if (d.decision === "TIME_ANOMALY") return "locked";
    var mode = "open";
    (d.blocking || []).forEach(function (detail) {
      var m = detail && detail.override && detail.override.mode;
      if (_OVERRIDE_RANK[m] != null && _OVERRIDE_RANK[m] > _OVERRIDE_RANK[mode]) mode = m;
    });
    return mode;
  }

  async function evaluateRecord(rec) {
    var view = rec.view;
    var ctx = await loadContext();
    var d = evaluateTarget(view.target, ctx, view.requestId);
    var hasSteps = d.actions && d.actions.steps && d.actions.steps.length;
    var mode = view.overrideApplied
      ? (hasSteps ? "actions" : "open")
      : (d.decision === "ALLOW" ? (hasSteps ? "actions" : "open") : "block");
    var next = viewFromDecision(d, rec.view.targetUrl, mode, {
      overrideApplied: view.overrideApplied === true,
      overrideReason: view.overrideReason || "",
      unlockSuccess: view.unlockSuccess,
    });
    // 闸门倒计时的 endsAt 必须锚定在「这次打开」的那一刻：轮询 / 刷新都会重新判定，
    // 若让 endsAt 跟着 now 走，倒计时永远到不了终点。规则集变了才换新的。
    if (view.gate && next.gate && Number(view.gate.endsAt) > 0) {
      var sameRules = JSON.stringify(view.gate.ruleIds || []) === JSON.stringify(next.gate.ruleIds || []);
      if (sameRules) {
        next.gate = Object.assign({}, next.gate, { endsAt: Number(view.gate.endsAt) });
      }
    }
    rec.view = next;
    rec.savedAt = now();
    var r = await sessionGet([K_REQ]);
    var map = r[K_REQ] || {};
    map[next.requestId] = rec;
    var w = {}; w[K_REQ] = map; await sessionSet(w);
    return rec;
  }

  async function getRecord(id) {
    var r = await sessionGet([K_REQ]);
    var rec = (r[K_REQ] || {})[id];
    if (!rec) return null;
    return await evaluateRecord(rec);
  }

  async function redirectToEngine(tabId, view) {
    _navigating[tabId] = now() + 2000;
    var url = chrome.runtime.getURL("blocked/index.html?r=engine&req=" + encodeURIComponent(view.requestId));
    try { await chrome.tabs.update(tabId, { url: url }); } catch (_) { }
  }

  async function bypassFor(tabId, url, consume) {
    var r = await localGet([K_BYPASS]);
    var list = Array.isArray(r[K_BYPASS]) ? r[K_BYPASS] : [];
    var hit = null;
    var keep = [];
    var t = root.engineTargetForUrl(url);
    var host = t && t.host ? t.host : "";
    for (var i = 0; i < list.length; i++) {
      var b = list[i];
      if (!b || Number(b.until) <= now()) continue;
      var same = String(b.tabId) === String(tabId) &&
        (String(b.url) === String(url) || (host && b.host && String(b.host) === host));
      if (same) {
        hit = b;
        if (consume === false) keep.push(b);
        continue;
      }
      keep.push(b);
    }
    if (keep.length !== list.length) {
      var w = {}; w[K_BYPASS] = keep; await localSet(w);
    }
    return !!hit;
  }

  async function addBypass(tabId, url, ttl) {
    var r = await localGet([K_BYPASS]);
    var list = (Array.isArray(r[K_BYPASS]) ? r[K_BYPASS] : []).filter(function (b) { return b && Number(b.until) > now(); });
    var t = root.engineTargetForUrl(url);
    list.push({ tabId: tabId, url: url, host: t && t.host ? t.host : "", until: now() + (ttl || BYPASS_TTL) });
    var w = {}; w[K_BYPASS] = list; await localSet(w);
  }

  // 规则一变，之前「跳过 / 打开」留下的放行通道立即作废，否则新加严的规则会被旧 bypass 挡住。
  async function clearBypass() {
    var w = {}; w[K_BYPASS] = []; await localSet(w);
  }

  // ── 限时锁：前台使用累计（lockType=LIMIT）─────────────────────────────
  // 由 SW 的 TRACKING_HEARTBEAT 在结算成功后调用（fire-and-forget）：
  // domain = 结算的域名，secs = 本次增量秒。只累加「规则确实管这个域名」的 LIMIT 规则。
  async function noteUsage(domain, secs) {
    var value = String(domain || "").toLowerCase().trim();
    var add = Math.floor(Number(secs) || 0);
    if (!value || add <= 0) return { ok: false, error: "invalid" };
    var target = { kind: "domain", value: value };
    return enqueueRuntimeWrite(function () { return accumulateLimitUsage(target, add); });
  }

  async function accumulateLimitUsage(target, add) {
    var loc = await localGet([LOCAL_RULES, K_LIMIT]);
    var today = todayKey();
    var limits = isObj(loc[K_LIMIT]) ? Object.assign({}, loc[K_LIMIT]) : {};
    var updated = [];
    var reached = [];
    (loc[LOCAL_RULES] || []).forEach(function (raw) {
      if (!raw || raw.paused || raw.enabled === false) return;
      if (raw.expiresAt && Number(raw.expiresAt) <= now()) return;
      if (typeof root.isEngineV2Rule === "function" && !root.isEngineV2Rule(raw)) return;
      var rule;
      try { rule = root.normalizeRule(raw); } catch (_) { return; }
      if (!rule || rule.lockType !== "LIMIT") return;
      try {
        if (typeof root.ruleAppliesToTarget === "function" && !root.ruleAppliesToTarget(rule, target)) return;
      } catch (_) { return; }
      var dailyMins = Math.max(0, Number(rule.limit && rule.limit.dailyMins) || 0);
      var e = limits[rule.id];
      if (!isObj(e) || e.date !== today) e = { date: today, secs: 0 };
      e.secs = Math.max(0, Number(e.secs) || 0) + add;
      limits[rule.id] = e;
      updated.push({ ruleId: rule.id, secs: e.secs, limitSecs: dailyMins * 60 });
      // 刚好越过额度：同一天只记一条日志（notifiedDate 防重）。
      if (dailyMins > 0 && e.secs >= dailyMins * 60 && e.notifiedDate !== today) {
        e.notifiedDate = today;
        reached.push({ rule: rule, secs: e.secs });
      }
    });
    if (!updated.length) return { ok: true, updated: [], reached: [] };
    var w = {}; w[K_LIMIT] = limits;
    await localSet(w);
    _runtime.limits = limits;
    for (var i = 0; i < reached.length; i++) {
      await logEvent({
        type: "limit_reached",
        ruleId: reached[i].rule.id,
        ruleName: reached[i].rule.name,
        secs: reached[i].secs,
      });
    }
    if (reached.length) {
      // 额度用完 → 把已经开着的标签页拉到拦截页（时间层此时会判 LIMIT）。
      try { await enforceOpenTabs(); } catch (_) { }
    }
    return {
      ok: true,
      updated: updated,
      reached: reached.map(function (x) { return x.rule.id; }),
    };
  }

  // ── 闸门：按「规则 + 站点」当天打开次数 ─────────────────────────────
  // 只由真实导航触发（enforceOpenTabs 会跳过纯闸门页，避免每分钟刷计数）。
  async function bumpGateOpens(ctx, target, pageGate) {
    var ids = (pageGate && Array.isArray(pageGate.ruleIds)) ? pageGate.ruleIds.map(String) : [];
    var entries = [];
    (ctx.rules || []).forEach(function (rule) {
      if (!rule || rule.lockType !== "GATE" || rule.enabled === false) return;
      var id = String(rule.id);
      if (ids.length && ids.indexOf(id) < 0) return;
      if (!ids.length) {
        // compose 没给 ruleIds 时的兜底：按规则配置自己找所有命中这条目标的 GATE 规则。
        var applies = true;
        try {
          applies = typeof root.ruleAppliesToTarget === "function"
            ? root.ruleAppliesToTarget(rule, target) : true;
        } catch (_) { }
        if (!applies) return;
      }
      var family = "";
      try {
        family = typeof root.ruleSiteFamily === "function" ? root.ruleSiteFamily(rule, target) : "";
      } catch (_) { }
      // 同一规则同一站点只记一次
      var key = family ? id + "|" + family : id;
      for (var i = 0; i < entries.length; i++) if (entries[i].key === key) return;
      entries.push({ id: id, key: key });
    });
    if (!entries.length) return {};
    return enqueueRuntimeWrite(function () { return doBumpGateOpens(entries); });
  }

  async function doBumpGateOpens(entries) {
    var today = todayKey();
    var r = await localGet([K_GATE]);
    var map = isObj(r[K_GATE]) ? Object.assign({}, r[K_GATE]) : {};
    entries.forEach(function (it) {
      var key = String(it && it.key ? it.key : it && it.id ? it.id : "");
      if (!key) return;
      var e = map[key];
      if (!isObj(e) || e.date !== today) e = { date: today, count: 0 };
      e.count = Math.max(0, Math.floor(Number(e.count) || 0)) + 1;
      map[key] = e;
    });
    var w = {}; w[K_GATE] = map;
    await localSet(w);
    _runtime.gates = map;
    return map;
  }

  // ── 闸门免计时：stay 会话 / once 当天标记 ────────────────────────────
  // 倒计时等满、页面真正打开时写。every 模式不写（每次都重新计时）。
  async function markGatePassed(passes) {
    var list = Array.isArray(passes) ? passes : [];
    if (!list.length) return;
    await enqueueRuntimeWrite(async function () {
      var today = todayKey();
      var at = now();
      var wantSession = {}, wantPass = {};
      list.forEach(function (p) {
        if (!p || !p.ruleId) return;
        var key = p.family ? String(p.ruleId) + "|" + String(p.family) : String(p.ruleId);
        if (p.mode === "once") wantPass[key] = { date: today, at: at };
        if (p.mode === "stay") wantSession[String(p.ruleId)] = { family: String(p.family || ""), date: today, at: at };
      });
      if (Object.keys(wantPass).length) {
        var pr = await localGet([K_GATE_PASS]);
        var pm = isObj(pr[K_GATE_PASS]) ? Object.assign({}, pr[K_GATE_PASS]) : {};
        Object.keys(wantPass).forEach(function (k) { pm[k] = wantPass[k]; });
        var pw = {}; pw[K_GATE_PASS] = pm; await localSet(pw);
        _runtime.gatePasses = pm;
      }
      if (Object.keys(wantSession).length) {
        var sr = await sessionGet([K_GATE_SESS]);
        var sm = isObj(sr[K_GATE_SESS]) ? Object.assign({}, sr[K_GATE_SESS]) : {};
        Object.keys(wantSession).forEach(function (k) { sm[k] = wantSession[k]; });
        var sw = {}; sw[K_GATE_SESS] = sm; await sessionSet(sw);
        _runtime.gateSessions = sm;
      }
    });
  }

  // 导航到「别的网站」时清掉 stay 会话：不切出去就一直免计时，切出去回来重新计时。
  async function noteGateLeave(ctx, target) {
    if (!target) return;
    var families = _runtime.gateSessions || {};
    var ids = Object.keys(families);
    if (!ids.length) return;
    await enqueueRuntimeWrite(async function () {
      var sr = await sessionGet([K_GATE_SESS]);
      var map = isObj(sr[K_GATE_SESS]) ? Object.assign({}, sr[K_GATE_SESS]) : {};
      var changed = false;
      Object.keys(map).forEach(function (ruleId) {
        var rule = null;
        (ctx.rules || []).forEach(function (r) { if (!rule && r && String(r.id) === String(ruleId)) rule = r; });
        var fam = "";
        try {
          fam = typeof root.ruleSiteFamily === "function" ? root.ruleSiteFamily(rule, target) : "";
        } catch (_) { }
        if (!fam || String(map[ruleId].family || "") !== fam) {
          delete map[ruleId];
          changed = true;
        }
      });
      if (!changed) return;
      var w = {}; w[K_GATE_SESS] = map; await sessionSet(w);
      _runtime.gateSessions = map;
    });
  }

  // ── 立即锁定（lockType=TIMED）────────────────────────────────────────
  // 规则卡「立即锁定」按钮：从现在起锁 durationMins 分钟，一次性，不要密码。
  async function handleLockNow(t) {
    var id = String(t && t.ruleId != null ? t.ruleId : (t && t.id != null ? t.id : "")).trim();
    if (!id) return { ok: false, error: "notFound" };
    var loc = await localGet([LOCAL_RULES]);
    var raw = null;
    (loc[LOCAL_RULES] || []).forEach(function (r) {
      if (!raw && r && String(r.id) === id) raw = r;
    });
    if (!raw) return { ok: false, error: "notFound" };
    var rule;
    try { rule = root.normalizeRule(raw); } catch (_) { return { ok: false, error: "notTimed" }; }
    if (!rule || rule.lockType !== "TIMED") return { ok: false, error: "notTimed" };
    if (rule.enabled === false) return { ok: false, error: "notTimed" };
    var mins = Math.max(1, Number(rule.timed && rule.timed.durationMins) || 0);
    var startedAt = now();
    var until = startedAt + mins * 60000;
    await enqueueRuntimeWrite(function () { return writeTimedLock(id, until, startedAt); });
    await logEvent({
      type: "manual_lock",
      ruleId: id,
      ruleName: rule.name,
      until: until,
      durationMins: mins,
    });
    try { await enforceOpenTabs(); } catch (_) { }
    return { ok: true, until: until, ruleId: id, ruleName: rule.name, durationMins: mins };
  }

  async function writeTimedLock(id, until, startedAt) {
    var r = await localGet([K_TIMED]);
    var map = isObj(r[K_TIMED]) ? Object.assign({}, r[K_TIMED]) : {};
    map[id] = { until: until, startedAt: startedAt };
    var w = {}; w[K_TIMED] = map;
    await localSet(w);
    _runtime.timed = map;
    return map;
  }

  async function handleNavigation(tabId, url) {
    if (!url || !/^(https?|file):/i.test(url)) return false;
    if (url.indexOf(chrome.runtime.getURL("")) === 0) return false;
    if (_navigating[tabId] && _navigating[tabId] > now()) return false;
    var target = root.engineTargetForUrl(url);
    if (!target) return false;
    var ctx = await loadContext();
    // 闸门 stay：导航到别的网站 = 切出去了，清掉「还待在里面」的会话。
    // 百度内部换页 / 新开百度标签页都还在同一个站点家族里，会话保留。
    await noteGateLeave(ctx, target);
    if (hardGlobalExempt(target, ctx)) return false;
    if (!ctx.rules.length) return false;
    var d = evaluateTarget(target, ctx);
    var hasActions = d.actions && d.actions.steps && d.actions.steps.length;
    if (d.decision === "ALLOW" && !hasActions) {
      if (d.anomaly) await logEvent({ type: "time_anomaly", target: target.value, requestId: d.requestId });
      return false;
    }
    // 旧全局 allowList 对所有 BLOCK 生效；时间异常仍然照拦。
    if (d.decision !== "TIME_ANOMALY" && allowListExempt(target, ctx)) return false;
    // bypass 只给「突破 / 打开后短时」用；时间异常永远不认，
    // 否则改完系统时间突破一次就能白嫖到时间恢复。
    var bypassed = await bypassFor(tabId, url, false);
    if (bypassed && d.decision !== "TIME_ANOMALY") return false;
    // 纯闸门页面（命中 BLOCK 的规则全是 lockType=GATE）：这次真实打开先累计当天次数，
    // 再按新的 opens 重算等待秒数（第 n 次 = seconds + incrementSeconds*(n-1)）。
    var gate = d.blockPage && root.enginePublicGate ? root.enginePublicGate(d.blockPage.gate) : null;
    if (gate) {
      await bumpGateOpens(ctx, target, gate);
      d = evaluateTarget(target, ctx, d.requestId);
    }
    var mode = d.decision === "ALLOW" ? "actions" : "block";
    var view = viewFromDecision(d, url, mode);
    await saveRequest(view, tabId);
    await logEvent({
      type: "request",
      requestId: d.requestId,
      target: target.value,
      targetUrl: url,
      decision: d.decision,
      overrideMode: pageOverrideMode(d),
      blockingRuleIds: (d.blocking || []).map(function (x) { return x.ruleId; }),
      matchedRuleIds: (d.matched || []).map(function (x) { return x.ruleId; }),
      anomaly: d.anomaly || null,
    });
    await redirectToEngine(tabId, view);
    return true;
  }

  async function enforceOpenTabs() {
    try {
      var ctx = await loadContext();
      if (!ctx.rules.length) return;
      await scheduleBoundary(ctx);
      var states = (await localGet([K_STATES]))[K_STATES] || {};
      var nextStates = {};
      var changed = false;
      for (var i = 0; i < ctx.rules.length; i++) {
        var rule = ctx.rules[i];
        var tr = root.evaluateTimeLayer(rule, clock());
        nextStates[rule.id] = tr.state;
        if (states[rule.id] === "BLOCK" && tr.state !== "BLOCK") {
          await logEvent({ type: "natural_unlock", ruleId: rule.id, ruleName: rule.name, from: "BLOCK", to: tr.state, segmentId: tr.segmentId });
          changed = true;
        }
      }
      if (JSON.stringify(states) !== JSON.stringify(nextStates)) {
        var w = {}; w[K_STATES] = nextStates; await localSet(w);
      }
      var tabs = await chrome.tabs.query({});
      for (var j = 0; j < tabs.length; j++) {
        var tab = tabs[j];
        if (!tab || !tab.url || tab.id == null) continue;
        if (!/^(https?|file):/i.test(tab.url)) continue;
        if (tab.url.indexOf(chrome.runtime.getURL("")) === 0) continue;
        var target = root.engineTargetForUrl(tab.url);
        if (!target) continue;
        if (hardGlobalExempt(target, ctx)) continue;
        var bypassed = await bypassFor(tab.id, tab.url, false);
        var d = evaluateTarget(target, ctx);
        // 心跳只处理真正的拦截。ALLOW + 倒计时/原因属于「本次打开」的动作，由导航触发；
        // 若在这里重放，用户每浏览一分钟就会被拉回动作页一次。
        if (d.decision === "ALLOW") continue;
        if (d.decision !== "TIME_ANOMALY" && allowListExempt(target, ctx)) continue;
        // 纯闸门页面只由真实导航触发计数：心跳 / boundary 若也重定向，会把打开次数每分钟 +1，
        // 等待时间越滚越长。混合页面（gate=null，含真锁）仍按普通拦截处理。
        var tabGate = d.blockPage && root.enginePublicGate ? root.enginePublicGate(d.blockPage.gate) : null;
        if (tabGate) continue;
        // 突破 / 打开写下的 bypass 对所有 BLOCK 都认；时间异常照拦。
        if (bypassed && d.decision === "NORMAL_BLOCK") continue;
        var view = viewFromDecision(d, tab.url, "block");
        await saveRequest(view, tab.id);
        await redirectToEngine(tab.id, view);
      }
    } catch (_) { }
  }

  async function scheduleBoundary(ctx) {
    if (!chrome.alarms) return;
    try {
      var earliest = Infinity;
      var rules = (ctx && ctx.rules) || [];
      for (var i = 0; i < rules.length; i++) {
        var tr = root.evaluateTimeLayer(rules[i], clock());
        if (tr && tr.nextChangeAt && Number(tr.nextChangeAt) > now() && Number(tr.nextChangeAt) < earliest) {
          earliest = Number(tr.nextChangeAt);
        }
      }
      if (!isFinite(earliest)) {
        await chrome.alarms.clear("engine_boundary").catch(function () { });
        return;
      }
      await chrome.alarms.create("engine_boundary", { when: Math.max(now() + 1000, earliest + 500) });
    } catch (_) { }
  }

  async function authOk(token, ruleId) {
    if (!token) return false;
    var r = await sessionGet([K_AUTH]);
    var bag = r[K_AUTH] || {};
    var a = bag[String(token)];
    if (!(a && Number(a.until) > now())) return false;
    // token 只对签发时的那条规则有效：不能拿 A 规则的验证结果去改 B。
    if (ruleId != null && String(a.ruleId) !== String(ruleId)) return false;
    return true;
  }

  async function issueAuth(ruleId) {
    var token = root.engineAuthToken();
    var r = await sessionGet([K_AUTH]);
    var bag = r[K_AUTH] || {};
    Object.keys(bag).forEach(function (k) { if (Number(bag[k].until) <= now()) delete bag[k]; });
    bag[token] = { ruleId: String(ruleId), until: now() + AUTH_TTL };
    var w = {}; w[K_AUTH] = bag; await sessionSet(w);
    return token;
  }

  function authTokenFrom(t, e) {
    return t && (t.authToken || t.token) || "";
  }

  function overrideModeOf(rule) {
    return (rule && rule.overrideConfig && rule.overrideConfig.mode) || "open";
  }
  function ruleHasPassword(rule) {
    return !!(rule && rule.unlockConfig && rule.unlockConfig.password && rule.unlockConfig.password.hash);
  }

  // 保护守卫：locked 规则的任何变更（保存 / 删除 / 关闭）都要 ENGINE_RULE_AUTH token。
  // 迁移来的 locked 没有密码 → 无法验密码，放行编辑，别把人锁死。
  async function guardSave(oldRule, newRule) {
    if (!oldRule) return { allowed: true, needsUnlock: false, violations: [], impact: { blockWindowsRemoved: [] } };
    var before = root.normalizeRule(oldRule);
    var res = { allowed: true, needsUnlock: false, violations: [], impact: { blockWindowsRemoved: [] } };
    if (typeof root.guardRuleChange === "function") {
      try {
        var next = newRule ? root.normalizeRule(newRule) : null;
        res = root.guardRuleChange(before, next, clock());
      } catch (_) { }
    }
    if (overrideModeOf(before) === "locked") {
      if (ruleHasPassword(before)) {
        res = Object.assign({}, res, { allowed: false, needsUnlock: true });
      } else {
        // 没有密码就无从验证；放行（UI 给提示），否则迁移来的 locked 规则会永久锁死。
        res = Object.assign({}, res, { allowed: true, needsUnlock: false });
      }
    }
    return res;
  }

  async function handleMessage(t, e) {
    if (!t || !t.type || String(t.type).indexOf("ENGINE_") !== 0) return null;
    var senderTab = e && e.tab ? e.tab : null;
    try {
      switch (t.type) {
        case P.REQUEST_GET:
        case P.REQUEST_STATUS: {
          var rec = await getRecord(String(t.id || ""));
          if (!rec) return { ok: false, error: "notFound" };
          return { ok: true, view: rec.view, targetUrl: rec.view.targetUrl, tabId: rec.tabId };
        }
        case P.UNLOCK:
          return await enqueueUnlock(t, senderTab);
        case P.OVERRIDE:
          return await handleOverride(t, senderTab);
        case P.OVERRIDE_STATS:
          return await handleOverrideStats();
        case P.OPEN:
          return await handleOpen(t, senderTab);
        case P.CANCEL:
          return await handleCancel(t, senderTab);
        case P.ACTIVE:
          return await handleActive();
        case P.LOCK_NOW:
          return await handleLockNow(t);
        case P.RULES_LIST:
          return await handleRulesList();
        case P.RULE_AUTH:
          return await handleRuleAuth(t);
        case P.RULE_SAVE:
          return await handleRuleSave(t);
        case P.RULE_DELETE:
          return await handleRuleDelete(t);
        case P.RULE_TOGGLE:
          return await handleRuleToggle(t);
        case P.LOG_GET:
          return await handleLogGet(t);
        default:
          return { ok: false, error: "unknown" };
      }
    } catch (err) {
      console.warn("[FF] engine message failed", t.type, err);
      return { ok: false, error: "internal" };
    }
  }

  // 解锁要串行：密码校验是异步的，两个并发的「最后一次解锁」会同时读到旧计数，
  // 都通过 dailyLimit 检查后各写一次，等于多给了一次解锁。
  var _unlockChain = Promise.resolve();
  function enqueueUnlock(t, senderTab) {
    var run = function () { return handleUnlock(t, senderTab); };
    _unlockChain = _unlockChain.then(run, run);
    return _unlockChain;
  }

  async function handleUnlock(t, senderTab) {
    var rec = await getRecord(String(t.id || ""));
    if (!rec) return { ok: false, error: "notFound" };
    var view = rec.view;
    var ruleId = String(t.ruleId || "");
    var detail = (view.rules || []).filter(function (r) { return String(r.ruleId) === ruleId; })[0];
    if (!detail) return { ok: false, error: "ruleNotFound" };
    // 系统时间异常时解锁必然无效（grant 会被 fail-closed 再覆盖成 BLOCK），
    // 当场拒绝且不消耗次数 / 不写 usage。
    if (view.decision === "TIME_ANOMALY" || detail.reason === "TIME_ANOMALY" || detail.state === "TIME_ANOMALY") {
      return { ok: false, error: "TIME_ANOMALY" };
    }
    var loc = await localGet([LOCAL_RULES, K_GRANTS, K_USAGE]);
    var raw = (loc[LOCAL_RULES] || []).filter(function (r) { return String(r.id) === ruleId; })[0];
    if (!raw) return { ok: false, error: "ruleNotFound" };
    var rule = root.normalizeRule(raw);
    var usageAll = loc[K_USAGE] || {};
    var u = usageAll[ruleId] || {};
    var date = todayKey();
    // 新的一天次数归零，但冷却仍按上次成功时刻（可跨天）计算。
    if (u.date !== date) u = { date: date, count: 0, lastSuccessAt: u.lastSuccessAt || 0, attempts: 0 };
    u.attempts = (u.attempts || 0) + 1;
    var grantList = (loc[K_GRANTS] || []).filter(function (g) { return g && Number(g.until) > now(); });
    var host = {
      verifyPassword: async function (stored, input) {
        return root.verifyPasswordHash(stored, input);
      },
      requestMockPayment: async function () {
        return { ok: t.mockApproved === true, receiptId: t.mockApproved ? "mock_" + now() : "" };
      },
      verifyAdminToken: async function () { return false; },
    };
    var res = await root.attemptEarlyUnlock(rule, String(t.method || ""), {
      password: t.password || "",
      mockApproved: t.mockApproved === true,
      adminToken: t.adminToken || "",
    }, {
      now: now(),
      localDate: date,
      successCountToday: u.count || 0,
      lastSuccessAt: u.lastSuccessAt || null,
      timeState: detail.state,
      naturalUnlockAt: (detail.phase && detail.phase.endsAt) || detail.naturalUnlockAt || null,
      host: host,
    });
    if (!res || !res.ok) {
      usageAll[ruleId] = u;
      var w = {}; w[K_USAGE] = usageAll; await localSet(w);
      await logEvent({ type: "unlock_result", requestId: view.requestId, ruleId: ruleId, method: t.method, result: "fail", error: res && res.error });
      return { ok: false, error: (res && res.error) || "unlockFailed", retryAt: res && res.retryAt };
    }
    grantList.push(res.grant);
    u.count = (u.count || 0) + 1;
    u.lastSuccessAt = now();
    usageAll[ruleId] = u;
    var w2 = {}; w2[K_GRANTS] = grantList; w2[K_USAGE] = usageAll; await localSet(w2);
    await logEvent({
      type: "unlock_result", requestId: view.requestId, ruleId: ruleId, method: t.method,
      result: "success", grantUntil: res.grant.until, dailyCountAfter: u.count,
    });
    await evaluateRecord(rec);
    var next = rec.view;
    next.unlockSuccess = true;
    rec.view = next;
    var rr = await sessionGet([K_REQ]);
    var map = rr[K_REQ] || {};
    map[next.requestId] = rec;
    var w3 = {}; w3[K_REQ] = map; await sessionSet(w3);
    return { ok: true, view: next };
  }

  async function appendOverrideRecord(record) {
    try {
      var r = await localGet([K_OVERRIDES]);
      var list = Array.isArray(r[K_OVERRIDES]) ? r[K_OVERRIDES] : [];
      list.push(record);
      if (list.length > MAX_OVERRIDES) list = list.slice(-MAX_OVERRIDES);
      var w = {}; w[K_OVERRIDES] = list;
      await localSet(w);
    } catch (_) { }
  }

  // 突破限制：替代旧的「跳过」。原因校验 / 档位判定全在 compose 的 applyOverride 里，
  // 宿主只负责落库（engineLog + engineOverrides）和返回下一步 view。
  async function handleOverride(t, senderTab) {
    var rec = await getRecord(String(t.id || ""));
    if (!rec) return { ok: false, error: "notFound" };
    var view = rec.view;
    var ctx = await loadContext();
    var d = evaluateTarget(view.target, ctx, view.requestId);
    var reason = t.reason ? String(t.reason).trim() : "";
    var blocking = (d.blocking || []).slice();
    var ruleIds = blocking.map(function (x) { return String(x.ruleId || ""); });
    var ruleNames = blocking.map(function (x) { return String(x.ruleName || ""); });
    var res = root.applyOverride(d, { now: now(), reason: reason });
    if (!res || !res.ok) {
      return { ok: false, error: (res && res.error) || "OVERRIDE_NOT_ALLOWED", minChars: res && res.minChars };
    }
    var hasSteps = d.actions && d.actions.steps && d.actions.steps.length;
    var next = viewFromDecision(d, view.targetUrl || rec.view.targetUrl, hasSteps ? "actions" : "open", {
      overrideApplied: true,
      overrideReason: reason,
      unlockSuccess: view.unlockSuccess === true,
    });
    rec.view = next;
    var rr = await sessionGet([K_REQ]);
    var map = rr[K_REQ] || {};
    map[next.requestId] = rec;
    var w = {}; w[K_REQ] = map; await sessionSet(w);

    var targetValue = (view.target && view.target.value) || "";
    var targetUrl = next.targetUrl || view.targetUrl || "";
    var at = now();
    await logEvent({
      type: "override_result",
      requestId: next.requestId,
      target: targetValue,
      targetUrl: targetUrl,
      ruleIds: ruleIds,
      ruleNames: ruleNames,
      reason: reason,
      result: "allowed",
    });
    await appendOverrideRecord({
      at: at,
      requestId: next.requestId,
      target: targetValue,
      targetUrl: targetUrl,
      ruleIds: ruleIds,
      ruleNames: ruleNames,
      reason: reason,
    });
    return { ok: true, view: next, actions: (res && res.actions) || d.actions || {} };
  }

  function localDateKeyOf(ts) {
    try {
      return root.localDateKey(ts, tz());
    } catch (_) {
      return "";
    }
  }

  // 突破统计：最近 30 天按日、原因排行、按规则、最近 20 条。
  async function handleOverrideStats() {
    var r = await localGet([K_OVERRIDES]);
    var list = Array.isArray(r[K_OVERRIDES]) ? r[K_OVERRIDES] : [];
    list = list.filter(function (x) { return x && isFinite(Number(x.at)); })
      .sort(function (a, b) { return Number(a.at) - Number(b.at); });

    var nowTs = now();
    var today = localDateKeyOf(nowTs);
    var dayKeys = [];
    var dayMap = {};
    for (var i = 29; i >= 0; i--) {
      var key = localDateKeyOf(nowTs - i * 24 * 60 * 60 * 1000);
      if (!key) continue;
      dayKeys.push(key);
      dayMap[key] = 0;
    }
    var todayCount = 0;
    var reasonMap = {};
    var ruleMap = {};
    var total = 0;
    list.forEach(function (item) {
      total += 1;
      var at = Number(item.at);
      var dayKey = localDateKeyOf(at);
      if (dayKey === today) todayCount += 1;
      if (dayMap[dayKey] != null) dayMap[dayKey] += 1;
      var reason = String(item.reason || "").trim() || "（未填写）";
      var rk = reason;
      if (!reasonMap[rk]) reasonMap[rk] = { reason: reason, count: 0, lastAt: 0 };
      reasonMap[rk].count += 1;
      reasonMap[rk].lastAt = Math.max(reasonMap[rk].lastAt, at);
      var ids = Array.isArray(item.ruleIds) ? item.ruleIds : [];
      var names = Array.isArray(item.ruleNames) ? item.ruleNames : [];
      ids.forEach(function (id, idx) {
        var rid = String(id || "");
        if (!rid) return;
        if (!ruleMap[rid]) ruleMap[rid] = { ruleId: rid, ruleName: String(names[idx] || ""), count: 0, lastAt: 0 };
        ruleMap[rid].count += 1;
        ruleMap[rid].lastAt = Math.max(ruleMap[rid].lastAt, at);
        if (!ruleMap[rid].ruleName && names[idx]) ruleMap[rid].ruleName = String(names[idx]);
      });
    });
    var byDay = dayKeys.map(function (key) { return { date: key, count: dayMap[key] || 0 }; });
    var topReasons = Object.keys(reasonMap).map(function (k) { return reasonMap[k]; })
      .sort(function (a, b) { return b.count - a.count || b.lastAt - a.lastAt; })
      .slice(0, 10);
    var perRule = Object.keys(ruleMap).map(function (k) { return ruleMap[k]; })
      .sort(function (a, b) { return b.count - a.count || b.lastAt - a.lastAt; });
    var recent = list.slice().reverse().slice(0, 20).map(function (item) {
      return {
        at: Number(item.at),
        target: String(item.target || ""),
        ruleNames: Array.isArray(item.ruleNames) ? item.ruleNames.slice() : [],
        reason: String(item.reason || ""),
      };
    });
    return {
      ok: true,
      total: total,
      today: todayCount,
      byDay: byDay,
      topReasons: topReasons,
      perRule: perRule,
      recent: recent,
    };
  }

  async function handleOpen(t, senderTab) {
    var rec = await getRecord(String(t.id || ""));
    if (!rec) return { ok: false, error: "notFound" };
    var view = rec.view;
    var overrideApplied = view.overrideApplied === true;
    // ENGINE_OPEN 允许：ALLOW，或「NORMAL_BLOCK + 已通过 ENGINE_OVERRIDE」，或闸门页等满时间。
    if (view.decision === "TIME_ANOMALY") return { ok: false, error: "blocked" };
    var gate = view.gate && typeof view.gate === "object" ? view.gate : null;
    if (gate && view.decision !== "ALLOW") {
      var gateEndsAt = Number(gate.endsAt);
      if (!isFinite(gateEndsAt)) return { ok: false, error: "blocked" };
      // 闸门没到点不能继续：拦截页的「继续」按钮也必须过这一关（不能只靠 UI）。
      if (now() < gateEndsAt) return { ok: false, error: "gateNotFinished", retryAt: gateEndsAt };
      // 等满了：按规则的重新计时方式记下免计时状态（stay 会话 / once 当天标记）。
      await markGatePassed(gate.passes);
    } else if (view.decision !== "ALLOW" && !(view.decision === "NORMAL_BLOCK" && overrideApplied)) {
      return { ok: false, error: "blocked" };
    }
    var reason = t.reason ? String(t.reason).trim() : (view.overrideReason || "");
    // 主机侧再校验一次突破原因字数，不能只靠拦截页的按钮。
    if (overrideApplied && view.overrideRequireReason) {
      var minChars = Math.max(0, Number(view.overrideReasonMinChars) || 0);
      if (reason.length < minChars) return { ok: false, error: "reasonTooShort", minChars: minChars };
    }
    // 历史动作层原因步骤（新模型已无此字段，兼容旧数据）。
    var steps = (view.actions && Array.isArray(view.actions.steps)) ? view.actions.steps : [];
    for (var si = 0; si < steps.length; si++) {
      if (steps[si] && steps[si].kind === "reason") {
        var stepMin = Math.max(0, Number(steps[si].minChars) || 0);
        if (reason.length < stepMin) return { ok: false, error: "reasonTooShort", minChars: stepMin };
      }
    }
    var tabId = senderTab && senderTab.id != null ? senderTab.id : rec.tabId;
    var unlocked = view.unlockSuccess === true ||
      (Array.isArray(view.rules) && view.rules.some(function (r) { return r && r.reason === "EARLY_UNLOCK"; }));
    var outcome = overrideApplied ? "OPENED_AFTER_OVERRIDE" : (unlocked ? "OPENED_AFTER_UNLOCK" : "OPENED");
    await logEvent({
      type: "final", requestId: view.requestId, target: view.target.value, outcome: outcome,
      reason: reason.slice(0, 500),
    });
    await addBypass(tabId, view.targetUrl, overrideApplied ? OVERRIDE_BYPASS_TTL : BYPASS_TTL);
    if (tabId != null) {
      try { await chrome.tabs.update(tabId, { url: view.targetUrl }); } catch (_) { }
    }
    return { ok: true };
  }

  async function handleCancel(t, senderTab) {
    var rec = await getRecord(String(t.id || ""));
    if (rec) {
      await logEvent({ type: "final", requestId: rec.view.requestId, target: rec.view.target.value, outcome: "CANCELLED" });
    }
    // 优先用请求记录里的 tab：这条拦截页当初就是从那个 tab 跳过来的，
    // 不让消息发送方通过伪造 sender 关掉别的标签。
    var tabId = rec && rec.tabId != null ? rec.tabId : (senderTab && senderTab.id != null ? senderTab.id : null);
    if (tabId != null) chrome.tabs.remove(tabId).catch(function () { });
    return { ok: true };
  }

  async function handleActive() {
    var ctx = await loadContext();
    var rows = [];
    var byKey = {};
    var overrideRank = { open: 0, reason: 1, locked: 2 };
    ctx.rules.forEach(function (rule) {
      var status = root.engineRuleStatus ? root.engineRuleStatus(rule, clock(), ctx.grants)
        : { time: root.evaluateTimeLayer(rule, clock()), grant: null };
      var tr = status.time;
      var overrideMode = overrideModeOf(rule);
      var targets = (rule.targets && rule.targets.length) ? rule.targets : [{ kind: "domain", value: "*.*" }];
      targets.forEach(function (target) {
        // 对象白名单命中的具体域名 / 文件不归这条规则管，不能算进「当前生效」。
        // URL 路径目标没有完整 URL，无法在这里比对，保持原样。
        if ((target.kind === "domain" || target.kind === "file") && rule.exceptions && rule.exceptions.length) {
          var excepted = false;
          try {
            excepted = rule.exceptions.some(function (ex) {
              return root.targetMatchesOne(ex, { kind: target.kind, value: target.value });
            });
          } catch (_) {}
          if (excepted) return;
        }
        var key = String(target.kind) + "|" + String(target.value);
        var row = byKey[key];
        if (!row) {
          row = byKey[key] = {
            target: target.label || target.value,
            state: tr.state,
            reason: tr.reason,
            ruleId: rule.id,
            ruleName: rule.name,
            overrideMode: overrideMode,
            nextChangeAt: tr.nextChangeAt,
            naturalUnlockAt: tr.naturalUnlockAt,
            grantUntil: status.grant ? status.grant.until : null,
          };
          rows.push(row);
          return;
        }
        var rank = { BLOCK: 2, ALLOW: 1, INACTIVE: 0 };
        // 同一对象多规则取最严；状态相同时 locked > reason > open。
        if ((rank[tr.state] || 0) > (rank[row.state] || 0) ||
          ((rank[tr.state] || 0) === (rank[row.state] || 0) &&
            (overrideRank[overrideMode] || 0) > (overrideRank[row.overrideMode] || 0))) {
          row.state = tr.state;
          row.reason = tr.reason;
          row.ruleId = rule.id;
          row.ruleName = rule.name;
          row.overrideMode = overrideMode;
          row.nextChangeAt = tr.nextChangeAt;
          row.naturalUnlockAt = tr.naturalUnlockAt;
          row.grantUntil = status.grant ? status.grant.until : null;
        }
      });
    });
    return { ok: true, now: now(), rows: rows };
  }

  // 运行态映射给 dashboard 构造 clock.runtime（验证弹窗 / 卡片显示用）：
  //   { limitSecs, limitDate, gateOpens, gateDate, timedUntil }
  // 跨日的 limit/gate 在导出时已经归零（日期一律给今天），timedUntil 过期给 0。
  // gateOpens 取该规则今天「各站点分桶」里的最大值：单站规则就是它自己的次数。
  function runtimeEntry(ruleId, loc) {
    var today = todayKey();
    var limits = isObj(loc[K_LIMIT]) ? loc[K_LIMIT] : {};
    var gates = isObj(loc[K_GATE]) ? loc[K_GATE] : {};
    var timed = isObj(loc[K_TIMED]) ? loc[K_TIMED] : {};
    var l = limits[ruleId];
    var t = timed[ruleId];
    var until = t ? Math.max(0, Number(t.until) || 0) : 0;
    var opens = 0;
    Object.keys(gates).forEach(function (k) {
      if (k !== String(ruleId) && k.indexOf(String(ruleId) + "|") !== 0) return;
      var e = gates[k];
      if (!isObj(e) || e.date !== today) return;
      opens = Math.max(opens, Math.max(0, Math.floor(Number(e.count) || 0)));
    });
    // once 模式：今天是否有站点已经拦过（卡片显示「之后直接打开」用）。
    var passed = false;
    var passes = isObj(loc[K_GATE_PASS]) ? loc[K_GATE_PASS] : {};
    Object.keys(passes).forEach(function (k) {
      if (passed || (k !== String(ruleId) && k.indexOf(String(ruleId) + "|") !== 0)) return;
      var p = passes[k];
      if (isObj(p) && p.date === today) passed = true;
    });
    return {
      limitSecs: (isObj(l) && l.date === today) ? Math.max(0, Number(l.secs) || 0) : 0,
      limitDate: today,
      gateOpens: opens,
      gatePassed: passed,
      gateDate: today,
      timedUntil: until > now() ? until : 0,
    };
  }

  async function handleRulesList() {
    var loc = await localGet([LOCAL_RULES, K_USAGE, K_GRANTS, K_LIMIT, K_GATE, K_GATE_PASS, K_TIMED]);
    refreshRuntime(loc);
    var rules = [];
    var statuses = {};
    var runtime = {};
    (loc[LOCAL_RULES] || []).forEach(function (raw) {
      if (!raw || !root.isEngineV2Rule(raw)) return;
      var rule = root.normalizeRule(raw);
      var tr = root.evaluateTimeLayer(rule, clock());
      rules.push(rule);
      statuses[rule.id] = {
        state: tr.state,
        reason: tr.reason,
        nextChangeAt: tr.nextChangeAt,
        naturalUnlockAt: tr.naturalUnlockAt,
        phase: tr.phase || null,
        overrideMode: overrideModeOf(rule),
      };
      runtime[rule.id] = runtimeEntry(rule.id, loc);
    });
    return {
      ok: true,
      rules: rules,
      statuses: statuses,
      usage: loc[K_USAGE] || {},
      grants: loc[K_GRANTS] || [],
      runtime: runtime,
    };
  }

  async function handleRuleAuth(t) {
    var loc = await localGet([LOCAL_RULES]);
    var raw = (loc[LOCAL_RULES] || []).filter(function (r) { return String(r.id) === String(t.ruleId || ""); })[0];
    if (!raw) return { ok: false, error: "notFound" };
    var rule = root.normalizeRule(raw);
    if (!rule.unlockConfig || !rule.unlockConfig.password || !rule.unlockConfig.password.hash) {
      return { ok: false, error: "noPassword" };
    }
    var ok = await root.verifyPasswordHash(rule.unlockConfig.password, String(t.password || ""));
    if (!ok) return { ok: false, error: "badPassword" };
    var token = await issueAuth(rule.id);
    return { ok: true, token: token };
  }

  async function handleRuleSave(t) {
    var raw = t.rule || {};
    var rule = root.normalizeRule(raw);
    if (!rule.name || !rule.targets.length) return { ok: false, error: "invalid" };
    var loc = await localGet([LOCAL_RULES]);
    var list = (loc[LOCAL_RULES] || []).slice();
    var idx = -1;
    if (raw.id) {
      for (var i = 0; i < list.length; i++) { if (String(list[i].id) === String(raw.id)) { idx = i; break; } }
    }
    if (!raw.id) {
      rule.id = "engine_" + now().toString(36) + "_" + Math.random().toString(36).slice(2, 7);
      rule.createdAt = now();
    }
    rule.updatedAt = now();
    var oldRaw = idx >= 0 ? list[idx] : null;
    var oldN = oldRaw ? root.normalizeRule(oldRaw) : null;
    var oldLocked = oldN && overrideModeOf(oldN) === "locked";
    var oldCanAuth = oldN && ruleHasPassword(oldN);
    if (oldLocked && !oldCanAuth) {
      // 迁移来的 locked 没有密码：无法验密码，允许编辑（否则规则永远改不动），只留警告。
      console.warn("[FF] locked rule without password edited without auth", oldN.id);
    }
    // locked 规则必须有密码才能保存；迁移来的 locked 没密码 → 允许编辑（无法验密码，别锁死）。
    if (overrideModeOf(rule) === "locked" && !ruleHasPassword(rule)) {
      if (!(oldLocked && !oldCanAuth)) return { ok: false, error: "noPassword" };
    }
    if (oldLocked && oldCanAuth) {
      var guard = await guardSave(oldRaw, rule);
      if (guard.needsUnlock && !(await authOk(authTokenFrom(t), oldN.id))) {
        return { ok: false, error: "needsAuth", detail: guard };
      }
    }
    if (idx >= 0) list[idx] = rule; else list.push(rule);
    var w = {}; w[LOCAL_RULES] = list; await localSet(w);
    await clearBypass();
    await logEvent({
      type: "rule_change", kind: oldRaw ? "edit" : "create", ruleId: rule.id, ruleName: rule.name,
      overrideMode: overrideModeOf(rule), auth: !!authTokenFrom(t),
    });
    enforceOpenTabs().catch(function () { });
    return { ok: true, rule: rule };
  }

  async function handleRuleDelete(t) {
    var id = String(t.id || "");
    var loc = await localGet([LOCAL_RULES]);
    var list = (loc[LOCAL_RULES] || []).slice();
    var idx = -1;
    for (var i = 0; i < list.length; i++) { if (String(list[i].id) === id) { idx = i; break; } }
    if (idx < 0) return { ok: false, error: "notFound" };
    var old = list[idx];
    var oldN = root.normalizeRule(old);
    if (overrideModeOf(oldN) === "locked" && !ruleHasPassword(oldN)) {
      console.warn("[FF] locked rule without password deleted without auth", id);
    }
    if (overrideModeOf(oldN) === "locked" && ruleHasPassword(oldN)) {
      var guard = await guardSave(old, null);
      if (guard.needsUnlock && !(await authOk(authTokenFrom(t), id))) {
        return { ok: false, error: "needsAuth", detail: guard };
      }
    }
    list.splice(idx, 1);
    var w = {}; w[LOCAL_RULES] = list; await localSet(w);
    await clearBypass();
    await logEvent({ type: "rule_change", kind: "delete", ruleId: id, ruleName: old.name, auth: !!authTokenFrom(t) });
    enforceOpenTabs().catch(function () { });
    return { ok: true };
  }

  async function handleRuleToggle(t) {
    var id = String(t.id || "");
    var enabled = t.enabled === true;
    var loc = await localGet([LOCAL_RULES]);
    var list = (loc[LOCAL_RULES] || []).slice();
    var idx = -1;
    for (var i = 0; i < list.length; i++) { if (String(list[i].id) === id) { idx = i; break; } }
    if (idx < 0) return { ok: false, error: "notFound" };
    var old = list[idx];
    var next = Object.assign({}, old, { enabled: enabled, updatedAt: now() });
    var oldN = root.normalizeRule(old);
    if (!enabled && overrideModeOf(oldN) === "locked" && !ruleHasPassword(oldN)) {
      console.warn("[FF] locked rule without password toggled off without auth", id);
    }
    if (!enabled && overrideModeOf(oldN) === "locked" && ruleHasPassword(oldN)) {
      var guard = await guardSave(old, root.normalizeRule(next));
      if (guard.needsUnlock && !(await authOk(authTokenFrom(t), id))) {
        return { ok: false, error: "needsAuth", detail: guard };
      }
    }
    list[idx] = next;
    var w = {}; w[LOCAL_RULES] = list; await localSet(w);
    await clearBypass();
    await logEvent({ type: "rule_change", kind: "toggle", ruleId: id, enabled: enabled, auth: !!authTokenFrom(t) });
    enforceOpenTabs().catch(function () { });
    return { ok: true };
  }

  async function handleLogGet(t) {
    var r = await localGet([K_LOG]);
    var log = Array.isArray(r[K_LOG]) ? r[K_LOG] : [];
    var limit = Math.max(1, Math.min(500, Number(t.limit) || 50));
    return { ok: true, log: log.slice(-limit).reverse() };
  }

  // ── 旧规则 → v2 迁移（P0-1）────────────────────────────────────────
  // 旧弹窗写的是 timeLimitEnabled/dailyLimitSecs、sessionLimit*、cooldown*、hopGuard*；
  // 旧 DNR 引擎删除后，这些字段必须显式映射成 v2 锁定类型，否则
  // migrateLegacyRules() 把它们归一化成 v2 后没人执行 ——「每天 15 分钟」会变成
  // 永远放行。映射规则（任务 P0-1 / docs 契约 §0 不变量 9）：
  //   时段（scheduleEnabled）→ SCHEDULE
  //   限时（timeLimitEnabled + dailyLimitSecs>0）→ LIMIT，dailyMins=ceil(secs/60)
  //   番茄钟（sessionLimitEnabled）→ POMODORO，(limit+cooldown)/60 周期、limit/60 可用
  //   冷却（cooldownEnabled）→ GATE，seconds=cooldownTimer，递增=+5s
  //   hopGuard → v2 无等价语义，丢弃并记 legacy_dropped（不伪造锁定类型）
  //   instantBlock → 额外一条永远 BLOCK 的 v2 规则
  // 一条旧规则同时启用多个特性时按「时段 > 限时 > 番茄钟 > 闸门」拆成多条，
  // id 加 __<key> 后缀、name 加「· 时段/· 限时/…」；同 target 多规则由合成层取严。
  var LEGACY_QUOTA_KEYS = [
    "timeLimitEnabled", "dailyLimitSecs",
    "sessionLimitEnabled", "sessionLimitSecs", "sessionCooldownSecs",
    "cooldownEnabled", "cooldownTimer", "cooldownFrequency", "cooldownEscalate",
    "hopGuardEnabled", "hopGuardVisits", "hopGuardWindowMins", "hopGuardBlockMins",
    "scheduleEnabled", "scheduleJitterMins",
  ];

  function legacyPosNum(v, dflt) {
    var n = Number(v);
    return isFinite(n) && n > 0 ? n : dflt;
  }
  function legacyCeilMins(secs, dflt) {
    var m = Math.ceil(legacyPosNum(secs, 0) / 60);
    return m > 0 ? m : dflt;
  }
  // 旧 cooldownFrequency → v2 gate.reopen。every10min / oncePerDay 是近似映射：
  // v2 没有「每 10 分钟重新计时」，用 stay（同一站点家族不重新计时）表达最接近。
  function legacyGateReopen(freq) {
    var s = String(freq == null ? "" : freq).toLowerCase();
    if (s === "every10min") return "stay";
    if (s === "onceperday") return "once";
    return "every";
  }
  function legacyFlags(r) {
    return {
      schedule: r.scheduleEnabled === true || r.mode === "schedule",
      limit: r.timeLimitEnabled === true && Number(r.dailyLimitSecs) > 0,
      pomodoro: r.sessionLimitEnabled === true,
      gate: r.cooldownEnabled === true,
      hopGuard: r.hopGuardEnabled === true,
      instant: r.instantBlock === true || r.mode === "always",
    };
  }
  function hasLegacyQuotaFields(r) {
    return LEGACY_QUOTA_KEYS.some(function (k) {
      return Object.prototype.hasOwnProperty.call(r || {}, k);
    });
  }
  function stripLegacyQuotaFields(rule) {
    LEGACY_QUOTA_KEYS.forEach(function (k) { delete rule[k]; });
    delete rule.schedules;
    delete rule.scheduleStart;
    delete rule.scheduleEnd;
    delete rule.activeDays;
    return rule;
  }

  // 纯函数：一条旧规则 → 0..N 条完整 v2 规则。SW 的 categoryRules 迁移复用。
  function buildLegacyV2Rules(raw, nowTs) {
    var r = raw || {};
    var flags = legacyFlags(r);
    var ts = Number(nowTs) || now();
    var expiredTemp = !!(r.expiresAt && Number(r.expiresAt) <= ts);
    var expiresDate = (!expiredTemp && r.expiresAt)
      ? root.localDateKey(Number(r.expiresAt), undefined) : null;
    var paused = r.paused === true;
    var baseId = String(r.id || ("rule_" + root.ruleStableHash(JSON.stringify(r))));
    var baseName = String(r.name || r.domain || baseId);

    function baseRaw() {
      var o = Object.assign({}, r);
      delete o._configErrors;
      delete o._engineV2;
      delete o.paused;
      // 旧字段只在对应变体里重新补语义；通用变体不继承 schedules / activeDays。
      LEGACY_QUOTA_KEYS.forEach(function (k) { delete o[k]; });
      delete o.schedules;
      delete o.scheduleStart;
      delete o.scheduleEnd;
      delete o.activeDays;
      return o;
    }

    var specs = [];
    if (flags.schedule) {
      specs.push({ key: "schedule", label: "时段", patch: {
        lockType: "SCHEDULE", schedule: { direction: "lock" }, segments: [],
      }, keepSchedule: true });
    }
    if (flags.limit) {
      specs.push({ key: "limit", label: "限时", patch: {
        lockType: "LIMIT",
        limit: { dailyMins: Math.max(1, Math.ceil(Number(r.dailyLimitSecs) / 60)) },
        segments: [],
      } });
    }
    if (flags.pomodoro) {
      var allowSecs = legacyPosNum(r.sessionLimitSecs, 300);
      var cooldownSecs = legacyPosNum(r.sessionCooldownSecs, 600);
      var period = Math.max(5, Math.ceil((allowSecs + cooldownSecs) / 60));
      var allow = Math.max(1, legacyCeilMins(allowSecs, 5));
      if (allow >= period) allow = period - 1;
      specs.push({ key: "pomodoro", label: "番茄钟", patch: {
        lockType: "POMODORO",
        pomodoro: { periodMins: period, allowMins: allow },
      } });
    }
    if (flags.gate) {
      specs.push({ key: "gate", label: "闸门", patch: {
        lockType: "GATE",
        gate: {
          seconds: Math.max(1, Math.round(legacyPosNum(r.cooldownTimer, 10))),
          incrementSeconds: r.cooldownEscalate === true ? 5 : 0,
          showDigits: true,
          reopen: legacyGateReopen(r.cooldownFrequency),
        },
        segments: [],
      } });
    }
    // instantBlock 与配额特性同时存在时也要保留：加一条永远 BLOCK 的 v2 规则，
    // 而不是把它塞进 SCHEDULE / LIMIT（那会改掉「永远拦」的语义）。
    if (flags.instant) {
      specs.push({ key: "always", label: "永久拦截", patch: {
        lockType: "", timeModel: "BLACKLIST", defaultState: "BLOCK",
        segments: [], instantBlock: true,
      } });
    }

    var list = specs.length ? specs : [{ key: "base", label: "", patch: {} }];
    var multi = list.length > 1;
    var out = [];
    list.forEach(function (spec) {
      var o = baseRaw();
      Object.keys(spec.patch || {}).forEach(function (k) { o[k] = spec.patch[k]; });
      if (spec.keepSchedule) {
        o.schedules = Array.isArray(r.schedules) ? r.schedules : [];
        o.scheduleStart = r.scheduleStart;
        o.scheduleEnd = r.scheduleEnd;
        o.activeDays = r.activeDays;
      }
      var n;
      try { n = root.normalizeRule(o); } catch (_) { return; }
      var rule = Object.assign({}, n);
      delete rule._configErrors;
      delete rule._engineV2;
      delete rule.enforcement;
      stripLegacyQuotaFields(rule);
      rule.id = multi ? (baseId + "__" + spec.key) : baseId;
      rule.name = multi ? (baseName + " · " + spec.label) : baseName;
      // 暂停 / 过期临时规则迁移后保持「不执行」，不能借迁移复活。
      rule.enabled = paused ? false : (expiredTemp ? false : n.enabled !== false);
      rule.paused = false;
      // 临时屏蔽语义保留：旧 expiresAt 改走 effectiveTo（迁移后禁用它自己再变回来）。
      rule.expiresAt = null;
      rule.effectiveTo = rule.effectiveTo || expiresDate;
      rule.updatedAt = ts;
      rule._migratedV2 = true;
      out.push(rule);
    });
    return { rules: out, droppedHopGuard: flags.hopGuard };
  }
  root.buildLegacyV2Rules = buildLegacyV2Rules;

  async function migrateLegacyRules() {
    try {
      var loc = await localGet([LOCAL_RULES]);
      var list = Array.isArray(loc[LOCAL_RULES]) ? loc[LOCAL_RULES].slice() : [];
      var changed = false;
      for (var i = 0; i < list.length; i++) {
        var r = list[i];
        if (!r || r.lockId) continue;
        var fixed = Object.assign({}, r);
        var dirty = false;
        // 之前版本迁移过、但还带着旧 paused 标记的规则：修成 enabled=false，
        // 否则引擎按 enabled=true 执行，UI 却永远显示「已启用」。
        if (r.paused) {
          fixed.enabled = false;
          fixed.paused = false;
          dirty = true;
        }
        // 旧配额字段 → v2 锁定类型（P0-1）。只在「lockType 为空且还没迁移过」时拆分；
        // 已迁移规则（有 _migratedV2 或 lockType）不得重复拆分。
        if (!r.lockType && !r._migratedV2 && hasLegacyQuotaFields(r)) {
          var built = buildLegacyV2Rules(r, now());
          if (built.rules.length) {
            list.splice.apply(list, [i, 1].concat(built.rules));
            i += built.rules.length - 1;
            changed = true;
            if (built.droppedHopGuard) {
              console.warn("[FF] hopGuard 在 v2 没有等价语义，已丢弃（规则 " + (r.id || r.domain || "?") + "）");
              await logEvent({
                type: "legacy_dropped",
                ruleId: String(r.id || ""),
                field: "hopGuard",
                reason: "no_v2_equivalent",
              });
            }
            continue;
          }
        }
        // 旧字段：enforcement / skipNormalBlock / requireReason / reasonMinChars / protectionConfig.blockPage。
        // 只要还带着这些键，就按新模型重写一遍（normalizeRule 负责推导 overrideConfig）。
        var hasLegacyOverrideKeys = !!(r.enforcement ||
          (r.actionConfig && (r.actionConfig.skipNormalBlock !== undefined ||
            r.actionConfig.requireReason !== undefined ||
            r.actionConfig.reasonMinChars !== undefined)) ||
          (r.protectionConfig && r.protectionConfig.blockPage !== undefined));
        var missingOverride = !r.overrideConfig || !r.overrideConfig.mode;
        var quotaDirty = hasLegacyQuotaFields(r);
        var isV2 = root.isEngineV2Rule(r);
        if (isV2) {
          if (!hasLegacyOverrideKeys && !missingOverride) {
            if (quotaDirty) { stripLegacyQuotaFields(fixed); dirty = true; }
            if (dirty) { list[i] = fixed; changed = true; }
            continue;
          }
          var n2 = root.normalizeRule(r);
          fixed = Object.assign(fixed, {
            targets: n2.targets,
            exceptions: n2.exceptions || [],
            timeModel: n2.timeModel,
            defaultState: n2.defaultState,
            segments: n2.segments || [],
            effectiveFrom: n2.effectiveFrom,
            effectiveTo: n2.effectiveTo,
            enabled: fixed.enabled === false ? false : n2.enabled,
            unlockConfig: n2.unlockConfig,
            // 新形状：只留倒计时 / 时机 / 提醒；ENFORCED / skip / requireReason 都折进 overrideConfig。
            actionConfig: n2.actionConfig,
            protectionConfig: n2.protectionConfig,
            overrideConfig: n2.overrideConfig,
            logConfig: n2.logConfig,
            updatedAt: now(),
            _migratedV2: true,
          });
          delete fixed.enforcement;
          stripLegacyQuotaFields(fixed);
          list[i] = fixed;
          changed = true;
          continue;
        }
        // 旧 DNR 引擎已删除：所有还没迁移的旧规则都必须变成 v2，否则没人执行。
        var n = root.normalizeRule(r);
        if (!n || !n.targets || !n.targets.length) continue;
        var expiredTemp = r.expiresAt && Number(r.expiresAt) <= now();
        var expiresDate = (!expiredTemp && r.expiresAt) ? root.localDateKey(Number(r.expiresAt), undefined) : null;
        var migrated = Object.assign({}, r, {
          targets: n.targets,
          exceptions: n.exceptions || [],
          timeModel: n.timeModel,
          defaultState: n.defaultState,
          segments: n.segments || [],
          effectiveFrom: n.effectiveFrom,
          effectiveTo: n.effectiveTo || expiresDate,
          // 旧临时屏蔽（expiresAt）语义换成 effectiveTo；过期则直接停用，不能让旧 DNR 过滤器
          // 和引擎继续把规则藏起来（否则 UI 显示启用、引擎永远跳过）。
          expiresAt: null,
          // 旧 UI 的「暂停」= 不执行；迁移后必须变成 enabled=false，否则暂停的站点会被重新拦。
          enabled: r.paused ? false : (expiredTemp ? false : n.enabled),
          paused: false,
          unlockConfig: n.unlockConfig,
          actionConfig: n.actionConfig,
          protectionConfig: n.protectionConfig,
          overrideConfig: n.overrideConfig,
          logConfig: n.logConfig,
          updatedAt: now(),
          _migratedV2: true,
        });
        delete migrated.enforcement;
        list[i] = migrated;
        changed = true;
      }
      if (changed) {
        var w = {}; w[LOCAL_RULES] = list; await localSet(w);
        await logEvent({ type: "migrate_legacy_rules", count: list.filter(function (x) { return x && x._migratedV2; }).length });
      }
    } catch (_) { }
  }

  function install() {
    if (_installed) return;
    _installed = true;
    ensureClockSeed().catch(function () { });
    try {
      chrome.tabs.onUpdated.addListener(function (tabId, changeInfo, tab) {
        if (!changeInfo || (!changeInfo.url && changeInfo.status !== "loading")) return;
        var url = changeInfo.url || (tab && tab.url);
        if (!url) return;
        handleNavigation(tabId, url).catch(function () { });
      });
      chrome.tabs.onRemoved.addListener(function (tabId) { delete _navigating[tabId]; });
      if (chrome.alarms) {
        chrome.alarms.onAlarm.addListener(function (alarm) {
          if (!alarm || alarm.name !== "engine_boundary") return;
          enforceOpenTabs().catch(function () { });
        });
      }
      chrome.storage.onChanged.addListener(function (changes, area) {
        if (area !== "local" || !changes.blockRules) return;
        setTimeout(function () {
          migrateLegacyRules().then(function () { return enforceOpenTabs(); }).catch(function () { });
        }, 200);
      });
      setTimeout(function () {
        migrateLegacyRules().then(function () { return enforceOpenTabs(); }).catch(function () { });
      }, 1500);
    } catch (_) { }
  }

  root.FFEngine = {
    install: install,
    handleMessage: handleMessage,
    handleNavigation: handleNavigation,
    enforceOpenTabs: enforceOpenTabs,
    getRecord: getRecord,
    loadContext: loadContext,
    evaluateTarget: evaluateTarget,
    noteUsage: noteUsage,
    clock: clock,
    reloadClockSeed: reloadClockSeed,
    logEvent: logEvent,
    migrateLegacyRules: migrateLegacyRules,
    buildLegacyV2Rules: buildLegacyV2Rules,
    isEngineRule: function (rule) { return root.isEngineV2Rule(rule); },
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
