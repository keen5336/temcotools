"""Host-side dev controller. The web process receives no Docker or host credentials."""
import datetime
import json
import os
from pathlib import Path
import re
import secrets
import socket
import socketserver
import subprocess
import sys
import tempfile
import threading
import uuid

ROOT = Path("/srv/temcotools-dev")
PROD = ["docker", "compose", "--project-directory", "/srv/temcotools", "-f", "/srv/temcotools/docker-compose.yml"]
BASE = ["docker", "compose", "-p", "temcotools-dev", "--env-file", ".env", "-f", "ops/compose.yml"]
LIVE = ["-f", "ops/live.yml"]
DB = ["exec", "-T", "db"]
LOCAL = BASE + ["exec", "-T", "copy-db"]
CONFIRM = {"deploy": "DEPLOY DEV", "sync": "REPLACE COPY", "restart": "RESTART DEV", "live": "USE LIVE", "copy": "USE COPY"}
PUBLIC = ROOT / "socket/manager.sock"
PRIVATE = ROOT / "operator.sock"
LOCK = threading.Lock()
HIDDEN = ("DisciplinaryCase", "PaycomPointHistory", "EmployeeWarning", "RelayRecording", "AuthSession", "AuthRateLimit", "AuthAudit", "AccountCode", "FinalsLpnReview",
          "McpArtifact", "McpAuthorization", "McpClient", "McpGrant", "McpOperation", "McpToken")
BUSINESS = """RouteArchiveRun RouteArchive RouteArchiveDriver CrewScheduleCode CrewScheduleEntry CrewScheduleRow DriverPaperworkRevision
FinalsAmendment FinalsItem FinalsLpnReview FinalsReport FinalsScanLog InventoryAuditImport
InventoryAuditItem InventoryAuditScan MarsAuditReport MarsAuditScan MarsAuditSession MarsEvent
MarsImportBatch MarsUnit PickWave PickWaveItem PickWaveRouteMapping PickWaveScan
PickWaveStagingLocation RouteManifestItem RouteManifestSnapshot RouteRecon RouteReconItem
ScanListItem ScanListSession StagingLaneConfig StagingLaneRule WmsInventoryItem WmsInventorySync WmsReverseLabel""".split()
MIGRATIONS = """SELECT migration_name,checksum FROM _prisma_migrations
WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY 1;"""


def run(args, *, sql=None, source=None, target=None, env=None, timeout=180):
    # Never log arguments, query contents, or database rows.
    result = subprocess.run(args, cwd=ROOT, input=sql.encode() if sql else None, stdin=source,
                            stdout=target or subprocess.PIPE, stderr=subprocess.PIPE,
                            env=env, timeout=timeout)
    if result.returncode:
        raise RuntimeError(f"process failed ({result.returncode})")
    return result.stdout.decode().strip() if result.stdout else ""


def prod(sql):
    return run(PROD + DB + ["psql", "-XAtq", "-v", "ON_ERROR_STOP=1", "-U", "ops_tools", "-d", "ops_tools"], sql=sql)


def local(sql, name="postgres"):
    return run(LOCAL + ["psql", "-XAtq", "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", name], sql=sql)


def atomic(path, contents):
    with tempfile.NamedTemporaryFile(dir=ROOT, mode="w", delete=False) as f:
        f.write(contents)
        f.flush()
        os.fsync(f.fileno())
    os.replace(f.name, ROOT / path)


def config():
    return dict(line.split("=", 1) for line in (ROOT / ".env").read_text().splitlines() if line)


def save(values):
    atomic(".env", "".join(f"{k}={v}\n" for k, v in values.items()))


def secret():
    return secrets.token_hex(32)


def now():
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")


def status():
    path = ROOT / "status.json"
    if path.exists():
        return json.loads(path.read_text())
    c = config()
    return {"mode": c["MODE"], "build": c["BUILD_ID"], "revision": str(uuid.uuid4()),
            "synced": None, "message": "Waiting for first copy.", "busy": False}


