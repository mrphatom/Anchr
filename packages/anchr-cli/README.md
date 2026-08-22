# Anchr CLI (MVP)

[![CI](https://github.com/mrphatom/anchr/actions/workflows/ci.yml/badge.svg)](https://github.com/mrphatom/anchr/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

Deploy static frontends to IPFS and resolve them via a Solana Name Service
(`.sol`) domain — `init` and `deploy`, nothing else, on purpose.


## Project structure

```
bin/anchr.js       CLI entry point
lib/               init/deploy orchestration, framework detection,
                    Storacha upload, SNS record read/write
tests/             unit tests (Node's built-in test runner)
docs/              architecture + roadmap (useful for grant write-ups)
example/           how to spin up a test site to deploy against
```

## Scope (locked for MVP)

- Frameworks: Vite, Next.js (static export only), Create React App
- Pinning: Storacha only
- Domains: SNS (`.sol`) only, **V1 record format** (see `lib/sns.js` for why —
  V2 write support needs one more verification pass before it's safe to wire in)
- No `logs`, no env-var UI, no multi-provider pinning — that's all v2+

## One-time setup

**1. Install the Storacha CLI and create a Space** (see project notes for
the full from-scratch walkthrough):

```bash
npm install -g @storacha/cli
storacha login your+anchr@gmail.com
storacha space create anchr-project
```

**2. Generate CI credentials** for this CLI to use non-interactively:

```bash
storacha key create --json
# copy the "key" value → ANCHR_STORACHA_KEY

storacha delegation create <did-from-above> --can 'space/blob/add' --can 'upload/add' --base64
# copy the output → ANCHR_STORACHA_PROOF
```

**3. Copy `.env.example` to `.env`** and fill in:
- `ANCHR_STORACHA_KEY` / `ANCHR_STORACHA_PROOF` (from step 2)
- `ANCHR_WALLET_SECRET_KEY` — the Solana wallet that owns your `.sol` domain,
  as a JSON array (paste the contents of a Solana CLI keypair file)

**4. Install dependencies:**

```bash
pnpm install
```

## Usage

```bash
# from your static site project root:
node /path/to/packages/anchr-cli/bin/anchr.js init
# → edit anchr.json, set "domain" to your .sol domain (no ".sol" suffix)
node /path/to/packages/anchr-cli/bin/anchr.js deploy
```

Or link it globally after `pnpm install`:

```bash
pnpm --filter @workspace/anchr-cli run start -- init
```

## ⚠️ Before running against a real domain

Test against a **devnet** domain first (set `ANCHR_SOLANA_RPC_URL` to
`https://api.devnet.solana.com` in `.env`). The SNS write path
(`lib/sns.js`) combines two separately-documented pieces of Bonfida's SDK
that weren't shown together in a single verified example — it should work,
but confirm it on devnet before pointing it at a mainnet domain you care
about. After deploying, use `readIpfsRecord()` to confirm the record
actually landed correctly before trusting the CLI's own success message.

## Running tests

```bash
pnpm --filter @workspace/anchr-cli run test
```

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) — note that MVP scope is intentionally
locked, so check [docs/ROADMAP.md](docs/ROADMAP.md) before proposing new
features.

## License

MIT — see [LICENSE](LICENSE).
