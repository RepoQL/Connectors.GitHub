// GitHub issues for RepoQL. Run the example with no credentials:
// rql connector test connector.ts --fixtures suite.example.json
//
// One issue, one object. A listing supplies the issue itself. Only an issue with
// comments needs a second request. Polling and signed deliveries use the same reader.
import { Connector, InvalidImport, RateLimited, markdown, rqlObject, utf8Size,
  type Changes, type CloudEvent, type EventOutcome, type FetchResult, type ImportTarget, type ImportUri } from 'repoql:connector';

// Customise here. Raise recordsVersion in both manifests when stored data must change.
const HISTORY_DAYS = 30;      // closed issues updated in this window, plus every open issue
const BODY = 12_000;          // UTF-16 code units
const COMMENT_BODY = 2_000;
const COMMENTS = 50;          // most recent, within the byte budget below
const COMMENT_BYTES = 64_000;
const INDEX_LIMIT = 100;
const PAGE = 100;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const NUMBER = /^[1-9]\d{0,9}$/;
const SECOND = 1000;
const DAY = 86_400 * SECOND;

interface Issue {
  repository: string; number: number; url: string; title: string; state: 'open' | 'closed';
  reason: string | null; type: string | null; author: string | null; locked: boolean;
  labels: string[]; assignees: string[]; milestone: string | null; milestone_number: number | null;
  due: string | null; created: string; updated: string; closed: string | null;
  sub_issues: number | null; completed_sub_issues: number | null; blocked_by: number | null; blocking: number | null;
  body: string; body_cut: boolean; comments: number; pending: boolean;
}
interface Comment {
  id: number; url: string; author: string | null; body: string; truncated: boolean; created: string; updated: string;
}
interface Progress {
  step: 'repo' | 'open' | 'closed' | 'all' | 'targets' | 'done';
  page: number; since: string; began: string; pending: number[];
}
class Wait extends Error {
  constructor(readonly seconds: number) { super('GitHub requested a retry.'); }
}
function invalid(detail: string): never { throw new Error('Unexpected GitHub response: ' + detail); }
function instant(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value)) invalid('missing or invalid UTC time');
  return value;
}
function earlier(date: string, milliseconds: number): string {
  return new Date(Date.parse(date) - milliseconds).toISOString().slice(0, 19) + 'Z';
}
function bounded(value: unknown, limit: number) {
  if (value != null && typeof value !== 'string') invalid('expected text');
  const body = String(value ?? '').replace(/\r\n?/g, '\n').trim();
  if (body.length <= limit) return { body, truncated: false };
  return { body: body.slice(0, /[\uD800-\uDBFF]/.test(body[limit - 1]) ? limit - 1 : limit), truncated: true };
}
function names(list: any, field: string): string[] {
  if (!Array.isArray(list)) invalid('expected a list of ' + field + ' values');
  return list.map(item => {
    const value = field === 'name' && typeof item === 'string' ? item : item?.[field];
    if (typeof value !== 'string' || !value) invalid('missing ' + field);
    return value;
  });
}
const count = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null;
const pathOf = (n: string | number) => 'issues/' + n + '.rqlobject';
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();
const urlOf = (repo: string, n: number) => 'https://github.com/' + repo + '/issues/' + n;

export default class GitHubIssues extends Connector {
  static parse(uri: ImportUri): ImportTarget {
    if (!NAME.test(uri.authority) || uri.path.length !== 1 || !NAME.test(uri.path[0]) || uri.query.length)
      throw new InvalidImport('Name one repository, for example github-issues://octo-org/octo-repo.');
    const repository = uri.authority + '/' + uri.path[0];
    return { root: 'github-issues://' + repository + '/', title: 'Issues of ' + repository, target: { repository } };
  }
  private get repo(): string { return (this.import!.target as { repository: string }).repository; }
  private get api(): string { return 'https://api.github.com/repos/' + this.repo; }

