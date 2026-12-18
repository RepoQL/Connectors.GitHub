-- One actual job execution. attempt belongs to the job. Time before start includes waiting for prerequisites. Durations are seconds.
view
WITH jobs AS (
  SELECT r.repository, r.run_id, r.workflow_id, r.workflow, r.run_number, r.branch, r.head_sha,
         CAST(n.properties->>'job_id' AS BIGINT) AS job_id, CAST(n.properties->>'attempt' AS BIGINT) AS attempt,
         n.properties->>'name' AS job, n.properties->>'runner' AS runner, n.properties->>'runner_group' AS runner_group,
         CAST(n.properties->'labels' AS VARCHAR[]) AS labels, n.properties->>'status' AS status,
         n.properties->>'conclusion' AS conclusion, CAST(n.properties->'failed_steps' AS VARCHAR[]) AS failed_steps,
         CAST(n.properties->>'created' AS TIMESTAMP) AS created, CAST(n.properties->>'started' AS TIMESTAMP) AS started,
         CAST(n.properties->>'completed' AS TIMESTAMP) AS completed,
         n.properties->>'url' AS url, n.uri AS node_uri
  FROM rqlobject_nodes n JOIN github_actions_runs r ON r.uri = n.document_uri
  WHERE n.kind = 'github-actions.job'
)
SELECT *, CASE WHEN completed >= started THEN date_diff('second', started, completed) END AS job_seconds,
          CASE WHEN started >= created THEN date_diff('second', created, started) END AS before_start_seconds
FROM jobs
