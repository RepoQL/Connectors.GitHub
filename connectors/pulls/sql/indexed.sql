-- One changed file matched to an indexed path in the same repository. A rename can match both sides. file_uri is current, code is fixed at a GitHub revision.
view
WITH paths AS (
  SELECT repository, number, state, path, code, node_uri, unnest(list_distinct([path, previous_path])) AS indexed_path
  FROM github_pulls_changes
)
SELECT p.*, f.uri AS file_uri
FROM paths p JOIN Filesystems m ON lower(m.id) = 'github.com/' || lower(p.repository)
JOIN Files f ON f.uri = m.uri || p.indexed_path
