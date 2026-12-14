# OpenCode Message Timestamps

Shows a timestamp line above each user message (from `time.created`) and appends a completion timestamp to the assistant footer (from `time.completed`) after the existing model, duration and tokens-per-second metadata, separated by ` · `.

## Status

Pre-1.0: this plugin relies on OpenCode's internal render tree, so it may break on host upgrades.

## Behaviour

- The assistant timestamp appears only when `time.completed` exists. Nothing is shown during streaming, and interrupted responses without `completed` show no timestamp.
- Timezone and locale come from the system through `Intl`.
- Today shows time only (`HH:mm`, or `HH:mm:ss` with `showSeconds`). Other days prefix the date components in locale order, followed by the time (for example `15.06.2026 09:30:45` for `ro-RO` and `06.15.2026 09:30:45` for `en-US`).
- The stamp is a single short line with the full formatted timestamp.
- The stamp colour is derived from the target text leaf's own `fg`: RGB channels are scaled by 0.85 and alpha is kept, giving a dimmer variant of the theme colour. When no usable `fg` exists, a fixed grey (`150, 150, 150`) is used.
- Duplicates are suppressed by a shared dedupe store keyed by session and message, plus a message-list signature and per-leaf WeakSets. This keeps exactly one stamp per position even though the host loads the plugin module twice. The same message id in two different sessions is stamped once per session. When the host builds a message's line from scratch, as it does when a session is opened again, the new line is stamped again; a rebuilt line is skipped only when it already carries the stamp.

## Toggle and settings

`/timestamp` (also listed in the command palette as "Toggle message timestamps") switches all stamps on or off. `/timestamp-settings` opens a native dialog listing `enabled`, `userMessages`, `assistantMessages`, `showDate`, `showSeconds` and `showSessionPanel` with their current values, three format rows (`dateFormat` and `hourFormat` cycle through their allowed values, `Edit date pattern…` prompts for a new pattern prefilled with the current one) plus `Done`. Selecting a row saves it and reopens the dialog, so several options can be changed in a row; `Done` or Esc closes it. An empty pattern answer is rejected with an alert and changes nothing. `panelCollapsed` is not in the dialog: clicking the session panel title collapses or expands it.

Both commands write `message-timestamps.json` and apply the change immediately, so they always agree. A switch is written first and applied only when the write succeeded: on failure the dialog reports it, the previous value stays in force, and `/timestamp` leaves the toggle as it was. On success, turning stamps off removes all stamps immediately; turning them on restores exactly one stamp per position. Cleanup is idempotent.

## Settings file

The settings file sits next to the `cli.json` the installer writes:

- WSL2/Linux/macOS: `$XDG_CONFIG_HOME/opencode/message-timestamps.json`, or `~/.config/opencode/message-timestamps.json` when `XDG_CONFIG_HOME` is unset.
- Windows: `%APPDATA%\opencode\message-timestamps.json`; when `%APPDATA%` is unset, `~/AppData/Roaming/opencode/message-timestamps.json`.

Precedence is the file, then the plugin options, then the defaults. A missing file falls back to the options; a file with valid JSON but a wrong value type keeps the default for that key only; malformed JSON yields the defaults.

Writes go through the same hardened writer as the installer: an existing file is backed up as `message-timestamps.json.bak-<12 hex chars>` before it is replaced, a symlink is refused, and a failed write leaves the previous settings active. The default plugin options are:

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

`dateFormat` is one of `locale`, `dmy`, `mdy`, `ymd` or `custom`; `locale` keeps the system component order, the presets render `15.06.2026`, `06/15/2026` and `2026-06-15`, and `custom` uses `datePattern`. `hourFormat` is one of `locale`, `24` or `12`, where `locale` and `24` both render `09:30` and `12` renders `9:30 AM`. `datePattern` supports the tokens `YYYY`, `YY`, `MM`, `DD` and `MMM` (localized short month name), keeps any other text literally, and falls back to `DD.MM.YYYY` when it contains no token. Unknown strings fall back to the defaults instead of breaking the settings file.

Unknown keys are ignored, and malformed values fall back to the defaults.

## Install

Run the installer:

```sh
npx opencode-message-timestamps
```

It writes the plugin entry to the TUI config OpenCode reads for plugins (the TUI also reads `tui.json` for legacy plugin lists):

- WSL2/Linux/macOS: `$XDG_CONFIG_HOME/opencode/cli.json`, or `~/.config/opencode/cli.json` when `XDG_CONFIG_HOME` is unset.
- Windows: `%APPDATA%\opencode\cli.json`; when `%APPDATA%` is unset, `~/AppData/Roaming/opencode/cli.json`.

