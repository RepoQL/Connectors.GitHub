# GitHub connectors for RepoQL

Before you edit a file, find out who else is changing it.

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

## Try it offline

From a checkout with [RepoQL](https://github.com/RepoQL/RepoQL) installed, run the example without a token or a GitHub connection.

```sh
cd connectors/pulls
rql connector test connector.ts --fixtures suite.example.json --workspace-out ../../dist/example
```

Open `dist/example/workspace/open.md` from the repository root. The test also runs the file lookup above and checks which pull request overlaps #7.

## Fork a connector

Copy [connectors/pulls](connectors/pulls) with the [MIT licence](LICENSE). The package contains the compiled connector, SQL and help. Each import teaches the agent nine concepts and five vocabulary entries. The folder also includes the TypeScript and fixtures, so you can change how the queue works and replay the same example. [Build, test and package](CONTRIBUTING.md).
