// Limit math and formatting of the extension, checked against the macOS app's behaviour (Shared/Models.swift,
// Shared/Theme.swift). Run: node --import ./linux/tests/gi-stub.mjs linux/tests/logic.test.mjs
import assert from 'node:assert/strict';

import * as F from '../gnome-extension/lib/format.js';
import * as M from '../gnome-extension/lib/model.js';

const now = Date.now() / 1000;
const snap = {windows: [
    {id: 'f', kind: 'model', title: 'Weekly · Fable', used: 0.5, resetsAt: now + 86400, duration: 7 * 86400},
    {id: 'w', kind: 'weekly', title: 'Weekly', used: 1, resetsAt: now + 86400, duration: 7 * 86400},
    {id: 's', kind: 'session', title: 'Session (5h)', used: 0.2, resetsAt: now + 3600, duration: 5 * 3600},
]};

// Picking the top bar limit
assert.equal(M.pick(snap, 'session').id, 's');
assert.equal(M.pick(snap, 'weekly').id, 'w');
assert.equal(M.pick(snap, 'tightest').id, 'w');
assert.equal(M.pick({windows: [snap.windows[0]]}, 'session').id, 'f');

// Blocked by the used-up weekly limit
const blocked = M.blocked(snap, M.pick(snap, 'session'));
assert.equal(blocked.used, 1);
assert.equal(blocked.resetsAt, now + 86400);
assert.equal(M.blocked({windows: [{...snap.windows[1], stale: true}, snap.windows[2]]}, snap.windows[2]).used, 0.2);

// Even pace
assert.ok(Math.abs(M.evenPaceRemaining(snap.windows[2], now) - 0.2) < 1e-9);
assert.ok(Math.abs(M.paceDelta(snap.windows[2], now) - 0.6) < 1e-9);
assert.equal(M.evenPaceRemaining({used: 0, resetsAt: null, duration: 3600}), null);

// Order: session, weekly, model, other
assert.deepEqual(M.sortedWindows(snap).map(w => w.id), ['s', 'w', 'f']);

// Formatting
assert.equal(F.duration(2 * 3600 + 14 * 60), '2h 14m');
assert.equal(F.duration(3 * 86400 + 4 * 3600), '3d 4h');
assert.equal(F.duration(3 * 86400 + 4 * 3600, true), '3d');
assert.equal(F.duration(30), '<1m');
assert.equal(F.duration(0), 'now');
assert.equal(F.percent(0.765), '77%');
assert.equal(F.tokens(1_530_000), '1.5M');
assert.equal(F.cost(12.3), '$12.30');
assert.equal(F.cost(1234), '$1.2K');
assert.equal(F.dayKey(new Date(2026, 0, 5)), '2026-01-05');

// History totals
const h = {days: {'2026-01-05': {claude: [1.5, 100], codex: [0.5, 50]}}};
assert.equal(M.dayTotal(h, '2026-01-05', ['claude', 'codex'], 'cost'), 2);
assert.equal(M.dayTotal(h, '2026-01-05', ['codex'], 'tokens'), 50);
assert.equal(M.dayTotal(h, '2026-01-06', ['codex'], 'tokens'), 0);

console.log('extension logic: ok');
