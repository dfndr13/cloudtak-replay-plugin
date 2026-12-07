/**
 * CloudTAK Replay v2: plays back what was on the map, from the TAK Server's own history
 * plus Replay's drawn-shape history. A plain plugin: no CloudTAK file is changed.
 */
import type { App } from 'vue';
import { h, markRaw, watch } from 'vue';
import type { WatchStopHandle } from 'vue';
import type { PluginAPI, PluginInstance, MenuItemConfig } from '@tak-ps/cloudtak';
import { IconPlayerPlay } from '@tabler/icons-vue';
import MenuTemplate from '../../src/components/CloudTAK/util/MenuTemplate.vue';
import ReplayPanel from './lib/ReplayPanel.vue';
import PlayerBar from './lib/PlayerBar.vue';
import { ReplayLayers } from './lib/layers.ts';
import { runtime, state, stop, timeline } from './lib/store.ts';

const MENU_KEY = 'plugin-replay';
const ROUTE_NAME = 'home-menu-replay';
const BAR_KEY = 'plugin-replay-player';

export default class ReplayPlugin implements PluginInstance {
    api: PluginAPI;
    // Watches whether a replay is on screen, to add or remove the player bar.
    stopBarWatch?: WatchStopHandle;

    constructor(api: PluginAPI) {
        this.api = api;
        // Registered once and never removed: menu.add needs its route to exist.
        this.api.routes.add({
            path: 'replay',
            name: ROUTE_NAME,
            component: {
                render: () => h(MenuTemplate, { name: 'Replay', back: false }, {
                    default: () => h(ReplayPanel),
                }),
            },
        }, 'home-menu');
    }

    static async install(_app: App, api: PluginAPI): Promise<PluginInstance> {
        return new ReplayPlugin(api);
    }

    async enable(): Promise<void> {
        runtime.api = this.api;
        try {
            runtime.layers = new ReplayLayers(this.api.map);
        } catch {
            // The map may not be ready yet; the first replay creates the layers.
        }
        this.api.menu.add({
            key: MENU_KEY,
            label: 'Replay',
            route: ROUTE_NAME,
            tooltip: 'Replay',
            description: 'Play back units, aircraft and shapes for training and after-action review',
            icon: markRaw(IconPlayerPlay) as unknown as MenuItemConfig['icon'],
        } as MenuItemConfig);
        // The player goes in CloudTAK's bottom-center plugin bar only while a replay is
        // loaded. CloudTAK draws that bar whenever it holds any item, even one that shows
        // nothing, so a permanent item left an empty black box on the map.
        let shown = false;
        this.stopBarWatch = watch(() => state.active && Boolean(timeline.value), (show) => {
            if (show === shown) return;
            shown = show;
            try {
                if (show) this.api.bottomBar.add({ key: BAR_KEY, component: markRaw(PlayerBar) });
                else this.api.bottomBar.remove(BAR_KEY);
            } catch { /* host bar not ready or already gone */ }
        }, { immediate: true });
    }

    async disable(): Promise<void> {
        this.stopBarWatch?.();
        this.stopBarWatch = undefined;
        stop();
        try { runtime.layers?.remove(); } catch { /* map gone */ }
        runtime.layers = undefined;
        try { this.api.menu.remove(MENU_KEY); } catch { /* ignore */ }
        try { this.api.bottomBar.remove(BAR_KEY); } catch { /* ignore */ }
    }
}
