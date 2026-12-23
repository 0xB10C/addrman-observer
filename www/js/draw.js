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
// Space between the new and the tried table (in table units).
const TABLE_GAP = 32;
// Space around the tables (in CSS pixels).
const CANVAS_PADDING = 4;
// Space reserved above each table for its title (in CSS pixels).
const TITLE_SPACE = 22;
// If the tables would be drawn smaller than this when side by side, the tried
// table is drawn below the new table instead.
const MIN_SIDE_BY_SIDE_SCALE = 0.5;
// The maximum zoom, as CSS pixels per table unit.
const MAX_PIXELS_PER_UNIT = 16;
// When zoomed in to more than this many CSS pixels per table unit, empty
// address slots are outlined and the buckets are labeled.
const DETAIL_PIXELS_PER_UNIT = 3;

// The address colors by network, in the order of the given color scheme.
function network_colors(scheme) {
  return {
    ipv4: scheme[0],
    ipv6: scheme[1],
    onion: scheme[2],
    i2p: scheme[3],
    cjdns: scheme[5],
    internal: scheme[4],
    not_publicly_routable: scheme[4],
    unknown: scheme[6],
  };
}

// Colors used when drawing on the canvas, per Bootstrap color theme.
const CANVAS_THEMES = {
  light: {
    network: network_colors(d3.schemeDark2),
    bucket: "#eee", // bucket background
    label: "#212529", // table titles and bucket labels
    labelMuted: "#6c757d", // table title details
    highlight: "black", // outline of highlighted addresses
    emptySlot: "gray", // outline of empty address slots when zoomed in
    allServiceBitsSet: "red",
    notAllServiceBitsSet: "white",
    searchMatch: "red",
    // addresses in one new table slot, or in the tried table
    oneSlot: "#ced4da",
    // addresses in the largest ASes, and in the other ASes or without AS
    largeASes: d3.schemeTableau10.slice(0, 9),
    otherAS: "#ced4da",
    // addresses of a peers.dat file the node connected to before, never
    // connected to, and the terrible ones, and addresses without this data
    connection: { connected: "#0072b2", never: "#56b4e9", terrible: "#d55e00", unknown: "#ced4da" },
    // addresses in several new table slots, from 2 to 8 slots
    multipleSlots: d3.quantize(d3.piecewise(d3.interpolateRgb, ["#fd7e14", "#d63384", "#6610f2"]), 7),
  },
  dark: {
    // the lighter counterparts of the Dark2 colors, with the same hues
    network: network_colors(d3.schemeSet2),
    bucket: "#343a40",
    label: "#dee2e6",
    labelMuted: "#adb5bd",
    highlight: "white",
    emptySlot: "#868e96",
    allServiceBitsSet: "#ff4d4d",
    notAllServiceBitsSet: "#dee2e6",
    searchMatch: "#ff4d4d",
    oneSlot: "#495057",
    largeASes: d3.schemeTableau10.slice(0, 9),
    otherAS: "#495057",
    connection: { connected: "#4dabf7", never: "#a5d8ff", terrible: "#ff8c42", unknown: "#495057" },
    multipleSlots: d3.quantize(d3.piecewise(d3.interpolateRgb, ["#ffc107", "#ff4d9d", "#b197fc"]), 7),
  },
};

// The canvas colors for the current color theme, as set by the data-bs-theme
// attribute of the <html> element.
function canvas_colors() {
  let theme = document.documentElement.getAttribute("data-bs-theme");
  return CANVAS_THEMES[theme] || CANVAS_THEMES.light;
}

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
  return {
    "new": {
      "table": new Array(NUM_NEW_BUCKETS * NUM_ADDR_PER_BUCKET),
      "positions": new Array(NUM_NEW_BUCKETS * NUM_ADDR_PER_BUCKET),
      "buckets": NUM_NEW_BUCKETS,
      "buckets_per_row": NEW_BUCKETS_PER_BUCKET_ROW,
      "offset": [0, 0],
    },
    "tried": {
      "table": new Array(NUM_TRIED_BUCKETS * NUM_ADDR_PER_BUCKET),
      "positions": new Array(NUM_TRIED_BUCKETS * NUM_ADDR_PER_BUCKET),
      "buckets": NUM_TRIED_BUCKETS,
      "buckets_per_row": TRIED_BUCKETS_PER_BUCKET_ROW,
      "offset": [0, 0],
    },
  };
}

