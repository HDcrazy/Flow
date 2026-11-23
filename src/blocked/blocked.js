// Flow — Blocked Page
// 页面四样东西：logo、一句随机格言、一条拦截策略、蓝色出口按钮。
// 规则引擎拦截页（?r=engine&req=<id>）时换成：命中规则列表 + 突破限制 + 提前解锁 +
// 倒计时动作区；旧的策略条与解锁垫隐藏。view 结构见
// docs/rule-engine-host-protocol.md §2.1，判定契约见 docs/rule-engine-contract.md。
// 格言从 quote3 / quote5 / quote7 / quote9 / quote11 里随机取（短句，11 种语言
// 都带译文），语言包自带的引号去掉；"显示搞笑拦截页" 关掉时换成中性文案。
// 策略那条看 URL 参数：限时 / 时段 / 单次上限 / 永久 / 精简区块。
// 刻意不提供任何跳转：没有外链建议、没有直达设置的入口，改规则请自己开插件。
(async function () {

// ── 页面参数（引擎模式要在最前面就知道）──────────────────────────────────────
// Service Worker 拼的参数：?r=<reason>&d=<domain>&l=<limitSecs>&cooldown_ends=&sched_end=
// 规则引擎拦截页：?r=engine&req=<requestId>
var qs = new URLSearchParams(window.location.search || "");
var hs = new URLSearchParams((window.location.hash || "").replace(/^#/, ""));
function P(k1, k2) {
  return qs.get(k1) || qs.get(k2) || hs.get(k1) || hs.get(k2) || "";
}

var engineMode = P("reason", "r") === "engine";
var engineReqId = P("req") || "";

// 引擎模式先藏旧策略/解锁垫再等 i18n，避免旧文案闪一下；新 UI 的空壳先露出来，
// 内容由 blocked.js 拿到 view 后一次渲染。
if (engineMode) {
  var _legacyPolicy = document.getElementById("policy");
  if (_legacyPolicy) _legacyPolicy.style.display = "none";
  var _legacyPad = document.getElementById("unlock-pad");
  if (_legacyPad) _legacyPad.classList.add("hide");
  var _engineRoot = document.getElementById("engine-root");
  if (_engineRoot) _engineRoot.classList.remove("hide");
}

// ── 唯一出口：先把按钮接上 ────────────────────────────────────────────────────
// 放在最前面：后面 i18n / storage 哪一步出问题，用户也必须能离开本页。
// 刻意不做 history.back()（那等于一键回到刚才的分心站点），也不跳设置页。
// 引擎模式先发 ENGINE_CANCEL 写 CANCELLED 日志，再关 tab；失败也照关。
async function removeCurrentTab() {
  try {
    if (typeof chrome !== "undefined" && chrome.tabs && chrome.tabs.query) {
      const [currentTab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (currentTab && currentTab.id != null) {
        await chrome.tabs.remove(currentTab.id);
        return;
      }
    }
  } catch (_) {}
  try {
    window.close();
  } catch (_) {}
}

async function exitPage() {
  if (engineMode && !E.closing) {
    E.closing = true;
    stopAllTimers();
    try {
      await engineSend("ENGINE_CANCEL", { id: E.reqId });
    } catch (_) {}
  }
  await removeCurrentTab();
}

document.getElementById("btn-exit").addEventListener("click", function () {
  exitPage();
});

if (typeof initI18n === "function") {
  await initI18n();
}
if (typeof translatePage === "function") {
  translatePage();
}
if (typeof applyTheme === "function") {
  applyTheme();
}

function tr(key, subs) {
  var text = t_(key, subs);
  return text && text !== key ? text : "";
}

// ── 随机一句格言 ──────────────────────────────────────────────────────────────
// 只用有出处的短句（fork 定稿，雅而不训话）：自胜者强 / 知止而后有定 / 锲而不舍 / 功不唐捐 / 君子慎独。
// 对应文案在 _locales 的 quote3 / quote5 / quote7 / quote9 / quote11 里，11 种语言都有。
var QUOTE_KEYS = ["quote3", "quote5", "quote7", "quote9", "quote11"];

var quoteEl = document.getElementById("quote");

// 语言包里的格言自带引号（英文是 \"、中文是 “”），这里统一去掉。
function stripQuotes(s) {
  return String(s || "").replace(/^[\s"'“”‘’「」『』]+|[\s"'“”‘’「」『』]+$/g, "");
}

function renderQuote(funny) {
  var key = funny
    ? QUOTE_KEYS[Math.floor(Math.random() * QUOTE_KEYS.length)]
    : "neutralBlockHead";
  var text = tr(key);
  if (text && quoteEl) {
    quoteEl.textContent = stripQuotes(text);
  }
}

try {
  gSync(["settings"]).then(function (res) {
    var settings = (res && res.settings) || {};
    renderQuote(settings.funnyBlocked !== false);
  }).catch(function () {
    renderQuote(true);
  });
} catch (e) {
  renderQuote(true);
}

// ── 拦截策略 ──────────────────────────────────────────────────────────────────
// 时间跟随浏览器语言格式化：中文/欧洲语言出 24 小时制，英文出 12 小时制。
function formatTime(timeStr) {
  if (!timeStr) return "";
  const parts = String(timeStr).split(":");
  const h = parseInt(parts[0], 10);
  const m = parseInt(parts[1] || "0", 10);
  if (isNaN(h)) return timeStr;
  try {
    const d = new Date(2000, 0, 1, h, m);
    return d.toLocaleTimeString(navigator.language || undefined, { hour: "2-digit", minute: "2-digit" });
  } catch (_) {
    const displayH = h % 12 || 12;
    return displayH + ":" + String(m).padStart(2, "0") + " " + (h >= 12 ? "PM" : "AM");
  }
}

var policyEl = document.getElementById("policy");

function setPolicy(text) {
  if (!policyEl) return;
  if (text) {
    policyEl.textContent = text;
  } else {
    policyEl.style.display = "none";
  }
}

var reason = P("reason", "r");
var limit = Number(P("limit", "l") || 0);
var schedEnd = P("sched_end");
var cooldownEnds = Number(P("cooldown_ends") || 0);
var hopEnds = Number(P("hop_ends") || 0);
// SW 拼的 d=<base64 域名>：解锁要重新回到这个站点
var host = "";
try {
  host = atob(P("domain", "d") || "").toLowerCase().trim();
} catch (_) {
  host = "";
}
// 通配规则（*porn* / *.baidu.com）传过来的是「规则模式」，不是主机名：
//   location.replace("https://*porn*/") 是非法 URL，会抛错、按钮点了没反应；
//   更糟的是这个模式会被当成 unlockWindows 的主机写进去，而 SW 把它并进
//   effectiveAllowList —— findMatchingPattern 会拿它当一条通配豁免，等于整个
//   模式全放行。不是合法主机名就当没有主机 → setupUnlock() 会藏掉解锁垫。
if (host && !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(host)) host = "";

function renderPolicy() {
  if (reason === "time_limit" && limit > 0) {
    // 例：每日额度 · 已用 15 分钟
    setPolicy(tr("dailyLimitBadge", [String(Math.round(limit / 60))]));
  } else if (reason === "schedule" && schedEnd) {
    // 例：拦截至 23:00
    setPolicy(tr("blockedUntil", [formatTime(schedEnd)]));
  } else if (reason === "session_limit" && cooldownEnds > 0) {
    (function tickCooldown() {
      var diff = Math.max(0, Math.round((cooldownEnds - Date.now()) / 1000));
      if (diff <= 0) {
        setPolicy(tr("cooldownOver"));
        return;
      }
      var m = Math.floor(diff / 60);
      var s = diff % 60;
      setPolicy(tr("takeABreak", [m + "m " + String(s).padStart(2, "0") + "s"]));
      setTimeout(tickCooldown, 1000);
    })();
  } else if (reason === "hop_guard" && hopEnds > 0) {
    // 横向跳跃：短时间反复回来 → 强制冷却
    (function tickHop() {
      var diff = Math.max(0, Math.round((hopEnds - Date.now()) / 1000));
      if (diff <= 0) {
        setPolicy(tr("cooldownOver"));
        return;
      }
      var m = Math.floor(diff / 60);
      var s = diff % 60;
      setPolicy(tr("hopGuardActive", [m + "m " + String(s).padStart(2, "0") + "s"]));
      setTimeout(tickHop, 1000);
    })();
  } else if (reason === "tab_limit") {
    setPolicy(tr("tabLimitHit", [String(limit || 0)]));
  } else if (reason === "friction") {
    setPolicy(tr("ruleDetailFriction"));
  } else if (reason === "instant") {
    setPolicy(tr("ruleDetailInstant"));
  } else if (reason === "manual") {
    setPolicy(tr("ruleDetailManual"));
  } else if (reason === "tweak") {
    setPolicy(tr("ruleDetailTweak"));
  } else {
    setPolicy(tr("defaultRuleDetail"));
  }
}

// ── 临时解锁：打字写理由才换 N 分钟 ───────────────────────────────────────
// 不打字就没有出口 —— 这是刻意的摩擦。理由只用于这次放行，不落库。
function setupUnlock() {
  if (!host) return;
  try {
    gSync(["settings"]).then(function (res) {
      var s = (res && res.settings) || {};
      var need = Number(s.unlockReasonChars);
      if (!(need > 0)) return;
      var mins = Math.max(1, Math.min(120, Number(s.unlockReasonMins) || 5));
      var pad = document.getElementById("unlock-pad");
      var inp = document.getElementById("unlock-reason");
      var btn = document.getElementById("btn-unlock");
      var cnt = document.getElementById("unlock-count");
      var needEl = document.getElementById("unlock-need");
      var hint = document.getElementById("unlock-hint");
      if (!pad || !inp || !btn) return;
      showPad(need, mins, pad, inp, btn, cnt, needEl, hint);
    }).catch(function () {});
  } catch (_) {}
}

function showPad(need, mins, pad, inp, btn, cnt, needEl, hint) {
  if (needEl) needEl.textContent = String(need);
  var hintText = tr("unlockHint", [String(need), String(mins)]);
  if (hint && hintText) hint.textContent = hintText;
  pad.classList.remove("hide");

  var sync = function () {
    var n = inp.value.trim().length;
    if (cnt) cnt.textContent = String(n);
    btn.disabled = n < need;
  };
  inp.addEventListener("input", sync);
  sync();

  btn.addEventListener("click", async function () {
    var text = inp.value.trim();
    if (text.length < need) return;
    btn.disabled = true;
    var res = null;
    try {
      res = await chrome.runtime.sendMessage({ type: "GRANT_UNLOCK", host: host, reason: text, mins: mins });
    } catch (_) {}
    // SW 拒绝：留在拦截页，别跳回去空转
    if (!res || res.ok === false) {
      btn.disabled = false;
      var label = tr("unlockDenied");
      if (label) btn.textContent = label;
      return;
    }
    location.replace("https://" + host + "/");
  });
}

// ═══════════════════════════════════════════════════════════════════════════
// 规则引擎拦截页（?r=engine&req=<id>）
//
// 状态机：
//   load → view
//     mode=block
//       NORMAL_BLOCK：overrideAllowed 时显示「突破限制」（直接 / 需原因），否则只有
//         自然解锁与提前解锁；TIME_ANOMALY 永远不显示突破。
//     每 15s ENGINE_REQUEST_STATUS；变 ALLOW 后执行 actions 或 ENGINE_OPEN
//     mode=actions：直接走倒计时 / 原因 → ENGINE_OPEN
//   终态：ENGINE_OVERRIDE 后动作 / ENGINE_OPEN（放行） / ENGINE_CANCEL（关闭）
// 任何失败都留在原状态并重新给出口（重试按钮 / 按钮重新可用）。
// ═══════════════════════════════════════════════════════════════════════════
var E = {
  reqId: engineReqId,
  view: null,
  targetUrl: "",
  pollTimer: null,   // 15s 自然解锁轮询
  tickTimer: null,   // 自然解锁倒计时（1s）
  cdTimer: null,     // 动作区倒计时
  gateTimer: null,   // 闸门倒计时（250ms）
  unlockTimer: null, // 解锁冷却倒计时（1s）
  actions: [],       // 规范化后的 steps
  lastReason: "",
  overrideReason: "", // ENGINE_OVERRIDE 时填写的原因，动作页走完再带进 ENGINE_OPEN
  pollFails: 0,
  pending: false,    // 有 ENGINE_OVERRIDE / ENGINE_UNLOCK 在飞
  opened: false,     // 已发 ENGINE_OPEN（终态）
  closing: false,    // 已发 ENGINE_CANCEL（终态）
};

function engineEl(id) {
  return document.getElementById(id);
}

// 文案：优先用语言包（Lead 之后补 engineXxx 键；本文件不改语言包），
// 查到就用翻译，查不到用调用处传的中文兜底。
function et(key, subs, fallback) {
  var text = tr(key, subs);
  return text || fallback;
}

function engineSend(type, payload) {
  return new Promise(function (resolve) {
    try {
      if (typeof chrome === "undefined" || !chrome.runtime || !chrome.runtime.sendMessage) {
        resolve(null);
        return;
      }
      chrome.runtime.sendMessage(Object.assign({ type: type }, payload || {}), function (res) {
        var err = null;
        try {
          err = chrome.runtime.lastError;
        } catch (_) {}
        resolve(err ? null : (res || null));
      });
    } catch (_) {
      resolve(null);
    }
  });
}

function engineClock(ts) {
  try {
    return new Date(Number(ts)).toLocaleTimeString(navigator.language || undefined, {
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch (_) {
    return "";
  }
}

function engineDuration(ms) {
  var total = Math.max(0, Math.round(Number(ms) / 1000));
  var h = Math.floor(total / 3600);
  var m = Math.floor((total % 3600) / 60);
  var s = total % 60;
  if (h > 0) return h + " 小时" + (m > 0 ? " " + m + " 分" : "");
  if (m > 0) return m + " 分" + (s > 0 ? " " + s + " 秒" : "");
  return s + " 秒";
}

function engineSetVisible(id, visible) {
  var el = engineEl(id);
  if (el) el.classList.toggle("hide", !visible);
}

function engineClearInline() {
  var el = engineEl("engine-inline");
  if (el) {
    el.textContent = "";
    el.classList.add("hide");
  }
}

function engineInline(message) {
  var el = engineEl("engine-inline");
  if (el) {
    el.textContent = message || "";
    el.classList.toggle("hide", !message);
  }
}

function engineClearNote() {
  var el = engineEl("engine-note");
  if (el) {
    el.textContent = "";
    el.classList.add("hide");
  }
}

function engineNote(message) {
  var el = engineEl("engine-note");
  if (el) {
    el.textContent = message || "";
    el.classList.toggle("hide", !message);
  }
}

function engineBtn(text, kind, extraClass) {
  var btn = document.createElement("button");
  btn.type = "button";
  btn.className = (kind === "bp" ? "bp" : "bs") + " engine-btn" + (extraClass ? " " + extraClass : "");
  btn.textContent = text;
  return btn;
}

function engineP(className, text) {
  var p = document.createElement("p");
  p.className = "engine-hint" + (className ? " " + className : "");
  p.textContent = text;
  return p;
}

function stopPolling() {
  if (E.pollTimer) {
    clearInterval(E.pollTimer);
    E.pollTimer = null;
  }
}

function stopNaturalTick() {
  if (E.tickTimer) {
    clearInterval(E.tickTimer);
    E.tickTimer = null;
  }
}

function stopCountdown() {
  if (E.cdTimer) {
    clearInterval(E.cdTimer);
    E.cdTimer = null;
  }
}

function stopGateTick() {
  if (E.gateTimer) {
    clearInterval(E.gateTimer);
    E.gateTimer = null;
  }
}

function stopUnlockTick() {
  if (E.unlockTimer) {
    clearInterval(E.unlockTimer);
    E.unlockTimer = null;
  }
}

function stopAllTimers() {
  stopPolling();
  stopNaturalTick();
  stopCountdown();
  stopGateTick();
  stopUnlockTick();
}

// 冷却剩余时间每秒走字；到期后只把这一条规则的控制恢复可用，不重建整个解锁区
// （用户可能正在另一条规则的密码框里输入）。
function startUnlockTick() {
  stopUnlockTick();
  E.unlockTimer = setInterval(function () {
    if (!E.view || E.closing || E.opened) return;
    var wraps = document.querySelectorAll(".engine-unlock-rule[data-cooldown-until]");
    for (var i = 0; i < wraps.length; i++) {
      var wrap = wraps[i];
      var until = Number(wrap.getAttribute("data-cooldown-until")) || 0;
      if (!until) continue;
      var left = until - Date.now();
      if (left > 0) {
        var el = wrap.querySelector(".engine-unlock-cooldown");
        if (el) {
          el.textContent = et("engineUnlockCooldown", [engineDuration(left)], "冷却中：还有 " + engineDuration(left));
        }
        continue;
      }
      wrap.removeAttribute("data-cooldown-until");
      var hint = wrap.querySelector(".engine-unlock-cooldown");
      if (hint) hint.remove();
      var remaining = Number(wrap.getAttribute("data-remaining"));
      if (!isFinite(remaining) || remaining > 0) {
        var fields = wrap.querySelectorAll("button, input");
        for (var j = 0; j < fields.length; j++) fields[j].disabled = false;
      }
    }
  }, 1000);
}

// ── 加载 / 失败 ─────────────────────────────────────────────────────────────
function showEngineLoad(message, retryLabel) {
  var load = engineEl("engine-load");
  var text = engineEl("engine-loadtext");
  var retry = engineEl("engine-retry");
  if (text) text.textContent = message || "";
  if (retry) {
    retry.textContent = retryLabel || "";
    retry.classList.toggle("hide", !retryLabel);
  }
  if (load) load.classList.remove("hide");
  ["engine-rules-card", "engine-gate-card", "engine-override-card", "engine-unlock-card", "engine-actions-card", "engine-anomaly"].forEach(function (id) {
    engineSetVisible(id, false);
  });
  engineClearInline();
  engineClearNote();
}

async function engineStart() {
  var retry = engineEl("engine-retry");
  if (retry) retry.addEventListener("click", engineLoadView);
  await engineLoadView();
}

async function engineLoadView() {
  showEngineLoad(et("engineLoading", null, "正在读取拦截详情…"));
  if (!E.reqId) {
    showEngineLoad(et("engineMissingId", null, "请求信息缺失，无法恢复。"), et("engineRetry", null, "重试"));
    return;
  }
  var res = await engineSend("ENGINE_REQUEST_GET", { id: E.reqId });
  if (!res || res.ok === false || !res.view) {
    var extra = res && res.error ? "（" + res.error + "）" : "";
    showEngineLoad(et("engineLoadFailed", null, "读取拦截详情失败，请重试。") + extra, et("engineRetry", null, "重试"));
    return;
  }
  E.targetUrl = res.targetUrl || (res.view && res.view.targetUrl) || E.targetUrl;
  applyView(res.view);
}

async function engineRefreshStatus() {
  var res = await engineSend("ENGINE_REQUEST_STATUS", { id: E.reqId });
  if (res && res.ok !== false && res.view) {
    applyView(res.view);
    return;
  }
  await engineLoadView();
}

// ── 视图渲染 ────────────────────────────────────────────────────────────────
function engineDecisionTitle(view) {
  if (view.decision === "TIME_ANOMALY" || view.anomaly) {
    return et("engineDecisionAnomaly", null, "系统时间异常");
  }
  // 闸门页：「打开 {host} 前先等 {n} 秒」。
  if (view.gate) {
    var host = (view.target && (view.target.host || view.target.value)) || "";
    var gateSecs = Math.max(0, Math.round(Number(view.gate.seconds) || 0));
    return et("engineGateTitle", [host, String(gateSecs)], "打开 " + host + " 前先等 " + gateSecs + " 秒");
  }
  if (view.decision === "NORMAL_BLOCK") {
    if (view.mode === "actions" && view.overrideApplied) {
      return et("engineDecisionOverrideActions", null, "已突破限制 · 完成下面步骤后继续");
    }
    if (!view.overrideAllowed) return et("engineDecisionLocked", null, "已拦截 · 不可突破");
    return view.overrideRequireReason
      ? et("engineDecisionReason", null, "已拦截 · 填写原因后可突破")
      : et("engineDecisionNormal", null, "已拦截 · 可突破限制");
  }
  return et("engineDecisionActions", null, "已放行 · 完成下面步骤后继续");
}

function engineMethodName(method) {
  switch (method) {
    case "password":
      return et("engineMethodPassword", null, "密码");
    case "payment_mock":
      return et("engineMethodPayment", null, "模拟缴费");
    case "timed_exemption":
      return et("engineMethodTimed", null, "限时豁免");
    case "admin":
      return et("engineMethodAdmin", null, "管理员");
    default:
      return String(method || "");
  }
}

function engineRuleStateText(rule) {
  if (rule.state === "BLOCK") return et("engineStateBlock", null, "拦截中");
  if (rule.state === "INACTIVE") return et("engineStateInactive", null, "未生效");
  if (rule.reason === "EARLY_UNLOCK") return et("engineStateEarlyUnlock", null, "已提前解锁");
  return et("engineStateAllow", null, "放行中");
}

function renderEngineRules(view) {
  var card = engineEl("engine-rules-card");
  var list = engineEl("engine-rules");
  if (!card || !list) return;
  var rules = Array.isArray(view.rules) ? view.rules : [];
  if (!rules.length) {
    list.textContent = "";
    card.classList.add("hide");
    return;
  }
  var title = engineEl("engine-rules-title");
  if (title) title.textContent = et("engineRulesTitle", null, "拦截规则");
  list.textContent = "";
  rules.forEach(function (rule) {
    list.appendChild(buildRuleItem(rule, view));
  });
  card.classList.remove("hide");
}

function buildRuleItem(rule, view) {
  var li = document.createElement("li");
  li.className = "engine-rule";
  li.setAttribute("data-rule-id", String(rule.ruleId || ""));

  var head = document.createElement("div");
  head.className = "engine-rule-head";

  // 闸门规则（阶段 2）：页面没有突破入口，徽章 / 突破行都不能再写「可突破」。
  // 优先看规则自己的 lockType；旧数据 / 测试夹具没带 lockType 时，退回「闸门页上的 BLOCK 规则」。
  var gateHere = !!(view && view.gate) && rule.state === "BLOCK";
  var isGateRule = rule.lockType === "GATE" || gateHere;

  var overrideMode = (rule.override && rule.override.mode) || "open";
  var badge = document.createElement("span");
  if (isGateRule) {
    badge.className = "engine-badge is-gate";
    badge.textContent = et("engineRuleGateBadge", null, "倒计时闸门");
  } else {
    badge.className = "engine-badge" + (overrideMode === "locked" ? " is-locked" : "");
    badge.textContent = overrideMode === "locked"
      ? et("engineRuleOverrideLocked", null, "不可突破")
      : overrideMode === "reason"
        ? et("engineRuleOverrideReason", null, "需原因")
        : et("engineRuleOverrideOpen", null, "可突破");
  }
  head.appendChild(badge);

  var name = document.createElement("span");
  name.className = "engine-rule-name";
  name.textContent = rule.ruleName || rule.ruleId || "";
  head.appendChild(name);

  var state = document.createElement("span");
  state.className = "engine-rule-state";
  state.textContent = engineRuleStateText(rule);
  head.appendChild(state);
  li.appendChild(head);

  var meta = [];
  if (rule.state === "BLOCK") {
    // 单条规则时页面顶部已经写了自然解锁，规则行里不再重复；多条规则才逐条标。
    var multi = ((view && view.rules) || []).length > 1;
    if (gateHere) {
      // 闸门页：等够倒计时就能继续，既不是「不会自动解除」，也没有「突破」这回事。
      var waitSecs = Math.max(0, Math.round(Number(view.gate.seconds) || 0));
      meta.push(et("engineRuleGateLine", [String(waitSecs)], "等够 " + waitSecs + " 秒自动可以继续"));
    } else if (rule.naturalUnlockAt && multi) {
      var when = engineClock(rule.naturalUnlockAt) + " / " + engineDuration(Number(rule.naturalUnlockAt) - Date.now());
      meta.push(et("engineRuleNatural", [when], "自动解除：" + engineClock(rule.naturalUnlockAt) + "（还有 " + engineDuration(Number(rule.naturalUnlockAt) - Date.now()) + "）"));
    } else if (!rule.naturalUnlockAt) {
      meta.push(et("engineRuleNoNatural", null, "不会自动解除"));
    }
  }

  var unlock = rule.unlock || null;
  if (unlock && unlock.enabled && Array.isArray(unlock.methods) && unlock.methods.length) {
    var methodText = unlock.methods.map(engineMethodName).join(" · ");
    meta.push(et("engineRuleUnlock", [methodText], "提前解锁：" + methodText));
    if (typeof unlock.remainingToday === "number") {
      meta.push(et("engineRuleRemaining", [String(unlock.remainingToday)], "今日剩余 " + unlock.remainingToday + " 次"));
    }
  } else {
    meta.push(et("engineRuleUnlockNone", null, "无提前解锁"));
  }

  if (rule.state === "BLOCK" && !gateHere) {
    // 多条规则档位可能不同（页面级取最严）；逐条标出这一条自己的突破档位。
    // 闸门页在这一行位置已经换成「等够 N 秒自动可以继续」，不再写突破档位。
    var ov = rule.override || {};
    if (ov.mode === "locked") {
      meta.push(et("engineRuleOverrideLockedLine", null, "突破：不可突破"));
    } else if (ov.mode === "reason") {
      var minChars = Math.max(0, Number(ov.reasonMinChars) || 0);
      meta.push(minChars > 0
        ? et("engineRuleOverrideReasonLine", [String(minChars)], "突破：需填写原因（≥ " + minChars + " 字）")
        : et("engineRuleOverrideReasonLineAny", null, "突破：需填写原因"));
    } else {
      meta.push(et("engineRuleOverrideOpenLine", null, "突破：可直接打开"));
    }
  }

  meta.forEach(function (line) {
    var p = document.createElement("div");
    p.className = "engine-rule-meta";
    p.textContent = line;
    li.appendChild(p);
  });
  return li;
}

function renderEngineAnomaly(view) {
  var el = engineEl("engine-anomaly");
  if (!el) return;
  var anomaly = view && (view.anomaly || (view.decision === "TIME_ANOMALY" ? {} : null));
  el.textContent = "";
  if (!anomaly) {
    el.classList.add("hide");
    return;
  }
  var text = document.createElement("p");
  text.className = "engine-alert-text";
  // 标题已经写了「系统时间异常」，这里只放一句指引。
  text.textContent = et("engineAnomalyHint", null, "校正系统时间后重新检测");
  var recheck = engineBtn(et("engineRecheck", null, "重新检测"), "bs", "engine-btn");
  recheck.addEventListener("click", engineRecheck);
  el.appendChild(text);
  el.appendChild(recheck);
  el.classList.remove("hide");
}

async function engineRecheck() {
  var el = engineEl("engine-anomaly");
  var btn = el ? el.querySelector("button") : null;
  if (btn) btn.disabled = true;
  engineClearInline();
  var res = await engineSend("ENGINE_REQUEST_STATUS", { id: E.reqId });
  if (res && res.ok !== false && res.view) {
    applyView(res.view);
    return;
  }
  if (btn) btn.disabled = false;
  engineInline(et("engineRecheckFailed", null, "重新检测失败，请稍后再试。"));
}

function renderNaturalLine() {
  var sub = engineEl("engine-sub");
  if (!sub) return;
  var view = E.view;
  var text = "";
  // 闸门页不承诺「自然解锁」：等满倒计时就能继续，副标题留给闸门卡，不在这里编时间。
  if (view && view.gate && view.decision !== "ALLOW") {
    sub.textContent = "";
    sub.classList.add("hide");
    return;
  }
  if (view && view.decision !== "ALLOW" && view.mode !== "actions") {
    if (view.decision === "TIME_ANOMALY" || view.anomaly) {
      // 时间不可信，不承诺自动解除（自然解锁时间必须为空，见契约 §2.6）。
      text = "";
    } else if (view.naturalUnlockAt && Number(view.naturalUnlockAt) > Date.now()) {
      var left = engineDuration(Number(view.naturalUnlockAt) - Date.now());
      var clock = engineClock(view.naturalUnlockAt);
      text = et("engineNaturalIn", [clock + " " + left], "自然解锁：" + clock + "（还有 " + left + "）");
    } else if (view.naturalUnlockAt) {
      text = et("engineNaturalDue", null, "自然解锁时间已到，正在刷新…");
    } else {
      text = et("engineNaturalNever", null, "不会自动解除");
    }
  }
  sub.textContent = text;
  sub.classList.toggle("hide", !text);
}

function startNaturalTick() {
  stopNaturalTick();
  renderNaturalLine();
  E.tickTimer = setInterval(renderNaturalLine, 1000);
}

function renderEngineOverride(view) {
  var card = engineEl("engine-override-card");
  var body = engineEl("engine-override-body");
  if (!card || !body) return;
  body.textContent = "";
  var titleEl = engineEl("engine-override-title");
  if (titleEl) titleEl.textContent = et("engineOverrideTitle", null, "突破限制");
  // 时间异常 / 非拦截页 / 已突破 / 闸门页：不出现突破入口（fail-closed）。
  if (!view || view.decision !== "NORMAL_BLOCK" || view.overrideApplied || view.gate) {
    card.classList.add("hide");
    return;
  }
  if (!view.overrideAllowed || view.overrideMode === "locked") {
    body.appendChild(engineP("engine-override-denied", et("engineOverrideDenied", null, "这条规则不允许突破限制。")));
    body.appendChild(engineP("engine-override-denied-hint", et("engineOverrideDeniedHint", null, "可以等自然解锁，或用密码提前解锁。")));
    card.classList.remove("hide");
    return;
  }
  if (view.overrideRequireReason) {
    var min = Math.max(0, Number(view.overrideReasonMinChars) || 0);
    var input = document.createElement("textarea");
    input.className = "engine-input engine-textarea";
    input.id = "engine-override-reason";
    input.rows = 3;
    input.maxLength = 500;
    input.placeholder = et("engineOverrideReasonPlaceholder", null, "例如：我需要查资料…");
    body.appendChild(input);

    var meta = document.createElement("div");
    meta.className = "engine-reason-meta";
    var counter = document.createElement("span");
    counter.id = "engine-override-count";
    var need = document.createElement("span");
    need.id = "engine-override-need";
    need.textContent = et("engineReasonMin", [String(min)], "至少 " + min + " 个字");
    meta.appendChild(counter);
    meta.appendChild(need);
    body.appendChild(meta);

    var err = document.createElement("p");
    err.className = "engine-inline hide";
    err.id = "engine-override-error";
    body.appendChild(err);

    var submit = engineBtn(et("engineOverrideReasonBtn", null, "提交原因并打开"), "bp", "engine-btn");
    submit.id = "engine-override-btn";
    body.appendChild(submit);

    var sync = function () {
      var n = input.value.trim().length;
      counter.textContent = et("engineReasonProgress", [String(n), String(min)], n + "/" + min);
      if (n >= min) err.classList.add("hide");
    };
    input.addEventListener("input", sync);
    submit.addEventListener("click", function () {
      var text = input.value.trim();
      if (text.length < min) {
        err.textContent = et("engineReasonTooShort", [String(min)], "原因至少需要 " + min + " 个字。");
        err.classList.remove("hide");
        return;
      }
      err.classList.add("hide");
      input.disabled = true;
      submit.disabled = true;
      submitEngineOverride(text, submit);
    });
    sync();
    try { input.focus(); } catch (_) {}
  } else {
    var btn = engineBtn(et("engineOverrideBtn", null, "突破限制并打开"), "bp", "engine-btn");
    btn.id = "engine-override-btn";
    btn.addEventListener("click", function () {
      btn.disabled = true;
      submitEngineOverride("", btn);
    });
    body.appendChild(btn);
    body.appendChild(engineP("engine-override-hint", et("engineOverrideHint", null, "这次突破会记录在日志里。")));
  }
  card.classList.remove("hide");
}

function engineHideOverride() {
  var card = engineEl("engine-override-card");
  var body = engineEl("engine-override-body");
  if (body) body.textContent = "";
  if (card) card.classList.add("hide");
}

// ── 闸门卡：等 N 秒 → 出现「继续」 ─────────────────────────────────────────
// endsAt 由 SW 固定（轮询重算也不会往后推），页面只负责走秒 / 进度。
function renderEngineGate(view) {
  var card = engineEl("engine-gate-card");
  var body = engineEl("engine-gate-body");
  if (!card || !body) return;
  stopGateTick();
  body.textContent = "";
  var gate = view && view.gate;
  if (!gate) {
    card.classList.add("hide");
    return;
  }
  var title = engineEl("engine-gate-title");
  if (title) title.textContent = et("engineGateCardTitle", null, "请稍等");

  var endsAt = Number(gate.endsAt) || 0;
  var totalSecs = Math.max(1, Number(gate.seconds) || 1);
  var startAt = endsAt - totalSecs * 1000;
  var digits = gate.showDigits !== false;

  var countEl = null;
  var barEl = null;
  if (digits) {
    countEl = document.createElement("div");
    countEl.className = "engine-gate-count";
    countEl.id = "engine-gate-count";
    body.appendChild(countEl);
    body.appendChild(engineP("engine-gate-unit", et("engineGateDigitsHint", null, "秒后可以继续")));
  } else {
    var waitEl = document.createElement("div");
    waitEl.className = "engine-gate-wait";
    waitEl.id = "engine-gate-wait";
    waitEl.textContent = et("engineGateWaiting", null, "请稍候…");
    body.appendChild(waitEl);
    var progress = document.createElement("div");
    progress.className = "engine-gate-progress";
    progress.id = "engine-gate-progress";
    barEl = document.createElement("div");
    barEl.className = "engine-gate-bar";
    barEl.id = "engine-gate-bar";
    progress.appendChild(barEl);
    body.appendChild(progress);
  }

  var cont = engineBtn(et("engineGateContinue", null, "继续"), "bp", "engine-btn");
  cont.id = "engine-gate-continue";
  cont.classList.add("hide");
  cont.addEventListener("click", function () {
    if (cont.disabled) return;
    cont.disabled = true;
    engineOpen("");
  });
  body.appendChild(cont);

  function tick() {
    var t = Date.now();
    var leftMs = endsAt - t;
    if (countEl) countEl.textContent = String(Math.max(0, Math.ceil(leftMs / 1000)));
    if (barEl) {
      var span = Math.max(1, endsAt - startAt);
      var pct = Math.max(0, Math.min(1, (t - startAt) / span));
      barEl.style.width = (pct * 100).toFixed(1) + "%";
    }
    if (leftMs <= 0) {
      stopGateTick();
      if (countEl) countEl.textContent = "0";
      if (barEl) barEl.style.width = "100%";
      cont.classList.remove("hide");
    }
  }
  tick();
  if (endsAt > Date.now()) E.gateTimer = setInterval(tick, 250);
  card.classList.remove("hide");
}

function engineHideGate() {
  stopGateTick();
  var card = engineEl("engine-gate-card");
  var body = engineEl("engine-gate-body");
  if (body) body.textContent = "";
  if (card) card.classList.add("hide");
}

function engineOverrideError(res) {
  var code = String((res && res.error) || "");
  if (code === "reasonTooShort") {
    var min = Math.max(0, Number(res && res.minChars) || 0);
    return et("engineReasonTooShort", [String(min)], "原因至少需要 " + min + " 个字。");
  }
  if (code === "OVERRIDE_NOT_ALLOWED") {
    return et("engineOverrideNotAllowed", null, "这条规则不允许突破限制。");
  }
  return et("engineOverrideFailed", null, "突破失败，请重试。");
}

async function submitEngineOverride(reason, btn) {
  if (!E.view || E.pending || E.opened || E.closing) return;
  if (btn) btn.disabled = true;
  E.pending = true;
  engineClearInline();
  engineClearNote();
  var res = await engineSend("ENGINE_OVERRIDE", { id: E.reqId, reason: reason || "" });
  E.pending = false;
  if (!res || res.ok === false) {
    if (btn) btn.disabled = false;
    engineInline(engineOverrideError(res));
    return;
  }
  // 成功后先拿 ENGINE_OVERRIDE 返回的 view：有动作步骤走动作页，否则直接 ENGINE_OPEN。
  E.overrideReason = reason || "";
  if (res.view) applyView(res.view);
  var view = res.view || E.view || {};
  var steps = (view.actions && Array.isArray(view.actions.steps))
    ? view.actions.steps
    : ((res.actions && Array.isArray(res.actions.steps)) ? res.actions.steps : []);
  if (view.mode === "actions" && steps.length) return;
  engineNote(et("engineOverrideSuccess", null, "已允许本次突破，正在继续…"));
  await engineOpen(reason || "");
}

function engineUnlockRules(view) {
  var per = view && view.unlock && Array.isArray(view.unlock.perRule) ? view.unlock.perRule : [];
  return per.filter(function (item) {
    return item && item.unlock && item.unlock.enabled &&
      Array.isArray(item.unlock.methods) && item.unlock.methods.length;
  });
}

function engineRemainingOf(item) {
  var u = item && item.unlock;
  return u && typeof u.remainingToday === "number" ? Number(u.remainingToday) : null;
}

function renderEngineUnlock(view) {
  var card = engineEl("engine-unlock-card");
  var body = engineEl("engine-unlock-body");
  if (!card || !body) return;
  // 时间异常 fail-closed：不提供提前解锁（解锁也不生效，只会白扣次数）。
  // 闸门页同样不显示：等够时间本来就放行（规格 §0.6 / §5）。
  if (view && (view.decision === "TIME_ANOMALY" || view.gate)) {
    engineHideUnlock();
    return;
  }
  body.textContent = "";
  var title = engineEl("engine-unlock-title");
  if (title) title.textContent = et("engineUnlockTitle", null, "提前解锁");

  var u = (view && view.unlock) || {};
  var methods = Array.isArray(u.methods)
    ? u.methods.filter(function (m) { return ["password", "payment_mock", "timed_exemption", "admin"].indexOf(m) >= 0; })
    : [];
  var rules = engineUnlockRules(view);
  var remaining = typeof u.remainingToday === "number" ? u.remainingToday : null;
  var perRemaining = rules.map(engineRemainingOf).filter(function (x) { return x != null; });
  var noneLeft = rules.length > 0 && perRemaining.length === rules.length &&
    perRemaining.every(function (x) { return x <= 0; });

  if (!methods.length || !rules.length) {
    body.appendChild(engineP("engine-unlock-none", et("engineUnlockNoMethods", null, "没有提前解锁。")));
    card.classList.remove("hide");
    return;
  }
  if (noneLeft) {
    body.appendChild(engineP("engine-unlock-usedup", et("engineUnlockUsedUpAll", null, "今日次数已用完。")));
  } else if (remaining !== null && rules.length <= 1) {
    // 多条规则时页面级只给最小值会与逐条按钮矛盾，改为在每个规则下面单独标剩余次数。
    body.appendChild(engineP("engine-unlock-remaining", et("engineUnlockRemaining", [String(remaining)], "今日剩余 " + remaining + " 次。")));
  }

  ["password", "payment_mock", "timed_exemption", "admin"].forEach(function (method) {
    if (methods.indexOf(method) < 0) return;
    var candidates = rules.filter(function (item) {
      return (item.unlock.methods || []).indexOf(method) >= 0;
    });
    if (!candidates.length) return;
    if (method === "admin") {
      body.appendChild(engineP("engine-unlock-admin", et("engineUnlockAdmin", null, "管理员豁免需在管理端完成。")));
      return;
    }
    candidates.forEach(function (item) {
      // 规则名 / 剩余次数按「有几条规则」展示，不按「同一方式有几个候选」——
      // A 用密码、B 用限时豁免时也必须能分清各自次数。
      body.appendChild(buildUnlockControl(item, method, rules.length > 1, noneLeft));
    });
  });

  card.classList.remove("hide");
}

function engineHideUnlock() {
  var card = engineEl("engine-unlock-card");
  var body = engineEl("engine-unlock-body");
  if (body) body.textContent = "";
  if (card) card.classList.add("hide");
}

function buildUnlockControl(rule, method, showName, hideUsedUp) {
  var wrap = document.createElement("div");
  wrap.className = "engine-unlock-rule";
  if (showName) {
    var name = document.createElement("p");
    name.className = "engine-unlock-name";
    name.textContent = rule.ruleName || rule.ruleId || "";
    wrap.appendChild(name);
  }
  var unlock = rule.unlock || {};
  var mine = engineRemainingOf(rule);
  var cooldownUntil = Number(unlock.cooldownUntil) > Date.now() ? Number(unlock.cooldownUntil) : 0;
  if (cooldownUntil > 0) wrap.setAttribute("data-cooldown-until", String(cooldownUntil));
  if (mine !== null) wrap.setAttribute("data-remaining", String(mine));
  var disabled = (mine !== null && mine <= 0) || cooldownUntil > 0;
  if (mine !== null && mine <= 0 && !hideUsedUp) {
    wrap.appendChild(engineP("engine-unlock-usedup", et("engineUnlockUsedUp", null, "今日次数已用完。")));
  } else if (showName && mine !== null && mine > 0) {
    wrap.appendChild(engineP("engine-unlock-remaining", et("engineUnlockRemaining", [String(mine)], "今日剩余 " + mine + " 次。")));
  }
  if (cooldownUntil > 0) {
    var left = engineDuration(cooldownUntil - Date.now());
    wrap.appendChild(engineP("engine-unlock-cooldown", et("engineUnlockCooldown", [left], "冷却中：还有 " + left)));
  }

  if (method === "password") {
    var row = document.createElement("div");
    row.className = "engine-fields";
    var input = document.createElement("input");
    input.type = "password";
    input.className = "engine-input";
    input.autocomplete = "off";
    input.placeholder = et("engineUnlockPasswordPlaceholder", null, "输入解锁密码");
    input.disabled = disabled;
    var submit = engineBtn(et("engineUnlockPasswordBtn", null, "验证密码解锁"), "bp");
    submit.disabled = disabled;
    var run = function () {
      var value = input.value;
      if (!value) {
        engineInline(et("engineUnlockNeedPassword", null, "请先输入密码。"));
        try { input.focus(); } catch (_) {}
        return;
      }
      doEngineUnlock(rule.ruleId, "password", { password: value }, submit);
    };
    submit.addEventListener("click", run);
    input.addEventListener("keydown", function (ev) {
      if (ev.key === "Enter") {
        ev.preventDefault();
        run();
      }
    });
    row.appendChild(input);
    row.appendChild(submit);
    wrap.appendChild(row);
    return wrap;
  }

  if (method === "payment_mock") {
    var payBtn = engineBtn(et("engineUnlockPaymentBtn", null, "模拟缴费解锁"), "bs");
    payBtn.disabled = disabled;
    payBtn.addEventListener("click", function () {
      doEngineUnlock(rule.ruleId, "payment_mock", { mockApproved: true }, payBtn);
    });
    wrap.appendChild(payBtn);
    wrap.appendChild(engineP("engine-unlock-payhint", et("engineUnlockPaymentHint", null, "模拟缴费，不会真实扣款。")));
    return wrap;
  }

  // timed_exemption
  var mins = Number(unlock.exemptionMins) || 0;
  var label = mins > 0
    ? et("engineUnlockTimedBtn", [String(mins)], "限时豁免 " + mins + " 分钟")
    : et("engineUnlockTimedBtnNoMins", null, "限时豁免");
  var timedBtn = engineBtn(label, "bs");
  timedBtn.disabled = disabled;
  timedBtn.addEventListener("click", function () {
    doEngineUnlock(rule.ruleId, "timed_exemption", {}, timedBtn);
  });
  wrap.appendChild(timedBtn);
  if (mins > 0) {
    wrap.appendChild(engineP("engine-unlock-timedhint", et("engineUnlockTimedHint", [String(mins)], "最长 " + mins + " 分钟。")));
  }
  return wrap;
}

function engineUnlockError(res) {
  var code = String((res && res.error) || "");
  if (code === "BAD_CREDENTIAL") return et("engineUnlockBadPassword", null, "密码不正确，请重试。");
  if (code === "TIME_ANOMALY") return et("engineUnlockAnomaly", null, "系统时间异常，暂时不能解锁。");
  if (code === "NOT_LOCKED") return et("engineUnlockNotLocked", null, "当前已放行，无需解锁。");
  if (code === "DAILY_LIMIT") return et("engineUnlockDailyLimit", null, "今日次数已用完。");
  if (code === "COOLDOWN") {
    var wait = res && res.retryAt ? engineDuration(Number(res.retryAt) - Date.now()) : "";
    return wait
      ? et("engineUnlockCooldown", [wait], "冷却中：还有 " + wait)
      : et("engineUnlockCooldownUnknown", null, "冷却中，请稍后重试。");
  }
  if (code === "PAYMENT_CANCELLED") return et("engineUnlockPaymentCancelled", null, "缴费未完成，可以重试。");
  if (code === "UNLOCK_DISABLED" || code === "METHOD_NOT_ALLOWED" || code === "NO_PASSWORD" || code === "DISABLED") {
    return et("engineUnlockDisabled", null, "该解锁方式不可用。");
  }
  return et("engineUnlockFailed", null, "解锁失败，请重试。");
}

async function doEngineUnlock(ruleId, method, extra, btn) {
  if (!E.view || E.pending || E.opened || E.closing) return;
  if (btn) btn.disabled = true;
  E.pending = true;
  engineClearInline();
  engineClearNote();
  var res = await engineSend("ENGINE_UNLOCK", Object.assign({ id: E.reqId, ruleId: ruleId, method: method }, extra || {}));
  E.pending = false;
  if (!res || res.ok === false) {
    if (btn) btn.disabled = false;
    engineInline(engineUnlockError(res));
    return;
  }
  if (res.view) {
    applyView(res.view);
    // TIME_ANOMALY 是 fail-closed：unlock 可能已被记录，但 view 仍是拦截 —— 别让用户
    // 点了密码却看不到任何反馈。
    if (res.view.decision && res.view.decision !== "ALLOW") {
      engineInline(et("engineUnlockStillBlocked", null, "已解锁，但仍被拦截。"));
    }
    return;
  }
  engineNote(et("engineUnlockSuccess", null, "解锁成功，正在继续…"));
  await engineRefreshStatus();
}

// ── 动作区：倒计时 → 原因 → ENGINE_OPEN ────────────────────────────────────
function normalizeEngineActions(actions) {
  var a = actions || {};
  var steps = [];
  if (Array.isArray(a.steps) && a.steps.length) {
    a.steps.forEach(function (step) {
      if (!step) return;
      if (step.kind === "countdown") {
        steps.push({ kind: "countdown", seconds: Math.max(0, Math.round(Number(step.seconds) || 0)) });
      } else if (step.kind === "reason") {
        steps.push({ kind: "reason", minChars: Math.max(0, Math.round(Number(step.minChars) || 0)) });
      }
    });
  } else {
    if (Number(a.countdownSeconds) > 0) {
      steps.push({ kind: "countdown", seconds: Math.max(0, Math.round(Number(a.countdownSeconds) || 0)) });
    }
    if (a.requireReason) {
      steps.push({ kind: "reason", minChars: Math.max(0, Math.round(Number(a.reasonMinChars) || 0)) });
    }
  }
  return steps.filter(function (step) {
    return step.kind !== "countdown" || step.seconds > 0;
  });
}

function startActions(actions) {
  if (!E.view || E.opened || E.closing) return;
  stopPolling();
  stopNaturalTick();
  stopActions();
  E.actions = normalizeEngineActions(actions);
  var card = engineEl("engine-actions-card");
  var body = engineEl("engine-actions-body");
  if (!card || !body) {
    engineOpen("");
    return;
  }
  var title = engineEl("engine-actions-title");
  if (title) title.textContent = et("engineActionsTitle", null, "完成以下步骤后继续");
  card.classList.remove("hide");
  body.textContent = "";
  if (!E.actions.length) {
    engineOpen("");
    return;
  }
  runActionStep(0);
}

function stopActions() {
  stopCountdown();
  E.actions = [];
  var body = engineEl("engine-actions-body");
  if (body) body.textContent = "";
  var card = engineEl("engine-actions-card");
  if (card) card.classList.add("hide");
}

function runActionStep(index) {
  if (!E.view || E.opened || E.closing) return;
  if (index >= E.actions.length) {
    engineOpen("");
    return;
  }
  var step = E.actions[index];
  if (!step) {
    runActionStep(index + 1);
    return;
  }
  if (step.kind === "countdown") renderCountdownStep(step, index);
  else renderReasonStep(step, index);
}

function renderCountdownStep(step, index) {
  var body = engineEl("engine-actions-body");
  if (!body) {
    engineOpen("");
    return;
  }
  stopCountdown();
  body.textContent = "";
  var total = Math.max(1, Math.round(Number(step.seconds) || 1));
  var endAt = Date.now() + total * 1000;

  var count = document.createElement("div");
  count.className = "engine-count";
  count.id = "engine-countdown";
  var hint = engineP("engine-countdown-hint", et("engineCountdownHint", null, "倒计时结束后继续"));

  var buttons = document.createElement("div");
  buttons.className = "engine-actions-buttons";
  var cancel = engineBtn(et("engineCancel", null, "取消并关闭"), "bs");
  cancel.id = "engine-actions-cancel";
  cancel.addEventListener("click", function () { exitPage(); });
  buttons.appendChild(cancel);

  body.appendChild(count);
  body.appendChild(hint);
  body.appendChild(buttons);

  function tick() {
    var left = Math.max(0, Math.ceil((endAt - Date.now()) / 1000));
    count.textContent = et("engineCountdown", [String(left)], "还有 " + left + " 秒");
    if (left <= 0) {
      stopCountdown();
      runActionStep(index + 1);
    }
  }
  tick();
  E.cdTimer = setInterval(tick, 250);
}

function renderReasonStep(step, index) {
  var body = engineEl("engine-actions-body");
  if (!body) {
    engineOpen("");
    return;
  }
  stopCountdown();
  body.textContent = "";
  var min = Math.max(0, Math.round(Number(step.minChars) || 0));

  body.appendChild(engineP("engine-reason-title", et("engineReasonTitle", [String(min)], "填写原因后继续")));

  var input = document.createElement("textarea");
  input.className = "engine-input engine-textarea";
  input.id = "engine-reason-input";
  input.rows = 3;
  input.maxLength = 500;
  input.placeholder = et("engineReasonPlaceholder", null, "例如：我需要查资料…");
  body.appendChild(input);

  var meta = document.createElement("div");
  meta.className = "engine-reason-meta";
  var counter = document.createElement("span");
  counter.id = "engine-reason-count";
  var need = document.createElement("span");
  need.textContent = et("engineReasonMin", [String(min)], "至少 " + min + " 个字");
  meta.appendChild(counter);
  meta.appendChild(need);
  body.appendChild(meta);

  var err = document.createElement("p");
  err.className = "engine-inline hide";
  err.id = "engine-reason-error";
  body.appendChild(err);

  var buttons = document.createElement("div");
  buttons.className = "engine-actions-buttons";
  var submit = engineBtn(et("engineReasonBtn", null, "继续"), "bp");
  submit.id = "engine-reason-submit";
  var cancel = engineBtn(et("engineCancel", null, "取消并关闭"), "bs");
  cancel.addEventListener("click", function () { exitPage(); });
  buttons.appendChild(submit);
  buttons.appendChild(cancel);
  body.appendChild(buttons);

  function sync() {
    var n = input.value.trim().length;
    counter.textContent = et("engineReasonProgress", [String(n), String(min)], n + "/" + min);
    // 补够字数就把上一次的校验错误收掉（再点提交也会重新校验）。
    if (n >= min) err.classList.add("hide");
    // 刻意不 disable 提交：原因不足时点下去要给内联错误（契约 §4.4「校验失败 → 内联错误 + 可重试」），
    // 沉一个灰按钮用户不知道差在哪。
  }
  input.addEventListener("input", sync);
  submit.addEventListener("click", function () {
    var text = input.value.trim();
    if (text.length < min) {
      err.textContent = et("engineReasonTooShort", [String(min)], "原因至少需要 " + min + " 个字。");
      err.classList.remove("hide");
      return;
    }
    err.classList.add("hide");
    input.disabled = true;
    submit.disabled = true;
    engineOpen(text);
  });

  sync();
  try { input.focus(); } catch (_) {}
}

function reenableActionControls() {
  var body = engineEl("engine-actions-body");
  if (!body) return;
  body.querySelectorAll("button, textarea, input").forEach(function (el) {
    el.disabled = false;
  });
  var input = body.querySelector("textarea");
  if (input) {
    try { input.dispatchEvent(new Event("input")); } catch (_) {}
  }
}

async function engineOpen(reason) {
  if (!E.view || E.opened || E.closing) return;
  // 突破后走动作页时，原因要在倒计时结束后仍能带进 ENGINE_OPEN（主机侧还要校验字数）。
  if (!reason) reason = E.overrideReason || "";
  E.opened = true;
  E.lastReason = reason || "";
  stopPolling();
  stopNaturalTick();
  stopCountdown();
  stopUnlockTick();
  engineClearInline();
  engineNote(et("engineOpening", null, "正在继续…"));
  var res = await engineSend("ENGINE_OPEN", { id: E.reqId, reason: E.lastReason });
  if (!res || res.ok === false) {
    // 失败不是终态：恢复按钮，再给一个重试入口。
    E.opened = false;
    engineClearNote();
    if (res && res.error === "gateNotFinished") {
      // 以 SW 的 endsAt 为准（页面时钟可能比 SW 早一点），重启闸门倒计时。
      var retryAt = Number(res.retryAt) || 0;
      if (E.view && E.view.gate && retryAt > 0) {
        E.view.gate = Object.assign({}, E.view.gate, { endsAt: retryAt });
      }
      engineInline(et("engineGateNotFinished", null, "还没到可以继续的时间，请稍候。"));
      renderEngineGate(E.view);
      startPolling();
      return;
    }
    engineInline(et("engineOpenFailed", null, "继续失败，请重试。"));
    if (res && res.error === "blocked") {
      // 判定已变回拦截（自然解锁边界跨过 / 规则被改）：刷新 view，而不是让用户反复点。
      await engineLoadView();
      return;
    }
    reenableActionControls();
    var body = engineEl("engine-actions-body");
    if (body) {
      engineSetVisible("engine-actions-card", true);
      var title = engineEl("engine-actions-title");
      if (title) title.textContent = et("engineActionsTitle", null, "完成以下步骤后继续");
      if (!body.querySelector("#engine-open-retry")) {
        var retry = engineBtn(et("engineOpenRetry", null, "重试打开"), "bp");
        retry.id = "engine-open-retry";
        retry.addEventListener("click", function () { engineOpen(E.lastReason); });
        body.appendChild(retry);
      }
    }
    return;
  }
  engineNote(et("engineOpened", null, "已放行，正在打开页面…"));
  var bodyOk = engineEl("engine-actions-body");
  if (bodyOk) {
    bodyOk.querySelectorAll("button, textarea, input").forEach(function (el) {
      el.disabled = true;
    });
  }
}

// ── 自然解锁轮询：每 15s ENGINE_REQUEST_STATUS ─────────────────────────────
function startPolling() {
  stopPolling();
  E.pollFails = 0;
  E.pollTimer = setInterval(function () {
    enginePoll();
  }, 15000);
}

// 突破档位 / 决策 / 闸门签名：变了才整页重渲染（避免每 15s 冲掉用户输入）。
function engineOverrideSig(view) {
  if (!view) return "";
  return [
    view.decision,
    view.overrideAllowed === true ? "1" : "0",
    view.overrideMode || "",
    view.overrideRequireReason === true ? "1" : "0",
    Number(view.overrideReasonMinChars) || 0,
    view.gate ? "g" + String(Number(view.gate.endsAt) || 0) : "g0",
  ].join("|");
}

async function enginePoll() {
  if (!E.view || E.opened || E.closing || E.pending) return;
  var res = await engineSend("ENGINE_REQUEST_STATUS", { id: E.reqId });
  if (!res || res.ok === false || !res.view) {
    E.pollFails += 1;
    if (E.pollFails >= 2) engineNote(et("enginePollFailed", null, "自动检查失败，稍后重试"));
    return;
  }
  E.pollFails = 0;
  engineClearNote();
  var view = res.view;
  if (view.decision === "ALLOW" || view.mode === "actions") {
    // 自然解锁（或 grant 到期 / 规则被改）后按最新 view 继续：有动作走动作区，没有就直接打开。
    applyView(view);
    return;
  }
  // 决策 / 突破档位变了（可突破 ↔ 不可突破、出现时间异常）要整页重渲染：
  // 标题、突破入口、解锁入口都跟着决策走，只刷新列表会留下旧卡。
  if (E.view && engineOverrideSig(view) !== engineOverrideSig(E.view)) {
    applyView(view);
    return;
  }
  // 仍拦截：只刷新规则列表 / 异常提示 / 自然解锁倒计时，保留用户已填一半的解锁输入。
  var prevUnlock = JSON.stringify((E.view && E.view.unlock) || null);
  E.view = view;
  E.targetUrl = view.targetUrl || E.targetUrl;
  renderEngineRules(view);
  renderEngineAnomaly(view);
  renderNaturalLine();
  // 次数 / 冷却被别的标签页或跨天改变时才重渲染解锁区；正在输入时不抢焦点。
  var nextUnlock = JSON.stringify(view.unlock || null);
  var active = document.activeElement;
  var typing = !!(active && active.closest && active.closest("#engine-unlock-card"));
  if (prevUnlock !== nextUnlock && !typing) renderEngineUnlock(view);
}

// ── 总装 ────────────────────────────────────────────────────────────────────
function applyView(view) {
  if (!view || E.closing) return;
  E.view = view;
  if (view.targetUrl) E.targetUrl = view.targetUrl;
  engineClearInline();
  engineClearNote();
  engineSetVisible("engine-load", false);
  stopActions();

  var title = engineEl("engine-title");
  if (title) title.textContent = engineDecisionTitle(view);

  renderEngineAnomaly(view);
  renderEngineRules(view);

  // 闸门页：只留规则卡（说明被谁拦）+ 闸门卡；突破 / 解锁 / 动作区都不给。
  if (view.gate) {
    engineHideOverride();
    engineHideUnlock();
    stopActions();
    stopNaturalTick();
    stopUnlockTick();
    var gateSub = engineEl("engine-sub");
    if (gateSub) {
      gateSub.textContent = "";
      gateSub.classList.add("hide");
    }
    renderEngineGate(view);
    startPolling();
    return;
  }
  engineHideGate();

  var actionsMode = view.decision === "ALLOW" || view.mode === "actions";
  if (actionsMode) {
    engineHideOverride();
    engineHideUnlock();
    stopPolling();
    stopNaturalTick();
    stopUnlockTick();
    var sub = engineEl("engine-sub");
    if (sub) {
      sub.textContent = "";
      sub.classList.add("hide");
    }
    startActions(view.actions || {});
    return;
  }

  renderEngineOverride(view);
  renderEngineUnlock(view);
  startNaturalTick();
  startPolling();
  startUnlockTick();
}

// ── 模式分流 ────────────────────────────────────────────────────────────────
if (engineMode) {
  engineStart();
} else {
  renderPolicy();
  setupUnlock();
}

})();
