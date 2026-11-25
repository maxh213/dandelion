import { ACCOUNT_IDS } from '../render/index.ts';
import { tokenize, valuesOf, type Tokens } from './args.ts';

type HitArgs = { account: string; output?: string };

type Parsed = { args: HitArgs; problem?: undefined } | { args?: undefined; problem: string };

const GRAMMAR = { switches: [], valued: ['--output'] };

function accountProblem({ positionals }: Tokens): string | undefined {
  if (positionals.length === 0) return 'missing <account>';
  if (positionals.length > 1) return `unexpected argument ${positionals[1]}`;
  return ACCOUNT_IDS.includes(positionals[0]) ? undefined : `unknown account ${positionals[0]}`;
}

export function parseHitArgs(args: string[]): Parsed {
  const tokens = tokenize(args, GRAMMAR);
  const problem = tokens.problems[0] ?? accountProblem(tokens);
  return problem === undefined ? { args: { account: tokens.positionals[0], output: valuesOf(tokens, '--output').at(-1) } } : { problem };
}