// The width and height of a table in table units.
function table_size(tableInfo) {
  let rows = tableInfo.buckets / tableInfo.buckets_per_row;
  return [
    tableInfo.buckets_per_row * BUCKET_PIXEL_SIZE - BUCKET_PIXEL_PADDING,
    rows * BUCKET_PIXEL_SIZE - BUCKET_PIXEL_PADDING,
  ];
}

// Places the table at the offset and calculates the address slot positions.
function place_table(tableInfo, offset) {
  tableInfo.offset = offset;
  for (const i of tableInfo.positions.keys()) {
    let bucket = Math.floor(i / NUM_ADDR_PER_BUCKET);
    let position = i % NUM_ADDR_PER_BUCKET;
    let [x, y] = calc_addr_x_y(bucket, position, tableInfo.buckets_per_row);
    tableInfo.positions[i] = [x + offset[0], y + offset[1]];
  }
}

// A quadtree to find the entry under the mouse cursor.
function new_addrman_tree(state) {
  return d3
    .quadtree()
    .x((d) => state.tables[d.table].positions[d.bucket * NUM_ADDR_PER_BUCKET + d.position][0])
    .y((d) => state.tables[d.table].positions[d.bucket * NUM_ADDR_PER_BUCKET + d.position][1]);
}

function all_entries(state) {
  return Object.values(state.tables).flatMap((t) => t.table.filter(Boolean));
}

// Sets up the canvases and registers the zoom, mouse, resize and select
// handlers. This must only be called once. Use reset_addrman_data() to clear
// the loaded data before loading a new addrman.
function setup_addrman_view(
  wrapperName,
  canvasName,
  canvasHighlightName
) {
  // The main canvas for drawing the addresses. It sits above the highlight
  // canvas and receives the mouse events.
  let canvas = document.querySelector(canvasName);
  canvas.style.position = "absolute";
  canvas.style.left = "0";
  canvas.style.top = "0";

  // A canvas below the main canvas for drawing the buckets and mouse-over
  // highlights.
  let canvasHighlight = document.querySelector(canvasHighlightName);
  canvasHighlight.style.display = "block";

  let state = {
    wrapper: document.querySelector(wrapperName),
    tables: new_addrman_tables(),
    tree: null,
    context: canvas.getContext("2d"),
    contextHighlight: canvasHighlight.getContext("2d"),
    zoom: null,
    currentZoom: d3.zoomIdentity,
    // the size of the canvases in CSS pixels
    width: 0,
    height: 0,
    // CSS pixels per table unit when not zoomed
    scale: 1,
    dpr: 1,
    ageColorScale: null,
    stats: null,
    searchMatches: [],
    // AS number -> color of the largest ASes, see drawColorLegend()
    asColors: new Map(),
    // where the AS numbers (mapped_as) come from: "node", "latest-asmap" or
    // null if there are none
    asSource: null,
    // the details of the loaded peers.dat file, or null, see js/peersdat.js
    peersDat: null,
  };
  state.tree = new_addrman_tree(state);

  state.zoom = d3
    .zoom()
    .on("zoom", ({ transform }) => {
      state.currentZoom = transform;
      draw(true, state);
    })
    .on("end", () => {
      draw(false, state);
    });
  d3.select(canvas).call(state.zoom);

  d3.select(canvas).on("mousemove", (e) => {
    let rect = canvas.getBoundingClientRect();
    let [x, y] = view_to_table(state, e.clientX - rect.left, e.clientY - rect.top);

    // When the tables are drawn small, a CSS pixel covers more than one
    // address slot. Search at least a pixel around the cursor.
    let radius = Math.max(ADDR_PIXEL_SIZE, 1.5 / pixels_per_unit(state));
    let addrinfo = state.tree.find(x - ADDR_PIXEL_SIZE / 2, y - ADDR_PIXEL_SIZE / 2, radius);
    if (addrinfo) {
      show_tooltip(e, formatTooltip(addrinfo, state));
      draw_background(false, state, addrinfo);
    } else {
      hide_tooltip();
      draw_background(false, state);
    }
  });

  // hide the tooltip and remove the highlight when the mouse leaves the canvas
  d3.select(canvas).on("mouseleave", () => {
    hide_tooltip();
    draw_background(false, state);
  });

  colorSelect.on("change", (_) => {
    drawColorLegend(state)
    draw(false, state)
  });

  // Redraw with the colors of the new theme when the color theme changes.
  // This keeps the current zoom.
  new MutationObserver(() => {
    drawColorLegend(state);
    draw(false, state);
  }).observe(document.documentElement, { attributeFilter: ["data-bs-theme"] });

  fit_addrman_view(state);

  // Fit the tables again when the width available to them changes.
  let resizeTimeout = null;
  new ResizeObserver(() => {
    clearTimeout(resizeTimeout);
    resizeTimeout = setTimeout(() => {
      if (state.wrapper.clientWidth != state.width || (window.devicePixelRatio || 1) != state.dpr) {
        fit_addrman_view(state);
      }
    }, 100);
  }).observe(state.wrapper);

  return state;
}

