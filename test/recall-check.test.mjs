import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { anchor, answers, command, load, program, recallCheck, right } from '../recall-check.mjs';

const at = p => fileURLToPath(new URL(p, import.meta.url));
const config = load(at('../examples/notes.json')), quiz = load(at('../facts.json')), here = at('../examples');

test('the example memory gives the facts back', async () => {
  const r = await recallCheck({ config, quiz, here });
  assert.equal(r.ok, true, JSON.stringify(r));
});

test('--json prints the report instead of the text summary', () => {
  const output = execFileSync(process.execPath, [at('../recall-check.mjs'), '--only', 'direct', '--json'], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(output), {
    ok: true,
    results: [{ who: 'direct', right: quiz.facts.length, of: quiz.facts.length, missed: [] }],
  });
});

test('an assistant that forgets fails, one that could not be asked is not counted', async () => {
  const forgot = await recallCheck({ config, quiz, here, only: ['claude'], ask: async () => ({ got: {} }) });
  assert.deepEqual([forgot.ok, forgot.results[0].right], [false, 0]);
  const away = await recallCheck({ config, quiz, here, only: ['direct', 'codex'], ask: async () => ({ skipped: 'not installed' }) });
  assert.equal(away.ok, true);
  assert.equal(away.results[1].skipped, 'not installed');
});

test('refuses a config that has not said the memory is a spare one', async () => {
  await assert.rejects(recallCheck({ config: { ...config, throwaway: false }, quiz, here }), /throwaway/);
});

test('an old answer is wrong', () => {
  const fact = { expect: ['walnut'], reject: ['blue bin'] };
  assert.equal(right(fact, 'the Walnut crate'), true);
  assert.equal(right(fact, 'the walnut crate, or the blue bin'), false);
});

test('reads answers wrapped in other words', () => {
  assert.deepEqual(answers('Here:\n```json\n{"f1":"a"}\n```'), { f1: 'a' });
  assert.equal(answers('no idea'), null);
});

test('assistants only get the read tools', () => {
  const [, args] = command('codex', { command: 'x', args: [], env: { A: 'b' } }, ['search_notes'], '/tmp');
  assert.match(args.join(' '), /enabled_tools = \["search_notes"\]/);
});

test('codex is started without the user\'s own connectors', () => {
  const args = command('codex', { command: 'x' }, ['s'], '/tmp')[1];
  for (const a of ['--ignore-user-config', 'features.apps=false', 'features.plugins=false', 'web_search="disabled"']) assert.ok(args.includes(a), a);
});

test('runs through a link, as an npm install does', { skip: process.platform === 'win32' }, () => {
  const link = join(mkdtempSync(join(tmpdir(), 'rc-')), 'recall-check');
  symlinkSync(at('../recall-check.mjs'), link);
  assert.match(execFileSync(process.execPath, [link], { encoding: 'utf8' }), /direct: 10 of 10/);
});

test('finds the program behind an npm .cmd file on Windows', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rc-'));
  mkdirSync(join(dir, 'node_modules'));
  writeFileSync(join(dir, 'codex.cmd'), '"%_prog%"  "%dp0%\\node_modules\\codex.js" %*\r\n');
  assert.deepEqual(program('codex', { env: { PATH: dir }, platform: 'win32' }), [process.execPath, [join(dir, 'node_modules', 'codex.js')]]);
});

test('relative server paths start from the config folder', () => {
  const s = anchor({ command: 'node', args: ['notes-server.mjs', '-y', '@modelcontextprotocol/server-memory'] }, here);
  assert.deepEqual(s.args, [join(here, 'notes-server.mjs'), '-y', '@modelcontextprotocol/server-memory']);
});
