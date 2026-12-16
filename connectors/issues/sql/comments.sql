-- Retained issue comments, including each author's GitHub login, the text and a direct link. Check comments_complete for missing records and truncated for a shortened comment.
view
SELECT i.repository, i.number, i.state, i.title, i.comments_complete,
       CAST(n.properties->>'id' AS BIGINT) AS comment_id, n.properties->>'author' AS author, n.properties->>'body' AS body,
       CAST(n.properties->>'created' AS TIMESTAMP) AS created, CAST(n.properties->>'updated' AS TIMESTAMP) AS updated,
       CAST(n.properties->>'truncated' AS BOOLEAN) AS truncated, n.properties->>'url' AS url, n.uri AS node_uri
FROM rqlobject_nodes n JOIN github_issues_issues i ON n.document_uri = i.uri
WHERE n.kind = 'github-issues.comment'
