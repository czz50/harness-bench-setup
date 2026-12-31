// Checks that PowerShell-unrelated (Node → CreateProcess) argument passing
// preserves quotes, backslashes and newlines all the way into the trace.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const cwd = path.join(here, 'cwd-quote');
fs.rmSync(cwd, { recursive: true, force: true });
fs.mkdirSync(cwd, { recursive: true });
const prompt = '请做引号测试。\n第二行："引号"保留。\nbackslash: C:\\temp\\x\nsingle: \'x\' end';
const exe = path.join(process.env.USERPROFILE, '.local', 'bin', 'monesy.exe');
const res = spawnSync(exe, [
  '--baseurl', 'http://127.0.0.1:18765/v1',
  '--key', 'test-key-123',
  'prompt', prompt,
], { cwd, encoding: 'utf8', env: { ...process.env, HB_AGENT_DEBUG: '1' } });
console.log('exit', res.status);
console.log('stdout head', res.stdout.slice(0, 500));
console.log('stderr', res.stderr.slice(0, 500));
const m = res.stdout.match(/<hb_result>\s*([\s\S]*?)\s*<\/hb_result>/);
if (!m) process.exit(1);
const out = JSON.parse(m[1]);
const first = JSON.parse(fs.readFileSync(out.trace, 'utf8').split('\n')[0]);
console.log('trace prompt exact:', first.content === prompt);
if (first.content !== prompt) {
  console.log('wanted', JSON.stringify(prompt));
  console.log('got   ', JSON.stringify(first.content));
  process.exit(1);
}
console.log('answer:', JSON.stringify(out.answer));
console.log('outputs:', JSON.stringify(out.outputs));
