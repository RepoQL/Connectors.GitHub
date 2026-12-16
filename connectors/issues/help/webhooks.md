---
description: Refresh a GitHub issue from signed issue and comment events on a RepoQL uplink.
tags: [github, issues, webhooks, uplink, HMAC]
---

# Webhook subscriptions

Use the webhook package on a publicly reachable RepoQL uplink. Both variants keep polling and serve the same scheme. Install one per machine.

1. Install `RepoQL.Connectors.GitHub.Issues.Webhooks.1.0.0-preview.1.nupkg` in place of the polling package. Review its webhook grant.
2. Set the read token with `rql connector secret set github-issues GITHUB_TOKEN` and a separate random signing secret with `rql connector secret set github-issues GITHUB_WEBHOOK_SECRET`. Enter both at the prompts.
3. Run `rql import github-issues://octo-org/octo-repo` with the exact repository spelling. After the first refresh, run `rql connector webhook github-issues` as the installing user. Treat the URL as a credential. The URL and signing secret are shared by this installation’s Issues imports.
4. In GitHub’s **Settings → Webhooks → Add webhook**, use the URL and signing secret, select `application/json`, keep SSL verification enabled and select **Issues** and **Issue comments**. [GitHub setup instructions](https://docs.github.com/en/webhooks/using-webhooks/creating-webhooks)
5. Check **Recent deliveries**. After the ping, verify a real comment edit or issue change against the imported object.

RepoQL verifies the HMAC-SHA256 signature before routing. The handler ignores pings, PR comments and unrelated events. It refetches the issue from GitHub and leaves the polling watermark alone. A deleted or inaccessible issue can remain visible until the next successful full listing.

Disable or delete the GitHub webhook before removing an import. The connector has no webhook administration permission. Rotate the secret on the host and each subscribed repository together.
