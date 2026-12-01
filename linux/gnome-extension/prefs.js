// Hangtime preferences: the GNOME counterpart of the macOS Settings window (App/Views/SettingsView.swift).
// Runs in its own process; live status (which CLIs were found, T3 Code access) comes from the extension
// through the `daemon-info` key, and T3 Code requests go back through `t3-request`.

import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const PROVIDERS = {
    claude: {name: 'Claude Code', command: 'claude'},
    codex: {name: 'Codex', command: 'codex'},
    grok: {name: 'Grok', command: 'grok'},
    antigravity: {name: 'Antigravity', command: 'agy'},
};

function switchRow(settings, key, title, subtitle = '') {
    const row = new Adw.SwitchRow({title, subtitle});
    settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
    return row;
}

/** A ComboRow for a string key with fixed choices: `options` = [[value, label], …]. */
function comboRow(settings, key, title, options, subtitle = '', {type = 's'} = {}) {
    const row = new Adw.ComboRow({title, subtitle, model: Gtk.StringList.new(options.map(o => o[1]))});
    const get = () => (type === 'd' ? settings.get_double(key) : settings.get_string(key));
    const set = v => (type === 'd' ? settings.set_double(key, v) : settings.set_string(key, v));
    const sync = () => {
        const i = options.findIndex(o => o[0] === get());
        row.selected = i < 0 ? 0 : i;
    };
    sync();
    row.connect('notify::selected', () => {
        const v = options[row.selected]?.[0];
        if (v !== undefined && v !== get())
            set(v);
    });
    const id = settings.connect(`changed::${key}`, sync);
    row.connect('destroy', () => settings.disconnect(id));
    return row;
}

function group(title, description = '') {
    return new Adw.PreferencesGroup({title, description});
}

function info(settings) {
    try {
        return JSON.parse(settings.get_string('daemon-info')) ?? {};
    } catch {
        return {};
    }
}

