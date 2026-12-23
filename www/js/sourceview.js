// The sources view: which peers the node learned its addresses from. Ranks
// the sources, grouped by address, netgroup or AS, by the share of the
// addresses they fed, so that a single source that fed a large share of the
// addrman stands out. See js/sources.js for the counting.

// The number of the largest sources that are shown.
const TOP_SOURCES = 20;
// The bars are drawn relative to this share of the addresses, or to the share
// of the largest source if it's larger. So the bars of an addrman without a
// dominant source stay short, instead of the largest source always filling
// the width.
const SOURCE_BAR_MIN_SCALE = 0.1;
// The number of the largest netgroups of a source's addresses that are shown.
const TOP_SOURCE_ADDRESS_GROUPS = 5;

const sourceGroupSelect = document.getElementById("source-group");
const sourcesContainer = d3.select("#sources");

const SOURCE_GROUPINGS = {
  address: {
    noun: "source",
    nouns: "sources",
    label: (key) => key,
    from: (key) => `from source ${key}`,
  },
  netgroup: {
    noun: "source netgroup",
    nouns: "source netgroups",
    label: (key) => key,
    from: (key) => `from source netgroup ${key}`,
  },
  as: {
    noun: "source AS",
    nouns: "source ASes",
    label: (key) => key === null ? "no AS" : formatAS(key),
    from: (key) => key === null ? "from sources without AS" : `from sources in ${formatAS(key)}`,
    nullNote: "The sources without AS are unmapped or not IPv4 or IPv6.",
  },
};

const sourceView = {
  state: null,
  // grouping -> the result of calcSourceStats() for the loaded addrman,
  // calculated when the grouping is first shown
  stats: new Map(),
  // address -> netgroup name of the loaded addrman
  netgroups: new Map(),
  // the key of the source whose details are shown
  expanded: undefined,
};

// The source key of an entry for the grouping.
function sourceKeyFunction(grouping) {
  switch (grouping) {
    case "address":
      return (entry) => entry.source;
    case "netgroup": {
      let names = new Map();
      return (entry) => {
        let key = `${entry.source} ${entry.source_network}`;
        let name = names.get(key);
        if (name === undefined) {
          name = formatGroup(getGroup(entry.source, entry.source_network));
          names.set(key, name);
        }
        return name;
      };
    }
    case "as":
      return (entry) => "source_mapped_as" in entry ? entry.source_mapped_as : null;
  }
}

function addressNetgroup(entry) {
  let key = `${entry.address} ${entry.network}`;
  let name = sourceView.netgroups.get(key);
  if (name === undefined) {
    name = formatGroup(getGroup(entry.address, entry.network));
    sourceView.netgroups.set(key, name);
  }
  return name;
}

function sourceStats(grouping) {
  if (!sourceView.stats.has(grouping)) {
    let start = performance.now();
    sourceView.stats.set(grouping, calcSourceStats(all_entries(sourceView.state), {
      sourceKey: sourceKeyFunction(grouping),
      addressGroup: addressNetgroup,
      topAddressGroups: TOP_SOURCE_ADDRESS_GROUPS,
    }));
    console.log(`counted the addresses by ${grouping} of their source in ${(performance.now() - start).toFixed(0)} ms`);
  }
  return sourceView.stats.get(grouping);
}

function setupSourceView(state) {
  sourceView.state = state;
  sourceGroupSelect.addEventListener("change", () => {
    sourceView.expanded = undefined;
    drawSourceView();
  });
  // the bars are colored with the network colors of the tables
  new MutationObserver(() => drawSourceView())
    .observe(document.documentElement, { attributeFilter: ["data-bs-theme"] });
}

// Forgets the counts of the previously loaded addrman, e.g. when another one
// is loaded. If onlyAS is set, only the counts by source AS are
// forgotten, e.g. when the AS numbers were looked up.
function resetSourceView({ onlyAS = false } = {}) {
  if (onlyAS) {
    sourceView.stats.delete("as");
  } else {
    sourceView.stats = new Map();
    sourceView.netgroups = new Map();
    sourceView.expanded = undefined;
    // the filter of the tables was removed with the previous addrman
    tableFilter.hidden = sourceView.state.filter === null;
  }
  updateSourceGroupOptions();
  drawSourceView();
}

