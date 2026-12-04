/** Phaseflow's presentation-only observation timeline. Zero network or observer dependencies. */
const NS = 'http://www.w3.org/2000/svg';
const width = 780, left = 48, right = 752;
const MAX_DATE = 8.64e15;
const maxTraces = 6;
const eventKinds = {
  gap: ['Gap', 'x'],
  round: ['Round', 'diamond'],
  generation: ['Connection', 'square'],
  phase: ['Phase', 'dot'],
  vote: ['Vote', 'tick'],
  other: ['Other', 'dot'],
};
const str = (v) => v == null ? '' : String(v);
export function timelineTime(o) {
  if (!o) return null;
  const t = o.time ?? o.timeMs ?? o.t ?? o.timestamp;
  if ((typeof t !== 'number' && typeof t !== 'string') || (typeof t === 'string' && !t.trim())) return null;
  const asNumber = Number(t);
  const n = Number.isFinite(asNumber) ? asNumber : (typeof t === 'string' ? Date.parse(t) : NaN);
  return Number.isFinite(n) && Math.abs(n) <= MAX_DATE ? n : null;
}
function category(kind) {
  const key = str(kind).trim().toLowerCase().replaceAll('_', '-');
  if (key === 'gap' || key === 'disconnect' || key === 'unavailable') return 'gap';
  if (key === 'round' || key === 'newround' || key === 'round-transition') return 'round';
  if (key === 'generation' || key === 'connection' || key === 'reconnect' || key === 'reset' || key === 'generation-change') return 'generation';
  if (key === 'vote' || key === 'prevote' || key === 'precommit') return 'vote';
  if (key === 'phase' || key === 'step' || key === 'stage' || key === 'commit' || key === 'propose' || key === 'newroundstep') return 'phase';
  return 'other';
}
const ordered = (a) => a.sort((x, y) => x.time - y.time);
function pointValue(p) {
  // Explicit null or a gap always wins over optional aliases.
  const v = Object.hasOwn(p, 'value') ? p.value : p.percent;
  if (p.gap || (typeof v !== 'number' && typeof v !== 'string') || v === '' || (typeof v === 'string' && !v.trim())) return null;
  const n = Number(v);
  // Out-of-range and malformed values are unavailable, not zeros or clipped numbers.
  return Number.isFinite(n) && n >= 0 && n <= 100 ? n : null;
}
export function prepareTimeline(data) {
  const events = Array.isArray(data?.events) ? ordered(data.events.flatMap(e => {
    const time = timelineTime(e);
    return time === null ? [] : [{time, label: str(e.label || e.kind || 'Observation'), kind: category(e.kind), detail: str(e.detail), utc: str(e.utc || e.received)}];
  })) : [];
  const tracks = Array.isArray(data?.tracks) ? data.tracks.slice(0, maxTraces).map((track, i) => {
    const label = str(track?.label || track?.id || `Track ${i + 1}`);
    const points = Array.isArray(track?.points) ? ordered(track.points.flatMap(p => {
      const time = timelineTime(p);
      if (time === null) return [];
      return [{time, value: pointValue(p), breakBefore: !!p.breakBefore, verdict: str(p.verdict), thresholdPercent: pointValue({value:p.thresholdPercent}), detail: str(p.detail), utc: str(p.utc || p.received)}];
    })) : [];
    return {label, candidate: str(track?.candidate), points};
  }) : [];
  let lo = Infinity, hi = -Infinity;
  const add = (t) => { lo = Math.min(lo, t); hi = Math.max(hi, t); };
  for (const e of events) add(e.time);
  for (const track of tracks) for (const p of track.points) add(p.time);
  const domain = lo === Infinity ? null : lo === hi ? [Math.max(-MAX_DATE, lo - 500), Math.min(MAX_DATE, hi + 500)] : [lo, hi];
  return {events, tracks, domain, hiddenTracks: Math.max(0, (data?.tracks?.length || 0) - maxTraces)};
}
export function timelineSteps(points, toX, toY) {
  let previous = null;
  const segments = [];
  for (const p of points) {
    if (p.value === null) { previous = null; continue; }
    if (previous && !p.breakBefore) segments.push([toX(previous.time), toY(previous.value), toX(p.time), toY(p.value)]);
    previous = p;
  }
  return segments;
}
const iso = (p) => p.utc || new Date(p.time).toISOString();
const cut = (value, limit) => value.length > limit ? `${value.slice(0, limit - 1)}…` : value;
function svg(doc, name, attrs = {}, text = '') {
  const el = doc.createElementNS(NS, name);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
  if (text) el.textContent = text;
  return el;
}
function dom(doc, name, cls, text = '') {
  const el = doc.createElement(name);
  if (cls) el.className = cls;
  if (text) el.textContent = text;
  return el;
}
function graphic(doc, model) {
  const {events, tracks, domain} = model;
  const height = 105 + tracks.length * 85;
  const chart = svg(doc, 'svg', {viewBox: `0 0 ${width} ${height}`, class: 'pf-tl-svg', role: 'img', 'aria-label': 'Browser receipt events and cumulative observed voting power by candidate'});
  const x = (time) => left + ((time - domain[0]) / (domain[1] - domain[0])) * (right - left);
  const add = (tag, attrs, text) => { const el = svg(doc, tag, attrs, text); chart.append(el); return el; };
  add('rect', {x: 0, y: 0, width, height, rx: 7, class: 'pf-tl-bg'});
  add('text', {x: left, y: 22, class: 'pf-tl-lane-label'}, 'BROWSER RECEIPT EVENTS');
  add('line', {x1: left, x2: right, y1: 41, y2: 41, class: 'pf-tl-event-rail'});
  // Preserving distinct marks for coincident events is more useful than relying on over-painted dots.
  // Bucket by 5 SVG units (~0.7% of the plotting width); only collision groups are aggregated.
  const bins = new Map(), gapXs = new Set();
  for (const e of events) {
    const px = x(e.time);
    if (e.kind === 'gap' || e.kind === 'generation') gapXs.add(Math.round(px));
    const k = Math.floor((px - left) / 5);
    if (!bins.has(k)) bins.set(k, []);
    bins.get(k).push(e);
  }
  for (const px of gapXs) add('line', {x1: px, x2: px, y1: 51, y2: height - 30, class: 'pf-tl-gap-grid'});
  for (const e of bins.values()) {
    const px = x(e[0].time), py = 41, kind = e.length === 1 ? e[0].kind : 'cluster', marker = eventKinds[kind]?.[1];
    const g = add('g', {class: `pf-tl-event pf-tl-${kind}`, 'data-kind': kind, 'data-count': e.length});
    g.append(svg(doc, 'title', {}, e.length === 1 ? `${iso(e[0])} · ${e[0].label}${e[0].detail ? ' · ' + e[0].detail : ''}` : `${e.length} nearby events · see observation details`));
    if (marker === 'x') g.append(svg(doc, 'path', {d: `M${px - 3} ${py - 3}l6 6m0 -6l-6 6`, class: 'pf-tl-event-line'}));
    else if (marker === 'diamond') g.append(svg(doc, 'path', {d: `M${px} ${py - 4}l4 4l-4 4l-4 -4z`}));
    else if (marker === 'square') g.append(svg(doc, 'rect', {x: px - 3.5, y: py - 3.5, width: 7, height: 7}));
    else if (marker === 'tick') g.append(svg(doc, 'line', {x1: px, x2: px, y1: py - 4, y2: py + 4, class: 'pf-tl-event-line'}));
    else g.append(svg(doc, 'circle', {cx: px, cy: py, r: e.length > 1 ? 4.5 : 3, class: e.length > 1 ? 'pf-tl-cluster-ring' : 'pf-tl-event-dot'}));
  }
  if (!events.length) add('text', {x: left + 8, y: 46, class: 'pf-tl-axis'}, 'No retained receipt events');
  for (const [i, track] of tracks.entries()) {
    const base = 58 + 85 * i, top = base + 26, bottom = top + 38, y = (v) => bottom - (v / 100) * (bottom - top);
    const label = add('text', {x: left, y: base + 14, class: 'pf-tl-lane-label'}, cut(track.label, 54));
    label.append(svg(doc, 'title', {}, track.label));
    if (track.candidate) {
      const name = add('text', {x: right, y: base + 14, 'text-anchor': 'end', class: 'pf-tl-axis'}, cut(track.candidate, 44));
      name.append(svg(doc, 'title', {}, track.candidate));
    }
    for (const v of [0, 50, 100]) {
      add('line', {x1: left, x2: right, y1: y(v), y2: y(v), class: v === 50 ? 'pf-tl-grid-mid' : 'pf-tl-grid'});
      if (v !== 50) add('text', {x: left - 7, y: y(v) + 3, 'text-anchor': 'end', class: 'pf-tl-axis'}, `${v}%`);
    }
    const guide=track.points.find(p=>p.thresholdPercent!==null)?.thresholdPercent;
    if(guide!==undefined){
      const line=add('line',{x1:left,x2:right,y1:y(guide),y2:y(guide),class:'pf-tl-quorum-guide'});
      line.append(svg(doc,'title',{},'Quorum threshold guide (rounded for display); exact voting power in details.'));
    }
    const segments = timelineSteps(track.points, x, y);
    const series = add('g', {class: `pf-tl-series pf-tl-series-${i % 2}`});
    if (segments.length) series.append(svg(doc, 'path', {
      d: segments.map(([a, b, c, d]) => `M${a.toFixed(2)} ${b.toFixed(2)}H${c.toFixed(2)}V${d.toFixed(2)}`).join(''),
      class: 'pf-tl-step', 'data-segment-count': segments.length,
    }));
    let observedCount = 0;
    for (const p of track.points) {
      let marker;
      if (p.value === null) {
        const px = x(p.time), cy = y(50);
        marker = svg(doc, 'path', {d: `M${px - 3} ${cy - 3}l6 6m0 -6l-6 6`, class: 'pf-tl-track-gap'});
      } else {
        observedCount++;
        marker = svg(doc, 'circle', {cx: x(p.time), cy: y(p.value), r: p.verdict && p.verdict!=='fell below' ? 4.5 : 2.8, class: p.verdict && p.verdict!=='fell below' ? 'pf-tl-point pf-tl-quorum-point' : 'pf-tl-point'});
      }
      marker.append(svg(doc, 'title', {}, `${iso(p)} · ${track.label} · ${p.value === null ? 'not observed' : p.value + '% observed'}${p.detail ? ' · ' + p.detail : ''}`));
      series.append(marker);
    }
    if (!observedCount) add('text', {x: left + 8, y: y(50) + 3, class: 'pf-tl-no-observed'}, 'No observed power samples');
  }
  const ticks = 5, showMs = domain[1] - domain[0] < 60000;
  for (let i = 0; i < ticks; i++) {
    const time = domain[0] + (domain[1] - domain[0]) * i / (ticks - 1);
    const px = x(time);
    add('line', {x1: px, x2: px, y1: height - 29, y2: height - 23, class: 'pf-tl-grid'});
    add('text', {x: px, y: height - 10, 'text-anchor': i === 0 ? 'start' : i === ticks - 1 ? 'end' : 'middle', class: 'pf-tl-axis'}, `+${((time-domain[0])/1000).toFixed(showMs?2:0)} s`);
  }
  return chart;
}
function detailTable(doc, model) {
  const {events, tracks} = model;
  const table = dom(doc, 'table', 'pf-tl-detail-table');
  const head = dom(doc, 'thead'), headers = dom(doc, 'tr');
  for (const label of ['Receipt / UTC', 'Observation', 'Detail']) {
    const th = dom(doc, 'th', '', label); th.scope = 'col'; headers.append(th);
  }
  head.append(headers);table.append(head);
  const tbody = dom(doc, 'tbody');
  const rows = events.map(e => [e.time, iso(e), e.label, e.detail || eventKinds[e.kind][0]]);
  for (const t of tracks) for (const p of t.points)
    rows.push([p.time, iso(p), `${t.label}${t.candidate ? ' · ' + t.candidate : ''}`, `${p.value === null ? 'Not observed' : p.value + '% observed'}${p.detail ? ' · ' + p.detail : ''}`]);
  rows.sort((a, b) => b[0] - a[0]);
  for (const row of rows) {
    const tr = dom(doc, 'tr');
    for (const c of row.slice(1)) tr.append(dom(doc, 'td', '', c));
    tbody.append(tr);
  }
  table.append(tbody);
  return table;
}
export function mountTimeline(root) {
  if (!root?.ownerDocument) throw new TypeError('mountTimeline requires a DOM root');
  const doc = root.ownerDocument;
  const layout = dom(doc, 'div', 'pf-tl');
  const scroll = dom(doc, 'div', 'pf-tl-scroll');
  scroll.setAttribute('role', 'region'); scroll.setAttribute('aria-label', 'Responsive timeline chart');
  const empty = dom(doc, 'p', 'pf-tl-empty', 'No retained observations for this view.');
  const legend = dom(doc, 'div', 'pf-tl-legend');
  legend.textContent = '● Observation · ◎ Quorum reached in view · ◇ Round · ■ Connection · × Gap · ◉ Nearby events';
  const note = dom(doc, 'p', 'pf-tl-note', 'Steps connect successive observations only. Breaks indicate an observation gap, not zero votes. Plot time is browser receipt time, not block time.');
  const overflow = dom(doc, 'p', 'pf-tl-overflow');overflow.hidden = true;
  const plot = dom(doc, 'div', 'pf-tl-plot');
  plot.append(empty, scroll);
  const details = dom(doc, 'details', 'pf-tl-details');
  const summary = dom(doc, 'summary', '', 'Observation details');
  const tableWrap = dom(doc, 'div', 'pf-tl-table-wrap');
  const controls=dom(doc,'div','pf-tl-reading');
  const help=dom(doc,'p','pf-tl-note','Rows stay in place while you read. Refresh the table for the selected timeline position.');
  const refresh=dom(doc,'button','','Refresh observation table');
  refresh.type='button';controls.append(help,refresh);
  details.append(summary, controls, tableWrap);
  layout.append(plot, legend, note, overflow, details); root.replaceChildren(layout);
  let model = null;
  let key = '';
  function readTable(){
    tableWrap.replaceChildren(model?.domain ? detailTable(doc, model) :
      dom(doc,'p','', 'No retained detail rows for this view.'));
  }
  function showModel(m) {
    empty.hidden = !!m?.domain; scroll.hidden = !m?.domain;
    scroll.replaceChildren(...(m?.domain?[graphic(doc,m)]:[]));
    overflow.textContent=m?.hiddenTracks?`${m.hiddenTracks} additional tracks not plotted in this view.`:' ';
  }
  details.addEventListener('toggle', () => {
    if(details.open)readTable();
    else tableWrap.replaceChildren();
  });
  refresh.addEventListener('click', readTable);
  showModel(null);
  return {
    update(data) {
      const next = prepareTimeline(data);
      const nextKey = JSON.stringify(next);
      if (key === nextKey) return;
      key = nextKey; model = next;
      showModel(model);
    },
    clear() {
      key = ''; model = null;
      details.open = false;
      showModel(null);
    },
  };
}
