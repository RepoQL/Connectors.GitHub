-- One row per pull request and each issue it closes when it merges, named by the issue's GitHub address, as a closing keyword such as "Fixes #5" states it on a pull request into the default branch.
view
SELECT repository, number, title, state, issue, TRY_CAST(regexp_extract(issue, '/issues/([0-9]+)$', 1) AS BIGINT) AS issue_number, url
FROM (SELECT *, unnest(closes) AS issue FROM github_pulls_pulls)
