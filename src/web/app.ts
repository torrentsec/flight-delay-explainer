import type { Report, TimelineRow } from '../core/explain';

/* ---------------------------------------------------------------------------
 * Elements
 * ------------------------------------------------------------------------- */
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const main = $<HTMLElement>('main');
const searchView = $<HTMLElement>('search-view');
const resultView = $<HTMLElement>('result-view');
const form = $<HTMLFormElement>('search');
const flightInput = $<HTMLInputElement>('flight');
const flightErrorText = $<HTMLParagraphElement>('flight-error').querySelector('span')!;
const dateInput = $<HTMLInputElement>('date');
const newTimeInput = $<HTMLInputElement>('newTime');
const newTimeDetails = $<HTMLDetailsElement>('new-time-details');
const submit = form.querySelector<HTMLButtonElement>('button[type=submit]')!;
const querySummary = $<HTMLParagraphElement>('query-summary');
const results = $<HTMLDivElement>('results');
const announcer = $<HTMLParagraphElement>('announcer');
const dayRadios = {
  yesterday: $<HTMLInputElement>('day-yesterday'),
  today: $<HTMLInputElement>('day-today'),
  tomorrow: $<HTMLInputElement>('day-tomorrow'),
  other: $<HTMLInputElement>('day-other'),
};

/* ---------------------------------------------------------------------------
 * Formatting
 * ------------------------------------------------------------------------- */
const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const MIN = 60_000;

function hm(iso: string | undefined, tz: string): string {
  if (!iso) return '—';
  return new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
}
const time = (iso: string | undefined, tz: string) => (iso ? `<time datetime="${esc(iso)}">${hm(iso, tz)}</time>` : '—');

function zoneName(iso: string | undefined, tz: string): string {
  if (!iso) return '';
  const part = new Intl.DateTimeFormat('en-GB', { timeZone: tz, timeZoneName: 'short' }).formatToParts(new Date(iso)).find((p) => p.type === 'timeZoneName');
  return part?.value ?? '';
}

/** "+1" when a local time falls on a later calendar day than the reference. */
function dayShift(iso: string | undefined, ref: string | undefined, tz: string): string {
  if (!iso || !ref) return '';
  const d = (x: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(x));
  const diff = Math.round((Date.parse(d(iso)) - Date.parse(d(ref))) / 86_400_000);
  if (!diff) return '';
  const label = `${diff > 0 ? '+' : ''}${diff}`;
  return `<sup class="day" aria-label="${diff > 0 ? 'next day' : 'previous day'}">${label}</sup>`;
}

function dur(min: number | undefined): string {
  if (min === undefined) return '—';
  const m = Math.abs(Math.round(min));
  const h = Math.floor(m / 60);
  const r = m % 60;
  const s = h ? (r ? `${h}h ${r}m` : `${h}h`) : `${r}m`;
  return min < 0 ? `−${s}` : s;
}

