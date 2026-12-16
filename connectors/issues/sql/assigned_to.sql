-- Open issues assigned to a GitHub login, with or without the leading @.
macro (login) table
SELECT * FROM github_issues_open
WHERE list_contains(list_transform(assignees, a -> lower(a)), lower(ltrim(login, '@')))
