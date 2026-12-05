/**
 * Everything Replay needs from CloudTAK itself, without importing CloudTAK's own files.
 *
 * Replay runs two ways:
 *  - built into the CloudTAK web app (copied to app/plugins/replay/), and
 *  - as an uploaded plugin bundle in the CloudTAK iOS/Android apps (CloudTAK 14.2+),
 *    where the page is the app, not the CloudTAK server, and CloudTAK's own source
 *    files (src/std.ts, stores, components) cannot be imported.
 * Both ways read the server address and login token from the same place CloudTAK
 * does (Capacitor Preferences, which falls back to localStorage in a browser).
 */
import type { PluginAPI } from '@tak-ps/cloudtak';

type Preferences = { get(opts: { key: string }): Promise<{ value: string | null }> };
type Filesystem = {
    writeFile(opts: { path: string; data: string; directory: string; encoding?: string; recursive?: boolean }): Promise<{ uri: string }>;
};
type CapacitorLike = {
    isNativePlatform?: () => boolean;
    Plugins?: { Preferences?: Preferences; Filesystem?: Filesystem };
};

let host: PluginAPI | undefined;

export function setHost(api: PluginAPI | undefined): void {
    host = api;
}

function capacitor(): CapacitorLike | undefined {
    return (globalThis as { Capacitor?: CapacitorLike }).Capacitor;
}

/** True inside the iOS/Android app. */
export function isNative(): boolean {
    try {
        return capacitor()?.isNativePlatform?.() === true;
    } catch {
        return false;
    }
}

async function preference(key: string): Promise<string | undefined> {
    try {
        const prefs = capacitor()?.Plugins?.Preferences;
        if (prefs) {
            const { value } = await prefs.get({ key });
            if (value) return value;
        }
    } catch { /* fall back to the browser copy */ }
    try {
        return localStorage.getItem(`CapacitorStorage.${key}`) || undefined;
    } catch {
        return undefined;
    }
}

/** The CloudTAK server, without a trailing slash. */
async function serverUrl(): Promise<string> {
    const url = await preference('serverUrl');
    return (url || location.origin).replace(/\/$/, '');
}

/** Same errors as CloudTAK's std(): the server's message, else the status code. */
export async function std(path: string, opts: { method?: string; body?: unknown; timeout?: number } = {}): Promise<unknown> {
    const url = /^https?:\/\//.test(path) ? path : await serverUrl() + path;
    const headers: Record<string, string> = {};
    const token = await preference('token');
    if (token) headers.Authorization = `Bearer ${token}`;
    let body: string | undefined;
    if (opts.body !== undefined) {
        body = JSON.stringify(opts.body);
        headers['Content-Type'] = 'application/json';
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeout ?? 120_000);
    try {
        const res = await fetch(url, { method: opts.method ?? 'GET', headers, body, signal: controller.signal });
        const type = res.headers.get('content-type') ?? '';
        const data: unknown = type.includes('json') ? await res.json() : await res.text();
        if (!res.ok) {
            const message = data && typeof data === 'object' && typeof (data as { message?: unknown }).message === 'string'
                ? (data as { message: string }).message
                : `Status Code: ${String(res.status)}`;
            throw new Error(message);
        }
        return data;
    } catch (err) {
        if (controller.signal.aborted) throw new Error('The CloudTAK server did not answer in time', { cause: err });
        throw err;
    } finally {
        clearTimeout(timer);
    }
}

/** One of CloudTAK's own Pinia stores (read from the host, never a second copy). */
export function hostStore<T>(id: string): T | undefined {
    const pinia = host?.pinia as unknown as { _s?: Map<string, unknown> } | undefined;
    return pinia?._s?.get(id) as T | undefined;
}

function base64(bytes: Uint8Array): string {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
}

/**
 * Save a file on the phone (the app has no browser downloads): into the device's
 * Documents folder. Returns where it went.
 */
export async function saveOnDevice(filename: string, content: string | Uint8Array): Promise<string> {
    const fs = capacitor()?.Plugins?.Filesystem;
    if (!fs) throw new Error('This app cannot save files');
    const path = `Replay/${filename}`;
    if (typeof content === 'string') {
        await fs.writeFile({ path, data: content, directory: 'DOCUMENTS', encoding: 'utf8', recursive: true });
    } else {
        await fs.writeFile({ path, data: base64(content), directory: 'DOCUMENTS', recursive: true });
    }
    return `Documents/${path}`;
}
