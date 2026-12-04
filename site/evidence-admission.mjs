/** Wire and normalized protocol fields. Structural admission conveys no chain or signature trust. */
export class EvidenceAdmissionError extends Error {
  constructor(classification, code, message, options) {
    super(message, options);
    this.name = "EvidenceAdmissionError";
    this.classification = classification;
    this.code = code;
  }
}

export function requireEvidence(condition, classification, code, message) {
  if (!condition) throw new EvidenceAdmissionError(classification, code, message);
}

export function evidenceReason(error, fallback) {
  return error instanceof EvidenceAdmissionError
    ? error.classification + " evidence [" + error.code + "]: " + error.message
    : fallback;
}

const WIRE_INTEGERS = new Set([
  "height", "block_height", "last_height", "earliest_block_height", "latest_block_height",
  "round", "step", "type", "index", "validator_index", "voting_power", "power", "block_id_flag",
  "flag", "block_size", "num_txs", "transactions", "count", "total", "block", "app",
]);
export const REPLAY_INTEGERS = Object.freeze([
  "version", "seq", "timeUs", "height", "round", "step", "generation", "index",
  "expectedCount", "power", "total",
]);

/** Check member names and integer tokens before native JSON parsing.
 * Exact large decimal integers are passed to the field validator as decimal strings.
 * Callers bound the response or file before invoking the decoder.
 */
