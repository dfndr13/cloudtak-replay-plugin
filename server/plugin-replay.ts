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
 * Who sees what: Features that were never shared are seen by the user who drew them and
 * by CloudTAK system administrators. (Shared and Data Sync shapes come from the TAK
 * Server, which applies the viewer's own channels.)
 *
 * Recordings: a user names a start and end time and what to record (everything their
 * channels see, or one Data Sync). A background job copies that window from the TAK
 * Server one hour at a time, with the recorder's own certificate, into
 * replay_recording_part (compressed), so a recording stands on its own and finishes
 * with the browser closed. An end time in the future keeps filling as time passes.
 * Saved recordings are kept until someone deletes them.
 *
 * Who sees a recording: its recorder and CloudTAK administrators; a Data Sync recording
 * everyone who can open that Data Sync; any other recording everyone who is in every
 * channel the recorder was in (TAK Server does not say which channel each report came
 * on, so a viewer must have them all). A recording made by a TAK administrator holds
 * every channel, so only TAK administrators see it.
 *
 * Replay v1: recordings that Replay v1 left in its own tables (replay_events, replay_cot)
 * are copied once into saved recordings at startup, an hour per part like any other
 * recording, named "<name> (Replay v1)". v1 recorded every channel together, so they
 * belong to no user and only administrators see them. The v1 tables are only read, never
 * changed; replay_v1_import remembers what was copied, so a deleted import stays deleted.
 * Files exported from v1 are converted on request (/replay/v1/convert, nothing stored).
 *
 * One self-contained file on purpose: CloudTAK loads every file in
 * api/stateless/routes/ as a router, so helpers live in here.
 */
import { gzipSync, gunzipSync } from 'node:zlib';
import { Type, type Static } from '@sinclair/typebox';
import { sql } from 'drizzle-orm';
import Schema from '@openaddresses/batch-schema';
import Err from '@openaddresses/batch-error';
import { CoTParser } from '@tak-ps/node-cot';
import Auth from '../../common/auth.js';
import { authenticatedProfile } from '../../common/control/profile.js';
import TAKServerControl from '../../common/control/takserver.js';
import type ConfigStateless from '../config.js';

const VERSION = '2.2.0';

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

/** Longest recording window. */
export const MAX_RECORDING_MS = 7 * 24 * 60 * 60 * 1000;
/** How far ahead a recording may start or end. */
export const MAX_AHEAD_MS = 7 * 24 * 60 * 60 * 1000;
/** One copy step: the TAK Server is asked for one hour at a time. */
export const CHUNK_MS = 60 * 60 * 1000;
/** Wait this long after the end of a step before copying it, so late reports are in. */
export const SETTLE_MS = 2 * 60 * 1000;
/** Recordings one user may have still filling at once. */
const MAX_OPEN_RECORDINGS = 5;
/** A step that keeps failing marks the recording failed after this many tries. */
const MAX_FAILURES = 5;
const RECORDER_EVERY_MS = 20 * 1000;
/** Most copy steps one recorder run takes before letting others work. */
const STEPS_PER_RUN = 12;
const VIEWER_CACHE_MS = 60 * 1000;

const SETUP_RECORDINGS = [
    sql`CREATE TABLE IF NOT EXISTS replay_recording (
        id             BIGSERIAL PRIMARY KEY,
        name           TEXT        NOT NULL,
        owner          TEXT        NOT NULL,
        created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
        start_at       TIMESTAMPTZ NOT NULL,
        end_at         TIMESTAMPTZ NOT NULL,
        scope          TEXT        NOT NULL,
        mission_guid   TEXT,
        mission_name   TEXT,
        bbox           JSONB,
        channels       TEXT[]      NOT NULL DEFAULT '{}',
        all_channels   BOOLEAN     NOT NULL DEFAULT false,
        status         TEXT        NOT NULL DEFAULT 'recording',
        done_until     TIMESTAMPTZ NOT NULL,
        events         INTEGER     NOT NULL DEFAULT 0,
        bytes          BIGINT      NOT NULL DEFAULT 0,
        failures       INTEGER     NOT NULL DEFAULT 0,
        error          TEXT,
        claimed_until  TIMESTAMPTZ,
        expires_at     TIMESTAMPTZ
    )`,
    // Saved recordings are kept until deleted (the first v2 builds expired them after 14 days).
    sql`ALTER TABLE replay_recording ALTER COLUMN expires_at DROP NOT NULL`,
    sql`UPDATE replay_recording SET expires_at = NULL WHERE expires_at IS NOT NULL`,
    sql`CREATE INDEX IF NOT EXISTS replay_recording_status ON replay_recording (status, done_until)`,
    sql`CREATE TABLE IF NOT EXISTS replay_recording_part (
        recording   BIGINT      NOT NULL REFERENCES replay_recording (id) ON DELETE CASCADE,
        seq         INTEGER     NOT NULL,
        kind        TEXT        NOT NULL,
        part_start  TIMESTAMPTZ,
        events      INTEGER     NOT NULL,
        data        BYTEA       NOT NULL,
        PRIMARY KEY (recording, seq)
    )`,
];

/** Owner of recordings imported from Replay v1: no real user, so only administrators see them. */
export const V1_OWNER = 'replay-v1';
/** v1 rows read per database query while importing. */
const V1_BATCH = 5000;
/** Most rows one v1 file conversion takes (the whole file is sent in one request). */
const V1_MAX_ROWS = 200_000;

const SETUP_V1_IMPORT = sql`CREATE TABLE IF NOT EXISTS replay_v1_import (
    event_id     INTEGER     PRIMARY KEY,
    recording    BIGINT      REFERENCES replay_recording (id) ON DELETE SET NULL,
    imported_at  TIMESTAMPTZ NOT NULL DEFAULT now()
)`;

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
            throw new Err(403, null, 'Only an administrator can replay another user\'s Features');
        }
        return email;
    }
    return requested === undefined || requested === '' ? undefined : requested;
}

