<!-- Replay panel: pick a time window and area, load it, choose what to show. -->
<template>
    <div class='replay-panel p-2'>
        <div class='small text-muted mb-2'>
            Plays back what was on the map: units and aircraft, chat, and shapes shared to a
            channel or a Data Sync, as your channels saw them. Shapes that were never shared:
            only your own{{ status?.admin ? ' (as an administrator: everyone\'s)' : '' }}.
        </div>

        <div
            v-if='status && !status.shapes.enabled'
            class='alert alert-warning py-1 px-2 small'
        >
            Drawn-shape history is off on this server{{ status.shapes.reason ? `: ${status.shapes.reason}` : '' }}.
        </div>

        <template v-if='!state.active'>
            <label class='form-label small mb-1'>Start</label>
            <input
                v-model='startLocal'
                type='datetime-local'
                class='form-control form-control-sm mb-2'
                :disabled='state.loading'
            >

            <label class='form-label small mb-1'>Length</label>
            <select
                v-model.number='lengthMin'
                class='form-select form-select-sm mb-2'
                :disabled='state.loading'
            >
                <option
                    v-for='l in LENGTHS'
                    :key='l.min'
                    :value='l.min'
                >
                    {{ l.label }}
                </option>
            </select>

            <label class='form-label small mb-1'>Area</label>
            <select
                v-model='area'
                class='form-select form-select-sm mb-2'
                :disabled='state.loading'
            >
                <option value='view'>
                    The map as it is shown now
                </option>
                <option value='all'>
                    Everywhere (can be slow and large)
                </option>
            </select>

            <template v-if='status?.admin'>
                <label class='form-label small mb-1'>Unshared shapes from</label>
                <select
                    v-model='shapesFrom'
                    class='form-select form-select-sm mb-1'
                    :disabled='state.loading'
                >
                    <option value=''>
                        Everyone
                    </option>
                    <option value='user'>
                        One user...
                    </option>
                </select>
                <input
                    v-if='shapesFrom === "user"'
                    v-model.trim='shapesUser'
                    type='text'
                    class='form-control form-control-sm mb-2'
                    placeholder='CloudTAK username'
                    :disabled='state.loading'
                >
            </template>

            <div
                v-if='state.loading'
                class='mt-2'
            >
                <div class='progress mb-1'>
                    <div
                        class='progress-bar'
                        role='progressbar'
                        :style='{ width: `${progressPercent}%` }'
                    />
                </div>
                <div class='d-flex align-items-center small'>
                    <span>Loading... {{ state.progress.reports.toLocaleString() }} reports</span>
                    <button
                        class='btn btn-sm btn-outline-secondary ms-auto'
                        @click='state.cancel = true'
                    >
                        Cancel
                    </button>
                </div>
            </div>
            <button
                v-else
                class='btn btn-sm btn-primary w-100 mt-2'
                :disabled='!startLocal || (shapesFrom === "user" && !shapesUser)'
                @click='onLoad'
            >
                Load replay
            </button>

            <div
                v-if='!state.loading'
                class='border-top mt-3 pt-2'
            >
                <label class='btn btn-sm btn-outline-secondary w-100 mb-0'>
                    {{ opening ? 'Opening...' : 'Open a Replay file' }}
                    <input
                        type='file'
                        accept='.json,application/json'
                        class='d-none'
                        :disabled='opening'
                        @change='onOpenFile'
                    >
                </label>
                <div class='small text-muted mt-1'>
                    A file downloaded from Replay (v2 or v1). It is only shown in this browser.
                </div>
            </div>

            <div
                v-if='!state.loading && status?.admin && v1Events.length'
                class='border-top mt-3 pt-2'
            >
                <label class='form-label small mb-1'>Recordings from Replay v1 (administrators)</label>
                <select
                    v-model.number='v1Selected'
                    class='form-select form-select-sm mb-1'
                >
                    <option
                        v-for='e in v1Events'
                        :key='e.id'
                        :value='e.id'
                    >
                        {{ e.name }} ({{ new Date(e.started_at).toLocaleString() }}, {{ e.rows }} rows)
                    </option>
                </select>
                <button
                    class='btn btn-sm btn-outline-primary w-100'
                    :disabled='!v1Selected || opening'
                    @click='onOpenV1'
                >
                    Open
                </button>
                <div class='small text-muted mt-1'>
                    v1 recorded every channel together, so only administrators can open these.
                </div>
            </div>
        </template>

        <template v-else>
            <div class='small mb-2'>
                {{ windowLabel }}
            </div>
            <label class='form-label small d-block mb-1'>Show</label>
            <div
                v-for='c in CATEGORIES'
                :key='c'
                class='form-check'
            >
                <input
                    :id='`replay-cat-${c}`'
                    v-model='state.show[c]'
                    class='form-check-input'
                    type='checkbox'
                    @change='redraw'
                >
                <label
                    class='form-check-label small'
                    :for='`replay-cat-${c}`'
                >{{ LABELS[c] }} ({{ state.counts[c] }})</label>
            </div>
            <div
                v-if='state.chats'
                class='small text-muted mt-1'
            >
                {{ state.chats }} chat message(s) in this window (not drawn on the map).
            </div>

            <label class='form-label small mt-2 mb-1'>Trail behind moving items</label>
            <select
                v-model.number='state.trailMinutes'
                class='form-select form-select-sm mb-2'
                @change='redraw'
            >
                <option :value='0'>
                    Off
                </option>
                <option :value='1'>
                    1 minute
                </option>
                <option :value='5'>
                    5 minutes
                </option>
                <option :value='15'>
                    15 minutes
                </option>
            </select>

            <div class='small text-muted mb-2'>
                Use the player at the bottom of the map. Replayed items have an amber ring and
                are never saved to your features.
            </div>
            <label class='form-label small mb-1'>Download what is loaded</label>
            <div class='d-flex gap-2 mb-2'>
                <select
                    v-model='exportFormat'
                    class='form-select form-select-sm'
                >
                    <option value='kml'>
                        KML (Google Earth, ArcGIS, ATAK)
                    </option>
                    <option value='csv'>
                        CSV (Excel, reports)
                    </option>
                    <option value='replay'>
                        Replay file (open again later)
                    </option>
                </select>
                <button
                    class='btn btn-sm btn-outline-primary'
                    @click='downloadAs(exportFormat)'
                >
                    Download
                </button>
            </div>
            <button
                class='btn btn-sm btn-outline-danger w-100'
                @click='stop'
            >
                Clear replay
            </button>
        </template>

        <div
            v-if='state.warning'
            class='alert alert-warning py-1 px-2 small mt-2'
        >
            {{ state.warning }}
        </div>
        <div
            v-if='state.message'
            class='small text-muted mt-2'
        >
            {{ state.message }}
        </div>
        <div
            v-if='error'
            class='alert alert-danger py-1 px-2 small mt-2'
        >
            {{ error }}
        </div>
    </div>
