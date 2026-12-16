// GitHub pull requests for RepoQL. Try the offline example with
// rql connector test connector.ts --fixtures suite.example.json
//
// The source, for an import of github-pulls://<owner>/<repo>, every request a GET under https://api.github.com/repos/<owner>/<repo>:
//
//   (the repository)                                         its spelling and its default branch
//   /pulls?state=all&sort=updated&direction=desc&per_page=1   the newest change of any pull request: the pass's watermark
//   /pulls?state=open&sort=created&direction=asc&per_page=100 a full pass: every open pull request
//   /pulls?state=closed&sort=updated&direction=desc&per_page=100
//                                                            a full pass: the ones closed in the last HISTORY_DAYS
//   /pulls?state=all&sort=updated&direction=desc&per_page=100 any other pass: what changed since the watermark
//   /pulls/<n>                                               one pull request: how it merges, who merged it, its size
//   /pulls/<n>/reviews, /pulls/<n>/files                     its reviews, and the files it changes
//   /pulls/<n>/commits, /pulls/<n>/comments, /issues/<n>/comments   commits, inline replies and conversation
//   /commits/<head sha>/check-runs (each page, CHECK_PAGES at most), /commits/<head sha>/status
//                                                            the checks and statuses of an open one's head commit
//
// What fetch keeps, each keyed by the pull request's number:
//
//   pulls     what the pull request is: title, state, people, branches, size, when it opened, merged or closed
//   reviews   the reviews given, the newest REVIEWS of them
//   paths     the files it changes, the first PATHS of them
//   enriched  the head for which we have fetched the newer collections, including during an upgrade
//   context   commits and comments at this head, with reply and review identifiers
//   patches   unified patches and the runs of changed lines, by file
//   checks    whether an open one can merge now: GitHub's mergeable state, its checks and statuses, and since when
//   due       the pull requests whose detail a pass still owes; a pass ends only when none is left
//   state     since: the watermark; repo: the default branch; copy: when the last full pass began
//
// What analyze derives, the answers the readme's questions ask for:
//
//   status    each open pull request: what blocks it, who it waits on, what happens next, what it overlaps
//   people    each person: how many pull requests wait on them, and how many of theirs are open, merged or closed
//   teams     each team asked to review: how many pull requests wait on it
//   areas     each folder of code: how many open, merged and closed pull requests change it, and how many open ones overlap
//   links     each pull request: the people and areas it belongs to, so its file is written again when one first exists
//   rollup    the whole repository: counts by blocker, who is waited on most, merges and openings by week
//
// A person, a team or an area gains a pull request with every change, so none of them lists its pull requests. A pull
// request refers to its author, the people and teams it waits on, and its areas. Each parent holds only the summary
// analyze counts in SQL, and github_pulls_by_author, github_pulls_waiting_on and github_pulls_by_area answer the full list.
//
// GitHub moves a pull request's updated_at when it is edited, pushed to, reviewed or commented on, but not when a check
// finishes or its base branch moves. So checks are read again for every open pull request on each full pass, on each
// pass while they are pending (for a day at most), and whenever GitHub posts a check or status event.
import { Connector, InvalidImport, RateLimited, canonicalAddress, key, markdown, rqlObject, utf8Size, type ChangePage, type Changes, type CloudEvent, type EventOutcome, type FetchResult, type ImportTarget, type ImportUri, type Json, type RqlObjectNode } from 'repoql:connector';

// Customise here. Change the history window, text limits or file budget for your team.
// If a change needs more data from GitHub, raise recordsVersion in both manifests.
// How long a merged or closed pull request stays in the import after it closed.
const HISTORY_DAYS = 30;
// How long a pass reads an open pull request's checks again while they are pending or GitHub has not computed whether it merges.
const UNSETTLED_HOURS = 24;
// Maximum description length in UTF-16 code units.
const BODY = 16_000;
// The most of a review's text a record keeps, the newest reviews a record keeps, and the most pages of files read.
const REVIEW_BODY = 400;
const REVIEWS = 50;
const PATHS = 300;
const COMMENTS = 100;
const COMMITS = 250;
const COMMENT_BODY = 1800;
const COMMIT_MESSAGE = 500;
// Leave room for metadata below maxValueBytes. The three context collections share one record.
const PATCH_BYTES = 108_000;
const FILE_PATCH_BYTES = 32_000;
const CONTEXT_BYTES = 36_000; // each of discussion, inline and commits

// GitHub pagination and record limits.
const PAGE_SIZE = 100;
// The most check runs and statuses a record keeps, and the most pages of check runs a read takes: past them a result
// is incomplete and never reads as passing.
const RUNS = 100;
const CHECK_PAGES = 10;
// The most open pull requests a status names with their shared files, the most of those files it names for each, and
// the most UTF-8 bytes a whole status record holds. Each one cut says how many it left out.
const OVERLAPS = 20;
const OVERLAP_PATHS = 5;
const STATUS_BYTES = 48_000;
// How many due pull requests fetch reads at a time, how many records analyze and render read in one page, and how many
// parents one summary query answers.
const DUE_PAGE = 20;
const PAGE = 200;
const SUMMARIES = 5_000;
// How many entries an index file lists before it points at SQL for the rest.
const INDEX_LIMIT = 300;
// GitHub's own rule for an owner and a repository name is narrower. This one keeps both safe in a URL and a path.
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const NUMBER = /^[1-9][0-9]{0,9}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const SHA = /^[0-9a-f]{40}$/;
// The conclusions GitHub gives a check run that failed, and the states it gives a commit status that failed.
const FAILED_RUN = new Set(['stale', 'failure', 'timed_out', 'cancelled', 'action_required', 'startup_failure']);
const PASSED_RUN = new Set(['success', 'neutral', 'skipped']);
const FAILED_STATUS = new Set(['failure', 'error']);
// What blocks a pull request, in the order a reader acts on them. README.md and the concept BlockedNamesWhatStopsAMerge say what each means.
const BLOCKERS = ['draft', 'conflicts', 'behind', 'protected'] as const;
type Blocker = typeof BLOCKERS[number];
// Under the blocker protected, what the data shows that the base branch's protection may be waiting for.
const CANDIDATES = ['failing_checks', 'pending_checks', 'changes_requested', 'review_requested', 'no_approval'] as const;
type Candidate = typeof CANDIDATES[number];

interface Target { owner: string; repo: string }

// Where a pass stands. This is the whole cursor of a pass.
interface Position {
  // repo: the repository and the watermark; open, closed: a full pass's listings; recent: what changed since the
  // watermark; parts: the detail of every pull request due.
  step: 'repo' | 'open' | 'closed' | 'recent' | 'parts';
  page: number;
  // The watermark this pass sets when it ends: the newest updated_at it has seen.
  mark: string;
  // When the pass began. A pull request that closed HISTORY_DAYS before it leaves the import.
  began: string;
  // Whether the pass listed every open pull request, so it may end by removing what it did not see.
  whole: boolean;
}

// What a pull request is, from a listing or from its own detail. The detail's members are absent until it is read.
interface Pull {
  number: number; title: string; state: 'open' | 'closed'; draft: boolean; author: string | null;
  head: string; head_sha: string; base: string; base_sha: string;
  labels: string[]; assignees: string[]; reviewers: string[]; teams: string[];
  created: string; updated: string; closed: string | null; merged: string | null;
  url: string; body: string; cut: boolean;
  merged_by?: string | null; merge_sha?: string | null; additions?: number; deletions?: number; changed_files?: number;
}
interface Review { id: number; reviewer: string | null; state: string; submitted: string | null; commit: string | null; url: string | null; body: string }
// reviews is the newest REVIEWS, for display; decisions is each reviewer's latest decisive review from the whole history.
interface Reviews { reviews: Review[]; total: number; decisions: Review[] }
interface PathChange { path: string; status: string; additions: number; deletions: number; previous: string | null }
interface Paths { paths: PathChange[]; complete: boolean }
interface Patch { path: string; previous: string | null; body: string; ranges: number[][]; partial: boolean }
interface Patches { items: Patch[]; complete: boolean }
interface Message {
  id: number; author: string | null; body: string; cut: boolean; url: string; created: string;
  thread: number | null; reply: number | null; review: number | null; path: string | null;
  side: string | null; line: number | null; original_line: number | null; commit: string | null;
}
interface Revision { sha: string; author: string | null; message: string; cut: boolean; date: string | null }
interface Selection<T> { items: T[]; total: number; complete: boolean }
interface Context {
  head: string; updated: string;
  discussion: Selection<Message>; inline: Selection<Message>; commits: Selection<Revision>;
}
interface Run { name: string; status: string; conclusion: string | null; url: string | null }
interface Status { context: string; state: string; url: string | null }
interface Checks {
  // Permission to see a commit's statuses doesn't imply permission to list check runs.
  runs_denied: boolean;
  sha: string; mergeable: boolean | null; mergeable_state: string | null; runs: Run[]; statuses: Status[];
  // How many check runs GitHub lists, how many the read took, and how many of those failed or have not completed.
  // runs keeps RUNS of them, the failed and unfinished first, so these counts are what a verdict rests on.
  run_counts: { total: number; read: number; failed: number; pending: number };
  // GitHub's combined state of every status of the commit, and how many there are: the list may hold fewer.
  combined: { state: string; total: number };
  // The instant this exact state was first read. It does not move while every later read finds the same.
  since: string;
}
// What a due row asks of the parts step: 'all' reads everything, 'check' reads the detail, and everything when it moved.
type Due = 'all' | 'check';

// What analyze derives for one open pull request.
interface PullStatus {
  head: string; updated: string; checked: string | null;
  queue: 'ready' | 'blocked' | 'verify';
  blocked: Blocker[]; candidates: Candidate[]; waiting_on: string[]; next: string; review: 'approved' | 'changes_requested' | 'review_requested' | 'none';
  approvals: string[]; changes_requested: string[]; stale_approvals: string[]; ci: 'passing' | 'failing' | 'pending' | 'incomplete' | 'none';
  failing: string[]; pending: string[];
  // overlapping_total: how many open pull requests change a file this one does. overlaps: the first OVERLAPS of them,
  // each with the first OVERLAP_PATHS of the files shared, shared of them in all.
  overlapping_total: number; overlaps: Overlap[]; areas: string[];
}
interface Overlap { number: number; title: string; paths: string[]; shared: number }
// What analyze counts of each parent. No summary lists its pull requests: each pull request refers to its parents.
interface Person { login: string; to_review: number; to_act: number; pulls_open: number; pulls_merged: number; pulls_closed: number; latest: string | null }
interface Team { team: string; to_review: number; latest: string | null }
// overlapping: how many of the open ones change a file in the area that another open one changes.
interface Area { area: string; pulls_open: number; pulls_merged: number; pulls_closed: number; overlapping: number; latest: string | null }
interface Rollup {
  open: number; drafts: number; ready: number; blocked: number; verify: number; merged: number; closed: number;
  by_blocker: { blocker: Blocker; pulls: number }[]; waited_on: { who: string; pulls: number }[];
  weeks: { week: string; opened: number; merged: number }[];
}

function refuse(what: string): never {
  throw new Error(`GitHub answered with ${what}. The call fails, so nothing is committed and nothing is removed.`);
}
const instant = (value: unknown, what: string): string =>
  typeof value === 'string' && INSTANT.test(value) ? value : refuse(`${what} that is not a UTC instant in whole seconds`);
const optionalInstant = (value: unknown, what: string): string | null => value === null || value === undefined ? null : instant(value, what);
const logins = (users: unknown, what: string): string[] =>
  Array.isArray(users) ? users.map(user => typeof user?.login === 'string' ? user.login as string : refuse(`${what} with no login`)) : refuse(`${what} that are not a list`);
const text = (value: unknown, limit: number): { text: string; cut: boolean } => {
  let all = String(value ?? '').replace(/\r\n?/g, '\n').trim();
  const cut = all.length > limit;
  if (cut) all = all.slice(0, /[\uD800-\uDBFF]/.test(all[limit - 1]) ? limit - 1 : limit);
  return { text: all, cut };
};
const unique = (items: string[]): string[] => [...new Set(items)];
const sorted = (items: string[]): string[] => [...items].sort();
const minus = (instantText: string, hours: number): string => new Date(Date.parse(instantText) - hours * 3_600_000).toISOString().slice(0, 19) + 'Z';

const frontmatter = (pairs: [string, unknown][]): string =>
  `---\n${pairs.filter(([, value]) => value !== undefined).map(([name, value]) => `${name}: ${JSON.stringify(value)}`).join('\n')}\n---\n\n`;
const and = (items: string[]): string =>
  items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
const person = (login: string): string => login.startsWith('@') ? markdown.inline(login) : markdown.link(login, `https://github.com/${login}`);
// A folder of code, the first two folders of a path. A file at the top of the repository is in the area "(top)".
const areaOf = (path: string): string => {
  const folders = path.split('/').slice(0, -1);
  return folders.length === 0 ? '(top)' : folders.slice(0, 2).join('/');
};
const areaFile = (area: string): string => `areas/${area === '(top)' ? '_top' : area.split('/').map(encodeURIComponent).join('/')}.rqlobject`;
// Where each kind of record is written: an RQL object per pull request, person, team and area, and a pull request's
// description as Markdown beside its object.
const pullPath = (number: number | string): string => `pulls/${number}.rqlobject`;
const descriptionPath = (number: number | string): string => `pulls/${number}/description.md`;
const personPath = (login: string): string => `people/${login}.rqlobject`;
const teamPath = (team: string): string => `teams/${team.slice(1).replace('/', '--')}.rqlobject`;
// The key of one waited on in a pull request's next node: a person's login after who-, a team's organization and slug
// after team-, joined by --, which no organization name holds. The prefixes differ before key() sees them, so a login
// that reads like a team, such as team-acme-tools, never shares a key with the team @acme/tools.
const waitedKey = (who: string): string => key(who.startsWith('@') ? `team-${who.slice(1).replace('/', '--')}` : `who-${who}`);
// A person's or a team's page at GitHub.
const profile = (who: string): string => who.startsWith('@')
  ? `https://github.com/orgs/${who.slice(1).split('/')[0]}/teams/${who.slice(1).split('/')[1] ?? ''}` : `https://github.com/${who}`;
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;
// Outside text as one line, for a headline.
const line = (value: string): string => value.replace(/\s+/g, ' ').trim();
const isWeb = (url: string): boolean => /^https?:\/\//i.test(url);
// An object's facts: every fact with a value. A fact left undefined is not stated; null and an empty list are.
const facts = (pairs: [string, Json | undefined][]): { [name: string]: Json } =>
  Object.fromEntries(pairs.filter((pair): pair is [string, Json] => pair[1] !== undefined));
