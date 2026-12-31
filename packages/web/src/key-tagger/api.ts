import { createHttpApi } from './platform/httpApi'

// 화면은 이 모듈의 api만 부른다. window.electronAPI를 직접 부르지 않는다.
// control-tower 이식본(REQ-0018): Electron 데스크톱의 풀 스펙을 HTTP(/api/key-tagger)로 쓴다.
// 원본 데스크톱의 기능을 그대로 쓴다. 원본 Web 체험판의 기능 막기·견본 재생성·zip 미리보기는 옮기지 않았다(REQ-0019에서 정리).

export const api: TaggerApi = createHttpApi()

// 이 환경에서 되는 기능. 화면은 이 값을 보고 버튼을 보이거나 숨긴다.
export interface Capabilities {
  // 작업 폴더를 고르고 바꾸기
  workspace: boolean
  // 폴더를 운영체제의 파일 탐색기로 열기
  revealInOs: boolean
}

// 작업 폴더는 data/key-tagger로 고정, 탐색기 열기는 브라우저에서 못 하므로 끈다 (docs/key-tagger.md App 귀속 검토).
export const caps: Capabilities = { workspace: false, revealInOs: false }