// The grouping by source AS is only possible with AS numbers.
function updateSourceGroupOptions() {
  let asOption = sourceGroupSelect.querySelector('option[value="as"]');
  let hasAS = sourceView.state.asSource !== null;
  asOption.disabled = !hasAS;
  asOption.textContent = hasAS ? "Source AS (asmap)" : "Source AS (look up the ASes first)";
  if (!hasAS && sourceGroupSelect.value == "as") {
    sourceGroupSelect.value = "address";
  }
}

function formatShare(share) {
  if (share > 0 && share < 0.001) {
    return "<0.1%";
  }
  return (share * 100).toFixed(1) + "%";
}

const formatCount = d3.format(",");

// Draws the view, if it's shown. It's drawn when it's shown, see showView().
function drawSourceView() {
  let state = sourceView.state;
  if (state === null || document.getElementById("view-sources").hidden) {
    return;
  }
  sourcesContainer.selectAll("*").remove();
  if (state.stats === null) {
    sourcesContainer.append("p").attr("class", "sources-empty")
      .text("Load an addrman to see which peers the node learned its addresses from.");
    return;
  }
  let grouping = sourceGroupSelect.value;
  let names = SOURCE_GROUPINGS[grouping];
  let stats = sourceStats(grouping);
  let concentration = calcSourceConcentration(stats);
  let split = splitTopSources(stats, TOP_SOURCES);
  let colors = canvas_colors();

  drawSourceSummary(stats, concentration, names);
  drawSourceStrip(stats, split, names, colors);
  drawSourceRanking(stats, split, names, colors);
}

// The key figures: how many sources, and how much the largest ones fed.
function drawSourceSummary(stats, concentration, names) {
  let largest = stats.sources[0];
  let tiles = [
    [formatCount(concentration.sources), names.nouns,
      `fed the ${formatCount(stats.total)} addresses`],
    [formatShare(concentration.top1), "from the largest",
      largest ? names.label(largest.key) : "-"],
    [formatShare(concentration.top10), "from the largest 10", ""],
    [formatCount(concentration.half), names.nouns,
      "fed half of the addresses"],
  ];
  let summary = sourcesContainer.append("dl").attr("class", "source-summary");
  for (const [figure, label, detail] of tiles) {
    let tile = summary.append("div").attr("class", "source-tile");
    tile.append("dt").text(label);
    tile.append("dd").attr("class", "source-tile-figure").text(figure);
    if (detail) {
      tile.append("dd").attr("class", "source-tile-detail").text(detail);
    }
  }
}

// A bar of all the addresses, split by the largest sources and the others,
// to see at a glance how much of the addrman the largest sources fed.
function drawSourceStrip(stats, split, names, colors) {
  let figure = sourcesContainer.append("figure").attr("class", "source-strip");
  figure.append("figcaption")
    .text(`All ${formatCount(stats.total)} addresses by ${names.noun}, the largest first`);
  let strip = figure.append("div")
    .attr("class", "source-strip-bar")
    .attr("role", "img")
    .attr("aria-label", `The largest ${split.top.length} ${names.nouns} fed `
      + `${formatShare(1 - split.other.share)} of the addresses, `
      + `the other ${split.other.sources} ${split.other.share > 0 ? formatShare(split.other.share) : "none"}`);
  strip.selectAll("span").data(split.top).join("span")
    .attr("class", "source-strip-segment")
    .style("flex-grow", (d) => d.addresses)
    .on("mousemove", (e, d) => show_tooltip(e, formatSourceTooltip(d, stats, names)))
    .on("mouseleave", hide_tooltip)
    .on("click", (_, d) => expandSource(d.key));
  if (split.other.addresses > 0) {
    strip.append("span")
      .attr("class", "source-strip-segment source-strip-other")
      .style("flex-grow", split.other.addresses)
      .on("mousemove", (e) => show_tooltip(e, formatOtherTooltip(split.other, names)))
      .on("mouseleave", hide_tooltip);
  }
  let legend = figure.append("div").attr("class", "source-strip-legend");
  legend.append("span").attr("class", "source-strip-key source-strip-key-top")
    .text(`largest ${split.top.length}: ${formatShare(1 - split.other.share)}`);
  if (split.other.sources > 0) {
    legend.append("span").attr("class", "source-strip-key source-strip-key-other")
      .text(`${formatCount(split.other.sources)} other ${names.nouns}: ${formatShare(split.other.share)}`);
  }
}

