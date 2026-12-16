// Rebuild one static NuGet feed from immutable GitHub releases. Never execute a release asset.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { cli, output, repository, root, run, sha256 } from './tools.ts';

type Asset = { name: string; digest: string };
type Release = { tag_name: string; draft: boolean; immutable: boolean; assets: Asset[] };

export function packages(releases: Release[]) {
  const files = new Set<string>();
  const result = [];
  for (const release of releases) {
    if (release.draft) continue;
    const assets = release.assets.filter(a => a.name.endsWith('.nupkg'));
    if (!assets.length) continue;
    const tag = release.tag_name;
    assert(release.immutable, 'Refusing mutable release ' + tag);
    assert(release.assets.some(a => a.name === 'SHA256SUMS'), 'Missing checksums on ' + tag);
    for (const {name, digest} of assets) {
      assert(/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name), 'Invalid asset name');
      assert(/^sha256:[a-f0-9]{64}$/.test(digest), 'Missing asset digest');
      assert(!files.has(name.toLowerCase()), 'Repeated package ' + name);
      files.add(name.toLowerCase());
      result.push({ tag, name, digest: digest.slice(7) });
    }
  }
  return result;
}

export function check(name: string, digest: string, bytes: Uint8Array, sums: string) {
  const entries = sums.split(/\r?\n/).filter(line => line.endsWith('  ' + name));
  assert.deepEqual(entries, [digest + '  ' + name], 'Checksum file disagrees with GitHub for ' + name);
  assert.equal(sha256(bytes), digest, 'Asset digest mismatch for ' + name);
}

async function download(url: string) {
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw Error('Asset request failed with HTTP ' + response.status);
  return Buffer.from(await response.arrayBuffer());
}

export function verifyFeed(feed: string, base: string, expected: string[]) {
  const index = JSON.parse(readFileSync(join(feed, 'index.json'), 'utf8'));
  assert(index.resources.some((r: Record<string,string>) =>
    r['@type'] === 'PackageBaseAddress/3.0.0' && r['@id'] === base + '/flatcontainer/'));
  const found = readdirSync(join(feed, 'flatcontainer'), { recursive: true, encoding: 'utf8' })
    .filter(p => p.endsWith('.nupkg')).map(p => sha256(readFileSync(join(feed, 'flatcontainer', p))));
  assert.deepEqual(found.sort(), [...expected].sort(), 'Feed contents differ from packages');
}

if (import.meta.main) {
  process.chdir(root);
  const repo = repository();
  const [owner, project] = repo.split('/');
  const base = `https://${owner.toLowerCase()}.github.io/${project}`;
  const pages = output('gh', 'api', '--paginate', '--slurp', `repos/${repo}/releases?per_page=100`);
  const files = packages(JSON.parse(pages).flat());
  assert(files.length, 'No packages to publish. The existing feed has been left alone.');
  mkdirSync('dist', { recursive: true });
  const feed = resolve('dist/feed');
  mkdirSync(feed);
  const work = mkdtempSync(resolve('dist/download-'));
  try {
    for (const {tag, name, digest} of files) {
      const url = `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}/`;
      const bytes = await download(url + name);
      check(name, digest, bytes, (await download(url + 'SHA256SUMS')).toString());
      const file = join(work, name);
      writeFileSync(file, bytes, { flag: 'wx' });
      run(cli, 'connector', 'publish', file, '--feed', feed, '--url', base);
    }
    verifyFeed(feed, base, files.map(f => f.digest));
  } finally { rmSync(work, { recursive: true, force: true }); }
}
