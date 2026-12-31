import { linkLines } from './marks';
import { ImportLinks, useImportTargets } from './ImportLinks';
import { LINE_STEPS, SIZE_MAX, SIZE_MIN, fontFamily, lineHeight, type CodeStyle } from './codeStyle';
import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { ChevronDown, ChevronUp, FileText, Minus, Plus, Search } from 'lucide-react';
import { renderNote } from '../safe-room/markdown';
import type { FileRef } from '../workbench/api';
import { documentType, withoutComments, type Comment } from './document';

type Props = {
  file: FileRef;
  text: string;
  comments?: Comment[];
  /** Kept by the page: the viewer is remounted per file and the choice must survive that. */
  hidden: boolean;
  hideComments: (hidden: boolean) => void;
  assembled: boolean;
  showOriginal: () => void;
  onRange: (range: { start: number; end: number }) => void;
  /** The selected lines: scrolled into view when set from elsewhere, and tinted. */
  range: { start: number; end: number };
  code: CodeStyle;
  setCode: (patch: Partial<CodeStyle>) => void;
  open: (path: string) => void;
  /** Adds a tab behind the one being read. */
  openTab: (path: string) => void;
  warning: string;
  error: string;
};

function Markdown({ file, text, open }: Pick<Props, 'file' | 'text' | 'open'>) {
  const article = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const root = article.current;
    if (!root) return;
    const safe = withoutComments(file.path, text).replace(/</g, '&lt;').replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
    renderNote(root, safe, file.path, new Set(file.space.files.filter((path) => /\.md$/i.test(path))));
    for (const node of root.querySelectorAll('img,video,audio,iframe,object,embed')) node.remove();
    for (const link of root.querySelectorAll('a'))
      if (!link.dataset.note && !link.getAttribute('href')?.startsWith('#')) link.removeAttribute('href');
    root.scrollLeft = 0;
  }, [file, text]);
  return (
    <article
      className="bp-document bp-markdown"
      ref={article}
      onClick={(event) => {
        const link = (event.target as Element).closest('a');
        if (!link) return;
        event.preventDefault();
        const path = link.dataset.note;
        if (path && file.space.files.includes(path)) open(path);
        else if (link.hash) article.current?.querySelectorAll('[id]').forEach((el) => {
          if (el.id === link.hash.slice(1)) el.scrollIntoView({ block: 'nearest', inline: 'start' });
        });
      }}
    />
  );
}

function findMatches(text: string, query: string) {
  if (!query) return [];
  const target = query.toLowerCase();
  const source = text.toLowerCase();
  const matches: number[] = [];
  for (let start = source.indexOf(target); start !== -1; start = source.indexOf(target, start + target.length))
    matches.push(start);
  return matches;
}

