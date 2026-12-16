-- Open issues with a missing owner, missing label or reported blocker. These are independent observations, with no priority implied.
view
SELECT *, len(assignees) = 0 AS unassigned, len(labels) = 0 AS unlabelled
FROM github_issues_open
WHERE len(assignees) = 0 OR len(labels) = 0 OR blocked_by > 0
ORDER BY updated, repository, number
