# Scripts

Dev-only utilities — not part of the CLI itself.

## devnet-test.js

Verifies the SNS **V2** record-write path end-to-end on Solana **devnet**
(free, worthless SOL — safe to run repeatedly).

```bash
node scripts/devnet-test.js
```

It reuses a persistent throwaway wallet (`.devnet-test-wallet.json`,
gitignored), requests a devnet airdrop only if the wallet isn't already
funded, wraps SOL only if no wrapped-SOL account exists yet, registers a
disposable domain via `devnet.bindings.registerDomainNameV2`, writes a
fake CID via `devnet.bindings.createRecordV2Instruction`, then derives
the record account and checks the CID landed in its raw data.

If the airdrop fails (devnet's faucet is rate-limited), fund the printed
address manually at https://faucet.solana.com and re-run — the same wallet
is reused, so funding it once is enough. Set `ANCHR_DEVNET_RPC_URL` to a
dedicated endpoint if the public devnet RPC rate-limits you.

## devnet-updte-test.js

Verifies the **update** path of V2 record writes on a fixed, reused domain
— the branch `devnet-test.js` never hits because it always registers a
fresh domain. It calls `devnet.bindings.createRecordV2Instruction` then
`devnet.bindings.updateRecordV2Instruction` directly, mirroring the
create-then-update fallback in `lib/sns.js` (which itself cannot run on
devnet — the top-level SDK functions hardcode mainnet program IDs).

```bash
node scripts/devnet-test.js       # once, to create + fund the wallet
node scripts/devnet-updte-test.js
```

## devnet-verify-v2.js

Byte-level check of a written V2 record: derives the record account PDA
with the devnet constants, fetches the raw account, parses the
name-registry + record-header layout from `@bonfida/sns-records`, and
asserts the deserialized content equals the expected CID. Run it after
the write scripts:

```bash
node scripts/devnet-verify-v2.js [domain] [expectedCid]
# defaults: anchr-update-fallback-test + the last CID devnet-updte-test.js wrote
```

`devnet-utils.js` holds the shared wallet persistence and the V2 record
PDA derivation used by all three scripts.