// The Monday that starts the UTC week an instant falls in.
const weekOf = (at: string): string => {
  const day = new Date(at.slice(0, 10) + 'T00:00:00Z');
  return new Date(day.getTime() - ((day.getUTCDay() + 6) % 7) * 86_400_000).toISOString().slice(0, 10);
};
const BLOCKER_WORDS: Record<Blocker, string> = {
  draft: 'a draft', conflicts: 'merge conflicts', behind: 'a branch behind its base',
  protected: "the base branch's protection",
};
const REVIEW_WORDS: Record<PullStatus['review'], string> = {
  approved: 'approved', changes_requested: 'changes requested', review_requested: 'review requested', none: 'no review requested',
};
const CANDIDATE_WORDS: Record<Candidate, string> = {
  failing_checks: 'the failing checks', pending_checks: 'the checks still running', changes_requested: 'the changes requested',
  review_requested: 'the requested review', no_approval: 'an approval, as none is given',
};

// A webhook request's JSON body, which the host hands over as base64 text.
function body(event: CloudEvent): any {
  const bytes: Uint8Array = (Uint8Array as unknown as { fromBase64(text: string): Uint8Array }).fromBase64(String(event.data_base64));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return JSON.parse(decodeURIComponent(escape(binary)));
}

// Only +/- lines count. Each tuple is [old first, old last, new first, new last], inclusive.
// A zero pair means no lines on that side. Never treat context or a hunk heading as an edit.
function patchOf(file: PathChange, raw: string, room: number): Patch | undefined {
  const ranges: number[][] = [];
  let old = 0, next = 0, removed = 0, added = 0, inHunk = false, partial = false;
  let bytes = 0;
  const lines: string[] = [];
  for (const line of raw.split('\n')) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    const cost = utf8Size(line) + 1;
    if (bytes + cost > room) { partial = true; break; }
    if (header) {
      old = Number(header[1]); next = Number(header[2]); inHunk = true;
    } else if (!inHunk) return undefined;
    else if (line.startsWith(' ')) { old++; next++; }
    else if (line.startsWith('-') || line.startsWith('+')) {
      const side = line[0] === '-' ? 0 : 2;
      const n = side === 0 ? old++ : next++;
      if (!Number.isSafeInteger(n) || n <= 0) { partial = true; break; }
      if (side === 0) removed++; else added++;
      const last = ranges[ranges.length - 1];
      if (last && last[side] && last[side + 1] === n - 1) last[side + 1] = n;
      else {
        const span = [0, 0, 0, 0]; span[side] = span[side + 1] = n;
        ranges.push(span); bytes += 42;
      }
    } else if (line !== '' && !line.startsWith('\\')) { partial = true; break; }
    bytes += cost;
    lines.push(line);
  }
  if (!lines.length) return undefined;
  return { path: file.path, previous: file.previous, body: lines.join('\n'), ranges,
    partial: partial || removed !== file.deletions || added !== file.additions };
}

export default class GitHubPulls extends Connector {
  private owner = '';
  private repo = '';

  // An import is github-pulls://<owner>/<repo>. The root names the repository too, so each repository is an import of
  // its own. The root keeps the letters the import was written in, and fetch holds them to GitHub's.
  static parse(uri: ImportUri): ImportTarget {
    if (!NAME.test(uri.authority) || uri.path.length !== 1 || !NAME.test(uri.path[0]) || uri.query.length > 0)
      throw new InvalidImport('A github-pulls import names one owner and one repository, and nothing after them, such as github-pulls://octo-org/octo-repo.');
    const [repo] = uri.path;
    return { root: `github-pulls://${uri.authority}/${repo}/`, title: `Pull requests of ${uri.authority}/${repo}`, target: { owner: uri.authority, repo } };
  }

  private target(): void {
    ({ owner: this.owner, repo: this.repo } = this.import!.target as unknown as Target);
  }

  private get repository(): string { return `${this.owner}/${this.repo}`; }
  private get api(): string { return `https://api.github.com/repos/${this.repository}`; }
  private get web(): string { return `https://github.com/${this.repository}`; }

  // ---- fetch ------------------------------------------------------------------------------------------------------

  async fetch(cursor?: string): Promise<FetchResult> {
    this.target();
    const kept = this.db.getMany<string>('state', ['since']).since ?? '';
    const began = `${this.clock.now().slice(0, 19)}Z`;
    let at: Position;
    if (cursor !== undefined) at = JSON.parse(cursor);
    // The pull requests pushed events named: each is due, and the parts step reads them. It moves no watermark.
    else if (this.keys) {
      for (const key of this.keys) {
        if (key.startsWith('reviews/') && NUMBER.test(key.slice(8))) this.db.put<Due>('due', key.slice(8), 'all');
        else if (NUMBER.test(key)) this.db.put<Due>('due', key, this.db.get<Due>('due', key) ?? 'check');
        // A commit's checks or statuses changed: each open pull request whose head it is reads its checks again.
        else if (/^commits\/[0-9a-f]{40}$/.test(key))
          for (const row of this.db.query(`SELECT key FROM kv WHERE collection = 'pulls' AND (value->>'state') = 'open' AND (value->>'head_sha') = $1 ORDER BY key`, [key.slice(8)]))
            this.db.put<Due>('due', String(row.key), this.db.get<Due>('due', String(row.key)) ?? 'check');
      }
      at = { step: 'parts', page: 1, mark: kept, began, whole: false };
    }
    // A pass that is not full asks GitHub only for what changed since the watermark; with none yet, it lists like a full pass.
    else at = { step: this.pass?.full || !kept ? 'repo' : 'recent', page: 1, mark: kept, began, whole: false };

    let first = true;
    try {
      while (true) {
        // The host asks a call to stop with a fifth of its deadline left; the cursor says where it stood. A call does
        // one step before it looks, so every call makes progress.
        if (!first && this.signal.aborted) return { cursor: JSON.stringify(at) };
        first = false;
        if (at.step === 'repo') this.readRepository(at);
        else if (at.step === 'open') this.readOpen(at);
        else if (at.step === 'closed') {
          this.readClosed(at);
          // Publish the initial list before the per-PR requests, which can take minutes.
          if (at.whole && !kept) return { cursor: JSON.stringify(at) };
        } else if (at.step === 'recent') this.readRecent(at, kept);
        else if (this.readDue(at)) break;
      }
    } catch (error) {
      // GitHub limited the token: what this call read is kept, and the pass goes on after the wait.
      if (error instanceof RateLimited) return { cursor: JSON.stringify(at), wait: error.retryAfterSeconds };
      if (error instanceof Exhausted) return { cursor: JSON.stringify(at), wait: error.seconds };
      throw error;
    }

    if (this.keys && !this.pass) return {};
    // The pass read to its end, so only now does the watermark move, and never backwards.
    this.db.put('state', 'since', at.mark > kept ? at.mark : kept);
    if (!at.whole) return {};
    this.db.put('state', 'copy', { complete: at.began });
    // Only a full pass may remove what it did not list. One that listed only because it had no watermark removes nothing.
    return { removeUnseen: this.pass?.full === true };
  }

  // A pass that lists everything begins with the repository, for its spelling and its default branch, and with the
  // newest change of any pull request, which is the watermark: a change after it is read by the next pass.
  private readRepository(at: Position): void {
    const repository = this.read(this.api);
    this.spelled(repository?.full_name);
    if (typeof repository.default_branch !== 'string') refuse('a repository with no default branch');
    this.db.put('state', 'repo', { default_branch: repository.default_branch });
    const newest = this.list(`${this.api}/pulls?state=all&sort=updated&direction=desc&per_page=1`);
    if (newest.length > 0) at.mark = instant(newest[0].updated_at, 'a pull request with an updated_at');
    at.step = 'open'; at.page = 1;
  }

  // One page of every open pull request. Each one that changed is due whole; each other one is due for its checks,
  // which change without moving updated_at.
  private readOpen(at: Position): void {
    const entries = this.list(`${this.api}/pulls?state=open&sort=created&direction=asc&per_page=${PAGE_SIZE}&page=${at.page}`);
    const pulls = entries.map(entry => this.pull(entry));
    this.keepListed(pulls, 'check');
    at.page++;
    if (entries.length < PAGE_SIZE) { at.step = 'closed'; at.page = 1; }
  }

  // One page of the closed pull requests, the most recently updated first, down to the history's cutoff. One that
  // closed before the cutoff is not kept, so the pass's end removes it.
  private readClosed(at: Position): void {
    const cutoff = minus(at.began, HISTORY_DAYS * 24);
    const entries = this.list(`${this.api}/pulls?state=closed&sort=updated&direction=desc&per_page=${PAGE_SIZE}&page=${at.page}`);
    const fresh = entries.filter(entry => instant(entry?.updated_at, 'a pull request with an updated_at') >= cutoff);
    this.keepListed(fresh.map(entry => this.pull(entry)).filter(pull => (pull.closed ?? '') >= cutoff), undefined);
    at.page++;
    if (fresh.length < entries.length || entries.length < PAGE_SIZE) { at.step = 'parts'; at.page = 1; at.whole = true; }
  }

  // One page of what changed, the newest first, down to the watermark. A pull request stamped with the watermark's own
  // instant is read again, because it may have changed after the last pass read. GitHub says here that one closed or
  // merged; one that closed before the history's cutoff leaves the import.
  private readRecent(at: Position, since: string): void {
    const cutoff = minus(at.began, HISTORY_DAYS * 24);
    const entries = this.list(`${this.api}/pulls?state=all&sort=updated&direction=desc&per_page=${PAGE_SIZE}&page=${at.page}`);
    const fresh = entries.filter(entry => instant(entry?.updated_at, 'a pull request with an updated_at') >= since).map(entry => this.pull(entry));
    for (const pull of fresh) if (pull.updated > at.mark) at.mark = pull.updated;
    for (const pull of fresh.filter(pull => pull.state === 'closed' && (pull.closed ?? '') < cutoff)) this.forget(String(pull.number));
    this.keepListed(fresh.filter(pull => pull.state === 'open' || (pull.closed ?? '') >= cutoff), undefined);
    at.page++;
    if (fresh.length < entries.length || entries.length < PAGE_SIZE) {
      this.dueUnsettled(at.began);
      at.step = 'parts'; at.page = 1;
    }
  }

  // Keeps each listed pull request that moved, and makes it due whole. One that did not move is due as `unmoved` says,
  // or not at all. Its parts are touched, so a full pass that lists it removes none of them.
  private keepListed(pulls: Pull[], unmoved: Due | undefined): void {
    const keys = pulls.map(pull => String(pull.number));
    const kept = this.db.getMany<Pull>('pulls', keys);
    // On upgrade, older rows can have the same updated_at but no review context.
    const enriched = this.db.getMany<string>('enriched', keys);
    this.db.touch('enriched', keys);
    const due = this.db.getMany<Due>('due', keys);
    this.db.touch('reviews', keys);
    this.db.touch('paths', keys);
    this.db.touch('context', keys);
    this.db.touch('patches', keys);
    this.db.touch('checks', keys);
    for (const pull of pulls) {
      const key = String(pull.number), before = kept[key];
      if (moved(before, pull) || enriched[key] !== pull.head_sha) {
        // The detail's members stay as they were until the parts step reads them again.
        this.db.put<Pull>('pulls', key, { ...detailOf(before), ...pull }, { time: pull.updated });
        this.db.put<Due>('due', key, 'all');
      } else if (unmoved && pull.state === 'open' && due[key] !== 'all') this.db.put<Due>('due', key, unmoved);
    }
  }

  // Open pull requests whose checks were pending, or whose mergeability GitHub had not computed, are read again by every
  // pass for UNSETTLED_HOURS after that state was first read.
  private dueUnsettled(began: string): void {
    const recent = this.db.query(`SELECT key, value::VARCHAR AS value FROM kv WHERE collection = 'checks' AND (value->>'since') >= $1 ORDER BY key`, [minus(began, UNSETTLED_HOURS)]);
    const keys = recent.filter(row => unsettled(JSON.parse(String(row.value)) as Checks)).map(row => String(row.key));
    const due = this.db.getMany<Due>('due', keys);
    for (const key of keys) if (due[key] === undefined) this.db.put<Due>('due', key, 'check');
  }

  // Reads the detail of the next few due pull requests. Answers true when none is left.
  private readDue(at: Position): boolean {
    // Read open work before backfilling history. A new webhook key might have no listing yet.
    const page = this.db.query(`SELECT d.key, json_extract_string(d.value, '$') AS refresh
      FROM kv d LEFT JOIN kv p ON p.collection = 'pulls' AND p.key = d.key
      WHERE d.collection = 'due'
      ORDER BY (p.value->>'state') = 'closed' NULLS FIRST, d.key LIMIT ${DUE_PAGE + 1}`);
    for (let index = 0; index < Math.min(page.length, DUE_PAGE); index++) {
      if (index > 0 && this.signal.aborted) return false;
      const row = page[index];
      this.readParts(String(row.key), row.refresh as Due, at.began);
      this.db.remove('due', String(row.key));
    }
    return page.length <= DUE_PAGE;
  }

