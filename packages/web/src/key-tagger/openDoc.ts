// 지금 화면의 내용이 어느 프리셋 JSON의 것이고, 마지막으로 저장한 내용이 무엇인지 (REQ-0030, DEC-0026).
// temp.json만 언제나 자동 저장한다. 다른 JSON을 열면 그 내용은 temp.json에 가지 않는다.
import { TEMP_PRESET } from '@control-tower/shared/key-tagger/preset.ts'
import type { FolderItem } from '@control-tower/shared/key-tagger/types.ts'

/** name null: 아직 JSON이 없는 시트이거나 읽지 못함. saved null: 막 불러와 기준을 아직 잡지 않음. */
export interface OpenDoc { name: string | null; saved: string | null }
/** 넘어가면 사라질 변경 하나. */
export interface LeaveItem { paneId: 'A' | 'B'; name: string | null; data: LocalPreset; text: string }

interface PresetState {
  folders: FolderItem[]
  fileToFolder: Record<string, string>
  fileSources: LocalPreset['fileSources']
  allColumnWidths: Record<string, Record<string, number>>
  allPageSettings: Record<string, number>
  hiddenFiles: Set<string>
  fileComments: Record<string, string>
  allColumnDeletions: Record<string, string[]>
  allHiddenColumns: Record<string, string[]>
  lorebookIndex: Record<string, string[]>
  activeProduct: string
}

export const presetOf = (s: PresetState, lorebookCategories: string[]): LocalPreset => ({
  folders: s.folders, fileToFolder: s.fileToFolder, fileSources: s.fileSources, columnWidths: s.allColumnWidths, pageSettings: s.allPageSettings,
  hiddenFiles: [...s.hiddenFiles], fileComments: s.fileComments, lorebookCategories, deletedColumns: s.allColumnDeletions, hiddenColumns: s.allHiddenColumns,
  lorebookIndex: s.lorebookIndex, ...(s.activeProduct ? { product: s.activeProduct } : {}),
})

// 키 순서와 상관없이 같은 내용이면 같은 글자가 되게 한다 (고쳤다 되돌리면 다시 "저장됨").
const sorted = (_: string, v: unknown) => v && typeof v === 'object' && !Array.isArray(v)
  ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : v

/** 저장 여부를 비교할 내용. 폴더 접기, 모든 프리셋이 함께 쓰는 제품 목록, 마지막으로 보던 파일은 변경으로 치지 않는다. */
export const textOf = ({ lorebookCategories: _c, activeFile: _a, folders, hiddenFiles, ...rest }: LocalPreset): string =>
  JSON.stringify({ ...rest, folders: folders.map(({ id, name }) => ({ id, name })), hiddenFiles: [...(hiddenFiles ?? [])].sort() }, sorted)

export const isUnsaved = (doc: OpenDoc, text: string) => doc.name !== TEMP_PRESET && doc.saved !== null && doc.saved !== text

/** 시트를 열었을 때의 주인. temp.json을 읽지 못했으면 주인을 두지 않는다: 빈 내용이 자동 저장으로 덮어쓰지 않게. */
export const docOfSheet = (sheet: { isDefault: boolean; jsonFile?: string | null }, data: LocalPreset | null): OpenDoc =>
  ({ name: data ? (sheet.isDefault ? TEMP_PRESET : sheet.jsonFile ?? null) : null, saved: null })
