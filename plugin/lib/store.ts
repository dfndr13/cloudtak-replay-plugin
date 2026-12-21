/**
 * Replay's shared state and the playback clock. The panel and the bottom-bar player both
 * read this, so playback keeps running when the panel is closed.
 */
import { reactive, shallowRef } from 'vue';
import type { PluginAPI } from '@tak-ps/cloudtak';
import { buildTimeline, frameAt, summary, CATEGORIES, type Category, type Timeline } from './timeline.ts';
import { loadWindow } from './loader.ts';
import { ReplayLayers } from './layers.ts';
import { std } from '../../../src/std.ts';
import { buildCsv, buildKml, buildKmz } from './export.ts';
import { toV2File, download, fileBase, type ReplayInputs } from './files.ts';
import type { FeatureLike, ShapeChange } from './timeline.ts';

/** What the panel asked to play: kept so Save can store the same window. */
export type PlayWindow = {
    start: number;
    end: number;
    scope: 'channels' | 'mission';
    mission?: { guid: string; name: string };
};

export const SPEEDS = [1, 2, 5, 10, 30, 60, 120, 300];
const TICK_MS = 250;

export const runtime: { api?: PluginAPI; layers?: ReplayLayers } = {};

export const timeline = shallowRef<Timeline | undefined>(undefined);
/** What is loaded, kept for downloads. */
export const inputs = shallowRef<ReplayInputs | undefined>(undefined);

export const state = reactive({
    loading: false,
    cancel: false,
    progress: { done: 0, total: 0, reports: 0 },
    message: '',
    warning: '',
    /** Current replay time (ms since epoch). */
    now: 0,
    playing: false,
    speed: 10,
    trailMinutes: 5,
    show: Object.fromEntries(CATEGORIES.map((c) => [c, true])) as Record<Category, boolean>,
    counts: Object.fromEntries(CATEGORIES.map((c) => [c, 0])) as Record<Category, number>,
    chats: 0,
    /** A replay is loaded and drawn (the bottom bar shows while true). */
    active: false,
    /** The window being played when it came from the date and time boxes (Save stores it). */
    window: undefined as PlayWindow | undefined,
    /** Set after Save: the name it was saved under. */
    savedAs: '',
});

let timer: ReturnType<typeof setInterval> | undefined;

function shown(): Set<Category> {
    return new Set(CATEGORIES.filter((c) => state.show[c]));
}

export function redraw(): void {
    const tl = timeline.value;
    if (!tl || !runtime.layers) return;
    runtime.layers.draw(frameAt(tl, state.now, { show: shown(), trailMs: state.trailMinutes * 60_000 }));
}

export function seek(t: number): void {
    const tl = timeline.value;
    if (!tl) return;
    state.now = Math.min(tl.end, Math.max(tl.start, t));
    redraw();
}

export function pause(): void {
    state.playing = false;
    if (timer) clearInterval(timer);
    timer = undefined;
}

export function play(): void {
    const first = timeline.value;
    if (!first) return;
    if (state.now >= first.end && !state.loading) state.now = first.start;
    state.playing = true;
    if (timer) clearInterval(timer);
    let last = Date.now();
    timer = setInterval(() => {
        // Read the timeline each tick: it grows while the rest of the window loads.
        const tl = timeline.value;
        if (!tl) return;
        const nowWall = Date.now();
        const next = state.now + (nowWall - last) * state.speed;
        last = nowWall;
        if (next >= tl.end) {
            seek(tl.end);
            // Still loading: wait at the edge and carry on when the next hour arrives.
            if (!state.loading) pause();
            return;
        }
        seek(next);
    }, TICK_MS);
}

export function step(ms: number): void {
    seek(state.now + ms);
}

/**
 * Draw what was loaded (from TAK Server, a file or a saved replay) and get ready to play.
 * `keepTime` = more of the same window arrived: keep the current time and playback.
 */
export function show(data: ReplayInputs, warnings: string[] = [], keepTime = false): void {
    const api = runtime.api;
    if (!api) throw new Error('Replay is not enabled');
    const tl = buildTimeline({
        start: data.start, end: data.end, tak: data.tak,
        shapeInitial: data.shapeInitial, shapeChanges: data.shapeChanges, removals: data.removals,
    });
    inputs.value = data;
    timeline.value = tl;
    state.counts = summary(tl);
    state.chats = tl.chats;
    state.warning = warnings.join(' ');
    state.message = tl.items.size || state.loading ? '' : 'Nothing was found in this window. Replay can only show what TAK Server archives (see Replay\'s README).';
    if (!runtime.layers) runtime.layers = new ReplayLayers(api.map);
    state.active = true;
    if (keepTime) redraw();
    else seek(data.start);
}

