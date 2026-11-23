/**
 * Pure Utility Helpers for Flow Dashboard
 * Zero UI dependency - standalone helper functions.
 */

export function uid() {
    return (typeof crypto !== "undefined" && crypto.randomUUID) 
        ? crypto.randomUUID() 
        : (Math.random().toString(36).slice(2) + Date.now().toString(36));
}

export function sanitizeDomain(d) {
    return String(d).replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function formatTime12(time24) {
    if (!time24) return "—";
    const parts = time24.split(":");
    const h = parseInt(parts[0], 10);
    const m = parseInt(parts[1] || "0", 10);
    if (isNaN(h)) return "—";
    try {
        // 交给浏览器按当前语言格式化（中文出 24 小时制，英文出 AM/PM）
        return new Date(2000, 0, 1, h, isNaN(m) ? 0 : m).toLocaleTimeString(navigator.language || undefined, { hour: "numeric", minute: "2-digit" });
    } catch (_) {
        const displayH = h % 12 || 12;
        return displayH + ":" + String(m).padStart(2, "0") + " " + (h >= 12 ? "PM" : "AM");
    }
}
