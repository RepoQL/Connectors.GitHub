import test from 'node:test';
import assert from 'node:assert/strict';
import { packages, check } from './feed.ts';
import { sha256 } from './tools.ts';

const bytes = Buffer.from('connector');
const hash = sha256(bytes);
const name = 'Demo.1.0.0.nupkg';
const release = { tag_name: 'v1.0.0', draft: false, immutable: true, assets: [
  { name, digest: 'sha256:' + hash },
  { name: 'Demo.Webhooks.1.0.0.nupkg', digest: 'sha256:' + hash },
  { name: 'SHA256SUMS', digest: '' }
] };

test('both variants participate, drafts do not', () => {
  assert.equal(packages([release, { ...release, draft: true }]).length, 2);
  assert.throws(() => packages([{ ...release, immutable: false }]), /mutable/);
  assert.throws(() => packages([release, release]), /Repeated/);
  assert.throws(() => packages([{ ...release, assets: release.assets.slice(0, 1) }]), /checksums/);
});

test('a package must match both GitHub and its single checksum entry', () => {
  const line = hash + '  ' + name + '\n';
  check(name, hash, bytes, line);
  assert.throws(() => check(name, hash, Buffer.from('other'), line));
  assert.throws(() => check(name, hash, bytes, line + line));
  assert.throws(() => check(name, hash, bytes, ''));
});
