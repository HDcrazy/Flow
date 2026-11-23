// Flow — 规则引擎宿主适配（纯函数）
// 契约：docs/rule-engine-host-protocol.md。SW / dashboard / blocked 共用。
// 只做 URL → 目标、时钟、决策 → 页面视图、异常检测；不做 I/O。
(function (root) {
  "use strict";

  var ENGINE_PROTOCOL = Object.freeze({
    REQUEST_GET: "ENGINE_REQUEST_GET",
    REQUEST_STATUS: "ENGINE_REQUEST_STATUS",
    UNLOCK: "ENGINE_UNLOCK",
    OVERRIDE: "ENGINE_OVERRIDE",
    OVERRIDE_STATS: "ENGINE_OVERRIDE_STATS",
    OPEN: "ENGINE_OPEN",
    CANCEL: "ENGINE_CANCEL",
    ACTIVE: "ENGINE_ACTIVE",
    LOCK_NOW: "ENGINE_LOCK_NOW",
    RULES_LIST: "ENGINE_RULES_LIST",
    RULE_SAVE: "ENGINE_RULE_SAVE",
    RULE_DELETE: "ENGINE_RULE_DELETE",
    RULE_TOGGLE: "ENGINE_RULE_TOGGLE",
    RULE_AUTH: "ENGINE_RULE_AUTH",
    LOG_GET: "ENGINE_LOG_GET",
  });
  root.ENGINE_PROTOCOL = ENGINE_PROTOCOL;

  function engineTargetForUrl(url) {
    var u = String(url || "");
    if (/^file:/i.test(u)) {
      var path = "";
      try {
        path = decodeURIComponent(new URL(u).pathname || "");
      } catch (_) {
        path = u.replace(/^file:\/\//i, "");
      }
      path = root.normalizeFilePattern ? root.normalizeFilePattern(path) : path.replace(/\\/g, "/");
      return { kind: "file", value: path, file: path, url: u, host: "" };
    }
    if (!/^https?:/i.test(u)) return null;
    var host = "";
    try { host = new URL(u).hostname.replace(/^www\./, "").toLowerCase(); } catch (_) { return null; }
    if (!host) return null;
    return { kind: "domain", value: host, host: host, url: u, file: "" };
  }
  root.engineTargetForUrl = engineTargetForUrl;

  function engineRuleList(rawRules) {
    var out = [];
    var list = Array.isArray(rawRules) ? rawRules : [];
    for (var i = 0; i < list.length; i++) {
      var r = list[i];
      if (!r || r.paused) continue;
      if (r.expiresAt && Number(r.expiresAt) <= Date.now()) continue;
      if (typeof root.isEngineV2Rule === "function" && !root.isEngineV2Rule(r)) continue;
      try { out.push(root.normalizeRule(r)); } catch (_) { }
    }
    return out;
  }
  root.engineRuleList = engineRuleList;

  function engineRuleStatus(rule, clock, grants) {
    var t = root.evaluateTimeLayer(rule, clock);
    var now = clock.now();
    var grant = null;
    if (t.state === "BLOCK" && Array.isArray(grants)) {
      for (var i = 0; i < grants.length; i++) {
        var g = grants[i];
        if (g && String(g.ruleId) === String(rule.id) && Number(g.until) > now) { grant = g; break; }
      }
    }
    if (grant) t = Object.assign({}, t, {
      state: "ALLOW",
      reason: "EARLY_UNLOCK",
      // grant 到期后回到 BLOCK：下一切换看 grant.until。
      nextChangeAt: Number(grant.until) || t.nextChangeAt,
    });
    return { time: t, grant: grant };
  }
  root.engineRuleStatus = engineRuleStatus;

  function publicRule(d, grant) {
    var ov = (d && d.override) || {};
    return {
      ruleId: d.ruleId,
      ruleName: d.ruleName,
      timeModel: d.timeModel,
      state: d.state,
      reason: d.reason,
      segmentId: d.segmentId || null,
      lockType: d.lockType || "",
      naturalUnlockAt: d.naturalUnlockAt,
      nextChangeAt: d.nextChangeAt,
      phase: d.phase || null,
      override: {
        mode: ov.mode || "open",
        reasonMinChars: Math.max(0, Number(ov.reasonMinChars) || 0),
      },
      unlock: d.unlock || null,
      anomaly: d.anomaly || null,
      grant: grant || d.grant || null,
    };
  }

  // 突破档位严格度：locked > reason > open。页面级只留最严的一档。
  var OVERRIDE_RANK = { open: 0, reason: 1, locked: 2 };

  // 页面级突破档位：优先用 compose 的 blockPage 字段；没有就从命中明细推导。
  function overrideInfo(page, decision, sourceRules) {
    if (decision && decision.decision === "TIME_ANOMALY") {
      return { allowed: false, mode: "locked", requireReason: false, reasonMinChars: 0 };
    }
    if (page && page.overrideMode) {
      var pm = OVERRIDE_RANK[page.overrideMode] != null ? page.overrideMode : "open";
      return {
        allowed: typeof page.overrideAllowed === "boolean" ? !!page.overrideAllowed : pm !== "locked",
        mode: pm,
        requireReason: typeof page.overrideRequireReason === "boolean"
          ? !!page.overrideRequireReason : pm === "reason",
        reasonMinChars: Math.max(0, Number(page.overrideReasonMinChars) || 0),
      };
    }
    var mode = "open";
    var minChars = 0;
    (sourceRules || []).forEach(function (d) {
      if (!d || d.state !== "BLOCK") return;
      var o = d.override || {};
      var m = OVERRIDE_RANK[o.mode] != null ? o.mode : "open";
      var n = Math.max(0, Number(o.reasonMinChars) || 0);
      if (OVERRIDE_RANK[m] > OVERRIDE_RANK[mode] || (m === mode && m === "reason" && n > minChars)) {
        mode = m;
        if (m === "reason") minChars = n;
      }
    });
    return {
      allowed: mode !== "locked",
      mode: mode,
      requireReason: mode === "reason",
      reasonMinChars: mode === "reason" ? minChars : 0,
    };
  }

  // 闸门（lockType=GATE）页面模型：秒数 / 是否显示数字 / 到点时间 / 命中规则。
  // compose 只在「全部命中 BLOCK 规则都是 GATE」时给 page.gate；混合页面为 null（真锁优先）。
  function publicGate(gate) {
    if (!gate || typeof gate !== "object") return null;
    var seconds = Number(gate.seconds);
    var endsAt = Number(gate.endsAt);
    if (!isFinite(seconds) || seconds < 0 || !isFinite(endsAt)) return null;
    // passes：等满之后要写的免计时状态（stay 会话 / once 当天标记）；every 模式为空。
    var passes = [];
    if (Array.isArray(gate.passes)) {
      gate.passes.forEach(function (p) {
        if (!p || (p.mode !== "stay" && p.mode !== "once")) return;
        passes.push({ ruleId: String(p.ruleId), mode: p.mode, family: String(p.family || "") });
      });
    }
    return {
      seconds: seconds,
      showDigits: gate.showDigits !== false,
      endsAt: endsAt,
      ruleIds: Array.isArray(gate.ruleIds) ? gate.ruleIds.map(String) : [],
      passes: passes,
    };
  }
  root.enginePublicGate = publicGate;

  function engineDecisionView(decision, opts) {
    opts = opts || {};
    if (!decision) return null;
    var page = decision.blockPage || (root.makeBlockPageModel ? root.makeBlockPageModel(decision) : null);
    var sourceRules = (page && page.rules) ? page.rules : (decision.matched || []);
    var rules = sourceRules.map(function (d) { return publicRule(d, d.grant); });
    var ov = overrideInfo(page, decision, sourceRules);
    var mode = opts.mode || (decision.decision === "ALLOW" ? "actions" : "block");
    return {
      id: decision.requestId,
      requestId: decision.requestId,
      decision: decision.decision,
      now: decision.now,
      target: decision.target,
      targetUrl: opts.targetUrl || "",
      mode: mode,
      overrideAllowed: ov.allowed,
      overrideMode: ov.mode,
      overrideRequireReason: ov.requireReason,
      overrideReasonMinChars: ov.reasonMinChars,
      overrideApplied: decision.overrideApplied === true,
      // 闸门页面：倒计时到 endsAt 后才能「继续」；不存在时保持阶段 1 行为。
      gate: publicGate(page && page.gate),
      anomaly: decision.anomaly || null,
      actions: decision.actions || { countdownSeconds: 0, requireReason: false, reasonMinChars: 0, steps: [] },
      rules: rules,
      blockingRuleIds: page ? page.blockingRuleIds : (decision.blocking || []).map(function (d) { return d.ruleId; }),
      naturalUnlockAt: page ? page.naturalUnlockAt : null,
      unlock: page ? page.unlock : { enabled: false, methods: [], remainingToday: 0, perRule: [] },
      log: decision.log || null,
    };
  }
  root.engineDecisionView = engineDecisionView;

  // 系统时间异常检测：回拨 > 2 分钟 / 前进 > 60 分钟，持续 10 分钟。
  function createAnomalyDetector(opts) {
    opts = opts || {};
    var backMs = opts.backMs || 2 * 60 * 1000;
    // 前跳阈值放宽到 12 小时：睡眠唤醒时 performance.now() 可能停走，避免把正常唤醒误判成改时间。
    var forwardMs = opts.forwardMs || 12 * 60 * 60 * 1000;
    var holdMs = opts.holdMs || 10 * 60 * 1000;
    var lastWall = 0;
    var lastMono = 0;
    var anomaly = null;
    return {
      tick: function (wall, mono) {
        if (lastWall && lastMono) {
          var expected = lastWall + (mono - lastMono);
          var delta = wall - expected;
          if (delta < -backMs || delta > forwardMs) {
            anomaly = {
              code: delta < 0 ? "clock_backwards" : "clock_jump",
              expectedAt: expected,
              actualAt: wall,
              detectedAt: wall,
              until: wall + holdMs,
            };
            lastWall = wall;
            lastMono = mono;
            return anomaly;
          }
        }
        lastWall = wall;
        lastMono = mono;
        if (anomaly && wall > anomaly.until) anomaly = null;
        return anomaly;
      },
      get: function (wall) {
        if (anomaly && wall > anomaly.until) anomaly = null;
        return anomaly;
      },
      reset: function () { anomaly = null; lastWall = 0; lastMono = 0; },
    };
  }
  root.createAnomalyDetector = createAnomalyDetector;

  function engineAuthToken() {
    try {
      var b = new Uint8Array(16);
      crypto.getRandomValues(b);
      return Array.from(b).map(function (x) { return x.toString(16).padStart(2, "0"); }).join("");
    } catch (_) {
      return "t" + Date.now().toString(36) + Math.random().toString(36).slice(2);
    }
  }
  root.engineAuthToken = engineAuthToken;

  root.engineRuleSummaryTargets = function (rule) {
    var out = [];
    (rule.targets || []).forEach(function (t) { if (t.label || t.value) out.push(t.label || t.value); });
    return out;
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
