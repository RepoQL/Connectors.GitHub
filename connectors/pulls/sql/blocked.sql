-- Known blockers on open pull requests and drafts. Candidates are possible explanations for branch protection. Use queue = 'verify' in github_pulls_pulls for uncertain cases.
view
SELECT repository, number, title, state, blocked, candidates, waiting_on, next, ci, review, failing, head_sha, status_since, updated, url, uri
FROM github_pulls_pulls
WHERE queue = 'blocked'
