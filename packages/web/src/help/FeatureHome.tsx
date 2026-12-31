// A feature's home picture and its Help page (REQ-0098). Clicking the picture opens Help; when Help is hidden for the
// feature, the click does what the picture did before.
import { useState, type ReactNode } from 'react';
import { HELP_FEATURES, type HelpFeature } from '@control-tower/shared/help.ts';
import { HELP } from './content';
import { setHelpHidden, useHiddenHelp } from './store';
import './help.css';

/** The top-right checkbox of every Help page. */
export function HelpOptOut({ feature }: { feature: HelpFeature }) {
  const hidden = useHiddenHelp().includes(feature);
  return <div className="ct-help-optout" data-ui-id={`help.${feature}.optout`} data-ui-info="이 기능의 Help 보지 않기">
    <label><input type="checkbox" checked={hidden} onChange={e => void setHelpHidden(feature, e.target.checked)}/> Help 보지 않기</label>
    <small>Settings › Display에서 다시 볼 수 있습니다.</small>
  </div>;
}

function FeatureHelp({ feature, onNext }: { feature: HelpFeature; onNext: () => void }) {
  const { purpose, sections } = HELP[feature as keyof typeof HELP];
  const { name } = HELP_FEATURES.find(f => f.id === feature)!;
  return <article className="ct-help" aria-label={`${name} Help`} data-ui-id={`help.${feature}`} data-ui-info={`${name} 사용 안내`}><div>
    <header><button type="button" onClick={onNext}>다음</button><HelpOptOut feature={feature}/></header>
    <h1>{name} 사용 안내</h1>
    <p>{purpose}</p>
    {sections.map(([title, items]) => <section key={title}><h2>{title}</h2><ul>{items.map(item => <li key={item}>{item}</li>)}</ul></section>)}
  </div></article>;
}

type Props = {
  feature: HelpFeature;
  /** Count of header clicks: a new value closes an open Help page. */
  reset?: number;
  /** The feature's first screen: Help's `다음`, and the picture's click when Help is hidden. */
  onDefault?: () => void;
  /** A feature with its own Help page (RD). */
  help?: (next: () => void) => ReactNode;
  children: (onLogo: () => void) => ReactNode;
};

export function FeatureHome({ feature, reset = 0, onDefault, help, children }: Props) {
  const hidden = useHiddenHelp().includes(feature);
  const [openAt, setOpenAt] = useState<number | null>(null);
  const next = () => { setOpenAt(null); onDefault?.(); };
  if (openAt === reset) return help ? help(next) : <FeatureHelp feature={feature} onNext={next}/>;
  return children(() => hidden ? onDefault?.() : setOpenAt(reset));
}
