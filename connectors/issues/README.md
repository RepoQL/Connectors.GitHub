# GitHub issues

Find open bugs without an owner, see what is blocking a milestone and read the discussion behind a proposed fix. One import follows one repository. The connector only reads GitHub.

## Try the example

Run this in the connector directory with RepoQL 2.0 installed. No token or network access is needed.

```sh
rql connector test connector.ts --fixtures suite.example.json --workspace-out ./dist/example
```

Open `dist/example/workspace/triage.md`. Bug #5 has one blocker and no assignee. The latest comment gives the input depth that reproduces the crash. The [pull request example](../pulls) proposes a fix in #7. The two connectors can run together or independently.

## Install

For a laptop, install the polling package from the [public feed](https://repoql.github.io/Connectors.GitHub/index.json). You can also [download the packages and checksums](https://github.com/RepoQL/Connectors.GitHub/releases/tag/v1.0.0-preview.1) or [build your own](../../CONTRIBUTING.md).

```sh
rql connector install RepoQL.Connectors.GitHub.Issues --source https://repoql.github.io/Connectors.GitHub/index.json --version 1.0.0-preview.1
rql connector secret set github-issues GITHUB_TOKEN
rql import github-issues://octo-org/octo-repo
rql import list
```

Use GitHub’s exact owner and repository spelling. Enter the token at the prompt. Repeat the import command for each additional repository. For event-driven refreshes on an uplink, use the [webhook package](help/webhooks.md).

## Find the next issue to pick up

```sql
SELECT number, title, blocked_by, milestone, url
FROM github_issues_triage
WHERE repository = 'octo-org/octo-repo' AND unassigned AND list_contains(labels, 'bug');
```

Read `overview.md` for coverage, `open.md` for activity and `triage.md` for unassigned, unlabelled or blocked work. [The query guide](help/asking.md) covers milestones, conversations and links to proposed fixes.

## Access and retention

- Select only the repositories you need on a [fine-grained token](https://github.com/settings/personal-access-tokens) with **Issues** read access. GitHub also grants repository metadata access. This scheme has its own secret, shared by its imports on this installation.
- The connector makes GET requests under `https://api.github.com/repos/`. [Issue listings](https://docs.github.com/en/rest/issues/issues#list-repository-issues) include PRs, which are discarded before storing issues or requesting comments. No local folders or model access are requested.
- People with access to the index can see private issue text, code snippets, authors, labels, assignees, milestones and comment excerpts. Review workspace sharing and indexing settings before importing.
- Polls run every 15 minutes. A daily full listing reconciles open issues and closed issues updated within the last 30 days. To remove an import, use `rql import remove github-issues://octo-org/octo-repo` with your URI. If subscribed, remove the webhook on GitHub first.

## Fork it

The limits are at the top of [connector.ts](connector.ts). Change the triage criteria in `indexes()` and [triage.sql](sql/triage.sql) together. The `teach()` method supplies six scoped concepts and four vocabulary terms. The [example](suite.example.json) and [lifecycle suite](suite.json) describe the expected results with synthetic GitHub responses.
