//go:build integration

package seam2

import (
	"net/http"
	"strings"
	"testing"
	"time"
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
