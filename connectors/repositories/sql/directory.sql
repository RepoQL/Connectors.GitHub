-- One row per directory and repository ID. The *_uri columns offer separate imports. Only uri opens this directory entry.
view
WITH repos AS (
  SELECT properties->>'directory' AS directory, properties->>'access_mode' AS access_mode,
         CAST(properties->>'id' AS BIGINT) AS repository_id, properties->>'repository' AS repository,
         properties->>'owner' AS owner, properties->>'name' AS name, properties->>'description' AS description,
         properties->>'language' AS language, CAST(properties->'topics' AS VARCHAR[]) AS topics,
         properties->>'license' AS license, properties->>'visibility' AS visibility,
         CAST(properties->>'archived' AS BOOLEAN) AS archived, CAST(properties->>'disabled' AS BOOLEAN) AS disabled,
         CAST(properties->>'fork' AS BOOLEAN) AS fork, CAST(properties->>'has_issues' AS BOOLEAN) AS has_issues,
         properties->>'default_branch' AS default_branch, CAST(properties->>'pushed' AS TIMESTAMP) AS pushed,
         CAST(properties->>'updated' AS TIMESTAMP) AS updated, CAST(properties->>'admin' AS BOOLEAN) AS admin,
         CAST(properties->>'maintain' AS BOOLEAN) AS maintain, CAST(properties->>'push' AS BOOLEAN) AS push,
         CAST(properties->>'triage' AS BOOLEAN) AS triage, CAST(properties->>'pull' AS BOOLEAN) AS pull,
         properties->>'url' AS url, uri
  FROM rqlobject_documents WHERE kind = 'github-repositories.repository'
)
SELECT *, 'github://' || repository AS code_uri, 'github-actions://' || repository AS actions_uri,
       'github-pulls://' || repository AS pulls_uri, CASE WHEN has_issues THEN 'github-issues://' || repository END AS issues_uri
FROM repos
