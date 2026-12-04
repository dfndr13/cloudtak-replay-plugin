<!-- Replay panel: pick a date and times and Play; Save it if you want to keep it; saved replays below. -->
<template>
    <div class='replay-panel p-2'>
        <div
            v-if='status && !status.shapes.enabled'
            class='alert alert-warning py-1 px-2 small'
        >
            Features history is off on this server{{ status.shapes.reason ? `: ${status.shapes.reason}` : '' }}.
        </div>

        <template v-if='!state.active'>
            <label class='form-label small mb-1'>Date</label>
            <input
                v-model='day'
                type='date'
                class='form-control form-control-sm mb-2'
                :disabled='state.loading'
            >
            <div class='d-flex gap-2'>
                <div class='flex-fill'>
                    <label class='form-label small mb-1'>From</label>
                    <input
                        v-model='fromTime'
                        type='time'
                        class='form-control form-control-sm mb-2'
                        :disabled='state.loading'
                    >
                </div>
                <div class='flex-fill'>
                    <label class='form-label small mb-1'>To</label>
                    <input
                        v-model='toTime'
                        type='time'
                        class='form-control form-control-sm mb-2'
                        :disabled='state.loading'
                    >
                </div>
            </div>
            <div
                v-if='nextDay'
                class='small text-muted mb-2'
            >
                Ends the next day.
            </div>
            <label class='form-label small mb-1'>Show</label>
            <select
                v-model='what'
                class='form-select form-select-sm mb-2'
                :disabled='state.loading'
            >
                <option value=''>
                    Everything I can see
                </option>
                <option
                    v-for='m in missions'
                    :key='m.guid'
                    :value='m.guid'
                >
                    Data Sync: {{ m.name }}
                </option>
            </select>
            <button
                class='btn btn-primary w-100'
                :disabled='state.loading || !day || !fromTime || !toTime'
                @click='onPlay'
            >
                <IconPlayerPlay :size='16' /> Play
            </button>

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
                    <span>Loading...</span>
                    <button
                        class='btn btn-sm btn-outline-secondary ms-auto'
                        @click='state.cancel = true'
                    >
                        Cancel
                    </button>
                </div>
            </div>

            <div class='border-top mt-3 pt-2'>
                <div class='fw-bold small mb-1'>
                    Saved replays
                </div>
                <div
                    v-if='!recordings.length'
                    class='small text-muted'
                >
                    {{ listing ? 'Loading...' : 'None yet. Play a window, then press Save.' }}
                </div>
                <div
                    v-for='r in recordings'
                    :key='r.id'
                    class='border rounded p-2 mb-2'
                >
                    <div class='fw-bold small text-break'>
                        {{ r.name }}
                    </div>
                    <div class='small text-muted'>
                        {{ range(r.start, r.end) }}{{ r.scope === 'mission' ? ` · Data Sync: ${r.mission_name ?? ''}` : '' }}
                    </div>
                    <div
                        v-if='r.status === "recording"'
                        class='small d-flex align-items-center gap-1'
                    >
                        <span
                            class='spinner-border spinner-border-sm'
                            role='status'
                        /> Saving...
                    </div>
                    <div
                        v-else-if='r.status === "failed"'
                        class='small text-danger'
                    >
                        Failed: {{ r.error }}
                    </div>
                    <div class='d-flex flex-wrap gap-1 mt-1'>
                        <button
                            class='btn btn-sm btn-outline-primary'
                            :disabled='state.loading || r.status !== "ready"'
                            @click='onOpenRecording(r)'
                        >
                            Play
                        </button>
                        <select
                            class='form-select form-select-sm w-auto'
                            :disabled='r.status !== "ready" || downloading === r.id'
                            @change='onDownloadSaved(r, $event)'
                        >
                            <option value=''>
                                {{ downloading === r.id ? 'Preparing...' : 'Download' }}
                            </option>
                            <option value='kmz'>
                                KMZ (Google Earth, ArcGIS, ATAK)
                            </option>
                            <option value='csv'>
                                CSV (Excel, reports)
                            </option>
                            <option value='replay'>
                                Replay file
                            </option>
                        </select>
                        <button
                            v-if='r.can_change'
                            class='btn btn-sm btn-outline-secondary'
                            @click='onRename(r)'
                        >
                            Rename
                        </button>
                        <button
                            v-if='r.can_change'
                            class='btn btn-sm btn-outline-danger ms-auto'
                            @click='onDelete(r)'
                        >
                            Delete
                        </button>
                    </div>
                </div>
            </div>

            <details
                v-if='!state.loading'
                class='border-top mt-3 pt-2'
            >
                <summary class='fw-bold small mb-2'>
                    Open a Replay file
                </summary>
                <label class='btn btn-sm btn-outline-secondary w-100 mb-0'>
                    {{ opening ? 'Opening...' : 'Choose a file' }}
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
            </details>

            <details
                v-if='!state.loading && status?.admin && v1Events.length'
                class='border-top mt-3 pt-2'
            >
                <summary class='fw-bold small mb-2'>
                    Old Replay v1 recordings (administrators)
                </summary>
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
            </details>
        </template>

        <template v-else>
            <div class='small fw-bold mb-1'>
                {{ windowLabel }}
            </div>
            <div
                v-if='state.loading'
                class='d-flex align-items-center small mb-2'
            >
                <span
                    class='spinner-border spinner-border-sm me-1'
                    role='status'
                />
                <span>Loading the rest ({{ state.progress.done }} of {{ state.progress.total }})...</span>
                <button
                    class='btn btn-sm btn-link ms-auto p-0'
                    @click='state.cancel = true'
                >
                    Stop loading
                </button>
            </div>

            <template v-if='state.window'>
                <div
                    v-if='state.savedAs'
                    class='small text-success mb-2'
                >
                    Saved as "{{ state.savedAs }}". It is under Saved replays.
                </div>
                <div
                    v-else
                    class='d-flex gap-2 mb-2'
                >
                    <input
                        v-model='saveName'
                        type='text'
                        maxlength='120'
                        class='form-control form-control-sm'
                        placeholder='Name, e.g. 1234 Elm Street Fire'
                        :disabled='saving'
                    >
                    <button
                        class='btn btn-sm btn-primary'
                        :disabled='saving || !saveName.trim()'
                        @click='onSave'
                    >
                        {{ saving ? 'Saving...' : 'Save' }}
                    </button>
                </div>
            </template>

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
            <label class='form-label small mb-1'>Download</label>
            <div class='d-flex gap-2 mb-2'>
                <select
                    v-model='exportFormat'
                    class='form-select form-select-sm'
                    :disabled='state.loading'
                >
                    <option value='kmz'>
                        KMZ (Google Earth, ArcGIS, ATAK)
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
                    :disabled='state.loading'
                    @click='downloadAs(exportFormat)'
                >
                    Download
                </button>
            </div>
            <button
                class='btn btn-sm btn-outline-danger w-100'
                @click='onClose'
            >
                Close replay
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
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { IconPlayerPlay } from '@tabler/icons-vue';
import { std } from '../../../src/std.ts';
import { CATEGORIES, type Category } from './timeline.ts';
import {
    state, timeline, stop, redraw, show, downloadAs, load, saveCurrent, windowName,
    listRecordings, renameRecording, deleteRecording, openRecording, downloadRecording, type Recording,
} from './store.ts';
import { readFile, listV1, openV1, type V1Event } from './files.ts';

