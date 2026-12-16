import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.concurrent.atomic.AtomicBoolean;

public final class FixtureServer {
    private static final AtomicBoolean stopping = new AtomicBoolean();

    public static void main(String[] args) throws Exception {
        if (args.length == 3 && args[0].equals("--helper")) {
            Path marker = Path.of(args[1]);
            Path ready = Path.of(args[2]);
            Runtime.getRuntime().addShutdownHook(new Thread(() -> {
                try { Files.writeString(marker, "helper-stopped\n"); }
                catch (Exception ignored) { }
            }));
            Files.writeString(ready, "helper-ready\n");
            while (true) Thread.sleep(Duration.ofSeconds(1));
        }

        String javaCommand = Path.of(System.getProperty("java.home"), "bin", "java").toString();
        String classPath = System.getProperty("java.class.path");
        String marker = args[0];
        Path ready = Path.of(marker + ".ready");
        Process helper = new ProcessBuilder(javaCommand, "-cp", classPath, "FixtureServer", "--helper", marker, ready.toString())
                .inheritIO().start();
        Runtime.getRuntime().addShutdownHook(new Thread(() -> {
            helper.destroy();
            try { helper.waitFor(2, java.util.concurrent.TimeUnit.SECONDS); }
            catch (InterruptedException ignored) { Thread.currentThread().interrupt(); }
        }));
        long helperDeadline = System.nanoTime() + Duration.ofSeconds(5).toNanos();
        while (!Files.exists(ready) && System.nanoTime() < helperDeadline) Thread.sleep(5);
        if (!Files.exists(ready)) throw new IllegalStateException("helper did not become ready");
        System.out.println("HELPER_PID=" + helper.pid());
        System.out.println("READY");
        long sequence = 0;
        while (!stopping.get()) {
            System.out.println("LOG " + sequence++);
            Thread.sleep(1);
        }
    }
}
