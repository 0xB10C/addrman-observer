// A map of the IPv4 addresses in the addrman, the classic "map of the
// Internet": the IPv4 address space is laid out on a Hilbert curve, see
// js/hilbert.js, so that numerically adjacent prefixes are next to each other
// and each /8 is a square block of 16 by 16 /16s. The other networks have no
// such map and aren't shown, except for the IPv6 addresses with a linked IPv4
// address (6to4, Teredo, NAT64 and SIIT), which are shown at that address,
// like Bitcoin Core groups them.
//
// The map is drawn in map units: the map is 256 by 256 units, a unit is a /16,
// the netgroup of IPv4 addresses of nodes without asmap. When zoomed out, a
// cell is a /16; when zoomed in, a /24, and when zoomed in further, a single
// address. A cell with several addresses gets the color of most of them, or
// is colored by the number of addresses.

// The width and height of the map in map units.
const MAP_SIZE = 256;
// The size of the map in CSS pixels is limited to this, and to the height of
// the window, but not smaller than MAP_MIN_SIDE if there's room.
const MAP_MAX_SIDE = 1024;
const MAP_MIN_SIDE = 480;
// Space around the map (in CSS pixels).
const MAP_PADDING = 4;
// The maximum zoom, as CSS pixels per address.
const MAP_MAX_ADDRESS_PIXELS = 24;

// The levels of detail, from coarse to fine: the prefix length of a cell and
// the minimum size of a cell (in CSS pixels) to draw the level. A level has a
// Hilbert curve of order bits / 2.
const MAP_LEVELS = [
  { bits: 16, minPixels: 0 },
  { bits: 24, minPixels: 2 },
  { bits: 32, minPixels: 3 },
];
// The finer level is drawn over the coarser one, which is drawn with this
// opacity, so that the colors don't jump when the level changes.
const MAP_COARSE_ALPHA = 0.2;

// Special-purpose IPv4 ranges (RFC 6890) that are marked on the map.
const MAP_SPECIAL_RANGES = [
  ["0.0.0.0", 8, "“this network”"],
  ["10.0.0.0", 8, "private"],
  ["100.64.0.0", 10, "shared (CGN)"],
  ["127.0.0.0", 8, "loopback"],
  ["169.254.0.0", 16, "link-local"],
  ["172.16.0.0", 12, "private"],
  ["192.168.0.0", 16, "private"],
  ["198.18.0.0", 15, "benchmarking"],
  ["224.0.0.0", 4, "multicast"],
  ["240.0.0.0", 4, "reserved"],
].map(([address, length, name]) => ({
  start: getIPv4(address, "ipv4"),
  length: length,
  name: name,
}));

// Colors of the map, per Bootstrap color theme, in addition to the ones of
// canvas_colors().
const MAP_THEMES = {
  light: {
    // the number of addresses, from one to the most
    count: (t) => d3.interpolateYlOrRd(0.3 + 0.7 * t),
    grid: "33, 37, 41", // rgb of the grid lines
    special: "rgba(33, 37, 41, .14)", // hatching of the special ranges
    halo: "rgba(255, 255, 255, .8)", // behind the labels
  },
  dark: {
    count: (t) => d3.interpolateInferno(0.3 + 0.7 * t),
    grid: "222, 226, 230",
    special: "rgba(222, 226, 230, .14)",
    halo: "rgba(33, 37, 41, .8)",
  },
};

function map_colors() {
  let theme = document.documentElement.getAttribute("data-bs-theme");
  return Object.assign({}, canvas_colors(), MAP_THEMES[theme] || MAP_THEMES.light);
}

// Formats an IPv4 address given as a number.
function formatIPv4(ip) {
  return [ip >>> 24, (ip >>> 16) & 255, (ip >>> 8) & 255, ip & 255].join(".");
}

// The cells of a level that have addresses, sorted by their prefix. As the
// addresses are sorted, the addresses of a cell are items start to end - 1.
function new_map_level(bits, items) {
  let shift = 2 ** (32 - bits);
  let keys = [];
  let starts = [];
  for (let i = 0; i < items.ip.length; i++) {
    let key = Math.floor(items.ip[i] / shift);
    if (keys.length == 0 || keys[keys.length - 1] != key) {
      keys.push(key);
      starts.push(i);
    }
  }
  let n = keys.length;
  let level = {
    bits: bits,
    // the size of a cell in map units
    side: 2 ** ((16 - bits) / 2),
    keys: Uint32Array.from(keys),
    starts: Int32Array.from(starts.concat(items.ip.length)),
    // the cell on the Hilbert curve of order bits / 2
    x: new Uint16Array(n),
    y: new Uint16Array(n),
    new: new Uint32Array(n),
    tried: new Uint32Array(n),
    maxCount: 0,
    // the colors of the cells for the current address color, see
    // update_map_colors()
    colors: [],
    // color -> indices of the cells with the color
    groups: new Map(),
  };
  let coordShift = 2 ** ((32 - bits) / 2);
  for (let c = 0; c < n; c++) {
    let i = level.starts[c];
    level.x[c] = Math.floor(items.x[i] / coordShift);
    level.y[c] = Math.floor(items.y[i] / coordShift);
    for (let j = i; j < level.starts[c + 1]; j++) {
      level[items.entries[j].table][c]++;
    }
    level.maxCount = Math.max(level.maxCount, level.new[c] + level.tried[c]);
  }
  return level;
}