export type RecordingScope = 'channels' | 'mission';

/** Check a new recording's name and window; throws a 400 when it is unusable. */
export function parseRecording(body: { name: string; start: string; end: string }, now: number): { name: string; start: Date; end: Date } {
    // Control characters (new lines, tabs) become spaces.
    const name = Array.from(body.name, (ch) => {
        const code = ch.charCodeAt(0);
        return code < 32 || code === 127 ? ' ' : ch;
    }).join('').replace(/ {2,}/g, ' ').trim();
    if (!name) throw new Err(400, null, 'Give the recording a name');
    if (name.length > 120) throw new Err(400, null, 'The name may be at most 120 characters');
    const start = new Date(body.start);
    const end = new Date(body.end);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) throw new Err(400, null, 'Start and end must be dates and times');
    if (end.getTime() <= start.getTime()) throw new Err(400, null, 'The end must be after the start');
    if (end.getTime() - start.getTime() > MAX_RECORDING_MS) throw new Err(400, null, 'A recording may be at most 7 days long');
    if (end.getTime() > now + MAX_AHEAD_MS) throw new Err(400, null, 'A recording may end at most 7 days from now');
    return { name, start, end };
}

/** The next hour to copy, or undefined when the recording is complete or the hour is not over yet. */
export function nextStep(doneUntil: number, end: number, now: number): { start: number; end: number } | undefined {
    if (doneUntil >= end) return undefined;
    const stepEnd = Math.min(doneUntil + CHUNK_MS, end);
    if (stepEnd > now - SETTLE_MS) return undefined;
    return { start: doneUntil, end: stepEnd };
}

export type RecordingAccess = {
    owner: string;
    scope: string;
    channels: string[];
    all_channels: boolean;
};

export type Viewer = {
    email: string;
    cloudAdmin: boolean;
    takAdmin: boolean;
    channels: Set<string>;
};

/**
 * Whether a viewer may open a recording. `missionOk` = the viewer can open the recording's
 * Data Sync on the TAK Server (only asked for Data Sync recordings).
 */
export function canView(rec: RecordingAccess, viewer: Viewer, missionOk: boolean): boolean {
    if (rec.owner === viewer.email || viewer.cloudAdmin) return true;
    if (rec.scope === 'mission') return missionOk;
    if (rec.all_channels) return viewer.takAdmin;
    return rec.channels.every((c) => viewer.channels.has(c));
}

/** Only the recorder and CloudTAK administrators rename or delete a recording. */
export function canChange(rec: { owner: string }, viewer: { email: string; cloudAdmin: boolean }): boolean {
    return rec.owner === viewer.email || viewer.cloudAdmin;
}

/** Report uids that belong to a Data Sync: its contents now plus anything added or removed in the window. */
export function missionUids(mission: { uids?: unknown[] }, changes: Array<{ contentUid?: string }>): Set<string> {
    const out = new Set<string>();
    for (const u of mission.uids ?? []) {
        if (typeof u === 'string') out.add(u);
        else if (u && typeof u === 'object' && typeof (u as { data?: unknown }).data === 'string') out.add((u as { data: string }).data);
    }
    for (const c of changes) if (typeof c.contentUid === 'string' && c.contentUid) out.add(c.contentUid);
    return out;
}

/** A report's uid as the player reads it (feature id, else properties.id). */
export function featureUid(f: { id?: unknown; properties?: Record<string, unknown> | null }): string | undefined {
    if (typeof f.id === 'string' && f.id) return f.id;
    if (typeof f.id === 'number') return String(f.id);
    const p = f.properties?.id;
    return typeof p === 'string' && p ? p : undefined;
}
// </pure-helpers>

/** A Replay v1 row: raw CoT, when it was recorded, and 'removed' for a deleted drawn feature. */
type V1Row = { uid: string; recorded_at: string; cot_xml: string; kind?: string };

type V1Feature = { id: string; properties: Record<string, unknown>; geometry: unknown };

type Converted = {
    name: string;
    start: string;
    end: string;
    tak: V1Feature[];
    removals: Array<{ uid: string; t: string }>;
    skipped: number;
};

/**
 * One Replay v1 row as the v2 player draws it. The CoT is placed at the time it was
 * recorded (v1's playback clock) and keeps its own stale period. Undefined = unreadable.
 */