function localLabel(ms: number): string {
    return new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/** The default name of a replay: its window in local time. */
export function windowName(start: number, end: number): string {
    return `Replay ${localLabel(start)} to ${localLabel(end)}`;
}

/**
 * Play a window straight from TAK Server: everything the user can see, or one Data Sync.
 * Playback starts as soon as the first hour is in; the rest keeps loading underneath.
 */
export async function load(win: PlayWindow): Promise<void> {
    const api = runtime.api;
    if (!api) throw new Error('Replay is not enabled');
    stop();
    state.loading = true;
    state.cancel = false;
    state.message = '';
    state.warning = '';
    state.savedAs = '';
    const name = windowName(win.start, win.end);
    let started = false;
    try {
        let uids: Set<string> | undefined;
        if (win.scope === 'mission' && win.mission) {
            const q = new URLSearchParams({
                guid: win.mission.guid,
                start: new Date(win.start).toISOString(),
                end: new Date(win.end).toISOString(),
            });
            uids = new Set((await std(`/api/replay/mission-uids?${q.toString()}`) as { uids: string[] }).uids);
        }
        const res = await loadWindow(api, {
            start: win.start,
            end: win.end,
            uids,
            isCancelled: () => state.cancel,
            onProgress: (done, total, reports) => { state.progress = { done, total, reports }; },
            onChunk: (sofar, loadedUntil) => {
                const data = {
                    name, start: win.start, end: loadedUntil, tak: sofar.tak,
                    shapeInitial: sofar.shapeInitial, shapeChanges: sofar.shapeChanges, removals: [],
                };
                show(data, [], started);
                if (!started) {
                    started = true;
                    state.window = win;
                    play();
                }
            },
        });
        const warnings: string[] = [];
        if (res.truncated) warnings.push(`Stopped at ${res.tak.length.toLocaleString()} reports: pick a shorter window to see all of it.`);
        if (res.shapesError) warnings.push(`Features could not be loaded (${res.shapesError}).`);
        if (state.cancel) {
            if (!started) {
                state.message = 'Loading cancelled';
                return;
            }
            warnings.push('Loading was stopped: only the part loaded so far plays.');
        }
        const loadedEnd = state.cancel || res.truncated ? (timeline.value?.end ?? win.end) : win.end;
        state.loading = false;
        show({
            name, start: win.start, end: loadedEnd, tak: res.tak,
            shapeInitial: res.shapeInitial, shapeChanges: res.shapeChanges, removals: [],
        }, warnings, started);
        if (!started) state.window = win;
    } finally {
        state.loading = false;
    }
}

/** Save what is playing (from the date and time boxes) as a named replay on the server. */
export async function saveCurrent(name: string): Promise<Recording> {
    const win = state.window;
    if (!win) throw new Error('Only a replay played from a date and time can be saved');
    const rec = await createRecording({
        name,
        start: new Date(win.start).toISOString(),
        end: new Date(win.end).toISOString(),
        scope: win.scope,
        mission: win.mission,
    });
    state.savedAs = rec.name;
    // Downloads from the player use the saved name from now on.
    if (inputs.value) inputs.value = { ...inputs.value, name: rec.name };
    return rec;
}

function downloadData(tl: ReturnType<typeof buildTimeline>, data: ReplayInputs, format: 'kmz' | 'csv' | 'replay'): void {
    const base = fileBase(data.name);
    if (format === 'kmz') download(`${base}.kmz`, buildKmz(buildKml(tl, data.name)), 'application/vnd.google-earth.kmz');
    else if (format === 'csv') download(`${base}.csv`, buildCsv(tl), 'text/csv;charset=utf-8');
    else download(`${base}.json`, JSON.stringify(toV2File(data)), 'application/json');
}

/** Download what is loaded, named after it: KMZ, CSV, or a Replay file to open again later. */
export function downloadAs(format: 'kmz' | 'csv' | 'replay'): void {
    const tl = timeline.value;
    const data = inputs.value;
    if (!tl || !data) return;
    downloadData(tl, data, format);
}

/** Stop playback and take every replayed item off the map. */
export function stop(): void {
    pause();
    state.active = false;
    state.window = undefined;
    state.savedAs = '';
    timeline.value = undefined;
    inputs.value = undefined;
    runtime.layers?.clear();
}

/** A saved recording as the server lists it. */
export type Recording = {
    id: number;
    name: string;
    owner: string;
    created_at: string;
    start: string;
    end: string;
    scope: 'channels' | 'mission';
    mission_name: string | null;
    area: boolean;
    all_channels: boolean;
    channels: string[];
    status: 'recording' | 'ready' | 'failed';
    done_until: string;
    events: number;
    bytes: number;
    error: string | null;
    can_change: boolean;
};

export async function listRecordings(): Promise<Recording[]> {
    return (await std('/api/replay/recordings') as { items: Recording[] }).items;
}

export async function createRecording(body: {
    name: string;
    start: string;
    end: string;
    scope: 'channels' | 'mission';
    mission?: { guid: string; name: string };
    bbox?: string;
}): Promise<Recording> {
    return await std('/api/replay/recordings', { method: 'POST', body }) as Recording;
}

export async function renameRecording(id: number, name: string): Promise<Recording> {
    return await std(`/api/replay/recordings/${String(id)}`, { method: 'PATCH', body: { name } }) as Recording;
}

export async function deleteRecording(id: number): Promise<void> {
    await std(`/api/replay/recordings/${String(id)}`, { method: 'DELETE' });
}

type Part = { kind: string; tak?: FeatureLike[]; initial?: ShapeChange[]; changes?: ShapeChange[]; removals?: Array<{ uid: string; t: string }> };

/** Fetch a saved replay's parts (one hour at a time) without drawing it. */
async function fetchRecording(id: number): Promise<{ data: ReplayInputs; warnings: string[] } | undefined> {
    const list = await std(`/api/replay/recordings/${String(id)}/parts`) as {
        recording: Recording;
        parts: Array<{ seq: number; kind: string; events: number }>;
    };
    const rec = list.recording;
    const tak: FeatureLike[] = [];
    let shapeInitial: ShapeChange[] = [];
    let shapeChanges: ShapeChange[] = [];
    const removals: Array<{ uid: string; t: number }> = [];
    for (let i = 0; i < list.parts.length; i++) {
        if (state.cancel) return undefined;
        state.progress = { done: i, total: list.parts.length, reports: tak.length };
        const part = await std(`/api/replay/recordings/${String(id)}/parts/${String(list.parts[i].seq)}`) as Part;
        if (part.kind === 'shapes') {
            shapeInitial = part.initial ?? [];
            shapeChanges = part.changes ?? [];
        } else if (part.kind === 'removals') {
            // Items removed during a recording imported from Replay v1.
            for (const r of part.removals ?? []) {
                const t = Date.parse(r.t);
                if (!Number.isNaN(t)) removals.push({ uid: r.uid, t });
            }
        } else {
            for (const f of part.tak ?? []) tak.push(f);
        }
    }
    const start = Date.parse(rec.start);
    const end = rec.status === 'ready' ? Date.parse(rec.end) : Math.max(start + 1000, Date.parse(rec.done_until));
    const warnings: string[] = [];
    if (rec.status === 'failed') warnings.push(`This replay could not be saved completely: ${rec.error ?? 'unknown error'}`);
    return { data: { name: rec.name, start, end, tak, shapeInitial, shapeChanges, removals }, warnings };
}

/** Play a saved replay. */
export async function openRecording(id: number): Promise<void> {
    if (!runtime.api) throw new Error('Replay is not enabled');
    stop();
    state.loading = true;
    state.cancel = false;
    state.message = '';
    state.warning = '';
    try {
        const got = await fetchRecording(id);
        if (!got) {
            state.message = 'Opening cancelled';
            return;
        }
        state.loading = false;
        show(got.data, got.warnings);
        play();
    } finally {
        state.loading = false;
    }
}

/** Download a saved replay as a file without drawing it on the map. */
export async function downloadRecording(id: number, format: 'kmz' | 'csv' | 'replay'): Promise<void> {
    state.cancel = false;
    const got = await fetchRecording(id);
    if (!got) return;
    const d = got.data;
    const tl = buildTimeline({
        start: d.start, end: d.end, tak: d.tak,
        shapeInitial: d.shapeInitial, shapeChanges: d.shapeChanges, removals: d.removals,
    });
    downloadData(tl, d, format);
}
