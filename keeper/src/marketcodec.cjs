"use strict";
// Pure decoder for the pm-AMM `Market` account. No SDK, no web3.js, so a generated function can ship it alone.
// The field order and types come from the SDK IDL (keeper/node_modules/@pm-amm/sdk/src/idl/pm_amm.json, account
// "Market"); the codec test checks this table against the IDL and the output against the SDK's own decode.

const PROGRAM_ID = "GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y";
const DATA_SIZE = 443;
const DISCRIMINATOR = Uint8Array.from([219, 190, 213, 55, 0, 227, 198, 154]);

const SIZE = { pubkey: 32, u64: 8, i64: 8, u128: 16, bool: 1, u8: 1, u16: 2, name: 64 };
const FIELDS = [
  ["authority", "pubkey"], ["market_id", "u64"], ["collateral_mint", "pubkey"], ["yes_mint", "pubkey"],
  ["no_mint", "pubkey"], ["vault", "pubkey"], ["start_ts", "i64"], ["end_ts", "i64"], ["l_zero", "u128"],
  ["reserve_yes", "u128"], ["reserve_no", "u128"], ["last_accrual_ts", "i64"], ["cum_yes_per_share", "u128"],
  ["cum_no_per_share", "u128"], ["total_yes_distributed", "u64"], ["total_no_distributed", "u64"],
  ["total_lp_shares", "u128"], ["resolved", "bool"], ["winning_side", "u8"], ["bump", "u8"], ["name", "name"],
  ["initial_price_bps", "u16"], ["group", "pubkey"], ["unclaimed_excess_yes", "u64"], ["unclaimed_excess_no", "u64"],
];
const OFFSET = {};
let end = DISCRIMINATOR.length;
for (const [name, type] of FIELDS) { OFFSET[name] = end; end += SIZE[type]; }
const MIN_LEN = end;

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function base58(bytes) {
  let n = 0n;
  for (const b of bytes) n = n * 256n + BigInt(b);
  let s = "";
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const b of bytes) { if (b !== 0) break; s = "1" + s; }
  return s;
}

const FRAC = 2 ** 48;
// Same split as the SDK's i80f48ToNumber: integer part and fraction part converted separately.
function i80f48(view, at) {
  const raw = view.getBigUint64(at, true) | (view.getBigUint64(at + 8, true) << 64n);
  const scale = 1n << 48n;
  return Number(raw / scale) + Number(raw % scale) / FRAC;
}

// bytes: Uint8Array or Buffer of one account. Throws on a wrong discriminator or a buffer that is not exactly DATA_SIZE bytes.
// Chain times are numbers (unix seconds), reserves and lZero are raw units as numbers, as curve.cjs expects.
function decodeMarket(bytes) {
  if (bytes.length < MIN_LEN) throw new RangeError("decodeMarket: account too short");
  if (bytes.length !== DATA_SIZE) throw new RangeError(`decodeMarket: account is ${bytes.length} bytes, expected ${DATA_SIZE}`);
  for (let i = 0; i < DISCRIMINATOR.length; i++) if (bytes[i] !== DISCRIMINATOR[i]) throw new TypeError("decodeMarket: not a Market account");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const key = (f) => base58(bytes.subarray(OFFSET[f], OFFSET[f] + 32));
  const nameBytes = bytes.subarray(OFFSET.name, OFFSET.name + SIZE.name);
  let len = nameBytes.length;
  while (len > 0 && nameBytes[len - 1] === 0) len--;
  const name = new TextDecoder("utf-8").decode(nameBytes.subarray(0, len)).replace(/[\u0000-\u001f\u007f]/g, " ");
  return {
    authority: key("authority"),
    marketId: view.getBigUint64(OFFSET.market_id, true).toString(),
    startTs: Number(view.getBigInt64(OFFSET.start_ts, true)),
    endTs: Number(view.getBigInt64(OFFSET.end_ts, true)),
    lZero: i80f48(view, OFFSET.l_zero),
    reserveYes: i80f48(view, OFFSET.reserve_yes),
    reserveNo: i80f48(view, OFFSET.reserve_no),
    lastAccrualTs: Number(view.getBigInt64(OFFSET.last_accrual_ts, true)),
    resolved: bytes[OFFSET.resolved] !== 0,
    winningSide: bytes[OFFSET.winning_side],
    name,
    initialPriceBps: view.getUint16(OFFSET.initial_price_bps, true),
    group: key("group"),
  };
}

module.exports = { PROGRAM_ID, DATA_SIZE, DISCRIMINATOR, FIELDS, OFFSET, base58, decodeMarket };
