package local.mcmanager.icons;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.mojang.blaze3d.platform.NativeImage;
import net.fabricmc.api.ClientModInitializer;
import net.fabricmc.fabric.api.client.command.v2.ClientCommandRegistrationCallback;
import net.fabricmc.fabric.api.client.command.v2.ClientCommands;
import net.fabricmc.fabric.api.client.event.lifecycle.v1.ClientTickEvents;
import net.minecraft.SharedConstants;
import net.minecraft.client.Minecraft;
import net.minecraft.client.Screenshot;
import net.minecraft.client.gui.GuiGraphicsExtractor;
import net.minecraft.client.gui.screens.Screen;
import net.minecraft.core.component.DataComponents;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.network.chat.Component;
import net.minecraft.resources.Identifier;
import net.minecraft.world.item.Item;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.alchemy.PotionContents;

import javax.imageio.ImageIO;
import java.awt.image.BufferedImage;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.security.MessageDigest;
import java.time.Instant;
import java.time.format.DateTimeFormatter;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HexFormat;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.UUID;

/** No mixins, server commands, world edits or network downloads. Exact 26.3 API. */
public final class IconExporter implements ClientModInitializer {
    private static final Gson JSON = new GsonBuilder().setPrettyPrinting().disableHtmlEscaping().create();
    private static boolean requested;
    private static boolean sample;

    @Override
    public void onInitializeClient() {
        ClientCommandRegistrationCallback.EVENT.register((dispatcher, registryAccess) ->
            dispatcher.register(ClientCommands.literal("mcicons")
                .then(ClientCommands.literal("sample").executes(context -> request(true)))
                .then(ClientCommands.literal("export").executes(context -> request(false)))));
        ClientTickEvents.END_CLIENT_TICK.register(client -> {
            if (requested) {
                requested = false;
                if (client.level == null || client.player == null) return;
                try {
                    client.gui.setScreen(new ExportScreen(client, sample));
                } catch (Exception error) {
                    client.gui.hud.getChat().addClientSystemMessage(Component.literal("Icon export failed: " + error.getMessage()));
                }
            }
            if (client.gui.screen() instanceof ExportScreen screen) screen.captureWhenReady();
        });
    }

    private static int request(boolean sampleOnly) {
        Minecraft client = Minecraft.getInstance();
        if (client.gui.screen() instanceof ExportScreen || requested) return 0;
        requested = true;
        sample = sampleOnly;
        return 1;
    }

    private record Entry(Identifier id, ItemStack stack, String appearance) {}
    private record Cell(Entry entry, int x, int y) {}

    private static final class ExportScreen extends Screen {
        private static final int ICON_SIZE = 64;
        private static final int TILE = 40;
        private static final int DRAW_SIZE = 32;
        private static final int BACKGROUND = 0xff161e2e;
        private final List<Entry> entries = new ArrayList<>();
        private final JsonArray exported = new JsonArray();
        private final JsonArray failures = new JsonArray();
        private final Path output;
        private final boolean sampleOnly;
        private List<Cell> cells = List.of();
        private int offset;
        private int frames;
        private int page;
        private int lastWidth;
        private int lastHeight;
        private int lastScale;
        private boolean pending;
        private boolean ended;
        private long captureStarted;

        ExportScreen(Minecraft client, boolean sampleOnly) throws IOException {
            super(Component.literal("MC Manager static icon export"));
            this.sampleOnly = sampleOnly;
            if (!SharedConstants.getCurrentVersion().id().equals("26.3")) {
                throw new IllegalStateException("This exporter only supports Minecraft 26.3");
            }
            String suffix = DateTimeFormatter.ofPattern("yyyyMMdd-HHmmss").withZone(ZoneOffset.UTC).format(Instant.now())
                + "-" + UUID.randomUUID().toString().substring(0, 8);
            output = client.gameDirectory.toPath().resolve("mc-manager-icons/26.3-" + suffix);
            Files.createDirectories(output.resolve("icons/items/minecraft"));
            Files.createDirectories(output.resolve("preview"));
            List<String> samples = List.of("stone", "oak_stairs", "glass", "potion", "splash_potion", "leather_chestplate", "shield", "white_banner", "chest", "clock", "compass");
            for (Item item : BuiltInRegistries.ITEM) {
                Identifier id = BuiltInRegistries.ITEM.getKey(item);
                if (!id.getNamespace().equals("minecraft") || (sampleOnly && !samples.contains(id.getPath()))) continue;
                ItemStack stack = item.getDefaultInstance().copy();
                if (stack.isEmpty()) continue; // AIR has no inventory icon.
                String appearance = "default";
                if (List.of("potion", "splash_potion", "lingering_potion", "tipped_arrow").contains(id.getPath())) {
                    // Representative RGB for the catalogue only; no effect/NBT is sent by the panel.
                    stack.set(DataComponents.POTION_CONTENTS,
                        new PotionContents(Optional.empty(), Optional.of(0xd64cff), List.of(), Optional.empty()));
                    appearance = "representative-potion-color-#d64cff";
                }
                // Stable snapshot without the animated enchanted glint.
                stack.set(DataComponents.ENCHANTMENT_GLINT_OVERRIDE, false);
                entries.add(new Entry(id, stack, appearance));
            }
            entries.sort(Comparator.comparing(entry -> entry.id().toString()));
            writeManifest("in_progress");
        }