def update(**fields):
    state = {**status(), **fields}
    atomic("status.json", json.dumps(state))
    return state


def copy_name(name):
    if not re.fullmatch(r"dev_[a-f0-9]{16}", name):
        raise ValueError("Unexpected destination")
    return name


def drop(name):
    run(LOCAL + ["dropdb", "-U", "postgres", "--if-exists", "--force", copy_name(name)])


def prepare_copy(c):
    name = copy_name(c["COPY_DB"])
    run(LOCAL + ["createdb", "-U", "postgres", name])
    with tempfile.TemporaryFile(dir=ROOT) as dump:
        run(PROD + DB + ["pg_dump", "-U", "ops_tools", "-d", "ops_tools", "-Fc", "-O", "-x",
                         "--lock-wait-timeout=10s", *[f'--exclude-table-data=public."{t}"' for t in HIDDEN]],
            target=dump)
        dump.seek(0)
        run(LOCAL + ["pg_restore", "-U", "postgres", "-d", name, "--exit-on-error", "-O", "-x"], source=dump)
    update(message="Checking the restored data and applying migrations to the new copy.")
    # No caller-supplied URL and no production network on the migration service.
    url = f"postgresql://postgres:{c['PG_SECRET']}@copy-db:5432/{name}"
    run(BASE + ["run", "--rm", "--no-deps", "-T", "-e", "DATABASE_URL", "migrate"],
        env={**os.environ, "DATABASE_URL": url, "BUILD_ID": c["BUILD_ID"]})
    if local("SELECT " + "+".join(f'(SELECT count(*) FROM "{t}")' for t in HIDDEN), name) != "0":
        raise RuntimeError("Sensitive records in copy")
    if local("""SELECT COUNT(*) FROM "User" WHERE role='admin' AND "isActive"
                AND "passwordHash" IS NOT NULL AND "passwordEnrolledAt" IS NOT NULL""", name) == "0":
        raise RuntimeError("No enabled administrator")
    if not local("SELECT 1 FROM pg_roles WHERE rolname='dev_app'"):
        local(f"CREATE ROLE dev_app LOGIN PASSWORD '{c['APP_SECRET']}'")
    local("""BEGIN;
    UPDATE "AuthPolicy" SET "legacyLoginEnabled"=false;
    UPDATE "User" SET "pinHash"='disabled:dev';
    UPDATE "LabelPrinter" SET "isActive"=false;
    REVOKE CREATE ON SCHEMA public FROM PUBLIC;
    GRANT USAGE ON SCHEMA public TO dev_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO dev_app;
    REVOKE ALL ON "User", "AuthPolicy", "AccountCode", _prisma_migrations FROM dev_app;
    GRANT SELECT ON "User", "AuthPolicy", "AccountCode" TO dev_app;
    GRANT UPDATE ("lastLoginAt","updatedAt","favoriteToolIds") ON "User" TO dev_app;
    COMMIT;""", name)


def enable_live(c):
    # Never run migrations on production. Refuse incompatible snapshots.
    current = prod(MIGRATIONS)
    if not current or local(MIGRATIONS, copy_name(c["COPY_DB"])) != current:
        raise RuntimeError("Incompatible warehouse schema")
    tables = ",".join(f'"{table}"' for table in BUSINESS)
    prod(f"""BEGIN;
    CREATE ROLE temco_dev_live LOGIN PASSWORD '{c['LIVE_SECRET']}' CONNECTION LIMIT 12;
    GRANT USAGE ON SCHEMA public TO temco_dev_live;
    GRANT SELECT (id,username,"displayName",role,"isActive","authVersion") ON "User" TO temco_dev_live;
    GRANT SELECT,INSERT,UPDATE,DELETE ON {tables} TO temco_dev_live;
    COMMIT;""")


