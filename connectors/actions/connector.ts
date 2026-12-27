// One object per workflow run. Jobs and their steps stay with the attempt that ran them.
// rql connector test connector.ts --fixtures suite.example.json
import { Connector, InvalidImport, RateLimited, rqlObject, markdown,
  type Changes, type CloudEvent, type EventOutcome, type FetchResult, type ImportTarget, type ImportUri } from 'repoql:connector';

const BACKFILL = 30 * 86400;
const OVERLAP = 120;       // Clock skew and delayed visibility in the run listing.
const FOLLOW_LIMIT = 8;    // Older unfinished runs revisited per poll, least recently checked first.
const FAILURE_COOLDOWN = 300; // Coalesce failed matrix jobs per run. Never delays workflow completion.
const PAGE = 100;
const SEARCH_LIMIT = 1000; // GitHub caps each filtered run search.
const MAX_JOBS = 1000;     // Across attempts. Do not publish a partial matrix as complete.
const OWNER = /^[a-zA-Z0-9][a-zA-Z0-9-]*$/;
const REPO = /^(?!\.{1,2}$)[\w.-]+$/;
const pathOf = (key: string) => 'runs/' + key + '.rqlobject';
const timestamp = (seconds: number) => new Date(seconds * 1000).toISOString().slice(0, 19) + 'Z';
const id = (value: any): value is number => Number.isSafeInteger(value) && value > 0;
const failed = (result: string | null) => result === 'failure' || result === 'timed_out';

interface Run {
  repository: string; run_id: number; workflow_id: number; workflow: string; workflow_path: string;
  run_number: number; attempt: number; event: string; branch: string | null; head_sha: string; pulls: number[];
  status: string; conclusion: string | null; created: string; updated: string; started: string | null; url: string;
  pending: boolean; job_ids: string[];
}
type Step = {
  number: number; name: string; status: string; conclusion: string | null; started: string | null; completed: string | null;
};
type Job = {
  job_id: number; attempt: number; name: string; url: string; status: string; conclusion: string | null;
  runner: string | null; runner_group: string | null; labels: string[];
  created: string | null; started: string | null; completed: string | null; steps: Step[];
};
interface Window { from: number; to: number; page: number; total?: number }
interface Coverage { since: string; until: string }
interface Progress extends Coverage {
  windows: Window[]; pending: string[]; follow: string[]; target: number;
  jobsPage: number; jobsTotal?: number;
}
class Wait extends Error {
  constructor(readonly seconds: number) { super('GitHub asked to retry later.'); }
}
function invalid(detail: string): never { throw new Error('Invalid GitHub Actions response. ' + detail); }
function instant(value: unknown): string {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) invalid('Expected a timestamp.');
  return new Date(value).toISOString().slice(0, 19) + 'Z';
}
function optionalTime(value: unknown) { return value == null ? null : instant(value); }
function line(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) invalid('Expected a nonempty name or status.');
  return value.replace(/\s+/g, ' ').trim();
}
function result(row: any) {
  const status = line(row.status);
  const conclusion = row.conclusion == null ? null : line(row.conclusion);
  if (status === 'completed' && !conclusion) invalid('Missing conclusion on a completed record.');
  return { status, conclusion };
}
function runOf(row: any, repository: string): Run {
  if (!id(row?.id) || !id(row.workflow_id) || !id(row.run_number) || !id(row.run_attempt) ||
      row.html_url !== 'https://github.com/' + repository + '/actions/runs/' + row.id ||
      !/^[a-f0-9]{40}$/.test(row.head_sha) || !Array.isArray(row.pull_requests) ||
      row.pull_requests.some((pr: any) => !id(pr?.number))) invalid('Wrong repository or missing run identity. Check the exact repository spelling.');
  return {
    repository, run_id: row.id, workflow_id: row.workflow_id, workflow: line(row.name ?? row.path),
    workflow_path: line(row.path), run_number: row.run_number, attempt: row.run_attempt, event: line(row.event),
    branch: row.head_branch == null ? null : line(row.head_branch), head_sha: row.head_sha,
    pulls: row.pull_requests.map((pr: any) => pr.number), ...result(row),
    created: instant(row.created_at), updated: instant(row.updated_at), started: optionalTime(row.run_started_at),
    url: row.html_url, pending: true, job_ids: [],
  };
}
// A check an action creates with the workflow token is listed as a job of the run, but links to /runs/<id>.
function jobOf(row: any, run: Run): Job {
  const links = [run.url + '/job/' + row?.id, 'https://github.com/' + run.repository + '/runs/' + row?.id];
  if (!id(row?.id) || row.run_id !== run.run_id || row.head_sha !== run.head_sha ||
      !links.includes(row.html_url) || !id(row.run_attempt) || row.run_attempt > run.attempt ||
      !Array.isArray(row.labels) || (row.steps != null && !Array.isArray(row.steps)))
    invalid('Job for the wrong run, commit or attempt, or missing fields on run ' + run.run_id + '.');
  const steps = (row.steps ?? []).map((step: any) => {
    if (!id(step?.number)) invalid('Missing step number on job ' + row.id + '.');
    return { number: step.number, name: line(step.name), ...result(step),
      started: optionalTime(step.started_at), completed: optionalTime(step.completed_at) };
  });
  return {
    job_id: row.id, attempt: row.run_attempt, name: line(row.name), url: row.html_url, ...result(row),
    runner: row.runner_name || null, runner_group: row.runner_group_name || null, labels: row.labels.map(line),
    created: optionalTime(row.created_at), started: optionalTime(row.started_at), completed: optionalTime(row.completed_at), steps,
  };
}
function listing(body: any, field: 'workflow_runs' | 'jobs', page: number, expected?: number): any[] {
  const rows = body?.[field], total = body?.total_count;
  if (!Array.isArray(rows) || !Number.isSafeInteger(total) || total < 0 ||
      (expected !== undefined && total !== expected) || rows.length !== Math.min(PAGE, total - (page - 1) * PAGE))
    invalid('Incomplete or changing ' + field + ' listing on page ' + page + '. Retry the refresh.');
  return rows;
}

