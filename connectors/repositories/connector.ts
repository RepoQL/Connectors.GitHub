// One directory per owner and access mode. Repository IDs survive renames and transfers.
// rql connector test connector.ts --fixtures suite.example.json
import { Connector, InvalidImport, RateLimited, markdown, rqlObject,
  type Changes, type FetchResult, type ImportTarget, type ImportUri } from 'repoql:connector';

const API = 'https://api.github.com';
type Directory = { owner: string; mode: 'public' | 'accessible' | 'affiliations' };
type Progress = { page: number; source: 'orgs' | 'users' | 'user' };
const PAGE = 100;
const PREVIEW = 20;
const pathOf = (id: string) => 'repositories/' + id + '.rqlobject';

interface Repository {
  id: number; repository: string; owner: string; name: string; url: string;
  description: string | null; language: string | null; topics: string[]; license: string | null;
  visibility: string; archived: boolean; disabled: boolean; fork: boolean; has_issues: boolean;
  default_branch: string; pushed: string | null; updated: string;
  admin: boolean | null; maintain: boolean | null; push: boolean | null; triage: boolean | null; pull: boolean | null;
}

function invalid(reason: string): never { throw new Error('Invalid GitHub repository listing. ' + reason); }
function instant(value: unknown): string {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) invalid('Invalid activity timestamp.');
  return value;
}
function repository(row: any, includePermissions: boolean): Repository {
  const full = row?.full_name;
  if (!Number.isSafeInteger(row?.id) || row.id < 1 || typeof full !== 'string' ||
      !/^[\w-]+\/[\w.-]+$/.test(full) || /^\.{1,2}$/.test(full.split('/')[1]) ||
      row.owner?.login !== full.split('/')[0] || row.html_url !== 'https://github.com/' + full)
    invalid('Expected a repository ID, owner, name and matching URL.');
  if (!['public', 'internal', 'private'].includes(row.visibility) ||
      !['archived', 'disabled', 'fork', 'has_issues'].every(field => typeof row[field] === 'boolean') ||
      typeof row.default_branch !== 'string' || !Array.isArray(row.topics) ||
      row.topics.some((topic: unknown) => typeof topic !== 'string') ||
      [row.description, row.language, row.license?.spdx_id].some(item => item != null && typeof item !== 'string'))
    invalid('Missing or invalid metadata for ' + full + '.');
  const permission = (name: string) => includePermissions && typeof row.permissions?.[name] === 'boolean' ? row.permissions[name] : null;
  return {
    id: row.id, repository: full, owner: row.owner.login, name: full.split('/')[1], url: row.html_url,
    description: row.description?.replace(/\s+/g, ' ').trim() || null,
    language: row.language ?? null, topics: row.topics.slice().sort(), license: row.license?.spdx_id ?? null,
    visibility: row.visibility, archived: row.archived, disabled: row.disabled, fork: row.fork, has_issues: row.has_issues,
    default_branch: row.default_branch, pushed: row.pushed_at === null ? null : instant(row.pushed_at), updated: instant(row.updated_at),
    admin: permission('admin'), maintain: permission('maintain'), push: permission('push'),
    triage: permission('triage'), pull: permission('pull'),
  };
}

class Wait extends Error {
  constructor(readonly seconds: number) { super('GitHub asked to retry later.'); }
}

