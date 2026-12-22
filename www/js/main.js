const statsTable = d3.select("#stats");

let state = init_addrman_tables(
  NEW_HEIGHT,
  "#canvas",
  "#canvas_highlight",
);

draw(false, state);

function processGetRawAddrman(addrman) {
  state = init_addrman_tables(
    NEW_HEIGHT,
    "#canvas",
    "#canvas_highlight",
  );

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
  drawColorLegend(state)
  draw(false, state);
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

function loadFromURL(url) {
  console.log("loading getrawaddrman from ", url);
  fetch(url)
    .then((res) => res.text())
    .then((json) => {
      loadGetRawAddrmanJSON(json);
    })
    .catch((err) => {
      throw err;
    });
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
      loadGetRawAddrmanJSON(e.target.result);
    };
    var files = document.getElementById("selectFiles").files;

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