-- The open pull requests waiting on one login or one @org/team: those whose review is requested of them, and theirs that wait on them to act, the longest idle first.
macro (who_waited_on) table
SELECT repository, number, title, why, blocked, next, updated, url
FROM github_pulls_waiting
WHERE who = who_waited_on
ORDER BY updated, number