async function v1Item(row: V1Row): Promise<{ t: number; feature?: V1Feature; removal?: { uid: string; t: string } } | undefined> {
    const t = Date.parse(String(row.recorded_at));
    if (Number.isNaN(t) || typeof row.uid !== 'string') return undefined;
    const at = new Date(t).toISOString();
    if (row.kind === 'removed') return { t, removal: { uid: row.uid, t: at } };
    try {
        const feat = await CoTParser.to_geojson(CoTParser.from_xml(String(row.cot_xml)));
        const p: Record<string, unknown> = { ...(feat.properties as Record<string, unknown>) };
        const cotTime = typeof p.time === 'string' ? Date.parse(p.time) : NaN;
        const cotStale = typeof p.stale === 'string' ? Date.parse(p.stale) : NaN;
        const staleMs = !Number.isNaN(cotTime) && !Number.isNaN(cotStale) && cotStale > cotTime ? cotStale - cotTime : 5 * 60_000;
        p.time = at;
        p.start = at;
        p.stale = new Date(t + staleMs).toISOString();
        return { t, feature: { id: row.uid, properties: p, geometry: feat.geometry } };
    } catch {
        return undefined;
    }
}

/** Replay v1 rows (a v1 export file) to what the v2 player draws. Unreadable rows are skipped and counted. */
export async function convertV1(name: string, input: V1Row[]): Promise<Converted> {
    if (input.length > V1_MAX_ROWS) throw new Err(400, null, `A recording may have at most ${String(V1_MAX_ROWS)} rows`);
    const out: Converted = { name, start: '', end: '', tak: [], removals: [], skipped: 0 };
    let start = Infinity;
    let end = -Infinity;
    for (const row of input) {
        const item = await v1Item(row);
        if (!item) { out.skipped++; continue; }
        start = Math.min(start, item.t);
        end = Math.max(end, item.t);
        if (item.removal) out.removals.push(item.removal);
        if (item.feature) out.tak.push(item.feature);
    }
    if (!Number.isFinite(start)) throw new Err(400, null, 'This recording is empty');
    out.start = new Date(start).toISOString();
    out.end = new Date(Math.max(end, start + 1000)).toISOString();
    return out;
}

/** Most drawn-shape changes one load returns. */
const MAX_SHAPE_ROWS = 200_000;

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

type TakApi = Awaited<ReturnType<TAKServerControl['withAuth']>>;

/** A TAK Server client that acts with this CloudTAK user's own certificate. */
async function takAs(config: ConfigStateless, email: string): Promise<TakApi> {
    const profile = await authenticatedProfile(config, email);
    return await new TAKServerControl(config).withAuth(profile.auth);
}

/** The channels a TAK user is in, and whether the TAK Server treats them as an administrator. */
async function takIdentity(api: TakApi): Promise<{ channels: string[]; takAdmin: boolean }> {
    const groups = await api.Group.list({ useCache: true });
    const channels = [...new Set(groups.data.map((g) => g.name))].sort();
    let takAdmin = false;
    try {
        const res: unknown = await api.fetch(new URL('/Marti/api/util/isAdmin', api.url), { method: 'GET' });
        takAdmin = res === true || res === 'true';
    } catch {
        takAdmin = false;
    }
    return { channels, takAdmin };
}

const viewerCache = new Map<string, { at: number; viewer: Viewer }>();
const missionCache = new Map<string, { at: number; ok: boolean }>();

async function viewerFor(config: ConfigStateless, email: string, cloudAdmin: boolean): Promise<Viewer> {
    const hit = viewerCache.get(email);
    if (hit && Date.now() - hit.at < VIEWER_CACHE_MS) return { ...hit.viewer, cloudAdmin };
    let viewer: Viewer = { email, cloudAdmin, takAdmin: false, channels: new Set() };
    try {
        const id = await takIdentity(await takAs(config, email));
        viewer = { email, cloudAdmin, takAdmin: id.takAdmin, channels: new Set(id.channels) };
    } catch {
        // No TAK certificate or TAK Server unreachable: only own recordings (and all, for CloudTAK admins).
    }
    viewerCache.set(email, { at: Date.now(), viewer });
    return viewer;
}

/** Whether this user can open a Data Sync on the TAK Server (cached for a minute). */
async function missionOk(config: ConfigStateless, email: string, guid: string): Promise<boolean> {
    const key = `${email}|${guid}`;
    const hit = missionCache.get(key);
    if (hit && Date.now() - hit.at < VIEWER_CACHE_MS) return hit.ok;
    let ok = false;
    try {
        await (await takAs(config, email)).Mission.get(guid, {});
        ok = true;
    } catch {
        ok = false;
    }
    missionCache.set(key, { at: Date.now(), ok });
    return ok;
}

type RecordingRow = {
    id: number;
    name: string;
    owner: string;
    created_at: string;
    start_at: string;
    end_at: string;
    scope: string;
    mission_guid: string | null;
    mission_name: string | null;
    bbox: [number, number, number, number] | null;
    channels: string[];
    all_channels: boolean;
    status: string;
    done_until: string;
    events: number;
    bytes: string;
    failures: number;
    error: string | null;
    expires_at: string | null;
};

const RECORDING_COLS = sql`id::int AS id, name, owner, created_at::text AS created_at, start_at::text AS start_at,
    end_at::text AS end_at, scope, mission_guid, mission_name, bbox, channels, all_channels, status,
    done_until::text AS done_until, events, bytes::text AS bytes, failures, error, expires_at::text AS expires_at`;

async function setupRecordings(config: ConfigStateless): Promise<boolean> {
    try {
        for (const statement of SETUP_RECORDINGS) await config.pg.execute(statement);
        return true;
    } catch (err) {
        console.error('error - [replay] recordings setup failed:', err instanceof Error ? err.message : String(err));
        return false;
    }
}

