// Run: npx tsx --test test/timeline.test.ts   (no CloudTAK needed)
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTimeline, frameAt, categorize, versionAt, windows, summary, CATEGORIES, type FeatureLike, type ShapeChange } from '../plugin/lib/timeline.ts';

const T = Date.parse('2026-09-12T23:00:00Z');
const iso = (offsetMs: number) => new Date(T + offsetMs).toISOString();
const MIN = 60_000;
const ALL = new Set(CATEGORIES);

function report(uid: string, type: string, at: number, lon: number, extra: Record<string, unknown> = {}): FeatureLike {
    return {
        id: uid,
        properties: { type, how: 'm-g', callsign: uid, time: iso(at), start: iso(at), stale: iso(at + 2 * MIN), ...extra },
        geometry: { type: 'Point', coordinates: [lon, 38.5] },
    };
}

function polygonCot(uid: string, at: number, callsign: string): FeatureLike {
    return {
        id: uid,
        properties: { type: 'u-d-f', how: 'h-e', callsign, time: iso(at), start: iso(at), stale: iso(at + 24 * 60 * MIN) },
        geometry: { type: 'Polygon', coordinates: [[[-97, 38], [-96.9, 38], [-96.9, 38.1], [-97, 38]]] },
    };
}

function change(featureId: string, op: string, at: number, callsign = 'Drawn', id = String(at)): ShapeChange {
    return {
        id, username: 'user-a@example.com', feature_id: featureId, op, changed_at: iso(at),
        properties: op === 'purge' ? null : { callsign, type: 'u-d-f' },
        geometry: op === 'purge' ? null : { type: 'Polygon', coordinates: [[[-97, 38], [-96.9, 38], [-96.9, 38.1], [-97, 38]]] },
    };
}

test('categorize: aircraft, UAS, ground, maritime, shapes', () => {
    assert.equal(categorize('a-f-A-M-H-Q', 'm-g', true), 'aircraft');
    assert.equal(categorize('a-f-A-M-H-Q', 'm-u', true), 'uas');
    assert.equal(categorize('a-f-G-U-C', 'm-g', true), 'ground');
    assert.equal(categorize('a-n-S', undefined, true), 'maritime');
    assert.equal(categorize('b-m-p-s-p-i', undefined, true), 'other');
    assert.equal(categorize('u-d-f', undefined, false), 'shapes');
    assert.equal(categorize('u-d-p', undefined, true), 'shapes');
});

test('a moving unit: shown at its latest report, hidden once stale', () => {
    const tl = buildTimeline({ start: T, end: T + 60 * MIN, tak: [report('u1', 'a-f-G-U-C', 0, -97), report('u1', 'a-f-G-U-C', MIN, -96.99)] });
    assert.equal(frameAt(tl, T - 1, { show: ALL }).points.length, 0, 'not yet reported');
    const f = frameAt(tl, T + 90_000, { show: ALL });
    assert.deepEqual(f.points[0].geometry.coordinates, [-96.99, 38.5]);
    assert.equal(frameAt(tl, T + 4 * MIN, { show: ALL }).points.length, 0, 'stale after 2 min');
});

test('trail: line through recent reports', () => {
    const tl = buildTimeline({ start: T, end: T + 60 * MIN, tak: [0, 1, 2].map((i) => report('u1', 'a-f-G-U-C', i * MIN, -97 + i / 100)) });
    const f = frameAt(tl, T + 2 * MIN, { show: ALL, trailMs: 5 * MIN });
    assert.equal(f.trails.length, 1);
    assert.equal((f.trails[0].geometry.coordinates as unknown[]).length, 3);
    assert.equal(frameAt(tl, T + 2 * MIN, { show: ALL, trailMs: 30_000 }).trails.length, 0, 'only one report in 30 s');
});

test('TAK delete message (t-x-d-d) removes the linked item', () => {
    const del: FeatureLike = { id: 'del-1', properties: { type: 't-x-d-d', time: iso(10 * MIN), links: [{ uid: 'shape-1', relation: 'none' }] }, geometry: { type: 'Point', coordinates: [0, 0] } };
    const tl = buildTimeline({ start: T, end: T + 60 * MIN, tak: [polygonCot('shape-1', 0, 'Search Area 1'), del] });
    assert.equal(frameAt(tl, T + 5 * MIN, { show: ALL }).shapes.length, 1);
    assert.equal(frameAt(tl, T + 11 * MIN, { show: ALL }).shapes.length, 0);
    assert.ok(!tl.items.has('del-1'));
});

test('chat is counted, not drawn', () => {
    const chat: FeatureLike = { id: 'GeoChat.x', properties: { type: 'b-t-f', time: iso(0) }, geometry: { type: 'Point', coordinates: [0, 0] } };
    const tl = buildTimeline({ start: T, end: T + MIN, tak: [chat] });
    assert.equal(tl.chats, 1);
    assert.equal(tl.items.size, 0);
});

test('drawn-shape history: initial state, edit, delete, restore', () => {
    const tl = buildTimeline({
        start: T, end: T + 60 * MIN, tak: [],
        shapeInitial: [change('d1', 'create', -30 * MIN, 'Area')],
        shapeChanges: [change('d1', 'update', 5 * MIN, 'Area 2'), change('d1', 'delete', 10 * MIN), change('d1', 'restore', 20 * MIN, 'Area 2')],
    });
    const at = (m: number) => frameAt(tl, T + m * MIN, { show: ALL }).shapes;
    assert.equal(at(1)[0].properties.callsign, 'Area', 'existed at the start');
    assert.equal(at(6)[0].properties.callsign, 'Area 2');
    assert.equal(at(12).length, 0, 'deleted');
    assert.equal(at(21).length, 1, 'restored');
});

test('a uid in both sources is drawn from TAK Server only', () => {
    const tl = buildTimeline({ start: T, end: T + 60 * MIN, tak: [polygonCot('both', 0, 'From TAK')], shapeChanges: [change('both', 'update', MIN, 'From drawn')] });
    assert.equal(tl.items.get('both')?.source, 'tak');
    assert.equal(frameAt(tl, T + 2 * MIN, { show: ALL }).shapes[0].properties.callsign, 'From TAK');
});

test('category filter hides what is unticked', () => {
    const tl = buildTimeline({ start: T, end: T + MIN, tak: [report('air', 'a-f-A-M-H-Q', 0, -97), report('car', 'a-f-G-U-C', 0, -96)] });
    const f = frameAt(tl, T + 1, { show: new Set(['ground'] as const) });
    assert.deepEqual(f.points.map((p) => p.id), ['car']);
    assert.deepEqual(summary(tl), { aircraft: 1, uas: 0, ground: 1, maritime: 0, shapes: 0, other: 0 });
});

test('versionAt and windows', () => {
    const v = [0, 10, 20].map((t) => ({ t, stale: Infinity, feature: null }));
    assert.equal(versionAt(v, -1), -1);
    assert.equal(versionAt(v, 10), 1);
    assert.equal(versionAt(v, 25), 2);
    assert.deepEqual(windows(0, 25, 10), [{ start: 0, end: 10 }, { start: 10, end: 20 }, { start: 20, end: 25 }]);
});