// The index of the cell with the key in the level, or -1 if it has no
// addresses.
function map_cell_index(level, key) {
  let lo = 0;
  let hi = level.keys.length - 1;
  while (lo <= hi) {
    let mid = (lo + hi) >> 1;
    if (level.keys[mid] < key) {
      lo = mid + 1;
    } else if (level.keys[mid] > key) {
      hi = mid - 1;
    } else {
      return mid;
    }
  }
  return -1;
}

// Sets up the canvases of the map and registers the zoom, mouse, resize and
// select handlers. tablesState is the state of the tables view, with the
// loaded entries, statistics and search matches. This must only be called
// once.
function setup_map_view(wrapperName, canvasName, canvasOverlayName, tablesState) {
  let canvas = document.querySelector(canvasName);
  canvas.style.display = "block";
  // the overlay with the mouse-over highlight and the search matches is above
  // the map and receives the mouse events
  let canvasOverlay = document.querySelector(canvasOverlayName);
  canvasOverlay.style.position = "absolute";
  canvasOverlay.style.left = "0";
  canvasOverlay.style.top = "0";

  let mapState = {
    wrapper: document.querySelector(wrapperName),
    tables: tablesState,
    context: canvas.getContext("2d"),
    contextOverlay: canvasOverlay.getContext("2d"),
    zoom: null,
    currentZoom: d3.zoomIdentity,
    // the size of the canvases in CSS pixels
    width: 0,
    height: 0,
    // CSS pixels per map unit when not zoomed, and the position of the map
    scale: 1,
    left: 0,
    top: 0,
    dpr: 1,
    active: false,
    items: null,
    levels: [],
    // the map entries with an IPv4 address -> the address
    ipOf: new Map(),
    // the number of addresses not on the map, by network
    notShown: new Map(),
    // the addresses from IPv6 addresses with a linked IPv4 address
    linked: 0,
    // the address color and colors the cell colors were calculated for
    colorKey: null,
    // the /16 cells as an image, one pixel per cell
    image: document.createElement("canvas"),
    // the cell under the mouse cursor: { level, key, index }
    hover: null,
  };
  mapState.image.width = MAP_SIZE;
  mapState.image.height = MAP_SIZE;
  set_map_data(mapState, []);

  mapState.zoom = d3
    .zoom()
    .on("zoom", ({ transform }) => {
      mapState.currentZoom = transform;
      hide_tooltip();
      mapState.hover = null;
      draw_map(mapState);
    });
  d3.select(canvasOverlay).call(mapState.zoom);

  d3.select(canvasOverlay).on("mousemove", (e) => {
    let rect = canvasOverlay.getBoundingClientRect();
    let hover = map_cell_at(mapState, e.clientX - rect.left, e.clientY - rect.top);
    mapState.hover = hover;
    if (hover) {
      show_tooltip(e, format_map_tooltip(mapState, hover));
    } else {
      hide_tooltip();
    }
    draw_map_overlay(mapState);
  });

  d3.select(canvasOverlay).on("mouseleave", () => {
    hide_tooltip();
    mapState.hover = null;
    draw_map_overlay(mapState);
  });

  // after the handler of the tables view, which draws the legend and sets
  // the colors of the services and ASes
  colorSelect.on("change.map", () => {
    if (mapState.active) {
      draw_map(mapState);
    }
  });

  // created after the observer of the tables view, so the legend is drawn
  // before the map
  new MutationObserver(() => {
    if (mapState.active) {
      draw_map(mapState);
    }
  }).observe(document.documentElement, { attributeFilter: ["data-bs-theme"] });

  let resizeTimeout = null;
  let refit = () => {
    clearTimeout(resizeTimeout);
    resizeTimeout = setTimeout(() => {
      if (mapState.active && map_needs_fit(mapState)) {
        fit_map_view(mapState);
      }
    }, 100);
  };
  new ResizeObserver(refit).observe(mapState.wrapper);
  window.addEventListener("resize", refit);

  return mapState;
}

