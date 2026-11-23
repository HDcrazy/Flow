// Flow — 两层状态合成判定（纯函数）
// 契约：docs/rule-engine-contract.md v1.0 §4。主代理统一实现，子代理不得改本文件。
// 依赖：rule-model.js、rule-time.js。无 I/O；所有时间来自注入时钟。
(function (root) {
  "use strict";

  var _seq = 0;

  function nowOf(clock) {
    if (!clock || typeof clock.now !== "function") throw new Error("compose: clock.now required");
    return Number(clock.now());
  }

  function normalizeTarget(target) {
    if (typeof target === "string") return { kind: "domain", value: target };
    var t = target || {};
    return {
      kind: String(t.kind || "domain").toLowerCase(),
      value: String(t.value || t.host || "").toLowerCase(),
      url: t.url ? String(t.url) : "",
    };
  }

  function ensureRule(rule) {
    if (rule && Array.isArray(rule.targets) && rule.unlockConfig && rule.actionConfig) return rule;
    return root.normalizeRule(rule);
  }

  function makeRequestId(now) {
    _seq = (_seq + 1) % 100000;
    return "req_" + now.toString(36) + "_" + _seq.toString(36);
  }

  function grantFor(grants, ruleId, now) {
    if (!grants) return null;
    var list = Array.isArray(grants) ? grants : Object.keys(grants).map(function (k) { return grants[k]; });
    for (var i = 0; i < list.length; i++) {
      var g = list[i];
      if (!g || String(g.ruleId) !== String(ruleId)) continue;
      if (Number(g.until) > now) return g;
    }
    return null;
  }

  function localDateOf(now, clock) {
    try {
      if (typeof root.localDateKey !== "function") return null;
      var tz = clock && typeof clock.timezone === "function" ? clock.timezone() : undefined;
      return root.localDateKey(Number(now), tz);
    } catch (_) { return null; }
  }

  // 阶段 2 运行态：clock.runtime(key) → { date, secs } / { date, count } / { until }
  function clockRuntimeOf(clock, key) {
    if (!clock || typeof clock.runtime !== "function") return null;
    try {
      var v = clock.runtime(key);
      return v && typeof v === "object" ? v : null;
    } catch (_) { return null; }
  }

  var DEFAULT_GATE_SECONDS = 10;

  function gateCfgOf(rule) {
    var c = rule && rule.gate && typeof rule.gate === "object" ? rule.gate : {};
    var seconds = Number(c.seconds);
    if (!isFinite(seconds) || seconds < 1) seconds = DEFAULT_GATE_SECONDS;
    var inc = Number(c.incrementSeconds);
    if (!isFinite(inc) || inc < 0) inc = 0;
    return {
      seconds: seconds,
      incrementSeconds: inc,
      showDigits: c.showDigits !== false,
      reopen: typeof root.normalizeGateReopen === "function"
        ? root.normalizeGateReopen(c.reopen) : "every",
    };
  }

  // 站点分桶的 key：同一规则下百度 / 哔哩哔哩各算各的次数，不再互相叠加。
  function gateScopeKey(ruleId, family) {
    var f = String(family || "");
    return f ? String(ruleId) + "|" + f : String(ruleId);
  }

  // 当天第几次打开命中闸门（缺省 1）；日期不符按 1 处理（运行态按本地日归零）。
  // 先读按站点分桶的 key，没有则回退旧版按规则计数的 key（升级当天的旧计数不清零）。
  function gateOpenCount(ruleId, family, clock, now) {
    var rt = clockRuntimeOf(clock, "gate_" + gateScopeKey(ruleId, family));
    if (!rt && family) rt = clockRuntimeOf(clock, "gate_" + String(ruleId));
    if (!rt) return 1;
    var today = localDateOf(now, clock);
    if (rt.date && today && String(rt.date) !== today) return 1;
    var n = Number(rt.count);
    return isFinite(n) && n >= 1 ? Math.round(n) : 1;
  }

  // 这次打开能不能免掉倒计时：只有 stay / once 两种模式会免。
  //   once → 每个站点每天第一次拦过之后，当天剩下的打开直接放行；
  //   stay → 一直待在这个站点（含子域名）里就保持放行，切出去由 SW 清会话。
  function gatePassOf(rule, family, clock, now) {
    var cfg = gateCfgOf(rule);
    var today = localDateOf(now, clock);
    var fresh = function (v) {
      if (!v || typeof v !== "object") return false;
      if (today && v.date && String(v.date) !== today) return false;
      return true;
    };
    if (cfg.reopen === "once") {
      return fresh(clockRuntimeOf(clock, "gatepass_" + gateScopeKey(rule.id, family)));
    }
    if (cfg.reopen === "stay") {
      var s = clockRuntimeOf(clock, "gatesess_" + String(rule.id));
      return fresh(s) && String(s.family || "") === String(family || "");
    }
    return false;
  }

  // 单条闸门规则第 n 次打开的等待秒数 = base + inc*(n-1)，最少 base。
  function gateWaitOf(detail, clock, now) {
    var cfg = gateCfgOf(detail.rule);
    var opens = detail.gateOpens != null ? Number(detail.gateOpens) : null;
    if (!isFinite(opens) || opens < 1) {
      opens = gateOpenCount(detail.ruleId, detail.gateFamily, clock, now);
    }
    var seconds = cfg.seconds + cfg.incrementSeconds * (opens - 1);
    return { seconds: Math.max(seconds, cfg.seconds), showDigits: cfg.showDigits };
  }

  // 每日解锁次数按本地日归零；冷却仍看上次成功时刻（可跨天）。
  function usageForDay(usage, ruleId, now, clock) {
    if (!usage || typeof usage !== "object") return null;
    var u = usage[ruleId];
    if (u == null) return null;
    if (typeof u === "number") return { count: u, lastSuccessAt: null };
    if (!u || typeof u !== "object") return null;
    var today = localDateOf(now, clock);
    if (today && typeof u.date === "string" && u.date && u.date !== today) {
      return Object.assign({}, u, { count: 0, successCountToday: 0, usedToday: 0 });
    }
    return u;
  }

  function remainingUnlocks(rule, usage, now, clock) {
    if (!rule.unlockConfig || !rule.unlockConfig.enabled) return 0;
    var u = usageForDay(usage, rule.id, now, clock);
    var used = 0;
    if (u) {
      if (typeof u === "number") used = u;
      else if (typeof u.count === "number") used = u.count;
      else if (typeof u.successCountToday === "number") used = u.successCountToday;
    }
    return Math.max(0, Number(rule.unlockConfig.dailyLimit || 0) - used);
  }

  function unlockInfo(rule, usage, now, clock) {
    var cfg = rule.unlockConfig || {};
    var u = usageForDay(usage, rule.id, now, clock) || {};
    var used = 0;
    if (typeof u === "number") used = u;
    else if (typeof u.count === "number") used = u.count;
    else if (typeof u.successCountToday === "number") used = u.successCountToday;
    var lastSuccessAt = 0;
    if (u && typeof u.lastSuccessAt === "number") lastSuccessAt = u.lastSuccessAt;
    var cooldownUntil = lastSuccessAt && cfg.cooldownMins
      ? lastSuccessAt + cfg.cooldownMins * 60000 : 0;
    return {
      enabled: !!cfg.enabled,
      methods: (cfg.methods || []).slice(),
      dailyLimit: Number(cfg.dailyLimit || 0),
      usedToday: used,
      remainingToday: Math.max(0, Number(cfg.dailyLimit || 0) - used),
      cooldownUntil: cooldownUntil > now ? cooldownUntil : 0,
      exemptionMins: Number(cfg.exemptionMins || 0),
      scope: cfg.scope || "segment",
    };
  }

  // 突破档位严格度：locked > reason > open。
  var OVERRIDE_RANK = { open: 0, reason: 1, locked: 2 };

  function overrideOf(rule) {
    var raw = rule && rule.overrideConfig;
    if (raw && (raw.mode === "open" || raw.mode === "reason" || raw.mode === "locked") &&
        typeof raw.reasonMinChars === "number") {
      return { mode: raw.mode, reasonMinChars: Number(raw.reasonMinChars) || 0 };
    }
    if (typeof root.normalizeOverrideConfig === "function") {
      return root.normalizeOverrideConfig(raw, rule);
    }
    return { mode: "open", reasonMinChars: 0 };
  }

  // 多条 BLOCK 规则合并成页面级一档：任一 locked → locked；否则任一 reason → reason。
  function mergeOverrideMode(details) {
    var mode = "open";
    var minChars = 0;
    (details || []).forEach(function (d) {
      if (!d || d.state !== "BLOCK") return;
      var o = d.override || { mode: "open", reasonMinChars: 0 };
      if ((OVERRIDE_RANK[o.mode] || 0) > OVERRIDE_RANK[mode]) mode = o.mode;
      if (o.mode === "reason") minChars = Math.max(minChars, Number(o.reasonMinChars) || 0);
    });
    return { mode: mode, reasonMinChars: mode === "reason" ? minChars : 0 };
  }

  function publicDetail(d) {
    return {
      ruleId: d.ruleId,
      ruleName: d.ruleName,
      lockType: d.lockType || "",
      timeModel: d.timeModel,
      state: d.state,
      reason: d.reason,
      segmentId: d.segmentId,
      naturalUnlockAt: d.naturalUnlockAt,
      nextChangeAt: d.nextChangeAt,
      phase: d.phase || null,
      override: d.override || overrideOf(d.rule),
      unlock: d.unlock,
      anomaly: d.anomaly || null,
      grant: d.grant || null,
    };
  }

  function emptyActionPlan() {
    return { countdownSeconds: 0, reminder: null, steps: [] };
  }

  function mergeActionPlans(details, decision) {
    var active = decision === "ALLOW"
      ? details.filter(function (d) { return d.state === "ALLOW"; })
      : details.filter(function (d) { return d.state === "BLOCK"; });
    if (!active.length) return emptyActionPlan();
    var countdown = 0;
    var reminder = null;
    active.forEach(function (d) {
      var r = d.rule;
      if (!r) return;
      var a = r.actionConfig || {};
      var scope = a.countdownScope || "block";
      var applies = decision === "ALLOW"
        ? (scope === "allow" || scope === "both")
        : (scope === "block" || scope === "both");
      if (applies) countdown = Math.max(countdown, Number(a.countdownSeconds) || 0);
      if (a.reminder && a.reminder.enabled) {
        var before = Number(a.reminder.beforeMins) || 0;
        if (!reminder || before > reminder.beforeMins) reminder = { enabled: true, beforeMins: before };
      }
    });
    var steps = [];
    if (countdown > 0) steps.push({ kind: "countdown", seconds: countdown });
    return {
      countdownSeconds: countdown,
      reminder: reminder,
      steps: steps,
    };
  }

  function makeOpenRequestRecord(input) {
    var decision = input.decision;
    var details = input.details || [];
    var blocking = details.filter(function (d) { return d.state === "BLOCK"; });
    return {
      id: input.requestId,
      ts: input.now,
      target: input.target,
      decision: decision,
      overrideMode: blocking.length ? mergeOverrideMode(blocking).mode : null,
      blockingRuleIds: blocking.map(function (d) { return d.ruleId; }),
      matchedRuleIds: details.map(function (d) { return d.ruleId; }),
      overrideAttempted: false,
      overrideResult: "none",
      pageShownCount: input.pageShown ? 1 : 0,
      finalOutcome: decision === "ALLOW" ? "OPENED" : "BLOCKED",
      anomaly: input.anomaly || null,
      durationMs: 0,
      details: details.map(publicDetail),
      userActions: [],
    };
  }

  // 页面级闸门：所有命中 BLOCK 的规则都是 GATE 才有闸门页；
  // 混合 gate + 非 gate 时真实锁定优先（gate=null）。
  function buildGateModel(decisionObj, clock) {
    var blocking = (decisionObj.details || []).filter(function (d) { return d.state === "BLOCK"; });
    if (!blocking.length) return null;
    for (var i = 0; i < blocking.length; i++) {
      if (blocking[i].lockType !== "GATE") return null;
    }
    var seconds = 0;
    var showDigits = true;
    var ruleIds = [];
    var passes = [];
    blocking.forEach(function (d) {
      var wait = gateWaitOf(d, clock, decisionObj.now);
      seconds = Math.max(seconds, wait.seconds);
      if (!wait.showDigits) showDigits = false;
      ruleIds.push(d.ruleId);
      // 等满之后要写哪种「免计时」状态：stay 写会话、once 写当天通过标记。
      var cfg = gateCfgOf(d.rule);
      if (cfg.reopen === "stay" || cfg.reopen === "once") {
        passes.push({ ruleId: d.ruleId, mode: cfg.reopen, family: d.gateFamily || "" });
      }
    });
    if (!(seconds > 0)) return null;
    return {
      seconds: seconds,
      showDigits: showDigits,
      endsAt: Number(decisionObj.now) + seconds * 1000,
      ruleIds: ruleIds,
      passes: passes,
    };
  }

  function buildBlockPage(decisionObj, clock) {
    var details = decisionObj.details;
    var blocking = details.filter(function (d) { return d.state === "BLOCK"; });
    var merged = mergeOverrideMode(blocking);
    var anomalyPage = decisionObj.decision === "TIME_ANOMALY";
    if (anomalyPage) merged = { mode: "locked", reasonMinChars: 0 };
    var gate = anomalyPage ? null : buildGateModel(decisionObj, clock);
    var naturalUnlockAt = null;
    if (!anomalyPage && blocking.length) {
      // 页面级「自然解锁」= 所有命中 BLOCK 的规则都解除。只看某一条会骗人：
      // 一条 07:00 解除、另一条全天拦时，07:00 整页仍然拦着。
      var ends = blocking.map(function (d) { return d.naturalUnlockAt; });
      naturalUnlockAt = ends.some(function (x) { return x == null; })
        ? null
        : Math.max.apply(null, ends.map(Number));
    }
    var methods = [];
    var remaining = null;
    blocking.forEach(function (d) {
      if (!d.unlock || !d.unlock.enabled) return;
      d.unlock.methods.forEach(function (m) { if (methods.indexOf(m) < 0) methods.push(m); });
      remaining = remaining == null ? d.unlock.remainingToday : Math.min(remaining, d.unlock.remainingToday);
    });
    return {
      requestId: decisionObj.requestId,
      decision: decisionObj.decision,
      target: decisionObj.target,
      now: decisionObj.now,
      // 闸门页不显示突破卡 / 提前解锁卡：等够时间本来就放行（§0.6 / §5）。
      overrideAllowed: !anomalyPage && merged.mode !== "locked" && !gate,
      overrideMode: merged.mode,
      overrideRequireReason: merged.mode === "reason",
      overrideReasonMinChars: merged.reasonMinChars,
      naturalUnlockAt: naturalUnlockAt,
      anomaly: decisionObj.anomaly || null,
      gate: gate,
      unlock: {
        enabled: methods.length > 0,
        methods: methods,
        remainingToday: remaining,
        perRule: blocking.map(function (d) {
          return { ruleId: d.ruleId, ruleName: d.ruleName, unlock: d.unlock };
        }),
      },
      rules: details.map(publicDetail),
      blockingRuleIds: blocking.map(function (d) { return d.ruleId; }),
    };
  }

  function evaluateOpenRequest(opts) {
    opts = opts || {};
    var clock = opts.clock;
    var now = nowOf(clock);
    var anomaly = typeof clock.anomaly === "function" ? clock.anomaly() : null;
    var target = normalizeTarget(opts.target);
    var usage = opts.unlockUsage || {};
    var requestId = opts.requestId || makeRequestId(now);

    var matched = (opts.rules || []).map(ensureRule).filter(function (r) {
      if (r.enabled === false) return false;
      // 内容屏蔽（lockType=CONTENT）不是导航锁：页面照常打开，由内容脚本处理。
      if (String(r.lockType || "").toUpperCase() === "CONTENT") return false;
      // 规则级对象白名单：命中 exception 的对象不属于这条规则，但其它规则照常判。
      return root.ruleAppliesToTarget ? root.ruleAppliesToTarget(r, target)
        : root.ruleMatchesTarget(r, target);
    });

    var details = matched.map(function (rule) {
      var t = root.evaluateTimeLayer(rule, clock);
      // 闸门按「规则 + 站点」分桶：百度 / 哔哩哔哩各算各的打开次数。
      var gateFamily = "";
      if (rule.lockType === "GATE") {
        gateFamily = typeof root.ruleSiteFamily === "function"
          ? root.ruleSiteFamily(rule, target) : "";
        // stay / once：这次打开在免计时状态 → 直接放行，不进闸门页。
        if (t.state === "BLOCK" && gatePassOf(rule, gateFamily, clock, now)) {
          t = Object.assign({}, t, { state: "ALLOW", reason: "GATE_PASS", nextChangeAt: null });
        }
      }
      var grant = null;
      if (t.state === "BLOCK") {
        grant = grantFor(opts.grants, rule.id, now);
        if (grant) {
          // grant 到期后规则会重新 BLOCK，所以「下一切换」是 grant.until，不是本段原结束时间。
          t = Object.assign({}, t, {
            state: "ALLOW",
            reason: "EARLY_UNLOCK",
            nextChangeAt: Number(grant.until) || t.nextChangeAt,
          });
        }
      }
      return {
        ruleId: rule.id,
        ruleName: rule.name,
        lockType: rule.lockType || "",
        timeModel: rule.timeModel,
        state: t.state,
        reason: t.reason,
        segmentId: t.segmentId,
        naturalUnlockAt: t.naturalUnlockAt,
        nextChangeAt: t.nextChangeAt,
        phase: t.phase || null,
        override: overrideOf(rule),
        unlock: unlockInfo(rule, usage, now, clock),
        anomaly: t.anomaly || null,
        grant: grant,
        rule: rule,
        gateFamily: gateFamily,
        gateOpens: (rule.lockType === "GATE") ? gateOpenCount(rule.id, gateFamily, clock, now) : null,
      };
    });

    // 系统时间异常：命中规则一律 fail-closed（页面级不可突破）
    if (anomaly && matched.length) {
      details.forEach(function (d) {
        d.state = "BLOCK";
        d.reason = "TIME_ANOMALY";
        d.naturalUnlockAt = null;
        d.nextChangeAt = null;
        d.anomaly = anomaly;
        // 时间不可信时提前解锁没有意义（grant 会被再次覆盖），不提供入口。
        d.unlock = { enabled: false, methods: [], remainingToday: 0, usedToday: 0, cooldownUntil: 0 };
      });
      return finish({
        decision: "TIME_ANOMALY",
        details: details,
        requestId: requestId,
        now: now,
        target: target,
        anomaly: anomaly,
        pageShown: true,
        clock: clock,
      });
    }

    var blocking = details.filter(function (d) { return d.state === "BLOCK"; });

    if (blocking.length) {
      return finish({
        decision: "NORMAL_BLOCK",
        details: details,
        requestId: requestId,
        now: now,
        target: target,
        anomaly: anomaly,
        pageShown: true,
        clock: clock,
      });
    }

    return finish({
      decision: "ALLOW",
      details: details,
      requestId: requestId,
      now: now,
      target: target,
      anomaly: anomaly,
      pageShown: false,
      clock: clock,
    });
  }

  function finish(base) {
    var blocking = base.details.filter(function (d) { return d.state === "BLOCK"; });
    var merged = mergeOverrideMode(blocking);
    var actions;
    if (base.decision === "ALLOW") {
      actions = mergeActionPlans(base.details, "ALLOW");
    } else if (base.decision === "NORMAL_BLOCK" && merged.mode !== "locked") {
      // 页面级 locked 时没有突破出口，后续倒计时 / 动作永远不可达，不生成动作计划。
      actions = mergeActionPlans(base.details, "NORMAL_BLOCK");
    } else {
      actions = emptyActionPlan();
    }
    var log = makeOpenRequestRecord({
      requestId: base.requestId,
      now: base.now,
      target: base.target,
      decision: base.decision,
      details: base.details,
      anomaly: base.anomaly,
      pageShown: base.pageShown,
    });
    var out = {
      requestId: base.requestId,
      target: base.target,
      now: base.now,
      decision: base.decision,
      matched: base.details.map(publicDetail),
      blocking: blocking.map(publicDetail),
      actions: actions,
      anomaly: base.anomaly || null,
      details: base.details,
      log: log,
    };
    out.blockPage = base.pageShown ? buildBlockPage(out, base.clock) : null;
    return out;
  }

  // 用户在拦截页点了「突破限制」：二次校验原因，通过后记录并返回后续动作。
  function applyOverride(decision, opts) {
    opts = opts || {};
    if (!decision || decision.decision !== "NORMAL_BLOCK") {
      return { ok: false, error: "OVERRIDE_NOT_ALLOWED" };
    }
    var page = decision.blockPage || {};
    var mode = page.overrideMode;
    if (mode !== "open" && mode !== "reason" && mode !== "locked") {
      mode = page.overrideAllowed === false ? "locked" : "open";
    }
    if (mode === "locked" || page.overrideAllowed === false) {
      return { ok: false, error: "OVERRIDE_NOT_ALLOWED" };
    }
    var now = Number(opts.now) || decision.now;
    var reason = typeof opts.reason === "string" ? opts.reason.trim() : "";
    var minChars = Math.max(0, Number(page.overrideReasonMinChars) || 0);
    if (mode === "reason") {
      if (!reason || reason.length < minChars) {
        return { ok: false, error: "reasonTooShort", minChars: minChars };
      }
    } else {
      reason = ""; // open：点了直接打开，原因留空
    }
    var blocking = decision.details.filter(function (d) { return d.state === "BLOCK"; });
    var ruleIds = blocking.map(function (d) { return d.ruleId; });
    decision.overrideApplied = true;
    decision.log.overrideAttempted = true;
    decision.log.overrideResult = "allowed";
    decision.log.override = { reason: reason, ruleIds: ruleIds.slice() };
    decision.log.finalOutcome = "OPENED_AFTER_OVERRIDE";
    decision.log.durationMs = Math.max(0, now - decision.log.ts);
    decision.log.userActions.push({ action: "override_attempt", ts: now, result: "allowed" });
    var actions = mergeActionPlans(decision.details, "NORMAL_BLOCK");
    decision.actions = actions;
    return { ok: true, actions: actions, requireReason: mode === "reason" };
  }

  function recordUserAction(decision, event) {
    if (!decision || !decision.log) return null;
    var e = Object.assign({ ts: Number(event && event.ts) || decision.now }, event);
    decision.log.userActions.push(e);
    return e;
  }

  function finalizeOutcome(decision, outcome, opts) {
    if (!decision || !decision.log) return decision;
    var allowed = ["OPENED", "OPENED_AFTER_OVERRIDE", "OPENED_AFTER_UNLOCK", "BLOCKED", "CANCELLED", "RETRYING"];
    decision.log.finalOutcome = allowed.indexOf(outcome) >= 0 ? outcome : "RETRYING";
    var now = Number(opts && opts.now) || decision.now;
    decision.log.durationMs = Math.max(0, now - decision.log.ts);
    if (outcome === "OPENED" || outcome === "OPENED_AFTER_OVERRIDE" || outcome === "OPENED_AFTER_UNLOCK") {
      decision.log.userActions.push({ action: "open", ts: now });
    } else if (outcome === "CANCELLED") {
      decision.log.userActions.push({ action: "cancel", ts: now });
    }
    return decision;
  }

  // 解锁成功后重新判定（grant 只影响本次 / 本时段）
  function reEvaluateWithGrant(opts, grant) {
    var grants = (opts.grants || []).slice();
    grants.push(grant);
    var next = evaluateOpenRequest(Object.assign({}, opts, { grants: grants }));
    next.unlockGrant = grant;
    return next;
  }

  root.evaluateOpenRequest = evaluateOpenRequest;
  root.composeDecision = evaluateOpenRequest;
  root.mergeActionPlans = mergeActionPlans;
  root.mergeOverrideMode = mergeOverrideMode;
  root.makeBlockPageModel = buildBlockPage;
  root.applyOverride = applyOverride;
  root.recordUserAction = recordUserAction;
  root.finalizeOutcome = finalizeOutcome;
  root.reEvaluateWithGrant = reEvaluateWithGrant;
})(typeof globalThis !== "undefined" ? globalThis : this);
