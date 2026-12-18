-- One failure per failed or timed-out job, even when several steps failed. Includes earlier attempts.
view
SELECT * FROM github_actions_job_runs WHERE conclusion IN ('failure', 'timed_out')
