import { RustyDesignEditor } from './Editor';
import './styles.css';

// RD (rusty-design editor and design QA, REQ-0021). The editor keeps its own look inside .rd-root; its classes are all rd-*.
export default function RdPage() {
  return <div className="rd-root" data-ui-id="rd" data-ui-info="control-tower에 이식한 RD(rusty-design 편집기·디자인 QA)"><RustyDesignEditor storageKey="control-tower:rd:document:v1"/></div>;
}
