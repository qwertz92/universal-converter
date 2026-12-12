# Changelog

All notable changes to Universal Converter. Versioning follows semver
(pre-1.0: minor bumps may include behavior changes; they are listed here).

## 0.6.1 — 2026-12-12

- The response version is now `0.6-draft`. New optional fields identify the input duration and the region, year and biogenic status of emission results.
- Convert energy to average power over an explicit duration. Compound units now use the correct scale and keep CO₂ separate from CO₂e.
- Keep fuel calculations on the chosen heating basis. Show ranges, grid region and year, and combustion qualifications where the value appears.
- Round prices after converting the full quantity. Reject malformed amounts and repeated API parameters, and ask which gallon a price uses.
- Preserve shared queries, durations and pins when switching between input modes. Keep long answers and source entries readable on narrow screens.

## 0.6.0 — 2026-12-01

- Visitors can opt into Cloudflare page and performance measurements from the footer and withdraw their choice there. The converter works with either choice.
- The therm guide distinguishes the 100,000 IT BTU convention from the legal U.S. and EC definitions. Its examples open the matching calculation in kWh. The converter supports all three variants explicitly.
- Visitors can voluntarily report a calculation issue from the results or an error. Reports open an empty public GitHub form.
- Pinned the development runtime's WebSocket dependency to a patched 8.x release (GHSA-37g9-w4hg-h9qr). Remove the override when all Wrangler and Miniflare dependency branches resolve to a patched release on their own.

## 0.5.0 — 2026-12-01

### Added

- **A fuel comparison on /fuels.** "Compare fuels at a glance" (closed until opened)
  ranks the catalog by CO₂e per kWh of fuel energy or by energy per kilogram, both
  on the net (LHV) basis, so heavy fuel oil, gas oil and road diesel, or coal, gas,
  oil and wood, can be read against each other. Every bar is the converter's own
  figure for 1 kg of the fuel, divided where a per-kWh value is shown; nothing is
  typed into the page. Fuels with no CO₂e factor (methane), with a CO₂ factor only
  (crude oil, lignite, anthracite, never offered as CO₂e), burning without CO₂
  (hydrogen) or depending on region and year (grid electricity) are listed under
  the chart with the reason, not drawn as zero. Wood and the biofuels carry their
  biogenic CO₂ beside the bar, never inside it.

### Fixed

- Corrected the EU-27 electricity figures and their metric against the EEA's original CSV. The 2022–2025 values express greenhouse gas emissions in CO₂ equivalents per kWh of gross generation. The 2025 value is an early estimate.
- Saved and recent calculations restore their heating basis and electricity grid. Two calculations with the same text and different options remain separate. Existing text-only entries still open.
- Choosing a fuel preserves the target, duration, price and efficiency in the calculation and its shared URL. Incomplete power queries ask for the duration and then the energy source.
- Fuel energy inputs now return the volume and emissions when the cited heating value and density supply the conversion. Explicit power and duration also support a selected electricity grid.
- Long decimal fractions, scientific notation, and negative uncertainty bounds now retain their intended numerical meaning.
- Shared and pinned conversions link to the displayed calculation on the API. Mobile navigation fits large text and releases keyboard focus when leaving the menu.
- The API exposes catalog versions to cross-origin clients and revalidates successful responses after five minutes. Updated framework, build, and lint dependencies address published security advisories.
- **/fuels/heating-oil showed heavy fuel oil.** The catalog entry is DESNZ
  "Fuel Oil", the residual grade at 983 kg/m³; most readers looking up heating
  oil burn a lighter distillate up to 15% different per litre. The entry is now
  `heavy-fuel-oil`, and /fuels/heating-oil (like /fuels/coal, /fuels/paraffin,
  /fuels/heizoel) is a page offering the grades. The API's `fuel_id` for the
  entry changes accordingly.
- **Mixed-case unit URLs answer with a redirect, not HTTP 404.** /units/MW,
  /units/mW, /units/kWh and every other symbol as written are 308 rules in
  `_redirects`; before, the static host sent the 404 shell, which redirected
  only once the app ran in the browser.
- **Empty space under the guided form on phones.** The input area reserved
  the tallest task's height for every task, so the shorter forms sat above
  ~100px of nothing; it is now as tall as its content. "At a glance" starts
  76px higher at 375px. The same kind of empty reserve under the
  "No units match" text on /units and /fuels is gone too.
- **The fuel form's "Answer in" and the cost form's "Per" lists** offer
  exactly the units the engine can answer for the chosen unit and fuel: each
  is asked for explicitly, so `10 L diesel` offers lb and therm but
  `10 kWh diesel` no longer offers litres. A unit or fuel change that leaves
  the chosen target without an answer falls back to "Everything", and the
  list follows the chosen heating-value basis (LHV or HHV).
- **All five guided tasks are visible on a phone.** The task strip scrolled
  sideways, so at 375px "Power × time" was cut off and "Cost" was off-screen;
  it is now two even rows (three and two) below 640px.
- **A price per MWh (or any unit the default answer does not list) works.**
  `100 m3 natural gas at 90 EUR/MWh` returned "context required"; the MWh
  figure is now derived exactly from the kWh row, as a requested target is.
- A shared `?q=1e3 kWh` no longer opens the form dimmed; a task tab's example
  is no longer recorded as "recent", even when clicked right after an edit; the grid region/year appears in the URL
  only for electricity queries; hand-typed `?pin=kwh` links pin again (never
  for a milli/mega twin such as `mw`).
