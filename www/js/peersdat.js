// Reads Bitcoin Core peers.dat files with the peersdat-wasm WebAssembly
// module, see peersdat-wasm/ and the README. The file is read here in the
// browser: nothing is uploaded. The module returns the addrman as JSON like
// getrawaddrman's, with the last success and attempts of each entry, but
// never the key of the addrman (nKey).
//
// The module (225 kB) is only downloaded when a peers.dat file is loaded. It
// isn't part of a plain checkout of the repository: then loading a peers.dat
// file fails with a message saying so, and everything else works as before.

const PEERS_DAT_MODULE = "peersdat/peersdat_wasm.js";
const PEERS_DAT_WASM = "peersdat/peersdat_wasm_bg.wasm";

// the promise of the initialized module, or null if it isn't loaded yet or
// couldn't be loaded
let peersDatModule = null;

function loadPeersDatModule() {
  if (peersDatModule === null) {
    peersDatModule = (async () => {
      let base = document.baseURI;
      let res = await fetch(new URL(PEERS_DAT_WASM, base));
      if (!res.ok) {
        if (res.status == 404) {
          throw new Error("reading peers.dat files isn't available here: the peersdat module "
            + "isn't deployed with this copy of addrman-observer (see peersdat-wasm/build.sh)");
        }
        throw new Error(`could not load the peersdat module: HTTP ${res.status} ${res.statusText}`.trim());
      }
      let module = await import(new URL(PEERS_DAT_MODULE, base).href);
      await module.default({ module_or_path: await res.arrayBuffer() });
      return module;
    })();
    // try again the next time
    peersDatModule.catch(() => { peersDatModule = null; });
  }
  return peersDatModule;
}

// Whether the bytes look like a JSON text, e.g. a getrawaddrman dump, rather
// than a binary file like peers.dat: the first character other than
// whitespace or a byte order mark is "{" or "[".
function looksLikeJSON(bytes) {
  let i = 0;
  if (bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF) {
    i = 3;
  }
  while (i < bytes.length && [0x20, 0x09, 0x0A, 0x0D].includes(bytes[i])) {
    i++;
  }
  return bytes[i] == 0x7B || bytes[i] == 0x5B;
}

// Reads a peers.dat file, which can be zstd-compressed, and returns the JSON
// text of its addrman. If the node used an asmap, the asmap bytes are needed
// to place all tried entries: without them, or with another asmap,
// peers_dat.asmap in the result is "missing" or "different". Throws an Error
// with a message for the user if the file can't be read.
async function readPeersDat(bytes, asmapBytes) {
  let module = await loadPeersDatModule();
  let start = performance.now();
  let json = module.readPeersDat(bytes, asmapBytes || undefined);
  console.log(`read peers.dat in ${(performance.now() - start).toFixed(0)} ms`);
  return json;
}

// Bitcoin Core's AddrInfo::IsTerrible() of an entry of a peers.dat file at
// the time now (in seconds), as if the node had just loaded the file: then
// the last try (m_last_try), which isn't stored, is 0.
const ADDRMAN_RETRIES = 3;
const ADDRMAN_MAX_FAILURES = 10;
const ADDRMAN_MIN_FAIL_SECONDS = 7 * 24 * 60 * 60;
const ADDRMAN_HORIZON_SECONDS = 30 * 24 * 60 * 60;

function isTerrible(entry, now) {
  if (now <= 60) {
    // never remove things tried in the last minute
    return false;
  }
  if (entry.time > now + 10 * 60) {
    // came in a flying DeLorean
    return true;
  }
  if (now - entry.time > ADDRMAN_HORIZON_SECONDS) {
    // not seen in recent history
    return true;
  }
  if (entry.last_success == 0 && entry.attempts >= ADDRMAN_RETRIES) {
    // tried N times and never a success
    return true;
  }
  if (now - entry.last_success > ADDRMAN_MIN_FAIL_SECONDS && entry.attempts >= ADDRMAN_MAX_FAILURES) {
    // N successive failures in the last week
    return true;
  }
  return false;
}

// The network of a peers.dat file, e.g. "mainnet". A custom signet has an
// unknown network magic.
function peersDatNetwork(peersDat) {
  return peersDat.network || `unknown network (magic ${peersDat.magic}, a custom signet?)`;
}

// for the tests with node
if (typeof module !== "undefined") {
  module.exports = { looksLikeJSON, isTerrible };
}