  // Only a successful full pass can retire records absent from the listing. A webhook
  // reads the current issue by number and never moves the polling watermark.
  async fetch(cursor?: string): Promise<FetchResult> {
    const since = this.db.get<string>('state', 'since') ?? '';
    const at: Progress = cursor ? JSON.parse(cursor) : {
      step: this.keys ? 'targets' : this.pass?.full || !since ? 'repo' : 'all',
      page: 1, since, began: this.clock.now().slice(0, 19) + 'Z', pending: [],
    };
    const resume = () => ({ cursor: JSON.stringify(at) });
    try {
      do {
        // At most a single page of numbers lives in the cursor. Pop only after a
        // successful read, so resuming after a rate limit cannot skip a conversation.
        if (at.pending.length) {
          this.discussion(String(at.pending[0]));
          at.pending.shift();
        } else if (at.step === 'repo') {
          const repo = this.read('');
          if (repo?.full_name !== this.repo) invalid('expected ' + this.repo + ', got ' + repo?.full_name + '. Use GitHub’s exact spelling.');
          if (repo.has_issues === false) throw new Error('GitHub Issues is disabled for ' + this.repo + '.');
          at.step = 'open';
        } else if (at.step === 'targets') {
          const key = this.keys?.[at.page - 1];
          if (key === undefined) return {};
          if (NUMBER.test(key)) {
            const row = this.read('/issues/' + key, true);
            if (row !== undefined) {
              if (String(row?.number) !== key) invalid('wrong issue for #' + key);
              this.keep(row, at, true);
            }
          }
          at.page++;
        } else if (at.step === 'done') {
          // GitHub's since filter is exclusive. Overlap the start of this pass by
          // one minute so edits in the same second are seen again.
          const next = earlier(at.began, 60 * SECOND);
          this.db.put('state', 'since', next > since ? next : since);
          if (this.pass?.full) this.db.put('state', 'verified', at.began);
          return { removeUnseen: this.pass?.full === true };
        } else {
          this.list(at);
          if (!since && at.pending.length) return resume(); // publish issue titles before fetching long histories
        }
      } while (!this.signal.aborted);
      return resume();
    } catch (error) {
      if (error instanceof RateLimited) return { ...resume(), wait: error.retryAfterSeconds };
      if (error instanceof Wait) return { ...resume(), wait: error.seconds };
      throw error;
    }
  }

  private list(at: Progress): void {
    const filter = at.step === 'open' ? 'open&sort=created&direction=asc'
      : at.step + '&sort=updated&direction=asc&since=' + (at.step === 'closed' ? earlier(at.began, HISTORY_DAYS * DAY) : at.since);
    const rows = this.page('/issues?state=' + filter + '&per_page=' + PAGE + '&page=' + at.page);
    for (const row of rows) this.keep(row, at, at.step === 'all');
    // Count raw GitHub rows. A full page of PRs can be followed by an issue.
    if (rows.length === PAGE) { at.page++; return; }
    at.step = at.step === 'open' ? 'closed' : 'done';
    at.page = 1;
  }

  private keep(row: any, at: Progress, force: boolean): void {
    if (row?.pull_request) return;
    const number = row?.number;
    if (!Number.isSafeInteger(number) || !NUMBER.test(String(number)) || row.html_url !== urlOf(this.repo, number))
      invalid('issue number or repository does not match the request');
    if (typeof row.title !== 'string' || !['open', 'closed'].includes(row.state) || count(row.comments) === null)
      invalid('missing issue fields on #' + number);
    const key = String(number), updated = instant(row.updated_at);
    if (row.state === 'closed' && updated <= earlier(at.began, HISTORY_DAYS * DAY)) {
      this.db.remove('issues', key);
      this.db.remove('comments', key);
      return;
    }
    const before = this.db.get<Issue>('issues', key);
    if (before && before.updated > updated) {
      this.db.touch('comments', [key]);
      return;
    }
    const description = bounded(row.body, BODY);
    const pending = row.comments > 0 && (force || before?.updated !== updated || before.comments !== row.comments || before.pending);
    const issue: Issue = {
      repository: this.repo, number, url: row.html_url, title: oneLine(row.title), state: row.state,
      reason: row.state_reason ?? null, type: row.type?.name ?? null, author: row.user?.login ?? null, locked: row.locked === true,
      labels: names(row.labels, 'name'), assignees: names(row.assignees, 'login'),
      milestone: row.milestone?.title ?? null, milestone_number: count(row.milestone?.number),
      due: row.milestone?.due_on ? instant(row.milestone.due_on) : null,
      created: instant(row.created_at), updated, closed: row.state === 'closed' ? instant(row.closed_at) : null,
      sub_issues: count(row.sub_issues_summary?.total), completed_sub_issues: count(row.sub_issues_summary?.completed),
      blocked_by: count(row.issue_dependencies_summary?.blocked_by), blocking: count(row.issue_dependencies_summary?.blocking),
      body: description.body, body_cut: description.truncated, comments: row.comments, pending,
    };
    this.db.put<Issue>('issues', key, issue, { time: updated });
    if (!issue.comments) this.db.remove('comments', key);
    else if (pending) at.pending.push(number);
    else this.db.touch('comments', [key]);
  }

