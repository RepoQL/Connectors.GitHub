// CI fetches the exact CLI used to test the package, never a moving installer.
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sha256 } from './tools.ts';
import pin from './repoql.lock.json' with { type: 'json' };

export async function install(lock: typeof pin, dir: string, request = fetch) {
  if (!/^\d+\.\d+\.\d+$/.test(lock.version) || !/^[0-9a-f]{64}$/.test(lock['linux-x64']))
    throw Error('Invalid RepoQL runtime pin');
  const response = await request(`https://downloads.repoql.ai/${lock.version}/linux-x64/rql`,
    { signal: AbortSignal.timeout(180_000) });
  if (!response.ok) throw Error(`RepoQL download failed (${response.status})`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (sha256(bytes) !== lock['linux-x64']) throw Error('RepoQL binary digest mismatch');
  const file = join(dir, 'rql');
  writeFileSync(file, bytes, { flag: 'wx', mode: 0o755 });
  return file;
}

if (import.meta.main) {
  const exe = await install(pin, process.env.RUNNER_TEMP!);
  appendFileSync(process.env.GITHUB_ENV!, `RQL=${exe}\n`);
}
