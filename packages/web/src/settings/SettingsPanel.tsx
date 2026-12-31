import { FontSetting } from '../blue-print/FontSetting';
import { Suspense, useEffect, useState, type ComponentType, type ReactNode } from 'react';
import { LIMIT_RANGE, type BtsKind, type GitTrackerLimits, type GitTrackerSettings, type GitTrackerSettingsInput } from '@control-tower/shared/git-tracker.ts';
import type { SettingsField, SettingsSectionView } from '@control-tower/shared/settings.ts';
import { RIGHT_DEFAULT, RIGHT_MAX, RIGHT_MIN } from '@control-tower/shared/display.ts';
import { HELP_FEATURES } from '@control-tower/shared/help.ts';
import { setHelpHidden, useHiddenHelp } from '../help/store';
import { toast } from '../toast';
import { chooseTheme, useTheme, type Theme } from '../theme';
import { setRightWidth, useRightWidth } from '../rightSidebar';
import { DoorIcon, FactoryIcon } from '../icons';
import { CommonSection } from './CommonSection';
import type { DatabaseConnectProps } from '../key-tagger/DatabaseConnect';

// control-tower central settings (REQ-0024): one place for every feature's settings, stored by the server in .local.
// Shown inside page.overview; any page goes there with openSettings(). Secrets are typed in but never shown back: the server only says whether they are set.
export const OPEN_SETTINGS = 'control-tower:open-settings';
/** Settings Header (REQ-0027): Common · Display · API · TC · KT · RD · GT, then the API Factory and Safe-room buttons. */
export type SettingsTab = 'common' | 'display' | 'api' | 'tc' | 'kt' | 'rd' | 'gt' | 'bp' | 'sc' | 'api-factory' | 'safe-room';
let requested: SettingsTab = 'common';
export function openSettings(tab: SettingsTab = 'common') { requested = tab; window.dispatchEvent(new Event(OPEN_SETTINGS)); }

type Secret = { value: string; clear: boolean };
const emptySecret = (): Secret => ({ value: '', clear: false });
const secretInput = (s: Secret) => (s.clear ? '' : s.value || undefined);

// Every secret shows as twelve marks, stored or typed, so its length is never seen.
const MASK = '*'.repeat(12);
const typedSecret = (shown: string, held: string) => shown.startsWith(MASK) ? held + shown.slice(MASK.length) : MASK.startsWith(shown) ? '' : shown;

function SecretField({ label, set, secret, onChange, id }: { label: string; set: boolean; secret: Secret; onChange: (s: Secret) => void; id: string }) {
  return <label className="settings-field" data-ui-id={id} data-ui-info={`${label}(비밀값, 화면에 다시 보이지 않음)`}>
    <span>{label} <small>{set ? (secret.clear ? '지움 예정' : '설정됨') : '없음'}</small></span>
    <input type="text" autoComplete="off" spellCheck={false} value={(secret.value || set) && !secret.clear ? MASK : ''} disabled={secret.clear} onFocus={e => e.target.select()}
      onChange={e => onChange({ ...secret, value: typedSecret(e.target.value, secret.value) })}/>
    {set && <label className="settings-inline"><input type="checkbox" checked={secret.clear} onChange={e => onChange({ value: '', clear: e.target.checked })}/>지우기</label>}
  </label>;
}

// Unsaved GT input survives closing the window or switching tabs, like the other sections (plain values only, never secrets).
type GtPlain = { limits: GitTrackerLimits; pollMinutes: number; account: string; kind: BtsKind | null; testrail: { url: string; user: string }; jira: { url: string; email: string; project: string } };
let gtDraft: GtPlain | null = null;