type Status = { version: string; admin: boolean; shapes: { enabled: boolean; reason?: string }; retention_days: number; recordings: boolean };
type Mission = { name: string; guid: string };

const LABELS: Record<Category, string> = {
    aircraft: 'Aircraft', uas: 'UAS', ground: 'Ground units', maritime: 'Maritime',
    shapes: 'Shapes and Features', other: 'Other',
};
const DAY = 24 * 60 * 60 * 1000;

const status = ref<Status | undefined>();
const error = ref('');
const exportFormat = ref<'kmz' | 'csv' | 'replay'>('kmz');
const opening = ref(false);
const v1Events = ref<V1Event[]>([]);
const v1Selected = ref<number | undefined>();

const missions = ref<Mission[]>([]);
const what = ref('');
const recordings = ref<Recording[]>([]);
const listing = ref(false);
const saving = ref(false);
const saveName = ref('');
const downloading = ref<number | undefined>();
let poll: ReturnType<typeof setInterval> | undefined;

function pad(n: number): string {
    return String(n).padStart(2, '0');
}
function dayValue(d: Date): string {
    return `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function timeValue(d: Date): string {
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
const hourAgo = new Date(Date.now() - 60 * 60_000);
const day = ref(dayValue(hourAgo));
const fromTime = ref(timeValue(hourAgo));
const toTime = ref(timeValue(new Date()));

/** The window in the boxes; a To time at or before From means the next day. */
const picked = computed(() => {
    const start = new Date(`${day.value}T${fromTime.value}`).getTime();
    let end = new Date(`${day.value}T${toTime.value}`).getTime();
    if (Number.isNaN(start) || Number.isNaN(end)) return undefined;
    if (end <= start) end += DAY;
    return { start, end };
});
const nextDay = computed(() => Boolean(fromTime.value && toTime.value && toTime.value <= fromTime.value));

const progressPercent = computed(() => state.progress.total ? Math.round(100 * state.progress.done / state.progress.total) : 0);

const windowLabel = computed(() => {
    const tl = timeline.value;
    if (!tl) return '';
    return range(new Date(tl.start).toISOString(), new Date(state.window?.end ?? tl.end).toISOString());
});

function when(iso: string): string {
    return new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function range(a: string, b: string): string {
    return `${when(a)} to ${when(b)}`;
}

async function refresh(): Promise<void> {
    listing.value = true;
    try {
        recordings.value = await listRecordings();
    } catch (err) {
        error.value = err instanceof Error ? err.message : String(err);
    } finally {
        listing.value = false;
    }
}

onMounted(async () => {
    try {
        status.value = await std('/api/replay/status') as Status;
        if (status.value.admin) {
            v1Events.value = await listV1();
            v1Selected.value = v1Events.value[0]?.id;
        }
    } catch (err) {
        error.value = `Replay's server part is not answering: ${err instanceof Error ? err.message : String(err)}`;
        return;
    }
    await refresh();
    try {
        const body = await std('/api/marti/mission') as { items: Mission[] };
        missions.value = body.items
            .filter((m) => m.guid && m.name)
            .sort((a, b) => a.name.localeCompare(b.name));
    } catch {
        // No Data Syncs listed: "Everything I can see" still works.
    }
    // While a saved replay is still saving, check every few seconds.
    poll = setInterval(() => {
        if (recordings.value.some((r) => r.status === 'recording')) void refresh();
    }, 5_000);
});

