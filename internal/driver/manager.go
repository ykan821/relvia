package driver

import (
	"context"
	"reflect"
	"strings"
	"sync"
	"time"

	"github.com/ykan821/relvia/internal/domain"
)

// idleTimeout closes pooled connections that went unused for a while;
// recycleInterval is the reaper's tick.
const (
	idleTimeout     = 5 * time.Minute
	recycleInterval = 1 * time.Minute
)

// managedEntry is one pooled connection with its lifecycle bookkeeping.
type managedEntry struct {
	conn     Conn
	config   domain.ConnConfig // the config the pool was built from
	lastUsed time.Time
}

// Tracker reports the connection IDs storage still knows about. Pooled
// IDs it omits are orphans — their config row is gone. An error means
// "unknown", never "nothing is tracked".
type Tracker func(ctx context.Context) (map[string]struct{}, error)

// Manager pools connections by connection ID: repeated metadata and
// query calls reuse one open connection instead of re-dialing. A config
// change invalidates the pool; the reaper closes idle pools and — when
// a tracker is set — pools whose ID no longer exists in storage.
type Manager struct {
	mutex      sync.Mutex
	entries    map[string]*managedEntry
	tracker    Tracker
	stopReaper chan struct{}
	stopOnce   sync.Once
}

// NewManager starts the reaper. A non-nil tracker turns the reaper
// into an orphan sweeper; nil leaves only idle pools reaped.
func NewManager(tracker Tracker) *Manager {
	manager := &Manager{entries: map[string]*managedEntry{}, stopReaper: make(chan struct{})}
	if tracker != nil {
		manager.tracker = tracker
	}
	go manager.reapLoop()
	return manager
}

// Get returns a pooled connection for the config, dialing on first use
// or after a config change. The returned Conn is shared: callers must
// not close it.
func (manager *Manager) Get(ctx context.Context, config domain.ConnConfig) (Conn, error) {
	manager.mutex.Lock()
	var stale Conn // released after unlock — see the note in reapIdle
	defer func() {
		if stale != nil {
			_ = stale.Close() // cleanup path: replacement is what matters
		}
	}()
	defer manager.mutex.Unlock()

	if entry, ok := manager.entries[config.ID]; ok {
		if reflect.DeepEqual(entry.config, config) {
			entry.lastUsed = time.Now()
			return entry.conn, nil
		}
		// Config changed: drop the stale pool, dial fresh below.
		stale = entry.conn
		delete(manager.entries, config.ID)
	}

	drv, err := Lookup(config.Driver)
	if err != nil {
		return nil, err
	}
	conn, err := drv.Connect(ctx, config)
	if err != nil {
		return nil, err
	}
	if config.ReadOnly {
		conn = &readOnlyConn{Conn: conn, host: config.Host, port: config.Port}
	}
	manager.entries[config.ID] = &managedEntry{conn: conn, config: config, lastUsed: time.Now()}
	return conn, nil
}

// Remove drops the pooled connection for id and closes it in the
// background — sql.DB.Close waits for in-flight queries, and the caller
// (connection deletion) must not block on a long-running one. A missing
// id is a no-op; the reaper backstops if the close never completes.
func (manager *Manager) Remove(id string) {
	manager.mutex.Lock()
	entry, ok := manager.entries[id]
	delete(manager.entries, id)
	manager.mutex.Unlock()
	if !ok {
		return
	}
	go func() { _ = entry.conn.Close() }() // cleanup path: the delete result is what matters
}

// Close stops the reaper and releases every pooled connection.
func (manager *Manager) Close() {
	manager.stopOnce.Do(func() { close(manager.stopReaper) })
	manager.mutex.Lock()
	expired := make([]Conn, 0, len(manager.entries))
	for id, entry := range manager.entries {
		expired = append(expired, entry.conn)
		delete(manager.entries, id)
	}
	manager.mutex.Unlock()
	// Close outside the lock: database/sql Close waits for in-flight
	// queries — holding the mutex through that would block every Get.
	for _, conn := range expired {
		_ = conn.Close() // cleanup path at shutdown
	}
}

func (manager *Manager) reapLoop() {
	ticker := time.NewTicker(recycleInterval)
	defer ticker.Stop()
	for {
		select {
		case <-manager.stopReaper:
			return
		case <-ticker.C:
			manager.reapIdle()
			manager.reapUntracked()
		}
	}
}

func (manager *Manager) reapIdle() {
	manager.evict(func(_ string, entry *managedEntry) bool {
		return time.Since(entry.lastUsed) <= idleTimeout
	})
}

