-- Step timing within one job. Some skipped jobs have no steps. Use job_id and step_number to distinguish duplicate names.
view
WITH steps AS (
  SELECT j.repository, j.workflow, j.run_id, j.head_sha, j.attempt, j.job_id, j.job, j.runner, j.url, j.node_uri,
         unnest(CAST(n.properties->'steps' AS JSON[])) AS s
  FROM rqlobject_nodes n JOIN github_actions_job_runs j ON j.node_uri = n.uri
  WHERE n.kind = 'github-actions.job'
), timings AS (
  SELECT * EXCLUDE(s), CAST(s->>'number' AS BIGINT) AS step_number, s->>'name' AS step,
         s->>'status' AS status, s->>'conclusion' AS conclusion,
         CAST(s->>'started' AS TIMESTAMP) AS started, CAST(s->>'completed' AS TIMESTAMP) AS completed
  FROM steps
)
SELECT *, CASE WHEN completed >= started THEN date_diff('second', started, completed) END AS step_seconds FROM timings
