# Roadmap

## Week 1 — Research (done)
- SNS resolver research — confirmed `@bonfida/spl-name-service`, `Record.IPFS`;
  V1 write path abandoned (unexplained signer errors), V2 write confirmed
  working via a real devnet transaction (see CHANGELOG.md)
- Pinning provider comparison — picked Storacha over Filebase (more IPFS-native,
  UCAN auth, pre-built GitHub Action integration)

## Week 2 — CLI (done)
- `anchr init` / `anchr deploy` — implemented, this repo
- Wire against one real test repo end-to-end and confirm a first live deploy

## Week 3 — Dashboard + automation
- GitHub webhook trigger — done: `deploy.yml` auto-deploys on push to
  `main` (build + pin + SNS write), keeps `workflow_dispatch`, skips
  cleanly when no `anchr.json` is present, and is hardened (SHA-pinned
  actions, `npm ci --ignore-scripts`, serialized runs, least-privilege
  permissions). Requires branch protection on `main` — enabled.
- Single dashboard page: deploy status + live preview link — paused
- Devnet verification of the SNS write path — done (V2 confirmed on
  devnet); deciding on the SNS V2 write function is still open

## Week 4 — Polish + submission
- Demo recording
- Grant submission write-up (AllianceDAO and/or Solana Foundation)

## Explicitly deferred (v2+)

Resist adding these before the MVP above is solid:

- Multi-provider pinning (e.g. Filebase via the IPFS Pinning Service API standard)
- ENS support
- Unstoppable Domains support
- Custom domains
- Analytics
- Env var / logs UI
