import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { mkdtemp, writeFile, chmod, rm, readFile, readdir, symlink, realpath, access } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { ROUTES_FILE } from './routes-fixture.mjs';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const MAIN = join(rootDir, 'src', 'main.ts');
const PREFIX = 'dandelion-qa-023-';
const OUTER_TIMEOUT_MS = 60000;
const MINUTE_MS = 60000;
const HOUR_MS = 60 * MINUTE_MS;
const IDS = ['claude', 'claude-work', 'claude-animus', 'claude-deepseek', 'claude-ollama', 'agy', 'kimi', 'grok', 'codex', 'codex-animus', 'cursor', 'junie', 'hermes', 'kilo'];
const SPEND = "You've hit your individual spend limit · run /usage-credits to ask your admin for a higher limit · your weekly limit resets 5pm (Europe/London)";
const LIMIT_LINE = /^dandelion: claude-work hit its limit; not routed until (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000Z)\n$/;
const CODEX_LIMIT_LINE = /^dandelion: codex hit its limit; not routed until (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)\n$/;
const CREDITS = 'ERROR: Your workspace is out of credits. Ask your workspace owner to refill in order to continue.';
const CREDITS_TAIL = `${CREDITS}\n${CREDITS}\ntokens used\n175,593\n`;
const USAGE_TAIL = 'ERROR: You’ve hit your usage limit. To get more access now, send a request to your admin or try again in 2 hours 5 minutes.\ntokens used\n9,912\n';
const AGY_LIMIT_LINE = /^dandelion: agy hit its limit; not routed until (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)\n$/;
const QUOTA = 'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 166h30m58s.';
const AGY_ERROR = `AGY_ERROR: ${JSON.stringify({ short_error: `RESOURCE_EXHAUSTED (code 429): ${QUOTA}`, status: 'RESOURCE_EXHAUSTED', error_code: 429, code_kind: 'http', retryable: true, error_id: '2b3d89f5-5997-47e7-98de-751fe95fc362-126' })}`;
const QUOTA_TAIL = `I will wait for the subagents to deliver their reviews.\nerror: ${QUOTA} (response may be truncated)\n${AGY_ERROR}\n`;
const QUOTA_NO_RESET = 'error: Individual quota reached. Please upgrade your subscription to increase your limits.\n';
const QUOTA_MS = ((166 * 60 + 30) * 60 + 58) * 1000;

const FAKE_CLI = `#!/usr/bin/env node
const fs = require('node:fs'), path = require('node:path'), { spawn } = require('node:child_process');
const mode = fs.readFileSync(0, 'utf8').trim();
const me = path.basename(process.argv[1]);
fs.writeFileSync(path.join(process.cwd(), 'seen-' + me + '.json'), JSON.stringify({ me, args: process.argv.slice(2), mode }));
const SPEND = ${JSON.stringify(SPEND)};
const result = (text, isError) => JSON.stringify({ type: 'result', subtype: 'success', is_error: isError, terminal_reason: 'api_error', api_error_status: 429, result: text });
if (mode === 'linger') {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => undefined, 9000)'], { stdio: ['ignore', 'inherit', 'inherit'] });
  fs.writeFileSync(path.join(process.cwd(), 'grandchild.pid'), String(child.pid));
  child.unref();
}
const outputs = {
  limit: ['agent chatter\\n' + result(SPEND, true) + '\\n', 'claude stderr\\n', 1],
  linger: [result(SPEND, true) + '\\n', '', 1],
  plain: [SPEND + '\\n', '', 1],
  trailing: [result(SPEND, true) + '\\nbye\\n', '', 1],
  'not-error': [result(SPEND, false) + '\\n', '', 1],
  zero: [result(SPEND, true) + '\\n', '', 0],
  credits: ['', ${JSON.stringify(CREDITS_TAIL)}, 1],
  usage: ['', ${JSON.stringify(USAGE_TAIL)}, 1],
  quota: [${JSON.stringify(QUOTA_TAIL)}, '', 3],
  'quota-no-reset': ['', ${JSON.stringify(QUOTA_NO_RESET)}, 1]
};
const [out, err, code] = outputs[mode] || ['fake stdout\\n', 'fake stderr\\n', 7];
process.stdout.write(out);
process.stderr.write(err);
process.exitCode = code;
`;

const temps = [];

async function tempDir() {
  const dir = await realpath(await mkdtemp(join(tmpdir(), PREFIX)));
  temps.push(dir);
  return dir;
}

async function fakeBin() {
  const dir = await tempDir();
  await symlink(process.execPath, join(dir, 'node'));
  await symlink('/bin/sh', join(dir, 'sh'));
  await writeFile(join(dir, 'fake-cli'), FAKE_CLI);
  await chmod(join(dir, 'fake-cli'), 0o755);
  for (const name of ['claude', 'codex', 'agy']) await symlink('fake-cli', join(dir, name));
  return dir;
}

