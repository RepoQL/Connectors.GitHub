// Copy a successful main build into a draft without rebuilding or executing the packages.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { output, repository, run, sha256 } from './tools.ts';

export function assets(dir: string) {
  const files = readdirSync(dir).filter(name => name !== 'SHA256SUMS').sort();
  assert(files.length, 'Missing packages');
  const versions = new Set<string>();
  const sums = files.map(name => {
    const match = /^[\w.-]+?\.(\d+\.\d+\.\d+(?:-[\w.-]+)?)\.nupkg$/.exec(name);
    assert(match, 'Unexpected asset ' + name);
    versions.add(match[1]);
    return sha256(readFileSync(join(dir, name))) + '  ' + name;
  });
  assert.equal(versions.size, 1, 'Package versions differ');
  assert.equal(readFileSync(join(dir, 'SHA256SUMS'), 'utf8'), sums.sort().join('\n') + '\n', 'Checksums differ');
  return { version: [...versions][0], paths: [...files, 'SHA256SUMS'].map(name => join(dir, name)) };
}

if (import.meta.main) {
  const repo = repository();
  const sha = process.env.GITHUB_SHA!;
  assert.match(sha, /^[0-9a-f]{40}$/);
  const id = output('gh', 'run', 'list', '--repo', repo, '--workflow', 'verify.yml', '--branch', 'main',
    '--commit', sha, '--status', 'success', '--json', 'databaseId,event',
    // A fork's pull request can also come from a branch named main, so only these two events count.
    '--jq', '[.[] | select(.event == "push" or .event == "workflow_dispatch")][0].databaseId // empty');
  assert.match(id, /^\d+$/, 'A successful verification run is required for ' + sha);
  run('gh', 'run', 'download', id, '--repo', repo, '--name', 'github-connectors-' + sha, '--dir', 'dist');
  const { version, paths } = assets('dist');
  console.log('Verified run ' + id + ' at ' + sha);
  console.log(readFileSync('dist/SHA256SUMS', 'utf8'));
  run('gh', 'release', 'create', 'v' + version, '--repo', repo, '--draft', '--target', sha,
    '--title', 'GitHub connectors ' + version, '--generate-notes', ...(version.includes('-') ? ['--prerelease'] : []), ...paths);
}
