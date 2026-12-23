// Looks up the names and countries of autonomous systems (AS) with the
// asmap-wasm WebAssembly module, see asmap-wasm/ and the README. The module
// is 4.5 MB, mostly the embedded AS names, so it's only downloaded when the
// user asks for it. It's not part of a plain checkout of the repository: then
// the download fails and everything else works as before.

const AS_LOOKUP_MODULE = "asmap/asmap_wasm.js";
const AS_LOOKUP_WASM = "asmap/asmap_wasm_bg.wasm";

const asLookup = {
  // "idle", "loading", "ready", "unavailable" (the files aren't there) or
  // "error"
  status: "idle",
  error: null,
  // the bytes downloaded so far, while loading
  loaded: 0,
  module: null,
  // AS number -> { handle, description, country } or null if unknown
  infos: new Map(),
  // called when the status changes
  listeners: [],
};

function setASLookupStatus(status, error = null) {
  asLookup.status = status;
  asLookup.error = error;
  for (const listener of asLookup.listeners) {
    listener(asLookup);
  }
}

// Fetches a file into an ArrayBuffer and calls onProgress with the number of
// bytes received so far. Throws an error with the HTTP status as its status
// if the response isn't ok.
async function fetchWithProgress(url, onProgress) {
  let res = await fetch(url);
  if (!res.ok) {
    let err = new Error(`HTTP ${res.status} ${res.statusText}`.trim());
    err.status = res.status;
    throw err;
  }
  if (!res.body) {
    return await res.arrayBuffer();
  }
  let reader = res.body.getReader();
  let chunks = [];
  let received = 0;
  for (;;) {
    let { done, value } = await reader.read();
    if (done) {
      break;
    }
    chunks.push(value);
    received += value.length;
    onProgress(received);
  }
  let bytes = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes.buffer;
}

// Downloads and initializes the module, unless it's already loaded or being
// loaded. Never throws: a failure is shown as the status.
async function loadASLookup() {
  if (asLookup.status == "loading" || asLookup.status == "ready") {
    return;
  }
  asLookup.loaded = 0;
  setASLookupStatus("loading");
  try {
    let base = document.baseURI;
    let wasm = await fetchWithProgress(new URL(AS_LOOKUP_WASM, base), (received) => {
      asLookup.loaded = received;
      setASLookupStatus("loading");
    });
    let module = await import(new URL(AS_LOOKUP_MODULE, base).href);
    await module.default({ module_or_path: wasm });
    asLookup.module = module;
    setASLookupStatus("ready");
  } catch (err) {
    let unavailable = err.status == 404;
    (unavailable ? console.warn : console.error)("could not load the AS lookup:", err);
    setASLookupStatus(unavailable ? "unavailable" : "error", err);
  }
}

// The name and country of an AS, or null if the module isn't loaded or the
// AS isn't in its dataset. The names come from a third-party dataset, so they
// must be escaped before they're used as HTML.
function asInfo(asn) {
  if (!asLookup.module || !Number.isInteger(asn) || asn < 0 || asn > 0xFFFFFFFF) {
    return null;
  }
  if (!asLookup.infos.has(asn)) {
    let info = asLookup.module.asInfo(asn);
    let plain = null;
    if (info) {
      plain = { handle: info.handle, description: info.description, country: info.country };
      info.free();
    }
    asLookup.infos.set(asn, plain);
  }
  return asLookup.infos.get(asn);
}

// The AS number with the name and country of the AS, if known, e.g.
// "AS24940 Hetzner Online GmbH, DE". As text, not as HTML.
function formatAS(asn) {
  let info = asInfo(asn);
  if (!info) {
    return `AS${asn}`;
  }
  return `AS${asn} ${info.description}${info.country ? ", " + info.country : ""}`;
}