export function SourceViewer({ file, text, comments, hidden, hideComments, assembled, showOriginal, onRange, range, code, setCode, open, openTab, warning, error }: Props) {
  const [preview, setPreview] = useState(false);
  const [query, search] = useState('');
  const [position, setPosition] = useState(0);
  const [rendered, setRendered] = useState('');
  const editor = useRef<HTMLTextAreaElement>(null);
  const highlightLayer = useRef<HTMLPreElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const format = documentType(file.path);
  const shown = useMemo(
    () => (hidden ? withoutComments(file.path, text, comments) : text).replace(/\r\n?/g, '\n'),
    [file.path, text, hidden, comments],
  );
  const markdown = preview && format === 'markdown';
  const links = useMemo(() => linkLines(file.path, text), [file.path, text]);
  const lines = useMemo(() => shown.split('\n'), [shown]);
  const targets = useImportTargets(file, !assembled && links.size > 0);
  const line = lineHeight(code);
  const matches = useMemo(() => findMatches(markdown ? rendered : shown, query), [shown, query, markdown, rendered]);
  const index = matches.length ? position % matches.length : 0;
  useLayoutEffect(() => {
    setRendered(markdown ? body.current?.textContent ?? '' : '');
    setPosition(0);
  }, [shown, preview, markdown]);
  /** Scrolls the code so that a line is on screen, a third of the way down when it was not. */
  function reveal(n: number) {
    const view = scroller.current;
    if (!view) return;
    const top = 16 + (n - 1) * line;
    if (top < view.scrollTop || top + line > view.scrollTop + view.clientHeight) view.scrollTop = top - view.clientHeight / 3;
  }
  // A range set from the panel (a piece, a relation, a missing part) is brought into view.
  useLayoutEffect(() => { reveal(range.start); }, [range.start, shown, preview, line]);
  useLayoutEffect(() => {
    const start = matches[index];
    const root = body.current;
    if (!root || start === undefined) return;
    if (editor.current) {
      const n = shown.slice(0, start).split('\n').length;
      onRange({ start: n, end: n });
      reveal(n);
    }
    const content = highlightLayer.current ?? root.querySelector<HTMLElement>('.bp-document');
    if (!content) return;
    const nodes = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
    let cursor = 0;
    const found = document.createRange();
    while (nodes.nextNode()) {
      const node = nodes.currentNode;
      const end = cursor + (node.textContent?.length ?? 0);
      if (cursor <= start && start < end) found.setStart(node, start - cursor);
      if (end >= start + query.length) {
        found.setEnd(node, start + query.length - cursor);
        break;
      }
      cursor = end;
    }
    if (found.collapsed) return;
    CSS.highlights?.set('bp-search-hit', new Highlight(found));
    const view = scroller.current;
    if (!view) found.startContainer.parentElement?.scrollIntoView({ block: 'center' });
    else {
      // Long lines: bring the hit into view sideways too.
      const hit = found.getBoundingClientRect(), box = view.getBoundingClientRect();
      if (hit.left < box.left + 60 || hit.right > box.right) view.scrollLeft += hit.left - box.left - 80;
    }
    return () => { CSS.highlights?.delete('bp-search-hit'); };
  }, [matches, index, query, shown, markdown, onRange]);
  function step(direction: number) {
    if (matches.length) setPosition((index + direction + matches.length) % matches.length);
  }
  return (
    <>
      <div className="bp-tools-row" data-ui-id="blue-print.source.tools" data-ui-info="문서 도구 모음">
        <button
          aria-label="문서 보기" title="문서 보기 (Markdown, JSON, YAML)"
          data-ui-id="blue-print.source.preview"
          disabled={!format || assembled}
          aria-pressed={preview}
          onClick={() => setPreview(!preview)}
        >
          <FileText />
        </button>
        <button
          aria-label="주석 숨기기" title="주석 숨기기 및 문서 검색에서 제외"
          data-ui-id="blue-print.source.comments"
          aria-pressed={hidden}
          onClick={() => hideComments(!hidden)}
        >
          <span aria-hidden="true">*/</span>
        </button>
        {assembled && <button onClick={showOriginal}>원본 보기</button>}
        <label className="bp-document-search">
          <Search />
          <input
            aria-label="현재 문서 검색"
            placeholder="문서 검색"
            value={query}
            onChange={(event) => { search(event.target.value); setPosition(0); }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') step(event.shiftKey ? -1 : 1);
              if (event.key === 'Escape') search('');
            }}
          />
        </label>
        {query && (
          <>
            <small aria-live="polite">{matches.length ? index + 1 : 0}/{matches.length}</small>
            <button aria-label="이전 결과" disabled={!matches.length} onClick={() => step(-1)}><ChevronUp /></button>
            <button aria-label="다음 결과" disabled={!matches.length} onClick={() => step(1)}><ChevronDown /></button>
          </>
        )}
        <div className="bp-code-size" role="group" aria-label="코드 글자와 줄간격" data-ui-id="blue-print.source.font" data-ui-info="코드 글자 크기와 줄간격">
          <button aria-label="글자 작게" title="글자 작게" disabled={code.size <= SIZE_MIN} onClick={() => setCode({ size: code.size - 1 })}><Minus /></button>
          <small>{code.size}px</small>
          <button aria-label="글자 크게" title="글자 크게" disabled={code.size >= SIZE_MAX} onClick={() => setCode({ size: code.size + 1 })}><Plus /></button>
          <select aria-label="줄간격" title="줄간격" value={code.gap} onChange={(e) => setCode({ gap: Number(e.target.value) })}>
            {LINE_STEPS.map((step) => <option key={step} value={step}>줄간격 {step}%</option>)}
          </select>
        </div>
      </div>
      {warning && <div className="bp-alert" role="alert">{warning}</div>}
      {error ? <p role="alert">{error}</p> : (
        <div className="bp-source-content" ref={body} style={{ '--code-size': code.size + 'px', '--code-line': line + 'px', '--code-font': fontFamily(code.font) } as CSSProperties}>
          {markdown ? (
            <Markdown file={file} text={shown} open={open} />
          ) : preview ? (
            <pre className="bp-document bp-data" aria-label={format?.toUpperCase() + ' 문서'}>{shown}</pre>
          ) : (
            <div className="bp-editor" ref={scroller}>
              <pre className="bp-gutter" aria-hidden="true">{lines.map((_, i) => i + 1).join('\n')}</pre>
              <div className="bp-code">
                {/* Gives the area its full size, and carries the search highlight. */}
                <pre className="bp-search-layer" aria-hidden="true" ref={highlightLayer}>{shown + ' '}</pre>
                <div className="bp-link-layer" aria-hidden="true">
                  {lines.map((_, i) => (
                    <div key={i} data-link={(!assembled && links.has(i + 1)) || undefined}
                      data-picked={(i + 1 >= range.start && i + 1 <= range.end) || undefined} />
                  ))}
                </div>
                {!assembled && <ImportLinks lines={lines} links={links} targets={targets} open={openTab} />}
                <textarea
                  ref={editor}
                  aria-label={assembled ? '조립 코드' : '원본 코드'}
                  wrap="off"
                  readOnly
                  spellCheck={false}
                  value={shown}
                  onSelect={(event) => {
                    const field = event.currentTarget;
                    const start = field.value.slice(0, field.selectionStart).split('\n').length;
                    const end = field.selectionEnd === field.selectionStart ? start :
                      field.value.slice(0, field.selectionEnd).replace(/\n$/, '').split('\n').length;
                    onRange({ start, end });
                  }}
                />
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );
}
