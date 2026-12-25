package http

import (
	"context"
	"encoding/json"
	"log/slog"
	"reflect"
	"strings"
	"unicode"

	"github.com/ykan821/relvia/internal/app"
	"github.com/ykan821/relvia/internal/domain"
)

// methodHandler executes one wire method.
type methodHandler func(ctx context.Context, params json.RawMessage) (any, error)

// Dispatcher routes wire methods ("<prefix>.<method>") to reflected
// service handlers. Both transports share one dispatcher instance so a
// method registered once is callable over HTTP and IPC alike.
type Dispatcher struct {
	methods map[string]methodHandler
}

// NewDispatcher builds an empty dispatcher.
func NewDispatcher() *Dispatcher {
	return &Dispatcher{methods: map[string]methodHandler{}}
}

// NewAppDispatcher registers every service of the assembled application.
func NewAppDispatcher(application *app.App) *Dispatcher {
	dispatcher := NewDispatcher()
	dispatcher.Register("system", application.System)
	dispatcher.Register("connection", application.Connection)
	dispatcher.Register("metadata", application.Metadata)
	dispatcher.Register("query", application.Query)
	dispatcher.Register("relation", application.Relation)
	dispatcher.Register("settings", application.Settings)
	dispatcher.Register("structure", application.Structure)
	return dispatcher
}

// Register reflects a service into wire handlers: every exported method
// shaped like
//
//	func (ctx context.Context, req T) (Resp, error)   // T a value struct
//	func (ctx context.Context) (Resp, error)
//
// becomes "<prefix>.<lower-cased method name>". Methods deviating from
// this shape (pointer requests, extra arguments, ...) stay off the wire
// contract by design — and say so at startup, so a signature typo
// surfaces in the log instead of as a runtime rpc.unknown_method.
func (dispatcher *Dispatcher) Register(prefix string, service any) {
	serviceType := reflect.TypeOf(service)
	for index := 0; index < serviceType.NumMethod(); index++ {
		method := serviceType.Method(index)
		handler, ok := buildMethodHandler(reflect.ValueOf(service).Method(index))
		if !ok {
			// An exported method that misses the handler shape reads as
			// "method missing" at runtime — name it at startup instead,
			// where the fix is a one-line signature change.
			slog.Warn("rpc: exported method not on the wire (handler shape mismatch)",
				"service", prefix, "method", method.Name)
			continue
		}
		dispatcher.methods[prefix+"."+wireName(method.Name)] = handler
	}
}

// Handle executes one wire method. Unknown methods return a coded
// rpc.unknown_method error. A handler panic is recovered here — one
// method's bug surfaces as rpc.internal for that call, never as a
// process outage.
func (dispatcher *Dispatcher) Handle(ctx context.Context, method string, params json.RawMessage) (result any, err error) {
	handler, ok := dispatcher.methods[method]
	if !ok {
		return nil, domain.NewError(domain.ErrCodeRpcUnknownMethod,
			map[string]any{"method": method}, "")
	}
	defer func() {
		if recovered := recover(); recovered != nil {
			slog.Error("rpc: handler panic", "method", method, "panic", recovered)
			result, err = nil, domain.NewError(domain.ErrCodeRpcInternal,
				map[string]any{"method": method}, "")
		}
	}()
	return handler(ctx, params)
}

var (
	rpcContextType = reflect.TypeOf((*context.Context)(nil)).Elem()
	rpcErrorType   = reflect.TypeOf((*error)(nil)).Elem()
)

// contextOnlyShape reports the (ctx) -> (result, error) method shape.
func contextOnlyShape(fnType reflect.Type) bool {
	return fnType.NumIn() == 1 && fnType.In(0) == rpcContextType &&
		fnType.NumOut() == 2 && fnType.Out(1) == rpcErrorType
}

// contextRequestShape reports the (ctx, request struct) -> (result,
// error) method shape.
func contextRequestShape(fnType reflect.Type) bool {
	return fnType.NumIn() == 2 && fnType.In(0) == rpcContextType &&
		fnType.In(1).Kind() == reflect.Struct &&
		fnType.NumOut() == 2 && fnType.Out(1) == rpcErrorType
}

func buildMethodHandler(fn reflect.Value) (methodHandler, bool) {
	switch {
	case contextOnlyShape(fn.Type()):
		return func(ctx context.Context, _ json.RawMessage) (any, error) {
			return call(fn, []reflect.Value{reflect.ValueOf(ctx)})
		}, true
	case contextRequestShape(fn.Type()):
		requestType := fn.Type().In(1)
		return func(ctx context.Context, params json.RawMessage) (any, error) {
			request := reflect.New(requestType)
			if len(params) > 0 {
				if err := json.Unmarshal(params, request.Interface()); err != nil {
					return nil, domain.NewError(domain.ErrCodeRpcBadParams,
						map[string]any{"reason": err.Error()}, "")
				}
			}
			return call(fn, []reflect.Value{reflect.ValueOf(ctx), request.Elem()})
		}, true
	default:
		return nil, false
	}
}

func call(fn reflect.Value, args []reflect.Value) (any, error) {
	results := fn.Call(args)
	err, _ := results[1].Interface().(error)
	return results[0].Interface(), err
}

// wireName converts a Go method name to the wire convention: lower
// snake_case (spec-api), e.g. ForeignKeys -> foreign_keys.
func wireName(methodName string) string {
	var builder strings.Builder
	for index, char := range methodName {
		if unicode.IsUpper(char) {
			if index > 0 {
				builder.WriteByte('_')
			}
			builder.WriteRune(unicode.ToLower(char))
		} else {
			builder.WriteRune(char)
		}
	}
	return builder.String()
}
