-- Open issues with a label, ignoring case. Match the entire label, including any spaces.
macro (label_name) table
SELECT * FROM github_issues_open
WHERE list_contains(list_transform(labels, l -> lower(l)), lower(label_name))
