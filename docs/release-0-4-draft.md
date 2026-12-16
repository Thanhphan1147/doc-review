# Release 0.4 — draft notes

The review window for 0.4 closes on Friday. This draft collects what changed in the annotation
engine, what we are still deciding, and the steps to get a staging box onto the new version.

## Summary

0.4 makes annotations survive a document rewrite by pinning every note to an immutable version
instead of a text offset. Reviewers keep the same reading view; everything else moves: versions,
rollbacks and the rejection record that tells the next run what not to try again.

- Versions are snapshots. A new version is written through the API, never edited in place.
- Rollbacks are events with a reason, not deletions.
- Section annotations cover a heading and everything under it.

## What changed

### Added

- Versioned document store under `data/<slug>/` with one markdown snapshot per version.
- Sections derived from the heading tree; every heading carries its line range.
- A `ready` endpoint that answers only whether a doc is waiting for review.

### Fixed

- A heading written inside a fenced code block no longer starts a new section.
- Windows line endings no longer shift section line numbers.

## Upgrade steps

Run these from the project root, in order:

1. Stop the running container: `docker compose down`.
2. Pull the new image and start it again: `docker compose up -d --build`.
3. Check the read API answers with the new shape: `curl -s localhost:3080/api/docs`.

```bash
# The store is forward-compatible: v1 snapshots are read as they are.
docker compose down
docker compose up -d --build
curl -sf http://localhost:3080/api/health
# Not a heading: this line lives inside a fence and must stay code.
```

## Open decisions

| Decision | Current lean | Owner | Needed by |
| --- | --- | --- | --- |
| Should a rollback keep the rejected snapshot? | Yes, always | tphan | Thursday |
| How many rejection reasons go to the agent? | Last five | tphan | Thursday |
| Copy button: raw markdown or plain text? | Raw markdown | tphan | Friday |

## Risks

> Rolling back drops nothing, but a version that was never annotated can still be rolled back by
> mistake. The confirmation names the version and its annotation count.

The risky part is the agent contract, not the store. If an agent posts a new version against a
stale base, the API answers `409` and the run has to be retried against the new head.
