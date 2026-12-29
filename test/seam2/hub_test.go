//go:build integration

package seam2

import (
	"crypto/hmac"
	"crypto/sha1"
	"encoding/base32"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os/exec"
	"strings"
	"testing"
	"time"

	"github.com/arthursyberg/OllinOne/test/integration/harness"
)

const calendarURL = "https://calendar." + harness.Domain

// calendarHub starts a real Hub whose Community Source offers Calendar's
// App Package, with its first Admin "ana" signed in.
func calendarHub(t *testing.T, opts ...harness.Option) (*harness.Hub, *harness.Client) {
	t.Helper()
	return startCalendarHub(t, harness.WithCommunitySource(calendarSource(t)), opts...)
}

// officialCalendarHub starts a real Hub whose Official Source offers
// Calendar's App Package, with its first Admin "ana" signed in.
func officialCalendarHub(t *testing.T, opts ...harness.Option) (*harness.Hub, *harness.Client) {
	t.Helper()
	return startCalendarHub(t, harness.WithOfficialSource(calendarSource(t)), opts...)
}

func startCalendarHub(t *testing.T, source harness.Option, opts ...harness.Option) (*harness.Hub, *harness.Client) {
	t.Helper()
	opts = append([]harness.Option{source}, opts...)
	hub := harness.Start(t, opts...)
	// Registered after the harness's own cleanup, so it runs first, while
	// Calendar's container is still there; the harness logs only the Hub's
	// Compose services.
	t.Cleanup(func() {
		if t.Failed() {
			logCalendarContainers(t, hub.Project())
		}
	})
	return hub, setUpAdmin(t, hub, "ana")
}

// logCalendarContainers logs the tail of each Calendar container the Hub
// started (App containers carry the Hub's instance and App labels).
func logCalendarContainers(t *testing.T, project string) {
	out, err := exec.Command("docker", "container", "ls", "--all", "--quiet",
		"--filter", "label=ollinone.instance="+project,
		"--filter", "label=ollinone.app="+calendarID).Output()
	if err != nil {
		t.Logf("listing Calendar's containers: %v", err)
		return
	}
	for _, id := range strings.Fields(string(out)) {
		logs, err := exec.Command("docker", "logs", "--tail", "200", id).CombinedOutput()
		if err != nil {
			t.Logf("logs of Calendar container %s: %v", id, err)
		}
		t.Logf("logs of Calendar container %s:\n%s", id, logs)
	}
}

func installCalendar(t *testing.T, admin *harness.Client) *harness.Response {
	t.Helper()
	return admin.WithTimeout(5*time.Minute).Post("/api/v1/apps", map[string]any{"appId": calendarID})
}

func uninstallCalendar(t *testing.T, admin *harness.Client) *harness.Response {
	t.Helper()
	return admin.WithTimeout(2*time.Minute).Do(http.MethodDelete, "/api/v1/apps/"+calendarID, nil)
}

func takeBackup(t *testing.T, admin *harness.Client) string {
	t.Helper()
	r := admin.WithTimeout(5*time.Minute).Post("/api/v1/backups", nil)
	wantStatus(t, "taking a backup", r, http.StatusCreated)
	var out struct {
		Backup struct {
			ID string `json:"id"`
		} `json:"backup"`
	}
	r.JSON(t, &out)
	if out.Backup.ID == "" {
		t.Fatalf("backup response had no id: %s", r.Body)
	}
	return out.Backup.ID
}

func restoreCalendar(t *testing.T, admin *harness.Client, backupID string) {
	t.Helper()
	r := admin.WithTimeout(5*time.Minute).Post("/api/v1/backups/"+backupID+"/restore", map[string]string{"app": calendarID})
	wantStatus(t, "restoring Calendar from backup", r, http.StatusNoContent)
}

func waitForDeletionConfirmed(t *testing.T, admin *harness.Client, deletionID string) {
	t.Helper()
	eventually(t, 2*time.Minute, "Calendar confirming User Deletion", func() string {
		r := admin.Get("/api/v1/user-deletions")
		wantStatus(t, "listing User Deletions", r, http.StatusOK)
		var list struct {
			Deletions []struct {
				ID       string `json:"id"`
				Complete bool   `json:"complete"`
				Apps     []struct {
					ID          string     `json:"id"`
					Attempts    int        `json:"attempts"`
					LastError   string     `json:"lastError"`
					ConfirmedAt *time.Time `json:"confirmedAt"`
				} `json:"apps"`
			} `json:"deletions"`
		}
		r.JSON(t, &list)
		for _, d := range list.Deletions {
			if d.ID != deletionID {
				continue
			}
			for _, a := range d.Apps {
				if a.ID != calendarID {
					continue
				}
				if a.ConfirmedAt != nil && d.Complete {
					return ""
				}
				return fmt.Sprintf("not confirmed yet (attempts %d, last error %q)", a.Attempts, a.LastError)
			}
			return "Calendar is not among the deletion's Apps"
		}
		return "the deletion is not listed"
	})
}

