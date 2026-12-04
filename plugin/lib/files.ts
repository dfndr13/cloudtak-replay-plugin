/**
 * Opening and saving Replay files in the browser. v2 files are read here; v1 export
 * files are converted by Replay's server route (/api/replay/v1/convert, nothing stored)
 * because the CoT parser is server-side code. Administrators can also open v1
 * recordings still stored on the server (/api/replay/v1/events). Opening a file only
 * draws it in this browser.
 */
import { std } from '../../../src/std.ts';
import { V1_FORMAT, V2_FORMAT, readV2, fromConverted, type Converted, type ReplayInputs } from './format.ts';

export { fileBase, toV2File, type ReplayInputs } from './format.ts';

/** Read a Replay file (v2, or a v1 export). */
export async function readFile(text: string, fallbackName: string): Promise<{ inputs: ReplayInputs; skipped: number }> {
    let data: unknown;
    try {
        data = JSON.parse(text);
    } catch {
        throw new Error('This is not a Replay file (not JSON)');
    }
    if (!data || typeof data !== 'object') throw new Error('This is not a Replay file');
    const d = data as Record<string, unknown>;

    if (d.format === V2_FORMAT) return { inputs: readV2(d, fallbackName), skipped: 0 };
    if (d.format === V1_FORMAT) {
        const converted = await std('/api/replay/v1/convert', { method: 'POST', body: d }) as Converted;
        return fromConverted(converted);
    }
    throw new Error('Unknown Replay file format');
}

/** Administrators: v1 recordings still stored on this server. */
export type V1Event = { id: number; name: string; started_at: string; ended_at: string | null; rows: number };

export async function listV1(): Promise<V1Event[]> {
    const body = await std('/api/replay/v1/events') as { items: V1Event[] };
    return body.items;
}

export async function openV1(id: number): Promise<{ inputs: ReplayInputs; skipped: number }> {
    return fromConverted(await std(`/api/replay/v1/events/${String(id)}`) as Converted);
}

/** Save text or bytes as a file in the browser. */
export function download(filename: string, content: string | Uint8Array, type: string): void {
    const url = URL.createObjectURL(new Blob([content as BlobPart], { type }));
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
