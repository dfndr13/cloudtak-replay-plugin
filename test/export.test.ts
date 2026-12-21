// Run: npx tsx --test test/export.test.ts   (no CloudTAK needed)
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTimeline, type FeatureLike, type ShapeChange } from '../plugin/lib/timeline.ts';
import { buildCsv, buildKml, buildKmz, crc32, CSV_COLUMNS } from '../plugin/lib/export.ts';
import { toV2File, readV2, fromConverted, fileBase, V2_FORMAT } from '../plugin/lib/format.ts';

const T = Date.parse('2026-09-12T23:00:00Z');
const MIN = 60_000;
const iso = (ms: number) => new Date(T + ms).toISOString();

function unit(at: number, lon: number): FeatureLike {
    return {
        id: 'unit-1',
        properties: { type: 'a-f-G-U-C', callsign: 'Leader 1', time: iso(at), start: iso(at), stale: iso(at + 5 * MIN), speed: 10, course: 90 },
        geometry: { type: 'Point', coordinates: [lon, 38.5, 400] },
    };
}

const drawn: ShapeChange[] = [
    { id: '1', username: 'user-a@example.com', feature_id: 'area-1', op: 'create', changed_at: iso(MIN), properties: { callsign: 'Search Area, "North"', type: 'u-d-f' }, geometry: { type: 'Polygon', coordinates: [[[-97, 38], [-96.9, 38], [-96.9, 38.1], [-97, 38]]] } },
    { id: '2', username: 'user-a@example.com', feature_id: 'area-1', op: 'delete', changed_at: iso(10 * MIN), properties: { callsign: 'Search Area, "North"' }, geometry: { type: 'Polygon', coordinates: [[[-97, 38], [-96.9, 38], [-96.9, 38.1], [-97, 38]]] } },
];

const tl = buildTimeline({ start: T, end: T + 30 * MIN, tak: [unit(0, -97), unit(MIN, -96.99), unit(2 * MIN, -96.98)], shapeChanges: drawn });

test('CSV: header, one row per version, removals, quoting, units', () => {
    const lines = buildCsv(tl, 'America/Chicago').trim().split('\n');
    assert.equal(lines[0], CSV_COLUMNS.join(','));
    assert.equal(lines.length, 1 + 3 + 2);
    const first = lines[1].split(',');
    assert.equal(first[0], '2026-09-12T23:00:00.000Z');
    assert.equal(first[1], '2026-09-12 18:00:00');           // Chicago, CDT
    assert.equal(first[3], 'Leader 1');
    assert.equal(first[9], '400');                            // altitude m
    assert.equal(first[11], '22.4');                          // 10 m/s in mph
    assert.ok(lines.some((l) => l.includes('"Search Area, ""North"""') && l.endsWith(',drawn,update')));
    assert.ok(lines[lines.length - 1].endsWith(',drawn,removed'));
});

test('KML: a moving unit is a gx:Track; a drawn shape has a TimeSpan ending at its delete', () => {
    const kml = buildKml(tl, 'Replay test & check');
    assert.ok(kml.startsWith('<?xml'));
    assert.ok(kml.includes('<name>Replay test &amp; check</name>'));
    assert.equal((kml.match(/<gx:Track>/g) ?? []).length, 1);
    assert.equal((kml.match(/<when>/g) ?? []).length, 3);
    assert.ok(kml.includes('<Folder><name>Shapes and Features</name>'));
    assert.ok(kml.includes(`<TimeSpan><begin>${iso(MIN)}</begin><end>${iso(10 * MIN)}</end></TimeSpan>`));
    assert.ok(kml.includes('<Polygon>'));
});

