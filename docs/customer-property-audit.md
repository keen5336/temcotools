# Inventory Audit and the customer property lifecycle

**Warehouse plan · December 17, 2026**

Inventory Audit is the proposed successor to the Pick Wave walk. Keep the current Pick Wave name during development. The retired spreadsheet Inventory Audit stays retired. Build in TemcoTools. The v2 prototype is reference material only.

The scanner should tell an employee what to do while standing next to the appliance. An ordinary unit takes one scan. A second pass is for unresolved units, missed areas and failed actions. Keep using the shared Scanner, Manual and Camera OCR controls, with tap-only capture, barcode first, and an explicit choice for ambiguous matches. Choose the input mode beside Pause. The camera gear controls Remote or Local OCR and Whole label or Single line. Both areas accept any supported identifier.

## Who owns each fact?

| Question | Record and decision |
| --- | --- |
| What is physically here? | Inventory Manager maintains our unit history. A confirmed physical scan or handoff takes precedence over conflicting WMS information. Keep the conflicting observation and its time for investigation. |
| What can WMS tell us? | Use the full LPN report, ASN details and Order Inquiry to identify units and document inbound and receiving evidence. Record membership in each successful report, including unchanged rows. A stale WMS row cannot resurrect a collected unit. Absence cannot erase a checked-in return. An open ASN alone never puts a unit on the floor. |
| What happened with delivery? | [DMP Manager](dmp-manager.md) keeps schedules, attempts, cancellations, revisits and replacements separate. Require explicit evidence at the right scope. Unknown or stale data stays visible. |
| What should be staged? | The selected dispatch manifest controls membership, route and stop. Use the reviewed lane assignment. Flag conflicts with DMP or MARS and hold conflicting work for review without silently editing the manifest. |
| What did we verify? | Each Final preserves its manifest revision and lane observations. An audit records the unit, operator, source, time, area, pass and actions. Staging alone cannot establish departure. |
| What happened to the return? | Preserve the MARS request and confirmed handoff separately from customer delivery. MARS remains manual until the complete process is proven. |

Use a permanent internal unit ID. Retain the real LPN and aliases, serial/model, order line, MSN, delivery IDs and attempts, route and manifest revision, and any MARS submissions. An order can contain identical units and a replacement can be a different physical appliance. Do not merge by order or SKU alone. Keep an append-only movement history including corrections and supporting evidence. Distinguish physical presence, dispatch assignment, delivery outcome and return disposition. For example, a unit can simultaneously be on hand, cancelled and waiting for collection.

## Daily cycle

1. After trucks depart, finish **Left Behind** for the departing dispatch.
2. Prepare **Inventory Audit** for the selected upcoming dispatch. Keep the departing and upcoming dates explicit even when they are not consecutive days.
3. Walk the building, verify customer property, relabel and pick in the same pass. Reconcile discrepancies and open office work.
4. Create **Finals** from the latest manifest and refreshed WMS data later in the day. Preserve amendments.
5. **Check in** returning drivers against the dispatch they actually ran. Carry checked-in stock and unresolved issues into the next morning. Implement this after the full audit is proven.

## Left Behind and dispatch inference

There is no loading scan. After departure, select the actual dispatch and its last applicable Final. Scan everything remaining in the staging lanes. Confirm each inspected lane explicitly, including empty lanes. Keep an unchecked lane or a route that has not departed pending. Preserve late manifest changes and overnight cancellations as evidence to compare with the staged list.

| At lane close | Decision |
| --- | --- |
| Finalized, still present | Confirm on hand. Record the reason and keep the unit off the presumed truck list. |
| Finalized, unseen, departure and lane check confirmed | Presumed dispatched. Preserve the inference and its basis. A future loading scan could establish confirmed departure. |
| Never finalized and unseen | Unresolved. Investigate before assuming departure or loss. |
| Never finalized but found | Confirm on hand and flag the missed Final. |
| Found outside the dispatch or in another lane | Record presence, investigate the mismatch and prevent a simultaneous presumed departure. |

Count Left Behind observations once in the associated morning audit, even when the scan preceded the audit snapshot. Retain repeat observations. A later scan on the floor corrects a dispatch inference and opens a discrepancy. Record the correction without rewriting earlier checkpoints. Treat route changes, cancelled routes and unverified departures as exceptions.

