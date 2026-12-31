// What the repository installs at one commit, read from GitHub: npm packages from pnpm-lock.yaml and which other
// ecosystems have a manifest. Used to compare public notices with the product (REQ-0078).
import { parseAllDocuments } from 'yaml';
import type { Inventory } from '@control-tower/shared/security-checker.ts';
import { countAreas } from '@control-tower/shared/product-areas.ts';
import type { GitHub } from '../github.ts';

const MANIFESTS: [string, RegExp][] = [
  ['npm', /(^|\/)(package\.json|package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$/], ['pip', /(^|\/)(requirements[^/]*\.txt|pyproject\.toml|Pipfile(\.lock)?|poetry\.lock|setup\.py|uv\.lock)$/],
  ['maven', /(^|\/)(pom\.xml|build\.gradle(\.kts)?|gradle\.lockfile)$/], ['go', /(^|\/)go\.(mod|sum)$/], ['rust', /(^|\/)Cargo\.(toml|lock)$/],
  ['nuget', /(^|\/)(packages\.config|packages\.lock\.json|[^/]+\.(cs|fs|vb)proj)$/], ['composer', /(^|\/)composer\.(json|lock)$/],
  ['rubygems', /(^|\/)(Gemfile(\.lock)?|[^/]+\.gemspec)$/], ['actions', /^\.github\/workflows\/[^/]+\.ya?ml$|(^|\/)action\.ya?ml$/],
  ['erlang', /(^|\/)(mix\.(exs|lock)|rebar\.(config|lock))$/], ['pub', /(^|\/)pubspec\.(yaml|lock)$/], ['swift', /(^|\/)Package\.(swift|resolved)$/],
];

/** Every `name@version` in a pnpm lockfile (v9 writes pnpm's own packages as a separate YAML document). */
export function lockedPackages(raw: string): Record<string, string[]> {
  const found: Record<string, Set<string>> = Object.create(null);
  for (const doc of parseAllDocuments(raw)) {
    if (doc.errors.length) throw new Error('invalid lockfile');
    const packages = (doc.toJS({ maxAliasCount: 0 }) as { packages?: Record<string, unknown> } | null)?.packages ?? {};
    for (const key of Object.keys(packages)) {
      const id = key.split('(')[0]!, at = id.lastIndexOf('@');
      if (at > 0) (found[id.slice(0, at)] ??= new Set()).add(id.slice(at + 1));
    }
  }
  return Object.fromEntries(Object.entries(found).map(([name, versions]) => [name, [...versions]]));
}

export async function readInventory(client: GitHub, api: string, commit: string): Promise<Inventory> {
  type Tree = { truncated: boolean; tree: { path: string; type: string; sha: string }[] };
  const { truncated, tree } = await client.rest<Tree>(api + '/git/trees/' + commit + '?recursive=1');
  const files = tree.filter(f => f.type === 'blob');
  const ecosystems = MANIFESTS.filter(([, test]) => files.some(f => test.test(f.path))).map(([name]) => name);
  const base: Inventory = { commit, complete: !truncated, ecosystems, known: MANIFESTS.map(([name]) => name), lockfile: null, packages: {},
    areas: countAreas(files.map(f => f.path)) };
  // shortcut: one pnpm-lock.yaml at the root; a repository with other npm lockfiles stays "unknown" until they are read too.
  const lock = files.find(f => f.path === 'pnpm-lock.yaml');
  const others = files.some(f => f !== lock && /(^|\/)(pnpm-lock\.yaml|package-lock\.json|yarn\.lock)$/.test(f.path));
  if (!lock || others) return base;
  const blob = await client.rest<{ content: string; encoding: string }>(api + '/git/blobs/' + lock.sha);
  if (blob.encoding !== 'base64') throw new Error('unexpected blob');
  return { ...base, lockfile: lock.path, packages: lockedPackages(Buffer.from(blob.content, 'base64').toString('utf8')) };
}
