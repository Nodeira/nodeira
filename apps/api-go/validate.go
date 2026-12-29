package main

import (
	"bytes"
	"encoding/json"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/santhosh-tekuri/jsonschema/v6"
	spec "nodeira.local/document-spec"
)

var pageSchema = func() *jsonschema.Schema {
	c := jsonschema.NewCompiler()
	c.AssertFormat()
	schema, err := jsonschema.UnmarshalJSON(strings.NewReader(spec.Page))
	if err != nil {
		panic(err)
	}
	const resource = "https://nodeira.invalid/page.schema.json"
	if err = c.AddResource(resource, schema); err != nil {
		panic(err)
	}
	return c.MustCompile(resource)
}()

type object = map[string]any

func stringField(obj object, key string) string {
	s, _ := obj[key].(string)
	return s
}

// Check semantic limits before invoking the recursive shared schema.
func validPage(page object, id string) bool {
	if stringField(page, "id") != id || page["schemaVersion"] != json.Number("1") {
		return false
	}
	seen := map[string]bool{}
	var walk func(any, int) bool
	walk = func(value any, depth int) bool {
		blocks, ok := value.([]any)
		if !ok || len(seen)+len(blocks) > 10000 || depth > 32 && len(blocks) > 0 {
			return false
		}
		for _, v := range blocks {
			b, _ := v.(object)
			key := stringField(b, "id")
			version, ok := b["version"].(json.Number)
			if !ok || strings.ContainsAny(string(version), ".eE") || seen[key] || len(seen) >= 10000 {
				return false
			}
			seen[key] = true
			if !walk(b["children"], depth+1) {
				return false
			}
		}
		return true
	}
	if !walk(page["blocks"], 1) {
		return false
	}
	var encoded bytes.Buffer
	enc := json.NewEncoder(&encoded)
	enc.SetEscapeHTML(false)
	return enc.Encode(page) == nil && encoded.Len()-1 <= 4<<20 && pageSchema.Validate(page) == nil
}

func validFolders(raw any) bool {
	folders, ok := raw.([]any)
	if !ok {
		return false
	}
	parents := map[string]string{}
	for _, v := range folders {
		f, _ := v.(object)
		id := stringField(f, "id")
		if _, exists := parents[id]; exists || !validTrash(f) || !uuid.MatchString(id) || stringField(f, "name") == "" {
			return false
		}
		parent := stringField(f, "parent")
		if f["parent"] != nil && !uuid.MatchString(parent) {
			return false
		}
		parents[id] = parent
	}
	checked := map[string]bool{}
	for id := range parents {
		var path []string
		for id != "" && !checked[id] {
			parent, exists := parents[id]
			if !exists || len(path) >= len(parents) {
				return false
			}
			path = append(path, id)
			id = parent
		}
		for _, p := range path {
			checked[p] = true
		}
	}
	return true
}

// Keep extension fields intact. Only the original bytes are written to the feed.
func validRecord(c change) bool {
	if !uuid.MatchString(c.ID) || c.Rev < 0 || len(c.Data) > 6<<20 || !utf8.Valid(c.Data) {
		return false
	}
	var data object
	decoder := json.NewDecoder(bytes.NewReader(c.Data))
	decoder.UseNumber()
	if decoder.Decode(&data) != nil {
		return false
	}
	vault := stringField(data, "vault")
	if !uuid.MatchString(vault) {
		return false
	}
	if c.ID == vault {
		_, hasEntry := data["entry"]
		_, icon := data["icon"].(string)
		return !hasEntry && icon && stringField(data, "name") != "" && validFolders(data["folders"]) && validPlugins(data)
	}
	entry, _ := data["entry"].(object)
	if entry["folder"] != nil && !uuid.MatchString(stringField(entry, "folder")) {
		return false
	}
	if entry["file"] != nil {
		file, _ := entry["file"].(object)
		if _, ok := file["crlf"].(bool); !ok || stringField(file, "name") == "" {
			return false
		}
		switch stringField(file, "kind") {
		case "Image", "Markdown", "Pdf", "Other":
		default:
			return false
		}
	}
	page, _ := entry["editor"].(object)
	return validTrash(entry) && validPage(page, c.ID)
}

