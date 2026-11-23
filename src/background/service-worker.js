// FF v4.2: shared constants + Custom/IDB storage layer.
// AUTO_CATEGORIES, CSS_MAP, CAT_COLORS, CAT_LABELS, DEFAULT_CATS, FALLBACK_ICON now live in lib/constants.js
// FFDB replaces the chrome.storage.local "daily" blob — see lib/db.js.
if (typeof importScripts !== "undefined") {
    try {
        importScripts(
            "../lib/constants.js",
            "../lib/rule-model.js",
            "../lib/rule-time.js",
            "../lib/rule-unlock.js",
            "../lib/rule-compose.js",
            "../lib/rule-summary.js",
            "../lib/rule-host.js",
            "../lib/rule-content.js",
            "../lib/engine-runtime.js",
            "../lib/storage.js",
            "../lib/db.js"
        );
    } catch (e) {
        console.error("[FF] importScripts failed", e);
    }
}
const BLOCKED_PAGE = "/blocked/index.html";
const SSO_EXCLUSIONS = [
    "accounts.google.com",
    "accounts.youtube.com",
    "login.live.com",
    "login.microsoftonline.com",
    "appleid.apple.com"
];
// 规则引擎运行时（engine-runtime.js）也要用同一份 SSO 名单做全局豁免。
try { globalThis.SSO_EXCLUSIONS = SSO_EXCLUSIONS; } catch (_) { }

function safeBtoa(str) {
    try {
        return btoa(str);
    } catch (e) {
        return str;
    }
}

function safeAtob(str) {
    try {
        return atob(str);
    } catch (e) {
        return str;
    }
}

let _injectedCSSTabs = {};
// Bug #7 fix: in-memory streak cache with 1-hour TTL (invalidated on scrub/import)
let _streakCache = null; // { data: {currentStreak, bestStreak, bestDay}, ts: number }
let _streakCacheDay = ""; // FF v6.18: track which day the cache was built for (clears at midnight)

// Memory Cache for today's stats to eliminate IndexedDB database reads on every tick/tab switch
let _todayDataCache = null;
let _todayDataCacheKey = "";

// Bug fix #3: in-memory cache for all-time totals (invalidated on every flush, reset, or import)
// Prevents STATS_GET_ALLTIME_TOTALS from scanning every IDB day on every popup open.
let _allTimeTotalsCache = null;  // { totals: {domain: secs}, ts: number }
const _ATT_CACHE_TTL_MS = 300000; // 5 minutes — refreshed automatically on any flush

async function getTodayData() {
    const today = todayKey();
    if (_todayDataCache && _todayDataCacheKey === today) {
        return _todayDataCache;
    }
    await FFDB.ensureMigrated();
    _todayDataCache = await FFDB.getDay(today) || { sites: {}, timeline: [] };
    _todayDataCacheKey = today;
    return _todayDataCache;
}

// Database Bloat Fix: Pre-aggregated all-time totals cached in meta store
async function getAllTimeTotals() {
    let totals = await FFDB.getMeta("all_time_totals", null);
    if (totals === null) {
        // Calculate by scanning all days (once-off)
        const all = await FFDB.getAllDays();
        totals = {};
        for (const entry of Object.values(all)) {
            if (!entry || !entry.sites) continue;
            for (const [domain, secs] of Object.entries(entry.sites)) {
                totals[domain] = (totals[domain] || 0) + (secs | 0);
            }
        }
        await FFDB.setMeta("all_time_totals", totals);
    }
    return totals;
}

async function saveAllTimeTotals(totals) {
    await FFDB.setMeta("all_time_totals", totals);
    _allTimeTotalsCache = { totals, ts: Date.now() };
}

// gSync / sSync / gLocal / sLocal / todayKey now come from src/lib/storage.js

function domain(t) {
    try {
        const e = new URL(t);
        // FF v6.7: track local PDF/HTML files opened in the browser
        if (e.protocol === "file:") {
            const cache = typeof getSyncCache === "function" ? getSyncCache() : null;
            const trackLocal = (cache && cache.settings) ? cache.settings.trackLocalFiles : false;
            if (!trackLocal) return null;

            const fname = decodeURIComponent(e.pathname.split("/").pop() || "local-file");
            const sanitized = fname.replace(/[<>"'&`\/\\#?%]/g, "_");
            return ("local:" + sanitized).slice(0, 80).toLowerCase();
        }
        return ["http:", "https:"].includes(e.protocol) ? e.hostname.replace(/^www\./, "") : null
    } catch {
        return null
    }
}

function capElapsed(secs) {
    const cache = typeof getSyncCache === "function" ? getSyncCache() : null;
    const maxGap = (cache && cache.settings && typeof cache.settings.maxGapSecs === "number") ? cache.settings.maxGapSecs : 300;
    return secs < maxGap ? secs : 0;
}

let isSessionUpdating = false;
const sessionUpdateQueue = [];

async function safeUpdateSession(fn) {
    return new Promise((resolve, reject) => {
        sessionUpdateQueue.push({ fn, resolve, reject });
        processSessionQueue();
    });
}

async function processSessionQueue() {
    if (isSessionUpdating) return;
    isSessionUpdating = true;
    try {
        while (sessionUpdateQueue.length > 0) {
            const { fn, resolve, reject } = sessionUpdateQueue.shift();
            try {
                const res = await fn();
                resolve(res);
            } catch (err) {
                reject(err);
            }
        }
    } finally {
        isSessionUpdating = false;
    }
}

async function saveFavicon(dom, favIconUrl) {
    if (!dom || !favIconUrl) return;
    if (favIconUrl.startsWith("chrome://") || favIconUrl.startsWith("about:") || favIconUrl.startsWith("chrome-extension://") || favIconUrl.startsWith("moz-extension://")) return;
    try {
        const data = await gLocal(["favicons"]);
        const favicons = data.favicons || {};
        if (favicons[dom] === favIconUrl) return;
        favicons[dom] = favIconUrl;
        await sLocal({ favicons });
    } catch (_) {}
}

let flushQueue = [],
    isFlushing = !1,
    warnedSitesMemory = {},
    lastWarnDate = "",
    _activeRedirects = {},
    _activeAllowList = [];

// allow 规则的 id 段（与 1..N 的拦截规则 id 分开，避免冲突）
const ALLOW_RULE_ID_BASE = 100000;


// Bug#3 fix: persist flushQueue to session storage
async function persistFlushQueue() {
    try { await chrome.storage.session.set({ _ffFlushQueue: JSON.stringify(flushQueue) }); } catch (_) { }
}
async function restoreFlushQueue() {
    try {
        const r = await chrome.storage.session.get(["_ffFlushQueue"]);
        if (r._ffFlushQueue) {
            const q = JSON.parse(r._ffFlushQueue);
            if (Array.isArray(q) && q.length) flushQueue = q.concat(flushQueue);
            await chrome.storage.session.remove(["_ffFlushQueue"]);
        }
    } catch (_) { }
}

// FF v6.16 perf: in-memory cache of the storage values that updateDNRRules() and
// categorize() read on every tab switch. Invalidated by chrome.storage.onChanged
// for the relevant keys, with a safety TTL of 5s in case a write slips by.
const _storCache = {
    local: { data: null, ts: 0 },
};
const _CACHE_TTL_MS = 3600000; // 1 hour (invalidated instantly on storage change)
const _LOCAL_CACHE_KEYS = ["blockRules", "allowList", "siteCategories", "granularRules", "hiddenDefaultSites", "neverTrackDomains", "lastBackupAt", "categoryRules", "contentBlock", "unlockWindows", "hopGuardState", "cooldownEscalation", "cooldownConfig"];
const _SYNC_CACHE_KEYS = ["settings"];

async function getCachedLocal() {
    const now = Date.now();
    if (_storCache.local.data && (now - _storCache.local.ts) < _CACHE_TTL_MS) {
        return _storCache.local.data;
    }
    const data = await gLocal(_LOCAL_CACHE_KEYS);
    _storCache.local = { data, ts: now };
    return data;
}
async function getCachedSync() {
    return gSync(_SYNC_CACHE_KEYS);
}
try {
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area === "local" && _LOCAL_CACHE_KEYS.some(k => k in changes)) {
            _storCache.local = { data: null, ts: 0 };
        }
    });
} catch (_) { }
// Visited sites are computed dynamically from IndexedDB log keys now

async function getAllCats() {
    return (typeof CAT_ORDER !== "undefined" && Array.isArray(CAT_ORDER))
        ? CAT_ORDER.slice()
        : DEFAULT_CATS.filter((k) => k !== "uncategorized");
}

