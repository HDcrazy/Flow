// Flow — 内容屏蔽规则合成（rule-content.js）
// lockType=CONTENT 的规则不是导航锁：它们只决定「这个网站的页面里要隐藏什么、滚到哪停」。
//
// 一条 CONTENT 规则 = 对象层（targets / exceptions）+ 内容层（content）：
//   content.keywords         命中文字关键词的卡片隐藏（空数组 = 不做关键词隐藏）
//   content.scrollFriction   { enabled, screens }：滚够 screens 屏后夹住
//
// 同一个网站命中多条 CONTENT 规则时**叠加取严格**（和导航规则「BLOCK > ALLOW、
// 突破档位取最严」同一思路）：
//   - 关键词取并集（任何一条要隐藏的都隐藏）
//   - 任何一条开了滚动摩擦就生效
//   - 屏数取最小值（滚得最少的那条最严）
//   - 任何一条命中即可，但一条都没命中 = 不生效
(function (root) {
  "use strict";

  function isObj(v) {
    return v && typeof v === "object" && !Array.isArray(v);
  }

  function normContent(rule) {
    if (typeof root.normalizeContentConfig === "function") {
      return root.normalizeContentConfig(isObj(rule && rule.content) ? rule.content : {}, []);
    }
    var c = isObj(rule && rule.content) ? rule.content : {};
    var sf = isObj(c.scrollFriction) ? c.scrollFriction : {};
    var screens = Math.max(1, Math.min(50, Number(sf.screens) || 3));
    var defaultDaily = typeof root.contentDefaultDailyScreens === "function"
      ? root.contentDefaultDailyScreens(screens)
      : screens * 5;
    return {
      keywords: (Array.isArray(c.keywords) ? c.keywords : []).map(function (k) {
        return String(k == null ? "" : k).trim().toLowerCase();
      }).filter(function (k) { return k.length >= 2; }),
      scrollFriction: {
        enabled: sf.enabled === true,
        screens: screens,
        dailyScreens: Math.max(0, Math.min(10000, Number(sf.dailyScreens) || defaultDaily)),
        dailyLoads: Math.max(0, Math.min(10000, Number(sf.dailyLoads) || 0)),
      },
    };
  }

  function applies(rule, target) {
    if (!rule) return false;
    if (rule.enabled === false) return false;
    if (root.ruleAppliesToTarget) return !!root.ruleAppliesToTarget(rule, target);
    if (root.ruleMatchesTarget) return !!root.ruleMatchesTarget(rule, target);
    return false;
  }

  // 只挑出「真正管这个对象」的 CONTENT 规则（已归一化）。
  function contentRulesForTarget(rules, target) {
    return (Array.isArray(rules) ? rules : [])
      .map(function (r) {
        if (typeof root.normalizeRule === "function") {
          try { return root.normalizeRule(r); } catch (_) { return null; }
        }
        return r;
      })
      .filter(function (r) {
        return r && String(r.lockType || "").toUpperCase() === "CONTENT" && applies(r, target);
      });
  }

  // 叠加取严格：关键词并集 / 任一开摩擦即开 / 每次屏数取最小 /
  // 每天总量只对 >0 的取最小（0 = 不限，不能把别人的封顶放宽）。
  function computeContentPlan(rules, target) {
    var list = contentRulesForTarget(rules, target);
    var keywords = [];
    var frictionOn = false;
    var screens = null;
    var dailyScreens = 0;
    var dailyLoads = 0;
    list.forEach(function (r) {
      var c = normContent(r);
      c.keywords.forEach(function (k) {
        if (keywords.indexOf(k) < 0) keywords.push(k);
      });
      if (c.scrollFriction.enabled) {
        frictionOn = true;
        screens = screens == null ? c.scrollFriction.screens : Math.min(screens, c.scrollFriction.screens);
        var d = Number(c.scrollFriction.dailyScreens) || 0;
        if (d > 0) dailyScreens = dailyScreens > 0 ? Math.min(dailyScreens, d) : d;
        var l = Number(c.scrollFriction.dailyLoads) || 0;
        if (l > 0) dailyLoads = dailyLoads > 0 ? Math.min(dailyLoads, l) : l;
      }
    });
    return {
      active: list.length > 0,
      hideCards: keywords.length > 0,
      keywords: keywords,
      scrollFriction: {
        enabled: frictionOn,
        screens: screens == null ? 3 : screens,
        dailyScreens: dailyScreens,
        dailyLoads: dailyLoads,
      },
      ruleIds: list.map(function (r) { return r.id; }),
      ruleNames: list.map(function (r) { return r.name; }),
    };
  }

  root.contentRulesForTarget = contentRulesForTarget;
  root.computeContentPlan = computeContentPlan;
})(typeof globalThis !== "undefined" ? globalThis : this);
