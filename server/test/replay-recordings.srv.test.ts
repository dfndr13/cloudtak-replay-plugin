// Replay v2 recordings: server tests. Run inside a CloudTAK checkout like
// replay-shapes.srv.test.ts. The TAK Server is CloudTAK's mock: its history answer is
// stubbed here, and the recorder is run directly instead of waiting for its timer.
import test from 'node:test';
import assert from 'node:assert';
import { sql } from 'drizzle-orm';
import Flight from './flight.js';
import {
    parseRecording, nextStep, canView, canChange, missionUids, featureUid, runRecorder,
    CHUNK_MS, SETTLE_MS,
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

flight.landing();
