// Settings › KT (REQ-0027, REQ-0030), provided by KT and connected to Settings in main.tsx: the same DB slot window as inside KT (Hermes moved to Common, REQ-0065), so both places edit one stored value.
// The added DBs (up to 12) are managed here: add, nickname, delete, and edit opens KT's own Database window at that slot.
// Loaded only when the KT tab is opened; the windows keep KT's own look inside .kt-root.
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from '../toast';
import { api } from './api';
import { DBBrowser } from './components/DBBrowser';
import { Modal } from './components/Modal';
import { DEFAULT_COLORS, previewTypeColors, saveTypeColors, TYPE_ROLES, typeStyle, useTypeColors, type TypeColors } from './typeColors';
import './styles.css';

const MAX_SLOTS = 12;
const message = (e: unknown) => e instanceof Error ? e.message : String(e);

/** Type별 색상: applied to the open grid at once, saved when the picking stops. */
function TypeColorSettings() {
  const colors = useTypeColors();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const change = (next: TypeColors) => {
    previewTypeColors(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => { saveTypeColors(next).catch((e: unknown) => toast.error(`Type별 색상을 저장하지 못했어요: ${message(e)}`, { id: 'kt-type-colors' })); }, 400);
  };
  return <fieldset data-ui-id="settings.kt.type-colors" data-ui-info="KT 컬럼 머리글·범례의 Type별 색상"><legend>Type별 색상</legend>
    <p className="settings-note">컬럼 머리글과 위쪽 범례의 타입 표시에 쓰입니다. 고르면 바로 적용되고 저장됩니다. 글자색은 바탕에 맞춰 검정이나 흰색이 됩니다.</p>
    <ul className="kt-type-colors">
      {TYPE_ROLES.map(r => <li key={r.key}><label>
        <input type="color" value={colors[r.key]} onChange={e => change({ ...colors, [r.key]: e.target.value })} data-ui-id={`settings.kt.type-colors.${r.key}`} data-ui-info={`${r.label} 색`}/>
        <span className="kt-type-sample" style={typeStyle(colors, r.key)}>{r.label}</span><small>{r.types}</small></label></li>)}
    </ul>
    <div className="settings-actions"><button type="button" onClick={() => change(DEFAULT_COLORS)} data-ui-id="settings.kt.type-colors.reset" data-ui-info="Type별 색상을 기본 파스텔로">기본 색으로</button></div>
  </fieldset>;
}

