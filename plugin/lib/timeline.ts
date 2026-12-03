/**
 * The playback core: turns loaded history into "what was on the map at time T".
 *
 * Pure on purpose (no CloudTAK, Vue or MapLibre imports) so it is tested on its own
 * (plugin/test/timeline.test.ts) and survives CloudTAK changes.
 *
 * Two sources:
 *  - TAK Server history (CloudTAK's PluginAPI cot.historyAll): every stored CoT the
 *    viewer's channels allow, including shared and Data Sync shapes.
 *  - Drawn-shape history (this plugin's /api/replay/shapes): every saved version of
 *    shapes drawn in CloudTAK, including ones never shared.
 * A uid present in both is drawn from TAK Server only.
 */

export type Geometry = { type: string; coordinates?: unknown; geometries?: unknown };

export type FeatureLike = {
    id?: string | number;
    properties?: Record<string, unknown> | null;
    geometry?: Geometry | null;
};

export type ShapeChange = {
    id: string;
    username: string;
    feature_id: string;
    op: string;
    changed_at: string;
    properties: Record<string, unknown> | null;
    geometry: Geometry | null;
};

export type Category = 'aircraft' | 'uas' | 'ground' | 'maritime' | 'shapes' | 'other';
export const CATEGORIES: Category[] = ['aircraft', 'uas', 'ground', 'maritime', 'shapes', 'other'];

/** One version of an item. `feature: null` means the item was deleted at `t`. */
export type Version = {
    t: number;
    stale: number;
    feature: { id: string; properties: Record<string, unknown>; geometry: Geometry } | null;
};

export type Item = {
    uid: string;
    source: 'tak' | 'drawn';
    category: Category;
    callsign: string;
    versions: Version[];   // oldest first
};

export type Timeline = {
    items: Map<string, Item>;
    start: number;
    end: number;
    /** Chat messages in the window (not drawn on the map; counted for the summary). */
    chats: number;
};

/** A track that never says when it goes stale is hidden this long after its last report. */
export const DEFAULT_STALE_MS = 5 * 60 * 1000;

/** CoT types that are not map items. */
function isMessage(type: string): boolean {
    return type.startsWith('b-t-f') || type.startsWith('t-x-') || type.startsWith('b-f-t-');
}

export function categorize(type: string, how: string | undefined, isPoint: boolean): Category {
    // Drawn items (u-d-*: shapes, lines, drawn points) and anything that is not a point.
    if (type.startsWith('u-d-') || !isPoint) return 'shapes';
    if (!type.startsWith('a-')) return 'other';
    const dim = type.split('-')[2];
    if (dim === 'A') return how === 'm-u' ? 'uas' : 'aircraft';
    if (dim === 'G') return 'ground';
    if (dim === 'S' || dim === 'U') return 'maritime';
    return 'other';
}

function str(v: unknown): string | undefined {
    return typeof v === 'string' && v !== '' ? v : undefined;
}

function ms(v: unknown): number | undefined {
    const s = str(v);
    if (!s) return undefined;
    const n = Date.parse(s);
    return Number.isNaN(n) ? undefined : n;
}

/** The uid a TAK delete message (t-x-d-d) removes: its first link's uid. */
export function deletedUid(properties: Record<string, unknown>): string | undefined {
    const links = properties.links;
    if (Array.isArray(links)) {
        for (const link of links as unknown[]) {
            if (link && typeof link === 'object') {
                const uid = str((link as Record<string, unknown>).uid);
                if (uid) return uid;
            }
        }
    }
    return undefined;
}

function getItem(items: Map<string, Item>, uid: string, source: Item['source']): Item {
    let item = items.get(uid);
    if (!item) {
        item = { uid, source, category: 'other', callsign: uid, versions: [] };
        items.set(uid, item);
    }
    return item;
}

