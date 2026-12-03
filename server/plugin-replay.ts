/**
 * Replay v2: server side.
 *
 * Replay v2 plays history back from the TAK Server (CoT, chat, shared and Data Sync
 * shapes, through CloudTAK's own /api/marti/cot) and from this file's drawn-shape
 * history. CloudTAK keeps only the current copy of each shape a user draws (the
 * profile_features table); this file keeps every version, so shapes that were never
 * shared can be replayed too.
 *
 * How: at startup a database trigger is added to profile_features that copies each
 * create, edit, delete, restore and permanent delete into replay_shape_history. The
 * trigger catches its own errors, so Replay can never stop a user from saving a shape.
 * No CloudTAK file is changed. Setup is safe to repeat and runs at every start, which
 * also puts the trigger back if a CloudTAK update ever rebuilds the table.
 *
 * Who sees what: shapes that were never shared are seen by the user who drew them and
 * by CloudTAK system administrators. (Shared and Data Sync shapes come from the TAK
 * Server, which applies the viewer's own channels.)
 *
 * One self-contained file on purpose: CloudTAK loads every file in
 * api/stateless/routes/ as a router, so helpers live in here.
 */
import { Type } from '@sinclair/typebox';
import { sql } from 'drizzle-orm';
import Schema from '@openaddresses/batch-schema';
import Err from '@openaddresses/batch-error';
import { CoTParser } from '@tak-ps/node-cot';
import Auth from '../../common/auth.js';
import type ConfigStateless from '../config.js';

const VERSION = '2.0.0';

/** Columns of CloudTAK's profile_features that the trigger reads. */
const NEEDED_COLUMNS = ['id', 'username', 'properties', 'geometry', 'path', 'deleted'];

const DEFAULT_RETENTION_DAYS = 180;
const MAX_RETENTION_DAYS = 3650;
/** Most changes returned by one /replay/shapes call; the caller pages with `after`. */
const PAGE_LIMIT = 5000;
/** Longest window one /replay/shapes call may ask for (the web panel asks an hour at a time). */
const MAX_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const CLEANUP_EVERY_MS = 6 * 60 * 60 * 1000;
const CLEANUP_BATCH = 10000;
/**
 * The trigger records only while this route has stamped replay_alive within this many
 * days (stamped at API start and every CLEANUP_EVERY_MS). After Replay is uninstalled
 * the stamps stop, so recording stops by itself; a reinstall starts it again.
 */
const ALIVE_DAYS = 7;

// <capture-sql>
const SETUP_TABLES = [
    sql`CREATE TABLE IF NOT EXISTS replay_shape_history (
        id          BIGSERIAL PRIMARY KEY,
        username    TEXT        NOT NULL,
        feature_id  TEXT        NOT NULL,
        op          TEXT        NOT NULL,
        changed_at  TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
        path        TEXT,
        deleted     BOOLEAN,
        properties  JSONB,
        geometry    geometry(GeometryZ, 4326)
    )`,
    sql`CREATE INDEX IF NOT EXISTS replay_shape_history_time ON replay_shape_history (changed_at)`,
    sql`CREATE INDEX IF NOT EXISTS replay_shape_history_feature ON replay_shape_history (username, feature_id, changed_at)`,
    sql`CREATE TABLE IF NOT EXISTS replay_settings (
        key        TEXT PRIMARY KEY,
        int_value  INTEGER NOT NULL
    )`,
    sql`CREATE TABLE IF NOT EXISTS replay_alive (
        id       BOOLEAN PRIMARY KEY DEFAULT true CHECK (id),
        seen_at  TIMESTAMPTZ NOT NULL
    )`,
];

/** "Replay is still installed": the trigger checks this before recording. */
const STAMP_ALIVE = sql`INSERT INTO replay_alive (id, seen_at) VALUES (true, now())
    ON CONFLICT (id) DO UPDATE SET seen_at = EXCLUDED.seen_at`;

