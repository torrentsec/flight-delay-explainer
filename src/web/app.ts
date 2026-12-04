import type { Report, TimelineRow } from '../core/explain';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const form = $<HTMLFormElement>('search');
const flightInput = $<HTMLInputElement>('flight');
const dateInput = $<HTMLInputElement>('date');
const newTimeInput = $<HTMLInputElement>('newTime');
const flightError = $<HTMLParagraphElement>('flight-error');
const status = $<HTMLParagraphElement>('status');
const results = $<HTMLDivElement>('results');
const submit = form.querySelector('button')!;

const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function localTime(iso: string | undefined, tz: string, withZone = false): string {
  if (!iso) return '—';
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    ...(withZone ? { timeZoneName: 'short' } : {}),
  }).format(new Date(iso));
}

function dayDiff(iso: string | undefined, ref: string | undefined, tz: string): string {
  if (!iso || !ref) return '';
  const d = (x: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(x));
  const diff = Math.round((Date.parse(d(iso)) - Date.parse(d(ref))) / 86400_000);
  return diff ? `<sup>${diff > 0 ? '+' : ''}${diff}</sup>` : '';
}

function duration(min: number | undefined): string {
  if (min === undefined) return '—';
  const m = Math.abs(Math.round(min));
  return `${min < 0 ? '-' : ''}${m >= 60 ? `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m` : `${m}m`}`;
}

function delayTag(min: number | undefined): string {
  if (min === undefined) return '';
  if (min >= 15) return `<span class="late">+${duration(min)}</span>`;
  if (min <= -5) return `<span class="early">${duration(-min)} early</span>`;
  return `<span class="meta">on time</span>`;
}

const pct = (p: number) => (p < 0.01 ? '<1%' : p > 0.99 ? '>99%' : `${Math.round(p * 100)}%`);
const badge = (c: string) => `<span class="badge ${esc(c)}">${esc(c)} confidence</span>`;

function timelineRow(r: TimelineRow): string {
  const cls = [r.isSource ? 'source' : '', r.isTarget ? 'target' : ''].join(' ');
  const outLabel = r.outQuality === 'actual' ? 'left' : r.outQuality === 'estimated' ? 'expected' : 'no data';
  const inLabel = r.inQuality === 'actual' ? 'arrived' : r.inQuality === 'estimated' ? 'expected' : 'no data';
  const tag = r.isSource ? ' <span class="badge low">delay started here</span>' : r.isTarget ? ' <span class="badge">your flight</span>' : '';
  return `<li class="${cls}">
    <div class="leg-title">${esc(r.ident)} ${esc(r.from)} → ${esc(r.to)}${tag}</div>
    <div class="times">
      <span class="meta">Departure</span>
      <span>sched ${localTime(r.scheduledOut, r.fromTz)} · <span class="${r.outQuality === 'estimated' ? 'est' : ''}">${outLabel} ${localTime(r.out, r.fromTz)}${dayDiff(r.out, r.scheduledOut, r.fromTz)}</span> ${delayTag(r.departureDelayMin)}</span>
      <span class="meta">Arrival</span>
      <span>sched ${localTime(r.scheduledIn, r.toTz)} · <span class="${r.inQuality === 'estimated' ? 'est' : ''}">${inLabel} ${localTime(r.in, r.toTz)}${dayDiff(r.in, r.scheduledIn, r.toTz)}</span> ${delayTag(r.arrivalDelayMin)}</span>
    </div>
    ${r.timesFrom ? `<div class="meta">Times from ${esc(r.timesFrom)} (ADS-B)</div>` : ''}
  </li>`;
}

function groundRow(r: TimelineRow, prev: TimelineRow): string {
  if (r.groundMin === undefined) return '';
  const extra = r.plannedGroundMin !== undefined ? r.groundMin - r.plannedGroundMin : undefined;
  return `<li class="ground">On the ground at ${esc(prev.to)}: ${duration(r.groundMin)} (planned ${duration(r.plannedGroundMin)}${
    extra !== undefined && extra >= 30 ? `, <span class="late">${duration(extra)} longer</span>` : ''
  })</li>`;
}

