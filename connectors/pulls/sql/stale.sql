-- The open pull requests with no activity, no edit, push, review or comment, for at least this many days before now, the quietest first. Instants are UTC, and idle_days counts whole days of UTC time, whatever the connection's time zone.
macro (days) table
SELECT repository, number, title, state, CAST(floor((epoch(now()) - epoch(updated)) / 86400) AS BIGINT) AS idle_days, blocked, waiting_on, updated, url
FROM github_pulls_pulls
WHERE state IN ('open', 'draft') AND epoch(updated) <= epoch(now()) - CAST(days AS DOUBLE) * 86400
ORDER BY updated, number
