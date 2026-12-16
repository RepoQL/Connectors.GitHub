-- One discussion or inline comment per row. Group inline replies by repository, number and thread_id. GitHub resolution is unknown.
view
SELECT p.repository, p.number, p.state, p.title,
       TRY_CAST(n.properties->>'id' AS BIGINT) AS comment_id,
       TRY_CAST(n.properties->>'thread' AS BIGINT) AS thread_id,
       TRY_CAST(n.properties->>'reply' AS BIGINT) AS reply_to,
       TRY_CAST(n.properties->>'review' AS BIGINT) AS review_id,
       n.properties->>'author' AS author, n.properties->>'body' AS body, TRY_CAST(n.properties->>'cut' AS BOOLEAN) AS truncated,
       TRY_CAST(n.properties->>'created' AS TIMESTAMP) AS created, n.properties->>'path' AS path,
       n.properties->>'side' AS side, TRY_CAST(n.properties->>'line' AS BIGINT) AS line_number,
       TRY_CAST(n.properties->>'original_line' AS BIGINT) AS original_line, n.properties->>'commit' AS commit_sha,
       n.properties->>'url' AS url, n.uri AS node_uri
FROM rqlobject_nodes n JOIN github_pulls_pulls p ON p.uri = n.document_uri
WHERE n.kind = 'github-pulls.comment'