  // GitHub lists comments oldest first. Read backwards by page, stopping after
  // the newest COMMENTS, then render those in chronological order.
  private discussion(key: string): void {
    const issue = this.db.get<Issue>('issues', key);
    if (!issue?.pending) return;
    const messages = new Map<number, Comment>();
    let room = COMMENT_BYTES;
    const last = Math.ceil(issue.comments / PAGE);
    pages: for (let page = last; page >= Math.max(1, last - 1); page--) {
      const rows = this.page('/issues/' + key + '/comments?per_page=' + PAGE + '&page=' + page);
      for (const row of rows.reverse()) {
        if (!Number.isSafeInteger(row.id) || row.id <= 0 || typeof row.body !== 'string') invalid('invalid comment on #' + key);
        if (messages.has(row.id)) continue;
        const comment = { id: row.id, url: issue.url + '#issuecomment-' + row.id, author: row.user?.login ?? null,
          ...bounded(row.body, COMMENT_BODY), created: instant(row.created_at), updated: instant(row.updated_at) };
        room -= utf8Size(comment) + 1;
        if (room < 0) break pages;
        messages.set(row.id, comment);
        if (messages.size === COMMENTS) break pages;
      }
    }
    this.db.put<Comment[]>('comments', key, [...messages.values()].reverse(), { time: issue.updated });
    this.db.put<Issue>('issues', key, { ...issue, pending: false }, { time: issue.updated });
  }

  private page(path: string): any[] {
    const rows = this.read(path);
    if (!Array.isArray(rows) || rows.length > PAGE || rows.some(row => !row || typeof row !== 'object' || Array.isArray(row)))
      invalid('expected a page of objects at ' + path);
    return rows;
  }
  private read(path: string, targeted = false): any {
    const { status, headers, body } = this.http.request({ url: this.api + path, headers: { accept: 'application/vnd.github+json' } });
    if (status === 403 || status === 429) {
      const delay = Number(headers['retry-after']);
      if (delay > 0 || status === 429 || headers['x-ratelimit-remaining'] === '0') {
        const reset = Number(headers['x-ratelimit-reset']) - Date.parse(this.clock.now()) / SECOND;
        const seconds = delay > 0 ? delay : Number.isFinite(reset) ? reset : 60;
        throw new Wait(Math.min(86_400, Math.max(1, Math.ceil(seconds))));
      }
    }
    // Missing or inaccessible after a delivery. The full listing will reconcile it.
    if (targeted && (status === 404 || status === 410)) return undefined;
    if (status !== 200) throw new Error('GitHub returned HTTP ' + status + ' for ' + this.repo + path + '. Check repository and Issues read access.');
    return body;
  }

  // Deliveries are refresh hints. Never index the webhook body as authoritative state.
  mapEvent(event: CloudEvent): EventOutcome {
    if (event.type !== 'ai.repoql.webhook' || typeof event.data_base64 !== 'string') return {};
    const kind = JSON.parse(String(event.repoqlheaders ?? '{}'))['x-github-event'];
    if (kind !== 'issues' && kind !== 'issue_comment') return {};
    const bytes = (Uint8Array as unknown as { fromBase64(text: string): Uint8Array }).fromBase64(event.data_base64);
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    const data = JSON.parse(decodeURIComponent(escape(binary)));
    const [owner, repo, ...more] = String(data.repository?.full_name ?? '').split('/');
    if (more.length || !NAME.test(owner ?? '') || !NAME.test(repo ?? '') || data.issue?.pull_request || !NUMBER.test(String(data.issue?.number))) return {};
    return { keys: ['github-issues://' + owner + '/' + repo + '/' + data.issue.number] };
  }

  async render(changes: Changes): Promise<void> {
    const keys = new Set<string>();
    for (const collection of ['issues', 'comments']) {
      let after: string | undefined;
      do {
        const page = this.db.changes(collection, { since: changes.since, until: changes.until, after, limit: PAGE });
        for (const row of page.changed) keys.add(row.key);
        for (const key of page.removed) keys.add(key);
        after = page.next;
      } while (after);
    }
    const all = [...keys];
    for (let start = 0; start < all.length; start += 25) {
      const batch = all.slice(start, start + 25);
      const issues = this.db.getMany<Issue>('issues', batch), comments = this.db.getMany<Comment[]>('comments', batch);
      for (const key of batch) {
        const issue = issues[key];
        if (!issue) { this.files.remove(pathOf(key)); continue; }
        const messages = issue.pending ? [] : comments[key] ?? [];
        this.files.write(pathOf(key), this.object(issue, messages), { origin: issue.url, time: issue.updated });
      }
    }
    this.indexes();
    this.teach();
  }