export default class GitHubActions extends Connector {
  static parse(uri: ImportUri): ImportTarget {
    if (!OWNER.test(uri.authority) || uri.path.length !== 1 || !REPO.test(uri.path[0]) || uri.query.length)
      throw new InvalidImport('Name one repository, for example github-actions://octo-org/octo-repo.');
    const repository = uri.authority + '/' + uri.path[0];
    return { root: 'github-actions://' + repository + '/', title: 'Actions of ' + repository, target: { repository } };
  }
  private get repo() { return (this.import!.target as { repository: string }).repository; }

  // GitHub filters by creation time, not update time. Overlap the previous successful
  // poll, catch up after downtime and periodically reconcile older reruns.
  private start(): Progress {
    const previous = this.db.get<Coverage>('state', 'coverage');
    const now = Math.floor(Date.parse(this.clock.now()) / 1000);
    const last = previous ? Math.floor(Date.parse(previous.until) / 1000) : now;
    const to = Math.max(last, now);
    const from = previous && !this.pass?.full ? last - OVERLAP : Math.min(last - OVERLAP, to - BACKFILL);
    const since = timestamp(from);
    const follow = this.keys ? [] : this.db.query(
      "SELECT key FROM kv WHERE collection='active' AND (value->>'created') < $1 ORDER BY time, key LIMIT " + FOLLOW_LIMIT,
      [since]).map(row => String(row.key));
    return {
      windows: [{ from, to, page: 1 }], pending: [], follow, target: 0, jobsPage: 1,
      since: previous && previous.since < since ? previous.since : since, until: timestamp(to),
    };
  }