def disable_live():
    prod("""BEGIN;
    ALTER ROLE temco_dev_live NOLOGIN;
    REVOKE ALL ON SCHEMA public FROM temco_dev_live;
    REVOKE ALL ON ALL TABLES IN SCHEMA public FROM temco_dev_live;
    DROP ROLE temco_dev_live;
    COMMIT;""")


def services(c):
    return BASE + (LIVE if c["MODE"] == "live" else [])


def up(c):
    targets = ["app", "api-relay", "label-relay", "dev-warehouse-link"]
    if c["MODE"] == "copy":
        # An older rollback image has no Copy-mode allowlist. Keep its relay offline.
        targets = ["app"]
        image = "temcotools-dev-app:" + c["BUILD_ID"]
        inventory = run(["docker", "image", "inspect", image, "--format",
                         '{{index .Config.Labels "com.temcotools.copy-inventory"}}'])
        if inventory == "restricted":
            targets.append("api-relay")
        else:
            run(BASE + ["rm", "-sf", "api-relay"])
    run(services(c) + ["up", "-d", "--wait", "--wait-timeout", "75", "--no-build",
                       "--no-deps", "--force-recreate", *targets])
    # /signin alone can be healthy even when the warehouse is unavailable.
    run(services(c) + ["exec", "-T", "app", "node", "-e", """
        const {Client} = require("pg");
        async function probe(url) {
          if (!url) throw Error();
          const db = new Client({connectionString: url, connectionTimeoutMillis: 5000});
          await db.connect();
          await db.query('SELECT id FROM "PickWave" LIMIT 1');
          await db.end();
        }
        (async () => {
          await probe(process.env.DATABASE_URL);
          if (process.env.TEMCO_DEV_MODE === "live") await probe(process.env.TEMCO_LIVE_DATABASE_URL);
        })().catch(() => process.exit(1));
    """])


def stop_live():
    run(BASE + LIVE + ["rm", "-sf", "api-relay", "label-relay", "app", "dev-warehouse-link"])


def check_build(c, tag):
    if not re.fullmatch(r"[a-f0-9]{12}-[a-f0-9]{12}", tag):
        raise ValueError("Invalid build")
    for image in ("app", "migrate"):
        labels = json.loads(run(["docker", "image", "inspect", f"temcotools-dev-{image}:{tag}",
                                 "--format", "{{json .Config.Labels}}"]))
        if (labels.get("com.temcotools.deployment-role") != "development" or
                labels.get("com.temcotools.production-eligible") != "false" or
                labels.get("org.opencontainers.image.revision") != tag):
            raise ValueError("Invalid deployment labels")
    url = f"postgresql://postgres:{c['PG_SECRET']}@copy-db:5432/{copy_name(c['COPY_DB'])}"
    run(BASE + ["run", "--rm", "--no-deps", "-T", "-e", "DATABASE_URL", "migrate",
                "node", "node_modules/prisma/build/index.js", "migrate", "status"],
        env={**os.environ, "DATABASE_URL": url, "BUILD_ID": tag})


def change(action, tag=None):
    old = config()
    new = old.copy()
    switched = enabled = False
    try:
        if action == "sync":
            new["COPY_DB"] = "dev_" + secrets.token_hex(8)
            prepare_copy(new)
        elif action == "deploy":
            check_build(old, tag)
            new["BUILD_ID"] = tag
        elif action == "live":
            new.update(MODE="live", LIVE_SECRET=secret())
            enable_live(new)
            enabled = True
        elif action == "copy":
            new.pop("LIVE_SECRET")
            new["MODE"] = "copy"
        if action not in ("restart", "deploy"):
            new["SESSION_SECRET"] = secret()
        update(message="Restarting dev services and waiting for health checks.")
        switched = True
        if old["MODE"] != new["MODE"]:
            if old["MODE"] == "live":
                stop_live()
            else:
                run(BASE + ["stop", "app"])
            local('TRUNCATE "AuthSession", "McpGrant", "McpAuthorization", "McpToken", "McpOperation", "McpArtifact" CASCADE', copy_name(new["COPY_DB"]))
        save(new)
        up(new)
        if action == "copy":
            disable_live()
    except Exception:
        if switched:
            if enabled:
                stop_live()
            save(old)
            if old["COPY_DB"] != "empty":
                up(old)
        if enabled:
            disable_live()
        if action == "sync":
            drop(new["COPY_DB"])
        raise
    if action == "sync" and old["COPY_DB"] != "empty":
        drop(old["COPY_DB"])
    return new

