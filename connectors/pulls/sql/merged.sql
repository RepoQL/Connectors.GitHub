-- The pull requests merged in the last this many days before now, the newest first, with who merged each, its size and the areas of code it changed. Instants are UTC, whatever the connection's time zone. The import holds 30 days of them.
macro (days) table
SELECT repository, number, title, author, merged, merged_by, changed_files, additions, deletions, areas, closes, url
FROM github_pulls_pulls
WHERE state = 'merged' AND epoch(merged) >= epoch(now()) - CAST(days AS DOUBLE) * 86400
ORDER BY merged DESC, number