// The size of the map in CSS pixels for the width of the wrapper.
function map_side(width) {
  let available = width - 2 * MAP_PADDING;
  let byHeight = Math.max(MAP_MIN_SIDE, window.innerHeight - 160);
  return Math.max(0, Math.floor(Math.min(available, MAP_MAX_SIDE, byHeight)));
}

function map_needs_fit(mapState) {
  return mapState.wrapper.clientWidth != mapState.width
    || map_side(mapState.wrapper.clientWidth) != mapState.scale * MAP_SIZE
    || (window.devicePixelRatio || 1) != mapState.dpr;
}

// Sizes the canvases to the width of the wrapper, centers the map and resets
// the zoom.
function fit_map_view(mapState) {
  let width = mapState.wrapper.clientWidth;
  if (width <= 0) {
    return;
  }
  let side = map_side(width);
  mapState.scale = side / MAP_SIZE;
  mapState.width = width;
  mapState.height = side + 2 * MAP_PADDING;
  mapState.left = Math.floor((width - side) / 2);
  mapState.top = MAP_PADDING;
  mapState.dpr = window.devicePixelRatio || 1;
  for (const context of [mapState.context, mapState.contextOverlay]) {
    context.canvas.width = Math.round(mapState.width * mapState.dpr);
    context.canvas.height = Math.round(mapState.height * mapState.dpr);
    context.canvas.style.width = mapState.width + "px";
    context.canvas.style.height = mapState.height + "px";
  }
  mapState.wrapper.style.height = mapState.height + "px";

  let extent = [[0, 0], [mapState.width, mapState.height]];
  mapState.zoom
    .extent(extent)
    .translateExtent(extent)
    .scaleExtent([1, Math.max(1, MAP_MAX_ADDRESS_PIXELS * MAP_SIZE / side)]);
  mapState.currentZoom = d3.zoomIdentity;
  // this also draws the map
  d3.select(mapState.contextOverlay.canvas).call(mapState.zoom.transform, d3.zoomIdentity);
}

// Shows the map: fits it if the width changed while it was hidden, and draws
// it with the current data, colors and search matches.
function show_map_view(mapState) {
  mapState.active = true;
  if (map_needs_fit(mapState)) {
    fit_map_view(mapState);
  } else {
    draw_map(mapState);
  }
}

function hide_map_view(mapState) {
  mapState.active = false;
  mapState.hover = null;
  hide_tooltip();
}

function reset_map_zoom(mapState) {
  d3.select(mapState.contextOverlay.canvas).call(mapState.zoom.transform, d3.zoomIdentity);
}

// Whether the address of an entry on the map is an IPv6 address with a linked
// IPv4 address. getrawaddrman shows their network as ipv4.
function has_linked_ipv4(entry) {
  return entry.address.includes(":");
}

// Puts the entries with an IPv4 address on the map. An address (and port) in
// several new table slots is shown once, like it's counted in the statistics.
function set_map_data(mapState, entries) {
  let list = [];
  let seen = new Set();
  mapState.ipOf = new Map();
  mapState.notShown = new Map();
  mapState.linked = 0;
  for (const entry of entries) {
    let key = `${entry.table} ${entry.address} ${entry.port}`;
    let ip = getIPv4(entry.address, entry.network);
    if (ip !== null) {
      mapState.ipOf.set(entry, ip);
    }
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    if (ip === null) {
      mapState.notShown.set(entry.network, (mapState.notShown.get(entry.network) || 0) + 1);
      continue;
    }
    if (has_linked_ipv4(entry)) {
      mapState.linked++;
    }
    list.push({ ip: ip, entry: entry });
  }
  // by address, and the new before the tried table
  list.sort((a, b) => a.ip - b.ip || (a.entry.table == "new" ? 0 : 1) - (b.entry.table == "new" ? 0 : 1));

  let items = {
    ip: new Float64Array(list.length),
    x: new Uint16Array(list.length),
    y: new Uint16Array(list.length),
    entries: list.map((i) => i.entry),
  };
  for (const [i, item] of list.entries()) {
    items.ip[i] = item.ip;
    [items.x[i], items.y[i]] = hilbert_d2xy(16, item.ip);
  }
  mapState.items = items;
  mapState.levels = MAP_LEVELS.map((l) => Object.assign(new_map_level(l.bits, items), l));
  mapState.colorKey = null;
  mapState.hover = null;
}

