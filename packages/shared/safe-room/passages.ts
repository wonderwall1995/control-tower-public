import type { NoteKind } from './links.ts';

// Response of GET /api/safe-room/connect: what a selected phrase connects to, with the original passages.

export type DecisionRef = {
  /** Source root plus number, so tc-to-json's DEC-0001 and Control Tower's DEC-0001 never merge. */
  key: string;
  /** Display number: DEC-0002, tc-to-json:DEC-0001 for a melted-in original, or the date of an older dated decision. */
  id: string;
  title: string;
  path: string;
  anchor: string;
  /** The decision's 상태 line as written (shows the scope of a partial replacement). */
  status: string;
  /** Short state before any explanation, such as 유효 or 일부 대체됨; 미분류 for a dated decision without a 상태 line. */
  state: string;
  /** 'dated': an older `## YYYY-MM-DD: title` section, kept where it is and shown as not yet classified. */
  form: 'dec' | 'dated';
};

export type PassageMatch = {
  path: string;
  title: string;
  kind: NoteKind;
  anchor: string;
  trail: string[];
  excerpt: string;
  /** Where the phrase sits in `excerpt`. */
  at: number;
  length: number;
  /** The decision whose section holds this passage, if any. */
  decision?: DecisionRef;
};

/** `by` names `replaces` in its 대체 대상 line; `line` is that line as written. */
export type Change = { by: DecisionRef; replaces: DecisionRef; line: string };

/** A task named in a related decision's 근거 line. */
export type RelatedTask = { path: string; title: string; id: string; via: DecisionRef };

/**
 * Why a decision is in the result. Only 'section' (the wording is inside the decision) is evidence; 'cited' (a passage
 * with the wording also names it) and 'basis' (it names, as 근거, a task whose note has the wording) only say the two
 * were written together, so they are candidates and are not followed further.
 */
export type Involved = DecisionRef & { why: 'section' | 'cited' | 'basis'; /** Distinct notes that brought it in; candidates are listed by this, most first. */ notes: number };

/** total and matches leave out the note the phrase came from; inSource counts its own passages with that wording. */
export type ConnectResult = { query: string; from: string; total: number; inSource: number; matches: PassageMatch[]; decisions: Involved[]; candidates: Involved[]; changes: Change[]; tasks: RelatedTask[] };