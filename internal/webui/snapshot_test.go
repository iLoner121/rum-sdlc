package webui

import (
	"net/http/httptest"
	"path/filepath"
	"rumsdlc/internal/app"
	"strings"
	"testing"
)

func TestSnapshotRouteBoundary(t *testing.T) {
	const host = "127.0.0.1:12345"
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	reader, err := app.NewReader(filepath.Join(root, "absent"))
	if err != nil {
		t.Fatal(err)
	}
	handler := Handler(reader, host)
	for _, path := range []string{
		"/projects/P-test/snapshot", "/projects/P-test/document?path=documents/test.md",
		"/remote-projects/snapshot", "/remote-projects/document?path=documents/test.md",
	} {
		for _, tc := range []struct {
			method, header, value string
			want                  int
		}{
			{"POST", "", "", 405}, {"PUT", "", "", 405}, {"DELETE", "", "", 405},
			{"GET", "Origin", "https://other.example", 403},
			{"GET", "Sec-Fetch-Site", "cross-site", 403},
			{"HEAD", "Host", "other.example", 403},
		} {
			req := httptest.NewRequest(tc.method, "http://"+host+"/api/v1"+path, nil)
			if tc.header == "Host" {
				req.Host = tc.value
			} else if tc.header != "" {
				req.Header.Set(tc.header, tc.value)
			}
			w := httptest.NewRecorder()
			handler.ServeHTTP(w, req)
			headers := w.Header()
			if w.Code != tc.want || headers.Get("Cache-Control") != "no-store" ||
				!strings.Contains(headers.Get("Content-Security-Policy"), "connect-src 'self';") || headers.Get("Access-Control-Allow-Origin") != "" {
				t.Fatal(path, tc, w.Code, headers)
			}
		}
	}
}