Suggest reasons from current evidence and let staff record an explanation. Reschedules call for a corrected date, removal from the route calls for returning the unit to stock, and damage, capacity, refusal or an unknown reason need follow-up. Keep cancellations in the existing manual process.

## Morning preparation

Run once immediately before the walk. Refresh the LPN report and all open ASN buckets, then merge verified supplements. In parallel, DMP can check known relevant dates. Follow up on new units, changed dates and unresolved outcomes after WMS finishes. Verify the latest manifest for the chosen dispatch was loaded today, even when its content did not change. Validate lanes and surface conflicts.

Freeze the expected units with their reasons, the departing dispatch and Left Behind coverage, upcoming manifest revision, inventory report membership, ASN state, DMP check times and unresolved sources. Include physically confirmed stock, prior verified returns and MARS units awaiting collection. Track expected returns separately from confirmed arrivals. Exclude confirmed removals. A delivery reported complete yet physically present is an exception. Report stale or failed reads separately from empty results. Repeating a sync must preserve previous checkpoints.

## One walk and one label

| Observation | Operator instruction |
| --- | --- |
| Expected, current label, no action | Credit the audit and continue. |
| On the wave | Show lane, route and stop. Print one routed customer property label with the current date. |
| Rescheduled, uncrated or missing label | Identify the unit and print one current label. If also picked, include staging on that same label. |
| Already in MARS | Credit physical presence and retain the existing request. Flag any dispatch conflict. |
| Confirmed cancellation | Print SEND TO MARS for the exact serial. If routed, check the manifest conflict in Reconciliation before Finals. MARS submission stays manual. |
| Marked delivered yet scanned | Confirm physical presence. Open **Needs reschedule** with the delivery discrepancy for the office to verify. |
| Unrecognized | Check inventory history, ASN and Order Inquiry. Resolve candidates or keep an unidentified observation. |
| Duplicate | Keep the evidence without repeating counts, printing or side effects. |

For an uncrated unit, read the manufacturer plate by camera or enter the serial. Match serial and model against history, prioritize the known route, show candidates and require a verified match before printing the original LPN. Never guess between similar serials. A distinct follow-up pass can handle unreadable plates or outstanding reschedules.

The first confirmed date or a changed date calls for a standard label. A matched manifest route and lane supply the pick date even after a missed attempt or schedule disagreement. One pick label covers both changes. A verified cancellation takes precedence. Ambiguous cancellations require review.

The last known date, operational label submissions and print attempts are separate. **Print / reprint** opens the current operational label. A manual reprint counts toward the audit. A previous unconfirmed job cannot suppress a new label. Each audit permits one automatic pick per LPN. On port 9100 the laptop acknowledges request submission after a short check for immediate errors. Check physical output and the laptop receipt list for network failures. No automatic retries are issued.

## Reconciliation and office worklist

Compare distinct physical units against the frozen expectation. Investigate expected but unseen units, surprises, missing return records, inconsistent dates, missing labels, stale data, repeated attempts and aged stock. Report age since first verified receipt and time since most recent return separately. Leave unknown ages blank and configure escalation thresholds with the warehouse. Allow a targeted recheck without restarting the walk.

Keep one open issue per unit, applicable attempt and reason across audits. Include evidence, last scan, owner, history, notes and resolution. A failed attempt with no new date opens Needs reschedule. A failed attempt with a new date expects a return and a label check. A delivered unit found on the floor requires verification even if the order also has a replacement. A new date can resolve the scheduling issue once verified, while a missing physical return stays open. Preserve the original discrepancy for the report.

### Housekeeping review for extended holds

A unit can pass its physical audit and still require office work. Keep count discrepancies and housekeeping as separate categories in reconciliation. Preserve the WMS, manifest and DMP checkpoints, the physical findings at close, and a separate history of decisions. Reports should show the original finding and the current resolution side by side.

For a confirmed reschedule, compare the new delivery date with the verified receipt date for the applicable stay. Flag a projected stay **over 30 calendar days** for review even before day 31. Show elapsed and projected days separately. A WMS receipt date is initial evidence. Check for intervening deliveries, returns, replacements and conflicting dates before assuming continuous possession. Never use the historical import date as the receipt date. Missing evidence needs verification.

