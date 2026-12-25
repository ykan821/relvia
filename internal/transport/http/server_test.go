package http

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	relviaapp "github.com/ykan821/relvia/internal/app"
	"github.com/ykan821/relvia/internal/domain"
	relviadriver "github.com/ykan821/relvia/internal/driver"
	"github.com/ykan821/relvia/internal/exportdownloads"
)

// fakeConn and fakeDriver keep the endpoint test network-free.
type fakeConn struct{ relviadriver.Conn }

func (fakeConn) Ping(ctx context.Context) error { return nil }
func (fakeConn) Close() error                   { return nil }

func (fakeConn) Schemas(ctx context.Context) ([]domain.Schema, error) {
	return nil, nil
}
func (fakeConn) Tables(ctx context.Context, schema string) ([]domain.TableMeta, error) {
	return nil, nil
}
func (fakeConn) Columns(ctx context.Context, schema, table string) ([]domain.ColumnMeta, error) {
	return nil, nil
}
func (fakeConn) AllForeignKeys(ctx context.Context) ([]domain.FK, error) {
	return nil, nil
}

func (fakeConn) ForeignKeys(ctx context.Context, schema, table string) ([]domain.FK, error) {
	return nil, nil
}

type fakeDriver struct{}

func (fakeDriver) Name() string { return "fake" }
func (fakeDriver) Connect(ctx context.Context, config domain.ConnConfig) (relviadriver.Conn, error) {
	return fakeConn{}, nil
}

func newTestServer(t *testing.T) *httptest.Server {
	t.Helper()
	t.Setenv("RV_PASSPHRASE", "test-passphrase") // deterministic secret backend
	relviadriver.Register(fakeDriver{})

	application, err := relviaapp.New(t.TempDir())
	if err != nil {
		t.Fatalf("assemble app: %v", err)
	}
	t.Cleanup(func() {
		if err := application.Close(); err != nil {
			t.Logf("close store: %v", err)
		}
	})
	server := New(application, "127.0.0.1:0")
	testServer := httptest.NewServer(server.server.Handler)
	t.Cleanup(testServer.Close)
	return testServer
}

func callRPC(t *testing.T, testServer *httptest.Server, body string) map[string]any {
	t.Helper()
	res, err := testServer.Client().Post(testServer.URL+"/rpc", "application/json", strings.NewReader(body))
	if err != nil {
		t.Fatalf("post: %v", err)
	}
	defer res.Body.Close()
	var decoded map[string]any
	if err := json.NewDecoder(res.Body).Decode(&decoded); err != nil {
		t.Fatalf("decode: %v", err)
	}
	return decoded
}

func TestRPCEndToEnd(t *testing.T) {
	testServer := newTestServer(t)

	// system.ping through the reflective registry.
	ping := callRPC(t, testServer, `{"method":"system.ping"}`)
	if ping["ok"] != true {
		t.Fatalf("ping: %+v", ping)
	}

	// connection.save -> list -> test -> delete over the wire.
	saved := callRPC(t, testServer, `{"method":"connection.save","params":{
		"name":"Local","driver":"fake","host":"127.0.0.1","port":3306,
		"user":"root","database":"shop","password":"s3cret"}}`)
	if saved["ok"] != true {
		t.Fatalf("save: %+v", saved)
	}
	data := saved["data"].(map[string]any)
	if data["password"] != nil && data["password"] != "" {
		t.Fatalf("password must not cross the wire: %+v", data)
	}
	connectionID, _ := data["id"].(string)
	if connectionID == "" {
		t.Fatalf("no id assigned: %+v", data)
	}

	list := callRPC(t, testServer, `{"method":"connection.list"}`)
	listData := list["data"].([]any)
	if len(listData) != 1 {
		t.Fatalf("list: %+v", list)
	}

	test := callRPC(t, testServer, `{"method":"connection.test","params":{"id":"`+connectionID+`"}}`)
	if test["ok"] != true {
		t.Fatalf("test: %+v", test)
	}

	closed := callRPC(t, testServer, `{"method":"connection.close","params":{"id":"`+connectionID+`"}}`)
	if closed["ok"] != true {
		t.Fatalf("close: %+v", closed)
	}

	deleted := callRPC(t, testServer, `{"method":"connection.delete","params":{"id":"`+connectionID+`"}}`)
	if deleted["ok"] != true {
		t.Fatalf("delete: %+v", deleted)
	}

	// Wire contract: an empty list arrives as [], never null.
	empty := callRPC(t, testServer, `{"method":"connection.list"}`)
	if empty["data"] == nil {
		t.Fatalf("empty list must serialize as [], got null: %+v", empty)
	}
}

