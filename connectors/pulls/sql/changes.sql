-- One row per pull request and each file it changes, from the file nodes of its object: path relative to the repository's root, change (added, modified, removed, renamed), additions, deletions, area (the first two folders of the path), code (the file's GitHub address at the pull request's commit, or at its base for a removed file), and the pull request's state.
view
SELECT p.repository, p.number, p.title, p.state, json_extract_string(n.properties, '$.path') AS path,
       json_extract_string(n.properties, '$.previous') AS previous_path,
       json_extract_string(n.properties, '$.change') AS change, TRY_CAST(json_extract_string(n.properties, '$.additions') AS BIGINT) AS additions,
       TRY_CAST(json_extract_string(n.properties, '$.deletions') AS BIGINT) AS deletions, json_extract_string(n.properties, '$.area') AS area,
       json_extract_string(n.properties, '$.code') AS code, p.areas, p.merged, p.updated, p.url, n.uri AS node_uri
FROM rqlobject_nodes n
JOIN github_pulls_pulls p ON p.uri = n.document_uri
WHERE n.kind = 'github-pulls.file'