function rangeBar(r: Report): string {
  const d = r.departure?.departure;
  const f = r.flight!;
  if (!d) return '';
  const points = [d.p10, d.p90, f.newOut, f.scheduledOut].filter(Boolean).map((x) => Date.parse(x!));
  const lo = Math.min(...points) - 15 * 60_000;
  const hi = Math.max(...points) + 15 * 60_000;
  const x = (iso: string) => `${(((Date.parse(iso) - lo) / (hi - lo)) * 100).toFixed(1)}%`;
  const mark = (iso: string | undefined, text: string, cls = '') =>
    iso ? `<div class="mark ${cls}" style="inset-inline-start:${x(iso)}"><span>${esc(text)} ${localTime(iso, f.originTz)}</span></div>` : '';
  return `<div class="range" aria-hidden="true">
    <div class="track"></div>
    <div class="band" style="inset-inline-start:${x(d.p10)};width:calc(${x(d.p90)} - ${x(d.p10)})"></div>
    ${mark(d.p50, 'likely')}
    ${f.newOut ? mark(f.newOut, 'new', 'new') : ''}
  </div>`;
}

function render(r: Report): string {
  const f = r.flight!;
  const tz = f.originTz;
  const parts: string[] = [];

  parts.push(`<section class="card verdict" aria-labelledby="v-title">
    <h2 id="v-title" tabindex="-1">${esc(f.identIata ?? f.ident)} ${esc(f.origin)} → ${esc(f.destination)}</h2>
    ${r.headline.map((l) => `<p>${esc(l)}</p>`).join('')}
    <p class="meta">${esc(f.aircraftType ?? '')} ${esc(f.registration ?? '')} · times are local to each airport</p>
  </section>`);

  if (r.warnings.length) {
    parts.push(`<section class="card warnings"><ul class="plain">${r.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></section>`);
  }

  if (r.timeline.length) {
    const rows: string[] = [];
    r.timeline.forEach((row, i) => {
      if (i > 0) rows.push(groundRow(row, r.timeline[i - 1]!));
      rows.push(timelineRow(row));
    });
    parts.push(`<section class="card" aria-labelledby="t-title">
      <h2 id="t-title">The aircraft's day</h2>
      <ol class="timeline">${rows.join('')}</ol>
    </section>`);
  }

  if (r.cause) {
    const c = r.cause;
    parts.push(`<section class="card" aria-labelledby="c-title">
      <h2 id="c-title">Why is it late? ${badge(c.origin?.confidence ?? c.confidence)}</h2>
      <p><strong>${esc(c.headline)}.</strong></p>
      <p>${esc(c.reason)}</p>
      ${c.origin?.weather?.length ? `<p class="meta">Weather noted: ${esc(c.origin.weather.join(', '))}.</p>` : ''}
      <p class="meta">This is an inference from public data. Airlines rarely publish the real reason.</p>
    </section>`);
  }

  const d = r.departure;
  if (d) {
    let body = '';
    if (d.method === 'departed') {
      body = `<p>It left the gate at ${localTime(d.departure?.p50, tz, true)}.</p>`;
    } else if (d.method === 'insufficient') {
      body = `<p>Not enough history to estimate the departure.</p>`;
    } else {
      body = `${
        f.newOut && d.pDepartByNewTime !== undefined
          ? `<p class="big">${pct(d.pDepartByNewTime)}</p><p>chance of leaving the gate by the ${f.newOutFrom === 'you' ? 'new time you entered' : "airline's new time"}, ${localTime(f.newOut, tz, true)}.</p>`
          : ''
      }
      <dl class="kv">
        <dt>Most likely</dt><dd>${localTime(d.departure?.p50, tz, true)}</dd>
        <dt>Realistic range</dt><dd>${localTime(d.departure?.p10, tz)}–${localTime(d.departure?.p90, tz)} (80% of outcomes)</dd>
        ${d.inboundArrival ? `<dt>Inbound at gate</dt><dd>${localTime(d.inboundArrival.p50, tz)} (${localTime(d.inboundArrival.p10, tz)}–${localTime(d.inboundArrival.p90, tz)})</dd>` : ''}
      </dl>
      ${rangeBar(r)}
      ${d.turnTooShort ? `<p class="flag">The new time needs a ${duration(d.requiredTurnMin)} turnaround, shorter than any in recent data (shortest ${duration(d.shortestTurnSeenMin)}).</p>` : ''}`;
    }
    if (d.arrival) {
      body += `<h3>Arrival</h3><dl class="kv">
        <dt>Most likely</dt><dd>${localTime(d.arrival.p50, f.destinationTz, true)}${dayDiff(d.arrival.p50, f.scheduledIn, f.destinationTz)}</dd>
        <dt>Range</dt><dd>${localTime(d.arrival.p10, f.destinationTz)}–${localTime(d.arrival.p90, f.destinationTz)}</dd>
        ${d.arrivalDelayMin ? `<dt>Arrival delay</dt><dd>${duration(d.arrivalDelayMin.p50)} (${duration(d.arrivalDelayMin.p10)}–${duration(d.arrivalDelayMin.p90)})</dd>` : ''}
      </dl>`;
    }
    body += `<p class="meta">Based on ${d.history.turnarounds} recent turnarounds, ${d.history.inboundTrips} inbound trips and ${d.history.blocks} block times, simulated ${d.draws.toLocaleString()} times.</p>`;
    if (d.notes.length) body += `<ul class="plain meta">${d.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>`;
    parts.push(`<section class="card" aria-labelledby="d-title"><h2 id="d-title">Will the new time hold?</h2>${body}</section>`);
  }

  const c = r.compensation;
  if (c) {
    const applicable = c.schemes.filter((s) => s.applies);
    const money = (n: number | undefined, cur: string) => (n === undefined ? '' : cur === 'GBP' ? `£${n}` : `€${n}`);
    parts.push(`<section class="card" aria-labelledby="k-title">
      <h2 id="k-title">Compensation</h2>
      <p><strong>${esc(c.verdict)}</strong></p>
      ${
        d?.departureFor3h && d.method === 'monte-carlo'
          ? `<p>The arrival delay would reach 3 hours if departure slips past about <strong>${localTime(d.departureFor3h, tz, true)}</strong>.</p>`
          : ''
      }
      <dl class="kv">
        <dt>Distance</dt><dd>${c.distanceKm.toLocaleString()} km (${c.band === 'short' ? '≤1,500' : c.band === 'medium' ? '1,500–3,500' : '>3,500'} km band)</dd>
        ${c.schemes
          .map(
            (s) =>
              `<dt>${s.scheme}</dt><dd>${s.applies ? `Applies. ${money(s.reducedAmount, s.currency) ? `${money(s.reducedAmount, s.currency)} for 3–4h late, ` : ''}${money(s.amount, s.currency)}${s.reducedAmount ? ' for 4h+' : ' for 3h+'}.` : 'Does not apply.'} <span class="meta">${esc(s.why)}</span></dd>`,
          )
          .join('')}
      </dl>
      ${
        applicable.length
          ? `<h3>Meals and hotel</h3>
      <p>${esc(c.care.text)} For this flight that's from <strong>${localTime(c.care.dueFrom, tz, true)}</strong>${c.care.likely ? ', which looks likely' : ''}.</p>
      ${c.hotel ? `<p>${esc(c.hotel)}</p>` : ''}`
          : ''
      }
      <h3>Extraordinary circumstances</h3>
      <p>${esc(c.extraordinary)}</p>
      <p class="meta">${esc(c.disclaimer)}</p>
    </section>`);
  }

  if (r.gaps.length) {
    parts.push(`<section class="card gaps" aria-labelledby="g-title"><h2 id="g-title">Missing data</h2>
      <ul class="plain">${r.gaps.map((g) => `<li>${esc(g)}</li>`).join('')}</ul></section>`);
  }

  const sources = r.sources;
  parts.push(`<section class="card sources" aria-labelledby="s-title"><h2 id="s-title">Sources</h2>
    ${
      sources.length
        ? `<ul class="plain">${sources
            .map(
              (s) =>
                `<li><strong>${esc(s.source)}</strong>: ${esc(s.what)} · ${s.fromCache ? 'cached' : 'fetched'} ${new Date(s.fetchedAt).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' })}${
                  s.stale ? ' <span class="late">(stale, upstream failed)</span>' : ''
                }${s.error && !s.stale ? ` <span class="late">failed: ${esc(s.error)}</span>` : ''}</li>`,
            )
            .join('')}</ul>`
        : '<p class="meta">Recorded demo data.</p>'
    }
    <p class="meta">Worked out ${new Date(r.generatedAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}.</p>
  </section>`);

  return parts.join('');
}