function GitTrackerSection({ settings, onSaved }: { settings: GitTrackerSettings; onSaved: (s: GitTrackerSettings) => void }) {
  const stored = { pollMinutes: settings.github.pollMinutes, account: settings.github.account ?? '', limits: settings.limits, kind: settings.bts.kind,
    testrail: { url: settings.bts.testrail.url, user: settings.bts.testrail.user }, jira: { url: settings.bts.jira.url, email: settings.bts.jira.email, project: settings.bts.jira.project } };
  const [start] = useState(() => gtDraft ?? stored);
  const [pollMinutes, setPollMinutes] = useState(start.pollMinutes);
  const [account, setAccount] = useState(start.account);
  const [accounts, setAccounts] = useState<{ id: string; login: string }[]>([]);
  useEffect(() => {
    fetch('/api/settings/github-tokens').then(async response => {
      if (!response.ok) throw new Error();
      setAccounts((await response.json()).tokens);
    }).catch(() => toast.error('GitHub 계정 목록을 읽지 못했습니다.'));
  }, []);
  const [limits, setLimits] = useState<GitTrackerLimits>(start.limits);
  const [kind, setKind] = useState<BtsKind | null>(start.kind);
  const [testrail, setTestrail] = useState(start.testrail);
  const [jira, setJira] = useState(start.jira);
  const [trKey, setTrKey] = useState(emptySecret), [jiraToken, setJiraToken] = useState(emptySecret);
  const typed: GtPlain = { pollMinutes, account, limits, kind, testrail, jira };
  const unsaved = JSON.stringify(typed) !== JSON.stringify(stored);
  useEffect(() => { gtDraft = unsaved ? typed : null; });
  const [saving, setSaving] = useState(false);
  async function save() {
    const body: GitTrackerSettingsInput = {
      github: { pollMinutes, account }, limits,
      bts: { kind, testrail: { ...testrail, apiKey: secretInput(trKey) }, jira: { ...jira, apiToken: secretInput(jiraToken) } },
    };
    setSaving(true);
    try {
      const response = await fetch('/api/settings/git-tracker', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? `저장 실패 ${response.status}`);
      gtDraft = null;
      onSaved(result as GitTrackerSettings);
      setTrKey(emptySecret()); setJiraToken(emptySecret());
      toast.success('GT 설정을 저장했습니다.');
    } catch (error) { toast.error((error as Error).message); }
    finally { setSaving(false); }
  }
  return <form className="settings-form" onSubmit={e => { e.preventDefault(); void save(); }} data-ui-id="settings.git-tracker" data-ui-info="GT 설정: GitHub 계정·동기화·BTS">
    {unsaved && <p className="settings-note">저장하지 않은 입력이 있습니다.</p>}
    <div className="settings-split"><div>
    <fieldset><legend>GitHub</legend>
      <label className="settings-field"><span>GitHub 계정</span>
        <select value={account} onChange={e => setAccount(e.target.value)} data-ui-id="settings.git-tracker.account" data-ui-info="GT에서 사용할 공통 GitHub 계정">
          <option value="">첫 번째 등록 계정</option>
          {account && !accounts.some(a => a.id === account) && <option value={account}>계정 다시 선택 필요</option>}
          {accounts.map((a, i) => <option key={a.id} value={a.id}>{a.login} · {i + 1}</option>)}
        </select>
      </label>
      {!accounts.length && <p className="settings-note">Common에서 GitHub 토큰을 등록하세요.</p>}
      <label className="settings-field"><span>감시 주기(분)</span><input type="number" min={1} max={1440} value={pollMinutes} onChange={e => setPollMinutes(Number(e.target.value))}/></label>
      <p className="settings-note">PR 신호(github-app → POST /api/git-tracker/events)는 API 탭의 수신 토큰으로 받습니다.</p>
    </fieldset>
    <fieldset data-ui-id="settings.git-tracker.limits" data-ui-info="GT 동기화 한도"><legend>동기화 한도</legend>
      {([['pulls', '저장소마다 최근 변경 PR 수(GitHub 최대 100)'], ['timelinePages', '타임라인 페이지 수(페이지당 100개)'], ['list', '화면 목록 최대 수'], ['board', '보드 항목 수(GitHub 최대 100)']] as [keyof GitTrackerLimits, string][]).map(([key, label]) =>
        <label key={key} className="settings-field"><span>{label}</span><input type="number" min={LIMIT_RANGE[key][0]} max={LIMIT_RANGE[key][1]} value={limits[key]} onChange={e => setLimits({ ...limits, [key]: Number(e.target.value) })}/></label>)}
    </fieldset>
    </div><div>
    <fieldset><legend>BTS</legend>
      <label className="settings-field"><span>종류</span><select value={kind ?? ''} onChange={e => setKind((e.target.value || null) as BtsKind | null)} data-ui-id="settings.git-tracker.bts" data-ui-info="BTS 종류">
        <option value="">없음</option><option value="projects-v2">GitHub ProjectsV2</option><option value="testrail">TestRail(설정만)</option><option value="jira">Jira(설정만)</option></select></label>
      {kind === 'testrail' && <>
        <label className="settings-field"><span>TestRail 주소</span><input value={testrail.url} placeholder="https://" onChange={e => setTestrail({ ...testrail, url: e.target.value })}/></label>
        <label className="settings-field"><span>사용자</span><input value={testrail.user} onChange={e => setTestrail({ ...testrail, user: e.target.value })}/></label>
        <SecretField id="settings.git-tracker.testrail-key" label="API 키" set={settings.bts.testrail.apiKeySet} secret={trKey} onChange={setTrKey}/>
      </>}
      {kind === 'jira' && <>
        <label className="settings-field"><span>Jira 주소</span><input value={jira.url} placeholder="https://" onChange={e => setJira({ ...jira, url: e.target.value })}/></label>
        <label className="settings-field"><span>이메일</span><input value={jira.email} onChange={e => setJira({ ...jira, email: e.target.value })}/></label>
        <label className="settings-field"><span>프로젝트 키</span><input value={jira.project} onChange={e => setJira({ ...jira, project: e.target.value })}/></label>
        <SecretField id="settings.git-tracker.jira-token" label="API 토큰" set={settings.bts.jira.apiTokenSet} secret={jiraToken} onChange={setJiraToken}/>
      </>}
      {(kind === 'testrail' || kind === 'jira') && <p className="settings-note">연결 정보만 저장합니다. 조회·쓰기는 후속입니다.</p>}
    </fieldset>
    </div></div>
    <p className="settings-note">설정은 서버의 .local/settings에 저장됩니다(Git 밖). 비밀값은 화면에 다시 보이지 않습니다.</p>
    <div className="settings-actions"><button type="submit" disabled={saving} data-ui-id="settings.git-tracker.save" data-ui-info="GT 설정 저장">{saving ? '저장 중…' : '저장'}</button></div>
  </form>;
}

