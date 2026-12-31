# cypress-realworld-for-portfolio TC 초안 (REQ-0081)

- 기준: `cypress-realworld-for-portfolio` `feat/loan` `0ee35b2`. 소스로 동작을 읽어 작성했고, 앱을 실행해 확인하지 않았다.
- 149행: auth 20, nav 12, bank 11, dep 9, trf 20, list 25, det 12, noti 5, set 10, loan 11, auto 14. ID는 `rwa-<영역>-NNN`.
- 대출·자동이체 행은 PR #16(main 미병합) 기능이다(비고에 표시).
- 제외: 시연(테스트 실행 아코디언·하단 바)과 테스트 보고 API, 모바일 화면 전용 배치, API 직접 호출 권한 시험.
- `비고`의 "결함 후보"·"(현재 동작 추정)"은 실행해 확인한 뒤 기대 결과를 확정한다.

## 가져오기

TC 화면의 **불러오기**에서 이 폴더의 `*.json`을 모두 고른다. 미리보기의 "추가 149"를 확인하고 적용한다.

**주의**: 불러오기는 로컬 JSON만 바꾼다. 이 행들이 시트에 없는 상태에서 "로컬 JSON을 시트에 맞추기"(DEC-0067)를 하면 사라질 수 있다.
