# TemcoTools development

[Dev](https://temco.dev.chronchive.com) runs in the separate Compose project `temcotools-dev` on the warehouse VPS. [Production](https://temco.chronchive.com) keeps its own Compose project, application image, MCP issuer and relays. Use the gray-cloud DNS-only record for this nested hostname. Caddy completes TLS at the origin.

## Using dev

Sign in with a warehouse password that was active when the copy was taken. Legacy PINs are disabled. On Desktop, administrators can use **Manage dev** or **Configuration → Development environment**. Control actions affect everyone on dev. The manager checks the admin session against the current production account before accepting a request.

- **Refresh test copy** requires `REPLACE COPY`. A one-way snapshot goes to a new private database. The manager excludes Paycom points, employee warnings, sessions, pending account codes, MCP grants and artifacts, authentication logs, rate limits and in-progress label reviews. It disables printers and legacy login, runs migrations on the candidate and checks it before retiring the old copy. The dev file manager uses separate storage. Refresh does not copy files. Test edits are discarded on success.
- **Switch to Live** requires `USE LIVE`. The red banner means warehouse edits are real. Pick waves, inventory, audits, scan lists, manifests, staging, Finals, crew, paperwork, reconciliation and MARS use the production warehouse tables. API and label relay services start. Connecting a relay can send actual WMS or print commands. Accounts, sessions, MCP authorizations, favorites, printer configuration and relay definitions remain local. Live checks account activity, role and auth version against the warehouse. The manager requires matching migration histories. It never migrates production.
- **Return to test copy** requires `USE COPY`. The saved test database returns, the live relays and warehouse link stop, and the temporary live role is removed. Live edits remain in production.
- **Restart dev services** requires `RESTART DEV`. Only dev application services are recreated. Neither database nor the host is restarted.

A refresh or mode switch ends dev sessions and requires a new dev MCP approval. Reload after reconnecting. Check the banner before doing work. Refresh the copy for account changes. Keep account administration on production.

In Copy mode, install **Connect Temco Dev** from Configuration and run it in a separate signed-in WMS or DMP tab. The Copy relay permits the standard Shakopee workbook, read-only receiving endpoints, DMP identity and the four [delivery lookups](../../docs/dmp-manager.md). Update Inventory stores results only in the dev database. The app uses a fixed program and the broker separately rejects other operations. Printers remain offline.

## MCP

- `temcotools` uses the existing production endpoint.
- `temcotools_dev` uses `https://temco.dev.chronchive.com/mcp`. Complete administrator OAuth independently for each issuer. Never reuse a production token on dev.
- `temco_ops` runs `python3 -B /srv/temcotools-dev/ops/manager.py mcp` over SSH. Use `environment_status` for service health, build and revision. Use `manage_development` with that revision, action and exact confirmation. Actions are `sync`, `live`, `copy`, `restart` and operator-only `deploy`. An accepted request runs asynchronously. Read status until idle and verify the resulting mode, build and message. After a lost response check status before any retry. This server provides no arbitrary SQL, shell or production deployment action.

## Building a dev candidate

Review the checkout first. The staging script takes committed files from HEAD plus working files under app, components, lib and prisma, plus the relay workflow CSS, executor, broker and protocol. This deliberately leaves unrelated edits under scripts out of the build. Use a clean checkout when including committed relay changes. Use an empty staging directory on the mounted development drive.

```sh
stage=$(mktemp -d /Volumes/MacDev/ProjectArchive/Development/Qualification/temco-dev.XXXXXX)
tag=$(bash ops/dev/stage.sh "$stage")
host=ubuntu@15.204.239.71
COPYFILE_DISABLE=1 tar --no-xattrs -czf - -C "$stage" . | ssh "$host" "set -e; cd /srv/temcotools-dev; mkdir src-$tag; tar xzf - -C src-$tag; mv src src-old-\$(date +%s); mv src-$tag src"
ssh "$host" "cd /srv/temcotools-dev && BUILD_ID=$tag docker compose -p temcotools-dev --env-file .env -f ops/compose.yml build app migrate"
```

Activate the exact build tag with `manage_development`, action `deploy`, confirmation `DEPLOY DEV`, and a current revision in Copy mode. The manager checks both dev image labels and migration status before activation. Roll back a schema-compatible build using the same operation with its previous tag. This deploy path rejects pending migrations. A schema-changing release needs a new migrated test database before promotion. Keep production releases separate.

## Host layout and checks

The private root is `/srv/temcotools-dev` owned by the operator with mode 0700. The 0600 environment file holds independently generated PG_SECRET, APP_SECRET and SESSION_SECRET hex strings, MODE=copy, COPY_DB=empty and BUILD_ID on first boot. The controller adds LIVE_SECRET only in Live mode. Keep secrets and snapshots on the VPS. The socket directory must be traversable by container uid 1001 and runtime/admin-files writable by that uid.

Install compose.yml, live.yml and manager.py under ops, build the images, start copy-db with the dev Compose project, then run `python3 -B ops/manager.py bootstrap` once. Install temco-dev.service under systemd and the Caddy include under /etc/caddy/sites. Validate before reloading Caddy. Only the dev application gets the read-only socket directory. Operator commands have a separate socket outside the bind mount. Never mount the Docker socket into the app.

Run `python3 -B ops/smoke.py` from the dev root for end-to-end testing. It creates isolated projects with synthetic users and two disposable databases. No production network or data is used. Check `systemctl status temco-dev` and `journalctl -u temco-dev` for controller failures. If interrupted, compare status.json, the running services and active database before recovery. Do not print .env, unsanitized Compose config, dumps or tokens.
