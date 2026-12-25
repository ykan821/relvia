package domain

import (
	"bytes"
	"encoding/json"
	"errors"
	"math"
	"strings"
	"unicode/utf8"
)

// AppSettingsVersion is the current schema version of persisted user preferences.
const AppSettingsVersion = 1

const (
	uiScaleMin       = 80
	uiScaleMax       = 150
	uiScaleStep      = 5
	uiScaleDefault   = 100
	dataFontMin      = 10
	dataFontMax      = 14
	dataFontDefault  = 13
	gridLineMin      = 0
	gridLineMax      = 100
	gridLineDefault  = 100
	batchRowsMin     = 1
	batchRowsMax     = 1000
	batchRowsDefault = 100
	maxFontNameLen   = 100
)

// ExportOptionsSettings stores the portable last-used export form options.
// Machine-local destination directories are intentionally excluded.
type ExportOptionsSettings struct {
	Format         string `json:"format"`
	Delimiter      string `json:"delimiter"`
	NullLiteral    string `json:"null_literal"`
	Header         bool   `json:"header"`
	BOM            bool   `json:"bom"`
	FormulaGuard   bool   `json:"formula_guard"`
	Encoding       string `json:"encoding"`
	Records        string `json:"records"`
	EscapeNonAscii bool   `json:"escape_non_ascii"`
	CellType       string `json:"cell_type"`
	InsertVerb     string `json:"insert_verb"`
	BatchRows      *int   `json:"batch_rows"`
	DDL            bool   `json:"ddl"`
}

// AppSettings holds portable, long-term user preferences persisted across
// upgrades and backups. Credentials and machine-local paths never live here.
type AppSettings struct {
	Version         int                    `json:"version"`
	Locale          string                 `json:"locale"`
	Theme           string                 `json:"theme"`
	ThemePack       string                 `json:"theme_pack"`
	UIScale         int                    `json:"ui_scale"`
	FontMono        string                 `json:"font_mono"`
	FontSans        string                 `json:"font_sans"`
	DataFontSize    int                    `json:"data_font_size"`
	GridLine        int                    `json:"grid_line"`
	Radius          string                 `json:"radius"`
	Density         string                 `json:"density"`
	FilterMode      string                 `json:"filter_mode"`
	PageSize        int                    `json:"page_size"`
	NullStyle       string                 `json:"null_style"`
	RowStripe       bool                   `json:"row_stripe"`
	RowNumbers      bool                   `json:"row_numbers"`
	HeaderTypeIcons bool                   `json:"header_type_icons"`
	HeaderTypes     bool                   `json:"header_types"`
	HeaderComments  bool                   `json:"header_comments"`
	ExportOptions   *ExportOptionsSettings `json:"export_options"`
}

// AppSettingsResult reports whether the owner has a readable settings object.
type AppSettingsResult struct {
	Exists   bool        `json:"exists"`
	Settings AppSettings `json:"settings"`
}

var (
	validLocales      = stringSet("", "en", "zh")
	validThemes       = stringSet("light", "dark", "system")
	validThemePacks   = stringSet("default", "monokai", "oneDark", "dracula", "solarizedLight", "solarizedDark")
	validRadii        = stringSet("standard", "compact")
	validDensities    = stringSet("compact", "standard", "comfortable")
	validFilterModes  = stringSet("visual", "sql")
	validNullStyles   = stringSet("italic-gray", "plain", "empty")
	validPageSizes    = map[int]struct{}{200: {}, 500: {}, 1000: {}}
	validExportFormat = stringSet("csv", "xlsx", "sql", "json")
	validDelimiters   = stringSet(",", ";", "\t")
	validNullLiterals = stringSet(`\N`, "NULL", "EMPTY")
	validEncodings    = stringSet("utf-8", "gbk")
	validRecords      = stringSet("compact", "indented")
	validCellTypes    = stringSet("numeric", "text")
	validInsertVerbs  = stringSet("insert", "insert_ignore", "replace")
)

func stringSet(values ...string) map[string]struct{} {
	set := make(map[string]struct{}, len(values))
	for _, value := range values {
		set[value] = struct{}{}
	}
	return set
}

// DefaultAppSettings returns the baseline preferences applied when no stored
// record exists or when individual fields cannot be decoded.
func DefaultAppSettings() AppSettings {
	return AppSettings{
		Version:         AppSettingsVersion,
		Locale:          "",
		Theme:           "system",
		ThemePack:       "default",
		UIScale:         uiScaleDefault,
		FontMono:        "",
		FontSans:        "",
		DataFontSize:    dataFontDefault,
		GridLine:        gridLineDefault,
		Radius:          "standard",
		Density:         "standard",
		FilterMode:      "visual",
		PageSize:        MaxPageLimit,
		NullStyle:       "italic-gray",
		RowStripe:       false,
		RowNumbers:      false,
		HeaderTypeIcons: true,
		HeaderTypes:     true,
		HeaderComments:  true,
		ExportOptions:   nil,
	}
}