// reapUntracked closes pools whose ID the tracker no longer reports —
// the backstop for removals the Delete path did not reach (races,
// future callers). A tracker failure skips the sweep entirely.
func (manager *Manager) reapUntracked() {
	if manager.tracker == nil {
		return
	}
	tracked, err := manager.tracker(context.Background())
	if err != nil {
		return
	}
	manager.evict(func(id string, _ *managedEntry) bool {
		_, ok := tracked[id]
		return ok
	})
}

// evict removes entries the keep predicate rejects and closes them
// outside the lock: database/sql Close waits for in-flight queries — a
// slow one would otherwise block every Get for its whole duration. The
// entry is already gone; waiters dial fresh.
func (manager *Manager) evict(keep func(id string, entry *managedEntry) bool) {
	manager.mutex.Lock()
	expired := make([]Conn, 0)
	for id, entry := range manager.entries {
		if !keep(id, entry) {
			expired = append(expired, entry.conn)
			delete(manager.entries, id)
		}
	}
	manager.mutex.Unlock()
	for _, conn := range expired {
		_ = conn.Close() // cleanup path: reaping is best-effort
	}
}

// readOnlyConn enforces the connection-level read-only policy at the
// driver manager boundary so every driver and caller shares one write
// gate. Database-side read-only flags (such as MySQL's
// transaction_read_only) do not cover DDL or session statements.
type readOnlyConn struct {
	Conn
	host string
	port int
}

func (conn *readOnlyConn) readOnlyError() error {
	return domain.NewError(domain.ErrCodeConnReadOnly,
		map[string]any{"host": conn.host, "port": conn.port}, "")
}

func (conn *readOnlyConn) ApplyChanges(_ context.Context, _ domain.ChangeSet) (domain.ApplyResult, error) {
	return domain.ApplyResult{}, conn.readOnlyError()
}

func (conn *readOnlyConn) ApplyStructureChange(
	_ context.Context, _ domain.StructureSnapshot, _ domain.StructureDraft, _ string,
) (domain.StructureApplyResult, error) {
	return domain.StructureApplyResult{}, conn.readOnlyError()
}

func (conn *readOnlyConn) ExecSql(ctx context.Context, statement, schema string, rowCap int) (domain.Result, error) {
	if !isReadOnlySQL(statement) {
		return domain.Result{}, conn.readOnlyError()
	}
	return conn.Conn.ExecSql(ctx, statement, schema, rowCap)
}

type sqlTokenKind int

const (
	sqlTokenWord sqlTokenKind = iota
	sqlTokenLParen
	sqlTokenRParen
	sqlTokenSemicolon
	sqlTokenOther
)

type sqlToken struct {
	kind sqlTokenKind
	text string
}

// isReadOnlySQL permits only a single read-only statement. It rejects
// DDL, DML, session/transaction control, stacked statements, and MySQL
// executable comments (/*! ... */) that can run arbitrary statements.
func isReadOnlySQL(statement string) bool {
	tokens, ok := tokenizeReadOnlySQL(statement)
	if !ok || len(tokens) == 0 {
		return false
	}
	return isReadOnlyTokens(tokens)
}

func tokenizeReadOnlySQL(statement string) ([]sqlToken, bool) {
	var tokens []sqlToken
	for i := 0; i < len(statement); {
		ch := statement[i]
		if isASCIIWhitespace(ch) {
			i++
			continue
		}
		if next, skipped, ok := skipSQLComment(statement, i); skipped {
			if !ok {
				return nil, false
			}
			i = next
			continue
		}
		if ch == '\'' || ch == '"' || ch == '`' {
			next, ok := skipSQLQuoted(statement, i, ch)
			if !ok {
				return nil, false
			}
			tokens = append(tokens, sqlToken{kind: sqlTokenOther})
			i = next
			continue
		}
		if isSQLWordStart(ch) {
			start := i
			for i < len(statement) && isSQLWordPart(statement[i]) {
				i++
			}
			tokens = append(tokens, sqlToken{kind: sqlTokenWord, text: strings.ToUpper(statement[start:i])})
			continue
		}
		tokens = append(tokens, singleCharSQLToken(ch))
		i++
	}
	return tokens, true
}

func isASCIIWhitespace(ch byte) bool {
	return ch == ' ' || ch == '\t' || ch == '\n' || ch == '\r' || ch == '\f' || ch == '\v'
}

func isSQLWordStart(ch byte) bool {
	return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch == '_'
}

func isSQLWordPart(ch byte) bool {
	return isSQLWordStart(ch) || (ch >= '0' && ch <= '9')
}

