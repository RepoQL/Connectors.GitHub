import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';

export const root = resolve(import.meta.dirname, '..');
export const cli = process.env.RQL || 'rql';
export const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

export function run(command: string, ...args: string[]) {
  execFileSync(command, args, { stdio: 'inherit' });
}

export function output(command: string, ...args: string[]) {
  return execFileSync(command, args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).trim();
}

export function repository(env = process.env.GITHUB_REPOSITORY, origin?: string) {
  if (!env) {
    const url = origin ?? output('git', 'remote', 'get-url', 'origin');
    env = /^(?:https:\/\/github\.com\/|git@github\.com:)(.*)$/.exec(url)?.[1].replace(/\.git$/, '');
  }
  if (!env || !/^[\w-]+\/[\w-][\w.-]*$/.test(env)) throw Error('Expected a GitHub owner/repository');
  return env;
}
