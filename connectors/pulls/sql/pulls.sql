-- One row per PR. Join on repository and number. Queue is ready, verify or blocked for analysed open PRs, including drafts. status_since is the start of the observed check state. url opens GitHub and uri opens the indexed object.
view
WITH changed AS (
  SELECT uri, json_extract_string(properties, '$.repository') AS repository, TRY_CAST(json_extract_string(properties, '$.number') AS BIGINT) AS number,
         unnest(TRY_CAST(json_extract(properties, '$.paths') AS VARCHAR[])) AS path
  FROM rqlobject_documents
  WHERE kind = 'github-pulls.pull_request' AND json_extract_string(properties, '$.state') IN ('open', 'draft'))
SELECT json_extract_string(properties, '$.repository') AS repository,
       TRY_CAST(json_extract_string(properties, '$.number') AS BIGINT) AS number,
       json_extract_string(properties, '$.title') AS title,
       json_extract_string(properties, '$.state') AS state,
       json_extract_string(properties, '$.author') AS author,
       json_extract_string(properties, '$.head_sha') AS head_sha,
       json_extract_string(properties, '$.queue') AS queue,
       TRY_CAST(json_extract(properties, '$.patches_complete') AS BOOLEAN) AS patches_complete,
       TRY_CAST(json_extract(properties, '$.comments_complete') AS BOOLEAN) AS comments_complete,
       TRY_CAST(json_extract(properties, '$.inline_complete') AS BOOLEAN) AS inline_complete,
       TRY_CAST(json_extract(properties, '$.commits_complete') AS BOOLEAN) AS commits_complete,
       TRY_CAST(json_extract(properties, '$.files_complete') AS BOOLEAN) AS files_complete,
       TRY_CAST(json_extract(properties, '$.check_runs_denied') AS BOOLEAN) AS check_runs_denied,
       TRY_CAST(json_extract(properties, '$.changes_requested') AS VARCHAR[]) AS changes_requested,
       TRY_CAST(json_extract(properties, '$.blocked') AS VARCHAR[]) AS blocked,
       TRY_CAST(json_extract(properties, '$.candidates') AS VARCHAR[]) AS candidates,
       TRY_CAST(json_extract(properties, '$.waiting_on') AS VARCHAR[]) AS waiting_on,
       json_extract_string(properties, '$.next') AS next,
       json_extract_string(properties, '$.review') AS review,
       json_extract_string(properties, '$.ci') AS ci,
       json_extract_string(properties, '$.mergeable') AS mergeable,
       TRY_CAST(json_extract(properties, '$.reviewers') AS VARCHAR[]) AS reviewers,
       TRY_CAST(json_extract(properties, '$.approvals') AS VARCHAR[]) AS approvals,
       TRY_CAST(json_extract(properties, '$.failing') AS VARCHAR[]) AS failing,
       CASE WHEN json_extract_string(properties, '$.state') IN ('open', 'draft') THEN coalesce(o.overlaps, []) END AS overlaps,
       TRY_CAST(json_extract(properties, '$.closes') AS VARCHAR[]) AS closes,
       TRY_CAST(json_extract(properties, '$.areas') AS VARCHAR[]) AS areas,
       TRY_CAST(json_extract(properties, '$.paths') AS VARCHAR[]) AS paths,
       TRY_CAST(json_extract(properties, '$.labels') AS VARCHAR[]) AS labels,
       json_extract_string(properties, '$.head') AS head,
       json_extract_string(properties, '$.base') AS base,
       TRY_CAST(json_extract_string(properties, '$.changed_files') AS BIGINT) AS changed_files,
       TRY_CAST(json_extract_string(properties, '$.additions') AS BIGINT) AS additions,
       TRY_CAST(json_extract_string(properties, '$.deletions') AS BIGINT) AS deletions,
       TRY_CAST(json_extract_string(properties, '$.opened') AS TIMESTAMP) AS opened,
       TRY_CAST(json_extract_string(properties, '$.updated') AS TIMESTAMP) AS updated,
       TRY_CAST(json_extract_string(properties, '$.merged') AS TIMESTAMP) AS merged,
       json_extract_string(properties, '$.merged_by') AS merged_by,
       TRY_CAST(json_extract_string(properties, '$.closed') AS TIMESTAMP) AS closed,
       TRY_CAST(json_extract_string(properties, '$.status_since') AS TIMESTAMP) AS status_since,
       json_extract_string(properties, '$.url') AS url,
       d.uri
FROM rqlobject_documents d
LEFT JOIN (SELECT a.uri, list_sort(list(DISTINCT b.number)) AS overlaps
           FROM changed a JOIN changed b ON b.repository = a.repository AND b.path = a.path AND b.number <> a.number
           GROUP BY a.uri) o ON o.uri = d.uri
WHERE d.kind = 'github-pulls.pull_request'
