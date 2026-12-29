# Managed API relays

Open **Configuration** from Relay or your account menu. Install **Connect
Temco** once, then run it on a signed-in external system. It sends only the
page's origin and pathname to the loader, without a referrer, query string,
fragment, DOM content or cookies. The server selects one enabled matching relay
and serves its current injection code. Unsupported or ambiguous pages refuse
injection. The script checks the actual tab before running admin-authored code.

Choose **Connect** in the injected panel and approve the Temco account shown in
the pairing window. Keep that external tab and a signed-in TemcoTools tab open.
The header's Relay menu shows each system's status across tools. Configuration
lists connected tabs, upstream account identifiers, and disconnect controls.
External pages must allow the script, WebSocket and popup under their CSP/COOP
policies; this feature does not bypass those policies.

## Administration

Only current, active **administrators** can read or save `/admin/api-relays` and
its `/api/admin/api-relays` API. Manager access to printers/templates does not
grant relay management. Definitions contain:

- A stable ID and display name; an explicit enabled flag.
- Exact HTTPS origins (no wildcards or paths) and a canonical pathname prefix.
  `/ops` matches `/ops` and `/ops/orders`, not `/ops-other`. Overlapping rules
  for the same origin are rejected, including disabled rules.
- A site-relative GET endpoint returning signed-in identity JSON and its stable
  account ID field, such as `subject` or `user.id`.
- Named operations with labels, HTTP methods, relative paths, optional headers,
  JSON body templates, scalar defaults and timeouts.
- Injection JavaScript defining `function startTemcoSiteRelay(config)`. The
  default calls `startDmpRelay(config)`, the shared, system-independent browser
  executor. Customize the function to add site-specific UI/setup. This source
  executes with the external page's privileges. It is public loader code and
  must contain no credentials or private server configuration. The server
  compiles it for syntax without executing it; compilation is not proof of
  behavior on a particular external site.

Save explicitly applies one revision. A stale editor gets a conflict. Each
successful save records the actor, complete snapshot and operation ID in
append-only history. Loading history creates a draft; save it to make a new
revision. A repeated identical operation ID returns the original receipt. An
uncertain response requires reading current state, with no automatic save retry.
New definitions start disabled. Disable a definition and save to stop new
connections/dispatch. Old installed code must reconnect after a revision change.

Until an admin saves `dmp`, the existing `DMP_ORIGINS`, `DMP_IDENTITY_PATH`,
`DMP_IDENTITY_SUBJECT_PATH` and `DMP_API_OPERATIONS` settings define virtual DMP
revision 0. Reads create no rows. A saved DMP definition replaces these defaults,
including when it is disabled. The default origin remains
`https://dmp.extapps.homedepot.com`, identity `/identity/me` field `subject`, and
DMP deliveries for location `5288`. Existing DMP-only bookmarks still use the
current DMP definition; install Connect Temco to activate other systems.

For the daily list, use `deliveries` with `deliveryDate` and optional `locationNumber`.
Each individual lookup calls `GET /api/dashboard/v1/driversDeliveries` with one query
parameter. The relay returns each DMP response separately because the fields may differ.

| Operation | Example input | Query parameter |
| --- | --- | --- |
| `delivery_by_id` | `{"deliveryId":"151610477"}` | `DeliveryID` |
| `delivery_by_order_number` | `{"orderNumber":"WN80679029"}` | `OrderNumber` |
| `delivery_by_ms_number` | `{"msNumber":"AGSHA02RBV"}` | `MSNumber` |

## Named operations and other pages

```json
{
  "lookup": {
    "label": "Look up order",
    "path": "/api/orders/{orderNumber}"
  },
  "search": {
    "label": "Search inventory",
    "method": "POST",
    "path": "/api/inventory/search",
    "headers": { "Content-Type": "application/json" },
    "body": { "query": { "$param": "query" } },
    "timeoutMs": 30000
  }
}
```

These example endpoints require qualification against the intended system.
Path parameters are URL-encoded; `$param` body values retain their scalar types.
Callers cannot choose arbitrary methods, destinations or authentication headers.

Every Temco client page under the shared layout can use `useApiRelays()` from
`components/api-relay/ApiRelayProvider.tsx`: `status`, `refresh`, `disconnect`,
and `request(connectionId, operationName, parameters)`. The API Relays tool is a
generic operation workbench, retaining the DMP delivery date/location controls.
For a server-side domain route, derive `RelayOwner` from the authenticated user
and `apiRelaySessionId`, then call `requestViaRelay()` in
`lib/api-relay/service.ts`. Never accept a caller-supplied owner or use the raw
broker control API to bypass current definition validation.

## Ownership and dispatch