function longDate(ymd: string): string {
  return new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${ymd}T12:00:00Z`));
}

/** Natural frequencies are understood better than percentages (Gigerenzer & Hoffrage, 1995). */
function inHundred(p: number): string {
  if (p < 0.01) return 'less than 1 in 100';
  if (p > 0.99) return 'more than 99 in 100';
  return `about ${Math.round(p * 100)} in 100`;
}
function likelihood(p: number): string {
  if (p < 0.1) return 'Very unlikely';
  if (p < 0.3) return 'Unlikely';
  if (p < 0.6) return 'About even';
  if (p < 0.85) return 'Likely';
  return 'Very likely';
}
const minutesBetween = (a?: string, b?: string) => (a && b ? (Date.parse(b) - Date.parse(a)) / MIN : undefined);
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/* ---------------------------------------------------------------------------
 * Icons (inline, decorative)
 * ------------------------------------------------------------------------- */
const icon = {
  arrow: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
  back: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M12.7 4.3 7 10l5.7 5.7 1.4-1.4L9.8 10l4.3-4.3z"/></svg>',
  chevron: '<svg class="go" viewBox="0 0 20 20" aria-hidden="true"><path d="M7.3 4.3 13 10l-5.7 5.7-1.4-1.4L10.2 10 5.9 5.7z"/></svg>',
  why: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
  clock: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  money: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="6" width="18" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/><path d="M7 9.5v5M17 9.5v5"/></svg>',
  alert: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 2 20h20L12 3Z"/><path d="M12 10v4M12 17h.01"/></svg>',
  info: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 2a8 8 0 1 0 0 16 8 8 0 0 0 0-16Zm-.9 4h1.8v1.8H9.1zm0 3.4h1.8V14H9.1z"/></svg>',
  food: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3v8M5 3v5a2 2 0 0 0 4 0V3M7 11v10M17 3c-2 1-3 3.5-3 7h3v11"/></svg>',
  search: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
  offline: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 8.5a15 15 0 0 1 20 0M5 12a10 10 0 0 1 14 0M8.5 15.5a5 5 0 0 1 7 0M12 19h.01"/><path d="m3 3 18 18"/></svg>',
};

/* ---------------------------------------------------------------------------
 * Quantile dotplot
 * ------------------------------------------------------------------------- */
interface DotplotOpts {
  values: number[];
  rule?: { at: number; label: string };
  /** Class per dot: e.g. "hit" if the outcome is good for the traveller. */
  classify: (v: number) => string;
  tick: (v: number) => string;
  tickSteps: number[];
  label: string;
}

function dotplot(o: DotplotOpts): string {
  const all = o.rule ? [...o.values, o.rule.at] : o.values;
  let lo = Math.min(...all);
  let hi = Math.max(...all);
  const pad = Math.max((hi - lo) * 0.08, o.tickSteps[0]!);
  lo -= pad;
  hi += pad;
  const span = hi - lo;
  const BINS = 18;
  const bin = span / BINS;
  const stacks = new Map<number, number>();
  const pos = (v: number) => ((v - lo) / span) * 100;
  const dots = o.values
    .map((v) => {
      const b = Math.min(BINS - 1, Math.floor((v - lo) / bin));
      const row = stacks.get(b) ?? 0;
      stacks.set(b, row + 1);
      const center = lo + (b + 0.5) * bin;
      return `<span class="dotplot-dot ${o.classify(v)}" style="left:${pos(center).toFixed(2)}%;--row:${row}"></span>`;
    })
    .join('');
  const rows = Math.max(...stacks.values());
  const step = o.tickSteps.find((s) => span / s <= 5) ?? o.tickSteps.at(-1)!;
  const ticks: string[] = [];
  for (let t = Math.ceil(lo / step) * step; t <= hi; t += step) {
    ticks.push(`<span class="dotplot-tick" style="left:${pos(t).toFixed(2)}%">${esc(o.tick(t))}</span>`);
  }
  const rule = o.rule
    ? `<div class="dotplot-rule" data-side="${pos(o.rule.at) > 60 ? 'left' : 'right'}" style="left:${pos(o.rule.at).toFixed(2)}%"><span>${esc(o.rule.label)}</span></div>`
    : '';
  return `<div class="dotplot" role="img" aria-label="${esc(o.label)}">
    <div class="dotplot-plot" style="--rows:${rows}">${rule}${dots}<div class="dotplot-axis"></div>${ticks.join('')}</div>
  </div>`;
}

/* ---------------------------------------------------------------------------
 * Report sections
 * ------------------------------------------------------------------------- */
type Flight = NonNullable<Report['flight']>;

function expectedOut(r: Report): string | undefined {
  const d = r.departure;
  return d?.method === 'departed' ? d.departure?.p50 : (d?.departure?.p50 ?? r.flight?.newOut);
}

function hero(r: Report, f: Flight): string {
  const tz = f.originTz;
  const d = r.departure;
  const exp = expectedOut(r);
  const delay = minutesBetween(f.scheduledOut, d?.method === 'departed' ? d.departure?.p50 : (f.newOut ?? exp));
  const pill = f.cancelled
    ? '<span class="pill tone-bad">Cancelled</span>'
    : d?.method === 'departed'
      ? `<span class="pill ${delay !== undefined && delay >= 15 ? 'tone-bad' : 'tone-good'}">Departed${delay !== undefined && delay >= 15 ? ` ${dur(delay)} late` : ''}</span>`
      : delay !== undefined && delay >= 15
        ? `<span class="pill tone-bad">Delayed ${dur(delay)}</span>`
        : '<span class="pill tone-good">On time</span>';

  const cells: string[] = [];
  const late = delay !== undefined && delay >= 15;
  cells.push(`<div class="${late ? 'was' : ''}"><dt>Scheduled</dt><dd>${time(f.scheduledOut, tz)}</dd></div>`);
  if (d?.method === 'departed') {
    cells.push(`<div class="ours"><dt>Left the gate</dt><dd>${time(d.departure?.p50, tz)}</dd></div>`);
  } else {
    if (f.newOut) cells.push(`<div><dt>${f.newOutFrom === 'you' ? 'You were told' : 'Airline says'}</dt><dd>${time(f.newOut, tz)}</dd></div>`);
    if (d?.method === 'monte-carlo' && d.departure) {
      cells.push(`<div class="ours"><dt>We expect</dt><dd>${time(d.departure.p50, tz)}</dd><dd class="sub">${hm(d.departure.p10, tz)}–${hm(d.departure.p90, tz)}</dd></div>`);
    }
  }
  const aircraft = [f.aircraftType, f.registration].filter(Boolean).join(' ');
  return `<header class="panel hero">
    ${aircraft ? `<p class="eyebrow">Aircraft ${esc(aircraft)}</p>` : ''}
    <h1 class="route" tabindex="-1" id="result-title">
      <span>${esc(f.origin)}</span>${icon.arrow}<span>${esc(f.destination)}</span>
      <span class="visually-hidden">, flight ${esc(f.identIata ?? f.ident)}</span>
    </h1>
    ${pill}
    <dl class="times-hero">${cells.join('')}</dl>
    <p class="tz-note">Departure times are local to ${esc(f.origin)} (${esc(zoneName(f.scheduledOut, tz))}).</p>
  </header>`;
}

function notices(r: Report): string {
  if (!r.warnings.length) return '';
  return `<div class="notice" role="note">${icon.info}<div>${r.warnings.map((w) => `<p>${esc(w)}</p>`).join('')}</div></div>`;
}

type View = 'why' | 'when' | 'money';
const VIEWS: View[] = ['why', 'when', 'money'];
interface Answer { view: View; q: string; a: string; d: string; tone: string; icon: string }

function whyAnswer(r: Report): Answer | undefined {
  const c = r.cause;
  if (!c) return undefined;
  const conf = c.origin?.confidence ?? c.confidence;
  const labels: Record<string, [string, string]> = {
    'knock-on': ['Late incoming plane', 'tone-warn'],
    aircraft: ['Aircraft, crew or ground issue', 'tone-warn'],
    airport: ['Airport-wide disruption', 'tone-warn'],
    weather: ['Weather', 'tone-warn'],
    unknown: ['Unclear from public data', 'tone-neutral'],
    none: ['No significant delay', 'tone-good'],
  };
  const [a, tone] = labels[c.kind] ?? ['Unclear', 'tone-neutral'];
  const d =
    c.kind === 'knock-on' && c.origin
      ? `It started on ${c.origin.ident}${c.origin.airport ? ` at ${c.origin.airport}` : ''}. ${cap(conf)} confidence.`
      : c.kind === 'none'
        ? 'The flight is close to schedule.'
        : `${cap(conf)} confidence.`;
  return { view: 'why', q: 'Why is it late?', a, d, tone, icon: icon.why };
}

function whenAnswer(r: Report, f: Flight): Answer | undefined {
  const d = r.departure;
  const tz = f.originTz;
  if (!d) return undefined;
  if (d.method === 'departed') return { view: 'when', q: 'Has it left?', a: `Left at ${hm(d.departure?.p50, tz)}`, d: 'It has pushed back from the gate.', tone: 'tone-good', icon: icon.clock };
  if (d.method === 'insufficient') return { view: 'when', q: 'When will it leave?', a: "Can't tell yet", d: 'Not enough recent history to estimate.', tone: 'tone-neutral', icon: icon.clock };
  if (f.newOut && d.pDepartByNewTime !== undefined) {
    const p = d.pDepartByNewTime;
    return {
      view: 'when',
      q: `Will ${hm(f.newOut, tz)} hold?`,
      a: likelihood(p),
      d: `${cap(inHundred(p))} chance. Expect about ${hm(d.departure?.p50, tz)}.`,
      tone: p >= 0.6 ? 'tone-good' : p >= 0.3 ? 'tone-warn' : 'tone-bad',
      icon: icon.clock,
    };
  }
  return { view: 'when', q: 'When will it leave?', a: `About ${hm(d.departure?.p50, tz)}`, d: `Probably between ${hm(d.departure?.p10, tz)} and ${hm(d.departure?.p90, tz)}.`, tone: 'tone-neutral', icon: icon.clock };
}

function moneyAnswer(r: Report): Answer | undefined {
  const c = r.compensation;
  if (!c) return undefined;
  const applicable = c.schemes.filter((s) => s.applies);
  if (!applicable.length) return { view: 'money', q: 'Am I owed compensation?', a: 'Not covered', d: "UK261 and EU261 don't apply to this flight.", tone: 'tone-neutral', icon: icon.money };
  const p = c.pArrival3h;
  if (p === undefined) return { view: 'money', q: 'Am I owed compensation?', a: 'Too early to say', d: "We can't estimate the arrival delay yet.", tone: 'tone-neutral', icon: icon.money };
  const top = Math.max(...applicable.map((s) => s.amount ?? 0));
  const cur = applicable[0]!.currency === 'GBP' ? '£' : '€';
  const a = p < 0.1 ? 'Probably not' : p < 0.4 ? 'Unlikely' : p < 0.7 ? 'Possibly' : 'Probably';
  return {
    view: 'money',
    q: 'Am I owed compensation?',
    a,
    d: `${cap(inHundred(p))} chance of arriving 3+ hours late${top ? `, worth up to ${cur}${top}` : ''}.`,
    tone: p >= 0.7 ? 'tone-good' : p >= 0.4 ? 'tone-warn' : 'tone-neutral',
    icon: icon.money,
  };
}

function answerList(r: Report, f: Flight): Answer[] {
  return [whyAnswer(r), whenAnswer(r, f), moneyAnswer(r)].filter((x): x is Answer => !!x);
}

function answers(list: Answer[], q: Query): string {
  if (!list.length) return '';
  return `<nav class="answers" aria-label="Answers. Choose one for the detail"><ul class="answers-list">${list
    .map(
      (x) => `<li><a class="answer ${x.tone}" href="${hashFor(q, x.view)}" data-view="${x.view}">
        <span class="icon">${x.icon}</span>
        <span class="q">${esc(x.q)}</span>
        <span class="a">${esc(x.a)}</span>
        <span class="d">${esc(x.d)}</span>
        ${icon.chevron}
      </a></li>`,
    )
    .join('')}</ul></nav>`;
}

function whenSection(r: Report, f: Flight): string {
  const d = r.departure;
  if (!d) return '';
  const tz = f.originTz;
  let body = '';
  if (d.method === 'departed') {
    body = `<p class="big-answer">It left the gate at ${time(d.departure?.p50, tz)}.</p>`;
  } else if (d.method === 'insufficient') {
    body = `<p class="big-answer">There isn't enough recent history to estimate a departure time.</p>`;
  } else {
    const p = d.pDepartByNewTime;
    const newOut = f.newOut ? Date.parse(f.newOut) : undefined;
    if (f.newOut && p !== undefined) {
      const tone = p >= 0.6 ? 'tone-good' : p >= 0.3 ? 'tone-warn' : 'tone-bad';
      body += `<p class="big-answer ${tone}">${likelihood(p)}: ${inHundred(p)} chance it leaves by ${hm(f.newOut, tz)}.</p>
        <p>Our best estimate is <strong>${time(d.departure?.p50, tz)}</strong>.</p>`;
    } else {
      body += `<p class="big-answer">Most likely around ${time(d.departure?.p50, tz)}.</p>`;
    }
    if (d.departureDots?.length) {
      const values = d.departureDots.map((x) => Date.parse(x));
      const hits = newOut !== undefined ? values.filter((v) => v <= newOut + MIN / 2).length : 0;
      body += dotplot({
        values,
        rule: newOut !== undefined ? { at: newOut, label: `${f.newOutFrom === 'you' ? 'Your time' : 'Airline'} ${hm(f.newOut, tz)}` } : undefined,
        classify: (v) => (newOut === undefined ? '' : v <= newOut + MIN / 2 ? 'hit' : 'miss'),
        tick: (v) => hm(new Date(v).toISOString(), tz),
        tickSteps: [5, 10, 15, 30, 60, 120, 240].map((m) => m * MIN),
        label:
          newOut !== undefined
            ? `Chart of 20 equally likely departure times. ${hits} of 20 are at or before ${hm(f.newOut, tz)}. The middle one is ${hm(d.departure?.p50, tz)}.`
            : `Chart of 20 equally likely departure times, from ${hm(d.departureDots[0], tz)} to ${hm(d.departureDots.at(-1), tz)}.`,
      });
      body += `<div class="legend">${
        newOut !== undefined ? '<span><i class="hit"></i>Leaves on time</span><span><i class="miss"></i>Leaves later</span>' : '<span><i class="all"></i>Likely departure</span>'
      }<span>Each dot is a 1-in-20 chance</span></div>`;
    }
    body += `<dl class="facts">
      <dt>Most likely</dt><dd>${time(d.departure?.p50, tz)}</dd>
      <dt>8 in 10 chance</dt><dd>${time(d.departure?.p10, tz)}–${time(d.departure?.p90, tz)}</dd>
      ${d.inboundArrival ? `<dt>Plane at the gate</dt><dd>${time(d.inboundArrival.p50, tz)} <span class="muted">(${hm(d.inboundArrival.p10, tz)}–${hm(d.inboundArrival.p90, tz)})</span></dd>` : ''}
    </dl>`;
    if (d.turnTooShort) {
      body += `<div class="callout tone-bad">${icon.alert}<p>The airline's time leaves only <strong>${dur(d.requiredTurnMin)}</strong> to turn the plane around. Recently it has never taken less than ${dur(d.shortestTurnSeenMin)}.</p></div>`;
    }
  }
  if (d.arrival) {
    body += `<h2 class="sub">Arrival in ${esc(f.destination)}</h2>
      <dl class="facts">
        <dt>Most likely</dt><dd>${time(d.arrival.p50, f.destinationTz)}${dayShift(d.arrival.p50, f.scheduledOut, f.destinationTz)} <span class="muted">${esc(zoneName(d.arrival.p50, f.destinationTz))}</span></dd>
        <dt>8 in 10 chance</dt><dd>${time(d.arrival.p10, f.destinationTz)}–${time(d.arrival.p90, f.destinationTz)}</dd>
        ${d.arrivalDelayMin ? `<dt>Arrival delay</dt><dd>${dur(d.arrivalDelayMin.p50)} <span class="muted">(${dur(d.arrivalDelayMin.p10)}–${dur(d.arrivalDelayMin.p90)})</span></dd>` : ''}
      </dl>`;
  }
  return `<section class="panel section detail" id="when" aria-labelledby="when-title" hidden>
    <div class="section-head"><h1 id="when-title" tabindex="-1">When will it leave?</h1></div>${body}
  </section>`;
}

