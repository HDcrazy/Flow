import { uid, sanitizeDomain, formatTime12 } from "./modules/utils-helpers.js";
import { catColor, catLabel, allCats } from "./modules/category-helpers.js";
import { updDots, showPass, checkGate, promptPinIfEnabled, initPinEventListeners } from "./modules/pin-security.js";
import { init as initEngineRulesUI } from "./modules/engine-rules-ui.js";

var $ = function (e) {
    return document.getElementById(e)
},
    siteCategories = {},
    visitedSites = [],
    hiddenDefaultSites = [];

window.siteCategories = siteCategories;
window.siteCats = siteCategories;
window.hiddenDefaultSites = hiddenDefaultSites;

var selectedCat = "all";
// 网站分类折叠状态：{ [cat]: true=收起 / false=展开 }；没记录过的默认收起
var catGroupCollapsed = null;
// FF v6.16: CAT_META 从 constants.js 读，popup.js 与 dashboard.js 共用一份。
var CAT_META = self.CAT_META || {};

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

// 规则页三 pane（锁定规则 / 网站分类 / 页面微调）的静态切换。
// 原来由 ffV612 运行时注入；现在骨架在 index.html 里，这里只接线。
function initSiteManagerTabs() {
    const sm = $("tab-sitemanager");
    if (!sm || sm.dataset.tabsBound === "1") return;
    sm.dataset.tabsBound = "1";
    sm.querySelectorAll(".sm-tab").forEach(btn => {
        btn.addEventListener("click", () => {
            const pane = btn.getAttribute("data-pane");
            sm.querySelectorAll(".sm-tab").forEach(b => {
                const on = b === btn;
                b.classList.toggle("is-active", on);
                b.setAttribute("aria-selected", on ? "true" : "false");
            });
            sm.querySelectorAll(".sm-pane").forEach(el => {
                el.classList.toggle("is-active", el.id === "sm-pane-" + pane);
            });
            if (pane === "tweaks") renderGranularBlocksUI();
        });
    });
}
initSiteManagerTabs();

// 网站分类搜索（原来在 initDashboardModal 里，旧规则弹窗删除后单独留下）
(function initCategorySearch() {
    const el = $("cat-sites-search");
    if (!el || el.dataset.bound === "1") return;
    el.dataset.bound = "1";
    let timer = null;
    el.addEventListener("input", () => {
        clearTimeout(timer);
        timer = setTimeout(renderCategories, 150);
    });
})();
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
    // 天视图的单日「日均」没有意义：直接隐藏第二张卡（HTML 结构保留，其他档位复用）。
    const avgMetric = document.querySelector("#az-hero .az-metric:nth-child(2)");
    if (avgMetric) avgMetric.style.display = azView === "day" ? "none" : "";
    const set = (id, val, html) => {
        azPut(id + "-val", val);
        const sub = $(id + "-sub");
        if (sub) setSafeHTML(sub, html || "");
    };
    // 「日均」只由第二张卡展示；屏幕时间卡不再重复一遍。
    const subFor = (v, cmpV, upGood) => cmpSt
        ? (azT("azChangeVs", [fmt(cmpV)]) || "") + azDiffChip(v, cmpV, upGood)
        : "";
    set("az-screen", fmt(cur.screen), subFor(cur.screen, cmpSt ? cmpSt.screen : 0, false));
    set("az-avg", fmt(cur.avgPerDay), cmpSt && cmpSt.avgPerDay
        ? (azT("azChangeVs", [fmt(cmpSt.avgPerDay)]) || "") + azDiffChip(cur.avgPerDay, cmpSt.avgPerDay, true)
        : "");
    // 天视图：1 天 vs 1 天的 -0% / +0% 没有信息量，不显示 delta。
    set("az-active", String(cur.activeKeys.length), cmpSt && azView !== "day"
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
            // 图形本身已经按时长画比例；可见图例只留百分比，时长留一份 hidden 给读屏 / 冒烟。
            + '<span class="az-dist-secs num" hidden>' + fmt(secs) + '</span>'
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
            // 图例只负责认颜色；具体时长在 tooltip / 纵轴里看，不在图例里重复。
            el.innerHTML = '<i style="background:' + row[0] + '"></i>' + escHTML(row[1]);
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
        // 口径统一：日均 = 区间总时长 / 区间自然天数（hero 卡）；热力图这里只说有记录天数。
        const txt = azT("azRecordedDays", [String(active)]);
        sumEl.textContent = txt || ("有记录 " + active + " 天");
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
        "analytics" === t && loadAnalytics();
        "settings" === t && loadExtendedSettings();
        "sitemanager" === t && (async () => { await Promise.all([loadCategories(), loadVisitedSites(), loadExtendedSettings()]); renderCategories(); renderGranularBlocksUI(); })();

    })
});

// Bug #5 fix: accept pre-loaded settings to avoid double gSync when called alongside loadSettings
async function loadExtendedSettings(preloadedSettings) {
    var e = preloadedSettings || (await gSync(["settings"])).settings || {};
    if ($("tab-limit-input") && ($("tab-limit-input").value = e.tabLimit || 0), 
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
    "tab-limit-input", "tog-badge", "tog-idle-badge",
    "idle-timeout-sel", "welcome-back-thresh-sel", "max-gap-sel",
    "tog-media", "min-visit-sel", "tog-track-local", "tog-incognito", "day-rollover-sel", "lang-sel"
];
let ffAutoSaveTimer = null;
async function ffAutoSaveSettings() {
    try {
        const prev = (await gSync(["settings"])).settings || {};
        const next = { ...prev };
        if ($("tab-limit-input")) next.tabLimit = parseInt($("tab-limit-input").value) || 0;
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

    if ("analytics" === initialTab) { loadAnalytics(); }
    else if ("settings" === initialTab) loadExtendedSettings();
    else if ("sitemanager" === initialTab) { (async () => { await Promise.all([loadCategories(), loadVisitedSites(), loadExtendedSettings()]); renderCategories(); renderGranularBlocksUI(); })(); }
}();
// ============================================================
// FF v4.7 — Backup/Restore + Cool-downs wiring
// ============================================================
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
// 规则引擎（v2）卡 —— 实现在 ./modules/engine-rules-ui.js
//   index.html 里静态写出 #engine-rules-card；这里只注入 dashboard 侧依赖并填充。
//   对外形状 window.FFEngineRules（createCard / refresh / openNew / open / state）不变。
// =====================================================================
var engineRulesUI = initEngineRulesUI({
    $: $,
    toast: toast,
    t_: t_,
    escHTML: typeof escHTML === "function" ? escHTML : null,
    setSafeHTML: typeof setSafeHTML === "function" ? setSafeHTML : null,
    msg: typeof msg === "function" ? msg : null,
    gLocal: typeof gLocal === "function" ? gLocal : null,
    sLocal: typeof sLocal === "function" ? sLocal : null,
    showConfirm: showConfirm,
    getLocale: getLocale,
    FlowIcons: typeof FlowIcons !== "undefined" ? FlowIcons : (window.FlowIcons || null)
});
if (engineRulesUI) engineRulesUI.createCard();
