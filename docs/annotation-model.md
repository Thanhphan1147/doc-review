---
title: Annotation model
owner: tphan
status: working notes
updated: 2026-12-16
---

# Annotation model (working notes)

These notes describe how a review is recorded: what an annotation points at, how a version is
cut, and why nothing is ever re-anchored.

## Goals

- A note must survive the document being rewritten.
- A reviewer must be able to review a heading as a whole section, or a single phrase inside it.
- An agent outside this app must be able to read everything it needs from the API.

## Data model

### Annotation

An annotation stores the version it was written against, a range in that version's rendered text,
the quoted text, and the comment. Because the version never changes, neither does the range.

### Version

A version is a markdown snapshot plus a pointer to the version it was generated from. Versions
are numbered `v1`, `v2`, and so on; numbers are never reused.

### Rollback

Rolling back moves the head to an earlier version and records an event with a reason. The
rejected version stays in the store — it is the evidence the next run reads.

Versioning
----------

Versions are immutable snapshots. This paragraph sits under a setext heading on purpose.

## API surface

| Endpoint | Method | Purpose |
| --- | --- | --- |
| `/api/docs/:slug/content` | GET | Markdown, rendered HTML and the section tree for one version |
| `/api/docs/:slug/sections/:id` | GET | One section with its raw markdown source |
| `/api/docs/:slug/ready` | GET | Whether a doc is waiting for review |

## Out of scope

The app never calls a model. It exposes the state an agent needs and accepts a new version when
one is registered.

See the [CommonMark help](https://commonmark.org/help/) for the fence rules this draft assumes.