function legItem(row: TimelineRow, prev: TimelineRow | undefined): string {
  const cls = ['leg', row.isSource ? 'is-source' : '', row.isTarget ? 'is-target' : ''].join(' ');
  const tag = row.isSource ? '<span class="pill tone-bad">Delay started here</span>' : row.isTarget ? '<span class="pill">Your flight</span>' : '';
  const delta = (m: number | undefined) =>
    m === undefined ? '' : m >= 15 ? `<span class="delta late">+${dur(m)}</span>` : m <= -5 ? `<span class="delta early">${dur(-m)} early</span>` : '<span class="delta ontime">On time</span>';
  const line = (sched: string | undefined, actual: string | undefined, q: TimelineRow['outQuality'], tz: string, delay: number | undefined, verb: [string, string]) => {
    const changed = actual && sched && Math.abs(Date.parse(actual) - Date.parse(sched)) >= MIN;
    const what = q === 'actual' ? verb[0] : q === 'estimated' ? verb[1] : 'No data';
    if (!actual) return `<span>${time(sched, tz)}</span><span class="muted">${what}</span>`;
    return `${changed ? `<s aria-label="scheduled ${hm(sched, tz)}">${hm(sched, tz)}</s>` : ''}<span class="${q === 'estimated' ? 'est' : ''}">${what} ${time(actual, tz)}${dayShift(actual, sched, tz)}</span>${delta(delay)}`;
  };
  let ground = '';
  if (prev && row.groundMin !== undefined) {
    const extra = row.plannedGroundMin !== undefined ? row.groundMin - row.plannedGroundMin : undefined;
    ground = `<p class="ground">${dur(row.groundMin)} on the ground at ${esc(prev.to)}${
      row.plannedGroundMin !== undefined ? ` (planned ${dur(row.plannedGroundMin)})` : ''
    }${extra !== undefined && extra >= 30 ? `, <strong>${dur(extra)} longer than planned</strong>` : ''}</p>`;
  }
  return `<li class="${cls}">
    ${ground}
    <div class="leg-card">
      <div class="leg-head"><span>${esc(row.ident)}</span><span class="muted">${esc(row.from)} → ${esc(row.to)}</span>${tag}</div>
      <dl class="leg-rows">
        <dt>Departure</dt><dd>${line(row.scheduledOut, row.out, row.outQuality, row.fromTz, row.departureDelayMin, ['Left', 'Expected'])}</dd>
        <dt>Arrival</dt><dd>${line(row.scheduledIn, row.in, row.inQuality, row.toTz, row.arrivalDelayMin, ['Landed', 'Expected'])}</dd>
      </dl>
      ${row.timesFrom ? `<p class="small muted">Times from ${esc(row.timesFrom)} (ADS-B)</p>` : ''}
    </div>
  </li>`;
}

