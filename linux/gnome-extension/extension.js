// Hangtime for GNOME: what's left of your AI coding subscriptions, in the top bar.
//
// The extension is the UI. The work (reading the CLIs' logins, asking the providers, parsing session logs) is done
// by `hangtimed`, a small Swift program built from the same provider code as the macOS app. It's bundled in
// `bin/` and runs as a child process for as long as the extension is enabled.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {DaemonClient} from './lib/daemon.js';
import {DateFormatter} from './lib/format.js';
import {HangtimeIndicator} from './lib/indicator.js';
import {PROVIDER_IDS} from './lib/model.js';

/** Settings the daemon needs; changing any of them pushes the settings again. */
const DAEMON_KEYS = [
    'commands', 'disabled-providers', 'provider-order', 'refresh-minutes', 'show-model-limits', 'claude-probe',
    'history-source', 'notify-when-any-limit-resets', 'low-threshold-alerts', 'low-threshold', 'notify-reset-expiry',
    'notify-logged-out', 'time-format', 'date-format',
];

/** Settings that only change how things look. */
const VIEW_KEYS = [
    'panel-style', 'panel-window', 'panel-shows-reset-time', 'zero-when-blocked', 'hidden-in-panel',
    'show-pace-marker', 'color-by-provider', 'show-model-limits', 'show-banked-resets', 'confirm-before-redeem',
    'show-chart', 'show-heatmap', 'chart-days', 'history-metric', 'heatmap-palette', 'time-format', 'date-format',
    'reset-display', 'disabled-providers', 'provider-order',
];

export default class HangtimeExtension extends Extension {
    enable() {
        this.settings = this.getSettings();
        this.formatter = new DateFormatter(this.settings);
        this.state = null;
        this.daemonStatus = null;
        this._icons = new Map();
        this._signals = [];
        this._pushId = 0;
        this._source = null;

        this._addIndicator();

        const on = (key, fn) => this._signals.push(this.settings.connect(`changed::${key}`, fn));
        for (const key of DAEMON_KEYS)
            on(key, () => this._pushSettingsSoon());
        for (const key of VIEW_KEYS)
            on(key, () => this._indicator?.update());
        on('panel-box', () => this._addIndicator());
        on('daemon-path', () => this._restartDaemon());
        on('demo-mode', () => this._restartDaemon());
        on('t3-request', () => {
            const action = this.settings.get_string('t3-request').split(':')[0];
            if (action)
                this.send({cmd: 't3', action});
        });
        // "System" time format follows GNOME's clock setting.
        this._clockSignal = this.formatter._interface?.connect('changed::clock-format', () => {
            this._pushSettingsSoon();
            this._indicator?.update();
        });

        this._startDaemon();
    }

    disable() {
        this._daemon?.stop();
        this._daemon = null;
        for (const id of this._signals)
            this.settings.disconnect(id);
        this._signals = [];
        if (this._clockSignal)
            this.formatter._interface?.disconnect(this._clockSignal);
        this._clockSignal = 0;
        if (this._pushId)
            GLib.source_remove(this._pushId);
        this._pushId = 0;
        this._indicator?.destroy();
        this._indicator = null;
        this._source?.destroy();
        this._source = null;
        this._icons = null;
        this.formatter = null;
        this.settings = null;
        this.state = null;
    }

    /** (Re)creates the top bar item in the chosen part of the top bar. */
    _addIndicator() {
        this._indicator?.destroy();
        this._indicator = new HangtimeIndicator(this);
        const where = this.settings.get_string('panel-box');
        Main.panel.addToStatusArea(this.uuid, this._indicator, where === 'right' ? 0 : -1, where);
    }

    // MARK: Helpers used by the indicator

    icon(name) {
        let icon = this._icons.get(name);
        if (!icon) {
            icon = Gio.icon_new_for_string(`${this.path}/icons/${name}.svg`);
            this._icons.set(name, icon);
        }
        return icon;
    }

    send(cmd) {
        this._daemon?.send(cmd);
    }

    showPreferences() {
        this._indicator?.menu.close();
        this.openPreferences();
    }

    refresh(force) {
        this.send({cmd: 'refresh', history: force, force});
    }

    // MARK: Daemon

