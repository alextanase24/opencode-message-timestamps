import { DATE_FORMATS, HOUR_FORMATS } from "./timestamps.js";
import type { DateFormat, HourFormat } from "./timestamps.js";

export type Config = {
  enabled: boolean;
  userMessages: boolean;
  assistantMessages: boolean;
  assistantStartMessages: boolean;
  showDate: boolean;
  showSeconds: boolean;
  showSessionPanel: boolean;
  panelCollapsed: boolean;
  dateFormat: DateFormat;
  datePattern: string;
  hourFormat: HourFormat;
};

export const DEFAULT_CONFIG: Config = Object.freeze({
  enabled: true,
  userMessages: true,
  assistantMessages: true,
  assistantStartMessages: false,
  showDate: true,
  showSeconds: true,
  showSessionPanel: true,
  panelCollapsed: false,
  dateFormat: "locale",
  datePattern: "DD.MM.YYYY",
  hourFormat: "locale",
});

const BOOLEAN_KEYS = [
  "enabled",
  "userMessages",
  "assistantMessages",
  "assistantStartMessages",
  "showDate",
  "showSeconds",
  "showSessionPanel",
  "panelCollapsed",
] as const satisfies readonly (keyof Config)[];

function parseFormat<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  return (allowed as readonly string[]).includes(value) ? (value as T) : undefined;
}

export function validateConfig(input: unknown): Config {
  const config: Config = { ...DEFAULT_CONFIG };
  if (typeof input !== "object" || input === null) {
    return config;
  }
  const source = input as Record<string, unknown>;
  for (const key of BOOLEAN_KEYS) {
    const value: unknown = source[key];
    if (typeof value === "boolean") {
      config[key] = value;
    }
  }
  const dateFormat = parseFormat(source.dateFormat, DATE_FORMATS);
  if (dateFormat !== undefined) {
    config.dateFormat = dateFormat;
  }
  const hourFormat = parseFormat(source.hourFormat, HOUR_FORMATS);
  if (hourFormat !== undefined) {
    config.hourFormat = hourFormat;
  }
  if (typeof source.datePattern === "string" && source.datePattern !== "") {
    config.datePattern = source.datePattern;
  }
  return config;
}

export function isEnabled(config: Config, position: "user" | "assistant" | "assistantStart"): boolean {
  if (!config.enabled) {
    return false;
  }
  if (position === "user") {
    return config.userMessages;
  }
  return position === "assistantStart" ? config.assistantStartMessages : config.assistantMessages;
}