On a TTY it asks for confirmation; use `--yes` for non-interactive runs. Use `--dry-run` to print the plan without writing, and `--help`/`-h` to print usage. The command is idempotent: a matching string entry or a `{ "package": "opencode-message-timestamps" }` object entry counts as already registered. Before modifying an existing file it creates `cli.json.bak-<12 hex chars>`.

`--version` (or `-v`) prints `opencode-message-timestamps <version>`. `update` checks npm only and prints either `Up to date: <version>` or `Update available: <local> → <latest>` with the follow-up command; see [Updating](#updating).

Exit codes: `0` for success, `--dry-run`, `--version`/`-v`, `update` and `--help`/`-h`; `1` for failures (including a failed update check) and for non-TTY runs without `--yes`, which print the plan and exit `1`.

Remove the plugin with:

```sh
npx opencode-message-timestamps uninstall
```

If OpenCode is not installed, the installer prints the official installation commands and exits 1:

```sh
curl -fsSL https://opencode.ai/install | bash
npm i -g opencode-ai
```

Alternatively, let OpenCode register the package itself:

```sh
opencode plugin add opencode-message-timestamps
```

Or add the bare package name manually to the `plugins` array:

```json
{
  "plugins": ["opencode-message-timestamps"]
}
```

Optional plugin options arrive as `context.options` and are used only when the settings file is absent; see [Settings file](#settings-file) for the shape and precedence.

## Updating

OpenCode installs the plugin itself from the bare spec `opencode-message-timestamps`, so which version runs is decided by OpenCode's own install, not by this CLI. Check whether a newer release exists:

```sh
npx opencode-message-timestamps update
```

It fetches the npm `latest` dist-tag and prints either `Up to date: <version>` or `Update available: <local> → <latest>` followed by the command to run. It only checks: it never inspects or deletes OpenCode's cache, never writes `cli.json`, and never installs anything. When the registry is unreachable it prints one line and exits `1`.

To update, run `bunx opencode-message-timestamps@latest` and restart OpenCode fully so it reloads the plugin.

## Use from another plugin

Other TUI plugins can show times in the same format. OpenCode has no way for TUI plugins to import one another, so the plugin publishes a small service on `globalThis` under a well-known symbol:

```ts
interface MessageTimestampsApi {
  readonly version: 1
  /** False while timestamps are switched off, for example with /timestamp. */
  enabled(): boolean
  /** Formats a time in milliseconds exactly as message timestamps are shown. */
  format(ms: number, now?: number): string
  /** Calls the listener after the settings change. Returns a function that stops it. */
  subscribe(listener: () => void): () => void
}

function messageTimestamps(): MessageTimestampsApi | undefined {
  const api = (globalThis as Record<symbol, unknown>)[Symbol.for("message-timestamps.api")] as
    | MessageTimestampsApi
    | undefined

  return api?.version === 1 ? api : undefined
}
```

Rules for a consumer:

- Look the service up when you need it, not once at startup. Then the load order of the two plugins does not matter, and a reload of this plugin is picked up.
- Treat it as optional. It is `undefined` when this plugin is not installed or is switched off in the plugin list; show no time in that case, or your own.
- Respect `enabled()`: when the user has switched timestamps off, show none.
- A subscription outlives a reload of this plugin. Subscribers are also called when the service appears or goes away.

The plugin hands out text only. Each consumer draws it in its own part of the screen.

## Known limitations

- The `@opentui/core` peer range is `>=0.8.0` but development pins `^0.9.17`; only that pinned version is validated and other versions are untested.
- Colour handling assumes the host `fg` is an `RGBA` from the same `@opentui/core` copy; a different class copy is not validated, so timestamps may render unstyled.
- Stamp bookkeeping keeps one entry per message and is only cleared by toggling timestamps on; a long-lived session with very many messages holds that memory until then.
- No render node exposes a width, so stamps are never shortened and may overflow on a very narrow terminal.

## Tested platforms

Tested: WSL2 only.

Untested: native Windows, macOS, non-WSL Linux, SSH sessions, containers, and the GUI/desktop client.

## Non-invasive

The installer writes only OpenCode's `cli.json` and its `cli.json.bak-*` backups. The plugin itself persists only `message-timestamps.json` (and its `message-timestamps.json.bak-*` backup) plus the panel state; no message data, prompts, or model context are stored or modified. The plugin makes no network access, telemetry, or background timer; only an explicit `update` command contacts the npm registry, read-only. Turning stamps off clears all tracked stamps immediately, and the frame hook is removed when the plugin unloads.

## Development

```sh
bun install
bun run typecheck
bun test
bun run build
```

## License

MIT. See [LICENSE](./LICENSE).
