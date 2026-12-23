// Looks up the names and countries of autonomous systems (AS) with the
// asmap-wasm WebAssembly module, see asmap-wasm/ and the README, and the AS
// numbers of addresses in the latest asmap of bitcoin-core/asmap-data, for
// addrman data of nodes that don't use an asmap. The module is 4.5 MB, mostly
// the embedded AS names, and the asmap 1.6 MB, so they are only downloaded
// when the user asks for it. They aren't part of a plain checkout of the
// repository: then the download fails and everything else works as before.

const AS_LOOKUP_MODULE = "asmap/asmap_wasm.js";
const AS_LOOKUP_WASM = "asmap/asmap_wasm_bg.wasm";
const AS_LOOKUP_ASMAP = "asmap/latest_asmap.dat";

const asLookup = {
  // "idle", "loading", "ready", "unavailable" (the files aren't there) or
  // "error"
  status: "idle",
  error: null,
  // the bytes downloaded so far, while loading
  loaded: 0,
  module: null,
  // the latest asmap, or null if it couldn't be loaded, see asmapError
  asmap: null,
  // the bytes of the latest asmap, e.g. to read a peers.dat file of a node
  // that used it, see js/peersdat.js
  asmapBytes: null,
  asmapError: null,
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
    let received = [0, 0];
    let fetchFile = (path, i) => fetchWithProgress(new URL(path, base), (bytes) => {
      received[i] = bytes;
      asLookup.loaded = received[0] + received[1];
      setASLookupStatus("loading");
    });
    // the AS names can be shown without the asmap, e.g. for addrman data
    // with mapped_as, so a failure to load the asmap isn't an error
    let [wasm, asmap] = await Promise.all([
      fetchFile(AS_LOOKUP_WASM, 0),
      fetchFile(AS_LOOKUP_ASMAP, 1).catch((err) => err),
    ]);
    let module = await import(new URL(AS_LOOKUP_MODULE, base).href);
    await module.default({ module_or_path: wasm });
    asLookup.module = module;
    try {
      if (asmap instanceof Error) {
        throw asmap;
      }
      asLookup.asmap = new module.Asmap(new Uint8Array(asmap));
      asLookup.asmapBytes = new Uint8Array(asmap);
    } catch (err) {
      console.error("could not load the latest asmap:", err);
      asLookup.asmapError = err;
    }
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

// Looks up the AS numbers of the addresses of the entries and of their
// sources in the latest asmap, and sets them as their mapped_as and
// source_mapped_as, like a node using the asmap would. Unmapped addresses
// have no AS number. This is for addrman data of nodes without asmap: the AS
// numbers of a node with asmap are kept. Returns false if the asmap isn't
// loaded.
function lookupMappedASes(entries) {
  if (!asLookup.asmap) {
    return false;
  }
  // the index of an address in the addresses that are looked up, or -1 if it
  // has no AS. Many entries share a source.
  let indices = new Map();
  let addresses = [];
  let indexOf = (address, network) => {
    let key = `${network} ${address}`;
    let index = indices.get(key);
    if (index === undefined) {
      let bytes = getMappedASAddress(address, network);
      index = bytes ? addresses.push(bytes) - 1 : -1;
      indices.set(key, index);
    }
    return index;
  };
  let entryIndices = entries.map((e) => [indexOf(e.address, e.network), indexOf(e.source, e.source_network)]);

  let bytes = new Uint8Array(addresses.length * 16);
  for (const [i, address] of addresses.entries()) {
    bytes.set(address, i * 16);
  }
  let asns = asLookup.asmap.lookup(bytes);

  for (const [i, entry] of entries.entries()) {
    let [address, source] = entryIndices[i];
    if (address >= 0 && asns[address] != 0) {
      entry.mapped_as = asns[address];
    }
    if (source >= 0 && asns[source] != 0) {
      entry.source_mapped_as = asns[source];
    }
  }
  return true;
}
