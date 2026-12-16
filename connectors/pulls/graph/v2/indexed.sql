-- One changed file matched to an indexed path in the same repository. A rename can match both sides. file_uri is current, code is fixed at a GitHub revision.
view
WITH paths AS (
  SELECT repository, number, state, path, code, node_uri, unnest(list_distinct([path, previous_path])) AS indexed_path
  FROM github_pulls_changes
)
SELECT p.*, f.uri AS file_uri
FROM paths p JOIN Files f ON f.mount_id = 'github.com/' || lower(p.repository) AND f.path = p.indexed_path