def authorize(req):
    actor, session = req.get("actor", ""), req.get("session", "")
    if not re.fullmatch(r"[a-zA-Z0-9_-]{1,100}", actor) or not re.fullmatch(r"[a-f0-9-]{36}", session):
        return False
    check = f"""SELECT u."authVersion" FROM "User" u WHERE u.id='{actor}' AND u.role='admin' AND u."isActive" """
    version = local(check + f"""AND EXISTS (SELECT 1 FROM "AuthSession" s WHERE s.id='{session}'
      AND s."userId"=u.id AND s."authVersion"=u."authVersion" AND s.kind='password'
      AND s."revokedAt" IS NULL AND s."expiresAt">now())""", copy_name(config()["COPY_DB"]))
    return bool(version) and version == prod(check)


def worker(action, tag=None):
    try:
        new = change(action, tag)
        message = {"deploy": "Dev build ready.", "sync": "Fresh copy ready.", "live": "Live warehouse connected. Changes are real.",
                   "copy": "Test copy connected.", "restart": "Dev services restarted."}[action]
        update(busy=False, mode=new["MODE"], build=new["BUILD_ID"], message=message,
               synced=now() if action == "sync" else status()["synced"])
    except Exception as exc:
        step = status()["message"]
        print(now(), action, type(exc).__name__, step, file=sys.stderr, flush=True)
        update(busy=False, mode=config()["MODE"], message=f"Operation failed during “{step}” Check dev service health before retrying.")


def submit(req, private=False):
    action = req.get("action")
    if action == "status":
        return status()
    with LOCK:
        state = status()
        if state["busy"] or req.get("revision") != state["revision"]:
            return {"error": "The environment changed or is busy. Reload before trying again."}
        if action not in CONFIRM or req.get("confirmation") != CONFIRM[action]:
            return {"error": "Unknown action or incorrect confirmation."}
        if action == "deploy" and (not private or not re.fullmatch(r"[a-f0-9]{12}-[a-f0-9]{12}", req.get("build", ""))):
            return {"error": "A verified operator build is required."}
        if (action in ("sync", "live", "deploy") and state["mode"] != "copy") or (action == "copy" and state["mode"] != "live"):
            return {"error": "That action is unavailable in this mode."}
        if not private and not authorize(req):
            return {"error": "A current administrator login is required."}
        print(now(), action, "operator" if private else req["actor"], flush=True)
        result = update(busy=True, revision=str(uuid.uuid4()), message={
            "deploy": "Checking the dev image and migration status.",
            "sync": "Taking a snapshot and restoring it into a new test database.",
            "restart": "Restarting dev services.", "live": "Checking schema compatibility before enabling Live.",
            "copy": "Disconnecting Live and returning to the saved copy."}[action])
        threading.Thread(target=worker, args=(action, req.get("build"))).start()
        return result


class Handler(socketserver.StreamRequestHandler):
    def handle(self):
        self.connection.settimeout(4)
        try:
            data = json.loads(self.rfile.readline(2048))
            reply = submit(data, self.server.server_address == str(PRIVATE))
        except Exception:
            reply = {"error": "Unable to verify this request. Check dev status."}
        self.wfile.write(json.dumps(reply).encode() + b"\n")


def serve():
    os.umask(0o077)
    if status()["busy"]:
        update(message="Controller interrupted. Check running services before manual recovery.")
    for path in (PUBLIC, PRIVATE):
        path.unlink(missing_ok=True)
        server = socketserver.UnixStreamServer(str(path), Handler)
        # Public here means the dev app's private read-only bind mount only.
        path.chmod(0o666 if path == PUBLIC else 0o600)
        if path == PUBLIC:
            threading.Thread(target=server.serve_forever, daemon=True).start()
        else:
            server.serve_forever()