  async fetch(cursor?: string): Promise<FetchResult> {
    const at: Progress = cursor ? JSON.parse(cursor) : this.start();
    const resume = () => ({ cursor: JSON.stringify(at) });
    try {
      do {
        if (at.pending.length) {
          this.jobs(at);
        } else if (this.keys) {
          const key = this.keys[at.target];
          if (key === undefined) return {};
          this.target(key, at);
          at.target++;
        } else if (at.windows.length) {
          this.list(at);
        } else if (at.follow.length) {
          this.target(at.follow[0], at);
          at.follow.shift();
        } else {
          // A bounded listing is never an inventory of history. Older executions
          // remain available for longitudinal queries even after GitHub drops them.
          this.db.put('state', 'coverage', { since: at.since, until: at.until });
          return {};
        }
      } while (!this.signal.aborted);
      return resume();
    } catch (error) {
      if (error instanceof RateLimited) return { ...resume(), wait: error.retryAfterSeconds };
      if (error instanceof Wait) return { ...resume(), wait: error.seconds };
      throw error;
    }
  }

  private target(hint: string, at: Progress): void {
    const match = /^(job-)?([1-9]\d{0,15})$/.exec(hint);
    if (!match) return;
    const [, job, key] = match;
    if (job) {
      const last = this.db.get<number>('failures', key);
      if (last && Date.parse(at.until) < last + FAILURE_COOLDOWN * 1000) return;
    }
    const row = this.read('/' + key, true);
    if (row === undefined) {
      // A deleted active run must not occupy the follow-up queue forever.
      if (!this.keys) this.db.remove('active', key);
      return;
    }
    const run = runOf(row, this.repo);
    if (String(run.run_id) !== key) invalid('Mismatched targeted run.');
    this.queue(run, at, !!job);
  }

  private list(at: Progress): void {
    const window = at.windows[at.windows.length - 1];
    const { from, to, page } = window;
    const data = this.read('?created=' + timestamp(from) + '..' + timestamp(to) + '&per_page=' + PAGE + '&page=' + page);
    const rows = listing(data, 'workflow_runs', page, window.total);
    if (data.total_count >= SEARCH_LIMIT) {
      if (from === to) throw new Error('GitHub search limit reached within one second at ' + timestamp(from) + '.');
      const mid = Math.floor((from + to) / 2);
      at.windows.pop();
      at.windows.push({ from, to: mid, page: 1 }, { from: mid + 1, to, page: 1 });
      return;
    }
    const seen = new Set<number>();
    for (const row of rows) {
      const run = runOf(row, this.repo);
      if (seen.has(run.run_id) || run.created < timestamp(from) || run.created > timestamp(to))
        invalid('Duplicate or out-of-window workflow run.');
      seen.add(run.run_id);
      this.queue(run, at, false);
    }
    if (page * PAGE >= data.total_count) at.windows.pop();
    else { window.total = data.total_count; window.page++; }
  }

  private queue(run: Run, at: Progress, earlyFailure: boolean): void {
    const key = String(run.run_id);
    const old = this.db.get<Run>('runs', key);
    if (old && (old.attempt > run.attempt || old.updated > run.updated)) return;
    // A late delivery for an already completed matrix must also be coalesced.
    if (earlyFailure) this.db.put('failures', key, Date.parse(at.until));
    else if (run.status === 'completed') this.db.remove('failures', key);
    if (run.status === 'completed') this.db.remove('active', key);
    else this.db.put('active', key, { created: run.created }, { time: at.until });
    if (old && !old.pending && old.attempt === run.attempt && old.updated === run.updated &&
        old.status === run.status && old.conclusion === run.conclusion && old.head_sha === run.head_sha &&
        (!earlyFailure || run.status === 'completed')) return;
    this.db.put<Run>('runs', key, run, { time: run.updated });
    at.pending.push(key);
  }

