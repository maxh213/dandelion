# QA Procedure: 023 - block an account that hit its limit

After 023, a `run --headless` on `claude`, `claude-work` or `claude-animus` that dies with Claude Code's "You've hit your … limit" result blocks that account until the reset the message names, exits 75, and every route skips the account until then. A `codex` run that dies with codex's "Your workspace is out of credits" or "You've hit your usage limit" near the end of its output is blocked the same way, until the time codex names, else the 5h reset it was routed on, else for an hour. Earlier procedures are unchanged: with no `blocked.json`, `route`, `route --high`, `run`, `run --headless`, `seats`, `--json`, `--line`, `--waybar` and the dashboard print what they printed before, and `run --headless` still passes the CLI's output through and exits with its code. Every step answers from a fixture `snapshot.json` through `--max-age 600` and launches a fake CLI, so no real probe or agent runs. `qa/023-limit-block.e2e.mjs` automates these steps.

Set up once in the repo root, in a real terminal (bash, GNU tools). `$SW` is a scratch folder. `$F` is `qa/routes.fixture.json` plus a `-p` stdin template for `claude` and `codex`. `$S/snapshot.json` has `claude-work` with a weekly window at 0% and `codex` with one at 50%, both resetting in 72 hours, and every other account unavailable, so `route` picks `claude-work`. `$BIN` holds only `node`, `sh` and a fake CLI linked as `claude` and `codex`: it reads a mode from its stdin (the prompt file), writes its name and argv to `seen-<name>.json` in its working directory, and then for `limit` prints `agent chatter` and Claude Code's result object for the 2026-11-17 spend-limit hit on stdout, `claude stderr` on stderr, and exits 1; for `plain` prints only the sentence and exits 1; for `trailing` prints the result object then `bye` and exits 1; for `not-error` prints the result with `is_error` false and exits 1; for `zero` prints the result object and exits 0; for `linger` starts a process that keeps its stdout open for 9 seconds, prints the result object and exits 1; for `credits` prints codex's stderr from the 2026-11-25 16:49 run (`ERROR: Your workspace is out of credits. …` twice, `tokens used`, `175,593`) and exits 1; for `usage` prints `ERROR: You’ve hit your usage limit. … or try again in 2 hours 5 minutes.`, `tokens used` and `9,912` on stderr and exits 1; and otherwise prints `fake stdout` and `fake stderr` and exits 7. `p <mode>` writes a prompt file holding that mode. `sw` runs dandelion with that state and routes file and prints `exit=…` after it.

