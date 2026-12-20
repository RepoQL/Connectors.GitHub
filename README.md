# GitHub connectors for RepoQL

[Repositories](connectors/repositories) · [Pull requests](connectors/pulls) · [Issues](connectors/issues) · [Actions](connectors/actions) · [Releases](https://github.com/RepoQL/Connectors.GitHub/releases) · [Build and fork](CONTRIBUTING.md)

## Find a repository

Start with an organization name. `github-repositories://RepoQL` lists its public repositories without a token. The [directory](connectors/repositories) also supports a token-scoped owner or a signed-in user's repositories across organizations. Source files and CI history are separate imports.

```sql
SELECT repository, description, code_uri, actions_uri
FROM github_repositories_owned_by('RepoQL')
WHERE NOT archived AND language = 'TypeScript';
```

Install the [directory](connectors/repositories#try-it) to discover repositories. Install [Actions](connectors/actions#install), [Pulls](connectors/pulls#install) or [Issues](connectors/issues#install) to index their history.

## Who else is editing a file?

```sql
SELECT number, title, author, state, ci
FROM github_pulls_touching('src/parser/parse.c')
WHERE repository = 'octo-org/octo-repo';
```

| PR | Title | Author | State | CI |
| --- | --- | --- | --- | --- |
| #7 | Fix the parser stack overflow | octocat | open | failing |
| #8 | Rewrite the lexer | monalisa | draft | passing |

In the [offline example](connectors/pulls/suite.example.json), the two authors are working on different problems. They share exactly one file. Open `github-pulls://octo-org/octo-repo/pulls/7.rqlobject#symbol=overlaps` to see it. Open `#symbol=checks` to see what failed.

## Pull requests

[Install and use the connector](connectors/pulls) · [Query examples](connectors/pulls/help/asking.md) · [Webhook setup](connectors/pulls/help/webhooks.md)

| Package | Use it for | Access |
| --- | --- | --- |
| `RepoQL.Connectors.GitHub.Pulls` | A local review queue, updated every 15 minutes | Read-only GitHub token |
| `RepoQL.Connectors.GitHub.Pulls.Webhooks` | The same queue with event-driven refreshes between polls | Same token, an uplink and a webhook signing secret |

Both serve `github-pulls://`. Pick one per installation. Each repository gets its own import.

## Follow a change into the code

When RepoQL also indexes the repository, find open PRs editing a caller of a method. Replace the name with a qualified name or symbol URI from your index.

```sql
SELECT number, title, caller, caller_uri, patch_uri
FROM github_pulls_callers('Parser.ReadToken');
```

Read the caller and its patch together. The connector matches edited lines against the current index, which can be ahead of or behind the PR. [See which files and concepts apply](connectors/pulls/help/asking.md#follow-a-change).

## Issues

[Install and use the connector](connectors/issues) · [Query examples](connectors/issues/help/asking.md) · [Webhook setup](connectors/issues/help/webhooks.md)

Use `RepoQL.Connectors.GitHub.Issues` for polling or `RepoQL.Connectors.GitHub.Issues.Webhooks` for signed updates between polls. Both serve `github-issues://` and need Issues read access. Install either alongside the pull request connector.

In the [issue example](connectors/issues/suite.example.json), bug #5 needs an owner. In the pull request example, #7 proposes a fix. With both imports indexed, follow that link by URL, even across repositories.

```sql
SELECT number, title, pr_repository, pr_number, pr_state, pr_uri
FROM github_issues_pull_requests
WHERE repository = 'octo-org/octo-repo' AND number = 5;
```

## Investigate a failed workflow

[Actions](connectors/actions) starts with 30 days and keeps the runs, attempts, jobs and steps it observes for long-term comparisons. See [queries](connectors/actions/help/asking.md) for runner time, failure counts and PR joins. A separate [webhook package](connectors/actions/help/webhooks.md) accepts signed refreshes.

```sql
SELECT workflow, job, failed_steps, failed_attempt, passed_attempt, failed_url, passed_url
FROM github_actions_recoveries
WHERE repository = 'RepoQL/Connectors.GitHub';
```

The query matches a failed job to a later pass within the same run. It excludes ambiguous job names. The connector never downloads logs or artifacts.

## Try it offline

From a checkout with [RepoQL 2.0](https://github.com/RepoQL/RepoQL) installed, run the example without a token or a GitHub connection.

```sh
cd connectors/pulls
rql connector test connector.ts --fixtures suite.example.json --workspace-out ../../dist/example
```

Open `dist/example/workspace/open.md` from the repository root. The test also runs the file lookup above and checks which pull request overlaps #7.

## Fork a connector

Copy one directory under [connectors](connectors) with the [MIT licence](LICENSE). The package contains the compiled connector, SQL and help. Pull requests teach nine concepts and five vocabulary entries. Issues teach six concepts and four terms. The folder also includes the TypeScript and fixtures, so you can change how the queue works and replay the same example. [Build, test and package](CONTRIBUTING.md).
