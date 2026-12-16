-- Every pull request that changes a folder of code, the area its object refers to, such as src/parser or (top) for the files at the root: the open ones first, then the newest. An area's object holds only how many.
macro (folder) table
SELECT repository, number, title, state, author, blocked, "overlaps", updated, merged, url, uri
FROM github_pulls_pulls
WHERE list_contains(areas, folder)
ORDER BY state NOT IN ('open', 'draft'), updated DESC, number
