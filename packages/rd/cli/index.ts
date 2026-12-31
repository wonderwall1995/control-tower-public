#!/usr/bin/env node
import { runQa } from './qa.ts';
import { runDoctor, runInit } from './setup.ts';
// The rusty-design editor (and its local server) lives in control-tower's RD tab, so this CLI has the QA commands only (REQ-0021).
const args = process.argv.slice(2);
const io = { cwd: process.cwd(), log: (message: string) => console.log(message), error: (message: string) => console.error(message) };
if (args[0] === 'qa') {
    process.exitCode = await runQa(args.slice(1));
}
else if (args[0] === 'init' || args[0] === 'doctor') {
    try {
        process.exitCode = args[0] === 'init' ? await runInit(args.slice(1), io) : await runDoctor(args.slice(1), io);
    }
    catch (error) {
        console.error(error instanceof Error ? error.message : args[0] + ' 실패');
        process.exitCode = 2;
    }
}
else {
    console.log('control-tower-rd init [--runner playwright] [--dry-run]: 디자인 QA 설정·예제 만들기\ncontrol-tower-rd doctor [--captures qa-captures] [--json]: 설치·캡처 품질 진단\ncontrol-tower-rd qa --help: 디자인 회귀 비교\n편집기는 control-tower의 RD 탭에 있습니다.');
    if (args.length && !args.includes('--help')) process.exitCode = 2;
}
