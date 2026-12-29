//go:build integration

package seam2

import (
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
	if !strings.Contains(string(r.Body), `"username":"bo"`) { // the browser app's boot data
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

	waitForDeletionConfirmed(t, admin, deletion.ID)

	wantStatus(t, "deleted bo's /api/me", me(bo), http.StatusUnauthorized)
}

// bo creates an event before the Uninstall and finds it after the
// reinstall: Calendar starts on the data the Hub kept.
func TestUninstallAndReinstallKeepTheUsersData(t *testing.T) {
	t.Parallel()
	hub, admin := calendarHub(t)
	wantStatus(t, "installing Calendar", installCalendar(t, admin), http.StatusCreated)
	bo := inviteUser(t, hub, admin, "bo")
	signInToCalendar(t, bo)
	created := bo.DoURL(http.MethodPost, calendarURL+"/api/events", map[string]any{
		"title":    "Kept across reinstall",
		"start":    "2026-06-16T09:00:00Z",
		"end":      "2026-06-16T10:00:00Z",
		"timeZone": "UTC",
	})
	wantStatus(t, "bo creating an event", created, http.StatusCreated)
	var event struct {
		ID string `json:"id"`
	}
	created.JSON(t, &event)

	wantStatus(t, "uninstalling Calendar", uninstallCalendar(t, admin), http.StatusNoContent)

	kept := keptData(t, admin)
	if len(kept) != 1 || kept[0].AppID != calendarID || kept[0].Bytes == nil || *kept[0].Bytes <= 0 || kept[0].UninstalledAt == nil {
		t.Fatalf("kept App Data after Uninstall = %+v, want Calendar's", kept)
	}

	// Calendar starts on the kept data: its migrations run again on it.
	wantStatus(t, "reinstalling Calendar", installCalendar(t, admin), http.StatusCreated)
	if kept := keptData(t, admin); len(kept) != 0 {
		t.Fatalf("kept App Data listed after reinstalling: %+v", kept)
	}
	// The Uninstall took the Hub's tokens for bo's session with it: the
	// session ends at its renewal (not stuck on "Hub unavailable"), and bo
	// signs in again.
	time.Sleep(pastAccessToken)
	wantStatus(t, "bo's old session after reinstalling", me(bo), http.StatusUnauthorized)
	again := hub.Client(t)
	wantStatus(t, "bo signing in to the Hub", again.Post("/api/v1/session", map[string]string{
		"username": "bo", "password": "bo's long password",
	}), http.StatusOK)
	signInToCalendar(t, again)
	var who struct {
		Username string `json:"username"`
	}
	r := me(again)
	wantStatus(t, "bo's /api/me after reinstalling", r, http.StatusOK)
	r.JSON(t, &who)
	if who.Username != "bo" {
		t.Fatalf("/api/me says %+v, want bo", who)
	}
	found := again.DoURL(http.MethodGet, calendarURL+"/api/events/"+event.ID, nil)
	wantStatus(t, "bo's event after reinstalling", found, http.StatusOK)
	var after struct {
		Title string `json:"title"`
	}
	found.JSON(t, &after)
	if after.Title != "Kept across reinstall" {
		t.Fatalf("bo's event after reinstalling = %+v, want the one made before", after)
	}
}

type keptApp struct {
	AppID         string     `json:"appId"`
	UninstalledAt *time.Time `json:"uninstalledAt"`
	Bytes         *int64     `json:"bytes"`
}

func keptData(t *testing.T, admin *harness.Client) []keptApp {
	t.Helper()
	r := admin.Get("/api/v1/kept-data")
	wantStatus(t, "listing kept App Data", r, http.StatusOK)
	var out struct {
		KeptData []keptApp `json:"keptData"`
	}
	r.JSON(t, &out)
	return out.KeptData
}

func TestOfficialCalendarShopInstallPersonalExportAndAdminIsolation(t *testing.T) {
	t.Parallel()
	hub, admin := officialCalendarHub(t)

	shop := admin.Get("/api/v1/shop")
	wantStatus(t, "listing the Shop", shop, http.StatusOK)
	var listing struct {
		Apps []struct {
			ID         string `json:"id"`
			Source     string `json:"source"`
			Unreviewed bool   `json:"unreviewed"`
		} `json:"apps"`
	}
	shop.JSON(t, &listing)
	var found bool
	for _, app := range listing.Apps {
		if app.ID == calendarID {
			found = true
			if app.Source != "official" || app.Unreviewed {
				t.Fatalf("Calendar in Shop = %+v, want source official and unreviewed false", app)
			}
		}
	}
	if !found {
		t.Fatalf("Calendar (%s) not listed in Shop: %+v", calendarID, listing.Apps)
	}

	wantStatus(t, "installing Official Calendar", installCalendar(t, admin), http.StatusCreated)
	bo := inviteUser(t, hub, admin, "bo")
	signInToCalendar(t, bo)
	signInToCalendar(t, admin)

	const title = "Bo's private appointment"
	created := bo.DoURL(http.MethodPost, calendarURL+"/api/events", map[string]any{
		"title":    title,
		"start":    "2026-06-16T09:00:00Z",
		"end":      "2026-06-16T10:00:00Z",
		"timeZone": "UTC",
	})
	wantStatus(t, "bo creating a personal event", created, http.StatusCreated)
	var event struct {
		ID string `json:"id"`
	}
	created.JSON(t, &event)

	boExport := bo.DoURL(http.MethodGet, calendarURL+"/api/me/export", nil)
	wantStatus(t, "bo's /api/me/export", boExport, http.StatusOK)
	if !strings.Contains(string(boExport.Body), title) {
		t.Fatalf("bo's export does not contain %q:\n%s", title, boExport.Body)
	}

	// Admin isolation: ana (the Hub Admin) has no special access to bo's personal data.
	wantStatus(t, "Admin reading bo's event", admin.DoURL(http.MethodGet, calendarURL+"/api/events/"+event.ID, nil), http.StatusNotFound)

	anaCals := admin.DoURL(http.MethodGet, calendarURL+"/api/calendars", nil)
	wantStatus(t, "Admin's /api/calendars", anaCals, http.StatusOK)
	if strings.Contains(string(anaCals.Body), title) || strings.Contains(string(anaCals.Body), `"bo"`) {
		t.Fatalf("Admin's /api/calendars leaked bo's data:\n%s", anaCals.Body)
	}

	anaOcc := admin.DoURL(http.MethodGet, calendarURL+"/api/occurrences?start=2026-06-16T00:00:00Z&end=2026-06-17T00:00:00Z&timeZone=UTC", nil)
	wantStatus(t, "Admin's /api/occurrences", anaOcc, http.StatusOK)
	if strings.Contains(string(anaOcc.Body), title) || strings.Contains(string(anaOcc.Body), event.ID) {
		t.Fatalf("Admin's /api/occurrences leaked bo's event:\n%s", anaOcc.Body)
	}

	anaExport := admin.DoURL(http.MethodGet, calendarURL+"/api/me/export", nil)
	wantStatus(t, "Admin's /api/me/export", anaExport, http.StatusOK)
	if strings.Contains(string(anaExport.Body), title) || strings.Contains(string(anaExport.Body), event.ID) {
		t.Fatalf("Admin's /api/me/export leaked bo's event:\n%s", anaExport.Body)
	}
}

func TestRestoringCalendarErasesDeletedUsersAgain(t *testing.T) {
	t.Parallel()
	hub, admin := officialCalendarHub(t,
		harness.WithEnv("OLLINONE_USER_DELETION_GRACE", "2s"),
		harness.WithEnv("OLLINONE_CHECK_INTERVAL", "1s"),
		harness.WithEnv("OLLINONE_NOTICE_RETRY_MIN", "1s"),
	)
	wantStatus(t, "installing Official Calendar", installCalendar(t, admin), http.StatusCreated)
	bo := inviteUser(t, hub, admin, "bo")
	signInToCalendar(t, bo)
	signInToCalendar(t, admin)

	const title = "Bo's backed-up event"
	created := bo.DoURL(http.MethodPost, calendarURL+"/api/events", map[string]any{
		"title":    title,
		"start":    "2026-06-16T09:00:00Z",
		"end":      "2026-06-16T10:00:00Z",
		"timeZone": "UTC",
	})
	wantStatus(t, "bo creating a personal event", created, http.StatusCreated)
	var event struct {
		ID string `json:"id"`
	}
	created.JSON(t, &event)

	backupID := takeBackup(t, admin)

	del := admin.Do(http.MethodDelete, "/api/v1/users/bo", nil)
	wantStatus(t, "deleting bo", del, http.StatusAccepted)
	var deletion struct {
		ID string `json:"id"`
	}
	del.JSON(t, &deletion)

	waitForDeletionConfirmed(t, admin, deletion.ID)
	wantStatus(t, "deleted bo's /api/me", me(bo), http.StatusUnauthorized)
	wantStatus(t, "Admin reading deleted bo's event", admin.DoURL(http.MethodGet, calendarURL+"/api/events/"+event.ID, nil), http.StatusNotFound)

	// Restoring the backup from before bo's deletion must re-erase bo and
	// confirm the deletion again without exposing bo's data.
	restoreCalendar(t, admin, backupID)
	waitForDeletionConfirmed(t, admin, deletion.ID)

	wantStatus(t, "Admin reading erased bo's event after restore", admin.DoURL(http.MethodGet, calendarURL+"/api/events/"+event.ID, nil), http.StatusNotFound)
	anaOcc := admin.DoURL(http.MethodGet, calendarURL+"/api/occurrences?start=2026-06-16T00:00:00Z&end=2026-06-17T00:00:00Z&timeZone=UTC", nil)
	wantStatus(t, "Admin's /api/occurrences after restore", anaOcc, http.StatusOK)
	if strings.Contains(string(anaOcc.Body), title) || strings.Contains(string(anaOcc.Body), event.ID) {
		t.Fatalf("Admin's /api/occurrences after restore leaked bo's event:\n%s", anaOcc.Body)
	}
}