Connections belong to the paired Temco user and creating login session. Other
sessions of the same user can see/use them; other users cannot list, request or
disconnect them. A 256-bit pairing token is hashed in memory, exact-origin,
single-use and expires after 90 seconds. The popup verifies its opener, nonce,
site and current definition revision. Tokens appear only in postMessage and the
first WebSocket frame, never a URL or browser storage.

The shared provider checks status/renews its session lease every 10 seconds,
independent of menu or page visibility. A lease lasts 30 minutes and each
connection lasts at most eight hours. Logout revokes that login's connections.
Loss of all Temco tabs or background timer suspension can expire the lease.
Unknown broker availability clears confirmed status rather than showing stale
connections as online.

The broker obtains fresh authorization from the app before redeeming a managed
pairing and before every job leaves its queue. Disabled/changed rules, inactive
users, missing authorization or an authorization outage prevent dispatch. Work
that may have changed the external system is never replayed.
The external executor also checks the actual page origin/path before fetching
and verifies upstream identity initially, periodically, and before/after calls.

The broker runs one WMS job per tab and two across all WMS tabs. Local
board actions have a separate serial queue per tab. Other relays allow four
concurrent jobs per tab. Each tab has at most 32 pending jobs, bounded queue/request
timeouts, cancellation, out-of-order IDs and 2 MiB text/JSON responses. Redirects
and off-origin paths fail. Authentication cookies stay in their original tab.
No request or response is persisted. Re-running the bookmark cannot replace an
executor with in-flight work; it asks the operator to wait for the original
result. An unresponsive tab gets 60 seconds to acknowledge a queued offer.
An expired offer cannot start work on wake. Keep the source and Temco tabs
active in browser performance settings to reduce the chance of suspension.
On a browser freeze, the relay parks the connection for up to the lease
duration. Only unsent jobs stay queued. On wake, a single-use secret held
in page memory restores the same connection after fresh authorization and
an account check. The server stores only its hash. A discarded tab requires
Connect Temco again.

Transient session failures pause work and retry twice. Confirmed sign-out,
account changes and revocations still close the connection. Only safe reads
can retry after dispatch, up to twice within the original deadline. WMS uses
an explicit list including order inquiry, route data and the inventory report.
No work is reassigned to another tab. Verify uncertain edits in WMS.

## Local setup and future deployment

Apply migration `20261117020000_managed_api_relays`. Run the app and
`npm run api-relay` with the same `SESSION_SECRET` (at least 32 characters).

```dotenv
API_RELAY_PUBLIC_ORIGIN=https://temco.chronchive.com
API_RELAY_INTERNAL_URL=http://api-relay:3003
# On the broker; used for current binding/account checks:
API_RELAY_APP_URL=http://app:3000
```

The broker no longer requires a static DMP-origin list; a live one-use pairing
token admits a managed origin, and the app revalidates its definition. In local
development, HTTP loopback origins are allowed; a production HTTP fixture needs
explicit `API_RELAY_ALLOW_LOCALHOST=1`. Production requires HTTPS by default.
The development executor uses port 3003, overridable by
`API_RELAY_PUBLIC_PORT`. Configure the public origin when using another app port.

Compose keeps the broker on loopback. Caddy must route the existing exact
`/api/api-relay/ws` path to the broker and all other routes to Next. Never expose
`/control`; the internal authorization route requires the derived control key
and returns 404 without it. Deploy the app and API relay broker together when
relay code changes, using matching relay code in an authorized maintenance
window. Validate live external-system behavior and physical printing separately from migration and service health.

Run `npm run test:api-relay`, `npm run test:relay` and `npm run test:favorites`.
For PostgreSQL tests, apply all migrations to the disposable fixture database
and set `API_RELAY_TEST_DATABASE_URL` to `relay_qa` at `127.0.0.1:55475`.


## WMS blocker review

The WMS site program is managed separately from the Next.js loader. To build
the **revision 9** upgrade draft locally, pass the current WMS definition JSON
(the single object from `relays.manager`) to Node.

```sh
node scripts/api-relay/build-wms-blockers.mjs < wms-definition.json > wms-draft.js
node --test scripts/api-relay/wms-blockers.test.mjs
```

The builder only generates JavaScript. It refuses other revisions. A release
requires saving the reviewed draft as the WMS injection program through relay
management while preserving the current operations and checking the base
revision. Reload **Connect Temco** after saving.

**Scan Blockers** reads board counts. **Clear all blockers** opens a review of
the blocked routes for the selected date. A route can also be reviewed alone.
No schedule changes occur before confirmation. The relay reads the selected
routes again and skips changed lines. A WMS rejection of line removal triggers
one attempt to unschedule that stop, which can remove unblocked items as well.
Entries with only a stop ID are identified before approval. An unconfirmed reply
stops the batch. Check the affected stop in WMS before starting a new review.

