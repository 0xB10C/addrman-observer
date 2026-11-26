const NUM_NEW_BUCKETS = 1024;
const NUM_TRIED_BUCKETS = 256;
const NUM_ADDR_PER_BUCKET = 64;
const NUM_ADDR_PER_ADDR_COLUMN = 8;
const ADDR_PIXEL_SIZE = 2;
const ADDR_PIXEL_PADDING = 1;
const ADDR_PIXEL_SIZE_AND_PADDING = ADDR_PIXEL_SIZE + ADDR_PIXEL_PADDING;
const BUCKET_PIXEL_PADDING = 2;
const BUCKET_PIXEL_SIZE =
  NUM_ADDR_PER_ADDR_COLUMN * ADDR_PIXEL_SIZE_AND_PADDING + BUCKET_PIXEL_PADDING;
const NEW_BUCKETS_PER_BUCKET_ROW = 32;
const TRIED_BUCKETS_PER_BUCKET_ROW = 16;
const NEW_HEIGHT = BUCKET_PIXEL_SIZE * NEW_BUCKETS_PER_BUCKET_ROW;
const TRIED_HEIGHT = BUCKET_PIXEL_SIZE * TRIED_BUCKETS_PER_BUCKET_ROW;

// How far we can translate x and y outside of the addrman tables
const D3JS_ZOOM_MAX_X_Y_TRANSLATE = 1000;

const NETWORK_COLOR = {
  ipv4: d3.schemeDark2[0],
  ipv6: d3.schemeDark2[1],
  onion: d3.schemeDark2[2],
  i2p: d3.schemeDark2[3],
  cjdns: d3.schemeDark2[5],
  internal: d3.schemeDark2[4],
  not_publicly_routable: d3.schemeDark2[4],
  unknown: d3.schemeDark2[6],
};

// Colors used when drawing on the canvas, apart from the address colors. Kept
// in one place so that they can be swapped, e.g. for a dark mode.
const CANVAS_COLORS = {
  bucket: "#eee", // bucket background
  label: "black", // table titles and bucket labels
  highlight: "black", // outline of highlighted addresses
  emptySlot: "gray", // outline of empty address slots when zoomed in
  allServiceBitsSet: "red",
  notAllServiceBitsSet: "white",
  searchMatch: "red",
};

// defines colors for frequently used services. This is set in the colorSelect
// EventListener
let SERVICE_COLORS = {};

const SERVICE_NODE_NETWORK = 1 << 0
const SERVICE_NODE_BLOOM = 1 << 2
const SERVICE_NODE_WITNESS = 1 << 3
const SERVICE_NODE_COMPACT_FILTERS = 1 << 6
const SERVICE_NODE_NETWORK_LIMITED = 1 << 10
const SERVICE_NODE_P2P_V2 = 1 << 11
const SERVICE_TEMP_FULL_RBF = 1 << 26

const SERVICES_NAME = {
  1: "NETWORK",
  4: "BLOOM",
  8: "WITNESS",
  64: "COMPACT_FILTERS",
  1024: "NETWORK_LIMITED",
  2048: "P2P_V2",
  67108864: "FULL_RBF",
}

function calc_addr_x_y(bucket, bucket_pos, buckets_per_bucket_column) {
  let bucket_x = (bucket % buckets_per_bucket_column) * BUCKET_PIXEL_SIZE;
  let bucket_pos_x =
    ADDR_PIXEL_SIZE_AND_PADDING * (bucket_pos % NUM_ADDR_PER_ADDR_COLUMN);
  let x = bucket_x + bucket_pos_x;
  let bucket_y =
    Math.floor(bucket / buckets_per_bucket_column) * BUCKET_PIXEL_SIZE;
  let y =
    bucket_y +
    ADDR_PIXEL_SIZE_AND_PADDING *
      Math.floor(bucket_pos / NUM_ADDR_PER_ADDR_COLUMN);
  return [x, y];
}

const highlightSelect = d3.select("#highlight");
const colorSelect = d3.select("#color");
const colorLegend = d3.select("#address-color-legend");
const tooltip = d3.select("#tooltip");
const searchInput = d3.select("#search");
const searchCount = d3.select("#search-count");
const SEARCH_RING_MAX_MATCHES = 50;

