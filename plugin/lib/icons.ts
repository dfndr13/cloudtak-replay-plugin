/**
 * How a replayed item is drawn: Replay's own copy of CloudTAK's icon rule
 * (app/src/base/cot.ts renderedIcon, app/src/utils/team-colors.ts), kept here so the
 * plugin imports nothing from CloudTAK's internals. CloudTAK's map builds any icon a
 * layer asks for on demand, so the same keys give the same icons. If a later CloudTAK
 * changes its keys, replayed items fall back to plain dots; nothing breaks.
 */
import Type2525 from '@tak-ps/node-cot/2525';

const TYPES_WITHOUT_ICON = ['u-d-p', 'b-m-p-s-m'];

// ATAK team colours
const TEAM_COLORS: Record<string, string> = {
    White: '#FFFFFF', Yellow: '#FFFF00', Orange: '#FF7700', Magenta: '#FF00FF',
    Red: '#FF0000', Maroon: '#7F0000', Purple: '#7F007F', 'Dark Blue': '#00007F',
    Blue: '#0000FF', Cyan: '#00FFFF', Teal: '#007F7F', Green: '#00FF00',
    'Dark Green': '#007F00', Brown: '#A0714F',
};

function sidc(p: Record<string, unknown>): string | undefined {
    const mil = p.milicon;
    if (mil && typeof mil === 'object') {
        const id = (mil as Record<string, unknown>).id;
        if (typeof id === 'string' && Type2525.isNumericSIDCConvertable(id)) return id;
    }
    if (typeof p.type === 'string' && Type2525.isNumericSIDCConvertable(p.type)) return p.type;
    return undefined;
}

/** The icon key CloudTAK would draw these properties with (before colouring), if any. */
export function iconKey(p: Record<string, unknown>): string | undefined {
    if (typeof p.icon === 'string' && p.icon !== '') return p.icon;
    if (p.group) return undefined;                      // contacts are team-coloured dots
    const s = sidc(p);
    if (s) return `2525E:${s}`;
    if (typeof p.type === 'string' && p.type !== '' && !TYPES_WITHOUT_ICON.includes(p.type)) return p.type;
    return undefined;
}

/** A contact's team colour. */
export function teamColor(p: Record<string, unknown>): string | undefined {
    const g = p.group;
    if (g && typeof g === 'object') {
        const name = (g as Record<string, unknown>).name;
        if (typeof name === 'string') return TEAM_COLORS[name];
    }
    return undefined;
}

/**
 * The properties the replay layers read, taken from a replayed item's own: `icon`,
 * `marker-color`, `group`, `course`, `callsign`, line/fill styles. Anything the item
 * did not carry is left out so the layers' defaults apply.
 */
export function renderProps(p: Record<string, unknown>, category: string): Record<string, unknown> {
    const out: Record<string, unknown> = { category };
    const icon = iconKey(p);
    if (icon) out.icon = icon;
    const team = teamColor(p);
    if (team) out.group = true;
    const color = typeof p['marker-color'] === 'string' ? p['marker-color'] : team;
    if (color) out['marker-color'] = color;
    if (typeof p.callsign === 'string') out.callsign = p.callsign;
    if (typeof p.course === 'number' && Number.isFinite(p.course)) out.course = p.course;
    for (const k of ['stroke', 'stroke-width', 'stroke-opacity', 'fill', 'fill-opacity']) {
        if (p[k] !== undefined) out[k] = p[k];
    }
    return out;
}