onUnmounted(() => {
    if (poll) clearInterval(poll);
});

async function onPlay(): Promise<void> {
    error.value = '';
    const win = picked.value;
    if (!win) {
        error.value = 'Pick a date and times';
        return;
    }
    const now = Date.now();
    if (win.start >= now) {
        error.value = 'That time has not happened yet';
        return;
    }
    const mission = missions.value.find((m) => m.guid === what.value);
    saveName.value = '';
    try {
        await load({
            start: win.start,
            end: Math.min(win.end, now),
            scope: mission ? 'mission' : 'channels',
            mission: mission ? { guid: mission.guid, name: mission.name } : undefined,
        });
    } catch (err) {
        error.value = err instanceof Error ? err.message : String(err);
    }
}

async function onSave(): Promise<void> {
    error.value = '';
    saving.value = true;
    try {
        await saveCurrent(saveName.value.trim() || (state.window ? windowName(state.window.start, state.window.end) : 'Replay'));
        await refresh();
    } catch (err) {
        error.value = err instanceof Error ? err.message : String(err);
    } finally {
        saving.value = false;
    }
}

function onClose(): void {
    stop();
    void refresh();
}

async function onOpenRecording(r: Recording): Promise<void> {
    error.value = '';
    try {
        await openRecording(r.id);
    } catch (err) {
        error.value = err instanceof Error ? err.message : String(err);
    }
}

async function onDownloadSaved(r: Recording, ev: Event): Promise<void> {
    const select = ev.target as HTMLSelectElement;
    const format = select.value as '' | 'kmz' | 'csv' | 'replay';
    select.value = '';
    if (!format) return;
    error.value = '';
    downloading.value = r.id;
    try {
        await downloadRecording(r.id, format);
    } catch (err) {
        error.value = err instanceof Error ? err.message : String(err);
    } finally {
        downloading.value = undefined;
    }
}

async function onRename(r: Recording): Promise<void> {
    const name = window.prompt('New name', r.name);
    if (name === null || !name.trim() || name.trim() === r.name) return;
    error.value = '';
    try {
        await renameRecording(r.id, name.trim());
        await refresh();
    } catch (err) {
        error.value = err instanceof Error ? err.message : String(err);
    }
}

async function onDelete(r: Recording): Promise<void> {
    if (!window.confirm(`Delete the saved replay "${r.name}"? This cannot be undone.`)) return;
    error.value = '';
    try {
        await deleteRecording(r.id);
        await refresh();
    } catch (err) {
        error.value = err instanceof Error ? err.message : String(err);
    }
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
        const { inputs: data, skipped } = await readFile(await file.text(), file.name.replace(/\.json$/i, ''));
        show(data, opened(skipped));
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
        const { inputs: data, skipped } = await openV1(v1Selected.value);
        show(data, opened(skipped));
    } catch (err) {
        error.value = err instanceof Error ? err.message : String(err);
    } finally {
        opening.value = false;
    }
}
</script>
