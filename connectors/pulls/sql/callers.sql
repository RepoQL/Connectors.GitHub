-- Open PRs whose changed lines intersect a direct caller of a qualified name or exact symbol URI. Check the candidate against the linked patch. One row per PR, caller and target.
macro (callee) table
SELECT DISTINCT s.repository, s.number, s.title, s.state, s.qualified_name AS caller, s.symbol_uri AS caller_uri,
       t.uri AS target_uri, s.patch_uri, s.url, s.files_complete, s.patches_complete
FROM github_pulls_symbols s
JOIN edge e ON e.source_node_id = s.symbol_id AND e.type = 'CALLS'
JOIN Functions t ON e.destination_node_id = t.node_id
WHERE s.state IN ('open', 'draft') AND s.symbol_kind = 'function' AND (t.uri = callee OR t.qualified_name = callee)