- The mode switch and the task strip work with arrow keys, Home and End.

### Changed

- **Result cards state a section's exactness once** ("source-based — every
  figure below") instead of repeating the same badge on every row; a row that
  differs keeps its own. Rows are one line at every width (56px at 375px,
  before 52–72px with units sometimes wrapping under the value), and the
  energy card for 10 L diesel fits one phone screen.
- Unit labels show CO₂ and CO₂e with subscripts on screen — results, fuel and
  unit pages, the guided selects and the unit chips (copied text, links and
  the API stay plain `CO2`), and per-volume units read m³ and cm³ throughout;
  the LHV/HHV explanation is a tappable info button.

- **SvelteKit 3 and adapter-cloudflare 8, Vitest 5.** `npm audit` reports 0
  vulnerabilities (the last, `cookie` <0.7.0, came with SvelteKit 2). The
  config moved from `svelte.config.js` into `vite.config.ts`, `$lib` became
  `#lib`, and Node 22.17 is now the minimum. Deployed and checked on the live
  site 2026-10-11.
- **Held back, with the reason:** TypeScript stays on 6 because
  `typescript-eslint` 8.74.0 (peer `<6.1.0`), `svelte-check` 4.7.9 (peer `^6`) and
  SvelteKit 3.4.1 (peer `^6`) do not accept 7 yet; `@types/node` stays on 24
  because the project targets Node 22 (`.nvmrc`), and types for 26 would offer
  APIs the runtime lacks.

## 0.4.0 — 2026-10-11

A first-time visitor now gets a calculator instead of a text field: pick what
you are converting, fill in a few fields, and read the answer in every unit
that applies. Plus one calculation bug that mattered (milli read as mega).

### Added

- **Guided mode, the new default.** Five tasks — Units, Fuel, Electricity,
  Power × time, Cost — each with its own small form (amount, unit, fuel, grid
  region, duration or price). The answer follows as you type. The form only
  writes the same query a reader could type (`10 L diesel`), so both modes share
  one parser, one engine and one shareable `?q=` link; "Type a query" keeps the
  free-text field for anyone who prefers it. A shared link opens in the form
  that can express all of it, or in the text mode when none can (an
  efficiency, a COP) rather than dropping part of the question.
- **"At a glance" tiles** above the full results: energy (with its LHV/HHV
  basis), mass, volume, CO₂ and CO₂e — each an existing result row with its own
  exactness badge, never a recomputed or rounded-again figure. CO₂ and CO₂e
  are always two tiles.
- **Milliwatt (mW), milliwatt-hour (mWh) and millijoule (mJ)** in the unit
  catalog (76 units).
- **"Did you mean"** on the 404 page and in an empty index search:
  `/fuels/natural_gass` offers _natural gas_. Names and ids only, never unit
  symbols; it suggests, it never redirects. A unit symbol in the wrong case
  (`/units/mw`) offers every reading with its symbol: _milliwatt (mW)_ and
  _megawatt (MW)_.

### Fixed

- **`5 mW` was converted as 5 megawatts** (and `1 ML` as one millilitre): a
  case-insensitive fallback folded the SI prefix. Symbols are now
  case-sensitive for m/M and p/P everywhere — the parser, shared links and
  `/units/<symbol>` URLs, and for the energy-density units too (`5 mJ/kg`
  was read as 5 MJ/kg). `mW` is milliwatt, `MW` megawatt; the lowercase
  aliases `mw`, `mwh`, `mj` and `pj` were removed because they named a
  different unit than their symbol says, and typing one now asks which was
  meant.
- **A mistyped unit or fuel URL showed a bare "Not Found"** on the live site:
  `/units/*`, `/fuels/*` and `/learn/*` are static files, and the adapter's
  static 404 was plain text. It is now the app itself, which shows the styled
  404 page with a search link, or follows a redirect (`/units/MW` →
  `/units/megawatt`).
- **`/fuels/natural_gas`, `/fuels/Diesel`, `/fuels/natural gas`** now reach the
  fuel page, like `/units/kWh` already did.
- **`/units?q=…` and `/fuels?q=…` painted the full list, then jumped** to the
  filtered one on a hard load.
- **The info button's tap area overlapped its neighbours** by 1–2px at 320px.
- **Recent and saved queries merged `5 mW` and `5 MW`**: they were compared
  ignoring case, so saving one replaced the other. They are compared exactly.
- **Dependencies:** all in-range updates, which close 14 reported
  vulnerabilities (9 high) in build and dev tooling; oxlint 1.87.
- **Two different energy figures for one fuel with nothing to tell them
  apart.** `10 L diesel` listed 356.6 MJ and 379.1 MJ in one group; the LHV/HHV
  basis sat behind "Show details" and was missing from the CSV entirely. Rows
  computed from a calorific value now carry `basis` (`lhv`/`hhv`) in the API
  and a `basis` CSV column, and the UI puts them under "Net calorific value ·
  LHV/NCV" and "Gross calorific value · HHV/GCV" headings.
- **The grid picker listed US 2023 twice** (once per metric) under one value
  and one each-key: Svelte rejected the duplicate key and /convert crashed on
  hydration in dev; with a shared value the second option could never be
  selected. One option per region/year now names every metric with its own
  figure, rounded as a grid result is (`~348 gCO2/kWh / CO2e ~350 gCO2e/kWh`).