Proposed office workflow

1. Assign a customer call and retain its outcome, operator, timestamp and notes. Leave unanswered calls open with a follow-up date.
2. Record an approved hold through a specific date or refer the unit for manual MARS review. Age alone neither cancels an order nor sends a unit to MARS.
3. Carry open work into the next audit without duplicating it. A repeat sighting confirms presence while the office decision stays open. Recheck an approved hold if the schedule moves beyond the agreed date. Preserve resolved notes and the original count.

## MARS returns in the same audit — later integration

The routing label directs the physical move. Existing MARS requests prevent duplicate routing labels. Confirm the move separately from submitting a claim.

Track each physical appliance from receipt through its original order, any MARS return and final handoff. Make the link visible in both directions. From a missing order line, staff should be able to see whether that exact unit was scanned in the returns area and when. From the appliance, staff should be able to find the order and return history.

### One appliance, several ways to find it

- **LPN** — proposed primary barcode for scanning a physical unit across Inventory, Pick Wave and MARS. Link each ordinary return to its original order line and verified LPN. Carry that link forward when the operator starts a return from a scan.
- **Submission number** — retain the MARS reference for imports, history and lookup. The current [MARS import](../lib/mars/import.ts), [audit scan](../lib/mars/audit.ts) and [default label](../app/tools/rtv-label/marsLabelShared.ts) use the request or submission number. Keep existing labels scannable. If a submission could refer to multiple units, require the operator to identify the actual unit before crediting a scan.
- **Existing returns** — reconcile against inventory and order history. Use serial, order and model information to narrow candidates. Leave unresolved links visible when identical units or conflicting records prevent a reliable match.

### Catch problems before dispatch

Before the walk, compare open MARS returns with the pick list and inventory expected on site. Flag a unit assigned to both a return and an outbound order while there is still time to investigate. An order number alone cannot establish a conflict when a replacement appliance has a different LPN.

During the walk, audit every MARS unit expected on site. Scanning the LPN and then the submission label should preserve both events and count one appliance. A return-area scan establishes where the unit was found. It does not complete a pick, confirm a pickup or prove a DMP cancellation.

After the walk, flag expected returns that were never seen, scanned units with no matching return, and units still on the floor after a recorded handoff. Show the order, LPN, submission and last physical scan together when available. Keep unresolved cases visible for follow-up.

### Rare exception — confirmed true overage

A genuine extra appliance may have no WMS LPN or customer order. First distinguish it from a missing ASN, damaged label or incomplete lookup. For a confirmed overage, the proposal is to issue a unique **Temco-only** barcode such as `TEMCO-OVR-000123`. The prefix is illustrative. Print it on the unit, support it in the same scan and MARS audit workflows, and reuse it on reprints.

Keep the WMS LPN and order fields empty until verified. Never send the local code to WMS as an assigned LPN. If a real LPN or order is discovered later, link it to the same unit, retain the old barcode as an alias and keep the full scan history without double-counting.

## Finals later in the day

Refresh ASN data and the LPN report, then use the latest manifest for the dispatch date. The manifest may have changed since the morning pick wave. Each Final preserves the manifest revision it was created from.

Use the manifest to establish what must be staged. Compare it with ASN expectations, current LPNs and lane scans. Distinguish an expected inbound unit with no receipt evidence, a manifest item without a matched LPN, and a known LPN that has not been scanned in its lane. Keep all three visible for investigation. A missing inventory match must never silently remove a manifest item.

## Driver check-in after the audit is working

Complete and verify Inventory Audit on the warehouse floor before implementing the new driver check-in. The later workflow depends on live Route Planner data. The morning manifest alone cannot show what happened during the route.

Treat check-in as a driver-sized audit. Start from presumed dispatch less known exceptions. A failed installation or revisit alone never implies an appliance was returned. Keep uncertain outcomes separate from the expected count.

1. When a driver arrives, identify the route and use current stop and item outcomes to prepare a list of units likely to come back. Verify which live fields support that prediction during a warehouse session.
2. Scan the actual returns, check each unit in, validate its delivery date against DMP and reconcile it with inventory. Flag unexpected returns so they can be identified and recorded.
   For uncrated returns, scan the serial plate, compare model and serial to dispatched units, verify the original LPN and print a scannable label before put-away. Record physical receipt even if identity or scheduling needs follow-up. Flag wrong-truck, unknown and reportedly delivered returns.
