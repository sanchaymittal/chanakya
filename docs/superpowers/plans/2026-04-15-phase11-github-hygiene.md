# Phase 11: GitHub Hygiene - PR and Issue Templates Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** To establish standard Pull Request and Issue templates for the project to streamline contributions and issue tracking.

**Architecture:** This plan involves creating markdown and YAML files in the `.github/` directory, which GitHub automatically recognizes and uses for PRs and issues.

**Tech Stack:** GitHub Flavored Markdown, YAML.

---

### Task 1: Create PULL_REQUEST_TEMPLATE.md

**Files:**
- Create: `.github/PULL_REQUEST_TEMPLATE.md`

- [ ] **Step 1: Create the PR template file**

```markdown
---
name: Pull Request
about: Propose changes for review and merge
title: "feat(scope): short description"
labels: ["status:review", "type:feature"]
assignees: []
---

## Description
<!-- Briefly describe the changes introduced by this pull request. -->


## Related Issues/Tasks
<!-- Link any relevant issues or tasks here. E.g., closes #123, resolves #456 -->


## Checklist
- [ ] Code follows project conventions.
- [ ] Tests have been added/updated to cover new functionality/bug fixes.
- [ ] All new and existing tests pass.
- [ ] Documentation has been updated (if applicable).
- [ ] Changes are ready for review.
```

- [ ] **Step 2: Commit**

```bash
git add .github/PULL_REQUEST_TEMPLATE.md
git commit -m "feat(github): add pull request template"
```

---

### Task 2: Create bug_report.md

**Files:**
- Create: `.github/ISSUE_TEMPLATE/bug_report.md`

- [ ] **Step 1: Create the bug report template file**

```markdown
---
name: Bug Report
about: Report a reproducible bug or unexpected behavior
title: "[Bug]: "
labels: ["type:bug", "status:triage"]
assignees: []
---

## Describe the bug
A clear and concise description of what the bug is.

## To Reproduce
Steps to reproduce the behavior:
1. Go to '...'
2. Click on '....'
3. Scroll down to '....'
4. See error

## Expected behavior
A clear and concise description of what you expected to happen.

## Screenshots
If applicable, add screenshots to help explain your problem.

## Environment (please complete the following information):
- OS: [e.g. iOS, Windows, macOS]
- Browser: [e.g. chrome, safari]
- Version: [e.g. 22]

## Additional context
Add any other context about the problem here.
```

- [ ] **Step 2: Commit**

```bash
git add .github/ISSUE_TEMPLATE/bug_report.md
git commit -m "feat(github): add bug report issue template"
```

---

### Task 3: Create feature_request.md

**Files:**
- Create: `.github/ISSUE_TEMPLATE/feature_request.md`

- [ ] **Step 1: Create the feature request template file**

```markdown
---
name: Feature Request
about: Suggest an idea for this project
title: "[Feature]: "
labels: ["type:feature", "status:idea"]
assignees: []
---

## Is your feature request related to a problem? Please describe.
A clear and concise description of what the problem is. Ex. I'm always frustrated when [...]

## Describe the solution you'd like
A clear and concise description of what you want to happen.

## Describe alternatives you've considered
A clear and concise description of any alternative solutions or features you've considered.

## Additional context
Add any other context or screenshots about the feature request here.
```

- [ ] **Step 2: Commit**

```bash
git add .github/ISSUE_TEMPLATE/feature_request.md
git commit -m "feat(github): add feature request issue template"
```

---

### Task 4: Create config.yml

**Files:**
- Create: `.github/ISSUE_TEMPLATE/config.yml`

- [ ] **Step 1: Create the config.yml file**

```yaml
blank_issues_enabled: false
contact_links:
  - name: Ask a question
    url: https://github.com/Google/chanakya/discussions
    about: Ask and discuss questions with other community members
```

- [ ] **Step 2: Commit**

```bash
git add .github/ISSUE_TEMPLATE/config.yml
git commit -m "feat(github): add issue template config"
```

---

### Task 5: Final Git Operations

**Files:**
- All `.github/` files

- [ ] **Step 1: Create new branch**

```bash
git checkout -b chanakya/phase11github-hygiene/feat-gh-templates
```

- [ ] **Step 2: Ensure all `.github/` files are staged (should be from previous commits)**

```bash
git add .github/
```

- [ ] **Step 3: Commit all changes from this plan as a single commit**

```bash
git commit -m "feat(github-hygiene): add PR and issue templates"
```

- [ ] **Step 4: Push to origin**

```bash
git push origin chanakya/phase11github-hygiene/feat-gh-templates
```

- [ ] **Step 5: Create Pull Request**

```bash
gh pr create --title "feat(github-hygiene): add PR and issue templates" --body "$(printf "## Task\nPhase 11 / Task 1 — PR and Issue Templates\n\n## Changes\n- Add .github/PULL_REQUEST_TEMPLATE.md\n- Add .github/ISSUE_TEMPLATE/bug_report.md\n- Add .github/ISSUE_TEMPLATE/feature_request.md\n- Add .github/ISSUE_TEMPLATE/config.yml\n\n## Plan reference\ndocs/superpowers/plans/2026-04-15-phase11-github-hygiene.md — Task 1")"
```

- [ ] **Step 6: Call task_complete with the PR URL**
  - Extract the PR URL from the output of the previous command.
  - `task_complete(summary="PR created: <PR_URL>")`