test('KML: blank positions are skipped; a drone is one track at its height above takeoff', () => {
    function drone(at: number, lon: number | null): FeatureLike {
        return {
            id: 'uas-1',
            properties: { type: 'a-f-A-M-H-Q', callsign: 'Drone 1', time: iso(at), start: iso(at), stale: iso(at + MIN) },
            geometry: { type: 'Point', coordinates: [lon, lon === null ? null : 38.5, 382 + at / MIN * 10] as unknown as number[] },
        };
    }
    const d = buildTimeline({ start: T, end: T + 10 * MIN, tak: [drone(0, null), drone(MIN, -97), drone(2 * MIN, Number.NaN), drone(3 * MIN, -96.99)] });
    const kml = buildKml(d, 'Drone test');
    assert.ok(!/null|NaN/.test(kml), 'no blank coordinates in the file');
    assert.equal((kml.match(/<gx:Track>/g) ?? []).length, 1);
    assert.equal((kml.match(/<gx:coord>/g) ?? []).length, 2);
    // Height above its lowest point (392 m -> 0, 412 m -> 20), line down to the ground.
    assert.ok(kml.includes('<extrude>1</extrude><altitudeMode>relativeToGround</altitudeMode>'));
    assert.deepEqual(kml.match(/<gx:coord>[^<]*<\/gx:coord>/g), ['<gx:coord>-97 38.5 0</gx:coord>', '<gx:coord>-96.99 38.5 20</gx:coord>']);
    assert.ok(!kml.includes('<Point>'), 'not one placemark per report');
});

test('KML: a plane keeps its reported height; a ground unit stays on the ground', () => {
    function plane(at: number, lon: number): FeatureLike {
        return {
            id: 'plane-1',
            properties: { type: 'a-n-A-C-F', callsign: 'N123', time: iso(at), start: iso(at), stale: iso(at + MIN) },
            geometry: { type: 'Point', coordinates: [lon, 38.5, 3000] },
        };
    }
    const p = buildKml(buildTimeline({ start: T, end: T + 10 * MIN, tak: [plane(0, -97), plane(MIN, -96.9)] }), 'Plane test');
    assert.ok(p.includes('<gx:Track><altitudeMode>absolute</altitudeMode>'), 'no line to the ground for planes');
    assert.ok(p.includes('<gx:coord>-97 38.5 3000</gx:coord>'));
    assert.ok(buildKml(tl, 'x').includes('<gx:Track><altitudeMode>clampToGround</altitudeMode>'));
});

test('Replay file: written and read back unchanged', () => {
    const inputs = { name: 'Test', start: T, end: T + 30 * MIN, tak: [unit(0, -97)], shapeInitial: [], shapeChanges: drawn, removals: [{ uid: 'x', t: T + MIN }] };
    const file = JSON.parse(JSON.stringify(toV2File(inputs))) as Record<string, unknown>;
    assert.equal(file.format, V2_FORMAT);
    const back = readV2(file, 'fallback');
    assert.equal(back.name, 'Test');
    assert.equal(back.start, T);
    assert.deepEqual(back.removals, [{ uid: 'x', t: T + MIN }]);
    assert.equal(back.shapeChanges.length, 2);
    assert.throws(() => readV2({ format: V2_FORMAT, start: 'bad' }, 'x'), /start time/);
});

test('v1 conversion result becomes timeline inputs', () => {
    const r = fromConverted({ name: 'Old', start: iso(0), end: iso(MIN), tak: [unit(0, -97)], removals: [{ uid: 'a', t: iso(30_000) }], skipped: 2 });
    assert.equal(r.skipped, 2);
    assert.equal(r.inputs.removals[0].t, T + 30_000);
});

test('file names are safe', () => {
    assert.equal(fileBase('1234 Elm Street Fire'), '1234 Elm Street Fire');
    assert.equal(fileBase('2026-09-12 23:00 UTC'), '2026-09-12 23_00 UTC');
    assert.equal(fileBase('a/b\\c: "d"'), 'a_b_c_ _d');
    assert.equal(fileBase('***'), 'Replay');
});

test('KMZ: a valid ZIP with doc.kml', () => {
    assert.equal(crc32(new TextEncoder().encode('123456789')), 0xCBF43926);
    const kml = '<?xml version="1.0"?><kml><Document><name>1234 Elm Street Fire</name></Document></kml>';
    const z = buildKmz(kml);
    const v = new DataView(z.buffer);
    assert.equal(v.getUint32(0, true), 0x04034B50);
    assert.equal(new TextDecoder().decode(z.slice(30, 37)), 'doc.kml');
    assert.equal(new TextDecoder().decode(z.slice(37, 37 + kml.length)), kml);
    assert.equal(v.getUint32(z.length - 22, true), 0x06054B50);
});