function whySection(r: Report): string {
  const c = r.cause;
  if (!c && !r.timeline.length) return '';
  const conf = c ? (c.origin?.confidence ?? c.confidence) : undefined;
  const meter = conf
    ? `<span class="confidence" data-level="${esc(conf)}"><span class="bars" aria-hidden="true"><i></i><i></i><i></i></span>${esc(cap(conf))} confidence</span>`
    : '';
  let body = '';
  if (c) {
    body += `<p class="big-answer">${esc(c.headline)}.</p><p>${esc(c.reason)}</p>`;
    if (c.origin?.weather?.length) body += `<p class="muted">Weather reported: ${esc(c.origin.weather.join(', '))}.</p>`;
  }
  if (r.timeline.length) {
    body += `<h2 class="sub">Your plane's day</h2><p class="small muted">Times are local to each airport.</p><ol class="legs">${r.timeline
      .map((row, i) => legItem(row, r.timeline[i - 1]))
      .join('')}</ol>`;
  }
  body += `<p class="small muted">This is worked out from public data. Airlines rarely publish the real reason.</p>`;
  return `<section class="panel section detail" id="why" aria-labelledby="why-title" hidden>
    <div class="section-head"><h1 id="why-title" tabindex="-1">Why it's late</h1>${meter}</div>${body}
  </section>`;
}

