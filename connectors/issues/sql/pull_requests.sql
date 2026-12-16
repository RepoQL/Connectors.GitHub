-- Issues matched to a closing reference in an indexed GitHub pull request, including cross-repository fixes. Empty if no PR import is present.
view
WITH refs AS (
  SELECT properties->>'repository' AS pr_repository, CAST(properties->>'number' AS BIGINT) AS pr_number,
         properties->>'title' AS pr_title, properties->>'state' AS pr_state, properties->>'url' AS pr_url, uri AS pr_uri,
         unnest(CAST(properties->'closes' AS VARCHAR[])) AS issue_url
  FROM rqlobject_documents WHERE kind = 'github-pulls.pull_request'
)
SELECT DISTINCT i.repository, i.number, i.title, i.state, i.url, i.uri, r.pr_repository, r.pr_number,
       r.pr_title, r.pr_state, r.pr_url, r.pr_uri
FROM github_issues_issues i JOIN refs r ON lower(i.url) = lower(r.issue_url)
