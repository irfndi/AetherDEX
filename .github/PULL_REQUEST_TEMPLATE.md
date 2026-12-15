## Summary

<!-- 1-3 sentences describing the change -->

## Type of change

- [ ] Bug fix (non-breaking change that fixes an issue)
- [ ] New feature (non-breaking change that adds functionality)
- [ ] Breaking change (fix or feature that causes existing functionality to change)
- [ ] Documentation update
- [ ] Refactor (no functional change)

## Changes

<!-- List of notable changes -->

## Testing

<!-- How was this tested? -->

- [ ] Unit tests added/updated
- [ ] E2E tests added/updated
- [ ] Manual QA performed (Playwright + curl)
- [ ] Coverage thresholds met (>70% backend, >70% frontend, >90% contracts)

## Verification evidence

<!-- Exact commands and results, not summaries. Reviewers should be able to
re-run every line. Bot checks (Socket, GitGuardian, review bots) are not
the gate; the Actions ci-status job is. -->

- Base SHA: <!-- git rev-parse origin/main at branch start -->
- Commands run (with versions where relevant, e.g. bun --version):
  <!-- e.g. bun run check:fast -> pass; bun run --filter @aetherdex/api test -> 253 passed -->
- Pre-existing failures observed on the base: <!-- e.g. bun run check:static red on untouched main; or "none observed" -->
- Actions run URL: <!-- paste once CI starts -->
- Dependencies on other PRs: <!-- none, or list PR numbers and what must merge first -->

## Checklist

- [ ] My code follows the project's style guidelines (`bun run lint`)
- [ ] I have performed a self-review
- [ ] I have added tests that prove my fix/feature works
- [ ] New and existing unit tests pass locally
- [ ] Verification evidence above lists exact commands, results, and pre-existing failures
- [ ] This PR is one scope, rebased on current main (no merged sibling branches)
- [ ] Any dependent changes have been merged
