#!/usr/bin/env node
// Tells your shared AI memory some made-up facts, then asks each assistant for them.
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const ASKERS = ['direct', 'claude', 'codex'];
export const load = file => JSON.parse(readFileSync(file, 'utf8'));

// {tmp} is a fresh folder for this run, {here} the config's folder, {id} {fact} {question} come from the fact
export function fill(value, vars) {
  if (typeof value === 'string') return value.replace(/\{(tmp|here|id|fact|question)\}/g, (m, k) => vars[k] ?? m);
  if (Array.isArray(value)) return value.map(v => fill(v, vars));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v, vars)]));
  return value;
}

export function checkConfig(c) {
  for (const k of ['server', 'save']) if (!c[k]) throw new Error(`config: "${k}" is missing`);
  if (c.throwaway !== true) throw new Error('config: this writes made-up facts into the memory. Point it at a spare store, then set "throwaway": true.');
  return c;
}

// Windows can't start npm's .cmd files directly. Run the program behind them instead, without a shell.
export function program(name, { env = process.env, platform = process.platform } = {}) {
  if (platform !== 'win32' || /[\\/]/.test(name)) return [name, []];
  for (const dir of String(env.PATH || env.Path || '').split(delimiter).filter(Boolean)) {
    if (existsSync(join(dir, `${name}.exe`))) return [join(dir, `${name}.exe`), []];
    const shim = join(dir, `${name}.cmd`);
    if (!existsSync(shim)) continue;
    const npm = join(dir, 'node_modules', 'npm', 'bin', `${name}-cli.js`);
    if (existsSync(npm)) return [process.execPath, [npm]];
    const behind = readFileSync(shim, 'utf8').match(/"%(?:~dp0|dp0%)\\?([^"%]+\.(?:exe|[cm]?js))"\s+%\*/);
    if (!behind) break;
    const file = join(dir, ...behind[1].split('\\'));
    return file.endsWith('.exe') ? [file, []] : [process.execPath, [file]];
  }
  return [name, []];
}

// A path written relative to the config's folder means the same file for every program that gets it
export function anchor(server, here) {
  const full = v => /^\.{0,2}[\\/]|[\\/].*\.[cm]?js$|^[^-\\/@][^\\/]*\.[cm]?js$/.test(v) && existsSync(resolve(here, v)) ? resolve(here, v) : v;
  return { ...server, command: full(server.command), args: (server.args || []).map(full) };
}

// A very small MCP client over stdio
export function connect({ command, args = [], env = {} }, { timeout = 60_000 } = {}) {
  const [file, before] = program(command);
  const child = spawn(file, [...before, ...args], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  const waiting = new Map();
  let buf = '', err = '', next = 1, dead = null;
  const fail = e => { dead = e; for (const w of waiting.values()) w.no(e); waiting.clear(); };
  child.stderr.on('data', d => { err = (err + d).slice(-2000); });
  child.stdin.on('error', () => {});
  child.on('error', e => fail(e));
  child.on('close', code => fail(new Error(`the memory server stopped (${code}) ${err.trim()}`)));
  child.stdout.setEncoding('utf8').on('data', d => {
    buf += d;
    for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) {
      let m; try { m = JSON.parse(buf.slice(0, i)); } catch { continue; }
      const w = !m.method && waiting.get(m.id);
      if (!w) continue;
      waiting.delete(m.id);
      m.error ? w.no(new Error(m.error.message)) : w.yes(m.result);
    }
  });
  const send = m => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
  const ask = (method, params) => new Promise((yes, no) => {
    if (dead) return no(dead);
    const id = next++, timer = setTimeout(() => { waiting.delete(id); no(new Error(`${method} timed out`)); }, timeout);
    waiting.set(id, { yes: r => { clearTimeout(timer); yes(r); }, no: e => { clearTimeout(timer); no(e); } });
    send({ id, method, params });
  });
  return {
    async start() {
      await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'recall-check', version: '0.1.0' } });
      send({ method: 'notifications/initialized' });
    },
    async call(name, args) {
      const r = await ask('tools/call', { name, arguments: args });
      const text = (r.content || []).map(c => c.text || '').join('\n');
      if (r.isError) throw new Error(`${name}: ${text}`);
      return text;
    },
    close() { child.stdin.end(); child.kill(); },
  };
}

// Old values first, then the facts, then unrelated notes on top
export async function tell(client, config, quiz, vars) {
  const save = (id, fact) => client.call(config.save.tool, fill(config.save.args, { ...vars, id, fact }));
  for (const f of quiz.facts) {
    if (f.old) await save(f.id, f.old);
    await save(f.id, f.text);
  }
  for (const [i, topic] of (quiz.noise || []).entries()) await save(`n${i}`, `Made-up filler: notes on the ${topic.toLowerCase()} and what to do next.`);
}

export function right(fact, answer) {
  const a = String(answer || '').toLowerCase();
  const has = s => new RegExp(`(?<![\\p{L}\\p{N}])${s.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}s?(?![\\p{L}\\p{N}])`, 'u').test(a);
  return fact.expect.every(has) && !(fact.reject || []).some(has);
}

export const question = quiz => [
  'This is a memory check. Every fact in it is made up. Answer only from the memory connector called memory: search it for each question. Do not save or change anything.',
  'Where a fact changed, give the current one. If you cannot find something, answer "unknown".',
  'Reply with only a JSON object from question id to a short answer.',
  '', ...quiz.facts.map(f => `${f.id}: ${f.question}`),
].join('\n');

export function answers(text) {
  const s = String(text || '');
  try { const o = JSON.parse(s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1)); return o && typeof o === 'object' ? o : null; } catch { return null; }
}