// The largest sources, with a bar of the share of the addresses they fed,
// colored by the networks of the addresses. A source can be clicked to show
// details.
function drawSourceRanking(stats, split, names, colors) {
  let networks = Array.from(d3.rollup(
    stats.sources.flatMap((s) => s.networks), (v) => d3.sum(v, (d) => d[1]), (d) => d[0],
  )).sort((a, b) => b[1] - a[1]).map(([network]) => network);
  let scaleMax = Math.max(SOURCE_BAR_MIN_SCALE, split.top.length > 0 ? split.top[0].share : 0);

  let section = sourcesContainer.append("div").attr("class", "source-ranking");
  let header = section.append("div").attr("class", "source-ranking-header");
  header.append("h3").attr("class", "source-ranking-title")
    .text(`The largest ${split.top.length} ${names.nouns}`);
  let legend = header.append("div").attr("class", "legend source-legend");
  for (const network of networks) {
    let item = legend.append("span").attr("class", "legend-item");
    item.append("span").attr("class", "legend-swatch").style("background", colors.network[network]);
    item.append("span").text(network);
  }

  let scale = section.append("div").attr("class", "source-row source-scale").attr("aria-hidden", "true");
  scale.append("span").attr("class", "source-rank");
  scale.append("span").attr("class", "source-name").text(names.noun);
  let axis = scale.append("span").attr("class", "source-bar-axis");
  axis.append("span").text("0");
  axis.append("span").text(`${formatShare(scaleMax)} of the addresses`);
  scale.append("span").attr("class", "source-count").text("addresses");

  let list = section.append("ol").attr("class", "source-list");
  for (const [i, source] of split.top.entries()) {
    let item = list.append("li");
    let expanded = source.key === sourceView.expanded;
    let row = item.append("button")
      .attr("type", "button")
      .attr("class", "source-row")
      .classed("expanded", expanded)
      .attr("aria-expanded", expanded)
      .on("mousemove", (e) => show_tooltip(e, formatSourceTooltip(source, stats, names)))
      .on("mouseleave", hide_tooltip)
      .on("click", () => expandSource(source.key));
    row.append("span").attr("class", "source-rank").text(i + 1);
    row.append("span").attr("class", "source-name").text(names.label(source.key));
    let bar = row.append("span").attr("class", "source-bar")
      .append("span").attr("class", "source-bar-fill")
      .style("width", `${source.share / scaleMax * 100}%`);
    bar.selectAll("span").data(source.networks).join("span")
      .style("flex-grow", (d) => d[1])
      .style("background", (d) => colors.network[d[0]]);
    row.append("span").attr("class", "source-count")
      .text(formatCount(source.addresses))
      .append("span").attr("class", "source-share").text(formatShare(source.share));
    if (expanded) {
      drawSourceDetails(item, source, names);
    }
  }
  if (split.other.sources > 0) {
    let other = section.append("p").attr("class", "source-other");
    other.text(`${formatCount(split.other.sources)} other ${names.nouns} fed `
      + `${formatCount(split.other.addresses)} addresses (${formatShare(split.other.share)}).`);
  }
  let notes = ["An address in several new table slots is counted once per table."];
  if (names.nullNote && stats.sources.some((s) => s.key === null)) {
    notes.push(names.nullNote);
  }
  if (sourceGroupSelect.value == "as" && sourceView.state.asSource == "latest-asmap") {
    notes.push("The node doesn't use an asmap: the AS numbers are looked up in the latest asmap.");
  }
  section.append("p").attr("class", "stats-note source-note").text(notes.join(" "));
}