export function buildTimeline(opts: {
    start: number;
    end: number;
    tak: FeatureLike[];
    shapeInitial?: ShapeChange[];
    shapeChanges?: ShapeChange[];
    /** Explicit removals (Replay v1 recordings mark deleted drawn features this way). */
    removals?: Array<{ uid: string; t: number }>;
}): Timeline {
    const items = new Map<string, Item>();
    const deletes: Array<{ uid: string; t: number }> = [...(opts.removals ?? [])];
    let chats = 0;

    for (const f of opts.tak) {
        const p = f.properties ?? {};
        const uid = str(f.id) ?? (typeof f.id === 'number' ? String(f.id) : undefined) ?? str(p.id);
        const type = str(p.type) ?? '';
        const t = ms(p.time) ?? ms(p.start);
        if (!uid || t === undefined) continue;

        if (type === 't-x-d-d') {
            const target = deletedUid(p);
            if (target) deletes.push({ uid: target, t });
            continue;
        }
        if (isMessage(type)) {
            if (type.startsWith('b-t-f')) chats++;
            continue;
        }
        if (!f.geometry) continue;

        const item = getItem(items, uid, 'tak');
        const isPoint = f.geometry.type === 'Point';
        item.category = categorize(type, str(p.how), isPoint);
        item.callsign = str(p.callsign) ?? item.callsign;
        item.versions.push({
            t,
            stale: ms(p.stale) ?? t + DEFAULT_STALE_MS,
            feature: { id: uid, properties: p, geometry: f.geometry },
        });
    }

    for (const d of deletes) {
        const item = items.get(d.uid);
        if (item) item.versions.push({ t: d.t, stale: Infinity, feature: null });
    }

    const drawn = (rows: ShapeChange[] | undefined, initial: boolean) => {
        for (const row of rows ?? []) {
            if (items.get(row.feature_id)?.source === 'tak') continue;   // TAK Server has it: draw that copy
            const item = getItem(items, row.feature_id, 'drawn');
            const t = initial ? opts.start : Date.parse(row.changed_at);
            if (Number.isNaN(t)) continue;
            const gone = row.op === 'delete' || row.op === 'purge' || !row.geometry;
            const p = row.properties ?? {};
            if (!gone) {
                item.callsign = str(p.callsign) ?? item.callsign;
                item.category = 'shapes';
            }
            item.versions.push({
                t,
                stale: Infinity,
                feature: gone || !row.geometry ? null : { id: row.feature_id, properties: p, geometry: row.geometry },
            });
        }
    };
    drawn(opts.shapeInitial, true);
    drawn(opts.shapeChanges, false);

    for (const item of items.values()) {
        item.versions.sort((a, b) => a.t - b.t);
        // An item that only ever appears as a delete is not drawable.
        if (!item.versions.some((v) => v.feature)) items.delete(item.uid);
    }

    return { items, start: opts.start, end: opts.end, chats };
}

/** Index of the last version at or before `t`, or -1. */
export function versionAt(versions: Version[], t: number): number {
    let lo = 0;
    let hi = versions.length - 1;
    let found = -1;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (versions[mid].t <= t) {
            found = mid;
            lo = mid + 1;
        } else {
            hi = mid - 1;
        }
    }
    return found;
}

export type FrameFeature = { type: 'Feature'; id: string; category: Category; properties: Record<string, unknown>; geometry: Geometry };

export type Frame = {
    points: FrameFeature[];
    shapes: FrameFeature[];
    trails: FrameFeature[];
};

/**
 * What was on the map at `t`: each item's last version at or before `t`, unless it was
 * deleted or (for tracks) had gone stale. `trailMs` > 0 adds a line through each moving
 * point item's reports in the last `trailMs`.
 */
export function frameAt(tl: Timeline, t: number, opts: { show: Set<Category>; trailMs?: number }): Frame {
    const frame: Frame = { points: [], shapes: [], trails: [] };
    for (const item of tl.items.values()) {
        if (!opts.show.has(item.category)) continue;
        const i = versionAt(item.versions, t);
        if (i < 0) continue;
        const v = item.versions[i];
        if (!v.feature || t > v.stale) continue;

        const out: FrameFeature = { type: 'Feature', id: item.uid, category: item.category, properties: v.feature.properties, geometry: v.feature.geometry };
        if (v.feature.geometry.type === 'Point') {
            frame.points.push(out);
            if (opts.trailMs && opts.trailMs > 0) {
                const coords: unknown[] = [];
                for (let j = i; j >= 0 && item.versions[j].t >= t - opts.trailMs; j--) {
                    const g = item.versions[j].feature?.geometry;
                    if (g?.type === 'Point') coords.unshift(g.coordinates);
                }
                if (coords.length >= 2) {
                    frame.trails.push({ type: 'Feature', id: `${item.uid}.trail`, category: item.category, properties: {}, geometry: { type: 'LineString', coordinates: coords } });
                }
            }
        } else {
            frame.shapes.push(out);
        }
    }
    return frame;
}

/** Split [start, end) into windows of at most `stepMs` (TAK Server answers at most 24 h per call). */
export function windows(start: number, end: number, stepMs: number): Array<{ start: number; end: number }> {
    const out: Array<{ start: number; end: number }> = [];
    for (let s = start; s < end; s += stepMs) out.push({ start: s, end: Math.min(end, s + stepMs) });
    return out;
}

/** Counts per category, for the panel summary. */
export function summary(tl: Timeline): Record<Category, number> {
    const counts: Record<Category, number> = { aircraft: 0, uas: 0, ground: 0, maritime: 0, shapes: 0, other: 0 };
    for (const item of tl.items.values()) counts[item.category]++;
    return counts;
}
