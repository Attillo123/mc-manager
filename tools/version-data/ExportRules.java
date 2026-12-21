import java.nio.file.Files;
import java.nio.file.Path;
import com.google.gson.JsonObject;
import net.minecraft.SharedConstants;
import net.minecraft.server.Bootstrap;
import net.minecraft.world.flag.FeatureFlags;
import net.minecraft.world.level.gamerules.GameRules;

// Run against the checked server classpath, without starting an instance or loading a world.
public class ExportRules {
    public static void main(String[] args) throws Exception {
        SharedConstants.tryDetectVersion();
        Bootstrap.bootStrap();
        var rules = new JsonObject();
        new GameRules(FeatureFlags.DEFAULT_FLAGS).availableRules().forEach(rule -> {
            String key = rule.getIdentifier().toString();
            Object value = rule.defaultValue();
            if (value instanceof Boolean b) rules.addProperty(key, b);
            else if (value instanceof Number n) rules.addProperty(key, n);
            else throw new IllegalStateException("Unsupported rule: " + key);
        });
        Files.writeString(Path.of(args[0]), rules.toString());
        System.exit(0);
    }
}
