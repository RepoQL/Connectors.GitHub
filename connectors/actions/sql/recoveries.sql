-- First later pass of the same uniquely named job within a workflow run. A recovery alone cannot establish the cause.
view
WITH jobs AS (
  SELECT * FROM github_actions_job_runs
  QUALIFY count(*) OVER (PARTITION BY repository, run_id, attempt, job) = 1
)
SELECT f.repository, f.workflow, f.run_id, f.head_sha, f.job, f.attempt AS failed_attempt, f.failed_steps,
       p.attempt AS passed_attempt, f.runner AS failed_runner, p.runner AS passed_runner,
       f.url AS failed_url, p.url AS passed_url
FROM jobs f JOIN jobs p ON p.repository = f.repository AND p.run_id = f.run_id AND p.job = f.job
                        AND p.head_sha = f.head_sha AND p.attempt > f.attempt
WHERE f.conclusion IN ('failure', 'timed_out') AND p.conclusion = 'success'
QUALIFY row_number() OVER (PARTITION BY f.repository, f.job_id ORDER BY p.attempt) = 1
