# Working on GitHub connectors

Start in [connectors/issues](connectors/issues) for a small reader or [connectors/pulls](connectors/pulls) for graph queries. The suite has no npm dependencies. Use [Node.js](.node-version) and the [pinned RepoQL CLI](scripts/repoql.lock.json) to reproduce CI.

## Follow a file

Run the [example](connectors/pulls/suite.example.json) from the repository root.

```sh
rql connector test connectors/pulls/connector.ts --fixtures connectors/pulls/suite.example.json --workspace-out dist/example
```

Open `dist/example/workspace/open.md`. Find the link from the parser fix to the lexer rewrite. Trace it through [connector.ts](connectors/pulls/connector.ts).

| Boundary | What to look for |
| --- | --- |
| `fetch` | The listing queues work. Keep PR details, patches and conversations bounded. A rate limit preserves the cursor. A full pass retires missing PRs only after all pages succeed. |
| `analyze` | `overlapsOf` joins paths within one repository. `statusOf` separates the merge state from possible explanations and suggested follow-ups. |
| `render` | `pullObject` links the PR to its files and neighbours. Parent objects keep counts so their size stays bounded as more PRs arrive. |
| [touching.sql](connectors/pulls/sql/touching.sql) | The query matches whole path components and either side of a rename. [overlaps.sql](connectors/pulls/sql/overlaps.sql) lists every shared current path. |

Try changing the second PR's file name in a copy of the example. The overlap assertion should fail while the review still exists. Keep a small test for the question your fork answers.

## Check a change

```sh
node --test scripts/*.test.ts
rql connector test connectors/pulls/connector.ts --fixtures connectors/pulls/suite.json
```

The [main suite](connectors/pulls/suite.json) uses synthetic values shaped like [GitHub REST responses](https://docs.github.com/en/rest/pulls/pulls). The webhook package replays its targeted refreshes through [recorded event shapes](connectors/pulls/events.json). The test kit starts after transport authentication. It cannot prove public delivery or signature validation.

## Follow an issue

```sh
rql connector test connectors/issues/connector.ts --fixtures connectors/issues/suite.example.json --workspace-out dist/issue-example
rql connector test connectors/issues/connector.ts --fixtures connectors/issues/suite.json
rql connector test connectors/issues/connector.ts --fixtures connectors/issues/suite.paging.json
```

Read `dist/issue-example/workspace/triage.md`. The issue URL for #5 also appears in the closing references on PR #7. [The join](connectors/issues/sql/pull_requests.sql) uses the common object catalog so the Issues connector works even when Pulls is absent. The pagination fixture covers a full page of PRs followed by a single issue with 101 comments.

## Check the directory and CI history

```sh
rql connector test connectors/repositories/connector.ts --fixtures connectors/repositories/suite.example.json
rql connector test connectors/actions/connector.ts --fixtures connectors/actions/suite.example.json
```

The public directory fixture contains projected GitHub metadata. Keep public output independent of the viewer and the clock. The authenticated fixtures exercise owner filtering, account matching, partial SSO results and revoked access. Never commit private directory entries.

The Actions example follows a packaging failure through its workflow, job and step. The lifecycle suite covers warm polls, throttling and missing targets. The webhook build replays the targeted reads. The retry fixture starts from database rows to test matching without attributing synthetic attempts to a real workflow.

## Build the packages

Commit the source you want to identify in the package metadata. Move any previous packages out of `dist`, then run the following command from a checkout with a GitHub origin.

```sh
node scripts/package.ts
```

It stages each manifest separately, checks the source example, builds the package, inspects its contents and runs the suites against the package. Find the seven `.nupkg` files and `SHA256SUMS` in `dist`. For a single polling build while iterating, run `rql connector pack connectors/pulls/connector.ts --out dist`.

## Fork or add a connector

Copy one directory under `connectors/` and keep the MIT licence. Choose unique package IDs in the manifests. Use a different scheme if both connectors should coexist. Update the URI literals, SQL prefixes, help and fixtures with it. Start at **Customise here** for retention and display limits. Increase `recordsVersion` when older stored rows lack data the new code needs.

A new folder supplies a manifest, connector, README, help, SQL, a small `suite.example.json` and a full `suite.json`. Verification discovers the folder automatically. Keep network grants in the manifests and secrets out of source, tests and logs.

## Release and feed

Verification produces packages for review. Neither pushes nor tags publish them. Enable immutable releases. When verification succeeds on **main**, run **Prepare a release draft** on that commit. It checks the package versions and checksums and attaches the verified build to a draft. Review the files and edit the release notes before publishing it on GitHub. Keep previous releases available. Each package name and version must be unique.

Choose **GitHub Actions** as the Pages source. Manually run **Rebuild the connector feed** on main after publishing a release. The workflow reads published packages, requires immutable releases, compares the bytes to both the GitHub digest and checksum file, rebuilds the NuGet v3 feed with RepoQL and checks its contents. Only the deployment job gets Pages write access. A fork uses its own owner and repository for the feed URL.

After deployment, check the public service index and test the exact preview anonymously from this checkout.

```sh
rql connector test RepoQL.Connectors.GitHub.Pulls --source https://repoql.github.io/Connectors.GitHub/index.json --version 1.0.0-preview.1 --fixtures connectors/pulls/suite.example.json
```