// Lays the tables out to fit the width of the wrapper, sizes the canvases
// accordingly and resets the zoom. The tables are drawn side by side, or, if
// they'd be too small, the tried table below the new table.
function fit_addrman_view(state) {
  let width = state.wrapper.clientWidth;
  if (width <= 0) {
    return;
  }
  let available = width - 2 * CANVAS_PADDING;
  let [newWidth, newHeight] = table_size(state.tables.new);
  let [triedWidth, triedHeight] = table_size(state.tables.tried);

  let scale = available / (newWidth + TABLE_GAP + triedWidth);
  let tablesHeight;
  place_table(state.tables.new, [0, 0]);
  if (scale >= MIN_SIDE_BY_SIDE_SCALE) {
    place_table(state.tables.tried, [newWidth + TABLE_GAP, 0]);
    tablesHeight = Math.max(newHeight, triedHeight);
  } else {
    scale = available / Math.max(newWidth, triedWidth);
    let triedY = newHeight + TABLE_GAP + TITLE_SPACE / scale;
    place_table(state.tables.tried, [0, triedY]);
    tablesHeight = triedY + triedHeight;
  }

  state.scale = scale;
  state.width = width;
  state.height = Math.ceil(2 * CANVAS_PADDING + TITLE_SPACE + tablesHeight * scale);
  state.dpr = window.devicePixelRatio || 1;
  for (const context of [state.context, state.contextHighlight]) {
    context.canvas.width = Math.round(state.width * state.dpr);
    context.canvas.height = Math.round(state.height * state.dpr);
    context.canvas.style.width = state.width + "px";
    context.canvas.style.height = state.height + "px";
  }
  state.wrapper.style.height = state.height + "px";

  // the positions changed, so the entries need to be added to a new quadtree
  state.tree = new_addrman_tree(state).addAll(all_entries(state));

  let extent = [[0, 0], [state.width, state.height]];
  state.zoom
    .extent(extent)
    .translateExtent(extent)
    .scaleExtent([1, Math.max(1, MAX_PIXELS_PER_UNIT / scale)]);
  state.currentZoom = d3.zoomIdentity;
  // this also redraws the tables
  d3.select(state.context.canvas).call(state.zoom.transform, d3.zoomIdentity);
}

// Resets the zoom so that both tables are fully visible.
function reset_zoom(state) {
  d3.select(state.context.canvas).call(state.zoom.transform, d3.zoomIdentity);
}

// Converts a position on the canvas (in CSS pixels) to table units.
function view_to_table(state, x, y) {
  let [zx, zy] = state.currentZoom.invert([x, y]);
  return [
    (zx - CANVAS_PADDING) / state.scale,
    (zy - CANVAS_PADDING - TITLE_SPACE) / state.scale,
  ];
}

