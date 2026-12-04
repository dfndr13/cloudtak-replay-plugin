<!-- Replay panel: make a recording, play saved ones, pick what to include, save to a file. -->
<template>
    <div class='replay-panel p-2'>
        <div
            v-if='status && !status.shapes.enabled'
            class='alert alert-warning py-1 px-2 small'
        >
            Features history is off on this server{{ status.shapes.reason ? `: ${status.shapes.reason}` : '' }}.
        </div>

        <template v-if='!state.active'>
            <div class='fw-bold small mb-1'>
                New recording
            </div>
            <label class='form-label small mb-1'>Name</label>
            <input
                v-model='recName'
                type='text'
                maxlength='120'
                class='form-control form-control-sm mb-2'
                placeholder='e.g. 1234 Elm Street Fire'
                :disabled='saving'
            >
            <label class='form-label small mb-1'>Start</label>
            <input
                v-model='recStart'
                type='datetime-local'
                class='form-control form-control-sm mb-2'
                :disabled='saving'
            >
            <label class='form-label small mb-1'>End</label>
            <input
                v-model='recEnd'
                type='datetime-local'
                class='form-control form-control-sm mb-2'
                :disabled='saving'
            >
            <label class='form-label small mb-1'>What to record</label>
            <select
                v-model='recScope'
                class='form-select form-select-sm mb-2'
                :disabled='saving'
                @change='onScope'
            >
                <option value='channels'>
                    Everything my channels see
                </option>
                <option value='mission'>
                    One Data Sync
                </option>
            </select>
            <select
                v-if='recScope === "mission"'
                v-model='recMission'
                class='form-select form-select-sm mb-2'
                :disabled='saving || !missions.length'
            >
                <option
                    v-if='!missions.length'
                    value=''
                >
                    {{ missionsLoading ? 'Loading Data Syncs...' : 'No Data Syncs found' }}
                </option>
                <option
                    v-for='m in missions'
                    :key='m.guid'
                    :value='m.guid'
                >
                    {{ m.name }}
                </option>
            </select>
            <label class='form-label small mb-1'>Area</label>
            <select
                v-model='recArea'
                class='form-select form-select-sm mb-2'
                :disabled='saving'
            >
                <option value='all'>
                    All of it
                </option>
                <option value='view'>
                    Only inside the map on screen now
                </option>
            </select>
            <div class='small text-muted mb-2'>
                "Only inside the map on screen now" keeps just what is inside the rectangle you see when you click Save: pan and zoom first.
            </div>
            <button
                class='btn btn-sm btn-primary w-100'
                :disabled='saving || !recName.trim() || !recStart || !recEnd || (recScope === "mission" && !recMission)'
                @click='onRecord'
            >
                {{ saving ? 'Saving...' : 'Save recording' }}
            </button>
            <div class='small text-muted mt-1'>
                Records what TAK Server archives in that window{{ status ? `, kept ${status.keep_days} days after the end time` : '' }}.
                An end time later than now keeps recording until then. Data from a feed with Archive off is never stored by TAK Server, so it cannot be recorded.
            </div>

            <div class='border-top mt-3 pt-2'>
                <div class='d-flex align-items-center mb-1'>
                    <span class='fw-bold small'>Saved recordings</span>
                    <button
                        class='btn btn-sm btn-link ms-auto p-0'
                        :disabled='listing'
                        @click='refresh'
                    >
                        Refresh
                    </button>
                </div>
                <div
                    v-if='!recordings.length'
                    class='small text-muted'
                >
                    {{ listing ? 'Loading...' : 'No recordings you can open yet.' }}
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
                        {{ range(r.start, r.end) }}
                    </div>
                    <div class='small text-muted text-break'>
                        {{ scopeLabel(r) }}{{ r.area ? ', only inside the map rectangle chosen' : '' }}
                    </div>
                    <div class='small'>
                        <span v-if='r.status === "recording"'>Recording: copied up to {{ when(r.done_until) }}</span>
                        <span v-else-if='r.status === "ready"'>Ready: {{ r.events.toLocaleString() }} reports</span>
                        <span
                            v-else
                            class='text-danger'
                        >Stopped: {{ r.error }}</span>
                    </div>
                    <div
                        v-if='r.error && r.status === "recording"'
                        class='small text-warning'
                    >
                        Retrying: {{ r.error }}
                    </div>
                    <div class='d-flex gap-1 mt-1'>
                        <button
                            class='btn btn-sm btn-outline-primary'
                            :disabled='state.loading'
                            @click='onOpenRecording(r)'
                        >
                            Play
                        </button>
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


            <details
                v-if='!state.loading'
                class='border-top mt-3 pt-2'
            >
                <summary class='fw-bold small mb-2'>
                    Open a saved Replay file
                </summary>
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
            <label class='form-label small mb-1'>Save to a file (named "{{ fileName }}")</label>
            <div class='d-flex gap-2 mb-2'>
                <select
                    v-model='exportFormat'
                    class='form-select form-select-sm'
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
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { std } from '../../../src/std.ts';
import { CATEGORIES, type Category } from './timeline.ts';
import {
    runtime, state, timeline, inputs, stop, redraw, show, downloadAs,
    listRecordings, createRecording, renameRecording, deleteRecording, openRecording, type Recording,
} from './store.ts';
import { readFile, listV1, openV1, fileBase, type V1Event } from './files.ts';
import type { Bbox } from './loader.ts';

