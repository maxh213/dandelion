Feature: 023 - block an account that hit its limit, and route around it

  Assumptions (the task is silent here):
  - Only `claude`, `claude-work` and `claude-animus` are recognised. `claude-deepseek` and `claude-ollama` run the claude CLI
    against other vendors, so their errors are not Anthropic limits and they are never blocked by this slice.
  - The final result is the last non-empty line of the child's stdout; when that is not a limit hit, the last non-empty line of
    its stderr. It must parse as a JSON object with `type` "result", `is_error` true and a `result` string whose first clause (the
    text before the first ` · `) is "You've hit your", any words, then "limit" or "limits". A typographic apostrophe counts too.
  - The reset is the first "resets <h>[:<mm>]am|pm [(<zone>)]" in the result, h from 1 to 12. The block ends at the next instant
    strictly after the run ended whose wall clock in that zone reads that time. No zone means the local zone (TZ). No time, or a
    zone Intl does not know, means one hour after the run ended.
  - dandelion keeps at most the last MiB of each stream; a final line longer than that is not read, and is not a limit hit.
  - Once the child has exited, dandelion waits up to 5s for its stdout and stderr to close, then stops reading them, so a process
    the agent left holding them open cannot keep dandelion running.
  - `blocked.json` sits in the directory of the eligibility state file. Entries whose value is not a date, and accounts dandelion
    does not route, are ignored. Each write drops the entries already expired.
  - Blocks are read when a command starts. The live dashboard re-reads them whenever it re-reads the eligibility state file.
  - The `back` time of `route --why` is the local clock time `HH:MM`, since a block ends within a day; seats keeps its own
    `t` reset format through `backAt`.

  Background:
    Given a fixture routes file through DANDELION_ROUTES_FILE with the lines of qa/routes.fixture.json and a claude headless template
    And usages from a fresh snapshot.json read with `--max-age 600`, with HOME, TZ=UTC and the state file in a scratch folder
    And a fake `claude` on PATH that prints a given final line on stdout and exits with a given code

  Scenario: A spend-limit hit blocks the account until the named reset and exits 75
    Given claude-work's weekly window has 2% left and resets at 17:00 today, so `route` picks "model-a max claude-work"
    And the fake claude prints the result object of the 2026-11-17 run, ending "your weekly limit resets 5pm (Europe/London)", and exits 1
    When the user runs `dandelion run --headless --prompt-file p --cwd d` at 14:05 UTC on 2026-11-17
    Then stdout is exactly the fake claude's stdout
    And stderr ends with "dandelion: claude-work hit its limit; not routed until 2026-11-17T17:00:00.000Z"
    And the exit code is 75
    And blocked.json beside the state file maps "claude-work" to "2026-11-17T17:00:00.000Z"

  Scenario: Calling again lands on another account, or none
    Given claude-work is blocked until 17:00 and codex has room
    When the user runs `dandelion run --headless --prompt-file p --cwd d` again
    Then codex is launched
    And with nothing else routable `route` prints "none" and exits 1

  Scenario Outline: When the block ends
    Given the run ends at <ended> UTC
    And the result names "<reset>"
    Then the block ends at <until>

    Examples:
      | ended               | reset                                        | until                    |
      | 2026-11-17T14:05:00 | your weekly limit resets 5pm (Europe/London) | 2026-11-17T17:00:00.000Z |
      | 2026-11-17T19:00:00 | your 5-hour limit resets 6:20pm (Europe/London) | 2026-11-18T18:20:00.000Z |
      | 2026-07-01T10:00:00 | resets 5pm (Europe/London)                   | 2026-07-01T16:00:00.000Z |
      | 2026-11-17T23:00:00 | resets 5pm (America/New_York)                | 2026-11-18T22:00:00.000Z |
      | 2026-11-17T17:00:00 | resets 5pm (Europe/London)                   | 2026-11-18T17:00:00.000Z |
      | 2026-11-17T14:05:00 | resets 5pm                                   | 2026-11-17T17:00:00.000Z |
      | 2026-11-17T14:05:00 | resets soon                                  | 2026-11-17T15:05:00.000Z |
      | 2026-11-17T14:05:00 | resets 5pm (Mars/Olympus)                    | 2026-11-17T15:05:00.000Z |

  Scenario Outline: Only the final result object of a failed claude-family run counts
    Given the fake <cli> run on <account> prints <final> and exits <code>
    When the user runs `dandelion run --headless --seat "model-a high <account>" --prompt-file p --cwd d`
    Then the exit code is <exit> and blocked.json is <blocked>

    Examples:
      | account         | final                                                                  | code | exit | blocked   |
      | claude-work     | the limit result object                                                | 1    | 75   | written   |
      | claude          | the limit result object                                                | 1    | 75   | written   |
      | claude-animus   | the limit result object on stderr, stdout empty                        | 1    | 75   | written   |
      | claude-work     | the limit result object                                                | 0    | 0    | untouched |
      | claude-work     | the limit sentence as plain text                                       | 1    | 1    | untouched |
      | claude-work     | the limit result object, then one more line of plain text              | 1    | 1    | untouched |
      | claude-work     | a result object with `is_error` false and the limit sentence           | 1    | 1    | untouched |
      | claude-work     | an error result "API Error: 500"                                       | 1    | 1    | untouched |
      | claude-work     | an error result "Done. You've hit your limit of patience" mid-sentence | 1    | 1    | untouched |
      | claude-deepseek | the limit result object                                                | 1    | 1    | untouched |

  Scenario: Every route skips a blocked account, before evaporation
    Given blocked.json blocks claude-work until 17:00 today, and claude-work would win evaporation
    Then `route` prints codex's line, and `route --why` prints "blocked: claude-work (hit its limit, back 17:00)" first on its second line
    And `route --high` skips claude-work at every rank, and `route --high --why` lists "blocked: claude-work (hit its limit, back 17:00)"
    And `run` launches codex, `--json` has codex in `route`, and `--line` and `--waybar` show codex's line
    And `seats 2 --include claude-work --json` gives claude-work `skip.reason` "blocked", text "hit its limit" and `backAt` the block's time
    And the live dashboard's route boxes show codex's line

  Scenario: An expired block is ignored
    Given blocked.json blocks claude-work until a time already past
    Then `route` picks claude-work again, and `--why` lists no "blocked:"

  Scenario: Routing off wins over blocked in --why
    Given claude-work is blocked and its routing is off in the state file
    Then `route --why` lists it under "ineligible:" and not under "blocked:"

  Scenario: A blocked --seat is refused without launching
    Given claude-work is blocked until 17:00
    When the user runs `dandelion run --headless --seat "model-a high claude-work" --prompt-file p --cwd d`
    Then nothing is launched, stderr is "dandelion: claude-work hit its limit; not routed until 2026-11-17T17:00:00.000Z" and the exit code is 75
    And with a missing prompt file the same call exits 2 with the usual "dandelion: run: " line

  Scenario: Concurrent writers merge
    Given blocked.json already blocks claude until 18:20 and holds an expired block for claude-animus
    When a run on claude-work hits its limit resetting at 17:00
    Then blocked.json holds claude until 18:20 and claude-work until 17:00, and no claude-animus entry
    And when claude-work hits it again naming an earlier time, the later time is kept

  Scenario: The child's output and exit are otherwise unchanged
    Then `run --headless` passes the child's stdout and stderr through byte for byte, exits with its code, 124 on --timeout,
      127 when the CLI is missing, and forwards SIGTERM, SIGHUP and SIGINT as before
    And a process the child left holding its stdout open delays dandelion's exit by at most 5s after the child exits
