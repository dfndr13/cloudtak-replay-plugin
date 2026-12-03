// Replay v2 server tests. Run inside a CloudTAK checkout: copy server/plugin-replay.ts to
// api/stateless/routes/ and this file to api/test/, then from api/:
//   POSTGRES=postgres://... npx tsx --test test/replay-shapes.srv.test.ts
// Shapes are saved through CloudTAK's own /api/profile/feature routes, as the browser does,
// so the test covers the database trigger as well as the Replay routes.
import test from 'node:test';
import assert from 'node:assert';
import Flight from './flight.js';

const flight = new Flight();

flight.init({ takserver: true });
flight.takeoff();
flight.user({ username: 'admin', admin: true });
flight.user({ username: 'alpha', admin: false });
flight.user({ username: 'bravo', admin: false });

type Change = { id: string; username: string; feature_id: string; op: string; changed_at: string; deleted: boolean | null; properties: Record<string, unknown> | null; geometry: { type: string; coordinates: unknown } | null };
type Shapes = { initial: Change[]; changes: Change[]; next?: string };

const T0 = new Date(Date.now() - 60_000).toISOString();
let tMid = '';

function polygon(id: string, callsign: string, lon: number) {
    const time = new Date().toISOString();
    return {
        id,
        type: 'Feature',
        path: '/',
        properties: { type: 'u-d-f', how: 'h-e', time, start: time, stale: time, callsign, center: [lon, 38.5] },
        geometry: { type: 'Polygon', coordinates: [[[lon, 38.5], [lon + 0.01, 38.5], [lon + 0.01, 38.51], [lon, 38.5]]] },
    };
}

async function put(user: string, body: unknown) {
    await flight.fetch('/api/profile/feature', { method: 'PUT', auth: { bearer: flight.token[user] }, body }, true);
}

async function call(user: string, url: string, method = 'GET', body?: unknown, expectStatus = 200): Promise<unknown> {
    const res = await flight.fetch(url, { method, auth: { bearer: flight.token[user] }, ...(body === undefined ? {} : { body }) }, false);
    assert.equal(res.status, expectStatus, `${method} ${url}: ${JSON.stringify(res.body)}`);
    return res.body;
}

async function shapes(user: string, query: Record<string, string>, expectStatus = 200): Promise<Shapes> {
    const qs = new URLSearchParams({ start: T0, end: new Date(Date.now() + 60_000).toISOString(), ...query });
    const res = await flight.fetch(`/api/replay/shapes?${qs.toString()}`, { method: 'GET', auth: { bearer: flight.token[user] } }, false);
    assert.equal(res.status, expectStatus, JSON.stringify(res.body));
    return res.body as Shapes;
}

test('status: recording is on; the reason field is for admins only', async () => {
    const body = await call('admin', '/api/replay/status') as { version: string; admin: boolean; shapes: { enabled: boolean }; retention_days: number };
    assert.equal(body.version, '2.0.0');
    assert.equal(body.admin, true);
    assert.equal(body.shapes.enabled, true);
    assert.equal(body.retention_days, 180);
    const user = await call('alpha', '/api/replay/status') as { admin: boolean };
    assert.equal(user.admin, false);
});

test('draw, retry, edit, delete, restore through CloudTAK routes', async () => {
    const first = polygon('alpha-1', 'Search Area 1', -97.6);
    await put('alpha', first);
    await put('alpha', first);                                                // outbox retry: same body again
    tMid = new Date().toISOString();
    await put('alpha', polygon('alpha-1', 'Search Area 1A', -97.6));         // rename
    await flight.fetch('/api/profile/feature/alpha-1', { method: 'DELETE', auth: { bearer: flight.token.alpha } }, true);
    await put('alpha', polygon('alpha-1', 'Search Area 1A', -97.6));         // restore
    await put('bravo', polygon('bravo-1', 'Bravo note', -96.0));

    const own = await shapes('alpha', {});
    const ops = own.changes.filter((c) => c.feature_id === 'alpha-1').map((c) => c.op);
    assert.deepEqual(ops, ['create', 'update', 'delete', 'restore']);   // the retry added nothing
    assert.ok(own.changes.every((c) => c.username === 'alpha@example.com'), 'alpha sees only her own shapes');
    const last = own.changes[own.changes.length - 1];
    assert.equal(last.geometry?.type, 'Polygon');
});

