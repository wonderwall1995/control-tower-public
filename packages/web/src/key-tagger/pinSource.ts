import { blocks } from '@control-tower/shared/safe-room/links.ts'

// 핀이 있는 절의 원문(REQ-0100). 절이 없어졌으면 ''.
export function sectionText(text: string, anchor: string): string {
  return blocks(text).filter(b => b.anchor === anchor).map(b => b.text).join('\n')
}

export async function sectionHash(text: string, anchor: string): Promise<string> {
  const section = sectionText(text, anchor)
  if (!section) return ''
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(section))
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('')
}
