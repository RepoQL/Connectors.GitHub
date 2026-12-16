# GitHub pull requests

Find the pull requests changing a file, see who was asked to review them and follow each failed check to GitHub. The connector reads one repository per import. It never posts comments, approves work or merges branches.

## Try the example

In this folder, with RepoQL 2.0, run the following command. The example uses synthetic GitHub records and needs no credentials.

```sh
rql connector test connector.ts --fixtures suite.example.json --workspace-out ./dist/example
```

Read `dist/example/workspace/open.md`. Pull request #7 fixes a stack overflow. The lexer rewrite in #8 touches the same file. That gives you a reason to coordinate with monalisa before merging either change. Only GitHub can tell you whether they conflict.

## Install

For a laptop, install the polling package from the [public feed](https://repoql.github.io/Connectors.GitHub/index.json). You can also [download the packages and checksums](https://github.com/RepoQL/Connectors.GitHub/releases/tag/v1.0.0-preview.1) or [build your own](../../CONTRIBUTING.md).

```sh
rql connector install RepoQL.Connectors.GitHub.Pulls --source https://repoql.github.io/Connectors.GitHub/index.json --version 1.0.0-preview.1
rql connector secret set github-pulls GITHUB_TOKEN
rql import github-pulls://octo-org/octo-repo
rql import list
```

Replace `octo-org/octo-repo` with the exact owner and repository spelling on GitHub. Enter the token at the secret prompt. Repeat only the import command to add another repository. For event-driven refreshes, use the [webhook package](help/webhooks.md) instead.

### Access and retention

- Scope a [fine-grained token](https://github.com/settings/personal-access-tokens) to the repositories you need. Give it read access to **Pull requests** and **Commit statuses**. GitHub grants metadata access automatically.
- GitHub lists **Checks** read access for [GitHub App tokens](https://docs.github.com/en/rest/checks/runs#list-check-runs-for-a-git-reference). If GitHub explicitly denies check runs to your token, the import marks the gap. `check_runs_denied` stays visible even when a commit status shows a failure. Renew expiring credentials with the same secret command.
- RepoQL attaches the shared token to GET requests under `https://api.github.com/repos/`. The connector requests no local folders or model calls. The connector retains bounded patches from the changed-files response, including surrounding code.
- People with access to the index may see private code, titles, descriptions, reviews, discussions, inline replies, commit messages and authors, branch names, paths and check links. RepoQL's own indexing settings still apply. Review access before sharing a workspace.
- Each full refresh reconciles open PRs, including drafts, and those closed or merged within the previous 30 days. To stop indexing a repository, use `rql import remove github-pulls://octo-org/octo-repo` with your actual URI.

### What the agent learns

Each import supplies nine concepts and five vocabulary entries. The concepts explain blockers, check freshness, review decisions, closing references, history limits, repository paths, matching a checkout, interpreting changed lines and checking thread resolution. They travel with the connector through `teach()` in [connector.ts](connector.ts).

## First query

Ask your agent which open changes affect a directory and who might need to coordinate.

```sql
SELECT repository, number, title, author, paths, waiting_on, url
FROM github_pulls_touching('src/parser')
WHERE state IN ('open', 'draft');
```

With the repository indexed, find the guidance that applies to the PR's files.

```sql
SELECT DISTINCT headline, concept_uri
FROM github_pulls_concepts('octo-org/octo-repo', 7);
```

Read `overview.md` at the import root for the latest full refresh, `open.md` for the queue and `merged.md` for recent changes. The [query guide](help/asking.md) explains evidence, limits and refresh timing.