function moneySection(r: Report, f: Flight): string {
  const c = r.compensation;
  if (!c) return '';
  const d = r.departure;
  const tz = f.originTz;
  const applicable = c.schemes.filter((s) => s.applies);
  const money = (n: number | undefined, cur: string) => (n === undefined ? '' : cur === 'GBP' ? `£${n}` : `€${n}`);
  const p3 = c.pArrival3h;
  let body: string;
  if (applicable.length && p3 !== undefined) {
    const word = p3 < 0.1 ? 'Probably not' : p3 < 0.4 ? 'Unlikely' : p3 < 0.7 ? 'Possibly' : 'Probably';
    body = `<p class="big-answer">${word}.</p><p>There's ${inHundred(p3)} chance you arrive 3 or more hours late, which is when compensation starts.</p>`;
  } else {
    body = `<p class="big-answer">${esc(c.verdict)}</p>`;
  }

  if (applicable.length && d?.arrivalDelayDots?.length) {
    const over = d.arrivalDelayDots.filter((m) => m >= 180).length;
    body += dotplot({
      values: d.arrivalDelayDots,
      rule: { at: 180, label: '3 hours late' },
      classify: (m) => (m >= 180 ? 'over' : 'miss'),
      tick: (m) => (m <= 0 ? 'on time' : `+${dur(m).replace(' ', '')}`),
      tickSteps: [15, 30, 60, 120, 240],
      label: `Chart of 20 equally likely arrival delays. ${over} of 20 reach 3 hours.`,
    });
    body += `<div class="legend"><span><i class="over"></i>3 hours or more late</span><span><i class="miss"></i>Less than 3 hours</span><span>Each dot is a 1-in-20 chance</span></div>`;
  }
  if (applicable.length && d?.departureFor3h && d.method === 'monte-carlo' && (c.pArrival3h ?? 1) < 0.5) {
    body += `<div class="callout">${icon.clock}<p>Compensation only becomes likely if departure slips past about <strong>${time(d.departureFor3h, tz)}</strong>.</p></div>`;
  }
  body += `<ul class="schemes">${c.schemes
    .map(
      (s) => `<li class="scheme">
        <span class="scheme-name">${esc(s.scheme)}</span>
        <span class="pill ${s.applies ? 'tone-good' : 'tone-neutral'}">${s.applies ? 'Covers this flight' : "Doesn't apply"}</span>
        ${
          s.applies && s.amount
            ? `<span class="scheme-amount">${s.reducedAmount ? `${money(s.reducedAmount, s.currency)} at 3–4 hours late, ${money(s.amount, s.currency)} at 4+ hours` : `${money(s.amount, s.currency)} at 3+ hours late`}</span>`
            : ''
        }
        <span class="scheme-detail">${esc(s.why)}</span>
      </li>`,
    )
    .join('')}</ul>`;
  if (applicable.length) {
    body += `<h2 class="sub">Meals and drinks</h2>
      <div class="callout ${c.care.likely ? 'tone-good' : ''}">${icon.food}<div>
        <p>From <strong>${time(c.care.dueFrom, tz)}</strong> the airline must give you meals and drinks${c.care.likely ? ', and that looks likely' : ''}.</p>
        <p class="small muted">${esc(c.care.text)}</p>
      </div></div>
      ${c.hotel ? `<p class="small muted" style="margin-block-start:var(--s3)">${esc(c.hotel)}</p>` : ''}`;
  }
  body += `<details class="disclosure" style="margin-block:var(--s4) 0"><summary>Extraordinary circumstances</summary><p>${esc(c.extraordinary)}</p></details>
    <p class="small muted">${esc(c.disclaimer)}</p>`;
  return `<section class="panel section detail" id="money" aria-labelledby="money-title" hidden>
    <div class="section-head"><h1 id="money-title" tabindex="-1">Compensation</h1></div>${body}
  </section>`;
}