// Clears the canvas and sets the transformation from table units to device
// pixels.
function begin_table_drawing(state, context) {
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.clearRect(0, 0, context.canvas.width, context.canvas.height);
  let t = state.currentZoom;
  context.scale(state.dpr, state.dpr);
  context.translate(t.x, t.y);
  context.scale(t.k, t.k);
  context.translate(CANVAS_PADDING, CANVAS_PADDING + TITLE_SPACE);
  context.scale(state.scale, state.scale);
}

// CSS pixels per table unit at the current zoom.
function pixels_per_unit(state) {
  return state.scale * state.currentZoom.k;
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
  state.asSource = null;
  state.asColors = new Map();
  state.peersDat = null;
}

function draw_background(is_zoom, state, highlight) {
  let context = state.contextHighlight;
  let colors = canvas_colors();
  context.save();
  begin_table_drawing(state, context);
  context.beginPath();

  for(const [tableName, tableInfo] of Object.entries(state.tables)) {
    for (let bucket = 0; bucket < tableInfo.buckets; bucket++) {
      let [x, y] = tableInfo.positions[bucket * NUM_ADDR_PER_BUCKET];
      context.fillStyle = colors.bucket;
      context.fillRect(x - 0.5, y - 0.5, BUCKET_PIXEL_SIZE - BUCKET_PIXEL_PADDING, BUCKET_PIXEL_SIZE - BUCKET_PIXEL_PADDING);
      if (is_zoom && pixels_per_unit(state) > DETAIL_PIXELS_PER_UNIT) {
        context.fillStyle = colors.label;
        context.font = "2px sans-serif";
        context.fillText("bucket " + bucket, x, y + 1.5);
      }
    }
  }

  for (const addrInfo of state.searchMatches) {
    let [x, y] = state.tables[addrInfo.table].positions[addrInfo.bucket * NUM_ADDR_PER_BUCKET + addrInfo.position];
    state.contextHighlight.strokeStyle = colors.searchMatch;
    state.contextHighlight.lineWidth = 1;
    state.contextHighlight.strokeRect(x, y, ADDR_PIXEL_SIZE, ADDR_PIXEL_SIZE);
    // with few matches, draw a large zoom-independent ring so they're easy to spot
    if (state.searchMatches.length <= SEARCH_RING_MAX_MATCHES) {
      state.contextHighlight.lineWidth = 2 / pixels_per_unit(state);
      state.contextHighlight.beginPath();
      state.contextHighlight.arc(x + ADDR_PIXEL_SIZE / 2, y + ADDR_PIXEL_SIZE / 2, 12 / pixels_per_unit(state), 0, 2 * Math.PI);
      state.contextHighlight.stroke();
      state.contextHighlight.beginPath(); // don't leave the arc for the fill() below
    }
  }
  // drawn after the search matches, so that the mouse-over highlight stays
  // visible on a matched address
  if (highlight) {
    draw_highlight(highlight, state, colors);
  }
  context.fill();
  context.restore();

  draw_titles(state, context);
}

