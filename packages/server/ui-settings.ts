// control-tower display settings (REQ-0026, REQ-0027 Settings › Display): the light/dark choice, the right sidebar width and
// Blue-Print's code text size and line spacing (REQ-0095),
// kept in the central settings (.local/settings, section "ui").
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { CODE_FONT_PATTERN, CODE_GAPS, CODE_SIZE_MAX, CODE_SIZE_MIN, RIGHT_MAX, RIGHT_MIN } from '@control-tower/shared/display.ts';
import { HELP_FEATURES, type HelpFeature } from '@control-tower/shared/help.ts';
import type { SettingsStore } from './settings.ts';

export const themes = ['light', 'dark'] as const;
export type Theme = typeof themes[number];
const SECTION = 'ui';
const helpIds: readonly string[] = HELP_FEATURES.map(f => f.id);
const hidden = (value: unknown) => { const list = (value as { helpHidden?: unknown } | undefined)?.helpHidden; return Array.isArray(list) ? list.filter((id): id is HelpFeature => helpIds.includes(id)) : []; };

export async function readTheme(store: SettingsStore): Promise<Theme> {
  const value = (await store.read(SECTION)).value as { theme?: unknown } | undefined;
  return themes.includes(value?.theme as Theme) ? value!.theme as Theme : 'light';
}

/** The saved numbers as the API returns them. */
function numbers(value: unknown) {
  const saved = (value ?? {}) as { rightWidth?: unknown; codeSize?: unknown; codeGap?: unknown; codeFont?: unknown };
  // The code view's choices are sent only when saved, so the answer for a fresh PC stays as it was.
  return {
    rightWidth: typeof saved.rightWidth === 'number' ? saved.rightWidth : null,
    ...(typeof saved.codeSize === 'number' ? { codeSize: saved.codeSize } : {}),
    ...(typeof saved.codeGap === 'number' ? { codeGap: saved.codeGap } : {}),
    ...(typeof saved.codeFont === 'string' ? { codeFont: saved.codeFont } : {}),
  };
}

export async function uiSettingsRoutes(app: FastifyInstance, o: { settings: SettingsStore; sameOrigin: (request: FastifyRequest) => boolean }) {
  app.get('/api/settings/ui', { schema: { tags: ['settings'], summary: '화면 설정(밝은·어두운 모드, 오른쪽 사이드바 너비, 코드 글꼴·글자·줄간격, 보지 않는 Help)' } },
    async () => { const { value } = await o.settings.read(SECTION); return { theme: await readTheme(o.settings), ...numbers(value), helpHidden: hidden(value) }; });
  app.put('/api/settings/ui', { schema: { tags: ['settings'], summary: '화면 설정 저장(.local, 보낸 항목만 바꿈)',
    body: { type: 'object', additionalProperties: false, minProperties: 1, properties: { theme: { type: 'string', enum: themes }, rightWidth: { type: 'integer', minimum: RIGHT_MIN, maximum: RIGHT_MAX }, codeSize: { type: 'integer', minimum: CODE_SIZE_MIN, maximum: CODE_SIZE_MAX }, codeGap: { type: 'integer', enum: CODE_GAPS }, codeFont: { type: 'string', pattern: CODE_FONT_PATTERN }, helpHidden: { type: 'array', uniqueItems: true, items: { type: 'string', enum: helpIds } } } } } },
  async (request, reply) => {
    if (!o.sameOrigin(request)) return reply.code(403).send({ error: '다른 출처의 요청' });
    // Only the fields sent change, merged inside the store step so a mode switch and a width change at once both stay.
    const { value: next } = await o.settings.update(SECTION, current => ({ value: { ...(current.value as object | undefined), ...(request.body as { theme?: Theme; rightWidth?: number; codeSize?: number; codeGap?: number; codeFont?: string; helpHidden?: HelpFeature[] }) }, secrets: {} }));
    return { theme: themes.includes((next as { theme?: Theme }).theme as Theme) ? (next as { theme: Theme }).theme : 'light', ...numbers(next), helpHidden: hidden(next) };
  });
}
