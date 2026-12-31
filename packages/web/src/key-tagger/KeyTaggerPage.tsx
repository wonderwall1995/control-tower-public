import App from './App';
import './styles.css';

// Key-tagger (dbviewer-tagger desktop, REQ-0018). The app keeps its own look inside .kt-root.
export default function KeyTaggerPage({ tagging }: { tagging: number }) {
  return <div className="kt-root" data-ui-id="key-tagger" data-ui-info="control-tower에 이식한 Key-tagger(dbviewer-tagger)"><App tagging={tagging}/></div>;
}
