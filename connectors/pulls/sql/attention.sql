-- What the connector judged of each open pull request of every github-pulls import, one row per judgment: rule is github-pulls.blocked (a blocker GitHub reports, with blocker), github-pulls.waiting-on (who must act, with who and why), github-pulls.failing-check (a check run or status that failed, with check), github-pulls.ci (the checks fail or are incomplete), github-pulls.overlap (another open pull request changes the same files, with number) or github-pulls.stale-approval (an approval of an earlier commit, with reviewer). target is the node it is on, $document for the pull request itself; detail is the judgment's one fact.
view
SELECT p.repository, p.number, p.title, p.state, a.rule_id AS rule, a.severity AS level, a.message, a.target_key AS target,
       coalesce(json_extract_string(a.details, '$.blocker'), json_extract_string(a.details, '$.who'), json_extract_string(a.details, '$.check'),
                json_extract_string(a.details, '$.ci'), json_extract_string(a.details, '$.number'), json_extract_string(a.details, '$.reviewer')) AS detail,
       a.target_uri AS node_uri, p.updated, p.url, p.uri
FROM rqlobject_annotations a
JOIN github_pulls_pulls p ON p.uri = a.document_uri
WHERE a.document_kind = 'github-pulls.pull_request' AND starts_with(a.rule_id, 'github-pulls.')
ORDER BY p.number, rule, target
