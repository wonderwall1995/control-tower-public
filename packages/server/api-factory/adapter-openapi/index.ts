// OpenAPI(3.x)·Swagger(2.0) 명세 어댑터. 원본 설명: docs/design/impact-engine-contract.md 5.2절.
// 경로와 메서드 한 쌍을 연산 "http:METHOD /path"로 낸다. 컴포넌트(스키마·파라미터·응답 등)는 참조 타입으로 추적한다.
import { parse as parseYaml } from "yaml";

import {
  fromSpecAdapter,
  sortBy,
  type Adapter,
  type RepoView,
  type SpecAdapter,
  type SpecBuild,
  type SpecItem,
  type Unresolved,
} from "../core/index.ts";

export const ADAPTER_VERSION = "0.1.0";

const CANDIDATE = /\.(ya?ml|json)$/i;
const SKIP_DIR = /(^|\/)(node_modules|vendor|dist|build|test|tests|__tests__|__test__|e2e|fixtures?|__fixtures__)\//i;
const SKIP_NAME = /(^|\/)(package(-lock)?\.json|pnpm-lock\.yaml|yarn\.lock|tsconfig[^/]*\.json|composer\.(json|lock)|\.[^/]+)$/i;
// 최상위 키만 본다. YAML은 0열, JSON은 들여쓴 첫 단계 키를 허용한다(의존성 목록 안의 openapi: 같은 줄을 명세로 오인하지 않는다).
const SIGNATURE_YAML = /^["']?(openapi|swagger)["']?\s*:/m;
const SIGNATURE_JSON = /^\s*\{?\s*"(openapi|swagger)"\s*:/m;
const METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"] as const;

/** 동작과 무관한 문서용 키. 이름 맵(properties 등) 안의 키는 지우지 않는다. */
const DOC_KEYS = new Set(["description", "summary", "example", "examples", "externalDocs", "title", "tags", "operationId", "deprecated"]);
const NAME_MAPS = new Set([
  "properties", "patternProperties", "definitions", "schemas", "responses", "parameters", "content", "headers",
  "links", "callbacks", "encoding", "securitySchemes", "requestBodies", "variables", "mapping", "dependentSchemas",
  "$defs", "paths", "scopes",
]);

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
const isObj = (v: unknown): v is Record<string, Json> => v !== null && typeof v === "object" && !Array.isArray(v);

/** 정규화: 문서 키를 지우고 키를 정렬해 직렬화한다. $ref를 모은다. */
function normalize(value: unknown, refs: Set<string>, external: Set<string>, parentKey: string | null = null): string {
  if (Array.isArray(value)) return `[${value.map((v) => normalize(v, refs, external)).join(",")}]`;
  if (isObj(value)) {
    const inMap = parentKey !== null && NAME_MAPS.has(parentKey);
    const parts: string[] = [];
    for (const k of Object.keys(value).sort(cmp)) {
      if (!inMap && DOC_KEYS.has(k)) continue;
      const v = value[k];
      if (k === "$ref" && typeof v === "string" && !inMap) {
        if (v.startsWith("#/")) refs.add(v.slice(2));
        else external.add(v);
      }
      parts.push(`${JSON.stringify(k)}:${normalize(v, refs, external, inMap ? null : k)}`);
    }
    return `{${parts.join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

const NAME_HINT = /(openapi|swagger|api|spec)[^/]*$/i;
const LOCALE_DIR = /(^|\/)(i18n|locales?|translations?|lang)\//i;

/**
 * 명세 후보: yaml·json 중 최상위에 openapi·swagger 키가 있는 파일.
 * 내용을 읽는 비용을 줄이려고 두 단계로 본다. 이름에 단서(openapi·swagger·api·spec)가 있는 파일을 먼저 읽는다.
 * 거기서 하나도 못 찾았을 때만 나머지 후보를 모두 읽는다. 단서가 있는 명세와 단서가 없는 명세가 함께 있으면
 * 단서 없는 쪽은 놓친다(저장소 프로필로 지정하는 것은 나중 일).
 */
export function openapiSpecFiles(view: RepoView, rev: string): string[] {
  const candidates = view
    .files(rev)
    .filter((p) => CANDIDATE.test(p) && !SKIP_DIR.test(p) && !SKIP_NAME.test(p) && !LOCALE_DIR.test(p));
  const isSpec = (p: string) => (/\.json$/i.test(p) ? SIGNATURE_JSON : SIGNATURE_YAML).test((view.read(rev, p) ?? "").slice(0, 4096));
  const hinted = candidates.filter((p) => NAME_HINT.test(p)).filter(isSpec);
  if (hinted.length > 0) return hinted;
  return candidates.filter((p) => !NAME_HINT.test(p)).filter(isSpec);
}

/** 참조 가능한 컴포넌트 묶음(3.x: components/*, 2.0: definitions·parameters·responses). */
function components(doc: Record<string, Json>): [string, Json][] {
  const out: [string, Json][] = [];
  const add = (prefix: string, group: Json | undefined) => {
    if (!isObj(group)) return;
    for (const name of Object.keys(group).sort(cmp)) out.push([`${prefix}/${name}`, group[name] as Json]);
  };
  if (isObj(doc["components"])) {
    for (const section of Object.keys(doc["components"]).sort(cmp)) add(`components/${section}`, doc["components"][section]);
  }
  for (const section of ["definitions", "parameters", "responses", "securityDefinitions"]) add(section, doc[section]);
  return out;
}

export interface OpenapiOptions {
  /**
   * 서명에서 뺄 확장 키(x-...). 기본은 모든 확장 키를 서명에 넣는다(계약 규칙 4: 누락보다 과대 보고).
   * 권한처럼 동작을 바꾸는 확장도 있고, 이력 메모처럼 동작과 무관한 확장도 있어 저장소마다 정한다.
   */
  ignoreExtensions?: readonly string[];
}

export function buildOpenapiModel(sources: readonly { path: string; body: string }[], options: OpenapiOptions = {}): SpecBuild {
  const ignored = new Set(options.ignoreExtensions ?? []);
  const unresolved: Unresolved[] = [];
  const operations = new Map<string, SpecItem>();
  const types = new Map<string, SpecItem>();
  let complete = true;

  for (const { path, body } of sortBy(sources, (s) => s.path)) {
    let doc: unknown;
    try {
      doc = parseYaml(body, { maxAliasCount: 100 });
    } catch (e) {
      unresolved.push({ kind: "unparsable-source", path, detail: `OpenAPI 파싱 실패: ${(e as Error).message}` });
      complete = false;
      continue;
    }
    if (!isObj(doc) || !isObj(doc["paths"] ?? {})) {
      unresolved.push({ kind: "unparsable-source", path, detail: "OpenAPI 문서의 최상위 구조를 읽지 못했다" });
      complete = false;
      continue;
    }
    const external = new Set<string>();
    // 문서 전체에 적용되는 보안 요구는 각 연산 서명에 포함한다(인증 변경은 동작 변경이다).
    const globalSecurity = doc["security"] ?? null;

    for (const [name, value] of components(doc)) {
      const refs = new Set<string>();
      const item: SpecItem = { file: path, shape: normalize(value, refs, external), refs: [...refs] };
      const prev = types.get(name);
      if (prev && prev.shape !== item.shape) {
        // 컴포넌트 이름은 파일 안에서만 유일하다. 여러 명세가 같은 이름을 다르게 쓰면 참조를 구분하지 못한다.
        unresolved.push({ kind: "unparsable-source", path, detail: `컴포넌트 ${name}가 ${prev.file}와 다르게 정의돼 있다. 먼저 읽은 정의로 추적한다` });
        continue;
      }
      if (!prev) types.set(name, item);
    }

    const paths = (doc["paths"] ?? {}) as Record<string, Json>;
    for (const route of Object.keys(paths).sort(cmp)) {
      const item = paths[route];
      if (!isObj(item)) continue;
      const shared = Array.isArray(item["parameters"]) ? item["parameters"] : [];
      for (const method of METHODS) {
        const op = item[method];
        if (!isObj(op)) continue;
        const id = `http:${method.toUpperCase()} ${route}`;
        if (operations.has(id)) {
          unresolved.push({ kind: "unparsable-source", path, detail: `연산 ${id}가 여러 명세에 있다. 먼저 읽은 ${operations.get(id)?.file}의 정의를 쓴다` });
          continue;
        }
        const own = Array.isArray(op["parameters"]) ? op["parameters"] : [];
        const refs = new Set<string>();
        const shape = normalize(
          {
            parameters: [...shared, ...own],
            requestBody: op["requestBody"] ?? null,
            responses: op["responses"] ?? null,
            security: op["security"] ?? globalSecurity,
            consumes: op["consumes"] ?? doc["consumes"] ?? null,
            produces: op["produces"] ?? doc["produces"] ?? null,
            extensions: Object.fromEntries(Object.keys(op).filter((k) => k.startsWith("x-") && !ignored.has(k)).map((k) => [k, op[k] as Json])),
          },
          refs,
          external,
        );
        operations.set(id, { file: path, shape, refs: [...refs] });
      }
    }
    for (const ref of sortBy([...external], (x) => x)) {
      unresolved.push({ kind: "unparsable-source", path, detail: `외부 $ref(${ref})는 아직 따라가지 않는다. 그 파일의 변경은 연산 영향으로 잡히지 않는다` });
    }
  }
  return { model: { operations, types }, unresolved, complete };
}

export function openapiSpecAdapter(options: OpenapiOptions = {}): SpecAdapter {
  return {
  name: "openapi",
  version: ADAPTER_VERSION,
  specFiles: openapiSpecFiles,
  build: (view, rev, files) => buildOpenapiModel(files.map((path) => ({ path, body: view.read(rev, path) ?? "" })), options),
  };
}

export function openapiAdapter(options: OpenapiOptions & { view?: (repo: string) => RepoView } = {}): Adapter {
  return fromSpecAdapter(openapiSpecAdapter(options), options.view ? { view: options.view } : {});
}
