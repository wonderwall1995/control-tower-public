// Pipe one JSON event through stdin. The API remains the only owner of the archive.
const token = process.env.CONTROL_TOWER_LOG_TOKEN;
if (!token) { console.error('CONTROL_TOWER_LOG_TOKEN을 서버와 이 명령에 설정하세요.'); process.exitCode = 1; }
else {
  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of process.stdin) {
      size += chunk.length;
      if (size > 16 * 1024) throw new Error('로그 입력은 최대 16KB입니다.');
      chunks.push(chunk);
    }
    const response = await fetch(`http://127.0.0.1:${process.env.CONTROL_TOWER_PORT || 4310}/api/logs`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: Buffer.concat(chunks).toString('utf8'),
    });
    if (!response.ok) throw new Error(`로그 입력 실패: HTTP ${response.status}`);
    console.log(JSON.stringify(await response.json()));
  } catch (error) { console.error(error instanceof Error ? error.message : '로그 입력 실패'); process.exitCode = 1; }
}
