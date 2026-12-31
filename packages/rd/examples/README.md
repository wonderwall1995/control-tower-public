# control-tower-rd 예시 (Playwright)

테스트 안에서 RD 캡처·비교 함수를 직접 쓰는 예시 세 개입니다. 결과는 `testInfo.attach`로 붙여 HTML 리포트와 Trace Viewer의 첨부 탭에서 보고, `test.step`으로 트레이스에 이름 있는 단계로 남깁니다. 배포 패키지에는 들어가지 않습니다.

| 파일 | 대상 | 보여 주는 것 |
| --- | --- | --- |
| [signin.spec.ts](signin.spec.ts) | `/signin` | `lintScreen`으로 첫 화면 결함 점검, 같은 테스트 안 상태 전후(`compareRecords`) 비교: 로그인 실패 뒤 오류 문구만 추가 |
| [main.spec.ts](main.spec.ts) | `/main` | 저장한 기준 화면과 회귀 비교, `mask`로 날짜 제외. 첫 실행은 기준 저장 |
| [settings.spec.ts](settings.spec.ts) | `/settings` | 의도한 변경의 범위 확인: 어두운 화면은 색 속성만 바뀌어야 함 |

`app/`은 예시가 대상으로 삼는 정적 페이지입니다. 실제 프로젝트에서는 경로·`data-testid`를 그 앱에 맞게 바꿉니다.

## 실행

설치(`npm install -D @wonderwall1995/control-tower-rd @playwright/test`) 뒤 `playwright.config`의 `baseURL`을 앱 주소로 두고:

```powershell
npx playwright test --trace on
npx playwright show-report      # 첨부(rd-*.md, 현재 화면) 확인
```

검증: control-tower의 `pnpm rd:check`가 묶은 패키지를 빈 프로젝트에 설치하고 이 예시 셋을 `app/` 대상으로 두 번 실행합니다(두 번째에 main 기준 비교).
