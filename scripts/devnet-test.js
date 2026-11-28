/**
 * devnet-test.js — Standalone, throwaway V2 verification script.
 *
 * NOT part of the Anchr CLI (MVP scope is locked to `init`/`deploy` only —
 * see docs/ROADMAP.md). This exists purely to verify the SNS V2 record
 * write path end-to-end on Solana DEVNET before trusting lib/sns.js or
 * turning deploy.yml's auto-trigger on. Run manually with:
 *
 *   node scripts/devnet-test.js
 *
 * Uses Solana DEVNET only. Devnet SOL is free and worthless — this is
 * safe to run as many times as needed, unlike anything touching mainnet.
 *
 * STATUS OF WHAT'S VERIFIED vs GUESSED:
 *  - V1 record writes (createNameRegistry / updateNameRegistryData) are
 *    ABANDONED — they repeatedly failed with an unexplained second-signer
 *    requirement. This script no longer touches them.
 *  - devnet.bindings.registerDomainNameV2 — CONFIRMED against the SDK's
 *    own .d.ts (dist/esm/devnet.d.ts): returns TransactionInstruction[],
 *    pays in the mint passed (wrapped SOL via NATIVE_MINT here).
 *  - devnet.bindings.createRecordV2Instruction — CONFIRMED against the
 *    compiled devnet.mjs: it derives the record PDA and builds the
 *    allocate+post instruction against the DEVNET SNS_RECORDS_ID /
 *    NAME_PROGRAM_ID constants (unlike the top-level functions, which
 *    hardcode mainnet IDs and cannot run on devnet at all).
 *  - Readback is a smoke check: the record account is derived with the
 *    same seeds the SDK uses (see deriveRecordKeyV2 below) and its raw
 *    data is scanned for the CID bytes. Byte-exact deserialization is
 *    covered separately by scripts/devnet-verify-v2.js.
 */

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import {
  Connection,
  Keypair,
  Transaction,
  PublicKey,
  SystemProgram
} from '@solana/web3.js';
import {
  getAssociatedTokenAddressSync,
  createAssociatedTokenAccountInstruction,
  createSyncNativeInstruction,
  NATIVE_MINT
} from '@solana/spl-token';
import { devnet, Record } from '@bonfida/spl-name-service';
import { sendAndConfirm } from '../lib/solana-confirm.js';

// Defaults to the public devnet RPC, but that's shared across every Replit
// user (and everyone else) hitting it at once, so it's prone to sustained
// 429s that have nothing to do with your own request volume. Set
// ANCHR_DEVNET_RPC_URL to a free dedicated endpoint (Helius, QuickNode,
// Syndica, Alchemy, etc.) to get a quota that's actually yours alone.
const DEVNET_RPC = process.env.ANCHR_DEVNET_RPC_URL || 'https://api.devnet.solana.com';
const TEST_DOMAIN = `anchr-test-${Date.now()}`; // unique per run, avoids domain collisions
const WRAP_AMOUNT_SOL = 0.05; // covers registration fee + rent; bump if it fails
const FAKE_CID = 'bafybeigdyrztestcidxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx';
const WALLET_FILE = '.devnet-test-wallet.json';

/**
 * The wallet is the thing that needs devnet SOL — unlike TEST_DOMAIN, it
 * must stay THE SAME across runs when the automated airdrop fails and
 * you're funding it manually via faucet.solana.com. Without this, every
 * re-run would generate a fresh throwaway address, abandoning whatever
 * you just funded. Delete this file if you ever want a clean new wallet.
 * Gitignored — never commit a keypair, even a throwaway one.
 */
function loadOrCreateWallet() {
  if (existsSync(WALLET_FILE)) {
    const secretKey = Uint8Array.from(JSON.parse(readFileSync(WALLET_FILE, 'utf-8')));
    return { wallet: Keypair.fromSecretKey(secretKey), reused: true };
  }
  const wallet = Keypair.generate();
  writeFileSync(WALLET_FILE, JSON.stringify(Array.from(wallet.secretKey)));
  return { wallet, reused: false };
}

