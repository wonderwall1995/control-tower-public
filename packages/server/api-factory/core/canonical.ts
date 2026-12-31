// 결정적 출력: 같은 입력이면 바이트 단위로 같은 JSON을 낸다.

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function sortBy<T>(items: readonly T[], key: (item: T) => string): T[] {
  return [...items].sort((a, b) => cmp(key(a), key(b)));
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value).sort(cmp)) {
      const v = (value as Record<string, unknown>)[k];
      if (v !== undefined) out[k] = canonicalize(v);
    }
    return out;
  }
  return value;
}

/** 객체 키를 정렬해 직렬화한다. 배열 순서는 호출자가 정렬해서 넘긴다. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value), null, 2) + "\n";
}
