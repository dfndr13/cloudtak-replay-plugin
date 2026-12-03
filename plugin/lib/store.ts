/**
 * Replay's shared state and the playback clock. The panel and the bottom-bar player both
 * read this, so playback keeps running when the panel is closed.
 */
import { reactive, shallowRef } from 'vue';
import type { PluginAPI } from '@tak-ps/cloudtak';
import { buildTimeline, frameAt, summary, CATEGORIES, type Category, type Timeline } from './timeline.ts';
import { loadWindow, type Bbox } from './loader.ts';
import { ReplayLayers } from './layers.ts';
import { buildCsv, buildKml } from './export.ts';
import { toV2File, download, fileBase, type ReplayInputs } from './files.ts';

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
    const tl = timeline.value;
    if (!tl) return;
    if (state.now >= tl.end) state.now = tl.start;
    state.playing = true;
    if (timer) clearInterval(timer);
    let last = Date.now();
    timer = setInterval(() => {
        const nowWall = Date.now();
        const next = state.now + (nowWall - last) * state.speed;
        last = nowWall;
        if (next >= tl.end) {
            seek(tl.end);
            pause();
            return;
        }
        seek(next);
    }, TICK_MS);
}

export function step(ms: number): void {
    seek(state.now + ms);
}

/** Draw what was loaded (from TAK Server, a file or a v1 recording) and get ready to play. */
export function show(data: ReplayInputs, warnings: string[] = []): void {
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
    state.message = tl.items.size ? '' : 'Nothing was recorded in this window and area.';
    if (!runtime.layers) runtime.layers = new ReplayLayers(api.map);
    state.active = true;
    seek(data.start);
}

export async function load(opts: { start: number; end: number; bbox?: Bbox; user?: string }): Promise<void> {
    const api = runtime.api;
    if (!api) throw new Error('Replay is not enabled');
    stop();
    state.loading = true;
    state.cancel = false;
    state.message = '';
    state.warning = '';
    try {
        const res = await loadWindow(api, {
            ...opts,
            isCancelled: () => state.cancel,
            onProgress: (done, total, reports) => { state.progress = { done, total, reports }; },
        });
        if (state.cancel) {
            state.message = 'Loading cancelled';
            return;
        }
        const warnings: string[] = [];
        if (res.truncated) warnings.push(`Stopped at ${res.tak.length.toLocaleString()} reports: pick a shorter window or a smaller area to see all of it.`);
        if (res.shapesError) warnings.push(`Unshared drawn shapes could not be loaded (${res.shapesError}).`);
        const f = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
        show({
            name: `${f(opts.start)} UTC`,
            start: opts.start, end: opts.end, tak: res.tak,
            shapeInitial: res.shapeInitial, shapeChanges: res.shapeChanges, removals: [],
        }, warnings);
    } finally {
        state.loading = false;
    }
}

/** Download what is loaded: KML, CSV, or a Replay file to open again later. */
export function downloadAs(format: 'kml' | 'csv' | 'replay'): void {
    const tl = timeline.value;
    const data = inputs.value;
    if (!tl || !data) return;
    const base = fileBase(data.name);
    if (format === 'kml') download(`${base}.kml`, buildKml(tl, `Replay ${data.name}`), 'application/vnd.google-earth.kml+xml');
    else if (format === 'csv') download(`${base}.csv`, buildCsv(tl), 'text/csv;charset=utf-8');
    else download(`${base}.json`, JSON.stringify(toV2File(data)), 'application/json');
}

/** Stop playback and take every replayed item off the map. */
export function stop(): void {
    pause();
    state.active = false;
    timeline.value = undefined;
    inputs.value = undefined;
    runtime.layers?.clear();
}
