// Replay v2 recordings: server tests. Run inside a CloudTAK checkout like
// replay-shapes.srv.test.ts. The TAK Server is CloudTAK's mock: its history answer is
// stubbed here, and the recorder is run directly instead of waiting for its timer.
import test from 'node:test';
import assert from 'node:assert';
import { sql } from 'drizzle-orm';
import Flight from './flight.js';
import {
    parseRecording, nextStep, canView, canChange, missionUids, featureUid, runRecorder,
    importV1, v1Name, CHUNK_MS, SETTLE_MS,
} from '../stateless/routes/plugin-replay.js';

const flight = new Flight();

flight.init({ takserver: true });
flight.takeoff();
flight.user({ username: 'admin', admin: true });
flight.user({ username: 'alpha', admin: false });
flight.user({ username: 'bravo', admin: false });

const HOUR = 60 * 60 * 1000;
const NOW = Date.now();
const START = new Date(Math.floor((NOW - 3 * HOUR) / HOUR) * HOUR);
const END = new Date(START.getTime() + 2 * HOUR);

type Rec = { id: number; name: string; status: string; events: number; done_until: string; can_change: boolean; channels: string[]; all_channels: boolean };

async function call(user: string, url: string, method = 'GET', body?: unknown, expectStatus = 200): Promise<unknown> {
    const res = await flight.fetch(url, { method, auth: { bearer: flight.token[user] }, ...(body === undefined ? {} : { body }) }, false);
    assert.equal(res.status, expectStatus, `${method} ${url}: ${JSON.stringify(res.body)}`);
    return res.body;
}

function event(uid: string, iso: string): string {
    return `<event version="2.0" uid="${uid}" type="a-f-G-U-C" how="m-g" time="${iso}" start="${iso}" stale="${iso}">`
        + `<point lat="38.5" lon="-97.6" hae="0" ce="9999999" le="9999999"/><detail><contact callsign="${uid}"/></detail></event>`;
}

const saCalls: string[] = [];

test('mock TAK Server: history, channels and isAdmin', () => {
    flight.tak.mockMarti.unshift(async (req, res) => {
        const url = new URL(req.url ?? '/', 'https://localhost');
        if (req.method === 'GET' && url.pathname === '/Marti/api/cot/sa') {
            saCalls.push(url.search);
            const start = Date.parse(url.searchParams.get('start') ?? '');
            // Two reports per hour asked for: one at the start, one 30 minutes in.
            const body = '<?xml version="1.0" encoding="UTF-8"?><events>'
                + event('unit-1', new Date(start).toISOString())
                + event('unit-2', new Date(start + 30 * 60_000).toISOString())
                + '</events>';
            res.writeHead(200, { 'Content-Type': 'application/xml' });
            res.end(body);
            return true;
        }
        if (req.method === 'GET' && url.pathname === '/Marti/api/groups/all') {
            // Our own channel list: CloudTAK's mock gives none on v14.4.0 and six on v14.6.1.
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ version: '3', type: 'com.bbn.marti.remote.groups.Group', data: ['Channel A', 'Channel B'].flatMap((name, i) => ['IN', 'OUT'].map((direction) => ({
                name, direction, created: '2026-01-01', type: 'SYSTEM', bitpos: i + 1, active: true,
            }))) }));
            return true;
        }
        if (req.method === 'GET' && url.pathname.startsWith('/Marti/api/missions/guid/')) {
            // No Data Syncs on the mock TAK Server: every lookup is "not found".
            res.writeHead(404, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ message: 'Mission not found' }));
            return true;
        }
        if (req.method === 'GET' && url.pathname === '/Marti/api/util/isAdmin') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end('false');
            return true;
        }
        return false;
    });
});

