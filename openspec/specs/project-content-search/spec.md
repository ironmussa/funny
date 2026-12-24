# project-content-search Specification

## Purpose

Provide bounded content search without an index, and independent file search.

## Requirements

### Requirement: Content search

The runtime SHALL search content by running a ripgrep-compatible program per query, without a stored index, with a default 1,000-row limit and a maximum 10,000-row limit.

#### Scenario: Successful query

- **WHEN** a content query completes
- **THEN** its results and truncation metadata are returned

#### Scenario: Output over the limit

- **WHEN** a query matches more rows than its limit, or more output than the runtime reads
- **THEN** the program is stopped and the rows read so far are returned as truncated

#### Scenario: Ignored files

- **WHEN** a query in a Git repository has an include glob that also matches ignored files
- **THEN** the ignored files are not in the results

### Requirement: Engine fallback

The runtime SHALL use bgrep and SHALL give the same query to ripgrep when bgrep gives no valid answer.

#### Scenario: bgrep fails

- **WHEN** bgrep is missing, crashes, exceeds its deadline, refuses the query or answers with malformed output
- **THEN** ripgrep answers the query, and a failure of an installed bgrep is logged

#### Scenario: bgrep finds nothing

- **WHEN** bgrep completes without matches
- **THEN** the empty result is returned and ripgrep does not run

#### Scenario: No engine

- **WHEN** neither program is installed
- **THEN** the content request fails with an error that names what to install, while file search remains usable

### Requirement: File search

The runtime SHALL rank file paths with Funny's shared smart-case fuzzy scorer and refresh the list periodically and on rescan.

#### Scenario: Git repository

- **WHEN** a file query is issued
- **THEN** tracked and untracked nonignored paths are ranked with bounded matches and truncation metadata

#### Scenario: Scratch directory

- **WHEN** the directory is outside Git
- **THEN** the directory walker supplies paths excluding heavy dependency and build directories

### Requirement: Scoped bounded lifecycle

The runtime SHALL bound each search's time and output, and stop owned processes on rescan or disposal.

#### Scenario: Invalidation, rescan or shutdown

- **WHEN** the provider is rescanned or disposed
- **THEN** pending results are rejected and owned processes are stopped

#### Scenario: Every engine fails

- **WHEN** no engine gives a valid answer
- **THEN** the content request fails without exposing raw backend details, and the next query tries again
