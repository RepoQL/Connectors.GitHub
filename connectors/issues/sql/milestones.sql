-- Milestone counts over indexed issues only. Closed history is bounded. The counts cannot measure total milestone completion.
view
SELECT repository, milestone_number, milestone, milestone_due, count(*) FILTER (WHERE state = 'open') AS open_issues,
       count(*) FILTER (WHERE state = 'open' AND blocked_by > 0) AS blocked_issues,
       count(*) FILTER (WHERE state = 'open' AND len(assignees) = 0) AS unassigned_issues,
       count(*) FILTER (WHERE state = 'closed') AS indexed_closed
FROM github_issues_issues WHERE milestone_number IS NOT NULL
GROUP BY repository, milestone_number, milestone, milestone_due