func TestRPCErrorShapes(t *testing.T) {
	testServer := newTestServer(t)

	unknown := callRPC(t, testServer, `{"method":"nope"}`)
	if unknown["ok"] != false || unknown["error"].(map[string]any)["code"] != "rpc.unknown_method" {
		t.Fatalf("unknown method: %+v", unknown)
	}

	// Malformed params (array into a struct request) report rpc.bad_params.
	badParams := callRPC(t, testServer, `{"method":"connection.delete","params":[1,2]}`)
	if badParams["error"].(map[string]any)["code"] != domain.ErrCodeRpcBadParams {
		t.Fatalf("bad params: %+v", badParams)
	}
}

// The SPA handler serves the embedded index; unknown paths fall back to it.
func TestSPAFallback(t *testing.T) {
	testServer := newTestServer(t)
	res, err := testServer.Client().Get(testServer.URL + "/some/route")
	if err != nil {
		t.Fatalf("get: %v", err)
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		t.Fatalf("status: %d", res.StatusCode)
	}
}

// The /rpc guard: only same-machine callers speaking JSON get in.
func TestRPCGuardsBrowserCallers(t *testing.T) {
	testServer := newTestServer(t)
	client := testServer.Client()
	const ping = `{"method":"system.ping"}`

	// A DNS-rebound request keeps the attacker's domain in Host.
	rebound, err := http.NewRequest(http.MethodPost, testServer.URL+"/rpc", strings.NewReader(ping))
	if err != nil {
		t.Fatalf("build request: %v", err)
	}
	rebound.Host = "evil.example:8787"
	res, err := client.Do(rebound)
	if err != nil {
		t.Fatalf("post: %v", err)
	}
	defer res.Body.Close()
	var body map[string]any
	if err := json.NewDecoder(res.Body).Decode(&body); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if res.StatusCode != http.StatusForbidden || body["error"].(map[string]any)["code"] != "rpc.forbidden" {
		t.Fatalf("rebound host: status=%d body=%v", res.StatusCode, body)
	}

	// A cross-site form post cannot carry the JSON content type.
	res, err = client.Post(testServer.URL+"/rpc", "application/x-www-form-urlencoded", strings.NewReader(ping))
	if err != nil {
		t.Fatalf("post form: %v", err)
	}
	defer res.Body.Close()
	body = nil
	if err := json.NewDecoder(res.Body).Decode(&body); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if res.StatusCode != http.StatusUnsupportedMediaType ||
		body["error"].(map[string]any)["code"] != "rpc.unsupported_media_type" {
		t.Fatalf("form post: status=%d body=%v", res.StatusCode, body)
	}
}

func TestIsLocalHost(t *testing.T) {
	direct := []string{
		"localhost", "LOCALHOST:8787",
		"127.0.0.1:8787", "[::1]:8787", "192.168.1.5:8787",
	}
	rebound := []string{
		"", ":8787",
		"evil.example:8787", "localhost.evil.example", "127.0.0.1.evil.example",
	}
	for _, host := range direct {
		if !isLocalHost(host) {
			t.Errorf("isLocalHost(%q) = false, want true", host)
		}
	}
	for _, host := range rebound {
		if isLocalHost(host) {
			t.Errorf("isLocalHost(%q) = true, want false", host)
		}
	}
}

