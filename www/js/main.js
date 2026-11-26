const statsTable = d3.select("#stats");

const state = setup_addrman_view(
  NEW_HEIGHT,
  "#canvas",
  "#canvas_highlight",
);

draw(false, state);

function processGetRawAddrman(addrman) {
  reset_addrman_data(state);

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
      state.tables[table_name].table[entry.bucket * 64 + entry.position] = entry;
      state.tree.add(entry);
      stats.maxNTime = Math.max(stats.maxNTime, entry.time)
      stats.minNTime = Math.min(stats.minNTime, entry.time)
    }
  }
  state.stats = stats;
  state.ageColorScale = d3.scaleSequential([stats.minNTime, stats.maxNTime], d3.interpolateRdYlGn);
  statsTable.html(formatStats(state.stats))
  drawEntryStats(statsTable, calcEntryStats(state.tables))
  drawColorLegend(state)
  draw(false, state);
  search(state);
}

// The JSON text of the currently loaded getrawaddrman RPC response. This is
// kept as text as JSON.parse() can't represent all uint64 service flags
// exactly and processGetRawAddrman() adds fields to the entries.
let loadedGetRawAddrmanJSON = null;

function loadGetRawAddrmanJSON(json) {
  processGetRawAddrman(JSON.parse(json));
  loadedGetRawAddrmanJSON = json;
  document.getElementById("download").disabled = false;
}

function setLoading(loading) {
  document.getElementById("loading").classList.toggle("d-none", !loading);
  if (loading) {
    document.getElementById("load-error").classList.add("d-none");
  }
}

function showLoadError(err) {
  console.error("could not load getrawaddrman:", err);
  const loadError = document.getElementById("load-error");
  loadError.textContent = `Could not load addrman data: ${err}`;
  loadError.classList.remove("d-none");
}

searchInput.on("input", () => search(state));

function loadFromURL(url) {
  console.log("loading getrawaddrman from ", url);
  setLoading(true);
  fetch(url)
    .then((res) => {
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} ${res.statusText}`);
      }
      return res.text();
    })
    .then((json) => {
      loadGetRawAddrmanJSON(json);
    })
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
  a.download = "getrawaddrman.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url));
};

document.getElementById("load-url").onclick = function () {
  let url = document.getElementById("url").value;
  loadFromURL(url);
};

document.getElementById('selectFiles').addEventListener('change', function(e) {
  if (e.target.files[0]) {
    var fr = new FileReader();
    fr.onload = function (e) {
      try {
        loadGetRawAddrmanJSON(e.target.result);
      } catch (err) {
        showLoadError(err);
      } finally {
        setLoading(false);
      }
    };
    fr.onerror = function () {
      showLoadError(fr.error);
      setLoading(false);
    };
    var files = document.getElementById("selectFiles").files;

    setLoading(true);
    fr.readAsText(files.item(0));
  }
});

window.onload = (event) => {

  const searchParams = new URLSearchParams(window.location.search);
  if (searchParams.has("url")) {
    loadFromURL(searchParams.get("url"));
  }

};

function formatStats(stats) {
  return `
  <div class="row row-cols-2">
    <div class="col">
      <span class="row">
        <span class="text-muted small col">oldest address</span>
        <span class="col-auto">${new Date(stats.minNTime * 1000).toLocaleString()} (${stats.minNTime})</span>
      </span>
    </div>
    <div class="col">
      <span class="row">
        <span class="text-muted small col">newest address</span>
        <span class="col-auto">${new Date(stats.maxNTime * 1000).toLocaleString()} (${stats.maxNTime})</span>
      </span>
    </div>
  </div>`;
}

// Counts the addrman entries per table, per network, and with each of the
// known service flags set (for all entries and for IPv4 and IPv6 entries).
function calcEntryStats(tables) {
  let stats = {
    tables: [],
    networks: new Map(),
    services: Object.keys(SERVICES_NAME).map((flag) => ({ flag: flag, all: 0, clearnet: 0 })),
    entries: 0,
    clearnetEntries: 0,
  };
  for (const [tableName, tableInfo] of Object.entries(tables)) {
    let entries = tableInfo.table.filter(Boolean);
    stats.tables.push({ name: tableName, entries: entries.length, slots: tableInfo.table.length });
    for (const entry of entries) {
      let clearnet = entry.network == "ipv4" || entry.network == "ipv6";
      stats.entries++;
      stats.clearnetEntries += clearnet;
      stats.networks.set(entry.network, (stats.networks.get(entry.network) || 0) + 1);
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

// Appends tables with the entry stats to the container. Uses d3's text() as
// the network names come from the loaded JSON.
function drawEntryStats(container, stats) {
  let row = container.append("div").attr("class", "row row-cols-1 row-cols-md-3 mt-3");
  let addTable = (caption, header, rows) => {
    let table = row.append("div").attr("class", "col")
      .append("table").attr("class", "table table-sm small caption-top");
    table.append("caption").text(caption);
    table.append("thead").append("tr").selectAll("th").data(header).join("th").text((d) => d);
    table.append("tbody").selectAll("tr").data(rows).join("tr")
      .selectAll("td").data((d) => d).join("td").text((d) => d);
  };

  addTable(
    "table fill level",
    ["table", "entries", "slots", "filled"],
    stats.tables.map((t) => [t.name, t.entries, t.slots, formatPercent(t.entries, t.slots)]),
  );
  addTable(
    "entries by network",
    ["network", "entries", "share"],
    Array.from(stats.networks)
      .sort((a, b) => b[1] - a[1])
      .map(([network, count]) => [network, count, formatPercent(count, stats.entries)]),
  );
  addTable(
    "entries with service flag set",
    ["service flag", "all", "ipv4 + ipv6"],
    stats.services.map((s) => [
      SERVICES_NAME[s.flag],
      formatPercent(s.all, stats.entries),
      formatPercent(s.clearnet, stats.clearnetEntries),
    ]),
  );
}
