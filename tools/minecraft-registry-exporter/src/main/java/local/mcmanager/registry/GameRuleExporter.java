package local.mcmanager.registry;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.mojang.brigadier.arguments.BoolArgumentType;
import com.mojang.brigadier.arguments.DoubleArgumentType;
import com.mojang.brigadier.arguments.FloatArgumentType;
import com.mojang.brigadier.arguments.IntegerArgumentType;
import net.minecraft.world.level.gamerules.GameRule;
import net.minecraft.world.level.gamerules.GameRules;

import java.util.Comparator;

/** Command ranges and definition defaults; never reads or changes the world's rule values. */
public final class GameRuleExporter {
    private GameRuleExporter() {}

    public static JsonArray definitions(GameRules rules) {
        JsonArray rows = new JsonArray();
        rules.availableRules().sorted(Comparator.comparing(rule -> rule.getIdentifier().toString()))
            .forEach(rule -> rows.add(definition(rule)));
        if (rows.isEmpty()) throw new IllegalStateException("No enabled game rules were found");
        return rows;
    }

    private static JsonObject definition(GameRule<?> rule) {
        JsonObject row = new JsonObject();
        row.addProperty("name", rule.getIdentifier().toString());
        Object defaultValue = rule.defaultValue();
        if (rule.argument() instanceof BoolArgumentType && defaultValue instanceof Boolean value) {
            row.addProperty("type", "bool");
            row.addProperty("default", value);
        } else if (rule.argument() instanceof IntegerArgumentType argument && defaultValue instanceof Integer value) {
            row.addProperty("type", "int");
            row.addProperty("default", value);
            row.addProperty("minimum", argument.getMinimum());
            row.addProperty("maximum", argument.getMaximum());
            if (value < argument.getMinimum() || value > argument.getMaximum()) {
                throw new IllegalStateException("Default is outside the command range: " + rule.getIdentifier());
            }
        } else if (rule.argument() instanceof FloatArgumentType argument && defaultValue instanceof Float value) {
            floating(row, value.doubleValue(), argument.getMinimum(), argument.getMaximum());
        } else if (rule.argument() instanceof DoubleArgumentType argument && defaultValue instanceof Double value) {
            floating(row, value, argument.getMinimum(), argument.getMaximum());
        } else {
            throw new IllegalStateException("Unsupported game rule definition: " + rule.getIdentifier()
                + " (" + rule.argument().getClass().getName() + ")");
        }
        return row;
    }

    private static void floating(JsonObject row, double value, double minimum, double maximum) {
        if (!Double.isFinite(value) || !Double.isFinite(minimum) || !Double.isFinite(maximum)
            || minimum > maximum || value < minimum || value > maximum) {
            throw new IllegalStateException("Invalid floating-point range or default: " + row.get("name"));
        }
        row.addProperty("type", "float");
        row.addProperty("default", value);
        row.addProperty("minimum", minimum);
        row.addProperty("maximum", maximum);
    }
}