  // A page and its cursor commit together. Until the last page arrives the object
  // says pending, so a partial set of jobs cannot masquerade as a passing build.
  private jobs(at: Progress): void {
    const key = at.pending[0], run = this.db.get<Run>('runs', key)!;
    const data = this.read('/' + key + '/jobs?filter=all&per_page=' + PAGE + '&page=' + at.jobsPage, true);
    if (data === undefined) {
      // GitHub can still list a run whose jobs are gone. Leave it pending: jobs_complete then says they were not read.
      at.pending.shift(); at.jobsPage = 1; delete at.jobsTotal;
      return;
    }
    const rows = listing(data, 'jobs', at.jobsPage, at.jobsTotal);
    if (data.total_count > MAX_JOBS)
      throw new Error('Run ' + key + ' exceeds ' + MAX_JOBS + ' jobs. Increase MAX_JOBS and review the object size before importing it.');
    const keys = new Set(run.job_ids);
    for (const raw of rows) {
      const job = jobOf(raw, run), jobKey = String(job.job_id);
      if (keys.has(jobKey)) invalid('Duplicate job ' + jobKey + '.');
      keys.add(jobKey);
      this.db.put<Job>('jobs', jobKey, job, { time: job.completed ?? job.started ?? run.updated });
    }
    run.job_ids = [...keys];
    run.pending = keys.size < data.total_count;
    this.db.put<Run>('runs', key, run, { time: run.updated });
    if (run.pending) { at.jobsTotal = data.total_count; at.jobsPage++; }
    else { at.pending.shift(); at.jobsPage = 1; delete at.jobsTotal; }
  }

  private read(path: string, targeted = false): any {
    const url = 'https://api.github.com/repos/' + this.repo + '/actions/runs' + path;
    const { status, headers, body } = this.http.request({ url, headers: { accept: 'application/vnd.github+json' } });
    if (status === 403 && (headers['retry-after'] || headers['x-ratelimit-remaining'] === '0')) {
      const seconds = Number(headers['retry-after']) ||
        Number(headers['x-ratelimit-reset']) - Date.parse(this.clock.now()) / 1000 || 60;
      throw new Wait(Math.max(1, Math.min(86400, Math.ceil(seconds))));
    }
    if (targeted && (status === 404 || status === 410)) return undefined;
    if (status !== 200) throw new Error('GitHub returned HTTP ' + status + ' for ' + this.repo + ' Actions. Check repository and Actions read access.');
    return body;
  }

  // Only route a signed hint. Re-read the run and its jobs using the import's grant.
  mapEvent(event: CloudEvent): EventOutcome {
    if (event.type !== 'ai.repoql.webhook' || typeof event.data_base64 !== 'string') return {};
    const kind = JSON.parse(String(event.repoqlheaders ?? '{}'))['x-github-event'];
    if (kind !== 'workflow_run' && kind !== 'workflow_job') return {};
    const bytes = Uint8Array.fromBase64(event.data_base64);
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    const data = JSON.parse(decodeURIComponent(escape(binary)));
    const [owner, repo, ...more] = String(data.repository?.full_name ?? '').split('/');
    // One completion signal per workflow. Job events are useful only for an
    // early failure. Never refresh a matrix for every queued or successful leg.
    if (data.action !== 'completed') return {};
    const job = kind === 'workflow_job';
    if (job && !failed(data.workflow_job?.conclusion)) return {};
    const run = job ? data.workflow_job?.run_id : data.workflow_run?.id;
    if (more.length || !OWNER.test(owner) || !REPO.test(repo ?? '') || !id(run)) return {};
    return { keys: ['github-actions://' + owner + '/' + repo + '/' + (job ? 'job-' : '') + run] };
  }

  async render(changes: Changes): Promise<void> {
    let after: string | undefined;
    do {
      const page = this.db.changes<Run>('runs', { since: changes.since, until: changes.until, after, limit: PAGE });
      for (const { key, value: run } of page.changed) this.publish(key, run);
      for (const key of page.removed) this.files.remove(pathOf(key));
      after = page.next;
    } while (after);
    this.overview();
    const all = ['overview.md', 'runs/**'];
    this.concepts.set({ name: 'WorkflowReruns', category: 'shape', relevance: all,
      invariant: 'A run retains its ID and commit on a rerun. Compare github_actions_job_runs by attempt. A later success on the same commit is evidence of recovery, not proof of a flaky test.',
      tags: ['retry', 'rerun', 'flaky', 'failure'] });
    this.concepts.set({ name: 'JobsMeasureRunnerTime', category: 'rule', relevance: all,
      invariant: 'Job durations overlap on parallel runners. Sum known job_seconds for runner time. Missing timestamps are unknown. The result is neither elapsed workflow time nor billable minutes.',
      tags: ['timing', 'runner', 'minutes', 'slow'] });
    this.vocabulary.set({ term: 'head_sha', scope: all, aliases: ['commit', 'revision'],
      meaning: 'The source revision GitHub reports on the run. Match the repository as well as the SHA.' });
  }

