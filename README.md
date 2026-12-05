# CloudTAK Replay Plugin

Record and play back what was on the map in
[CloudTAK](https://github.com/dfpc-coe/CloudTAK) for incidents, training and
after-action review: units, aircraft (including ADS-B feeds), other tracks,
chat counts, and shapes, at any speed, saved under a name and downloadable as
KMZ, CSV or a Replay file.

**Minimum CloudTAK: v14.4.0** (no upper limit). Replay v2 is a plain CloudTAK
plugin: it changes no CloudTAK core file and needs **no setup on the TAK
Server or CloudTAK server** (no extra accounts, certificates, database logins
or settings). A daily [build check](.github/workflows/build-check.yml)
installs it into the minimum and the latest CloudTAK and runs CloudTAK's own
build gates plus Replay's tests.

## What Replay can record

Replay reads **TAK Server's own stored history**. TAK Server stores a CoT only
when it arrives through an input or data feed with **Archive** turned on (TAK
Server Web Admin, Inputs and Data Feeds). Data from an input or data feed with
Archive off is shown live but never stored, so Replay cannot record or play
it back. Most inputs have Archive on by default. If something is missing from
a recording, check that its feed has Archive on.

Archive is set per input or data feed, not per channel: one channel can carry
archived and unarchived traffic side by side.

## How it works

- **Play.** Pick a date, a From and a To time, and what to show:
  - **Everything I can see**: every report TAK Server stored for your channels
    (all channels for a TAK Server administrator), or
  - **Data Sync: name**: only what belongs to that Data Sync.

  Press **Play**. The browser asks TAK Server for the window one hour at a
  time (with your own certificate) and starts playing as soon as the first
  hour is in; the rest keeps loading underneath. Anything from the last 180
  days (or however long your TAK Server keeps CoT) can be played this way.
- **Save** (optional). While a replay plays, give it a name (for example
  "1234 Elm Street Fire") and press **Save**. The CloudTAK server copies the
  same window from TAK Server into Replay's tables (compressed), so the saved
  replay stands on its own, even after TAK Server's retention deletes the
  original. **Saved replays are kept until someone deletes them.**
- **Who sees a saved replay.** The person who made it and CloudTAK
  administrators; a Data Sync recording: everyone who can open that Data Sync;
  any other recording: everyone who is in **every** channel the recorder was
  in. A recording made by a TAK Server administrator holds every channel, so
  only TAK Server administrators see it. Only the recorder and CloudTAK
  administrators rename or delete it.
- **Features drawn in CloudTAK and never shared** are not in TAK Server.
  Replay keeps their history itself: a database trigger on CloudTAK's saved
  features writes every create, edit, delete, restore and permanent delete
  into Replay's own table. A replay includes your own Features.
  The trigger never blocks a save: if anything in it fails, CloudTAK saves
  normally and only the history entry is skipped.
- **Playback happens only in the browser** of the person replaying, on
  Replay's own map layers (amber ring on every replayed item, dashed shape
  outlines, optional trails). Nothing is sent to TAK Server, other users or
  the user's saved features.

## Using it

Open **Replay** from the CloudTAK menu.

1. **Date**, **From**, **To** (a To time at or before From means the next
   day), **Show** (Everything I can see, or one Data Sync), then **Play**.
2. The player at the bottom of the map has play/pause, step, a time slider,
   speed (1x to 300x) and stop. In the panel you can switch categories on and
   off (aircraft, UAS, ground units, maritime, shapes and Features, other) and
   set the trail length.
3. To keep it: type a name and press **Save**. It shows under **Saved
   replays** as "Saving..." for a moment, then can be played.
4. **Download** while playing, or from a saved replay without playing it:
   KMZ (Google Earth time slider, ArcGIS, ATAK), CSV (one row per update or
   removal, UTC and local time, metric and imperial units) or a Replay file to
   open again later, named after the replay (`1234 Elm Street Fire.kmz`).
   In the KMZ, planes fly at their reported height; drones fly at their height
   above their lowest point in the replay (their takeoff, if the replay covers
   it) with a line down to the ground; ground units sit on the ground. Reports
   without a position are left out.
5. **Saved replays**: **Play**, **Download**, **Rename**, **Delete**.
6. **Close replay** takes the replay off the map.

- **Open a Replay file**: Replay v2 files, and v1 JSON export files (converted
  on the server, nothing stored). The file is only shown in that browser.