function methodSection(r: Report): string {
  const d = r.departure;
  const parts: string[] = [];
  if (d && d.method === 'monte-carlo') {
    parts.push(`<p>We simulated the rest of the plane's day ${d.draws.toLocaleString('en-GB')} times, using ${d.history.turnarounds} recent turnarounds, ${d.history.inboundTrips} recent inbound trips and ${d.history.blocks} recent flight times on this route.</p>`);
  }
  if (d?.notes.length) parts.push(`<ul>${d.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>`);
  if (r.gaps.length) parts.push(`<h2 class="sub">What we couldn't check</h2><ul>${r.gaps.map((g) => `<li>${esc(g)}</li>`).join('')}</ul>`);
  parts.push(`<h2 class="sub">Sources</h2>${
    r.sources.length
      ? `<ul class="source-list">${r.sources
          .map(
            (s) => `<li><strong>${esc(s.source)}</strong><span class="muted">${esc(s.what)} · ${s.fromCache ? 'cached' : 'fetched'} ${esc(
              new Date(s.fetchedAt).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' }),
            )}</span>${s.stale ? '<span class="delta late">Stale: the source failed</span>' : ''}${s.error && !s.stale ? `<span class="delta late">Failed: ${esc(s.error)}</span>` : ''}</li>`,
          )
          .join('')}</ul>`
      : '<p class="muted">Recorded example data.</p>'
  }`);
  parts.push(`<p class="small muted" style="margin-block-start:var(--s4)">Worked out ${esc(new Date(r.generatedAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }))}.</p>`);
  return `<section class="panel section summary-only">
    <details class="disclosure method" style="margin:0"><summary>How we worked this out</summary>${parts.join('')}</details>
  </section>`;
}

/**
 * The result has two levels. The summary shows the flight and one tile per question. Each tile opens
 * that question's section on its own (the deep dive), so no detail appears twice on screen.
 */
function render(r: Report, q: Query): string {
  const f = r.flight!;
  const list = answerList(r, f);
  const pager = (view: View) => {
    const others = list.filter((x) => x.view !== view);
    return `<nav class="detail-nav" aria-label="More answers" data-for="${view}" hidden>
      <a class="detail-back" href="${hashFor(q)}">${icon.back}<span>All answers</span></a>
      ${others.length ? `<ul class="detail-others">${others.map((x) => `<li><a href="${hashFor(q, x.view)}" data-view="${x.view}"><span class="q">${esc(x.q)}</span> <span class="a ${x.tone}">${esc(x.a)}</span></a></li>`).join('')}</ul>` : ''}
    </nav>`;
  };
  return `<article class="result reveal" aria-labelledby="result-title">
    <div class="summary-only">${hero(r, f)}</div>
    <a class="detail-back detail-top" href="${hashFor(q)}" hidden>${icon.back}<span>All answers</span></a>
    <div class="summary-only">${answers(list, q)}</div>
    ${notices(r)}
    ${whySection(r)}${whenSection(r, f)}${moneySection(r, f)}
    ${VIEWS.map(pager).join('')}
    ${methodSection(r)}
  </article>`;
}

/** Shows the summary (no view) or one question's section. */
function applyView(view: View | undefined) {
  const article = results.querySelector<HTMLElement>('article.result');
  if (!article) return;
  const target = view && article.querySelector<HTMLElement>(`#${view}`) ? view : undefined;
  if (target) article.dataset.view = target;
  else delete article.dataset.view;
  article.querySelectorAll<HTMLElement>('.summary-only').forEach((el) => (el.hidden = !!target));
  article.querySelectorAll<HTMLElement>('.detail-top').forEach((el) => (el.hidden = !target));
  article.querySelectorAll<HTMLElement>('.detail').forEach((el) => (el.hidden = el.id !== target));
  article.querySelectorAll<HTMLElement>('.detail-nav').forEach((el) => (el.hidden = el.dataset.for !== target));
}

/** Moves focus to the right place after switching views. */
function focusView(view: View | undefined, from: View | undefined) {
  if (view) {
    window.scrollTo({ top: 0 });
    const h = results.querySelector<HTMLElement>(`#${view}-title`);
    h?.focus({ preventScroll: true });
    announce(h?.textContent ?? '');
  } else if (from) {
    // Back on the summary: return to the tile the reader came from.
    const tile = results.querySelector<HTMLElement>(`.answer[data-view="${from}"]`);
    tile?.focus({ preventScroll: true });
    tile?.scrollIntoView({ block: 'nearest' });
  } else {
    results.querySelector<HTMLElement>('#result-title')?.focus({ preventScroll: true });
  }
}

