// Central settings sections (REQ-0027): the server describes each section's fields, the Settings page draws them.
// A value saved here wins over the environment variable named in `env`; the variable is used only while the value is empty.
export type SettingsFieldBase = {
  key: string; label: string; help?: string;
  /** Read once when the server starts: a change applies after a restart. */
  restart?: boolean;
  /** Environment variables used while this value is empty. */
  env?: string[];
};
export type SettingsField = SettingsFieldBase & (
  | { type: 'text'; placeholder?: string; pattern?: string; required?: boolean }
  | { type: 'secret' }
  | { type: 'checkbox' }
  | { type: 'number'; min: number; max: number }
  | { type: 'select'; options: { value: string; label: string }[] }
  /** One value per line. */
  | { type: 'lines'; pattern?: string; max: number }
  /** Repeated groups of text/lines fields, at most `max`. */
  | { type: 'list'; max: number; item: SettingsField[]; unique?: string });

export type SecretState = { set: boolean; env: boolean };
/** The stored database address without its password (REQ-0065). */
export type DbConnection = { host: string; port: string; database: string; user: string; ssl: boolean; hasPassword: boolean };
export type SettingsSectionView = {
  connection?: DbConnection | null;
  id: string; fields: SettingsField[];
  /** Changes when the stored section changes; sent back on save so a newer save elsewhere is not overwritten. */
  version: string;
  /** What the running server uses now, where it differs from what is saved (no secrets). */
  status: string[];
  /** Buttons the section offers (POST …/action/<name>). */
  actions: { name: string; label: string }[];
  /** Plain values (defaults filled in); secrets are never included. */
  values: Record<string, unknown>;
  secrets: Record<string, SecretState>;
  /** Plain fields that are empty here and taken from an environment variable. */
  fromEnv: string[];
};
/** What the page sends: plain values, and for each secret a new value ('' clears it) or nothing (kept). */
export type SettingsSectionInput = { values: Record<string, unknown>; secrets?: Record<string, string>; version?: string };
