/**
 * devnet-utils.js — shared helpers for the scripts/devnet-*.js verification
 * scripts. Not part of the CLI.
 */

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { Keypair, PublicKey } from '@solana/web3.js';
import { devnet } from '@bonfida/spl-name-service';

// Defaults to the public devnet RPC, but that's shared across every Replit
// user (and everyone else) hitting it at once, so it's prone to sustained
// 429s that have nothing to do with your own request volume. Set
// ANCHR_DEVNET_RPC_URL to a free dedicated endpoint (Helius, QuickNode,
// Syndica, Alchemy, etc.) to get a quota that's actually yours alone.
export const DEVNET_RPC = process.env.ANCHR_DEVNET_RPC_URL || 'https://api.devnet.solana.com';
export const WALLET_FILE = '.devnet-test-wallet.json';

/**
 * The wallet is the thing that needs devnet SOL — unlike the per-run test
 * domain, it must stay THE SAME across runs when the automated airdrop
 * fails and you're funding it manually via faucet.solana.com. Without
 * this, every re-run would generate a fresh throwaway address, abandoning
 * whatever you just funded. Delete this file if you ever want a clean new
 * wallet. Gitignored — never commit a keypair, even a throwaway one.
 */
export function loadOrCreateWallet() {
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
 * constants — the devnet equivalent of the SDK's (mainnet-only)
 * record_v2/getRecordV2Key, which cannot be used here because it imports
 * the mainnet sns-records constants.
 *
 * Verified against the compiled sources:
 *   utils/getHashedNameSync.mjs      -> sha256(HASH_PREFIX + name),
 *     HASH_PREFIX = "SPL Name Service" on devnet too
 *   utils/getDomainKeySync.mjs       -> for "<record>.<domain>" at V2 the
 *     hashed name is sha256("SPL Name Service" + "\x02" + record), the
 *     name class is CENTRAL_STATE_SNS_RECORDS, and the parent is the
 *     domain's own name-account key
 *   utils/getNameAccountKeySync.mjs  -> PDA seeds are
 *     [hashedName, nameClass, nameParent] under NAME_PROGRAM_ID
 *
 * Cross-checked offline: the key this returns appears verbatim in the
 * account list of the TransactionInstruction produced by
 * devnet.bindings.createRecordV2Instruction.
 */
export function deriveRecordKeyV2(domain, recordName) {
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
