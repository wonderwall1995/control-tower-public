// The connection boxes of KT's Database window, shared with Settings › Common (REQ-0065).
import type { ReactNode } from 'react'
import { FolderOpen } from 'lucide-react'
import { uiId } from '../ui/uiId'

type Ssh = { host: string; port: string; username: string; pemPath: string }
type Fields = { host: string; port: string; database: string; user: string; ssl?: boolean }
interface Props {
  form: Fields & { hasPassword: boolean; ssh: Ssh }
  password: string
  onForm: (patch: Partial<Fields>) => void
  onSsh: (patch: Partial<Ssh>) => void
  onPassword: (value: string) => void
  onPickPem: () => void
  /** Boxes above the host: KT's nickname and folder, Settings' address. */
  children?: ReactNode
}

export function DbConnFields({ form, password, onForm, onSsh, onPassword, onPickPem, children }: Props) {
  return (
    <div className="db-conn-body">
      {children}
      <div className="db-ssh-row">
        <div className="db-ssh-field db-ssh-field--grow" {...uiId('DB.conn-host')}>
          <label className="db-ssh-label">DB 호스트</label>
          <input className="db-ssh-input" value={form.host} onChange={e => onForm({ host: e.target.value })} />
        </div>
        <div className="db-ssh-field db-ssh-field--port" {...uiId('DB.conn-port')}>
          <label className="db-ssh-label">포트</label>
          <input className="db-ssh-input" placeholder="5432" value={form.port} onChange={e => onForm({ port: e.target.value.replace(/[^0-9]/g, '') })} />
        </div>
      </div>
      <div className="db-ssh-field" {...uiId('DB.conn-database')}>
        <label className="db-ssh-label">DB 이름</label>
        <input className="db-ssh-input" value={form.database} onChange={e => onForm({ database: e.target.value })} />
      </div>
      <div className="db-ssh-row">
        <div className="db-ssh-field db-ssh-field--grow" {...uiId('DB.conn-user')}>
          <label className="db-ssh-label">사용자 이름</label>
          <input className="db-ssh-input" value={form.user} onChange={e => onForm({ user: e.target.value })} />
        </div>
        <div className="db-ssh-field db-ssh-field--grow" {...uiId('DB.conn-password')}>
          <label className="db-ssh-label">비밀번호</label>
          <input className="db-ssh-input" type="password" autoComplete="off" placeholder={form.hasPassword ? '저장됨' : ''} value={password} onChange={e => onPassword(e.target.value)} />
        </div>
      </div>

      <label className="db-ssl-row" {...uiId('DB.conn-ssl')} title="켜면 암호화(TLS)로 연결하고 DB 서버의 인증서를 확인합니다. 클라우드 DB(RDS 등)는 보통 켜야 연결됩니다.">
        <input type="checkbox" checked={!!form.ssl} onChange={e => onForm({ ssl: e.target.checked })} />
        <span>SSL/TLS로 연결 (서버 인증서 확인)</span>
      </label>

      <div className="db-conn-sub" {...uiId('DB.ssh')}>SSH 터널 (선택)</div>
      <div className="db-ssh-row">
        <div className="db-ssh-field db-ssh-field--grow" {...uiId('DB.ssh-host')}>
          <label className="db-ssh-label">호스트</label>
          <input className="db-ssh-input" value={form.ssh.host} onChange={e => onSsh({ host: e.target.value })} />
        </div>
        <div className="db-ssh-field db-ssh-field--port" {...uiId('DB.ssh-port')}>
          <label className="db-ssh-label">포트</label>
          <input className="db-ssh-input" placeholder="22" value={form.ssh.port} onChange={e => onSsh({ port: e.target.value.replace(/[^0-9]/g, '') })} />
        </div>
      </div>
      <div className="db-ssh-field" {...uiId('DB.ssh-user')}>
        <label className="db-ssh-label">사용자 이름</label>
        <input className="db-ssh-input" value={form.ssh.username} onChange={e => onSsh({ username: e.target.value })} />
      </div>
      <div className="db-ssh-field" {...uiId('DB.ssh-key-field')}>
        <label className="db-ssh-label">키 경로</label>
        <div className="db-ssh-pem-row" {...uiId('DB.ssh-key')}>
          <span className="db-ssh-pem-path" title={form.ssh.pemPath}>
            {form.ssh.pemPath || '등록된 키가 없습니다'}
          </span>
          <button type="button" className="db-ssh-pem-btn" onClick={onPickPem} title="PEM 파일 선택">
            <FolderOpen size={13} />
          </button>
        </div>
      </div>
    </div>
  )
}
