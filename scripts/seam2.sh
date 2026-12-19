#!/usr/bin/env bash
# Runs the seam 2 contract checks (test/seam2): Calendar's App Package
# installed on a real Hub with OllinOne's integration harness.
#
#   scripts/seam2.sh                               # every check
#   scripts/seam2.sh -run TestCalendarInstalls     # extra args go to `go test`
#
# The harness must run from an OllinOne checkout (it builds the Hub from
# it), so this keeps one at the pinned commit in OLLINONE_DIR (default: a
# cache directory), cloned from OLLINONE_REPO, and points Go at it with a
# generated go.work. The harness writes build output into that checkout.
#
# Needs Docker with Compose v2, Go 1.24+, Node.js and npm (OllinOne's front
# end). CALENDAR_IMAGE skips building the Calendar test image (it must be
# digest-pinned and built with CALENDAR_TEST_ACCESS_TOKEN_SECONDS=3).
set -euo pipefail

# Keep in step with scripts/check-package.sh and test/seam2/go.mod.
OLLINONE_COMMIT="a6c05a09759aeb59f302ccc6bcbca41d73dd0ba2"
OLLINONE_REPO="${OLLINONE_REPO:-https://github.com/arthursyberg/OllinOne}"
OLLINONE_DIR="${OLLINONE_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/ollinone-calendar/ollinone-${OLLINONE_COMMIT:0:12}}"

root="$(cd "$(dirname "$0")/.." && pwd)"

if [ ! -d "$OLLINONE_DIR/.git" ]; then
  mkdir -p "$(dirname "$OLLINONE_DIR")"
  git clone --quiet "$OLLINONE_REPO" "$OLLINONE_DIR"
fi
if [ "$(git -C "$OLLINONE_DIR" rev-parse HEAD)" != "$OLLINONE_COMMIT" ]; then
  git -C "$OLLINONE_DIR" fetch --quiet origin "$OLLINONE_COMMIT" 2>/dev/null || git -C "$OLLINONE_DIR" fetch --quiet origin
  git -C "$OLLINONE_DIR" -c advice.detachedHead=false checkout --quiet "$OLLINONE_COMMIT"
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
cat > "$work/go.work" <<EOF
go 1.24.7

use (
	$root/test/seam2
	$OLLINONE_DIR
)
EOF

# Docker Desktop's socket belongs to root inside its VM.
if [ "$(uname -s)" = "Darwin" ]; then
  export OLLINONE_DOCKER_GID="${OLLINONE_DOCKER_GID:-0}"
fi

cd "$root/test/seam2"
GOWORK="$work/go.work" go test -tags integration -timeout 30m -v -count=1 "$@" ./...
