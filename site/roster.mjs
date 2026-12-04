/** Load the complete provider-reported validator set at one explicit height.
 * Network-free until the caller injects a bounded RPC transport.
 */
import {MAX_TOTAL_POWER, MAX_VALIDATORS, SOURCE, positive, readValidator, uint} from "./core.mjs";
import {EvidenceAdmissionError,requireEvidence} from "./evidence-admission.mjs";

export const MAX_ROSTER_SIZE = MAX_VALIDATORS;
export class RosterCapacityError extends EvidenceAdmissionError {
  constructor(total){
    super("unavailable","roster-capacity",`Validator set exceeds supported capacity: ${total} reported, maximum ${MAX_ROSTER_SIZE}.`);
    this.name="RosterCapacityError";this.total=total;
  }
}

function need(condition, message) {
  if (!condition) throw new Error(message);
}

function rpcResult(wire) {
  requireEvidence(wire && !wire.error && wire.result && typeof wire.result === "object" && !Array.isArray(wire.result),
    "unavailable","rpc-result-unavailable","The provider did not return a usable RPC result.");
  return wire.result;
}

/** Validate identity from a /status response obtained through the same configured endpoint. */
export function verifyChainIdentity(wire, expectedChain = SOURCE.chain) {
  need(typeof expectedChain === "string" && expectedChain.length > 0, "Expected chain identity is missing.");
  const chain = rpcResult(wire).node_info?.network;
  need(chain === expectedChain, "RPC status does not match the expected chain.");
  return chain;
}

async function readPage(request, height, page, perPage, signal) {
  signal?.throwIfAborted();
  if (!signal) return request("/validators", height, {page, perPage, signal});
  // Abort even if an injected/alternate transport fails to settle on cancellation.
  let onAbort;
  const cancellation = new Promise((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, {once: true});
  });
  try {
    return await Promise.race([request("/validators", height, {page, perPage, signal}), cancellation]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

/** request(route, height, {page, perPage, signal}) returns the raw JSON-RPC envelope.
 * Returned rows are concatenated in server page/index order, not sorted by address.
 * Any inconsistent, missing, partial or oversized response rejects the entire roster.
 */
export async function loadRoster(height, {
  request,
  signal,
  maxValidators = MAX_ROSTER_SIZE,
  perPage = 100,
  includeKeys = false,
} = {}) {
  need(typeof request === "function", "A roster RPC transport is required.");
  need(Number.isInteger(maxValidators) && maxValidators >= 1 && maxValidators <= MAX_ROSTER_SIZE,
    "Invalid validator roster cap.");
  need(Number.isInteger(perPage) && perPage >= 1 && perPage <= 100, "Invalid validator page size.");
  const expectedHeight = positive(height).toString();
  const rows = [], seen = new Set();
  let expectedTotal, powerTotal = 0n;

  for (let page = 1; expectedTotal === undefined || rows.length < expectedTotal; page++) {
    const wire = await readPage(request, expectedHeight, page, perPage, signal);
    signal?.throwIfAborted();
    const result = rpcResult(wire);
    requireEvidence(positive(result.block_height).toString() === expectedHeight,
      "inconsistent","roster-height-mismatch","Validator response is from a different height.");
    const rawTotal = positive(result.total);
    if(rawTotal>BigInt(MAX_ROSTER_SIZE))throw new RosterCapacityError(rawTotal);
    need(rawTotal <= BigInt(maxValidators), "Validator roster exceeds the configured cap.");
    const total = Number(rawTotal);
    if (expectedTotal === undefined) expectedTotal = total;
    else requireEvidence(total === expectedTotal,
      "inconsistent","roster-total-mismatch","Validator total changed across pages.");
    const expectedCount = Math.min(perPage, expectedTotal - rows.length);
    requireEvidence(Array.isArray(result.validators) && result.validators.length === expectedCount &&
      uint(result.count) === BigInt(expectedCount),
      "inconsistent","roster-page-count-mismatch","Validator page is incomplete or inconsistent.");

    for (const raw of result.validators) {
      const row=readValidator(raw,{includeKeys});
      const {address,power}=row;
      need(!seen.has(address), "Duplicate validator address across roster.");
      powerTotal += power;
      need(powerTotal <= MAX_TOTAL_POWER, "Total validator power is out of CometBFT range.");
      seen.add(address);
      rows.push(row);
    }
  }
  signal?.throwIfAborted();
  return rows;
}
