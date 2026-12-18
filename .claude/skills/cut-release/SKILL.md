---
name: cut-release
description: Use when cutting, shipping, or publishing a new version of a project — bumping the version, updating the changelog, tagging a release, or "release vX.Y.Z". Detects the repo's own release conventions at runtime (version file, changelog format, tag style, CI release workflow, package manager) and drives the release from version bump through tag push.
---

# Cut a Release

Drive a project from "ready to release" to a pushed version tag, adapting to whatever conventions the repo already uses. **Discover, don't assume** — every step below first inspects the repo, then acts.

The model release this skill is patterned on: SemVer, manual version bump in a version file, a [Keep a Changelog](https://keepachangelog.com/) `CHANGELOG.md`, a `Release vX.Y.Z` commit, a `vX.Y.Z` tag, and a tag-triggered CI workflow that publishes and creates a GitHub release. Many repos differ — detect and follow theirs; fall back to this model only when the repo has no established style.

## Guardrails (apply throughout)

- **The tag push is the publish action.** It is outward-facing and effectively irreversible (a published registry version can't be unpublished cleanly). Never push a commit or tag without explicit user confirmation in this session.
- **Tag and version file must stay in lockstep.** CI release workflows commonly hard-fail if the tag (minus any `v`) ≠ the version in the version file. Keep them identical.
- **Read-only discovery first.** Don't edit anything until the user has confirmed the new version number.
- **Mirror the repo's existing style** for changelog entries, commit messages, and tags. Only use this skill's defaults when nothing exists to mirror.
- Do not bypass formatters by hand-aligning; run the repo's formatter instead.

## 1. Preconditions

- Confirm you're in a git repo and `git` (and `gh`, if releases/CI use it) are available.
- `git fetch --tags` so the latest-tag detection is accurate.
- Check the current branch. Releases are normally cut from the default/release branch — if you're elsewhere, warn and confirm before continuing.
- Working tree should be clean (`git status`). A release is cut from committed state; if there are uncommitted changes, stop and ask how to handle them (commit separately first, or abort).

## 2. Discover the repo's release conventions

Inspect and record each of these — they drive every later step:

- **Version file & current version.** Check in order: `package.json` (`.version`) → `Cargo.toml` (`[package] version`) → `pyproject.toml` / `setup.py` → `deno.json` → `*.gemspec` → a plain `VERSION` file. Note the path, the field, and the exact formatting/quoting so you can edit it minimally.
- **Package manager (JS).** `bun.lock`/`bun.lockb` → bun; `pnpm-lock.yaml` → pnpm; `yarn.lock` → yarn; else npm. Use it to invoke scripts (`<pm> run <script>`) and, in the fallback path, to publish.
- **Changelog.** Is there a `CHANGELOG.md`? Is it Keep a Changelog style (look for `## [x.y.z] - date` headers and a reference-link footer like `[x.y.z]: …/releases/tag/vx.y.z`)? Capture its exact heading format, date format, section names, and footer-link style so the new entry matches.
- **Tag style.** From `git tag --sort=-creatordate`: `v`-prefixed vs bare; annotated (`git cat-file -t <tag>` → `tag`) vs lightweight (→ `commit`). Default to the most recent tag's style. Find the last release tag for the "commits since" range.
- **CI release workflow.** Scan `.github/workflows/*` for a job triggered by `push:` on `tags:` (e.g. `v*`) that publishes (npm publish / cargo publish / `gh release create`). **If present → your job ends at pushing the tag**; CI publishes and creates the GitHub release. Read it for the invariants it enforces (e.g. tag==version check) and the pre-flight steps it runs. **If absent → you perform publish + release creation yourself** (step 10 fallback).
- **Pre-flight checks.** From `package.json` `scripts` (or `Makefile`/`justfile`/`Cargo`): identify the format-check, lint, test, and build commands. If the CI release workflow runs a specific set in a specific order, mirror exactly that set so local pre-flight matches what CI will enforce.

Briefly tell the user what you detected before proceeding.

## 3. Propose the next version (confirm before applying)

- List what's shipping since the last tag: `git log <last-tag>..HEAD --oneline` (and PRs if useful).
- Infer a SemVer bump: breaking change → **major**; new feature → **minor**; fix/chore/docs only → **patch**. Pre-1.0.0, treat the project as unstable — minor may carry breaking changes; lead with patch/minor unless the user wants 1.0.0.
- Present the proposed version with one line of reasoning, then **ask the user to confirm or override** (patch / minor / major / custom). Do not edit any file until they answer.

## 4. Update the version file

Set the confirmed version, mirroring the file's existing format/quoting. Edit only the version field.

## 5. Update the changelog

- Insert a new section above the previous newest version, dated **today** in the repo's date format (e.g. `## [X.Y.Z] - YYYY-MM-DD`).
- Group entries under the repo's existing headings (commonly `### Added` / `### Changed` / `### Fixed`; include only the groups you use). Write them from the commits/PRs since the last tag, in the changelog's existing voice — describe user-facing impact, not raw commit subjects. Link PRs the way existing entries do.
- Add/maintain the footer reference link (e.g. `[X.Y.Z]: <repo-url>/releases/tag/vX.Y.Z`) if the file uses them.
- If there is **no** changelog, ask whether to create one (Keep a Changelog) or skip.
- Show the drafted entry and let the user adjust before committing.

## 6. Pre-flight checks (local, before tagging)

Run the discovered checks **before** creating the tag, so a tag-triggered CI publish can't fail mid-way (e.g. publish to npm, then fail the GitHub-release step). Run the same set CI runs, in the same order — for example:

```
<pm> run format:check && <pm> run lint && <pm> test && <pm> run build
```

If anything fails, **stop**, report the failure, and don't tag. Fix-or-abort is the user's call.

## 7. Commit

Stage the version file and changelog (and any generated lockfile churn) and commit. Match the repo's release-commit convention — for the model repo that's:

- Subject: `Release vX.Y.Z`
- A one/two-line body explaining the bump.

## 8. Tag

Create the tag in the detected style:

- Annotated: `git tag -a vX.Y.Z -m "vX.Y.Z"`
- Lightweight: `git tag vX.Y.Z`

Double-check the tag name minus any `v` equals the version file exactly — CI release workflows commonly reject a mismatch.

## 9. Confirm, then push

Pushing is the publish step. Summarize precisely what will happen — branch + tag being pushed, that CI (if present) will publish to the registry and create a GitHub release — and **get explicit confirmation**. Then:

```
git push --atomic origin <branch> vX.Y.Z
```

Keep it one atomic push. The tag alone triggers the publish, so pushing it after a rejected branch push would release a commit that isn't on the branch. If the push is rejected, stop and report it.

## 10. After the push

- **If a CI release workflow exists:** point the user at it and watch it — `gh run watch` (or the Actions URL). Confirm the publish and the GitHub release succeeded; if the run fails, surface the logs.
- **If no CI release workflow exists (fallback):** perform the release yourself, mirroring what such a workflow would do:
    1. Build the distributable (the repo's `build` step).
    2. Publish with the detected package manager / ecosystem tool (e.g. `npm publish --access public`, `cargo publish`). Respect any `publishConfig`/access settings.
    3. Extract this version's section from the changelog and create the GitHub release:
        ```
        gh release create vX.Y.Z --title vX.Y.Z --notes-file <extracted-section>
        ```
- Report the outcome plainly: version published, release URL, and anything that didn't succeed.
