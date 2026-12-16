-- One contiguous run of changed lines on one side of a patch. Excludes context. Read patch_uri for the actual diff. Lines are one-based and inclusive.
view
WITH spans AS (
  SELECT p.repository, p.number, p.state, p.title, p.head_sha, p.url, p.files_complete, p.patches_complete,
         n.properties->>'path' AS path, n.properties->>'previous' AS previous_path, n.uri AS patch_uri,
         TRY_CAST(n.properties->>'partial' AS BOOLEAN) AS partial,
         unnest(TRY_CAST(n.properties->'ranges' AS INTEGER[][])) AS span
  FROM rqlobject_nodes n JOIN github_pulls_pulls p ON p.uri = n.document_uri
  WHERE n.kind = 'github-pulls.patch'
)
SELECT repository, number, state, title, head_sha, url, files_complete, patches_complete, path, previous_path,
       CASE WHEN span[1] > 0 THEN coalesce(previous_path, path) ELSE path END AS indexed_path,
       CASE WHEN span[1] > 0 THEN 'removed' ELSE 'added' END AS side,
       greatest(span[1], span[3]) AS first_line, greatest(span[2], span[4]) AS last_line,
       patch_uri, partial
FROM spans
