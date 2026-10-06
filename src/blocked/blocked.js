// Flow — Blocked Page
// 显示是哪条规则拦下的 + 拦截原因；唯一动作是关闭本页。
// 刻意不提供任何跳转：没有外链建议、没有直达设置的入口，改规则请自己开插件。
(async function () {

if (typeof initI18n === "function") {
  await initI18n();
}
if (typeof translatePage === "function") {
  translatePage();
}
if (typeof applyTheme === "function") {
  applyTheme();
}

const MSGS = [];
for (var i = 1; i <= 8; i++) {
  MSGS.push({
    h: t_("blockedMsg" + i + "Head"),
    s: t_("blockedMsg" + i + "Sub")
  });
}

const RULE_LABELS = {
  instant: t_("ruleInstantBlock"),
  schedule: t_("ruleScheduleBlock"),
  time_limit: t_("ruleTimeLimitReached"),
  session_limit: t_("ruleSessionLimitReached"),
  manual: t_("ruleManuallyBlocked"),
  tweak: t_("ruleTweakBlocked"),
};

const RULE_DETAIL = {
  instant: t_("ruleDetailInstant"),
  schedule: t_("ruleDetailSchedule"),
  time_limit: t_("ruleDetailTimeLimit"),
  session_limit: t_("ruleDetailSessionLimit"),
  manual: t_("ruleDetailManual"),
  tweak: t_("ruleDetailTweak"),
};

// ── Parse params ──────────────────────────────────────────────────────────────
function safeAtob(str) {
  try {
    return atob(str);
  } catch (e) {
    return str;
  }
}
var qs = new URLSearchParams(window.location.search || "");
var hs = new URLSearchParams((window.location.hash || "").replace(/^#/, ""));
function P(k1, k2) { return qs.get(k1) || qs.get(k2) || hs.get(k1) || hs.get(k2) || ""; }
var rawDomain = P("domain", "d") || "";
var blockedDomain = "";
if (rawDomain) {
  var decoded = safeAtob(rawDomain);
  if (decoded && decoded.includes(".")) {
    blockedDomain = decoded;
  }
}
var reason = P("reason", "r") || "rule";
var limit = Number(P("limit", "l") || 0);

// ── 随机标语（搞笑 / 中性） ───────────────────────────────────────────────────
// 底部格言是固定的一句（data-i18n="motto"），这里不再随机替换。
gSync(["settings"]).then(function (res) {
  var settings = res.settings || {};
  var funnyBlocked = settings.funnyBlocked !== false;
  if (funnyBlocked) {
    var m = MSGS[Math.floor(Math.random() * MSGS.length)];
    document.getElementById("headline").textContent = m.h;
    document.getElementById("sub").textContent = m.s;
  } else {
    setSafeHTML(document.getElementById("headline"), t_("neutralBlockHead"));
    document.getElementById("sub").textContent = t_("neutralBlockSub");
  }
});

// ── Domain pill & bar reason ──────────────────────────────────────────────────
document.getElementById("domain-pill").textContent = blockedDomain || t_("thisSite");
document.getElementById("bar-reason").textContent = RULE_LABELS[reason] || t_("blockRuleActive");

// ── Badge — shows which rule fired + any detail ───────────────────────────────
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

var badge = document.getElementById("badge");
var schedEnd = P("sched_end");
var cooldownEnds = Number(P("cooldown_ends") || 0);

if (reason === "time_limit" && limit > 0) {
  badge.textContent = t_("dailyLimitBadge", [String(Math.round(limit / 60))]);
} else if (reason === "schedule" && schedEnd) {
  badge.textContent = t_("blockedUntil", [formatTime(schedEnd)]);
} else if (reason === "session_limit" && cooldownEnds > 0) {
  function tickCooldown() {
    var diff = Math.max(0, Math.round((cooldownEnds - Date.now()) / 1000));
    if (diff <= 0) {
      badge.textContent = t_("cooldownOver");
      badge.style.color = "var(--accent)";
    } else {
      var m = Math.floor(diff / 60);
      var s = diff % 60;
      badge.textContent = t_("takeABreak", [m + "m " + String(s).padStart(2, "0") + "s"]);
      setTimeout(tickCooldown, 1000);
    }
  }
  tickCooldown();
} else {
  badge.textContent = RULE_LABELS[reason] || t_("blockedByFlow");
}
badge.className = "badge " + (RULE_LABELS[reason] ? reason : "");

// ── Rule detail ───────────────────────────────────────────────────────────────
// 说明句只在能补充信息时才显示：排程拦截的截止时间已经印在 badge 上，
// 再重复一遍反而啰嗦，所以这里统一用通用说明。
var ruleDetail = document.getElementById("rule-detail");
if (ruleDetail) {
  ruleDetail.textContent = RULE_DETAIL[reason] || t_("defaultRuleDetail");
}

// ── 关闭本页 ──────────────────────────────────────────────────────────────────
// 唯一出口就是关掉这个标签页；刻意不做 history.back()（那等于一键回到刚才的
// 分心站点），也不提供跳设置/跳外链的入口。
document.getElementById("btn-close").addEventListener("click", async function () {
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
});

})();
