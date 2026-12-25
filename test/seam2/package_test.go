//go:build integration

package seam2

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
)

const (
	calendarID   = "fyi.ollinone.calendar"
	calendarName = "Calendar"
	// The test image treats Hub access tokens as lasting this long
	// (CALENDAR_TEST_ACCESS_TOKEN_SECONDS in the Dockerfile), so a session
	// renews within a test instead of after 15 minutes.
	testAccessTokenSeconds = 3
	pastAccessToken        = (testAccessTokenSeconds + 1) * time.Second
)

var (
	imageOnce     sync.Once
	imageRef      string
	imageErr      error
	registryName  string
	builtImageTag string
)

// repoRoot is the Calendar checkout this file lives in.
func repoRoot() string {
	_, file, _, _ := runtime.Caller(0)
	return filepath.Clean(filepath.Join(filepath.Dir(file), "..", ".."))
}

// calendarImage returns a digest-pinned reference to a Calendar test image,
// built once per test binary. CALENDAR_IMAGE overrides it (it must have been
// built with CALENDAR_TEST_ACCESS_TOKEN_SECONDS=3).
func calendarImage(t testing.TB) string {
	t.Helper()
	imageOnce.Do(func() {
		if ref := os.Getenv("CALENDAR_IMAGE"); ref != "" {
			imageRef = ref
			return
		}
		imageRef, imageErr = buildCalendarImage()
	})
	if imageErr != nil {
		t.Fatalf("building the Calendar image: %v", imageErr)
	}
	return imageRef
}

// buildCalendarImage builds the test image and pushes it to a throwaway
// registry on 127.0.0.1, which gives it the digest an App Package needs.
//
// Docker Desktop's engine can't reach a registry on the host's 127.0.0.1,
// so the push fails there. With its containerd image store the built image
// already carries the digest, and the Hub skips the pull of an image the
// engine has, so that digest is used instead.
func buildCalendarImage() (string, error) {
	registryName = "calendar-seam2-registry-" + randomHex(6)
	if out, err := exec.Command("docker", "run", "--detach", "--name", registryName,
		"--publish", "127.0.0.1::5000", "registry:3").CombinedOutput(); err != nil {
		return "", fmt.Errorf("starting a throwaway registry: %v\n%s", err, out)
	}
	var addr string
	for range 50 {
		out, err := exec.Command("docker", "port", registryName, "5000").Output()
		addr = strings.TrimSpace(strings.SplitN(string(out), "\n", 2)[0])
		if err == nil && addr != "" {
			break
		}
		time.Sleep(200 * time.Millisecond)
	}
	if addr == "" {
		return "", fmt.Errorf("the throwaway registry published no port")
	}

	repo := addr + "/ollinone-calendar"
	builtImageTag = repo + ":" + randomHex(6)
	build := exec.Command("docker", "build", "--quiet",
		"--build-arg", fmt.Sprintf("CALENDAR_TEST_ACCESS_TOKEN_SECONDS=%d", testAccessTokenSeconds),
		"--tag", builtImageTag, ".")
	build.Dir = repoRoot()
	if out, err := build.CombinedOutput(); err != nil {
		return "", fmt.Errorf("docker build: %v\n%s", err, out)
	}

	var pushErr error
	for range 30 {
		out, err := exec.Command("docker", "push", "--quiet", builtImageTag).CombinedOutput()
		if err == nil {
			pushErr = nil
			break
		}
		pushErr = fmt.Errorf("docker push: %v\n%s", err, out)
		time.Sleep(300 * time.Millisecond)
	}
	if pushErr != nil {
		fmt.Fprintf(os.Stderr, "seam2: %v\nseam2: using the digest of the local image instead (Docker Desktop)\n", pushErr)
	}

	out, err := exec.Command("docker", "image", "inspect", "--format",
		"{{range .RepoDigests}}{{println .}}{{end}}", builtImageTag).Output()
	if err != nil {
		return "", fmt.Errorf("inspecting %s: %v", builtImageTag, err)
	}
	for _, d := range strings.Fields(string(out)) {
		if strings.HasPrefix(d, repo+"@sha256:") {
			return d, nil
		}
	}
	if pushErr != nil {
		return "", fmt.Errorf("%w\nand the local image has no digest (turn on Docker Desktop's containerd image store, or run on Linux)", pushErr)
	}
	return "", fmt.Errorf("%s has no digest from the registry: %q", builtImageTag, out)
}

func cleanupCalendarImage() {
	if builtImageTag != "" {
		_ = exec.Command("docker", "image", "rm", "--force", builtImageTag).Run()
	}
	if registryName != "" {
		_ = exec.Command("docker", "rm", "--force", "--volumes", registryName).Run()
	}
}

// calendarSource makes a Git repository holding Calendar's App Package
// (apps/calendar) with the test image filled in, and returns its .git path
// for harness.WithCommunitySource.
func calendarSource(t testing.TB) string {
	t.Helper()
	// Not t.TempDir: the Hub reads it as another user.
	dir, err := os.MkdirTemp("", "calendar-source-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })

	appDir := filepath.Join(dir, "apps", "calendar")
	if err := copyDir(filepath.Join(repoRoot(), "apps", "calendar"), appDir); err != nil {
		t.Fatalf("copying the App Package: %v", err)
	}
	manifest := filepath.Join(appDir, "ollinone.yaml")
	raw, err := os.ReadFile(manifest)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(manifest, []byte(strings.ReplaceAll(string(raw), "{{IMAGE}}", calendarImage(t))), 0o644); err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{
		{"init", "--quiet", dir},
		{"-C", dir, "add", "-A"},
		// Without maintenance, which would go on in the background while the modes are set.
		{"-C", dir, "-c", "maintenance.auto=false", "-c", "user.name=Calendar Tests", "-c", "user.email=tests@ollinone.invalid", "commit", "--quiet", "-m", "Publish Calendar"},
	} {
		if out, err := exec.Command("git", args...).CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
	}
	if err := filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		mode := fs.FileMode(0o644)
		if d.IsDir() {
			mode = 0o755
		}
		return os.Chmod(path, mode)
	}); err != nil {
		t.Fatal(err)
	}
	return filepath.Join(dir, ".git")
}

func copyDir(src, dst string) error {
	return filepath.WalkDir(src, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(src, path)
		if err != nil {
			return err
		}
		target := filepath.Join(dst, rel)
		if d.IsDir() {
			return os.MkdirAll(target, 0o755)
		}
		b, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		return os.WriteFile(target, b, 0o644)
	})
}

func randomHex(n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b)
}