function new_addrman_tables() {
  let tables = {
    "new": {
      "table": new Array(NUM_NEW_BUCKETS * NUM_ADDR_PER_BUCKET),
      "positions": new Array(NUM_NEW_BUCKETS * NUM_ADDR_PER_BUCKET),
      "buckets": NUM_NEW_BUCKETS,
      "buckets_per_row": NEW_BUCKETS_PER_BUCKET_ROW,
      "x_offset": 0,
    },
    "tried": {
      "table": new Array(NUM_TRIED_BUCKETS * NUM_ADDR_PER_BUCKET),
      "positions": new Array(NUM_TRIED_BUCKETS * NUM_ADDR_PER_BUCKET),
      "buckets": NUM_TRIED_BUCKETS,
      "buckets_per_row": TRIED_BUCKETS_PER_BUCKET_ROW,
      "x_offset": BUCKET_PIXEL_SIZE * NEW_BUCKETS_PER_BUCKET_ROW + 32,
    },
  };

  for(const [_, tableInfo] of Object.entries(tables)) {
    for (const i of tableInfo.table.keys()) {
      let bucket = Math.floor(i / NUM_ADDR_PER_BUCKET);
      let position = i % NUM_ADDR_PER_BUCKET;
      let [x, y] = calc_addr_x_y(bucket, position, tableInfo.buckets_per_row);
      tableInfo.positions[i] = [x + tableInfo.x_offset, y];
    }
  }
  return tables;
}

// A quadtree to find the entry under the mouse cursor.
function new_addrman_tree(state) {
  return d3
    .quadtree()
    .x((d) => state.tables[d.table].positions[d.bucket * NUM_ADDR_PER_BUCKET + d.position][0])
    .y((d) => state.tables[d.table].positions[d.bucket * NUM_ADDR_PER_BUCKET + d.position][1]);
}

// Sets up the canvases and registers the zoom, mouse and select handlers.
// This must only be called once. Use reset_addrman_data() to clear the
// loaded data before loading a new addrman.
function setup_addrman_view(
  height,
  canvasName,
  canvasHighlightName
) {
  let border_width = 1 // px;
  let width = document.getElementById("canvas_wrapper").clientWidth - border_width * 2;

  // The main canvas for drawing buckets and addresses
  var canvas = d3.select(canvasName);
  canvas
    .attr("height", height)
    .attr("width", width)
    .style("position", "absolute")
    .style("left", "0")
    .style("top", "0")
    .style("border", `solid ${border_width}px gray`);
  var context = canvas.node().getContext("2d");

  // A highlight canvas for drawing mouse-over highlights
  var canvasHighlight = d3.select(canvasHighlightName);
  canvasHighlight
    .attr("width", width)
    .attr("height", height)
    .style("border", `solid ${border_width}px red`);
  var contextHighlight = canvasHighlight.node().getContext("2d");

  let state = {
    tables: new_addrman_tables(),
    tree: null,
    context: context,
    contextHighlight: contextHighlight,
    currentZoom: d3.zoomIdentity,
    height: height,
    width: width,
    ageColorScale: null,
    stats: null,
    searchMatches: [],
  };
  state.tree = new_addrman_tree(state);

  const zoomContext = d3
    .zoom()
    .scaleExtent([0.33, 16])
    .translateExtent([
      [-D3JS_ZOOM_MAX_X_Y_TRANSLATE, -D3JS_ZOOM_MAX_X_Y_TRANSLATE],
      [width+D3JS_ZOOM_MAX_X_Y_TRANSLATE, height+D3JS_ZOOM_MAX_X_Y_TRANSLATE],
    ])
    .on("zoom", ({ transform }) => {
      state.currentZoom = transform;
      draw(true, state);
    })
    .on("end", ({ transform }) => {
      draw(false, state);
    });

  // zooming on the highlight canvas as it sits above the main canvas
  d3.select(state.context.canvas).call(zoomContext);

  // mouse over on the highlight canvas as it sits above the main canvas
  d3.select(state.context.canvas).on("mousemove", (e) => {
    let x =
      (e.clientX -
        e.target.getBoundingClientRect().left -
        state.currentZoom.x) /
      state.currentZoom.k;
    let y =
      (e.clientY - e.target.getBoundingClientRect().top - state.currentZoom.y) /
      state.currentZoom.k;

    let addrinfo = state.tree.find(x - ADDR_PIXEL_SIZE / 2, y - ADDR_PIXEL_SIZE / 2, 2);
    if (addrinfo) {
      tooltip
        .transition()
        .duration(10)
        .style("top", e.pageY + 5 + "px")
        .style("left", e.pageX + 5 + "px")
        .style("opacity", 1)
      tooltip.html(formatTooltip(addrinfo, state.stats));
      draw_background(false, state, addrinfo);
    } else {
      tooltip.transition()
        .duration(10)
        .style("opacity", 0);
      draw_background(false, state);
    }
  });

  // hide the tooltip and remove the highlight when the mouse leaves the canvas
  d3.select(state.context.canvas).on("mouseleave", () => {
    tooltip.transition()
      .duration(10)
      .style("opacity", 0);
    draw_background(false, state);
  });

  colorSelect.on("change", (_) => {
    drawColorLegend(state)
    draw(false, state)
  });

  return state;
}

