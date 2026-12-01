// The top bar item and its menu: a GNOME version of the macOS menu bar label (App/Views/MenuBarLabel.swift)
// and panel (App/Views/MenuContentView.swift).

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import * as Draw from './drawing.js';
import * as Fmt from './format.js';
import * as M from './model.js';

// MARK: Small widget helpers

let hasOrientation = null;

/** St.BoxLayout; GNOME 48 replaced `vertical` with `orientation`. */
function box(vertical, params = {}) {
    if (!vertical)
        return new St.BoxLayout(params);
    if (hasOrientation === null) {
        try {
            new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL}).destroy();
            hasOrientation = true;
        } catch {
            hasOrientation = false;
        }
    }
    return new St.BoxLayout(hasOrientation
        ? {...params, orientation: Clutter.Orientation.VERTICAL}
        : {...params, vertical: true});
}

function label(text, styleClass = '', {wrap = false, expand = false} = {}) {
    const l = new St.Label({text: text ?? '', style_class: styleClass, y_align: Clutter.ActorAlign.CENTER,
        x_expand: expand});
    if (wrap) {
        l.clutter_text.line_wrap = true;
        l.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        l.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
    } else {
        l.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    }
    return l;
}

function spacer() {
    return new St.Widget({x_expand: true});
}

function rgbCss(rgb) {
    return `rgb(${Math.round(rgb[0] * 255)}, ${Math.round(rgb[1] * 255)}, ${Math.round(rgb[2] * 255)})`;
}

function button(text, styleClass, onClick) {
    const b = new St.Button({label: text, style_class: `button hangtime-button ${styleClass}`, can_focus: true,
        y_align: Clutter.ActorAlign.CENTER});
    b.connect('clicked', () => onClick());
    return b;
}

/** A menu row that runs its action without closing the menu (Refresh Now). */
const StayOpenItem = GObject.registerClass(
class HangtimeStayOpenItem extends PopupMenu.PopupImageMenuItem {
    _init(text, icon, callback) {
        super._init(text, icon);
        this._callback = callback;
    }

    activate(_event) {
        this._callback();
    }
});

// MARK: Indicator

