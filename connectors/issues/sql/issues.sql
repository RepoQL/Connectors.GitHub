-- One GitHub issue per repository and number. url opens GitHub. uri opens the indexed object. Missing dependency summaries and comments still being fetched are null.
view
SELECT properties->>'repository' AS repository, CAST(properties->>'number' AS BIGINT) AS number,
       properties->>'title' AS title, properties->>'state' AS state, properties->>'reason' AS reason,
       properties->>'type' AS issue_type, properties->>'author' AS author,
       CAST(properties->'labels' AS VARCHAR[]) AS labels, CAST(properties->'assignees' AS VARCHAR[]) AS assignees,
       properties->>'milestone' AS milestone, CAST(properties->>'milestone_number' AS BIGINT) AS milestone_number,
       CAST(properties->>'due' AS TIMESTAMP) AS milestone_due, CAST(properties->>'locked' AS BOOLEAN) AS locked,
       CAST(properties->>'sub_issues' AS BIGINT) AS sub_issues, CAST(properties->>'completed_sub_issues' AS BIGINT) AS completed_sub_issues,
       CAST(properties->>'blocked_by' AS BIGINT) AS blocked_by, CAST(properties->>'blocking' AS BIGINT) AS blocking,
       CAST(properties->>'comments' AS BIGINT) AS comments, CAST(properties->>'comments_complete' AS BOOLEAN) AS comments_complete,
       CAST(properties->>'body_cut' AS BOOLEAN) AS body_cut, CAST(properties->>'created' AS TIMESTAMP) AS opened,
       CAST(properties->>'updated' AS TIMESTAMP) AS updated, CAST(properties->>'closed' AS TIMESTAMP) AS closed,
       properties->>'url' AS url, uri
FROM rqlobject_documents
WHERE kind = 'github-issues.issue'
