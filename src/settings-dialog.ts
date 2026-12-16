import type { Config } from "./config.js";
import { DATE_FORMATS, HOUR_FORMATS } from "./timestamps.js";

type BooleanConfigKey = {
  [K in keyof Config]: Config[K] extends boolean ? K : never;
}[keyof Config];

export type SettingsKey = Exclude<BooleanConfigKey, "panelCollapsed">;

type CycleKey = "dateFormat" | "hourFormat";

export type SettingsRow =
  | { readonly key: SettingsKey; readonly kind: "boolean" }
  | { readonly key: CycleKey; readonly kind: "cycle"; readonly values: readonly string[] };

export const SETTINGS_KEYS: readonly SettingsKey[] = Object.freeze([
  "enabled",
  "userMessages",
  "assistantMessages",
  "assistantStartMessages",
  "showDate",
  "showSeconds",
  "showSessionPanel",
]);

export const SETTINGS_ROWS: readonly SettingsRow[] = Object.freeze([
  ...SETTINGS_KEYS.map((key): SettingsRow => ({ key, kind: "boolean" })),
  { key: "dateFormat", kind: "cycle", values: DATE_FORMATS },
  { key: "hourFormat", kind: "cycle", values: HOUR_FORMATS },
]);

const PATTERN_KEY = "datePattern";
const PATTERN_ROW_TITLE = "Edit date pattern…";
const DONE_VALUE = "done";

export type SettingsDialogOption = {
  readonly title: string;
  readonly value: string;
};

export type SettingsDialog = {
  select(options: {
    title: string;
    options: readonly SettingsDialogOption[];
    current?: string;
  }): Promise<string | undefined>;
  prompt(options: {
    title: string;
    description?: string;
    placeholder?: string;
    value?: string;
  }): Promise<string | undefined>;
  alert(options: { title: string; message: string }): Promise<void>;
};

export function settingsOptionTitle(key: SettingsKey, value: boolean): string {
  return `${key}: ${value ? "on" : "off"}`;
}

export function settingsRowTitle(row: SettingsRow, config: Config): string {
  return `${row.key}: ${describeSetting(config, row.key)}`;
}

export function toggleSetting(config: Config, key: SettingsKey): Config {
  const next: Config = { ...config };
  next[key] = !config[key];
  return next;
}

export function cycleSetting(config: Config, key: CycleKey): Config {
  const next: Config = { ...config };
  if (key === "dateFormat") {
    next.dateFormat = nextValue(DATE_FORMATS, config.dateFormat);
  } else {
    next.hourFormat = nextValue(HOUR_FORMATS, config.hourFormat);
  }
  return next;
}

function nextValue<T extends string>(values: readonly T[], current: T): T {
  const next = values[(values.indexOf(current) + 1) % values.length];
  return next ?? current;
}

function describeSetting(config: Config, key: keyof Config): string {
  const value = config[key];
  return typeof value === "boolean" ? (value ? "on" : "off") : value;
}

function settingsRow(value: string): SettingsRow | null {
  for (const row of SETTINGS_ROWS) {
    if (row.key === value) {
      return row;
    }
  }
  return null;
}

export async function openSettingsDialog(
  dialog: SettingsDialog,
  getConfig: () => Config,
  apply: (next: Config) => void,
  save: (next: Config) => string | null,
  onError: (error: unknown) => void = () => {},
): Promise<void> {
  try {
    let active: string | undefined;
    for (;;) {
      const current = getConfig();
      const choice = await dialog.select({
        title: "Message timestamp settings",
        options: [
          ...SETTINGS_ROWS.map((row) => ({ title: settingsRowTitle(row, current), value: row.key })),
          { title: PATTERN_ROW_TITLE, value: PATTERN_KEY },
          { title: "Done", value: DONE_VALUE },
        ],
        current: active,
      });
      if (choice === undefined || choice === DONE_VALUE) {
        return;
      }
      if (choice === PATTERN_KEY) {
        active = PATTERN_KEY;
        const next = await promptPattern(dialog, current);
        if (next === null) {
          continue;
        }
        if (save(next) === null) {
          await alertNotSaved(dialog, current, PATTERN_KEY);
          continue;
        }
        apply(next);
        continue;
      }
      const row = settingsRow(choice);
      if (row === null) {
        return;
      }
      const next = row.kind === "boolean" ? toggleSetting(current, row.key) : cycleSetting(current, row.key);
      active = row.key;
      if (save(next) === null) {
        await alertNotSaved(dialog, current, row.key);
        continue;
      }
      apply(next);
    }
  } catch (error) {
    onError(error);
  }
}

async function promptPattern(dialog: SettingsDialog, config: Config): Promise<Config | null> {
  // DialogPromptOptions: { title: string; description?: string; placeholder?: string; value?: string }
  const answer = await dialog.prompt({ title: "Date pattern", value: config.datePattern });
  if (answer === undefined) {
    return null;
  }
  const pattern = answer.trim();
  if (pattern === "") {
    await dialog.alert({
      title: "Date pattern not saved",
      message: `The pattern cannot be empty; it stays ${config.datePattern}.`,
    });
    return null;
  }
  return { ...config, datePattern: pattern };
}

async function alertNotSaved(dialog: SettingsDialog, config: Config, key: keyof Config): Promise<void> {
  await dialog.alert({
    title: "Settings not saved",
    message: `Could not write ${key}; it stays ${describeSetting(config, key)}.`,
  });
}
