// Text formatting, matching the macOS app's `Fmt` / `DateFmt` (Shared/Theme.swift, Shared/DateFormatting.swift).

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export function percent(fraction) {
    return `${Math.round(fraction * 100)}%`;
}

/** "2h 14m", "3d 4h", "12m", "now" */
export function duration(seconds, compact = false) {
    const s = Math.max(0, Math.floor(seconds));
    const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
    if (d > 0)
        return compact ? `${d}d` : (h > 0 ? `${d}d ${h}h` : `${d}d`);
    if (h > 0)
        return compact ? `${h}h` : (m > 0 ? `${h}h ${m}m` : `${h}h`);
    if (m > 0)
        return `${m}m`;
    return s > 0 ? '<1m' : 'now';
}

export function tokens(v) {
    if (v >= 1e9)
        return `${(v / 1e9).toFixed(1)}B`;
    if (v >= 1e6)
        return `${(v / 1e6).toFixed(1)}M`;
    if (v >= 1e3)
        return `${(v / 1e3).toFixed(0)}K`;
    return `${Math.round(v)}`;
}

export function cost(v) {
    return v >= 1000 ? `$${(v / 1000).toFixed(1)}K` : `$${v.toFixed(2)}`;
}

export function metric(v, m) {
    return m === 'cost' ? cost(v) : tokens(v);
}

export function lowercasingFirst(s) {
    return s ? s[0].toLowerCase() + s.slice(1) : s;
}

/** "just now", "4 min ago", "2 hr ago", "3 days ago" */
export function ago(unix, now = Date.now() / 1000) {
    const s = Math.max(0, now - unix);
    if (s < 45)
        return 'just now';
    if (s < 3600)
        return `${Math.max(1, Math.round(s / 60))} min ago`;
    if (s < 86400)
        return `${Math.round(s / 3600)} hr ago`;
    const d = Math.round(s / 86400);
    return d === 1 ? 'yesterday' : `${d} days ago`;
}

/** `yyyy-MM-dd` in local time, the key the daemon uses for history days. */
export function dayKey(date) {
    const y = date.getFullYear(), m = `${date.getMonth() + 1}`.padStart(2, '0'), d = `${date.getDate()}`.padStart(2, '0');
    return `${y}-${m}-${d}`;
}

export function startOfDay(date = new Date()) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

/**
 * Dates and times in the user's chosen format. "System" time follows GNOME's own clock setting
 * (Settings → System → Date & Time → Time Format).
 */
export class DateFormatter {
    constructor(settings) {
        this._settings = settings;
        try {
            this._interface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        } catch {
            this._interface = null;
        }
    }

    get uses24h() {
        const pref = this._settings.get_string('time-format');
        if (pref === 'h24')
            return true;
        if (pref === 'h12')
            return false;
        return (this._interface?.get_string('clock-format') ?? '24h') !== '12h';
    }

    /** What the daemon should use for the few dates it formats itself (notification texts). */
    get resolvedTimeFormat() {
        return this.uses24h ? 'h24' : 'h12';
    }

    _dt(unix) {
        return GLib.DateTime.new_from_unix_local(Math.floor(unix));
    }

    time(unix) {
        return this._dt(unix).format(this.uses24h ? '%H:%M' : '%-l:%M %p');
    }

    date(unix) {
        const dt = this._dt(unix);
        switch (this._settings.get_string('date-format')) {
        case 'numeric': return dt.format('%x');
        case 'long': return dt.format('%B %-d');
        case 'iso': return dt.format('%Y-%m-%d');
        default: return dt.format('%b %-d');
        }
    }

    dateTime(unix) {
        return `${this.date(unix)}, ${this.time(unix)}`;
    }

    /** "Today 14:59", "Tomorrow 09:40", "Mon 14:59", or a full date and time further out. */
    dayTime(unix, now = Date.now() / 1000) {
        const day = startOfDay(new Date(unix * 1000)).getTime();
        const today = startOfDay(new Date(now * 1000)).getTime();
        const diffDays = Math.round((day - today) / 86400000);
        if (diffDays === 0)
            return `Today ${this.time(unix)}`;
        if (diffDays === 1)
            return `Tomorrow ${this.time(unix)}`;
        if (unix > now && unix - now < 6 * 86400)
            return `${this._dt(unix).format('%a')} ${this.time(unix)}`;
        return this.dateTime(unix);
    }

    /** Like the macOS `ResetText`. */
    resets(unix, {notStarted = false, now = Date.now() / 1000} = {}) {
        if (notStarted)
            return 'Not started';
        if (unix === null || unix === undefined)
            return '';
        if (unix <= now)
            return 'Resetting…';
        const soon = unix - now < 86400;
        switch (soon ? this._settings.get_string('reset-display') : 'absolute') {
        case 'relative': return `Resets in ${duration(unix - now)}`;
        case 'both': return `Resets in ${duration(unix - now)} · ${this.time(unix)}`;
        default: return `Resets ${this.dayTime(unix, now)}`;
        }
    }

    /** Like the macOS `ExpiryText`. */
    expires(unix, now = Date.now() / 1000) {
        if (unix === null || unix === undefined)
            return 'No expiry';
        if (unix <= now)
            return 'Expired';
        const soon = unix - now < 7 * 86400;
        switch (soon ? this._settings.get_string('reset-display') : 'absolute') {
        case 'relative': return `Expires in ${duration(unix - now)}`;
        case 'both': return `Expires in ${duration(unix - now)} · ${this.dateTime(unix)}`;
        default: return `Expires ${this.dateTime(unix)}`;
        }
    }
}
