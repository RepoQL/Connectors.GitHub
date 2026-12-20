# GitHub Actions

Find a failed CI step, see whether the same job passed on a later attempt and compare runner time across workflows. One import follows one repository. Each run links to GitHub and the commit it tested.

## Try it offline

Run this from the connector directory with RepoQL 2.0.

```sh
rql connector test connector.ts --fixtures suite.example.json --workspace-out ./dist/example
```

Open `dist/example/workspace/overview.md`. The example uses two public runs of this repository's verification workflow. Run #1 failed during packaging, 45 seconds into that step. The later run used a different commit. A later green build alone does not show that retrying the original commit would have worked.

## Install

Install the polling package from the public feed or [build it locally](../../CONTRIBUTING.md#build-the-packages). Create a [fine-grained token](https://github.com/settings/personal-access-tokens) with **Actions** read access to selected repositories. Enter it at the prompt.

```sh
rql connector install RepoQL.Connectors.GitHub.Actions --source https://repoql.github.io/Connectors.GitHub/index.json
rql connector secret set github-actions GITHUB_TOKEN
rql import github-actions://RepoQL/Connectors.GitHub
rql import list
```

Use GitHub's exact spelling. Repeat the import for additional repositories. The token is shared by Actions imports on the installation. For targeted refreshes between polls, use the [signed webhook package](help/webhooks.md) instead.

```sql
SELECT workflow, job, failed_steps, attempt, head_sha, url
FROM github_actions_failures
WHERE repository = 'RepoQL/Connectors.GitHub'
ORDER BY completed DESC;
```

The [query guide](help/asking.md) covers retries, step timings, runner totals and pull requests.

## Coverage and cost

- The first pass reads 30 days of [workflow runs](https://docs.github.com/en/rest/actions/workflow-runs#list-workflow-runs-for-a-repository) and [jobs across attempts](https://docs.github.com/en/rest/actions/workflow-jobs#list-jobs-for-a-workflow-run). It retains observed history for the life of this import, including records GitHub later removes. Recreating the import starts a new history.
- Polling checks every 15 minutes. The signed webhook package checks hourly between deliveries. A quiet poll makes one listing request per repository. It starts two minutes before the last successful poll and catches up after downtime. Up to eight older unfinished runs get individual checks, least recently checked first.
- A weekly pass checks the last 30 days for reruns that retain their original creation time. Older reruns can be missed without a workflow completion event. A refresh reuses unchanged job details. It reads up to 100 runs or jobs per page and splits busy time ranges before GitHub's 1,000-result search limit. A run above 1,000 jobs across attempts fails the refresh explicitly.
- Both packages request a limit of 30 API calls per minute and respect GitHub's retry responses. The initial import can take time on a busy repository. Check `rql import list` for progress and freshness.
- Only GitHub GET requests are used. People with workspace access can see private workflow, branch, job, step and runner names, runner groups and labels, commit SHAs, associated PR numbers and timings. Step names can include command text. Raw logs, artifacts and test reports are never downloaded. Individual test failures generally require other evidence.
- The connector requests no local folders or model access. To remove an import use `rql import remove github-actions://RepoQL/Connectors.GitHub` with your repository. Delete any associated webhook on GitHub first.
