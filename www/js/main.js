const statsTable = d3.select("#stats");

const state = setup_addrman_view(
  "#canvas_wrapper",
  "#canvas",
  "#canvas_highlight",
);

const resetZoomButton = document.getElementById("reset-zoom");
resetZoomButton.onclick = () => reset_zoom(state);
state.zoom.on("zoom.reset-button", ({ transform }) => {
  resetZoomButton.disabled = transform.k == 1 && transform.x == 0 && transform.y == 0;
});

// The color theme can be chosen with the toggle in the navbar: "auto" follows
// the light or dark color scheme of the OS. The choice is stored in
// localStorage and applied by the inline script in index.html before the page
// is rendered. The tables are redrawn when the data-bs-theme attribute changes.
const THEME_STORAGE_KEY = "addrman-observer.theme";
const THEME_CHOICES = ["auto", "light", "dark"];
const THEME_NAMES = { auto: "Auto", light: "Light", dark: "Dark" };
const darkColorScheme = window.matchMedia("(prefers-color-scheme: dark)");
const themeToggle = document.getElementById("theme-toggle");

function loadThemeChoice() {
  try {
    let choice = localStorage.getItem(THEME_STORAGE_KEY);
    return THEME_CHOICES.includes(choice) ? choice : "auto";
  } catch (e) {
    return "auto";
  }
}

function saveThemeChoice(choice) {
  try {
    if (choice == "auto") {
      localStorage.removeItem(THEME_STORAGE_KEY);
    } else {
      localStorage.setItem(THEME_STORAGE_KEY, choice);
    }
  } catch (e) {
    // the choice is kept until the page is reloaded
  }
}

let themeChoice = loadThemeChoice();

function applyColorTheme() {
  let theme = themeChoice;
  if (theme == "auto") {
    theme = darkColorScheme.matches ? "dark" : "light";
  }
  if (document.documentElement.getAttribute("data-bs-theme") != theme) {
    document.documentElement.setAttribute("data-bs-theme", theme);
  }

  let next = THEME_CHOICES[(THEME_CHOICES.indexOf(themeChoice) + 1) % THEME_CHOICES.length];
  let describe = (choice) => choice == "auto" ? "Auto (same as the OS)" : THEME_NAMES[choice];
  let label = `Color theme: ${describe(themeChoice)}. Switch to ${describe(next)}.`;
  themeToggle.dataset.theme = themeChoice;
  themeToggle.querySelector(".theme-toggle-label").textContent = THEME_NAMES[themeChoice];
  themeToggle.setAttribute("aria-label", label);
  themeToggle.title = label;
}

themeToggle.onclick = () => {
  themeChoice = THEME_CHOICES[(THEME_CHOICES.indexOf(themeChoice) + 1) % THEME_CHOICES.length];
  saveThemeChoice(themeChoice);
  applyColorTheme();
};

darkColorScheme.addEventListener("change", applyColorTheme);
applyColorTheme();

function processGetRawAddrman(addrman) {
  reset_addrman_data(state);
  // the details of a peers.dat file, see js/peersdat.js
  state.peersDat = addrman.peers_dat || null;

  let stats = {
    minNTime: +Infinity,
    maxNTime: -Infinity,
  }

  for (const table_name of ["new", "tried"]) {
    for (const bucket_position in addrman[table_name]) {
      let entry = addrman[table_name][bucket_position];
      entry["bucket"] = parseInt(bucket_position.split("/")[0]);
      entry["position"] = parseInt(bucket_position.split("/")[1]);
      entry["table"] = table_name;
      // Without asmap, mapped_as and source_mapped_as can be null. Treat them
      // as absent so they aren't shown or matched as an AS.
      for (const key of ["mapped_as", "source_mapped_as"]) {
        if (entry[key] === null) {
          delete entry[key];
        }
      }
      if ("mapped_as" in entry || "source_mapped_as" in entry) {
        state.asSource = "node";
      }
      state.tables[table_name].table[entry.bucket * 64 + entry.position] = entry;
      state.tree.add(entry);
      stats.maxNTime = Math.max(stats.maxNTime, entry.time)
      stats.minNTime = Math.min(stats.minNTime, entry.time)
    }
  }
  lookupLatestASes(state);
  let slotCounts = countAddressSlots(state.tables);
  state.stats = stats;
  if (state.peersDat) {
    markTerrible(state.tables, stats.maxNTime);
  }
  state.ageColorScale = d3.scaleSequential([stats.minNTime, stats.maxNTime], d3.interpolateRdYlGn);
  statsTable.html(formatStats(state.stats, state.peersDat))
  let entryStats = calcEntryStats(state.tables);
  drawEntryStats(statsTable, entryStats)
  drawAgeStats(statsTable, calcAgeStats(state.tables, state.stats.maxNTime))
  if (state.peersDat) {
    drawConnectionStats(statsTable, calcConnectionStats(state.tables));
  }
  drawServiceStats(statsTable, entryStats)
  drawSlotStats(statsTable, calcSlotStats(slotCounts.new))
  drawPortStats(statsTable, calcPortStats(state.tables))
  drawNetgroupStats(statsTable, calcNetgroupStats(state.tables))
  // in a container of their own, so that they can be drawn again when the AS
  // lookup is loaded
  asStatsContainer = statsTable.append("div").attr("class", "stats-as");
  drawASStats(asStatsContainer, calcASStats(state.tables));
  drawColorLegend(state)
  draw(false, state);
  search(state);
  drawASLookupStatus(asLookup);
}

