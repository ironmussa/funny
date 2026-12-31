# GitHub settings

All of this changes what every collaborator can do, so it happens only after the user confirmed the GitHub group of the plan. It needs admin permission on the repository (`viewerPermission: ADMIN` in the detector output). Commands use `gh`'s `{owner}/{repo}` placeholders, which resolve from the current clone.

## Merge settings

```sh
gh api -X PATCH 'repos/{owner}/{repo}' \
  -F allow_squash_merge=true -F allow_merge_commit=false -F allow_rebase_merge=false \
  -F delete_branch_on_merge=true \
  -f squash_merge_commit_title=PR_TITLE -f squash_merge_commit_message=PR_BODY \
  --jq '{allow_squash_merge,allow_merge_commit,allow_rebase_merge,delete_branch_on_merge}'
```

Squash is the only merge that keeps the default branch linear with one commit per change. The squash commit takes the pull request's title, which is why the landing guide asks for conventional-commit titles.

## Linear history ruleset

Skip this when a ruleset with these three rules already targets the default branch.

```sh
gh api -X POST 'repos/{owner}/{repo}/rulesets' --input - <<'JSON'
{
  "name": "<default-branch> linear history",
  "target": "branch",
  "enforcement": "active",
  "conditions": { "ref_name": { "include": ["~DEFAULT_BRANCH"], "exclude": [] } },
  "rules": [
    { "type": "required_linear_history" },
    { "type": "non_fast_forward" },
    { "type": "deletion" }
  ],
  "bypass_actors": []
}
JSON
```

`bypass_actors` is empty on purpose: nobody, admins included, can push a merge commit, force-push or delete the branch. Tell the user this before applying. To undo it later someone has to edit or delete the ruleset itself.

A `403` or `422` mentioning an upgrade means the plan does not include rulesets for this repository (private repositories on a free organization). Report it and go on: the local hooks and the squash-only setting still hold, but a clone without the hooks could push a merge commit.

Read it back: `gh api 'repos/{owner}/{repo}/rulesets' --jq '.[] | {id,name,enforcement}'`.

## Required checks

Do **not** add a required-status-checks rule by default. With it, GitHub refuses any push to the default branch whose commit has not already passed those checks, which makes "publish" (a direct push) impossible; every change would have to go through a pull request. That is a real choice, not a detail, so offer it:

- **Direct pushes allowed (default).** The pre-push hook runs the tests, CI runs after the push, and the landing guide's rule is "revert first when CI is red". In the landing guide write: "There is no required check: CI runs after a publish, and a red run is reverted first."
- **Pull requests only.** Add a second ruleset, "<default-branch> required checks", with a `required_status_checks` rule naming the CI jobs, and say in the landing guide that "publish" is not available in this repository.

Either way the CI job names must exist first (group G), so this is decided after CI is in place.

## Secret scanning and Dependabot

```sh
gh api -X PATCH 'repos/{owner}/{repo}' --input - <<'JSON'
{ "security_and_analysis": {
    "secret_scanning": { "status": "enabled" },
    "secret_scanning_push_protection": { "status": "enabled" } } }
JSON
gh api -X PUT 'repos/{owner}/{repo}/vulnerability-alerts'
gh api -X PUT 'repos/{owner}/{repo}/automated-security-fixes'
```

Secret scanning with push protection is the second layer behind betterleaks: it works even for a clone that never installed the hooks. It is free on public repositories and a paid add-on on private ones. On a private repository say so in the plan before applying: when the organization already has the add-on the call simply succeeds, and it may be billed per committer. When the call is refused, list it under "left for the user" with that reason.

Add `.github/dependabot.yml` with one `updates` entry per ecosystem actually present (`gomod`, `npm`, `pip`, `cargo`, `docker`, `github-actions`), weekly, grouped so minor and patch updates arrive as one pull request. Always include `github-actions` when there is a workflow. Skip the file when the repo already uses Renovate.

## Files and labels

- `.github/pull_request_template.md` from `assets/pull_request_template.md` when missing.
- `CODEOWNERS` only when the user names owners; an invented one requests reviews from the wrong people.
- Triage labels come from the Matt Pocock setup (`docs/agents/triage-labels.md`). When that file exists, create any label it names that is missing: `gh label create <name> --description "..."`.