// Calculates the colors of the cells of each level for the current address
// color, unless they were calculated for it before. With the color by network,
// which is the same for (almost) all of the addresses on the map, a cell is
// colored by its number of addresses. With the color by age, it gets the color
// of the average age of its addresses, and otherwise the color of most of its
// addresses.
function update_map_colors(mapState, colors) {
  let mode = colorSelect.node().value;
  let state = mapState.tables;
  let key = [mode, document.documentElement.getAttribute("data-bs-theme"), state.asColors, SERVICE_COLORS, state.ageColorScale];
  if (mapState.colorKey && key.every((k, i) => k === mapState.colorKey[i])) {
    return;
  }
  mapState.colorKey = key;
  let items = mapState.items;
  for (const level of mapState.levels) {
    let count = d3.scaleSequentialLog([1, Math.max(2, level.maxCount)], colors.count);
    level.colors = new Array(level.keys.length);
    for (let c = 0; c < level.keys.length; c++) {
      let start = level.starts[c];
      let end = level.starts[c + 1];
      let color;
      if (mode == "network") {
        color = count(end - start);
      } else if (mode == "age") {
        let sum = 0;
        for (let i = start; i < end; i++) {
          sum += items.entries[i].time;
        }
        color = state.ageColorScale ? state.ageColorScale(sum / (end - start)) : colors.oneSlot;
      } else {
        let votes = new Map();
        let most = 0;
        for (let i = start; i < end; i++) {
          let c = address_color(items.entries[i], state, colors);
          let n = (votes.get(c) || 0) + 1;
          votes.set(c, n);
          if (n > most) {
            most = n;
            color = c;
          }
        }
      }
      level.colors[c] = color;
    }
    level.groups = new Map();
    for (const [c, color] of level.colors.entries()) {
      if (!level.groups.has(color)) {
        level.groups.set(color, []);
      }
      level.groups.get(color).push(c);
    }
  }

  // the /16 cells as an image
  let context = mapState.image.getContext("2d");
  let image = context.createImageData(MAP_SIZE, MAP_SIZE);
  let rgb = new Map();
  let level = mapState.levels[0];
  for (let c = 0; c < level.keys.length; c++) {
    let color = level.colors[c];
    if (!rgb.has(color)) {
      let parsed = d3.rgb(color);
      rgb.set(color, [parsed.r, parsed.g, parsed.b, Math.round(parsed.opacity * 255)]);
    }
    image.data.set(rgb.get(color), (level.y[c] * MAP_SIZE + level.x[c]) * 4);
  }
  context.putImageData(image, 0, 0);
}

// CSS pixels per map unit at the current zoom.
function map_pixels_per_unit(mapState) {
  return mapState.scale * mapState.currentZoom.k;
}

// The finest level whose cells are large enough at the current zoom.
function map_level_index(mapState) {
  let ppu = map_pixels_per_unit(mapState);
  let index = 0;
  for (const [i, level] of MAP_LEVELS.entries()) {
    if (2 ** ((16 - level.bits) / 2) * ppu >= level.minPixels) {
      index = i;
    }
  }
  return index;
}

// Converts a position on the canvas (in CSS pixels) to map units.
function view_to_map(mapState, x, y) {
  let [zx, zy] = mapState.currentZoom.invert([x, y]);
  return [(zx - mapState.left) / mapState.scale, (zy - mapState.top) / mapState.scale];
}

// Converts map units to a position on the canvas (in CSS pixels).
function map_to_view(mapState, u, v) {
  return mapState.currentZoom.apply([mapState.left + u * mapState.scale, mapState.top + v * mapState.scale]);
}

// The visible part of the map in map units: [u0, v0, u1, v1].
function map_viewport(mapState) {
  let [u0, v0] = view_to_map(mapState, 0, 0);
  let [u1, v1] = view_to_map(mapState, mapState.width, mapState.height);
  return [Math.max(0, u0), Math.max(0, v0), Math.min(MAP_SIZE, u1), Math.min(MAP_SIZE, v1)];
}

// Clears the canvas and sets the transformation from map units to device
// pixels.
function begin_map_drawing(mapState, context) {
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.clearRect(0, 0, context.canvas.width, context.canvas.height);
  let t = mapState.currentZoom;
  context.scale(mapState.dpr, mapState.dpr);
  context.translate(t.x, t.y);
  context.scale(t.k, t.k);
  context.translate(mapState.left, mapState.top);
  context.scale(mapState.scale, mapState.scale);
}