// The download route proves the file readable before answering: a
// healthy export serves as an attachment and dies with its token, and
// an export whose file vanished answers the route's own 500 — never
// ServeFile's bare 404, which would lose the artifact without a trace
// in the code path that deleted it.
func TestExportDownloadFileLifecycle(t *testing.T) {
	testServer := newTestServer(t)

	healthy := exportdownloads.TempPath("csv")
	if err := os.WriteFile(healthy, []byte("a,b\n1,2\n"), 0o644); err != nil {
		t.Fatalf("write export: %v", err)
	}
	exportdownloads.Register("token-healthy", healthy, "orders.csv")
	res, err := testServer.Client().Get(testServer.URL + "/export/download?token=token-healthy")
	if err != nil {
		t.Fatalf("get: %v", err)
	}
	body, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if res.StatusCode != http.StatusOK || string(body) != "a,b\n1,2\n" {
		t.Fatalf("healthy download: status=%d body=%q", res.StatusCode, body)
	}
	if _, err := os.Stat(healthy); !os.IsNotExist(err) {
		t.Fatalf("served file must be removed, stat err=%v", err)
	}

	lost := exportdownloads.TempPath("csv")
	if err := os.WriteFile(lost, []byte("soon gone"), 0o644); err != nil {
		t.Fatalf("write export: %v", err)
	}
	exportdownloads.Register("token-lost", lost, "orders.csv")
	if err := os.Remove(lost); err != nil {
		t.Fatalf("remove export: %v", err)
	}
	res, err = testServer.Client().Get(testServer.URL + "/export/download?token=token-lost")
	if err != nil {
		t.Fatalf("get: %v", err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusInternalServerError {
		t.Fatalf("lost file: status=%d, want 500", res.StatusCode)
	}
}

func (fakeConn) Query(ctx context.Context, spec domain.QuerySpec) (domain.Result, error) {
	return domain.Result{
		Columns: []domain.ResultColumn{
			{Name: "id", Type: "BIGINT", Nullable: false},
			{Name: "status", Type: "VARCHAR", Nullable: true},
		},
		Rows: [][]any{{"9223372036854775807", spec.Table}, {int64(2), nil}},
		Page: spec.Page,
	}, nil
}

// query.exec over the wire: the filter AST must survive JSON decoding.
func TestQueryExecOverHTTP(t *testing.T) {
	testServer := newTestServer(t)

	saved := callRPC(t, testServer, `{"method":"connection.save","params":{
		"name":"Q","driver":"fake","host":"h","port":1,"user":"u","database":"d"}}`)
	connectionID := saved["data"].(map[string]any)["id"].(string)

	executed := callRPC(t, testServer, `{"method":"query.exec","params":{
		"conn_id":"`+connectionID+`","schema":"shop","table":"orders",
		"filter":{"kind":"logical","op":"and","parts":[
			{"kind":"compare","column":"status","op":"eq","value":"paid"}]},
		"order":[{"column":"id","dir":"desc"}],
		"page":{"offset":0,"limit":50},"include_total":false}}`)
	if executed["ok"] != true {
		t.Fatalf("query.exec: %+v", executed)
	}
	data := executed["data"].(map[string]any)
	rows := data["rows"].([]any)
	if len(rows) != 2 {
		t.Fatalf("rows: %+v", rows)
	}
	// Cell encoding survives the wire: bigint as string, int as number.
	first := rows[0].([]any)
	if first[0] != "9223372036854775807" || first[1] != "orders" {
		t.Fatalf("first row wrong: %+v", first)
	}
	if rows[1].([]any)[1] != nil {
		t.Fatalf("null cell must stay null: %+v", rows[1])
	}

	cancelled := callRPC(t, testServer, `{"method":"query.cancel","params":{"query_id":"any"}}`)
	if cancelled["ok"] != true {
		t.Fatalf("query.cancel: %+v", cancelled)
	}
}

func (conn fakeConn) PlanStructureChange(ctx context.Context, snapshot domain.StructureSnapshot, draft domain.StructureDraft) (domain.StructurePlan, error) {
	return domain.StructurePlan{}, nil
}

func (conn fakeConn) ReadStructureSnapshot(ctx context.Context, schema, table string) (domain.StructureSnapshot, error) {
	return domain.StructureSnapshot{}, nil
}

func (conn fakeConn) ApplyStructureChange(ctx context.Context, snapshot domain.StructureSnapshot, draft domain.StructureDraft, confirmHash string) (domain.StructureApplyResult, error) {
	return domain.StructureApplyResult{}, nil
}

// The handler derives a non-cancelling context: a closed tab or a hot
// reload disconnecting mid-plan must not abort the run — stopping is
// query.cancel's job alone (spec §5).
type planRecordingConn struct {
	entered chan struct{}
	release chan struct{}
	seen    chan error
	fakeConn
}

func (conn planRecordingConn) PlanStructureChange(ctx context.Context, snapshot domain.StructureSnapshot, draft domain.StructureDraft) (domain.StructurePlan, error) {
	conn.entered <- struct{}{}
	<-conn.release
	conn.seen <- ctx.Err()
	return domain.StructurePlan{}, nil
}

type recordingDriver struct{ conn relviadriver.Conn }

func (driver recordingDriver) Name() string { return "fake" }
func (driver recordingDriver) Connect(ctx context.Context, config domain.ConnConfig) (relviadriver.Conn, error) {
	return driver.conn, nil
}

func TestStructurePlanSurvivesDisconnectedRequest(t *testing.T) {
	testServer := newTestServer(t)
	entered := make(chan struct{})
	release := make(chan struct{})
	seen := make(chan error, 1)
	relviadriver.Register(recordingDriver{conn: planRecordingConn{
		entered: entered, release: release, seen: seen,
	}})

	saved := callRPC(t, testServer, `{"method":"connection.save","params":{
		"name":"W","driver":"fake","host":"h","port":1,"user":"u","database":"d"}}`)
	connectionID := saved["data"].(map[string]any)["id"].(string)

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan *http.Response, 1)
	go func() {
		req, _ := http.NewRequestWithContext(ctx, http.MethodPost, testServer.URL+"/rpc",
			strings.NewReader(`{"method":"structure.plan","params":{"connection_id":"`+connectionID+`","schema":"s","table":"t"}}`))
		req.Header.Set("Content-Type", "application/json")
		res, err := testServer.Client().Do(req)
		if err == nil {
			_ = res.Body.Close()
		}
		done <- res
	}()

	<-entered // the plan holds the connection; the request dies under it
	cancel()
	close(release)

	if err := <-seen; err != nil {
		t.Fatalf("the derived context must survive request cancellation, got %v", err)
	}
	cancel()
	<-done // the abandoned request answers into a dead connection
}

func TestSettingsRPCContract(t *testing.T) {
	testServer := newTestServer(t)

	initial := callRPC(t, testServer, `{"method":"settings.get"}`)
	if initial["ok"] != true {
		t.Fatalf("settings.get failed: %+v", initial)
	}
	initialData := initial["data"].(map[string]any)
	if initialData["exists"] != false {
		t.Fatalf("fresh settings.get must report exists=false, got %+v", initialData)
	}

	// Missing or non-object params must fail with rpc.bad_params instead of
	// overwriting stored settings with zero values.
	for _, body := range []string{
		`{"method":"settings.save"}`,
		`{"method":"settings.save","params":null}`,
		`{"method":"settings.save","params":"invalid"}`,
	} {
		bad := callRPC(t, testServer, body)
		if bad["ok"] != false || bad["error"].(map[string]any)["code"] != domain.ErrCodeRpcBadParams {
			t.Fatalf("%s must return rpc.bad_params, got %+v", body, bad)
		}
	}

	saved := callRPC(t, testServer, `{"method":"settings.save","params":{"theme":"dark","ui_scale":200,"grid_line":0}}`)
	if saved["ok"] != true {
		t.Fatalf("settings.save failed: %+v", saved)
	}
	savedData := saved["data"].(map[string]any)
	if savedData["theme"] != "dark" || savedData["ui_scale"] != float64(150) ||
		savedData["grid_line"] != float64(0) || savedData["header_types"] != true {
		t.Fatalf("settings.save did not normalize/preserve fields: %+v", savedData)
	}

	loaded := callRPC(t, testServer, `{"method":"settings.get"}`)
	loadedData := loaded["data"].(map[string]any)
	if loadedData["exists"] != true {
		t.Fatalf("settings.get after save must report exists=true, got %+v", loadedData)
	}
	loadedSettings := loadedData["settings"].(map[string]any)
	if loadedSettings["theme"] != "dark" || loadedSettings["ui_scale"] != float64(150) ||
		loadedSettings["grid_line"] != float64(0) {
		t.Fatalf("settings.get roundtrip mismatch: %+v", loadedSettings)
	}
}
