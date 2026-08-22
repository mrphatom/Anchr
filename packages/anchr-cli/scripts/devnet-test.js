/**
 * devnet-test.js — Standalone, throwaway verification script.
 *
 * NOT part of the Anchr CLI (MVP scope is locked to `init`/`deploy` only —
 * see docs/ROADMAP.md). This exists purely to verify the SNS write path
 * actually works before trusting lib/sns.js or turning deploy.yml's
 * auto-trigger on. Run manually with:
 *
 *   node scripts/devnet-test.js
 *
 * Uses Solana DEVNET only. Devnet SOL is free and worthless — this is
 * safe to run as many times as needed, unlike anything touching mainnet.
 *
 * STATUS OF WHAT'S VERIFIED vs GUESSED:
 *  - Devnet domain registration (devnet.bindings.registerDomainNameV2) —
 *    CONFIRMED against Bonfida's own docs, and via multiple live runs.
 *  - Devnet program ID for the SNS Registrar — CONFIRMED against
 *    Bonfida/sns-registrar's own GitHub README.
 *  - Domain registration requires payment in WRAPPED SOL, not native SOL —
 *    CONFIRMED (stated explicitly in Bonfida's registration docs).
 *  - V1 write path (devnet.bindings.createNameRegistry) — CONFIRMED BROKEN:
 *    fails with "missing signature for public key [...]" for an unexplained
 *    second signer. Three guessed parameter orders didn't resolve it.
 *    Kept in this script (wrapped in try/catch) for reference only.
 *  - V2 write path (createRecordV2Instruction / updateRecordV2Instruction) —
 *    signature CONFIRMED directly from source (read straight out of
 *    node_modules/@bonfida/spl-name-service/dist/esm/devnet.d.ts, not
 *    guessed): (domain: string, record: Record, content: string, owner:
 *    PublicKey, payer: PublicKey) => TransactionInstruction. Not async,
 *    unlike every V1 function. This is the path actually being tested now.
 *  - V2 readback (top-level getRecordV2) — NOT CONFIRMED whether it
 *    correctly targets devnet's program, since no devnet-specific read
 *    variant was found in devnet.bindings/devnet.utils. This script finds
 *    out directly rather than assuming either way.
 */

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { inspect } from 'node:util';
import {
  Connection,
  Keypair,
  Transaction,
  SystemProgram
} from '@solana/web3.js';
import {
  getAssociatedTokenAddressSync,
  createAssociatedTokenAccountInstruction,
  createSyncNativeInstruction,
  NATIVE_MINT
} from '@solana/spl-token';
import {
  devnet,
  Record,
  getRecordV2
} from '@bonfida/spl-name-service';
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

async function main() {
  const connection = new Connection(DEVNET_RPC, 'confirmed');
  console.log('Using RPC:', DEVNET_RPC);
  console.log('');

  console.log('Available devnet.bindings functions:', Object.keys(devnet.bindings));
  console.log('Available devnet.utils functions:', Object.keys(devnet.utils));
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

  // 4. Register a throwaway devnet domain — CONFIRMED pattern for the call
  //    itself, but the exact SHAPE of what it returns (single instruction
  //    vs an array of instructions) wasn't independently verified. Logging
  //    it and handling both shapes rather than guessing.
  console.log(`\nRegistering devnet domain: ${TEST_DOMAIN}`);
  const registerIx = await devnet.bindings.registerDomainNameV2(
    connection,
    TEST_DOMAIN,
    1_000,
    wallet.publicKey,
    ata,
    NATIVE_MINT
  );
  console.log('registerDomainNameV2 returned:', Array.isArray(registerIx) ? `array of ${registerIx.length}` : typeof registerIx);

  const registerTx = new Transaction();
  if (Array.isArray(registerIx)) {
    registerTx.add(...registerIx);
  } else {
    registerTx.add(registerIx);
  }
  const registerSig = await sendAndConfirm(connection, registerTx, [wallet]);
  console.log('Domain registered. Tx:', `https://explorer.solana.com/tx/${registerSig}?cluster=devnet`);

  // 5. V1 write path — KNOWN ISSUE, kept for reference only. Wrapped so
  //    its confirmed "missing signature" failure doesn't block reaching
  //    the V2 attempt below, which is the actual point of this run.
  console.log('\n--- V1 attempt (known to fail at the create step) ---');
  const recordName = `IPFS.${TEST_DOMAIN}`;
  const RECORD_SPACE = 1_000;

  try {
    const createIx = await devnet.bindings.createNameRegistry(
      connection,
      recordName,
      RECORD_SPACE,
      wallet.publicKey,
      wallet.publicKey,
      undefined,
      undefined,
      devnet.constants.ROOT_DOMAIN_ACCOUNT
    );
    const createTx = new Transaction();
    if (Array.isArray(createIx)) {
      createTx.add(...createIx);
    } else {
      createTx.add(createIx);
    }
    const createSig = await sendAndConfirm(connection, createTx, [wallet]);
    console.log('V1 record account created (unexpected success!). Tx:', `https://explorer.solana.com/tx/${createSig}?cluster=devnet`);
  } catch (err) {
    console.log('V1 createNameRegistry failed as expected:', err.message || err);
  }

  // 6. V2 write path — THIS is the actual test we're here for. Signature
  //    CONFIRMED directly from source (node_modules/@bonfida/spl-name-service
  //    /dist/esm/devnet.d.ts):
  //      createRecordV2Instruction: (domain, record, content, owner, payer) => TransactionInstruction
  //      updateRecordV2Instruction: (domain, record, content, owner, payer) => TransactionInstruction
  //    Notably NOT async (no Promise wrapper) — unlike every V1 function.
  //    owner and payer are both our own wallet here, so only one real
  //    signature is needed, which should avoid V1's unexplained
  //    second-signer problem entirely.
  console.log('\n--- V2 attempt ---');
  console.log(`Creating V2 IPFS record for ${TEST_DOMAIN}...`);

  const createV2Ix = devnet.bindings.createRecordV2Instruction(
    TEST_DOMAIN,
    Record.IPFS,
    FAKE_CID,
    wallet.publicKey, // owner
    wallet.publicKey  // payer
  );
  const createV2Tx = new Transaction().add(createV2Ix);
  const createV2Sig = await sendAndConfirm(connection, createV2Tx, [wallet]);
  console.log('V2 record created. Tx:', `https://explorer.solana.com/tx/${createV2Sig}?cluster=devnet`);

  // 7. Read it back. NOT CONFIRMED whether the top-level getRecordV2
  //    (mainnet-focused, like other top-level functions) correctly
  //    targets devnet's SNS_RECORDS_ID program, or whether it needs a
  //    devnet-specific equivalent that doesn't appear to exist in
  //    devnet.bindings/devnet.utils. Trying it directly — the real
  //    result here is the answer, not a guess.
  console.log('\nReading back via top-level getRecordV2...');
  try {
    const recordV2 = await getRecordV2(connection, TEST_DOMAIN, Record.IPFS);
    console.log('\n--- V2 RESULT ---');
    console.log('Wrote:     ', FAKE_CID);
    console.log('Read back: ', inspect(recordV2, { depth: 3 }));
  } catch (err) {
    console.log('getRecordV2 readback failed:', err.message || err);
    console.log('(This may mean getRecordV2 needs a devnet-specific variant that doesn\'t exist yet — the write itself may still have succeeded; check the explorer link above.)');
  }
}

main().catch((err) => {
  console.error('\n❌ Devnet test failed:', err);
  process.exit(1);
});