    _daemonPath() {
        const custom = this.settings.get_string('daemon-path').trim();
        if (custom)
            return custom;
        const bundled = `${this.path}/bin/hangtimed`;
        const file = Gio.File.new_for_path(bundled);
        if (file.query_exists(null)) {
            // Zip installs (gnome-extensions install) can drop the executable bit.
            if (!GLib.file_test(bundled, GLib.FileTest.IS_EXECUTABLE)) {
                try {
                    file.set_attribute_uint32('unix::mode', 0o755, Gio.FileQueryInfoFlags.NONE, null);
                } catch (e) {
                    console.warn(`Hangtime: couldn't make ${bundled} executable: ${e.message}`);
                }
            }
            return bundled;
        }
        return GLib.find_program_in_path('hangtimed');
    }

    _startDaemon() {
        const path = this._daemonPath();
        if (!path) {
            this.daemonStatus = {running: false,
                error: 'hangtimed is missing. Reinstall Hangtime with linux/install.sh, or set its path in Settings → About.'};
            this._indicator.update();
            return;
        }
        const argv = [path];
        if (this.settings.get_boolean('demo-mode'))
            argv.push('--demo');
        this._daemon = new DaemonClient({
            argv,
            onMessage: msg => this._onMessage(msg),
            onStatus: status => {
                this.daemonStatus = status.running ? null : status;
                this._indicator?.update();
            },
        });
        this._daemon.onStart = () => this._pushSettings();
        this._daemon.start();
    }

    _restartDaemon() {
        this._daemon?.stop();
        this._daemon = null;
        this.state = null;
        this._startDaemon();
    }

    _pushSettingsSoon() {
        if (this._pushId)
            GLib.source_remove(this._pushId);
        this._pushId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 300, () => {
            this._pushId = 0;
            this._pushSettings();
            return GLib.SOURCE_REMOVE;
        });
    }

    _pushSettings() {
        const s = this.settings;
        const disabled = s.get_strv('disabled-providers');
        const enabled = {};
        for (const p of PROVIDER_IDS)
            enabled[p] = !disabled.includes(p);
        this.send({
            cmd: 'settings',
            commands: s.get_value('commands').deepUnpack(),
            enabled,
            order: s.get_strv('provider-order'),
            refreshMinutes: s.get_double('refresh-minutes'),
            showModelLimits: s.get_boolean('show-model-limits'),
            claudeProbe: s.get_boolean('claude-probe'),
            historySource: s.get_string('history-source'),
            notifyWhenAnyLimitResets: s.get_boolean('notify-when-any-limit-resets'),
            lowThresholdAlerts: s.get_boolean('low-threshold-alerts'),
            lowThreshold: s.get_double('low-threshold'),
            notifyResetExpiry: s.get_boolean('notify-reset-expiry'),
            notifyLoggedOut: s.get_boolean('notify-logged-out'),
            timeFormat: this.formatter.resolvedTimeFormat,
            dateFormat: s.get_string('date-format'),
        });
    }

    _onMessage(msg) {
        switch (msg.type) {
        case 'state':
            this.state = msg;
            this._indicator?.update({fromDaemon: true});
            this._shareInfo(msg);
            break;
        case 'toast':
            // Results of actions (sign in, redeem): in the menu when it's open, otherwise as a notification.
            if (this._indicator?.menu.isOpen)
                this._indicator.showToast(msg.text);
            else
                this._notify('Hangtime', msg.text);
            break;
        case 'notify':
            this._notify(msg.title, msg.body);
            break;
        }
    }

    /** CLI status and T3 Code access for the preferences window (which runs in its own process). */
    _shareInfo(state) {
        const info = {
            providers: Object.fromEntries((state.providers ?? []).map(p =>
                [p.id, {installed: p.installed, version: p.version ?? null, status: p.snapshot?.status ?? null,
                    account: p.snapshot?.account ?? null}])),
            t3: state.t3 ?? null,
            busyT3: (state.busy ?? []).includes('t3'),
            demo: !!state.demo,
        };
        const json = JSON.stringify(info);
        if (json !== this.settings.get_string('daemon-info'))
            this.settings.set_string('daemon-info', json);
    }

    // MARK: Notifications

    _notify(title, body) {
        if (!this._source) {
            this._source = new MessageTray.Source({title: 'Hangtime', icon: this.icon('hangtime')});
            this._source.connect('destroy', () => {
                this._source = null;
            });
            Main.messageTray.add(this._source);
        }
        const n = new MessageTray.Notification({source: this._source, title, body});
        n.connect('activated', () => this._indicator?.menu.open());
        this._source.addNotification(n);
    }
}
