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

- **Open a Replay file** downloaded from Replay. The file is only shown in
  that browser.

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

1. **Still on Replay v1.x? Uninstall it first** in the marketplace. That runs
   v1's own remover, which takes its CloudTAK core patches back out. Its
   recordings stay in the database and are copied into saved replays (see
   "Moving from Replay v1").
2. Install **Replay** from the marketplace. It uses the marketplace's normal
   copy step: `plugin/` goes to `app/plugins/replay/` and
   `server/plugin-replay.ts` to `api/stateless/routes/`; CloudTAK is then
   rebuilt. No other file is touched, and nothing from `test/` or
   `server/test/` is installed.
3. Reload CloudTAK in the browser. Replay creates its tables and trigger when
   the API starts.

Any `CLOUDTAK_Server_Mode` works. TAK Server must offer its
CoT history API (`/Marti/api/cot/sa`); tested with TAK Server 5.7.

## Moving from Replay v1

Replay copies v1's recordings for you. When CloudTAK starts with Replay
v2.2.0 or later, it finds the recordings v1 left in CloudTAK's database
(v1's uninstall keeps its `replay_events` and `replay_cot` tables) and copies
each one, once, into the saved replays list as "<name> (Replay v1)".

- Only CloudTAK administrators (and TAK Server administrators) see the
  copies: v1 recorded every channel together.
- Administrators can play, download, rename and delete them like any saved
  replay. A deleted copy is not copied again.
- A recording that cannot be read shows in the list as failed, with the
  reason. Empty recordings are skipped. The CloudTAK API log has a line for
  each recording copied.
- The v1 tables are only read, never changed. Once the copies look right, an
  administrator can drop them:

  ```sql
  DROP TABLE IF EXISTS replay_cot, replay_events;
  ```

Files exported from v1 (the CloudTAK file format) open with **Open a file** in
the Replay panel, as before.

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

### v2.2.0

Minimum CloudTAK v14.4.0, no upper limit (unchanged).

#### Enhancements
- Replay v1 recordings are copied into the saved replays list
  automatically when CloudTAK starts, named "<name> (Replay v1)", for
  CloudTAK and TAK Server administrators only (#13). Each is copied once,
  an hour per part like any saved replay; items removed during a v1
  recording disappear at the right moment. The v1 tables are only read.
- Files exported from Replay v1 open again with **Open a file** (removed in
  v2.1.0).

#### Tested
- Build check (minimum and latest CloudTAK): lint, type checks, build, plugin
  tests, and server tests, including copying made-up v1 recordings (two
  hours, an unreadable row, a removed item, an empty and an unreadable
  recording), running the copy twice, and who can see the copies.

#### Upgrade notes
- Nothing to do. On a server that still has v1's tables, the recordings
  appear under saved replays for administrators after the update.

### v2.1.1

Minimum CloudTAK v14.4.0, no upper limit (unchanged).

#### Bug fixes
- No more empty black box at the bottom center of the map. Replay's player is
  added to CloudTAK's bottom plugin bar only while a replay is loaded, and
  removed when it stops. Before, it stayed in the bar all the time, and
  CloudTAK drew the bar even though the player showed nothing.

#### Tested
- Plugin tests; CloudTAK v14.10.0 type check and lint of the changed file.
  The full build check (minimum and latest CloudTAK) runs on push.

#### Upgrade notes
- Nothing special.

### v2.1.0

Minimum CloudTAK v14.4.0, no upper limit (unchanged).

#### Removed
- Replay v1 support: Replay v1 files and v1 recordings stored on the server
  can no longer be opened. The three v1 API routes (`/replay/v1/events`,
  `/replay/v1/events/:id`, `/replay/v1/convert`) and the administrators' "Old
  Replay v1 recordings" list are gone.
- v1 changelog entries (kept in the v1 tags on GitHub).

#### Tested
- Build check (minimum and latest CloudTAK): lint, type checks, build, plugin
  and server tests.

#### Upgrade notes
- Anyone still on v1: uninstall it first (see "Install: TAK Portal
  Marketplace"). v1's `replay_events` and `replay_cot` tables are no longer
  read. (v2.2.0 copies those recordings into saved replays again: see
  "Moving from Replay v1".)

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

#### Upgrade notes
- Uninstall v1 first (see "Install: TAK Portal Marketplace"). v2 records from
  TAK Server's history, so only feeds with Archive on can be recorded, and
  there is no single-channel option (see Limits). Features history starts
  when v2 is installed.

Replay v1 (v1.0.0 to v1.5.4) is retired; its changelog is in the v1 tags on
GitHub (for example
[v1.5.4](https://github.com/dfndr13/cloudtak-replay-plugin/blob/v1.5.4/README.md)).