- **The dropdown form dead-ended** when a unit was typed rather than clicked:
  Convert stayed disabled with no message. A typed name or symbol is committed
  on Enter (and an exact one on leaving the field).
- **The header overflowed between 768 and ~840px**, so every page scrolled
  sideways on a portrait tablet.

### Changed

- The home page is the converter: a one-line title, then the guided form with a
  worked example (10 L diesel) already computed in the prerendered page. The
  heating-value and grid options moved behind a "Settings" toggle that names
  the active choice.
- Result rows are lines in their group instead of one card each, with copy and
  details inline; badges line up in a column; the requested answer is the
  largest figure.
- Eight featured examples instead of 28 chips (the rest behind "More
  examples"); a shorter hero and /convert intro; after Enter or an example the
  page scrolls to the results when they start below the fold. At 375px the
  result area of /convert moved from 1062px to 739px down the page.
- Fuel pages: the worked example is collapsed, emission factors stack on
  phones, a shared source is cited once per card. /units has jump links and two
  columns on phones; /units/kilowatt-hour redirects like /units/kwh; the 404
  page under /units or /fuels links to a search for what was typed. /sources has an
  index. The mobile menu closes on a tap outside it; footer links are 40px tap
  targets.

## 0.3.10 — 2026-08-17

### Added

- **The US grid factor, open since v0.1.** The research ledger carried
  `~370 gCO2/kWh` as an explicitly _provisional, unverified_ figure, and the
  no-invented-numbers rule kept it out of the catalog for four releases. Reading
  the primary source settled it: EPA **eGRID Summary Tables 2023**, Table 1, the
  bottom "U.S." row gives **767.2 lb CO₂/MWh** and **770.9 lb CO₂e/MWh** total
  output. Converted with the exact NIST pound that is **347.996066264 gCO₂/kWh**
  and **349.674358033 gCO₂e/kWh** — so the provisional figure was 22 g/kWh, or
  6.3%, too high. It was never shipped. That is what the rule is for.
- Both pollutants ship, because eGRID publishes both for that row and neither is
  ever derived from the other. The region picker needed no change at all: it
  reads the catalog.

### Fixed

- **A region publishing both CO₂ and CO₂e only ever showed one of them.** The
  grid lookup took the first matching factor — which no shipped region had
  exercised, because the UK carries only CO₂e and the EU only CO₂. The US
  carries both.
- **The grid formula was the last uncheckable one.** It read
  `electricity amount × 177 g_co2e_per_kwh`, the same placeholder-and-raw-id
  pattern fixed for fuels in v0.3.8. Now: `1 kWh × 177 gCO2e/kWh = ~0.177 kg CO2e`.

## 0.3.9 — 2026-08-16

### Added

- **German questions are answered.** The catalog has spoken German since v0.1 —
  `erdgas`, `heizöl`, `benzin`, `wasserstoff` and `steinkohle` all resolve — but
  the grammar did not, so a German sentence hit "Start with a number", the least
  useful message the tool has, for the phrasing this site's most likely audience
  actually uses. `wie viel kWh hat 1 Liter Diesel`, `wieviel MJ sind in 5 kWh`,
  `berechne 5 kWh in MJ` and `was ist 1 Liter Benzin` now work, rewritten into
  the same shape the English questions already used. English gained the
  `how much CO₂ does 50 L diesel make` shape at the same time.

### Fixed

- **An unknown material pointed nowhere.** `1 kg of coal dust` reported that
  "of coal dust" is not a material, with no suggestions at all: the leading
  "of" defeated the fuzzy matcher. Filler is now dropped from the message and
  the lookup, and a phrase built on a split key gets that key's grades — so
  `coal dust` offers the four coals and `Heizöl extra leicht`, the actual German
  product name, offers the three oil grades.

## 0.3.8 — 2026-08-16

### Fixed

- **The emissions calculation path could not be checked at all.** It read
  "coking coal amount × 3.16465002 kg_co2e_per_kg = ~3,160 kg CO2e" — a
  placeholder times a raw unit id. The energy path got this treatment in 0.3.5
  and 0.3.6; the emissions path, which carries this tool's central claim, was
  left behind. It now shows the amount in the factor's own unit and the unit as
  a human writes it: "1,000 kg × 3.16465002 kgCO2e/kg = ~3,160 kg CO2e". Every
  emissions line in the suite is now multiplied out and compared.

## 0.3.7 — 2026-08-16

### Fixed

- **A corrected number did not reach the people who had already asked.** The API
  cached every answer for 24 hours, so the wrong-number fixes in 0.3.3–0.3.6 —
  CNG 218x low, heizöl 15% high, coal 21% low — would each have kept being served
  for another day to exactly the readers who had seen them. Answers now cache for
  five minutes and revalidate, which keeps repeat queries instant while a
  correction propagates in minutes. Responses carry an header
  so two answers can be told apart without diffing the numbers.

## 0.3.6 — 2026-08-16

A third pass, aimed only at the previous release's own fixes. Four of them were
wrong or incomplete — including two regressions the fixes themselves introduced.

### Fixed — the previous release's mistakes

- **The calculation path still did not multiply out.** 0.3.5 corrected the left
  operand and left the right one alone, so for the twelve fuels whose calorific
  value is published in kWh the line read `159 L (1 bbl diesel) × 9.905 kWh/L =
5,669 MJ` — 159 × 9.905 is 1,575, and the missing step was kWh→MJ. It now
  shows the intermediate: `= 1,575 kWh = 5,669 MJ`, keeping the source's own
  published figure on screen rather than converting it to a number that appears
  in no source. The test that let this through asserted the formula _contained_
  "159 L"; it now multiplies every path out.
- **Badging a cost as a user assumption silently coarsened it.** That level
  allows six significant figures and no `~`, so `1 kg lignite at 85% efficiency`
  started printing `2.80972 kWh` under an energy row reading `~3.31` whose
  source spans 5.5–21.6 MJ/kg. The badge and the display precision are now
  separate questions.
- **The copy button disagreed with the screen.** Capping it by exactness rounded
  `exact` rows to six figures while the display showed them whole: `1 therm to J`
  read 105,505,585.262 and copied 105506000. Both now go through one function.
- **A ratio of units was still accepted as a price when the unit was
  ambiguous** — `1 kWh at 5 ton/kWh` gave a Cost group of "~5.00 ton".
- A Learn page claimed crude oil has no calorific value. It has one (IPCC, 42.3
  MJ/kg); what it lacks is a density.

### Changed

- **An exact value that had to be rounded now says so.** `1 kWh to BTU` is
  3412.14163… — the conversion is exact by definition, but the printed decimal
  is not the value, and showing `3,412.14` with no marker promised a precision
  the digits do not carry. It reads `~3,412.14`. A conversion that lands whole
  (`1 kWh to MJ` → `3.6`) is unmarked, and an explicitly requested `?sigfigs=`
  cap is never marked — the caller asked for it.

### Fixed — validation, again

Two more constructible cases: a CH₄ or N₂O factor could only ever wear a CO₂
unit (there is no CH₄ unit), and it rendered as "kg CO₂"; and the three grid
factors, which name no fuel, could be cited by any fuel at all — diesel could
have carried UK grid intensity.

## 0.3.5 — 2026-08-16

A second adversarial pass, told to assume the first round's fixes were wrong.
It found nineteen more things, including one wrong number sitting on the control
that governs it.

### Fixed — a wrong number, on the switch that decides it

- **"LHV and HHV differ by ~5–6% for gas" is wrong by a factor of two.** The
  catalog's own natural-gas entry has always said 45.745 → 50.678 MJ/kg, a gap
  of **10.8%**; 5–6% is the figure for petrol and coal. The two categories were
  swapped, in the info popover attached to the basis toggle itself, in
  `/learn/hhv-vs-lhv`, and in the rulebook clause both inherited — so a gas user
  was told the choice cost half what it does. A test now recomputes these gaps
  from the shipped data, because prose was the one place numbers were never
  checked.

### Fixed — audit trails that did not add up

- **Calculation paths printed products that do not multiply out** whenever the
  input unit was not the factor's own: `1 t coking coal × 30.24 MJ/kg = 30,240
MJ` (1 × 30.24 is not 30,240), `1 bbl diesel × 9.905 kWh/L = 5,669 MJ`. The
  values were right and every one of those lines was an arithmetic claim a
  reader checking our work would find false — on the surface whose entire job is
  to be checkable. The converted amount is now shown with the step that produced
  it named.
- **A barrel of crude said it had no emission factor.** It has a cited IPCC one;
  what it has no density for is getting from a barrel to the mass that factor
  needs. The energy row was fixed in 0.3.4 and the emissions row was not.
- **The copy button handed out 29 significant digits** for `1 kg lignite`, a
  figure whose source records a 5.5–21.6 MJ/kg range. Full precision stays on
  the API, where it ships beside a note explaining what it does not mean.
- **A cost badged itself "source-based".** The exactness order deliberately
  ranks a user assumption as _more_ exact than a sourced figure, so the floor
  logic put a provenance claim on a number resting on a tariff nobody sourced.
  A cost or delivered-energy row is now badged as the assumption it contains,
  with the underlying quality named in the explanation.

### Fixed — parsing

- **A ratio of two units was accepted as a price.** `1 L diesel at 0.84 kg/L` —
  the rulebook's own user-density example — produced a Cost group reading
  "~0.84 kg": money denominated in kilograms.
- **`1.500 kWh` was silently read as 1.5.** The mirror-image `1,500` had warned
  since 0.3.0; the dot form, which is the German thousands separator, did not.
- `1 kg of coal` lost the grade prompt to the word "of". An efficiency written
  as `1e5 COP` had its exponent bitten in half and was reported as an unknown
  material. An exact value of 16+ digits was still being rounded.

### Added — validation that catches what the last round could not

Constructible bad data that used to pass: a CO₂e factor wearing a `kg_co2_per_l`
unit (the CO₂/CO₂e mislabel this project cannot afford), a fuel citing another
fuel's emission factor, and a range that does not contain its own value. All
three are now rejected.

## 0.3.4 — 2026-08-16

The rest of the adversarial review, plus what looking for it turned up.

### Fixed — wrong numbers

- **Bare "coal" meant the industrial grade.** DESNZ publishes four: industrial
  2395.29, domestic 2904.95, coking 3164.65 and electricity-generation 2225.22
  kg CO₂e/tonne — a 42% spread. All four now ship, and "coal" joins "heizöl" as
  a phrase that names a class rather than a product, answered with the grades.
  Someone burning coal in a domestic stove was previously answered 21% low.
- **The rulebook contradicted itself and the catalog.** `1 boe` was stated as
  6,119,320.395 MJ (wrong by three orders of magnitude and in its digits;
  correct is 6119.323945196 MJ), and the therm appeared as both 105,480,400 J
  and 105,505,585.262 J in different sections. The shipped values were right
  throughout; the normative document was not.
- **An unsourced range was being presented as an estimate.** The `~5.6–6.3 GJ`
  per physical barrel of crude appears nowhere in the research ledger. It is
  withdrawn from the catalog, the learn content and four places in the rulebook,
  and the withdrawal is recorded. Crude oil now answers "not available" for
  volume→energy rather than citing a figure that traces to nothing.
- A note on hard coal quoted `2.37528994` against its own shipped `2.39528994`.

### Added — provenance is now enforced, not asserted

- **Every shipped number is checked against the research ledger by a test.** It
  reads machine values, recomputes the two derived ones from their recorded
  inputs, and scans prose for unit-carrying figures. It is what caught the
  barrel range and the hard-coal note.
- **Validation gained four rules**: `related_fuels` must be symmetric (six links
  were one-way), a fuel may not collide with a unit, no two units may collide
  under the registry's own key function, and an emission factor's `metric` must
  agree with its unit — the field had been unvalidated and unused, with three
  electricity factors disagreeing with the rest and nothing noticing.

### Fixed — the interface

- **The copy button, the duration prompt and the grid picker.** One missing
  input is now asked for once: `5 kW to MJ` rendered two duration controls with
  identical element ids, so every label focused the first one.
- **Accessibility**: a click-toggled panel holding a link was marked as a
  tooltip; the combobox announced the option you had arrowed to as _not_
  selected and kept a rejected highlight armed after Escape; five disclosures
  had `aria-expanded` with nothing to control; the skip link moved the viewport
  but not focus.
- **Two ways the page could die**: `theme.init()` and the converter both reached
  `localStorage` unguarded, and in Chrome with all cookies blocked the property
  access itself throws.
- Asking for HHV on a fuel that has only LHV now says so, instead of showing the
  LHV figure under a warning that implied a primary HHV existed.
  A barrel of crude oil said "no heating value" when what it lacks is a density.
  An exact value is no longer rounded and still called exact. A negative amount
  is labeled a reduction, not a removal.
- ~7rem of hydration shift on `/convert`, and a Firefox download race.

## 0.3.3 — 2026-08-16

An adversarial review of the whole repository — new work and old — found
eleven defects. Every one of them had shipped, passed every gate, and was
caught by nobody's test.

### Fixed — wrong numbers

- **CNG was an alias of natural gas, so every CNG answer was 218× low.** DESNZ
  lists CNG as its own product at 175 kg/m³; the alias routed it to pipeline gas
  at 0.802. `1 L CNG` reported 0.00207 kg CO₂e against a recorded 0.4507 —
  labeled source-based and cited to DESNZ. CNG now ships as its own entry.
- **Biomethane was an alias of biogas** — 2.45× low on calorific value, and it
  inherited biogas's biogenic CO₂, a figure never recorded for it. It has no
  recorded emission factor, so it must not ship _and_ must not silently resolve
  to something else. It is now an honest "unknown material".
- **"Heizöl" answered with residual bunker oil.** The entry is DESNZ "Fuel Oil"
  (983 kg/m³, the heavy industrial grade) but claimed `heizöl` and
  `light fuel oil`. German/Austrian Heizöl EL is a gasoil-grade distillate, so
  answers were ~15% high. Phrases that name a product _class_ this catalog
  splits — `heizöl`, `heating oil`, `light fuel oil`, `paraffin` — now offer the
  candidate grades instead of picking one. Naming a class is a question.
- **Energy → mass claimed more exactness than the heating value it used.**
  `1 kg lignite` was correctly an estimate with a 5.5–21.6 MJ range, while the
  inverse `1 GJ lignite` printed `84.03 kg` as source-based — four significant
  figures from a factor whose own confidence interval spans 46 to 182 kg.
- **A price could be misread by 1000× in silence.** Typing `1,500 EUR/kWh`
  meaning €1.50 was billed €1,500,000 with nothing on screen. The
  thousands-separator reading is a guess and now says so; malformed amounts are
  refused rather than fed to the arithmetic.

### Fixed — crashes and losses

- **`5 constructor` crashed the parser** and returned HTTP 500 from the API: a
  lookup table was indexed with raw user input and reached JavaScript's
  prototype chain. In the browser the previous answer stayed on screen for the
  new input.
- **A corrupted browser-storage value took the whole page down**, because the
  history list could contain two identical entries after trimming and the panel
  keys its rows by that text.
- **A second duration was silently discarded**: `5 kW for 3 h for 2 h` answered
  15 kWh with no note, while the equivalent `5 kWh to MJ to GJ` was already an
  error.
- **Re-saving a conversation entry wiped its label.**
- **A history entry recorded under a pin stopped working when the pin changed** —
  the bare `5` was stored rather than the query that ran.
- **A `?pin=>MJ` link could never be cleared**: the target pin was never shown,
  so it silently appended `to MJ` to every query for the rest of the session.

### Fixed — presentation

- **The copy button resized on click**, sliding the export toolbar and, inside a
  result row, re-wrapping the value line and pushing every row below it down.
  Measured at zero now, in width, position and row height.
- **The calculation path was dimensionally impossible for any fuel without a
  per-litre calorific value** — gas oil, ethanol, hydrogen, the wood fuels. It
  read `1 L gas oil × 42.569 MJ/kg`: litres times MJ per kilogram, with the
  density step invisible. The value was right; the audit trail is the point.
- Emission-factor units on fuel pages read `kg co2e per l` instead of `kgCO₂e/L`.

### Changed

- Spec §8.2 listed `1 liter heating oil` as a must-work input. It is amended in
  place, with the reasoning, rather than quietly diverged from.

## 0.3.2 — 2026-08-16

The calculators the roadmap had written off — built on your numbers, not ours.

### Added

- **Price a quantity at a rate you supply.** `1000 kWh at 0.32 EUR/kWh`,
  `1 L diesel @ 1.75 €/L`, and the one that matters most:
  `100 m³ natural gas at 0.09 EUR/kWh` — the actual heating-bill case, where gas
  is metered in cubic metres and billed per kWh and the calorific value sits in
  between. The roadmap had parked this because no citable dataset makes a
  shipped tariff true for any given reader. That rules out publishing a price;
  it never ruled out multiplying by one you typed yourself.
- **Apply your appliance's efficiency.** `100 kWh at 85% efficiency` shows what
  reaches the room; `100 kWh at 3.5 COP` shows a heat pump delivering more heat
  than the electricity it draws. The energy going in stays on screen next to the
  energy delivered — they are two different facts. A percentage above 100% asks
  which you meant (a COP, or a gross-calorific-value boiler figure); a COP does
  not, because moving heat is not making it.
- Both compose: `100 kWh at 3.5 COP at 0.32 EUR/kWh` gives 350 kWh of heat for
  €32.00 of electricity.

### Unchanged, deliberately

The catalog still carries **no tariffs and no efficiency table**, and currency
conversion is still refused outright — there are no exchange rates in this tool.
A rate or an efficiency reaches a calculation only by being typed, it is echoed
back on the interpretation line so it can be checked, and the result is never
labeled more exact than the quantity underneath it. Priced electricity comes out
as `user_assumption`; priced gas comes out as `source_based`, because the
calorific value is the weaker link, not your own tariff.

## 0.3.1 — 2026-08-16

Repeat use, and the fuels the catalog had been quietly rounding off.

### Added

- **Pinned units.** Typing the unit on every line is fine once and tedious
  twenty times. Pin the unit you are working in — and optionally the one you
  want out — and a bare number becomes a complete query: `5`, `12`, `0.4`. This
  is not the tool guessing: a pin is you giving the unit once, explicitly. It
  stays visible above the results, comes off in one click, and travels in the
  URL, so a shared link reproduces exactly what the sender saw.
- **History, kept on your device.** Recent conversions are remembered
  automatically; anything worth returning to can be saved with a star and an
  optional label. Both lists sit below the results where they are reachable
  while you have a result on screen, not only on an empty page. Nothing is sent
  anywhere, and a browser that refuses storage degrades to an in-session list
  rather than breaking.
- **Four fuels that were being answered with the wrong numbers** — gas oil
  (UK red / off-road diesel), 100% mineral diesel, 100% mineral petrol and
  burning oil (UK heating kerosene). `1 L red diesel` previously answered with
  road-diesel figures, about 7% low on CO₂e per litre. Each is a first-class
  catalog entry with its own density, calorific values and emission factors,
  transcribed verbatim from DESNZ 2025 (see [ADR
  0005](docs/adr/0005-fuel-variants.md) for why variants are separate fuels
  rather than a nested concept).
- **Cross-links between fuels that are easy to confuse.** Each entry now names
  its close relatives and shows their density and emission factor, so the
  difference is visible as numbers instead of asserted in prose.
- **The project is open source** under the MIT licence, with the data files
  carrying their own upstream terms (OGL v3.0, IPCC, EPA, EIA, EEA, NIST).
  Wrong numbers are the bug report we most want — see `CONTRIBUTING.md`.

### Fixed

- **Burning oil returned aviation-turbine-fuel numbers.** The kerosene entry
  claimed "burning oil" and "heating kerosene" as aliases, so a query about a
  domestic heating boiler came back with jet-fuel factors _and_ the
  high-altitude radiative-forcing warning attached. Those aliases now belong to
  the burning-oil entry.
- **Duplicate fuel aliases could silently resolve to the wrong fuel.** The
  registry keeps the first registration for a colliding lookup key, so a
  duplicate resolved by file order. Validation now rejects any name or alias
  claimed by two fuels — the collision above is what it caught first.
- **Emission-factor units read as `kg co2e per l`** on fuel pages. They are real
  catalog units with proper symbols; the pages now use them (`kgCO₂e/L`).
- Biogenic CO₂ entries were labeled `scope_3_upstream`, which places them inside
  a scope. They are `outside_of_scopes`, as DESNZ's own sheet has it.

## 0.3.0 — 2026-07-20

The release that makes the converter usable without reading the documentation
first. Everything here answers one question: does a normal person know what to
type, and does the tool say what it understood?

### Added

- **Conversion targets.** `5 kWh to MJ`, `1 kWh in kcal`, `1 L diesel -> kg`,
  `5 kWh = MJ` — the most natural phrasing there is. Before this release
  `5 kwh to mj` failed with `unknown material "to mj"`. The requested row is
  now computed (even when that unit is outside the default display list),
  floated to the top of its group, echoed as `result.target`, and shown as a
  headline answer card. It **highlights** — every other group still appears,
  because the assumptions around a number are the point of this tool.
- **Durations.** `5 kW for 3 h`, `2 kW × 30 min`, `5 kW for an hour`. The
  power→energy prompt asked for a duration and offered nowhere to enter one; it
  now carries a duration control, and applying it writes `for 3 h` into the
  query so it stays visible, editable and shareable. Nothing is ever assumed.
- **Unit autocomplete in the main input**, grouped by dimension, with the full
  ARIA combobox keyboard model (arrows, Tab/Enter to accept, Escape). The
  catalog is discoverable from the keyboard instead of from `/units`.
- **A live interpretation line** under the input stating what the engine
  understood — value, unit with its full name and dimension, material,
  duration, target — or exactly what is still missing. Its height is reserved
  and its text clamped, so typing never moves the page.
- **Starter-unit chips** when a value was typed without a unit, plus an
  explicit "the unit is never guessed" explanation.
- **Conversational phrasing**: `convert 5 kwh to mj`,
  `how many kWh in 1 liter diesel?`. A question whose wanted half is not a unit
  ("how much CO₂ is in 1 L diesel") still converts the source.
- **Recent conversions**, browser-local only, offered as chips in the empty
  state (roadmap 0.3 "saved scenarios" — the half that needs no new data).
- A filter box on the Learn index, three quick examples for the new grammar,
  and `/` to focus the converter from anywhere on the page.

### Changed

- Result groups that produced a number now come **before** groups that only ask
  for context: `1 kg` leads with Mass, not with the "pick a fuel" prompt.
- Error messages say something true instead of guessing. Unknown materials
  suggest real fuels (`1 barrel oil` → crude oil); unit suggestions must be
  close _relative to the shorter string_, so `1 mile` no longer proposes
  `mtoe`; and quantities this tool genuinely does not model — temperature,
  length, pressure, speed, storage, currency, concentration — are named as out
  of scope with the reason. That table is consulted only after the catalog
  fails to resolve a token, so it can never shadow a real unit.
- The exactness badge links to the legend; its meaning lived only in a `title`
  tooltip, which does not exist on touch.
- Catalog notes are written for readers. `/fuels/electricity` used to tell
  visitors its CO₂e was "`context_required` by default (rulebook §C.6, spec
  §9.6)". No figure changed — only the prose.
- Group blurbs ("CO₂ and CO₂e are separate") are no longer hidden on phones;
  warning severity is spelled out; pollutant labels use CO₂/CH₄/N₂O; the fuel
  prompt says "pick a fuel"; Scope 3 gets a plain-language gloss.
- About, the home page, the methodology page and the electricity Learn article
  no longer describe a v0.1 that does not ship region/year grid factors.

### Fixed

- **The page scrolled sideways on a phone**: 101px on `/convert`, 451px on
  `/sources`, 5px on fuel pages. Three independent causes — a `<select>` that
  could not shrink, source labels demanding a fixed 16rem inside unshrinkable
  ancestors, and raw URLs in source notes that no browser breaks on its own.
- `/fuels/electricity` built the worked example "1 L electricity" — a category
  error on the page for the one fuel that has no volume.
- The exactness badge renders as a plain span inside `/units` cards, where an
  anchor inside an anchor would have been invalid HTML.
- Tap targets: copy buttons and the details toggle were 16–24px tall in result
  rows; theme and menu buttons were 36px.
- Estimate and region badges were below WCAG AA contrast on their own tint.

### Found by adversarial review of the whole repository

Two independent reviews attacked the new work **and** everything that came
before it. What they found, all fixed and test-pinned:

- **A wrong number.** Hard coal shipped `2.37528994` kg CO₂e/kg where its own
  note, its component sum and the research ledger all record `2.39528994` — a
  digit transposition under-reporting it by 0.84%. Factor values are now
  cross-checked against the breakdowns stated in their own notes.
- **Biogenic combustion CO₂ was filed as "Scope 3 upstream (indirect, before
  you buy it)"** — the opposite of what it is. It now has its own scope.
- **Invented range bounds.** The volumetric natural-gas ranges were attributed
  to DESNZ, which publishes no such range. Removed.
- **"petroleum" resolved to kerosene**, so `1 barrel petroleum` answered with
  jet fuel.
- **The engine claimed missing data it had just used.** `1 L diesel to t` said
  "the catalog has no density for diesel" directly above a mass computed from
  that density. `5 kW to MJ` dropped the request entirely.
- **Exactness stopped propagating** into per-energy emission factors: lignite's
  CO₂ printed four significant figures derived from a 5.5–21.6 MJ/kg spread.
- **A dimensionally meaningless calculation path**: `1 kg diesel × 9.905 kWh/L`.
- **The disambiguation chips were a trap** — clicking one deleted the material
  you had typed and left the ambiguity, forever.
- **Every BreadcrumbList on the site** emitted
  `https://universal-converter.org../units` (108 of 108 pages).
- **Tab and Shift+Tab** both rewrote the input instead of moving focus.
- **Screen readers** got ~165 words re-read on every keystroke.
- **A lookbehind regex** would have failed to parse on Safari < 16.4, taking
  the whole site down there rather than one input.
- **Contrast**, all computed: the home page's key instruction at 4.28:1, input
  borders at 1.28:1 against WCAG 1.4.11's 3:1, placeholders at 2.36:1 in
  Safari, "Critical:" warnings at 4.43:1.
- **`package.json`** — every script and all 22 devDependencies — shipped in the
  client bundle to render a version string.
- Range bounds rounded inward (understating spread), 40-digit bounds in the API
  and CSV, density units filed under Energy, and a shared `?q=` link showing an
  empty-state panel before swapping in the results.

### Not done, and why

- The spec's original 0.3 list (heating-cost and price calculators, boiler
  efficiency, heat-pump COP, well-to-wheel factors, country presets) all need
  sourced numbers this repository does not have. Shipping them would mean
  inventing figures — the one thing this project refuses to do. They stay on
  the roadmap with their blockers named.
