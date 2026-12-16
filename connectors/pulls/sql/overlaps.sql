-- Open PRs changing the same files as a given PR, including drafts. Shared paths are evidence of overlap, not proof of a conflict.
macro (repo_name, pull_number) table
WITH shared AS (
  SELECT b.repository, b.number, list(b.path ORDER BY b.path) AS shared_paths
  FROM github_pulls_changes a
  JOIN github_pulls_changes b ON a.repository = b.repository AND a.path = b.path AND a.number <> b.number
  WHERE a.repository = repo_name AND a.number = pull_number
    AND a.state IN ('open', 'draft') AND b.state IN ('open', 'draft')
  GROUP BY b.repository, b.number
)
SELECT p.repository, p.number, p.title, p.author, p.state, p.queue, p.ci, shared_paths, p.files_complete, p.url, p.uri
FROM shared JOIN github_pulls_pulls p USING (repository, number)
ORDER BY len(shared_paths) DESC, p.number
