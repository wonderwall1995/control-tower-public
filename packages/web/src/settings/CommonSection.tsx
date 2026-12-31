import { useEffect, useState, type ComponentType, type ReactNode } from 'react';
import type { SettingsSectionView } from '@control-tower/shared/settings.ts';
import type { CtSsh, DatabaseConnectProps } from '../key-tagger/DatabaseConnect';

/** Settings › Common (REQ-0065): left is Control-tower itself, right is about the products. Everything saves itself; there is no save button. */
export function CommonSection({ database: Database, hermes, tokens }: { database: ComponentType<DatabaseConnectProps>; hermes: ReactNode; tokens: ReactNode }) {
  const [view, setView] = useState<SettingsSectionView | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    fetch('/api/settings/section/common').then(async r => { if (!r.ok) throw new Error(); setView(await r.json() as SettingsSectionView); }).catch(() => setError('설정을 읽지 못했습니다.'));
  }, []);
  async function saveDatabase(url: string | undefined, ssh: CtSsh) {
    const response = await fetch('/api/settings/section/common', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ values: { sshHost: ssh.host, sshPort: ssh.port, sshUser: ssh.username, sshKey: ssh.pemPath }, secrets: url === undefined ? {} : { databaseUrl: url } }) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? `저장 실패 ${response.status}`);
    setView(result as SettingsSectionView);
    return (result as SettingsSectionView).connection ?? null;
  }
  if (error) return <p>{error}</p>;
  if (!view) return <p>설정을 읽는 중…</p>;
  const field = view.fields.find(f => f.key === 'databaseUrl')!;
  const { set, env } = view.secrets.databaseUrl!;
  const at = (key: string) => String(view.values[key] ?? '');
  return <div className="settings-form" data-ui-id="settings.common" data-ui-info="Common 설정">
    {view.status.length > 0 && <ul className="settings-status" data-ui-id="settings.common.status" data-ui-info="지금 실행 중인 서버가 쓰는 값의 출처(비밀값 없음)">{view.status.map(line => <li key={line}>{line}</li>)}</ul>}
    <div className="settings-split"><div>
      <h3>Control-tower</h3>
      <Database label={field.label} set={set} connection={view.connection} onSave={saveDatabase} ssh={{ host: at('sshHost'), port: at('sshPort'), username: at('sshUser'), pemPath: at('sshKey') }}
        badges={<><small className="settings-badge">재시작 후 적용</small>{!set && env && <small className="settings-badge">지금 환경 변수 값 사용</small>}</>}/>
      {hermes}
    </div><div>
      <h3>제품</h3>
      {tokens}
    </div></div>
  </div>;
}
