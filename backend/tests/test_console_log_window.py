import pytest

from app.services.player_service import new_log_lines, parse_player_lines


@pytest.mark.parametrize("newline", ["\n", "\r\n"])
def test_full_64kb_log_window_clips_through_first_line(newline):
    baseline = ("old history that wraps around the window" + newline) * 2000
    baseline = baseline[-65536:]
    added = "gamerule minecraft:freeze_damage" + newline + (
        "[13:09:36] [Server thread/INFO]: System chat: Game rule freeze_damage is currently set to true"
    ) + newline
    output = (baseline + added)[-65536:]
    assert len(baseline) == len(output) == 65536
    assert output.splitlines()[0] != baseline.splitlines()[0]
    assert new_log_lines(baseline, output) == added.splitlines()


@pytest.mark.parametrize("size", range(1, 150))
def test_arbitrary_head_clipping_only_returns_appended_lines(size):
    baseline = "prefix being truncated\n" + "retained existing line\n" * 10 + "unique final anchor\n"
    added = "new result\n"
    output = (baseline + added)[size:]
    assert new_log_lines(baseline, output) == ["new result"]


@pytest.mark.parametrize("baseline,output", [
    ("previous unrelated log\n", "different unrelated log\nnew result\n"),
    ("previous unrelated log\r\n", "\r\nnew result\r\n"),
    ("prefix\nold-tail\n", "tail\nnew result\n"),
    ("\n\n", "\nnew result\n"),
    ("old result\n", ""),
])
def test_no_complete_anchor_does_not_make_old_results_fresh(baseline, output):
    assert new_log_lines(baseline, output) == []


def test_truncation_keeps_incomplete_baseline_line_out_of_new_results():
    baseline = "discarded prefix\nretained anchor\nGame rule freeze_damage is currently set to tr"
    output = baseline[5:] + "ue\nnew result\n"
    assert new_log_lines(baseline, output) == ["new result"]


def test_identical_rotated_snapshot_contains_no_new_lines():
    baseline = "prefix\nretained anchor\nold result\n"
    assert new_log_lines(baseline, baseline[3:]) == []
    assert new_log_lines(baseline, baseline) == []


def test_utf8_byte_window_and_empty_player_list():
    baseline = ("包含中文的服务器历史记录\r\n" * 3000).encode()[-65536:].decode(errors="replace")
    added = "[13:09:36] [Server thread/INFO]: System chat: There are 0 of a max of 20 players online: \r\n"
    output = (baseline.encode() + added.encode())[-65536:].decode(errors="replace")
    fresh = new_log_lines(baseline, output)
    assert fresh == added.splitlines()
    assert parse_player_lines(fresh) == ([], 0, 20)


@pytest.mark.parametrize("padding", range(12))
def test_utf8_cut_positions_preserve_exact_appended_lines(padding):
    baseline_bytes = ("包含中文的历史记录\n" * 4000).encode()[-65536:]
    added = "x" * padding + "\nnew result\n"
    baseline = baseline_bytes.decode(errors="replace")
    output = (baseline_bytes + added.encode())[-65536:].decode(errors="replace")
    assert new_log_lines(baseline, output) == added.splitlines()