test('parseRecording: name and window checks', () => {
    const ok = parseRecording({ name: '  1234 Elm\nStreet   Fire ', start: START.toISOString(), end: END.toISOString() }, NOW);
    assert.equal(ok.name, '1234 Elm Street Fire');
    assert.throws(() => parseRecording({ name: ' ', start: START.toISOString(), end: END.toISOString() }, NOW), /name/);
    assert.throws(() => parseRecording({ name: 'x', start: END.toISOString(), end: START.toISOString() }, NOW), /after the start/);
    assert.throws(() => parseRecording({ name: 'x', start: START.toISOString(), end: new Date(START.getTime() + 8 * 24 * HOUR).toISOString() }, NOW), /7 days long/);
    assert.throws(() => parseRecording({ name: 'x', start: new Date(NOW + 7 * 24 * HOUR).toISOString(), end: new Date(NOW + 8 * 24 * HOUR).toISOString() }, NOW), /7 days from now/);
    assert.throws(() => parseRecording({ name: 'x'.repeat(121), start: START.toISOString(), end: END.toISOString() }, NOW), /120/);
});

test('nextStep: hour steps, waits for the hour to end, stops at the end', () => {
    const s = START.getTime();
    assert.deepEqual(nextStep(s, s + 2 * HOUR, s + 3 * HOUR), { start: s, end: s + CHUNK_MS });
    assert.deepEqual(nextStep(s + HOUR, s + 90 * 60_000, s + 3 * HOUR), { start: s + HOUR, end: s + 90 * 60_000 });
    assert.equal(nextStep(s, s + 2 * HOUR, s + HOUR + SETTLE_MS - 1), undefined);
    assert.equal(nextStep(s + 2 * HOUR, s + 2 * HOUR, s + 9 * HOUR), undefined);
});

test('canView / canChange: recorder, admins, channels, Data Sync', () => {
    const rec = { owner: 'a@x', scope: 'channels', channels: ['Fire', 'EMS'], all_channels: false };
    const v = (email: string, channels: string[], extra: Partial<{ cloudAdmin: boolean; takAdmin: boolean }> = {}) => ({
        email, cloudAdmin: false, takAdmin: false, channels: new Set(channels), ...extra,
    });
    assert.equal(canView(rec, v('a@x', []), false), true);
    assert.equal(canView(rec, v('b@x', ['Fire', 'EMS', 'LE']), false), true);
    assert.equal(canView(rec, v('b@x', ['Fire']), false), false);
    assert.equal(canView(rec, v('b@x', [], { cloudAdmin: true }), false), true);
    const all = { ...rec, all_channels: true };
    assert.equal(canView(all, v('b@x', ['Fire', 'EMS']), false), false);
    assert.equal(canView(all, v('b@x', [], { takAdmin: true }), false), true);
    const ds = { ...rec, scope: 'mission' };
    assert.equal(canView(ds, v('b@x', ['Fire', 'EMS']), false), false);
    assert.equal(canView(ds, v('b@x', []), true), true);
    assert.equal(canChange({ owner: 'a@x' }, { email: 'b@x', cloudAdmin: false }), false);
    assert.equal(canChange({ owner: 'a@x' }, { email: 'b@x', cloudAdmin: true }), true);
});

test('missionUids / featureUid', () => {
    const uids = missionUids({ uids: [{ data: 'u1' }, 'u2', { nope: 1 }] }, [{ contentUid: 'u3' }, {}]);
    assert.deepEqual([...uids].sort(), ['u1', 'u2', 'u3']);
    assert.equal(featureUid({ id: 'abc' }), 'abc');
    assert.equal(featureUid({ id: 7 }), '7');
    assert.equal(featureUid({ properties: { id: 'p' } }), 'p');
    assert.equal(featureUid({}), undefined);
});

let recId = 0;

test('create: a recording starts filling', async () => {
    const rec = await call('alpha', '/api/replay/recordings', 'POST', {
        name: '1234 Elm Street Fire', start: START.toISOString(), end: END.toISOString(), scope: 'channels',
    }) as Rec;
    recId = rec.id;
    assert.equal(rec.status, 'recording');
    assert.equal(rec.events, 0);
    assert.equal(rec.can_change, true);
    assert.equal(rec.all_channels, false);
    assert.ok(rec.channels.length > 0, 'the recorder\'s channels are stored');
    // Saved recordings are kept until someone deletes them: no expiry date.
    assert.equal((rec as Record<string, unknown>).expires_at, undefined);
    const stored = await flight.config!.pg.execute(sql`SELECT expires_at FROM replay_recording WHERE id = ${rec.id}`) as unknown as Array<{ expires_at: unknown }>;
    assert.equal(stored[0].expires_at, null, 'no expiry date stored');
    await call('alpha', '/api/replay/recordings', 'POST', { name: '', start: START.toISOString(), end: END.toISOString(), scope: 'channels' }, 400);
    await call('alpha', '/api/replay/recordings', 'POST', { name: 'x', start: START.toISOString(), end: END.toISOString(), scope: 'mission' }, 400);
    // An area-limited recording is stored with its box (deleted again so the recorder test sees one recording).
    const boxed = await call('alpha', '/api/replay/recordings', 'POST', {
        name: 'Area test', start: START.toISOString(), end: END.toISOString(), scope: 'channels', bbox: '-98,38,-97,39',
    }) as Rec & { area: boolean };
    assert.equal(boxed.area, true);
    await call('alpha', `/api/replay/recordings/${String(boxed.id)}`, 'DELETE');
});