3. While the driver is still present, show expected returns that were not scanned. Ask what happened, record the explanation and resolve the discrepancy or leave it open for follow-up. Keep expected returns distinct from confirmed physical check-ins.
4. Carry the reconciled inventory and unresolved exceptions into the next audit. If live route information is unavailable, make that visible so an empty list cannot be mistaken for confirmation that nothing was due back.

## Receiving when the ASN is missing or late

Provide a slower, item-by-item path at receiving. Scan the available identifier, look up the order manually when needed, select the exact unit, fill missing details and save the result as supplemental inventory. Use the verified LPN to print a scannable receiving label. Match the later ASN or inventory report to the same unit without duplicating it.

The warehouse session needs to establish how to obtain a real LPN when neither the report nor Order Inquiry supplies one, and how to complete receipt in that case. Keep such items visible for follow-up. Printing a label alone cannot establish a WMS receipt. The proposed overage barcode is reserved for confirmed extra units. A late ASN alone does not qualify.

## Receiving label specification

Use one editable **Customer Property** 4 × 6-inch portrait ZPL template for routed and unrouted units. Evolve the Pick Wave design toward the familiar WMS receiving label. Reuse printer selection and the label relay. Support reprints from an LPN scan, order lookup or confirmed serial match.

- **Top** — order number, tracking number, unit sequence and large delivery date. Preserve the supplied unit counts, including the observed `0 of 0` case.
- **Center** — the last four characters of the tracking number in large type. Preserve letters and leading zeros.
- **Product** — SKU, optional serial, wrapped description and source code. The photographed vendor appliance reads `THD`. The discussion also used `TDH`, so verify the exact printed code. `STH` means Ship To Home from a Home Depot warehouse.
- **Bottom** — customer name, route and stop when routed, staging lane such as `STG-10-A` or `Not Routed`, and the separate field shown as `N/A` until its meaning is confirmed.
- **Barcode** — Code 128 encoding the full LPN, with the exact value printed underneath. Both photographed examples decoded successfully, including the hyphenated and DTR formats. Test both formats with a warehouse scanner on printed stock.

## Reverse labeling and removal

Use **Removed** when a unit has left the warehouse without a confirmed customer delivery. Preserve the unit’s history and any order link. Once removal is confirmed, the audit should no longer expect the unit on site. Its delivery status remains separate.

The [existing Reverse Label workflow](reverse-labeling.md) records WMS processing. Printing or a WMS reason of Delivered alone cannot prove handoff. Capture physical removal separately.

## Unified audit dashboard and printable report — future work

Give staff one place to open any audit by date and run, see its checkpoints in order and follow each discrepancy through resolution. Start saving checkpoints when building the audit workflow so the dashboard can later show exactly what staff knew at the time.

| Checkpoint | What the report should show |
| --- | --- |
| Expected at the start | Units expected on site, items scheduled to go out, and the DMP, WMS, ASN and manifest versions or check times behind those expectations. |
| Found on the floor | Distinct units observed across all passes, expected units still unseen and unexpected finds. Retain repeat scans and manual confirmations as evidence without counting a unit twice. |
| Reconciliation | What explained each difference, what staff did, who recorded it and when, and what remains open. Include MARS returns, overages and confirmed removals. |
| Finals | Show each Final for the dispatch date with its manifest revision, expected and confirmed counts, completion by lane, scanned versus manual confirmations, missing items and amendments. |
| Changes since the prior checkpoint | Show additions, removals, reschedules, cancellations, route or lane moves and corrections with the previous and new values. When the manifest changes after the morning walk, explain the difference separately from units missed during the walk. |

Preserve each checkpoint when later syncs or corrections arrive. Let staff open a total to see the contributing units and follow an LPN or local identifier through the audit. Show pending stages explicitly so an unfinished Final cannot look like zero discrepancies.