// Draws the table titles in the space reserved above the tables. The titles
// move with the tables, but aren't scaled when zooming.
function draw_titles(state, context) {
  let colors = canvas_colors();
  context.save();
  context.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
  context.textBaseline = "alphabetic";
  let title_position = (tableInfo) => state.currentZoom.apply([
    CANVAS_PADDING + tableInfo.offset[0] * state.scale,
    CANVAS_PADDING + TITLE_SPACE + tableInfo.offset[1] * state.scale,
  ]);
  for (const [tableName, tableInfo] of Object.entries(state.tables)) {
    let [x, y] = title_position(tableInfo);
    // A title can use the space up to the next table to the right, or up to
    // the right edge of the canvas.
    let right = Math.max(
      x + table_size(tableInfo)[0] * pixels_per_unit(state),
      state.width - CANVAS_PADDING,
    );
    for (const other of Object.values(state.tables)) {
      if (other.offset[1] == tableInfo.offset[1] && other.offset[0] > tableInfo.offset[0]) {
        right = Math.min(right, title_position(other)[0] - 16);
      }
    }
    let available = right - x;
    let name = `${tableName} table`;
    context.font = "600 13px system-ui, sans-serif";
    let nameWidth = context.measureText(name).width;
    context.fillStyle = colors.label;
    context.fillText(name, x, y - 8);

    // add as much detail as fits above the table
    context.font = "13px system-ui, sans-serif";
    for (const detail of [
      ` · ${tableInfo.buckets} buckets with ${NUM_ADDR_PER_BUCKET} address slots each`,
      ` · ${tableInfo.buckets} buckets × ${NUM_ADDR_PER_BUCKET} slots`,
    ]) {
      if (nameWidth + context.measureText(detail).width <= available) {
        context.fillStyle = colors.labelMuted;
        context.fillText(detail, x + nameWidth, y - 8);
        break;
      }
    }
  }
  context.restore();
}

function draw_highlight(addrInfo, state, colors) {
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
      state.contextHighlight.strokeStyle = colors.highlight;
      state.contextHighlight.lineWidth = 1;
      state.contextHighlight.strokeRect(x, y, ADDR_PIXEL_SIZE, ADDR_PIXEL_SIZE);
    }
  }
}

function draw(is_zoom, state) {
  hide_tooltip();
  let context = state.context;
  context.save();
  begin_table_drawing(state, context);
  context.beginPath();

  draw_background(is_zoom, state);

  if (!is_zoom) {
    let colors = canvas_colors();
    let detail = pixels_per_unit(state) > DETAIL_PIXELS_PER_UNIT;
    for(const [_, tableInfo] of Object.entries(state.tables)) {
      let position = 0;
      for (const addrInfo of tableInfo.table) {
        let [x, y] = tableInfo.positions[position];
        if (addrInfo === undefined) {
          if (detail) {
            context.strokeStyle = colors.emptySlot;
            context.lineWidth = 0.1;
            context.strokeRect(x, y, ADDR_PIXEL_SIZE, ADDR_PIXEL_SIZE);
          }
        } else {
          context.fillStyle = address_color(addrInfo, state, colors);
          context.fillRect(x, y, ADDR_PIXEL_SIZE, ADDR_PIXEL_SIZE); // x, y, width and height
        }
        position++;
      }
    }
  }
  context.fill();
  context.restore();
}

// Space between the mouse cursor and the tooltip, and between the tooltip and
// the edge of the viewport (in CSS pixels).
const TOOLTIP_OFFSET = 12;
const TOOLTIP_MARGIN = 8;

// Shows the tooltip next to the mouse cursor. If it would run off the right
// or bottom edge of the viewport, it's shown left of or above the cursor.
function show_tooltip(e, html) {
  let node = tooltip.node();
  tooltip.html(html);
  // measure the tooltip at the top left of the page, where its width isn't
  // limited by the edge of the page
  node.style.left = "0px";
  node.style.top = "0px";
  let width = node.offsetWidth;
  let height = node.offsetHeight;

  let left = e.pageX + TOOLTIP_OFFSET;
  if (e.clientX + TOOLTIP_OFFSET + width > window.innerWidth - TOOLTIP_MARGIN) {
    left = e.pageX - TOOLTIP_OFFSET - width;
  }
  let top = e.pageY + TOOLTIP_OFFSET;
  if (e.clientY + TOOLTIP_OFFSET + height > window.innerHeight - TOOLTIP_MARGIN) {
    top = e.pageY - TOOLTIP_OFFSET - height;
  }
  // keep it on the page, even if it doesn't fit on either side
  left = Math.max(window.scrollX + TOOLTIP_MARGIN, left);
  top = Math.max(window.scrollY + TOOLTIP_MARGIN, top);

  node.style.left = left + "px";
  node.style.top = top + "px";
  node.classList.add("show");
}

