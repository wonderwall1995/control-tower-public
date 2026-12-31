import type { FactoryStatus } from '@control-tower/shared/api-factory/queue.ts';

export const list = (value: unknown) => Array.isArray(value) ? value as string[] : [];

/** 작동 여부: GitHub 토큰이 있으면 PR을 골라 실행할 수 있다(REQ-0053). 입력 토큰·대상 등록은 외부 신호를 받을 때만 필요하다. 서버가 이전 버전이라 필드가 빠져도 화면을 지우지 않는다. */
export function health(s: FactoryStatus | null, error: string | null): [string, string] {
  if (error) return ['down', '공장 API 응답 없음'];
  if (!s) return ['wait', '확인 중'];
  if (!s.counts || !Array.isArray(s.targets)) return ['warn', '서버 응답 형식이 다름: 서버를 다시 시작하세요'];
  if (s.counts.failed) return ['warn', `실패 ${s.counts.failed}건`];
  if (list(s.brokenItems).length) return ['warn', `읽지 못한 대기열 파일 ${list(s.brokenItems).length}개`];
  if (list(s.invalidTargets).length) return ['warn', `targets.json 형식 오류: ${list(s.invalidTargets).join(', ')}`];
  if (list(s.missingTargets).length) return ['warn', `로컬 저장소 없음: ${list(s.missingTargets).join(', ')}`];
  if (s.missingTargets === undefined || s.github === undefined) return ['warn', '서버가 이전 버전: 다시 시작하세요'];
  if (!s.github) return ['warn', 'GitHub 토큰 필요'];
  return ['ok', '작동 중'];
}
