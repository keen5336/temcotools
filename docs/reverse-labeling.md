# Reverse labeling in Inventory Manager

Use **Reverse label** on a single unit, or select up to 100 LPNs and choose **Reverse label** in the selection bar. Selections carry across searches and pages. The desktop heading checkbox selects the current page. On mobile, scan or search in **Inventory Lookup** and select units from the results.

1. **Check WMS.** Keep a signed-in WMS tab connected through **Connect Temco** on the same account. TemcoTools sends a workbook for Shakopee (warehouse 162) using today's Central date, the order number, SKU and LPN. No manual spreadsheet is needed.
2. **Approve returns.** Check each matched LPN. Clear the checkboxes for units to skip. WMS uses the reason code `Delivered` and both return references are `Home Depot`. Approval changes WMS inventory. The reason code alone establishes neither physical removal nor customer delivery. A review lasts 15 minutes and expires when the warehouse day changes.
3. **Generate labels.** This asks WMS for 203 dpi labels and changes its print status. Each returned barcode must match its LPN. TemcoTools saves the label before sending anything to a printer.
4. **Print.** Choose a destination and print directly or through the label relay. Check the physical output and match each barcode before applying a label. For a replacement, find the LPN and choose **Print saved label**. Reprinting uses the saved ZPL without repeating the WMS return.

## Exceptions and recovery

- Already processed, off-hand, ambiguous and mismatched units are held out of approval. Review them in WMS.
- If a write times out or yields an unexpected result, processing stops. Refresh Inventory Manager and verify that LPN in WMS. A claimed unit with an uncertain outcome stays held for manual reconciliation. There is no automatic reset or retry.
- If processing succeeded but generation has not started, use **View return** to continue with generation. If a printer request fails, check output before sending again.
- The next regular full **Update Inventory** compares the returned status with the inventory snapshot. Missing, unchanged or conflicting rows are flagged for review. Manual workbook imports and custom report overrides do not settle this check. No extra report runs during reverse labeling.

## Release and verification

Apply the additive `20261215010000_wms_reverse_label` migration before starting the updated app. Reload the WMS tab and run **Connect Temco** again so the browser can send the workbook as multipart form data. Dev Copy mode blocks reverse-label requests. Live mode can change warehouse records.

Run `node_modules/.bin/tsx --test scripts/reverse-label.test.ts scripts/api-relay/executor.test.mjs` for offline checks. To include the database test, apply migrations to an isolated local PostgreSQL database named `reverse_label_test` on `127.0.0.1`, unset `TEMCO_DEV_MODE` and `TEMCO_LIVE_DATABASE_URL`, and point both `DATABASE_URL` and `REVERSE_TEST_DATABASE_URL` to that database. All WMS responses in the tests are fixtures.
