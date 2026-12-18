-- Repositories carrying a GitHub topic, independent of the primary programming language.
macro (topic_name) table
SELECT * FROM github_repositories_directory WHERE list_contains(topics, lower(topic_name))