async function safeFlush(t, e, a = Date.now() - 1e3 * e) {
    if (e <= 0 || !t) return;
    flushQueue.push({ domainStr: t, elapsedSecs: e, startTimeMs: a });
    persistFlushQueue();
    if (isFlushing) return;
    isFlushing = true;
    try {
        await FFDB.ensureMigrated();
        while (flushQueue.length > 0) {
            const { domainStr, elapsedSecs, startTimeMs } = flushQueue.shift();
            const start = new Date(startTimeMs);
            const end = new Date(startTimeMs + 1e3 * elapsedSecs);
            const cat = await categorize(domainStr);
            const dirtyDays = new Set();
            // Pre-load both possible day rows (covers midnight crossover)
            const startKey = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, "0")}-${String(start.getDate()).padStart(2, "0")}`;
            const endKey = `${end.getFullYear()}-${String(end.getMonth() + 1).padStart(2, "0")}-${String(end.getDate()).padStart(2, "0")}`;
            const cache = await FFDB.getDays([startKey, endKey]);
            const apply = (key, secs, sMs, eMs) => {
                if (!cache[key]) cache[key] = { sites: {}, timeline: [] };
                const entry = cache[key];
                if (!entry.sites) entry.sites = {};
                if (!entry.timeline) entry.timeline = [];
                entry.sites[domainStr] = (entry.sites[domainStr] || 0) + secs;
                
                const [y, m, d] = key.split("-").map(Number);
                const midnightMs = new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
                
                const startSecs = Math.round((sMs - midnightMs) / 1000);
                const durSecs = Math.round((eMs - sMs) / 1000);
                
                // Merge into the last block if it belongs to the same category and is within 30 seconds of the last block's end.
                if (entry.timeline.length > 0) {
                    const last = entry.timeline[entry.timeline.length - 1];
                    const lastStartMs = typeof last.start === "number" && last.start < 86400 ? (midnightMs + last.start * 1000) : last.start;
                    const lastEndMs = typeof last.end === "number" ? last.end : (typeof last.dur === "number" ? (lastStartMs + last.dur * 1000) : lastStartMs);
                    
                    if (last.cat === cat && sMs - lastEndMs <= 30000) {
                        const mergedEndMs = Math.max(lastEndMs, eMs);
                        const newDur = Math.round((mergedEndMs - lastStartMs) / 1000);
                        if (typeof last.dur === "number" || typeof last.start === "number") {
                            last.start = Math.round((lastStartMs - midnightMs) / 1000);
                            last.dur = newDur;
                            delete last.end;
                        } else {
                            last.end = mergedEndMs;
                        }
                    } else {
                        entry.timeline.push({ start: startSecs, dur: durSecs, cat });
                    }
                } else {
                    entry.timeline.push({ start: startSecs, dur: durSecs, cat });
                }
                dirtyDays.add(key);
            };
            if (start.toDateString() === end.toDateString()) {
                apply(startKey, elapsedSecs, start.getTime(), end.getTime());
            } else {
                const midnight = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1).getTime();
                const beforeSecs = Math.floor((midnight - startTimeMs) / 1e3);
                const afterSecs = elapsedSecs - beforeSecs;
                if (beforeSecs > 0) apply(startKey, beforeSecs, start.getTime(), midnight);
                if (afterSecs > 0) apply(endKey, afterSecs, midnight, end.getTime());
            }
            const writeMap = {};
            for (const k of dirtyDays) {
                writeMap[k] = cache[k];
                if (k === todayKey()) {
                    _todayDataCache = cache[k];
                    _todayDataCacheKey = k;
                }
            }
            await FFDB.bulkSetDays(writeMap);
            // Update all-time totals incrementally
            try {
                const totals = await getAllTimeTotals();
                totals[domainStr] = (totals[domainStr] || 0) + elapsedSecs;
                await saveAllTimeTotals(totals);
            } catch (err) {
                console.warn("[FF] Failed to update all-time totals:", err);
            }

            // Session Limit Check
            try {
              const localData = await getCachedLocal();
              const blockRules = localData.blockRules || [];
              const _sessAllow = localData.allowList || [];
              const rule = (!_sessAllow.length || !findMatchingPattern(domainStr, _sessAllow))
                ? blockRules.find(r => r.domain && r.sessionLimitEnabled && !r.paused && domainMatches(r.domain, domainStr))
                : null;
              if (rule) {
                const sessionLimitsState = (await gSession(["sessionLimitsState"])).sessionLimitsState || {};
                const state = sessionLimitsState[rule.domain] || { spentSecs: 0, lastActiveAt: 0, cooldownActiveUntil: 0 };
                const now = Date.now();
                
                // If away for more than 60 seconds, reset session spent time
                if (now - state.lastActiveAt > 60 * 1000) {
                  state.spentSecs = 0;
                }
                
                state.spentSecs += elapsedSecs;
                state.lastActiveAt = now;
                
                if (state.spentSecs >= rule.sessionLimitSecs && (!state.cooldownActiveUntil || now >= state.cooldownActiveUntil)) {
                  state.cooldownActiveUntil = now + (rule.sessionCooldownSecs * 1000);
                  sessionLimitsState[rule.domain] = state;
                  await sSession({ sessionLimitsState });
                  await updateDNRRules();
                  chrome.tabs.query({}).then(tabs => {
                    tabs.forEach(tab => {
                      if (tab.url) {
                        const tabDomain = domain(tab.url);
                        if (tabDomain && domainMatches(rule.domain, tabDomain)) {
                          chrome.tabs.update(tab.id, {
                            url: chrome.runtime.getURL("blocked/index.html") + "?r=session_limit&d=" + safeBtoa(rule.domain) + "&cooldown_ends=" + state.cooldownActiveUntil
                          }).catch(() => {});
                        }
                      }
                    });
                  });
                } else {
                  sessionLimitsState[rule.domain] = state;
                  await sSession({ sessionLimitsState });
                }
              }
            } catch (errLimit) {
              console.warn("[FF] safeFlush session limit check error:", errLimit);
            }

            persistFlushQueue();
        }
    } finally {
        isFlushing = false;
    }
}

function isNeverTrack(domainStr, neverTrackDomains) {
    if (!domainStr || !neverTrackDomains || !neverTrackDomains.length) return false;
    const lowerDom = domainStr.toLowerCase();
    return neverTrackDomains.some(d => {
        const lowerD = d.toLowerCase().trim();
        return lowerDom === lowerD || lowerDom.endsWith("." + lowerD);
    });
}

// 无痕追踪模式（默认关闭）：只有用户明确打开 settings.trackIncognito，才把无痕标签页
// 的用时并进同一份统计。普通窗口永远照常计时；无痕下的拦截 / DNR 不受这个开关影响。
// 内容脚本会先挡一道，但 SW 这边必须按 sender.tab.incognito / Tab.incognito 再挡一道
// （内容脚本探测不到时、或页面脚本被跳过时，事件照样会到 SW）。
async function incognitoTrackingBlocked(isIncognito) {
    if (!isIncognito) return false;
    // 无痕路径直接读一次 sync，绕开 gSync 的内存缓存：用户刚打开开关时，
    // 内容脚本补发的 visible / 心跳可能早于 SW 的 storage.onChanged 缓存失效。
    let settings = (await getCachedSync()).settings || {};
    try {
        const fresh = await new Promise((res) => {
            chrome.storage.sync.get("settings", (r) => res((r && r.settings) || null));
        });
        if (fresh && typeof fresh === "object") settings = fresh;
    } catch (_) {}
    return !isIncognitoTrackingEnabled(settings);
}

// 从规则表里找出命中该主机的规则：精确 > 最长后缀 > 最长通配（见 lib/constants.js）。
// allowList 命中的主机一律豁免 —— 这样「拦 baidu.com、放行 baike.baidu.com」在
// JS 侧和 DNR 侧（高优先级 allow 规则）行为一致。支持 *.* 这类通配模式。
function resolveRuleForHost(host, ruleMap, allowList) {
    if (!host || !ruleMap) return null;
    const h = String(host).toLowerCase().trim();
    if (!h) return null;
    if (allowList && allowList.length && findMatchingPattern(h, allowList)) return null;
    const key = findMatchingPattern(h, Object.keys(ruleMap));
    if (!key) return null;
    // v10.2：规则表的值升级成 { target, urlPaths, reason }；这里摊平，老的
    // `_hit.target` 调用点就不用逐个改。urlPaths 交给 hitMatchesUrl 判断。
    const entry = ruleMap[key];
    if (entry && typeof entry === "object") {
        return { domain: key, target: entry.target, urlPaths: entry.urlPaths || null, reason: entry.reason || "" };
    }
    return { domain: key, target: entry, urlPaths: null, reason: "" };
}

// v10.2 临时屏蔽：expiresAt 到点后整条规则失效（SW 顺手把它从存储里删掉）。
function ruleIsExpired(rule, now) {
    if (!rule || !rule.expiresAt) return false;
    const t = Number(rule.expiresAt);
    return t > 0 && (now || Date.now()) >= t;
}

// v10.2 路径级拦截：命中项带 urlPaths 时，只有 URL 里出现其中一个路径子串才算命中。
// 没有 urlPaths（旧规则）一律视为命中，行为与以前完全一致。
function hitMatchesUrl(hit, url) {
    if (!hit) return false;
    const paths = hit && typeof hit === "object" ? hit.urlPaths : null;
    if (typeof urlPathMatches === "function") return urlPathMatches(paths, url);
    return true;
}

// allowList / 临时解锁窗口里的主机一律豁免：规则引擎、界面精简跳转、横向跳跃
// 计数都用这一份判断，别再各写一遍 endsWith。
function isHostExempt(host, loc, now) {
    try {
        const h = String(host || "").toLowerCase().trim();
        if (!h) return false;
        const allowList = (loc && loc.allowList) || [];
        if (allowList.length && findMatchingPattern(h, allowList)) return true;
        const unlockWindows = (loc && loc.unlockWindows) || {};
        const t = now || Date.now();
        return Object.keys(unlockWindows).some(k => Number(unlockWindows[k]) > t && (h === k || h.endsWith("." + k)));
    } catch (_) {
        return false;
    }
}

// v10.2 类别级规则展开：把「某个分类」摊成具体域名，具体域名规则优先，同一域名只留
// 第一条。updateDNRRulesInternal / handleNavPolicies / NOTE_COOLDOWN_PASSED 共用这一份 ——
// 只在 updateDNRRulesInternal 里展开的话，「主机 → 规则」的查找（hopGuard 计数、递增
// 冷却计数）永远对不上类别规则，那些新策略在类别规则上就是死的。
function expandCategoryRules(list, categoryRules, siteCategories, hiddenDefaultSites) {
    const out = (list || []).slice();
    if (!Array.isArray(categoryRules) || !categoryRules.length) return out;
    const seen = new Set();
    out.forEach(r => { if (r && r.domain) seen.add(String(r.domain).toLowerCase().trim()); });
    categoryRules.forEach(cr => {
        if (!cr || cr.enabled === false || !cr.category) return;
        let doms = [];
        try { doms = domainsForCategory(cr.category, siteCategories, hiddenDefaultSites); } catch (_) { doms = []; }
        doms.forEach(d => {
            const key = String(d || "").toLowerCase().trim();
            // 重复展开会生成重复的 DNR 规则 id（id 是 <规则id>::<域名>），
            // updateDynamicRules 整批抛错、DNR 静默停在旧版本 —— 必须去重。
            if (!key || seen.has(key)) return;
            seen.add(key);
            out.push(Object.assign({}, cr, {
                domain: d,
                id: String(cr.id || "cat") + "::" + d,
                _fromCategory: cr.category,
                redirectUrl: cr.redirectUrl || null
            }));
        });
    });
    return out;
}

// ══════════════════════════════════════════════════════════════════════════
// 一次性清理：旧「锁」功能 / 破戒账本已整体删除（不保留备份）。
// 清掉遗留存储键、锁物化出来的 blockRules、以及旧书签标记；下个版本可删本函数。
// ══════════════════════════════════════════════════════════════════════════
async function purgeRemovedLockFeature() {
    try {
        await chrome.storage.local.remove(["locks", "lockSnapshot", "hardLock", "hardLockSnapshot", "ruleLockSnapshot", "bypassLog"]).catch(() => { });
        if (chrome.storage.session) {
            await chrome.storage.session.remove(["lockAuth"]).catch(() => { });
        }
        const { blockRules = [] } = await gLocal(["blockRules"]);
        const next = (Array.isArray(blockRules) ? blockRules : []).filter((r) => {
            if (!r) return false;
            if (r.lockId || r.lock) return false;
            return true;
        });
        if (next.length !== blockRules.length) await sLocal({ blockRules: next });
        if (chrome.bookmarks) {
            for (const q of ["flow-lock.invalid", "flow-hardlock.invalid", "flow-rulelock.invalid"]) {
                const hits = await chrome.bookmarks.search({ query: q }).catch(() => []);
                for (const b of hits || []) {
                    if (String(b.url || "").indexOf(q) !== -1) {
                        await chrome.bookmarks.remove(b.id).catch(() => { });
                    }
                }
            }
        }
    } catch (err) {
        console.warn("[FF] purgeRemovedLockFeature", err);
    }
}

// ══════════════════════════════════════════════════════════════════════════
// 一次性迁移：旧「内容层通用屏蔽」全局配置（contentBlock）→ 一条 CONTENT 规则。
// 内容屏蔽现在是 lockType=CONTENT 的普通规则（和倒计时等平行），不再有全局配置。
// ══════════════════════════════════════════════════════════════════════════
async function migrateContentBlockToRule() {
    try {
        const flags = await gLocal(["contentBlockMigratedV1", "contentBlock", "blockRules"]);
        if (flags.contentBlockMigratedV1) return;
        const cb = flags.contentBlock;
        const rules = Array.isArray(flags.blockRules) ? flags.blockRules.slice() : [];
        let migrated = false;
        if (cb && typeof cb === "object") {
            const keywords = (Array.isArray(cb.keywords) ? cb.keywords : [])
                .map((k) => String(k || "").trim().toLowerCase())
                .filter((k) => k.length >= 2);
            const sf = cb.scrollFriction && typeof cb.scrollFriction === "object" ? cb.scrollFriction : {};
            const frictionOn = sf.enabled === true;
            if (keywords.length || frictionOn) {
                const tg = cb.targets && typeof cb.targets === "object" ? cb.targets : {};
                const domains = (Array.isArray(tg.domains) ? tg.domains : [])
                    .map((d) => String(d || "").trim().toLowerCase()).filter(Boolean);
                const targets = (tg.mode === "list" && domains.length)
                    ? domains.map((d) => ({ kind: "domain", value: d }))
                    : [{ kind: "domain", value: "*.*" }];
                const now = Date.now();
                const draft = {
                    id: "engine_content_" + now.toString(36) + "_" + Math.random().toString(36).slice(2, 6),
                    name: "内容屏蔽（原快捷工具）",
                    enabled: cb.enabled === true || frictionOn,
                    lockType: "CONTENT",
                    targets: targets,
                    exceptions: [],
                    timeModel: "BLACKLIST",
                    defaultState: "ALLOW",
                    segments: [],
                    content: {
                        keywords: keywords,
                        scrollFriction: {
                            enabled: frictionOn,
                            screens: Math.max(1, Math.min(50, Number(sf.screens) || 3)),
                        },
                    },
                    overrideConfig: { mode: "open", reasonMinChars: 0 },
                    unlockConfig: { enabled: false, methods: [], dailyLimit: 1, cooldownMins: 0, exemptionMins: 5, scope: "segment", password: null },
                    actionConfig: { countdownSeconds: 0, countdownScope: "block" },
                    createdAt: now,
                    updatedAt: now,
                };
                let normalized = null;
                try { normalized = normalizeRule(draft); } catch (_) { normalized = null; }
                if (normalized) {
                    delete normalized._configErrors;
                    delete normalized._engineV2;
                    rules.push(normalized);
                    migrated = true;
                }
            }
        }
        await sLocal({ blockRules: rules, contentBlockMigratedV1: true });
        if (cb) await chrome.storage.local.remove(["contentBlock"]).catch(() => { });
        if (migrated) console.log("[FF] 内容层屏蔽已迁移成 CONTENT 规则");
    } catch (err) {
        console.warn("[FF] migrateContentBlockToRule", err);
    }
}
// v10.2 时段抖动：把显示用的结束时间也平移同一个偏移，拦截页上写的「拦截至 X」
// 才和实际判定一致。
function jitterShiftTime(hhmm, jitterMins, seed, now) {
    if (!hhmm) return "";
    const off = (typeof dayJitterOffset === "function") ? dayJitterOffset(seed, jitterMins, now || new Date()) : 0;
    if (!off) return hhmm;
    const parts = String(hhmm).split(":").map(Number);
    const total = (((parts[0] * 60 + (parts[1] || 0) + off) % 1440) + 1440) % 1440;
    return String(Math.floor(total / 60)).padStart(2, "0") + ":" + String(total % 60).padStart(2, "0");
}

// ── v10.2 导航策略：横向跳跃计数 + 每域名标签数上限 ─────────────────────────
// 返回 true = 这个标签页已经被重定向走，调用方必须 return（别再往下跑注入逻辑）。
const _navSeen = {}; // tabId -> 最近处理过的 URL，避免同一次导航被 onUpdated 记多笔
async function handleNavPolicies(tabId, dom, url) {
    if (!dom || !url || !/^https?:/i.test(url)) return false;
    if (_navSeen[tabId] === url) return false;
    _navSeen[tabId] = url;

    const _loc = await getCachedLocal();
    const now = Date.now();

    // 豁免名单 / 临时解锁窗口里的站点：不计数、不拦
    if (isHostExempt(dom, _loc, now)) return false;

    // 类别级规则要展开成具体域名，才能和下面读的 _hopState[<具体域名>] 对上键
    const rules = expandCategoryRules(_loc.blockRules || [], _loc.categoryRules || [], _loc.siteCategories || [], _loc.hiddenDefaultSites || [])
        .filter(r => !ruleIsExpired(r, now) && !r.paused);

    // 1) 每域名标签数上限（settings.tabLimit，0 = 关）
    try {
        const settings = (await getCachedSync()).settings || {};
        const limit = Number(settings.tabLimit) || 0;
        if (limit > 0) {
            const all = await chrome.tabs.query({});
            const sameHost = all.filter(t => t.url && domain(t.url) === dom);
            if (sameHost.length > limit) {
                await chrome.tabs.update(tabId, {
                    url: chrome.runtime.getURL("blocked/index.html") + "?r=tab_limit&d=" + safeBtoa(dom) + "&l=" + limit
                }).catch(() => {});
                // 直接返回：不然下面 hop 段还会再 tabs.update 一次，把理由覆盖成 hop_guard
                return true;
            }
        }
    } catch (_) {}

    // 2) 横向跳跃检测（hop guard）：窗口内反复回到同一站点 → 拦一段时间
    const hopKeys = rules.filter(r => r.hopGuardEnabled && r.domain).map(r => String(r.domain).toLowerCase());
    const hopKey = hopKeys.length ? findMatchingPattern(dom, hopKeys) : null;
    const hopRule = hopKey ? rules.find(r => String(r.domain).toLowerCase() === hopKey && r.hopGuardEnabled) : null;
    if (hopRule) {
        const winMs = Math.max(1, Number(hopRule.hopGuardWindowMins) || 10) * 60000;
        const state = Object.assign({}, (_loc.hopGuardState || {}));
        const st = Object.assign({ windowStart: now, count: 0, blockedUntil: 0 }, state[hopKey] || {});
        if (!st.windowStart || now - st.windowStart > winMs) {
            st.windowStart = now;
            st.count = 0;
        }
        st.count = (Number(st.count) || 0) + 1;
        const maxVisits = Math.max(2, Number(hopRule.hopGuardVisits) || 5);
        let justBlocked = false;
        if (st.count > maxVisits) {
            st.blockedUntil = now + Math.max(1, Number(hopRule.hopGuardBlockMins) || 10) * 60000;
            st.windowStart = now;
            st.count = 0;
            justBlocked = true;
            console.log("[FF] hop guard 触发 " + hopKey + " → 拦到 " + new Date(st.blockedUntil).toLocaleTimeString());
        }
        state[hopKey] = st;
        await sLocal({ hopGuardState: state });
        if (st.blockedUntil > now) {
            if (justBlocked) await updateDNRRules();
            await chrome.tabs.update(tabId, {
                url: chrome.runtime.getURL("blocked/index.html") + "?r=hop_guard&d=" + safeBtoa(dom) + "&hop_ends=" + st.blockedUntil
            }).catch(() => {});
            return true;
        }
    }
    return false;
}

async function handleTabChange() {
    try {
        await restoreState();
        const t = await chrome.windows.getLastFocused().catch(() => null),
            e = t && t.focused && t.id !== chrome.windows.WINDOW_ID_NONE;
        let a = null,
            s = null,
            incognitoTab = false;
        if (e) {
            const e = await chrome.tabs.query({
                active: !0,
                windowId: t.id
            }).catch(() => []);
            if (e && e.length && e[0].url) {
                a = domain(e[0].url);
                s = e[0].id;
                incognitoTab = !!e[0].incognito;
                if (e[0].favIconUrl) {
                    saveFavicon(a, e[0].favIconUrl);
                }
            }
        }
        
        let localData = await getCachedLocal();
        const neverTrack = localData.neverTrackDomains || [];
        const incognitoBlocked = await incognitoTrackingBlocked(incognitoTab);
        const trackingDomain = (incognitoBlocked || isNeverTrack(a, neverTrack)) ? null : a;

        if (a && s) {
            if (!_injectedCSSTabs[s] || _injectedCSSTabs[s].domain !== a) {
                _injectedCSSTabs[s] = { domain: a, rules: {} };
            }
            let t = await getCachedLocal(),
                e = t.granularRules || {},
                matchDom = findMatchingPattern(a, Object.keys(e));
            if (matchDom && e[matchDom]) {
                for (let rule in e[matchDom]) {
                    if (e[matchDom][rule] === true && CSS_MAP[rule]) {
                        if (!_injectedCSSTabs[s].rules[rule]) {
                            _injectedCSSTabs[s].rules[rule] = true;
                            chrome.scripting.insertCSS({
                                target: { tabId: s },
                                css: CSS_MAP[rule],
                                origin: "USER"
                            }).catch(() => { });
                        }
                    }
                }
            }
        }
        await safeUpdateSession(async () => {
            const o = (await gSession(["activeSession"])).activeSession || {
                domain: null,
                startTime: null,
                visitStartTime: null,
                accumulatedTime: 0
            };
            if (o.domain === trackingDomain) return;
            if (o.domain && o.startTime) {
                const t = Math.floor((Date.now() - o.startTime) / 1e3);
                if (t > 0) {
                    const elapsed = capElapsed(t);
                    if (elapsed > 0) {
                        const syncData = await getCachedSync();
                        const settings = syncData.settings || {};
                        const minVisitSecs = settings.minVisitSecs || 0;
                        const visitDuration = Math.floor((Date.now() - (o.visitStartTime || o.startTime)) / 1000);
                        if (visitDuration >= minVisitSecs) {
                            const flushSecs = elapsed + (o.accumulatedTime || 0);
                            await safeFlush(o.domain, flushSecs, o.startTime);
                        }
                    }
                }
            }
            if (trackingDomain) {
                await ensureHeartbeatAlarm();
                await sSession({
                    activeSession: {
                        domain: trackingDomain,
                        startTime: Date.now(),
                        visitStartTime: Date.now(),
                        accumulatedTime: 0,
                        tabId: s
                    }
                });
                updateBadge();
            } else {
                await sSession({
                    activeSession: {
                        domain: null,
                        startTime: null,
                        visitStartTime: null,
                        accumulatedTime: 0,
                        tabId: null
                    }
                });
                updateBadge();
            }
        });
    } catch (t) {
        // Bug fix #5: log instead of silently swallowing — makes debugging possible
        console.warn("[FF] handleTabChange error", t);
    }
}
async function compressOldData() {
    // FF v4.2 (Dexie edition): roll up old days (default 1 year / 365 days) into monthly_rollups,
    // strip heavy `timeline` + `sites` fields but KEEP the day row so streaks + heatmap survive.
    // FF v6.17: throttle to once-per-day so onStartup doesn't iterate every key on every Chrome launch.
    const { lastCompressedAt = 0 } = await gLocal(["lastCompressedAt"]);
    if (Date.now() - lastCompressedAt < 864e5) return; // 24h
    await FFDB.ensureMigrated();
    
    const _ss = await getCachedSync();
    const settings = _ss.settings || {};
    const retentionDays = typeof settings.dataRetentionDays === "number" ? settings.dataRetentionDays : 365;
    if (retentionDays === 0) {
        // 0 means Keep Forever
        await sLocal({ lastCompressedAt: Date.now() });
        return;
    }
    const cutoff = Date.now() - (retentionDays * 864e5);
    const allKeys = await FFDB.getDayKeys();
    const oldKeys = allKeys.filter(k => {
        const pK = k.split("-");
        const t = new Date(parseInt(pK[0], 10), parseInt(pK[1], 10) - 1, parseInt(pK[2], 10)).getTime();
        return !isNaN(t) && t < cutoff;
    });
    if (!oldKeys.length) { await sLocal({ lastCompressedAt: Date.now() }); return; }
    const oldDays = await FFDB.getDays(oldKeys);
    const rollups = await FFDB.getRollups();
    const writeBack = {};
    let touched = false;
    for (const day of oldKeys) {
        const entry = oldDays[day];
        if (!entry) continue;
        // Already rolled up? (no sites/timeline) — skip.
        if (!entry.sites && !entry.timeline) continue;
        if (entry.sites) {
            const catsList = await getAllCats();
            catsList.forEach(c => {
                if (entry[c] === undefined) entry[c] = 0;
            });
            for (const [dom, secs] of Object.entries(entry.sites)) {
                const cat = await categorize(dom);
                entry[cat] = (entry[cat] || 0) + secs;
            }
        }
        const month = day.slice(0, 7);
        if (!rollups[month]) rollups[month] = { days: 0, sites: {} };
        rollups[month].days = (rollups[month].days || 0) + 1;
        for (const k of Object.keys(entry)) {
            if (k === "sites" || k === "timeline") continue;
            if (typeof entry[k] === "number") {
                rollups[month][k] = (rollups[month][k] || 0) + entry[k];
            }
        }
        const topSites = Object.entries(entry.sites || {}).sort((a, b) => b[1] - a[1]).slice(0, 3);
        for (const [dom, secs] of topSites) {
            rollups[month].sites[dom] = (rollups[month].sites[dom] || 0) + secs;
        }
        delete entry.timeline;
        delete entry.sites;
        writeBack[day] = entry;
        touched = true;
    }
    if (touched) {
        await FFDB.bulkSetDays(writeBack);
        await FFDB.setRollups(rollups);
    }

    try {
        const { favicons = {} } = await gLocal(["favicons"]);
        if (Object.keys(favicons).length > 0) {
            const visitedDomains = new Set();
            const allDayKeys = await FFDB.getDayKeys();
            const allDaysData = await FFDB.getDays(allDayKeys);
            for (const dayKey of Object.keys(allDaysData)) {
                const dayEntry = allDaysData[dayKey];
                if (dayEntry && dayEntry.sites) {
                    for (const dom of Object.keys(dayEntry.sites)) {
                        visitedDomains.add(dom.toLowerCase().trim());
                    }
                }
            }
            const currentRollups = await FFDB.getRollups();
            for (const month of Object.keys(currentRollups)) {
                const rollupEntry = currentRollups[month];
                if (rollupEntry && rollupEntry.sites) {
                    for (const dom of Object.keys(rollupEntry.sites)) {
                        visitedDomains.add(dom.toLowerCase().trim());
                    }
                }
            }
            const { cooldownConfig = {}, granularRules = {}, blockRules = [] } = await gLocal(["cooldownConfig", "granularRules", "blockRules"]);
            blockRules.forEach(r => { if (r.domain) visitedDomains.add(r.domain.toLowerCase().trim()); });
            if (cooldownConfig.domains) {
                cooldownConfig.domains.forEach(d => visitedDomains.add(String(d).toLowerCase().trim()));
            }
            if (cooldownConfig.activeDomains) {
                cooldownConfig.activeDomains.forEach(d => visitedDomains.add(String(d).toLowerCase().trim()));
            }
            Object.keys(granularRules).forEach(d => visitedDomains.add(d.toLowerCase().trim()));
            let prunedCount = 0;
            const newFavicons = {};
            for (const [dom, url] of Object.entries(favicons)) {
                const cleanDom = dom.toLowerCase().trim();
                let keep = visitedDomains.has(cleanDom);
                if (!keep) {
                    for (const vDom of visitedDomains) {
                        if (vDom.endsWith("." + cleanDom) || cleanDom.endsWith("." + vDom)) {
                            keep = true;
                            break;
                        }
                    }
                }
                if (keep) {
                    newFavicons[dom] = url;
                } else {
                    prunedCount++;
                }
            }
            if (prunedCount > 0) {
                await sLocal({ favicons: newFavicons });
                console.log(`[FF] Pruned ${prunedCount} unused favicons from storage cache.`);
            }
        }
    } catch (favErr) {
        console.warn("[FF] Failed to prune favicons map:", favErr);
    }

    await sLocal({ lastCompressedAt: Date.now() });
}

function inSchedule(t, e) {
    if (!t || !e) return false;
    const a = new Date,
        s = 60 * a.getHours() + a.getMinutes(),
        [o, i] = t.split(":").map(Number),
        [n, c] = e.split(":").map(Number),
        r = 60 * o + i,
        u = 60 * n + c;
    return r <= u ? s >= r && s < u : s >= r || s < u
}

function isTimeWindowActive(startStr, endStr, days, now = new Date()) {
    if (!startStr || !endStr) return false;
    const daysArr = days || [0, 1, 2, 3, 4, 5, 6];
    const curDow = now.getDay();
    const s = 60 * now.getHours() + now.getMinutes();
    const [o, i] = startStr.split(":").map(Number);
    const [n, c] = endStr.split(":").map(Number);
    const r = 60 * o + i;
    const u = 60 * n + c;
    
    const isTimeActive = r <= u ? s >= r && s < u : s >= r || s < u;
    if (!isTimeActive) return false;
    
    if (r > u && s < u) {
        const yesterdayDow = (curDow + 6) % 7;
        return daysArr.includes(yesterdayDow);
    } else {
        return daysArr.includes(curDow);
    }
}
async function updateRuleDomainsCache() {
    try {
        const _loc = await gLocal(["blockRules", "cooldownConfig", "granularRules", "categoryRules", "siteCategories", "hiddenDefaultSites"]);
        const blockRules = _loc.blockRules || [];
        const cooldownConfig = _loc.cooldownConfig || {};
        const granularRules = _loc.granularRules || {};
        const _now = Date.now();

        const domains = new Set();

        // 1. Add block rule domains（过期的临时规则 / 暂停的规则不算）
        blockRules.forEach(r => {
            if (r.domain && !ruleIsExpired(r, _now) && !r.paused) {
                domains.add(r.domain.toLowerCase().trim());
            }
        });

        // 1.5 v10.2 类别级规则：把成员域名也算进来，内容脚本才肯在这些站点上干活
        const _cats = _loc.siteCategories || {};
        const _hidden = _loc.hiddenDefaultSites || [];
        (_loc.categoryRules || []).forEach(cr => {
            if (!cr || cr.enabled === false || !cr.category) return;
            try {
                domainsForCategory(cr.category, _cats, _hidden).forEach(d => domains.add(d));
            } catch (_) {}
        });

        // 2. Add active cooldown domains
        const cooldowns = cooldownConfig.activeDomains || [];
        cooldowns.forEach(d => {
            domains.add(d.toLowerCase().trim());
        });
        
        // 3. Add domains with at least one active advanced tweak
        Object.entries(granularRules).forEach(([dom, tweaks]) => {
            if (tweaks && typeof tweaks === "object") {
                const hasActiveTweak = Object.values(tweaks).some(val => val === true);
                if (hasActiveTweak) {
                    domains.add(dom.toLowerCase().trim());
                }
            }
        });
        
        // Save the unique sorted domains as an array
        await sLocal({ ruleDomainsCache: Array.from(domains) });
    } catch (err) {
        console.warn("[FF] Error updating ruleDomainsCache:", err);
    }
}

let updateDNRQueue = Promise.resolve();

async function updateDNRRules() {
    let resolvePromise;
    const promise = new Promise((resolve) => {
        resolvePromise = resolve;
    });

    updateDNRQueue = updateDNRQueue.then(async () => {
        try {
            await updateDNRRulesInternal();
        } catch (err) {
            console.error("[FF] Error in updateDNRRules:", err);
        } finally {
            resolvePromise();
        }
    });

    return promise;
}

async function updateDNRRulesInternal() {
    await restoreState();
    await ensureHeartbeatAlarm();
    // FF v6.16 perf: cached reads (was 2 storage round-trips per call).
    const _loc = await getCachedLocal();
const sessionLimitsState = (await gSession(["sessionLimitsState"])).sessionLimitsState || {};
let sessionLimitsChanged = false;
const now = Date.now();
for (const [dom, state] of Object.entries(sessionLimitsState)) {
  if (state.cooldownActiveUntil && now >= state.cooldownActiveUntil) {
    state.cooldownActiveUntil = 0;
    state.spentSecs = 0;
    sessionLimitsChanged = true;
  }
}
if (sessionLimitsChanged) {
  await sSession({ sessionLimitsState });
}
    // v10.2：注意用 slice 复制 —— 下面会把「类别级规则」展开后 push 进来，
    // 直接改 getCachedLocal() 返回的对象会污染缓存，下一轮就会重复展开。
    const t = (_loc.blockRules || []).slice();
    const e = _loc.allowList || [];
    const a = _loc.siteCategories || {};
    const hiddenDefaultSites = _loc.hiddenDefaultSites || [];
    const categoryRules = _loc.categoryRules || [];
    const _nowTs = Date.now();

    // ── v10.2 临时屏蔽：到点的规则整条删掉（只在真有变化时写一次存储） ──
    if (t.length) {
        const _live = t.filter(r => !ruleIsExpired(r, _nowTs));
        if (_live.length !== t.length) {
            t.length = 0;
            _live.forEach(r => t.push(r));
            await sLocal({ blockRules: t });
            console.log("[FF] 清理过期临时规则 " + (_live.length) + " 条剩余");
        }
    }

    // ── v10.2 类别级规则：展开成具体域名。已被具体规则覆盖的域名不动（具体优先），
    //     同一域名只留第一条（重复会让 DNR id 撞车） ──
    const _expanded = expandCategoryRules(t, categoryRules, a, hiddenDefaultSites);
    if (_expanded.length !== t.length) {
        t.length = 0;
        _expanded.forEach(r => t.push(r));
    }

    // ── v10.2 临时放行窗口（拦截页打字写理由换来的 N 分钟）：过期的顺手清掉 ──
    const _unlockRaw = _loc.unlockWindows || {};
    const _unlockHosts = [];
    const _unlockNext = {};
    let _unlockPruned = false;
    Object.keys(_unlockRaw).forEach(h => {
        const until = Number(_unlockRaw[h]) || 0;
        if (until > _nowTs) { _unlockNext[h] = until; _unlockHosts.push(h); }
        else _unlockPruned = true;
    });
    if (_unlockPruned) await sLocal({ unlockWindows: _unlockNext });

    const effectiveAllowList = [...e, ..._unlockHosts];

    const isHiddenDefault = (dom) => {
        if (!dom || !hiddenDefaultSites.length) return false;
        const lower = dom.toLowerCase().trim();
        if (hiddenDefaultSites.includes(lower)) return true;
        const parts = lower.split(".");
        for (let idx = 1; idx < parts.length - 1; idx++) {
            if (hiddenDefaultSites.includes(parts.slice(idx).join("."))) return true;
        }
        return false;
    };
    
    const isAllowListed = (dom) => {
        if (!dom) return false;
        const host = String(dom).toLowerCase().trim();
        // allowList 条目自身也支持通配（如 *.baidu.com）
        return !!findMatchingPattern(host, effectiveAllowList);
    };
    
    const _syn = await getCachedSync();
    const o = _syn.settings || {};
    // FF v4.2: pull only today's row from IDB instead of the entire daily blob.
    const todayEntry = await getTodayData();
    const s = { [todayKey()]: todayEntry || { sites: {} } };
    let i = {};
    let activeCooldowns = [];
    let cooldownBlockActive = {};
    let cooldownPaths = {};
    // v10.2 递增冷却：同一域名今天解锁次数越多，下次等得越久
    const _escalation = _loc.cooldownEscalation || {};
    const _cdSettings = {};
    const _hopState = _loc.hopGuardState || {};
    // FF v6.8: free-time now supports per-window day-of-week
    if (!(o.freeTimeHours || []).some(t => {
        return isTimeWindowActive(t.start, t.end, t.days);
    })) {

        const e = todayKey();
        lastWarnDate !== e && (warnedSitesMemory = {}, lastWarnDate = e);
        const n = s[e]?.sites || {};
        await Promise.all(t.map(async rule => {
            // 新规则引擎（v2）自己处理导航与时间层；不生成 DNR，避免两套判定打架。
            if (typeof isEngineV2Rule === "function" && isEngineV2Rule(rule)) {
                return;
            }
            if (rule.domain && isAllowListed(rule.domain)) {
                return;
            }
            // v10.2 临时屏蔽：到点即失效
            if (ruleIsExpired(rule, _nowTs)) {
                return;
            }
            // v10.2 行内暂停：规则留着但不执行（原来只画了个暂停徽章，DNR 照样拦）
            if (rule.paused) {
                return;
            }
            let shouldBlock = false; // Prevent clashing with outer 'e' constant scope variable!
            let reason = "strict";   // Declare locally to prevent scope bleeding
            let schedEnd = "";

            if (!shouldBlock && (rule.instantBlock || "always" === rule.mode)) {
                shouldBlock = !0;
                reason = "instant";
            }

            if (!shouldBlock && (rule.scheduleEnabled || "schedule" === rule.mode)) {
                let activeSchedEnd = "";
                // v10.2 时段抖动：同一天、同规则偏移固定，DNR 静态规则与 JS 判定一致
                const _jit = rule.scheduleJitterMins;
                const _jnow = new Date();
                const isScheduled = Array.isArray(rule.schedules) && rule.schedules.length
                    ? rule.schedules.some(s => {
                        if (inScheduleJittered(s.start, s.end, _jit, rule.domain, _jnow)) {
                            activeSchedEnd = jitterShiftTime(s.end, _jit, rule.domain, _jnow);
                            return true;
                        }
                        return false;
                    })
                    : inScheduleJittered(rule.scheduleStart, rule.scheduleEnd || "23:59", _jit, rule.domain, _jnow) && (activeSchedEnd = jitterShiftTime(rule.scheduleEnd || "23:59", _jit, rule.domain, _jnow), true);
                if (isScheduled) {
                    shouldBlock = !0;
                    reason = "schedule";
                    schedEnd = activeSchedEnd;
                }
            }

            if (!shouldBlock && (rule.timeLimitEnabled || "time_limit" === rule.mode) && rule.dailyLimitSecs >= 0) {
                // 该规则覆盖的所有主机（含子域、通配）的今天用时合计；allowList 命中的主机不计入
                const spent = Object.keys(n).reduce((sum, host) =>
                    (domainMatches(rule.domain, host) && !isAllowListed(host)) ? sum + (n[host] || 0) : sum, 0);
                const remaining = rule.dailyLimitSecs - spent;
                const timeWarningEnabled = o.timeWarningEnabled !== false;
                const timeWarningSecs = typeof o.timeWarningSecs === "number" ? o.timeWarningSecs : 60;
                
                if (timeWarningEnabled && remaining > 0 && remaining <= timeWarningSecs && !warnedSitesMemory[rule.domain]) {
                    warnedSitesMemory[rule.domain] = !0;
                    (await chrome.tabs.query({})).forEach(tab => {
                        if (tab.url) {
                            const tabDomain = domain(tab.url);
                            if (tabDomain && domainMatches(rule.domain, tabDomain)) {
                                chrome.tabs.sendMessage(tab.id, {
                                    type: "SHOW_NUDGE",
                                    seconds: timeWarningSecs
                                }).catch(() => { })
                            }
                        }
                    });
                }
                if (spent >= rule.dailyLimitSecs) {
                    shouldBlock = !0;
                    reason = "time_limit";
                }
            }

            if (!shouldBlock && rule.sessionLimitEnabled) {
                const state = sessionLimitsState[rule.domain];
                if (state && state.cooldownActiveUntil && Date.now() < state.cooldownActiveUntil) {
                    shouldBlock = !0;
                    reason = "session_limit";
                }
            }

            // v10.2 横向跳跃检测（hop guard）：窗口内来来回回回到同一个站点 →
            // 硬拦一段时间。计数在 noteHopVisit()（tabs.onUpdated）里做，这里只读状态。
            if (!shouldBlock && rule.hopGuardEnabled) {
                const _hs = _hopState[rule.domain];
                if (_hs && Number(_hs.blockedUntil) > Date.now()) {
                    shouldBlock = !0;
                    reason = "hop_guard";
                }
            }

            // v10.2 递增冷却：把「今天第几次解锁」算成有效等待秒数写进 cooldownConfig，
            // 内容脚本的覆盖层直接读 escalatedTimer。
            if (rule.cooldownEnabled && rule.domain) {
                const _esc = _escalation[rule.domain];
                const _cnt = (_esc && _esc.day === todayKey()) ? Math.max(0, Number(_esc.count) || 0) : 0;
                const _base = Math.max(1, Math.min(600, Number(rule.cooldownTimer) || 10));
                const _grown = rule.cooldownEscalate
                    ? Math.min(1800, Math.round(_base * Math.pow(2, Math.min(_cnt, 6))))
                    : _base;
                _cdSettings[rule.domain] = {
                    timer: _base,
                    frequency: rule.cooldownFrequency || "everyVisit",
                    escalate: rule.cooldownEscalate === true,
                    escalatedCount: _cnt,
                    escalatedTimer: _grown
                };
            }

            let cooldownShouldApply = rule.cooldownEnabled;
            if (cooldownShouldApply && Array.isArray(rule.activeDays) && rule.activeDays.length > 0) {
                const _todayDow = new Date().getDay();
                if (!rule.activeDays.includes(_todayDow)) cooldownShouldApply = false;
            } else if (cooldownShouldApply && Array.isArray(rule.activeDays) && rule.activeDays.length === 0) {
                cooldownShouldApply = false;
            }

            if (cooldownShouldApply) {
                // Determine if this rule would result in a hard block right now based on active conditions
                let isRuleBlocked = shouldBlock;
                if (isRuleBlocked && Array.isArray(rule.activeDays) && rule.activeDays.length > 0) {
                    const _todayDow = new Date().getDay();
                    if (!rule.activeDays.includes(_todayDow)) isRuleBlocked = false;
                } else if (Array.isArray(rule.activeDays) && rule.activeDays.length === 0) {
                    isRuleBlocked = false;
                }

                // Only apply the cool-down screen if the site is NOT currently hard-blocked!
                // If it is hard-blocked, we skip the cool-down and let the DNR rule block it immediately.
                if (!isRuleBlocked) {
                    activeCooldowns.push(rule.domain);
                    // 冷却型规则也要带路径限制：blockPaths 只在 shouldBlock 分支写的话，
                    // 纯冷却规则在内容脚本里查不到路径 → 任何页面都弹冷却覆盖层。
                    const _cdPaths = typeof normalizeUrlPaths === "function" ? normalizeUrlPaths(rule.urlPaths) : [];
                    if (_cdPaths.length) cooldownPaths[rule.domain] = _cdPaths;
                }
            }

            if (shouldBlock && Array.isArray(rule.activeDays) && rule.activeDays.length > 0) {
                const _todayDow = new Date().getDay();
                if (!rule.activeDays.includes(_todayDow)) shouldBlock = false;
            } else if (Array.isArray(rule.activeDays) && rule.activeDays.length === 0) {
                shouldBlock = false; // Bug fix: empty activeDays = no days selected — never fire
            }
            if (shouldBlock && rule.domain) {
                const tgt = rule.redirectUrl || (BLOCKED_PAGE + "?r=" + reason + (reason === "time_limit" ? "&l=" + rule.dailyLimitSecs : "") + (reason === "session_limit" ? "&cooldown_ends=" + (sessionLimitsState[rule.domain]?.cooldownActiveUntil || 0) : "") + (reason === "hop_guard" ? "&hop_ends=" + ((_hopState[rule.domain] && _hopState[rule.domain].blockedUntil) || 0) : "") + (reason === "schedule" && schedEnd ? "&sched_end=" + schedEnd : ""));
                const _paths = typeof normalizeUrlPaths === "function" ? normalizeUrlPaths(rule.urlPaths) : [];
                // v10.2：值升级成对象，带上路径限制与理由；resolveRuleForHost 会摊平。
                i[rule.domain] = { target: tgt, urlPaths: _paths, reason: reason };
                if (_paths.length) cooldownPaths[rule.domain] = _paths;
                cooldownBlockActive[rule.domain] = tgt;
            }
        }))
    }
    // Bug#2 fix: collect keys first then delete
    effectiveAllowList.forEach(t => {
        delete i[t];
        Object.keys(i).filter(k => domainMatches(t, k)).forEach(k => delete i[k]);
    });
    _activeRedirects = { ...i };
    _activeAllowList = effectiveAllowList.slice();
    // v10.2：一条规则的 urlPaths 会产生多条 DNR 规则，所以 id 改用递增计数器
    //（以前用 map 索引，多路径会撞 id）。allow 规则仍占 ALLOW_RULE_ID_BASE 以上。
    let _dnrId = 0;
    const _dnrRules = [];
    Object.entries(i).forEach(([dom, hit]) => {
        const target = (hit && typeof hit === "object") ? hit.target : hit;
        const paths = (hit && typeof hit === "object" && Array.isArray(hit.urlPaths)) ? hit.urlPaths : [];
        if (!target) return;
        const isLocal = String(target).startsWith(BLOCKED_PAGE);
        const exclusions = SSO_EXCLUSIONS.filter(ex => ex === dom.toLowerCase().trim() || domainMatches(dom, ex));
        const extra = exclusions.length > 0 ? { excludedRequestDomains: exclusions } : null;
        const variants = paths.length ? paths : [null];
        variants.forEach(p => {
            const condition = ruleToDnrCondition(dom, p, extra);
            if (!condition) return;
            if (isLocal) {
                const [path, query] = String(target).split("?");
                const relativePath = path.startsWith("/") ? path : "/" + path;
                const separator = query ? "&" : "?";
                const fullPath = relativePath + (query ? "?" + query : "") + separator + "d=" + safeBtoa(dom);
                _dnrRules.push({
                    id: ++_dnrId,
                    priority: 1,
                    action: { type: "redirect", redirect: { extensionPath: fullPath } },
                    condition
                });
            } else {
                const targetUrl = String(target).startsWith("http") ? target : ("https://" + target);
                _dnrRules.push({
                    id: ++_dnrId,
                    priority: 1,
                    action: { type: "redirect", redirect: { url: targetUrl } },
                    condition
                });
            }
        });
    });
    effectiveAllowList.map((pattern, a) => ({
        id: ALLOW_RULE_ID_BASE + a + 1,
        priority: 2,
        action: {
            type: "allow"
        },
        condition: domainToDnrCondition(pattern)
    })).filter(r => r.condition).forEach(r => _dnrRules.push(r));
    const n = _dnrRules,
        c = await chrome.declarativeNetRequest.getDynamicRules();

    const areRulesIdentical = (oldRules, newRules) => {
        if (oldRules.length !== newRules.length) return false;
        const oMap = new Map(oldRules.map(r => [r.id, r]));
        for (const nr of newRules) {
            const or = oMap.get(nr.id);
            if (!or) return false;
            if (or.priority !== nr.priority) return false;
            if (or.action?.type !== nr.action?.type) return false;
            if (or.action?.redirect?.url !== nr.action?.redirect?.url) return false;
            if (or.action?.redirect?.extensionPath !== nr.action?.redirect?.extensionPath) return false;
            if (or.condition?.urlFilter !== nr.condition?.urlFilter) return false;
            if (or.condition?.regexFilter !== nr.condition?.regexFilter) return false;
            if (or.condition?.isUrlFilterCaseSensitive !== nr.condition?.isUrlFilterCaseSensitive) return false;
            const oEx = (or.condition?.excludedRequestDomains || []).slice().sort().join(",");
            const nEx = (nr.condition?.excludedRequestDomains || []).slice().sort().join(",");
            if (oEx !== nEx) return false;
        }
        return true;
    };
    if (!areRulesIdentical(c, n)) {
        // DNR 校验失败（例如某条模式不合法）不能让整轮规则更新打挂，
        // JS 侧的 tab 拦截与 _activeRedirects 仍然照常工作。
        try {
            await chrome.declarativeNetRequest.updateDynamicRules({
                removeRuleIds: c.map(t => t.id),
                addRules: n
            });
        } catch (ruleErr) {
            console.warn("[FF] updateDynamicRules 失败，DNR 规则未更新（JS 侧拦截仍然有效）:", ruleErr);
        }
        const r = await chrome.tabs.query({});
        for (let t of r) {
            if (!t.url) continue;
            const e = domain(t.url);
            if (e) {
                const _hit = SSO_EXCLUSIONS.some(ex => domainMatches(ex, e))
                    ? null
                    : resolveRuleForHost(e, i, effectiveAllowList);
                const a = _hit && _hit.domain;
                if (a && hitMatchesUrl(_hit, t.url) && !t.url.includes(chrome.runtime.id)) {
                    let redirectUrl = _hit.target;
                    if (redirectUrl.startsWith(BLOCKED_PAGE)) {
                        const [path, query] = redirectUrl.split("?");
                        const relativePath = path.startsWith("/") ? path.slice(1) : path;
                        const separator = query ? "&" : "?";
                        redirectUrl = chrome.runtime.getURL(relativePath) + (query ? "?" + query : "") + separator + "d=" + safeBtoa(a);
                    } else if (!redirectUrl.startsWith("http")) {
                        redirectUrl = "https://" + redirectUrl;
                    }
                    chrome.tabs.update(t.id, {
                        url: redirectUrl
                    }).catch(() => { })
                }
            }
            // Check if tab is already on the blocked page but needs its reason updated
            const isBlockedPage = t.url.includes(chrome.runtime.id) && t.url.includes("blocked/index.html");
            if (isBlockedPage) {
                try {
                    const uObj = new URL(t.url);
                    const rawTabDom = uObj.searchParams.get("d") || uObj.searchParams.get("domain");
                    if (rawTabDom) {
                        const tabDom = safeAtob(rawTabDom);
                        const _hit = resolveRuleForHost(tabDom, i, effectiveAllowList);
                        let ruleDom = _hit && _hit.domain;
                        if (ruleDom) {
                            let redirectUrl = _hit.target;
                            if (redirectUrl.startsWith(BLOCKED_PAGE)) {
                                const [path, query] = redirectUrl.split("?");
                                const relativePath = path.startsWith("/") ? path.slice(1) : path;
                                const separator = query ? "&" : "?";
                                redirectUrl = chrome.runtime.getURL(relativePath) + (query ? "?" + query : "") + separator + "d=" + safeBtoa(ruleDom);
                            } else if (!redirectUrl.startsWith("http")) {
                                redirectUrl = "https://" + redirectUrl;
                            }
                            const newUObj = new URL(redirectUrl);
                            const oldR = uObj.searchParams.get("r") || uObj.searchParams.get("reason");
                            const newR = newUObj.searchParams.get("r") || newUObj.searchParams.get("reason");
                            if (oldR !== newR) {
                                chrome.tabs.update(t.id, { url: redirectUrl }).catch(() => {});
                            }
                        }
                    }
                } catch (err) {
                    console.warn("[FF] Error updating blocked tab reason:", err);
                }
            }
        }
    }
    try {
        const { cooldownConfig = {} } = await gLocal(["cooldownConfig"]);

        const activeDomainsChanged = (arr1, arr2) => {
            const a1 = arr1 || [];
            const a2 = arr2 || [];
            if (a1.length !== a2.length) return true;
            const s1 = [...a1].sort();
            const s2 = [...a2].sort();
            return s1.some((val, idx) => val !== s2[idx]);
        };

        const blockActiveChanged = (obj1, obj2) => {
            const o1 = obj1 || {};
            const o2 = obj2 || {};
            const k1 = Object.keys(o1).sort();
            const k2 = Object.keys(o2).sort();
            if (k1.length !== k2.length) return true;
            for (let i = 0; i < k1.length; i++) {
                const k = k1[i];
                if (k !== k2[i] || o1[k] !== o2[k]) return true;
            }
            return false;
        };

        // v10.2：settings 里带上递增冷却的有效等待秒数；blockPaths 让内容脚本自己判路径
        const settingsChanged = JSON.stringify(cooldownConfig.settings || {}) !== JSON.stringify(_cdSettings);
        const pathsChanged = JSON.stringify(cooldownConfig.blockPaths || {}) !== JSON.stringify(cooldownPaths);

        if (activeDomainsChanged(cooldownConfig.activeDomains, activeCooldowns) ||
            blockActiveChanged(cooldownConfig.blockActive, cooldownBlockActive) ||
            settingsChanged || pathsChanged) {
            cooldownConfig.activeDomains = activeCooldowns;
            cooldownConfig.blockActive = cooldownBlockActive;
            cooldownConfig.settings = _cdSettings;
            cooldownConfig.blockPaths = cooldownPaths;
            await sLocal({ cooldownConfig });
        }
    } catch (_) {}
    await updateRuleDomainsCache();
}
async function categorize(t) {
    if (!t) return "uncategorized";
    // 已删除 / 未注册的分类统一落到内部兜底桶（统计里的「其他」）。
    const normalize = (cat) => {
        if (!cat || cat === "uncategorized") return "uncategorized";
        return (typeof CAT_ORDER !== "undefined" && Array.isArray(CAT_ORDER) && CAT_ORDER.indexOf(cat) >= 0)
            ? cat
            : "uncategorized";
    };
    // FF v6.16 perf: cached reads (was 1 storage round-trip per tab switch).
    const _loc = await getCachedLocal();
    const e = _loc.siteCategories || {};
    const hidden = _loc.hiddenDefaultSites || [];
    const s = t.split(".");
    if (e[t]) return normalize(e[t]);
    for (let t = 1; t < s.length - 1; t++) {
        const a = s.slice(t).join(".");
        if (e[a]) return normalize(e[a])
    }
    if (hidden.includes(t)) return "uncategorized";
    for (let t = 1; t < s.length - 1; t++) {
        const a = s.slice(t).join(".");
        if (hidden.includes(a)) return "uncategorized";
    }
    if (AUTO_CATEGORIES[t]) return normalize(AUTO_CATEGORIES[t]);
    const i = s.length > 2 ? s.slice(1).join(".") : t;
    if (AUTO_CATEGORIES[i]) return normalize(AUTO_CATEGORIES[i]);
    return "uncategorized";
}
chrome.tabs.onActivated.addListener(handleTabChange);
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
    const url = changeInfo.url || tab.url;
    if (!url) return;

    const dom = domain(url);
    if (!dom) return;

    if (tab.favIconUrl) {
        saveFavicon(dom, tab.favIconUrl);
    }

    // 0.5. Intercept blocked pages and redirect using chrome.tabs.update (avoids Brave's network redirect hang bug)
    if (changeInfo.status === "loading" || changeInfo.url) {
        if (typeof _activeRedirects !== "undefined" && _activeRedirects) {
            const _hit = SSO_EXCLUSIONS.some(ex => domainMatches(ex, dom))
                ? null
                : resolveRuleForHost(dom, _activeRedirects, _activeAllowList);
            const matchedDom = _hit && _hit.domain;
            if (matchedDom && hitMatchesUrl(_hit, url) && !url.includes(chrome.runtime.id)) {
                let redirectUrl = _hit.target;
                if (redirectUrl.startsWith(BLOCKED_PAGE)) {
                    const [path, query] = redirectUrl.split("?");
                    const relativePath = path.startsWith("/") ? path.slice(1) : path;
                    const separator = query ? "&" : "?";
                    redirectUrl = chrome.runtime.getURL(relativePath) + (query ? "?" + query : "") + separator + "d=" + safeBtoa(matchedDom);
                } else if (!redirectUrl.startsWith("http")) {
                    redirectUrl = "https://" + redirectUrl;
                }
                chrome.tabs.update(tabId, { url: redirectUrl }).catch(() => {});
                return;
            }
        }
    }

    // 0.6 v10.2 横向跳跃检测 + 标签数上限：都在真实导航时记一笔
    if ((changeInfo.status === "loading" || changeInfo.url) && !url.includes(chrome.runtime.id)) {
        const _handled = await handleNavPolicies(tabId, dom, url);
        if (_handled) return;
    }

    // 1. Dynamic path blocking/redirection for tweaks (Shorts & Reels)
    if (changeInfo.status === "loading" || changeInfo.url) {
        if (dom === "youtube.com" && url.includes("/shorts")) {
            let r = await getCachedLocal();
            // 豁免名单 / 临时解锁的站点不该被界面精简跳转拦走（与规则引擎口径一致）
            if (!isHostExempt(dom, r)) {
                let gr = r.granularRules || {};
                if (gr["youtube.com"] && gr["youtube.com"]["yt-shorts"] === true) {
                    chrome.tabs.update(tabId, {
                        url: chrome.runtime.getURL("blocked/index.html") + "?r=tweak&d=" + safeBtoa("youtube.com")
                    }).catch(() => {});
                    return;
                }
            }
        }
        if (dom === "instagram.com" && url.includes("/reels")) {
            let r = await getCachedLocal();
            if (!isHostExempt(dom, r)) {
                let gr = r.granularRules || {};
                if (gr["instagram.com"] && gr["instagram.com"]["ig-reels"] === true) {
                    chrome.tabs.update(tabId, {
                        url: chrome.runtime.getURL("blocked/index.html") + "?r=tweak&d=" + safeBtoa("instagram.com")
                    }).catch(() => {});
                    return;
                }
            }
        }
    }

    // 2. CSS Injection Cache Management & Application
    if (changeInfo.status === "loading") {
        // Reset cache on loading so we re-apply styles on fresh page loads
        _injectedCSSTabs[tabId] = { domain: dom, rules: {} };
    } else if (changeInfo.status === "complete" || changeInfo.url) {
        // Only inject when the page is fully complete or during client-side (SPA) URL changes
        if (!_injectedCSSTabs[tabId] || _injectedCSSTabs[tabId].domain !== dom) {
            _injectedCSSTabs[tabId] = { domain: dom, rules: {} };
        }
        
        let r = await getCachedLocal();
        let gr = r.granularRules || {};
        let match = Object.keys(gr).find(k => dom === k || dom.endsWith("." + k));
        if (match && gr[match]) {
            for (let rule in gr[match]) {
                if (gr[match][rule] === true && CSS_MAP[rule]) {
                    if (!_injectedCSSTabs[tabId].rules[rule]) {
                        _injectedCSSTabs[tabId].rules[rule] = true;
                        chrome.scripting.insertCSS({ target: { tabId: tabId }, css: CSS_MAP[rule], origin: "USER" }).catch(() => { });
                    }
                }
            }
        }
    }

    if (tab.active && changeInfo.url) {
        handleTabChange();
    }
});
chrome.tabs.onRemoved.addListener((tabId) => {
    delete _injectedCSSTabs[tabId];
    delete _navSeen[tabId];
});
chrome.windows.onFocusChanged.addListener(async (windowId) => {
    await restoreState();
    if (windowId === chrome.windows.WINDOW_ID_NONE) {
        // OS focus lost completely (user switched to another app). Stop the timer.
        await safeUpdateSession(async () => {
            const o = (await gSession(["activeSession"])).activeSession;
            if (o && o.domain && o.startTime) {
                const t = Math.floor((Date.now() - o.startTime) / 1000);
                if (t > 0) {
                    const elapsed = capElapsed(t);
                    if (elapsed > 0) {
                        await safeFlush(o.domain, elapsed, o.startTime);
                    }
                }
            }
            await sSession({
                activeSession: { domain: null, startTime: null }
            });
        });
        updateBadge();
    } else {
        // Window gained focus (could be a restore from minimize, tab switch, etc.).
        // Always call handleTabChange() so the session + badge are restarted immediately.
        handleTabChange();
    }
});


chrome.idle.onStateChanged.addListener(async state => {
    if ("active" === state) {
        await sSession({ wentIdleAt: 0 });
        handleTabChange();
    } else {
        const syncData = await getCachedSync();
        const settings = syncData.settings || {};
        const trackMedia = settings.trackMedia !== false;
        
        const [_idleSess, _idleLocal, _sessionInfo] = await Promise.all([
            gSession(["activeSession"]),
            gLocal(["idleWhitelist"]),
            gSession(["lastHeartbeatReceivedAt"])
        ]);
        
        const lastHeartbeat = _sessionInfo.lastHeartbeatReceivedAt || 0;
        if (state === "idle" && Date.now() - lastHeartbeat < 20000) {
            return;
        }

        if (trackMedia) {
            const t = await chrome.windows.getLastFocused().catch(() => null);
            if (t) {
                const e = await chrome.tabs.query({
                    active: !0,
                    windowId: t.id
                }).catch(() => []);
                if (e.length > 0 && e[0].audible) {
                    const activeDom = domain(e[0].url);
                    if (activeDom && _idleSess.activeSession && _idleSess.activeSession.domain === activeDom) {
                        return;
                    }
                }
            }
        }

        await safeUpdateSession(async () => {
            const s = _idleLocal.idleWhitelist || [];
            const idleTimeout = settings.idleTimeout || 30;
            const minVisitSecs = settings.minVisitSecs || 0;
            if (_idleSess.activeSession && _idleSess.activeSession.domain) {
                if (s.includes(_idleSess.activeSession.domain)) return;
                const totalElapsed = Math.floor((Date.now() - _idleSess.activeSession.startTime) / 1e3);
                let elapsed = 0;
                if (state === "locked") {
                    // Lock event: record all time up to the lock without subtracting idle threshold
                    elapsed = totalElapsed;
                } else {
                    // Idle event: subtract the idle threshold
                    if (totalElapsed > idleTimeout + 60) {
                        // Sleep/Suspension occurred. Cap the active time before sleep to 0 seconds.
                        elapsed = 0;
                    } else {
                        // Normal idle detection. Subtract the idleTimeout since they were inactive.
                        elapsed = Math.max(0, totalElapsed - idleTimeout);
                    }
                }
                const finalElapsed = capElapsed(elapsed);
                if (finalElapsed > 0) {
                    const visitDuration = Math.floor((Date.now() - (_idleSess.activeSession.visitStartTime || _idleSess.activeSession.startTime)) / 1000);
                    if (visitDuration >= minVisitSecs) {
                        await safeFlush(_idleSess.activeSession.domain, finalElapsed, _idleSess.activeSession.startTime);
                    }
                }
            }
            await sSession({
                activeSession: { domain: null, startTime: null, visitStartTime: null, accumulatedTime: 0, tabId: null },
                wentIdleAt: Date.now()
            });
        });
    }
});
async function updateBadge() {
    // FF v6.18: renamed variables to avoid confusing name collisions
    const _ss = await getCachedSync();
    const cfg = _ss.settings || {};
    if (!1 !== cfg.showBadge) {
        const sess = await gSession(["activeSession"]),
            active = sess.activeSession;
        if (active && active.domain) {
            const todayEntry = await getTodayData();
            const stored = (todayEntry && todayEntry.sites && todayEntry.sites[active.domain]) || 0;
            let extra = 0;
            if (active.startTime) {
                extra = Math.max(0, Math.floor((Date.now() - active.startTime) / 1000));
            }
            const totalSecs = stored + extra;
            const fmtB = (e) => {
                if (!e || e <= 0) return "<1m";
                const m = Math.floor(e / 60);
                if (m < 60) return m > 0 ? m + "m" : "<1m";
                const h = m / 60;
                if (h < 24) return (h === Math.floor(h) ? h : h.toFixed(1)) + "h";
                const d = Math.floor(h / 24), rh = Math.floor(h % 24);
                return rh > 0 ? d + "d " + rh + "h" : d + "d";
            };
            chrome.action.setBadgeText({
                text: fmtB(totalSecs)
            });
            chrome.action.setBadgeBackgroundColor({
                color: "#5C9CFC"
            });
        } else {
            if (!!cfg.showIdleBadge) {
                chrome.action.setBadgeText({ text: "idl" });
                chrome.action.setBadgeBackgroundColor({ color: "#9CA3AF" });
            } else {
                chrome.action.setBadgeText({ text: "" });
            }
        }
    } else {
        chrome.action.setBadgeText({ text: "" });
    }
}

async function computeStreak(dat) {
    const _ss = await getCachedSync();
    const st = _ss.settings || {};
    const minActiveSecs = 60 * (st.heatmapMinActive || 10);
    const days = Object.keys(dat).sort();

    // 没有分类类型后，连续记录 = 连续有记录（当天总时长 >= 阈值）的天数。
    const dayTotal = (entry) => {
        if (!entry) return 0;
        let total = 0;
        if (entry.sites) {
            for (const s of Object.values(entry.sites)) total += (typeof s === "number" ? s : 0);
            return total;
        }
        Object.keys(entry).forEach(k => {
            if (k === "sites" || k === "timeline") return;
            if (typeof entry[k] === "number" && isFinite(entry[k])) total += entry[k];
        });
        return total;
    };
    const checkActiveDay = (dKey) => {
        const entry = dat[dKey];
        if (!entry) return false;
        return dayTotal(entry) >= minActiveSecs;
    };

    let bs = 0,
        bd = null,
        ms = 0,
        tmp = 0,
        lst = null;
    for (const d of days) {
        const total = dayTotal(dat[d]);
        if (total > ms) {
            ms = total;
            bd = d;
        }

        const isActive = checkActiveDay(d);
        if (isActive) {
            if (!lst) tmp = 1;
            else {
                const pD = d.split("-"), pLst = lst.split("-");
                const dateD = new Date(parseInt(pD[0], 10), parseInt(pD[1], 10) - 1, parseInt(pD[2], 10));
                const dateLst = new Date(parseInt(pLst[0], 10), parseInt(pLst[1], 10) - 1, parseInt(pLst[2], 10));
                tmp = 1 === Math.round((dateD - dateLst) / 864e5) ? tmp + 1 : 1
            }
            lst = d, tmp > bs && (bs = tmp)
        }
    }
    let cur = 0,
        td = new Date,
        yd = new Date;
    yd.setDate(yd.getDate() - 1);
    let tdS = `${td.getFullYear()}-${String(td.getMonth() + 1).padStart(2, "0")}-${String(td.getDate()).padStart(2, "0")}`,
        ydS = `${yd.getFullYear()}-${String(yd.getMonth() + 1).padStart(2, "0")}-${String(yd.getDate()).padStart(2, "0")}`,
        tdActive = checkActiveDay(tdS),
        ydActive = checkActiveDay(ydS),
        chk = new Date;
    if (tdActive) chk = td;
    else {
        if (!ydActive) return {
            currentStreak: 0,
            bestStreak: bs,
            bestDay: bd
        };
        chk = yd
    }
    for (; ;) {
        let str = `${chk.getFullYear()}-${String(chk.getMonth() + 1).padStart(2, "0")}-${String(chk.getDate()).padStart(2, "0")}`;
        const isActive = checkActiveDay(str);
        if (!isActive) break;
        cur++, chk.setDate(chk.getDate() - 1);
        if (cur > 3650) break; // safety bound
    }
    return {
        currentStreak: cur,
        bestStreak: bs,
        bestDay: bd
    }
}

async function handle(t, e) {
    await restoreState();
    // 新规则引擎（v2）：所有 ENGINE_* 消息先交给运行时；不是引擎消息返回 null。
    try {
        if (typeof FFEngine !== "undefined" && FFEngine.handleMessage) {
            const _engineRes = await FFEngine.handleMessage(t, e);
            if (_engineRes !== null) return _engineRes;
        }
    } catch (err) {
        console.warn("[FF] engine handle failed", err);
    }
    switch (t.type) {
        case "TRACKING_HEARTBEAT": {
            // 无痕追踪默认关：来自无痕标签页的心跳直接丢掉（连 lastHeartbeatReceivedAt
            // 也不写，否则空闲检测会被无痕页吊着不触发）。
            if (await incognitoTrackingBlocked(!!(e.tab && e.tab.incognito))) return { ok: !0, ignored: "incognito" };
            const domainStr = t.domain;
            const elapsed = Math.min(15, Math.max(1, t.elapsed || 10));
            if (!domainStr) return { ok: !1 };
            await sSession({ lastHeartbeatReceivedAt: Date.now() });
            const senderTabId = e.tab ? e.tab.id : null;
            await safeUpdateSession(async () => {
                const sess = (await gSession(["activeSession"])).activeSession;
                if (sess && sess.domain === domainStr && sess.startTime && (!senderTabId || sess.tabId === senderTabId)) {
                    const elapsedReal = Math.floor((Date.now() - sess.startTime) / 1000);
                    const finalElapsed = Math.min(elapsed, elapsedReal);
                    if (finalElapsed > 0) {
                        const settings = (await getCachedSync()).settings || {};
                        const minVisitSecs = settings.minVisitSecs || 0;
                        const visitDuration = Math.floor((Date.now() - (sess.visitStartTime || sess.startTime)) / 1000);
                        if (visitDuration >= minVisitSecs) {
                            const flushSecs = finalElapsed + (sess.accumulatedTime || 0);
                            await sSession({
                                activeSession: {
                                    domain: domainStr,
                                    startTime: Date.now(),
                                    visitStartTime: sess.visitStartTime || sess.startTime,
                                    accumulatedTime: 0,
                                    tabId: sess.tabId
                                }
                            });
                            await safeFlush(domainStr, flushSecs, Date.now() - finalElapsed * 1000);
                            // 限时锁（lockType=LIMIT）按真实前台时间累计：结算成功后 fire-and-forget，
                            // 统计失败不影响心跳返回，更不能挡住消息（MV3 里慢一拍 SW 就被回收）。
                            try {
                                if (typeof FFEngine !== "undefined" && FFEngine.noteUsage) {
                                    Promise.resolve(FFEngine.noteUsage(domainStr, flushSecs)).catch(function () { });
                                }
                            } catch (_) { }
                        } else {
                            await sSession({
                                activeSession: {
                                    domain: domainStr,
                                    startTime: Date.now(),
                                    visitStartTime: sess.visitStartTime || sess.startTime,
                                    accumulatedTime: (sess.accumulatedTime || 0) + finalElapsed,
                                    tabId: sess.tabId
                                }
                            });
                        }
                    }
                }
            });
            updateBadge();
            return { ok: !0 };
        }

        // FF v6.18: Content script fires this the instant the browser is minimized.
        // Stops the timer immediately without waiting for the 60s heartbeat.
        case "TRACKING_VISIBILITY_HIDDEN": {
            // 无痕页隐藏时别去清 / 结算别的窗口（普通窗口）正在跑的会话；
            // 但如果无痕追踪刚被关掉，这个标签页自己的会话要在这里结算掉，否则
            // 每分钟的 alarm 会继续把它算进去，直到下一次切标签。
            if (await incognitoTrackingBlocked(!!(e.tab && e.tab.incognito))) {
                const senderTabId = e.tab ? e.tab.id : null;
                await safeUpdateSession(async () => {
                    const o = (await gSession(["activeSession"])).activeSession;
                    if (!o || !o.domain || !o.startTime) return;
                    if (senderTabId && o.tabId !== senderTabId) return;
                    const finalElapsed = capElapsed(Math.floor((Date.now() - o.startTime) / 1000));
                    if (finalElapsed > 0) {
                        await safeFlush(o.domain, finalElapsed + (o.accumulatedTime || 0), o.startTime);
                    }
                    await sSession({ activeSession: { domain: null, startTime: null, visitStartTime: null, accumulatedTime: 0, tabId: null } });
                });
                updateBadge();
                return { ok: !0 };
            }
            await safeUpdateSession(async () => {
                const o = (await gSession(["activeSession"])).activeSession;
                if (o && o.domain && o.startTime) {
                    const elapsed = Math.floor((Date.now() - o.startTime) / 1000);
                    const finalElapsed = capElapsed(elapsed);
                    if (finalElapsed > 0) {
                        const settings = (await getCachedSync()).settings || {};
                        const minVisitSecs = settings.minVisitSecs || 0;
                        const visitDuration = Math.floor((Date.now() - (o.visitStartTime || o.startTime)) / 1000);
                        if (visitDuration >= minVisitSecs) {
                            const flushSecs = finalElapsed + (o.accumulatedTime || 0);
                            await safeFlush(o.domain, flushSecs, o.startTime);
                        }
                    }
                    await sSession({ activeSession: { domain: null, startTime: null, visitStartTime: null, accumulatedTime: 0, tabId: null } });
                }
            });
            updateBadge();
            return { ok: !0 };
        }

        case "MEDIA_PING": {
            if (await incognitoTrackingBlocked(!!(e.tab && e.tab.incognito))) return { ok: !0 };
            await sSession({ lastMediaPing: Date.now() });
            return { ok: !0 };
        }

        // FF v6.18: Content script fires this the instant the browser is restored.
        // Restarts the session and badge immediately.
        case "TRACKING_VISIBILITY_VISIBLE": {
            if (await incognitoTrackingBlocked(!!(e.tab && e.tab.incognito))) return { ok: !0 };
            await handleTabChange();
            return { ok: !0 };
        }

        case "INJECT_GRANULAR_CSS": {
            // FF v4.4: re-apply granular CSS rules to a tab when the user toggles a tweak.
            try {
                const tabId = t.tabId;
                if (!tabId) return { ok: !1, error: "no tabId" };

                if (t.ruleId && CSS_MAP[t.ruleId]) {
                    if (t.enabled) {
                        await chrome.scripting.insertCSS({ target: { tabId }, css: CSS_MAP[t.ruleId], origin: "USER" }).catch(() => { });
                    } else {
                        await chrome.scripting.removeCSS({ target: { tabId }, css: CSS_MAP[t.ruleId], origin: "USER" }).catch(() => { });
                    }
                    return { ok: !0 };
                }

                const tab = await chrome.tabs.get(tabId).catch(() => null);
                if (!tab || !tab.url) return { ok: !1, error: "no tab" };
                const host = domain(tab.url);
                if (!host) return { ok: !1, error: "no host" };
                const { granularRules: rules = {} } = await getCachedLocal();
                const siteRules = rules[host] || {};

                for (const rId of Object.keys(CSS_MAP)) {
                    await chrome.scripting.removeCSS({ target: { tabId }, css: CSS_MAP[rId], origin: "USER" }).catch(() => { });
                }
                for (const rId of Object.keys(siteRules)) {
                    if (siteRules[rId] && CSS_MAP[rId]) {
                        await chrome.scripting.insertCSS({ target: { tabId }, css: CSS_MAP[rId], origin: "USER" }).catch(() => { });
                    }
                }
                return { ok: !0 };
            } catch (err) {
                return { ok: !1, error: err.message };
            }
        }
        case "STATS_SCRUB_DAY": {
            // Bug #7 fix: invalidate streak cache when day data changes
            _streakCache = null;
            // FF v4.4: subtract `secs` from a domain on a given day in IndexedDB.
            await FFDB.ensureMigrated();
            const day = t.day, dom = t.domain, secs = Math.max(0, t.secs | 0);
            if (!day || !dom || !secs) return { ok: !1 };
            const entry = await FFDB.getDay(day);
            if (!entry || !entry.sites || !entry.sites[dom]) return { ok: !1 };
            const cat = await categorize(dom);
            const cur = entry.sites[dom] || 0;
            const sub = Math.min(secs, cur);
            entry.sites[dom] = Math.max(0, cur - sub);
            entry[cat] = Math.max(0, (entry[cat] || 0) - sub);
            if (entry.sites[dom] === 0) delete entry.sites[dom];
            await FFDB.setDay(day, entry);
            if (day === todayKey()) {
                _todayDataCache = entry;
                _todayDataCacheKey = day;
            }
            // FF v6.17: keep allTimeTotals in sync with manual scrubs.
            try {
                const totals = await getAllTimeTotals();
                if (totals[dom] !== undefined) {
                    totals[dom] = Math.max(0, (totals[dom] || 0) - sub);
                    if (totals[dom] === 0) delete totals[dom];
                    await saveAllTimeTotals(totals);
                }
            } catch (err) {
                console.warn("[FF] Failed to scrub all-time totals:", err);
            }
            return { ok: !0 };
        }
        case "STATS_RESET_ALL": {
            // FF v4.4: wipe Dexie daily_logs + monthly_rollups + activeSession.
            _todayDataCache = null;
            _todayDataCacheKey = "";
            _allTimeTotalsCache = null; // Bug fix #3: invalidate all-time cache on full reset
            _streakCache = null;        // Invalidate streak cache on full reset
            _streakCacheDay = "";
            await FFDB.ensureMigrated();
            await FFDB.clearDays();
            await FFDB.setRollups({});
            try {
                await FFDB.deleteMeta("all_time_totals");
            } catch (_) {}
            // FF v6.17: also clear running totals + allow re-migration after backup restore.
            // Bug#9 fix: remove legacy ghost keys instead of writing empty objects
            await chrome.storage.local.remove(["daily", "monthly_rollups"]);
            await sSession({ activeSession: null });
            await sLocal({
                lastCompressedAt: 0,
            });

            await updateDNRRules();
            return { ok: !0 };
        }
        case "BACKUP_EXPORT": {
            await FFDB.ensureMigrated();
            const daily = await FFDB.getAllDays();
            const rollups = await FFDB.getRollups();
            const local = await gLocal(["blockRules", "allowList", "siteCategories", "granularRules",
                "cooldownConfig", "categoryRules", "contentBlock", "blockPresets", "neverTrackDomains"]);
            const sync = await gSync(["settings", "customCategories"]);
            const payload = {
                version: (chrome.runtime.getManifest && chrome.runtime.getManifest().version) || "unknown",
                exportedAt: Date.now(),
                daily, rollups,
                local,
                settings: sync.settings || {},
                customCategories: sync.customCategories || {}
            };
            // 备份只走「下载到本地」，扩展里不再留快照/历史。
            return {
                ok: !0,
                payload
            };
        }
        case "CLOSE_CURRENT_TAB": {
            if (e && e.tab && e.tab.id) {
                await chrome.tabs.remove(e.tab.id).catch(() => {});
                return { ok: !0 };
            }
            return { ok: !1 };
        }
        case "INVALIDATE_CACHES": {
            _streakCache = null;
            _todayDataCache = null;
            _todayDataCacheKey = "";
            _allTimeTotalsCache = null;
            return { ok: true };
        }
        case "BACKUP_IMPORT": {
            // Bug #7 fix: invalidate streak cache on import since all data changes
            _streakCache = null;
            _todayDataCache = null;
            _todayDataCacheKey = "";
            _allTimeTotalsCache = null; // Bug fix #3: invalidate all-time cache on import
            // FF v4.7: replace all data with provided payload (caller must confirm).
            // FF v6.17: stricter shape validation — daily/rollups/local/settings must be plain objects
            // (not arrays, not strings) and daily values must look like day entries.
            const p = t.payload || {};
            const isPlainObj = (v) => v && typeof v === "object" && !Array.isArray(v);
            if (!isPlainObj(p)) return { ok: !1, error: "invalid payload" };
            const fields = ["daily", "rollups", "local", "settings", "customCategories"];
            for (const f of fields) {
                if (p[f] !== undefined && !isPlainObj(p[f])) {
                    return { ok: !1, error: `invalid field: ${f}` };
                }
            }
            if (isPlainObj(p.daily)) {
                for (const [day, entry] of Object.entries(p.daily)) {
                    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !isPlainObj(entry)) {
                        return { ok: !1, error: `invalid daily entry: ${day}` };
                    }
                }
            }
            if (isPlainObj(p.rollups)) {
                for (const month of Object.keys(p.rollups)) {
                    if (!/^\d{4}-\d{2}$/.test(month) || !isPlainObj(p.rollups[month])) {
                        return { ok: !1, error: `invalid rollup: ${month}` };
                    }
                }
            }
            try {
                await FFDB.ensureMigrated();

                // Snapshot current configuration before clearing storage
                const snapshotSync = await gSync(["settings", "customCategories"]);
                const snapshotLocal = await gLocal([
                    "blockRules", "allowList", "siteCategories", "granularRules",
                    "cooldownConfig", "favicons", "hiddenDefaultSites",
                    "categoryRules", "contentBlock", "blockPresets", "neverTrackDomains"
                ]);

                // Wipe and import days first (if writing fails, local storage won't be cleared)
                await FFDB.clearDays();
                if (isPlainObj(p.daily)) {
                    await FFDB.bulkSetDays(p.daily);
                    await FFDB.optimizeTimelines();
                }
                if (isPlainObj(p.rollups)) await FFDB.setRollups(p.rollups);



                // Merge local configurations
                const mergedLocal = {
                    blockRules: p.local?.blockRules ?? snapshotLocal.blockRules ?? [],
                    allowList: p.local?.allowList ?? snapshotLocal.allowList ?? [],
                    siteCategories: p.local?.siteCategories ?? snapshotLocal.siteCategories ?? {},
                    granularRules: p.local?.granularRules ?? snapshotLocal.granularRules ?? {},
                    cooldownConfig: p.local?.cooldownConfig ?? snapshotLocal.cooldownConfig ?? {},
                    categoryRules: p.local?.categoryRules ?? snapshotLocal.categoryRules ?? [],
                    contentBlock: p.local?.contentBlock ?? snapshotLocal.contentBlock ?? {},
                    blockPresets: p.local?.blockPresets ?? snapshotLocal.blockPresets ?? [],
                    neverTrackDomains: p.local?.neverTrackDomains ?? snapshotLocal.neverTrackDomains ?? [],
                    favicons: p.local?.favicons ?? snapshotLocal.favicons ?? {},
                    hiddenDefaultSites: p.local?.hiddenDefaultSites ?? snapshotLocal.hiddenDefaultSites ?? []
                };
                await sLocal(mergedLocal);

                // Merge settings
                const mergedSettings = {
                    ...(snapshotSync.settings || {}),
                    ...(p.settings || {})
                };
                const mergedCustomCategories = isPlainObj(p.customCategories)
                    ? { ...(snapshotSync.customCategories || {}), ...p.customCategories }
                    : (snapshotSync.customCategories || {});
                await sSync({ settings: mergedSettings, customCategories: mergedCustomCategories });
                if (typeof applyCustomCategories === "function") applyCustomCategories(mergedCustomCategories);

                // Return success immediately to avoid message port timeout on heavy JSON files
                const response = { ok: !0 };

                // FF v6.17: rebuild allTimeTotals from imported days in background.
                (async () => {
                    try {
                        await sLocal({ lastCompressedAt: 0 });
                        try {
                            await FFDB.deleteMeta("all_time_totals");
                        } catch (_) {}
                        await getAllTimeTotals();
                        await updateDNRRules();
                    } catch (err) {
                        console.error("Post-import migration failed", err);
                    }
                })();

                return response;
            } catch (err) {
                return { ok: !1, error: "import failed: " + (err && err.message || err) };
            }
        }
        case "GET_COOLDOWNS": {
            const { cooldownConfig = {} } = await gLocal(["cooldownConfig"]);
            return { cooldowns: cooldownConfig.domains || [], settings: cooldownConfig.settings || {}, reasons: cooldownConfig.reasons || {} };
        }
        case "SET_COOLDOWNS": {
            const { cooldownConfig = {} } = await gLocal(["cooldownConfig"]);
            cooldownConfig.domains = Array.isArray(t.cooldowns) ? t.cooldowns : [];
            await sLocal({ cooldownConfig });
            return { ok: !0 };
        }
        case "SET_COOLDOWN_SETTINGS": {
            if (!t.settings || typeof t.settings !== "object") return { ok: !1, error: "invalid settings" };
            const { cooldownConfig = {} } = await gLocal(["cooldownConfig"]);
            cooldownConfig.settings = t.settings;
            await sLocal({ cooldownConfig });
            return { ok: !0 };
        }
        case "GET_AUTO_CATEGORIES":
            return {
                autoCategories: AUTO_CATEGORIES
            };
        case "TRIGGER_DNR_UPDATE":
            return await updateDNRRules(), {
                ok: !0
            };
        // ── v10.2 拦截页「打字写理由才解锁」：开一个 N 分钟的临时放行窗口 ──
        case "GRANT_UNLOCK": {
            const host = String(t.host || "").toLowerCase().trim();
            if (!host) return { ok: !1, error: "no host" };
            // 理由只用于拦截页摩擦，不再落库（破戒账本已删除）。
            const _sync = await getCachedSync();
            let mins = Math.max(1, Math.min(120, Number(t.mins) || Number((_sync.settings || {}).unlockReasonMins) || 5));
            const now = Date.now();
            const { unlockWindows = {} } = await gLocal(["unlockWindows"]);
            unlockWindows[host] = now + mins * 60000;
            await sLocal({ unlockWindows });
            await updateDNRRules();
            return { ok: !0, until: unlockWindows[host], mins };
        }
        // ── v10.2 冷却覆盖层「等完了、我要继续」：递增冷却的计数在这里 +1 ──
        case "NOTE_COOLDOWN_PASSED": {
            const host = String(t.host || "").toLowerCase().trim();
            if (!host) return { ok: !1 };
            const _loc = await getCachedLocal();
            // 类别级规则展开后才有具体域名可查（不展开的话类别上的递增冷却永远不计数）
            const _cdRules = expandCategoryRules(_loc.blockRules || [], _loc.categoryRules || [], _loc.siteCategories || [], _loc.hiddenDefaultSites || []);
            const keys = _cdRules.filter(r => r.cooldownEnabled && !r.paused && r.domain).map(r => String(r.domain).toLowerCase());
            const key = keys.length ? findMatchingPattern(host, keys) : null;
            if (!key) return { ok: !0, escalated: false };
            const { cooldownEscalation = {} } = await gLocal(["cooldownEscalation"]);
            const today = todayKey();
            const cur = cooldownEscalation[key];
            cooldownEscalation[key] = { day: today, count: (cur && cur.day === today ? Number(cur.count) || 0 : 0) + 1 };
            await sLocal({ cooldownEscalation });
            await updateDNRRules();
            return { ok: !0, escalated: true, count: cooldownEscalation[key].count };
        }
        case "RESET_COOLDOWN_ESCALATION": {
            await sLocal({ cooldownEscalation: {} });
            await updateDNRRules();
            return { ok: !0 };
        }
        case "STATS_GET_DAY": {
            await FFDB.ensureMigrated();
            const data = await FFDB.getDay(t.day || todayKey());
            return { data: data || null };
        }
        case "STATS_GET_RANGE": {
            await FFDB.ensureMigrated();
            const data = await FFDB.getDays(t.days || []);
            return { data };
        }
        case "STATS_GET_ALLTIME_TOTALS": {
            await FFDB.ensureMigrated();
            const totals = await getAllTimeTotals();
            return { allTimeTotals: totals };
        }
        case "STATS_GET_TOTAL_DAYS": {
            await FFDB.ensureMigrated();
            const keys = await FFDB.getDayKeys();
            if (!keys || !keys.length) return { totalDays: 1 };
            const parts = keys[0].split("-");
            const oldestDate = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
            oldestDate.setHours(0, 0, 0, 0);
            const today = new Date();
            today.setHours(0, 0, 0, 0);
            const diffMs = today.getTime() - oldestDate.getTime();
            const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24)) + 1;
            return { totalDays: Math.max(1, diffDays) };
        }
        case "STATS_GET_ROLLUPS": {
            // New in v4.2: monthly summaries for >90 day history.
            await FFDB.ensureMigrated();
            return { rollups: await FFDB.getRollups() };
        }
        case "STATS_GET_STREAK": {
            // Bug #7 fix: cache streak result to avoid expensive getAllDays() on every poll
            // FF v6.18: also invalidate when the calendar day changes (midnight rollover)
            await FFDB.ensureMigrated();
            const _now = Date.now();
            const _today = todayKey();
            if (_streakCache && _streakCacheDay === _today && (_now - _streakCache.ts) < 3600000) {
                return { streak: _streakCache.data };
            }
            const daily = await FFDB.getAllDays();
            // FF v6.7.0: Add currently active session to daily totals before computing streak to eliminate lag
            const sess = (await gSession(["activeSession"])).activeSession;
            if (sess && sess.domain && sess.startTime) {
                const elapsed = Math.floor((Date.now() - sess.startTime) / 1000);
                if (elapsed > 0) {
                    const today = _today;
                    if (!daily[today]) daily[today] = { sites: {} };
                    const cat = await categorize(sess.domain);
                    daily[today][cat] = (daily[today][cat] || 0) + elapsed;
                    daily[today].sites[sess.domain] = (daily[today].sites[sess.domain] || 0) + elapsed;
                }
            }
            const _streakData = await computeStreak(daily);
            _streakCache = { data: _streakData, ts: _now };
            _streakCacheDay = _today;
            return { streak: _streakData };
        }
        case "GET_SITE_CATEGORIES": {
            const {
                siteCategories: t = {}
            } = await gLocal(["siteCategories"]);
            return {
                siteCategories: t
            }
        }
        case "CATEGORIZE_SITE": {
            const {
                siteCategories: e = {},
                hiddenDefaultSites: h = []
            } = await gLocal(["siteCategories", "hiddenDefaultSites"]);
            const clean = sanitizeDomain(t.domain);
            e[t.domain] = t.category;
            e[clean] = t.category;
            const noWww = clean.replace(/^www\./, "");
            if (clean.startsWith("www.")) {
                e[noWww] = t.category;
            } else {
                e["www." + clean] = t.category;
            }
            const newHidden = h.filter(d => d !== clean && d !== noWww && d !== t.domain);
            await sLocal({
                siteCategories: e,
                hiddenDefaultSites: newHidden
            });
            if (_storCache.local && _storCache.local.data) {
                _storCache.local.data.siteCategories = e;
                _storCache.local.data.hiddenDefaultSites = newHidden;
            }
            await updateRules();
            return {
                ok: !0
            };
        }
        case "GET_VISITED_SITES": {
            await FFDB.ensureMigrated();
            const all = await FFDB.getAllDays();
            const visited = new Set();
            for (const entry of Object.values(all)) {
                if (!entry || !entry.sites) continue;
                for (const domain of Object.keys(entry.sites)) {
                    visited.add(domain);
                }
            }
            const { siteCategories = {}, blockRules = [] } = await gLocal(["siteCategories", "blockRules"]);
            Object.keys(siteCategories).forEach(d => visited.add(d));
            blockRules.forEach(r => { if (r.domain) visited.add(r.domain); });
            return {
                visitedSites: Array.from(visited)
            }
        }
        case "UPDATE_IDLE": {
            const _ss = await getCachedSync();
            const t = _ss.settings || {};
            chrome.idle.setDetectionInterval(t.idleTimeout || 30);
            updateBadge();
            return {
                ok: !0
            }
        }
        // ── 内容屏蔽：内容脚本问「这个站现在要隐藏什么 / 滚到哪停」。
        //    lockType=CONTENT 的规则按对象层命中，多条叠加取严格（见 lib/rule-content.js）。 ──
        case "CONTENT_PLAN_GET": {
            const _host = String((t && t.host) || "").trim().toLowerCase().replace(/^www\./, "");
            if (!_host) return { ok: !1, error: "noHost" };
            const { blockRules: _rules = [] } = await gLocal(["blockRules"]);
            const _plan = typeof computeContentPlan === "function"
                ? computeContentPlan(_rules, { kind: "domain", value: _host })
                : { active: false, hideCards: false, keywords: [], scrollFriction: { enabled: false, screens: 3 }, ruleIds: [], ruleNames: [] };
            return { ok: !0, plan: _plan };
        }
        // ── 内容屏蔽：当天总量 / 次数用完 → 强制跳拦截页（内容脚本自己跳可能被拦）──
        case "CONTENT_LIMIT_BLOCK": {
            const _limitTabId = e && e.tab && e.tab.id;
            if (_limitTabId === undefined || _limitTabId === null || _limitTabId < 0) {
                return { ok: !1, error: "noTab" };
            }
            const _limitUrl = chrome.runtime.getURL("blocked/index.html") + "?r=friction&d=" + safeBtoa((t && t.host) || "");
            try {
                await chrome.tabs.update(_limitTabId, { url: _limitUrl });
                return { ok: !0 };
            } catch (err) {
                return { ok: !1, error: String((err && err.message) || err) };
            }
        }
        // ── 锁（已删除的旧锁功能）消息不再处理 ──
        default:
            return {
                ok: !0
            }
    }
}


async function restoreState() {
    try {
        if (chrome?.storage?.session) {
            const sRes = await chrome.storage.session.get(["_injectedCSSTabs", "warnedSitesMemory", "_activeRedirects", "_activeAllowList", "lastWarnDate"]);
            if (sRes._injectedCSSTabs) _injectedCSSTabs = sRes._injectedCSSTabs;
            if (sRes.warnedSitesMemory) warnedSitesMemory = sRes.warnedSitesMemory;
            if (sRes._activeRedirects) _activeRedirects = sRes._activeRedirects;
            if (sRes._activeAllowList) _activeAllowList = sRes._activeAllowList;
            if (sRes.lastWarnDate) lastWarnDate = sRes.lastWarnDate;
        }
    } catch (_) {}
}


async function ensureHeartbeatAlarm() {
    try {
        const alarm = await chrome.alarms.get("tracker_heartbeat");
        if (!alarm) {
            await chrome.alarms.create("tracker_heartbeat", { periodInMinutes: 1 });
        }
    } catch (_) {}
}

async function init() {
    try {
        const { customCategories } = await gSync(["customCategories"]);
        if (customCategories && typeof applyCustomCategories === "function") {
            applyCustomCategories(customCategories);
        }
    } catch (_) {}
    await restoreFlushQueue().catch(() => { }); // Bug#3 fix: restore queued flushes from session storage
    // FF v4.2: migrate chrome.storage.local.daily → IndexedDB on first run, then compact.
    await FFDB.ensureMigrated();
    try { await getAllTimeTotals(); } catch (err) { console.warn("[FF] Failed to build allTimeTotals in init:", err); }
    
    // FF v6.18: Automatically clean up legacy ghost data from storage to save space.
    try { await chrome.storage.local.remove(["daily", "monthly_rollups"]); } catch (_) {}

    // Clean up cooldownPassedAt old timestamps to prevent storage bloat
    try {
        const _res = await chrome.storage.local.get(["cooldownPassedAt"]);
        if (_res && _res.cooldownPassedAt) {
            const _passed = _res.cooldownPassedAt;
            const _now = Date.now();
            let _changed = false;
            for (const [dom, ts] of Object.entries(_passed)) {
                if (typeof ts !== 'number' || (_now - ts) > 86400000) {
                    delete _passed[dom];
                    _changed = true;
                }
            }
            if (_changed) {
                await chrome.storage.local.set({ cooldownPassedAt: _passed });
                console.log("[FF] cleaned up stale cooldownPassedAt bypass entries");
            }
        }
    } catch (_) {}

    // FF v6.18: Migrate 5 disjointed cooldown keys to single cooldownConfig
    try {
        const _oldCd = await gLocal(["cooldownDomains", "cooldownSettings", "cooldownReasons", "cooldownBlockActive", "activeCooldownDomains", "cooldownConfig"]);
        
        const hasOldKeys = _oldCd.cooldownDomains !== undefined || 
                           _oldCd.cooldownSettings !== undefined || 
                           _oldCd.cooldownReasons !== undefined || 
                           _oldCd.cooldownBlockActive !== undefined || 
                           _oldCd.activeCooldownDomains !== undefined;

        if (hasOldKeys && !_oldCd.cooldownConfig) {
            const _newCd = {
                domains: _oldCd.cooldownDomains || [],
                settings: _oldCd.cooldownSettings || {},
                reasons: _oldCd.cooldownReasons || {},
                blockActive: _oldCd.cooldownBlockActive || {},
                activeDomains: _oldCd.activeCooldownDomains || []
            };
            await sLocal({ cooldownConfig: _newCd });
        }
        
        // Always clean up legacy storage keys to keep the database tidy
        await chrome.storage.local.remove([
            "cooldownDomains", "cooldownSettings", "cooldownReasons", 
            "cooldownBlockActive", "activeCooldownDomains", 
            "allTimeTotals", "allTimeMigrated"
        ]);
    } catch (_) {}
    await compressOldData();
    const _scRes = await gLocal(["siteCategories", "presetsPreApplied"]);
    if (!_scRes.presetsPreApplied) {
        const scMap = _scRes.siteCategories || {};
        Object.entries(AUTO_CATEGORIES).forEach(([dom, cat]) => {
            if (!scMap[dom]) scMap[dom] = cat;
        });
        await sLocal({ siteCategories: scMap, presetsPreApplied: true });
    }
    try {
        const _alRes = await gLocal(["allowList", "ssoPreApplied"]);
        if (!_alRes.ssoPreApplied) {
            const al = _alRes.allowList || [];
            const defaults = [
                "accounts.google.com",
                "accounts.youtube.com",
                "login.live.com",
                "login.microsoftonline.com",
                "appleid.apple.com"
            ];
            defaults.forEach(dom => {
                if (!al.includes(dom)) al.push(dom);
            });
            await sLocal({ allowList: al, ssoPreApplied: true });
        }
    } catch (_) {}
    await updateDNRRules();
    const e = await getCachedSync();
    chrome.idle.setDetectionInterval(e.settings?.idleTimeout || 30), await chrome.alarms.create("tracker_heartbeat", {
        periodInMinutes: 1
    }), handleTabChange()
}
chrome.runtime.onMessage.addListener((t, e, a) => (handle(t, e).then(a).catch(t => a({
    error: t.message
})), !0)), chrome.alarms.onAlarm.addListener(async t => {
    await restoreState();
    if ("tracker_heartbeat" === t.name) {
        const _today = todayKey();
        await safeUpdateSession(async () => {
            const t = (await gSession(["activeSession"])).activeSession;
            if (t && t.domain && t.startTime) {
                // Content script handles minimize instantly via TRACKING_VISIBILITY_HIDDEN.
                // Heartbeat only runs here as a safety net (e.g. extension pages with no content script).
                const e = Date.now(),
                    a = Math.floor((e - t.startTime) / 1e3);
                if (a > 0) {
                    const elapsed = capElapsed(a);
                    if (elapsed > 0) {
                        const settings = (await getCachedSync()).settings || {};
                        const minVisitSecs = settings.minVisitSecs || 0;
                        const visitDuration = Math.floor((Date.now() - (t.visitStartTime || t.startTime)) / 1000);
                        if (visitDuration >= minVisitSecs) {
                            const flushSecs = elapsed + (t.accumulatedTime || 0);
                            await safeFlush(t.domain, flushSecs, t.startTime);
                        }
                    }
                }
                await sSession({
                    activeSession: {
                        domain: t.domain,
                        startTime: e,
                        visitStartTime: t.visitStartTime || t.startTime,
                        accumulatedTime: Math.floor((Date.now() - (t.visitStartTime || t.startTime)) / 1000) >= ((await getCachedSync()).settings?.minVisitSecs || 0) ? 0 : (t.accumulatedTime || 0) + (a > 0 ? capElapsed(a) : 0),
                        tabId: t.tabId
                    }
                });
            }
        });
        await updateDNRRules(), await restoreState(), updateBadge();
        // 新规则引擎：每分钟扫一遍已打开标签，处理时间层进入 BLOCK / 自然解锁日志。
        try { if (typeof FFEngine !== "undefined") await FFEngine.enforceOpenTabs(); } catch (_) { }
    }

});
chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "sync" && changes.customCategories && typeof applyCustomCategories === "function") {
        applyCustomCategories(changes.customCategories.newValue);
    }
    if (
        (area === "local" && (changes.allowList || changes.blockRules || changes.siteCategories || changes.categoryRules || changes.unlockWindows)) ||
        (area === "sync" && (changes.settings || changes.customCategories))
    ) {
        updateDNRRules();
    }
});

chrome.storage.onChanged.addListener(async (changes, area) => {
    if (area === "local" && changes.granularRules) {
        const oldRules = changes.granularRules.oldValue || {};
        const newRules = changes.granularRules.newValue || {};
        
        const allDomains = new Set([...Object.keys(oldRules), ...Object.keys(newRules)]);
        for (const dom of allDomains) {
            const oldDomRules = oldRules[dom] || {};
            const newDomRules = newRules[dom] || {};
            
            const allRuleIds = new Set([...Object.keys(oldDomRules), ...Object.keys(newDomRules)]);
            for (const ruleId of allRuleIds) {
                if (oldDomRules[ruleId] !== newDomRules[ruleId]) {
                    const enabled = newDomRules[ruleId] === true;
                    const tabs = await chrome.tabs.query({}).catch(() => []);
                    for (const tab of tabs) {
                        if (tab.id && tab.url) {
                            const tabDom = domain(tab.url);
                            if (tabDom === dom || tabDom.endsWith("." + dom)) {
                                if (CSS_MAP[ruleId]) {
                                    if (enabled) {
                                        await chrome.scripting.insertCSS({ target: { tabId: tab.id }, css: CSS_MAP[ruleId], origin: "USER" }).catch(() => { });
                                    } else {
                                        await chrome.scripting.removeCSS({ target: { tabId: tab.id }, css: CSS_MAP[ruleId], origin: "USER" }).catch(() => { });
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        await updateRuleDomainsCache();
    }
});

// 卸载后不跳任何落地页：上游那份 Google 表单（卸载问卷）和"指到 GitHub 仓库"的过渡做法都已撤掉。
// 空串是官方清空语义（uninstall 时不再打开新标签页）；必须显式调用，否则浏览器里存的旧 URL 仍会生效。
// onInstalled 管重装/更新，onStartup 兜底浏览器重启的老存值。
function clearUninstallUrl() {
    try {
        chrome.runtime.setUninstallURL("");
    } catch (e) {
        console.warn("[FF] Failed to clear uninstall URL", e);
    }
}

// FF v6.17: a single onInstalled / onStartup pair — `init()` does all first-run seeding.
chrome.runtime.onInstalled.addListener(async (details) => {
    try { await init(); } catch (e) { console.warn("[FF] onInstalled init failed", e); }
    clearUninstallUrl();
    // 旧锁功能已删除：重装后把遗留锁数据清掉（不保留备份）
    try { await purgeRemovedLockFeature(); } catch (_) { }
    // 旧「内容层通用屏蔽」全局配置 → CONTENT 规则（一次性）
    try { await migrateContentBlockToRule(); } catch (_) { }
});
chrome.runtime.onStartup.addListener(async () => {
    clearUninstallUrl();
    try {
        try {
            await sSession({
                activeSession: { domain: null, startTime: null, visitStartTime: null, accumulatedTime: 0, tabId: null }
            });
        } catch (_) {}
        await init();
    } catch (e) { console.warn("[FF] onStartup init failed", e); }
});

// =====================================================================
// B站 默认开关播种 + 历史残留清理（个人改动）
// 1) granularRules 只补齐 bilibili.com 下不存在的 17 个开关键，
//    已经关掉的开关不会被重新打开
// 2) 删除历史残留键 bb-topbar-center（顶栏居中）
// 3) 对所有标签页 removeCSS，清掉 4 个历史遗留的顶栏样式表
// =====================================================================
(async () => {
    try {
        const { granularRules } = await gLocal(["granularRules"]);
        const granular = granularRules || {};
        let changed = false;

        // 删除历史残留键 bb-topbar-center
        for (const dom of ["bilibili.com"]) {
            const domRules = granular[dom];
            if (domRules) {
                for (const key of ["bb-topbar-center"]) {
                    if (key in domRules) {
                        delete domRules[key];
                        changed = true;
                    }
                }
            }
        }

        // 只补齐不存在的键，不覆盖用户已经关掉的开关
        const defaults = {
            "bilibili.com": {
                "bb-channel": true,
                "bb-topnav": true,
                "bb-banner": true,
                "bb-swap": true,
                "bb-hdr-vip": true,
                "bb-hdr-history": true,
                "bb-hdr-create": true,
                "bb-hdr-upload": true,
                "bb-hdr-search": true,
                "bb-hdr-avatar": true,
                "bb-black": true,
                "bb-dyn-black": true,
                "bb-dyn-left": true,
                "bb-dyn-oldver": true,
                "bb-dyn-publish": true,
                "bb-dyn-community": true,
                "bb-dyn-wide": true
            }
        };
        for (const [dom, keys] of Object.entries(defaults)) {
            const domRules = granular[dom] || (granular[dom] = {});
            for (const [key, val] of Object.entries(keys)) {
                if (!(key in domRules)) {
                    domRules[key] = val;
                    changed = true;
                }
            }
        }
        if (changed) await sLocal({ granularRules: granular });
    } catch (_) {}

    // 清掉历史遗留的 4 份顶栏样式表
    try {
        const tabs = await chrome.tabs.query({});
        for (const tab of tabs) {
            if (tab.id) {
                for (const css of [
                    ".bili-header__bar { position: relative !important; min-height: 56px !important; } .bili-header__bar .center-search-container { position: absolute !important; left: 50% !important; top: 50% !important; transform: translate(-50%, -50%) !important; margin: 0 !important; z-index: 3 !important; } .bili-header__bar .center-search-container .center-search__bar { width: 420px !important; } .bili-header__bar .right-entry { position: absolute !important; left: calc(50% + 226px) !important; top: 50% !important; transform: translateY(-50%) !important; z-index: 3 !important; }",
                    ".bili-header__bar { position: relative !important; min-height: 56px !important; } .bili-header__bar .center-search-container { position: absolute !important; left: 50vw !important; top: 50% !important; transform: translate(-50%, -50%) !important; margin: 0 !important; width: min(560px, 42vw) !important; z-index: 3 !important; } .bili-header__bar .center-search__bar, .bili-header__bar #nav-searchform, .bili-header__bar .nav-search-input, .bili-header__bar .nav-search-content { width: 100% !important; } .bili-header__bar .right-entry { position: absolute !important; left: calc(50vw + min(280px, 21vw) + 16px) !important; top: 50% !important; transform: translateY(-50%) !important; z-index: 3 !important; }",
                    ".bili-header__bar { position: relative !important; min-height: 56px !important; } .bili-header__bar .center-search-container { position: fixed !important; left: 50vw !important; top: 50vh !important; transform: translate(-50%, -50%) !important; margin: 0 !important; width: min(720px, 56vw) !important; z-index: 2147483000 !important; } .bili-header__bar .center-search__bar { width: 100% !important; height: 52px !important; border-radius: 12px !important; } .bili-header__bar #nav-searchform, .bili-header__bar .nav-search-content { width: 100% !important; height: 100% !important; } .bili-header__bar .nav-search-input { width: 100% !important; height: 100% !important; font-size: 16px !important; } .bili-header__bar .right-entry { position: fixed !important; left: calc(50vw + min(360px, 28vw) + 6px) !important; top: 50vh !important; transform: translateY(-50%) !important; margin: 0 !important; padding-left: 0 !important; z-index: 2147483000 !important; } .bili-header__bar .right-entry .header-avatar-wrap { width: 48px !important; height: 48px !important; margin: 0 !important; } .bili-header__bar .right-entry .header-avatar-wrap img { width: 100% !important; height: 100% !important; border-radius: 50% !important; }",
                    ".bili-header__bar { position: relative !important; min-height: 56px !important; } .bili-header__bar .center-search-container { position: absolute !important; left: 50vw !important; top: 50% !important; transform: translate(-50%, -50%) !important; margin: 0 !important; width: auto !important; z-index: 3 !important; } .bili-header__bar .center-search__bar { width: min(720px, 56vw) !important; height: 52px !important; border-radius: 12px !important; } .bili-header__bar #nav-searchform, .bili-header__bar .nav-search-content { width: 100% !important; height: 100% !important; } .bili-header__bar .nav-search-input { width: 100% !important; height: 100% !important; font-size: 16px !important; } .bili-header__bar .right-entry { position: absolute !important; left: calc(50vw + min(360px, 28vw) + 6px) !important; top: 50% !important; transform: translateY(-50%) !important; margin: 0 !important; padding: 0 !important; width: auto !important; display: flex !important; align-items: center !important; justify-content: flex-start !important; z-index: 3 !important; } .bili-header__bar .right-entry .header-avatar-wrap { order: -1 !important; width: 48px !important; height: 48px !important; margin: 0 !important; } .bili-header__bar .right-entry .header-avatar-wrap img { width: 100% !important; height: 100% !important; border-radius: 50% !important; }"
                ]) {
                    chrome.scripting.removeCSS({ target: { tabId: tab.id }, css, origin: "USER" }).catch(() => {});
                }
            }
        }
    } catch (_) {}
})();

// 旧锁功能已删除：冷启时清理遗留数据。
setTimeout(() => {
    purgeRemovedLockFeature().catch(() => { });
    migrateContentBlockToRule().catch(() => { });
}, 0);

// 新规则引擎：注册导航监听（v2 规则不生成 DNR，由 JS 统一判定）。
try { if (typeof FFEngine !== "undefined") FFEngine.install(); } catch (_) { }
