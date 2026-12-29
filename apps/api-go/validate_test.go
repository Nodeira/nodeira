package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestDocumentFixtures(t *testing.T) {
	paths, err := filepath.Glob("../../packages/document-spec/fixtures/*/*.json")
	if err != nil || len(paths) == 0 {
		t.Fatal("missing fixtures", err)
	}
	for _, path := range paths {
		t.Run(filepath.Base(filepath.Dir(path))+"/"+filepath.Base(path), func(t *testing.T) {
			raw, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			var page struct{ ID string }
			if err = json.Unmarshal(raw, &page); err != nil {
				t.Fatal(err)
			}
			data := json.RawMessage(`{"vault":"11111111-1111-1111-1111-111111111111","entry":{"editor":` + string(raw) + `}}`)
			if validRecord(change{page.ID, 0, data}) != (filepath.Base(filepath.Dir(path)) == "valid") {
				t.Error("unexpected validation result")
			}
		})
	}
}

func TestFolderGraph(t *testing.T) {
	const a = "11111111-1111-1111-1111-111111111111"
	const b = "22222222-2222-2222-2222-222222222222"
	first := object{"id": a, "name": "A"}
	second := object{"id": b, "name": "B", "parent": a}
	if !validFolders([]any{second, first}) || validFolders([]any{first, first}) || validFolders([]any{second}) {
		t.Fatal("missing or duplicate parent")
	}
	first["parent"] = b
	if validFolders([]any{first, second}) {
		t.Fatal("cycle")
	}
}

func TestPluginSettings(t *testing.T) {
	field := object{"label": "Energy", "type": "choice", "options": []any{"Low", "High"}}
	settings := object{"nodeira-journal": object{"fields": object{"custom_energy": field}}, "nodeira-habits": object{"checkboxes": object{"walk": object{"removed": true}}}}
	vault := object{"pluginSettings": settings}
	if !validPlugins(vault) {
		t.Fatal("valid plugin settings")
	}
	for _, options := range []any{nil, []any{}, []any{"High", "HIGH"}, []any{"High", false}} {
		field["options"] = options
		if validPlugins(vault) {
			t.Fatal("invalid options accepted")
		}
	}
}

func TestTrashMarkers(t *testing.T) {
	for _, key := range []string{"entry", "folders"} {
		data := func(mark string) []byte {
			body := `{"id":"item"` + mark + `}`
			if key == "folders" {
				body = "[" + body + "]"
			}
			return []byte(`{"` + key + `":` + body + `}`)
		}
		deleted := data(`,"trashed":true`)
		if preservesTrash(deleted, data("")) || !preservesTrash(deleted, data(`,"trashed":false`)) || !preservesTrash(deleted, deleted) {
			t.Fatal(key)
		}
	}
}

func TestPreserveSettings(t *testing.T) {
	data := func(item string) []byte {
		return []byte(`{"pluginSettings":{"nodeira-journal":{"fields":{"custom_x":` + item + `}}}}`)
	}
	old := data(`{"type":"checkbox","label":"Walk","removed":true,"position":1}`)
	for _, candidate := range [][]byte{
		[]byte(`{}`),
		[]byte(`{"pluginSettings":{"nodeira-journal":{"fields":{}}}}`),
		data(`{"type":"text","label":"Walk","removed":true,"position":1}`),
		data(`{"type":"checkbox","label":"Walk","position":1}`),
	} {
		if preservesSettings(old, candidate) {
			t.Fatal("accepted lossy settings write")
		}
	}
	if !preservesSettings(old, data(`{"type":"checkbox","label":"Hike","removed":false,"position":1}`)) {
		t.Fatal("blocked explicit restore")
	}
}
