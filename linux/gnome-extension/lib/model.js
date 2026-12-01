// Provider metadata and the limit math of Shared/Models.swift (`UsageWindow`, `ProviderSnapshot`), on the
// JSON the daemon sends. Everything time-dependent is computed here so the menu stays current between refreshes.

export const PROVIDER_IDS = ['claude', 'codex', 'grok', 'antigravity'];

export const PROVIDERS = {
    claude: {name: 'Claude Code', short: 'Claude', command: 'claude', tint: [0.85, 0.47, 0.34], monochrome: false},
    codex: {name: 'Codex', short: 'Codex', command: 'codex', tint: [0.30, 0.38, 1.0], monochrome: true},
    // Grok's brand is monochrome: near-black on light backgrounds, near-white on dark ones.
    grok: {name: 'Grok', short: 'Grok', command: 'grok', tint: null, monochrome: true},
    antigravity: {name: 'Antigravity', short: 'Antigravity', command: 'agy', tint: [0.16, 0.60, 0.86], monochrome: false},
};

/** The provider's color as [r, g, b] (0–1). `dark` = drawn on a dark background. */
export function tint(provider, dark) {
    const t = PROVIDERS[provider]?.tint;
    if (t)
        return t;
    return dark ? [0.88, 0.88, 0.88] : [0.18, 0.18, 0.18];
}

/** Calm when plenty is left, warm when it gets tight (Theme.statusColor). */
export function statusColor(remaining) {
    if (remaining < 0.10)
        return [0.88, 0.11, 0.14];   // red
    if (remaining < 0.25)
        return [1.0, 0.47, 0.0];     // orange
    if (remaining < 0.50)
        return [0.96, 0.83, 0.18];   // yellow
    return [0.20, 0.82, 0.48];       // green
}

export const HEATMAP_PALETTE = {
    violet: [0.49, 0.36, 0.96],
    blue: [0.20, 0.48, 1.0],
    orange: [0.95, 0.50, 0.20],
    pink: [0.93, 0.30, 0.55],
    teal: [0.10, 0.66, 0.70],
    graphite: null,   // the text color
};

const KIND_ORDER = {session: 0, weekly: 1, model: 2, other: 3};

export function now() {
    return Date.now() / 1000;
}

export function remaining(w) {
    return 1 - w.used;
}

export function isExhausted(w) {
    return w.used >= 0.999;
}

/** Fraction that would still be left now with perfectly even usage across the window. */
export function evenPaceRemaining(w, t = now()) {
    if (!w.resetsAt || !w.duration || w.duration <= 0)
        return null;
    return Math.min(Math.max((w.resetsAt - t) / w.duration, 0), 1);
}

/** Positive = ahead of pace (more left than an even pace), negative = burning faster. */
export function paceDelta(w, t = now()) {
    const even = evenPaceRemaining(w, t);
    return even === null ? null : remaining(w) - even;
}

export function sortedWindows(snap) {
    return [...(snap?.windows ?? [])].sort((a, b) =>
        (KIND_ORDER[a.kind] ?? 9) - (KIND_ORDER[b.kind] ?? 9) || a.title.localeCompare(b.title));
}

export function session(snap) {
    return snap?.windows?.find(w => w.kind === 'session') ?? null;
}

export function weekly(snap) {
    return snap?.windows?.find(w => w.kind === 'weekly') ?? null;
}

export function tightest(snap) {
    let best = null;
    for (const w of snap?.windows ?? []) {
        if (!best || remaining(w) < remaining(best))
            best = w;
    }
    return best;
}

/** The limit the top bar shows (MenuBarWindowChoice.pick). */
export function pick(snap, choice) {
    switch (choice) {
    case 'tightest': return tightest(snap);
    case 'weekly': return weekly(snap) ?? session(snap) ?? tightest(snap);
    default: return session(snap) ?? weekly(snap) ?? tightest(snap);
    }
}

/**
 * `w` as far as you can actually use it right now: when the session or weekly limit is used up,
 * nothing is usable, so it shows 0% left and resets when the blocking limit does.
 */
export function blocked(snap, w) {
    const blockers = [session(snap), weekly(snap)]
        .filter(b => b && isExhausted(b) && !b.stale && b.id !== w.id);
    if (isExhausted(w) || blockers.length === 0)
        return w;
    const until = blockers.reduce((a, b) => ((a.resetsAt ?? Infinity) >= (b.resetsAt ?? Infinity) ? a : b));
    return {...w, used: 1, resetsAt: until.resetsAt, duration: until.duration};
}

export function isProblem(snap) {
    return snap?.status === 'loggedOut' || snap?.status === 'error';
}

// MARK: History

/** Sum of `metric` for the selected providers on one day (`days[key][provider] = [cost, tokens]`). */
export function dayTotal(history, key, providers, metric) {
    const day = history?.days?.[key];
    if (!day)
        return 0;
    let sum = 0;
    for (const p of providers)
        sum += day[p]?.[metric === 'cost' ? 0 : 1] ?? 0;
    return sum;
}