// op: create | update | delete | restore | purge. An identical re-save (CloudTAK's outbox
// retrying a request) changes nothing and is not recorded.
const SETUP_FUNCTION = sql.raw(`
CREATE OR REPLACE FUNCTION replay_shape_capture() RETURNS trigger
LANGUAGE plpgsql AS $replay$
DECLARE
    v_op text;
BEGIN
    BEGIN
        -- Replay was uninstalled (no stamp for ${String(ALIVE_DAYS)} days): record nothing.
        IF NOT EXISTS (SELECT 1 FROM replay_alive WHERE seen_at > now() - interval '${String(ALIVE_DAYS)} days') THEN
            RETURN NULL;
        END IF;

        IF TG_OP = 'INSERT' THEN
            v_op := CASE WHEN NEW.deleted THEN 'delete' ELSE 'create' END;
        ELSIF TG_OP = 'UPDATE' THEN
            IF NEW.properties IS NOT DISTINCT FROM OLD.properties
               AND NEW.geometry::text IS NOT DISTINCT FROM OLD.geometry::text
               AND NEW.path IS NOT DISTINCT FROM OLD.path
               AND NEW.deleted IS NOT DISTINCT FROM OLD.deleted THEN
                RETURN NULL;
            END IF;
            v_op := CASE
                WHEN NEW.deleted AND NOT OLD.deleted THEN 'delete'
                WHEN OLD.deleted AND NOT NEW.deleted THEN 'restore'
                ELSE 'update' END;
        ELSE
            INSERT INTO replay_shape_history (username, feature_id, op, path, deleted)
            VALUES (OLD.username, OLD.id, 'purge', OLD.path, true);
            RETURN NULL;
        END IF;

        INSERT INTO replay_shape_history (username, feature_id, op, path, deleted, properties, geometry)
        VALUES (NEW.username, NEW.id, v_op, NEW.path, NEW.deleted, NEW.properties, NEW.geometry);
    EXCEPTION WHEN OTHERS THEN
        -- Never block the user's own save because of Replay.
        RAISE WARNING 'replay shape capture skipped: %', SQLERRM;
    END;
    RETURN NULL;
END;
$replay$`);

const SETUP_TRIGGER = sql`CREATE OR REPLACE TRIGGER replay_shape_capture
    AFTER INSERT OR UPDATE OR DELETE ON profile_features
    FOR EACH ROW EXECUTE FUNCTION replay_shape_capture()`;

const DROP_TRIGGER = sql`DROP TRIGGER IF EXISTS replay_shape_capture ON profile_features`;
// </capture-sql>

type CaptureState = { enabled: boolean; reason?: string; checked: string };

type ShapeRow = {
    id: string;
    username: string;
    feature_id: string;
    op: string;
    changed_at: string;
    path: string | null;
    deleted: boolean | null;
    properties: Record<string, unknown> | null;
    geometry: Record<string, unknown> | null;
};

// <pure-helpers>
/** The columns of NEEDED_COLUMNS missing from what the database reports. */
export function missingColumns(present: string[]): string[] {
    const have = new Set(present);
    return NEEDED_COLUMNS.filter((c) => !have.has(c));
}

/** Parse "minLon,minLat,maxLon,maxLat"; throws a 400 when malformed. */
export function parseBbox(value: string | undefined): [number, number, number, number] | undefined {
    if (value === undefined || value === '') return undefined;
    const parts = value.split(',').map((p) => Number(p.trim()));
    if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) {
        throw new Err(400, null, 'bbox must be minLon,minLat,maxLon,maxLat');
    }
    if (parts[0] > parts[2] || parts[1] > parts[3]) throw new Err(400, null, 'bbox min must not exceed max');
    if (parts[0] < -180 || parts[2] > 180 || parts[1] < -90 || parts[3] > 90) throw new Err(400, null, 'bbox outside the world');
    return [parts[0], parts[1], parts[2], parts[3]];
}

/** Parse and check a time window; throws a 400 when it is unusable. */
export function parseWindow(start: string, end: string): { start: Date; end: Date } {
    const s = new Date(start);
    const e = new Date(end);
    if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) throw new Err(400, null, 'start and end must be ISO 8601 times');
    if (e.getTime() <= s.getTime()) throw new Err(400, null, 'end must be after start');
    if (e.getTime() - s.getTime() > MAX_WINDOW_MS) throw new Err(400, null, 'The window may be at most 7 days');
    return { start: s, end: e };
}