export const HangtimeIndicator = GObject.registerClass(
class HangtimeIndicator extends PanelMenu.Button {
    /**
     * @param {object} ctl - the extension: `settings`, `state`, `daemonStatus`, `send(cmd)`, `icon(name)`,
     *   `formatter`, `showPreferences()`, `refresh(force)`.
     */
    _init(ctl) {
        super._init(0.5, 'Hangtime', false);
        this._ctl = ctl;
        this._expandedResets = new Set();
        this._confirming = null;
        this._toast = null;
        this._toastId = 0;
        this._tickId = 0;
        this._idleId = 0;
        this._contentKey = null;

        this._panelBox = new St.BoxLayout({style_class: 'hangtime-panel-box', y_align: Clutter.ActorAlign.CENTER});
        this.add_child(this._panelBox);

        this.menu.actor.add_style_class_name('hangtime-menu');
        this._header = box(false, {style_class: 'hangtime-header'});
        this._title = label('Usage', 'hangtime-title');
        this._updated = label('', 'hangtime-dim hangtime-caption');
        this._header.add_child(this._title);
        this._header.add_child(spacer());
        this._header.add_child(this._updated);
        this.menu.box.add_child(this._header);

        this._content = box(true, {style_class: 'hangtime-content', x_expand: true});
        this._scroll = new St.ScrollView({style_class: 'hangtime-scroll', x_expand: true,
            hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true});
        if (this._scroll.set_child)
            this._scroll.set_child(this._content);
        else
            this._scroll.add_actor(this._content);
        this.menu.box.add_child(this._scroll);

        this._toastBox = box(false, {style_class: 'hangtime-toast', visible: false});
        this.menu.box.add_child(this._toastBox);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._refreshItem = new StayOpenItem('Refresh Now', 'view-refresh-symbolic', () => ctl.refresh(true));
        this.menu.addMenuItem(this._refreshItem);
        this.menu.addAction('Settings', () => ctl.showPreferences(), 'emblem-system-symbolic');

        this.menu.connect('open-state-changed', (_m, open) => {
            if (open) {
                this._fitHeight();
                this._confirming = null;
                const last = ctl.state?.lastRefresh;
                if (!last || Date.now() / 1000 - last > 60)
                    ctl.refresh(false);
                this._renderMenu();
                this._tickId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 30, () => {
                    this._renderMenu();
                    return GLib.SOURCE_CONTINUE;
                });
            } else if (this._tickId) {
                GLib.source_remove(this._tickId);
                this._tickId = 0;
            }
        });

        this.updatePanel();
    }

    /**
     * Re-render after a state or settings change (the menu only while it's open). Daemon updates that only change
     * the header (refreshing, last refresh) leave the content alone, so a click in progress isn't lost.
     */
    update({fromDaemon = false} = {}) {
        this.updatePanel();
        if (this.menu.isOpen)
            this._renderMenu({onlyIfChanged: fromDaemon});
    }

    /** What the menu content shows, minus the header, to skip rebuilding when nothing changed. */
    _key() {
        const st = this._ctl.state;
        if (!st)
            return `none|${this._ctl.daemonStatus?.error ?? ''}`;
        return JSON.stringify([st.providers, st.visible, st.busy, st.armed, st.history?.updatedAt, st.loadingHistory,
            st.refreshing && !(st.visible ?? []).length, this._ctl.daemonStatus?.error ?? null]);
    }

    _fitHeight() {
        const monitor = Main.layoutManager.findMonitorForActor?.(this) ?? Main.layoutManager.primaryMonitor;
        const max = Math.max(300, (monitor?.height ?? 900) - 240);
        this._scroll.style = `max-height: ${max}px;`;
    }

    // MARK: Top bar

    _providerSnap(p) {
        return this._ctl.state?.providers?.find(x => x.id === p)?.snapshot ?? null;
    }

    _panelItems() {
        const s = this._ctl.settings;
        const hidden = s.get_strv('hidden-in-panel');
        const choice = s.get_string('panel-window');
        const zero = s.get_boolean('zero-when-blocked');
        return (this._ctl.state?.visible ?? []).filter(p => !hidden.includes(p)).map(p => {
            const snap = this._providerSnap(p);
            let w = snap ? M.pick(snap, choice) : null;
            if (w && zero)
                w = M.blocked(snap, w);
            return {p, w, problem: M.isProblem(snap)};
        });
    }

    _panelText(w) {
        if (this._ctl.settings.get_boolean('panel-shows-reset-time') && M.isExhausted(w) && w.resetsAt)
            return Fmt.duration(w.resetsAt - M.now());
        return Fmt.percent(M.remaining(w));
    }

    updatePanel() {
        this._panelBox.destroy_all_children();
        const style = this._ctl.settings.get_string('panel-style');
        const items = this._panelItems();
        const anyProblem = items.some(i => i.problem) || !!this._ctl.daemonStatus?.error;
        const warn = () => new St.Icon({icon_name: 'dialog-warning-symbolic', style_class: 'hangtime-panel-warn'});
        const icon = name => new St.Icon({gicon: this._ctl.icon(name), style_class: 'system-status-icon hangtime-panel-icon'});

        if (items.length === 0 || style === 'icon-only') {
            const daemonDown = !!this._ctl.daemonStatus?.error;
            this._panelBox.add_child(anyProblem && (items.length > 0 || daemonDown) ? warn() : icon('gauge-symbolic'));
        } else if (style === 'percent') {
            this._panelBox.add_child(icon('gauge-symbolic'));
            const ws = items.filter(i => i.w);
            if (ws.length) {
                const t = ws.reduce((a, b) => (M.remaining(a.w) <= M.remaining(b.w) ? a : b));
                this._panelBox.add_child(label(this._panelText(t.w), 'hangtime-panel-label'));
            }
            if (anyProblem)
                this._panelBox.add_child(warn());
        } else if (style === 'rings') {
            for (const item of items) {
                const glyph = item.problem
                    ? new St.Icon({icon_name: 'dialog-warning-symbolic', icon_size: 10})
                    : new St.Icon({gicon: this._ctl.icon(`${item.p}-symbolic`), icon_size: item.p === 'antigravity' ? 9 : 11});
                this._panelBox.add_child(new Draw.MiniRing({remaining: item.w ? M.remaining(item.w) : 0, size: 20, icon: glyph}));
            }
        } else {
            for (const item of items) {
                const pair = new St.BoxLayout({style_class: 'hangtime-panel-pair', y_align: Clutter.ActorAlign.CENTER});
                pair.add_child(new St.Icon({gicon: this._ctl.icon(`${item.p}-symbolic`), style_class: 'hangtime-panel-logo'}));
                if (item.problem)
                    pair.add_child(warn());
                else
                    pair.add_child(label(item.w ? this._panelText(item.w) : '–', 'hangtime-panel-label'));
                this._panelBox.add_child(pair);
            }
        }
        this.accessible_name = items.length
            ? items.map(i => `${M.PROVIDERS[i.p].short} ${i.w ? Fmt.percent(M.remaining(i.w)) : 'unknown'} left`).join(', ')
            : 'Hangtime';
    }

    // MARK: Menu

    showToast(text) {
        this._toast = text;
        if (this._toastId)
            GLib.source_remove(this._toastId);
        this._toastId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 8, () => {
            this._toastId = 0;
            this._toast = null;
            this._renderToast();
            return GLib.SOURCE_REMOVE;
        });
        this._renderToast();
    }

    _renderToast() {
        this._toastBox.destroy_all_children();
        this._toastBox.visible = !!this._toast;
        if (!this._toast)
            return;
        this._toastBox.add_child(new St.Icon({icon_name: 'dialog-information-symbolic', style_class: 'hangtime-toast-icon'}));
        this._toastBox.add_child(label(this._toast, 'hangtime-caption', {wrap: true, expand: true}));
        const close = new St.Button({child: new St.Icon({icon_name: 'window-close-symbolic', icon_size: 12}),
            style_class: 'hangtime-icon-button', y_align: Clutter.ActorAlign.CENTER});
        close.connect('clicked', () => {
            this._toast = null;
            this._renderToast();
        });
        this._toastBox.add_child(close);
    }

    _renderMenu({onlyIfChanged = false} = {}) {
        const st = this._ctl.state;
        const status = this._ctl.daemonStatus;
        this._updated.text = !st ? '' : st.demo ? 'Demo data'
            : st.refreshing ? 'Updating…' : st.lastRefresh ? `Updated ${Fmt.ago(st.lastRefresh)}` : '';
        this._refreshItem.setSensitive?.(!st?.refreshing);
        const key = this._key();
        if (onlyIfChanged && key === this._contentKey)
            return;
        this._contentKey = key;

        const vadj = this._scroll.vadjustment ?? this._scroll.get_vscroll_bar?.()?.get_adjustment?.();
        const scrollY = vadj?.value ?? 0;
        this._content.destroy_all_children();

        if (!st) {
            this._content.add_child(status?.error ? this._daemonProblem(status.error) : this._message(
                'Starting…', 'Hangtime is reading your CLIs.'));
        } else {
            const visible = st.visible ?? [];
            if (visible.length === 0) {
                this._content.add_child(this._message(
                    st.refreshing ? 'Looking for CLIs…' : 'No supported CLIs found',
                    'Install Claude Code, Codex, Grok or Antigravity, or set a custom command in Settings.',
                    st.refreshing ? null : ['Open Settings', () => this._ctl.showPreferences()]));
            }
            visible.forEach((p, i) => {
                if (i > 0)
                    this._content.add_child(new St.Widget({style_class: 'hangtime-divider', x_expand: true}));
                this._content.add_child(this._providerSection(p, this._providerSnap(p), new Set(st.busy ?? [])));
            });
            const s = this._ctl.settings;
            if (visible.length && (s.get_boolean('show-chart') || s.get_boolean('show-heatmap'))) {
                this._content.add_child(new St.Widget({style_class: 'hangtime-divider', x_expand: true}));
                this._content.add_child(this._historySection(st, visible));
            }
            if (status?.error)
                this._content.add_child(this._daemonProblem(status.error));
        }
        if (vadj && !this._idleId) {
            this._idleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._idleId = 0;
                vadj.value = scrollY;
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    _message(title, body, action = null) {
        const b = box(true, {style_class: 'hangtime-empty', x_expand: true});
        b.add_child(new St.Icon({icon_name: 'utilities-terminal-symbolic', icon_size: 28, style_class: 'hangtime-dim',
            x_align: Clutter.ActorAlign.CENTER}));
        b.add_child(label(title, 'hangtime-empty-title', {wrap: true}));
        b.add_child(label(body, 'hangtime-dim hangtime-caption hangtime-center', {wrap: true}));
        if (action) {
            const btn = button(action[0], '', action[1]);
            btn.x_align = Clutter.ActorAlign.CENTER;
            b.add_child(btn);
        }
        return b;
    }

    _daemonProblem(error) {
        const b = box(true, {style_class: 'hangtime-section hangtime-problem', x_expand: true});
        const row = box(false, {style_class: 'hangtime-row'});
        row.add_child(new St.Icon({icon_name: 'dialog-warning-symbolic', style_class: 'hangtime-warning', icon_size: 16}));
        row.add_child(label("Hangtime's backend isn't running", 'hangtime-strong', {expand: true}));
        b.add_child(row);
        b.add_child(label(error, 'hangtime-dim hangtime-caption', {wrap: true}));
        return b;
    }

    /** Whether the menu has a dark background (its text color is light). */
    _isDark() {
        try {
            return Draw.isDark(Draw.foreground(this.menu.box));
        } catch {
            return true;
        }
    }

    _glyph(p, size) {
        const icon = new St.Icon({gicon: this._ctl.icon(`${p}-symbolic`), icon_size: size, style_class: 'hangtime-glyph'});
        const t = M.PROVIDERS[p]?.tint;
        if (t && !M.PROVIDERS[p].monochrome)
            icon.style = `color: ${rgbCss(t)};`;
        return icon;
    }

    _providerSection(p, snap, busy) {
        const s = this._ctl.settings;
        const sec = box(true, {style_class: 'hangtime-section', x_expand: true});

        const head = box(false, {style_class: 'hangtime-provider-head'});
        head.add_child(this._glyph(p, 18));
        head.add_child(label(M.PROVIDERS[p].name, 'hangtime-provider-name'));
        if (snap?.planName)
            head.add_child(label(snap.planName, 'hangtime-pill'));
        head.add_child(spacer());
        if (busy.has(`login.${p}`))
            head.add_child(label('Signing in…', 'hangtime-dim hangtime-caption'));
        sec.add_child(head);

        switch (snap?.status) {
        case undefined:
            sec.add_child(label('Loading…', 'hangtime-dim'));
            break;
        case 'loggedOut':
            sec.add_child(this._signedOut(p, busy));
            break;
        case 'error': {
            const row = box(false, {style_class: 'hangtime-row'});
            row.add_child(new St.Icon({icon_name: 'dialog-warning-symbolic', icon_size: 14, style_class: 'hangtime-warning'}));
            row.add_child(label(snap.statusMessage ?? 'Error', 'hangtime-warning hangtime-caption', {wrap: true, expand: true}));
            sec.add_child(row);
            this._windows(sec, p, snap);
            break;
        }
        default:
            this._windows(sec, p, snap);
        }

        if (snap?.staleReason) {
            const row = box(false, {style_class: 'hangtime-row'});
            row.add_child(new St.Icon({icon_name: 'document-open-recent-symbolic', icon_size: 13, style_class: 'hangtime-dim'}));
            row.add_child(label(snap.staleReason, 'hangtime-dim hangtime-caption', {wrap: true, expand: true}));
            sec.add_child(row);
        }
        for (const n of snap?.notes ?? [])
            sec.add_child(label(n, 'hangtime-dim hangtime-caption', {wrap: true}));

        if (s.get_boolean('show-banked-resets') && (snap?.availableResetCount ?? 0) > 0)
            sec.add_child(this._bankedResets(p, snap, busy));
        return sec;
    }

    _windows(sec, p, snap) {
        const s = this._ctl.settings;
        const showModel = s.get_boolean('show-model-limits');
        const windows = M.sortedWindows(snap).filter(w => showModel || w.kind === 'session' || w.kind === 'weekly');
        if (windows.length === 0 && snap?.status === 'ok') {
            sec.add_child(label('No usage limits reported for this plan.', 'hangtime-dim hangtime-caption'));
            return;
        }
        const armed = new Set(this._ctl.state?.armed ?? []);
        for (const w of windows) {
            sec.add_child(this._windowRow(p, w, snap));
            const key = `${p}|${w.id}`;
            if (M.isExhausted(w) || armed.has(key))
                sec.add_child(this._alertToggle(p, w, armed.has(key)));
        }
    }

    _windowRow(p, w, snap) {
        const s = this._ctl.settings;
        const f = this._ctl.formatter;
        const t = M.now();
        const stale = !!w.stale;
        // A stale session that hadn't started when we last saw it: we can't know what's left now.
        const unknown = stale && !w.resetsAt && w.used === 0 && w.kind === 'session';
        const showPace = s.get_boolean('show-pace-marker');
        const rem = M.remaining(w);

        const row = box(true, {style_class: 'hangtime-window', x_expand: true});
        const top = box(false);
        top.add_child(label(w.title, 'hangtime-window-title', {expand: true}));
        const left = label(unknown ? '—' : `${stale ? '~' : ''}${Fmt.percent(rem)} left`, 'hangtime-window-left');
        if (M.isExhausted(w) && !stale)
            left.add_style_class_name('hangtime-critical');
        else if (stale)
            left.add_style_class_name('hangtime-dim');
        top.add_child(left);
        row.add_child(top);

        const byProvider = s.get_boolean('color-by-provider');
        row.add_child(Draw.limitBar({
            remaining: unknown ? 0 : rem,
            pace: showPace && !stale ? M.evenPaceRemaining(w, t) : null,
            color: byProvider ? dark => M.tint(p, dark) : M.statusColor(rem),
            dim: stale,
        }));

        const caption = box(false, {style_class: 'hangtime-caption-row'});
        let resetText;
        if (unknown) {
            resetText = 'Unknown – no recent data';
        } else {
            resetText = f.resets(w.resetsAt, {notStarted: !w.resetsAt && w.used === 0, now: t});
            const asOf = w.asOf ?? snap?.dataAsOf;
            if (stale && asOf)
                resetText = `${resetText}${resetText ? ' · ' : ''}as of ${Fmt.ago(asOf, t)}`;
        }
        caption.add_child(label(resetText, 'hangtime-dim hangtime-caption', {expand: true}));
        const delta = showPace && !stale ? M.paceDelta(w, t) : null;
        if (delta !== null)
            caption.add_child(this._paceLabel(delta));
        row.add_child(caption);
        return row;
    }

    _paceLabel(delta) {
        const pts = Math.round(Math.abs(delta) * 100);
        const b = new St.BoxLayout({style_class: 'hangtime-pace', y_align: Clutter.ActorAlign.CENTER});
        let icon, text, cls;
        if (pts < 3)
            [icon, text, cls] = ['object-select-symbolic', 'On pace', 'hangtime-dim'];
        else if (delta > 0)
            [icon, text, cls] = [this._ctl.icon('leaf-symbolic'), `${pts}% to spare`, 'hangtime-dim'];
        else
            [icon, text, cls] = [this._ctl.icon('flame-symbolic'), `${pts}% over pace`, 'hangtime-warning'];
        b.add_child(new St.Icon(typeof icon === 'string'
            ? {icon_name: icon, icon_size: 11, style_class: cls}
            : {gicon: icon, icon_size: 11, style_class: cls}));
        b.add_child(label(text, `${cls} hangtime-caption`));
        return b;
    }

    _alertToggle(p, w, armed) {
        const content = new St.BoxLayout({style_class: 'hangtime-alert'});
        content.add_child(new St.Icon({gicon: this._ctl.icon(armed ? 'bell-active-symbolic' : 'bell-symbolic'), icon_size: 12,
            style_class: armed ? 'hangtime-accent' : 'hangtime-dim'}));
        content.add_child(label(armed ? "You'll be notified when it resets" : 'Notify me when it resets',
            armed ? 'hangtime-caption hangtime-strong' : 'hangtime-caption hangtime-dim'));
        const b = new St.Button({child: content, style_class: 'hangtime-link', x_align: Clutter.ActorAlign.START, can_focus: true});
        b.connect('clicked', () => this._ctl.send({cmd: 'toggleAlert', provider: p, window: w.id}));
        return b;
    }

    _signedOut(p, busy) {
        const b = box(false, {style_class: 'hangtime-banner'});
        b.add_child(new St.Icon({icon_name: 'avatar-default-symbolic', icon_size: 22, style_class: 'hangtime-warning'}));
        const text = box(true, {x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        text.add_child(label('Signed out', 'hangtime-strong'));
        text.add_child(label(`${M.PROVIDERS[p].short} CLI isn't logged in.`, 'hangtime-dim hangtime-caption'));
        b.add_child(text);
        const signing = busy.has(`login.${p}`);
        const btn = button(signing ? 'Signing In…' : 'Sign In', 'hangtime-suggested', () => {
            if (!signing)
                this._ctl.send({cmd: 'login', provider: p});
        });
        btn.reactive = !signing;
        b.add_child(btn);
        return b;
    }

    // MARK: Banked resets

    _bankedResets(p, snap, busy) {
        const f = this._ctl.formatter;
        const outer = box(true, {style_class: 'hangtime-resets'});
        const count = snap.availableResetCount;
        const head = box(false, {style_class: 'hangtime-row', x_expand: true});
        const resetIcon = new St.Icon({gicon: this._ctl.icon('reset-symbolic'), icon_size: 15});
        resetIcon.style = `color: ${rgbCss(M.tint(p, this._isDark()))};`;
        head.add_child(resetIcon);
        head.add_child(label(`${count} banked reset${count === 1 ? '' : 's'}`, 'hangtime-strong'));
        const soonest = Math.min(...snap.bankedResets.map(r => r.expiresAt ?? Infinity));
        if (Number.isFinite(soonest)) {
            const l = label(`· ${Fmt.lowercasingFirst(f.expires(soonest))}`, 'hangtime-caption');
            l.add_style_class_name(soonest - M.now() < 3 * 86400 ? 'hangtime-warning' : 'hangtime-dim');
            head.add_child(l);
        }
        head.add_child(spacer());
        const expanded = this._expandedResets.has(p);
        head.add_child(new St.Icon({icon_name: expanded ? 'pan-down-symbolic' : 'pan-end-symbolic', icon_size: 12,
            style_class: 'hangtime-dim'}));
        const toggle = new St.Button({child: head, style_class: 'hangtime-link', x_expand: true, can_focus: true,
            x_align: Clutter.ActorAlign.FILL});
        toggle.connect('clicked', () => {
            if (this._expandedResets.has(p))
                this._expandedResets.delete(p);
            else
                this._expandedResets.add(p);
            this._renderMenu();
        });
        outer.add_child(toggle);

        if (expanded) {
            const resets = snap.bankedResets.length ? snap.bankedResets : [null];
            for (const r of resets)
                outer.add_child(this._resetRow(p, r, busy));
        }
        return outer;
    }

    _resetRow(p, r, busy) {
        const f = this._ctl.formatter;
        const key = r?.id ?? 'any';
        const row = box(false, {style_class: 'hangtime-reset-card'});
        const text = box(true, {x_expand: true});
        text.add_child(label(r?.title ?? 'Rate limit reset', '', {wrap: true}));
        if (r?.detail)
            text.add_child(label(r.detail, 'hangtime-dim hangtime-caption', {wrap: true}));
        const exp = label(f.expires(r?.expiresAt ?? null), 'hangtime-caption');
        exp.add_style_class_name((r?.expiresAt ?? Infinity) - M.now() < 3 * 86400 ? 'hangtime-warning' : 'hangtime-dim');
        text.add_child(exp);
        row.add_child(text);

        if (r?.redeemable ?? true) {
            const redeem = () => this._ctl.send({cmd: 'redeem', provider: p, reset: r?.id ?? null});
            if (busy.has(`redeem.${p}.${key}`)) {
                row.add_child(label('Using…', 'hangtime-dim hangtime-caption'));
            } else if (this._confirming === `${p}.${key}`) {
                const actions = new St.BoxLayout({style_class: 'hangtime-actions', y_align: Clutter.ActorAlign.CENTER});
                actions.add_child(button('Cancel', '', () => {
                    this._confirming = null;
                    this._renderMenu();
                }));
                actions.add_child(button('Use Now', 'hangtime-destructive', () => {
                    this._confirming = null;
                    redeem();
                }));
                row.add_child(actions);
            } else {
                row.add_child(button('Use Reset', '', () => {
                    if (this._ctl.settings.get_boolean('confirm-before-redeem')) {
                        this._confirming = `${p}.${key}`;
                        this._renderMenu();
                    } else {
                        redeem();
                    }
                }));
            }
        }
        return row;
    }

    // MARK: History

    _historySection(st, visible) {
        const s = this._ctl.settings;
        const f = this._ctl.formatter;
        const h = st.history ?? {};
        const metric = h.hasCost ? s.get_string('history-metric') : 'tokens';
        const sec = box(true, {style_class: 'hangtime-section', x_expand: true});

        const head = box(false, {style_class: 'hangtime-provider-head'});
        head.add_child(label(`Daily ${metric === 'cost' ? 'cost' : 'tokens'}`, 'hangtime-provider-name', {expand: true}));
        if (h.hasCost) {
            const seg = new St.BoxLayout({style_class: 'hangtime-segmented', y_align: Clutter.ActorAlign.CENTER});
            for (const [value, title] of [['cost', 'Cost'], ['tokens', 'Tokens']]) {
                const b = new St.Button({label: title, style_class: 'hangtime-segment', toggle_mode: true,
                    checked: metric === value, can_focus: true});
                b.connect('clicked', () => s.set_string('history-metric', value));
                seg.add_child(b);
            }
            head.add_child(seg);
        }
        sec.add_child(head);

        const keys = Object.keys(h.days ?? {});
        if (keys.length === 0) {
            sec.add_child(label(st.loadingHistory ? 'Reading history…' : 'No usage history found.',
                'hangtime-dim hangtime-caption hangtime-placeholder'));
            return sec;
        }

        const today = Fmt.startOfDay();
        const daysAgo = n => {
            const d = new Date(today);
            d.setDate(d.getDate() - n);
            return d;
        };
        const sumSince = since => {
            const from = Fmt.dayKey(since);
            return keys.filter(k => k >= from).reduce((a, k) => a + M.dayTotal(h, k, visible, metric), 0);
        };
        const stats = box(false, {style_class: 'hangtime-stats'});
        for (const [title, since] of [['Today', today], ['7 days', daysAgo(6)], ['30 days', daysAgo(29)]]) {
            const col = box(true);
            col.add_child(label(title, 'hangtime-dim hangtime-small'));
            col.add_child(label(Fmt.metric(sumSince(since), metric), 'hangtime-stat'));
            stats.add_child(col);
        }
        sec.add_child(stats);

        if (s.get_boolean('show-chart')) {
            const n = s.get_int('chart-days');
            const dates = Array.from({length: n}, (_, i) => daysAgo(n - 1 - i));
            const series = [];
            for (const p of visible) {
                const values = dates.map(d => M.dayTotal(h, Fmt.dayKey(d), [p], metric));
                if (values.some(v => v > 0))
                    series.push({p, rgb: dark => M.tint(p, dark), values});
            }
            const unix = d => d.getTime() / 1000;
            sec.add_child(Draw.dailyChart({
                series, metric,
                labels: [[0, f.date(unix(dates[0]))], [Math.floor((n - 1) / 2), f.date(unix(dates[Math.floor((n - 1) / 2)]))],
                    [n - 1, f.date(unix(dates[n - 1]))]],
            }));
            if (series.length > 1) {
                const legend = new St.BoxLayout({style_class: 'hangtime-legend'});
                for (const sr of series) {
                    const dot = new St.Widget({style_class: 'hangtime-legend-dot', y_align: Clutter.ActorAlign.CENTER});
                    dot.style = `background-color: ${rgbCss(M.tint(sr.p, this._isDark()))};`;
                    legend.add_child(dot);
                    legend.add_child(label(M.PROVIDERS[sr.p].short, 'hangtime-dim hangtime-small'));
                }
                sec.add_child(legend);
            }
        }

        if (s.get_boolean('show-heatmap')) {
            const totals = {};
            for (const k of keys)
                totals[k] = M.dayTotal(h, k, visible, metric);
            sec.add_child(Draw.heatmap({totals, rgb: M.HEATMAP_PALETTE[s.get_string('heatmap-palette')] ?? null,
                firstWeekday: firstWeekday()}));
        }
        if (h.source && h.source !== 'None')
            sec.add_child(label(`From ${h.source}`, 'hangtime-dim hangtime-small'));
        return sec;
    }

    destroy() {
        if (this._tickId)
            GLib.source_remove(this._tickId);
        if (this._toastId)
            GLib.source_remove(this._toastId);
        if (this._idleId)
            GLib.source_remove(this._idleId);
        this._tickId = this._toastId = this._idleId = 0;
        super.destroy();
    }
});

/** 0 = Sunday … 6 = Saturday, from the locale when the JS engine knows it. */
function firstWeekday() {
    try {
        const loc = new Intl.Locale(Intl.DateTimeFormat().resolvedOptions().locale);
        const info = loc.getWeekInfo?.() ?? loc.weekInfo;
        if (info?.firstDay)
            return info.firstDay % 7;
        return /^en-(US|CA)|^ja|^ko|^zh-TW|^he|^pt-BR/.test(loc.baseName) ? 0 : 1;
    } catch {
        return 1;
    }
}
