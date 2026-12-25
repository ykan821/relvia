package domain

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"
)

func TestDecodeAppSettingsToleratesCorruptAndNonObjectPayloads(t *testing.T) {
	want := AppSettingsResult{Settings: DefaultAppSettings()}
	for _, raw := range []string{"", "{broken", "null", "[]", `"text"`, "42"} {
		if got := DecodeAppSettings([]byte(raw)); !reflect.DeepEqual(got, want) {
			t.Fatalf("DecodeAppSettings(%s) = %+v, want defaults %+v", raw, got, want)
		}
		var target AppSettings
		if err := json.Unmarshal([]byte(raw), &target); err == nil {
			t.Fatalf("UnmarshalJSON(%s) must reject non-object payloads", raw)
		}
	}
}

func TestDecodeAppSettingsPerFieldFallbackAndZeroPreservation(t *testing.T) {
	raw := `{
		"version": 99,
		"unknown_legacy": "ignored",
		"locale": "zh",
		"theme": "dark",
		"theme_pack": "retired_pack",
		"ui_scale": "not-a-number",
		"font_mono": "JetBrains Mono",
		"font_sans": "Bad\"; color: red",
		"data_font_size": null,
		"grid_line": 0,
		"radius": "compact",
		"density": "comfortable",
		"filter_mode": "sql",
		"page_size": 777,
		"null_style": "empty",
		"row_stripe": true,
		"row_numbers": "yes",
		"header_type_icons": false,
		"header_types": false,
		"export_options": {
			"format": "json",
			"delimiter": "|",
			"encoding": "gbk",
			"bom": true,
			"records": "compact",
			"batch_rows": null,
			"ddl": true
		}
	}`

	got := DecodeAppSettings([]byte(raw)).Settings

	if got.Version != AppSettingsVersion {
		t.Fatalf("version = %d, want %d", got.Version, AppSettingsVersion)
	}
	// Valid sibling fields—including explicit zero, false, and null—must survive
	// alongside malformed or deprecated fields.
	if got.Locale != "zh" || got.Theme != "dark" || got.FontMono != "JetBrains Mono" ||
		got.GridLine != 0 || got.Radius != "compact" || got.Density != "comfortable" ||
		got.FilterMode != "sql" || got.NullStyle != "empty" || !got.RowStripe ||
		got.HeaderTypeIcons || got.HeaderTypes {
		t.Fatalf("valid sibling fields lost or overwritten: %+v", got)
	}
	// Omitted and malformed fields must degrade to defaults without touching siblings.
	if got.ThemePack != "default" || got.UIScale != 100 || got.FontSans != "" ||
		got.DataFontSize != 13 || got.PageSize != 1000 || got.RowNumbers ||
		!got.HeaderComments {
		t.Fatalf("invalid or omitted fields did not fall back to defaults: %+v", got)
	}
	if got.ExportOptions == nil {
		t.Fatal("export_options must survive when individual nested fields are invalid")
	}
	opt := got.ExportOptions
	if opt.Format != "json" || opt.Delimiter != "," || opt.Encoding != "gbk" ||
		opt.BOM || opt.Records != "compact" || opt.BatchRows != nil || !opt.DDL {
		t.Fatalf("export_options normalized unexpectedly: %+v", opt)
	}
}

func TestAppSettingsClampsNumericBoundsOnReadAndWrite(t *testing.T) {
	raw := `{
		"ui_scale": 103,
		"data_font_size": 42,
		"grid_line": -15,
		"export_options": { "batch_rows": 5000 }
	}`
	decoded := DecodeAppSettings([]byte(raw)).Settings
	if decoded.UIScale != 105 || decoded.DataFontSize != 14 || decoded.GridLine != 0 {
		t.Fatalf("decoded bounds = (scale=%d, font=%d, grid=%d), want (105, 14, 0)",
			decoded.UIScale, decoded.DataFontSize, decoded.GridLine)
	}
	if decoded.ExportOptions == nil || decoded.ExportOptions.BatchRows == nil || *decoded.ExportOptions.BatchRows != 1000 {
		t.Fatalf("decoded batch_rows = %+v, want 1000", decoded.ExportOptions)
	}

	low := DefaultAppSettings()
	low.UIScale = 20
	low.DataFontSize = 4
	low.GridLine = 250
	zero := 0
	low.ExportOptions = &ExportOptionsSettings{BatchRows: &zero}

	norm := NormalizeAppSettings(low)
	if norm.UIScale != 80 || norm.DataFontSize != 10 || norm.GridLine != 100 {
		t.Fatalf("normalized bounds = (scale=%d, font=%d, grid=%d), want (80, 10, 100)",
			norm.UIScale, norm.DataFontSize, norm.GridLine)
	}
	if norm.ExportOptions == nil || norm.ExportOptions.BatchRows == nil || *norm.ExportOptions.BatchRows != 1 {
		t.Fatalf("normalized batch_rows = %+v, want 1", norm.ExportOptions)
	}
}

func TestSettingsFontLengthCountsCodePoints(t *testing.T) {
	name := strings.Repeat("𠀀", 100)
	got := NormalizeAppSettings(AppSettings{FontMono: name, FontSans: name + "字"})
	if got.FontMono != name || got.FontSans != "" {
		t.Fatal("font names must accept up to 100 Unicode code points")
	}
}
