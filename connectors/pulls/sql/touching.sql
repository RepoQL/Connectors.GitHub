-- Pull requests changing a file or a directory. Includes drafts and recent history. Matches both sides of a rename. Check files_complete before ruling out other changes.
macro (path_prefix) table
WITH matches AS (
  SELECT repository, number, list(path ORDER BY path) AS paths
  FROM github_pulls_changes
  WHERE path = path_prefix OR starts_with(path, rtrim(path_prefix, '/') || '/')
     OR previous_path = path_prefix OR starts_with(previous_path, rtrim(path_prefix, '/') || '/')
  GROUP BY repository, number
)
SELECT p.repository, p.number, p.title, p.author, p.state, p.queue, p.ci, p.blocked, p.waiting_on, p.next,
       m.paths, p.files_complete, p.updated, p.url, p.uri
FROM matches m JOIN github_pulls_pulls p USING (repository, number)
ORDER BY p.state NOT IN ('open', 'draft'), p.updated DESC, p.repository, p.number
