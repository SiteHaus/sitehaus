---
title: Decision Log
description: Short records of decisions about how SiteHaus is built and run, newest first.
---

One or two sentences per decision: what we decided, and why. Add new entries at the top. When a decision changes, add a new entry rather than editing the old one.

## 2026-12-14: CI must pass to merge; review is expected but can be skipped

Every repo's `main` requires a pull request with green CI, and nobody can bypass that. One approving review is also required, but admins can bypass it, because urgent fixes sometimes have to ship when the second person isn't around. A PR that merges without review says why in its description. Changes to auth, permissions or deploys should get a review whenever possible.

## 2026-12-14: Deploy actions are pinned and verify the server

Third-party actions in deploy workflows are pinned to a full commit SHA, and every SSH deploy checks the server's host key fingerprint. Dependabot proposes updates to the pins.

## 2026-12-14: No test accounts in production

Testing happens on staging or locally. Production accounts belong to real people.