test('mission-uids: checks the window and the Data Sync', async () => {
    await call('alpha', `/api/replay/mission-uids?guid=x&start=${END.toISOString()}&end=${START.toISOString()}`, 'GET', undefined, 400);
    await call('alpha', `/api/replay/mission-uids?guid=00000000-0000-0000-0000-000000000000&start=${START.toISOString()}&end=${END.toISOString()}`, 'GET', undefined, 400);
});

test('recorder: copies both hours from the TAK Server, then finishes', async () => {
    await runRecorder(flight.config!);
    assert.equal(saCalls.length, 2, 'one TAK Server call per hour');
    const first = new URLSearchParams(saCalls[0]);
    assert.equal(first.get('start'), START.toISOString());
    assert.equal(first.get('end'), new Date(START.getTime() + HOUR - 1).toISOString(), 'hours do not overlap');
    const list = await call('alpha', '/api/replay/recordings') as { items: Rec[] };
    const rec = list.items.find((r) => r.id === recId);
    assert.ok(rec);
    assert.equal(rec.status, 'ready');
    assert.equal(rec.events, 4);
});

test('parts: two hours of reports plus the Features part', async () => {
    const body = await call('alpha', `/api/replay/recordings/${String(recId)}/parts`) as { parts: Array<{ seq: number; kind: string; events: number }> };
    assert.deepEqual(body.parts.map((p) => p.kind), ['tak', 'tak', 'shapes']);
    const part = await call('alpha', `/api/replay/recordings/${String(recId)}/parts/${String(body.parts[0].seq)}`) as { kind: string; tak: Array<{ id: string }> };
    assert.equal(part.kind, 'tak');
    assert.deepEqual(part.tak.map((f) => f.id).sort(), ['unit-1', 'unit-2']);
});

test('visibility: same channels see it; others cannot change it', async () => {
    // The mock TAK Server gives every user the same channels.
    const list = await call('bravo', '/api/replay/recordings') as { items: Rec[] };
    const rec = list.items.find((r) => r.id === recId);
    assert.ok(rec, 'bravo is in every channel of the recording');
    assert.equal(rec.can_change, false);
    await call('bravo', `/api/replay/recordings/${String(recId)}`, 'PATCH', { name: 'nope' }, 403);
    await call('bravo', `/api/replay/recordings/${String(recId)}`, 'DELETE', undefined, 403);
    const renamed = await call('alpha', `/api/replay/recordings/${String(recId)}`, 'PATCH', { name: 'Elm Street Fire (final)' }) as Rec;
    assert.equal(renamed.name, 'Elm Street Fire (final)');
});

test('delete: the recorder removes it and its parts', async () => {
    await call('alpha', `/api/replay/recordings/${String(recId)}`, 'DELETE');
    const list = await call('admin', '/api/replay/recordings') as { items: Rec[] };
    assert.equal(list.items.some((r) => r.id === recId), false);
    await call('alpha', `/api/replay/recordings/${String(recId)}/parts`, 'GET', undefined, 404);
});

// --- Replay v1: recordings left in v1's tables, and v1 export files ---------------------

const V1_COT = (uid: string, time: string, lon: number) =>
    `<event version="2.0" uid="${uid}" type="a-f-G-U-C" how="m-g" time="${time}" start="${time}" stale="${new Date(Date.parse(time) + 120_000).toISOString()}">`
    + `<point lat="38.5" lon="${String(lon)}" hae="400" ce="9999999" le="9999999"/><detail><contact callsign="Leader 1"/></detail></event>`;

