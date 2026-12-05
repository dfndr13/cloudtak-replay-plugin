/**
 * Opening and saving Replay files in the browser. Opening a file only draws it in
 * this browser.
 */
import { V2_FORMAT, readV2, type ReplayInputs } from './format.ts';
import { isNative, saveOnDevice } from './host.ts';

export { fileBase, toV2File, type ReplayInputs } from './format.ts';

/** Read a Replay file. */
export async function readFile(text: string, fallbackName: string): Promise<ReplayInputs> {
    let data: unknown;
    try {
        data = JSON.parse(text);
    } catch {
        throw new Error('This is not a Replay file (not JSON)');
    }
    if (!data || typeof data !== 'object') throw new Error('This is not a Replay file');
    const d = data as Record<string, unknown>;

    if (d.format === V2_FORMAT) return readV2(d, fallbackName);
    throw new Error('Unknown Replay file format');
}

/**
 * Save text or bytes as a file: a browser download, or in the iOS/Android app a file in
 * the device's Documents folder (returns where it went, so the panel can say so).
 */
export async function download(filename: string, content: string | Uint8Array, type: string): Promise<string | undefined> {
    if (isNative()) return await saveOnDevice(filename, content);
    const url = URL.createObjectURL(new Blob([content as BlobPart], { type }));
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    return undefined;
}
