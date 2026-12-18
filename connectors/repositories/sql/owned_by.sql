-- Repositories owned by a GitHub organization or user, including forks and archives.
macro (login) table
SELECT * FROM github_repositories_directory WHERE lower(owner) = lower(ltrim(login, '@'))