function today(): string {
  return new Intl.DateTimeFormat('en-CA').format(new Date());
}

function parseHash(): { flight: string; date: string; newTime?: string; demo: boolean } | undefined {
  const m = location.hash.match(/^#([A-Za-z0-9]+)\/(\d{4}-\d{2}-\d{2})(?:\?(.*))?$/);
  if (!m) return undefined;
  const q = new URLSearchParams(m[3] ?? '');
  return { flight: m[1]!.toUpperCase(), date: m[2]!, newTime: q.get('new') ?? undefined, demo: q.get('demo') === '1' };
}

async function load() {
  const q = parseHash();
  if (!q) {
    results.innerHTML = '';
    status.textContent = '';
    return;
  }
  flightInput.value = q.flight;
  dateInput.value = q.date;
  newTimeInput.value = q.newTime ?? '';
  const params = new URLSearchParams({ flight: q.flight, date: q.date });
  if (q.newTime) params.set('newTime', q.newTime);
  if (q.demo) params.set('demo', '1');

  status.textContent = `Looking up ${q.flight}…`;
  results.innerHTML = '';
  submit.disabled = true;
  try {
    const res = await fetch(`/api/explain?${params}`);
    const body = (await res.json()) as Report | { error: string };
    if ('error' in body) {
      status.textContent = body.error;
      return;
    }
    if (!body.found) {
      status.textContent = body.headline.join(' ');
      results.innerHTML = body.gaps.length ? `<section class="card"><ul class="plain">${body.gaps.map((g) => `<li>${esc(g)}</li>`).join('')}</ul></section>` : '';
      return;
    }
    status.textContent = '';
    results.innerHTML = render(body);
    results.querySelector<HTMLElement>('.verdict h2')?.focus({ preventScroll: true });
    results.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch {
    status.textContent = "Couldn't reach the server. Check your connection and try again.";
  } finally {
    submit.disabled = false;
  }
}

flightInput.addEventListener('input', () => {
  flightInput.removeAttribute('aria-invalid');
  flightError.textContent = '';
});
flightInput.addEventListener('blur', () => {
  if (flightInput.value && !flightInput.checkValidity()) {
    flightInput.setAttribute('aria-invalid', 'true');
    flightError.textContent = 'Use the airline code and number, e.g. KE908.';
  }
});

form.addEventListener('submit', (e) => {
  e.preventDefault();
  if (!flightInput.checkValidity()) {
    flightInput.setAttribute('aria-invalid', 'true');
    flightError.textContent = flightInput.value ? 'Use the airline code and number, e.g. KE908.' : 'Enter a flight number.';
    flightInput.focus();
    return;
  }
  const flight = flightInput.value.toUpperCase().replace(/\s+/g, '');
  const date = dateInput.value || today();
  const hash = `#${flight}/${date}${newTimeInput.value ? `?new=${newTimeInput.value}` : ''}`;
  if (location.hash === hash) void load();
  else location.hash = hash;
});

window.addEventListener('hashchange', () => void load());
dateInput.value = today();
void load();
