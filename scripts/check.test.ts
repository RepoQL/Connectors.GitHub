import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { assets } from './draft.ts';
import { replay, stage } from './package.ts';
import { install } from './runtime.ts';
import { sha256 } from './tools.ts';

const read = (p: string, folder = 'pulls') => readFileSync('connectors/' + folder + '/' + p, 'utf8');

for (const [folder, targets] of [['pulls', 4], ['issues', 3]] as const) {
  test(folder + ' polling needs neither an inbound URL nor a signing key', () => {
    const polling = read('manifest.yaml', folder);
    const webhook = read('manifest.webhooks.yaml', folder);
    assert.doesNotMatch(polling, /webhook|mapEvent/i);
    assert.match(webhook, /scheme: hmac-sha256, secret: GITHUB_WEBHOOK_SECRET, header: X-Hub-Signature-256, prefix: sha256=/);
    assert.equal(polling.slice(polling.indexOf('recordsVersion:')),
      webhook.slice(webhook.indexOf('recordsVersion:'), webhook.indexOf('  - name: GITHUB_WEBHOOK_SECRET')));
    assert.equal(polling.match(/^  version: .+$/m)?.[0], webhook.match(/^  version: .+$/m)?.[0]);
  });

  test(folder + ' deliveries exercise every targeted refresh exactly once', () => {
    const suite = read('suite.json', folder);
    const events = read('events.json', folder);
    const data = JSON.parse(replay(suite, events));
    const steps = data.generations.filter((g: { pass: string }) => g.pass === 'events');
    assert.equal(steps.length, targets);
    assert(steps.every((g: { events: unknown[] }) => g.events.length && !('keys' in g)));
    assert.throws(() => replay(suite, '{}'));
    assert.throws(() => replay(suite, JSON.stringify({ ...JSON.parse(events), extra: [] })));
  });
}

test('the two offline examples share an issue while the issue list also contains the PR', () => {
  const inputs = (folder: string) => JSON.parse(read('suite.example.json', folder)).generations[0].interactions;
  const issues = inputs('issues').find((i: { url: string }) => i.url.includes('/issues?state=open')).json;
  const pull = inputs('pulls').find((i: { url: string }) => i.url.endsWith('/pulls/7')).json;
  assert.equal(issues.find((i: { number: number }) => i.number === 7).html_url, pull.html_url);
  assert(issues.find((i: { number: number }) => i.number === 7).pull_request);
  const issue = issues.find((i: { number: number }) => i.number === 5);
  assert.equal(issue.html_url, pull.html_url.replace('/pull/7', '/issues/5'));
  assert.match(pull.body, /(?:fixes|closes|resolves) #5/i);
});

test('both packages expose the same queries on either graph catalog', t => {
  const temp = mkdtempSync(join(tmpdir(), 'repoql-graph-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const source = 'connectors/pulls';
  const files = readdirSync(join(source, 'sql'));
  const replacements = readdirSync(join(source, 'graph', 'v1')).sort();
  assert.deepEqual(replacements, ['callers.sql', 'concepts.sql', 'indexed.sql', 'symbols.sql']);
  for (const variant of ['manifest.yaml', 'manifest.webhooks.yaml']) {
    for (const graphV1 of [false, true]) {
      const dir = join(temp, variant + '-' + graphV1);
      stage(source, dir, variant, graphV1);
      assert.equal(readFileSync(join(dir, 'manifest.yaml'), 'utf8'), read(variant));
      assert.deepEqual(readdirSync(join(dir, 'sql')).sort(), [...files].sort());
      for (const file of files) {
        const folder = graphV1 && replacements.includes(file) ? 'graph/v1/' : 'sql/';
        assert.equal(readFileSync(join(dir, 'sql', file), 'utf8'), read(folder + file));
      }
    }
  }
});

test('only the pinned runtime can be written', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'repoql-runtime-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const pin = { version: '2.0.0', 'linux-x64': sha256(Buffer.from('expected')) };
  await assert.rejects(install(pin, dir, async () => new Response('different')), /digest/);
  await assert.rejects(install(pin, dir, async () => new Response(null, {status: 404})), /404/);
  assert.deepEqual(readdirSync(dir), []);
  const path = await install(pin, dir, async () => new Response('expected'));
  assert.equal(readFileSync(path, 'utf8'), 'expected');
});

test('draft assets must match the entire checksum file and share one version', t => {
  const dir = mkdtempSync(join(tmpdir(), 'repoql-draft-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const version = '1.0.0-preview.1';
  const name = 'RepoQL.Connectors.GitHub.Pulls.' + version + '.nupkg';
  const file = join(dir, name);
  const sums = join(dir, 'SHA256SUMS');
  assert.throws(() => assets(dir), /Missing packages/);
  writeFileSync(file, 'package');
  writeFileSync(sums, sha256(readFileSync(file)) + '  ' + name + '\n');
  assert.deepEqual(assets(dir), { version, paths: [file, sums] });
  writeFileSync(file, 'changed');
  assert.throws(() => assets(dir), /Checksums differ/);
  writeFileSync(join(dir, 'Issues.2.0.0.nupkg'), 'other');
  assert.throws(() => assets(dir), /versions differ/);
});
