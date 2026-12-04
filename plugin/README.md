# Replay (CloudTAK plugin)

Plays back what was on the map: tracks and aircraft from TAK Server's own
history (only the channels the user can see), and drawn shapes. Shapes shared
to a channel or Data Sync mission replay for everyone with access; shapes never
shared replay for the person who drew them and for CloudTAK administrators.

This folder is the web part, installed to `app/plugins/replay/`. The server part
is `api/stateless/routes/plugin-replay.ts`. No CloudTAK core file is changed.

- **Load:** Replay in the menu, pick start, length (up to 24 h) and area, then
  Load replay. Play, step, seek and change speed in the player at the bottom.
- **Download** what is loaded as KML, CSV or a Replay file; **open** Replay v2
  and v1 files. Replayed items are never saved to the user's features.

Full documentation, install, removal and changelog:
https://github.com/dfndr13/cloudtak-replay-plugin
