-- Latest workflow result per run. attempt is the latest attempt number. Jobs include previous attempts and can still be pending.
view
SELECT properties->>'repository' AS repository, CAST(properties->>'run_id' AS BIGINT) AS run_id,
       CAST(properties->>'workflow_id' AS BIGINT) AS workflow_id, properties->>'workflow' AS workflow,
       properties->>'workflow_path' AS workflow_path, CAST(properties->>'run_number' AS BIGINT) AS run_number,
       CAST(properties->>'attempt' AS BIGINT) AS attempt, properties->>'event' AS event, properties->>'branch' AS branch,
       properties->>'head_sha' AS head_sha, CAST(properties->'pulls' AS BIGINT[]) AS pulls,
       properties->>'status' AS status, properties->>'conclusion' AS conclusion,
       CAST(properties->>'created' AS TIMESTAMP) AS created, CAST(properties->>'started' AS TIMESTAMP) AS started,
       CAST(properties->>'updated' AS TIMESTAMP) AS updated, CAST(properties->>'jobs_complete' AS BOOLEAN) AS jobs_complete,
       properties->>'url' AS url, uri
FROM rqlobject_documents WHERE kind = 'github-actions.run'
