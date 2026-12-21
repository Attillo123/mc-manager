package instance

import "testing"

func TestRuleResult(t *testing.T) {
	name, expected := "minecraft:advance_time", "false"
	prefix := "[06:53:15] [Server thread/INFO]: System chat: "
	for _, c := range []struct {
		text, rule string
		value      *string
		want       string
	}{
		{prefix + "Game rule minecraft:advance_time is currently set to true", name, nil, "true"},
		{"Game rule doDaylightCycle is currently set to: false", "doDaylightCycle", nil, "false"},
		{prefix + "Game rule advance_time is now set to false", name, &expected, "false"},
		{prefix + "Game rule minecraft:advance_time is already set to false", name, &expected, "false"},
		{prefix + "Game rule minecraft:advance_time is now set to true", name, &expected, ""},
		{prefix + "Game rule minecraft:advance_time is currently set to false", name, &expected, ""},
		{prefix + "Game rule minecraft:advance_weather is currently set to true", name, nil, ""},
		{prefix + "<Steve> Game rule advance_time is currently set to true", name, nil, ""},
		{"[Steve]: Game rule advance_time is currently set to true", name, nil, ""},
	} {
		if got := ruleResult(c.text, c.rule, c.value); got != c.want {
			t.Errorf("%q: got %q want %q", c.text, got, c.want)
		}
	}
}

func TestParseLocation(t *testing.T) {
	target := "minecraft:stronghold"
	line := "[06:53:15] [Server thread/INFO]: System chat: The nearest minecraft:stronghold is at [-30, ~, 40] (50 blocks away)"
	if got := parseLocation(line, target); got == nil || *got != (Location{target, "found", "-30 ~ 40", "50"}) {
		t.Fatalf("got %+v", got)
	}
	if parseLocation(line, "minecraft:village") != nil || parseLocation("<Steve> "+line, target) != nil {
		t.Fatal("accepted unrelated log")
	}
	if got := parseLocation("The nearest minecraft:plains is at [-2, -10, 3] (11 blocks away)", "minecraft:plains"); got == nil || got.Coordinates != "-2 -10 3" {
		t.Fatal(got)
	}
	for line, status := range map[string]string{
		`Could not find a structure of type "minecraft:stronghold" nearby`:                               "not_found",
		`There is no structure with type "minecraft:stronghold"`:                                         "invalid",
		`Could not find a point of interest of type "minecraft:stronghold" within a reasonable distance`: "not_found",
	} {
		if got := parseLocation(line, target); got == nil || got.Status != status {
			t.Errorf("%s: %+v", line, got)
		}
	}
}
