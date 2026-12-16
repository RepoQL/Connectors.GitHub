-- Merge candidates in the last snapshot. Verify the current head and branch rules on GitHub.
view
SELECT repository, number, title, author, approvals, ci, head_sha, status_since, updated, url, uri
FROM github_pulls_pulls
WHERE state = 'open' AND queue = 'ready'
