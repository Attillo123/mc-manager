"""Export the existing app contract without starting lifespan or connecting to DB."""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "backend"))
from app.main import app  # noqa: E402

Path(sys.argv[1]).write_text(
    json.dumps(app.openapi(), ensure_ascii=False, sort_keys=True, indent=2) + "\n",
    encoding="utf-8",
    newline="\n",
)