/* ---------------------------------------------------------------------------
 * States
 * ------------------------------------------------------------------------- */
const skeleton = (flight: string) => `<div class="skeleton" aria-hidden="true">
  <div class="panel"><div class="sk sk-line" style="width:40%"></div><div class="sk sk-title" style="margin-block:var(--s3)"></div>
    <div class="sk-row"><div class="sk sk-block"></div><div class="sk sk-block"></div><div class="sk sk-block"></div></div></div>
  <div class="sk sk-block" style="height:6rem"></div>
  <div class="sk sk-block" style="height:12rem"></div>
</div>
<p class="loading-text">Looking up ${esc(flight)} and the plane's earlier flights…</p>`;

function stateCard(o: { icon: string; title: string; text: string; list?: string[]; retry?: boolean }): string {
  return `<section class="panel state" aria-labelledby="result-title">
    <span class="state-icon">${o.icon}</span>
    <h1 id="result-title" tabindex="-1">${esc(o.title)}</h1>
    <p>${esc(o.text)}</p>
    ${o.list?.length ? `<ul>${o.list.map((g) => `<li>${esc(g)}</li>`).join('')}</ul>` : ''}
    <div class="state-actions">
      ${o.retry ? '<button type="button" class="button button-primary" data-action="retry">Try again</button>' : ''}
      <button type="button" class="button ${o.retry ? 'button-quiet' : 'button-primary'}" data-action="edit">Change flight</button>
    </div>
  </section>`;
}

/* ---------------------------------------------------------------------------
 * View switching (element-scoped view transition where supported)
 * ------------------------------------------------------------------------- */
type ScopedVT = { startViewTransition?: (cb: () => void) => { ready: Promise<void>; updateCallbackDone: Promise<void> } };
/** Resolves once the DOM update has been applied, so focus can move to the new content. */
function transition(update: () => void): Promise<void> {
  const el = main as unknown as ScopedVT;
  if (typeof el.startViewTransition !== 'function' || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    update();
    return Promise.resolve();
  }
  const t = el.startViewTransition(update);
  t.ready.catch(() => {});
  return t.updateCallbackDone.catch(() => update());
}

function setView(view: 'search' | 'result') {
  document.body.dataset.view = view;
  searchView.hidden = view !== 'search';
  resultView.hidden = view !== 'result';
}

function announce(text: string) {
  announcer.textContent = '';
  setTimeout(() => (announcer.textContent = text), 50);
}

/* ---------------------------------------------------------------------------
 * Dates
 * ------------------------------------------------------------------------- */
const ymd = (d: Date) => new Intl.DateTimeFormat('en-CA').format(d);
function relativeDay(offset: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return ymd(d);
}
function selectDate(date: string) {
  const map: [HTMLInputElement, number][] = [[dayRadios.yesterday, -1], [dayRadios.today, 0], [dayRadios.tomorrow, 1]];
  const match = map.find(([, o]) => relativeDay(o) === date);
  if (match) match[0].checked = true;
  else dayRadios.other.checked = true;
  dateInput.value = date;
}
function chosenDate(): string {
  if (dayRadios.yesterday.checked) return relativeDay(-1);
  if (dayRadios.tomorrow.checked) return relativeDay(1);
  if (dayRadios.other.checked && dateInput.value) return dateInput.value;
  return relativeDay(0);
}

/* ---------------------------------------------------------------------------
 * Loading a result
 * ------------------------------------------------------------------------- */
interface Query { flight: string; date: string; newTime?: string; demo: boolean; view?: View }

function hashFor(q: Query, view?: View): string {
  const p = new URLSearchParams();
  if (q.newTime) p.set('new', q.newTime);
  if (q.demo) p.set('demo', '1');
  if (view) p.set('view', view);
  const s = p.toString().replace('%3A', ':');
  return `#${q.flight}/${q.date}${s ? `?${s}` : ''}`;
}

/** Identifies a lookup, ignoring which view of it is showing. */
const lookupKey = (q: Query) => [q.flight, q.date, q.newTime ?? '', q.demo].join('|');

