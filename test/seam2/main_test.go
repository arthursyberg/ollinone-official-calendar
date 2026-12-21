//go:build integration

// Package seam2 holds Calendar's contract checks: the built App Package
// installed on a real Hub with OllinOne's integration harness, driven
// only through HTTP the way a browser and an Admin would. Run them with
// scripts/seam2.sh (see AGENTS.md).
package seam2

import (
	"os"
	"testing"

	"github.com/arthursyberg/OllinOne/test/integration/harness"
)

func TestMain(m *testing.M) {
	code := m.Run()
	harness.Cleanup()
	cleanupCalendarImage()
	os.Exit(code)
}