- No public error-reporting channel is published: the repository is private and
  no contact address has been cleared for publication. The footer instead
  points at the per-figure sources, which is what a reader can act on today.

## 0.2.0 — 2026-07-20

### Added

- **Grid electricity region/year** (roadmap 0.2 item 1): picking a region +
  year with a cited factor turns `kWh electricity` emissions from
  `context_required` into a real `region_year_specific` GHG **mass** for the
  entered amount, labeled with the factor's own metric (CO2 vs CO2e stay
  separate). Data-driven picker (options bar + inline on the emissions row),
  shareable via `?region=&year=`. Factors: UK 2025 (CO2e, DESNZ), EU-27 2023 +
  EU-27 2022 (CO2, EEA — the 2022 value was recorded in research-notes and is
  now shipped, making the year-dependence of grid intensity visible).
- **`/api/convert` public API draft** (roadmap 0.2): GET-only, CORS-open JSON
  endpoint over the same engine/data/guards; parse failures are structured
  400s; unmatched region/year stays a 200 `context_required` result. See
  `docs/api.md`. The one non-prerendered route (Cloudflare Pages Function).
- **Result export**: copy JSON, download JSON/CSV (rows keep exactness +
  source refs), and an "API ↗" link carrying the current query/basis/grid.
- **Time result group**: bare time inputs (`2 h`) now get real time
  conversions instead of landing under "Energy".