// ── Common sections drawn from the server's description (REQ-0027) ──
type Local = Record<string, unknown>;
// Lines are edited as one text and split when saved, so typing a new line is not swallowed.
const toLocal = (f: SettingsField, v: unknown): unknown => f.type === 'lines' ? (v as string[] ?? []).join('\n')
  : f.type === 'list' ? (v as Local[] ?? []).map(row => Object.fromEntries(f.item.map(it => [it.key, toLocal(it, row[it.key])]))) : v;
const toWire = (f: SettingsField, v: unknown): unknown => f.type === 'lines' ? String(v ?? '').split('\n')
  : f.type === 'list' ? (v as Local[]).map(row => Object.fromEntries(f.item.map(it => [it.key, toWire(it, row[it.key])]))) : v;
const blankRow = (f: Extract<SettingsField, { type: 'list' }>) => Object.fromEntries(f.item.map(it => [it.key, '']));

function Hint({ field, fromEnv }: { field: SettingsField; fromEnv?: boolean }) {
  return <>{field.restart && <small className="settings-badge">재시작 후 적용</small>}
    {fromEnv && <small className="settings-badge">지금 환경 변수 값 사용</small>}
    {(field.help || field.env) && <small className="settings-help">{[field.help, field.env && `비어 있으면 ${field.env.join(' · ')}`].filter(Boolean).join(' / ')}</small>}</>;
}