export default class HangtimePreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window._settings = settings;   // keep it alive as long as the window
        window.set_default_size(640, 760);
        window.search_enabled = true;

        window.add(this._generalPage(settings));
        window.add(this._providersPage(settings, window));
        window.add(this._menuPage(settings));
        window.add(this._notificationsPage(settings));
        window.add(this._historyPage(settings, window));
        window.add(this._aboutPage(settings));
    }

    _icon(name) {
        return Gio.icon_new_for_string(`${this.path}/icons/${name}.svg`);
    }

    // MARK: General

    _generalPage(s) {
        const page = new Adw.PreferencesPage({title: 'General', icon_name: 'preferences-system-symbolic'});

        const bar = group('Top Bar');
        bar.add(comboRow(s, 'panel-style', 'Show', [
            ['per-provider', 'Each provider'], ['percent', 'Lowest remaining'], ['rings', 'Mini rings'],
            ['icon-only', 'Icon only'],
        ]));
        bar.add(comboRow(s, 'panel-window', 'Limit', [
            ['session', 'Session limit'], ['weekly', 'Weekly limit'], ['tightest', 'Most constrained limit'],
        ]));
        bar.add(switchRow(s, 'panel-shows-reset-time', 'Show time until reset when used up',
            'Instead of 0%'));
        bar.add(switchRow(s, 'zero-when-blocked', 'Show 0% while blocked',
            'When the session or weekly limit is used up, nothing else is usable either'));
        bar.add(comboRow(s, 'panel-box', 'Position', [['right', 'Right'], ['center', 'Center'], ['left', 'Left']]));
        page.add(bar);

        const refresh = group('Updates',
            'Claude is checked at most every 5 minutes either way: Anthropic limits how often its usage can be read.');
        refresh.add(comboRow(s, 'refresh-minutes', 'Refresh', [
            [0, 'As often as possible'], [2, 'Every 2 minutes'], [5, 'Every 5 minutes'], [10, 'Every 10 minutes'],
            [15, 'Every 15 minutes'], [30, 'Every 30 minutes'],
        ], '', {type: 'd'}));
        page.add(refresh);

        const fmt = group('Dates and Times');
        fmt.add(comboRow(s, 'reset-display', 'Reset times', [
            ['relative', 'Countdown'], ['absolute', 'Date & time'], ['both', 'Both'],
        ]));
        fmt.add(comboRow(s, 'time-format', 'Time format', [
            ['system', 'System'], ['h24', '24-hour'], ['h12', '12-hour'],
        ]));
        fmt.add(comboRow(s, 'date-format', 'Date format', [
            ['system', 'System'], ['numeric', 'Numeric'], ['long', 'Long'], ['iso', 'ISO 8601'],
        ]));
        page.add(fmt);
        return page;
    }

    // MARK: Providers

    _providersPage(s, window) {
        const page = new Adw.PreferencesPage({title: 'Providers', icon_name: 'view-list-symbolic'});
        const grp = group('Providers',
            'Only installed CLIs show up. Hangtime uses each CLI\'s own login and never refreshes its tokens.');
        page.add(grp);
        let rows = [];

        const build = () => {
            for (const r of rows)
                grp.remove(r);
            rows = [];
            const order = s.get_strv('provider-order').filter(p => PROVIDERS[p]);
            for (const p of Object.keys(PROVIDERS))
                if (!order.includes(p))
                    order.push(p);
            order.forEach((p, i) => {
                const row = this._providerRow(s, p, i, order, rebuild);
                grp.add(row);
                rows.push(row);
            });
        };
        let update = () => {};
        const rebuild = () => {
            build();
            update();
        };
        build();

        update = () => {
            const inf = info(s).providers ?? {};
            for (const row of rows) {
                const pi = inf[row._provider];
                row.subtitle = pi === undefined ? 'Waiting for Hangtime…'
                    : pi.installed === false ? 'Not found. Install it or set a custom command.'
                        : pi.installed ? [`Installed${pi.version ? ` · ${pi.version}` : ''}`,
                            pi.status === 'loggedOut' ? 'signed out' : null, pi.account].filter(Boolean).join(' · ')
                            : 'Checking…';
            }
        };
        update();
        const id = s.connect('changed::daemon-info', update);
        window.connect('close-request', () => {
            s.disconnect(id);
            return false;
        });
        return page;
    }

    _providerRow(s, p, index, order, rebuild) {
        const meta = PROVIDERS[p];
        // Subtitles come from the CLIs (versions, accounts): plain text, not markup.
        const row = new Adw.ExpanderRow({title: meta.name, use_markup: false});
        row._provider = p;
        row.add_prefix(new Gtk.Image({gicon: this._icon(`${p}-symbolic`), pixel_size: 18}));

        const enabled = new Gtk.Switch({valign: Gtk.Align.CENTER,
            active: !s.get_strv('disabled-providers').includes(p)});
        enabled.connect('notify::active', () => {
            const set = new Set(s.get_strv('disabled-providers'));
            if (enabled.active)
                set.delete(p);
            else
                set.add(p);
            s.set_strv('disabled-providers', [...set]);
        });
        row.add_suffix(enabled);

        const inBar = new Adw.SwitchRow({title: 'Show in top bar', active: !s.get_strv('hidden-in-panel').includes(p)});
        inBar.connect('notify::active', () => {
            const set = new Set(s.get_strv('hidden-in-panel'));
            if (inBar.active)
                set.delete(p);
            else
                set.add(p);
            s.set_strv('hidden-in-panel', [...set]);
        });
        row.add_row(inBar);

        const commands = s.get_value('commands').deepUnpack();
        const cmd = new Adw.EntryRow({title: `Command (default: ${meta.command})`, text: commands[p] ?? '',
            show_apply_button: true});
        cmd.connect('apply', () => {
            const all = s.get_value('commands').deepUnpack();
            const v = cmd.text.trim();
            if (v && v !== meta.command)
                all[p] = v;
            else
                delete all[p];
            s.set_value('commands', new GLib.Variant('a{ss}', all));
        });
        row.add_row(cmd);

        if (p === 'claude') {
            row.add_row(switchRow(s, 'claude-probe', 'Check with a tiny request when usage checks are blocked',
                'Anthropic rate-limits its usage endpoint. Hangtime then sends a one-token request (at most every ' +
                '10 minutes) and reads your limits from the reply headers.'));
        }
        if (p === 'antigravity') {
            row.add_row(new Adw.ActionRow({title: 'Signing in',
                subtitle: 'Antigravity keeps its login in the keyring. Hangtime reads it with secret-tool ' +
                    '(package libsecret-tools on Debian/Ubuntu, libsecret on Fedora/Arch).'}));
        }

        const move = new Adw.ActionRow({title: 'Order'});
        const up = new Gtk.Button({icon_name: 'go-up-symbolic', valign: Gtk.Align.CENTER, sensitive: index > 0,
            tooltip_text: 'Move up'});
        const down = new Gtk.Button({icon_name: 'go-down-symbolic', valign: Gtk.Align.CENTER,
            sensitive: index < order.length - 1, tooltip_text: 'Move down'});
        for (const b of [up, down])
            b.add_css_class('flat');
        const swap = delta => {
            const o = [...order];
            [o[index], o[index + delta]] = [o[index + delta], o[index]];
            s.set_strv('provider-order', o);
            rebuild();
        };
        up.connect('clicked', () => swap(-1));
        down.connect('clicked', () => swap(1));
        move.add_suffix(up);
        move.add_suffix(down);
        row.add_row(move);
        return row;
    }

    // MARK: Menu

    _menuPage(s) {
        const page = new Adw.PreferencesPage({title: 'Menu', icon_name: 'view-grid-symbolic'});

        const limits = group('Limits');
        limits.add(switchRow(s, 'show-pace-marker', 'Even-pace marker',
            'A tick where you\'d be with perfectly even usage, so you see whether you\'re ahead or behind'));
        limits.add(switchRow(s, 'color-by-provider', 'Color bars by provider',
            'Otherwise by how much is left (green → red)'));
        limits.add(switchRow(s, 'show-model-limits', 'Model and other limits',
            'Besides the session and weekly limits'));
        page.add(limits);

        const resets = group('Banked Resets');
        resets.add(switchRow(s, 'show-banked-resets', 'Show banked resets'));
        resets.add(switchRow(s, 'confirm-before-redeem', 'Ask before using a reset'));
        page.add(resets);

        const hist = group('History');
        hist.add(switchRow(s, 'show-chart', 'Daily usage chart'));
        const days = new Adw.SpinRow({title: 'Days in the chart',
            adjustment: new Gtk.Adjustment({lower: 7, upper: 90, step_increment: 1, page_increment: 7})});
        s.bind('chart-days', days, 'value', Gio.SettingsBindFlags.DEFAULT);
        hist.add(days);
        hist.add(switchRow(s, 'show-heatmap', 'Activity heatmap'));
        hist.add(comboRow(s, 'heatmap-palette', 'Heatmap color', [
            ['violet', 'Violet'], ['blue', 'Blue'], ['orange', 'Orange'], ['pink', 'Pink'], ['teal', 'Teal'],
            ['graphite', 'Graphite'],
        ]));
        hist.add(comboRow(s, 'history-metric', 'Show', [['cost', 'Cost (API-equivalent)'], ['tokens', 'Tokens']]));
        page.add(hist);
        return page;
    }

    // MARK: Notifications

    _notificationsPage(s) {
        const page = new Adw.PreferencesPage({title: 'Notifications', icon_name: 'preferences-system-notifications-symbolic'});
        const grp = group('Notify Me', 'You can also ask for a single reset from the menu: "Notify me when it resets".');
        grp.add(switchRow(s, 'notify-when-any-limit-resets', 'When a used-up limit resets'));
        grp.add(switchRow(s, 'low-threshold-alerts', 'When a limit runs low'));

        const threshold = new Adw.SpinRow({title: 'Runs low at', subtitle: 'Percent left',
            adjustment: new Gtk.Adjustment({lower: 1, upper: 90, step_increment: 1, page_increment: 5})});
        threshold.value = Math.round(s.get_double('low-threshold') * 100);
        threshold.connect('notify::value', () => s.set_double('low-threshold', threshold.value / 100));
        s.bind('low-threshold-alerts', threshold, 'sensitive', Gio.SettingsBindFlags.GET);
        grp.add(threshold);

        grp.add(switchRow(s, 'notify-reset-expiry', 'A day before a banked reset expires'));
        grp.add(switchRow(s, 'notify-logged-out', 'When a CLI gets signed out'));
        page.add(grp);
        return page;
    }

    // MARK: History

    _historyPage(s, window) {
        const page = new Adw.PreferencesPage({title: 'History', icon_name: 'document-open-recent-symbolic'});
        const src = group('Usage History',
            'Daily cost and tokens. Costs are API-equivalent estimates (LiteLLM prices), not what your subscription charges.');
        src.add(comboRow(s, 'history-source', 'Source', [
            ['automatic', 'Automatic'], ['t3code', 'T3 Code'], ['cliLogs', 'CLI session logs'],
        ], 'Automatic uses T3 Code when it\'s connected and running, otherwise the CLIs\' logs ' +
            '(~/.claude/projects, ~/.codex/sessions, ~/.grok/sessions).'));
        page.add(src);

        const t3 = group('T3 Code',
            'T3 Code already prices every provider\'s usage. Hangtime can read it with a read-only session.');
        const row = new Adw.ActionRow({title: 'Access'});
        const btn = new Gtk.Button({valign: Gtk.Align.CENTER});
        row.add_suffix(btn);
        t3.add(row);
        page.add(t3);

        let action = 'grant';
        btn.connect('clicked', () => s.set_string('t3-request', `${action}:${Date.now()}`));
        const update = () => {
            const i = info(s);
            const st = i.t3?.state ?? 'unknown';
            const fmt = unix => GLib.DateTime.new_from_unix_local(Math.floor(unix)).format('%x');
            const map = {
                notInstalled: ['T3 Code isn\'t installed', null],
                noCLI: ['Needs T3 Code\'s t3 command. Install it with: npm install -g t3', null],
                demo: ['Not available in demo mode', null],
                none: ['Not connected', 'grant'],
                revoked: ['Turned off', 'grant'],
                invalid: ['The session was revoked in T3 Code', 'grant'],
                granted: [`Connected${i.t3?.expires ? ` · renews before ${fmt(i.t3.expires)}` : ''}`, 'revoke'],
                unknown: ['Waiting for Hangtime…', null],
            };
            const key = i.demo ? 'demo'
                : i.t3?.installed && i.t3?.cli === false && !['granted', 'invalid'].includes(st) ? 'noCLI' : st;
            const [text, act] = map[key] ?? map.unknown;
            row.subtitle = i.busyT3 ? 'Working…' : text;
            action = act ?? 'grant';
            btn.label = act === 'revoke' ? 'Disconnect' : 'Connect';
            btn.visible = !!act && !i.demo;
            btn.sensitive = !i.busyT3;
            btn.remove_css_class(act === 'revoke' ? 'suggested-action' : 'destructive-action');
            btn.add_css_class(act === 'revoke' ? 'destructive-action' : 'suggested-action');
        };
        update();
        const id = s.connect('changed::daemon-info', update);
        window.connect('close-request', () => {
            s.disconnect(id);
            return false;
        });
        return page;
    }

    // MARK: About

    _aboutPage(s) {
        const page = new Adw.PreferencesPage({title: 'About', icon_name: 'help-about-symbolic'});
        const about = group('Hangtime');
        const version = this.metadata['version-name'] ?? `${this.metadata.version ?? 'dev'}`;
        const v = new Adw.ActionRow({title: 'Version', subtitle: version});
        v.add_prefix(new Gtk.Image({gicon: this._icon('hangtime'), pixel_size: 32}));
        about.add(v);
        const site = new Adw.ActionRow({title: 'Website', subtitle: 'github.com/Sevi-py/hangtime', activatable: true});
        site.add_suffix(new Gtk.Image({icon_name: 'go-next-symbolic'}));
        site.connect('activated', () => Gio.AppInfo.launch_default_for_uri('https://github.com/Sevi-py/hangtime', null));
        about.add(site);
        const privacy = new Adw.ActionRow({title: 'Privacy',
            subtitle: 'No server, no analytics. Hangtime only talks to the providers (like the CLIs do) and ' +
                'downloads LiteLLM\'s price list from GitHub.'});
        about.add(privacy);
        page.add(about);

        const adv = group('Troubleshooting',
            'Logs: journalctl --user -b -g hangtime. One-off check: hangtimed dump --history');
        adv.add(switchRow(s, 'demo-mode', 'Demo mode', 'Made-up numbers, nothing is fetched (for trying it out and screenshots)'));
        const path = new Adw.EntryRow({title: 'Backend path (empty = bundled hangtimed)', text: s.get_string('daemon-path'),
            show_apply_button: true});
        path.connect('apply', () => s.set_string('daemon-path', path.text.trim()));
        adv.add(path);
        page.add(adv);
        return page;
    }
}
