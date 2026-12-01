// Runs `hangtimed` (the Swift backend) as a child process and talks to it in newline-delimited JSON over
// stdio. The daemon exits by itself when its stdin closes, so it never outlives the extension.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const encoder = new TextEncoder();

export class DaemonClient {
    /**
     * @param {object} params
     * @param {string[]} params.argv - command line
     * @param {(msg: object) => void} params.onMessage
     * @param {(status: object) => void} params.onStatus - {running: bool, error?: string}
     */
    constructor({argv, onMessage, onStatus}) {
        this._argv = argv;
        this._onMessage = onMessage;
        this._onStatus = onStatus;
        this._queue = [];
        this._writing = false;
        this._restarts = [];
        this._restartId = 0;
        this._stopped = false;
        this._onStart = null;
    }

    /** Called with `send` after every (re)start, e.g. to push the current settings. */
    set onStart(fn) {
        this._onStart = fn;
    }

    start() {
        this._stopped = false;
        let proc;
        try {
            proc = Gio.Subprocess.new(this._argv,
                Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE);
        } catch (e) {
            this._onStatus({running: false, error: e.message});
            return;
        }
        const cancellable = new Gio.Cancellable();
        this._proc = proc;
        this._cancellable = cancellable;
        this._stdin = proc.get_stdin_pipe();
        this._stdout = new Gio.DataInputStream({base_stream: proc.get_stdout_pipe(), close_base_stream: true});
        this._queue = [];
        this._writing = false;
        this._onStatus({running: true});
        this._readLine(this._stdout, cancellable);
        proc.wait_async(null, (p, res) => {
            try {
                p.wait_finish(res);
            } catch {}
            if (this._proc !== p)
                return;   // an older process
            this._proc = null;
            if (this._stopped)
                return;
            const code = p.get_if_exited() ? p.get_exit_status() : -1;
            this._onStatus({running: false, error: `hangtimed stopped (exit ${code})`});
            this._scheduleRestart();
        });
        this._onStart?.();
    }

    _readLine(stream, cancellable) {
        stream.read_line_async(GLib.PRIORITY_DEFAULT, cancellable, (s, res) => {
            let line;
            try {
                [line] = s.read_line_finish_utf8(res);
            } catch (e) {
                if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    console.debug(`Hangtime: reading from hangtimed failed: ${e.message}`);
                return;
            }
            if (line === null)
                return;   // EOF
            if (line.length > 0) {
                try {
                    this._onMessage(JSON.parse(line));
                } catch (e) {
                    logError(e, 'Hangtime: bad message from hangtimed');
                }
            }
            this._readLine(stream, cancellable);
        });
    }

    /** Crash loop protection: at most 5 restarts per 10 minutes, with a growing delay. */
    _scheduleRestart() {
        const t = Date.now();
        this._restarts = this._restarts.filter(r => t - r < 600_000);
        if (this._restarts.length >= 5) {
            this._onStatus({running: false, error: 'hangtimed keeps stopping. See `journalctl --user -b | grep hangtimed`.'});
            return;
        }
        this._restarts.push(t);
        const delay = 2 ** this._restarts.length;
        this._restartId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, delay, () => {
            this._restartId = 0;
            if (!this._stopped)
                this.start();
            return GLib.SOURCE_REMOVE;
        });
    }

    get running() {
        return !!this._proc;
    }

    send(obj) {
        if (!this._proc)
            return;
        this._queue.push(encoder.encode(`${JSON.stringify(obj)}\n`));
        this._flush();
    }

    // GOutputStream allows one pending operation at a time, so writes are queued.
    _flush() {
        if (this._writing || this._queue.length === 0 || !this._stdin)
            return;
        this._writing = true;
        const stdin = this._stdin;
        const bytes = new GLib.Bytes(this._queue.shift());
        stdin.write_bytes_async(bytes, GLib.PRIORITY_DEFAULT, this._cancellable, (s, res) => {
            try {
                s.write_bytes_finish(res);
            } catch (e) {
                if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    console.debug(`Hangtime: writing to hangtimed failed: ${e.message}`);
                this._queue = [];
            }
            this._writing = false;
            if (this._stdin === stdin)
                this._flush();
        });
    }

    stop() {
        this._stopped = true;
        if (this._restartId) {
            GLib.source_remove(this._restartId);
            this._restartId = 0;
        }
        this._cancellable?.cancel();
        const proc = this._proc;
        this._proc = null;
        this._stdin = null;
        this._queue = [];
        if (proc) {
            // Closing stdin makes it exit cleanly; SIGTERM in case it's busy.
            try {
                proc.get_stdin_pipe()?.close(null);
            } catch {}
            proc.send_signal(15);
        }
    }
}