// The squares of a prefix in map units: [u, v, side]. A prefix of an even
// length is a square, a prefix of an odd length two.
function prefix_squares(start, length) {
  if (length % 2 == 1) {
    return prefix_squares(start, length + 1).concat(prefix_squares(start + 2 ** (31 - length), length + 1));
  }
  let side = 2 ** ((32 - length) / 2);
  let [x, y] = hilbert_d2xy(16, start);
  let unit = 2 ** 8;
  return [[Math.floor(x / side) * side / unit, Math.floor(y / side) * side / unit, side / unit]];
}

// A diagonal hatching for the special ranges, in CSS pixels.
function special_pattern(context, colors, dpr) {
  let size = Math.round(6 * dpr);
  let tile = document.createElement("canvas");
  tile.width = size;
  tile.height = size;
  let c = tile.getContext("2d");
  c.strokeStyle = colors.special;
  c.lineWidth = dpr;
  c.beginPath();
  c.moveTo(0, size);
  c.lineTo(size, 0);
  c.moveTo(-size / 2, size / 2);
  c.lineTo(size / 2, -size / 2);
  c.moveTo(size / 2, size * 1.5);
  c.lineTo(size * 1.5, size / 2);
  c.stroke();
  return context.createPattern(tile, "repeat");
}

function draw_map(mapState) {
  let start = performance.now();
  let context = mapState.context;
  let colors = map_colors();
  update_map_colors(mapState, colors);
  let ppu = map_pixels_per_unit(mapState);
  let [u0, v0, u1, v1] = map_viewport(mapState);
  let levelIndex = map_level_index(mapState);

  context.save();
  begin_map_drawing(mapState, context);
  context.fillStyle = colors.bucket;
  context.fillRect(0, 0, MAP_SIZE, MAP_SIZE);

  // the special ranges, hatched in device pixels
  context.save();
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.fillStyle = special_pattern(context, colors, mapState.dpr);
  for (const range of MAP_SPECIAL_RANGES) {
    for (const [u, v, side] of prefix_squares(range.start, range.length)) {
      let [x0, y0] = map_to_view(mapState, u, v);
      let [x1, y1] = map_to_view(mapState, u + side, v + side);
      context.fillRect(x0 * mapState.dpr, y0 * mapState.dpr, (x1 - x0) * mapState.dpr, (y1 - y0) * mapState.dpr);
    }
  }
  context.restore();

  // the coarser level faintly, then the level of the zoom
  for (let i = Math.max(0, levelIndex - 1); i <= levelIndex; i++) {
    context.globalAlpha = i < levelIndex ? MAP_COARSE_ALPHA : 1;
    let level = mapState.levels[i];
    if (i == 0) {
      context.imageSmoothingEnabled = false;
      context.drawImage(mapState.image, 0, 0, MAP_SIZE, MAP_SIZE);
      continue;
    }
    let side = level.side;
    for (const [color, cells] of level.groups) {
      context.fillStyle = color;
      context.beginPath();
      for (const c of cells) {
        let u = level.x[c] * side;
        let v = level.y[c] * side;
        if (u + side < u0 || u > u1 || v + side < v0 || v > v1) {
          continue;
        }
        context.rect(u, v, side, side);
      }
      context.fill();
    }
  }
  context.globalAlpha = 1;
  context.restore();

  draw_map_grid(mapState, colors, ppu, [u0, v0, u1, v1]);
  draw_map_labels(mapState, colors, ppu, [u0, v0, u1, v1], levelIndex);
  draw_map_overlay(mapState);
  mapState.lastDrawMs = performance.now() - start;
}

// The lines between the /8s, and between the /16s, /24s and addresses when
// they're large enough, drawn in CSS pixels so that they stay thin.
function draw_map_grid(mapState, colors, ppu, [u0, v0, u1, v1]) {
  let context = mapState.context;
  context.save();
  context.setTransform(mapState.dpr, 0, 0, mapState.dpr, 0, 0);
  context.lineWidth = 1;
  for (const [step, alpha] of [[1 / 256, 0.08], [1 / 16, 0.1], [1, 0.12], [16, 0.35]]) {
    let pixels = step * ppu;
    if (pixels < 6) {
      continue;
    }
    // fade the lines in as they get further apart
    context.strokeStyle = `rgba(${colors.grid}, ${step == 16 ? alpha : alpha * Math.min(1, (pixels - 6) / 18)})`;
    context.beginPath();
    let [left, top] = map_to_view(mapState, 0, 0);
    let [right, bottom] = map_to_view(mapState, MAP_SIZE, MAP_SIZE);
    for (let u = Math.ceil(u0 / step) * step; u <= u1; u += step) {
      let x = Math.round(map_to_view(mapState, u, 0)[0]) + 0.5;
      context.moveTo(x, Math.max(0, top));
      context.lineTo(x, Math.min(mapState.height, bottom));
    }
    for (let v = Math.ceil(v0 / step) * step; v <= v1; v += step) {
      let y = Math.round(map_to_view(mapState, 0, v)[1]) + 0.5;
      context.moveTo(Math.max(0, left), y);
      context.lineTo(Math.min(mapState.width, right), y);
    }
    context.stroke();
  }
  context.restore();
}

