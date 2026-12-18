-- Job executions, failures and known execution seconds per runner. Parallel jobs overlap and billing can differ.
view
SELECT repository, runner_group, runner, count(*) AS jobs,
       count(*) FILTER (WHERE conclusion IN ('failure', 'timed_out')) AS failures,
       count(job_seconds) AS timed_jobs, sum(job_seconds) AS total_job_seconds,
       median(job_seconds) AS median_job_seconds, median(before_start_seconds) AS median_before_start_seconds
FROM github_actions_job_runs
GROUP BY repository, runner_group, runner