```bash
export SW="$(mktemp -d)"; S="$SW/state"; BIN="$SW/bin"
mkdir -p "$S" "$BIN" "$SW/home" "$SW/repo"
ln -s "$(command -v node)" "$BIN/node"; ln -s /bin/sh "$BIN/sh"
cat > "$BIN/fake-cli" <<'EOF'
#!/usr/bin/env node
const fs = require('node:fs'), path = require('node:path'), { spawn } = require('node:child_process');
const mode = fs.readFileSync(0, 'utf8').trim(), me = path.basename(process.argv[1]);
fs.writeFileSync(path.join(process.cwd(), 'seen-' + me + '.json'), JSON.stringify({ me, args: process.argv.slice(2), mode }));
const SPEND = "You've hit your individual spend limit · run /usage-credits to ask your admin for a higher limit · your weekly limit resets 5pm (Europe/London)";
const result = (text, isError) => JSON.stringify({ type: 'result', subtype: 'success', is_error: isError, terminal_reason: 'api_error', api_error_status: 429, result: text });
if (mode === 'linger') spawn(process.execPath, ['-e', 'setTimeout(() => undefined, 9000)'], { stdio: ['ignore', 'inherit', 'inherit'] }).unref();
const CREDITS = 'ERROR: Your workspace is out of credits. Ask your workspace owner to refill in order to continue.\n';
const outputs = { limit: ['agent chatter\n' + result(SPEND, true) + '\n', 'claude stderr\n', 1], linger: [result(SPEND, true) + '\n', '', 1], plain: [SPEND + '\n', '', 1], trailing: [result(SPEND, true) + '\nbye\n', '', 1], 'not-error': [result(SPEND, false) + '\n', '', 1], zero: [result(SPEND, true) + '\n', '', 0], credits: ['', CREDITS + CREDITS + 'tokens used\n175,593\n', 1], usage: ['', 'ERROR: You’ve hit your usage limit. To get more access now, send a request to your admin or try again in 2 hours 5 minutes.\ntokens used\n9,912\n', 1] };
const [out, err, code] = outputs[mode] || ['fake stdout\n', 'fake stderr\n', 7];
process.stdout.write(out); process.stderr.write(err); process.exitCode = code;
EOF
chmod +x "$BIN/fake-cli"; ln -s fake-cli "$BIN/claude"; ln -s fake-cli "$BIN/codex"
node -e 'const fs=require("fs"),f=JSON.parse(fs.readFileSync("qa/routes.fixture.json"));const t={before:[],after:["-p"],stdin:true};f.headless={claude:t,codex:t};fs.writeFileSync(process.argv[1],JSON.stringify(f))' "$SW/f.json"
F="$SW/f.json"
node -e 'const ids="claude claude-work claude-animus claude-deepseek claude-ollama agy kimi grok codex codex-animus cursor junie hermes kilo".split(" "),now=new Date().toISOString(),at=new Date(Date.now()+72*36e5).toISOString(),w=(u)=>[{label:"weekly",kind:"weekly",usedPct:u,resetsAt:at}],u={"claude-work":w(0),codex:w(50)};require("fs").writeFileSync(process.argv[1],JSON.stringify(ids.map(id=>u[id]?{id,displayName:id,status:"ok",windows:u[id],fetchedAt:now}:{id,displayName:id,status:"unavailable",reason:"qa",windows:[],fetchedAt:now})))' "$S/snapshot.json"
echo '{}' > "$S/eligibility.json"
p() { printf '%s\n' "$1" > "$SW/prompt.md"; echo "$SW/prompt.md"; }
sw() { env -i HOME="$SW/home" TZ=UTC NO_COLOR=1 PATH="$BIN" DANDELION_KIMI_PORT=1 DANDELION_STATE_FILE="$S/eligibility.json" DANDELION_ROUTES_FILE="$F" node src/main.ts "$@"; echo "exit=$?"; }
```

1. Run `sw route --max-age 600`, then `sw run --headless --prompt-file "$(p limit)" --cwd "$SW/repo" --max-age 600`, then `cat "$S/blocked.json"; cat "$SW/repo/seen-claude.json"; echo`.
   - **Expected:** `model-b high claude-work` and `exit=0`. Then the fake's own output unchanged: `agent chatter` and its one-line JSON result on stdout, `claude stderr` on stderr, followed on stderr by `dandelion: claude-work hit its limit; not routed until <ISO>` and `exit=75`, where `<ISO>` is the next 17:00 in Europe/London (`…T17:00:00.000Z` in winter, `…T16:00:00.000Z` in summer), within a day. `blocked.json` is `{ "claude-work": "<ISO>" }`, and `seen-claude.json` shows the fake ran with `--model model-b --effort high -p`.

2. Run `sw route --max-age 600`, `sw route --why --max-age 600`, `sw route --high --why --max-age 600`, `sw --json --max-age 600 | head -1 | node -e 'const j=JSON.parse(require("fs").readFileSync(0));console.log(j.route+" / "+j.routeHigh)'`, `sw --line --max-age 600`, then `sw seats 2 --include claude-work --json --max-age 600 | head -1 | node -e 'const a=JSON.parse(require("fs").readFileSync(0)).accounts;console.log(JSON.stringify(a.find(x=>x.id==="claude-work").skip))'`.
   - **Expected:** `model-i high codex`, `exit=0`. The `--why` third line starts `blocked: claude-work (hit its limit, back 17:00); unavailable: ` (16:00 in summer). The `--high --why` output is `model-i xhigh codex`, `rank 2 codex on codex: gating 50% used`, `skipped: rank 1 fable no open account; blocked: claude-work (hit its limit, back 17:00)`. The JSON routes are `model-i high codex / model-i xhigh codex`. `--line` ends `→ model-i high codex`. The seats skip is `{"reason":"blocked","text":"hit its limit, back <weekday> 17:00","backAt":"<ISO>"}`.