  private object(issue: Issue, messages: Comment[]) {
    const { body, pending, ...facts } = issue;
    const who = issue.assignees.join(', ') || 'Unassigned';
    const labels = issue.labels.join(', ') || 'No labels';
    const state = issue.state + (issue.reason ? ' · ' + issue.reason : '');
    const progress = [
      ...(issue.milestone ? ['Milestone ' + issue.milestone + (issue.due ? ', due ' + issue.due.slice(0, 10) : '')] : []),
      ...(issue.sub_issues ? [(issue.completed_sub_issues ?? '?') + ' of ' + issue.sub_issues + ' sub-issues complete'] : []),
      ...(issue.blocked_by ? ['Blocked by ' + issue.blocked_by] : []),
      ...(issue.blocking ? ['Blocking ' + issue.blocking] : []),
    ];
    const discussion = pending ? 'Fetching ' + issue.comments + ' comments'
      : messages.length !== issue.comments ? messages.length + ' of ' + issue.comments + ' comments indexed'
      : issue.comments + (issue.comments === 1 ? ' comment' : ' comments');
    let object = rqlObject('issue', '#' + issue.number + ' ' + issue.title)
      .withProperties({ ...facts, comments_complete: pending ? null : messages.length === issue.comments })
      .withReference(issue.url)
      .withContent([state + (issue.locked ? ' · locked' : ''), 'Opened by ' + (issue.author ?? 'a deleted account') + ' on ' + issue.created.slice(0, 10),
        who, labels, ...progress, issue.url].join('\n'))
      .withChildNode('description', 'description', body ? 'Reported by ' + (issue.author ?? 'a deleted account') + (issue.body_cut ? ' · truncated' : '') : 'No description supplied', node =>
        node.withContent(body || 'No description supplied.'))
      .withChildNode('conversation', 'conversation', discussion, node =>
        node.withChildNodes(messages, (part, comment) =>
          part.withKey('comment-' + comment.id).withKind('comment')
            .withHeadline((comment.author ?? 'Deleted account') + ' on ' + comment.created + (comment.truncated ? ' · truncated' : ''))
            .withProperties({ ...comment }).withContent(comment.body).withReference(comment.url)));
    if (issue.milestone_number)
      object = object.withReference('https://github.com/' + issue.repository + '/milestone/' + issue.milestone_number);
    // Keep triage facts separate from any policy about the team's priorities.
    if (issue.state === 'open' && issue.blocked_by)
      object = object.withAnnotation('warning', 'GitHub reports ' + issue.blocked_by + ' blocking dependencies.', { rule: 'github-issues.blocked' });
    return object.withStructure([
      state + (issue.type ? ' · ' + issue.type : '') + ' · ' + who + ' · ' + labels,
      ...progress, 'conversation — ' + discussion + ' · updated ' + issue.updated,
      'description — ' + bounded(oneLine(body), 240).body,
    ].join('\n'));
  }

  private indexes(): void {
    const [counts] = this.db.query("SELECT count(*) AS total, count(*) FILTER (WHERE value->>'state' = 'open') AS active, count(*) FILTER (WHERE (value->>'pending')::BOOLEAN) AS pending FROM kv WHERE collection='issues'");
    const verified = this.db.get<string>('state', 'verified');
    const root = 'https://github.com/' + this.repo + '/issues';
    const overview = ['# ' + this.repo + ' · Issues', '',
      counts.active + ' open · ' + counts.total + ' indexed · ' + counts.pending + ' conversations pending', '',
      verified ? 'Last completed full listing began ' + verified + '.' : 'The first full listing is still in progress.',
      'The import keeps open issues and closed issues updated within ' + HISTORY_DAYS + ' days of the last full listing.', '',
      '[Open issues](open.md) · [Triage](triage.md) · [GitHub](' + root + ')', '',
      'Use github_issues_pull_requests for proposed fixes and github_issues_comments for individual replies.', ''];
    this.files.write('overview.md', overview.join('\n'), { origin: root });
    for (const triage of [false, true]) {
      const where = triage ? " AND (json_array_length(value,'$.assignees')=0 OR json_array_length(value,'$.labels')=0 OR (value->>'blocked_by')::INTEGER>0)" : '';
      const rows = this.db.query("SELECT key, value->>'title' AS title, value->>'updated' AS updated, " +
        "json_extract_string(value,'$.assignees[*]') AS owners, json_extract_string(value,'$.labels[*]') AS labels, " +
        "(value->>'blocked_by')::INTEGER AS blocked FROM kv WHERE collection='issues' AND (value->>'state')='open'" +
        where + " ORDER BY updated " + (triage ? 'ASC' : 'DESC') + ", key::BIGINT LIMIT " + (INDEX_LIMIT + 1));
      const out = ['# ' + this.repo + (triage ? ' · Triage' : ' · Open issues'), '',
        triage ? 'Unassigned, unlabelled or blocked, oldest activity first.' : 'Most recently updated first.', ''];
      if (!rows.length) out.push('No matching issues in the current snapshot.');
      for (const row of rows.slice(0, INDEX_LIMIT)) {
        const owners = (row.owners as string[]).join(', ') || 'Unassigned';
        const labels = (row.labels as string[]).join(', ') || 'No labels';
        out.push('- [#' + row.key + '](' + pathOf(String(row.key)) + ') ' + markdown.inline(String(row.title)) +
          ' · ' + markdown.inline(owners) + ' · ' + markdown.inline(labels) + (row.blocked ? ' · blocked by ' + row.blocked : '') +
          ' · ' + String(row.updated).slice(0, 10));
      }
      if (rows.length > INDEX_LIMIT) out.push('', 'First ' + INDEX_LIMIT + ' shown. Query github_issues_' + (triage ? 'triage' : 'open') + ' for the rest.');
      this.files.write(triage ? 'triage.md' : 'open.md', out.join('\n') + '\n', { origin: root });
    }
  }

