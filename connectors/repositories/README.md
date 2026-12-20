# GitHub repository directory

Find the repository you need before importing code. Search by owner, topic, primary language or description. Every result has a GitHub link and import addresses for source code, issues, pull requests and Actions.

## Choose the directory

| Import | Lists | Credentials |
| --- | --- | --- |
| `github-repositories://RepoQL` | Public repositories of the organization or user | None |
| `github-repositories://RepoQL/accessible` | Repositories belonging to that owner in the token's affiliation list | Metadata read |
| `github-repositories://octocat/affiliations` | Repositories the signed-in user owns, collaborates on or accesses through organizations | Metadata read for that login |

Replace the owner or login with a real GitHub name. Use GitHub’s exact spelling. Other readers of the same public directory then use the same embedding source. The public import never sends a token. The two authenticated imports use separate roots and separate token grants. Avoid an overlapping import unless you need both perspectives.

## Try it

With RepoQL 2.0, run the [offline example](suite.example.json) from this directory.

```sh
rql connector test connector.ts --fixtures suite.example.json --workspace-out ./dist/example
```

Install from the public feed or [build locally](../../CONTRIBUTING.md#build-the-packages). The public directory requires no token.

```sh
rql connector install RepoQL.Connectors.GitHub.Repositories --source https://repoql.github.io/Connectors.GitHub/index.json
rql import github-repositories://RepoQL
rql import list
```

Find the project that indexes earlier agent conversations.

```sql
SELECT repository, description, code_uri, actions_uri
FROM github_repositories_topic('codex')
WHERE description ILIKE '%conversations%';
```

Read the [query guide](help/asking.md) for ownership and activity. Import the returned `code_uri` separately if you need the files. A directory import never clones a repository or reads its issues, PRs or workflow runs.

## Include private repositories

Create a [fine-grained token](https://github.com/settings/personal-access-tokens) with **Metadata** read access to selected repositories. Set it for exactly the import you intend to use. Enter the token at the prompt.

```sh
rql connector secret set github-repositories GITHUB_TOKEN --for github-repositories://RepoQL/accessible
rql import github-repositories://RepoQL/accessible
```

For a cross-owner directory, use your own login followed by `/affiliations` in both commands. The connector verifies that login against GitHub. The token and organization policy can restrict the result. A missing entry does not prove a repository is absent.

## Data and refreshes

- The public directory requests [public organization repositories](https://docs.github.com/en/rest/repos/repos#list-organization-repositories) and tries a public user listing when GitHub returns 404 on the first organization page. It rejects non-public and unrelated results.
- The authenticated modes page through [the token's affiliated repositories](https://docs.github.com/en/rest/repos/repos#list-repositories-for-the-authenticated-user). The owner filter runs before storage. An affiliations import also reads the current login. Readers of the workspace can see private metadata and the permission flags GitHub returns. These flags describe the viewer and do not grant write access.
- Each hourly listing reconciles the directory by repository ID. A successful listing removes entries whose access was revoked. Failed requests and partial SSO results leave old entries available. Check `rql import list` for freshness. To stop sharing immediately, remove the import with `rql import remove` and its URI.
- The connector makes read-only GitHub API calls and requests no local folders or model access.
