<!-- The replay player at the bottom of the map: stays while the Replay panel is closed. -->
<template>
    <div
        v-if='state.active && timeline'
        class='replay-player d-flex align-items-center gap-2 px-2 py-1 rounded'
    >
        <span class='replay-badge fw-bold small'>REPLAY</span>
        <button
            class='btn btn-sm btn-outline-light'
            title='Back 1 minute'
            @click='step(-60_000)'
        >
            <IconPlayerTrackPrev :size='16' />
        </button>
        <button
            v-if='!state.playing'
            class='btn btn-sm btn-light'
            title='Play'
            @click='play'
        >
            <IconPlayerPlay :size='16' />
        </button>
        <button
            v-else
            class='btn btn-sm btn-light'
            title='Pause'
            @click='pause'
        >
            <IconPlayerPause :size='16' />
        </button>
        <button
            class='btn btn-sm btn-outline-light'
            title='Forward 1 minute'
            @click='step(60_000)'
        >
            <IconPlayerTrackNext :size='16' />
        </button>
        <input
            type='range'
            class='form-range replay-slider'
            :min='timeline.start'
            :max='timeline.end'
            :step='1000'
            :value='state.now'
            aria-label='Replay time'
            @input='onSlide'
        >
        <span class='small text-nowrap replay-time'>{{ clock }}</span>
        <select
            v-model.number='state.speed'
            class='form-select form-select-sm w-auto'
            title='Speed'
        >
            <option
                v-for='s in SPEEDS'
                :key='s'
                :value='s'
            >
                {{ s }}x
            </option>
        </select>
        <button
            class='btn btn-sm btn-outline-danger'
            title='Stop and clear the replay'
            @click='stop'
        >
            <IconX :size='16' />
        </button>
    </div>
</template>

<script setup lang='ts'>
import { computed } from 'vue';
import { IconPlayerPlay, IconPlayerPause, IconPlayerTrackNext, IconPlayerTrackPrev, IconX } from '@tabler/icons-vue';
import { state, timeline, play, pause, step, seek, stop, SPEEDS } from './store.ts';

const clock = computed(() => new Date(state.now).toLocaleString(undefined, {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit',
}));

function onSlide(ev: Event): void {
    seek(Number((ev.target as HTMLInputElement).value));
}
</script>

<style scoped>
.replay-player {
    background: rgba(20, 20, 20, 0.85);
    color: #fff;
    border: 2px solid #FFB000;
    flex-wrap: wrap;
    max-width: calc(100vw - 32px);
}
.replay-badge {
    color: #FFB000;
}
.replay-slider {
    min-width: 120px;
    flex: 1;
}
.replay-time {
    min-width: 130px;
}
</style>
