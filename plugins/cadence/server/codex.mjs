import { homedir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const codexHome = process.env.CODEX_HOME || resolve(homedir(), ".codex");
const data = process.env.PLUGIN_DATA || resolve(codexHome, "state/plugins/cadence");
process.env.CACHE_DIR = resolve(data, "cache");
process.env.PYTHON_BIN = resolve(data, "venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python3");
process.env.BEATS_SCRIPT = fileURLToPath(new URL("./python/beats.py", import.meta.url));
process.env.CADENCE_LAZY_SETUP = "1";

// The bundled server reads its paths during module initialization.
await import("./dist/index.js");