- **Replay v1 recordings** still stored on the server (from an earlier v1
  install) are listed for CloudTAK administrators only, because v1 recorded
  every channel together.

## Limits

- **No single-channel recording.** TAK Server stores which channels each CoT
  went to, but its history API never says so and cannot be asked for one
  channel, and Replay needs no setup on your server. For one team or
  incident, use a Data Sync and play or save that Data Sync. (A request to the TAK
  Server developers asks for a channel option in the history API.)
- Only data TAK Server archived (see "What Replay can record"), going back as
  far as TAK Server keeps CoT (its retention policy).
- One Play covers at most 24 hours and stops at 400,000 reports with a
  warning (the browser holds it all). One person can have 5 replays saving at
  once.
- Saved replays take space in CloudTAK's database (compressed, roughly 3 MB
  per 100,000 reports) until someone deletes them.
- Unshared Features have history only from the moment Replay v2 was
  installed. That history is kept 180 days by default; an administrator can
  change it (1 to 3650 days) with `PUT /api/replay/settings`
  `{"retention_days": N}`.

## Install: TAK Portal Marketplace

1. **Upgrading from Replay v1.x? Uninstall v1 first** in the marketplace. That
   runs v1's own remover, which takes its CloudTAK core patches back out.
   v1's recordings (`replay_events`, `replay_cot` tables) stay in the
   database and v2 lists them for administrators.
2. Install **Replay** from the marketplace. It uses the marketplace's normal
   copy step: `plugin/` goes to `app/plugins/replay/` and
   `server/plugin-replay.ts` to `api/stateless/routes/`; CloudTAK is then
   rebuilt. No other file is touched, and nothing from `test/` or
   `server/test/` is installed.
3. Reload CloudTAK in the browser. Replay creates its tables and trigger when
   the API starts.

Any `CLOUDTAK_Server_Mode` works (v1 needed `both`). TAK Server must offer its
CoT history API (`/Marti/api/cot/sa`); tested with TAK Server 5.7.

## Install by hand

```sh
cp -a plugin/. /path/to/CloudTAK/app/plugins/replay/
cp server/plugin-replay.ts /path/to/CloudTAK/api/stateless/routes/
cd /path/to/CloudTAK && docker compose up -d --build api
```

## Remove

Uninstall in the marketplace (or delete `app/plugins/replay/` and
`api/stateless/routes/plugin-replay.ts` and rebuild). Replay's database
trigger and tables stay, so a reinstall keeps the shape history. The trigger
stops recording by itself within 7 days of an uninstall: the server part
stamps a "still installed" time when the API starts and every 6 hours, and the
trigger records nothing once that stamp is older than 7 days. To remove
everything at once, run in CloudTAK's database:

```sql
DROP TRIGGER IF EXISTS replay_shape_capture ON profile_features;
DROP FUNCTION IF EXISTS replay_shape_capture();
DROP TABLE IF EXISTS replay_recording_part, replay_recording, replay_shape_history, replay_settings, replay_alive;
```

## Development

- `plugin/`: the web plugin (only CloudTAK imports: `std()` and
  `MenuTemplate`, plus the plugin API types). `plugin/lib/timeline.ts`,
  `export.ts` and `format.ts` are pure and unit-tested.
- `server/plugin-replay.ts`: the API route, the trigger and the tables.
- `test/`: plugin unit tests, `node --test test/` (Node 24+; no CloudTAK
  needed).
- `server/test/`: server tests through CloudTAK's own test harness against
  PostGIS; copy them into a CloudTAK checkout's `api/test/` and run them with
  `POSTGRES=... StackName=test npx tsx --test test/replay-*.test.ts`. See the
  build check workflow for the full sequence.
- Keep `version` in `package.json` and `plugin/package.json` equal to
  `VERSION` (TAK Portal reads the version from `package.json`).

## License

AGPL-3.0, like CloudTAK. See `LICENSE`.

## Changelog

### v2.0.1

Minimum CloudTAK v14.4.0, no upper limit (unchanged).

#### Maintenance
- License file added: AGPL-3.0, like CloudTAK (`LICENSE`, and `license` in
  `package.json`).
