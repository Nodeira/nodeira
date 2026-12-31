// Package pluginspec exposes the same manifests used by desktop and Android.
package pluginspec

import _ "embed"

//go:embed bundled/journal.json
var Journal string

//go:embed bundled/habits.json
var Habits string
