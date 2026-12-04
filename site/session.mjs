import {EvidenceAdmissionError,parseEvidenceJSON,REPLAY_INTEGERS} from "./evidence-admission.mjs";

/** Bounded local Phaseflow interchange. Never calls a network or evaluates imported text. */
export const LIMITS = Object.freeze({
  bytes: 8 * 1024 * 1024, events: 25000, durationUs: 900000000,
  depth: 12, string: 10000, keys: 512, array: 4096, nodes: 20000,
  checkpoints: 16, checkpointInterval: 128, checkpointBytes: 128 * 1024,
});
const SCHEMA = 'helyx.phaseflow.replay';
const VERSION = 1;
const MODES = new Set(['recorded', 'synthetic', 'live']);
const BAD_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const enc = new TextEncoder();
const bytes = value => enc.encode(value).length;
const json = value => JSON.stringify(value);
function insist(ok, error) { if (!ok) throw Error(error); }
function record(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const p = Object.getPrototypeOf(value);
  return p === Object.prototype || p === null;
}
function fieldsOnly(value, fields, at) {
  insist(record(value), at + ' must be an object.');
  insist(Object.keys(value).every(k => fields.includes(k)), 'Unsupported field in ' + at + '.');
}
function token(value, length, at) {
  insist(typeof value === 'string' && value.length > 0 && value.length <= length &&
    !/[\x00-\x1F\x7F]/.test(value), 'Invalid ' + at + '.');
  return value;
}
function wallDate(value) {
  insist(typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(value),
    'Receipt UTC must be an ISO 8601 UTC timestamp.');
  const seconds = value.slice(0,19);
  const date = new Date(seconds + 'Z');
  insist(Number.isFinite(date.valueOf()) && date.toISOString().slice(0,19) === seconds,
    'Invalid receipt UTC timestamp.');
  return value;
}
function timeString(value) {
  if (typeof value === 'number') insist(Number.isSafeInteger(value), 'Invalid monotonic capture offset.');
  if (typeof value === 'number' || typeof value === 'bigint') value = String(value);
  insist(typeof value === 'string' && /^(0|[1-9]\d{0,8})$/.test(value), 'Invalid monotonic capture offset.');
  insist(Number(value) <= LIMITS.durationUs, 'Capture duration limit reached.');
  return value;
}
function cloneData(value, convertBigInt) {
  let remaining = LIMITS.nodes;
  function walk(item, depth) {
    insist(--remaining >= 0 && depth <= LIMITS.depth, 'Capture payload is too complex.');
    if (item === null || typeof item === 'boolean') return item;
    if (typeof item === 'string') {
      insist(item.length <= LIMITS.string, 'Capture payload string is too long.');
      return item;
    }
    if (typeof item === 'number') {
      insist(Number.isFinite(item) && (!Number.isInteger(item) || Number.isSafeInteger(item)),
        'Capture payload has a non-finite or unsafe Number; use exact decimal strings.');
      return item;
    }
    if (typeof item === 'bigint' && convertBigInt) {
      const candidate = item.toString();
      insist(candidate.length <= LIMITS.string, 'Capture payload integer is too long.');
      return candidate;
    }
    if (Array.isArray(item)) {
      insist(item.length <= LIMITS.array, 'Capture payload array is too long.');
      return Array.from(item, child => walk(child, depth + 1));
    }
    insist(record(item), 'Capture payload contains an unsupported value.');
    const keys = Object.keys(item);
    insist(keys.length <= LIMITS.keys, 'Capture payload object has too many keys.');
    const copy = {};
    for (const key of keys) {
      insist(key.length <= 128 && !BAD_KEYS.has(key), 'Unsafe capture payload key.');
      const d = Object.getOwnPropertyDescriptor(item, key);
      insist(d && 'value' in d, 'Capture payload properties must be plain data.');
      copy[key] = walk(d.value, depth + 1);
    }
    return copy;
  }
  insist(record(value), 'Event data or projection must be an object.');
  return walk(value, 0);
}
function header({chain, source, mode}) {
  insist(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/.test(token(chain, 100, 'chain')), 'Invalid chain.');
  insist(MODES.has(mode), 'Unsupported capture mode.');
  return {schema: SCHEMA, version: VERSION, chain, source: token(source, 256, 'source'),
    mode, stopReason: null, events: []};
}
function eventAt(payload, seq, timeUs, utc, previous, convertBigInt) {
  fieldsOnly(payload, ['kind', 'data', 'projection'], 'event payload');
  const kind = token(payload.kind, 48, 'event kind');
  insist(/^[A-Za-z][A-Za-z0-9_.-]*$/.test(kind), 'Invalid event kind.');
  const e = {seq, timeUs: timeString(timeUs), utc: wallDate(utc), kind};
  insist(previous === null || BigInt(e.timeUs) >= BigInt(previous), 'Capture offset regressed.');
  if (Object.hasOwn(payload, 'data')) {
    e.data = cloneData(payload.data, convertBigInt);
  }
  if (Object.hasOwn(payload, 'projection')) e.projection = cloneData(payload.projection, convertBigInt);
  return e;
}
function validateSession(input) {
  fieldsOnly(input, ['schema', 'version', 'chain', 'source', 'mode', 'stopReason', 'events'], 'capture');
  insist(input.schema === SCHEMA && input.version === VERSION, 'Unsupported replay schema or version.');
  insist(Array.isArray(input.events) && input.events.length <= LIMITS.events, 'Invalid capture event count.');
  const output = header(input);
  if (input.stopReason != null) output.stopReason = token(input.stopReason, 160, 'capture stop reason');
  let totalBytes = bytes(json(output)), previous = null;
  for (const e of input.events) {
    fieldsOnly(e, ['seq', 'timeUs', 'utc', 'kind', 'data', 'projection'], 'event');
    insist(typeof e.seq === 'number' && e.seq === output.events.length, 'Invalid event sequence.');
    insist(typeof e.timeUs === 'string', 'Monotonic capture offset must be a decimal string in interchange.');
    const {seq, timeUs, utc, ...payload} = e;
    const event = eventAt(payload, seq, timeUs, utc, previous, false);
    totalBytes += bytes(json(event)) + (seq > 0 ? 1 : 0);
    insist(totalBytes <= LIMITS.bytes, 'Capture byte limit reached.');
    previous = event.timeUs;
    output.events.push(event);
  }
  return output;
}
export function decodeSessionBytes(input) {
  insist(input instanceof Uint8Array && input.byteLength <= LIMITS.bytes, 'File exceeds the 8 MiB import limit.');
  return new TextDecoder("utf-8",{fatal:true}).decode(input);
}
export function parseSession(text) {
  insist(typeof text === 'string' && text.length <= LIMITS.bytes && bytes(text) <= LIMITS.bytes,
    'Capture file is too large or not text.');
  let data;
  try { data = parseEvidenceJSON(text, {integerFields:REPLAY_INTEGERS,preserveLargeIntegers:false}); }
  catch (error) {
    if(error.code!=="invalid-json")throw error;
    throw new EvidenceAdmissionError("malformed","invalid-json","Capture is not valid JSON.",{cause:error});
  }
  return validateSession(data);
}
export function serializeSession(session) {
  return json(validateSession(session));
}
function applyProjection(current, event) {
  return event.projection ? {...current, ...event.projection} : current;
}
function makeFrame(events, index, checkpoints = []) {
  insist(Number.isSafeInteger(index) && index >= 0 && index < events.length, 'Replay frame index is out of range.');
  let next = 0, p = {};
  for (let i = checkpoints.length - 1; i >= 0; i--) {
    const c = checkpoints[i];
    if (c.next <= index + 1) { next = c.next; p = c.projection; break; }
  }
  for (;next <= index;next++) p = applyProjection(p, events[next]);
  return structuredClone({event: events[index], projection: p});
}
export function reconstruct(session, index) { return makeFrame(validateSession(session).events, index); }
export function createJournal({chain = 'genesis_29-2', source = 'local', mode = 'recorded'} = {}) {
  const capture = header({chain, source, mode}), events = capture.events;
  const checkpoints = [];
  let stopReason = null, totalBytes = bytes(json(capture)), current = {};
  function append(payload, timeUs, utc) {
    if (stopReason !== null) return false;
    try {
      insist(events.length < LIMITS.events, 'Capture event limit reached.');
      const e = eventAt(payload, events.length, timeUs, utc, events.at(-1)?.timeUs ?? null, true);
      const nextBytes = totalBytes + bytes(json(e)) + (events.length ? 1 : 0);
      // Reserve a small metadata budget so the reason remains exportable at the byte limit.
      insist(nextBytes <= LIMITS.bytes - 1024, 'Capture byte limit reached.');
      const next = applyProjection(current, e);
      events.push(e);
      current = next;
      totalBytes = nextBytes;
      if (events.length % LIMITS.checkpointInterval === 0 && bytes(json(current)) <= LIMITS.checkpointBytes) {
        checkpoints.push({next: events.length, projection: current});
        if (checkpoints.length > LIMITS.checkpoints) checkpoints.shift();
      }
      return true;
    } catch (e) {
      stopReason = typeof e?.message === 'string' ? e.message.replace(/[\x00-\x1F\x7F]/g, ' ').slice(0,160) : 'Capture stopped on invalid input.';
      capture.stopReason = stopReason;
      totalBytes += bytes(json(stopReason)) - 4; // Replaces the serialized null.
      return false;
    }
  }
  return Object.freeze({append, session: () => structuredClone(capture), size: () => events.length,
    bytes: () => totalBytes, reason: () => stopReason, frame: index => makeFrame(events, index, checkpoints)});
}
