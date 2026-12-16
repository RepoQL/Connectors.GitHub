---
description: Subscribe a GitHub repository to signed pull request refreshes through a RepoQL uplink.
tags: [github, webhook, HMAC, uplink, subscription, github-pulls]
---

# Webhook subscriptions

Use this option on a host with a public RepoQL uplink. The polling package works on a laptop without an inbound endpoint. Both packages serve the same scheme and keep polling.

## Setup

1. Install `RepoQL.Connectors.GitHub.Pulls.Webhooks.1.0.0-preview.1.nupkg` in place of the polling package. Review the webhook grant. If the polling package is already installed, review your imports and grants before changing it.
2. Set the read token with `rql connector secret set github-pulls GITHUB_TOKEN`. Use `rql connector secret set github-pulls GITHUB_WEBHOOK_SECRET` to enter a long random signing secret. Keep it in a password manager. The URL and signing secret are shared by repositories using this installation.
3. Run `rql import github-pulls://octo-org/octo-repo` with your repository. After the first refresh, run `rql connector webhook github-pulls` on the uplink host as the installing user. The last segment of the URL is a credential. Keep the URL out of logs, issues and chat.
4. In the repository's **Settings → Webhooks → Add webhook**, enter that URL, select `application/json`, enter the same signing secret and leave SSL verification enabled. Select individual events for **Pull requests**, **Pull request reviews**, **Pull request review comments**, **Issue comments**, **Check runs**, **Check suites** and **Statuses** where available. Save the active hook. [GitHub setup guide](https://docs.github.com/en/webhooks/using-webhooks/creating-webhooks)
5. Check **Recent deliveries** for a successful ping. Verify a real review or check update against the imported PR. A ping alone does not refresh a PR.

## Delivery and removal

RepoQL checks the HMAC-SHA256 signature in `X-Hub-Signature-256` before passing an event to the connector. The connector uses the repository and PR number or head SHA to fetch fresh data from GitHub. Both comment events refresh the PR even if its timestamp has not advanced. Ordinary issue comments, pings and unrelated events are ignored. The polling watermark stays unchanged. Missed deliveries reconcile on the next full refresh.

Disable or delete the hook in GitHub before removing the import. Removing an import cannot cancel a subscription on GitHub. The connector has no webhook administration permission. Rotate the signing secret on the host and in each subscribed repository together.
