-- One available patch per changed file. The patch column holds the literal unified diff before Markdown escaping. Check partial and patches_complete for gaps.
view
SELECT p.repository, p.number, p.state, p.head_sha, p.patches_complete,
       n.properties->>'path' AS path, n.properties->>'previous' AS previous_path,
       n.properties->>'body' AS patch, TRY_CAST(n.properties->>'partial' AS BOOLEAN) AS partial,
       n.uri AS patch_uri
FROM rqlobject_nodes n JOIN github_pulls_pulls p ON p.uri = n.document_uri
WHERE n.kind = 'github-pulls.patch'
