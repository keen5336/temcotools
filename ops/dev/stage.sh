#!/usr/bin/env bash
# Stage this checkout's UI and stores, preserving committed scripts elsewhere.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
stage=${1:?Pass an empty staging directory}
mkdir -p "$stage"
test -z "$(ls -A "$stage")"
git archive HEAD | tar -xf - -C "$stage"
git ls-files -mo --exclude-standard -z -- Dockerfile package.json package-lock.json app components lib prisma public/label-reader scripts/api-relay/workflow.css scripts/api-relay/executor.mjs scripts/api-relay/protocol.mjs scripts/api-relay/server.mjs | while IFS= read -r -d '' path; do
  if test -f "$path"; then
    mkdir -p "$stage/$(dirname "$path")"
    cp "$path" "$stage/$path"
  else
    rm -f "$stage/$path"
  fi
done
python3 - "$stage" <<'PY'
from pathlib import Path
import hashlib, sys, subprocess
root = Path(sys.argv[1])
file = root / "Dockerfile"
s = file.read_text().replace('deployment-role="production"', 'deployment-role="development"').replace('production-eligible="true"', 'production-eligible="false"')
assert s.count('production-eligible="false"') == 2 and 'FROM deps AS builder\n' in s
if 'inventoryOnly: process.env.TEMCO_DEV_MODE === "copy"' in (root / "scripts/api-relay/server.mjs").read_text():
    s = s.replace("FROM base AS runner\n", 'FROM base AS runner\nLABEL com.temcotools.copy-inventory="restricted"\n')
file.write_text(s.replace('FROM deps AS builder\n', 'FROM deps AS builder\nENV NEXT_PUBLIC_APP_URL=https://temco.dev.chronchive.com\n'))
digest = hashlib.sha256()
for p in sorted(root.rglob("*")):
    if p.is_file():
        digest.update(str(p.relative_to(root)).encode() + b"\0" + hashlib.sha256(p.read_bytes()).digest())
print(subprocess.check_output(["git", "rev-parse", "--short=12", "HEAD"], text=True).strip() + "-" + digest.hexdigest()[:12])
PY
