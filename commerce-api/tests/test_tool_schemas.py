"""The MCP server's tool schemas must be the ones this API enforces (M3)."""

from scripts.export_tool_schemas import OUTPUT, export


def test_the_exported_tool_schemas_are_up_to_date():
    assert OUTPUT.read_text(encoding="utf-8") == export(), "Run: uv run python -m scripts.export_tool_schemas"
