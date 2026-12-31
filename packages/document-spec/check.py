"""Validate structural expectations. The Rust tests also check tree invariants."""
import json
from pathlib import Path

from jsonschema import Draft202012Validator, FormatChecker

root = Path(__file__).parent
schema = json.loads((root / "page.schema.json").read_text())
Draft202012Validator.check_schema(schema)
validator = Draft202012Validator(schema, format_checker=FormatChecker())
files = sorted((root / "fixtures").glob("*/*.json"))
if not files:
    raise SystemExit("Missing fixtures")
for path in files:
    errors = list(validator.iter_errors(json.loads(path.read_text())))
    if bool(errors) != (path.parent.name in {"invalid", "future"}):
        raise SystemExit(f"{path}: {errors or 'expected rejection'}")
print(f"Checked {len(files)} fixtures")
