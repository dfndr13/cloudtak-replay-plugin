/**
 * Replay's own map layers. Replayed items are drawn here and nowhere else: they never
 * enter the user's features, so they cannot mix with live items or be saved.
 * Every replayed point carries an amber ring so it reads as a replay at a glance.
 */
import type { Map as MLMap, GeoJSONSource, LayerSpecification } from 'maplibre-gl';
import type { Frame } from './timeline.ts';
import { renderProps } from './icons.ts';

const SRC_POINTS = 'replay-v2-points';
const SRC_SHAPES = 'replay-v2-shapes';
const SRC_TRAILS = 'replay-v2-trails';
export const REPLAY_RING = '#FFB000';

const EMPTY = { type: 'FeatureCollection' as const, features: [] };

const LAYERS: LayerSpecification[] = [
    {
        id: 'replay-v2-shape-fill', type: 'fill', source: SRC_SHAPES,
        filter: ['==', ['geometry-type'], 'Polygon'],
        paint: {
            'fill-color': ['string', ['get', 'fill'], ['get', 'stroke'], '#FFB000'],
            'fill-opacity': ['number', ['get', 'fill-opacity'], 0.15],
        },
    },
    {
        id: 'replay-v2-shape-line', type: 'line', source: SRC_SHAPES,
        paint: {
            'line-color': ['string', ['get', 'stroke'], '#FFB000'],
            'line-width': ['number', ['get', 'stroke-width'], 2],
            'line-opacity': ['number', ['get', 'stroke-opacity'], 1],
            'line-dasharray': [3, 1],
        },
    },
    {
        id: 'replay-v2-trail', type: 'line', source: SRC_TRAILS,
        paint: { 'line-color': REPLAY_RING, 'line-width': 2, 'line-opacity': 0.6 },
    },
    {
        id: 'replay-v2-ring', type: 'circle', source: SRC_POINTS,
        paint: {
            'circle-radius': ['interpolate', ['linear'], ['zoom'], 8, 9, 15, 16],
            'circle-color': 'rgba(0,0,0,0)',
            'circle-stroke-color': REPLAY_RING,
            'circle-stroke-width': 2,
        },
    },
    {
        // Team-coloured dot for contacts, and a plain dot for anything without an icon.
        id: 'replay-v2-dot', type: 'circle', source: SRC_POINTS,
        filter: ['any', ['has', 'group'], ['!', ['has', 'icon']]],
        paint: {
            'circle-radius': ['interpolate', ['linear'], ['zoom'], 8, 5, 15, 10],
            'circle-color': ['string', ['get', 'marker-color'], '#00FF00'],
            'circle-stroke-color': '#FFFFFF',
            'circle-stroke-width': 1,
        },
    },
    {
        id: 'replay-v2-icon', type: 'symbol', source: SRC_POINTS,
        filter: ['all', ['has', 'icon'], ['!', ['has', 'group']]],
        layout: {
            'icon-image': [
                'case',
                ['all', ['has', 'marker-color'], ['!=', ['slice', ['get', 'icon'], 0, 4], '2525']],
                ['concat', ['get', 'icon'], '-colored-', ['slice', ['get', 'marker-color'], 1]],
                ['get', 'icon'],
            ],
            'icon-size': ['interpolate', ['linear'], ['zoom'], 4, 0.8, 8, 1, 18, 1.2],
            'icon-rotate': ['number', ['get', 'course'], 0],
            'icon-allow-overlap': true,
            'icon-anchor': 'center',
        },
    },
    {
        id: 'replay-v2-label', type: 'symbol', source: SRC_POINTS,
        minzoom: 9,
        layout: {
            'text-field': ['string', ['get', 'callsign'], ''],
            'text-size': 12,
            'text-offset': [0, 1.6],
            'text-anchor': 'top',
            'text-allow-overlap': false,
        },
        paint: { 'text-color': '#FFFFFF', 'text-halo-color': '#000000', 'text-halo-width': 1.5 },
    },
];

export class ReplayLayers {
    map: MLMap;

    constructor(map: MLMap) {
        this.map = map;
    }

    /** Add the sources and layers if missing (also after a basemap change wiped them). */
    ensure(): void {
        for (const id of [SRC_SHAPES, SRC_TRAILS, SRC_POINTS]) {
            if (!this.map.getSource(id)) this.map.addSource(id, { type: 'geojson', data: EMPTY });
        }
        for (const layer of LAYERS) {
            if (!this.map.getLayer(layer.id)) this.map.addLayer(layer);
        }
    }

    draw(frame: Frame): void {
        this.ensure();
        const fc = (features: Frame['points']) => ({
            type: 'FeatureCollection' as const,
            features: features.map((f) => ({
                type: 'Feature' as const,
                properties: renderProps(f.properties, f.category),
                geometry: f.geometry,
            })),
        });
        (this.map.getSource(SRC_POINTS) as GeoJSONSource).setData(fc(frame.points) as unknown as GeoJSON.FeatureCollection);
        (this.map.getSource(SRC_SHAPES) as GeoJSONSource).setData(fc(frame.shapes) as unknown as GeoJSON.FeatureCollection);
        (this.map.getSource(SRC_TRAILS) as GeoJSONSource).setData({
            type: 'FeatureCollection',
            features: frame.trails.map((f) => ({ type: 'Feature' as const, properties: { category: f.category }, geometry: f.geometry })),
        } as unknown as GeoJSON.FeatureCollection);
    }

    clear(): void {
        for (const id of [SRC_SHAPES, SRC_TRAILS, SRC_POINTS]) {
            const src = this.map.getSource(id) as GeoJSONSource | undefined;
            if (src) src.setData(EMPTY);
        }
    }

    remove(): void {
        for (const layer of [...LAYERS].reverse()) {
            if (this.map.getLayer(layer.id)) this.map.removeLayer(layer.id);
        }
        for (const id of [SRC_SHAPES, SRC_TRAILS, SRC_POINTS]) {
            if (this.map.getSource(id)) this.map.removeSource(id);
        }
    }
}