function parseHash(): Query | undefined {
  const m = location.hash.match(/^#([A-Za-z0-9]+)\/(\d{4}-\d{2}-\d{2})(?:\?(.*))?$/);
  if (!m) return undefined;
  const q = new URLSearchParams(m[3] ?? '');
  const view = q.get('view') as View | null;
  return {
    flight: m[1]!.toUpperCase(),
    date: m[2]!,
    newTime: q.get('new') ?? undefined,
    demo: q.get('demo') === '1',
    view: view && VIEWS.includes(view) ? view : undefined,
  };
}

let inflight: AbortController | undefined;
/** The lookup whose result is on screen, so switching views doesn't fetch it again. */
let shownKey: string | undefined;

async function load() {
  const q = parseHash();
  if (!q) {
    transition(() => setView('search'));
    return;
  }
  const current = results.querySelector<HTMLElement>('article.result');
  if (shownKey === lookupKey(q) && current) {
    const from = current.dataset.view as View | undefined;
    await transition(() => {
      setView('result');
      applyView(q.view);
    });
    focusView(q.view, from);
    return;
  }
  shownKey = undefined;
  flightInput.value = q.flight;
  selectDate(q.date);
  newTimeInput.value = q.newTime ?? '';
  if (q.newTime) newTimeDetails.open = true;
  querySummary.innerHTML = `${esc(q.flight)}<span class="sep" aria-hidden="true">·</span>${esc(longDate(q.date))}${
    q.newTime ? `<span class="sep" aria-hidden="true">·</span>new time ${esc(q.newTime)}` : ''
  }${q.demo ? '<span class="sep" aria-hidden="true">·</span>example' : ''}`;

  const params = new URLSearchParams({ flight: q.flight, date: q.date });
  if (q.newTime) params.set('newTime', q.newTime);
  if (q.demo) params.set('demo', '1');

  inflight?.abort();
  const ctrl = (inflight = new AbortController());
  transition(() => {
    setView('result');
    results.setAttribute('aria-busy', 'true');
    results.innerHTML = skeleton(q.flight);
  });
  window.scrollTo({ top: 0 });
  announce(`Looking up ${q.flight}.`);
  submit.setAttribute('aria-disabled', 'true');

  let html: string;
  let message: string;
  try {
    const res = await fetch(`/api/explain?${params}`, { signal: ctrl.signal });
    if (res.status === 401) {
      location.href = `/login?next=${encodeURIComponent('/' + location.hash)}`;
      return;
    }
    const body = (await res.json()) as Report | { error: string };
    if ('error' in body) {
      html = stateCard({ icon: icon.alert, title: "Something didn't work", text: body.error, retry: res.status >= 500 });
      message = body.error;
    } else if (!body.found) {
      html = stateCard({
        icon: icon.search,
        title: `We couldn't find ${q.flight} on ${longDate(q.date)}`,
        text: 'Check the flight number and the departure date. Use the date at the airport the flight leaves from.',
        list: body.gaps,
      });
      message = `Couldn't find ${q.flight}.`;
    } else {
      html = render(body, q);
      shownKey = lookupKey(q);
      message = `Results for ${q.flight}. ${body.headline[0] ?? ''}`;
    }
  } catch (err) {
    if ((err as Error).name === 'AbortError') return;
    html = stateCard({ icon: icon.offline, title: "Couldn't reach the server", text: 'Check your connection and try again.', retry: true });
    message = "Couldn't reach the server.";
  } finally {
    if (ctrl === inflight) submit.removeAttribute('aria-disabled');
  }
  if (ctrl !== inflight) return;
  await transition(() => {
    results.innerHTML = html;
    results.removeAttribute('aria-busy');
    applyView(q.view);
  });
  // Move focus to the result's heading (or the section a shared link points to) so screen reader
  // and keyboard users start at the answer.
  focusView(q.view, undefined);
  announce(message);
}

/* ---------------------------------------------------------------------------
 * Form validation: errors only after interaction, aria-invalid kept in sync
 * ------------------------------------------------------------------------- */
function flightMessage(): string {
  return flightInput.value.trim() ? 'Check the flight number: the airline code, then the number, like BA117' : 'Enter a flight number, like BA117';
}
function syncFlightAria(force = false) {
  const invalid = force ? !flightInput.checkValidity() : flightInput.matches(':user-invalid') || (flightInput.getAttribute('aria-invalid') === 'true' && !flightInput.checkValidity());
  flightErrorText.textContent = flightMessage();
  flightInput.setAttribute('aria-invalid', String(invalid));
  flightInput.setAttribute('aria-describedby', invalid ? 'flight-hint flight-error' : 'flight-hint');
  return invalid;
}
flightInput.setAttribute('aria-invalid', 'false');
flightInput.addEventListener('blur', () => {
  if (syncFlightAria()) setTimeout(() => announce(`Flight number: ${flightMessage()}`), 400);
});
flightInput.addEventListener('input', () => {
  if (flightInput.getAttribute('aria-invalid') === 'true') syncFlightAria();
});

form.addEventListener('submit', (e) => {
  e.preventDefault();
  if (submit.getAttribute('aria-disabled') === 'true') return;
  if (syncFlightAria(true)) {
    flightInput.focus();
    return;
  }
  const flight = flightInput.value.toUpperCase().replace(/\s+/g, '');
  const date = chosenDate();
  const hash = hashFor({ flight, date, newTime: newTimeInput.value || undefined, demo: false });
  if (location.hash === hash) void load();
  else location.hash = hash;
});

dayRadios.other.addEventListener('change', () => {
  if (!dateInput.value) dateInput.value = relativeDay(0);
  dateInput.focus();
});

/* ---------------------------------------------------------------------------
 * Actions
 * ------------------------------------------------------------------------- */
async function editSearch() {
  inflight?.abort();
  await transition(() => setView('search'));
  flightInput.focus();
  flightInput.select();
}
$<HTMLButtonElement>('edit').addEventListener('click', () => void editSearch());
results.addEventListener('click', (e) => {
  const action = (e.target as HTMLElement).closest<HTMLElement>('[data-action]')?.dataset.action;
  if (action === 'edit') void editSearch();
  if (action === 'retry') void load();
});

window.addEventListener('hashchange', () => void load());
selectDate(relativeDay(0));
void load();
