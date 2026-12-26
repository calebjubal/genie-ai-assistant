"""Writes the JSON schemas of the MCP tools from the classes that the API enforces.

Run with `uv run python -m scripts.export_tool_schemas` after changing app/schemas.py.

Why (M3): the MCP server is TypeScript and the rules are Python. A second copy of the
types, written by hand, would slowly start to promise things the API does not do. A
test fails when the exported file is out of date.
"""

import json
from pathlib import Path
from typing import Any

from pydantic import BaseModel, TypeAdapter

from app import schemas

OUTPUT = Path(__file__).parent.parent.parent / "web/src/mcp/schemas.json"


class NoInput(BaseModel):
    pass


TOOLS: dict[str, tuple[type[BaseModel], Any]] = {
    "search_restaurants": (schemas.SearchInput, schemas.SearchResult),
    "get_menu": (schemas.MenuInput, schemas.MenuView),
    "get_suggestions": (schemas.SuggestionsInput, schemas.SuggestionsView),
    "add_to_cart": (schemas.AddItemInput, schemas.CartView),
    "update_cart_item": (schemas.UpdateItemInput, schemas.CartView),
    "view_cart": (NoInput, schemas.CartView),
    "preview_order": (schemas.PreviewInput, schemas.PreviewView),
    "place_order": (schemas.PlaceInput, schemas.PlaceResult),
    "track_order": (schemas.OrderInput, schemas.OrderView),
    "cancel_order": (schemas.OrderInput, schemas.OrderView),
}


def _without_noise(node: Any) -> Any:
    """Drops generated titles and OpenAPI extras. A model pays for every word of a tool."""
    if isinstance(node, list):
        return [_without_noise(item) for item in node]
    if not isinstance(node, dict):
        return node
    return {
        key: _without_noise(value)
        for key, value in node.items()
        if not (key == "title" and isinstance(value, str)) and key != "discriminator"
    }


def _schema(kind: Any, mode: Any) -> dict[str, Any]:
    schema: dict[str, Any] = _without_noise(TypeAdapter(kind).json_schema(mode=mode))
    # Notes and examples on the class are for readers of the code and of the REST docs.
    schema.pop("description", None)
    schema.pop("examples", None)
    # MCP requires every tool schema to be an object, also when it is a choice of two.
    return {"type": "object"} | schema


def export() -> str:
    tools = {
        name: {"input": _schema(given, "validation"), "output": _schema(returned, "serialization")}
        for name, (given, returned) in TOOLS.items()
    }
    return json.dumps(tools, indent=2, ensure_ascii=False) + "\n"


if __name__ == "__main__":
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT.write_text(export(), encoding="utf-8", newline="\n")
    print(f"Wrote {OUTPUT}")