function run(command, args, input, cwd, timeout = 10 * 60_000) {
  return new Promise(done => {
    let out = '', err = '';
    // RECALL_CHECK_CLAUDE or RECALL_CHECK_CODEX: the full path, for a program that isn't on PATH
    const [file, before] = program(process.env[`RECALL_CHECK_${command.toUpperCase()}`] || command);
    const child = spawn(file, [...before, ...args], { cwd });
    // on a timeout, stop what it started too, and don't wait on pipes a leftover process still holds
    const timer = setTimeout(() => {
      if (process.platform === 'win32') spawnSync('taskkill', ['/t', '/f', '/pid', String(child.pid)]);
      else child.kill('SIGKILL');
      child.stdout.destroy(); child.stderr.destroy();
    }, timeout);
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    child.stdin.on('error', () => {});
    child.on('error', e => { clearTimeout(timer); done({ code: -1, out, err: e.message }); });
    child.on('close', code => { clearTimeout(timer); done({ code, out, err }); });
    child.stdin.end(input);
  });
}

// What each assistant is started with. Only the named read tools are allowed.
export function command(who, server, readTools, dir) {
  if (who === 'claude') {
    const file = join(dir, 'mcp.json');
    writeFileSync(file, JSON.stringify({ mcpServers: { memory: { type: 'stdio', ...server } } }));
    return ['claude', ['-p', '--output-format', 'text', '--strict-mcp-config', '--mcp-config', file, '--tools', '',
      '--allowedTools', readTools.map(t => `mcp__memory__${t}`).join(','), '--permission-mode', 'dontAsk']];
  }
  const t = v => JSON.stringify(v);   // JSON strings and string lists are valid TOML
  const env = Object.entries(server.env || {}).map(([k, v]) => `${t(k)} = ${t(v)}`).join(', ');
  const tools = readTools.map(n => `${t(n)} = { approval_mode = "approve" }`).join(', ');
  return ['codex', ['exec', '--ignore-user-config',
    // account apps, plugins and web search are on by default and are not part of the settings skipped above
    ...['features.apps=false', 'features.plugins=false', 'features.multi_agent=false', 'features.image_generation=false', 'web_search="disabled"'].flatMap(v => ['-c', v]),
    '--skip-git-repo-check', '--sandbox', 'read-only', '-c', 'features.shell_tool=false',
    '-c', `mcp_servers={memory = {command = ${t(server.command)}, args = ${t(server.args || [])}, env = {${env}}, enabled_tools = ${t(readTools)}, tools = {${tools}}}}`,
    '--output-last-message', join(dir, 'codex.txt'), '-']];
}

async function askAssistant(who, { server, readTools, dir, quiz }) {
  const [cmd, args] = command(who, server, readTools, dir);
  const r = await run(cmd, args, question(quiz), dir);
  let said = r.out;
  if (who === 'codex') { try { said = readFileSync(join(dir, 'codex.txt'), 'utf8'); } catch { said = ''; } }
  const got = r.code === 0 ? answers(said) : null;
  return got ? { got } : { skipped: (r.err || r.out).trim().split('\n').at(-1)?.slice(0, 200) || `no usable reply (exit ${r.code})` };
}

export async function recallCheck({ config, quiz, here = HERE, only, ask = askAssistant, pass = 0.9 }) {
  checkConfig(config);
  const askers = only || config.askers || ['direct'];
  for (const a of askers) if (!ASKERS.includes(a)) throw new Error(`unknown asker "${a}" (use ${ASKERS.join(', ')})`);
  if (askers.includes('direct') && !config.search) throw new Error('config: "search" is needed for direct');
  const readTools = config.readTools || [config.search?.tool].filter(Boolean);
  if (askers.some(a => a !== 'direct') && !readTools.length) throw new Error('config: "readTools" is needed for claude and codex');
  const dir = mkdtempSync(join(tmpdir(), 'recall-check-'));
  const vars = { tmp: dir, here };
  const server = anchor(fill(config.server, vars), here);
  const client = connect(server);
  try {
    await client.start();
    await tell(client, config, quiz, vars);
    const results = [];
    for (const who of askers) {
      let got, skipped;
      if (who === 'direct') {
        got = {};
        for (const f of quiz.facts) got[f.id] = await client.call(config.search.tool, fill(config.search.args, { ...vars, id: f.id, question: f.question }));
      } else ({ got, skipped } = await ask(who, { server, readTools, dir, quiz }));
      // not asked is not the same as forgot
      if (!got) { results.push({ who, skipped }); continue; }
      const missed = quiz.facts.filter(f => !right(f, got[f.id])).map(f => f.id);
      results.push({ who, right: quiz.facts.length - missed.length, of: quiz.facts.length, missed });
    }
    const graded = results.filter(r => !r.skipped);
    return { ok: graded.length > 0 && graded.every(r => r.right >= r.of * pass), results };
  } finally {
    client.close();
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch {}
  }
}

export const lines = report => report.results.map(r => r.skipped ? `${r.who}: not asked (${r.skipped})`
  : `${r.who}: ${r.right} of ${r.of}${r.missed.length ? `, missed ${r.missed.join(' ')}` : ''}`);

async function main(argv) {
  const at = k => { const i = argv.indexOf(k); return i < 0 ? '' : argv[i + 1] || ''; };
  const file = resolve(at('--config') || join(HERE, 'examples/notes.json'));
  const report = await recallCheck({ config: load(file), here: dirname(file), quiz: load(resolve(at('--facts') || join(HERE, 'facts.json'))), only: at('--only') ? at('--only').split(',') : undefined });
  console.log(argv.includes('--json') ? JSON.stringify(report) : lines(report).join('\n'));
  return report.ok ? 0 : 1;
}

// realpath: an npm install starts this through a link
if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  process.exitCode = await main(process.argv.slice(2)).catch(e => { console.error(e.message); return 2; });
}
