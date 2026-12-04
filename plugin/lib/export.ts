/**
 * Downloads of what is loaded, built in the browser (no CloudTAK imports):
 *  - CSV: one row per update or removal, UTC and local time, both unit systems.
 *  - KML: moving units become gx:Track (Google Earth's time slider plays them),
 *    everything else one placemark per version with a TimeSpan.
 * Ported from Replay v1 (core-integration/api/stateless/lib/replay-export.ts). Differences:
 * local time is the viewer's own time zone (v1 looked it up from each position). KML is
 * zipped into a .kmz like v1, with the small ZIP writer below (no library needed).
 */
import type { Timeline, Item, Version, Geometry } from './timeline.ts';

const UNKNOWN = 9999999;

function known(n: unknown): number | null {
    return typeof n === 'number' && Number.isFinite(n) && Math.abs(n) < UNKNOWN ? n : null;
}

function round(n: number | null, places: number): string {
    return n === null ? '' : String(Math.round(n * 10 ** places) / 10 ** places);
}

type Sample = {
    uid: string;
    time: number;
    removed: boolean;
    drawn: boolean;
    type: string;
    callsign: string;
    category: string;
    geometry: Geometry | null;
    lon: number | null;
    lat: number | null;
    hae: number | null;
    speed: number | null;   // m/s
    course: number | null;  // degrees
    stale: number;
};

function sample(item: Item, v: Version, prev: Sample | undefined): Sample {
    if (!v.feature) {
        return {
            uid: item.uid, time: v.t, removed: true, drawn: prev?.drawn ?? item.source === 'drawn',
            type: prev?.type ?? '', callsign: prev?.callsign ?? item.callsign, category: item.category,
            geometry: null, lon: null, lat: null, hae: null, speed: null, course: null, stale: v.stale,
        };
    }
    const p = v.feature.properties;
    const g = v.feature.geometry;
    const pt = g.type === 'Point' && Array.isArray(g.coordinates) ? g.coordinates as number[] : null;
    const type = typeof p.type === 'string' ? p.type : '';
    return {
        uid: item.uid,
        time: v.t,
        removed: false,
        drawn: item.source === 'drawn' || type.startsWith('u-d-'),
        type,
        callsign: typeof p.callsign === 'string' ? p.callsign : item.callsign,
        category: item.category,
        geometry: g,
        lon: pt ? known(pt[0]) : null,
        lat: pt ? known(pt[1]) : null,
        hae: pt ? known(pt[2]) : null,
        speed: known(p.speed),
        course: known(p.course),
        stale: v.stale,
    };
}

/** Every version of every item in the window, oldest first. */
export function samples(tl: Timeline): Sample[] {
    const out: Sample[] = [];
    for (const item of tl.items.values()) {
        let prev: Sample | undefined;
        for (const v of item.versions) {
            if (v.t < tl.start - 1 || v.t > tl.end) continue;
            prev = sample(item, v, prev);
            out.push(prev);
        }
    }
    return out.sort((a, b) => a.time - b.time);
}

// --- CSV -------------------------------------------------------------------

export const CSV_COLUMNS = [
    'time_utc', 'time_local', 'time_zone', 'callsign', 'uid', 'type', 'category',
    'lat', 'lon', 'altitude_m', 'altitude_ft', 'speed_mph', 'speed_kts', 'course_deg',
    'source', 'event',
];

