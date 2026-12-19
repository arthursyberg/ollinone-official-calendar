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
