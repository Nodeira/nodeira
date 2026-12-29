// Package documentspec makes the shared page schema available in static builds.
package documentspec

import _ "embed"

//go:embed page.schema.json
var Page string