// The prefix of the block of a level with the given key, as text.
function map_prefix_label(bits, key) {
  let ip = key * 2 ** (32 - bits);
  return formatIPv4(ip).split(".").slice(0, bits / 8).join(".");
}

// Labels the /8s, or when zoomed in the /16s, /24s or the last byte of the
// addresses, and the special ranges.
function draw_map_labels(mapState, colors, ppu, [u0, v0, u1, v1], levelIndex) {
  let context = mapState.context;
  context.save();
  context.setTransform(mapState.dpr, 0, 0, mapState.dpr, 0, 0);
  context.lineJoin = "round";

  // the finest blocks that are large enough for their labels
  let blocks = [[8, 18], [16, 36], [24, 50], [32, 22]];
  let [bits] = blocks[0];
  for (const [b, minPixels] of blocks) {
    if (2 ** ((16 - b) / 2) * ppu >= minPixels) {
      bits = b;
    }
  }
  let side = 2 ** ((16 - bits) / 2);
  let pixels = side * ppu;
  let order = bits / 2;
  // the /8s large and translucent in the middle of their blocks, so that the
  // addresses below stay visible, the others small at the top left
  let fontSize = bits == 8 ? Math.min(28, Math.max(9, Math.round(pixels * 0.32))) : 11;
  context.font = `${bits == 8 ? 600 : 500} ${fontSize}px system-ui, sans-serif`;
  context.lineWidth = 3;
  context.strokeStyle = colors.halo;
  context.fillStyle = bits == 8 ? `rgba(${colors.grid}, ${pixels < 40 ? .25 : .4})` : colors.labelMuted;
  context.textAlign = bits == 8 ? "center" : "left";
  context.textBaseline = bits == 8 ? "middle" : "top";
  for (let by = Math.floor(v0 / side); by * side < v1 && by < 2 ** order; by++) {
    for (let bx = Math.floor(u0 / side); bx * side < u1 && bx < 2 ** order; bx++) {
      let key = hilbert_xy2d(order, bx, by);
      let text = bits == 32 ? String(key & 255) : map_prefix_label(bits, key);
      let [x, y] = map_to_view(mapState, bx * side, by * side);
      if (bits == 8) {
        x += pixels / 2;
        y += pixels / 2;
      } else {
        x += 3;
        y += 3;
      }
      if (bits != 8) {
        context.strokeText(text, x, y);
      }
      context.fillText(text, x, y);
    }
  }

  // the names of the special ranges that are large enough, at their bottom
  context.font = "italic 11px system-ui, sans-serif";
  context.textAlign = "center";
  context.textBaseline = "bottom";
  for (const range of MAP_SPECIAL_RANGES) {
    let squares = prefix_squares(range.start, range.length);
    let su0 = Math.min(...squares.map((s) => s[0]));
    let sv0 = Math.min(...squares.map((s) => s[1]));
    let su1 = Math.max(...squares.map((s) => s[0] + s[2]));
    let sv1 = Math.max(...squares.map((s) => s[1] + s[2]));
    let [x0, y0] = map_to_view(mapState, su0, sv0);
    let [x1, y1] = map_to_view(mapState, su1, sv1);
    let text = `${formatIPv4(range.start)}/${range.length} ${range.name}`;
    if (context.measureText(text).width > x1 - x0 - 6) {
      text = range.name;
    }
    if (context.measureText(text).width > x1 - x0 - 6 || y1 - y0 < 40) {
      continue;
    }
    // the visible part of the range
    let x = (Math.max(0, x0) + Math.min(mapState.width, x1)) / 2;
    let y = Math.min(mapState.height, y1) - 4;
    if (y < Math.max(0, y0) + 16) {
      continue;
    }
    context.strokeText(text, x, y);
    context.fillText(text, x, y);
  }
  context.restore();
}