## Relay Debugger

Run Connect Temco again after upgrading, then pair with an active Temco admin
account. Select Debug, Start recording, perform the task on the connected site
and press Stop. Expand a call to inspect it. Uncheck unrelated requests, give
the session a non-sensitive task name and save the selection. Exclude repeats
compares masked samples, so review the selection before saving. The recorder
never replays an operation. Performing the task itself has its usual effects.

Only the current tab's Fetch and XHR calls within supported same-origin API
paths are eligible. Identity and sign-in endpoints are excluded. Navigations,
iframes, workers, WebSockets, requests made via previously retained network
functions and some native downloads can be absent. File bodies, headers and
raw text are never saved. JSON is sampled with item, depth and field limits.
Treat paths and field names as untrusted and review them before saving.
Numbers and strings are masked except for selected operational fields.
A pending entry was still in flight when capture ended.

Capture lasts up to five minutes and holds up to 100 calls. Stop restores
the original browser functions. Review expires after ten minutes, and tab
freeze, disconnect or navigation discards unsaved work. Server validation
checks the current session, admin role and relay revision at Start and Save.
The broker issues a single recording ID per start. Never retry an uncertain
save without checking the list first. Recordings live on the instance database,
are owner-scoped, expire after 30 days and are purged on listing. Open Relay
Debugger from the account menu to filter or delete them. MCP actions are
relays.debug.list, relays.debug.get and relays.debug.delete (params.id for
detail and delete). MCP cannot start a recording.

### Paycom attendance and absences

Run Connect Temco on the signed-in Paycom dashboard under
https://www.paycomonline.net/v4/cl/web.php/ or either Exception Points report
page. Pair as an administrator or Driver Manager in production. Open **Points** and press **Get points**.
The default is the past year through today in Chicago. Paycom restricts each
request to six months, so longer searches use consecutive, non-overlapping
periods with six employees per batch. A failed period cancels the whole
report. On Leave is optional. Terminated employees are excluded.

The tab validates every exception sum against its employee's reported total.
No total means Paycom omitted that employee in every period. Explicit zero
remains zero. The report includes expired exceptions. CSV exports all employees
in the selected report, even when search is active.

Select **Exceptions** to see the date, employee, exception and points for
each event, newest first. Zero-point exceptions stay visible. An override
with no reported amount shows as unavailable. **Export exceptions CSV**
includes every exception in the report, even while filtered.

For the default year choose **Review in Employee Warnings**. The review
opens on **Exceptions**. Switch to **Employee totals** to compare totals,
then choose **Save points history** in the review window. Custom periods are
for lookup and export only. Saving updates the selected employees by Paycom
code, including employees with no warnings. Open an employee to see dated
exceptions, expiration, overrides and observed changes. Dates on rows are
exception dates. History timestamps show when the report was run. Overrides
already present on first import can have an unknown original amount. Missing
entries are marked no longer listed only when inside the new period. The
lookup retains older events outside the period and shows each total as of its
own report. There are no Paycom writes or manual point adjustments.

The two windows exchange the report through a dedicated message channel.
Only explicit save persists totals, employee names and codes, dated exception
facts and opaque event keys. Comments, punch IDs, shift times and supervisor
details are excluded. The broker only checks access. Dev copies exclude
both points and warnings.

Debug is admin-only. Record, stop and save before navigating away. Only masked
request structure and timing are available in saved recordings.

### Employee Warnings

Pair on the Paycom dashboard as an administrator or Driver Manager. Choose **Employee
Warnings → Scan active employees** and keep both windows open. Each run checks
the document list for each active employee in sequence, excluding people on
leave and terminated employees. Only exact Employee Warning PDFs with matching
employee and document identifiers are eligible for download.

The lookup compares each saved document's version and last modification time
before downloading. Rotating download URLs do not trigger another read. When
either marker is absent, the browser compares the PDF fingerprint instead.
New, changed and previously unsaved documents go through review. Stop scan
keeps completed drafts for review. Unavailable files and failed lists are
reported and retried on the next scan. Removing or changing a document in
Paycom never automatically deletes or replaces a saved warning.

PDF.js reads the embedded text in the first three pages locally. The reader
matches each form heading independently and checks the employee code against
the active roster. A mismatched employee code or unavailable file is skipped.
Both **Discipline Type (Terms Only on PAF)** and **Discipline/Document Type**
map to **Discipline Type**. For incomplete rows, **Open PDF** opens the original
locally for manual entry. Check subsequent pages for a warning after a cover sheet.
No OCR runs. **Verify all** checks rows with both Discipline Type and Area. Editing a row clears its
check. **Clear selection** keeps the drafts. Only **Save selected** writes
the checked rows to the lookup. On Home, open **Disciplinary Cases → Paycom records**.
Search for an employee, date, exception or warning. Sorting and searching preserve
each employee’s full history. Expand a row to review forms and point changes. The lookup stores employee name and
code, Discipline Type, Area, optional EE Department, Form Date and Date of Instance with an
opaque deduplication key and revision fingerprint. Only administrators can remove a warning from TemcoTools. The original stays in Paycom. PDF files and narratives stay out of the lookup.