function inHours(hours) {
  return new Date(Date.now() + hours * HOUR_MS).toISOString();
}

function weekly(usedPct) {
  return [{ label: 'weekly', kind: 'weekly', usedPct, resetsAt: inHours(72) }];
}

async function routesFile() {
  const fixture = JSON.parse(await readFile(ROUTES_FILE, 'utf8'));
  const template = { before: [], after: ['-p'], stdin: true };
  const file = join(await tempDir(), 'routes.json');
  await writeFile(file, JSON.stringify({ ...fixture, headless: { claude: template, codex: template, agy: template } }));
  return file;
}

async function stateDir(usages = { 'claude-work': weekly(0), codex: weekly(50) }) {
  const dir = await tempDir();
  const fetchedAt = new Date().toISOString();
  await writeFile(join(dir, 'snapshot.json'), JSON.stringify(IDS.map((id) => (usages[id] === undefined
    ? { id, displayName: id, status: 'unavailable', reason: 'qa', windows: [], fetchedAt }
    : { id, displayName: id, status: 'ok', windows: usages[id], fetchedAt }))));
  await writeFile(join(dir, 'eligibility.json'), '{}');
  return dir;
}

async function collect(child) {
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => (stdout += chunk));
  child.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));
  const [status] = await once(child, 'close');
  return { stdout, stderr, status };
}

async function dandelion(args, ctx) {
  const home = await tempDir();
  const env = { HOME: home, TZ: 'UTC', PATH: ctx.bin, NO_COLOR: '1', DANDELION_STATE_FILE: join(ctx.state, 'eligibility.json'), DANDELION_ROUTES_FILE: ctx.routes, DANDELION_KIMI_PORT: '1' };
  return collect(spawn(process.execPath, [MAIN, ...args], { cwd: rootDir, env, timeout: OUTER_TIMEOUT_MS }));
}

function describe(label, result) {
  return `${label}\nexit ${result.status}\nstdout:\n${JSON.stringify(result.stdout)}\nstderr:\n${JSON.stringify(result.stderr)}`;
}

async function promptFile(mode) {
  const file = join(await tempDir(), 'prompt.md');
  await writeFile(file, `${mode}\n`);
  return file;
}

function headless(prompt, repo, ...rest) {
  return ['run', '--headless', ...rest, '--prompt-file', prompt, '--cwd', repo, '--max-age', '600'];
}

async function blocks(ctx) {
  return JSON.parse(await readFile(join(ctx.state, 'blocked.json'), 'utf8'));
}

async function exists(path) {
  return access(path).then(() => true, () => false);
}

function clockIn(zone, instant) {
  return new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(instant));
}

async function limitHitBlocksAndExits75(ctx) {
  const before = await dandelion(['route', '--max-age', '600'], ctx);
  assert.deepEqual(before, { stdout: 'model-b high claude-work\n', stderr: '', status: 0 }, describe('route before the hit', before));
  const repo = await tempDir();
  const started = Date.now();
  const hit = await dandelion(headless(await promptFile('limit'), repo), ctx);
  assert.equal(hit.status, 75, describe('run --headless hitting the limit', hit));
  assert.equal(hit.stdout, `agent chatter\n${JSON.stringify({ type: 'result', subtype: 'success', is_error: true, terminal_reason: 'api_error', api_error_status: 429, result: SPEND })}\n`, describe('stdout passes through', hit));
  assert.ok(hit.stderr.startsWith('claude stderr\n'), describe('stderr passes through', hit));
  const until = LIMIT_LINE.exec(hit.stderr.slice('claude stderr\n'.length))?.[1];
  assert.ok(until !== undefined, describe('the limit line', hit));
  assert.equal(clockIn('Europe/London', until), '17:00', until);
  assert.ok(Date.parse(until) > started && Date.parse(until) <= started + 24 * HOUR_MS, until);
  assert.deepEqual(await blocks(ctx), { 'claude-work': until });
  assert.equal(JSON.parse(await readFile(join(repo, 'seen-claude.json'), 'utf8')).args.join(' '), '--model model-b --effort high -p');
  return until;
}