- Closed the old version-range issues (#5, #6, #7, #8, #10, #11, #12) and the
  lint issue (#9): all fixed in v2.0.0.

#### Tested
- Version number only; no other code changed. The build check runs on push.

#### Upgrade notes
- Nothing special. Nothing changes on a running server; the version shown
  updates at the next CloudTAK rebuild.

### v2.0.0

Minimum CloudTAK v14.4.0, no upper limit (was v13.109.3 through v14.0.1).

#### Enhancements
- Play any past window in three steps: date, From and To time, everything
  you can see or one Data Sync, then Play. Playback starts as soon as the
  first hour has loaded.
- Save a replay under a name: the CloudTAK server copies the window from TAK
  Server's history into Replay's tables, kept until someone deletes it.
  Saved replays can be played, downloaded, renamed and deleted; everyone in
  all of the saver's channels (or with access to its Data Sync) can open it.
- Files named after the replay: KMZ (as in v1), CSV and Replay file, also
  straight from a saved replay without playing it.
- KMZ tracks in 3D: planes at their reported height, drones above their
  takeoff point with a line to the ground, ground units on the ground; one
  track per item, reports without a position left out (they made Google
  Earth show nothing).
- Records every archived feed, ADS-B included, with no setup on the server.
- Plain CloudTAK plugin: playback from TAK Server's own history, so each user
  sees what their channels allow.
- History of Features (drawn shapes) that were never shared, kept by a
  database trigger that never blocks a save and stops recording by itself
  within 7 days of an uninstall.
- Player in CloudTAK's bottom bar: step, time slider, speeds up to 300x,
  trails, category filters; replayed items marked with an amber ring.
- Opens Replay v2 and v1 files;
  administrators can open v1 recordings still on the server.
- Clear message when a window has no activity, pointing to TAK Server's
  Archive setting.

#### Bug fixes
- Installs through the TAK Portal marketplace on current CloudTAK (v1.5.4 was
  refused above v14.0.1, and 4 of its 13 core patches no longer applied on
  v14.6.1).
- No longer breaks other plugin installs or CloudTAK updates (#9): no files in
  CloudTAK core, and the route passes CloudTAK's lint and type checks.

#### Compatibility
- No CloudTAK core patches, no `install.sh`: the marketplace's normal copy step
  installs it. Minimum declared in `package.json` (`cloudtak.minVersion`).
- Works in any `CLOUDTAK_Server_Mode`.

#### Maintenance
- The daily range check is replaced by a build check on push, pull request and
  daily, against the minimum and the latest CloudTAK.
- Plugin tests moved to `test/` so they are not installed.

#### Tested
- CloudTAK v14.4.0 (minimum) and v14.6.1 (latest), installed the marketplace
  way: app lint, vue-tsc and vite build; API OXLint (0 errors, 0 warnings)
  and tsc; 17 plugin tests and 35 server tests (PostGIS) pass on both.
- TAK Server 5.7: history through a user's own certificate returns only that
  user's channels, including shared and Data Sync shapes.
- Running on a production CloudTAK v14.6.1 since Dec 3, 2026 (full CloudTAK
  API suite 1927/1927 with the plugin built in).
- Checked by a person in a browser: Play of a past window, Save under a
  name, saved replay played again, KMZ download opened in Google Earth
  (tracks, heights, file name).
- Not checked by a person yet: CSV and Replay file downloads, a Data Sync
  replay.

#### Upgrade notes
- Uninstall v1 first (see "Install: TAK Portal Marketplace"). v2 records from
  TAK Server's history, so only feeds with Archive on can be recorded, and
  there is no single-channel option (see Limits). Features history starts
  when v2 is installed.

_Entries below are for Replay v1, which installed with `install.sh` and core
patches. Paths and steps in them do not apply to v2._

### v1.5.4

Works with CloudTAK v13.109.3 – v14.0.1 (unchanged).

#### Maintenance
- The plugin folder now carries a `package.json` with the version
  (`plugin/replay/package.json`, installed to `app/plugins/replay/`). The
  TAK Portal CloudTAK Marketplace reads the version of an installed plugin
  from there, so it can show which version is installed. The root
  `package.json` stays for the latest-version check; keep both equal to
  `VERSION`.

#### Tested
- Clean CloudTAK v13.128.0: install copies the file, a second install skips
  every step, and `--remove` leaves the checkout exactly as it was.
- Not run: lint, type checks and tests (no code changed).

#### Upgrade notes
- Nothing special.

### v1.5.3

Supports CloudTAK v13.109.3 – v14.0.1 (was v13.109.3 – v13.128.0). No
change to what the plugin does or to the files it exports.

**Changed**
- Supported range in `install.sh` raised to v13.109.3 – v14.0.1 (the
  `Supported CloudTAK:` line, which the TAK Portal CloudTAK Marketplace
  reads to decide whether to install).
- CSV export no longer needs the `csv-stringify` package, which CloudTAK
  v14.0.1 dropped from the API. A small built-in writer produces the same
  output (fields are quoted only when they hold a comma, quote or line
  break; inner quotes are doubled), checked byte for byte against
  `csv-stringify` on commas, quotes, line breaks, empty fields and
  non-ASCII text.

**Added**
- `atlas-database.ts.v14.0.1.patch`: v14.0.1 reworked Data Sync content
  handling in `app/src/workers/atlas-database.ts`. The variant keeps
  Replay's removal recording next to upstream's new cleanup of plain
  copies. `install.sh` picks it by itself; v14.0.0 still uses the
  `v13.117.2` variant.

Verified: on clean checkouts of v14.0.1, v14.0.0, v13.128.0 and v13.109.3,
install exits 0 with all 13 patches applied (the right `atlas-database`
variant chosen on each), a second install skips all 13, and `--remove`
leaves the checkout exactly as it was. With the plugin installed, on
v14.0.1 and v13.128.0: api OXLint (0 errors), `tsc` and the replay unit
tests (16/16) pass; on v14.0.1 app lint (plugin included) and `vue-tsc`
pass. The full app test suite was not run for this release.

### v1.5.2

Supports CloudTAK v13.109.3 – v13.128.0 (was v13.109.3 – v13.122.8). No
change to what the plugin does. Together with v1.5.1's lint fixes, this is
the release to use on CloudTAK v13.124.0 and later.

**Changed**
- Supported range in `install.sh` raised to v13.109.3 – v13.128.0 (the
  `Supported CloudTAK:` line, which the TAK Portal CloudTAK Marketplace
  reads to decide whether to install). No patch changes: the
  `atlas-database.ts.v13.117.2.patch` variant fits every release from
  v13.117.2 to v13.128.0.

Verified: on clean checkouts of every release from v13.123.0 to v13.128.0
(8 releases) plus v13.122.8, install exits 0 with all 13 patches applied, a
second install skips all 13, and `--remove` leaves the checkout exactly as
it was. On v13.124.0 and v13.128.0 with the plugin installed: api OXLint
(0 errors) and `tsc`, the replay unit tests (16/16), app lint (plugin
included) and `vue-tsc` all pass. The full app test suite passes except
for a few upstream tests that time out under load and fail the same way
without the plugin (v13.124.0: 561/562; v13.128.0: 594/598).

### v1.5.1

Supports CloudTAK v13.109.3 – v13.122.8 (unchanged). No change to what the
plugin does; the server code now passes the stricter API lint that CloudTAK
v13.124.0 and later run when building the image.

**Fixed**
- Seven lint errors in `replay-recorder.ts`, `replay-player.ts` and
  `replay-export.ts` that fail CloudTAK's build from v13.124.0 on
  (`oxlint --type-aware`): `await` on calls that aren't asynchronous
  (`CoTParser.to_xml` / `from_xml`), two playback timer calls now marked as
  intentionally not awaited, and export no longer risks writing
  `[object Object]` when a feature's type or callsign isn't plain text (it
  falls back to the recorded type or uid instead).

### v1.5.0

Supports CloudTAK v13.109.3 – v13.122.8 (was v13.109.3 – v13.113.0). No
change to what the plugin does; this release is about where it installs.

**Added**
- Two more versions of the `app/src/workers/atlas-database.ts` patch, for
  the two times upstream reworked that file:
  `atlas-database.ts.v13.114.1.patch` (v13.114.1 – v13.117.1, after
  upstream added its offline `FeatureOutbox`) and
  `atlas-database.ts.v13.117.2.patch` (v13.117.2 – v13.122.8, after
  `remove()` was rewritten again). Same hooks as before: the two
  `recordRemoval()` calls on delete, the direct-write calls on save, the
  start-of-recording snapshot and the boot-time recording check.

**Changed**
- `install.sh` and `--remove` try the main patch first, then any
  `<file>.v<version>.patch` variant, and use the one that fits the
  checkout. The output names the variant used.
- Supported range in `install.sh` raised to v13.109.3 – v13.122.8 (the
  `Supported CloudTAK:` line, which the TAK Portal CloudTAK Marketplace
  reads to decide whether to install).

**Fixed**
- CloudTAK v13.114.1 and later were refused ("patch does not apply
  cleanly: app/src/workers/atlas-database.ts"), even though the other 12
  patches applied.
- `install.sh` refused a CloudTAK checkout that is a git worktree (it
  expected `.git` to be a folder; in a worktree it's a file).

Verified: on clean checkouts of every CloudTAK release from v13.109.3 to
v13.122.8 (36 releases), install exits 0 with all 13 patches applied, a
second install skips all 13, and `--remove` leaves the checkout exactly as
it was. On v13.113.0, v13.114.2, v13.117.1, v13.117.2 and v13.122.8 (each
patch version at least once): api `tsc` and lint, the replay unit tests
(recorder, player, export), app `vue-tsc` and lint (plugin included) and
the full app test suite all pass. Not re-run: the database-backed retention
test (its patches are unchanged). The v13.117.2 variant is the
same code a CloudTAK v13.121.1 server has run since Nov 8; a live
record-and-playback test on it is still to do.

### v1.4.0

Supports the same CloudTAK releases as v1.3.0 (v13.109.3 – v13.113.0).

**Added**
- **KML export** (`.kmz`, `GET /replay/event/:id/export?format=kml`): moving
  assets as timed `gx:Track`s (Google Earth's time slider plays the event and
  draws each path), everything else as placemarks shown from when they were
  recorded until their next update, removal or stale time; folders per
  category plus "Drawn features"; colours by affiliation.
- **CSV export** (`format=csv`): one row per update or removal with UTC
  time, local time and time zone where the position was recorded, callsign,
  UID, type, category, position, altitude (m/ft), speed (mph/kts), course,
  source (live/drawn) and event (update/removed).
- The panel's **Export** button is now a format list (KML, CSV, CloudTAK
  file) with a **Download** button.
- New module `api/stateless/lib/replay-export.ts` and unit tests
  `api/test/replay-export.test.ts` (both installed by `install.sh`).

**Changed**
- The JSON export is unchanged and still the default (`format=json`); it's
  the format Import reads.

### v1.3.0

Supports the same CloudTAK releases as v1.2.0 (v13.109.3 – v13.113.0).

**Added**
- **Clear replay** button. Replayed features now stay on the map after Stop
  (or the end of the recording) until you click it; starting another
  playback also clears them.
- Replayed features show " (replay)" after their callsign.
- New unit tests: `api/test/replay-player.test.ts` (installed by
  `install.sh`), and two more in `api/test/replay-recorder.test.ts`.

**Changed**
- Replayed features are sent under their own UIDs (`replay-<uid>`; links
  between recorded features are remapped too), so they never share a map
  feature with the same asset reporting live.
- Replayed features get a 24 h stale. The player removes a feature itself
  when its recorded stale window ends, so expiry during playback still
  matches the original session.
- The panel's live/replay hiding is now a simple UID-prefix rule (the old
  timestamp/flag tracking is gone).

**Fixed**
- **Playback wrote into the user's saved features.** Replayed drawn
  features carried `<archive/>`, so the browser saved them to the user's
  profile features (bringing back deleted ones) and a replayed delete
  deleted the real saved feature. Replayed copies no longer carry
  `<archive/>`.
- **An asset still reporting live jumped during playback and disappeared on
  pause** (live and replayed copies shared one UID).
- **Seek left features on the map that didn't exist yet at the new point**
  (or were removed, expired, or filtered out). They are now removed.
- **Two `removed` rows per delete.** A delete reached the recorder twice
  (the deleting tab, then the same tab handling the server's own sync
  event); now one row is written.
- Replayed copies on the map could be captured into a new recording; they
  are now skipped.

### v1.2.0

Re-targets the plugin at current CloudTAK (v13.109.3 – v13.113.0), where the
web app moved from `api/web/` to `app/` (13.102) and `ConnectionPool` no
longer has `Sinks`.

- **Installs into the new layout.** The web plugin goes to
  `app/plugins/replay`, and the browser-worker patch targets
  `app/src/workers/atlas-database.ts`.
- **All core changes now ship as patches.** v1.1.x shipped four patches, but
  the plugin also needs the replay flag carried through the Hub
  (`api/common/hub/index.ts`, `api/stateful/lib/hub/local.ts`,
  `api/stateful/routes/cots.ts`), the `retention::replay::*` settings
  (`api/common/defaults.ts`, `api/common/types.ts`) and the retention task
  (`tasks/retention/src/index.ts`, `tasks.ts`, and its test). Without them,
  playback's `submitCots({ replay: true })` doesn't type-check and the
  retention task never runs. A thirteenth patch adds the `/replay/*` routes
  to `api/test/fixtures/get_schema.json`, so CloudTAK's own `api/schema`
  test keeps passing after install.
- **`connection-pool.ts` patch regenerated** against the current file (no
  `Sinks`; the `cots()` body moved).
- **No half-installs.** `install.sh` checks every patch before applying any;
  if one doesn't fit, nothing is changed.
- **Rebuilds the retention container too**, since the retention task changes.
- **Recorder no longer stores duplicate rows.** Its duplicate check now
  ignores the `_flow-tags_` block, whose TAK Server/node-cot timestamps differ
  between copies of the same CoT. Before, a CoT that reached the server over
  two connections was stored twice, and unchanged repeats were never skipped.
  New unit test: `api/test/replay-recorder.test.ts`.
- Player, routes, retention task and web plugin are unchanged from v1.1.1.

Verified: every patch applies on every CloudTAK release from v13.109.3 to
v13.113.0; on clean v13.109.3 and v13.113.0 checkouts, install exits 0 and the
API (`tsc`, eslint), web app (`vue-tsc`, eslint) and retention task (`tsc`,
tests) all pass, along with the replay tests; on v13.113.0 the full API test
suite passes; re-running install skips everything; `--remove` restores the
checkout exactly. Older releases are refused without changes. Recording and
playback (live tracks and drawn features) were also checked on a running
CloudTAK v13.113.0 server.

### v1.1.1

Fixes the two known issues called out in v1.1.0:

- **Fixed: export/import silently dropped deletion markers.** `kind` wasn't
  part of the export `SELECT`/shape or the import `INSERT`, so an
  exported-then-reimported `kind = 'removed'` row became an ordinary `'cot'`
  row with empty `cot_xml` — even though local playback (since v1.1.0)
  correctly turns a `'removed'` row into a disappearance. `kind` is now
  carried through export and import (optional on import, defaulting to
  `'cot'`, so older export files without the field still import cleanly).
- **Fixed: the UAS category checkbox had no effect.** `categorize()`'s `how`
  parameter (`how = 'm-u'` distinguishes a UAS from a piloted aircraft) was
  hardcoded `undefined` at its only call site. Rather than add a column +
  migration for one attribute that's already sitting in the stored row,
  `how` is now pulled straight out of the recorded `cot_xml` with the same
  regex-on-stored-XML approach already used for `time`/`stale`.

### v1.1.0

Repackaged from the CloudTAK checkout's local `main` branch (13 commits,
unpushed at packaging time — never previously released past v1.0.0) after an
independent review turned up several bugs already fixed in that branch but
never folded back into this repo. Net effect vs. v1.0.0:

- **Re-platformed onto the stateful/stateless hub/api split.** v1.0.0's core
  files (`api/lib/*`, `api/routes/replay.ts`) target pre-13.45 CloudTAK and
  will not apply to a current checkout. This release moves recording
  (`Recorder`) to `api/stateful/lib/`, playback/routes to `api/stateless/`,
  and playback now reaches the requesting user's browser session via
  `config.hub.submitCots({ write: false, broadcast: true, replay: true })`
  instead of a direct `ConnectionPool` reference the stateless process no
  longer has. `config.recorder` is carried from the stateful process into
  `ConfigStateless` at boot, only in combined `both` mode (see Requirements).
- **Fixed: playback crashing on a deletion marker.** A `kind = 'removed'` row
  (see "direct-write deletion capture" below) used to be handed straight to
  `CoTParser.from_xml()` with an empty XML string, throwing an unhandled
  rejection that could take down the whole API process — not just that
  playback session. It's now turned into a `ForceDelete` task, and both the
  per-row parse and the per-tick publish are wrapped so one bad row can't
  crash a session, let alone the process.
- **Fixed: playback recording itself.** `ConnectionPool.cots()` used to call
  `recorder.record()` unconditionally whenever a recording was active,
  regardless of whether the CoTs it just received were replay output. If you
  played back an event while a recording was active, the replay got written
  into the live recording. Recording now explicitly skips `opts.replay`
  traffic.
- **Fixed: pre-existing and Mission-linked content invisible to replay.**
  Starting a recording now snapshots every currently-live feature (plain and
  Mission-linked) into the new event so pre-existing state has a baseline
  instead of only whatever changes during the recording. Mission-linked
  drawn/authored features (previously invisible to both the `cots()` tap and
  the direct-write capture, since they're stored via `subscription_feature`
  and never broadcast their own CoT) are now direct-written. Deletions
  reported by TAK Server's Mission `REMOVE_CONTENT` change notification are
  now captured too — including ones made by *other* Mission members, not
  just this user's own deletes. On the viewing side, the hide/show sweep at
  playback start and during playback was also blind to Mission-linked
  content (it only ever read the plain feature table), so it never got
  hidden as "live" and never got exemption-tracked as replay — it just sat
  visible throughout regardless of replay state. It now merges in
  `subscription_feature` alongside the plain table.
- **Fixed: replay's hide/show sweep colliding with unrelated visibility
  state.** `FeatureVisibility` is one flat store shared with the rest of the
  app (e.g. Mission Layers' own hide/show toggle) with no concept of *why* a
  feature is hidden. The sweep used to track every currently-hidden UID as
  "hidden by replay," so ending playback would force-unhide anything that
  happened to already be hidden for an unrelated reason (like a Mission
  Layer the user had toggled off) when playback started. It now only tracks
  UIDs it hides itself.
- **Fixed: a UID that reverts from replay back to genuinely live mid-session
  stayed exempt from hiding.** E.g. an asset still reporting a live position
  while an earlier window of its own history plays back. The exemption set
  now releases a UID as soon as it sees a non-replay update for it, so it
  goes back through the normal hide sweep instead of staying visible
  indefinitely.
- **Fixed: leaving the Replay panel while playback is running left the
  session ticking server-side** until the 30s idle-timeout reaper above
  caught it. `onUnmounted` now tells the server to stop the session
  immediately (best-effort; the reaper is still the backstop).
- **Fixed: abandoned playback sessions never cleaned up.** A closed
  tab/crash/network loss never calls `stop()`, so an in-memory
  `PlaybackControl` used to tick forever. Sessions are now reaped after 30s
  without a status poll (the only recurring liveness signal this design
  gets).
- **Fixed: expired tracks resurrected on replay.** A feed that just stopped
  sending updates mid-recording (no explicit removal marker) used to get a
  brand-new future `stale` time on every tick for the rest of playback,
  instead of staying gone the way it actually did in the original session.
  Playback now checks the row's own recorded stale window against the
  virtual clock and skips it once expired.
- **Added: configurable retention.** A `replay` retention task
  (`retention::replay::days`, default 10) deletes `replay_events` older than
  the cutoff; `replay_cot` cascades via FK.
- Carried forward unchanged from v1.0.0: feature-hiding tag fix, persisted
  per-feature `replay` flag fix, poll race-condition fix, `publishStateAt`
  watermark fix (see below).

Both known issues from this release were fixed in v1.1.1 above.

### v1.0.0

Fixes found and applied while testing the plugin end-to-end (Jul 14-20
sessions), folded into the initial packaged release:

- **Feature-hiding fix** — replayed CoTs are tagged
  (`ConnectionPool.cots()` `opts.replay`) so the client can tell them apart
  from genuine live traffic. Before this, live-feature hiding at playback
  start was indiscriminate and could catch replayed features in the same
  hide as real live ones.
- **Persisted-flag fix** — `properties.replay` is a per-feature flag that
  sticks on a UID once set, so checking it alone would treat a UID touched
  by a completely unrelated *previous* playback session as still exempt from
  hiding forever. Each session now rebuilds its exemption set from scratch,
  confirming membership by the CoT's own generation timestamp advancing
  rather than by the sticky flag.
- **Poll race condition fix** — the panel's per-second poll (which
  reconciles hidden vs. exempt features) could fire in the same window
  as a session ending naturally, re-hiding everything
  `restoreLiveFeatures()` had just restored. The poll loop now bails as
  soon as the session is over instead of running one more reconciliation
  pass against a session that no longer exists.
- **`publishStateAt` watermark fix** — playback used to republish every
  CoT touched since the recording began on every tick, so one-time
  events (e.g. a recorded data-package/fileshare announcement) re-fired
  roughly once a second for the rest of playback instead of once.
  `Player.publishStateAt` now republishes only what's newly crossed the
  virtual clock since the last tick.