test('visibility: users see only their own unshared shapes; admins see all', async () => {
    const bravo = await shapes('bravo', {});
    assert.ok(bravo.changes.length > 0);
    assert.ok(bravo.changes.every((c) => c.username === 'bravo@example.com'));

    await shapes('bravo', { user: 'alpha@example.com' }, 403);

    const all = await shapes('admin', {});
    const users = new Set(all.changes.map((c) => c.username));
    assert.ok(users.has('alpha@example.com') && users.has('bravo@example.com'));

    const one = await shapes('admin', { user: 'bravo@example.com' });
    assert.ok(one.changes.length > 0 && one.changes.every((c) => c.username === 'bravo@example.com'));
});

test('initial state: a shape drawn before the window starts is returned as it was', async () => {
    const res = await shapes('alpha', { start: tMid });
    const first = res.initial.find((c) => c.feature_id === 'alpha-1');
    assert.ok(first, 'alpha-1 existed at tMid');
    assert.equal(first.properties?.callsign, 'Search Area 1');
    // Every change returned is after the window start, and the rename is among them.
    assert.ok(res.changes.every((c) => new Date(c.changed_at).getTime() > new Date(tMid).getTime()));
    assert.ok(res.changes.some((c) => c.feature_id === 'alpha-1' && c.properties?.callsign === 'Search Area 1A'));
});

test('area filter: a shape outside the box is left out', async () => {
    const res = await shapes('admin', { bbox: '-97.7,38.4,-97.5,38.6' });
    assert.ok(res.changes.some((c) => c.feature_id === 'alpha-1'));
    assert.ok(!res.changes.some((c) => c.feature_id === 'bravo-1'));
});

test('bad input is refused', async () => {
    await shapes('alpha', { bbox: '1,2,3' }, 400);
    await shapes('alpha', { start: 'yesterday' }, 400);
    await shapes('alpha', { start: new Date(Date.now() - 30 * 86400_000).toISOString() }, 400);
    await shapes('alpha', { after: '-5' }, 400);
});

test('settings: only an admin can change retention', async () => {
    await call('alpha', '/api/replay/settings', 'PUT', { retention_days: 30 }, 401);
    await call('admin', '/api/replay/settings', 'PUT', { retention_days: 30 });
    const st = await call('admin', '/api/replay/status') as { retention_days: number };
    assert.equal(st.retention_days, 30);
});

test('a permanent delete is recorded as purge, and the shape is gone from the state', async () => {
    await flight.fetch('/api/profile/feature/bravo-1', { method: 'DELETE', auth: { bearer: flight.token.bravo } }, true);
    await flight.fetch('/api/profile/feature/bravo-1?permanent=true', { method: 'DELETE', auth: { bearer: flight.token.bravo } }, true);
    const res = await shapes('bravo', {});
    const ops = res.changes.filter((c) => c.feature_id === 'bravo-1').map((c) => c.op);
    assert.deepEqual(ops, ['create', 'delete', 'purge']);
    const later = await shapes('bravo', { start: new Date().toISOString() });
    assert.ok(!later.initial.some((c) => c.feature_id === 'bravo-1'));
});

test('after an uninstall (no alive stamp for 7 days) the trigger records nothing', async () => {
    const pg = flight.config?.pg;
    assert.ok(pg, 'test database');
    const { sql } = await import('drizzle-orm');
    await pg.execute(sql`UPDATE replay_alive SET seen_at = now() - interval '8 days'`);
    await put('alpha', polygon('alpha-gone', 'After Uninstall', -97.2));
    let res = await shapes('alpha', {});
    assert.ok(!res.changes.some((c) => c.feature_id === 'alpha-gone'), 'nothing recorded while stale');

    await pg.execute(sql`UPDATE replay_alive SET seen_at = now()`);           // reinstalled / API restarted
    await put('alpha', polygon('alpha-gone', 'After Reinstall', -97.2));
    res = await shapes('alpha', {});
    assert.ok(res.changes.some((c) => c.feature_id === 'alpha-gone' && c.properties?.callsign === 'After Reinstall'));
});

// --- Replay v1 recordings and files --------------------------------------------------

const V1_COT = (uid: string, time: string, lon: number) =>
    `<event version="2.0" uid="${uid}" type="a-f-G-U-C" how="m-g" time="${time}" start="${time}" stale="${new Date(Date.parse(time) + 120_000).toISOString()}">`
    + `<point lat="38.5" lon="${String(lon)}" hae="400" ce="9999999" le="9999999"/><detail><contact callsign="Leader 1"/></detail></event>`;

test('v1: no v1 tables -> empty list for an admin, 403-style refusal for a user', async () => {
    const empty = await call('admin', '/api/replay/v1/events') as { items: unknown[] };
    assert.deepEqual(empty.items, []);
    await call('alpha', '/api/replay/v1/events', 'GET', undefined, 401);
});