- **SEO**: prerendered `/sitemap.xml` (116 URLs) + robots reference, default
  OG/Twitter card image, `BreadcrumbList` JSON-LD breadcrumbs on detail
  pages, short unit slugs (`/units/kwh` → 308 → `/units/kilowatt_hour`).
- **CI**: GitHub Actions workflow running lint / check / test / build; Node
  pinned via `.nvmrc` + `engines`.

### Changed

- **Honest ranges**: energy results whose heating value carries a recorded
  spread now show the range **converted into each row's own unit** (the kWh
  row shows a kWh range) through the exactness-bounded formatter; wide spreads
  (>25% high/low: lignite, anthracite) are labeled `estimated` (`~`, 3 sig
  figs) instead of `source_based`. Copy-citation includes the range.
- Global-scope IPCC factors (region `"global"`) are labeled `source_based`,
  no longer `region_year_specific`.
- Emission results surface the factor's `uncertainty` note as a warning and
  its source table/cell in the explanation (previously captured but dropped).
- Factor-based UI labels use readable units (`gCO2e/kWh`, not
  `g_co2e_per_kwh`); illustrative electricity examples carry a CO2/CO2e chip.
- The footer carries the OGL v3.0 attribution required by `docs/sources.md`
  and reads its version from `package.json`.