function hide_tooltip() {
  let node = tooltip.node();
  node.classList.remove("show");
  // don't let the hidden tooltip widen the page
  node.style.left = "0px";
  node.style.top = "0px";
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

function formatTooltip(addrinfo, state) {
  let row = (label, value) => `<tr><th scope="row">${label}</th><td>${value}</td></tr>`;
  let stats = state.stats;
  // AS numbers that weren't mapped by the node are marked
  let latest = state.asSource == "latest-asmap" ? "†" : "";
  return `
    <table>
      ${row("address", escapeHTML(addrinfo.address))}
      ${row("port", escapeHTML(addrinfo.port))}
      ${row("services", `${escapeHTML(addrinfo.services)} (${services_names(addrinfo.services)})`)}
      ${row("time", new Date(addrinfo.time*1000).toLocaleString())}
      ${row("relative age*", Math.floor((stats.maxNTime - addrinfo.time)).toDDHHMMSS())}
      ${"last_success" in addrinfo ? row("last success", addrinfo.last_success > 0
        ? new Date(addrinfo.last_success * 1000).toLocaleString() : "never") : ""}
      ${"attempts" in addrinfo ? row("failed attempts", escapeHTML(addrinfo.attempts)) : ""}
      ${"terrible" in addrinfo ? row("terrible", addrinfo.terrible ? "yes" : "no") : ""}
      ${row("network", escapeHTML(addrinfo.network))}
      ${row("bucket", addrinfo.bucket)}
      ${row("position", addrinfo.position)}
      ${addrinfo.table == "new" ? row("new table slots", addrinfo.slots) : ""}
      ${row("source", escapeHTML(addrinfo.source))}
      ${row("source network", escapeHTML(addrinfo.source_network))}
      ${row(`mapped AS${latest}`, ("mapped_as" in addrinfo) ? escapeHTML(formatAS(addrinfo.mapped_as)) : "-")}
      ${row(`mapped source AS${latest}`, ("source_mapped_as" in addrinfo) ? escapeHTML(formatAS(addrinfo.source_mapped_as)) : "-")}
    </table>
    <p class="tooltip-note">*age is relative to the newest address${latest
      ? `<br>†looked up in the latest asmap. ${withoutNodeAsmap()}.` : ""}</p>`;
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

function address_color(addrInfo, state, colors) {
  switch (colorSelect.node().value) {
    case "network":
      return colors.network[addrInfo.network];
    case "source_network":
      return colors.network[addrInfo.source_network];
    case "services":
      return SERVICE_COLORS.hasOwnProperty(addrInfo.services)? SERVICE_COLORS[addrInfo.services]: d3.schemeTableau10[9];
    case "all-service-bits":
      return addrInfo.services >= 0xFFFF0000 ? colors.allServiceBitsSet : colors.notAllServiceBitsSet;
    case "age":
      return state.ageColorScale(addrInfo.time);
    case "new-slots":
      return new_slots_color(addrInfo, colors);
    case "as":
      return state.asColors.get(addrInfo.mapped_as) || colors.otherAS;
    case "connection":
      return connection_color(addrInfo, colors);
    default:
      return "#b10c00";
  }
}

// The color of an address of a peers.dat file by whether it's terrible, and
// otherwise whether the node connected to it before.
function connection_color(addrInfo, colors) {
  if (!("last_success" in addrInfo)) {
    return colors.connection.unknown;
  }
  if (addrInfo.terrible) {
    return colors.connection.terrible;
  }
  return addrInfo.last_success > 0 ? colors.connection.connected : colors.connection.never;
}

// The color of an address by the number of new table slots it's in. Tried
// addresses get the color of addresses in one slot.
function new_slots_color(addrInfo, colors) {
  if (addrInfo.table != "new" || addrInfo.slots <= 1) {
    return colors.oneSlot;
  }
  return colors.multipleSlots[Math.min(addrInfo.slots, colors.multipleSlots.length + 1) - 2];
}

// A legend item with a color swatch. The label is escaped, as it can come
// from the loaded JSON.
function legendItem(color, label, title) {
  let titleAttr = title ? ` title="${escapeHTML(title)}"` : "";
  return `<span class="legend-item"${titleAttr}><span class="legend-swatch" style="background:${color}"></span>${escapeHTML(label)}</span>`;
}

function drawColorLegend(state) {
  let colors = canvas_colors();
  colorLegend.node().innerHTML = '';
  switch (colorSelect.node().value) {
    case "network":
      let possible_networks = Array.from(new Set(state.tables.new.table.filter(Boolean).map(a => a.network).concat(state.tables.tried.table.filter(Boolean).map(a => a.network))))
      colorLegend.html(possible_networks.map((k) => legendItem(colors.network[k], k)).join(""));
      break;
    case "source_network":
      let possible_source_networks = Array.from(new Set(state.tables.new.table.filter(Boolean).map(a => a.source_network).concat(state.tables.tried.table.filter(Boolean).map(a => a.source_network))))
      colorLegend.html(possible_source_networks.map((k) => legendItem(colors.network[k], k)).join(""));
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
          legendItem(SERVICE_COLORS[services], services, services_names(services))
        ).concat(legendItem(d3.schemeTableau10[9], "other")).join("")
      );
      break;
    case "age":
      if (state.ageColorScale) {
        let ramp_legend = document.createElement('span');
        ramp_legend.className = "legend-ramp";
        let oldest = document.createElement('span');
        let newest = document.createElement('span');
        oldest.textContent = "oldest";
        newest.textContent = "newest";
        ramp_legend.appendChild(oldest)
        ramp_legend.appendChild(ramp(state.ageColorScale.interpolator()))
        ramp_legend.appendChild(newest)
        colorLegend.node().appendChild(ramp_legend)
      }
      break;
    case "new-slots":
      colorLegend.html(
        legendItem(colors.oneSlot, "1 slot", "in one new table slot, or in the tried table") +
        colors.multipleSlots.map((color, i) => legendItem(color, i + 2, `in ${i + 2} new table slots`)).join("")
      );
      break;
    case "as":
      drawASColorLegend(state, colors);
      break;
    case "connection":
      if (state.stats !== null && !state.peersDat) {
        colorLegend.append("span")
          .attr("class", "legend-note")
          .text("Only for peers.dat files: getrawaddrman has no connection data.");
        break;
      }
      colorLegend.html(
        legendItem(colors.connection.connected, "connected before", "not terrible, and the node connected to it before") +
        legendItem(colors.connection.never, "never connected", "not terrible, and the node never connected to it") +
        legendItem(colors.connection.terrible, "terrible", "terrible like Bitcoin Core's IsTerrible()")
      );
      break;
    case "all-service-bits":
      colorLegend.html(
        legendItem(colors.allServiceBitsSet, "all service bits set") +
        legendItem(colors.notAllServiceBitsSet, "other")
      );
      break;
    default:
      alert("not implemented")
      colorLegend.text("not implemented")
  }
}

// Colors the ASes with the most addresses, the ones at the top of the "Top
// ASes" statistics, and shows them in the legend with their AS number and
// short name. The other ASes and the addresses without AS get a muted color.
function drawASColorLegend(state, colors) {
  state.asColors = new Map();
  if (state.stats === null) {
    return;
  }
  if (state.asSource === null) {
    colorLegend.append("span")
      .attr("class", "legend-note")
      .text(`${withoutNodeAsmap()}, so there are no AS numbers.`
        + asLookupHint(" Click \"Look up ASes\" to look them up in the latest asmap."));
    return;
  }
  let top = calcASStats(state.tables).addresses.top.slice(0, colors.largeASes.length);
  for (const [i, as] of top.entries()) {
    state.asColors.set(as.asn, colors.largeASes[i]);
  }
  colorLegend.html(
    top.map((as, i) => {
      let info = asInfo(as.asn);
      return legendItem(
        colors.largeASes[i],
        info ? `AS${as.asn} ${info.handle}` : `AS${as.asn}`,
        `${formatAS(as.asn)}: ${as.new + as.tried} addresses`,
      );
    }).join("")
    + legendItem(colors.otherAS, "other or no AS")
  );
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
