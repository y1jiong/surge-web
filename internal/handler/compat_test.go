package handler

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// Surge v0.13.0 rejects post-download command changes made through a proxy,
// including proxies that connect to the daemon over loopback.
func TestProxyAPIMarksForwardedRequests(t *testing.T) {
	for _, tt := range []struct {
		name       string
		remoteAddr string
		wantPeer   string
	}{
		{"remote", "192.0.2.10:1234", "192.0.2.10"},
		{"loopback", "127.0.0.1:1234", "127.0.0.1"},
		{"ipv6", "[2001:db8::1]:1234", "2001:db8::1"},
		{"missing peer", "", "unknown"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			p := newTestProxy(t, func(w http.ResponseWriter, r *http.Request) {
				if got := r.Header.Get("X-Forwarded-For"); got != tt.wantPeer {
					t.Errorf("X-Forwarded-For = %q, want %q", got, tt.wantPeer)
				}
				if got := r.Header.Get("Authorization"); got != "Bearer test-token" {
					t.Errorf("Authorization = %q", got)
				}
				w.WriteHeader(http.StatusNoContent)
			})
			req := httptest.NewRequest(http.MethodGet, "/api/list", nil)
			req.RemoteAddr = tt.remoteAddr
			// A caller must not control the forwarding identity.
			req.Header.Set("X-Forwarded-For", "127.0.0.2")
			rec := httptest.NewRecorder()
			p.ServeMux().ServeHTTP(rec, req)
			if rec.Code != http.StatusNoContent {
				t.Fatalf("status = %d, body: %s", rec.Code, rec.Body.String())
			}
		})
	}
}

func TestProxyAPIForwardsSettingsRestriction(t *testing.T) {
	const body = `{"categories":{"before":[],"value":[{"name":"test","post_download_command":"echo test"}]}}`
	const message = "post-download commands can only be changed from the local host\n"
	for _, method := range []string{http.MethodPost, http.MethodPut, http.MethodPatch} {
		t.Run(method, func(t *testing.T) {
			p := newTestProxy(t, func(w http.ResponseWriter, r *http.Request) {
				if r.URL.RequestURI() != "/settings?test=1" || r.Method != method {
					t.Errorf("unexpected request: %s %s", r.Method, r.URL.RequestURI())
				}
				data, err := io.ReadAll(r.Body)
				if err != nil || string(data) != body {
					t.Errorf("request body = %q, err = %v", data, err)
				}
				if r.Header.Get("Content-Type") != "application/json" {
					t.Error("missing JSON content type")
				}
				if strings.TrimSpace(r.Header.Get("X-Forwarded-For")) == "" {
					t.Error("request could bypass Surge's direct-loopback restriction")
					w.WriteHeader(http.StatusOK)
					return
				}
				http.Error(w, strings.TrimSpace(message), http.StatusForbidden)
			})
			req := httptest.NewRequest(method, "/api/settings?test=1", strings.NewReader(body))
			req.RemoteAddr = "127.0.0.1:1234"
			rec := httptest.NewRecorder()
			p.ServeMux().ServeHTTP(rec, req)
			if rec.Code != http.StatusForbidden || rec.Body.String() != message {
				t.Fatalf("status/body = %d %q, want 403 %q", rec.Code, rec.Body.String(), message)
			}
		})
	}
}
