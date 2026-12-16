-- Every pull request one person wrote, the open ones first, then the newest: a person's object holds only how many, and each pull request refers to it.
macro (login) table
SELECT repository, number, title, state, blocked, waiting_on, next, updated, merged, url, uri
FROM github_pulls_pulls
WHERE author = login
ORDER BY state NOT IN ('open', 'draft'), updated DESC, number