        @Override
        public boolean isPauseScreen() { return true; }

        @Override
        public void extractRenderState(GuiGraphicsExtractor graphics, int mouseX, int mouseY, float partialTick) {
            graphics.fill(0, 0, width, height, BACKGROUND);
            graphics.text(font, "MC Manager: " + offset + " / " + entries.size() + " | Esc to cancel", 12, 8, 0xffffffff);
            graphics.text(font, "Keep window size and GUI scale unchanged. Static dark-background PNG.", 12, height - 16, 0xffb7c1cc);
            if (ended) return;
            if (cells.isEmpty()) {
                int columns = Math.min(10, (width - 24) / TILE);
                int rows = Math.min(8, (height - 60) / TILE);
                if (columns < 1 || rows < 1) {
                    finish("failed", "Window too small; increase window size or reduce GUI scale.");
                    return;
                }
                List<Cell> batch = new ArrayList<>();
                for (int index = offset; index < Math.min(entries.size(), offset + columns * rows); index++) {
                    int position = index - offset;
                    batch.add(new Cell(entries.get(index), 12 + (position % columns) * TILE, 32 + (position / columns) * TILE));
                }
                cells = List.copyOf(batch);
                lastWidth = width;
                lastHeight = height;
                lastScale = minecraft.getWindow().getGuiScale();
            }
            for (Cell cell : cells) {
                graphics.pose().pushMatrix();
                try {
                    graphics.pose().translate(cell.x(), cell.y()).scale(2f);
                    graphics.item(cell.entry().stack(), 0, 0);
                } catch (Exception error) {
                    // A broken item model should not repeatedly crash subsequent extraction frames.
                    finish("failed", "Item model failed: " + cell.entry().id() + " (" + error.getClass().getSimpleName() + ")");
                    return;
                } finally {
                    graphics.pose().popMatrix();
                }
            }
            frames++;
        }

        void captureWhenReady() {
            if (ended) return;
            if (pending) {
                if (System.nanoTime() - captureStarted > 30_000_000_000L) finish("failed", "GPU screenshot timed out.");
                return;
            }
            if (frames < 4 || cells.isEmpty() || minecraft.gui.overlay() != null) return;
            if (width != lastWidth || height != lastHeight || minecraft.getWindow().getGuiScale() != lastScale) {
                finish("failed", "Window or GUI scale changed. Retry with a fixed window.");
                return;
            }
            pending = true;
            captureStarted = System.nanoTime();
            try {
                // Runs during the tick before this frame's render: the previous complete GUI is captured.
                Screenshot.takeScreenshot(minecraft.gameRenderer.mainRenderTarget(), this::savePage);
            } catch (Exception error) {
                finish("failed", "Screenshot failed: " + error.getClass().getSimpleName());
            }
        }

