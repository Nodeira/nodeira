"""Validate the bundled manifests and author examples against the shared contract."""
import json
from pathlib import Path

from jsonschema import Draft202012Validator

root = Path(__file__).parent
schema = json.loads((root / "page-plugin.schema.json").read_text(encoding="utf-8"))
Draft202012Validator.check_schema(schema)
validator = Draft202012Validator(schema)
for directory in ("bundled", "examples"):
    for source in (root / directory).glob("*.json"):
        plugin = json.loads(source.read_text(encoding="utf-8"))
        validator.validate(plugin)
        fields = {f["key"]: f for f in plugin.get("fields", [])}
        if len(fields) != len(plugin.get("fields", [])):
            raise ValueError(f"{source} has duplicate field keys")
        for view in plugin.get("views", []):
            for key in view["fields"]:
                if key not in fields or (view["type"] == "chart" and fields[key].get("type") != "checkbox"):
                    raise ValueError(f"{source} has invalid {view['type']} field {key}")
        print(f"Validated {source.name}")