// If the node doesn't use an asmap, its addrman data has no AS numbers
// (mapped_as). Then they are looked up in the latest asmap, if the user loaded
// it. Returns whether they were looked up.
function lookupLatestASes(state) {
  if (state.asSource !== null) {
    return false;
  }
  let start = performance.now();
  if (!lookupMappedASes(all_entries(state))) {
    return false;
  }
  console.log(`looked up the AS numbers in the latest asmap in ${(performance.now() - start).toFixed(0)} ms`);
  state.asSource = "latest-asmap";
  return true;
}

// The JSON text of the currently loaded getrawaddrman RPC response, or of
// the addrman of the loaded peers.dat file. This is kept as text as
// JSON.parse() can't represent all uint64 service flags exactly and
// processGetRawAddrman() adds fields to the entries.
let loadedGetRawAddrmanJSON = null;
// The file name for "Download JSON".
let downloadName = "getrawaddrman.json";
// The loaded peers.dat file, { bytes, name }, to read it again with the
// latest asmap when the AS lookup is loaded, or null.
let loadedPeersDat = null;

const loadDetails = document.getElementById("load-details");

// The last part of a file name or URL.
function baseName(name) {
  return name.split(/[/?#]/).filter(Boolean).pop() || name;
}

// Loads the JSON text of a getrawaddrman RPC response. The name, e.g. the
// file name or URL, is shown next to the title of the load section, which is
// closed to make room for the other sections.
function loadGetRawAddrmanJSON(json, name) {
  processGetRawAddrman(JSON.parse(json));
  loadedGetRawAddrmanJSON = json;
  loadedPeersDat = null;
  downloadName = "getrawaddrman.json";
  drawPeersDatNote(null);
  document.getElementById("download").disabled = false;
  document.getElementById("empty-state").classList.add("d-none");
  let loadedName = document.getElementById("loaded-name");
  loadedName.textContent = baseName(name);
  loadedName.title = name;
  loadDetails.open = false;
}

// Loads a peers.dat file, which can be zstd-compressed. If the node used an
// asmap and the latest asmap of the AS lookup is loaded, it's passed along:
// if it's the node's asmap, all entries are placed. "Download JSON" offers
// the addrman of the file as JSON like getrawaddrman's, with the last
// success and attempts of the entries, but without the key of the addrman.
async function loadPeersDat(bytes, name) {
  let json = await readPeersDat(bytes, asLookup.asmapBytes);
  loadGetRawAddrmanJSON(json, name);
  loadedPeersDat = { bytes: bytes, name: name };
  // e.g. peers-20261223T000000Z-hal.json for peers-20261223T000000Z-hal.dat.zst
  downloadName = baseName(name).replace(/(\.dat)?(\.zst)?$/i, "") + ".json";
  drawPeersDatNote(state.peersDat);
}

// Loads the bytes of a file or download: a getrawaddrman JSON dump or a
// peers.dat file, told apart by their content.
async function loadAddrmanBytes(bytes, name) {
  if (looksLikeJSON(bytes)) {
    loadGetRawAddrmanJSON(new TextDecoder().decode(bytes), name);
  } else {
    await loadPeersDat(bytes, name);
  }
}

// Shows a note on the entries of a peers.dat file that aren't in the tables
// as their bucket depends on the node's asmap, which isn't loaded. Hidden
// for other files.
function drawPeersDatNote(peersDat) {
  const note = document.getElementById("load-note");
  let unplaced = peersDat ? peersDat.unplaced_new + peersDat.unplaced_tried : 0;
  note.classList.toggle("d-none", unplaced == 0);
  if (unplaced == 0) {
    return;
  }
  let version = peersDat.asmap_version.slice(0, 8);
  let why = `the node bucketed them with an asmap (${version}…), and the bucket of IPv4 and IPv6 addresses depends on their AS.`;
  if (peersDat.asmap == "different") {
    why += " The latest asmap of the AS lookup isn't the node's asmap.";
  } else {
    why += asLookupHint(" Click \"Look up ASes\" to load the latest asmap: if the node used it, they are placed.");
  }
  note.textContent = `${unplaced} ${unplaced == 1 ? "entry isn't" : "entries aren't"} shown: ${why}`;
}

// Reads the loaded peers.dat file again with the latest asmap of the AS
// lookup, if the node used an asmap and it wasn't loaded before. Returns
// whether it's read again.
function reloadPeersDatWithAsmap() {
  if (!loadedPeersDat || !state.peersDat || state.peersDat.asmap != "missing" || !asLookup.asmapBytes) {
    return false;
  }
  let { bytes, name } = loadedPeersDat;
  setLoading(true);
  loadPeersDat(bytes, name).catch(showLoadError).finally(() => setLoading(false));
  return true;
}

function setLoading(loading) {
  document.getElementById("loading").classList.toggle("d-none", !loading);
  if (loading) {
    document.getElementById("load-error").classList.add("d-none");
  }
}

function showLoadError(err) {
  console.error("could not load the addrman data:", err);
  const loadError = document.getElementById("load-error");
  loadError.textContent = `Could not load addrman data: ${err.message || err}`;
  loadError.classList.remove("d-none");
  // show the load controls to try again
  loadDetails.open = true;
}

searchInput.on("input", () => search(state));

function loadFromURL(url) {
  console.log("loading addrman data from", url);
  setLoading(true);
  fetch(url)
    .then((res) => {
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} ${res.statusText}`);
      }
      return res.arrayBuffer();
    })
    .then((buffer) => loadAddrmanBytes(new Uint8Array(buffer), url))
    .catch(showLoadError)
    .finally(() => setLoading(false));
}

document.getElementById("download").onclick = function () {
  if (!loadedGetRawAddrmanJSON) {
    return;
  }
  const blob = new Blob([loadedGetRawAddrmanJSON], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = downloadName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url));
};

const SAMPLE_URL = "https://gist.githubusercontent.com/0xB10C/41aad0f94229172ee799e0948047266e/raw/d46f58f52c16b93857f8e72cba704cfc9f866d9d/mainnet.json";

document.getElementById("load-sample").onclick = function () {
  loadFromURL(SAMPLE_URL);
};

document.getElementById("url-form").addEventListener("submit", function (e) {
  e.preventDefault();
  let url = document.getElementById("url").value.trim();
  if (!url) {
    document.getElementById("url").focus();
    return;
  }
  loadFromURL(url);
});

function loadFromFile(file) {
  console.log("loading addrman data from file", file.name);
  setLoading(true);
  file.arrayBuffer()
    .then((buffer) => loadAddrmanBytes(new Uint8Array(buffer), file.name))
    .catch(showLoadError)
    .finally(() => setLoading(false));
}

document.getElementById('selectFiles').addEventListener('change', function(e) {
  if (e.target.files[0]) {
    loadFromFile(e.target.files[0]);
  }
  // allows choosing the same file again
  e.target.value = "";
});

// Load a getrawaddrman JSON or peers.dat file dropped anywhere on the page. While a file is dragged over
// the page, an overlay is shown. The overlay ignores pointer events, so the
// drag events are counted on the elements below it.
const dropOverlay = document.getElementById("drop-overlay");
let dragDepth = 0;

function isFileDrag(e) {
  return e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files");
}

function showDropOverlay(show) {
  dropOverlay.classList.toggle("show", show);
}

document.addEventListener("dragenter", (e) => {
  if (!isFileDrag(e)) {
    return;
  }
  e.preventDefault();
  dragDepth++;
  showDropOverlay(true);
});

document.addEventListener("dragover", (e) => {
  if (!isFileDrag(e)) {
    return;
  }
  e.preventDefault();
  e.dataTransfer.dropEffect = "copy";
});

document.addEventListener("dragleave", (e) => {
  if (!isFileDrag(e)) {
    return;
  }
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth == 0) {
    showDropOverlay(false);
  }
});

document.addEventListener("drop", (e) => {
  if (!isFileDrag(e)) {
    return;
  }
  e.preventDefault();
  dragDepth = 0;
  showDropOverlay(false);
  if (e.dataTransfer.files.length > 0) {
    loadFromFile(e.dataTransfer.files[0]);
  }
});

window.onload = (event) => {

  const searchParams = new URLSearchParams(window.location.search);
  if (searchParams.has("url")) {
    loadFromURL(searchParams.get("url"));
  }

};

function formatStats(stats, peersDat) {
  let formatTime = (time) =>
    `${new Date(time * 1000).toLocaleString()}<span class="stats-timestamp">${time}</span>`;
  return `
  <dl class="stats-times">
    <dt>Oldest address</dt>
    <dd>${formatTime(stats.minNTime)}</dd>
    <dt>Newest address</dt>
    <dd>${formatTime(stats.maxNTime)}</dd>
    ${peersDat ? formatPeersDatDetails(peersDat) : ""}
  </dl>`;
}

// The network, format and asmap of a peers.dat file, and the entries that
// aren't in the tables, as rows of the stats-times list.
function formatPeersDatDetails(peersDat) {
  let asmap = {
    none: "none",
    matched: "the latest asmap",
    missing: "an asmap that isn't loaded",
    different: "another asmap than the latest",
  }[peersDat.asmap];
  if (peersDat.asmap_version) {
    asmap += `<span class="stats-timestamp" title="SHA256 hash of the asmap file">${escapeHTML(peersDat.asmap_version.slice(0, 16))}…</span>`;
  }
  let rows = `
    <dt>Network</dt>
    <dd>${escapeHTML(peersDatNetwork(peersDat))}</dd>
    <dt>peers.dat</dt>
    <dd>format ${peersDat.format}, ${peersDat.new_entries} new and ${peersDat.tried_entries} tried entries</dd>
    <dt>Node's asmap</dt>
    <dd>${asmap}</dd>`;
  let missing = [
    [peersDat.unplaced_new + peersDat.unplaced_tried, "not placed, as they depend on the node's asmap"],
    [peersDat.lost_new + peersDat.lost_tried, "dropped when Bitcoin Core loads the file (invalid or in a taken slot)"],
  ].filter(([count]) => count > 0);
  for (const [count, why] of missing) {
    rows += `<dt>Not shown</dt><dd>${count} entries ${why}</dd>`;
  }
  return rows;
}

// The key of an address in a table. Like Bitcoin Core's addrman, which keys
// its entries by address and port, the same address with another port is
// another address.
function addressKey(entry) {
  return `${entry.address} ${entry.port}`;
}

// Counts the addrman entries per table and with each of the known service
// flags set (for all entries and for IPv4 and IPv6 entries), and the unique
// addresses per network and table. An address can be in up to 8 new table
// slots, but is counted once per network, like getaddrmaninfo does.
function calcEntryStats(tables) {
  let stats = {
    tables: [],
    // network -> { new, tried } unique addresses
    networks: new Map(),
    addresses: { new: 0, tried: 0 },
    services: Object.keys(SERVICES_NAME).map((flag) => ({ flag: flag, all: 0, clearnet: 0 })),
    entries: 0,
    clearnetEntries: 0,
  };
  for (const [tableName, tableInfo] of Object.entries(tables)) {
    let entries = tableInfo.table.filter(Boolean);
    stats.tables.push({ name: tableName, entries: entries.length, slots: tableInfo.table.length });
    let seen = new Set();
    for (const entry of entries) {
      let clearnet = entry.network == "ipv4" || entry.network == "ipv6";
      stats.entries++;
      stats.clearnetEntries += clearnet;
      let key = addressKey(entry);
      if (!seen.has(key)) {
        seen.add(key);
        if (!stats.networks.has(entry.network)) {
          stats.networks.set(entry.network, { new: 0, tried: 0 });
        }
        stats.networks.get(entry.network)[tableName]++;
        stats.addresses[tableName]++;
      }
      for (const service of stats.services) {
        if (entry.services & service.flag) {
          service.all++;
          service.clearnet += clearnet;
        }
      }
    }
  }
  return stats;
}

function formatPercent(count, total) {
  return total > 0 ? (count / total * 100).toFixed(1) + "%" : "-";
}

// Whether the user opened or closed a statistics group, by its title. This is
// kept when another addrman is loaded and the statistics are drawn again.
const statsGroupOpen = new Map();

// Appends a collapsible statistics group with the title as its summary to the
// container and returns it. The group is open if the user opened it before, or
// by default if open is set. The optional figure is shown next to the title,
// also when the group is closed, and the optional note below the summary.
function addStatsGroup(container, title, { open = false, figure = null, note = null } = {}) {
  let group = container.append("details")
    .attr("class", "stats-group")
    .property("open", statsGroupOpen.has(title) ? statsGroupOpen.get(title) : open)
    .on("toggle", (e) => statsGroupOpen.set(title, e.target.open));
  let summary = group.append("summary");
  summary.append("span").attr("class", "stats-group-title").text(title);
  if (figure) {
    summary.append("span").attr("class", "stats-group-figure").text(figure);
  }
  if (note) {
    group.append("p").attr("class", "stats-note").text(note);
  }
  return group;
}

// Appends a collapsible statistics group with a table to the container, and
// returns the table. The first column is a name, the others are numbers. The
// optional footer rows are shown below the other rows, e.g. for totals. See
// addStatsGroup() for the other options. Uses d3's text() as names can come
// from the loaded JSON.
function addStatsTable(container, caption, header, rows, { footer = [], ...groupOptions } = {}) {
  let alignClass = (_, i) => i > 0 ? "text-end" : null;
  let group = addStatsGroup(container, caption, groupOptions);
  let table = group.append("table")
    .attr("class", "table table-sm stats-table")
    .attr("aria-label", caption);
  table.append("thead").append("tr").selectAll("th").data(header).join("th")
    .attr("scope", "col").attr("class", alignClass).text((d) => d);
  for (const [section, sectionRows] of [["tbody", rows], ["tfoot", footer]]) {
    if (sectionRows.length > 0) {
      table.append(section).selectAll("tr").data(sectionRows).join("tr")
        .selectAll("td").data((d) => d).join("td").attr("class", alignClass).text((d) => d);
    }
  }
  return table;
}

// Appends tables with the table fill level and the addresses per network.
function drawEntryStats(container, stats) {
  addStatsTable(
    container,
    "Table fill level",
    ["table", "entries", "slots", "filled"],
    stats.tables.map((t) => [t.name, t.entries, t.slots, formatPercent(t.entries, t.slots)]),
    { open: true },
  );
  addStatsTable(
    container,
    "Unique addresses by network",
    ["network", "new", "tried", "total"],
    Array.from(stats.networks)
      .map(([network, count]) => [network, count.new, count.tried, count.new + count.tried])
      .sort((a, b) => b[3] - a[3]),
    {
      footer: [["all", stats.addresses.new, stats.addresses.tried, stats.addresses.new + stats.addresses.tried]],
      note: "An address (and port) in several new table slots is counted once, like getaddrmaninfo does.",
      open: true,
    },
  );
}

// Appends a table with the share of the entries with each service flag set.
function drawServiceStats(container, stats) {
  addStatsTable(
    container,
    "Entries with service flag set",
    ["service flag", "all", "ipv4 + ipv6"],
    stats.services.map((s) => [
      SERVICES_NAME[s.flag],
      formatPercent(s.all, stats.entries),
      formatPercent(s.clearnet, stats.clearnetEntries),
    ]),
  );
}

const DAY_SECONDS = 24 * 60 * 60;
// Bitcoin Core's ADDRMAN_HORIZON: addresses not seen for longer than this
// are considered terrible (among other reasons) and can be replaced.
const ADDRMAN_HORIZON_DAYS = 30;

// Calculates the age of the addresses in each table relative to the newest
// address in both tables, like the relative age in the tooltip. Counts each
// address (and port) once, even if it's in several new table slots. The
// histogram has a bin per day up to ADDRMAN_HORIZON_DAYS and a last bin for
// the addresses older than that.
function calcAgeStats(tables, newestTime) {
  let stats = [];
  for (const [tableName, tableInfo] of Object.entries(tables)) {
    let seen = new Set();
    let ages = [];
    let histogram = new Array(ADDRMAN_HORIZON_DAYS + 1).fill(0);
    let older = 0;
    for (const entry of tableInfo.table) {
      if (entry === undefined) {
        continue;
      }
      let key = addressKey(entry);
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      let age = newestTime - entry.time;
      ages.push(age);
      if (age > ADDRMAN_HORIZON_DAYS * DAY_SECONDS) {
        older++;
        histogram[ADDRMAN_HORIZON_DAYS]++;
      } else {
        histogram[Math.min(ADDRMAN_HORIZON_DAYS - 1, Math.floor(age / DAY_SECONDS))]++;
      }
    }
    stats.push({
      name: tableName,
      addresses: ages.length,
      median: ages.length > 0 ? d3.median(ages) : null,
      older: older,
      histogram: histogram,
    });
  }
  return stats;
}

function formatAge(seconds) {
  if (seconds === null) {
    return "-";
  }
  if (seconds < 3600) {
    return Math.round(seconds / 60) + " min";
  }
  if (seconds < DAY_SECONDS) {
    return (seconds / 3600).toFixed(1) + " h";
  }
  return (seconds / DAY_SECONDS).toFixed(1) + " d";
}

// The size of an age histogram in SVG units. The SVG is scaled to the width
// of the statistics.
const HISTOGRAM_WIDTH = 288;
const HISTOGRAM_HEIGHT = 84;
const HISTOGRAM_MARGIN = { top: 6, right: 2, bottom: 18, left: 40 };

// Appends a table with the median age and the share of old addresses per
// table, and an age histogram per table. The colors come from CSS, so that
// they follow the color theme.
function drawAgeStats(container, stats) {
  let table = addStatsTable(
    container,
    "Address age",
    ["table", "median", `older than ${ADDRMAN_HORIZON_DAYS} d`],
    stats.map((t) => [t.name, formatAge(t.median), formatPercent(t.older, t.addresses)]),
    {
      note: "Relative to the newest address. An address in several new table slots is counted once.",
      open: true,
    },
  );
  let group = d3.select(table.node().parentNode);

  for (const t of stats) {
    let figure = group.append("figure").attr("class", "stats-histogram");
    figure.append("figcaption").text(`Age histogram of the ${t.name} table`);
    let svg = figure.append("svg")
      .attr("viewBox", `0 0 ${HISTOGRAM_WIDTH} ${HISTOGRAM_HEIGHT}`)
      .attr("role", "img")
      .attr("aria-label", `Number of addresses in the ${t.name} table per day of age, `
        + `with the addresses older than ${ADDRMAN_HORIZON_DAYS} days in the last bar`);

    let x = d3.scaleBand()
      .domain(d3.range(t.histogram.length))
      .range([HISTOGRAM_MARGIN.left + 2, HISTOGRAM_WIDTH - HISTOGRAM_MARGIN.right])
      .paddingInner(0.15);
    let y = d3.scaleLinear()
      .domain([0, d3.max(t.histogram) / Math.max(1, t.addresses) || 1])
      .range([HISTOGRAM_HEIGHT - HISTOGRAM_MARGIN.bottom, HISTOGRAM_MARGIN.top]);
    let binLabel = (i) => i == ADDRMAN_HORIZON_DAYS
      ? `older than ${ADDRMAN_HORIZON_DAYS} days`
      : `${i} to ${i + 1} days old`;

    svg.append("g").selectAll("rect").data(t.histogram).join("rect")
      .attr("class", (_, i) => i == ADDRMAN_HORIZON_DAYS ? "bar bar-old" : "bar")
      .attr("x", (_, i) => x(i))
      .attr("width", x.bandwidth())
      .attr("y", (d) => y(d / Math.max(1, t.addresses)))
      .attr("height", (d) => y(0) - y(d / Math.max(1, t.addresses)))
      .append("title")
      .text((d, i) => `${binLabel(i)}: ${d} addresses (${formatPercent(d, t.addresses)})`);

    svg.append("g")
      .attr("class", "axis")
      .attr("transform", `translate(0,${y(0)})`)
      .call(d3.axisBottom(x)
        .tickValues([0, 7, 14, 21, ADDRMAN_HORIZON_DAYS])
        .tickFormat((i) => i == ADDRMAN_HORIZON_DAYS ? `>${ADDRMAN_HORIZON_DAYS}d` : `${i}d`)
        .tickSizeOuter(0))
      // keep the label of the last bar within the SVG
      .call((g) => g.select(".tick:last-of-type text").attr("text-anchor", "end").attr("dx", x.bandwidth() / 2));
    svg.append("g")
      .attr("class", "axis")
      .attr("transform", `translate(${HISTOGRAM_MARGIN.left},0)`)
      .call(d3.axisLeft(y).ticks(2, "~%").tickSizeOuter(0));
  }
}

// Sets whether the entries of a peers.dat file are terrible, see
// isTerrible(), at the time of the newest address, which is about when the
// file was written.
function markTerrible(tables, newestTime) {
  for (const tableInfo of Object.values(tables)) {
    for (const entry of tableInfo.table) {
      if (entry !== undefined) {
        entry.terrible = isTerrible(entry, newestTime);
      }
    }
  }
}

// Counts the addresses of a peers.dat file per table by their last success
// and failed attempts, and the terrible ones. An address in several new
// table slots is counted once.
function calcConnectionStats(tables) {
  let rows = [
    ["connected before", (e) => e.last_success > 0],
    ["never connected", (e) => e.last_success == 0],
    ["failed attempts since", (e) => e.attempts > 0],
    ["terrible", (e) => e.terrible],
  ].map(([name, test]) => ({ name: name, test: test, new: 0, tried: 0 }));
  let addresses = {};
  for (const [tableName, tableInfo] of Object.entries(tables)) {
    let seen = new Set();
    for (const entry of tableInfo.table) {
      if (entry === undefined || seen.has(addressKey(entry))) {
        continue;
      }
      seen.add(addressKey(entry));
      for (const row of rows) {
        row[tableName] += row.test(entry);
      }
    }
    addresses[tableName] = seen.size;
  }
  return { rows: rows, addresses: addresses };
}

function drawConnectionStats(container, stats) {
  let cell = (row, tableName) => `${row[tableName]} (${formatPercent(row[tableName], stats.addresses[tableName])})`;
  let terrible = stats.rows.find((row) => row.name == "terrible");
  addStatsTable(
    container,
    "Connections (peers.dat)",
    ["addresses", "new", "tried"],
    stats.rows.map((row) => [row.name, cell(row, "new"), cell(row, "tried")]),
    {
      note: "When the node last connected to the addresses, and the failed attempts since. Terrible "
        + "like Bitcoin Core's IsTerrible() at the time of the newest address, as if the node had just "
        + "loaded the file: e.g. not seen for 30 days, or failed too often. Terrible addresses are "
        + "replaced first and not shared with peers. An address in several new table slots is counted once.",
      figure: `${formatPercent(terrible.new + terrible.tried, stats.addresses.new + stats.addresses.tried)} terrible`,
    },
  );
}

// Bitcoin Core's ADDRMAN_NEW_BUCKETS_PER_ADDRESS: an address can be in up to
// this many new table slots.
const ADDRMAN_NEW_BUCKETS_PER_ADDRESS = 8;

// Counts the slots each address (and port) is in, per table, and sets it as
// the entry's slots, e.g. for the address color. Returns a map from the
// address key to the number of slots per table.
function countAddressSlots(tables) {
  let counts = {};
  for (const [tableName, tableInfo] of Object.entries(tables)) {
    let tableCounts = new Map();
    let entries = tableInfo.table.filter(Boolean);
    for (const entry of entries) {
      let key = addressKey(entry);
      tableCounts.set(key, (tableCounts.get(key) || 0) + 1);
    }
    for (const entry of entries) {
      entry.slots = tableCounts.get(addressKey(entry));
    }
    counts[tableName] = tableCounts;
  }
  return counts;
}

// The number of addresses per number of new table slots they are in.
function calcSlotStats(newSlotCounts) {
  let addresses = new Map();
  for (const slots of newSlotCounts.values()) {
    addresses.set(slots, (addresses.get(slots) || 0) + 1);
  }
  return {
    total: newSlotCounts.size,
    // sorted by the number of slots
    bySlots: Array.from(addresses).sort((a, b) => a[0] - b[0]),
  };
}

function drawSlotStats(container, stats) {
  addStatsTable(
    container,
    "New table slots per address",
    ["slots", "addresses", "share"],
    stats.bySlots.map(([slots, count]) => [slots, count, formatPercent(count, stats.total)]),
    {
      note: `An address (and port) can be in up to ${ADDRMAN_NEW_BUCKETS_PER_ADDRESS} new table slots. `
        + "Color the addresses by their new table slots to see them.",
      figure: `${formatPercent(stats.total - (stats.bySlots.find(([slots]) => slots == 1)?.[1] || 0), stats.total)} in 2+`,
    },
  );
}

// The number of addresses with the most ports that are shown.
const TOP_PORTS_PER_ADDRESS = 10;

// Finds the addresses that are in the addrman with more than one port, in
// either table.
function calcPortStats(tables) {
  let ports = new Map();
  for (const tableInfo of Object.values(tables)) {
    for (const entry of tableInfo.table) {
      if (entry === undefined) {
        continue;
      }
      if (!ports.has(entry.address)) {
        ports.set(entry.address, new Set());
      }
      ports.get(entry.address).add(entry.port);
    }
  }
  let multiple = [];
  for (const [address, addressPorts] of ports) {
    if (addressPorts.size > 1) {
      multiple.push({ address: address, ports: addressPorts.size });
    }
  }
  multiple.sort((a, b) => b.ports - a.ports || d3.ascending(a.address, b.address));
  return { addresses: multiple.length, top: multiple.slice(0, TOP_PORTS_PER_ADDRESS) };
}

function drawPortStats(container, stats) {
  let caption = "Addresses with the most ports";
  if (stats.addresses == 0) {
    addStatsGroup(container, caption, {
      figure: "none",
      note: "No address is in the addrman with more than one port.",
    });
    return;
  }
  addStatsTable(
    container,
    caption,
    ["address", "ports"],
    stats.top.map((a) => [a.address, a.ports]),
    {
      note: stats.addresses > stats.top.length
        ? `${stats.addresses} addresses are in the addrman with more than one port, the top ${stats.top.length} are shown.`
        : `${stats.addresses} addresses are in the addrman with more than one port.`,
      figure: `${stats.addresses} IPs`,
    },
  ).classed("stats-table-addresses", true);
}

// The number of netgroups with the most addresses that are shown.
const TOP_NETGROUPS = 10;

// Counts the addresses per netgroup of the address and per netgroup of its
// source, per table. An address in several new table slots is counted once.
function calcNetgroupStats(tables) {
  let groupName = (address, network) => formatGroup(getGroup(address, network));
  // the source group names by network and source, as many addresses share a
  // source
  let sourceGroupNames = new Map();
  let sourceGroupName = (source, network) => {
    let names = sourceGroupNames.get(network);
    if (names === undefined) {
      names = new Map();
      sourceGroupNames.set(network, names);
    }
    let name = names.get(source);
    if (name === undefined) {
      name = groupName(source, network);
      names.set(source, name);
    }
    return name;
  };
  let groups = new Map();
  let sourceGroups = new Map();
  let count = (counts, name, tableName) => {
    if (!counts.has(name)) {
      counts.set(name, { name: name, new: 0, tried: 0 });
    }
    counts.get(name)[tableName]++;
  };
  for (const [tableName, tableInfo] of Object.entries(tables)) {
    let seen = new Set();
    for (const entry of tableInfo.table) {
      if (entry === undefined) {
        continue;
      }
      let key = addressKey(entry);
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      count(groups, groupName(entry.address, entry.network), tableName);
      count(sourceGroups, sourceGroupName(entry.source, entry.source_network), tableName);
    }
  }
  let top = (counts) => Array.from(counts.values())
    .sort((a, b) => (b.new + b.tried) - (a.new + a.tried) || d3.ascending(a.name, b.name))
    .slice(0, TOP_NETGROUPS);
  return {
    groups: groups.size,
    top: top(groups),
    sourceGroups: sourceGroups.size,
    topSources: top(sourceGroups),
  };
}

function drawNetgroupStats(container, stats) {
  let shown = (total) => total > TOP_NETGROUPS
    ? `${total} netgroups, the top ${TOP_NETGROUPS} are shown.`
    : `${total} netgroup${total == 1 ? "" : "s"}.`;
  let rows = (groups) => groups.map((g) => [g.name, g.new, g.tried, g.new + g.tried]);
  addStatsTable(
    container,
    "Top netgroups",
    ["netgroup", "new", "tried", "total"],
    rows(stats.top),
    {
      note: "Grouped like Bitcoin Core does without asmap: IPv4 by /16, IPv6 by /32 (he.net /36), "
        + "Tor and I2P by the first 4 bits, CJDNS by 12 bits. Nodes using asmap group IPv4 and IPv6 "
        + `by AS instead. ${shown(stats.groups)}`,
      figure: `${stats.groups} groups`,
    },
  ).classed("stats-table-addresses", true);
  addStatsTable(
    container,
    "Top source netgroups",
    ["source netgroup", "new", "tried", "total"],
    rows(stats.topSources),
    {
      note: `The netgroups of the peers the addresses were learned from. ${shown(stats.sourceGroups)}`,
      figure: `${stats.sourceGroups} groups`,
    },
  ).classed("stats-table-addresses", true);
}

// The AS lookup control in the display section. The AS names are only
// downloaded when the button is clicked, and are kept when another addrman is
// loaded.
const asLookupButton = document.getElementById("as-lookup-button");
const asLookupStatus = document.getElementById("as-lookup-status");

function formatMB(bytes) {
  return (bytes / 1e6).toFixed(1) + " MB";
}

// Why the loaded addrman has no AS numbers of the node's asmap (mapped_as):
// the node doesn't use an asmap, or, for a peers.dat file, which doesn't
// have them, the node's asmap isn't loaded.
function withoutNodeAsmap() {
  switch (state.peersDat && state.peersDat.asmap) {
    case "missing":
      return "The node's asmap isn't loaded";
    case "different":
      return "The node used another asmap than the latest one";
    default:
      return "The node doesn't use an asmap";
  }
}

// A note on where the AS numbers of the loaded addrman come from.
function asSourceNote(lookup) {
  switch (state.asSource) {
    case "node":
      return "The AS numbers are the ones of the node's asmap (mapped_as).";
    case "latest-asmap":
      return `${withoutNodeAsmap()}: the AS numbers are looked up in the latest asmap.`;
    default:
      if (state.stats && lookup.asmapError) {
        return `${withoutNodeAsmap()}, and the latest asmap couldn't be loaded: ${lookup.asmapError.message || lookup.asmapError}`;
      }
      return "";
  }
}

function drawASLookupStatus(lookup) {
  asLookupStatus.replaceChildren();
  asLookupStatus.classList.toggle("text-danger", lookup.status == "error");
  asLookupButton.classList.toggle("d-none", lookup.status == "ready" || lookup.status == "unavailable");
  asLookupButton.disabled = lookup.status == "loading";
  switch (lookup.status) {
    case "loading":
      let spinner = document.createElement("span");
      spinner.className = "spinner-border spinner-border-sm";
      spinner.setAttribute("aria-hidden", "true");
      asLookupStatus.append(spinner, ` Loading… ${formatMB(lookup.loaded)}`);
      break;
    case "ready":
      asLookupStatus.textContent = `Loaded. The AS names are shown in the tooltip. ${asSourceNote(lookup)}`;
      break;
    case "unavailable":
      asLookupStatus.textContent = "Not available here: the AS lookup isn't deployed with this copy of addrman-observer.";
      break;
    case "error":
      asLookupButton.textContent = "Try again";
      asLookupStatus.textContent = `Could not load the AS names: ${lookup.error.message || lookup.error}`;
      break;
  }
}

asLookup.listeners.push((lookup) => {
  if (lookup.status == "ready" && reloadPeersDatWithAsmap()) {
    drawASLookupStatus(lookup);
    return;
  }
  if ((lookup.status == "ready" || lookup.status == "unavailable") && state.stats) {
    lookupLatestASes(state);
    // with the AS names, and the looked up AS numbers
    drawASStats(asStatsContainer, calcASStats(state.tables));
    if (colorSelect.node().value == "as") {
      drawColorLegend(state);
      draw(false, state);
    }
    // redraw the highlight of the address under the cursor
    draw_background(false, state);
  }
  drawASLookupStatus(lookup);
});
asLookupButton.onclick = () => loadASLookup();

// The hint to click the AS lookup button, unless the AS lookup isn't
// available here.
function asLookupHint(hint) {
  return asLookup.status == "unavailable" ? "" : hint;
}

// The number of ASes with the most addresses that are shown.
const TOP_ASES = 10;

// The container of the AS statistics, see processGetRawAddrman().
let asStatsContainer = null;

// Counts the addresses per AS (mapped_as) and per AS of their source
// (source_mapped_as), per table. An address in several new table slots is
// counted once. Addresses without AS number are counted separately.
function calcASStats(tables) {
  let ases = new Map();
  let sourceASes = new Map();
  let count = (counts, asn, tableName) => {
    if (!counts.has(asn)) {
      counts.set(asn, { asn: asn, new: 0, tried: 0 });
    }
    counts.get(asn)[tableName]++;
  };
  for (const [tableName, tableInfo] of Object.entries(tables)) {
    let seen = new Set();
    for (const entry of tableInfo.table) {
      if (entry === undefined) {
        continue;
      }
      let key = addressKey(entry);
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      count(ases, "mapped_as" in entry ? entry.mapped_as : null, tableName);
      count(sourceASes, "source_mapped_as" in entry ? entry.source_mapped_as : null, tableName);
    }
  }
  let summary = (counts) => {
    let without = counts.get(null) || { new: 0, tried: 0 };
    counts.delete(null);
    return {
      ases: counts.size,
      top: Array.from(counts.values())
        .sort((a, b) => (b.new + b.tried) - (a.new + a.tried) || a.asn - b.asn)
        .slice(0, TOP_ASES),
      without: without.new + without.tried,
    };
  };
  return { addresses: summary(ases), sources: summary(sourceASes) };
}

// Appends the tables of the ASes with the most addresses and source
// addresses to the container, replacing the ones drawn before.
function drawASStats(container, stats) {
  container.selectAll("*").remove();
  let source = {
    "node": "The AS numbers of the node's asmap (mapped_as).",
    "latest-asmap": `${withoutNodeAsmap()}: the AS numbers are looked up in the latest asmap.`,
  }[state.asSource];
  let names = asLookup.module ? "" : asLookupHint(" Click \"Look up ASes\" to see the names of the ASes.");
  for (const [caption, header, counts, what] of [
    ["Top ASes", "AS", stats.addresses, "addresses"],
    ["Top source ASes", "source AS", stats.sources, "sources"],
  ]) {
    if (!source) {
      addStatsGroup(container, caption, {
        figure: "-",
        note: `${withoutNodeAsmap()}, so there are no AS numbers.`
          + asLookupHint(" Click \"Look up ASes\" to look them up in the latest asmap."),
      });
      continue;
    }
    let shown = counts.ases > TOP_ASES
      ? `${counts.ases} ASes, the top ${TOP_ASES} are shown.`
      : `${counts.ases} AS${counts.ases == 1 ? "" : "es"}.`;
    let without = counts.without > 0
      ? ` ${counts.without} ${what} have no AS: they are unmapped or not IPv4 or IPv6.`
      : "";
    addStatsTable(
      container,
      caption,
      [header, "new", "tried", "total"],
      counts.top.map((a) => [formatAS(a.asn), a.new, a.tried, a.new + a.tried]),
      {
        note: `${source} ${shown}${without}${names}`,
        figure: `${counts.ases} ASes`,
      },
    );
  }
}
