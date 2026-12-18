# OpenCode Message Timestamps

Adds a timestamp line above each user message and a completion time to the assistant footer (after model, duration and tokens-per-second), separated by ` · `. Pre-1.0: relies on OpenCode's internal render tree, so it may break on host upgrades.

## Behaviour

- Assistant stamp appears only when `time.completed` exists; none while streaming or on interrupted responses.
- Timezone and locale come from the system via `Intl`: today shows time only (`HH:mm`, or `HH:mm:ss` with `showSeconds`); other days prefix the date in locale order.
- Colour derives from the target text leaf's `fg` (RGB × 0.85, alpha kept), falling back to grey `150, 150, 150`.
- Deduped per session and message id; a line rebuilt from scratch (e.g. reopened session) is stamped again unless it already carries the stamp.
- Persists only `message-timestamps.json` (plus backup) and panel state; no message data, network, telemetry or background timer.

## Toggle and settings

`/timestamp` switches all stamps on or off; `/timestamp-settings` opens a dialog for enabled, `userMessages`, `assistantMessages`, `showDate`, `showSeconds`, `showSessionPanel`, `dateFormat`, `datePattern` and `hourFormat`. Clicking the session panel title collapses or expands it.

Settings file: `~/.config/opencode/message-timestamps.json` (`$XDG_CONFIG_HOME/opencode/…` when set; `%APPDATA%\opencode\…` on Windows). Precedence: file, then plugin options, then defaults; bad values fall back per key. Defaults:

```json
{
  "enabled": true,
  "userMessages": true,
  "assistantMessages": true,
  "showDate": true,
  "showSeconds": true,
  "showSessionPanel": true,
  "dateFormat": "locale",
  "datePattern": "DD.MM.YYYY",
  "hourFormat": "locale"
}
```

`dateFormat`: `locale`, `dmy`, `mdy`, `ymd` or `custom`; `hourFormat`: `locale`, `24` or `12`; `datePattern` supports `YYYY`, `YY`, `MM`, `DD`, `MMM`.

## Install

```sh
npx opencode-message-timestamps
```

Writes the plugin entry to OpenCode's `cli.json` (backup `cli.json.bak-*`); supports `--yes`, `--dry-run` and `--help`. Remove with `npx opencode-message-timestamps uninstall`; check for updates with `npx opencode-message-timestamps update`.

## Use from another plugin

Service on `globalThis[Symbol.for("message-timestamps.api")]` (use only when `version === 1`): `enabled()`, `format(ms, now?)`, `subscribe(listener)`. Look it up on demand, treat it as optional, and respect `enabled()`.

## Known limitations

- Only `@opentui/core` `^0.9.17` is validated; colours assume an `RGBA` from the same copy.
- Stamp bookkeeping keeps one entry per message until timestamps are toggled back on.
- No node width is exposed, so stamps are never shortened and may overflow narrow terminals.
- Tested on WSL2 only.

## Development

```sh
bun install && bun run typecheck && bun test && bun run build
```

## Contributors

Thanks to:
- Vasil Pavlov — reopen session stamping and time-format service ([#1](https://github.com/alextanase24/opencode-message-timestamps/pull/1), [#2](https://github.com/alextanase24/opencode-message-timestamps/pull/2))
- BhEaN — session panel remount fix and sidebar-matching style ([#4](https://github.com/alextanase24/opencode-message-timestamps/pull/4), [#5](https://github.com/alextanase24/opencode-message-timestamps/pull/5))

## License

MIT. See [LICENSE](./LICENSE).
