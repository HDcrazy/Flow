// Flow — 时间层（纯函数）
// 契约：docs/rule-engine-contract.md v2.1 §2（时间层）/ §3（周期）/ §8.1 TL / §8.2 PD。
// 约束：不读写任何存储、不做 I/O；所有「现在 / 时区 / 时钟异常 / 周期运行态」都来自注入时钟。
// 加载顺序：constants.js → rule-model.js → rule-time.js（契约 §9）。
(function (root) {
  "use strict";

  var DAY_MS = 86400000;
  // computeNextChange 最多向后扫描的天数（契约 §2.3：「最多向后扫描 366 天」）
  var SCAN_DAYS = 366;
  // DST 不存在时刻顺延的回溯上限（分钟）
  var MAX_BOUNDARY_BACKTRACK = 300;

  // ── 小工具 ──────────────────────────────────────────────────────────
  function isObj(v) {
    return !!v && typeof v === "object" && !Array.isArray(v);
  }
  function toNum(v, dflt) {
    if (v == null || v === "") return dflt;
    var n = Number(v);
    return isFinite(n) ? n : dflt;
  }
  function isDateKeyString(v) {
    return typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
  }
  function defaultTimezone() {
    try {
      var t = Intl.DateTimeFormat().resolvedOptions().timeZone;
      return t || undefined;
    } catch (_) {
      return undefined;
    }
  }
  function tzOf(tz) {
    return typeof tz === "string" && tz ? tz : defaultTimezone();
  }

  // ── 注入时钟 ────────────────────────────────────────────────────────
  /**
   * createClock({ now, timezone, anomaly, runtime })
   *   now      number | () => number         判定时刻（缺省才退回 Date.now，测试必须注入）
   *   timezone string | () => string        IANA 时区，缺省宿主本地
   *   anomaly  null | object | () => object 宿主时钟监测结果
   *   runtime  object | (key) => object     周期会话运行态（按 runtimeKey 读）
   */
  function createClock(opts) {
    opts = isObj(opts) ? opts : {};
    var nowSrc = opts.now;
    var nowFn = typeof nowSrc === "function"
      ? nowSrc
      : (nowSrc != null && isFinite(Number(nowSrc))
        ? function () { return Number(nowSrc); }
        : function () { return Date.now(); });
    var tzSrc = opts.timezone;
    var anomalySrc = opts.anomaly;
    var runtimeSrc = opts.runtime;

    var clock = {
      now: function () {
        var v = Number(nowFn());
        return isFinite(v) ? v : 0;
      },
      timezone: function () {
        try {
          var t = typeof tzSrc === "function" ? tzSrc() : tzSrc;
          return tzOf(t);
        } catch (_) {
          return defaultTimezone();
        }
      },
      anomaly: function () {
        try {
          var a = typeof anomalySrc === "function" ? anomalySrc() : anomalySrc;
          return a == null ? null : a;
        } catch (_) {
          // 时钟监测自身出错 → 视为异常（fail-closed）
          var n = clock.now();
          return { code: "clock_jump", expectedAt: n, actualAt: n, detectedAt: n };
        }
      },
      runtime: function (key) {
        try {
          if (typeof runtimeSrc === "function") return runtimeSrc(key) || null;
          if (isObj(runtimeSrc)) {
            if (key == null) return null;
            var v = runtimeSrc[String(key)];
            return isObj(v) ? v : null;
          }
        } catch (_) {}
        return null;
      },
    };
    return clock;
  }

  function clockRuntime(clock, key) {
    if (!clock || typeof clock.runtime !== "function" || key == null) return null;
    try {
      var v = clock.runtime(key);
      return isObj(v) ? v : null;
    } catch (_) {
      return null;
    }
  }

  // (seg, clock) / (seg, now, tz) / (seg, now) 三种调用形态统一成上下文
  function ctxFrom(a, b) {
    if (isObj(a) && typeof a.now === "function") {
      var tz = typeof b === "string" && b
        ? b
        : (typeof a.timezone === "function" ? a.timezone() : a.timezone);
      return { now: toNum(a.now(), 0), tz: tzOf(tz), clock: a };
    }
    if (isObj(a) && a.now != null) {
      var tz2 = b != null ? b : a.timezone;
      return { now: toNum(a.now, 0), tz: tzOf(tz2), clock: a };
    }
    return { now: toNum(a, 0), tz: tzOf(b), clock: null };
  }

  function normSeg(seg) {
    if (!isObj(seg)) return null;
    return root.normalizeSegment(seg, 0) || null;
  }

  // ── 本地时间边界 ────────────────────────────────────────────────────
  /**
   * 本地日期 dateKey 上「本地分钟 >= minutes」的第一个时刻。
   * - 正常情况等同 epochForLocal(dateKey, minutes, tz)
   * - DST 不存在时刻：往前回溯到时钟刚跳过后的第一个有效分钟（如 02:30 → 03:00）
   * - DST 重复时刻：epochForLocal 已取较早者，回溯不会跨到第二次出现
   */
  function localMinuteBoundary(dateKey, minutes, tz) {
    minutes = Number(minutes);
    if (!isFinite(minutes) || minutes <= 0) return root.epochForLocalDateStart(dateKey, tz);
    var t = root.epochForLocal(dateKey, minutes, tz);
    if (!isFinite(t)) return t;
    var guard = 0;
    while (guard++ < MAX_BOUNDARY_BACKTRACK) {
      var prev = t - 60000;
      var p = root.ruleTzParts(prev, tz);
      if (p.dateKey !== dateKey) break;
      if (p.hour * 60 + p.minute >= minutes) {
        t = prev;
        continue;
      }
      break;
    }
    return t;
  }

  function hhmmPair(seg) {
    var start = root.hhmmToMins(seg.start);
    var end = root.hhmmToMins(seg.end);
    return { start: start, end: end };
  }

  /** daily / dates 段在某个「开始日」上的绝对窗口 [start, end) */
  function dailyWindow(seg, dateKey, tz) {
    var h = hhmmPair(seg);
    if (h.start < 0 || h.end < 0) return { start: NaN, end: NaN };
    if (h.start === h.end) {
      // 00:00–00:00 = 全天
      return {
        start: root.epochForLocalDateStart(dateKey, tz),
        end: root.epochForLocalDateStart(root.addDaysKey(dateKey, 1), tz),
      };
    }
    var start = localMinuteBoundary(dateKey, h.start, tz);
    var end = h.end > h.start
      ? localMinuteBoundary(dateKey, h.end, tz)
      : localMinuteBoundary(root.addDaysKey(dateKey, 1), h.end, tz);
    return { start: start, end: end };
  }

  function crossDayOf(seg) {
    var h = hhmmPair(seg);
    if (h.start < 0 || h.end < 0) return false;
    if (h.start === h.end) return false; // 全天窗口不跨天
    return h.end < h.start;
  }

  function dayListed(seg, dateKey) {
    var days = seg.days;
    if (days == null) return true;
    if (!Array.isArray(days) || days.length === 0) return false;
    if (typeof root.localIsoDow !== "function") return true;
    return days.indexOf(root.localIsoDow(dateKey)) >= 0;
  }

  /** daily 段：星期看「段开始那天」，跨天段会检查昨天开始的窗口 */
  function windowHit(seg, now, tz) {
    var today = root.localDateKey(now, tz);
    var dateKeys = [today];
    if (crossDayOf(seg)) dateKeys.unshift(root.addDaysKey(today, -1));
    for (var i = 0; i < dateKeys.length; i++) {
      if (!dayListed(seg, dateKeys[i])) continue;
      var w = dailyWindow(seg, dateKeys[i], tz);
      if (!isFinite(w.start) || !isFinite(w.end)) continue;
      if (now >= w.start && now < w.end) return true;
    }
    return false;
  }

  /** dates 段：每个指定日期一个窗口（支持跨天） */
  function dateWindowHit(seg, now, tz) {
    var dates = Array.isArray(seg.dates) ? seg.dates : [];
    for (var i = 0; i < dates.length; i++) {
      var w = dailyWindow(seg, dates[i], tz);
      if (!isFinite(w.start) || !isFinite(w.end)) continue;
      if (now >= w.start && now < w.end) return true;
    }
    return false;
  }

  // ── 段判定 ──────────────────────────────────────────────────────────
  function evalSeg(seg, now, tz, clock, preNorm) {
    var s = preNorm ? seg : normSeg(seg);
    if (!s) return null;
    if (s.kind === "once") {
      if (!(now >= s.startAt && now < s.endAt)) return null;
      return { segment: s, state: s.state };
    }
    if (s.kind === "daily") {
      if (!windowHit(s, now, tz)) return null;
      return { segment: s, state: s.state };
    }
    if (s.kind === "dates") {
      if (!dateWindowHit(s, now, tz)) return null;
      return { segment: s, state: s.state };
    }
    if (s.kind === "periodic") {
      var runtime = clock ? clockRuntime(clock, s.runtimeKey) : null;
      var p = resolvePhaseRaw(s, now, tz, runtime);
      if (!p) return null;
      return { segment: s, state: p.state, phase: p };
    }
    return null;
  }

  /**
   * evaluateSegment(seg, clock) —— 同时兼容契约伪代码的 (seg, now, tz)。
   * 命中返回 { segment, state, phase? }，未命中返回 null。
   */
  function evaluateSegment(seg, a, b) {
    var ctx = ctxFrom(a, b);
    return evalSeg(seg, ctx.now, ctx.tz, ctx.clock);
  }

  // ── 周期（PERIODIC） ────────────────────────────────────────────────
  function sessionDurationMs(seg) {
    var perCycle = 0;
    for (var i = 0; i < seg.phases.length; i++) perCycle += seg.phases[i].durationMins * 60000;
    var total = 0;
    for (var cycle = 1; cycle <= seg.cycles; cycle++) {
      total += perCycle;
      if (seg.longBreakEvery > 0 && seg.longBreak && cycle % seg.longBreakEvery === 0) {
        total += seg.longBreak.durationMins * 60000;
      }
    }
    return total;
  }

  function deadlineAtFor(seg, dateKey, tz) {
    if (!seg.deadline) return null;
    var d = root.hhmmToMins(seg.deadline);
    if (d < 0) return null;
    var anchor = root.hhmmToMins(seg.startAt);
    var useNextDay = seg.crossDay && anchor >= 0 && d <= anchor;
    var deadlineDate = useNextDay ? root.addDaysKey(dateKey, 1) : dateKey;
    return localMinuteBoundary(deadlineDate, d, tz);
  }

  function sessionStartAtFor(seg, dateKey, tz) {
    var anchor = root.hhmmToMins(seg.startAt);
    if (anchor < 0) anchor = 0;
    return localMinuteBoundary(dateKey, anchor, tz);
  }

  /**
   * buildPhaseTimeline(seg, session) —— 纯墙钟时间线（不含暂停偏移）。
   * session: { startAt: number, deadlineAt?: number|null }
   * 返回 [{ index, timelineIndex, cycle, name, kind, state, durationMins, startAt, endAt }]
   * 阶段边界半开 [startAt, endAt)；deadline 会截断；截断后为空的阶段被剔除。
   */
  function buildPhaseTimeline(seg, session) {
    return buildTimelineRaw(normSeg(seg), session);
  }

  // 内部版：入参必须已归一化（evaluateTimeLayer / computeNextChange 里的段都来自 normalizeRule）
  function buildTimelineRaw(s, session) {
    if (!s || s.kind !== "periodic") return [];
    session = isObj(session) ? session : {};
    var start = toNum(session.startAt, NaN);
    if (!isFinite(start)) return [];
    var deadline = session.deadlineAt == null ? null : toNum(session.deadlineAt, NaN);
    if (!isFinite(deadline)) deadline = null;

    var out = [];
    var t = start;
    var timelineIndex = 0;
    for (var cycle = 1; cycle <= s.cycles; cycle++) {
      for (var i = 0; i < s.phases.length; i++) {
        var ph = s.phases[i];
        var end = t + ph.durationMins * 60000;
        out.push({
          index: i,
          timelineIndex: timelineIndex++,
          cycle: cycle,
          name: ph.name,
          kind: ph.kind,
          state: ph.state,
          durationMins: ph.durationMins,
          startAt: t,
          endAt: end,
        });
        t = end;
      }
      if (s.longBreakEvery > 0 && s.longBreak && cycle % s.longBreakEvery === 0) {
        var lb = s.longBreak;
        var lbEnd = t + lb.durationMins * 60000;
        out.push({
          index: s.phases.length,
          timelineIndex: timelineIndex++,
          cycle: cycle,
          name: lb.name,
          kind: lb.kind,
          state: lb.state,
          durationMins: lb.durationMins,
          startAt: t,
          endAt: lbEnd,
        });
        t = lbEnd;
      }
    }
    if (deadline != null) {
      for (var k = 0; k < out.length; k++) out[k].endAt = Math.min(out[k].endAt, deadline);
    }
    return out.filter(function (p) { return p.startAt < p.endAt; });
  }

  /**
   * 找出 now 所属的周期会话。
   * runtime 存在且未结束 → 运行态优先（支持跨天 / 暂停 / 手动提前开始）；
   * 否则按墙钟锚点找今天（crossDay 时也看昨天）的会话。
   */
  function resolveSession(seg, now, tz, runtime) {
    var today = root.localDateKey(now, tz);
    var rt = isObj(runtime) ? runtime : null;
    var rtStarted = rt ? toNum(rt.startedAt, NaN) : NaN;
    var rtEnded = !!(rt && (rt.completedAt != null || rt.interruptedAt != null));
    var pausedTotal = Math.max(0, toNum(rt && rt.pausedTotalMs, 0));

    if (rt && isFinite(rtStarted) && !rtEnded) {
      var rtDate = isDateKeyString(rt.date) ? rt.date : root.localDateKey(rtStarted, tz);
      var rtDeadline = deadlineAtFor(seg, rtDate, tz);
      var rtEnd = rtStarted + sessionDurationMs(seg) + pausedTotal;
      // 暂停中：墙钟继续走，但会话墙钟窗口要按「已暂停多久」顺延
      if (rt.pausedAt != null) rtEnd += Math.max(0, now - toNum(rt.pausedAt, now));
      if (rtDeadline != null) rtEnd = Math.min(rtEnd, rtDeadline);
      if (now >= rtStarted - (seg.crossDay ? DAY_MS : 0) && now < rtEnd) {
        return {
          date: rtDate,
          startAt: rtStarted,
          deadlineAt: rtDeadline,
          runtime: rt,
          pausedTotalMs: pausedTotal,
          windowEnd: rtEnd,
        };
      }
    }

    // repeat=once：运行态一旦存在就不再每天重开
    if (seg.repeat === "once" && rt && isFinite(rtStarted)) return null;

    var candidates = [today];
    if (seg.crossDay) candidates.unshift(root.addDaysKey(today, -1));
    var built = [];
    for (var i = 0; i < candidates.length; i++) {
      var dk = candidates[i];
      var start = sessionStartAtFor(seg, dk, tz);
      var dl = deadlineAtFor(seg, dk, tz);
      var end = start + sessionDurationMs(seg);
      if (dl != null) end = Math.min(end, dl);
      built.push({ date: dk, startAt: start, deadlineAt: dl, runtime: null, pausedTotalMs: 0, windowEnd: end });
    }
    for (var j = 0; j < built.length; j++) {
      if (now >= built[j].startAt && now < built[j].windowEnd) return built[j];
    }
    return built[built.length - 1]; // 今天（可能尚未开始 / 已结束）
  }

  /**
   * resolvePeriodicPhase(seg, now, tz, runtime) —— 当前阶段，会话外返回 null。
   * 暂停时按 pausedAt 冻结（不推进阶段）；恢复后按累计暂停整体平移（用 active elapsed 定位）。
   */
  function resolvePeriodicPhase(seg, now, tz, runtime) {
    return resolvePhaseRaw(normSeg(seg), now, tz, runtime);
  }

  // 内部版：入参必须已归一化
  function resolvePhaseRaw(s, now, tz, runtime) {
    if (!s || s.kind !== "periodic") return null;
    tz = tzOf(tz);
    now = toNum(now, 0);
    var rt = isObj(runtime) ? runtime : null;

    var session = resolveSession(s, now, tz, rt);
    if (!session) return null;
    if (now < session.startAt) return null;
    if (rt && (rt.completedAt != null || rt.interruptedAt != null)) return null;

    var deadline = session.deadlineAt != null ? session.deadlineAt : deadlineAtFor(s, session.date, tz);
    if (deadline != null && now >= deadline) return null; // deadline 截断（墙钟）

    var startedAt = session.startAt;
    var pausedTotal = Math.max(0, toNum(session.pausedTotalMs, 0));
    var refNow = now;
    var paused = false;
    if (rt && rt.pausedAt != null && isFinite(Number(rt.pausedAt))) {
      refNow = Math.min(now, Number(rt.pausedAt));
      paused = true;
    }
    // onClockAnomaly="pause"：运行时把异常时刻落盘，时间层冻结在该时刻（fail-safe 暂停）
    if (rt && rt.clockAnomalyAt != null && s.onClockAnomaly === "pause" && isFinite(Number(rt.clockAnomalyAt))) {
      refNow = Math.min(refNow, Number(rt.clockAnomalyAt));
      paused = true;
    }

    var elapsed = refNow - startedAt - pausedTotal;
    if (elapsed < 0) return null;

    var timeline = buildTimelineRaw(s, { startAt: startedAt, deadlineAt: deadline });
    if (!timeline.length) return null;
    var hit = null;
    var offStart = 0;
    var offEnd = 0;
    for (var i = 0; i < timeline.length; i++) {
      var os = timeline[i].startAt - startedAt;
      var oe = timeline[i].endAt - startedAt;
      if (elapsed >= os && elapsed < oe) {
        hit = timeline[i];
        offStart = os;
        offEnd = oe;
        break;
      }
    }
    if (!hit) return null; // 完成全部 cycle / 超出 deadline

    return {
      timelineIndex: hit.timelineIndex,
      index: hit.index,
      cycle: hit.cycle,
      name: hit.name,
      kind: hit.kind,
      state: hit.state,
      durationMins: hit.durationMins,
      startAt: hit.startAt,
      endAt: hit.endAt,
      // 预计自然结束（含已累计暂停；暂停中不知道何时恢复，仍按「立即恢复」投影）
      endsAt: hit.endAt + pausedTotal,
      offsetStartMs: offStart,
      offsetEndMs: offEnd,
      sessionDate: session.date,
      sessionStartAt: startedAt,
      deadlineAt: deadline,
      paused: paused,
      pausedTotalMs: pausedTotal,
      elapsedMs: elapsed,
    };
  }

  function mapPhase(p) {
    return {
      index: p.index,
      timelineIndex: p.timelineIndex,
      cycle: p.cycle,
      name: p.name,
      kind: p.kind,
      state: p.state,
      durationMins: p.durationMins,
      startAt: p.startAt,
      endAt: p.endAt,
      endsAt: p.endAt,
    };
  }

  /**
   * buildPeriodicSession(seg, clock) / (seg, now, tz, runtime)
   * 会话记录辅助：阶段列表、当前阶段、完成 / 中断 / 暂停、跳过的阶段（PD-10 / PD-14）。
   * skippedPhases 需要宿主在 runtime.lastSeenAt 落「上次观测时刻」；没有该字段时为空。
   */
  function buildPeriodicSession(seg, a, b, c) {
    var s = normSeg(seg);
    if (!s || s.kind !== "periodic") return null;
    var ctx = ctxFrom(a, b);
    var now = ctx.now;
    var tz = ctx.tz;
    var runtime;
    if (isObj(c)) runtime = c;
    else if (ctx.clock && isObj(b)) runtime = b;
    else if (ctx.clock) runtime = clockRuntime(ctx.clock, s.runtimeKey);
    else runtime = null;
    var rt = isObj(runtime) ? runtime : null;

    var session = resolveSession(s, now, tz, rt);
    var startedAt = session
      ? session.startAt
      : (rt ? toNum(rt.startedAt, NaN) : NaN);
    if (!isFinite(startedAt)) return null;
    var sessionDate = session
      ? session.date
      : (rt && isDateKeyString(rt.date) ? rt.date : root.localDateKey(startedAt, tz));
    var deadline = session && session.deadlineAt != null
      ? session.deadlineAt
      : deadlineAtFor(s, sessionDate, tz);
    var pausedTotal = Math.max(0, toNum(session ? session.pausedTotalMs : (rt && rt.pausedTotalMs), 0));

    var refNow = now;
    if (rt && rt.pausedAt != null && isFinite(Number(rt.pausedAt))) {
      refNow = Math.min(now, Number(rt.pausedAt));
    }
    var elapsed = refNow - startedAt - pausedTotal;
    var timeline = buildTimelineRaw(s, { startAt: startedAt, deadlineAt: deadline });

    var current = null;
    for (var i = 0; i < timeline.length; i++) {
      var os = timeline[i].startAt - startedAt;
      var oe = timeline[i].endAt - startedAt;
      if (elapsed >= os && elapsed < oe) {
        current = timeline[i];
        break;
      }
    }
    var lastEnd = timeline.length ? timeline[timeline.length - 1].endAt : startedAt;
    var skipped = [];
    if (rt && isFinite(Number(rt.lastSeenAt))) {
      var seen = Number(rt.lastSeenAt);
      for (var k = 0; k < timeline.length; k++) {
        if (timeline[k].startAt >= seen && timeline[k].endAt <= refNow) skipped.push(mapPhase(timeline[k]));
      }
    }
    var completed = rt && rt.completedAt != null
      ? true
      : (timeline.length > 0 && elapsed >= lastEnd - startedAt);

    return {
      date: sessionDate,
      startedAt: startedAt,
      deadlineAt: deadline,
      endedAt: lastEnd,
      completed: completed,
      completedAt: rt && rt.completedAt != null ? rt.completedAt : null,
      interruptedAt: rt && rt.interruptedAt != null ? rt.interruptedAt : null,
      interruptReason: rt && rt.interruptReason ? String(rt.interruptReason) : "",
      pausedAt: rt && rt.pausedAt != null ? rt.pausedAt : null,
      pausedTotalMs: pausedTotal,
      clockAnomalyAt: rt && rt.clockAnomalyAt != null ? rt.clockAnomalyAt : null,
      current: current ? mapPhase(current) : null,
      phases: timeline.map(mapPhase),
      skippedPhases: skipped,
      elapsedMs: elapsed,
    };
  }

  // ── 有效日期 ────────────────────────────────────────────────────────
  /**
   * withinEffectiveRange(rule, now, tz)
   * effectiveFrom 含当天 00:00；effectiveTo 含当天 23:59:59.999；
   * effectiveFrom > effectiveTo → CONFIG_ERROR（不静默放行）。
   */
  function withinEffectiveRange(rule, now, tz) {
    var r = isObj(rule) ? rule : {};
    tz = tzOf(tz);
    var from = r.effectiveFrom || null;
    var to = r.effectiveTo || null;
    if (from && to && from > to) return { active: false, reason: "CONFIG_ERROR" };
    var today = root.localDateKey(toNum(now, 0), tz);
    if (from && today < from) {
      return {
        active: false,
        reason: "EFFECTIVE_FROM",
        startsAt: root.epochForLocalDateStart(from, tz),
      };
    }
    if (to && today > to) {
      return {
        active: false,
        reason: "EFFECTIVE_TO",
        endsAt: root.epochForLocalDateStart(root.addDaysKey(to, 1), tz),
      };
    }
    return { active: true, reason: null };
  }

  // 内部版：rule 必须已 normalizeRule（evaluateTimeLayer / computeNextChange 里都满足）
  function evalCore(rule, ts, tz, clock, preNorm) {
    if (!rule.enabled) return { state: "INACTIVE", reason: "DISABLED", hits: [], blockHits: [] };
    var range = withinEffectiveRange(rule, ts, tz);
    if (!range.active) {
      return { state: "INACTIVE", reason: range.reason, hits: [], blockHits: [] };
    }
    var hits = [];
    for (var i = 0; i < rule.segments.length; i++) {
      var h = evalSeg(rule.segments[i], ts, tz, clock, preNorm);
      if (h) hits.push(h);
    }
    var blockHits = [];
    for (var j = 0; j < hits.length; j++) {
      if (hits[j].state === "BLOCK") blockHits.push(hits[j]);
    }
    var state = rule.defaultState;
    var reason = "DEFAULT";
    if (blockHits.length) {
      state = "BLOCK";
      reason = "SEGMENT";
    } else if (hits.length) {
      state = "ALLOW";
      reason = "SEGMENT";
    }
    return { state: state, reason: reason, hits: hits, blockHits: blockHits };
  }

  function makeResult(state, reason, segmentId, activeSegmentIds, extra) {
    extra = extra || {};
    var out = {
      state: state,
      reason: reason,
      segmentId: segmentId == null ? null : String(segmentId),
      activeSegmentIds: Array.isArray(activeSegmentIds) ? activeSegmentIds : [],
      nextChangeAt: extra.nextChangeAt != null && isFinite(Number(extra.nextChangeAt))
        ? Number(extra.nextChangeAt)
        : null,
      naturalUnlockAt: extra.naturalUnlockAt != null && isFinite(Number(extra.naturalUnlockAt))
        ? Number(extra.naturalUnlockAt)
        : null,
      anomaly: extra.anomaly == null ? null : extra.anomaly,
    };
    if (extra.phase) out.phase = extra.phase;
    return out;
  }

  // ── 下一状态变化 ────────────────────────────────────────────────────
  // 进入这里的 rule 一定是 normalizeRule 的结果，段已归一化（内部不再重复 normalizeSegment）。
  function collectPeriodicBoundaries(seg, dateKey, tz, clock, now, out) {
    if (seg.repeat === "once") {
      var rtOnce = clock ? clockRuntime(clock, seg.runtimeKey) : null;
      var onceDate = rtOnce && rtOnce.startedAt != null && isFinite(Number(rtOnce.startedAt))
        ? (isDateKeyString(rtOnce.date) ? rtOnce.date : root.localDateKey(Number(rtOnce.startedAt), tz))
        : root.localDateKey(now, tz);
      if (dateKey !== onceDate) return;
    }
    var anchor = root.hhmmToMins(seg.startAt);
    if (anchor < 0) return;
    var wallStart = localMinuteBoundary(dateKey, anchor, tz);
    var startedAt = wallStart;
    var runtime = clock ? clockRuntime(clock, seg.runtimeKey) : null;
    if (runtime && runtime.startedAt != null && isFinite(Number(runtime.startedAt))) {
      var rtDate = isDateKeyString(runtime.date)
        ? runtime.date
        : root.localDateKey(Number(runtime.startedAt), tz);
      if (rtDate === dateKey) startedAt = Number(runtime.startedAt);
    }
    var deadline = deadlineAtFor(seg, dateKey, tz);
    out.push(wallStart, startedAt);
    if (deadline != null) out.push(deadline);
    var timeline = buildTimelineRaw(seg, { startAt: startedAt, deadlineAt: deadline });
    for (var i = 0; i < timeline.length; i++) {
      out.push(timeline[i].startAt, timeline[i].endAt);
    }
  }

  function collectFixedBoundaries(rule, tz) {
    var out = [];
    if (rule.effectiveFrom) out.push(root.epochForLocalDateStart(rule.effectiveFrom, tz));
    if (rule.effectiveTo) out.push(root.epochForLocalDateStart(root.addDaysKey(rule.effectiveTo, 1), tz));
    for (var i = 0; i < rule.segments.length; i++) {
      var seg = rule.segments[i];
      if (seg.kind === "once") {
        out.push(seg.startAt, seg.endAt);
      } else if (seg.kind === "dates") {
        var dates = Array.isArray(seg.dates) ? seg.dates : [];
        for (var d = 0; d < dates.length; d++) {
          var w = dailyWindow(seg, dates[d], tz);
          out.push(w.start, w.end);
        }
      }
    }
    out.sort(function (x, y) { return x - y; });
    return out;
  }

  function collectDayBoundaries(rule, dateKey, tz, clock, now, out) {
    for (var i = 0; i < rule.segments.length; i++) {
      var seg = rule.segments[i];
      if (seg.kind === "daily") {
        if (!dayListed(seg, dateKey)) continue;
        var w = dailyWindow(seg, dateKey, tz);
        out.push(w.start, w.end);
      } else if (seg.kind === "periodic") {
        collectPeriodicBoundaries(seg, dateKey, tz, clock, now, out);
      }
    }
  }

  // ── 锁定类型分派（阶段 2）───────────────────────────────────────────
  // lockType 为空 = 阶段 1 旧逻辑（时间窗 / 周期段），判定路径一行不改。
  function lockTypeOf(rule) {
    return String((rule && rule.lockType) || "").toUpperCase();
  }

  function positiveMod(n, m) {
    if (!(m > 0)) return 0;
    return ((n % m) + m) % m;
  }

  // 本地墙钟「当天第几毫秒」（保留注入时钟的毫秒部分，用于番茄钟毫秒级边界）。
  function localSecondOfDayMs(now, tz) {
    var p = root.ruleTzParts(toNum(now, 0), tz);
    var frac = ((Math.round(Number(now)) % 1000) + 1000) % 1000;
    return (p.hour * 3600 + p.minute * 60 + p.second) * 1000 + frac;
  }

  // 本地墙钟毫秒偏移 targetTodMs（可 >= 24h）→ 绝对时刻。
  // 正常情况就是该墙钟分钟；DST 重复时段取 now 之后那一次；不存在的时刻顺延到之后第一个有效分钟。
  function wallTodEpoch(targetTodMs, now, tz) {
    var dayShift = Math.floor(targetTodMs / DAY_MS);
    var rem = targetTodMs - dayShift * DAY_MS;
    var mins = Math.round(rem / 60000) % 1440;
    var baseDate = root.addDaysKey(root.localDateKey(now, tz), dayShift);
    var nominal = root.epochForLocal(baseDate, mins, tz);
    var candidate = localMinuteBoundary(baseDate, mins, tz);
    var probe = candidate;
    var guard = 0;
    while (guard++ < 3000) {
      if (probe > now) {
        var p = root.ruleTzParts(probe, tz);
        var wallMins = p.hour * 60 + p.minute;
        if (wallMins === mins) return probe;
        // DST 不存在时刻：localMinuteBoundary 已顺延，第一个候选就是边界。
        if (probe === candidate && wallMins > mins) return probe;
      }
      probe += 60000;
    }
    return candidate;
  }

  // 番茄钟：每 periodMins 分钟里前 allowMins 分钟放行，其余拦截；每天从 startAt 起循环。
  // 墙钟分钟口径，边界用注入时钟的秒 / 毫秒算到毫秒。
  function pomodoroState(rule, now, tz) {
    var cfg = isObj(rule.pomodoro) ? rule.pomodoro : {};
    var periodMins = Math.max(5, Math.min(1440, toNum(cfg.periodMins, 25)));
    var allowMins = Math.max(1, Math.min(periodMins - 1, toNum(cfg.allowMins, 20)));
    var anchor = root.hhmmToMins(cfg.startAt);
    if (anchor < 0) anchor = 0;
    var periodMs = periodMins * 60000;
    var allowMs = allowMins * 60000;
    var todMs = localSecondOfDayMs(now, tz);
    var elapsed = positiveMod(todMs - anchor * 60000, DAY_MS);
    var pos = elapsed % periodMs;
    var allow = pos < allowMs;
    var delta = allow ? allowMs - pos : periodMs - pos;
    // 边界都是整分钟（period/allow 是整分钟 + 起点是 HH:MM），秒 / 毫秒只影响剩余量。
    var next = wallTodEpoch(todMs + delta, now, tz);
    return { state: allow ? "ALLOW" : "BLOCK", nextChangeAt: next };
  }

  // 限定时间：运行态 clock.runtime("limit_<id>") = { date, secs }；用完锁到次日 00:00。
  function limitState(rule, now, tz, clock) {
    var cfg = isObj(rule.limit) ? rule.limit : {};
    var dailyMins = Math.max(1, Math.min(1440, toNum(cfg.dailyMins, 30)));
    var rt = clockRuntime(clock, "limit_" + rule.id);
    var today = root.localDateKey(toNum(now, 0), tz);
    var secs = 0;
    if (rt && String(rt.date || "") === today) secs = Math.max(0, toNum(rt.secs, 0));
    if (secs >= dailyMins * 60) {
      var nextMidnight = root.epochForLocalDateStart(root.addDaysKey(today, 1), tz);
      return { state: "BLOCK", reason: "LIMIT", nextChangeAt: nextMidnight, naturalUnlockAt: nextMidnight };
    }
    return { state: "ALLOW", reason: "UNDER_LIMIT", nextChangeAt: null, naturalUnlockAt: null };
  }

  // 锁定倒计时：「立即锁定」运行态 clock.runtime("timed_<id>") = { until, startedAt }。
  function timedManualUntil(rule, now, clock) {
    var rt = clockRuntime(clock, "timed_" + rule.id);
    if (!rt) return null;
    var until = toNum(rt.until, NaN);
    return isFinite(until) && until > now ? until : null;
  }

  // 当前 BLOCK 是否永远不可能自然解锁 —— 用于跳过无意义的 366 天扫描
  function canEverLeaveBlock(rule) {
    var lt = lockTypeOf(rule);
    // 闸门永远拦；限定时间的解除时刻由时间层直接给 naturalUnlockAt，不需要扫描。
    // 内容屏蔽不是导航锁，永远不会进入 BLOCK。
    if (lt === "GATE" || lt === "LIMIT" || lt === "CONTENT") return false;
    if (lt === "POMODORO") return true;
    if (rule.defaultState !== "BLOCK") return true;
    if (rule.effectiveTo) return true; // 到 effectiveTo 变 INACTIVE
    for (var i = 0; i < rule.segments.length; i++) {
      var seg = rule.segments[i];
      if (seg.kind === "periodic") {
        for (var p = 0; p < seg.phases.length; p++) {
          if (seg.phases[p].state === "ALLOW") return true;
        }
        if (seg.longBreakEvery > 0 && seg.longBreak && seg.longBreak.state === "ALLOW") return true;
      } else if (seg.state === "ALLOW") {
        return true;
      }
    }
    return false;
  }

  /**
   * 扫描边界：返回 { nextChangeAt, naturalUnlockAt }。
   * 逐日惰性扫描（最多 SCAN_DAYS 天）；每个候选边界用「边界 + 1ms」重新判定，
   * 避免半开区间边界误差。找到第一个状态变化边界即停，白天分钟级别开销。
   */
  function scanTransitions(rule, now, tz, clock, currentState) {
    var result = { nextChangeAt: null, naturalUnlockAt: null };
    var needUnlock = currentState === "BLOCK";
    if (needUnlock && !canEverLeaveBlock(rule)) return result;

    function scanList(list) {
      list.sort(function (x, y) { return x - y; });
      var last = -Infinity;
      for (var i = 0; i < list.length; i++) {
        var at = list[i];
        if (at === last) continue;
        last = at;
        if (at <= now) continue;
        var st = evalCore(rule, at + 1, tz, clock, true).state;
        if (result.nextChangeAt == null && st !== currentState) result.nextChangeAt = at;
        if (needUnlock && result.naturalUnlockAt == null && st !== "BLOCK") result.naturalUnlockAt = at;
        if (result.nextChangeAt != null && (!needUnlock || result.naturalUnlockAt != null)) return true;
      }
      return false;
    }

    var fixed = collectFixedBoundaries(rule, tz);
    var fixedIdx = 0;
    var hasRecurring = false;
    for (var i = 0; i < rule.segments.length; i++) {
      var kind = rule.segments[i].kind;
      if (kind === "daily" || kind === "periodic") { hasRecurring = true; break; }
    }

    if (!hasRecurring) {
      // 只有 once / dates / effective 等固定边界
      scanList(fixed.slice());
      return result;
    }

    var today = root.localDateKey(now, tz);
    var pool = [];
    for (var d = -1; d <= SCAN_DAYS; d++) {
      var dateKey = root.addDaysKey(today, d);
      var nextDayStart = root.epochForLocalDateStart(root.addDaysKey(dateKey, 1), tz);
      // 当天开始的窗口边界；跨天窗口的结束可能落在之后几天，留在 pool 等后续轮次
      collectDayBoundaries(rule, dateKey, tz, clock, now, pool);
      var chunk = [];
      var rest = [];
      for (var p = 0; p < pool.length; p++) {
        if (pool[p] < nextDayStart) chunk.push(pool[p]);
        else rest.push(pool[p]);
      }
      pool = rest;
      while (fixedIdx < fixed.length && fixed[fixedIdx] < nextDayStart) {
        chunk.push(fixed[fixedIdx++]);
      }
      if (scanList(chunk)) return result;
    }
    // 366 天窗口之外的显式边界（once / dates / effectiveFrom）与跨天尾巴
    while (fixedIdx < fixed.length) pool.push(fixed[fixedIdx++]);
    scanList(pool);
    return result;
  }

  /**
   * evaluateTimeLayer(rule, clock) -> TimeResult
   * { state, reason, segmentId, activeSegmentIds, nextChangeAt, naturalUnlockAt, phase?, anomaly }
   */
  function evaluateTimeLayer(inputRule, clock) {
    var c = clock && typeof clock.now === "function"
      ? clock
      : createClock({ now: 0, timezone: undefined });
    var now = toNum(c.now(), 0);
    var rawTz = typeof c.timezone === "function" ? c.timezone() : c.timezone;
    var tz = tzOf(rawTz);
    var rule = root.normalizeRule(inputRule || {});
    var anomaly = typeof c.anomaly === "function" ? c.anomaly() : (c.anomaly || null);

    if (!rule.enabled) return makeResult("INACTIVE", "DISABLED", null, []);

    var range = withinEffectiveRange(rule, now, tz);
    if (!range.active) {
      if (range.reason === "EFFECTIVE_FROM") {
        return makeResult("INACTIVE", "EFFECTIVE_FROM", null, [], { nextChangeAt: range.startsAt });
      }
      if (range.reason === "CONFIG_ERROR") {
        return makeResult("INACTIVE", "CONFIG_ERROR", null, []);
      }
      return makeResult("INACTIVE", "EFFECTIVE_TO", null, []);
    }

    // 系统时间异常：命中规则的请求一律 fail-closed（契约 §2.3 / §4.2 / TL-22）
    if (anomaly) {
      return makeResult("BLOCK", "TIME_ANOMALY", null, [], { anomaly: anomaly });
    }

    // 阶段 2 锁定类型分派；lockType 为空继续走阶段 1 的段判定。
    var lockType = lockTypeOf(rule);
    if (lockType === "CONTENT") {
      // 内容屏蔽只作用于页面内部（隐藏卡片 / 夹滚动），不是导航锁：时间层永远 INACTIVE。
      return makeResult("INACTIVE", "CONTENT_ONLY", null, []);
    }
    if (lockType === "POMODORO") {
      var pomo = pomodoroState(rule, now, tz);
      return makeResult(pomo.state, "SEGMENT", null, [], {
        nextChangeAt: pomo.nextChangeAt,
        naturalUnlockAt: pomo.state === "BLOCK" ? pomo.nextChangeAt : null,
      });
    }
    if (lockType === "GATE") {
      // 闸门本身恒拦；实际等待秒数由 compose 读运行态算（§3）。
      return makeResult("BLOCK", "GATE", null, []);
    }
    if (lockType === "LIMIT") {
      var lim = limitState(rule, now, tz, c);
      return makeResult(lim.state, lim.reason, null, [], {
        nextChangeAt: lim.nextChangeAt,
        naturalUnlockAt: lim.state === "BLOCK" ? lim.naturalUnlockAt : null,
      });
    }
    if (lockType === "TIMED") {
      var manualUntil = timedManualUntil(rule, now, c);
      if (manualUntil != null) {
        // 「立即锁定」覆盖段结果：锁到 until。
        return makeResult("BLOCK", "MANUAL_LOCK", null, [], {
          nextChangeAt: manualUntil,
          naturalUnlockAt: manualUntil,
        });
      }
    }

    var core = evalCore(rule, now, tz, c, true);
    var activeSegmentIds = core.hits.map(function (h) { return h.segment.id; });
    var segmentId = core.blockHits.length ? core.blockHits[0].segment.id : null;
    var phase = null;
    for (var i = 0; i < core.hits.length; i++) {
      if (core.hits[i].phase) {
        phase = core.hits[i].phase;
        break;
      }
    }
    var trans = scanTransitions(rule, now, tz, c, core.state);
    return makeResult(core.state, core.reason, segmentId, activeSegmentIds, {
      nextChangeAt: trans.nextChangeAt,
      naturalUnlockAt: core.state === "BLOCK" ? trans.naturalUnlockAt : null,
      phase: phase,
    });
  }

  /**
   * computeNextChange(rule, now, clock) -> number | null
   * 也接受契约伪代码的 (rule, now, currentState, clock) 形态。
   */
  function computeNextChange(inputRule, now, clockOrState, maybeClock) {
    var stateArg = typeof clockOrState === "string" ? clockOrState : null;
    var clock = stateArg ? maybeClock : clockOrState;
    var c = clock && typeof clock.now === "function" ? clock : null;
    var tz = c
      ? tzOf(typeof c.timezone === "function" ? c.timezone() : c.timezone)
      : tzOf(typeof clock === "string" ? clock : undefined);
    var n = toNum(now, c ? toNum(c.now(), 0) : 0);
    var rule = root.normalizeRule(inputRule || {});

    if (!rule.enabled) return null;
    if (c && typeof c.anomaly === "function" && c.anomaly()) return null;
    var range = withinEffectiveRange(rule, n, tz);
    if (!range.active) {
      return range.reason === "EFFECTIVE_FROM" ? range.startsAt : null;
    }
    // 阶段 2：新类型直接给下一变化时刻（不看 currentState 参数）。
    var lockType = lockTypeOf(rule);
    if (lockType === "CONTENT") return null;
    if (lockType === "POMODORO") return pomodoroState(rule, n, tz).nextChangeAt;
    if (lockType === "GATE") return null;
    if (lockType === "LIMIT") return limitState(rule, n, tz, c).nextChangeAt;
    if (lockType === "TIMED") {
      var manualUntil = timedManualUntil(rule, n, c);
      if (manualUntil != null) return manualUntil;
    }
    var currentState = stateArg || evalCore(rule, n, tz, c, true).state;
    return scanTransitions(rule, n, tz, c, currentState).nextChangeAt;
  }

  // ── 导出 ────────────────────────────────────────────────────────────
  root.createClock = createClock;
  root.withinEffectiveRange = withinEffectiveRange;
  root.evaluateSegment = evaluateSegment;
  root.evaluateTimeLayer = evaluateTimeLayer;
  root.resolvePeriodicPhase = resolvePeriodicPhase;
  root.buildPhaseTimeline = buildPhaseTimeline;
  root.computeNextChange = computeNextChange;
  // 会话记录辅助（PD-10 / PD-14；不属于跨模块必需品，但时间层内聚在这里）
  root.buildPeriodicSession = buildPeriodicSession;
  root.TIME_LAYER_SCAN_DAYS = SCAN_DAYS;
})(typeof globalThis !== "undefined" ? globalThis : this);