/**
 * Whose shapes a caller may read. Non-admins: only their own, whatever they ask for.
 * Admins: everyone's, or one user's when `user` is given.
 */
export function shapeOwner(isAdmin: boolean, email: string, requested: string | undefined): string | undefined {
    if (!isAdmin) {
        if (requested !== undefined && requested !== '' && requested !== email) {
            throw new Err(403, null, 'Only an administrator can replay another user\'s unshared shapes');
        }
        return email;
    }
    return requested === undefined || requested === '' ? undefined : requested;
}
// </pure-helpers>

/** A Replay v1 row: raw CoT, when it was recorded, and 'removed' for a deleted drawn feature. */
type V1Row = { uid: string; recorded_at: string; cot_xml: string; kind?: string };

type Converted = {
    name: string;
    start: string;
    end: string;
    tak: Array<{ id: string; properties: Record<string, unknown>; geometry: unknown }>;
    removals: Array<{ uid: string; t: string }>;
    skipped: number;
};

/** Most rows one conversion takes (a v1 file or stored recording). */
const V1_MAX_ROWS = 200_000;

/**
 * Replay v1 rows to what the v2 player draws. Each CoT is placed at the time it was
 * recorded (v1's playback clock) and keeps its own stale period. Unparseable rows are
 * skipped and counted.
 */
export async function convertV1(name: string, input: V1Row[]): Promise<Converted> {
    if (input.length > V1_MAX_ROWS) throw new Err(400, null, `A recording may have at most ${String(V1_MAX_ROWS)} rows`);
    const out: Converted = { name, start: '', end: '', tak: [], removals: [], skipped: 0 };
    let start = Infinity;
    let end = -Infinity;
    for (const row of input) {
        const t = Date.parse(String(row.recorded_at));
        if (Number.isNaN(t) || typeof row.uid !== 'string') { out.skipped++; continue; }
        start = Math.min(start, t);
        end = Math.max(end, t);
        const at = new Date(t).toISOString();
        if (row.kind === 'removed') {
            out.removals.push({ uid: row.uid, t: at });
            continue;
        }
        try {
            const feat = await CoTParser.to_geojson(CoTParser.from_xml(String(row.cot_xml)));
            const p: Record<string, unknown> = { ...(feat.properties as Record<string, unknown>) };
            const cotTime = typeof p.time === 'string' ? Date.parse(p.time) : NaN;
            const cotStale = typeof p.stale === 'string' ? Date.parse(p.stale) : NaN;
            const staleMs = !Number.isNaN(cotTime) && !Number.isNaN(cotStale) && cotStale > cotTime ? cotStale - cotTime : 5 * 60_000;
            p.time = at;
            p.start = at;
            p.stale = new Date(t + staleMs).toISOString();
            out.tak.push({ id: row.uid, properties: p, geometry: feat.geometry });
        } catch {
            out.skipped++;
        }
    }
    if (!Number.isFinite(start)) throw new Err(400, null, 'This recording is empty');
    out.start = new Date(start).toISOString();
    out.end = new Date(Math.max(end, start + 1000)).toISOString();
    return out;
}

async function rows<T>(config: ConfigStateless, statement: ReturnType<typeof sql>): Promise<T[]> {
    return await config.pg.execute(statement) as unknown as T[];
}

let capture: CaptureState = { enabled: false, reason: 'Not checked yet', checked: new Date().toISOString() };

