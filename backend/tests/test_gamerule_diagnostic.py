from types import SimpleNamespace

import pytest

from app.diagnose_gamerule import diagnose, inspect_output
from app.schemas.stage5 import RuleDefinition

RULE = RuleDefinition(name="minecraft:freeze_damage", type="bool", default=True)
LINE = "[12:38:18] [Server thread/INFO]: System chat: Game rule freeze_damage is currently set to true"


def test_diagnostic_distinguishes_parsing_from_freshness_and_redacts_key():
    output = f"baseline\n{LINE}\n"
    fresh = inspect_output("baseline\n", output, RULE, "secret-key")
    assert fresh["refreshed"] is True and fresh["value"] is True
    stale = inspect_output(output, output, RULE, "secret-key")
    assert stale["refreshed"] is False
    assert stale["candidates"][0]["parsed_value"] is True
    assert stale["candidates"][0]["occurs_in_new_lines"] is False
    redacted = inspect_output("", LINE + "secret-key", RULE, "secret-key")
    assert "secret-key" not in str(redacted)


@pytest.mark.asyncio
async def test_diagnostic_uses_api_output_and_sends_one_read_only_command():
    commands = []
    snapshots = iter(["baseline\n", "baseline\n" + LINE + "\n"])

    async def output(*_):
        return next(snapshots)

    async def send(*args):
        commands.append(args[-1])

    client = SimpleNamespace(base_url="https://test.invalid", api_key="secret-key",
                             get_output_log=output, send_command=send)
    result = await diagnose(client, "daemon", "instance", RULE)
    assert result["refreshed"] is True and result["value"] is True
    assert commands == ["gamerule minecraft:freeze_damage"]


def test_diagnostic_matches_reported_64kb_truncated_log():
    old_feedback = LINE.replace("12:38:18", "12:33:26")
    baseline = ("existing history line\n" * 4000 + old_feedback + "\n")[-65536:]
    output = (baseline + "gamerule minecraft:freeze_damage\n" + LINE + "\n")[-65536:]
    result = inspect_output(baseline, output, RULE, "secret-key")
    assert result["baseline_chars"] == result["output_chars"] == 65536
    assert result["output_starts_with_baseline"] is False
    assert result["new_line_count"] == 2
    assert result["value"] is True and result["refreshed"] is True
    assert result["candidates"][0]["occurs_in_new_lines"] is False
    assert result["candidates"][-1]["occurs_in_new_lines"] is True
