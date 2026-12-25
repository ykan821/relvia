package domain

import (
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"path/filepath"
	"strings"
	"testing"
)

// The reason registry claims every reason_code the driver's plan layer
// passes to planConflict/planFailed. The gate is mechanical, in two
// parses: the domain package's const declarations supply name→value,
// and the driver package's call sites must reference them — a bare
// literal, an unknown selector, an unused registry entry, or an
// unregistered call-site value is a red test.
func TestStructurePlanReasonsMatchCallSites(t *testing.T) {
	consts := domainReasonConstants(t)
	used := driverCallSiteReasons(t, consts)

	registered := map[string]bool{}
	for _, code := range StructurePlanReasons {
		if registered[code] {
			t.Errorf("registry code %q listed twice", code)
		}
		registered[code] = true
		if !used[code] {
			t.Errorf("registry code %q has no driver call site", code)
		}
	}
	for code := range used {
		if !registered[code] {
			t.Errorf("call-site reason_code %q is not in StructurePlanReasons", code)
		}
	}
}

// domainReasonConstants parses this package's own sources and returns
// the StructureReason* constant declarations as name→value.
func domainReasonConstants(t *testing.T) map[string]string {
	t.Helper()
	fset := token.NewFileSet()
	pkgs, err := parser.ParseDir(fset, ".", func(fi fs.FileInfo) bool {
		return !strings.HasSuffix(fi.Name(), "_test.go")
	}, 0)
	if err != nil {
		t.Fatalf("parse domain package: %v", err)
	}
	values := map[string]string{}
	for _, pkg := range pkgs {
		for _, file := range pkg.Files {
			for _, decl := range file.Decls {
				gen, ok := decl.(*ast.GenDecl)
				if !ok || gen.Tok != token.CONST {
					continue
				}
				for _, spec := range gen.Specs {
					spec, ok := spec.(*ast.ValueSpec)
					if !ok || len(spec.Values) != 1 || !strings.HasPrefix(spec.Names[0].Name, "StructureReason") {
						continue
					}
					lit, ok := spec.Values[0].(*ast.BasicLit)
					if !ok || lit.Kind != token.STRING {
						t.Fatalf("reason constant %s is not a string literal", spec.Names[0].Name)
					}
					values[spec.Names[0].Name] = strings.Trim(lit.Value, `"`)
				}
			}
		}
	}
	if len(values) == 0 {
		t.Fatal("no StructureReason* constant found in the domain package: the scan is broken")
	}
	return values
}

// driverCallSiteReasons parses the driver package and returns the
// reason_code values used at planConflict/planFailed call sites.
func driverCallSiteReasons(t *testing.T, consts map[string]string) map[string]bool {
	t.Helper()
	fset := token.NewFileSet()
	pkgs, err := parser.ParseDir(fset, filepath.Join("..", "driver", "mysql"), func(fi fs.FileInfo) bool {
		return !strings.HasSuffix(fi.Name(), "_test.go")
	}, 0)
	if err != nil {
		t.Fatalf("parse driver package: %v", err)
	}
	used := map[string]bool{}
	calls := 0
	for _, pkg := range pkgs {
		for _, file := range pkg.Files {
			ast.Inspect(file, func(n ast.Node) bool {
				call, ok := n.(*ast.CallExpr)
				if !ok {
					return true
				}
				ident, ok := call.Fun.(*ast.Ident)
				if !ok || (ident.Name != "planConflict" && ident.Name != "planFailed") {
					return true
				}
				calls++
				if len(call.Args) == 0 {
					return true
				}
				switch arg := call.Args[0].(type) {
				case *ast.BasicLit:
					t.Errorf("bare reason_code literal at %s: use the domain registry constant",
						fset.Position(arg.Pos()))
				case *ast.SelectorExpr:
					value, known := consts[arg.Sel.Name]
					if !known {
						t.Errorf("reason_code at %s references %s: no such registry constant",
							fset.Position(call.Pos()), arg.Sel.Name)
						return true
					}
					used[value] = true
				default:
					t.Errorf("reason_code argument at %s is neither a literal nor a domain constant: register it",
						fset.Position(call.Pos()))
				}
				return true
			})
		}
	}
	if calls == 0 {
		t.Fatal("no planConflict/planFailed call found in the driver: the scan is broken")
	}
	return used
}

func TestConfirmHashSeparatesStatementBoundaries(t *testing.T) {
	pairs := [][2][]string{
		{{"A\nB"}, {"A", "B"}},
		{{"A", "B\nC"}, {"A\nB", "C"}},
		{{"A\x00B"}, {"A", "B"}},
		{{""}, {}},
		{{"", ""}, {"\n"}},
	}
	for _, pair := range pairs {
		left := ConfirmHash(pair[0])
		right := ConfirmHash(pair[1])
		if left == right {
			t.Errorf("ConfirmHash collided for %q vs %q: %s", pair[0], pair[1], left)
		}
	}
	if ConfirmHash([]string{"ALTER TABLE `s`.`t` COMMENT 'a\nb'"}) != ConfirmHash([]string{"ALTER TABLE `s`.`t` COMMENT 'a\nb'"}) {
		t.Fatal("ConfirmHash must be deterministic for identical statements")
	}
}