function FieldInput({ field, value, onChange, uiId }: { field: SettingsField; value: unknown; onChange: (v: unknown) => void; uiId: string }) {
  switch (field.type) {
    case 'checkbox': return <input type="checkbox" checked={value === true} onChange={e => onChange(e.target.checked)} data-ui-id={uiId} data-ui-info={field.label}/>;
    case 'number': return <input type="number" min={field.min} max={field.max} value={value as number} onChange={e => onChange(Number(e.target.value))} data-ui-id={uiId} data-ui-info={field.label}/>;
    case 'select': return <select value={value as string} onChange={e => onChange(e.target.value)} data-ui-id={uiId} data-ui-info={field.label}>{field.options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select>;
    case 'lines': return <textarea rows={3} spellCheck={false} value={value as string} onChange={e => onChange(e.target.value)} data-ui-id={uiId} data-ui-info={field.label}/>;
    case 'list': {
      const rows = value as Local[];
      return <div className="settings-list" data-ui-id={uiId} data-ui-info={`${field.label}(최대 ${field.max}개)`}>
        {rows.map((row, i) => <fieldset key={i} className="settings-list-item"><legend>{i + 1}</legend>
          {field.item.map(it => <label key={it.key} className="settings-field"><span>{it.label}</span>
            <FieldInput field={it} value={row[it.key]} uiId={`${uiId}.${i + 1}.${it.key}`} onChange={v => onChange(rows.map((r, j) => j === i ? { ...r, [it.key]: v } : r))}/></label>)}
          <button type="button" onClick={() => onChange(rows.filter((_, j) => j !== i))}>삭제</button>
        </fieldset>)}
        {rows.length < field.max && <button type="button" onClick={() => onChange([...rows, blankRow(field)])}>+ 추가 ({rows.length}/{field.max})</button>}
      </div>;
    }
    default: return <input value={value as string} placeholder={'placeholder' in field ? field.placeholder : undefined} onChange={e => onChange(e.target.value)} data-ui-id={uiId} data-ui-info={field.label}/>;
  }
}

// Unsaved edits of each section survive switching tabs (memory only, plain values only: secrets are never kept around).
const drafts = new Map<string, { version: string; values: Local }>();

// Which fields go to the right half (REQ-0051: every Settings tab is split in two, A | B); the rest stay left.
const RIGHT_FIELDS: Record<string, string[]> = { api: ['workerUrl', 'workerToken'], 'safe-room': ['tc'] };
// Not drawn but still sent back on save: the factory takes repositories from the GitHub token now (REQ-0053).
const HIDDEN_FIELDS: Record<string, string[]> = { 'api-factory': ['targets'] };

function SectionForm({ id, title, aside }: { id: string; title: string; aside?: ReactNode }) {
  const [view, setView] = useState<SettingsSectionView | null>(null);
  const [values, setValuesState] = useState<Local>({});
  const [secrets, setSecrets] = useState<Record<string, Secret>>({});
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const setValues = (next: Local) => { setValuesState(next); if (view) drafts.set(id, { version: view.version, values: next }); };
  const take = (v: SettingsSectionView, keepDraft = false) => {
    const draft = keepDraft ? drafts.get(id) : undefined;
    if (!keepDraft) drafts.delete(id);
    setView(v);
    setConflict(null);
    setValuesState(draft?.values ?? Object.fromEntries(v.fields.filter(f => f.type !== 'secret').map(f => [f.key, toLocal(f, v.values[f.key])])));
    setSecrets(Object.fromEntries(v.fields.filter(f => f.type === 'secret').map(f => [f.key, emptySecret()])));
    // A draft started on an older version still saves against that version, so the server refuses it instead of overwriting.
    if (draft && draft.version !== v.version) setConflict('저장하지 않은 입력이 있는 동안 다른 곳에서 이 설정이 바뀌었습니다.');
  };
  const load = (keepDraft: boolean) => fetch(`/api/settings/section/${id}`).then(async r => { if (!r.ok) throw new Error(); take(await r.json() as SettingsSectionView, keepDraft); }).catch(() => setError('설정을 읽지 못했습니다.'));
  useEffect(() => { void load(true); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  async function act(name: string) {
    try {
      const response = await fetch(`/api/settings/section/${id}/action/${name}`, { method: 'POST' });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? `실패 ${response.status}`);
      take(result as SettingsSectionView);
      toast.success(result.message);
    } catch (e) { toast.error((e as Error).message); }
  }
  async function save() {
    if (!view) return;
    setSaving(true);
    try {
      const body = { values: Object.fromEntries(view.fields.filter(f => f.type !== 'secret').map(f => [f.key, toWire(f, values[f.key])])),
        secrets: Object.fromEntries(Object.entries(secrets).map(([k, s]) => [k, secretInput(s)]).filter(([, v]) => v !== undefined)),
        version: drafts.get(id)?.version ?? view.version };
      const response = await fetch(`/api/settings/section/${id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const result = await response.json();
      if (response.status === 409) { setConflict(result.error); return; }
      if (!response.ok) throw new Error(result.error ?? `저장 실패 ${response.status}`);
      take(result as SettingsSectionView);
      toast.success(`${title} 설정을 저장했습니다.${view.fields.some(f => f.restart) ? ' "재시작 후 적용" 항목은 서버를 다시 켜야 적용됩니다.' : ''}`);
    } catch (e) { toast.error((e as Error).message); }
    finally { setSaving(false); }
  }
  if (error) return <p>{error}</p>;
  if (!view) return <p>설정을 읽는 중…</p>;
  const column = (right: boolean) => view.fields.filter(f => !HIDDEN_FIELDS[id]?.includes(f.key) && (RIGHT_FIELDS[id]?.includes(f.key) ?? false) === right).map(f => f.type === 'secret'
    ? <div key={f.key}><SecretField id={`settings.${id}.${f.key}`} label={f.label} set={view.secrets[f.key]!.set} secret={secrets[f.key] ?? emptySecret()} onChange={s => setSecrets({ ...secrets, [f.key]: s })}/>
      <Hint field={f} fromEnv={!view.secrets[f.key]!.set && view.secrets[f.key]!.env}/></div>
    : f.type === 'list'
      ? <fieldset key={f.key}><legend>{f.label}</legend><Hint field={f}/><FieldInput field={f} value={values[f.key]} uiId={`settings.${id}.${f.key}`} onChange={v => setValues({ ...values, [f.key]: v })}/></fieldset>
      : <label key={f.key} className="settings-field"><span>{f.label}</span><FieldInput field={f} value={values[f.key]} uiId={`settings.${id}.${f.key}`} onChange={v => setValues({ ...values, [f.key]: v })}/>
        <Hint field={f} fromEnv={view.fromEnv.includes(f.key)}/></label>);
  return <form className="settings-form" onSubmit={e => { e.preventDefault(); void save(); }} data-ui-id={`settings.${id}`} data-ui-info={`${title} 설정`}>
    {view.status.length > 0 && <ul className="settings-status" data-ui-id={`settings.${id}.status`} data-ui-info="지금 실행 중인 서버가 쓰는 값의 출처(비밀값 없음)">{view.status.map(line => <li key={line}>{line}</li>)}</ul>}
    {conflict && <p className="settings-conflict" role="alert">{conflict} <button type="button" onClick={() => void load(false)}>입력을 버리고 다시 읽기</button></p>}
    {drafts.has(id) && !conflict && <p className="settings-note">저장하지 않은 입력이 있습니다.</p>}
    <div className="settings-split"><div>{column(false)}</div><div>{column(true)}{aside}</div></div>
    <p className="settings-note">설정은 서버의 .local/settings에 저장됩니다(Git 밖). 저장한 값이 있으면 환경 변수보다 우선합니다. 비밀값은 화면에 다시 보이지 않습니다.</p>
    {view.actions.filter(a => a.name !== 'import-targets').map(a => <div key={a.name} className="settings-actions"><button type="button" onClick={() => void act(a.name)} data-ui-id={`settings.${id}.${a.name}`} data-ui-info={a.label}>{a.label}</button></div>)}
    <div className="settings-actions"><button type="submit" disabled={saving || Boolean(conflict)} data-ui-id={`settings.${id}.save`} data-ui-info={`${title} 설정 저장`}>{saving ? '저장 중…' : '저장'}</button></div>
  </form>;
}

function HelpSetting() {
  const hidden = useHiddenHelp();
  return <fieldset className="settings-help" data-ui-id="settings.display.help" data-ui-info="Help 보기: 끄면 Logo 클릭이 Help 대신 원래 동작">
    <legend>Help 보기</legend>
    {HELP_FEATURES.map(f => <label key={f.id}><input type="checkbox" checked={!hidden.includes(f.id)} onChange={e => void setHelpHidden(f.id, !e.target.checked)}/> {f.name}</label>)}
  </fieldset>;
}

/** Display: applied at once, like the header's [W]/[D] button and the sidebar drag (both saved to .local). */
function DisplaySection() {
  const theme = useTheme(), width = useRightWidth();
  // Typed as text and applied on Enter or leaving the field, so "350" is not clamped to 480 at its first digit.
  const [typed, setTyped] = useState<string | null>(null);
  const commit = () => { if (typed !== null) { const n = Number(typed); if (typed.trim() && Number.isFinite(n)) setRightWidth(n); setTyped(null); } };
  return <div className="settings-form" data-ui-id="settings.display" data-ui-info="Display 설정: 화면 모드·오른쪽 사이드바 너비(바로 적용)">
    <div className="settings-split"><div>
    <label className="settings-field"><span>화면 모드</span><select value={theme} onChange={e => void chooseTheme(e.target.value as Theme)} data-ui-id="settings.display.theme" data-ui-info="밝은·어두운 화면">
      <option value="light">밝은 화면(W)</option><option value="dark">어두운 화면(D)</option></select></label>
    </div><div>
    <label className="settings-field"><span>오른쪽 사이드바 너비(px, 모든 탭 공통)</span><input type="number" min={RIGHT_MIN} max={RIGHT_MAX} step={10} value={typed ?? width}
      onChange={e => setTyped(e.target.value)} onBlur={commit} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); commit(); } }} data-ui-id="settings.display.right-width" data-ui-info={`오른쪽 사이드바 너비 ${RIGHT_MIN}~${RIGHT_MAX}`}/>
      <small className="settings-help">기본 {RIGHT_DEFAULT}, {RIGHT_MIN}~{RIGHT_MAX}(벗어나면 가까운 끝으로). Enter 또는 칸을 나가면 적용. 사이드바 가장자리를 끌어도 바뀝니다.</small></label>
    </div></div>
    <p className="settings-note">바꾸면 바로 적용되고 .local/settings에 저장됩니다.</p>
    <HelpSetting/>
  </div>;
}

/** GitHub tokens every feature shares (API Factory, GT; REQ-0053): up to six, shown only as marks. */
function GitHubTokens() {
  const [list, setList] = useState<{ max: number; tokens: { id: string; login: string }[] } | null>(null);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  async function send(path: string, init?: RequestInit) {
    setBusy(true);
    try {
      const response = await fetch('/api/settings/github-tokens' + path, init);
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.error ?? result?.message ?? `실패 ${response.status}`);
      setList(result);
      setTyped('');
    } catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); }
  }
  useEffect(() => { void send(''); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const add = () => { if (typed && !busy) void send('', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: typed }) }); };
  const full = !!list && list.tokens.length >= list.max;
  return <details className="settings-fold" data-ui-id="settings.common.github" data-ui-info="전역 GitHub 토큰(API Factory·GT 공용, 최대 6개)">
    <summary><span>GitHub 토큰</span><span className="settings-fold-side">{list && <small>{list.tokens.length}/{list.max}</small>}</span></summary>
    {list?.tokens.map(t => <div key={t.id} className="settings-actions"><span>{t.login}</span><code>{MASK}</code>
      <button type="button" disabled={busy} onClick={() => { if (window.confirm(`${t.login}의 토큰을 지울까요?`)) void send('/' + t.id, { method: 'DELETE' }); }}>지우기</button></div>)}
    {!full && <label className="settings-field"><span>새 토큰</span>
      <input type="text" autoComplete="off" spellCheck={false} value={typed ? MASK : ''} onFocus={e => e.target.select()} onBlur={add}
        onChange={e => setTyped(typedSecret(e.target.value, typed))} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} data-ui-id="settings.common.github.token"/></label>}
  </details>;
}

function GitTrackerTab() {
  const [pr, setPr] = useState<GitTrackerSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    fetch('/api/settings/git-tracker').then(async r => { if (!r.ok) throw new Error(); setPr(await r.json() as GitTrackerSettings); }).catch(() => setError('설정을 읽지 못했습니다.'));
  }, []);
  return error ? <p>{error}</p> : !pr ? <p>설정을 읽는 중…</p> : <GitTrackerSection key={JSON.stringify(pr)} settings={pr} onSaved={setPr}/>;
}

const TEXT_TABS: [SettingsTab, string][] = [['common', 'Common'], ['display', 'Display'], ['api', 'API'], ['tc', 'TC'], ['kt', 'KT'], ['rd', 'RD'], ['gt', 'GT'], ['bp', 'BP'], ['sc', 'SC']];

/** The Settings body inside page.overview: a Header of sections, each read from the server when shown. */
/** `kt`: KT's own settings windows, connected by main.tsx (features plug into Settings at the entry point). */
export default function SettingsPanel({ kt: KtSettings, hermes: Hermes, database: Database }: { kt: ComponentType; hermes: ComponentType; database: ComponentType<DatabaseConnectProps> }) {
  const [tab, setTab] = useState<SettingsTab>(requested);
  useEffect(() => {
    const follow = () => setTab(requested);
    window.addEventListener(OPEN_SETTINGS, follow);
    return () => window.removeEventListener(OPEN_SETTINGS, follow);
  }, []);
  const button = (id: SettingsTab, label: string, content: ReactNode = label) =>
    <button key={id} type="button" aria-pressed={tab === id} aria-label={label} title={label} onClick={() => setTab(id)} data-ui-id={`settings.header.${id}`} data-ui-info={`설정 구역 ${label}`}>{content}</button>;
  return <div data-ui-id="settings" data-ui-info="control-tower 공통 설정(page.overview 안)">
    <nav className="settings-tabs" aria-label="설정 구역" data-ui-id="settings.header" data-ui-info="설정 Header: Common·Display·API·TC·KT·RD·GT·BP·SC·API Factory·Safe-room">
      {TEXT_TABS.map(([id, label]) => button(id, label))}
      <span className="settings-tabs-gap"/>
      {button('api-factory', 'API Factory', <FactoryIcon/>)}
      {button('safe-room', 'Safe-room', <DoorIcon/>)}
    </nav>
    {tab === 'common' && <Suspense key="common" fallback={<p>불러오는 중…</p>}><CommonSection database={Database} hermes={<Hermes/>} tokens={<GitHubTokens/>}/></Suspense>}
    {tab === 'display' && <DisplaySection/>}
    {tab === 'api' && <SectionForm key="api" id="api" title="API"/>}
    {tab === 'tc' && <SectionForm key="tc" id="tc" title="TC" aside={<p className="settings-note">시트·열·축 매핑은 TC 자체 설정(data/tc/tc-to-json.config.json)입니다.</p>}/>}
    {tab === 'kt' && <Suspense fallback={<p>불러오는 중…</p>}><KtSettings/></Suspense>}
    {tab === 'bp' && <div className="settings-split" data-ui-id="settings.bp" data-ui-info="Blue-Print 설정"><div><FontSetting/></div><div/></div>}
    {tab === 'sc' && <SectionForm key="sc" id="security-checker" title="SC" aside={<p className="settings-note">GitHub 계정은 Common 탭의 토큰을 씁니다. AI 코드 검토는 Control Tower 저장소만 Claude Sonnet(Medium)으로 실행합니다.</p>}/>}
    {tab === 'rd' && <div className="settings-split" data-ui-id="settings.rd" data-ui-info="RD 설정(없음)"><div><p className="settings-note">RD에는 공통 설정이 없습니다.</p></div><div><p className="settings-note">편집 문서(Figma·PNG 묶음 등)는 RD 안에서 다룹니다.</p></div></div>}
    {tab === 'gt' && <GitTrackerTab/>}
    {tab === 'api-factory' && <SectionForm key="api-factory" id="api-factory" title="API Factory"/>}
    {tab === 'safe-room' && <SectionForm key="safe-room" id="safe-room" title="Safe-room" aside={<p className="settings-note">공유하지 않을 문서 등 Git 공유 설정은 후속입니다.</p>}/>}
  </div>;
}