- Parser: leading-dot decimals (`.5 kWh`), dangling-separator tolerance
  (`5. kWh`), input-length and 10^±30 magnitude guards (new
  `unsupported_value` error kind), lazy "did you mean" suggestions.
- Accessibility: combobox no longer pre-highlights an option and its clear
  button is keyboard-reachable; the LHV/HHV toggle implements the radiogroup
  keyboard pattern; the mobile menu overlays instead of reflowing; Escape
  closes popovers/menu; `--text-faint` contrast now meets WCAG AA; critical
  warnings are visually distinct; "context required" vs "not available" group
  headers are no longer conflated.

### Fixed

- The engine's region/year electricity path returned the raw intensity rate
  with a hardcoded CO2e unit id — it now multiplies the input energy through
  the factor and derives the unit from the factor's pollutant.
- `maxSigFigs` reached only energy/power rows (mass/volume silently ignored
  it) and could crash decimal.js at 0 — now threaded everywhere and clamped.
- A supplied-but-unusable `time` option made the power→energy group vanish
  instead of falling back to the context prompt.
- Fuel picks from the "pick a material" prompt now materialise into the query
  text, so shared URLs keep them.
- Deep links no longer trigger a duplicate conversion plus an unsolicited
  `replaceState` navigation on load.
- Theme: browser chrome (`theme-color`) follows the active theme, the toggle
  icon no longer flashes for dark-mode users, and the pre-paint fallback
  matches the store's semantics.

### Data

- `electricity-eu27-2022-co2` (292 gCO2/kWh, EEA) added; catalog is now
  34 emission factors (13 CO2 · 16 CO2e · 5 biogenic CO2).
- Data validation additionally enforces strictly positive physical values and
  well-formed ranges (`0 < low < high`).

## 0.1.0 — 2026-07-05

Initial release: framework-independent conversion engine (exact units, fuel
pipeline with LHV/HHV bases, CO2/CO2e-separated emissions, guards), 73-unit /
21-fuel / 33-factor sourced catalog (DESNZ 2025 primary, IPCC 2006 fallback,
NIST for exact constants), SvelteKit UI with result groups + exactness
badges, 14 Learn pages, methodology/sources pages, 325 tests, Cloudflare
Pages deployment. See `docs/review-v0.1.md` for the acceptance review.
