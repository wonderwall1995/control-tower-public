/** The preset that always exists: the default sheet autosaves here (REQ-0030, was local.json). */
export const TEMP_PRESET = 'temp.json';
/** Names that mean the temp preset: empty, "temp", and "local", its old name. Any letter case: Windows files ignore it. */
export const isTempName = (name: string) => /^(|temp|local)$/i.test(name.trim().replace(/\.json$/i, ''));
