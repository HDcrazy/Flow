/**
 * Category Helper Utilities for Flow Dashboard
 * Handles category accent colors, emojis and labels.
 */

// Timer presets were removed with the Pomodoro/Focus feature; kept as a
// pass-through so the dashboard import keeps resolving.
export function getPresetName(id, name) {
    return name || id;
}

export function catColor(e) {
    const colors = (typeof CAT_COLORS !== "undefined" && CAT_COLORS) ? CAT_COLORS : null;
    const meta = (typeof CAT_META !== "undefined" && CAT_META) ? CAT_META : {};
    if (colors && colors[e]) return colors[e];
    return (meta[e] || { color: "#555555" }).color || "#555555";
}

export function catEmoji(e) {
    const emojis = (typeof CAT_EMOJI !== "undefined" && CAT_EMOJI) ? CAT_EMOJI : null;
    const meta = (typeof CAT_META !== "undefined" && CAT_META) ? CAT_META : {};
    if (emojis && emojis[e]) return emojis[e];
    return (meta[e] || { emoji: "🏷️" }).emoji || "🏷️";
}

export function catLabel(e, t) {
    const tr = (typeof t_ === "function") ? t_ : (k => k);
    var key = "cat" + e.charAt(0).toUpperCase() + e.slice(1);
    var trans = tr(key);
    var label = (trans && trans !== key) ? trans : null;
    if (!label) {
        const labels = (typeof CAT_LABELS !== "undefined" && CAT_LABELS) ? CAT_LABELS : null;
        if (labels && labels[e]) label = labels[e];
    }
    if (!label) {
        const meta = (typeof CAT_META !== "undefined" && CAT_META) ? CAT_META : {};
        label = (meta[e] || { label: e }).label;
    }
    return t ? label + " ✨" : label;
}

export function allCats() {
    return ["productivity", "learning", "distraction", "communication", "uncategorized"];
}