def operator(req):
    with socket.socket(socket.AF_UNIX) as sock:
        sock.settimeout(10)
        sock.connect(str(PRIVATE))
        sock.sendall(json.dumps(req).encode() + b"\n")
        return json.loads(sock.makefile().readline(4096))


def health():
    rows = []
    for project in ("temcotools", "temcotools-dev"):
        output = run(["docker", "ps", "-a", "--filter", "label=com.docker.compose.project=" + project,
                      "--format", '{{.Names}}\t{{.ID}}\t{{.Status}}\t{{.Image}}'])
        rows.extend(line.split("\t") for line in output.splitlines())
    return rows


TOOLS = [
    {"name": "environment_status", "description": "Read production and dev service health, last snapshot and the current dev mode and revision.",
     "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False},
     "annotations": {"readOnlyHint": True}},
    {"name": "manage_development", "description": "Only with explicit approval. deploy DEPLOY DEV activates an already built, schema-compatible dev image by exact build tag in Copy mode. sync REPLACE COPY discards dev edits. live USE LIVE enables real production warehouse writes for everyone on dev. copy USE COPY disconnects Live without undoing writes. restart RESTART DEV restarts only dev app services. Use the exact current revision and check status after submitting.",
     "inputSchema": {"type": "object", "properties": {"action": {"type": "string", "enum": list(CONFIRM)},
        "confirmation": {"type": "string", "enum": list(CONFIRM.values())}, "revision": {"type": "string"}, "build": {"type": "string", "pattern": "^[a-f0-9]{12}-[a-f0-9]{12}$"}},
        "required": ["action", "revision", "confirmation"], "additionalProperties": False},
     "annotations": {"readOnlyHint": False, "destructiveHint": True, "idempotentHint": False}},
]


def mcp(req):
    method = req["method"]
    params = req.get("params", {})
    if method == "initialize":
        protocol = params.get("protocolVersion")
        versions = ("2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25")
        return {"protocolVersion": protocol if protocol in versions else versions[-1],
                "capabilities": {"tools": {}}, "serverInfo": {"name": "temco-ops", "version": "1.0.0"}}
    if method == "ping":
        return {}
    if method == "tools/list":
        return {"tools": TOOLS}
    if method != "tools/call":
        raise KeyError
    args = params.get("arguments", {})
    try:
        if params["name"] == "environment_status" and not args:
            result = {"services": health(), "dev": operator({"action": "status"})}
        elif params["name"] == "manage_development" and set(args) == ({"action", "confirmation", "revision"} | ({"build"} if args.get("action") == "deploy" else set())):
            result = operator(args)
        else:
            result = {"error": "Unknown tool or arguments."}
    except Exception:
        result = {"error": "Controller unavailable. Verify service status before retrying."}
    return {"content": [{"type": "text", "text": json.dumps(result)}], "isError": "error" in result}


def stdio():
    for line in sys.stdin:
        reply = {"jsonrpc": "2.0", "id": None}
        try:
            req = json.loads(line)
            if "id" not in req:
                continue
            reply["id"] = req["id"]
            reply["result"] = mcp(req)
        except Exception:
            reply["error"] = {"code": -32601, "message": "Invalid request or unknown method."}
        print(json.dumps(reply), flush=True)


if __name__ == "__main__":
    if sys.argv[1:] == ["serve"]:
        serve()
    elif sys.argv[1:] == ["mcp"]:
        stdio()
    elif sys.argv[1:] == ["bootstrap"] and config()["COPY_DB"] == "empty":
        update(busy=True, message="Initializing isolated database.")
        worker("sync")
        print(status()["message"])
        sys.exit(config()["COPY_DB"] == "empty")
    else:
        sys.exit("Expected serve, mcp or first-time bootstrap.")
