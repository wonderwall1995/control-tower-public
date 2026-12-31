import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import markup from './index.html?raw';
import './style.css';
import tcLogo from '../assets/logos/tc.png';
import { FeatureHome } from '../help/FeatureHome';
import { SettingsButton } from '../settings/SettingsButton';

// tc's app.js is a one-shot module that binds to the DOM it finds when it loads, so the page mounts once and stays.
let started = false;

function TcHome() {
  const [homeClicks, setHomeClicks] = useState(0);
  useEffect(() => {
    const home = () => setHomeClicks(n => n + 1);
    window.addEventListener('tc-home', home);
    return () => window.removeEventListener('tc-home', home);
  }, []);
  return <FeatureHome feature="tc" reset={homeClicks} onDefault={() => window.dispatchEvent(new Event('tc-default'))}>{open =>
    <img id="tc-home-logo" src={tcLogo} alt="TC 홈 그림: 흑백 암석 해안" title="눌러서 Help 보기" onClick={open}/>}</FeatureHome>;
}

export default function TcPage() {
  const root = useRef<HTMLDivElement>(null);
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => {
    if (started || !root.current) return;
    started = true;
    const host = root.current;
    void (async () => {
      try {
        const response = await fetch('/api/tc/session');
        if (!response.ok) throw new Error((await response.json().catch(() => null) as { error?: string } | null)?.error ?? `HTTP ${response.status}`);
        const session = await response.json() as { configured: boolean; token?: string; api?: string };
        if (!session.configured) { setMessage('data/tc/tc-to-json.config.json이 없어 TC 작업대를 열 수 없습니다.'); return; }
        for (const [name, content] of [['tc2j-token', session.token!], ['tc2j-api', session.api!]]) {
          const meta = document.createElement('meta'); meta.name = name; meta.content = content; document.head.append(meta);
        }
        const page = new DOMParser().parseFromString(markup, 'text/html');
        host.replaceChildren(...[...page.body.children].map(node => document.importNode(node, true)));
        createRoot(host.querySelector('#view-home')!).render(<TcHome/>);
        createRoot(host.querySelector('#settings-slot')!).render(<SettingsButton tab="tc" name="TC" uiId="tc.sidebar.left.header.settings"/>);
        await import('./app.js');
      } catch (error) { started = false; setMessage(`TC 작업대를 열지 못했습니다: ${error instanceof Error ? error.message : error}`); }
    })();
  }, []);
  return <>{message && <p role="alert" className="tc-message">{message}</p>}<div ref={root} className="tc-root" data-ui-id="tc" data-ui-info="control-tower에 병합된 TC 작업대"/></>;
}
