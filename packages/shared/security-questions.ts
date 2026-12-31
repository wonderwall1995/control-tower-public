// The questions of the AI code review (REQ-0078). Raise QUESTION_SET whenever a question or its rule changes.
// `original`: OWASP ASVS 5.0.0 (https://asvs.owasp.org/), CC BY-SA 4.0. An easy question covers only part of its original.
export const QUESTION_SET = 'Q-1';
export type Question = { id: string; easy: string; rule: string; original: string };
export const QUESTIONS: Question[] = [
  { id: '1.2.4', easy: '사용자 입력이 DB 조회문에 그대로 섞이지 않나?', rule: '조회문을 만들거나 실행하는 코드가 범위에 없으면 해당 없음.',
    original: 'Verify that data selection or database queries (e.g., SQL, HQL, NoSQL, Cypher) use parameterized queries, ORMs, entity frameworks, or are otherwise protected from SQL Injection and other database injection attacks. This is also relevant when writing stored procedures.' },
  { id: '1.2.5', easy: '사용자 입력이 서버 명령어에 섞이지 않나?', rule: '프로그램을 실행하는 코드가 있으면 고정 인자만 쓰더라도 충족 또는 조치 필요로 답한다. 없으면 해당 없음.',
    original: 'Verify that the application protects against OS command injection and that operating system calls use parameterized OS queries or use contextual command line output encoding.' },
  { id: '1.3.2', easy: '입력값을 코드로 실행하는 부분이 없나?', rule: 'eval 같은 동적 실행 코드가 없으면 충족이 아니라 해당 없음.',
    original: 'Verify that the application avoids the use of eval() or other dynamic code execution features such as Spring Expression Language (SpEL). Where there is no alternative, any user input being included must be sanitized before being executed.' },
  { id: '2.2.2', easy: '입력값 검사를 화면뿐 아니라 서버에서도 하나?', rule: '서버가 요청 값을 받는 곳을 모두 확인한다. 한 곳이라도 검사 없이 쓰면 조치 필요.',
    original: 'Verify that the application is designed to enforce input validation at a trusted service layer. While client-side validation improves usability and should be encouraged, it must not be relied upon as a security control.' },
  { id: '3.2.2', easy: '사용자가 쓴 글이 화면에서 코드로 실행되지 않나?', rule: '화면에 값을 출력하는 코드가 범위에 없으면 해당 없음.',
    original: 'Verify that content intended to be displayed as text, rather than rendered as HTML, is handled using safe rendering functions (such as createTextNode or textContent) to prevent unintended execution of content such as HTML or JavaScript.' },
  { id: '5.2.2', easy: '업로드 파일의 확장자와 실제 내용을 확인하나?', rule: '파일을 받는 코드가 범위에 없으면 해당 없음.',
    original: 'Verify that when the application accepts a file, either on its own or within an archive such as a zip file, it checks if the file extension matches an expected file extension and validates that the contents correspond to the type represented by the extension. This includes, but is not limited to, checking the initial \'magic bytes\', performing image re-writing, and using specialized libraries for file content validation. For L1, this can focus just on files which are used to make specific business or security decisions. For L2 and up, this must apply to all files being accepted.' },
  { id: '5.3.2', easy: '사용자가 보낸 파일 이름으로 서버의 다른 파일에 접근할 수 없나?', rule: '요청이나 저장된 설정 값이 파일 경로에 닿지 않으면 해당 없음.',
    original: 'Verify that when the application creates file paths for file operations, instead of user-submitted filenames, it uses internally generated or trusted data, or if user-submitted filenames or file metadata must be used, strict validation and sanitization must be applied. This is to protect against path traversal, local or remote file inclusion (LFI, RFI), and server-side request forgery (SSRF) attacks.' },
  { id: '13.3.1', easy: '비밀번호나 키가 코드에 들어가지 않았나?', rule: '코드에 값이 있는지만 판정한다. 비밀값 보관소를 쓰는지는 판정하지 않고 reason에 적는다.',
    original: 'Verify that a secrets management solution, such as a key vault, is used to securely create, store, control access to, and destroy backend secrets. These could include passwords, key material, integrations with databases and third-party systems, keys and seeds for time-based tokens, other internal secrets, and API keys. Secrets must not be included in application source code or included in build artifacts. For an L3 application, this must involve a hardware-backed solution such as an HSM.' },
  { id: '16.2.5', easy: '비밀번호나 토큰이 로그에 남지 않나?', rule: '로그를 남기는 코드가 범위에 없으면 해당 없음.',
    original: 'Verify that when logging sensitive data, the application enforces logging based on the data\'s protection level. For example, it may not be allowed to log certain data, such as credentials or payment details. Other data, such as session tokens, may only be logged by being hashed or masked, either in full or partially.' },
  { id: '16.5.1', easy: '오류가 났을 때 내부 정보가 사용자에게 보이지 않나?', rule: '요청에 오류를 응답하는 코드가 범위에 없으면 해당 없음.',
    original: 'Verify that a generic message is returned to the consumer when an unexpected or security-sensitive error occurs, ensuring no exposure of sensitive internal system data such as stack traces, queries, secret keys, and tokens.' },
];
