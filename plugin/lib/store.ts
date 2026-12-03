/**
 * Replay's shared state and the playback clock. The panel and the bottom-bar player both
 * read this, so playback keeps running when the panel is closed.
 */
import { reactive, shallowRef } from 'vue';
import type { PluginAPI } from '@tak-ps/cloudtak';
import { buildTimeline, frameAt, summary, CATEGORIES, type Category, type Timeline } from './timeline.ts';
import { loadWindow, type Bbox } from './loader.ts';
import { ReplayLayers } from './layers.ts';

export const SPEEDS = [1, 2, 5, 10, 30, 60, 120, 300];
const TICK_MS = 250;

export const runtime: { api?: PluginAPI; layers?: ReplayLayers } = {};

export const timeline = shallowRef<Timeline | undefined>(undefined);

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
        const tl = buildTimeline({ start: opts.start, end: opts.end, tak: res.tak, shapeInitial: res.shapeInitial, shapeChanges: res.shapeChanges });
        timeline.value = tl;
        state.counts = summary(tl);
        state.chats = tl.chats;
        const warnings: string[] = [];
        if (res.truncated) warnings.push(`Stopped at ${res.tak.length.toLocaleString()} reports: pick a shorter window or a smaller area to see all of it.`);
        if (res.shapesError) warnings.push(`Unshared drawn shapes could not be loaded (${res.shapesError}).`);
        state.warning = warnings.join(' ');
        state.message = tl.items.size ? '' : 'Nothing was recorded in this window and area.';
        if (!runtime.layers) runtime.layers = new ReplayLayers(api.map);
        state.active = true;
        seek(opts.start);
    } finally {
        state.loading = false;
    }
}

/** Stop playback and take every replayed item off the map. */
export function stop(): void {
    pause();
    state.active = false;
    timeline.value = undefined;
    runtime.layers?.clear();
}