/** One Features owner's drawn-shape history for a window: the state at `start` plus every change to `end`. */
async function shapeWindow(config: ConfigStateless, owner: string, start: Date, end: Date, bbox: [number, number, number, number] | null): Promise<{ initial: ShapeRow[]; changes: ShapeRow[] }> {
    const cols = sql`id::text AS id, username, feature_id, op, changed_at::text AS changed_at, path, deleted, properties, ST_AsGeoJSON(geometry)::json AS geometry`;
    const inBox = (col: ReturnType<typeof sql>) => bbox === null ? sql`` : sql`AND (${col} IS NULL OR ${col} && ST_MakeEnvelope(${bbox[0]}, ${bbox[1]}, ${bbox[2]}, ${bbox[3]}, 4326))`;
    const initial = await rows<ShapeRow>(config, sql`
        SELECT ${cols} FROM replay_shape_history WHERE id IN (
            SELECT id FROM (
                SELECT DISTINCT ON (feature_id) id, op, geometry
                FROM replay_shape_history
                WHERE changed_at <= ${start.toISOString()}::timestamptz AND username = ${owner}
                ORDER BY feature_id, changed_at DESC, id DESC
            ) last
            WHERE last.op NOT IN ('delete', 'purge') ${inBox(sql`last.geometry`)}
        )
        ORDER BY id
    `);
    const changes = await rows<ShapeRow>(config, sql`
        SELECT ${cols} FROM replay_shape_history
        WHERE changed_at > ${start.toISOString()}::timestamptz AND changed_at <= ${end.toISOString()}::timestamptz
          AND username = ${owner} ${inBox(sql`geometry`)}
        ORDER BY id
        LIMIT ${MAX_SHAPE_ROWS}
    `);
    return { initial, changes };
}

/** Claim one recording that has an hour ready to copy (or is ready to finish). */
async function claimRecording(config: ConfigStateless): Promise<RecordingRow | undefined> {
    const found = await rows<RecordingRow>(config, sql`
        UPDATE replay_recording SET claimed_until = now() + interval '5 minutes'
        WHERE id = (
            SELECT id FROM replay_recording
            WHERE status = 'recording'
              AND (claimed_until IS NULL OR claimed_until < now())
              AND LEAST(done_until + make_interval(secs => ${CHUNK_MS / 1000}), end_at) <= now() - make_interval(secs => ${SETTLE_MS / 1000})
            ORDER BY done_until
            LIMIT 1
            FOR UPDATE SKIP LOCKED
        )
        RETURNING ${RECORDING_COLS}
    `);
    return found[0];
}

async function finishRecording(config: ConfigStateless, rec: RecordingRow): Promise<void> {
    const shapes = await shapeWindow(config, rec.owner, new Date(rec.start_at), new Date(rec.end_at), rec.bbox);
    const n = shapes.initial.length + shapes.changes.length;
    const data = gzipSync(Buffer.from(JSON.stringify(shapes)));
    await config.pg.transaction(async (tx) => {
        await tx.execute(sql`
            INSERT INTO replay_recording_part (recording, seq, kind, part_start, events, data)
            VALUES (${rec.id}, (SELECT COALESCE(max(seq), 0) + 1 FROM replay_recording_part WHERE recording = ${rec.id}),
                    'shapes', NULL, ${n}, ${data})
        `);
        await tx.execute(sql`
            UPDATE replay_recording SET status = 'ready', bytes = bytes + ${data.length}, failures = 0, error = NULL, claimed_until = NULL
            WHERE id = ${rec.id}
        `);
    });
}

/** Copy the next hour of one claimed recording from the TAK Server, or finish it. */
async function copyStep(config: ConfigStateless, rec: RecordingRow): Promise<void> {
    try {
        const doneUntil = Date.parse(rec.done_until);
        const end = Date.parse(rec.end_at);
        const next = nextStep(doneUntil, end, Date.now());
        if (!next) {
            if (doneUntil >= end) await finishRecording(config, rec);
            else await config.pg.execute(sql`UPDATE replay_recording SET claimed_until = NULL WHERE id = ${rec.id}`);
            return;
        }

        const api = await takAs(config, rec.owner);
        // TAK Server includes both ends of the window; stop 1 ms short so hours don't overlap.
        let feats = await api.Query.saFeats({
            start: new Date(next.start).toISOString(),
            end: new Date(next.end - 1).toISOString(),
            bbox: rec.bbox ?? undefined,
            filtered: false,
        });
        if (rec.scope === 'mission' && rec.mission_guid) {
            const mission = await api.Mission.get(rec.mission_guid, {});
            const changes = await api.Mission.changes(rec.mission_guid, {
                start: new Date(next.start).toISOString(),
                end: new Date(next.end).toISOString(),
            });
            const uids = missionUids(mission as { uids?: unknown[] }, (changes.data ?? []) as Array<{ contentUid?: string }>);
            feats = feats.filter((f) => {
                const uid = featureUid(f as { id?: unknown; properties?: Record<string, unknown> | null });
                return uid !== undefined && uids.has(uid);
            });
        }

        const data = gzipSync(Buffer.from(JSON.stringify(feats)));
        await config.pg.transaction(async (tx) => {
            await tx.execute(sql`
                INSERT INTO replay_recording_part (recording, seq, kind, part_start, events, data)
                VALUES (${rec.id}, (SELECT COALESCE(max(seq), 0) + 1 FROM replay_recording_part WHERE recording = ${rec.id}),
                        'tak', ${new Date(next.start).toISOString()}::timestamptz, ${feats.length}, ${data})
            `);
            await tx.execute(sql`
                UPDATE replay_recording
                SET done_until = ${new Date(next.end).toISOString()}::timestamptz, events = events + ${feats.length},
                    bytes = bytes + ${data.length}, failures = 0, error = NULL, claimed_until = NULL
                WHERE id = ${rec.id}
            `);
        });
    } catch (err) {
        const message = (err instanceof Error ? err.message : String(err)).slice(0, 500);
        console.error(`error - [replay] recording ${String(rec.id)} copy failed:`, message);
        await config.pg.execute(sql`
            UPDATE replay_recording
            SET failures = failures + 1, error = ${message},
                status = CASE WHEN failures + 1 >= ${MAX_FAILURES} THEN 'failed' ELSE status END,
                claimed_until = now() + interval '1 minute'
            WHERE id = ${rec.id}
        `);
    }
}

