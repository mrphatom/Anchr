/**
 * devnet-verify-v2.js — byte-level verification of an SNS V2 record on
 * devnet. Where devnet-test.js stops at "the CID bytes appear somewhere
 * in the account data", this script parses the account layout exactly
 * and asserts the deserialized content equals the CID that was written.
 *
 * Account layout (verified against the compiled sources, not guessed):
 *   @bonfida/spl-name-service record_v2/getRecordV2Key.mjs
 *     -> record PDA seeds: [sha256("SPL Name Service" + "\x02" + record),
 *        CENTRAL_STATE_SNS_RECORDS, domainKey] under NAME_PROGRAM_ID.
 *        The SDK's own getRecordV2Key can't be used — it hardcodes the
 *        MAINNET sns-records constants; we reproduce it with
 *        devnet.constants instead (see deriveRecordKeyV2 in
 *        devnet-utils.js, cross-checked against the keys inside the
 *        instruction devnet.bindings.createRecordV2Instruction emits).
 *   @bonfida/sns-records dist/index.mjs (Record.deserialize / getContent)
 *     -> account data = 96-byte name-registry header (NAME_REGISTRY_LEN),
 *        then an 8-byte RecordHeader { stalenessValidation u16,
 *        rightOfAssociationValidation u16, contentLength u32 }, then
 *        stalenessId + roaId (each present only if its validation enum
 *        is set: None=0 bytes, Ethereum=20, Solana/UnverifiedSolana=32 —
 *        getValidationLength), then the record content.
 *   record_v2/deserializeRecordV2Content.mjs
 *     -> for IPFS (a UTF8_ENCODED record) the content is just utf-8.
 *
 * Usage:
 *   node scripts/devnet-verify-v2.js [domain] [expectedCid]
 * Defaults target the fixed domain + last CID written by
 * devnet-updte-test.js.
 */

import { Connection } from '@solana/web3.js';
import { devnet, Record } from '@bonfida/spl-name-service';
import { DEVNET_RPC, deriveRecordKeyV2 } from './devnet-utils.js';

const NAME_REGISTRY_LEN = 96; // sns-records NAME_REGISTRY_LEN
const RECORD_HEADER_LEN = 8;  // u16 + u16 + u32

// getValidationLength from @bonfida/sns-records, inlined (the package's
// exports map doesn't expose it).
const VALIDATION_LENGTHS = { 0: 0, 2: 20, 1: 32, 3: 32 }; // None, Ethereum, Solana, UnverifiedSolana

function parseRecordAccount(data) {
  if (data.length < NAME_REGISTRY_LEN + RECORD_HEADER_LEN) {
    throw new Error(`Account data too short (${data.length} bytes) to contain a V2 record`);
  }
  const headerOffset = NAME_REGISTRY_LEN;
  const stalenessValidation = data.readUInt16LE(headerOffset);
  const roaValidation = data.readUInt16LE(headerOffset + 2);
  const contentLength = data.readUInt32LE(headerOffset + 4);
  for (const [name, v] of [['stalenessValidation', stalenessValidation], ['rightOfAssociationValidation', roaValidation]]) {
    if (!(v in VALIDATION_LENGTHS)) throw new Error(`Unknown ${name}: ${v}`);
  }

  const contentOffset = headerOffset + RECORD_HEADER_LEN
    + VALIDATION_LENGTHS[stalenessValidation]
    + VALIDATION_LENGTHS[roaValidation];

  const content = data.subarray(contentOffset, contentOffset + contentLength);
  return { stalenessValidation, roaValidation, contentLength, contentOffset, content };
}

async function main() {
  const domain = process.argv[2] || 'anchr-update-fallback-test';
  const expectedCid = process.argv[3]
    || 'bafysecondcall00000000000000000000000000000000000000000000';

  const connection = new Connection(DEVNET_RPC, 'confirmed');
  console.log('Using RPC:', DEVNET_RPC);
  console.log(`Domain: ${domain}   Expected CID: ${expectedCid}`);

  const recordKey = deriveRecordKeyV2(domain, Record.IPFS);
  console.log('Derived record account:', recordKey.toBase58());

  const info = await connection.getAccountInfo(recordKey);
  if (!info) {
    console.log('❌ No record account at the derived address — run devnet-test.js / devnet-updte-test.js first.');
    process.exit(1);
  }

  console.log('Account owner:', info.owner.toBase58());
  console.log('Account data length:', info.data.length, 'bytes');
  console.log('Owner is devnet SNS_RECORDS_ID:', info.owner.equals(devnet.constants.SNS_RECORDS_ID));

  const { stalenessValidation, roaValidation, contentLength, contentOffset, content } = parseRecordAccount(info.data);
  console.log(`RecordHeader: stalenessValidation=${stalenessValidation} roaValidation=${roaValidation} contentLength=${contentLength}`);
  console.log(`Content offset: ${contentOffset}, raw content bytes (${content.length}):`);
  console.log(' ', content.toString('utf-8'));
  console.log('  hex:', content.toString('hex'));

  // IPFS is a UTF8_ENCODED record (record_v2/const.mjs), so
  // deserializeRecordV2Content is just utf-8 decoding — no punycode,
  // bech32, or address parsing applies.
  const deserialized = content.toString('utf-8');
  console.log('\n--- RESULT ---');
  console.log('Deserialized content:', deserialized);

  if (deserialized === expectedCid) {
    console.log('✅ MATCH — byte-level verification passed: the CID written by the V2 path deserializes exactly.');
  } else {
    console.log(`❌ MISMATCH — expected "${expectedCid}". The account exists but the content differs.`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('\n❌ Verify failed:', err);
  process.exit(1);
});