// Draws the mouse-over highlight and the search matches on the overlay.
function draw_map_overlay(mapState) {
  let context = mapState.contextOverlay;
  let colors = map_colors();
  let ppu = map_pixels_per_unit(mapState);
  context.save();
  begin_map_drawing(mapState, context);
  let px = 1 / ppu; // a CSS pixel in map units
  let items = mapState.items;
  let address = mapState.levels[MAP_LEVELS.length - 1];
  let [u0, v0, u1, v1] = map_viewport(mapState);
  let inView = (u, v, side) => !(u + side < u0 || u > u1 || v + side < v0 || v > v1);

  // the search matches: an outline of the cells they are in, and with few
  // such cells a large ring around each
  let level = mapState.levels[map_level_index(mapState)];
  let shift = 2 ** ((32 - level.bits) / 2);
  let matched = new Map();
  for (const entry of mapState.tables.searchMatches) {
    let ip = mapState.ipOf.get(entry);
    if (ip === undefined) {
      continue;
    }
    let [x, y] = hilbert_d2xy(16, ip);
    let u = Math.floor(x / shift) * level.side;
    let v = Math.floor(y / shift) * level.side;
    matched.set(`${u},${v}`, [u, v]);
  }
  context.strokeStyle = colors.searchMatch;
  let side = Math.max(level.side, 3 * px);
  for (const [u, v] of matched.values()) {
    let center = [u + level.side / 2, v + level.side / 2];
    context.lineWidth = 1.5 * px;
    context.strokeRect(center[0] - side / 2, center[1] - side / 2, side, side);
    if (matched.size <= SEARCH_RING_MAX_MATCHES) {
      context.lineWidth = 2 * px;
      context.beginPath();
      context.arc(center[0], center[1], Math.max(12 * px, level.side * 0.75), 0, 2 * Math.PI);
      context.stroke();
    }
  }

  let hover = mapState.hover;
  if (hover) {
    context.strokeStyle = colors.highlight;
    context.lineWidth = 1.5 * px;
    // the addresses highlighted by the mouse-over highlight, if the mouse is
    // over an address
    let mode = highlightSelect.node().value;
    if (hover.level.bits == 32 && hover.index >= 0 && mode != "selected") {
      let hovered = items.entries.slice(hover.level.starts[hover.index], hover.level.starts[hover.index + 1]);
      for (let c = 0; c < address.keys.length; c++) {
        let u = address.x[c] * address.side;
        let v = address.y[c] * address.side;
        if (!inView(u, v, address.side)) {
          continue;
        }
        for (let i = address.starts[c]; i < address.starts[c + 1]; i++) {
          if (hovered.some((h) => is_highlighted(mode, items.entries[i], h))) {
            context.strokeRect(u, v, address.side, address.side);
            break;
          }
        }
      }
    }
    let [u, v] = hover.cell;
    context.lineWidth = 2 * px;
    context.strokeRect(u, v, hover.level.side, hover.level.side);
  }
  context.restore();
}

// The cell under the position on the canvas (in CSS pixels): its level, key,
// index in the level (-1 if it has no addresses) and position in map units, or
// null if the position isn't on the map.
function map_cell_at(mapState, x, y) {
  let [u, v] = view_to_map(mapState, x, y);
  if (!(u >= 0 && u < MAP_SIZE && v >= 0 && v < MAP_SIZE)) {
    return null;
  }
  let level = mapState.levels[map_level_index(mapState)];
  let cx = Math.floor(u / level.side);
  let cy = Math.floor(v / level.side);
  let key = hilbert_xy2d(level.bits / 2, cx, cy);
  return {
    level: level,
    key: key,
    index: map_cell_index(level, key),
    cell: [cx * level.side, cy * level.side],
  };
}

// The special range that contains the prefix, if any.
function map_special_range(ip, bits) {
  return MAP_SPECIAL_RANGES.find((r) =>
    Math.floor(ip / 2 ** (32 - r.length)) == Math.floor(r.start / 2 ** (32 - r.length))
    // a /16 cell in a range, or a range in a /16 cell, e.g. 169.254.0.0/16
    || (r.length > bits && Math.floor(r.start / 2 ** (32 - bits)) == Math.floor(ip / 2 ** (32 - bits))));
}

