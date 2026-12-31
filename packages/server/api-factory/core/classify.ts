// 스택과 무관한 1차 분류. 소스 코드는 여기서 판정하지 않고 어댑터에 맡긴다.
// 어댑터도 판정하지 못한 파일은 "unknown"으로 남고, 엔진이 미해결로 보고한다.
import type { FileRole } from "./contract.ts";

const lower = (p: string) => p.toLowerCase();
const base = (p: string) => p.slice(p.lastIndexOf("/") + 1);

const SOURCE_EXT = /\.(c|m)?(t|j)sx?$|\.(py|go|java|kt|kts|rb|cs|php|rs|scala|swift|ex|exs)$/;

export function isSourceFile(path: string): boolean {
  return SOURCE_EXT.test(lower(path));
}

export function classifyGeneric(path: string): FileRole {
  const p = lower(path);
  const name = base(p);

  if (/(^|\/)(generated|__generated__|gen)\//.test(p) || /\.generated\.|\.gen\./.test(name)) return "generated";
  if (/\.(graphql|gql|graphqls|prisma|proto)$/.test(name) || /^(openapi|swagger)[^/]*\.(ya?ml|json)$/.test(name)) {
    return "schema";
  }
  if (/\.(md|mdx|rst|txt|adoc)$/.test(name) || /(^|\/)docs?\//.test(p)) return "doc";
  if (/\.(png|jpe?g|gif|svg|ico|webp|pdf|woff2?|ttf|eot|mp4|zip)$/.test(name)) return "ignored";
  if (
    /(^|\/)(test|tests|__tests__|__test__|spec|e2e)\//.test(p) ||
    /\.(test|spec)\.[^.]+$/.test(name) ||
    /^test_.*\.py$|_test\.(go|py)$/.test(name)
  ) {
    return "test";
  }
  if (
    /^(package\.json|pnpm-lock\.yaml|package-lock\.json|yarn\.lock|tsconfig[^/]*\.json|dockerfile|makefile)$/.test(name) ||
    /^\.|(^|\/)\.github\//.test(name) || /(^|\/)\.[^/]+\//.test(p) ||
    /\.(ya?ml|toml|ini|lock|env\.example)$/.test(name) || /\.config\.[^.]+$/.test(name)
  ) {
    return "config";
  }
  return "unknown";
}