export function parseEvidenceJSON(text, {integerFields = WIRE_INTEGERS, preserveLargeIntegers = true} = {}) {
  requireEvidence(typeof text === "string", "malformed", "invalid-json", "Evidence is not JSON text.");
  const structure = /["{}]/g;
  const escapeOrEnd = /["\\]/g;
  const afterString = /[\t\n\r ]*:[\t\n\r ]*/y;
  const number = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[Ee][+-]?[0-9]+)?/y;
  const canonical = /^-?(?:0|[1-9][0-9]*)$/;
  const fields = integerFields instanceof Set ? integerFields : new Set(integerFields);
  let copied = 0;
  const chunks = [];
  const objects = [];
  try {
    // Arrays add no member names. Only braces outside strings change object scope.
    for (let token; (token = structure.exec(text));) {
      if (token[0] === "{") {
        objects.push(null);
        continue;
      }
      if (token[0] === "}") {
        objects.pop();
        continue;
      }
      const start = token.index;
      escapeOrEnd.lastIndex = structure.lastIndex;
      let close = escapeOrEnd.exec(text);
      while (close?.[0] === "\\") {
        escapeOrEnd.lastIndex++;
        close = escapeOrEnd.exec(text);
      }
      if (!close) break;
      const end = escapeOrEnd.lastIndex;
      structure.lastIndex = end;
      afterString.lastIndex = end;
      if (!objects.length || !afterString.test(text)) continue;

      const encodedKey = text.slice(start + 1, end - 1);
      const key = encodedKey.includes("\\") ? JSON.parse(text.slice(start, end)) : encodedKey;
      const names = objects[objects.length - 1] ??= new Set();
      requireEvidence(!names.has(key), "inconsistent", "duplicate-json-member", "Duplicate JSON member name.");
      names.add(key);
      if (!fields.has(key)) continue;

      number.lastIndex = afterString.lastIndex;
      const match = number.exec(text);
      if (!match) continue;
      const raw = match[0];
      requireEvidence(canonical.test(raw) && raw !== "-0",
        "malformed", "invalid-integer-token", "Expected a canonical decimal integer for " + key + ".");
      if (preserveLargeIntegers && !Number.isSafeInteger(Number(raw))) {
        chunks.push(text.slice(copied, match.index), '"' + raw + '"');
        copied = number.lastIndex;
      }
    }
    if (chunks.length) chunks.push(text.slice(copied));
    return JSON.parse(chunks.length ? chunks.join("") : text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new EvidenceAdmissionError("malformed", "invalid-json", "Evidence is not valid JSON.", {cause:error});
  }
}

export const MAX_INT64 = 9223372036854775807n;
const MAX_INT32 = 2147483647n;
const MAX_UINT32 = 4294967295n;
const MAX_UINT64 = 18446744073709551615n;

function boundedUint(value, max, label, code) {
  requireEvidence(typeof value === "string" || (Number.isSafeInteger(value) && !Object.is(value,-0)),
    "malformed", code, "Expected an exact unsigned integer for " + label + ".");
  const raw = String(value);
  requireEvidence(/^(0|[1-9][0-9]{0,19})$/.test(raw),
    "malformed", code, "Invalid unsigned integer for " + label + ".");
  const n = BigInt(raw);
  requireEvidence(n <= max, "malformed", code, label + " exceeds the supported range.");
  return n;
}

export function uint(value) {
  return boundedUint(value, MAX_INT64, "int64", "invalid-uint");
}

export function positive(value) {
  const result = uint(value);
  requireEvidence(result > 0n, "malformed", "invalid-positive", "Expected a positive height or voting power.");
  return result;
}

export function readRound(value) {
  return boundedUint(value, MAX_INT32, "round (int32)", "invalid-round").toString();
}

export function readVersion(value, allowZero) {
  const n = boundedUint(value, MAX_UINT64, "consensus header version", "invalid-header-version");
  requireEvidence(allowZero || n > 0n, "malformed", "invalid-header-version", "Invalid consensus header version.");
  return n.toString();
}

const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);
const HASH = /^[0-9A-Fa-f]{64}$/;
const emptyHash = value => value === "" || value === null;
const equalParts = (a, b) => a.total === b.total && a.hash === b.hash;

/** Allow equivalent aliases after normalization. Validate every supplied representation. */
export function readAliases(record, keys, decode, equivalent, code) {
  const supplied = keys.filter(key => Object.hasOwn(record, key));
  if (!supplied.length) return undefined;
  const value = decode(record[supplied[0]]);
  for (const key of supplied.slice(1)) {
    requireEvidence(equivalent(value, decode(record[key])), "inconsistent", code,
      "Conflicting " + keys.join(" and ") + " aliases.");
  }
  return value;
}

function readParts(raw) {
  requireEvidence(isRecord(raw), "malformed", "invalid-part-set", "Invalid BlockID part-set.");
  const total = boundedUint(raw.total, MAX_UINT32, "BlockID part count (uint32)", "invalid-part-count");
  if (total === 0n && emptyHash(raw.hash)) return {total, hash:""};
  requireEvidence(total > 0n && typeof raw.hash === "string" && HASH.test(raw.hash),
    "malformed", "incomplete-block-id", "Incomplete BlockID.");
  return {total, hash:raw.hash.toUpperCase()};
}

export function readBlockID(raw, {allowNil = false, allowPartial = false} = {}) {
  requireEvidence(isRecord(raw), raw == null ? "unavailable" : "malformed", "invalid-block-id", "Missing or invalid BlockID.");
  const parts = readAliases(raw, ["parts", "part_set_header"], value => value === null ? null : readParts(value),
    (a, b) => a === null || b === null ? a === b : equalParts(a, b), "conflicting-part-set-aliases");
  requireEvidence(parts != null || allowPartial, "unavailable", "block-id-parts-unavailable",
    "Missing complete canonical BlockID part set.");
  if (allowNil && emptyHash(raw.hash) && parts?.total === 0n) return null;
  requireEvidence(typeof raw.hash === "string" && HASH.test(raw.hash) && parts?.total !== 0n,
    "malformed", "incomplete-block-id", "Incomplete BlockID.");
  return {hash:raw.hash.toUpperCase(), parts:parts ?? null};
}

export function sameBlockID(a, b) {
  return Boolean(a?.parts && b?.parts && a.hash === b.hash && equalParts(a.parts, b.parts));
}

export function voteBlockID(id) {
  if (id === null) return null;
  const {hash, parts} = id;
  const total = parts.total.toString(), partHash = parts.hash;
  return {key:hash + ":" + total + ":" + partHash, hash, total, partHash};
}

export function displayBlockID(id) {
  if (!id?.parts) return id?.hash ? id.hash + " · Part set unavailable" : "BlockID unavailable";
  return voteBlockID(id).key;
}

export function candidateLabels(candidates) {
  const short = id => id.hash.slice(0,8)+"…"+id.hash.slice(-5)+" / "+id.total+":"+id.partHash.slice(0,6);
  const counts = new Map();
  for (const id of candidates) counts.set(short(id),(counts.get(short(id))??0)+1);
  return candidates.map(id=>counts.get(short(id))===1?short(id):id.key);
}

const ADDRESS = /^[0-9A-Fa-f]{40}$/;
const ZERO_TIME = /^0001-01-01T00:00:00(?:\.0{1,9})?Z$/;
const UTC = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/;
const absentField = value => value == null || value === "";
export function readCommitSignature(raw) {
  const flag = uint(raw?.block_id_flag);
  requireEvidence(flag === 1n || flag === 2n || flag === 3n,
    "malformed", "invalid-signature-flag", "Unknown commit signature flag.");
  const {validator_address:address, signature, timestamp} = raw;
  if (flag === 1n) {
    requireEvidence(absentField(address) && absentField(signature) &&
      (timestamp == null || (typeof timestamp === "string" && ZERO_TIME.test(timestamp))),
      "inconsistent", "noncanonical-absent-signature", "Noncanonical absent signature entry.");
    return {kind:"absent", address:null};
  }
  requireEvidence(typeof address === "string" && ADDRESS.test(address),
    "malformed", "invalid-consensus-address", "Invalid consensus address.");
  // Ed25519 and compact secp256k1 signatures use 64 bytes. Check their
  // canonical padded base64 before interpreting the flag as participation.
  requireEvidence(typeof signature === "string" && /^[A-Za-z0-9+/]{86}==$/.test(signature),
    signature == null ? "unavailable" : "malformed", "invalid-signature-encoding", "Invalid encoded signature field.");
  const bytes = atob(signature);
  requireEvidence(bytes.length === 64 && btoa(bytes) === signature,
    "malformed", "invalid-signature-encoding", "Invalid encoded signature field.");
  if (timestamp != null) {
    const second = typeof timestamp === "string" && UTC.test(timestamp) ? timestamp.slice(0,19) : null;
    const date = new Date(second ? second + "Z" : NaN);
    requireEvidence(second !== null && Number.isFinite(date.valueOf()) && date.toISOString().slice(0,19) === second,
      "malformed", "invalid-signature-time", "Invalid commit signature timestamp.");
  }
  return {kind:flag === 2n ? "block" : "nil", address:address.toUpperCase()};
}
