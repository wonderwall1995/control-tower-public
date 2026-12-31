// GraphQL SDL 명세 어댑터. 원본 설명: docs/design/impact-engine-contract.md 5.2절.
// 저장소의 SDL 파일(.graphql·.gql·.graphqls)을 모아 스키마를 만들고, 루트 필드(Query·Mutation·Subscription)를 연산으로 낸다.
// 코드 우선(code-first) 스키마는 SDL이 없으므로 감지하지 않는다. 그 소스는 엔진이 미해결로 보고한다.
import {
  buildASTSchema,
  getNamedType,
  isEnumType,
  isInputObjectType,
  isInterfaceType,
  isObjectType,
  isScalarType,
  isUnionType,
  Kind,
  parse,
  print,
  type DefinitionNode,
  type DocumentNode,
  type GraphQLArgument,
  type GraphQLField,
  type GraphQLInputField,
  type GraphQLSchema,
} from "graphql";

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

const SDL_EXT = /\.(graphql|gql|graphqls)$/i;
// 테스트·픽스처 폴더의 SDL은 가짜 스키마일 수 있어 명세로 보지 않는다(일반 분류는 확장자를 먼저 본다).
const SKIP_DIR = /(^|\/)(node_modules|vendor|dist|build|test|tests|__tests__|__test__|e2e|fixtures?|__fixtures__)\//i;

export function graphqlSpecFiles(paths: readonly string[]): string[] {
  return paths.filter((p) => SDL_EXT.test(p) && !SKIP_DIR.test(p));
}

const TYPE_SYSTEM: ReadonlySet<string> = new Set([
  Kind.SCHEMA_DEFINITION,
  Kind.SCHEMA_EXTENSION,
  Kind.SCALAR_TYPE_DEFINITION,
  Kind.OBJECT_TYPE_DEFINITION,
  Kind.INTERFACE_TYPE_DEFINITION,
  Kind.UNION_TYPE_DEFINITION,
  Kind.ENUM_TYPE_DEFINITION,
  Kind.INPUT_OBJECT_TYPE_DEFINITION,
  Kind.DIRECTIVE_DEFINITION,
  Kind.SCALAR_TYPE_EXTENSION,
  Kind.OBJECT_TYPE_EXTENSION,
  Kind.INTERFACE_TYPE_EXTENSION,
  Kind.UNION_TYPE_EXTENSION,
  Kind.ENUM_TYPE_EXTENSION,
  Kind.INPUT_OBJECT_TYPE_EXTENSION,
]);

const ROOTS = [
  ["Query", (s: GraphQLSchema) => s.getQueryType()],
  ["Mutation", (s: GraphQLSchema) => s.getMutationType()],
  ["Subscription", (s: GraphQLSchema) => s.getSubscriptionType()],
] as const;

const byName = <T extends { name: string }>(xs: readonly T[]) => sortBy(xs, (x) => x.name);

function argShape(a: GraphQLArgument | GraphQLInputField): string {
  const def = a.astNode?.defaultValue ? ` = ${print(a.astNode.defaultValue)}` : "";
  return `${a.name}: ${String(a.type)}${def}`;
}

function fieldShape(f: GraphQLField<unknown, unknown>): string {
  const args = byName(f.args).map(argShape).join(", ");
  return `${f.name}(${args}): ${String(f.type)}`;
}

function fieldRefs(f: GraphQLField<unknown, unknown>): string[] {
  return [getNamedType(f.type).name, ...f.args.map((a) => getNamedType(a.type).name)];
}

