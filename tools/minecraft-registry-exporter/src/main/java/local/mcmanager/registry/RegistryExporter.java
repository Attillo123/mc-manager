package local.mcmanager.registry;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import net.fabricmc.api.ModInitializer;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerLifecycleEvents;
import net.minecraft.SharedConstants;
import net.minecraft.core.Registry;
import net.minecraft.core.registries.Registries;
import net.minecraft.resources.Identifier;
import net.minecraft.server.MinecraftServer;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.Comparator;
import java.util.UUID;

/** Exports worldgen IDs and enabled game rule definitions after a 26.3 server loads its world. */
public final class RegistryExporter implements ModInitializer {
    private static final Gson JSON = new GsonBuilder().setPrettyPrinting().disableHtmlEscaping().create();
    private static final String VERSION = "26.3";
    private static final DateTimeFormatter RUN_ID = DateTimeFormatter.ofPattern("yyyyMMdd-HHmmss-SSS")
        .withZone(ZoneOffset.UTC);

    @Override
    public void onInitialize() {
        ServerLifecycleEvents.SERVER_STARTED.register(RegistryExporter::export);
    }

    private static void export(MinecraftServer server) {
        if (!VERSION.equals(SharedConstants.getCurrentVersion().id())) {
            System.err.println("[MC Manager Registry Exporter] Refusing to export: expected Minecraft " + VERSION
                + ", found " + SharedConstants.getCurrentVersion().id());
            return;
        }

        try {
            Registry<?> structureRegistry = server.registryAccess().lookupOrThrow(Registries.STRUCTURE);
            Registry<?> biomeRegistry = server.registryAccess().lookupOrThrow(Registries.BIOME);
            JsonArray structures = identifiers(structureRegistry);
            JsonArray biomes = identifiers(biomeRegistry);
            JsonArray rules = GameRuleExporter.definitions(server.getGameRules());
            if (structures.isEmpty() || biomes.isEmpty()) {
                throw new IllegalStateException("A worldgen registry is empty; refusing to write partial output"
                    + " (structures=" + structures.size() + ", biomes=" + biomes.size() + ")");
            }

            String generatedAt = Instant.now().toString();
            JsonArray selectedPacks = new JsonArray();
            server.getPackRepository().getSelectedIds().stream().sorted().forEach(selectedPacks::add);
            JsonObject gamerules = new JsonObject();
            gamerules.addProperty("version", VERSION);
            gamerules.addProperty("source", "Minecraft " + VERSION
                + " runtime game rule definitions; enabled rules, defaultValue() and Brigadier argument ranges");
            gamerules.addProperty("generated_at", generatedAt);
            gamerules.add("rules", rules);

            Path output = server.getServerDirectory().resolve("mc-manager-registry-export")
                .resolve(VERSION + "-" + RUN_ID.format(Instant.now()) + "-"
                    + UUID.randomUUID().toString().substring(0, 8));
            Files.createDirectories(output);
            writeNew(output.resolve("structures.json"), structures);
            writeNew(output.resolve("biomes.json"), biomes);
            writeNew(output.resolve("gamerules-source.json"), gamerules);

            JsonObject manifest = new JsonObject();
            manifest.addProperty("version", VERSION);
            manifest.addProperty("source", "Minecraft " + VERSION + " server runtime registries after world/data-pack load");
            manifest.addProperty("server_core", server.getServerModName());
            manifest.addProperty("exporter", "mc-manager-registry-exporter/0.2.0");
            manifest.addProperty("generated_at", generatedAt);
            manifest.add("selected_data_packs", selectedPacks);
            manifest.addProperty("gamerules_source", "Enabled definitions from server.getGameRules().availableRules();"
                + " defaults from GameRule.defaultValue(), ranges from GameRule.argument(); no world values exported");
            JsonObject counts = new JsonObject();
            counts.addProperty("structures", structures.size());
            counts.addProperty("biomes", biomes.size());
            counts.addProperty("gamerules", rules.size());
            manifest.add("counts", counts);
            manifest.addProperty("status", "complete");
            writeNew(output.resolve("manifest.json"), manifest);

            System.out.println("[MC Manager Registry Exporter] Exported " + structures.size() + " structures, "
                + biomes.size() + " biomes and " + rules.size() + " game rule definitions to " + output.toAbsolutePath());
        } catch (Exception error) {
            System.err.println("[MC Manager Registry Exporter] Export failed: " + error.getMessage());
            error.printStackTrace(System.err);
        }
    }

    private static JsonArray identifiers(Registry<?> registry) {
        JsonArray rows = new JsonArray();
        registry.keySet().stream().sorted(Comparator.comparing(Identifier::toString)).forEach(identifier -> {
            JsonObject row = new JsonObject();
            row.addProperty("id", identifier.toString());
            row.addProperty("since", VERSION);
            rows.add(row);
        });
        return rows;
    }

    private static void writeNew(Path path, JsonObject json) throws IOException {
        Files.writeString(path, JSON.toJson(json) + System.lineSeparator(), StandardCharsets.UTF_8,
            StandardOpenOption.CREATE_NEW, StandardOpenOption.WRITE);
    }

    private static void writeNew(Path path, JsonArray json) throws IOException {
        Files.writeString(path, JSON.toJson(json) + System.lineSeparator(), StandardCharsets.UTF_8,
            StandardOpenOption.CREATE_NEW, StandardOpenOption.WRITE);
    }
}
