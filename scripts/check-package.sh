#!/usr/bin/env bash
# Runs OllinOne's ollinone-package-check on apps/calendar.
#
#   scripts/check-package.sh                 # check the package
#   scripts/check-package.sh -previous DIR   # also check it as an update of DIR
#
# The manifest is a template: `{{IMAGE}}` is filled in with $IMAGE, or a
# placeholder digest (the checker never pulls images). Needs Go 1.24+.
set -euo pipefail

# OllinOne has no released checker binary; pin the module by commit.
CHECKER="github.com/arthursyberg/OllinOne/cmd/ollinone-package-check@a6c05a09759a"
IMAGE="${IMAGE:-ghcr.io/arthursyberg/ollinone-calendar@sha256:0000000000000000000000000000000000000000000000000000000000000000}"

root="$(cd "$(dirname "$0")/.." && pwd)"
rendered="$(mktemp -d)"
trap 'rm -rf "$rendered"' EXIT

cp -R "$root/apps/calendar/." "$rendered/"
sed -i.bak "/^ *image: /s|{{IMAGE}}|${IMAGE}|" "$rendered/ollinone.yaml"
rm "$rendered/ollinone.yaml.bak"

go run "$CHECKER" "$@" "$rendered"