/**
 * Reproduces the SDK's V2 record-account PDA derivation using the DEVNET
 * constants. Verified against the compiled sources:
 *   utils/getHashedNameSync.mjs  -> sha256(HASH_PREFIX + name)
 *   utils/getDomainKeySync.mjs   -> for "<record>.<domain>" at V2, the
 *     hashed name is sha256("SPL Name Service" + "\x02" + record), the
 *     name class is CENTRAL_STATE_SNS_RECORDS, and the parent is the
 *     domain's own name-account key.
 *   utils/getNameAccountKeySync.mjs -> PDA seeds are
 *     [hashedName, nameClass, nameParent] under NAME_PROGRAM_ID.
 *
 * The top-level getRecordV2Key can't be used here: it imports the MAINNET
 * sns-records constants, so it would derive the wrong address on devnet.
 */
function deriveRecordKeyV2(domain, recordName) {
  const hashed = createHash('sha256')
    .update('SPL Name Service' + '\x02' + recordName, 'utf8')
    .digest();
  const { pubkey: domainKey } = devnet.utils.getDomainKeySync(domain);
  const [recordKey] = PublicKey.findProgramAddressSync(
    [hashed, devnet.constants.CENTRAL_STATE_SNS_RECORDS.toBuffer(), domainKey.toBuffer()],
    devnet.constants.NAME_PROGRAM_ID
  );
  return recordKey;
}