// setUpAdmin creates the Hub's first Admin, with the second factor every
// Admin needs, and returns a client signed in as them.
func setUpAdmin(t *testing.T, hub *harness.Hub, username string) *harness.Client {
	t.Helper()
	c := hub.SetupClient(t)
	r := c.Post("/api/v1/setup", map[string]string{"username": username, "password": "a long admin password"})
	wantStatus(t, "starting setup", r, http.StatusCreated)
	var started struct {
		SetupToken  string `json:"setupToken"`
		RecoveryKit struct {
			RecoveryCode string `json:"recoveryCode"`
		} `json:"recoveryKit"`
	}
	r.JSON(t, &started)
	wantStatus(t, "completing setup", c.Post("/api/v1/setup/complete", map[string]string{
		"setupToken":   started.SetupToken,
		"recoveryCode": started.RecoveryKit.RecoveryCode,
	}), http.StatusOK)

	r = c.Post("/api/v1/me/second-factor", nil)
	wantStatus(t, "starting the second factor", r, http.StatusCreated)
	var sf struct {
		Secret string `json:"secret"`
	}
	r.JSON(t, &sf)
	wantStatus(t, "confirming the second factor",
		c.Post("/api/v1/me/second-factor/confirm", map[string]string{"code": totp(t, sf.Secret)}),
		http.StatusNoContent)
	return c
}

// totp is the current authenticator code for a base32 secret (RFC 6238,
// SHA-1, 6 digits, 30 s).
func totp(t *testing.T, secret string) string {
	t.Helper()
	key, err := base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(secret)
	if err != nil {
		t.Fatalf("decoding authenticator secret: %v", err)
	}
	var msg [8]byte
	binary.BigEndian.PutUint64(msg[:], uint64(time.Now().Unix()/30))
	mac := hmac.New(sha1.New, key)
	mac.Write(msg[:])
	sum := mac.Sum(nil)
	off := sum[len(sum)-1] & 0x0f
	return fmt.Sprintf("%06d", (binary.BigEndian.Uint32(sum[off:])&0x7fffffff)%1_000_000)
}

// inviteUser has the Admin invite a User, who joins; returns a browser
// signed in to the Hub as them.
func inviteUser(t *testing.T, hub *harness.Hub, admin *harness.Client, username string) *harness.Client {
	t.Helper()
	r := admin.Post("/api/v1/invites", nil)
	wantStatus(t, "inviting "+username, r, http.StatusCreated)
	var invite struct {
		Token string `json:"token"`
	}
	r.JSON(t, &invite)
	c := hub.Client(t)
	wantStatus(t, username+" joining", c.Post("/api/v1/join", map[string]string{
		"token": invite.Token, "username": username, "password": username + "'s long password",
	}), http.StatusCreated)
	return c
}

// follow GETs rawURL and follows redirects, as a browser would.
func follow(t *testing.T, c *harness.Client, rawURL string) (*harness.Response, *url.URL) {
	t.Helper()
	u, err := url.Parse(rawURL)
	if err != nil {
		t.Fatal(err)
	}
	for range 12 {
		r := c.DoURL(http.MethodGet, u.String(), nil)
		if r.StatusCode < 300 || r.StatusCode >= 400 {
			return r, u
		}
		next, err := u.Parse(r.Header.Get("Location"))
		if err != nil {
			t.Fatalf("redirect from %s to %q: %v", u, r.Header.Get("Location"), err)
		}
		u = next
	}
	t.Fatalf("too many redirects, last at %s", u)
	return nil, nil
}