test('v1: stored recordings are listed and converted for admins only', async () => {
    const pg = flight.config?.pg;
    assert.ok(pg, 'test database');
    const { sql } = await import('drizzle-orm');
    await pg.execute(sql`CREATE TABLE IF NOT EXISTS replay_events (id SERIAL PRIMARY KEY, name TEXT NOT NULL, started_at TIMESTAMPTZ NOT NULL DEFAULT now(), ended_at TIMESTAMPTZ, status TEXT NOT NULL DEFAULT 'recording', username TEXT NOT NULL)`);
    await pg.execute(sql`CREATE TABLE IF NOT EXISTS replay_cot (id BIGSERIAL PRIMARY KEY, event INTEGER NOT NULL REFERENCES replay_events(id) ON DELETE CASCADE, connection INTEGER, source TEXT NOT NULL DEFAULT 'gateway', uid TEXT NOT NULL, cot_type TEXT, recorded_at TIMESTAMPTZ NOT NULL DEFAULT now(), sha256 TEXT NOT NULL, cot_xml TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'cot')`);
    const ev = await pg.execute(sql`INSERT INTO replay_events (name, started_at, ended_at, status, username) VALUES ('Exercise A', '2026-09-12T23:00:00Z', '2026-09-12T23:10:00Z', 'stopped', 'admin@example.com') RETURNING id`) as unknown as Array<{ id: number }>;
    const id = ev[0].id;
    await pg.execute(sql`INSERT INTO replay_cot (event, uid, cot_type, recorded_at, sha256, cot_xml, kind) VALUES
        (${id}, 'unit-1', 'a-f-G-U-C', '2026-09-12T23:01:00Z', 'a', ${V1_COT('unit-1', '2026-09-12T23:01:00Z', -97)}, 'cot'),
        (${id}, 'unit-1', 'a-f-G-U-C', '2026-09-12T23:02:00Z', 'b', ${V1_COT('unit-1', '2026-09-12T23:02:00Z', -96.99)}, 'cot'),
        (${id}, 'bad-1', 'a-f-G', '2026-09-12T23:03:00Z', 'c', 'not xml', 'cot'),
        (${id}, 'drawn-1', NULL, '2026-09-12T23:04:00Z', 'd', '', 'removed')`);

    const list = await call('admin', '/api/replay/v1/events') as { items: Array<{ id: number; name: string; rows: number }> };
    assert.deepEqual(list.items.map((e) => [e.name, e.rows]), [['Exercise A', 4]]);
    await call('bravo', `/api/replay/v1/events/${String(id)}`, 'GET', undefined, 401);

    const conv = await call('admin', `/api/replay/v1/events/${String(id)}`) as { name: string; start: string; end: string; tak: Array<{ id: string; properties: Record<string, unknown>; geometry: { coordinates: number[] } }>; removals: Array<{ uid: string }>; skipped: number };
    assert.equal(conv.name, 'Exercise A');
    assert.equal(conv.tak.length, 2);
    assert.equal(conv.skipped, 1);
    assert.deepEqual(conv.removals.map((r) => r.uid), ['drawn-1']);
    assert.equal(conv.tak[0].properties.callsign, 'Leader 1');
    assert.equal(conv.tak[0].properties.time, '2026-09-12T23:01:00.000Z');
    assert.equal(Date.parse(String(conv.tak[0].properties.stale)) - Date.parse(String(conv.tak[0].properties.time)), 120_000);
    assert.equal(conv.start, '2026-09-12T23:01:00.000Z');
    assert.equal(conv.end, '2026-09-12T23:04:00.000Z');
    await call('admin', '/api/replay/v1/events/999999', 'GET', undefined, 404);
});

test('v1: an export file is converted for any user, nothing stored', async () => {
    const file = {
        format: 'cloudtak-replay-export-v1',
        event: { name: 'From a file', started_at: '2026-09-12T23:00:00Z' },
        cots: [{ uid: 'unit-9', recorded_at: '2026-09-12T23:05:00Z', cot_xml: V1_COT('unit-9', '2026-09-12T23:05:00Z', -95), source: 'gateway', sha256: 'x' }],
    };
    const conv = await call('alpha', '/api/replay/v1/convert', 'POST', file) as { name: string; tak: unknown[] };
    assert.equal(conv.name, 'From a file');
    assert.equal(conv.tak.length, 1);
    await call('alpha', '/api/replay/v1/convert', 'POST', { ...file, format: 'something-else' }, 400);
    await call('alpha', '/api/replay/v1/convert', 'POST', { ...file, cots: [] }, 400);
});

flight.landing();
