// RD capture history (REQ-0085): what the QA (Code) view lists. Screens are compared per project and screen name.
export type CaptureKind = 'web' | 'app' | 'design';
export interface CaptureMeta {
  id: string;
  project: string;
  /** Capture name, for example signin@1280x800. */
  screen: string;
  kind: CaptureKind;
  capturedAt: string;
  collectedAt: string;
  /** Checkout at collection time; the capture itself may be older than this commit. */
  branch: string | null;
  commit: string | null;
  image: boolean;
}
export interface CaptureList {
  projects: string[];
  captures: CaptureMeta[];
  /** `${project}/${screen}` → capture id. Any capture of that screen can be the golden one. */
  golden: Record<string, string>;
}
export interface CollectResult { added: number; known: number; problems: string[]; warnings: string[] }
