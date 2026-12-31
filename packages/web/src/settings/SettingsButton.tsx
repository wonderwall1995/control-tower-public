import { SettingsIcon } from '../icons';
import { openSettings, type SettingsTab } from './SettingsPanel';

/** The sidebar Header button of every feature (REQ-0030): opens CT Settings at that feature's tab as a window over the feature page. Sits just left of the collapse button. */
export function SettingsButton({ tab, name, uiId }: { tab: SettingsTab; name: string; uiId: string }) {
  return <button type="button" className="ct-settings-btn" aria-label={`${name} 설정`} title={`${name} 설정(Control Tower Settings)`} onClick={() => openSettings(tab)}
    data-ui-id={uiId} data-ui-info={`${name} 설정: CT Settings의 ${name} 탭 열기`}><SettingsIcon/></button>;
}