  // One due pull request: its detail, then whatever the detail says is stale.
  private readParts(key: string, due: Due, began: string): void {
    const reply = this.http.request({ url: `${this.api}/pulls/${key}`, headers: { accept: 'application/vnd.github+json' } });
    // A webhook can outlive access to a PR. Consume the hint without deleting the record
    // or retrying it ahead of the polling queue. Only a successful full listing can retire it.
    if (reply.status === 404 && this.keys && !this.pass) return;
    const detail = this.answer(reply, `pull request #${key}`);
    const pull = this.pull(detail);
    if (String(pull.number) !== key) refuse(`pull request #${pull.number} where #${key} was asked for`);
    if (pull.state === 'closed' && (pull.closed ?? '') < minus(began, HISTORY_DAYS * 24)) { this.forget(key); return; }
    const before = this.db.getMany<Pull>('pulls', [key])[key];
    const whole = due === 'all' || moved(before, pull);
    // The new updated_at commits with whatever this call has read. Should a rate limit stop it before the reviews and
    // files, the due row must still ask for them, or the next call would find updated_at unmoved and skip them.
    if (whole && due !== 'all') this.db.put<Due>('due', key, 'all');
    const additions = detail.additions, deletions = detail.deletions, changed = detail.changed_files;
    if (![additions, deletions, changed].every(count => Number.isInteger(count) && count >= 0)) refuse(`pull request #${key} with no counts of what it changes`);
    this.db.put<Pull>('pulls', key, {
      ...pull, merged_by: typeof detail.merged_by?.login === 'string' ? detail.merged_by.login : null,
      merge_sha: typeof detail.merge_commit_sha === 'string' && SHA.test(detail.merge_commit_sha) ? detail.merge_commit_sha : null,
      additions, deletions, changed_files: changed,
    }, { time: pull.updated });
    if (whole) {
      this.db.put<Reviews>('reviews', key, this.reviews(key), { time: pull.updated });
      this.db.put<Paths>('paths', key, this.paths(key, changed), { time: pull.updated });
      this.db.put<Context>('context', key, this.context(key, pull, detail), { time: pull.updated });
      this.db.put('enriched', key, pull.head_sha);
    }
    if (pull.state === 'open') this.readChecks(key, pull, detail, began);
    else this.db.remove('checks', key);
  }

  // The reviews of one pull request, the newest REVIEWS of them. A review a reviewer has not submitted is theirs alone, and skipped.
  private reviews(key: string): Reviews {
    const all: Review[] = [];
    for (let page = 1; ; page++) {
      const entries = this.list(`${this.api}/pulls/${key}/reviews?per_page=${PAGE_SIZE}&page=${page}`);
      for (const entry of entries) {
        if (entry.state === 'PENDING') continue;
        if (!Number.isInteger(entry.id) || typeof entry.state !== 'string') refuse(`a review of pull request #${key} with no id or state`);
        all.push({
          id: entry.id, reviewer: typeof entry.user?.login === 'string' ? entry.user.login : null, state: entry.state,
          submitted: optionalInstant(entry.submitted_at, `a review of pull request #${key} with a submitted_at`),
          commit: typeof entry.commit_id === 'string' && SHA.test(entry.commit_id) ? entry.commit_id : null,
          url: typeof entry.html_url === 'string' ? entry.html_url : null, body: text(entry.body, REVIEW_BODY).text,
        });
      }
      if (entries.length < PAGE_SIZE) break;
    }
    // A reviewer's decision is their latest review that approves, requests changes or is dismissed, however many
    // comments follow it, so it is kept apart from the bounded list a file shows.
    const decisions = new Map<string, Review>();
    for (const review of all)
      if (review.reviewer && ['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(review.state)) decisions.set(review.reviewer, review);
    return { reviews: all.slice(-REVIEWS), total: all.length, decisions: [...decisions.values()].sort((a, b) => a.id - b.id) };
  }

  // The files one pull request changes, the first PATHS of them in GitHub's order.
  private paths(key: string, changed: number): Paths {
    const all: PathChange[] = [];
    const patches: Patch[] = [];
    let room = PATCH_BYTES;
    for (let page = 1; all.length < PATHS; page++) {
      const entries = this.list(`${this.api}/pulls/${key}/files?per_page=${PAGE_SIZE}&page=${page}`);
      for (const entry of entries) {
        if (typeof entry.filename !== 'string' || typeof entry.status !== 'string') refuse(`a file of pull request #${key} with no name or status`);
        all.push({ path: entry.filename, status: entry.status, additions: Number(entry.additions ?? 0), deletions: Number(entry.deletions ?? 0),
          previous: typeof entry.previous_filename === 'string' ? entry.previous_filename : null });
        if (room > 256 && typeof entry.patch === 'string' && entry.patch) {
          const patch = patchOf(all[all.length - 1], entry.patch, Math.min(room, FILE_PATCH_BYTES));
          const size = patch ? utf8Size(patch) + 1 : 0;
          if (patch && size <= room) {
            room -= size;
            patches.push(patch);
          }
        }
      }
      if (entries.length < PAGE_SIZE) break;
    }
    this.db.put<Patches>('patches', key, { items: patches, complete: patches.length === changed && all.length === changed && patches.every(p => !p.partial) });
    return { paths: all.slice(0, PATHS), complete: all.length === changed && all.length <= PATHS };
  }

  // A page or byte boundary can leave records out. Keep that fact beside the result.
  private select<T>(endpoint: string, count: unknown, limit: number, convert: (row: any) => T): Selection<T> {
    if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) return refuse('an invalid count for ' + endpoint);
    const items: T[] = [];
    let room = CONTEXT_BYTES;
    for (let page = 1; items.length < count && items.length < limit; page++) {
      const rows = this.list(this.api + endpoint + '?per_page=' + PAGE_SIZE + '&page=' + page);
      for (const row of rows) {
        const item = convert(row);
        room -= utf8Size(item) + 1;
        if (room < 0 || items.length >= limit) return { items, total: count, complete: false };
        items.push(item);
      }
      if (rows.length < PAGE_SIZE) break;
    }
    return { items, total: count, complete: items.length === count };
  }

  private context(key: string, pull: Pull, detail: any): Context {
    const comments = (inline: boolean) => (row: any): Message => {
      if (!Number.isSafeInteger(row?.id) || row.id < 1 || typeof row.body !== 'string') return refuse('an invalid comment on #' + key);
      const body = text(row.body, COMMENT_BODY);
      const reply = inline && Number.isSafeInteger(row.in_reply_to_id) ? row.in_reply_to_id : null;
      return { id: row.id, author: typeof row.user?.login === 'string' ? row.user.login : null,
        body: body.text, cut: body.cut, url: pull.url + (inline ? '#discussion_r' : '#issuecomment-') + row.id,
        created: instant(row.created_at, 'a comment with no date'),
        thread: inline ? reply ?? row.id : null, reply, review: inline ? row.pull_request_review_id ?? null : null,
        path: inline ? row.path ?? null : null, side: inline ? row.side ?? null : null, line: inline ? row.line ?? null : null,
        original_line: inline ? row.original_line ?? null : null, commit: inline && SHA.test(row.commit_id) ? row.commit_id : null };
    };
    return {
      head: pull.head_sha, updated: pull.updated,
      discussion: this.select('/issues/' + key + '/comments', detail.comments, COMMENTS, comments(false)),
      inline: this.select('/pulls/' + key + '/comments', detail.review_comments, COMMENTS, comments(true)),
      commits: this.select<Revision>('/pulls/' + key + '/commits', detail.commits, COMMITS, row => {
        if (!SHA.test(row?.sha) || typeof row.commit?.message !== 'string') return refuse('an invalid commit on #' + key);
        const message = text(row.commit.message, COMMIT_MESSAGE);
        return { sha: row.sha, author: row.author?.login ?? row.commit.author?.name ?? null,
          message: message.text, cut: message.cut, date: optionalInstant(row.commit.author?.date, 'an invalid commit date') };
      }),
    };
  }

  // Whether an open pull request can merge now: GitHub's verdict, and the checks and statuses of its head commit.
  private readChecks(key: string, pull: Pull, detail: any, began: string): void {
    // Every page of check runs a verdict needs, CHECK_PAGES at most: a failed job on a later page still fails the checks.
    const read: Run[] = [];
    let total = 0;
    let runs_denied = false;
    for (let page = 1; page <= CHECK_PAGES; page++) {
      const url = `${this.api}/commits/${pull.head_sha}/check-runs?per_page=${PAGE_SIZE}${page === 1 ? '' : `&page=${page}`}`;
      const reply = this.http.request({ url, headers: { accept: 'application/vnd.github+json' } });
      // Fine-grained personal tokens may read PRs while GitHub denies the Checks endpoint.
      // Continue with commit statuses only for this specific refusal.
      if (reply.status === 403 && reply.headers['x-ratelimit-remaining'] !== '0' && !reply.headers['retry-after']
          && /^Resource not accessible by (personal access token|integration)$/i.test(String((reply.body as any)?.message))) {
        runs_denied = true;
        break;
      }
      const answer = this.answer(reply, url);
      if (!Array.isArray(answer?.check_runs) || !Number.isInteger(answer.total_count)) refuse(`the check runs of pull request #${key} with no list of runs or count`);
      total = Math.max(total, answer.total_count);
      for (const run of answer.check_runs)
        read.push({ name: String(run.name), status: String(run.status), conclusion: typeof run.conclusion === 'string' ? run.conclusion : null, url: typeof run.html_url === 'string' ? run.html_url : null });
      if (answer.check_runs.length < PAGE_SIZE || read.length >= total) break;
    }
    const failedRun = (run: Run): boolean => run.conclusion !== null && FAILED_RUN.has(run.conclusion);
    const rank = (run: Run): number => failedRun(run) ? 0 : run.status !== 'completed' ? 1 : 2;
    const runs = [...read].sort((a, b) => rank(a) - rank(b) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)).slice(0, RUNS);
    const run_counts = { total: Math.max(total, read.length), read: read.length, failed: read.filter(failedRun).length, pending: read.filter(run => run.status !== 'completed').length };
    const combined = this.read(`${this.api}/commits/${pull.head_sha}/status?per_page=${RUNS}`);
    if (!Array.isArray(combined?.statuses) || typeof combined.state !== 'string' || !Number.isInteger(combined.total_count)) refuse(`the statuses of pull request #${key} with no list of statuses, combined state or count`);
    const statuses: Status[] = combined.statuses.slice(0, RUNS).map((status: any) => ({ context: String(status.context), state: String(status.state), url: typeof status.target_url === 'string' ? status.target_url : null }));
    runs.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    statuses.sort((a, b) => a.context < b.context ? -1 : a.context > b.context ? 1 : 0);
    const now: Omit<Checks, 'since'> = {
      runs_denied, sha: pull.head_sha, mergeable: typeof detail.mergeable === 'boolean' ? detail.mergeable : null,
      mergeable_state: typeof detail.mergeable_state === 'string' ? detail.mergeable_state : null, runs, statuses, run_counts,
      combined: { state: combined.state, total: combined.total_count },
    };
    const before = this.db.getMany<Checks>('checks', [key])[key];
    // The same state as before keeps the instant it was first read, so a read that finds nothing new writes nothing.
    const since = before && JSON.stringify({ ...before, since: undefined }) === JSON.stringify({ ...now, since: undefined }) ? before.since : began;
    this.db.put<Checks>('checks', key, { ...now, since }, { time: since });
  }

  // GitHub says the pull request is gone, or it closed before the history's cutoff: every record of it goes.
  private forget(key: string): void {
    for (const collection of ['pulls', 'reviews', 'paths', 'checks', 'due', 'context', 'patches', 'enriched']) this.db.remove(collection, key);
  }

  private number(value: unknown): number {
    return typeof value === 'number' && NUMBER.test(String(value)) ? value : refuse('a pull request whose number is not a whole number above zero');
  }