function format_map_tooltip(mapState, hover) {
  let row = (label, value) => `<tr><th scope="row">${label}</th><td>${value}</td></tr>`;
  let level = hover.level;
  let items = mapState.items;
  let entries = hover.index < 0 ? [] : items.entries.slice(level.starts[hover.index], level.starts[hover.index + 1]);
  let ip = hover.key * 2 ** (32 - level.bits);
  let special = map_special_range(ip, level.bits);
  let specialRow = special ? row("special range", escapeHTML(`${formatIPv4(special.start)}/${special.length} ${special.name}`)) : "";

  // a single address: the tooltip of the address in the tables
  if (level.bits == 32 && entries.length > 0) {
    let more = entries.length > 1
      ? `<p class="tooltip-note">${entries.length} entries with this IP address: `
        + entries.map((e) => escapeHTML(`${e.table} table, port ${e.port}`)).join("; ") + "</p>"
      : "";
    let linked = has_linked_ipv4(entries[0])
      ? `<p class="tooltip-note">shown at its linked IPv4 address ${escapeHTML(formatIPv4(ip))}</p>`
      : "";
    return formatTooltip(entries[0], mapState.tables) + linked + more;
  }

  let prefix = level.bits == 32 ? formatIPv4(ip) : `${formatIPv4(ip)}/${level.bits}`;
  let newCount = entries.filter((e) => e.table == "new").length;
  let triedCount = entries.length - newCount;
  let rows = [
    row(level.bits == 32 ? "address" : "prefix", escapeHTML(prefix)),
    row("addresses", entries.length == 0 ? "none" : `${entries.length} (${newCount} new, ${triedCount} tried)`),
  ];
  if (level.bits > 16) {
    rows.push(row("netgroup", escapeHTML(`${formatIPv4(Math.floor(ip / 65536) * 65536)}/16`) + " (without asmap)"));
  }
  if (entries.length > 0 && mapState.tables.asSource !== null) {
    let ases = new Map();
    for (const e of entries) {
      let asn = "mapped_as" in e ? e.mapped_as : null;
      ases.set(asn, (ases.get(asn) || 0) + 1);
    }
    let top = Array.from(ases).sort((a, b) => b[1] - a[1]).slice(0, 3);
    let latest = mapState.tables.asSource == "latest-asmap" ? "†" : "";
    rows.push(row(`mapped AS${latest}`, top.map(([asn, n]) =>
      escapeHTML(`${asn === null ? "none" : formatAS(asn)}: ${n}`)).join("<br>")
      + (ases.size > top.length ? `<br>${ases.size - top.length} more` : "")));
  }
  let linked = entries.filter(has_linked_ipv4).length;
  if (linked > 0) {
    rows.push(row("from IPv6", `${linked} (6to4, Teredo, …)`));
  }
  let notes = [];
  if (mapState.tables.asSource == "latest-asmap" && entries.length > 0) {
    notes.push("†looked up in the latest asmap, as the node doesn't use one");
  }
  if (entries.length > 0 && level.bits < 32) {
    notes.push("Zoom in to see the addresses.");
  }
  return `<table>${rows.join("")}${specialRow}</table>`
    + notes.map((n) => `<p class="tooltip-note">${n}</p>`).join("");
}

// The note below the map: how many addresses are on it and which aren't.
function map_note_text(mapState) {
  let shown = mapState.items.entries.length;
  if (shown == 0 && mapState.notShown.size == 0) {
    return "";
  }
  let format = d3.format(",");
  let text = `${format(shown)} addresses on the map`;
  if (mapState.linked > 0) {
    text += `, ${format(mapState.linked)} of them IPv6 addresses shown at their linked IPv4 address (6to4, Teredo, …)`;
  }
  let notShown = Array.from(mapState.notShown).sort((a, b) => b[1] - a[1]);
  if (notShown.length > 0) {
    let total = d3.sum(notShown, (n) => n[1]);
    text += `. Not shown: ${format(total)} addresses of other networks (`
      + notShown.map(([network, n]) => `${format(n)} ${network}`).join(", ") + ")";
  }
  return text + ". An address (and port) in several new table slots is counted once.";
}

// The legend of the color by the number of addresses per cell.
function draw_map_count_legend(mapState) {
  if (mapState.tables.stats === null) {
    return;
  }
  let colors = map_colors();
  let [l16, l24] = mapState.levels;
  let ramp_legend = document.createElement("span");
  ramp_legend.className = "legend-ramp";
  let low = document.createElement("span");
  let high = document.createElement("span");
  low.textContent = "1";
  high.textContent = String(Math.max(2, l16.maxCount));
  ramp_legend.append(low, ramp(colors.count), high);
  let note = document.createElement("span");
  note.className = "legend-note";
  note.textContent = `Addresses per cell (log scale): up to ${Math.max(2, l16.maxCount)} per /16, `
    + `up to ${Math.max(2, l24.maxCount)} per /24 when zoomed in.`;
  colorLegend.node().append(ramp_legend, note);
}

// The note added to the legends of the other address colors on the map.
function draw_map_legend_note() {
  let mode = colorSelect.node().value;
  colorLegend.append("span")
    .attr("class", "legend-note")
    .text(mode == "age"
      ? "On the map, a cell has the color of the average age of its addresses."
      : "On the map, a cell has the color of most of its addresses.");
}