export default function KtSettings() {
  const [open, setOpen] = useState<'db' | null>(null);
  const [editing, setEditing] = useState<DbSlotId | undefined>(undefined);
  const [slots, setSlots] = useState<DbSlotSummary[] | null>(null);
  const [confirm, setConfirm] = useState<DbSlotSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [round, setRound] = useState(0);
  const refresh = useCallback(() => { api.dbListSlots().then(setSlots).catch((e: unknown) => toast.error(`DB 목록을 읽지 못했어요: ${message(e)}`)); }, []);
  useEffect(refresh, [refresh]);
  const run = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try { await work(); toast.success(done); } catch (e) { toast.error(message(e)); } finally { setBusy(false); setConfirm(null); setRound(n => n + 1); refresh(); }
  };
  const edit = (id?: DbSlotId) => { setEditing(id); setOpen('db'); };
  const close = () => { setOpen(null); setEditing(undefined); refresh(); };
  return <div className="settings-form" data-ui-id="settings.kt" data-ui-info="KT 설정: 추가한 DB(최대 12개)·Type별 색상, KT 화면과 같은 저장값">
    <div className="settings-split"><div>
    <fieldset><legend>DB {slots ? `${slots.length}/${MAX_SLOTS}` : ''}</legend>
      <p className="settings-note">추가한 DB만 보이고 최대 12개입니다. 접속 정보를 넣은 DB가 KT의 Database 창에서 활성화됩니다. 닉네임은 Enter 또는 칸을 나가면 저장됩니다. 지워도 내려받은 CSV(DB-downloads)는 남습니다.</p>
      {!slots ? <p>불러오는 중…</p> : slots.length === 0 ? <p>추가한 DB가 없습니다.</p> : <ul className="kt-slot-list" data-ui-id="settings.kt.slots" data-ui-info="DB 슬롯 목록">
        {slots.map(s => <li key={s.id} data-ui-id={`settings.kt.slot.${s.id}`} data-ui-info={`DB 슬롯 ${s.id}`}>
          <span className="kt-slot-id">{s.id.toUpperCase()}</span>
          {/* The key brings the saved nickname back after a failed or emptied edit. */}
          <input key={`${s.name}:${round}`} className="kt-slot-name" defaultValue={s.name} maxLength={40} aria-label={`${s.id.toUpperCase()} 닉네임`} disabled={busy}
            onBlur={e => { const name = e.target.value.trim(); if (name !== s.name) void run(() => api.dbRenameSlot(s.id, name), '닉네임을 바꿨어요'); }}
            onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} data-ui-id={`settings.kt.slot.${s.id}.name`} data-ui-info="DB 닉네임(비우면 번호로 돌아감)"/>
          <span className="settings-badge">{s.verified ? '연결 확인됨' : s.configured ? '연결 확인 전' : '접속 정보 없음'}</span>
          <button type="button" disabled={busy} onClick={() => edit(s.id)} data-ui-id={`settings.kt.slot.${s.id}.edit`} data-ui-info="이 슬롯을 KT Database 창에서 편집">접속 정보</button>
          <button type="button" disabled={busy} onClick={() => setConfirm(s)} data-ui-id={`settings.kt.slot.${s.id}.remove`} data-ui-info="DB 삭제(확인 모달)">삭제</button>
        </li>)}
      </ul>}
      <div className="settings-actions">
        <button type="button" disabled={busy || !slots || slots.length >= MAX_SLOTS} onClick={() => void run(() => api.dbAddSlot(), 'DB를 추가했어요')} data-ui-id="settings.kt.db.add" data-ui-info="DB 슬롯 추가(최대 12개)">DB 추가</button>
        <button type="button" onClick={() => edit()} data-ui-id="settings.kt.db" data-ui-info="KT DB 접속 슬롯 창 열기">DB 창 열기</button>
      </div>
    </fieldset>
    </div><div>
    <TypeColorSettings/>
    </div></div>
    <p className="settings-note">저장 위치: .local/settings의 key-tagger 구역(비밀값). 예전 .local/key-tagger 파일은 처음 한 번 가져온 뒤 그대로 둡니다.</p>
    <div className="kt-root settings-kt-windows">
      <DBBrowser open={open === 'db'} initialSlot={editing} onClose={close} onLoading={() => {}}/>
      {confirm && <Modal title={confirm.name} cardClassName="kt-confirm" onClose={() => { if (!busy) setConfirm(null); }}>
        <div role="alertdialog" aria-label={`${confirm.name} 삭제 확인`} onKeyDown={e => { if (e.key === 'Escape' && !busy) setConfirm(null); }} data-ui-id="settings.kt.confirm" data-ui-info="DB 삭제 확인 모달">
          <p className="kt-confirm-text">정말 삭제합니까?</p>
          <div className="kt-confirm-actions">
            <button type="button" className="danger" disabled={busy} onClick={() => void run(() => api.dbRemoveSlot(confirm.id), `${confirm.name}을(를) 지웠어요`)} data-ui-id="settings.kt.confirm.remove" data-ui-info="삭제">삭제</button>
            <button type="button" autoFocus disabled={busy} onClick={() => setConfirm(null)} data-ui-id="settings.kt.confirm.cancel" data-ui-info="취소">취소</button>
          </div>
        </div>
      </Modal>}
    </div>
  </div>;
}