  private publish(key: string, run: Run) {
    const { job_ids, pending, ...facts } = run;
    const records = pending || !job_ids.length ? {} : this.db.getMany<Job>('jobs', job_ids);
    const jobs = pending ? [] : job_ids.map(k => records[k]);
    const outcome = run.conclusion ?? run.status;
    const heading = run.workflow + ' #' + run.run_number + ' · ' + outcome + ' · ' + (run.branch ?? run.head_sha.slice(0, 10));
    const failures = jobs.filter(j => failed(j.conclusion));
    const failedSteps = (job: Job) => job.steps.filter(s => failed(s.conclusion)).map(s => s.name);
    const details = [run.event + ' · ' + run.head_sha, run.workflow_path, 'Attempt ' + run.attempt +
      (pending ? ' · jobs not read' : ' · ' + jobs.length + (jobs.length === 1 ? ' job' : ' jobs') + ' across all attempts'),
      ...failures.slice(0, 10).map(j => 'Attempt ' + j.attempt + ' · ' + j.name + ' · ' + (failedSteps(j).join(', ') || j.conclusion))];
    const object = rqlObject('run', heading)
      .withProperties({ ...facts, jobs_complete: !pending })
      .withReference(run.url).withReference('https://github.com/' + run.repository + '/commit/' + run.head_sha)
      .withReferences(run.pulls.map(n => 'https://github.com/' + run.repository + '/pull/' + n))
      .withContent([...details, run.url].join('\n'))
      .withChildNodes(jobs, (node, job) => node.withKey('job-' + job.job_id).withKind('job')
        .withHeadline('Attempt ' + job.attempt + ' · ' + job.name + ' · ' + (job.conclusion ?? job.status))
        .withReference(job.url).withProperties({ ...job, failed_steps: failedSteps(job) })
        .withContent([job.runner ?? job.labels.join(', '), ...job.steps.map(step =>
          step.number + '. ' + step.name + ' · ' + (step.conclusion ?? step.status)), job.url].join('\n')))
      .withStructure(details.join('\n'));
    this.files.write(pathOf(key), object, { origin: run.url, time: run.updated });
  }

  private overview() {
    const coverage = this.db.get<Coverage>('state', 'coverage');
    const [stats] = this.db.query("SELECT count(*) AS total, count(*) FILTER (WHERE (value->>'pending')::BOOLEAN) AS pending FROM kv WHERE collection='runs'");
    const failures = this.db.query("SELECT key, value->>'workflow' AS workflow, value->>'run_number' AS num, value->>'updated' AS updated " +
      "FROM kv WHERE collection='runs' AND (value->>'conclusion') IN ('failure','timed_out') ORDER BY updated DESC, key LIMIT 20");
    const lines = ['# ' + this.repo + ' · GitHub Actions', '',
      stats.total + ' workflow runs · ' + stats.pending + ' awaiting job details',
      coverage ? 'History collected since ' + coverage.since + '. Check rql import list for refresh status.' : 'First listing in progress.',
      '', 'Query github_actions_failures for failed jobs across attempts, github_actions_recoveries for reruns that passed and github_actions_runners for runner time.',
      '', '## Recent runs whose latest result failed or timed out', '',
      ...failures.map(row => '- [' + markdown.inline(String(row.workflow)) + ' #' + row.num + '](' + pathOf(String(row.key)) + ') · ' + row.updated), ''];
    this.files.write('overview.md', lines.join('\n'), { origin: 'https://github.com/' + this.repo + '/actions', time: coverage?.since });
  }
}
