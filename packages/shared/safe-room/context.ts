import type { NoteRole } from './links.ts';

// Response of the shared lookup (REQ-0014): the screen, the CLI (`pnpm safe-room context`) and
// GET /api/safe-room/context all call the same server function and get this.

/** current: the rule that applies now (default); history: why and how it changed; all: both. */
export type Intent = 'current' | 'history' | 'all';

export type Evidence = {
  /** control-tower, or the name of a melted-in original under docs/legacy/. */
  source: string;
  /** DEC-0003 when the evidence is a decision section. */
  id?: string;
  role: NoteRole;
  path: string;
  section: string;
  anchor: string;
  /** For a decision: its state (유효, 일부 대체됨, …) and the 상태 line as written. */
  state?: string;
  status?: string;
  /** The whole line copied verbatim from the note (Markdown as written, never cut), so it can be checked against the original. */
  quote: string;
  line: number;
  /** What a screen shows: the part of quote around the question's words, with … where it was cut (clipped). */
  excerpt: string;
  clipped: boolean;
  /** For a partly replaced decision: its - 유지: line, the scope that still holds, when the decision has one. */
  keep?: string;
  /** SHA-256 of the whole note as read. Look again if the note's hash has changed since. */
  contentHash: string;
  /** Question words found in this section. */
  matched: string[];
  /** Question words (closing verb aside) missing from this exact quote: it may be about something else (REQ-0031). */
  absent: string[];
  sectionOnly: string[];
};

/** Background of an evidence item: what replaced it, what it replaced, the tasks named as 근거, numbers the section cites. */
export type HistoryItem = { kind: 'replaced-by' | 'replaces' | 'basis' | 'cited'; id: string; title: string; path: string; anchor: string; of: string; line: string };

/** Found but not evidence for this intent, with the reason (role, plan section, unclassified decision, …). */
export type Related = { role: NoteRole; path: string; section: string; anchor: string; why: string; quote: string; matched: string[] };

/**
 * Structural conflicts include duplicate decisions, cycles, competing replacements and explicit
 * passage conflicts. They do not infer semantic disagreement or choose a winner.
 */
export type Conflict = { why: string; items: { id: string; path: string; anchor: string; line: string }[] };

export type ContextResult = {
  /** Retrieval alone does not verify a claim. Missing terms or conflicts require review. */
  reviewRequired: boolean;
  question: string;
  intent: Intent;
  /** The words the question was reduced to. */
  terms: string[];
  /** The kind of answer asked for (who, when, how long, how many), kept even though those words are not searched. */
  asks: 'person' | 'time' | 'duration' | 'count' | 'amount' | null;
  /** Question words that no note able to answer this intent contains. A missing identifier means insufficient evidence; a missing Korean word is only reported. */
  missing: string[];
  result: 'supported' | 'insufficient_evidence' | 'conflict';
  /** Always null: the lookup returns sources only; the caller (a person or a model) writes any summary. */
  statement: null;
  evidence: Evidence[];
  history: HistoryItem[];
  related: Related[];
  conflicts: Conflict[];
  /** Problems seen on the way that do not decide this answer, such as a 대체 대상 that names no known decision. */
  diagnostics: string[];
  /** More notes qualified as evidence than the limit allowed. */
  truncated: boolean;
  /** What the answer was read from: the commit checked out, and which evidence notes differ from it in the working tree. */
  basis: { head: string | null; uncommitted: string[] };
};

export type DocumentResult = { path: string; role: NoteRole; contentHash: string; section: string | null; anchor: string | null; text: string; headings: { level: number; text: string; anchor: string }[] };