async function everyRouteSkipsIt(ctx, until) {
  const back = `blocked: claude-work (hit its limit, back ${clockIn('UTC', until)})`;
  const route = await dandelion(['route', '--max-age', '600'], ctx);
  assert.deepEqual(route, { stdout: 'model-i high codex\n', stderr: '', status: 0 }, describe('route after the hit', route));
  const why = await dandelion(['route', '--why', '--max-age', '600'], ctx);
  assert.ok(why.stdout.split('\n')[2].startsWith(`${back}; unavailable: `), describe('route --why', why));
  const high = await dandelion(['route', '--high', '--why', '--max-age', '600'], ctx);
  assert.equal(high.stdout, `model-i xhigh codex\nrank 2 codex on codex: gating 50% used\nskipped: rank 1 fable no open account; ${back}\n`, describe('route --high --why', high));
  const json = JSON.parse((await dandelion(['--json', '--max-age', '600'], ctx)).stdout);
  assert.deepEqual([json.route, json.routeHigh], ['model-i high codex', 'model-i xhigh codex']);
  const line = await dandelion(['--line', '--max-age', '600'], ctx);
  assert.ok(line.stdout.endsWith('→ model-i high codex\n'), describe('--line', line));
  const seats = JSON.parse((await dandelion(['seats', '2', '--include', 'claude-work', '--json', '--max-age', '600'], ctx)).stdout);
  assert.deepEqual(seats.accounts.find(({ id }) => id === 'claude-work').skip, { reason: 'blocked', text: `hit its limit, back ${new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short' }).format(new Date(until))} ${clockIn('UTC', until)}`, backAt: until });
  const repo = await tempDir();
  const next = await dandelion(headless(await promptFile('ok'), repo), ctx);
  assert.deepEqual(next, { stdout: 'fake stdout\n', stderr: 'fake stderr\n', status: 7 }, describe('the next run --headless', next));
  assert.equal(JSON.parse(await readFile(join(repo, 'seen-codex.json'), 'utf8')).args.join(' '), '--model model-i -c model_reasoning_effort=high -p');
}

async function blockedSeatIsRefused(ctx, until) {
  const repo = await tempDir();
  const refused = await dandelion(headless(await promptFile('ok'), repo, '--seat', 'model-b high claude-work'), ctx);
  assert.deepEqual(refused, { stdout: '', stderr: `dandelion: claude-work hit its limit; not routed until ${until}\n`, status: 75 }, describe('a blocked --seat', refused));
  assert.equal(await exists(join(repo, 'seen-claude.json')), false, 'a blocked --seat launched claude');
  const usage = await dandelion(['run', '--headless', '--seat', 'model-b high claude-work', '--cwd', repo], ctx);
  assert.deepEqual(usage, { stdout: '', stderr: 'dandelion: run: --prompt-file is required\n', status: 2 }, describe('a usage error on a blocked --seat', usage));
}

async function onlyTheFinalFailedResultCounts(ctx) {
  for (const [mode, status] of [['plain', 1], ['trailing', 1], ['not-error', 1], ['zero', 0]]) {
    const state = await stateDir();
    const repo = await tempDir();
    const result = await dandelion(headless(await promptFile(mode), repo, '--seat', 'model-b high claude-work'), { ...ctx, state });
    assert.equal(result.status, status, describe(`a ${mode} run`, result));
    assert.equal(result.stderr, '', describe(`a ${mode} run`, result));
    assert.equal(await exists(join(state, 'blocked.json')), false, `a ${mode} run wrote blocked.json`);
  }
}

async function expiredBlockIsIgnored(ctx) {
  const state = await stateDir();
  await writeFile(join(state, 'blocked.json'), JSON.stringify({ 'claude-work': new Date(Date.now() - 60000).toISOString(), codex: 'soon' }));
  const why = await dandelion(['route', '--why', '--max-age', '600'], { ...ctx, state });
  assert.equal(why.status, 0, describe('route with an expired block', why));
  assert.equal(why.stdout.split('\n')[0], 'model-b high claude-work', describe('route with an expired block', why));
  assert.ok(!why.stdout.includes('blocked:'), describe('route with an expired block', why));
}

async function leftoverProcessDoesNotHoldItOpen(ctx) {
  const state = await stateDir();
  const repo = await tempDir();
  const started = Date.now();
  const hit = await dandelion(headless(await promptFile('linger'), repo, '--seat', 'model-b high claude-work'), { ...ctx, state });
  const took = Date.now() - started;
  const pid = Number(await readFile(join(repo, 'grandchild.pid'), 'utf8'));
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    assert.fail(`the leftover process ${pid} was already gone, so nothing held the pipe`);
  }
  assert.equal(hit.status, 75, describe('a run whose leftover process holds stdout', hit));
  assert.ok(took >= 4500 && took < 8500, `dandelion took ${took}ms to give up on the open pipe`);
}