type Part = { kind: string; tak?: Array<{ id: string; properties: Record<string, unknown> }>; removals?: Array<{ uid: string; t: string }> };

let v1Rec = 0;

test('v1Name: marks the copy and keeps the 120-character limit', () => {
    assert.equal(v1Name('Exercise A'), 'Exercise A (Replay v1)');
    assert.equal(v1Name('x'.repeat(200)).length, 120);
    assert.equal(v1Name('  '), 'Recording (Replay v1)');
});

test('v1 import: nothing to do without the v1 tables', async () => {
    assert.deepEqual(await importV1(flight.config!), { imported: 0, failed: 0 });
});

test('v1 import: each recording becomes a saved replay, an hour per part, once', async () => {
    const pg = flight.config!.pg;
    await pg.execute(sql`CREATE TABLE replay_events (id SERIAL PRIMARY KEY, name TEXT NOT NULL, started_at TIMESTAMPTZ NOT NULL DEFAULT now(), ended_at TIMESTAMPTZ, status TEXT NOT NULL DEFAULT 'recording', username TEXT NOT NULL)`);
    await pg.execute(sql`CREATE TABLE replay_cot (id BIGSERIAL PRIMARY KEY, event INTEGER NOT NULL REFERENCES replay_events(id) ON DELETE CASCADE, connection INTEGER, source TEXT NOT NULL DEFAULT 'gateway', uid TEXT NOT NULL, cot_type TEXT, recorded_at TIMESTAMPTZ NOT NULL DEFAULT now(), sha256 TEXT NOT NULL, cot_xml TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'cot')`);
    const ins = async (name: string) => (await pg.execute(sql`INSERT INTO replay_events (name, started_at, ended_at, status, username) VALUES (${name}, '2026-09-12T23:00:00Z', '2026-09-13T00:30:00Z', 'stopped', 'admin@example.com') RETURNING id`) as unknown as Array<{ id: number }>)[0].id;
    const a = await ins('Exercise A');
    await ins('Empty one');
    const bad = await ins('Unreadable');
    // Two reports in the 23:00 hour, one in the 00:00 hour, an unreadable row and a removed drawn feature.
    await pg.execute(sql`INSERT INTO replay_cot (event, uid, cot_type, recorded_at, sha256, cot_xml, kind) VALUES
        (${a}, 'unit-1', 'a-f-G-U-C', '2026-09-12T23:01:00Z', 'a', ${V1_COT('unit-1', '2026-09-12T23:01:00Z', -97)}, 'cot'),
        (${a}, 'unit-1', 'a-f-G-U-C', '2026-09-12T23:40:00Z', 'b', ${V1_COT('unit-1', '2026-09-12T23:40:00Z', -96.99)}, 'cot'),
        (${a}, 'bad-1', 'a-f-G', '2026-09-12T23:41:00Z', 'c', 'not xml', 'cot'),
        (${a}, 'drawn-1', NULL, '2026-09-12T23:50:00Z', 'd', '', 'removed'),
        (${a}, 'unit-2', 'a-f-G-U-C', '2026-09-13T00:10:00Z', 'e', ${V1_COT('unit-2', '2026-09-13T00:10:00Z', -96.5)}, 'cot'),
        (${bad}, 'bad-2', 'a-f-G', '2026-09-12T23:05:00Z', 'f', 'not xml either', 'cot')`);

    assert.deepEqual(await importV1(flight.config!), { imported: 2, failed: 0 });

    const list = await call('admin', '/api/replay/recordings') as { items: Array<Rec & { start: string; end: string; owner: string; error: string | null }> };
    const copies = list.items.filter((r) => r.name.endsWith('(Replay v1)'));
    assert.deepEqual(copies.map((r) => r.name).sort(), ['Exercise A (Replay v1)', 'Unreadable (Replay v1)'], 'the empty one is not copied');
    const rec = copies.find((r) => r.name === 'Exercise A (Replay v1)');
    assert.ok(rec);
    v1Rec = rec.id;
    assert.equal(rec.status, 'ready');
    assert.equal(rec.events, 3);
    assert.equal(rec.owner, 'replay-v1');
    assert.equal(rec.all_channels, true);
    assert.equal(rec.can_change, true, 'a CloudTAK administrator can rename and delete it');
    assert.equal(Date.parse(rec.start), Date.parse('2026-09-12T23:01:00Z'));
    assert.equal(Date.parse(rec.end), Date.parse('2026-09-13T00:10:00Z'));
    const unreadable = copies.find((r) => r.name === 'Unreadable (Replay v1)');
    assert.equal(unreadable?.status, 'failed');
    assert.match(unreadable?.error ?? '', /could be read/);

    const parts = await call('admin', `/api/replay/recordings/${String(v1Rec)}/parts`) as { parts: Array<{ seq: number; kind: string; events: number }> };
    assert.deepEqual(parts.parts.map((p) => [p.kind, p.events]), [['tak', 2], ['tak', 1], ['removals', 1]]);
    const first = await call('admin', `/api/replay/recordings/${String(v1Rec)}/parts/${String(parts.parts[0].seq)}`) as Part;
    assert.equal(first.kind, 'tak');
    assert.equal(first.tak?.[0].properties.callsign, 'Leader 1');
    assert.equal(first.tak?.[0].properties.time, '2026-09-12T23:01:00.000Z');
    assert.equal(Date.parse(String(first.tak?.[0].properties.stale)) - Date.parse(String(first.tak?.[0].properties.time)), 120_000);
    const gone = await call('admin', `/api/replay/recordings/${String(v1Rec)}/parts/${String(parts.parts[2].seq)}`) as Part;
    assert.deepEqual(gone, { kind: 'removals', removals: [{ uid: 'drawn-1', t: '2026-09-12T23:50:00.000Z' }] });

    // Run again (next CloudTAK start): nothing is copied twice.
    assert.deepEqual(await importV1(flight.config!), { imported: 0, failed: 0 });
    const again = await call('admin', '/api/replay/recordings') as { items: Rec[] };
    assert.equal(again.items.filter((r) => r.name.endsWith('(Replay v1)')).length, 2);
});

