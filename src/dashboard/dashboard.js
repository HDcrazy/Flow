import { uid, sanitizeDomain, formatTime12 } from "./modules/utils-helpers.js";
import { catColor, catLabel, allCats } from "./modules/category-helpers.js";
import { updDots, showPass, checkGate, promptPinIfEnabled, initPinEventListeners } from "./modules/pin-security.js";

var $ = function (e) {
    return document.getElementById(e)
},
    _barChartInstance = null,
    _trendChartInstance = null,
    _donutChartInstance = null,
    _trendBarChartInstance = null,
    activeTrendView = "line",
    // Bug #8 fix: undo toast stack counter
    _toastStackCount = 0,
    rules = [],
    allowList = [],
    neverTrackDomains = [],
    siteCategories = {},
    visitedSites = [],
    hiddenDefaultSites = [];

window.siteCategories = siteCategories;
window.siteCats = siteCategories;
window.hiddenDefaultSites = hiddenDefaultSites;

var selectedCat = "all";
// 网站分类折叠状态：{ [cat]: true=收起 / false=展开 }；没记录过的默认收起
var catGroupCollapsed = null;
var analyticsRange = 7,
    siteRange = 7,
    trendRange = 7,
    dailyRange = 7,           // FF v4.2: was implicit 45, now defaults to 7d for instant load
    dailyCustomFrom = null,   // FF v4.2: ISO date string (YYYY-MM-DD)
    dailyCustomTo = null,
    overviewCustomFrom = null,  // FF v4.4
    overviewCustomTo = null,    // FF v4.4
    trendCustomFrom = null,     // FF v4.4
    trendCustomTo = null,       // FF v4.4
    currentATab = "overview",
    isBulkMode = !1,
    bulkSelected = new Set,
    // FF v6.16: CAT_META + GRANULAR_SITES used to be redefined here. They now
    // live in src/lib/constants.js so popup.js + dashboard.js stay in sync.
    CAT_META = self.CAT_META || {};
const GRANULAR_SITES_DASHBOARD = self.GRANULAR_SITES || {};

function getLocale() {
    let loc = "";
    if (typeof currentLanguage !== "undefined" && currentLanguage && currentLanguage !== "default" && currentLanguage !== "auto") {
        loc = currentLanguage;
    } else {
        const sel = document.getElementById("lang-sel")?.value;
        if (sel && sel !== "default" && sel !== "auto") {
            loc = sel;
        }
    }
    if (!loc || loc === "auto" || loc === "default") {
        if (typeof chrome !== "undefined" && chrome.i18n && typeof chrome.i18n.getUILanguage === "function") {
            loc = chrome.i18n.getUILanguage();
        } else {
            loc = navigator.language || "en-US";
        }
    }
    return (loc || "en-US").replace(/_/g, "-").replace(/\s+/g, "-");
}

// 数据分析页现在自带标题（h1「数据分析」），不再隐藏页头。
// 这个函数只保留兼容调用点，顺便把旧的「Comparison」标签文案统一成「对比」。
function hideAnalyticsHeader() {
    document.querySelectorAll('[data-atab="trend"]').forEach(e => e.textContent = t_("comparison"));
}

async function applyTheme() {
    const e = await gLocal(["theme"]);
    let currentTheme = e ? e.theme : "dark";
    
    if (currentTheme === "custom" || currentTheme === "rain" || currentTheme === "mountain" || currentTheme === "cinematic") {
        currentTheme = "dark";
        await sLocal({ theme: "dark" });
    }
    
    const t = "light" === currentTheme;
          
    document.documentElement.classList.toggle("light", t);
    document.documentElement.classList.remove("cinematic", "custom");
    document.documentElement.setAttribute("data-os-theme", "nothing");
    
    $("btn-dark-mode") && $("btn-dark-mode").classList.toggle("act", currentTheme === "dark");
    $("btn-light-mode") && $("btn-light-mode").classList.toggle("act", currentTheme === "light");
}

applyTheme();
chrome.storage.onChanged.addListener((e, t) => {
    if ("local" === t) {
        if (e.theme) {
            applyTheme();
            loadAnalytics();
        }
        if (e.siteCategories || e.hiddenDefaultSites) {
            if (e.siteCategories) {
                siteCategories = e.siteCategories.newValue || {};
                window.siteCategories = siteCategories;
                window.siteCats = siteCategories;
            }
            if (e.hiddenDefaultSites) {
                hiddenDefaultSites = e.hiddenDefaultSites.newValue || [];
                window.hiddenDefaultSites = hiddenDefaultSites;
            }
            const activeNav = document.querySelector(".ni.act");
            if (activeNav && activeNav.getAttribute("data-tab") === "sitemanager") {
                renderCategories();
            }
            loadAnalytics();
        }
    }
    if ("sync" === t) {
        if (e.settings) {
            applyTheme();
        }
        if (e.customCategories) {
            if (typeof applyCustomCategories === "function") {
                applyCustomCategories(e.customCategories.newValue);
            }
            renderCategories();
            loadDashboardStreak();
            loadAnalytics();
        }
    }
}); $("btn-dark-mode") && $("btn-dark-mode").addEventListener("click", () => sLocal({
    theme: "dark"
})), $("btn-light-mode") && $("btn-light-mode").addEventListener("click", () => sLocal({
    theme: "light"
}));

function toast(e, t) {
    // Bug #7 fix: dfferentiate toast duration by severity
    const TOAST_DURATION = { ok: 3500, er: 5000, err: 5000 };
    var a = $("toast");
    if (!a) {
        a = document.createElement("div");
        a.id = "toast";
        document.body.appendChild(a);
    } else if (a.parentNode !== document.body) {
        document.body.appendChild(a);
    }
    const isError = t === "er" || t === "err";
    const prefix = isError ? "✗ " : ("ok" === t ? "✓ " : "");
    a.textContent = prefix + (e || t_("settingsSaved"));
    a.style.setProperty("position", "fixed", "important");
    a.style.setProperty("bottom", "40px", "important");
    a.style.setProperty("left", "50%", "important");
    a.style.setProperty("transform", "translateX(-50%) translateY(0)", "important");
    a.style.setProperty("background", isError ? "#ef4444" : "#3B9BFF", "important");
    a.style.setProperty("color", "#000000", "important");
    a.style.setProperty("padding", "12px 24px", "important");
    a.style.setProperty("border-radius", "12px", "important");
    a.style.setProperty("box-shadow", "0 10px 25px -5px rgba(0, 0, 0, 0.5)", "important");
    a.style.setProperty("z-index", "2147483647", "important");
    a.style.setProperty("font-weight", "800", "important");
    a.style.setProperty("font-size", "14px", "important");
    a.style.setProperty("display", "flex", "important");
    a.style.setProperty("align-items", "center", "important");
    a.style.setProperty("gap", "8px", "important");
    a.style.setProperty("opacity", "1", "important");
    a.style.setProperty("visibility", "visible", "important");
    a.style.setProperty("pointer-events", "auto", "important");
    a.style.setProperty("transition", "all 0.3s cubic-bezier(0.16, 1, 0.3, 1)", "important");
    a.className = "toast " + (isError ? "er" : (t || ""));
    void a.offsetHeight;
    clearTimeout(a._tid);
    a._tid = setTimeout(() => {
        a.className = "toast hide";
        a.style.setProperty("display", "none", "important");
        a.style.setProperty("opacity", "0", "important");
        a.style.setProperty("visibility", "hidden", "important");
        a.style.setProperty("pointer-events", "none", "important");
    }, TOAST_DURATION[t] ?? 3500);
}
window.toast = toast;
initPinEventListeners();

document.addEventListener("keydown", e => {
    const confModal = $("confirm-modal");
    if (confModal && !confModal.classList.contains("hide")) {
        if ("Enter" === e.key) {
            e.preventDefault();
            e.stopPropagation();
            $("confirm-modal-yes").click();
        } else if ("Escape" === e.key) {
            e.preventDefault();
            e.stopPropagation();
            $("confirm-modal-no").click();
        }
    } else if ("Escape" === e.key) {
        let closedAny = false;
        const ftModal = $("free-time-modal");
        if (ftModal && !ftModal.classList.contains("hide")) {
            ftModal.classList.add("hide");
            closedAny = true;
        }
        const arModal = $("add-rule-modal");
        if (arModal && !arModal.classList.contains("hide")) {
            arModal.classList.add("hide");
            closedAny = true;
        }
        const sModal = $("scrubModal");
        if (sModal && !sModal.classList.contains("hide")) {
            sModal.classList.add("hide");
            closedAny = true;
        }
        if (closedAny) {
            e.preventDefault();
            e.stopPropagation();
        }
    }
});

let confirmResolver = null;
function showConfirm(title, message, options = {}) {
    const modal = document.getElementById("confirm-modal");
    if (!modal) return Promise.resolve(confirm(message));
    document.getElementById("confirm-modal-title").textContent = title || t_("areYouSure");
    const escapedMessage = String(message)
        .replace(/[&<>'\"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[c] || c))
        .replace(/\n/g, "<br>");
    setSafeHTML(document.getElementById("confirm-modal-message"), escapedMessage);
    const iconWrap = document.getElementById("confirm-modal-icon-wrap");
    const yesBtn = document.getElementById("confirm-modal-yes");
    const noBtn = document.getElementById("confirm-modal-no");
    yesBtn.textContent = options.confirmText || t_("confirm");
    noBtn.textContent = options.cancelText || t_("cancel");
    if (options.isDestructive) {
        if (iconWrap) iconWrap.style.color = "var(--red)";
        yesBtn.style.background = "var(--red)";
        yesBtn.style.borderColor = "var(--red)";
        yesBtn.style.color = "#ffffff";
    } else {
        if (iconWrap) iconWrap.style.color = "var(--amber)";
        yesBtn.style.background = "var(--accent)";
        yesBtn.style.borderColor = "rgba(255,255,255,.08)";
        yesBtn.style.color = "#0a0a0a";
    }
    modal.classList.remove("hide");
    return new Promise((resolve) => {
        confirmResolver = resolve;
    });
}
function initConfirmModal() {
    const modal = document.getElementById("confirm-modal");
    if (!modal) return;
    const yesBtn = document.getElementById("confirm-modal-yes");
    const noBtn = document.getElementById("confirm-modal-no");
    const closeBtn = document.getElementById("confirm-modal-close");
    const closeWithResult = (res) => {
        modal.classList.add("hide");
        if (confirmResolver) {
            const resolve = confirmResolver;
            confirmResolver = null;
            resolve(res);
        }
    };
    yesBtn.onclick = () => closeWithResult(true);
    noBtn.onclick = () => closeWithResult(false);
    closeBtn.onclick = () => closeWithResult(false);
}
initConfirmModal();
let activeScrubDay = null,
    activeScrubDom = null,
    activeScrubSecs = 0;

function injectScrubModal() {
    if (!$("scrubModal")) {
        var e = document.createElement("div");
        e.id = "scrubModal";
        e.className = "overlay hide";
        setSafeHTML(e, `
        <div class="card" style="width: 100%; max-width: 400px; padding: 0; display: flex; flex-direction: column; overflow: hidden; background: var(--bg2); border: 1px solid var(--bd);">
          <div style="padding: 24px 32px 16px; border-bottom: 1px solid var(--bd); display: flex; justify-content: space-between; align-items: center; flex-shrink: 0;">
            <div style="font-size: 20px; font-weight: 800; color: var(--tx); display: flex; align-items: center; gap: 10px;">
              <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="color:var(--purple);"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>
              <span>${t_("reduceTime") || "Reduce Time"}</span>
            </div>
            <button id="scrub-close" style="background:none; border:none; color:var(--tx3); cursor:pointer; padding:4px; display:inline-flex; align-items:center; justify-content:center;">
              <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
            </button>
          </div>
          <div style="padding: 24px 32px; display: flex; flex-direction: column; gap: 20px; overflow-y: auto; flex: 1;">
            <div id="scrub-prompt" style="font-size: 13px; color: var(--tx2); line-height: 1.5;"></div>
            <input type="number" id="scrub-mins" class="inp" style="width: 100%; font-size: 24px; text-align: center; font-weight: 800;" placeholder="${t_("minutes") || "Minutes"}">
          </div>
          <div style="padding: 16px 32px 24px; border-top: 1px solid var(--bd); display: flex; gap: 12px; justify-content: flex-end; flex-shrink: 0;">
            <button class="bs" id="scrub-cancel" style="padding: 10px 20px;">${t_("cancel") || "Cancel"}</button>
            <button class="bp" id="scrub-save" style="padding: 10px 20px; background: var(--red); color: #fff; border-color: var(--red); font-size: 13px; font-weight: 700;">${t_("remove") || "Remove"}</button>
          </div>
        </div>
        `);
        document.body.appendChild(e);
        $("scrub-cancel").onclick = () => $("scrubModal").classList.add("hide");
        $("scrub-close").onclick = () => $("scrubModal").classList.add("hide");
        $("scrub-save").onclick = async () => {
            let e = parseInt($("scrub-mins").value) || 0;
            if (e <= 0) return;
            let t = 60 * e;
            t > activeScrubSecs && (t = activeScrubSecs);
            // FF v4.4: Dexie-aware scrub. Writes to IndexedDB via SW message instead of legacy chrome.storage.local.daily.
            const res = await msg("STATS_SCRUB_DAY", { day: activeScrubDay, domain: activeScrubDom, secs: t });
            if (res && res.ok) { toast(t_("timeAdjusted"), "ok"); loadAnalytics(); }
            else { toast(t_("adjustFailed"), "er"); }
            $("scrubModal").classList.add("hide");
        };
    }
}

function openScrubModal(e, t, a) {
    $("scrubModal") || injectScrubModal();
    activeScrubDay = e;
    activeScrubDom = t;
    activeScrubSecs = a;
    const domainSpan = `<span style="color: var(--tx); font-weight: 700;">${t}</span>`;
    setSafeHTML($("scrub-prompt"), t_("howManyMinutesRemove", [domainSpan]) || `How many minutes do you want to remove for ${domainSpan}?`);
    $("scrub-mins").value = "";
    $("scrub-mins").max = Math.ceil(a / 60);
    $("scrubModal").classList.remove("hide");
    setTimeout(() => $("scrub-mins").focus(), 50);
}
async function renderGranularBlocksUI(force = false) {
    let host = document.getElementById("ff-granular-host") || document.getElementById("tab-sitemanager");
    if (!host) return;
    let t = document.getElementById("granular-ui-wrapper");
    if (!t) {
        t = document.createElement("div");
        t.id = "granular-ui-wrapper";
        setSafeHTML(t, `
           <div style="font-size:12px;font-weight:800;letter-spacing:.1em;text-transform:uppercase;color:var(--blue);margin:24px 0 12px;display:flex;align-items:center;gap:8px">
               <span style="width:8px;height:8px;border-radius:50%;background:var(--blue)"></span>${t_("advancedSiteTweaksTitle")}
           </div>
           <div id="granular-blocks-grid" style="display:grid;grid-template-columns:repeat(auto-fit, minmax(280px, 1fr));gap:12px;margin-bottom:16px;"></div>
        `);
        host.appendChild(t);
    } else if (t.parentElement !== host) {
        host.appendChild(t);
    }
    let a = document.getElementById("granular-blocks-grid");
    if (!a) return;

    if (a.children.length > 0 && !force) return;

    a.textContent = "";
    var n = (await gLocal(["granularRules"])).granularRules || {};
    const granularSitesMap = (typeof window !== "undefined" && window.GRANULAR_SITES) ? window.GRANULAR_SITES : (self.GRANULAR_SITES || {});
    Object.keys(granularSitesMap).forEach(e => {
        var card = document.createElement("div");
        card.className = "card";
        var i = `<div style="padding:16px; border-bottom:1px solid var(--bd); font-weight:800; display:flex; align-items:center; gap:8px;">${getFav(e)} ${e}</div>`,
            s = '<div style="padding:16px; display:flex; flex-direction:column; gap:12px;">';
        granularSitesMap[e].forEach(t => {
            var checked = n[e] && n[e][t.id] ? "checked" : "";
            const tweakLabel = t_(`tweak_${t.id.replace(/-/g, '_')}`) || t.label;
            s += `\n              <div style="display:flex; justify-content:space-between; align-items:center;">\n                 <span style="font-size:13px; font-weight:600; color:var(--tx2)">${tweakLabel}</span>\n                 <label class="tog"><input type="checkbox" class="g-db-cb" data-d="${e}" data-r="${t.id}" ${checked}><span class="ttrack"></span></label>\n              </div>`;
        });
        s += "</div>";
        setSafeHTML(card, i + s);
        a.appendChild(card);
    });

    document.querySelectorAll(".g-db-cb").forEach(e => {
        e.addEventListener("change", async e => {
            const turningOff = !e.target.checked;
            const okPin = turningOff ? await promptPinIfEnabled("lockTweaks") : true;
            if (okPin) {
                var d = e.target.getAttribute("data-d"),
                    r = e.target.getAttribute("data-r"),
                    val = e.target.checked,
                    rulesMap = (await gLocal(["granularRules"])).granularRules || {};
                rulesMap[d] || (rulesMap[d] = {});
                rulesMap[d][r] = val;
                await sLocal({ granularRules: rulesMap });
            } else e.target.checked = !e.target.checked;
        });
    });
}
window.renderGranularBlocksUI = renderGranularBlocksUI;
async function saveRulesAndSync(newRules) {
    rules = newRules;
    await sLocal({ blockRules: newRules });

    // Sync to cooldownDomains and cooldownSettings for the backend content script
    const cds = [];
    const css = {};
    newRules.forEach(r => {
        if (r.cooldownEnabled) {
            cds.push(r.domain);
            css[r.domain] = {
                timer: parseInt(r.cooldownTimer, 10) || 10,
                frequency: r.cooldownFrequency || "always"
            };
        }
    });

    await msg("SET_COOLDOWNS", { cooldowns: cds });
    await msg("SET_COOLDOWN_SETTINGS", { settings: css });
}

async function loadRules() {
    var e = await gLocal(["blockRules", "allowList", "neverTrackDomains"]);
    const cdResp = await msg("GET_COOLDOWNS");
    const legacyCooldowns = cdResp?.cooldowns || [];
    const legacySettings = cdResp?.settings || {};

    let blRules = e.blockRules || [];
    let migrated = false;

    blRules = blRules.map(r => {
        if (void 0 !== r.mode) {
            r.focusOnly = "focus_only" === r.mode;
            r.timeLimitEnabled = "time_limit" === r.mode;
            r.scheduleEnabled = "schedule" === r.mode || Array.isArray(r.schedules) && r.schedules.length > 0;
            delete r.mode;
        }
        return r;
    });

    // Migrating any separate old cool-downs to unified block rules
    legacyCooldowns.forEach(domain => {
        if (!blRules.some(r => r.domain === domain)) {
            const cfg = legacySettings[domain] || { timer: 10, frequency: "always" };
            blRules.push({
                id: uid(),
                domain: domain,
                category: "distraction",
                instantBlock: false,
                focusOnly: false,
                timeLimitEnabled: false,
                dailyLimitSecs: 0,
                scheduleEnabled: false,
                schedules: [],
                activeDays: null,
                cooldownEnabled: true,
                cooldownTimer: cfg.timer || 10,
                cooldownFrequency: cfg.frequency || "always"
            });
            migrated = true;
        }
    });

    if (migrated) {
        await sLocal({ blockRules: blRules });
    }

    rules = blRules;
    allowList = e.allowList || [];
    neverTrackDomains = e.neverTrackDomains || [];
    renderCombined();
}

function ruleMode(e) {
    var t = [];
    if (e.expiresAt) t.push("Temp");
    if (e.instantBlock) t.push("Always");
    if (e.focusOnly) t.push("Focus");
    if (e.timeLimitEnabled) t.push("Limit");
    if (e.scheduleEnabled) t.push("Schedule");
    if (e.sessionLimitEnabled) t.push("Session");
    if (e.cooldownEnabled) t.push("Cool-down");
    if (e.hopGuardEnabled) t.push("Hop-guard");
    if (Array.isArray(e.urlPaths) && e.urlPaths.length) t.push("Paths");
    if (e.paused) t.push("Paused");
    return t.length ? t.join(", ") : "Always";
}

// v10.2 剩余时间短文案（临时屏蔽 / 反跳跃倒计时都用它）
function fmtDurationShort(ms) {
    if (!(ms > 0)) return "0s";
    const m = Math.floor(ms / 60000);
    if (m >= 60) return Math.floor(m / 60) + "h" + String(m % 60).padStart(2, "0") + "m";
    if (m >= 1) return m + "m";
    return Math.max(0, Math.round(ms / 1000)) + "s";
}

function ruleSchedLabel(e) {
    return e.scheduleEnabled && Array.isArray(e.schedules) && e.schedules.length ? e.schedules.map(e => e.start + "–" + e.end).join(", ") : "—"
}

// 新规则引擎（v2）规则由「规则引擎」卡接管，旧规则管理器不再重复列出。
// 旧规则保持原样：只有带 v2 字段的规则才被过滤。
function isEngineV2RuleAny(raw) {
    if (!raw || typeof raw !== "object") return false;
    try {
        if (typeof window.isEngineV2Rule === "function") return window.isEngineV2Rule(raw);
    } catch (_) {}
    return ["timeModel", "segments", "enforcement", "effectiveFrom", "effectiveTo",
        "unlockConfig", "actionConfig", "protectionConfig", "logConfig", "exceptions",
        "targetExceptions", "whitelistTargets"].some(function (k) {
        return Object.prototype.hasOwnProperty.call(raw, k);
    });
}

async function renderCombined() {
    var e = $("combined-list");
    // 旧规则管理器 UI 已删除；保留函数只给旧调用点兜底，不再渲染。
    if (!e) return;
    e.className = isBulkMode ? "bulk-mode" : "", e.querySelectorAll(".brow").forEach(e => e.remove());

    const activeRules = window.activeRuleTab === "block"
        ? rules.filter(r => !isEngineV2RuleAny(r))
        : (window.activeRuleTab === "allow" ? allowList : neverTrackDomains);
    const hasItems = activeRules.length > 0;

    const empty = $("combined-empty");
    if (empty) {
        if (hasItems) {
            empty.style.display = "none";
        } else {
            empty.style.display = "flex";
            if (window.activeRuleTab === "block") {
                setSafeHTML(empty, `<div style="display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;padding:40px 24px;width:100%;"><svg xmlns="http://www.w3.org/2000/svg" width="52" height="52" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="opacity:0.2;"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg><p style="font-size:16px;font-weight:800;color:var(--tx2);margin:0;">${t_("noRulesYet") || "No rules yet"}</p><p style="font-size:13px;color:var(--tx3);margin:0;text-align:center;">${t_("blockSitesToGetStarted") || "Block distracting sites to get started."}</p></div>`);
            } else if (window.activeRuleTab === "allow") {
                setSafeHTML(empty, `<div style="display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;padding:40px 24px;width:100%;"><svg xmlns="http://www.w3.org/2000/svg" width="52" height="52" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="opacity:0.2;"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path><polyline points="22 4 12 14.01 9 11.01"></polyline></svg><p style="font-size:16px;font-weight:800;color:var(--tx2);margin:0;">${t_("noExceptionsYet") || "No exceptions yet"}</p><p style="font-size:13px;color:var(--tx3);margin:0;text-align:center;">${t_("allowSitesDesc") || "Allow sites that bypass all blocking rules."}</p></div>`);
            } else {
                setSafeHTML(empty, `<div style="display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;padding:40px 24px;width:100%;"><svg xmlns="http://www.w3.org/2000/svg" width="52" height="52" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="opacity:0.2;"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path></svg><p style="font-size:16px;font-weight:800;color:var(--tx2);margin:0;">${t_("noDomainsIgnored") || "No domains ignored"}</p><p style="font-size:13px;color:var(--tx3);margin:0;text-align:center;">${t_("neverTrackDesc") || "Domains on this list will never be tracked for analytics."}</p></div>`);
            }
        }
    }

    if (window.activeRuleTab === "block") {
        rules.filter(r => !isEngineV2RuleAny(r)).forEach(function (t) {
            var a = document.createElement("div");
            const _sd = sanitizeDomain(t.domain);

            let limitText = "—";
            if (t.timeLimitEnabled && t.dailyLimitSecs >= 0) {
                limitText = Math.round(t.dailyLimitSecs / 60) + " min/day";
            }
            // v10.2 临时屏蔽：行里直接倒数还剩多久
            if (t.expiresAt) {
                const _left = Number(t.expiresAt) - Date.now();
                limitText = (limitText !== "—" ? limitText + " / " : "") + "⌛ " + fmtDurationShort(_left);
            }
            if (t.hopGuardEnabled) {
                limitText = (limitText !== "—" ? limitText + " / " : "") + `↩ ${t.hopGuardVisits || 5}/${t.hopGuardWindowMins || 10}m`;
            }
            if (t.cooldownEnabled) {
                limitText = (limitText !== "—" ? limitText + " / " : "") + `⏳ ${t.cooldownTimer || 10}s wait${t.cooldownEscalate ? " ×2" : ""}`;
            }

            let schedText = ruleSchedLabel(t);
            // v10.2 路径级拦截 / 时段抖动，都标在行里
            if (Array.isArray(t.urlPaths) && t.urlPaths.length) {
                schedText = (schedText !== "—" ? schedText + " / " : "") + t.urlPaths.join(" ");
            }
            if (t.scheduleEnabled && Number(t.scheduleJitterMins) > 0) {
                schedText = (schedText !== "—" ? schedText + " / " : "") + `±${t.scheduleJitterMins}m`;
            }
            if (t.cooldownEnabled) {
                const freqLabel = t.cooldownFrequency === "everyVisit" || t.cooldownFrequency === "always" ? t_("everyVisit") : (t.cooldownFrequency === "oncePerDay" || t.cooldownFrequency === "daily" ? t_("oncePerDay") : t_("every10min"));
                schedText = (schedText !== "—" ? schedText + " / " : "") + freqLabel;
            }

            a.className = "brow brow-rules" + (t.paused ? " ff-rule-paused" : ""), setSafeHTML(a, `\n      <input type="checkbox" class="bulk-cb" data-id="${t.id}">\n      <span class="dom" style="display:flex;align-items:center;gap:8px;${t.paused ? "opacity:.55;text-decoration:line-through;" : ""}">${getFav(t.domain)} ${_sd}</span>\n      <span><span class="cbadge" style="background:var(--red-bg);color:var(--red);border:1px solid var(--red-bd)">${t.paused ? t_("pausedBadge") : t_("blockedBadge")}</span></span>\n      <span class="mtxt">${ruleMode(t)}</span>\n      <span class="ltxt">${limitText}</span>\n      <span class="stxt">${schedText}</span>\n      <span class="ract"><button class="bic pause-r" data-id="${t.id}" title="${t.paused ? t_("resumeRuleTitle") : t_("pauseRuleTitle")}">${t.paused ? "▶" : "⏸"}</button><button class="bic edit-r" data-id="${t.id}" title="${t_("editRuleTitle")}">${FlowIcons.get("edit", { size: 12 })}</button><button class="bic del del-r" data-id="${t.id}" title="${t_("deleteRuleTitle")}">${FlowIcons.get("close", { size: 12 })}</button></span>`), document.getElementById("combined-list-rows").appendChild(a)
        });
    } else if (window.activeRuleTab === "allow") {
        allowList.forEach(function (t) {
            var a = document.createElement("div");
            const _sa = sanitizeDomain(t);
            a.className = "brow brow-rules allow-row", setSafeHTML(a, `\n      <input type="checkbox" class="bulk-cb" data-d="${_sa}">\n      <span class="dom" style="display:flex;align-items:center;gap:8px;">${getFav(t)} ${_sa}</span>\n      <span><span class="cbadge" style="background:var(--accent-bg);color:var(--accent);border:1px solid var(--accent-bd)">${t_("allowedBadge")}</span></span>\n      <span class="mtxt" style="color:var(--tx3)">${t_("alwaysAccessible")}</span><span class="ltxt">—</span><span class="stxt">—</span>\n      <span class="ract"><button class="bic del del-a" data-d="${_sa}" title="${t_("deleteRuleTitle")}"><svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg></button></span>`), document.getElementById("combined-list-rows").appendChild(a)
        });
    } else if (window.activeRuleTab === "never") {
        neverTrackDomains.forEach(function (t) {
            var a = document.createElement("div");
            const _sn = sanitizeDomain(t);
            a.className = "brow brow-rules never-row", setSafeHTML(a, `\n      <input type="checkbox" class="bulk-cb" data-n="${_sn}">\n      <span class="dom" style="display:flex;align-items:center;gap:8px;">${getFav(t)} ${_sn}</span>\n      <span><span class="cbadge" style="background:rgba(168,85,247,0.15);color:#A855F7;border:1px solid rgba(168,85,247,0.3)">${t_("neverTrack")}</span></span>\n      <span class="mtxt" style="color:var(--tx3)">${t_("privacyNeverTracked")}</span><span class="ltxt">—</span><span class="stxt">—</span>\n      <span class="ract"><button class="bic del del-n" data-n="${_sn}" title="${t_("deleteRuleTitle")}"><svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg></button></span>`), document.getElementById("combined-list-rows").appendChild(a)
        });
    }

    e.querySelectorAll(".edit-r").forEach(e => e.addEventListener("click", async () => {
        const id = e.getAttribute("data-id");
        await promptPinIfEnabled("lockRules") && openModal(id)
    }));
    // v10.2 行内暂停：不删规则，只是先不执行
    e.querySelectorAll(".pause-r").forEach(btn => btn.addEventListener("click", async () => {
        const id = btn.getAttribute("data-id");
        if (!await promptPinIfEnabled("lockRules")) return;
        const rule = rules.find(r => r.id === id);
        if (!rule) return;
        rule.paused = !rule.paused;
        await saveRulesAndSync(rules);
        await msg("TRIGGER_DNR_UPDATE");
        renderCombined();
        toast(rule.paused ? (t_("rulePausedToast") || "Rule paused") : (t_("ruleResumedToast") || "Rule resumed"), "ok");
    }));
    e.querySelectorAll(".del-r").forEach(e => e.addEventListener("click", () => {
        delRule(e.getAttribute("data-id"));
    }));
    e.querySelectorAll(".del-a").forEach(e => e.addEventListener("click", () => delAllow(e.getAttribute("data-d"))));
    e.querySelectorAll(".del-n").forEach(e => e.addEventListener("click", () => delNever(e.getAttribute("data-n"))));
    e.querySelectorAll(".bulk-cb").forEach(e => {
        e.addEventListener("change", () => {
            let t = e.getAttribute("data-id") || e.getAttribute("data-d") || e.getAttribute("data-n");
            e.checked ? bulkSelected.add(t) : bulkSelected.delete(t)
        })
    });
}
// 解析：规则引擎卡保存/删除/开关成功后刷新旧规则表（v2 已从旧表过滤）。
window.FFRules = window.FFRules || { refresh: renderCombined, all: () => rules };

async function delNever(e) {
    if (!await promptPinIfEnabled("lockRules")) return;
    let t = await gLocal(["neverTrackDomains"]);
    const _deletedNever = e;
    neverTrackDomains = (neverTrackDomains = t.neverTrackDomains || []).filter(t => t !== e);
    await sLocal({ neverTrackDomains: neverTrackDomains });
    renderCombined();
    let _undoneNever = false;
    const _undoBtnN = document.createElement("button");
    _undoBtnN.textContent = t_("undo10s"); _undoBtnN.style.cssText = "margin-left:12px;background:var(--bg4);border:1px solid var(--bd2);color:var(--tx);border-radius:8px;padding:4px 12px;font-size:12px;font-weight:700;cursor:pointer;";
    _undoBtnN.onclick = async () => {
        if (_undoneNever) return; _undoneNever = true;
        const _r2 = await gLocal(["neverTrackDomains"]); const _arr = _r2.neverTrackDomains || [];
        if (!_arr.includes(_deletedNever)) _arr.push(_deletedNever);
        neverTrackDomains = _arr; await sLocal({ neverTrackDomains: neverTrackDomains });
        renderCombined(); toast(t_("undoNeverTrackRestored"), "ok");
    };
    const _stackIdxN = _toastStackCount++;
    const _bottomPxN = 80 + _stackIdxN * 62;
    const _tdN = document.createElement("div");
    _tdN.style.cssText = `display:flex;align-items:center;gap:4px;position:fixed;bottom:${_bottomPxN}px;left:50%;transform:translateX(-50%);background:var(--bg3);border:1px solid var(--bd2);color:var(--tx);padding:10px 18px;border-radius:12px;font-size:14px;font-weight:700;z-index:9999;box-shadow:var(--shadow-md);`;
    setSafeHTML(_tdN, "<span>" + t_("neverTrackRemoved") + "</span>"); _tdN.appendChild(_undoBtnN);
    document.body.appendChild(_tdN);
    let _secs = 10;
    const _cdown = setInterval(() => { _secs--; if (!_undoneNever && _undoBtnN.parentNode) _undoBtnN.textContent = t_("undoXs", [_secs]); if (_secs <= 0) clearInterval(_cdown); }, 1000);
    setTimeout(() => { clearInterval(_cdown); _tdN.remove(); _toastStackCount = Math.max(0, _toastStackCount - 1); }, 10000);
}

async function delRule(e) {
    if (!await promptPinIfEnabled("lockRules")) return;
    const _deleted = rules.find(r => r.id === e);
    rules = rules.filter(t => t.id !== e);
    await saveRulesAndSync(rules);
    await msg("TRIGGER_DNR_UPDATE"); renderCombined();
    // FF v6.18: Undo toast — 10-second window with live countdown (was 5s)
    if (_deleted) {
        let _undone = false;
        const _undoBtn = document.createElement("button");
        _undoBtn.textContent = t_("undo10s"); _undoBtn.style.cssText = "margin-left:12px;background:var(--bg4);border:1px solid var(--bd2);color:var(--tx);border-radius:8px;padding:4px 12px;font-size:12px;font-weight:700;cursor:pointer;";
        _undoBtn.onclick = async () => {
            if (_undone) return; _undone = true;
            rules.push(_deleted);
            await saveRulesAndSync(rules);
            await msg("TRIGGER_DNR_UPDATE"); renderCombined(); toast(t_("undoRuleRestored"), "ok");
        };
        const _stackIdx = _toastStackCount++;
        const _bottomPx = 80 + _stackIdx * 62;
        const _td = document.createElement("div");
        _td.style.cssText = `display:flex;align-items:center;gap:4px;position:fixed;bottom:${_bottomPx}px;left:50%;transform:translateX(-50%);background:var(--bg3);border:1px solid var(--bd2);color:var(--tx);padding:10px 18px;border-radius:12px;font-size:14px;font-weight:700;z-index:9999;box-shadow:var(--shadow-md);animation:fadeIn .2s;`;
        setSafeHTML(_td, "<span>" + t_("ruleDeleted") + "</span>"); _td.appendChild(_undoBtn);
        document.body.appendChild(_td);
        let _secs = 10;
        const _cdown = setInterval(() => { _secs--; if (!_undone && _undoBtn.parentNode) _undoBtn.textContent = t_("undoXs", [_secs]); if (_secs <= 0) clearInterval(_cdown); }, 1000);
        setTimeout(() => { clearInterval(_cdown); _td.remove(); _toastStackCount = Math.max(0, _toastStackCount - 1); }, 10000);
    }
}
async function delAllow(e) {
    if (!await promptPinIfEnabled("lockRules")) return;
    let t = await gLocal(["allowList"]);
    const _deletedAllow = e;
    allowList = (allowList = t.allowList || []).filter(t => t !== e);
    await sLocal({ allowList: allowList });
    await msg("TRIGGER_DNR_UPDATE"); renderCombined();
    // FF v6.18: undo allow-rule — 10 seconds with live countdown
    let _undoneAllow = false;
    const _undoBtnA = document.createElement("button");
    _undoBtnA.textContent = t_("undo10s"); _undoBtnA.style.cssText = "margin-left:12px;background:var(--bg4);border:1px solid var(--bd2);color:var(--tx);border-radius:8px;padding:4px 12px;font-size:12px;font-weight:700;cursor:pointer;";
    _undoBtnA.onclick = async () => {
        if (_undoneAllow) return; _undoneAllow = true;
        const _r2 = await gLocal(["allowList"]); const _arr = _r2.allowList || [];
        if (!_arr.includes(_deletedAllow)) _arr.push(_deletedAllow);
        allowList = _arr; await sLocal({ allowList: _arr });
        await msg("TRIGGER_DNR_UPDATE"); renderCombined(); toast(t_("undoAllowRuleRestored"), "ok");
    };
    const _stackIdxA = _toastStackCount++;
    const _bottomPxA = 80 + _stackIdxA * 62;
    const _tdA = document.createElement("div");
    _tdA.style.cssText = `display:flex;align-items:center;gap:4px;position:fixed;bottom:${_bottomPxA}px;left:50%;transform:translateX(-50%);background:var(--bg3);border:1px solid var(--bd2);color:var(--tx);padding:10px 18px;border-radius:12px;font-size:14px;font-weight:700;z-index:9999;box-shadow:var(--shadow-md);`;
    setSafeHTML(_tdA, "<span>" + t_("allowRuleRemoved") + "</span>"); _tdA.appendChild(_undoBtnA);
    document.body.appendChild(_tdA);
    let _secsA = 10;
    const _cdownA = setInterval(() => { _secsA--; if (!_undoneAllow && _undoBtnA.parentNode) _undoBtnA.textContent = t_("undoXs", [_secsA]); if (_secsA <= 0) clearInterval(_cdownA); }, 1000);
    setTimeout(() => { clearInterval(_cdownA); if (!_undoneAllow) toast(t_("removed"), "ok"); _tdA.remove(); _toastStackCount = Math.max(0, _toastStackCount - 1); }, 10000);
}

function renderScheduleSlots(e) {
    var t = $("schedule-slots");
    t.textContent = "", (e || []).forEach((e, a) => {
        var n = document.createElement("div");
        n.className = "sched-slot", n.style.cssText = "display:flex;align-items:center;gap:12px;margin-bottom:12px;background:var(--bg3);padding:12px 16px;border-radius:12px;border:1px solid var(--bd)", setSafeHTML(n, `<span style="font-size:13px;color:var(--tx2);font-weight:700">From</span><input type="time" class="inp sched-start" value="${e.start || "09:00"}" style="flex:1"/>\n      <span style="font-size:13px;color:var(--tx2);font-weight:700">to</span><input type="time" class="inp sched-end" value="${e.end || "21:00"}" style="flex:1"/>\n      <button class="bic del rm-slot" data-idx="${a}">✕</button>`), t.appendChild(n)
    }), t.querySelectorAll(".rm-slot").forEach(e => e.addEventListener("click", () => {
        var t = getSlots();
        t.splice(parseInt(e.getAttribute("data-idx"), 10), 1), renderScheduleSlots(t)
    }))
}

function getSlots() {
    var e = [];
    return $("schedule-slots").querySelectorAll(".sched-slot").forEach(t => {
        var a = t.querySelector(".sched-start").value,
            n = t.querySelector(".sched-end").value;
        a && n && e.push({
            start: a,
            end: n
        })
    }), e
}

function normalizeCdFreq(f) {
    if (!f || f === "always") return "everyVisit";
    if (f === "daily") return "oncePerDay";
    if (f === "session") return "every10min";
    return f;
}

function openModal(e) {
    var t = rules.find(t => t.id === e);
    if (!t) return;
    $("m-id").value = e;
    $("cat-inp").value = t.domain;
    $("cat-redir").value = t.redirectUrl || "";
    let isInstant = !!t.instantBlock;
    let isTimeLimit = !!t.timeLimitEnabled;

    // Cool-down Settings
    $("m-cd-wait").value = t.cooldownTimer || 10;
    $("m-cd-freq").value = normalizeCdFreq(t.cooldownFrequency);

    if (isInstant) {
        isTimeLimit = true;
        $("m-lim").value = 0;
    } else {
        $("m-lim").value = (t.dailyLimitSecs !== undefined && t.dailyLimitSecs !== null) ? Math.round(t.dailyLimitSecs / 60) : 30;
    }

    $("m-mode-limit").checked = isTimeLimit;
    $("m-mode-schedule").checked = !!t.scheduleEnabled;
    $("m-mode-cooldown").checked = !!t.cooldownEnabled;
    $("m-mode-session").checked = !!t.sessionLimitEnabled;

    $("mf-tl").style.display = isTimeLimit ? "block" : "none";
    $("mf-sc").style.display = t.scheduleEnabled ? "block" : "none";
    $("mf-cd").style.display = t.cooldownEnabled ? "block" : "none";
    $("mf-session").style.display = t.sessionLimitEnabled ? "block" : "none";

    $("m-session-limit").value = t.sessionLimitSecs ? Math.round(t.sessionLimitSecs / 60) : 5;
    $("m-session-cooldown").value = t.sessionCooldownSecs ? Math.round(t.sessionCooldownSecs / 60) : 10;

    // v10.2 高级字段回填
    if ($("m-urlpaths")) $("m-urlpaths").value = Array.isArray(t.urlPaths) ? t.urlPaths.join(", ") : "";
    if ($("m-expires")) $("m-expires").value = t.expiresAt ? "keep" : "0";
    if ($("m-jitter")) $("m-jitter").value = Number(t.scheduleJitterMins) || 0;
    if ($("m-cd-escalate")) $("m-cd-escalate").checked = !!t.cooldownEscalate;
    if ($("m-hop-enable")) $("m-hop-enable").checked = !!t.hopGuardEnabled;
    if ($("m-hop-visits")) $("m-hop-visits").value = Number(t.hopGuardVisits) || 5;
    if ($("m-hop-window")) $("m-hop-window").value = Number(t.hopGuardWindowMins) || 10;
    if ($("m-hop-block")) $("m-hop-block").value = Number(t.hopGuardBlockMins) || 10;
    if ($("m-paused")) $("m-paused").checked = !!t.paused;
    if (typeof renderDayBar === "function") renderDayBar();

    renderScheduleSlots(Array.isArray(t.schedules) && t.schedules.length ? t.schedules : t.scheduleEnabled && t.scheduleStart ? [{
        start: t.scheduleStart,
        end: t.scheduleEnd || "21:00"
    }] : [{
        start: "09:00",
        end: "21:00"
    }]);
    const _allDays = [0, 1, 2, 3, 4, 5, 6];
    const _activeDays = Array.isArray(t.activeDays) ? t.activeDays : _allDays;
    document.querySelectorAll('.m-day-cb').forEach(cb => {
        const fresh = cb.cloneNode(true);
        cb.parentNode.replaceChild(fresh, cb);
    });
    document.querySelectorAll('.m-day-cb').forEach(cb => {
        cb.checked = _activeDays.includes(parseInt(cb.value));
        const _lbl = cb.closest('label') || cb.parentElement;
        if (_lbl) {
            _lbl.style.background = cb.checked ? 'var(--accent-bg)' : '';
            _lbl.style.borderColor = cb.checked ? 'var(--accent-bd)' : '';
            _lbl.style.color = cb.checked ? 'var(--accent)' : '';
        }
        cb.addEventListener('change', function () {
            const _l = this.closest('label') || this.parentElement;
            if (_l) {
                _l.style.background = this.checked ? 'var(--accent-bg)' : '';
                _l.style.borderColor = this.checked ? 'var(--accent-bd)' : '';
                _l.style.color = this.checked ? 'var(--accent)' : '';
            }
        });
    });
    // 规则锁已改成「锁组」：单条规则不再单独上锁，编辑弹窗里没有锁横幅了。
    if ($("btn-add-block")) $("btn-add-block").textContent = t_("saveChanges");
    if ($("add-rule-modal-title")) $("add-rule-modal-title").textContent = t_("editBlockRule");
    if (typeof switchRuleModalTab === "function") switchRuleModalTab("block");
    if ($("add-rule-modal")) $("add-rule-modal").classList.remove("hide");
}


async function loadCategories() {
    var e = await gLocal(["siteCategories", "hiddenDefaultSites", "catGroupCollapsed"]);
    // 分类折叠状态（纯界面偏好，local 里放着，重载后还在）
    catGroupCollapsed = (e.catGroupCollapsed && typeof e.catGroupCollapsed === "object" && !Array.isArray(e.catGroupCollapsed)) ? e.catGroupCollapsed : {};
    window.ffCatCollapsed = catGroupCollapsed;
    siteCategories = e.siteCategories || {};
    window.siteCategories = siteCategories;
    window.siteCats = siteCategories;
    hiddenDefaultSites = e.hiddenDefaultSites || [];
    window.hiddenDefaultSites = hiddenDefaultSites;
    var syncRes = await gSync(["customCategories"]);
    if (syncRes && syncRes.customCategories && typeof applyCustomCategories === "function") {
        applyCustomCategories(syncRes.customCategories);
    }
    loadDashboardStreak();
}

function isDefaultSiteHidden(d) {
    if (typeof hiddenDefaultSites === "undefined" || !hiddenDefaultSites) return false;
    if (hiddenDefaultSites.includes(d)) return true;
    const parts = d.split(".");
    for (let i = 1; i < parts.length - 1; i++) {
        if (hiddenDefaultSites.includes(parts.slice(i).join("."))) return true;
    }
    return false;
}

function recalculateRangeStats(data) {
    if (!data) return;
    Object.values(data).forEach(entry => {
        if (entry && entry.sites) {
            // 先把所有分类数字清掉（含历史里已删除的自定义分类），再按站点重算。
            Object.keys(entry).forEach(k => {
                if (k !== "sites" && k !== "timeline" && typeof entry[k] === "number") delete entry[k];
            });
            const cats = allCats();
            cats.forEach(c => { entry[c] = 0; });
            Object.entries(entry.sites).forEach(([dom, secs]) => {
                const catInfo = getEffectiveCat(dom);
                const cat = catInfo ? catInfo.cat : "uncategorized";
                const key = cats.includes(cat) ? cat : "uncategorized";
                entry[key] = (entry[key] || 0) + secs;
            });
        }
    });
}
async function loadVisitedSites() {
    var e = await msg("GET_VISITED_SITES");
    visitedSites = e?.visitedSites || []
}

// 颜色透明度工具：分类色都用十六进制，直接摊成 rgba 做底色/描边。
// 拿不到合法色值时退回透明，避免把 var(--x) 塞进 rgba() 造成整条样式失效。
function catTint(color, alpha) {
    const c = String(color || "").trim();
    if (typeof hexToRgba === "function" && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(c)) {
        return hexToRgba(c, alpha);
    }
    return "transparent";
}

function renderCatSquares() {
    var e = $("cat-squares");
    if (!e) return;
    e.textContent = "";
    const t = Array.from(new Set([...visitedSites, ...Object.keys(siteCategories)]))
        .filter(d => !isDefaultSiteHidden(d));
    // Feature: include "uncategorized" in Filter by Category and Smart Presets
    ["all"].concat(allCats()).forEach(a => {
        var n = "all" === a,
            i = n ? {
                label: t_("allSites") || "All Sites",
                color: "#7C8698"
            } : {
                label: catLabel(a, !1),
                color: CAT_COLORS[a] || "#94A3B8"
            },
            s = 0;
        n ? s = t.filter(d => allCats().includes(getEffectiveCat(d).cat)).length : t.forEach(e => {
            getEffectiveCat(e).cat === a && s++
        });
        var o = document.createElement("div");
        const countStr = s === 1 ? (t_("siteCountSingle", ["1"]) || "1 site") : (t_("siteCountPlural", [String(s)]) || `${s} sites`);
        const isSelected = selectedCat === a;
        o.className = "cat-sq" + (isSelected ? " selected" : "");
        o.dataset.cat = a;
        o.style.setProperty("--cat-color", i.color);
        o.style.background = catTint(i.color, isSelected ? 0.16 : 0.06);
        o.style.borderColor = catTint(i.color, isSelected ? 0.55 : 0.18);

        const isEditable = !n;
        const editBtnHtml = isEditable ? `
            <button type="button" class="cat-sq-edit-btn" title="${t_("editCategory")}" aria-label="${t_("editCategory")}">
                ${FlowIcons.get("edit", { size: 12 })}
            </button>
        ` : "";

        setSafeHTML(o, `${editBtnHtml}
            <div class="cat-sq-top">
              <span class="cat-sq-dot" style="background:${i.color};box-shadow:0 0 0 4px ${catTint(i.color, 0.14)};"></span>
              <span class="cat-sq-name" style="color:${isSelected ? i.color : "var(--tx)"}">${escHTML(i.label)}</span>
            </div>
            <div class="cat-sq-count">${countStr}</div>`);

        if (isEditable) {
            const editBtn = o.querySelector(".cat-sq-edit-btn");
            if (editBtn) {
                editBtn.addEventListener("click", (ev) => {
                    ev.stopPropagation();
                    openEditCategoryModal(a);
                });
            }
        }

        o.addEventListener("click", () => {
            selectedCat = a;
            renderCategories();
        });
        e.appendChild(o);
    });
}

function openEditCategoryModal(catKey) {
    const existing = document.getElementById("edit-cat-modal-overlay");
    if (existing) existing.remove();

    const isNew = !catKey;
    const isDefault = !isNew && (typeof DEFAULT_CATS !== "undefined" && DEFAULT_CATS.includes(catKey));
    const isEditable = !isNew;
    const currentLabel = isNew ? "" : (typeof getCatLabel === "function" ? getCatLabel(catKey) : (CAT_LABELS[catKey] || catKey));
    const currentColor = (isNew ? "#4C8DFF" : (CAT_COLORS[catKey] || "#4C8DFF")).toUpperCase();
    const colorSwatches = (typeof CAT_COLOR_PRESETS !== "undefined" && Array.isArray(CAT_COLOR_PRESETS))
        ? CAT_COLOR_PRESETS
        : ["#4C8DFF", "#A78BFA", "#2DD4BF", "#FB7185", "#F59E0B", "#94A3B8"];

    const overlay = document.createElement("div");
    overlay.id = "edit-cat-modal-overlay";
    overlay.className = "overlay";
    overlay.style.zIndex = "10000";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");

    setSafeHTML(overlay, `
      <div class="overlay-card cat-edit-modal-card cat-edit-card">
        <div class="cat-edit-head">
          <h3 class="cat-edit-title">
            ${FlowIcons.get("edit", { size: 20, style: "color:var(--accent);" })}
            ${isNew ? (t_("addCategory") || "New Category") : (t_("editCategory") || "Edit Category")}
          </h3>
          <button id="cat-edit-close" type="button" class="cat-edit-close" aria-label="${t_("close") || "Close"}">
            ${FlowIcons.get("close", { size: 18 })}
          </button>
        </div>

        <div class="cat-edit-preview" id="cat-edit-preview">
          <span class="cat-edit-preview-dot" id="cat-edit-preview-dot"></span>
          <span class="cat-edit-preview-name" id="cat-edit-preview-name">${isNew ? (t_("newCategoryName") || "New category") : sanitizeDomain(currentLabel)}</span>
          <span class="cat-edit-preview-hex" id="cat-edit-preview-hex"></span>
        </div>

        <div class="cat-edit-field">
          <label for="cat-edit-label">${t_("categoryName") || "Category Name"}</label>
          <input type="text" id="cat-edit-label" value="${isNew ? "" : sanitizeDomain(currentLabel)}" maxlength="20" placeholder="e.g. Work" autocomplete="off" />
        </div>

        <div class="cat-edit-field">
          <label>${t_("presetSwatches") || "Preset Swatches"}</label>
          <div class="cat-color-swatches" role="group" aria-label="${t_("presetSwatches") || "Preset Swatches"}">
            ${colorSwatches.map(hex => `
              <button type="button" class="cat-swatch-btn" data-color="${hex}" title="${hex}" aria-label="${hex}" style="background:${hex};"></button>
            `).join("")}
          </div>
          <div class="cat-color-picker-row">
            <input type="color" id="cat-edit-color" value="${currentColor}" aria-label="${t_("accentColor") || "Accent Color"}" />
            <span id="cat-edit-color-val" class="cat-edit-color-val">${currentColor}</span>
            <span class="cat-edit-color-hint">${t_("accentColor") || "Accent Color"}</span>
          </div>
        </div>

        <div class="cat-edit-footer">
          <div class="cat-edit-footer-left">
            ${isEditable ? `
              <button id="cat-edit-delete" type="button" class="cat-edit-delete">
                ${FlowIcons.get("trash", { size: 14 }) || "×"}
                ${t_("deleteCategory") || "Delete Category"}
              </button>` : ""}
            ${isEditable && isDefault ? `
              <button id="cat-edit-reset" type="button" class="cat-edit-reset">
                ${FlowIcons.get("refresh", { size: 14 })}
                ${t_("resetToDefault") || "Reset to Default"}
              </button>` : ""}
          </div>

          <div class="cat-edit-actions">
            <button id="cat-edit-cancel" type="button" class="bs">${t_("cancel") || "Cancel"}</button>
            <button id="cat-edit-save" type="button" class="bp cat-edit-save">
              ${FlowIcons.get("check", { size: 14 })}
              ${t_("save") || "Save"}
            </button>
          </div>
        </div>
      </div>
    `);

    document.body.appendChild(overlay);

    const preview = overlay.querySelector("#cat-edit-preview");
    const previewDot = overlay.querySelector("#cat-edit-preview-dot");
    const previewName = overlay.querySelector("#cat-edit-preview-name");
    const previewHex = overlay.querySelector("#cat-edit-preview-hex");
    const labelInput = overlay.querySelector("#cat-edit-label");
    const colorPicker = overlay.querySelector("#cat-edit-color");
    const colorValSpan = overlay.querySelector("#cat-edit-color-val");
    const swatchBtns = Array.from(overlay.querySelectorAll(".cat-swatch-btn"));

    // 颜色是分类唯一的视觉标识：预览块、圆点、色板选中态都跟着它走。
    function paintColor(value) {
        const hex = String(value || "").trim().toUpperCase();
        if (!/^#[0-9A-F]{6}$/.test(hex)) return;
        if (preview) {
            preview.style.borderColor = catTint(hex, 0.45);
            preview.style.background = catTint(hex, 0.12);
        }
        if (previewDot) {
            previewDot.style.background = hex;
            previewDot.style.boxShadow = `0 0 0 4px ${catTint(hex, 0.16)}`;
        }
        if (previewHex) previewHex.textContent = hex;
        if (colorValSpan) colorValSpan.textContent = hex;
        if (colorPicker && colorPicker.value.toUpperCase() !== hex) colorPicker.value = hex.toLowerCase();
        swatchBtns.forEach(btn => {
            btn.classList.toggle("is-selected", String(btn.dataset.color || "").toUpperCase() === hex);
        });
    }

    paintColor(currentColor);

    labelInput?.addEventListener("input", () => {
        if (previewName) previewName.textContent = labelInput.value.trim() || (t_("newCategoryName") || "New category");
    });

    colorPicker?.addEventListener("input", (e) => paintColor(e.target.value));

    swatchBtns.forEach(btn => {
        btn.addEventListener("click", () => paintColor(btn.dataset.color));
    });

    overlay.querySelector("#cat-edit-close")?.addEventListener("click", () => overlay.remove());
    overlay.querySelector("#cat-edit-cancel")?.addEventListener("click", () => overlay.remove());

    const refreshAfterCategoryChange = () => {
        renderCategories();
        loadDashboardStreak();
        loadAnalytics();
        // 旧规则 UI 已被 v2 引擎替换，这两个函数可能不存在；存在才刷新。
        if (typeof loadCategoryRules === "function") loadCategoryRules();
        if (typeof fillCategorySelect === "function") fillCategorySelect();
        if (typeof buildPresetBuilder === "function") buildPresetBuilder();
    };

    overlay.querySelector("#cat-edit-reset")?.addEventListener("click", async () => {
        const syncRes = (await gSync(["customCategories"])).customCategories || {};
        delete syncRes[catKey];
        await sSync({ customCategories: syncRes });
        if (typeof applyCustomCategories === "function") applyCustomCategories(syncRes);
        overlay.remove();
        refreshAfterCategoryChange();
    });

    overlay.querySelector("#cat-edit-delete")?.addEventListener("click", async () => {
        const ok = await showConfirm(
            t_("deleteCategory") || "Delete Category",
            t_("deleteCategoryConfirm", [currentLabel]) || "Delete this category? Its sites become unassigned.",
            { isDestructive: true, confirmText: t_("delete") || "Delete" }
        );
        if (!ok) return;

        const localRes = await gLocal(["siteCategories", "categoryRules", "catGroupCollapsed"]);
        const cats = localRes.siteCategories || {};
        // 分类没了，站点回到内部兜底桶（统计里的「其他」），不再挂到某个分类上。
        Object.keys(cats).forEach(dom => {
            if (cats[dom] === catKey) cats[dom] = "uncategorized";
        });
        siteCategories = cats;
        window.siteCategories = cats;
        window.siteCats = cats;
        await sLocal({ siteCategories: cats });
        const catRules = (localRes.categoryRules || []).filter(r => r && r.category !== catKey);
        await sLocal({ categoryRules: catRules });
        const collapsed = localRes.catGroupCollapsed || {};
        delete collapsed[catKey];
        catGroupCollapsed = collapsed;
        window.ffCatCollapsed = collapsed;
        await sLocal({ catGroupCollapsed: collapsed });

        const syncRes = (await gSync(["customCategories"])).customCategories || {};
        if (isDefault) {
            // 默认分类也能删：只写 hidden 标记，恢复默认分类时再清掉。
            syncRes[catKey] = Object.assign({}, syncRes[catKey] || {}, { hidden: true });
        } else {
            delete syncRes[catKey];
        }
        await sSync({ customCategories: syncRes });
        if (typeof applyCustomCategories === "function") applyCustomCategories(syncRes);
        if (selectedCat === catKey) selectedCat = "all";
        await msg("TRIGGER_DNR_UPDATE");
        overlay.remove();
        refreshAfterCategoryChange();
        toast(t_("categoryDeleted") || "Category deleted", "ok");
    });

    overlay.querySelector("#cat-edit-save")?.addEventListener("click", async () => {
        const newLabel = (overlay.querySelector("#cat-edit-label").value || "").trim();
        const newColor = (overlay.querySelector("#cat-edit-color").value || currentColor).toUpperCase();

        if (!newLabel) return;

        let key = catKey;
        if (isNew) {
            key = "cat_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 6);
            while (CAT_LABELS[key]) key += "x";
        }

        const syncRes = (await gSync(["customCategories"])).customCategories || {};
        // 只在用户真的改了名字时写 label；否则保留语言包翻译，不会被当前语言冻结。
        const nextMeta = Object.assign({}, syncRes[key] || {}, {
            color: newColor
        });
        delete nextMeta.bucket; // 分类类型字段已删除，顺手清掉旧数据
        if (isNew || newLabel !== currentLabel) nextMeta.label = newLabel;
        syncRes[key] = nextMeta;

        await sSync({ customCategories: syncRes });
        if (typeof applyCustomCategories === "function") applyCustomCategories(syncRes);
        if (isNew) selectedCat = "all";
        overlay.remove();
        refreshAfterCategoryChange();
        if (isNew) toast(t_("categoryAdded") || "Category added", "ok");
    });
}
async function tagSite(e, t) {
    const cleanDom = sanitizeDomain(e);
    siteCategories[cleanDom] = t;
    if (cleanDom.startsWith("www.")) {
        siteCategories[cleanDom.replace(/^www\./, "")] = t;
    } else {
        siteCategories["www." + cleanDom] = t;
    }
    window.siteCategories = siteCategories;
    window.siteCats = siteCategories;
    const cleanNoWww = cleanDom.replace(/^www\./, "");
    if (hiddenDefaultSites.includes(cleanDom)) {
        hiddenDefaultSites = hiddenDefaultSites.filter(d => d !== cleanDom);
    }
    if (hiddenDefaultSites.includes(cleanNoWww)) {
        hiddenDefaultSites = hiddenDefaultSites.filter(d => d !== cleanNoWww);
    }
    window.hiddenDefaultSites = hiddenDefaultSites;
    await sLocal({ siteCategories: siteCategories, hiddenDefaultSites: hiddenDefaultSites });
    await msg("CATEGORIZE_SITE", {
        domain: cleanDom,
        category: t
    });
    await msg("TRIGGER_DNR_UPDATE");
    renderCategories();
}

function buildCustomDropdownHtml(domain, currentCat, customClass = "") {
    const cleanDom = typeof sanitizeDomain === "function" ? sanitizeDomain(domain) : domain;
    const catKeys = (typeof allCats === "function" ? allCats() : ["productivity", "learning", "distraction", "communication"]);
    const currentLbl = (typeof getCatLabel === "function" ? getCatLabel(currentCat) : (typeof catLabel === "function" ? catLabel(currentCat, !1) : currentCat));
    const color = (typeof catColor === "function" ? catColor(currentCat) : (CAT_COLORS?.[currentCat] || "#94A3B8"));

    let itemsHtml = "";
    catKeys.forEach(catKey => {
        const lbl = (typeof getCatLabel === "function" ? getCatLabel(catKey) : (typeof catLabel === "function" ? catLabel(catKey, !1) : catKey));
        const isSelected = catKey === currentCat;
        const itemColor = (typeof catColor === "function" ? catColor(catKey) : (CAT_COLORS?.[catKey] || "#94A3B8"));

        itemsHtml += `
          <button type="button" class="ff-dropdown-item${isSelected ? ' selected' : ''}" data-cat="${catKey}">
            <span style="display:inline-block; width:8px; height:8px; border-radius:50%; background:${itemColor}; flex-shrink:0;"></span>
            <span>${escHTML(lbl)}</span>
            ${isSelected ? '<svg class="ff-check-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>' : ''}
          </button>
        `;
    });

    return `
    <div class="ff-dropdown ${customClass}" data-domain="${escHTML(cleanDom)}">
      <button type="button" class="ff-dropdown-btn" style="background:transparent; color:${color}; border:1.5px solid ${color};">
        <span>${escHTML(currentLbl)}</span>
        <svg class="ff-dropdown-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"></polyline></svg>
      </button>
      <div class="ff-dropdown-menu">
        ${itemsHtml}
      </div>
    </div>
    `;
}

function initCustomDropdowns(containerEl, onSelectCallback) {
    if (!containerEl) return;
    containerEl.querySelectorAll(".ff-dropdown").forEach(dropdownEl => {
        const btn = dropdownEl.querySelector(".ff-dropdown-btn");
        const domain = dropdownEl.getAttribute("data-domain");

        if (btn) {
            btn.addEventListener("click", (evt) => {
                evt.stopPropagation();
                const isOpen = dropdownEl.classList.contains("open");
                document.querySelectorAll(".ff-dropdown.open").forEach(other => {
                    if (other !== dropdownEl) other.classList.remove("open");
                });
                dropdownEl.classList.toggle("open", !isOpen);
            });
        }

        dropdownEl.querySelectorAll(".ff-dropdown-item").forEach(itemBtn => {
            itemBtn.addEventListener("click", async (evt) => {
                evt.stopPropagation();
                const catVal = itemBtn.getAttribute("data-cat");
                dropdownEl.classList.remove("open");
                if (typeof onSelectCallback === "function") {
                    await onSelectCallback(domain, catVal);
                }
            });
        });
    });
}

// Global capture-phase click-outside listener for all custom dropdowns
if (!window._ffGlobalDropdownClickOutsideAdded) {
    window.addEventListener("click", (evt) => {
        if (!evt.target.closest(".ff-dropdown")) {
            document.querySelectorAll(".ff-dropdown.open").forEach(d => {
                d.classList.remove("open");
                d.closest(".card")?.classList.remove("ff-card-open");
                d.closest(".trow")?.classList.remove("ff-trow-open");
            });
        }
    }, true);
    window._ffGlobalDropdownClickOutsideAdded = true;
}

function upgradeSelectToCustomDropdown(selectEl) {
    if (!selectEl) return;
    if (selectEl.dataset.ffUpgraded === "true") {
        if (selectEl._ffWrapper && typeof selectEl._ffWrapper._updateUI === "function") {
            selectEl._ffWrapper._updateUI();
        }
        return;
    }
    selectEl.dataset.ffUpgraded = "true";

    const isFormSelect = Boolean(selectEl.closest(".overlay") || selectEl.closest(".add-form-pane") || selectEl.closest(".cat-edit-modal") || selectEl.closest(".ff-modal-card") || selectEl.style.width === "100%" || selectEl.classList.contains("sel-form"));
    const wrapper = document.createElement("div");
    wrapper.className = isFormSelect ? "ff-dropdown ff-dropdown-settings ff-dropdown-form" : "ff-dropdown ff-dropdown-settings";
    if (selectEl.style.width) {
        wrapper.style.width = selectEl.style.width;
    }

    const updateUI = () => {
        const selectedOpt = selectEl.options[selectEl.selectedIndex] || selectEl.options[0];
        const btnLabel = wrapper.querySelector(".ff-dropdown-btn > span:first-child");
        if (btnLabel && selectedOpt) {
            btnLabel.textContent = selectedOpt.textContent;
        }
        wrapper.querySelectorAll(".ff-dropdown-item").forEach(itemBtn => {
            const val = itemBtn.getAttribute("data-value");
            const isSelected = val === selectEl.value;
            itemBtn.classList.toggle("selected", isSelected);
            const matchOpt = Array.from(selectEl.options).find(o => o.value === val);
            if (matchOpt) {
                const itemSpan = itemBtn.querySelector("span:first-child");
                if (itemSpan) itemSpan.textContent = matchOpt.textContent;
            }
            let chk = itemBtn.querySelector(".ff-check-icon");
            if (isSelected && !chk) {
                const checkSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
                checkSvg.setAttribute("class", "ff-check-icon");
                checkSvg.setAttribute("viewBox", "0 0 24 24");
                checkSvg.setAttribute("fill", "none");
                checkSvg.setAttribute("stroke", "currentColor");
                checkSvg.setAttribute("stroke-width", "3");
                checkSvg.setAttribute("stroke-linecap", "round");
                checkSvg.setAttribute("stroke-linejoin", "round");
                const polyline = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
                polyline.setAttribute("points", "20 6 9 17 4 12");
                checkSvg.appendChild(polyline);
                itemBtn.appendChild(checkSvg);
            } else if (!isSelected && chk) {
                chk.remove();
            }
        });
    };

    wrapper._updateUI = updateUI;
    selectEl._ffWrapper = wrapper;

    const selectedOpt = selectEl.options[selectEl.selectedIndex] || selectEl.options[0];
    const initialLabel = selectedOpt ? selectedOpt.textContent : "";

    let itemsHtml = "";
    Array.from(selectEl.options).forEach(opt => {
        const isSelected = opt.value === selectEl.value;
        itemsHtml += `
          <button type="button" class="ff-dropdown-item${isSelected ? ' selected' : ''}" data-value="${escHTML(opt.value)}">
            <span>${escHTML(opt.textContent)}</span>
            ${isSelected ? '<svg class="ff-check-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>' : ''}
          </button>
        `;
    });

    setSafeHTML(wrapper, `
      <button type="button" class="ff-dropdown-btn">
        <span>${escHTML(initialLabel)}</span>
        <svg class="ff-dropdown-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"></polyline></svg>
      </button>
      <div class="ff-dropdown-menu">
        ${itemsHtml}
      </div>
    `);

    selectEl.style.display = "none";
    selectEl.parentNode.insertBefore(wrapper, selectEl.nextSibling);

    const btn = wrapper.querySelector(".ff-dropdown-btn");
    btn.addEventListener("click", (evt) => {
        evt.stopPropagation();
        const isOpen = wrapper.classList.contains("open");
        document.querySelectorAll(".ff-dropdown.open").forEach(other => {
            if (other !== wrapper) other.classList.remove("open");
        });
        wrapper.classList.toggle("open", !isOpen);
    });

    wrapper.querySelectorAll(".ff-dropdown-item").forEach(itemBtn => {
        itemBtn.addEventListener("click", (evt) => {
            evt.stopPropagation();
            const val = itemBtn.getAttribute("data-value");
            selectEl.value = val;
            selectEl.dispatchEvent(new Event("change", { bubbles: true }));
            wrapper.classList.remove("open");
            updateUI();
        });
    });

    selectEl.addEventListener("change", updateUI);
}

function upgradeAllSettingsSelects() {
    document.querySelectorAll("select").forEach(sel => {
        if (!sel.classList.contains("custom-dropdown-ignore")) {
            upgradeSelectToCustomDropdown(sel);
        }
    });

    if (!window._ffUniversalDropdownObserver && document.body) {
        window._ffUniversalDropdownObserver = new MutationObserver((mutations) => {
            for (const mutation of mutations) {
                mutation.addedNodes.forEach(node => {
                    if (node.nodeType === 1) {
                        if (node.tagName === "SELECT") {
                            upgradeSelectToCustomDropdown(node);
                        } else if (node.querySelectorAll) {
                            node.querySelectorAll("select").forEach(s => upgradeSelectToCustomDropdown(s));
                        }
                    }
                });
            }
        });
        window._ffUniversalDropdownObserver.observe(document.body, { childList: true, subtree: true });
    }
}

// ── 分类折叠（锁定页 → 网站分类）────────────────────────────────
// 页面不再随站点数无限变长：每个分类卡默认收起，点标题栏展开；展开后
// 列表自己也限高滚动（见 dashboard.css 的 .cat-group-list）。
function getCatCollapsedMap() {
    if (!catGroupCollapsed || typeof catGroupCollapsed !== "object" || Array.isArray(catGroupCollapsed)) {
        catGroupCollapsed = {};
    }
    window.ffCatCollapsed = catGroupCollapsed;
    return catGroupCollapsed;
}

function isCatGroupCollapsed(cat) {
    // 只认显式的 false（用户展开过这一条）；没记录过的默认收起
    return getCatCollapsedMap()[cat] !== false;
}

function saveCatCollapsed() {
    try {
        sLocal({ catGroupCollapsed: getCatCollapsedMap() });
    } catch (err) {
        console.warn("[FF] saveCatCollapsed failed", err);
    }
}

function setCatGroupCollapsed(card, cat, collapsed) {
    if (!card) return;
    card.classList.toggle("is-collapsed", !!collapsed);
    const head = card.querySelector(".cat-group-head");
    if (head) head.setAttribute("aria-expanded", collapsed ? "false" : "true");
    if (cat) getCatCollapsedMap()[cat] = !!collapsed;
}

// 「全部展开 / 全部收起」按钮：文案由这里动态写（去掉 data-i18n 免得
// translatePage 事后覆盖），第一次调用时顺带把点击绑上。
function updateCatCollapseAllLabel() {
    const btn = $("btn-cat-collapse-all");
    if (!btn) return;
    const groups = Array.from(document.querySelectorAll("#cat-groups .cat-group"));
    if (btn.dataset.bound !== "1") {
        btn.dataset.bound = "1";
        btn.removeAttribute("data-i18n");
        btn.addEventListener("click", () => {
            const all = Array.from(document.querySelectorAll("#cat-groups .cat-group"));
            const collapse = all.some((g) => !g.classList.contains("is-collapsed"));
            all.forEach((g) => setCatGroupCollapsed(g, g.dataset.cat, collapse));
            saveCatCollapsed();
            updateCatCollapseAllLabel();
        });
    }
    btn.style.display = groups.length ? "" : "none";
    const anyOpen = groups.some((g) => !g.classList.contains("is-collapsed"));
    btn.textContent = t_(anyOpen ? "collapseAllCategories" : "expandAllCategories");
}

// 「恢复默认分类」：删掉的默认分类（customCategories 里 hidden=true）一键加回来。
// 站点不会自动回到分类，仍是「其他」；用户重新归类即可。
function wireRestoreDefaultCategories() {
    const btn = $("btn-restore-categories");
    if (!btn) return;
    const hidden = (typeof DEFAULT_CATS !== "undefined" ? DEFAULT_CATS : [])
        .filter((k) => k !== "uncategorized" && !allCats().includes(k));
    btn.style.display = hidden.length ? "" : "none";
    btn.textContent = t_("restoreDefaultCategories") || "Restore default categories";
    if (btn.dataset.bound === "1") return;
    btn.dataset.bound = "1";
    btn.removeAttribute("data-i18n");
    btn.addEventListener("click", async () => {
        const hidden = (typeof DEFAULT_CATS !== "undefined" ? DEFAULT_CATS : [])
            .filter((k) => k !== "uncategorized" && !allCats().includes(k));
        if (!hidden.length) return;
        const syncRes = (await gSync(["customCategories"])).customCategories || {};
        hidden.forEach((k) => { delete syncRes[k]; });
        await sSync({ customCategories: syncRes });
        if (typeof applyCustomCategories === "function") applyCustomCategories(syncRes);
        selectedCat = "all";
        renderCategories();
        if (typeof loadAnalytics === "function") loadAnalytics();
        toast(t_("restoreDefaultCategories") || "Restore default categories", "ok");
    });
}

function renderCategories() {
    renderCatSquares();
    const newCatBtn = $("btn-new-category");
    if (newCatBtn && newCatBtn.dataset.bound !== "1") {
        newCatBtn.dataset.bound = "1";
        newCatBtn.addEventListener("click", () => openEditCategoryModal(null));
    }
    wireRestoreDefaultCategories();
    var e = $("cat-groups");
    if (!e) return;
    e.textContent = "";
    const searchInput = $("cat-sites-search");
    const q = searchInput ? searchInput.value.toLowerCase().trim() : "";
    var t = {};
    const filtered = Array.from(new Set([...visitedSites, ...Object.keys(siteCategories)]))
        .filter(d => !isDefaultSiteHidden(d))
        .filter(d => !q || d.toLowerCase().includes(q));
    filtered.forEach(e => {
        var a = getEffectiveCat(e);
        t[a.cat] || (t[a.cat] = []), t[a.cat].push({
            domain: e,
            auto: a.auto
        })
    }), allCats().some(a => t[a] && t[a].length) ? allCats().forEach(a => {
        if (t[a] && t[a].length && ("all" === selectedCat || selectedCat === a)) {
            var n = document.createElement("div");
            const totalCountStr = t[a].length === 1 ? (t_("siteCountSingle", ["1"]) || "1 site") : (t_("siteCountPlural", [String(t[a].length)]) || `${t[a].length} sites`);
            const catLabelStr = (typeof getCatLabel === "function" ? getCatLabel(a) : (catLabel(a, !1) || a));
            const catColorStr = (typeof catColor === "function" ? catColor(a) : "#94A3B8");
            n.className = "card card-spacious cat-group";
            n.dataset.cat = a;
            // 颜色是分类的身份：卡片左侧色条、标题圆点、徽章底色都取这一个色。
            n.style.setProperty("--cat-color", catColorStr);
            n.style.setProperty("--cat-tint", catTint(catColorStr, 0.12));
            // 搜索中 / 只看这一类 → 强制展开（否则搜了也看不见结果）；其余按存的偏好，默认收起
            const _forceExpand = !!q || (selectedCat !== "all" && selectedCat === a);
            const _collapsed = !_forceExpand && isCatGroupCollapsed(a);
            n.classList.toggle("is-collapsed", _collapsed);
            setSafeHTML(n, `
        <div class="cat-group-head" role="button" tabindex="0" aria-expanded="${_collapsed ? "false" : "true"}">
          <div class="cat-group-title">
            <span class="cat-group-chevron" aria-hidden="true">${FlowIcons.get("chevron-down", { size: 14 })}</span>
            <span class="cat-group-dot"></span>
            <span class="cat-group-name">${escHTML(catLabelStr)}</span>
          </div>
          <div class="cat-group-actions">
            <button class="bs cat-edit-btn" type="button" data-cat="${a}">
              ${FlowIcons.get("edit", { size: 12, style: "vertical-align:middle; margin-right:4px;" })}
              ${t_("edit") || "Edit"}
            </button>
            <span class="cat-site-count-badge">${totalCountStr}</span>
          </div>
        </div>
        <div class="cat-group-list"></div>
      `);
            // 标题栏点一下折叠/展开；键盘 Enter / 空格同样管用
            const _head = n.querySelector(".cat-group-head");
            if (_head) {
                const _toggle = () => {
                    setCatGroupCollapsed(n, a, !n.classList.contains("is-collapsed"));
                    saveCatCollapsed();
                    updateCatCollapseAllLabel();
                };
                _head.addEventListener("click", (ev) => {
                    if (ev.target.closest(".cat-edit-btn")) return;
                    _toggle();
                });
                _head.addEventListener("keydown", (ev) => {
                    if (ev.key === "Enter" || ev.key === " ") {
                        ev.preventDefault();
                        _toggle();
                    }
                });
            }
            var i = n.querySelector(".cat-group-list");
            n.querySelector(".cat-edit-btn")?.addEventListener("click", (ev) => {
                ev.stopPropagation();
                openEditCategoryModal(a);
            });
            t[a].forEach(e => {
                var t = document.createElement("div");
                t.style.cssText = "display:flex;align-items:center;gap:16px;padding:12px 16px;background:transparent;border:1px solid var(--bd);border-radius:12px;margin-bottom:8px;transition:var(--trans)";
                t.onmouseover = () => t.style.borderColor = "var(--bd2)";
                t.onmouseout = () => t.style.borderColor = "var(--bd)";
                const cleanDom = sanitizeDomain(e.domain);
                var n = buildCustomDropdownHtml(cleanDom, a);
                setSafeHTML(t, `<span style="font-family:monospace;font-size:15px;font-weight:700;flex:1;word-break:break-all;display:flex;align-items:center;gap:8px;">${getFav(e.domain)} ${cleanDom}</span>${n}<button class="bic cat-rule-btn" data-domain="${cleanDom}" title="Add or Edit Rule"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path></svg></button><button class="bic del rm-cat" data-domain="${cleanDom}">✕</button>`);
                i.appendChild(t);
            }), initCustomDropdowns(i, async (dom, newCat) => {
                await tagSite(dom, newCat);
            }), i.querySelectorAll(".rm-cat").forEach(el => el.addEventListener("click", async () => {
                const dom = el.getAttribute("data-domain");
                const cleanDom = sanitizeDomain(dom);
                // 只解除分类：站点从这一栏消失，时长归到统计里的「其他」，
                // 之后可以在弹窗 / 数据分析网站榜重新归类。
                await tagSite(cleanDom, "uncategorized");
                toast(t_("siteUnassigned") || "Removed from category", "ok");
            })), i.querySelectorAll(".cat-rule-btn").forEach(e => e.addEventListener("click", () => {
                if (window.openAddOrEditModal) {
                    window.openAddOrEditModal(e.getAttribute("data-domain"));
                }
            })), n.appendChild(i), e.appendChild(n)
        }
    }) : setSafeHTML(e, '<div class="card"><div class="empty">\n      <svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="opacity:0.3;"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect><line x1="3" y1="9" x2="21" y2="9"></line><line x1="9" y1="21" x2="9" y2="9"></line></svg>\n      <p>' + (filtered.length ? (t_("noDataYet") || "No data yet") : (t_("siteNotVisited") || "No sites visited yet.")) + '</p>\n    </div></div>');
    // 新建分类 / 空分类被选中：给一个空态，而不是一片空白。
    if (selectedCat !== "all" && (!t[selectedCat] || !t[selectedCat].length)) {
        setSafeHTML(e, '<div class="card"><div class="empty"><p>' + escHTML(t_("siteNotVisited")) + '</p></div></div>');
    }
    updateCatCollapseAllLabel();
}

// Bug #5 fix: accept pre-loaded settings to avoid double gSync when called alongside loadExtendedSettings
async function loadSettings(preloadedSettings) {
    var e = preloadedSettings || (await gSync(["settings"])).settings || {};
    if ($("tog-badge")) $("tog-badge").checked = !1 !== e.showBadge;
    if ($("idle-timeout-sel")) $("idle-timeout-sel").value = e.idleTimeout || 30;
    if ($("welcome-back-thresh-sel")) $("welcome-back-thresh-sel").value = e.welcomeBackThresh || 10;
}

function ensureChartLibrary() {
    return Promise.resolve();
}

/**
 * 数据分析页（新的 天/周/月/年 结构）渲染实现。
 *
 * 只在这里读写 az-* 元素；旧的 renderOverview / renderDailyBreakdown /
 * renderTopSites / renderTrend 已不再被 loadAnalytics 调用（代码暂留，待清理）。
 */

/**
 * 数据分析页（2026-10-24 版式）。
 *
 * 一条阅读线：数字 → 构成 → 趋势 → 网站榜；天/周/月/年共用同一骨架。
 * 旧实现（环图、24 小时条、变化曲线、洞察行、6 个开关）已删除 ——
 * 同一组数字不再说三四遍，趋势图也不再画「单日单点」的平线。
 */

function azCats() {
    const cats = (typeof allCats === "function" ? allCats() : null);
    return Array.isArray(cats) ? cats : ["productivity", "learning", "communication", "distraction"];
}
const AZ_COMPACT = true;   // 窄屏网站榜默认只列 3 行（宽屏两列时 8 行）
const AZ_MAX_ROWS = 80;
const AZ_TREND_BASE = 240;        // 拿不到容器高度时的兜底值

let azView = "day";              // day | week | month | year
let azAnchor = azTodayISO();     // 同一根时间轴上的锚点，切换视图时落到所在区间
let azData = {};                 // 按天缓存 { "YYYY-MM-DD": { sites, timeline } }
let azSitesSearch = "";
let azLastStats = null;
let azLastKeys = [];
let azLastEmpty = false;
let azHeatCache = null;
let azBound = false;
let azInitDone = false;

/* ───────────────────────────── 日期工具 ───────────────────────────── */

function azPad2(n) { return String(n).padStart(2, "0"); }
function azKeyOf(d) { return d.getFullYear() + "-" + azPad2(d.getMonth() + 1) + "-" + azPad2(d.getDate()); }
function azTodayISO() { return azKeyOf(new Date()); }
function azDateOf(iso) {
    const p = String(iso).split("-");
    return new Date(parseInt(p[0], 10), parseInt(p[1], 10) - 1, parseInt(p[2], 10));
}
function azAddDays(iso, n) {
    const d = azDateOf(iso);
    d.setDate(d.getDate() + n);
    return azKeyOf(d);
}
function azStartOfWeek(iso) {
    const ws = (window.__azWeekStartsOn === "sun") ? 0 : 1;
    const x = azDateOf(iso);
    const diff = (x.getDay() - ws + 7) % 7;
    x.setDate(x.getDate() - diff);
    return azKeyOf(x);
}
function azRangeFor(view, iso) {
    if (view === "day") return { from: iso, to: iso };
    if (view === "week") {
        const from = azStartOfWeek(iso);
        return { from, to: azAddDays(from, 6) };
    }
    if (view === "month") {
        const d = azDateOf(iso);
        return {
            from: azKeyOf(new Date(d.getFullYear(), d.getMonth(), 1)),
            to: azKeyOf(new Date(d.getFullYear(), d.getMonth() + 1, 0))
        };
    }
    const d = azDateOf(iso);
    return { from: azKeyOf(new Date(d.getFullYear(), 0, 1)), to: azKeyOf(new Date(d.getFullYear(), 11, 31)) };
}
function azKeysBetween(from, to, cap) {
    const out = [];
    let k = from, guard = 0, max = cap || 800;
    while (k <= to && guard++ < max) { out.push(k); k = azAddDays(k, 1); }
    return out;
}
function azKeysFor(view, iso) {
    const r = azRangeFor(view, iso);
    return azKeysBetween(r.from, r.to, view === "year" ? 400 : 40);
}
function azStep(view, iso, n) {
    if (view === "day") return azAddDays(iso, n);
    if (view === "week") return azAddDays(iso, 7 * n);
    const d = azDateOf(iso);
    if (view === "month") return azKeyOf(new Date(d.getFullYear(), d.getMonth() + n, 1));
    return azKeyOf(new Date(d.getFullYear() + n, d.getMonth(), 1));
}
function azDaysInYear(y) { return ((y % 4 === 0 && y % 100 !== 0) || y % 400 === 0) ? 366 : 365; }
function azCmpKeysFor(view) {
    const r = azRangeFor(view, azAnchor);
    if (view === "year") {
        const y = parseInt(r.from.slice(0, 4), 10) - 1;
        const from = y + "-01-01";
        return { from, to: azAddDays(from, azDaysInYear(y) - 1) };
    }
    const len = azKeysBetween(r.from, r.to, 400).length;
    const to = azAddDays(r.from, -1);
    const from = azAddDays(to, -(len - 1));
    return { from, to };
}
function azIsCurrentPeriod() {
    const a = azRangeFor(azView, azAnchor);
    const b = azRangeFor(azView, azTodayISO());
    return a.from === b.from && a.to === b.to;
}

/* ───────────────────────────── 数据 ───────────────────────────── */

async function azEnsure(keys) {
    const need = keys.some(k => !(k in azData));
    if (need) {
        const res = await msg("STATS_GET_RANGE", { days: keys });
        const d = (res && res.data) || {};
        /* 日记录里只有 sites / timeline，分类时长得从站点重算。漏了这一步，
           屏幕 / 专注 / 分心 全是 0、图例空、网站榜百分比全 0%。 */
        recalculateRangeStats(d);
        keys.forEach(k => { azData[k] = d[k] || null; });
    }
}
function azDay(key) { return azData[key] || null; }

function azCompute(keys) {
    const cats = azCats();
    const OTHER = "uncategorized";
    const st = {
        keys, screen: 0, other: 0,
        cat: {}, sites: {}, hours: new Array(24).fill(0),
        hoursCat: {}, activeKeys: []
    };
    cats.forEach(c => { st.cat[c] = 0; st.hoursCat[c] = new Array(24).fill(0); });
    st.hoursCat[OTHER] = new Array(24).fill(0);
    keys.forEach(k => {
        const e = azDay(k);
        if (!e) return;
        let total = 0;
        cats.forEach(c => {
            const v = typeof e[c] === "number" ? e[c] : 0;
            st.cat[c] += v;
            total += v;
        });
        // 历史里已删除的分类 / 没归类的站点：合并进「其他」，总时长不能丢。
        Object.keys(e).forEach(k2 => {
            if (k2 === "sites" || k2 === "timeline" || cats.includes(k2)) return;
            if (typeof e[k2] !== "number" || !isFinite(e[k2])) return;
            st.other += e[k2];
            total += e[k2];
        });
        st.screen += total;
        if (total >= 60) st.activeKeys.push(k);
        const sites = e.sites || {};
        Object.keys(sites).forEach(dom => { st.sites[dom] = (st.sites[dom] || 0) + (sites[dom] || 0); });
        (e.timeline || []).forEach(seg => {
            const s = typeof seg.start === "number" ? seg.start : 0;
            const dur = typeof seg.dur === "number" ? seg.dur : 0;
            if (dur <= 0) return;
            let h = Math.floor(s / 3600);
            if (h < 0) h = 0;
            if (h > 23) h = 23;
            const val = Math.max(0, Math.min(dur, 86400 - h * 3600));
            st.hours[h] += val;
            const cat = cats.indexOf(seg.cat) >= 0 ? seg.cat : OTHER;
            st.hoursCat[cat][h] += val;
        });
    });
    st.days = keys.length;
    st.avgPerDay = st.days > 0 ? Math.round(st.screen / st.days) : 0;
    return st;
}

function azEntryTotal(e) {
    if (!e) return 0;
    let total = 0;
    Object.keys(e).forEach(k => {
        if (k === "sites" || k === "timeline") return;
        if (typeof e[k] === "number" && isFinite(e[k])) total += e[k];
    });
    return total;
}

/* ───────────────────────────── 小工具 ───────────────────────────── */

function azT(key, subs) {
    let s = t_(key, subs);
    if (!s || s === key) return "";
    if (Array.isArray(subs)) subs.forEach((v, i) => { s = s.split("$" + (i + 1)).join(v); });
    return s;
}
function azPct(a, b) { return b > 0 ? Math.round((a / b) * 100) : 0; }
function azDelta(cur, prev) {
    if (!prev || prev <= 0) return null;
    return Math.round(((cur - prev) / prev) * 100);
}
function azPut(id, txt) {
    const el = $(id);
    if (el) el.textContent = txt;
    return el;
}
function azDiffChip(cur, cmp, goodWhenUp) {
    const d = azDelta(cur, cmp);
    if (d === null) return "";
    const arrow = d > 0 ? "↑" : (d < 0 ? "↓" : "·");
    const good = goodWhenUp ? d > 0 : d < 0;
    const cls = d === 0 ? "az-chip-flat" : (good ? "az-chip-good" : "az-chip-bad");
    return ' <span class="az-chip ' + cls + '">' + arrow + Math.abs(d) + "%</span>";
}
function azIsLight() { return document.documentElement.classList.contains("light"); }

/* ───────────────────────────── 面板与顶栏 ───────────────────────────── */

function azEl(v, name) { return $("az-" + v + "-" + name); }

function azPeriodLabel() {
    const loc = (typeof getLocale === "function") ? getLocale() : "zh-CN";
    const r = azRangeFor(azView, azAnchor);
    if (azView === "year") return r.from.slice(0, 4) + " " + (azT("azYear") || "");
    if (azView === "month") return azDateOf(r.from).toLocaleDateString(loc, { year: "numeric", month: "long" });
    if (azView === "week") {
        const a = azDateOf(r.from), b = azDateOf(r.to);
        return a.toLocaleDateString(loc, { month: "short", day: "numeric" }) + " – " + b.toLocaleDateString(loc, { month: "short", day: "numeric" });
    }
    return azDateOf(r.from).toLocaleDateString(loc, { year: "numeric", month: "long", day: "numeric", weekday: "short" });
}

function azRefreshTop() {
    const label = azEl(azView, "label");
    if (label) label.textContent = azPeriodLabel();
    const nowBtn = azEl(azView, "now");
    if (nowBtn) {
        nowBtn.textContent = azView === "day" ? (azT("azToday") || "Today")
            : azView === "week" ? (azT("azThisWeekOnly") || "This week")
                : azView === "month" ? (azT("azThisMonthOnly") || "This month")
                    : (azT("azThisYearOnly") || "This year");
        /* 「今天」和日期标签不再各说一遍：只在离开当前期时才出现 */
        nowBtn.style.display = azIsCurrentPeriod() ? "none" : "";
    }
}

function azShowPanel() {
    document.querySelectorAll("#az-tabs [data-view]").forEach(b => {
        b.classList.toggle("act", b.getAttribute("data-view") === azView);
    });
    document.querySelectorAll("#az-controls > .az-pv").forEach(el => {
        el.style.display = (el.getAttribute("data-pv") === azView) ? "" : "none";
    });
    const panel = $("az-panel-main");
    if (panel) panel.classList.toggle("az-year", azView === "year");
    azRefreshTop();
}

/* ───────────────────────────── 三个大数 + 目标 ───────────────────────────── */

function azPaintHero(cur, cmpSt) {
    const perDayFor = (secs) => cur.days > 1
        ? (azT("azPerDay", [fmt(Math.round(secs / cur.days))]) || "Avg " + fmt(Math.round(secs / cur.days)))
        : "";
    const set = (id, val, html) => {
        azPut(id + "-val", val);
        const sub = $(id + "-sub");
        if (sub) setSafeHTML(sub, html || "");
    };
    const subFor = (v, cmpV, upGood) => cmpSt
        ? (azT("azChangeVs", [fmt(cmpV)]) || "") + azDiffChip(v, cmpV, upGood)
        : perDayFor(v);
    set("az-screen", fmt(cur.screen), subFor(cur.screen, cmpSt ? cmpSt.screen : 0, false));
    set("az-avg", fmt(cur.avgPerDay), cmpSt && cmpSt.avgPerDay
        ? (azT("azChangeVs", [fmt(cmpSt.avgPerDay)]) || "") + azDiffChip(cur.avgPerDay, cmpSt.avgPerDay, true)
        : "");
    set("az-active", String(cur.activeKeys.length), cmpSt
        ? azDiffChip(cur.activeKeys.length, cmpSt.activeKeys.length, true)
        : "");
}

/* ───────────────────────────── 构成：一条比例条 ───────────────────────────── */

function azPaintDist(st) {
    const stack = $("az-dist-stack"), legend = $("az-dist-legend"), totalEl = $("az-dist-total");
    if (!stack || !legend) return;
    stack.textContent = "";
    legend.textContent = "";
    const total = st.screen;
    if (totalEl) totalEl.textContent = total ? fmt(total) : "";
    if (!total) {
        const seg = document.createElement("span");
        seg.style.cssText = "flex:1 1 0;background:var(--bg4)";
        stack.appendChild(seg);
        const hint = document.createElement("div");
        hint.className = "az-dist-empty";
        hint.textContent = azT("azEmptyRange") || "";
        legend.appendChild(hint);
        return;
    }
    const paintRow = (secs, color, label) => {
        const seg = document.createElement("span");
        seg.style.background = color;
        seg.style.flexGrow = String(Math.max(secs, 1));
        seg.style.flexBasis = "0";
        seg.style.flexShrink = "1";
        seg.title = label + " · " + fmt(secs) + " · " + azPct(secs, total) + "%";
        stack.appendChild(seg);

        const row = document.createElement("div");
        row.className = "az-dist-row";
        setSafeHTML(row,
            '<i class="az-dist-dot" style="background:' + color + '"></i>'
            + '<span class="az-dist-name">' + escHTML(label) + '</span>'
            + '<span class="az-dist-secs num">' + fmt(secs) + '</span>'
            + '<span class="az-dist-pct num">' + azPct(secs, total) + '%</span>');
        legend.appendChild(row);
    };
    azCats().forEach(c => paintRow(st.cat[c] || 0, catColor(c), catLabel(c, false)));
    // 没归类 / 已删除分类的时长：只在真有数据时补一行灰色「其他」。
    if (st.other > 0) paintRow(st.other, catColor("uncategorized"), catLabel("uncategorized", false));
}

/* ───────────────────────────── 趋势：堆叠柱 ───────────────────────────── */

function azTrendBuckets(cur, keys) {
    const today = azTodayISO();
    const loc = (typeof getLocale === "function") ? getLocale() : "zh-CN";
    const cats = azCats();
    const OTHER = "uncategorized";
    const pack = (e, extra) => {
        const catVals = {};
        let total = 0;
        cats.forEach(c => {
            const v = typeof e[c] === "number" ? e[c] : 0;
            if (v) catVals[c] = v;
            total += v;
        });
        let other = 0;
        Object.keys(e).forEach(k2 => {
            if (k2 === "sites" || k2 === "timeline" || cats.includes(k2)) return;
            if (typeof e[k2] !== "number" || !isFinite(e[k2])) return;
            other += e[k2];
        });
        if (other) catVals[OTHER] = other;
        total += other;
        return Object.assign({ catVals, total }, extra);
    };
    if (azView === "day") {
        const k = keys[0];
        /* 不按「当前几点」裁掉后面的小时：真机数据后面本来就是 0，
           而补数据 / 看历史时把有数据的小时藏起来只会像「图坏了」。 */
        return Array.from({ length: 24 }, (_, h) => {
            const e = {};
            cats.concat([OTHER]).forEach(c => {
                const v = (cur.hoursCat[c] && cur.hoursCat[c][h]) || 0;
                if (v) e[c] = v;
            });
            return pack(e, {
                key: k, tick: h + ":00", label: h + ":00", fullLabel: h + ":00 – " + (h + 1) + ":00"
            });
        });
    }
    const isWeek = azView === "week";
    return keys.map(k => {
        const e = azDay(k) || {};
        const d = azDateOf(k);
        const tick = isWeek
            ? d.toLocaleDateString(loc, { weekday: "short" })
            : String(d.getDate());
        return pack(e, {
            key: k,
            tick,
            label: d.toLocaleDateString(loc, { month: "short", day: "numeric" }),
            fullLabel: d.toLocaleDateString(loc, { month: "short", day: "numeric", weekday: "short" }),
            future: k > today
        });
    });
}

function azNiceStep(v) {
    const steps = [5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240, 300, 360, 480, 720];
    for (let i = 0; i < steps.length; i++) if (steps[i] >= v) return steps[i];
    return Math.ceil(v / 60) * 60;
}
function azTickLabel(mins) {
    if (mins >= 60) {
        const h = Math.round((mins / 60) * 10) / 10;
        return (h % 1 === 0 ? h.toFixed(0) : h.toFixed(1)) + "h";
    }
    return Math.round(mins) + "m";
}

function azRenderYAxis(yEl, yMax, steps, topPad, plotH, color) {
    if (!yEl) return;
    yEl.textContent = "";
    for (let i = 0; i <= steps; i++) {
        const v = (yMax / steps) * i;
        const top = topPad + plotH - (i / steps) * plotH;
        const lbl = document.createElement("div");
        lbl.textContent = azTickLabel(v);
        lbl.style.cssText = "position:absolute;right:8px;top:" + Math.round(top - 6) + "px;font-size:11px;font-weight:700;line-height:1;color:" + color + ";";
        yEl.appendChild(lbl);
    }
}

function azTrendTipEl() {
    let tip = document.getElementById("az-trend-tip");
    if (!tip) {
        tip = document.createElement("div");
        tip.id = "az-trend-tip";
        tip.className = "chart-tooltip";
        tip.style.display = "none";
        document.body.appendChild(tip);
    }
    return tip;
}
function azHideTrendTip() {
    const tip = document.getElementById("az-trend-tip");
    if (tip) tip.style.display = "none";
}
function azShowTrendTip(ev, b) {
    const tip = azTrendTipEl();
    const rows = [];
    azCats().forEach(c => {
        const v = (b.catVals && b.catVals[c]) || 0;
        if (v) rows.push([catColor(c), catLabel(c, false), v]);
    });
    const other = (b.catVals && b.catVals.uncategorized) || 0;
    if (other) rows.push([catColor("uncategorized"), catLabel("uncategorized", false), other]);
    let html = '<div style="font-weight:800;margin-bottom:8px;border-bottom:1px solid var(--bd2);padding-bottom:6px">' + escHTML(b.fullLabel || b.label) + "</div>";
    rows.forEach(r => {
        html += '<div style="display:flex;justify-content:space-between;align-items:center;gap:20px;margin-bottom:4px;color:' + r[0] + '"><span>' + escHTML(r[1]) + ':</span> <span class="num">' + fmt(r[2]) + "</span></div>";
    });
    setSafeHTML(tip, html);
    tip.style.display = "flex";
    const rect = tip.getBoundingClientRect();
    let tx = ev.clientX + 12;
    let ty = ev.clientY + 12;
    if (tx + rect.width > window.innerWidth - 8) tx = ev.clientX - rect.width - 12;
    if (ty + rect.height > window.innerHeight - 8) ty = ev.clientY - rect.height - 12;
    tip.style.left = Math.max(8, tx) + "px";
    tip.style.top = Math.max(8, ty) + "px";
}

function azPaintTrend(cur, keys) {
    const card = $("az-trend-card");
    if (!card) return;
    if (azView === "year" || azLastEmpty) { card.style.display = "none"; return; }
    card.style.display = "";

    const isLight = azIsLight();
    const otherColor = catColor("uncategorized");
    const textMuted = isLight ? "rgba(15,23,42,.5)" : "rgba(255,255,255,.45)";
    const gridColor = isLight ? "rgba(15,23,42,.06)" : "rgba(255,255,255,.06)";

    const title = $("az-trend-title");
    if (title) {
        title.textContent = azView === "day"
            ? (azT("azTrendHourlyTitle") || "Screen time by category (hourly)")
            : (azT("azTrendDailyTitle") || "Screen time by category (daily)");
    }
    const legend = $("az-trend-legend");
    if (legend) {
        legend.textContent = "";
        const rows = [];
        azCats().forEach(c => {
            const secs = cur.cat[c] || 0;
            if (secs > 0) rows.push([catColor(c), catLabel(c, false), secs]);
        });
        if (cur.other > 0) rows.push([otherColor, catLabel("uncategorized", false), cur.other]);
        rows.forEach(row => {
            const el = document.createElement("span");
            el.innerHTML = '<i style="background:' + row[0] + '"></i>' + escHTML(row[1]) + ' <b>' + fmt(row[2]) + '</b>';
            legend.appendChild(el);
        });
    }

    const canvas = $("az-trend-canvas"), scroll = $("az-trend-scroll");
    if (!canvas || !scroll) return;
    const buckets = azTrendBuckets(cur, keys);
    /* 高度由左列卡片的实际高度决定（宽屏两列布局里卡片高度 = 一屏减头部）。
       矮视口（如 1366×900，底部还要放突破统计卡）允许把画布压到 120，
       否则 180 的最低高度会溢出卡片、把页面顶出 1px 滚动条。 */
    const minCanvasH = window.innerHeight <= 940 ? 120 : 180;
    const H = Math.max(minCanvasH, Math.round(scroll.clientHeight || AZ_TREND_BASE));
    const W = Math.max(280, scroll.clientWidth || 600);
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    canvas.style.width = W + "px";
    canvas.style.height = H + "px";
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    const topPad = 14, bottomPad = 30, padL = 6, padR = 6;
    const plotW = W - padL - padR;
    const plotH = H - topPad - bottomPad;
    const n = buckets.length;
    const gap = azView === "day" ? 10 : (azView === "week" ? 26 : 6);
    const barW = Math.max(4, (plotW - gap * (n - 1)) / n);
    const y0 = topPad + plotH;

    let maxMins = 0;
    buckets.forEach(b => {
        maxMins = Math.max(maxMins, b.total / 60);
    });
    const stepMins = azNiceStep(Math.max(10, maxMins / 4));
    const yMax = stepMins * 4;
    const yOf = mins => y0 - (mins / yMax) * plotH;

    /* 网格 */
    ctx.lineWidth = 1;
    ctx.strokeStyle = gridColor;
    for (let i = 0; i <= 4; i++) {
        const y = Math.round(yOf(stepMins * i)) + 0.5;
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(W - padR, y);
        ctx.stroke();
    }

    /* 「今天」竖线（周/月视图） */
    const today = azTodayISO();
    const todayIdx = buckets.findIndex(b => b.key === today);
    if (todayIdx >= 0 && azView !== "day") {
        const tx = padL + todayIdx * (barW + gap) + barW / 2;
        ctx.save();
        ctx.strokeStyle = isLight ? "rgba(29,111,232,.35)" : "rgba(59,155,255,.45)";
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(tx, topPad);
        ctx.lineTo(tx, y0);
        ctx.stroke();
        ctx.restore();
    }

    /* 柱子：下 → 上按分类顺序堆叠，「其他」压在最上面 */
    const stackCats = azCats();
    buckets.forEach((b, i) => {
        const x = padL + i * (barW + gap);
        let base = y0;
        stackCats.forEach(c => {
            const v = (b.catVals && b.catVals[c]) || 0;
            if (!v) return;
            const h = Math.max(1, (v / 60 / yMax) * plotH);
            base -= h;
            ctx.fillStyle = catColor(c);
            ctx.beginPath();
            if (ctx.roundRect) ctx.roundRect(x, base, barW, h, Math.min(3, barW / 2));
            else ctx.rect(x, base, barW, h);
            ctx.fill();
        });
        const other = (b.catVals && b.catVals.uncategorized) || 0;
        if (other) {
            const h = Math.max(1, (other / 60 / yMax) * plotH);
            base -= h;
            ctx.fillStyle = otherColor;
            ctx.beginPath();
            if (ctx.roundRect) ctx.roundRect(x, base, barW, h, Math.min(3, barW / 2));
            else ctx.rect(x, base, barW, h);
            ctx.fill();
        }
    });

    /* 横轴标签：抽稀，别让 11px 的字粘在一起 */
    ctx.fillStyle = textMuted;
    ctx.font = "600 11px Manrope, system-ui, sans-serif";
    ctx.textAlign = "center";
    buckets.forEach((b, i) => {
        let show = false;
        if (azView === "day") show = i % 3 === 0;
        else if (azView === "week") show = true;
        else show = (i === 0 || (i + 1) % 5 === 0 || i === n - 1);
        if (!show) return;
        const x = Math.min(W - padR - 10, Math.max(padL + 10, padL + i * (barW + gap) + barW / 2));
        ctx.fillText(b.tick, x, H - 9);
    });
    ctx.textAlign = "start";

    azRenderYAxis($("az-trend-y"), yMax, 4, topPad, plotH, textMuted);

    /* 悬停提示 */
    azHideTrendTip();
    canvas.onmousemove = (ev) => {
        const rect = canvas.getBoundingClientRect();
        const x = ev.clientX - rect.left;
        let idx = Math.floor((x - padL) / (barW + gap));
        if (idx < 0 || idx >= n) { azHideTrendTip(); return; }
        const b = buckets[idx];
        azShowTrendTip(ev, b);
    };
    canvas.onmouseleave = azHideTrendTip;
}

/* ───────────────────────────── 空态 ───────────────────────────── */

function azPaintEmpty(empty) {
    const box = $("az-empty");
    if (box) box.style.display = empty ? "" : "none";
    const dist = $("az-dist-card");
    if (dist) dist.style.display = empty ? "none" : "";
    const trend = $("az-trend-card");
    if (trend) trend.style.display = (empty || azView === "year") ? "none" : "";
    const heat = $("az-heatmap-card");
    if (heat) heat.style.display = (azView === "year" && !empty) ? "" : "none";
    const grid = $("az-main-grid");
    if (grid) grid.style.display = empty ? "none" : "";
    const now = $("az-empty-now");
    if (now) now.style.display = azIsCurrentPeriod() ? "none" : "";
}

/* ───────────────────────────── 网站榜 ───────────────────────────── */

function azSitesHeader() {
    const titleEl = $("az-sites-title");
    if (titleEl) {
        titleEl.textContent = azView === "day"
            ? (azT("azSitesToday") || "Sites today")
            : (azT("azTopSites") || "Top sites");
    }
    const box = $("az-sites-list");
    if (box && box.dataset.azWired !== "1") {
        box.dataset.azWired = "1";
        box.addEventListener("click", (ev) => {
            const ruleBtn = ev.target.closest(".az-site-rule");
            if (ruleBtn) {
                if (window.openAddOrEditModal) window.openAddOrEditModal(ruleBtn.getAttribute("data-domain"));
                return;
            }
            const catBtn = ev.target.closest(".az-site-cat");
            if (catBtn && !catBtn.querySelector("select")) {
                const dom = catBtn.getAttribute("data-domain");
                const sel = document.createElement("select");
                sel.className = "sel";
                sel.style.cssText = "padding:4px 8px;font-size:12px;max-width:130px;";
                (typeof allCats === "function" ? allCats() : azCats()).forEach(c => {
                    const o = document.createElement("option");
                    o.value = c;
                    o.textContent = catLabel(c, false);
                    if (c === catBtn.getAttribute("data-cat")) o.selected = true;
                    sel.appendChild(o);
                });
                catBtn.textContent = "";
                catBtn.appendChild(sel);
                sel.focus();
                sel.addEventListener("change", async () => {
                    await tagSite(dom, sel.value);
                    loadAnalytics();
                });
                sel.addEventListener("blur", () => azRenderSites(azLastStats));
            }
        });
    }
}

function azRenderSites(st) {
    azSitesHeader();
    const box = $("az-sites-list");
    if (!box || !st) return;
    const total = st.screen || 0;
    let rows = Object.keys(st.sites || {}).map(dom => ({
        dom,
        secs: st.sites[dom],
        cat: (getEffectiveCat(dom) || {}).cat || "uncategorized"
    })).sort((a, b) => b.secs - a.secs);

    const q = (azSitesSearch || "").toLowerCase().trim();
    if (q) rows = rows.filter(r => r.dom.toLowerCase().indexOf(q) >= 0);
    const all = rows;
    /* 列表本身就是滚动容器，不再有「展开全部 / 收起」——
       一次渲染全部（上限 AZ_MAX_ROWS），由卡片高度决定露几行。 */
    const maxSecs = all.length ? all[0].secs : 1;

    box.textContent = "";
    if (!rows.length) {
        const e = document.createElement("div");
        e.className = "empty";
        e.textContent = q
            ? (azT("azSearchNoMatch", [q]) || "No match")
            : (azT("azEmptyRange") || "No screen time recorded in this range.");
        box.appendChild(e);
        return;
    }
    rows.slice(0, AZ_MAX_ROWS).forEach((r, i) => {
        const row = document.createElement("div");
        row.className = "az-site-row";
        const color = catColor(r.cat);
        setSafeHTML(row,
            '<span class="az-site-idx num">' + (i + 1) + '</span>'
            + '<span class="az-site-dom">' + getFav(r.dom) + '<span class="az-site-name">' + escHTML(r.dom) + '</span></span>'
            + '<button class="az-site-cat" data-domain="' + escHTML(r.dom) + '" data-cat="' + escHTML(r.cat) + '" style="--az-cat:' + color + '">' + escHTML(catLabel(r.cat, false)) + '</button>'
            + '<span class="az-site-bar"><span style="width:' + azPct(r.secs, maxSecs) + '%;background:' + color + '"></span></span>'
            + '<span class="az-site-secs num">' + fmt(r.secs) + '</span>'
            + '<span class="az-site-pct num">' + azPct(r.secs, total) + '%</span>'
            + '<button class="az-site-rule" data-domain="' + escHTML(r.dom) + '" title="' + escHTML(t_("addOrEditRule") || "") + '">🛡</button>');
        box.appendChild(row);
    });
}

/* ───────────────────────── 突破限制统计卡 ───────────────────────── */

let azOvStats = null;

function azOvReasonText(reason) {
    const s = String(reason == null ? "" : reason).trim();
    return s || "（未填写）";
}
function azOvTimeText(at) {
    try {
        const d = new Date(Number(at));
        if (!isFinite(d.getTime())) return "";
        return (d.getMonth() + 1) + "-" + azPad2(d.getDate()) + " " + azPad2(d.getHours()) + ":" + azPad2(d.getMinutes());
    } catch (_) { return ""; }
}
function azOvEl(id) { return $(id); }

function azPaintOverrideStats(stats) {
    const totalEl = azOvEl("az-ov-total-num");
    const todayEl = azOvEl("az-ov-today");
    const hintEl = azOvEl("az-ov-total");
    const reasonsEl = azOvEl("az-ov-reasons");
    const recentEl = azOvEl("az-ov-recent");
    const reasonsWrap = azOvEl("az-ov-reasons-wrap");
    const recentWrap = azOvEl("az-ov-recent-wrap");
    const emptyEl = azOvEl("az-ov-empty");
    if (!reasonsEl || !recentEl) return;
    const total = Number(stats && stats.total) || 0;
    const today = Number(stats && stats.today) || 0;
    if (totalEl) totalEl.textContent = String(total);
    if (todayEl) todayEl.textContent = String(today);
    if (hintEl) hintEl.textContent = total ? "共 " + total + " 次 · 今日 " + today + " 次" : "";
    reasonsEl.textContent = "";
    recentEl.textContent = "";
    const top = Array.isArray(stats && stats.topReasons) ? stats.topReasons.slice(0, 5) : [];
    const recent = Array.isArray(stats && stats.recent) ? stats.recent.slice(0, 5) : [];
    const empty = !total && !top.length && !recent.length;
    if (reasonsWrap) reasonsWrap.style.display = empty ? "none" : "";
    if (recentWrap) recentWrap.style.display = empty ? "none" : "";
    if (emptyEl) emptyEl.style.display = empty ? "flex" : "none";
    if (empty) return;

    top.forEach(row => {
        const el = document.createElement("div");
        el.className = "az-ov-reason-row";
        setSafeHTML(el,
            '<span class="az-ov-reason-text">' + escHTML(azOvReasonText(row && row.reason)) + '</span>'
            + '<b class="num">' + (Number(row && row.count) || 0) + '</b>');
        reasonsEl.appendChild(el);
    });

    recent.forEach(row => {
        const el = document.createElement("div");
        el.className = "az-ov-recent-row";
        const names = Array.isArray(row && row.ruleNames)
            ? row.ruleNames.filter(Boolean).join("、")
            : String((row && row.ruleNames) || "");
        const target = row && row.target;
        const site = (target && typeof target === "object")
            ? String(target.label || target.value || "")
            : String(target || "");
        const parts = [azOvTimeText(row && row.at), names, site, azOvReasonText(row && row.reason)];
        el.title = parts.filter(Boolean).join(" · ");
        const cls = ["az-ov-when", "az-ov-rule", "az-ov-site", "az-ov-why"];
        setSafeHTML(el, parts.map((t, i) =>
            '<span class="' + cls[i] + '">' + escHTML(t || "—") + '</span>'
        ).join('<span class="az-ov-sep">·</span>'));
        recentEl.appendChild(el);
    });
}

/* 打开数据分析页时拉一次突破统计；失败静默走空态，不弹错。 */
async function azLoadOverrideStats() {
    let res = null;
    try { res = await msg("ENGINE_OVERRIDE_STATS"); } catch (_) { res = null; }
    azOvStats = (res && res.ok !== false) ? res : null;
    azPaintOverrideStats(azOvStats);
    try { azFitTopRegion(); } catch (_) {}
}

/* ───────────────────────────── 主渲染 ───────────────────────────── */

async function azRender() {
    azShowPanel();
    azLastStats = null;

    const v = azView;
    const keys = azKeysFor(v, azAnchor);
    const cmp = (v !== "year") ? azCmpKeysFor(v) : null;

    const need = keys.slice();
    if (cmp) need.push.apply(need, azKeysBetween(cmp.from, cmp.to, 400));
    await azEnsure(need);

    const cur = azCompute(keys);
    azLastStats = cur;
    azLastKeys = keys;
    const cmpSt = cmp ? azCompute(azKeysBetween(cmp.from, cmp.to, 400)) : null;
    const empty = cur.screen <= 0;
    azLastEmpty = empty;

    azPaintHero(cur, cmpSt);
    azPaintEmpty(empty);
    if (!empty) {
        azPaintDist(cur);
        if (v !== "year") azPaintTrend(cur, keys);
    }
    azRenderSites(cur);

    if (v === "year" && !empty && typeof renderInsights === "function") {
        try { await renderInsights(); } catch (e) { console.warn("[AZ] 热力图失败", e); }
    }
    /* 必须放在最后：上面每一块都会改高度，这里才量得准 */
    azFitTopRegion();
}

/* 宽屏两列：把「趋势 + 网站榜」那一行的底边压到视口底，整页不用滚。
   年视图没有可压缩的两列，保持自然高度（热力图 + 下面网站榜）。 */
function azFitTopRegion() {
    const tab = $("tab-analytics"), panels = $("az-panels"), grid = $("az-main-grid");
    if (!tab || !panels) return;
    panels.style.minHeight = "0px";
    if (grid) grid.style.height = "";

    if (azLastEmpty) return;
    if (!grid || getComputedStyle(grid).display === "none") return;

    /* 下方新增的「突破限制」卡是固定高度的通栏卡：先把它和间距从可用高度里扣掉，
       剩下的才是「趋势 + 网站榜」那一行能占的高度。窄屏（1366×900）也保持整页不滚。 */
    const ovCard = $("az-ov-card");
    const ovReserve = (ovCard && getComputedStyle(ovCard).display !== "none")
        ? Math.round(ovCard.getBoundingClientRect().height) + 12 : 0;
    const top = grid.getBoundingClientRect().top;
    const avail = Math.round(window.innerHeight - top - 40 - ovReserve);
    /* 年视图左列是日历热力图（13 行 × 31 列）；给足高度，别把最后几个月裁掉 */
    const h = (azView === "year") ? Math.min(avail, 480) : avail;
    grid.style.height = Math.max(220, h) + "px";
    if (azView !== "year" && azLastStats) azPaintTrend(azLastStats, azLastKeys);
    /* 实测校正：不同视口下 #az-panels 的 flex 余量 / 底部留白会差十几像素，
       直接量一次真实溢出再扣掉，保证 1366×900 也整页不滚。 */
    const over = Math.round(document.documentElement.scrollHeight - window.innerHeight);
    if (over > 0) {
        const cur = parseFloat(grid.style.height) || h;
        const next = Math.max(220, cur - over);
        if (next !== cur) {
            grid.style.height = next + "px";
            if (azView !== "year" && azLastStats) azPaintTrend(azLastStats, azLastKeys);
        }
    }
}

/* ───────────────────────────── 事件绑定 ───────────────────────────── */

function azWire() {
    if (azBound) return;
    azBound = true;

    document.querySelectorAll("#az-tabs [data-view]").forEach(b => {
        b.addEventListener("click", () => {
            azView = b.getAttribute("data-view");
            azShowPanel();
            azRender();
        });
    });

    ["day", "week", "month", "year"].forEach(v => {
        const prev = azEl(v, "prev"), next = azEl(v, "next"), now = azEl(v, "now");
        if (prev) prev.addEventListener("click", () => { if (v !== azView) return; azAnchor = azStep(v, azAnchor, -1); azRender(); });
        if (next) next.addEventListener("click", () => { if (v !== azView) return; azAnchor = azStep(v, azAnchor, 1); azRender(); });
        if (now) now.addEventListener("click", () => { if (v !== azView) return; azAnchor = azTodayISO(); azRender(); });
    });

    const emptyNow = $("az-empty-now");
    if (emptyNow) emptyNow.addEventListener("click", () => { azAnchor = azTodayISO(); azRender(); });

    const search = $("az-sites-search");
    if (search) {
        let deb = null;
        search.addEventListener("input", () => {
            clearTimeout(deb);
            deb = setTimeout(() => { azSitesSearch = search.value; azRenderSites(azLastStats); }, 120);
        });
    }

    /* 窗口高度变了：趋势 / 热力图要重量，一屏贴合也要重算 */
    let rzDeb = null;
    window.addEventListener("resize", () => {
        clearTimeout(rzDeb);
        rzDeb = setTimeout(() => {
            if (!document.documentElement.classList.contains("ff-az-fit")) return;
            if (azLastEmpty) return;
            if (azView === "year" && azHeatCache) azDrawHeatmap();
            azFitTopRegion();
        }, 200);
    });

    // 这几个标题由 JS 动态写，去掉 data-i18n 免得 translatePage 覆盖
    ["az-sites-title", "az-trend-title", "az-dist-total"].forEach(id => {
        const el = $(id);
        if (el) el.removeAttribute("data-i18n");
    });
}

async function azInit() {
    azWire();
    window.__azCompact = AZ_COMPACT;
    try {
        const a = await gSync(["settings"]);
        const s = (a && a.settings) || {};
        window.__azWeekStartsOn = s.weekStartsOn === "sun" ? "sun" : "mon";
    } catch (e) { /* 用默认值 */ }
    azShowPanel();
    window.__azReady = true;
    // 测试探针：暴露纯函数给 ui-smoke 校验「期次区间算得对不对」（不影响运行）
    window.azRangeFor = azRangeFor;
    window.azKeysFor = azKeysFor;
    window.azDateOf = azDateOf;
    window.azAnchor = () => azAnchor;
    window.azView = () => azView;
    // 测试探针：突破统计卡失败 / 空态切换（不影响运行）。
    window.azRefreshOverrideStats = azLoadOverrideStats;
}

async function loadAnalytics() {
    const _t0 = Date.now();
    try {
        await loadCategories();
        if (!azInitDone) { await azInit(); azInitDone = true; }
        await azLoadOverrideStats();
        await azRender();
    } catch (err) {
        console.error("[FF] Error rendering analytics view:", err);
    }
    ffSyncAzFit();
    window.__azLastRenderMs = Date.now() - _t0;
}

/* 「一屏版式」开关：数据分析页在前台时给 <html> 挂 ff-az-fit。
   样式见 dashboard.css 末尾（面板 flex + space-between），高度由 azFitTopRegion() 现算。
   切到别的标签必须摘掉，否则设置页 / 锁定页的面板也会被摊开。 */
function ffSyncAzFit() {
    const tab = $("tab-analytics");
    const on = !!(tab && tab.classList.contains("act"));
    document.documentElement.classList.toggle("ff-az-fit", on);
}

// FF v4.2: Insights — 365-day GitHub-style consistency heatmap.
// 2026-10-24：改为通栏自适应宽度（不再横向裁掉半年），摘要行写真实数字。
async function renderInsights() {
    const canvas = $("heatmap-canvas");
    if (!canvas) return;
    const loader = $("heatmap-loading");
    if (loader) loader.style.display = "block";
    canvas.style.display = "none";
    // Build 365 day keys (oldest → newest)
    const keys = [];
    const today = new Date(); today.setHours(0, 0, 0, 0);
    for (let i = 364; i >= 0; i--) {
        const d = new Date(today); d.setDate(today.getDate() - i);
        keys.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`);
    }
    const [rangeRes, settingsRes] = await Promise.all([
        msg("STATS_GET_RANGE", { days: keys }),
        gSync(["settings"])
    ]);
    const data = rangeRes?.data || {};
    recalculateRangeStats(data);
    const settings = settingsRes?.settings || {};
    const minActiveSecs = 60 * (settings.heatmapMinActive || 10);

    // 日历热力图固定画最近 365 天：数据再少也保留整张灰底网格（不再从「第一天有数据」才起画）
    // 没有分类类型后，格子强度只按当天总屏幕时间分档，不再算专注比例。
    const cellStatus = {}, dailyTotals = {};
    let active = 0, activeSecs = 0;
    keys.forEach(k => {
        const d = data[k] || {};
        const total = azEntryTotal(d);
        const cats = {};
        let catSum = 0;
        azCats().forEach(c => {
            const v = typeof d[c] === "number" ? d[c] : 0;
            if (v) { cats[c] = v; catSum += v; }
        });
        dailyTotals[k] = { total, cats, other: Math.max(0, total - catSum) };
    });
    keys.forEach(k => {
        const { total } = dailyTotals[k];
        if (total < minActiveSecs) { cellStatus[k] = "empty"; return; }
        active++;
        activeSecs += total;
        const mins = total / 60;
        if (mins >= 300) cellStatus[k] = "best";
        else if (mins >= 180) cellStatus[k] = "great";
        else if (mins >= 90) cellStatus[k] = "good";
        else cellStatus[k] = "ok";
    });
    const avgActive = active > 0 ? Math.round(activeSecs / active) : 0;

    azHeatCache = { keys, cellStatus, dailyTotals, active, avgActive, settings };
    azDrawHeatmap();

    // 图例 = 阈值设置入口（原有功能，保留）
    const legend = $("heatmap-legend");
    if (legend && !legend.dataset.wired) {
        legend.dataset.wired = "true";
        legend.addEventListener("click", async () => {
            const existing = document.querySelector(".hm-modal-overlay");
            if (existing) existing.remove();

            const settingsRes2 = await gSync(["settings"]);
            const settings2 = settingsRes2?.settings || {};
            const overlay = document.createElement("div");
            overlay.className = "overlay hm-modal-overlay";
            overlay.style.zIndex = "9999";
            setSafeHTML(overlay, `
              <div class="card" style="width:100%;max-width:460px;padding:0;display:flex;flex-direction:column;max-height:85vh;overflow:hidden;">
                <div style="padding:var(--space-lg) var(--space-lg) var(--space-md);border-bottom:1px solid var(--bd);display:flex;justify-content:space-between;align-items:center;flex-shrink:0;">
                  <div style="font-size:20px;font-weight:800;color:var(--tx);display:flex;align-items:center;gap:var(--space-xs);">
                    ${FlowIcons.get("gear", { size: 20, style: "vertical-align:middle;flex-shrink:0;" })}
                    <span>${t_("heatmapThresholds") || "Heatmap Thresholds"}</span>
                  </div>
                  <button id="hm-close" style="background:none;border:none;color:var(--tx3);cursor:pointer;padding:var(--space-xxs);display:inline-flex;align-items:center;justify-content:center;">
                    ${FlowIcons.get("close", { size: 18 })}
                  </button>
                </div>
                <div style="padding:var(--space-lg);display:flex;flex-direction:column;gap:var(--space-lg);overflow-y:auto;flex:1;">
                  <div>
                    <label class="slbl" style="display:block;margin-bottom:var(--space-xs);">${t_("minActiveTimeMins") || "Minimum Active Time (minutes)"}</label>
                    <input type="number" id="hm-min-active" class="inp" value="${settings2.heatmapMinActive || 10}" style="width:100%"/>
                    <div style="font-size:12px;color:var(--tx3);margin-top:var(--space-xxs);">${t_("minActiveTimeDesc") || "Minimum total tracked time to color a day."}</div>
                  </div>
                </div>
                <div style="padding:var(--space-md) var(--space-lg) var(--space-lg);border-top:1px solid var(--bd);display:flex;gap:var(--space-sm);justify-content:flex-end;flex-shrink:0;">
                  <button class="bs" id="hm-cancel">${t_("cancel") || "Cancel"}</button>
                  <button class="bp" id="hm-save" style="font-size:13px;font-weight:700;">${t_("saveSettings") || "Save Settings"}</button>
                </div>
              </div>
            `);
            document.body.appendChild(overlay);

            const cancelBtn = overlay.querySelector("#hm-cancel");
            const closeBtn = overlay.querySelector("#hm-close");
            const saveBtn = overlay.querySelector("#hm-save");

            if (cancelBtn) cancelBtn.onclick = () => overlay.remove();
            if (closeBtn) closeBtn.onclick = () => overlay.remove();
            overlay.onclick = (e) => { if (e.target === overlay) overlay.remove(); };

            if (saveBtn) {
                saveBtn.onclick = async () => {
                    const sv = (await gSync(["settings"])).settings || {};
                    sv.heatmapMinActive = parseInt(overlay.querySelector("#hm-min-active").value) || 10;

                    await sSync({ settings: sv });

                    overlay.remove();
                    renderInsights();
                    if (typeof toast === "function") toast(t_("thresholdsUpdated") || "Thresholds updated", "ok");
                };
            }
        });
    }
}

/* 真正画热力图：缓存 → canvas。窗口变化时只重画，不再重新取数。 */
function azDrawHeatmap() {
    const cache = azHeatCache;
    const canvas = $("heatmap-canvas");
    if (!cache || !canvas) return;
    const { keys, cellStatus, dailyTotals, active, avgActive, settings } = cache;

    /* 按容器宽度排版成「月份 × 日」的日历热力图（1:1 绘制）。
       年度热力图放在左列时只有 ~650px 宽，53 列的 GitHub 式会缩成 6px 的小点；
       改成 13 行 × 31 列后格子能到 ~18px，也正好填满卡片高度。 */
    const wrap = $("heatmap-wrap") || canvas.parentElement;
    const avail = Math.max(240, (wrap ? wrap.clientWidth : 900) || 900);
    const rows = [];
    const rowOf = new Map();
    keys.forEach(k => {
        const ym = k.slice(0, 7);
        if (!rowOf.has(ym)) {
            rowOf.set(ym, rows.length);
            rows.push({
                ym,
                label: new Date(k + "T00:00:00").toLocaleDateString(getLocale(), { month: "short" }),
                days: {}
            });
        }
        rows[rowOf.get(ym)].days[parseInt(k.slice(8), 10)] = k;
    });
    const leftPad = 34, topPad = 20, bottomPad = 4, cols = 31, gap = 2;
    let cell = Math.floor((avail - leftPad - gap * (cols - 1)) / cols);
    cell = Math.max(8, Math.min(28, cell));
    const rowH = cell + gap;
    const W = leftPad + cols * cell + gap * (cols - 1);
    const H = topPad + rows.length * rowH - gap + bottomPad;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    canvas.style.width = W + "px";
    canvas.style.height = H + "px";
    canvas.style.transform = "";
    canvas.style.marginBottom = "";
    canvas.style.marginRight = "";

    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    const isLight = document.documentElement.classList.contains("light");
    const COLORS = isLight ? {
        empty: "rgba(0,0,0,0.05)",
        ok: "rgba(29, 111, 232,0.15)",
        good: "rgba(29, 111, 232,0.35)",
        great: "rgba(29, 111, 232,0.65)",
        best: "#1D6FE8"
    } : {
        empty: "rgba(255,255,255,0.05)",
        ok: "rgba(59,155,255,0.30)",
        good: "rgba(59,155,255,0.55)",
        great: "rgba(59,155,255,0.80)",
        best: "#3B9BFF"
    };
    const textStyle = isLight ? "rgba(0,0,0,0.45)" : "rgba(255,255,255,0.45)";
    const monthTextStyle = isLight ? "rgba(0,0,0,0.55)" : "rgba(255,255,255,0.55)";

    ctx.font = "10px Inter, system-ui, sans-serif";
    ctx.fillStyle = textStyle;
    const cellRects = [];

    // 左侧：月份
    rows.forEach((r, ri) => {
        ctx.fillText(r.label, 0, topPad + ri * rowH + cell / 2 + 3);
    });
    // 顶部：日号
    ctx.fillStyle = monthTextStyle;
    ctx.textAlign = "center";
    [1, 5, 10, 15, 20, 25, 30].forEach(d => {
        ctx.fillText(String(d), leftPad + (d - 1) * rowH + cell / 2, 12);
    });
    ctx.textAlign = "start";

    // 格子：整月都画（没有数据 / 不在 365 天窗口里的日期也留灰底），保持网格完整
    rows.forEach((r, ri) => {
        const parts = r.ym.split("-");
        const daysInMonth = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10), 0).getDate();
        for (let day = 1; day <= daysInMonth; day++) {
            const k = r.days[day];
            const status = k ? (cellStatus[k] || "empty") : "empty";
            const x = leftPad + (day - 1) * rowH;
            const y = topPad + ri * rowH;
            ctx.fillStyle = COLORS[status];
            ctx.beginPath();
            if (ctx.roundRect) ctx.roundRect(x, y, cell, cell, Math.min(3, cell / 3)); else ctx.rect(x, y, cell, cell);
            ctx.fill();
            if (k && dailyTotals[k]) {
                cellRects.push({ x, y, k, status, total: dailyTotals[k].total, cats: dailyTotals[k].cats, other: dailyTotals[k].other });
            }
        }
    });

    const loader = $("heatmap-loading");
    if (loader) loader.style.display = "none";
    canvas.style.display = "block";

    /* 摘要行：原来永远是「—」（没人写它）。现在写真实数字。 */
    const sumEl = $("az-heat-summary");
    if (sumEl) {
        const txt = azT("azHeatSummary", [String(active), fmt(avgActive)]);
        sumEl.textContent = txt || (active + " · " + fmt(avgActive));
    }

    // Tooltip: real invisible DOM cells over the canvas (same as before, scale-corrected)
    const tip = (function () {
        let t = $("heatmap-tooltip-live");
        if (!t) {
            t = document.createElement("div");
            t.id = "heatmap-tooltip-live";
            t.className = "chart-tooltip";
            t.style.display = "none";
            document.body.appendChild(t);
        }
        return t;
    })();
    const oldTip = $("heatmap-tooltip");
    if (oldTip) oldTip.style.display = "none";
    canvas.onmousemove = null;
    canvas.onmouseleave = null;

    let hoverLayer = $("heatmap-hover-layer");
    if (!hoverLayer) {
        hoverLayer = document.createElement("div");
        hoverLayer.id = "heatmap-hover-layer";
    }
    if (wrap && hoverLayer.parentElement !== wrap) wrap.appendChild(hoverLayer);
    hoverLayer.textContent = "";
    hoverLayer.style.cssText = [
        "position:absolute",
        "left:0",
        "top:0",
        "width:" + W + "px",
        "height:" + H + "px",
        "z-index:5",
        "pointer-events:auto"
    ].join(";") + ";";
    canvas.style.position = "relative";
    canvas.style.zIndex = "1";

    const hideHeatmapTip = () => {
        tip.style.display = "none";
        tip.style.opacity = "0";
    };
    const showHeatmapTip = (ev, hit) => {
        let dateLabel = hit.k;
        try {
            const parts = hit.k.split("-");
            const dObj = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
            dateLabel = dObj.toLocaleDateString(getLocale(), { weekday: "short", month: "short", day: "numeric" });
        } catch (e) { }
        const rows = [];
        azCats().forEach(c => {
            const v = (hit.cats && hit.cats[c]) || 0;
            if (v) rows.push([catColor(c), catLabel(c, false), v]);
        });
        if (hit.other > 0) rows.push([catColor("uncategorized"), catLabel("uncategorized", false), hit.other]);
        const body = rows.slice(0, 5).map(r =>
            `<div style="display:flex;justify-content:space-between;align-items:center;gap:20px;margin-bottom:4px;color:${r[0]}"><span>${escHTML(r[1])}:</span> <span class="num">${fmt(r[2])}</span></div>`
        ).join("");
        setSafeHTML(tip, `<div style="font-weight:800;margin-bottom:8px;border-bottom:1px solid var(--bd2);padding-bottom:6px">${dateLabel}</div>
            ${body}
            <div style="display:flex;justify-content:space-between;align-items:center;gap:20px;margin-top:6px;padding-top:6px;border-top:1px solid var(--bd2);color:var(--tx2)"><span>${t_("totalScreenTime")}:</span> <span class="num">${fmt(hit.total)}</span></div>`);
        tip.style.display = "flex";
        tip.style.opacity = "1";
        const tipRect = tip.getBoundingClientRect();
        let tx = ev.clientX + 12;
        let ty = ev.clientY + 12;
        if (tx + tipRect.width > window.innerWidth - 8) tx = ev.clientX - tipRect.width - 12;
        if (ty + tipRect.height > window.innerHeight - 8) ty = ev.clientY - tipRect.height - 12;
        tip.style.left = Math.max(8, tx) + "px";
        tip.style.top = Math.max(8, ty) + "px";
    };

    hoverLayer.textContent = "";
    hoverLayer.onmousemove = (ev) => {
        const rect = hoverLayer.getBoundingClientRect();
        const mouseX = ev.clientX - rect.left;
        const mouseY = ev.clientY - rect.top;
        const hit = cellRects.find(r =>
            mouseX >= r.x && mouseX <= r.x + cell &&
            mouseY >= r.y && mouseY <= r.y + cell
        );
        if (hit) showHeatmapTip(ev, hit);
        else hideHeatmapTip();
    };
    hoverLayer.onmouseleave = hideHeatmapTip;
}

function getDays(e) {
    // Bug #1 fix: use const/let throughout to prevent var-hoisting shadowing between branches.
    // FF v4.4: supports number-of-days OR { from: 'YYYY-MM-DD', to: 'YYYY-MM-DD' }.
    if (e && typeof e === "object" && e.from && e.to) {
        const t = [], a = [];
        const start = new Date(e.from + "T00:00:00");
        const end = new Date(e.to + "T00:00:00");
        if (isNaN(start) || isNaN(end) || end < start) return { days: [], labels: [] };
        const maxDays = 365;
        let cursor = new Date(start);
        while (cursor <= end && t.length < maxDays) {
            const s = cursor.getFullYear(),
                o = String(cursor.getMonth() + 1).padStart(2, "0"),
                r = String(cursor.getDate()).padStart(2, "0");
            t.push(`${s}-${o}-${r}`);
            a.push(cursor.toLocaleDateString(getLocale(), { month: "short", day: "numeric" }));
            cursor.setDate(cursor.getDate() + 1);
        }
        return { days: t, labels: a };
    }
    const t = [], a = [];
    for (let n = (parseInt(e) || 7) - 1; n >= 0; n--) {
        const i = new Date;
        i.setDate(i.getDate() - n);
        const s = i.getFullYear(),
            o = String(i.getMonth() + 1).padStart(2, "0"),
            r = String(i.getDate()).padStart(2, "0");
        t.push(`${s}-${o}-${r}`);
        a.push(i.toLocaleDateString(getLocale(), { month: "short", day: "numeric" }));
    }
    return { days: t, labels: a };
}
document.querySelectorAll(".nav-links .ni").forEach(e => {
    e.addEventListener("click", async () => {
        var t = e.getAttribute("data-tab");
        if (!t) return;
        document.querySelectorAll(".nav-links .ni").forEach(button => {
            button.classList.remove("act");
            button.setAttribute("aria-selected", "false");
            button.removeAttribute("aria-current");
        });
        document.querySelectorAll(".tab").forEach(e => e.classList.remove("act"));
        e.classList.add("act");
        e.setAttribute("aria-selected", "true");
        e.setAttribute("aria-current", "page");
        const targetTab = $("tab-" + t);
        if (targetTab) targetTab.classList.add("act");
        ffSyncAzFit();
        "analytics" === t && (loadAnalytics(), loadDashboardStreak());
        "settings" === t && loadExtendedSettings();
        "sitemanager" === t && (async () => { await Promise.all([loadRules(), loadCategories(), loadVisitedSites(), loadExtendedSettings()]); renderCategories(); renderGranularBlocksUI(); })();

    })
}),
    $("btn-bulk-edit") && $("btn-bulk-edit").addEventListener("click", async () => {
        await promptPinIfEnabled("lockRules") && (isBulkMode = !0, bulkSelected.clear(), $("btn-bulk-edit").style.display = "none", $("bulk-actions").style.display = "flex", renderCombined())
    }), $("btn-bulk-cancel") && $("btn-bulk-cancel").addEventListener("click", () => {
        isBulkMode = !1, bulkSelected.clear(), $("btn-bulk-edit").style.display = "", $("bulk-actions").style.display = "none", renderCombined()
    }), $("btn-bulk-delete") && $("btn-bulk-delete").addEventListener("click", async () => {
        if (0 === bulkSelected.size) return void toast(t_("noItemsSelected"), "er");
        if (!(await showConfirm(t_("deleteRules"), t_("deleteRulesConfirm", [bulkSelected.size]), { isDestructive: true, confirmText: t_("deleteConfirmBtn") }))) return;
        // 锁生成的规则不在规则表里显示，批量删除也就碰不到它们
        rules = rules.filter(e => !bulkSelected.has(e.id));
        allowList = allowList.filter(e => !bulkSelected.has(e));
        neverTrackDomains = neverTrackDomains.filter(e => !bulkSelected.has(e));
        await saveRulesAndSync(rules);
        await sLocal({
            allowList: allowList,
            neverTrackDomains: neverTrackDomains
        });
        await msg("TRIGGER_DNR_UPDATE");
        isBulkMode = !1;
        bulkSelected.clear();
        document.querySelectorAll("#btn-bulk-edit, .btn-bulk-edit-shared").forEach(btn => btn.style.display = "");
        $("bulk-actions").style.display = "none";
        renderCombined();
        toast(t_("itemsDeleted"), "ok");
    }), $("btn-add-block") && $("btn-add-block").addEventListener("click", async function () {
        var e = $("cat-inp").value.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0];
        if (!e) return toast(t_("enterDomain"), "er");

        var t = "distraction";
        var a = $("cat-redir").value.trim();



        var mId = $("m-id").value;
        var aIdx = rules.findIndex(r => r.id === mId || r.domain === e);

        var ruleObj;
        if (aIdx !== -1) {
            ruleObj = rules[aIdx];
            ruleObj.domain = e;
            ruleObj.category = t;
        } else {
            ruleObj = {
                id: uid(),
                domain: e,
                category: t
            };
            rules.push(ruleObj);
        }

        ruleObj.timeLimitEnabled = $("m-mode-limit").checked;
        ruleObj.dailyLimitSecs = ruleObj.timeLimitEnabled ? 60 * parseInt($("m-lim").value, 10) : 0;

        ruleObj.instantBlock = ruleObj.timeLimitEnabled && ruleObj.dailyLimitSecs === 0;
        if (ruleObj.instantBlock) {
            ruleObj.timeLimitEnabled = false; // Background script uses instantBlock
        }

        ruleObj.scheduleEnabled = $("m-mode-schedule").checked;
        ruleObj.cooldownEnabled = $("m-mode-cooldown").checked;
        ruleObj.sessionLimitEnabled = $("m-mode-session").checked;
        ruleObj.redirectUrl = a || null;
        ruleObj.scheduleEnabled ? ruleObj.schedules = getSlots() : ruleObj.schedules = [];
        ruleObj.cooldownTimer = ruleObj.cooldownEnabled ? parseInt($("m-cd-wait").value, 10) : 10;
        ruleObj.cooldownFrequency = ruleObj.cooldownEnabled ? $("m-cd-freq").value : "always";
        ruleObj.sessionLimitSecs = ruleObj.sessionLimitEnabled ? 60 * parseInt($("m-session-limit").value, 10) : 300;
        ruleObj.sessionCooldownSecs = ruleObj.sessionLimitEnabled ? 60 * parseInt($("m-session-cooldown").value, 10) : 600;

        const _checkedDays = Array.from(document.querySelectorAll('.m-day-cb')).filter(cb => cb.checked).map(cb => parseInt(cb.value));
        ruleObj.activeDays = _checkedDays.length === 7 ? null : _checkedDays;

        // ── v10.2 新策略字段 ──────────────────────────────────────────
        ruleObj.urlPaths = (typeof normalizeUrlPaths === "function")
            ? normalizeUrlPaths($("m-urlpaths") ? $("m-urlpaths").value : "")
            : [];
        const _expChoice = $("m-expires") ? $("m-expires").value : "0";
        if (_expChoice !== "keep") ruleObj.expiresAt = dashboardExpiryTs(_expChoice);
        ruleObj.scheduleJitterMins = Math.max(0, Math.min(60, parseInt($("m-jitter") ? $("m-jitter").value : "0", 10) || 0));
        ruleObj.cooldownEscalate = !!( $("m-cd-escalate") && $("m-cd-escalate").checked );
        ruleObj.hopGuardEnabled = !!( $("m-hop-enable") && $("m-hop-enable").checked );
        ruleObj.hopGuardVisits = Math.max(2, parseInt($("m-hop-visits") ? $("m-hop-visits").value : "5", 10) || 5);
        ruleObj.hopGuardWindowMins = Math.max(1, parseInt($("m-hop-window") ? $("m-hop-window").value : "10", 10) || 10);
        ruleObj.hopGuardBlockMins = Math.max(1, parseInt($("m-hop-block") ? $("m-hop-block").value : "10", 10) || 10);
        ruleObj.paused = !!( $("m-paused") && $("m-paused").checked );

        await saveRulesAndSync(rules);

        await msg("TRIGGER_DNR_UPDATE");
        $("cat-inp").value = ""; $("cat-redir").value = ""; $("m-id").value = "";
        if ($("add-rule-modal")) $("add-rule-modal").classList.add("hide");
        renderCombined();
    }), $("btn-add-tag-inline") && $("btn-add-tag-inline").addEventListener("click", async function () {
        var e = $("mon-inp-domain").value.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0];
        if (e) {
            var t = $("mon-cat").value;
            await tagSite(e, t);
            $("mon-inp-domain").value = "";
            $("mon-inp-domain").blur();
            $("add-rule-modal") && $("add-rule-modal").classList.add("hide");
            toast(t_("taggedSuccessfully", [e]), "ok");
            if (typeof renderTopSites === "function") renderTopSites();
            if (typeof loadAnalytics === "function") loadAnalytics();
        } else toast(t_("enterDomain"), "er")
    }), $("cat-inp") && $("cat-inp").addEventListener("keydown", e => {
        // FF v4.9 — "Just Tag" removed from Rule Manager. Enter now triggers Block.
        if ("Enter" === e.key) {
            const target = $("btn-add-block") || $("btn-add-cat");
            if (target) target.click();
        }
    }), $("add-sched-slot") && $("add-sched-slot").addEventListener("click", () => {
        var e = getSlots();
        e.push({
            start: "09:00",
            end: "17:00"
        }), renderScheduleSlots(e)
    }), ["m-mode-limit", "m-mode-schedule", "m-mode-cooldown", "m-mode-session"].forEach(e => {
        $(e)?.addEventListener("change", () => {
            $("mf-tl").style.display = $("m-mode-limit").checked ? "block" : "none";
            $("mf-sc").style.display = $("m-mode-schedule").checked ? "block" : "none";
            $("mf-cd").style.display = $("m-mode-cooldown").checked ? "block" : "none";
            $("mf-session").style.display = $("m-mode-session").checked ? "block" : "none";
        })
    });

    document.querySelectorAll("[data-atab]").forEach(btn => {
        btn.addEventListener("click", () => {
            const targetName = btn.getAttribute("data-atab");
            document.querySelectorAll("[data-atab]").forEach(b => b.classList.remove("act"));
            btn.classList.add("act");
            currentATab = targetName;
            ["overview", "daily", "topsites", "trend", "goals"].forEach(name => {
                const tab = $("atab-" + name);
                if (tab) {
                    if (name === currentATab) {
                        tab.style.display = "";
                        tab.classList.remove("ff-tab-anim");
                        void tab.offsetWidth;
                        tab.classList.add("ff-tab-anim");
                    } else {
                        tab.style.display = "none";
                        tab.classList.remove("ff-tab-anim");
                    }
                }
            });
            loadAnalytics();
        });
    }), document.querySelectorAll("[data-range]").forEach(e => {
        e.addEventListener("click", () => {
            document.querySelectorAll("[data-range]").forEach(b => b.classList.remove("act"));
            e.classList.add("act");
            var v = e.getAttribute("data-range");
            var panel = $("ov-custom-panel");
            if (v === "custom") {
                if (panel) panel.style.display = "flex";
                if ($("ov-from") && !$("ov-from").value) {
                    var f = new Date(); f.setDate(f.getDate() - 30);
                    var t2 = new Date();
                    $("ov-from").value = f.toISOString().slice(0, 10);
                    $("ov-to").value = t2.toISOString().slice(0, 10);
                }
                return;
            }
            if (panel) panel.style.display = "none";
            analyticsRange = parseInt(v) || 7;
            overviewCustomFrom = null; overviewCustomTo = null;
            $("ov-range-lbl") && ($("ov-range-lbl").textContent = t_("lastXDays", [analyticsRange]));
            renderOverview();
        })
    }), document.querySelectorAll("[data-siterange]").forEach(e => {
        e.addEventListener("click", () => {
            document.querySelectorAll("[data-siterange]").forEach(e => e.classList.remove("act")), e.classList.add("act"), siteRange = e.getAttribute("data-siterange"), renderTopSites()
        })
    }), document.querySelectorAll("[data-trendrange]").forEach(e => {
        e.addEventListener("click", () => {
            document.querySelectorAll("[data-trendrange]").forEach(b => b.classList.remove("act"));
            e.classList.add("act");
            var v = e.getAttribute("data-trendrange");
            var panel = $("trend-custom-panel");
            if (v === "custom") {
                if (panel) panel.style.display = "flex";
                if ($("trend-from") && !$("trend-from").value) {
                    var f = new Date(); f.setDate(f.getDate() - 30);
                    var t2 = new Date();
                    $("trend-from").value = f.toISOString().slice(0, 10);
                    $("trend-to").value = t2.toISOString().slice(0, 10);
                }
                return;
            }
            if (panel) panel.style.display = "none";
            trendRange = parseInt(v) || 7;
            trendCustomFrom = null; trendCustomTo = null;
            renderTrend();
        })
    });

    const btnTrendLine = document.getElementById("btn-trend-view-line");
    const btnTrendBar = document.getElementById("btn-trend-view-bar");
    if (btnTrendLine && btnTrendBar) {
        if (activeTrendView === "line") {
            btnTrendLine.classList.add("act");
            btnTrendBar.classList.remove("act");
        } else {
            btnTrendBar.classList.add("act");
            btnTrendLine.classList.remove("act");
        }
        btnTrendLine.addEventListener("click", () => {
            if (activeTrendView === "line") return;
            activeTrendView = "line";
            btnTrendLine.classList.add("act");
            btnTrendBar.classList.remove("act");
            renderTrend();
        });
        btnTrendBar.addEventListener("click", () => {
            if (activeTrendView === "bar") return;
            activeTrendView = "bar";
            btnTrendBar.classList.add("act");
            btnTrendLine.classList.remove("act");
            renderTrend();
        });
    }
// FF v4.2: Daily Breakdown range selector
document.querySelectorAll("[data-dailyrange]").forEach(e => {
    e.addEventListener("click", () => {
        document.querySelectorAll("[data-dailyrange]").forEach(b => b.classList.remove("act"));
        e.classList.add("act");
        const v = e.getAttribute("data-dailyrange");
        const panel = $("db-custom-panel");
        if (v === "custom") {
            if (panel) panel.style.display = "flex";
            // Pre-fill with last 30 days if empty
            if ($("db-from") && !$("db-from").value) {
                const f = new Date(); f.setDate(f.getDate() - 30);
                const t2 = new Date();
                $("db-from").value = f.toISOString().slice(0, 10);
                $("db-to").value = t2.toISOString().slice(0, 10);
            }
            return; // wait for Apply
        }
        if (panel) panel.style.display = "none";
        dailyRange = parseInt(v) || 7;
        renderDailyBreakdown();
    });
});
const dbApplyBtn = $("db-apply");
if (dbApplyBtn) {
    dbApplyBtn.addEventListener("click", () => {
        const f = $("db-from")?.value, tt = $("db-to")?.value;
        if (!f || !tt) { toast && toast(t_("pickBothDates"), "err"); return; }
        dailyRange = "custom"; dailyCustomFrom = f; dailyCustomTo = tt;
        renderDailyBreakdown();
    });
}
// FF v4.4: Custom range Apply for Overview + Comparison
const ovApplyBtn = $("ov-apply");
if (ovApplyBtn) {
    ovApplyBtn.addEventListener("click", () => {
        const f = $("ov-from")?.value, tt = $("ov-to")?.value;
        if (!f || !tt) { toast && toast(t_("pickBothDates"), "err"); return; }
        if (new Date(tt) < new Date(f)) { toast && toast(t_("endDateBeforeStart"), "err"); return; }
        overviewCustomFrom = f; overviewCustomTo = tt;
        $("ov-range-lbl") && ($("ov-range-lbl").textContent = f + " → " + tt);
        renderOverview();
    });
}
const trendApplyBtn = $("trend-apply");
if (trendApplyBtn) {
    trendApplyBtn.addEventListener("click", () => {
        const f = $("trend-from")?.value, tt = $("trend-to")?.value;
        if (!f || !tt) { toast && toast(t_("pickBothDates"), "err"); return; }
        if (new Date(tt) < new Date(f)) { toast && toast(t_("endDateBeforeStart"), "err"); return; }
        trendCustomFrom = f; trendCustomTo = tt;
        renderTrend();
    });
}
let tooltipEl = null;
let mouseX = 0, mouseY = 0;

document.addEventListener("mousemove", (e) => {
    mouseX = e.clientX;
    mouseY = e.clientY;
    if (tooltipEl && tooltipEl.style.display === "block") {
        tooltipEl.style.left = (mouseX + 15) + "px";
        tooltipEl.style.top = (mouseY - 15) + "px";
        const _ttR = tooltipEl.getBoundingClientRect();
        if (_ttR.right > window.innerWidth - 8) tooltipEl.style.left = (mouseX - _ttR.width - 15) + "px";
        if (_ttR.bottom > window.innerHeight - 8) tooltipEl.style.top = (mouseY - _ttR.height) + "px";
    }
});

function hideTooltip() {
    if (tooltipEl) {
        tooltipEl.style.display = "none";
        tooltipEl.style.opacity = "0";
    }
}

function showTooltip(e, t, a) {
    if (!tooltipEl) {
        tooltipEl = document.createElement("div");
        tooltipEl.className = "chart-tooltip";
        document.body.appendChild(tooltipEl);
    }
    setSafeHTML(tooltipEl, a);
    tooltipEl.style.display = "block";
    tooltipEl.style.opacity = "1";
    tooltipEl.style.left = (mouseX + 15) + "px";
    tooltipEl.style.top = (mouseY - 15) + "px";
    const _ttR = tooltipEl.getBoundingClientRect();
    if (_ttR.right > window.innerWidth - 8) tooltipEl.style.left = (mouseX - _ttR.width - 15) + "px";
    if (_ttR.bottom > window.innerHeight - 8) tooltipEl.style.top = (mouseY - _ttR.height) + "px";
}

function attachChartWheelScroll(scrollEl) {
    if (!scrollEl || scrollEl._wheelAttached) return;
    scrollEl._wheelAttached = true;
    scrollEl.addEventListener("wheel", (e) => {
        if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;

        const delta = e.deltaY;
        if (!delta) return;

        const maxScroll = scrollEl.scrollWidth - scrollEl.clientWidth;
        if (maxScroll <= 0) return;

        const cur = scrollEl.scrollLeft;
        const canScrollRight = delta > 0 && cur < maxScroll - 1;
        const canScrollLeft = delta < 0 && cur > 1;

        if (canScrollRight || canScrollLeft) {
            e.preventDefault();
            scrollEl.scrollLeft += delta;
        }
    }, { passive: false });
}

function renderYAxisLabels(yAxisId, maxVal, topPad, bottomPad, plotH, textColor, steps) {
    const yAxisEl = document.getElementById(yAxisId);
    
    if (yAxisEl) {
        yAxisEl.textContent = "";
        yAxisEl.style.display = 'flex';
        /* 与 CSS 的 .y-axis 保持一致：占位列（不再绝对定位盖在 canvas 上）。
           标签仍是相对这个 50px 列做绝对定位，top 用 canvas 的绘图坐标系。 */
        yAxisEl.style.position = 'relative';
        yAxisEl.style.left = 'auto';
        yAxisEl.style.top = 'auto';
        yAxisEl.style.bottom = 'auto';
        yAxisEl.style.flex = '0 0 50px';
        yAxisEl.style.width = '50px';
        yAxisEl.style.zIndex = '10';
    }

    /* 曲线被压扁时（天/年一屏版式）少画几条，否则 11px 的标签会粘在一起 */
    const n = steps || 4;
    for (let s = 0; s <= n; s++) {
        const val = (maxVal / n) * s;
        const yPos = (topPad + plotH) - (s / n) * plotH;
        const labelText = maxVal > 90 ? (val / 60).toFixed(1) + "h" : Math.round(val) + "m";
        
        if (yAxisEl) {
            const lbl = document.createElement("div");
            lbl.textContent = labelText;
            lbl.style.cssText = `
                position: absolute;
                right: 8px;
                top: ${Math.round(yPos - 6)}px;
                color: ${textColor};
                font-family: 'Manrope', system-ui, sans-serif;
                font-size: 11px;
                font-weight: 700;
                line-height: 1;
            `;
            yAxisEl.appendChild(lbl);
        }
    }
}

function drawBarChart(canvasId, yAxisId, scrollId, labels, dayKeys, dayStats, selectedCats, daySiteLogs) {
    const scrollEl = document.getElementById(scrollId);
    if (scrollEl) {
        /* y-axis 现在是占位列（见 renderYAxisLabels），滚动区不再给它留左边距 */
        scrollEl.style.paddingLeft = '0px';
        scrollEl.style.paddingRight = '0px';
        attachChartWheelScroll(scrollEl);
    }

    const canvasEl = document.getElementById(canvasId);
    if (!canvasEl || !scrollEl) return;

    const containerWidth = scrollEl.clientWidth || 800;
    const chartWidth = Math.max(containerWidth, 80 * labels.length);
    
    let wrapper = canvasEl.parentElement;
    if (wrapper.id !== canvasId + '-wrapper') {
        wrapper = document.createElement('div');
        wrapper.id = canvasId + '-wrapper';
        canvasEl.parentNode.insertBefore(wrapper, canvasEl);
        wrapper.appendChild(canvasEl);
    }
    wrapper.style.width = chartWidth + "px";
    wrapper.style.height = "450px";
    wrapper.style.position = "relative";

    const dpr = window.devicePixelRatio || 1;
    canvasEl.width = chartWidth * dpr;
    canvasEl.height = 450 * dpr;
    canvasEl.style.width = chartWidth + "px";
    canvasEl.style.height = "450px";

    const ctx = canvasEl.getContext("2d");
    ctx.scale(dpr, dpr);

    const isLight = document.documentElement.classList.contains("light");
    const textColor = isLight ? "#0f172a" : "#ffffff";
    const textMuted = isLight ? "rgba(15, 23, 42, 0.6)" : "rgba(255, 255, 255, 0.6)";
    const gridColor = isLight ? "rgba(15, 23, 42, 0.04)" : "rgba(255, 255, 255, 0.04)";

    const activeCats = selectedCats.length ? selectedCats : ["uncategorized"];
    let maxVal = 0;
    dayKeys.forEach(dayKey => {
        let dayTotal = 0;
        activeCats.forEach(cat => {
            dayTotal += Math.max(0, Math.round((dayStats[dayKey] && dayStats[dayKey][cat] || 0) / 60));
        });
        if (dayTotal > maxVal) maxVal = dayTotal;
    });
    maxVal = Math.max(60, maxVal);

    let totalDailyMins = 0;
    dayKeys.forEach(dayKey => {
        activeCats.forEach(cat => {
            totalDailyMins += Math.max(0, Math.round((dayStats[dayKey] && dayStats[dayKey][cat] || 0) / 60));
        });
    });
    const avgMins = dayKeys.length > 0 ? (totalDailyMins / dayKeys.length) : 0;
    const avgLabel = avgMins >= 60 ? (avgMins / 60).toFixed(1) + "h" : Math.round(avgMins) + "m";

    const topPad = 30;
    const bottomPad = 50;
    const plotH = 450 - topPad - bottomPad;
    const colW = chartWidth / labels.length;

    renderYAxisLabels(yAxisId, maxVal, topPad, bottomPad, plotH, textColor);

    function render(hoveredColIdx = -1, hoveredCat = null) {
        ctx.clearRect(0, 0, chartWidth, 450);

        // 1. Grid lines
        ctx.save();
        ctx.strokeStyle = gridColor;
        ctx.lineWidth = 1;
        ctx.setLineDash([5, 5]);
        for (let s = 0; s <= 4; s++) {
            const yPos = topPad + plotH - (s / 4) * plotH;
            ctx.beginPath();
            ctx.moveTo(0, yPos);
            ctx.lineTo(chartWidth, yPos);
            ctx.stroke();
        }
        ctx.restore();

        // 2. Average line
        const showAvg = $("tog-trend-avg") && $("tog-trend-avg").checked;
        if (showAvg && avgMins > 0) {
            const avgY = topPad + plotH - Math.min(1, avgMins / maxVal) * plotH;
            ctx.save();
            ctx.strokeStyle = isLight ? 'rgba(15, 23, 42, 0.35)' : 'rgba(255, 255, 255, 0.35)';
            ctx.lineWidth = 1.5;
            ctx.setLineDash([4, 4]);
            ctx.beginPath();
            ctx.moveTo(0, avgY);
            ctx.lineTo(chartWidth, avgY);
            ctx.stroke();

            ctx.fillStyle = isLight ? '#0f172a' : '#ffffff';
            ctx.font = 'bold 11px "Manrope", sans-serif';
            ctx.textBaseline = 'bottom';
            ctx.textAlign = 'right';
            ctx.fillText(t_("chartAvgLabel", [avgLabel]), chartWidth - 8, avgY - 4);
            ctx.restore();
        }

        // 3. Bars & X-axis Labels
        const barW = Math.min(32, colW * 0.7);
        dayKeys.forEach((dayKey, i) => {
            const xCenter = (i + 0.5) * colW;
            const barX = xCenter - barW / 2;
            let curY = topPad + plotH;

            if (i === hoveredColIdx) {
                ctx.save();
                ctx.fillStyle = isLight ? 'rgba(15, 23, 42, 0.03)' : 'rgba(255, 255, 255, 0.03)';
                ctx.fillRect(i * colW, topPad, colW, plotH);
                ctx.restore();
            }

            activeCats.forEach(cat => {
                const mins = Math.max(0, Math.round((dayStats[dayKey] && dayStats[dayKey][cat] || 0) / 60));
                if (mins <= 0) return;
                const h = (mins / maxVal) * plotH;
                const topY = curY - h;

                ctx.save();
                ctx.fillStyle = catColor(cat);
                if (hoveredColIdx === i && hoveredCat && hoveredCat !== cat) {
                    ctx.globalAlpha = 0.5;
                }
                ctx.fillRect(barX, topY, barW, h);
                ctx.restore();

                curY = topY;
            });

            // X-axis label
            ctx.save();
            ctx.fillStyle = (i === hoveredColIdx) ? textColor : textMuted;
            ctx.font = (i === hoveredColIdx) ? "bold 12px 'Manrope', system-ui, sans-serif" : "600 12px 'Manrope', system-ui, sans-serif";
            ctx.textAlign = "center";
            ctx.textBaseline = "top";
            ctx.fillText(labels[i] || "", xCenter, topPad + plotH + 12);
            ctx.restore();
        });
    }

    render();

    canvasEl.onmousemove = (ev) => {
        const rect = canvasEl.getBoundingClientRect();
        const mouseX = ev.clientX - rect.left;
        const mouseY = ev.clientY - rect.top;
        const colIdx = Math.floor(mouseX / colW);

        if (colIdx >= 0 && colIdx < dayKeys.length && mouseY >= topPad && mouseY <= topPad + plotH) {
            const dayKey = dayKeys[colIdx];
            let curY = topPad + plotH;
            let matchedCat = null;
            let matchedVal = 0;

            activeCats.forEach(cat => {
                const mins = Math.max(0, Math.round((dayStats[dayKey] && dayStats[dayKey][cat] || 0) / 60));
                if (mins <= 0) return;
                const h = (mins / maxVal) * plotH;
                const topY = curY - h;
                if (mouseY >= topY && mouseY <= curY) {
                    matchedCat = cat;
                    matchedVal = mins;
                }
                curY = topY;
            });

            if (!matchedCat && activeCats.length > 0) {
                matchedCat = activeCats.find(cat => (dayStats[dayKey]?.[cat] || 0) > 0) || activeCats[0];
                matchedVal = Math.max(0, Math.round((dayStats[dayKey]?.[matchedCat] || 0) / 60));
            }

            render(colIdx, matchedCat);

            if (matchedCat) {
                let sites = daySiteLogs[dayKey] || {};
                let items = [];
                Object.entries(sites).forEach(([domain, secs]) => {
                    if (getEffectiveCat(domain).cat === matchedCat && secs > 0) {
                        items.push({ domain, mins: Math.round(secs / 60) });
                    }
                });
                items.sort((a, b) => b.mins - a.mins);
                let top5 = items.slice(0, 5);
                let cColor = catColor(matchedCat);
                let labelStr = CAT_META[matchedCat]?.label || catLabel(matchedCat, false);
                let html = `<div style="font-weight:800;margin-bottom:6px;border-bottom:1px solid var(--bd2);padding-bottom:6px;color:${cColor}">${labelStr} · ${fmt(60 * matchedVal)}</div>`;
                if (top5.length === 0) {
                    html += '<div style="font-size:12px;color:var(--tx2)">' + t_("noSpecificSites") + '</div>';
                } else {
                    top5.forEach(e => {
                        html += `<div style="display:flex;justify-content:space-between;gap:16px;font-size:12px;margin-bottom:4px"><span>${e.domain}</span><span class="num" style="color:var(--tx2);font-weight:700">${fmt(60 * e.mins)}</span></div>`;
                    });
                }
                showTooltip(ev.clientX, ev.clientY, html);
            } else {
                hideTooltip();
            }
        } else {
            render(-1, null);
            hideTooltip();
        }
    };

    canvasEl.onmouseleave = () => {
        render(-1, null);
        hideTooltip();
    };

    setTimeout(() => {
        scrollEl.scrollLeft = scrollEl.scrollWidth;
    }, 50);
}

function drawTrendChart(canvasId, yAxisId, scrollId, labels, prod, learn, comm, dist, unc, opts) {
    const H = (opts && opts.height) || 450;
    const MIN_COL = (opts && opts.minColW) || 80;
    const scrollEl = document.getElementById(scrollId);
    if (scrollEl) {
        /* y-axis 现在是占位列（见 renderYAxisLabels），滚动区不再给它留左边距 */
        scrollEl.style.paddingLeft = '0px';
        scrollEl.style.paddingRight = '0px';
        attachChartWheelScroll(scrollEl);
    }

    const canvasEl = document.getElementById(canvasId);
    if (!canvasEl || !scrollEl) return;

    const containerWidth = scrollEl.clientWidth || 800;
    const chartWidth = Math.max(containerWidth, MIN_COL * labels.length);
    
    let wrapper = canvasEl.parentElement;
    if (wrapper.id !== canvasId + '-wrapper') {
        wrapper = document.createElement('div');
        wrapper.id = canvasId + '-wrapper';
        canvasEl.parentNode.insertBefore(wrapper, canvasEl);
        wrapper.appendChild(canvasEl);
    }
    wrapper.style.width = chartWidth + "px";
    wrapper.style.height = H + "px";
    wrapper.style.position = "relative";

    const dpr = window.devicePixelRatio || 1;
    canvasEl.width = chartWidth * dpr;
    canvasEl.height = H * dpr;
    canvasEl.style.width = chartWidth + "px";
    canvasEl.style.height = H + "px";

    const ctx = canvasEl.getContext("2d");
    ctx.scale(dpr, dpr);

    const isLight = document.documentElement.classList.contains("light");
    const textColor = isLight ? "#0f172a" : "#ffffff";
    const textMuted = isLight ? "rgba(15, 23, 42, 0.6)" : "rgba(255, 255, 255, 0.6)";
    const gridColor = isLight ? "rgba(15, 23, 42, 0.04)" : "rgba(255, 255, 255, 0.04)";

    const categories = [
        { key: 'productivity', label: catLabel('productivity', !1), data: prod, color: catColor('productivity'), dash: [] },
        { key: 'learning', label: catLabel('learning', !1), data: learn, color: catColor('learning'), dash: [] },
        { key: 'communication', label: catLabel('communication', !1), data: comm, color: catColor('communication'), dash: [2, 2] },
        { key: 'distraction', label: catLabel('distraction', !1), data: dist, color: catColor('distraction'), dash: [6, 4] },
        { key: 'uncategorized', label: catLabel('uncategorized', !1), data: unc, color: catColor('uncategorized'), dash: [4, 4] }
    ].filter(c => c.data && c.data.length);

    let maxVal = 0;
    categories.forEach(c => {
        c.data.forEach(v => { if (v > maxVal) maxVal = v; });
    });
    maxVal = Math.max(60, maxVal);

    const topPad = 30;
    const bottomPad = 50;
    const plotH = H - topPad - bottomPad;
    const colW = chartWidth / labels.length;
    /* Y 轴条数跟着绘图区高度走（网格线也用同一个值，否则线跟标签对不上） */
    const ySteps = plotH >= 120 ? 4 : (plotH >= 80 ? 3 : 2);

    renderYAxisLabels(yAxisId, maxVal, topPad, bottomPad, plotH, textColor, ySteps);

    function getPoints(data) {
        return data.map((v, i) => {
            const x = (i + 0.5) * colW;
            const y = topPad + plotH - Math.max(0, Math.min(1, v / maxVal)) * plotH;
            return { x, y, val: v };
        });
    }

    function render(hoveredIdx = -1) {
        ctx.clearRect(0, 0, chartWidth, H);

        // 1. Grid lines
        ctx.save();
        ctx.strokeStyle = gridColor;
        ctx.lineWidth = 1;
        ctx.setLineDash([5, 5]);
        for (let s = 0; s <= ySteps; s++) {
            const yPos = topPad + plotH - (s / ySteps) * plotH;
            ctx.beginPath();
            ctx.moveTo(0, yPos);
            ctx.lineTo(chartWidth, yPos);
            ctx.stroke();
        }
        ctx.restore();

        // 1b. Average line if enabled（新结构用 az-<view>-tog-avg，兼容旧的 #tog-trend-avg）
        const _avgTog = document.getElementById("az-" + azView + "-tog-avg") || $("tog-trend-avg");
        const showAvg = !!(opts && opts.noAvgLine) ? false : !!(_avgTog && _avgTog.checked);
        if (showAvg) {
            let totalMins = 0;
            categories.forEach(cat => {
                cat.data.forEach(v => totalMins += v);
            });
            const avgMins = Math.round(totalMins / Math.max(1, labels.length));
            if (avgMins > 0) {
                const avgY = topPad + plotH - Math.min(1, avgMins / maxVal) * plotH;
                const avgLabel = avgMins >= 60 ? (avgMins / 60).toFixed(1) + "h" : avgMins + "m";
                ctx.save();
                ctx.strokeStyle = isLight ? 'rgba(15, 23, 42, 0.35)' : 'rgba(255, 255, 255, 0.35)';
                ctx.lineWidth = 1.5;
                ctx.setLineDash([4, 4]);
                ctx.beginPath();
                ctx.moveTo(0, avgY);
                ctx.lineTo(chartWidth, avgY);
                ctx.stroke();

                ctx.fillStyle = isLight ? '#0f172a' : '#ffffff';
                ctx.font = 'bold 11px "Manrope", sans-serif';
                ctx.textBaseline = 'bottom';
                ctx.textAlign = 'right';
                ctx.fillText(t_("chartAvgLabel", [avgLabel]), chartWidth - 8, avgY - 4);
                ctx.restore();
            }
        }

        // 2. Vertical guide line if hovered
        if (hoveredIdx >= 0 && hoveredIdx < labels.length) {
            const guideX = (hoveredIdx + 0.5) * colW;
            ctx.save();
            ctx.strokeStyle = isLight ? 'rgba(15, 23, 42, 0.2)' : 'rgba(255, 255, 255, 0.2)';
            ctx.lineWidth = 1.5;
            ctx.setLineDash([3, 3]);
            ctx.beginPath();
            ctx.moveTo(guideX, topPad);
            ctx.lineTo(guideX, topPad + plotH);
            ctx.stroke();
            ctx.restore();
        }

        // 3. Category Lines & Fills (Edge-to-Edge)
        categories.forEach(cat => {
            const pts = getPoints(cat.data);
            if (pts.length < 1) return;

            const firstPt = pts[0];
            const lastPt = pts[pts.length - 1];
            const startCpX = firstPt.x / 2;
            const endCpX = (lastPt.x + chartWidth) / 2;

            // Area fill gradient
            const grad = ctx.createLinearGradient(0, topPad, 0, topPad + plotH);
            const fadeColor = (typeof hexToRgba === "function") ? hexToRgba(cat.color, 0.15) : 'rgba(59,155,255, 0.15)';
            grad.addColorStop(0, fadeColor);
            grad.addColorStop(1, 'rgba(0, 0, 0, 0)');

            ctx.save();
            ctx.fillStyle = grad;
            ctx.beginPath();
            ctx.moveTo(0, topPad + plotH);
            ctx.lineTo(0, firstPt.y);
            ctx.bezierCurveTo(startCpX, firstPt.y, startCpX, firstPt.y, firstPt.x, firstPt.y);
            for (let i = 1; i < pts.length; i++) {
                const prev = pts[i - 1];
                const curr = pts[i];
                const cpX = (prev.x + curr.x) / 2;
                ctx.bezierCurveTo(cpX, prev.y, cpX, curr.y, curr.x, curr.y);
            }
            ctx.bezierCurveTo(endCpX, lastPt.y, endCpX, lastPt.y, chartWidth, lastPt.y);
            ctx.lineTo(chartWidth, topPad + plotH);
            ctx.closePath();
            ctx.fill();
            ctx.restore();

            // Line stroke
            ctx.save();
            ctx.strokeStyle = cat.color;
            ctx.lineWidth = 3;
            ctx.setLineDash(cat.dash || []);
            ctx.beginPath();
            ctx.moveTo(0, firstPt.y);
            ctx.bezierCurveTo(startCpX, firstPt.y, startCpX, firstPt.y, firstPt.x, firstPt.y);
            for (let i = 1; i < pts.length; i++) {
                const prev = pts[i - 1];
                const curr = pts[i];
                const cpX = (prev.x + curr.x) / 2;
                ctx.bezierCurveTo(cpX, prev.y, cpX, curr.y, curr.x, curr.y);
            }
            ctx.bezierCurveTo(endCpX, lastPt.y, endCpX, lastPt.y, chartWidth, lastPt.y);
            ctx.stroke();
            ctx.restore();

            // Highlight dot at hovered day index
            if (hoveredIdx >= 0 && hoveredIdx < pts.length && pts[hoveredIdx].val > 0) {
                const pt = pts[hoveredIdx];
                ctx.save();
                ctx.fillStyle = cat.color;
                ctx.strokeStyle = isLight ? '#ffffff' : '#000000';
                ctx.lineWidth = 2;
                ctx.beginPath();
                ctx.arc(pt.x, pt.y, 5, 0, Math.PI * 2);
                ctx.fill();
                ctx.stroke();
                ctx.restore();
            }
        });

        // 4. X-axis Labels —— 按实际宽度抽稀，避免相邻标签挤在一起（月视图 30 个点尤其明显）
        let lastLblRight = -Infinity;
        let lastLblText = null;
        labels.forEach((lbl0, i) => {
            const isHover = (i === hoveredIdx);
            const lbl = (isHover && opts && opts.tooltipLabels && opts.tooltipLabels[i]) ? opts.tooltipLabels[i] : lbl0;
            if (!lbl) return;
            const txt = String(lbl);
            // 年视图横轴是「月号」，同一个月里每天都是同一个数字：只画每个月的第一个，别 10 10 10 刷一排
            if (!isHover && txt === lastLblText) return;
            const xCenter = (i + 0.5) * colW;
            ctx.save();
            ctx.font = isHover ? "bold 12px 'Manrope', system-ui, sans-serif" : "600 12px 'Manrope', system-ui, sans-serif";
            const w = ctx.measureText(txt).width;
            // 悬停的那一格永远画；其余要求跟前一个标签至少留 6px 空隙
            if (!isHover && (xCenter - w / 2) < (lastLblRight + 6)) {
                ctx.restore();
                return;
            }
            ctx.fillStyle = isHover ? textColor : textMuted;
            ctx.textAlign = "center";
            ctx.textBaseline = "top";
            ctx.fillText(txt, xCenter, topPad + plotH + 12);
            ctx.restore();
            lastLblRight = xCenter + w / 2;
            lastLblText = txt;
        });
    }

    render();

    canvasEl.onmousemove = (ev) => {
        const rect = canvasEl.getBoundingClientRect();
        const mouseX = ev.clientX - rect.left;
        const mouseY = ev.clientY - rect.top;
        const colIdx = Math.floor(mouseX / colW);

        if (colIdx >= 0 && colIdx < labels.length && mouseY >= topPad && mouseY <= topPad + plotH + 30) {
            render(colIdx);

            let html = `<div style="font-weight:800;margin-bottom:6px;border-bottom:1px solid var(--bd2);padding-bottom:6px">${((opts && opts.tooltipLabels) || labels)[colIdx]}</div>`;
            let hasData = false;
            categories.forEach(cat => {
                const val = cat.data[colIdx] || 0;
                if (val > 0) {
                    html += `<div style="display:flex;justify-content:space-between;align-items:center;gap:24px;margin-bottom:4px">
                        <div style="display:flex;align-items:center;gap:6px">
                            <span style="color:${cat.color}">●</span> ${cat.label}:
                        </div> 
                        <span class="num" style="color:var(--tx);font-weight:700">${fmt(60 * val)}</span>
                    </div>`;
                    hasData = true;
                }
            });

            if (hasData) {
                showTooltip(ev.clientX, ev.clientY, html);
            } else {
                hideTooltip();
            }
        } else {
            render(-1);
            hideTooltip();
        }
    };

    canvasEl.onmouseleave = () => {
        render(-1);
        hideTooltip();
    };

    setTimeout(() => {
        /* 有明确落点时（目前只有年视图传 scrollToIdx）滚到那一列；
           同一个落点重复重绘（切图例开关、窗口 resize）时不抢用户的横向滚动位置。 */
        if (Number.isFinite(opts && opts.scrollToIdx)) {
            const tag = scrollId + "|" + opts.scrollToIdx + "|" + labels.length;
            if (scrollEl.dataset.azScrollTag !== tag) {
                scrollEl.dataset.azScrollTag = tag;
                scrollEl.scrollLeft = Math.max(0, (opts.scrollToIdx + 1) * colW - scrollEl.clientWidth * 0.7);
            }
        } else {
            scrollEl.dataset.azScrollTag = "";
            scrollEl.scrollLeft = scrollEl.scrollWidth;
        }
    }, 50);
}
async function renderOverview() {
    var {
        days: e,
        labels: t
    } = getDays(overviewCustomFrom && overviewCustomTo ? { from: overviewCustomFrom, to: overviewCustomTo } : analyticsRange), a = await msg("STATS_GET_RANGE", {
        days: e
    }), n = a?.data || {};
    recalculateRangeStats(n);
    var i = {
        sites: {}
    }, s = {};
    e.forEach(e => {
        var t = n[e] || {};
        s[e] = t.sites || {}, Object.keys(t).forEach(e => {
            "sites" === e ? Object.entries(t.sites || {}).forEach(([e, t]) => i.sites[e] = (i.sites[e] || 0) + t) : "number" == typeof t[e] && (i[e] = (i[e] || 0) + t[e])
        })
    }), $("an-total") && ($("an-total").textContent = fmt(allCats().reduce((e, t) => e + (i[t] || 0), 0))), $("an-prod") && ($("an-prod").textContent = fmt(i.productivity || 0), $("an-prod").nextElementSibling && ($("an-prod").nextElementSibling.textContent = catLabel("productivity", !1))), $("an-dist") && ($("an-dist").textContent = fmt(i.distraction || 0), $("an-dist").nextElementSibling && ($("an-dist").nextElementSibling.textContent = catLabel("distraction", !1)));
    var c = await msg("STATS_GET_STREAK"),
        d = c && c.streak || {};
    $("an-bs") && ($("an-bs").textContent = (d.bestStreak || 0) + "d");
    // 1. Calculate overall category totals
    const prodSecs = i.productivity || 0;
    const learnSecs = i.learning || 0;
    const commSecs = i.communication || 0;
    const distractSecs = i.distraction || 0;
    const uncSecs = i.uncategorized || 0;
    const totalSecs = prodSecs + learnSecs + commSecs + distractSecs + uncSecs;

    // Update Figma Trend Badges for Overview Hero Cards
    if (totalSecs > 0) {
        const prodPct = Math.round((prodSecs / totalSecs) * 100);
        const distPct = Math.round((distractSecs / totalSecs) * 100);

        if ($("trend-total")) {
            $("trend-total").innerHTML = `<span class="trend-icon">↑</span><span class="trend-text">${totalSecs > 3600 ? t_("active") : t_("tabToday")}</span>`;
        }
        if ($("trend-prod")) {
            $("trend-prod").innerHTML = `<span class="trend-icon">↑</span><span class="trend-text">+${prodPct}%</span>`;
            $("trend-prod").className = `figma-trend-badge ${prodPct >= 40 ? "positive" : ""}`;
        }
        if ($("trend-dist")) {
            $("trend-dist").innerHTML = `<span class="trend-icon">${distPct > 25 ? "↑" : "↓"}</span><span class="trend-text">${distPct}%</span>`;
            $("trend-dist").className = `figma-trend-badge ${distPct > 35 ? "negative" : "neutral"}`;
        }
    } else {
        if ($("trend-total")) $("trend-total").innerHTML = `<span class="trend-icon">—</span><span class="trend-text">0m</span>`;
        if ($("trend-prod")) $("trend-prod").innerHTML = `<span class="trend-icon">—</span><span class="trend-text">0%</span>`;
        if ($("trend-dist")) $("trend-dist").innerHTML = `<span class="trend-icon">—</span><span class="trend-text">0%</span>`;
    }

    if ($("trend-streak")) {
        const streakCount = d.bestStreak || 0;
        $("trend-streak").innerHTML = `<span class="trend-icon">🔥</span><span class="trend-text">${streakCount > 0 ? t_("streakRecordBadge", [streakCount]) : t_("streakNoRecordBadge")}</span>`;
    }

    // Update donut center label
    if ($("ov-donut-total-lbl")) {
        $("ov-donut-total-lbl").textContent = fmt(totalSecs);
    }

    // Draw circular Donut Chart
    const donutCanvas = document.getElementById("ov-donut-chart");
    if (donutCanvas) {
        const dpr = window.devicePixelRatio || 1;
        const size = 180;
        donutCanvas.width = size * dpr;
        donutCanvas.height = size * dpr;
        donutCanvas.style.width = size + "px";
        donutCanvas.style.height = size + "px";

        const ctx = donutCanvas.getContext("2d");
        ctx.scale(dpr, dpr);

        const dataVals = [
            { cat: "productivity", label: catLabel("productivity", false), secs: prodSecs, color: catColor("productivity") },
            { cat: "learning", label: catLabel("learning", false), secs: learnSecs, color: catColor("learning") },
            { cat: "communication", label: catLabel("communication", false), secs: commSecs, color: catColor("communication") },
            { cat: "distraction", label: catLabel("distraction", false), secs: distractSecs, color: catColor("distraction") },
            { cat: "uncategorized", label: catLabel("uncategorized", false), secs: uncSecs, color: catColor("uncategorized") }
        ];

        const cx = size / 2;
        const cy = size / 2;
        const radius = (size / 2) - 16;
        const lineWidth = 18;
        const total = dataVals.reduce((acc, v) => acc + v.secs, 0);

        function drawDonut(hoveredIndex = -1) {
            ctx.clearRect(0, 0, size, size);

            // Empty state track
            if (total <= 0) {
                const isLight = document.documentElement.classList.contains("light");
                ctx.save();
                ctx.strokeStyle = isLight ? "rgba(15, 23, 42, 0.08)" : "rgba(255, 255, 255, 0.08)";
                ctx.lineWidth = lineWidth;
                ctx.beginPath();
                ctx.arc(cx, cy, radius, 0, Math.PI * 2);
                ctx.stroke();
                ctx.restore();
                return;
            }

            let startAngle = -Math.PI / 2;
            dataVals.forEach((item, idx) => {
                if (item.secs <= 0) return;
                const sliceAngle = (item.secs / total) * Math.PI * 2;
                const endAngle = startAngle + sliceAngle;

                ctx.save();
                ctx.strokeStyle = item.color;
                ctx.lineWidth = (hoveredIndex === idx) ? lineWidth + 4 : lineWidth;
                ctx.beginPath();
                ctx.arc(cx, cy, radius, startAngle, endAngle);
                ctx.stroke();
                ctx.restore();

                item._startAngle = startAngle;
                item._endAngle = endAngle;
                startAngle = endAngle;
            });
        }

        drawDonut();

        donutCanvas.onmousemove = (ev) => {
            if (total <= 0) return;
            const rect = donutCanvas.getBoundingClientRect();
            const mouseX = ev.clientX - rect.left;
            const mouseY = ev.clientY - rect.top;
            const dx = mouseX - cx;
            const dy = mouseY - cy;
            const dist = Math.sqrt(dx * dx + dy * dy);

            if (dist >= radius - lineWidth && dist <= radius + lineWidth) {
                let angle = Math.atan2(dy, dx);
                if (angle < -Math.PI / 2) angle += Math.PI * 2;

                const hoveredIdx = dataVals.findIndex(item => item.secs > 0 && angle >= item._startAngle && angle < item._endAngle);
                if (hoveredIdx >= 0) {
                    donutCanvas.style.cursor = 'pointer';
                    drawDonut(hoveredIdx);
                    const item = dataVals[hoveredIdx];
                    if ($("ov-donut-total-lbl")) $("ov-donut-total-lbl").textContent = fmt(item.secs);
                    if ($("ov-donut-sub-lbl")) $("ov-donut-sub-lbl").textContent = item.label;
                    return;
                }
            }

            donutCanvas.style.cursor = 'default';
            drawDonut(-1);
            if ($("ov-donut-total-lbl")) $("ov-donut-total-lbl").textContent = fmt(totalSecs);
            if ($("ov-donut-sub-lbl")) $("ov-donut-sub-lbl").textContent = t_("tracked") || "tracked";
        };

        donutCanvas.onmouseleave = () => {
            donutCanvas.style.cursor = 'default';
            drawDonut(-1);
            if ($("ov-donut-total-lbl")) $("ov-donut-total-lbl").textContent = fmt(totalSecs);
            if ($("ov-donut-sub-lbl")) $("ov-donut-sub-lbl").textContent = t_("tracked") || "tracked";
        };
    }

    // Render custom donut legend
    const legendEl = $("ov-donut-legend");
    if (legendEl) {
        legendEl.innerHTML = "";
        const catsList = [
            { id: "productivity", color: catColor("productivity"), label: catLabel("productivity", false) },
            { id: "learning", color: catColor("learning"), label: catLabel("learning", false) },
            { id: "communication", color: catColor("communication"), label: catLabel("communication", false) },
            { id: "distraction", color: catColor("distraction"), label: catLabel("distraction", false) },
            { id: "uncategorized", color: catColor("uncategorized"), label: catLabel("uncategorized", false) }
        ];
        catsList.forEach(c => {
            let secs = 0;
            if (c.id === "productivity") secs = prodSecs;
            else if (c.id === "learning") secs = learnSecs;
            else if (c.id === "communication") secs = commSecs;
            else if (c.id === "distraction") secs = distractSecs;
            else if (c.id === "uncategorized") secs = uncSecs;

            if (secs > 0 || totalSecs === 0) {
                const pct = totalSecs > 0 ? Math.round((secs / totalSecs) * 100) : 0;
                const row = document.createElement("div");
                row.className = "ov-legend-row";
                setSafeHTML(row, `
                    <div style="display:flex; align-items:center; gap:8px;">
                        <span style="width:10px; height:10px; border-radius:50%; background:${c.color}; flex-shrink:0;"></span>
                        <span style="white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${c.label}</span>
                    </div>
                    <div style="display:flex; align-items:center; gap:12px; flex-shrink:0;">
                        <span style="color:var(--tx); font-size:12px;">${fmt(secs)}</span>
                        <span style="color:var(--tx); min-width:32px; text-align:right;">${pct}%</span>
                    </div>
                `);
                row.addEventListener("mouseenter", () => {
                    const dataIndex = ["productivity", "learning", "communication", "distraction", "uncategorized"].indexOf(c.id);
                    if (_donutChartInstance && dataIndex !== -1) {
                        _donutChartInstance.setActiveElements([{ datasetIndex: 0, index: dataIndex }]);
                        _donutChartInstance.update();
                    }
                    if ($("ov-donut-total-lbl")) $("ov-donut-total-lbl").textContent = fmt(secs);
                    if ($("ov-donut-sub-lbl")) $("ov-donut-sub-lbl").textContent = c.label;
                });
                row.addEventListener("mouseleave", () => {
                    if (_donutChartInstance) {
                        _donutChartInstance.setActiveElements([]);
                        _donutChartInstance.update();
                    }
                    if ($("ov-donut-total-lbl")) $("ov-donut-total-lbl").textContent = fmt(totalSecs);
                    if ($("ov-donut-sub-lbl")) $("ov-donut-sub-lbl").textContent = t_("tracked") || "tracked";
                });
                legendEl.appendChild(row);
            }
        });
    }

    // 2. Focus vs Distraction ratio
    const focusSecs = prodSecs + learnSecs;
    const ratioSumSecs = focusSecs + distractSecs;
    let focusPct = 0;
    let distractPct = 0;
    if (ratioSumSecs > 0) {
        focusPct = Math.round((focusSecs / ratioSumSecs) * 100);
        distractPct = 100 - focusPct;
    }
    if ($("ov-ratio-bar-focus-lbl")) $("ov-ratio-bar-focus-lbl").textContent = t_("ratioFocusLabel", [focusPct]);
    if ($("ov-ratio-bar-dist-lbl")) $("ov-ratio-bar-dist-lbl").textContent = t_("ratioDistractionLabel", [distractPct]);
    if ($("ov-ratio-bar-focus")) $("ov-ratio-bar-focus").style.width = `${focusPct}%`;
    if ($("ov-ratio-bar-dist")) $("ov-ratio-bar-dist").style.width = `${distractPct}%`;

    // 3. Render Top 6 websites list
    const sortedSites = Object.entries(i.sites || {})
        .sort((a, b) => b[1] - a[1])
        .slice(0, 6);

    const listEl = $("ov-topsites-list");
    if (listEl) {
        listEl.innerHTML = "";
        if (sortedSites.length === 0) {
            listEl.innerHTML = `<div class="empty" style="padding:40px 0;"><p>${t_("noSitesTracked")}</p></div>`;
        } else {
            const maxSiteSecs = sortedSites[0][1] || 1;
            sortedSites.forEach(([domain, secs]) => {
                const sitePct = Math.round((secs / maxSiteSecs) * 100);
                const row = document.createElement("div");
                row.style.cssText = "display:flex; flex-direction:column; gap:6px; width:100%;";
                setSafeHTML(row, `
                    <div style="display:flex; justify-content:space-between; align-items:center; font-size:13px; font-weight:700;">
                        <span style="display:flex; align-items:center; gap:8px; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; color:var(--tx)">
                            ${getFav(domain)}
                            <span>${domain}</span>
                        </span>
                        <span style="color:var(--tx3); font-size:12px; flex-shrink:0;">${fmt(secs)}</span>
                    </div>
                    <div style="width:100%; height:6px; border-radius:99px; background:var(--bg4); overflow:hidden;">
                        <div style="height:100%; background:var(--purple); width:${sitePct}%; border-radius:99px; transition:width 0.3s ease;"></div>
                    </div>
                `);
                listEl.appendChild(row);
            });
        }
    }

    // 4. Render consistency heatmap at bottom
    await renderInsights();
}
async function renderDailyBreakdown() {
    // FF v4.2: was loading the entire history (STATS_GET_ALL) and slicing 45 days — laggy.
    // Now request only the days we need via STATS_GET_RANGE.
    var t = $("daily-breakdown-list");
    if (!t) return;
    var rangeKeys = [];
    if (dailyRange === "custom" && dailyCustomFrom && dailyCustomTo) {
        const from = new Date(dailyCustomFrom + "T00:00:00");
        const to = new Date(dailyCustomTo + "T00:00:00");
        if (to >= from) {
            const cap = 366; // hard upper bound
            for (let d = new Date(to), i = 0; d >= from && i < cap; d.setDate(d.getDate() - 1), i++) {
                rangeKeys.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`);
            }
        }
    } else {
        const days = parseInt(dailyRange) || 7;
        for (let i = 0; i < days; i++) {
            const d = new Date(); d.setDate(d.getDate() - i);
            rangeKeys.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`);
        }
    }
    const [rangeRes, settingsRes] = await Promise.all([
        msg("STATS_GET_RANGE", { days: rangeKeys }),
        gSync(["settings"])
    ]);
    var e = rangeRes?.data || {};
    recalculateRangeStats(e);
    if (t) {
        t.textContent = "";
        var a = settingsRes?.settings || {},
            n = rangeKeys.filter(k => e[k]); // newest-first already
        
        if (n.length) {
            const fragment = document.createDocumentFragment();
            const catCache = new Map();

            n.forEach(n => {
                var i = e[n] || {},
                    s = i.productivity || 0,
                    o = i.learning || 0,
                    r = i.communication || 0,
                    l = i.distraction || 0,
                    c = i.uncategorized || 0,
                    d = s + o + r + l + c;
                if (d < 60) return;
                var v = document.createElement("div");
                v.className = "db-card";
                var h = "";
                [{
                    c: "productivity",
                    l: catLabel("productivity", false),
                    col: catColor("productivity"),
                    v: s
                }, {
                    c: "learning",
                    l: catLabel("learning", false),
                    col: catColor("learning"),
                    v: o
                }, {
                    c: "communication",
                    l: catLabel("communication", false),
                    col: catColor("communication"),
                    v: r
                }, {
                    c: "distraction",
                    l: catLabel("distraction", false),
                    col: catColor("distraction"),
                    v: l
                }, {
                    c: "uncategorized",
                    l: catLabel("uncategorized", false),
                    col: catColor("uncategorized"),
                    v: c
                }].forEach(item => {
                    item.v > 0 && d && (h += `<div class="db-bar-segment" style="width:${item.v / d * 100}%; background:${item.col};"></div>`)
                });
                var f = "";
                let hasTimeline = i.timeline && i.timeline.length > 0;
                if (hasTimeline) {
                    f = `<div class="db-timeline-container" style="width: 100% !important; margin: 0; position: relative;">
                            <canvas class="db-timeline-canvas" data-day="${n}" style="width: 100%; height: 24px; display: block; border-radius: 6px; background: transparent; border: 1px solid var(--bd); box-sizing: border-box;"></canvas>
                          </div>
                          <div class="db-timeline-labels">
                             <span>${new Date(2000, 0, 1, 0).toLocaleTimeString(getLocale(), { hour: "numeric" })}</span><span>${new Date(2000, 0, 1, 6).toLocaleTimeString(getLocale(), { hour: "numeric" })}</span><span>${new Date(2000, 0, 1, 12).toLocaleTimeString(getLocale(), { hour: "numeric" })}</span><span>${new Date(2000, 0, 1, 18).toLocaleTimeString(getLocale(), { hour: "numeric" })}</span><span>${new Date(2000, 0, 1, 23, 59).toLocaleTimeString(getLocale(), { hour: "numeric", minute: "2-digit" })}</span>
                          </div>`;
                }
                var y = '<div class="db-sites-grid">',
                    b = 0;
                Object.entries(i.sites || {}).sort((entry1, entry2) => entry2[1] - entry1[1]).forEach(([dom, secs]) => {
                    if (!(secs < 120)) {
                        b++;
                        if (!catCache.has(dom)) {
                            catCache.set(dom, getEffectiveCat(dom));
                        }
                        const effCat = catCache.get(dom);
                        var pillBorder = catColor(effCat ? effCat.cat : "uncategorized");
                        var safeDom = escHTML(dom);
                        y += `<div class="db-site-pill" style="--border-color:${pillBorder}; align-items:center;">\n        <div class="db-site-left" style="color:var(--tx); font-size:15px; font-weight:800;">${getFav(dom)}<span class="db-site-dom">${safeDom}</span></div>\n        <span class="db-site-time" style="color:var(--tx); font-size:15px; font-weight:800; display:flex; align-items:center;">${fmt(secs)} <button class="scrub-btn" data-day="${n}" data-dom="${safeDom}" data-secs="${secs}" title="Adjust time" style="background:none;border:none;cursor:pointer;opacity:0.6;transition:all 0.2s;margin-left:6px;display:inline-flex;align-items:center;padding:0;"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:middle;display:inline-block;"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg></button><button class="daily-site-rule-btn" data-domain="${safeDom}" title="Add or Edit Rule" style="background:none;border:none;cursor:pointer;opacity:0.6;transition:all 0.2s;margin-left:4px;display:inline-flex;align-items:center;padding:0;"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path></svg></button></span>\n      </div>`;
                    }
                });
                0 === b && (y += '<span style="font-size:13px;color:var(--tx3);font-weight:600;grid-column:1/-1;">' + t_("noMajorActivity") + '</span>');
                y += "</div>";

                var statsGridHtml = `
                  <div class="db-stats-grid">
                    <!-- Total Tracked -->
                    <div class="db-stat-box" style="--glow-color: rgba(92, 156, 252, 0.15); --glow-border: rgba(92, 156, 252, 0.2); --glow-shadow: rgba(92, 156, 252, 0.1);">
                      <div class="db-stat-info">
                        <span class="db-stat-title">${t_("totalTracked") || "Total Tracked"}</span>
                        <span class="db-stat-value num" style="color: var(--tx);">${fmt(d)}</span>
                      </div>
                    </div>
                    <!-- Productivity -->
                    <div class="db-stat-box" style="--glow-color: ${(typeof hexToRgba === "function" ? hexToRgba(catColor("productivity"), 0.15) : "rgba(59,155,255, 0.15)")}; --glow-border: ${(typeof hexToRgba === "function" ? hexToRgba(catColor("productivity"), 0.2) : "rgba(59,155,255, 0.2)")}; --glow-shadow: ${(typeof hexToRgba === "function" ? hexToRgba(catColor("productivity"), 0.1) : "rgba(59,155,255, 0.1)")}; opacity: ${s > 0 ? "1" : "0.35"};">
                      <div class="db-stat-info">
                        <span class="db-stat-title">${catLabel("productivity", false)}</span>
                        <span class="db-stat-value num" style="color: ${catColor("productivity")};">${fmt(s)}</span>
                      </div>
                    </div>
                    <!-- Learning -->
                    <div class="db-stat-box" style="--glow-color: ${(typeof hexToRgba === "function" ? hexToRgba(catColor("learning"), 0.15) : "rgba(168, 85, 247, 0.15)")}; --glow-border: ${(typeof hexToRgba === "function" ? hexToRgba(catColor("learning"), 0.2) : "rgba(168, 85, 247, 0.2)")}; --glow-shadow: ${(typeof hexToRgba === "function" ? hexToRgba(catColor("learning"), 0.1) : "rgba(168, 85, 247, 0.1)")}; opacity: ${o > 0 ? "1" : "0.35"};">
                      <div class="db-stat-info">
                        <span class="db-stat-title">${catLabel("learning", false)}</span>
                        <span class="db-stat-value num" style="color: ${catColor("learning")};">${fmt(o)}</span>
                      </div>
                    </div>
                    <!-- Communication -->
                    <div class="db-stat-box" style="--glow-color: ${(typeof hexToRgba === "function" ? hexToRgba(catColor("communication"), 0.15) : "rgba(92, 156, 252, 0.15)")}; --glow-border: ${(typeof hexToRgba === "function" ? hexToRgba(catColor("communication"), 0.2) : "rgba(92, 156, 252, 0.2)")}; --glow-shadow: ${(typeof hexToRgba === "function" ? hexToRgba(catColor("communication"), 0.1) : "rgba(92, 156, 252, 0.1)")}; opacity: ${r > 0 ? "1" : "0.35"};">
                      <div class="db-stat-info">
                        <span class="db-stat-title">${catLabel("communication", false)}</span>
                        <span class="db-stat-value num" style="color: ${catColor("communication")};">${fmt(r)}</span>
                      </div>
                    </div>
                    <!-- Distraction -->
                    <div class="db-stat-box" style="--glow-color: ${(typeof hexToRgba === "function" ? hexToRgba(catColor("distraction"), 0.15) : "rgba(244, 107, 122, 0.15)")}; --glow-border: ${(typeof hexToRgba === "function" ? hexToRgba(catColor("distraction"), 0.2) : "rgba(244, 107, 122, 0.2)")}; --glow-shadow: ${(typeof hexToRgba === "function" ? hexToRgba(catColor("distraction"), 0.1) : "rgba(244, 107, 122, 0.1)")}; opacity: ${l > 0 ? "1" : "0.35"};">
                      <div class="db-stat-info">
                        <span class="db-stat-title">${catLabel("distraction", false)}</span>
                        <span class="db-stat-value num" style="color: ${catColor("distraction")};">${fmt(l)}</span>
                      </div>
                    </div>
                  </div>
                `;

                const formattedDateStr = (() => {
                    const parts = n.split("-");
                    return new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10)).toLocaleDateString(getLocale(), { weekday: "long", month: "long", day: "numeric" });
                })();

                v.innerHTML = `
                  <div class="db-hero" style="margin-bottom: 24px;">
                    <div class="db-header-row" style="display: flex; justify-content: space-between; align-items: center; width: 100%; margin-bottom: 6px;">
                      <div class="db-card-header-txt">
                        ${formattedDateStr}
                      </div>
                      ${hasTimeline ? `
                        <div class="db-card-header-txt">
                          ${t_("activeTimeline") || "24-Hour Active Timeline"}
                        </div>
                      ` : ''}
                    </div>
                    ${hasTimeline ? `
                      <div class="db-timeline-full-wrap" style="width: 100%; margin-bottom: 20px;">
                        ${f}
                      </div>
                    ` : ''}
                    ${statsGridHtml}
                  </div>
                  <div class="db-bar-container">
                    <div class="db-bar-wrap">${h}</div>
                    <div class="db-bar-legend">
                      <div class="db-bar-legend-item"><span class="db-bar-legend-dot" style="background:${catColor("productivity")}"></span> ${catLabel("productivity", !1)}</div>
                      <div class="db-bar-legend-item"><span class="db-bar-legend-dot" style="background:${catColor("learning")}"></span> ${catLabel("learning", !1)}</div>
                      <div class="db-bar-legend-item"><span class="db-bar-legend-dot" style="background:${catColor("communication")}"></span> ${catLabel("communication", !1)}</div>
                      <div class="db-bar-legend-item"><span class="db-bar-legend-dot" style="background:${catColor("distraction")}"></span> ${catLabel("distraction", !1)}</div>
                      <div class="db-bar-legend-item"><span class="db-bar-legend-dot" style="background:${catColor("uncategorized")}"></span> ${catLabel("uncategorized", !1)}</div>
                    </div>
                  </div>
                  ${y}
                `;
                fragment.appendChild(v);
            });

            t.appendChild(fragment);

            t.querySelectorAll(".db-timeline-canvas").forEach(cv => {
                const dayKey = cv.getAttribute("data-day");
                if (dayKey && e[dayKey] && e[dayKey].timeline) {
                    drawDailyCanvasTimeline(cv, e[dayKey].timeline, dayKey);
                }
            });

            t.querySelectorAll(".scrub-btn").forEach(btn => {
                btn.addEventListener("click", async () => {
                    await promptPinIfEnabled("lockAdjustTime") && openScrubModal(btn.getAttribute("data-day"), btn.getAttribute("data-dom"), parseInt(btn.getAttribute("data-secs")))
                });
            });
            t.querySelectorAll(".daily-site-rule-btn").forEach(btn => {
                btn.addEventListener("click", () => {
                    if (window.openAddOrEditModal) {
                        window.openAddOrEditModal(btn.getAttribute("data-domain"));
                    }
                });
            });
        } else {
            t.innerHTML = '<div class="empty">\n      <svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="opacity:0.3; margin-bottom:16px;"><line x1="18" y1="20" x2="18" y2="10"></line><line x1="12" y1="20" x2="12" y2="4"></line><line x1="6" y1="20" x2="6" y2="14"></line></svg>\n      <p>' + t_("notEnoughDataYet") + '</p>\n    </div>';
        }
    }
}

function drawDailyCanvasTimeline(canvas, timeline, dayKey) {
    if (!canvas || !timeline || !timeline.length) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const width = (canvas.clientWidth || canvas.parentElement?.clientWidth || 800) * dpr;
    const height = 24 * dpr;
    canvas.width = width;
    canvas.height = height;

    ctx.clearRect(0, 0, width, height);

    // Gridlines at 25%, 50%, 75%
    ctx.strokeStyle = "rgba(255, 255, 255, 0.06)";
    ctx.lineWidth = 1 * dpr;
    [0.25, 0.5, 0.75].forEach(pct => {
        ctx.beginPath();
        ctx.moveTo(width * pct, 0);
        ctx.lineTo(width * pct, height);
        ctx.stroke();
    });

    const dateParts = dayKey.split("-");
    const yr = parseInt(dateParts[0], 10);
    const mo = parseInt(dateParts[1], 10) - 1;
    const dy = parseInt(dateParts[2], 10);
    const midnightStart = new Date(yr, mo, dy, 0, 0, 0, 0).getTime();
    const midnightEnd = midnightStart + 864e5;

    timeline.forEach(aItem => {
        let sTime, eTime;
        if (typeof aItem.start === "number" && aItem.start < 86400) {
            sTime = midnightStart + aItem.start * 1000;
            eTime = sTime + (aItem.dur || 0) * 1000;
        } else {
            sTime = aItem.start;
            eTime = aItem.end || aItem.start;
        }
        sTime = Math.max(midnightStart, sTime);
        eTime = Math.min(midnightEnd, eTime);
        if (eTime > sTime) {
            const blockLeft = ((sTime - midnightStart) / 864e5) * width;
            const blockWidth = Math.max(2 * dpr, ((eTime - sTime) / 864e5) * width);
            ctx.fillStyle = catColor(aItem.cat);
            ctx.fillRect(blockLeft, 0, blockWidth, height);
        }
    });
}
async function renderTopSites() {
    var s = {}, _activeDayCount = 0;
    // FF v6.8: fetch pinned sites from chrome.storage.local
    const storageRes = await new Promise(resolve => {
        chrome.storage.local.get(["pinnedSites"], resolve);
    }) || {};
    const pinnedSites = storageRes.pinnedSites || [];

    if ("all" === siteRange) {
        // FF v6.7: use fast allTimeTotals index instead of loading all daily data
        const _att = (await msg("STATS_GET_ALLTIME_TOTALS"))?.allTimeTotals || {};
        Object.entries(_att).forEach(([dom, secs]) => { s[dom] = secs; });
        _activeDayCount = (await msg("STATS_GET_TOTAL_DAYS"))?.totalDays || 1;
    } else {
        var _rangeDays = [];
        for (var n = parseInt(siteRange) - 1; n >= 0; n--) {
            var i = new Date; i.setDate(i.getDate() - n);
            _rangeDays.push(i.toISOString().split("T")[0]);
        }
        const _rangeData = (await msg("STATS_GET_RANGE", { days: _rangeDays }))?.data || {};
        // Bug #10 fix: compute _activeDayCount in the same loop instead of a separate O(n*m) reduce
        _rangeDays.forEach(d => {
            const entries = Object.entries(_rangeData[d]?.sites || {});
            if (!entries.length) return;
            let dayHasActivity = false;
            entries.forEach(([dom, secs]) => {
                s[dom] = (s[dom] || 0) + secs;
                if (secs > 0) dayHasActivity = true;
            });
            if (dayHasActivity) _activeDayCount++;
        });
        _activeDayCount = Math.max(1, _activeDayCount);
    }
    var t = Object.keys(s);
    // FF v6.8: Sort prioritized pinned sites first, then descending by duration
    var o = Object.entries(s).sort((e, t) => {
        const pinA = pinnedSites.includes(e[0]);
        const pinB = pinnedSites.includes(t[0]);
        if (pinA && !pinB) return -1;
        if (!pinA && pinB) return 1;
        return t[1] - e[1];
    }).slice(0, 50),
        r = $("top-sites");
    if (r)
        if (setSafeHTML(r, ""), o.length) {
            var l = _activeDayCount; // FF v6.7: already computed in range/alltime branch above
            o.forEach(e => {
                var t = getEffectiveCat(e[0]),
                    a = document.createElement("div");
                a.className = "siterow";
                a.style.gridTemplateColumns = "minmax(140px, 1fr) 110px 135px 75px 75px";
                const isPinned = pinnedSites.includes(e[0]);
                var n = buildCustomDropdownHtml(e[0], t.cat);

                setSafeHTML(a, `
      <span class="dom" style="display:flex; align-items:center; gap:8px; overflow:hidden; white-space:nowrap; text-overflow:ellipsis;">
        ${getFav(e[0])}
        <span style="color:var(--tx); font-weight:800; font-size:15px; margin-left:4px;">${e[0]}</span>
      </span>
      <div style="display:flex; align-items:center; gap:6px; justify-content:center;">
        <button class="top-site-pin-btn pinned-${isPinned}" data-domain="${e[0]}" title="${isPinned ? t_('unpinSite') : t_('pinSiteToTop')}" style="background:none; border:none; cursor:pointer; padding:4px; display:inline-flex; align-items:center; justify-content:center; transition: color 0.2s;">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M16 12V4h1V2H7v2h1v8l-2 2v2h5.2v6h1.6v-6H18v-2l-2-2z"/></svg>
        </button>
        <a href="https://${e[0]}" class="top-site-visit-btn" target="_blank" title="${t_('visitSite')}" style="text-decoration:none; display:inline-flex; align-items:center; justify-content:center; padding:4px; transition: color 0.2s;">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path><polyline points="15 3 21 3 21 9"></polyline><line x1="10" y1="14" x2="21" y2="3"></line></svg>
        </a>
        <button class="top-site-rule-btn" data-domain="${e[0]}" title="${t_('addOrEditRule')}" style="background:none; border:none; cursor:pointer; padding:4px; display:inline-flex; align-items:center; justify-content:center; transition: color 0.2s;">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path></svg>
        </button>
        <button class="top-site-quickblock-btn" data-domain="${e[0]}" title="${t_('quickBlockNow') || 'Block now (always)'}" style="background:none; border:none; cursor:pointer; padding:4px; display:inline-flex; align-items:center; justify-content:center; transition: color 0.2s;">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="4.9" y1="4.9" x2="19.1" y2="19.1"></line></svg>
        </button>
      </div>
      ${n}
      <span class="stat-pill">${fmt(e[1])}</span>
      <span class="stat-pill">~${fmt(Math.round(e[1] / l))}</span>
    `);
                initCustomDropdowns(a, async (dom, newCat) => {
                    await tagSite(dom, newCat);
                    await loadAnalytics();
                });

                a.querySelector(".top-site-pin-btn")?.addEventListener("click", function () {
                    const dom = this.getAttribute("data-domain");
                    chrome.storage.local.get(["pinnedSites"], function (res) {
                        let list = res.pinnedSites || [];
                        if (list.includes(dom)) {
                            list = list.filter(x => x !== dom);
                        } else {
                            list.push(dom);
                        }
                        chrome.storage.local.set({ pinnedSites: list }, function () {
                            renderTopSites();
                        });
                    });
                });

                a.querySelector(".top-site-rule-btn")?.addEventListener("click", function () {
                    if (window.openAddOrEditModal) {
                        window.openAddOrEditModal(this.getAttribute("data-domain"));
                    }
                });

                // v10.2：一键永久拦（不用开弹窗填表）
                a.querySelector(".top-site-quickblock-btn")?.addEventListener("click", function () {
                    if (typeof window.ffQuickBlockDomain === "function") {
                        window.ffQuickBlockDomain(this.getAttribute("data-domain"));
                    }
                });

                r.appendChild(a)
            })
        } else setSafeHTML(r, '<div class="empty">\n      <svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="opacity:0.3; margin-bottom:16px;"><circle cx="12" cy="12" r="10"></circle><line x1="2" y1="12" x2="22" y2="12"></line><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1 4-10z"></path></svg>\n      <p>' + t_("noSitesTracked") + '</p>\n    </div>')
}
async function renderTrend() {
    var _trendCustom = trendCustomFrom && trendCustomTo;
    var _windowDays = _trendCustom
        ? Math.max(1, Math.round((new Date(trendCustomTo) - new Date(trendCustomFrom)) / 86400000) + 1)
        : trendRange;
    var {
        days: e,
        labels: t
    } = getDays(_trendCustom ? { from: trendCustomFrom, to: trendCustomTo } : trendRange);
    var a = await msg("STATS_GET_RANGE", {
        days: e
    });
    var n = a?.data || {};
    recalculateRangeStats(n);
    var i = 0, s = 0;
    var o = e.map(e => {
        var t = (n[e] || {}).productivity || 0;
        return i += t, Math.round(t / 60)
    });
    var r = e.map(e => {
        var t = (n[e] || {}).learning || 0;
        return i += t, Math.round(t / 60)
    });
    var l = e.map(e => {
        var t = (n[e] || {}).communication || 0;
        return Math.round(t / 60)
    });
    var c = e.map(e => {
        var t = (n[e] || {}).distraction || 0;
        return s += t, Math.round(t / 60)
    });
    var d = e.map(e => {
        var t = (n[e] || {}).uncategorized || 0;
        return Math.round(t / 60)
    });

    // Recalculate Category Totals and update toggle labels
    function formatMinsToHours(mins) {
        if (mins >= 60) {
            return (mins / 60).toFixed(1) + "h";
        }
        return mins + "m";
    }

    const prodTotal = o.reduce((a, b) => a + b, 0);
    const lrnTotal = r.reduce((a, b) => a + b, 0);
    const commTotal = l.reduce((a, b) => a + b, 0);
    const distTotal = c.reduce((a, b) => a + b, 0);
    const uncTotal = d.reduce((a, b) => a + b, 0);

    const prodLabel = $("tog-trend-prod-lbl");
    const lrnLabel = $("tog-trend-lrn-lbl");
    const commLabel = $("tog-trend-comm-lbl");
    const distLabel = $("tog-trend-dist-lbl");
    const uncLabel = $("tog-trend-unc-lbl");

    if (prodLabel) {
        prodLabel.textContent = `${catLabel("productivity", !1)} (${formatMinsToHours(prodTotal)})`;
        const dot = $("tog-trend-prod")?.nextElementSibling;
        if (dot) dot.style.background = catColor("productivity");
    }
    if (lrnLabel) {
        lrnLabel.textContent = `${catLabel("learning", !1)} (${formatMinsToHours(lrnTotal)})`;
        const dot = $("tog-trend-lrn")?.nextElementSibling;
        if (dot) dot.style.background = catColor("learning");
    }
    if (commLabel) {
        commLabel.textContent = `${catLabel("communication", !1)} (${formatMinsToHours(commTotal)})`;
        const dot = $("tog-trend-comm")?.nextElementSibling;
        if (dot) dot.style.background = catColor("communication");
    }
    if (distLabel) {
        distLabel.textContent = `${catLabel("distraction", !1)} (${formatMinsToHours(distTotal)})`;
        const dot = $("tog-trend-dist")?.nextElementSibling;
        if (dot) dot.style.background = catColor("distraction");
    }
    if (uncLabel) {
        uncLabel.textContent = `${catLabel("uncategorized", !1)} (${formatMinsToHours(uncTotal)})`;
        const dot = $("tog-trend-unc")?.nextElementSibling;
        if (dot) dot.style.background = catColor("uncategorized");
    }

    // Update Secondary Metric Cards in Comparison Tab
    const trendRangeMins = prodTotal + lrnTotal + commTotal + distTotal + uncTotal;
    const lrnPct = trendRangeMins > 0 ? Math.round((lrnTotal / trendRangeMins) * 100) : 0;
    const commPct = trendRangeMins > 0 ? Math.round((commTotal / trendRangeMins) * 100) : 0;

    if ($("an-lrn")) {
        $("an-lrn").textContent = fmt(lrnTotal * 60);
    }
    if ($("trend-lrn")) {
        if (trendRangeMins > 0) {
            $("trend-lrn").innerHTML = `<span class="trend-icon">↑</span><span class="trend-text">${lrnPct}%</span>`;
            $("trend-lrn").className = `figma-trend-badge ${lrnPct > 0 ? "positive" : ""}`;
        } else {
            $("trend-lrn").innerHTML = `<span class="trend-icon">—</span><span class="trend-text">0%</span>`;
            $("trend-lrn").className = "figma-trend-badge";
        }
    }

    if ($("an-comms")) {
        $("an-comms").textContent = fmt(commTotal * 60);
    }
    if ($("trend-comms")) {
        if (trendRangeMins > 0) {
            $("trend-comms").innerHTML = `<span class="trend-icon">↑</span><span class="trend-text">${commPct}%</span>`;
            $("trend-comms").className = "figma-trend-badge";
        } else {
            $("trend-comms").innerHTML = `<span class="trend-icon">—</span><span class="trend-text">0%</span>`;
            $("trend-comms").className = "figma-trend-badge";
        }
    }

    // Lifetime Milestone Cards (Best Day, Daily Average, All-Time Total)
    try {
        const totalsResp = await msg("STATS_GET_ALLTIME_TOTALS");
        const totalDaysResp = await msg("STATS_GET_TOTAL_DAYS");
        const totals = totalsResp?.allTimeTotals || {};
        const allTimeSecs = Object.values(totals).reduce((sum, secs) => sum + secs, 0);
        const allTimeDays = totalDaysResp?.totalDays || 1;

        if ($("at-total")) $("at-total").textContent = fmt(allTimeSecs);
        if ($("at-daily-avg")) $("at-daily-avg").textContent = fmt(allTimeDays > 0 ? Math.round(allTimeSecs / allTimeDays) : 0);
        if ($("at-days")) $("at-days").textContent = allTimeDays;

        const streakResp = await msg("STATS_GET_STREAK");
        const streakData = streakResp?.streak || {};
        if ($("an-bd")) {
            $("an-bd").textContent = streakData.bestDay ? new Date(streakData.bestDay + "T00:00:00").toLocaleDateString(getLocale(), {
                month: "short",
                day: "numeric"
            }) : "—";
        }
        if ($("trend-avg")) {
            const iconSvg = window.FlowIcons ? window.FlowIcons.get("analytics", { size: 11 }) : '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="20" x2="18" y2="10"></line><line x1="12" y1="20" x2="12" y2="4"></line><line x1="6" y1="20" x2="6" y2="14"></line></svg>';
            $("trend-avg").innerHTML = `<span class="trend-icon" style="display:inline-flex; align-items:center;">${iconSvg}</span><span class="trend-text">${t_("paceBadge")}</span>`;
        }
    } catch (err) {
        console.error("Error loading comparison lifetime stats:", err);
    }



    // Month-over-Month Comparison Card
    try {
        const nowObj = new Date();
        const thisYear = nowObj.getFullYear();
        const thisMonthVal = nowObj.getMonth();
        const todayDate = nowObj.getDate();

        const thisMonthDays = [];
        for (let d = 1; d <= todayDate; d++) {
            const mStr = String(thisMonthVal + 1).padStart(2, '0');
            const dStr = String(d).padStart(2, '0');
            thisMonthDays.push(`${thisYear}-${mStr}-${dStr}`);
        }

        const lastMonthVal = thisMonthVal === 0 ? 11 : thisMonthVal - 1;
        const lastMonthYear = thisMonthVal === 0 ? thisYear - 1 : thisYear;
        
        const daysInLastMonth = new Date(lastMonthYear, lastMonthVal + 1, 0).getDate();

        const lastMonthDays = [];
        for (let d = 1; d <= daysInLastMonth; d++) {
            const mStr = String(lastMonthVal + 1).padStart(2, '0');
            const dStr = String(d).padStart(2, '0');
            lastMonthDays.push(`${lastMonthYear}-${mStr}-${dStr}`);
        }

        const allRangeDays = [...thisMonthDays, ...lastMonthDays];
        const rangeRes = await msg("STATS_GET_RANGE", { days: allRangeDays });
        const rangeData = rangeRes?.data || {};

        recalculateRangeStats(rangeData);

        const getActiveSecs = (dayKey) => {
            const day = rangeData[dayKey] || {};
            return (day.productivity || 0) + (day.learning || 0) + (day.communication || 0) + (day.distraction || 0) + (day.uncategorized || 0);
        };

        let thisMonthSecs = 0;
        thisMonthDays.forEach(day => thisMonthSecs += getActiveSecs(day));

        let lastMonthSecs = 0;
        lastMonthDays.forEach(day => lastMonthSecs += getActiveSecs(day));

        const momValEl = $("insight-mom-value");
        const momDescEl = $("insight-mom-desc");

        if (momValEl && momDescEl) {
            const thisMonthHrs = (thisMonthSecs / 3600).toFixed(1) + "h";
            const lastMonthHrs = (lastMonthSecs / 3600).toFixed(1) + "h";

            if (thisMonthSecs === 0 && lastMonthSecs === 0) {
                momValEl.textContent = "—";
                momDescEl.textContent = t_("noActiveTimeTracked") || "No active time tracked yet.";
            } else if (lastMonthSecs === 0) {
                momValEl.textContent = t_("activeHrs", [thisMonthHrs]);
                const incSpan = `<span style="color:var(--accent); font-weight:700;">↗ ${t_("increase") || "increase"}</span>`;
                momDescEl.innerHTML = t_("vsLastMonth", ["0.0h", incSpan]) || `vs <span style="font-weight:700;">0.0h</span> last month (${incSpan})`;
            } else {
                const diffPct = Math.round(((thisMonthSecs - lastMonthSecs) / lastMonthSecs) * 100);
                if (diffPct > 0) {
                    momValEl.textContent = t_("activeHrs", [thisMonthHrs]);
                    const incSpan = `<span style="color:var(--accent); font-weight:700;">↗ ${diffPct}% ${t_("increase") || "increase"}</span>`;
                    momDescEl.innerHTML = t_("vsLastMonth", [lastMonthHrs, incSpan]) || `vs <span style="font-weight:700;">${lastMonthHrs}</span> last month (${incSpan})`;
                } else if (diffPct < 0) {
                    momValEl.textContent = t_("activeHrs", [thisMonthHrs]);
                    const decSpan = `<span style="color:var(--red); font-weight:700;">↘ ${Math.abs(diffPct)}% ${t_("decrease") || "decrease"}</span>`;
                    momDescEl.innerHTML = t_("vsLastMonth", [lastMonthHrs, decSpan]) || `vs <span style="font-weight:700;">${lastMonthHrs}</span> last month (${decSpan})`;
                } else {
                    momValEl.textContent = t_("activeHrs", [thisMonthHrs]);
                    momDescEl.innerHTML = t_("vsLastMonthNoChange", [lastMonthHrs]) || `vs <span style="font-weight:700;">${lastMonthHrs}</span> last month (no change)`;
                }
            }
        }
    } catch (err) {
        console.warn("Failed MoM calculation:", err);
    }


    var u = [];
    for (var p = 2 * _windowDays - 1; p >= _windowDays; p--) {
        // Previous-period window of equal length, ending the day before our window starts.
        var anchor = _trendCustom ? new Date(trendCustomFrom + "T00:00:00") : new Date();
        var g = new Date(anchor);
        if (_trendCustom) {
            g.setDate(anchor.getDate() - (p - _windowDays + 1));
        } else {
            g.setDate(g.getDate() - p);
        }
        u.push(`${g.getFullYear()}-${String(g.getMonth() + 1).padStart(2, "0")}-${String(g.getDate()).padStart(2, "0")}`)
    }
    var m = await msg("STATS_GET_RANGE", {
        days: u
    });
    var v = m?.data || {};
    recalculateRangeStats(v);
    var h = 0,
        f = 0;
    u.forEach(e => {
        h += (v[e]?.productivity || 0) + (v[e]?.learning || 0), f += v[e]?.distraction || 0
    });
    var y = h > 0 ? Math.round((i - h) / h * 100) : i > 0 ? 100 : 0,
        b = f > 0 ? Math.round((s - f) / f * 100) : s > 0 ? 100 : 0;



    function buildTrendBadge(percentChange, isProductivity) {
        if (0 === percentChange) {
            return `<span class="stat-trend-badge" style="background:var(--bg4);color:var(--tx3);border:1px solid var(--bd2)">${t_("noChangeBadge")}</span>`;
        }
        let isGood = isProductivity ? percentChange > 0 : percentChange < 0;
        let badgeClass = isGood ? "stat-trend-badge up-good" : "stat-trend-badge up-bad";
        let arrowSymbol = percentChange > 0 ? "↗" : "↘";
        return `<span class="${badgeClass}">${arrowSymbol} ${Math.abs(percentChange)}%</span> <span class="stat-trend-meta">vs prev ${_windowDays}d</span>`;
    }
    // Calculate Peak Focus Hours
    let hourSeconds = new Array(24).fill(0);
    let hasTimelineData = false;
    Object.values(n).forEach(dayEntry => {
        if (dayEntry && Array.isArray(dayEntry.timeline)) {
            dayEntry.timeline.forEach(session => {
                if (session.cat === "productivity" || session.cat === "learning") {
                    let start = session.start;
                    let end = session.end;
                    let dur = session.dur;
                    let startSecs, endSecs;
                    
                    if (typeof start === "number") {
                        if (start < 86400) {
                            startSecs = start;
                            endSecs = start + (dur || 0);
                        } else if (typeof end === "number") {
                            const date = new Date(start);
                            const midnight = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
                            startSecs = Math.max(0, Math.round((start - midnight) / 1000));
                            endSecs = Math.max(0, Math.round((end - midnight) / 1000));
                        }
                    }
                    
                    if (typeof startSecs === "number" && typeof endSecs === "number" && endSecs > startSecs) {
                        hasTimelineData = true;
                        let curr = startSecs;
                        while (curr < endSecs) {
                            let currHour = Math.floor(curr / 3600);
                            if (currHour >= 24) currHour = 23;
                            let nextHourSecs = (currHour + 1) * 3600;
                            let chunkEnd = Math.min(endSecs, nextHourSecs);
                            let chunkSecs = Math.max(0, chunkEnd - curr);
                            hourSeconds[currHour] += chunkSecs;
                            curr = chunkEnd;
                        }
                    }
                }
            });
        }
    });

    let peakHour = -1;
    let maxHourSecs = 0;
    for (let h = 0; h < 24; h++) {
        if (hourSeconds[h] > maxHourSecs) {
            maxHourSecs = hourSeconds[h];
            peakHour = h;
        }
    }

    if (peakHour !== -1 && maxHourSecs > 0) {
        let startHour = peakHour;
        let endHour = (peakHour + 2) % 24;
        function formatHourAMPM(h) {
            return new Date(2000, 0, 1, h).toLocaleTimeString(getLocale(), { hour: "numeric" });
        }
        let timeWindowStr = formatHourAMPM(startHour) + " – " + formatHourAMPM(endHour);
        let peakMins = Math.round(maxHourSecs / 60);
        let peakHoursText = peakMins >= 60 ? (peakMins / 60).toFixed(1) + "h" : peakMins + "m";
        
        $("pop-peak-val") && setSafeHTML($("pop-peak-val"), timeWindowStr);
        $("pop-peak-desc") && setSafeHTML($("pop-peak-desc"), t_("peakDescTotal", [peakHoursText]));
    } else {
        $("pop-peak-val") && setSafeHTML($("pop-peak-val"), "—");
        $("pop-peak-desc") && setSafeHTML($("pop-peak-desc"), t_("peakDescNone"));
    }

    const btnLine = document.getElementById("btn-trend-view-line");
    const btnBar = document.getElementById("btn-trend-view-bar");
    if (btnLine && btnBar) {
        if (activeTrendView === "line") {
            btnLine.classList.add("act");
            btnBar.classList.remove("act");
        } else {
            btnBar.classList.add("act");
            btnLine.classList.remove("act");
        }
    }

    $("pop-prod-val") && setSafeHTML($("pop-prod-val"), fmt(i));
    $("pop-prod-trend") && setSafeHTML($("pop-prod-trend"), buildTrendBadge(y, true));
    $("pop-dist-val") && setSafeHTML($("pop-dist-val"), fmt(s));
    $("pop-dist-trend") && setSafeHTML($("pop-dist-trend"), buildTrendBadge(b, false));
    var w = !$("tog-trend-prod") || $("tog-trend-prod").checked,
        E = !$("tog-trend-lrn") || $("tog-trend-lrn").checked,
        S = !$("tog-trend-comm") || $("tog-trend-comm").checked,
        L = !$("tog-trend-dist") || $("tog-trend-dist").checked,
        T = !$("tog-trend-unc") || $("tog-trend-unc").checked;

    const lineWrap = $("trend-line-wrapper");
    const barWrap = $("trend-bar-wrapper");

    if (activeTrendView === "line") {
        if (lineWrap) lineWrap.style.display = "";
        if (barWrap) barWrap.style.display = "none";
        "function" == typeof drawTrendChart && $("trend-chart") && drawTrendChart("trend-chart", "trend-y-axis", "trend-scroll", t, w ? o : null, E ? r : null, S ? l : null, L ? c : null, T ? d : null);
    } else {
        if (lineWrap) lineWrap.style.display = "none";
        if (barWrap) barWrap.style.display = "";
        
        let u = [];
        w && u.push("productivity");
        E && u.push("learning");
        L && u.push("distraction");
        S && u.push("communication");
        T && u.push("uncategorized");
        
        let sLogs = {};
        e.forEach(dayKey => {
            sLogs[dayKey] = (n[dayKey] || {}).sites || {};
        });
        
        "function" == typeof drawBarChart && $("trend-bar-chart") && drawBarChart("trend-bar-chart", "trend-bar-y-axis", "trend-bar-scroll", t, e, n, u, sLogs);
    }
}
async function loadDashboardStreak() {
    var t = await msg("STATS_GET_STREAK"),
        s = t && t.streak,
        a = $("streak-badge");
    if (a) {
        if (s && s.currentStreak > 0) {
            a.textContent = "🔥 " + s.currentStreak + "d";
            a.style.display = "inline-flex";
            a.style.background = "var(--amber-bg)";
            a.style.color = "var(--amber)";
            a.style.borderColor = "rgba(246,184,70,.3)";
        } else if (s) {
            a.textContent = "🧊 " + s.currentStreak + "d";
            a.style.display = "inline-flex";
            a.style.background = "var(--bg4)";
            a.style.color = "var(--tx3)";
            a.style.borderColor = "var(--bd2)";
        } else {
            a.style.display = "none";
        }
    }
}
// Bug #5 fix: accept pre-loaded settings to avoid double gSync when called alongside loadSettings
async function loadExtendedSettings(preloadedSettings) {
    var e = preloadedSettings || (await gSync(["settings"])).settings || {};
    if ($("tog-fun") && ($("tog-fun").checked = !1 !== e.funnyBlocked), 
        $("tab-limit-input") && ($("tab-limit-input").value = e.tabLimit || 0), 
        $("unlock-chars-input") && ($("unlock-chars-input").value = e.unlockReasonChars !== undefined ? e.unlockReasonChars : 20),
        $("unlock-mins-input") && ($("unlock-mins-input").value = e.unlockReasonMins !== undefined ? e.unlockReasonMins : 5),
        $("tog-time-warn") && ($("tog-time-warn").checked = !1 !== e.timeWarningEnabled), 
        $("time-warn-secs") && ($("time-warn-secs").value = e.timeWarningSecs || 60), 
        $("tog-badge") && ($("tog-badge").checked = !1 !== e.showBadge), 
        $("tog-idle-badge") && ($("tog-idle-badge").checked = !!e.showIdleBadge), 
        $("idle-timeout-sel") && ($("idle-timeout-sel").value = e.idleTimeout || 30), 
        $("welcome-back-thresh-sel") && ($("welcome-back-thresh-sel").value = e.welcomeBackThresh || 10), 
        $("max-gap-sel") && ($("max-gap-sel").value = e.maxGapSecs !== undefined ? e.maxGapSecs : 300),
        $("tog-media") && ($("tog-media").checked = !1 !== e.trackMedia),
        $("min-visit-sel") && ($("min-visit-sel").value = e.minVisitSecs !== undefined ? e.minVisitSecs : 0),
        $("tog-track-local") && ($("tog-track-local").checked = !!e.trackLocalFiles),
        $("tog-incognito") && ($("tog-incognito").checked = e.trackIncognito === true),
        $("day-rollover-sel") && ($("day-rollover-sel").value = e.dayRolloverHour !== undefined ? e.dayRolloverHour : 0),
        $("data-retention-sel") && ($("data-retention-sel").value = e.dataRetentionDays !== undefined ? e.dataRetentionDays : 365),
        $("lang-sel") && ($("lang-sel").value = e.language || "auto"),
        upgradeAllSettingsSelects(),
        $("tog-badge")) {
        const updateIdleBadgeVisibility = () => {
            const idleRow = $("idle-badge-row");
            const badgeChecked = $("tog-badge")?.checked;
            if (idleRow) {
                idleRow.style.opacity = badgeChecked ? "1" : "0.5";
                idleRow.style.pointerEvents = badgeChecked ? "auto" : "none";
            }
        };
        $("tog-badge")?.removeEventListener("change", updateIdleBadgeVisibility);
        $("tog-badge")?.addEventListener("change", updateIdleBadgeVisibility);
        updateIdleBadgeVisibility();

    }
    ffUpdateIncognitoAccessHint();
    var n = $("free-hours-list");
    const _DAY_NAMES = ["S", "M", "T", "W", "T", "F", "S"];
    var isFreeTimeLocked = e.passcodeHash && !1 !== e.lockFreetime && !window.__freeTimeUnlocked;
    if (n) {
        setSafeHTML(n, "");
        const list = e.freeTimeHours || [];
        for (let t = 0; t < 3; t++) {
            const fh = list[t];
            const a = document.createElement("div");
            a.className = "free-hour-card";
            a.style.cssText = `
                flex: 1;
                min-width: 200px;
                background: var(--bg3);
                border-radius: 12px;
                border: 1px solid var(--bd);
                padding: 16px;
                display: flex;
                flex-direction: column;
                justify-content: space-between;
                min-height: 120px;
                position: relative;
                transition: all 0.2s ease;
                box-sizing: border-box;
            `;
            if (!fh) {
                // Empty slot: Add card!
                a.style.borderStyle = "dashed";
                a.style.cursor = "pointer";
                a.style.justifyContent = "center";
                a.style.alignItems = "center";
                setSafeHTML(a, `
                    <div style="font-size:24px; color:var(--tx3); margin-bottom:4px;">+</div>
                    <div style="font-size:13px; font-weight:800; color:var(--tx3);">${t_("addFreetime") || "Add Free-time"}</div>
                `);
                a.addEventListener("mouseover", () => {
                    a.style.borderColor = "var(--accent)";
                    a.querySelector("div:nth-child(2)").style.color = "var(--accent)";
                });
                a.addEventListener("mouseout", () => {
                    a.style.borderColor = "var(--bd)";
                    a.querySelector("div:nth-child(2)").style.color = "var(--tx3)";
                });
                a.addEventListener("click", async () => {
                    if (isFreeTimeLocked) {
                        if (!await promptPinIfEnabled("lockFreetime")) return;
                        window.__freeTimeUnlocked = true;
                    }
                    showFreeTimeEditModal(t, null);
                });
            } else {
                // Configured slot: Show details!
                const start12 = formatTime12(fh.start || "18:00");
                const end12 = formatTime12(fh.end || "22:00");
                const activeDays = fh.days || [0, 1, 2, 3, 4, 5, 6];
                const dayBubbles = _DAY_NAMES.map((name, idx) => {
                    const isActive = activeDays.includes(idx);
                    return `<span style="
                        font-size: 10px;
                        font-weight: 800;
                        width: 18px;
                        height: 18px;
                        display: inline-flex;
                        align-items: center;
                        justify-content: center;
                        border-radius: 50%;
                        background: ${isActive ? 'var(--accent-bg)' : 'var(--bg4)'};
                        color: ${isActive ? 'var(--accent)' : 'var(--tx3)'};
                        border: 1px solid ${isActive ? 'var(--accent-bd)' : 'var(--bd)'};
                    ">${name}</span>`;
                }).join("");

                setSafeHTML(a, `
                    <div style="display:flex; justify-content:space-between; align-items:flex-start;">
                        <div style="display:flex; flex-direction:column; gap:2px;">
                            <span style="font-size:11px; font-weight:800; color:var(--tx3); text-transform:uppercase; letter-spacing:0.05em;">${t_("freetimeHoursTitle") || "Free-time Hours"}</span>
                            <span style="font-size:14px; font-weight:800; color:var(--tx);">${start12} ${t_("to") || "to"} ${end12}</span>
                        </div>
                        <div class="fh-actions" style="display:flex; gap:6px;">
                            <button class="bic rm-fh-btn" data-idx="${t}" title="Delete" style="background:var(--bg4); border:1px solid var(--bd); border-radius:6px; cursor:pointer; width:26px; height:26px; display:inline-flex; align-items:center; justify-content:center; font-size:11px; color:var(--red); padding: 0;">✕</button>
                            <button class="bic edit-fh-btn" data-idx="${t}" title="Edit" style="background:var(--bg4); border:1px solid var(--bd); border-radius:6px; cursor:pointer; width:26px; height:26px; display:inline-flex; align-items:center; justify-content:center; font-size:11px; color:var(--tx2); padding: 0;">✎</button>
                        </div>
                    </div>
                    <div style="display:flex; gap:3px; margin-top:12px;">
                        ${dayBubbles}
                    </div>
                `);
// Wire edit button
                a.querySelector(".edit-fh-btn").addEventListener("click", async (ev) => {
                    ev.stopPropagation();
                    if (isFreeTimeLocked) {
                        if (!await promptPinIfEnabled("lockFreetime")) return;
                        window.__freeTimeUnlocked = true;
                    }
                    showFreeTimeEditModal(t, fh);
                });

                // Wire delete button
                a.querySelector(".rm-fh-btn").addEventListener("click", async (ev) => {
                    ev.stopPropagation();
                    if (isFreeTimeLocked) {
                        if (!await promptPinIfEnabled("lockFreetime")) return;
                        window.__freeTimeUnlocked = true;
                    }
                    var freeList = e.freeTimeHours || [];
                    freeList.splice(t, 1);
                    await sSync({
                        settings: {
                            ...e,
                            freeTimeHours: freeList
                        }
                    });
                    loadExtendedSettings();
                    await msg("UPDATE_IDLE");
                });
            }
            n.appendChild(a);
        }
    }

    function showFreeTimeEditModal(slotIdx, fhObj) {
        const modal = $("free-time-modal");
        if (!modal) return;
        $("ft-modal-title").textContent = fhObj ? (t_("editFreeTime") || "Edit Free-time") : (t_("addFreetime") || "Add Free-time");
        $("ft-start").value = fhObj ? (fhObj.start || "18:00") : "18:00";
        $("ft-end").value = fhObj ? (fhObj.end || "22:00") : "22:00";
        const daysList = fhObj ? (fhObj.days || [0, 1, 2, 3, 4, 5, 6]) : [0, 1, 2, 3, 4, 5, 6];
        document.querySelectorAll(".ft-day-cb").forEach(cb => {
            cb.checked = daysList.includes(parseInt(cb.value));
        });
        modal.classList.remove("hide");
        const saveBtn = $("ft-modal-save");
        const cancelBtn = $("ft-modal-cancel");
        const closeBtn = $("ft-modal-close");
        const closeModal = () => { modal.classList.add("hide"); };
        cancelBtn.onclick = closeModal;
        closeBtn.onclick = closeModal;
        saveBtn.onclick = async () => {
            const startVal = $("ft-start").value || "18:00";
            const endVal = $("ft-end").value || "22:00";
            const checkedDays = Array.from(document.querySelectorAll(".ft-day-cb"))
                .filter(cb => cb.checked)
                .map(cb => parseInt(cb.value));
            if (!checkedDays.length) {
                toast(t_("selectAtLeastOneDay"), "er");
                return;
            }
            var settingsData = (await gSync(["settings"])).settings || {};
            var freeList = settingsData.freeTimeHours || [];
            const newFh = { start: startVal, end: endVal, days: checkedDays };
            if (slotIdx < freeList.length) {
                freeList[slotIdx] = newFh;
            } else {
                freeList.push(newFh);
            }
            settingsData.freeTimeHours = freeList;
            await sSync({ settings: settingsData });
            closeModal();
            loadExtendedSettings();
            await msg("UPDATE_IDLE");
            toast(t_("freeTimeSaved"), "ok");
        };
    }
}
["tog-ov-prod", "tog-ov-lrn", "tog-ov-dist", "tog-ov-comm", "tog-ov-unc"].forEach(e => {
    $(e) && $(e).addEventListener("change", renderOverview)
}), ["tog-trend-prod", "tog-trend-lrn", "tog-trend-comm", "tog-trend-dist", "tog-trend-unc", "tog-trend-avg"].forEach(e => {
    $(e) && $(e).addEventListener("change", renderTrend)
});

// 无痕追踪提示：只有用户在扩展详情里打开「允许在无痕模式运行」，内容脚本才进得去
// 无痕页。没有 API 能替用户打开这个开关（chrome://extensions 不能由扩展代开），
// 所以这里只报状态：已允许 / 需要去开启。
function ffUpdateIncognitoAccessHint() {
    const el = $("incognito-access-status");
    if (!el) return;
    const apply = (allowed) => {
        el.textContent = t_(allowed ? "incognitoAccessAllowed" : "incognitoAccessNeeded");
        el.style.color = allowed ? "var(--blue)" : "var(--amber)";
    };
    try {
        if (chrome.extension && typeof chrome.extension.isAllowedIncognitoAccess === "function") {
            const ret = chrome.extension.isAllowedIncognitoAccess((allowed) => apply(!!allowed));
            if (ret && typeof ret.then === "function") ret.then((allowed) => apply(!!allowed)).catch(() => {});
            return;
        }
    } catch (_) {}
    apply(false);
}

// 设置项改动即存（「保存所有设置」按钮已删，别加回来）。
// 只订阅原来靠那个按钮落盘的控件；data-retention 有自己的保存 + toast，别重复订阅。
const FF_AUTOSAVE_IDS = [
    "tog-fun", "tab-limit-input", "unlock-chars-input", "unlock-mins-input",
    "tog-time-warn", "time-warn-secs", "tog-badge", "tog-idle-badge",
    "idle-timeout-sel", "welcome-back-thresh-sel", "max-gap-sel",
    "tog-media", "min-visit-sel", "tog-track-local", "tog-incognito", "day-rollover-sel", "lang-sel"
];
let ffAutoSaveTimer = null;
async function ffAutoSaveSettings() {
    try {
        const prev = (await gSync(["settings"])).settings || {};
        const next = { ...prev };
        if ($("tog-fun")) next.funnyBlocked = !1 !== $("tog-fun").checked;
        if ($("tab-limit-input")) next.tabLimit = parseInt($("tab-limit-input").value) || 0;
        // v10.2 拦截页解锁：字数 0 = 不显示解锁垫
        if ($("unlock-chars-input")) next.unlockReasonChars = Math.max(0, Math.min(200, parseInt($("unlock-chars-input").value) || 0));
        if ($("unlock-mins-input")) next.unlockReasonMins = Math.max(1, Math.min(120, parseInt($("unlock-mins-input").value) || 5));
        if ($("tog-time-warn")) next.timeWarningEnabled = !1 !== $("tog-time-warn").checked;
        if ($("time-warn-secs")) next.timeWarningSecs = parseInt($("time-warn-secs").value) || 60;
        if ($("tog-badge")) next.showBadge = !1 !== $("tog-badge").checked;
        if ($("tog-idle-badge")) next.showIdleBadge = !1 !== $("tog-idle-badge").checked;
        if ($("idle-timeout-sel")) next.idleTimeout = parseInt($("idle-timeout-sel").value) || 60;
        if ($("welcome-back-thresh-sel")) next.welcomeBackThresh = parseInt($("welcome-back-thresh-sel").value) || 10;
        if ($("max-gap-sel")) next.maxGapSecs = parseInt($("max-gap-sel").value) || 300;
        if ($("tog-media")) next.trackMedia = $("tog-media").checked;
        if ($("min-visit-sel")) next.minVisitSecs = parseInt($("min-visit-sel").value) || 0;
        if ($("tog-track-local")) next.trackLocalFiles = $("tog-track-local").checked;
        if ($("tog-incognito")) next.trackIncognito = !!$("tog-incognito").checked;
        if ($("day-rollover-sel")) next.dayRolloverHour = parseInt($("day-rollover-sel").value) || 0;
        if ($("lang-sel")) next.language = $("lang-sel").value || "auto";
        await sSync({ settings: next });
        // 语言变了要重载一次页面才能把界面换成新语言
        if ((prev.language || "auto") !== (next.language || "auto")) {
            setTimeout(() => window.location.reload(), 800);
            return;
        }
        if (typeof msg === "function") msg("UPDATE_IDLE");
    } catch (err) {
        console.error("[FF] auto-save settings failed:", err);
    }
}
function ffQueueAutoSaveSettings() {
    clearTimeout(ffAutoSaveTimer);
    ffAutoSaveTimer = setTimeout(ffAutoSaveSettings, 350);
}
FF_AUTOSAVE_IDS.forEach((id) => {
    const el = $(id);
    if (!el) return;
    el.addEventListener("change", ffQueueAutoSaveSettings);
    el.addEventListener("input", ffQueueAutoSaveSettings);
});

(function () {
    const e = $("data-retention-sel");
    e && (e.addEventListener("change", async () => {
        const t = parseInt(e.value);
        if (!isNaN(t)) {
            const s = (await gSync(["settings"])).settings || {};
            s.dataRetentionDays = t, await sSync({
                settings: s
            }), toast(t_("dataRetentionSaved", [t]), "ok")
        }
    }), gSync(["settings"]).then(t => {
        const s = t.settings || {};
        e.value = String(s.dataRetentionDays ?? 365)
    }));
    const t = $("lang-sel");
    t && gSync(["settings"]).then(e => {
        const s = e.settings || {};
        t.value = s.language || "auto"
    })
})();

document.addEventListener("visibilitychange", () => {
    document.hidden ? document.documentElement.classList.add("tab-hidden") : document.documentElement.classList.remove("tab-hidden")
}), async function () {
    await initI18n();
    translatePage();
    // 夜猫子「一天从几点开始」下拉：选项文字按当前语言格式化（中文出 24 小时制）
    document.querySelectorAll("#day-rollover-sel option").forEach((op) => {
        const h = parseInt(op.value, 10);
        if (!isNaN(h)) op.textContent = new Date(2000, 0, 1, h).toLocaleTimeString(getLocale(), { hour: "numeric" });
    });
    hideAnalyticsHeader();
    upgradeAllSettingsSelects();
    const e = await msg("GET_AUTO_CATEGORIES");
    e && e.autoCategories && (AUTO_CATEGORIES = e.autoCategories), await checkGate();
    // Bug #5 fix: fetch settings once and share with loadSettings
    const _sharedSettings = (await gSync(["settings"])).settings || {};
    await loadSettings(_sharedSettings);

    // Find active tab from hash (default to analytics)
    let initialTab = "analytics";
    const rawHash = window.location.hash.replace("#", "");
    const hashParts = rawHash.split("?");
    const hash = hashParts[0];
    const query = hashParts[1] || "";
    if (["analytics", "sitemanager", "settings"].includes(hash)) {
        initialTab = hash;
    }

    if (query || window.location.search) {
        const params = new URLSearchParams(window.location.search || query);
        window.__glowPresetId = params.get("preset") || params.get("glow") || "";
    }

    document.querySelectorAll(".ni").forEach(b => {
        if (b.getAttribute("data-tab") === initialTab) b.classList.add("act");
        else b.classList.remove("act");
    });
    document.querySelectorAll(".tab").forEach(t => t.classList.remove("act"));
    const initTabEl = $("tab-" + initialTab);
    if (initTabEl) initTabEl.classList.add("act");
    ffSyncAzFit();

    if ("analytics" === initialTab) { loadAnalytics(); loadDashboardStreak(); }
    else if ("settings" === initialTab) loadExtendedSettings();
    else if ("sitemanager" === initialTab) { (async () => { await Promise.all([loadRules(), loadCategories(), loadVisitedSites(), loadExtendedSettings()]); renderCategories(); renderGranularBlocksUI(); })(); }
}();
// ============================================================
// FF v4.7 — Backup/Restore + Cool-downs wiring
// ============================================================
function switchRuleModalTab(type) {
    document.querySelectorAll(".add-rule-tab").forEach(b => {
        if (b.getAttribute("data-ruletype") === type) b.classList.add("act");
        else b.classList.remove("act");
    });
    document.querySelectorAll(".add-form-pane").forEach(p => p.style.display = "none");
    const pane = document.getElementById(`add-form-${type}`);
    if (pane) pane.style.display = "block";
    if (type === "block") {
        if ($("btn-add-block")) $("btn-add-block").style.display = "block";
        if ($("btn-add-tag-inline")) $("btn-add-tag-inline").style.display = "none";
    } else {
        if ($("btn-add-block")) $("btn-add-block").style.display = "none";
        if ($("btn-add-tag-inline")) $("btn-add-tag-inline").style.display = "block";
    }
}
// 备份 = 直接存到本地文件，不再在扩展里留「备份历史」。
// 文件名固定 Flow Backups + 日期；Chrome 扩展页优先弹系统「另存为」窗口，
// Firefox（或拿不到文件句柄时）退回 <a download>，落点还是浏览器的下载目录。
function backupFileName() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    return `Flow Backups ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.json`;
}

function downloadBackupBlob(text, fileName) {
    const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
}

if ($("btn-export")) $("btn-export").addEventListener("click", async () => {
    const fileName = backupFileName();
    let handle = null;
    const picker = typeof window.showSaveFilePicker === "function" && window.isSecureContext
        ? window.showSaveFilePicker.bind(window)
        : null;
    if (picker) {
        try {
            handle = await picker({
                suggestedName: fileName,
                types: [{ description: "JSON", accept: { "application/json": [".json"] } }]
            });
        } catch (err) {
            // 用户当场取消 = 什么都不做；其它错误（权限/环境不支持）退回普通下载
            if (err && err.name === "AbortError") return;
            handle = null;
        }
    }
    const r = await msg("BACKUP_EXPORT");
    if (!r || !r.ok) return toast(t_("exportFailed"), "err");
    const text = JSON.stringify(r.payload, null, 2);
    if (handle) {
        try {
            const writable = await handle.createWritable();
            await writable.write(text);
            await writable.close();
        } catch (err) {
            console.warn("[FF backup] failed to write picked file, falling back to download:", err);
            downloadBackupBlob(text, fileName);
        }
    } else {
        downloadBackupBlob(text, fileName);
    }
    toast(t_("backupDownloaded"), "ok");
});
if ($("file-import")) $("file-import").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!(await showConfirm(t_("restoreBackup"), t_("restoreBackupConfirm"), { isDestructive: true, confirmText: t_("restoreConfirmBtn") }))) {
        e.target.value = "";
        return;
    }
    try {
        const text = await file.text();
        const payload = JSON.parse(text);
        const r = await msg("BACKUP_IMPORT", { payload });
        if (r && r.ok) { toast(t_("restoredReloading"), "ok"); setTimeout(() => location.reload(), 800); }
        else toast(t_("restoreFailed"), "err");
    } catch (err) {
        toast(t_("invalidJsonFile"), "err");
    }
    e.target.value = "";
});

// =====================================================================
// FocusFlow v6.12 — Structural UI patch (additive, runs after main init)
//   Site Manager split into 3 pill tabs:
//     Smart Presets & Categories | Site List | Advanced Tweaks
// =====================================================================
(function ffV612() {
    "use strict";
    if (window.__ffV612Loaded) return;
    window.__ffV612Loaded = true;

    const $$ = (id) => document.getElementById(id);

    // ---------- Site Manager → 3 pill tabs ---------------------------
    // paneR 里先放新「规则引擎」卡，旧规则管理器卡排在它后面。
    function createEngineRulesMount() {
        if (window.FFEngineRules && typeof window.FFEngineRules.createCard === "function") {
            return window.FFEngineRules.createCard();
        }
        const card = document.createElement("div");
        card.className = "card";
        card.id = "engine-rules-card";
        setSafeHTML(card, '<div class="eng-empty-line">' + (t_("engineLoading") || "正在加载规则…") + '</div>');
        setTimeout(function () {
            if (window.FFEngineRules && typeof window.FFEngineRules.createCard === "function") {
                card.replaceWith(window.FFEngineRules.createCard());
            }
        }, 0);
        return card;
    }

    function buildSiteManagerTabs() {
        const sm = $$("tab-sitemanager");
        if (!sm || sm.dataset.ffV612 === "1") return;
        sm.dataset.ffV612 = "1";

        // 按「卡片里有什么」认人，不按下标认。
        const cards = Array.from(sm.querySelectorAll(":scope > .card"));
        const ruleCard = cards.find((c) => c.querySelector("#combined-list"));
        const filterCard = cards.find((c) => c.querySelector("#cat-squares"));
        if (!filterCard) return;

        // 旧「锁」功能已删除；这里只剩规则 / 网站分类 / 高级调整。
        const nav = document.createElement("div");
        nav.className = "sm-tabs";
        setSafeHTML(nav, `
      <button type="button" class="sm-tab is-active" data-pane="rules">${t_("ruleManager") || "Rules"}</button>
      <button type="button" class="sm-tab" data-pane="presets">${t_("smartPresetsAndCategories") || "Website Categories"}</button>
      <button type="button" class="sm-tab" data-pane="tweaks">${t_("advancedTweaks") || "Advanced Tweaks"}</button>
    `);
        const ph = sm.querySelector(".ph");
        ph.parentNode.insertBefore(nav, ph.nextSibling);

        const paneR = document.createElement("div"); paneR.className = "sm-pane is-active"; paneR.id = "sm-pane-rules";
        const paneP = document.createElement("div"); paneP.className = "sm-pane"; paneP.id = "sm-pane-presets";
        const paneT = document.createElement("div"); paneT.className = "sm-pane"; paneT.id = "sm-pane-tweaks";
        sm.appendChild(paneR); sm.appendChild(paneP); sm.appendChild(paneT);

        paneR.appendChild(createEngineRulesMount());
        // 旧「规则管理器」卡片已从 index.html 删除；这里只保留新引擎规则 UI。
        // 内容屏蔽现在是 lockType=CONTENT 的普通规则，不再有全局卡片。
        paneP.appendChild(filterCard);

        setSafeHTML(paneT, `
      <div class="card">
        <div class="ctit" style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
          <div style="display:flex;align-items:center;gap:8px;">
            <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:middle;flex-shrink:0;"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg><span data-i18n="advancedSiteTweaksTitle">${t_("advancedSiteTweaksTitle") || "Advanced Site Tweaks"}</span>
          </div>
        </div>
        <p style="font-size:13px;color:var(--tx2);margin:-12px 0 16px" data-i18n="advancedSiteTweaksDesc">${t_("advancedSiteTweaksDesc") || "Hide distracting UI elements on supported sites."}</p>
        <div id="ff-granular-host"></div>
      </div>
    `);

        nav.querySelectorAll(".sm-tab").forEach((b) => {
            b.addEventListener("click", () => {
                nav.querySelectorAll(".sm-tab").forEach((x) => x.classList.remove("is-active"));
                b.classList.add("is-active");
                sm.querySelectorAll(".sm-pane").forEach((p) => p.classList.remove("is-active"));
                const pane = sm.querySelector("#sm-pane-" + b.dataset.pane);
                if (pane) pane.classList.add("is-active");
                if (b.dataset.pane === "tweaks") renderGranularBlocksUI();
                if (b.dataset.pane === "rules") renderCombined();
            });
        });

        if (typeof renderGranularBlocksUI === "function") {
            const orig = renderGranularBlocksUI;
            window.renderGranularBlocksUI = async function () {
                return orig.apply(this, arguments);
            };
        }
    }

    function init() {
        // CSP-compliant global fallback for broken favicon images
        document.addEventListener("error", function (e) {
            if (e.target && e.target.tagName === "IMG") {
                if (e.target.dataset.domain || e.target.src.includes("icons.duckduckgo.com") || e.target.src.includes("google.com/s2/favicons")) {
                    if (e.target.src !== window.FALLBACK_ICON) {
                        e.target.src = window.FALLBACK_ICON;
                    }
                }
            }
        }, true);

        buildSiteManagerTabs();
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", init);
    } else {
        // dashboard.js itself runs after DOMContentLoaded; defer one tick so the
        // main init() finishes wiring legacy listeners first.
        setTimeout(init, 0);
    }
})();

// =====================================================================
// FF v6.16 — formerly dashboard/v613-patch.js, merged in to drop the
// extra <script> file. Original v6.13 notes:
//   1. Site Manager: Advanced Tweaks UI ONLY shows inside its own pane.
//   2. Site Manager: Move "Cool-down Sites" cards
//      from Settings → Site List pane.
// =====================================================================
(function ffV613Inline() {
    "use strict";
    if (window.__ffV613Loaded) return;
    window.__ffV613Loaded = true;

    const css = `
    #tab-sitemanager .sm-pane { display: none !important; }
    #tab-sitemanager .sm-pane.is-active { display: block !important; }
    #tab-sitemanager > #granular-ui-wrapper { display: none !important; }
    #ff-granular-host #granular-blocks-grid {
      grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)) !important;
    }
    #ff-granular-host > #granular-ui-wrapper > div:first-child { display: none !important; }
    #sm-pane-sites .ff-moved-settings-card { margin-top: 24px; }
    
  `;
    const style = document.createElement("style");
    style.id = "ff-v613-style";
    style.textContent = css;
    document.head.appendChild(style);

    function fixGranularPlacement() {
        if (typeof window.renderGranularBlocksUI !== "function") return;
        if (window.renderGranularBlocksUI.__ffV613Wrapped) return;
        const orig = window.renderGranularBlocksUI;
        const wrapped = async function () {
            const sm = document.getElementById("tab-sitemanager");
            const host = document.getElementById("ff-granular-host");
            if (!sm || !host) return orig.apply(this, arguments);
            // Temporarily swap ids so the legacy renderer's `insertBefore` lands in our host.
            sm.id = "tab-sitemanager-swap";
            host.id = "tab-sitemanager";
            try {
                await orig.apply(this, arguments);
            } finally {
                const swapBack = document.getElementById("tab-sitemanager");
                if (swapBack) swapBack.id = "ff-granular-host";
                const orig2 = document.getElementById("tab-sitemanager-swap");
                if (orig2) orig2.id = "tab-sitemanager";
            }
            const stray = document.querySelector("#tab-sitemanager > #granular-ui-wrapper");
            if (stray) stray.remove();
        };
        wrapped.__ffV613Wrapped = true;
        window.renderGranularBlocksUI = wrapped;

        const stray = document.querySelector("#tab-sitemanager > #granular-ui-wrapper");
        const host = document.getElementById("ff-granular-host");
        if (stray && host) host.appendChild(stray);
    }

    function moveSettingsCardsToSiteManager() {
        const sitesPane = document.getElementById("sm-pane-sites");
        if (!sitesPane) return;
        if (sitesPane.dataset.ffV613Moved === "1") return;
        const settingsTab = document.getElementById("tab-settings");
        if (!settingsTab) return;
        const allCards = Array.from(settingsTab.querySelectorAll(".card"));
        const cdCard = allCards.find((c) => c.querySelector("#cd-list"));
        [cdCard].forEach((c) => {
            if (!c) return;
            c.classList.add("ff-moved-settings-card");
            sitesPane.appendChild(c);
        });
        sitesPane.dataset.ffV613Moved = "1";
    }

    function runAll() {
        fixGranularPlacement();
        if (typeof renderGranularBlocksUI === "function") {
            renderGranularBlocksUI();
        }
        moveSettingsCardsToSiteManager();
    }

    function init() {
        let tries = 0;
        const t = setInterval(() => {
            tries++;
            runAll();
            const done = document.getElementById("sm-pane-sites")?.dataset.ffV613Moved === "1";
            if (done || tries > 30) clearInterval(t);
        }, 100);
        document.querySelectorAll('.ni[data-tab="sitemanager"]').forEach((b) => {
            b.addEventListener("click", () => setTimeout(runAll, 50));
        });
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", init);
    } else {
        setTimeout(init, 100);
    }
})();




// =====================================================================
// Rule modal and site lists wiring
// =====================================================================
(function initDashboardModal() {
    "use strict";
    // --- Unified Modal Logic ---
    const addRuleModal = document.getElementById("add-rule-modal");
    const btnOpenAddModal = document.getElementById("btn-open-add-modal");
    const btnOpenTagModal = document.getElementById("btn-open-tag-modal");
    const btnCloseAddModal = document.getElementById("btn-close-add-modal");

    if (addRuleModal && btnOpenAddModal) {
        btnOpenAddModal.addEventListener("click", async () => {
            if (!await promptPinIfEnabled("lockRules")) return;
            const qDomain = $("quick-domain") ? $("quick-domain").value.trim() : "";
            const qRedir = $("quick-redir") ? $("quick-redir").value.trim() : "";
            if ($("m-id")) $("m-id").value = "";
            if ($("cat-inp")) $("cat-inp").value = qDomain;
            if ($("cat-redir")) $("cat-redir").value = qRedir;
            if ($("mon-inp-domain")) $("mon-inp-domain").value = qDomain;
            if ($("btn-add-block")) $("btn-add-block").textContent = t_("addBlockRule");
            if ($("add-rule-modal-title")) $("add-rule-modal-title").textContent = t_("addBlockRule");
            if (typeof switchRuleModalTab === "function") switchRuleModalTab("block");
            addRuleModal.classList.remove("hide");

            if ($("quick-domain")) $("quick-domain").value = "";
            if ($("quick-redir")) $("quick-redir").value = "";
        });
    }
    if (addRuleModal && btnOpenTagModal) {
        btnOpenTagModal.addEventListener("click", async () => {
            if (!await promptPinIfEnabled("lockRules")) return;
            if ($("m-id")) $("m-id").value = "";
            if ($("cat-inp")) $("cat-inp").value = "";
            if ($("cat-redir")) $("cat-redir").value = "";
            if ($("mon-inp-domain")) $("mon-inp-domain").value = "";
            if ($("add-rule-modal-title")) $("add-rule-modal-title").textContent = t_("trackLabelSite");
            if (typeof switchRuleModalTab === "function") switchRuleModalTab("monitor");
            addRuleModal.classList.remove("hide");
        });
    }
    if (addRuleModal) {
        if (btnCloseAddModal) btnCloseAddModal.addEventListener("click", () => addRuleModal.classList.add("hide"));
        const btnCancelRule = document.getElementById("btn-cancel-rule");
        if (btnCancelRule) btnCancelRule.addEventListener("click", () => addRuleModal.classList.add("hide"));
    }

    document.querySelectorAll(".add-rule-tab").forEach(btn => {
        btn.addEventListener("click", () => {
            document.querySelectorAll(".add-rule-tab").forEach(b => b.classList.remove("act"));
            document.querySelectorAll(".add-form-pane").forEach(p => p.style.display = "none");
            btn.classList.add("act");
            const type = btn.getAttribute("data-ruletype");
            const pane = document.getElementById(`add-form-${type}`);
            if (pane) pane.style.display = "block";
            if (type === "block") {
                if ($("btn-add-block")) $("btn-add-block").style.display = "block";
                if ($("btn-add-tag-inline")) $("btn-add-tag-inline").style.display = "none";
            } else {
                if ($("btn-add-block")) $("btn-add-block").style.display = "none";
                if ($("btn-add-tag-inline")) $("btn-add-tag-inline").style.display = "block";
            }
        });
    });

    window.openAddOrEditModal = async function(domain) {
        if (await promptPinIfEnabled("lockRules")) {
            const rule = rules.find(r => r.domain === domain);
            if (rule) {
                openModal(rule.id);
            } else {
                if ($("m-id")) $("m-id").value = "";
                if ($("cat-inp")) $("cat-inp").value = domain;
                if ($("btn-add-block")) $("btn-add-block").textContent = t_("addBlockRule");
                if ($("add-rule-modal-title")) $("add-rule-modal-title").textContent = t_("addBlockRule");
                if (typeof switchRuleModalTab === "function") switchRuleModalTab("block");
                const modal = $("add-rule-modal");
                if (modal) modal.classList.remove("hide");
            }
        }
    };

    // FF v6.7.0: Search wiring for Rules list (Problem 19)
    const _rulesSearchEl = document.getElementById("rules-search");
    if (_rulesSearchEl) {
        let _rsDebounce = null;
        _rulesSearchEl.addEventListener("input", () => {
            clearTimeout(_rsDebounce);
            _rsDebounce = setTimeout(() => {
                const q = _rulesSearchEl.value.toLowerCase().trim();
                const list = document.getElementById("combined-list");
                if (!list) return;
                list.querySelectorAll(".brow").forEach(row => {
                    const dom = row.querySelector(".dom");
                    const text = (dom ? dom.textContent : "").toLowerCase();
                    row.style.display = (!q || text.includes(q)) ? "" : "none";
                });
            }, 150);
        });
    }

    // FF v6.7.0: Search wiring for Top Sites (Problem 19)
    const _tsSearchEl = document.getElementById("top-sites-search");
    if (_tsSearchEl) {
        let _tsDebounce = null;
        _tsSearchEl.addEventListener("input", () => {
            clearTimeout(_tsDebounce);
            _tsDebounce = setTimeout(() => {
                const q = _tsSearchEl.value.toLowerCase().trim();
                const container = document.getElementById("top-sites");
                if (!container) return;
                container.querySelectorAll(".siterow").forEach(row => {
                    const dom = row.querySelector(".dom, .sitedom");
                    const text = (dom ? dom.textContent : "").toLowerCase();
                    row.style.display = (!q || text.includes(q)) ? "" : "none";
                });
            }, 150);
        });
    }

    // Search wiring for Category sites
    const _catSearchEl = document.getElementById("cat-sites-search");
    if (_catSearchEl) {
        let _csDebounce = null;
        _catSearchEl.addEventListener("input", () => {
            clearTimeout(_csDebounce);
            _csDebounce = setTimeout(() => {
                renderCategories();
            }, 150);
        });
    }

    // ---------- Rule Manager Sub-Tabs Wiring ----------
    window.activeRuleTab = "block";
    document.querySelectorAll(".rule-tab").forEach(btn => {
        btn.addEventListener("click", () => {
            document.querySelectorAll(".rule-tab").forEach(b => b.classList.remove("act"));
            btn.classList.add("act");
            window.activeRuleTab = btn.getAttribute("data-ruletab");
            
            // Toggle form views
            if ($("rule-form-block")) $("rule-form-block").style.display = window.activeRuleTab === "block" ? "flex" : "none";
            if ($("rule-form-allow")) $("rule-form-allow").style.display = window.activeRuleTab === "allow" ? "flex" : "none";
            if ($("rule-form-never")) $("rule-form-never").style.display = window.activeRuleTab === "never" ? "flex" : "none";
            
            // Toggle tip visibility
            const sm = $("tab-sitemanager");
            if (sm) {
                const tipEl = sm.querySelector(".card p[style*='font-weight:600']");
                if (tipEl) {
                    tipEl.style.display = window.activeRuleTab === "block" ? "block" : "none";
                }
            }
            
            // Clear search input and trigger search filter
            const rulesSearchEl = $("rules-search");
            if (rulesSearchEl) {
                rulesSearchEl.value = "";
                rulesSearchEl.placeholder = window.activeRuleTab === "block" ? (t_("searchBlockedSites") || "Search blocked sites...") : (window.activeRuleTab === "allow" ? (t_("searchAllowedSites") || "Search allowed sites...") : (t_("searchIgnoredSites") || "Search ignored sites..."));
            }
            
            renderCombined();
        });
    });

    // --- Bulk Edit Shared wiring ---
    const triggerBulkEdit = async () => {
        await promptPinIfEnabled("lockRules") && (isBulkMode = !0, bulkSelected.clear(), document.querySelectorAll("#btn-bulk-edit, .btn-bulk-edit-shared").forEach(btn => btn.style.display = "none"), $("bulk-actions").style.display = "flex", renderCombined());
    };
    document.querySelectorAll(".btn-bulk-edit-shared").forEach(btn => btn.addEventListener("click", triggerBulkEdit));

    // --- Allowlist Quick Add ---
    $("btn-add-allow-rule") && $("btn-add-allow-rule").addEventListener("click", async () => {
        if (!await promptPinIfEnabled("lockRules")) return;
        const input = $("allow-domain-input");
        const val = input.value.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0];
        if (!val) {
            toast(t_("enterDomain"), "warn");
            return;
        }
        if (!val.includes(".") || val.length < 4) {
            toast(t_("enterValidDomain"), "warn");
            return;
        }
        
        let t = await gLocal(["allowList"]);
        let list = t.allowList || [];
        if (list.includes(val)) {
            toast(t_("domainAlreadyAllowed"), "warn");
            return;
        }
        list.push(val);
        allowList = list;
        await sLocal({ allowList });
        input.value = "";
        renderCombined();
        toast(t_("addedToAllowlist"), "ok");
    });

    // --- Never Track Quick Add ---
    $("never-track-add-btn") && $("never-track-add-btn").addEventListener("click", async () => {
        const input = $("never-track-input");
        const val = input.value.trim();
        if (!val) {
            toast(t_("enterDomain"), "warn");
            return;
        }
        
        // Split on commas or whitespace/newlines
        const domains = val.split(/[,\s]+/)
            .map(d => d.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0])
            .filter(d => d && d.includes(".") && d.length > 3);
            
        if (domains.length === 0) {
            toast(t_("enterValidDomains"), "warn");
            return;
        }
        
        let t = await gLocal(["neverTrackDomains"]);
        let list = t.neverTrackDomains || [];
        let addedCount = 0;
        domains.forEach(d => {
            if (!list.includes(d)) {
                list.push(d);
                addedCount++;
            }
        });
        
        if (addedCount > 0) {
            neverTrackDomains = list;
            await sLocal({ neverTrackDomains: list });
            input.value = "";
            renderCombined();
            toast(t_("addedDomainsToNeverTrack", [addedCount]), "ok");
        } else {
            toast(t_("domainsAlreadyInList"), "warn");
        }
    });

})();

(function initBlockPresets() {
    "use strict";

    const $ = (id) => document.getElementById(id);

    // --- Block Presets Code ---
    let blockPresetsList = [];

    async function loadAndRenderPresets() {
        const local = await gLocal(["blockPresets"]);
        blockPresetsList = local.blockPresets || [];
        renderPresetsList();
        populateApplyDropdown();
    }

    function renderPresetsList() {
        const container = $("quick-presets-container");
        if (!container) return;
        setSafeHTML(container, "");

        // v10.2：槽位不再限 3 个 —— 有几个画几个，末尾永远留一个虚线「+ 预设」
        const slots = blockPresetsList.length + 1;
        for (let i = 0; i < slots; i++) {
            const p = blockPresetsList[i];
            const slot = document.createElement("div");
            if (!p) {
                // Empty slot: render dashed button
                slot.className = "quick-preset-slot empty";
                slot.style.cssText = `
                    display: inline-flex;
                    align-items: center;
                    justify-content: center;
                    height: 38px;
                    min-width: 140px;
                    background: none;
                    border: 1px dashed var(--bd);
                    border-radius: 8px;
                    padding: 0 12px;
                    font-size: 12px;
                    font-weight: 700;
                    color: var(--tx3);
                    cursor: pointer;
                    transition: all 0.2s;
                    white-space: nowrap;
                    box-sizing: border-box;
                `;
                setSafeHTML(slot, `<span data-i18n="addPreset">${t_("addPreset") || "+ Preset"}</span>`);
// Add hover style changes
                slot.addEventListener("mouseover", () => {
                    slot.style.borderColor = "var(--accent)";
                    slot.style.color = "var(--accent)";
                });
                slot.addEventListener("mouseout", () => {
                    slot.style.borderColor = "var(--bd)";
                    slot.style.color = "var(--tx3)";
                });
                
                slot.addEventListener("click", () => {
                    window.__editingSlotIdx = i;
                    openPresetModal(null);
                });
            } else {
                // Filled slot: render preset name, edit and delete buttons
                slot.className = "quick-preset-slot filled";
                slot.style.cssText = `
                    display: inline-flex;
                    align-items: center;
                    justify-content: space-between;
                    gap: 8px;
                    height: 38px;
                    background: var(--bg3);
                    border: 1px solid var(--bd);
                    border-radius: 8px;
                    padding: 0 10px 0 12px;
                    font-size: 12px;
                    font-weight: 700;
                    color: var(--tx);
                    cursor: pointer;
                    transition: all 0.2s;
                    white-space: nowrap;
                    position: relative;
                    min-width: 140px;
                    box-sizing: border-box;
                `;
                setSafeHTML(slot, `
                    <span class="preset-name-text" style="max-width: 95px; overflow: hidden; text-overflow: ellipsis; display: inline-block;">${escHTML(p.name)}</span>
                    <div class="preset-slot-actions" style="display: flex; gap: 4px; align-items: center;">
                        <button class="edit-preset-slot-btn" title="${t_("edit")}" aria-label="${t_("editPresetSlot")}" style="background: none; border: none; color: var(--tx2); cursor: pointer; font-size: 10px; display: inline-flex; align-items: center; justify-content: center; padding: 2px;">✎</button>
                        <button class="delete-preset-slot-btn" title="${t_("delete")}" aria-label="${t_("deletePresetSlot")}" style="background: none; border: none; color: var(--red); cursor: pointer; font-size: 10px; display: inline-flex; align-items: center; justify-content: center; padding: 2px;">✕</button>
                    </div>
                `);
// Add hover style changes
                slot.addEventListener("mouseover", () => {
                    slot.style.borderColor = "var(--tx2)";
                });
                slot.addEventListener("mouseout", () => {
                    slot.style.borderColor = "var(--bd)";
                });
                
                // Click the slot itself -> Instant Block if Domain input is filled!
                slot.addEventListener("click", async (e) => {
                    if (e.target.closest(".edit-preset-slot-btn") || e.target.closest(".delete-preset-slot-btn")) {
                        return;
                    }
                    
                    const domInput = $("quick-domain");
                    const domainVal = domInput ? domInput.value.trim() : "";
                    if (!domainVal) {
                        toast(t_("enterDomainFirstToBlockInstantly"), "er");
                        return;
                    }
                    
                    if (await promptPinIfEnabled("lockRules")) {
                        let { allowList = [] } = await gLocal(["allowList"]);
                        const sanitizedDom = sanitizeDomain(domainVal);
                        if (allowList.includes(sanitizedDom)) {
                            allowList = allowList.filter(x => x !== sanitizedDom);
                            await sLocal({ allowList });
                        }
                        
                        const c = p.config || {};
                        const newRule = {
                            id: Math.random().toString(36).substring(2, 9),
                            domain: sanitizedDom,
                            category: getEffectiveCat(sanitizedDom).cat || "distraction",
                            redirectUrl: c.redirectUrl || null,
                            instantBlock: !!c.instantBlock,
                            timeLimitEnabled: !!c.timeLimitEnabled,
                            dailyLimitSecs: Number(c.dailyLimitSecs) || 0,
                            scheduleEnabled: !!c.scheduleEnabled,
                            schedules: c.schedules || [],
                            sessionLimitEnabled: !!c.sessionLimitEnabled,
                            sessionLimitSecs: Number(c.sessionLimitSecs) || 300,
                            sessionCooldownSecs: Number(c.sessionCooldownSecs) || 600,
                            cooldownEnabled: !!c.cooldownEnabled,
                            cooldownTimer: Number(c.cooldownTimer) || 10,
                            cooldownFrequency: c.cooldownFrequency || "always",
                            activeDays: c.activeDays !== undefined ? c.activeDays : [0, 1, 2, 3, 4, 5, 6]
                        };
                        
                        let { blockRules = [] } = await gLocal(["blockRules"]);
                        blockRules.push(newRule);
                        await sLocal({ blockRules });
                        await msg("TRIGGER_DNR_UPDATE");
                        
                        domInput.value = "";
                        const redirInput = $("quick-redir");
                        if (redirInput) redirInput.value = "";
                        
                        await loadRules();
                        await renderCombined();
                        toast(t_("siteBlockedUnderPreset", [p.name]), "ok");
                    }
                });
                
                // Wire Edit button
                slot.querySelector(".edit-preset-slot-btn").addEventListener("click", (e) => {
                    e.stopPropagation();
                    window.__editingSlotIdx = i;
                    openPresetModal(p.id);
                });
                
                // Wire Delete button
                slot.querySelector(".delete-preset-slot-btn").addEventListener("click", async (e) => {
                    e.stopPropagation();
                    if (await showConfirm(t_("deletePreset"), t_("deletePresetConfirm", [p.name]), { isDestructive: true, confirmText: t_("deleteConfirmBtn") })) {
                        blockPresetsList[i] = null;
                        blockPresetsList = blockPresetsList.filter(x => x !== null);
                        await sLocal({ blockPresets: blockPresetsList });
                        await loadAndRenderPresets();
                        toast(t_("presetDeleted"), "ok");
                    }
                });
            }
            container.appendChild(slot);
        }

        // v10.2：预设可导出/导入 —— 和 flow.config.json 用同一份形状，方便进配置管线
        const expBtn = document.createElement("button");
        expBtn.className = "bs";
        expBtn.style.cssText = "height:38px; padding:0 12px; font-size:12px; font-weight:700;";
        expBtn.textContent = t_("exportPresets") || "Export presets";
        expBtn.addEventListener("click", () => {
            const blob = new Blob([JSON.stringify(blockPresetsList, null, 2)], { type: "application/json" });
            const a = document.createElement("a");
            a.href = URL.createObjectURL(blob);
            a.download = "flow-block-presets.json";
            a.click();
            URL.revokeObjectURL(a.href);
        });
        container.appendChild(expBtn);

        const impBtn = document.createElement("button");
        impBtn.className = "bs";
        impBtn.style.cssText = "height:38px; padding:0 12px; font-size:12px; font-weight:700;";
        impBtn.textContent = t_("importPresets") || "Import presets";
        impBtn.addEventListener("click", () => {
            const input = document.createElement("input");
            input.type = "file";
            input.accept = ".json,application/json";
            input.addEventListener("change", async () => {
                const file = input.files && input.files[0];
                if (!file) return;
                try {
                    const parsed = JSON.parse(await file.text());
                    const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.blockPresets) ? parsed.blockPresets : []);
                    const clean = list.filter(p => p && p.name && p.config);
                    if (!clean.length) { toast(t_("invalidJsonFile") || "Invalid JSON", "er"); return; }
                    const names = new Set(blockPresetsList.map(p => p.name));
                    clean.forEach(p => {
                        const nm = names.has(p.name) ? p.name + " (imported)" : p.name;
                        names.add(nm);
                        blockPresetsList.push({ id: "preset_" + Math.random().toString(36).slice(2, 9), name: nm, isDefault: false, config: p.config });
                    });
                    await sLocal({ blockPresets: blockPresetsList });
                    loadAndRenderPresets();
                    toast(t_("presetsImported", [String(clean.length)]) || "Presets imported", "ok");
                } catch (_) {
                    toast(t_("invalidJsonFile") || "Invalid JSON", "er");
                }
            });
            input.click();
        });
        container.appendChild(impBtn);
    }

    function populateApplyDropdown() {
        const select = $("m-apply-preset");
        if (!select) return;
        
        const val = select.value;
        setSafeHTML(select, `<option value="">${t_("selectPresetToApply") || "-- Select a Preset to Apply --"}</option>`);
        blockPresetsList.forEach(p => {
            if (p) {
                const opt = document.createElement("option");
                opt.value = p.id;
                opt.textContent = p.name;
                select.appendChild(opt);
            }
        });
        select.value = val;
    }

    // Modal Helpers
    function openPresetModal(id) {
        const modal = $("add-preset-modal");
        if (!modal) return;

        const p = blockPresetsList.find(x => x.id === id);
        if (p) {
            $("p-id").value = p.id;
            $("p-preset-name").value = p.name;
            $("p-preset-name").disabled = false;
            
            const c = p.config || {};
            $("p-mode-limit").checked = !!c.timeLimitEnabled || !!c.instantBlock;
            $("p-lim").value = c.instantBlock ? 0 : Math.round((c.dailyLimitSecs || 1800)/60);
            $("p-mode-schedule").checked = !!c.scheduleEnabled;
            $("p-mode-cooldown").checked = !!c.cooldownEnabled;
            $("p-cd-wait").value = c.cooldownTimer || 10;
            $("p-cd-freq").value = normalizeCdFreq(c.cooldownFrequency);
            
            $("p-mode-session").checked = !!c.sessionLimitEnabled;
            $("p-session-limit").value = c.sessionLimitSecs ? Math.round(c.sessionLimitSecs / 60) : 5;
            $("p-session-cooldown").value = c.sessionCooldownSecs ? Math.round(c.sessionCooldownSecs / 60) : 10;
            
            $("p-redir").value = c.redirectUrl || "";

            // v10.2 新策略字段
            if ($("p-urlpaths")) $("p-urlpaths").value = Array.isArray(c.urlPaths) ? c.urlPaths.join(", ") : "";
            if ($("p-jitter")) $("p-jitter").value = Number(c.scheduleJitterMins) || 0;
            if ($("p-cd-escalate")) $("p-cd-escalate").checked = !!c.cooldownEscalate;
            if ($("p-hop-enable")) $("p-hop-enable").checked = !!c.hopGuardEnabled;
            if ($("p-hop-visits")) $("p-hop-visits").value = Number(c.hopGuardVisits) || 5;
            if ($("p-hop-window")) $("p-hop-window").value = Number(c.hopGuardWindowMins) || 10;
            if ($("p-hop-block")) $("p-hop-block").value = Number(c.hopGuardBlockMins) || 10;

            // Render schedule windows
            renderPresetSchedules(c.schedules || []);

            // Active days
            const daysGrid = $("p-days-grid");
            const activeDays = Array.isArray(c.activeDays) ? c.activeDays : [0,1,2,3,4,5,6];
            daysGrid.querySelectorAll(".p-day-cb").forEach(cb => {
                cb.checked = activeDays.includes(parseInt(cb.value));
                updateCheckboxLabelStyle(cb);
            });

            $("add-preset-modal-title").textContent = t_("editBlockPreset");
        } else {
            // New preset
            $("p-id").value = "";
            $("p-preset-name").value = "";
            $("p-preset-name").disabled = false;
            $("p-mode-limit").checked = false;
            $("p-lim").value = 30;
            $("p-mode-schedule").checked = false;
            $("p-mode-cooldown").checked = false;
            $("p-cd-wait").value = 10;
            $("p-cd-freq").value = "everyVisit";
            $("p-mode-session").checked = false;
            $("p-session-limit").value = 5;
            $("p-session-cooldown").value = 10;
            $("p-redir").value = "";

            if ($("p-urlpaths")) $("p-urlpaths").value = "";
            if ($("p-jitter")) $("p-jitter").value = 0;
            if ($("p-cd-escalate")) $("p-cd-escalate").checked = false;
            if ($("p-hop-enable")) $("p-hop-enable").checked = false;
            if ($("p-hop-visits")) $("p-hop-visits").value = 5;
            if ($("p-hop-window")) $("p-hop-window").value = 10;
            if ($("p-hop-block")) $("p-hop-block").value = 10;

            renderPresetSchedules([]);

            const daysGrid = $("p-days-grid");
            daysGrid.querySelectorAll(".p-day-cb").forEach(cb => {
                cb.checked = true;
                updateCheckboxLabelStyle(cb);
            });

            $("add-preset-modal-title").textContent = t_("createBlockPreset");
        }

        // Trigger styles/displays
        triggerModalSubSections();
        modal.classList.remove("hide");
    }

    function updateCheckboxLabelStyle(cb) {
        const lbl = cb.closest('label') || cb.parentElement;
        if (lbl) {
            lbl.style.background = cb.checked ? 'var(--accent-bg)' : '';
            lbl.style.borderColor = cb.checked ? 'var(--accent-bd)' : '';
            lbl.style.color = cb.checked ? 'var(--accent)' : '';
        }
    }

    function triggerModalSubSections() {
        $("pf-tl").style.display = $("p-mode-limit").checked ? "block" : "none";
        $("pf-sc").style.display = $("p-mode-schedule").checked ? "block" : "none";
        $("pf-cd").style.display = $("p-mode-cooldown").checked ? "block" : "none";
        $("pf-session").style.display = $("p-mode-session").checked ? "block" : "none";
    }

    function getPresetSchedules() {
        const slots = [];
        const container = $("p-schedule-slots");
        if (container) {
            container.querySelectorAll(".sched-slot").forEach(slot => {
                const start = slot.querySelector(".sched-start")?.value;
                const end = slot.querySelector(".sched-end")?.value;
                if (start && end) {
                    slots.push({ start, end });
                }
            });
        }
        return slots;
    }

    function renderPresetSchedules(schedules) {
        const container = $("p-schedule-slots");
        if (!container) return;
        setSafeHTML(container, "");

        const items = schedules.length ? schedules : [{ start: "09:00", end: "21:00" }];
        items.forEach((s, idx) => {
            const slot = document.createElement("div");
            slot.className = "sched-slot";
            slot.style.cssText = "display:flex; align-items:center; gap:8px; margin-top:8px;";
            setSafeHTML(slot, `
                <input type="time" class="inp sched-start" value="${s.start}" style="flex:1; padding:8px;" />
                <span style="color:var(--tx3)">${t_("to")}</span>
                <input type="time" class="inp sched-end" value="${s.end}" style="flex:1; padding:8px;" />
                <button class="bs btn-del-p-sched" style="padding:8px 12px; font-size:13px; color:var(--red); font-weight:bold;" aria-label="${t_("deleteTimeWindow")}">✕</button>
            `);
slot.querySelector(".btn-del-p-sched").addEventListener("click", () => {
                slot.remove();
            });
            container.appendChild(slot);
        });
    }



    // Modal save action
    async function savePreset() {
        const id = $("p-id").value;
        const name = $("p-preset-name").value.trim();
        if (!name) {
            toast(t_("presetNameRequired"), "er");
            return;
        }

        const isNew = !id;

        const schedules = getPresetSchedules();
        const activeDays = Array.from(document.querySelectorAll('.p-day-cb')).filter(cb => cb.checked).map(cb => parseInt(cb.value));
        
        const limVal = parseInt($("p-lim").value, 10);
        const dailyLimitSecs = $("p-mode-limit").checked ? limVal * 60 : 0;
        const instantBlock = $("p-mode-limit").checked && dailyLimitSecs === 0;

        const config = {
            instantBlock,
            timeLimitEnabled: $("p-mode-limit").checked && dailyLimitSecs > 0,
            dailyLimitSecs,
            scheduleEnabled: $("p-mode-schedule").checked,
            schedules,
            scheduleJitterMins: Math.max(0, Math.min(60, parseInt($("p-jitter") ? $("p-jitter").value : "0", 10) || 0)),
            cooldownEnabled: $("p-mode-cooldown").checked,
            cooldownTimer: parseInt($("p-cd-wait").value, 10) || 10,
            cooldownFrequency: $("p-cd-freq").value || "everyVisit",
            cooldownEscalate: !!($("p-cd-escalate") && $("p-cd-escalate").checked),
            sessionLimitEnabled: $("p-mode-session").checked,
            sessionLimitSecs: ($("p-mode-session").checked ? parseInt($("p-session-limit").value, 10) : 5) * 60,
            sessionCooldownSecs: ($("p-mode-session").checked ? parseInt($("p-session-cooldown").value, 10) : 10) * 60,
            activeDays: activeDays.length === 7 ? [0,1,2,3,4,5,6] : activeDays,
            redirectUrl: $("p-redir").value.trim() || null,
            // v10.2 预设也带新策略
            urlPaths: (typeof normalizeUrlPaths === "function") ? normalizeUrlPaths($("p-urlpaths") ? $("p-urlpaths").value : "") : [],
            hopGuardEnabled: !!($("p-hop-enable") && $("p-hop-enable").checked),
            hopGuardVisits: Math.max(2, parseInt($("p-hop-visits") ? $("p-hop-visits").value : "5", 10) || 5),
            hopGuardWindowMins: Math.max(1, parseInt($("p-hop-window") ? $("p-hop-window").value : "10", 10) || 10),
            hopGuardBlockMins: Math.max(1, parseInt($("p-hop-block") ? $("p-hop-block").value : "10", 10) || 10)
        };

        if (isNew) {
            const newPreset = {
                id: "preset_" + Date.now(),
                name,
                isDefault: false,
                config
            };
            blockPresetsList.push(newPreset);
        } else {
            const pIdx = blockPresetsList.findIndex(x => x.id === id);
            if (pIdx !== -1) {
                blockPresetsList[pIdx].name = name;
                blockPresetsList[pIdx].config = config;
            }
        }

        window.__editingSlotIdx = undefined;
        blockPresetsList = blockPresetsList.filter(x => x !== null);

        await sLocal({ blockPresets: blockPresetsList });
        loadAndRenderPresets();
        $("add-preset-modal").classList.add("hide");
        toast(isNew ? t_("presetCreated") : t_("presetUpdated"), "ok");
    }

    // Modal events
    function wirePresetEvents() {
        $("add-preset-modal-close")?.addEventListener("click", () => {
            window.__editingSlotIdx = undefined;
            $("add-preset-modal").classList.add("hide");
        });

        $("btn-cancel-preset")?.addEventListener("click", () => {
            window.__editingSlotIdx = undefined;
            $("add-preset-modal").classList.add("hide");
        });

        $("btn-save-preset")?.addEventListener("click", savePreset);

        // Checkbox events
        ["p-mode-limit", "p-mode-schedule", "p-mode-cooldown", "p-mode-session"].forEach(id => {
            $(id)?.addEventListener("change", triggerModalSubSections);
        });

        // Add window button
        $("add-p-sched-slot")?.addEventListener("click", () => {
            const container = $("p-schedule-slots");
            if (!container) return;
            const slot = document.createElement("div");
            slot.className = "sched-slot";
            slot.style.cssText = "display:flex; align-items:center; gap:8px; margin-top:8px;";
            setSafeHTML(slot, `
                <input type="time" class="inp sched-start" value="09:00" style="flex:1; padding:8px;" />
                <span style="color:var(--tx3)">${t_("to")}</span>
                <input type="time" class="inp sched-end" value="17:00" style="flex:1; padding:8px;" />
                <button class="bs btn-del-p-sched" style="padding:8px 12px; font-size:13px; color:var(--red); font-weight:bold;" aria-label="${t_("deleteTimeWindow")}">✕</button>
            `);
slot.querySelector(".btn-del-p-sched").addEventListener("click", () => {
                slot.remove();
            });
            container.appendChild(slot);
        });

        // Active day grid change styling
        document.querySelectorAll('.p-day-cb').forEach(cb => {
            cb.addEventListener('change', function () {
                updateCheckboxLabelStyle(this);
            });
        });

        // Apply dropdown selection in Rule Editor Modal
        const applyPresetSelect = $("m-apply-preset");
        if (applyPresetSelect) {
            applyPresetSelect.addEventListener("change", () => {
                const presetId = applyPresetSelect.value;
                if (!presetId) return;

                const p = blockPresetsList.find(x => x.id === presetId);
                if (!p) return;

                const c = p.config || {};
                
                let isTimeLimit = !!c.timeLimitEnabled || !!c.instantBlock;
                $("m-mode-limit").checked = isTimeLimit;
                $("m-lim").value = c.instantBlock ? 0 : Math.round((c.dailyLimitSecs || 1800)/60);
                
                $("m-mode-schedule").checked = !!c.scheduleEnabled;
                $("m-mode-cooldown").checked = !!c.cooldownEnabled;
                $("m-cd-wait").value = c.cooldownTimer || 10;
                $("m-cd-freq").value = normalizeCdFreq(c.cooldownFrequency);

                $("m-mode-session").checked = !!c.sessionLimitEnabled;
                $("m-session-limit").value = c.sessionLimitSecs ? Math.round(c.sessionLimitSecs / 60) : 5;
                $("m-session-cooldown").value = c.sessionCooldownSecs ? Math.round(c.sessionCooldownSecs / 60) : 10;
                
                $("cat-redir").value = c.redirectUrl || "";
                // v10.2 预设里的新策略字段也带进来
                if ($("m-urlpaths")) $("m-urlpaths").value = Array.isArray(c.urlPaths) ? c.urlPaths.join(", ") : "";
                if ($("m-jitter")) $("m-jitter").value = Number(c.scheduleJitterMins) || 0;
                if ($("m-cd-escalate")) $("m-cd-escalate").checked = !!c.cooldownEscalate;
                if ($("m-hop-enable")) $("m-hop-enable").checked = !!c.hopGuardEnabled;
                if ($("m-hop-visits")) $("m-hop-visits").value = Number(c.hopGuardVisits) || 5;
                if ($("m-hop-window")) $("m-hop-window").value = Number(c.hopGuardWindowMins) || 10;
                if ($("m-hop-block")) $("m-hop-block").value = Number(c.hopGuardBlockMins) || 10;
                if (typeof renderDayBar === "function") renderDayBar();

                // Populate schedules in the main rule modal
                if (typeof renderScheduleSlots === "function") {
                    renderScheduleSlots(c.schedules || []);
                }

                // Populate active days in the main rule modal
                const activeDays = Array.isArray(c.activeDays) ? c.activeDays : [0,1,2,3,4,5,6];
                document.querySelectorAll('.m-day-cb').forEach(cb => {
                    cb.checked = activeDays.includes(parseInt(cb.value));
                    const lbl = cb.closest('label') || cb.parentElement;
                    if (lbl) {
                        lbl.style.background = cb.checked ? 'var(--accent-bg)' : '';
                        lbl.style.borderColor = cb.checked ? 'var(--accent-bd)' : '';
                        lbl.style.color = cb.checked ? 'var(--accent)' : '';
                    }
                });

                // Update visibility of collapsible rule settings
                $("mf-tl").style.display = isTimeLimit ? "block" : "none";
                $("mf-sc").style.display = c.scheduleEnabled ? "block" : "none";
                $("mf-cd").style.display = c.cooldownEnabled ? "block" : "none";
                $("mf-session").style.display = c.sessionLimitEnabled ? "block" : "none";

                toast(t_("appliedPreset", [p.name]), "ok");
            });
        }
    }



    // --- Init ---
    function init() {
        wirePresetEvents();
        loadAndRenderPresets();
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", init);
    } else {
        setTimeout(init, 300);
    }
})();

// =====================================================================
// v10.2 — 快速工具：批量加规则 / 模式卡 / 类别级规则 / 内容层 / 解锁设置
// 全部挂在同一个模块作用域里，复用 rules / saveRulesAndSync / loadRules。
// =====================================================================

function dashboardClockTs(hour, dayOffset) {
    const d = new Date();
    d.setDate(d.getDate() + (dayOffset || 0));
    d.setHours(hour, 0, 0, 0);
    return d.getTime();
}

function dashboardExpiryTs(choice) {
    if (choice === "1h") return Date.now() + 3600000;
    if (choice === "tonight") return Date.now() < dashboardClockTs(23) ? dashboardClockTs(23) : dashboardClockTs(23, 1);
    if (choice === "tomorrow") return dashboardClockTs(8, 1);
    return 0;
}

// 24 小时条：红色 = 拦截时段，蓝色 = 可访问（由「开放时段」推出来的补集也画在这）
function renderDayBar() {
    const wrap = document.getElementById("m-day-bar");
    if (!wrap) return;
    const slots = (typeof getSlots === "function") ? getSlots() : [];
    const H = 1440;
    const marks = new Array(H).fill(0);
    slots.forEach(s => {
        const [sh, sm] = String(s.start || "00:00").split(":").map(Number);
        const [eh, em] = String(s.end || "00:00").split(":").map(Number);
        const a = sh * 60 + (sm || 0);
        const b = eh * 60 + (em || 0);
        if (a === b) return;
        if (a < b) { for (let i = a; i < b && i < H; i++) marks[i] = 1; }
        else { for (let i = a; i < H; i++) marks[i] = 1; for (let i = 0; i < b; i++) marks[i] = 1; }
    });
    let html = '<div style="display:flex; gap:1px; height:14px; border-radius:6px; overflow:hidden;">';
    for (let i = 0; i < 96; i++) {
        const blocked = marks[i * 15] === 1 || marks[Math.min(H - 1, i * 15 + 7)] === 1;
        html += '<div style="flex:1; background:' + (blocked ? 'var(--red)' : 'var(--accent)') + '; opacity:' + (blocked ? '.75' : '.35') + ';"></div>';
    }
    html += '</div><div style="display:flex; justify-content:space-between; font-size:10px; color:var(--tx3); margin-top:4px; font-weight:700;"><span>00</span><span>06</span><span>12</span><span>18</span><span>24</span></div>';
    setSafeHTML(wrap, html);
}

(function initQuickTools() {
    "use strict";

    const $ = (id) => document.getElementById(id);

    // 七种「模式」= 批量加规则 / 模式卡共用的配方
    const MODES = {
        instant: () => ({ instantBlock: true }),
        limit30: () => ({ timeLimitEnabled: true, dailyLimitSecs: 1800 }),
        scheduleNight: () => ({ scheduleEnabled: true, schedules: [{ start: "22:00", end: "23:59" }], scheduleJitterMins: 10 }),
        cooldown: () => ({ cooldownEnabled: true, cooldownTimer: 10, cooldownFrequency: "everyVisit", cooldownEscalate: true }),
        session: () => ({ sessionLimitEnabled: true, sessionLimitSecs: 300, sessionCooldownSecs: 600 }),
        temp1h: () => ({ instantBlock: true, expiresAt: Date.now() + 3600000 }),
        hop: () => ({ hopGuardEnabled: true, hopGuardVisits: 5, hopGuardWindowMins: 10, hopGuardBlockMins: 10 }),
        feed: () => ({ instantBlock: true, urlPaths: ["/"] })
    };

    const newRuleFor = (domain, cfg) => Object.assign({
        id: uid(),
        domain: domain,
        category: (typeof getEffectiveCat === "function" ? (getEffectiveCat(domain).cat || "distraction") : "distraction"),
        redirectUrl: null,
        instantBlock: false,
        timeLimitEnabled: false,
        dailyLimitSecs: 0,
        scheduleEnabled: false,
        schedules: [],
        scheduleJitterMins: 0,
        sessionLimitEnabled: false,
        sessionLimitSecs: 300,
        sessionCooldownSecs: 600,
        cooldownEnabled: false,
        cooldownTimer: 10,
        cooldownFrequency: "everyVisit",
        cooldownEscalate: false,
        hopGuardEnabled: false,
        hopGuardVisits: 5,
        hopGuardWindowMins: 10,
        hopGuardBlockMins: 10,
        urlPaths: [],
        expiresAt: 0,
        paused: false,
        activeDays: null
    }, cfg || {});

    // ── 1) 批量加域名 ──────────────────────────────────────────────
    function parseBatchDomains(text) {
        return String(text || "")
            .split(/[\s,;，、]+/)
            .map(d => sanitizeDomain(d))
            .filter(Boolean);
    }

    async function runBatchAdd() {
        const raw = $("batch-domains") ? $("batch-domains").value : "";
        const doms = Array.from(new Set(parseBatchDomains(raw)));
        if (!doms.length) return toast(t_("enterDomain") || "Enter a domain", "er");
        if (!await promptPinIfEnabled("lockRules")) return;

        const modeKey = $("batch-mode") ? $("batch-mode").value : "instant";
        const cfg = (MODES[modeKey] || MODES.instant)();
        const existing = new Set(rules.map(r => String(r.domain || "").toLowerCase()));
        const added = [];
        const skipped = [];
        doms.forEach(d => {
            if (existing.has(d)) { skipped.push(d); return; }
            rules.push(newRuleFor(d, cfg));
            added.push(d);
        });
        if (!added.length) {
            toast(t_("batchNothingAdded") || "Those domains already have rules", "er");
            updateBatchPreview();
            return;
        }
        await saveRulesAndSync(rules);
        await msg("TRIGGER_DNR_UPDATE");
        await loadRules();
        if ($("batch-domains")) $("batch-domains").value = "";
        updateBatchPreview();
        toast((t_("batchAdded", [String(added.length)]) || "Added {n} rules") + (skipped.length ? " · " + (t_("batchSkipped", [String(skipped.length)]) || "skipped {n}") : ""), "ok");
    }

    // 输入时就告诉你：这些域名现在会被哪条规则命中（最具体优先）
    function updateBatchPreview() {
        const out = $("batch-preview");
        if (!out) return;
        const doms = parseBatchDomains($("batch-domains") ? $("batch-domains").value : "");
        if (!doms.length) { setSafeHTML(out, ""); return; }
        const existing = new Set(rules.map(r => String(r.domain || "").toLowerCase()));
        let willAdd = 0, willHit = 0;
        doms.forEach(d => {
            if (existing.has(d)) { willHit++; return; }
            const hit = (typeof resolveRuleForHostLocal === "function") ? resolveRuleForHostLocal(d, rules, allowList) : null;
            if (hit) willHit++; else willAdd++;
        });
        setSafeHTML(out, escHTML(t_("batchPreview", [String(willAdd), String(willHit)]) || "{new} new · {existing} already covered"));
    }

    // 弹窗/仪表盘共用的「谁管这个主机」查询（allowList 优先，最具体优先）
    function resolveRuleForHostLocal(host, ruleList, allow) {
        const h = String(host || "").toLowerCase().trim();
        if (!h) return null;
        if ((allow || []).some(p => domainMatches(p, h))) return null;
        const keys = (ruleList || []).filter(r => r && r.domain && !r.paused).map(r => String(r.domain).toLowerCase());
        const key = keys.length ? findMatchingPattern(h, keys) : null;
        return key || null;
    }

    // ── 2) 模式卡：点一下就把弹窗里那堆字段配好 ────────────────────
    function applyCfgToForm(cfg) {
        const c = cfg || {};
        const isLimit = !!c.timeLimitEnabled || !!c.instantBlock;
        if ($("m-mode-limit")) $("m-mode-limit").checked = isLimit;
        if ($("m-lim")) $("m-lim").value = c.instantBlock ? 0 : Math.round((Number(c.dailyLimitSecs) || 1800) / 60);
        if ($("m-mode-schedule")) $("m-mode-schedule").checked = !!c.scheduleEnabled;
        if ($("m-mode-cooldown")) $("m-mode-cooldown").checked = !!c.cooldownEnabled;
        if ($("m-mode-session")) $("m-mode-session").checked = !!c.sessionLimitEnabled;
        if ($("m-cd-wait")) $("m-cd-wait").value = Number(c.cooldownTimer) || 10;
        if ($("m-cd-freq")) $("m-cd-freq").value = normalizeCdFreq(c.cooldownFrequency);
        if ($("m-session-limit")) $("m-session-limit").value = c.sessionLimitSecs ? Math.round(c.sessionLimitSecs / 60) : 5;
        if ($("m-session-cooldown")) $("m-session-cooldown").value = c.sessionCooldownSecs ? Math.round(c.sessionCooldownSecs / 60) : 10;
        if ($("m-urlpaths")) $("m-urlpaths").value = Array.isArray(c.urlPaths) ? c.urlPaths.join(", ") : "";
        if ($("m-jitter")) $("m-jitter").value = Number(c.scheduleJitterMins) || 0;
        if ($("m-cd-escalate")) $("m-cd-escalate").checked = !!c.cooldownEscalate;
        if ($("m-hop-enable")) $("m-hop-enable").checked = !!c.hopGuardEnabled;
        if ($("m-hop-visits")) $("m-hop-visits").value = Number(c.hopGuardVisits) || 5;
        if ($("m-hop-window")) $("m-hop-window").value = Number(c.hopGuardWindowMins) || 10;
        if ($("m-hop-block")) $("m-hop-block").value = Number(c.hopGuardBlockMins) || 10;
        if ($("m-expires")) $("m-expires").value = c.expiresAt ? "keep" : "0";
        if (typeof renderScheduleSlots === "function") renderScheduleSlots(c.schedules || []);
        ["mf-tl", "mf-sc", "mf-cd", "mf-session"].forEach(id => {
            const el = $(id);
            if (!el) return;
            const map = { "mf-tl": isLimit, "mf-sc": !!c.scheduleEnabled, "mf-cd": !!c.cooldownEnabled, "mf-session": !!c.sessionLimitEnabled };
            el.style.display = map[id] ? "block" : "none";
        });
        renderDayBar();
    }

    function clearForm() {
        applyCfgToForm({});
        if ($("m-urlpaths")) $("m-urlpaths").value = "";
        if ($("m-hop-enable")) $("m-hop-enable").checked = false;
        if ($("m-cd-escalate")) $("m-cd-escalate").checked = false;
        if ($("m-jitter")) $("m-jitter").value = 0;
        if ($("m-paused")) $("m-paused").checked = false;
        renderDayBar();
    }

    function wireModeCards() {
        document.querySelectorAll(".mode-card").forEach(btn => {
            btn.addEventListener("click", () => {
                const key = btn.getAttribute("data-mode");
                if (key === "reset") { clearForm(); return; }
                const cfg = (MODES[key] || MODES.instant)();
                applyCfgToForm(cfg);
                toast(t_("modeApplied") || "Mode applied — check the fields below", "ok");
            });
        });
    }

    // ── 3) 开放时段 → 拦截时段（补集） ─────────────────────────────
    function allowToBlocked() {
        const a = $("m-allow-start") ? $("m-allow-start").value : "";
        const b = $("m-allow-end") ? $("m-allow-end").value : "";
        if (!a || !b) return;
        const toMin = (s) => { const [h, m] = String(s).split(":").map(Number); return h * 60 + (m || 0); };
        const fromMin = (v) => String(Math.floor(v / 60)).padStart(2, "0") + ":" + String(v % 60).padStart(2, "0");
        const start = toMin(a), end = toMin(b);
        const slots = [];
        if (start === end) {
            // 全天开放 → 不拦
        } else if (start < end) {
            if (start > 0) slots.push({ start: "00:00", end: fromMin(start) });
            if (end < 1440) slots.push({ start: fromMin(end), end: "00:00" });
        } else {
            slots.push({ start: fromMin(end), end: fromMin(start) });
        }
        if ($("m-mode-schedule")) $("m-mode-schedule").checked = true;
        if ($("mf-sc")) $("mf-sc").style.display = "block";
        renderScheduleSlots(slots);
        renderDayBar();
        toast(t_("allowWindowFilled") || "Blocked windows filled in", "ok");
    }

    // ── 4) 类别级规则 ─────────────────────────────────────────────
    async function loadCategoryRules() {
        const res = await gLocal(["categoryRules"]);
        const list = res.categoryRules || [];
        const wrap = $("category-rules-list");
        if (!wrap) return;
        if (!list.length) {
            setSafeHTML(wrap, '<div class="tdesc">' + escHTML(t_("noCategoryRules") || "No category rules yet.") + '</div>');
        } else {
            setSafeHTML(wrap, list.map((cr, i) => {
                let count = 0;
                try { count = domainsForCategory(cr.category, siteCategories, hiddenDefaultSites).length; } catch (_) { count = 0; }
                return `<div style="display:flex; align-items:center; gap:10px; background:var(--bg3); border:1px solid var(--bd); border-left:3px solid ${catColor(cr.category)}; border-radius:10px; padding:8px 12px;">
                    <span style="display:inline-flex; align-items:center; gap:8px; font-weight:800; font-size:13px;"><span style="width:10px;height:10px;border-radius:50%;background:${catColor(cr.category)};box-shadow:0 0 0 3px ${catTint(catColor(cr.category), 0.14)};flex:0 0 auto;"></span>${escHTML(getCatLabel(cr.category))}</span>
                    <span style="font-size:12px; color:var(--tx2);">${escHTML(ruleMode(cr))}</span>
                    <span style="font-size:11px; color:var(--tx3); margin-left:auto;">${count} ${escHTML(t_("domainsShort") || "domains")}</span>
                    <button class="bs cat-rule-toggle" data-i="${i}" style="padding:4px 10px; font-size:11px;">${cr.enabled === false ? "▶" : "⏸"}</button>
                    <button class="bs-danger cat-rule-del" data-i="${i}" style="padding:4px 10px; font-size:11px;">✕</button>
                </div>`;
            }).join(""));
            wrap.querySelectorAll(".cat-rule-del").forEach(btn => btn.addEventListener("click", async () => {
                const idx = parseInt(btn.getAttribute("data-i"), 10);
                const r2 = await gLocal(["categoryRules"]);
                const arr = (r2.categoryRules || []).filter((_, i) => i !== idx);
                await sLocal({ categoryRules: arr });
                await msg("TRIGGER_DNR_UPDATE");
                loadCategoryRules();
                toast(t_("removed") || "Removed", "ok");
            }));
            wrap.querySelectorAll(".cat-rule-toggle").forEach(btn => btn.addEventListener("click", async () => {
                const idx = parseInt(btn.getAttribute("data-i"), 10);
                const r2 = await gLocal(["categoryRules"]);
                const arr = r2.categoryRules || [];
                if (!arr[idx]) return;
                arr[idx].enabled = arr[idx].enabled === false;
                await sLocal({ categoryRules: arr });
                await msg("TRIGGER_DNR_UPDATE");
                loadCategoryRules();
            }));
        }
    }

    async function addCategoryRule() {
        const cat = $("cat-rule-category") ? $("cat-rule-category").value : "";
        if (!cat) return;
        const modeKey = $("cat-rule-mode") ? $("cat-rule-mode").value : "instant";
        const cfg = (MODES[modeKey] || MODES.instant)();
        const res = await gLocal(["categoryRules"]);
        const arr = res.categoryRules || [];
        // 同一类别重复添加没有意义，而且会让同域名展开出两条同 id 的 DNR 规则
        if (arr.some(r => r && r.category === cat)) {
            toast(t_("categoryRuleExists") || "This category already has a rule", "warn");
            return;
        }
        arr.push(Object.assign({
            id: uid(),
            category: cat,
            enabled: true
        }, cfg));
        await sLocal({ categoryRules: arr });
        await msg("TRIGGER_DNR_UPDATE");
        loadCategoryRules();
        toast(t_("categoryRuleAdded") || "Category rule added", "ok");
    }

    // 原生 select 没法给单个选项上色，用旁边一枚色点把当前分类的颜色带出来。
    function syncCatColorDot(sel, dot) {
        if (!sel || !dot) return;
        const paint = () => {
            const color = (typeof catColor === "function" ? catColor(sel.value) : "#94A3B8");
            dot.style.background = color;
            dot.style.boxShadow = `0 0 0 3px ${catTint(color, 0.16)}`;
        };
        paint();
        if (sel.dataset.colorBound !== "1") {
            sel.dataset.colorBound = "1";
            sel.addEventListener("change", paint);
        }
    }

    function fillCategorySelect() {
        const sel = $("cat-rule-category");
        if (!sel) return;
        const cats = (typeof allCats === "function" ? allCats() : null) || DEFAULT_CATS;
        setSafeHTML(sel, cats.map(c => `<option value="${escHTML(c)}">${escHTML(getCatLabel(c))}</option>`).join(""));
        syncCatColorDot(sel, $("cat-rule-category-dot"));
    }

    // ── 7) Top Sites 一键拦（不需要开弹窗填表） ─────────────────────
    window.ffQuickBlockDomain = async function (domain) {
        if (!domain) return;
        if (!await promptPinIfEnabled("lockRules")) return;
        const dom = sanitizeDomain(domain);
        const existingIdx = rules.findIndex(r => String(r.domain || "").toLowerCase() === dom);
        if (existingIdx >= 0) {
            toast(t_("ruleExistsOpened") || "Rule already exists — opened it", "ok");
            openModal(rules[existingIdx].id);
            return;
        }
        rules.push(newRuleFor(dom, { instantBlock: true }));
        await saveRulesAndSync(rules);
        await msg("TRIGGER_DNR_UPDATE");
        await loadRules();
        toast(t_("quickBlocked", [dom]) || "Blocked {d}", "ok");
    };

    function init() {
        wireModeCards();
        fillCategorySelect();
        syncCatColorDot($("mon-cat"), $("mon-cat-dot"));
        loadCategoryRules();

        const batchInput = $("batch-domains");
        if (batchInput) {
            batchInput.addEventListener("input", updateBatchPreview);
            batchInput.addEventListener("blur", updateBatchPreview);
        }
        $("btn-batch-add")?.addEventListener("click", runBatchAdd);
        $("btn-add-cat-rule")?.addEventListener("click", addCategoryRule);
        $("btn-allow-to-block")?.addEventListener("click", allowToBlocked);
        $("add-sched-slot")?.addEventListener("click", () => setTimeout(renderDayBar, 0));

        // 模式卡 / 预设都会改时段槽，改完把 24h 条重画一次
        document.addEventListener("click", (evt) => {
            if (evt.target.closest && (evt.target.closest("#btn-add-block") || evt.target.closest(".rm-slot"))) {
                setTimeout(renderDayBar, 0);
            }
        });
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", init);
    } else {
        setTimeout(init, 300);
    }
})();

// =====================================================================
// 规则引擎（v2）仪表盘界面 —— 锁定 → 规则 面板里的「规则引擎」卡
//   契约：docs/rule-engine-contract.md / docs/rule-engine-host-protocol.md
//   判定只走 rule-time 的 evaluateTimeLayer / rule-summary 的展示模型；
//   本文件不重新实现时间语义，只做卡片、弹窗、消息与刷新。
// =====================================================================
(function ffEngineRulesUI() {
    "use strict";
    if (window.FFEngineRules) return;

    var PROTOCOL = window.ENGINE_PROTOCOL || {
        ACTIVE: "ENGINE_ACTIVE",
        RULES_LIST: "ENGINE_RULES_LIST",
        RULE_SAVE: "ENGINE_RULE_SAVE",
        RULE_DELETE: "ENGINE_RULE_DELETE",
        RULE_TOGGLE: "ENGINE_RULE_TOGGLE",
        RULE_AUTH: "ENGINE_RULE_AUTH",
        LOG_GET: "ENGINE_LOG_GET",
        LOCK_NOW: "ENGINE_LOCK_NOW"
    };
    // 阶段 1：ENFORCED 已删除，改每条规则自带的「突破限制」三档。
    // 字段名 / 语义见 docs/lock-redesign-phase1.md §1.1，不得改名。
    var OVERRIDE_MODES = ["open", "reason", "locked"];
    var TIME_MODELS = ["BLACKLIST", "WHITELIST", "PERIODIC"];
    // 阶段 2：5 类锁定。字段名以 docs/lock-redesign-phase2.md §1 为准。
    // lockType 空 = 阶段 1 旧行为（按 timeModel + segments 判定），不能迁移 / 改写。
    var LOCK_TYPES = ["POMODORO", "GATE", "SCHEDULE", "TIMED", "LIMIT", "CONTENT"];
    var CARD_ID = "engine-rules-card";

    var state = {
        rules: [],
        rawById: {},
        times: {},
        summaries: {},
        usage: {},
        runtime: {},
        grants: [],
        statuses: {},
        localDate: "",
        now: Date.now(),
        tz: undefined,
        clock: null,
        seq: 0,
        loading: false,
        pending: false,
        loaded: false,
        source: "local",
        modalExisting: null,
        modalLockType: "SCHEDULE",
        modalTypeCfg: {},
        modalSegs: [],
        modalScheduleDirection: "lock",
        modalTargets: { block: [], allow: [] },
        calDrag: null,
        authRuleId: "",
        authResolve: null,
        suppressStorageUntil: 0,
        debounce: null
    };

    // ── 文案：优先语言包，缺键时用中文兜底（语言包由 Lead 统一补键）──
    function trans(key, subs) {
        try {
            if (typeof t_ === "function") return t_(key, subs);
        } catch (_) {}
        return "";
    }
    function ET(key, fallback, subs) {
        var v = trans(key, subs);
        if (v && v !== key) return v;
        var s = fallback == null ? "" : String(fallback);
        var arr = subs == null ? [] : (Array.isArray(subs) ? subs : [subs]);
        arr.forEach(function (x, i) { s = s.split("{" + i + "}").join(String(x)); });
        return s;
    }
    function E(key, fallback) { return ET(key, fallback, []); }

    // buildRuleSummary 的 opts.t：缺键返回空串，让 rule-summary 用自己的中文模板兜底
    function summaryText(key, subs) {
        var v = trans(key, subs);
        return (v && v !== key) ? v : "";
    }

    function esc(v) {
        try {
            if (typeof escHTML === "function") return escHTML(v == null ? "" : String(v));
        } catch (_) {}
        return String(v == null ? "" : v).replace(/[&<>'"]/g, function (c) {
            return { "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" }[c];
        });
    }
    function icon(name, size) {
        try {
            if (window.FlowIcons && typeof window.FlowIcons.get === "function") {
                return window.FlowIcons.get(name, { size: size || 14 });
            }
        } catch (_) {}
        return "";
    }
    function clampInt(v, lo, hi, dflt) {
        var n = parseInt(v, 10);
        if (!isFinite(n)) return dflt;
        return Math.max(lo, Math.min(hi, n));
    }

    // ── 突破限制三档（open / reason / locked）──────────────────────────
    function normalizeOverrideMode(m) {
        var v = String(m == null ? "" : m).toLowerCase();
        return OVERRIDE_MODES.indexOf(v) >= 0 ? v : "open";
    }
    function overrideModeOf(rule) {
        // 旧数据兜底：normalizeRule 已经迁移过；这里只防「未迁移快照」。
        if (rule && rule.overrideConfig && rule.overrideConfig.mode) {
            return normalizeOverrideMode(rule.overrideConfig.mode);
        }
        if (rule && rule.enforcement === "ENFORCED") return "locked";
        var a = (rule && rule.actionConfig) || {};
        if (a.requireReason === true) return "reason";
        if (a.skipNormalBlock && a.skipNormalBlock.allowed === false) return "locked";
        return "open";
    }
    function overrideReasonMinChars(rule) {
        var cfg = (rule && rule.overrideConfig) || {};
        if (cfg.reasonMinChars != null) return clampInt(cfg.reasonMinChars, 0, 500, 0);
        var a = (rule && rule.actionConfig) || {};
        return clampInt(a.reasonMinChars, 0, 500, 0);
    }
    function overrideBadgeText(mode) {
        if (mode === "locked") return E("engineBadgeLocked", "不可突破");
        if (mode === "reason") return E("engineBadgeReason", "需原因");
        return E("engineBadgeOpen", "可突破");
    }
    function overrideModeLabel(mode) {
        if (mode === "locked") return E("engineOverrideLocked", "不可突破");
        if (mode === "reason") return E("engineOverrideReason", "需原因");
        return E("engineOverrideOpen", "可突破");
    }
    function overrideStrengthText(rule) {
        var mode = overrideModeOf(rule);
        if (mode === "locked") return E("engineAnatomyLocked", "不可突破 · 关闭需密码");
        if (mode === "reason") return E("engineAnatomyReasonMode", "需原因 · 关闭不要密码");
        return E("engineAnatomyOpen", "可突破 · 关闭不要密码");
    }
    function stricterOverrideMode(a, b) {
        var rank = { "": 0, open: 1, reason: 2, locked: 3 };
        return (rank[b] || 0) > (rank[a] || 0) ? b : a;
    }
    function selectedOverrideMode() {
        var el = document.querySelector('input[name="eng-override-mode"]:checked');
        return normalizeOverrideMode(el && el.value);
    }
    function libsReady() {
        return typeof window.normalizeRule === "function" &&
            typeof window.evaluateTimeLayer === "function" &&
            typeof window.buildRuleSummary === "function" &&
            typeof window.buildTimelineModel === "function";
    }
    function engineLibMissingText() { return E("engineLibMissing", "规则模块未加载，请刷新页面"); }
    // RULES_LIST.runtime 是 { [ruleId]: { limitSecs, limitDate, gateOpens, gateDate, timedUntil } }；
    // 时间层按 "limit_" / "gate_" / "timed_" + ruleId 读运行态。
    function runtimeForKey(key) {
        var s = String(key == null ? "" : key);
        var pref = s.indexOf("limit_") === 0 ? "limit_"
            : s.indexOf("gate_") === 0 ? "gate_"
                : s.indexOf("timed_") === 0 ? "timed_" : "";
        if (!pref) return null;
        var entry = (state.runtime || {})[s.slice(pref.length)];
        if (!entry || typeof entry !== "object") return null;
        if (pref === "limit_") return { date: entry.limitDate || "", secs: Number(entry.limitSecs) || 0 };
        if (pref === "gate_") return { date: entry.gateDate || "", count: Number(entry.gateOpens) || 0 };
        return { until: Number(entry.timedUntil) || 0 };
    }
    function runtimeOfRule(rule) {
        return (rule && state.runtime && state.runtime[rule.id]) || {};
    }
    function ruleByIdInState(id) {
        for (var i = 0; i < state.rules.length; i++) {
            if (String(state.rules[i].id) === String(id)) return state.rules[i];
        }
        return null;
    }
    // 闸门等待秒数：第 n 次打开 = base + inc*(n-1)，多规则取最大。
    function gateWaitSecondsFor(rule) {
        var cfg = lockTypeCfg(rule, "GATE");
        var base = clampInt(cfg.seconds, 1, 3600, 10);
        var inc = clampInt(cfg.incrementSeconds, 0, 600, 0);
        var opens = Math.max(1, Number(runtimeOfRule(rule).gateOpens) || 1);
        return Math.max(base + inc * (opens - 1), base);
    }
    function limitUsageMinsFor(rule) {
        return Math.floor((Number(runtimeOfRule(rule).limitSecs) || 0) / 60);
    }
    function makeClock() {
        if (typeof window.createClock !== "function") return null;
        var tz = "";
        try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch (_) {}
        state.tz = tz || undefined;
        return window.createClock({
            now: function () { return Date.now(); },
            timezone: function () { return tz || undefined; },
            anomaly: function () { return null; },
            runtime: runtimeForKey
        });
    }
    function fmtClock(ts) {
        try {
            if (window.formatClock) return window.formatClock(ts, state.tz) || "";
        } catch (_) {}
        return "";
    }
    function fmtDur(ms) {
        try {
            if (window.formatDuration) return window.formatDuration(ms) || "";
        } catch (_) {}
        return "";
    }
    function isEngineV2(raw) {
        try {
            if (typeof window.isEngineV2Rule === "function") return window.isEngineV2Rule(raw);
        } catch (_) {}
        return !!(raw && ["timeModel", "segments", "overrideConfig", "enforcement", "unlockConfig", "actionConfig",
            "protectionConfig", "logConfig", "exceptions"].some(function (k) {
            return Object.prototype.hasOwnProperty.call(raw, k);
        }));
    }
    function periodSegmentOf(rule) {
        var segs = (rule && rule.segments) || [];
        for (var i = 0; i < segs.length; i++) {
            if (segs[i] && segs[i].kind === "periodic") return segs[i];
        }
        return null;
    }
    function targetLabel(t) {
        if (!t) return "";
        if (typeof t === "string") return t;
        var v = String(t.label || t.value || "");
        if (t.kind === "domain" && v === "*.*") return v + " (" + E("engineAllWeb", "全网") + ")";
        if (t.kind === "file") return "file:" + v;
        return v;
    }
    function statusClassOf(statusKey) {
        if (statusKey === "ruleSummaryStatusBlocking") return "st-block";
        if (statusKey === "ruleSummaryStatusAllowing") return "st-allow";
        return "st-inactive";
    }
    function localizeState(st) {
        var s = String(st || "").toUpperCase();
        if (s === "BLOCK") return E("engineStatusBlocking", "拦截中");
        if (s === "ALLOW") return E("engineStatusAllowing", "放行中");
        if (s === "INACTIVE") return E("engineStatusInactive", "未生效");
        return st ? String(st) : "—";
    }

    // ── 锁定类型（阶段 2）────────────────────────────────────────────
    function lockTypeOf(rule) {
        var t = String((rule && rule.lockType) || "").toUpperCase();
        return LOCK_TYPES.indexOf(t) >= 0 ? t : "";
    }
    function lockTypeLabel(t) {
        if (t === "POMODORO") return E("engineLockTypePomodoro", "番茄钟");
        if (t === "GATE") return E("engineLockTypeGate", "倒计时");
        if (t === "SCHEDULE") return E("engineLockTypeSchedule", "计划锁定");
        if (t === "TIMED") return E("engineLockTypeTimed", "锁定倒计时");
        if (t === "LIMIT") return E("engineLockTypeLimit", "限定时间");
        if (t === "CONTENT") return E("engineLockTypeContent", "内容屏蔽");
        return "";
    }
    function lockTypeDesc(t) {
        if (t === "POMODORO") return E("engineLockTypePomodoroDesc", "每 X 分钟里可先玩 Y 分钟，其余时间拦截；按每天起点循环。");
        if (t === "GATE") return E("engineLockTypeGateDesc", "每次打开先等几秒才出现「继续」；等够时间就放行，所以没有解锁 / 突破设置。");
        if (t === "SCHEDULE") return E("engineLockTypeScheduleDesc", "在周历上拖选时段：锁定选中时段，或只放行选中时段。");
        if (t === "TIMED") return E("engineLockTypeTimedDesc", "每天固定时刻锁一段时间；规则卡上也可以随时点「立即锁定」。");
        if (t === "LIMIT") return E("engineLockTypeLimitDesc", "每天累计使用到上限就锁到次日 00:00；只算网站在前台可见的时间。");
        if (t === "CONTENT") return E("engineLockTypeContentDesc", "不拦页面：按关键词隐藏卡片；无限流滚到上限就停住。当天额度按站累计，刷新不清零。");
        return E("engineLockTypeLegacyDesc", "旧规则沿用原来的判断方式；改选新类型会替换掉旧的时段 / 周期设置。");
    }
    function legacyModelLabel(rule) {
        var m = String((rule && rule.timeModel) || "BLACKLIST").toUpperCase();
        if (m === "WHITELIST") return E("engineLegacyWhitelist", "时段放行（旧）");
        if (m === "PERIODIC") return E("engineLegacyPeriodic", "番茄钟（旧）");
        return E("engineLegacyBlacklist", "时段拦截（旧）");
    }
    // 闸门「重新计时方式」：every（旧行为）/ stay / once。
    function gateReopenOf(v) {
        return v === "stay" || v === "once" ? v : "every";
    }
    function gateReopenShort(v) {
        if (v === "stay") return E("engineGateReopenShortStay", "离开网站后重新计时");
        if (v === "once") return E("engineGateReopenShortOnce", "每个网站每天只拦一次");
        return E("engineGateReopenShortEvery", "每次新开标签页都重新计时");
    }
    function lockTypeCfg(rule, t) {
        var cfg = {};
        if (t === "POMODORO") {
            cfg = Object.assign({ periodMins: 30, allowMins: 5, startAt: "00:00" }, (rule && rule.pomodoro) || {});
        } else if (t === "GATE") {
            cfg = Object.assign({
                seconds: 10, incrementSeconds: 5, showDigits: true,
                // 新建规则默认「离开网站后重新计时」；老规则缺字段保持旧行为 every。
                reopen: rule ? "every" : "stay"
            }, (rule && rule.gate) || {});
            cfg.reopen = gateReopenOf(cfg.reopen);
        } else if (t === "SCHEDULE") {
            var dir = (rule && rule.schedule && rule.schedule.direction) || (rule && rule.timeModel === "WHITELIST" ? "allow" : "lock");
            cfg = { direction: dir === "allow" ? "allow" : "lock" };
        } else if (t === "TIMED") {
            cfg = Object.assign({ scheduled: true, startAt: "22:00", durationMins: 60, days: null }, (rule && rule.timed) || {});
            if (cfg.scheduled == null) cfg.scheduled = true;
            if (!Array.isArray(cfg.days) || !cfg.days.length) cfg.days = null;
        } else if (t === "LIMIT") {
            cfg = Object.assign({ dailyMins: 60 }, (rule && rule.limit) || {});
        } else if (t === "CONTENT") {
            var cc = (rule && rule.content) || {};
            var csf = cc.scrollFriction || {};
            var csScreens = clampInt(csf.screens, 1, 50, 3);
            cfg = {
                keywords: Array.isArray(cc.keywords) ? cc.keywords.slice() : [],
                scrollEnabled: csf.enabled === true,
                screens: csScreens,
                dailyScreens: clampInt(csf.dailyScreens, 0, 10000, csScreens * 5),
                dailyLoads: clampInt(csf.dailyLoads, 0, 10000, 0)
            };
        }
        return cfg;
    }
    // 卡片 / 验证弹窗共用的「类型摘要」；字段缺失时给安全默认值。
    function typeSummaryText(rule) {
        var t = lockTypeOf(rule);
        var cfg = lockTypeCfg(rule, t);
        if (t === "POMODORO") {
            return ET("engineTypeSummaryPomodoro", "每 {0} 分钟可用 {1} 分钟（起点 {2}）",
                [clampInt(cfg.periodMins, 5, 1440, 30), clampInt(cfg.allowMins, 1, 1439, 5), cfg.startAt || "00:00"]);
        }
        if (t === "GATE") {
            var base = clampInt(cfg.seconds, 1, 3600, 10);
            var inc = clampInt(cfg.incrementSeconds, 0, 600, 0);
            var gateText = inc > 0
                ? ET("engineTypeSummaryGateInc", "每次打开等 {0} 秒（每次 +{1} 秒）", [base, inc])
                : ET("engineTypeSummaryGate", "每次打开等 {0} 秒", [base]);
            var gMode = gateReopenOf(cfg.reopen);
            if (gMode !== "every") gateText += "（" + gateReopenShort(gMode) + "）";
            return gateText;
        }
        if (t === "SCHEDULE") {
            var segs = (rule && rule.segments || []).filter(function (s) { return s && s.kind === "daily"; });
            return ET("engineTypeSummarySchedule", "周历 {0} 段，{1}选中时段",
                [segs.length, cfg.direction === "allow" ? E("engineScheduleAllowShort", "只放行") : E("engineScheduleLockShort", "锁定")]);
        }
        if (t === "TIMED") {
            if (cfg.scheduled === false) {
                return ET("engineTypeSummaryTimedManual", "手动「立即锁定」{0} 分钟",
                    [clampInt(cfg.durationMins, 1, 1440, 60)]);
            }
            return ET("engineTypeSummaryTimed", "每天 {0} 锁 {1} 分钟（可立即锁定）",
                [cfg.startAt || "22:00", clampInt(cfg.durationMins, 1, 1440, 60)]);
        }
        if (t === "LIMIT") {
            return ET("engineTypeSummaryLimit", "每天可用 {0} 分钟，超出锁到次日",
                [clampInt(cfg.dailyMins, 1, 1440, 60)]);
        }
        if (t === "CONTENT") {
            var kwCount = Array.isArray(cfg.keywords) ? cfg.keywords.length : 0;
            var parts = [];
            if (kwCount) parts.push(ET("engineTypeSummaryContentKw", "隐藏 {0} 组关键词卡片", [kwCount]));
            if (cfg.scrollEnabled) {
                parts.push(ET("engineTypeSummaryContentScroll", "滚 {0} 屏停住", [cfg.screens]));
                if (Number(cfg.dailyScreens) > 0) {
                    parts.push(ET("engineTypeSummaryContentDaily", "每天 {0} 屏", [cfg.dailyScreens]));
                }
                if (Number(cfg.dailyLoads) > 0) {
                    parts.push(ET("engineTypeSummaryContentLoads", "每天 {0} 次", [cfg.dailyLoads]));
                }
            }
            return parts.join(" · ") || E("engineTypeSummaryContentEmpty", "未设置内容策略");
        }
        return "";
    }
    function timedLockUntil(rule) {
        var until = Number(runtimeOfRule(rule).timedUntil) || 0;
        return until > state.now ? until : 0;
    }
    // 规则卡上的「今天到底会怎样」：只用 RULES_LIST 现有的 rules / statuses / runtime。
    function todayStatusText(rule) {
        var t = lockTypeOf(rule);
        var sum = state.summaries[rule.id] || {};
        var tr = state.times[rule.id] || {};
        var rt = runtimeOfRule(rule);
        if (t === "LIMIT") {
            var limitCfg = lockTypeCfg(rule, "LIMIT");
            var total = clampInt(limitCfg.dailyMins, 1, 1440, 30);
            var used = Math.floor((Number(rt.limitSecs) || 0) / 60);
            return ET("engineTodayLimit", "今日已用 {0} / {1} 分钟（超出锁到次日 00:00）", [used, total]);
        }
        if (t === "GATE") {
            var gateCfg = lockTypeCfg(rule, "GATE");
            var base = clampInt(gateCfg.seconds, 1, 3600, 10);
            var inc = clampInt(gateCfg.incrementSeconds, 0, 600, 0);
            var opens = Math.max(0, Number(rt.gateOpens) || 0);
            var todayMode = gateReopenOf(gateCfg.reopen);
            var text;
            if (todayMode === "once" && rt.gatePassed) {
                text = E("engineTodayGateOncePassed", "今天已拦过；之后直接打开（每个网站每天只拦一次）");
            } else {
                text = ET("engineTodayGate", "今天已打开 {0} 次；下次等 {1} 秒", [opens, base + inc * opens]);
                if (todayMode !== "every") text += "（" + gateReopenShort(todayMode) + "）";
            }
            if (gateCfg.showDigits === false) text += "（" + E("engineGateNoDigits", "不显示数字") + "）";
            return text;
        }
        if (t === "TIMED") {
            var timedText = typeSummaryText(rule);
            var until = timedLockUntil(rule);
            return until
                ? timedText + "；" + ET("engineTimedLockedUntil", "已锁定到 {0}", [fmtClock(until)])
                : timedText;
        }
        if (t === "CONTENT") {
            if (rule.enabled === false) return E("engineTodayContentOff", "内容屏蔽已关闭");
            return ET("engineTodayContent", "内容屏蔽生效中：{0}", [typeSummaryText(rule)]);
        }
        if (t === "POMODORO") {
            var parts = [typeSummaryText(rule)];
            var pomoNext = sum.nextChangeText || (tr.nextChangeAt ? fmtClock(tr.nextChangeAt) : "");
            if (pomoNext) parts.push(ET("engineTodayNext", "下一切换：{0}", [pomoNext]));
            return parts.join(" · ");
        }
        // 计划锁定 / 旧规则：今天的状态 + 下一切换。
        if (tr.state === "INACTIVE") return E("engineTodayInactive", "今天不生效（规则已关闭）");
        var stateText = localizeState(tr.state);
        var nextText = sum.nextChangeText || (tr.nextChangeAt ? fmtClock(tr.nextChangeAt) : "");
        return nextText
            ? ET("engineTodayGenericNext", "今天：{0} · {1}", [stateText, nextText])
            : ET("engineTodayGeneric", "今天：{0}", [stateText]);
    }

    // ── 消息 / 错误 ─────────────────────────────────────────────────────
    async function sendEngine(type, payload) {
        try {
            return await msg(type, payload || {});
        } catch (_) {
            return null;
        }
    }
    function resErrorCode(res) {
        if (!res) return "";
        var e = res.error;
        if (typeof e === "string") return e;
        if (e && typeof e === "object") return String(e.code || e.error || e.reason || "");
        return String(res.code || res.errorCode || "");
    }
    function resErrorDetail(res) {
        var e = res && res.error;
        if (e && typeof e === "object") return e.detail || e.impact || null;
        return (res && (res.detail || res.impact)) || null;
    }
    function resNeedsAuth(res) { return resErrorCode(res) === "needsAuth"; }
    function impactText(detail) {
        if (detail && Array.isArray(detail.blockWindowsRemoved) && detail.blockWindowsRemoved.length) {
            return ET("engineImpactWindows", "{0} 个拦截时段将被移除", [detail.blockWindowsRemoved.length]);
        }
        return "";
    }
    function engineErrorText(res, key, fallback) {
        if (!res) return E("engineMessageFailed", "与后台通信失败，请重试");
        var code = resErrorCode(res);
        var map = {
            invalid: ["engineInvalid", "规则配置不合法"],
            notFound: ["engineNotFound", "规则不存在或已被删除"],
            noPassword: ["engineNoPassword", "这条规则没有设置密码，无法验证"],
            badPassword: ["engineBadPassword", "密码错误"],
            guarded: ["engineGuarded", "这条规则不允许突破，修改 / 关闭 / 删除都要先验证密码"],
            needsAuth: ["engineNeedAuth", "需要密码验证"],
            notTimed: ["engineErrNotTimed", "这条规则不是「锁定倒计时」，不能立即锁定"]
        };
        var base = map[code] ? E(map[code][0], map[code][1]) : E(key, fallback);
        var impact = impactText(resErrorDetail(res));
        if (impact) base += " · " + impact;
        return base;
    }
    function showInlineError(text) {
        var el = $("engine-inline-error");
        if (!el) return;
        el.textContent = text || "";
        el.style.display = text ? "block" : "none";
    }
    function hideInlineError() { showInlineError(""); }
    function showError(text) {
        showInlineError(text);
        try { toast(text, "err"); } catch (_) {}
    }

    // ── 读数据 + 刷新卡片 ───────────────────────────────────────────────
    async function readRules() {
        var res = null;
        try { res = await msg(PROTOCOL.RULES_LIST); } catch (_) { res = null; }
        if (res && res.ok && Array.isArray(res.rules)) {
            return {
                rules: res.rules,
                usage: res.usage || {},
                runtime: res.runtime && typeof res.runtime === "object" ? res.runtime : {},
                grants: Array.isArray(res.grants) ? res.grants : [],
                statuses: res.statuses && typeof res.statuses === "object" ? res.statuses : {},
                source: "engine"
            };
        }
        // 后台尚未接线时退回本地 blockRules（v2 规则本来也存在同一个键里）
        var local = {};
        try { local = (await gLocal(["blockRules", "engineUnlockUsage", "engineGrants"])) || {}; } catch (_) { local = {}; }
        var list = (local.blockRules || []).filter(function (r) { return isEngineV2(r); });
        return {
            rules: list,
            usage: local.engineUnlockUsage || {},
            runtime: {},
            grants: Array.isArray(local.engineGrants) ? local.engineGrants : [],
            statuses: {},
            source: "local"
        };
    }

    function unlockBudget(rule) {
        try {
            if (typeof window.summarizeUnlockBudget === "function") {
                return window.summarizeUnlockBudget(rule, state.usage, state.now, {
                    localDate: state.localDate,
                    tz: state.tz
                });
            }
        } catch (_) {}
        var u = (rule && rule.unlockConfig) || {};
        return {
            enabled: !!u.enabled,
            methods: u.methods || [],
            remainingToday: u.dailyLimit,
            cooldownUntil: 0
        };
    }

    async function refreshCard(manual) {
        var list = $("engine-rules-list");
        if (!list) return;
        if (state.loading) { state.pending = true; return; }
        state.loading = true;
        var seq = ++state.seq;
        if (!state.loaded) {
            setSafeHTML(list, '<div class="eng-empty-line">' + esc(E("engineLoading", "正在加载规则…")) + '</div>');
        }
        try {
            if (!libsReady()) throw new Error(engineLibMissingText());
            var clock = makeClock();
            if (!clock) throw new Error(engineLibMissingText());
            var data = await readRules();
            if (seq !== state.seq) return;
            state.now = clock.now();
            state.clock = clock;
            try {
                state.localDate = (typeof window.localDateKey === "function"
                    ? window.localDateKey(state.now, state.tz) : "");
            } catch (_) { state.localDate = ""; }
            state.usage = data.usage || {};
            state.runtime = data.runtime || {};
            state.grants = (data.grants || []).filter(function (g) {
                return g && Number(g.until) > state.now;
            });
            state.statuses = data.statuses || {};
            state.source = data.source;
            var rules = [], rawById = {}, times = {}, summaries = {};
            (data.rules || []).forEach(function (raw) {
                if (!raw || typeof raw !== "object") return;
                var n = null;
                try { n = window.normalizeRule(raw); } catch (_) { n = null; }
                if (!n || !n.id) return;
                var tr = state.statuses[n.id] || null;
                if (tr) {
                    tr = Object.assign({}, tr);
                    if (String(tr.reason || "").toUpperCase() === "TIME_ANOMALY") tr.anomaly = tr.anomaly || { code: "clock_jump" };
                } else {
                    try { tr = window.evaluateTimeLayer(n, clock); } catch (_) { tr = null; }
                }
                // SW 的 statuses 也不含 grant；提前解锁只影响「这一次请求」，但卡片要能看出来。
                var grant = null;
                for (var gi = 0; gi < state.grants.length; gi++) {
                    if (String(state.grants[gi].ruleId) === String(n.id)) { grant = state.grants[gi]; break; }
                }
                if (grant && tr && tr.state === "BLOCK") {
                    tr = Object.assign({}, tr, {
                        state: "ALLOW",
                        reason: "EARLY_UNLOCK",
                        grantUntil: grant.until,
                        nextChangeAt: Number(grant.until) || tr.nextChangeAt
                    });
                }
                var sum = {};
                try {
                    sum = window.buildRuleSummary(n, tr, {
                        t: summaryText,
                        clock: clock,
                        now: state.now,
                        unlock: unlockBudget(n)
                    }) || {};
                } catch (_) { sum = {}; }
                rules.push(n);
                rawById[n.id] = raw;
                times[n.id] = tr;
                summaries[n.id] = sum;
            });
            state.rules = rules;
            state.rawById = rawById;
            state.times = times;
            state.summaries = summaries;
            state.loaded = true;
            renderRules();
            hideInlineError();
            if (manual) toast(E("engineRefreshed", "规则已刷新"), "ok");
        } catch (err) {
            showInlineError((err && err.message) || E("engineLoadFailed", "加载规则失败"));
        } finally {
            state.loading = false;
            if (state.pending) {
                state.pending = false;
                refreshCard(false);
            }
        }
    }

    // ── 规则列表 ────────────────────────────────────────────────────────
    function renderRules() {
        var list = $("engine-rules-list");
        if (!list) return;
        if (!state.rules.length) {
            setSafeHTML(list, '<div class="eng-empty">' +
                '<div class="eng-empty-title">' + esc(E("engineEmpty", "还没有规则")) + '</div>' +
                '<div class="eng-empty-hint">' + esc(E("engineEmptyHint", "点「新建规则」开始；建好后用上面的「验证」模拟一次判定。")) + '</div>' +
                '</div>');
            return;
        }
        list.textContent = "";
        state.rules.forEach(function (rule) {
            var card = document.createElement("div");
            card.className = "eng-rule" +
                (overrideModeOf(rule) === "locked" ? " is-enforced" : "") +
                (rule.enabled === false ? " is-off" : "");
            card.setAttribute("data-rule-id", rule.id);
            setSafeHTML(card, ruleCardHTML(rule));
            list.appendChild(card);
            bindRuleCard(card, rule);
        });
    }

    // 规则四层（对象 / 时间 / 强度 / 动作）的人话描述。卡片和弹窗预览共用。
    function anatomyRow(k, v, extra) {
        return '<div class="eng-anatomy-row">' +
            '<span class="eng-anatomy-k">' + esc(k) + '</span>' +
            '<span class="eng-anatomy-v">' + esc(v) + '</span>' +
            (extra ? '<span class="eng-anatomy-extra">' + esc(extra) + '</span>' : '<span></span>') +
            '</div>';
    }
    function anatomyHTML(rows) {
        return '<div class="eng-anatomy">' + rows.join("") + '</div>';
    }
    function dayShort(n) { return "一二三四五六日".charAt(Math.max(0, Math.min(6, Number(n) - 1))); }
    function daysText(days) {
        if (!Array.isArray(days) || !days.length || days.length === 7) return E("engineEveryDay", "每天");
        var set = days.map(Number).sort(function (a, b) { return a - b; });
        if (set.join(",") === "1,2,3,4,5") return E("engineWeekdays", "工作日");
        if (set.join(",") === "6,7") return E("engineWeekend", "周末");
        return E("engineDayPrefix", "周") + set.map(function (n) { return dayShort(n === 7 ? 7 : n); }).join("");
    }
    function ruleTargetText(rule) {
        var ts = (rule && rule.targets) || [];
        if (!ts.length) return E("engineAnatomyNoTarget", "未设置对象");
        var names = ts.map(targetLabel).filter(Boolean);
        if (names.length > 3) return names.slice(0, 3).join("、") + " " + ET("engineMoreTargets", "等 {0} 个", [names.length]);
        return names.join("、");
    }
    function ruleTimeText(rule) {
        var lockType = lockTypeOf(rule);
        if (lockType) return typeSummaryText(rule);
        if (rule.timeModel === "PERIODIC") {
            var pseg = periodSegmentOf(rule);
            var phases = (pseg && pseg.phases) || [];
            var focus = 25, brk = 5;
            phases.forEach(function (p) {
                if (p.kind === "focus") focus = Number(p.durationMins) || focus;
                if (p.kind === "short_break") brk = Number(p.durationMins) || brk;
            });
            var text = ET("engineAnatomyPeriodic", "专注 {0} 分 → 休息 {1} 分", [focus, brk]);
            if (pseg && pseg.longBreak && Number(pseg.longBreak.durationMins) > 0 && Number(pseg.longBreakEvery) > 0) {
                text += ET("engineAnatomyPeriodicLong", "；每 {0} 轮长休息 {1} 分", [pseg.longBreakEvery, pseg.longBreak.durationMins]);
            }
            return text;
        }
        var segs = (rule.segments || []).filter(function (s) { return s && s.kind !== "periodic"; });
        var white = rule.timeModel === "WHITELIST";
        var restBlock = white || (rule.defaultState || "ALLOW") === "BLOCK";
        if (!segs.length) {
            return restBlock ? E("engineAnatomyAllBlock", "全天拦截")
                : E("engineAnatomyNoBlock", "不拦截");
        }
        var text = "";
        if (segs.length === 1) {
            text = daysText(segs[0].days) + " " + (segs[0].start || "22:00") + "–" + (segs[0].end || "07:00");
        } else {
            text = ET("engineAnatomySegs", "{0} 个时段", [segs.length]);
        }
        text += " " + (white ? E("engineAnatomyAllow", "放行") : E("engineAnatomyBlock", "拦截"));
        text += restBlock ? E("engineAnatomyOtherBlock", "；其余时间拦截") : E("engineAnatomyOtherAllow", "；其余时间放行");
        return text;
    }
    function ruleStrengthText(rule) {
        if (lockTypeOf(rule) === "GATE") return E("engineGateStrength", "闸门：等够时间自动放行");
        if (lockTypeOf(rule) === "CONTENT") return E("engineContentStrength", "页面内处理：不拦页面");
        return overrideStrengthText(rule);
    }
    function ruleActionText(rule) {
        if (lockTypeOf(rule) === "GATE") return E("engineGateNoOverride", "闸门页面不显示突破");
        if (lockTypeOf(rule) === "CONTENT") return E("engineContentAction", "无拦截页 / 无突破 / 无解锁");
        var a = rule.actionConfig || {};
        var mode = overrideModeOf(rule);
        // 突破档位文案优先用 rule-summary 的 overrideText（语言包 / 库兜底同一份）。
        var sum = (state.summaries && state.summaries[rule.id]) || {};
        var overrideText = sum.overrideText;
        if (!overrideText) {
            overrideText = mode === "locked" ? E("engineOverrideLocked", "不可突破")
                : mode === "reason"
                    ? (overrideReasonMinChars(rule) > 0
                        ? ET("engineAnatomyReason", "需写原因 ≥{0} 字", [overrideReasonMinChars(rule)])
                        : E("engineAnatomyReasonAny", "需写原因"))
                    : E("engineOverrideOpen", "可突破限制");
        }
        var parts = [E("engineActionPrefix", "突破") + "：" + overrideText];
        if (Number(a.countdownSeconds) > 0) parts.push(ET("engineAnatomyCountdown", "倒计时 {0} 秒", [a.countdownSeconds]));
        return parts.join(" · ");
    }
    function ruleCardHTML(rule) {
        var sum = state.summaries[rule.id] || {};
        var tr = state.times[rule.id] || {};
        var mode = overrideModeOf(rule);
        var locked = mode === "locked";
        var lockType = lockTypeOf(rule);
        var statusKey = sum.statusKey || (tr.state === "BLOCK" ? "ruleSummaryStatusBlocking"
            : tr.state === "ALLOW" ? "ruleSummaryStatusAllowing" : "ruleSummaryStatusInactive");
        var statusClass = statusClassOf(statusKey);
        var modelLabel = lockType ? lockTypeLabel(lockType) : testModelLabel(rule.timeModel);
        // 阶段 2 卡片 = 类型徽章 + 突破档位徽章；summary 里的类型前缀不重复显示。
        var badge = lockType ? overrideBadgeText(mode) : (sum.badge || overrideBadgeText(mode));
        if (lockType === "GATE" || lockType === "CONTENT") badge = E("engineGateNoBadge", "无需突破");
        if (lockType === "CONTENT") {
            statusKey = rule.enabled === false ? "ruleSummaryStatusInactive" : "ruleSummaryStatusAllowing";
        }
        // 摘要优先用 rule-summary 的类型文案（与库同一份写法）；库缺类型文案时退回本地模板。
        var summary = lockType ? (sum.summary || typeSummaryText(rule)) : (sum.summary || "");
        var todayText = todayStatusText(rule);
        var ex = (rule.exceptions || []).length;
        var targetExtra = ex ? ET("engineAnatomyExceptions", "例外 {0} 个", [ex]) : "";
        var rows = [
            anatomyRow(E("engineLayerTarget", "对象"), ruleTargetText(rule), targetExtra),
            // 新类型的「下一切换」已经写在 today 状态行里，四层里不重复。
            anatomyRow(E("engineLayerTime", "时间"), ruleTimeText(rule), lockType ? "" : (sum.nextChangeText || "")),
            anatomyRow(E("engineLayerStrength", "强度"), ruleStrengthText(rule), ""),
            anatomyRow(E("engineLayerAction", "动作"), ruleActionText(rule), ""),
            anatomyRow(E("engineLayerUnlock", "解锁"), sum.unlockText || E("engineUnlockNone", "无提前解锁"), "")
        ];
        var actions = [
            '<button type="button" class="bs eng-edit-btn">' + icon("edit", 12) + '<span>' + esc(E("engineEdit", "编辑")) + '</span></button>',
            '<button type="button" class="bs-danger eng-del-btn">' + icon("trash", 12) + '<span>' + esc(E("engineDelete", "删除")) + '</span></button>'
        ];
        if (lockType === "TIMED") {
            actions.unshift('<button type="button" class="bp eng-locknow-btn" title="' +
                esc(E("engineLockNowTitle", "立刻从现在起锁住，不用等到固定时刻")) + '">' +
                icon("shield", 12) + '<span>' + esc(E("engineLockNow", "立即锁定")) + '</span></button>');
        }
        return [
            '<div class="eng-rule-top">',
            (lockType ? '<span class="eng-type-badge eng-type-' + lockType.toLowerCase() + '">' + esc(lockTypeLabel(lockType)) + '</span>' : ''),
            '<span class="eng-badge ' + (locked ? "enf" : "norm") + '">' + (locked ? icon("shield", 12) : "") +
            '<span>' + esc(badge) + '</span></span>',
            '<span class="eng-rule-name">' + esc(rule.name || rule.id) + '</span>',
            '<span class="eng-model">' + esc(modelLabel) + '</span>',
            '<span class="eng-state ' + statusClass + ' eng-rule-status">' + esc(sum.status || "") + '</span>',
            '<span class="eng-rule-onoff">' + esc(rule.enabled === false ? E("engineStateOff", "已关闭") : "") + '</span>',
            '<label class="tog eng-switch" title="' + esc(locked
                ? E("engineToggleProtectedTitle", "关闭需密码")
                : E("engineToggleTitle", "启用 / 关闭规则")) + '"><input type="checkbox" class="eng-toggle-cb"' +
            (rule.enabled !== false ? " checked" : "") + '><span class="ttrack"></span></label>',
            '</div>',
            '<div class="eng-rule-summary">' + esc(summary) + '</div>',
            '<div class="eng-rule-today eng-today-' + (lockType ? lockType.toLowerCase() : "legacy") + '">' + esc(todayText) + '</div>',
            anatomyHTML(rows),
            '<div class="eng-timeline">',
            '<div class="eng-tl-head"><span>' + esc(E("engineTimelineTitle", "24 小时")) + '</span>' +
            '<span class="eng-tl-now">' + esc(E("engineTimelineNow", "当前")) + ' ' + esc(fmtClock(state.now)) + '</span></div>',
            timelineHTML(rule),
            '</div>',
            '<div class="eng-rule-actions">',
            actions.join(""),
            '</div>'
        ].join("");
    }

    function localMinsNow() {
        try {
            if (typeof window.localMinutes === "function") return window.localMinutes(state.now, state.tz);
        } catch (_) {}
        var d = new Date(state.now);
        return d.getHours() * 60 + d.getMinutes();
    }
    // 番茄钟没有 segments（阶段 2 归一化后 segments=[]），时间轴直接按墙钟周期投影。
    function pomodoroTimelineHTML(rule) {
        var cfg = lockTypeCfg(rule, "POMODORO");
        var period = clampInt(cfg.periodMins, 5, 1440, 30);
        var allow = Math.max(1, Math.min(period - 1, clampInt(cfg.allowMins, 1, 1439, 5)));
        var anchor = 0;
        try {
            var a = window.hhmmToMins ? window.hhmmToMins(cfg.startAt) : -1;
            if (a >= 0) anchor = a;
        } catch (_) {}
        function stateAt(mins) {
            var elapsed = ((mins - anchor) % 1440 + 1440) % 1440;
            return (elapsed % period) < allow ? "ALLOW" : "BLOCK";
        }
        var slots = [];
        for (var i = 0; i < 96; i++) {
            var st = stateAt(i * 15);
            var isBlock = st === "BLOCK";
            slots.push('<span class="eng-tl-slot ' + (isBlock ? "is-block" : "is-allow") + '" title="' +
                esc(window.minsToHhmm ? window.minsToHhmm(i * 15) : "") + " · " +
                esc(isBlock ? E("engineTimelineBlock", "拦截") : E("engineTimelineAllow", "放行")) + '"></span>');
        }
        var cursorMins = localMinsNow();
        var pct = Math.max(0, Math.min(100, cursorMins / 1440 * 100));
        var nowBlock = stateAt(cursorMins) === "BLOCK";
        var foot = ET("enginePhaseNow", "当前：{0}", [nowBlock ? E("enginePhaseBlockNow", "拦截中") : E("enginePhaseAllowNow", "可用中")]) +
            " · " + typeSummaryText(rule);
        if (rule.enabled === false) foot = E("engineTimelineDisabled", "规则已关闭");
        return '<div class="eng-tl-bar">' + slots.join("") +
            '<span class="eng-tl-cursor" style="left:' + pct.toFixed(2) + '%"></span></div>' +
            '<div class="eng-tl-axis"><span>00</span><span>06</span><span>12</span><span>18</span><span>24</span></div>' +
            '<div class="eng-tl-foot">' + esc(foot) + '</div>';
    }
    function timelineHTML(rule) {
        if (lockTypeOf(rule) === "POMODORO") return pomodoroTimelineHTML(rule);
        var model = null;
        try {
            model = window.buildTimelineModel(rule, state.clock, { t: summaryText, timezone: state.tz });
        } catch (_) { model = null; }
        if (!model || !(model.endAt > model.startAt)) {
            return '<div class="eng-empty-line">' + esc(E("engineTimelineUnavailable", "时间轴不可用")) + '</div>';
        }
        // 闸门 / 限定时间没有可投影的时间窗：不画 96 格，免得看起来像「全天拦截」。
        if (model.hasTimeline === false) {
            return '<div class="eng-empty-line">' +
                esc(ET("engineTimelineNoWindow", "{0}：没有可投影的时间窗", [lockTypeLabel(lockTypeOf(rule)) || ""])) + '</div>';
        }
        var slots = [];
        var total = 96;
        var step = (model.endAt - model.startAt) / total;
        var segs = model.segments || [];
        var blockText = E("engineTimelineBlock", "拦截");
        var allowText = E("engineTimelineAllow", "放行");
        for (var i = 0; i < total; i++) {
            var t = model.startAt + i * step;
            var st = rule.defaultState || "ALLOW";
            for (var j = 0; j < segs.length; j++) {
                if (t >= segs[j].startAt && t < segs[j].endAt) { st = segs[j].state; break; }
            }
            var isBlock = st === "BLOCK";
            slots.push('<span class="eng-tl-slot ' + (isBlock ? "is-block" : "is-allow") + '" title="' +
                esc(fmtClock(t) + " · " + (isBlock ? blockText : allowText)) + '"></span>');
        }
        var pct = 0;
        if (model.cursor >= model.startAt && model.cursor <= model.endAt) {
            pct = (model.cursor - model.startAt) / (model.endAt - model.startAt) * 100;
        }
        var foot = "";
        var tr = state.times[rule.id] || {};
        if (tr.anomaly || String(tr.reason || "").toUpperCase() === "TIME_ANOMALY") {
            foot = '<div class="eng-tl-foot">' + esc(E("engineTimelineAnomaly", "系统时间异常，时间轴仅供参考")) + '</div>';
        } else if (periodSegmentOf(rule) && model.phase) {
            var pseg = periodSegmentOf(rule);
            foot = '<div class="eng-tl-foot">' + esc(E("enginePeriodicPhase", "轮次")) + " " + esc(model.phase.cycle) +
                (pseg ? " / " + esc(pseg.cycles) : "") +
                " · " + esc(model.phase.name || model.phase.kind || "") +
                (model.phase.endsAt ? " · " + esc(E("engineRemaining", "剩余")) + " " + esc(fmtDur(model.phase.endsAt - state.now)) : "") +
                '</div>';
        } else if (rule.enabled === false) {
            foot = '<div class="eng-tl-foot">' + esc(E("engineTimelineDisabled", "规则已关闭")) + '</div>';
        } else if (tr.state === "INACTIVE") {
            foot = '<div class="eng-tl-foot">' + esc(E("engineTimelineInactive", "未生效，仅预览")) + '</div>';
        }
        return '<div class="eng-tl-bar">' + slots.join("") +
            '<span class="eng-tl-cursor" style="left:' + pct.toFixed(2) + '%"></span></div>' +
            '<div class="eng-tl-axis"><span>00</span><span>06</span><span>12</span><span>18</span><span>24</span></div>' +
            foot;
    }

    function bindRuleCard(card, rule) {
        var toggle = card.querySelector(".eng-toggle-cb");
        if (toggle) toggle.addEventListener("change", function () { toggleRule(rule, toggle); });
        var edit = card.querySelector(".eng-edit-btn");
        if (edit) edit.addEventListener("click", function () { openRuleModal(rule); });
        var del = card.querySelector(".eng-del-btn");
        if (del) del.addEventListener("click", function () { deleteRule(rule); });
        var lockNow = card.querySelector(".eng-locknow-btn");
        if (lockNow) lockNow.addEventListener("click", function () { lockRuleNow(rule, lockNow); });
        // 整张卡可点开编辑（按钮 / 开关 / 输入自己处理，别重复触发）。
        card.addEventListener("click", function (e) {
            if (e.target && e.target.closest && e.target.closest("button, a, input, label, select, textarea")) return;
            openRuleModal(rule);
        });
    }

    // ── 立即锁定（锁定倒计时专用，无需密码）────────────────────────────
    async function lockRuleNow(rule, btn) {
        if (btn && btn.disabled) return;
        if (btn) btn.disabled = true;
        try {
            var res = await sendEngine(PROTOCOL.LOCK_NOW, { ruleId: rule.id });
            if (!res || !res.ok) {
                showError(engineErrorText(res, "engineLockNowFailed", "立即锁定失败"));
                return;
            }
            var until = Number(res.until) || 0;
            toast(ET("engineLockedNow", "已锁定到 {0}", [until ? fmtClock(until) : "—"]), "ok");
            await refreshCard(false);
        } catch (err) {
            showError((err && err.message) || E("engineLockNowFailed", "立即锁定失败"));
        } finally {
            if (btn) btn.disabled = false;
        }
    }

    // ── 开关 / 删除 ─────────────────────────────────────────────────────
    async function afterMutation() {
        // 自己刚写完 storage：拦掉随后由同一次写入触发的 onChanged 二次刷新。
        state.suppressStorageUntil = Date.now() + 800;
        await refreshCard(false);
        try {
            // 旧的 saveRulesAndSync 会整表写回 blockRules：必须重读一次，否则旧表
            // 里的 rules 数组是旧快照，改任何旧规则都会把刚建的 v2 规则冲掉。
            if (typeof loadRules === "function") await loadRules();
            else if (window.FFRules && typeof window.FFRules.refresh === "function") window.FFRules.refresh();
            else if (typeof renderCombined === "function") renderCombined();
        } catch (_) {}
    }

    async function toggleRule(rule, input) {
        var next = !!input.checked;
        input.disabled = true;
        try {
            var res = await sendEngine(PROTOCOL.RULE_TOGGLE, { id: rule.id, enabled: next });
            res = await ensureAuth(res, rule, function (token) {
                return sendEngine(PROTOCOL.RULE_TOGGLE, { id: rule.id, enabled: next, authToken: token });
            });
            if (!res || !res.ok) {
                if (!(res && res.cancelled)) showError(engineErrorText(res, "engineToggleFailed", "开关规则失败"));
                input.checked = !next;
                return;
            }
            toast(E("engineToggled", "规则开关已更新"), "ok");
            await afterMutation();
        } catch (err) {
            input.checked = !next;
            showError((err && err.message) || E("engineToggleFailed", "开关规则失败"));
        } finally {
            input.disabled = false;
        }
    }

    async function deleteRule(rule) {
        var ok = false;
        try {
            ok = await showConfirm(
                E("engineDeleteConfirm", "删除规则"),
                ET("engineDeleteConfirmMsg", "确定删除「{0}」？", [rule.name || rule.id]),
                { isDestructive: true, confirmText: E("engineDelete", "删除") }
            );
        } catch (_) { ok = false; }
        if (!ok) return;
        try {
            var res = await sendEngine(PROTOCOL.RULE_DELETE, { id: rule.id });
            res = await ensureAuth(res, rule, function (token) {
                return sendEngine(PROTOCOL.RULE_DELETE, { id: rule.id, authToken: token });
            });
            if (!res || !res.ok) {
                if (!(res && res.cancelled)) showError(engineErrorText(res, "engineDeleteFailed", "删除规则失败"));
                return;
            }
            toast(E("engineDeleted", "规则已删除"), "ok");
            await afterMutation();
        } catch (err) {
            showError((err && err.message) || E("engineDeleteFailed", "删除规则失败"));
        }
    }

    // ── 密码授权（needsAuth → ENGINE_RULE_AUTH → 重试）─────────────────
    function ensureAuthModal() {
        var overlay = $("engine-auth-modal");
        if (overlay) return overlay;
        overlay = document.createElement("div");
        overlay.className = "overlay hide";
        overlay.id = "engine-auth-modal";
        overlay.style.zIndex = "100002";
        overlay.setAttribute("role", "dialog");
        overlay.setAttribute("aria-modal", "true");
        setSafeHTML(overlay, [
            '<div class="card eng-modal eng-modal-sm">',
            '<div class="eng-modal-head">',
            '<div><div class="ctit">' + esc(E("engineAuthTitle", "需要解锁验证")) + '</div>',
            '<p class="eng-modal-desc">' + esc(E("engineAuthDesc", "输入当前密码确认。")) + '</p>' +
            '<p class="eng-hint" id="engine-auth-note" style="display:none"></p></div>',
            '<button type="button" class="bs eng-modal-x" aria-label="' + esc(E("engineClose", "关闭")) + '">' + icon("close", 14) + '</button>',
            '</div>',
            '<div class="eng-modal-body">',
            '<div class="eng-field"><label for="engine-auth-password">' + esc(E("engineAuthPassword", "密码")) + '</label>' +
            '<input type="password" class="inp" id="engine-auth-password" autocomplete="current-password"></div>',
            '<div class="eng-form-error" id="engine-auth-error" style="display:none"></div>',
            '</div>',
            '<div class="eng-modal-foot">',
            '<button type="button" class="bs" id="engine-auth-cancel">' + esc(E("engineCancel", "取消")) + '</button>',
            '<button type="button" class="bp" id="engine-auth-submit">' + esc(E("engineAuthSubmit", "验证")) + '</button>',
            '</div>',
            '</div>'
        ].join(""));
        document.body.appendChild(overlay);
        var x = overlay.querySelector(".eng-modal-x");
        if (x) x.addEventListener("click", function () { finishAuth(null); });
        var cancel = $("engine-auth-cancel");
        if (cancel) cancel.addEventListener("click", function () { finishAuth(null); });
        var submit = $("engine-auth-submit");
        if (submit) submit.addEventListener("click", function () { submitAuth(); });
        var input = $("engine-auth-password");
        if (input) {
            input.addEventListener("keydown", function (e) {
                if (e.key === "Enter") { e.preventDefault(); submitAuth(); }
                else if (e.key === "Escape") { e.preventDefault(); finishAuth(null); }
            });
        }
        overlay.addEventListener("click", function (e) { if (e.target === overlay) finishAuth(null); });
        return overlay;
    }
    function showAuthError(text) {
        var el = $("engine-auth-error");
        if (!el) { showError(text); return; }
        el.textContent = text || "";
        el.style.display = text ? "block" : "none";
    }
    function promptAuth(ruleId, note) {
        var overlay = ensureAuthModal();
        var input = $("engine-auth-password");
        if (input) input.value = "";
        showAuthError("");
        var noteEl = $("engine-auth-note");
        if (noteEl) {
            noteEl.textContent = note || "";
            noteEl.style.display = note ? "block" : "none";
        }
        state.authRuleId = ruleId || "";
        overlay.classList.remove("hide");
        setTimeout(function () { if (input) input.focus(); }, 30);
        return new Promise(function (resolve) { state.authResolve = resolve; });
    }
    function finishAuth(token) {
        var resolve = state.authResolve;
        state.authResolve = null;
        state.authRuleId = "";
        var overlay = $("engine-auth-modal");
        if (overlay) overlay.classList.add("hide");
        if (resolve) resolve(token || null);
    }
    async function submitAuth() {
        var input = $("engine-auth-password");
        var password = input ? input.value : "";
        if (!password) { showAuthError(E("engineErrPassword", "请输入密码")); return; }
        var btn = $("engine-auth-submit");
        if (btn) btn.disabled = true;
        try {
            var res = await sendEngine(PROTOCOL.RULE_AUTH, { ruleId: state.authRuleId, password: password });
            if (res && res.ok && res.token) {
                showAuthError("");
                finishAuth(String(res.token));
                return;
            }
            var code = resErrorCode(res);
            showAuthError(code === "badPassword"
                ? E("engineBadPassword", "密码错误")
                : engineErrorText(res, "engineAuthFailed", "验证失败，请重试"));
        } catch (err) {
            showAuthError((err && err.message) || E("engineAuthFailed", "验证失败，请重试"));
        } finally {
            if (btn) btn.disabled = false;
        }
    }
    async function ensureAuth(res, rule, retry) {
        if (!resNeedsAuth(res)) return res;
        // 契约 §7.5：放宽 / 关闭 / 删除前先把「会移除哪些时段」告诉用户。
        var detail = resErrorDetail(res);
        var removed = detail && Array.isArray(detail.blockWindowsRemoved) ? detail.blockWindowsRemoved : [];
        var token = await promptAuth(rule && rule.id, impactText(detail));
        if (!token) return { ok: false, cancelled: true };
        // 验证通过后、真正写入前，再给一次看到影响摘要的确认机会。
        if (removed.length) {
            var go = false;
            try {
                go = await showConfirm(
                    E("engineImpactTitle", "确认放宽锁定规则"),
                    ET("engineImpactConfirm", "这次修改会移除 {0} 个拦截时段。", [removed.length]),
                    { isDestructive: true, confirmText: E("engineImpactConfirmBtn", "确认修改") }
                );
            } catch (_) { go = false; }
            if (!go) return { ok: false, cancelled: true };
        }
        try {
            return await retry(token);
        } catch (_) {
            return null;
        }
    }

    // ── 新建 / 编辑弹窗 ────────────────────────────────────────────────
    function ensureRuleFormModal() {
        var overlay = $("engine-rule-modal");
        if (overlay) return overlay;
        overlay = document.createElement("div");
        overlay.className = "overlay hide";
        overlay.id = "engine-rule-modal";
        overlay.style.zIndex = "100001";
        overlay.setAttribute("role", "dialog");
        overlay.setAttribute("aria-modal", "true");
        var inner = document.createElement("div");
        inner.className = "card eng-modal";
        overlay.appendChild(inner);
        document.body.appendChild(overlay);
        overlay.addEventListener("click", function (e) { if (e.target === overlay) closeRuleModal(); });
        // 周历拖选：按下在格子上，移动 / 松开挂在 document 上（拖出弹窗也不丢）。
        document.addEventListener("mousemove", function (e) { if (state.calDrag) onCalPointerMove(e); });
        document.addEventListener("mouseup", function () { if (state.calDrag) onCalPointerUp(); });
        return overlay;
    }
    function closeRuleModal() {
        var overlay = $("engine-rule-modal");
        if (overlay) overlay.classList.add("hide");
        try { document.documentElement.classList.remove("eng-modal-open"); } catch (_) {}
        state.modalExisting = null;
    }
    function sel(cond) { return cond ? " selected" : ""; }
    function chk(cond) { return cond ? " checked" : ""; }

    // 计划锁定的段数据仍然存 segments（daily + days）；弹窗内部先用一份可编辑副本。
    function scheduleSegsOf(rule) {
        var out = [];
        ((rule && rule.segments) || []).forEach(function (s) {
            if (!s || s.kind !== "daily") return;
            out.push({
                start: s.start || "00:00",
                end: s.end || "00:00",
                rawDays: Array.isArray(s.days) && s.days.length ? s.days.join(",") : ""
            });
        });
        return out;
    }
    function openRuleModal(rule) {
        ensureRuleFormModal();
        var overlay = $("engine-rule-modal");
        var inner = overlay.firstElementChild;
        state.modalExisting = rule || null;
        // 旧规则（lockType 空）保留临时「旧判断方式」项；新规则默认计划锁定。
        state.modalLockType = lockTypeOf(rule) || (rule ? "" : "SCHEDULE");
        state.modalTypeCfg = {};
        LOCK_TYPES.forEach(function (t) { state.modalTypeCfg[t] = lockTypeCfg(rule, t); });
        state.modalSegs = scheduleSegsOf(rule);
        state.modalScheduleDirection = (rule && rule.schedule && rule.schedule.direction)
            ? (rule.schedule.direction === "allow" ? "allow" : "lock")
            : (rule && rule.timeModel === "WHITELIST" ? "allow" : "lock");
        state.calDrag = null;
        // 第 2 段两组对象列表：新建规则预填一条「本地文件」白名单。
        state.modalTargets = {
            block: ((rule && rule.targets) || []).map(function (t) {
                return { kind: t.kind || "domain", value: t.value };
            }),
            allow: ((rule && rule.exceptions) || []).map(function (t) {
                return { kind: t.kind || "domain", value: t.value };
            })
        };
        if (!rule) state.modalTargets.allow = [{ kind: "file", value: "*" }];
        var unlock = (rule && rule.unlockConfig) || {};
        var action = (rule && rule.actionConfig) || {};
        var segs = (rule && rule.segments) || [];
        var pseg = periodSegmentOf(rule);
        var windows = segs.filter(function (s) { return s && s.kind === "daily"; });
        var methods = (unlock.methods && unlock.methods.length) ? unlock.methods : ["password"];
        var values = {
            name: (rule && rule.name) || "",
            lockType: state.modalLockType,
            legacyLabel: legacyModelLabel(rule),
            overrideMode: overrideModeOf(rule),
            timeModel: (rule && rule.timeModel) || "BLACKLIST",
            defaultState: (rule && rule.defaultState) || "ALLOW",
            hasPassword: !!(unlock.password),
            methods: methods,
            unlockEnabled: unlock.enabled === true,
            dailyLimit: unlock.dailyLimit != null ? unlock.dailyLimit : 1,
            cooldownMins: unlock.cooldownMins != null ? unlock.cooldownMins : 0,
            exemptionMins: unlock.exemptionMins != null ? unlock.exemptionMins : 5,
            countdownSeconds: action.countdownSeconds != null ? action.countdownSeconds : 0,
            countdownScope: action.countdownScope || "block",
            reasonMinChars: overrideReasonMinChars(rule),
            periodic: pseg || { startAt: "09:00", phases: [], cycles: 4, deadline: null },
            windows: windows,
            pomodoro: state.modalTypeCfg.POMODORO,
            gate: state.modalTypeCfg.GATE,
            scheduleDirection: state.modalScheduleDirection,
            timed: state.modalTypeCfg.TIMED,
            limit: state.modalTypeCfg.LIMIT,
            content: state.modalTypeCfg.CONTENT
        };
        setSafeHTML(inner, ruleFormHTML(values));
        var rowsHost = $("eng-window-rows");
        if (rowsHost) {
            // 只有新建规则才预填一条默认窗口。编辑时「0 个时间窗」是合法配置
            // （defaultState=BLOCK 表示全天拦截 / ALLOW 表示不拦），不能凭编辑动作加窗。
            if (!rule) {
                if (state.modalLockType === "SCHEDULE" && !state.modalSegs.length) {
                    state.modalSegs = [{ start: "22:00", end: "07:00", rawDays: "" }];
                }
            } else if (values.timeModel !== "PERIODIC" || !state.modalLockType) {
                windows.forEach(function (w) {
                    rowsHost.appendChild(createWindowRow({
                        start: w.start,
                        end: w.end,
                        days: Array.isArray(w.days) && w.days.length ? w.days.join(",") : null
                    }));
                });
            }
        }
        bindRuleForm(inner);
        renderTargetLists();
        syncTargetHiddenFields();
        // 弹窗 DOM 复用：先清掉上一轮记住的时间模型 / 默认状态，避免跨规则串数据。
        if (inner.dataset) {
            delete inner.dataset.prevDefaultState;
            inner.dataset.timeModel = values.timeModel;
            inner.dataset.lockType = state.modalLockType;
        }
        syncTimeModelUI(inner);
        applyTypePanel(state.modalLockType);
        syncOverrideUI(inner);
        syncTypeUI(inner);
        refreshRulePreview();
        overlay.classList.remove("hide");
        // 弹窗打开时锁住页面滚动，避免背后规则列表跟着滚。
        try { document.documentElement.classList.add("eng-modal-open"); } catch (_) {}
        setTimeout(function () { var name = $("eng-f-name"); if (name) name.focus(); }, 30);
    }

    function numField(id, label, value, min, max, wrapId) {
        // 用 text + inputmode：没有右侧上下箭头、不会滚轮改值、也不接受小数。
        return '<div class="eng-field"' + (wrapId ? ' id="' + esc(wrapId) + '"' : '') + '><label for="' + id + '">' + esc(label) + '</label>' +
            '<input class="inp eng-num" id="' + id + '" type="text" inputmode="numeric" pattern="[0-9]*" autocomplete="off" data-min="' + min + '" data-max="' + max + '" value="' + esc(value) + '"></div>';
    }
    function timeField(id, label, value) {
        return '<div class="eng-field"><label for="' + id + '">' + esc(label) + '</label>' +
            '<input class="inp" id="' + id + '" type="time" value="' + esc(value || "") + '"></div>';
    }
    function lockTypeTileDesc(t) {
        if (t === "POMODORO") return E("engineLockTypePomodoroTile", "每 N 分钟放行 M 分钟");
        if (t === "GATE") return E("engineLockTypeGateTile", "打开前等待 N 秒");
        if (t === "SCHEDULE") return E("engineLockTypeScheduleTile", "按周历时段锁定或放行");
        if (t === "TIMED") return E("engineLockTypeTimedTile", "定时锁定，可手动立即锁");
        if (t === "LIMIT") return E("engineLockTypeLimitTile", "每日额度用满即锁");
        if (t === "CONTENT") return E("engineLockTypeContentTile", "隐藏卡片并限制滚动");
        return "";
    }
    // 锁定类型 = 可视化卡片（原生 select 在暗色页面上会被截成半透明叠层）。
    function typeTilesHTML(v) {
        var html = "";
        if (state.modalExisting && !lockTypeOf(state.modalExisting)) {
            html += '<button type="button" class="eng-type-tile eng-type-tile-legacy' +
                (v.lockType === "" ? " is-active" : "") + '" data-lock-type="" role="radio" aria-checked="' +
                (v.lockType === "" ? "true" : "false") + '">' +
                '<span class="eng-type-tile-check">✓</span>' +
                '<span class="eng-type-tile-title">' + esc(E("engineLockTypeLegacy", "旧判断方式")) + '</span>' +
                '<span class="eng-type-tile-desc">' + esc(v.legacyLabel || legacyModelLabel(state.modalExisting)) + '</span></button>';
        }
        LOCK_TYPES.forEach(function (t) {
            html += '<button type="button" class="eng-type-tile eng-type-tile-' + t.toLowerCase() +
                (v.lockType === t ? " is-active" : "") + '" data-lock-type="' + t + '" role="radio" aria-checked="' +
                (v.lockType === t ? "true" : "false") + '">' +
                '<span class="eng-type-tile-check">✓</span>' +
                '<span class="eng-type-tile-title">' + esc(lockTypeLabel(t)) + '</span>' +
                '<span class="eng-type-tile-desc">' + esc(lockTypeTileDesc(t)) + '</span></button>';
        });
        return html;
    }
    function scheduleHoursHTML() {
        var out = [];
        for (var h = 0; h < 24; h++) {
            out.push('<span class="eng-cal-hour">' + (h < 10 ? "0" : "") + h + '</span>');
        }
        return out.join("");
    }

    function ruleFormHTML(v) {
        var isEdit = !!state.modalExisting;
        var title = isEdit ? E("engineEditTitle", "编辑规则") : E("engineCreateTitle", "新建规则");
        var phases = (v.periodic && v.periodic.phases) || [];
        var focus = 25, short = 5;
        phases.forEach(function (p) {
            if (p.kind === "focus" && focus === 25) focus = p.durationMins;
            if (p.kind === "short_break" && short === 5) short = p.durationMins;
        });
        // 编辑已有周期规则时按原配置回填：没有长休息就是 0 / 0，保存不能凭空加长休息。
        var hasPeriodic = !!periodSegmentOf(state.modalExisting);
        var longM = hasPeriodic
            ? ((v.periodic && v.periodic.longBreak) ? v.periodic.longBreak.durationMins : 0)
            : 15;
        var longEvery = hasPeriodic
            ? ((v.periodic && v.periodic.longBreakEvery) ? v.periodic.longBreakEvery : 0)
            : 4;
        var cycles = (v.periodic && v.periodic.cycles) ? v.periodic.cycles : 4;
        var startAt = (v.periodic && v.periodic.startAt) || "09:00";
        var deadline = (v.periodic && v.periodic.deadline) || "";

        function methodCb(m, label) {
            return '<label class="eng-check"><input type="checkbox" class="eng-method-cb" value="' + m + '"' +
                chk(v.methods.indexOf(m) >= 0) + '><span>' + esc(label) + '</span></label>';
        }
        return [
            '<div class="eng-modal-head">',
            '<div><div class="ctit">' + esc(title) + '</div>',
            '<p class="eng-modal-desc">' + esc(E("engineModalDesc", "保存后立即生效。")) + '</p></div>',
            '<button type="button" class="bs eng-modal-x" aria-label="' + esc(E("engineClose", "关闭")) + '">' + icon("close", 14) + '</button>',
            '</div>',
            '<div class="eng-modal-body">',
            '<div class="eng-form-error" id="eng-form-error" style="display:none"></div>',
            '<div class="eng-live" id="eng-live">',
            '<div class="eng-live-head"><span class="eng-live-title">' + esc(E("engineLiveTitle", "规则预览")) + '</span>' +
            '<span class="eng-live-sub">' + esc(E("engineLiveSub", "随输入实时更新，保存前请先核对。")) + '</span></div>',
            '<div class="eng-live-rows" id="eng-live-rows"></div>',
            '</div>',

            '<div class="eng-form-sec">',
            '<div class="eng-sec-title"><span class="eng-sec-num">1</span><span>' + esc(E("engineSecBasic", "基本信息")) + '</span></div>',
            '<div class="eng-field"><label for="eng-f-name">' + esc(E("engineFieldName", "规则名称")) + '</label>' +
            '<input class="inp" id="eng-f-name" type="text" autocomplete="off" value="' + esc(v.name) + '"></div>',
            '<div class="eng-field"><label>' + esc(E("engineFieldLockType", "锁定类型")) + '</label>' +
            '<div class="eng-type-tiles" id="eng-lock-type-tiles" role="radiogroup" aria-label="' +
            esc(E("engineFieldLockType", "锁定类型")) + '">' + typeTilesHTML(v) + '</div>' +
            '<input type="hidden" id="eng-f-lock-type" value="' + esc(v.lockType) + '"></div>',
            '<div class="eng-hint" id="eng-lock-type-hint"></div>',
            '</div>',

            '<div class="eng-form-sec">',
            '<div class="eng-sec-title"><span class="eng-sec-num">2</span><span>' + esc(E("engineSecTargets", "作用对象")) + '</span></div>',
            '<div class="eng-target-cols">',
            '<div class="eng-target-group">',
            '<div class="eng-target-head">' +
            '<span class="eng-target-title">' + esc(E("engineTargetsBlock", "拦截对象")) + '</span>' +
            '<span class="eng-target-count" id="eng-targets-block-count">0</span>' +
            '<span class="eng-target-group-hint">' + esc(E("engineTargetsBlockHint", "命中时按锁定类型处理")) + '</span>' +
            '</div>',
            '<div class="eng-target-input-row">' +
            '<input class="inp" id="eng-target-block-input" type="text" autocomplete="off" placeholder="' +
            esc(E("engineTargetPlaceholder", "youtube.com、*.*、/watch、C:\\Docs\\*")) + '">' +
            '<button type="button" class="bp" id="eng-target-block-add">' + esc(E("engineTargetAdd", "添加")) + '</button>' +
            '</div>',
            '<div class="eng-target-list" id="eng-targets-block" data-kind="block"></div>',
            '</div>',
            '<div class="eng-target-group">',
            '<div class="eng-target-head">' +
            '<span class="eng-target-title">' + esc(E("engineTargetsAllow", "例外对象")) + '</span>' +
            '<span class="eng-target-count" id="eng-targets-allow-count">0</span>' +
            '<span class="eng-target-group-hint">' + esc(E("engineTargetsAllowHint", "不受本规则控制，其它规则仍可拦截")) + '</span>' +
            '</div>',
            '<div class="eng-target-input-row">' +
            '<input class="inp" id="eng-target-allow-input" type="text" autocomplete="off" placeholder="' +
            esc(E("engineTargetAllowPlaceholder", "study.example、C:\\Docs\\*")) + '">' +
            '<button type="button" class="bp" id="eng-target-allow-add">' + esc(E("engineTargetAdd", "添加")) + '</button>' +
            '</div>',
            '<div class="eng-target-list" id="eng-targets-allow" data-kind="allow"></div>',
            '<div class="eng-hint eng-target-allow-hint">' + esc(E("engineTargetsAllowNote", "默认排除本地文件（file:// 或盘符路径），避免误拦电脑中的文档；不需要可删除。")) + '</div>',
            '</div>',
            '</div>',
            // 旧读取路径（预览 / 保存兜底）仍然读这几个 hidden 字段，列表变化时同步。
            '<div class="eng-hidden-fields" aria-hidden="true" style="display:none">' +
            '<textarea id="eng-f-domains"></textarea><textarea id="eng-f-files"></textarea>' +
            '<textarea id="eng-f-urls"></textarea><textarea id="eng-f-exceptions"></textarea>' +
            '</div>',
            '</div>',

            '<div class="eng-form-sec" id="eng-sec-time">',
            '<div class="eng-sec-title"><span class="eng-sec-num">3</span><span>' + esc(E("engineSecTime", "生效时间")) + '</span></div>',
            '<div id="eng-legacy-panel" class="eng-type-panel" style="display:none">',
            '<div class="eng-grid-2">',
            '<div class="eng-field"><label for="eng-f-time-model">' + esc(E("engineFieldTimeModel", "旧判断方式")) + '</label>' +
            '<select class="sel" id="eng-f-time-model">' +
            '<option value="BLACKLIST"' + sel(v.timeModel === "BLACKLIST") + '>' + esc(E("engineTimeModelBlacklist", "时段内拦截（黑名单）")) + '</option>' +
            '<option value="WHITELIST"' + sel(v.timeModel === "WHITELIST") + '>' + esc(E("engineTimeModelWhitelist", "时段内放行（白名单）")) + '</option>' +
            '<option value="PERIODIC"' + sel(v.timeModel === "PERIODIC") + '>' + esc(E("engineTimeModelPeriodic", "番茄钟（旧）")) + '</option>' +
            '</select></div>',
            '<div class="eng-field" id="eng-field-default-state"><label for="eng-f-default-state">' + esc(E("engineFieldDefaultState", "其他时间")) + '</label>' +
            '<select class="sel" id="eng-f-default-state">' +
            '<option value="ALLOW"' + sel(v.defaultState !== "BLOCK") + '>' + esc(E("engineDefaultAllow", "放行")) + '</option>' +
            '<option value="BLOCK"' + sel(v.defaultState === "BLOCK") + '>' + esc(E("engineDefaultBlock", "拦截")) + '</option>' +
            '</select></div>',
            '</div>',
            '<div class="eng-hint" id="eng-time-hint"></div>',
            '<div id="eng-window-section">',
            '<div class="eng-field"><label>' + esc(E("engineFieldWindows", "时间窗")) + '</label>' +
            '<div class="eng-window-rows" id="eng-window-rows"></div></div>',
            '<div class="eng-chip-row" style="margin-top:8px;">',
            '<button type="button" class="bs" id="eng-add-window">' + icon("plus", 12) + '<span>' + esc(E("engineAddWindow", "添加时段")) + '</span></button>',
            '<span class="eng-hint">' + esc(E("engineDaysHint", "1–7，留空为每天")) + '</span>',
            '</div>',
            '</div>',
            '<div id="eng-periodic-section" style="display:none">',
            '<div class="eng-grid-3">',
            timeField("eng-f-periodic-start", E("enginePeriodicStartAt", "会话开始时刻"), startAt),
            numField("eng-f-focus", E("enginePhaseFocus", "专注分钟"), focus, 1, 1440),
            numField("eng-f-short", E("enginePhaseShort", "休息分钟"), short, 1, 1440),
            '</div>',
            '<div class="eng-grid-3" style="margin-top:10px;">',
            numField("eng-f-long", E("enginePhaseLong", "长休息分钟"), longM, 0, 1440),
            numField("eng-f-long-every", E("engineLongBreakEvery", "长休息间隔（轮）"), longEvery, 0, 100),
            numField("eng-f-cycles", E("engineCycles", "周期数"), cycles, 1, 100),
            '</div>',
            '<div class="eng-grid-2" style="margin-top:10px;">',
            timeField("eng-f-deadline", E("engineDeadline", "截止时刻（可空）"), deadline),
            '<div class="eng-hint" style="align-self:end;">' + esc(E("enginePeriodicHint", "专注/休息拦截，长休息放行")) + '</div>',
            '</div>',
            '</div>',
            '</div>',

            '<div id="eng-panel-pomodoro" class="eng-type-panel" style="display:none">',
            '<div class="eng-type-lead" id="eng-lead-pomodoro"></div>',
            '<div class="eng-grid-3">',
            numField("eng-f-pomo-period", E("enginePomoPeriod", "周期分钟"), v.pomodoro.periodMins, 5, 1440),
            numField("eng-f-pomo-allow", E("enginePomoAllow", "可用分钟"), v.pomodoro.allowMins, 1, 1439),
            timeField("eng-f-pomo-start", E("enginePomoStart", "每天起点"), v.pomodoro.startAt || "00:00"),
            '</div>',
            '<div class="eng-hint">' + esc(E("enginePomoHint", "以每天起点为锚，每个周期先放行 M 分钟、其余时间拦截，循环执行。")) + '</div>',
            '</div>',

            '<div id="eng-panel-gate" class="eng-type-panel" style="display:none">',
            '<div class="eng-type-lead" id="eng-lead-gate"></div>',
            '<div class="eng-grid-3">',
            numField("eng-f-gate-seconds", E("engineGateSeconds", "基础等待（秒）"), v.gate.seconds, 1, 3600),
            numField("eng-f-gate-inc", E("engineGateIncrement", "每次打开 +秒"), v.gate.incrementSeconds, 0, 600),
            '<label class="eng-check" style="align-self:end;"><input type="checkbox" id="eng-f-gate-digits"' +
            chk(v.gate.showDigits !== false) + '><span>' + esc(E("engineGateShowDigits", "显示数字倒计时")) + '</span></label>',
            '</div>',
            '<div class="eng-dir-cards" role="radiogroup" aria-label="' +
            esc(E("engineGateReopen", "倒计时什么时候重新开始")) + '">',
            '<label class="eng-dir-card">' +
            '<input class="eng-dir-input" type="radio" name="eng-gate-reopen" id="eng-gate-reopen-stay" value="stay"' +
            chk(v.gate.reopen === "stay") + '>' +
            '<span class="eng-dir-title">' + esc(E("engineGateReopenStay", "只有离开网站后")) + '</span>' +
            '<span class="eng-dir-desc">' + esc(E("engineGateReopenStayDesc",
                "一直待在这个网站（含子域名）时，新开标签页不再计时；切到别的网站再回来才重新计时。")) + '</span></label>' +
            '<label class="eng-dir-card">' +
            '<input class="eng-dir-input" type="radio" name="eng-gate-reopen" id="eng-gate-reopen-every" value="every"' +
            chk(v.gate.reopen === "every") + '>' +
            '<span class="eng-dir-title">' + esc(E("engineGateReopenEvery", "每次新开标签页")) + '</span>' +
            '<span class="eng-dir-desc">' + esc(E("engineGateReopenEveryDesc",
                "每打开一个新的标签页都要重新计时，等待时间按「每次 +秒」累加。")) + '</span></label>' +
            '<label class="eng-dir-card">' +
            '<input class="eng-dir-input" type="radio" name="eng-gate-reopen" id="eng-gate-reopen-once" value="once"' +
            chk(v.gate.reopen === "once") + '>' +
            '<span class="eng-dir-title">' + esc(E("engineGateReopenOnce", "每个网站每天只拦一次")) + '</span>' +
            '<span class="eng-dir-desc">' + esc(E("engineGateReopenOnceDesc",
                "每个网站每天第一次打开计时一次，之后当天直接打开。")) + '</span></label>',
            '</div>',
            '<div class="eng-hint">' + esc(E("engineGateHint", "打开次数按网站分开算，百度 / 哔哩哔哩不会互相叠加；次数每天 00:00 归零；等待结束后出现「继续」。闸门页不提供解锁或突破。")) + '</div>',
            '</div>',

            '<div id="eng-panel-schedule" class="eng-type-panel" style="display:none">',
            '<div class="eng-type-lead" id="eng-lead-schedule"></div>',
            '<div class="eng-dir-cards" role="radiogroup" aria-label="' + esc(E("engineScheduleDirection", "计划锁定方向")) + '">',
            '<label class="eng-dir-card">' +
            '<input class="eng-dir-input" type="radio" name="eng-sched-direction" id="eng-sched-lock" value="lock"' +
            chk(v.scheduleDirection !== "allow") + '>' +
            '<span class="eng-dir-title">' + esc(E("engineScheduleLock", "锁定选中时段")) + '</span>' +
            '<span class="eng-dir-desc">' + esc(E("engineScheduleLockDesc", "选中的时间拦截，其余放行")) + '</span></label>',
            '<label class="eng-dir-card">' +
            '<input class="eng-dir-input" type="radio" name="eng-sched-direction" id="eng-sched-allow" value="allow"' +
            chk(v.scheduleDirection === "allow") + '>' +
            '<span class="eng-dir-title">' + esc(E("engineScheduleAllow", "只放行选中时段")) + '</span>' +
            '<span class="eng-dir-desc">' + esc(E("engineScheduleAllowDesc", "选中的时间放行，其余拦截")) + '</span></label>',
            '</div>',
            '<div class="eng-cal-wrap">',
            '<div class="eng-cal-head"><span class="eng-cal-hour-col">' + esc(E("engineCalHour", "时")) + '</span>' +
            CAL_DAYS.map(function (d) { return '<span>' + esc(calDayLabel(d)) + '</span>'; }).join("") + '</div>',
            '<div class="eng-cal-scroll">',
            '<div class="eng-cal-grid" id="eng-cal-body"></div>',
            '</div>',
            '</div>',
            '<div class="eng-hint">' + esc(E("engineScheduleGridHint", "按住拖选时段（15 分钟精度）；跨多天自动合并；向上拖过起点可跨午夜，自动拆为两段；单击已有色块删除。")) + '</div>',
            '<div class="eng-field"><label>' + esc(E("engineScheduleSegs", "时段列表（可精确修改）")) + '</label>' +
            '<div class="eng-seg-rows" id="eng-seg-rows"></div></div>',
            '<div class="eng-chip-row">',
            '<button type="button" class="bs" id="eng-add-seg">' + icon("plus", 12) + '<span>' + esc(E("engineAddWindow", "添加时段")) + '</span></button>',
            '<span class="eng-hint">' + esc(E("engineDaysHint", "1–7，留空为每天")) + '</span>',
            '</div>',
            '</div>',

            '<div id="eng-panel-timed" class="eng-type-panel" style="display:none">',
            '<div class="eng-type-lead" id="eng-lead-timed"></div>',
            '<label class="eng-check"><input type="checkbox" id="eng-f-timed-scheduled"' +
            chk(v.timed.scheduled !== false) + '><span>' + esc(E("engineTimedScheduled", "每天固定时刻自动锁")) + '</span></label>',
            '<div id="eng-timed-fields">',
            '<div class="eng-grid-3">',
            timeField("eng-f-timed-start", E("engineTimedStartAt", "锁定时刻"), v.timed.startAt || "22:00"),
            numField("eng-f-timed-duration", E("engineTimedDuration", "锁定时长（分钟）"), v.timed.durationMins, 1, 1440),
            '<div class="eng-field"><label for="eng-f-timed-days">' + esc(E("engineWindowDays", "星期")) + '</label>' +
            '<input class="inp" id="eng-f-timed-days" type="text" autocomplete="off" placeholder="' +
            esc(E("engineDaysPlaceholder", "留空 = 每天")) + '" value="' +
            esc(Array.isArray(v.timed.days) && v.timed.days.length ? v.timed.days.join(",") : "") + '"></div>',
            '</div>',
            '</div>',
            '<div class="eng-hint" id="eng-timed-hint"></div>',
            '</div>',

            '<div id="eng-panel-limit" class="eng-type-panel" style="display:none">',
            '<div class="eng-type-lead" id="eng-lead-limit"></div>',
            '<div class="eng-grid-2">',
            numField("eng-f-limit-mins", E("engineLimitDaily", "每天可用分钟"), v.limit.dailyMins, 1, 1440),
            '<div class="eng-hint" style="align-self:end;">' + esc(E("engineLimitHint", "只统计页面在前台可见的时长；用满后锁到次日 00:00。")) + '</div>',
            '</div>',
            '</div>',
            '</div>',

            '<div id="eng-panel-content" class="eng-type-panel" style="display:none">',
            '<div class="eng-type-lead" id="eng-lead-content"></div>',
            '<div class="eng-field"><label for="eng-f-content-keywords">' + esc(E("engineContentKeywords", "隐藏命中关键词的卡片")) + '</label>' +
            '<textarea class="inp" id="eng-f-content-keywords" rows="2" placeholder="' +
            esc(E("engineContentKeywordsPlaceholder", "短视频, 推荐, 猜你喜欢（逗号 / 空格 / 换行分隔）")) + '"></textarea>' +
            '<div class="eng-hint">' + esc(E("engineContentKeywordsHint", "页面中文字包含关键词的卡片会被隐藏；整段过长的不视为卡片。")) + '</div></div>',
            '<label class="eng-check"><input type="checkbox" id="eng-f-content-scroll"><span>' +
            esc(E("engineContentScroll", "无限流滚动摩擦：滚到上限就停住")) + '</span></label>',
            '<div class="eng-grid-2" style="margin-top:10px;">',
            numField("eng-f-content-screens", E("engineContentScreens", "滚几屏后停住"), v.content ? v.content.screens : 3, 1, 50),
            numField("eng-f-content-daily", E("engineContentDaily", "每天最多滚几屏（0 = 不限）"), v.content ? v.content.dailyScreens : 15, 0, 10000),
            numField("eng-f-content-loads", E("engineContentLoads", "每天最多打开几次（0 = 不限）"), v.content ? v.content.dailyLoads : 0, 0, 10000),
            '</div>',
            '<div class="eng-hint">' + esc(E("engineContentUsageHint", "每次加载可自由滚动前 N 屏；「每天最多」为该站点当天所有加载的总上限（默认 5×N）。用量耗尽后刷新也只能停在顶部，次日 00:00 重置。")) + '</div>',
            '<div class="eng-chip-row" style="margin-top:8px;">',
            '<button type="button" class="bs" id="eng-clear-friction">' + esc(E("engineContentClearUsage", "清零今日统计")) + '</button>',
            '<span class="eng-hint">' + esc(E("engineContentNoNav", "内容屏蔽不拦截页面，不会生成拦截页。")) + '</span>',
            '</div>',
            '</div>',

            '<div class="eng-form-sec" id="eng-sec-unlock">',
            '<div class="eng-sec-title"><span class="eng-sec-num">4</span><span>' + esc(E("engineSecUnlock", "提前解锁")) + '</span></div>',
            '<label class="eng-check"><input type="checkbox" id="eng-f-unlock-enabled"' + chk(v.unlockEnabled) + '><span>' +
            esc(E("engineUnlockEnabled", "开放提前解锁")) + '</span></label>',
            '<div class="eng-chip-row">' +
            methodCb("password", E("engineMethodPassword", "密码")) +
            methodCb("payment_mock", E("engineMethodPaymentMock", "模拟缴费")) +
            methodCb("timed_exemption", E("engineMethodTimedExemption", "限时豁免")) +
            '</div>',
            '<div class="eng-grid-3">',
            numField("eng-f-daily-limit", E("engineDailyLimit", "每日次数上限"), v.dailyLimit, 0, 100),
            numField("eng-f-cooldown", E("engineCooldown", "冷却分钟"), v.cooldownMins, 0, 10080),
            numField("eng-f-exemption", E("engineExemption", "豁免（分钟）"), v.exemptionMins, 1, 1440),
            '</div>',
            '<div class="eng-field"><label for="eng-f-password">' + esc(E("enginePassword", "密码")) + '</label>' +
            '<input class="inp" id="eng-f-password" type="password" autocomplete="new-password" placeholder="' +
            esc(v.hasPassword ? E("enginePasswordKeepHint", "留空 = 不修改现有密码") : E("enginePasswordSetHint", "设置密码")) + '">' +
            '<div class="eng-hint" id="eng-password-hint">' +
            esc(v.hasPassword ? E("enginePasswordKeptHint", "留空 = 不改密码。") : E("enginePasswordNewHint", "用于解锁和修改规则。")) +
            '</div></div>',
            '</div>',

            '<div class="eng-form-sec" id="eng-sec-override">',
            '<div class="eng-sec-title"><span class="eng-sec-num">5</span><span>' + esc(E("engineSecOverride", "突破限制")) + '</span></div>',
            '<div class="eng-ov-cards" role="radiogroup" aria-label="' + esc(E("engineSecOverride", "突破限制")) + '">',
            '<label class="eng-ov-card"><input class="eng-ov-input" type="radio" name="eng-override-mode" id="eng-f-override-open" value="open"' +
            chk(v.overrideMode === "open") + '>' +
            '<span class="eng-ov-title">' + esc(E("engineOverrideOpenShort", "直接打开")) + '</span>' +
            '<span class="eng-ov-desc">' + esc(E("engineOverrideOpenDesc", "点「突破限制」立即放行")) + '</span></label>',
            '<label class="eng-ov-card"><input class="eng-ov-input" type="radio" name="eng-override-mode" id="eng-f-override-reason" value="reason"' +
            chk(v.overrideMode === "reason") + '>' +
            '<span class="eng-ov-title">' + esc(E("engineOverrideReasonShort", "必须写原因")) + '</span>' +
            '<span class="eng-ov-desc">' + esc(E("engineOverrideReasonDesc", "够字数才放行")) + '</span></label>',
            '<label class="eng-ov-card"><input class="eng-ov-input" type="radio" name="eng-override-mode" id="eng-f-override-locked" value="locked"' +
            chk(v.overrideMode === "locked") + '>' +
            '<span class="eng-ov-title">' + esc(E("engineOverrideLockedShort", "不显示按钮")) + '</span>' +
            '<span class="eng-ov-desc">' + esc(E("engineOverrideLockedDesc", "拦截页只留解锁")) + '</span></label>',
            '</div>',
            numField("eng-f-reason-min", E("engineReasonMinChars", "原因最少字数"), v.reasonMinChars, 0, 500, "eng-field-reason-min"),
            '<div class="eng-hint" id="eng-override-hint"></div>',
            '<div class="eng-grid-2" style="margin-top:10px;">',
            numField("eng-f-countdown", E("engineCountdownSeconds", "倒计时（秒）"), v.countdownSeconds, 0, 3600),
            '<div class="eng-field" id="eng-field-countdown-scope"><label>' + esc(E("engineCountdownScope", "倒计时时机")) + '</label>' +
            '<div class="eng-pills" id="eng-countdown-scope-pills" role="radiogroup" aria-label="' +
            esc(E("engineCountdownScope", "倒计时时机")) + '">' +
            '<button type="button" class="eng-pill" data-scope="block" role="radio">' + esc(E("engineCountdownScopeBlock", "拦截时")) + '</button>' +
            '<button type="button" class="eng-pill" data-scope="allow" role="radio">' + esc(E("engineCountdownScopeAllow", "放行前")) + '</button>' +
            '<button type="button" class="eng-pill" data-scope="both" role="radio">' + esc(E("engineCountdownScopeBoth", "两者")) + '</button>' +
            '</div>' +
            '<input type="hidden" id="eng-f-countdown-scope" value="' + esc(v.countdownScope || "block") + '"></div>',
            '</div>',
            '</div>',
            '</div>',

            '<div class="eng-modal-foot">',
            '<button type="button" class="bs" id="eng-form-cancel">' + esc(E("engineCancel", "取消")) + '</button>',
            '<button type="button" class="bp" id="eng-form-save">' + esc(E("engineSave", "保存")) + '</button>',
            '</div>'
        ].join("");
    }

    function createWindowRow(values) {
        var row = document.createElement("div");
        row.className = "eng-window-row";
        var v = values || {};
        setSafeHTML(row, [
            '<div class="eng-field"><label>' + esc(E("engineWindowStart", "开始")) + '</label>' +
            '<input class="inp eng-win-start" type="time" value="' + esc(v.start || "22:00") + '"></div>',
            '<div class="eng-field"><label>' + esc(E("engineWindowEnd", "结束")) + '</label>' +
            '<input class="inp eng-win-end" type="time" value="' + esc(v.end || "07:00") + '"></div>',
            '<div class="eng-field"><label>' + esc(E("engineWindowDays", "星期")) + '</label>' +
            '<input class="inp eng-win-days" type="text" autocomplete="off" placeholder="' +
            esc(E("engineDaysPlaceholder", "留空 = 每天")) + '" value="' +
            esc(v.days == null ? "" : String(v.days)) + '"></div>',
            '<button type="button" class="bs eng-win-del" title="' + esc(E("engineRemove", "移除")) + '">' + icon("close", 12) + '</button>'
        ].join(""));
        var del = row.querySelector(".eng-win-del");
        if (del) del.addEventListener("click", function () { row.remove(); refreshRulePreview(); });
        return row;
    }

    // ── 计划锁定：7×24 周历（小时行 + 15 分钟拖动精度）+ 段列表 ─────
    var CAL_SLOT_MINS = 15;
    var CAL_DAYS = [1, 2, 3, 4, 5, 6, 7];
    var CAL_ROW_H = 27;
    var CAL_H = 24 * CAL_ROW_H;
    var DAY_CN = ["一", "二", "三", "四", "五", "六", "日"];
    function fmtMins(mins) {
        var m = ((Math.round(Number(mins) || 0) % 1440) + 1440) % 1440;
        var h = Math.floor(m / 60), mi = m % 60;
        return (h < 10 ? "0" : "") + h + ":" + (mi < 10 ? "0" : "") + mi;
    }
    function calDayLabel(day) { return E("engineDayPrefix", "周") + DAY_CN[Math.max(0, Math.min(6, Number(day) - 1))]; }
    function currentScheduleDirection() {
        var el = document.querySelector('input[name="eng-sched-direction"]:checked');
        return el && el.value === "allow" ? "allow" : "lock";
    }
    function currentGateReopen() {
        var el = document.querySelector('input[name="eng-gate-reopen"]:checked');
        return gateReopenOf(el && el.value);
    }
    function segDaysOf(seg) {
        var d = null;
        try { d = parseDays(seg && seg.rawDays); } catch (_) { d = undefined; }
        return d === undefined ? [] : d; // null = 每天；[] = 星期填错（不高亮）
    }
    function segStartMins(seg) {
        try { return window.hhmmToMins ? window.hhmmToMins(seg && seg.start) : -1; } catch (_) { return -1; }
    }
    function segEndMins(seg) {
        try { return window.hhmmToMins ? window.hhmmToMins(seg && seg.end) : -1; } catch (_) { return -1; }
    }
    function segRanges(seg) {
        var s = segStartMins(seg), e = segEndMins(seg);
        if (s < 0 || e < 0) return [];
        if (s === e) return [[0, 1440]]; // 全天
        if (s < e) return [[s, e]];
        return [[s, 1440], [0, e]]; // 跨午夜
    }
    function rangeTop(r) { return r[0] / 1440 * CAL_H; }
    function rangeHeight(r) { return Math.max(5, (r[1] - r[0]) / 1440 * CAL_H); }
    function renderScheduleGrid() {
        var body = $("eng-cal-body");
        if (!body) return;
        var scroll = body.parentNode;
        var keepTop = scroll ? scroll.scrollTop : 0;
        var dir = state.modalScheduleDirection === "allow" ? "allow" : "lock";
        var html = ['<div class="eng-cal-hours">' + scheduleHoursHTML() + '</div>'];
        CAL_DAYS.forEach(function (day) {
            var blocks = [];
            state.modalSegs.forEach(function (seg, idx) {
                var days = segDaysOf(seg);
                if (days && days.length && days.indexOf(day) < 0) return;
                segRanges(seg).forEach(function (r) {
                    if (!(r[1] > r[0])) return;
                    var label = fmtMins(r[0]) + "–" + (r[1] >= 1440 ? "24:00" : fmtMins(r[1]));
                    blocks.push('<div class="eng-cal-block is-' + dir + (rangeHeight(r) < 16 ? " is-thin" : "") +
                        '" data-seg="' + idx + '" style="top:' + rangeTop(r).toFixed(2) +
                        'px;height:' + rangeHeight(r).toFixed(2) + 'px" title="' +
                        esc(calDayLabel(day) + " " + label) + '">' + esc(label) + '</div>');
                });
            });
            var cells = [];
            for (var h = 0; h < 24; h++) {
                cells.push('<span class="eng-cal-cell" data-day="' + day + '" data-hour="' + h + '"></span>');
            }
            html.push('<div class="eng-cal-col" data-day="' + day + '">' + cells.join("") + blocks.join("") + '</div>');
        });
        setSafeHTML(body, html.join(""));
        if (scroll) scroll.scrollTop = keepTop;
    }
    function renderSegRows() {
        var host = $("eng-seg-rows");
        if (!host) return;
        host.textContent = "";
        if (!state.modalSegs.length) {
            setSafeHTML(host, '<div class="eng-empty-line">' + esc(E("engineScheduleNoSeg", "还没有时段：在上面的周历里拖选。")) + '</div>');
            return;
        }
        state.modalSegs.forEach(function (seg, idx) {
            var row = document.createElement("div");
            row.className = "eng-seg-row";
            row.setAttribute("data-idx", String(idx));
            setSafeHTML(row, [
                '<label class="eng-seg-field"><span class="eng-seg-lbl">' + esc(E("engineWindowStart", "开始")) + '</span>' +
                '<input class="inp eng-seg-start" type="text" autocomplete="off" placeholder="22:00" value="' + esc(seg.start || "") + '"></label>',
                '<label class="eng-seg-field"><span class="eng-seg-lbl">' + esc(E("engineWindowEnd", "结束")) + '</span>' +
                '<input class="inp eng-seg-end" type="text" autocomplete="off" placeholder="07:00" value="' + esc(seg.end || "") + '"></label>',
                '<label class="eng-seg-field eng-seg-field-days"><span class="eng-seg-lbl">' + esc(E("engineWindowDays", "星期")) + '</span>' +
                '<input class="inp eng-seg-days" type="text" autocomplete="off" placeholder="' +
                esc(E("engineDaysPlaceholder", "留空 = 每天")) + '" value="' + esc(seg.rawDays || "") + '"></label>',
                '<button type="button" class="bs eng-seg-del" title="' + esc(E("engineRemove", "移除")) + '">' + icon("close", 12) + '</button>'
            ].join(""));
            host.appendChild(row);
        });
    }
    function readSegRowsFromDom() {
        var out = [];
        var rows = document.querySelectorAll("#eng-seg-rows .eng-seg-row");
        for (var i = 0; i < rows.length; i++) {
            out.push({
                start: String((rows[i].querySelector(".eng-seg-start") || {}).value || "").trim(),
                end: String((rows[i].querySelector(".eng-seg-end") || {}).value || "").trim(),
                rawDays: String((rows[i].querySelector(".eng-seg-days") || {}).value || "").trim()
            });
        }
        return out;
    }
    function syncSegsFromRows() {
        state.modalSegs = readSegRowsFromDom();
        renderScheduleGrid();
    }
    function mergeDaysInto(a, b) {
        // null = 每天；合并后只要有一边是每天，结果还是每天。
        if (a == null || b == null) return null;
        var out = [];
        a.concat(b).forEach(function (n) { if (out.indexOf(n) < 0) out.push(n); });
        out.sort(function (x, y) { return x - y; });
        return out;
    }
    function addScheduleSeg(start, end, days) {
        var rawDays = Array.isArray(days) && days.length ? days.join(",") : "";
        for (var i = 0; i < state.modalSegs.length; i++) {
            var s = state.modalSegs[i];
            if (s.start === start && s.end === end) {
                var merged = mergeDaysInto(segDaysOf(s), days);
                s.rawDays = merged == null ? "" : merged.join(",");
                return;
            }
        }
        state.modalSegs.push({ start: start, end: end, rawDays: rawDays });
    }
    // 拖选高亮：每次只重画覆盖层，不重建整个周历。
    function paintCalSelection(drag) {
        var body = $("eng-cal-body");
        if (!body) return;
        Array.prototype.forEach.call(body.querySelectorAll(".eng-cal-sel"), function (el) { el.remove(); });
        if (!drag) return;
        var startM = drag.mins0, endM = drag.mins1;
        if (startM === endM) endM = Math.min(1440, startM + CAL_SLOT_MINS);
        var ranges = startM <= endM ? [[startM, endM]] : [[startM, 1440], [0, endM]];
        var dayMin = Math.min(drag.day0, drag.day1), dayMax = Math.max(drag.day0, drag.day1);
        for (var d = dayMin; d <= dayMax; d++) {
            var col = body.querySelector('.eng-cal-col[data-day="' + d + '"]');
            if (!col) continue;
            ranges.forEach(function (r) {
                if (!(r[1] > r[0])) return;
                var sel = document.createElement("div");
                sel.className = "eng-cal-sel";
                sel.style.top = rangeTop(r).toFixed(2) + "px";
                sel.style.height = rangeHeight(r).toFixed(2) + "px";
                col.appendChild(sel);
            });
        }
    }
    function calColFromEvent(e) {
        var t = e && e.target;
        var col = t && t.closest ? t.closest(".eng-cal-col") : null;
        if (col) return col;
        try {
            var el = document.elementFromPoint(e.clientX, e.clientY);
            return el && el.closest ? el.closest(".eng-cal-col") : null;
        } catch (_) { return null; }
    }
    function calMinsFromClientY(col, clientY) {
        var rect = col.getBoundingClientRect();
        var ratio = (Number(clientY) - rect.top) / (rect.height || CAL_H);
        var mins = Math.round((ratio * 1440) / CAL_SLOT_MINS) * CAL_SLOT_MINS;
        return Math.max(0, Math.min(1440, mins));
    }
    function calMinsFromEvent(col, e) {
        if (e && isFinite(Number(e.clientY)) && Number(e.clientY) > 0) {
            return calMinsFromClientY(col, e.clientY);
        }
        // 合成事件没给坐标时，退回格子 / 色块自身的位置（冒烟测试用）。
        var t = e && e.target;
        var cell = t && t.closest ? t.closest(".eng-cal-cell") : null;
        if (cell) return Number(cell.getAttribute("data-hour")) * 60 + 30;
        var block = t && t.closest ? t.closest(".eng-cal-block") : null;
        if (block) {
            var top = parseFloat(block.style.top || "0") || 0;
            return Math.round((top / CAL_H * 1440) / CAL_SLOT_MINS) * CAL_SLOT_MINS;
        }
        return 0;
    }
    function onCalPointerDown(e) {
        if (e.button != null && e.button !== 0) return;
        var col = calColFromEvent(e);
        if (!col || !col.closest("#eng-cal-body")) return;
        e.preventDefault();
        var mins = calMinsFromEvent(col, e);
        var blockEl = e.target && e.target.closest ? e.target.closest(".eng-cal-block") : null;
        state.calDrag = {
            day0: Number(col.getAttribute("data-day")),
            mins0: mins,
            day1: Number(col.getAttribute("data-day")),
            mins1: mins,
            moved: false,
            blockIdx: blockEl ? Number(blockEl.getAttribute("data-seg")) : -1
        };
        paintCalSelection(state.calDrag);
    }
    function onCalPointerMove(e) {
        if (!state.calDrag) return;
        var col = calColFromEvent(e);
        if (!col) return;
        var d = Number(col.getAttribute("data-day"));
        var mins = calMinsFromEvent(col, e);
        if (d !== state.calDrag.day1 || mins !== state.calDrag.mins1) {
            state.calDrag.day1 = d;
            state.calDrag.mins1 = mins;
            state.calDrag.moved = true;
            paintCalSelection(state.calDrag);
        }
    }
    function onCalPointerUp() {
        if (!state.calDrag) return;
        var drag = state.calDrag;
        state.calDrag = null;
        paintCalSelection(null);
        if (!drag.moved) {
            // 单击已有色块 = 删除（要 toast；不弹二次确认）。
            if (drag.blockIdx >= 0 && state.modalSegs[drag.blockIdx]) {
                state.modalSegs.splice(drag.blockIdx, 1);
                renderSegRows();
                renderScheduleGrid();
                refreshRulePreview();
                try { toast(E("engineSegDeleted", "时段已删除"), "ok"); } catch (_) {}
            }
            return;
        }
        var startM = drag.mins0, endM = drag.mins1;
        if (startM === endM) endM = Math.min(1440, startM + CAL_SLOT_MINS);
        var dayMin = Math.min(drag.day0, drag.day1), dayMax = Math.max(drag.day0, drag.day1);
        var days = [];
        for (var d = dayMin; d <= dayMax; d++) days.push(d);
        if (days.length === 7) days = null;
        var ranges = startM <= endM ? [[startM, endM]] : [[startM, 1440], [0, endM]];
        ranges.forEach(function (r) {
            if (!(r[1] > r[0])) return;
            addScheduleSeg(fmtMins(r[0]), r[1] >= 1440 ? "00:00" : fmtMins(r[1]), days);
        });
        renderSegRows();
        renderScheduleGrid();
        refreshRulePreview();
        try { toast(E("engineSegAdded", "已添加时段"), "ok"); } catch (_) {}
    }
    // ── 第 2 段：拦截对象 / 白名单列表编辑器 ──────────────────────────
    function targetKindLabel(kind) {
        if (kind === "url") return E("engineTargetKindUrl", "URL");
        if (kind === "file") return E("engineTargetKindFile", "文件");
        return E("engineTargetKindSite", "网站");
    }
    function targetKindClass(kind) {
        return kind === "url" ? "eng-kind-url" : kind === "file" ? "eng-kind-file" : "eng-kind-site";
    }
    function targetAvatarText(t) {
        var v = String((t && t.value) || "");
        if (t && t.kind === "file") {
            var fm = /[a-zA-Z]/.exec(v);
            return fm ? fm[0].toUpperCase() : "F";
        }
        var m = /[a-z0-9]/i.exec(v.replace(/^[\s*._-]+/, ""));
        return m ? m[0].toUpperCase() : "?";
    }
    function targetDisplayValue(t) {
        if (t && t.kind === "file" && String(t.value) === "*") {
            return E("engineTargetLocalFile", "本地文件 · file:// / 盘符路径");
        }
        return String((t && t.value) || "");
    }
    // 输入解析：文件优先，其次以 / 开头或 host/path 形态 → url，其余当网站。
    function parseTargetLine(raw) {
        var v = String(raw == null ? "" : raw).trim();
        if (!v) return null;
        if (/^file:\/\//i.test(v) || /^[a-zA-Z]:[\\/]/.test(v) || /^\\\\/.test(v)) {
            return { kind: "file", value: v };
        }
        if (/^https?:\/\//i.test(v)) {
            try {
                var u = new URL(v);
                var path = (u.pathname || "/") + (u.search || "");
                if ((!u.pathname || u.pathname === "/") && !u.search) {
                    return { kind: "domain", value: u.hostname };
                }
                return { kind: "url", value: path };
            } catch (_) {
                return { kind: "domain", value: v };
            }
        }
        if (v.charAt(0) === "/") return { kind: "url", value: v };
        // host/path 形态（youtube.com/shorts）：按 URL 前缀匹配。
        if (v.indexOf("/") > 0 && !/\s/.test(v)) return { kind: "url", value: v };
        return { kind: "domain", value: v };
    }
    function renderTargetLists() {
        renderTargetList("block");
        renderTargetList("allow");
    }
    function renderTargetList(group) {
        var host = $(group === "allow" ? "eng-targets-allow" : "eng-targets-block");
        if (!host) return;
        var arr = (state.modalTargets && state.modalTargets[group]) || [];
        var countEl = $(group === "allow" ? "eng-targets-allow-count" : "eng-targets-block-count");
        if (countEl) countEl.textContent = String(arr.length);
        host.textContent = "";
        if (!arr.length) {
            setSafeHTML(host, '<div class="eng-target-empty">' + esc(group === "allow"
                ? E("engineTargetsAllowEmpty", "没有例外对象：所有对象都按这条规则处理")
                : E("engineTargetsBlockEmpty", "还没有拦截对象")) + '</div>');
            return;
        }
        arr.forEach(function (t, idx) {
            var row = document.createElement("div");
            row.className = "eng-target-row";
            row.setAttribute("data-kind", t.kind);
            row.setAttribute("data-idx", String(idx));
            var badge = group === "allow" ? E("engineTargetsAllowBadge", "例外") : targetKindLabel(t.kind);
            setSafeHTML(row, [
                '<span class="eng-target-avatar ' + targetKindClass(t.kind) + '">' + esc(targetAvatarText(t)) + '</span>',
                '<span class="eng-target-value" title="' + esc(t.value) + '">' + esc(targetDisplayValue(t)) + '</span>',
                '<span class="eng-target-badge ' + targetKindClass(t.kind) + '">' + esc(badge) + '</span>',
                '<button type="button" class="eng-target-del" title="' + esc(E("engineRemove", "移除")) + '" aria-label="' +
                esc(E("engineRemove", "移除")) + '">×</button>'
            ].join(""));
            host.appendChild(row);
        });
    }
    function syncTargetHiddenFields() {
        function put(id, val) { var el = $(id); if (el) el.value = val; }
        var block = (state.modalTargets && state.modalTargets.block) || [];
        var allow = (state.modalTargets && state.modalTargets.allow) || [];
        put("eng-f-domains", block.filter(function (t) { return t.kind === "domain"; }).map(function (t) { return t.value; }).join("\n"));
        put("eng-f-files", block.filter(function (t) { return t.kind === "file"; }).map(function (t) { return t.value; }).join("\n"));
        put("eng-f-urls", block.filter(function (t) { return t.kind === "url"; }).map(function (t) { return t.value; }).join("\n"));
        put("eng-f-exceptions", allow.map(function (t) { return t.value; }).join("\n"));
    }
    function addTargetEntry(group) {
        var input = $(group === "allow" ? "eng-target-allow-input" : "eng-target-block-input");
        if (!input) return;
        var entry = parseTargetLine(input.value);
        if (!entry) return;
        var arr = state.modalTargets[group];
        var dup = arr.some(function (t) {
            return t.kind === entry.kind && String(t.value).toLowerCase() === String(entry.value).toLowerCase();
        });
        if (dup) {
            input.value = "";
            try { toast(E("engineTargetExists", "这个对象已经在列表里"), "err"); } catch (_) {}
            return;
        }
        arr.push(entry);
        input.value = "";
        renderTargetLists();
        syncTargetHiddenFields();
        refreshRulePreview();
    }
    function removeTargetEntry(group, idx) {
        var arr = state.modalTargets && state.modalTargets[group];
        if (!arr || !arr[idx]) return;
        arr.splice(idx, 1);
        renderTargetLists();
        syncTargetHiddenFields();
        refreshRulePreview();
    }

    // ── 可视化单选卡片的选中态 ─────────────────────────────────────────
    function syncTypeTileUI() {
        var hidden = $("eng-f-lock-type");
        var cur = hidden ? String(hidden.value || "") : "";
        Array.prototype.forEach.call(document.querySelectorAll("#eng-lock-type-tiles .eng-type-tile"), function (tile) {
            var t = tile.getAttribute("data-lock-type") || "";
            var on = t === cur;
            tile.classList.toggle("is-active", on);
            tile.setAttribute("aria-checked", on ? "true" : "false");
        });
        // 旧规则临时卡：只有还在旧类型（cur === ""）时才显示；改选新类型后隐藏。
        var legacyTile = document.querySelector("#eng-lock-type-tiles .eng-type-tile-legacy");
        if (legacyTile) {
            var hasLegacy = state.modalExisting && !lockTypeOf(state.modalExisting);
            legacyTile.style.display = (hasLegacy && cur === "") ? "" : "none";
        }
    }
    function syncDirectionCards() {
        Array.prototype.forEach.call(document.querySelectorAll(".eng-dir-card"), function (card) {
            var input = card.querySelector('input[name="eng-sched-direction"]');
            card.classList.toggle("is-active", !!(input && input.checked));
        });
    }
    function syncScopePills() {
        var hidden = $("eng-f-countdown-scope");
        var cur = hidden ? String(hidden.value || "block") : "block";
        Array.prototype.forEach.call(document.querySelectorAll("#eng-countdown-scope-pills .eng-pill"), function (btn) {
            var on = btn.getAttribute("data-scope") === cur;
            btn.classList.toggle("is-active", on);
            btn.setAttribute("aria-checked", on ? "true" : "false");
        });
    }
    function syncOverrideCards() {
        Array.prototype.forEach.call(document.querySelectorAll("#eng-sec-override .eng-ov-card"), function (card) {
            var input = card.querySelector('input[name="eng-override-mode"]');
            card.classList.toggle("is-active", !!(input && input.checked));
        });
    }

    function toggleTimedFields() {
        var box = $("eng-f-timed-scheduled");
        var host = $("eng-timed-fields");
        if (host) host.style.display = box && box.checked ? "" : "none";
    }

    // ── 类型面板：切换时保存 / 恢复每类表单值 ───────────────────────────
    function currentLockType() {
        var el = $("eng-f-lock-type");
        if (!el) return state.modalLockType || "SCHEDULE";
        var v = String(el.value || "");
        if (v === "") return "";
        return LOCK_TYPES.indexOf(v) >= 0 ? v : "SCHEDULE";
    }
    function captureTypePanel(t) {
        if (!t || !state.modalTypeCfg[t]) return;
        var cfg = state.modalTypeCfg[t];
        if (t === "POMODORO") {
            cfg.periodMins = clampInt(formValue("eng-f-pomo-period"), 5, 1440, 30);
            cfg.allowMins = clampInt(formValue("eng-f-pomo-allow"), 1, 1439, 5);
            cfg.startAt = formValue("eng-f-pomo-start") || "00:00";
        } else if (t === "GATE") {
            cfg.seconds = clampInt(formValue("eng-f-gate-seconds"), 1, 3600, 10);
            cfg.incrementSeconds = clampInt(formValue("eng-f-gate-inc"), 0, 600, 0);
            cfg.showDigits = formChecked("eng-f-gate-digits");
            cfg.reopen = currentGateReopen();
        } else if (t === "SCHEDULE") {
            state.modalScheduleDirection = currentScheduleDirection();
            state.modalSegs = readSegRowsFromDom();
        } else if (t === "TIMED") {
            cfg.scheduled = formChecked("eng-f-timed-scheduled");
            cfg.startAt = formValue("eng-f-timed-start") || "22:00";
            cfg.durationMins = clampInt(formValue("eng-f-timed-duration"), 1, 1440, 60);
            var d = null;
            try { d = parseDays(formValue("eng-f-timed-days")); } catch (_) { d = null; }
            cfg.days = d === undefined ? null : d;
        } else if (t === "LIMIT") {
            cfg.dailyMins = clampInt(formValue("eng-f-limit-mins"), 1, 1440, 60);
        } else if (t === "CONTENT") {
            cfg.keywords = String(formValue("eng-f-content-keywords") || "")
                .split(/[\s,;，、]+/)
                .map(function (k) { return k.trim().toLowerCase(); })
                .filter(function (k) { return k.length >= 2; });
            cfg.scrollEnabled = formChecked("eng-f-content-scroll");
            cfg.screens = clampInt(formValue("eng-f-content-screens"), 1, 50, 3);
            cfg.dailyScreens = clampInt(formValue("eng-f-content-daily"), 0, 10000, cfg.screens * 5);
            cfg.dailyLoads = clampInt(formValue("eng-f-content-loads"), 0, 10000, 0);
        }
    }
    function setFieldValue(id, v) {
        var el = $(id);
        if (el) el.value = v == null ? "" : String(v);
    }
    function applyTypePanel(t) {
        var cfg = state.modalTypeCfg[t] || {};
        if (t === "POMODORO") {
            setFieldValue("eng-f-pomo-period", clampInt(cfg.periodMins, 5, 1440, 30));
            setFieldValue("eng-f-pomo-allow", clampInt(cfg.allowMins, 1, 1439, 5));
            setFieldValue("eng-f-pomo-start", cfg.startAt || "00:00");
        } else if (t === "GATE") {
            setFieldValue("eng-f-gate-seconds", clampInt(cfg.seconds, 1, 3600, 10));
            setFieldValue("eng-f-gate-inc", clampInt(cfg.incrementSeconds, 0, 600, 0));
            var digits = $("eng-f-gate-digits");
            if (digits) digits.checked = cfg.showDigits !== false;
            var gReopen = gateReopenOf(cfg.reopen);
            ["stay", "every", "once"].forEach(function (mode) {
                var radio = $("eng-gate-reopen-" + mode);
                if (radio) radio.checked = mode === gReopen;
            });
        } else if (t === "SCHEDULE") {
            state.modalScheduleDirection = cfg.direction === "allow" ? "allow" : "lock";
            var lockRadio = $("eng-sched-lock"), allowRadio = $("eng-sched-allow");
            if (lockRadio) lockRadio.checked = state.modalScheduleDirection !== "allow";
            if (allowRadio) allowRadio.checked = state.modalScheduleDirection === "allow";
            renderScheduleGrid();
            renderSegRows();
        } else if (t === "TIMED") {
            var box = $("eng-f-timed-scheduled");
            if (box) box.checked = cfg.scheduled !== false;
            setFieldValue("eng-f-timed-start", cfg.startAt || "22:00");
            setFieldValue("eng-f-timed-duration", clampInt(cfg.durationMins, 1, 1440, 60));
            setFieldValue("eng-f-timed-days", Array.isArray(cfg.days) && cfg.days.length ? cfg.days.join(",") : "");
            toggleTimedFields();
        } else if (t === "LIMIT") {
            setFieldValue("eng-f-limit-mins", clampInt(cfg.dailyMins, 1, 1440, 60));
        } else if (t === "CONTENT") {
            var kwEl = $("eng-f-content-keywords");
            if (kwEl) kwEl.value = Array.isArray(cfg.keywords) ? cfg.keywords.join(", ") : "";
            var scEl = $("eng-f-content-scroll");
            if (scEl) scEl.checked = cfg.scrollEnabled === true;
            setFieldValue("eng-f-content-screens", clampInt(cfg.screens, 1, 50, 3));
            var contentDailyEl = $("eng-f-content-daily");
            var contentScreensNow = clampInt(cfg.screens, 1, 50, 3);
            setFieldValue("eng-f-content-daily", clampInt(cfg.dailyScreens, 0, 10000, contentScreensNow * 5));
            setFieldValue("eng-f-content-loads", clampInt(cfg.dailyLoads, 0, 10000, 0));
            if (contentDailyEl) contentDailyEl.dataset.lastAuto = String(contentScreensNow * 5);
        }
    }
    function syncTypeUI(inner) {
        var t = currentLockType();
        var panels = {
            "": "eng-legacy-panel",
            POMODORO: "eng-panel-pomodoro",
            GATE: "eng-panel-gate",
            SCHEDULE: "eng-panel-schedule",
            TIMED: "eng-panel-timed",
            LIMIT: "eng-panel-limit",
            CONTENT: "eng-panel-content"
        };
        Object.keys(panels).forEach(function (k) {
            var el = $(panels[k]);
            if (el) el.style.display = k === t ? "flex" : "none";
        });
        // GATE 等够时间就放行：整段隐藏第 4（解锁）/ 第 5（突破）。
        // CONTENT 不拦页面：时间 / 解锁 / 突破都没有意义，整段隐藏。
        var isGate = t === "GATE";
        var isContent = t === "CONTENT";
        var secTime = $("eng-sec-time");
        if (secTime) secTime.style.display = isContent ? "none" : "";
        var secUnlock = $("eng-sec-unlock");
        if (secUnlock) secUnlock.style.display = (isGate || isContent) ? "none" : "";
        var secOverride = $("eng-sec-override");
        if (secOverride) secOverride.style.display = (isGate || isContent) ? "none" : "";
        var hint = $("eng-lock-type-hint");
        if (hint) hint.textContent = lockTypeDesc(t);
        if (t === "") syncTimeModelUI(inner);
        if (t === "TIMED") toggleTimedFields();
        syncTypeTileUI();
        syncDirectionCards();
        syncScopePills();
        if (inner && inner.dataset) inner.dataset.lockType = t;
    }

    function syncTimeModelUI(inner) {
        var model = ($("eng-f-time-model") || {}).value || "BLACKLIST";
        var wrap = $("eng-window-section");
        var periodic = $("eng-periodic-section");
        if (wrap) wrap.style.display = model === "PERIODIC" ? "none" : "block";
        if (periodic) periodic.style.display = model === "PERIODIC" ? "block" : "none";
        var defField = $("eng-field-default-state");
        if (defField) defField.style.display = (model === "PERIODIC" || model === "WHITELIST") ? "none" : "";
        var hint = $("eng-time-hint");
        if (hint) {
            hint.textContent = model === "WHITELIST"
                ? E("engineTimeHintWhitelist", "只在下面的时段放行；其余时间始终拦截。")
                : model === "PERIODIC"
                    ? E("engineTimeHintPeriodic", "按专注 / 休息轮换：专注时段拦截，长休息放行。")
                    : E("engineTimeHintBlacklist", "只在下面的时段拦截；其余时间放行。");
        }
        var def = $("eng-f-default-state");
        var prevModel = inner && inner.dataset ? inner.dataset.timeModel : "";
        if (def) {
            if (model === "WHITELIST") {
                // 进入白名单前记住原来的默认状态，切回黑名单时还原；
                // 否则「切一下模型再保存」会把黑名单规则悄悄变成全天拦截。
                if (inner && inner.dataset && prevModel && prevModel !== "WHITELIST") {
                    inner.dataset.prevDefaultState = def.value;
                }
                def.value = "BLOCK";
                def.disabled = true;
            } else {
                def.disabled = false;
                if (prevModel === "WHITELIST" && inner && inner.dataset) {
                    def.value = inner.dataset.prevDefaultState || "ALLOW";
                }
            }
        }
        if (inner && inner.dataset) inner.dataset.timeModel = model;
    }
    function syncOverrideUI(inner) {
        var mode = selectedOverrideMode();
        var reasonField = $("eng-field-reason-min");
        if (reasonField) reasonField.style.display = mode === "reason" ? "" : "none";
        var hint = $("eng-override-hint");
        if (hint) {
            hint.textContent = mode === "locked"
                ? E("engineOverrideHintLocked", "拦截页不显示突破按钮；改 / 删 / 关这条规则都要密码。")
                : mode === "reason"
                    ? E("engineOverrideHintReason", "拦截页要写够原因才放行；修改规则不需要密码。")
                    : E("engineOverrideHintOpen", "拦截页点「突破限制」直接打开；修改规则不需要密码。");
            hint.style.color = mode === "locked" ? "var(--red)" : "";
        }
        syncOverrideCards();
        if (inner && inner.dataset) inner.dataset.overrideMode = mode;
    }

    function formValue(id) {
        var el = $(id);
        return el ? String(el.value || "") : "";
    }
    function formChecked(id) {
        var el = $(id);
        return !!(el && el.checked);
    }
    function previewWindowRows() {
        var out = [];
        var rows = document.querySelectorAll("#eng-window-rows .eng-window-row");
        for (var i = 0; i < rows.length; i++) {
            out.push({
                start: String((rows[i].querySelector(".eng-win-start") || {}).value || ""),
                end: String((rows[i].querySelector(".eng-win-end") || {}).value || ""),
                rawDays: String((rows[i].querySelector(".eng-win-days") || {}).value || "").trim()
            });
        }
        return out;
    }
    function previewTimeText() {
        var lockType = currentLockType();
        if (lockType === "POMODORO") {
            return ET("engineTypeSummaryPomodoro", "每 {0} 分钟可用 {1} 分钟（起点 {2}）", [
                formValue("eng-f-pomo-period") || "30",
                formValue("eng-f-pomo-allow") || "5",
                formValue("eng-f-pomo-start") || "00:00"
            ]);
        }
        if (lockType === "GATE") {
            var gBase = formValue("eng-f-gate-seconds") || "10";
            var gInc = Number(formValue("eng-f-gate-inc")) || 0;
            var gText = gInc > 0
                ? ET("engineTypeSummaryGateInc", "每次打开等 {0} 秒（每次 +{1} 秒）", [gBase, gInc])
                : ET("engineTypeSummaryGate", "每次打开等 {0} 秒", [gBase]);
            var gPreviewMode = currentGateReopen();
            if (gPreviewMode !== "every") gText += "（" + gateReopenShort(gPreviewMode) + "）";
            if (!formChecked("eng-f-gate-digits")) gText += "（" + E("engineGateNoDigits", "不显示数字") + "）";
            return gText;
        }
        if (lockType === "SCHEDULE") {
            var segs2 = readSegRowsFromDom();
            return ET("engineTypeSummarySchedule", "周历 {0} 段，{1}选中时段", [
                segs2.length,
                currentScheduleDirection() === "allow"
                    ? E("engineScheduleAllowShort", "只放行") : E("engineScheduleLockShort", "锁定")
            ]);
        }
        if (lockType === "TIMED") {
            if (!formChecked("eng-f-timed-scheduled")) {
                return ET("engineTypeSummaryTimedManual", "手动「立即锁定」{0} 分钟",
                    [formValue("eng-f-timed-duration") || "60"]);
            }
            return ET("engineTypeSummaryTimed", "每天 {0} 锁 {1} 分钟（可立即锁定）", [
                formValue("eng-f-timed-start") || "22:00",
                formValue("eng-f-timed-duration") || "60"
            ]);
        }
        if (lockType === "LIMIT") {
            return ET("engineTypeSummaryLimit", "每天可用 {0} 分钟，超出锁到次日",
                [formValue("eng-f-limit-mins") || "60"]);
        }
        var model = formValue("eng-f-time-model") || "BLACKLIST";
        if (model === "PERIODIC") {
            var focus = formValue("eng-f-focus") || "25";
            var brk = formValue("eng-f-short") || "5";
            var text = ET("engineAnatomyPeriodic", "专注 {0} 分 → 休息 {1} 分", [focus, brk]);
            if (Number(formValue("eng-f-long")) > 0 && Number(formValue("eng-f-long-every")) > 0) {
                text += ET("engineAnatomyPeriodicLong", "；每 {0} 轮长休息 {1} 分",
                    [formValue("eng-f-long-every"), formValue("eng-f-long")]);
            }
            return text;
        }
        var segs = previewWindowRows();
        var white = model === "WHITELIST";
        var restBlock = white || formValue("eng-f-default-state") === "BLOCK";
        if (!segs.length) {
            return restBlock ? E("engineAnatomyAllBlock", "全天拦截")
                : E("engineAnatomyNoBlock", "不拦截");
        }
        var text = "";
        if (segs.length === 1) {
            var parsed = parseDays(segs[0].rawDays);
            var dtxt = parsed === null ? E("engineEveryDay", "每天")
                : parsed === undefined ? segs[0].rawDays : daysText(parsed);
            text = dtxt + " " + (segs[0].start || "22:00") + "–" + (segs[0].end || "07:00");
        } else {
            text = ET("engineAnatomySegs", "{0} 个时段", [segs.length]);
        }
        text += " " + (white ? E("engineAnatomyAllow", "放行") : E("engineAnatomyBlock", "拦截"));
        text += restBlock ? E("engineAnatomyOtherBlock", "；其余时间拦截") : E("engineAnatomyOtherAllow", "；其余时间放行");
        return text;
    }
    function syncActionFields() {
        var scopeField = $("eng-field-countdown-scope");
        if (scopeField) scopeField.style.display = Number(formValue("eng-f-countdown")) > 0 ? "" : "none";
    }
    function setTextContent(id, text) {
        var el = $(id);
        if (el) el.textContent = text || "";
    }
    // 每类面板顶部的一句白话说明（随输入里的数字实时更新）。
    function refreshTypeLeads() {
        var pomoAllow = clampInt(formValue("eng-f-pomo-allow"), 1, 1439, 5);
        var gateSecs = clampInt(formValue("eng-f-gate-seconds"), 1, 3600, 10);
        var timedMins = clampInt(formValue("eng-f-timed-duration"), 1, 1440, 60);
        var limitMins = clampInt(formValue("eng-f-limit-mins"), 1, 1440, 60);
        setTextContent("eng-lead-pomodoro", ET("engineLeadPomodoro",
            "周期内先放行 {0} 分钟，剩下时间拦截，循环", [pomoAllow]));
        setTextContent("eng-lead-gate", ET("engineLeadGate",
            "每次打开先等 {0} 秒，等够出现「继续」", [gateSecs]));
        setTextContent("eng-lead-schedule", E("engineLeadSchedule",
            "周历里选中的时段按方向拦截或放行"));
        setTextContent("eng-lead-timed", ET("engineLeadTimed",
            "每天固定时刻自动锁 {0} 分钟，也可以在规则卡上点「立即锁定」马上锁", [timedMins]));
        setTextContent("eng-lead-limit", ET("engineLeadLimit",
            "每天累计用满 {0} 分钟后锁到次日 00:00", [limitMins]));
        setTextContent("eng-timed-hint", ET("engineTimedManualHint",
            "不勾也能在规则卡上点「立即锁定」马上锁 {0} 分钟", [timedMins]));
    }
    function refreshRulePreview() {
        var host = $("eng-live-rows");
        if (!host) return;
        syncActionFields();
        refreshTypeLeads();
        var targets = [];
        lines($("eng-f-domains")).forEach(function (v) {
            targets.push(v === "*.*" ? v + "（" + E("engineAllWeb", "全网") + "）" : v);
        });
        lines($("eng-f-files")).forEach(function (v) { targets.push("file:" + v); });
        lines($("eng-f-urls")).forEach(function (v) { targets.push(v); });
        var exCount = lines($("eng-f-exceptions")).length;
        var targetText = targets.length
            ? (targets.length > 3 ? targets.slice(0, 3).join("、") + " " + ET("engineMoreTargets", "等 {0} 个", [targets.length])
                : targets.join("、"))
            : E("engineAnatomyNoTarget", "未设置对象");
        if (exCount) targetText += "（" + ET("enginePreviewAllowCount", "例外 {0} 个", [exCount]) + "）";
        var mode = selectedOverrideMode();
        var modeMin = clampInt(formValue("eng-f-reason-min"), 0, 500, 0);
        var strength = mode === "locked" ? E("engineAnatomyLocked", "不可突破 · 关闭需密码")
            : mode === "reason" ? E("engineAnatomyReasonMode", "需原因 · 关闭不要密码")
                : E("engineAnatomyOpen", "可突破 · 关闭不要密码");
        var overrideText = mode === "locked" ? E("engineOverrideLocked", "不可突破")
            : mode === "reason"
                ? (modeMin > 0 ? ET("engineAnatomyReason", "需写原因 ≥{0} 字", [modeMin]) : E("engineAnatomyReasonAny", "需写原因"))
                : E("engineOverrideOpen", "可突破");
        if (currentLockType() === "GATE") {
            strength = E("engineGateStrength", "闸门：等够时间自动放行");
            overrideText = E("engineGateNoOverride", "闸门页面不显示突破");
        }
        var actions = [];
        var cd = Number(formValue("eng-f-countdown"));
        if (cd > 0) {
            var scope = formValue("eng-f-countdown-scope");
            var scopeText = scope === "allow" ? E("engineCountdownScopeAllow", "放行前")
                : scope === "both" ? E("engineCountdownScopeBoth", "两者")
                    : E("engineCountdownScopeBlock", "拦截时");
            actions.push(ET("engineAnatomyCountdown", "倒计时 {0} 秒", [cd]) + "（" + scopeText + "）");
        }
        var actionText = actions.length ? actions.join(" · ") : E("engineAnatomyDirect", "直接拦截");
        var unlockText = E("engineUnlockNone", "无提前解锁");
        if (formChecked("eng-f-unlock-enabled")) {
            var methods = [];
            var cbs = document.querySelectorAll(".eng-method-cb");
            for (var i = 0; i < cbs.length; i++) {
                if (cbs[i].checked) methods.push(testMethodLabel(cbs[i].value));
            }
            unlockText = (methods.join(" / ") || E("engineMethodPassword", "密码")) +
                " · " + ET("engineDailyLimitShort", "每日 {0} 次", [formValue("eng-f-daily-limit") || "1"]);
        }
        var rows = [
            [E("engineLayerTarget", "对象"), targetText],
            [E("engineLayerTime", "时间"), previewTimeText()],
            [E("engineLayerStrength", "强度"), strength],
            [E("engineLayerAction", "动作"), actionText],
            [E("engineLayerUnlock", "解锁"), unlockText],
            [E("engineLayerOverride", "突破"), overrideText]
        ];
        setSafeHTML(host, rows.map(function (r) {
            return '<span class="eng-live-k">' + esc(r[0]) + '</span>' +
                '<span class="eng-live-v">' + esc(r[1]) + '</span>';
        }).join(""));
    }

    function formError(text) {
        var el = $("eng-form-error");
        if (!el) { showError(text); return; }
        el.textContent = text || "";
        el.style.display = text ? "block" : "none";
        try { toast(text, "err"); } catch (_) {}
    }
    function setFormBusy(busy) {
        var btn = $("eng-form-save");
        if (!btn) return;
        btn.disabled = !!busy;
        btn.textContent = busy ? E("engineSaving", "保存中…") : E("engineSave", "保存");
    }

    function bindRuleForm(inner) {
        var cancel = $("eng-form-cancel");
        if (cancel) cancel.addEventListener("click", closeRuleModal);
        var x = inner.querySelector(".eng-modal-x");
        if (x) x.addEventListener("click", closeRuleModal);
        inner.addEventListener("input", function (e) {
            var t = e.target;
            if (!t || !t.classList || !t.classList.contains("eng-num")) return;
            // 只允许整数：输入 7.5 时截断成 7，不把点号吃掉拼成 75。
            var clean = String(t.value || "").split(".")[0].replace(/[^\d]/g, "");
            if (clean !== t.value) t.value = clean;
        });
        inner.addEventListener("blur", function (e) {
            var t = e.target;
            if (!t || !t.classList || !t.classList.contains("eng-num")) return;
            if (t.value === "") return;
            var n = parseInt(t.value, 10);
            var lo = parseInt(t.getAttribute("data-min"), 10);
            var hi = parseInt(t.getAttribute("data-max"), 10);
            if (isNaN(n)) n = isNaN(lo) ? 0 : lo;
            if (!isNaN(lo) && n < lo) n = lo;
            if (!isNaN(hi) && n > hi) n = hi;
            t.value = String(n);
            refreshRulePreview();
        }, true);
        var add = $("eng-add-window");
        if (add) {
            add.addEventListener("click", function () {
                var host = $("eng-window-rows");
                if (host) host.appendChild(createWindowRow(null));
                refreshRulePreview();
            });
        }
        var model = $("eng-f-time-model");
        if (model) model.addEventListener("change", function () { syncTimeModelUI(inner); refreshRulePreview(); });
        // 锁定类型下拉：旧规则改选新类型时先确认「会清掉旧时段 / 周期设置」。
        var typeSel = $("eng-f-lock-type");
        if (typeSel) {
            typeSel.dataset.prevType = state.modalLockType;
            typeSel.addEventListener("change", async function () {
                var prev = typeSel.dataset.prevType != null ? typeSel.dataset.prevType : "";
                var next = currentLockType();
                if (prev === "" && next !== "") {
                    typeSel.value = "";
                    syncTypeUI(inner);
                    refreshRulePreview();
                    var ok = false;
                    try {
                        ok = await showConfirm(
                            E("engineTypeSwitchTitle", "切换锁定类型"),
                            E("engineTypeSwitchMsg", "切换类型会清除旧的时段 / 周期设置，确定继续？"),
                            { isDestructive: true, confirmText: E("engineTypeSwitchBtn", "切换类型") }
                        );
                    } catch (_) { ok = false; }
                    if (!ok) return;
                    typeSel.value = next;
                }
                captureTypePanel(prev);
                typeSel.dataset.prevType = next;
                applyTypePanel(next);
                syncTypeUI(inner);
                refreshRulePreview();
            });
        }
        // 锁定类型卡片：写回 hidden input，复用原来的 change 流程（含旧规则确认）。
        Array.prototype.forEach.call(inner.querySelectorAll("#eng-lock-type-tiles .eng-type-tile"), function (tile) {
            tile.addEventListener("click", function () {
                var hidden = $("eng-f-lock-type");
                var val = tile.getAttribute("data-lock-type") || "";
                if (!hidden || hidden.value === val) return;
                hidden.value = val;
                hidden.dispatchEvent(new Event("change"));
            });
        });
        // 计划锁定：方向 / 周历 / 段列表
        Array.prototype.forEach.call(inner.querySelectorAll('input[name="eng-sched-direction"]'), function (radio) {
            radio.addEventListener("change", function () {
                state.modalScheduleDirection = currentScheduleDirection();
                syncDirectionCards();
                renderScheduleGrid();
                refreshRulePreview();
            });
        });
        var calBody = $("eng-cal-body");
        if (calBody) calBody.addEventListener("mousedown", onCalPointerDown);
        var addSeg = $("eng-add-seg");
        if (addSeg) {
            addSeg.addEventListener("click", function () {
                state.modalSegs.push({ start: "22:00", end: "07:00", rawDays: "" });
                renderSegRows();
                renderScheduleGrid();
                refreshRulePreview();
            });
        }
        var segRows = $("eng-seg-rows");
        if (segRows) {
            segRows.addEventListener("change", function (e) {
                if (e.target && e.target.closest && e.target.closest(".eng-seg-row")) syncSegsFromRows();
            });
            segRows.addEventListener("click", function (e) {
                var btn = e.target && e.target.closest ? e.target.closest(".eng-seg-del") : null;
                if (!btn) return;
                var row = btn.closest(".eng-seg-row");
                if (row) {
                    row.remove();
                    syncSegsFromRows();
                    refreshRulePreview();
                }
            });
        }
        var timedBox = $("eng-f-timed-scheduled");
        if (timedBox) timedBox.addEventListener("change", function () { toggleTimedFields(); refreshRulePreview(); });
        // 内容屏蔽：改「每次屏数」时，若「每天总量」还是自动值（5×），自动跟着改。
        var contentScreensInput = $("eng-f-content-screens");
        if (contentScreensInput) {
            contentScreensInput.addEventListener("input", function () {
                var sc = clampInt(contentScreensInput.value, 1, 50, 3);
                var auto = String(sc * 5);
                var dailyEl = $("eng-f-content-daily");
                if (dailyEl && (!dailyEl.value || dailyEl.value === dailyEl.dataset.lastAuto)) {
                    dailyEl.value = auto;
                    dailyEl.dataset.lastAuto = auto;
                    dailyEl.dispatchEvent(new Event("input", { bubbles: true }));
                } else if (dailyEl) {
                    dailyEl.dataset.lastAuto = auto;
                }
            });
        }
        // 内容屏蔽：清零「按站按天」的滚动用量（全局一张表，和具体规则无关）。
        var clearFriction = $("eng-clear-friction");
        if (clearFriction) clearFriction.addEventListener("click", async function () {
            try {
                await sLocal({ contentFrictionUsage: {} });
                toast(E("engineContentCleared", "今日统计已清零"), "ok");
            } catch (_) {}
        });
        // 第 2 段：两组对象列表（添加按钮 / 回车 / 删除）。列表在 #eng-targets-* 里动态渲染。
        function wireTargetGroup(group, inputId, addId, listId) {
            var input = $(inputId), addBtn = $(addId), list = $(listId);
            if (addBtn) addBtn.addEventListener("click", function () { addTargetEntry(group); });
            if (input) {
                input.addEventListener("keydown", function (e) {
                    if (e.key === "Enter") { e.preventDefault(); addTargetEntry(group); }
                });
            }
            if (list) {
                list.addEventListener("click", function (e) {
                    var btn = e.target && e.target.closest ? e.target.closest(".eng-target-del") : null;
                    if (!btn) return;
                    var row = btn.closest(".eng-target-row");
                    if (!row) return;
                    removeTargetEntry(group, Number(row.getAttribute("data-idx")));
                });
            }
        }
        wireTargetGroup("block", "eng-target-block-input", "eng-target-block-add", "eng-targets-block");
        wireTargetGroup("allow", "eng-target-allow-input", "eng-target-allow-add", "eng-targets-allow");
        // 倒计时时机：3 个 pill。
        Array.prototype.forEach.call(inner.querySelectorAll("#eng-countdown-scope-pills .eng-pill"), function (btn) {
            btn.addEventListener("click", function () {
                var hidden = $("eng-f-countdown-scope");
                if (hidden) hidden.value = btn.getAttribute("data-scope") || "block";
                syncScopePills();
                refreshRulePreview();
            });
        });
        Array.prototype.forEach.call(inner.querySelectorAll('input[name="eng-override-mode"]'), function (radio) {
            radio.addEventListener("change", function () { syncOverrideUI(inner); refreshRulePreview(); });
        });
        var save = $("eng-form-save");
        if (save) save.addEventListener("click", function () { submitRuleForm(); });
        inner.addEventListener("input", refreshRulePreview);
        inner.addEventListener("change", refreshRulePreview);
    }

    function lines(el) {
        if (!el) return [];
        return String(el.value || "").split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean);
    }
    // 返回 null = 每天；数组 = 指定星期；undefined = 格式错误
    function parseDays(text) {
        var s = String(text == null ? "" : text).trim();
        if (!s) return null;
        var parts = s.split(/[,，\s]+/);
        var out = [];
        for (var i = 0; i < parts.length; i++) {
            var p = parts[i];
            if (!p) continue;
            if (!/^[1-7]$/.test(p)) return undefined;
            var n = Number(p);
            if (out.indexOf(n) < 0) out.push(n);
        }
        out.sort(function (a, b) { return a - b; });
        return out.length ? out : null;
    }
    function normHhmm(v, dflt) {
        try {
            var m = window.hhmmToMins ? window.hhmmToMins(v) : -1;
            if (m < 0) return dflt;
            return window.minsToHhmm ? window.minsToHhmm(m) : v;
        } catch (_) { return dflt; }
    }
    function targetKindOfLine(v) {
        var s = String(v || "").trim().toLowerCase();
        if (s.indexOf("file:") === 0) return "file";
        if (/^[a-z]:[\\/]/i.test(v) || v.charAt(0) === "/" || v.indexOf("\\\\") === 0) return "file";
        return "domain";
    }

    async function submitRuleForm() {
        var existing = state.modalExisting;
        var raw = {};
        try { raw = existing ? (state.rawById[existing.id] || {}) : {}; } catch (_) { raw = {}; }
        var name = (($("eng-f-name") || {}).value || "").trim();
        var lockType = currentLockType();
        var overrideMode = selectedOverrideMode();
        var overrideReasonMin = clampInt(($("eng-f-reason-min") || {}).value, 0, 500, 0);
        var timeModel = ($("eng-f-time-model") || {}).value || "BLACKLIST";
        if (TIME_MODELS.indexOf(timeModel) < 0) timeModel = "BLACKLIST";
        var defaultState = ($("eng-f-default-state") || {}).value === "BLOCK" ? "BLOCK" : "ALLOW";
        if (timeModel === "WHITELIST") defaultState = "BLOCK";
        // 闸门等够时间就放行：第 4 / 5 段整段隐藏，参数按默认（可突破 / 不解锁）保存。
        // 内容屏蔽不拦页面，同样不需要解锁 / 突破。
        if (lockType === "GATE" || lockType === "CONTENT") { overrideMode = "open"; overrideReasonMin = 0; }

        // 对象层直接读两组列表（kind 由输入解析决定；白名单保留原 kind）。
        var targets = ((state.modalTargets && state.modalTargets.block) || []).map(function (t) {
            return { kind: t.kind, value: t.value };
        });
        var exceptions = ((state.modalTargets && state.modalTargets.allow) || []).map(function (t) {
            return { kind: t.kind, value: t.value };
        });
        if (!targets.length && !exceptions.length && (!state.modalTargets || !state.modalTargets.block)) {
            // 兜底：state 丢失时退回旧 hidden 字段，保证读取路径不炸。
            lines($("eng-f-domains")).forEach(function (v) { targets.push({ kind: "domain", value: v }); });
            lines($("eng-f-files")).forEach(function (v) { targets.push({ kind: "file", value: v }); });
            lines($("eng-f-urls")).forEach(function (v) { targets.push({ kind: "url", value: v }); });
            exceptions = lines($("eng-f-exceptions")).map(function (v) {
                return { kind: targetKindOfLine(v), value: v };
            });
        }
        if (!name) { formError(E("engineErrNoName", "请填写规则名称")); return; }
        if (!targets.length) { formError(E("engineErrNoTarget", "请至少填写一个对象域名、文件路径或 URL 路径")); return; }

        var segments = [];
        var typeConfig = {};
        if (!lockType) {
            // 旧规则 / 旧行为：timeModel + 时间窗 / 旧周期完全照阶段 1 保存，一行语义不改。
            if (timeModel === "PERIODIC") {
                var pseg = periodSegmentOf(existing);
                var focus = clampInt(($("eng-f-focus") || {}).value, 1, 1440, 25);
                var shortM = clampInt(($("eng-f-short") || {}).value, 1, 1440, 5);
                var longM = clampInt(($("eng-f-long") || {}).value, 0, 1440, 15);
                var longEvery = clampInt(($("eng-f-long-every") || {}).value, 0, 100, 4);
                var cycles = clampInt(($("eng-f-cycles") || {}).value, 1, 100, 4);
                var deadlineVal = ($("eng-f-deadline") || {}).value || "";
                var startAt = normHhmm(($("eng-f-periodic-start") || {}).value, "09:00");
                if (!(focus > 0)) { formError(E("engineErrPeriodic", "专注时长必须大于 0 分钟")); return; }
                if (longM > 0 && longEvery < 1) {
                    formError(E("engineErrLongBreakEvery", "设置了长休息时，间隔至少 1 轮"));
                    return;
                }
                segments.push({
                    id: pseg && pseg.id ? pseg.id : undefined,
                    kind: "periodic",
                    state: "BLOCK",
                    startAt: startAt,
                    phases: [
                        { name: E("enginePhaseFocusName", "专注"), kind: "focus", state: "BLOCK", durationMins: focus },
                        { name: E("enginePhaseShortName", "短休息"), kind: "short_break", state: "BLOCK", durationMins: shortM }
                    ],
                    longBreakEvery: longEvery,
                    longBreak: longM > 0
                        ? { name: E("enginePhaseLongName", "长休息"), kind: "long_break", state: "ALLOW", durationMins: longM }
                        : null,
                    cycles: cycles,
                    deadline: deadlineVal ? normHhmm(deadlineVal, "") : null,
                    repeat: "daily",
                    crossDay: false,
                    onClockAnomaly: "block",
                    runtimeKey: pseg && pseg.runtimeKey ? pseg.runtimeKey : undefined
                });
            } else {
                var rows = Array.prototype.slice.call(document.querySelectorAll("#eng-window-rows .eng-window-row"));
                // 允许 0 个时间窗：defaultState=BLOCK 时表示「全天拦截」（对象白名单/全网强制）；
                // defaultState=ALLOW 时表示永不进入 BLOCK（等价停用时间层）。
                for (var i = 0; i < rows.length; i++) {
                    var sv = (rows[i].querySelector(".eng-win-start") || {}).value || "";
                    var ev2 = (rows[i].querySelector(".eng-win-end") || {}).value || "";
                    var dv = (rows[i].querySelector(".eng-win-days") || {}).value || "";
                    var sm = window.hhmmToMins ? window.hhmmToMins(sv) : -1;
                    var em = window.hhmmToMins ? window.hhmmToMins(ev2) : -1;
                    if (sm < 0 || em < 0) { formError(E("engineErrWindow", "时间窗的开始 / 结束必须是 HH:mm")); return; }
                    var days = parseDays(dv);
                    if (days === undefined) { formError(E("engineErrDays", "星期只能填 1–7 的数字，或留空表示每天")); return; }
                    segments.push({
                        kind: "daily",
                        state: timeModel === "WHITELIST" ? "ALLOW" : "BLOCK",
                        start: window.minsToHhmm ? window.minsToHhmm(sm) : sv,
                        end: window.minsToHhmm ? window.minsToHhmm(em) : ev2,
                        days: days
                    });
                }
            }
        } else if (lockType === "SCHEDULE") {
            var dir = currentScheduleDirection();
            timeModel = dir === "allow" ? "WHITELIST" : "BLACKLIST";
            defaultState = dir === "allow" ? "BLOCK" : "ALLOW";
            var segRows2 = readSegRowsFromDom();
            for (var si = 0; si < segRows2.length; si++) {
                var segRow = segRows2[si];
                var sMins = window.hhmmToMins ? window.hhmmToMins(segRow.start) : -1;
                var eMins = window.hhmmToMins ? window.hhmmToMins(segRow.end) : -1;
                if (sMins < 0 || eMins < 0) {
                    formError(E("engineErrSegTime", "时段的开始 / 结束必须是 HH:mm（24:00 请写 00:00）"));
                    return;
                }
                var segDays = parseDays(segRow.rawDays);
                if (segDays === undefined) { formError(E("engineErrDays", "星期只能填 1–7 的数字，或留空表示每天")); return; }
                segments.push({
                    kind: "daily",
                    state: dir === "allow" ? "ALLOW" : "BLOCK",
                    start: window.minsToHhmm ? window.minsToHhmm(sMins) : segRow.start,
                    end: window.minsToHhmm ? window.minsToHhmm(eMins) : segRow.end,
                    days: segDays
                });
            }
            typeConfig.schedule = { direction: dir };
        } else if (lockType === "POMODORO") {
            timeModel = "PERIODIC";
            defaultState = "ALLOW";
            var periodMins = clampInt(formValue("eng-f-pomo-period"), 5, 1440, 30);
            var allowMins = clampInt(formValue("eng-f-pomo-allow"), 1, 1439, 5);
            if (allowMins >= periodMins) {
                formError(E("engineErrPomodoro", "可用分钟必须小于周期分钟"));
                return;
            }
            typeConfig.pomodoro = {
                periodMins: periodMins,
                allowMins: allowMins,
                startAt: normHhmm(formValue("eng-f-pomo-start"), "00:00")
            };
        } else if (lockType === "GATE") {
            timeModel = "BLACKLIST";
            defaultState = "BLOCK";
            var gateSeconds = clampInt(formValue("eng-f-gate-seconds"), 1, 3600, 10);
            var gateInc = clampInt(formValue("eng-f-gate-inc"), 0, 600, 0);
            if (gateSeconds < 1) { formError(E("engineErrGate", "基础等待至少 1 秒")); return; }
            typeConfig.gate = {
                seconds: gateSeconds,
                incrementSeconds: gateInc,
                showDigits: formChecked("eng-f-gate-digits"),
                reopen: currentGateReopen()
            };
        } else if (lockType === "TIMED") {
            timeModel = "BLACKLIST";
            defaultState = "ALLOW";
            var timedScheduled = formChecked("eng-f-timed-scheduled");
            var timedStart = normHhmm(formValue("eng-f-timed-start"), "22:00");
            var timedDuration = clampInt(formValue("eng-f-timed-duration"), 1, 1440, 60);
            var timedDays = parseDays(formValue("eng-f-timed-days"));
            if (timedDays === undefined) { formError(E("engineErrDays", "星期只能填 1–7 的数字，或留空表示每天")); return; }
            if (timedScheduled) {
                var timedStartM = window.hhmmToMins ? window.hhmmToMins(timedStart) : 0;
                var timedEndM = (timedStartM + timedDuration) % 1440;
                segments.push({
                    kind: "daily",
                    state: "BLOCK",
                    start: window.minsToHhmm ? window.minsToHhmm(timedStartM) : timedStart,
                    end: window.minsToHhmm ? window.minsToHhmm(timedEndM) : "00:00",
                    days: timedDays
                });
            }
            typeConfig.timed = {
                scheduled: timedScheduled,
                startAt: timedStart,
                durationMins: timedDuration,
                days: timedDays
            };
        } else if (lockType === "LIMIT") {
            timeModel = "BLACKLIST";
            defaultState = "ALLOW";
            typeConfig.limit = { dailyMins: clampInt(formValue("eng-f-limit-mins"), 1, 1440, 60) };
        } else if (lockType === "CONTENT") {
            // 内容屏蔽不拦页面：没有时段 / 解锁 / 突破。
            timeModel = "BLACKLIST";
            defaultState = "ALLOW";
            var contentKeywords = String(formValue("eng-f-content-keywords") || "")
                .split(/[\s,;，、]+/)
                .map(function (k) { return k.trim().toLowerCase(); })
                .filter(function (k) { return k.length >= 2; });
            var contentScroll = formChecked("eng-f-content-scroll");
            if (!contentKeywords.length && !contentScroll) {
                formError(E("engineErrContentEmpty", "请至少填一个关键词，或打开滚动摩擦"));
                return;
            }
            var contentScreens = clampInt(formValue("eng-f-content-screens"), 1, 50, 3);
            typeConfig.content = {
                keywords: contentKeywords,
                scrollFriction: {
                    enabled: contentScroll,
                    screens: contentScreens,
                    dailyScreens: clampInt(formValue("eng-f-content-daily"), 0, 10000, contentScreens * 5),
                    dailyLoads: clampInt(formValue("eng-f-content-loads"), 0, 10000, 0)
                }
            };
        }

        var methods = Array.prototype.slice.call(document.querySelectorAll(".eng-method-cb:checked"))
            .map(function (cb) { return cb.value; });
        var unlockEnabled = !!($("eng-f-unlock-enabled") && $("eng-f-unlock-enabled").checked);
        if (lockType === "GATE" || lockType === "CONTENT") unlockEnabled = false;
        var passwordCfg = (existing && existing.unlockConfig && existing.unlockConfig.password) || null;
        var pwInput = $("eng-f-password");
        var pw = pwInput ? pwInput.value : "";
        if (pw) {
            try {
                if (typeof window.createPasswordHash !== "function") {
                    throw new Error(engineLibMissingText());
                }
                var hashStr = await window.createPasswordHash(pw);
                if (typeof window.passwordHashToConfig === "function") {
                    passwordCfg = window.passwordHashToConfig(hashStr) || passwordCfg;
                }
            } catch (err) {
                formError((err && err.message) || E("enginePasswordHashFailed", "密码哈希失败"));
                return;
            }
            if (!passwordCfg) { formError(E("enginePasswordHashFailed", "密码哈希失败")); return; }
        }
        // 不可突破的规则，改 / 删 / 关都要密码：没密码就先拦在表单里。
        if (overrideMode === "locked" && !passwordCfg) {
            formError(E("engineErrLockedPassword", "「不可突破」规则要先设置密码，否则无法验证就改不回来了"));
            return;
        }
        // 开了提前解锁却没有可选方式 / 选了密码却没设密码，保存后拦截页会给出一个点了必失败的按钮。
        if (unlockEnabled && !methods.length) {
            formError(E("engineErrUnlockMethods", "请至少选择一种解锁方式"));
            return;
        }
        if (unlockEnabled && methods.indexOf("password") >= 0 && !passwordCfg) {
            formError(E("engineErrUnlockPassword", "选择了密码解锁，请先设置密码"));
            return;
        }

        var base = {};
        try { base = raw ? JSON.parse(JSON.stringify(raw)) : {}; } catch (_) { base = {}; }
        if (base.targets) { delete base.domain; delete base.urlPaths; }
        // 阶段 1 删除的旧字段不要跟着旧快照回写。
        delete base.enforcement;
        if (base.protectionConfig) delete base.protectionConfig.blockPage;
        var now = Date.now();
        var exemptionMinsValue = clampInt(($("eng-f-exemption") || {}).value, 1, 1440, 5);
        var dailyLimitValue = clampInt(($("eng-f-daily-limit") || {}).value, 0, 100, 1);
        var hasPayment = methods.indexOf("payment_mock") >= 0;
        var hasTimed = methods.indexOf("timed_exemption") >= 0;
        if (unlockEnabled && dailyLimitValue < 1) {
            formError(E("engineErrDailyLimit", "每日次数至少 1；不想解锁就关掉提前解锁"));
            return;
        }
        var countdownScope = ($("eng-f-countdown-scope") || {}).value;
        if (["block", "allow", "both"].indexOf(countdownScope) < 0) countdownScope = "block";
        var countdownSecondsValue = clampInt(($("eng-f-countdown") || {}).value, 0, 3600, 0);
        if (lockType === "GATE") countdownSecondsValue = 0;
        // 不可突破的规则没有「拦截时」动作区（拦截页只有解锁入口）；
        // 用户设了倒计时却选「拦截时」= 永远不执行。保存时改成「两者」，
        // 让它在解锁成功 / ALLOW 段打开时真的生效。
        if (overrideMode === "locked" && countdownSecondsValue > 0 && countdownScope === "block") {
            countdownScope = "both";
        }
        var draft = Object.assign(base, {
            id: base.id || ("engine_" + now.toString(36) + "_" + Math.random().toString(36).slice(2, 7)),
            name: name,
            enabled: base.enabled !== false,
            overrideConfig: {
                mode: overrideMode,
                reasonMinChars: overrideMode === "reason" ? overrideReasonMin : 0
            },
            timeModel: timeModel,
            defaultState: defaultState,
            targets: targets,
            exceptions: exceptions,
            segments: segments,
            unlockConfig: {
                enabled: unlockEnabled,
                methods: methods,
                dailyLimit: dailyLimitValue,
                cooldownMins: clampInt(($("eng-f-cooldown") || {}).value, 0, 10080, 0),
                exemptionMins: exemptionMinsValue,
                scope: (base.unlockConfig && base.unlockConfig.scope) || "segment",
                requireReason: !!(base.unlockConfig && base.unlockConfig.requireReason),
                reasonMinChars: (base.unlockConfig && base.unlockConfig.reasonMinChars) || 0,
                password: passwordCfg,
                paymentMock: { enabled: hasPayment, priceLabel: E("engineMethodPaymentMock", "模拟缴费"), provider: "mock" },
                timedExemption: { enabled: hasTimed, mins: exemptionMinsValue },
                admin: { enabled: false }
            },
            actionConfig: {
                countdownSeconds: countdownSecondsValue,
                countdownScope: countdownScope,
                reminder: base.actionConfig && base.actionConfig.reminder
            },
            createdAt: Number(base.createdAt) || now,
            updatedAt: now
        });
        // 阶段 2：只保留当前锁定类型的配置；旧规则不改类型时（lockType 空）保持阶段 1 字段不动。
        if (lockType) {
            draft.lockType = lockType;
            ["pomodoro", "gate", "schedule", "timed", "limit", "content"].forEach(function (k) { delete draft[k]; });
            Object.assign(draft, typeConfig);
        } else {
            delete draft.lockType;
            ["pomodoro", "gate", "schedule", "timed", "limit", "content"].forEach(function (k) { delete draft[k]; });
        }

        var normalized = null;
        try { normalized = window.normalizeRule(draft); } catch (_) { normalized = null; }
        if (!normalized) { formError(E("engineInvalid", "规则配置不合法")); return; }
        if (normalized._configErrors && normalized._configErrors.length) {
            formError(E("engineInvalid", "规则配置不合法") + " (" + normalized._configErrors.join(", ") + ")");
            return;
        }

        setFormBusy(true);
        var res = await sendEngine(PROTOCOL.RULE_SAVE, { rule: draft });
        res = await ensureAuth(res, normalized, function (token) {
            return sendEngine(PROTOCOL.RULE_SAVE, { rule: draft, authToken: token });
        });
        setFormBusy(false);
        if (!res || !res.ok) {
            if (res && res.cancelled) return;
            formError(engineErrorText(res, "engineSaveFailed", "保存规则失败"));
            return;
        }
        closeRuleModal();
        toast(existing ? E("engineSaved", "规则已保存") : E("engineCreated", "规则已创建"), "ok");
        await afterMutation();
    }

    // ── 规则测试器：不改设置、不真的拦截，只回答「这个网址 + 这个时间会怎样」──
    function pad2(n) { return (n < 10 ? "0" : "") + n; }
    function datetimeLocalValue(ts) {
        try {
            var d = new Date(ts);
            return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) +
                "T" + pad2(d.getHours()) + ":" + pad2(d.getMinutes());
        } catch (_) { return ""; }
    }
    function testModelLabel(m) {
        if (m === "WHITELIST") return E("engineTestModelWhitelist", "时段放行");
        if (m === "PERIODIC") return E("engineTestModelPeriodic", "番茄钟");
        return E("engineTestModelBlacklist", "时段拦截");
    }
    function testMethodLabel(m) {
        if (m === "password") return E("engineMethodPassword", "密码");
        if (m === "payment_mock") return E("engineMethodPaymentMock", "模拟缴费");
        if (m === "timed_exemption") return E("engineMethodTimedExemption", "限时豁免");
        return m;
    }
    function runRuleTest() {
        var out = $("eng-test-out");
        if (!out) return;
        var raw = (($("eng-test-url") || {}).value || "").trim();
        if (!raw) {
            setSafeHTML(out, '<div class="eng-test-empty">' + esc(E("engineTestNeedUrl", "先填一个网址。")) + '</div>');
            return;
        }
        var url = raw;
        if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) url = "https://" + url;
        var parsed = null;
        try { parsed = new URL(url); } catch (_) {}
        if (!parsed || !parsed.hostname) {
            setSafeHTML(out, '<div class="eng-test-empty">' + esc(E("engineTestBadUrl", "网址格式不对，试试 youtube.com/watch?v=...")) + '</div>');
            return;
        }
        if (typeof window.evaluateOpenRequest !== "function" || typeof window.createClock !== "function") {
            setSafeHTML(out, '<div class="eng-test-empty">' + esc(engineLibMissingText()) + '</div>');
            return;
        }
        var timeVal = (($("eng-test-time") || {}).value || "");
        var ts = timeVal ? new Date(timeVal).getTime() : Date.now();
        if (!isFinite(ts)) ts = Date.now();
        var tz = "";
        try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch (_) {}
        var clock = window.createClock({
            now: function () { return ts; },
            timezone: function () { return tz || undefined; },
            anomaly: function () { return null; },
            runtime: runtimeForKey
        });
        var host = String(parsed.hostname || "").replace(/^www\./, "").toLowerCase();
        var decision = null;
        try {
            decision = window.evaluateOpenRequest({
                target: { kind: "domain", value: host, url: parsed.href },
                rules: state.rules,
                clock: clock,
                grants: state.grants,
                unlockUsage: state.usage,
                settings: {}
            });
        } catch (err) {
            setSafeHTML(out, '<div class="eng-test-empty">' + esc((err && err.message) || E("engineTestFailed", "测试失败")) + '</div>');
            return;
        }
        renderRuleTest(out, decision, ts, host, parsed.href);
    }
    function renderRuleTest(out, decision, ts, host, fullUrl) {
        var verdict = decision.decision;
        var isAllow = verdict === "ALLOW";
        var isAnomaly = verdict === "TIME_ANOMALY";
        var cls = isAllow ? "is-allow" : "is-block";
        var label = isAllow ? E("engineTestAllow", "会放行")
            : isAnomaly ? E("engineTestAnomaly", "会拦截（系统时间异常）")
                : E("engineTestBlock", "会拦截");
        // 合并后的突破档位：locked > reason > open。
        var pageMode = "";
        var pageMin = 0;
        var bp = decision.blockPage || null;
        if (bp && bp.overrideMode) {
            pageMode = normalizeOverrideMode(bp.overrideMode);
            pageMin = clampInt(bp.overrideReasonMinChars, 0, 500, 0);
        }
        if (!pageMode && !isAllow) {
            (decision.details || []).forEach(function (d) {
                if (!d || d.state !== "BLOCK") return;
                var m = overrideModeOf({ overrideConfig: d.override });
                pageMode = stricterOverrideMode(pageMode, m);
                if (m === "reason") pageMin = Math.max(pageMin, clampInt(d.override && d.override.reasonMinChars, 0, 500, 0));
            });
        }
        if (!decision.details.length) {
            setSafeHTML(out, [
                '<div class="eng-test-verdict is-allow">' + esc(label) + '</div>',
                '<div class="eng-test-meta">' + esc(fmtClock(ts)) + ' · ' + esc(host) + '</div>',
                '<div class="eng-test-empty">' + esc(E("engineTestNoRule", "没有规则适用于这个地址（已关闭的规则不参与）。")) + '</div>',
                '<div class="eng-test-note">' + esc(E("engineTestNote", "仅按规则模拟，不会真的拦截，也不会消耗解锁次数。")) + '</div>'
            ].join(""));
            return;
        }
        var rows = [];
        decision.details.forEach(function (d) {
            var mode = overrideModeOf({ overrideConfig: d.override });
            var locked = mode === "locked";
            var block = d.state === "BLOCK";
            var rule = ruleByIdInState(d.ruleId) || {};
            var lockType = String(d.lockType || rule.lockType || "").toUpperCase();
            if (LOCK_TYPES.indexOf(lockType) < 0) lockType = "";
            var note = lockType ? lockTypeLabel(lockType) : testModelLabel(d.timeModel);
            if (lockType === "GATE") {
                note += " · " + ET("engineTestGateWait", "会先等 {0} 秒", [gateWaitSecondsFor(rule)]);
            } else if (lockType === "LIMIT") {
                var limitTotal = clampInt((lockTypeCfg(rule, "LIMIT") || {}).dailyMins, 1, 1440, 60);
                note += " · " + ET("engineTestLimitUsage", "今日已用 {0} / {1} 分钟",
                    [limitUsageMinsFor(rule), limitTotal]);
            }
            if (d.phase && (d.phase.name || d.phase.kind)) note += " · " + (d.phase.name || d.phase.kind);
            if (d.reason === "EARLY_UNLOCK") note += " · " + E("engineTestGranted", "提前解锁中");
            if (d.nextChangeAt) note += " · " + fmtClock(d.nextChangeAt) + " " + E("engineTestSwitch", "切换");
            else note += " · " + E("engineTestNoSwitch", "不会自动切换");
            if (block && d.unlock && d.unlock.enabled) {
                var ms = (d.unlock.methods || []).map(testMethodLabel);
                note += " · " + E("engineTestUnlock", "解锁") + "：" + (ms.join(" / ") || "—") +
                    "（" + E("engineTestRemaining", "今日剩") + " " + d.unlock.remainingToday + " " + E("engineTestTimes", "次") + "）";
            }
            rows.push('<div class="eng-test-rule">' +
                '<span class="eng-badge ' + (locked ? "enf" : "norm") + '">' +
                esc(overrideBadgeText(mode)) + '</span>' +
                '<span class="eng-test-rule-name">' + esc(d.ruleName || d.ruleId) + '</span>' +
                '<span class="eng-state ' + (block ? "st-block" : "st-allow") + '">' +
                esc(block ? E("engineStatusBlocking", "拦截中") : E("engineStatusAllowing", "放行中")) + '</span>' +
                '<span class="eng-test-rule-note">' + esc(note) + '</span>' +
                '</div>');
        });
        var acts = [];
        var act = decision.actions || {};
        if (!isAllow) {
            if (Number(act.countdownSeconds) > 0) acts.push(E("engineTestCountdown", "倒计时") + " " + act.countdownSeconds + " " + E("engineTestSeconds", "秒"));
            var gateSecs = 0;
            decision.details.forEach(function (d) {
                if (!d || d.state !== "BLOCK") return;
                var gr = ruleByIdInState(d.ruleId) || {};
                var glt = String(d.lockType || gr.lockType || "").toUpperCase();
                if (glt === "GATE") gateSecs = Math.max(gateSecs, gateWaitSecondsFor(gr));
            });
            if (gateSecs > 0) acts.push(ET("engineTestGateWait", "会先等 {0} 秒", [gateSecs]));
            // 闸门页面本来就不显示突破卡：只有 gate 规则命中时别写「可以突破」。
            var blockDetails = decision.details.filter(function (d) { return d && d.state === "BLOCK"; });
            var gateOnly = blockDetails.length > 0 && blockDetails.every(function (d) {
                var gr2 = ruleByIdInState(d.ruleId) || {};
                return String(d.lockType || gr2.lockType || "").toUpperCase() === "GATE";
            });
            if (gateOnly) {
                acts.push(E("engineTestGateNoOverride", "闸门页面不显示突破卡"));
            } else if (isAnomaly) {
                acts.push(E("engineTestCannotOverrideAnomaly", "时间异常时不能突破"));
            } else if (pageMode === "locked") {
                acts.push(E("engineTestCannotOverride", "不可突破"));
            } else if (pageMode === "reason") {
                acts.push(pageMin > 0
                    ? ET("engineTestOverrideReasonMin", "需写原因 ≥{0} 字", [pageMin])
                    : E("engineTestOverrideReason", "需写原因"));
            } else if (pageMode === "open") {
                acts.push(E("engineTestCanOverride", "可以突破"));
            }
        }
        setSafeHTML(out, [
            '<div class="eng-test-verdict ' + cls + '">' + esc(label) + '</div>',
            '<div class="eng-test-meta">' + esc(fmtClock(ts)) + ' · ' + esc(host) + '</div>',
            rows.join(""),
            acts.length ? '<div class="eng-test-actions">' + esc(acts.join(" · ")) + '</div>' : '',
            '<div class="eng-test-note">' + esc(E("engineTestNote", "仅按规则模拟，不会真的拦截，也不会消耗解锁次数。")) +
            ' ' + esc(E("engineTestExemptNote", "不含全局免打扰与登录域名豁免。")) + '</div>'
        ].join(""));
    }

    function ensureTestModal() {
        var ov = $("engine-test-modal");
        if (ov) return ov;
        ov = document.createElement("div");
        ov.id = "engine-test-modal";
        ov.className = "overlay hide";
        setSafeHTML(ov, [
            '<div class="eng-modal eng-test-modal" role="dialog" aria-modal="true">',
            '<div class="eng-modal-head">',
            '<div><div class="ctit">' + esc(E("engineTestTitle", "验证规则")) + '</div>',
            '<p class="eng-modal-desc">' + esc(E("engineTestSub", "输入网址和时间，看规则会怎么判；不会真的拦截。")) + '</p></div>',
            '<button type="button" class="bs eng-modal-x" aria-label="' + esc(E("engineClose", "关闭")) + '">' + icon("close", 14) + '</button>',
            '</div>',
            '<div class="eng-modal-body">',
            '<div class="eng-test-form">',
            '<input class="inp" id="eng-test-url" type="text" autocomplete="off" placeholder="' +
            esc(E("engineTestUrlPlaceholder", "https://www.youtube.com/watch?v=...")) + '">',
            '<input class="inp" id="eng-test-time" type="datetime-local">',
            '<button type="button" class="bp" id="eng-test-run">' + esc(E("engineTestRun", "测试")) + '</button>',
            '</div>',
            '<div id="eng-test-out" class="eng-test-out"></div>',
            '</div>',
            '</div>'
        ].join(""));
        document.body.appendChild(ov);
        ov.querySelector(".eng-modal-x").addEventListener("click", closeTestModal);
        ov.addEventListener("click", function (e) { if (e.target === ov) closeTestModal(); });
        ov.querySelector("#eng-test-run").addEventListener("click", runRuleTest);
        ov.querySelector("#eng-test-url").addEventListener("keydown", function (e) {
            if (e.key === "Enter") { e.preventDefault(); runRuleTest(); }
        });
        var t = ov.querySelector("#eng-test-time");
        t.addEventListener("focus", function () { if (!t.value) t.value = datetimeLocalValue(Date.now()); });
        return ov;
    }
    function openTestModal() {
        var ov = ensureTestModal();
        var t = $("eng-test-time");
        if (t && !t.value) t.value = datetimeLocalValue(Date.now());
        ov.classList.remove("hide");
        setTimeout(function () { var u = $("eng-test-url"); if (u) u.focus(); }, 30);
    }
    function closeTestModal() {
        var ov = $("engine-test-modal");
        if (ov) ov.classList.add("hide");
    }

    // ── 卡片外壳 + 入口 ────────────────────────────────────────────────
    function createCard() {
        var card = document.createElement("div");
        card.className = "eng-stack";
        card.id = CARD_ID;
        setSafeHTML(card, [
            '<div class="eng-head">',
            '<div class="eng-title-wrap">',
            '<div class="ctit eng-ctit">' + icon("shield", 18) + '<span>' + esc(E("engineRulesTitle", "规则引擎")) + '</span></div>',
            '<div class="eng-sub">' + esc(E("engineRulesDesc", "按时间拦截网站；点卡片可编辑。")) + '</div>',
            '</div>',
            '<div class="eng-head-actions">',
            '<button type="button" class="bs eng-test-btn" id="engine-test-btn" title="' + esc(E("engineTestTitle", "验证规则")) + '">' +
            icon("play", 13) + '<span>' + esc(E("engineTestOpen", "验证")) + '</span></button>',
            '<button type="button" class="bs eng-refresh-btn" id="engine-refresh-btn" title="' + esc(E("engineRefreshTitle", "重新读取规则与状态")) + '">' +
            icon("refresh", 13) + '<span>' + esc(E("engineRefresh", "刷新")) + '</span></button>',
            '<button type="button" class="bp eng-new-btn" id="engine-new-btn">' + icon("plus", 14) + '<span>' + esc(E("engineNewRule", "新建规则")) + '</span></button>',
            '</div>',
            '</div>',
            '<div id="engine-inline-error" class="eng-inline-error" style="display:none"></div>',
            '<div id="engine-rules-list" class="eng-rules-list"></div>'
        ].join(""));
        var newBtn = card.querySelector(".eng-new-btn");
        if (newBtn) newBtn.addEventListener("click", function () { openRuleModal(null); });
        var refreshBtn = card.querySelector(".eng-refresh-btn");
        if (refreshBtn) refreshBtn.addEventListener("click", function () { refreshCard(true); });
        var testOpen = card.querySelector("#engine-test-btn");
        if (testOpen) testOpen.addEventListener("click", openTestModal);
        // 卡还没进 DOM 时 getElementById 找不到内部节点，等一拍再刷新。
        setTimeout(function () { refreshCard(false); }, 0);
        ensureAutoRefresh();
        return card;
    }

    // 卡片上的状态 / 时间轴 / 下一切换都是按时刻算的：页面一直开着也要跟着走，
    // 否则过了一个 BLOCK 边界仍显示「放行中」。30s 一次，页面隐藏时跳过。
    var autoRefreshTimer = null;
    function ensureAutoRefresh() {
        if (autoRefreshTimer) return;
        autoRefreshTimer = setInterval(function () {
            if (!document.getElementById(CARD_ID)) return;
            if (document.visibilityState === "hidden") return;
            refreshCard(false);
        }, 30000);
        try {
            document.addEventListener("visibilitychange", function () {
                if (!document.hidden && document.getElementById(CARD_ID)) refreshCard(false);
            });
        } catch (_) {}
    }

    // 外部（旧规则表保存 / storage 变化）改到 blockRules 时自动刷新卡片
    try {
        if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.onChanged) {
            chrome.storage.onChanged.addListener(function (changes, area) {
                if (area !== "local") return;
                // 今日状态（限时用量 / 闸门次数 / 手动锁定）变化也要刷新卡片。
                if (!changes.blockRules && !changes.engineGrants && !changes.engineUnlockUsage &&
                    !changes.engineLimitUsage && !changes.engineGateOpens && !changes.engineTimedLocks) return;
                if (!$("engine-rules-card")) return;
                if (state.suppressStorageUntil && Date.now() < state.suppressStorageUntil) return;
                if (state.debounce) clearTimeout(state.debounce);
                state.debounce = setTimeout(function () {
                    state.debounce = null;
                    if (state.suppressStorageUntil && Date.now() < state.suppressStorageUntil) return;
                    refreshCard(false);
                }, 150);
            });
        }
    } catch (_) {}

    window.FFEngineRules = {
        createCard: createCard,
        refresh: function () { return refreshCard(false); },
        openNew: function () { openRuleModal(null); },
        open: function (rule) { openRuleModal(rule || null); },
        state: state
    };
    // 旧「快速加规则」入口（类别页 / 网站榜）统一改开新规则引擎弹窗。
    window.openAddOrEditModal = function () { openRuleModal(null); };
})();
