/**
 * Replay file formats (pure: no CloudTAK imports, tested in plugin/test/format.test.ts).
 *  - v2 ('cloudtak-replay-v2'): what a v2 load returned (TAK history + drawn-shape
 *    history) plus its window.
 *  - v1 ('cloudtak-replay-export-v1'): Replay v1's export; converted by the server
 *    route (see files.ts), which returns `Converted`.
 */
import type { FeatureLike, ShapeChange } from './timeline.ts';

export const V2_FORMAT = 'cloudtak-replay-v2';
export const V1_FORMAT = 'cloudtak-replay-export-v1';

/** Everything needed to rebuild a timeline. */
export type ReplayInputs = {
    name: string;
    start: number;
    end: number;
    tak: FeatureLike[];
    shapeInitial: ShapeChange[];
    shapeChanges: ShapeChange[];
    removals: Array<{ uid: string; t: number }>;
};

export type V2File = {
    format: typeof V2_FORMAT;
    name: string;
    start: string;
    end: string;
    exported_at: string;
    tak: FeatureLike[];
    shape_initial: ShapeChange[];
    shape_changes: ShapeChange[];
    removals?: Array<{ uid: string; t: string }>;
};

/** What the server's v1 conversion returns. */
export type Converted = {
    name: string;
    start: string;
    end: string;
    tak: FeatureLike[];
    removals: Array<{ uid: string; t: string }>;
    skipped: number;
};

export function toV2File(inputs: ReplayInputs): V2File {
    return {
        format: V2_FORMAT,
        name: inputs.name,
        start: new Date(inputs.start).toISOString(),
        end: new Date(inputs.end).toISOString(),
        exported_at: new Date().toISOString(),
        tak: inputs.tak,
        shape_initial: inputs.shapeInitial,
        shape_changes: inputs.shapeChanges,
        removals: inputs.removals.map((r) => ({ uid: r.uid, t: new Date(r.t).toISOString() })),
    };
}

function time(v: unknown, what: string): number {
    const t = typeof v === 'string' ? Date.parse(v) : NaN;
    if (Number.isNaN(t)) throw new Error(`This file has no valid ${what}`);
    return t;
}

export function fromConverted(c: Converted): { inputs: ReplayInputs; skipped: number } {
    return {
        inputs: {
            name: c.name,
            start: time(c.start, 'start time'),
            end: time(c.end, 'end time'),
            tak: c.tak,
            shapeInitial: [],
            shapeChanges: [],
            removals: c.removals.map((r) => ({ uid: r.uid, t: time(r.t, 'removal time') })),
        },
        skipped: c.skipped,
    };
}

/** Parse a v2 file (pure; tested in plugin/test/files.test.ts). */
export function readV2(d: Record<string, unknown>, fallbackName: string): ReplayInputs {
    const f = d as unknown as V2File;
    return {
        name: typeof f.name === 'string' ? f.name : fallbackName,
        start: time(f.start, 'start time'),
        end: time(f.end, 'end time'),
        tak: Array.isArray(f.tak) ? f.tak : [],
        shapeInitial: Array.isArray(f.shape_initial) ? f.shape_initial : [],
        shapeChanges: Array.isArray(f.shape_changes) ? f.shape_changes : [],
        removals: (Array.isArray(f.removals) ? f.removals : []).map((r) => ({ uid: r.uid, t: time(r.t, 'removal time') })),
    };
}

/** A safe file name from a replay name. */
export function fileBase(name: string): string {
    // Keep the recording's own name ("1234 Elm Street Fire"); only characters file systems refuse become "_".
    const safe = name.replace(/[^A-Za-z0-9 ._,()#&'+-]+/g, '_').replace(/ {2,}/g, ' ').replace(/^[\s._]+|[\s._]+$/g, '');
    return safe.slice(0, 100) || 'Replay';
}
