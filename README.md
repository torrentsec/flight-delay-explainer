# flight-delay-explainer

Type a flight number and date. The app answers three questions:

1. **Why is it delayed?** A best guess at the cause, with a confidence level, worked out from public data.
2. **Will the new departure time hold?** The probability of leaving by the airline's new time, and a realistic range.
3. **Will I get compensation?** The estimated arrival delay, checked against UK261 and EU261.

It runs as one Cloudflare Worker that serves the static frontend and a small JSON API. Every third-party call happens on the server, so API keys never reach the browser. Responses are cached in Workers KV to stay within free quotas. It's for personal, non-commercial use.

There is a built-in demo that runs on one recorded flight and needs no keys. Open `/#XX303/2026-12-04?demo=1`, or use the demo link on the home page. The flight is made up.

## How it works

**Following the aircraft.** It finds the aircraft flying your flight, then walks back through that aircraft's previous flights: up to 3 legs or 36 hours. For each leg it compares scheduled and actual gate times, and the time on the ground against the planned turnaround. It then works backwards from your flight. If a late inbound explains the delay, it steps back a leg. It stops at the first leg where lateness appears that the flight before it doesn't explain. That is either a late departure after an on-time arrival, or time lost in the air.

**Classifying the cause.** At the leg where the delay started, it compares the other departures from that airport in a ±90-minute window and the METARs around that time:

| Finding | Rule |
|---|---|
| Knock-on | The delay started on an earlier leg. It also reports what started it there. |
| Aircraft- or airline-specific | The inbound arrived in time, but fewer than 25% of other departures were more than 15 minutes late. |
| Airport-wide or ATC | 40% or more of departures were late, and there was no severe weather. |
| Weather | Many departures were late, and METARs show thunderstorms, snow or ice, freezing conditions, fog, or strong wind or gusts. |
| Unknown | Not enough data. It says so. |

Every cause is worded as an inference. Airlines rarely publish the real reason.

