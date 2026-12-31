// Settings › Common (REQ-0065): the Control-tower DB as one folded row, drawn with KT's connection boxes. Saved when a box is left.
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Zap } from 'lucide-react';
import type { DbConnection } from '@control-tower/shared/settings.ts';
import { toast } from '../toast';
import { dbUrl, EMPTY_DB, type DbParts } from '../settings/dbUrl.ts';
import { api } from './api';
import { DbConnFields } from './components/DbConnFields';
import './styles.css';

export type CtSsh = { host: string; port: string; username: string; pemPath: string };
export type DatabaseConnectProps = { label: string; set: boolean; connection?: DbConnection | null; ssh: CtSsh; badges: ReactNode;
  /** url undefined keeps the stored address; '' removes it. */
  onSave: (url: string | undefined, ssh: CtSsh) => Promise<DbConnection | null> };
const partsOf = (c?: DbConnection | null): DbParts => c ? { host: c.host, port: c.port, database: c.database, user: c.user, password: '', ssl: c.ssl } : EMPTY_DB;

export default function DatabaseConnect({ label, set, connection, ssh: stored, badges, onSave }: DatabaseConnectProps) {
  const [address, setAddress] = useState('');
  const [parts, setParts] = useState(() => partsOf(connection));
  const [ssh, setSsh] = useState(stored);
  const [busy, setBusy] = useState(false);
  const dirtyUrl = useRef(false), dirtySsh = useRef(false);
  // The server keeps the stored password only for the same user and server, so anything else waits for it to be typed.
  const needsPassword = Boolean(connection?.hasPassword && !parts.password
    && (parts.host !== connection.host || parts.port !== connection.port || parts.user !== connection.user || parts.ssl !== connection.ssl
      || ssh.host !== stored.host || Boolean(ssh.host && (ssh.port !== stored.port || ssh.username !== stored.username || ssh.pemPath !== stored.pemPath))));
  const typed = () => address.trim() || (needsPassword ? '' : dbUrl(parts));
  async function commit() {
    if (needsPassword && !address.trim()) return;
    let url = dirtyUrl.current ? typed() || undefined : undefined; // undefined: still incomplete
    if (url) {
      const parsed = URL.canParse(url) ? new URL(url) : null;
      if (!parsed || !/^postgres(ql)?:$/.test(parsed.protocol) || !parsed.hostname || parsed.pathname.length < 2) { toast.error('DB 주소 형식을 확인하세요.'); url = undefined; }
    }
    if (url === undefined && !dirtySsh.current) return;
    if (url !== undefined) dirtyUrl.current = false;
    dirtySsh.current = false;
    try {
      const saved = await onSave(url, ssh);
      if (url && address) { setAddress(''); setParts(partsOf(saved)); }
      else if (url && parts.password) {
        setParts(current => current === parts ? { ...current, password: '' } : current);
      }
      toast.success('DB 접속을 저장했습니다. 서버를 다시 켜면 적용됩니다.');
    } catch (e) { dirtyUrl.current = url !== undefined; dirtySsh.current = true; toast.error((e as Error).message); }
  }
  // Leaving the Settings page removes the boxes without a blur event: save what is left.
  const latest = useRef(commit);
  latest.current = commit;
  useEffect(() => () => { void latest.current(); }, []);
  const change = (nextAddress: string, nextParts: DbParts) => { setAddress(nextAddress); setParts(nextParts); dirtyUrl.current = true; };
  async function pickPem() {
    const picked = await api.sshPickPemFile();
    if (picked) { setSsh(s => ({ ...s, pemPath: picked })); dirtySsh.current = true; }
  }
  async function check() {
    setBusy(true);
    try {
      const input = typed();
      const url = connection && !address.trim() && input === dbUrl(partsOf(connection)) ? undefined : input;
      const response = await fetch('/api/settings/db-test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...(url ? { url } : {}), ssh }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? `실패 ${response.status}`);
      toast.success(result.message);
    } catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); }
  }
  async function clear() {
    const none = { host: '', port: '', username: '', pemPath: '' };
    dirtyUrl.current = dirtySsh.current = false; setAddress(''); setParts(EMPTY_DB); setSsh(none);
    try { await onSave('', none); toast.success('저장한 DB 접속을 지웠습니다.'); } catch (e) { toast.error((e as Error).message); }
  }
  const enter = (e: KeyboardEvent) => { if (e.key === 'Enter' && e.target instanceof HTMLInputElement) void commit(); };
  return <details className="settings-fold" onBlur={() => void commit()} onKeyDown={enter} data-ui-id="settings.common.databaseUrl" data-ui-info="Control-tower DB 접속(비밀번호는 다시 보이지 않음)">
    <summary><span>{label}</span><span className="settings-fold-side">{set && <small>설정됨</small>}{badges}</span></summary>
    <div className="kt-root settings-kt-inline">
      <DbConnFields form={{ ...parts, hasPassword: Boolean(connection?.hasPassword), ssh }} password={parts.password}
        onForm={patch => change('', { ...parts, ...patch })} onPassword={password => change('', { ...parts, password })}
        onSsh={patch => { setSsh(s => ({ ...s, ...patch })); dirtySsh.current = true; }} onPickPem={() => void pickPem()}>
        <div className="db-ssh-field"><label className="db-ssh-label">주소</label>
          <input className="db-ssh-input" autoComplete="off" spellCheck={false} value={address} onChange={e => change(e.target.value, EMPTY_DB)}/></div>
      </DbConnFields>
    </div>
    {ssh.host && <p className="settings-note">서버 환경 변수 CONTROL_TOWER_DB_SSH_FINGERPRINT에 신뢰한 SSH 호스트의 SHA256 지문을 등록하세요.</p>}
    {needsPassword && !address.trim() && <p className="settings-note">비밀번호를 다시 입력해야 저장됩니다.</p>}
    <div className="settings-actions">
      <button type="button" disabled={busy || (needsPassword && !address.trim())} onClick={() => void check()}><Zap size={13}/> 연결 확인</button>
      {set && <button type="button" onClick={() => void clear()}>지우기</button>}
    </div>
  </details>;
}