func singleCharSQLToken(ch byte) sqlToken {
	switch ch {
	case '(':
		return sqlToken{kind: sqlTokenLParen}
	case ')':
		return sqlToken{kind: sqlTokenRParen}
	case ';':
		return sqlToken{kind: sqlTokenSemicolon}
	default:
		return sqlToken{kind: sqlTokenOther}
	}
}

// skipSQLComment advances past a SQL line or block comment. MySQL
// executable comments (/*! ... */) and unterminated block comments fail
// closed (ok=false).
func skipSQLComment(statement string, start int) (next int, skipped bool, ok bool) {
	if statement[start] == '#' || (statement[start] == '-' && start+1 < len(statement) && statement[start+1] == '-') {
		newline := strings.IndexByte(statement[start:], '\n')
		if newline == -1 {
			return len(statement), true, true
		}
		return start + newline + 1, true, true
	}
	if statement[start] == '/' && start+1 < len(statement) && statement[start+1] == '*' {
		if start+2 < len(statement) && statement[start+2] == '!' {
			return 0, true, false
		}
		end := strings.Index(statement[start+2:], "*/")
		if end == -1 {
			return 0, true, false
		}
		return start + 2 + end + 2, true, true
	}
	return start, false, true
}

func skipSQLQuoted(statement string, start int, quote byte) (int, bool) {
	for i := start + 1; i < len(statement); i++ {
		if quote != '`' && statement[i] == '\\' {
			i++
			continue
		}
		if statement[i] != quote {
			continue
		}
		if i+1 < len(statement) && statement[i+1] == quote {
			i++
			continue
		}
		return i + 1, true
	}
	return 0, false
}

func isReadOnlyTokens(tokens []sqlToken) bool {
	// Allow only an optional trailing semicolon; reject stacked statements.
	if tokens[len(tokens)-1].kind == sqlTokenSemicolon {
		tokens = tokens[:len(tokens)-1]
	}
	if len(tokens) == 0 {
		return false
	}
	for _, tok := range tokens {
		if tok.kind == sqlTokenSemicolon {
			return false
		}
	}
	return isReadOnlyQueryTokens(tokens)
}

func isReadOnlyQueryTokens(tokens []sqlToken) bool {
	i := 0
	for i < len(tokens) && tokens[i].kind == sqlTokenLParen {
		i++
	}
	if i >= len(tokens) || tokens[i].kind != sqlTokenWord {
		return false
	}
	switch tokens[i].text {
	case "SELECT", "SHOW", "DESCRIBE", "DESC", "TABLE", "VALUES":
		return true
	case "EXPLAIN":
		return isReadOnlyExplain(tokens[i+1:])
	case "WITH":
		return isReadOnlyWith(tokens[i+1:])
	default:
		return false
	}
}

func isReadOnlyExplain(tokens []sqlToken) bool {
	if len(tokens) == 0 {
		return false
	}
	i := 0
	for i < len(tokens) && tokens[i].kind == sqlTokenWord {
		switch tokens[i].text {
		case "ANALYZE", "EXTENDED", "PARTITIONS":
			i++
		case "FORMAT":
			// Skip FORMAT = <name>
			i++
			if i < len(tokens) && tokens[i].kind == sqlTokenOther {
				i++
			}
			if i < len(tokens) && tokens[i].kind == sqlTokenWord {
				i++
			}
		case "FOR":
			return i+1 < len(tokens) && tokens[i+1].kind == sqlTokenWord && tokens[i+1].text == "CONNECTION"
		default:
			return isReadOnlyQueryTokens(tokens[i:])
		}
	}
	return isReadOnlyQueryTokens(tokens[i:])
}

// isReadOnlyWith verifies that a CTE (WITH [RECURSIVE] ... <query>)
// terminates in a read-only top-level query rather than UPDATE/DELETE/INSERT.
func isReadOnlyWith(tokens []sqlToken) bool {
	depth := 0
	sawCTEBody := false
	for i := 0; i < len(tokens); i++ {
		switch tokens[i].kind {
		case sqlTokenLParen:
			depth++
			sawCTEBody = true
		case sqlTokenRParen:
			depth--
			if depth < 0 {
				return false
			}
		case sqlTokenWord:
			if depth == 0 && sawCTEBody && isTopLevelStatementLead(tokens[i].text) {
				return isReadOnlyQueryTokens(tokens[i:])
			}
		}
	}
	return false
}

func isTopLevelStatementLead(word string) bool {
	switch word {
	case "SELECT", "TABLE", "VALUES", "INSERT", "UPDATE", "DELETE", "REPLACE":
		return true
	default:
		return false
	}
}
