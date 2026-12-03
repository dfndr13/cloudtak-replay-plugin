/**
 * Loads a replay window:
 *  - TAK Server history through CloudTAK's PluginAPI (cot.historyAll), one hour at a time
 *    (TAK Server answers at most 24 h per call, and a busy hour can be large). The TAK
 *    Server returns only what the viewer's own channels allow.
 *  - Drawn-shape history from this plugin's /api/replay/shapes, page by page.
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
    /** Administrators: '' = everyone's unshared shapes, an email = that user's. Others: ignored. */
    user?: string;
    isCancelled: () => boolean;
    onProgress: (done: number, total: number, reports: number) => void;
};

type ShapesPage = { initial: ShapeChange[]; changes: ShapeChange[]; next?: string };

export async function loadWindow(api: PluginAPI, opts: LoadOptions): Promise<LoadResult> {
    const result: LoadResult = { tak: [], shapeInitial: [], shapeChanges: [], truncated: false };
    const parts = windows(opts.start, opts.end, HOUR);

    for (let i = 0; i < parts.length; i++) {
        if (opts.isCancelled()) break;
        opts.onProgress(i, parts.length + 1, result.tak.length);
        const feats = await api.cot.historyAll({
            start: new Date(parts[i].start).toISOString(),
            end: new Date(parts[i].end).toISOString(),
            bbox: opts.bbox,
            filtered: false,
        });
        for (const f of feats) result.tak.push(f as unknown as FeatureLike);
        if (result.tak.length > MAX_REPORTS) {
            result.truncated = true;
            break;
        }
    }

    if (!opts.isCancelled()) {
        opts.onProgress(parts.length, parts.length + 1, result.tak.length);
        try {
            let after: string | undefined;
            do {
                const q = new URLSearchParams({
                    start: new Date(opts.start).toISOString(),
                    end: new Date(opts.end).toISOString(),
                });
                if (opts.bbox) q.set('bbox', opts.bbox.join(','));
                if (opts.user) q.set('user', opts.user);
                if (after) q.set('after', after);
                const page = await std(`/api/replay/shapes?${q.toString()}`) as ShapesPage;
                if (!after) result.shapeInitial = page.initial;
                result.shapeChanges.push(...page.changes);
                after = page.next;
            } while (after && !opts.isCancelled());
        } catch (err) {
            // TAK history still plays; say why unshared shapes are missing.
            result.shapesError = err instanceof Error ? err.message : String(err);
        }
    }

    opts.onProgress(parts.length + 1, parts.length + 1, result.tak.length);
    return result;
}
