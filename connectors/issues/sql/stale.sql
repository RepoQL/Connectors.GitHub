-- Open issues with no GitHub update for at least this many days, oldest first. Counts whole 24-hour periods.
macro (days) table
SELECT *, CAST(floor((epoch(now()) - epoch(updated)) / 86400) AS BIGINT) AS idle_days
FROM github_issues_open
WHERE epoch(updated) <= epoch(now()) - CAST(days AS DOUBLE) * 86400 ORDER BY updated, repository, number
