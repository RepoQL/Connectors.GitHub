-- Candidate functions and types intersecting an edited line in the matching repository. Each row is a span, not proof of identical revisions. Check patch_uri against symbol_uri.
view
WITH symbols AS (
  SELECT node_id AS symbol_id, uri, qualified_name, start_line, end_line, 'function' AS symbol_kind FROM Functions
  UNION ALL
  SELECT node_id AS symbol_id, uri, qualified_name, start_line, end_line, 'type' AS symbol_kind FROM Types
)
SELECT e.*, f.file_uri, f.node_uri, s.symbol_id, s.uri AS symbol_uri, s.qualified_name, s.symbol_kind, s.start_line, s.end_line
FROM github_pulls_edits e JOIN github_pulls_indexed f USING (repository, number, path, indexed_path)
JOIN symbols s ON split_part(s.uri, '#', 1) = f.file_uri AND s.start_line <= e.last_line AND s.end_line >= e.first_line
