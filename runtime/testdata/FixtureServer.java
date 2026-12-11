// A deterministic protocol fixture, not a Minecraft compatibility claim.
import java.io.*;
import java.nio.file.*;

public class FixtureServer {
    public static void main(String[] args) throws Exception {
        System.out.println("[12:00:00] [Server thread/INFO]: Done (0.1s)! For help, type \"help\"");
        BufferedReader input = new BufferedReader(new InputStreamReader(System.in));
        for (String line; (line = input.readLine()) != null;) {
            switch (line) {
                case "stop": Files.writeString(Path.of("checkpoint.txt"), "saved"); return;
                case "list": System.out.println("[12:00:01] [Server thread/INFO]: There are 1 of a max of 20 players online: Steve"); break;
                case "crash": System.exit(7); break;
                case "stall": System.out.println("stalled"); Thread.sleep(60000); break;
                case "child":
                    Process child = new ProcessBuilder("/bin/sleep", "300").inheritIO().start();
                    Files.writeString(Path.of("child.pid"), Long.toString(child.pid()));
                    System.out.println("child started"); break;
                case "burst": for (int i = 0; i < 400; i++) System.out.println("entry " + i); break;
                default: System.out.println("command: " + line);
            }
        }
    }
}