export default class GitHubRepositories extends Connector {
  static parse(uri: ImportUri): ImportTarget {
    const owner = uri.authority, mode = uri.path[0] ?? 'public';
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(owner) || uri.query.length ||
        (uri.path.length && (uri.path.length !== 1 || !['accessible', 'affiliations'].includes(mode))))
      throw new InvalidImport('Use github-repositories://OWNER for public repositories, OWNER/accessible for a token-scoped owner, or LOGIN/affiliations for every repository the token can see.');
    const root = 'github-repositories://' + owner + '/' + (mode === 'public' ? '' : mode + '/');
    return { root, partition: mode + '-' + owner, title: 'GitHub repositories · ' + owner + ' · ' + mode, target: { owner, mode } };
  }

  private get directory() { return this.import!.target as Directory; }

  // A grant can change without a push or metadata edit. Only retire missing rows
  // at the end of a successful walk, including pages with no matching owner.
  async fetch(cursor?: string): Promise<FetchResult> {
    const { owner, mode } = this.directory;
    const at: Progress = cursor ? JSON.parse(cursor) : { page: 1, source: mode === 'public' ? 'orgs' : 'user' };
    const resume = () => ({ cursor: JSON.stringify(at) });
    try {
      if (mode === 'affiliations') {
        const viewer = this.read('/user').body;
        if (typeof viewer?.login !== 'string' || viewer.login !== owner)
          throw new Error('Use the GitHub login belonging to this token for an affiliations import.');
      }
      do {
        const base = at.source === 'user' ? '/user/repos?' : '/' + at.source + '/' + owner + '/repos?type=' +
          (at.source === 'orgs' ? 'public' : 'owner') + '&';
        const { body, headers, status } = this.read(base + 'sort=full_name&direction=asc&per_page=' + PAGE + '&page=' + at.page,
          at.source === 'orgs' && at.page === 1);
        if (status === 404) { at.source = 'users'; continue; }
        if (!Array.isArray(body) || body.length > PAGE) invalid('Expected a page of repositories.');
        const more = /rel="next"/.test(headers.link ?? '');
        if (more && !body.length) invalid('Empty page with a next link.');
        for (const raw of body) {
          const repo = repository(raw, mode !== 'public');
          const matches = repo.owner.toLowerCase() === owner.toLowerCase();
          if (mode !== 'affiliations' && matches && repo.owner !== owner)
            throw new Error('Use GitHub’s exact spelling. Import github-repositories://' + repo.owner + (mode === 'accessible' ? '/accessible' : '') + '.');
          if (mode === 'public' && (!matches || repo.visibility !== 'public' || raw.private === true))
            invalid('Public listing contained an unexpected owner or visibility.');
          if (mode === 'accessible' && !matches) continue;
          this.db.put<Repository>('repositories', String(repo.id), repo, { time: repo.updated });
        }
        if (!more && body.length < PAGE) return { removeUnseen: this.pass?.full === true };
        at.page++;
      } while (!this.signal.aborted);
      return resume();
    } catch (error) {
      if (error instanceof RateLimited) return { ...resume(), wait: error.retryAfterSeconds };
      if (error instanceof Wait) return { ...resume(), wait: error.seconds };
      throw error;
    }
  }

  private read(path: string, tryUser = false) {
    const { status, headers, body } = this.http.request({ url: API + path, headers: { accept: 'application/vnd.github+json' } });
    if (status === 403 && (headers['retry-after'] || headers['x-ratelimit-remaining'] === '0')) {
      const seconds = Number(headers['retry-after']) ||
        Number(headers['x-ratelimit-reset']) - Date.parse(this.clock.now()) / 1000 || 60;
      throw new Wait(Math.max(1, Math.min(86400, Math.ceil(seconds))));
    }
    if (status !== 200 && !(tryUser && status === 404))
      throw new Error('GitHub returned HTTP ' + status + '. Check the directory name and access.');
    if (headers['x-github-sso']?.includes('partial-results'))
      throw new Error('GitHub returned partial results. Authorize the token for the missing organizations before refreshing.');
    return { status, headers, body: body as any };
  }

  async render(changes: Changes): Promise<void> {
    let after: string | undefined;
    do {
      const page = this.db.changes<Repository>('repositories', { since: changes.since, until: changes.until, after, limit: PAGE });
      for (const { key, value: repo } of page.changed) {
        const facts = [repo.visibility, repo.language, repo.fork && 'fork', repo.archived && 'archived', repo.disabled && 'disabled',
          repo.license, ...repo.topics].filter(Boolean).join(' · ');
        const summary = [facts, repo.description, 'Default branch ' + repo.default_branch,
          repo.pushed && 'Last push ' + repo.pushed, 'Code import  github://' + repo.repository].filter(Boolean).join('\n');
        const object = rqlObject('repository', repo.repository + ' · ' + (repo.description || facts))
          .withProperties({ ...repo, directory: this.import!.root, access_mode: this.directory.mode }).withReference(repo.url)
          .withContent(summary + '\n' + repo.url).withStructure(summary);
        this.files.write(pathOf(key), object, { origin: repo.url, time: repo.updated });
      }
      for (const key of page.removed) this.files.remove(pathOf(key));
      after = page.next;
    } while (after);

    const [stats] = this.db.query("SELECT count(*) AS total, count(DISTINCT value->>'owner') AS owners FROM kv WHERE collection='repositories'");
    const recent = this.db.query("SELECT key, value->>'repository' AS repo, value->>'pushed' AS pushed FROM kv " +
      "WHERE collection='repositories' AND (value->>'pushed') IS NOT NULL ORDER BY pushed DESC, repo LIMIT " + PREVIEW);
    const { owner, mode } = this.directory;
    const lines = ['# GitHub repositories · ' + owner + ' · ' + mode, '', stats.total + ' repositories across ' + stats.owners + (stats.owners === 1 ? ' owner.' : ' owners.'),
      mode === 'public' ? 'Public repositories only.' : 'Coverage depends on the token grant. This directory may include private repositories.', '',
      'Query github_repositories_directory for every entry. Import a code_uri separately to index source files.', '',
      '## Most recent pushes', '',
      ...recent.map(r => '- [' + markdown.inline(String(r.repo)) + '](' + pathOf(String(r.key)) + ') · ' + String(r.pushed).slice(0, 10)), ''];
    this.files.write('overview.md', lines.join('\n'), { origin: mode === 'affiliations' ? 'https://github.com/dashboard/repositories' : 'https://github.com/' + owner });

    const all = ['repositories/**', 'overview.md'];
    this.concepts.set({ name: 'DirectoryScope', category: 'rule', relevance: all,
      invariant: 'github_repositories_directory separates public listings from token-scoped accessible and affiliations imports. Check directory and access_mode before inferring coverage. Code and CI require separate imports.',
      tags: ['permissions', 'access', 'missing', 'repository', 'import'] });
    this.vocabulary.set({ term: 'code_uri', scope: all, aliases: ['repository import', 'source code'],
      meaning: 'The github:// address for importing the repository source. Its presence does not imply the source is indexed.' });
  }
}
