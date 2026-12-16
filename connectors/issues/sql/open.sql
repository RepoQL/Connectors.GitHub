-- Open issues ordered by last activity, newest first. PRs are excluded.
view
SELECT * FROM github_issues_issues WHERE state = 'open' ORDER BY updated DESC, repository, number