  // One pull request as a listing or its detail states it, trusted only in the shape GitHub documents.
  private pull(entry: any): Pull {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) refuse('a pull request that is not an object');
    const number = this.number(entry.number);
    this.spelled(entry.base?.repo?.full_name);
    const url = `${this.web}/pull/${number}`;
    if (entry.html_url !== url) refuse(`pull request #${number} whose html_url is not ${url}`);
    if (typeof entry.title !== 'string' || typeof entry.head?.label !== 'string' || typeof entry.base?.ref !== 'string') refuse(`pull request #${number} with no title or branches`);
    if (!SHA.test(String(entry.head?.sha)) || !SHA.test(String(entry.base?.sha))) refuse(`pull request #${number} with no head or base commit`);
    if (entry.state !== 'open' && entry.state !== 'closed') refuse(`pull request #${number} whose state is neither open nor closed`);
    if (entry.state === 'closed' && !entry.closed_at) refuse(`closed pull request #${number} with no closing time`);
    const description = text(entry.body, BODY);
    return {
      number, title: entry.title.trim(), state: entry.state, draft: entry.draft === true,
      // GitHub lists a pull request whose author's account is gone with no user.
      author: typeof entry.user?.login === 'string' ? entry.user.login : null,
      head: entry.head.label, head_sha: entry.head.sha, base: entry.base.ref, base_sha: entry.base.sha,
      labels: Array.isArray(entry.labels) ? entry.labels.map((label: any) => String(label?.name)) : refuse(`pull request #${number} with labels that are not a list`),
      assignees: logins(entry.assignees, `pull request #${number} with assignees`),
      reviewers: logins(entry.requested_reviewers, `pull request #${number} with requested reviewers`),
      // A team is named as GitHub writes it in a mention: @<organization>/<slug>. A repository's teams are its owner's.
      teams: Array.isArray(entry.requested_teams) ? entry.requested_teams.map((team: any) => `@${this.owner}/${String(team?.slug)}`) : [],
      created: instant(entry.created_at, `pull request #${number} with a created_at`),
      updated: instant(entry.updated_at, `pull request #${number} with an updated_at`),
      closed: optionalInstant(entry.closed_at, `pull request #${number} with a closed_at`),
      merged: optionalInstant(entry.merged_at, `pull request #${number} with a merged_at`),
      url, body: description.text, cut: description.cut,
    };
  }

  // GitHub answers for a repository in any letter case, and names it in its own spelling. An event names the
  // repository as GitHub spells it, and the host matches an event to an import by the exact letters. So an import
  // spelled another way would take no event, and it fails here with the spelling to import.
  private spelled(named: unknown): void {
    if (typeof named !== 'string' || named.toLowerCase() !== this.repository.toLowerCase()) refuse(`a pull request of another repository than ${this.repository}`);
    if (named !== this.repository)
      throw new Error(`GitHub spells this repository ${named}, and this import names ${this.repository}. Remove this import and import github-pulls://${named} instead.`);
  }

  // One page of a listing, trusted only when it is a list of objects.
  private list(url: string): any[] {
    const page = this.read(url);
    if (!Array.isArray(page) || !page.every(entry => !!entry && typeof entry === 'object' && !Array.isArray(entry))) refuse(`something other than a list of objects for ${url}`);
    return page;
  }

  private read(url: string): any {
    const reply = this.http.request({ url, headers: { accept: 'application/vnd.github+json' } });
    if (reply.status === 404) throw new Error(`GitHub answered 404 for ${url}: the repository does not exist, or GITHUB_TOKEN cannot read it.`);
    return this.answer(reply, url);
  }

  // A response's body when its status is 2xx. GitHub answers 403 with no requests left when the token's hourly limit is
  // spent, and says when it resets; that is a wait, not a failure.
  private answer(reply: { status: number; headers: Record<string, string>; body?: unknown }, what: string): any {
    if (reply.status === 403 && reply.headers['retry-after'] && /^\d+$/.test(reply.headers['retry-after']))
      throw new Exhausted(Math.min(86_400, Math.max(1, Number(reply.headers['retry-after']))));
    if (reply.status === 403 && reply.headers['x-ratelimit-remaining'] === '0') {
      const reset = Number(reply.headers['x-ratelimit-reset']) - Date.parse(this.clock.now()) / 1000;
      throw new Exhausted(Math.min(86_400, Math.max(1, Number.isFinite(reset) ? Math.ceil(reset) : 60)));
    }
    if (reply.status === 401) throw new Error('GitHub refused GITHUB_TOKEN (HTTP 401). The token may be revoked or expired. Create a new one and store it with rql connector secret set.');
    if (reply.status === 403) throw new Error(`GitHub refused ${what} (HTTP 403). GITHUB_TOKEN must read the repository's pull requests, checks and commit statuses.`);
    if (reply.status < 200 || reply.status > 299) throw new Error(`GitHub answered HTTP status ${reply.status} for ${what}, so the call fails.`);
    return reply.body;
  }

  // ---- events -----------------------------------------------------------------------------------------------------

  // A webhook request says a pull request, a review of one, or the checks of a commit changed. The answer names the
  // pull requests under the import of the repository the request names. A commit status, and a check of a branch GitHub
  // ties to no pull request, name only a commit: the key commits/<sha> asks fetch to read the checks of every open pull
  // request whose head is that commit. Anything else, the ping GitHub sends when a webhook is made among them, names nothing.
  mapEvent(event: CloudEvent): EventOutcome {
    if (event.type !== 'ai.repoql.webhook' || typeof event.data_base64 !== 'string') return {};
    const headers = JSON.parse(String(event.repoqlheaders ?? '{}')) as Record<string, string>;
    const kind = headers['x-github-event'];
    if (!['pull_request', 'pull_request_review', 'pull_request_review_comment', 'issue_comment', 'check_run', 'check_suite', 'status'].includes(kind)) return {};
    const sent = body(event);
    const [owner, repo, ...more] = String(sent.repository?.full_name ?? '').split('/');
    if (more.length > 0 || !NAME.test(owner ?? '') || !NAME.test(repo ?? '')) return {};
    const commit = (sha: unknown): EventOutcome => SHA.test(String(sha)) ? { keys: [`github-pulls://${owner}/${repo}/commits/${sha}`] } : {};
    if (kind === 'status') return commit(sent.sha);
    if (kind === 'issue_comment') {
      if (!sent.issue?.pull_request || !NUMBER.test(String(sent.issue.number))) return {};
      return { keys: ['github-pulls://' + owner + '/' + repo + '/reviews/' + sent.issue.number] };
    }
    const numbers: unknown[] = kind === 'check_run' ? (sent.check_run?.pull_requests ?? []).map((pull: any) => pull?.number)
      : kind === 'check_suite' ? (sent.check_suite?.pull_requests ?? []).map((pull: any) => pull?.number)
      : [sent.pull_request?.number ?? sent.number];
    // A submitted or dismissed review can share the PR's previous updated_at second.
    const prefix = kind === 'pull_request_review' || kind === 'pull_request_review_comment' ? 'reviews/' : '';
    const keys = numbers.filter(number => NUMBER.test(String(number))).map(number => `github-pulls://${owner}/${repo}/${prefix}${number}`);
    if (keys.length > 0) return { keys };
    // GitHub names no pull request for the checks of a branch in a fork: the commit names them.
    return commit(kind === 'check_run' ? sent.check_run?.head_sha : kind === 'check_suite' ? sent.check_suite?.head_sha : undefined);
  }

  // ---- analyze ----------------------------------------------------------------------------------------------------

  // Everything analyze derives depends on more than one record: what a pull request overlaps, who is waited on, what
  // each area of code has open. So any change derives everything again, and a put of the same value writes nothing.
  async analyze(changes: Changes): Promise<void> {
    this.target();
    if (!changes.full && !['pulls', 'reviews', 'paths', 'checks'].some(collection => this.changed(collection, changes))) return;
    const newest = this.db.query(`SELECT max(value->>'updated') AS latest FROM kv WHERE collection = 'pulls'`)[0].latest;
    const cutoff = newest ? minus(String(newest), HISTORY_DAYS * 24) : '';
    const rollup: Rollup = { open: 0, drafts: 0, ready: 0, blocked: 0, verify: 0, merged: 0, closed: 0, by_blocker: [], waited_on: [], weeks: [] };
    const blockers = new Map<Blocker, number>(), waited = new Map<string, number>(), weeks = new Map<string, { opened: number; merged: number }>();
    const week = (at: string) => weeks.get(weekOf(at)) ?? weeks.set(weekOf(at), { opened: 0, merged: 0 }).get(weekOf(at))!;

    let after: string | undefined;
    do {
      const page = this.db.list<Pull>('pulls', { after, limit: PAGE });
      const keys = page.rows.map(row => row.key);
      const reviews = this.db.getMany<Reviews>('reviews', keys), paths = this.db.getMany<Paths>('paths', keys), checks = this.db.getMany<Checks>('checks', keys);
      const overlaps = this.overlapsOf(keys);
      for (const { key, value: pull } of page.rows) {
        if (pull.created >= cutoff) week(pull.created).opened++;
        if (pull.merged !== null) { rollup.merged++; week(pull.merged).merged++; }
        else if (pull.state === 'closed') rollup.closed++;
        this.db.put<string[]>('links', key, sorted([...(pull.author ? [personPath(pull.author)] : []), ...unique((paths[key]?.paths ?? []).map(change => areaFile(areaOf(change.path))))]));
        if (pull.state !== 'open') { this.db.remove('status', key); continue; }
        const status = this.statusOf(pull, reviews[key], paths[key], checks[key], overlaps.get(pull.number) ?? { total: 0, first: [] });
        this.db.put<PullStatus>('status', key, bounded(status));
        rollup.open++;
        if (pull.draft) rollup.drafts++;
        rollup[status.queue]++;
        for (const blocker of status.blocked) blockers.set(blocker, (blockers.get(blocker) ?? 0) + 1);
        for (const who of status.waiting_on) waited.set(who, (waited.get(who) ?? 0) + 1);
      }
      after = page.next;
    } while (after);
    for (const collection of ['status', 'links'])
      for (const row of this.db.query(`SELECT s.key FROM kv s WHERE s.collection = $1 AND NOT EXISTS (SELECT 1 FROM kv p WHERE p.collection = 'pulls' AND p.key = s.key) ORDER BY s.key`, [collection]))
        this.db.remove(collection, String(row.key));

    this.summarize('people', PEOPLE);
    this.summarize('teams', TEAMS);
    this.summarize('areas', AREAS);
    rollup.by_blocker = BLOCKERS.filter(blocker => blockers.has(blocker)).map(blocker => ({ blocker, pulls: blockers.get(blocker)! }));
    rollup.waited_on = [...waited].map(([who, pulls]) => ({ who, pulls })).sort((a, b) => b.pulls - a.pulls || (a.who < b.who ? -1 : 1)).slice(0, 20);
    rollup.weeks = [...weeks].map(([at, value]) => ({ week: at, ...value })).sort((a, b) => a.week < b.week ? -1 : 1);
    this.db.put<Rollup>('rollup', 'repository', rollup);
  }

  // What these pull requests overlap among the open ones: how many others share a file with each, and the first
  // OVERLAPS of them, each with the first OVERLAP_PATHS of the files shared.
  private overlapsOf(keys: string[]): Map<number, { total: number; first: Overlap[] }> {
    const found = new Map<number, { total: number; first: Overlap[] }>();
    const rows = this.db.query(`
      WITH changed AS (
        SELECT CAST(p.key AS BIGINT) AS number, p.value->>'title' AS title, unnest(CAST(json_extract_string(c.value, '$.paths[*].path') AS VARCHAR[])) AS path
        FROM kv p JOIN kv c ON c.collection = 'paths' AND c.key = p.key
        WHERE p.collection = 'pulls' AND (p.value->>'state') = 'open'),
      pairs AS (
        SELECT a.number, b.number AS other, any_value(b.title) AS title, count(*) AS shared, list(a.path ORDER BY a.path)[1:${OVERLAP_PATHS}] AS paths
        FROM changed a JOIN changed b ON b.path = a.path AND b.number <> a.number
        WHERE list_contains($1::JSON::VARCHAR[], CAST(a.number AS VARCHAR)) GROUP BY a.number, b.number)
      SELECT number, count(*) AS total, to_json(list({'number': other, 'title': title, 'paths': paths, 'shared': shared} ORDER BY other)[1:${OVERLAPS}])::VARCHAR AS first
      FROM pairs GROUP BY number ORDER BY number`, [keys]);
    for (const row of rows) found.set(Number(row.number), { total: Number(row.total), first: JSON.parse(String(row.first)) });
    return found;
  }

  // Makes a collection of parents hold what one query of `key` and `value` counts, and nothing else. Every parent is
  // counted, not only those of what changed, because a pull request that moved has left a parent no changed row names.
  private summarize<T>(collection: string, sql: string): void {
    const parents = new Set<string>();
    let after = '';
    for (;;) {
      const rows = this.db.query(`SELECT key, value::VARCHAR AS value FROM (${sql}) WHERE key > $1 ORDER BY key LIMIT ${SUMMARIES}`, [after]);
      for (const row of rows) {
        parents.add(String(row.key));
        this.db.put<T>(collection, String(row.key), JSON.parse(String(row.value)) as T);
      }
      if (rows.length < SUMMARIES) break;
      after = String(rows[rows.length - 1].key);
    }
    let held: string | undefined;
    do {
      const page = this.db.list(collection, { after: held });
      for (const row of page.rows) if (!parents.has(row.key)) this.db.remove(collection, row.key);
      held = page.next;
    } while (held);
  }

  // What blocks one open pull request, who it waits on, and what happens next. Each blocker is a state GitHub reports;
  // none is a judgment. The concept BlockedNamesWhatStopsAMerge states the rules.
  private statusOf(pull: Pull, given: Reviews | undefined, changed: Paths | undefined, now: Checks | undefined, overlaps: { total: number; first: Overlap[] }): PullStatus {
    // Each reviewer's decision, from their whole history: fetch keeps it apart from the bounded list of reviews.
    const decisions = new Map<string, Review>();
    for (const review of given?.decisions ?? []) decisions.set(review.reviewer!, review);
    const requested = [...pull.reviewers, ...pull.teams];
    const approvals = sorted([...decisions.values()].filter(review => review.state === 'APPROVED').map(review => review.reviewer!));
    // A reviewer who requested changes and is asked to review again is waited on to review, not the author to change.
    const asking = sorted([...decisions.values()].filter(review => review.state === 'CHANGES_REQUESTED' && !pull.reviewers.includes(review.reviewer!)).map(review => review.reviewer!));
    const stale = sorted([...decisions.values()].filter(review => review.state === 'APPROVED' && review.commit !== null && review.commit !== pull.head_sha).map(review => review.reviewer!));

    const current = now?.sha === pull.head_sha ? now : undefined;
    // GitHub's combined state covers every status, the list only the first page of them: a status the list leaves out
    // still fails or holds the result, and a list that is not whole never reads as passing.
    const unlisted = current !== undefined && current.combined.total > current.statuses.length;
    // The record keeps RUNS check runs, the failed and unfinished first; its counts say how many more there are, and
    // how many GitHub lists that the read never reached.
    const counts = current?.run_counts;
    const failedRuns = (current?.runs ?? []).filter(run => run.conclusion !== null && FAILED_RUN.has(run.conclusion)).map(run => run.name);
    const pendingRuns = (current?.runs ?? []).filter(run => run.status !== 'completed').map(run => run.name);
    const failing = sorted([...failedRuns,
      ...(counts && counts.failed > failedRuns.length ? [`(${counts.failed - failedRuns.length} more failed check runs)`] : []),
      ...(current?.statuses ?? []).filter(status => FAILED_STATUS.has(status.state)).map(status => status.context),
      ...(unlisted && FAILED_STATUS.has(current!.combined.state) && !current!.statuses.some(status => FAILED_STATUS.has(status.state)) ? ['(a status beyond the first ' + RUNS + ')'] : [])]);
    const pending = sorted([...pendingRuns,
      ...(counts && counts.pending > pendingRuns.length ? [`(${counts.pending - pendingRuns.length} more unfinished check runs)`] : []),
      ...(current?.statuses ?? []).filter(status => status.state === 'pending').map(status => status.context),
      ...(unlisted && current!.combined.state === 'pending' && !current!.statuses.some(status => status.state === 'pending') ? ['(a status beyond the first ' + RUNS + ')'] : [])]);
    const unread = counts ? counts.total - counts.read : 0;
    const any = (counts?.total ?? 0) + (current?.combined.total ?? 0) > 0;
    const incomplete = !current || current.runs_denied || unread > 0
      || current.runs.some(run => run.status === 'completed' && !PASSED_RUN.has(run.conclusion ?? '') && !FAILED_RUN.has(run.conclusion ?? ''))
      || current.statuses.some(status => !['success', 'pending', 'error', 'failure'].includes(status.state));
    const ci = failing.length > 0 ? 'failing' : pending.length > 0 ? 'pending' : incomplete ? 'incomplete' : any ? 'passing' : 'none';
    const state = current?.mergeable_state ?? null;

    // A blocker is only what GitHub's own verdict establishes. Which checks and reviews the base branch requires is not
    // in what the API returns, so a failing check or a requested review blocks nothing by itself: under GitHub's
    // verdict blocked, they are the candidates for what the protection is waiting for.
    const blocked: Blocker[] = [];
    if (pull.draft || state === 'draft') blocked.push('draft');
    if (state === 'dirty' || current?.mergeable === false) blocked.push('conflicts');
    if (state === 'behind') blocked.push('behind');
    if (state === 'blocked') blocked.push('protected');
    // A conflict-free merge, green CI and permission to merge are three different facts.
    const queue = blocked.length ? 'blocked'
      : state === 'clean' && current?.mergeable === true && (ci === 'passing' || ci === 'none') && asking.length === 0
        ? 'ready' : 'verify';
    const candidates: Candidate[] = [];
    if (blocked.includes('protected')) {
      if (failing.length > 0) candidates.push('failing_checks');
      if (pending.length > 0) candidates.push('pending_checks');
      if (asking.length > 0) candidates.push('changes_requested');
      if (requested.length > 0) candidates.push('review_requested');
      if (approvals.length === 0) candidates.push('no_approval');
    }

    const owed: string[] = [];
    if (blocked.includes('draft')) owed.push('mark ready for review');
    if (blocked.includes('conflicts')) owed.push('resolve merge conflicts');
    if (blocked.includes('behind')) owed.push(`update from ${pull.base}`);
    if (asking.length > 0) owed.push(`address feedback from ${and(asking)}`);
    const waiting_on = unique([...(owed.length > 0 && pull.author ? [pull.author] : []), ...requested]);
    const next: string[] = [];
    if (owed.length) next.push(`${pull.author ?? 'Author'} to ${and(owed)}`);
    if (requested.length) next.push(`Review requested from ${and(requested)}`);
    if (failing.length) next.push(`Check ${and(failing)}`);
    if (pending.length) next.push(`Await ${and(pending)}`);
    if (ci === 'incomplete') next.push('Verify missing checks on GitHub');
    if (blocked.includes('protected')) next.push(`Check the rules on ${pull.base}`);
    if (queue === 'verify' && (!state || state === 'unknown' || current?.mergeable === null))
      next.push('Wait for GitHub to compute mergeability');
    if (queue === 'verify' && !next.length) next.push('Verify merge requirements on GitHub');
    if (queue === 'ready') next.push('Confirm the head and merge rules on GitHub');

    return {
      head: pull.head_sha, updated: pull.updated, checked: current?.since ?? null,
      queue, blocked, candidates, waiting_on, next: next.join('. '),
      review: asking.length > 0 ? 'changes_requested' : approvals.length > 0 ? 'approved' : requested.length > 0 ? 'review_requested' : 'none',
      approvals, changes_requested: asking, stale_approvals: stale, ci, failing: unique(failing), pending: unique(pending),
      overlapping_total: overlaps.total, overlaps: overlaps.first,
      areas: unique((changed?.paths ?? []).map(change => areaOf(change.path))).sort(),
    };
  }

  private changed(collection: string, { since, until }: Changes): boolean {
    const page = this.db.changes(collection, { since, until, limit: 1 });
    return page.changed.length > 0 || page.removed.length > 0;
  }

  // ---- render -----------------------------------------------------------------------------------------------------

  // One call: the file of each pull request any of whose records changed, each person, team and area that changed,
  // then the overview and the two indexes, which a render always writes and the host leaves alone when they read the same.
  async render(changes: Changes): Promise<void> {
    this.target();
    const pullKeys = new Set<string>(), gone = new Set<string>();
    for (const collection of ['pulls', 'reviews', 'paths', 'checks', 'status', 'links', 'context', 'patches'])
      this.eachChange(collection, changes, page => {
        for (const row of page.changed) pullKeys.add(row.key);
        if (collection === 'pulls') for (const key of page.removed) gone.add(key);
        else for (const key of page.removed) pullKeys.add(key);
      });
    const defaultBranch = this.defaultBranch();
    const keys = [...pullKeys].filter(key => !gone.has(key));
    // A page of patches can be much larger than a page of titles.
    for (let index = 0; index < keys.length; index += DUE_PAGE) {
      const slice = keys.slice(index, index + DUE_PAGE);
      const contexts = this.db.getMany<Context>('context', slice), patches = this.db.getMany<Patches>('patches', slice);
      const pulls = this.db.getMany<Pull>('pulls', slice), reviews = this.db.getMany<Reviews>('reviews', slice);
      const paths = this.db.getMany<Paths>('paths', slice), checks = this.db.getMany<Checks>('checks', slice), statuses = this.db.getMany<PullStatus>('status', slice);
      for (const key of slice) {
        const pull = pulls[key];
        if (pull === undefined) continue;
        const path = pullPath(key);
        // A new head may be visible before analysis catches up. Hide the old verdict.
        const status = statuses[key];
        const current = status && pull.state === 'open' && status.head === pull.head_sha
          && status.updated === pull.updated && status.checked === checks[key]?.since ? status : undefined;
        try {
          this.files.write(path, this.pullObject(pull, reviews[key], paths[key], checks[key], current, defaultBranch, contexts[key], patches[key]), { origin: pull.url, time: pull.updated });
          if (pull.body) this.files.write(descriptionPath(key), this.descriptionFile(pull), { origin: pull.url, time: pull.updated });
          else this.files.remove(descriptionPath(key));
        }
        catch (error) { this.files.fail(path, String(error)); }
      }
    }
    for (const key of gone) { this.files.remove(pullPath(key)); this.files.remove(descriptionPath(key)); }

    this.eachChange<Person>('people', changes, page => {
      for (const row of page.changed) this.files.write(personPath(row.key), this.personObject(row.value), { origin: this.search(`involves:${row.key}`) });
      for (const key of page.removed) this.files.remove(personPath(key));
    });
    this.eachChange<Team>('teams', changes, page => {
      for (const row of page.changed) this.files.write(teamPath(row.value.team), this.teamObject(row.value), { origin: this.search(`team-review-requested:${row.value.team.slice(1)}`) });
      for (const key of page.removed) this.files.remove(`teams/${key}.rqlobject`);
    });
    this.eachChange<Area>('areas', changes, page => {
      for (const row of page.changed) this.files.write(areaFile(row.key), this.areaObject(row.value), { origin: `${this.web}/pulls` });
      for (const key of page.removed) this.files.remove(areaFile(key));
    });
    this.indexes();
    this.teach();
  }

  private eachChange<T>(collection: string, { since, until }: Changes, each: (page: ChangePage<T>) => void): void {
    let after: string | undefined;
    do {
      const page = this.db.changes<T>(collection, { since, until, after, limit: PAGE });
      each(page);
      after = page.next;
    } while (after);
  }

  private defaultBranch(): string | null {
    return this.db.getMany<{ default_branch: string }>('state', ['repo']).repo?.default_branch ?? null;
  }

  // A search of the repository's pull requests at GitHub, the page a person opens for the same list.
  private search(query: string): string {
    return `${this.web}/pulls?q=${encodeURIComponent(`is:pr is:open ${query}`).replace(/%20/g, '+')}`;
  }

  // A file of the repository, at the commit the pull request shows it at.
  private blob(commit: string, path: string): string {
    return `${this.web}/blob/${commit}/${path.split('/').map(encodeURIComponent).join('/')}`;
  }

  // The issues a pull request closes when it merges: GitHub reads a closing keyword in its description, such as
  // "Fixes #5", only on a pull request into the default branch. A keyword in the title closes nothing, so it is not read.
  private closes(pull: Pull, defaultBranch: string | null): string[] {
    if (defaultBranch === null || pull.base !== defaultBranch) return [];
    const found: string[] = [];
    const keyword = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+(?:(#\d+)|([A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*)#(\d+)|https:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*)\/issues\/(\d+))/gi;
    for (const match of pull.body.matchAll(keyword)) {
      if (match[1]) found.push(`${this.web}/issues/${match[1].slice(1)}`);
      else if (match[2]) found.push(`https://github.com/${match[2]}/issues/${match[3]}`);
      else found.push(`https://github.com/${match[4]}/issues/${match[5]}`);
    }
    return unique(found);
  }

  // One pull request as an RQL object: its facts as properties; what blocks it, who it waits on, its reviews, its
  // checks, comments, commits, patches, files and overlaps as nodes; the issues it closes, its author and its areas as
  // references; and what analyze judged of it as annotations. Its description is Markdown beside it, which the object
  // refers to.
  private pullObject(pull: Pull, given: Reviews | undefined, changed: Paths | undefined, now: Checks | undefined, status: PullStatus | undefined, defaultBranch: string | null, context?: Context, patches?: Patches) {
    // An interrupted fetch may have listed a new head without fetching its files.
    if (context?.head !== pull.head_sha || context?.updated !== pull.updated) {
      context = undefined; patches = undefined;
      given = undefined; changed = undefined;
    }
    const state = pull.merged !== null ? 'merged' : pull.state === 'closed' ? 'closed' : pull.draft ? 'draft' : 'open';
    const closes = this.closes(pull, defaultBranch);
    const files = changed?.paths ?? [];
    const areas = unique(files.map(change => areaOf(change.path))).sort();
    const commit = pull.merged !== null && pull.merge_sha ? pull.merge_sha : pull.head_sha;
    const current = now?.sha === pull.head_sha ? now : undefined;
    const where = areas.length === 0 ? '' : ` in ${and(areas.slice(0, 3))}${areas.length > 3 ? ` and ${areas.length - 3} more areas` : ''}`;
    const size = pull.changed_files === undefined ? '' : `, changing ${pull.changed_files} file${pull.changed_files === 1 ? '' : 's'}${where}`;
    const verdict = state === 'merged' ? `merged into ${pull.base} by ${pull.merged_by ?? 'someone'} at ${pull.merged}${size}`
      : state === 'closed' ? `closed without merging at ${pull.closed}${size}`
      : status === undefined ? `${state}, not yet analyzed${size}`
      : `${status.queue === 'verify' ? `${state}, verify on GitHub` : status.queue === 'ready' ? `${state}, merge candidate` : `${state}, blocked on ${and(status.blocked.map(blocker => BLOCKER_WORDS[blocker]))}`}${size}`;

    let object = rqlObject('pull_request', `#${pull.number} ${line(pull.title) || '(no title)'}`)
      .withProperties(facts([
        ['repository', this.repository], ['number', pull.number], ['title', pull.title], ['state', state], ['author', pull.author],
        ['head', pull.head], ['base', pull.base], ['head_sha', pull.head_sha], ['labels', pull.labels], ['assignees', pull.assignees],
        ['reviewers', [...pull.reviewers, ...pull.teams]], ['base_sha', pull.base_sha],
        ['patches_complete', patches?.complete], ['commits_complete', context?.commits.complete],
        ['comments_complete', context?.discussion.complete], ['inline_complete', context?.inline.complete],
        ['queue', status?.queue], ['files_complete', changed?.complete], ['check_runs_denied', current?.runs_denied],
        ['blocked', status?.blocked], ['candidates', status?.candidates], ['waiting_on', status?.waiting_on], ['next', status?.next], ['review', status?.review],
        ['approvals', status?.approvals], ['changes_requested', status?.changes_requested], ['ci', status?.ci], ['failing', status?.failing],
        ['mergeable', current?.mergeable_state ?? (state === 'open' || state === 'draft' ? null : undefined)], ['status_since', current?.since],
        ['overlaps_total', status?.overlapping_total], ['closes', closes],
        ['areas', areas], ['paths', files.map(change => change.path)], ['changed_files', pull.changed_files], ['additions', pull.additions], ['deletions', pull.deletions],
        ['opened', pull.created], ['updated', pull.updated], ['merged', pull.merged ?? undefined], ['merged_by', pull.merged !== null ? pull.merged_by ?? null : undefined],
        ['closed', pull.closed ?? undefined], ['description_cut', pull.cut || undefined], ['url', pull.url],
      ]))
      .withReference(pull.url)
      .withReferences(closes);
    if (pull.body) object = object.withFileReference(descriptionPath(pull.number));
    // A parent analyze has yet to count has no file to refer to. The links record brings this file back once it has one.
    if (pull.author && this.db.get('people', pull.author) !== undefined) object = object.withFileReference(personPath(pull.author));
    for (const area of Object.keys(this.db.getMany('areas', areas)).sort()) object = object.withFileReference(areaFile(area));

    // What blocks it, each blocker a node judged blocked; under protected, what the protection may be waiting for.
    if (status !== undefined) {
      object = object.withChildNode('blocked', 'blockers', status.blocked.length === 0 ? 'No confirmed blocker' : `Blocked on ${and(status.blocked.map(blocker => BLOCKER_WORDS[blocker]))}`, node =>
        node.withProperties({ blocked: status.blocked, candidates: status.candidates })
          .withContent(current ? `GitHub's mergeable state is ${current.mergeable_state ?? 'not yet computed'}, as read at ${current.since} and unchanged since.` : "GitHub's mergeable state has not been read yet.")
          .withChildNodes(status.blocked, (part, blocker) => {
            const candidates = blocker === 'protected' && status.candidates.length > 0
              ? ` It may be waiting for ${and(status.candidates.map(candidate => CANDIDATE_WORDS[candidate]))}: the API does not say which rule.` : '';
            return part.withKey(`blk-${blocker}`).withKind('blocker').withHeadline(`${blocker}: ${BLOCKER_WORDS[blocker]}`)
              .withProperties(blocker === 'protected' ? { blocker, candidates: status.candidates } : { blocker })
              .withAnnotation('warning', `Blocked on ${BLOCKER_WORDS[blocker]}.${candidates}`,
                { rule: 'github-pulls.blocked', details: blocker === 'protected' ? { blocker, candidates: status.candidates } : { blocker } });
          }));
      // Who must act next, each judged waited on, with why.
      object = object.withChildNode('next', 'next', status.waiting_on.length === 0 ? 'Next step' : `Follow up with ${and(status.waiting_on)}`, node =>
        node.withContent(`${status.next}.`)
          .withChildNodes(status.waiting_on, (part, who) => {
            const why = who === pull.author ? 'author' : 'review';
            return part.withKey(waitedKey(who)).withKind('waited_on').withHeadline(`${who}, ${why === 'author' ? 'the author, to act' : 'to review'}`)
              .withProperties({ who, why })
              .withReference(profile(who))
              .withFileReference(who.startsWith('@') ? teamPath(who) : personPath(who))
              .withAnnotation('info', why === 'author' ? `Waiting on ${who}, its author, to act.` : `Waiting on ${who} to review.`, { rule: 'github-pulls.waiting-on', details: { who, why } });
          }));
      for (const reviewer of status.stale_approvals)
        object = object.withAnnotation('info', `${reviewer} approved an earlier commit than the head.`, { rule: 'github-pulls.stale-approval', details: { reviewer } });
    }

    // Its reviews, the newest first as GitHub lists them.
    const reviews = given?.reviews ?? [];
    const requested = [...pull.reviewers, ...pull.teams];
    object = object.withChildNode('reviews', 'reviews', given === undefined ? 'Awaiting reviews from GitHub' : reviews.length === 0 ? 'No review has been given' : (given?.total ?? 0) > reviews.length ? `The newest ${reviews.length} of ${given!.total} reviews` : plural(reviews.length, 'review'), node => {
      const asked = requested.length > 0 ? node.withContent(`Review requested of ${and(requested)}.`).withProperties({ requested }) : node;
      return asked.withChildNodes(reviews, (part, review) => {
        const on = review.commit === null ? '' : review.commit === pull.head_sha ? ' on the head commit' : ` on ${review.commit.slice(0, 7)}, an earlier commit`;
        const built = part.withKey(`rev-${review.id}`).withKind('review')
          .withHeadline(`${review.reviewer ?? 'a deleted account'} ${review.state.toLowerCase().replace(/_/g, ' ')}${review.submitted ? ` at ${review.submitted}` : ''}${on}`)
          .withProperties(facts([['reviewer', review.reviewer], ['state', review.state], ['submitted', review.submitted], ['commit', review.commit], ['on_head', review.commit === null ? null : review.commit === pull.head_sha]]));
        const said = review.body ? built.withContent(review.body) : built;
        return review.url && isWeb(review.url) ? said.withReference(canonicalAddress(review.url)) : said;
      });
    });

    const fileKeys = new Map(files.map((change, index) => [change.path, 'file-' + (index + 1)]));
    if (context) {
      const label = (selection: Selection<unknown>, noun: string) => selection.complete
        ? plural(selection.total, noun) : selection.items.length + ' of ' + plural(selection.total, noun) + ' indexed';
      const { discussion, inline, commits } = context;
      object = object.withChildNode('commits', 'commits', label(commits, 'commit'), node =>
        node.withChildNodes(commits.items, (part, revision) => {
          const url = this.web + '/commit/' + revision.sha;
          return part.withKey('commit-' + revision.sha).withKind('commit')
            .withHeadline(revision.sha.slice(0, 8) + ' ' + line(revision.message.split('\n')[0]))
            .withContent(revision.message + (revision.cut ? '\n…' : ''))
            .withProperties({ ...revision, url }).withReference(url);
        }));
      const commentNode = (part: RqlObjectNode, comment: Message) => {
        const author = comment.author ?? 'Deleted author';
        const section = comment.thread ? 'threads' : 'discussion';
        let item = part.withKey(section + '-' + comment.id).withKind('comment')
          .withHeadline(author + (comment.reply ? ' replied' : ' commented') + ' at ' + comment.created)
          .withContent(comment.body + (comment.cut ? '\n…' : '')).withProperties({ ...comment }).withReference(comment.url);
        if (comment.review && reviews.some(r => r.id === comment.review)) item = item.withRelationship('REFERS_TO', 'rev-' + comment.review);
        if (comment.reply && inline.items.some(c => c.id === comment.reply)) item = item.withRelationship('REFERS_TO', 'threads-' + comment.reply);
        return item;
      };
      if (discussion.total || discussion.items.length)
        object = object.withChildNode('discussion', 'discussion', label(discussion, 'comment'), node =>
          node.withChildNodes(discussion.items, commentNode));
      if (inline.total || inline.items.length) {
        // Keep replies together even when two conversations are interleaved or a root comment was deleted.
        const threads = new Map<number, Message[]>();
        for (const comment of inline.items) {
          const id = comment.thread ?? comment.id;
          if (!threads.has(id)) threads.set(id, []);
          threads.get(id)!.push(comment);
        }
        object = object.withChildNode('threads', 'threads', label(inline, 'inline comment'), node =>
          node.withChildNodes(threads, (part, [id, messages]) => {
            const root = messages.find(m => m.id === id) ?? messages[0];
            const location = line(root.path ?? 'File') + (root.line ? '#' + root.line : '');
            const file = root.path ? fileKeys.get(root.path) : undefined;
            const thread = part.withKey('thread-' + id).withKind('thread').withHeadline(location)
              .withProperties({ thread: id, path: root.path, line: root.line }).withChildNodes(messages, commentNode);
            return file ? thread.withRelationship('REFERS_TO', file) : thread;
          }));
      }
    }
    const patchLabel = !patches ? '' : (patches.items.length === 1 ? '1 patch' : patches.items.length + ' patches')
      + (patches.complete ? '' : ' · partial or unavailable');
    if (patches) {
      const items = patches.items;
      object = object.withChildNode('diff', 'diff', patchLabel, node =>
        node.withChildNodes(items, (part, patch, index) => {
          const file = fileKeys.get(patch.path);
          const diff = part.withKey('patch-' + (index + 1)).withKind('patch')
            .withHeadline(line(patch.path) + (patch.partial ? ' · partial' : '')).withContent(patch.body)
            .withProperties({ ...patch })
            .withReference(pull.url + '/files');
          return file ? diff.withRelationship('REFERS_TO', file) : diff;
        }));
    }

    // The checks and statuses of the head commit, as GitHub reported them at status_since.
    if (current) {
      const counts = current.run_counts;
      const failing = status?.failing ?? [];
      object = object.withChildNode('checks', 'checks', `Checks of ${current.sha.slice(0, 7)}: ${status?.ci ?? 'not yet analyzed'}`, node => {
        const notes = [
          `As GitHub reported them at ${current.since}.`,
          ...(counts.read < counts.total ? [`GitHub lists ${counts.total} check runs of this commit; the import read the first ${counts.read}, so the checks are incomplete and never read as passing.`] : []),
          ...(counts.read > current.runs.length ? [`The ${current.runs.length} runs here are the failed and unfinished first, of ${counts.read} read: ${counts.failed} failed and ${counts.pending} unfinished in all.`] : []),
          ...(current.combined.total > current.statuses.length ? [`GitHub's combined state of all ${current.combined.total} statuses is ${current.combined.state}.`] : []),
          ...(current.runs_denied ? ['GitHub denied access to check runs. Verify CI on the pull request or use a token with Checks read access.'] : []),
          ...(!current.runs_denied && current.runs.length + current.statuses.length === 0 ? ['No check runs or statuses.'] : []),
        ];
        let checks = node.withContent(notes.join(' ')).withProperties(facts([['sha', current.sha], ['ci', status?.ci], ['failing', status?.failing], ['pending', status?.pending], ['since', current.since],
          ['runs_total', counts.total], ['runs_read', counts.read]]));
        if (status && (status.ci === 'failing' || status.ci === 'incomplete'))
          checks = checks.withAnnotation('warning', status.ci === 'failing' ? `Failing: ${failing.join(', ')}.` : 'The checks are incomplete, so they never read as passing.', { rule: 'github-pulls.ci', details: { ci: status.ci } });
        return checks
          .withChildNodes(current.runs, (part, run, index) => {
            const built = part.withKey(`run-${index + 1}`).withKind('check_run').withHeadline(`${line(run.name) || '(no name)'}: ${run.status === 'completed' ? run.conclusion ?? 'completed' : run.status}`)
              .withProperties(facts([['check', run.name], ['status', run.status], ['conclusion', run.conclusion]]));
            const linked = run.url && isWeb(run.url) ? built.withReference(canonicalAddress(run.url)) : built;
            return run.conclusion !== null && FAILED_RUN.has(run.conclusion) ? linked.withAnnotation('warning', `${run.name} ${run.conclusion}.`, { rule: 'github-pulls.failing-check', details: { check: run.name } }) : linked;
          })
          .withChildNodes(current.statuses, (part, commitStatus, index) => {
            const built = part.withKey(`st-${index + 1}`).withKind('commit_status').withHeadline(`${line(commitStatus.context) || '(no context)'}: ${commitStatus.state}`)
              .withProperties({ check: commitStatus.context, state: commitStatus.state });
            const linked = commitStatus.url && isWeb(commitStatus.url) ? built.withReference(canonicalAddress(commitStatus.url)) : built;
            return FAILED_STATUS.has(commitStatus.state) ? linked.withAnnotation('warning', `${commitStatus.context} ${commitStatus.state}.`, { rule: 'github-pulls.failing-check', details: { check: commitStatus.context } }) : linked;
          });
      });
    }

    // The files it changes, each linked to the code at the pull request's commit, or at the base for a removed file.
    if (changed !== undefined) {
      const count = pull.changed_files ?? files.length;
      object = object.withChildNode('files', 'files', `${plural(count, 'file')}, +${pull.additions ?? 0} −${pull.deletions ?? 0}${areas.length > 0 ? `, in ${and(areas)}` : ''}${changed.complete ? '' : `; the first ${files.length} are listed`}`, node =>
        node.withContent(`Each links to the file at ${commit.slice(0, 7)}${pull.merged !== null && pull.merge_sha ? ', the merge commit' : ', the head commit'}.`)
          .withProperties({ commit, complete: changed.complete })
          .withChildNodes(files, (part, change, index) => {
            const at = change.status === 'removed' ? this.blob(pull.base_sha, change.path) : this.blob(commit, change.path);
            return part.withKey(`file-${index + 1}`).withKind('file').withHeadline(`${change.status} ${line(change.path)} +${change.additions} −${change.deletions}`)
              .withProperties(facts([['path', change.path], ['change', change.status], ['additions', change.additions], ['deletions', change.deletions], ['previous', change.previous], ['area', areaOf(change.path)], ['code', at]]))
              .withReference(at);
          }));
    }

    // The first of the other open pull requests that change the same files, each judged an overlap.
    if (status !== undefined && status.overlapping_total > 0) {
      const rest = status.overlapping_total - status.overlaps.length;
      object = object.withChildNode('overlaps', 'overlaps', `Changes the same files as ${plural(status.overlapping_total, 'other open pull request')}`, node => {
        const said = node.withContent('Whichever merges second may conflict.' +
          (rest > 0 ? ` ${plural(rest, 'more open pull request')} overlap: the overlaps column of github_pulls_pulls names every one.` : ''));
        return said.withChildNodes(status.overlaps, (part, overlap) => {
          const more = overlap.shared - overlap.paths.length;
          return part.withKey(`pr-${overlap.number}`).withKind('overlap').withHeadline(`#${overlap.number} ${line(overlap.title) || '(no title)'}`)
            .withContent(`Shares ${and([...overlap.paths, ...(more > 0 ? [`${more} more shared file${more === 1 ? '' : 's'}`] : [])])}.`)
            .withProperties({ number: overlap.number, shared: overlap.shared, paths: overlap.paths })
            .withReference(`${this.web}/pull/${overlap.number}`)
            .withFileReference(pullPath(overlap.number))
            .withAnnotation('info', `#${overlap.number} changes ${plural(overlap.shared, 'file')} this one does; whichever merges second may conflict.`, { rule: 'github-pulls.overlap', details: { number: overlap.number, shared: overlap.shared } });
        });
      });
    }

    // One read tells its state, who it waits on and its key facts; the description is its own file.
    const content = [
      `${verdict[0].toUpperCase()}${verdict.slice(1)}.${status ? ` ${markdown.inline(status.next)}.` : ''}`,
      '',
      `- Pull request: ${pull.url}`,
      `- Author: ${pull.author === null ? 'an account that no longer exists' : person(pull.author)}`,
      `- Branches: ${markdown.inline(pull.head)} into ${markdown.inline(pull.base)}`,
      ...(closes.length > 0 ? [`- Closes: ${closes.map(url => markdown.link(url.replace(/^https:\/\/github\.com\//, '').replace('/issues/', '#'), url)).join(', ')}`] : []),
      ...(pull.labels.length > 0 ? [`- Labels: ${and(pull.labels.map(label => markdown.inline(label)))}`] : []),
      ...(pull.assignees.length > 0 ? [`- Assigned to ${and(pull.assignees.map(person))}`] : []),
      `- Opened ${pull.created}, last activity ${pull.updated}`,
      `- Description: ${pull.body ? `${descriptionPath(pull.number)}${pull.cut ? `, first ${BODY} characters` : ''}` : 'none'}`,
    ].join('\n');
    // What search matches it on, and what a result shows: its state, who must act, and the nodes worth fetching.
    const structure = [
      `${state} pull request · ${status ? (status.queue === 'verify' ? 'verify on GitHub' : status.queue === 'ready' ? 'merge candidate' : `blocked on ${status.blocked.join(', ')}`) : verdict}${status ? ` · ci ${status.ci} · ${REVIEW_WORDS[status.review]}` : ''}`,
      `by ${pull.author ?? 'a deleted account'} · ${pull.head} into ${pull.base}${pull.changed_files === undefined ? '' : ` · ${plural(pull.changed_files, 'file')}${where}`} · last activity ${pull.updated}`,
      ...(status ? [`next — ${status.next}`] : []),
      ...(status && status.candidates.length > 0 ? [`blocked — protected; it may be waiting for ${status.candidates.join(', ')}`] : []),
      ...(closes.length > 0 ? [`closes ${closes.join(', ')}`] : []),
      ...(status && status.failing.length > 0 ? [`checks — failing: ${status.failing.join(', ')}`] : []),
      ...(status && status.overlapping_total > 0 ? [`overlaps — ${status.overlaps.map(overlap => `#${overlap.number}`).join(', ')}${status.overlapping_total > status.overlaps.length ? `, and ${status.overlapping_total - status.overlaps.length} more` : ''}`] : []),
      `reviews — ${given === undefined ? 'awaiting details' : reviews.length === 0 ? 'none given' : plural(given?.total ?? reviews.length, 'review')}${status && status.approvals.length > 0 ? `, approved by ${and(status.approvals)}` : ''}`,
      ...(context ? [`commits — ${context.commits.total} · discussion — ${context.discussion.total} · threads — ${plural(context.inline.total, 'inline comment')}`] : []),
      ...(patches ? [`diff — ${patchLabel}`] : []),
      ...(files.length > 0 ? [`files — ${files.slice(0, 5).map(change => change.path).join(', ')}${files.length > 5 ? `, and ${files.length - 5} more` : ''}`] : []),
    ].join('\n');
    return object.withMarkdown(content).withStructure(structure);
  }

  // A pull request's description, as GitHub holds it, cut at BODY characters.
  private descriptionFile(pull: Pull): string {
    return `# #${pull.number} ${markdown.inline(pull.title)}: description\n\n${markdown.text(pull.body)}\n` +
      `${pull.cut ? `\n(The description goes on at GitHub: the import keeps its first ${BODY.toLocaleString('en-US')} characters.)\n` : ''}` +
      `\nThe pull request: ${markdown.link(`#${pull.number}`, pull.url)}, and its object [${pullPath(pull.number)}](../${pull.number}.rqlobject).\n`;
  }

  // A person, a team and an area hold what they are and how much they have. The pull requests refer to them, and a view
  // answers the full list.
  private personObject(value: Person) {
    return rqlObject('person', value.login)
      .withProperties({ repository: this.repository, ...value })
      .withReference(profile(value.login))
      .withContent(`${value.login} in ${this.repository}: ${plural(value.to_review, 'pull request')} waiting on their review, ${value.to_act} of theirs waiting on them, ${value.pulls_open} open, ${value.pulls_merged} merged in the last ${HISTORY_DAYS} days.`)
      .withStructure([
        `person ${value.login} · ${value.to_review} to review · ${value.to_act} waiting on them · ${value.pulls_open} open · ${value.pulls_merged} merged recently`,
        `waiting on them — SELECT * FROM github_pulls_waiting_on('${value.login}')`,
        `theirs — SELECT * FROM github_pulls_by_author('${value.login}')`,
      ].join('\n'));
  }

  private teamObject(value: Team) {
    return rqlObject('team', value.team)
      .withProperties({ repository: this.repository, ...value })
      .withReference(profile(value.team))
      .withContent(`${value.team} in ${this.repository}: ${plural(value.to_review, 'pull request')} waiting on the team's review.`)
      .withStructure([
        `team ${value.team} · ${value.to_review} waiting on its review`,
        `waiting on it — SELECT * FROM github_pulls_waiting_on('${value.team}')`,
      ].join('\n'));
  }

  private areaObject(value: Area) {
    return rqlObject('area', value.area)
      .withProperties({ repository: this.repository, ...value })
      .withContent(`${value.area === '(top)' ? 'The files at the root' : value.area} of ${this.repository}: ${plural(value.pulls_open, 'open pull request')} change it, ${value.overlapping} of them changing the same files, and ${value.pulls_merged} merged in the last ${HISTORY_DAYS} days.`)
      .withStructure([
        `area ${value.area} · ${value.pulls_open} open · ${value.pulls_merged} merged recently${value.overlapping > 0 ? ` · ${value.overlapping} overlapping` : ''}`,
        `changing it — SELECT * FROM github_pulls_by_area('${value.area}')`,
      ].join('\n'));
  }

  // The overview, open.md and merged.md: orientation in one read each. A query sees every row, so a slice of a split
  // render writes them whole, and every slice writes the same bytes.
  private indexes(): void {
    const complete = this.db.getMany<{ complete: string }>('state', ['copy']).copy?.complete ?? '';
    const rows = this.db.query(
      `SELECT json_merge_patch(p.value, '{"body":""}')::VARCHAR AS pull, s.value::VARCHAR AS status FROM kv p LEFT JOIN kv s ON s.collection = 'status' AND s.key = p.key
         AND (s.value->>'head') = (p.value->>'head_sha') AND (s.value->>'updated') = (p.value->>'updated')
       WHERE p.collection = 'pulls' ORDER BY CAST(p.key AS BIGINT)`);
    const all = rows.map(row => ({ pull: JSON.parse(String(row.pull)) as Pull, status: row.status === null ? undefined : JSON.parse(String(row.status)) as PullStatus }));
    const open = all.filter(entry => entry.pull.state === 'open');
    const merged = all.filter(entry => entry.pull.merged !== null).sort((a, b) => a.pull.merged! < b.pull.merged! ? 1 : a.pull.merged! > b.pull.merged! ? -1 : b.pull.number - a.pull.number);
    const line = ({ pull, status }: { pull: Pull; status?: PullStatus }): string => {
      const label = `- [#${pull.number}](pulls/${pull.number}.rqlobject) ${markdown.inline(pull.title)}`;
      if (!status) return label;
      const overlap = status.overlaps.map(other => `[#${other.number}](pulls/${other.number}.rqlobject)`).join(', ');
      return label + ` · ${pull.author ?? 'unknown author'} · CI ${status.ci}`
        + (overlap ? ` · Shares files with ${overlap}` : '')
        + `\n  ${markdown.inline(status.next)}.`;
    };
    const capped = (items: string[], rest: string): string[] => items.length <= INDEX_LIMIT ? items : [...items.slice(0, INDEX_LIMIT), `- and ${items.length - INDEX_LIMIT} more: ${rest}`];

    const groups: string[] = [];
    const ready = open.filter(entry => entry.status?.queue === 'ready');
    const verify = open.filter(entry => entry.status?.queue === 'verify');
    if (ready.length) groups.push('', `## Merge candidates (${ready.length})`, '', ...capped(ready.map(line), 'SELECT * FROM github_pulls_ready'));
    if (verify.length) groups.push('', `## Verify on GitHub (${verify.length})`, '', ...capped(verify.map(line), "SELECT * FROM github_pulls_pulls WHERE queue = 'verify'"));
    const titles = { draft: 'Drafts', conflicts: 'Merge conflicts', behind: 'Behind base', protected: 'Branch protection' };
    for (const blocker of BLOCKERS) {
      const these = open.filter(entry => entry.status?.blocked[0] === blocker);
      if (these.length) groups.push('', `## ${titles[blocker]} (${these.length})`, '', ...capped(these.map(line), `SELECT * FROM github_pulls_blocked WHERE blocked[1] = '${blocker}'`));
    }
    const pending = open.filter(entry => entry.status === undefined);
    if (pending.length > 0) groups.push('', `## Not yet analyzed (${pending.length})`, '', ...capped(pending.map(line), 'SELECT * FROM github_pulls_pulls'));
    // A page can publish before analysis runs. Use the listing for counts it knows and
    // leave queue totals unknown until every open PR has a verdict for its current head.
    const rollup = pending.length ? undefined : this.db.getMany<Rollup>('rollup', ['repository']).repository;
    const openDescription = pending.length
      ? `${open.length} open · ${pending.length} awaiting analysis`
      : `${open.length} open · ${plural(ready.length, 'merge candidate')} · ${verify.length} to verify · ${open.length - ready.length - verify.length} blocked`;
    this.files.write('open.md', `${frontmatter([['kind', 'index'], ['description', openDescription], ['repository', this.repository], ['open', open.length]])}# ${this.repository} · Review queue\n\n${openDescription}${open.length === 0 ? '\n\nNone.' : ''}\n${groups.join('\n')}\n`,
      { origin: `${this.web}/pulls?q=is%3Apr+is%3Aopen` });

    // merged.md: every merged pull request the import holds, the newest first, with what it changed.
    const mergedLines = merged.map(entry => `- [#${entry.pull.number}](pulls/${entry.pull.number}.rqlobject) ${markdown.inline(entry.pull.title)}: merged ${entry.pull.merged} by ${entry.pull.merged_by ?? 'someone'}` +
      (entry.pull.changed_files === undefined ? '' : `, ${entry.pull.changed_files} file${entry.pull.changed_files === 1 ? '' : 's'}`));
    const mergedDescription = `The pull requests of ${this.repository} merged in the last ${HISTORY_DAYS} days, ${merged.length} of them, the newest first.`;
    this.files.write('merged.md', `${frontmatter([['kind', 'index'], ['description', mergedDescription], ['repository', this.repository], ['merged', merged.length]])}# Merged pull requests of ${this.repository}\n\n${mergedDescription}\n\n${merged.length === 0 ? 'None.' : capped(mergedLines, `SELECT * FROM github_pulls_merged(${HISTORY_DAYS})`).join('\n')}\n`,
      { origin: `${this.web}/pulls?q=is%3Apr+is%3Amerged` });

    // overview.md: the shape of the whole repository's review queue.
    const quiet = [...open].sort((a, b) => a.pull.updated < b.pull.updated ? -1 : a.pull.updated > b.pull.updated ? 1 : a.pull.number - b.pull.number).slice(0, 10);
    const areas = this.db.query(`SELECT value::VARCHAR AS area FROM kv WHERE collection = 'areas' AND CAST(value->>'pulls_open' AS BIGINT) > 0
      ORDER BY CAST(value->>'pulls_open' AS BIGINT) DESC, key LIMIT 10`).map(row => JSON.parse(String(row.area)) as Area);
    const description = rollup ? `${openDescription}. In the last ${HISTORY_DAYS} days, ${merged.length} merged and ${all.length - open.length - merged.length} closed without merging.` : openDescription;
    const when = complete ? `Last full refresh started ${complete}. Check the current head on GitHub before merging.`
      : 'The first full refresh is still running.';
    const out: string[] = [`# ${this.repository} · Pull requests`, '', description, '', when, '',
      '[Review queue](open.md) · [Recent merges](merged.md)'];
    if (rollup && rollup.by_blocker.length > 0)
      out.push('', '## What blocks them', '', '| Blocked on | Open pull requests |', '|---|---|', ...rollup.by_blocker.map(row => `| ${row.blocker}: ${BLOCKER_WORDS[row.blocker]} | ${row.pulls} |`));
    if (ready.length > 0) out.push('', '## Merge candidates', '', ...ready.slice(0, 20).map(line));
    if (rollup && rollup.waited_on.length > 0)
      out.push('', '## Follow-ups', '', ...rollup.waited_on.map(row => `- ${row.who.startsWith('@') ? `[${row.who}](${teamPath(row.who)})` : `[${row.who}](${personPath(row.who)})`}: ${row.pulls}`));
    if (quiet.length > 0) out.push('', '## Oldest activity', '', 'The open pull requests with the oldest last activity. `github_pulls_stale(days)` lists every one idle that long.', '',
      ...quiet.map(entry => `- [#${entry.pull.number}](pulls/${entry.pull.number}.rqlobject) ${markdown.inline(entry.pull.title)}: last activity ${entry.pull.updated}`));
    if (rollup && rollup.weeks.length > 0)
      out.push('', '## By week', '', '| Week of | Opened | Merged |', '|---|---|---|', ...rollup.weeks.map(row => `| ${row.week} | ${row.opened} | ${row.merged} |`));
    if (areas.length > 0) out.push('', '## Where the open work is', '', ...areas.map(area => `- [${area.area}](${areaFile(area.area)}): ${area.pulls_open} open${area.overlapping > 0 ? `, ${area.overlapping} overlapping` : ''}`));
    out.push('', '## Find a pull request', '',
      "- File or folder · `SELECT * FROM github_pulls_touching('src/parser')`",
      "- Reviewer · `SELECT * FROM github_pulls_waiting_on('octocat')`",
      "- Code · `SELECT DISTINCT number, caller, patch_uri FROM github_pulls_callers('Parser.ReadToken')`",
      '- Evidence · read `pulls/<number>.rqlobject` with `#symbol=checks`, `reviews`, `files`, `overlaps`, `discussion`, `threads`, `commits` or `diff`.',
      '', `The import keeps up to ${PATHS} files and ${REVIEWS} recent reviews per PR. Check the coverage flags in \`github_pulls_pulls\` before relying on an absent patch, comment or commit.`, '');
    this.files.write('overview.md', `${frontmatter([['kind', 'overview'], ['description', description], ['repository', this.repository], ['complete_as_of', complete || null],
      ['open', open.length], ['drafts', open.filter(entry => entry.pull.draft).length], ['merged', merged.length],
      ['ready', rollup?.ready ?? null], ['verify', rollup?.verify ?? null], ['blocked', rollup?.blocked ?? null]])}${out.join('\n')}`,
      { origin: `${this.web}/pulls` });
  }

  // What the author knows about this import that its files do not say: memory render states on every run.
  private teach(): void {
    this.concepts.set({
      name: 'BlockedNamesWhatStopsAMerge', category: 'shape', relevance: ['pulls/**', 'open.md', 'overview.md', 'people/**', 'teams/**'],
      invariant: 'Use queue to distinguish merge candidates (ready), known blockers (blocked) and cases to verify on GitHub (verify). An empty blocked list alone proves nothing.',
      tags: ['blocked', 'stuck', 'waiting on', 'ready to merge', 'review queue', 'required check'],
      why: 'GitHub reports the merge state. A failed job and a requested review are evidence. The endpoints here do not identify the policy that requires them.',
      depth: [
        'Read #symbol=blocked for evidence. Under protected, candidates lists possible reasons. Check the live rules and latest head before merging.',
        'Use github_pulls_waiting_on(who) for follow-ups and github_pulls_attention for individual findings with node links.',
      ],
    });
    this.concepts.set({
      name: 'ChecksAreAsOfStatusSince', category: 'rule', relevance: ['pulls/**', 'open.md', 'overview.md'],
      invariant: "A pull request's ci, failing, mergeable and blocked facts are as GitHub reported them at status_since; a finished check or a moved base branch shows only at the next read.",
      tags: ['ci', 'checks', 'stale', 'out of date', 'fresh', 'mergeable', 'conflicts', 'status'],
      why: "GitHub does not move a pull request's updated_at when a check finishes or its base branch moves, so the import reads checks again on every full pass, on every pass while they are pending for a day, and when GitHub posts a check or status event.",
    });
    this.concepts.set({
      name: 'ImportHoldsOpenAndRecentlyClosed', category: 'rule', relevance: ['pulls/**', 'merged.md', 'overview.md'],
      invariant: `The import holds every open pull request and those merged or closed in the last ${HISTORY_DAYS} days; check the last full refresh and import errors before drawing conclusions from an absent number.`,
      tags: ['merged', 'closed', 'missing', 'history', 'not found', 'recently merged'],
    });
    this.concepts.set({
      name: 'ReviewDecisionIsEachReviewersLatest', category: 'rule', relevance: 'pulls/**',
      invariant: "Each reviewer's decision is their latest review that approves, requests changes or is dismissed; a comment decides nothing, and an approval of an earlier commit still counts.",
      why: 'Check the stale-approval annotations and the current branch rules before relying on an earlier approval.',
      tags: ['review', 'approved', 'approval', 'changes requested', 'lgtm', 'reviewer', 'dismissed'],
    });
    this.concepts.set({
      name: 'ClosesNamesIssuesByAddress', category: 'shape', relevance: 'pulls/**',
      invariant: "The closes fact lists, by GitHub address, each issue a closing keyword such as 'Fixes #5' names in a pull request into the default branch.",
      tags: ['issue', 'fixes', 'closes', 'resolves', 'linked issue', 'ticket'],
      why: 'GitHub closes an issue a merged pull request names with close, closes, closed, fix, fixes, fixed, resolve, resolves or resolved, only when it merges into the default branch. An issue linked by hand in the sidebar is not in the REST API, so it is not here.',
      example: "SELECT number, title, issue FROM github_pulls_closes WHERE issue = 'https://github.com/<owner>/<repo>/issues/5'",
    });
    this.concepts.set({
      name: 'PathsAreRepositoryRelative', category: 'shape', relevance: ['pulls/**', 'areas/**'],
      invariant: "A pull request's paths fact lists its files relative to the repository's root, and each is a file node of the object, under files, referring to the file at its GitHub address on the head commit, or the merge commit once merged.",
      tags: ['files', 'changes', 'diff', 'code', 'touches', 'which code', 'area', 'folder'],
      example: "SELECT * FROM github_pulls_touching('src/parser')",
    });
    this.concepts.set({
      name: 'MatchTheRepositoryBeforeThePath', category: 'rule', relevance: ['pulls/**', 'areas/**'],
      invariant: 'Use github_pulls_indexed for links to the matching GitHub repository. A path alone can match an unrelated checkout. The code link on a file node preserves its GitHub revision.',
      tags: ['workspace', 'repository', 'links', 'rename', 'files'],
      example: "SELECT DISTINCT concept_uri FROM github_pulls_concepts('octo-org/octo-repo', 7)",
    });
    this.concepts.set({
      name: 'ChangedLinesSuggestSymbols', category: 'rule', relevance: 'pulls/**',
      invariant: 'github_pulls_symbols and github_pulls_callers intersect changed lines with indexed spans. A checkout can differ from either side. Check the patch, especially for moved code. Missing patches and truncated files cannot exclude a change.',
      tags: ['calls', 'caller', 'impact', 'line', 'symbol', 'patch', 'diff'],
      example: "SELECT number, caller_uri, patch_uri FROM github_pulls_callers('Parser.ReadToken')",
    });
    this.concepts.set({
      name: 'AReplyDoesNotResolveAThread', category: 'rule', relevance: 'pulls/**',
      invariant: 'Inline comments share a thread ID. A reply records discussion only. Check resolution on GitHub. Use #symbol=threads for inline feedback and #symbol=discussion for general comments.',
      tags: ['reply', 'review', 'thread', 'resolved', 'comment'],
    });
    this.vocabulary.set({ term: 'draft', scope: 'pulls/**', aliases: ['work in progress', 'WIP', 'not ready for review'],
      meaning: 'A pull request its author marked as not ready for review. GitHub does not let it merge until it is marked ready. Its state fact is draft.' });
    this.vocabulary.set({ term: 'conflicts', scope: ['pulls/**', 'open.md'], aliases: ['merge conflict', 'dirty', 'needs rebase', 'cannot be merged cleanly'],
      meaning: 'GitHub cannot merge the head branch into the base without a conflict: its mergeable_state is dirty. The author resolves it.' });
    this.vocabulary.set({ term: 'behind', scope: ['pulls/**', 'open.md'], aliases: ['out of date with base', 'needs update', 'update branch'],
      meaning: "The base branch's protection requires the head branch to be up to date with it, and it is not: GitHub's mergeable_state is behind." });
    this.vocabulary.set({ term: 'waiting_on', scope: ['pulls/**', 'people/**', 'teams/**'], aliases: ['whose turn', 'ball in court', 'blocking on', 'who needs to act', 'assigned reviewer'],
      meaning: 'Suggested follow-ups include requested reviewers and the author for drafts, conflicts, a stale branch or requested changes. A review request can be optional.' });
    this.vocabulary.set({ term: 'stale', scope: ['pulls/**', 'overview.md'], aliases: ['idle', 'quiet', 'abandoned', 'inactive', 'old pull requests'],
      meaning: "An open pull request with no activity for a while: no edit, push, review or comment since its updated instant. github_pulls_stale(days) lists those idle that many days." });
  }
}

// A list cut to its first n, with one entry saying how many it left out.
const cut = (items: string[], n: number): string[] => items.length <= n ? items : [...items.slice(0, n), `(${items.length - n} more)`];

// One status as a record keeps it: the first OVERLAPS overlaps with the first OVERLAP_PATHS shared files of each, then
// halved lists until the whole record fits STATUS_BYTES. Every count it cuts stays in shared or overlapping_total.
function bounded(status: PullStatus): PullStatus {
  let kept: PullStatus = { ...status, overlaps: status.overlaps.slice(0, OVERLAPS).map(entry => ({ ...entry, paths: entry.paths.slice(0, OVERLAP_PATHS) })) };
  // Each step halves one list, the least needed first; the last keeps nothing of next but its start.
  const steps: ((value: PullStatus) => PullStatus | undefined)[] = [
    value => value.overlaps.length > 0 ? { ...value, overlaps: value.overlaps.slice(0, Math.floor(value.overlaps.length / 2)) } : undefined,
    value => value.areas.length > 2 ? { ...value, areas: cut(value.areas, Math.floor(value.areas.length / 2)) } : undefined,
    ...(['pending', 'failing', 'stale_approvals', 'approvals', 'changes_requested', 'waiting_on'] as const).map(name =>
      (value: PullStatus) => value[name].length > 2 ? { ...value, [name]: cut(value[name], Math.floor(value[name].length / 2)) } : undefined),
    value => value.next.length > 1_000 ? { ...value, next: `${value.next.slice(0, Math.floor(value.next.length / 2))}… (cut)` } : undefined,
  ];
  // A step that saves nothing moves on to the next, so the loop ends whatever the record holds.
  for (const step of steps) {
    let bytes = utf8Size(kept);
    while (bytes > STATUS_BYTES) {
      const smaller = step(kept);
      if (smaller === undefined) break;
      const after = utf8Size(smaller);
      if (after >= bytes) break;
      kept = smaller;
      bytes = after;
    }
  }
  return kept;
}

// A push or closure can share the second of the last observation.
function moved(before: Pull | undefined, pull: Pull): boolean {
  return !before || before.updated !== pull.updated || before.head_sha !== pull.head_sha || before.state !== pull.state;
}

// Whether GitHub may still change what it reported: a check or status pending, or mergeability not yet computed.
function unsettled(checks: Checks): boolean {
  return checks.mergeable_state === null || checks.mergeable_state === 'unknown'
    || checks.run_counts.pending > 0 || checks.statuses.some(status => status.state === 'pending')
    || (checks.combined.total > 0 && checks.combined.state === 'pending');
}

// The members only a pull request's own detail carries, kept while a listing brings the rest again.
function detailOf(pull: Pull | undefined): Partial<Pull> {
  if (pull === undefined) return {};
  const { merged_by, merge_sha, additions, deletions, changed_files } = pull;
  return Object.fromEntries(Object.entries({ merged_by, merge_sha, additions, deletions, changed_files }).filter(([, value]) => value !== undefined));
}

// Who waits on whom: a row for each open pull request and each login or @org/team it waits on, with its author and instant.
const WAITS = `SELECT who, p.value->>'author' AS author, p.value->>'updated' AS updated FROM
  (SELECT key, unnest(CAST(value->'waiting_on' AS VARCHAR[])) AS who FROM kv WHERE collection = 'status') s
  JOIN kv p ON p.collection = 'pulls' AND p.key = s.key`;

// A person's summary: how many pull requests wait on their review, how many of theirs wait on them, and how many of
// theirs are open, merged or closed.
const PEOPLE = `
  SELECT who AS key, json_object('login', who, 'to_review', count(*) FILTER (WHERE role = 'review'), 'to_act', count(*) FILTER (WHERE role = 'act'),
         'pulls_open', count(*) FILTER (WHERE role = 'open'), 'pulls_merged', count(*) FILTER (WHERE role = 'merged'), 'pulls_closed', count(*) FILTER (WHERE role = 'closed'),
         'latest', max(updated)) AS value
  FROM (
    SELECT value->>'author' AS who, value->>'updated' AS updated,
           CASE WHEN (value->>'state') = 'open' THEN 'open' WHEN (value->>'merged') IS NOT NULL THEN 'merged' ELSE 'closed' END AS role
    FROM kv WHERE collection = 'pulls' AND (value->>'author') IS NOT NULL
    UNION ALL
    SELECT who, updated, CASE WHEN who = author THEN 'act' ELSE 'review' END AS role FROM (${WAITS}) WHERE NOT starts_with(who, '@'))
  GROUP BY who`;

// A team's summary, keyed by its file's name: how many pull requests wait on its review.
const TEAMS = `
  SELECT replace(who[2:], '/', '--') AS key, json_object('team', who, 'to_review', count(*), 'latest', max(updated)) AS value
  FROM (${WAITS}) WHERE starts_with(who, '@') GROUP BY who`;

// An area's summary: how many pull requests change it by state, and how many open ones change a file in it that another
// open one changes. A file at the top of the repository is in the area (top), and the area is the path's first two
// folders: areaOf says the same.
const AREAS = `
  WITH changed AS (
    SELECT key, role, updated, path, string_split(path, '/') AS parts FROM (
      SELECT p.key, p.value->>'updated' AS updated, unnest(CAST(json_extract_string(c.value, '$.paths[*].path') AS VARCHAR[])) AS path,
             CASE WHEN (p.value->>'state') = 'open' THEN 'open' WHEN (p.value->>'merged') IS NOT NULL THEN 'merged' ELSE 'closed' END AS role
      FROM kv p JOIN kv c ON c.collection = 'paths' AND c.key = p.key WHERE p.collection = 'pulls')),
  shared AS (SELECT path FROM changed WHERE role = 'open' GROUP BY path HAVING count(*) > 1),
  located AS (
    SELECT c.key, c.role, c.updated, s.path IS NOT NULL AS sharing,
           CASE WHEN len(c.parts) = 1 THEN '(top)' ELSE array_to_string(c.parts[1:least(2, len(c.parts) - 1)], '/') END AS area
    FROM changed c LEFT JOIN shared s ON s.path = c.path)
  SELECT area AS key, json_object('area', area, 'pulls_open', count(DISTINCT key) FILTER (WHERE role = 'open'), 'pulls_merged', count(DISTINCT key) FILTER (WHERE role = 'merged'),
         'pulls_closed', count(DISTINCT key) FILTER (WHERE role = 'closed'), 'overlapping', count(DISTINCT key) FILTER (WHERE role = 'open' AND sharing), 'latest', max(updated)) AS value
  FROM located GROUP BY area`;

// GitHub's hourly limit for the token is spent: fetch waits this many seconds and goes on.
class Exhausted extends Error {
  constructor(readonly seconds: number) { super(`GitHub's limit resets in ${seconds} seconds.`); }
}
