import type { RunKind } from '../run-outcome.ts';
// Key-tagger sends every call (reads too) as POST /call/<channel>; only these channels are work (REQ-0023).
// Autosaves of the sheet state (local:save, cache:save, sheet:saveSettings) and reads are left out. `ok:false` is reported from mount.ts.
// Only channels the Web server mounts (local:importFile and workspace:save are Electron-only, mount.test.ts NOT_MOUNTED).
export const ACTION_CHANNELS = new Set(['local:savePreset', 'local:deletePreset', 'local:deleteDownload', 'local:eraseColumn', /* LEGACY(Backup·Clear, REQ-0030): 'local:clearTmp', */
  'db:exportSchemas', 'db:exportTables', 'db:abortExport', 'db:saveSlot', 'db:addSlot', 'db:removeSlot', 'db:renameSlot', 'db:testConnection', 'keyinfo:reindex', 'keyinfo:saveRelations',
  'tc:addTerm', 'ced:generate', 'ced:send', 'hermes:saveConfig', 'hermes:testConnection', 'hermes:vaultTest', /* LEGACY(Lorebook, REQ-0030): 'lorebook:write', 'lorebook:delete', */
  /* LEGACY(Backup·Clear, REQ-0030): 'backup:save', 'backup:restore', 'backup:delete', */ 'product:saveConfig']);
export const runKind: RunKind = (method, route) => {
  if (method !== 'POST') return null;
  if (route === '/upload') return 'CSV 업로드';
  const call = /^\/call\/([^/]+)$/.exec(route);
  const channel = call ? decodeURIComponent(call[1]!) : '';
  return ACTION_CHANNELS.has(channel) ? channel : null;
};
