package app

import (
	"testing"
)

// The composition root has exactly one property worth testing: every
// service it promises is wired, and the lifecycle closes cleanly. The
// passphrase env forces the file-backed secrets store — the test never
// touches a real OS keyring.
func TestNewAssemblesAndCloses(t *testing.T) {
	t.Setenv("RV_PASSPHRASE", "test-passphrase")

	application, err := New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	for name, service := range map[string]any{
		"System":     application.System,
		"Connection": application.Connection,
		"Metadata":   application.Metadata,
		"Query":      application.Query,
		"Relation":   application.Relation,
		"Settings":   application.Settings,
	} {
		if service == nil {
			t.Errorf("%s service must be wired", name)
		}
	}

	if err := application.Close(); err != nil {
		t.Fatalf("close: %v", err)
	}
}