func defaultExportOptionsSettings() ExportOptionsSettings {
	batch := batchRowsDefault
	return ExportOptionsSettings{
		Format:         "csv",
		Delimiter:      ",",
		NullLiteral:    `\N`,
		Header:         true,
		BOM:            true,
		FormulaGuard:   true,
		Encoding:       "utf-8",
		Records:        "indented",
		EscapeNonAscii: false,
		CellType:       "numeric",
		InsertVerb:     "insert",
		BatchRows:      &batch,
		DDL:            false,
	}
}

// NormalizeAppSettings validates enums, sanitizes font names, and clamps
// numeric settings to safe bounds on both read and write paths.
func NormalizeAppSettings(settings AppSettings) AppSettings {
	settings.Version = AppSettingsVersion
	settings.Locale = pickString(settings.Locale, validLocales, "")
	settings.Theme = pickString(settings.Theme, validThemes, "system")
	settings.ThemePack = pickString(settings.ThemePack, validThemePacks, "default")
	settings.UIScale = normalizeUIScale(settings.UIScale)
	settings.FontMono = sanitizeFontFace(settings.FontMono)
	settings.FontSans = sanitizeFontFace(settings.FontSans)
	settings.DataFontSize = clampInt(settings.DataFontSize, dataFontMin, dataFontMax)
	settings.GridLine = clampInt(settings.GridLine, gridLineMin, gridLineMax)
	settings.Radius = pickString(settings.Radius, validRadii, "standard")
	settings.Density = pickString(settings.Density, validDensities, "standard")
	settings.FilterMode = pickString(settings.FilterMode, validFilterModes, "visual")
	settings.PageSize = pickPageSize(settings.PageSize)
	settings.NullStyle = pickString(settings.NullStyle, validNullStyles, "italic-gray")
	settings.ExportOptions = normalizeExportOptions(settings.ExportOptions)
	return settings
}

// UnmarshalJSON decodes a JSON object into AppSettings with per-field fallback
// to defaults so unknown keys or a single malformed field do not discard valid
// sibling preferences. Non-object payloads return an error.
func (settings *AppSettings) UnmarshalJSON(data []byte) error {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(data, &fields); err != nil {
		return err
	}
	if fields == nil {
		return errors.New("settings payload must be a JSON object")
	}
	*settings = decodeAppSettingsFields(fields)
	return nil
}

// DecodeAppSettings lets clients recover missing or unreadable preferences from their mirror.
func DecodeAppSettings(data []byte) AppSettingsResult {
	var parsed AppSettings
	if err := json.Unmarshal(data, &parsed); err != nil {
		return AppSettingsResult{Settings: DefaultAppSettings()}
	}
	return AppSettingsResult{Exists: true, Settings: parsed}
}

func decodeAppSettingsFields(fields map[string]json.RawMessage) AppSettings {
	out := DefaultAppSettings()
	decodeAppearanceFields(fields, &out)
	decodeGridFields(fields, &out)
	if raw, ok := fields["export_options"]; ok {
		out.ExportOptions = decodeExportOptions(raw)
	}
	return NormalizeAppSettings(out)
}

func decodeAppearanceFields(fields map[string]json.RawMessage, out *AppSettings) {
	decodeStringField(fields, "locale", &out.Locale)
	decodeStringField(fields, "theme", &out.Theme)
	decodeStringField(fields, "theme_pack", &out.ThemePack)
	decodeIntField(fields, "ui_scale", &out.UIScale)
	decodeStringField(fields, "font_mono", &out.FontMono)
	decodeStringField(fields, "font_sans", &out.FontSans)
	decodeIntField(fields, "data_font_size", &out.DataFontSize)
	decodeIntField(fields, "grid_line", &out.GridLine)
	decodeStringField(fields, "radius", &out.Radius)
	decodeStringField(fields, "density", &out.Density)
}

func decodeGridFields(fields map[string]json.RawMessage, out *AppSettings) {
	decodeStringField(fields, "filter_mode", &out.FilterMode)
	decodeIntField(fields, "page_size", &out.PageSize)
	decodeStringField(fields, "null_style", &out.NullStyle)
	decodeBoolField(fields, "row_stripe", &out.RowStripe)
	decodeBoolField(fields, "row_numbers", &out.RowNumbers)
	decodeBoolField(fields, "header_type_icons", &out.HeaderTypeIcons)
	decodeBoolField(fields, "header_types", &out.HeaderTypes)
	decodeBoolField(fields, "header_comments", &out.HeaderComments)
}