function expandSource(key) {
  sourceView.expanded = sourceView.expanded === key ? undefined : key;
  hide_tooltip();
  drawSourceView();
  let row = sourcesContainer.select(".source-row.expanded").node();
  if (row) {
    row.focus({ preventScroll: true });
    row.scrollIntoView({ block: "nearest" });
  }
}

// The details of a source below its row: where its addresses are, and a
// button to show them in the tables.
function drawSourceDetails(item, source, names) {
  let details = item.append("div").attr("class", "source-details");
  let list = details.append("dl").attr("class", "source-details-list");
  let add = (term, value) => {
    list.append("dt").text(term);
    list.append("dd").text(value);
  };
  add("addresses", `${formatCount(source.addresses)} (${formatCount(source.new)} new, ${formatCount(source.tried)} tried)`);
  if (sourceGroupSelect.value != "address") {
    add("source addresses", formatCount(source.sources));
  }
  add("networks", source.networks.map(([network, count]) => `${network} ${formatCount(count)}`).join(", "));
  add("address netgroups", formatCount(source.groups));
  add(`largest ${source.topGroups.length == 1 ? "netgroup" : "netgroups"}`,
    source.topGroups.map(([group, count]) => `${group} (${formatCount(count)})`).join(", "));
  details.append("button")
    .attr("type", "button")
    .attr("class", "btn btn-sm btn-outline-primary source-show")
    .text(`Show ${source.addresses == 1 ? "the address" : `the ${formatCount(source.addresses)} addresses`} in the tables`)
    .on("click", () => showSourceInTables(source, names));
}

// Shows the tables with the addresses of the source in full color, and the
// others faded, until the filter is cleared.
function showSourceInTables(source, names) {
  let grouping = sourceGroupSelect.value;
  let sourceKey = sourceKeyFunction(grouping);
  let key = source.key;
  let matches = (entry) => {
    let entryKey = sourceKey(entry);
    return (entryKey === undefined ? null : entryKey) === key;
  };
  // an address can be in several new table slots
  let entries = all_entries(sourceView.state).filter(matches).length;
  setTableFilter({
    label: `${source.addresses == 1 ? "1 address" : `${formatCount(source.addresses)} addresses`}`
      + `${entries != source.addresses ? ` (${formatCount(entries)} entries)` : ""} `
      + names.from(key),
    matches: matches,
  });
  showView("tables");
}

const tableFilter = document.getElementById("table-filter");

function setTableFilter(filter) {
  let state = sourceView.state;
  state.filter = filter;
  tableFilter.hidden = filter === null;
  document.getElementById("table-filter-label").textContent = filter ? filter.label : "";
  draw(false, state);
}

document.getElementById("table-filter-clear").addEventListener("click", () => setTableFilter(null));

function formatSourceTooltip(source, stats, names) {
  let row = (label, value) => `<tr><th scope="row">${label}</th><td>${value}</td></tr>`;
  return `
    <table>
      ${row(escapeHTML(names.noun), escapeHTML(names.label(source.key)))}
      ${row("addresses", `${formatCount(source.addresses)} of ${formatCount(stats.total)} (${formatShare(source.share)})`)}
      ${row("new / tried", `${formatCount(source.new)} / ${formatCount(source.tried)}`)}
      ${sourceGroupSelect.value != "address" ? row("source addresses", formatCount(source.sources)) : ""}
      ${row("networks", source.networks.map(([network, count]) => `${escapeHTML(network)} ${formatCount(count)}`).join(", "))}
      ${row("address netgroups", formatCount(source.groups))}
    </table>
    <p class="tooltip-note">Click to see where its addresses are.</p>`;
}

function formatOtherTooltip(other, names) {
  return `<table>
    <tr><th scope="row">other ${escapeHTML(names.nouns)}</th><td>${formatCount(other.sources)}</td></tr>
    <tr><th scope="row">addresses</th><td>${formatCount(other.addresses)} (${formatShare(other.share)})</td></tr>
  </table>`;
}
