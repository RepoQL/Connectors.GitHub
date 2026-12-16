import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { verifyFeed } from './feed.ts';
import { cli, output, repository, root, run, sha256 } from './tools.ts';

// Replay the same state transitions through the event mapper in the webhook package.
export function replay(suite: string, deliveries: string) {
  const data = JSON.parse(suite);
  const events = new Map(Object.entries(JSON.parse(deliveries)));
  assert(events.size > 0, 'Missing webhook fixtures');
  for (const step of data.generations) {
    if (step.pass !== 'keys') continue;
    const key = step.keys[0];
    assert(step.keys.length === 1 && events.has(key), 'Missing delivery for ' + key);
    step.pass = 'events';
    step.events = events.get(key);
    delete step.keys;
    events.delete(key);
  }
  assert.equal(events.size, 0, 'Unused delivery');
  return JSON.stringify(data);
}

export function inspect(file: string, dir: string, repo: string, commit: string) {
  const entries = output('unzip', '-Z1', file).split('\n');
  const spec = entries.find(name => /^[\w.-]+\.nuspec$/.test(name));
  assert(spec, 'Missing .nuspec');
  const xml = output('unzip', '-p', file, spec);
  const id = xml.match(/<id>([\w.-]+)<\/id>/)?.[1];
  const version = xml.match(/<version>([\w.-]+)<\/version>/)?.[1];
  assert(id && version && basename(file) === `${id}.${version}.nupkg`, 'Package identity mismatch');
  const source = xml.match(/<repository\b[^>]+>/)?.[0];
  assert.equal(source?.match(/\burl="([^"]+)"/)?.[1], 'https://github.com/' + repo);
  assert.equal(source?.match(/\bcommit="([^"]+)"/)?.[1], commit);
  const files = ['manifest.yaml', 'README.md', ...readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter(p => /^sql\/.+\.sql$|^help\/.+\.md$/.test(p))];
  const expected = ['[Content_Types].xml', '_rels/.rels', spec, 'connector/connector.wasm', ...files.map(p => 'connector/' + p)];
  assert.deepEqual(entries.sort(), expected.sort(), 'Unexpected, missing or duplicate package entries');
  run('unzip', '-tq', file);
  for (const path of files) {
    const bytes = execFileSync('unzip', ['-p', file, 'connector/' + path]);
    assert(bytes.equals(readFileSync(join(dir, path))), 'Package differs from ' + path);
  }
}

// The engine catalog is fixed when the host registers SQL. Keep all other source identical.
export function stage(source: string, dir: string, variant: string, graphV1: boolean) {
  mkdirSync(dir);
  for (const name of ['connector.ts', 'README.md', 'sql', 'help'])
    cpSync(join(source, name), join(dir, name), { recursive: true });
  copyFileSync(join(source, variant), join(dir, 'manifest.yaml'));
  const overlay = join(source, 'graph', 'v1');
  if (!graphV1 || !existsSync(overlay)) return;
  for (const name of readdirSync(overlay)) {
    const target = join(dir, 'sql', name);
    assert(name.endsWith('.sql') && existsSync(target), 'Expected a replacement for a SQL definition: ' + name);
    copyFileSync(join(overlay, name), target);
  }
}

function build(folder: string, variant: string, repo: string, commit: string, graphV1: boolean) {
  const source = resolve('connectors', folder);
  const work = mkdtempSync(resolve('dist/build-'));
  try {
    const dir = join(work, 'source');
    stage(source, dir, variant, graphV1);
    const suites = readdirSync(source).filter(p => /^suite(?:\.[\w-]+)?\.json$/.test(p)).sort();
    assert(suites.includes('suite.json') && suites.includes('suite.example.json'));
    for (const name of suites) {
      const json = readFileSync(join(source, name), 'utf8');
      const useEvents = name === 'suite.json' && variant === 'manifest.webhooks.yaml';
      writeFileSync(join(work, name), useEvents ? replay(json, readFileSync(join(source, 'events.json'), 'utf8')) : json);
    }
    const module = join(dir, 'connector.ts');
    run(cli, 'connector', 'test', module, '--fixtures', join(work, 'suite.example.json'));
    run(cli, 'connector', 'pack', module, '--out', work, '--repository', 'https://github.com/' + repo, '--commit', commit);
    const packages = readdirSync(work).filter(name => name.endsWith('.nupkg'));
    assert.equal(packages.length, 1);
    const file = join(work, packages[0]);
    inspect(file, dir, repo, commit);
    const digest = sha256(readFileSync(file));
    for (const name of suites) run(cli, 'connector', 'test', file, '--fixtures', join(work, name));
    assert.equal(sha256(readFileSync(file)), digest);
    const dest = resolve('dist', basename(file));
    writeFileSync(dest, readFileSync(file), { flag: 'wx' });
    return digest + '  ' + basename(file);
  } finally { rmSync(work, { recursive: true, force: true }); }
}

if (import.meta.main) {
  process.chdir(root);
  const args = process.argv.slice(2);
  assert(args.length === 0 || (args.length === 1 && args[0] === '--graph-v1'), 'Usage: node scripts/package.ts [--graph-v1]');
  const repo = repository();
  const commit = output('git', 'rev-parse', 'HEAD');
  assert(!output('git', 'status', '--porcelain', '--untracked-files=all', '--', 'connectors'), 'Commit connector changes before packaging');
  mkdirSync('dist', { recursive: true });
  assert(!readdirSync('dist').some(p => p.endsWith('.nupkg')), 'Move previous packages out of dist first');
  const sums: string[] = [];
  for (const entry of readdirSync('connectors', { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const manifests = readdirSync(join('connectors', entry.name)).filter(p => /^manifest(?:\.[\w-]+)?\.yaml$/.test(p));
    assert(manifests.includes('manifest.yaml'));
    for (const manifest of manifests.sort()) sums.push(build(entry.name, manifest, repo, commit, args.includes('--graph-v1')));
  }
  assert(sums.length > 0);
  // Exercise the same NuGet writer as the manual deployment, entirely on disk.
  const probe = mkdtempSync(resolve('dist/preview-'));
  try {
    const base = 'https://example.org/preview';
    for (const line of sums) {
      const name = line.split('  ')[1];
      run(cli, 'connector', 'publish', resolve('dist', name), '--feed', probe, '--url', base);
    }
    verifyFeed(probe, base, sums.map(line => line.slice(0, 64)));
  } finally { rmSync(probe, { recursive: true, force: true }); }
  writeFileSync('dist/SHA256SUMS', sums.sort().join('\n') + '\n');
}