/** RFC 4180 field: quoted only when it holds a comma, quote or line break. */
function csvField(value: string): string {
    return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

export function buildCsv(tl: Timeline, timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone): string {
    // sv-SE formats as YYYY-MM-DD HH:mm:ss
    const local = new Intl.DateTimeFormat('sv-SE', {
        timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    });
    const rows = samples(tl).map((s) => [
        new Date(s.time).toISOString(),
        local.format(new Date(s.time)),
        timeZone,
        s.callsign,
        s.uid,
        s.type,
        s.drawn ? 'drawn' : s.category,
        round(s.lat, 6),
        round(s.lon, 6),
        round(s.hae, 1),
        round(s.hae === null ? null : s.hae * 3.28084, 1),
        round(s.speed === null ? null : s.speed * 2.236936, 1),
        round(s.speed === null ? null : s.speed * 1.943844, 1),
        round(s.course, 0),
        s.drawn ? 'drawn' : 'live',
        s.removed ? 'removed' : 'update',
    ]);
    return [CSV_COLUMNS, ...rows].map((r) => r.map(csvField).join(',')).join('\n') + '\n';
}

// --- KML -------------------------------------------------------------------

function esc(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// KML colours are aabbggrr
const STYLES: Record<string, string> = {
    friendly: 'ffff8000', hostile: 'ff0000ff', neutral: 'ff00c000',
    unknown: 'ff00ffff', drawn: 'ff0080ff', other: 'ffffffff',
};

function styleFor(s: Sample): string {
    if (s.drawn) return 'drawn';
    if (!s.type.startsWith('a-')) return 'other';
    switch (s.type.split('-')[1]) {
        case 'f': case 'a': return 'friendly';
        case 'h': case 's': case 'j': case 'k': return 'hostile';
        case 'n': return 'neutral';
        case 'u': case 'p': return 'unknown';
        default: return 'other';
    }
}

function styleXml(id: string, color: string): string {
    return `<Style id="${id}">`
        + `<IconStyle><color>${color}</color><scale>0.9</scale><Icon><href>http://maps.google.com/mapfiles/kml/shapes/placemark_circle.png</href></Icon></IconStyle>`
        + `<LineStyle><color>${color}</color><width>2</width></LineStyle>`
        + `<PolyStyle><color>${'66' + color.slice(2)}</color></PolyStyle>`
        + '</Style>';
}

function coord(c: unknown): string {
    const a = c as number[];
    const z = a.length > 2 ? known(a[2]) : null;
    return `${String(a[0])},${String(a[1])}${z === null ? '' : ',' + String(z)}`;
}

/** True when every position in a geometry has a real longitude and latitude. */
function validCoords(c: unknown): boolean {
    if (!Array.isArray(c)) return false;
    if (typeof c[0] === 'number' || c[0] === null) return known(c[0]) !== null && known(c[1]) !== null;
    return c.length > 0 && c.every(validCoords);
}

function geometryXml(g: Geometry | null): string {
    // A report without a real position (blank or NaN) is left out: Google Earth refuses
    // a file with "null" coordinates and then shows nothing at all.
    if (!g || !Array.isArray(g.coordinates) || !validCoords(g.coordinates)) return '';
    if (g.type === 'Point') return `<Point><coordinates>${coord(g.coordinates)}</coordinates></Point>`;
    if (g.type === 'LineString') {
        return `<LineString><tessellate>1</tessellate><coordinates>${(g.coordinates as unknown[]).map(coord).join(' ')}</coordinates></LineString>`;
    }
    if (g.type === 'Polygon') {
        const [outer, ...inner] = g.coordinates as unknown[][];
        if (!outer) return '';
        return '<Polygon><tessellate>1</tessellate>'
            + `<outerBoundaryIs><LinearRing><coordinates>${outer.map(coord).join(' ')}</coordinates></LinearRing></outerBoundaryIs>`
            + inner.map((ring) => `<innerBoundaryIs><LinearRing><coordinates>${ring.map(coord).join(' ')}</coordinates></LinearRing></innerBoundaryIs>`).join('')
            + '</Polygon>';
    }
    return '';
}

function describe(s: Sample): string {
    const lines = [`Type: ${s.type}`, `UID: ${s.uid}`];
    if (s.hae !== null) lines.push(`Altitude (HAE): ${round(s.hae * 3.28084, 0)} ft / ${round(s.hae, 0)} m`);
    if (s.speed !== null) lines.push(`Speed: ${round(s.speed * 2.236936, 1)} mph / ${round(s.speed * 1.943844, 1)} kts`);
    if (s.course !== null) lines.push(`Course: ${round(s.course, 0)}°`);
    return `<description>${esc(lines.join('\n'))}</description>`;
}

function span(begin: number, end: number): string {
    return `<TimeSpan><begin>${new Date(begin).toISOString()}</begin><end>${new Date(Math.max(begin, end)).toISOString()}</end></TimeSpan>`;
}

const FOLDERS: Array<[string, string]> = [
    ['aircraft', 'Aircraft'], ['uas', 'UAS'], ['ground', 'Ground'],
    ['maritime', 'Maritime'], ['other', 'Other'], ['drawn', 'Shapes and Features'],
];

export function buildKml(tl: Timeline, name: string): string {
    const byUid = new Map<string, Sample[]>();
    for (const s of samples(tl)) {
        const list = byUid.get(s.uid);
        if (list) list.push(s);
        else byUid.set(s.uid, [s]);
    }

    const folders = new Map<string, string[]>(FOLDERS.map(([key]) => [key, []]));

    for (const list of byUid.values()) {
        // Reports without a real position are skipped (some devices send a few).
        const versions = list.filter((s) => !s.removed && s.geometry && validCoords(s.geometry.coordinates));
        if (!versions.length) continue;
        const latest = versions[versions.length - 1];
        const folder = latest.drawn || latest.category === 'shapes' ? 'drawn' : latest.category;
        const style = styleFor(latest);
        const removed = list.find((s) => s.removed && s.time >= latest.time);
        const end = Math.min(removed ? removed.time : latest.stale, tl.end);
        const tracked = !latest.drawn && latest.type.startsWith('a-') && versions.every((s) => s.geometry?.type === 'Point' && s.lat !== null);

        if (tracked && versions.length > 1) {
            // Planes fly at their reported height (fine at hundreds of feet and up).
            // Drones fly close to the ground, where reported (ellipsoid) height and Google
            // Earth's sea-level terrain differ by ~30 m and would bury them, so a drone is
            // drawn at its height above its lowest point in the window (its takeoff when
            // the window covers it), with a line down to the ground. Ground units: on the ground.
            const drone = latest.category === 'uas' || /^a-[^-]+-A(-[^-]+)*-Q(-|$)/.test(latest.type);
            const air = latest.category === 'aircraft' || latest.category === 'uas';
            const heights = versions.map((s) => s.hae).filter((h): h is number => h !== null);
            const base = drone && heights.length ? Math.min(...heights) : 0;
            const altitudeMode = !air ? 'clampToGround' : drone ? 'relativeToGround' : 'absolute';
            const z = (s: Sample): number => (s.hae === null ? 0 : Math.max(0, s.hae - base));
            folders.get(folder)?.push(
                `<Placemark><name>${esc(latest.callsign)}</name>${describe(latest)}<styleUrl>#${style}</styleUrl>`
                + `<gx:Track>${drone ? '<extrude>1</extrude>' : ''}<altitudeMode>${altitudeMode}</altitudeMode>`
                + versions.map((s) => `<when>${new Date(s.time).toISOString()}</when>`).join('')
                + versions.map((s) => `<gx:coord>${String(s.lon)} ${String(s.lat)} ${String(z(s))}</gx:coord>`).join('')
                + '</gx:Track></Placemark>',
            );
            continue;
        }

        versions.forEach((s, i) => {
            const until = i + 1 < versions.length ? versions[i + 1].time : end;
            const geometry = geometryXml(s.geometry);
            if (!geometry) return;
            folders.get(folder)?.push(
                `<Placemark><name>${esc(s.callsign)}</name>${describe(s)}<styleUrl>#${style}</styleUrl>`
                + span(s.time, until) + geometry + '</Placemark>',
            );
        });
    }

    return '<?xml version="1.0" encoding="UTF-8"?>\n'
        + '<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2"><Document>'
        + `<name>${esc(name)}</name>`
        + `<description>${esc(`Replay ${new Date(tl.start).toISOString()} to ${new Date(tl.end).toISOString()}`)}</description>`
        + Object.entries(STYLES).map(([id, color]) => styleXml(id, color)).join('')
        + FOLDERS
            .filter(([key]) => folders.get(key)?.length)
            .map(([key, label]) => `<Folder><name>${label}</name>${(folders.get(key) ?? []).join('')}</Folder>`)
            .join('')
        + '</Document></kml>\n';
}

const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
        table[n] = c >>> 0;
    }
    return table;
})();

export function crc32(bytes: Uint8Array): number {
    let c = 0xFFFFFFFF;
    for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
}

/**
 * A .kmz: a ZIP holding doc.kml, stored without compression (Google Earth, ArcGIS
 * and ATAK all read stored ZIP entries).
 */
export function buildKmz(kml: string): Uint8Array {
    const name = new TextEncoder().encode('doc.kml');
    const data = new TextEncoder().encode(kml);
    const crc = crc32(data);
    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034B50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // UTF-8 names
    lv.setUint16(8, 0, true); // stored
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, name.length, true);
    local.set(name, 30);

    const central = new Uint8Array(46 + name.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014B50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, 0, true); // local header offset
    central.set(name, 46);

    const end = new Uint8Array(22);
    const ev = new DataView(end.buffer);
    ev.setUint32(0, 0x06054B50, true);
    ev.setUint16(8, 1, true);
    ev.setUint16(10, 1, true);
    ev.setUint32(12, central.length, true);
    ev.setUint32(16, local.length + data.length, true);

    const out = new Uint8Array(local.length + data.length + central.length + end.length);
    out.set(local, 0);
    out.set(data, local.length);
    out.set(central, local.length + data.length);
    out.set(end, local.length + data.length + central.length);
    return out;
}