**Print report** should produce one document for the selected audit using the same checkpoint data and totals as the dashboard. Lead with a concise summary of expected versus found, reconciliation, Finals and outstanding issues. Follow with the changes and item-level exceptions needed to explain the numbers. Include the audit date, run, reporting cutoff and page numbers. Use legible black-and-white text, repeat table headings across pages and keep the report understandable without links or color.

Include Left Behind coverage, presumed departures, check-in expectations and actual returns, open office work and label exceptions. Keep original counts and show later resolutions separately.

## Build sequence and acceptance

1. Build DMP lookup and history. Verify real response shapes, delivery relationships and selective refresh on dev.
2. Add unit history and explicit inventory evidence. Test a collected MARS unit still listed by WMS and a checked-in return omitted by WMS.
3. Verify the unified label on physical stock, including long descriptions, missing serial, reprints and barcode round trips.
4. Extend the existing walk with Left Behind, physical inventory, picking and relabeling. Check incomplete lanes, overnight changes, duplicate scans and one-label behavior.
5. Add reconciliation, office work, dashboard and printable checkpoints. Verify on the floor before extending check-in.
6. Integrate live Route Planner outcomes and driver check-in. Verify partial deliveries, service-only revisits, missing returns and uncrated units.
7. Introduce MARS automation only when ready for a complete operator rollout.

## Results and reconciliation · December 19

Open **Inventory Audit → Results & reconciliation**. Refresh during a walk for provisional results. Use **Print view** for the filtered list. Earlier audits are read-only. Review decisions, physical observations, print jobs and the actual move to MARS are separate records.

- **Critical missing** comes first. Find any previously scanned unit with a later delivery that was absent on this walk, plus any unit already received and due in the next two delivery days. Sunday is skipped. Critical items require investigation and cannot be snoozed.
- The cutoff is the inventory snapshot taken before the walk. An open ASN alone does not establish receipt. A confirmed receiving scan or LPN report receipt can establish it. Later arrivals go to staging and Finals without adding missing units to the morning report. An exact physical Finals confirmation already on file for that dispatch appears under **Staged**. WMS delivery status never clears a discrepancy.
- **Warehouse** locates units, checks missing manifest matches and unknown reads, and confirms physical moves. **Verify departure** lists possible departures separately. A scheduled stop alone does not prove delivery.
- **Router** reviews appliance appointments, missing dates, and actual or projected stays over 30 days. Ship to Home uses receipt age, with reminders from day 5 and a seven-day target. A manager can add a reason to revisit a reschedule in 24 or 48 hours, approve a temporary stay, or resolve and reopen issues. Refresh after the deadline to see open work again.
- Confirmed appliance cancellations automatically request a MARS label on scan. Managers can also request a move for a specific unit. Auto-print still respects device preferences. A warehouse operator confirms the physical move in Results. A printed label never submits a MARS return.

## Delivery checks in Reconciliation

Finishing a nonempty Inventory Audit starts a background check when the person finishing has a relay session. The count closes independently. A manager can connect appliance DMP and Ship to Home and choose **Check open orders** for the latest finished count today while the day is open. This also covers counts finished on a scanner without a relay session. No check runs on ordinary page loads. Unknown labels and MARS pickup checks stay local.

**Suggestions** groups the findings that merit a delivery review. Compare the SKU, LPN and timing with the delivery paperwork. **Accept resolution** opens the confirmation dialog with a proposed note. **Investigate** opens the unit history and other actions. A failed check leaves the discrepancy open. Reconnect the affected tab and retry.

Automatic resolution defaults to off. Only an explicit server setting of `TEMCO_AUTO_RESOLVE_DELIVERIES=true` permits a fresh check to resolve an eligible discrepancy. The candidate must have one unambiguous delivery attempt, a matching serial and MSN, a prior scan, an arrival and completion on record, and no conflicting warehouse evidence. The only supported service exception is confirmed haul-away SKU 174602. Exceptions on other appliances require human confirmation. Ship to Home, revisits, future dispatches, MARS, later scans and unresolved identities stay under review. No automated action sends an item to the Worklist, prints a label or updates a source system.

**Automatically resolved** shows the evidence and decision time. Managers can use **History & reopen** and give a reason. A subsequent check respects the manual decision. Evidence and decisions use separate events. The original scan count and sync snapshots stay intact. DMP parsing keeps exception identifiers and review signals without copying customer notes into the report.
