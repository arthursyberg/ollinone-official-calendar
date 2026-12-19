//go:build integration

package seam2

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/arthursyberg/OllinOne/test/integration/harness"
)

func TestCalendarInstallsAndPassesItsHealthCheck(t *testing.T) {
	t.Parallel()
	hub, admin := calendarHub(t)

	started := time.Now()
	r := installCalendar(t, admin)
	wantStatus(t, "installing Calendar", r, http.StatusCreated)
	var installed struct {
		App struct {
			ID  string `json:"id"`
			URL string `json:"url"`
		} `json:"app"`
	}
	r.JSON(t, &installed)
	if installed.App.ID != calendarID || installed.App.URL != calendarURL {
		t.Fatalf("installed %+v, want %s at %s", installed.App, calendarID, calendarURL)
	}
	// The Hub fails an install whose first health check hasn't passed
	// within 3 minutes; the 201 says it passed in time.
	t.Logf("installed and healthy in %s", time.Since(started).Round(time.Second))

	health := hub.Client(t).WithTimeout(5*time.Second).DoURL(http.MethodGet, calendarURL+"/healthz", nil)
	wantStatus(t, "Calendar's health check", health, http.StatusOK)
	if strings.TrimSpace(string(health.Body)) != "ok" {
		t.Fatalf("health check said %q, want ok", health.Body)
	}
}

func TestAUserSignsInThroughTheHubAndSeesTheirUsername(t *testing.T) {
	t.Parallel()
	hub, admin := calendarHub(t)
	wantStatus(t, "installing Calendar", installCalendar(t, admin), http.StatusCreated)
	inviteUser(t, hub, admin, "bo")

	// A browser not signed in to the Hub is asked to sign in there first,
	// then lands on the Calendar page it opened.
	browser := hub.Client(t)
	request := openCalendar(t, browser, "/?view=week")
	wantError(t, "continuing before signing in to the Hub", appSignIn(browser, request),
		http.StatusUnauthorized, "not_signed_in")
	wantStatus(t, "bo signing in to the Hub", browser.Post("/api/v1/session", map[string]string{
		"username": "bo", "password": "bo's long password",
	}), http.StatusOK)
	r, at := continueToCalendar(t, browser, request)

	if r.StatusCode != http.StatusOK || at.String() != calendarURL+"/?view=week" {
		t.Fatalf("signing in ended at %s with %s, want %s/?view=week", at, r.Status, calendarURL)
	}
	if !strings.Contains(string(r.Body), "<strong data-username>bo</strong>") {
		t.Fatalf("Calendar's page doesn't show bo as signed in:\n%s", r.Body)
	}
	var who struct {
		Username string `json:"username"`
	}
	res := me(browser)
	wantStatus(t, "bo's /api/me", res, http.StatusOK)
	res.JSON(t, &who)
	if who.Username != "bo" {
		t.Fatalf("/api/me says %+v, want bo", who)
	}

	// The session renews with the Hub once its access token runs out.
	time.Sleep(pastAccessToken)
	wantStatus(t, "bo's /api/me after renewal", me(browser), http.StatusOK)
}

func TestRestrictingAUserEndsTheirCalendarSessionAtTheNextRenewal(t *testing.T) {
	t.Parallel()
	hub, admin := calendarHub(t)
	wantStatus(t, "installing Calendar", installCalendar(t, admin), http.StatusCreated)
	bo := inviteUser(t, hub, admin, "bo")
	signInToCalendar(t, bo)

	wantStatus(t, "restricting Calendar to ana", admin.Do(http.MethodPut, "/api/v1/apps/"+calendarID+"/restriction",
		map[string]any{"restricted": true, "users": []string{"ana"}}), http.StatusOK)

	time.Sleep(pastAccessToken)
	r := me(bo)
	if r.StatusCode != http.StatusUnauthorized || !strings.Contains(string(r.Body), `"sign_in_required"`) {
		t.Fatalf("restricted bo's /api/me after renewal: %s %s, want 401 sign_in_required", r.Status, r.Body)
	}
	// Opening Calendar again sends bo to the Hub, which refuses.
	wantError(t, "restricted bo signing in again", appSignIn(bo, openCalendar(t, bo, "/")),
		http.StatusForbidden, "app_not_allowed")
}

func TestCalendarVerifiesAndConfirmsARealUserDeletionNotice(t *testing.T) {
	t.Parallel()
	hub, admin := calendarHub(t,
		harness.WithEnv("OLLINONE_USER_DELETION_GRACE", "2s"),
		harness.WithEnv("OLLINONE_CHECK_INTERVAL", "1s"),
		harness.WithEnv("OLLINONE_NOTICE_RETRY_MIN", "1s"),
	)
	wantStatus(t, "installing Calendar", installCalendar(t, admin), http.StatusCreated)
	bo := inviteUser(t, hub, admin, "bo")
	signInToCalendar(t, bo)

	// Notices the Hub didn't sign are refused.
	forged := map[string]any{"id": "user.deleted/forged", "type": "user.deleted", "app": calendarID, "subject": "2"}
	outsider := hub.Client(t)
	wantStatus(t, "an unsigned Notice", outsider.DoURL(http.MethodPost, calendarURL+"/ollinone/notices", forged),
		http.StatusUnauthorized)
	wantStatus(t, "a Notice with a bad signature", outsider.DoURLWithHeaders(http.MethodPost, calendarURL+"/ollinone/notices",
		forged, http.Header{"OllinOne-Signature": {strings.Repeat("A", 86) + "=="}}), http.StatusUnauthorized)

	del := admin.Do(http.MethodDelete, "/api/v1/users/bo", nil)
	wantStatus(t, "deleting bo", del, http.StatusAccepted)
	var deletion struct {
		ID string `json:"id"`
	}
	del.JSON(t, &deletion)

	eventually(t, 2*time.Minute, "Calendar confirming bo's User Deletion", func() string {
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
			if d.ID != deletion.ID {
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

	wantStatus(t, "deleted bo's /api/me", me(bo), http.StatusUnauthorized)
}
