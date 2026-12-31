# Control Tower 데스크톱 앱

- `pnpm app`: 개발용 창. 이미 켜 둔 개발 화면(127.0.0.1:5173)을 연다.
- `pnpm app:build`: Windows x64 설치 파일을 만든다. 게시는 하지 않는다. Rust가 필요하다.
  결과: `packages/app/src-tauri/target/release/bundle/nsis/Control Tower_<버전>_x64-setup.exe`

설치한 PC에는 이 저장소·Node·DB가 없어도 된다. WebView2가 없으면 설치 중에 내려받는다.

## 동작

1. 앱이 `%LOCALAPPDATA%\dev.controltower.desktop\app`에 프로그램을 펼친다. 새 빌드를 설치하면 코드만 바꾼다. `data/`는 처음 한 번만 채우고 `.local/`(설정·비밀값)은 건드리지 않는다.
2. 담아 둔 Node로 서버를 http://127.0.0.1:4390 에서 켜고 화면을 연다. 앱이 꺼지면 서버도 꺼진다.
3. 서버 오류는 `%LOCALAPPDATA%\dev.controltower.desktop\server.log`에 남는다.

## 담기는 것

Git이 추적하는 `packages/{server,shared,rd}`와 `data/`의 현재 파일, 화면 빌드, 운영 의존성, 빌드에 쓴 Node. Git 제외 파일(설정·키·실제 DB 추출)은 담지 않는다. TC는 키가 필요 없는 로컬 파일 설정으로 시작한다.

## 제약

- Safe-room은 Git 저장소의 문서를 다루므로 설치 앱에서는 쓸 수 없다. GT와 실행 기록은 Settings › Common에 DB 주소를 넣어야 켜진다.
- Git·Docker·`claude`·보안 스캐너를 부르는 기능은 그 PC에 해당 프로그램이 있어야 한다.
- 코드 서명이 없어 다른 PC에서 Windows SmartScreen 경고가 나올 수 있다.