// Removes all loaded entries, so a new addrman can be loaded.
function reset_addrman_data(state) {
  for (const tableInfo of Object.values(state.tables)) {
    tableInfo.table = new Array(tableInfo.buckets * NUM_ADDR_PER_BUCKET);
  }
  state.tree = new_addrman_tree(state);
  state.ageColorScale = null;
  state.stats = null;
  state.searchMatches = [];
}

function draw_background(is_zoom, state, highlight) {
  let transform = state.currentZoom;
  state.contextHighlight.save();
  state.contextHighlight.clearRect(0,0, state.width, state.height);
  state.contextHighlight.translate(transform.x, transform.y);
  state.contextHighlight.scale(transform.k, transform.k);
  state.contextHighlight.beginPath();

  for(const [tableName, tableInfo] of Object.entries(state.tables)) {

    let [x, y] = tableInfo.positions[0];
    state.contextHighlight.fillStyle = CANVAS_COLORS.label;
    state.contextHighlight.font = "14px sans-serif";
    state.contextHighlight.fillText(`${tableName} table - ${tableInfo.buckets} buckets with ${NUM_ADDR_PER_BUCKET} address slots each`, x, y - 10);

    for (let bucket = 0; bucket < tableInfo.buckets; bucket++) {
      let [x, y] = tableInfo.positions[bucket * NUM_ADDR_PER_BUCKET];
      state.contextHighlight.fillStyle = CANVAS_COLORS.bucket;
      state.contextHighlight.fillRect(x - 0.5, y - 0.5, BUCKET_PIXEL_SIZE - BUCKET_PIXEL_PADDING, BUCKET_PIXEL_SIZE - BUCKET_PIXEL_PADDING);
      if (is_zoom && transform.k > 3) {
        state.contextHighlight.fillStyle = CANVAS_COLORS.label;
        state.contextHighlight.font = "2px sans-serif";
        state.contextHighlight.fillText("bucket " + bucket, x, y + 1.5);
      }
    }
  }

  for (const addrInfo of state.searchMatches) {
    let [x, y] = state.tables[addrInfo.table].positions[addrInfo.bucket * NUM_ADDR_PER_BUCKET + addrInfo.position];
    state.contextHighlight.strokeStyle = CANVAS_COLORS.searchMatch;
    state.contextHighlight.lineWidth = 1;
    state.contextHighlight.strokeRect(x, y, ADDR_PIXEL_SIZE, ADDR_PIXEL_SIZE);
    // with few matches, draw a large zoom-independent ring so they're easy to spot
    if (state.searchMatches.length <= SEARCH_RING_MAX_MATCHES) {
      state.contextHighlight.lineWidth = 2 / transform.k;
      state.contextHighlight.beginPath();
      state.contextHighlight.arc(x + ADDR_PIXEL_SIZE / 2, y + ADDR_PIXEL_SIZE / 2, 12 / transform.k, 0, 2 * Math.PI);
      state.contextHighlight.stroke();
      state.contextHighlight.beginPath(); // don't leave the arc for the fill() below
    }
  }
  // drawn after the search matches, so that the mouse-over highlight stays
  // visible on a matched address
  if (highlight) {
    draw_highlight(highlight, state);
  }
  state.contextHighlight.fill();
  state.contextHighlight.restore();
}

function draw_highlight(addrInfo, state) {
  for(const [_, tableInfo] of Object.entries(state.tables)) {
    let addrToHighlight = [];
    switch (highlightSelect.node().value) {
      case "selected":
        addrToHighlight = tableInfo.table
          .filter(Boolean)
          .filter((a) => a == addrInfo);
        break;
      case "same-source":
        addrToHighlight = tableInfo.table
          .filter(Boolean)
          .filter((a) => a.source == addrInfo.source);
        break;
      case "same-as":
        if ('mapped_as' in addrInfo) {
          addrToHighlight = tableInfo.table
            .filter(Boolean)
            .filter((a) => ('mapped_as' in a) && a.mapped_as == addrInfo.mapped_as);
        }
        break;
      case "same-source-as":
        if ('source_mapped_as' in addrInfo) {
          addrToHighlight = tableInfo.table
            .filter(Boolean)
            .filter((a) => ('source_mapped_as' in a) && a.source_mapped_as == addrInfo.source_mapped_as);
        }
        break;
      case "same-port":
        addrToHighlight = tableInfo.table
          .filter(Boolean)
          .filter((a) => a.port == addrInfo.port);
        break;
      case "same-address":
        addrToHighlight = tableInfo.table
          .filter(Boolean)
          .filter((a) => a.address == addrInfo.address);
        break;
      case "same-services":
        addrToHighlight = tableInfo.table
          .filter(Boolean)
          .filter((a) => a.services == addrInfo.services);
        break;
      default:
    }

    for (const addrInfo of addrToHighlight) {
      let [x, y] =
        tableInfo.positions[
          addrInfo.bucket * NUM_ADDR_PER_BUCKET + addrInfo.position
        ];
      state.contextHighlight.strokeStyle = CANVAS_COLORS.highlight;
      state.contextHighlight.lineWidth = 1;
      state.contextHighlight.strokeRect(x, y, ADDR_PIXEL_SIZE, ADDR_PIXEL_SIZE);
    }
  }
}

