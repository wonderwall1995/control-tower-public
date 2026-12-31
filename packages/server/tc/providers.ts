import type { Config } from "./config.ts";
import { FileProvider, type TableProvider } from "./provider.ts";

/** The key Settings › TC gives: the pasted JSON wins over the file path. */
export function savedKey(values: Record<string, unknown> | undefined, secrets: Record<string, string> | undefined): { key?: string; preferEnv: boolean } {
  return { key: secrets?.keyJson || (values?.keyFile as string | undefined) || undefined, preferEnv: values?.useEnv === true };
}

export type ProviderFor = (spreadsheetId?: string) => Promise<TableProvider>;

/** Settings › TC key path (REQ-0027): when given it wins over the config's provider.keyFile and the environment. Server and CLI both use this. */
export function withKeyFile(cfg: Config, key: string | undefined, preferEnv = false): string {
  if (cfg.provider.type !== "sheets") return "파일 저장소(키 불필요)";
  const env = process.env[cfg.provider.credentialsEnv];
  if (preferEnv && env) { cfg.provider = { ...cfg.provider, keyFile: env }; return `환경 변수 ${cfg.provider.credentialsEnv}`; }
  if (key) { cfg.provider = { ...cfg.provider, keyFile: key }; return "Settings › TC"; }
  return cfg.provider.keyFile ? "TC 설정 파일 provider.keyFile" : `환경 변수 ${cfg.provider.credentialsEnv}`;
}

/** One provider per spreadsheet, created on first use. */
export function providers(cfg: Config): ProviderFor {
  const made = new Map<string, Promise<TableProvider>>();
  return (spreadsheetId) => {
    const key = spreadsheetId ?? "";
    let p = made.get(key);
    if (!p) {
      p = makeProvider(cfg, spreadsheetId);
      made.set(key, p);
    }
    return p;
  };
}

async function makeProvider(cfg: Config, spreadsheetId?: string): Promise<TableProvider> {
  if (cfg.provider.type === "file") return new FileProvider(cfg.provider.path);
  const keyFile = cfg.provider.keyFile ?? process.env[cfg.provider.credentialsEnv];
  if (!keyFile) {
    throw new Error(`서비스 계정 키 파일 경로를 설정 provider.keyFile 또는 환경 변수 ${cfg.provider.credentialsEnv}에 지정하세요`);
  }
  const { SheetsProvider } = await import("./sheets.ts");
  return new SheetsProvider(spreadsheetId ?? cfg.provider.spreadsheetId, keyFile);
}