3. Run `rm -f "$SW/repo"/seen-*.json; sw run --headless --prompt-file "$(p ok)" --cwd "$SW/repo" --max-age 600; ls "$SW/repo"`.
   - **Expected:** `fake stdout`, `fake stderr` and `exit=7`, and only `seen-codex.json` in the repo: calling again landed on codex.

4. Run `rm -f "$SW/repo"/seen-*.json; sw run --headless --seat "model-b high claude-work" --prompt-file "$(p ok)" --cwd "$SW/repo"; ls "$SW/repo"`, then `sw run --headless --seat "model-b high claude-work" --cwd "$SW/repo"`.
   - **Expected:** only `dandelion: claude-work hit its limit; not routed until <ISO>` on stderr, `exit=75`, and an empty repo: nothing was launched. Then `dandelion: run: --prompt-file is required` and `exit=2`: usage errors still come first.

5. For each mode of `plain`, `trailing`, `not-error` and `zero`, run `rm -f "$S/blocked.json"; sw run --headless --seat "model-b high claude-work" --prompt-file "$(p <mode>)" --cwd "$SW/repo"; ls "$S"`.
   - **Expected:** the fake's stdout unchanged, nothing else on stderr, `exit=1` (`exit=0` for `zero`), and no `blocked.json`: only the final result object of a failed run counts, so the sentence on its own, a result that is not the last line, a result that is not an error and a run that exited 0 block nothing.

6. Run `node -e 'require("fs").writeFileSync(process.argv[1],JSON.stringify({"claude-work":new Date(Date.now()-60000).toISOString(),codex:"soon"}))' "$S/blocked.json"; sw route --why --max-age 600`.
   - **Expected:** `model-b high claude-work`, no `blocked:` anywhere, `exit=0`: an expired block and an entry that is not a time are ignored.

7. Run `rm -f "$S/blocked.json"; time sw run --headless --seat "model-b high claude-work" --prompt-file "$(p linger)" --cwd "$SW/repo"`.
   - **Expected:** `exit=75` after about 5 seconds, not 9: the process the fake left holding its stdout open does not keep dandelion waiting.

8. For each mode of `credits` and `usage`, run `rm -f "$S/blocked.json"; date -u +%FT%TZ; sw run --headless --seat "model-i high codex" --prompt-file "$(p <mode>)" --cwd "$SW/repo"; cat "$S/blocked.json"; echo`.
   - **Expected:** the fake's four or three stderr lines unchanged, then `dandelion: codex hit its limit; not routed until <ISO>` and `exit=75`, and `blocked.json` is `{ "codex": "<ISO>" }`. `<ISO>` is one hour after the time printed before the run for `credits` (a `--seat` reads no usage, and codex names no time), and 2 hours 5 minutes after it for `usage`, to within the run's few seconds.

9. Run `node -e 'const ids="claude claude-work claude-animus claude-deepseek claude-ollama agy kimi grok codex codex-animus cursor junie hermes kilo".split(" "),now=new Date().toISOString(),at=(h)=>new Date(Date.now()+h*36e5).toISOString();require("fs").writeFileSync(process.argv[1],JSON.stringify(ids.map(id=>id==="codex"?{id,displayName:id,status:"ok",windows:[{label:"5h",kind:"rolling",usedPct:50,resetsAt:at(3)},{label:"weekly",kind:"weekly",usedPct:50,resetsAt:at(72)}],fetchedAt:now}:{id,displayName:id,status:"unavailable",reason:"qa",windows:[],fetchedAt:now})))' "$S/snapshot.json"; rm -f "$S/blocked.json"; grep -o '"5h[^}]*' "$S/snapshot.json"; sw run --headless --prompt-file "$(p credits)" --cwd "$SW/repo" --max-age 600`, then `sw run --headless --prompt-file "$(p ok)" --cwd "$SW/repo" --max-age 600`.
   - **Expected:** dandelion routes to codex (only codex is ok), the fake's four stderr lines, then `dandelion: codex hit its limit; not routed until <ISO>` and `exit=75`, where `<ISO>` is exactly the 5h window's `resetsAt` printed by `grep`: out of credits names no time, so the block lasts until the 5h window the run was routed on resets. The second call prints `none` and `exit=1`.

10. Run `sleep 10; pgrep -fa "$SW"; rm -rf "$SW"`.
   - **Expected:** `pgrep` prints nothing, and nothing is left from this procedure.