type Status = { version: string; admin: boolean; shapes: { enabled: boolean; reason?: string }; retention_days: number; recordings: boolean; keep_days: number };
type Mission = { name: string; guid: string };

const LABELS: Record<Category, string> = {
    aircraft: 'Aircraft', uas: 'UAS', ground: 'Ground units', maritime: 'Maritime',
    shapes: 'Shapes and Features', other: 'Other',
};

const status = ref<Status | undefined>();
const error = ref('');
const exportFormat = ref<'kmz' | 'csv' | 'replay'>('kmz');
const opening = ref(false);
const v1Events = ref<V1Event[]>([]);
const v1Selected = ref<number | undefined>();

const recName = ref('');
const recScope = ref<'channels' | 'mission'>('channels');
const recMission = ref('');
const recArea = ref<'all' | 'view'>('all');
const saving = ref(false);
const missions = ref<Mission[]>([]);
const missionsLoading = ref(false);
const recordings = ref<Recording[]>([]);
const listing = ref(false);
let poll: ReturnType<typeof setInterval> | undefined;

/** datetime-local value (local time, no zone). */
function localValue(ms: number): string {
    const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60_000);
    return d.toISOString().slice(0, 16);
}
const recStart = ref(localValue(Date.now() - 60 * 60_000));
const recEnd = ref(localValue(Date.now()));

const progressPercent = computed(() => state.progress.total ? Math.round(100 * state.progress.done / state.progress.total) : 0);

const windowLabel = computed(() => {
    const tl = timeline.value;
    if (!tl) return '';
    return range(new Date(tl.start).toISOString(), new Date(tl.end).toISOString());
});

const fileName = computed(() => inputs.value ? fileBase(inputs.value.name) : '');

function when(iso: string): string {
    return new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function range(a: string, b: string): string {
    return `${when(a)} to ${when(b)}`;
}

function scopeLabel(r: Recording): string {
    if (r.scope === 'mission') return `Data Sync: ${r.mission_name ?? ''}`;
    if (r.all_channels) return 'All channels (recorded by a TAK administrator)';
    return r.channels.length ? `Channels: ${r.channels.join(', ')}` : 'Channels: none';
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
    // Keep "copied up to" moving while a recording fills.
    poll = setInterval(() => {
        if (!state.active && recordings.value.some((r) => r.status === 'recording')) void refresh();
    }, 20_000);
});

onUnmounted(() => {
    if (poll) clearInterval(poll);
});

async function onScope(): Promise<void> {
    if (recScope.value !== 'mission' || missions.value.length || missionsLoading.value) return;
    missionsLoading.value = true;
    try {
        const body = await std('/api/marti/mission') as { items: Mission[] };
        missions.value = body.items
            .filter((m) => m.guid && m.name)
            .sort((a, b) => a.name.localeCompare(b.name));
        recMission.value = missions.value[0]?.guid ?? '';
    } catch (err) {
        error.value = `Data Syncs could not be listed: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
        missionsLoading.value = false;
    }
}

function viewBbox(): Bbox | undefined {
    const map = runtime.api?.map;
    if (!map) return undefined;
    const b = map.getBounds();
    const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
    return [clamp(b.getWest(), -180, 180), clamp(b.getSouth(), -90, 90), clamp(b.getEast(), -180, 180), clamp(b.getNorth(), -90, 90)];
}

async function onRecord(): Promise<void> {
    error.value = '';
    const start = new Date(recStart.value).getTime();
    const end = new Date(recEnd.value).getTime();
    if (Number.isNaN(start) || Number.isNaN(end)) {
        error.value = 'Pick a start and an end';
        return;
    }
    if (end <= start) {
        error.value = 'The end must be after the start';
        return;
    }
    const mission = missions.value.find((m) => m.guid === recMission.value);
    const bbox = recArea.value === 'view' ? viewBbox() : undefined;
    saving.value = true;
    try {
        await createRecording({
            name: recName.value.trim(),
            start: new Date(start).toISOString(),
            end: new Date(end).toISOString(),
            scope: recScope.value,
            mission: recScope.value === 'mission' && mission ? { guid: mission.guid, name: mission.name } : undefined,
            bbox: bbox ? bbox.join(',') : undefined,
        });
        recName.value = '';
        await refresh();
    } catch (err) {
        error.value = err instanceof Error ? err.message : String(err);
    } finally {
        saving.value = false;
    }
}

async function onOpenRecording(r: Recording): Promise<void> {
    error.value = '';
    try {
        await openRecording(r.id);
    } catch (err) {
        error.value = err instanceof Error ? err.message : String(err);
    }
}

async function onRename(r: Recording): Promise<void> {
    const name = window.prompt('New name for this recording', r.name);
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
    if (!window.confirm(`Delete the recording "${r.name}"? This cannot be undone.`)) return;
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