test('v1 import: only administrators see the copies; a deleted copy stays deleted', async () => {
    // Everyone is in the same channels on the mock and nobody is a TAK administrator there.
    const alpha = await call('alpha', '/api/replay/recordings') as { items: Rec[] };
    assert.equal(alpha.items.some((r) => r.name.endsWith('(Replay v1)')), false);
    await call('alpha', `/api/replay/recordings/${String(v1Rec)}/parts`, 'GET', undefined, 404);
    await call('admin', `/api/replay/recordings/${String(v1Rec)}`, 'DELETE');
    assert.deepEqual(await importV1(flight.config!), { imported: 0, failed: 0 });
    const list = await call('admin', '/api/replay/recordings') as { items: Rec[] };
    assert.equal(list.items.some((r) => r.name === 'Exercise A (Replay v1)'), false);
    // The v1 tables are only read.
    const left = await flight.config!.pg.execute(sql`SELECT count(*)::int AS n FROM replay_cot`) as unknown as Array<{ n: number }>;
    assert.equal(left[0].n, 6);
    await flight.config!.pg.execute(sql`DROP TABLE replay_cot, replay_events`);
});

test('v1 file: converted for any user, nothing stored', async () => {
    const file = {
        format: 'cloudtak-replay-export-v1',
        event: { name: 'From a file', started_at: '2026-09-12T23:00:00Z' },
        cots: [
            { uid: 'unit-9', recorded_at: '2026-09-12T23:05:00Z', cot_xml: V1_COT('unit-9', '2026-09-12T23:05:00Z', -95), source: 'gateway', sha256: 'x' },
            { uid: 'bad-9', recorded_at: '2026-09-12T23:06:00Z', cot_xml: 'nope', source: 'gateway', sha256: 'y' },
        ],
    };
    const conv = await call('alpha', '/api/replay/v1/convert', 'POST', file) as { name: string; tak: unknown[]; skipped: number };
    assert.equal(conv.name, 'From a file');
    assert.equal(conv.tak.length, 1);
    assert.equal(conv.skipped, 1);
    await call('alpha', '/api/replay/v1/convert', 'POST', { ...file, format: 'something-else' }, 400);
    await call('alpha', '/api/replay/v1/convert', 'POST', { ...file, cots: [] }, 400);
});

flight.landing();