async function codexSeatIsHeldForTheTimeItNames(ctx) {
  for (const [mode, tail, heldMs] of [['credits', CREDITS_TAIL, HOUR_MS], ['usage', USAGE_TAIL, 125 * MINUTE_MS]]) {
    const state = await stateDir();
    const repo = await tempDir();
    const started = Date.now();
    const hit = await dandelion(headless(await promptFile(mode), repo, '--seat', 'model-i high codex'), { ...ctx, state });
    const ended = Date.now();
    assert.equal(hit.status, 75, describe(`a codex ${mode} run`, hit));
    assert.equal(hit.stdout, '', describe(`a codex ${mode} run`, hit));
    assert.ok(hit.stderr.startsWith(tail), describe(`a codex ${mode} run passes its stderr through`, hit));
    const until = CODEX_LIMIT_LINE.exec(hit.stderr.slice(tail.length))?.[1];
    assert.ok(until !== undefined, describe(`a codex ${mode} run`, hit));
    assert.ok(Date.parse(until) >= started + heldMs && Date.parse(until) <= ended + heldMs, `${mode}: ${until}`);
    assert.deepEqual(await blocks({ state }), { codex: until });
  }
}

async function routedCodexIsHeldUntilItsFiveHourReset(ctx) {
  const reset = inHours(3);
  const state = await stateDir({ codex: [{ label: '5h', kind: 'rolling', usedPct: 50, resetsAt: reset }, ...weekly(50)] });
  const repo = await tempDir();
  const hit = await dandelion(headless(await promptFile('credits'), repo), { ...ctx, state });
  assert.deepEqual(hit, { stdout: '', stderr: `${CREDITS_TAIL}dandelion: codex hit its limit; not routed until ${reset}\n`, status: 75 }, describe('a routed codex run out of credits', hit));
  assert.deepEqual(await blocks({ state }), { codex: reset });
  assert.equal(JSON.parse(await readFile(join(repo, 'seen-codex.json'), 'utf8')).args.join(' '), '--model model-i -c model_reasoning_effort=high -p');
  const next = await dandelion(['run', '--headless', '--prompt-file', await promptFile('ok'), '--cwd', repo, '--max-age', '600'], { ...ctx, state });
  assert.deepEqual(next, { stdout: '', stderr: 'none\n', status: 1 }, describe('the next call', next));
}

async function agySeatIsHeldUntilTheResetItNames(ctx) {
  for (const [mode, out, err, heldMs] of [['quota', QUOTA_TAIL, '', QUOTA_MS], ['quota-no-reset', '', QUOTA_NO_RESET, HOUR_MS]]) {
    const state = await stateDir();
    const repo = await tempDir();
    const started = Date.now();
    const hit = await dandelion(headless(await promptFile(mode), repo, '--seat', 'model-c high agy'), { ...ctx, state });
    const ended = Date.now();
    assert.equal(hit.status, 75, describe(`an agy ${mode} run`, hit));
    assert.equal(hit.stdout, out, describe(`an agy ${mode} run passes its stdout through`, hit));
    assert.ok(hit.stderr.startsWith(err), describe(`an agy ${mode} run passes its stderr through`, hit));
    const until = AGY_LIMIT_LINE.exec(hit.stderr.slice(err.length))?.[1];
    assert.ok(until !== undefined, describe(`an agy ${mode} run`, hit));
    assert.ok(Date.parse(until) >= started + heldMs && Date.parse(until) <= ended + heldMs, `${mode}: ${until}`);
    assert.deepEqual(await blocks({ state }), { agy: until });
    assert.equal(JSON.parse(await readFile(join(repo, 'seen-agy.json'), 'utf8')).args.join(' '), '--model model-c -p');
  }
}

async function assertNoQaProcessLeft() {
  const entries = await readdir('/proc');
  for (const entry of entries.filter((name) => /^\d+$/.test(name) && Number(name) !== process.pid)) {
    const cmdline = await readFile(join('/proc', entry, 'cmdline'), 'utf8').catch(() => '');
    assert.ok(!cmdline.includes(PREFIX), `process ${entry} still running: ${cmdline.replaceAll('\0', ' ')}`);
  }
}

export default async function () {
  try {
    const ctx = { bin: await fakeBin(), routes: await routesFile(), state: await stateDir() };
    const until = await limitHitBlocksAndExits75(ctx);
    await everyRouteSkipsIt(ctx, until);
    await blockedSeatIsRefused(ctx, until);
    await onlyTheFinalFailedResultCounts(ctx);
    await expiredBlockIsIgnored(ctx);
    await leftoverProcessDoesNotHoldItOpen(ctx);
    await codexSeatIsHeldForTheTimeItNames(ctx);
    await routedCodexIsHeldUntilItsFiveHourReset(ctx);
    await agySeatIsHeldUntilTheResetItNames(ctx);
  } finally {
    await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  }
  await assertNoQaProcessLeft();
}
