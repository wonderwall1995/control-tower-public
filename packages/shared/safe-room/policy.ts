const ranges = {
  identifier: [1, 100], reference: [1, 100], tag: [1, 100], title: [1, 100],
  maxAdjustment: [0, 20], perPeer: [1, 20], minExamples: [2, 100],
  majorityPercent: [50, 99], limit: [1, 50]
} as const;

export type Policy = Readonly<{ version: 1; name: string } & Record<keyof typeof ranges, number>>;

export function parsePolicy(input: unknown): Policy {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('정책은 JSON 객체여야 합니다.');
  const p = input as Record<string, unknown>;
  if (p.version !== 1) throw new Error('정책 version은 1만 지원합니다.');
  if (typeof p.name !== 'string' || !/^[a-zA-Z0-9._-]{1,64}$/.test(p.name)) throw new Error('정책 name은 영문·숫자·._- 1~64자입니다.');
  for (const key of Object.keys(p)) {
    if (key !== 'version' && key !== 'name' && !Object.hasOwn(ranges,key)) throw new Error('알 수 없는 정책 항목: ' + key);
  }
  for (const [key,[min,max]] of Object.entries(ranges)) {
    const value = p[key];
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max)
      throw new Error('정책 ' + key + '에 ' + min + '~' + max + ' 사이 정수가 필요합니다.');
  }
  return Object.freeze({ ...p }) as Policy;
}

export const defaultPolicy = parsePolicy({
  version: 1, name: 'base-1', identifier: 5, reference: 4, tag: 2, title: 1,
  maxAdjustment: 2, perPeer: 1, minExamples: 2, majorityPercent: 50, limit: 5
});