var pluginKey = regexp.MustCompile("^[a-zA-Z0-9_-]{1,64}$")

func label(value any) bool {
	s, ok := value.(string)
	return ok && strings.TrimSpace(s) != "" && len(s) <= 80 && strings.IndexFunc(s, unicode.IsControl) < 0
}

// Older overrides may have only a label or removal flag. Leave unknown groups
// and unknown plugin data untouched for extensibility.
func validPlugins(vault object) bool {
	for _, key := range []string{"pagePlugins", "pluginSettings"} {
		raw, exists := vault[key]
		if !exists {
			continue
		}
		plugins, ok := raw.(object)
		if !ok {
			return false
		}
		for id, v := range plugins {
			p, ok := v.(object)
			if !pluginKey.MatchString(id) || !ok {
				return false
			}
			if key == "pagePlugins" {
				if stringField(p, "id") != id {
					return false
				}
				continue
			}
			for _, group := range []string{"checkboxes", "moods", "fields"} {
				raw, exists := p[group]
				if !exists {
					continue
				}
				items, ok := raw.(object)
				if !ok {
					return false
				}
				for k, raw := range items {
					item, ok := raw.(object)
					if !ok || !pluginKey.MatchString(k) {
						return false
					}
					if name, exists := item["label"]; exists && !label(name) {
						return false
					}
					if flag, exists := item["removed"]; exists {
						if _, ok := flag.(bool); !ok {
							return false
						}
					}
					if group != "fields" {
						continue
					}
					switch stringField(item, "type") {
					case "text", "checkbox":
					case "choice":
						choices, ok := item["options"].([]any)
						if !ok || len(choices) == 0 || len(choices) > 32 {
							return false
						}
						seen := map[string]bool{}
						for _, choice := range choices {
							if !label(choice) {
								return false
							}
							name := strings.ToLower(strings.TrimSpace(choice.(string)))
							if seen[name] {
								return false
							}
							seen[name] = true
						}
					default:
						return false
					}
				}
			}
		}
	}
	return true
}

// A client that predates Trash may silently drop metadata while rewriting a
// record. Require a deliberate false marker to restore anything already hidden.
func preservesTrash(old, next []byte) bool {
	type item struct {
		ID      string
		Trashed *bool
	}
	type record struct {
		Entry   item
		Folders []item
	}
	var a, b record
	if json.Unmarshal(old, &a) != nil || json.Unmarshal(next, &b) != nil {
		return false
	}
	if a.Entry.Trashed != nil && *a.Entry.Trashed && b.Entry.Trashed == nil {
		return false
	}
	marked := map[string]bool{}
	for _, f := range b.Folders {
		marked[f.ID] = f.Trashed != nil
	}
	for _, f := range a.Folders {
		// Folder IDs remain addressable even in Trash. Removing an ID
		// would orphan all unchanged pages that still reference it.
		if explicit, exists := marked[f.ID]; !exists || (f.Trashed != nil && *f.Trashed && !explicit) {
			return false
		}
	}
	return true
}

func validTrash(item object) bool {
	v, exists := item["trashed"]
	_, ok := v.(bool)
	return !exists || ok
}

// Overrides are durable identities. Older clients may rewrite the vault without
// them. A removal sets removed=true and must leave the item available to restore.
func preservesSettings(old, next []byte) bool {
	type record struct {
		Settings map[string]object `json:"pluginSettings"`
	}
	var a, b record
	if json.Unmarshal(old, &a) != nil || json.Unmarshal(next, &b) != nil {
		return false
	}
	for id, plugin := range a.Settings {
		for _, group := range []string{"checkboxes", "fields", "moods"} {
			before, _ := plugin[group].(object)
			after, _ := b.Settings[id][group].(object)
			for key, value := range before {
				prev, _ := value.(object)
				item, ok := after[key].(object)
				if !ok || (group == "fields" && stringField(prev, "type") != stringField(item, "type")) {
					return false
				}
				for _, field := range []string{"label", "removed", "position"} {
					_, was := prev[field]
					_, now := item[field]
					if was && !now {
						return false
					}
				}
			}
		}
	}
	return true
}
