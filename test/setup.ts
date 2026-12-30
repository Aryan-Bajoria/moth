import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const tempFolder = (name: string) => realpathSync(mkdtempSync(join(tmpdir(), `moth-${name}-`)));

// Import this file first: Moth reads these when its modules load.
process.env.MOTH_HOME = tempFolder("home");
process.env.ANTHROPIC_API_KEY = "test-key";