// openCalendar opens a Calendar page in a browser without a Calendar
// session, which ends on the Hub's sign-in page; returns its request id.
func openCalendar(t *testing.T, c *harness.Client, path string) string {
	t.Helper()
	r, at := follow(t, c, calendarURL+path)
	if r.StatusCode != http.StatusOK || at.Host != "hub."+harness.Domain || at.Path != "/app-sign-in" {
		t.Fatalf("opening Calendar at %s ended at %s with %s %s, want the Hub's /app-sign-in", path, at, r.Status, r.Body)
	}
	request := at.Query().Get("request")
	if request == "" {
		t.Fatalf("no sign-in request in %s", at)
	}
	return request
}

// appSignIn does what the Hub's sign-in page does for a signed-in User.
func appSignIn(c *harness.Client, request string) *harness.Response {
	return c.Post("/api/v1/app-sign-in", map[string]string{"request": request})
}

// continueToCalendar approves the sign-in request and follows the browser
// back to Calendar.
func continueToCalendar(t *testing.T, c *harness.Client, request string) (*harness.Response, *url.URL) {
	t.Helper()
	r := appSignIn(c, request)
	wantStatus(t, "continuing to Calendar", r, http.StatusOK)
	var next struct {
		Redirect string `json:"redirect"`
	}
	r.JSON(t, &next)
	return follow(t, c, next.Redirect)
}

// signInToCalendar signs a Hub-signed-in browser in to Calendar.
func signInToCalendar(t *testing.T, c *harness.Client) {
	t.Helper()
	r, at := continueToCalendar(t, c, openCalendar(t, c, "/"))
	if r.StatusCode != http.StatusOK || at.String() != calendarURL+"/" {
		t.Fatalf("signing in to Calendar ended at %s with %s %s", at, r.Status, r.Body)
	}
}

// me is Calendar's /api/me as c sees it.
func me(c *harness.Client) *harness.Response {
	return c.DoURL(http.MethodGet, calendarURL+"/api/me", nil)
}

func createPersonalEvent(t *testing.T, c *harness.Client, title string) string {
	t.Helper()
	created := c.DoURL(http.MethodPost, calendarURL+"/api/events", map[string]any{
		"title":    title,
		"start":    "2026-06-16T09:00:00Z",
		"end":      "2026-06-16T10:00:00Z",
		"timeZone": "UTC",
	})
	wantStatus(t, "creating a personal event", created, http.StatusCreated)
	var event struct {
		ID string `json:"id"`
	}
	created.JSON(t, &event)
	return event.ID
}

func wantEventHiddenFromAdmin(t *testing.T, admin *harness.Client, eventID, title string) {
	t.Helper()
	wantStatus(t, "Admin reading another user's event",
		admin.DoURL(http.MethodGet, calendarURL+"/api/events/"+eventID, nil), http.StatusNotFound)
	anaOcc := admin.DoURL(http.MethodGet,
		calendarURL+"/api/occurrences?start=2026-06-16T00:00:00Z&end=2026-06-17T00:00:00Z&timeZone=UTC", nil)
	wantStatus(t, "Admin's /api/occurrences", anaOcc, http.StatusOK)
	if strings.Contains(string(anaOcc.Body), title) || strings.Contains(string(anaOcc.Body), eventID) {
		t.Fatalf("Admin's /api/occurrences leaked event %s (%s):\n%s", eventID, title, anaOcc.Body)
	}
}

func errorCode(t *testing.T, r *harness.Response) string {
	t.Helper()
	var body struct {
		Error json.RawMessage `json:"error"`
	}
	r.JSON(t, &body)
	var obj struct {
		Code string `json:"code"`
	}
	if json.Unmarshal(body.Error, &obj) == nil && obj.Code != "" {
		return obj.Code
	}
	var s string
	_ = json.Unmarshal(body.Error, &s)
	return s
}

func wantStatus(t *testing.T, what string, r *harness.Response, status int) {
	t.Helper()
	if r.StatusCode != status {
		t.Fatalf("%s: got %s %s, want %d", what, r.Status, r.Body, status)
	}
}

func wantError(t *testing.T, what string, r *harness.Response, status int, code string) {
	t.Helper()
	if r.StatusCode != status || errorCode(t, r) != code {
		t.Fatalf("%s: got %s %s, want %d %s", what, r.Status, r.Body, status, code)
	}
}

// eventually retries fn until it returns "" or timeout passes.
func eventually(t *testing.T, timeout time.Duration, what string, fn func() string) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for {
		reason := fn()
		if reason == "" {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s: %s", what, reason)
		}
		time.Sleep(500 * time.Millisecond)
	}
}