async function setupCapture(config: ConfigStateless): Promise<CaptureState> {
    const checked = new Date().toISOString();
    try {
        for (const statement of SETUP_TABLES) await config.pg.execute(statement);

        const cols = await rows<{ column_name: string }>(config, sql`
            SELECT column_name FROM information_schema.columns
            WHERE table_schema = current_schema() AND table_name = 'profile_features'
        `);
        const missing = missingColumns(cols.map((c) => c.column_name));
        if (missing.length) {
            // A CloudTAK update changed the table: stop recording rather than log a warning on every save.
            await config.pg.execute(DROP_TRIGGER);
            return { enabled: false, reason: `CloudTAK's profile_features table no longer has: ${missing.join(', ')}`, checked };
        }

        // Two API processes may start at once: one sets up, the other waits.
        await config.pg.transaction(async (tx) => {
            await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('cloudtak-replay-v2-setup'))`);
            await tx.execute(STAMP_ALIVE);
            await tx.execute(SETUP_FUNCTION);
            await tx.execute(SETUP_TRIGGER);
        });
        return { enabled: true, checked };
    } catch (err) {
        console.error('error - [replay] drawn-shape history setup failed:', err instanceof Error ? err.message : String(err));
        return { enabled: false, reason: 'Setup failed; see the CloudTAK API log', checked };
    }
}

async function retentionDays(config: ConfigStateless): Promise<number> {
    const found = await rows<{ int_value: number }>(config, sql`
        SELECT int_value FROM replay_settings WHERE key = 'retention_days'
    `);
    return found.length ? Number(found[0].int_value) : DEFAULT_RETENTION_DAYS;
}

/** Delete shape history older than the retention period, in batches so no lock is held long. */
async function cleanup(config: ConfigStateless): Promise<number> {
    const days = await retentionDays(config);
    let total = 0;
    for (;;) {
        const deleted = await rows<{ id: string }>(config, sql`
            DELETE FROM replay_shape_history WHERE id IN (
                SELECT id FROM replay_shape_history
                WHERE changed_at < now() - make_interval(days => ${days})
                LIMIT ${CLEANUP_BATCH}
            ) RETURNING id
        `);
        total += deleted.length;
        if (deleted.length < CLEANUP_BATCH) break;
    }
    if (total) console.log(`ok - [replay] removed ${String(total)} drawn-shape change(s) older than ${String(days)} days`);
    return total;
}

const ShapeChange = Type.Object({
    id: Type.String(),
    username: Type.String(),
    feature_id: Type.String(),
    op: Type.String(),
    changed_at: Type.String(),
    path: Type.Union([Type.String(), Type.Null()]),
    deleted: Type.Union([Type.Boolean(), Type.Null()]),
    properties: Type.Union([Type.Record(Type.String(), Type.Unknown()), Type.Null()]),
    geometry: Type.Union([Type.Record(Type.String(), Type.Unknown()), Type.Null()]),
});

export default async function router(schema: Schema, config: ConfigStateless) {
    // Best effort: a database hiccup here must never stop CloudTAK from starting.
    capture = await setupCapture(config);
    if (!capture.enabled) console.error(`error - [replay] drawn-shape history is OFF: ${capture.reason ?? ''}`);

    const timer = setInterval(() => {
        config.pg.execute(STAMP_ALIVE).catch((err: unknown) => {
            console.error('error - [replay] alive stamp failed:', err instanceof Error ? err.message : String(err));
        });
        cleanup(config).catch((err: unknown) => {
            console.error('error - [replay] cleanup failed:', err instanceof Error ? err.message : String(err));
        });
    }, CLEANUP_EVERY_MS);
    timer.unref();

    await schema.get('/replay/status', {
        name: 'Replay Status',
        group: 'Replay',
        description: 'Replay version and whether drawn-shape history is being recorded',
        res: Type.Object({
            version: Type.String(),
            admin: Type.Boolean(),
            shapes: Type.Object({
                enabled: Type.Boolean(),
                reason: Type.Optional(Type.String()),
                checked: Type.String(),
            }),
            retention_days: Type.Integer(),
        }),
        security: Auth.security({ token: true }),
    }, async (req, res) => {
        try {
            const user = await Auth.as_user(config, req);
            const admin = user.is_admin();
            res.json({
                version: VERSION,
                admin,
                // Why recording is off is for administrators; others only see that it is off.
                shapes: admin ? capture : { enabled: capture.enabled, checked: capture.checked },
                retention_days: await retentionDays(config),
            });
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.get('/replay/shapes', {
        name: 'Replay Drawn Shapes',
        group: 'Replay',
        description: 'Drawn-shape history in a time window: the state at `start` (first page only) and every change up to `end`',
        query: Type.Object({
            start: Type.String({ description: 'ISO 8601 start of the window' }),
            end: Type.String({ description: 'ISO 8601 end of the window' }),
            bbox: Type.Optional(Type.String({ description: 'minLon,minLat,maxLon,maxLat' })),
            user: Type.Optional(Type.String({ description: 'Administrators only: one user\'s shapes' })),
            after: Type.Optional(Type.String({ description: 'Paging: the `next` value of the previous page' })),
        }),
        res: Type.Object({
            initial: Type.Array(ShapeChange),
            changes: Type.Array(ShapeChange),
            next: Type.Optional(Type.String()),
        }),
        security: Auth.security({ token: true }),
    }, async (req, res) => {
        try {
            const user = await Auth.as_user(config, req);
            const { start, end } = parseWindow(req.query.start, req.query.end);
            const bbox = parseBbox(req.query.bbox);
            const owner = shapeOwner(user.is_admin(), user.email, req.query.user);
            const after = req.query.after === undefined ? undefined : Number(req.query.after);
            if (after !== undefined && (!Number.isSafeInteger(after) || after < 0)) throw new Err(400, null, 'after must be a page token from a previous call');

            const ownerSql = owner === undefined ? sql`` : sql`AND username = ${owner}`;
            const bboxSql = bbox === undefined ? sql`` : sql`AND (geometry IS NULL OR geometry && ST_MakeEnvelope(${bbox[0]}, ${bbox[1]}, ${bbox[2]}, ${bbox[3]}, 4326))`;
            const cols = sql`id::text AS id, username, feature_id, op, changed_at::text AS changed_at, path, deleted, properties, ST_AsGeoJSON(geometry)::json AS geometry`;

            // Shapes that already existed at `start`: the last version of each before it, unless deleted.
            // The area filter runs on that last version, so a shape moved out of the area is left out.
            const initial = after !== undefined ? [] : await rows<ShapeRow>(config, sql`
                SELECT ${cols} FROM replay_shape_history WHERE id IN (
                    SELECT id FROM (
                        SELECT DISTINCT ON (username, feature_id) id, op, geometry
                        FROM replay_shape_history
                        WHERE changed_at <= ${start.toISOString()}::timestamptz ${ownerSql}
                        ORDER BY username, feature_id, changed_at DESC, id DESC
                    ) last
                    WHERE last.op NOT IN ('delete', 'purge')
                    ${bbox === undefined ? sql`` : sql`AND (last.geometry IS NULL OR last.geometry && ST_MakeEnvelope(${bbox[0]}, ${bbox[1]}, ${bbox[2]}, ${bbox[3]}, 4326))`}
                )
                ORDER BY id
            `);

            const changes = await rows<ShapeRow>(config, sql`
                SELECT ${cols} FROM replay_shape_history
                WHERE changed_at > ${start.toISOString()}::timestamptz
                  AND changed_at <= ${end.toISOString()}::timestamptz
                  ${ownerSql} ${bboxSql}
                  ${after === undefined ? sql`` : sql`AND id > ${after}`}
                ORDER BY id
                LIMIT ${PAGE_LIMIT + 1}
            `);

            const more = changes.length > PAGE_LIMIT;
            if (more) changes.pop();
            res.json({
                initial,
                changes,
                next: more ? changes[changes.length - 1].id : undefined,
            });
        } catch (err) {
            Err.respond(err, res);
        }
    });

    const Converted = Type.Object({
        name: Type.String(),
        start: Type.String(),
        end: Type.String(),
        tak: Type.Array(Type.Object({ id: Type.String(), properties: Type.Record(Type.String(), Type.Unknown()), geometry: Type.Unknown() })),
        removals: Type.Array(Type.Object({ uid: Type.String(), t: Type.String() })),
        skipped: Type.Integer(),
    });

    // Replay v1 recorded every channel's traffic into one recording, so its stored
    // recordings are for administrators only.
    await schema.get('/replay/v1/events', {
        name: 'Replay v1 Recordings',
        group: 'Replay',
        description: 'Administrators: recordings stored by Replay v1 on this server (empty when there are none)',
        res: Type.Object({
            items: Type.Array(Type.Object({ id: Type.Integer(), name: Type.String(), started_at: Type.String(), ended_at: Type.Union([Type.String(), Type.Null()]), rows: Type.Integer() })),
        }),
        security: Auth.security({ token: true }),
    }, async (req, res) => {
        try {
            await Auth.as_user(config, req, { admin: true });
            const exists = await rows<{ ok: boolean }>(config, sql`SELECT to_regclass('replay_events') IS NOT NULL AND to_regclass('replay_cot') IS NOT NULL AS ok`);
            if (!exists[0]?.ok) {
                res.json({ items: [] });
                return;
            }
            const items = await rows<{ id: number; name: string; started_at: string; ended_at: string | null; rows: number }>(config, sql`
                SELECT e.id, e.name, e.started_at::text AS started_at, e.ended_at::text AS ended_at,
                       (SELECT count(*)::int FROM replay_cot c WHERE c.event = e.id) AS rows
                FROM replay_events e ORDER BY e.started_at DESC
            `);
            res.json({ items });
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.get('/replay/v1/events/:id', {
        name: 'Replay v1 Recording',
        group: 'Replay',
        description: 'Administrators: one Replay v1 recording, converted for the v2 player',
        params: Type.Object({ id: Type.Integer() }),
        res: Converted,
        security: Auth.security({ token: true }),
    }, async (req, res) => {
        try {
            await Auth.as_user(config, req, { admin: true });
            const exists = await rows<{ ok: boolean }>(config, sql`SELECT to_regclass('replay_events') IS NOT NULL AND to_regclass('replay_cot') IS NOT NULL AS ok`);
            if (!exists[0]?.ok) throw new Err(404, null, 'There are no Replay v1 recordings on this server');
            const ev = await rows<{ name: string }>(config, sql`SELECT name FROM replay_events WHERE id = ${req.params.id}`);
            if (!ev.length) throw new Err(404, null, 'Recording not found');
            const data = await rows<V1Row>(config, sql`
                SELECT uid, recorded_at::text AS recorded_at, cot_xml, kind
                FROM replay_cot WHERE event = ${req.params.id} ORDER BY recorded_at, id
                LIMIT ${V1_MAX_ROWS + 1}
            `);
            res.json(await convertV1(ev[0].name, data));
        } catch (err) {
            Err.respond(err, res);
        }
    });

    // A v1 export file opened in the browser: converted and returned, nothing stored.
    // Whoever holds the file already has its contents.
    await schema.post('/replay/v1/convert', {
        name: 'Convert Replay v1 File',
        group: 'Replay',
        description: 'Convert a Replay v1 export file for the v2 player; nothing is stored',
        body: Type.Object({
            format: Type.Literal('cloudtak-replay-export-v1'),
            event: Type.Object({ name: Type.String() }, { additionalProperties: true }),
            cots: Type.Array(Type.Object({
                uid: Type.String(),
                recorded_at: Type.String(),
                cot_xml: Type.String(),
                kind: Type.Optional(Type.String()),
            }, { additionalProperties: true })),
        }),
        res: Converted,
        security: Auth.security({ token: true }),
    }, async (req, res) => {
        try {
            await Auth.as_user(config, req);
            res.json(await convertV1(req.body.event.name, req.body.cots));
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.put('/replay/settings', {
        name: 'Replay Settings',
        group: 'Replay',
        description: 'Administrators: how long drawn-shape history is kept',
        body: Type.Object({
            retention_days: Type.Integer({ minimum: 1, maximum: MAX_RETENTION_DAYS }),
        }),
        res: Type.Object({ retention_days: Type.Integer() }),
        security: Auth.security({ token: true }),
    }, async (req, res) => {
        try {
            await Auth.as_user(config, req, { admin: true });
            await config.pg.execute(sql`
                INSERT INTO replay_settings (key, int_value) VALUES ('retention_days', ${req.body.retention_days})
                ON CONFLICT (key) DO UPDATE SET int_value = EXCLUDED.int_value
            `);
            res.json({ retention_days: req.body.retention_days });
        } catch (err) {
            Err.respond(err, res);
        }
    });
}
