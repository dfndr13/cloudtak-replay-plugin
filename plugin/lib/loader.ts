/**
 * Loads a replay window:
 *  - TAK Server history through CloudTAK's PluginAPI (cot.historyAll), one hour at a time
 *    (TAK Server answers at most 24 h per call, and a busy hour can be large). The TAK
 *    Server returns only what the viewer's own channels allow.
 *  - Drawn-shape history from this plugin's /api/replay/shapes, page by page (loaded
 *    first: it is small, and the map then has the Features from the start).
 * After each hour `onChunk` hands over everything loaded so far, so playback can start
 * while the rest loads. For one Data Sync, `uids` keeps only that Data Sync's reports.
 * `std` is CloudTAK's request helper (adds the user's session); it is the one CloudTAK
 * file Replay imports, as other marketplace plugins do.
 */
import type { PluginAPI } from '@tak-ps/cloudtak';
import { std } from '../../../src/std.ts';
import { windows, type FeatureLike, type ShapeChange } from './timeline.ts';

export const HOUR = 60 * 60 * 1000;
/** Stop loading past this many TAK reports and say so: the browser has to hold them all. */
export const MAX_REPORTS = 400_000;

export type Bbox = [number, number, number, number];

export type LoadResult = {
    tak: FeatureLike[];
    shapeInitial: ShapeChange[];
    shapeChanges: ShapeChange[];
    truncated: boolean;
    shapesError?: string;
};

export type LoadOptions = {
    start: number;
    end: number;
    bbox?: Bbox;
    /** Keep only reports with these uids (one Data Sync). */
    uids?: Set<string>;
    isCancelled: () => boolean;
    onProgress: (done: number, total: number, reports: number) => void;
    /** Called after each hour with everything loaded so far and how far it reaches. */
    onChunk?: (sofar: LoadResult, loadedUntil: number) => void;
};

/** A report's uid as the player reads it (feature id, else properties.id). */
function uidOf(f: FeatureLike): string | undefined {
    const g = f as unknown as { id?: unknown; properties?: { id?: unknown } | null };
    if (typeof g.id === 'string' && g.id) return g.id;
    if (typeof g.id === 'number') return String(g.id);
    const p = g.properties?.id;
    return typeof p === 'string' && p ? p : undefined;
}

type ShapesPage = { initial: ShapeChange[]; changes: ShapeChange[]; next?: string };

export async function loadWindow(api: PluginAPI, opts: LoadOptions): Promise<LoadResult> {
    const result: LoadResult = { tak: [], shapeInitial: [], shapeChanges: [], truncated: false };
    const parts = windows(opts.start, opts.end, HOUR);
    const total = parts.length + 1;

    opts.onProgress(0, total, 0);
    try {
        let after: string | undefined;
        do {
            const q = new URLSearchParams({
                start: new Date(opts.start).toISOString(),
                end: new Date(opts.end).toISOString(),
            });
            if (opts.bbox) q.set('bbox', opts.bbox.join(','));
            if (after) q.set('after', after);
            const page = await std(`/api/replay/shapes?${q.toString()}`) as ShapesPage;
            if (!after) result.shapeInitial = page.initial;
            result.shapeChanges.push(...page.changes);
            after = page.next;
        } while (after && !opts.isCancelled());
    } catch (err) {
        // TAK history still plays; say why Features are missing.
        result.shapesError = err instanceof Error ? err.message : String(err);
    }

    for (let i = 0; i < parts.length; i++) {
        if (opts.isCancelled()) break;
        opts.onProgress(i + 1, total, result.tak.length);
        const feats = await api.cot.historyAll({
            start: new Date(parts[i].start).toISOString(),
            end: new Date(parts[i].end).toISOString(),
            bbox: opts.bbox,
            filtered: false,
        });
        for (const f of feats) {
            const feat = f as unknown as FeatureLike;
            if (opts.uids) {
                const uid = uidOf(feat);
                if (uid === undefined || !opts.uids.has(uid)) continue;
            }
            result.tak.push(feat);
        }
        if (result.tak.length > MAX_REPORTS) {
            result.truncated = true;
            opts.onChunk?.(result, parts[i].end);
            break;
        }
        opts.onChunk?.(result, parts[i].end);
    }

    opts.onProgress(total, total, result.tak.length);
    return result;
}