async function main() {
  const connection = new Connection(DEVNET_RPC, 'confirmed');
  console.log('Using RPC:', DEVNET_RPC);
  console.log('');

  // 1. Reuse the same throwaway wallet across runs (see loadOrCreateWallet
  //    comment above) — never reuse a REAL wallet for this, only this
  //    disposable devnet-only one.
  const { wallet, reused } = loadOrCreateWallet();
  console.log(`Test wallet (${reused ? 'reused from last run' : 'newly generated'}):`, wallet.publicKey.toBase58());

  // 2. Airdrop devnet SOL — skip if this wallet already has enough
  const existingBalance = await connection.getBalance(wallet.publicKey);
  if (existingBalance >= 0.02 * 1_000_000_000) {
    console.log(`Wallet already funded (${existingBalance / 1_000_000_000} SOL) — skipping airdrop.`);
  } else {
    console.log('Requesting devnet airdrop (1 SOL)...');
    try {
      const airdropSig = await connection.requestAirdrop(wallet.publicKey, 1_000_000_000);
      const start = Date.now();
      let confirmed = false;
      while (Date.now() - start < 30_000) {
        const { value } = await connection.getSignatureStatus(airdropSig);
        if (value?.confirmationStatus === 'confirmed' || value?.confirmationStatus === 'finalized') {
          confirmed = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }
      if (!confirmed) throw new Error('Airdrop confirmation timed out');
      console.log('Airdrop confirmed.');
    } catch (err) {
      console.error(
        'Airdrop failed (devnet faucet is often rate-limited). Manually fund this address ' +
        `at https://faucet.solana.com, then re-run — this SAME wallet will be reused ` +
        `next time, so funding it once is enough.\nAddress: ${wallet.publicKey.toBase58()}`
      );
      throw err;
    }
  }

  // 3. Wrap SOL into wSOL — but only if this wallet doesn't already have a
  //    wrapped-SOL account from a previous run. Re-running the create
  //    instruction on an already-existing account fails with "Provided
  //    owner is not allowed" — same reused-wallet issue as the airdrop
  //    check above, just one step later.
  const ata = getAssociatedTokenAddressSync(NATIVE_MINT, wallet.publicKey);
  const ataInfo = await connection.getAccountInfo(ata);
  if (ataInfo) {
    console.log('Wrapped SOL account already exists from a previous run — skipping wrap step.');
  } else {
    console.log(`Wrapping ${WRAP_AMOUNT_SOL} SOL...`);
    const wrapTx = new Transaction().add(
      createAssociatedTokenAccountInstruction(wallet.publicKey, ata, wallet.publicKey, NATIVE_MINT),
      SystemProgram.transfer({
        fromPubkey: wallet.publicKey,
        toPubkey: ata,
        lamports: Math.round(WRAP_AMOUNT_SOL * 1_000_000_000)
      }),
      createSyncNativeInstruction(ata)
    );
    await sendAndConfirm(connection, wrapTx, [wallet]);
    console.log('Wrapped.');
  }

  // 4. Register a throwaway devnet domain. registerDomainNameV2 returns a
  //    flat TransactionInstruction[] (confirmed in devnet.d.ts) and pays
  //    the registration fee from the wrapped-SOL account.
  console.log(`\nRegistering devnet domain: ${TEST_DOMAIN}`);
  const registerIxs = await devnet.bindings.registerDomainNameV2(
    connection,
    TEST_DOMAIN,
    1_000,
    wallet.publicKey,
    ata,
    NATIVE_MINT
  );
  console.log(`registerDomainNameV2 returned ${registerIxs.length} instruction(s)`);

  const registerTx = new Transaction().add(...registerIxs);
  const registerSig = await sendAndConfirm(connection, registerTx, [wallet]);
  console.log('Domain registered. Tx:', `https://explorer.solana.com/tx/${registerSig}?cluster=devnet`);

  // 5. Write a fake IPFS record via the V2 path — the part this script
  //    exists to verify. devnet.bindings.createRecordV2Instruction bundles
  //    record-account creation AND the content write into one instruction
  //    (confirmed in a prior live run's program logs: "Instruction: Create"
  //    followed by "Instruction: Update Data").
  console.log('\nWriting IPFS record (V2)...');
  const writeIx = devnet.bindings.createRecordV2Instruction(
    TEST_DOMAIN,
    Record.IPFS,
    FAKE_CID,
    wallet.publicKey, // owner
    wallet.publicKey  // payer
  );
  const writeTx = new Transaction().add(writeIx);
  const writeSig = await sendAndConfirm(connection, writeTx, [wallet]);
  console.log('Write tx sent:', `https://explorer.solana.com/tx/${writeSig}?cluster=devnet`);

  // 6. Read back: derive the record account the same way the SDK does and
  //    check it exists, is owned by the devnet SNS records program, and
  //    its raw data contains the CID we wrote. This is deliberately a
  //    smoke check — scripts/devnet-verify-v2.js does the byte-exact
  //    deserialize-and-compare pass.
  console.log('\n--- RESULT ---');
  const recordKey = deriveRecordKeyV2(TEST_DOMAIN, Record.IPFS);
  console.log('Record account:', recordKey.toBase58());
  const recordInfo = await connection.getAccountInfo(recordKey);

  if (!recordInfo) {
    console.log('❌ MISMATCH — record account does not exist after a confirmed write.');
    console.log('   The createRecordV2Instruction path needs investigation before trusting lib/sns.js.');
    process.exit(1);
  }

  const ownerOk = recordInfo.owner.equals(devnet.constants.SNS_RECORDS_ID);
  const cidBytes = Buffer.from(FAKE_CID, 'utf-8');
  const cidFound = recordInfo.data.includes(cidBytes);

  console.log('Account owner is devnet SNS_RECORDS_ID:', ownerOk);
  console.log('Raw account data contains the CID:', cidFound);
  console.log('Wrote:     ', FAKE_CID);

  if (ownerOk && cidFound) {
    console.log(
      '✅ MATCH — the V2 write path works on devnet. This validates the ' +
      'approach lib/sns.js uses (same instruction shape, mainnet constants); ' +
      'lib/sns.js itself still needs one live mainnet run before fully trusting it.'
    );
  } else {
    console.log(
      '❌ MISMATCH — do not trust lib/sns.js yet. The write confirmed on-chain ' +
      'but the record account does not look right; inspect the tx on the devnet explorer.'
    );
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('\n❌ Devnet test failed:', err);
  process.exit(1);
});
