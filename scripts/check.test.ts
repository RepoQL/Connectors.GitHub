import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { replay, stage } from './package.ts';
import { install } from './runtime.ts';
import { sha256 } from './tools.ts';

const read = (p: string) => readFileSync('connectors/pulls/' + p, 'utf8');

test('polling needs neither an inbound URL nor a signing key', () => {
  const polling = read('manifest.yaml');
  const webhook = read('manifest.webhooks.yaml');
  assert.doesNotMatch(polling, /webhook|mapEvent/i);
  assert.match(webhook, /scheme: hmac-sha256, secret: GITHUB_WEBHOOK_SECRET, header: X-Hub-Signature-256, prefix: sha256=/);
  assert.equal(polling.slice(polling.indexOf('recordsVersion:')),
    webhook.slice(webhook.indexOf('recordsVersion:'), webhook.indexOf('  - name: GITHUB_WEBHOOK_SECRET')));
  assert.equal(polling.match(/^  version: .+$/m)?.[0], webhook.match(/^  version: .+$/m)?.[0]);
});

test('deliveries exercise every targeted refresh exactly once', () => {
  const suite = read('suite.json');
  const events = read('events.json');
  const data = JSON.parse(replay(suite, events));
  const steps = data.generations.filter((g: { pass: string }) => g.pass === 'events');
  assert.equal(steps.length, 4);
  assert(steps.every((g: { events: unknown[] }) => g.events.length && !('keys' in g)));
  assert.throws(() => replay(suite, '{}'));
  assert.throws(() => replay(suite, JSON.stringify({ ...JSON.parse(events), extra: [] })));
});

test('both packages expose the same queries on either graph catalog', t => {
  const temp = mkdtempSync(join(tmpdir(), 'repoql-graph-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const source = 'connectors/pulls';
  const files = readdirSync(join(source, 'sql'));
  const replacements = readdirSync(join(source, 'graph', 'v2')).sort();
  assert.deepEqual(replacements, ['callers.sql', 'concepts.sql', 'indexed.sql', 'symbols.sql']);
  for (const variant of ['manifest.yaml', 'manifest.webhooks.yaml']) {
    for (const graphV2 of [false, true]) {
      const dir = join(temp, variant + '-' + graphV2);
      stage(source, dir, variant, graphV2);
      assert.equal(readFileSync(join(dir, 'manifest.yaml'), 'utf8'), read(variant));
      assert.deepEqual(readdirSync(join(dir, 'sql')).sort(), [...files].sort());
      for (const file of files) {
        const folder = graphV2 && replacements.includes(file) ? 'graph/v2/' : 'sql/';
        assert.equal(readFileSync(join(dir, 'sql', file), 'utf8'), read(folder + file));
      }
    }
  }
});

test('only the pinned runtime can be written', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'repoql-runtime-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const pin = { version: '1.7.27', 'linux-x64': sha256(Buffer.from('expected')) };
  await assert.rejects(install(pin, dir, async () => new Response('different')), /digest/);
  await assert.rejects(install(pin, dir, async () => new Response(null, {status: 404})), /404/);
  assert.deepEqual(readdirSync(dir), []);
  const path = await install(pin, dir, async () => new Response('expected'));
  assert.equal(readFileSync(path, 'utf8'), 'expected');
});
