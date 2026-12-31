import type { ReactNode } from 'react';
import { Palette } from 'lucide-react';
import { ui } from './ui.ts';
import { SettingsButton } from '../settings/SettingsButton';
import { LeftToggle } from '../LeftToggle';

// control-tower layout (DEC-0007, REQ-0021): one 31px header row in three cells that line up with the columns below (Safe-room's widths).
export function Header({ section, onSection, onExport, onHome, leftClosed, onLeftToggle, children }: { section: 'qa' | 'design' | null; onSection: (section: 'qa' | 'design') => void; onExport: () => void; onHome: () => void; leftClosed: boolean; onLeftToggle: () => void; children?: ReactNode }) {
    return <header {...ui('rd.header')} className={leftClosed ? 'rd-header ct-left-closed' : 'rd-header'}>
        <div className={leftClosed ? 'rd-brand-cell ct-left-head' : 'rd-brand-cell'}><button type="button" {...ui('rd.brand')} className="rd-brand" title="처음 화면(그림)으로" onClick={onHome}><span className="rd-brand-symbol" aria-hidden="true"><Palette size={16} strokeWidth={1.7}/></span><span className="rd-brand-name">RUSTY-DESIGN</span></button><SettingsButton tab="rd" name="RD" uiId="rd.settings"/><LeftToggle id="rd.header.collapse" collapsed={leftClosed} onToggle={onLeftToggle}/></div>
        <div {...ui('rd.header.main')} className="rd-header-main" role="group" aria-label="RD 화면"><button type="button" {...ui('rd.header.qa')} aria-pressed={section === 'qa'} onClick={() => onSection('qa')}>QA (Code)</button><button type="button" {...ui('rd.header.design')} aria-pressed={section === 'design'} onClick={() => onSection('design')}>Design</button></div>
        {section === 'design' && <div {...ui('rd.document.actions')} className="rd-actions"><button {...ui('rd.document.export-spec')} className="rd-primary" onClick={onExport}>명세 내보내기 ↗</button></div>}
        {children}
    </header>;
}
