-- Workspace concepts whose relevance globs include paths changed by a PR in this checkout. Excludes the all-files glob. Open concept_uri to read the guidance.
macro (repo_name, pull_number) table
WITH rules AS (
  SELECT uri, headline, unnest(string_split(json_extract_string(properties, '$.frontmatter.relevance'), ';')) AS pattern
  FROM node WHERE kind = 'document' AND starts_with(uri, 'concept:///')
)
SELECT DISTINCT f.repository, f.number, f.file_uri, f.node_uri, c.uri AS concept_uri, c.headline, trim(c.pattern) AS pattern
FROM github_pulls_indexed f JOIN rules c ON matches_glob(f.file_uri, trim(c.pattern))
WHERE f.repository = repo_name AND f.number = pull_number AND starts_with(f.file_uri, 'file:///')
  AND trim(c.pattern) NOT IN ('', '**', 'file:///**')
