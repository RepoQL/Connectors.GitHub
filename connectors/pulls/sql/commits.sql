-- Commits listed on each PR, including authorship, a bounded message and its GitHub URL. A commit may appear in multiple PRs.
view
SELECT p.repository, p.number, p.state, p.title, n.properties->>'sha' AS sha, n.properties->>'author' AS author,
       n.properties->>'message' AS message, TRY_CAST(n.properties->>'cut' AS BOOLEAN) AS truncated,
       TRY_CAST(n.properties->>'date' AS TIMESTAMP) AS authored, n.properties->>'url' AS url, n.uri AS node_uri
FROM rqlobject_nodes n JOIN github_pulls_pulls p ON p.uri = n.document_uri
WHERE n.kind = 'github-pulls.commit'