/** SDL 파일들을 스키마로 만들어 SpecModel을 낸다. */
export function buildGraphqlModel(sources: readonly { path: string; body: string }[]): SpecBuild {
  const unresolved: Unresolved[] = [];
  const defs: DefinitionNode[] = [];
  const fileOfType = new Map<string, string>();
  const fileOfRootField = new Map<string, string>(); // "Query.orders" → 파일
  const rootDefs: { type: string; field: string; file: string }[] = [];

  for (const { path, body } of sortBy(sources, (s) => s.path)) {
    let doc: DocumentNode;
    try {
      doc = parse(body, { noLocation: true });
    } catch (e) {
      unresolved.push({ kind: "unparsable-source", path, detail: `GraphQL 파싱 실패: ${(e as Error).message}` });
      continue;
    }
    for (const d of doc.definitions) {
      if (!TYPE_SYSTEM.has(d.kind)) continue; // 클라이언트 질의 문서(query {...})는 명세가 아니다
      defs.push(d);
      if ("name" in d && d.name && !d.kind.endsWith("Extension") && !fileOfType.has(d.name.value)) {
        fileOfType.set(d.name.value, path);
      }
      if ((d.kind === Kind.OBJECT_TYPE_DEFINITION || d.kind === Kind.OBJECT_TYPE_EXTENSION) && d.fields) {
        for (const f of d.fields) rootDefs.push({ type: d.name.value, field: f.name.value, file: path });
      }
    }
  }
  const empty: SpecBuild = { model: { operations: new Map(), types: new Map() }, unresolved, complete: false };
  if (unresolved.length > 0) return empty;
  if (defs.length === 0) return { ...empty, complete: true };

  let schema: GraphQLSchema;
  try {
    schema = buildASTSchema({ kind: Kind.DOCUMENT, definitions: defs }, { assumeValidSDL: true });
  } catch (e) {
    const files = sortBy([...new Set(sources.map((s) => s.path))], (p) => p);
    for (const path of files) {
      unresolved.push({ kind: "unparsable-source", path, detail: `GraphQL 스키마 구성 실패: ${(e as Error).message}` });
    }
    return empty;
  }
  for (const r of rootDefs) {
    const key = `${r.type}.${r.field}`;
    if (!fileOfRootField.has(key)) fileOfRootField.set(key, r.file);
  }

  const fallbackFile = sortBy(sources, (s) => s.path)[0]?.path ?? "";
  const operations = new Map<string, SpecItem>();
  for (const [label, get] of ROOTS) {
    const root = get(schema);
    if (!root) continue;
    for (const f of byName(Object.values(root.getFields()))) {
      operations.set(`graphql:${label}.${f.name}`, {
        file: fileOfRootField.get(`${root.name}.${f.name}`) ?? fileOfType.get(root.name) ?? fallbackFile,
        shape: fieldShape(f),
        refs: fieldRefs(f),
      });
    }
  }

  const implementers = new Map<string, string[]>();
  for (const t of Object.values(schema.getTypeMap())) {
    if (isObjectType(t) || isInterfaceType(t)) {
      for (const i of t.getInterfaces()) implementers.set(i.name, [...(implementers.get(i.name) ?? []), t.name]);
    }
  }

  const types = new Map<string, SpecItem>();
  for (const t of byName(Object.values(schema.getTypeMap()))) {
    if (t.name.startsWith("__")) continue;
    const file = fileOfType.get(t.name) ?? "(built-in)";
    if (isObjectType(t) || isInterfaceType(t)) {
      const fields = byName(Object.values(t.getFields()));
      const ifaces = byName(t.getInterfaces()).map((i) => i.name);
      const impls = isInterfaceType(t) ? sortBy(implementers.get(t.name) ?? [], (x) => x) : [];
      types.set(t.name, {
        file,
        shape: `${isObjectType(t) ? "type" : "interface"} ${t.name} implements ${ifaces.join("&")} by ${impls.join("|")} { ${fields.map(fieldShape).join("; ")} }`,
        refs: [...ifaces, ...impls, ...fields.flatMap(fieldRefs)],
      });
    } else if (isUnionType(t)) {
      const members = byName(t.getTypes()).map((m) => m.name);
      types.set(t.name, { file, shape: `union ${t.name} = ${members.join(" | ")}`, refs: members });
    } else if (isEnumType(t)) {
      types.set(t.name, { file, shape: `enum ${t.name} { ${byName(t.getValues()).map((v) => v.name).join(" ")} }`, refs: [] });
    } else if (isInputObjectType(t)) {
      const fields = byName(Object.values(t.getFields()));
      types.set(t.name, {
        file,
        shape: `input ${t.name} { ${fields.map(argShape).join("; ")} }`,
        refs: fields.map((f) => getNamedType(f.type).name),
      });
    } else if (isScalarType(t)) {
      types.set(t.name, { file, shape: `scalar ${t.name} ${t.specifiedByURL ?? ""}`.trim(), refs: [] });
    }
  }
  return { model: { operations, types }, unresolved, complete: true };
}

/**
 * 실행 중 요청의 GraphQL 문서에서 실행되는 루트 필드를 연산 id로 낸다(실행 관측용).
 * operationName이 있으면 그 연산만, 없으면 문서의 첫 연산을 본다. 파싱하지 못하면 빈 배열이다.
 * 프래그먼트 전개(...F)로 루트 필드를 고르는 경우도 따라간다.
 */
export function graphqlRootOperations(query: string, operationName?: string): string[] {
  let doc: DocumentNode;
  try {
    doc = parse(query, { noLocation: true });
  } catch {
    return [];
  }
  const ops = doc.definitions.filter((d) => d.kind === Kind.OPERATION_DEFINITION);
  const op = operationName ? ops.find((o) => o.name?.value === operationName) : ops[0];
  if (!op) return [];
  const label = op.operation === "query" ? "Query" : op.operation === "mutation" ? "Mutation" : "Subscription";
  const fragments = new Map(
    doc.definitions.filter((d) => d.kind === Kind.FRAGMENT_DEFINITION).map((f) => [f.name.value, f]),
  );
  const out = new Set<string>();
  const visit = (sel: readonly import("graphql").SelectionNode[], seen: Set<string>) => {
    for (const s of sel) {
      if (s.kind === Kind.FIELD) {
        if (!s.name.value.startsWith("__")) out.add(`graphql:${label}.${s.name.value}`);
      } else if (s.kind === Kind.INLINE_FRAGMENT) visit(s.selectionSet.selections, seen);
      else if (s.kind === Kind.FRAGMENT_SPREAD && !seen.has(s.name.value)) {
        const f = fragments.get(s.name.value);
        if (f) visit(f.selectionSet.selections, new Set([...seen, s.name.value]));
      }
    }
  };
  visit(op.selectionSet.selections, new Set());
  return sortBy([...out], (x) => x);
}

export const graphqlSpecAdapter: SpecAdapter = {
  name: "graphql-sdl",
  version: ADAPTER_VERSION,
  specFiles: (view: RepoView, rev: string) => graphqlSpecFiles(view.files(rev)),
  build: (view, rev, files) =>
    buildGraphqlModel(files.map((path) => ({ path, body: view.read(rev, path) ?? "" }))),
};

export function graphqlAdapter(options: { view?: (repo: string) => RepoView } = {}): Adapter {
  return fromSpecAdapter(graphqlSpecAdapter, options);
}
