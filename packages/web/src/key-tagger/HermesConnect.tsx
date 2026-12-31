// Settings › Common (REQ-0065): the config pane of KT's Hermes window, in a folded row. One component, one stored value. Connected in main.tsx.
import { useState } from 'react';
import { HermesModal } from './components/HermesModal';
import './styles.css';

export default function HermesConnect() {
  const [status, setStatus] = useState<{ set: boolean; needsVerify: boolean }>();
  return <details className="settings-fold" data-ui-id="settings.common.hermes" data-ui-info="Hermes 연결(KT와 같은 저장값)">
    <summary><span>Hermes 연결</span><span className="settings-fold-side">{status?.set && <small>설정됨</small>}{status?.needsVerify && <small className="settings-badge">연결 확인 전</small>}</span></summary>
    <div className="kt-root settings-kt-inline"><HermesModal inline initialView="config" onClose={() => {}} onStatus={setStatus}/></div>
  </details>;
}