let recorderBusy = false;

/** One recorder run: copy up to STEPS_PER_RUN ready hours, oldest first. */
export async function runRecorder(config: ConfigStateless): Promise<void> {
    if (recorderBusy) return;
    recorderBusy = true;
    try {
        for (let i = 0; i < STEPS_PER_RUN; i++) {
            const rec = await claimRecording(config);
            if (!rec) break;
            await copyStep(config, rec);
        }
    } finally {
        recorderBusy = false;
    }
}

/** Name of a recording imported from Replay v1 (at most 120 characters, like any recording). */
export function v1Name(name: string): string {
    const suffix = ' (Replay v1)';
    return `${name.trim().slice(0, 120 - suffix.length) || 'Recording'}${suffix}`;
}

type V1Batch = { id: string } & V1Row;

/**
 * Copy one v1 recording into a saved recording, an hour per part (one more part holds the
 * items removed during it). Runs in one transaction, so a failure leaves nothing behind.
 * Returns undefined when another API process already copied it.
 */
async function importOneV1(config: ConfigStateless, ev: { id: number; name: string }): Promise<{ recording: number; events: number; skipped: number } | undefined> {
    return await config.pg.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('cloudtak-replay-v1-import'))`);
        const done = await tx.execute(sql`SELECT 1 FROM replay_v1_import WHERE event_id = ${ev.id}`) as unknown as unknown[];
        if (done.length) return undefined;

        const created = await tx.execute(sql`
            INSERT INTO replay_recording (name, owner, start_at, end_at, scope, channels, all_channels, status, done_until)
            VALUES (${v1Name(ev.name)}, ${V1_OWNER}, now(), now(), 'channels', '{}', true, 'ready', now())
            RETURNING id::int AS id
        `) as unknown as Array<{ id: number }>;
        const recording = created[0].id;

        let seq = 0;
        let events = 0;
        let bytes = 0;
        let skipped = 0;
        let first = Infinity;
        let last = -Infinity;
        let hour: number | undefined;
        let feats: V1Feature[] = [];
        const removals: Array<{ uid: string; t: string }> = [];

        const addPart = async (kind: string, partStart: number | null, n: number, body: unknown): Promise<void> => {
            const data = gzipSync(Buffer.from(JSON.stringify(body)));
            seq++;
            bytes += data.length;
            await tx.execute(sql`
                INSERT INTO replay_recording_part (recording, seq, kind, part_start, events, data)
                VALUES (${recording}, ${seq}, ${kind}, ${partStart === null ? null : new Date(partStart).toISOString()}::timestamptz, ${n}, ${data})
            `);
        };
        const flush = async (): Promise<void> => {
            if (hour !== undefined && feats.length) {
                await addPart('tak', hour, feats.length, feats);
                events += feats.length;
            }
            feats = [];
        };

        let after: { t: string; id: string } | undefined;
        for (;;) {
            const batch = await tx.execute(sql`
                SELECT id::text AS id, uid, recorded_at::text AS recorded_at, cot_xml, kind
                FROM replay_cot
                WHERE event = ${ev.id}
                  ${after === undefined ? sql`` : sql`AND (recorded_at, id) > (${after.t}::timestamptz, ${after.id}::bigint)`}
                ORDER BY recorded_at, id
                LIMIT ${V1_BATCH}
            `) as unknown as V1Batch[];
            for (const row of batch) {
                const item = await v1Item(row);
                if (!item) { skipped++; continue; }
                first = Math.min(first, item.t);
                last = Math.max(last, item.t);
                if (item.removal) removals.push(item.removal);
                if (!item.feature) continue;
                const h = Math.floor(item.t / CHUNK_MS) * CHUNK_MS;
                if (h !== hour) {
                    await flush();
                    hour = h;
                }
                feats.push(item.feature);
            }
            if (batch.length < V1_BATCH) break;
            const end = batch[batch.length - 1];
            after = { t: end.recorded_at, id: end.id };
        }
        await flush();
        if (removals.length) await addPart('removals', null, removals.length, removals);

        if (Number.isFinite(first)) {
            const end = new Date(Math.max(last, first + 1000)).toISOString();
            await tx.execute(sql`
                UPDATE replay_recording
                SET start_at = ${new Date(first).toISOString()}::timestamptz, end_at = ${end}::timestamptz,
                    done_until = ${end}::timestamptz, events = ${events}, bytes = ${bytes}
                WHERE id = ${recording}
            `);
        } else if (skipped) {
            await tx.execute(sql`
                UPDATE replay_recording
                SET status = 'failed', error = ${`None of its ${String(skipped)} rows could be read`}
                WHERE id = ${recording}
            `);
        } else {
            // An empty v1 recording: nothing to keep, nothing to show.
            await tx.execute(sql`DELETE FROM replay_recording WHERE id = ${recording}`);
            await tx.execute(sql`INSERT INTO replay_v1_import (event_id, recording) VALUES (${ev.id}, NULL)`);
            return { recording: 0, events: 0, skipped: 0 };
        }
        await tx.execute(sql`INSERT INTO replay_v1_import (event_id, recording) VALUES (${ev.id}, ${recording})`);
        return { recording, events, skipped };
    });
}

/**
 * Copy every Replay v1 recording not copied yet into saved recordings. Does nothing when
 * the v1 tables are not there. A recording that cannot be copied shows as a failed saved
 * recording with the reason, and is not tried again.
 */
export async function importV1(config: ConfigStateless): Promise<{ imported: number; failed: number }> {
    const found = await rows<{ ok: boolean }>(config, sql`SELECT to_regclass('replay_events') IS NOT NULL AND to_regclass('replay_cot') IS NOT NULL AS ok`);
    if (!found[0]?.ok) return { imported: 0, failed: 0 };
    await config.pg.execute(SETUP_V1_IMPORT);
    const todo = await rows<{ id: number; name: string }>(config, sql`
        SELECT e.id::int AS id, e.name FROM replay_events e
        WHERE NOT EXISTS (SELECT 1 FROM replay_v1_import i WHERE i.event_id = e.id)
        ORDER BY e.id
    `);
    let imported = 0;
    let failed = 0;
    for (const ev of todo) {
        try {
            const res = await importOneV1(config, ev);
            if (!res) continue;
            if (!res.recording) {
                console.log(`ok - [replay] Replay v1 recording "${ev.name}" is empty: nothing copied`);
                continue;
            }
            imported++;
            if (!res.events) console.error(`error - [replay] Replay v1 recording "${ev.name}": none of its ${String(res.skipped)} row(s) could be read (listed as failed in saved replays)`);
            else console.log(`ok - [replay] Replay v1 recording "${ev.name}" copied to saved replays: ${String(res.events)} report(s)${res.skipped ? `, ${String(res.skipped)} unreadable row(s) skipped` : ''}`);
        } catch (err) {
            failed++;
            const message = (err instanceof Error ? err.message : String(err)).slice(0, 500);
            console.error(`error - [replay] Replay v1 recording "${ev.name}" could not be copied:`, message);
            await config.pg.transaction(async (tx) => {
                const made = await tx.execute(sql`
                    INSERT INTO replay_recording (name, owner, start_at, end_at, scope, channels, all_channels, status, done_until, error)
                    VALUES (${v1Name(ev.name)}, ${V1_OWNER}, now(), now(), 'channels', '{}', true, 'failed', now(),
                            ${`Could not be copied from Replay v1: ${message}`})
                    RETURNING id::int AS id
                `) as unknown as Array<{ id: number }>;
                await tx.execute(sql`INSERT INTO replay_v1_import (event_id, recording) VALUES (${ev.id}, ${made[0].id}) ON CONFLICT (event_id) DO NOTHING`);
            });
        }
    }
    return { imported, failed };
}

async function getRecording(config: ConfigStateless, id: number): Promise<RecordingRow> {
    const found = await rows<RecordingRow>(config, sql`SELECT ${RECORDING_COLS} FROM replay_recording WHERE id = ${id}`);
    if (!found.length) throw new Err(404, null, 'Recording not found');
    return found[0];
}

async function allowed(config: ConfigStateless, rec: RecordingRow, viewer: Viewer): Promise<boolean> {
    const ok = rec.scope === 'mission' && rec.mission_guid && rec.owner !== viewer.email && !viewer.cloudAdmin
        ? await missionOk(config, viewer.email, rec.mission_guid)
        : false;
    return canView(rec, viewer, ok);
}

const Recording = Type.Object({
    id: Type.Integer(),
    name: Type.String(),
    owner: Type.String(),
    created_at: Type.String(),
    start: Type.String(),
    end: Type.String(),
    scope: Type.String(),
    mission_name: Type.Union([Type.String(), Type.Null()]),
    area: Type.Boolean(),
    all_channels: Type.Boolean(),
    channels: Type.Array(Type.String()),
    status: Type.String(),
    done_until: Type.String(),
    events: Type.Integer(),
    bytes: Type.Integer(),
    error: Type.Union([Type.String(), Type.Null()]),
    can_change: Type.Boolean(),
});

function recordingOut(rec: RecordingRow, viewer: Viewer): Static<typeof Recording> {
    return {
        id: rec.id,
        name: rec.name,
        owner: rec.owner,
        created_at: rec.created_at,
        start: rec.start_at,
        end: rec.end_at,
        scope: rec.scope,
        mission_name: rec.mission_name,
        area: rec.bbox !== null,
        all_channels: rec.all_channels,
        channels: rec.channels,
        status: rec.status,
        done_until: rec.done_until,
        events: rec.events,
        bytes: Number(rec.bytes),
        error: rec.error,
        can_change: canChange(rec, viewer),
    };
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

    const recordings = await setupRecordings(config);
    if (recordings) {
        const recorder = setInterval(() => {
            runRecorder(config).catch((err: unknown) => {
                console.error('error - [replay] recorder failed:', err instanceof Error ? err.message : String(err));
            });
        }, RECORDER_EVERY_MS);
        recorder.unref();

        // In the background: a large v1 recording must not hold up CloudTAK's start.
        importV1(config).catch((err: unknown) => {
            console.error('error - [replay] Replay v1 import failed:', err instanceof Error ? err.message : String(err));
        });
    }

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
            recordings: Type.Boolean(),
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
                recordings,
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
        res: Type.Object({
            name: Type.String(),
            start: Type.String(),
            end: Type.String(),
            tak: Type.Array(Type.Object({ id: Type.String(), properties: Type.Record(Type.String(), Type.Unknown()), geometry: Type.Unknown() })),
            removals: Type.Array(Type.Object({ uid: Type.String(), t: Type.String() })),
            skipped: Type.Integer(),
        }),
        security: Auth.security({ token: true }),
    }, async (req, res) => {
        try {
            await Auth.as_user(config, req);
            res.json(await convertV1(req.body.event.name, req.body.cots));
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.get('/replay/mission-uids', {
        name: 'Replay Data Sync Contents',
        group: 'Replay',
        description: 'Uids of the reports that belong to a Data Sync in a window (its contents plus anything added or removed then), so the panel can play one Data Sync',
        query: Type.Object({
            guid: Type.String({ description: 'Data Sync guid' }),
            start: Type.String({ description: 'ISO 8601 start of the window' }),
            end: Type.String({ description: 'ISO 8601 end of the window' }),
        }),
        res: Type.Object({ uids: Type.Array(Type.String()) }),
        security: Auth.security({ token: true }),
    }, async (req, res) => {
        try {
            const user = await Auth.as_user(config, req);
            const { start, end } = parseWindow(req.query.start, req.query.end);
            let api: TakApi;
            try {
                api = await takAs(config, user.email);
            } catch {
                throw new Err(400, null, 'Your CloudTAK account has no TAK Server certificate yet: log out and in again');
            }
            let mission: unknown;
            try {
                mission = await api.Mission.get(req.query.guid, {});
            } catch {
                throw new Err(400, null, 'You cannot open that Data Sync');
            }
            const changes = await api.Mission.changes(req.query.guid, {
                start: start.toISOString(),
                end: end.toISOString(),
            });
            const uids = missionUids(mission as { uids?: unknown[] }, (changes.data ?? []) as Array<{ contentUid?: string }>);
            res.json({ uids: Array.from(uids) });
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.get('/replay/recordings', {
        name: 'Replay Recordings',
        group: 'Replay',
        description: 'Recordings this user may open, newest first',
        res: Type.Object({ items: Type.Array(Recording) }),
        security: Auth.security({ token: true }),
    }, async (req, res) => {
        try {
            const user = await Auth.as_user(config, req);
            const viewer = await viewerFor(config, user.email, user.is_admin());
            const all = await rows<RecordingRow>(config, sql`SELECT ${RECORDING_COLS} FROM replay_recording ORDER BY created_at DESC, id DESC`);
            const items: Array<Static<typeof Recording>> = [];
            for (const rec of all) {
                if (await allowed(config, rec, viewer)) items.push(recordingOut(rec, viewer));
            }
            res.json({ items });
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.post('/replay/recordings', {
        name: 'Create Replay Recording',
        group: 'Replay',
        description: 'Record a window from the TAK Server: everything the user\'s channels see, or one Data Sync',
        body: Type.Object({
            name: Type.String(),
            start: Type.String({ description: 'ISO 8601 start' }),
            end: Type.String({ description: 'ISO 8601 end (may be in the future: the recording fills as time passes)' }),
            scope: Type.Union([Type.Literal('channels'), Type.Literal('mission')]),
            mission: Type.Optional(Type.Object({ guid: Type.String(), name: Type.String() })),
            bbox: Type.Optional(Type.String({ description: 'minLon,minLat,maxLon,maxLat; omit for everywhere' })),
        }),
        res: Recording,
        security: Auth.security({ token: true }),
    }, async (req, res) => {
        try {
            const user = await Auth.as_user(config, req);
            if (!recordings) throw new Err(503, null, 'Recordings are not available: see the CloudTAK API log');
            const { name, start, end } = parseRecording(req.body, Date.now());
            const bbox = parseBbox(req.body.bbox);
            if (req.body.scope === 'mission' && !req.body.mission) throw new Err(400, null, 'Pick a Data Sync');

            const open = await rows<{ n: number }>(config, sql`SELECT count(*)::int AS n FROM replay_recording WHERE owner = ${user.email} AND status = 'recording'`);
            if (open[0].n >= MAX_OPEN_RECORDINGS) throw new Err(400, null, `You can have at most ${String(MAX_OPEN_RECORDINGS)} recordings still filling`);

            let api: TakApi;
            try {
                api = await takAs(config, user.email);
            } catch {
                throw new Err(400, null, 'Your CloudTAK account has no TAK Server certificate yet: log out and in again');
            }
            const id = await takIdentity(api);
            let mission: { guid: string; name: string } | null = null;
            if (req.body.scope === 'mission' && req.body.mission) {
                try {
                    await api.Mission.get(req.body.mission.guid, {});
                } catch {
                    throw new Err(400, null, 'You cannot open that Data Sync');
                }
                mission = req.body.mission;
            }

            const created = await rows<RecordingRow>(config, sql`
                INSERT INTO replay_recording (name, owner, start_at, end_at, scope, mission_guid, mission_name, bbox,
                                              channels, all_channels, done_until, expires_at)
                VALUES (${name}, ${user.email}, ${start.toISOString()}::timestamptz, ${end.toISOString()}::timestamptz,
                        ${req.body.scope}, ${mission?.guid ?? null}, ${mission?.name ?? null},
                        ${bbox ? JSON.stringify(bbox) : null}::text::jsonb,
                        ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(id.channels)}::text::jsonb)), ${id.takAdmin}, ${start.toISOString()}::timestamptz,
                        NULL)
                RETURNING ${RECORDING_COLS}
            `);
            res.json(recordingOut(created[0], await viewerFor(config, user.email, user.is_admin())));
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.patch('/replay/recordings/:id', {
        name: 'Rename Replay Recording',
        group: 'Replay',
        description: 'The recorder or a CloudTAK administrator: rename a recording',
        params: Type.Object({ id: Type.Integer() }),
        body: Type.Object({ name: Type.String() }),
        res: Recording,
        security: Auth.security({ token: true }),
    }, async (req, res) => {
        try {
            const user = await Auth.as_user(config, req);
            const viewer = await viewerFor(config, user.email, user.is_admin());
            const rec = await getRecording(config, req.params.id);
            if (!canChange(rec, viewer)) throw new Err(403, null, 'Only the person who recorded it or an administrator can rename it');
            const { name } = parseRecording({ name: req.body.name, start: rec.start_at, end: rec.end_at }, Date.parse(rec.end_at));
            const updated = await rows<RecordingRow>(config, sql`UPDATE replay_recording SET name = ${name} WHERE id = ${rec.id} RETURNING ${RECORDING_COLS}`);
            res.json(recordingOut(updated[0], viewer));
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.delete('/replay/recordings/:id', {
        name: 'Delete Replay Recording',
        group: 'Replay',
        description: 'The recorder or a CloudTAK administrator: delete a recording',
        params: Type.Object({ id: Type.Integer() }),
        res: Type.Object({ status: Type.Integer(), message: Type.String() }),
        security: Auth.security({ token: true }),
    }, async (req, res) => {
        try {
            const user = await Auth.as_user(config, req);
            const viewer = await viewerFor(config, user.email, user.is_admin());
            const rec = await getRecording(config, req.params.id);
            if (!canChange(rec, viewer)) throw new Err(403, null, 'Only the person who recorded it or an administrator can delete it');
            await config.pg.execute(sql`DELETE FROM replay_recording WHERE id = ${rec.id}`);
            res.json({ status: 200, message: 'Recording deleted' });
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.get('/replay/recordings/:id/parts', {
        name: 'Replay Recording Parts',
        group: 'Replay',
        description: 'The stored parts of a recording (one per hour, plus Features)',
        params: Type.Object({ id: Type.Integer() }),
        res: Type.Object({
            recording: Recording,
            parts: Type.Array(Type.Object({ seq: Type.Integer(), kind: Type.String(), events: Type.Integer() })),
        }),
        security: Auth.security({ token: true }),
    }, async (req, res) => {
        try {
            const user = await Auth.as_user(config, req);
            const viewer = await viewerFor(config, user.email, user.is_admin());
            const rec = await getRecording(config, req.params.id);
            if (!await allowed(config, rec, viewer)) throw new Err(404, null, 'Recording not found');
            const parts = await rows<{ seq: number; kind: string; events: number }>(config, sql`
                SELECT seq, kind, events FROM replay_recording_part WHERE recording = ${rec.id} ORDER BY seq
            `);
            res.json({ recording: recordingOut(rec, viewer), parts });
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.get('/replay/recordings/:id/parts/:seq', {
        name: 'Replay Recording Part',
        group: 'Replay',
        description: 'One stored part: TAK Server reports for an hour, the recorder\'s Features, or (Replay v1 imports) items removed',
        params: Type.Object({ id: Type.Integer(), seq: Type.Integer() }),
        res: Type.Object({
            kind: Type.String(),
            tak: Type.Optional(Type.Array(Type.Unknown())),
            initial: Type.Optional(Type.Array(ShapeChange)),
            changes: Type.Optional(Type.Array(ShapeChange)),
            removals: Type.Optional(Type.Array(Type.Object({ uid: Type.String(), t: Type.String() }))),
        }),
        security: Auth.security({ token: true }),
    }, async (req, res) => {
        try {
            const user = await Auth.as_user(config, req);
            const viewer = await viewerFor(config, user.email, user.is_admin());
            const rec = await getRecording(config, req.params.id);
            if (!await allowed(config, rec, viewer)) throw new Err(404, null, 'Recording not found');
            const part = await rows<{ kind: string; data: Buffer }>(config, sql`
                SELECT kind, data FROM replay_recording_part WHERE recording = ${rec.id} AND seq = ${req.params.seq}
            `);
            if (!part.length) throw new Err(404, null, 'Part not found');
            const body: unknown = JSON.parse(gunzipSync(part[0].data).toString('utf8'));
            if (part[0].kind === 'shapes') {
                const s = body as { initial: ShapeRow[]; changes: ShapeRow[] };
                res.json({ kind: 'shapes', initial: s.initial, changes: s.changes });
            } else if (part[0].kind === 'removals') {
                res.json({ kind: 'removals', removals: body as Array<{ uid: string; t: string }> });
            } else {
                res.json({ kind: 'tak', tak: body as unknown[] });
            }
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