  private teach(): void {
    const all = ['issues/**', 'open.md', 'triage.md', 'overview.md'];
    this.concepts.set({
      name: 'IssueNumbersBelongToARepository', category: 'shape', relevance: all,
      invariant: 'Use repository and number together, or the GitHub issue URL. GitHub also lists PRs on its issues endpoint. This import excludes them.',
      tags: ['issue', 'pull request', 'join', 'repository', 'number'],
    });
    this.concepts.set({
      name: 'TriageDescribesOwnershipAndDependencies', category: 'rule', relevance: all,
      invariant: 'Triage lists open issues without an assignee or label, or with a reported blocker. Only blocked_by counts blockers. A missing count is unknown.',
      why: 'An unassigned issue can already have someone working on it. Labels and milestones reflect local conventions.',
      tags: ['triage', 'blocked', 'priority', 'unassigned', 'backlog'],
    });
    this.concepts.set({
      name: 'ClosedCanMeanNotPlanned', category: 'rule', relevance: all,
      invariant: 'Check reason before describing a closed issue as fixed. A milestone due date belongs to the milestone, not an individual issue.',
      tags: ['resolved', 'closed', 'completed', 'milestone', 'shipped'],
    });
    this.concepts.set({
      name: 'ConversationsKeepTheNewestComments', category: 'rule', relevance: ['issues/**', 'overview.md'],
      invariant: 'Read #symbol=conversation for the retained comments. Check comments_complete, body_cut and each comment’s truncated flag before inferring silence.',
      tags: ['reply', 'discussion', 'missing', 'comment', 'conversation'],
    });
    this.concepts.set({
      name: 'ClosedHistoryUsesLastActivity', category: 'rule', relevance: all,
      invariant: 'The full import keeps every open issue and closed issues updated in the last ' + HISTORY_DAYS + ' days. Older issues can appear after a new comment.',
      tags: ['missing', 'date', 'recent', 'window', 'updated'],
    });
    this.concepts.set({
      name: 'AClosingReferenceIsAProposedFix', category: 'rule', relevance: all,
      invariant: 'github_issues_pull_requests finds closing references in indexed PRs. Check the PR state and the issue itself before saying a change shipped.',
      why: 'This requires the pull request import. Manual links, unindexed history and references beyond the description limit can be missing.',
      example: "SELECT * FROM github_issues_pull_requests WHERE repository = 'octo-org/octo-repo' AND number = 5",
      tags: ['closing', 'fix', 'pull request', 'implementation', 'linked'],
    });
    this.vocabulary.set({ term: 'triage', scope: all, aliases: ['unowned', 'unassigned', 'unlabelled'], meaning: 'Open work missing an owner or label, or reporting blockers.' });
    this.vocabulary.set({ term: 'blocked_by', scope: all, aliases: ['blocked', 'waiting on'], meaning: 'Number of blockers GitHub reports for this issue. The reverse direction is blocking.' });
    this.vocabulary.set({ term: 'reason', scope: all, aliases: ['state reason', 'closed as'], meaning: 'GitHub’s stated reason for the issue state, such as completed or not_planned.' });
    this.vocabulary.set({ term: 'conversation', scope: all, aliases: ['replies', 'discussion'], meaning: 'The newest issue comments in chronological order, within the retention limits.' });
  }
}
