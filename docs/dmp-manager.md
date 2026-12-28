# DMP Manager

DMP Manager is the delivery lookup step in the [Inventory Audit roadmap](customer-property-audit.md). On desktop, **Delivery sync** saves a shared snapshot of DMP evidence for the morning audit. **Individual lookup** keeps a separate, private history for the signed-in operator. Both use the existing read-only DMP connection.

## Using DMP Manager in production

Use **Connect Temco** from a signed-in DMP tab, then open **DMP Manager** on the desktop dashboard. The morning sync uses current inventory, open ASNs, manifests and saved DMP observations. Use Update Inventory first to refresh the LPN report and open ASNs together. Pick Waves, scanning and printing continue independently.

## Using the dev copy

1. Choose Desktop and open **Configuration → Dev read-only connections**. Save **Connect Temco Dev** to the bookmarks bar. The same dev bookmark works for WMS and DMP.
2. In a separate tab, sign in to DMP, run that bookmark and complete the account connection. Keep the signed-in tab available.
3. Open [DMP Manager on dev](https://temco.dev.chronchive.com/tools/dmp). Use **Check connection** if necessary. If several DMP tabs are connected, choose the intended one.
4. For **Delivery sync**, refresh WMS inventory and load the dispatch manifest first. Choose **Morning audit**, confirm the dispatch date (default tomorrow in Shakopee) and run all checks with adaptive pacing. You can also pause every 10, 25 or 50 checks. Use **One date** to investigate a specific day with exception follow-ups only.
5. Select **Preview sync** to see the distinct dates, candidate count, inventory checkpoint and batch limit. This reads the dev copy only. **Start sync** rechecks the plan and sends the first request. Keep the page open during the run.
6. At a batch limit, review outstanding work. **Check next** authorizes up to one more batch. **Save partial report** publishes the verified observations with the remaining checks listed. A report marked complete means the planned calls finished. Check unconfirmed matches separately.
7. Filter by outcome, order, MSN, model, serial, SKU, date or delivery ID. Expand a delivery to see quantities, event timestamps and related dates. **Prepare individual lookup** fills the search form without sending a request.

### Individual lookup

1. Choose a lookup type, enter the value and press **Look up in DMP**. Select an identifier in the results to prepare another lookup. Only pressing the lookup button sends that query. Filtering, paging through displayed rows and opening history work from saved data.
2. Open **Response structure** to inspect field paths. **Copy field paths** copies the structure without field values. Review it before sharing. For field verification use redacted examples that preserve nesting, consistent placeholder identifiers, dates and meaningful statuses. Omit customer details and credentials.

The default day is the warehouse calendar day in America/Chicago. History shows up to 40 recent checks per TemcoTools account, including repeated checks with unchanged results. A saved check is historical. Its timestamp records when the result was saved, independent of the delivery date. A fresh dev database copy replaces dev-only history.

## Access and interpretation

The Copy relay is defined in code, independent of editable production definitions and environment operation extensions. The app binds requests to the operator’s authenticated DMP connection. The broker checks the site and permitted reads again. The DMP origin is `https://dmp.extapps.homedepot.com`. Session verification uses `GET /identity/me`. All four lookups use `GET /api/dashboard/v1/driversDeliveries`.

| Lookup | Query | Starting question |
| --- | --- | --- |
| Delivery date | DeliveryDate in MM/DD/YYYY and LocationNumber 5288 | Which records appear on a specific Shakopee day? |
| Order number | OrderNumber | What other deliveries or changes appear for this order? |
| MSN | MSNumber | What does this identifier reveal about shipment relationships? |
| Delivery ID | DeliveryID | What does DMP report for this occurrence? |

Keep each response independent. Orders can contain several appliances, identical models, a replacement and service-only visits. Until verified, we cannot assume that two responses represent the same physical unit, that the most recent date is active, or that an attempt applies to every line.

The preview keeps recognized identifier, schedule, status and item fields together by their source JSON object and path. It stores selected values and up to 120 structural field paths in the local DmpLookup table. It discards the raw payload. Row counts describe recognized objects, never a guaranteed count of deliveries or units. The table displays 30 saved rows per page. This is separate from DMP server pagination.

- **Empty list** means the response contained an empty collection. A missing row does not establish cancellation.
- **Check format** means the preview did not find recognized fields. Inspect the structure before interpreting it.
- **Check coverage** means a preview limit or possible paging metadata was detected. The preview is bounded at 2,000 rows, 25,000 objects and 15 levels. No additional DMP pages are fetched automatically. Even without this warning, coverage needs verification.
- A failed request, sign-in page or recognized API error produces no successful check. Previously saved observations remain available.

This release performs no automatic morning sync, inventory changes, dispatch decisions, MARS actions or printing. It does not contact DMP in the background to populate history.

## Warehouse validation before automating decisions

For each scenario, compare the four lookup types where identifiers are available. Record Shakopee date boundaries, paging, identifier stability, nesting and which fields apply at order, delivery, attempt, item and service levels. Keep redacted fixtures and test the parser against them.

| Scenario | Verify |
| --- | --- |
| Scheduled and delivered | How to identify the current appointment and positive delivery evidence per line |
| Failed attempt, with and without a new date | Whether the ID or MSN changes, which unit is expected back and how unscheduled work appears |
| Moved off a known date | Whether order or MSN resolves the next appointment without searching a date range |
| Partial delivery or cancellation | How to distinguish one cancelled appliance from an entire cancelled order |
| Replacement or duplicate SKU | How to connect the old and replacement lines without assigning one LPN to both |
| Revisit or failed service | How to avoid expecting an appliance back for an installation visit |
| Reportedly delivered, physically found | Preserve both observations and open Needs reschedule for office verification |
| Empty, paged, interrupted or stale response | How to prove completeness and retry only failed work |

## How the morning plan works

- Each date is read once per run. Start with the latest preceding nonempty manifest date, yesterday, today and the selected dispatch date, deduplicated. Include the latest manifest revision for each of those dates. Use up to 12 full-day reports, filling the remaining slots with the earliest relevant appointments. Check later appointments by order and verify missing delivery IDs individually. The preview flags any later dates with unqueryable appointments as partial. Start **Morning sync** for the exact dispatch selected in Inventory Audit. A **One date** lookup cannot satisfy that requirement.
- Candidates include physical manifest items, prior appointments associated with inventory or the manifest, recent missed attempts within seven days, open ASNs, pending inventory supplements and new inventory in the 72 hours leading up to the latest inventory sync. The engine carries eligible deferred candidates forward from the last morning run. It does not treat an ASN ETA as a customer appointment or enumerate the entire historical LPN report.
- Morning sync checks each distinct valid appliance order in physical inventory individually, even when all serials appear in a date search. Date searches can omit the notes. The preview shows this count. Invalid order numbers still use the verified MSN or delivery ID recovery path. Ship to Home stays separate.
- Check missed attempts first, then missing delivery IDs, conflicting outcomes, cancellations, exceptions and unmatched candidates. Deduplicate by lookup type and identifier. If the order lookup cannot confirm an expected identifier, try the known MSN or delivery ID. An empty result never proves cancellation or warehouse absence.
- Match attempts by delivery reference ID. Follow a missed appointment to a later delivery only with matching order, MSN, model and unique serial evidence for every positive-quantity merchandise line. A replacement, repeated identical models or a missing serial can leave a review item. A revisit is service work. A line cancellation applies only to that merchandise. A delivery cancellation is evaluated separately against each unit. **No new date** requires order history confirming the attempt and no observed later merchandise appointment. It still needs office review.
- Sync retains projected identifiers, dates, item evidence, events, and delivery note text in the authenticated sync report. Expand a delivery to see the notes and any explicit original, exchange or replacement references. Morning sync follows linked orders or delivery IDs one hop from tracked orders. Notes can prompt a review and never authorize a return. Notes include source, timestamps, author, PO, work order and line information when available. Audit snapshots omit the text and note metadata.
- Search the report by MARS request number. Standard DMP return creation notes are checked against the latest completed MARS export as of the report. A new audit uses its own selected MARS snapshot. A note may repeat on several deliveries. Its model and serial identify the referenced unit. An unmatched request requires verification before sending that canceled unit to MARS again.
- **Possible replacement** requires a confirmed return, a delivered original, a single later unit on the same order and model with a distinct MSN and serial, and replacement or exchange evidence. Follow the delivery IDs to check both units. Suggested links never transfer cancellations or authorize a move. A zero quantity alone never proves cancellation.
- Physical units and new serialized receipts are checked by order, model, available MSN and exact serial. Missing serial evidence triggers targeted lookups. **Serial unconfirmed** means the source could not verify that particular unit. Repeated event timestamps remain visible. A successful run updates the shared delivery view atomically and keeps historical job results. Unseen delivery IDs are never deleted. Manual checks do not update this shared view.
- One operator runs one sync at a time. **Pause after this check** or leave the page to stop scheduling requests. Reconnect and **Resume sync** to retry the unfinished lookup. A lost request can hold a claim for up to 330 seconds. Malformed data, unexpected paging or mismatched results stop the run. The initiating operator or an administrator can cancel a run. The cancelled report retains completed observations without publishing them.
- There is no scheduler. Inventory, dispatch, physical return status, labels and MARS remain separate. A future audit can compare this evidence with actual scans. A fresh dev copy replaces dev-only data.

## Sync STH/MARS

From the signed-in Ship to Home tab, open **Connect Temco → Actions → Sync STH/MARS**. Run the morning workflow for the dispatch date after refreshing inventory and the manifest. One-date sync also checks all Shakopee returns. Choose **Sync MARS only** to refresh returns and the worklist without reading schedules or orders. This uses the same connection and leaves the STH morning sync timestamp unchanged. Individual order lookups remain separate.

The last step reads the Shakopee 5288 MARS ZIP. If it fails, check access and resume in the same window. The completed STH checks stay saved. Only a successful import publishes the combined run and updates MARS inventory by request number. A missing row in this export cannot archive an older return. No request is submitted to Home Depot.

New audits require a combined morning sync. The scan uses that snapshot. Another combined sync can refresh the worklist until the next audit starts. During a walk, newly submitted returns also block duplicate labels without changing earlier scans. **MARS** on the results page includes the request number, return status and reason. Pending requests stay separate from confirmed physical moves. Check the pickup area for missing previously seen units. Shipped or received units scanned on site, ambiguous matches and conflicting dispatch plans need review. Only a unique confirmed match can explain a departure.