function draw(is_zoom, state) {
  tooltip.style("opacity", 0);
  let transform = state.currentZoom;
  state.context.save();
  state.context.clearRect(0, 0, state.width, state.height);
  state.context.translate(transform.x, transform.y);
  state.context.scale(transform.k, transform.k);
  state.context.beginPath();

  draw_background(is_zoom, state);

  if (!is_zoom) {
    for(const [_, tableInfo] of Object.entries(state.tables)) {
      let position = 0;
      for (const addrInfo of tableInfo.table) {
        let [x, y] = tableInfo.positions[position];
        if (addrInfo === undefined) {
          if (transform.k > 3) {
            state.context.strokeStyle = CANVAS_COLORS.emptySlot;
            state.context.lineWidth = 0.1;
            state.context.strokeRect(x, y, ADDR_PIXEL_SIZE, ADDR_PIXEL_SIZE);
          }
        } else {
          state.context.fillStyle = address_color(addrInfo, state);
          state.context.fillRect(x, y, ADDR_PIXEL_SIZE, ADDR_PIXEL_SIZE); // x, y, width and height
        }
        position++;
      }
    }
  }
  state.context.fill();
  state.context.restore();
}

// Escapes a value for use in HTML. The addrman data can be loaded from an
// arbitrary URL, so values from it must never be interpreted as HTML.
function escapeHTML(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function search(state) {
  let query = searchInput.node().value.trim().toLowerCase();
  state.searchMatches = [];
  if (query) {
    for (const tableInfo of Object.values(state.tables)) {
      state.searchMatches.push(...tableInfo.table
        .filter(Boolean)
        .filter((a) => a.address.toLowerCase().includes(query)));
    }
  }
  searchCount.text(query ? `${state.searchMatches.length} matches` : "");
  draw_background(false, state);
}

function formatTooltip(addrinfo, stats) {
  return `
    <table>
      <tr><td class="text-muted small px-2">address</td><td>${escapeHTML(addrinfo.address)}</td></tr>
      <tr><td class="text-muted small px-2">port</td><td>${escapeHTML(addrinfo.port)}</td></tr>
      <tr><td class="text-muted small px-2">services</td><td>${escapeHTML(addrinfo.services)} (${services_names(addrinfo.services)})</td></tr>
      <tr><td class="text-muted small px-2">time</td><td>${new Date(addrinfo.time*1000).toLocaleString()}</td></tr>
      <tr><td class="text-muted small px-2">relative age*</td><td>${Math.floor((stats.maxNTime - addrinfo.time)).toDDHHMMSS()}</td></tr>
      <tr><td class="text-muted small px-2">network</td><td>${escapeHTML(addrinfo.network)}</td></tr>
      <tr><td class="text-muted small px-2">bucket</td><td>${addrinfo.bucket}</td></tr>
      <tr><td class="text-muted small px-2">position</td><td>${addrinfo.position}</td></tr>
      <tr><td class="text-muted small px-2">source</td><td>${escapeHTML(addrinfo.source)}</td></tr>
      <tr><td class="text-muted small px-2">source network</td><td>${escapeHTML(addrinfo.source_network)}</td></tr>
      <tr><td class="text-muted small px-2">mapped AS</td><td>${ ("mapped_as" in addrinfo) ? escapeHTML(addrinfo.mapped_as) : "-" }</td></tr>
      <tr><td class="text-muted small px-2">mapped source AS</td><td>${ ("source_mapped_as" in addrinfo) ? escapeHTML(addrinfo.source_mapped_as) : "-"}</td></tr>
    </table>
    <hr class="m-1">
    <span class="text-muted small">*age is relative to the newest address</span>`;
}

function services_names(services) {
  let service_names = []
  for (const service of Object.keys(SERVICES_NAME)) {
    if (services & service) {
      service_names.push(SERVICES_NAME[service])
    }
  }
  return service_names.join(", ")
}

function address_color(addrInfo, state) {
  switch (colorSelect.node().value) {
    case "network":
      return NETWORK_COLOR[addrInfo.network];
    case "source_network":
      return NETWORK_COLOR[addrInfo.source_network];
    case "services":
      return SERVICE_COLORS.hasOwnProperty(addrInfo.services)? SERVICE_COLORS[addrInfo.services]: d3.schemeTableau10[9];
    case "all-service-bits":
      return addrInfo.services >= 0xFFFF0000 ? CANVAS_COLORS.allServiceBitsSet : CANVAS_COLORS.notAllServiceBitsSet;
    case "age":
      return state.ageColorScale(addrInfo.time);
    default:
      return "#b10c00";
  }
}

function drawColorLegend(state) {
  colorLegend.node().innerHTML = '';
  switch (colorSelect.node().value) {
    case "network":
      let possible_networks = Array.from(new Set(state.tables.new.table.filter(Boolean).map(a => a.network).concat(state.tables.tried.table.filter(Boolean).map(a => a.network))))
      colorLegend.html(possible_networks.map((k) => `<span style="color:${NETWORK_COLOR[k]}">■</span> ${escapeHTML(k)}&nbsp;&nbsp;`).join("  "));
      break;
    case "source_network":
      let possible_source_networks = Array.from(new Set(state.tables.new.table.filter(Boolean).map(a => a.source_network).concat(state.tables.tried.table.filter(Boolean).map(a => a.source_network))))
      colorLegend.html(possible_source_networks.map((k) => `<span style="color:${NETWORK_COLOR[k]}">■</span> ${escapeHTML(k)}&nbsp;&nbsp;`).join("  "));
      break;
    case "services":
      // Object with service flag counts across both tables (e.g. {1033: 630, 1036: 5, 1037: 156, ..})
      let allEntries = state.tables.new.table.filter(Boolean).concat(state.tables.tried.table.filter(Boolean));
      let flagCounts = allEntries.reduce(function (acc, curr) {
        return acc[curr.services] ? ++acc[curr.services] : acc[curr.services] = 1, acc
      }, {})
      let sortedFlags = Object.keys(flagCounts).map(k => ([k, flagCounts[k]])).sort((a, b) => (b[1] - a[1]));
      // take up to 9 of most used service flags. We are limited to 9 here as
      // the color map doesn't have more colors
      let flagsToShow = sortedFlags.slice(0, Math.min(9, sortedFlags.length))
      // don't keep the colors of a previously loaded addrman
      SERVICE_COLORS = {};
      flagsToShow.map((e, i) =>
        SERVICE_COLORS[e[0]] = d3.schemeTableau10[i]
      )

      colorLegend.html(
        Object.keys(SERVICE_COLORS).map((services) =>
            `<span style="color:${SERVICE_COLORS[services]}">■</span> ${escapeHTML(services)}&nbsp;&nbsp;`
        ).concat(`<span style="color: ${d3.schemeTableau10[9]}">■</span> other&nbsp;&nbsp;`).join("  ")
      );
      break;
    case "age":
      if (state.ageColorScale) {
        let oldest = document.createElement('span');
        let newest = document.createElement('span');
        oldest.textContent = "oldest ";
        newest.textContent = " newest";
        colorLegend.node().appendChild(oldest)
        colorLegend.node().appendChild(ramp(state.ageColorScale.interpolator()))
        colorLegend.node().appendChild(newest)
      }
      break;
    case "all-service-bits":
      break;
    default:
      alert("not implemented")
      colorLegend.text("not implemented")
  }
}

Number.prototype.toDDHHMMSS = function () {
  let duration = this;
  let days    = Math.floor(duration / 86400)
  duration -= days * 86400;
  let hours   = Math.floor(duration / 3600);
  duration -= hours * 3600;
  let minutes = Math.floor(duration / 60);
  duration -= minutes * 60;
  let seconds = duration % 60;

  return days+"d " + hours+'h '+minutes+'min '+seconds + "s";
}

function ramp(color, n = 256) {
  const canvas = document.createElement('canvas')
  const context = canvas.getContext("2d");
  canvas.width = n;
  canvas.height = 16;
  canvas.style.imageRendering = "pixelated";
  for (let i = 0; i < n; ++i) {
    context.fillStyle = color(i / (n - 1));
    context.fillRect(i, 0, 1, canvas.height);
  }
  return canvas;
}
