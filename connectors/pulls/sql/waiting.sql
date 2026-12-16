-- Follow-ups by login or @org/team. Requested reviews can be optional.
view
SELECT p.repository, json_extract_string(a.details, '$.who') AS who, json_extract_string(a.details, '$.why') AS why,
       p.number, p.title, p.blocked, p.next, p.updated, p.url, a.target_uri AS node_uri
FROM rqlobject_annotations a
JOIN github_pulls_pulls p ON p.uri = a.document_uri
WHERE a.document_kind = 'github-pulls.pull_request' AND a.rule_id = 'github-pulls.waiting-on' AND p.state IN ('open', 'draft')
