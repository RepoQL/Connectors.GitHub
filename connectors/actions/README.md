# GitHub Actions

Find a failed CI step, see whether the same job passed on a later attempt and compare runner time across workflows. One import follows one repository. Each run links to GitHub and the commit it tested.

## Try it offline

Run this from the connector directory with RepoQL 2.0.

```sh
rql connector test connector.ts --fixtures suite.example.json --workspace-out ./dist/example
```

Open `dist/example/workspace/overview.md`. The example uses two public runs of this repository's verification workflow. Run #1 failed during packaging, 45 seconds into that step. The later run used a different commit. A later green build alone does not show that retrying the original commit would have worked.

## Install

From a [local build](../../CONTRIBUTING.md), install the polling package. Create a [fine-grained token](https://github.com/settings/personal-access-tokens) with **Actions** read access to selected repositories. Enter it at the prompt.

```sh
rql connector install dist/RepoQL.Connectors.GitHub.Actions.1.0.0-preview.2.nupkg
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

- The connector reads [workflow runs](https://docs.github.com/en/rest/actions/workflow-runs#list-workflow-runs-for-a-repository) created in the last 30 days and [jobs from all attempts](https://docs.github.com/en/rest/actions/workflow-jobs#list-jobs-for-a-workflow-run). A rerun of an older workflow stays outside the window. The overview shows the last completed listing.
- Every 15 minutes it lists runs again to catch reruns. The first pass reads up to 100 runs per page, then one page per 100 jobs for each run. Busy time ranges are divided to avoid GitHub's 1,000-result search limit. Later polls reuse completed jobs for unchanged runs. A run above 1,000 jobs across attempts fails the refresh explicitly.
- Only GitHub GET requests are used. People with workspace access can see private workflow, branch, job, step and runner names, runner groups and labels, commit SHAs, associated PR numbers and timings. Step names can include command text. Raw logs, artifacts and test reports are never downloaded. Individual test failures generally require other evidence.
- The connector requests no local folders or model access. To remove an import use `rql import remove github-actions://RepoQL/Connectors.GitHub` with your repository. Delete any associated webhook on GitHub first.
