---
description: Refresh GitHub Actions runs with signed workflow_run and workflow_job events on an uplink.
tags: [github, actions, webhook, uplink, signature]
---

# Signed Actions refreshes

Use a RepoQL uplink with a public webhook address. The polling package works without an inbound URL. Both variants use the same scheme and continue polling.

1. Install `RepoQL.Connectors.GitHub.Actions.Webhooks` in place of the polling package and review the webhook grant.
2. Run `rql connector secret set github-actions GITHUB_TOKEN` with an Actions read token. Use `rql connector secret set github-actions GITHUB_WEBHOOK_SECRET` to store a long random signing secret.
3. Import a repository. After the first refresh, run `rql connector webhook github-actions` as the installing user on the uplink host. Treat the URL as a secret.
4. In the repository's **Settings → Webhooks → Add webhook**, enter the URL, select `application/json`, enter the same signing secret and keep SSL verification enabled. Choose **Workflow runs** for completion updates. Add **Workflow jobs** only if you want early failures during a run. See [GitHub's instructions](https://docs.github.com/en/webhooks/using-webhooks/creating-webhooks).
5. Check a real delivery and the corresponding imported run. A ping alone refreshes nothing.

After signature verification the connector uses the repository and run ID to read GitHub. A completed workflow triggers one targeted check. Queued, running and successful job events trigger none. Early failed or timed-out jobs in a running workflow share a five-minute cooldown. Workflow completion bypasses that cooldown. Neither kind of delivery advances the polling watermark.

Hourly polls recover new runs after missed deliveries. Weekly reconciliation checks for reruns. A missing target leaves historical results intact.

Each subscribed repository uses the installation's webhook URL and secret. Delete hooks on GitHub before removing imports. Rotate secrets on the host and GitHub together.
