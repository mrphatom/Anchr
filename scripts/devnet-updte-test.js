/**
 * devnet-updte-test.js — verifies the UPDATE path of SNS V2 record writes,
 * which devnet-test.js never exercises (it always registers a fresh,
 * uniquely-named domain, so the record never pre-exists).
 *
 * This mirrors the create-then-update fallback logic in lib/sns.js's
 * writeIpfsRecord, but calls devnet.bindings.* directly — the production
 * top-level functions hardcode mainnet program IDs and cannot run on
 * devnet at all (confirmed in the compiled dist: they import the mainnet
 * constants module, while devnet.bindings uses the devnet constants).
 *
 * Uses one FIXED domain name and writes TWICE: the first write creates
 * the record, the second must go through updateRecordV2Instruction —
 * the path that was previously untested.
 *
 * Reuses the same persisted wallet as devnet-test.js
 * (.devnet-test-wallet.json, gitignored) — run devnet-test.js at least
 * once first so that wallet exists and is funded/wrapped.
 *
 *   node scripts/devnet-updte-test.js
 */

import { readFileSync, existsSync } from 'node:fs';
import { Connection, Keypair, Transaction } from '@solana/web3.js';
import { getAssociatedTokenAddressSync, NATIVE_MINT } from '@solana/spl-token';
import { devnet, Record } from '@bonfida/spl-name-service';
import { sendAndConfirm } from '../lib/solana-confirm.js';

const DEVNET_RPC = process.env.ANCHR_DEVNET_RPC_URL || 'https://api.devnet.solana.com';
const WALLET_FILE = '.devnet-test-wallet.json';
const FIXED_DOMAIN = 'anchr-update-fallback-test'; // NOT timestamped — reused every run, on purpose

async function sendRecordWrite(connection, domain, cid, wallet, { forceUpdate }) {
  const ix = forceUpdate
    ? devnet.bindings.updateRecordV2Instruction(domain, Record.IPFS, cid, wallet.publicKey, wallet.publicKey)
    : devnet.bindings.createRecordV2Instruction(domain, Record.IPFS, cid, wallet.publicKey, wallet.publicKey);
  const tx = new Transaction().add(ix);
  return sendAndConfirm(connection, tx, [wallet]);
}

async function main() {
  const connection = new Connection(DEVNET_RPC, 'confirmed');
  console.log('Using RPC:', DEVNET_RPC);

  if (!existsSync(WALLET_FILE)) {
    throw new Error(`No ${WALLET_FILE} found — run devnet-test.js at least once first to create a funded wallet.`);
  }
  const secretKey = Uint8Array.from(JSON.parse(readFileSync(WALLET_FILE, 'utf-8')));
  const wallet = Keypair.fromSecretKey(secretKey);
  console.log('Wallet:', wallet.publicKey.toBase58());

  // Register the fixed domain if it doesn't already exist (skip if it
  // does — same reused-across-runs pattern as devnet-test.js).
  const { pubkey: domainKey } = devnet.utils.getDomainKeySync(FIXED_DOMAIN);
  const domainInfo = await connection.getAccountInfo(domainKey);

  if (domainInfo) {
    console.log(`Domain "${FIXED_DOMAIN}" already registered — skipping registration.`);
  } else {
    console.log(`Registering "${FIXED_DOMAIN}" for the first time...`);
    const ata = getAssociatedTokenAddressSync(NATIVE_MINT, wallet.publicKey);
    const registerIxs = await devnet.bindings.registerDomainNameV2(
      connection,
      FIXED_DOMAIN,
      1_000,
      wallet.publicKey,
      ata,
      NATIVE_MINT
    );
    const registerTx = new Transaction().add(...registerIxs);
    const registerSig = await sendAndConfirm(connection, registerTx, [wallet]);
    console.log('Registered. Tx:', `https://explorer.solana.com/tx/${registerSig}?cluster=devnet`);
  }

  // First write — CREATE path. If a previous partial run already created
  // the record, this fails; in that case skip straight to the update test.
  console.log('\n--- First record write (create path) ---');
  try {
    const sig = await sendRecordWrite(connection, FIXED_DOMAIN, 'bafyfirstcall000000000000000000000000000000000000000000000', wallet, { forceUpdate: false });
    console.log('Create write succeeded. Tx:', `https://explorer.solana.com/tx/${sig}?cluster=devnet`);
  } catch (err) {
    console.log(`Create write failed (${err.message}) — record may already exist; continuing to update test.`);
  }

  // Second write — UPDATE path, the actual subject of this script. The
  // record definitely exists now (either from the call above or a prior
  // run), so updateRecordV2Instruction is the only correct instruction.
  console.log('\n--- Second record write (update path — the real test) ---');
  const sig = await sendRecordWrite(connection, FIXED_DOMAIN, 'bafysecondcall00000000000000000000000000000000000000000000', wallet, { forceUpdate: true });
  console.log('Update write succeeded. Tx:', `https://explorer.solana.com/tx/${sig}?cluster=devnet`);

  console.log('\n--- RESULT ---');
  console.log(
    '✅ Update-path write confirmed on devnet. Combined with devnet-test.js ' +
    '(create path) this covers both branches of lib/sns.js\'s create-then-update ' +
    'fallback — via the devnet.bindings equivalents, since the production ' +
    'top-level functions cannot run against devnet.'
  );
}

main().catch((err) => {
  console.error('\n❌ Update-fallback test failed:', err);
  process.exit(1);
});
