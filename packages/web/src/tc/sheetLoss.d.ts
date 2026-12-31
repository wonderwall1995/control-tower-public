export function lostCells(preview: { rows: Array<{ id: string; fields: Record<string, string> }>; change: Array<{ id: string; changes: Array<{ field: string; before: string }> }> }): number;