        private void savePage(NativeImage screenshot) {
            try (screenshot) {
                if (ended || minecraft.gui.screen() != this) return;
                if (minecraft.getWindow().getGuiScaledWidth() != lastWidth
                    || minecraft.getWindow().getGuiScaledHeight() != lastHeight
                    || minecraft.getWindow().getGuiScale() != lastScale) {
                    finish("failed", "Window changed while taking screenshot.");
                    return;
                }
                if (screenshot.getWidth() != minecraft.gameRenderer.mainRenderTarget().width
                    || screenshot.getHeight() != minecraft.gameRenderer.mainRenderTarget().height) {
                    finish("failed", "Framebuffer dimensions changed.");
                    return;
                }
                // Screen pixels per logical GUI pixel. GUI dimensions round up; use the actual scale.
                int scale = lastScale;
                screenshot.writeToFile(output.resolve(String.format(Locale.ROOT, "preview/page-%04d.png", ++page)));
                for (Cell cell : cells) {
                    JsonObject row = new JsonObject();
                    row.addProperty("id", cell.entry().id().toString());
                    String relative = "items/" + cell.entry().id().getNamespace() + "/" + cell.entry().id().getPath() + ".png";
                    Path destination = output.resolve("icons").resolve(relative);
                    BufferedImage image = new BufferedImage(ICON_SIZE, ICON_SIZE, BufferedImage.TYPE_INT_ARGB);
                    boolean visible = false;
                    for (int y = 0; y < ICON_SIZE; y++) {
                        for (int x = 0; x < ICON_SIZE; x++) {
                            int px = cell.x() * scale + x * DRAW_SIZE * scale / ICON_SIZE;
                            int py = cell.y() * scale + y * DRAW_SIZE * scale / ICON_SIZE;
                            int color = screenshot.getPixel(px, py) | 0xff000000;
                            image.setRGB(x, y, color);
                            if ((color & 0xffffff) != (BACKGROUND & 0xffffff)) visible = true;
                        }
                    }
                    if (!visible) {
                        row.addProperty("reason", "no-visible-pixels");
                        failures.add(row);
                        continue;
                    }
                    Files.createDirectories(destination.getParent());
                    if (Files.exists(destination)) throw new IOException("Refusing to overwrite " + destination);
                    ImageIO.write(image, "PNG", destination.toFile());
                    row.addProperty("icon", relative);
                    row.addProperty("sha256", HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(Files.readAllBytes(destination))));
                    row.addProperty("max_stack_size", cell.entry().stack().getOrDefault(DataComponents.MAX_STACK_SIZE, 1));
                    row.addProperty("appearance", cell.entry().appearance());
                    exported.add(row);
                }
                offset += cells.size();
                cells = List.of();
                frames = 0;
                pending = false;
                writeManifest("in_progress");
                if (offset >= entries.size()) finish("complete", "Export complete: " + exported.size() + " icons, " + failures.size() + " empty items. Output: " + output);
            } catch (Exception error) {
                finish("failed", "Export failed: " + error.getClass().getSimpleName() + ": " + error.getMessage());
            }
        }

        private void writeManifest(String status) throws IOException {
            JsonObject manifest = new JsonObject();
            manifest.addProperty("schema", 1);
            manifest.addProperty("version", "26.3");
            manifest.addProperty("exporter", "mc-manager-icon-exporter/0.1.0");
            manifest.addProperty("source", "Minecraft 26.3 native inventory GUI renderer; currently enabled client resource packs");
            manifest.addProperty("status", status);
            manifest.addProperty("sample", sampleOnly);
            manifest.addProperty("generated_at", Instant.now().toString());
            manifest.addProperty("size", ICON_SIZE);
            manifest.addProperty("background", "#161e2e");
            manifest.addProperty("animation", "single frame; glint disabled; default leather; representative potion color");
            manifest.addProperty("total", entries.size());
            manifest.add("items", exported);
            manifest.add("failures", failures);
            Files.writeString(output.resolve("export-manifest.json"), JSON.toJson(manifest) + "\n", StandardCharsets.UTF_8,
                StandardOpenOption.CREATE, StandardOpenOption.TRUNCATE_EXISTING);
        }

        private void finish(String status, String message) {
            if (ended) return;
            ended = true;
            try {
                writeManifest(status);
            } catch (IOException error) {
                message += " (manifest save failed: " + error.getMessage() + ")";
            }
            minecraft.gui.setScreen(null);
            if (minecraft.player != null) minecraft.gui.hud.getChat().addClientSystemMessage(Component.literal(message));
        }

        @Override
        public void onClose() { finish("cancelled", "Icon export cancelled. Existing files preserved: " + output); }

        @Override
        public void removed() {
            if (!ended) {
                ended = true;
                try {
                    writeManifest("cancelled");
                } catch (IOException ignored) {
                    // Do not interrupt a disconnect or a replacement screen.
                }
            }
        }
    }
}