## Close Route Recon

Open Connect Temco on the signed-in WMS tab. Choose **Actions → Close Route
Recon**, select the original dispatch date and scan open routes. Dev Copy
shows a read-only Shakopee preview. In production, select only drivers who
have returned and choose **Close selected routes**. The workflow acts on the
current WMS session locally. It adds no broker write operations.

A shared board read tracks dispatch IDs and checks the selected date, driver
and route. Ordinary open stops use the WMS confirmation form. Handle any
missed, skipped or exceptional outcomes flagged for review in WMS, then
scan again. Only **Not Checked-In** enables unload check-in. A nonzero
balance is visible and permits reconciliation. Exceptions or failed eligibility
checks hold the affected driver. Closure requires checkout evidence.

Stop lets in-flight requests finish. A pending request marker in tab session
storage prevents automatic replay after a lost reply. If WMS has not advanced
after three minutes, verify the route directly in WMS and scan again from
the same tab. Keep the tab open through final verification.

### Disciplinary cases and Form 195

In production, admins and employees assigned the Driver Manager job role
open Disciplinary Cases from Home or Favorites. User access is sufficient.
Both can review and save Paycom Points and Employee Warnings. Select an employee,
then Attendance or Safety. Check the incidents that belong together and
prepare one form. The most recent selected date supplies Date of Instance.
Review the generated details for all included dates. Attendance and Safety
each support one open incident bundle at a time. Unchecked incidents remain available for later review.
History shows saved cases and prior forms.
The review uses saved Paycom records. The date on a form separates earlier
points from later exceptions. A first review starts at coaching and later
groups move at most one step. The reviewer chooses the actual level. Confirm
excused time, prior communication and any reset before preparing paperwork.

For a separate write-up, choose **+ Manual case** and select a saved employee.
Enter a short title and date of instance. Use **Save draft** to finish later.
Choose the discipline type, area and department, enter the details and action,
then verify the case and choose **Mark ready**. The title stays in TemcoTools.
Manual cases can coexist for the same employee. They leave attendance entries
and safety alerts available for review. Changes to an employee’s name require
another review. Routine point updates do not invalidate a manual case.

**Drafts** and **Ready** show one row per case. Search by title, employee,
code, area or date to open the right write-up. The Form 195 picker uses the
same search and only offers reviewed, current cases.

Use Add safety alerts to preview a Samsara Safety Events by Driver PDF locally
or add a manual entry. Check Eastern times and employee codes. Select individual
alerts or use **Select all ready**, then **Save selected**. Unmatched and
incomplete rows stay in the preview for review. Editing a row clears its
selection. Same employee, minute, vehicle and behavior identify
one alert. Reimporting preserves saved drafts and their original review status.
Check the current Samsara status and video separately. No PDF is saved.

Save a draft or verify the fields and mark it ready. Open the signed-in
https://forms.temco.ai/form/195/submit-form page, run Connect Temco,
choose the case and click Fill. The five-minute popup uses a single
origin-bound handoff. There is no general Forms API, recording or submission.
The reviewed case supplies Shakopee’s division, region and both manager
emails. Form Date uses the Central calendar day when you click Fill. Date of
Instance uses the latest selected incident or the manual case date. Review
the employee, department, dates and contacts. Check your submitter email.
Collect commitments and signatures manually. Return to the case
to mark it handled. Refresh Paycom separately to bring back the signed form.
If the form or directory changes, check the entries manually before retrying.

### Read-only employee history over MCP

A production admin client with `temco.read` can use these saved-data actions.
Lists take an offset and limit, defaulting to 25 records and capped at 100.
Use the returned nextOffset until it is null.

- `paycom.employees` searches by name or code and returns point totals and warning counts.
- `paycom.records` takes employeeCode and returns warnings, exceptions and their change history.
  Point values use actual points. A missing total stays null and an explicit zero stays zero.
- `disciplinary.cases` lists grouped cases, optionally filtered by employeeCode, source and state.
- `disciplinary.case` takes caseId and returns the saved draft and linked incidents. The
  evidenceChanged flag indicates that the employee’s saved evidence has changed or is missing.
  For manual cases, this check uses employee identity. Filter the list by source
  `Manual` to see titles and dates of instance.
- `disciplinary.alerts` lists unassigned safety alerts, optionally filtered by employeeCode.

Imports, case changes and form actions remain in the interactive workflow.