</template>

<script setup lang='ts'>
import { computed, onMounted, ref } from 'vue';
import { std } from '../../../src/std.ts';
import { CATEGORIES, type Category } from './timeline.ts';
import { runtime, state, timeline, load, stop, redraw, show, downloadAs } from './store.ts';
import { readFile, listV1, openV1, type V1Event } from './files.ts';
import type { Bbox } from './loader.ts';

type Status = { version: string; admin: boolean; shapes: { enabled: boolean; reason?: string }; retention_days: number };

const LENGTHS = [
    { min: 15, label: '15 minutes' }, { min: 30, label: '30 minutes' }, { min: 60, label: '1 hour' },
    { min: 120, label: '2 hours' }, { min: 240, label: '4 hours' }, { min: 480, label: '8 hours' },
    { min: 720, label: '12 hours' }, { min: 1440, label: '24 hours' },
];
const LABELS: Record<Category, string> = {
    aircraft: 'Aircraft', uas: 'UAS', ground: 'Ground units', maritime: 'Maritime',
    shapes: 'Shapes and drawings', other: 'Other',
};

const status = ref<Status | undefined>();
const error = ref('');
const lengthMin = ref(60);
const area = ref<'view' | 'all'>('view');
const shapesFrom = ref<'' | 'user'>('');
const shapesUser = ref('');
const exportFormat = ref<'kml' | 'csv' | 'replay'>('kml');
const opening = ref(false);
const v1Events = ref<V1Event[]>([]);
const v1Selected = ref<number | undefined>();

/** datetime-local value (local time, no zone) for one hour ago. */
function localValue(ms: number): string {
    const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60_000);
    return d.toISOString().slice(0, 16);
}
const startLocal = ref(localValue(Date.now() - 60 * 60_000));

const progressPercent = computed(() => state.progress.total ? Math.round(100 * state.progress.done / state.progress.total) : 0);

const windowLabel = computed(() => {
    const tl = timeline.value;
    if (!tl) return '';
    const f = (ms: number) => new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    return `${f(tl.start)} to ${f(tl.end)}`;
});

onMounted(async () => {
    try {
        status.value = await std('/api/replay/status') as Status;
        if (status.value.admin) {
            v1Events.value = await listV1();
            v1Selected.value = v1Events.value[0]?.id;
        }
    } catch (err) {
        error.value = `Replay's server part is not answering: ${err instanceof Error ? err.message : String(err)}`;
    }
});

function viewBbox(): Bbox | undefined {
    const map = runtime.api?.map;
    if (!map) return undefined;
    const b = map.getBounds();
    const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
    return [clamp(b.getWest(), -180, 180), clamp(b.getSouth(), -90, 90), clamp(b.getEast(), -180, 180), clamp(b.getNorth(), -90, 90)];
}

function opened(skipped: number): string[] {
    return skipped ? [`${String(skipped)} row(s) could not be read and were skipped.`] : [];
}

async function onOpenFile(ev: Event): Promise<void> {
    const input = ev.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    error.value = '';
    opening.value = true;
    try {
        stop();
        const { inputs, skipped } = await readFile(await file.text(), file.name.replace(/\.json$/i, ''));
        show(inputs, opened(skipped));
    } catch (err) {
        error.value = err instanceof Error ? err.message : String(err);
    } finally {
        opening.value = false;
    }
}

async function onOpenV1(): Promise<void> {
    if (!v1Selected.value) return;
    error.value = '';
    opening.value = true;
    try {
        stop();
        const { inputs, skipped } = await openV1(v1Selected.value);
        show(inputs, opened(skipped));
    } catch (err) {
        error.value = err instanceof Error ? err.message : String(err);
    } finally {
        opening.value = false;
    }
}

async function onLoad(): Promise<void> {
    error.value = '';
    const start = new Date(startLocal.value).getTime();
    if (Number.isNaN(start)) {
        error.value = 'Pick a start time';
        return;
    }
    const end = Math.min(start + lengthMin.value * 60_000, Date.now());
    if (end <= start) {
        error.value = 'The start time is in the future';
        return;
    }
    try {
        await load({
            start,
            end,
            bbox: area.value === 'view' ? viewBbox() : undefined,
            user: status.value?.admin && shapesFrom.value === 'user' ? shapesUser.value : undefined,
        });
    } catch (err) {
        error.value = err instanceof Error ? err.message : String(err);
    }
}
</script>