**Departure probability.** A seeded Monte Carlo with 5,000 draws, each drawn from a smoothed empirical distribution (kernel density with Silverman's bandwidth):

```
inbound at gate = inbound actual departure + recent gate-to-gate time for that flight number
ready           = inbound at gate + recent turnaround (inbound flight number in → your flight number out)
departure       = max(ready, the airline's new time)     # planes don't leave before the announced time
arrival         = departure + recent actual block time of your flight (not the padded scheduled block)
```

From the draws it reports:
- P(departure ≤ new time)
- the median and the 10th–90th percentile departure
- the arrival range and P(arrival delay ≥ 2, 3 or 4 h)
- the latest departure that still keeps the arrival under 3 hours late

It flags the new time when it needs a shorter turnaround than any in the recent data.

**Compensation.**
- UK261 applies to flights departing the UK, on any airline, and to flights arriving in the UK on a UK or EU airline.
- EU261 applies to flights departing the EU, Iceland, Norway or Switzerland, on any airline, and to flights arriving there on an EU or EEA airline.
- Distance is great-circle: ≤1,500 km, 1,500–3,500 km, or more than 3,500 km. Intra-EU flights over 1,500 km pay the middle rate.
- Amounts are £220 / £350 / £520 and €250 / €400 / €600. For flights over 3,500 km arriving 3–4 hours late, the amount is halved to £260 / €300.
- Meals and drinks are due after a departure delay of 2, 3 or 4 hours, depending on distance. A hotel is due for overnight delays.
- The likely cause is linked to "extraordinary circumstances". This is an estimate, not legal advice.

## Interface design

The interface is built on research into how people read uncertain forecasts and use forms under stress.

- **Answers first.** The result opens with three short answers: why it's late, whether the new time will hold, and whether you're owed money. The evidence follows below in the same order (the inverted pyramid, with progressive disclosure). The method and data sources are collapsed at the end.
- **Uncertainty as dots, not a range.** Departure and arrival forecasts are quantile dotplots of 20 equally likely outcomes. People judge probabilities from these more accurately than from intervals or density curves (Kay et al., CHI 2016; Fernandes et al., CHI 2018). The airline's time and the 3-hour compensation threshold are drawn as rules, so you can count the dots on each side.
- **Natural frequencies.** Chances read as "3 in 100" rather than "3%" (Gigerenzer & Hoffrage, 1995).
- **Plain language and direct labels.** Copy follows GOV.UK style. Charts label their values directly instead of using a separate key (Tufte).
- **Fewer decisions.** Dates are offered as Yesterday, Today and Tomorrow chips, with any other date one step away (Hick's law). The optional new-time field stays hidden until you ask for it.
- **Forgiving validation.** A field is only marked wrong after you've used it (`:user-invalid`). Errors say how to fix the problem, are announced once to screen readers, and the first invalid field gets focus.
- **Accessible by default.** It targets WCAG 2.2 AA:
  - 44 px touch targets, visible focus and a skip link
  - light and dark themes, using `light-dark()` with a fallback
  - reduced-motion and forced-colors support
  - checked with axe-core in both colour schemes

## Project layout

```
src/core/        pure logic: chain.ts, cause.ts, forecast.ts, compensation.ts, geo.ts, explain.ts (orchestrator)
src/providers/   interfaces.ts plus aeroapi.ts, opensky.ts, adsblol.ts, awc.ts, and fixture.ts for tests and the demo
src/fixtures/    the recorded demo flight
src/worker/      index.ts (GET /api/explain, /api/health, daily prune), store.ts and stored.ts (D1 flight store),
                 cache.ts (KV and stale fallback), quota.ts
migrations/      D1 schema for the flight store
src/web/app.ts   frontend, bundled to public/app.js (public/ also holds index.html and styles.css)
test/            unit tests and the demo-flight end-to-end test
```

Each data source sits behind an interface: `FlightDataProvider`, `TrackProvider` or `WeatherProvider`. To swap one, implement the interface and wire it up in `src/worker/index.ts`.

## Setup

Requires Node 22 or later.

```sh
npm install
cp .dev.vars.example .dev.vars        # then fill in your keys
npx wrangler kv namespace create CACHE
# paste the returned id into wrangler.jsonc → kv_namespaces[0].id
npx wrangler d1 create flight-delay-explainer
# paste the returned id into wrangler.jsonc → d1_databases[0].database_id and uncomment that block
npx wrangler d1 migrations apply flight-delay-explainer --remote   # and --local for wrangler dev
```

### Secrets

| Name | Needed | Where to get it |
|---|---|---|
| `AEROAPI_KEY` | yes | FlightAware AeroAPI. Sign up for the Personal tier. |
| `OPENSKY_CLIENT_ID`, `OPENSKY_CLIENT_SECRET` | optional | OpenSky account page → API client (OAuth2 client credentials). |
| `AUTH_USERNAME` | yes | The sign-in username. |
| `AUTH_PASSWORD_HASH` | yes | `node scripts/hash-password.mjs`, which reads the password from stdin and prints a PBKDF2-SHA256 hash. The password itself is never stored. |
| `SESSION_SECRET` | yes | Any long random string, e.g. `openssl rand -base64 32`. Changing it signs everyone out. |

For local dev, put them in `.dev.vars`. That file is git-ignored; only `.dev.vars.example` is committed. For production:

```sh
npx wrangler secret put AEROAPI_KEY
npx wrangler secret put OPENSKY_CLIENT_ID
npx wrangler secret put OPENSKY_CLIENT_SECRET
```

The daily budgets in `wrangler.jsonc` → `vars` are used only for warnings. Set them to your plan's real numbers.

### Sign-in

Everything, including the page and the API, sits behind a single-user sign-in. The Worker runs first on every request (`run_worker_first: true`) and serves only `/login` and `/styles.css` without a session. After signing in you get a signed, HttpOnly, Secure cookie that lasts 30 days. Ten failed attempts from one IP address lock that address out for 15 minutes. If any of the three sign-in secrets is missing, the Worker refuses every request instead of running unprotected.

To change the password:

```sh
node scripts/hash-password.mjs | npx wrangler secret put AUTH_PASSWORD_HASH
```

### Local dev

```sh
npm run dev        # wrangler dev: builds the frontend, then serves http://localhost:8787
npm test           # unit tests and the demo fixture test, no network needed
npm run typecheck
```

### Deploy

```sh
npm run deploy     # wrangler deploy
```

Live at https://flight-delay-explainer.stunt-cape-revoke.workers.dev (workers.dev only; preview URLs are off).

Deploy with a narrowly scoped API token rather than a broad one. `wrangler deploy` needs only:

| Scope | Permission |
|---|---|
| Account → this account only | Workers Scripts: Edit |

Add **Workers KV Storage: Edit** only for the one-off `wrangler kv namespace create`. Run with `CLOUDFLARE_ACCOUNT_ID` set so wrangler doesn't need to list memberships.

## Caching and quotas

FlightAware AeroAPI is billed per result page, so flight data is stored, not just cached.

**The flight store (D1).** Every flight leg any query returns is saved once, as its own row, whichever query fetched it: a lookup by flight number, by aircraft, or an airport's departures. Alongside it, the store records which time ranges it has already fetched for each query. A lookup asks AeroAPI only for the part of its window that isn't stored yet, in a single call, and answers the rest from the store. So:

- Recent history for a flight number is fetched once. After that, each lookup fetches only the newest stretch.
- A leg that has landed or was cancelled, or any range more than 36 hours in the past, is never fetched again.
- The earlier legs of your aircraft come from one query by registration instead of one lookup per leg. Any leg already stored is served straight from the store.
- History older than AeroAPI's 10-day `/flights` window comes from the store as it builds up. The costlier `/history` endpoint isn't used.
- A daily cron job deletes legs older than 30 days.

| Stored range | Fetched again after |
|---|---|
| More than 36 h ago | Never |
| Ended more than 6 h ago | 6 h |
| Recent history, for turnaround and block times | 6 h |
| Today's or live flights | 3 min |

If AeroAPI fails or rate-limits, the stored copy is used and the sources list says so. Without a `DB` binding, the Worker falls back to caching raw AeroAPI responses in KV and adds a warning to each report.

**Other sources (KV).** Weather is kept for 10 minutes and live positions for 2 minutes. OpenSky's history is kept for 24 hours. Entries are kept 3 days past their freshness and served stale if an upstream fails.

Each request logs how many upstream calls it made per source. A per-source daily counter in KV adds a warning to the response and to the Worker logs once a source passes 80% of its budget.

## Data sources and terms

All of these are used for personal, non-commercial purposes. Check each provider's current terms before doing anything else with them.

- **FlightAware AeroAPI v4**: `https://aeroapi.flightaware.com/aeroapi`, with the key in the `x-apikey` header. Used for schedules, estimates and actuals, the aircraft and its inbound flight (`inbound_fa_flight_id`), recent history, and airport departures. Charged per result page, so cache hard. The Personal tier is for personal, non-commercial use only.
  - Not verified (the docs site wasn't reachable when this was built): the Personal tier's monthly credit and per-minute rate limit (forum reports say 5–10 queries a minute), and whether `/history/flights` is included. `/flights/{ident}` only reaches back about 10 days. Older history comes only from the flight store; `/history` isn't called.
- **OpenSky Network** (`https://opensky-network.org/api`): flights by aircraft (`/flights/aircraft`), used to fill in missing actual times on earlier legs. OAuth2 client credentials only; Basic auth was removed in March 2026. Tokens last 30 minutes. Flight data comes from a nightly batch, so it can't help with today's legs. A query spans at most 2 days. A standard account gets 4,000 credits a day, and each historical flights query costs 30. Coverage is thin over parts of Asia and the Pacific. Non-commercial research use under OpenSky's terms.
- **adsb.lol** (`https://api.adsb.lol/v2`): the aircraft's live position by registration, as a cross-check and to get its ICAO 24-bit address. No key is needed today, though the project says one may be required later. Data is ODbL. Keep request volume polite.
- **aviationweather.gov** (`/api/data/metar?format=json`): METARs at the airport where the delay started. No key. A US government service; send a descriptive User-Agent and keep volume low.

## Known limitations

- TAFs aren't used yet. The cause analysis looks only at observed weather (METARs).
- The cause is an inference. A crew or technical problem and slow ground handling look the same in public data.
- Turnaround history pairs the inbound flight number with the outbound flight number. If the airline swaps aircraft, the history is noisier.
- Operator-to-country mapping covers the main UK and EU/EEA carriers. An unrecognised airline is treated as non-UK/EU, which only matters for flights arriving in the UK or EU.
