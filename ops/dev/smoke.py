"""Run on the build host with two disposable databases, no production network or data."""
import base64
import hashlib
import json
import os
from pathlib import Path
import secrets
import tempfile
import urllib.error
import urllib.request

import manager as m


def exercise(root, tag):
    project = "temco-check-" + secrets.token_hex(4)
    m.ROOT = root
    (root / "ops").mkdir()
    (root / "socket").mkdir()
    (root / "runtime/admin-files").mkdir(parents=True)
    for f in ["compose.yml", "live.yml"]:
        text = (Path(__file__).parent / f).read_text()
        text = text.replace("temcotools_temco_net", project + "_warehouse").replace("127.0.0.1:4320", "127.0.0.1:4390")
        (root / "ops" / f).write_text(text)
    m.BASE = ["docker", "compose", "-p", project, "--env-file", ".env", "-f", "ops/compose.yml"]
    m.LOCAL = m.BASE + ["exec", "-T", "copy-db"]
    m.PROD = ["docker", "compose", "-p", project + "-stub", "-f", "stub.yml"]
    (root / "stub.yml").write_text(f"""
services:
  db:
    image: postgres:15-alpine
    environment:
      POSTGRES_USER: ops_tools
      POSTGRES_PASSWORD: {m.secret()}
    networks:
      default:
        aliases: [temcotools-db-1]
    healthcheck:
      test: ["CMD", "pg_isready", "-U", "ops_tools"]
      interval: 2s
  schema:
    image: temcotools-dev-migrate:{tag}
    profiles: [maintenance]
networks:
  default:
    name: {project}_warehouse
""")
    m.save(dict(PG_SECRET=m.secret(), APP_SECRET=m.secret(), SESSION_SECRET=m.secret(),
                MODE="copy", COPY_DB="empty", BUILD_ID=tag))
    assert m.PROD[-1] == "stub.yml" and "temcotools_temco_net" not in (root / "ops/live.yml").read_text()
    try:
        m.run(m.PROD + ["up", "-d", "--wait", "db"])
        m.run(m.BASE + ["up", "-d", "--wait", "copy-db"])
        pw = m.run(m.PROD + m.DB + ["printenv", "POSTGRES_PASSWORD"])
        m.run(m.PROD + ["run", "-T", "--rm", "--no-deps", "-e", "DATABASE_URL", "schema"],
              env={**os.environ, "DATABASE_URL": f"postgresql://ops_tools:{pw}@db:5432/ops_tools"})
        password = m.secret()
        salt = secrets.token_bytes(16)
        key = hashlib.scrypt(password.encode(), salt=salt, n=32768, r=8, p=3, maxmem=64*1024*1024)
        encoded = "scrypt-v1$" + "$".join(base64.urlsafe_b64encode(x).decode().rstrip("=") for x in (salt, key))
        m.prod(f"""INSERT INTO "User" (id,username,"displayName","pinHash","passwordHash","passwordEnrolledAt",role,"updatedAt")
        VALUES ('fixture','fixture','Test','disabled','{encoded}',now(),'admin',now());""")
        m.update(busy=True, message="Testing")
        m.change("sync")
        copy = m.config()["COPY_DB"]
        assert m.local(m.MIGRATIONS, copy) == m.prod(m.MIGRATIONS)
        print("PASS clean restore and migration parity", flush=True)
        origin = "https://temco.dev.chronchive.com"
        def request(path, data=None, cookie=""):
            req = urllib.request.Request("http://127.0.0.1:43900" + path,
                data=json.dumps(data).encode() if data is not None else None,
                headers={"Origin": origin, "Content-Type": "application/json", "Cookie": cookie})
            return urllib.request.urlopen(req, timeout=12)
        def login():
            response = request("/api/auth/login", {"username": "fixture", "password": password})
            return response.headers["Set-Cookie"].split(";", 1)[0]
        locations = "/api/pick-waves/locations"
        cookie = login()
        page = request("/configuration", cookie=cookie)
        body = page.read()
        print("Configuration", page.status, page.url.split("?")[0], len(body), b"Manage dev" in body, b'"mode":"copy"' in body.replace(bytes([92]),b""), flush=True)
        assert b"Manage dev" in body and b'"mode":"copy"' in body.replace(bytes([92]),b"")
        assert m.authorize({"actor": "fixture", "session": m.local('select id from "AuthSession"', copy)})
        assert not m.authorize({"actor": "other", "session": m.local('select id from "AuthSession"', copy)})
        request(locations, {"name": "TEST-COPY"}, cookie)
        count = """select count(*) from "PickWaveStagingLocation" where name="""
        assert m.local(count + "'TEST-COPY'", copy) == "1" and m.prod(count + "'TEST-COPY'") == "0"
        print("PASS dev-only settings, admin session check and copy-only writes", flush=True)
        m.change("live")
        try:
            request(locations, cookie=cookie)
            raise AssertionError("Stale cookie accepted")
        except urllib.error.HTTPError as e:
            assert e.code == 401
        live = login()
        assert b"Changes affect real warehouse records" in request("/configuration", cookie=live).read()
        request(locations, {"name": "TEST-LIVE"}, live)
        assert m.local(count + "'TEST-LIVE'", copy) == "0" and m.prod(count + "'TEST-LIVE'") == "1"
        assert m.prod("""select has_table_privilege('temco_dev_live','"User"','UPDATE')""") == "f"
        assert m.prod("""select has_table_privilege('temco_dev_live','"McpToken"','SELECT')""") == "f"
        m.prod("""UPDATE "User" SET "isActive"=false WHERE id='fixture'""")
        try:
            request(locations, cookie=live)
            raise AssertionError("Inactive user accepted")
        except urllib.error.HTTPError as e:
            assert e.code == 401
        print("PASS simulated Live writes, warning, revocation and grant isolation", flush=True)
        m.change("copy")
        assert not m.prod("select 1 from pg_roles where rolname='temco_dev_live'")
        assert m.local(count + "'TEST-COPY'", copy) == "1"
        assert m.prod(count + "'TEST-LIVE'") == "1"
        print("PASS returned to saved copy, removed Live role, kept simulated live writes", flush=True)
        try:
            m.change("sync")
            raise AssertionError("Refresh without an active admin succeeded")
        except RuntimeError as exc:
            assert "No enabled administrator" in str(exc)
        assert m.config()["COPY_DB"] == copy
        assert m.local(count + "'TEST-COPY'", copy) == "1"
        m.prod("""UPDATE "User" SET "isActive"=true WHERE id='fixture'""")
        m.change("sync")
        replacement = m.config()["COPY_DB"]
        assert replacement != copy
        assert m.local(count + "'TEST-COPY'", replacement) == "0"
        assert m.local(count + "'TEST-LIVE'", replacement) == "1"
        assert m.local('select count(*) from "AuthSession"', replacement) == "0"
        print("PASS failure preserved prior database and a healthy refresh replaced only the test copy", flush=True)
    except Exception:
        print("Failure at", m.status()["message"], flush=True)
        raise
    finally:
        m.run(m.BASE + ["down", "--remove-orphans", "-v"])
        m.run(m.PROD + ["down", "--remove-orphans", "-v"])


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(dir=m.ROOT) as temp:
        exercise(Path(temp), m.config()["BUILD_ID"])