func decodeExportOptions(raw json.RawMessage) *ExportOptionsSettings {
	if isJSONNull(raw) {
		return nil
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil || fields == nil {
		return nil
	}
	opt := defaultExportOptionsSettings()
	decodeStringField(fields, "format", &opt.Format)
	decodeStringField(fields, "delimiter", &opt.Delimiter)
	decodeStringField(fields, "null_literal", &opt.NullLiteral)
	decodeBoolField(fields, "header", &opt.Header)
	decodeBoolField(fields, "bom", &opt.BOM)
	decodeBoolField(fields, "formula_guard", &opt.FormulaGuard)
	decodeStringField(fields, "encoding", &opt.Encoding)
	decodeStringField(fields, "records", &opt.Records)
	decodeBoolField(fields, "escape_non_ascii", &opt.EscapeNonAscii)
	decodeStringField(fields, "cell_type", &opt.CellType)
	decodeStringField(fields, "insert_verb", &opt.InsertVerb)
	decodeBoolField(fields, "ddl", &opt.DDL)
	decodeOptionalIntField(fields, "batch_rows", &opt.BatchRows)
	return normalizeExportOptions(&opt)
}

func normalizeExportOptions(input *ExportOptionsSettings) *ExportOptionsSettings {
	if input == nil {
		return nil
	}
	opt := *input
	opt.Format = pickString(opt.Format, validExportFormat, "csv")
	opt.Delimiter = pickString(opt.Delimiter, validDelimiters, ",")
	opt.NullLiteral = pickString(opt.NullLiteral, validNullLiterals, `\N`)
	opt.Encoding = pickString(opt.Encoding, validEncodings, "utf-8")
	if opt.Encoding == "gbk" {
		// A GBK file cannot carry a UTF-8 BOM.
		opt.BOM = false
	}
	opt.Records = pickString(opt.Records, validRecords, "indented")
	opt.CellType = pickString(opt.CellType, validCellTypes, "numeric")
	opt.InsertVerb = pickString(opt.InsertVerb, validInsertVerbs, "insert")
	if opt.BatchRows != nil {
		clamped := clampInt(*opt.BatchRows, batchRowsMin, batchRowsMax)
		opt.BatchRows = &clamped
	}
	return &opt
}

func decodeStringField(fields map[string]json.RawMessage, key string, dest *string) {
	raw, ok := fields[key]
	if !ok {
		return
	}
	var value *string
	if err := json.Unmarshal(raw, &value); err == nil && value != nil {
		*dest = *value
	}
}

func decodeBoolField(fields map[string]json.RawMessage, key string, dest *bool) {
	raw, ok := fields[key]
	if !ok {
		return
	}
	var value *bool
	if err := json.Unmarshal(raw, &value); err == nil && value != nil {
		*dest = *value
	}
}

func decodeIntField(fields map[string]json.RawMessage, key string, dest *int) {
	raw, ok := fields[key]
	if !ok {
		return
	}
	if value, ok := parseJSONInt(raw); ok {
		*dest = value
	}
}

func decodeOptionalIntField(fields map[string]json.RawMessage, key string, dest **int) {
	raw, ok := fields[key]
	if !ok {
		return
	}
	if isJSONNull(raw) {
		*dest = nil
		return
	}
	if value, ok := parseJSONInt(raw); ok {
		*dest = &value
	}
}

func parseJSONInt(raw json.RawMessage) (int, bool) {
	var value *float64
	if err := json.Unmarshal(raw, &value); err != nil || value == nil {
		return 0, false
	}
	num := *value
	if math.IsNaN(num) || math.IsInf(num, 0) {
		return 0, false
	}
	const maxSafe = 1e9
	if num > maxSafe {
		return maxSafe, true
	}
	if num < -maxSafe {
		return -maxSafe, true
	}
	return int(math.Round(num)), true
}

func isJSONNull(raw json.RawMessage) bool {
	return bytes.Equal(bytes.TrimSpace(raw), []byte("null"))
}

func pickString(value string, allowed map[string]struct{}, fallback string) string {
	if _, ok := allowed[value]; ok {
		return value
	}
	return fallback
}

func pickPageSize(value int) int {
	if _, ok := validPageSizes[value]; ok {
		return value
	}
	return MaxPageLimit
}

func clampInt(value, minVal, maxVal int) int {
	if value < minVal {
		return minVal
	}
	if value > maxVal {
		return maxVal
	}
	return value
}

func normalizeUIScale(value int) int {
	clamped := clampInt(value, uiScaleMin, uiScaleMax)
	steps := (clamped - uiScaleMin + uiScaleStep/2) / uiScaleStep
	return uiScaleMin + steps*uiScaleStep
}

// sanitizeFontFace drops control characters and CSS syntax delimiters so a
// persisted or imported font name cannot break :root custom properties.
func sanitizeFontFace(value string) string {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" || utf8.RuneCountInString(trimmed) > maxFontNameLen {
		return ""
	}
	for _, r := range trimmed {
		if r < 0x20 || r == 0x7f || strings.ContainsRune(`"';{}\`, r) {
			return ""
		}
	}
	return trimmed
}
